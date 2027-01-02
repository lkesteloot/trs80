import {describe, expect, it} from "vitest";
import {
    type CpmCompressedFile, CpmCompression, cpmCompressionToString, decodeCpmCompressedFile
} from "./CpmCompressedFile.js";
import {decodeLevel1Program} from "./Level1Program.js";
import {decodeTrs80File} from "./Trs80FileDecoder.js";

/**
 * The squeezed data of "AAB": two nodes, for A and the other node, and for B and the end.
 */
const SQUEEZED_AAB = [0x02, 0x00, 0xBE, 0xFF, 0x01, 0x00, 0xBD, 0xFF, 0xFF, 0xFE, 0x34];

/**
 * The sum of the bytes of "AAB".
 */
const AAB_SUM = 65 + 65 + 66;

/**
 * A listing of a BASIC program, which starts with spaces, since CrLZH can copy those from before the start of the file.
 */
const LISTING = " ".repeat(10) +
    Array.from({length: 30}, (_, i) => (i + 1)*10 + ' PRINT "LINE ' + (i + 1) + '"\r').join("");
const LISTING_SUM = 0x8144;

/**
 * LISTING, compressed the way that versions 1 and 2 of CRLZH do, by a separate program that was written for this test.
 * The first ends with a whole byte, and the second doesn't.
 */
const CRLZH_1_LISTING = Buffer.from(
    "kgBu91qu13On2O9g6zrX17z7mHd5feSwRta9tvbQI09mpvqQRrp7G/rBGXnl4EgRpqpeDIEY2qjhThGghTw5wi7wdGwqGcT2zhPDHtKn" +
    "vNmD4cfny8+PqOSfccg/FMn6to/mOn+1xAIRIDB9AoRIHB9BDSgpmQZFIO3Og71aDlqQc2+L/lGAMQd1aDvNQcjEHK5B0NQdLkHW1B2O" +
    "QdjUHYKD/+g4Ag4/QcgQdb9B1woPKg==", "base64");
const CRLZH_2_LISTING = Buffer.from(
    "kgDd7rVdrudPsd7B1nWvr3n3MO7y+8lhG1r229tBGns1N9SEa6exv6wjLzy8CQRpqpeDIIxtVHCnEaCFPDnEXeDo2FQ1ie2cTwy7Sq7z" +
    "ZheHH68vPl6jkr3HIXxTK+raX5jq/tcYCETAwfYKETBwfYQ0sKZmGRTDtzsO9Ww5amHNvkfykgGMO6th3msORjDlcw6GsOlzDraw7HMO" +
    "xrDsFh//YcAYcfsOQMOt+w64WHlQ", "base64");

/**
 * Make a CrLZH file, and decode it.
 *
 * @param readerVersion the oldest version that can read it.
 * @param data the compressed data.
 * @param sum the checksum.
 * @param checksumType the type of checksum that it claims to be.
 */
function makeCrLzh(readerVersion: number, data: Uint8Array, sum: number, checksumType = 0): CpmCompressedFile {
    return decodeCpmCompressedFile(Uint8Array.from([0x76, 0xFD, ...Buffer.from("HELLO.BAS\0", "latin1"),
        readerVersion, readerVersion, checksumType, 0, ...data, sum & 0xFF, sum >> 8]))!;
}

/**
 * Make a file that starts like a compressed one.
 *
 * @param signature the second byte.
 * @param name the name and whatever follows it.
 * @param sum the sum of the original bytes, which only a squeezed file has here.
 */
function makeFile(signature: number, name: string, sum?: number): Uint8Array {
    return Uint8Array.from([0x76, signature, ...(sum === undefined ? [] : [sum & 0xFF, sum >> 8]),
        ...Buffer.from(name, "latin1"), 0, ...SQUEEZED_AAB]);
}

describe("a file compressed on CP/M", () => {
    it("is decompressed if it's squeezed", () => {
        const file = decodeCpmCompressedFile(makeFile(0xFF, "HELLO.TXT", AAB_SUM));
        expect(file?.compression).to.equal(CpmCompression.SQUEEZED);
        expect(file?.originalFilename).to.equal("HELLO.TXT");
        expect(file?.getDescription()).to.equal("Squeezed file (HELLO.TXT)");
        const contents = file?.decompress();
        expect(String.fromCharCode(...contents?.binary ?? [])).to.equal("AAB");
        expect(contents?.isValid).to.equal(true);
    });

    it("isn't valid if the sum is wrong", () => {
        const contents = decodeCpmCompressedFile(makeFile(0xFF, "HELLO.TXT", AAB_SUM + 1))?.decompress();
        expect(contents?.binary.length).to.equal(3);
        expect(contents?.isValid).to.equal(false);
    });

    it("is decompressed if it's CrLZH, by either version", () => {
        for (const [readerVersion, data] of [[0x10, CRLZH_1_LISTING], [0x20, CRLZH_2_LISTING]] as const) {
            const file = makeCrLzh(readerVersion, data, LISTING_SUM);
            expect(file.compression).to.equal(CpmCompression.CRLZH);
            expect(file.getDescription()).to.equal("CrLZH file (HELLO.BAS)");
            const {binary, isValid} = file.decompress()!;
            expect(String.fromCharCode(...binary)).to.equal(LISTING);
            expect(isValid).to.equal(true);
        }
    });

    it("isn't valid CrLZH if the sum is wrong or the end is missing", () => {
        expect(makeCrLzh(0x10, CRLZH_1_LISTING, LISTING_SUM + 1).decompress()?.isValid).to.equal(false);
        // Without the end, a type of checksum that we can't check doesn't make it valid.
        for (const checksumType of [0, 1]) {
            const {binary, isValid} = makeCrLzh(0x10, CRLZH_1_LISTING.subarray(0, 50), 0, checksumType).decompress()!;
            expect(LISTING.startsWith(String.fromCharCode(...binary.subarray(0, 50)))).to.equal(true);
            expect(isValid).to.equal(false);
        }
        expect(decodeCpmCompressedFile(Uint8Array.from([0x76, 0xFD, ...Buffer.from("A.B\0")]))?.decompress()?.isValid)
            .to.equal(false);
    });

    it("isn't checked if its type of checksum is unknown", () => {
        expect(makeCrLzh(0x10, CRLZH_1_LISTING, 0, 1).decompress()?.isValid).to.equal(true);
    });

    it("is only named if it's crunched, or from a newer CRLZH", () => {
        const file = decodeCpmCompressedFile(makeFile(0xFE, "HELLO.TXT"));
        expect(file?.compression).to.equal(CpmCompression.CRUNCHED);
        expect(file?.getDescription()).to.equal("Crunched file (HELLO.TXT)");
        expect(file?.decompress()).to.be.undefined;
        expect(makeCrLzh(0x21, CRLZH_2_LISTING, LISTING_SUM).decompress()).to.be.undefined;
    });

    it("has its name without a comment, a date, or padding", () => {
        for (const [stored, filename] of [
            ["HELLO.TXT [A comment.]", "HELLO.TXT"], ["HELLO.TXT[x]", "HELLO.TXT"], ["HELLO.C\x01\x02", "HELLO.C"],
            [" HELLO.TXT", "HELLO.TXT"], ["HELLO.", "HELLO."], ["hello.lbr", "hello.lbr"],
            // Bit 7 can hold attributes.
            ["HELLO.T\xD8T", "HELLO.TXT"],
        ]) {
            expect(decodeCpmCompressedFile(makeFile(0xFE, stored))?.originalFilename).to.equal(filename);
        }
    });

    it("isn't seen in other data that starts the same way", () => {
        for (const stored of ["", "HELLO", ".TXT", "\x01\x02.TXT", "TOOLONGNAME.TXT"]) {
            expect(decodeCpmCompressedFile(makeFile(0xFE, stored))).to.be.undefined;
        }
        expect(decodeCpmCompressedFile(makeFile(0xFC, "HELLO.TXT"))).to.be.undefined;
        expect(decodeCpmCompressedFile(Uint8Array.from([0x76]))).to.be.undefined;
        expect(decodeCpmCompressedFile(Uint8Array.from([0x76, 0xFE, 0x41, 0x2E]))).to.be.undefined;
    });

    it("is recognized whatever its name, except as a .BIN file", () => {
        const binary = makeFile(0xFF, "HELLO.TXT", AAB_SUM);
        expect(decodeTrs80File(binary, {filename: "HELLO.TQT"}).className).to.equal("CpmCompressedFile");
        expect(decodeTrs80File(binary, {filename: "HELLO.BIN"}).className).to.equal("RawBinaryFile");
    });

    it("isn't taken for a Level 1 program when its sum looks like an end address that fits its length", () => {
        // From 76FFh to 7700h is one byte, and up to 32 more than that can follow a Level 1 program.
        const binary = makeFile(0xFF, "HELLO.TXT", 0x0077);
        expect(decodeLevel1Program(binary)).to.not.be.undefined;
        expect(decodeTrs80File(binary, {filename: "HELLO.TQT"}).className).to.equal("CpmCompressedFile");
    });

    it("has a name for each compression", () => {
        expect([CpmCompression.SQUEEZED, CpmCompression.CRUNCHED, CpmCompression.CRLZH].map(cpmCompressionToString))
            .to.eql(["squeezed", "crunched", "CrLZH"]);
    });
});
