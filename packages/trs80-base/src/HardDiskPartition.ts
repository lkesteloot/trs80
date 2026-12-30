import {Density, SectorData, SectorInfo, SectorPosition, TrackGeometry} from "./FloppyDisk.js";
import type {VolumeGeometry, WritableDiskVolume} from "./DiskVolume.js";
import {HARD_DISK_SECTOR_SIZE, HARD_DISK_SECTORS_PER_TRACK, type HardDisk} from "./HardDisk.js";
import {bytesToText} from "./DiskUtils.js";

/**
 * A block of whole cylinders and whole heads of a hard disk, which holds a file system of its own.
 * To the file system, the partition is a disk with one side, whose tracks are as long as all the
 * partition's heads together: logical sector s of logical cylinder c is physical sector s % 32
 * of head (head offset + floor(s / 32)) of cylinder (cylinder offset + c). See "Hard disk images"
 * in FLOPPY_FORMATS.md.
 */
export class HardDiskPartition implements WritableDiskVolume {
    public readonly disk: HardDisk;
    /**
     * The first physical cylinder of the partition.
     */
    public readonly cylinderOffset: number;
    /**
     * The first physical head of the partition.
     */
    public readonly headOffset: number;
    /**
     * The number of cylinders in the partition.
     */
    public readonly cylinderCount: number;
    /**
     * The number of heads in the partition.
     */
    public readonly headCount: number;
    /**
     * Whether something on the disk settles the number of heads. If not, headCount is only the most that the
     * partition could have, some of its heads may be another partition's, and it mustn't be written, formatted, or
     * erased. MultiDOS's partitions always have the rest of the disk's heads, so theirs is certain.
     */
    public readonly headCountCertain: boolean;

    private readonly geometry: VolumeGeometry;
    // Cache for getBootTrackText().
    private bootTrackText: string | undefined = undefined;

    /**
     * @param disk the disk that the partition is on.
     * @param cylinderOffset the first physical cylinder.
     * @param headOffset the first physical head.
     * @param cylinderCount the number of cylinders.
     * @param headCount the number of heads.
     * @param headCountCertain whether something on the disk settles the number of heads.
     */
    constructor(disk: HardDisk, cylinderOffset: number, headOffset: number, cylinderCount: number, headCount: number,
                headCountCertain = true) {

        this.disk = disk;
        this.cylinderOffset = cylinderOffset;
        this.headOffset = headOffset;
        this.cylinderCount = cylinderCount;
        this.headCount = headCount;
        this.headCountCertain = headCountCertain;

        // The boot track is the partition's first cylinder, but only as much of it as the image holds.
        const sectorsPerTrack = this.getSectorsPerTrack();
        const bootSectorInfos: SectorInfo[] = [];
        for (let sectorNumber = 0; sectorNumber < sectorsPerTrack; sectorNumber++) {
            const sectorPosition = SectorPosition.make(0, 0, sectorNumber);
            if (this.hasSectorData(sectorPosition)) {
                bootSectorInfos.push(new SectorInfo(sectorPosition, Density.DOUBLE, HARD_DISK_SECTOR_SIZE));
            }
        }
        const bootTrack = bootSectorInfos.length === 0 ? undefined : TrackGeometry.make(bootSectorInfos);

        this.geometry = {
            cylinderCount,
            sideCount: 1,
            modalDataSectorSpan: sectorsPerTrack,
            modalDataSectorSize: HARD_DISK_SECTOR_SIZE,
            modalDataDensity: Density.DOUBLE,
            bootTrack,
            cylinder0Differs: false,
        };
    }

    /**
     * The number of sectors in a logical track: all the partition's heads together.
     */
    private getSectorsPerTrack(): number {
        return this.headCount*HARD_DISK_SECTORS_PER_TRACK;
    }

    /**
     * The geometry of the partition as a file system sees it: one side of long tracks.
     */
    public getGeometry(): VolumeGeometry {
        return this.geometry;
    }

    /**
     * Read a sector of the partition. The position's side must be 0 and its sector number is
     * counted across all the partition's heads. Returns undefined if the position is outside
     * the partition or if the disk image doesn't hold the sector.
     */
    public readSector(sectorPosition: SectorPosition): SectorData | undefined {
        const data = this.readPhysicalSector(sectorPosition);
        if (data === undefined) {
            return undefined;
        }

        return new SectorData(data, sectorPosition, Density.DOUBLE);
    }

    /**
     * Whether readSector() would return the sector.
     */
    public hasSectorData(sectorPosition: SectorPosition): boolean {
        return this.readPhysicalSector(sectorPosition) !== undefined;
    }

    /**
     * Find the sector's bytes on the underlying disk, or undefined if there are none.
     */
    private readPhysicalSector(sectorPosition: SectorPosition): Uint8Array | undefined {
        const physical = this.toPhysical(sectorPosition);
        if (physical === undefined) {
            return undefined;
        }

        return this.disk.readSector(physical.cylinder, physical.head, physical.sector);
    }

    /**
     * Map a logical position in the partition to the cylinder, head and sector on the disk, or
     * undefined if the position is outside the partition. This is the one place that does the
     * mapping, for reading and writing, and for showing where a sector is.
     */
    public toPhysical(sectorPosition: SectorPosition): {cylinder: number, head: number, sector: number} | undefined {
        const logicalCylinder = sectorPosition.cylinderNumber;
        const sectorNumber = sectorPosition.sectorNumber;
        if (sectorPosition.side !== 0 ||
            logicalCylinder < 0 || logicalCylinder >= this.cylinderCount ||
            sectorNumber < 0 || sectorNumber >= this.getSectorsPerTrack()) {

            return undefined;
        }

        return {
            cylinder: this.cylinderOffset + logicalCylinder,
            head: this.headOffset + Math.floor(sectorNumber / HARD_DISK_SECTORS_PER_TRACK),
            sector: sectorNumber % HARD_DISK_SECTORS_PER_TRACK,
        };
    }

    /**
     * Whether the disk is write-protected.
     */
    public isWriteProtected(): boolean {
        return this.disk.isWriteProtected();
    }

    /**
     * Write a sector of the partition, which goes to the same place on the disk that readSector()
     * reads it from. Only the data is stored; the sector's other fields mean nothing on a hard disk.
     *
     * @throws Error if the disk is write-protected, the position is outside the partition or the
     * image doesn't hold the sector, or the data isn't 256 bytes. The messages are suitable for
     * showing to a user.
     */
    public writeSector(sectorPosition: SectorPosition, data: SectorData): void {
        const description = `cylinder ${sectorPosition.cylinderNumber}, side ${sectorPosition.side}, ` +
            `sector ${sectorPosition.sectorNumber}`;
        const physical = this.toPhysical(sectorPosition);
        if (physical === undefined) {
            throw new Error(`Can't write ${description}: no such sector in the partition`);
        }
        if (data.data.length !== HARD_DISK_SECTOR_SIZE) {
            throw new Error(`Can't write ${description}: the data is ${data.data.length} bytes ` +
                `but a sector holds ${HARD_DISK_SECTOR_SIZE}`);
        }

        this.disk.writeSector(physical.cylinder, physical.head, physical.sector, data.data);
        if (sectorPosition.cylinderNumber === 0) {
            this.bootTrackText = undefined;
        }
    }

    /**
     * The contents of the partition's first cylinder as Latin-1 text, one character per byte, for
     * finding strings that FORMAT wrote there. Sectors that the image doesn't hold are skipped.
     */
    public getBootTrackText(): string {
        if (this.bootTrackText === undefined) {
            let text = "";
            const bootTrack = this.geometry.bootTrack;
            const sectorPositions = bootTrack === undefined ? [] : bootTrack.sectorPositions();
            for (const sectorPosition of sectorPositions) {
                const data = this.readPhysicalSector(sectorPosition);
                if (data !== undefined) {
                    text += bytesToText(data);
                }
            }
            this.bootTrackText = text;
        }

        return this.bootTrackText;
    }

    /**
     * Whether this partition shares any cylinder and head with the other one.
     */
    public overlaps(other: HardDiskPartition): boolean {
        return this.cylinderOffset < other.cylinderOffset + other.cylinderCount &&
            other.cylinderOffset < this.cylinderOffset + this.cylinderCount &&
            this.headOffset < other.headOffset + other.headCount &&
            other.headOffset < this.headOffset + this.headCount;
    }

    /**
     * A short description of where the partition is, such as "cylinders 0-139, heads 0-5".
     */
    public describeLocation(): string {
        return describeHardDiskBlock(this.cylinderOffset, this.headOffset, this.cylinderCount, this.headCount);
    }
}

/**
 * A short description of a block of a hard disk, such as "cylinders 0-139, heads 0-5": for a partition, or for
 * free space where a partition could go.
 *
 * @param cylinderOffset the first cylinder.
 * @param headOffset the first head.
 * @param cylinderCount the number of cylinders.
 * @param headCount the number of heads.
 */
export function describeHardDiskBlock(cylinderOffset: number, headOffset: number, cylinderCount: number,
                                      headCount: number): string {

    const lastCylinder = cylinderOffset + cylinderCount - 1;
    const lastHead = headOffset + headCount - 1;
    const cylinders = cylinderCount === 1 ? `cylinder ${cylinderOffset}` : `cylinders ${cylinderOffset}-${lastCylinder}`;
    const heads = headCount === 1 ? `head ${headOffset}` : `heads ${headOffset}-${lastHead}`;
    return `${cylinders}, ${heads}`;
}
