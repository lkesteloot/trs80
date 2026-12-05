import {describe, expect, it} from "vitest";
import {makeBlankFloppy, trimDmkFloppyDisk} from "./DmkBuilder.js";
import {decodeDmkFloppyDisk, DmkFloppyDisk, FILE_HEADER_SIZE, TRACK_HEADER_SIZE} from "./DmkFloppyDisk.js";
import {Density, SectorData, SectorPosition} from "./FloppyDisk.js";
import {findWritableSector, SectorOverlay} from "./SectorOverlay.js";
import {TRSDOS_23_TRACK_LAYOUT} from "./TrackLayout.js";

/**
 * The bytes of a blank DMK of this many cylinders whose header counts one fewer, as an imager that
 * read one cylinder past the last and didn't count it leaves the file.
 *
 * @param fileCylinders the cylinders in the file, including the uncounted one.
 * @param sideCount sides on the disk.
 */
function undercountedBinary(fileCylinders: number, sideCount: number): Uint8Array {
    const blank = makeBlankFloppy(TRSDOS_23_TRACK_LAYOUT, fileCylinders, sideCount);
    if (blank === undefined) {
        throw new Error("Can't make the blank disk");
    }
    const binary = new Uint8Array(blank.binary);
    binary[1] = fileCylinders - 1;
    return binary;
}

/**
 * Decode a DMK, failing the test if it doesn't.
 */
function decode(binary: Uint8Array): DmkFloppyDisk {
    const floppy = decodeDmkFloppyDisk(binary, {requireBootTrack: true});
    if (floppy === undefined) {
        throw new Error("Doesn't decode");
    }
    return floppy;
}

/**
 * Where a track starts in a DMK file.
 */
function trackOffset(floppy: DmkFloppyDisk, cylinder: number, side: number, sideCount: number): number {
    return FILE_HEADER_SIZE + (cylinder*sideCount + side)*floppy.trackLength;
}

describe("DMK tracks past the header's count", () => {
    it("loads a cylinder that's clearly real data", () => {
        const floppy = decode(undercountedBinary(36, 1));
        expect(floppy.trackCount).to.equal(35);
        expect(floppy.getGeometry().cylinderCount).to.equal(36);
        expect(floppy.readSector(SectorPosition.make(35, 0, 0))?.data.length).to.equal(256);
    });

    it("loads both sides of a two-sided disk", () => {
        const floppy = decode(undercountedBinary(36, 2));
        expect(floppy.readSector(SectorPosition.make(35, 0, 0))).not.to.equal(undefined);
        expect(floppy.readSector(SectorPosition.make(35, 1, 0))).not.to.equal(undefined);
    });

    it("loads only the sides that are in the file", () => {
        const full = undercountedBinary(36, 2);
        const blank = decode(full);
        const binary = full.subarray(0, trackOffset(blank, 35, 1, 2));
        const floppy = decode(binary);
        expect(floppy.readSector(SectorPosition.make(35, 0, 0))).not.to.equal(undefined);
        expect(floppy.tracks.length).to.equal(71);
    });

    it("leaves out a re-read of the last cylinder", () => {
        const binary = undercountedBinary(36, 1);
        const blank = decode(binary);
        const lastCounted = trackOffset(blank, 34, 0, 1);
        binary.copyWithin(trackOffset(blank, 35, 0, 1), lastCounted, lastCounted + blank.trackLength);
        const floppy = decode(binary);
        expect(floppy.getGeometry().cylinderCount).to.equal(35);
        expect(floppy.tracks.length).to.equal(35);
    });

    it("leaves out a cylinder with a bad data CRC", () => {
        const binary = undercountedBinary(36, 1);
        const blank = decode(binary);
        const sector = blank.tracks[35].sectors[0];
        // A byte in the middle of the first sector's data.
        const stride = sector.getByteStride();
        const dataIndex = sector.dataIndex ?? 0;
        binary[blank.tracks[35].offset + sector.offset + (dataIndex + 100)*stride] ^= 0xFF;
        const floppy = decode(binary);
        expect(floppy.getGeometry().cylinderCount).to.equal(35);
    });

    it("leaves out a partial track at the end of the file", () => {
        const binary = undercountedBinary(36, 1);
        const blank = decode(binary);
        const floppy = decode(binary.subarray(0, binary.length - 1));
        expect(floppy.getGeometry().cylinderCount).to.equal(35);
        expect(blank.getGeometry().cylinderCount).to.equal(36);
    });

    it("leaves out a track after a file that's missing counted ones", () => {
        // Header says 36 cylinders of two sides; the file has 71 tracks, so the last counted one is missing.
        const binary = undercountedBinary(36, 2);
        binary[1] = 36;
        const floppy = decode(binary.subarray(0, binary.length - decode(binary).trackLength));
        expect(floppy.tracks.length).to.equal(71);
        expect(floppy.tracks.every(track => track.countedByHeader)).to.equal(true);
    });

    it("doesn't load an empty track", () => {
        const binary = undercountedBinary(36, 1);
        const blank = decode(binary);
        binary.fill(0, blank.tracks[35].offset, blank.tracks[35].offset + TRACK_HEADER_SIZE);
        const floppy = decode(binary);
        expect(floppy.tracks.length).to.equal(35);
    });

    it("refuses to write the uncounted cylinder", () => {
        const floppy = decode(undercountedBinary(36, 1));
        const uncounted = SectorPosition.make(35, 0, 0);
        const counted = SectorPosition.make(34, 0, 0);

        expect(floppy.sectorWriteProblem(uncounted)).to.contain("past the 35");
        expect(floppy.sectorWriteProblem(counted)).to.equal(undefined);
        expect(typeof findWritableSector(floppy, uncounted, 256)).to.equal("string");
        expect(typeof findWritableSector(floppy, counted, 256)).to.equal("object");

        // Through an overlay, as the writers see it.
        const overlay = new SectorOverlay(floppy);
        expect(typeof findWritableSector(overlay, uncounted, 256)).to.equal("string");
        const data = new SectorData(new Uint8Array(256), uncounted, Density.SINGLE);
        expect(() => overlay.writeSector(uncounted, data.data)).to.throw("past the 35");
        expect(() => floppy.writeSector(uncounted, data)).to.throw();
    });

    it("counts the cylinder when a trim keeps it", () => {
        const floppy = decode(undercountedBinary(36, 1));
        const trimmed = trimDmkFloppyDisk(floppy, 36, 1);
        expect(trimmed?.trackCount).to.equal(36);
        expect(trimmed?.tracks.every(track => track.countedByHeader)).to.equal(true);
        expect(trimmed?.sectorWriteProblem(SectorPosition.make(35, 0, 0))).to.equal(undefined);

        // Trimming to the header's count drops it.
        expect(trimDmkFloppyDisk(floppy, 35, 1)?.getGeometry().cylinderCount).to.equal(35);
    });
});
