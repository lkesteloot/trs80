import fs from "fs";
import os from "os";
import path from "path";
import {makeTrsdos23TestDisk} from "trs80-base";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {setColorLevel} from "../colors.js";
import {extractJson} from "../extract.js";
import {LineEnding} from "../hostText.js";
import {disk} from "./disk.js";
import type {DiskRunJson, ExtractResultJson} from "./DiskJson.js";

describe("disk extract --text", () => {
    let dir = "";
    let imagePathname = "";
    let outDir = "";

    beforeEach(async () => {
        setColorLevel("off");
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-extract-"));
        imagePathname = path.join(dir, "test.jv1");
        outDir = path.join(dir, "out");
        fs.writeFileSync(imagePathname, makeTrsdos23TestDisk([], {}).binary);
        fs.writeFileSync(path.join(dir, "notes.txt"), "one\ntwo\n");
        fs.writeFileSync(path.join(dir, "prog.dat"), Uint8Array.from([1, 0, 2, 0, 3, 0xFF, 0, 0x80]));
        await runDisk("add", path.join(dir, "notes.txt"), path.join(dir, "prog.dat"));
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
        process.exitCode = undefined;
    });

    /**
     * Run the "disk" command on the image with these words after the image, and return what it printed.
     */
    async function runDisk(...words: string[]): Promise<string[]> {
        const spy = vi.spyOn(console, "log").mockImplementation(() => {});
        try {
            await disk([imagePathname, ...words]);
            return spy.mock.calls.map(args => args.join(" "));
        } finally {
            spy.mockRestore();
        }
    }

    /**
     * The contents of a file in the output directory, one character per byte.
     */
    function outText(name: string): string {
        return fs.readFileSync(path.join(outDir, name), "latin1");
    }

    it("writes files as they are, and hints at --text, without it", async () => {
        const lines = await runDisk("extract", "NOTES.TXT", "PROG.DAT", "--out-dir", outDir);
        expect(outText("NOTES.TXT")).to.equal("one\rtwo\r");
        expect(Array.from(fs.readFileSync(path.join(outDir, "PROG.DAT")))).to.eql([1, 0, 2, 0, 3, 0xFF, 0, 0x80]);
        expect(lines).to.include(
            "NOTES.TXT looks like text; add --text to give it this computer's line endings.");
        expect(lines.join("\n")).not.to.contain("PROG.DAT looks");
        expect(lines.some(line => line.includes("text with"))).to.equal(false);
    });

    it("converts text to LF or CRLF and leaves other files alone", async () => {
        const lf = await runDisk("extract", "NOTES.TXT", "PROG.DAT", "--text", "--lf", "--out-dir", outDir);
        expect(outText("NOTES.TXT")).to.equal("one\ntwo\n");
        expect(Array.from(fs.readFileSync(path.join(outDir, "PROG.DAT")))).to.eql([1, 0, 2, 0, 3, 0xFF, 0, 0x80]);
        expect(lf.some(line => line.includes("NOTES.TXT") && line.includes("text with LF line endings"))).to.equal(true);
        expect(lf.join("\n")).not.to.contain("looks like text");

        const crlf = await runDisk("extract", "NOTES.TXT", "PROG.DAT", "--text", "--crlf", "--out-dir", outDir);
        expect(outText("NOTES.TXT")).to.equal("one\r\ntwo\r\n");
        expect(Array.from(fs.readFileSync(path.join(outDir, "PROG.DAT")))).to.eql([1, 0, 2, 0, 3, 0xFF, 0, 0x80]);
        expect(crlf.some(line => line.includes("text with CRLF line endings"))).to.equal(true);
    });

    it("rejects --lf without --text", async () => {
        await expect(runDisk("extract", "NOTES.TXT", "--lf", "--out-dir", outDir)).rejects.toThrow(
            "--crlf and --lf only make sense with --text");
    });

    it("says in JSON which files were converted", async () => {
        const lines = await runDisk("--json", "extract", "NOTES.TXT", "PROG.DAT", "--text", "--out-dir", outDir);
        const run = JSON.parse(lines[0]) as DiskRunJson;
        const result = run.commands[0].result as ExtractResultJson;
        expect(result.files.map(f => [f.name, f.textConverted])).to.eql([["NOTES.TXT", true], ["PROG.DAT", false]]);
    });

    it("adds a text object to the files of extract --json --text", () => {
        const spy = vi.spyOn(console, "log").mockImplementation(() => {});
        let output: string;
        try {
            extractJson(imagePathname, ["NOTES.TXT", "PROG.DAT"], false, false, LineEnding.CRLF, false, false);
            output = spy.mock.calls.map(args => args.join(" ")).join("\n");
        } finally {
            spy.mockRestore();
        }
        const files = JSON.parse(output).infiles[0].files;
        expect(files[0].name).to.equal("NOTES.TXT");
        expect(files[0].text.lineEnding).to.equal("CRLF");
        expect(Buffer.from(files[0].text.contents, "base64").toString("latin1")).to.equal("one\r\ntwo\r\n");
        expect(Buffer.from(files[0].contents, "base64").toString("latin1")).to.equal("one\rtwo\r");
        expect(files[1].text).to.equal(undefined);
    });
});

describe("disk extract --raw", () => {
    let dir = "";
    let imagePathname = "";

    // Text, a Ctrl-Z, and then something other than padding, to the end of the 128-byte record.
    const contents = new Uint8Array(128).fill(0x55);
    contents.set(new TextEncoder().encode("Hello.\r\n\x1A"));

    beforeEach(async () => {
        setColorLevel("off");
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-extract-"));
        imagePathname = path.join(dir, "test.dmk");
        const hostPathname = path.join(dir, "NOTE.TXT");
        fs.writeFileSync(hostPathname, contents);
        await runDisk("create", "cpm", ":", "add", "--raw", hostPathname);
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
        process.exitCode = undefined;
    });

    /**
     * Run the disk command with these words on the image, and return what it printed.
     */
    async function runDisk(...words: string[]): Promise<string> {
        const spy = vi.spyOn(console, "log").mockImplementation(() => {});
        try {
            await disk([imagePathname, ...words]);
            return spy.mock.calls.map(call => call.join(" ")).join("\n");
        } finally {
            spy.mockRestore();
        }
    }

    it("keeps what follows a CP/M text file's Ctrl-Z, and only then", async () => {
        const outPathname = path.join(dir, "out", "NOTE.TXT");
        await runDisk("extract", "NOTE.TXT", "--out-dir", path.join(dir, "out"));
        expect(fs.readFileSync(outPathname, "latin1")).to.equal("Hello.\r\n");
        await runDisk("extract", "NOTE.TXT", "--raw", "--out-dir", path.join(dir, "out"));
        expect(Array.from(fs.readFileSync(outPathname))).to.eql(Array.from(contents));
    });

    it("has dir show the size that extract writes", async () => {
        expect(await runDisk("dir")).to.match(/^NOTE\.TXT +8 /);
        expect(await runDisk("dir", "--raw")).to.match(/^NOTE\.TXT +128 /);
    });

    it("has list write the whole record too", async () => {
        const chunks: Uint8Array[] = [];
        const spy = vi.spyOn(process.stdout, "write").mockImplementation(chunk => {
            chunks.push(chunk as Uint8Array);
            return true;
        });
        try {
            await runDisk("list", "NOTE.TXT", "--raw");
        } finally {
            spy.mockRestore();
        }
        expect(chunks.map(chunk => Array.from(chunk))).to.eql([Array.from(contents)]);
    });

    it("can't be used with --text", async () => {
        await expect(runDisk("extract", "NOTE.TXT", "--raw", "--text", "--out-dir", path.join(dir, "out")))
            .rejects.toThrow("Use either --text or --raw, not both");
    });
});
