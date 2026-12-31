import {Density, SectorData, SectorInfo, SectorPosition, TrackGeometry} from "./FloppyDisk.js";
import type {VolumeGeometry, WritableDiskVolume} from "./DiskVolume.js";
import {HARD_DISK_SECTOR_SIZE, HARD_DISK_SECTORS_PER_TRACK, type HardDisk} from "./HardDisk.js";
import {bytesToText} from "./DiskUtils.js";

/**
 * Where a partition is that needn't be whole cylinders: a run of sectors, counted from cylinder 0 along each of
 * some heads in turn, then on to the next cylinder. NEWDOS/80 can lay out its partitions this way.
 */
export interface HardDiskSectorRun {
    /** The first sector, counted as above. */
    readonly firstSector: number;
    /** The number of tracks' worth of sectors in the partition. */
    readonly trackCount: number;
}

/**
 * A block of whole cylinders and whole heads of a hard disk, or a run of sectors (see
 * {@link HardDiskPartition.makeSectorRun}), which holds a file system of its own. To the file system, a
 * block is a disk with one side, whose tracks are as long as all the partition's heads together: logical
 * sector s of logical cylinder c is physical sector s % 32 of head (head offset + floor(s / 32)) of
 * cylinder (cylinder offset + c). See "Hard disk images" in FLOPPY_FORMATS.md.
 *
 * A run of sectors has tracks of 32 sectors whatever its heads, and its offsets and counts are those of the
 * smallest block that it fits in, which another run can share part of.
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
    /**
     * The run of sectors that the partition is, or undefined if it's the whole block.
     */
    public readonly run: HardDiskSectorRun | undefined;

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
     * @param run the run of sectors, if the partition isn't the whole block; use {@link makeSectorRun}.
     */
    constructor(disk: HardDisk, cylinderOffset: number, headOffset: number, cylinderCount: number, headCount: number,
                headCountCertain = true, run: HardDiskSectorRun | undefined = undefined) {

        this.disk = disk;
        this.cylinderOffset = cylinderOffset;
        this.headOffset = headOffset;
        this.cylinderCount = cylinderCount;
        this.headCount = headCount;
        this.headCountCertain = headCountCertain;
        this.run = run;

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
            cylinderCount: this.getTrackCount(),
            sideCount: 1,
            modalDataSectorSpan: sectorsPerTrack,
            modalDataSectorSize: HARD_DISK_SECTOR_SIZE,
            modalDataDensity: Density.DOUBLE,
            bootTrack,
            cylinder0Differs: false,
        };
    }

    /**
     * Make a partition that's a run of sectors.
     *
     * @param disk the disk that the partition is on.
     * @param headOffset the first of the heads that the sectors are counted over.
     * @param headCount the number of those heads.
     * @param run the run.
     */
    public static makeSectorRun(disk: HardDisk, headOffset: number, headCount: number,
                                run: HardDiskSectorRun): HardDiskPartition {

        const sectorsPerCylinder = headCount*HARD_DISK_SECTORS_PER_TRACK;
        const lastSector = run.firstSector + run.trackCount*HARD_DISK_SECTORS_PER_TRACK - 1;
        const firstCylinder = Math.floor(run.firstSector / sectorsPerCylinder);
        const lastCylinder = Math.floor(lastSector / sectorsPerCylinder);
        return new HardDiskPartition(disk, firstCylinder, headOffset, lastCylinder - firstCylinder + 1, headCount,
            true, run);
    }

    /**
     * The number of sectors in a logical track: all the partition's heads together, or one track of a run.
     */
    private getSectorsPerTrack(): number {
        return (this.run === undefined ? this.headCount : 1)*HARD_DISK_SECTORS_PER_TRACK;
    }

    /**
     * The number of logical tracks.
     */
    private getTrackCount(): number {
        return this.run === undefined ? this.cylinderCount : this.run.trackCount;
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
            logicalCylinder < 0 || logicalCylinder >= this.getTrackCount() ||
            sectorNumber < 0 || sectorNumber >= this.getSectorsPerTrack()) {

            return undefined;
        }

        if (this.run !== undefined) {
            const sector = this.run.firstSector + logicalCylinder*HARD_DISK_SECTORS_PER_TRACK + sectorNumber;
            const track = Math.floor(sector / HARD_DISK_SECTORS_PER_TRACK);
            return {
                cylinder: Math.floor(track / this.headCount),
                head: this.headOffset + track % this.headCount,
                sector: sector % HARD_DISK_SECTORS_PER_TRACK,
            };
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
     * Whether any of the partition's sectors are on this cylinder and head.
     */
    public usesTrack(cylinder: number, head: number): boolean {
        const inBlock = cylinder >= this.cylinderOffset && cylinder < this.cylinderOffset + this.cylinderCount &&
            head >= this.headOffset && head < this.headOffset + this.headCount;
        if (!inBlock || this.run === undefined) {
            return inBlock;
        }
        const trackStart = (cylinder*this.headCount + head - this.headOffset)*HARD_DISK_SECTORS_PER_TRACK;
        return trackStart < this.run.firstSector + this.run.trackCount*HARD_DISK_SECTORS_PER_TRACK &&
            this.run.firstSector < trackStart + HARD_DISK_SECTORS_PER_TRACK;
    }

    /**
     * Whether the disk image is missing the partition's last sector.
     */
    public isCutOff(): boolean {
        return !this.hasSectorData(SectorPosition.make(this.getTrackCount() - 1, 0, this.getSectorsPerTrack() - 1));
    }

    /**
     * Whether this partition shares any cylinder and head with the other one. Two runs of sectors over the same
     * heads can meet partway along a cylinder or a track, so those are compared by sector.
     */
    public overlaps(other: HardDiskPartition): boolean {
        if (this.run !== undefined && other.run !== undefined &&
            this.headOffset === other.headOffset && this.headCount === other.headCount) {

            return this.run.firstSector < other.run.firstSector + other.run.trackCount*HARD_DISK_SECTORS_PER_TRACK &&
                other.run.firstSector < this.run.firstSector + this.run.trackCount*HARD_DISK_SECTORS_PER_TRACK;
        }
        return this.cylinderOffset < other.cylinderOffset + other.cylinderCount &&
            other.cylinderOffset < this.cylinderOffset + this.cylinderCount &&
            this.headOffset < other.headOffset + other.headCount &&
            other.headOffset < this.headOffset + this.headCount;
    }

    /**
     * A short description of where the partition is, such as "cylinders 0-139, heads 0-5", or for a run of sectors
     * "cylinder 76, head 2 to cylinder 152, head 3".
     */
    public describeLocation(): string {
        if (this.run !== undefined) {
            const first = this.toPhysical(SectorPosition.make(0, 0, 0));
            const last = this.toPhysical(SectorPosition.make(this.getTrackCount() - 1, 0, this.getSectorsPerTrack() - 1));
            if (first !== undefined && last !== undefined) {
                return `cylinder ${first.cylinder}, head ${first.head} to cylinder ${last.cylinder}, head ${last.head}`;
            }
        }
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
