import {describe, expect, it} from "vitest";
import {type AchArchive, AchMethod, decodeAchArchive} from "./AchArchive.js";
import {decodeTrs80File} from "./Trs80FileDecoder.js";

const INDEX_SIZE = 2048;

/**
 * A file in an archive.
 */
interface Entry {
    /** The name and extension, padded to 11 characters. */
    name: string;
    /** The bytes in the archive. */
    data: number[];
    /** The size to give for the original file, if it's compressed. */
    originalSize?: number;
    /** The method byte and its parameter, if it's compressed. */
    method?: [number, number];
    /** Whether the entry comes from a version before 3.2.0. */
    old?: boolean;
    recordLength?: number;
}

/**
 * The bytes of a string.
 */
function ascii(text: string): number[] {
    return Array.from(Buffer.from(text, "latin1"));
}

/**
 * Make an ACH archive.
 */
function makeAch(entries: Entry[]): Uint8Array {
    const number24 = (value: number) => [value >> 16, (value >> 8) & 0xFF, value & 0xFF];
    const index: number[] = [];
    const data: number[] = [];
    for (const {name, data: bytes, originalSize, method, old, recordLength} of entries) {
        const size = bytes.length - (old && method === undefined ? 1 : 0);
        index.push(...ascii(name), old ? 0 : 0xFD, recordLength ?? 0, ...number24(size),
            ...number24(INDEX_SIZE + data.length),
            ...(method === undefined ? [] : [0x53, ...number24(originalSize ?? 0), ...method]));
        while (index.length % 32 !== 0) {
            index.push(0xFF);
        }
        data.push(...bytes);
    }
    return Uint8Array.from([...index, ...new Array<number>(INDEX_SIZE - index.length).fill(0), ...data]);
}

/**
 * Decode an archive that must be one.
 */
function decode(binary: Uint8Array): AchArchive {
    const archive = decodeAchArchive(binary);
    if (archive === undefined) {
        throw new Error("Not an ACH archive");
    }
    return archive;
}

/**
 * Decompress the only file of an archive, and return its contents as a string and whether they're valid.
 */
function decompress(entry: Omit<Entry, "name">): [string, boolean] {
    const {binary, isValid} = decode(makeAch([{name: "A       TXT", ...entry}])).files[0].decompress();
    return [String.fromCharCode(...binary), isValid];
}

/**
 * Pack a string of 0s and 1s into bytes, high bit first.
 */
function bits(text: string): number[] {
    return (text.replaceAll(" ", "").match(/.{1,8}/g) ?? []).map(byte => parseInt(byte.padEnd(8, "0"), 2));
}

describe("an ACH archive", () => {
    it("is recognized whatever its name, except as a .BIN file", () => {
        const binary = makeAch([{name: "HELLO   TXT", data: ascii("Hello")}]);
        expect(decodeTrs80File(binary, {filename: "x.ach"}).className).to.equal("AchArchive");
        expect(decodeTrs80File(binary, {filename: "x.arc"}).className).to.equal("AchArchive");
        expect(decodeTrs80File(binary, {filename: "x.bin"}).className).to.equal("RawBinaryFile");
    });

    it("has files", () => {
        const archive = decode(makeAch([
            {name: "HELLO   TXT", data: ascii("Hello")},
            {name: "NOEXT      ", data: ascii("There"), recordLength: 80},
            {name: "PACKED  CMD", data: [1, 2, 3], originalSize: 3, method: [0xFF, 0]},
        ]));
        expect(archive.getDescription()).to.equal("ACH archive with 3 files");
        expect(archive.files.map(file => file.filename)).to.eql(["HELLO.TXT", "NOEXT", "PACKED.CMD"]);
        expect(archive.files.map(file => file.method)).to.eql(
            [AchMethod.STORED, AchMethod.STORED, AchMethod.RUN_LENGTH]);
        expect(archive.files.map(file => file.recordLength)).to.eql([256, 80, 256]);
        expect(archive.annotations.map(annotation => annotation.begin)).to.eql([0, 2048, 2053, 2058]);
        expect(String.fromCharCode(...archive.files[1].decompress().binary)).to.equal("There");
    });

    it("has run-length files, whose mark can stand for itself", () => {
        const data = [...ascii("A"), 1, 5, ...ascii("B"), 1, 0, ...ascii("C")];
        expect(decompress({data, originalSize: 8, method: [0xFF, 1]})).to.eql(["ABBBBB\x01C", true]);
        // Cut short in the middle of a run.
        expect(decompress({data: [0x41, 1, 5], originalSize: 6, method: [0xFF, 1]})).to.eql(["A", false]);
    });

    it("has Huffman files", () => {
        // Short codes for the first bytes of the table, and a 1 and the position for the others.
        const table = ascii(" etaoinH");
        const data = [...table, ...bits("1 00001000  001  01  0001  1 00000111")];
        expect(decompress({data, originalSize: 5, method: [0xFE, table.length]})).to.eql(["He tn", true]);
        // Six 0s is as far as ARCHIVE4 goes, and the 0s at the end aren't a code.
        expect(decompress({data: [...table, ...bits("0000001 01 0")], originalSize: 2,
            method: [0xFE, table.length]})).to.eql(["i ", true]);
    });

    it("says when a Huffman file is damaged", () => {
        const table = ascii("AB");
        for (const codes of ["01 0001", "01 1 00000011", "01 1 00000000", "01 1"]) {
            expect(decompress({data: [...table, ...bits(codes)], originalSize: 2, method: [0xFE, 2]}))
                .to.eql(["A", false]);
        }
    });

    it("allows for the sizes of old versions, which are one too small", () => {
        const files = decode(makeAch([
            {name: "A       TXT", data: ascii("Hello"), old: true},
            {name: "B       TXT", data: [...ascii("AB"), ...bits("01 001 01")], originalSize: 2, method: [0xFE, 2],
                old: true},
            // The last byte isn't there.
            {name: "C       TXT", data: [...ascii("AB"), ...bits("01 001")], originalSize: 2, method: [0xFE, 2],
                old: true},
            {name: "D       TXT", data: ascii("There")},
        ])).files;
        const contents = files.map(file => file.decompress());
        expect(contents.map(({binary}) => String.fromCharCode(...binary))).to.eql(["Hello", "ABA", "AB", "There"]);
        expect(contents.every(({isValid}) => isValid)).to.equal(true);
    });

    it("doesn't take the extra byte of an old version's stored file from the next file", () => {
        const binary = makeAch([
            {name: "A       TXT", data: ascii("Hello!"), old: true},
            {name: "B       TXT", data: ascii("There")},
        ]);
        // Drop the "!", so that the second file begins right after the size that the index gives for the first.
        const closedUp = Uint8Array.from([...binary.subarray(0, INDEX_SIZE), ...ascii("HelloThere")]);
        closedUp[32 + 0x12]--;
        const contents = decode(closedUp).files.map(file => file.decompress());
        expect(contents.map(({binary, isValid}) => [String.fromCharCode(...binary), isValid]))
            .to.eql([["Hello", false], ["There", true]]);
    });

    it("isn't seen in other data", () => {
        expect(decodeAchArchive(new Uint8Array(0))).to.be.undefined;
        expect(decodeAchArchive(new Uint8Array(4096))).to.be.undefined;
        expect(decodeAchArchive(new Uint8Array(4096).fill(0x20))).to.be.undefined;
        expect(decodeAchArchive(makeAch([]))).to.be.undefined;
        // A bad character in the name, version, start, compression, or unused entry.
        for (const [offset, value] of [[3, 0x0D], [0, 0x20], [0x0B, 1], [0x11, 9], [0x13, 0], [40, 1]]) {
            const binary = makeAch([{name: "A       TXT", data: ascii("Hello")}]);
            binary[offset] = value;
            expect(decodeAchArchive(binary)).to.be.undefined;
        }
        // An unknown method.
        expect(decodeAchArchive(makeAch([{name: "A       TXT", data: [1], originalSize: 1, method: [0xFD, 0]}])))
            .to.be.undefined;
    });
});
