/**
 * Classes for reading the Xenix file system on TRS-80 Model 16 and 6000 floppies (TRS-XENIX 1.x and XENIX 3.x boot,
 * file system, and update disks, and most of Tandy's Xenix applications) and hard disks (see XenixHardDisk.ts). See
 * "Xenix file systems" in FLOPPY_FORMATS.md.
 *
 * It's the Seventh Edition (V7) Unix file system, big-endian because the 68000 wrote it. On a floppy it's laid out in
 * the same block stream as Xenix tar disks (see XenixDisk.ts), and a {@link XenixLayout} says where the blocks are.
 * Block 1 is the superblock, the inodes start at block 2, and the root directory is inode 2. A tar archive can follow
 * the file system on a floppy, and its members are listed too.
 */

import {concatByteArrays} from "teamten-ts-utils";
import {TRS80_BASE_LOGGER} from "z80-logger";
import {FileDamage, type FloppyFileContents} from "./FileDamage.js";
import type {DiskVolume} from "./DiskVolume.js";
import {FloppyDisk, SectorPosition} from "./FloppyDisk.js";
import type {FloppyDirEntry, FloppyFileSystem} from "./FloppyFileSystem.js";
import {bytesToText} from "./DiskUtils.js";
import {DatePrecision} from "./DatePrecision.js";
import {
    hasXenixGeometry,
    readXenixLayoutBlock,
    XENIX_BLOCK_SIZE,
    XenixFloppyLayout,
    type XenixLayout,
} from "./XenixDisk.js";
import {decodeXenixTarStream, XenixTar, XenixTarFile} from "./XenixTar.js";

// Where the superblock and the inodes are, in blocks of the stream.
const SUPERBLOCK_BLOCK = 1;
const FIRST_INODE_BLOCK = 2;

// Offsets of the superblock's fields that we use.
const SUPERBLOCK_ISIZE_OFFSET = 0;
const SUPERBLOCK_FSIZE_OFFSET = 2;
const SUPERBLOCK_TIME_OFFSET = 414;
// XENIX 3.1 and later write a magic number and the block size here. TRS-XENIX 1.x and XENIX 3.0 leave them zero.
const SUPERBLOCK_MAGIC_OFFSET = 0x1F0;
const SUPERBLOCK_TYPE_OFFSET = 0x1F4;
const XENIX_MAGIC = 0x2B5544;
// The block size code for 512-byte blocks. 2 would be 1,024-byte blocks, which no floppy we know of has.
const BLOCK_TYPE_512 = 1;

// Inodes, numbered from 1.
const INODE_SIZE = 64;
const INODES_PER_BLOCK = XENIX_BLOCK_SIZE/INODE_SIZE;
const ROOT_INODE = 2;

// Offsets of the fields of an inode.
const INODE_MODE_OFFSET = 0;
const INODE_NLINK_OFFSET = 2;
const INODE_UID_OFFSET = 4;
const INODE_GID_OFFSET = 6;
const INODE_SIZE_OFFSET = 8;
const INODE_ADDRESSES_OFFSET = 12;
const INODE_MTIME_OFFSET = 56;

// An inode has 13 three-byte block addresses: 10 of data blocks, then a single, a double, and a triple indirect block.
const ADDRESS_COUNT = 13;
const DIRECT_ADDRESS_COUNT = 10;
const INDIRECT_LEVELS = 3;
// An indirect block holds 128 four-byte addresses.
const ADDRESSES_PER_INDIRECT_BLOCK = XENIX_BLOCK_SIZE/4;

// The file type bits of an inode's mode, and the types we treat differently.
const MODE_TYPE_MASK = 0o170000;
const MODE_DIRECTORY = 0o040000;
const MODE_REGULAR = 0o100000;
const MODE_PERMISSION_MASK = 0o7777;

// Directory entries: a two-byte inode number, then a name of up to 14 bytes padded with NULs.
const DIR_ENTRY_SIZE = 16;
const DIR_NAME_OFFSET = 2;
const DIR_NAME_LENGTH = 14;

// Directories nested deeper than this are taken to be damage. Real floppies go five or six deep.
const MAX_DIRECTORY_DEPTH = 32;

// A block number that stands for a block we couldn't find, because the indirect block that holds its address is
// unreadable. (Zero is a hole: a block the file never wrote, which reads as zeros.)
const UNKNOWN_BLOCK = -1;

/**
 * Read a big-endian 16-bit number.
 */
function readBe16(data: Uint8Array, offset: number): number {
    return (data[offset] << 8) | data[offset + 1];
}

/**
 * Read a big-endian 24-bit number, the size of an inode's block addresses.
 */
function readBe24(data: Uint8Array, offset: number): number {
    return (data[offset] << 16) | (data[offset + 1] << 8) | data[offset + 2];
}

/**
 * Read a big-endian 32-bit number.
 */
function readBe32(data: Uint8Array, offset: number): number {
    return ((data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3]) >>> 0;
}

/**
 * What we use of the superblock.
 */
export interface XenixSuperblock {
    // The first block past the inode list, which starts at block 2.
    readonly isize: number;
    // The number of blocks in the file system, counting the boot block and the superblock. It can be a little more
    // than the disk holds.
    readonly fsize: number;
    // When the superblock was last written, in seconds since 1970.
    readonly time: number;
    // Whether it has XENIX 3's magic number, which XENIX 3.1 and later write.
    readonly hasMagic: boolean;
}

/**
 * An inode, the file's own record.
 */
export interface XenixInode {
    // Its number, from 1.
    readonly number: number;
    // The type and permission bits.
    readonly mode: number;
    // The number of directory entries that name it.
    readonly nlink: number;
    readonly uid: number;
    readonly gid: number;
    // Size in bytes.
    readonly size: number;
    // Modification time in seconds since 1970.
    readonly mtime: number;
    // The 13 block addresses: 10 data blocks, then single, double, and triple indirect blocks. Zero is none.
    readonly addresses: readonly number[];
}

/**
 * A regular file in the file system. A file with several names (hard links) is listed under each of them.
 */
export class XenixFsFile implements FloppyDirEntry {
    // The path from the root, such as "bin/cat", with no leading "/".
    public readonly path: string;
    public readonly inode: XenixInode;
    // The path that the file was first listed under, if this is another name for it; otherwise an empty string.
    public readonly linkName: string;

    /**
     * @param path the path from the root, with no leading "/".
     * @param inode the file's inode.
     * @param linkName the path that the file was first listed under, or an empty string if this is that path.
     */
    constructor(path: string, inode: XenixInode, linkName: string) {
        this.path = path;
        this.inode = inode;
        this.linkName = linkName;
    }

    /**
     * The path from the root, such as "usr/lib/libc.a". Unix names have no extension, so the separator is ignored.
     * Directories are separated by "/", as the FloppyDirEntry interface says.
     */
    public getFilename(extensionSeparator: string): string {
        return this.path;
    }

    /**
     * The size in bytes, from the inode.
     */
    public getSize(): number {
        return this.inode.size;
    }

    /**
     * The modification time.
     */
    public getDate(): Date | undefined {
        return new Date(this.inode.mtime*1000);
    }

    /**
     * The modification time is a Unix time, an exact instant.
     */
    public getDatePrecision(): DatePrecision {
        return DatePrecision.MOMENT;
    }

    /**
     * Unix has no system files.
     */
    public isSystemFile(): boolean {
        return false;
    }

    /**
     * Nothing is hidden. (Names that start with "." are a convention of ls, not of the file system.)
     */
    public isHidden(): boolean {
        return false;
    }

    /**
     * The permission bits, such as 0o755.
     */
    public getPermissions(): number {
        return this.inode.mode & MODE_PERMISSION_MASK;
    }
}

/**
 * The data blocks of a file, in order, and what went wrong finding them.
 */
interface FileBlocks {
    // Block numbers in the stream, 0 for a hole, or UNKNOWN_BLOCK.
    readonly blocks: number[];
    readonly damage: FileDamage;
}

/**
 * What the walk of the directory tree found.
 */
interface DirectoryScan {
    readonly files: XenixFsFile[];
    readonly directoryCount: number;
    readonly skippedCount: number;
    readonly problems: string[];
}

/**
 * A file on a Xenix file system disk: one in the file system, or a member of the tar archive that follows it on a
 * floppy.
 */
export type XenixFsEntry = XenixFsFile | XenixTarFile;

/**
 * A Xenix file system, on a floppy or a hard disk.
 */
export class XenixFs implements FloppyFileSystem<XenixFsEntry> {
    // The floppy or hard disk.
    public readonly disk: DiskVolume;
    // Where the file system's blocks are on it.
    public readonly layout: XenixLayout;
    public readonly nameAndVersion = "Xenix";
    // The sides of a floppy that the file system uses, which can be fewer than the image has, or undefined on a hard
    // disk.
    public readonly sideCount: number | undefined;
    public readonly superblock: XenixSuperblock;
    // The regular files, in the order of a walk of the tree, each directory's entries in the order they're stored.
    public readonly files: XenixFsFile[];
    // The number of directories, not counting the root.
    public readonly directoryCount: number;
    // The number of entries that aren't regular files or directories, such as devices and FIFOs, which aren't listed.
    public readonly skippedCount: number;
    // What's wrong with the tree, such as unreadable directories, as short phrases. Empty if nothing.
    public readonly problems: string[];
    // A tar archive on the floppy after the file system, or undefined if there isn't one. Its members are listed
    // after the file system's files.
    public readonly trailingArchive: XenixTar | undefined;

    /**
     * Read the directory tree.
     *
     * @param layout where the file system's blocks are.
     * @param superblock the file system's superblock.
     */
    constructor(layout: XenixLayout, superblock: XenixSuperblock) {
        this.disk = layout.volume;
        this.layout = layout;
        this.sideCount = layout.sideCount;
        this.superblock = superblock;

        const scan = this.scanDirectories();
        this.files = scan.files;
        this.directoryCount = scan.directoryCount;
        this.skippedCount = scan.skippedCount;
        this.problems = scan.problems;
        this.trailingArchive = this.findTrailingArchive();
    }

    /**
     * The number of inodes the file system has room for.
     */
    public getInodeCount(): number {
        return (this.superblock.isize - FIRST_INODE_BLOCK)*INODES_PER_BLOCK;
    }

    /**
     * Every regular file, then the members of the archive that follows the file system, if there is one. Unix has
     * no system files, so the flag has no effect.
     */
    public getDirEntries(includeSystemFiles: boolean): XenixFsEntry[] {
        return [...this.files, ...(this.trailingArchive?.files ?? [])];
    }

    /**
     * The positions of the sectors that hold the file's data. Holes (blocks the file never wrote) and blocks whose
     * addresses couldn't be read have none.
     */
    public getFileSectorPositions(entry: XenixFsEntry): SectorPosition[] {
        if (entry instanceof XenixTarFile) {
            return entry.sectorPositions;
        }
        return this.getFileBlocks(entry.inode).blocks
            .filter(block => block > 0)
            .map(block => this.layout.blockPosition(block));
    }

    /**
     * The file's bytes. Sectors that can't be read are zero-filled.
     */
    public readFile(entry: XenixFsEntry): Uint8Array {
        return this.readFileWithDamage(entry).binary;
    }

    /**
     * The file's bytes as with readFile(), and what was wrong: sectors that were missing or had CRC errors (including
     * indirect blocks), and block addresses outside the file system. An archive member is read by the archive.
     */
    public readFileWithDamage(entry: XenixFsEntry): FloppyFileContents {
        if (entry instanceof XenixTarFile) {
            if (this.trailingArchive === undefined) {
                throw new Error("Xenix: an archive member of another disk");
            }
            return this.trailingArchive.readFileWithDamage(entry);
        }
        return this.readInode(entry.inode);
    }

    /**
     * Read the inode with the given number, or return undefined if its block can't be read.
     */
    public getInode(number: number): XenixInode | undefined {
        const index = number - 1;
        const block = readXenixLayoutBlock(this.layout, FIRST_INODE_BLOCK + Math.floor(index/INODES_PER_BLOCK));
        return block === undefined ? undefined : parseInode(number, block, (index % INODES_PER_BLOCK)*INODE_SIZE);
    }

    /**
     * Look for a tar archive on a floppy after the end of the file system: the first block past it where one starts.
     * Other blocks fail at the first header's checksum, so the search is quick.
     */
    private findTrailingArchive(): XenixTar | undefined {
        const layout = this.layout;
        if (!(layout instanceof XenixFloppyLayout)) {
            return undefined;
        }
        for (let block = this.superblock.fsize; block < layout.blockCount; block++) {
            const archive = decodeXenixTarStream(layout.volume, layout.sideCount, block);
            if (archive !== undefined) {
                return archive;
            }
        }
        return undefined;
    }

    /**
     * Read the bytes of an inode's file, with what was wrong with them.
     */
    private readInode(inode: XenixInode): FloppyFileContents {
        const {blocks, damage} = this.getFileBlocks(inode);
        const parts: Uint8Array[] = [];
        let reportedBadAddress = false;
        for (const block of blocks) {
            if (block === 0 || block === UNKNOWN_BLOCK) {
                // A hole reads as zeros. An unknown block was already reported as its indirect block's damage.
                parts.push(new Uint8Array(XENIX_BLOCK_SIZE));
                continue;
            }
            if (block < this.superblock.isize || block >= this.superblock.fsize) {
                if (!reportedBadAddress) {
                    damage.directoryErrors.push("block address outside the file system");
                    reportedBadAddress = true;
                }
                parts.push(new Uint8Array(XENIX_BLOCK_SIZE));
                continue;
            }
            const position = this.layout.blockPosition(block);
            const sector = block < this.layout.blockCount ? this.disk.readSector(position) : undefined;
            if (sector === undefined || sector.data.length !== XENIX_BLOCK_SIZE) {
                damage.missingSectors.push(position);
                parts.push(new Uint8Array(XENIX_BLOCK_SIZE));
            } else {
                if (sector.crcError) {
                    damage.crcErrorSectors.push(position);
                }
                parts.push(sector.data);
            }
        }

        return {binary: concatByteArrays(parts).subarray(0, inode.size), damage};
    }

    /**
     * The data blocks of an inode's file, as many as its size needs, from its direct addresses and its indirect
     * blocks.
     */
    private getFileBlocks(inode: XenixInode): FileBlocks {
        const damage = new FileDamage();
        // A size bigger than the whole file system is damage; don't build a list of millions of blocks for it.
        let blockCount = Math.ceil(inode.size/XENIX_BLOCK_SIZE);
        if (blockCount > this.superblock.fsize) {
            damage.directoryErrors.push("size larger than the file system");
            blockCount = this.superblock.fsize;
        }

        const blocks: number[] = [];
        for (let i = 0; i < DIRECT_ADDRESS_COUNT && blocks.length < blockCount; i++) {
            blocks.push(inode.addresses[i]);
        }
        for (let level = 1; level <= INDIRECT_LEVELS && blocks.length < blockCount; level++) {
            this.appendIndirectBlocks(inode.addresses[DIRECT_ADDRESS_COUNT + level - 1], level, blockCount, blocks,
                damage);
        }

        return {blocks, damage};
    }

    /**
     * Add the data blocks that an indirect block leads to, up to the given count.
     *
     * @param address the indirect block's number, or 0 if the file has a hole there.
     * @param level 1 if the block holds addresses of data blocks, 2 if of single indirect blocks, 3 if of double.
     * @param blockCount the number of data blocks the file has.
     * @param blocks the data blocks found so far, added to.
     * @param damage what went wrong, added to.
     */
    private appendIndirectBlocks(address: number, level: number, blockCount: number, blocks: number[],
                                 damage: FileDamage): void {

        const span = ADDRESSES_PER_INDIRECT_BLOCK ** level;
        const end = Math.min(blockCount, blocks.length + span);

        const validAddress = address >= this.superblock.isize && address < this.superblock.fsize;
        const data = address === 0 || !validAddress ? undefined : readXenixLayoutBlock(this.layout, address);
        if (data === undefined) {
            if (address !== 0) {
                if (validAddress) {
                    damage.missingSectors.push(this.layout.blockPosition(address));
                } else {
                    damage.directoryErrors.push("indirect block address outside the file system");
                }
            }
            // A hole is zeros; a lost indirect block's blocks are unknown.
            const fill = address === 0 ? 0 : UNKNOWN_BLOCK;
            while (blocks.length < end) {
                blocks.push(fill);
            }
            return;
        }

        for (let i = 0; i < ADDRESSES_PER_INDIRECT_BLOCK && blocks.length < end; i++) {
            const entry = readBe32(data, i*4);
            if (level === 1) {
                blocks.push(entry);
            } else {
                this.appendIndirectBlocks(entry, level - 1, end, blocks, damage);
            }
        }
    }

    /**
     * Walk the directory tree from the root, listing the regular files. Damage is noted in the problems and skipped.
     */
    private scanDirectories(): DirectoryScan {
        const files: XenixFsFile[] = [];
        const problems: string[] = [];
        // The path each regular file was first listed under, by inode number, to mark the others as links.
        const firstPaths = new Map<number, string>();
        // Directories already entered, by inode number, so that a damaged tree can't loop.
        const visited = new Set<number>([ROOT_INODE]);
        const inodeCount = this.getInodeCount();
        let directoryCount = 0;
        let skippedCount = 0;

        /**
         * List one directory and, depth first, the directories in it.
         *
         * @param inode the directory's inode.
         * @param prefix the directory's path with a trailing "/", or an empty string for the root.
         * @param depth how deep the directory is, 0 for the root.
         */
        const walk = (inode: XenixInode, prefix: string, depth: number): void => {
            const shownPath = "/" + prefix;
            const {binary, damage} = this.readInode(inode);
            if (damage.hasReadProblems()) {
                problems.push(`directory ${shownPath} is damaged`);
            }

            for (let offset = 0; offset + DIR_ENTRY_SIZE <= binary.length; offset += DIR_ENTRY_SIZE) {
                const number = readBe16(binary, offset);
                const nameBytes = binary.subarray(offset + DIR_NAME_OFFSET, offset + DIR_NAME_OFFSET + DIR_NAME_LENGTH);
                const nameEnd = nameBytes.indexOf(0);
                const name = bytesToText(nameEnd === -1 ? nameBytes : nameBytes.subarray(0, nameEnd));
                if (number === 0 || name === "." || name === "..") {
                    // A free slot, or the links to this directory and its parent.
                    continue;
                }
                const path = prefix + name;
                if (number > inodeCount || name === "" || name.includes("/")) {
                    problems.push(`entry ${shownPath}${name} is damaged`);
                    continue;
                }
                const child = this.getInode(number);
                if (child === undefined) {
                    problems.push(`the inode of /${path} can't be read`);
                    continue;
                }

                const type = child.mode & MODE_TYPE_MASK;
                if (type === MODE_DIRECTORY) {
                    directoryCount++;
                    if (visited.has(number)) {
                        problems.push(`directory /${path} is listed twice`);
                    } else if (depth + 1 > MAX_DIRECTORY_DEPTH) {
                        problems.push(`directory /${path} is nested too deeply`);
                    } else {
                        visited.add(number);
                        walk(child, path + "/", depth + 1);
                    }
                } else if (type === MODE_REGULAR) {
                    const firstPath = firstPaths.get(number);
                    files.push(new XenixFsFile(path, child, firstPath ?? ""));
                    if (firstPath === undefined) {
                        firstPaths.set(number, path);
                    }
                } else {
                    // Devices, FIFOs, and Xenix's semaphores and shared data.
                    skippedCount++;
                }
            }
        };

        const root = this.getInode(ROOT_INODE);
        if (root === undefined) {
            // decodeXenixFs() read it already, so this only happens to a disk that changed since.
            problems.push("the root directory can't be read");
        } else {
            walk(root, "", 0);
        }
        for (const problem of problems) {
            TRS80_BASE_LOGGER.warn("Xenix: " + problem);
        }

        return {files, directoryCount, skippedCount, problems};
    }
}

/**
 * Parse the inode at the given offset of a block of the inode list.
 *
 * @param number the inode's number.
 * @param block the block of the inode list that holds it.
 * @param offset where it starts in the block.
 */
function parseInode(number: number, block: Uint8Array, offset: number): XenixInode {
    const addresses: number[] = [];
    for (let i = 0; i < ADDRESS_COUNT; i++) {
        addresses.push(readBe24(block, offset + INODE_ADDRESSES_OFFSET + i*3));
    }
    return {
        number,
        mode: readBe16(block, offset + INODE_MODE_OFFSET),
        nlink: readBe16(block, offset + INODE_NLINK_OFFSET),
        uid: readBe16(block, offset + INODE_UID_OFFSET),
        gid: readBe16(block, offset + INODE_GID_OFFSET),
        size: readBe32(block, offset + INODE_SIZE_OFFSET),
        mtime: readBe32(block, offset + INODE_MTIME_OFFSET),
        addresses,
    };
}

/**
 * Parse the superblock, or return undefined if it can't be a file system's: the inode list must have at least one
 * block, be on the disk, and end before the file system does, and the file system must be small enough that
 * three-byte block addresses reach all of it. With XENIX 3's magic, its blocks must be 512 bytes.
 *
 * @param block the stream's block 1.
 * @param streamBlockCount the number of blocks in the stream.
 */
function parseSuperblock(block: Uint8Array, streamBlockCount: number): XenixSuperblock | undefined {
    const isize = readBe16(block, SUPERBLOCK_ISIZE_OFFSET);
    const fsize = readBe32(block, SUPERBLOCK_FSIZE_OFFSET);
    if (isize <= FIRST_INODE_BLOCK || isize > streamBlockCount || fsize <= isize || fsize > 0xFFFFFF) {
        return undefined;
    }

    const hasMagic = readBe32(block, SUPERBLOCK_MAGIC_OFFSET) === XENIX_MAGIC;
    if (hasMagic) {
        const blockType = readBe32(block, SUPERBLOCK_TYPE_OFFSET);
        if (blockType !== BLOCK_TYPE_512) {
            TRS80_BASE_LOGGER.warn(`Xenix: block size code ${blockType} isn't supported`);
            return undefined;
        }
    }

    return {isize, fsize, time: readBe32(block, SUPERBLOCK_TIME_OFFSET), hasMagic};
}

/**
 * Whether the root inode is a directory whose first two entries are "." and "..", both itself, as every Unix file
 * system's root is. This is how we tell a file system from other data, since TRS-XENIX 1.x has no magic number.
 *
 * @param layout where the file system's blocks are.
 * @param superblock the file system's superblock.
 */
function hasRootDirectory(layout: XenixLayout, superblock: XenixSuperblock): boolean {
    const inodeBlock = readXenixLayoutBlock(layout, FIRST_INODE_BLOCK);
    if (inodeBlock === undefined) {
        return false;
    }
    const root = parseInode(ROOT_INODE, inodeBlock, (ROOT_INODE - 1)*INODE_SIZE);
    const firstBlock = root.addresses[0];
    if ((root.mode & MODE_TYPE_MASK) !== MODE_DIRECTORY || root.size < 2*DIR_ENTRY_SIZE ||
        firstBlock < superblock.isize || firstBlock >= superblock.fsize) {

        return false;
    }

    const data = readXenixLayoutBlock(layout, firstBlock);
    if (data === undefined) {
        return false;
    }
    const isEntry = (index: number, name: string): boolean => {
        const offset = index*DIR_ENTRY_SIZE;
        const nameBytes = data.subarray(offset + DIR_NAME_OFFSET, offset + DIR_NAME_OFFSET + DIR_NAME_LENGTH);
        const expected = new Uint8Array(DIR_NAME_LENGTH);
        expected.set(Array.from(name, c => c.charCodeAt(0)));
        return readBe16(data, offset) === ROOT_INODE && nameBytes.every((b, i) => b === expected[i]);
    };
    return isEntry(0, ".") && isEntry(1, "..");
}

/**
 * Decode the Xenix file system on the floppy, or return undefined if it doesn't hold one. The data tracks must be
 * Xenix's (sixteen 512-byte sectors), the superblock must make sense, and the root directory must start with "."
 * and "..". A two-sided image is tried two-sided first, then one-sided, since some disks were imaged two-sided
 * with a one-sided file system and nothing on side 1.
 */
export function decodeXenixFs(disk: FloppyDisk): XenixFs | undefined {
    if (!hasXenixGeometry(disk)) {
        return undefined;
    }

    const sideCounts = disk.getGeometry().sideCount >= 2 ? [2, 1] : [1];
    for (const sideCount of sideCounts) {
        const xenix = decodeXenixFsAt(new XenixFloppyLayout(disk, sideCount));
        if (xenix !== undefined) {
            return xenix;
        }
    }

    return undefined;
}

/**
 * Decode the Xenix file system whose blocks the layout gives, or return undefined if there isn't one there: the
 * superblock must make sense, and the root directory must start with "." and "..".
 */
export function decodeXenixFsAt(layout: XenixLayout): XenixFs | undefined {
    const block = readXenixLayoutBlock(layout, SUPERBLOCK_BLOCK);
    const superblock = block === undefined ? undefined : parseSuperblock(block, layout.blockCount);
    if (superblock === undefined || !hasRootDirectory(layout, superblock)) {
        return undefined;
    }
    return new XenixFs(layout, superblock);
}
