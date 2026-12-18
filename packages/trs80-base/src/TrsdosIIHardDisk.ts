/**
 * TRSDOS-II hard disk images (Model II, 12, 16, and 6000), raw dumps of the drive's sectors (see RawHardDisk.ts).
 * See "TRSDOS-II hard disks" in FLOPPY_FORMATS.md.
 *
 * The first sector gives the drive's cylinders and heads, the second is the parameter block, and the boot loader
 * follows. Tracks have 17 sectors of 512 bytes, numbered from 1, and the file system is the floppies' (see
 * TrsdosII.ts) with 34 granules a track, counted through the heads of each cylinder.
 */

import type {HardDiskGeometry} from "./HardDisk.js";
import {RAW_HARD_DISK_SECTOR_SIZE, RawHardDisk, RawHardDiskVolume} from "./RawHardDisk.js";
import {decodeTrsdosIIHardDiskVolume, TRSDOS_II_HARD_DISK_SECTORS_PER_TRACK, TrsdosII} from "./TrsdosII.js";

// Where the geometry is in the first sector: big-endian 16-bit numbers.
const GEOMETRY_CYLINDERS_OFFSET = 6;
const GEOMETRY_HEADS_OFFSET = 8;

// Limits that any real drive is within, to reject other data quickly.
const MAX_CYLINDERS = 2048;
const MAX_HEADS = 16;

// The image must hold at least the boot tracks and the first track of files.
const MIN_TRACKS = 3;

/**
 * Read a big-endian 16-bit number.
 */
function readBe16(data: Uint8Array, offset: number): number {
    return (data[offset] << 8) | data[offset + 1];
}

/**
 * A TRSDOS-II hard disk image, with its file system.
 */
export class TrsdosIIHardDisk extends RawHardDisk {
    public readonly className = "TrsdosIIHardDisk";
    // The file system, or undefined if we can't find it, though then the image isn't decoded as one of these.
    public readonly fileSystem: TrsdosII | undefined;

    /**
     * Find the interleave and the file system.
     *
     * @param binary the whole image.
     * @param geometry the geometry from the first sector.
     */
    constructor(binary: Uint8Array, geometry: HardDiskGeometry) {
        super(binary, geometry);
        this.fileSystem = this.findInterleave(() =>
            decodeTrsdosIIHardDiskVolume(new RawHardDiskVolume(this, 1), geometry.headCount, geometry.cylinderCount));
    }

    /**
     * The geometry.
     */
    public getDescription(): string {
        const geometry = this.getGeometry();
        return `TRSDOS-II hard disk, ${geometry.cylinderCount} cylinders, ${geometry.headCount} heads`;
    }
}

/**
 * Decode a TRSDOS-II hard disk image, or return undefined if it isn't one: the first sector must give a plausible
 * geometry, the image must be whole sectors, and the file system must read, since there's no signature. The image
 * can be longer than the geometry says, as the DREM's are.
 */
export function decodeTrsdosIIHardDisk(binary: Uint8Array): TrsdosIIHardDisk | undefined {
    const sectorsPerTrack = TRSDOS_II_HARD_DISK_SECTORS_PER_TRACK;
    const sectorSize = RAW_HARD_DISK_SECTOR_SIZE;
    if (binary.length % sectorSize !== 0 || binary.length < MIN_TRACKS*sectorsPerTrack*sectorSize) {
        return undefined;
    }

    const cylinderCount = readBe16(binary, GEOMETRY_CYLINDERS_OFFSET);
    const headCount = readBe16(binary, GEOMETRY_HEADS_OFFSET);
    if (cylinderCount < 1 || cylinderCount > MAX_CYLINDERS || headCount < 1 || headCount > MAX_HEADS) {
        return undefined;
    }

    const disk = new TrsdosIIHardDisk(binary, {cylinderCount, headCount, sectorsPerTrack, sectorSize});
    return disk.fileSystem === undefined ? undefined : disk;
}
