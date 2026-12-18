import {CRC_16_CCITT} from "./Crc16.js";
import {Density} from "./FloppyDisk.js";
import {CRC_PRESET, DATA_ADDRESS_MARK, ID_ADDRESS_MARK} from "./TrackBytes.js";

// Test tracks for the readers of cell stream images (HFE and HxC MFM): sectors encoded as FM or MFM cells, one
// cell per element, as HFE lays them out. An FM bit is four cells (clock, zero, data, zero).

// Bytes that go in the gaps of each density.
const MFM_GAP_BYTE = 0x4E;
const FM_GAP_BYTE = 0xFF;

// The raw MFM sync byte, 0xA1 with a missing clock bit.
const MFM_SYNC_CELLS = 0x4489;

// The clock of an FM address mark.
const FM_MARK_CLOCK = 0xC7;

// The clock of an FM data byte, with every bit present.
const FM_DATA_CLOCK = 0xFF;

/**
 * A sector to put on a test disk.
 */
export interface TestSector {
    density: Density;
    // What the ID field says. The physical position is wherever the sector is put.
    cylinder: number;
    side: number;
    sector: number;
    sizeCode: number;
    data: Uint8Array;
    // Data address mark, defaults to the normal one.
    mark?: number;
    // Write the wrong data CRC.
    badDataCrc?: boolean;
}

/**
 * One side of one track on a test disk.
 */
export interface TestSide {
    sectors: TestSector[];
    // Rotate the cell stream so that it starts in the middle of the data of the sector with this index.
    rotateIntoSector?: number;
}

/**
 * Writes encoded bytes as cells, the way an HFE file stores them, one cell per element.
 */
export class CellWriter {
    public readonly cells: number[] = [];
    // The last data bit written, which determines whether the next MFM clock bit is present.
    private previousDataBit = 0;

    /**
     * Write a byte as MFM. A clock bit is present only between two zero data bits.
     */
    public mfmByte(byte: number): void {
        for (let bit = 7; bit >= 0; bit--) {
            const dataBit = (byte >> bit) & 1;
            const clockBit = this.previousDataBit === 0 && dataBit === 0 ? 1 : 0;
            this.cells.push(clockBit, dataBit);
            this.previousDataBit = dataBit;
        }
    }

    /**
     * Write an MFM sync byte, which is 0xA1 with a missing clock bit.
     */
    public mfmSync(): void {
        for (let bit = 15; bit >= 0; bit--) {
            this.cells.push((MFM_SYNC_CELLS >> bit) & 1);
        }
        this.previousDataBit = 1;
    }

    /**
     * Write a byte as FM, with the given clock bits. Each data bit is a clock cell, a zero, a data cell, and a zero.
     */
    public fmByte(byte: number, clock: number = FM_DATA_CLOCK): void {
        for (let bit = 7; bit >= 0; bit--) {
            this.cells.push((clock >> bit) & 1, 0, (byte >> bit) & 1, 0);
        }
    }

    /**
     * Write the same byte many times, in the given density.
     */
    public fill(density: Density, byte: number, count: number): void {
        for (let i = 0; i < count; i++) {
            if (density === Density.SINGLE) {
                this.fmByte(byte);
            } else {
                this.mfmByte(byte);
            }
        }
    }

    /**
     * Write a CRC (big-endian) of the given bytes, which must include everything the controller
     * includes, such as the sync bytes.
     */
    public crc(density: Density, crcBytes: number[], wrongCrc: boolean): void {
        let crc = CRC_PRESET;
        for (const byte of crcBytes) {
            crc = CRC_16_CCITT.update(crc, byte);
        }
        if (wrongCrc) {
            crc ^= 0x0101;
        }
        this.fill(density, crc >> 8, 1);
        this.fill(density, crc & 0xFF, 1);
    }

    /**
     * Write the bytes in the given density.
     */
    public bytes(density: Density, bytes: ArrayLike<number>): void {
        for (let i = 0; i < bytes.length; i++) {
            this.fill(density, bytes[i], 1);
        }
    }

    /**
     * Write an address mark in the given density, preceded by sync bytes for double density.
     */
    public mark(density: Density, mark: number): void {
        if (density === Density.SINGLE) {
            this.fmByte(mark, FM_MARK_CLOCK);
        } else {
            this.mfmSync();
            this.mfmSync();
            this.mfmSync();
            this.mfmByte(mark);
        }
    }
}

/**
 * Write a sector's ID field, gap, and data field in its density.
 *
 * @return the index of the cell where the sector's data begins.
 */
function writeSector(writer: CellWriter, sector: TestSector): number {
    const density = sector.density;
    const single = density === Density.SINGLE;
    const syncBytes = single ? [] : [0xA1, 0xA1, 0xA1];
    const mark = sector.mark ?? DATA_ADDRESS_MARK;

    // ID field.
    writer.fill(density, 0x00, single ? 6 : 12);
    writer.mark(density, ID_ADDRESS_MARK);
    const idBytes = [sector.cylinder, sector.side, sector.sector, sector.sizeCode];
    writer.bytes(density, idBytes);
    writer.crc(density, [... syncBytes, ID_ADDRESS_MARK, ... idBytes], false);

    // Gap 2.
    writer.fill(density, single ? FM_GAP_BYTE : MFM_GAP_BYTE, single ? 11 : 22);
    writer.fill(density, 0x00, single ? 6 : 12);

    // Data field.
    writer.mark(density, mark);
    const dataBegin = writer.cells.length;
    writer.bytes(density, sector.data);
    writer.crc(density, [... syncBytes, mark, ... sector.data], sector.badDataCrc === true);

    // Gap 3.
    writer.fill(density, single ? FM_GAP_BYTE : MFM_GAP_BYTE, single ? 16 : 24);

    return dataBegin;
}

/**
 * Make the cells of one side of one track, padded with zero cells to a multiple of 8, and the
 * index of the cell where each sector's data begins.
 */
export function makeSideCells(side: TestSide): { cells: number[], dataBegins: number[] } {
    const writer = new CellWriter();
    const firstDensity = side.sectors.length > 0 ? side.sectors[0].density : Density.DOUBLE;
    writer.fill(firstDensity, firstDensity === Density.SINGLE ? FM_GAP_BYTE : MFM_GAP_BYTE, 32);
    const dataBegins = side.sectors.map(sector => writeSector(writer, sector));
    while (writer.cells.length % 8 !== 0) {
        writer.cells.push(0);
    }

    return {cells: writer.cells, dataBegins};
}

/**
 * Make sector data that is different for every sector, so that mix-ups are noticed.
 */
export function makeData(size: number, seed: number): Uint8Array {
    const data = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
        data[i] = (seed*37 + i*11 + (i >> 3)) & 0xFF;
    }

    return data;
}

/**
 * Make a list of 256-byte sectors on a track, numbered from firstSector.
 */
export function makeSectors(density: Density, cylinder: number, side: number, count: number,
                     firstSector: number = 0): TestSector[] {

    const sectors: TestSector[] = [];
    for (let i = 0; i < count; i++) {
        const sector = firstSector + i;
        sectors.push({
            density, cylinder, side, sector, sizeCode: 1,
            data: makeData(256, cylinder*64 + side*32 + sector),
        });
    }

    return sectors;
}
