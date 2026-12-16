/**
 * Classes for reading Percom MicroDOS diskettes: MicroDOS for the Model I, and OS/80 III, its
 * port to the Model III. See "Percom MicroDOS" and "Percom OS/80 III" in FLOPPY_FORMATS.md.
 *
 * MicroDOS shares nothing with TRSDOS: sectors are numbered absolutely, files are contiguous
 * runs of sectors, and the first byte of each sector says how many of the bytes after it are
 * data. The Model I directory is always in the same ten sectors; OS/80 III keeps its file list
 * in the DATA lines of its file manager program.
 */

import {assertNever, word} from "z80-base";
import {concatByteArrays} from "teamten-ts-utils";
import {FileDamage, type FloppyFileContents} from "./FileDamage.js";
import {Density, SectorPosition} from "./FloppyDisk.js";
import type {DiskVolume} from "./DiskVolume.js";
import type {FloppyDirEntry, FloppyFileSystem} from "./FloppyFileSystem.js";
import {BASIC_HEADER_BYTE} from "./Basic.js";
import {bytesToText, type DosBanner, findDosBanner, isPrintable} from "./DiskUtils.js";
import {DatePrecision} from "./DatePrecision.js";

/**
 * Which of the two layouts a MicroDOS disk is in.
 */
export enum MicroDosLayout {
    // Model I MicroDOS: single density, 10 sectors per track, absolute sector 0 at cylinder 0, and a
    // directory in absolute sectors 20-29.
    MODEL_I,
    // Model III OS/80 III: double density, 18 sectors per track, cylinder 0 (the boot track) outside the
    // numbering so that absolute sector 0 is cylinder 1 sector 0, and the file list in the DATA lines of
    // the file manager program.
    OS_80_III,
}

/**
 * Sectors on each track of the layout, numbered from 0.
 */
export function microDosSectorsPerTrack(layout: MicroDosLayout): number {
    switch (layout) {
        case MicroDosLayout.MODEL_I: return 10;
        case MicroDosLayout.OS_80_III: return 18;
        default: assertNever(layout);
    }
}

/**
 * The cylinder that holds absolute sector 0.
 */
function firstCylinder(layout: MicroDosLayout): number {
    switch (layout) {
        case MicroDosLayout.MODEL_I: return 0;
        case MicroDosLayout.OS_80_III: return 1;
        default: assertNever(layout);
    }
}

/**
 * The number of absolute sectors on a disk of the layout with this many cylinders.
 */
export function microDosSectorCount(layout: MicroDosLayout, cylinderCount: number): number {
    return Math.max(0, cylinderCount - firstCylinder(layout))*microDosSectorsPerTrack(layout);
}

// Bytes in each sector, on both layouts.
export const MICRODOS_SECTOR_SIZE = 256;

// Absolute number of the first sector of the directory.
export const MICRODOS_DIR_FIRST_SECTOR = 20;

// Number of sectors in the directory.
export const MICRODOS_DIR_SECTOR_COUNT = 10;

// Size of a directory entry.
export const MICRODOS_DIR_ENTRY_SIZE = 45;

// Number of directory entries in each directory sector.
export const MICRODOS_DIR_ENTRIES_PER_SECTOR = 5;

// First byte of every directory sector: the length of the five entries after it.
export const MICRODOS_DIR_SECTOR_COUNT_BYTE = MICRODOS_DIR_ENTRY_SIZE*MICRODOS_DIR_ENTRIES_PER_SECTOR;

// Name of the entry that ends the directory.
export const MICRODOS_DIR_END_NAME = "%%%%%%%%%%";

// Length of a filename.
export const MICRODOS_NAME_LENGTH = 10;

// Length of a remark.
export const MICRODOS_REMARK_LENGTH = 30;

// Most data bytes in a sector.
export const MICRODOS_MAX_SECTOR_DATA = 255;

// The token for DATA in Level II BASIC.
const BASIC_DATA_TOKEN = 0x88;

// The start of OS/80 III's boot sector (cylinder 0, sector 1), identical on every version.
const OS_80_III_BOOT_PREFIX = [0xFE, 0x00, 0x3E, 0xD0, 0xD3, 0xF0];

// OS/80 III's banner on cylinder 1, side 0, sector 0, which gives the DOS's version, not the system disk menu's.
const OS_80_III_BANNER = /Percom OS\/80 III Version (\d\.\d+)\r/;

// A DATA line of OS/80 III's file manager: name, first and last sector, type letter, remark. Unlike the Model I
// directory's 30-character field, the remark can be longer ("40 TRACK DISKETTE BY 80 TRACK DRIVE TRANSLATOR").
// The list ends with a line of "DATA *", which this doesn't match.
const OS_80_III_DATA_LINE = /^ ?"([^"]{1,10})",(\d+),(\d+),([A-Z]),"([^"]{0,80})"\s*$/;

// Absolute sector of the boot sector, where the DOS's own file starts.
const BOOT_SECTOR = 0;

// The DOS on the boot track gives its version ("PERCOM MICRODOS VERSION 1.12"), unlike the
// system disk's menu ("PERCOM MICRODOS SYSTEM DISK VERSION 2.15"). See "Percom MicroDOS" in
// FLOPPY_FORMATS.md.
const MICRODOS_BANNERS: readonly DosBanner[] = [
    {pattern: /PERCOM MICRODOS VERSION (\d\.\d+)\rCOPYRIGHT/, name: m => `Percom MicroDOS ${m[1]}`},
];

/**
 * The name and version of the MicroDOS on the disk's boot track, or just "Percom MicroDOS" if the boot track
 * doesn't give a version.
 */
export function findMicroDosName(disk: DiskVolume): string {
    return findDosBanner(MICRODOS_BANNERS, [disk.getBootTrackText()]) ?? "Percom MicroDOS";
}

/**
 * The name and version of the OS/80 III on the disk, from its banner on cylinder 1, or just "Percom OS/80 III"
 * if the disk doesn't give a version.
 */
export function findOs80IIIName(disk: DiskVolume): string {
    const name = "Percom OS/80 III";
    const sector = disk.readSector(SectorPosition.make(1, 0, 0));
    const match = sector === undefined ? null : bytesToText(sector.data).match(OS_80_III_BANNER);
    return match === null ? name : name + " " + match[1];
}

/**
 * The type letter of a MicroDOS file.
 */
export enum MicroDosFileType {
    // "P": a BASIC program.
    PROGRAM,
    // "D": data.
    DATA,
    // "S": the operating system itself (OS/80 III's file list only).
    SYSTEM,
}

/**
 * A readable name for the type: "BASIC" or "Data".
 */
export function microDosFileTypeToString(type: MicroDosFileType): string {
    switch (type) {
        case MicroDosFileType.PROGRAM: return "BASIC";
        case MicroDosFileType.DATA: return "Data";
        case MicroDosFileType.SYSTEM: return "System";
        default: assertNever(type);
    }
}

/**
 * The letter that the directory uses for the type, such as "P".
 */
export function microDosFileTypeToLetter(type: MicroDosFileType): string {
    switch (type) {
        case MicroDosFileType.PROGRAM: return "P";
        case MicroDosFileType.DATA: return "D";
        case MicroDosFileType.SYSTEM: return "S";
        default: assertNever(type);
    }
}

/**
 * Parse the type letter of a directory entry, or return undefined if it's not one we know.
 */
function microDosFileTypeFromLetter(letter: string): MicroDosFileType | undefined {
    switch (letter) {
        case "P": return MicroDosFileType.PROGRAM;
        case "D": return MicroDosFileType.DATA;
        case "S": return MicroDosFileType.SYSTEM;
        default: return undefined;
    }
}

/**
 * The position of an absolute sector number on a disk of the layout.
 */
export function microDosSectorPosition(layout: MicroDosLayout, sector: number): SectorPosition {
    const span = microDosSectorsPerTrack(layout);
    return SectorPosition.make(firstCylinder(layout) + Math.floor(sector/span), 0, sector % span);
}

/**
 * The number of data bytes that the sector holds, given its first byte and its length.
 */
export function microDosSectorDataLength(sectorBytes: Uint8Array): number {
    return Math.min(sectorBytes[0], MICRODOS_MAX_SECTOR_DATA, sectorBytes.length - 1);
}

/**
 * A file in the directory.
 */
export class MicroDosFile implements FloppyDirEntry {
    public readonly name: string;
    // Absolute sector numbers, inclusive.
    public readonly firstSector: number;
    public readonly lastSector: number;
    public readonly type: MicroDosFileType;
    public readonly remark: string;
    // Which layout the disk is in.
    public readonly layout: MicroDosLayout;
    // Length of what MicroDos.readFile() returns.
    private readonly size: number;

    /**
     * @param name the filename, without padding.
     * @param firstSector absolute number of the file's first sector.
     * @param lastSector absolute number of the file's last sector.
     * @param type the file's type.
     * @param remark the free-form remark, without padding.
     * @param size length in bytes of the file's contents, as returned by MicroDos.readFile().
     * @param layout which layout the disk is in.
     */
    constructor(name: string, firstSector: number, lastSector: number, type: MicroDosFileType, remark: string,
                size: number, layout: MicroDosLayout = MicroDosLayout.MODEL_I) {

        this.name = name;
        this.firstSector = firstSector;
        this.lastSector = lastSector;
        this.type = type;
        this.remark = remark;
        this.size = size;
        this.layout = layout;
    }

    /**
     * The name. MicroDOS names have no extension, so the separator is ignored.
     */
    public getFilename(extensionSeparator: string): string {
        return this.name;
    }

    /**
     * The length of what MicroDos.readFile() returns, which for a program includes the BASIC header byte.
     */
    public getSize(): number {
        return this.size;
    }

    /**
     * MicroDOS doesn't record dates.
     */
    public getDate(): Date | undefined {
        return undefined;
    }

    /**
     * There's no date, so this is arbitrary.
     */
    public getDatePrecision(): DatePrecision {
        return DatePrecision.DAY;
    }

    /**
     * The DOS itself (starting at the boot sector, or of type "S") and, on the Model I, the directory are listed
     * as files.
     */
    public isSystemFile(): boolean {
        return this.firstSector === BOOT_SECTOR || this.type === MicroDosFileType.SYSTEM ||
            (this.layout === MicroDosLayout.MODEL_I && this.firstSector === MICRODOS_DIR_FIRST_SECTOR);
    }

    /**
     * MicroDOS has no hidden files.
     */
    public isHidden(): boolean {
        return false;
    }
}

/**
 * A MicroDOS file system.
 */
export class MicroDos implements FloppyFileSystem<MicroDosFile> {
    public readonly disk: DiskVolume;
    public readonly nameAndVersion: string;
    // In directory order.
    public readonly files: MicroDosFile[];
    // Which layout the disk is in.
    public readonly layout: MicroDosLayout;
    // On OS/80 III, the program whose DATA lines are the file list (the file manager, which lists itself).
    public readonly fileListProgram: MicroDosFile | undefined;

    /**
     * @param disk the floppy.
     * @param files the files, in directory order.
     * @param layout which layout the disk is in.
     * @param fileListProgram on OS/80 III, the program whose DATA lines are the file list.
     */
    constructor(disk: DiskVolume, files: MicroDosFile[], layout: MicroDosLayout = MicroDosLayout.MODEL_I,
                fileListProgram?: MicroDosFile | undefined) {

        this.disk = disk;
        this.files = files;
        this.layout = layout;
        this.fileListProgram = fileListProgram;

        this.nameAndVersion = layout === MicroDosLayout.OS_80_III ? findOs80IIIName(disk) : findMicroDosName(disk);
    }

    /**
     * The number of absolute sectors on the disk.
     */
    public getSectorCount(): number {
        return microDosSectorCount(this.layout, this.disk.getGeometry().cylinderCount);
    }

    /**
     * Every file in directory order, optionally leaving out the DOS and the directory.
     */
    public getDirEntries(includeSystemFiles: boolean): MicroDosFile[] {
        return includeSystemFiles ? this.files : this.files.filter(file => !file.isSystemFile());
    }

    /**
     * The sectors from the file's first to its last.
     */
    public getFileSectorPositions(file: MicroDosFile): SectorPosition[] {
        const positions: SectorPosition[] = [];
        for (let sector = file.firstSector; sector <= file.lastSector; sector++) {
            positions.push(microDosSectorPosition(this.layout, sector));
        }
        return positions;
    }

    /**
     * The data bytes of each sector, concatenated. For a program, this is preceded by the
     * 0xFF that starts a BASIC file, because MicroDOS keeps programs in memory format, so
     * the result is an ordinary BASIC file. A sector that can't be read counts as 255 zeros.
     */
    public readFile(file: MicroDosFile): Uint8Array {
        return this.readFileWithDamage(file).binary;
    }

    /**
     * The contents of the file, as with readFile(), and the sectors that were missing or had CRC errors.
     */
    public readFileWithDamage(file: MicroDosFile): FloppyFileContents {
        const damage = new FileDamage();
        const parts: Uint8Array[] = [];
        switch (file.type) {
            case MicroDosFileType.PROGRAM:
                parts.push(new Uint8Array([BASIC_HEADER_BYTE]));
                break;
            case MicroDosFileType.DATA:
            case MicroDosFileType.SYSTEM:
                break;
            default:
                assertNever(file.type);
        }

        for (const position of this.getFileSectorPositions(file)) {
            const sector = this.disk.readSector(position);
            if (sector === undefined) {
                damage.missingSectors.push(position);
                parts.push(new Uint8Array(MICRODOS_MAX_SECTOR_DATA));
            } else {
                if (sector.crcError) {
                    damage.crcErrorSectors.push(position);
                }
                parts.push(sector.data.subarray(1, 1 + microDosSectorDataLength(sector.data)));
            }
        }

        return {binary: concatByteArrays(parts), damage};
    }
}

/**
 * Compute the length of what readFile() will return for a file with these sectors.
 */
function computeFileSize(disk: DiskVolume, layout: MicroDosLayout, type: MicroDosFileType, firstSector: number,
                         lastSector: number): number {
    let size = 0;
    switch (type) {
        case MicroDosFileType.PROGRAM:
            // The BASIC header.
            size += 1;
            break;
        case MicroDosFileType.DATA:
        case MicroDosFileType.SYSTEM:
            break;
        default:
            assertNever(type);
    }

    for (let sector = firstSector; sector <= lastSector; sector++) {
        const sectorData = disk.readSector(microDosSectorPosition(layout, sector));
        size += sectorData === undefined ? MICRODOS_MAX_SECTOR_DATA : microDosSectorDataLength(sectorData.data);
    }

    return size;
}

/**
 * Decode the MicroDOS file system of the floppy, or return undefined if it doesn't have one.
 * This is strict, because it runs on every floppy that isn't TRSDOS or CP/M.
 */
export function decodeMicroDos(disk: DiskVolume): MicroDos | undefined {
    return decodeModelIMicroDos(disk) ?? decodeOs80III(disk);
}

/**
 * Decode a Model I MicroDOS disk with a directory, or return undefined if it isn't one.
 */
function decodeModelIMicroDos(disk: DiskVolume): MicroDos | undefined {
    const layout = MicroDosLayout.MODEL_I;
    const geometry = disk.getGeometry();
    if (geometry.modalDataSectorSpan !== microDosSectorsPerTrack(layout) || geometry.modalDataDensity !== Density.SINGLE) {
        return undefined;
    }
    const sectorCount = microDosSectorCount(layout, geometry.cylinderCount);

    // Read all of the directory sectors.
    const dirSectors: Uint8Array[] = [];
    for (let i = 0; i < MICRODOS_DIR_SECTOR_COUNT; i++) {
        const sector = disk.readSector(microDosSectorPosition(layout, MICRODOS_DIR_FIRST_SECTOR + i));
        if (sector === undefined || sector.data.length !== MICRODOS_SECTOR_SIZE ||
            sector.data[0] !== MICRODOS_DIR_SECTOR_COUNT_BYTE) {

            return undefined;
        }
        dirSectors.push(sector.data);
    }

    // Parse the entries up to the sentinel.
    const files: MicroDosFile[] = [];
    let foundEnd = false;
    for (let i = 0; i < MICRODOS_DIR_SECTOR_COUNT*MICRODOS_DIR_ENTRIES_PER_SECTOR && !foundEnd; i++) {
        const sector = dirSectors[Math.floor(i/MICRODOS_DIR_ENTRIES_PER_SECTOR)];
        const offset = 1 + (i % MICRODOS_DIR_ENTRIES_PER_SECTOR)*MICRODOS_DIR_ENTRY_SIZE;
        const entry = sector.subarray(offset, offset + MICRODOS_DIR_ENTRY_SIZE);
        const rawName = bytesToText(entry.subarray(0, MICRODOS_NAME_LENGTH));
        if (rawName === MICRODOS_DIR_END_NAME) {
            foundEnd = true;
            continue;
        }

        const name = rawName.trimEnd();
        const firstSector = word(entry[11], entry[10]);
        const lastSector = word(entry[13], entry[12]);
        const type = microDosFileTypeFromLetter(String.fromCharCode(entry[14]));
        const rawRemark = bytesToText(entry.subarray(15, 15 + MICRODOS_REMARK_LENGTH));
        if (name === "" || !isPrintable(rawName) || type === undefined || !isPrintable(rawRemark) ||
            firstSector > lastSector || lastSector >= sectorCount) {

            return undefined;
        }

        const size = computeFileSize(disk, layout, type, firstSector, lastSector);
        files.push(new MicroDosFile(name, firstSector, lastSector, type, rawRemark.trimEnd(), size, layout));
    }

    if (!foundEnd) {
        return undefined;
    }

    return new MicroDos(disk, files, layout);
}

/**
 * The data bytes of the run of sectors, concatenated, or undefined if a sector can't be read.
 */
function readSectorRun(disk: DiskVolume, layout: MicroDosLayout, firstSector: number,
                       lastSector: number): Uint8Array | undefined {

    const parts: Uint8Array[] = [];
    for (let sector = firstSector; sector <= lastSector; sector++) {
        const sectorData = disk.readSector(microDosSectorPosition(layout, sector));
        if (sectorData === undefined) {
            return undefined;
        }
        parts.push(sectorData.data.subarray(1, 1 + microDosSectorDataLength(sectorData.data)));
    }
    return concatByteArrays(parts);
}

/**
 * An entry of OS/80 III's file list, as its file manager's DATA line gives it.
 */
interface Os80IIIListEntry {
    readonly name: string;
    readonly firstSector: number;
    readonly lastSector: number;
    readonly type: MicroDosFileType;
    readonly remark: string;
}

/**
 * Parse a DATA line's text (what follows the DATA token) as an entry of OS/80 III's file list, or return
 * undefined if it isn't one.
 */
function parseOs80IIIDataLine(text: string): Os80IIIListEntry | undefined {
    const match = text.match(OS_80_III_DATA_LINE);
    if (match === null) {
        return undefined;
    }
    const type = microDosFileTypeFromLetter(match[4]);
    if (type === undefined) {
        return undefined;
    }
    return {
        name: match[1].trimEnd(),
        firstSector: parseInt(match[2], 10),
        lastSector: parseInt(match[3], 10),
        type,
        remark: match[5].trimEnd(),
    };
}

/**
 * The text of every DATA line of a Level II BASIC program in memory format (lines of a next-line pointer,
 * a line number, tokens, and a 0; no 0xFF header), in program order. Stops at the end marker or at the
 * first line that doesn't hold together.
 */
function basicDataLines(program: Uint8Array): string[] {
    const lines: string[] = [];
    let i = 0;
    while (i + 4 <= program.length) {
        const nextLine = word(program[i + 1], program[i]);
        if (nextLine === 0) {
            break;
        }
        let end = i + 4;
        while (end < program.length && program[end] !== 0) {
            end++;
        }
        if (end >= program.length) {
            break;
        }
        if (program[i + 4] === BASIC_DATA_TOKEN) {
            lines.push(bytesToText(program.subarray(i + 5, end)));
        }
        i = end + 1;
    }
    return lines;
}

/**
 * Decode an OS/80 III disk, or return undefined if it isn't one. OS/80 III has no directory sectors: its file
 * manager program keeps the file list in its own DATA lines (one per file: name, first and last sector, type
 * letter, remark) and lists itself among them, which is how we find it. This is strict, because it runs on every
 * floppy that isn't TRSDOS or CP/M: the geometry must be OS/80 III's, the boot sector must be OS/80 III's, a
 * program must list itself, and every entry of its list must fit the disk.
 */
function decodeOs80III(disk: DiskVolume): MicroDos | undefined {
    const layout = MicroDosLayout.OS_80_III;
    const geometry = disk.getGeometry();
    if (geometry.modalDataSectorSpan !== microDosSectorsPerTrack(layout) || geometry.modalDataDensity !== Density.DOUBLE ||
        geometry.cylinderCount < 2) {

        return undefined;
    }
    const boot = disk.readSector(SectorPosition.make(0, 0, 1));
    if (boot === undefined || !OS_80_III_BOOT_PREFIX.every((b, i) => boot.data[i] === b)) {
        return undefined;
    }
    const sectorCount = microDosSectorCount(layout, geometry.cylinderCount);

    // Find the program that lists itself: a sector holding a DATA line for a program whose sectors include it.
    let fileListEntry: Os80IIIListEntry | undefined;
    for (let sector = 0; sector < sectorCount && fileListEntry === undefined; sector++) {
        const sectorData = disk.readSector(microDosSectorPosition(layout, sector));
        if (sectorData === undefined) {
            continue;
        }
        const data = sectorData.data.subarray(1, 1 + microDosSectorDataLength(sectorData.data));
        for (let i = 0; i < data.length; i++) {
            if (data[i] !== BASIC_DATA_TOKEN) {
                continue;
            }
            let end = i + 1;
            while (end < data.length && data[end] !== 0) {
                end++;
            }
            const entry = parseOs80IIIDataLine(bytesToText(data.subarray(i + 1, end)));
            if (entry !== undefined && entry.type === MicroDosFileType.PROGRAM &&
                entry.firstSector <= sector && sector <= entry.lastSector && entry.lastSector < sectorCount) {

                fileListEntry = entry;
                break;
            }
        }
    }
    if (fileListEntry === undefined) {
        return undefined;
    }

    // Read the whole list from the program.
    const program = readSectorRun(disk, layout, fileListEntry.firstSector, fileListEntry.lastSector);
    if (program === undefined) {
        return undefined;
    }
    const files: MicroDosFile[] = [];
    let fileListProgram: MicroDosFile | undefined;
    for (const line of basicDataLines(program)) {
        const entry = parseOs80IIIDataLine(line);
        if (entry === undefined) {
            continue;
        }
        if (entry.name === "" || !isPrintable(entry.name) || !isPrintable(entry.remark) ||
            entry.firstSector > entry.lastSector || entry.lastSector >= sectorCount) {

            return undefined;
        }
        const size = computeFileSize(disk, layout, entry.type, entry.firstSector, entry.lastSector);
        const file = new MicroDosFile(entry.name, entry.firstSector, entry.lastSector, entry.type, entry.remark,
            size, layout);
        files.push(file);
        if (entry.name === fileListEntry.name && entry.firstSector === fileListEntry.firstSector) {
            fileListProgram = file;
        }
    }
    if (fileListProgram === undefined) {
        return undefined;
    }

    return new MicroDos(disk, files, layout, fileListProgram);
}
