import {describe, expect, it} from "vitest";
import {Density, type FloppyDecodeOptions, FloppyWrite, SectorPosition} from "./FloppyDisk.js";
import {decodeHfeFloppyDisk, type HfeFloppyDisk} from "./HfeFloppyDisk.js";
import {makeData, makeSectors, makeSideCells, type TestSector, type TestSide} from "./CellStreamTestTracks.js";
import {DATA_ADDRESS_MARK, DELETED_DATA_ADDRESS_MARK} from "./TrackBytes.js";

// Require a boot track, as when guessing the format.
const STRICT: FloppyDecodeOptions = {requireBootTrack: true};

const BLOCK_SIZE = 512;
const SIDE_BLOCK_SIZE = 256;

/**
 * Pack cells into bytes, least significant bit first.
 */
function packCells(cells: number[]): Uint8Array {
    const bytes = new Uint8Array(cells.length/8);
    for (let i = 0; i < cells.length; i++) {
        bytes[i >> 3] |= cells[i] << (i & 7);
    }

    return bytes;
}

/**
 * Build an HFE version 1 file. Each element of "tracks" is the list of sides on that track.
 * The header says there are "headerSideCount" sides, which can be more than the tracks have.
 */
function buildHfe(headerSideCount: number, tracks: TestSide[][], magic = "HXCPICFE"): Uint8Array {
    // Encode all the tracks, making all the sides of each track the same length.
    const trackStreams: Uint8Array[][] = tracks.map(sides => {
        const encoded = sides.map(makeSideCells);
        while (encoded.length < 2) {
            encoded.push({cells: [], dataBegins: []});
        }
        const length = Math.max(... encoded.map(e => e.cells.length));
        return encoded.map((e, sideIndex) => {
            const cells = e.cells.concat(new Array<number>(length - e.cells.length).fill(0));
            const rotateIntoSector = sides[sideIndex]?.rotateIntoSector;
            if (rotateIntoSector !== undefined) {
                // Start a little way into the sector's data, so that it straddles the end.
                const rotation = e.dataBegins[rotateIntoSector] + 400;
                return packCells(cells.slice(rotation).concat(cells.slice(0, rotation)));
            }
            return packCells(cells);
        });
    });

    // Lay out the file: header, track list, then the interleaved tracks.
    const trackListBlocks = Math.ceil(tracks.length*4/BLOCK_SIZE);
    let nextBlock = 1 + trackListBlocks;
    const trackBlocks = trackStreams.map(streams => Math.ceil(streams[0].length/SIDE_BLOCK_SIZE));
    const totalBlocks = nextBlock + trackBlocks.reduce((a, b) => a + b, 0);
    const binary = new Uint8Array(totalBlocks*BLOCK_SIZE);

    // Header.
    for (let i = 0; i < magic.length; i++) {
        binary[i] = magic.charCodeAt(i);
    }
    binary[8] = 0;
    binary[9] = tracks.length;
    binary[10] = headerSideCount;
    binary[11] = 0;
    binary[12] = 250 & 0xFF;
    binary[13] = 250 >> 8;
    binary[14] = 300 & 0xFF;
    binary[15] = 300 >> 8;
    binary[16] = 7;
    binary[17] = 1;
    binary[18] = 1;
    binary[19] = 0;
    binary[20] = 0xFF;
    binary[21] = 0xFF;
    binary.fill(0xFF, 22, 26);

    // Track list and tracks.
    for (let trackIndex = 0; trackIndex < tracks.length; trackIndex++) {
        const streams = trackStreams[trackIndex];
        const sideLength = streams[0].length;
        const entry = BLOCK_SIZE + trackIndex*4;
        binary[entry] = nextBlock & 0xFF;
        binary[entry + 1] = nextBlock >> 8;
        binary[entry + 2] = (sideLength*2) & 0xFF;
        binary[entry + 3] = (sideLength*2) >> 8;

        for (let side = 0; side < 2; side++) {
            for (let i = 0; i < sideLength; i++) {
                binary[nextBlock*BLOCK_SIZE + Math.floor(i/SIDE_BLOCK_SIZE)*BLOCK_SIZE + side*SIDE_BLOCK_SIZE +
                    i%SIDE_BLOCK_SIZE] = streams[side][i];
            }
        }

        nextBlock += trackBlocks[trackIndex];
    }

    return binary;
}

/**
 * Check that the sector reads back with the given data, density, and valid CRCs.
 */
function expectSector(disk: ReturnType<typeof decodeHfeFloppyDisk>, cylinder: number, side: number,
                      sector: TestSector): void {

    const sectorData = disk?.readSector(SectorPosition.make(cylinder, side, sector.sector));
    expect(sectorData).not.to.equal(undefined);
    expect(Array.from(sectorData?.data ?? [])).to.eql(Array.from(sector.data));
    expect(sectorData?.density).to.equal(sector.density);
    expect(sectorData?.crcError).to.equal(false);
    expect(sectorData?.crc?.valid()).to.equal(true);
    expect(sectorData?.sectorPosition.cylinderNumber).to.equal(sector.cylinder);
    expect(sectorData?.sectorPosition.side).to.equal(sector.side);
}

describe("HfeFloppyDisk", () => {
    it("reads an all-FM disk", () => {
        const tracks = [0, 1].map(cylinder => [0, 1].map(side =>
            ({sectors: makeSectors(Density.SINGLE, cylinder, side, 5)})));
        const disk = decodeHfeFloppyDisk(buildHfe(2, tracks), STRICT);

        expect(disk).not.to.equal(undefined);
        expect(disk?.getDescription()).to.equal("Floppy disk (HFE)");
        expect(disk?.getGeometry().cylinderCount).to.equal(2);
        expect(disk?.getGeometry().sideCount).to.equal(2);
        for (let cylinder = 0; cylinder < 2; cylinder++) {
            for (let side = 0; side < 2; side++) {
                for (const sector of tracks[cylinder][side].sectors) {
                    expectSector(disk, cylinder, side, sector);
                }
            }
        }
        expect(disk?.readSector(SectorPosition.make(0, 0, 5))).to.equal(undefined);
    });

    it("reads an all-MFM disk, with a deleted sector", () => {
        const tracks = [0, 1, 2].map(cylinder => [0, 1].map(side =>
            ({sectors: makeSectors(Density.DOUBLE, cylinder, side, 8, 1)})));
        tracks[1][1].sectors[2].mark = DELETED_DATA_ADDRESS_MARK;
        const disk = decodeHfeFloppyDisk(buildHfe(2, tracks), STRICT);

        expect(disk).not.to.equal(undefined);
        expect(disk?.getGeometry().cylinderCount).to.equal(3);
        expect(disk?.getGeometry().sideCount).to.equal(2);
        for (let cylinder = 0; cylinder < 3; cylinder++) {
            for (let side = 0; side < 2; side++) {
                for (const sector of tracks[cylinder][side].sectors) {
                    expectSector(disk, cylinder, side, sector);
                }
            }
        }
        expect(disk?.readSector(SectorPosition.make(1, 1, 3))?.deleted).to.equal(true);
        expect(disk?.readSector(SectorPosition.make(1, 1, 3))?.dataAddressMark).to.equal(DELETED_DATA_ADDRESS_MARK);
        expect(disk?.readSector(SectorPosition.make(1, 1, 4))?.deleted).to.equal(false);
    });

    it("reads a single-density sector followed by double-density ones on one track", () => {
        const sectors = [
            ... makeSectors(Density.SINGLE, 0, 0, 1, 0),
            ... makeSectors(Density.DOUBLE, 0, 0, 4, 1),
        ];
        const disk = decodeHfeFloppyDisk(buildHfe(1, [[{sectors}]]), STRICT);

        expect(disk).not.to.equal(undefined);
        for (const sector of sectors) {
            expectSector(disk, 0, 0, sector);
        }
        expect(disk?.readSector(SectorPosition.make(0, 0, 0))?.density).to.equal(Density.SINGLE);
        expect(disk?.readSector(SectorPosition.make(0, 0, 3))?.density).to.equal(Density.DOUBLE);
    });

    it("reads sectors of other sizes", () => {
        const sectors: TestSector[] = [0, 1, 2, 3].map(sizeCode => ({
            density: Density.DOUBLE, cylinder: 0, side: 0, sector: sizeCode + 1, sizeCode,
            data: makeData(128 << sizeCode, sizeCode),
        }));
        const disk = decodeHfeFloppyDisk(buildHfe(1, [[{sectors}]]), STRICT);

        expect(disk).not.to.equal(undefined);
        for (const sector of sectors) {
            expectSector(disk, 0, 0, sector);
        }
    });

    for (const density of [Density.SINGLE, Density.DOUBLE]) {
        it(`reads a sector whose data straddles the end of the track (density ${density})`, () => {
            const sectors = makeSectors(density, 0, 0, 5, 1);
            const disk = decodeHfeFloppyDisk(buildHfe(1, [[{sectors, rotateIntoSector: 2}]]), STRICT);

            expect(disk).not.to.equal(undefined);
            for (const sector of sectors) {
                expectSector(disk, 0, 0, sector);
            }
            expect(disk?.tracks[0].sectors.length).to.equal(5);
        });
    }

    it("doesn't find sectors inside the data of another sector", () => {
        // In MFM, the bytes FF F5 7E FF look like an FM ID mark, and 00 01 EA DE look like
        // an FM data mark. Followed by whatever else, that's a plausible FM sector.
        const sectors = makeSectors(Density.DOUBLE, 0, 0, 4, 1);
        sectors[1].data.set([0xFF, 0xF5, 0x7E, 0xFF], 19);
        sectors[1].data.set([0x00, 0x01, 0xEA, 0xDE], 39);
        const disk = decodeHfeFloppyDisk(buildHfe(1, [[{sectors}]]), STRICT);

        expect(disk).not.to.equal(undefined);
        expect(disk?.tracks[0].sectors.length).to.equal(4);
        for (const sector of sectors) {
            expectSector(disk, 0, 0, sector);
        }
    });

    it("returns sectors with bad CRCs, marked as errors", () => {
        const sectors = makeSectors(Density.DOUBLE, 0, 0, 3, 1);
        sectors[1].badDataCrc = true;
        const disk = decodeHfeFloppyDisk(buildHfe(1, [[{sectors}]]), STRICT);

        expect(disk).not.to.equal(undefined);
        expect(disk?.tracks[0].sectors.length).to.equal(3);
        const sectorData = disk?.readSector(SectorPosition.make(0, 0, 2));
        expect(sectorData?.crcError).to.equal(true);
        expect(sectorData?.crc?.idCrc.valid()).to.equal(true);
        expect(sectorData?.crc?.dataCrc.valid()).to.equal(false);
        expect(Array.from(sectorData?.data ?? [])).to.eql(Array.from(sectors[1].data));
        expect(disk?.readSector(SectorPosition.make(0, 0, 1))?.crcError).to.equal(false);
    });

    it("computes the side count from the sectors, not the header", () => {
        const tracks = [0, 1].map(cylinder => [
            {sectors: makeSectors(Density.DOUBLE, cylinder, 0, 4, 1)},
            {sectors: []},
        ]);
        const disk = decodeHfeFloppyDisk(buildHfe(2, tracks), STRICT);

        expect(disk).not.to.equal(undefined);
        expect(disk?.getGeometry().sideCount).to.equal(1);
        expect(disk?.getGeometry().cylinderCount).to.equal(2);
    });

    it("skips a track that runs off the end of the file", () => {
        const tracks = [0, 1].map(cylinder => [{sectors: makeSectors(Density.DOUBLE, cylinder, 0, 4, 1)}]);
        const binary = buildHfe(1, tracks);
        const disk = decodeHfeFloppyDisk(binary.subarray(0, binary.length - 1500), STRICT);

        expect(disk).not.to.equal(undefined);
        expect(disk?.getGeometry().cylinderCount).to.equal(1);
    });

    it("rejects version 3 files", () => {
        const sectors = makeSectors(Density.DOUBLE, 0, 0, 4, 1);
        expect(decodeHfeFloppyDisk(buildHfe(1, [[{sectors}]], "HXCHFEV3"), STRICT)).to.equal(undefined);
    });

    it("rejects other files", () => {
        expect(decodeHfeFloppyDisk(new Uint8Array(100), STRICT)).to.equal(undefined);
        expect(decodeHfeFloppyDisk(new Uint8Array(2048), STRICT)).to.equal(undefined);
    });


    describe("writing", () => {
        /**
         * Decode a file that we expect to be valid.
         */
        function mustDecode(binary: Uint8Array): HfeFloppyDisk {
            const disk = decodeHfeFloppyDisk(binary, STRICT);
            expect(disk).not.to.equal(undefined);
            return disk!;
        }

        /**
         * Apply writes in order to a copy of a file.
         */
        function applyWrites(original: Uint8Array, writes: FloppyWrite[]): Uint8Array {
            const file = Uint8Array.from(original);
            for (const write of writes) {
                file.set(write.data, write.offset);
            }
            return file;
        }

        /**
         * Check that every sector of the test tracks reads as described, except the overrides, a map from
         * "cylinder:side:sector" to the data it should have now.
         */
        function expectAllSectors(disk: HfeFloppyDisk, tracks: TestSide[][], overrides: Map<string,Uint8Array>): void {
            for (let cylinder = 0; cylinder < tracks.length; cylinder++) {
                for (let side = 0; side < tracks[cylinder].length; side++) {
                    for (const sector of tracks[cylinder][side].sectors) {
                        const override = overrides.get(`${cylinder}:${side}:${sector.sector}`);
                        expectSector(disk, cylinder, side, {... sector, data: override ?? sector.data});
                    }
                }
            }
        }

        for (const density of [Density.SINGLE, Density.DOUBLE]) {
            for (const rotated of [false, true]) {
                it(`writes a sector (density ${density}${rotated ? ", straddling the end of the track" : ""})`, () => {
                    const tracks = [0, 1].map(cylinder => [0, 1].map(side => ({
                        sectors: makeSectors(density, cylinder, side, 5, 1),
                        ... (rotated ? {rotateIntoSector: 2} : {}),
                    })));
                    const original = buildHfe(2, tracks);
                    const disk = mustDecode(Uint8Array.from(original));
                    const events: FloppyWrite[] = [];
                    disk.onWrite.subscribe(write => events.push(write));
                    const overrides = new Map<string,Uint8Array>();

                    // Write one sector on each track, with data that makes the CRC end in various bits.
                    for (let cylinder = 0; cylinder < 2; cylinder++) {
                        for (let side = 0; side < 2; side++) {
                            const sectorNumber = 2 + side;
                            const sectorData = disk.readSector(SectorPosition.make(cylinder, side, sectorNumber))!;
                            sectorData.data = makeData(256, 1000 + cylinder*2 + side);
                            disk.writeSector(SectorPosition.make(cylinder, side, sectorNumber), sectorData);
                            overrides.set(`${cylinder}:${side}:${sectorNumber}`, sectorData.data);
                        }
                    }
                    expect(events.length).to.be.greaterThan(0);
                    expect(disk.binary.length).to.equal(original.length);

                    // The object, the re-decoded file, and the replayed events all agree.
                    expectAllSectors(disk, tracks, overrides);
                    expectAllSectors(mustDecode(disk.binary), tracks, overrides);
                    expect(Array.from(applyWrites(original, events))).to.eql(Array.from(disk.binary));
                    expect(disk.binary).not.to.eql(original);
                });
            }
        }

        it("rewriting a sector with its own data leaves the file unchanged", () => {
            for (const density of [Density.SINGLE, Density.DOUBLE]) {
                const tracks = [[{sectors: makeSectors(density, 0, 0, 5, 1)}]];
                const original = buildHfe(1, tracks);
                const disk = mustDecode(Uint8Array.from(original));
                const events: FloppyWrite[] = [];
                disk.onWrite.subscribe(write => events.push(write));

                for (const sector of tracks[0][0].sectors) {
                    disk.writeSector(SectorPosition.make(0, 0, sector.sector),
                        disk.readSector(SectorPosition.make(0, 0, sector.sector))!);
                }
                expect(events.length).to.equal(0);
                expect(Array.from(disk.binary)).to.eql(Array.from(original));
            }
        });

        it("round-trips a deleted mark and goes back to a normal one", () => {
            for (const density of [Density.SINGLE, Density.DOUBLE]) {
                const tracks = [[{sectors: makeSectors(density, 0, 0, 5, 1)}]];
                const disk = mustDecode(buildHfe(1, tracks));

                const sectorData = disk.readSector(SectorPosition.make(0, 0, 3))!;
                sectorData.deleted = true;
                sectorData.dataAddressMark = undefined;
                disk.writeSector(SectorPosition.make(0, 0, 3), sectorData);
                for (const d of [disk, mustDecode(disk.binary)]) {
                    const read = d.readSector(SectorPosition.make(0, 0, 3))!;
                    expect(read.deleted).to.equal(true);
                    expect(read.dataAddressMark).to.equal(DELETED_DATA_ADDRESS_MARK);
                    expect(read.crcError).to.equal(false);
                    expect(Array.from(read.data)).to.eql(Array.from(tracks[0][0].sectors[2].data));
                }

                const again = disk.readSector(SectorPosition.make(0, 0, 3))!;
                again.deleted = false;
                again.dataAddressMark = undefined;
                disk.writeSector(SectorPosition.make(0, 0, 3), again);
                expect(mustDecode(disk.binary).readSector(SectorPosition.make(0, 0, 3))?.dataAddressMark)
                    .to.equal(DATA_ADDRESS_MARK);
                // The other sectors are still fine.
                expectAllSectors(mustDecode(disk.binary), tracks, new Map());
            }
        });

        it("fixes a bad data CRC by writing", () => {
            const sectors = makeSectors(Density.DOUBLE, 0, 0, 3, 1);
            sectors[1].badDataCrc = true;
            const disk = mustDecode(buildHfe(1, [[{sectors}]]));
            expect(disk.readSector(SectorPosition.make(0, 0, 2))?.crcError).to.equal(true);

            disk.writeSector(SectorPosition.make(0, 0, 2), disk.readSector(SectorPosition.make(0, 0, 2))!);
            expect(disk.readSector(SectorPosition.make(0, 0, 2))?.crcError).to.equal(false);
            expect(mustDecode(disk.binary).readSector(SectorPosition.make(0, 0, 2))?.crcError).to.equal(false);
        });

        it("honors the header's write-protect flag", () => {
            const tracks = [[{sectors: makeSectors(Density.DOUBLE, 0, 0, 3, 1)}]];
            const binary = buildHfe(1, tracks);
            binary[20] = 0x00;
            const disk = mustDecode(binary);
            expect(disk.isWriteProtected()).to.equal(true);

            const sectorData = disk.readSector(SectorPosition.make(0, 0, 1))!;
            sectorData.data = makeData(256, 5);
            expect(() => disk.writeSector(SectorPosition.make(0, 0, 1), sectorData)).to.throw();
            expect(Array.from(disk.binary)).to.eql(Array.from(binary));

            disk.clearImageWriteProtected();
            expect(disk.isWriteProtected()).to.equal(false);
            expect(disk.binary[20]).to.equal(0x00);
            disk.writeSector(SectorPosition.make(0, 0, 1), sectorData);
            expect(disk.binary[20]).to.equal(0x00);
            expect(Array.from(disk.readSector(SectorPosition.make(0, 0, 1))!.data)).to.eql(Array.from(sectorData.data));

            // Mounting write-protected still applies.
            disk.setMountedWriteProtected(true);
            expect(disk.isWriteProtected()).to.equal(true);
            expect(() => disk.writeSector(SectorPosition.make(0, 0, 1), sectorData)).to.throw();
        });

        it("refuses a wrong size or a missing sector", () => {
            const tracks = [[{sectors: makeSectors(Density.DOUBLE, 0, 0, 3, 1)}]];
            const original = buildHfe(1, tracks);
            const disk = mustDecode(Uint8Array.from(original));

            const wrongSize = disk.readSector(SectorPosition.make(0, 0, 1))!;
            wrongSize.data = new Uint8Array(128);
            expect(() => disk.writeSector(SectorPosition.make(0, 0, 1), wrongSize)).to.throw();
            const missing = disk.readSector(SectorPosition.make(0, 0, 1))!;
            expect(() => disk.writeSector(SectorPosition.make(0, 0, 9), missing)).to.throw();
            expect(Array.from(disk.binary)).to.eql(Array.from(original));
        });

        it("doesn't let a caller change a sector through the data it read", () => {
            const tracks = [[{sectors: makeSectors(Density.SINGLE, 0, 0, 3, 1)}]];
            const disk = mustDecode(buildHfe(1, tracks));
            disk.readSector(SectorPosition.make(0, 0, 1))!.data.fill(0);
            expectAllSectors(disk, tracks, new Map());
        });
    });
});
