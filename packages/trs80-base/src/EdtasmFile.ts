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

function isValidLineNumberChar(n: number) {
    return n >= 0xB0 && n <= 0xB9;
}

function isNewline(n: number): boolean {
    return n == 0x0A || n == 0x0D;
}

function formatLineNumber(lineNumber: number): string {
    return lineNumber.toString().padStart(LINE_NUMBER_LENGTH, "0")
}

/**
 * Whether the binary represents an EDTASM program, with or without the header (see
 * {@link edtasmHeaderLength}).
 *
 * https://www.trs-80.com/wordpress/tips/formats/#edasfile
 */
export function isEdtasmProgram(binary: Uint8Array): boolean {
    return edtasmHeaderLength(binary) !== undefined;
}

/**
 * Whether the bytes at pos are a line number (five digits with bit 7 set) and the space or tab after it.
 *
 * @param binary the file.
 * @param pos where the line would start.
 */
function isLineStart(binary: Uint8Array, pos: number): boolean {
    if (pos + LINE_NUMBER_LENGTH >= binary.length) {
        return false;
    }
    for (let i = 0; i < LINE_NUMBER_LENGTH; i++) {
        if (!isValidLineNumberChar(binary[pos + i])) {
            return false;
        }
    }
    const separator = binary[pos + LINE_NUMBER_LENGTH];
    return separator === TAB || separator === SPACE;
}

/**
 * How many bytes of header the EDTASM file has: 7 for the usual 0xD3 and six-character name, then a line
 * whose number is followed by a space or a tab; 0 for a file with no header, as the disk versions save them
 * (a tab after the number from the Series I EDTASM and EDIT-80, a space from others); or undefined if it
 * isn't an EDTASM file.
 * With no magic number to go by, a file with no header must end its first line with a CR, and have a second
 * line, the end of the program, or the end of the file right after it.
 */
function edtasmHeaderLength(binary: Uint8Array | null | undefined): number | undefined {
    if (binary == null || binary.length < HEADER_LENGTH) {
        return undefined;
    }
    if (binary[0] === HEADER_MAGIC) {
        for (let i = 1; i < HEADER_LENGTH; i++) {
            if (!isValidProgramNameChar(binary[i])) {
                return undefined;
            }
        }
        return isLineStart(binary, HEADER_LENGTH) ? HEADER_LENGTH : undefined;
    }
    if (!isLineStart(binary, 0)) {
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
    if (binary[pos] === END_OF_PROGRAM) {
        return 0;
    }
    pos++;
    const followedByLine = pos >= binary.length || binary[pos] === END_OF_PROGRAM || isLineStart(binary, pos);
    return followedByLine ? 0 : undefined;
}

/**
 * Single line of assembly language source code.
 */
export class EdtasmLine {
    // Originally as five-digit number.
    public readonly lineNumber: number;
    // Tabs expanded, no newline.
    public readonly line: string;

    constructor(lineNumber: number, line: string) {
        this.lineNumber = lineNumber;
        this.line = line;
    }

    /**
     * Return this line in ASCII, without terminating newline.
     */
    public asAscii(): string {
        return formatLineNumber(this.lineNumber) + " " + this.line;
    }

    /**
     * Return this line as an assembler reads it: without the line number or the separator after it, so that
     * a label starts in the first column and an instruction is indented.
     */
    public asSource(): string {
        return this.line.startsWith(" ") ? this.line.substring(1) : this.line;
    }
}

/**
 * Assembly language source code.
 */
export class EdtasmFile extends AbstractTrs80File {
    public readonly className = "EdtasmFile";
    public readonly name: string;
    public readonly lines: EdtasmLine[];
    // The number of bytes up to and including the end marker, or undefined if there's no marker.
    private readonly markedLength: number | undefined;

    public override getDescription(): string {
        return "EDTASM file" + (this.name !== "" ? " (" + this.name + ")" : "");
    }

    constructor(binary: Uint8Array, error: string | undefined, annotations: ProgramAnnotation[],
                name: string, lines: EdtasmLine[], markedLength: number | undefined) {

        super(binary, error, annotations);
        this.name = name;
        this.lines = lines;
        this.markedLength = markedLength;
    }

    /**
     * An EDTASM file ends with its end marker, 0x1A.
     */
    public override getMarkedLength(): number | undefined {
        return this.markedLength;
    }

    /**
     * Return this program in ASCII, with line numbers.
     */
    public asAscii(): string {
        return this.lines.map(line => line.asAscii() + "\n").join("");
    }

    /**
     * Return this program's lines as an assembler reads them, without line numbers.
     */
    public asSourceLines(): string[] {
        return this.lines.map(line => line.asSource());
    }
}

/**
 * Decode the program or return undefined if the file isn't an EDTASM file.
 */
export function decodeEdtasmFile(binary: Uint8Array): EdtasmFile | undefined {
    const headerLength = edtasmHeaderLength(binary);
    if (headerLength === undefined) {
        return undefined;
    }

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
        if (pos + LINE_NUMBER_LENGTH >= binary.length || (pos < binary.length && binary[pos] === END_OF_PROGRAM)) {
            // End of program.
            let markedLength: number | undefined = undefined;
            if (pos < binary.length && binary[pos] === END_OF_PROGRAM) {
                markedLength = pos + 1;
                annotations.push(new ProgramAnnotation("End of file marker", pos, pos + 1));
            } else if (error === undefined) {
                error = "File is not terminated with 0x" + toHexByte(END_OF_PROGRAM);
            }
            return new EdtasmFile(binary, error, annotations, name, lines, markedLength);
        }

        // Read line number.
        let lineNumber = 0;
        for (let i = 0; i < LINE_NUMBER_LENGTH; i++) {
            if (error === undefined && !isValidLineNumberChar(binary[pos])) {
                error = "Invalid line number at position " + pos;
            }
            lineNumber = lineNumber*10 + (binary[pos] - 0xB0);
            pos++;
        }

        annotations.push(new ProgramAnnotation("Line number (" + formatLineNumber(lineNumber) + ")",
            pos - LINE_NUMBER_LENGTH, pos));

        // Parse line.
        let columnNumber = 0;
        const linePos = pos;
        const parts: string[] = [];
        while (pos < binary.length && !isNewline(binary[pos]) && binary[pos] !== END_OF_PROGRAM) {
            let text: string;
            if (pos === linePos && binary[pos] === TAB) {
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

        lines.push(new EdtasmLine(lineNumber, parts.join("")));

        // Skip EOL.
        while (pos < binary.length && isNewline(binary[pos])) {
            pos++;
        }

        annotations.push(new ProgramAnnotation("Line text", linePos, pos));
    }
}
