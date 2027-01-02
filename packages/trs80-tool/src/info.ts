import * as fs from "fs";
import * as path from "path";
import {exceptionToString, hostFileError, jsonDate, pluralizeWithCount} from "./utils.js";
import {infoJson} from "./report.js";
import {pagerYield} from "./pager.js";
import {decodeNamedCpmFormat, warnIfShortHardDisk, WavInputFile} from "./InputFile.js";
import {AudioFile, Decoder, readWavFile, Tape, WAV_INFO_TAGS} from "trs80-cassette";
import {
    bootLoaderNameToString, type BootPath, bootPathKindToString, bootPathModels, type BootPaths, findBootPaths, Cpm, type CpmVerifiedLayout, decodeFloppyFileSystem, describeCpmWithPreset, decodeTrs80File, densityToString, type FloppyDisk, type KnownFloppyFileSystem, findHardDiskPartitions, getFloppyDetails, isFloppy,
    identifyTrsdosRuleSet, isHardDisk, knownTrsdosPassword, MicroDos, trsdosHasCreatedAndModifiedBits,
    TrsdosProtectionLevel, trsdosProtectionLevelToString,
    modelIITrsdosLayoutToString, ModelIITrsdos, type PdriveSettings, pdriveSettingsToString, pdriveSourceToString, TrackGeometry, Trs80Floppy, Trs80HardDisk, Trsdos, TrsdosII,
    MmsForth, UcsdPascal, uncompressFile, XenixTar, XenixFs, RawHardDisk, RawHardDiskFormat, getRawHardDiskDetails, Mnfs, MnfsEntryType, identifyMnfs, MnfsIdentifyKind, isMnfsBootable, mnfsSuperblockUsedToString, dosFamilyToString, BootTrackDos, bootTrackDosKindToString, CMD_CHUNK_TYPE_NAME, type CmdProgram, getCmdLoadMap} from "trs80-base";
import {type BootModel, chooseInfoBootModel} from "trs80-disk";
import {assertNever, toHexByte, toHexWord} from "z80-base";
import {
    captureLogs, type ContentType, contentTypeOf, floppyFormatOf, type FloppyFormat, type InfileJson,
    infileErrorJson, printInfilesJson, type SectorRunJson, sectorRunToJson, sha256,
} from "./json.js";

/**
 * Return the metadata from the audio file as pairs of the tag's name (its nice name if we know it)
 * and its value.
 */
function getWavFileMetadataEntries(wavFile: AudioFile): [string, string][] {
    const entries: [string, string][] = [];

    for (const [key, value] of wavFile.metadata.entries()) {
        const niceKey = WAV_INFO_TAGS.get(key);
        entries.push([niceKey ?? key, value]);
    }

    return entries;
}

/**
 * What may be wrong with the programs on a tape even though they decoded, each with the program's name as "dir"
 * lists it, without its extension.
 *
 * @param tape the decoded tape.
 */
function tapeWarnings(tape: Tape): string[] {
    return tape.programs.flatMap(program => {
        const warning = new WavInputFile(program).getWarning();
        return warning === undefined ? [] : [program.getPseudoFilename() + ": " + warning];
    });
}

/**
 * Return a list of strings for the metata from the audio file.
 */
function getWavFileMetadata(wavFile: AudioFile): string[] {
    return getWavFileMetadataEntries(wavFile).map(([key, value]) => `${key}: ${value}`);
}

/**
 * What to add to the description of a floppy with no file system that we read, when it's an MNFS disk that we
 * don't open: one of another revision of the format, or one whose format didn't finish. Otherwise an empty string.
 *
 * @param floppy the decoded floppy image.
 */
function unreadMnfsNote(floppy: FloppyDisk): string {
    const identification = identifyMnfs(floppy);
    switch (identification.kind) {
        case MnfsIdentifyKind.REFUSED:
            return ", MNFS of a revision we can't read (" + (identification.reason ?? "unknown") + ")";
        case MnfsIdentifyKind.UNFINISHED:
            return ", MNFS whose format didn't finish";
        case MnfsIdentifyKind.NONE:
        case MnfsIdentifyKind.PRIMARY:
        case MnfsIdentifyKind.BACKUP:
        case MnfsIdentifyKind.FOREIGN_BACKUP:
            return "";
        default:
            assertNever(identification.kind);
    }
}

/**
 * The detail lines that "info --verbose" shows for a floppy, as "label: value".
 *
 * @param floppy the decoded floppy image.
 * @param fileSystem the DOS on the floppy, or undefined if none was recognized.
 */
export function floppyDetailLines(floppy: FloppyDisk, fileSystem: KnownFloppyFileSystem | undefined): string[] {
    return getFloppyDetails(floppy, fileSystem).map(detail => detail.label + ": " + detail.value);
}

/**
 * Decode the file system of a floppy for "info", with the CP/M layout that the user named if they did.
 *
 * @param floppy the decoded floppy image.
 * @param cpmFormat the layout named with --cpm-format, or undefined to detect it.
 * @throws ToolError if the image can't hold the named layout.
 */
function decodeInfoFileSystem(floppy: FloppyDisk, cpmFormat: CpmVerifiedLayout | undefined):
    KnownFloppyFileSystem | undefined {

    return cpmFormat === undefined ? decodeFloppyFileSystem(floppy) : decodeNamedCpmFormat(floppy, cpmFormat, false);
}

/**
 * Lines that say what a CMD program loads, for "info --verbose".
 *
 * @param program the program.
 * @param fileSize the size of its file in bytes.
 */
export function cmdProgramDetailLines(program: CmdProgram, fileSize: number): string[] {
    const map = getCmdLoadMap(program);
    const lines = [
        "Entry point: " + (map.entryPointAddress === undefined ? "None" : "0x" + toHexWord(map.entryPointAddress)),
    ];

    for (const {address, length} of map.loadRanges) {
        lines.push("Loads 0x" + toHexWord(address) + (length === 1 ? "" : "-0x" + toHexWord(address + length - 1)) +
            " (" + pluralizeWithCount(length, "byte") + ")");
    }

    lines.push("Records: " + [...map.recordCounts].map(([type, count]) =>
        count + " " + (CMD_CHUNK_TYPE_NAME.get(type) ?? "type 0x" + toHexByte(type))).join(", "));

    if (program.errorOffset !== undefined) {
        lines.push("Error in the record at offset " + program.errorOffset);
    }
    const bytesAfterEnd = fileSize - map.endOffset;
    if (bytesAfterEnd > 0) {
        lines.push(pluralizeWithCount(bytesAfterEnd, "byte") + " after the end of the program");
    }
    return lines;
}

/**
 * Print one-line string description of the input file, and more if verbose.
 *
 * @param cpmFormat the CP/M layout to read floppies with (--cpm-format), or undefined to detect it.
 */
function printInfoForFile(inFilename: string, verbose: boolean, cpmFormat: CpmVerifiedLayout | undefined): void {
    let description: string;
    const verboseLines: string[] = [];
    // One line for each partition of a hard disk, shown whether verbose or not.
    const partitionLines: string[] = [];
    let buffer;
    try {
        buffer = fs.readFileSync(inFilename);
    } catch (e: any) {
        console.log(inFilename + ": Can't open file: " + e.message);
        return;
    }

    // A ".gz" file is shown as the file inside it, decoded by the rest of its name.
    let filename: string;
    try {
        const uncompressed = uncompressFile(inFilename, buffer);
        filename = uncompressed.name;
        buffer = uncompressed.bytes;
    } catch (e: any) {
        console.log(inFilename + ": Can't open file: " + e.message);
        return;
    }
    const {base, ext} = path.parse(filename);

    if (ext.toLowerCase() == ".wav") {
        // Parse a cassette WAV file.
        const wavFile = readWavFile(buffer);
        if (verbose) {
            verboseLines.push(...getWavFileMetadata(wavFile));
        }
        const tape = new Tape(base, wavFile);
        const decoder = new Decoder(tape);
        decoder.decode();
        description = "Audio file with " + pluralizeWithCount(tape.programs.length, "file");
        const warnings = tapeWarnings(tape);
        if (warnings.length > 0) {
            description += " (" + warnings.join("; ") + ")";
        }
    } else {
        try {
            const trs80File = decodeTrs80File(buffer, { filename });
            description = trs80File.getDescription();
            if (verbose && trs80File.className === "CmdProgram") {
                // Even with an error, since what comes before it can be read.
                verboseLines.push(...cmdProgramDetailLines(trs80File, buffer.length));
            }
            if (trs80File.error !== undefined) {
                description += " (" + trs80File.error + ")";
            } else {
                const GENERATE_BITCELLS_JS = false;
                if (GENERATE_BITCELLS_JS && trs80File.className === "ScpFloppyDisk") {
                    const bitcells = trs80File.tracks[1].revs[0].bitcells;
                    const parts: string[] = [];
                    parts.push("const bitcells = [\n");
                    for (const bitcell of bitcells) {
                        parts.push("    " + bitcell + ",\n");
                    }
                    parts.push("];\n");
                    fs.writeFileSync("bitcells/bitcells.js", parts.join(""));
                }

                if (isFloppy(trs80File)) {
                    const fileSystem = decodeInfoFileSystem(trs80File, cpmFormat);
                    if (fileSystem !== undefined) {
                        // A CP/M disk with a verified layout shows its preset's name, which is how users learn it.
                        const name = fileSystem instanceof Cpm ? describeCpmWithPreset(fileSystem) :
                            fileSystem.nameAndVersion;
                        // Users don't care about system files.
                        description += ", " + name +
                            " with " + pluralizeWithCount(fileSystem.getDirEntries(false).length, "file");
                        if (fileSystem instanceof Trsdos && fileSystem.bootLoader !== undefined) {
                            description += ", boots " + bootLoaderNameToString(fileSystem.bootLoader);
                        }
                    } else {
                        description += unreadMnfsNote(trs80File);
                    }

                    if (verbose) {
                        verboseLines.push(...floppyDetailLines(trs80File, fileSystem));
                    }
                } else if (isHardDisk(trs80File)) {
                    // Users don't care about system files, but do care about each partition.
                    const partitions = findHardDiskPartitions(trs80File);
                    warnIfShortHardDisk(trs80File, partitions, path.basename(inFilename));
                    partitions.forEach(({partition, trsdos, diskName}, index) => {
                        const fileCount = pluralizeWithCount(trsdos.getDirEntries(false).length, "file");
                        partitionLines.push(`partition ${index + 1} (${partition.describeLocation()}): ` +
                            [diskName, trsdos.nameAndVersion, fileCount].filter(part => part !== "").join(", "));
                    });
                } else if (trs80File instanceof RawHardDisk) {
                    // Users don't care about system files.
                    const fileSystem = trs80File.fileSystem;
                    description += fileSystem === undefined ? ", no file system found" :
                        ", " + fileSystem.nameAndVersion + " with " +
                        pluralizeWithCount(fileSystem.getDirEntries(false).length, "file");
                    if (verbose) {
                        verboseLines.push(...getRawHardDiskDetails(trs80File).map(detail =>
                            detail.label + ": " + detail.value));
                    }
                }
            }
            const warning = trs80File.getWarning();
            if (warning !== undefined) {
                description += " (" + warning + ")";
            }
        } catch (e: any) {
            if ("message" in e) {
                description = "Error (" + e.message + ")";
            } else {
                description = "Unknown error during decoding";
            }
        }
    }

    console.log(inFilename + ": " + description);
    for (const line of partitionLines) {
        console.log("    " + line);
    }
    for (const line of verboseLines) {
        console.log("    " + line);
    }
}

/**
 * The geometry of one track, for "info --json --verbose".
 */
export interface TrackGeometryInfoJson {
    /** The lowest sector number on the track. */
    firstSector: number;
    /** The highest sector number on the track. */
    lastSector: number;
    /** "single" or "double": the most common density of the track's sectors. */
    density: string;
    /** The most common sector size in bytes. */
    sectorSize: number;
}

/**
 * The geometry of the floppy, for "info --json --verbose".
 */
export interface GeometryInfoJson {
    /** Number of cylinders. */
    cylinderCount: number;
    /** Number of sides, 1 or 2. */
    sideCount: number;
    /** Cylinder 0, side 0, which is often formatted differently from the rest of the disk. Null if nothing on it could be read. */
    bootTrack: TrackGeometryInfoJson | null;
    /** The most common values across the side 0 tracks other than the boot track. Individual tracks can differ. */
    dataTrack: {
        /** Sectors from the first sector number to the last. */
        sectorSpan: number;
        /** "single" or "double". */
        density: string;
        /** Sector size in bytes. */
        sectorSize: number;
    };
    /** Whether every track has the same layout as the boot track. */
    homogeneous: boolean;
}

/**
 * Details of a TRSDOS (not Model II) file system, for "info --json --verbose".
 */
export interface TrsdosInfoJson {
    /** The disk name from the allocation table. Missing if the table couldn't be read. */
    diskName?: string;
    /** The disk date from the allocation table, as the DOS wrote it. Missing if the table couldn't be read. */
    diskDate?: string;
    /** The command that runs at boot. Empty if none. Missing if the table couldn't be read. */
    autoCommand?: string;
    /**
     * The hash of the master password, by the hash of the disk's layout: "PASSWORD", the default, is 17120
     * (0x42E0), except on TRSDOS 1.3, which has its own hash (36819, 0x8FD3). Missing if the table couldn't be read.
     */
    gatPassword?: number;
    /**
     * The master password, if its hash is one we can name: "" for none, or "PASSWORD". Missing if it's another
     * password, or the table couldn't be read.
     */
    gatPasswordText?: string;
    /** What's wrong with the allocation table, if it couldn't be read. */
    gatError?: string;
    /** Number of sides that the file system uses; less than the floppy's if it only uses side 0. */
    allocationSides: number;
    /** The number of the lump (see lumpTerm) that holds the directory. */
    dirLump: number;
    /** What the DOS calls a lump: "cylinder" or "track". */
    lumpTerm: string;
    /** Sectors per granule. */
    sectorsPerGranule: number;
    /** Granules per lump. */
    granulesPerLump: number;
    /**
     * The names that the disk's DOS gives the eight protection levels, 0 to 7, as "dir --json" names a file's
     * level: "FULL", "EXEC", "READ", "WRITE" or "UPDATE", "RENAME", "KILL" or "REMOVE", "UNUSED" for the level
     * the DOS doesn't use, and "NO_ACCESS".
     */
    protectionNames: string[];
    /**
     * Whether bits 7 and 6 of a directory entry's byte 1 (entryByte1 in "dir --json") are the DOS's "CREATEd"
     * and "modified since the last backup" (MOD) flags: on the LDOS line (LDOS 5, TRSDOS 6, LS-DOS 6, and
     * DOSPLUS IV), by the DOS that the disk names.
     */
    createdAndModifiedBits: boolean;
    /**
     * The NEWDOS/80 PDRIVE settings for the disk, if it's NEWDOS/80's or its lumps aren't cylinders:
     * from its drive table if it has one, else worked out from its layout.
     */
    pdrive?: PdriveInfoJson;
}

/**
 * NEWDOS/80 PDRIVE settings, for "info --json --verbose": the fields of {@link PdriveSettings},
 * with the source as a string, plus the line as PDRIVE takes it.
 */
export type PdriveInfoJson = Omit<PdriveSettings, "source"> & {
    /** Where the settings came from: "table" (the disk's drive table) or "layout" (worked out from how we decoded it). */
    source: string;
    /** The settings as PDRIVE takes them, such as "TI=A,TD=E,TC=40,SPT=18,TSR=3,GPL=2,DDSL=17,DDGA=2". */
    text: string;
};

/**
 * Details of a CP/M file system, for "info --json --verbose".
 */
export interface CpmInfoJson {
    /** Whose BIOS's layout it is, such as "Montezuma Micro". */
    format: string;
    /** Number of sides that the file system uses; less than the floppy's if it only uses side 0. */
    allocationSides: number;
    /** Number of cylinders that the file system uses, which can differ from the image's. */
    cylinderCount: number;
    /** Number of cylinders reserved for the system. */
    reservedTrackCount: number;
    /** Sector size in bytes. */
    sectorSize: number;
    /** The sector skew. */
    skew: number;
    /** Allocation block size in bytes. */
    blockSize: number;
    /** Number of allocation blocks, including the directory's. */
    blockCount: number;
    /** Number of directory entries. */
    dirEntryCount: number;
}

/**
 * Details of a DOS known only from its boot track, for "info --json --verbose".
 */
export interface BootTrackDosInfoJson {
    /** The kind of DOS, such as "Percom OS/80 III", without a version. */
    kind: string;
}

/**
 * Details of a Percom MicroDOS file system, for "info --json --verbose".
 */
export interface MicroDosInfoJson {
    /** The absolute number of the directory's first sector (on OS/80 III, of the program that lists the files). */
    dirFirstSector: number;
    /** The absolute number of the directory's last sector (on OS/80 III, of the program that lists the files). */
    dirLastSector: number;
    /** On OS/80 III, the program whose DATA lines list the files. */
    fileListProgram?: string;
}

/**
 * Details of an MMSFORTH disk, for "info --json --verbose".
 */
export interface MmsForthInfoJson {
    /** Number of 1,024-byte blocks on the disk. */
    blockCount: number;
    /** How many of them are in use. */
    usedBlockCount: number;
}

/**
 * Details of a UCSD Pascal file system, for "info --json --verbose".
 */
export interface UcsdPascalInfoJson {
    /** The volume name. */
    volumeName: string;
    /** Whose port's layout it is, such as "FMG". */
    format: string;
    /** Cylinder where the volume starts; the cylinders before it are the boot track. */
    firstTrack: number;
    /** Distance between consecutive logical sectors on a track. */
    interleave: number;
    /** How far each track's sector order is rotated from the previous track's. */
    trackSkew: number;
    /** Number of 512-byte blocks in the volume. */
    blockCount: number;
}

/**
 * Details of a Model II TRSDOS 1.x or 2.0 file system, for "info --json --verbose".
 */
export interface ModelIITrsdosInfoJson {
    /** The name from when the disk was formatted. Missing if there's none we could read. */
    diskName?: string;
    /** How the directory cylinder is arranged: "1.x" or "2.0". */
    layout: string;
    /** The cylinder that holds the directory. */
    dirCylinder: number;
    /** Number of directory slots marked in use that we couldn't use, so their files are lost. */
    rejectedEntryCount: number;
}

/**
 * Details of a TRSDOS-II 4.x file system, for "info --json --verbose".
 */
export interface TrsdosIIInfoJson {
    /** The name from when the disk was formatted. */
    diskName: string;
    /** The version of the DOS, such as "4.0", or an empty string if we don't know. */
    version: string;
    /** Number of sides that the file system uses. */
    sideCount: number;
    /** Number of granules on the disk. */
    granuleCount: number;
    /** The names of the subdirectories, such as "SYSTEM/DIR". */
    subdirectories: string[];
}

/**
 * Details of a Xenix tar file system, for "info --json --verbose".
 */
export interface XenixTarInfoJson {
    /** Number of archive members that are listed as files. */
    memberCount: number;
    /** Number of archive members that aren't listed (directories, symbolic links, devices). */
    skippedMemberCount: number;
}

/**
 * Details of a Xenix file system, for "info --json --verbose".
 */
export interface XenixInfoJson {
    /** Floppies only: the sides that the file system uses, which can be fewer than the image has. */
    sideCount?: number;
    /** Blocks in the file system, from the superblock. */
    blockCount: number;
    /** The number of inodes there's room for. */
    inodeCount: number;
    /** When the superblock was last written, in UTC, such as "1987-04-08T19:33Z". */
    lastWritten: string;
    /** Whether the superblock has XENIX 3's magic number, which XENIX 3.1 and later write. */
    hasMagic: boolean;
    /** Number of regular files. */
    fileCount: number;
    /** Number of directories, not counting the root. */
    directoryCount: number;
    /** Number of entries that aren't listed: devices, FIFOs, and the like. */
    skippedCount: number;
    /** What's wrong with the directory tree, as short phrases. */
    problems: string[];
    /** A tar archive after the file system, whose members are listed after its files. */
    trailingArchive?: {
        /** The block of the stream where it starts. */
        firstBlock: number;
        /** Number of archive members that are listed as files. */
        memberCount: number;
        /** Number of archive members that aren't listed (directories, symbolic links, devices). */
        skippedMemberCount: number;
    };
}

/**
 * Details of an MNFS file system, for "info --json --verbose".
 */
export interface MnfsInfoJson {
    /** The volume label, without trailing spaces. */
    label: string;
    /** The volume ID, as 16 hexadecimal digits. */
    volumeId: string;
    /** The format version, such as "1.0". */
    version: string;
    /** The draft revision of the format. */
    draftRevision: number;
    /** The number of 256-byte blocks on the volume. */
    blocks: number;
    /** The number of blocks in a cluster, the unit of allocation. */
    clusterSizeBlocks: number;
    /** The number of files. */
    fileCount: number;
    /** The number of directories, not counting the root. */
    directoryCount: number;
    /** Whether the volume uses a feature that we don't know, so that it may be read but not written. */
    readOnly: boolean;
    /** Which superblock was read: "primary" or "backup". */
    superblockUsed: string;
    /** Whether the superblock says that the volume is bootable. */
    bootable: boolean;
    /** The number of entries that were damaged or couldn't be read. */
    problemCount: number;
}

/**
 * The operating system of a floppy.
 */
export interface OsInfoJson {
    /** Name and version, such as "LDOS 5.3". */
    name: string;
    /** Number of files, not counting the operating system's own. */
    fileCount: number;
    /** TRSDOS-family disks only: the DOS's family, such as "LDOS" or "NEWDOS/80", without the version. */
    family?: string;
    /**
     * TRSDOS-family disks only: the releases the disk could be from, as alternatives, such as ["5.1.2", "5.1.3"].
     * Empty if the disk doesn't say.
     */
    versions?: string[];
    /**
     * TRSDOS-family disks only, and only when the boot sector starts a program that isn't the DOS's own: the
     * program's name, such as "FreHD". The name above is still the DOS that laid out the disk.
     */
    bootLoader?: string;
    /**
     * TRSDOS-family disks only: whether the DOS's own system files are on the disk (a system disk), rather than
     * it being a data disk.
     */
    systemDisk?: boolean;
    /** With "--verbose" and for this file system only: details. At most one of these is present. */
    trsdos?: TrsdosInfoJson;
    /** See trsdos. */
    cpm?: CpmInfoJson;
    /** See trsdos. */
    microDos?: MicroDosInfoJson;
    /** See trsdos. */
    ucsdPascal?: UcsdPascalInfoJson;
    /** See trsdos. */
    mmsForth?: MmsForthInfoJson;
    /** See trsdos. */
    modelIITrsdos?: ModelIITrsdosInfoJson;
    /** See trsdos. */
    trsdosII?: TrsdosIIInfoJson;
    /** See trsdos. */
    xenixTar?: XenixTarInfoJson;
    /** See trsdos. */
    xenix?: XenixInfoJson;
    /** See trsdos. */
    mnfs?: MnfsInfoJson;
    /** See trsdos. */
    bootTrackDos?: BootTrackDosInfoJson;
}

/**
 * What "info --json" says about a floppy.
 */
export interface FloppyInfoJson {
    /** The format of the image file. */
    format: FloppyFormat;
    /** The operating system, or null if we didn't recognize one. */
    os: OsInfoJson | null;
    /**
     * TRSDOS-family (except DOSPLUS II, a Model II DOS), Percom, and MNFS disks, and disks with no DOS we recognize:
     * the TRS-80 model the disk is for, as "boot" chooses it, and why. "guessed" is true when only the disk's density
     * or the default chose it (double density is taken as a Model III), false when the DOS or its boot sector settles
     * it, or, on a disk with no DOS, when only its Model I boot sector is a loader.
     */
    model?: {number: BootModel, reason: string, guessed: boolean};
    /**
     * The boot sector that each model's ROM finds: the Model I's reads cylinder 0 sector 0 in single density, the
     * Model III's (and a Model 4's in Model III mode) cylinder 0 sector 1 in double density. A model is left out
     * when the disk has no such sector. "models" lists the models whose boot sector is a loader: both for a disk
     * built to boot either machine. That is what the bytes show, not proof that the disk runs on both.
     */
    bootPaths: BootPathsInfoJson;
    /** With "--verbose": the layout of the disk. */
    geometry?: GeometryInfoJson;
}

/**
 * One model's boot sector, for "info --json".
 */
export interface BootPathInfoJson {
    /** The sector number on cylinder 0, side 0. */
    sector: number;
    /** "single" or "double". */
    density: string;
    /**
     * "loader" (code that reads the floppy controller or a hard disk's ports), "message" (anything else, such as
     * "NO SYSTEM" or a message that the disk is for another model), or "fill" (FORMAT's filler).
     */
    kind: string;
}

/**
 * The boot sectors of a floppy, for "info --json".
 */
export interface BootPathsInfoJson {
    /** The models whose boot sector is a loader, such as [1, 3]. */
    models: number[];
    /** The Model I's boot sector, if the disk has one. */
    modelI?: BootPathInfoJson;
    /** The Model III's boot sector, if the disk has one. */
    modelIII?: BootPathInfoJson;
}

/**
 * Convert the boot paths of a floppy to JSON.
 */
function bootPathsToJson(paths: BootPaths): BootPathsInfoJson {
    const json: BootPathsInfoJson = {models: bootPathModels(paths)};
    const one = (path: BootPath): BootPathInfoJson => ({
        sector: path.sector,
        density: densityToString(path.density),
        kind: bootPathKindToString(path.kind),
    });
    if (paths.modelI !== undefined) {
        json.modelI = one(paths.modelI);
    }
    if (paths.modelIII !== undefined) {
        json.modelIII = one(paths.modelIII);
    }
    return json;
}

/**
 * What "info --json" says about a Xenix file system, on a floppy or a hard disk.
 */
function xenixInfoJson(fileSystem: XenixFs): XenixInfoJson {
    const superblock = fileSystem.superblock;
    return {
        ...(fileSystem.sideCount === undefined ? {} : {sideCount: fileSystem.sideCount}),
        blockCount: superblock.fsize,
        inodeCount: fileSystem.getInodeCount(),
        lastWritten: jsonDate(new Date(superblock.time*1000), true, true),
        hasMagic: superblock.hasMagic,
        fileCount: fileSystem.files.length,
        directoryCount: fileSystem.directoryCount,
        skippedCount: fileSystem.skippedCount,
        problems: fileSystem.problems,
        ...(fileSystem.trailingArchive === undefined ? {} : {
            trailingArchive: {
                firstBlock: fileSystem.trailingArchive.firstBlock,
                memberCount: fileSystem.trailingArchive.files.length,
                skippedMemberCount: fileSystem.trailingArchive.skippedMemberCount,
            },
        }),
    };
}

/**
 * One partition of a hard disk, for "info --json".
 */
interface PartitionInfoJson {
    /** The partition's number, from 1, in disk order. */
    number: number;
    /** The first physical cylinder of the partition. */
    cylinderOffset: number;
    /** The first physical head of the partition. */
    headOffset: number;
    /** The number of cylinders in the partition. */
    cylinderCount: number;
    /** The number of heads in the partition. */
    headCount: number;
    /**
     * Where the partition's sectors are, if it isn't the whole of that block. The block is then only the smallest one
     * that holds the partition, and can overlap another partition's.
     */
    sectorRun?: SectorRunJson;
    /** The partition's operating system. */
    os: OsInfoJson;
}

/**
 * The format of a hard disk image file: HDV, a dump of the sectors and nothing else (RAW), the 8-inch FreHD's (F48),
 * or David Gesswein's MFM emulator's (EMU).
 */
type HardDiskFormat = "HDV" | "RAW" | "F48" | "EMU";

/**
 * What "info --json" says about a hard disk.
 */
interface HardDiskInfoJson {
    /** Number of cylinders. */
    cylinderCount: number;
    /** Number of heads. */
    headCount: number;
    /**
     * The LDOS, LS-DOS, DOSPLUS 3, NEWDOS/80, and MultiDOS partitions that we found, in disk order. Other kinds of
     * partitions aren't listed. Always empty on a Xenix or TRSDOS-II hard disk, whose file system is in "os".
     */
    partitions: PartitionInfoJson[];
    /** The format of the image file. */
    format: HardDiskFormat;
    /** Xenix and TRSDOS-II hard disks only: how the operating system interleaves a track's sectors, 1 for not at all. */
    interleave?: number;
    /**
     * Xenix and TRSDOS-II hard disks only: the file system that fills the disk, or null if we didn't find it. Its
     * details are there with "--verbose", as for a partition.
     */
    os?: OsInfoJson | null;
}

/**
 * What "info --json" says about a CAS or WAV file.
 */
interface CassetteInfoJson {
    /** Number of files on the tape. */
    fileCount: number;
    /** WAV files only: audio frames (samples) per second, for the startFrame and endFrame that "dir" gives. */
    sampleRate?: number;
    /** WAV files with "--verbose": the tags in the file's metadata, by name. */
    metadata?: { [tag: string]: string };
}

/**
 * What "info --json" says about an archive.
 */
interface ArchiveInfoJson {
    /** Number of files in the archive. */
    fileCount: number;
}

/**
 * A stretch of memory that a CMD program loads.
 */
interface CmdLoadRangeJson {
    /** The address of its first byte. */
    address: number;
    /** Its number of bytes. It never goes past address 65535. */
    length: number;
}

/**
 * How many records of one type a CMD program has.
 */
interface CmdRecordTypeJson {
    /** The record's type byte. */
    type: number;
    /** The name that "hexdump" shows for the type, such as "data". Missing if we don't know the type. */
    name?: string;
    /** The number of records of this type. */
    count: number;
}

/**
 * What "info --json" says about a CMD program. For a file with an error, this is what comes before the error.
 */
interface CmdProgramInfoJson {
    /** The name in the file's header record. Missing if there isn't one. */
    name?: string;
    /** The address that the program starts at. Null if the file doesn't give one. */
    entryPoint: number | null;
    /**
     * The memory that the program loads, in the order of the file. Records that follow one another both in the file and
     * in memory are one range. Ranges can overlap, since a later record can load over an earlier one.
     */
    loadRanges: CmdLoadRangeJson[];
    /** The number of records that load something. Yanked ones (type 16) don't. */
    loadRecordCount: number;
    /** The number of bytes in those records, counting memory that's loaded twice both times. */
    loadedByteCount: number;
    /** The lowest address that's loaded. Missing if nothing is. */
    lowestAddress?: number;
    /** The highest address that's loaded. Missing if nothing is. */
    highestAddress?: number;
    /** How many records of each type there are, in the order that the types first appear. */
    recordTypes: CmdRecordTypeJson[];
    /**
     * The number of bytes in the file after the entry point's address, where the DOSes stop reading, or after the last
     * record if there's no entry point.
     */
    bytesAfterEnd: number;
    /** The offset in the file of the record that the infile's "error" is about. Missing if there's no error. */
    errorOffset?: number;
}

/**
 * Convert what a CMD program loads to JSON.
 *
 * @param program the program.
 * @param fileSize the size of its file in bytes.
 */
export function cmdProgramToInfoJson(program: CmdProgram, fileSize: number): CmdProgramInfoJson {
    const map = getCmdLoadMap(program);
    const json: CmdProgramInfoJson = {
        entryPoint: map.entryPointAddress ?? null,
        loadRanges: map.loadRanges.map(({address, length}) => ({address, length})),
        loadRecordCount: map.loadRecordCount,
        loadedByteCount: map.loadedByteCount,
        recordTypes: [...map.recordCounts].map(([type, count]) => {
            const name = CMD_CHUNK_TYPE_NAME.get(type);
            return name === undefined ? {type, count} : {type, name, count};
        }),
        bytesAfterEnd: fileSize - map.endOffset,
    };
    if (program.filename !== undefined) {
        json.name = program.filename;
    }
    if (map.loadRanges.length > 0) {
        json.lowestAddress = Math.min(...map.loadRanges.map(range => range.address));
        json.highestAddress = Math.max(...map.loadRanges.map(range => range.address + range.length - 1));
    }
    if (program.errorOffset !== undefined) {
        json.errorOffset = program.errorOffset;
    }
    return json;
}

/**
 * The JSON for one input file of "info --json".
 */
export interface InfoJson extends InfileJson {
    /** Length in bytes of the input file. Missing if it couldn't be read. */
    size?: number;
    /** SHA-256 of the input file, in lowercase hexadecimal. Missing if it couldn't be read. */
    sha256?: string;
    /** What the input file decodes as ("audio" for WAV files). Missing if it couldn't be read or decoded. */
    contentType?: ContentType | "audio";
    /** A short description of the input file, such as "Basic program". Missing if it couldn't be read or decoded. */
    description?: string;
    /** Floppy images only. */
    floppy?: FloppyInfoJson;
    /** Hard disk images only. */
    hardDisk?: HardDiskInfoJson;
    /** CAS and WAV files only. */
    cassette?: CassetteInfoJson;
    /** ARC, ACH, and LZH archives and LBR libraries only. */
    archive?: ArchiveInfoJson;
    /** CMD programs only, including ones with an error. */
    cmdProgram?: CmdProgramInfoJson;
}

/**
 * Convert a track's geometry to JSON.
 */
function trackGeometryToJson(trackGeometry: TrackGeometry): TrackGeometryInfoJson {
    return {
        firstSector: trackGeometry.firstSectorNumber,
        lastSector: trackGeometry.lastSectorNumber,
        density: densityToString(trackGeometry.modalDensity),
        sectorSize: trackGeometry.modalSectorSize,
    };
}

/**
 * The details of a file system for "--verbose", in the field named after it. These are the
 * values that the text version shows (plus a few that it doesn't).
 *
 * @param fileSystem the file system.
 */
function fileSystemDetailsToJson(fileSystem: KnownFloppyFileSystem):
    Pick<OsInfoJson, "trsdos" | "cpm" | "microDos" | "ucsdPascal" | "mmsForth" | "modelIITrsdos" | "trsdosII" |
        "xenixTar" | "xenix" | "mnfs" | "bootTrackDos"> {

    if (fileSystem instanceof Trsdos) {
        const gatInfo = fileSystem.getGatInfo();
        const ruleSet = identifyTrsdosRuleSet(fileSystem).ruleSet;
        const trsdos: TrsdosInfoJson = {
            allocationSides: fileSystem.allocationSides,
            dirLump: fileSystem.dirLumpNumber,
            lumpTerm: fileSystem.lumpTerm,
            sectorsPerGranule: fileSystem.sectorsPerGranule,
            granulesPerLump: fileSystem.granulesPerLump,
            protectionNames: Array.from({length: 8}, (_, level) =>
                trsdosProtectionLevelToString(level as TrsdosProtectionLevel, fileSystem.protectionNames)),
            createdAndModifiedBits: ruleSet !== undefined && trsdosHasCreatedAndModifiedBits(ruleSet),
        };
        if (typeof gatInfo === "string") {
            trsdos.gatError = gatInfo;
        } else {
            trsdos.diskName = gatInfo.name;
            trsdos.diskDate = gatInfo.date;
            trsdos.autoCommand = gatInfo.autoCommand;
            trsdos.gatPassword = gatInfo.password;
            const gatPasswordText = knownTrsdosPassword(gatInfo.password, fileSystem.version);
            if (gatPasswordText !== undefined) {
                trsdos.gatPasswordText = gatPasswordText;
            }
        }
        const pdriveSettings = fileSystem.getPdriveSettings();
        if (pdriveSettings !== undefined) {
            trsdos.pdrive = {
                ...pdriveSettings,
                source: pdriveSourceToString(pdriveSettings.source),
                text: pdriveSettingsToString(pdriveSettings),
            };
        }
        return { trsdos };
    } else if (fileSystem instanceof Cpm) {
        return {
            cpm: {
                format: fileSystem.format.name,
                allocationSides: fileSystem.allocationSides,
                cylinderCount: fileSystem.cylinderCount,
                reservedTrackCount: fileSystem.reservedTrackCount,
                sectorSize: fileSystem.sectorSize,
                skew: fileSystem.format.skew,
                blockSize: fileSystem.format.blockSize,
                blockCount: fileSystem.blockCount,
                dirEntryCount: fileSystem.dirEntryCount,
            },
        };
    } else if (fileSystem instanceof MicroDos) {
        const fileList = fileSystem.fileListProgram;
        return {
            microDos: fileList === undefined ? { dirFirstSector: 20, dirLastSector: 29 } : {
                dirFirstSector: fileList.firstSector,
                dirLastSector: fileList.lastSector,
                fileListProgram: fileList.name,
            },
        };
    } else if (fileSystem instanceof UcsdPascal) {
        return {
            ucsdPascal: {
                volumeName: fileSystem.volumeName,
                format: fileSystem.format.name,
                firstTrack: fileSystem.format.firstTrack,
                interleave: fileSystem.format.interleave,
                trackSkew: fileSystem.format.trackSkew,
                blockCount: fileSystem.blockCount,
            },
        };
    } else if (fileSystem instanceof MmsForth) {
        return { mmsForth: { blockCount: fileSystem.blockCount, usedBlockCount: fileSystem.blocks.length } };
    } else if (fileSystem instanceof ModelIITrsdos) {
        const modelIITrsdos: ModelIITrsdosInfoJson = {
            layout: modelIITrsdosLayoutToString(fileSystem.layout),
            dirCylinder: fileSystem.dirCylinder,
            rejectedEntryCount: fileSystem.rejectedEntryCount,
        };
        if (fileSystem.diskName !== undefined) {
            modelIITrsdos.diskName = fileSystem.diskName;
        }
        return { modelIITrsdos };
    } else if (fileSystem instanceof TrsdosII) {
        return {
            trsdosII: {
                diskName: fileSystem.diskName,
                version: fileSystem.nameAndVersion.replace(/^TRSDOS-II ?/, ""),
                sideCount: fileSystem.sideCount,
                granuleCount: fileSystem.granuleCount,
                subdirectories: fileSystem.subdirectories,
            },
        };
    } else if (fileSystem instanceof XenixTar) {
        return {
            xenixTar: {
                memberCount: fileSystem.files.length,
                skippedMemberCount: fileSystem.skippedMemberCount,
            },
        };
    } else if (fileSystem instanceof XenixFs) {
        return { xenix: xenixInfoJson(fileSystem) };
    } else if (fileSystem instanceof Mnfs) {
        const superblock = fileSystem.superblock;
        return {
            mnfs: {
                label: superblock.label,
                volumeId: superblock.volumeId,
                version: superblock.majorVersion + "." + superblock.minorVersion,
                draftRevision: superblock.draftRevision,
                blocks: superblock.blocks,
                clusterSizeBlocks: 1 << superblock.clusterLog2,
                fileCount: fileSystem.entries.filter(entry => entry.type === MnfsEntryType.FILE).length,
                directoryCount: fileSystem.entries.filter(entry => entry.type === MnfsEntryType.DIRECTORY).length,
                readOnly: fileSystem.readOnly,
                superblockUsed: mnfsSuperblockUsedToString(fileSystem.superblockUsed),
                bootable: isMnfsBootable(superblock),
                problemCount: fileSystem.problems.length,
            },
        };
    } else if (fileSystem instanceof BootTrackDos) {
        return { bootTrackDos: { kind: bootTrackDosKindToString(fileSystem.kind) } };
    } else {
        assertNever(fileSystem);
    }
}

/**
 * Convert what we know about a floppy to JSON.
 *
 * @param floppy the decoded floppy image.
 * @param verbose whether to include the layout of the disk and the details of the file system.
 * @param cpmFormat the layout named with --cpm-format, or undefined to detect it.
 */
export function floppyToInfoJson(floppy: Trs80Floppy, verbose: boolean, cpmFormat: CpmVerifiedLayout | undefined):
    FloppyInfoJson {

    const fileSystem = decodeInfoFileSystem(floppy, cpmFormat);
    const json: FloppyInfoJson = {
        format: floppyFormatOf(floppy),
        os: fileSystem === undefined ? null : osToJson(fileSystem, verbose),
        bootPaths: bootPathsToJson(findBootPaths(floppy)),
    };
    const choice = chooseInfoBootModel(fileSystem, floppy);
    if (choice !== undefined) {
        json.model = {number: choice.model, reason: choice.reason, guessed: choice.guessed};
    }
    if (verbose) {
        json.geometry = floppyGeometryToJson(floppy);
    }
    return json;
}

/**
 * Convert the layout of a floppy to JSON, as "info --json --verbose" gives it.
 *
 * @param floppy the decoded floppy image.
 */
export function floppyGeometryToJson(floppy: FloppyDisk): GeometryInfoJson {
    const geometry = floppy.getGeometry();
    return {
        cylinderCount: geometry.cylinderCount,
        sideCount: geometry.sideCount,
        bootTrack: geometry.bootTrack === undefined ? null : trackGeometryToJson(geometry.bootTrack),
        dataTrack: {
            sectorSpan: geometry.modalDataSectorSpan,
            density: densityToString(geometry.modalDataDensity),
            sectorSize: geometry.modalDataSectorSize,
        },
        homogeneous: geometry.homogeneous,
    };
}

/**
 * Convert a file system to JSON, as "info --json" gives it.
 *
 * @param fileSystem the file system of a floppy or of a hard disk partition.
 * @param withDetails whether to add the details of its layout, as "--verbose" does.
 */
export function osToJson(fileSystem: KnownFloppyFileSystem, withDetails: boolean): OsInfoJson {
    const os: OsInfoJson = {
        name: fileSystem.nameAndVersion,
        // Users don't care about system files.
        fileCount: fileSystem.getDirEntries(false).length,
    };
    if (fileSystem instanceof Trsdos) {
        os.family = dosFamilyToString(fileSystem.dosName.family);
        os.versions = fileSystem.dosName.versions.map(version => version.text);
        if (fileSystem.bootLoader !== undefined) {
            os.bootLoader = bootLoaderNameToString(fileSystem.bootLoader);
        }
        os.systemDisk = fileSystem.isSystemDisk();
    }
    if (withDetails) {
        Object.assign(os, fileSystemDetailsToJson(fileSystem));
    }
    return os;
}

/**
 * Convert what we know about a hard disk to JSON.
 *
 * @param hardDisk the decoded hard disk image.
 * @param verbose whether to include the details of each partition's file system.
 */
function hardDiskToInfoJson(hardDisk: Trs80HardDisk, verbose: boolean): HardDiskInfoJson {
    const geometry = hardDisk.getGeometry();
    const partitions = findHardDiskPartitions(hardDisk);
    warnIfShortHardDisk(hardDisk, partitions);
    return {
        cylinderCount: geometry.cylinderCount,
        headCount: geometry.headCount,
        format: "HDV",
        partitions: partitions.map(({partition, trsdos}, index) => ({
            number: index + 1,
            cylinderOffset: partition.cylinderOffset,
            headOffset: partition.headOffset,
            cylinderCount: partition.cylinderCount,
            headCount: partition.headCount,
            ...sectorRunToJson(partition),
            os: osToJson(trsdos, verbose),
        })),
    };
}

/**
 * The format of a raw hard disk's file, as info's JSON gives it.
 */
function rawHardDiskFormatToJson(format: RawHardDiskFormat): HardDiskFormat {
    switch (format) {
        case RawHardDiskFormat.DUMP: return "RAW";
        case RawHardDiskFormat.F48: return "F48";
        case RawHardDiskFormat.EMU: return "EMU";
        default: assertNever(format);
    }
}

/**
 * Convert what we know about a raw hard disk (Xenix or TRSDOS-II) to JSON.
 *
 * @param hardDisk the decoded hard disk image.
 * @param verbose whether to include the details of its file system.
 */
function rawHardDiskToInfoJson(hardDisk: RawHardDisk, verbose: boolean): HardDiskInfoJson {
    const geometry = hardDisk.getGeometry();
    const fileSystem = hardDisk.fileSystem;
    return {
        cylinderCount: geometry.cylinderCount,
        headCount: geometry.headCount,
        format: rawHardDiskFormatToJson(hardDisk.format),
        partitions: [],
        interleave: hardDisk.interleave,
        os: fileSystem === undefined ? null : osToJson(fileSystem, verbose),
    };
}

/**
 * Decode one input file and convert what we know about it to JSON. Never throws because of the contents
 * of the file; problems are in the "error" field. Its warnings are only those about the contents, not the logged ones.
 */
function infoFileToJson(inFilename: string, verbose: boolean, cpmFormat: CpmVerifiedLayout | undefined): InfoJson {
    let buffer;
    try {
        buffer = fs.readFileSync(inFilename);
    } catch (e) {
        return { infile: inFilename, warnings: [], ...infileErrorJson(hostFileError("Can't open file", e)) };
    }

    // A ".gz" file is described as the file inside it, decoded by the rest of its name.
    let filename: string;
    try {
        const uncompressed = uncompressFile(inFilename, buffer);
        filename = uncompressed.name;
        buffer = uncompressed.bytes;
    } catch (e) {
        return { infile: inFilename, warnings: [], ...infileErrorJson(hostFileError("Can't open file", e)) };
    }
    const {base, ext} = path.parse(filename);

    const json: InfoJson = {
        infile: inFilename,
        warnings: [],
        size: buffer.length,
        sha256: sha256(buffer),
    };

    try {
        if (ext.toLowerCase() === ".wav") {
            // Parse a cassette WAV file.
            const wavFile = readWavFile(buffer);
            const tape = new Tape(base, wavFile);
            const decoder = new Decoder(tape);
            decoder.decode();
            json.contentType = "audio";
            json.description = "Audio file with " + pluralizeWithCount(tape.programs.length, "file");
            json.cassette = { fileCount: tape.programs.length, sampleRate: tape.sampleRate };
            json.warnings.push(...tapeWarnings(tape));
            if (verbose) {
                json.cassette.metadata = Object.fromEntries(getWavFileMetadataEntries(wavFile));
            }
        } else {
            const trs80File = decodeTrs80File(buffer, { filename });
            json.contentType = contentTypeOf(trs80File);
            json.description = trs80File.getDescription();
            if (trs80File.className === "CmdProgram") {
                json.cmdProgram = cmdProgramToInfoJson(trs80File, buffer.length);
            }
            if (trs80File.error !== undefined) {
                json.error = trs80File.error;
            } else if (trs80File.className === "Cassette") {
                json.cassette = { fileCount: trs80File.files.length };
            } else if (trs80File.className === "ArcArchive" || trs80File.className === "AchArchive" ||
                       trs80File.className === "LbrArchive" ||
                       trs80File.className === "LzhArchive") {

                json.archive = { fileCount: trs80File.files.length };
            } else if (isFloppy(trs80File)) {
                json.floppy = floppyToInfoJson(trs80File, verbose, cpmFormat);
            } else if (isHardDisk(trs80File)) {
                json.hardDisk = hardDiskToInfoJson(trs80File, verbose);
            } else if (trs80File instanceof RawHardDisk) {
                json.hardDisk = rawHardDiskToInfoJson(trs80File, verbose);
            }
            const warning = trs80File.getWarning();
            if (warning !== undefined) {
                json.warnings.push(warning);
            }
        }
    } catch (e: unknown) {
        json.error = exceptionToString(e);
    }

    return json;
}

/**
 * The "infiles" of "info --json", without printing them.
 *
 * @param infiles the input files, with wildcards already expanded.
 * @param verbose whether to include more information about each file.
 * @param cpmFormat the CP/M layout to read floppies with (--cpm-format), or undefined to detect it.
 */
export function infoJsonInfiles(infiles: string[], verbose: boolean, cpmFormat?: CpmVerifiedLayout): InfoJson[] {
    return infiles.map((infile): InfoJson => {
        const {result, warnings} = captureLogs(() => infoFileToJson(infile, verbose, cpmFormat));
        return { ...result, warnings: [...warnings, ...result.warnings] };
    });
}

/**
 * Handle the "info --json" command: print one JSON object for all the input files.
 */
function printInfoJson(infiles: string[], verbose: boolean, cpmFormat: CpmVerifiedLayout | undefined): void {
    printInfilesJson(infoJsonInfiles(infiles, verbose, cpmFormat));
}

/**
 * Handle the "info" command.
 *
 * @param verbose whether to include more information about each file.
 * @param json whether to print one JSON object instead of text.
 * @param report whether to print the detailed report for regression testing instead (see report.ts).
 * @param cpmFormat the CP/M layout to read floppies with (--cpm-format), or undefined to detect it.
 */
export async function info(infiles: string[], verbose: boolean, json: boolean, report: boolean,
                           cpmFormat?: CpmVerifiedLayout): Promise<void> {
    if (report) {
        infoJson(infiles);
        return;
    }

    if (json) {
        printInfoJson(infiles, verbose, cpmFormat);
        return;
    }

    for (const infile of infiles) {
        printInfoForFile(infile, verbose, cpmFormat);
        await pagerYield();
    }
}
