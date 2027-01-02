import {
    BASIC_HEADER_BYTE, BASIC_TAPE_HEADER_BYTE, BasicDialect, basicDialectToString, BasicProgram, decodeBasicProgram,
    decodeScripsitFile, decodeTrs80File, guessBasicDialect, isZeusSource, parseBasicText, type Trs80File,
} from "trs80-base";
import {concatByteArrays} from "teamten-ts-utils";
import {assertNever} from "z80-base";
import {DiskError} from "./DiskError.js";
import {pluralizeWithCount} from "./Plural.js";

/**
 * Host file extensions (lower case, with the period) whose files are text, so that the "disk add"
 * command converts their line endings (LF or CRLF on the host) to the CR that TRS-80 text files use.
 * Any other extension (other than .bas, .cas, and .3bn, which have their own conversions) is copied
 * as it is. So are files that only have the name of a text file (see {@link isTextByName}).
 */
export const TEXT_FILE_EXTENSIONS: readonly string[] =
    [".txt", ".asm", ".jcl", ".doc", ".hlp", ".lst", ".fix", ".src"];

/**
 * The extension of a file name without directories, including the period, as path.posix.extname() gives
 * it: from the last period to the end, or an empty string if there's no period or the only one is the
 * name's first character.
 */
export function extensionOf(name: string): string {
    const index = name.lastIndexOf(".");
    return index <= 0 ? "" : name.substring(index);
}

/**
 * The name of a file without its extension, as path.posix.parse().name gives it for a name without
 * directories.
 */
export function stemOf(name: string): string {
    return name.substring(0, name.length - extensionOf(name).length);
}

const CR = 0x0D;
const LF = 0x0A;

/**
 * Options that control how a host file is converted for the disk.
 */
export interface ImportOptions {
    /** Keep BASIC programs as text (with CR line endings) instead of tokenizing them. */
    ascii: boolean;
    /** Copy every file exactly as it is, with no conversion. */
    raw: boolean;
    /** Treat every file as text, whatever its extension: convert its line endings to CR, and nothing else. */
    text: boolean;
    /**
     * The BASIC that the disk's programs are for: BASIC text is tokenized for it, and a tokenized program that
     * is clearly for the other one is converted. It's also the one that a tokenized program's tokens are read as
     * when the bytes don't say which BASIC they're for.
     */
    basic: BasicDialect;
    /**
     * The BASIC of the disk that the file was copied from, when it came from one, or undefined. A tokenized
     * program whose bytes don't say which BASIC they're for is read as this one's rather than the disk's, so that
     * a program copied from a Model I or III disk to a Model 4 disk is converted.
     */
    sourceBasic?: BasicDialect | undefined;
}

/**
 * The result of converting a host file for the disk.
 */
export interface ImportResult {
    /** The bytes to store on the disk. */
    contents: Uint8Array;
    /**
     * The TRSDOS extension (upper case, without a period) that the file should have if the user
     * didn't name it, because the conversion changed what kind of file it is (such as "CMD" for a
     * converted system program). Undefined to keep the host file's extension.
     */
    extension: string | undefined;
    /** What was done, one sentence each, such as "Tokenized hello.bas.". Empty if nothing changed. */
    messages: string[];
    /** The same sentences worded for a preview, before the file is added, such as "Tokenizes hello.bas.". */
    plannedMessages: string[];
    /**
     * What may be wrong with the file, which the converted one no longer shows, such as "game.cas: bad checksum in
     * 1 of 3 blocks" (without a period). Empty if nothing is.
     */
    warnings: string[];
}

/**
 * One thing that a conversion did, worded both ways: as done, for after the file is added, and as planned, for a
 * preview.
 */
interface ConversionNote {
    done: string;
    planned: string;
}

/**
 * A note that the file was converted, such as "Converted hello.txt to a CMD program.".
 *
 * @param what what follows the verb, without the period.
 */
function convertedNote(what: string): ConversionNote {
    return {done: "Converted " + what + ".", planned: "Converts " + what + "."};
}

/**
 * A note that the file was tokenized, such as "Tokenized hello.bas.".
 *
 * @param what what follows the verb, without the period.
 */
function tokenizedNote(what: string): ConversionNote {
    return {done: "Tokenized " + what + ".", planned: "Tokenizes " + what + "."};
}

/**
 * Make an import's result from its notes.
 *
 * @param contents the bytes to store.
 * @param extension the extension the file should have, or undefined to keep the host file's.
 * @param notes what the conversion did.
 * @param warnings what may be wrong with the file (see {@link ImportResult.warnings}).
 */
function makeImportResult(contents: Uint8Array, extension: string | undefined, notes: readonly ConversionNote[],
                          warnings: string[] = []): ImportResult {
    return {
        contents,
        extension,
        messages: notes.map(note => note.done),
        plannedMessages: notes.map(note => note.planned),
        warnings,
    };
}

/**
 * Whether a host file is text, going by its extension. Source saved by Zeus and the documents of the Scripsit word
 * processors aren't, whatever their extensions, since they hold bytes such as 0Ah that aren't line endings.
 *
 * @param hostExtension the file's extension, in lower case, with the period.
 * @param bytes the file's contents.
 */
function isTextByName(hostExtension: string, bytes: Uint8Array): boolean {
    return TEXT_FILE_EXTENSIONS.includes(hostExtension) && !isZeusSource(bytes) && decodeScripsitFile(bytes) === undefined;
}

/**
 * Convert a host file's bytes into what the disk should hold, depending on what kind of file it
 * is (see the "add" command in the site's documentation): BASIC text is tokenized, system programs
 * become CMD programs, text files get CR line endings, and everything else is unchanged.
 *
 * @param hostName the host file's name without directories, which is used in messages and whose extension
 * says what kind of file it is.
 * @param bytes the host file's contents.
 * @param options the conversion options.
 * @returns the converted file.
 * @throws DiskError if the file can't be converted, or the options contradict each other.
 */
export function importHostFile(hostName: string, bytes: Uint8Array, options: ImportOptions): ImportResult {
    checkImportOptions(options);

    if (options.raw) {
        return makeImportResult(bytes, undefined, []);
    }
    if (options.text) {
        return importTextFile(hostName, bytes);
    }

    const hostExtension = extensionOf(hostName).toLowerCase();

    if (hostExtension === ".bas") {
        return importBasicFile(hostName, bytes, options.ascii, options.basic, options.sourceBasic);
    } else if (hostExtension === ".cas") {
        return importCassetteFile(hostName, bytes, options.ascii, options.basic);
    } else if (hostExtension === ".3bn") {
        return importSystemProgramFile(hostName, bytes);
    } else if (isTextByName(hostExtension, bytes)) {
        return importTextFile(hostName, bytes);
    } else {
        return makeImportResult(bytes, undefined, []);
    }
}

const CTRL_Z = 0x1A;

/**
 * Convert a host file's bytes for a CP/M disk, which keeps text as it is on the host except for its line endings
 * (see the "add" command in the site's documentation): text files (--text, an extension in TEXT_FILE_EXTENSIONS, or a
 * .bas file that isn't tokenized MBASIC, which starts with 0xFF) get CR LF line endings and end with one Ctrl-Z, and
 * everything else, including .cas and .3bn files, is copied as it is. The writer pads the last record with Ctrl-Z.
 * BASIC isn't tokenized, since a CP/M disk's BASIC does its own.
 *
 * @param hostName the host file's name without directories, which is used in messages and whose extension says
 * what kind of file it is.
 * @param bytes the host file's contents.
 * @param options the conversion options. --ascii is refused, since the caller says so before it gets here.
 * @throws DiskError if the options contradict each other or ask for --ascii.
 */
export function importCpmHostFile(hostName: string, bytes: Uint8Array, options: ImportOptions): ImportResult {
    checkImportOptions(options);
    if (options.ascii) {
        throw new DiskError("--ascii doesn't apply to CP/M disks, where .bas files are text unless they're tokenized");
    }

    let isText: boolean;
    if (options.raw) {
        isText = false;
    } else if (options.text) {
        isText = true;
    } else {
        const hostExtension = extensionOf(hostName).toLowerCase();
        if (hostExtension === ".bas") {
            // Tokenized MBASIC starts with 0xFF.
            isText = bytes.length === 0 || bytes[0] !== BASIC_HEADER_BYTE;
        } else {
            isText = isTextByName(hostExtension, bytes);
        }
    }
    // A file of no bytes stays one: a lone Ctrl-Z would make it a record.
    if (!isText || bytes.length === 0) {
        return makeImportResult(bytes, undefined, []);
    }

    const contents = convertToCpmText(bytes);
    const notes = contents.length !== bytes.length || contents.some((b, i) => b !== bytes[i]) ?
        [convertedNote("line endings of " + hostName)] : [];
    return makeImportResult(contents, undefined, notes);
}

/**
 * Convert LF and CRLF line endings to CRLF, leave a lone CR alone, and end with one Ctrl-Z unless the text already
 * does.
 *
 * @param bytes the text.
 * @returns a new array.
 */
function convertToCpmText(bytes: Uint8Array): Uint8Array {
    const out: number[] = [];
    for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i];
        if (b === CR && i + 1 < bytes.length && bytes[i + 1] === LF) {
            out.push(CR, LF);
            i++;
        } else if (b === LF) {
            out.push(CR, LF);
        } else {
            out.push(b);
        }
    }
    if (out.length === 0 || out[out.length - 1] !== CTRL_Z) {
        out.push(CTRL_Z);
    }
    return Uint8Array.from(out);
}

/**
 * Convert a host file's bytes into what an MNFS disk should hold. MNFS files are copied byte for byte, whatever the
 * file is (see FILES_AND_PROGRAMS.md in the format's package), so BASIC isn't tokenized and system programs aren't
 * converted. Only --text, which the user has to ask for, converts the line endings to CR.
 *
 * @param hostName the host file's name without directories, for the message.
 * @param bytes the host file's contents.
 * @param options the conversion options. Only text matters here; binary says what is done anyway.
 * @returns the file's contents and what was done to them.
 * @throws DiskError if --ascii was given, or the options contradict each other.
 */
export function importMnfsHostFile(hostName: string, bytes: Uint8Array, options: ImportOptions): ImportResult {
    checkImportOptions(options);
    if (options.ascii) {
        throw new DiskError("--ascii doesn't apply to MNFS disks, which keep BASIC programs as they are; use --text " +
            "to convert a text file's line endings");
    }
    if (!options.text) {
        return makeImportResult(bytes, undefined, []);
    }
    return importTextFile(hostName, bytes);
}

/**
 * Check that the conversion options don't contradict each other: --raw turns off every conversion, which
 * --ascii and --text ask for.
 *
 * @throws DiskError if they do.
 */
export function checkImportOptions(options: Pick<ImportOptions, "ascii" | "raw" | "text">): void {
    if (options.raw && options.ascii) {
        throw new DiskError("Use either --ascii or --raw, not both");
    }
    if (options.raw && options.text) {
        throw new DiskError("Use either --text or --raw, not both");
    }
}

/**
 * Convert the line endings of a text file to CR.
 *
 * @param hostName the host file's name, for the message.
 * @param bytes the host file's contents.
 */
function importTextFile(hostName: string, bytes: Uint8Array): ImportResult {
    const contents = convertLineEndings(bytes);
    const notes: ConversionNote[] = [];
    if (contents.length !== bytes.length || contents.some((b, i) => b !== bytes[i])) {
        notes.push(convertedNote("line endings of " + hostName));
    }
    return makeImportResult(contents, undefined, notes);
}

/**
 * Convert LF and CRLF line endings to CR. A lone CR is left alone.
 *
 * @param bytes the text.
 * @returns a new array.
 */
export function convertLineEndings(bytes: Uint8Array): Uint8Array {
    const out: number[] = [];
    for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i];
        if (b === CR && i + 1 < bytes.length && bytes[i + 1] === LF) {
            // CRLF becomes CR.
            out.push(CR);
            i++;
        } else if (b === LF) {
            out.push(CR);
        } else {
            out.push(b);
        }
    }
    return Uint8Array.from(out);
}

/**
 * The words that say which BASIC a program was tokenized for, or nothing for the Model III's, which is
 * what everything assumes without being told.
 *
 * @param basic the BASIC.
 * @returns text that follows "Tokenized x.bas", such as " for Model 4 BASIC".
 */
function forBasicNote(basic: BasicDialect): string {
    switch (basic) {
        case BasicDialect.MODEL_III:
            return "";
        case BasicDialect.MODEL_4:
            return " for " + basicDialectToString(basic) + " BASIC";
        default:
            assertNever(basic);
    }
}

/**
 * The words that say which BASIC a tokenized program was read as, or nothing for the Model III's.
 *
 * @param basic the BASIC.
 * @returns text that follows "Converted x.bas to text", such as ", reading its tokens as Model 4 BASIC".
 */
function readAsNote(basic: BasicDialect): string {
    switch (basic) {
        case BasicDialect.MODEL_III:
            return "";
        case BasicDialect.MODEL_4:
            return ", reading its tokens as " + basicDialectToString(basic) + " BASIC";
        default:
            assertNever(basic);
    }
}

/**
 * Convert a .bas file. Tokenized BASIC is kept (or turned back into text with --ascii), and BASIC
 * text is tokenized (or kept as text with --ascii).
 *
 * A tokenized program doesn't say which BASIC it's for. We read it as the one its bytes fit (see
 * guessBasicDialect()), or else as the BASIC of the disk it was copied from, or else as the disk's. If that isn't
 * the disk's BASIC, we convert it to the disk's.
 *
 * @param hostName the host file's name.
 * @param bytes the host file's contents.
 * @param ascii whether the BASIC program should be stored as text.
 * @param basic the disk's BASIC.
 * @param copiedFromBasic the BASIC of the disk that the file was copied from, or undefined.
 * @throws DiskError if the file is neither tokenized BASIC nor BASIC text.
 */
function importBasicFile(hostName: string, bytes: Uint8Array, ascii: boolean, basic: BasicDialect,
                         copiedFromBasic: BasicDialect | undefined): ImportResult {

    const sourceBasic = guessBasicDialect(bytes) ?? copiedFromBasic ?? basic;
    const program = decodeBasicProgram(bytes, sourceBasic);
    if (program !== undefined) {
        if (program.error !== undefined) {
            throw new DiskError("Can't add " + hostName + ": it looks like tokenized BASIC but is damaged (" +
                program.error + "). Use --raw to copy it as it is.");
        }
        return basicProgramResult(hostName, program, sourceBasic, ascii, basic, "");
    }

    // Not tokenized, so it should be text.
    if (ascii) {
        return makeImportResult(ensureFinalCr(convertLineEndings(bytes)), undefined, []);
    }

    const tokenized = parseBasicText(bytes, basic);
    if (typeof tokenized === "string") {
        throw new DiskError(basicTextErrorMessage(hostName, bytes, tokenized, basic));
    }
    return makeImportResult(tokenized, undefined, [tokenizedNote(hostName + forBasicNote(basic))]);
}

/**
 * Make the result for a BASIC program that's already tokenized.
 *
 * @param hostName the host file's name, for messages.
 * @param program the decoded program.
 * @param sourceBasic the BASIC that the program was decoded as.
 * @param ascii whether the program should be stored as text.
 * @param basic the disk's BASIC. A program for a different one is converted to it by way of its text.
 * @param extension the TRSDOS extension to suggest, or the empty string for none.
 */
function basicProgramResult(hostName: string, program: BasicProgram, sourceBasic: BasicDialect, ascii: boolean,
                            basic: BasicDialect, extension: string): ImportResult {

    const notes: ConversionNote[] = [];
    let contents: Uint8Array;
    if (ascii) {
        contents = ensureFinalCr(convertLineEndings(latin1Bytes(program.asAscii())));
        notes.push(convertedNote(hostName + " to text" + readAsNote(sourceBasic)));
    } else if (sourceBasic !== basic) {
        // The text of the program is the same in any BASIC, so tokenize it again for the disk's.
        const tokenized = parseBasicText(program.asAscii(), basic);
        if (typeof tokenized === "string") {
            throw new DiskError("Can't convert " + hostName + " from " + basicDialectToString(sourceBasic) +
                " to " + basicDialectToString(basic) + " BASIC (" + tokenized + "). Use --ascii to keep it as " +
                "text, or --raw to copy it as it is.");
        }
        contents = tokenized;
        notes.push(convertedNote(hostName + " from " + basicDialectToString(sourceBasic) + " to " +
            basicDialectToString(basic) + " BASIC tokens"));
    } else {
        contents = diskFormatBasic(program.binary);
        if (contents !== program.binary) {
            notes.push(convertedNote(hostName + " from cassette to disk format"));
        }
    }
    return makeImportResult(contents, extension === "" ? undefined : extension, notes);
}

/**
 * Put a tokenized program in the form that Disk BASIC stores: with the single 0xFF header byte
 * instead of the cassette's three 0xD3 bytes and a name.
 *
 * @param binary the tokenized program, in either form.
 * @returns the same array if it was already in disk form, or a new array.
 */
export function diskFormatBasic(binary: Uint8Array): Uint8Array {
    if (binary.length >= 4 && binary[0] === BASIC_TAPE_HEADER_BYTE) {
        return concatByteArrays([new Uint8Array([BASIC_HEADER_BYTE]), binary.slice(4)]);
    }
    return binary;
}

/**
 * Convert a string of characters 0 to 255 to bytes.
 */
function latin1Bytes(text: string): Uint8Array {
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        bytes[i] = code < 256 ? code : 0x3F;
    }
    return bytes;
}

/**
 * Add a CR at the end if the text doesn't end with a line ending.
 */
function ensureFinalCr(bytes: Uint8Array): Uint8Array {
    if (bytes.length === 0 || bytes[bytes.length - 1] === CR) {
        return bytes;
    }
    return concatByteArrays([bytes, new Uint8Array([CR])]);
}

/**
 * Build the error message for BASIC text that doesn't parse, naming the file and, where we can
 * find it, the line.
 *
 * @param hostName the host file's name.
 * @param bytes the file's contents.
 * @param parseError the message that parseBasicText() gave for the whole file.
 * @param basic the BASIC that the text was being tokenized for.
 */
function basicTextErrorMessage(hostName: string, bytes: Uint8Array, parseError: string, basic: BasicDialect): string {
    const suffix = ". Use --ascii to keep it as text, or --raw to copy it as it is.";
    let text: string;
    try {
        text = new TextDecoder("utf-8", {fatal: true}).decode(bytes);
    } catch {
        return "Can't add " + hostName + ": it's neither tokenized BASIC nor BASIC text (" + parseError + ")" +
            suffix;
    }

    // Find the first line at which the program, up to that line, fails to parse. Parse errors
    // persist as more lines are added, so we can bisect.
    const lines = text.split(/\r\n|\r|\n/);
    let low = 1;
    let high = lines.length;
    while (low < high) {
        const mid = (low + high) >> 1;
        const result = parseBasicText(lines.slice(0, mid).join("\n"), basic);
        if (typeof result === "string") {
            high = mid;
        } else {
            low = mid + 1;
        }
    }
    return "Can't tokenize " + hostName + " at line " + low.toLocaleString() + " of the file: " + parseError + suffix;
}

/**
 * Convert a .cas file that holds one program. A system program becomes a CMD program, and a
 * BASIC program is kept tokenized (or as text with --ascii).
 *
 * @param hostName the host file's name.
 * @param bytes the host file's contents.
 * @param ascii whether a BASIC program should be stored as text.
 * @param basic the disk's BASIC.
 * @throws DiskError if the cassette is empty, has several programs, or has something else.
 */
function importCassetteFile(hostName: string, bytes: Uint8Array, ascii: boolean, basic: BasicDialect): ImportResult {
    const trs80File = decodeTrs80File(bytes, {filename: hostName});
    if (trs80File.className !== "Cassette" || trs80File.error !== undefined) {
        throw new DiskError("Can't add " + hostName + ": it isn't a CAS file that can be read" +
            (trs80File.error === undefined ? "" : " (" + trs80File.error + ")") +
            ". Use --raw to copy it as it is.");
    }

    if (trs80File.files.length === 0) {
        throw new DiskError("Can't add " + hostName + ": the cassette has no programs. " +
            "Use --raw to copy it as it is.");
    }
    if (trs80File.files.length > 1) {
        throw new DiskError("Can't add " + hostName + ": the cassette has " +
            pluralizeWithCount(trs80File.files.length, "program") + ". Use \"trs80-tool extract\" to get the " +
            "programs out of it first, or --raw to copy it as it is.");
    }

    return importProgram(hostName, trs80File.files[0].file, ascii, basic);
}

/**
 * Convert a .3bn file, which is a system program, to a CMD program.
 *
 * @param hostName the host file's name.
 * @param bytes the host file's contents.
 * @throws DiskError if the file isn't a system program.
 */
function importSystemProgramFile(hostName: string, bytes: Uint8Array): ImportResult {
    const trs80File = decodeTrs80File(bytes, {filename: hostName});
    if (trs80File.className !== "SystemProgram" || trs80File.error !== undefined) {
        throw new DiskError("Can't add " + hostName + ": it isn't a system program that can be read" +
            (trs80File.error === undefined ? "" : " (" + trs80File.error + ")") +
            ". Use --raw to copy it as it is.");
    }

    return importProgram(hostName, trs80File, false, BasicDialect.MODEL_III);
}

/**
 * Convert a program that came out of a cassette or a .3bn file, as "convert" would for the
 * disk's formats: system programs become CMD programs, and BASIC programs are tokenized.
 *
 * @param hostName the host file's name, whose base name names a system program that has no name of its own.
 * @param trs80File the decoded program.
 * @param ascii whether a BASIC program should be stored as text.
 * @param basic the disk's BASIC. A cassette's BASIC program is a Model III one.
 * @throws DiskError if it's some other kind of program.
 */
function importProgram(hostName: string, trs80File: Trs80File, ascii: boolean, basic: BasicDialect): ImportResult {
    switch (trs80File.className) {
        case "SystemProgram": {
            const baseName = stemOf(hostName).toUpperCase();
            const cmdProgram = trs80File.toCmdProgram(baseName);
            // A CMD program has no checksums, so this is the last chance to say that they were bad.
            const warning = trs80File.getWarning();
            return makeImportResult(cmdProgram.binary, "CMD", [convertedNote(hostName + " to a CMD program")],
                warning === undefined ? [] : [hostName + ": " + warning]);
        }

        case "BasicProgram":
            return basicProgramResult(hostName, trs80File, BasicDialect.MODEL_III, ascii, basic, "BAS");

        case "CmdProgram":
        case "Level1Program":
        case "EdtasmFile":
        case "ZeusFile":
        case "ScripsitFile":
        case "ArcArchive":
        case "AchArchive":
        case "LbrArchive":
        case "LzhArchive":
        case "CpmCompressedFile":
        case "TextFile":
        case "RawBinaryFile":
        case "Cassette":
        case "BootSector":
        case "TrsdosDirectoryFile":
        case "HiResScreen":
        case "Jv1FloppyDisk":
        case "Jv3FloppyDisk":
        case "DmkFloppyDisk":
        case "ScpFloppyDisk":
        case "HfeFloppyDisk":
        case "HxcMfmFloppyDisk":
        case "ImdFloppyDisk":
        case "HdvHardDisk":
        case "XenixHardDisk":
        case "TrsdosIIHardDisk":
            throw new DiskError("Can't add " + hostName + ": it holds a " + trs80File.getDescription().toLowerCase() +
                ", which can't be put on a disk. Use --raw to copy it as it is.");

        default:
            assertNever(trs80File);
    }
}
