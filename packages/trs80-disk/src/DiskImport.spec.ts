import {
    BasicDialect, CassetteSpeed, decodeBasicProgram, decodeTrs80File, encodeSystemProgram, guessBasicDialect, parseBasicText,
    SystemProgramBuilder,
} from "trs80-base";
import {binaryAsCasFile} from "trs80-cassette";
import {describe, expect, it} from "vitest";
import {DiskError} from "./DiskError.js";
import {importHostFile, type ImportOptions} from "./DiskImport.js";

const DEFAULT_OPTIONS: ImportOptions = {ascii: false, binary: false, text: false, basic: BasicDialect.MODEL_III};

/**
 * Make the bytes of text.
 */
function bytesOf(text: string): Uint8Array {
    return new TextEncoder().encode(text);
}

/**
 * Make the text of bytes.
 */
function textOf(bytes: Uint8Array): string {
    return new TextDecoder().decode(bytes);
}

/**
 * A small system program that loads a few bytes at 0x5000 and starts there.
 */
function makeSystemProgram(): Uint8Array {
    const builder = new SystemProgramBuilder();
    builder.addBytes(0x5000, [0x3E, 0x2A, 0xC9]);
    return encodeSystemProgram("GAME", builder.getChunks(), 0x5000);
}

/**
 * Tokenize BASIC text the way the "convert" command does, through the file decoder.
 */
function convertTokenized(text: string): Uint8Array {
    const trs80File = decodeTrs80File(bytesOf(text), {filename: "x.bas"});
    expect(trs80File.className).to.equal("BasicProgram");
    return trs80File.binary;
}

describe("importHostFile", () => {
    const listing = "10 PRINT \"HELLO\"\n20 GOTO 10\n";

    it("tokenizes BASIC text with LF or CRLF line endings, as convert does", () => {
        const expected = convertTokenized(listing);
        for (const text of [listing, listing.replace(/\n/g, "\r\n"), listing.replace(/\n/g, "\r")]) {
            const result = importHostFile("hello.bas", bytesOf(text), DEFAULT_OPTIONS);
            expect(result.contents).to.eql(expected);
            expect(result.extension).to.equal(undefined);
            expect(result.messages).to.eql(["Tokenized hello.bas."]);
        }
    });

    it("keeps already tokenized BASIC as it is", () => {
        const tokenized = parseBasicText(listing) as Uint8Array;
        const result = importHostFile("hello.bas", tokenized, DEFAULT_OPTIONS);
        expect(result.contents).to.eql(tokenized);
        expect(result.messages).to.eql([]);
    });

    it("reads a program as the BASIC of the disk it was copied from when its bytes don't say", () => {
        const text = "10 CLS\r20 A=1\r";
        const tokenized = parseBasicText(text, BasicDialect.MODEL_III) as Uint8Array;
        expect(guessBasicDialect(tokenized)).to.equal(undefined);
        const model4 = {...DEFAULT_OPTIONS, basic: BasicDialect.MODEL_4};

        // Without knowing where it came from, it's read as the disk's BASIC, and kept.
        expect(importHostFile("hello.bas", tokenized, model4).contents).to.eql(tokenized);

        // Copied from a Model III disk, it's tokenized again for Model 4 BASIC.
        const result = importHostFile("hello.bas", tokenized, {...model4, sourceBasic: BasicDialect.MODEL_III});
        expect(result.contents).to.eql(parseBasicText(text, BasicDialect.MODEL_4));
        expect(result.messages).to.eql(["Converted hello.bas from Model III to Model 4 BASIC tokens."]);
    });

    it("converts cassette-format BASIC to disk format", () => {
        const tokenized = parseBasicText(listing) as Uint8Array;
        const program = decodeBasicProgram(tokenized)!;
        const result = importHostFile("hello.bas", program.asCassetteBinary("hello"), DEFAULT_OPTIONS);
        expect(result.contents).to.eql(tokenized);
        expect(result.messages).to.eql(["Converted hello.bas from cassette to disk format."]);
    });

    it("keeps BASIC text as text with CR line endings with --ascii", () => {
        const result = importHostFile("hello.bas", bytesOf("10 PRINT 1\r\n20 GOTO 10"),
            {ascii: true, binary: false, text: false, basic: BasicDialect.MODEL_III});
        expect(textOf(result.contents)).to.equal("10 PRINT 1\r20 GOTO 10\r");
        expect(result.messages).to.eql([]);
    });

    it("turns tokenized BASIC into text with --ascii", () => {
        const tokenized = parseBasicText(listing) as Uint8Array;
        const result = importHostFile("hello.bas", tokenized, {ascii: true, binary: false, text: false, basic: BasicDialect.MODEL_III});
        expect(textOf(result.contents)).to.equal("10 PRINT \"HELLO\"\r20 GOTO 10\r");
        expect(result.messages).to.eql(["Converted hello.bas to text."]);
    });

    it("names the file and line of a BASIC syntax error", () => {
        let error: unknown;
        try {
            importHostFile("bad.bas", bytesOf("10 PRINT 1\n20 PRINT 2\nGARBAGE\n40 END\n"), DEFAULT_OPTIONS);
        } catch (e) {
            error = e;
        }
        expect(error).to.be.instanceOf(DiskError);
        const message = (error as DiskError).message;
        expect(message).to.include("bad.bas");
        expect(message).to.include("line 3");
        expect(message).to.include("--ascii");
        expect(message).to.include("--binary");
    });

    it("refuses a .bas file that is binary garbage", () => {
        expect(() => importHostFile("bad.bas", Uint8Array.from([0x80, 0x81, 0xC3, 0x28]), DEFAULT_OPTIONS))
            .to.throw(DiskError, "bad.bas");
    });

    it("converts a .3bn system program to a CMD program with the CMD extension", () => {
        const result = importHostFile("game.3bn", makeSystemProgram(), DEFAULT_OPTIONS);
        expect(result.extension).to.equal("CMD");
        expect(result.messages).to.eql(["Converted game.3bn to a CMD program."]);
        const cmd = decodeTrs80File(result.contents, {filename: "game.cmd"});
        expect(cmd.className).to.equal("CmdProgram");
    });

    it("converts a .cas system program to a CMD program", () => {
        const cas = binaryAsCasFile(makeSystemProgram(), CassetteSpeed.LOW);
        const result = importHostFile("game.cas", cas, DEFAULT_OPTIONS);
        expect(result.extension).to.equal("CMD");
        expect(decodeTrs80File(result.contents, {filename: "game.cmd"}).className).to.equal("CmdProgram");
        expect(result.warnings).to.eql([]);
    });

    it("warns about a system program's bad checksums, unless it's copied as it is", () => {
        const program = makeSystemProgram();
        // The last block's checksum is before the three bytes of the entry point record.
        program[program.length - 4] ^= 0xFF;
        const cas = binaryAsCasFile(program, CassetteSpeed.LOW);
        for (const [name, bytes] of [["game.3bn", program], ["game.cas", cas]] as const) {
            const result = importHostFile(name, bytes, DEFAULT_OPTIONS);
            expect(result.extension).to.equal("CMD");
            expect(result.warnings).to.eql([name + ": bad checksum in 1 of 1 block"]);
            expect(importHostFile(name, bytes, {...DEFAULT_OPTIONS, binary: true}).warnings).to.eql([]);
        }
    });

    it("converts a .cas BASIC program to tokenized BASIC with the BAS extension", () => {
        const tokenized = parseBasicText(listing) as Uint8Array;
        const program = decodeBasicProgram(tokenized)!;
        const cas = binaryAsCasFile(program.asCassetteBinary("hello"), CassetteSpeed.LOW);
        const result = importHostFile("prog.cas", cas, DEFAULT_OPTIONS);
        expect(result.extension).to.equal("BAS");
        expect(result.contents).to.eql(tokenized);
    });

    it("refuses a .cas with several programs", () => {
        const system = binaryAsCasFile(makeSystemProgram(), CassetteSpeed.LOW);
        const both = new Uint8Array(system.length*2);
        both.set(system, 0);
        both.set(system, system.length);
        expect(() => importHostFile("two.cas", both, DEFAULT_OPTIONS)).to.throw(DiskError, /2 programs.*extract/);
    });

    it("refuses a .3bn file that isn't a system program", () => {
        expect(() => importHostFile("bad.3bn", Uint8Array.from([1, 2, 3, 4]), DEFAULT_OPTIONS))
            .to.throw(DiskError, "bad.3bn");
    });

    it("converts the line endings of text files", () => {
        for (const name of ["notes.txt", "PROG.ASM", "x.jcl", "x.doc", "x.hlp", "x.lst", "x.fix", "x.src"]) {
            const result = importHostFile(name, bytesOf("a\nb\r\nc\rd"), DEFAULT_OPTIONS);
            expect(textOf(result.contents)).to.equal("a\rb\rc\rd");
            expect(result.messages).to.eql(["Converted line endings of " + name + "."]);
            expect(result.extension).to.equal(undefined);
        }
    });

    it("says nothing about a text file that needs no conversion", () => {
        const result = importHostFile("notes.txt", bytesOf("a\rb\r"), DEFAULT_OPTIONS);
        expect(textOf(result.contents)).to.equal("a\rb\r");
        expect(result.messages).to.eql([]);
    });

    it("copies every file exactly with --binary", () => {
        const options = {ascii: false, binary: true, text: false, basic: BasicDialect.MODEL_III};
        for (const [name, bytes] of [
            ["hello.bas", bytesOf(listing)], ["game.3bn", makeSystemProgram()], ["notes.txt", bytesOf("a\nb\n")],
        ] as [string, Uint8Array][]) {
            const result = importHostFile(name, bytes, options);
            expect(result.contents).to.eql(bytes);
            expect(result.extension).to.equal(undefined);
            expect(result.messages).to.eql([]);
        }
    });

    it("copies files with other extensions exactly", () => {
        const bytes = bytesOf("a\nb\r\n");
        for (const name of ["game.cmd", "data.dat", "readme.md", "noextension", "x.TXT.bak"]) {
            const result = importHostFile(name, bytes, DEFAULT_OPTIONS);
            expect(result.contents).to.eql(bytes);
            expect(result.messages).to.eql([]);
        }
    });

    it("converts only the line endings of every file with --text", () => {
        const options = {...DEFAULT_OPTIONS, text: true};
        for (const name of ["data.dat", "noextension", "notes.txt"]) {
            const result = importHostFile(name, bytesOf("a\nb\r\n"), options);
            expect(textOf(result.contents)).to.equal("a\rb\r");
            expect(result.extension).to.equal(undefined);
            expect(result.messages).to.eql(["Converted line endings of " + name + "."]);
        }
        // BASIC text stays text, line endings aside, rather than being tokenized.
        const result = importHostFile("hello.bas", bytesOf("10 PRINT\n"), options);
        expect(textOf(result.contents)).to.equal("10 PRINT\r");
    });

    it("refuses --text together with --binary", () => {
        expect(() => importHostFile("a.dat", bytesOf("x"), {...DEFAULT_OPTIONS, binary: true, text: true}))
            .to.throw(DiskError, "not both");
    });

    it("refuses --ascii together with --binary", () => {
        expect(() => importHostFile("a.txt", bytesOf("x"), {ascii: true, binary: true, text: false, basic: BasicDialect.MODEL_III})).to.throw(DiskError, "not both");
    });
});
