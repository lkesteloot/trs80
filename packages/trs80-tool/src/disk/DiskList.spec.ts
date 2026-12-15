import fs from "fs";
import os from "os";
import path from "path";
import {makeTrsdos23TestDisk, type TestDiskOptions, type TestFile} from "trs80-base";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {ToolError} from "../utils.js";
import {disk} from "./disk.js";
import {looksLikeText} from "../hostText.js";
import {textLines} from "./DiskList.js";

const SYSTEM: TestFile = {
    name: "KERNEL/SYS", extents: [{lump: 8, granuleOffset: 0, granuleCount: 1}], size: 40, system: true, data: 0xE5,
};
const DATA: TestFile = {
    name: "DATA/BIN", extents: [{lump: 5, granuleOffset: 0, granuleCount: 1}], size: 20, data: 0xE5,
};

/**
 * The bytes of a string, one per character.
 */
function bytesOf(text: string): Uint8Array {
    return Uint8Array.from(text, ch => ch.charCodeAt(0));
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
});

/**
 * A record of source saved by Zeus: the length, the header (its low three bits the number of object bytes),
 * the object bytes, the text with one-byte keywords, and 0Dh.
 */
function zeusRecord(header: number, object: number[], text: (number | string)[]): number[] {
    const body = [header, ...object, ...text.flatMap(t => typeof t === "string" ? [...bytesOf(t)] : [t]), 0x0D];
    return [body.length + 1, ...body];
}

// The first two lines of Z80E/ASM on the Zeus disk: "Z80E NOP" (a record of 0Ah bytes, right after nothing)
// and "LD BC,WORD" (whose 0Fh length follows the first line's 0Dh).
const ZEUS_SOURCE = Uint8Array.from([
    ...zeusRecord(0x01, [0x00], ["Z80E\t", 0x80]),
    ...zeusRecord(0x33, [0x01, 0x00, 0x00], ["\t", 0xC0, "\t", 0x88, ",WORD"]),
    // A line whose length is 0Ah, after a 0Dh: CR LF to a text converter. ("INC HL", 23h.)
    ...zeusRecord(0x01, [0x23], ["\t", 0xB6, "\t", 0x8A]),
]);

describe("looksLikeText and Zeus source", () => {
    it("doesn't take Zeus source for text, even with no NUL and few odd bytes", () => {
        const comment = "\t;" + "x".repeat(70);
        const source = Uint8Array.from([
            ...zeusRecord(0x40, [], ["LONGLABEL\t", 0xC7, "\t1" + comment]),
            ...zeusRecord(0x40, [], ["OTHERLABEL\t", 0xC7, "\t2" + comment]),
        ]);
        expect(looksLikeText(source)).to.be.false;
        expect(source.includes(0)).to.be.false;
    });
});

describe("textLines", () => {
    it("splits on CR, CRLF, and LF, dropping the padding and the empty line after the last terminator", () => {
        expect(textLines(bytesOf("A\rB\r\nC\nD\r\x1A\x1A"))).to.eql(["A", "B", "C", "D"]);
        expect(textLines(bytesOf("A\r\rB"))).to.eql(["A", "", "B"]);
        expect(textLines(new Uint8Array(0))).to.eql([]);
    });

    it("replaces unprintable bytes", () => {
        expect(textLines(bytesOf("A\x1B[0m\x80\tB"))).to.eql(["A.[0m.\tB"]);
    });
});

describe("disk list", () => {
    let dir = "";
    let imagePathname = "";

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-list-"));
        imagePathname = path.join(dir, "test.jv1");
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    /**
     * Write a test disk to the image file.
     */
    function makeImage(files: TestFile[], options: TestDiskOptions = {}): void {
        fs.writeFileSync(imagePathname, makeTrsdos23TestDisk(files, options).binary);
    }

    /**
     * Make a host file in the temporary directory and return its pathname.
     */
    function makeHostFile(name: string, contents: string | Uint8Array): string {
        const pathname = path.join(dir, name);
        fs.writeFileSync(pathname, contents);
        return pathname;
    }

    /**
     * Run the "disk" command on the image with these words after the image, and return what it printed with
     * console.log, and the bytes that it wrote directly to standard output.
     */
    async function runDiskFull(...words: string[]): Promise<{ lines: string[], written: Uint8Array }> {
        const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
        const chunks: Uint8Array[] = [];
        const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: any) => {
            chunks.push(typeof chunk === "string" ? bytesOf(chunk) : chunk);
            return true;
        });
        try {
            await disk([imagePathname, ...words]);
            return {
                lines: logSpy.mock.calls.map(args => args.join(" ")),
                written: Buffer.concat(chunks),
            };
        } finally {
            writeSpy.mockRestore();
            logSpy.mockRestore();
        }
    }

    /**
     * Run the "disk" command and return what it printed with console.log.
     */
    async function runDisk(...words: string[]): Promise<string[]> {
        return (await runDiskFull(...words)).lines;
    }

    /**
     * Make an image holding a Basic program (HELLO/BAS), a text file (NOTES/TXT), and a binary (DATA/BIN),
     * adding the first two from the host.
     */
    async function makeMixedImage(): Promise<void> {
        makeImage([DATA, SYSTEM]);
        const hello = makeHostFile("hello.bas", "10 PRINT \"HELLO\"\n20 GOTO 10\n");
        const notes = makeHostFile("notes.txt", "First line\nSecond line\n");
        await runDisk("add", hello, notes);
    }

    it("lists a Basic program as source", async () => {
        await makeMixedImage();
        expect(await runDisk("list", "HELLO/BAS")).to.eql(["10 PRINT \"HELLO\"", "20 GOTO 10"]);
    });

    it("lists a text file as lines", async () => {
        await makeMixedImage();
        expect(await runDisk("list", "NOTES/TXT")).to.eql(["First line", "Second line"]);
    });

    it("lists Zeus source as text, after adding it as it is", async () => {
        makeImage([DATA, SYSTEM]);
        const zeus = makeHostFile("zeus.asm", ZEUS_SOURCE);
        const added = await runDisk("add", zeus);
        expect(added.some(line => line.includes("Converted"))).to.be.false;
        expect(await runDisk("list", "ZEUS/ASM")).to.eql(["Z80E\tNOP", "\tLD\tBC,WORD", "\tINC\tHL"]);
        expect([...(await runDiskFull("list", "--raw", "ZEUS/ASM")).written]).to.eql([...ZEUS_SOURCE]);
    });

    it("dumps a binary file in hex", async () => {
        await makeMixedImage();
        const lines = await runDisk("list", "DATA/BIN");
        expect(lines.length).to.be.greaterThan(0);
        expect(lines[0]).to.contain("0000");
        expect(lines.join("\n")).to.contain("E5 E5 E5");
    });

    it("annotates a program padded past its end", async () => {
        makeImage([]);
        // A load block of one byte (RET) at 0x7000 and the transfer address, then zeros to a whole sector.
        const program = new Uint8Array(256);
        program.set([0x01, 0x03, 0x00, 0x70, 0xC9, 0x02, 0x02, 0x00, 0x70]);
        await runDisk("add", makeHostFile("prog.cmd", program), "--binary");
        const text = (await runDisk("list", "PROG/CMD")).join("\n");
        expect(text).to.contain("Load address (0x7000)");
        expect(text).to.contain("Jump address (0x7000)");
    });

    it("dumps in hex with --hex whatever the file is", async () => {
        await makeMixedImage();
        const lines = await runDisk("list", "NOTES/TXT", "--hex");
        expect(lines[0]).to.contain("0000");
        expect(lines.join("\n")).to.contain("46 69 72 73 74");
        expect(lines.join("\n")).to.not.contain("Second line\n");
    });

    it("writes the unchanged bytes of the file with --raw", async () => {
        await makeMixedImage();
        const notes = await runDiskFull("list", "NOTES/TXT", "--raw");
        expect(notes.lines).to.eql([]);
        expect(notes.written).to.eql(bytesOf("First line\rSecond line\r"));

        // The tokenized Basic, not the listing.
        const hello = await runDiskFull("list", "HELLO/BAS", "--raw");
        expect(hello.written[0]).to.equal(0xFF);
        expect(hello.lines).to.eql([]);

        const data = await runDiskFull("list", "DATA/BIN", "--raw");
        expect(data.written).to.eql(new Uint8Array(20).fill(0xE5));
    });

    it("doesn't take --hex with --raw", async () => {
        await makeMixedImage();
        await expect(runDisk("list", "DATA/BIN", "--hex", "--raw")).rejects.toThrow("Use either --hex or --raw");
    });

    it("works under its other names", async () => {
        await makeMixedImage();
        for (const alias of ["type", "cat"]) {
            expect(await runDisk(alias, "NOTES/TXT")).to.eql(["First line", "Second line"]);
        }
    });

    it("matches names with a dot, lowercase, and wildcards", async () => {
        await makeMixedImage();
        expect(await runDisk("list", "notes.txt")).to.eql(["First line", "Second line"]);
        expect(await runDisk("list", "NOTES*")).to.eql(["First line", "Second line"]);
    });

    it("says so when no file matches", async () => {
        await makeMixedImage();
        await expect(runDisk("list", "NOPE/BAS")).rejects.toThrow("No file on the disk matches \"NOPE/BAS\"");
        await expect(runDisk("list", "NOPE/BAS")).rejects.toBeInstanceOf(ToolError);
    });

    it("shows each file under a header when a pattern matches several", async () => {
        await makeMixedImage();
        await runDisk("add", makeHostFile("more.txt", "Third\n"));
        expect(await runDisk("list", "*.TXT")).to.eql([
            "==> NOTES.TXT <==", "First line", "Second line",
            "",
            "==> MORE.TXT <==", "Third",
        ]);

        // A single match has no header.
        expect(await runDisk("list", "MORE*")).to.eql(["Third"]);
    });

    it("lists a system file by name, but no wildcard matches it", async () => {
        await makeMixedImage();
        const lines = await runDisk("list", "KERNEL/SYS");
        expect(lines[0]).to.contain("0000");
        await expect(runDisk("list", "KERNEL/S*")).rejects.toThrow(
            "No file on the disk matches \"KERNEL/S*\" (wildcards don't match system files, so name the file)");
        await expect(runDisk("list", "NOSUCH/*")).rejects.toThrow("No file on the disk matches \"NOSUCH/*\"");
        await expect(runDisk("list", "KERNEL/SYS", "--system")).rejects.toThrow(/^list: unknown option '--system'/);
    });

    it("doesn't change the disk", async () => {
        await makeMixedImage();
        const before = fs.readFileSync(imagePathname);
        const lines = await runDisk("list", "NOTES/TXT");
        expect(lines).to.eql(["First line", "Second line"]);
        expect(fs.readFileSync(imagePathname)).to.eql(before);
    });

    it("sends the output to the pager when stdout is a terminal", async () => {
        await makeMixedImage();
        const pagedPathname = path.join(dir, "paged.txt");
        const oldPager = process.env.TRS80_TOOL_PAGER;
        const oldIsTTY = process.stdout.isTTY;
        process.env.TRS80_TOOL_PAGER = "cat > " + JSON.stringify(pagedPathname);
        process.stdout.isTTY = true;
        try {
            const lines = await runDisk("list", "NOTES/TXT");
            expect(lines).to.eql([]);
            expect(fs.readFileSync(pagedPathname, "latin1")).to.equal("First line\nSecond line\n");
        } finally {
            process.stdout.isTTY = oldIsTTY;
            if (oldPager === undefined) {
                delete process.env.TRS80_TOOL_PAGER;
            } else {
                process.env.TRS80_TOOL_PAGER = oldPager;
            }
        }
    });

    it("lists system files in dir only with --system or by name", async () => {
        await makeMixedImage();
        const plain = (await runDisk("dir")).join("\n");
        expect(plain).to.contain("HELLO");
        expect(plain).not.to.contain("KERNEL");

        expect((await runDisk("dir", "KERNEL/SYS")).join("\n")).to.contain("KERNEL");
        await expect(runDisk("dir", "KERN*")).rejects.toThrow(
            "No file on the disk matches \"KERN*\" (wildcards don't match system files, so name the file)");
        expect((await runDisk("dir", "KERN*", "--system")).join("\n")).to.contain("KERNEL");
        expect((await runDisk("dir", "--system")).join("\n")).to.contain("BOOT");
    });

    it("extracts a system file by name, but no wildcard reaches it", async () => {
        await makeMixedImage();
        const outDir = path.join(dir, "out");
        await runDisk("extract", "*", "--out-dir", outDir);
        expect(fs.readdirSync(outDir).sort()).to.eql(["DATA.BIN", "HELLO.BAS", "NOTES.TXT"]);

        await runDisk("extract", "KERNEL/SYS", "--out-dir", outDir);
        expect(fs.existsSync(path.join(outDir, "KERNEL.SYS"))).to.be.true;

        await expect(runDisk("extract", "KERN*", "--out-dir", outDir)).rejects.toThrow(/wildcards don't match system files/);
        const asPathname = path.join(dir, "kernel.bin");
        await runDisk("extract", "KERNEL/SYS", "--as", asPathname);
        expect(fs.existsSync(asPathname)).to.be.true;
    });
});
