/**
 * Tandy Xenix hard disk images (Model 16, 6000), of the drive's sectors (see RawHardDisk.ts). See "Xenix hard disks"
 * in FLOPPY_FORMATS.md.
 *
 * Sector 0 starts with the physical volume header, ".pvh", which gives the drive's geometry. The bad track table
 * (".bad") and the boot loader follow, and the root file system starts on the third track (block 34 with 17 sectors
 * a track), in the layout of the Xenix floppies' (see XenixFs.ts). Nothing on the disk points at it; Xenix puts it
 * there.
 */

import {SectorPosition} from "./FloppyDisk.js";
import type {HardDiskGeometry} from "./HardDisk.js";
import {matchesAscii, readBe16} from "./DiskUtils.js";
import {makeRawDumpImage, RawHardDisk, type RawHardDiskImage, RawHardDiskVolume} from "./RawHardDisk.js";
import {XENIX_BLOCK_SIZE, type XenixLayout} from "./XenixDisk.js";
import {decodeXenixFsAt, XenixFs} from "./XenixFs.js";

// The first four bytes of the image.
export const XENIX_PVH_MAGIC = ".pvh";

// Where the physical volume header's fields are, all big-endian 16-bit numbers.
const PVH_CYLINDERS_OFFSET = 6;
const PVH_HEADS_OFFSET = 8;
const PVH_SECTORS_PER_TRACK_OFFSET = 10;
const PVH_SECTOR_SIZE_OFFSET = 12;
const PVH_SIZE = 16;

// Limits that any real drive is within, to reject data that happens to start with the magic.
const MAX_CYLINDERS = 4096;
const MAX_HEADS = 16;
const MAX_SECTORS_PER_TRACK = 64;

// The root file system starts this many tracks into the disk.
const FILE_SYSTEM_TRACK = 2;

/**
 * Where the root file system's blocks are: every sector from the third track on, track by track, each track's in
 * logical order.
 */
class XenixHardDiskLayout implements XenixLayout {
    public readonly volume: RawHardDiskVolume;
    public readonly blockCount: number;
    public readonly sideCount = undefined;
    // The disk's sector that is the file system's block 0, counting from the start of the disk.
    public readonly firstBlock: number;
    private readonly headCount: number;
    private readonly sectorsPerTrack: number;

    /**
     * @param disk the hard disk.
     * @param volume the disk as a volume.
     */
    constructor(disk: XenixHardDisk, volume: RawHardDiskVolume) {
        const {headCount, sectorsPerTrack} = disk.getGeometry();
        this.volume = volume;
        this.headCount = headCount;
        this.sectorsPerTrack = sectorsPerTrack;
        this.firstBlock = FILE_SYSTEM_TRACK*sectorsPerTrack;
        this.blockCount = Math.max(0, disk.getSectorCount() - this.firstBlock);
    }

    /**
     * The cylinder, head, and logical sector of a block.
     */
    public blockPosition(blockIndex: number): SectorPosition {
        const sector = this.firstBlock + blockIndex;
        const track = Math.floor(sector/this.sectorsPerTrack);
        return SectorPosition.make(Math.floor(track/this.headCount), track % this.headCount,
            sector % this.sectorsPerTrack);
    }
}

/**
 * A Tandy Xenix hard disk image, with its root file system if we can read it.
 */
export class XenixHardDisk extends RawHardDisk {
    public readonly className = "XenixHardDisk";
    // The root file system, or undefined if we can't find it.
    public readonly fileSystem: XenixFs | undefined;
    // The disk's sector where the root file system starts.
    public readonly fileSystemBlock: number;

    /**
     * Find the interleave and the root file system.
     *
     * @param binary the whole file.
     * @param image where the file keeps the sectors.
     * @param geometry the geometry from the volume header.
     */
    constructor(binary: Uint8Array, image: RawHardDiskImage, geometry: HardDiskGeometry) {
        super(binary, image, geometry);
        this.fileSystemBlock = FILE_SYSTEM_TRACK*geometry.sectorsPerTrack;
        this.fileSystem = this.findInterleave(() =>
            decodeXenixFsAt(new XenixHardDiskLayout(this, new RawHardDiskVolume(this, 0))));
    }
}

/**
 * Decode a dump of a Tandy Xenix hard disk, or return undefined if it isn't one (see
 * {@link decodeXenixHardDiskImage}). The file must be whole sectors.
 */
export function decodeXenixHardDisk(binary: Uint8Array): XenixHardDisk | undefined {
    // Check the magic first, since this runs on every file.
    if (!matchesAscii(binary, 0, XENIX_PVH_MAGIC)) {
        return undefined;
    }
    const image = makeRawDumpImage(binary);
    return image === undefined ? undefined : decodeXenixHardDiskImage(binary, image);
}

/**
 * Decode a Tandy Xenix hard disk image, or return undefined if it isn't one: its first sector must be the physical
 * volume header, whose geometry must be plausible, with 512-byte sectors (and the image's sectors per track, if it
 * records them), and the image must hold at least the tracks before the root file system. It can be longer than the
 * geometry says, as a DREM's can be; the rest is ignored. An image whose file system we can't find is still decoded,
 * without one.
 *
 * @param binary the whole file.
 * @param image where the file keeps the sectors.
 */
export function decodeXenixHardDiskImage(binary: Uint8Array, image: RawHardDiskImage): XenixHardDisk | undefined {
    const header = image.readFirstSector();
    if (header === undefined || header.length < PVH_SIZE || !matchesAscii(header, 0, XENIX_PVH_MAGIC)) {
        return undefined;
    }

    const cylinderCount = readBe16(header, PVH_CYLINDERS_OFFSET);
    const headCount = readBe16(header, PVH_HEADS_OFFSET);
    const sectorsPerTrack = readBe16(header, PVH_SECTORS_PER_TRACK_OFFSET);
    const sectorSize = readBe16(header, PVH_SECTOR_SIZE_OFFSET);
    if (cylinderCount < 1 || cylinderCount > MAX_CYLINDERS || headCount < 1 || headCount > MAX_HEADS ||
        sectorsPerTrack < 1 || sectorsPerTrack > MAX_SECTORS_PER_TRACK || sectorSize !== XENIX_BLOCK_SIZE ||
        (image.sectorsPerTrack !== undefined && image.sectorsPerTrack !== sectorsPerTrack)) {

        return undefined;
    }

    if (image.getSectorCount(sectorsPerTrack) < FILE_SYSTEM_TRACK*sectorsPerTrack) {
        return undefined;
    }

    return new XenixHardDisk(binary, image, {cylinderCount, headCount, sectorsPerTrack, sectorSize});
}
