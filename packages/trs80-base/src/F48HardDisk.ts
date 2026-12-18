/**
 * Hard disk images in the 8-inch FreHD's (F48's) variant of the HDV format, for the Model II family. We read the
 * ones that hold Tandy's Xenix or TRSDOS-II (see RawHardDisk.ts). See "F48 hard disks" in FLOPPY_FORMATS.md.
 *
 * The header is HDV's (see HdvHardDisk.ts), with bit 1 of byte 8 set. Bits 3-2 of that byte give the sector size,
 * and byte 29 is the sectors per track rather than per cylinder. The sectors follow the header track by track, each
 * in the slot of its ID modulo the sectors per track, so that sector 17 of a 17-sector track comes first.
 */

import {
    RAW_HARD_DISK_SECTOR_SIZE,
    RawHardDiskFormat,
    type RawHardDiskImage,
} from "./RawHardDisk.js";
import {HDV_F48_FLAG, HDV_FLAGS_OFFSET, HDV_HEADER_SIZE, hasHdvHeader} from "./HdvHardDisk.js";
import {decodeTrsdosIIHardDiskImage, TrsdosIIHardDisk} from "./TrsdosIIHardDisk.js";
import {decodeXenixHardDiskImage, XenixHardDisk} from "./XenixHardDisk.js";

// Where the geometry is in the HDV header.
const HEADS_OFFSET = 26;
const CYLINDERS_HIGH_OFFSET = 27;
const CYLINDERS_LOW_OFFSET = 28;
const SECTORS_PER_TRACK_OFFSET = 29;

// Where the sector size is in the flags byte.
const SECTOR_SIZE_SHIFT = 2;
const SECTOR_SIZE_MASK = 0x03;

// The sector size code for 512-byte sectors (128 << code).
const SECTOR_SIZE_CODE_512 = 2;

// The sector IDs of a track start here.
const FIRST_SECTOR_ID = 1;

/**
 * Whether the file starts with an HDV header that's marked as F48's.
 */
export function isF48HardDisk(binary: Uint8Array): boolean {
    return hasHdvHeader(binary) && (binary[HDV_FLAGS_OFFSET] & HDV_F48_FLAG) !== 0;
}

/**
 * The sectors of an F48 image.
 */
class F48Image implements RawHardDiskImage {
    public readonly format = RawHardDiskFormat.F48;
    public readonly sectorsPerTrack: number;
    private readonly binary: Uint8Array;

    /**
     * @param binary the whole file.
     * @param sectorsPerTrack the sectors per track, from the header.
     */
    constructor(binary: Uint8Array, sectorsPerTrack: number) {
        this.binary = binary;
        this.sectorsPerTrack = sectorsPerTrack;
    }

    public getSectorCount(): number {
        return Math.floor((this.binary.length - HDV_HEADER_SIZE)/RAW_HARD_DISK_SECTOR_SIZE);
    }

    public readFirstSector(): Uint8Array | undefined {
        return this.readSector(0, 0);
    }

    /**
     * Read the sector of the track whose ID is the index + 1.
     */
    public readSector(track: number, index: number): Uint8Array | undefined {
        const slot = (index + FIRST_SECTOR_ID) % this.sectorsPerTrack;
        const begin = HDV_HEADER_SIZE + (track*this.sectorsPerTrack + slot)*RAW_HARD_DISK_SECTOR_SIZE;
        const end = begin + RAW_HARD_DISK_SECTOR_SIZE;
        return end > this.binary.length ? undefined : this.binary.subarray(begin, end);
    }
}

/**
 * Decode an F48 hard disk image that holds Xenix or TRSDOS-II, or return undefined if it isn't one: it must have
 * F48's header, with 512-byte sectors, and one of those file systems. The drive's geometry comes from the file
 * system, as with a dump.
 */
export function decodeF48HardDisk(binary: Uint8Array): XenixHardDisk | TrsdosIIHardDisk | undefined {
    if (!isF48HardDisk(binary)) {
        return undefined;
    }

    const flags = binary[HDV_FLAGS_OFFSET];
    const sectorSizeCode = (flags >> SECTOR_SIZE_SHIFT) & SECTOR_SIZE_MASK;
    const sectorsPerTrack = binary[SECTORS_PER_TRACK_OFFSET];
    const headCount = binary[HEADS_OFFSET];
    const cylinderCount = ((binary[CYLINDERS_HIGH_OFFSET] & 0x07) << 8) | binary[CYLINDERS_LOW_OFFSET];
    if (sectorSizeCode !== SECTOR_SIZE_CODE_512 || sectorsPerTrack === 0 || headCount === 0 || cylinderCount === 0) {
        return undefined;
    }

    const image = new F48Image(binary, sectorsPerTrack);
    return decodeXenixHardDiskImage(binary, image) ?? decodeTrsdosIIHardDiskImage(binary, image);
}
