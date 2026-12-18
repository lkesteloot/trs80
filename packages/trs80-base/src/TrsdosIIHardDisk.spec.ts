import {describe, expect, it} from "vitest";
import {SectorPosition} from "./FloppyDisk.js";
import {decodeTrs80File} from "./Trs80FileDecoder.js";
import {decodeTrsdosIIHardDisk, TrsdosIIHardDisk} from "./TrsdosIIHardDisk.js";
import {decodeF48HardDisk} from "./F48HardDisk.js";
import {decodeEmuHardDisk} from "./EmuHardDisk.js";
import {RawHardDiskFormat} from "./RawHardDisk.js";
import {dumpToEmu, dumpToF48} from "./RawHardDiskTestImages.js";

const CYLINDERS = 4;
const HEADS = 2;
const SECTORS_PER_TRACK = 17;
const SECTOR_SIZE = 512;
const GRANULE_SIZE = 256;
const GRANULES_PER_TRACK = 34;
const DIR_ENTRY_SIZE = 64;
const GEOMETRY = {cylinderCount: CYLINDERS, headCount: HEADS, sectorsPerTrack: SECTORS_PER_TRACK};

// Granules of the file system's structures and files, all past the two boot tracks (granules 0 to 67).
const ROOT_TABLE = 70;
const ROOT_DATA = 71;
const BITMAP_TABLE = 72;
const SYSTEM_DIR_TABLE = 74;
const SYSTEM_DIR_DATA = 75;
const USER_DIR_TABLE = 76;
const USER_DIR_DATA = 77;
const SYSTEM_SYS_TABLE = 80;
const SYSTEM_SYS_DATA = 81;
const BACKED_UP_PRIMARY_TABLE = 84;
const BACKED_UP_SECONDARY_TABLE = 85;
const BACKED_UP_DATA = 86;
const LOST_TABLE = 88;
const LONG_TABLE = 90;
// LONG's data starts in the middle of a track and runs over three more, through both heads.
const LONG_DATA = 101;
const LONG_GRANULES = 120;

// Contents of SYSTEM/SYS, which says the version of the DOS.
const SYSTEM_SYS_TEXT = "\0\0TRSDOS-II ver. 04.04.00 Domestic    August 11, 1983\0";

// Contents of LONG, which spans tracks.
const LONG_BYTES = Uint8Array.from({length: LONG_GRANULES*GRANULE_SIZE - 100}, (_, i) => (i*7 + i/251) & 0xFF);

/**
 * Write a big-endian 24-bit value.
 */
function putBe24(bytes: Uint8Array, offset: number, value: number): void {
    bytes[offset] = (value >> 16) & 0xFF;
    bytes[offset + 1] = (value >> 8) & 0xFF;
    bytes[offset + 2] = value & 0xFF;
}

/**
 * Put a string in the bytes, as Latin-1.
 */
function putString(bytes: Uint8Array, offset: number, text: string): void {
    for (let i = 0; i < text.length; i++) {
        bytes[offset + i] = text.charCodeAt(i);
    }
}

/**
 * Make a block table granule from runs of [count, start granule].
 */
function makeBlockTable(extents: number[][]): Uint8Array {
    const bytes = new Uint8Array(GRANULE_SIZE);
    extents.forEach(([count, start], i) => {
        bytes[i*4] = count;
        putBe24(bytes, i*4 + 1, start);
    });
    return bytes;
}

/**
 * Make a 64-byte directory entry for a file of one-byte records.
 */
function makeEntry(flags: number, name: string, size: number, primary: number, secondary = 0): Uint8Array {
    const entry = new Uint8Array(DIR_ENTRY_SIZE);
    entry[0] = flags;
    putString(entry, 2, name.padEnd(24));
    // The EOF is the offset of the last record, and the record length is 1.
    putBe24(entry, 0x29, size - 1);
    entry[0x2D] = 1;
    putBe24(entry, 0x2F, primary);
    putBe24(entry, 0x33, secondary);
    return entry;
}

/**
 * Concatenate entries into one granule of a directory.
 */
function makeDirectory(entries: Uint8Array[]): Uint8Array {
    const bytes = new Uint8Array(GRANULE_SIZE);
    entries.forEach((entry, i) => bytes.set(entry, i*DIR_ENTRY_SIZE));
    return bytes;
}

/**
 * Build a dump of a TRSDOS-II hard disk, each track's sectors in ID order, interleaved as an operating system might.
 *
 * @param interleave logical sector n of a track is the one with the (n*interleave mod the sectors per track)th ID.
 * @param deviceType the parameter block's device type, 5 for a hard disk.
 * @param extraSectors sectors of zeros after the drive's, as the DREM's images have.
 */
function buildImage(interleave = 1, deviceType = 0x05, extraSectors = 0): Uint8Array {
    const trackSize = SECTORS_PER_TRACK*SECTOR_SIZE;
    const logical = new Uint8Array(CYLINDERS*HEADS*trackSize);
    const writeGranules = (granule: number, bytes: Uint8Array): void => {
        for (let offset = 0; offset < bytes.length; offset += GRANULE_SIZE) {
            logical.set(bytes.subarray(offset, offset + GRANULE_SIZE), (granule + offset/GRANULE_SIZE)*GRANULE_SIZE);
        }
    };

    // The geometry, then the parameter block.
    // Big-endian 16-bit cylinders and heads.
    logical[6] = CYLINDERS >> 8;
    logical[7] = CYLINDERS & 0xFF;
    logical[9] = HEADS;
    logical[0x0F] = 0x80;
    const pb = logical.subarray(SECTOR_SIZE, 2*SECTOR_SIZE);
    putString(pb, 0, "HARDDISK");
    pb[0x08] = 0xE0;
    pb[0x09] = 0x42;
    putBe24(pb, 0x13, ROOT_TABLE);
    putBe24(pb, 0x17, ROOT_TABLE);
    putBe24(pb, 0x1B, BITMAP_TABLE);
    putBe24(pb, 0x1F, BITMAP_TABLE);
    // Fewer than the disk has, as TRSDOS-II 4.2 writes.
    putBe24(pb, 0x23, 0x80);
    pb[0x26] = deviceType;
    pb[0x30] = 0x44;
    pb[0x31] = 3;

    writeGranules(ROOT_TABLE, makeBlockTable([[1, ROOT_DATA]]));
    writeGranules(ROOT_DATA, makeDirectory([
        makeEntry(0x98, "SYSTEM/DIR", 64, SYSTEM_DIR_TABLE),
        makeEntry(0x18, "USER001/DIR", 256, USER_DIR_TABLE),
    ]));
    writeGranules(BITMAP_TABLE, makeBlockTable([[1, BITMAP_TABLE + 1]]));
    const systemText = new TextEncoder().encode(SYSTEM_SYS_TEXT);
    writeGranules(SYSTEM_DIR_TABLE, makeBlockTable([[1, SYSTEM_DIR_DATA]]));
    writeGranules(SYSTEM_DIR_DATA, makeDirectory([
        makeEntry(0xC8, "SYSTEM/SYS", systemText.length, SYSTEM_SYS_TABLE),
    ]));
    writeGranules(SYSTEM_SYS_TABLE, makeBlockTable([[1, SYSTEM_SYS_DATA]]));
    writeGranules(SYSTEM_SYS_DATA, systemText);

    writeGranules(USER_DIR_TABLE, makeBlockTable([[1, USER_DIR_DATA]]));
    writeGranules(USER_DIR_DATA, makeDirectory([
        makeEntry(0x20, "LONG", LONG_BYTES.length, LONG_TABLE),
        // A blank primary block table, and a good secondary one.
        makeEntry(0x20, "BACKEDUP", 5, BACKED_UP_PRIMARY_TABLE, BACKED_UP_SECONDARY_TABLE),
        // Both block tables blank, as where an image lost its data.
        makeEntry(0x20, "LOST", 300, LOST_TABLE, LOST_TABLE),
    ]));
    writeGranules(LONG_TABLE, makeBlockTable([[LONG_GRANULES, LONG_DATA]]));
    writeGranules(LONG_DATA, LONG_BYTES);
    writeGranules(BACKED_UP_SECONDARY_TABLE, makeBlockTable([[1, BACKED_UP_DATA]]));
    writeGranules(BACKED_UP_DATA, new TextEncoder().encode("HELLO"));

    const image = new Uint8Array(logical.length + extraSectors*SECTOR_SIZE);
    for (let track = 0; track < logical.length/trackSize; track++) {
        for (let sector = 0; sector < SECTORS_PER_TRACK; sector++) {
            const slot = (sector*interleave) % SECTORS_PER_TRACK;
            const begin = track*trackSize + sector*SECTOR_SIZE;
            image.set(logical.subarray(begin, begin + SECTOR_SIZE), track*trackSize + slot*SECTOR_SIZE);
        }
    }
    return image;
}

/**
 * Decode an image that must decode.
 */
function decode(binary: Uint8Array): TrsdosIIHardDisk {
    const disk = decodeTrsdosIIHardDisk(binary);
    if (disk === undefined) {
        throw new Error("didn't decode");
    }
    return disk;
}

describe("TrsdosIIHardDisk", () => {
    it("reads the geometry and the file system", () => {
        const disk = decode(buildImage());
        expect(disk.getDescription()).to.equal("Raw hard disk, 4 cylinders, 2 heads");
        expect(disk.getGeometry()).to.eql({cylinderCount: CYLINDERS, headCount: HEADS,
            sectorsPerTrack: SECTORS_PER_TRACK, sectorSize: SECTOR_SIZE});
        expect(disk.interleave).to.equal(1);
        expect(disk.isWriteProtected()).to.be.true;
        expect(() => disk.writeSector(0, 0, 0, new Uint8Array(SECTOR_SIZE))).to.throw();

        const trsdosII = disk.fileSystem!;
        expect(trsdosII.nameAndVersion).to.equal("TRSDOS-II 4.4");
        expect(trsdosII.diskName).to.equal("HARDDISK");
        expect(trsdosII.sideCount).to.equal(HEADS);
        // From the geometry, not the parameter block.
        expect(trsdosII.granuleCount).to.equal(CYLINDERS*HEADS*GRANULES_PER_TRACK);
        expect(trsdosII.subdirectories).to.eql(["SYSTEM/DIR", "USER001/DIR"]);
        expect(trsdosII.files.map(file => file.name)).to.eql(["SYSTEM/SYS", "LONG", "BACKEDUP", "LOST"]);
        expect(trsdosII.getDirEntries(false).map(file => file.name)).to.eql(["LONG", "BACKEDUP", "LOST"]);
    });

    it("reads a file across tracks and heads", () => {
        const trsdosII = decode(buildImage()).fileSystem!;
        const long = trsdosII.files[1];
        const {binary, damage} = trsdosII.readFileWithDamage(long);
        expect(Array.from(binary)).to.eql(Array.from(LONG_BYTES));
        expect(damage.directoryErrors).to.eql([]);

        // Granule 101 is the second half of sector 17 (numbered from 1) of track 2, which is cylinder 1, head 0;
        // the next track is head 1.
        const positions = trsdosII.getFileSectorPositions(long);
        expect(positions[0].key()).to.equal(SectorPosition.make(1, 0, 17).key());
        expect(positions[1].key()).to.equal(SectorPosition.make(1, 1, 1).key());
        expect(positions.length).to.equal(61);
    });

    it("takes a blank block table's secondary copy, and reports one with none", () => {
        const trsdosII = decode(buildImage()).fileSystem!;
        const backedUp = trsdosII.files[2];
        expect(backedUp.blockTableError).to.equal(undefined);
        expect(new TextDecoder().decode(trsdosII.readFile(backedUp))).to.equal("HELLO");

        const lost = trsdosII.files[3];
        expect(lost.blockTableError).to.equal("block table is blank");
        expect(trsdosII.readFileWithDamage(lost).damage.directoryErrors).to.eql(
            ["block table is blank", "size exceeds allocation"]);
    });

    for (const interleave of [2, 7, 16]) {
        it(`finds a ${interleave}:1 interleave`, () => {
            const disk = decode(buildImage(interleave));
            expect(disk.interleave).to.equal(interleave);
            const trsdosII = disk.fileSystem!;
            expect(Array.from(trsdosII.readFile(trsdosII.files[1]))).to.eql(Array.from(LONG_BYTES));
        });
    }

    it("reads an image longer than the drive", () => {
        const disk = decode(buildImage(1, 0x05, 1000));
        expect(disk.getSectorCount()).to.equal(CYLINDERS*HEADS*SECTORS_PER_TRACK);
        expect(disk.readSector(CYLINDERS, 0, 0)).to.equal(undefined);
    });

    it("is recognized by its file system, whatever its name", () => {
        const binary = buildImage();
        for (const filename of ["512x8_trsdos_44.dsk", "disk.jv1", "hard"]) {
            expect(decodeTrs80File(binary, {filename}).className, filename).to.equal("TrsdosIIHardDisk");
        }
    });

    it("reads an F48 image", () => {
        const f48 = dumpToF48(buildImage(), GEOMETRY);
        const disk = decodeF48HardDisk(f48);
        expect(disk).to.be.instanceOf(TrsdosIIHardDisk);
        expect(disk!.format).to.equal(RawHardDiskFormat.F48);
        expect(disk!.getDescription()).to.equal("F48 hard disk, 4 cylinders, 2 heads");
        const trsdosII = (disk as TrsdosIIHardDisk).fileSystem!;
        expect(Array.from(trsdosII.readFile(trsdosII.files[1]))).to.eql(Array.from(LONG_BYTES));
        expect(decodeTrs80File(f48, {filename: "hard4-0"}).className).to.equal("TrsdosIIHardDisk");

        // Only 512-byte sectors.
        const smallSectors = f48.slice();
        smallSectors[8] = 0x02 | (1 << 2);
        expect(decodeF48HardDisk(smallSectors)).to.equal(undefined);
    });

    it("reads an EMU image, whatever order its sectors pass the head", () => {
        const emu = dumpToEmu(buildImage(), GEOMETRY, {physicalInterleave: 7});
        const disk = decodeEmuHardDisk(emu);
        expect(disk).to.be.instanceOf(TrsdosIIHardDisk);
        expect(disk!.format).to.equal(RawHardDiskFormat.EMU);
        expect(disk!.getDescription()).to.equal("EMU hard disk, 4 cylinders, 2 heads");
        expect(disk!.interleave).to.equal(1);
        const trsdosII = (disk as TrsdosIIHardDisk).fileSystem!;
        expect(Array.from(trsdosII.readFile(trsdosII.files[1]))).to.eql(Array.from(LONG_BYTES));
        for (const filename of ["512x8_trsdos_44.emu", "disk"]) {
            expect(decodeTrs80File(emu, {filename}).className, filename).to.equal("TrsdosIIHardDisk");
        }
    });

    it("leaves out an EMU sector whose data CRC is wrong", () => {
        const emu = dumpToEmu(buildImage(), GEOMETRY, {badDataCrc: {track: 3, index: 5}});
        const disk = decodeEmuHardDisk(emu)!;
        expect(disk.readSector(1, 1, 5)).to.equal(undefined);
        expect(disk.readSector(1, 1, 4)).not.to.equal(undefined);
        expect(disk.readSector(1, 1, 6)).not.to.equal(undefined);
    });

    it("rejects EMU images that aren't TRSDOS-II or Xenix hard disks", () => {
        const emu = dumpToEmu(buildImage(), GEOMETRY);
        // A capture of the flux transitions rather than an emulator file.
        const transitions = emu.slice();
        transitions[11] = 1;
        expect(decodeEmuHardDisk(transitions)).to.equal(undefined);

        // No file system.
        const blank = dumpToEmu(new Uint8Array(CYLINDERS*HEADS*SECTORS_PER_TRACK*SECTOR_SIZE), GEOMETRY);
        expect(decodeEmuHardDisk(blank)).to.equal(undefined);
        expect(decodeTrs80File(blank, {filename: "blank.emu"}).className).to.equal("RawBinaryFile");
    });

    it("rejects images that aren't TRSDOS-II hard disks", () => {
        // A floppy's device type.
        expect(decodeTrsdosIIHardDisk(buildImage(1, 0x10))).to.equal(undefined);

        const noHeads = buildImage();
        noHeads[9] = 0;
        expect(decodeTrsdosIIHardDisk(noHeads)).to.equal(undefined);

        const noRoot = buildImage();
        noRoot.fill(0, ROOT_TABLE*GRANULE_SIZE, (ROOT_TABLE + 2)*GRANULE_SIZE);
        expect(decodeTrsdosIIHardDisk(noRoot)).to.equal(undefined);

        const good = buildImage();
        expect(decodeTrsdosIIHardDisk(good.subarray(0, good.length - 1))).to.equal(undefined);
        expect(decodeTrsdosIIHardDisk(good.subarray(0, 2*SECTORS_PER_TRACK*SECTOR_SIZE))).to.equal(undefined);
    });
});
