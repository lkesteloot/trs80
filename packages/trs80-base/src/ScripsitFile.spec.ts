import {describe, expect, it} from "vitest";
import {decodeScripsitFile, ScripsitFile, ScripsitKind} from "./ScripsitFile.js";
import {looksLikeText} from "./TextFile.js";
import {decodeTrs80File} from "./Trs80FileDecoder.js";

/**
 * The bytes of the parts, each of which is text or a byte.
 */
function bytesOf(...parts: (string | number)[]): number[] {
    return parts.flatMap(part => typeof part === "number" ? [part] : [...part].map(ch => ch.charCodeAt(0)));
}

/**
 * Decode a document that must be one.
 */
function decode(binary: Uint8Array): ScripsitFile {
    const file = decodeScripsitFile(binary);
    if (file === undefined) {
        throw new Error("Test file didn't decode as a Scripsit document");
    }
    return file;
}

describe("the original Scripsit", () => {
    const TEXT = bytesOf(">LM=5 RM=70", 0x8D, "Dear Sir:", 0x8E, 0x8E, "     It was a dark", 0x81, " and stormy night. ", 0x8E,
        ">*A comment", 0x8D, "Yours");

    it("has a line for each line and paragraph, without the format lines", () => {
        const file = decode(Uint8Array.from([...TEXT, 0x00, 0x33, 0x0D]));
        expect(file.kind).to.equal(ScripsitKind.SCRIPSIT);
        expect(file.getDescription()).to.equal("Scripsit document");
        expect(file.asAscii()).to.equal("Dear Sir:\n\n     It was a dark and stormy night.\nYours\n");
        expect(file.getWarning()).to.equal(undefined);
    });

    it("doesn't need the 00h at the end of the text", () => {
        expect(decode(Uint8Array.from(TEXT)).paragraphs.at(-1)).to.equal("Yours");
    });

    it("isn't plain text, but decodes from any name except one for raw bytes", () => {
        const binary = Uint8Array.from(TEXT);
        expect(looksLikeText(binary)).to.equal(false);
        expect(decodeTrs80File(binary, {filename: "LETTER"}).className).to.equal("ScripsitFile");
        expect(decodeTrs80File(binary, {filename: "LETTER.TXT"}).className).to.equal("ScripsitFile");
        expect(decodeTrs80File(binary, {filename: "LETTER.BIN"}).className).to.equal("RawBinaryFile");
    });

    it("isn't other text or data", () => {
        const letter = "It was a dark and stormy night. ".repeat(40);
        // No marks.
        expect(decodeScripsitFile(Uint8Array.from(bytesOf(letter)))).to.equal(undefined);
        // Line endings of other programs.
        expect(decodeScripsitFile(Uint8Array.from(bytesOf(letter, 0x8D, 0x0D)))).to.equal(undefined);
        // Too few marks for text with no end.
        expect(decodeScripsitFile(Uint8Array.from(bytesOf(letter, 0x8D)))).to.equal(undefined);
        // Data that starts like text.
        expect(decodeScripsitFile(Uint8Array.from([...TEXT, ...new Uint8Array(2000)]))).to.equal(undefined);
        // A picture made of graphics characters.
        expect(decodeScripsitFile(Uint8Array.from([...TEXT, 0x81, 0x82, 0x83, 0x84, 0x85]))).to.equal(undefined);
    });
});

/**
 * Make a SuperSCRIPSIT document.
 *
 * @param blocks the text of each block, in the order that they're in the file.
 * @param order the numbers of the blocks in the order that they're read.
 */
function makeSuperScripsit(blocks: number[][], order: number[]): Uint8Array {
    const binary = new Uint8Array(256*(6 + 4*blocks.length));
    binary.set([0xE0, ...bytesOf("LETTER/SCR".padEnd(24, "\x84"))]);
    binary.set([order.length, order[0]], 256);
    order.forEach((block, i) => {
        const length = blocks[block].length;
        binary.set([length & 0xFF, length >> 8, 1, 0x80, order[i + 1] ?? 0xFF], 258 + 5*i);
        binary.set([length & 0xFF, length >> 8, 0, 0, 0, 0, 0, ...blocks[block]], 256*(6 + 4*block));
    });
    return binary;
}

describe("SuperSCRIPSIT", () => {
    // Each format has a byte in it that looks like a letter.
    const FIRST = bytesOf(1, 2, "A", 4, 5, 0xEF, "The first", 0xF8, "line", 0xF7, 0xF5, "-", "underlined", 0xF5, "-", 0xF9);
    const SECOND = bytesOf(0xFD, 1, 2, "B", 4, 5, 0xEF, 0xFD, 1, 2, "C", 4, 5, 0xEF, 0xF2, "Hyphen", 0xFA, "ated", 0xFF, "junk");

    it("reads the blocks in the order of the index", () => {
        const file = decode(makeSuperScripsit([SECOND, FIRST], [1, 0]));
        expect(file.kind).to.equal(ScripsitKind.SUPERSCRIPSIT);
        expect(file.getDescription()).to.equal("SuperSCRIPSIT document");
        expect(file.paragraphs).to.eql(["The first line  underlined", "", "\tHyphenated"]);
        expect(file.getWarning()).to.equal(undefined);
    });

    it("annotates the file in order", () => {
        const binary = makeSuperScripsit([SECOND, FIRST], [1, 0]);
        const annotations = decode(binary).annotations;
        annotations.slice(1).forEach((annotation, i) => expect(annotation.begin).to.be.at.least(annotations[i].end));
        expect(annotations.at(-1)!.text).to.equal("Block 1 text");
        expect([...binary.subarray(annotations.at(-1)!.begin, annotations.at(-1)!.end)]).to.eql(FIRST);
    });

    it("goes by the block's length when the index has another", () => {
        const binary = makeSuperScripsit([[...FIRST, ...SECOND]], [0]);
        binary[258] -= 4;
        expect(decode(binary).paragraphs).to.have.length(3);
        expect(decode(binary).problems).to.eql([]);
    });

    it("gives what can be read of a damaged document, with a warning", () => {
        const binary = makeSuperScripsit([FIRST, SECOND], [0, 1]);
        const file = decode(binary.subarray(0, 256*10));
        expect(file.paragraphs).to.eql(["The first line  underlined"]);
        expect(file.getWarning()).to.equal("block 1 is missing; no end-of-text mark");
        expect(decode(binary.subarray(0, 256*6)).getWarning()).to.equal("block 0 is missing; block 1 is missing");
    });

    it("isn't a file whose index doesn't make sense", () => {
        const binary = makeSuperScripsit([FIRST, SECOND], [0, 1]);
        binary[262] = 0;
        expect(decodeScripsitFile(binary)).to.equal(undefined);
    });
});

describe("SCRIPSIT Pro", () => {
    it("reads the text", () => {
        const format = [0xEE, ...new Uint8Array(25).fill(0x41), 0xED];
        const file = decode(Uint8Array.from([0xE1, ...new Uint8Array(0xD1), ...format,
            ...bytesOf(0xE0, "One", 0xF8, "two", 0xEA, "+", 0xE9, "three", 0xFD), ...format, ...bytesOf("Four", 0xFA, "teen", 0xFF, 0, 0)]));
        expect(file.kind).to.equal(ScripsitKind.SCRIPSIT_PRO);
        expect(file.getDescription()).to.equal("SCRIPSIT Pro document");
        expect(file.asAscii()).to.equal("\tOne two  three\nFour-teen\n");
        expect(file.getWarning()).to.equal(undefined);
    });
});
