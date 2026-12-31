import {describe, expect, it} from "vitest";
import {CpmCompression, cpmCompressionToString, decodeCpmCompressedFile} from "./CpmCompressedFile.js";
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

    it("is only named if it's crunched or CrLZH", () => {
        for (const [signature, compression, description] of [
            [0xFE, CpmCompression.CRUNCHED, "Crunched file (HELLO.TXT)"],
            [0xFD, CpmCompression.CRLZH, "CrLZH file (HELLO.TXT)"],
        ] as const) {
            const file = decodeCpmCompressedFile(makeFile(signature, "HELLO.TXT"));
            expect(file?.compression).to.equal(compression);
            expect(file?.getDescription()).to.equal(description);
            expect(file?.decompress()).to.be.undefined;
        }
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
