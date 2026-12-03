import {concatByteArrays} from "teamten-ts-utils";
import {assertNever} from "z80-base";
import {decodeCmdProgram} from "./CmdProgram.js";
import {BASIC_HEADER_BYTE} from "./Basic.js";
import {isTextByte} from "./DiskUtils.js";
import {isFillerSector} from "./FloppyTail.js";

/**
 * The outcome of looking inside a deleted file's bytes to see whether they hold together as the file
 * its directory entry describes. See "What recoverable can and can't promise" in FLOPPY_FORMATS.md.
 */
export enum ContentCheckResult {
    /**
     * The file's structure checks out to its end.
     */
    PASS,

    /**
     * Something shows that the data isn't (all) this file's.
     */
    FAIL,

    /**
     * There's no structure to check (a data file), or the check didn't run.
     */
    NONE,
}

/**
 * Convert the enum to a string for the user, such as "pass".
 */
export function contentCheckResultToString(result: ContentCheckResult): string {
    switch (result) {
        case ContentCheckResult.PASS:
            return "pass";

        case ContentCheckResult.FAIL:
            return "fail";

        case ContentCheckResult.NONE:
            return "none";

        default:
            assertNever(result);
    }
}

/**
 * What {@link checkDeletedFileContent} found.
 */
export interface ContentCheck {
    /**
     * The outcome.
     */
    result: ContentCheckResult;

    /**
     * For the user, such as "CMD checked", "BASIC checked", "text checked", "CMD ends at byte 1,234 of
     * 5,000", or "sector 7 holds FORMAT's fill". Undefined for NONE.
     */
    note: string | undefined;

    /**
     * Indexes (into the sectors that were checked) of the sectors found to hold fill, not the file's data.
     */
    fillSectorIndexes: number[];
}

/**
 * What kind of file the check decided that some bytes are, which decides how they're checked.
 */
export enum ContentCheckType {
    /**
     * A CMD program: load blocks and a transfer address.
     */
    CMD,

    /**
     * A tokenized BASIC program.
     */
    BASIC,

    /**
     * A text file.
     */
    TEXT,

    /**
     * Anything else, which has no structure that we check.
     */
    DATA,
}

/**
 * Convert the enum to a string for the user, such as "CMD".
 */
export function contentCheckTypeToString(type: ContentCheckType): string {
    switch (type) {
        case ContentCheckType.CMD:
            return "CMD";

        case ContentCheckType.BASIC:
            return "BASIC";

        case ContentCheckType.TEXT:
            return "text";

        case ContentCheckType.DATA:
            return "data";

        default:
            assertNever(type);
    }
}

// Extensions of files that hold text. ASM, DOC, and SRC are left out: EDTASM and M-ZAL source, WordStar and
// Scripsit documents, and EDTASM's SRC files have their own formats, with binary link and format bytes among the
// text. BAS is left out too: a BAS file that doesn't start with FFh is often a BASIC of another kind.
const TEXT_EXTENSIONS = new Set(["TXT", "JCL", "LST", "FOR"]);

// How many sectors in a row of a plain formatter's fill count as fill.
const MIN_FILL_RUN = 3;

// How many lines of a BASIC program may be out of order before the program fails: more than this many, and
// more than this fraction of its lines.
const MAX_OUT_OF_ORDER_LINES = 1;
const MAX_OUT_OF_ORDER_FRACTION = 0.01;

// How many 00 bytes to try as the end of a BASIC program's first line.
const MAX_FIRST_LINE_ENDS = 64;

// How much of each whole sector of a text file must be text.
const MIN_TEXT_SECTOR_FRACTION = 0.6;

// The size of the part of a fill sector that is all E5h, before the text that names the tool.
const FILL_BODY_SIZE = 240;

/**
 * What kind of fill a sector holds.
 */
enum FillKind {
    ERASE,
    FORMAT,
    OTHER,
}

/**
 * Convert the enum to the name of the tool that wrote the fill, for the user.
 */
function fillKindToString(kind: FillKind): string {
    switch (kind) {
        case FillKind.ERASE:
            return "ERASE's fill";

        case FillKind.FORMAT:
            return "FORMAT's fill";

        case FillKind.OTHER:
            return "a formatter's fill";

        default:
            assertNever(kind);
    }
}

/**
 * Whether a sector begins with 240 bytes of E5h and then some text.
 */
function isE5Fill(data: Uint8Array, text: string): boolean {
    if (data.length !== 256) {
        return false;
    }
    for (let i = 0; i < FILL_BODY_SIZE; i++) {
        if (data[i] !== 0xE5) {
            return false;
        }
    }
    return String.fromCharCode(... data.subarray(FILL_BODY_SIZE, FILL_BODY_SIZE + text.length)) === text;
}

/**
 * Say whether a sector is fill that something wrote over the file's data: TRSDOS 2.7 and 2.8's ERASE, Tandy's
 * FORMAT, or the same byte (or two alternating) throughout. A sector of all zeros isn't counted here, since
 * one zero sector can be data (the whole-file check is separate).
 *
 * @return the kind of fill, or undefined if the sector isn't fill.
 */
function fillKind(data: Uint8Array): FillKind | undefined {
    if (isE5Fill(data, "Copr. 1982 Tandy")) {
        return FillKind.ERASE;
    }
    if (isE5Fill(data, "(c) 19")) {
        return FillKind.FORMAT;
    }
    if (isFormatterFill(data)) {
        return FillKind.OTHER;
    }
    return undefined;
}

/**
 * Whether a sector is a plain formatter's fill, which is one byte or two alternating throughout (see
 * {@link isFillerSector}) and one of those documented in "Leftovers from earlier formats" in FLOPPY_FORMATS.md:
 * E5h (TRSDOS 2.3, CP/M, and single-density LDOS), 6Ch (DOSPLUS), or 6Dh B6h (LDOS, LS-DOS, and MultiDOS in
 * double density). Other repeated bytes are common in live files too (spaces, FFh, buffers of any value). Zeros
 * are left out, since one zero sector is data.
 */
function isFormatterFill(data: Uint8Array): boolean {
    if (data.length === 0 || !isFillerSector(data)) {
        return false;
    }
    const first = data[0];
    const second = data.length > 1 ? data[1] : first;
    return (first === 0xE5 && second === 0xE5) || (first === 0x6C && second === 0x6C) ||
        (first === 0x6D && second === 0xB6);
}

/**
 * The file's extension in upper case, without the dot, or an empty string if it has none. The name may use
 * either "." or "/" before the extension.
 */
function extensionOf(filename: string): string {
    const index = Math.max(filename.lastIndexOf("."), filename.lastIndexOf("/"));
    return index < 0 ? "" : filename.substring(index + 1).toUpperCase();
}

/**
 * Decide how to check some bytes, from the file's extension and, for BASIC, its first byte. The bytes alone never
 * make a file CMD: a decoder takes a first byte of 01 or 02 for a load block, and so accepts many data files.
 *
 * @param binary the file's bytes.
 * @param filename the file's name, for its extension.
 */
export function chooseContentCheckType(binary: Uint8Array, filename: string): ContentCheckType {
    const extension = extensionOf(filename);
    if (extension === "CMD") {
        return ContentCheckType.CMD;
    }
    if (binary.length > 0 && binary[0] === BASIC_HEADER_BYTE && (extension === "BAS" || extension === "")) {
        return ContentCheckType.BASIC;
    }
    if (TEXT_EXTENSIONS.has(extension)) {
        return ContentCheckType.TEXT;
    }
    return ContentCheckType.DATA;
}

/**
 * Make a failed check.
 */
function fail(note: string, fillSectorIndexes: number[] = []): ContentCheck {
    return {result: ContentCheckResult.FAIL, note, fillSectorIndexes};
}

/**
 * Make a passed check.
 */
function pass(note: string): ContentCheck {
    return {result: ContentCheckResult.PASS, note, fillSectorIndexes: []};
}

/**
 * Whether the bytes after a program's end hold a whole sector of zeros, which is how a zeroed granule
 * would look. Programs commonly carry other junk after their end (a buffer's leftovers, or padding), so
 * only zeros count against the file.
 *
 * @param binary the file's bytes.
 * @param end the offset where the program ends.
 * @param sectorSizes the size of each sector of the file.
 * @return the 1-based number of the first such sector, or undefined if there's none.
 */
function findZeroSectorAfter(binary: Uint8Array, end: number, sectorSizes: number[]): number | undefined {
    let start = 0;
    for (let i = 0; i < sectorSizes.length; i++) {
        const sectorEnd = start + sectorSizes[i];
        if (sectorEnd > binary.length) {
            break;
        }
        if (start >= end && binary.subarray(start, sectorEnd).every(byte => byte === 0)) {
            return i + 1;
        }
        start = sectorEnd;
    }
    return undefined;
}

/**
 * Check a CMD program: it decodes without error and reaches a transfer record. A zeroed or overwritten part
 * of the file makes the decoder lose its place, so it stops at an unknown chunk without reaching the transfer
 * record. What follows the transfer record doesn't matter, since programs carry junk there.
 *
 * @param binary the file's bytes, all of its sectors. They're not cut at the file's size, which on some DOSes
 * is a byte or two short of the program's end.
 */
function checkCmd(binary: Uint8Array): ContentCheck {
    const program = decodeCmdProgram(binary);
    if (program === undefined) {
        return fail("CMD extension, but the data isn't a CMD program");
    }
    if (program.error !== undefined) {
        return fail("CMD: " + program.error.toLowerCase());
    }
    if (program.entryPointAddress === undefined) {
        return fail("CMD has no transfer record");
    }
    return pass("CMD checked");
}

/**
 * Check a tokenized BASIC program, walking its lines: each is a 2-byte link, a 2-byte line number, tokens,
 * and a 00 byte, and the program ends with a link of 0. Line numbers must rise, and each line's length must
 * be what the links say or what its first 00 byte says. No whole sector of zeros may follow the program's end.
 * The bytes are all of the file's sectors, not cut at its size, which on some DOSes is a few bytes short of the
 * program's end.
 *
 * Neither way of finding a line's end is reliable alone. The Model 4's BASIC keeps binary numbers in its
 * tokens, which may hold a 00, and some programs have a link that's off (a line that a tool patched). So the
 * link's length is tried first, and then the first 00, and a line's end is accepted if the line after it
 * starts plausibly. The first line has no earlier link to compare with, so its end is the first 00, or a later one
 * if that doesn't give a plausible next line.
 */
function checkBasic(binary: Uint8Array, sectorSizes: number[]): ContentCheck {
    let offset = 1;
    let previousLink: number | undefined = undefined;
    let previousLineNumber = -1;
    let lastLineNumber: number | undefined = undefined;
    let lineCount = 0;
    let outOfOrderCount = 0;
    let firstOutOfOrder: number | undefined = undefined;

    while (true) {
        if (offset + 2 > binary.length) {
            return fail(basicBreak(lastLineNumber, undefined));
        }
        const link = binary[offset] | (binary[offset + 1] << 8);
        if (link === 0) {
            if (outOfOrderCount > MAX_OUT_OF_ORDER_LINES && outOfOrderCount > lineCount*MAX_OUT_OF_ORDER_FRACTION) {
                return fail(basicBreak(lastLineNumber, firstOutOfOrder));
            }
            const zeroSector = findZeroSectorAfter(binary, offset, sectorSizes);
            if (zeroSector !== undefined) {
                return fail("BASIC ends at byte " + offset.toLocaleString() + " of " +
                    binary.length.toLocaleString() + ", then sector " + zeroSector + " is zeros");
            }
            return pass("BASIC checked");
        }
        if (offset + 5 > binary.length) {
            return fail(basicBreak(lastLineNumber, undefined));
        }
        const lineNumber = binary[offset + 2] | (binary[offset + 3] << 8);

        // The places the line may end (the offset after its 00), best first.
        const ends: number[] = [];
        if (previousLink !== undefined) {
            const length = (link - previousLink) & 0xFFFF;
            ends.push(offset + length);
        }
        let zeroCount = 0;
        for (let end = offset + 5; end <= binary.length && zeroCount < (previousLink === undefined ? MAX_FIRST_LINE_ENDS : 1);
             end++) {

            if (binary[end - 1] === 0) {
                ends.push(end);
                zeroCount++;
            }
        }

        const end = ends.find(end => end >= offset + 5 && end <= binary.length && binary[end - 1] === 0 &&
            basicLineCanFollow(binary, end));
        if (end === undefined) {
            return fail(basicBreak(lastLineNumber, lineNumber));
        }

        // A few live programs have a line out of order, so only many of them count against the file.
        if (lineNumber <= previousLineNumber) {
            outOfOrderCount++;
            firstOutOfOrder ??= lineNumber;
        }
        lineCount++;
        previousLink = link;
        previousLineNumber = lineNumber;
        lastLineNumber = lineNumber;
        offset = end;
    }
}

/**
 * The note for a BASIC program that breaks.
 *
 * @param lastLineNumber the last line that checked out, or undefined if there's none.
 * @param badLineNumber the line that doesn't check out, or undefined if the file ends in the middle of one.
 */
function basicBreak(lastLineNumber: number | undefined, badLineNumber: number | undefined): string {
    if (badLineNumber !== undefined) {
        return "BASIC breaks at line " + badLineNumber;
    }
    return lastLineNumber === undefined ? "BASIC breaks before its first line" :
        "BASIC breaks after line " + lastLineNumber;
}

/**
 * Whether what's at an offset can follow a BASIC line: the end of the program (a link of 0), or another line
 * header.
 */
function basicLineCanFollow(binary: Uint8Array, offset: number): boolean {
    if (offset + 2 > binary.length) {
        return false;
    }
    return (binary[offset] === 0 && binary[offset + 1] === 0) || offset + 5 <= binary.length;
}

/**
 * Whether a byte is plain text: {@link isTextByte} with bit 7 clear. Ignoring bit 7, as isTextByte does for
 * WordStar's sake, makes three quarters of random bytes count as text, which is no use for telling text from code.
 */
function isPlainTextByte(byte: number): boolean {
    return (byte & 0x80) === 0 && isTextByte(byte);
}

/**
 * Check a text file: no whole sector of it, except the last, is mostly not text. The last sector is left
 * out because TRSDOS rounds a text file's size up to whole sectors, so that its last sector holds whatever the
 * program's buffer had after the text ended. Overwritten text shows up in its own sector even when the rest of
 * the file is text, so each sector is judged by itself. A file of one sector has nothing to judge.
 */
function checkText(binary: Uint8Array, sectorSizes: number[]): ContentCheck {
    let start = 0;
    let checkedCount = 0;
    for (let i = 0; i < sectorSizes.length - 1; i++) {
        const end = start + sectorSizes[i];
        if (end > binary.length) {
            break;
        }
        let textCount = 0;
        for (let j = start; j < end; j++) {
            if (isPlainTextByte(binary[j])) {
                textCount++;
            }
        }
        if (textCount < sectorSizes[i]*MIN_TEXT_SECTOR_FRACTION) {
            return fail("text breaks in sector " + (i + 1));
        }
        checkedCount++;
        start = end;
    }

    return checkedCount === 0 ? {result: ContentCheckResult.NONE, note: undefined, fillSectorIndexes: []} :
        pass("text checked");
}

/**
 * Look inside a deleted file's bytes for signs that they're not all the file's: sectors of fill that a
 * format or ERASE wrote, a file of all zeros, or a structure (CMD, tokenized BASIC, text) that breaks before
 * its end. This knows nothing of any file system, so any DOS's deleted files can use it.
 *
 * @param sectors the file's sectors, raw, in order, as read from the disk (not cut at the end of the file).
 * @param size the file's size in bytes, from its directory entry.
 * @param filename the file's name, for its extension.
 */
export function checkDeletedFileContent(sectors: Uint8Array[], size: number, filename: string): ContentCheck {
    if (sectors.length === 0 || size === 0) {
        return {result: ContentCheckResult.NONE, note: undefined, fillSectorIndexes: []};
    }

    // Fill. System files are left out: they're laid out by the DOS, with sectors that were never written.
    // The last sector of a file is left out too, unless it's the only one, except for ERASE's fill: TRSDOS's
    // size counts a last sector that the program may never have written, so it can hold the format's fill
    // in a file that was never touched. A plain formatter's fill counts only in a run of sectors, as a format
    // writes a whole track, but a file may hold a single sector of the same byte as data.
    const fillSectorIndexes: number[] = [];
    let firstFillKind: FillKind | undefined = undefined;
    if (extensionOf(filename) !== "SYS") {
        const kinds = sectors.map((sector, i) => {
            const isLastOfMany = i === sectors.length - 1 && sectors.length > 1;
            const kind = fillKind(sector);
            return isLastOfMany && kind !== FillKind.ERASE ? undefined : kind;
        });
        for (let i = 0; i < kinds.length; i++) {
            const kind = kinds[i];
            let counts = kind === FillKind.ERASE || kind === FillKind.FORMAT;
            if (kind === FillKind.OTHER) {
                // The sector counts if it's in a run of at least MIN_FILL_RUN.
                let runStart = i;
                while (runStart > 0 && kinds[runStart - 1] === FillKind.OTHER) {
                    runStart--;
                }
                let runEnd = i;
                while (runEnd + 1 < kinds.length && kinds[runEnd + 1] === FillKind.OTHER) {
                    runEnd++;
                }
                counts = runEnd - runStart + 1 >= MIN_FILL_RUN;
            }
            if (kind !== undefined && counts) {
                if (firstFillKind === undefined) {
                    firstFillKind = kind;
                }
                fillSectorIndexes.push(i);
            }
        }
    }
    // If every other sector is fill, the last one probably is too, and then the whole file is.
    const lastIndex = sectors.length - 1;
    if (sectors.length > 1 && fillSectorIndexes.length === lastIndex && fillKind(sectors[lastIndex]) !== undefined) {
        fillSectorIndexes.push(lastIndex);
    }
    if (firstFillKind !== undefined) {
        return fail("sector " + (fillSectorIndexes[0] + 1) + " holds " + fillKindToString(firstFillKind),
            fillSectorIndexes);
    }

    // All zeros.
    const allBytes = concatByteArrays(sectors);
    const binary = allBytes.subarray(0, size);
    if (binary.length > 0 && binary.every(byte => byte === 0)) {
        return fail("all zeros (zeroed after the file was deleted)", sectors.map((_, i) => i));
    }

    // By type.
    const type = chooseContentCheckType(binary, filename);
    switch (type) {
        case ContentCheckType.CMD:
            return checkCmd(allBytes);

        case ContentCheckType.BASIC:
            return checkBasic(allBytes, sectors.map(sector => sector.length));

        case ContentCheckType.TEXT:
            return checkText(binary, sectors.map(sector => sector.length));

        case ContentCheckType.DATA:
            return {result: ContentCheckResult.NONE, note: undefined, fillSectorIndexes: []};

        default:
            assertNever(type);
    }
}
