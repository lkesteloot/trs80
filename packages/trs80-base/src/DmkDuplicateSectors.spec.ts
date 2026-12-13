import {describe, expect, it} from "vitest";
import {makeBlankFloppy} from "./DmkBuilder.js";
import {CRC_16_CCITT} from "./Crc16.js";
import {decodeDmkFloppyDisk, DmkFloppyDisk} from "./DmkFloppyDisk.js";
import {Density, SectorData, SectorPosition} from "./FloppyDisk.js";
import {SectorOverlay} from "./SectorOverlay.js";
import {CRC_PRESET, MFM_SYNC, MFM_SYNC_COUNT} from "./TrackBytes.js";
import {TRSDOS_23_TRACK_LAYOUT} from "./TrackLayout.js";

const CYLINDER = 5;

/**
 * The sector number that a duplicate copy will carry, which is another sector's number on the track.
 */
const DUPLICATED_NUMBER = 0;

/**
 * Make a blank single-sided DMK as bytes.
 */
function blankBinary(): Uint8Array {
    const blank = makeBlankFloppy(TRSDOS_23_TRACK_LAYOUT, 10, 1);
    if (blank === undefined) {
        throw new Error("Can't make the blank disk");
    }
    return new Uint8Array(blank.binary);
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
 * Change the ID of the track's sector with this index (not number) to this sector number and size
 * code, and fix its ID CRC.
 */
function changeId(binary: Uint8Array, index: number, sectorNumber: number, sizeCode: number): void {
    const floppy = decode(binary);
    const track = floppy.tracks[CYLINDER];
    const sector = track.sectors[index];
    const stride = sector.getByteStride();
    const base = track.offset + sector.offset;
    binary[base + 3*stride] = sectorNumber;
    binary[base + 4*stride] = sizeCode;
    if (stride === 2) {
        binary[base + 3*stride + 1] = sectorNumber;
        binary[base + 4*stride + 1] = sizeCode;
    }

    let crc = CRC_PRESET;
    if (sector.density === Density.DOUBLE) {
        for (let i = 0; i < MFM_SYNC_COUNT; i++) {
            crc = CRC_16_CCITT.update(crc, MFM_SYNC);
        }
    }
    for (let i = 0; i < 5; i++) {
        crc = CRC_16_CCITT.update(crc, binary[base + i*stride]);
    }
    binary[base + 5*stride] = crc >> 8;
    binary[base + 6*stride] = crc & 0xFF;
    if (stride === 2) {
        binary[base + 5*stride + 1] = crc >> 8;
        binary[base + 6*stride + 1] = crc & 0xFF;
    }
}

/**
 * A disk whose track has a second sector numbered DUPLICATED_NUMBER, whose data are the same as the first's
 * or different, with both CRCs good.
 */
function withDuplicate(differ: boolean): DmkFloppyDisk {
    const binary = blankBinary();
    const floppy = decode(binary);
    const last = floppy.tracks[CYLINDER].sectors.length - 1;
    const lastNumber = floppy.tracks[CYLINDER].sectors[last].getSectorNumber();
    const size = floppy.tracks[CYLINDER].sectors[last].getSectorSize();
    const lastPosition = SectorPosition.make(CYLINDER, 0, lastNumber);
    const data = new Uint8Array(size).fill(differ ? 0x55 : 0xE5);
    floppy.writeSector(lastPosition, new SectorData(data, lastPosition, floppy.getGeometry().sectorMap.get(
        lastPosition.key())!.density));
    changeId(binary, last, DUPLICATED_NUMBER, binary[floppy.tracks[CYLINDER].offset +
        floppy.tracks[CYLINDER].sectors[last].offset + 4*floppy.tracks[CYLINDER].sectors[last].getByteStride()]);
    return decode(binary);
}

describe("DMK sectors that a track has twice", () => {
    const position = SectorPosition.make(CYLINDER, 0, DUPLICATED_NUMBER);

    it("has no duplicate on a blank disk", () => {
        const floppy = decode(blankBinary());
        expect(floppy.sectorCopiesDisagree(position)).to.equal(false);
        expect(floppy.sectorWriteProblem(position)).to.equal(undefined);
    });

    it("sees two good copies that differ, and refuses to write", () => {
        const floppy = withDuplicate(true);
        expect(floppy.sectorCopiesDisagree(position)).to.equal(true);
        expect(floppy.sectorWriteProblem(position)).to.contain("more than one sector");
        const overlay = new SectorOverlay(floppy);
        expect(overlay.sectorCopiesDisagree(position)).to.equal(true);
        const data = new Uint8Array(floppy.readSector(position)!.data.length);
        expect(() => overlay.writeSector(position, data)).to.throw("more than one sector");
    });

    it("sees two good copies that agree, and refuses to write", () => {
        const floppy = withDuplicate(false);
        // The first sector of a blank disk is formatted with the same fill.
        const copies = floppy.readSector(position)!.data;
        expect(copies.every(byte => byte === 0xE5)).to.equal(true);
        expect(floppy.sectorCopiesDisagree(position)).to.equal(false);
        expect(floppy.sectorWriteProblem(position)).to.contain("more than one sector");
    });

    it("ignores a re-read whose data runs off the end of the track", () => {
        const binary = blankBinary();
        const floppy = decode(binary);
        const last = floppy.tracks[CYLINDER].sectors.length - 1;
        // A 1024-byte data field can't fit after the last sector.
        changeId(binary, last, DUPLICATED_NUMBER, 3);
        const decoded = decode(binary);
        expect(decoded.sectorCopiesDisagree(position)).to.equal(false);
        expect(decoded.sectorWriteProblem(position)).to.equal(undefined);
    });
});
