/**
 * Classes for detecting and reading MNFS volumes, the native file system of MyDOS/80 (a TRS-80 Model III
 * and 4 operating system by Jim McCusker). See "MNFS" in FLOPPY_FORMATS.md.
 *
 * The format is specified by Jim McCusker's developer package, https://github.com/jmccusker/mnfs (version 0.9.0
 * is the one this was written from; its format is MNFS 1.0, draft revision 2). Comments here cite the package's
 * documents by name and section, such as "MNFS_SPEC.md section 6". This reads volumes only. It doesn't check
 * them for validity beyond what's needed to read (MnfsCheck.ts does that), and it doesn't write them
 * (MnfsWriter.ts does).
 */

import {assertNever} from "z80-base";
import {concatByteArrays} from "teamten-ts-utils";
import {FileDamage, type FloppyFileContents} from "./FileDamage.js";
import {SectorPosition} from "./FloppyDisk.js";
import type {DiskVolume} from "./DiskVolume.js";
import type {FloppyDirEntry, FloppyFileSystem} from "./FloppyFileSystem.js";
import {
    MnfsTime, MnfsTimeKind, MnfsAttribute, mnfsAttributesToStrings,
    type MnfsExtent, type MnfsInode, type MnfsSuperblock, mnfsNameHash, BLOCK_SIZE,
    SUPERBLOCK_MAGIC, MKFS_MAGIC, CLUSTERS_PER_BITMAP_PAIR, NO_CLUSTER, INODE_SIZE, INODES_PER_BLOCK, MAX_INODES,
    MAX_OVERFLOW_BLOCKS, readU16, readU32, hasMagic, parseInodeSlot, isInodeBlockValid,
    SuperblockStatus, parseSuperblock, isMkfsMarker, MnfsBlockStatus, MnfsBlocks, type DirectoryRecord,
    parseDirectoryRecords, isDirectoryBlockValid, isBitmapBlockValid, isOverflowBlockValid, isIntentBlockValid,
    type MnfsIntent, parseIntentBlock, INODE_TYPE_FREE, INODE_TYPE_FILE, INODE_TYPE_DIRECTORY,
} from "./MnfsFormat.js";
import {DatePrecision} from "./DatePrecision.js";

// The parts of the format that are public API. The rest of MnfsFormat.ts is internal to trs80-base.
export {
    MnfsTime, MnfsTimeKind, mnfsTimeKindToString, MnfsAttribute, mnfsAttributeToString, mnfsAttributesToStrings,
    type MnfsExtent, type MnfsInode, type MnfsSuperblock, type MnfsIntent, isMnfsBootable, mnfsCrc16, mnfsNameHash,
    mnfsTimeFromDate, mnfsNameProblem, foldMnfsName,
} from "./MnfsFormat.js";

/**
 * Whether an entry is a file or a directory.
 */
export enum MnfsEntryType {
    FILE,
    DIRECTORY,
}

/**
 * The words for an entry type, as the package's expectation files spell them.
 */
export function mnfsEntryTypeToString(type: MnfsEntryType): string {
    switch (type) {
        case MnfsEntryType.FILE:
            return "file";
        case MnfsEntryType.DIRECTORY:
            return "directory";
        default:
            assertNever(type);
    }
}

/**
 * The operations that the intent block can name (MNFS_SPEC.md section 7). An intent block can hold a number that
 * isn't one of these.
 */
export enum MnfsOperation {
    NONE = 0,
    CREATE_FILE = 1,
    WRITE_FILE = 2,
    DELETE_FILE = 3,
    RENAME = 4,
    MAKE_DIRECTORY = 5,
    DELETE_DIRECTORY = 6,
    GROW_INODE_TABLE = 7,
}

/**
 * What identifyMnfs() found.
 */
export enum MnfsIdentifyKind {
    // Not an MNFS volume.
    NONE,
    // A valid primary superblock in block 0.
    PRIMARY,
    // Block 0 is no valid superblock, but the backup in the last block is.
    BACKUP,
    // A sealed superblock with the magic, but another version, block size, draft revision, or incompatible
    // features. The volume must be refused, and the backup isn't tried (MNFS_SPEC.md section 3.1).
    REFUSED,
    // No valid superblock, but the marker of an unfinished format (MNFS_SPEC.md section 10).
    UNFINISHED,
    // The disk has data in block 0 that isn't MNFS's, and a valid backup superblock in its last block. The
    // backup may be what an older volume left, so it should be used only when the user asks, or when no other
    // format fits (background/DETECTION.md).
    FOREIGN_BACKUP,
}

/**
 * The result of identifyMnfs().
 */
export interface MnfsIdentification {
    kind: MnfsIdentifyKind;
    // The superblock that was found: for PRIMARY, BACKUP, and FOREIGN_BACKUP.
    superblock: MnfsSuperblock | undefined;
    // For REFUSED, what the volume has that we don't accept.
    reason: string | undefined;
}

/**
 * Decide whether the floppy holds an MNFS volume, by the rules of MNFS_SPEC.md section 3.1 and
 * background/DETECTION.md. This reads block 0 and, if that isn't a valid superblock, the last block.
 */
export function identifyMnfs(disk: DiskVolume): MnfsIdentification {
    return identifyWithBlocks(new MnfsBlocks(disk));
}

/**
 * Do identifyMnfs() with blocks that the caller has made.
 */
function identifyWithBlocks(blocks: MnfsBlocks): MnfsIdentification {
    const found = (kind: MnfsIdentifyKind, superblock: MnfsSuperblock | undefined,
                   reason: string | undefined): MnfsIdentification => ({kind, superblock, reason});
    const blockCount = blocks.blockCount;

    // Block 0 first. A valid one is the volume. A sealed one of another revision refuses it.
    const first = blocks.read(0);
    const firstData = first.status === MnfsBlockStatus.GOOD ? first.data : undefined;
    if (firstData !== undefined) {
        const parse = parseSuperblock(firstData, blockCount);
        switch (parse.status) {
            case SuperblockStatus.VALID:
                return found(MnfsIdentifyKind.PRIMARY, parse.superblock, undefined);
            case SuperblockStatus.REFUSED:
                return found(MnfsIdentifyKind.REFUSED, undefined, parse.reason);
            case SuperblockStatus.INVALID:
                break;
            default:
                assertNever(parse.status);
        }
    }

    // The backup in the last block, with N from the device's size.
    const lastData = blockCount >= 2 ? blocks.readGood(blockCount - 1) : undefined;
    const lastParse = lastData === undefined ? undefined : parseSuperblock(lastData, blockCount);

    // Block 0 holds something that's neither MNFS nor an unfinished format: the disk may belong to another system now.
    const firstIsForeign = firstData !== undefined && !firstData.every(b => b === 0) &&
        !hasMagic(firstData, SUPERBLOCK_MAGIC) && !hasMagic(firstData, MKFS_MAGIC);
    if (firstIsForeign) {
        if (lastParse?.status === SuperblockStatus.VALID) {
            return found(MnfsIdentifyKind.FOREIGN_BACKUP, lastParse.superblock, undefined);
        }
        return found(MnfsIdentifyKind.NONE, undefined, undefined);
    }

    if (lastParse?.status === SuperblockStatus.VALID) {
        return found(MnfsIdentifyKind.BACKUP, lastParse.superblock, undefined);
    }
    if (lastParse?.status === SuperblockStatus.REFUSED) {
        return found(MnfsIdentifyKind.REFUSED, undefined, lastParse.reason);
    }
    if ((firstData !== undefined && isMkfsMarker(firstData)) || (lastData !== undefined && isMkfsMarker(lastData))) {
        return found(MnfsIdentifyKind.UNFINISHED, undefined, undefined);
    }
    return found(MnfsIdentifyKind.NONE, undefined, undefined);
}

/**
 * Which superblock a volume was opened from.
 */
export enum MnfsSuperblockUsed {
    PRIMARY,
    BACKUP,
}

/**
 * The words for which superblock was used, as the package's expectation files spell them.
 */
export function mnfsSuperblockUsedToString(used: MnfsSuperblockUsed): string {
    switch (used) {
        case MnfsSuperblockUsed.PRIMARY:
            return "primary";
        case MnfsSuperblockUsed.BACKUP:
            return "backup";
        default:
            assertNever(used);
    }
}

/**
 * The block that holds the superblock that a volume was opened from.
 *
 * @param used which superblock it was.
 * @param blockCount the blocks on the volume, whose last block holds the backup.
 */
export function mnfsSuperblockUsedLsn(used: MnfsSuperblockUsed, blockCount: number): number {
    switch (used) {
        case MnfsSuperblockUsed.PRIMARY:
            return 0;
        case MnfsSuperblockUsed.BACKUP:
            return blockCount - 1;
        default:
            assertNever(used);
    }
}

/**
 * Something wrong with an entry or with what a directory names, found while reading the volume.
 */
export interface MnfsProblem {
    // The path of the entry, "/" for the root directory, or "inode N" when there's no path.
    path: string;
    // Why, as a short phrase.
    reason: string;
}

/**
 * The fields of an MnfsEntry.
 */
export interface MnfsEntryFields {
    path: string;
    name: string;
    alias: string;
    type: MnfsEntryType;
    attributes: number;
    lrl: number;
    modified: MnfsTime;
    created: MnfsTime;
    inode: number;
    generation: number;
    parent: number;
    size: number;
    extents: MnfsExtent[];
    overflowChain: number[];
    nameHashIsRight: boolean;
}

/**
 * A file or directory of an MNFS volume.
 */
export class MnfsEntry implements FloppyDirEntry {
    // The full path, starting with "/", such as "/DOCS/LEVEL2/S20000.DAT".
    public readonly path: string;
    // The last part of the path: the stored name, or the alias's text when none is stored.
    public readonly name: string;
    // The text of the alias in the directory record, such as "S20000.DAT".
    public readonly alias: string;
    public readonly type: MnfsEntryType;
    // The attribute bits (see MnfsAttribute).
    public readonly attributes: number;
    // The stored logical record length byte, which is 0 for 256.
    public readonly lrl: number;
    public readonly modified: MnfsTime;
    public readonly created: MnfsTime;
    // The inode number, and its generation.
    public readonly inode: number;
    public readonly generation: number;
    // The inode's parent field.
    public readonly parent: number;
    // The exact size in bytes, from the inode.
    public readonly size: number;
    // Every extent, the inline ones and then the ones in the overflow chain.
    public readonly extents: MnfsExtent[];
    // The first cluster of each overflow block that we read, in chain order.
    public readonly overflowChain: number[];
    // Whether the record's name hash is the right one for its name (MNFS_SPEC.md section 8.1).
    public readonly nameHashIsRight: boolean;
    // What's wrong with the entry's structure or, for a directory, its blocks, as short phrases. A file with
    // any of these can't be read completely.
    public readonly errors: string[] = [];

    /**
     * @param fields the fields.
     */
    constructor(fields: MnfsEntryFields) {
        this.path = fields.path;
        this.name = fields.name;
        this.alias = fields.alias;
        this.type = fields.type;
        this.attributes = fields.attributes;
        this.lrl = fields.lrl;
        this.modified = fields.modified;
        this.created = fields.created;
        this.inode = fields.inode;
        this.generation = fields.generation;
        this.parent = fields.parent;
        this.size = fields.size;
        this.extents = fields.extents;
        this.overflowChain = fields.overflowChain;
        this.nameHashIsRight = fields.nameHashIsRight;
    }

    /**
     * The path without its leading "/", such as "DOCS/LEVEL2/S20000.DAT". As the FloppyDirEntry interface says,
     * directories are separated by "/" and the extension separator is ignored: the name is as stored.
     */
    public getFilename(extensionSeparator: string): string {
        return this.path.substring(1);
    }

    /**
     * The size in bytes, which is exact.
     */
    public getSize(): number {
        return this.size;
    }

    /**
     * The modified time, or undefined if it's unknown or has no usable value. See MnfsTime.toDate().
     */
    public getDate(): Date | undefined {
        return this.modified.toDate();
    }

    /**
     * The precision that the volume recorded the modified time with, from its {@link MnfsTime} kind. When the
     * time has no usable value this is arbitrary.
     */
    public getDatePrecision(): DatePrecision {
        const kind = this.modified.kind;
        switch (kind) {
            case MnfsTimeKind.UTC:
                return DatePrecision.MOMENT;
            case MnfsTimeKind.LOCAL:
                return DatePrecision.MINUTE;
            case MnfsTimeKind.DATE:
                return DatePrecision.DAY;
            case MnfsTimeKind.MONTH:
                return DatePrecision.MONTH;
            case MnfsTimeKind.YEAR:
                return DatePrecision.YEAR;
            case MnfsTimeKind.UNKNOWN:
            case MnfsTimeKind.RESERVED:
            case MnfsTimeKind.INVALID_MONTH:
            case MnfsTimeKind.INVALID_YEAR:
                return DatePrecision.MOMENT;
            default:
                assertNever(kind);
        }
    }

    /**
     * Whether the system attribute is set.
     */
    public isSystemFile(): boolean {
        return (this.attributes & MnfsAttribute.SYSTEM) !== 0;
    }

    /**
     * Whether the hidden attribute is set.
     */
    public isHidden(): boolean {
        return (this.attributes & MnfsAttribute.HIDDEN) !== 0;
    }

    /**
     * The logical record length that traditional programs see: the stored byte, with 0 meaning 256.
     */
    public getLogicalRecordLength(): number {
        return this.lrl === 0 ? 256 : this.lrl;
    }

    /**
     * The names of the attributes that are set. See mnfsAttributesToStrings().
     */
    public getAttributeNames(): string[] {
        return mnfsAttributesToStrings(this.attributes);
    }
}

/**
 * The result of reading an inode.
 */
enum InodeReadStatus {
    // A file or a directory.
    OK,
    // A free inode.
    FREE,
    // An inode of a type that the format leaves undefined.
    UNDEFINED_TYPE,
    // Neither copy of the inode's block is valid.
    UNREADABLE,
    // The number is outside the inode table.
    OUT_OF_RANGE,
}

/**
 * The result of readInode().
 */
interface InodeRead {
    status: InodeReadStatus;
    // Defined for OK, FREE, and UNDEFINED_TYPE.
    inode: MnfsInode | undefined;
}

/**
 * The extents of an inode with its overflow chain followed, as collectExtents() found them.
 */
interface CollectedExtents {
    extents: MnfsExtent[];
    overflowChain: number[];
    // What went wrong with the chain, as short phrases.
    errors: string[];
}

/**
 * An MNFS volume. Its entries are read when it's made, and the contents of files when they're asked for.
 */
export class Mnfs implements FloppyFileSystem<MnfsEntry> {
    public readonly disk: DiskVolume;
    public readonly nameAndVersion: string;
    public readonly superblock: MnfsSuperblock;
    // Which superblock we used.
    public readonly superblockUsed: MnfsSuperblockUsed;
    // Whether we opened the backup superblock of a disk whose block 0 holds another system's data. See
    // MnfsIdentifyKind.FOREIGN_BACKUP.
    public readonly staleBackup: boolean;
    // Whether the volume has a feature that we don't know and that allows reading but not writing.
    public readonly readOnly: boolean;
    // The intent block, or undefined if neither copy is valid. It's for display; reading ignores it.
    public readonly intent: MnfsIntent | undefined;
    // The number of inodes in the table, according to the table's size and blocks.
    public readonly inodeCount: number;
    // The number of free clusters according to the bitmap, or undefined if a bitmap block is lost.
    public readonly freeClusters: number | undefined;
    // The files and directories, parents first.
    public readonly entries: MnfsEntry[] = [];
    // What's wrong with the entries, and the records that we couldn't make an entry from.
    public readonly problems: MnfsProblem[] = [];
    // The volume's blocks, which MnfsCheck.ts reads for itself so that it can look at both copies of every pair.
    public readonly blocks: MnfsBlocks;
    // The physical blocks of the inode table, in order.
    private tableLsns: number[] = [];

    /**
     * Read the volume. Use decodeMnfs() or identifyMnfs() to find out whether there's one.
     *
     * @param disk the floppy, or a SectorOverlay on one.
     * @param superblock the valid superblock to use.
     * @param superblockUsed which superblock it is.
     * @param staleBackup whether it's the backup of a disk whose block 0 holds another system's data.
     */
    constructor(disk: DiskVolume, superblock: MnfsSuperblock, superblockUsed: MnfsSuperblockUsed,
                staleBackup: boolean) {

        this.disk = disk;
        this.blocks = new MnfsBlocks(disk);
        this.superblock = superblock;
        this.superblockUsed = superblockUsed;
        this.staleBackup = staleBackup;
        this.nameAndVersion = `MNFS ${superblock.majorVersion}.${superblock.minorVersion} ` +
            `draft ${superblock.draftRevision}`;
        // An unknown read-only-compatible feature allows reading. An unknown compatible one is ignored.
        this.readOnly = superblock.readOnlyCompatibleFeatures !== 0;

        this.intent = this.readIntent();
        this.freeClusters = this.countFreeClusters();

        const table = this.collectExtents(superblock.tableInode, 0);
        this.tableLsns = this.extentLsns(table.extents, MAX_INODES/INODES_PER_BLOCK*2).lsns;
        const sizeInodes = Math.floor(superblock.tableInode.size/(INODE_SIZE*2));
        const blocksInodes = Math.floor(this.tableLsns.length/2)*INODES_PER_BLOCK;
        this.inodeCount = Math.min(sizeInodes, blocksInodes, MAX_INODES);
        for (const error of table.errors) {
            this.problems.push({path: "inode 0", reason: error});
        }

        this.readTree();
    }

    /**
     * The files, not the directories, optionally leaving out the ones with the system attribute.
     */
    public getDirEntries(includeSystemFiles: boolean): MnfsEntry[] {
        return this.entries.filter(entry => entry.type === MnfsEntryType.FILE &&
            (includeSystemFiles || !entry.isSystemFile()));
    }

    /**
     * The directories with no file anywhere below them, parents first, optionally leaving out the ones with the
     * system attribute. A directory that holds only empty directories is one of them, as they are. A directory that
     * holds a file, of any attribute, isn't, since the file's path implies it.
     */
    public getEmptyDirectories(includeSystemFiles: boolean): MnfsEntry[] {
        // Every directory that has a file somewhere below it, by path.
        const occupied = new Set<string>();
        for (const entry of this.entries) {
            if (entry.type === MnfsEntryType.FILE) {
                let slash = entry.path.lastIndexOf("/");
                while (slash > 0) {
                    occupied.add(entry.path.substring(0, slash));
                    slash = entry.path.lastIndexOf("/", slash - 1);
                }
            }
        }

        return this.entries.filter(entry => entry.type === MnfsEntryType.DIRECTORY && !occupied.has(entry.path) &&
            (includeSystemFiles || !entry.isSystemFile()));
    }

    /**
     * The positions of the sectors that hold the entry's data, in order, one for each block that its extents
     * give for its size. This is fewer than its size needs if its extents don't cover it.
     */
    public getFileSectorPositions(entry: MnfsEntry): SectorPosition[] {
        return this.entryLsns(entry).map(lsn => this.blocks.position(lsn));
    }

    /**
     * The entry's bytes. Blocks that can't be read are zero-filled.
     */
    public readFile(entry: MnfsEntry): Uint8Array {
        return this.readFileWithDamage(entry).binary;
    }

    /**
     * The entry's bytes as with readFile(), and what was wrong: blocks with no sector, blocks with a data CRC
     * error, and the entry's structural errors (in directoryErrors). A file whose extents don't cover its size
     * is zero-filled to its size.
     */
    public readFileWithDamage(entry: MnfsEntry): FloppyFileContents {
        const damage = new FileDamage();
        damage.directoryErrors.push(...entry.errors);

        const parts: Uint8Array[] = [];
        const lsns = this.entryLsns(entry);
        for (const lsn of lsns) {
            const block = this.blocks.read(lsn);
            switch (block.status) {
                case MnfsBlockStatus.GOOD:
                    parts.push(block.data!);
                    break;
                case MnfsBlockStatus.UNREADABLE:
                    damage.crcErrorSectors.push(this.blocks.position(lsn));
                    parts.push(block.data!);
                    break;
                case MnfsBlockStatus.MISSING:
                    damage.missingSectors.push(this.blocks.position(lsn));
                    parts.push(new Uint8Array(BLOCK_SIZE));
                    break;
                default:
                    assertNever(block.status);
            }
        }

        // Zero-fill a file that's longer than its extents, but not to more than the device could hold.
        const wantedSize = Math.min(entry.size, this.blocks.blockCount*BLOCK_SIZE);
        const haveSize = lsns.length*BLOCK_SIZE;
        if (haveSize < wantedSize) {
            parts.push(new Uint8Array(wantedSize - haveSize));
        }
        return {binary: concatByteArrays(parts).subarray(0, entry.size), damage};
    }

    /**
     * Read the intent block pair, or return undefined if neither copy is valid.
     */
    private readIntent(): MnfsIntent | undefined {
        const lsn = this.superblock.intentLsn;
        const block = this.blocks.readPair(lsn, lsn + 1, isIntentBlockValid);
        if (block === undefined) {
            return undefined;
        }

        return parseIntentBlock(block);
    }

    /**
     * Count the clusters that the bitmap says are free, or return undefined if any bitmap pair is lost
     * (MNFS_SPEC.md section 5).
     */
    private countFreeClusters(): number | undefined {
        const superblock = this.superblock;
        let free = 0;
        for (let pair = 0; pair < superblock.bitmapPairs; pair++) {
            const lsn = superblock.bitmapStart + 2*pair;
            const block = this.blocks.readPair(lsn, lsn + 1, isBitmapBlockValid);
            if (block === undefined) {
                return undefined;
            }
            const firstCluster = pair*CLUSTERS_PER_BITMAP_PAIR;
            const lastCluster = Math.min(superblock.clusters, firstCluster + CLUSTERS_PER_BITMAP_PAIR);
            for (let cluster = firstCluster; cluster < lastCluster; cluster++) {
                const index = cluster - firstCluster;
                if ((block[2 + (index >> 3)] & (1 << (index & 7))) === 0) {
                    free++;
                }
            }
        }
        return free;
    }

    /**
     * The extents of an inode: its inline ones, then those in its overflow chain. A chain that breaks a rule
     * (MNFS_SPEC.md section 6.1) ends where it breaks, and says so in the errors.
     *
     * @param inode the inode.
     * @param inodeNumber the inode's number, which the overflow blocks must name as their owner.
     */
    private collectExtents(inode: MnfsInode, inodeNumber: number): CollectedExtents {
        const superblock = this.superblock;
        const extents = [...inode.extents];
        const overflowChain: number[] = [];
        const errors: string[] = [];

        let next = inode.overflowStart;
        let place = 0;
        while (next !== NO_CLUSTER) {
            // The first two blocks of the cluster: with one-block clusters, the cluster and the one after it.
            const lsnA = superblock.dataStart + next*(1 << superblock.clusterLog2);
            if (next >= superblock.clusters || lsnA + 1 >= superblock.dataStart + superblock.clusters*
                (1 << superblock.clusterLog2)) {

                errors.push("overflow block outside the volume");
                break;
            }
            if (place >= MAX_OVERFLOW_BLOCKS) {
                errors.push("overflow chain too long");
                break;
            }
            const block = this.blocks.readPair(lsnA, lsnA + 1, isOverflowBlockValid);
            if (block === undefined) {
                errors.push("overflow block lost");
                break;
            }
            if (readU16(block, 2) !== inodeNumber) {
                errors.push("overflow block belongs to another inode");
                break;
            }
            if (readU16(block, 4) !== inode.generation) {
                errors.push("overflow block has another generation");
                break;
            }
            if (readU16(block, 10) !== place) {
                errors.push("overflow block is out of place in its chain");
                break;
            }

            const count = block[6];
            for (let i = 0; i < count; i++) {
                extents.push({firstCluster: readU16(block, 12 + i*4), clusterCount: readU16(block, 14 + i*4)});
            }
            overflowChain.push(next);
            next = readU16(block, 8);
            place++;
        }

        return {extents, overflowChain, errors};
    }

    /**
     * The blocks of the extents, in order, as many as asked for. Extents of no clusters add nothing. An extent
     * that isn't inside the volume ends the list, since nothing after it can be trusted.
     *
     * @param extents the extents.
     * @param maxBlocks the most blocks to return.
     * @return the blocks, and whether an extent outside the volume cut the list short.
     */
    private extentLsns(extents: MnfsExtent[], maxBlocks: number): {lsns: number[], cutShort: boolean} {
        const superblock = this.superblock;
        const clusterSize = 1 << superblock.clusterLog2;
        const lsns: number[] = [];
        for (const extent of extents) {
            if (extent.firstCluster + extent.clusterCount > superblock.clusters) {
                return {lsns, cutShort: true};
            }
            const first = superblock.dataStart + extent.firstCluster*clusterSize;
            const count = extent.clusterCount*clusterSize;
            for (let i = 0; i < count && lsns.length < maxBlocks; i++) {
                lsns.push(first + i);
            }
            if (lsns.length >= maxBlocks) {
                break;
            }
        }
        return {lsns, cutShort: false};
    }

    /**
     * The blocks that hold an entry's data, as many as its size needs and its extents give.
     */
    private entryLsns(entry: MnfsEntry): number[] {
        return this.extentLsns(entry.extents, Math.ceil(entry.size/BLOCK_SIZE)).lsns;
    }

    /**
     * Read inode n: slot n mod 4 of logical block n div 4 of the inode table, which is the table's physical blocks
     * 2j and 2j + 1 (MNFS_SPEC.md section 6).
     */
    private readInode(n: number): InodeRead {
        if (n < 1 || n >= this.inodeCount) {
            return {status: InodeReadStatus.OUT_OF_RANGE, inode: undefined};
        }
        const logicalBlock = Math.floor(n/INODES_PER_BLOCK);
        const block = this.blocks.readPair(this.tableLsns[2*logicalBlock], this.tableLsns[2*logicalBlock + 1],
            isInodeBlockValid);
        if (block === undefined) {
            return {status: InodeReadStatus.UNREADABLE, inode: undefined};
        }

        const inode = parseInodeSlot(block, (n % INODES_PER_BLOCK)*INODE_SIZE).inode;
        if (inode === undefined) {
            return {status: InodeReadStatus.UNREADABLE, inode: undefined};
        }
        switch (inode.type) {
            case INODE_TYPE_FREE:
                return {status: InodeReadStatus.FREE, inode};
            case INODE_TYPE_FILE:
            case INODE_TYPE_DIRECTORY:
                return {status: InodeReadStatus.OK, inode};
            default:
                return {status: InodeReadStatus.UNDEFINED_TYPE, inode};
        }
    }

    /**
     * Read the directory tree from the root, parents before their children. A directory that's reached again
     * isn't entered again, so a loop ends.
     */
    private readTree(): void {
        const root = this.readInode(this.superblock.rootInode);
        if (root.status !== InodeReadStatus.OK || root.inode === undefined || root.inode.type !== INODE_TYPE_DIRECTORY) {
            this.problems.push({path: "/", reason: "the root directory's inode isn't a directory"});
            return;
        }

        // The directories to read, each with the index of the next record to look at.
        interface Frame {
            path: string;
            records: DirectoryRecord[];
            index: number;
        }
        const visitedDirectories = new Set<number>([this.superblock.rootInode]);
        const rootErrors: string[] = [];
        const rootCollected = this.collectExtents(root.inode, this.superblock.rootInode);
        rootErrors.push(...rootCollected.errors);
        const stack: Frame[] = [{
            path: "",
            records: this.readDirectoryRecords(root.inode, rootCollected.extents, rootErrors),
            index: 0,
        }];
        for (const error of rootErrors) {
            this.problems.push({path: "/", reason: error});
        }

        while (stack.length > 0) {
            const frame = stack[stack.length - 1];
            if (frame.index >= frame.records.length) {
                stack.pop();
                continue;
            }
            const record = frame.records[frame.index++];
            const path = frame.path + "/" + record.name;

            const read = this.readInode(record.inode);
            if (read.inode === undefined || read.status !== InodeReadStatus.OK) {
                this.problems.push({path, reason: this.describeBadRecord(record, read.status)});
                continue;
            }
            const inode = read.inode;

            const isDirectory = inode.type === INODE_TYPE_DIRECTORY;
            const collected = this.collectExtents(inode, record.inode);
            const entry = new MnfsEntry({
                path,
                name: record.name,
                alias: record.alias,
                type: isDirectory ? MnfsEntryType.DIRECTORY : MnfsEntryType.FILE,
                attributes: inode.attributes,
                lrl: inode.lrl,
                modified: inode.modified,
                created: inode.created,
                inode: record.inode,
                generation: inode.generation,
                parent: inode.parent,
                size: inode.size,
                extents: collected.extents,
                overflowChain: collected.overflowChain,
                nameHashIsRight: record.nameHash === mnfsNameHash(record.name),
            });
            this.entries.push(entry);
            entry.errors.push(...collected.errors);

            // The extents must be in the volume and cover the size.
            const coverage = this.extentLsns(entry.extents, Number.MAX_SAFE_INTEGER);
            if (coverage.cutShort) {
                entry.errors.push("extent outside the volume");
            }
            if (coverage.lsns.length*BLOCK_SIZE < entry.size) {
                entry.errors.push("size is larger than its extents");
            }

            if (isDirectory) {
                if (visitedDirectories.has(record.inode)) {
                    this.problems.push({path, reason: "directory reached twice, by a second name or from inside itself"});
                } else {
                    visitedDirectories.add(record.inode);
                    stack.push({
                        path,
                        records: this.readDirectoryRecords(inode, collected.extents, entry.errors),
                        index: 0,
                    });
                }
            }
            for (const error of entry.errors) {
                this.problems.push({path, reason: error});
            }
        }
    }

    /**
     * Why a record can't make an entry, as a short phrase.
     */
    private describeBadRecord(record: DirectoryRecord, status: InodeReadStatus): string {
        switch (status) {
            case InodeReadStatus.OK:
                return "inode not read";
            case InodeReadStatus.FREE:
                return "the entry names a free inode";
            case InodeReadStatus.UNDEFINED_TYPE:
                return "the entry names an inode of an undefined type";
            case InodeReadStatus.UNREADABLE:
                return "the entry's inode block can't be read";
            case InodeReadStatus.OUT_OF_RANGE:
                return `the entry names inode ${record.inode}, which is outside the table`;
            default:
                assertNever(status);
        }
    }

    /**
     * Read all the records of a directory. A directory is always a mirrored file, whatever its inode's flag
     * says: logical block j is the physical blocks 2j and 2j + 1. A logical block with no valid copy is lost,
     * and what it named is left out.
     *
     * @param inode the directory's inode.
     * @param extents the directory's extents, with its overflow chain.
     * @param errors where to add what's wrong.
     */
    private readDirectoryRecords(inode: MnfsInode, extents: MnfsExtent[], errors: string[]): DirectoryRecord[] {
        const lsns = this.extentLsns(extents, Math.ceil(inode.size/BLOCK_SIZE)).lsns;
        const records: DirectoryRecord[] = [];
        for (let j = 0; j + 1 < lsns.length; j += 2) {
            const block = this.blocks.readPair(lsns[j], lsns[j + 1], isDirectoryBlockValid);
            if (block === undefined) {
                errors.push(`directory block ${j/2} lost`);
                continue;
            }
            records.push(...parseDirectoryRecords(block)!);
        }
        return records;
    }
}

/**
 * Say so if the disk holds a recognizable MNFS volume whose block count doesn't match the image, such as when the image
 * has extra or blank cylinders, or a blank second side. Such a volume isn't opened (decodeMnfs() finds none), and
 * this explains why.
 *
 * @param disk the floppy.
 * @returns a phrase such as "an MNFS volume of 720 blocks in an image of 756", or undefined if block 0 isn't a
 * superblock that is valid except for its block count.
 */
export function describeMnfsSizeMismatch(disk: DiskVolume): string | undefined {
    const blocks = new MnfsBlocks(disk);
    const firstData = blocks.readGood(0);
    if (firstData === undefined) {
        return undefined;
    }
    const claimed = readU32(firstData, 8);
    if (claimed === blocks.blockCount) {
        return undefined;
    }
    const parse = parseSuperblock(firstData, claimed);
    if (parse.status !== SuperblockStatus.VALID) {
        return undefined;
    }
    return `an MNFS volume of ${claimed} blocks in an image of ${blocks.blockCount}`;
}

/**
 * Decode the MNFS volume on the floppy, or return undefined if there isn't one that we open.
 *
 * @param disk the floppy, or a SectorOverlay on one.
 * @param useForeignBackup whether to open a volume that only a backup superblock in the last block shows, when
 * block 0 holds another system's data. Such a disk is probably not MNFS anymore (background/DETECTION.md), so
 * the default is no.
 */
export function decodeMnfs(disk: DiskVolume, useForeignBackup = false): Mnfs | undefined {
    const identification = identifyMnfs(disk);
    const superblock = identification.superblock;
    switch (identification.kind) {
        case MnfsIdentifyKind.PRIMARY:
            return superblock === undefined ? undefined : new Mnfs(disk, superblock, MnfsSuperblockUsed.PRIMARY, false);
        case MnfsIdentifyKind.BACKUP:
            return superblock === undefined ? undefined : new Mnfs(disk, superblock, MnfsSuperblockUsed.BACKUP, false);
        case MnfsIdentifyKind.FOREIGN_BACKUP:
            return superblock === undefined || !useForeignBackup ? undefined :
                new Mnfs(disk, superblock, MnfsSuperblockUsed.BACKUP, true);
        case MnfsIdentifyKind.NONE:
        case MnfsIdentifyKind.REFUSED:
        case MnfsIdentifyKind.UNFINISHED:
            return undefined;
        default:
            assertNever(identification.kind);
    }
}
