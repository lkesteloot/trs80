/**
 * Test helpers that put a dump of a hard disk's sectors (each track's in ID order) in the other raw hard disk
 * formats: F48 and EMU (see F48HardDisk.ts and EmuHardDisk.ts).
 */

import {CellWriter} from "./CellStreamTestTracks.js";
import {CRC_16_CCITT} from "./Crc16.js";

const SECTOR_SIZE = 512;
const SYNC_BYTE = 0xA1;
const DATA_MARK = 0xF8;
const GAP_BYTE = 0x4E;

/**
 * The geometry of a test dump.
 */
export interface TestDumpGeometry {
    cylinderCount: number;
    headCount: number;
    sectorsPerTrack: number;
}

/**
 * Put a dump in an F48 image: the HDV header marked as F48's, with 512-byte sectors, then each track's sectors in
 * the slot of their ID (from 1) modulo the sectors per track.
 */
export function dumpToF48(dump: Uint8Array, geometry: TestDumpGeometry): Uint8Array {
    const {cylinderCount, headCount, sectorsPerTrack} = geometry;
    const image = new Uint8Array(256 + dump.length);
    image.set([0x56, 0xCB, 0x10, 0x00, 0x01, 0x04]);
    // F48, and 512-byte sectors.
    image[8] = 0x02 | (2 << 2);
    image[26] = headCount;
    image[27] = (cylinderCount >> 8) & 0x07;
    image[28] = cylinderCount & 0xFF;
    image[29] = sectorsPerTrack;

    const trackSize = sectorsPerTrack*SECTOR_SIZE;
    for (let track = 0; track < dump.length/trackSize; track++) {
        for (let index = 0; index < sectorsPerTrack; index++) {
            const slot = (index + 1) % sectorsPerTrack;
            const begin = track*trackSize + index*SECTOR_SIZE;
            image.set(dump.subarray(begin, begin + SECTOR_SIZE), 256 + track*trackSize + slot*SECTOR_SIZE);
        }
    }
    return image;
}

/**
 * How to make a test EMU image.
 */
export interface EmuTestOptions {
    // The drive's interleave: the sector with the (n*this)th ID is n slots after the first. Defaults to 1.
    physicalInterleave?: number;
    // Write a wrong data CRC on this sector: the track, and the index of its ID.
    badDataCrc?: {track: number, index: number};
}

/**
 * The ID field's mark, which holds the cylinder's high bits.
 */
function idMark(cylinder: number): number {
    return [0xFE, 0xFF, 0xFC, 0xFD][cylinder >> 8];
}

/**
 * Write bytes as MFM, adding them to a CRC.
 *
 * @return the new CRC.
 */
function writeBytes(writer: CellWriter, bytes: ArrayLike<number>, crc: number): number {
    for (let i = 0; i < bytes.length; i++) {
        writer.mfmByte(bytes[i]);
        crc = CRC_16_CCITT.update(crc, bytes[i]);
    }
    return crc;
}

/**
 * Write the same MFM byte many times.
 */
function writeFill(writer: CellWriter, byte: number, count: number): void {
    for (let i = 0; i < count; i++) {
        writer.mfmByte(byte);
    }
}

/**
 * Write the CRC that has been computed, big-endian, or a wrong one.
 */
function writeCrc(writer: CellWriter, crc: number, wrong: boolean): void {
    const value = wrong ? crc ^ 0x0101 : crc;
    writer.mfmByte(value >> 8);
    writer.mfmByte(value & 0xFF);
}

/**
 * Write a track's cells as a WD1010 formats it: for each sector, an ID field (A1, the mark, the cylinder's low byte,
 * the size and head, the ID from 1, and a CRC) and a data field (A1, F8, the data, and a CRC).
 */
function makeTrackCells(dump: Uint8Array, track: number, geometry: TestDumpGeometry,
                        options: EmuTestOptions): number[] {

    const {headCount, sectorsPerTrack} = geometry;
    const cylinder = Math.floor(track/headCount);
    const head = track % headCount;
    const interleave = options.physicalInterleave ?? 1;
    const order: number[] = [];
    for (let index = 0; index < sectorsPerTrack; index++) {
        order[(index*interleave) % sectorsPerTrack] = index;
    }

    const writer = new CellWriter();
    writeFill(writer, GAP_BYTE, 16);
    for (const index of order) {
        writeFill(writer, 0x00, 12);
        writer.mfmSync();
        const mark = idMark(cylinder);
        let crc = CRC_16_CCITT.update(0xFFFF, SYNC_BYTE);
        crc = writeBytes(writer, [mark, cylinder & 0xFF, (1 << 5) | head, index + 1], crc);
        writeCrc(writer, crc, false);

        writeFill(writer, GAP_BYTE, 15);
        writeFill(writer, 0x00, 12);
        writer.mfmSync();
        crc = CRC_16_CCITT.update(0xFFFF, SYNC_BYTE);
        const begin = (track*sectorsPerTrack + index)*SECTOR_SIZE;
        crc = writeBytes(writer, [DATA_MARK], crc);
        crc = writeBytes(writer, dump.subarray(begin, begin + SECTOR_SIZE), crc);
        const bad = options.badDataCrc !== undefined && options.badDataCrc.track === track &&
            options.badDataCrc.index === index;
        writeCrc(writer, crc, bad);
        writeFill(writer, GAP_BYTE, 16);
    }
    return writer.cells;
}

/**
 * Put a dump in an EMU image: the header, then each track's header and its MFM cells, as little-endian 32-bit words
 * whose bits are read from bit 31 down.
 */
export function dumpToEmu(dump: Uint8Array, geometry: TestDumpGeometry, options: EmuTestOptions = {}): Uint8Array {
    const {cylinderCount, headCount, sectorsPerTrack} = geometry;
    const trackCount = dump.length/(sectorsPerTrack*SECTOR_SIZE);
    const trackCells = Array.from({length: trackCount}, (_, track) => makeTrackCells(dump, track, geometry, options));
    // Every track has the same length, a whole number of words.
    const trackLength = Math.ceil(Math.max(...trackCells.map(cells => cells.length))/32)*4;

    const command = Array.from(`--heads ${headCount} --cylinders ${cylinderCount}\0`, c => c.charCodeAt(0));
    const headerLength = 40 + command.length;
    const image = new Uint8Array(headerLength + trackCount*(12 + trackLength));
    const view = new DataView(image.buffer);
    image.set([0xEE, 0x4D, 0x46, 0x4D, 0x0D, 0x0A, 0x1A, 0x00, 0x00, 0x02, 0x02, 0x02]);
    const header = [headerLength, trackLength, 12, cylinderCount, headCount, 10_000_000, command.length];
    header.forEach((value, i) => view.setUint32(12 + 4*i, value, true));
    image.set(command, 40);

    trackCells.forEach((cells, track) => {
        const begin = headerLength + track*(12 + trackLength);
        view.setUint32(begin, 0x12345678, true);
        view.setUint32(begin + 4, Math.floor(track/headCount), true);
        view.setUint32(begin + 8, track % headCount, true);
        // Pack the cells into words, from bit 31 down.
        for (let i = 0; i < cells.length; i++) {
            if (cells[i] !== 0) {
                const wordBegin = begin + 12 + Math.floor(i/32)*4;
                view.setUint32(wordBegin, (view.getUint32(wordBegin, true) | (1 << (31 - i % 32))) >>> 0, true);
            }
        }
    });
    return image;
}
