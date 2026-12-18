/**
 * TRSDOS-II hard disk images (Model II, 12, 16, and 6000), of the drive's sectors (see RawHardDisk.ts). See
 * "TRSDOS-II hard disks" in FLOPPY_FORMATS.md.
 *
 * The first sector gives the drive's cylinders and heads, the second is the parameter block, and the boot loader
 * follows. Tracks have 17 sectors of 512 bytes, numbered from 1, and the file system is the floppies' (see
 * TrsdosII.ts) with 34 granules a track, counted through the heads of each cylinder.
 */

import type {HardDiskGeometry} from "./HardDisk.js";
import {
    makeRawDumpImage,
    RAW_HARD_DISK_SECTOR_SIZE,
    RawHardDisk,
    type RawHardDiskImage,
    RawHardDiskVolume,
} from "./RawHardDisk.js";
import {decodeTrsdosIIHardDiskVolume, TRSDOS_II_HARD_DISK_SECTORS_PER_TRACK, TrsdosII} from "./TrsdosII.js";
import {readBe16} from "./DiskUtils.js";

// Where the geometry is in the first sector: big-endian 16-bit numbers.
const GEOMETRY_CYLINDERS_OFFSET = 6;
const GEOMETRY_HEADS_OFFSET = 8;

// Limits that any real drive is within, to reject other data quickly.
const MAX_CYLINDERS = 2048;
const MAX_HEADS = 16;

// The image must hold at least the boot tracks and the first track of files.
const MIN_TRACKS = 3;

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
     * @param binary the whole file.
     * @param image where the file keeps the sectors.
     * @param geometry the geometry from the first sector.
     */
    constructor(binary: Uint8Array, image: RawHardDiskImage, geometry: HardDiskGeometry) {
        super(binary, image, geometry);
        this.fileSystem = this.findInterleave(() =>
            decodeTrsdosIIHardDiskVolume(new RawHardDiskVolume(this, 1), geometry.headCount, geometry.cylinderCount));
    }
}

/**
 * Decode a dump of a TRSDOS-II hard disk, or return undefined if it isn't one (see
 * {@link decodeTrsdosIIHardDiskImage}). The file must be whole sectors.
 */
export function decodeTrsdosIIHardDisk(binary: Uint8Array): TrsdosIIHardDisk | undefined {
    const image = makeRawDumpImage(binary);
    return image === undefined ? undefined : decodeTrsdosIIHardDiskImage(binary, image);
}

/**
 * Decode a TRSDOS-II hard disk image, or return undefined if it isn't one: the first sector must give a plausible
 * geometry, the image must hold at least the boot tracks and a track of files (with 17 sectors per track, if it
 * records them), and the file system must read, since there's no signature. The image can be longer than the
 * geometry says, as the DREM's are.
 *
 * @param binary the whole file.
 * @param image where the file keeps the sectors.
 */
export function decodeTrsdosIIHardDiskImage(binary: Uint8Array, image: RawHardDiskImage): TrsdosIIHardDisk | undefined {
    const sectorsPerTrack = TRSDOS_II_HARD_DISK_SECTORS_PER_TRACK;
    const sectorSize = RAW_HARD_DISK_SECTOR_SIZE;
    if ((image.sectorsPerTrack !== undefined && image.sectorsPerTrack !== sectorsPerTrack) ||
        image.getSectorCount(sectorsPerTrack) < MIN_TRACKS*sectorsPerTrack) {

        return undefined;
    }

    const first = image.readFirstSector();
    if (first === undefined) {
        return undefined;
    }
    const cylinderCount = readBe16(first, GEOMETRY_CYLINDERS_OFFSET);
    const headCount = readBe16(first, GEOMETRY_HEADS_OFFSET);
    if (cylinderCount < 1 || cylinderCount > MAX_CYLINDERS || headCount < 1 || headCount > MAX_HEADS) {
        return undefined;
    }

    const disk = new TrsdosIIHardDisk(binary, image, {cylinderCount, headCount, sectorsPerTrack, sectorSize});
    return disk.fileSystem === undefined ? undefined : disk;
}
