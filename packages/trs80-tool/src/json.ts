import * as crypto from "crypto";
import {
    type CpmVerifiedLayout, FileDamage, HARD_DISK_SECTORS_PER_TRACK, type HardDiskPartition, ScripsitKind, SectorPosition,
    Trs80File, Trs80Floppy,
} from "trs80-base";
import {LogLevel, MAIN_SINK} from "z80-logger";
import {assertNever} from "z80-base";
import {extractedTextForHost, type LineEnding, lineEndingToString} from "./hostText.js";
import {
    deletedFileIsExtractable, deletedFileNeedsSuffix, type InputFile, liveFileNames, loadInputFile,
    notContainerError, patternMatchesDirectory, selectDeletedInputFiles, selectEmptyDirectories, selectInputFiles,
    XenixTarInputFile,
} from "./InputFile.js";
import {
    combineExitCodes, outputPathComponents, ToolError, ToolErrorKind, toolErrorExitCode, ToolExitCode,
} from "./utils.js";

// This file defines the types of the JSON that the --json flags of the "dir", "extract", "sectors",
// and "info" commands print, and the helpers that build them. (The "disk" command's --json has its own
// types, in disk/DiskJson.ts, which reuse some of these, and "help --json" has its own in helpJson.ts.) The comments on the interfaces are the
// documentation of the format. The format is meant to be stable: field names are explicit, raw
// values and their interpretations are in separate fields, and nothing depends on the terminal.
// Optional fields are left out of the JSON when they don't apply.
//
// The promise to programs that read it: new fields may be added, but existing fields keep their names,
// types and meanings. New values may appear in the lists of string values (such as content types), so a
// program should accept values it doesn't know. Fields meant for people can change wording: "description",
// "error", "warning", "warnings", "unreadable", "directoryErrors", "contentErrors", and the "disk" command's, which
// DiskJson.ts lists. There's no version number, since the above makes one unnecessary.

/**
 * Print a value to standard output as pretty-printed JSON.
 */
export function printJson(value: unknown): void {
    console.log(JSON.stringify(value, undefined, 2));
}

/**
 * The lowercase hexadecimal SHA-256 hash of the bytes.
 */
export function sha256(binary: Uint8Array): string {
    return crypto.createHash("sha256").update(binary).digest("hex");
}

/**
 * The bytes encoded as base64.
 */
export function toBase64(binary: Uint8Array): string {
    return Buffer.from(binary).toString("base64");
}

/**
 * Run a function while capturing the warnings that the libraries log. The normal log sink writes
 * to standard output, which would corrupt the JSON, so during the call warnings are collected and
 * logs of other levels go to standard error. The normal sinks are restored afterward, even if the
 * function throws.
 *
 * @param f the function to run.
 * @return what the function returned, and the warnings it logged.
 */
export function captureLogs<T>(f: () => T): { result: T, warnings: string[] } {
    const { warnings, restore } = startCapturingLogs();
    try {
        const result = f();
        return { result, warnings };
    } finally {
        restore();
    }
}

/**
 * Like {@link captureLogs}, for a function that returns a promise: the warnings are collected until the
 * promise settles.
 *
 * @param f the function to run.
 * @return what the promise resolved to, and the warnings that were logged until then.
 */
export async function captureLogsAsync<T>(f: () => Promise<T>): Promise<{ result: T, warnings: string[] }> {
    const { warnings, restore } = startCapturingLogs();
    try {
        const result = await f();
        return { result, warnings };
    } finally {
        restore();
    }
}

/**
 * Replace the log sinks with one that collects warnings (and sends other levels to standard error).
 *
 * @return the array that the warnings are added to, and a function that puts the normal sinks back.
 */
function startCapturingLogs(): { warnings: string[], restore: () => void } {
    const warnings: string[] = [];
    const savedSinks = MAIN_SINK.delegatedSinks.splice(0);
    MAIN_SINK.delegatedSinks.push((level, message) => {
        if (level === LogLevel.WARN) {
            warnings.push(message);
        } else {
            console.error(message);
        }
    });

    return {
        warnings,
        restore: () => {
            MAIN_SINK.delegatedSinks.splice(0, Infinity, ...savedSinks);
        },
    };
}

/**
 * What the bytes of a file decode as, independent of the container that they came from. ("system"
 * deliberately isn't a value, because on floppies it means a file that belongs to the operating
 * system; the cassette SYSTEM format is "systemProgram".)
 */
export type ContentType =
    /** A Basic program (tokenized, or text). */
    "basicProgram" |
    /** A CMD load module: a machine-language program, in the format of TRSDOS. */
    "cmdProgram" |
    /** A machine-language program in the cassette SYSTEM format. */
    "systemProgram" |
    /** A Level 1 Basic program. */
    "level1Program" |
    /** An EDTASM source file. */
    "edtasm" |
    /** Assembly source saved by Zeus, with its keywords as one-byte codes. */
    "zeus" |
    /** A document of the original Scripsit word processor. */
    "scripsit" |
    /** A SuperSCRIPSIT document. */
    "superScripsit" |
    /** A SCRIPSIT Pro document. */
    "scripsitPro" |
    /** The first sector of a floppy, as a file. */
    "bootSector" |
    /** The directory of a TRSDOS-family disk, as its own file (DIR/SYS). */
    "directory" |
    /** A dump of a hi-res graphics board's screen (.HR, .HRG, .HRX, .CHR, or .SHR). */
    "hiResScreen" |
    /** Plain text in no format of its own, such as documentation, a JCL file, or assembly source. */
    "text" |
    /** Bytes that we couldn't decode as anything else. */
    "binary" |
    /** A cassette image (CAS file) with one or more files. */
    "cassette" |
    /** An ARC archive. */
    "arcArchive" |
    /** An ACH archive. */
    "achArchive" |
    /** An LBR library. */
    "lbrArchive" |
    /** An LZH archive. */
    "lzhArchive" |
    /** A file compressed on CP/M: squeezed, crunched, or CrLZH. */
    "cpmCompressed" |
    /** A floppy disk image. */
    "floppy" |
    /** A hard disk image. */
    "hardDisk";

/**
 * The content type of a document of one of the Scripsit word processors.
 */
function scripsitKindToContentType(kind: ScripsitKind): ContentType {
    switch (kind) {
        case ScripsitKind.SCRIPSIT: return "scripsit";
        case ScripsitKind.SUPERSCRIPSIT: return "superScripsit";
        case ScripsitKind.SCRIPSIT_PRO: return "scripsitPro";
        default: assertNever(kind);
    }
}

/**
 * Which kind of content a decoded file is.
 */
export function contentTypeOf(trs80File: Trs80File): ContentType {
    switch (trs80File.className) {
        case "BasicProgram": return "basicProgram";
        case "CmdProgram": return "cmdProgram";
        case "SystemProgram": return "systemProgram";
        case "Level1Program": return "level1Program";
        case "EdtasmFile": return "edtasm";
        case "ZeusFile": return "zeus";
        case "ScripsitFile": return scripsitKindToContentType(trs80File.kind);
        case "BootSector": return "bootSector";
        case "TrsdosDirectoryFile": return "directory";
        case "HiResScreen": return "hiResScreen";
        case "TextFile": return "text";
        case "RawBinaryFile": return "binary";
        case "Cassette": return "cassette";
        case "ArcArchive": return "arcArchive";
        case "AchArchive": return "achArchive";
        case "LbrArchive": return "lbrArchive";
        case "LzhArchive": return "lzhArchive";
        case "CpmCompressedFile": return "cpmCompressed";
        case "Jv1FloppyDisk":
        case "Jv3FloppyDisk":
        case "DmkFloppyDisk":
        case "HfeFloppyDisk":
        case "HxcMfmFloppyDisk":
        case "ImdFloppyDisk":
        case "ScpFloppyDisk":
            return "floppy";
        case "HdvHardDisk":
        case "XenixHardDisk":
        case "TrsdosIIHardDisk":
            return "hardDisk";
        default: assertNever(trs80File);
    }
}

/**
 * The format of a floppy disk image file.
 */
export type FloppyFormat = "JV1" | "JV3" | "DMK" | "HFE" | "MFM" | "IMD" | "SCP";

/**
 * Every floppy image format that we read. A record, so that a format missing from it is a compile error.
 */
const FLOPPY_FORMAT_SET: Record<FloppyFormat, true> = {JV1: true, JV3: true, DMK: true, HFE: true, MFM: true, IMD: true, SCP: true};

/**
 * Every floppy image format that we read, in a fixed order.
 */
export const FLOPPY_FORMATS = Object.keys(FLOPPY_FORMAT_SET) as FloppyFormat[];

/**
 * The format of the image file that the floppy was decoded from.
 */
export function floppyFormatOf(floppy: Trs80Floppy): FloppyFormat {
    switch (floppy.className) {
        case "Jv1FloppyDisk": return "JV1";
        case "Jv3FloppyDisk": return "JV3";
        case "DmkFloppyDisk": return "DMK";
        case "HfeFloppyDisk": return "HFE";
        case "HxcMfmFloppyDisk": return "MFM";
        case "ImdFloppyDisk": return "IMD";
        case "ScpFloppyDisk": return "SCP";
        default: assertNever(floppy);
    }
}

/**
 * Where a hard disk partition is that isn't a block of whole cylinders and heads.
 */
export interface SectorRunJson {
    /**
     * The partition's first sector, counted from 0 at the start of the disk, along each of the partition's heads in
     * turn and then on to the next cylinder.
     */
    firstSector: number;
    /** The number of sectors in the partition. */
    sectorCount: number;
}

/**
 * The part of a partition's JSON that says where its sectors are, which is empty for one that's a whole block.
 */
export function sectorRunToJson({run}: Pick<HardDiskPartition, "run">): {sectorRun?: SectorRunJson} {
    return run === undefined ? {} : {
        sectorRun: {firstSector: run.firstSector, sectorCount: run.trackCount*HARD_DISK_SECTORS_PER_TRACK},
    };
}

/**
 * The position of a sector on a floppy.
 */
export interface SectorPositionJson {
    /** Cylinder number, from 0. */
    cylinder: number;
    /** Side, 0 or 1. */
    side: number;
    /** The sector number as written in the sector's ID field. It may start at 0 or 1. */
    sector: number;
}

/**
 * Convert a sector position to JSON.
 */
export function sectorPositionToJson(position: SectorPosition): SectorPositionJson {
    return {
        cylinder: position.cylinderNumber,
        side: position.side,
        sector: position.sectorNumber,
    };
}

/**
 * What's wrong with a file that came from a floppy.
 */
export interface DamageJson {
    /** Sectors of the file that couldn't be read. They are zero-filled in the file's contents. */
    missingSectors: SectorPositionJson[];
    /** Sectors of the file that were read with a data CRC error, so their data may be wrong. */
    crcErrorSectors: SectorPositionJson[];
    /** Problems with the file's directory entries, as short lowercase phrases. */
    directoryErrors: string[];
    /**
     * Problems with the contents of a file in an archive, as short lowercase phrases. Present only when there are any.
     */
    contentErrors?: string[];
    /**
     * Sectors of a deleted file that another file, a format, or an erase has written over since the file was
     * deleted. They are zero-filled in the file's contents. Present only when there are any, so that only deleted
     * files (with --deleted) ever have it.
     */
    overwrittenSectors?: SectorPositionJson[];
}

/**
 * Convert the damage to a file to JSON.
 */
export function damageToJson(damage: FileDamage): DamageJson {
    const json: DamageJson = {
        missingSectors: damage.missingSectors.map(sectorPositionToJson),
        crcErrorSectors: damage.crcErrorSectors.map(sectorPositionToJson),
        directoryErrors: damage.directoryErrors,
    };
    if (damage.contentErrors.length > 0) {
        json.contentErrors = damage.contentErrors;
    }
    if (damage.overwrittenSectors.length > 0) {
        json.overwrittenSectors = damage.overwrittenSectors.map(sectorPositionToJson);
    }
    return json;
}

/**
 * A run of granules that a TRSDOS-family file occupies.
 */
export interface GranuleExtentJson {
    /**
     * The lump of the run's first granule, as the directory entry stores it. A lump is a cylinder on most
     * DOSes, which is why the field is called that, but not on NEWDOS/80 disks with other lump sizes (see
     * "The lump model" in trs80-base's FLOPPY_FORMATS.md). In a Model II TRSDOS file, it is a true cylinder.
     */
    cylinder: number;
    /** The granule within that lump (or Model II cylinder) where the run starts. */
    granule: number;
    /** Number of granules in the run, which continue into the following lumps (or Model II cylinders). */
    granuleCount: number;
}

/**
 * Where a bit that couldn't be read from a WAV file is.
 */
export interface CassetteBadBitJson {
    /** The audio frame (sample) where the bit starts, counted as startFrame is. */
    frame: number;
    /**
     * The offset in the file, from 0, of the byte that the bit is part of, which is the byte that may be wrong.
     * Missing for a bit of the leader or the sync byte, which isn't part of the file.
     */
    offset?: number;
}

/**
 * The attributes of a file that came from a CAS or WAV file (missing for other inputs).
 */
export interface CassetteFileJson {
    /** Nominal baud rate: 250, 500, or 1500. */
    baud: number;
    /** WAV files only: the number of the track (a group of copies of the same file) on the tape, from 1. */
    track?: number;
    /** WAV files only: which copy of the file this is within its track, from 1. */
    copy?: number;
    /**
     * WAV files only: the audio frame (sample), from 0, where the file's recording starts, with its leader, to
     * within about a tenth of a second. Divide by the sampleRate that "info" gives to get seconds.
     */
    startFrame?: number;
    /** WAV files only: the audio frame (sample) where the file's recording ends. */
    endFrame?: number;
    /**
     * WAV files only: how many bits couldn't be read, each of which is a guess in the file. At 1500 baud a bit that
     * can't be read ends the file, so this only counts the bytes that didn't start as they should.
     */
    badBits?: number;
    /**
     * WAV files only: where each of the badBits is, in tape order. Missing if there are none.
     */
    badBitPositions?: CassetteBadBitJson[];
    /**
     * The file's name on the tape, without padding: one character for a BASIC program, which CLOAD "A" looks for,
     * and up to six for a system program or EDTASM source. Missing if it has none.
     */
    name?: string;
    /** System programs only: the number of blocks that the program is loaded in. */
    blocks?: number;
    /** System programs only: how many of the blocks have a bad checksum. */
    badChecksums?: number;
    /**
     * Basic programs only: how many lines, from the first, link to the next by the address that each was saved
     * with. A Basic tape has no checksum, so this is the test of how it was read. Missing if the program has no lines.
     */
    linkedLines?: number;
    /** Basic programs only: whether the linked lines reach the end of the program, so that none is in doubt. */
    linksComplete?: boolean;
}

/**
 * The attributes of a file that came from a TRSDOS (not Model II) floppy.
 */
export interface TrsdosFileJson {
    /** Whether the file belongs to the operating system (what "--system" includes). */
    osFile: boolean;
    /** Whether the operating system leaves the file out of its directory listing. */
    hidden: boolean;
    /** The protection level, as the DOS names it, such as "FULL" or "EXEC". */
    protection: string;
    /** The runs of granules, including those in the file's extended directory entries. */
    extents: GranuleExtentJson[];
    /**
     * The hash of the update password, from directory entry bytes 0x10-0x11, by the hash of the disk's layout
     * (TRSDOS 1.3 has its own). Missing for TRSDOS 1.3's system files, which have no directory entries.
     */
    updatePasswordHash?: number;
    /**
     * The hash of the access password, from bytes 0x12-0x13. Missing where those bytes hold a time stamp (see
     * timeStampsReplaceAccessPassword), and for TRSDOS 1.3's system files.
     */
    accessPasswordHash?: number;
    /**
     * The update password, if its hash is one we can name: "" for none, or "PASSWORD". Missing if it's
     * another password, which only its hash tells of.
     */
    updatePassword?: string;
    /** The access password, if its hash is one we can name, as for updatePassword. */
    accessPassword?: string;
    /**
     * Whether the disk's directory entries keep a time stamp in bytes 0x12-0x13, where the access password
     * would go (LDOS 5.3, LS-DOS 6.3, and MultiDOS 2.10). If so, the access password can't be set ("disk attrib
     * --access-password" refuses), and accessPasswordHash is missing from the entries that hold one. The
     * same for every file on the disk.
     */
    timeStampsReplaceAccessPassword: boolean;
    /**
     * Directory entry byte 0 as stored: the attributes that osFile, hidden and protection decode, and bits
     * that only some DOSes use. Missing for TRSDOS 1.3's system files, which have no directory entries.
     */
    entryByte0?: number;
    /**
     * Directory entry byte 1 as stored, whose meaning depends on the DOS: on LDOS and TRSDOS 6, bit 7 is
     * "CREATEd", bit 6 "modified since the last backup" (MOD), bit 5 "open", bit 4 "no date", and the low
     * nibble the month; NEWDOS/80 and TRSDOS 2.3 use the bits differently, and TRSDOS 1.3 keeps the month in
     * the low nibble. "info --json --verbose" says which disks have the CREATEd and MOD bits
     * (trsdos.createdAndModifiedBits). See "Directory entries (2.3 family)" in trs80-base's FLOPPY_FORMATS.md.
     * Missing for TRSDOS 1.3's system files.
     */
    entryByte1?: number;
}

/**
 * The attributes of a file that came from a CP/M floppy.
 */
export interface CpmFileJson {
    /** Whether the file has the SYS attribute (what "--system" includes). */
    osFile: boolean;
    /** Whether DIR leaves out the file. */
    hidden: boolean;
    /** The user number, 0 to 15. */
    user: number;
    /** The attributes that are set, from "R/O", "SYS", and "ARC". */
    attributes: string[];
    /** The file's allocation blocks, in order. */
    blocks: number[];
    /** CP/M 3's creation stamp, as in "date", if the disk's date stamps record it. */
    created?: string;
    /** CP/M 3's last-access stamp, if the disk's label asks for access stamps instead of creation stamps. */
    accessed?: string;
    /** CP/M 3's last-update stamp, if the disk's date stamps record it. */
    updated?: string;
}

/**
 * The attributes of a file that came from a Percom MicroDOS floppy.
 */
export interface MicroDosFileJson {
    /** Whether the file belongs to the operating system (what "--system" includes). */
    osFile: boolean;
    /** Whether the operating system leaves the file out of its directory listing. */
    hidden: boolean;
    /** The file type, such as "Basic" or "Data". */
    type: string;
    /** The free-form remark in the directory entry. */
    remark: string;
    /** The absolute number of the file's first sector. */
    firstSector: number;
    /** The absolute number of the file's last sector. */
    lastSector: number;
}

/**
 * The attributes of a file that came from a UCSD Pascal floppy.
 */
export interface UcsdPascalFileJson {
    /** Whether the file belongs to the operating system (what "--system" includes). */
    osFile: boolean;
    /** Whether the operating system leaves the file out of its directory listing. */
    hidden: boolean;
    /** The kind of file, such as "Code" or "Text". */
    kind: string;
    /** The file's first 512-byte block. */
    firstBlock: number;
    /** The block after the file's last. */
    nextBlock: number;
}

/**
 * The attributes of a block of an MMSFORTH floppy, which we show as a file.
 */
export interface MmsForthBlockJson {
    /** Whether the block is part of the compiled system (what "--system" includes). */
    osFile: boolean;
    /** Always false: MMSFORTH has no hidden blocks. */
    hidden: boolean;
    /** The block's number. */
    block: number;
    /** The first line of a block of source text, which says what it is. Empty if the block isn't text. */
    title: string;
}

/**
 * The attributes of a file that came from a Model II TRSDOS 1.x or 2.0 floppy.
 */
export interface ModelIITrsdosFileJson {
    /** Whether the file has the system flag (what "--system" includes). */
    osFile: boolean;
    /** Whether the operating system leaves the file out of its directory listing. */
    hidden: boolean;
    /** Whether the file has the program flag (it's a load module). */
    program: boolean;
    /** The protection level, 0 to 7. */
    protectionLevel: number;
    /** The logical record length, 1 to 256. */
    lrl: number;
    /** The runs of granules. */
    extents: GranuleExtentJson[];
}

/**
 * A run of granules that a TRSDOS-II file occupies.
 */
export interface GranuleRunJson {
    /** The number of the first granule. */
    startGranule: number;
    /** The number of granules in the run. */
    count: number;
}

/**
 * The attributes of a file that came from a TRSDOS-II 4.x floppy or hard disk.
 */
export interface TrsdosIIFileJson {
    /** Whether the file has the system flag (what "--system" includes). */
    osFile: boolean;
    /** Whether the operating system leaves the file out of its directory listing. */
    hidden: boolean;
    /** The name of the file's protection level, as ATTRIB shows it, such as "KILL". */
    protection: string;
    /** Whether the file is a program (a load module) rather than data. */
    program: boolean;
    /** Whether the records are fixed-length rather than variable-length. */
    fixedRecords: boolean;
    /** The logical record length. */
    lrl: number;
    /** The subdirectory file that the entry is in, such as "SYSTEM/DIR". */
    subdirectory: string;
    /** The runs of granules, from the file's block table. */
    granuleRuns: GranuleRunJson[];
    /** What's wrong with the block tables, if neither could be read. */
    blockTableError?: string;
}

/**
 * Which part of a file that's split across the disks of a set an archive member holds.
 */
export interface XenixTarExtentJson {
    /** The number of this part, from 1. */
    part: number;
    /** The number of parts the file is split into. */
    partCount: number;
    /** The size in bytes of the whole file, all parts together. */
    fileSize: number;
}

/**
 * The attributes of a file that came from a Xenix tar floppy.
 */
export interface XenixTarFileJson {
    /** Always false: tar has no system files. */
    osFile: boolean;
    /** Always false: tar has no hidden files. */
    hidden: boolean;
    /** The permission bits in octal, always four digits, such as "0755". */
    mode: string;
    /** The owner's user ID. */
    uid: number;
    /** The owner's group ID. */
    gid: number;
    /** The type flag of the archive member: "0" for a regular file, "1" for a hard link. */
    typeFlag: string;
    /** The target of a hard link. */
    linkName?: string;
    /** Present if the member holds only a part of the file. */
    extent?: XenixTarExtentJson;
}

/**
 * The attributes of a file that came from a Xenix file system, on a floppy or a hard disk.
 */
export interface XenixFileJson {
    /** Always false: Unix has no system files. */
    osFile: boolean;
    /** Always false: nothing is hidden. */
    hidden: boolean;
    /** The permission bits in octal, always four digits, such as "0755". */
    mode: string;
    /** The owner's user ID. */
    uid: number;
    /** The owner's group ID. */
    gid: number;
    /** The inode number. */
    inode: number;
    /** The number of names the file has (its inode's link count). */
    linkCount: number;
    /** The path the file was listed under first, if this is another name for it (a hard link). */
    linkName?: string;
}

/**
 * The attributes of a file that came from an MNFS floppy.
 */
export interface MnfsFileJson {
    /** Whether the file has the system attribute. */
    osFile: boolean;
    /** Whether the file has the hidden attribute. */
    hidden: boolean;
    /** The 8.3 alias that the directory record holds, such as "S20000.DAT". */
    alias: string;
    /** The names of the attributes that are set: "read_only", "system", "hidden", "archive", "executable". */
    attributes: string[];
    /** The stored logical record length byte, where 0 means 256. */
    lrl: number;
    /** The creation time, in the format of the modified time. Missing if it's unknown. */
    created?: string;
    /** The inode number. */
    inode: number;
}

/**
 * The attributes of a file that came from an ARC or LZH archive.
 */
export interface ArcFileJson {
    /**
     * How the file is compressed: "stored", "packed", "squeezed", "crunched", "squashed", or "distilled", or another
     * name if we can't read it.
     */
    method: string;
    /** The size in bytes of the compressed file. */
    compressedSize: number;
    /** The size in bytes that the archive gives for the original file, even if the file is unreadable. */
    originalSize: number;
}

/**
 * The attributes of a file that came from an ACH archive.
 */
export interface AchFileJson {
    /** How the file is compressed: "stored", "run-length", or "Huffman". */
    method: string;
    /** The size in bytes of the compressed file. */
    compressedSize: number;
    /**
     * The size in bytes that the archive gives for the original file, plus one if it was added by an old version of
     * ARCHIVE4, which gives one too few.
     */
    originalSize: number;
}

/**
 * The attributes of a file that came from an LBR library.
 */
export interface LbrFileJson {
    /**
     * When the file was created, as "YYYY-MM-DDTHH:MM", if the library says. For a library made by the TRS-80's LU, this
     * is the day that the file was added to it, as "YYYY-MM-DD".
     */
    created?: string;
    /** When the file was last changed, as "YYYY-MM-DDTHH:MM", if the library says. */
    updated?: string;
}

/**
 * The attributes of a file that was compressed by itself on CP/M.
 */
export interface CpmCompressedFileJson {
    /** How the file is compressed: "squeezed", "CrLZH", or "crunched", which we can't read. */
    method: string;
}

/**
 * The attributes that depend on the container that a file came from. At most one is present,
 * named after the container, and none is for a file that wasn't in a container.
 */
export interface ContainerJson {
    /** The file came from a CAS or WAV file. */
    cassette?: CassetteFileJson;
    /** The file came from a TRSDOS (not Model II) floppy. */
    trsdos?: TrsdosFileJson;
    /** The file came from a CP/M floppy. */
    cpm?: CpmFileJson;
    /** The file came from a Percom MicroDOS floppy. */
    microDos?: MicroDosFileJson;
    /** The file came from a UCSD Pascal floppy. */
    ucsdPascal?: UcsdPascalFileJson;
    /** The file is a block of an MMSFORTH floppy. */
    mmsForth?: MmsForthBlockJson;
    /** The file came from a Model II TRSDOS 1.x or 2.0 floppy. */
    modelIITrsdos?: ModelIITrsdosFileJson;
    /** The file came from a TRSDOS-II 4.x floppy or hard disk. */
    trsdosII?: TrsdosIIFileJson;
    /** The file came from a Xenix tar floppy. */
    xenixTar?: XenixTarFileJson;
    /** The file came from a Xenix file system, on a floppy or a hard disk. */
    xenix?: XenixFileJson;
    /** The file came from an MNFS floppy. */
    mnfs?: MnfsFileJson;
    /** The file came from an ARC archive. */
    arc?: ArcFileJson;
    /** The file came from an ACH archive. */
    ach?: AchFileJson;
    /** The file came from an LZH archive. */
    lzh?: ArcFileJson;
    /** The file came from an LBR library. */
    lbr?: LbrFileJson;
    /** The file is what a squeezed, crunched, or CrLZH file was before it was compressed. */
    cpmCompressed?: CpmCompressedFileJson;
}

/**
 * The text version of a UCSD Pascal text file, converted to the host's format (ASCII, with newlines
 * and without the padding of the disk format).
 */
export interface HostTextJson {
    /** Length in bytes of the converted text. */
    size: number;
    /** SHA-256 of the converted text, in lowercase hexadecimal. */
    sha256: string;
    /** "extract" only: the converted text, in base64. */
    contents?: string;
}

/**
 * The text version of a file that "extract --json --text" would write as text: the file's contents with their
 * line endings converted and their trailing Ctrl-Z and NUL padding dropped.
 */
export interface TextJson {
    /** The line ending that was used, from "--text", "--crlf", and "--lf" (which never give "CR"). */
    lineEnding: "LF" | "CRLF" | "CR";
    /** Length in bytes of the converted text. */
    size: number;
    /** SHA-256 of the converted text, in lowercase hexadecimal. */
    sha256: string;
    /** The converted text, in base64. */
    contents: string;
}

/**
 * What "dir --json" and "extract --json" say about a deleted file, which they list only with "--deleted".
 */
export interface DeletedFileJson {
    /**
     * How the entry was found: "killed" for one that the DOS's KILL left, or "unreachable" for one that looks
     * live but that the directory's index doesn't list (a leftover of a copied directory sector).
     */
    kind: "killed" | "unreachable";
    /**
     * Whether the file's data is still there, judged from the file system's allocation and, where the file has a
     * structure to check, from its bytes: "recoverable" (every granule free and unclaimed, and the bytes hold
     * together if they could be checked), "doubtful" (none overwritten, but some marked used with no owner),
     * "conflict" (some granule also claimed by another deleted file, and the bytes don't settle whose),
     * "partlyOverwritten" (some granules now belong to live files, or the bytes show fill or another file's data), or
     * "overwritten" (all of them do). With "evidence" saying which.
     */
    status: "recoverable" | "doubtful" | "conflict" | "partlyOverwritten" | "overwritten";
    /**
     * Whether the entry's first byte was 00, so that its attributes (protection, hidden, system) may have been
     * lost. Most DOSes leave 00 when they delete a plain visible file, whose attributes are then right, but
     * TRSDOS 2.1 writes 00 after wiping them. "dir" doesn't show it, since it's true of most deleted files.
     */
    attributesUnknown: boolean;
    /**
     * What the status rests on: "content" if the file's bytes were checked and decided it (a CMD program, tokenized
     * BASIC program, or text file that holds together, or that shows fill, zeros, or a break), or "allocation" if it
     * rests on the allocation alone (a data file, which has no structure to check, or a file that allocation had
     * already found overwritten). Note that a "recoverable" status with "allocation" evidence is only a probable
     * one.
     */
    evidence: "content" | "allocation";
    /**
     * What the content check said, such as "CMD checked", "sector 7 holds FORMAT's fill", or "CMD ends at byte
     * 1,234 of 5,000". Present only when it has something to say.
     */
    contentNote?: string;
    /** The names of the live files that hold the file's data now, with "." before the extension. */
    overwrittenBy: string[];
    /** The names of the other deleted files that claim the same data, with "." before the extension. */
    conflictsWith: string[];
    /**
     * Whether "extract --deleted" writes this file: its data is whole as far as can be told (recoverable or
     * doubtful, not damaged, size known). TRSToolGui labels files RECOVERABLE by this. With "--include-partial",
     * "extract" also writes the partly overwritten and conflicting files, with the overwritten sectors as zeros,
     * but this stays as it is.
     */
    extractable: boolean;
    /**
     * The entry records extents but a size of 0, as a copy that ran out of space leaves, so the file's end is
     * unknown. Present only when true.
     */
    sizeUnknown?: true;
    /**
     * Why "disk IMAGE unkill" would refuse this file, from the file and the directory alone (not write protection or
     * read-only partitions, which "info" reports). Missing if it would restore it. TRSToolGui greys out its Unkill
     * command with this.
     */
    unkillRefusal?: string;
    /** Where the file's primary directory entry is. */
    directorySlot: {
        /** The entry's number in the directory (the DEC, or position in the index). */
        hitIndex: number;
        /** The directory sector that holds the entry. */
        sector: SectorPositionJson;
        /** The offset of the entry's first byte within that sector. */
        offset: number;
    };
}

/**
 * One file, as listed by "dir --json" and extracted by "extract --json". The file's contents are
 * what is stored on the disk or tape, after any decoding that the container does (such as stopping
 * CP/M text files at their Ctrl-Z, unless "--cpm-records").
 */
export interface FileJson extends ContainerJson {
    /** The file's name as decoded, with "." between the name and extension. On Xenix tar it's a path with "/". */
    name: string;
    /** Length in bytes of the file's contents. */
    size: number;
    /** SHA-256 of the file's contents, in lowercase hexadecimal. */
    sha256: string;
    /** What the file's contents decode as. */
    contentType: ContentType;
    /** A short description of the contents, such as "Basic program". */
    description: string;
    /** Missing if the contents decoded without an error. */
    error?: string;
    /**
     * What may be wrong with the contents even though they decoded, such as bad checksums in a system program, or
     * bits that couldn't be read from a WAV file.
     * Missing if nothing is.
     */
    warning?: string;
    /**
     * The date recorded in the directory, as "YYYY-MM-DD" or, if the time is recorded too,
     * "YYYY-MM-DDTHH:MM". These have no time zone, except those that end in "Z", which are UTC.
     * Some TRSDOS entries (such as TRSDOS 1.3's) record only the year and month, and then it's just
     * "YYYY-MM". Missing if the file has no date.
     */
    date?: string;
    /**
     * Why the file's contents can't be read, such as a kind of compression that isn't supported. The size is then 0.
     * Missing if they can be.
     */
    unreadable?: string;
    /** Missing if the file isn't damaged (or if it didn't come from a disk or an archive). */
    damage?: DamageJson;
    /** UCSD Pascal text files only. */
    hostText?: HostTextJson;
    /**
     * Only with "extract --json --text", and only on Scripsit documents and files that look like text (and that aren't a part of a file
     * split across Xenix disks): the contents converted to the chosen line ending. The raw "contents" are still there.
     */
    text?: TextJson;
    /** Only with --deleted, and only on deleted files. */
    deleted?: DeletedFileJson;
    /**
     * "extract" only: the file's contents, in base64. Missing for a deleted file that "extract --deleted"
     * skips: one that isn't extractable (see DeletedFileJson.extractable), unless "--include-partial" takes it. Also
     * missing for a file that's unreadable.
     */
    contents?: string;
    /**
     * "extract" only: the path of the file that "extract" would write in the output directory, with "/" between
     * the components. It doesn't include the renaming that "extract" does to avoid overwriting a file
     * of the same name in lowercase. Missing for a file that "extract" skips.
     */
    outputName?: string;
}

/**
 * What "extract --json" adds to each file.
 */
export interface ExtractJsonOptions {
    /** The line ending of "--text", or undefined without it. */
    textLineEnding?: LineEnding | undefined;
    /** Whether "--lowercase" was given. */
    lowercase: boolean;
    /** Whether "--mark-damaged" was given. */
    markDamaged: boolean;
    /** The patterns that name the files to include (see fileNameMatchesPattern()), or empty for all of them. */
    patterns: string[];
    /** Whether "--deleted" was given, which includes only the deleted files. */
    deleted: boolean;
    /** Whether "--mark-deleted" was given. */
    markDeleted: boolean;
    /** Whether "--include-partial" was given, which also takes the partly overwritten and conflicting deleted files. */
    includePartial: boolean;
}

/**
 * Convert an input file to JSON.
 *
 * @param inFile the file.
 * @param forExtract options if this is for "extract", which adds the contents and the output
 * name to the result. Undefined for "dir".
 * @param liveNames the lowercase names of the live files of the container, for naming deleted files
 * apart from them in the output name. Only for "extract".
 */
export function fileToJson(inFile: InputFile, forExtract: ExtractJsonOptions | undefined,
                           liveNames: ReadonlySet<string> = new Set()): FileJson {
    const json: FileJson = {
        name: inFile.filename,
        size: inFile.binary.length,
        sha256: sha256(inFile.binary),
        contentType: contentTypeOf(inFile.trs80File),
        description: inFile.trs80File.getDescription(),
    };
    if (inFile.trs80File.error !== undefined) {
        json.error = inFile.trs80File.error;
    }
    const warning = inFile.getWarning();
    if (warning !== undefined) {
        json.warning = warning;
    }

    const date = inFile.getJsonDate();
    if (date !== undefined) {
        json.date = date;
    }
    if (inFile.unreadable !== undefined) {
        json.unreadable = inFile.unreadable;
    }
    if (inFile.damage !== undefined) {
        json.damage = damageToJson(inFile.damage);
    }

    Object.assign(json, inFile.getJsonContainer());

    const deleted = inFile.deleted;
    if (deleted !== undefined) {
        json.deleted = {
            kind: deleted.kind,
            status: deleted.status,
            attributesUnknown: deleted.attributesUnknown,
            evidence: deleted.evidence,
            overwrittenBy: deleted.overwrittenBy,
            conflictsWith: deleted.conflictsWith,
            extractable: deleted.extractable,
            directorySlot: {
                hitIndex: deleted.directorySlot.hitIndex,
                sector: sectorPositionToJson(deleted.directorySlot.sector),
                offset: deleted.directorySlot.offset,
            },
        };
        if (deleted.contentNote !== undefined) {
            json.deleted.contentNote = deleted.contentNote;
        }
        if (deleted.sizeUnknown) {
            json.deleted.sizeUnknown = true;
        }
        if (deleted.unkillRefusal !== undefined) {
            json.deleted.unkillRefusal = deleted.unkillRefusal;
        }
    }

    // "extract" doesn't write a deleted file whose data isn't known to be intact (unless it's partial and
    // "includePartial" is set), so it has no contents.
    const extracted = forExtract !== undefined && inFile.unreadable === undefined &&
        deletedFileIsExtractable(inFile, forExtract.includePartial);

    const hostText = inFile.getHostText();
    if (hostText !== undefined) {
        json.hostText = {
            size: hostText.length,
            sha256: sha256(hostText),
        };
        if (extracted) {
            json.hostText.contents = toBase64(hostText);
        }
    }

    if (forExtract !== undefined && extracted) {
        json.contents = toBase64(inFile.binary);
        const isSplitPart = inFile instanceof XenixTarInputFile && inFile.file.extent !== undefined;
        if (forExtract.textLineEnding !== undefined && !isSplitPart) {
            const text = extractedTextForHost(inFile.trs80File, inFile.getExtractedBinary(true),
                forExtract.textLineEnding);
            if (text !== undefined) {
                json.text = {
                    lineEnding: lineEndingToString(forExtract.textLineEnding),
                    size: text.length,
                    sha256: sha256(text),
                    contents: toBase64(text),
                };
            }
        }
        json.outputName = outputPathComponents(inFile.filename, inFile.hasDirectories(),
            inFile.damage !== undefined, forExtract.lowercase, forExtract.markDamaged,
            deletedFileNeedsSuffix(inFile, forExtract.markDeleted, liveNames)).join("/");
    }

    return json;
}

/**
 * The fields common to the entries of the "infiles" array at the top of every command's JSON.
 */
export interface InfileJson {
    /** The path of the input file as given on the command line. */
    infile: string;
    /** Missing if the input was read without a problem. Otherwise the input couldn't be read, decoded, or isn't the right kind. */
    error?: string;
    /**
     * The exit status that this error alone would give, such as 3 for a file that isn't there (the list is in
     * "trs80-tool --help"). Only when error is.
     */
    errorCode?: number;
    /**
     * Warnings that the decoders logged while reading the input. For "info", also what may be wrong with its
     * contents even though they decoded (see FileJson.warning).
     */
    warnings: string[];
}

/**
 * The top level of every command's JSON, with one entry for each input file, in the order given
 * (and repeated if the file was repeated).
 */
export interface InfilesJson<T extends InfileJson> {
    infiles: T[];
}

/**
 * Print the JSON for a command, and set the exit code if any of the input files had an error: their
 * errorCode if they all have the same one, else 1.
 */
export function printInfilesJson<T extends InfileJson>(infiles: T[]): void {
    const output: InfilesJson<T> = { infiles };
    printJson(output);
    const exitCode = infilesExitCode(infiles);
    if (exitCode !== ToolExitCode.SUCCESS) {
        process.exitCode = exitCode;
    }
}

/**
 * The exit status for a command's JSON: success if none of the input files had an error, else their
 * errorCode if they all have the same one, else 1.
 */
export function infilesExitCode(infiles: InfileJson[]): ToolExitCode {
    const codes = infiles
        .filter(infile => infile.error !== undefined)
        .map(infile => infile.errorCode ?? ToolExitCode.GENERAL);
    return codes.length === 0 ? ToolExitCode.SUCCESS : combineExitCodes(codes);
}

/**
 * The fields of an infile's JSON for an error.
 */
export function infileErrorJson(error: ToolError): Pick<InfileJson, "error" | "errorCode"> {
    return { error: error.fullText(), errorCode: toolErrorExitCode(error) };
}

/**
 * The JSON for one input file of "dir --json" and "extract --json".
 */
export interface FilesInfileJson extends InfileJson {
    /**
     * The name and version of the floppy's operating system, or of the first partition's on a hard disk,
     * whose files are in a directory for each partition, usually named for the partition's disk ("HARDA/"). Missing if the input isn't a floppy
     * or hard disk.
     */
    os?: string;
    /**
     * The files in the input, in directory order. If the input isn't a container (a floppy, CAS file, or
     * WAV file), "dir" lists the input itself as the only file. Empty if the input had an error.
     */
    files: FileJson[];
    /**
     * Only for "extract" on an MNFS floppy that has empty directories (ones with no file anywhere below them) that
     * the patterns select: their paths, such as "DOCS/OLD", parents first. Extracting writes them as directories,
     * which no file's path would make. Missing if there are none.
     */
    emptyDirectories?: string[];
    /** Only with --deleted: whether this input's deleted files can be listed, and a note about them. */
    deletedFiles?: DeletedFilesSummaryJson;
}

/**
 * What "dir --json" and "extract --json" say about the deleted files of one input, with --deleted.
 */
export interface DeletedFilesSummaryJson {
    /** False on file systems whose deleted files can't be listed yet (everything but the TRSDOS family). */
    supported: boolean;
    /**
     * Why none are listed, or why they can't be. Missing when there's nothing to say. On a hard disk each
     * partition's note starts with its directory name.
     */
    note?: string;
}

/**
 * Load an input file and convert the files in it to JSON. A ToolError becomes the entry's error.
 *
 * @param inFilename the file to load.
 * @param includeSystemFiles whether to include system files from floppies.
 * @param cpmWholeRecords whether CP/M files keep their whole 128-byte records.
 * @param forExtract options if this is for "extract", which needs the input to be a container, includes
 * only the files that match its patterns (an error if a pattern matches none), and adds the contents to
 * each file. Undefined for "dir".
 * @param cpmFormat the CP/M layout to read floppies with (--cpm-format), or undefined to detect it.
 * @param includeDeleted whether to list deleted files after the live ones (--deleted). For "extract" the
 * files to choose from are then only the deleted ones.
 */
export function filesInfileJson(inFilename: string, includeSystemFiles: boolean, cpmWholeRecords: boolean,
                                forExtract: ExtractJsonOptions | undefined,
                                cpmFormat?: CpmVerifiedLayout, includeDeleted = false): FilesInfileJson {

    const {result, warnings} = captureLogs((): Omit<FilesInfileJson, "warnings"> => {
        try {
            const {inFiles, isContainer, os, deletedSummary, emptyDirectories} = loadInputFile(inFilename,
                includeSystemFiles, cpmWholeRecords, cpmFormat, includeDeleted);
            if (forExtract !== undefined && !isContainer) {
                throw notContainerError(inFilename);
            }

            let chosenFiles = inFiles;
            let chosenDirectories: string[] = [];
            const liveNames = liveFileNames(inFiles);
            if (forExtract !== undefined) {
                // With --deleted, names and wildcards match only deleted files.
                const candidates = forExtract.deleted ? inFiles.filter(inFile => inFile.deleted !== undefined) : inFiles;
                const { selected, unmatchedPattern } = forExtract.deleted ?
                    selectDeletedInputFiles(candidates, forExtract.patterns) :
                    selectInputFiles(candidates, forExtract.patterns);
                chosenDirectories = forExtract.deleted ? [] : selectEmptyDirectories(emptyDirectories, forExtract.patterns);
                // A pattern that matches no file is fine if it names an empty directory.
                const missedPattern = unmatchedPattern === undefined ? undefined :
                    forExtract.patterns.find(pattern => !emptyDirectories.some(directory => patternMatchesDirectory(directory, pattern)) &&
                        (forExtract.deleted ? selectDeletedInputFiles(candidates, [pattern]) :
                            selectInputFiles(candidates, [pattern])).unmatchedPattern !== undefined);
                if (missedPattern !== undefined) {
                    throw new ToolError("No file in \"" + inFilename + "\" matches \"" + missedPattern + "\"",
                        ToolErrorKind.NOT_FOUND);
                }
                chosenFiles = selected;
            }

            const files = chosenFiles.map(inFile => fileToJson(inFile, forExtract, liveNames));
            const infile: Omit<FilesInfileJson, "warnings"> = os === undefined ?
                { infile: inFilename, files } : { infile: inFilename, os, files };
            if (chosenDirectories.length > 0) {
                infile.emptyDirectories = chosenDirectories;
            }
            if (includeDeleted && deletedSummary !== undefined) {
                infile.deletedFiles = deletedSummary.note === undefined ? {supported: deletedSummary.supported} :
                    {supported: deletedSummary.supported, note: deletedSummary.note};
            }
            return infile;
        } catch (e) {
            if (!(e instanceof ToolError)) {
                throw e;
            }
            return { infile: inFilename, files: [], ...infileErrorJson(e) };
        }
    });

    return { ...result, warnings };
}
