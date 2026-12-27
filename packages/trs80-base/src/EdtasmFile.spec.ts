import {describe, expect, it} from "vitest";
import {decodeEdtasmFile, EdtasmFile, isEdtasmProgram} from "./EdtasmFile.js";
import {decodeTrs80CassetteFile, decodeTrs80File} from "./Trs80FileDecoder.js";

/** A line number as EDTASM saves it: five digits with bit 7 set. */
function lineNumber(n: number): number[] {
    return [...n.toString().padStart(5, "0")].map(c => c.charCodeAt(0) | 0x80);
}

/** The bytes of ASCII text. */
function bytes(text: string): number[] {
    return [...text].map(c => c.charCodeAt(0));
}

/** The header of a file named TEST. */
const HEADER = [0xD3, ...bytes("TEST  ")];

/**
 * A file with no header, in the tab form, whose lines are numbered from first by 10 and say NOP, with as many
 * lines as fit in length bytes, padded with spaces in the last line and ending with the end marker.
 */
function headerlessFile(first: number, length: number): Uint8Array {
    const result: number[] = [];
    let lineNumberValue = first;
    while (result.length + 12 <= length - 1) {
        result.push(...lineNumber(lineNumberValue), ...bytes("\tNOP\r"));
        lineNumberValue += 10;
    }
    // Pad the last line's text to the length.
    const padding = length - 1 - result.length;
    result.splice(result.length - 1, 0, ...Array(padding).fill(0x20));
    result.push(0x1A);
    return new Uint8Array(result);
}

describe("EDTASM files", () => {
    it("reads the usual form: a header, and a space after each line number", () => {
        const file = decodeEdtasmFile(new Uint8Array([...HEADER,
            ...lineNumber(10), ...bytes(" \tORG\t7000H\r"), ...lineNumber(20), ...bytes(" \tEND\r"), 0x1A]));
        expect(file?.name).to.equal("TEST");
        expect(file?.error).to.be.undefined;
        expect(file?.asAscii()).to.equal("00010         ORG     7000H\n00020         END\n");
    });

    it("reads a name with digits in the header", () => {
        const file = decodeEdtasmFile(new Uint8Array([0xD3, ...bytes("MOD1EQ"),
            ...lineNumber(10), ...bytes(" \tEND\r"), 0x1A]));
        expect(file?.name).to.equal("MOD1EQ");
        expect(file?.error).to.be.undefined;
    });

    it("reads a tab after the line number as the space (the same lines as the first test)", () => {
        const file = decodeEdtasmFile(new Uint8Array([...HEADER,
            ...lineNumber(10), ...bytes("\t\tORG\t7000H\r"), ...lineNumber(20), ...bytes("\t\tEND\r"), 0x1A]));
        expect(file?.error).to.be.undefined;
        expect(file?.asAscii()).to.equal("00010         ORG     7000H\n00020         END\n");
    });

    it("reads a file with no header, as the Series I EDTASM saves them", () => {
        const binary = new Uint8Array([
            ...lineNumber(10), ...bytes("\t\tORG\t7000H\r"), ...lineNumber(20), ...bytes("\t\tEND\r"), 0x1A]);
        expect(isEdtasmProgram(binary)).to.be.true;
        const file = decodeEdtasmFile(binary);
        expect(file?.name).to.equal("");
        expect(file?.error).to.be.undefined;
        expect(file?.asAscii()).to.equal("00010         ORG     7000H\n00020         END\n");
    });

    it("reads a file with no header and a space after each line number", () => {
        const binary = new Uint8Array([
            ...lineNumber(10), ...bytes(" \tORG\t7000H\r"), ...lineNumber(20), ...bytes(" \tEND\r"), 0x1A]);
        expect(isEdtasmProgram(binary)).to.be.true;
        const file = decodeEdtasmFile(binary);
        expect(file?.name).to.equal("");
        expect(file?.error).to.be.undefined;
        expect(file?.asAscii()).to.equal("00010         ORG     7000H\n00020         END\n");
    });

    it("gives the lines without their line numbers, labels in the first column", () => {
        const file = decodeEdtasmFile(new Uint8Array([...HEADER,
            ...lineNumber(10), ...bytes(" START\tORG\t7000H\r"), ...lineNumber(20), ...bytes("\t\tRET\r"),
            ...lineNumber(30), ...bytes(" ; NOTE\r"), ...lineNumber(40), ...bytes("  END\tSTART\r"), 0x1A]));
        expect(file?.asSourceLines()).to.eql(["START\tORG\t7000H", "\tRET", "; NOTE", " END\tSTART"]);
    });

    it("reads a file with the header whose lines aren't numbered, as EDAS can save them", () => {
        const binary = new Uint8Array([...HEADER,
            ...bytes("START\tORG\t7000H\r\r\tDEFM\t'A\tB'\r\tEND\r"), 0x1A, ...bytes("OLD\r")]);
        expect(isEdtasmProgram(binary)).to.be.true;
        const file = decodeEdtasmFile(binary);
        expect(file?.name).to.equal("TEST");
        expect(file?.error).to.be.undefined;
        expect(file?.lines.map(line => line.lineNumber)).to.eql(new Array(4).fill(undefined));
        expect(file?.asSourceLines()).to.eql(["START\tORG\t7000H", "", "\tDEFM\t'A\tB'", "\tEND"]);
        expect(file?.asAscii()).to.equal("START   ORG     7000H\n\n        DEFM    'A      B'\n        END\n");
        expect(file?.getMarkedLength()).to.equal(binary.length - 4);
    });

    it("reads line numbers in plain ASCII, without bit 7, only after the header", () => {
        const lines = bytes("00010 \tORG\t7000H\r00020 \tEND\r");
        const file = decodeEdtasmFile(new Uint8Array([...HEADER, ...lines, 0x1A]));
        expect(file?.error).to.be.undefined;
        expect(file?.asAscii()).to.equal("00010         ORG     7000H\n00020         END\n");
        // Without the header, nothing tells such a file from text.
        expect(isEdtasmProgram(new Uint8Array([...lines, 0x1A]))).to.be.false;
    });

    it("doesn't take the header for source when something other than text follows it", () => {
        expect(isEdtasmProgram(new Uint8Array([...HEADER, 0x3C, 0x00, 0x00, 0x52, 0xC3, 0x00]))).to.be.false;
        // Text that never ends.
        expect(isEdtasmProgram(new Uint8Array([...HEADER, ...bytes("\tORG\t7000H")]))).to.be.false;
    });

    it("stops at the end marker, leaving what an older, longer version left after it", () => {
        const file = decodeEdtasmFile(new Uint8Array([
            ...lineNumber(10), ...bytes("\tEND\r"), 0x1A, ...lineNumber(20), ...bytes("\tNOP\r"), 0x1A]));
        expect(file?.lines.map(line => line.lineNumber)).to.eql([10]);
    });

    it("doesn't take other files for one with no header", () => {
        // Line-number bytes and a tab, then something that isn't a second line.
        expect(isEdtasmProgram(new Uint8Array([...lineNumber(10), 0x09, 0x41, 0x0D, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05])))
            .to.be.false;
        // A space after the number, then something that isn't a second line.
        expect(isEdtasmProgram(new Uint8Array([...lineNumber(10), 0x20, 0x41, 0x0D, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05])))
            .to.be.false;
        expect(isEdtasmProgram(new Uint8Array([0x01, 0x02, 0x00, 0x52]))).to.be.false;
        // A first line that never ends.
        expect(isEdtasmProgram(new Uint8Array([...lineNumber(10), ...bytes("\tNOP NOP NOP")]))).to.be.false;
    });

    it("is found by the file decoders before a Level 1 program that the first bytes could be", () => {
        // Line 00010's digits are a one-byte Level 1 program, which a file of 6 to 38 bytes fits; line 00100's
        // a 256-byte one, which a file of 261 to 293 bytes fits.
        for (const binary of [headerlessFile(10, 30), headerlessFile(100, 270)]) {
            expect(binary.length).to.be.oneOf([30, 270]);
            for (const file of [decodeTrs80File(binary, {filename: "SAMPLE.SRC"}),
                                decodeTrs80CassetteFile(binary, false)]) {
                expect(file).to.be.instanceOf(EdtasmFile);
                expect((file as EdtasmFile).error).to.be.undefined;
            }
        }
    });
});
