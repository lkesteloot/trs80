/**
 * Tandy Xenix hard disk images (Model 16, 6000): raw dumps of 512-byte sectors, most made with a DREM drive
 * emulator. See "Xenix hard disks" in FLOPPY_FORMATS.md.
 *
 * Sector 0 starts with the physical volume header, ".pvh", which gives the drive's geometry. The bad track table
 * (".bad") and the boot loader follow, and the root file system starts on the third track (block 34 with 17 sectors
 * a track), in the layout of the Xenix floppies' (see XenixFs.ts). Nothing on the disk points at it; Xenix puts it
 * there. The image holds each track's sectors in the order they pass the head, and some drives were formatted with
 * an interleave, so that logical sector n of a track is at slot n*k (mod the track's sectors). We find k by trying
 * each until the file system reads. These images are read-only.
 */

import {Density, SectorData, SectorInfo, SectorPosition, TrackGeometry} from "./FloppyDisk.js";
import type {DiskVolume, VolumeGeometry} from "./DiskVolume.js";
import {HardDisk, type HardDiskGeometry} from "./HardDisk.js";
import {bytesToText} from "./DiskUtils.js";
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
 * The greatest common divisor of two positive numbers.
 */
function gcd(a: number, b: number): number {
    while (b !== 0) {
        [a, b] = [b, a % b];
    }
    return a;
}

/**
 * The whole hard disk as a {@link DiskVolume}, for the file system: positions are cylinder, head (as the side),
 * and logical sector from 0.
 */
class XenixHardDiskVolume implements DiskVolume {
    private readonly disk: XenixHardDisk;
    private readonly geometry: VolumeGeometry;

    /**
     * @param disk the hard disk.
     */
    constructor(disk: XenixHardDisk) {
        this.disk = disk;
        const {cylinderCount, headCount, sectorsPerTrack} = disk.getGeometry();
        const bootSectorInfos: SectorInfo[] = [];
        for (let sector = 0; sector < sectorsPerTrack; sector++) {
            const position = SectorPosition.make(0, 0, sector);
            if (this.hasSectorData(position)) {
                bootSectorInfos.push(new SectorInfo(position, Density.DOUBLE, XENIX_BLOCK_SIZE));
            }
        }
        this.geometry = {
            cylinderCount,
            sideCount: headCount,
            modalDataSectorSpan: sectorsPerTrack,
            modalDataSectorSize: XENIX_BLOCK_SIZE,
            modalDataDensity: Density.DOUBLE,
            bootTrack: bootSectorInfos.length === 0 ? undefined : TrackGeometry.make(bootSectorInfos),
            cylinder0Differs: false,
        };
    }

    public getGeometry(): VolumeGeometry {
        return this.geometry;
    }

    /**
     * Read the sector at the position: cylinder, head, and logical sector from 0.
     */
    public readSector(sectorPosition: SectorPosition): SectorData | undefined {
        const data = this.disk.readSector(sectorPosition.cylinderNumber, sectorPosition.side,
            sectorPosition.sectorNumber);
        return data === undefined ? undefined : new SectorData(data, sectorPosition, Density.DOUBLE);
    }

    public hasSectorData(sectorPosition: SectorPosition): boolean {
        return this.disk.readSector(sectorPosition.cylinderNumber, sectorPosition.side,
            sectorPosition.sectorNumber) !== undefined;
    }

    /**
     * The first track (cylinder 0, head 0) as Latin-1 text: the volume header, the bad track table, and the
     * start of the boot loader.
     */
    public getBootTrackText(): string {
        return (this.geometry.bootTrack?.sectorPositions() ?? [])
            .map(position => bytesToText(this.readSector(position)?.data ?? new Uint8Array()))
            .join("");
    }
}

/**
 * Where the root file system's blocks are: every sector from the third track on, track by track, each track's in
 * logical order.
 */
class XenixHardDiskLayout implements XenixLayout {
    public readonly volume: XenixHardDiskVolume;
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
    constructor(disk: XenixHardDisk, volume: XenixHardDiskVolume) {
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
export class XenixHardDisk extends HardDisk {
    public readonly className = "XenixHardDisk";
    private readonly geometry: HardDiskGeometry;
    // Logical sector n of a track is at slot n*interleave, modulo the sectors per track. 1 means no interleave.
    private interleaveValue = 1;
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
        super(binary, undefined);
        this.geometry = geometry;
        this.fileSystemBlock = FILE_SYSTEM_TRACK*geometry.sectorsPerTrack;
        this.fileSystem = this.findFileSystem();
    }

    /**
     * How the drive was formatted: logical sector n of a track is at slot n times this, modulo the sectors per
     * track. 1 means no interleave.
     */
    public get interleave(): number {
        return this.interleaveValue;
    }

    /**
     * The geometry, and the root file system.
     */
    public getDescription(): string {
        return `Xenix hard disk, ${this.geometry.cylinderCount} cylinders, ${this.geometry.headCount} heads`;
    }

    public getGeometry(): HardDiskGeometry {
        return this.geometry;
    }

    /**
     * The number of whole sectors that the image holds.
     */
    public getSectorCount(): number {
        const {cylinderCount, headCount, sectorsPerTrack} = this.geometry;
        return Math.min(cylinderCount*headCount*sectorsPerTrack, Math.floor(this.binary.length/XENIX_BLOCK_SIZE));
    }

    /**
     * Read a sector, by its logical number within the track, from 0.
     */
    public readSector(cylinder: number, head: number, sector: number): Uint8Array | undefined {
        const {cylinderCount, headCount, sectorsPerTrack} = this.geometry;
        if (cylinder < 0 || cylinder >= cylinderCount || head < 0 || head >= headCount ||
            sector < 0 || sector >= sectorsPerTrack) {

            return undefined;
        }
        const track = cylinder*headCount + head;
        const slot = (sector*this.interleaveValue) % sectorsPerTrack;
        const begin = (track*sectorsPerTrack + slot)*XENIX_BLOCK_SIZE;
        const end = begin + XENIX_BLOCK_SIZE;
        return end > this.binary.length ? undefined : this.binary.subarray(begin, end);
    }

    /**
     * We don't write Xenix hard disks.
     */
    public isWriteProtected(): boolean {
        return true;
    }

    /**
     * We don't write Xenix hard disks.
     */
    public writeSector(cylinder: number, head: number, sector: number, data: Uint8Array): void {
        throw new Error("Xenix hard disks can't be written");
    }

    /**
     * Try each interleave, no interleave first, and keep the first that the root file system reads with. Without
     * one, there's no interleave.
     */
    private findFileSystem(): XenixFs | undefined {
        const sectorsPerTrack = this.geometry.sectorsPerTrack;
        for (let interleave = 1; interleave < Math.max(2, sectorsPerTrack); interleave++) {
            if (gcd(interleave, sectorsPerTrack) !== 1) {
                continue;
            }
            this.interleaveValue = interleave;
            const volume = new XenixHardDiskVolume(this);
            const fileSystem = decodeXenixFsAt(new XenixHardDiskLayout(this, volume));
            if (fileSystem !== undefined) {
                return fileSystem;
            }
        }
        this.interleaveValue = 1;
        return undefined;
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
