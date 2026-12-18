/**
 * Hard disk images of Tandy's Xenix and TRSDOS-II hard disks, whose 512-byte sectors are stored without partitions:
 * one file system fills the disk. See "Xenix hard disks" and "TRSDOS-II hard disks" in FLOPPY_FORMATS.md.
 *
 * The sectors come in one of three kinds of image ({@link RawHardDiskFormat}), each of which keeps a track's sectors
 * by ID. Some versions of Xenix interleave a track's logical sectors in software, so that logical sector n of a
 * track is the one with the (n*k mod the track's sectors)th ID. Nothing records k, so the subclasses find it by
 * trying each until their file system reads. These images are read-only.
 */

import {Density, SectorData, SectorInfo, SectorPosition, TrackGeometry} from "./FloppyDisk.js";
import type {DiskVolume, VolumeGeometry} from "./DiskVolume.js";
import {HardDisk, type HardDiskGeometry} from "./HardDisk.js";
import {assertNever} from "z80-base";
import {bytesToText} from "./DiskUtils.js";
import type {TrsdosII} from "./TrsdosII.js";
import type {XenixFs} from "./XenixFs.js";

// The size of every sector of these drives.
export const RAW_HARD_DISK_SECTOR_SIZE = 512;

/**
 * The kind of file that holds a raw hard disk's sectors.
 */
export enum RawHardDiskFormat {
    /** The sectors and nothing else, as a DREM drive emulator saves them (usually named .DSK). */
    DUMP,
    /** The 8-inch FreHD's variant of the HDV format, with a 256-byte header (see F48HardDisk.ts). */
    F48,
    /** David Gesswein's MFM emulator's image of the drive's MFM signal, track by track (see EmuHardDisk.ts). */
    EMU,
}

/**
 * The name of the format, as a description starts with it ("Raw hard disk, ...").
 */
export function rawHardDiskFormatToString(format: RawHardDiskFormat): string {
    switch (format) {
        case RawHardDiskFormat.DUMP: return "Raw";
        case RawHardDiskFormat.F48: return "F48";
        case RawHardDiskFormat.EMU: return "EMU";
        default: assertNever(format);
    }
}

/**
 * Where a raw hard disk image keeps its sectors.
 */
export interface RawHardDiskImage {
    readonly format: RawHardDiskFormat;
    /**
     * The sectors per track, if the image records it. A dump doesn't: the file system says how many there are.
     */
    readonly sectorsPerTrack: number | undefined;

    /**
     * How many sectors the image holds, at most, with the given sectors per track.
     */
    getSectorCount(sectorsPerTrack: number): number;

    /**
     * The first sector of the drive, where Xenix and TRSDOS-II put the drive's geometry, or undefined if the image
     * doesn't hold it.
     */
    readFirstSector(): Uint8Array | undefined;

    /**
     * Read a sector of a track (counting through the heads of each cylinder), or return undefined if the image
     * doesn't hold it. The sector is the index of its ID among the track's, from 0, whatever the first ID is.
     */
    readSector(track: number, index: number, sectorsPerTrack: number): Uint8Array | undefined;
}

/**
 * A dump of the sectors and nothing else: each track's in the order of their IDs.
 */
class RawDumpImage implements RawHardDiskImage {
    public readonly format = RawHardDiskFormat.DUMP;
    public readonly sectorsPerTrack = undefined;
    private readonly binary: Uint8Array;

    /**
     * @param binary the whole image.
     */
    constructor(binary: Uint8Array) {
        this.binary = binary;
    }

    public getSectorCount(): number {
        return Math.floor(this.binary.length/RAW_HARD_DISK_SECTOR_SIZE);
    }

    public readFirstSector(): Uint8Array | undefined {
        return this.readSector(0, 0, 1);
    }

    public readSector(track: number, index: number, sectorsPerTrack: number): Uint8Array | undefined {
        const begin = (track*sectorsPerTrack + index)*RAW_HARD_DISK_SECTOR_SIZE;
        const end = begin + RAW_HARD_DISK_SECTOR_SIZE;
        return end > this.binary.length ? undefined : this.binary.subarray(begin, end);
    }
}

/**
 * Treat the file as a dump of a drive's sectors, or return undefined if it isn't whole sectors.
 */
export function makeRawDumpImage(binary: Uint8Array): RawHardDiskImage | undefined {
    return binary.length % RAW_HARD_DISK_SECTOR_SIZE === 0 ? new RawDumpImage(binary) : undefined;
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
 * A raw hard disk image, with the file system that fills it if we can read it.
 */
export abstract class RawHardDisk extends HardDisk {
    private readonly image: RawHardDiskImage;
    private readonly geometry: HardDiskGeometry;
    // Logical sector n of a track is the one with the (n*interleave mod the sectors per track)th ID. 1 means no
    // interleave.
    private interleaveValue = 1;
    // The file system, or undefined if we can't find it.
    public abstract readonly fileSystem: XenixFs | TrsdosII | undefined;

    /**
     * @param binary the whole file.
     * @param image where the file keeps the sectors.
     * @param geometry the drive's geometry, which the image may be shorter or longer than.
     */
    protected constructor(binary: Uint8Array, image: RawHardDiskImage, geometry: HardDiskGeometry) {
        super(binary, undefined);
        this.image = image;
        this.geometry = geometry;
    }

    /**
     * The kind of file that holds the sectors.
     */
    public get format(): RawHardDiskFormat {
        return this.image.format;
    }

    /**
     * How the operating system interleaves a track's sectors: logical sector n of a track is the one with the
     * (n times this, modulo the sectors per track)th ID. 1 means no interleave. This isn't the drive's own
     * interleave, the order the IDs pass the head, which none of the images keeps but EMU.
     */
    public get interleave(): number {
        return this.interleaveValue;
    }

    /**
     * The kind of image and the geometry. The file system is left for the caller to name, as with floppies.
     */
    public getDescription(): string {
        return `${rawHardDiskFormatToString(this.image.format)} hard disk, ${this.geometry.cylinderCount} cylinders, ` +
            `${this.geometry.headCount} heads`;
    }

    public getGeometry(): HardDiskGeometry {
        return this.geometry;
    }

    /**
     * The number of whole sectors of the drive that the image holds.
     */
    public getSectorCount(): number {
        const {cylinderCount, headCount, sectorsPerTrack} = this.geometry;
        return Math.min(cylinderCount*headCount*sectorsPerTrack, this.image.getSectorCount(sectorsPerTrack));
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
        return this.image.readSector(track, (sector*this.interleaveValue) % sectorsPerTrack, sectorsPerTrack);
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
