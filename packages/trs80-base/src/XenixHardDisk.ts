/**
 * Tandy Xenix hard disk images (Model 16, 6000), raw dumps of the drive's sectors (see RawHardDisk.ts). See "Xenix
 * hard disks" in FLOPPY_FORMATS.md.
 *
 * Sector 0 starts with the physical volume header, ".pvh", which gives the drive's geometry. The bad track table
 * (".bad") and the boot loader follow, and the root file system starts on the third track (block 34 with 17 sectors
 * a track), in the layout of the Xenix floppies' (see XenixFs.ts). Nothing on the disk points at it; Xenix puts it
 * there.
 */

import {SectorPosition} from "./FloppyDisk.js";
import type {HardDiskGeometry} from "./HardDisk.js";
import {bytesToText} from "./DiskUtils.js";
import {RawHardDisk, RawHardDiskVolume} from "./RawHardDisk.js";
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
 * Read a big-endian 16-bit number.
 */
function readBe16(data: Uint8Array, offset: number): number {
    return (data[offset] << 8) | data[offset + 1];
}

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
     * @param binary the whole image.
     * @param geometry the geometry from the volume header.
     */
    constructor(binary: Uint8Array, geometry: HardDiskGeometry) {
        super(binary, geometry);
        this.fileSystemBlock = FILE_SYSTEM_TRACK*geometry.sectorsPerTrack;
        this.fileSystem = this.findInterleave(() =>
            decodeXenixFsAt(new XenixHardDiskLayout(this, new RawHardDiskVolume(this, 0))));
    }

    /**
     * The geometry.
     */
    public getDescription(): string {
        const geometry = this.getGeometry();
        return `Xenix hard disk, ${geometry.cylinderCount} cylinders, ${geometry.headCount} heads`;
    }
}

/**
 * Decode a Tandy Xenix hard disk image, or return undefined if it isn't one: it must start with the physical volume
 * header, whose geometry must be plausible, with 512-byte sectors, and the image must hold at least the tracks
 * before the root file system and no more than the geometry says. An image whose file system we can't find is still
 * decoded, without one.
 */
export function decodeXenixHardDisk(binary: Uint8Array): XenixHardDisk | undefined {
    if (binary.length < PVH_SIZE || bytesToText(binary.subarray(0, XENIX_PVH_MAGIC.length)) !== XENIX_PVH_MAGIC) {
        return undefined;
    }

    const cylinderCount = readBe16(binary, PVH_CYLINDERS_OFFSET);
    const headCount = readBe16(binary, PVH_HEADS_OFFSET);
    const sectorsPerTrack = readBe16(binary, PVH_SECTORS_PER_TRACK_OFFSET);
    const sectorSize = readBe16(binary, PVH_SECTOR_SIZE_OFFSET);
    if (cylinderCount < 1 || cylinderCount > MAX_CYLINDERS || headCount < 1 || headCount > MAX_HEADS ||
        sectorsPerTrack < 1 || sectorsPerTrack > MAX_SECTORS_PER_TRACK || sectorSize !== XENIX_BLOCK_SIZE) {

        return undefined;
    }

    const diskSize = cylinderCount*headCount*sectorsPerTrack*sectorSize;
    const minimumSize = FILE_SYSTEM_TRACK*sectorsPerTrack*sectorSize;
    if (binary.length % sectorSize !== 0 || binary.length < minimumSize || binary.length > diskSize) {
        return undefined;
    }

    return new XenixHardDisk(binary, {cylinderCount, headCount, sectorsPerTrack, sectorSize});
}
