import {describe, expect, it} from "vitest";
import {findProtectionSigns, ProtectionSignKind, ProtectionVerdict} from "./CopyProtection.js";
import {CRC_16_CCITT} from "./Crc16.js";
import {makeBlankFloppy} from "./DmkBuilder.js";
import {decodeDmkFloppyDisk, DmkFloppyDisk} from "./DmkFloppyDisk.js";
import {SectorData, SectorPosition} from "./FloppyDisk.js";
import {CRC_PRESET} from "./TrackBytes.js";
import {TRSDOS_23_TRACK_LAYOUT} from "./TrackLayout.js";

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
 * A single-density disk whose sector at the given index of one track has a data CRC for the first "size" bytes, right
 * after them, and the given length byte in its ID.
 *
 * @param crcXor what to change the data CRC by, zero for a good one.
 */
function withShortSector(index: number, lengthByte: number, size: number, crcXor: number = 0): DmkFloppyDisk {
    const blank = makeBlankFloppy(TRSDOS_23_TRACK_LAYOUT, 10, 1);
    if (blank === undefined) {
        throw new Error("Can't make the blank disk");
    }
    const binary = new Uint8Array(blank.binary);
    const track = decode(binary).tracks[CYLINDER];
    const sector = track.sectors[index];
    const stride = sector.getByteStride();
    const start = track.offset + sector.offset;
    const set = (i: number, value: number) => binary.fill(value, start + i*stride, start + (i + 1)*stride);
    /** Compute the CRC of the bytes from begin to end, and write it after them. */
    const setCrc = (begin: number, end: number, xor: number) => {
        let crc = CRC_PRESET;
        for (let i = begin; i < end; i++) {
            crc = CRC_16_CCITT.update(crc, binary[start + i*stride]);
        }
        crc ^= xor;
        set(end, crc >> 8);
        set(end + 1, crc & 0xFF);
    };

    set(4, lengthByte);
    setCrc(0, 5, 0);
    if (sector.dataIndex === undefined) {
        throw new Error("The sector has no data");
    }
    // Write over the ordinary data CRC, if it's within the data.
    for (let i = 0; i < size; i++) {
        set(sector.dataIndex + i, (i*7) & 0xFF);
    }
    setCrc(sector.dataIndex - 1, sector.dataIndex + size, crcXor);
    return decode(binary);
}

/** The signs of non-IBM sectors on the disk. */
function nonIbmSigns(floppy: DmkFloppyDisk) {
    return findProtectionSigns(floppy, undefined).filter(sign => sign.kind === ProtectionSignKind.NON_IBM_SECTORS);
}

describe("a sector for the WD1771's non-IBM reads", () => {
    // One of 16 bytes, one of the ordinary length, and one that's longer than its ID says to a 179x.
    for (const [lengthByte, size] of [[0x01, 16], [0x10, 256], [0x11, 272]]) {
        it(`is found by its CRC, with length byte ${lengthByte}`, () => {
            const floppy = withShortSector(4, lengthByte, size);
            const sector = floppy.tracks[CYLINDER].sectors[4];
            expect(sector.getNonIbmSize()).to.equal(size);
            expect(sector.toPhysicalSectorInfo().nonIbmSize).to.equal(size);
            expect(sector.toPhysicalSectorInfo().crcError).to.equal(true);

            const [sign] = nonIbmSigns(floppy);
            expect(sign.verdict).to.equal(ProtectionVerdict.POSSIBLE);
            expect(sign.message).to.equal(`Cylinder ${CYLINDER} has 1 single-density sector that's good only at ${size} ` +
                "bytes, as the Model I's controller reads them in its non-IBM form.");
            expect(sign.sectors.map(position => position.sectorNumber)).to.eql([sector.getSectorNumber()]);
        });
    }

    it("isn't an ordinary sector, or one with a CRC error at both sizes", () => {
        const blank = makeBlankFloppy(TRSDOS_23_TRACK_LAYOUT, 10, 1);
        expect(nonIbmSigns(decode(new Uint8Array(blank?.binary ?? [])))).to.eql([]);
        expect(nonIbmSigns(withShortSector(9, 0x01, 16, 0x0001))).to.eql([]);
    });

    it("isn't one that would run off the track, or whose length byte is zero", () => {
        expect(withShortSector(9, 0xFF, 16).tracks[CYLINDER].sectors[9].getNonIbmSize()).to.equal(undefined);
        expect(withShortSector(9, 0x00, 16).tracks[CYLINDER].sectors[9].getNonIbmSize()).to.equal(undefined);
    });

    it("is an ordinary one again after it's written", () => {
        const floppy = withShortSector(9, 0x01, 16);
        const sector = floppy.tracks[CYLINDER].sectors[9];
        expect(sector.getNonIbmSize()).to.equal(16);
        const position = SectorPosition.make(CYLINDER, 0, sector.getSectorNumber());
        floppy.writeSector(position, new SectorData(new Uint8Array(256), position, sector.density));
        expect(sector.getNonIbmSize()).to.equal(undefined);
        expect(nonIbmSigns(floppy)).to.eql([]);
    });
});
