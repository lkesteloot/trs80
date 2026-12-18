import {describe, expect, it} from "vitest";
import {SectorPosition} from "./FloppyDisk.js";
import {decodeFloppyFileSystem} from "./FloppyFileSystem.js";
import {xenixBlockPosition} from "./XenixDisk.js";
import {decodeXenixFs, XenixFs, type XenixFsFile} from "./XenixFs.js";
import {decodeXenixTar} from "./XenixTar.js";
import {XenixTestFloppyDisk} from "./XenixTestDisk.js";

const BLOCK_SIZE = 512;
const ADDRESSES_PER_BLOCK = 128;
const ROOT = 2;
// A Unix time in 1987.
const MTIME = 544914821;

/**
 * Write a big-endian number of the given number of bytes.
 */
function putBe(data: Uint8Array, offset: number, value: number, length: number): void {
    for (let i = length - 1; i >= 0; i--) {
        data[offset + i] = value & 0xFF;
        value = Math.floor(value/256);
    }
}

/**
 * Bytes that differ from block to block, so that a block read from the wrong place shows.
 */
function makeData(length: number, seed: number): Uint8Array {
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
class XenixFsBuilder {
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
 * An old-style tar header for a regular file, with a good checksum.
 */
function makeTarHeader(name: string, size: number): Uint8Array {
    const header = new Uint8Array(BLOCK_SIZE);
    const put = (offset: number, text: string) => header.set(Array.from(text, c => c.charCodeAt(0)), offset);
    put(0, name);
    put(100, "000644 ");
    put(108, "000003 ");
    put(116, "000003 ");
    put(124, size.toString(8).padStart(11, "0") + " ");
    put(136, "04036504205 ");
    put(148, "        ");
    const sum = header.reduce((total, b) => total + b, 0);
    put(148, sum.toString(8).padStart(6, "0") + "\0 ");
    return header;
}

/**
 * A file system with a text file at the root and a program in a directory.
 */
function makeSimpleFs(): {builder: XenixFsBuilder, readme: Uint8Array, cat: Uint8Array, bin: number, catInode: number} {
    const builder = new XenixFsBuilder(5, 1200);
    const readme = new TextEncoder().encode("Read me.\n");
    const cat = makeData(2000, 1);
    builder.addFile(ROOT, "readme", readme);
    const bin = builder.addDirectory(ROOT, "bin");
    const catInode = builder.addFile(bin, "cat", cat, {permissions: 0o755});
    return {builder, readme, cat, bin, catInode};
}

/**
 * Decode a disk that's expected to hold a file system.
 */
function decode(disk: XenixTestFloppyDisk): XenixFs {
    const xenix = decodeXenixFs(disk);
    if (xenix === undefined) {
        throw new Error("no Xenix file system");
    }
    return xenix;
}

/**
 * Find a file by its path.
 */
function findFile(xenix: XenixFs, path: string): XenixFsFile {
    const file = xenix.files.find(file => file.path === path);
    if (file === undefined) {
        throw new Error("no file " + path);
    }
    return file;
}

/**
 * The keys of sector positions, for comparing them.
 */
function keys(positions: SectorPosition[]): string[] {
    return positions.map(position => position.key());
}

describe("decodeXenixFs", () => {
    it("lists the files in each directory", () => {
        const {builder, readme, cat} = makeSimpleFs();
        const disk = new XenixTestFloppyDisk(77, 1);
        disk.writeStream(builder.build());
        const xenix = decode(disk);

        expect(xenix.nameAndVersion).to.equal("Xenix");
        expect(xenix.sideCount).to.equal(1);
        expect(xenix.superblock).to.eql({isize: 5, fsize: 1200, time: MTIME, hasMagic: false});
        expect(xenix.getInodeCount()).to.equal(24);
        expect(xenix.directoryCount).to.equal(1);
        expect(xenix.problems).to.eql([]);
        expect(xenix.files.map(file => file.getFilename("."))).to.eql(["readme", "bin/cat"]);
        expect(xenix.trailingArchive).to.be.undefined;

        const catFile = findFile(xenix, "bin/cat");
        expect(catFile.getSize()).to.equal(2000);
        expect(catFile.getPermissions()).to.equal(0o755);
        expect(catFile.getDate()?.getTime()).to.equal(MTIME*1000);
        expect(catFile.linkName).to.equal("");
        expect(Array.from(xenix.readFile(catFile))).to.eql(Array.from(cat));
        expect(Array.from(xenix.readFile(findFile(xenix, "readme")))).to.eql(Array.from(readme));
    });

    it("reads files through single and double indirect blocks", () => {
        const builder = new XenixFsBuilder(5, 1200);
        // 10 direct blocks, 128 through the single indirect block, and 62 through the double.
        const big = makeData(200*BLOCK_SIZE - 7, 2);
        builder.addFile(ROOT, "big", big);
        const disk = new XenixTestFloppyDisk(77, 1);
        disk.writeStream(builder.build());
        const xenix = decode(disk);

        const file = findFile(xenix, "big");
        const {binary, damage} = xenix.readFileWithDamage(file);
        expect(damage.isDamaged()).to.be.false;
        expect(Array.from(binary)).to.eql(Array.from(big));
        expect(xenix.getFileSectorPositions(file)).to.have.length(200);
        expect(file.inode.addresses[11]).to.not.equal(0);
        expect(file.inode.addresses[12]).to.equal(0);
    });

    it("reads holes as zeros", () => {
        const builder = new XenixFsBuilder(5, 1200);
        const data = makeData(12*BLOCK_SIZE, 3);
        // One hole among the direct blocks and one behind the single indirect block.
        builder.addFile(ROOT, "sparse", data, {holes: [3, 11]});
        const disk = new XenixTestFloppyDisk(77, 1);
        disk.writeStream(builder.build());
        const xenix = decode(disk);

        const file = findFile(xenix, "sparse");
        const {binary, damage} = xenix.readFileWithDamage(file);
        expect(damage.isDamaged()).to.be.false;
        const expected = data.slice();
        expected.fill(0, 3*BLOCK_SIZE, 4*BLOCK_SIZE);
        expected.fill(0, 11*BLOCK_SIZE, 12*BLOCK_SIZE);
        expect(Array.from(binary)).to.eql(Array.from(expected));
        expect(xenix.getFileSectorPositions(file)).to.have.length(10);
    });

    it("lists another name of a file as a link to the first", () => {
        const {builder, cat, bin, catInode} = makeSimpleFs();
        builder.addLink(bin, "l", catInode);
        const disk = new XenixTestFloppyDisk(77, 1);
        disk.writeStream(builder.build());
        const xenix = decode(disk);

        const link = findFile(xenix, "bin/l");
        expect(link.linkName).to.equal("bin/cat");
        expect(link.inode.nlink).to.equal(2);
        expect(Array.from(xenix.readFile(link))).to.eql(Array.from(cat));
    });

    it("counts devices without listing them", () => {
        const {builder} = makeSimpleFs();
        const dev = builder.addDirectory(ROOT, "dev");
        builder.addDevice(dev, "tty");
        builder.addDevice(dev, "console");
        const disk = new XenixTestFloppyDisk(77, 1);
        disk.writeStream(builder.build());
        const xenix = decode(disk);

        expect(xenix.skippedCount).to.equal(2);
        expect(xenix.directoryCount).to.equal(2);
        expect(xenix.files.map(file => file.path)).to.eql(["readme", "bin/cat"]);
    });

    it("reports missing and CRC-damaged sectors", () => {
        const {builder} = makeSimpleFs();
        const disk = new XenixTestFloppyDisk(77, 1);
        disk.writeStream(builder.build());
        const positions = decode(disk).getFileSectorPositions(findFile(decode(disk), "bin/cat"));
        disk.removeSector(positions[1]);
        disk.setSectorCrcError(positions[2]);

        const xenix = decode(disk);
        const {binary, damage} = xenix.readFileWithDamage(findFile(xenix, "bin/cat"));
        expect(binary).to.have.length(2000);
        expect(keys(damage.missingSectors)).to.eql(keys([positions[1]]));
        expect(keys(damage.crcErrorSectors)).to.eql(keys([positions[2]]));
        expect(Array.from(binary.subarray(BLOCK_SIZE, 2*BLOCK_SIZE))).to.eql(new Array(BLOCK_SIZE).fill(0));
    });

    it("loses the blocks of an unreadable indirect block", () => {
        const builder = new XenixFsBuilder(5, 1200);
        const data = makeData(20*BLOCK_SIZE, 4);
        builder.addFile(ROOT, "file", data);
        const disk = new XenixTestFloppyDisk(77, 1);
        disk.writeStream(builder.build());
        const indirect = xenixBlockPosition(findFile(decode(disk), "file").inode.addresses[10], 1);
        disk.removeSector(indirect);

        const xenix = decode(disk);
        const file = findFile(xenix, "file");
        const {binary, damage} = xenix.readFileWithDamage(file);
        expect(keys(damage.missingSectors)).to.eql(keys([indirect]));
        expect(Array.from(binary.subarray(0, 10*BLOCK_SIZE))).to.eql(Array.from(data.subarray(0, 10*BLOCK_SIZE)));
        expect(binary.subarray(10*BLOCK_SIZE).every(b => b === 0)).to.be.true;
        expect(xenix.getFileSectorPositions(file)).to.have.length(10);
    });

    it("notes a damaged entry and lists the rest", () => {
        const {builder} = makeSimpleFs();
        builder.addRawEntry(ROOT, "ghost", 999);
        const disk = new XenixTestFloppyDisk(77, 1);
        disk.writeStream(builder.build());
        const xenix = decode(disk);

        expect(xenix.problems).to.eql(["entry /ghost is damaged"]);
        expect(xenix.files.map(file => file.path)).to.eql(["readme", "bin/cat"]);
    });

    it("reads a two-sided file system, and a one-sided one on a two-sided image", () => {
        const {builder, cat} = makeSimpleFs();
        const stream = builder.build();

        const twoSided = new XenixTestFloppyDisk(77, 2);
        twoSided.writeStream(stream);
        const xenix2 = decode(twoSided);
        expect(xenix2.sideCount).to.equal(2);
        expect(Array.from(xenix2.readFile(findFile(xenix2, "bin/cat")))).to.eql(Array.from(cat));

        // Imaged two-sided, but side 1 is only filler.
        const oneSided = new XenixTestFloppyDisk(77, 2);
        oneSided.writeStream(stream, 1);
        const xenix1 = decode(oneSided);
        expect(xenix1.sideCount).to.equal(1);
        expect(Array.from(xenix1.readFile(findFile(xenix1, "bin/cat")))).to.eql(Array.from(cat));
    });

    it("accepts XENIX 3's magic number with 512-byte blocks only", () => {
        const withMagic = new XenixTestFloppyDisk(77, 1);
        withMagic.writeStream(makeSimpleFs().builder.build({blockType: 1}));
        expect(decode(withMagic).superblock.hasMagic).to.be.true;

        const bigBlocks = new XenixTestFloppyDisk(77, 1);
        bigBlocks.writeStream(makeSimpleFs().builder.build({blockType: 2}));
        expect(decodeXenixFs(bigBlocks)).to.be.undefined;
    });

    it("rejects disks without a file system", () => {
        expect(decodeXenixFs(new XenixTestFloppyDisk(77, 1))).to.be.undefined;

        const zeroed = new XenixTestFloppyDisk(77, 1);
        zeroed.writeStream(new Uint8Array(20*BLOCK_SIZE));
        expect(decodeXenixFs(zeroed)).to.be.undefined;

        // A good superblock, but the root's first entry isn't "." (it's a file's data instead).
        const stream = makeSimpleFs().builder.build();
        const rootData = (stream[2*BLOCK_SIZE + 64 + 12] << 16 | stream[2*BLOCK_SIZE + 64 + 13] << 8 |
            stream[2*BLOCK_SIZE + 64 + 14])*BLOCK_SIZE;
        stream[rootData + 2] = "x".charCodeAt(0);
        const noDot = new XenixTestFloppyDisk(77, 1);
        noDot.writeStream(stream);
        expect(decodeXenixFs(noDot)).to.be.undefined;
    });

    it("wins over a stale tar header in the boot block", () => {
        // A tar header for a two-block member, which covers the superblock and the first inode block. The next
        // block holds inodes 9 to 16, which this file system doesn't use, so it's zero: tar's end of archive.
        const stream = makeSimpleFs().builder.build();
        stream.set(makeTarHeader("stale", 2*BLOCK_SIZE));
        const disk = new XenixTestFloppyDisk(77, 1);
        disk.writeStream(stream);

        expect(decodeXenixTar(disk)?.files.map(file => file.name)).to.eql(["stale"]);
        expect(decodeFloppyFileSystem(disk)).to.be.instanceOf(XenixFs);
    });

    it("lists the members of a tar archive after the file system", () => {
        // The file system ends at block 100, and the archive starts at 110, after some filler.
        const fileSystem = makeSimpleFs().builder.build();
        const game = makeData(1500, 5);
        const archive = new Uint8Array(4*BLOCK_SIZE + 2*BLOCK_SIZE);
        archive.set(makeTarHeader("usr/games/wof", game.length));
        archive.set(game, BLOCK_SIZE);
        const stream = new Uint8Array(110*BLOCK_SIZE + archive.length).fill(0xE5);
        stream.set(fileSystem.subarray(0, 100*BLOCK_SIZE));
        stream.set(archive, 110*BLOCK_SIZE);
        // The superblock says 100 blocks.
        stream.set([0, 0, 0, 100], BLOCK_SIZE + 2);
        const disk = new XenixTestFloppyDisk(77, 1);
        disk.writeStream(stream);
        const xenix = decode(disk);

        expect(xenix.trailingArchive?.firstBlock).to.equal(110);
        const entries = xenix.getDirEntries(true);
        expect(entries.map(entry => entry.getFilename("."))).to.eql(["readme", "bin/cat", "usr/games/wof"]);
        const member = entries[2];
        expect(Array.from(xenix.readFile(member))).to.eql(Array.from(game));
        expect(keys(xenix.getFileSectorPositions(member))).to.eql(keys([111, 112, 113].map(block =>
            xenixBlockPosition(block, 1))));
    });
});
