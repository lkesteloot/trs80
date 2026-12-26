import {assertNever} from "z80-base";
import {decodeMnfs, Mnfs, MnfsEntry, MnfsEntryType, MnfsOperation, MnfsSuperblockUsed} from "./Mnfs.js";
import {checkMnfs, MnfsVerdict, mnfsVerdictToString} from "./MnfsCheck.js";
import {
    BLOCK_SIZE, DIRECTORY_RECORDS_CAPACITY, INODE_FLAG_MIRRORED, INODE_SIZE, INODES_PER_BLOCK, MAX_INLINE_EXTENTS,
    MAX_INODES, MAX_OVERFLOW_EXTENTS, MnfsAttribute, MnfsBlocks, MnfsBlockStatus, MnfsTime, NO_CLUSTER,
    type DirectoryRecordFields, type MnfsExtent, type MnfsInode, directoryRecordSize, encodeBitmapBlock,
    encodeDirectoryBlock, encodeFreedInodeSlot, encodeInodeSlot, encodeIntentBlock, encodeOverflowBlock,
    encodeSuperblock, foldMnfsName, isBitmapBlockValid, isDirectoryBlockValid, isInodeBlockValid, isMnfsBootable,
    isOverflowBlockValid, makeMnfsAlias, mnfsNameProblem, mnfsTimeFromDate, parseDirectoryRecords, parseInodeSlot,
    readU16, CLUSTERS_PER_BITMAP_PAIR, INODE_FLAG_OVERFLOW, INODE_TYPE_DIRECTORY, INODE_TYPE_FILE, BAD_CLUSTER_INODE,
    FIRST_USER_INODE, SUPERBLOCK_INODE_OFFSET,
} from "./MnfsFormat.js";
import {FileDamage} from "./FileDamage.js";
import {SectorPosition} from "./FloppyDisk.js";
import {findWritableSector, SectorOverlay} from "./SectorOverlay.js";

/**
 * The kinds of {@link MnfsWriteError}, for the causes that a caller may want to tell apart without reading the
 * message.
 */
export enum MnfsWriteErrorKind {
    /** Anything not listed below, including a result that didn't verify. */
    OTHER,

    /** The volume isn't clean, so nothing may be written to it (WRITER_RULES.md section 5). */
    NOT_CLEAN,

    /** The volume has a feature that allows reading but not writing. */
    READ_ONLY_VOLUME,

    /** The volume is known only by its backup superblock, which isn't enough to write to it. */
    BACKUP_ONLY,

    /** The disk is write-protected. */
    WRITE_PROTECTED,

    /** There's no MNFS volume to write to. */
    NOT_MNFS,

    /** There's no room: too few free clusters that can be used, or no free inode that the table can grow to. */
    NO_SPACE,

    /** A path names nothing. */
    NOT_FOUND,

    /** The name is already taken, or the file exists and wasn't to be replaced. */
    EXISTS,

    /** A name that the format doesn't allow. */
    INVALID_NAME,

    /** A path that's no path, such as one with an empty part, or the root where a file is needed. */
    INVALID_PATH,

    /** A file was needed and a directory found. */
    IS_A_DIRECTORY,

    /** A directory was needed and a file found. */
    NOT_A_DIRECTORY,

    /** The directory isn't empty. */
    NOT_EMPTY,

    /** The file is read-only or a system file, and the caller didn't insist. */
    PROTECTED,

    /** The file is the volume's system image, which a writer mustn't move, replace, or delete. */
    BOOT_FILE,

    /** A directory can't be moved into itself or one of its own subdirectories. */
    INVALID_MOVE,

    /** The file is larger than the format allows. */
    TOO_LARGE,
}

/**
 * A change to an MNFS volume was refused, or didn't verify. The message is a complete sentence suitable for showing
 * to a user. If it comes from {@link MnfsWriter.flush}, the overlay holds a change that didn't verify and the
 * caller must discard it. If it comes from another operation, the writer is as it was before the call.
 */
export class MnfsWriteError extends Error {
    /** What kind of refusal this is, for callers that act on the cause. */
    public readonly kind: MnfsWriteErrorKind;

    /**
     * @param message what went wrong.
     * @param kind what kind of refusal this is.
     */
    constructor(message: string, kind: MnfsWriteErrorKind = MnfsWriteErrorKind.OTHER) {
        super(message);
        this.name = "MnfsWriteError";
        this.kind = kind;
    }
}

/**
 * What the caller may choose when writing a file.
 */
export interface MnfsWriteFileOptions {
    /** Whether an existing file may be replaced. The default is no. */
    replace?: boolean | undefined;

    /**
     * The file's modified time, which is also its created time when the file is new. A Date is an exact
     * instant, stored in UTC; to keep less precision (a date only, say), pass an MnfsTime from mnfsTimeFromDate(). The
     * default is unknown (all zeros), so that the caller decides what the time is.
     */
    time?: MnfsTime | Date | undefined;

    /**
     * The logical record length that traditional programs see, 1 to 256 (stored as 0 for 256), for a new file, or
     * for a replaced one if given. The default is 0 (256) for a new file, and the file's own for a replaced one.
     */
    recordLength?: number | undefined;

    /** The attribute bits of a new file (see MnfsAttribute). The default is the archive bit only. */
    attributes?: number | undefined;

    /** Whether to replace a file that's read-only or a system file. */
    force?: boolean | undefined;
}

/**
 * What the caller may choose when making a directory.
 */
export interface MnfsMakeDirectoryOptions {
    /** The directory's modified and created time. See {@link MnfsWriteFileOptions.time}. */
    time?: MnfsTime | Date | undefined;
}

/**
 * What the caller may choose when deleting a file or removing a directory.
 */
export interface MnfsDeleteOptions {
    /** Whether to delete something that's read-only or a system file. */
    force?: boolean | undefined;
}

/**
 * Attributes to change. Each that is undefined is left alone.
 */
export interface MnfsAttributeChanges {
    readOnly?: boolean | undefined;
    system?: boolean | undefined;
    hidden?: boolean | undefined;
    archive?: boolean | undefined;
    executable?: boolean | undefined;
}

/**
 * A file or directory as the writer sees it now, with the changes made so far.
 */
export interface MnfsWriterEntry {
    // The full path, starting with "/".
    path: string;
    // The stored name, or the alias's text when none is stored.
    name: string;
    // The alias, as text.
    alias: string;
    type: MnfsEntryType;
    // The size in bytes.
    size: number;
    // The attribute bits (see MnfsAttribute).
    attributes: number;
    modified: MnfsTime;
    created: MnfsTime;
    inode: number;
}

// Every attribute bit that the format defines (MNFS_SPEC.md section 6).
const ALL_ATTRIBUTES = MnfsAttribute.READ_ONLY | MnfsAttribute.SYSTEM | MnfsAttribute.HIDDEN | MnfsAttribute.ARCHIVE |
    MnfsAttribute.EXECUTABLE;

// The attributes that protect a file from being replaced or deleted unless the caller insists.
const PROTECTED_ATTRIBUTES = MnfsAttribute.READ_ONLY | MnfsAttribute.SYSTEM;

// The most blocks that the inode table can have: inodes number at most 65,535, four to a logical block, and each
// logical block is two physical blocks.
const MAX_TABLE_BLOCKS = 2*Math.floor(MAX_INODES/INODES_PER_BLOCK);

/**
 * A logical block of a directory (two physical blocks, copies A and B), as the writer holds it.
 */
class WriterDirBlock {
    // The records, packed.
    public records: DirectoryRecordFields[];
    // The block's two undefined bytes at offset 4, which are kept.
    public readonly undefinedBytes: Uint8Array;
    // Whether the block must be written.
    public dirty: boolean;

    /**
     * @param records the records.
     * @param undefinedBytes the undefined bytes at offset 4.
     * @param dirty whether the block must be written.
     */
    constructor(records: DirectoryRecordFields[], undefinedBytes: Uint8Array, dirty: boolean) {
        this.records = records;
        this.undefinedBytes = undefinedBytes;
        this.dirty = dirty;
    }

    /**
     * The bytes that the records use.
     */
    public usedBytes(): number {
        let used = 0;
        for (const record of this.records) {
            used += directoryRecordSize(record);
        }
        return used;
    }

    /**
     * Whether a record of this size fits.
     */
    public hasRoomFor(size: number): boolean {
        return this.usedBytes() + size <= DIRECTORY_RECORDS_CAPACITY;
    }

    /**
     * A copy that can be changed on its own.
     */
    public clone(): WriterDirBlock {
        return new WriterDirBlock([...this.records], this.undefinedBytes, this.dirty);
    }
}

/**
 * A live inode as the writer holds it: a file, a directory, the bad-cluster file, or (inode 0) the table.
 */
class WriterNode {
    public inode: number;
    public type: number;
    public attributes: number;
    public generation: number;
    public size: number;
    public parent: number;
    // The alias, as text.
    public alias: string;
    public lrl: number;
    public flags: number;
    public modified: MnfsTime;
    public created: MnfsTime;
    // Every extent: the inline ones and then the chain's.
    public extents: MnfsExtent[];
    // The first cluster of each overflow pair, in chain order.
    public overflowClusters: number[];
    // The slot's bytes as read, for the bytes that the format leaves undefined. Never changed.
    public readonly raw: Uint8Array;
    // For a directory, its logical blocks.
    public dirBlocks: WriterDirBlock[] | undefined;
    // For a file whose contents were given in this session, the contents. Otherwise undefined.
    public contents: Uint8Array | undefined;
    // Whether the overflow blocks must be written.
    public chainDirty = false;

    /**
     * @param fields the node's fields, which are all that it has besides what's initialised here.
     */
    constructor(fields: Pick<WriterNode, "inode" | "type" | "attributes" | "generation" | "size" | "parent" |
        "alias" | "lrl" | "flags" | "modified" | "created" | "extents" | "overflowClusters" | "raw">) {

        this.inode = fields.inode;
        this.type = fields.type;
        this.attributes = fields.attributes;
        this.generation = fields.generation;
        this.size = fields.size;
        this.parent = fields.parent;
        this.alias = fields.alias;
        this.lrl = fields.lrl;
        this.flags = fields.flags;
        this.modified = fields.modified;
        this.created = fields.created;
        this.extents = fields.extents;
        this.overflowClusters = fields.overflowClusters;
        this.raw = fields.raw;
    }

    /**
     * Whether the node is a directory.
     */
    public get isDirectory(): boolean {
        return this.type === INODE_TYPE_DIRECTORY;
    }

    /**
     * The inode's fields as they're written: the first six extents inline, and the first overflow cluster.
     */
    public toInode(): MnfsInode {
        return {
            type: this.type,
            attributes: this.attributes,
            generation: this.generation,
            size: this.size,
            parent: this.parent,
            alias: this.alias,
            lrl: this.lrl,
            flags: this.flags,
            modified: this.modified,
            created: this.created,
            extents: this.extents.slice(0, MAX_INLINE_EXTENTS),
            overflowStart: this.overflowClusters.length > 0 ? this.overflowClusters[0] : NO_CLUSTER,
        };
    }

    /**
     * A copy that can be changed on its own. The contents and raw bytes are shared, since they're never changed.
     */
    public clone(): WriterNode {
        const copy = new WriterNode({...this, extents: this.extents.map(e => ({...e})),
            overflowClusters: [...this.overflowClusters]});
        copy.dirBlocks = this.dirBlocks?.map(block => block.clone());
        copy.contents = this.contents;
        copy.chainDirty = this.chainDirty;
        return copy;
    }
}

/**
 * Everything that an operation can change, so that a failed operation can put it back.
 */
class WriterState {
    // The live inodes from 1 up, except that the table (inode 0) is separate.
    public nodes = new Map<number, WriterNode>();
    public table: WriterNode;
    // The number of inodes in the table.
    public inodeCount: number;
    // The generation of each slot that has no live inode, by inode number.
    public slotGenerations = new Map<number, number>();
    // The slots that were freed in this session, which are written as freed slots.
    public freedSlots = new Set<number>();
    // The slots whose blocks must be written.
    public dirtySlots = new Set<number>();
    // One byte per cluster: 1 if allocated.
    public allocated: Uint8Array;
    // How many operations have changed something.
    public changeCount = 0;
    // Whether the inode table grew, so that the superblocks must be written.
    public tableGrown = false;

    /**
     * @param table the inode table's node.
     * @param inodeCount the number of inodes in the table.
     * @param allocated the allocation, one byte per cluster.
     */
    constructor(table: WriterNode, inodeCount: number, allocated: Uint8Array) {
        this.table = table;
        this.inodeCount = inodeCount;
        this.allocated = allocated;
    }

    /**
     * A copy that can be changed on its own.
     */
    public clone(): WriterState {
        const copy = new WriterState(this.table.clone(), this.inodeCount, new Uint8Array(this.allocated));
        for (const [inode, node] of this.nodes) {
            copy.nodes.set(inode, node.clone());
        }
        copy.slotGenerations = new Map(this.slotGenerations);
        copy.freedSlots = new Set(this.freedSlots);
        copy.dirtySlots = new Set(this.dirtySlots);
        copy.changeCount = this.changeCount;
        copy.tableGrown = this.tableGrown;
        return copy;
    }
}

/**
 * A directory record found in a directory, with where it is.
 */
interface FoundRecord {
    block: WriterDirBlock;
    record: DirectoryRecordFields;
}

/**
 * Something that a path names: the node, the directory it's in, and the record that names it (which the root
 * doesn't have).
 */
interface Resolved {
    node: WriterNode;
    parent: WriterNode | undefined;
    found: FoundRecord | undefined;
}

/**
 * A run of consecutive clusters that can be used.
 */
interface Run {
    start: number;
    length: number;
}

/**
 * Makes changes to an MNFS volume: writing, replacing, deleting, renaming, and moving files, making and removing
 * directories, and changing attributes. See "MNFS" in FLOPPY_FORMATS.md and the package's WRITER_RULES.md.
 *
 * This is a whole-image writer (WRITER_RULES.md sections 1 to 3 and 6 to 8): it holds a model of the whole
 * volume's metadata, changes the model, and writes the changed blocks to a {@link SectorOverlay} only in
 * {@link flush}. Nobody sees the volume halfway, so the order of writes doesn't matter. {@link flush} then decodes
 * the overlay again as a stranger would, checks it with {@link checkMnfs}, and compares the whole tree and every
 * file's contents with what the writer meant. It throws if anything differs, and the caller discards the overlay.
 * An operation that throws leaves the writer as it was.
 *
 * Saving the result (the package's WRITER_RULES.md section 8, steps 3, 5, and 6: a temporary file next to the
 * result, a new name, and removing the temporary file on an error) is the caller's job, and so is opening the saved
 * file again to compare it.
 *
 * A writer refuses to start on a volume that isn't clean, that has an unknown read-only-compatible feature, that is
 * known only by a backup superblock, or whose disk is write-protected. A writer is used for one flush: once
 * {@link flush} succeeds, make a new writer from the returned volume.
 *
 * The choices that the format leaves open are made like this:
 * - A file goes in as few extents as possible: one contiguous run if any free run is long enough (the smallest that
 *   is), else the longest runs first. A file's old clusters are free for the new contents when it's replaced.
 * - A cluster is never used if any of its blocks has no sector, or a sector that can't be written. A free block
 *   with a bad data CRC is used, which makes it good.
 * - The lowest free inode is used. If there's none, the inode table grows by a quarter, at least one pair of
 *   blocks, which is one cluster, or two when clusters are single blocks (a mirrored file's extents hold whole pairs).
 * - A record goes into the first block of its directory that has room. If none has, the directory grows by one
 *   cluster (two when clusters are single blocks).
 * - The superblocks are written only when the inode table grows, and then with both hints right.
 * - Every flush that changed anything writes one new intent block: operation 0, the next sequence number, the
 *   chained state tag, and the operation time that the creator gave the writer, or zero.
 * - A file's times are what the caller gives, and unknown (zero) when it gives none.
 */
export class MnfsWriter {
    /**
     * The volume being changed, as decoded when the writer was made. It sits on {@link overlay}.
     */
    public readonly mnfs: Mnfs;

    /**
     * The overlay holding the changes, which is {@link mnfs}'s disk.
     */
    public readonly overlay: SectorOverlay;

    // The volume's blocks as they were when the writer was made, for what's on the disk now.
    private readonly blocks: MnfsBlocks;
    // The clusters per block, as a power of two, and the sizes that follow from it.
    private readonly clusterBlocks: number;
    private readonly clusterBytes: number;
    // The old entry of each inode that had one, for reading the old contents of files.
    private readonly oldEntries = new Map<number, MnfsEntry>();
    // The time of the operation for the intent block, or undefined for zero.
    private readonly operationTime: Date | undefined;
    // The bitmap blocks as they were, by pair, so that unchanged pairs aren't written.
    private readonly originalBitmap: Uint8Array[] = [];
    // The blocks of the inode table as they were when the writer was made.
    private readonly originalTableLsns: number[];
    // The number of logical blocks that the inode table had when the writer was made.
    private readonly originalTableBlocks: number;
    // The file that the superblock names as the system image, or undefined.
    private readonly bootInode: number | undefined;
    // Whether a cluster can be written, by cluster. This doesn't change as the writer works.
    private readonly usableCache = new Map<number, boolean>();
    private state: WriterState;
    // Whether flush() has succeeded, after which the writer's model is out of date.
    private flushed = false;
    // The paths of the files that stay and that had unreadable sectors before the change, found by flush().
    private readonly damagedFilesBefore: string[] = [];

    /**
     * @param overlay the overlay over the disk to change.
     * @param mnfs the volume decoded on that overlay, as decodeMnfs() makes it.
     * @param operationTime the time of the operation, which goes in the intent block as an exact UTC moment, or
     * undefined for zero (as the spec allows). The creator supplies it so that the writer has no clock.
     * @throws MnfsWriteError if the volume isn't one to write to.
     */
    constructor(overlay: SectorOverlay, mnfs: Mnfs, operationTime?: Date | undefined) {
        if (mnfs.disk !== overlay) {
            throw new Error("The volume must be decoded on the writer's overlay");
        }
        this.overlay = overlay;
        this.mnfs = mnfs;
        this.operationTime = operationTime;
        const superblock = mnfs.superblock;

        if (mnfs.superblockUsed === MnfsSuperblockUsed.BACKUP || mnfs.staleBackup) {
            throw new MnfsWriteError("This volume is known only by its backup superblock, and nothing should be " +
                "written to such a volume.", MnfsWriteErrorKind.BACKUP_ONLY);
        }
        if (mnfs.readOnly) {
            throw new MnfsWriteError("This volume has a feature that this program doesn't know, which allows " +
                "reading it but not writing it.", MnfsWriteErrorKind.READ_ONLY_VOLUME);
        }
        if (overlay.base.isWriteProtected()) {
            throw new MnfsWriteError("The disk is write-protected.", MnfsWriteErrorKind.WRITE_PROTECTED);
        }
        const check = checkMnfs(mnfs);
        if (check.verdict !== MnfsVerdict.CLEAN) {
            const first = check.findings.length > 0 ? " " + check.findings[0].message : "";
            throw new MnfsWriteError(`The volume isn't clean (${mnfsVerdictToString(check.verdict)}), so nothing ` +
                `will be written to it.${first}`, MnfsWriteErrorKind.NOT_CLEAN);
        }

        this.blocks = new MnfsBlocks(overlay);
        this.clusterBlocks = 1 << superblock.clusterLog2;
        this.clusterBytes = this.clusterBlocks*BLOCK_SIZE;
        for (const entry of mnfs.entries) {
            this.oldEntries.set(entry.inode, entry);
        }

        const allocated = this.loadBitmap();
        const table = this.loadNode(superblock.tableInode, 0, superblock.tableInode.generation,
            this.blocks.readGood(0)!.slice(SUPERBLOCK_INODE_OFFSET, SUPERBLOCK_INODE_OFFSET + INODE_SIZE));
        this.state = new WriterState(table, mnfs.inodeCount, allocated);
        this.originalTableLsns = this.extentLsns(table.extents);
        this.originalTableBlocks = Math.floor(this.originalTableLsns.length/2);
        this.loadInodes();
        this.loadDirectories();

        if (isMnfsBootable(superblock)) {
            this.bootInode = [...this.state.nodes.values()].find(node => node.type === INODE_TYPE_FILE &&
                node.extents.length === 1 && this.lsnOfCluster(node.extents[0].firstCluster) ===
                superblock.systemImageBlock)?.inode;
        }
    }

    /**
     * Make a writer for the volume on the overlay.
     *
     * @param overlay the overlay over the disk to change.
     * @param operationTime the time of the operation for the intent block, or undefined for zero.
     * @throws MnfsWriteError if there's no volume that can be written to.
     */
    public static open(overlay: SectorOverlay, operationTime?: Date | undefined): MnfsWriter {
        const mnfs = decodeMnfs(overlay);
        if (mnfs === undefined) {
            throw new MnfsWriteError("There is no MNFS volume on this disk.", MnfsWriteErrorKind.NOT_MNFS);
        }
        return new MnfsWriter(overlay, mnfs, operationTime);
    }

    // ---------------------------------------------------------------------------------------------
    // Loading the model.

    /**
     * Read the bitmap into one byte per cluster, and keep the blocks as they are.
     */
    private loadBitmap(): Uint8Array {
        const superblock = this.mnfs.superblock;
        const allocated = new Uint8Array(superblock.clusters);
        for (let pair = 0; pair < superblock.bitmapPairs; pair++) {
            const lsn = superblock.bitmapStart + 2*pair;
            const block = this.blocks.readPair(lsn, lsn + 1, isBitmapBlockValid);
            if (block === undefined) {
                throw new MnfsWriteError("The bitmap can't be read.");
            }
            this.originalBitmap.push(block);
            const first = pair*CLUSTERS_PER_BITMAP_PAIR;
            const last = Math.min(superblock.clusters, first + CLUSTERS_PER_BITMAP_PAIR);
            for (let cluster = first; cluster < last; cluster++) {
                const index = cluster - first;
                allocated[cluster] = (block[2 + (index >> 3)] >> (index & 7)) & 1;
            }
        }
        return allocated;
    }

    /**
     * Make a node from an inode that was read, following its overflow chain.
     *
     * @param inode the inode as read.
     * @param number its number, which the chain's blocks must name.
     * @param generation its generation.
     * @param raw the 64 bytes of its slot.
     */
    private loadNode(inode: MnfsInode, number: number, generation: number, raw: Uint8Array): WriterNode {
        const extents = inode.extents.map(e => ({...e}));
        const chain: number[] = [];
        let next = inode.overflowStart;
        while (next !== NO_CLUSTER) {
            const lsn = this.lsnOfCluster(next);
            const block = this.blocks.readPair(lsn, lsn + 1, isOverflowBlockValid);
            if (block === undefined || chain.length > this.mnfs.superblock.clusters) {
                throw new MnfsWriteError("An overflow block can't be read.");
            }
            for (let i = 0; i < block[6]; i++) {
                extents.push({firstCluster: readU16(block, 12 + i*4), clusterCount: readU16(block, 14 + i*4)});
            }
            chain.push(next);
            next = readU16(block, 8);
        }
        return new WriterNode({
            inode: number, type: inode.type, attributes: inode.attributes, generation, size: inode.size,
            parent: inode.parent, alias: inode.alias, lrl: inode.lrl, flags: inode.flags, modified: inode.modified,
            created: inode.created, extents, overflowClusters: chain, raw,
        });
    }

    /**
     * Read the inode table into nodes and free-slot generations.
     */
    private loadInodes(): void {
        const state = this.state;
        const lsns = this.extentLsns(state.table.extents);
        for (let number = 1; number < state.inodeCount; number++) {
            const j = number >> 2;
            const block = this.blocks.readPair(lsns[2*j], lsns[2*j + 1], isInodeBlockValid);
            if (block === undefined) {
                throw new MnfsWriteError("The inode table can't be read.");
            }
            const offset = (number % INODES_PER_BLOCK)*INODE_SIZE;
            const inode = parseInodeSlot(block, offset).inode;
            if (inode === undefined) {
                throw new MnfsWriteError("The inode table can't be read.");
            }
            if (inode.type === INODE_TYPE_FILE || inode.type === INODE_TYPE_DIRECTORY) {
                state.nodes.set(number, this.loadNode(inode, number, inode.generation,
                    block.slice(offset, offset + INODE_SIZE)));
            } else {
                state.slotGenerations.set(number, inode.generation);
            }
        }
    }

    /**
     * Read the records of every directory into blocks.
     */
    private loadDirectories(): void {
        for (const node of this.state.nodes.values()) {
            if (node.type !== INODE_TYPE_DIRECTORY) {
                continue;
            }
            const lsns = this.extentLsns(node.extents);
            const dirBlocks: WriterDirBlock[] = [];
            for (let j = 0; j + 1 < lsns.length; j += 2) {
                const block = this.blocks.readPair(lsns[j], lsns[j + 1], isDirectoryBlockValid);
                if (block === undefined) {
                    throw new MnfsWriteError("A directory block can't be read.");
                }
                const records = parseDirectoryRecords(block)!.map(record =>
                    ({inode: record.inode, name: record.name, alias: record.alias}));
                dirBlocks.push(new WriterDirBlock(records, block.slice(4, 6), false));
            }
            node.dirBlocks = dirBlocks;
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Clusters and blocks.

    /**
     * The first block of a cluster.
     */
    private lsnOfCluster(cluster: number): number {
        return this.mnfs.superblock.dataStart + cluster*this.clusterBlocks;
    }

    /**
     * The blocks of the extents, in order.
     */
    private extentLsns(extents: MnfsExtent[]): number[] {
        const lsns: number[] = [];
        for (const extent of extents) {
            const first = this.lsnOfCluster(extent.firstCluster);
            const count = extent.clusterCount*this.clusterBlocks;
            for (let i = 0; i < count; i++) {
                lsns.push(first + i);
            }
        }
        return lsns;
    }

    /**
     * Whether every block of a cluster has a sector that can be written, which a free cluster needs before it
     * can be used (WRITER_RULES.md section 7).
     */
    private isUsable(cluster: number): boolean {
        let usable = this.usableCache.get(cluster);
        if (usable === undefined) {
            usable = true;
            const first = this.lsnOfCluster(cluster);
            for (let i = 0; i < this.clusterBlocks && usable; i++) {
                const block = this.blocks.read(first + i);
                usable = block.status !== MnfsBlockStatus.MISSING &&
                    typeof findWritableSector(this.overlay, this.blocks.position(first + i), BLOCK_SIZE) !== "string";
            }
            this.usableCache.set(cluster, usable);
        }
        return usable;
    }

    /**
     * How many clusters are free, by the bitmap as the writer has it.
     */
    public freeClusterCount(): number {
        let free = 0;
        for (const bit of this.state.allocated) {
            free += 1 - bit;
        }
        return free;
    }

    /**
     * The runs of free clusters that can be used, each trimmed to a multiple of the unit.
     *
     * @param unit the number of clusters that every piece must be a multiple of.
     */
    private availableRuns(unit: number): Run[] {
        const allocated = this.state.allocated;
        const runs: Run[] = [];
        let start = -1;
        for (let cluster = 0; cluster <= allocated.length; cluster++) {
            const available = cluster < allocated.length && allocated[cluster] === 0 && this.isUsable(cluster);
            if (available) {
                if (start < 0) {
                    start = cluster;
                }
            } else if (start >= 0) {
                const length = cluster - start;
                const trimmed = length - length % unit;
                if (trimmed > 0) {
                    runs.push({start, length: trimmed});
                }
                start = -1;
            }
        }
        return runs;
    }

    /**
     * Allocate clusters in as few extents as possible: one run if any free run holds them all (the smallest that
     * does), else the longest runs first. Every extent is a multiple of the unit. The clusters are marked
     * allocated.
     *
     * @param count the number of clusters, a multiple of the unit.
     * @param unit 1, or 2 for a mirrored file on a volume of single-block clusters, whose extents hold whole pairs.
     * @param hint a cluster that the run should start at if it can, to extend an extent.
     * @return the extents, in order of their clusters.
     * @throws MnfsWriteError of kind NO_SPACE if the free clusters that can be used don't suffice.
     */
    private allocate(count: number, unit: number, hint?: number): MnfsExtent[] {
        if (count === 0) {
            return [];
        }
        const runs = this.availableRuns(unit);
        const total = runs.reduce((sum, run) => sum + run.length, 0);
        if (total < count) {
            throw this.noSpace(count, total);
        }

        let extents: MnfsExtent[] = [];
        const hinted = hint === undefined ? undefined :
            runs.find(run => run.start <= hint && hint + count <= run.start + run.length);
        if (hint !== undefined && hinted !== undefined) {
            extents.push({firstCluster: hint, clusterCount: count});
        } else {
            let remaining = count;
            while (remaining > 0) {
                const fits = runs.filter(run => run.length >= remaining);
                if (fits.length > 0) {
                    const best = fits.reduce((a, b) => b.length < a.length ? b : a);
                    extents.push({firstCluster: best.start, clusterCount: remaining});
                    best.start += remaining;
                    best.length -= remaining;
                    remaining = 0;
                } else {
                    const longest = runs.reduce((a, b) => b.length > a.length ? b : a);
                    extents.push({firstCluster: longest.start, clusterCount: longest.length});
                    remaining -= longest.length;
                    longest.length = 0;
                }
            }
            extents = extents.sort((a, b) => a.firstCluster - b.firstCluster);
        }
        for (const extent of extents) {
            this.state.allocated.fill(1, extent.firstCluster, extent.firstCluster + extent.clusterCount);
        }
        return extents;
    }

    /**
     * The error for too few clusters, which says why.
     *
     * @param needed the clusters that were asked for.
     * @param usable the free clusters that can be used.
     */
    private noSpace(needed: number, usable: number): MnfsWriteError {
        const free = this.freeClusterCount();
        const unusable = this.state.allocated.reduce((count, bit, cluster) =>
            count + (bit === 0 && !this.isUsable(cluster) ? 1 : 0), 0);
        let message = `There is no room: ${needed} cluster${needed === 1 ? "" : "s"} of ${this.clusterBytes} bytes ` +
            `${needed === 1 ? "is" : "are"} needed, and ${usable} free ${usable === 1 ? "cluster" : "clusters"} can ` +
            "be used.";
        if (unusable > 0) {
            message += ` Another ${unusable} free ${unusable === 1 ? "cluster has" : "clusters have"} a block ` +
                "with no sector that can be written, so can't be used.";
        } else if (free > usable) {
            message += ` The other ${free - usable} free clusters don't fit the extents that the file system needs.`;
        }
        return new MnfsWriteError(message, MnfsWriteErrorKind.NO_SPACE);
    }

    /**
     * The number of clusters that a mirrored file's extents are multiples of: pairs of blocks, so two single-block
     * clusters, and otherwise one cluster.
     */
    private mirroredUnit(): number {
        return this.clusterBlocks === 1 ? 2 : 1;
    }

    /**
     * The overflow blocks that a list of extents needs (MNFS_SPEC.md section 6.1).
     */
    private static chainBlockCount(extentCount: number): number {
        return extentCount > MAX_INLINE_EXTENTS ?
            Math.ceil((extentCount - MAX_INLINE_EXTENTS)/MAX_OVERFLOW_EXTENTS) : 0;
    }

    /**
     * Allocate overflow pairs: each is one cluster, or two consecutive clusters when clusters are single blocks.
     *
     * @return the first cluster of each.
     */
    private allocatePairs(count: number): number[] {
        const unit = this.mirroredUnit();
        const clusters: number[] = [];
        for (let i = 0; i < count; i++) {
            clusters.push(this.allocate(unit, unit)[0].firstCluster);
        }
        return clusters;
    }

    /**
     * Mark clusters free.
     */
    private freeClusters(extents: MnfsExtent[]): void {
        for (const extent of extents) {
            this.state.allocated.fill(0, extent.firstCluster, extent.firstCluster + extent.clusterCount);
        }
    }

    /**
     * Mark the overflow pairs' clusters free.
     */
    private freeChain(chain: number[]): void {
        const unit = this.mirroredUnit();
        this.freeClusters(chain.map(cluster => ({firstCluster: cluster, clusterCount: unit})));
    }

    /**
     * Free every cluster that a node owns, its data and its overflow chain, and leave it with none.
     */
    private releaseStorage(node: WriterNode): void {
        this.freeClusters(node.extents);
        this.freeChain(node.overflowClusters);
        this.installStorage(node, [], []);
    }

    /**
     * Give a node its extents and the overflow chain that holds the ones past six.
     */
    private installStorage(node: WriterNode, extents: MnfsExtent[], chain: number[]): void {
        node.extents = extents;
        node.overflowClusters = chain;
        node.chainDirty = true;
        node.flags = chain.length > 0 ? node.flags | INODE_FLAG_OVERFLOW : node.flags & ~INODE_FLAG_OVERFLOW;
    }

    /**
     * Allocate the clusters for a file's contents and its overflow chain together. If the chain can't be had after
     * the data, the chain's pairs are taken first, since the longest runs that the data takes may be the only
     * pairs there are.
     *
     * @param count the clusters of data.
     * @return the extents and the chain, which are allocated.
     */
    private allocateStorage(count: number): {extents: MnfsExtent[], chain: number[]} {
        const before = new Uint8Array(this.state.allocated);
        const extents = this.allocate(count, 1);
        const need = MnfsWriter.chainBlockCount(extents.length);
        if (need === 0) {
            return {extents, chain: []};
        }
        try {
            return {extents, chain: this.allocatePairs(need)};
        } catch (e) {
            if (!(e instanceof MnfsWriteError) || e.kind !== MnfsWriteErrorKind.NO_SPACE) {
                throw e;
            }
        }

        // Start again with the chain first, and then the data from what's left.
        this.state.allocated.set(before);
        const chain = this.allocatePairs(need);
        const retried = this.allocate(count, 1);
        const retriedNeed = MnfsWriter.chainBlockCount(retried.length);
        if (retriedNeed < chain.length) {
            this.freeChain(chain.splice(retriedNeed));
        } else if (retriedNeed > chain.length) {
            chain.push(...this.allocatePairs(retriedNeed - chain.length));
        }
        return {extents: retried, chain};
    }

    /**
     * Give a mirrored node (a directory or the table) more extents, keeping its chain where it can and growing it
     * where it must.
     */
    private extendStorage(node: WriterNode, extents: MnfsExtent[]): void {
        const need = MnfsWriter.chainBlockCount(extents.length);
        const chain = node.overflowClusters.slice(0, need);
        this.freeChain(node.overflowClusters.slice(need));
        if (chain.length < need) {
            chain.push(...this.allocatePairs(need - chain.length));
        }
        this.installStorage(node, extents, chain);
    }

    /**
     * The extents with more added, merging the last one with the first added when they touch.
     */
    private static appendExtents(extents: MnfsExtent[], added: MnfsExtent[]): MnfsExtent[] {
        const result = extents.map(e => ({...e}));
        for (const extent of added) {
            const last = result[result.length - 1];
            if (last !== undefined && last.firstCluster + last.clusterCount === extent.firstCluster &&
                last.clusterCount + extent.clusterCount <= 0xFFFF) {

                last.clusterCount += extent.clusterCount;
            } else {
                result.push({...extent});
            }
        }
        return result;
    }

    // ---------------------------------------------------------------------------------------------
    // Inodes and directories.

    /**
     * Mark an inode's slot as needing to be written.
     */
    private markDirty(node: WriterNode): void {
        this.state.dirtySlots.add(node.inode);
    }

    /**
     * The number of the lowest free inode, growing the table if there's none.
     */
    private allocateInode(): number {
        const state = this.state;
        for (let number = FIRST_USER_INODE; number < state.inodeCount; number++) {
            if (!state.nodes.has(number)) {
                return number;
            }
        }
        const first = state.inodeCount;
        this.growTable();
        if (first >= this.state.inodeCount) {
            throw new MnfsWriteError("There is no room: every inode is in use, and the inode table can't have more.",
                MnfsWriteErrorKind.NO_SPACE);
        }
        return first;
    }

    /**
     * Make the inode table bigger: by a quarter, at least one pair of blocks (one cluster, or two when clusters
     * are single blocks), with zeroed blocks in both copies
     * (MNFS_SPEC.md section 6; WRITER_RULES.md section 3). The extents and size of inode 0 change, and so do both
     * superblocks, which flush() writes.
     */
    private growTable(): void {
        const state = this.state;
        const table = state.table;
        const unit = this.mirroredUnit();
        const unitBlocks = unit*this.clusterBlocks;
        const currentBlocks = table.size/BLOCK_SIZE;
        const room = Math.floor((MAX_TABLE_BLOCKS - currentBlocks)/unitBlocks);
        if (room < 1) {
            return;
        }

        let units = Math.min(room, Math.max(1, Math.floor(currentBlocks/unitBlocks/4)));
        const last = table.extents[table.extents.length - 1];
        const hint = last === undefined ? undefined : last.firstCluster + last.clusterCount;
        let added: MnfsExtent[];
        for (;;) {
            try {
                added = this.allocate(units*unit, unit, hint);
                break;
            } catch (e) {
                if (units === 1 || !(e instanceof MnfsWriteError) || e.kind !== MnfsWriteErrorKind.NO_SPACE) {
                    throw e;
                }
                units = 1;
            }
        }

        this.extendStorage(table, MnfsWriter.appendExtents(table.extents, added));
        table.size += units*unitBlocks*BLOCK_SIZE;
        const oldCount = state.inodeCount;
        state.inodeCount = Math.min(MAX_INODES, table.size/(2*INODE_SIZE));
        for (let number = oldCount; number < state.inodeCount; number++) {
            state.slotGenerations.set(number, 0);
        }
        state.tableGrown = true;
    }

    /**
     * Make a directory bigger by one cluster (two when clusters are single blocks), with every new pair of blocks
     * an empty directory block (MNFS_SPEC.md section 8).
     */
    private growDirectory(directory: WriterNode): void {
        const unit = this.mirroredUnit();
        const added = this.allocate(unit, unit);
        this.extendStorage(directory, MnfsWriter.appendExtents(directory.extents, added));
        const newBlocks = unit*this.clusterBlocks/2;
        for (let i = 0; i < newBlocks; i++) {
            directory.dirBlocks!.push(new WriterDirBlock([], new Uint8Array(2), true));
        }
        directory.size += unit*this.clusterBytes;
        this.markDirty(directory);
    }

    /**
     * Put a record into a directory: in the preferred block or else the first block with room, growing the
     * directory if none has.
     */
    private addRecord(directory: WriterNode, record: DirectoryRecordFields, preferred?: WriterDirBlock): void {
        const size = directoryRecordSize(record);
        let block = preferred !== undefined && preferred.hasRoomFor(size) ? preferred : undefined;
        block ??= directory.dirBlocks!.find(b => b.hasRoomFor(size));
        if (block === undefined) {
            this.growDirectory(directory);
            block = directory.dirBlocks!.find(b => b.hasRoomFor(size))!;
        }
        block.records.push(record);
        block.dirty = true;
    }

    /**
     * Take a record out of its directory.
     */
    private removeRecord(found: FoundRecord): void {
        found.block.records = found.block.records.filter(record => record !== found.record);
        found.block.dirty = true;
    }

    /**
     * Find the record in a directory that a name matches, in any case. Only the name counts, which is the alias's
     * text when none is stored: another entry's alias isn't a name for it (see "MNFS" in FLOPPY_FORMATS.md).
     *
     * @param exceptInode an inode whose record doesn't count.
     */
    private findRecord(directory: WriterNode, name: string, exceptInode?: number): FoundRecord | undefined {
        const folded = foldMnfsName(name);
        for (const block of directory.dirBlocks!) {
            for (const record of block.records) {
                if (record.inode !== exceptInode && foldMnfsName(record.name) === folded) {
                    return {block, record};
                }
            }
        }
        return undefined;
    }

    /**
     * Make the alias for a name in a directory (MNFS_SPEC.md section 8.2).
     *
     * @param exceptInode the inode of the object that's being renamed, whose old entry doesn't count as taken.
     * @param reservedName a name that counts as taken although no entry has it yet.
     */
    private makeAlias(directory: WriterNode, name: string, exceptInode?: number, reservedName?: string): string {
        const taken = new Set<string>();
        if (reservedName !== undefined) {
            taken.add(foldMnfsName(reservedName));
        }
        for (const block of directory.dirBlocks!) {
            for (const record of block.records) {
                if (record.inode !== exceptInode) {
                    taken.add(foldMnfsName(record.alias));
                    taken.add(foldMnfsName(record.name));
                }
            }
        }
        return makeMnfsAlias(name, candidate => taken.has(foldMnfsName(candidate)));
    }

    /**
     * Make way for a new name in a directory: if it equals another entry's alias, give that entry a new alias, since
     * no name may equal another entry's alias. The other entry keeps its name and everything else. No entry may have
     * the new name yet.
     *
     * @param exceptInode the inode of the object that's being renamed, whose old entry doesn't count.
     */
    private releaseAlias(directory: WriterNode, name: string, exceptInode?: number): void {
        const folded = foldMnfsName(name);
        for (const block of directory.dirBlocks!) {
            const index = block.records.findIndex(record =>
                record.inode !== exceptInode && foldMnfsName(record.alias) === folded);
            if (index >= 0) {
                const record = block.records[index];
                const alias = this.makeAlias(directory, record.name, record.inode, name);
                // The record can't get bigger, since its name was already stored. Copies of the state share the
                // records, so replace it rather than change it.
                block.records[index] = {...record, alias};
                block.dirty = true;
                const node = this.state.nodes.get(record.inode)!;
                node.alias = alias;
                this.markDirty(node);
                // Aliases are unique in a directory.
                return;
            }
        }
    }

    /**
     * Free a node's slot, keeping its generation so that the next object there gets the one after.
     */
    private freeNode(node: WriterNode): void {
        const state = this.state;
        state.nodes.delete(node.inode);
        state.slotGenerations.set(node.inode, node.generation);
        state.freedSlots.add(node.inode);
        state.dirtySlots.add(node.inode);
    }

    /**
     * Take a time given by the caller as a MnfsTime. A Date is an exact instant, stored as UTC.
     */
    private takeTime(time: MnfsTime | Date | undefined): MnfsTime {
        if (time === undefined) {
            return new MnfsTime(0);
        }
        let result: MnfsTime;
        if (time instanceof Date) {
            try {
                result = mnfsTimeFromDate(time);
            } catch (e) {
                throw new MnfsWriteError((e as Error).message);
            }
        } else {
            result = time;
        }
        return result;
    }

    // ---------------------------------------------------------------------------------------------
    // Paths.

    /**
     * Split a path into its names. A leading or trailing "/" is ignored.
     */
    private static splitPath(path: string): string[] {
        const parts = path.split("/");
        while (parts.length > 0 && parts[0] === "") {
            parts.shift();
        }
        while (parts.length > 0 && parts[parts.length - 1] === "") {
            parts.pop();
        }
        if (parts.some(part => part === "")) {
            throw new MnfsWriteError(`The path "${path}" has an empty name in it.`, MnfsWriteErrorKind.INVALID_PATH);
        }
        return parts;
    }

    /**
     * The root directory's node.
     */
    private root(): WriterNode {
        return this.state.nodes.get(this.mnfs.superblock.rootInode)!;
    }

    /**
     * Find what a list of names names, starting at the root.
     */
    private resolveParts(parts: string[], path: string): Resolved {
        let node = this.root();
        let parent: WriterNode | undefined;
        let found: FoundRecord | undefined;
        for (const part of parts) {
            if (!node.isDirectory) {
                throw new MnfsWriteError(`"${part}" can't be in "${path}", since the path goes through a file.`,
                    MnfsWriteErrorKind.NOT_A_DIRECTORY);
            }
            found = this.findRecord(node, part);
            if (found === undefined) {
                throw new MnfsWriteError(`There is no "${part}" in the path "${path}".`, MnfsWriteErrorKind.NOT_FOUND);
            }
            parent = node;
            node = this.state.nodes.get(found.record.inode)!;
        }
        return {node, parent, found};
    }

    /**
     * Find what a path names.
     */
    private resolve(path: string): Resolved {
        return this.resolveParts(MnfsWriter.splitPath(path), path);
    }

    /**
     * Split a path into the directory that holds it and the new name, which is valid.
     */
    private resolveNew(path: string): {directory: WriterNode, name: string} {
        const parts = MnfsWriter.splitPath(path);
        if (parts.length === 0) {
            throw new MnfsWriteError(`The path "${path}" names the root directory, not a file or directory.`,
                MnfsWriteErrorKind.INVALID_PATH);
        }
        const name = parts.pop()!;
        const directory = this.resolveParts(parts, path).node;
        if (!directory.isDirectory) {
            throw new MnfsWriteError(`The path "${path}" goes through a file.`, MnfsWriteErrorKind.NOT_A_DIRECTORY);
        }
        const problem = mnfsNameProblem(name);
        if (problem !== undefined) {
            throw new MnfsWriteError(`"${name}" isn't a name that MNFS allows: ${problem}.`,
                MnfsWriteErrorKind.INVALID_NAME);
        }
        return {directory, name};
    }

    /**
     * The path of a node, from the root, by following the parents. A node that's gone has no path.
     */
    private pathOf(node: WriterNode): string {
        const names: string[] = [];
        let current = node;
        while (current.inode !== this.root().inode) {
            const parent = this.state.nodes.get(current.parent);
            if (parent === undefined || !parent.isDirectory) {
                return "?";
            }
            let name = "?";
            for (const block of parent.dirBlocks!) {
                name = block.records.find(record => record.inode === current.inode)?.name ?? name;
            }
            names.unshift(name);
            current = parent;
        }
        return "/" + names.join("/");
    }

    /**
     * What goes before a name in a directory's path: the directory's path, or nothing for the root.
     */
    private prefixOf(directory: WriterNode): string {
        const path = this.pathOf(directory);
        return path === "/" ? "" : path;
    }

    /**
     * The writer's view of a node that a record names.
     */
    private makeEntry(record: DirectoryRecordFields, prefix: string): MnfsWriterEntry {
        const node = this.state.nodes.get(record.inode)!;
        return {
            path: prefix + "/" + record.name, name: record.name, alias: record.alias,
            type: node.isDirectory ? MnfsEntryType.DIRECTORY : MnfsEntryType.FILE, size: node.size,
            attributes: node.attributes, modified: node.modified, created: node.created, inode: node.inode,
        };
    }

    // ---------------------------------------------------------------------------------------------
    // The operations.

    /**
     * Run an operation that changes the model, putting the model back as it was if the operation throws.
     *
     * @param operation changes the model, and returns whether it changed anything.
     */
    private attempt(operation: () => boolean): void {
        this.checkNotFlushed();
        const saved = this.state.clone();
        try {
            const changed = operation();
            if (changed) {
                this.state.changeCount++;
            }
        } catch (e) {
            this.state = saved;
            throw e;
        }
    }

    /**
     * Throw if the writer has already flushed, since its model is then out of date.
     */
    private checkNotFlushed(): void {
        if (this.flushed) {
            throw new MnfsWriteError("This writer has already been flushed; make a new one.");
        }
    }

    /**
     * Whether anything has been changed since the writer was made.
     */
    public hasChanges(): boolean {
        return this.state.changeCount > 0;
    }

    /**
     * The entry that a path names, or undefined if it names nothing. "/" is the root directory, which has no
     * entry of its own, so it's undefined too.
     */
    public find(path: string): MnfsWriterEntry | undefined {
        let resolved: Resolved;
        try {
            resolved = this.resolve(path);
        } catch (e) {
            if (e instanceof MnfsWriteError && (e.kind === MnfsWriteErrorKind.NOT_FOUND ||
                e.kind === MnfsWriteErrorKind.NOT_A_DIRECTORY)) {

                return undefined;
            }
            throw e;
        }
        if (resolved.found === undefined || resolved.parent === undefined) {
            return undefined;
        }
        return this.makeEntry(resolved.found.record, this.prefixOf(resolved.parent));
    }

    /**
     * The entries of a directory, in the order that its records are in.
     *
     * @throws MnfsWriteError if the path names no directory.
     */
    public list(path: string): MnfsWriterEntry[] {
        const directory = this.resolve(path).node;
        if (!directory.isDirectory) {
            throw new MnfsWriteError(`"${path}" is a file, not a directory.`, MnfsWriteErrorKind.NOT_A_DIRECTORY);
        }
        const prefix = this.prefixOf(directory);
        return directory.dirBlocks!.flatMap(block => block.records).map(record => this.makeEntry(record, prefix));
    }

    /**
     * The contents of a file as it is now: what was written in this session, or else what the volume holds.
     *
     * @throws MnfsWriteError if the path names no file.
     */
    public readFile(path: string): Uint8Array {
        const node = this.resolve(path).node;
        if (node.isDirectory) {
            throw new MnfsWriteError(`"${path}" is a directory, not a file.`, MnfsWriteErrorKind.IS_A_DIRECTORY);
        }
        return new Uint8Array(this.contentsOf(node));
    }

    /**
     * The contents of a file node: new ones, or the old ones from the volume.
     */
    private contentsOf(node: WriterNode): Uint8Array {
        if (node.contents !== undefined) {
            return node.contents;
        }
        const entry = this.oldEntries.get(node.inode);
        return entry === undefined ? new Uint8Array(0) : this.mnfs.readFile(entry);
    }

    /**
     * Refuse to change a file that's read-only or a system file, unless the caller insists, and the file that the
     * volume starts from, always.
     */
    private checkChangeable(node: WriterNode, path: string, force: boolean | undefined, whatFor: string,
                            boot: boolean): void {

        if (boot && node.inode === this.bootInode) {
            throw new MnfsWriteError(`"${path}" is the system image that the volume starts from, so it can't be ` +
                `${whatFor}.`, MnfsWriteErrorKind.BOOT_FILE);
        }
        if ((node.attributes & PROTECTED_ATTRIBUTES) !== 0 && force !== true) {
            throw new MnfsWriteError(`"${path}" is read-only or a system file, so it can't be ${whatFor} unless ` +
                "you insist.", MnfsWriteErrorKind.PROTECTED);
        }
    }

    /**
     * Create a file, or replace an existing file's contents.
     *
     * A new file gets the lowest free inode, an alias (MNFS_SPEC.md section 8.2), the attributes given or just
     * archive, and the time given as both its created and its modified time. If its name equals another entry's
     * alias, that entry gets a new alias. A replaced file keeps its inode and created time, gets the archive
     * attribute, and the given modified time; its old clusters are freed first, so the new contents may use them.
     *
     * @param path the file's path, such as "/DOCS/Letter.txt".
     * @param contents the file's bytes.
     * @param options what to do if it exists, and its time and attributes.
     * @throws MnfsWriteError if it can't be done. The writer is then as it was.
     */
    public writeFile(path: string, contents: Uint8Array, options: MnfsWriteFileOptions = {}): void {
        this.attempt(() => {
            const {directory, name} = this.resolveNew(path);
            if (contents.length > 0xFFFFFFFF) {
                throw new MnfsWriteError("The file is larger than MNFS allows.", MnfsWriteErrorKind.TOO_LARGE);
            }
            const existing = this.findRecord(directory, name);
            const time = this.takeTime(options.time);
            let recordLength: number | undefined = undefined;
            if (options.recordLength !== undefined) {
                if (!Number.isInteger(options.recordLength) || options.recordLength < 1 || options.recordLength > 256) {
                    throw new MnfsWriteError(`The record length ${options.recordLength} isn't from 1 to 256.`);
                }
                // The inode stores 256 as 0.
                recordLength = options.recordLength & 0xFF;
            }
            const data = new Uint8Array(contents);
            const clusterCount = Math.ceil(data.length/this.clusterBytes);

            if (existing !== undefined) {
                const node = this.state.nodes.get(existing.record.inode)!;
                if (node.isDirectory) {
                    throw new MnfsWriteError(`"${path}" is a directory, so a file can't be written over it.`,
                        MnfsWriteErrorKind.IS_A_DIRECTORY);
                }
                if (options.replace !== true) {
                    throw new MnfsWriteError(`"${path}" already exists.`, MnfsWriteErrorKind.EXISTS);
                }
                this.checkChangeable(node, path, options.force, "replaced", true);
                this.releaseStorage(node);
                const storage = this.allocateStorage(clusterCount);
                this.installStorage(node, storage.extents, storage.chain);
                node.contents = data;
                node.size = data.length;
                node.attributes |= MnfsAttribute.ARCHIVE;
                node.modified = time;
                if (recordLength !== undefined) {
                    node.lrl = recordLength;
                }
                this.markDirty(node);
                return true;
            }

            const storage = this.allocateStorage(clusterCount);
            const inode = this.allocateInode();
            this.releaseAlias(directory, name);
            const alias = this.makeAlias(directory, name);
            const node = new WriterNode({
                inode, type: INODE_TYPE_FILE, attributes: (options.attributes ?? MnfsAttribute.ARCHIVE) & ALL_ATTRIBUTES,
                generation: ((this.state.slotGenerations.get(inode) ?? 0) + 1) & 0xFFFF, size: data.length,
                parent: directory.inode, alias, lrl: recordLength ?? 0, flags: 0, modified: time, created: time, extents: [],
                overflowClusters: [], raw: new Uint8Array(INODE_SIZE),
            });
            this.installStorage(node, storage.extents, storage.chain);
            node.contents = data;
            this.state.nodes.set(inode, node);
            this.state.slotGenerations.delete(inode);
            this.state.freedSlots.delete(inode);
            this.markDirty(node);
            this.addRecord(directory, {inode, name, alias});
            return true;
        });
    }

    /**
     * Delete a file, freeing its clusters and its inode.
     *
     * @param path the file's path.
     * @param options whether to delete a read-only or system file.
     * @throws MnfsWriteError if it's a directory, protected, or the system image, or doesn't exist.
     */
    public deleteFile(path: string, options: MnfsDeleteOptions = {}): void {
        this.attempt(() => {
            const resolved = this.resolve(path);
            if (resolved.found === undefined) {
                throw new MnfsWriteError(`The path "${path}" names the root directory.`,
                    MnfsWriteErrorKind.INVALID_PATH);
            }
            const node = resolved.node;
            if (node.isDirectory) {
                throw new MnfsWriteError(`"${path}" is a directory; remove it as a directory.`,
                    MnfsWriteErrorKind.IS_A_DIRECTORY);
            }
            this.checkChangeable(node, path, options.force, "deleted", true);
            this.removeRecord(resolved.found);
            this.releaseStorage(node);
            this.freeNode(node);
            return true;
        });
    }

    /**
     * Make an empty directory: one cluster, or two when clusters are single blocks, of empty directory blocks.
     *
     * @param path the new directory's path.
     * @param options its time.
     * @throws MnfsWriteError if the name is taken or isn't valid, or there's no room.
     */
    public makeDirectory(path: string, options: MnfsMakeDirectoryOptions = {}): void {
        this.attempt(() => {
            const {directory, name} = this.resolveNew(path);
            const existing = this.findRecord(directory, name);
            if (existing !== undefined) {
                throw new MnfsWriteError(`"${path}" already exists.`, MnfsWriteErrorKind.EXISTS);
            }
            const time = this.takeTime(options.time);
            const unit = this.mirroredUnit();
            const extents = this.allocate(unit, unit);
            const inode = this.allocateInode();
            this.releaseAlias(directory, name);
            const alias = this.makeAlias(directory, name);
            const node = new WriterNode({
                inode, type: INODE_TYPE_DIRECTORY, attributes: 0,
                generation: ((this.state.slotGenerations.get(inode) ?? 0) + 1) & 0xFFFF,
                size: unit*this.clusterBytes, parent: directory.inode, alias, lrl: 0, flags: INODE_FLAG_MIRRORED,
                modified: time, created: time, extents: [], overflowClusters: [], raw: new Uint8Array(INODE_SIZE),
            });
            this.installStorage(node, extents, []);
            node.dirBlocks = [];
            for (let i = 0; i < unit*this.clusterBlocks/2; i++) {
                node.dirBlocks.push(new WriterDirBlock([], new Uint8Array(2), true));
            }
            this.state.nodes.set(inode, node);
            this.state.slotGenerations.delete(inode);
            this.state.freedSlots.delete(inode);
            this.markDirty(node);
            this.addRecord(directory, {inode, name, alias});
            return true;
        });
    }

    /**
     * Remove an empty directory, freeing its clusters and its inode.
     *
     * @param path the directory's path.
     * @param options whether to remove a directory that's read-only or a system directory.
     * @throws MnfsWriteError if it's the root, isn't empty, or isn't a directory.
     */
    public removeDirectory(path: string, options: MnfsDeleteOptions = {}): void {
        this.attempt(() => {
            const resolved = this.resolve(path);
            if (resolved.found === undefined) {
                throw new MnfsWriteError("The root directory can't be removed.", MnfsWriteErrorKind.INVALID_PATH);
            }
            const node = resolved.node;
            if (!node.isDirectory) {
                throw new MnfsWriteError(`"${path}" is a file, not a directory.`, MnfsWriteErrorKind.NOT_A_DIRECTORY);
            }
            if (node.dirBlocks!.some(block => block.records.length > 0)) {
                throw new MnfsWriteError(`The directory "${path}" isn't empty.`, MnfsWriteErrorKind.NOT_EMPTY);
            }
            this.checkChangeable(node, path, options.force, "removed", false);
            this.removeRecord(resolved.found);
            this.releaseStorage(node);
            this.freeNode(node);
            return true;
        });
    }

    /**
     * Rename a file or directory, or move it into another directory, or both. The object keeps its inode, times,
     * and attributes; its alias is made again for its new place (MNFS_SPEC.md section 8.2). A name that's the same
     * apart from case is a rename. A new name that doesn't fit in its directory block goes into a block that has
     * room, and the directory grows if none has.
     *
     * @param path the object's path.
     * @param newPath its new path: the directory it goes into and its new name.
     * @throws MnfsWriteError if the new name is taken or invalid, the new directory doesn't exist, a directory
     * would go into itself, or the object is the system image and would move.
     */
    public rename(path: string, newPath: string): void {
        this.attempt(() => {
            const source = this.resolve(path);
            if (source.found === undefined || source.parent === undefined) {
                throw new MnfsWriteError("The root directory can't be renamed.", MnfsWriteErrorKind.INVALID_PATH);
            }
            const node = source.node;
            const {directory, name} = this.resolveNew(newPath);

            // A directory can't go into itself or any directory below it.
            if (node.isDirectory) {
                let current = directory;
                for (;;) {
                    if (current.inode === node.inode) {
                        throw new MnfsWriteError(`The directory "${path}" can't be moved into itself.`,
                            MnfsWriteErrorKind.INVALID_MOVE);
                    }
                    if (current.inode === this.root().inode) {
                        break;
                    }
                    current = this.state.nodes.get(current.parent)!;
                }
            }
            if (directory !== source.parent && node.inode === this.bootInode) {
                throw new MnfsWriteError(`"${path}" is the system image that the volume starts from, so it can't be ` +
                    "moved.", MnfsWriteErrorKind.BOOT_FILE);
            }
            const conflict = this.findRecord(directory, name, node.inode);
            if (conflict !== undefined) {
                throw new MnfsWriteError(`"${name}" can't be used, since the directory already has an entry named ` +
                    `"${conflict.record.name}".`, MnfsWriteErrorKind.EXISTS);
            }
            if (directory === source.parent && source.found.record.name === name) {
                return false;
            }

            this.releaseAlias(directory, name, node.inode);
            const alias = this.makeAlias(directory, name, node.inode);
            this.removeRecord(source.found);
            this.addRecord(directory, {inode: node.inode, name, alias},
                directory === source.parent ? source.found.block : undefined);
            node.parent = directory.inode;
            node.alias = alias;
            this.markDirty(node);
            return true;
        });
    }

    /**
     * Change attributes of a file or directory. The ones that are undefined in the changes are left alone.
     *
     * @param path the object's path.
     * @param changes the attributes to set or clear.
     */
    public setAttributes(path: string, changes: MnfsAttributeChanges): void {
        this.attempt(() => {
            const resolved = this.resolve(path);
            if (resolved.found === undefined) {
                throw new MnfsWriteError("The root directory's attributes can't be changed.",
                    MnfsWriteErrorKind.INVALID_PATH);
            }
            const node = resolved.node;
            let attributes = node.attributes;
            const apply = (bit: MnfsAttribute, value: boolean | undefined): void => {
                if (value !== undefined) {
                    attributes = value ? attributes | bit : attributes & ~bit;
                }
            };
            apply(MnfsAttribute.READ_ONLY, changes.readOnly);
            apply(MnfsAttribute.SYSTEM, changes.system);
            apply(MnfsAttribute.HIDDEN, changes.hidden);
            apply(MnfsAttribute.ARCHIVE, changes.archive);
            apply(MnfsAttribute.EXECUTABLE, changes.executable);
            if (attributes === node.attributes) {
                return false;
            }
            node.attributes = attributes;
            this.markDirty(node);
            return true;
        });
    }

    // ---------------------------------------------------------------------------------------------
    // Flushing.

    /**
     * The paths (after the change) of the files that the change left alone and that already had sectors that
     * couldn't be read, a missing sector or a data CRC error. They are no better afterwards, which is why the
     * change isn't refused (WRITER_RULES.md section 8, step 7), but the caller should say so. Empty until
     * {@link flush} has succeeded.
     */
    public get alreadyDamagedFiles(): readonly string[] {
        return this.damagedFilesBefore;
    }

    /**
     * Write every change to the overlay, decode it again, and check that it is what was meant. With no changes,
     * nothing is written, and the volume is verified all the same.
     *
     * @return the volume decoded from the changed overlay.
     * @throws MnfsWriteError if the result differs from what was intended. The overlay then holds the change, and
     * the caller must discard it.
     */
    public flush(): Mnfs {
        this.checkNotFlushed();
        const state = this.state;

        // What the files that stay hold, and which of their sectors can't be read, before anything is written.
        const contentsBefore = new Map<number, FileBefore>();
        for (const node of state.nodes.values()) {
            if (node.type === INODE_TYPE_FILE && node.inode !== BAD_CLUSTER_INODE && node.contents === undefined) {
                const entry = this.oldEntries.get(node.inode);
                if (entry === undefined) {
                    contentsBefore.set(node.inode, {bytes: new Uint8Array(0), damage: ""});
                } else {
                    const read = this.mnfs.readFileWithDamage(entry);
                    contentsBefore.set(node.inode, {bytes: read.binary, damage: damageSignature(read.damage)});
                }
            }
        }

        // Every block as it is now, to show that the ones we don't mean to write are as they were.
        const blocksBefore: (Uint8Array | undefined)[] = [];
        for (let lsn = 0; lsn < this.blocks.blockCount; lsn++) {
            blocksBefore.push(this.overlay.readSector(this.blocks.position(lsn))?.data);
        }
        const positionsBefore = new Set(this.overlay.getChangedPositions().map(position => position.key()));

        const writes = new Map<number, Uint8Array>();
        if (state.changeCount > 0) {
            this.planWrites(writes);
            this.writeBlocks(writes);
        }

        const after = decodeMnfs(this.overlay);
        if (after === undefined) {
            throw new MnfsWriteError("After the change, the volume can't be opened.");
        }
        this.verify(after, contentsBefore, writes, blocksBefore, positionsBefore);
        this.flushed = true;
        return after;
    }

    /**
     * Work out every block to write.
     *
     * @param writes the blocks by number, to which this adds.
     */
    private planWrites(writes: Map<number, Uint8Array>): void {
        const state = this.state;
        const superblock = this.mnfs.superblock;
        const putPair = (lsnA: number, bytes: Uint8Array): void => {
            writes.set(lsnA, bytes);
            writes.set(lsnA + 1, bytes);
        };

        // The nodes that hold data, chains, and directories, in inode order.
        const nodes = [...state.nodes.values()].sort((a, b) => a.inode - b.inode);

        // The contents of files that were written.
        for (const node of nodes) {
            if (node.type === INODE_TYPE_FILE && node.contents !== undefined) {
                const lsns = this.extentLsns(node.extents);
                lsns.forEach((lsn, i) => {
                    const block = new Uint8Array(BLOCK_SIZE);
                    block.set(node.contents!.subarray(i*BLOCK_SIZE, (i + 1)*BLOCK_SIZE));
                    writes.set(lsn, block);
                });
            }
        }

        // The overflow blocks of nodes whose extents changed, and the table's.
        for (const node of [state.table, ...nodes]) {
            if (node.chainDirty) {
                node.overflowClusters.forEach((cluster, i) => {
                    const first = MAX_INLINE_EXTENTS + i*MAX_OVERFLOW_EXTENTS;
                    const next = i + 1 < node.overflowClusters.length ? node.overflowClusters[i + 1] : NO_CLUSTER;
                    putPair(this.lsnOfCluster(cluster), encodeOverflowBlock(node.inode, node.generation, i, next,
                        node.extents.slice(first, first + MAX_OVERFLOW_EXTENTS)));
                });
            }
        }

        // The directory blocks that changed.
        for (const node of nodes) {
            if (node.isDirectory) {
                const lsns = this.extentLsns(node.extents);
                node.dirBlocks!.forEach((block, j) => {
                    if (block.dirty) {
                        putPair(lsns[2*j], encodeDirectoryBlock(node.inode, block.records, block.undefinedBytes));
                    }
                });
            }
        }

        // The inode table: blocks with a changed slot, and every block that was added.
        const tableLsns = this.extentLsns(state.table.extents);
        const tableBlockCount = Math.floor(tableLsns.length/2);
        const dirtyBlocks = new Set<number>();
        for (const number of state.dirtySlots) {
            dirtyBlocks.add(number >> 2);
        }
        for (let j = this.originalTableBlocks; j < tableBlockCount; j++) {
            dirtyBlocks.add(j);
        }
        for (const j of [...dirtyBlocks].sort((a, b) => a - b)) {
            const block = new Uint8Array(BLOCK_SIZE);
            if (j < this.originalTableBlocks) {
                // Start from what's there, so that the slots that didn't change are kept as they are.
                block.set(this.blocks.readPair(this.originalTableLsns[2*j], this.originalTableLsns[2*j + 1],
                    isInodeBlockValid) ?? new Uint8Array(BLOCK_SIZE));
            }
            for (let s = 0; s < INODES_PER_BLOCK; s++) {
                const number = j*INODES_PER_BLOCK + s;
                const node = state.nodes.get(number);
                if (node !== undefined) {
                    if (state.dirtySlots.has(number)) {
                        const slot = new Uint8Array(node.raw);
                        encodeInodeSlot(node.toInode(), slot);
                        block.set(slot, s*INODE_SIZE);
                    }
                } else if (state.freedSlots.has(number)) {
                    block.set(encodeFreedInodeSlot(state.slotGenerations.get(number) ?? 0), s*INODE_SIZE);
                }
            }
            putPair(tableLsns[2*j], block);
        }

        // The bitmap pairs that changed.
        for (let pair = 0; pair < superblock.bitmapPairs; pair++) {
            const block = encodeBitmapBlock(state.allocated, pair);
            if (!bytesEqual(block, this.originalBitmap[pair])) {
                putPair(superblock.bitmapStart + 2*pair, block);
            }
        }

        // The new intent block.
        putPair(superblock.intentLsn, this.makeIntentBlock());

        // The superblocks, when inode 0 changed.
        if (state.tableGrown) {
            const block = encodeSuperblock({
                ...superblock,
                freeClustersHint: this.freeClusterCount(),
                inodesHint: state.inodeCount,
                tableInode: state.table.toInode(),
            }, this.blocks.readGood(0)!);
            writes.set(0, block);
            writes.set(this.blocks.blockCount - 1, block);
        }
    }

    /**
     * Make the new intent block: operation 0, the next sequence number, the volume's ID, the operation time (zero if
     * the creator gave none, or it can't be stored), and the state tag chained from the old one (MNFS_SPEC.md
     * section 7).
     */
    private makeIntentBlock(): Uint8Array {
        const old = this.mnfs.intent;
        return encodeIntentBlock({
            sequence: ((old?.sequence ?? 0) + 1) >>> 0,
            operation: MnfsOperation.NONE,
            inodeA: 0,
            inodeB: 0,
            inodeC: 0,
            name: "",
            volumeId: this.mnfs.superblock.volumeId,
            tag: 0,
            time: this.operationMnfsTime(),
        }, old?.tag ?? 0);
    }

    /**
     * The operation time as an MNFS time, an exact UTC moment, or zero if there's none or it's out of range.
     */
    private operationMnfsTime(): MnfsTime {
        if (this.operationTime === undefined) {
            return new MnfsTime(0);
        }
        try {
            return mnfsTimeFromDate(this.operationTime);
        } catch (e) {
            if (e instanceof RangeError) {
                return new MnfsTime(0);
            }
            throw e;
        }
    }

    /**
     * Write blocks to the overlay, after checking that each can be written.
     *
     * @throws MnfsWriteError if a block has no sector that can be written, which no allocation should lead to.
     */
    private writeBlocks(writes: Map<number, Uint8Array>): void {
        for (const lsn of writes.keys()) {
            const position = this.blocks.position(lsn);
            const problem = findWritableSector(this.overlay, position, BLOCK_SIZE);
            if (typeof problem === "string") {
                throw new MnfsWriteError(`Block ${lsn} (cylinder ${position.cylinderNumber}, side ${position.side}, ` +
                    `sector ${position.sectorNumber}) can't be written: ${problem}.`);
            }
        }
        for (const [lsn, bytes] of writes) {
            this.overlay.writeSector(this.blocks.position(lsn), bytes);
        }
    }

    /**
     * Check the decoded overlay against what the writer meant (WRITER_RULES.md section 8, step 4).
     *
     * @param after the volume decoded from the changed overlay.
     * @param contentsBefore the contents and unreadable sectors of each file that stays as it was, by inode.
     * @param writes the blocks that the writer meant to write.
     * @param blocksBefore the data of every block before the writes.
     * @param positionsBefore the keys of the sectors that the overlay had changed before the writes.
     * @throws MnfsWriteError if anything is wrong.
     */
    private verify(after: Mnfs, contentsBefore: Map<number, FileBefore>, writes: Map<number, Uint8Array>,
                   blocksBefore: (Uint8Array | undefined)[], positionsBefore: Set<string>): void {
        const state = this.state;
        const fail: (reason: string) => never = reason => {
            throw new MnfsWriteError(`After the change, the volume doesn't read back as it should: ${reason}`);
        };

        if (after.superblockUsed !== MnfsSuperblockUsed.PRIMARY || after.staleBackup) {
            fail("it is opened from its backup superblock.");
        }
        if (after.problems.length > 0) {
            fail(`reading it reports "${after.problems[0].reason}" for ${after.problems[0].path}.`);
        }
        const result = checkMnfs(after);
        if (result.verdict !== MnfsVerdict.CLEAN) {
            fail(`it checks as ${mnfsVerdictToString(result.verdict)}. ${result.findings[0]?.message ?? ""}`);
        }

        // The volume's identity and size.
        const before = this.mnfs.superblock;
        const sb = after.superblock;
        if (sb.volumeId !== before.volumeId || sb.label !== before.label || sb.created.raw !== before.created.raw ||
            sb.blocks !== before.blocks || sb.dataStart !== before.dataStart || sb.clusters !== before.clusters) {

            fail("its identity or layout changed.");
        }
        if (after.inodeCount !== state.inodeCount) {
            fail(`it has ${after.inodeCount} inodes instead of ${state.inodeCount}.`);
        }
        if (after.freeClusters !== this.freeClusterCount()) {
            fail(`it has ${after.freeClusters} free clusters instead of ${this.freeClusterCount()}.`);
        }

        // The tree, with every file's contents.
        const expected = this.expectedTree();
        if (after.entries.length !== expected.length) {
            fail(`it has ${after.entries.length} entries instead of ${expected.length}.`);
        }
        const actualByPath = new Map(after.entries.map(entry => [entry.path, entry]));
        for (const item of expected) {
            const actual = actualByPath.get(item.path);
            if (actual === undefined) {
                fail(`${item.path} is missing.`);
            }
            const node = item.node;
            const type = node.isDirectory ? MnfsEntryType.DIRECTORY : MnfsEntryType.FILE;
            if (actual.type !== type || actual.size !== node.size || actual.attributes !== node.attributes ||
                actual.alias !== node.alias || actual.inode !== node.inode || actual.generation !== node.generation ||
                actual.parent !== node.parent || actual.modified.raw !== node.modified.raw ||
                actual.created.raw !== node.created.raw || actual.lrl !== node.lrl || !actual.nameHashIsRight ||
                actual.errors.length > 0) {

                fail(`${item.path} has the wrong fields.`);
            }
            if (!node.isDirectory) {
                // A file that stays reads back as it did, damage and all, since the check doesn't read data and
                // a volume can be clean with a file whose sectors can't be read (WRITER_RULES.md section 8,
                // step 7). A file that was written must read back with no damage.
                const before = contentsBefore.get(node.inode);
                const wanted = node.contents ?? before!.bytes;
                const read = after.readFileWithDamage(actual);
                const damage = damageSignature(read.damage);
                if (damage !== (before?.damage ?? "") || !bytesEqual(read.binary, wanted)) {
                    fail(`${item.path} doesn't read back with its contents.`);
                }
                if (damage !== "") {
                    this.damagedFilesBefore.push(item.path);
                }
            }
        }

        // Only the blocks that the writer meant to write were written, and every other block is as it was.
        const meant = new Set([...writes.keys()].map(lsn => this.blocks.position(lsn).key()));
        for (const position of this.overlay.getChangedPositions()) {
            if (!meant.has(position.key()) && !positionsBefore.has(position.key())) {
                fail("it wrote blocks that it didn't mean to.");
            }
        }
        for (const [lsn, bytes] of writes) {
            const now = this.overlay.readSector(this.blocks.position(lsn))?.data;
            if (now === undefined || !bytesEqual(now, bytes)) {
                fail(`block ${lsn} doesn't hold what was written.`);
            }
        }
        if (state.changeCount > 0) {
            const intent = after.intent;
            const wanted = this.mnfs.intent;
            if (intent === undefined || intent.sequence !== (((wanted?.sequence ?? 0) + 1) >>> 0) ||
                intent.operation !== MnfsOperation.NONE || intent.volumeId !== sb.volumeId) {

                fail("its intent block didn't move on.");
            }
        }
        for (let lsn = 0; lsn < this.blocks.blockCount; lsn++) {
            const old = blocksBefore[lsn];
            const now = this.overlay.readSector(this.blocks.position(lsn))?.data;
            const same = old === undefined ? now === undefined : now !== undefined && bytesEqual(old, now);
            if (!writes.has(lsn) && !same) {
                fail(`block ${lsn} changed and wasn't meant to.`);
            }
        }
    }

    /**
     * The files and directories that the model has, with their paths, parents first.
     */
    private expectedTree(): {path: string, node: WriterNode}[] {
        const items: {path: string, node: WriterNode}[] = [];
        const walk = (directory: WriterNode, prefix: string): void => {
            for (const block of directory.dirBlocks!) {
                for (const record of block.records) {
                    const node = this.state.nodes.get(record.inode);
                    if (node === undefined) {
                        throw new MnfsWriteError(`The record for ${prefix}/${record.name} names a free inode.`);
                    }
                    const path = prefix + "/" + record.name;
                    items.push({path, node});
                    if (node.isDirectory) {
                        walk(node, path);
                    }
                }
            }
        };
        walk(this.root(), "");
        return items;
    }
}

/**
 * What a file held before a change, for checking that it reads back the same.
 */
interface FileBefore {
    /** The bytes the file read as. */
    bytes: Uint8Array;
    /** The unreadable sectors, as {@link damageSignature} says; empty if there were none. */
    damage: string;
}

/**
 * The sectors of a file that couldn't be read, as one string, so that two reads can be compared. It's empty if every
 * sector was read.
 *
 * @param damage what reading the file found.
 */
function damageSignature(damage: FileDamage): string {
    const keys = (positions: SectorPosition[]): string => positions.map(position => position.key()).sort().join(",");
    if (damage.crcErrorSectors.length === 0 && damage.missingSectors.length === 0) {
        return "";
    }
    return "crc:" + keys(damage.crcErrorSectors) + ";missing:" + keys(damage.missingSectors);
}

/**
 * Whether two byte arrays hold the same bytes.
 */
function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) {
        return false;
    }
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) {
            return false;
        }
    }
    return true;
}
