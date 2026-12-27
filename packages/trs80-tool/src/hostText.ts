import {isZeusSource} from "trs80-base";
import {assertNever} from "z80-base";
import {ToolError} from "./utils.js";

/**
 * The byte that ends a CP/M text file, and that pads out the last sector of one.
 */
export const CTRL_Z = 0x1A;

/**
 * The largest share of the bytes of a file, as one in this many, that can be unprintable for the file to
 * still count as text. A little slack lets through a text file with a few stray graphics characters.
 */
const TEXT_BAD_BYTE_DIVISOR = 20;

/**
 * Whether the bytes of a file are text, by this test: after removing trailing Ctrl-Z and NUL bytes (the padding
 * that CP/M and the DOS sector sizes leave), the file must have no NUL bytes at all, and at most one byte in
 * twenty can be something other than a printable ASCII character (0x20 to 0x7E), tab, CR, or LF. Tokenized Basic,
 * CMD programs and data files all have NULs, and they have far more than one odd byte in twenty. An empty
 * file counts as text (it lists as nothing), but a file of nothing but padding does not. Source saved by Zeus
 * isn't text either, even in the rare file with no NUL: its CR and LF bytes aren't all line endings.
 *
 * @param binary the bytes of the file.
 */
export function looksLikeText(binary: Uint8Array): boolean {
    if (isZeusSource(binary)) {
        return false;
    }
    let end = binary.length;
    while (end > 0 && (binary[end - 1] === CTRL_Z || binary[end - 1] === 0)) {
        end--;
    }
    if (end === 0) {
        return binary.length === 0;
    }

    let badCount = 0;
    for (let i = 0; i < end; i++) {
        const c = binary[i];
        if (c === 0) {
            return false;
        }
        const isOk = c === 0x09 || c === 0x0A || c === 0x0D || (c >= 0x20 && c < 0x7F);
        if (!isOk) {
            badCount++;
        }
    }

    return badCount * TEXT_BAD_BYTE_DIVISOR <= end;
}

/**
 * The line ending that --text and the "text" command write.
 */
export enum LineEnding {
    /** A line feed, as on macOS and Linux. */
    LF,
    /** A carriage return and a line feed, as on Windows. */
    CRLF,
    /** A carriage return, as on the TRS-80. Only the "text" command writes it. */
    CR,
}

/**
 * The name of a line ending, such as "LF".
 */
export function lineEndingToString(lineEnding: LineEnding): "LF" | "CRLF" | "CR" {
    switch (lineEnding) {
        case LineEnding.LF:
            return "LF";
        case LineEnding.CRLF:
            return "CRLF";
        case LineEnding.CR:
            return "CR";
        default:
            assertNever(lineEnding);
    }
}

/**
 * The bytes of a line ending.
 */
function lineEndingToBytes(lineEnding: LineEnding): number[] {
    switch (lineEnding) {
        case LineEnding.LF:
            return [0x0A];
        case LineEnding.CRLF:
            return [0x0D, 0x0A];
        case LineEnding.CR:
            return [0x0D];
        default:
            assertNever(lineEnding);
    }
}

/**
 * The line ending of the computer that the tool is running on: CRLF on Windows, LF elsewhere.
 */
export function hostLineEnding(): LineEnding {
    return process.platform === "win32" ? LineEnding.CRLF : LineEnding.LF;
}

/**
 * Convert the line endings of a text file to the given one. Trailing Ctrl-Z and NUL padding is dropped first.
 * Then every line end, whether CRLF, a lone CR (which TRS-80 text uses), or a lone LF, becomes the chosen ending;
 * a CR followed by an LF is one line end, so a file already stored with CRLF isn't doubled. Every other byte,
 * including a Ctrl-Z or NUL inside the file, is kept as it is.
 *
 * @param binary the bytes of the file.
 * @param lineEnding the line ending to write.
 * @returns the converted bytes, which are a new array.
 */
export function convertTextLineEndings(binary: Uint8Array, lineEnding: LineEnding): Uint8Array {
    let end = binary.length;
    while (end > 0 && (binary[end - 1] === CTRL_Z || binary[end - 1] === 0)) {
        end--;
    }

    const lineEndingBytes = lineEndingToBytes(lineEnding);
    const result: number[] = [];
    for (let i = 0; i < end; i++) {
        const c = binary[i];
        if (c === 0x0D || c === 0x0A) {
            if (c === 0x0D && i + 1 < end && binary[i + 1] === 0x0A) {
                // CRLF is one line end.
                i++;
            }
            result.push(...lineEndingBytes);
        } else {
            result.push(c);
        }
    }

    return Uint8Array.from(result);
}

/**
 * The bytes to write for a file with --text: its contents with the line endings converted, or undefined if the
 * file doesn't look like text (see looksLikeText()) and so should be written as it is.
 *
 * @param binary the bytes of the file.
 * @param lineEnding the line ending to write.
 */
export function textForHost(binary: Uint8Array, lineEnding: LineEnding): Uint8Array | undefined {
    if (!looksLikeText(binary)) {
        return undefined;
    }
    return convertTextLineEndings(binary, lineEnding);
}

/**
 * Check that "extract" wasn't given both --raw, which turns off every conversion, and --text, which asks for one.
 *
 * @throws ToolError if it was.
 */
export function checkRawOption(raw: boolean, text: boolean): void {
    if (raw && text) {
        throw new ToolError("Use either --text or --raw, not both");
    }
}

/**
 * Work out what --text, --crlf, and --lf ask for.
 *
 * @param text whether --text was given.
 * @param crlf whether --crlf was given.
 * @param lf whether --lf was given.
 * @returns the line ending to write, or undefined without --text (leave the files as they are).
 * @throws ToolError if --crlf or --lf is given without --text, or both are given.
 */
export function parseTextOptions(text: boolean, crlf: boolean, lf: boolean): LineEnding | undefined {
    if ((crlf || lf) && !text) {
        throw new ToolError("--crlf and --lf only make sense with --text");
    }
    if (crlf && lf) {
        throw new ToolError("Use either --crlf or --lf, not both");
    }
    if (!text) {
        return undefined;
    }
    if (crlf) {
        return LineEnding.CRLF;
    }
    if (lf) {
        return LineEnding.LF;
    }
    return hostLineEnding();
}

/**
 * Work out which line ending the "text" command's --cr, --crlf, and --lf ask for.
 *
 * @param cr whether --cr was given.
 * @param crlf whether --crlf was given.
 * @param lf whether --lf was given.
 * @returns the line ending to write, which is this computer's if no flag was given.
 * @throws ToolError if more than one is given.
 */
export function parseLineEndingOptions(cr: boolean, crlf: boolean, lf: boolean): LineEnding {
    if ([cr, crlf, lf].filter(given => given).length > 1) {
        throw new ToolError("Use only one of --cr, --crlf, and --lf");
    }
    if (cr) {
        return LineEnding.CR;
    }
    if (crlf) {
        return LineEnding.CRLF;
    }
    if (lf) {
        return LineEnding.LF;
    }
    return hostLineEnding();
}

/**
 * The hint that tells a user about --text when extracted files look like text.
 *
 * @param names the names of the files that look like text and whose line endings --text would change.
 * @returns the message, or undefined if there are no names.
 */
export function textHint(names: string[]): string | undefined {
    if (names.length === 0) {
        return undefined;
    }
    if (names.length === 1) {
        return names[0] + " looks like text; add --text to give it this computer's line endings.";
    }

    let list: string;
    if (names.length === 2) {
        list = names[0] + " and " + names[1];
    } else if (names.length === 3) {
        list = names[0] + ", " + names[1] + ", and " + names[2];
    } else {
        list = names.slice(0, 3).join(", ") + ", and " + (names.length - 3) + " more";
    }
    return list + " look like text; add --text to give them this computer's line endings.";
}
