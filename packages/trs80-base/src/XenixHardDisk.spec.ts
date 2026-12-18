import {describe, expect, it} from "vitest";
import {SectorPosition} from "./FloppyDisk.js";
import {decodeTrs80File} from "./Trs80FileDecoder.js";
import {decodeXenixHardDisk, XenixHardDisk} from "./XenixHardDisk.js";
import {BLOCK_SIZE, makeSimpleFs, putBe} from "./XenixTestDisk.js";
import {decodeF48HardDisk} from "./F48HardDisk.js";
import {decodeEmuHardDisk} from "./EmuHardDisk.js";
import {RawHardDiskFormat} from "./RawHardDisk.js";
import {dumpToEmu, dumpToF48} from "./RawHardDiskTestImages.js";

const CYLINDERS = 40;
const HEADS = 2;
const SECTORS_PER_TRACK = 17;
// The root file system starts on the third track.
const FILE_SYSTEM_BLOCK = 2*SECTORS_PER_TRACK;
const GEOMETRY = {cylinderCount: CYLINDERS, headCount: HEADS, sectorsPerTrack: SECTORS_PER_TRACK};

/**
 * Build a dump of a Xenix hard disk: the volume header in sector 0, and the file system from the third track, each
 * track's sectors in ID order, interleaved as some versions of Xenix do.
 *
 * @param fileSystem the file system's blocks, or none.
 * @param interleave logical sector n of a track is the one with the (n*interleave mod the sectors per track)th ID.
 * @param cylinders the cylinders that the header says the drive has.
 */
function buildImage(fileSystem: Uint8Array | undefined, interleave = 1, cylinders = CYLINDERS): Uint8Array {
    const logical = new Uint8Array(cylinders*HEADS*SECTORS_PER_TRACK*BLOCK_SIZE);
    logical.set(Array.from(".pvh", c => c.charCodeAt(0)));
    putBe(logical, 4, 0x0010, 2);
    putBe(logical, 6, cylinders, 2);
    putBe(logical, 8, HEADS, 2);
    putBe(logical, 10, SECTORS_PER_TRACK, 2);
    putBe(logical, 12, BLOCK_SIZE, 2);
    putBe(logical, 14, BLOCK_SIZE, 2);
    if (fileSystem !== undefined) {
        logical.set(fileSystem, FILE_SYSTEM_BLOCK*BLOCK_SIZE);
    }

    const image = new Uint8Array(logical.length);
    const trackSize = SECTORS_PER_TRACK*BLOCK_SIZE;
    for (let track = 0; track < logical.length/trackSize; track++) {
        for (let sector = 0; sector < SECTORS_PER_TRACK; sector++) {
            const slot = (sector*interleave) % SECTORS_PER_TRACK;
            const begin = track*trackSize + sector*BLOCK_SIZE;
            image.set(logical.subarray(begin, begin + BLOCK_SIZE), track*trackSize + slot*BLOCK_SIZE);
        }
    }
    return image;
}

/**
 * Decode an image that must decode.
 */
function decode(binary: Uint8Array): XenixHardDisk {
    const disk = decodeXenixHardDisk(binary);
    if (disk === undefined) {
        throw new Error("didn't decode");
    }
    return disk;
}

describe("XenixHardDisk", () => {
    it("reads the volume header and the root file system", () => {
        const {builder, cat} = makeSimpleFs();
        const disk = decode(buildImage(builder.build()));

        expect(disk.getDescription()).to.equal("Raw hard disk, 40 cylinders, 2 heads");
        expect(disk.getGeometry()).to.eql({cylinderCount: CYLINDERS, headCount: HEADS,
            sectorsPerTrack: SECTORS_PER_TRACK, sectorSize: BLOCK_SIZE});
        expect(disk.interleave).to.equal(1);
        expect(disk.fileSystemBlock).to.equal(FILE_SYSTEM_BLOCK);
        expect(disk.isWriteProtected()).to.be.true;
        expect(() => disk.writeSector(0, 0, 0, new Uint8Array(BLOCK_SIZE))).to.throw();

        const xenix = disk.fileSystem!;
        expect(xenix.sideCount).to.equal(undefined);
        expect(xenix.trailingArchive).to.equal(undefined);
        expect(xenix.files.map(file => file.path)).to.eql(["readme", "bin/cat"]);
        const catFile = xenix.files[1];
        expect(Array.from(xenix.readFile(catFile))).to.eql(Array.from(cat));

        // The file's blocks follow the file system's start: cylinder, head, then sector from 0.
        const firstBlock = FILE_SYSTEM_BLOCK + catFile.inode.addresses[0];
        const track = Math.floor(firstBlock/SECTORS_PER_TRACK);
        expect(xenix.getFileSectorPositions(catFile)[0].key()).to.equal(
            SectorPosition.make(Math.floor(track/HEADS), track % HEADS, firstBlock % SECTORS_PER_TRACK).key());
    });

    for (const interleave of [2, 5, 16]) {
        it(`finds a ${interleave}:1 interleave`, () => {
            const {builder, cat} = makeSimpleFs();
            const disk = decode(buildImage(builder.build(), interleave));
            expect(disk.interleave).to.equal(interleave);
            const xenix = disk.fileSystem!;
            expect(Array.from(xenix.readFile(xenix.files[1]))).to.eql(Array.from(cat));
            // Sector 0 holds the volume header whatever the interleave.
            expect(String.fromCharCode(...disk.readSector(0, 0, 0)!.subarray(0, 4))).to.equal(".pvh");
        });
    }

    it("decodes a disk without a file system it can find", () => {
        const disk = decode(buildImage(undefined));
        expect(disk.fileSystem).to.equal(undefined);
        expect(disk.interleave).to.equal(1);
    });

    it("is recognized by its volume header, whatever its name", () => {
        const binary = buildImage(makeSimpleFs().builder.build());
        for (const filename of ["X32070M.DSK", "disk.jv1", "hard"]) {
            expect(decodeTrs80File(binary, {filename}).className, filename).to.equal("XenixHardDisk");
        }
    });

    it("rejects images that aren't Xenix hard disks", () => {
        const good = buildImage(makeSimpleFs().builder.build());
        expect(decodeXenixHardDisk(good)).not.to.equal(undefined);

        const badMagic = good.slice();
        badMagic[1] = "q".charCodeAt(0);
        expect(decodeXenixHardDisk(badMagic)).to.equal(undefined);

        const smallSectors = good.slice();
        putBe(smallSectors, 12, 256, 2);
        expect(decodeXenixHardDisk(smallSectors)).to.equal(undefined);

        const noHeads = good.slice();
        putBe(noHeads, 8, 0, 2);
        expect(decodeXenixHardDisk(noHeads)).to.equal(undefined);

        // Not a whole number of sectors, or too short to reach the file system.
        expect(decodeXenixHardDisk(good.subarray(0, good.length - 1))).to.equal(undefined);
        expect(decodeXenixHardDisk(good.subarray(0, BLOCK_SIZE))).to.equal(undefined);
    });

    it("reads an image longer than the drive, ignoring the rest", () => {
        const {builder, cat} = makeSimpleFs();
        const good = buildImage(builder.build());
        const longer = new Uint8Array(good.length + 100*BLOCK_SIZE);
        longer.set(good);
        const disk = decode(longer);
        expect(disk.getSectorCount()).to.equal(CYLINDERS*HEADS*SECTORS_PER_TRACK);
        expect(disk.readSector(CYLINDERS, 0, 0)).to.equal(undefined);
        expect(Array.from(disk.fileSystem!.readFile(disk.fileSystem!.files[1]))).to.eql(Array.from(cat));
    });

    it("reads an F48 image, with Xenix's interleave", () => {
        const {builder, cat} = makeSimpleFs();
        const f48 = dumpToF48(buildImage(builder.build(), 2), GEOMETRY);
        const disk = decodeF48HardDisk(f48);
        expect(disk).to.be.instanceOf(XenixHardDisk);
        expect(disk!.format).to.equal(RawHardDiskFormat.F48);
        expect(disk!.getDescription()).to.equal("F48 hard disk, 40 cylinders, 2 heads");
        expect(disk!.interleave).to.equal(2);
        const xenix = (disk as XenixHardDisk).fileSystem!;
        expect(Array.from(xenix.readFile(xenix.files[1]))).to.eql(Array.from(cat));
        expect(decodeTrs80File(f48, {filename: "hard4-0"}).className).to.equal("XenixHardDisk");
    });

    it("reads an EMU image", () => {
        const {builder, cat} = makeSimpleFs();
        const emu = dumpToEmu(buildImage(builder.build()), GEOMETRY, {physicalInterleave: 4});
        const disk = decodeEmuHardDisk(emu);
        expect(disk).to.be.instanceOf(XenixHardDisk);
        expect(disk!.getDescription()).to.equal("EMU hard disk, 40 cylinders, 2 heads");
        const xenix = (disk as XenixHardDisk).fileSystem!;
        expect(Array.from(xenix.readFile(xenix.files[1]))).to.eql(Array.from(cat));
    });

    it("reads a truncated image up to its end", () => {
        const {builder, cat} = makeSimpleFs();
        // The file system's blocks are all in the first 1,300 sectors.
        const disk = decode(buildImage(builder.build()).subarray(0, 1300*BLOCK_SIZE));
        expect(disk.getSectorCount()).to.equal(1300);
        expect(disk.readSector(CYLINDERS - 1, 0, 0)).to.equal(undefined);
        expect(Array.from(disk.fileSystem!.readFile(disk.fileSystem!.files[1]))).to.eql(Array.from(cat));
    });
});
