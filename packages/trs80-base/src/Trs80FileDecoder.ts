import {BasicProgram, decodeBasicProgram, parseBasicText} from "./Basic.js";
import {BasicDialect} from "./BasicDialect.js";
import {Cassette, decodeCassette} from "./Cassette.js";
import {CmdProgram, decodeCmdProgram} from "./CmdProgram.js";
import {RawBinaryFile} from "./RawBinaryFile.js";
import {decodeJv1FloppyDisk, Jv1FloppyDisk} from "./Jv1FloppyDisk.js";
import {decodeJv3FloppyDisk, Jv3FloppyDisk} from "./Jv3FloppyDisk.js";
import {decodeDmkFloppyDisk, DmkFloppyDisk, explainEmptyDmk} from "./DmkFloppyDisk.js";
import {decodeSystemProgram, SystemProgram} from "./SystemProgram.js";
import {decodeScpFloppyDisk, ScpFloppyDisk} from "./ScpFloppyDisk.js";
import {decodeHfeFloppyDisk, HFE_V1_MAGIC, HfeFloppyDisk} from "./HfeFloppyDisk.js";
import {decodeHxcMfmFloppyDisk, HXC_MFM_MAGIC, HxcMfmFloppyDisk} from "./HxcMfmFloppyDisk.js";
import {decodeXenixHardDisk, XenixHardDisk} from "./XenixHardDisk.js";
import {decodeTrsdosIIHardDisk, TrsdosIIHardDisk} from "./TrsdosIIHardDisk.js";
import {decodeF48HardDisk, isF48HardDisk} from "./F48HardDisk.js";
import {decodeEmuHardDisk, isEmuHardDisk} from "./EmuHardDisk.js";
import {decodeImdFloppyDisk, ImdFloppyDisk} from "./ImdFloppyDisk.js";
import {decodeLevel1Program, Level1Program} from "./Level1Program.js";
import {decodeEdtasmFile, EdtasmFile} from "./EdtasmFile.js";
import {decodeZeusFile, ZeusFile} from "./ZeusFile.js";
import {decodeScripsitFile, ScripsitFile} from "./ScripsitFile.js";
import {ArcArchive, decodeArcArchive} from "./ArcArchive.js";
import {AchArchive, decodeAchArchive} from "./AchArchive.js";
import {decodeLbrArchive, LbrArchive} from "./LbrArchive.js";
import {decodeLzhArchive, LzhArchive} from "./LzhArchive.js";
import {CpmCompressedFile, decodeCpmCompressedFile} from "./CpmCompressedFile.js";
import {decodeTextFile, TextFile} from "./TextFile.js";
import {decodeBootSector, BootSector} from "./BootSector.js";
import {decodeTrsdosDirectoryFile, TrsdosDirectoryFile} from "./TrsdosDirectoryFile.js";
import {type FloppyDecodeOptions} from "./FloppyDisk.js";
import {decodeHdvHardDisk, HdvHardDisk} from "./HdvHardDisk.js";
import {decodeHiResScreen, HiResScreen, isHiResScreenExtension} from "./HiResScreen.js";
import {uncompressFile} from "./Gzip.js";
import {matchesAscii} from "./DiskUtils.js";

/**
 * The various floppy formats we support.
 */
export type Trs80Floppy = Jv1FloppyDisk |
    Jv3FloppyDisk |
    DmkFloppyDisk |
    ScpFloppyDisk |
    HfeFloppyDisk |
    HxcMfmFloppyDisk |
    ImdFloppyDisk;

/**
 * The hard disk formats we support.
 */
export type Trs80HardDisk = HdvHardDisk;

/**
 * All the possible programs we can decode.
 */
export type Trs80File = BasicProgram |
    Trs80Floppy |
    Trs80HardDisk |
    XenixHardDisk |
    TrsdosIIHardDisk |
    Cassette |
    SystemProgram |
    CmdProgram |
    RawBinaryFile |
    Level1Program |
    EdtasmFile |
    ZeusFile |
    ScripsitFile |
    ArcArchive |
    AchArchive |
    LbrArchive |
    LzhArchive |
    CpmCompressedFile |
    TextFile |
    BootSector |
    TrsdosDirectoryFile |
    HiResScreen;

const CLASS_NAME_TO_EXTENSION = {
    BasicProgram: ".BAS",
    Cassette: ".CAS",
    CmdProgram: ".CMD",
    DmkFloppyDisk: ".DMK",
    ScpFloppyDisk: ".SCP",
    HfeFloppyDisk: ".HFE",
    HxcMfmFloppyDisk: ".MFM",
    ImdFloppyDisk: ".IMD",
    Jv1FloppyDisk: ".JV1",
    Jv3FloppyDisk: ".JV3",
    HdvHardDisk: ".HDV",
    XenixHardDisk: ".DSK",
    TrsdosIIHardDisk: ".DSK",
    RawBinaryFile: ".BIN",
    SystemProgram: ".3BN",
    Level1Program: ".L1",
    EdtasmFile: ".ASM",
    ZeusFile: ".ASM",
    ScripsitFile: ".SCR",
    ArcArchive: ".ARC",
    AchArchive: ".ACH",
    LbrArchive: ".LBR",
    LzhArchive: ".LZH",
    // These have the extension of the original file with its second letter changed, so there's no one extension.
    CpmCompressedFile: ".BIN",
    TextFile: ".TXT",
    BootSector: ".SYS",
    TrsdosDirectoryFile: ".SYS",
    HiResScreen: ".HR",
};

/**
 * Get the upper-case extension for the given file, including the period.
 */
export function getTrs80FileExtension(trs80File: Trs80File): string {
    return CLASS_NAME_TO_EXTENSION[trs80File.className] ?? ".BIN";
}

/**
 * Get the extension of the filename, including the dot, in upper case, or
 * an empty string if the filename does not contain an extension.
 */
function getFilenameExtension(filename: string): string {
    // Strip pathname, in case the filename has no dot but a path component does.
    // Not sure if we need to support backslash here.
    const slash = filename.lastIndexOf("/");
    if (slash >= 0) {
        filename = filename.substring(slash + 1);
    }

    // Look for extension.
    const dot = filename.lastIndexOf(".");

    // If the dot is at position 0, then it's just a hidden file, not an extension.
    return dot > 0 ? filename.substring(dot).toUpperCase() : "";
}

// Floppy decoding when we're guessing the format: having a boot track is part of what tells a disk
// image from other data.
const GUESSED_FORMAT_OPTIONS: FloppyDecodeOptions = {
    requireBootTrack: true,
};

// Floppy decoding when the extension names the format: a missing boot track is allowed, because some
// disks were imaged with an unreadable track 0 but have files that can still be read.
const NAMED_FORMAT_OPTIONS: FloppyDecodeOptions = {
    requireBootTrack: false,
};

/**
 * Decode a file that's known to be a floppy disk, but not what kind specifically.
 */
function decodeDsk(binary: Uint8Array): Trs80File | undefined {
    // TODO see trs_disk.c:trs_disk_emutype()
    // TODO see DiskDrive.cpp:Dectect_JV1, etc.

    let trs80File: Trs80File | undefined;

    trs80File = decodeDmkFloppyDisk(binary, GUESSED_FORMAT_OPTIONS);
    if (trs80File !== undefined) {
        return trs80File;
    }

    // JV3 before JV1: JV1 has no header and accepts any multiple of a track's length, which a
    // JV3 file can be by coincidence. A JV1 disk is very unlikely to pass as JV3, which needs
    // 2,901 plausible, distinct header entries; a boot sector's 00 FE fails the first one.
    // See "Image formats" in FLOPPY_FORMATS.md.
    trs80File = decodeJv3FloppyDisk(binary, GUESSED_FORMAT_OPTIONS);
    if (trs80File !== undefined) {
        return trs80File;
    }

    trs80File = decodeJv1FloppyDisk(binary);
    if (trs80File !== undefined) {
        return trs80File;
    }

    return undefined;
}

/**
 * Whether the Trs80File object is one of the floppy disk types.
 */
export function isFloppy(trs80File: Trs80File): trs80File is Trs80Floppy {
    const className = trs80File.className;

    return className === "Jv1FloppyDisk" ||
        className === "Jv3FloppyDisk" ||
        className === "DmkFloppyDisk" ||
        className === "ScpFloppyDisk" ||
        className === "HfeFloppyDisk" ||
        className === "HxcMfmFloppyDisk" ||
        className === "ImdFloppyDisk";
}

/**
 * Whether the Trs80File object is one of the hard disk types.
 */
export function isHardDisk(trs80File: Trs80File): trs80File is Trs80HardDisk {
    return trs80File.className === "HdvHardDisk";
}

/**
 * Options for the {@link decodeTrs80File} function.
 */
export interface DecodeTrs80FileOptions {
    // Optional filename, to help with the decoding. If missing or empty, the type will be
    // inferred entirely from the contents.
    filename?: string;

    // Whether to disassemble program files and include the disassembly in the annotations.
    disassemble?: boolean;

    // The Basic that a tokenized Basic program is for (the header can't say), and that Basic text is
    // tokenized for. Defaults to the Model III's.
    basicDialect?: BasicDialect;
}

const DECODE_TRS80_FILE_OPTIONS_DEFAULTS: Required<DecodeTrs80FileOptions> = {
    filename: "",
    disassemble: false,
    basicDialect: BasicDialect.MODEL_III,
};

/**
 * Top-level decoder for any TRS-80 file. A file whose name ends in ".gz" is decompressed first, and decoded
 * by the rest of its name (see Gzip.ts). The decoded file's binary is then the decompressed bytes.
 *
 * @param binary the bytes of the file.
 * @param options optional object to control decoding.
 * @returns the decoded file. A ".gz" file that isn't valid gzip data is a {@link RawBinaryFile} of the
 * compressed bytes with an error.
 */
export function decodeTrs80File(binary: Uint8Array, options?: DecodeTrs80FileOptions): Trs80File {
    const { filename, disassemble, basicDialect } = {
        ... DECODE_TRS80_FILE_OPTIONS_DEFAULTS,
        ... options,
    };

    let uncompressed;
    try {
        uncompressed = uncompressFile(filename, binary);
    } catch (e: any) {
        return new RawBinaryFile(binary, e.message ?? String(e));
    }

    return decodeUncompressedFile(uncompressed.bytes, uncompressed.name, disassemble, basicDialect);
}

/**
 * A DMK image with no sectors, as a raw file with an error that says so, or undefined if it isn't one.
 */
function decodeEmptyDmk(binary: Uint8Array): RawBinaryFile | undefined {
    const error = explainEmptyDmk(binary);
    return error === undefined ? undefined : new RawBinaryFile(binary, error);
}

/**
 * Whether a file's name says that it's raw bytes, whatever they look like.
 *
 * @param extension the extension, from getFilenameExtension().
 */
function isRawByName(extension: string): boolean {
    return extension === ".BIN" || extension === ".ROM";
}

/**
 * Decode a file that isn't what its extension says, or has an extension that says nothing: an archive or a compressed
 * file, a Scripsit document, plain text if it looks like it, and raw bytes otherwise. See ARCHIVE_FORMATS.md for the
 * archives that we don't read.
 */
function decodeTextOrRaw(binary: Uint8Array, extension: string):
    LzhArchive | ArcArchive | AchArchive | LbrArchive | CpmCompressedFile | ScripsitFile | TextFile | RawBinaryFile {

    // LZH comes before ARC because its header can look like one of ARC's, which has less to check.
    const decoded = isRawByName(extension) ? undefined :
        decodeLzhArchive(binary) ?? decodeArcArchive(binary) ?? decodeAchArchive(binary) ??
        decodeLbrArchive(binary) ?? decodeCpmCompressedFile(binary) ?? decodeScripsitFile(binary) ??
        decodeTextFile(binary);
    return decoded ?? new RawBinaryFile(binary);
}

/**
 * Decode any TRS-80 file that isn't compressed.
 *
 * @param binary the bytes of the file.
 * @param filename the file's name, whose extension helps with decoding, or the empty string.
 * @param disassemble whether to disassemble program files.
 * @param basicDialect the Basic of tokenized and text Basic programs.
 */
function decodeUncompressedFile(binary: Uint8Array, filename: string, disassemble: boolean,
                                basicDialect: BasicDialect): Trs80File {

    // A file with no bytes is no program of any kind (the empty text would otherwise decode as a BASIC program with
    // no lines).
    if (binary.length === 0) {
        return new RawBinaryFile(binary);
    }

    let trs80File: Trs80File | undefined;
    const extension = getFilenameExtension(filename);

    // HxC's two formats start with a distinctive signature, so they're recognized whatever the file is named:
    // some are misnamed, such as an HxC MFM file named .IMD.
    const hfeSignature = matchesAscii(binary, 0, HFE_V1_MAGIC);
    if (hfeSignature || extension === ".HFE") {
        return decodeHfeFloppyDisk(binary, NAMED_FORMAT_OPTIONS) ?? decodeTextOrRaw(binary, extension);
    }
    const hxcMfmSignature = matchesAscii(binary, 0, HXC_MFM_MAGIC);
    if (hxcMfmSignature || extension === ".MFM") {
        return decodeHxcMfmFloppyDisk(binary, NAMED_FORMAT_OPTIONS) ?? decodeTextOrRaw(binary, extension);
    }

    // So is the MFM emulator's hard disk format, though we only read its Xenix and TRSDOS-II disks.
    const emuSignature = isEmuHardDisk(binary);
    if (emuSignature || extension === ".EMU") {
        return decodeEmuHardDisk(binary) ?? decodeTextOrRaw(binary, extension);
    }

    // The 8-inch FreHD's hard disks (F48) have HDV's header, usually in a file named "hard4-0". We read their Xenix
    // and TRSDOS-II disks. Others fall through to the HDV decoder, which rejects them.
    const f48Signature = isF48HardDisk(binary);
    if (f48Signature) {
        const f48HardDisk = decodeF48HardDisk(binary);
        if (f48HardDisk !== undefined) {
            return f48HardDisk;
        }
    }

    // Xenix hard disks are raw dumps, usually named .DSK, recognized by their volume header.
    const xenixHardDisk = decodeXenixHardDisk(binary);
    if (xenixHardDisk !== undefined) {
        return xenixHardDisk;
    }

    // So are TRSDOS-II hard disks, which have no signature, so they're recognized by their file system.
    const trsdosIIHardDisk = decodeTrsdosIIHardDisk(binary);
    if (trsdosIIHardDisk !== undefined) {
        return trsdosIIHardDisk;
    }

    if (extension === ".JV1") {
        return decodeJv1FloppyDisk(binary) ?? decodeTextOrRaw(binary, extension);
    }

    if (extension === ".JV3") {
        return decodeJv3FloppyDisk(binary, NAMED_FORMAT_OPTIONS) ?? decodeTextOrRaw(binary, extension);
    }

    if (extension === ".DSK") {
        return decodeDsk(binary) ?? decodeTextOrRaw(binary, extension);
    }

    if (extension === ".DMK") {
        // Some JV3 images in circulation are named .DMK. The JV3 decoder rejects anything
        // without a plausible sector directory, so it's safe as a fallback. Both are tried as
        // though guessing first, so that a DMK parse of a JV3 file that happens to find a few
        // sectors can't steal it. Only then do we accept a DMK with no boot track.
        return decodeDmkFloppyDisk(binary, GUESSED_FORMAT_OPTIONS) ??
            decodeJv3FloppyDisk(binary, GUESSED_FORMAT_OPTIONS) ??
            decodeDmkFloppyDisk(binary, NAMED_FORMAT_OPTIONS) ??
            decodeEmptyDmk(binary) ??
            decodeTextOrRaw(binary, extension);
    }

    if (extension === ".SCP") {
        return decodeScpFloppyDisk(binary, NAMED_FORMAT_OPTIONS) ?? decodeTextOrRaw(binary, extension);
    }

    if (extension === ".IMD") {
        return decodeImdFloppyDisk(binary, NAMED_FORMAT_OPTIONS) ?? decodeTextOrRaw(binary, extension);
    }

    if (extension === ".HDV") {
        return decodeHdvHardDisk(binary) ?? decodeTextOrRaw(binary, extension);
    }

    // "Model III BiNary" format, invented by George Phillips for trs80gp.
    // Rarely used as a stand-alone file, usually just embedded in .CAS files.
    if (extension === ".3BN") {
        return decodeSystemProgram(binary, disassemble) ?? decodeTextOrRaw(binary, extension);
    }

    if (extension === ".CMD") {
        return decodeCmdProgram(binary) ?? decodeTextOrRaw(binary, extension);
    }

    // Hi-res screens have no header, so they're only recognized by their extension and size. Files
    // with these extensions that aren't screens (often fonts) are decoded as anything else would be.
    if (isHiResScreenExtension(extension)) {
        const hiResScreen = decodeHiResScreen(binary, extension);
        if (hiResScreen !== undefined) {
            return hiResScreen;
        }
    }

    if (extension === ".SYS") {
        const bootSector = decodeBootSector(binary);
        if (bootSector !== undefined) {
            return bootSector;
        }

        // DIR/SYS, the file that a TRSDOS 2.3 layout disk lists its own directory as.
        const directoryFile = decodeTrsdosDirectoryFile(binary);
        if (directoryFile !== undefined) {
            return directoryFile;
        }
        // Not a boot sector or a directory, we'll later check if it's a CMD file.
    }

    // Hard disk images come with other names, or none, as FreHD's "hard4-0". Their magic number
    // is distinctive, so there's little risk in trying this early.
    trs80File = decodeHdvHardDisk(binary);
    if (trs80File !== undefined) {
        return trs80File;
    }

    // Cassette decoding can be a bit too eager, so be more strict if we don't have the right extension.
    const strictCassetteDecoding = extension !== ".CAS";
    trs80File = decodeCassette(binary, strictCassetteDecoding, disassemble);
    if (trs80File !== undefined) {
        return trs80File;
    }

    trs80File = decodeCmdProgram(binary);
    if (trs80File !== undefined && trs80File.isProbablyCmdProgram()) {
        return trs80File;
    }

    trs80File = decodeBasicProgram(binary, basicDialect);
    if (trs80File !== undefined) {
        return trs80File;
    }

    // EDTASM before Level 1, whose test (the addresses in the first four bytes against the file's length) a
    // file with no EDTASM header can pass: line number 00100's digits make a 256-byte program.
    trs80File = decodeEdtasmFile(binary);
    if (trs80File !== undefined) {
        return trs80File;
    }

    // Zeus's records also come before Level 1. They're checked end to end, so other files don't pass.
    trs80File = decodeZeusFile(binary);
    if (trs80File !== undefined) {
        return trs80File;
    }

    // A file compressed on CP/M can pass the Level 1 test too, if the sum in its header happens to fit its length.
    trs80File = isRawByName(extension) ? undefined : decodeCpmCompressedFile(binary);
    if (trs80File !== undefined) {
        return trs80File;
    }

    trs80File = decodeLevel1Program(binary);
    if (trs80File !== undefined) {
        return trs80File;
    }

    const basicBinary = parseBasicText(binary, basicDialect);
    if (basicBinary instanceof Uint8Array) {
        trs80File = decodeBasicProgram(basicBinary, basicDialect);
        if (trs80File !== undefined) {
            return trs80File;
        }
    }

    return decodeTextOrRaw(binary, extension);
}

/**
 * Decode a binary that originated on a cassette.
 */
export function decodeTrs80CassetteFile(binary: Uint8Array, disassemble: boolean): Trs80File {
    let trs80File: Trs80File | undefined;

    trs80File = decodeSystemProgram(binary, disassemble);
    if (trs80File !== undefined) {
        return trs80File;
    }

    trs80File = decodeBasicProgram(binary);
    if (trs80File !== undefined) {
        return trs80File;
    }

    // EDTASM before Level 1, whose test (the addresses in the first four bytes against the file's length) a
    // file with no EDTASM header can pass: line number 00100's digits make a 256-byte program.
    trs80File = decodeEdtasmFile(binary);
    if (trs80File !== undefined) {
        return trs80File;
    }

    trs80File = decodeLevel1Program(binary);
    if (trs80File !== undefined) {
        return trs80File;
    }

    // Never a text file, even if it looks like one. Data has no end marker, so it runs into the next file's leader,
    // and a high-speed leader's 0x55 bytes would pass as text too (they're the letter U).
    return new RawBinaryFile(binary);
}
