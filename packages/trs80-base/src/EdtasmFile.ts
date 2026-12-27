/**
 * EDTASM is an assembler, and this file handles its file format.
 *
 * https://www.trs-80.com/wordpress/tips/formats/#edasfile
 * https://www.classic-computers.org.nz/system-80/software-manuals/manuals-Editor-Assembler-Tandy.pdf
 */

import {AbstractTrs80File} from "./Trs80File.js";
import {ProgramAnnotation} from "./ProgramAnnotation.js";
import { toHexByte } from "z80-base";

const END_OF_PROGRAM = 0x1A;
const LINE_NUMBER_LENGTH = 5;
// The first byte of a file with a header, which is followed by the six-character name.
const HEADER_MAGIC = 0xD3;
const HEADER_LENGTH = 7;
const TAB = 0x09;
const SPACE = 0x20;
const CR = 0x0D;

/**
 * Whether a byte may be in the program name of the header: an uppercase letter, a digit, or the
 * space that pads the name to six characters.
 */
function isValidProgramNameChar(n: number) {
    return (n >= 0x41 && n <= 0x5A) || (n >= 0x30 && n <= 0x39) || n === 0x20;
}

/**
 * Whether a byte is a digit of a line number, which is an ASCII digit with bit 7 set.
 *
 * @param n the byte.
 * @param allowAscii whether to also accept a digit with bit 7 clear.
 */
function isValidLineNumberChar(n: number, allowAscii: boolean): boolean {
    return (n >= 0xB0 && n <= 0xB9) || (allowAscii && n >= 0x30 && n <= 0x39);
}

function isNewline(n: number): boolean {
    return n == 0x0A || n == 0x0D;
}

function formatLineNumber(lineNumber: number): string {
    return lineNumber.toString().padStart(LINE_NUMBER_LENGTH, "0")
}

/**
 * Whether the binary represents an EDTASM program, in any of its forms (see {@link findEdtasmLayout}).
 *
 * https://www.trs-80.com/wordpress/tips/formats/#edasfile
 */
export function isEdtasmProgram(binary: Uint8Array): boolean {
    return findEdtasmLayout(binary) !== undefined;
}

/**
 * Whether the bytes at pos are a line number (five digits) and the space or tab after it.
 *
 * @param binary the file.
 * @param pos where the line would start.
 * @param allowAscii whether the digits may have bit 7 clear.
 */
function isLineStart(binary: Uint8Array, pos: number, allowAscii: boolean): boolean {
    if (pos + LINE_NUMBER_LENGTH >= binary.length) {
        return false;
    }
    for (let i = 0; i < LINE_NUMBER_LENGTH; i++) {
        if (!isValidLineNumberChar(binary[pos + i], allowAscii)) {
            return false;
        }
    }
    const separator = binary[pos + LINE_NUMBER_LENGTH];
    return separator === TAB || separator === SPACE;
}

/**
 * Whether the bytes at pos are a line of plain text (tabs and printable ASCII) that ends with a CR or the end of
 * the program.
 *
 * @param binary the file.
 * @param pos where the line would start.
 */
function isTextLine(binary: Uint8Array, pos: number): boolean {
    while (pos < binary.length && (binary[pos] === TAB || (binary[pos] >= SPACE && binary[pos] <= 0x7E))) {
        pos++;
    }
    return pos < binary.length && (binary[pos] === CR || binary[pos] === END_OF_PROGRAM);
}

/**
 * Which of its forms an EDTASM file is in.
 */
interface EdtasmLayout {
    /** How many bytes of header come before the first line. */
    headerLength: number;
    /** Whether each line starts with a line number. */
    numbered: boolean;
}

/**
 * Find which form the EDTASM file is in, or undefined if it isn't an EDTASM file. The header, if there is one,
 * is 0xD3 and a six-character name. The forms are:
 *
 * - The usual one: the header, then lines whose number is followed by a space or a tab. The number's digits
 *   have bit 7 set, but in some files they're plain ASCII, which the header makes safe to accept.
 * - The header, then lines with no numbers, as EDAS can save them. The first line must be plain text, so that
 *   other data that starts like the header isn't taken for source.
 * - No header, then numbered lines, as the disk versions save them (a tab after the number from the Series I
 *   EDTASM and EDIT-80, a space from others).
 *
 * With no magic number to go by, a file with no header must end its first line with a CR, and have a second
 * line, the end of the program, or the end of the file right after it.
 */
function findEdtasmLayout(binary: Uint8Array | null | undefined): EdtasmLayout | undefined {
    if (binary == null || binary.length < HEADER_LENGTH) {
        return undefined;
    }
    if (binary[0] === HEADER_MAGIC) {
        for (let i = 1; i < HEADER_LENGTH; i++) {
            if (!isValidProgramNameChar(binary[i])) {
                return undefined;
            }
        }
        if (isLineStart(binary, HEADER_LENGTH, true)) {
            return {headerLength: HEADER_LENGTH, numbered: true};
        }
        return isTextLine(binary, HEADER_LENGTH) ? {headerLength: HEADER_LENGTH, numbered: false} : undefined;
    }
    if (!isLineStart(binary, 0, false)) {
        return undefined;
    }

    // Find the end of the first line.
    let pos = LINE_NUMBER_LENGTH + 1;
    while (pos < binary.length && binary[pos] !== CR && binary[pos] !== END_OF_PROGRAM) {
        pos++;
    }
    if (pos >= binary.length) {
        return undefined;
    }
    const layout: EdtasmLayout = {headerLength: 0, numbered: true};
    if (binary[pos] === END_OF_PROGRAM) {
        return layout;
    }
    pos++;
    const followedByLine = pos >= binary.length || binary[pos] === END_OF_PROGRAM || isLineStart(binary, pos, false);
    return followedByLine ? layout : undefined;
}

/**
 * Single line of assembly language source code.
 */
export class EdtasmLine {
    // Originally as five-digit number. Undefined if the file's lines aren't numbered.
    public readonly lineNumber: number | undefined;
    // Tabs expanded, no newline. After a line number, starts with the separator, as a space.
    public readonly line: string;
    // The line as an assembler reads it: without the line number or the separator after it, so that a label
    // starts in the first column, and with its tabs, since one in a string is part of the program.
    public readonly source: string;

    constructor(lineNumber: number | undefined, line: string, source: string) {
        this.lineNumber = lineNumber;
        this.line = line;
        this.source = source;
    }

    /**
     * Return this line in ASCII, with its line number if it has one, without terminating newline.
     */
    public asAscii(): string {
        return this.lineNumber === undefined ? this.line : formatLineNumber(this.lineNumber) + " " + this.line;
    }
}

/**
 * Assembly language source code.
 */
export class EdtasmFile extends AbstractTrs80File {
    public readonly className = "EdtasmFile";
    public readonly name: string;
    public readonly lines: EdtasmLine[];
    // Where the first line starts in the binary, after the header if there is one.
    public readonly linesOffset: number;
    // The number of bytes up to and including the end marker, or undefined if there's no marker.
    private readonly markedLength: number | undefined;

    public override getDescription(): string {
        return "EDTASM file" + (this.name !== "" ? " (" + this.name + ")" : "");
    }

    constructor(binary: Uint8Array, error: string | undefined, annotations: ProgramAnnotation[],
                name: string, lines: EdtasmLine[], linesOffset: number, markedLength: number | undefined) {

        super(binary, error, annotations);
        this.name = name;
        this.lines = lines;
        this.linesOffset = linesOffset;
        this.markedLength = markedLength;
    }

    /**
     * An EDTASM file ends with its end marker, 0x1A.
     */
    public override getMarkedLength(): number | undefined {
        return this.markedLength;
    }

    /**
     * An EDTASM file's name is in its header.
     */
    public override getTapeName(): string | undefined {
        return this.name === "" ? undefined : this.name;
    }

    /**
     * Return this program in ASCII, with its line numbers if it has them.
     */
    public asAscii(): string {
        return this.lines.map(line => line.asAscii() + "\n").join("");
    }

    /**
     * Return this program's lines as an assembler reads them, without line numbers.
     */
    public asSourceLines(): string[] {
        return this.lines.map(line => line.source);
    }
}

/**
 * Decode the program or return undefined if the file isn't an EDTASM file.
 */
export function decodeEdtasmFile(binary: Uint8Array): EdtasmFile | undefined {
    const layout = findEdtasmLayout(binary);
    if (layout === undefined) {
        return undefined;
    }
    const {headerLength, numbered} = layout;

    let error: string | undefined = undefined;
    const annotations: ProgramAnnotation[] = [];

    // Read name of program, if the file has the header that holds it.
    let name = "";
    if (headerLength > 0) {
        name = String.fromCodePoint(...binary.subarray(1, HEADER_LENGTH)).trim();
        annotations.push(new ProgramAnnotation("Magic number", 0, 1));
        annotations.push(new ProgramAnnotation("Name" + (name !== "" ? " (" + name + ")" : ""), 1, HEADER_LENGTH));
    }

    const lines: EdtasmLine[] = [];
    let pos = headerLength;
    while (true) {
        const pastEnd = pos + (numbered ? LINE_NUMBER_LENGTH : 0) >= binary.length;
        if (pastEnd || binary[pos] === END_OF_PROGRAM) {
            // End of program.
            let markedLength: number | undefined = undefined;
            if (pos < binary.length && binary[pos] === END_OF_PROGRAM) {
                markedLength = pos + 1;
                annotations.push(new ProgramAnnotation("End of file marker", pos, pos + 1));
            } else if (error === undefined) {
                error = "File is not terminated with 0x" + toHexByte(END_OF_PROGRAM);
            }
            return new EdtasmFile(binary, error, annotations, name, lines, headerLength, markedLength);
        }

        // Read line number.
        let lineNumber: number | undefined = undefined;
        if (numbered) {
            lineNumber = 0;
            for (let i = 0; i < LINE_NUMBER_LENGTH; i++) {
                if (error === undefined && !isValidLineNumberChar(binary[pos], headerLength > 0)) {
                    error = "Invalid line number at position " + pos;
                }
                lineNumber = lineNumber*10 + (binary[pos] & 0x0F);
                pos++;
            }

            annotations.push(new ProgramAnnotation("Line number (" + formatLineNumber(lineNumber) + ")",
                pos - LINE_NUMBER_LENGTH, pos));
        }

        // Parse line.
        let columnNumber = 0;
        const linePos = pos;
        const parts: string[] = [];
        while (pos < binary.length && !isNewline(binary[pos]) && binary[pos] !== END_OF_PROGRAM) {
            let text: string;
            if (numbered && pos === linePos && binary[pos] === TAB) {
                // A tab after the line number, where most files have a space.
                text = " ";
            } else if (binary[pos] === TAB) {
                // Tab.
                text = "".padEnd(8 - columnNumber % 8);
            } else {
                // Non-tab.
                text = String.fromCodePoint(binary[pos]);
            }
            parts.push(text);
            columnNumber += text.length;
            pos++;
        }

        const hasSeparator = numbered && pos > linePos && (binary[linePos] === SPACE || binary[linePos] === TAB);
        const source = Array.from(binary.subarray(linePos + (hasSeparator ? 1 : 0), pos),
            b => String.fromCodePoint(b)).join("");
        lines.push(new EdtasmLine(lineNumber, parts.join(""), source));

        // Skip EOL. Without line numbers, a second one is a blank line.
        if (numbered) {
            while (pos < binary.length && isNewline(binary[pos])) {
                pos++;
            }
        } else if (pos < binary.length && isNewline(binary[pos])) {
            pos++;
        }

        annotations.push(new ProgramAnnotation("Line text", linePos, pos));
    }
}
