import fs from "fs";
import os from "os";
import path from "path";
import {CmdProgram, decodeTrs80File, parseBasicText, ZEUS_MNEMONICS} from "trs80-base";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {convert} from "./convert.js";
import {LineEnding} from "./hostText.js";
import {text} from "./text.js";
import {ToolError} from "./utils.js";

/** What process.platform is on Windows and on another computer. */
const WINDOWS = "win32";
const MACOS = "darwin";

/** One line of source saved by Zeus: a tab and "NOP". */
const ZEUS_SOURCE = new Uint8Array([0x05, 0x00, 0x09, 0x80 + ZEUS_MNEMONICS.indexOf("NOP"), 0x0D]);

describe("text files", () => {
    const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
    let dir = "";

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-text-"));
        vi.spyOn(console, "log").mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
        Object.defineProperty(process, "platform", originalPlatform);
        fs.rmSync(dir, { recursive: true, force: true });
    });

    /**
     * Pretend to be on the given platform until the end of the test.
     */
    function setPlatform(platform: string): void {
        Object.defineProperty(process, "platform", { ...originalPlatform, value: platform });
    }

    /**
     * Write a file and return its pathname.
     */
    function makeFile(name: string, contents: string | Uint8Array): string {
        const pathname = path.join(dir, name);
        fs.writeFileSync(pathname, contents);
        return pathname;
    }

    /**
     * Run "convert" on one input file and return the text it wrote.
     */
    function runConvert(inFilename: string, outName: string): string {
        const outFilename = path.join(dir, outName);
        convert([inFilename], outFilename, undefined, undefined, false, false, false);
        return fs.readFileSync(outFilename, "latin1");
    }

    /**
     * Make a tokenized Basic program of two lines and return its pathname.
     */
    function makeBasic(): string {
        const tokenized = parseBasicText("10 PRINT \"HI\"\n20 GOTO 10\n");
        if (typeof tokenized === "string") {
            throw new Error(tokenized);
        }
        return makeFile("prog.bas", tokenized);
    }

    describe("text", () => {
        it("writes the line ending it's asked for, whatever the input's", () => {
            const outFilename = path.join(dir, "out.txt");
            for (const contents of ["one\rtwo\r", "one\r\ntwo\r\n", "one\ntwo\n", "one\rtwo\n"]) {
                const inFilename = makeFile("in.txt", contents);
                text(inFilename, outFilename, LineEnding.CR);
                expect(fs.readFileSync(outFilename, "latin1")).to.equal("one\rtwo\r");
                text(inFilename, outFilename, LineEnding.CRLF);
                expect(fs.readFileSync(outFilename, "latin1")).to.equal("one\r\ntwo\r\n");
                text(inFilename, outFilename, LineEnding.LF);
                expect(fs.readFileSync(outFilename, "latin1")).to.equal("one\ntwo\n");
            }
        });

        it("can write over its input", () => {
            const pathname = makeFile("in.txt", "one\rtwo\r");
            text(pathname, pathname, LineEnding.CRLF);
            expect(fs.readFileSync(pathname, "latin1")).to.equal("one\r\ntwo\r\n");
        });

        it("leaves the rest of a Basic listing alone", () => {
            const pathname = makeFile("in.txt", "10  print  \"HI\"\r");
            text(pathname, pathname, LineEnding.LF);
            expect(fs.readFileSync(pathname, "latin1")).to.equal("10  print  \"HI\"\n");
        });

        it("refuses files that aren't plain text, and points to convert if that helps", () => {
            const outFilename = path.join(dir, "out.txt");
            expect(() => text(makeBasic(), outFilename, LineEnding.LF))
                .to.throw(ToolError, /isn't plain text \(Basic program\); use "trs80-tool convert"/);
            expect(() => text(makeFile("zeus.asm", ZEUS_SOURCE), outFilename, LineEnding.LF))
                .to.throw(ToolError, /isn't plain text \(Zeus source\); use "trs80-tool convert"/);
            expect(() => text(makeFile("in.bin", new Uint8Array([0, 1, 2, 3])), outFilename, LineEnding.LF))
                .to.throw(ToolError, /in\.bin doesn't look like text$/);
            expect(fs.existsSync(outFilename)).to.be.false;
        });

        it("refuses a missing input and a directory as output", () => {
            expect(() => text(path.join(dir, "none.txt"), path.join(dir, "out.txt"), LineEnding.LF))
                .to.throw(ToolError, /Can't open file/);
            expect(() => text(makeFile("in.txt", "one\r"), dir, LineEnding.LF))
                .to.throw(ToolError, /is a directory/);
        });
    });

    describe("convert to text", () => {
        it("writes this computer's line endings to .txt and .asc", () => {
            const basic = makeBasic();
            const zeus = makeFile("zeus.asm", ZEUS_SOURCE);
            for (const extension of ["txt", "asc"]) {
                setPlatform(WINDOWS);
                expect(runConvert(basic, "out." + extension)).to.equal("10 PRINT \"HI\"\r\n20 GOTO 10\r\n");
                expect(runConvert(zeus, "out." + extension)).to.equal("\tNOP\r\n");
                setPlatform(MACOS);
                expect(runConvert(basic, "out." + extension)).to.equal("10 PRINT \"HI\"\n20 GOTO 10\n");
                expect(runConvert(zeus, "out." + extension)).to.equal("\tNOP\n");
            }
        });

        it("points to the text command for a file that's already text", () => {
            const pathname = makeFile("notes.asm", "; Notes\r\tRET\r");
            expect(() => runConvert(pathname, "out.txt")).to.throw(ToolError, /already text.*"trs80-tool text"/);
            expect(() => runConvert(makeFile("in.bin", new Uint8Array([0, 1, 2, 3])), "out.txt"))
                .to.throw(ToolError, "Can't convert a raw binary program to .TXT");
        });

        it("converts text to a CMD program that loads it, but not to a cassette", () => {
            const pathname = makeFile("notes.asm", "; Notes\r\tRET\r");
            const outFilename = path.join(dir, "out.cmd");
            convert([pathname], outFilename, undefined, 0x6000, false, false, false);
            const program = decodeTrs80File(fs.readFileSync(outFilename), {filename: outFilename});
            expect(program).to.be.instanceOf(CmdProgram);
            expect((program as CmdProgram).entryPointAddress).to.equal(0x6000);
            expect(() => runConvert(pathname, "out.wav")).to.throw(ToolError, "Can't convert a text file to .WAV");
        });
    });
});
