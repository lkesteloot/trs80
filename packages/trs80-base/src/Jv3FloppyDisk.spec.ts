import {describe, expect, it} from "vitest";
import {Density, SectorPosition} from "./FloppyDisk.js";
import {decodeJv3FloppyDisk} from "./Jv3FloppyDisk.js";

/**
 * Build a JV3 image from directory entries (all 256-byte sectors), each sector filled with its fill byte.
 */
function makeJv3(entries: {cylinder: number, sector: number, flags: number, fill: number}[]): Uint8Array {
    const headerSize = 34*256;
    const binary = new Uint8Array(headerSize + entries.length*256);
    binary.fill(0xFF, 0, headerSize);
    entries.forEach((entry, i) => {
        binary[i*3] = entry.cylinder;
        binary[i*3 + 1] = entry.sector;
        binary[i*3 + 2] = entry.flags;
        binary.fill(entry.fill, headerSize + i*256, headerSize + (i + 1)*256);
    });
    return binary;
}

const SD = 0x00;
const DD = 0x80;
const BAD_CRC = 0x08;

/** A boot track and two sectors of cylinder 1. */
function baseEntries() {
    return [
        {cylinder: 0, sector: 0, flags: SD, fill: 0x10},
        {cylinder: 0, sector: 1, flags: SD, fill: 0x11},
        {cylinder: 1, sector: 1, flags: DD, fill: 0x21},
        {cylinder: 1, sector: 2, flags: DD, fill: 0x22},
    ];
}

describe("JV3 copy-protection tracks", () => {
    it("opens a track that has the same sector numbers in both densities", () => {
        const disk = decodeJv3FloppyDisk(makeJv3([...baseEntries(),
            {cylinder: 1, sector: 1, flags: SD, fill: 0x31},
            {cylinder: 1, sector: 2, flags: SD, fill: 0x32},
        ]), {requireBootTrack: true});
        expect(disk === undefined).toBe(false);
        const position = SectorPosition.make(1, 0, 2);
        // With no density, the first copy in the directory.
        expect(disk!.readSector(position)?.data[0]).toBe(0x22);
        // A controller set to one density gets the copy in that density.
        expect(disk!.readSector(position, Density.DOUBLE)?.data[0]).toBe(0x22);
        expect(disk!.readSector(position, Density.SINGLE)?.data[0]).toBe(0x32);
        // Writing one copy would leave the other.
        expect(disk!.sectorWriteProblem(position) !== undefined).toBe(true);
        expect(disk!.sectorCopiesDisagree(position)).toBe(true);
        // Sectors with one copy are unaffected.
        expect(disk!.sectorWriteProblem(SectorPosition.make(0, 0, 1)) === undefined).toBe(true);
        expect(disk!.readSector(SectorPosition.make(0, 0, 1), Density.DOUBLE)?.data[0]).toBe(0x11);
    });

    it("opens a track whose bad-CRC sector IDs are numbered 40 or more when the length is exact", () => {
        const disk = decodeJv3FloppyDisk(makeJv3([...baseEntries(),
            {cylinder: 2, sector: 247, flags: SD | BAD_CRC, fill: 0x47},
            {cylinder: 2, sector: 247, flags: SD | BAD_CRC, fill: 0x48},
        ]), {requireBootTrack: true});
        expect(disk === undefined).toBe(false);
        expect(disk!.readSector(SectorPosition.make(2, 0, 247))?.crcError).toBe(true);
    });

    it("opens a track whose sector IDs are numbered 40 or more with good CRCs when the length is exact", () => {
        // Copy-protected loader tracks can number their sectors up to 255 and read without errors.
        const disk = decodeJv3FloppyDisk(makeJv3([...baseEntries(),
            {cylinder: 2, sector: 48, flags: DD, fill: 0x48},
            {cylinder: 2, sector: 255, flags: DD, fill: 0x55},
        ]), {requireBootTrack: true});
        expect(disk === undefined).toBe(false);
        expect(disk!.readSector(SectorPosition.make(2, 0, 255))?.data[0]).toBe(0x55);
        expect(disk!.readSector(SectorPosition.make(2, 0, 255))?.crcError).toBe(false);
    });

    it("still refuses sector numbers of 40 or more when the file is longer than the directory says", () => {
        for (const flags of [SD, SD | BAD_CRC]) {
            const exact = makeJv3([...baseEntries(), {cylinder: 2, sector: 247, flags, fill: 0x47}]);
            const longer = new Uint8Array(exact.length + 1);
            longer.set(exact);
            expect(decodeJv3FloppyDisk(longer, {requireBootTrack: true}) === undefined).toBe(true);
        }
        // A file whose cylinders aren't plausible is refused whatever its length.
        const wild = makeJv3([...baseEntries(), {cylinder: 200, sector: 247, flags: SD, fill: 0x47}]);
        expect(decodeJv3FloppyDisk(wild, {requireBootTrack: true}) === undefined).toBe(true);
    });
});
