/**
 * Making new, empty MNFS volumes, as MyDOS/80's MKFS does (MNFS_SPEC.md sections 10 and 12, and WRITER_RULES.md
 * section 6, of the MNFS package). The volume is written straight onto a formatted disk, with no old volume to
 * keep, so none of this goes through {@link MnfsWriter}.
 */

import {makeBlankFloppy} from "./DmkBuilder.js";
import type {DmkFloppyDisk} from "./DmkFloppyDisk.js";
import type {WritableDiskVolume} from "./DiskVolume.js";
import {Density} from "./FloppyDisk.js";
import {
    BLOCK_SIZE,
    BAD_CLUSTER_INODE,
    bytesToHex,
    CLUSTERS_PER_BITMAP_PAIR,
    DRAFT_INCOMPATIBLE_FEATURES,
    encodeBitmapBlock,
    encodeDirectoryBlock,
    encodeInodeSlot,
    encodeIntentBlock,
    encodeSuperblock,
    INODE_FLAG_MIRRORED,
    INODE_SIZE,
    INODE_TYPE_DIRECTORY,
    INODE_TYPE_FILE,
    MAX_CLUSTER_LOG2,
    MAX_CLUSTERS,
    MKFS_MAGIC,
    MnfsBlockStatus,
    MnfsBlocks,
    type MnfsInode,
    type MnfsTime,
    NO_CLUSTER,
    ROOT_INODE,
    SECTORS_PER_TRACK,
    sealBlock,
    SUPPORTED_DRAFT_REVISION,
    SUPPORTED_MAJOR_VERSION,
} from "./MnfsFormat.js";
import {findWritableSector} from "./SectorOverlay.js";
import {MNFS_TRACK_LAYOUT} from "./TrackLayout.js";

/**
 * The fewest clusters that a new volume has (MNFS_SPEC.md section 12).
 */
export const MNFS_MIN_NEW_CLUSTERS = 8;

/**
 * The most label bytes that a superblock holds.
 */
export const MNFS_MAX_LABEL_LENGTH = 16;

/**
 * The most pairs of inode blocks that a new volume's table starts with (MNFS_SPEC.md section 12).
 */
export const MNFS_MAX_NEW_INODE_TABLE_PAIRS = 1024;

/**
 * The text of the marker of an unfinished format (MNFS_SPEC.md section 10), which is 47 bytes.
 */
const MKFS_MARKER_TEXT = "MNFS MKFS INCOMPLETE: MAKE THE FILESYSTEM AGAIN";

/**
 * The label that a new volume gets when the caller gives none.
 */
export const MNFS_DEFAULT_LABEL = "MNFS";

/**
 * Why a volume couldn't be made. The message is a sentence for the user.
 */
export class MnfsCreateError extends Error {
    /**
     * @param message a sentence for the user.
     */
    constructor(message: string) {
        super(message);
        this.name = "MnfsCreateError";
    }
}

/**
 * What a new volume has, apart from the disk it goes on.
 */
export interface MnfsVolumeOptions {
    /**
     * log2 of the cluster size in blocks, k: 0 (256-byte clusters, the default) to 7.
     */
    clusterLog2?: number | undefined;

    /**
     * The label, at most 16 bytes of 20h-7Eh. The default is {@link MNFS_DEFAULT_LABEL}.
     */
    label?: string | undefined;

    /**
     * The eight bytes of the volume ID. The caller chooses it, so that making a volume is deterministic; see
     * {@link newMnfsVolumeId}.
     */
    volumeId: Uint8Array;

    /**
     * The time that the volume was made, which is also the time of everything in it.
     */
    time: MnfsTime;

    /**
     * How many pairs of inode blocks the table has, at most 1024. The default is max(4, N div 128), but at most 1024,
     * and the table is made whole clusters long, so it may hold more.
     */
    inodeTablePairs?: number | undefined;
}

/**
 * How a new volume is laid out (MNFS_SPEC.md section 12).
 */
export interface MnfsNewVolumeLayout {
    // The blocks on the device, N.
    blocks: number;
    clusterLog2: number;
    // The bitmap pairs.
    bitmapPairs: number;
    // The first block of the first cluster.
    dataStart: number;
    clusters: number;
    // The block of the intent pair's first copy.
    intentLsn: number;
    // The clusters of the inode table, and of the root directory.
    tableClusters: number;
    rootClusters: number;
}

/**
 * Round a number up to a multiple of a power of two.
 */
function roundUp(value: number, multiple: number): number {
    return Math.ceil(value/multiple)*multiple;
}

/**
 * Work out the layout of a new volume (MNFS_SPEC.md section 12), with no boot blocks.
 *
 * @param blocks the blocks on the device, N.
 * @param clusterLog2 k.
 * @param inodeTablePairs the pairs of inode blocks that the table must hold, at least.
 * @throws MnfsCreateError if the volume would have too few or too many clusters, or the inode table and the root
 * directory wouldn't leave at least one cluster free.
 */
export function layoutNewMnfsVolume(blocks: number, clusterLog2: number, inodeTablePairs: number): MnfsNewVolumeLayout {
    const clusterBlocks = 1 << clusterLog2;
    let bitmapPairs = 1;
    let dataStart: number;
    let clusters: number;
    for (;;) {
        dataStart = roundUp(1 + 2*bitmapPairs + 2, clusterBlocks);
        clusters = Math.floor((blocks - 1 - dataStart)/clusterBlocks);
        const needed = Math.ceil(clusters/CLUSTERS_PER_BITMAP_PAIR);
        if (needed <= bitmapPairs) {
            break;
        }
        bitmapPairs = needed;
    }

    if (clusters < MNFS_MIN_NEW_CLUSTERS) {
        throw new MnfsCreateError(`A volume of ${blocks} blocks has only ${Math.max(0, clusters)} clusters of ` +
            `${clusterBlocks*BLOCK_SIZE} bytes, and a new volume needs at least ${MNFS_MIN_NEW_CLUSTERS}; ` +
            `use a smaller cluster size.`);
    }
    if (clusters > MAX_CLUSTERS) {
        throw new MnfsCreateError(`A volume of ${blocks} blocks has ${clusters} clusters of ` +
            `${clusterBlocks*BLOCK_SIZE} bytes, and the most that MNFS allows is ${MAX_CLUSTERS}; ` +
            `use a larger cluster size.`);
    }

    const tableClusters = Math.ceil(2*inodeTablePairs/clusterBlocks);
    const rootClusters = Math.ceil(2/clusterBlocks);
    if (tableClusters + rootClusters >= clusters) {
        throw new MnfsCreateError(`The inode table (${tableClusters} clusters) and the root directory ` +
            `(${rootClusters}) would take all ${clusters} clusters of the volume, and at least one must be left ` +
            `free; use fewer inodes or a smaller cluster size.`);
    }

    return {
        blocks,
        clusterLog2,
        bitmapPairs,
        dataStart,
        clusters,
        intentLsn: 1 + 2*bitmapPairs,
        tableClusters,
        rootClusters,
    };
}

/**
 * Why a label isn't one that a superblock can hold, as a clause such as "it is 17 characters, and the longest allowed
 * is 16", or undefined if it is allowed: at most 16 bytes, each 20h-7Eh (lower case and spaces included).
 */
export function mnfsLabelProblem(label: string): string | undefined {
    if (label.length > MNFS_MAX_LABEL_LENGTH) {
        return `it is ${label.length} characters, and the longest allowed is ${MNFS_MAX_LABEL_LENGTH}`;
    }
    if (!/^[\x20-\x7E]*$/.test(label)) {
        return "it has a character that isn't printable ASCII";
    }
    return undefined;
}

/**
 * Check that the disk has a sector for every block of the volume, and that every one can be written, as MyDOS/80's
 * MKFS does before it writes anything (WRITER_RULES.md section 6).
 *
 * @param volume the disk.
 * @param blocks the blocks of the disk.
 * @throws MnfsCreateError if the disk isn't made for MNFS, or any block has no sector that can be written.
 */
function checkDiskCanHoldVolume(volume: WritableDiskVolume, blocks: MnfsBlocks): void {
    const geometry = volume.getGeometry();
    const shapeIsRight = geometry.modalDataSectorSpan === SECTORS_PER_TRACK && geometry.modalDataSectorSize === BLOCK_SIZE &&
        geometry.modalDataDensity === Density.DOUBLE;
    if (!shapeIsRight) {
        throw new MnfsCreateError("MNFS needs a disk formatted double density with 18 sectors of 256 bytes, " +
            "numbered from 0, on every track.");
    }
    if (volume.isWriteProtected()) {
        throw new MnfsCreateError("The disk is write-protected.");
    }

    for (let lsn = 0; lsn < blocks.blockCount; lsn++) {
        const position = blocks.position(lsn);
        const where = `Block ${lsn} (cylinder ${position.cylinderNumber}, side ${position.side}, ` +
            `sector ${position.sectorNumber})`;
        if (blocks.read(lsn).status === MnfsBlockStatus.MISSING) {
            throw new MnfsCreateError(`${where} has no usable sector, so the disk can't hold a volume. Every ` +
                `track must have 18 double-density sectors of 256 bytes numbered from 0, with the side as the ` +
                `ID's side byte.`);
        }
        const problem = findWritableSector(volume, position, BLOCK_SIZE);
        if (typeof problem === "string") {
            throw new MnfsCreateError(`${where} can't be written: ${problem}.`);
        }
    }
}

/**
 * Make the marker of an unfinished format (MNFS_SPEC.md section 10).
 *
 * @param volumeId the new volume's ID.
 */
function makeMkfsMarker(volumeId: Uint8Array): Uint8Array {
    const block = new Uint8Array(BLOCK_SIZE);
    for (let i = 0; i < MKFS_MAGIC.length; i++) {
        block[i] = MKFS_MAGIC.charCodeAt(i);
    }
    block[4] = 1;
    block.set(volumeId, 5);
    for (let i = 0; i < MKFS_MARKER_TEXT.length; i++) {
        block[16 + i] = MKFS_MARKER_TEXT.charCodeAt(i);
    }
    return sealBlock(block);
}

/**
 * Write a block of the volume onto the disk.
 */
function writeBlock(volume: WritableDiskVolume, blocks: MnfsBlocks, lsn: number, bytes: Uint8Array): void {
    const position = blocks.position(lsn);
    const sector = volume.readSector(position);
    if (sector === undefined) {
        throw new MnfsCreateError(`The disk has no sector for block ${lsn}.`);
    }
    sector.data.set(bytes);
    volume.writeSector(position, sector);
}

/**
 * Write a mirrored pair: copy A, then copy B.
 */
function writePair(volume: WritableDiskVolume, blocks: MnfsBlocks, lsn: number, bytes: Uint8Array): void {
    writeBlock(volume, blocks, lsn, bytes);
    writeBlock(volume, blocks, lsn + 1, bytes);
}

/**
 * Write a new, empty MNFS volume that has no boot blocks onto a formatted disk, as MyDOS/80's MKFS does
 * (MNFS_SPEC.md section 12). The volume covers the whole disk. Blocks that the volume doesn't use, between the intent
 * pair and the first cluster and after the last cluster, are left as they are, and so are all the free clusters, so
 * start from a blank disk. The disk is changed in place; if the volume can't be made, nothing is written.
 *
 * @param volume the disk, with a sector for every block and no write protection.
 * @param options the volume's ID, time, and so on.
 * @throws MnfsCreateError if the disk can't hold a volume (a block has no sector, or none that can be written, or the
 * disk isn't 18 double-density sectors of 256 bytes numbered from 0 on every track), the volume would have fewer than
 * 8 or more than 65,534 clusters, or an option is out of range.
 */
export function makeMnfsVolume(volume: WritableDiskVolume, options: MnfsVolumeOptions): void {
    const clusterLog2 = options.clusterLog2 ?? 0;
    const label = options.label ?? MNFS_DEFAULT_LABEL;
    const {volumeId, time} = options;

    if (!Number.isInteger(clusterLog2) || clusterLog2 < 0 || clusterLog2 > MAX_CLUSTER_LOG2) {
        throw new MnfsCreateError(`The cluster size must be 256 to 32,768 bytes, a power of two.`);
    }
    const labelProblem = mnfsLabelProblem(label);
    if (labelProblem !== undefined) {
        throw new MnfsCreateError(`The label "${label}" isn't allowed: ${labelProblem}.`);
    }
    if (volumeId.length !== 8) {
        throw new MnfsCreateError("A volume ID is 8 bytes.");
    }

    const blocks = new MnfsBlocks(volume);
    const blockCount = blocks.blockCount;
    const defaultPairs = Math.min(MNFS_MAX_NEW_INODE_TABLE_PAIRS, Math.max(4, Math.floor(blockCount/128)));
    const inodeTablePairs = options.inodeTablePairs ?? defaultPairs;
    if (!Number.isInteger(inodeTablePairs) || inodeTablePairs < 1 || inodeTablePairs > MNFS_MAX_NEW_INODE_TABLE_PAIRS) {
        throw new MnfsCreateError(`The inode table has 1 to ${MNFS_MAX_NEW_INODE_TABLE_PAIRS} pairs of blocks.`);
    }

    checkDiskCanHoldVolume(volume, blocks);
    const layout = layoutNewMnfsVolume(blockCount, clusterLog2, inodeTablePairs);
    const clusterBlocks = 1 << clusterLog2;
    const {dataStart, intentLsn, tableClusters, rootClusters} = layout;
    const volumeIdHex = bytesToHex(volumeId);
    const tableSize = tableClusters*clusterBlocks*BLOCK_SIZE;
    const rootSize = rootClusters*clusterBlocks*BLOCK_SIZE;

    // The inodes (MNFS_SPEC.md section 12).
    const tableInode: MnfsInode = {
        type: INODE_TYPE_FILE, attributes: 2, generation: 0, size: tableSize, parent: 0, alias: "INODES", lrl: 0,
        flags: INODE_FLAG_MIRRORED, modified: time, created: time,
        extents: [{firstCluster: 0, clusterCount: tableClusters}], overflowStart: NO_CLUSTER,
    };
    const rootInode: MnfsInode = {
        type: INODE_TYPE_DIRECTORY, attributes: 0, generation: 1, size: rootSize, parent: ROOT_INODE, alias: "", lrl: 0,
        flags: INODE_FLAG_MIRRORED, modified: time, created: time,
        extents: [{firstCluster: tableClusters, clusterCount: rootClusters}], overflowStart: NO_CLUSTER,
    };
    const badClustersInode: MnfsInode = {
        type: INODE_TYPE_FILE, attributes: 6, generation: 1, size: 0, parent: ROOT_INODE, alias: "BADCLUS", lrl: 0,
        flags: 0, modified: time, created: time, extents: [], overflowStart: NO_CLUSTER,
    };

    const superblock = encodeSuperblock({
        majorVersion: SUPPORTED_MAJOR_VERSION,
        minorVersion: 0,
        clusterLog2,
        blocks: blockCount,
        dataStart,
        clusters: layout.clusters,
        bootBlocks: 0,
        bitmapStart: 1,
        bitmapPairs: layout.bitmapPairs,
        draftRevision: SUPPORTED_DRAFT_REVISION,
        intentLsn,
        compatibleFeatures: 0,
        readOnlyCompatibleFeatures: 0,
        incompatibleFeatures: DRAFT_INCOMPATIBLE_FEATURES,
        volumeId: volumeIdHex,
        label,
        created: time,
        freeClustersHint: layout.clusters - tableClusters - rootClusters,
        inodesHint: tableSize/(2*INODE_SIZE),
        rootInode: ROOT_INODE,
        flags: 0,
        systemImageBlock: 0,
        systemImageBlockCount: 0,
        tableInode,
    }, undefined);

    // The inode table: pairs of blocks, all zero except for the slots of inodes 1 and 2, which are in the first pair.
    const firstInodeBlock = new Uint8Array(BLOCK_SIZE);
    encodeInodeSlot(rootInode, firstInodeBlock, ROOT_INODE*INODE_SIZE);
    encodeInodeSlot(badClustersInode, firstInodeBlock, BAD_CLUSTER_INODE*INODE_SIZE);
    const zeroInodeBlock = new Uint8Array(BLOCK_SIZE);

    // The root directory: every pair is an empty directory block.
    const emptyDirectoryBlock = encodeDirectoryBlock(ROOT_INODE, [], undefined);

    // The bitmap: the table's and the root's clusters are allocated.
    const allocated = new Uint8Array(layout.clusters);
    allocated.fill(1, 0, tableClusters + rootClusters);

    const intentBlock = encodeIntentBlock({
        sequence: 1, operation: 0, inodeA: 0, inodeB: 0, inodeC: 0, name: "", volumeId: volumeIdHex, tag: 0, time,
    }, 0);

    // The marker goes first, so that a volume that is never finished is known for that (MNFS_SPEC.md section 10).
    const marker = makeMkfsMarker(volumeId);
    writeBlock(volume, blocks, 0, marker);
    writeBlock(volume, blocks, blockCount - 1, marker);

    for (let pair = 0; pair < layout.bitmapPairs; pair++) {
        writePair(volume, blocks, 1 + 2*pair, encodeBitmapBlock(allocated, pair));
    }
    writePair(volume, blocks, intentLsn, intentBlock);
    for (let pair = 0; pair < tableClusters*clusterBlocks/2; pair++) {
        writePair(volume, blocks, dataStart + 2*pair, pair === 0 ? firstInodeBlock : zeroInodeBlock);
    }
    const rootStart = dataStart + tableClusters*clusterBlocks;
    for (let pair = 0; pair < rootClusters*clusterBlocks/2; pair++) {
        writePair(volume, blocks, rootStart + 2*pair, emptyDirectoryBlock);
    }

    // The backup superblock, then the primary one: a volume is there when the primary one is.
    writeBlock(volume, blocks, blockCount - 1, superblock);
    writeBlock(volume, blocks, 0, superblock);
}

/**
 * What {@link makeMnfsFloppy} needs besides what {@link makeMnfsVolume} does.
 */
export interface MnfsFloppyOptions extends MnfsVolumeOptions {
    /**
     * The sides: 1 (720 blocks) or 2 (1,440).
     */
    sides: 1 | 2;

    /**
     * The cylinders: 40, which is also the default. They're the only floppies that MyDOS/80 mounts (GEOMETRY.md
     * section 1), so no other count is allowed.
     */
    cylinders?: 40 | undefined;
}

/**
 * Make a blank double-density floppy and an empty MNFS volume on it.
 *
 * @param options the disk and the volume.
 * @return the new disk, as a DMK image.
 * @throws MnfsCreateError if the volume can't be made.
 */
export function makeMnfsFloppy(options: MnfsFloppyOptions): DmkFloppyDisk {
    const cylinders = options.cylinders ?? 40;
    const floppy = makeBlankFloppy(MNFS_TRACK_LAYOUT, cylinders, options.sides);
    if (floppy === undefined) {
        throw new MnfsCreateError("Can't make a blank disk of " + cylinders + " cylinders and " + options.sides + " sides.");
    }
    makeMnfsVolume(floppy, options);
    return floppy;
}

/**
 * A new random volume ID: 8 bytes, never all zeros (WRITER_RULES.md section 6). Callers give it to
 * {@link makeMnfsVolume}, which doesn't choose one itself so that it stays deterministic.
 */
export function newMnfsVolumeId(): Uint8Array {
    const id = new Uint8Array(8);
    do {
        globalThis.crypto.getRandomValues(id);
    } while (id.every(b => b === 0));
    return id;
}
