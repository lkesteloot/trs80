import {describe, expect, it} from "vitest";
import {makeSectors, makeSideCells, type TestSector} from "./CellStreamTestTracks.js";
import {Density, type FloppyDecodeOptions, SectorPosition} from "./FloppyDisk.js";
import {readConvertTracks} from "./FloppyConvertModel.js";
import {decodeHxcMfmFloppyDisk, HxcMfmFloppyDisk} from "./HxcMfmFloppyDisk.js";
import {decodeTrs80File} from "./Trs80FileDecoder.js";

// Require a boot track, as when guessing the format.
const STRICT: FloppyDecodeOptions = {requireBootTrack: true};

/**
 * A track to put in a test file.
 */
interface TestTrack {
    track: number;
    side: number;
    sectors: TestSector[];
    // Store FM at its own rate, two cells a bit, rather than in HFE's layout, four cells a bit.
    fmOwnRate?: boolean;
}

/**
 * The cells of a track, packed into bytes most significant bit first, as HxC MFM stores them.
 */
function makeTrackBytes(track: TestTrack): Uint8Array {
    let cells = makeSideCells({sectors: track.sectors}).cells;
    if (track.fmOwnRate === true) {
        // HFE's FM is clock, zero, data, zero for each bit. Drop the zeros.
        cells = cells.filter((_, i) => i % 2 === 0);
    }
    const bytes = new Uint8Array(Math.ceil(cells.length/8));
    cells.forEach((cell, i) => bytes[i >> 3] |= cell << (7 - (i & 7)));
    return bytes;
}

/**
 * Build an HxC MFM file: the header, the track list, then each track's bytes.
 */
function buildHxcMfm(trackCount: number, sideCount: number, tracks: TestTrack[]): Uint8Array {
    const trackBytes = tracks.map(makeTrackBytes);
    const trackListBegin = 19;
    let offset = trackListBegin + tracks.length*11;
    const binary = new Uint8Array(offset + trackBytes.reduce((total, bytes) => total + bytes.length, 0));
    const view = new DataView(binary.buffer);

    binary.set(Array.from("HXCMFM\0", c => c.charCodeAt(0)));
    view.setUint16(7, trackCount, true);
    view.setUint8(9, sideCount);
    view.setUint16(10, 360, true);
    view.setUint16(12, 250, true);
    view.setUint8(14, 4);
    view.setUint32(15, trackListBegin, true);

    tracks.forEach((track, i) => {
        const entry = trackListBegin + i*11;
        view.setUint16(entry, track.track, true);
        view.setUint8(entry + 2, track.side);
        view.setUint32(entry + 3, trackBytes[i].length, true);
        view.setUint32(entry + 7, offset, true);
        binary.set(trackBytes[i], offset);
        offset += trackBytes[i].length;
    });

    return binary;
}

/**
 * Decode a test file that must decode.
 */
function decode(binary: Uint8Array): HxcMfmFloppyDisk {
    const disk = decodeHxcMfmFloppyDisk(binary, STRICT);
    if (disk === undefined) {
        throw new Error("didn't decode");
    }
    return disk;
}

/**
 * Check that a sector reads back with its data, density, and ID, and good CRCs.
 */
function expectSector(disk: HxcMfmFloppyDisk, cylinder: number, side: number, sector: TestSector): void {
    const sectorData = disk.readSector(SectorPosition.make(cylinder, side, sector.sector));
    expect(sectorData).not.to.equal(undefined);
    expect(Array.from(sectorData?.data ?? [])).to.eql(Array.from(sector.data));
    expect(sectorData?.density).to.equal(sector.density);
    expect(sectorData?.crcError).to.equal(false);
    expect(sectorData?.sectorPosition.cylinderNumber).to.equal(sector.cylinder);
}

/**
 * A one-sided disk with FM at its own rate on track 0 and MFM on track 1.
 */
function makeMixedTracks(): TestTrack[] {
    return [
        {track: 0, side: 0, sectors: makeSectors(Density.SINGLE, 0, 0, 5), fmOwnRate: true},
        {track: 1, side: 0, sectors: makeSectors(Density.DOUBLE, 1, 0, 8)},
    ];
}

describe("HxcMfmFloppyDisk", () => {
    it("reads FM at its own rate and MFM", () => {
        const tracks = makeMixedTracks();
        const disk = decode(buildHxcMfm(2, 1, tracks));

        expect(disk.getDescription()).to.equal("Floppy disk (HxC MFM)");
        const geometry = disk.getGeometry();
        expect(geometry.cylinderCount).to.equal(2);
        expect(geometry.sideCount).to.equal(1);
        for (const track of tracks) {
            for (const sector of track.sectors) {
                expectSector(disk, track.track, track.side, sector);
            }
        }
        expect(disk.readSector(SectorPosition.make(1, 0, 8))).to.equal(undefined);
        expect(disk.isWriteProtected()).to.be.true;

        // Track 0's cells were doubled into HFE's layout, so a turn is as long as track 1's in MFM bytes.
        const turn0 = disk.getTurnLength(geometry.bootTrack!.trackPosition)!;
        const turn1 = disk.getTurnLength(disk.tracks[1].trackPosition)!;
        expect(Math.abs(turn0 - turn1)).to.be.lessThan(turn1/2);
    });

    it("reads FM in HFE's layout too", () => {
        const sectors = makeSectors(Density.SINGLE, 0, 0, 4);
        const disk = decode(buildHxcMfm(1, 1, [{track: 0, side: 0, sectors}]));
        for (const sector of sectors) {
            expectSector(disk, 0, 0, sector);
        }
    });

    it("reads both sides", () => {
        const tracks = [0, 1].map(side =>
            ({track: 0, side, sectors: makeSectors(Density.DOUBLE, 0, side, 3)}));
        const disk = decode(buildHxcMfm(1, 2, tracks));
        expect(disk.getGeometry().sideCount).to.equal(2);
        expectSector(disk, 0, 1, tracks[1].sectors[2]);
    });

    it("is recognized by its signature, whatever its name", () => {
        const binary = buildHxcMfm(2, 1, makeMixedTracks());
        for (const filename of ["HANS02.IMD", "DISK.MFM", "disk", ""]) {
            expect(decodeTrs80File(binary, {filename}).className, filename).to.equal("HxcMfmFloppyDisk");
        }
    });

    it("gives the converter its sectors", () => {
        const tracks = readConvertTracks(decode(buildHxcMfm(2, 1, makeMixedTracks())));
        expect(tracks.map(track => track.sectors.length)).to.eql([5, 8]);
        expect(tracks[0].sectors[0].density).to.equal(Density.SINGLE);
    });

    it("rejects files that aren't HxC MFM disks", () => {
        const good = buildHxcMfm(2, 1, makeMixedTracks());

        const badMagic = good.slice();
        badMagic[0] = "X".charCodeAt(0);
        expect(decodeHxcMfmFloppyDisk(badMagic, STRICT)).to.equal(undefined);

        expect(decodeHxcMfmFloppyDisk(good.subarray(0, 25), STRICT)).to.equal(undefined);

        const badSides = good.slice();
        badSides[9] = 3;
        expect(decodeHxcMfmFloppyDisk(badSides, STRICT)).to.equal(undefined);

        // No sectors anywhere.
        expect(decodeHxcMfmFloppyDisk(buildHxcMfm(1, 1, [{track: 0, side: 0, sectors: []}]), STRICT))
            .to.equal(undefined);

        // No boot track: only when the caller doesn't need one.
        const noBoot = buildHxcMfm(2, 1, [makeMixedTracks()[1]]);
        expect(decodeHxcMfmFloppyDisk(noBoot, STRICT)).to.equal(undefined);
        expect(decodeHxcMfmFloppyDisk(noBoot, {requireBootTrack: false})).not.to.equal(undefined);
    });
});
