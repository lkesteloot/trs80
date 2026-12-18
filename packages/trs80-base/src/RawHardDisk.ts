/**
 * Hard disk images that are raw dumps of a drive's 512-byte sectors, track by track, most made with a DREM drive
 * emulator: Tandy's Xenix and TRSDOS-II hard disks. One file system fills the disk, with no partitions. See "Xenix
 * hard disks" and "TRSDOS-II hard disks" in FLOPPY_FORMATS.md.
 *
 * The image holds each track's sectors in the order they pass the head, and some drives were formatted with an
 * interleave, so that logical sector n of a track is at slot n*k (mod the track's sectors). Nothing records k, so the
 * subclasses find it by trying each until their file system reads. These images are read-only.
 */

import {Density, SectorData, SectorInfo, SectorPosition, TrackGeometry} from "./FloppyDisk.js";
import type {DiskVolume, VolumeGeometry} from "./DiskVolume.js";
import {HardDisk, type HardDiskGeometry} from "./HardDisk.js";
import {bytesToText} from "./DiskUtils.js";
import type {TrsdosII} from "./TrsdosII.js";
import type {XenixFs} from "./XenixFs.js";

// The size of every sector of these drives.
export const RAW_HARD_DISK_SECTOR_SIZE = 512;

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
 * A raw hard disk image, with the file system that fills it if we can read it.
 */
export abstract class RawHardDisk extends HardDisk {
    private readonly geometry: HardDiskGeometry;
    // Logical sector n of a track is at slot n*interleave, modulo the sectors per track. 1 means no interleave.
    private interleaveValue = 1;
    // The file system, or undefined if we can't find it.
    public abstract readonly fileSystem: XenixFs | TrsdosII | undefined;

    /**
     * @param binary the whole image.
     * @param geometry the drive's geometry, which the image may be shorter or longer than.
     */
    protected constructor(binary: Uint8Array, geometry: HardDiskGeometry) {
        super(binary, undefined);
        this.geometry = geometry;
    }

    /**
     * How the drive was formatted: logical sector n of a track is at slot n times this, modulo the sectors per
     * track. 1 means no interleave.
     */
    public get interleave(): number {
        return this.interleaveValue;
    }

    public getGeometry(): HardDiskGeometry {
        return this.geometry;
    }

    /**
     * The number of whole sectors of the drive that the image holds.
     */
    public getSectorCount(): number {
        const {cylinderCount, headCount, sectorsPerTrack} = this.geometry;
        return Math.min(cylinderCount*headCount*sectorsPerTrack,
            Math.floor(this.binary.length/RAW_HARD_DISK_SECTOR_SIZE));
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
        const begin = (track*sectorsPerTrack + slot)*RAW_HARD_DISK_SECTOR_SIZE;
        const end = begin + RAW_HARD_DISK_SECTOR_SIZE;
        return end > this.binary.length ? undefined : this.binary.subarray(begin, end);
    }

    /**
     * We don't write these images.
     */
    public isWriteProtected(): boolean {
        return true;
    }

    /**
     * We don't write these images.
     */
    public writeSector(cylinder: number, head: number, sector: number, data: Uint8Array): void {
        throw new Error(this.className + " images can't be written");
    }

    /**
     * Try each interleave, no interleave first, and keep the first that the file system decodes with. Without one,
     * there's no interleave.
     *
     * @param decode decodes the file system with the current interleave, or returns undefined.
     */
    protected findInterleave<T>(decode: () => T | undefined): T | undefined {
        const sectorsPerTrack = this.geometry.sectorsPerTrack;
        for (let interleave = 1; interleave < Math.max(2, sectorsPerTrack); interleave++) {
            if (gcd(interleave, sectorsPerTrack) !== 1) {
                continue;
            }
            this.interleaveValue = interleave;
            const fileSystem = decode();
            if (fileSystem !== undefined) {
                return fileSystem;
            }
        }
        this.interleaveValue = 1;
        return undefined;
    }
}

/**
 * A whole raw hard disk as a {@link DiskVolume}, for its file system: positions are cylinder, head (as the side),
 * and logical sector, numbered from the given first sector number.
 */
export class RawHardDiskVolume implements DiskVolume {
    private readonly disk: RawHardDisk;
    private readonly firstSectorNumber: number;
    private readonly geometry: VolumeGeometry;

    /**
     * @param disk the hard disk.
     * @param firstSectorNumber the number of the first sector of each track: 0 for Xenix, 1 for TRSDOS-II, as the
     * DOS counts them.
     */
    constructor(disk: RawHardDisk, firstSectorNumber: number) {
        this.disk = disk;
        this.firstSectorNumber = firstSectorNumber;
        const {cylinderCount, headCount, sectorsPerTrack} = disk.getGeometry();
        const bootSectorInfos: SectorInfo[] = [];
        for (let sector = 0; sector < sectorsPerTrack; sector++) {
            const position = SectorPosition.make(0, 0, firstSectorNumber + sector);
            if (this.hasSectorData(position)) {
                bootSectorInfos.push(new SectorInfo(position, Density.DOUBLE, RAW_HARD_DISK_SECTOR_SIZE));
            }
        }
        this.geometry = {
            cylinderCount,
            sideCount: headCount,
            modalDataSectorSpan: sectorsPerTrack,
            modalDataSectorSize: RAW_HARD_DISK_SECTOR_SIZE,
            modalDataDensity: Density.DOUBLE,
            bootTrack: bootSectorInfos.length === 0 ? undefined : TrackGeometry.make(bootSectorInfos),
            cylinder0Differs: false,
        };
    }

    public getGeometry(): VolumeGeometry {
        return this.geometry;
    }

    /**
     * Read the sector at the position: cylinder, head, and logical sector.
     */
    public readSector(sectorPosition: SectorPosition): SectorData | undefined {
        const data = this.readData(sectorPosition);
        return data === undefined ? undefined : new SectorData(data, sectorPosition, Density.DOUBLE);
    }

    public hasSectorData(sectorPosition: SectorPosition): boolean {
        return this.readData(sectorPosition) !== undefined;
    }

    /**
     * The first track (cylinder 0, head 0) as Latin-1 text, with whatever the DOS put there: a volume header, and
     * the start of the boot loader.
     */
    public getBootTrackText(): string {
        return (this.geometry.bootTrack?.sectorPositions() ?? [])
            .map(position => bytesToText(this.readData(position) ?? new Uint8Array()))
            .join("");
    }

    /**
     * The bytes of the sector at the position, or undefined if the image doesn't hold it.
     */
    private readData(sectorPosition: SectorPosition): Uint8Array | undefined {
        return this.disk.readSector(sectorPosition.cylinderNumber, sectorPosition.side,
            sectorPosition.sectorNumber - this.firstSectorNumber);
    }
}
