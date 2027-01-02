import {describe, expect, it} from "vitest";
import {computeArcCrc} from "./ArcArchive.js";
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

const SECTOR_SIZE = 256;

/**
 * An entry of the directory of a library made by the TRS-80's LU.
 */
interface Trs80Entry {
    /** The name and extension, padded to 11 characters. */
    name: string;
    contents: string;
    /** The status byte, 0 by default. */
    status?: number;
    /** "MM/DD/YY". */
    date?: string;
    /** What to add to the right CRC. */
    crcError?: number;
    /** Whether the file was added by a version that doesn't write pad sizes or CRCs. */
    old?: boolean;
}

/**
 * Make a library like the TRS-80's LU does, whose directory is one sector.
 */
function makeTrs80Lbr(entries: Trs80Entry[]): Uint8Array {
    const word = (value: number) => [value & 0xFF, value >> 8];
    const ascii = (text: string) => Array.from(Buffer.from(text, "latin1"));
    const directory: number[] = [0, 0, ...ascii(" ".repeat(12) + "12/30/86"), 0, 0, 0, 1, 0, 0, 0, 0, 150, 0];
    const data: number[] = [];
    for (const entry of entries) {
        const sectors = ascii(entry.contents);
        const padSize = -sectors.length & (SECTOR_SIZE - 1);
        sectors.push(...new Array<number>(padSize).fill(0));
        const crc = (computeArcCrc(Uint8Array.from(sectors)) + (entry.crcError ?? 0)) & 0xFFFF;
        directory.push(entry.status ?? 0, 0, ...ascii(entry.name), 0, ...ascii(entry.date ?? "12/30/86"), 0,
            ...word(1 + data.length/SECTOR_SIZE), ...word(sectors.length/SECTOR_SIZE),
            ...(entry.old ? ascii("     ") : [padSize, ...word(crc), 150, 0]));
        data.push(...sectors);
    }
    while (directory.length < SECTOR_SIZE) {
        directory.push(0xFF, 0, ...ascii(" ".repeat(21)), ...new Array<number>(9).fill(0));
    }
    return Uint8Array.from([...directory, ...data]);
}

describe("an LBR library made by the TRS-80's LU", () => {
    it("has the files that aren't deleted, without their padding", () => {
        const binary = makeTrs80Lbr([
            {name: "HELLO   TXT", contents: "Hello"},
            {name: "GONE    TXT", contents: "Gone", status: 0xFE},
            {name: "NOEXT      ", contents: "x".repeat(SECTOR_SIZE)},
        ]);
        expect(decodeTrs80File(binary, {filename: "x.lbr"}).className).to.equal("LbrArchive");
        const archive = decode(binary);
        expect(archive.getDescription()).to.equal("LBR library with 2 files");
        expect(archive.files.map(file => file.filename)).to.eql(["HELLO.TXT", "NOEXT"]);
        expect(String.fromCharCode(...archive.files[0].binary)).to.equal("Hello");
        expect(archive.files[1].binary.length).to.equal(SECTOR_SIZE);
        expect(archive.files.map(file => file.wholeRecords)).to.eql([false, false]);
        expect(archive.files.map(file => file.crcIsValid)).to.eql([true, true]);
        expect(archive.annotations.map(annotation => annotation.begin)).to.eql([0, SECTOR_SIZE, 3*SECTOR_SIZE]);
    });

    it("has whole sectors and no CRC for a file that was added by a version before 1.30", () => {
        const files = decode(makeTrs80Lbr([
            {name: "OLD     TXT", contents: "Hello", old: true},
            {name: "NEW     TXT", contents: "Hello"},
            {name: "BAD     TXT", contents: "Hello", crcError: 1},
        ])).files;
        expect(files.map(file => file.binary.length)).to.eql([SECTOR_SIZE, 5, 5]);
        expect(files.map(file => file.wholeRecords)).to.eql([true, false, false]);
        expect(files.map(file => file.crcIsValid)).to.eql([undefined, true, false]);
    });

    it("has the days that the files were added", () => {
        const files = decode(makeTrs80Lbr([
            {name: "A       TXT", contents: "Hello", date: "09/14/86"},
            {name: "B       TXT", contents: "Hello", date: "00/00/00"},
            {name: "C       TXT", contents: "Hello", date: "02/30/87"},
        ])).files;
        expect(files.map(file => file.created)).to.eql([new Date(1986, 8, 14), undefined, undefined]);
        expect(files.map(file => file.updated)).to.eql([undefined, undefined, undefined]);
        expect(files[0].datesHaveTimes).to.equal(false);
    });

    it("says when the library ends before a file does", () => {
        const binary = makeTrs80Lbr([{name: "A       TXT", contents: "Hello"}, {name: "B       TXT", contents: "Hi"}]);
        const files = decode(binary.subarray(0, 2*SECTOR_SIZE + 1)).files;
        expect(files.map(file => file.cutShort)).to.eql([false, true]);
        expect(files.map(file => file.binary.length)).to.eql([5, 1]);
    });

    it("isn't seen in other data", () => {
        // The directory's name isn't blank, or it doesn't start at sector 0, or it has no sectors, or too many.
        for (const [offset, value] of [[1, 1], [2, 0x41], [0x17, 1], [0x19, 0], [0x19, 2], [0x19, 8]]) {
            const binary = makeTrs80Lbr([{name: "A       TXT", contents: ""}]);
            binary[offset] = value;
            expect(decodeLbrArchive(binary)).to.be.undefined;
        }
        expect(decodeLbrArchive(makeTrs80Lbr([]).subarray(0, SECTOR_SIZE - 1))).to.be.undefined;
    });
});
