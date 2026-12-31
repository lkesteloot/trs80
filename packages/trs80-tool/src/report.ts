import * as fs from "fs";
import * as crypto from "crypto";
import {
    bootPathKindToString,
    findBootPaths,
    bootLoaderNameToString,
    Cpm,
    CpmFile,
    cpmWriteBlockerKindToString,
    decodeBlankCpm,
    decodeCpm,
    decodeCpmWithLayout,
    type KnownFloppyFileSystem,
    decodeBootTrackDos,
    BootTrackDos,
    decodeMicroDos,
    decodeModelIITrsdos,
    decodeTrs80File,
    decodeTrsdos,
    decodeTrsdosII,
    decodeMmsForth,
    decodeMnfs,
    decodeUcsdPascal,
    decodeXenixTar,
    decodeXenixFs,
    Density,
    evaluateCpmWriteGate,
    evaluateTrsdosWriteGate,
    FloppyDirEntry,
    FloppyDisk,
    findImagingArtifacts,
    findHardDiskPartitions,
    FloppyFileSystem,
    isFloppy,
    isHardDisk,
    MicroDos,
    MicroDosFile,
    microDosFileTypeToLetter,
    microDosSectorsPerTrack,
    ModelIITrsdos,
    ModelIITrsdosDirEntry,
    modelIITrsdosLayoutToString,
    pdriveSettingsToString,
    pdriveSourceToString,
    type Trs80HardDisk,
    TrackGeometry,
    Trsdos,
    TrsdosDirEntry,
    TrsdosII,
    TrsdosIIFile,
    trsdosIIProtectionLevelToString,
    trsdosProtectionLevelToString,
    type TrsdosRuleSet,
    trsdosRuleSetToString,
    type TrsdosWriteAccess,
    trsdosWriteAccessToString,
    trsdosWriteBlockerKindToString,
    Mnfs,
    MnfsEntry,
    MmsForth,
    MmsForthBlock,
    UcsdPascal,
    UcsdPascalFile,
    ucsdPascalFileKindToString,
    XenixTar,
    XenixTarFile,
    XenixFs,
    RawHardDisk,
    XenixFsFile,
    uncompressFile,
} from "trs80-base";
import {warnIfShortHardDisk} from "./InputFile.js";
import {LogLevel, MAIN_SINK} from "z80-logger";
import {chooseInfoBootModel} from "trs80-disk";
import {imagingArtifactKindToJson, type ImagingArtifactKindJson} from "./artifacts.js";
import {type SectorRunJson, sectorRunToJson} from "./json.js";
import {version} from "./version.js";
import {BUILD_DATE, BUILD_GIT_HASH} from "./build.js";
import {
    formatDate, mnfsAttributesString, mnfsTimeToListingString, modelIITrsdosFlagsString, trsdosIIFlagsString, xenixTarModeString, xenixTarTypeLetter,
    xenixFsModeString, xenixFsTypeLetter,
} from "./utils.js";

// Bump when the structure of the report changes in a way that consumers must know about.
// The trs80-floppy-regress repo keeps a copy of the types below; update it too.
export const REPORT_VERSION = 11;

export type DensityName = "single" | "double";

/**
 * The geometry of one specific track.
 */
export interface TrackGeometryReport {
    firstSector: number;
    lastSector: number;
    sectorSize: number;
    density: DensityName;
}

/**
 * The most common values across the side 0 tracks other than the boot track. These are modal,
 * not exact: individual tracks can differ, especially on damaged or copy-protected disks.
 */
export interface DataTrackGeometryReport {
    sectorSpan: number;
    sectorSize: number;
    density: DensityName;
}

export interface GeometryReport {
    cylinderCount: number;
    sideCount: number;
    // Cylinder 0 side 0, which is often formatted differently than the rest of the disk. Null if
    // nothing on cylinder 0 side 0 could be read.
    bootTrack: TrackGeometryReport | null;
    dataTrack: DataTrackGeometryReport;
}

export interface GatReport {
    name: string;
    date: string;
    autoCommand: string;
    // Hash of the master password; 0x42E0 (17120) is "PASSWORD", the default.
    password: number;
}

/**
 * The parameters of a CP/M file system.
 */
export interface CpmReport {
    // Whose BIOS's layout, e.g., "Montezuma Micro".
    format: string;
    reservedTracks: number;
    sectorSize: number;
    skew: number;
    blockSize: number;
    // Including the directory's blocks.
    blockCount: number;
    dirEntryCount: number;
}

/**
 * The parameters of a UCSD Pascal volume.
 */
export interface UcsdPascalReport {
    // Whose port's layout, e.g., "FMG".
    format: string;
    // Cylinder where the volume starts; the cylinders before it are the boot track.
    firstTrack: number;
    // Distance between consecutive logical sectors on a track.
    interleave: number;
    // How far each track's sector order is rotated from the previous track's.
    trackSkew: number;
    // Number of 512-byte blocks in the volume, from the volume header.
    blockCount: number;
}

/**
 * What each model's ROM finds on a floppy's cylinder 0: "loader", "message", or "fill". A model is missing
 * when the disk has no boot sector in that model's density (sector 0 single density for the Model I, sector 1
 * double density for the Model III).
 */
export interface BootPathsReport {
    modelI?: string;
    modelIII?: string;
}

/**
 * The model that "boot" runs a floppy on (see chooseBootModel() in trs80-disk).
 */
export interface BootModelReport {
    // 1, 3, or 4.
    number: number;
    // Whether only the disk's density or a default decided it.
    guessed: boolean;
    // Why, such as "TRSDOS 1.3 is a Model III DOS".
    reason: string;
}

/**
 * One reason that a file system can't be written, from its write gate.
 */
export interface WriteBlockerReport {
    // A short name for the kind of blocker, such as "unknown-dos" or "damage".
    kind: string;
    message: string;
    // Whether --force gets past it.
    forceable: boolean;
}

/**
 * Whether a file system may be written, as the "disk" command decides it without --dos or --force.
 */
export interface WriteReport {
    // "writable", "repair-only" (only a repair may write), or "read-only".
    access: string;
    // TRSDOS family only: the DOS rules that writes follow, such as "LDOS 5". Missing if none apply.
    ruleSet?: string;
    // Why the access isn't "writable", in the order the gate gives them. Empty when it is.
    blockers: WriteBlockerReport[];
}

/**
 * The operating system we decided the floppy has, and the parameters of its file system.
 */
export interface OsReport {
    // Name and version, e.g., "LDOS 5.3".
    name: string;
    // TRSDOS family only, when the boot sector starts a program that isn't the DOS's own, such as
    // "FreHD" or "Big Five BFLOADER". The name above is still the DOS that laid out the disk.
    bootLoader?: string;
    // TRSDOS family only, and Model II TRSDOS (the directory's cylinder).
    dirTrack?: number;
    // Sides the file system uses.
    sideCount: number;
    sectorsPerTrack: number;
    // TRSDOS family only.
    granulesPerTrack?: number;
    sectorsPerGranule?: number;
    dirEntryLength?: number;
    dirEntriesPerSector?: number;
    // TRSDOS family only, exactly one of these:
    gatError?: string;
    gat?: GatReport;
    // TRSDOS family only, for NEWDOS/80 disks and those whose lumps aren't cylinders: the PDRIVE
    // settings, such as "TI=A,TD=E,TC=40,SPT=18,TSR=3,GPL=2,DDSL=17,DDGA=2", and where they came
    // from, "table" (the disk's drive table) or "layout" (worked out from how we decoded it).
    pdrive?: string;
    pdriveSource?: string;
    // CP/M only.
    cpm?: CpmReport;
    // TRSDOS family and CP/M only, exactly one of these: whether the file system may be written, or
    // the exception that deciding it threw.
    write?: WriteReport;
    writeException?: string;
    // UCSD Pascal only.
    ucsdPascal?: UcsdPascalReport;
    // Model II TRSDOS and TRSDOS-II: the name from when the disk was formatted. UCSD Pascal:
    // the volume name. Missing if the disk has none that we could read.
    diskName?: string;
    // Model II TRSDOS only: how the directory cylinder is arranged, "1.x" or "2.0".
    layout?: string;
    // Model II TRSDOS only: directory slots marked in use that we couldn't use, so their files are lost.
    rejectedEntryCount?: number;
    // TRSDOS-II only: number of granules on the disk.
    granuleCount?: number;
    // TRSDOS-II only: names of the subdirectories, such as "SYSTEM/DIR".
    subdirectories?: string[];
    // Xenix tar: archive members that aren't listed as files (directories, symbolic links, devices). Xenix file
    // system: entries that aren't files or directories (devices, FIFOs), plus those of a tar archive after it.
    skippedMemberCount?: number;
}

/**
 * One file on a floppy. The fields after "isHidden" are missing if an exception
 * occurred while reading the file.
 */
export interface FileReport {
    filename: string;
    size: number;
    // Empty if the operating system doesn't record dates. Model II TRSDOS, TRSDOS-II, UCSD
    // Pascal, and Xenix use "DD/MM/YYYY", like TRSDOS, plus " HH:MM" if the system records
    // the time (Xenix times are UTC).
    date: string;
    // Empty on CP/M, which has attributes (in "flags") instead, on MicroDOS, which has the type
    // letter in "flags", and on UCSD Pascal, which has the kind in "flags". Model II TRSDOS has
    // the level, 0 to 7, as a digit. TRSDOS-II has the ATTRIB name of the level. Xenix has the
    // permission bits in octal, such as "0755".
    protection: string;
    // Model II TRSDOS: "S" (system) and "P" (program), with "-" for the ones not set. TRSDOS-II:
    // "P" or "D" (program or data), "F" or "V" (fixed or variable records), then "S" (system flag)
    // or "-". UCSD Pascal: the kind, such as "Code" or "Text". Xenix tar: the type flag
    // character of the archive member, "0" for a regular file. Xenix file system: "1" for another name of a file
    // listed earlier (a hard link), otherwise "0".
    flags: string;
    isSystem: boolean;
    isHidden: boolean;
    // CP/M only.
    user?: number;
    dirEntryCount?: number;
    // TRSDOS family only: track, granule offset, and granule count of each extent. Model II TRSDOS
    // also has them, as cylinder, granule within the cylinder, and granule count.
    extents?: [number, number, number][];
    // CP/M only: allocation blocks.
    blocks?: number[];
    // MicroDOS only: first and last absolute sector, inclusive.
    sectors?: [number, number];
    // MicroDOS only.
    remark?: string;
    // UCSD Pascal only: the file's first block and the block after its last.
    blockRange?: [number, number];
    // TRSDOS-II only: first granule and granule count of each run of the file's block table.
    granuleRuns?: [number, number][];
    // Model II TRSDOS and TRSDOS-II only: logical record length.
    lrl?: number;
    // TRSDOS-II only: the subdirectory file that the entry is in, such as "SYSTEM/DIR".
    subdirectory?: string;
    // TRSDOS-II only: what's wrong with the block tables, if neither could be read.
    blockTableError?: string;
    // Xenix only: the owner's user and group IDs.
    uid?: number;
    gid?: number;
    // Xenix only: the target of a hard link (on a file system, the name the file was listed under first).
    linkName?: string;
    sectorCount?: number;
    missingSectors?: number;
    crcErrorSectors?: number;
    // Problems with the file's directory entries, if any.
    directoryErrors?: string[];
    readSize?: number;
    sha256?: string;
    // Class name of the decoded contents, such as "CmdProgram".
    type?: string;
    description?: string;
    decodeError?: string;
    exception?: string;
}

/**
 * One kind of imaging artifact on a floppy, which findImagingArtifacts() in trs80-base finds:
 * sectors that the imager lost or cut short, or whose CRC a converter made up.
 */
export interface ImagingArtifactReport {
    kind: ImagingArtifactKindJson;
    // The bad or missing sectors that the artifact explains, as cylinder, side, and sector number, in order.
    sectors: [number, number, number][];
}

/**
 * The physical layout of a hard disk.
 */
export interface HardDiskReport {
    cylinderCount: number;
    headCount: number;
    // HDV only: the version byte of the header.
    headerVersion?: number;
    // Xenix and TRSDOS-II only: how the operating system interleaves a track's sectors, 1 for not at all.
    interleave?: number;
}

/**
 * The fields that describe a file system and its files: those of a floppy's report, and of each
 * partition of a hard disk's.
 */
export interface FileSystemReport {
    // Null if no operating system was recognized.
    os?: OsReport | null;
    files?: FileReport[];
}

/**
 * One partition of a hard disk, which holds a file system of its own. The cylinders and heads
 * are physical ones on the disk, counted from 0.
 */
export interface PartitionReport extends FileSystemReport {
    cylinderOffset: number;
    headOffset: number;
    cylinderCount: number;
    headCount: number;
    // Where the partition's sectors are, if it isn't the whole of that block, which can then overlap another's.
    sectorRun?: SectorRunJson;
    // Null if no operating system was recognized.
    os: OsReport | null;
}

/**
 * Everything we could decode from one input file.
 */
export interface DiskReport extends FileSystemReport {
    filename: string;
    size?: number;
    sha256?: string;
    // Class name of the decoded file, such as "DmkFloppyDisk".
    type?: string;
    description?: string;
    decodeError?: string;
    // For floppies only.
    geometry?: GeometryReport;
    // First three bytes of the boot sector, or null if it can't be read.
    bootSectorPrefix?: number[] | null;
    // For floppies only: what the boot sector that each model's ROM reads holds (see BootPaths.ts).
    bootPaths?: BootPathsReport;
    // For floppies only: the model that "boot" runs the disk on, as "info --json" gives it. Missing for a disk
    // that "info" gives no model, such as a Model II, CP/M, or Xenix disk.
    model?: BootModelReport;
    // For floppies only, and missing if there are none.
    imagingArtifacts?: ImagingArtifactReport[];
    // For hard disks only. The top-level "os" and "files" are missing for them, and each partition has its own,
    // except on a Xenix or TRSDOS-II hard disk, which has no partitions and whose file system is at the top level.
    hardDisk?: HardDiskReport;
    partitions?: PartitionReport[];
    exception?: string;
    // Warnings logged while decoding.
    warnings: string[];
}

/**
 * The full output of "info --report".
 */
export interface ReportOutput {
    reportVersion: number;
    tool: {
        version: string;
        gitHash: string;
        buildDate: number;
    };
    reports: DiskReport[];
}

/**
 * Hex SHA-256 of the binary.
 */
function sha256(binary: Uint8Array): string {
    return crypto.createHash("sha256").update(binary).digest("hex");
}

/**
 * Convert an exception to a string for the report.
 */
function exceptionToString(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}

function densityName(density: Density): DensityName {
    return density === Density.SINGLE ? "single" : "double";
}

/**
 * JSON-friendly version of the track geometry.
 */
function reportTrackGeometry(trackGeometry: TrackGeometry): TrackGeometryReport {
    return {
        firstSector: trackGeometry.firstSectorNumber,
        lastSector: trackGeometry.lastSectorNumber,
        sectorSize: trackGeometry.modalSectorSize,
        density: densityName(trackGeometry.modalDensity),
    };
}

/**
 * Fill in the parts of a file's report that don't depend on the operating system: the
 * health of its sectors and what its contents decode as.
 */
function reportFileContents<T extends FloppyDirEntry>(fileSystem: FloppyFileSystem<T>, dirEntry: T,
                                                      report: FileReport): void {

    // Read the contents, noting the health of the sectors.
    const sectorPositions = fileSystem.getFileSectorPositions(dirEntry);
    const {binary, damage} = fileSystem.readFileWithDamage(dirEntry);
    report.sectorCount = sectorPositions.length;
    report.missingSectors = damage.missingSectors.length;
    report.crcErrorSectors = damage.crcErrorSectors.length;
    if (damage.directoryErrors.length > 0) {
        report.directoryErrors = damage.directoryErrors;
    }

    // Decode the contents.
    report.readSize = binary.length;
    report.sha256 = sha256(binary);
    const trs80File = dirEntry instanceof MmsForthBlock ? dirEntry.toTrs80File(binary) :
        decodeTrs80File(binary, { filename: dirEntry.getFilename(".") });
    report.type = trs80File.className;
    report.description = trs80File.getDescription();
    if (trs80File.error !== undefined) {
        report.decodeError = trs80File.error;
    }
}

/**
 * Report on one file within a TRSDOS floppy.
 */
function reportTrsdosFile(trsdos: Trsdos, dirEntry: TrsdosDirEntry): FileReport {
    const report: FileReport = {
        filename: dirEntry.getFilename("/"),
        size: dirEntry.getSize(),
        date: dirEntry.getFullDateString().trim(),
        protection: trsdosProtectionLevelToString(dirEntry.getProtectionLevel(), trsdos.protectionNames),
        flags: dirEntry.getFlagsString(trsdos.protectionNames),
        isSystem: dirEntry.isSystemFile(),
        isHidden: dirEntry.isHidden(),
    };

    try {
        // Follow the chain of directory entries to collect all extents.
        const extents: [number, number, number][] = [];
        let extentEntryCount = 0;
        for (let d: TrsdosDirEntry | undefined = dirEntry; d !== undefined; d = d.nextDirEntry) {
            extentEntryCount += 1;
            for (const extent of d.extents) {
                extents.push([extent.cylinderNumber, extent.granuleOffset, extent.granuleCount]);
            }
        }
        report.dirEntryCount = extentEntryCount;
        report.extents = extents;

        reportFileContents(trsdos, dirEntry, report);
    } catch (e) {
        report.exception = exceptionToString(e);
    }

    return report;
}

/**
 * Report on one file within a CP/M floppy.
 */
function reportCpmFile(cpm: Cpm, file: CpmFile): FileReport {
    const report: FileReport = {
        filename: file.getFilename("."),
        size: file.getSize(),
        date: "",
        protection: "",
        flags: file.getAttributesString(),
        isSystem: file.isSystemFile(),
        isHidden: file.isHidden(),
        user: file.user,
    };

    try {
        report.dirEntryCount = file.extents.length;
        report.blocks = file.getBlocks();

        reportFileContents(cpm, file, report);
    } catch (e) {
        report.exception = exceptionToString(e);
    }

    return report;
}

/**
 * Report on one file within a Percom MicroDOS floppy.
 */
function reportMicroDosFile(microDos: MicroDos, file: MicroDosFile): FileReport {
    const report: FileReport = {
        filename: file.getFilename("."),
        size: file.getSize(),
        date: "",
        protection: "",
        flags: microDosFileTypeToLetter(file.type),
        isSystem: file.isSystemFile(),
        isHidden: file.isHidden(),
        sectors: [file.firstSector, file.lastSector],
        remark: file.remark,
    };

    try {
        reportFileContents(microDos, file, report);
    } catch (e) {
        report.exception = exceptionToString(e);
    }

    return report;
}

/**
 * Report on one file within a UCSD Pascal floppy.
 */
function reportUcsdPascalFile(ucsdPascal: UcsdPascal, file: UcsdPascalFile): FileReport {
    const date = file.getDate();
    const report: FileReport = {
        filename: file.getFilename("."),
        size: file.getSize(),
        date: date === undefined ? "" : formatDate(date, false, false),
        protection: "",
        flags: ucsdPascalFileKindToString(file.kind),
        isSystem: file.isSystemFile(),
        isHidden: file.isHidden(),
        blockRange: [file.firstBlock, file.nextBlock],
    };

    try {
        reportFileContents(ucsdPascal, file, report);
    } catch (e) {
        report.exception = exceptionToString(e);
    }

    return report;
}

/**
 * Report on one file within a Model II TRSDOS floppy.
 */
function reportModelIITrsdosFile(modelIITrsdos: ModelIITrsdos, dirEntry: ModelIITrsdosDirEntry): FileReport {
    const date = dirEntry.getDate();
    const report: FileReport = {
        filename: dirEntry.getFilename("."),
        size: dirEntry.getSize(),
        date: date === undefined ? "" : formatDate(date, false, false),
        protection: dirEntry.protectionLevel.toString(),
        flags: modelIITrsdosFlagsString(dirEntry),
        isSystem: dirEntry.isSystemFile(),
        isHidden: dirEntry.isHidden(),
        extents: dirEntry.extents.map(extent => [extent.cylinder, extent.granule, extent.granuleCount]),
        lrl: dirEntry.lrl,
    };

    try {
        reportFileContents(modelIITrsdos, dirEntry, report);
    } catch (e) {
        report.exception = exceptionToString(e);
    }

    return report;
}

/**
 * Report on one file within a TRSDOS-II floppy.
 */
function reportTrsdosIIFile(trsdosII: TrsdosII, file: TrsdosIIFile): FileReport {
    const date = file.getDate();
    const report: FileReport = {
        filename: file.getFilename("."),
        size: file.getSize(),
        date: date === undefined ? "" : formatDate(date, false, true),
        protection: trsdosIIProtectionLevelToString(file.getProtectionLevel()),
        flags: trsdosIIFlagsString(file),
        isSystem: file.isSystemFile(),
        isHidden: file.isHidden(),
        granuleRuns: file.extents.map(extent => [extent.startGranule, extent.count]),
        lrl: file.lrl,
        subdirectory: file.subdirectory,
    };
    if (file.blockTableError !== undefined) {
        report.blockTableError = file.blockTableError;
    }

    try {
        reportFileContents(trsdosII, file, report);
    } catch (e) {
        report.exception = exceptionToString(e);
    }

    return report;
}

/**
 * Report on one file of an MNFS floppy. The date is the modified time, in the style of the tool's listing, and
 * the flags are the attribute letters (see mnfsAttributesString()). MNFS has no protection levels.
 */
function reportMnfsFile(mnfs: Mnfs, file: MnfsEntry): FileReport {
    const report: FileReport = {
        filename: file.getFilename("."),
        size: file.getSize(),
        date: mnfsTimeToListingString(file.modified),
        protection: "",
        flags: mnfsAttributesString(file),
        isSystem: file.isSystemFile(),
        isHidden: file.isHidden(),
    };

    try {
        reportFileContents(mnfs, file, report);
    } catch (e) {
        report.exception = exceptionToString(e);
    }

    return report;
}

/**
 * Report on one member of a Xenix tar floppy.
 */
function reportXenixTarFile(xenixTar: XenixTar, file: XenixTarFile): FileReport {
    const date = file.getDate();
    const report: FileReport = {
        filename: file.getFilename("."),
        size: file.getSize(),
        // Unix times are real points in time, so report them in UTC.
        date: date === undefined ? "" : formatDate(date, true, true),
        protection: xenixTarModeString(file),
        flags: xenixTarTypeLetter(file),
        isSystem: file.isSystemFile(),
        isHidden: file.isHidden(),
        uid: file.uid,
        gid: file.gid,
    };
    if (file.linkName !== "") {
        report.linkName = file.linkName;
    }

    try {
        reportFileContents(xenixTar, file, report);
    } catch (e) {
        report.exception = exceptionToString(e);
    }

    return report;
}

/**
 * Report on one file of a Xenix file system floppy.
 */
function reportXenixFsFile(xenix: XenixFs, file: XenixFsFile): FileReport {
    const date = file.getDate();
    const report: FileReport = {
        filename: file.getFilename("."),
        size: file.getSize(),
        // Unix times are real points in time, so report them in UTC.
        date: date === undefined ? "" : formatDate(date, true, true),
        protection: xenixFsModeString(file),
        flags: xenixFsTypeLetter(file),
        isSystem: file.isSystemFile(),
        isHidden: file.isHidden(),
        uid: file.inode.uid,
        gid: file.inode.gid,
    };
    if (file.linkName !== "") {
        report.linkName = file.linkName;
    }

    try {
        reportFileContents(xenix, file, report);
    } catch (e) {
        report.exception = exceptionToString(e);
    }

    return report;
}

/**
 * Report on the file system of the floppy.
 */
function reportFloppy(disk: FloppyDisk, report: Omit<DiskReport, "warnings">): void {
    const geometry = disk.getGeometry();
    report.geometry = {
        cylinderCount: geometry.cylinderCount,
        sideCount: geometry.sideCount,
        bootTrack: geometry.bootTrack === undefined ? null : reportTrackGeometry(geometry.bootTrack),
        dataTrack: {
            sectorSpan: geometry.modalDataSectorSpan,
            sectorSize: geometry.modalDataSectorSize,
            density: densityName(geometry.modalDataDensity),
        },
    };

    // Boot sector, whose third byte is the directory track on most DOSes. Null if there's no boot track.
    const bootSector = geometry.bootTrack === undefined
        ? undefined
        : disk.readSector(geometry.bootTrack.firstSectorPosition());
    report.bootSectorPrefix = bootSector === undefined
        ? null
        : Array.from(bootSector.data.subarray(0, 3));

    const bootPaths = findBootPaths(disk);
    report.bootPaths = {
        ...(bootPaths.modelI === undefined ? {} : {modelI: bootPathKindToString(bootPaths.modelI.kind)}),
        ...(bootPaths.modelIII === undefined ? {} : {modelIII: bootPathKindToString(bootPaths.modelIII.kind)}),
    };

    const artifacts = findImagingArtifacts(disk);
    if (artifacts.length > 0) {
        report.imagingArtifacts = artifacts.map(artifact => ({
            kind: imagingArtifactKindToJson(artifact.kind),
            sectors: artifact.sectors.map(position =>
                [position.cylinderNumber, position.side, position.sectorNumber] as [number, number, number]),
        }));
    }

    // A blank CP/M disk isn't reported, since it has no files, but it's still CP/M to "info", which shows no model.
    const fileSystem = reportFloppyFileSystem(disk, report) ?? decodeBlankCpm(disk);
    const choice = chooseInfoBootModel(fileSystem, disk);
    if (choice !== undefined) {
        report.model = {number: choice.model, guessed: choice.guessed, reason: choice.reason};
    }
}

/**
 * Report on the file system of the floppy, trying them in the order of decodeFloppyFileSystem(), except for a
 * CP/M disk with a blank directory.
 *
 * @returns the file system reported, or undefined if none was recognized.
 */
function reportFloppyFileSystem(disk: FloppyDisk, report: Omit<DiskReport, "warnings">):
    KnownFloppyFileSystem | undefined {

    // In the order of decodeFloppyFileSystem().
    const mnfs = decodeMnfs(disk);
    if (mnfs !== undefined) {
        reportMnfs(mnfs, report);
        return mnfs;
    }

    const trsdosII = decodeTrsdosII(disk);
    if (trsdosII !== undefined) {
        reportTrsdosII(trsdosII, report);
        return trsdosII;
    }

    const modelIITrsdos = decodeModelIITrsdos(disk);
    if (modelIITrsdos !== undefined) {
        reportModelIITrsdos(modelIITrsdos, report);
        return modelIITrsdos;
    }

    const trsdos = decodeTrsdos(disk);
    if (trsdos !== undefined) {
        reportTrsdos(trsdos, report);
        return trsdos;
    }

    const cpm = decodeCpm(disk);
    if (cpm !== undefined) {
        reportCpm(cpm, report);
        return cpm;
    }

    // Before tar, as in decodeFloppyFileSystem(): a file system disk can have a stale tar header.
    const xenixFs = decodeXenixFs(disk);
    if (xenixFs !== undefined) {
        reportXenixFs(xenixFs, report);
        return xenixFs;
    }

    const xenixTar = decodeXenixTar(disk);
    if (xenixTar !== undefined) {
        reportXenixTar(xenixTar, report);
        return xenixTar;
    }

    const microDos = decodeMicroDos(disk);
    if (microDos !== undefined) {
        reportMicroDos(microDos, report);
        return microDos;
    }

    const ucsdPascal = decodeUcsdPascal(disk);
    if (ucsdPascal !== undefined) {
        reportUcsdPascal(ucsdPascal, report);
        return ucsdPascal;
    }

    const mmsForth = decodeMmsForth(disk);
    if (mmsForth !== undefined) {
        reportMmsForth(mmsForth, report);
        return mmsForth;
    }

    // A disk that only has an MNFS backup superblock, which an older volume may have left.
    const staleMnfs = decodeMnfs(disk, true);
    if (staleMnfs !== undefined) {
        reportMnfs(staleMnfs, report);
        return staleMnfs;
    }

    const bootTrackDos = decodeBootTrackDos(disk);
    if (bootTrackDos !== undefined) {
        reportBootTrackDos(bootTrackDos, report);
        return bootTrackDos;
    }

    report.os = null;
    return undefined;
}

/**
 * Report on a TRSDOS-family file system, on a floppy or in a partition of a hard disk.
 */
function reportTrsdos(trsdos: Trsdos, report: FileSystemReport): void {
    const os: OsReport = {
        name: trsdos.nameAndVersion,
        dirTrack: trsdos.dirLumpNumber,
        sideCount: trsdos.allocationSides,
        sectorsPerTrack: trsdos.geometry.modalDataSectorSpan,
        granulesPerTrack: trsdos.granulesPerLump,
        sectorsPerGranule: trsdos.sectorsPerGranule,
        dirEntryLength: trsdos.dirEntryLength,
        dirEntriesPerSector: trsdos.dirEntriesPerSector,
    };
    if (trsdos.bootLoader !== undefined) {
        os.bootLoader = bootLoaderNameToString(trsdos.bootLoader);
    }
    report.os = os;

    const gatInfo = trsdos.getGatInfo();
    if (typeof gatInfo === "string") {
        os.gatError = gatInfo;
    } else {
        os.gat = {
            name: gatInfo.name,
            date: gatInfo.date,
            autoCommand: gatInfo.autoCommand,
            password: gatInfo.password,
        };
    }

    const pdriveSettings = trsdos.getPdriveSettings();
    if (pdriveSettings !== undefined) {
        os.pdrive = pdriveSettingsToString(pdriveSettings);
        os.pdriveSource = pdriveSourceToString(pdriveSettings.source);
    }

    report.files = trsdos.getDirEntries(true).map(dirEntry => reportTrsdosFile(trsdos, dirEntry));

    // Last, so that an exception here leaves the rest of the report.
    try {
        const gate = evaluateTrsdosWriteGate(trsdos);
        os.write = makeWriteReport(gate.access, gate.blockers, trsdosWriteBlockerKindToString, gate.ruleSet);
    } catch (e) {
        os.writeException = exceptionToString(e);
    }
}

/**
 * A write gate's verdict as a report. The TRSDOS family's gate and CP/M's give the access and blockers in the
 * same form, each with its own kinds of blocker.
 *
 * @param access the access the gate gives.
 * @param blockers the gate's blockers, in its order.
 * @param kindToString the name of one of the gate's kinds of blocker.
 * @param ruleSet the DOS rules that writes follow (TRSDOS family only), or undefined if none apply.
 */
function makeWriteReport<K>(access: TrsdosWriteAccess,
                            blockers: readonly {kind: K, message: string, forceable: boolean}[],
                            kindToString: (kind: K) => string,
                            ruleSet: TrsdosRuleSet | undefined): WriteReport {

    return {
        access: trsdosWriteAccessToString(access),
        ...(ruleSet === undefined ? {} : {ruleSet: trsdosRuleSetToString(ruleSet)}),
        blockers: blockers.map(blocker => ({
            kind: kindToString(blocker.kind),
            message: blocker.message,
            forceable: blocker.forceable,
        })),
    };
}

/**
 * Report on a CP/M file system.
 */
function reportCpm(cpm: Cpm, report: Omit<DiskReport, "warnings">): void {
    const os: OsReport = {
        name: cpm.nameAndVersion,
        sideCount: cpm.allocationSides,
        sectorsPerTrack: cpm.sectorsPerTrack,
        cpm: {
            format: cpm.format.name,
            reservedTracks: cpm.reservedTrackCount,
            sectorSize: cpm.sectorSize,
            skew: cpm.format.skew,
            blockSize: cpm.format.blockSize,
            blockCount: cpm.blockCount,
            dirEntryCount: cpm.dirEntryCount,
        },
    };
    report.os = os;

    report.files = cpm.getDirEntries(true).map(file => reportCpmFile(cpm, file));

    // Last, so that an exception here leaves the rest of the report. The gate wants whole records, as the
    // "disk" command gives it, and our decoding clips text files.
    try {
        const gate = evaluateCpmWriteGate(decodeCpmWithLayout(cpm.disk, cpm, true));
        os.write = makeWriteReport(gate.access, gate.blockers, cpmWriteBlockerKindToString, undefined);
    } catch (e) {
        os.writeException = exceptionToString(e);
    }
}

/**
 * Report on a Percom MicroDOS file system.
 */
function reportMicroDos(microDos: MicroDos, report: Omit<DiskReport, "warnings">): void {
    report.os = {
        name: microDos.nameAndVersion,
        sideCount: 1,
        sectorsPerTrack: microDosSectorsPerTrack(microDos.layout),
    };

    report.files = microDos.getDirEntries(true).map(file => reportMicroDosFile(microDos, file));
}

/**
 * Report on a DOS that we know only from its boot track, which has no files that we can read.
 */
function reportBootTrackDos(bootTrackDos: BootTrackDos, report: Omit<DiskReport, "warnings">): void {
    report.os = {
        name: bootTrackDos.nameAndVersion,
        sideCount: bootTrackDos.sideCount,
        sectorsPerTrack: bootTrackDos.sectorsPerTrack,
    };

    report.files = [];
}

/**
 * Report on a UCSD Pascal file system.
 */
function reportUcsdPascal(ucsdPascal: UcsdPascal, report: Omit<DiskReport, "warnings">): void {
    report.os = {
        name: ucsdPascal.nameAndVersion,
        sideCount: 1,
        sectorsPerTrack: ucsdPascal.format.sectorsPerTrack,
        diskName: ucsdPascal.volumeName,
        ucsdPascal: {
            format: ucsdPascal.format.name,
            firstTrack: ucsdPascal.format.firstTrack,
            interleave: ucsdPascal.format.interleave,
            trackSkew: ucsdPascal.format.trackSkew,
            blockCount: ucsdPascal.blockCount,
        },
    };

    report.files = ucsdPascal.getDirEntries(true).map(file => reportUcsdPascalFile(ucsdPascal, file));
}

/**
 * Report on an MMSFORTH disk, with a file for each block in use.
 */
function reportMmsForth(mmsForth: MmsForth, report: Omit<DiskReport, "warnings">): void {
    report.os = {
        name: mmsForth.nameAndVersion,
        sideCount: 1,
        sectorsPerTrack: mmsForth.layout.sectorsPerTrack,
    };

    report.files = mmsForth.getDirEntries(true).map(block => {
        const fileReport: FileReport = {
            filename: block.getFilename("."),
            size: block.getSize(),
            date: "",
            protection: "",
            flags: "",
            isSystem: block.isSystemFile(),
            isHidden: block.isHidden(),
            blockRange: [block.blockNumber, block.blockNumber + 1],
        };
        try {
            reportFileContents(mmsForth, block, fileReport);
        } catch (e) {
            fileReport.exception = exceptionToString(e);
        }
        return fileReport;
    });
}

/**
 * Report on a Model II TRSDOS file system.
 */
function reportModelIITrsdos(modelIITrsdos: ModelIITrsdos, report: Omit<DiskReport, "warnings">): void {
    const geometry = modelIITrsdos.disk.getGeometry();
    const os: OsReport = {
        name: modelIITrsdos.nameAndVersion,
        dirTrack: modelIITrsdos.dirCylinder,
        sideCount: geometry.sideCount,
        sectorsPerTrack: geometry.modalDataSectorSpan,
        layout: modelIITrsdosLayoutToString(modelIITrsdos.layout),
        rejectedEntryCount: modelIITrsdos.rejectedEntryCount,
    };
    if (modelIITrsdos.diskName !== undefined) {
        os.diskName = modelIITrsdos.diskName;
    }
    report.os = os;

    report.files = modelIITrsdos.getDirEntries(true).map(file => reportModelIITrsdosFile(modelIITrsdos, file));
}

/**
 * Report on a TRSDOS-II file system.
 */
function reportTrsdosII(trsdosII: TrsdosII, report: Omit<DiskReport, "warnings">): void {
    const geometry = trsdosII.disk.getGeometry();
    report.os = {
        name: trsdosII.nameAndVersion,
        sideCount: trsdosII.sideCount,
        sectorsPerTrack: geometry.modalDataSectorSpan,
        diskName: trsdosII.diskName,
        granuleCount: trsdosII.granuleCount,
        subdirectories: trsdosII.subdirectories,
    };

    report.files = trsdosII.getDirEntries(true).map(file => reportTrsdosIIFile(trsdosII, file));
}

/**
 * Report on a Xenix tar file system.
 */
function reportXenixTar(xenixTar: XenixTar, report: Omit<DiskReport, "warnings">): void {
    const geometry = xenixTar.disk.getGeometry();
    report.os = {
        name: xenixTar.nameAndVersion,
        sideCount: geometry.sideCount,
        sectorsPerTrack: geometry.modalDataSectorSpan,
        skippedMemberCount: xenixTar.skippedMemberCount,
    };

    report.files = xenixTar.getDirEntries(true).map(file => reportXenixTarFile(xenixTar, file));
}

/**
 * Report on a Xenix file system.
 */
function reportXenixFs(xenix: XenixFs, report: Omit<DiskReport, "warnings">): void {
    report.os = {
        name: xenix.nameAndVersion,
        // On a hard disk, its heads.
        sideCount: xenix.sideCount ?? xenix.disk.getGeometry().sideCount,
        sectorsPerTrack: xenix.disk.getGeometry().modalDataSectorSpan,
        skippedMemberCount: xenix.skippedCount + (xenix.trailingArchive?.skippedMemberCount ?? 0),
    };

    // The file system's files, then the members of a tar archive after it.
    const archive = xenix.trailingArchive;
    report.files = [
        ...xenix.files.map(file => reportXenixFsFile(xenix, file)),
        ...(archive?.getDirEntries(true) ?? []).map(file => reportXenixTarFile(archive!, file)),
    ];
}

/**
 * Report on an MNFS file system.
 */
function reportMnfs(mnfs: Mnfs, report: Omit<DiskReport, "warnings">): void {
    const geometry = mnfs.disk.getGeometry();
    report.os = {
        name: mnfs.nameAndVersion,
        sideCount: geometry.sideCount,
        sectorsPerTrack: geometry.modalDataSectorSpan,
    };

    report.files = mnfs.getDirEntries(true).map(file => reportMnfsFile(mnfs, file));
}

/**
 * Report on a hard disk: its geometry, and the file system of each partition we can read.
 */
function reportHardDisk(disk: Trs80HardDisk, report: Omit<DiskReport, "warnings">): void {
    const geometry = disk.getGeometry();
    report.hardDisk = {
        cylinderCount: geometry.cylinderCount,
        headCount: geometry.headCount,
        headerVersion: disk.headerVersion,
    };

    const partitions = findHardDiskPartitions(disk);
    warnIfShortHardDisk(disk, partitions);
    report.partitions = partitions.map(({partition, trsdos}) => {
        const partitionReport: PartitionReport = {
            cylinderOffset: partition.cylinderOffset,
            headOffset: partition.headOffset,
            cylinderCount: partition.cylinderCount,
            headCount: partition.headCount,
            ...sectorRunToJson(partition),
            os: null,
        };
        reportTrsdos(trsdos, partitionReport);
        return partitionReport;
    });
}

/**
 * Report on a raw hard disk (Xenix or TRSDOS-II): its geometry and interleave, and the file system that fills it.
 */
function reportRawHardDisk(disk: RawHardDisk, report: Omit<DiskReport, "warnings">): void {
    const geometry = disk.getGeometry();
    report.hardDisk = {
        cylinderCount: geometry.cylinderCount,
        headCount: geometry.headCount,
        interleave: disk.interleave,
    };
    report.os = null;
    const fileSystem = disk.fileSystem;
    if (fileSystem instanceof XenixFs) {
        reportXenixFs(fileSystem, report);
    } else if (fileSystem instanceof TrsdosII) {
        reportTrsdosII(fileSystem, report);
    }
}

/**
 * Generate a JSON-friendly report of everything we can decode from the file.
 * Never throws; exceptions are recorded in the report.
 */
function reportFile(filename: string): DiskReport {
    const report: Omit<DiskReport, "warnings"> = { filename };

    // Capture warnings into the report, and send everything else to stderr so
    // that stdout stays valid JSON.
    const warnings: string[] = [];
    const savedSinks = MAIN_SINK.delegatedSinks.splice(0);
    MAIN_SINK.delegatedSinks.push((level, message) => {
        if (level === LogLevel.WARN) {
            warnings.push(message);
        } else {
            console.error(message);
        }
    });

    try {
        // The size and hash are of the file inside a ".gz", so that compressing an image doesn't change its
        // report. If the ".gz" isn't valid gzip, they're of the file, and decoding it reports the error.
        let binary: Uint8Array = fs.readFileSync(filename);
        let decodeName = filename;
        try {
            const uncompressed = uncompressFile(filename, binary);
            binary = uncompressed.bytes;
            decodeName = uncompressed.name;
        } catch (e) {
            // decodeTrs80File() fails the same way, and says so.
        }
        report.size = binary.length;
        report.sha256 = sha256(binary);

        const trs80File = decodeTrs80File(binary, { filename: decodeName });
        report.type = trs80File.className;
        report.description = trs80File.getDescription();
        if (trs80File.error !== undefined) {
            report.decodeError = trs80File.error;
        }

        if (isFloppy(trs80File)) {
            reportFloppy(trs80File, report);
        } else if (isHardDisk(trs80File)) {
            reportHardDisk(trs80File, report);
        } else if (trs80File instanceof RawHardDisk) {
            reportRawHardDisk(trs80File, report);
        }
    } catch (e) {
        report.exception = exceptionToString(e);
    } finally {
        MAIN_SINK.delegatedSinks.splice(0, Infinity, ...savedSinks);
    }

    return { ...report, warnings };
}

/**
 * Handle the "info --report" command. Writes a JSON object to stdout.
 */
export function infoJson(infiles: string[]): void {
    const output: ReportOutput = {
        reportVersion: REPORT_VERSION,
        tool: {
            version,
            gitHash: BUILD_GIT_HASH,
            buildDate: BUILD_DATE,
        },
        reports: infiles.map(reportFile),
    };

    console.log(JSON.stringify(output, undefined, 2));
}
