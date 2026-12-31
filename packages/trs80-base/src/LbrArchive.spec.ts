import {describe, expect, it} from "vitest";
import {CRC_16_CCITT} from "./Crc16.js";
import {decodeLbrArchive, LbrArchive} from "./LbrArchive.js";
import {decodeTrs80File} from "./Trs80FileDecoder.js";

const RECORD_SIZE = 128;

/**
 * An entry of a library's directory.
 */
interface Entry {
    /** The name and extension, padded to 11 characters. */
    name: string;
    contents: string;
    /** The status byte, 0 by default. */
    status?: number;
    /** The CRC to store, if not the right one. */
    crc?: number;
    /** The created and updated days, and their times. */
    dates?: [number, number, number, number];
    /** How many bytes at the end of the last record aren't part of the file. */
    padSize?: number;
}

/**
 * Make a library whose directory is one record.
 */
function makeLbr(entries: Entry[]): Uint8Array {
    const word = (value: number) => [value & 0xFF, value >> 8];
    const directory: number[] = [0, ...new Array<number>(11).fill(0x20), 0, 0, 1, 0, ...new Array<number>(16).fill(0)];
    const data: number[] = [];
    for (const entry of entries) {
        const records = Array.from(Buffer.from(entry.contents, "latin1"));
        while (records.length % RECORD_SIZE !== 0) {
            records.push(0x1A);
        }
        const crc = records.reduce((c, byte) => CRC_16_CCITT.update(c, byte), 0);
        directory.push(entry.status ?? 0, ...Buffer.from(entry.name, "latin1"),
            ...word(1 + data.length/RECORD_SIZE), ...word(records.length/RECORD_SIZE), ...word(entry.crc ?? crc),
            ...(entry.dates ?? [0, 0, 0, 0]).flatMap(word), entry.padSize ?? 0, 0, 0, 0, 0, 0);
        data.push(...records);
    }
    while (directory.length < RECORD_SIZE) {
        directory.push(0xFF);
    }
    return Uint8Array.from([...directory, ...data]);
}

/**
 * Decode a library that must be one.
 */
function decode(binary: Uint8Array): LbrArchive {
    const archive = decodeLbrArchive(binary);
    if (archive === undefined) {
        throw new Error("Not an LBR library");
    }
    return archive;
}

describe("an LBR library", () => {
    it("is recognized whatever its name, except as a .BIN file", () => {
        const binary = makeLbr([{name: "HELLO   TXT", contents: "Hello"}]);
        expect(decodeTrs80File(binary, {filename: "x.lbr"}).className).to.equal("LbrArchive");
        expect(decodeTrs80File(binary, {filename: "x.dat"}).className).to.equal("LbrArchive");
        expect(decodeTrs80File(binary, {filename: "x.bin"}).className).to.equal("RawBinaryFile");
    });

    it("has the files that aren't deleted", () => {
        const archive = decode(makeLbr([
            {name: "HELLO   TXT", contents: "Hello"},
            {name: "GONE    TXT", contents: "Gone", status: 0xFE},
            // Bit 7 of the name can hold attributes.
            {name: "NOEXT\xA0\xA0\xA0   ", contents: "x".repeat(RECORD_SIZE + 1)},
        ]));
        expect(archive.getDescription()).to.equal("LBR library with 2 files");
        expect(archive.files.map(file => file.filename)).to.eql(["HELLO.TXT", "NOEXT"]);
        expect(archive.files.map(file => file.binary.length)).to.eql([RECORD_SIZE, 2*RECORD_SIZE]);
        expect(String.fromCharCode(...archive.files[0].binary.subarray(0, 6))).to.equal("Hello\x1A");
        expect(archive.files[0].wholeRecords).to.equal(true);
        expect(archive.files[0].created).to.be.undefined;
        expect(archive.files[0].updated).to.be.undefined;
    });

    it("leaves out the bytes that aren't part of the file, if the library says how many", () => {
        const [file, unlikely] = decode(makeLbr([
            {name: "HELLO   TXT", contents: "Hello", padSize: RECORD_SIZE - 5},
            {name: "OTHER   TXT", contents: "Hello", padSize: 200},
        ])).files;
        expect(String.fromCharCode(...file.binary)).to.equal("Hello");
        expect(file.wholeRecords).to.equal(false);
        // The CRC is still that of the whole records.
        expect(file.crcIsValid).to.equal(true);
        expect(unlikely.binary.length).to.equal(RECORD_SIZE);
        expect(unlikely.wholeRecords).to.equal(true);
    });

    it("checks CRCs, where there are any", () => {
        const files = decode(makeLbr([
            {name: "GOOD    TXT", contents: "Hello"},
            {name: "BAD     TXT", contents: "Hello", crc: 1},
            {name: "NONE    TXT", contents: "Hello", crc: 0},
        ])).files;
        expect(files.map(file => file.crcIsValid)).to.eql([true, false, undefined]);
    });

    it("has dates, counted from January 1, 1978", () => {
        const files = decode(makeLbr([
            {name: "A       TXT", contents: "Hello", dates: [1, 366, 0, (17 << 11) | (36 << 5) | 1]},
            {name: "B       TXT", contents: "Hello", dates: [4000, 0, 0, 0]},
        ])).files;
        expect(files[0].created).to.eql(new Date(1978, 0, 1));
        expect(files[0].updated).to.eql(new Date(1979, 0, 1, 17, 36, 2));
        expect(files[1].created).to.eql(new Date(1988, 11, 13));
        expect(files[1].updated).to.be.undefined;
    });

    it("says when the library ends before a file does", () => {
        const binary = makeLbr([{name: "A       TXT", contents: "Hello"}, {name: "B       TXT", contents: "Hello"}]);
        const files = decode(binary.subarray(0, 2*RECORD_SIZE + 10)).files;
        expect(files.map(file => file.cutShort)).to.eql([false, true]);
        expect(files.map(file => file.binary.length)).to.eql([RECORD_SIZE, 10]);
    });

    it("isn't seen in other data", () => {
        expect(decodeLbrArchive(new Uint8Array(0))).to.be.undefined;
        expect(decodeLbrArchive(new Uint8Array(1024))).to.be.undefined;
        expect(decodeLbrArchive(new Uint8Array(1024).fill(0x20))).to.be.undefined;
        // The directory's name isn't blank, or it doesn't start at record 0, or it's longer than the file.
        for (const [offset, value] of [[1, 0x41], [0x0C, 1], [0x0E, 9], [0x0E, 0]]) {
            const binary = makeLbr([{name: "A       TXT", contents: "Hello"}]);
            binary[offset] = value;
            expect(decodeLbrArchive(binary)).to.be.undefined;
        }
    });
});
