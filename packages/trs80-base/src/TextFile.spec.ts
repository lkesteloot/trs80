import {describe, expect, it} from "vitest";
import {decodeTextFile, looksLikeText, TextFile, textLengthWithoutPadding} from "./TextFile.js";
import {decodeTrs80CassetteFile, decodeTrs80File, getTrs80FileExtension} from "./Trs80FileDecoder.js";
import {ZeusFile} from "./ZeusFile.js";

/**
 * The bytes of a string, one per character.
 */
function bytesOf(text: string): Uint8Array {
    return Uint8Array.from(text, ch => ch.charCodeAt(0));
}

/**
 * Two lines of source as Zeus saves them, each with a long comment, so that the file has no NUL and few odd bytes.
 * The records are the length, the header, the text with a one-byte keyword (EQU), and 0Dh.
 */
function makeWordyZeusSource(): Uint8Array {
    const records = ["LONGLABEL\t\xCB\t1", "OTHERLABEL\t\xCB\t2"].map(text => {
        const body = "\x40" + text + "\t;" + "x".repeat(70) + "\r";
        return String.fromCharCode(body.length + 1) + body;
    });
    return bytesOf(records.join(""));
}

describe("looksLikeText", () => {
    it("accepts printable text with any line endings, and padding", () => {
        expect(looksLikeText(bytesOf("HELLO\rWORLD\r"))).to.be.true;
        expect(looksLikeText(bytesOf("HELLO\r\nWORLD\n\tx"))).to.be.true;
        expect(looksLikeText(bytesOf("HELLO\r\x1A\x1A\x1A"))).to.be.true;
        expect(looksLikeText(bytesOf("HELLO\r\0\0\0\0"))).to.be.true;
        expect(looksLikeText(new Uint8Array(0))).to.be.true;
    });

    it("tolerates a few odd bytes but not many", () => {
        expect(looksLikeText(bytesOf("a".repeat(39) + "\x80"))).to.be.true;
        expect(looksLikeText(bytesOf("a".repeat(30) + "\x80\x81\x82\x83"))).to.be.false;
    });

    it("rejects anything with a NUL inside, and files of only padding", () => {
        expect(looksLikeText(bytesOf("HELLO\0WORLD"))).to.be.false;
        expect(looksLikeText(new Uint8Array(100))).to.be.false;
        expect(looksLikeText(bytesOf("\x1A\x1A"))).to.be.false;
        expect(looksLikeText(Uint8Array.from([0xFF, 0x0E, 0x3F, 0x0A, 0x00, 0x8E, 0x00, 0x00, 0x00]))).to.be.false;
    });

    it("doesn't take Zeus source for text, even with no NUL and few odd bytes", () => {
        const source = makeWordyZeusSource();
        expect(source.includes(0)).to.be.false;
        expect(source.filter(c => c >= 0x80).length*20).to.be.lessThan(source.length);
        expect(looksLikeText(source)).to.be.false;
        expect(decodeTrs80File(source)).to.be.instanceOf(ZeusFile);
    });
});

describe("textLengthWithoutPadding", () => {
    it("drops only what's at the end", () => {
        expect(textLengthWithoutPadding(bytesOf("A\x1AB\0C\x1A\0\x1A"))).to.equal(5);
        expect(textLengthWithoutPadding(bytesOf("\0\x1A"))).to.equal(0);
    });
});

describe("TextFile", () => {
    const TEXT = bytesOf(". Start the game\rDO GAME\r");

    it("is decoded from plain text, whatever its extension", () => {
        for (const filename of ["", "NOTES", "START.JCL", "READ.ME", "GAME.DOC", "INSTALL.BLD", "OLD.CMD", "X.DSK", "X.DMK"]) {
            const file = decodeTrs80File(TEXT, {filename});
            expect(file, filename).to.be.instanceOf(TextFile);
            expect(file.getDescription(), filename).to.equal("Text file");
            expect(getTrs80FileExtension(file), filename).to.equal(".TXT");
        }
    });

    it("keeps its bytes as they are, padding and all", () => {
        const binary = bytesOf("LINE 1\rLINE 2\r\n\x1A\0\0");
        expect(decodeTrs80File(binary, {filename: "NOTES.TXT"}).binary).to.eql(binary);
    });

    it("leaves formats that are stored as text to their own decoders", () => {
        expect(decodeTrs80File(bytesOf("10 PRINT \"HI\"\r20 GOTO 10\r"), {filename: "HI.TXT"}).className)
            .to.equal("BasicProgram");
    });

    it("isn't a file whose name says that it's raw bytes", () => {
        for (const filename of ["FONT.BIN", "LEVEL2.ROM"]) {
            expect(decodeTrs80File(TEXT, {filename}).className, filename).to.equal("RawBinaryFile");
        }
    });

    it("isn't a file with no bytes, only padding, or an error", () => {
        expect(decodeTextFile(new Uint8Array(0))).to.be.undefined;
        for (const binary of [new Uint8Array(0), new Uint8Array(256), bytesOf("NAME\0ADDRESS")]) {
            expect(decodeTrs80File(binary, {filename: "FILE.DAT"}).className).to.equal("RawBinaryFile");
        }
        const notGzip = decodeTrs80File(TEXT, {filename: "NOTES.TXT.gz"});
        expect(notGzip.className).to.equal("RawBinaryFile");
        expect(notGzip.error).to.not.be.undefined;
    });

    it("isn't data on a cassette, which can run into the next file's leader", () => {
        const binary = bytesOf("JONES,42\r" + "\x55".repeat(256));
        expect(looksLikeText(binary)).to.be.true;
        expect(decodeTrs80CassetteFile(binary, false).className).to.equal("RawBinaryFile");
    });
});
