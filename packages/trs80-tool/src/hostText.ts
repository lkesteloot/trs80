import {looksLikeText, ScripsitFile, textLengthWithoutPadding, type Trs80File} from "trs80-base";
import {assertNever} from "z80-base";
import {ToolError} from "./utils.js";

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
    const end = textLengthWithoutPadding(binary);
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
 * The bytes that "extract --text" writes for a file: the text of a Scripsit document, or what {@link textForHost}
 * makes of any other file, which is undefined if it isn't text.
 *
 * @param trs80File the decoded file.
 * @param extractedBinary the bytes that "extract" writes for the file without --text.
 * @param lineEnding the line ending to write.
 */
export function extractedTextForHost(trs80File: Trs80File, extractedBinary: Uint8Array,
                                     lineEnding: LineEnding): Uint8Array | undefined {

    return trs80File instanceof ScripsitFile ?
        convertTextLineEndings(new TextEncoder().encode(trs80File.asAscii()), lineEnding) :
        textForHost(extractedBinary, lineEnding);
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
