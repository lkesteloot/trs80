import {describe, expect, it} from "vitest";
import {makeBlankFloppy} from "./DmkBuilder.js";
import {decodeDmkFloppyDisk, DmkFloppyDisk} from "./DmkFloppyDisk.js";
import {SectorData, SectorPosition} from "./FloppyDisk.js";
import {TRSDOS_23_TRACK_LAYOUT} from "./TrackLayout.js";

/** The cylinder whose track the tests damage. */
const CYLINDER = 5;

/** Decode a DMK image that's known to be good. */
function decode(binary: Uint8Array): DmkFloppyDisk {
    const floppy = decodeDmkFloppyDisk(binary, {requireBootTrack: true});
    if (floppy === undefined) {
        throw new Error("Doesn't decode");
    }
    return floppy;
}

/**
 * A disk where a read slipped on one track: the first sector lost the last 200 bytes or so of its data, so that
 * the second sector's ID starts before the first one's 256th byte.
 */
function withSlip(): DmkFloppyDisk {
    const blank = makeBlankFloppy(TRSDOS_23_TRACK_LAYOUT, 10, 1);
    if (blank === undefined) {
        throw new Error("Can't make the blank disk");
    }
    const binary = new Uint8Array(blank.binary);
    const track = decode(binary).tracks[CYLINDER];
    const [first, second] = track.sectors;
    const stride = first.getByteStride();
    const lost = 200*stride;
    // Pull the second sector (its ID, gap, and data) back over the end of the first one's data.
    const begin = track.offset + second.offset;
    const length = (track.sectors[2].offset - second.offset);
    binary.copyWithin(begin - lost, begin, begin + length);
    binary.fill(0xFF, begin - lost + length, begin + length);
    // The second entry in the track's table of ID address marks. The high bit is the density.
    const pointer = track.offset + 2;
    const value = (binary[pointer] | (binary[pointer + 1] << 8)) - lost;
    binary[pointer] = value & 0xFF;
    binary[pointer + 1] = value >> 8;
    return decode(binary);
}

/**
 * A disk where the imager left a pointer from another track's table after one track's own pointers. It points
 * into the first sector's data, where there's no ID address mark.
 */
function withStalePointer(): DmkFloppyDisk {
    const blank = makeBlankFloppy(TRSDOS_23_TRACK_LAYOUT, 10, 1);
    if (blank === undefined) {
        throw new Error("Can't make the blank disk");
    }
    const binary = new Uint8Array(blank.binary);
    const track = decode(binary).tracks[CYLINDER];
    const first = track.sectors[0];
    if (first.dataIndex === undefined) {
        throw new Error("The first sector has no data");
    }
    // The 100th byte of the first sector's data, as a double-density pointer.
    const value = (first.offset + (first.dataIndex + 100)*first.getByteStride()) | 0x8000;
    const pointer = track.offset + track.sectors.length*2;
    binary[pointer] = value & 0xFF;
    binary[pointer + 1] = value >> 8;
    return decode(binary);
}

describe("a DMK sector whose data runs into the next sector", () => {
    it("reads, with a CRC error, but says why it can't be written, and the next one can be", () => {
        const floppy = withSlip();
        const [first, second] = floppy.tracks[CYLINDER].sectors;
        const firstPosition = SectorPosition.make(CYLINDER, 0, first.getSectorNumber());
        const secondPosition = SectorPosition.make(CYLINDER, 0, second.getSectorNumber());

        expect(floppy.readSector(firstPosition)?.crcError).to.equal(true);
        expect(floppy.readSector(secondPosition)?.crcError).to.equal(false);
        expect(floppy.sectorWriteProblem(firstPosition)).to.equal(
            `its data runs into sector ${second.getSectorNumber()}, so writing it would destroy that sector`);
        expect(floppy.sectorWriteProblem(secondPosition)).to.equal(undefined);
    });

    it("isn't written, and the next sector survives", () => {
        const floppy = withSlip();
        const [first, second] = floppy.tracks[CYLINDER].sectors;
        const position = SectorPosition.make(CYLINDER, 0, first.getSectorNumber());
        const data = new SectorData(new Uint8Array(first.getSectorSize()), position, first.density);

        expect(() => floppy.writeSector(position, data)).to.throw(/its data runs into sector/);
        const secondPosition = SectorPosition.make(CYLINDER, 0, second.getSectorNumber());
        expect(decode(floppy.binary).readSector(secondPosition)?.crcError).to.equal(false);
    });

    it("isn't a sector with a stale pointer into its data, which is written like any other", () => {
        const blank = decode(makeBlankFloppy(TRSDOS_23_TRACK_LAYOUT, 10, 1)!.binary);
        const floppy = withStalePointer();
        const sectors = floppy.tracks[CYLINDER].sectors;
        const first = sectors[0];
        const position = SectorPosition.make(CYLINDER, 0, first.getSectorNumber());

        // The pointer is still in the track's list, as before.
        expect(sectors.length).to.equal(blank.tracks[CYLINDER].sectors.length + 1);
        expect(sectors[sectors.length - 1].isAtIdAddressMark()).to.equal(false);
        expect(first.isAtIdAddressMark()).to.equal(true);
        expect(floppy.sectorWriteProblem(position)).to.equal(undefined);

        const bytes = new Uint8Array(first.getSectorSize()).fill(0x5A);
        floppy.writeSector(position, new SectorData(bytes, position, first.density));
        const readBack = decode(floppy.binary).readSector(position);
        expect(readBack?.crcError).to.equal(false);
        expect(Array.from(readBack!.data)).to.deep.equal(Array.from(bytes));
    });

    it("isn't any sector of an ordinary disk", () => {
        const blank = decode(makeBlankFloppy(TRSDOS_23_TRACK_LAYOUT, 10, 1)!.binary);
        for (const sector of blank.tracks[CYLINDER].sectors) {
            expect(blank.sectorWriteProblem(SectorPosition.make(CYLINDER, 0, sector.getSectorNumber())))
                .to.equal(undefined);
        }
    });
});
