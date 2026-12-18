/**
 * Hard disk images made by David Gesswein's MFM emulator (".emu"), which record a drive's MFM signal track by track.
 * We read the ones that hold Tandy's Xenix or TRSDOS-II (see RawHardDisk.ts), whose drives have a WD1010-style
 * controller. See "EMU hard disks" in FLOPPY_FORMATS.md, and George Phillips' xfile (https://48k.ca/xfile.html),
 * whose reader this follows.
 *
 * The header starts with a magic number, then little-endian 32-bit numbers: the header's length, each track's length
 * in bytes, the length of each track's own header, the cylinders, the heads, and the bit rate. Each track is a
 * 12-byte header (0x12345678, then the cylinder and the head) and the track's cells, as little-endian 32-bit words
 * whose bits are read from bit 31 down.
 *
 * A sector is an ID field (an A1 sync with a missing clock, a mark that holds the cylinder's high bits, the low byte
 * of the cylinder, a byte with the sector size and the head, the sector ID, and a CRC) and a data field (A1, F8, the
 * data, and a CRC). The CRCs are CRC-16-CCITT from 0xFFFF, over the A1 too.
 */

import {CRC_16_CCITT} from "./Crc16.js";
import {
    RAW_HARD_DISK_SECTOR_SIZE,
    RawHardDiskFormat,
    type RawHardDiskImage,
} from "./RawHardDisk.js";
import {decodeTrsdosIIHardDiskImage, TrsdosIIHardDisk} from "./TrsdosIIHardDisk.js";
import {decodeXenixHardDiskImage, XenixHardDisk} from "./XenixHardDisk.js";

// The first eight bytes of the file.
export const EMU_MAGIC = [0xEE, 0x4D, 0x46, 0x4D, 0x0D, 0x0A, 0x1A, 0x00];

// Where the header's fields are. The version is a byte each of minor, major, and file type.
const VERSION_MINOR_OFFSET = 9;
const VERSION_MAJOR_OFFSET = 10;
const FILE_TYPE_OFFSET = 11;
const HEADER_LENGTH_OFFSET = 12;
const TRACK_LENGTH_OFFSET = 16;
const TRACK_HEADER_LENGTH_OFFSET = 20;
const CYLINDERS_OFFSET = 24;
const HEADS_OFFSET = 28;
const MIN_HEADER_LENGTH = 40;

// The file type of an emulator image (rather than a capture of the drive's flux transitions), and the earliest
// version of it that we know.
const EMULATOR_FILE_TYPE = 2;
const MIN_VERSION = 0x0202;

// The marker that starts each track's header.
const TRACK_MARKER = 0x12345678;
const TRACK_HEADER_LENGTH = 12;

// Limits that any real drive is within, to reject other data quickly.
const MAX_CYLINDERS = 4096;
const MAX_HEADS = 16;
const MAX_TRACK_LENGTH = 1024*1024;

// The cells of an A1 byte with its missing clock, which starts each field.
const SYNC_CELLS = 0x4489;
const SYNC_BYTE = 0xA1;

// The data field's mark. The ID field's marks are below.
const DATA_MARK = 0xF8;

// The sizes that an ID field's size bits (6-5 of its third byte) give.
const SECTOR_SIZES = [256, 512, 1024, 128];

// The cells of an MFM byte, 16 of them, hold the data in the odd ones. For each 8 cells, the 4 data bits.
const DATA_BITS = new Uint8Array(256);
for (let cells = 0; cells < 256; cells++) {
    DATA_BITS[cells] = ((cells >> 3) & 0x08) | ((cells >> 2) & 0x04) | ((cells >> 1) & 0x02) | (cells & 0x01);
}

/**
 * The cylinder that an ID field's mark adds to its low byte, or undefined if the byte isn't an ID mark. The WD1010
 * uses FE, FF, FC, and FD for cylinders 0, 256, 512, and 768 up, and the WD2010 F6, F7, F4, and F5 for 1024 up.
 */
function idMarkCylinderBase(mark: number): number | undefined {
    switch (mark) {
        case 0xFE: return 0;
        case 0xFF: return 256;
        case 0xFC: return 512;
        case 0xFD: return 768;
        case 0xF6: return 1024;
        case 0xF7: return 1280;
        case 0xF4: return 1536;
        case 0xF5: return 1792;
        default: return undefined;
    }
}

/**
 * Read a little-endian 32-bit number.
 */
function readLe32(binary: Uint8Array, offset: number): number {
    return (binary[offset] | (binary[offset + 1] << 8) | (binary[offset + 2] << 16) | (binary[offset + 3] << 24)) >>> 0;
}


/**
 * The cells of one track, as a stream of bits.
 */
class CellStream {
    // The track's bytes, reordered so that the cells are each byte's bits from bit 7 down.
    private readonly bytes: Uint8Array;
    public readonly cellCount: number;

    /**
     * @param words the track's little-endian 32-bit words.
     */
    constructor(words: Uint8Array) {
        const length = words.length & ~3;
        this.bytes = new Uint8Array(length);
        for (let i = 0; i < length; i += 4) {
            this.bytes[i] = words[i + 3];
            this.bytes[i + 1] = words[i + 2];
            this.bytes[i + 2] = words[i + 1];
            this.bytes[i + 3] = words[i];
        }
        this.cellCount = length*8;
    }

    /**
     * The cell at a position, 0 or 1.
     */
    public cell(position: number): number {
        return (this.bytes[position >> 3] >> (7 - (position & 7))) & 1;
    }

    /**
     * The data byte of the 16 cells that start at a position. Past the end, the cells are 0.
     */
    public byteAt(position: number): number {
        const index = position >> 3;
        const window = ((this.bytes[index] ?? 0) << 16) | ((this.bytes[index + 1] ?? 0) << 8) |
            (this.bytes[index + 2] ?? 0);
        const cells = (window >> (8 - (position & 7))) & 0xFFFF;
        return (DATA_BITS[cells >> 8] << 4) | DATA_BITS[cells & 0xFF];
    }
}

/**
 * Find the sectors of a track: every 512-byte sector whose ID field is for this cylinder and head, and whose two CRCs
 * are good. A sector found twice keeps its first good copy.
 */
function decodeTrack(stream: CellStream, cylinder: number, head: number): Map<number, Uint8Array> {
    const sectors = new Map<number, Uint8Array>();
    // The ID of the last good ID field for this track, until a data field follows it.
    let pendingId: number | undefined;
    let shift = 0;
    let position = 0;
    while (position < stream.cellCount) {
        shift = ((shift << 1) | stream.cell(position)) & 0xFFFF;
        position++;
        if (shift !== SYNC_CELLS) {
            continue;
        }
        shift = 0;

        const mark = stream.byteAt(position);
        const cylinderBase = idMarkCylinderBase(mark);
        if (cylinderBase !== undefined) {
            let crc = CRC_16_CCITT.update(CRC_16_CCITT.update(0xFFFF, SYNC_BYTE), mark);
            const fields: number[] = [];
            for (let i = 0; i < 5; i++) {
                const byte = stream.byteAt(position + 16*(i + 1));
                fields.push(byte);
                crc = CRC_16_CCITT.update(crc, byte);
            }
            const [cylinderLow, sizeAndHead, id] = fields;
            const size = SECTOR_SIZES[(sizeAndHead >> 5) & 0x03];
            pendingId = crc === 0 && cylinderBase + cylinderLow === cylinder && (sizeAndHead & 0x07) === head &&
                size === RAW_HARD_DISK_SECTOR_SIZE ? id : undefined;
            position += 16*6;
        } else if (mark === DATA_MARK && pendingId !== undefined) {
            let crc = CRC_16_CCITT.update(CRC_16_CCITT.update(0xFFFF, SYNC_BYTE), mark);
            const data = new Uint8Array(RAW_HARD_DISK_SECTOR_SIZE);
            let dataPosition = position + 16;
            for (let i = 0; i < data.length + 2; i++) {
                const byte = stream.byteAt(dataPosition);
                if (i < data.length) {
                    data[i] = byte;
                }
                crc = CRC_16_CCITT.update(crc, byte);
                dataPosition += 16;
            }
            if (crc === 0 && !sectors.has(pendingId)) {
                sectors.set(pendingId, data);
            }
            pendingId = undefined;
            position = dataPosition;
        }
        // Otherwise it's another sync, or a mark we don't know, so keep looking from just after this one.
    }

    return sectors;
}

/**
 * Where the tracks are in an EMU file.
 */
interface EmuLayout {
    readonly headerLength: number;
    readonly trackLength: number;
    readonly trackHeaderLength: number;
    readonly cylinderCount: number;
    readonly headCount: number;
}

/**
 * The tracks of an EMU file, decoded the first time they're read.
 */
class EmuTracks {
    private readonly binary: Uint8Array;
    private readonly layout: EmuLayout;
    // The tracks that the file holds whole.
    public readonly trackCount: number;
    // Each decoded track's good sectors, by ID.
    private readonly tracks = new Map<number, Map<number, Uint8Array>>();

    /**
     * @param binary the whole file.
     * @param layout where the tracks are.
     */
    constructor(binary: Uint8Array, layout: EmuLayout) {
        this.binary = binary;
        this.layout = layout;
        this.trackCount = Math.min(layout.cylinderCount*layout.headCount,
            Math.floor((binary.length - layout.headerLength)/(layout.trackHeaderLength + layout.trackLength)));
    }

    /**
     * The good sectors of a track (counting through the heads of each cylinder), by ID. There are none if the file
     * doesn't hold the track.
     */
    public getTrack(track: number): Map<number, Uint8Array> {
        let emuTrack = this.tracks.get(track);
        if (emuTrack === undefined) {
            emuTrack = this.decodeTrack(track);
            this.tracks.set(track, emuTrack);
        }
        return emuTrack;
    }

    /**
     * Decode a track, which has no sectors if the file doesn't hold it or its header isn't for it.
     */
    private decodeTrack(track: number): Map<number, Uint8Array> {
        const {headerLength, trackLength, trackHeaderLength, headCount} = this.layout;
        const cylinder = Math.floor(track/headCount);
        const head = track % headCount;
        const begin = headerLength + track*(trackHeaderLength + trackLength);
        if (track >= this.trackCount || readLe32(this.binary, begin) !== TRACK_MARKER ||
            readLe32(this.binary, begin + 4) !== cylinder || readLe32(this.binary, begin + 8) !== head) {

            return new Map();
        }
        const cellsBegin = begin + trackHeaderLength;
        const stream = new CellStream(this.binary.subarray(cellsBegin, cellsBegin + trackLength));
        return decodeTrack(stream, cylinder, head);
    }
}

/**
 * The sectors of an EMU image. Each track is like the first: its sector count and its first ID.
 */
class EmuImage implements RawHardDiskImage {
    public readonly format = RawHardDiskFormat.EMU;
    public readonly sectorsPerTrack: number;
    private readonly tracks: EmuTracks;
    // The ID of each track's first sector.
    private readonly firstId: number;

    /**
     * @param tracks the file's tracks.
     * @param firstTrack the first track's sectors, by ID, of which there's at least one.
     */
    private constructor(tracks: EmuTracks, firstTrack: Map<number, Uint8Array>) {
        this.tracks = tracks;
        this.sectorsPerTrack = firstTrack.size;
        this.firstId = Math.min(...firstTrack.keys());
    }

    /**
     * Make the image from the file's tracks, or return undefined if the first track has no sectors.
     */
    public static make(tracks: EmuTracks): EmuImage | undefined {
        const firstTrack = tracks.getTrack(0);
        return firstTrack.size === 0 ? undefined : new EmuImage(tracks, firstTrack);
    }

    public getSectorCount(sectorsPerTrack: number): number {
        return this.tracks.trackCount*sectorsPerTrack;
    }

    public readFirstSector(): Uint8Array | undefined {
        return this.readSector(0, 0);
    }

    /**
     * Read the sector of the track whose ID is the index more than the first's.
     */
    public readSector(track: number, index: number): Uint8Array | undefined {
        return this.tracks.getTrack(track).get(this.firstId + index);
    }
}

/**
 * Whether the file starts with the EMU magic number.
 */
export function isEmuHardDisk(binary: Uint8Array): boolean {
    return EMU_MAGIC.every((byte, i) => binary[i] === byte);
}

/**
 * Decode an EMU hard disk image that holds Xenix or TRSDOS-II, or return undefined if it isn't one: it must be an
 * emulator file of version 2.2 or later, with a plausible header, and its first track must have 512-byte sectors.
 * The drive's geometry comes from the file system, as with a dump.
 */
export function decodeEmuHardDisk(binary: Uint8Array): XenixHardDisk | TrsdosIIHardDisk | undefined {
    if (binary.length < MIN_HEADER_LENGTH || !isEmuHardDisk(binary)) {
        return undefined;
    }

    const version = (binary[VERSION_MAJOR_OFFSET] << 8) | binary[VERSION_MINOR_OFFSET];
    const headerLength = readLe32(binary, HEADER_LENGTH_OFFSET);
    const trackLength = readLe32(binary, TRACK_LENGTH_OFFSET);
    const trackHeaderLength = readLe32(binary, TRACK_HEADER_LENGTH_OFFSET);
    const cylinderCount = readLe32(binary, CYLINDERS_OFFSET);
    const headCount = readLe32(binary, HEADS_OFFSET);
    if (binary[FILE_TYPE_OFFSET] !== EMULATOR_FILE_TYPE || version < MIN_VERSION ||
        headerLength < MIN_HEADER_LENGTH || headerLength > binary.length ||
        trackLength === 0 || trackLength > MAX_TRACK_LENGTH || trackLength % 4 !== 0 ||
        trackHeaderLength !== TRACK_HEADER_LENGTH ||
        cylinderCount < 1 || cylinderCount > MAX_CYLINDERS || headCount < 1 || headCount > MAX_HEADS) {

        return undefined;
    }

    const tracks = new EmuTracks(binary, {headerLength, trackLength, trackHeaderLength, cylinderCount, headCount});
    const image = EmuImage.make(tracks);
    if (image === undefined) {
        return undefined;
    }
    return decodeXenixHardDiskImage(binary, image) ?? decodeTrsdosIIHardDiskImage(binary, image);
}
