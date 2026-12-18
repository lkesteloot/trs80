/**
 * Test material for the Xenix decoders: an in-memory floppy in the Xenix layout, and a builder of small Xenix file
 * systems. It isn't exported from the package.
 */

import {Density, FloppyDisk, FloppyDiskGeometry, SectorData, SectorInfo, SectorPosition} from "./FloppyDisk.js";

const SECTOR_SIZE = 512;
const SECTORS_PER_TRACK = 16;
const FILL_BYTE = 0xE5;

/**
 * A floppy in the Xenix layout: an unused FM boot track on cylinder 0 side 0, and MFM tracks of
 * sixteen 512-byte sectors numbered from 1 everywhere else. The sectors are kept in a map.
 */
export class XenixTestFloppyDisk extends FloppyDisk {
    public readonly className = "XenixTestFloppyDisk";
    private readonly geometry: FloppyDiskGeometry;
    private readonly sectors = new Map<string, Uint8Array>();
    private readonly crcErrorKeys = new Set<string>();

    /**
     * @param cylinderCount the number of cylinders.
     * @param sideCount the number of sides.
     */
    constructor(cylinderCount: number, sideCount: number) {
        super(new Uint8Array(0), undefined, []);

        const sectorInfos: SectorInfo[] = [];
        for (let cylinder = 0; cylinder < cylinderCount; cylinder++) {
            for (let side = 0; side < sideCount; side++) {
                if (cylinder === 0 && side === 0) {
                    // The boot track, FM with 26 sectors of 128 bytes.
                    for (let sector = 1; sector <= 26; sector++) {
                        const position = SectorPosition.make(0, 0, sector);
                        sectorInfos.push(new SectorInfo(position, Density.SINGLE, 128));
                        this.sectors.set(position.key(), new Uint8Array(128).fill(FILL_BYTE));
                    }
                } else {
                    for (let sector = 1; sector <= SECTORS_PER_TRACK; sector++) {
                        const position = SectorPosition.make(cylinder, side, sector);
                        sectorInfos.push(new SectorInfo(position, Density.DOUBLE, SECTOR_SIZE));
                        this.sectors.set(position.key(), new Uint8Array(SECTOR_SIZE).fill(FILL_BYTE));
                    }
                }
            }
        }
        this.geometry = FloppyDiskGeometry.make(cylinderCount, sideCount, sectorInfos)!;
    }

    /**
     * Describes the test disk.
     */
    public getDescription(): string {
        return "Test floppy";
    }

    public getGeometry(): FloppyDiskGeometry {
        return this.geometry;
    }

    /**
     * Read a sector from the map.
     */
    public readSector(sectorPosition: SectorPosition): SectorData | undefined {
        const data = this.sectors.get(sectorPosition.key());
        if (data === undefined) {
            return undefined;
        }
        const sectorData = new SectorData(data, sectorPosition, Density.DOUBLE);
        sectorData.crcError = this.crcErrorKeys.has(sectorPosition.key());
        return sectorData;
    }

    /**
     * Make a sector read with a CRC error.
     */
    public setSectorCrcError(position: SectorPosition): void {
        this.crcErrorKeys.add(position.key());
    }

    /**
     * Remove a sector so that it can't be read.
     */
    public removeSector(position: SectorPosition): void {
        this.sectors.delete(position.key());
    }

    /**
     * Write bytes to the block stream, in order, starting at linear track 1, where track = cylinder*sides + side.
     * A short last sector is left padded with the fill byte.
     *
     * @param archive the bytes, such as a tar archive or a file system.
     * @param sideCount the sides the stream spans, by default the disk's. A one-sided stream on a two-sided disk
     * leaves side 1 as filler.
     */
    public writeStream(archive: Uint8Array, sideCount = this.geometry.sideCount): void {
        const sectorCount = Math.ceil(archive.length/SECTOR_SIZE);
        for (let i = 0; i < sectorCount; i++) {
            const track = 1 + Math.floor(i/SECTORS_PER_TRACK);
            const position = SectorPosition.make(Math.floor(track/sideCount), track % sideCount,
                1 + i % SECTORS_PER_TRACK);
            const data = this.sectors.get(position.key());
            if (data === undefined) {
                // Off the end of the disk, which is how a multi-volume member gets cut off.
                break;
            }
            data.set(archive.subarray(i*SECTOR_SIZE, (i + 1)*SECTOR_SIZE));
        }
    }
}

export const BLOCK_SIZE = 512;
const ADDRESSES_PER_BLOCK = 128;
export const ROOT = 2;
// A Unix time in 1987.
export const MTIME = 544914821;

/**
 * Write a big-endian number of the given number of bytes.
 */
export function putBe(data: Uint8Array, offset: number, value: number, length: number): void {
    for (let i = length - 1; i >= 0; i--) {
        data[offset + i] = value & 0xFF;
        value = Math.floor(value/256);
    }
}

/**
 * Bytes that differ from block to block, so that a block read from the wrong place shows.
 */
export function makeData(length: number, seed: number): Uint8Array {
    const data = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
        data[i] = (i*7 + seed + Math.floor(i/BLOCK_SIZE)*13) & 0xFF;
    }
    return data;
}

/**
 * What the builder keeps of each inode until it writes them.
 */
interface InodeSpec {
    mode: number;
    nlink: number;
    size: number;
    addresses: number[];
    uid: number;
    gid: number;
}

/**
 * Options for a file made by the builder.
 */
interface FileOptions {
    // The permission bits, 0o644 by default.
    permissions?: number;
    // Indexes of the file's blocks to leave as holes.
    holes?: number[];
}

/**
 * Builds the block stream of a small Xenix file system: boot block, superblock, inodes, and then the data, with
 * directories written last.
 */
export class XenixFsBuilder {
    public readonly isize: number;
    public readonly fsize: number;
    private readonly stream: Uint8Array;
    private nextBlock: number;
    private nextInode = ROOT + 1;
    private readonly inodes = new Map<number, InodeSpec>();
    // The entries of each directory, by its inode number.
    private readonly directories = new Map<number, [number, string][]>();

    /**
     * @param isize the first block past the inode list.
     * @param fsize the blocks in the file system.
     */
    constructor(isize: number, fsize: number) {
        this.isize = isize;
        this.fsize = fsize;
        this.stream = new Uint8Array(fsize*BLOCK_SIZE);
        this.nextBlock = isize;
        this.directories.set(ROOT, [[ROOT, "."], [ROOT, ".."]]);
    }

    /**
     * Add a regular file to a directory, returning its inode number.
     */
    public addFile(directory: number, name: string, data: Uint8Array, options: FileOptions = {}): number {
        const addresses = this.writeData(data, new Set(options.holes ?? []));
        return this.addEntry(directory, name, {
            mode: 0o100000 | (options.permissions ?? 0o644), nlink: 1, size: data.length, addresses, uid: 3, gid: 3,
        });
    }

    /**
     * Add a directory to a directory, returning its inode number.
     */
    public addDirectory(parent: number, name: string): number {
        const number = this.addEntry(parent, name, {mode: 0o040755, nlink: 2, size: 0, addresses: [], uid: 0, gid: 0});
        this.directories.set(number, [[number, "."], [parent, ".."]]);
        return number;
    }

    /**
     * Add a character device to a directory.
     */
    public addDevice(directory: number, name: string): void {
        this.addEntry(directory, name, {mode: 0o020622, nlink: 1, size: 0, addresses: [], uid: 0, gid: 0});
    }

    /**
     * Give an existing inode another name (a hard link).
     */
    public addLink(directory: number, name: string, number: number): void {
        this.inodes.get(number)!.nlink++;
        this.addRawEntry(directory, name, number);
    }

    /**
     * Add a directory entry without an inode behind it, as damage would.
     */
    public addRawEntry(directory: number, name: string, number: number): void {
        this.directories.get(directory)!.push([number, name]);
    }

    /**
     * Write the directories, the inodes, and the superblock, and return the stream.
     *
     * @param magic whether to write XENIX 3's magic number and this block size code.
     */
    public build(magic?: {blockType: number}): Uint8Array {
        for (const [number, entries] of this.directories) {
            const data = new Uint8Array(entries.length*16);
            entries.forEach(([entryNumber, name], i) => {
                putBe(data, i*16, entryNumber, 2);
                data.set(Array.from(name, c => c.charCodeAt(0)), i*16 + 2);
            });
            const addresses = this.writeData(data, new Set());
            const existing = this.inodes.get(number);
            this.inodes.set(number, {
                mode: 0o040755, nlink: existing?.nlink ?? 2, size: data.length, addresses, uid: 0, gid: 0,
            });
        }

        for (const [number, spec] of this.inodes) {
            const offset = (2 + Math.floor((number - 1)/8))*BLOCK_SIZE + ((number - 1) % 8)*64;
            putBe(this.stream, offset, spec.mode, 2);
            putBe(this.stream, offset + 2, spec.nlink, 2);
            putBe(this.stream, offset + 4, spec.uid, 2);
            putBe(this.stream, offset + 6, spec.gid, 2);
            putBe(this.stream, offset + 8, spec.size, 4);
            spec.addresses.forEach((address, i) => putBe(this.stream, offset + 12 + i*3, address, 3));
            putBe(this.stream, offset + 56, MTIME, 4);
        }

        const superblock = BLOCK_SIZE;
        putBe(this.stream, superblock, this.isize, 2);
        putBe(this.stream, superblock + 2, this.fsize, 4);
        putBe(this.stream, superblock + 414, MTIME, 4);
        if (magic !== undefined) {
            putBe(this.stream, superblock + 0x1F0, 0x2B5544, 4);
            putBe(this.stream, superblock + 0x1F4, magic.blockType, 4);
        }

        return this.stream;
    }

    /**
     * Give an inode a number and an entry in a directory.
     */
    private addEntry(directory: number, name: string, spec: InodeSpec): number {
        const number = this.nextInode++;
        this.inodes.set(number, spec);
        this.addRawEntry(directory, name, number);
        return number;
    }

    /**
     * Write a file's data to new blocks, with indirect blocks as needed, and return the inode's 13 addresses.
     */
    private writeData(data: Uint8Array, holes: Set<number>): number[] {
        const blocks: number[] = [];
        for (let i = 0; i < Math.ceil(data.length/BLOCK_SIZE); i++) {
            if (holes.has(i)) {
                blocks.push(0);
            } else {
                const block = this.nextBlock++;
                this.stream.set(data.subarray(i*BLOCK_SIZE, (i + 1)*BLOCK_SIZE), block*BLOCK_SIZE);
                blocks.push(block);
            }
        }

        const addresses = new Array<number>(13).fill(0);
        blocks.slice(0, 10).forEach((block, i) => addresses[i] = block);
        const rest = blocks.slice(10);
        for (let level = 1; level <= 3 && rest.length > 0; level++) {
            addresses[9 + level] = this.writeIndirect(rest.splice(0, ADDRESSES_PER_BLOCK ** level), level);
        }
        return addresses;
    }

    /**
     * Write an indirect block that leads to the given data blocks, and return its number.
     */
    private writeIndirect(blocks: number[], level: number): number {
        const block = this.nextBlock++;
        const span = ADDRESSES_PER_BLOCK ** (level - 1);
        for (let i = 0; i*span < blocks.length; i++) {
            const address = level === 1 ? blocks[i] : this.writeIndirect(blocks.slice(i*span, (i + 1)*span), level - 1);
            putBe(this.stream, block*BLOCK_SIZE + i*4, address, 4);
        }
        return block;
    }
}

/**
 * A file system with a text file at the root and a program in a directory.
 */
export function makeSimpleFs(): {builder: XenixFsBuilder, readme: Uint8Array, cat: Uint8Array, bin: number, catInode: number} {
    const builder = new XenixFsBuilder(5, 1200);
    const readme = new TextEncoder().encode("Read me.\n");
    const cat = makeData(2000, 1);
    builder.addFile(ROOT, "readme", readme);
    const bin = builder.addDirectory(ROOT, "bin");
    const catInode = builder.addFile(bin, "cat", cat, {permissions: 0o755});
    return {builder, readme, cat, bin, catInode};
}
