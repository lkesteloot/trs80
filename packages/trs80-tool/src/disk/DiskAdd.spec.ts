import fs from "fs";
import os from "os";
import path from "path";
import {
    CassetteSpeed, decodeTrs80File, encodeSystemProgram, formatTrsdosDataDisk, makeTrsdos23TestDisk, parseBasicText,
    SystemProgramBuilder, type TestDiskOptions, type TestFile, Trsdos, TrsdosFormatDos,
} from "trs80-base";
import {binaryAsCasFile} from "trs80-cassette";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {ToolError} from "../utils.js";
import {disk} from "./disk.js";
import {openDiskSession, sessionInputFiles} from "./DiskFiles.js";

const HELLO: TestFile = {name: "HELLO/BAS", extents: [{lump: 3, granuleOffset: 0, granuleCount: 2}], size: 1000};
const WORLD: TestFile = {name: "WORLD/BAS", extents: [{lump: 5, granuleOffset: 0, granuleCount: 1}], size: 300};

describe("disk add", () => {
    let dir = "";
    let imagePathname = "";

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-add-"));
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
     * Make a host file in the temporary directory with a repeating pattern of this many bytes, and
     * return its pathname.
     */
    function makeHostFile(name: string, size: number, seed = 1): string {
        const pathname = path.join(dir, name);
        const contents = new Uint8Array(size);
        for (let i = 0; i < size; i++) {
            contents[i] = (i*7 + (i >> 8)*13 + seed*31) & 0xFF;
        }
        fs.writeFileSync(pathname, contents);
        return pathname;
    }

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
     * The names of the files on a disk, without system files, in directory order.
     */
    function fileNames(pathname: string): string[] {
        return sessionInputFiles(openDiskSession(pathname), false).map(f => f.filename);
    }

    /**
     * The contents of the named file on a disk.
     */
    function fileBytes(pathname: string, name: string): Uint8Array {
        const inFile = sessionInputFiles(openDiskSession(pathname), true).find(f => f.filename === name);
        if (inFile === undefined) {
            throw new Error("No file " + name);
        }
        return inFile.binary;
    }

    /**
     * The free granules of a disk.
     */
    function freeGranules(pathname: string): number {
        const granuleMap = openDiskSession(pathname).getGranuleMap();
        if (granuleMap === undefined || typeof granuleMap === "string") {
            throw new Error("No granule map");
        }
        return granuleMap.getFreeGranuleCount();
    }

    it("adds a host file that reads back byte for byte", async () => {
        makeImage([HELLO, WORLD]);
        const hostPathname = makeHostFile("PROG.BAS", 1234);
        const freeBefore = freeGranules(imagePathname);
        const worldBytes = fileBytes(imagePathname, "WORLD.BAS");

        const lines = await runDisk("add", hostPathname, "--raw");
        expect(lines).to.eql(["Added PROG/BAS (1,234 bytes).", "Saved " + imagePathname + "."]);

        expect(fileNames(imagePathname)).to.have.members(["HELLO.BAS", "WORLD.BAS", "PROG.BAS"]);
        expect(fileBytes(imagePathname, "PROG.BAS")).to.eql(new Uint8Array(fs.readFileSync(hostPathname)));
        expect(fileBytes(imagePathname, "WORLD.BAS")).to.eql(worldBytes);
        expect(freeGranules(imagePathname)).to.equal(freeBefore - 1);
    });

    it("adds files of several sizes, and they extract back exactly", async () => {
        makeImage([HELLO]);
        const sizes = [0, 100, 5000, 20000];
        const hostPathnames = sizes.map((size, i) => makeHostFile("F" + size + ".dat", size, i));

        const lines = await runDisk("add", ...hostPathnames);
        expect(lines.slice(0, 1)).to.eql(["Added F0/DAT (0 bytes)."]);
        expect(lines[1]).to.equal("Added F100/DAT (100 bytes).");

        sizes.forEach((size, i) => {
            expect(fileBytes(imagePathname, "F" + size + ".DAT")).to.eql(new Uint8Array(fs.readFileSync(hostPathnames[i])));
        });
        // The check finds nothing wrong.
        const checkLines = await runDisk("check");
        expect(checkLines).to.eql(["No problems found.", "Safe to write."]);
    });

    it("works under its other names, and with wildcards", async () => {
        makeImage([HELLO]);
        makeHostFile("a.txt", 10);
        makeHostFile("b.dat", 20);
        makeHostFile("c.dat", 30);

        await runDisk("put", path.join(dir, "a.txt"));
        // Matching ignores case, as on Windows (see expandHostPattern()).
        await runDisk("add", path.join(dir, "*.DAT"));

        expect(fileNames(imagePathname)).to.have.members(["HELLO.BAS", "A.TXT", "B.DAT", "C.DAT"]);
        expect(fileBytes(imagePathname, "C.DAT").length).to.equal(30);
    });

    it("names the file with --as", async () => {
        makeImage([HELLO]);
        const hostPathname = makeHostFile("whatever.bin", 77);

        const lines = await runDisk("add", hostPathname, "--as", "game.cmd");
        expect(lines).to.eql(["Added GAME/CMD (77 bytes).", "Saved " + imagePathname + "."]);
        expect(fileBytes(imagePathname, "GAME.CMD").length).to.equal(77);
    });

    it("refuses --as with an invalid name or with two files, and changes nothing", async () => {
        makeImage([HELLO]);
        const before = fs.readFileSync(imagePathname);
        const a = makeHostFile("a.txt", 5);
        const b = makeHostFile("b.txt", 5);

        await expect(runDisk("add", a, b, "--as", "X")).rejects.toThrow("--as names one file, but 2 host files were given");
        await expect(runDisk("add", a, "--as", "1BAD")).rejects.toThrow("isn't a TRSDOS file name");
        expect(fs.readFileSync(imagePathname)).to.eql(before);
    });

    it("changes a host name that isn't a TRSDOS name, and says so", async () => {
        makeImage([HELLO]);
        const hostPathname = makeHostFile("hello-world.bas", 50);

        const lines = await runDisk("add", hostPathname, "--raw");
        expect(lines).to.eql([
            "hello-world.bas will be HELLOWOR/BAS.", "Added HELLOWOR/BAS (50 bytes).", "Saved " + imagePathname + "."]);
        expect(fileNames(imagePathname)).to.include("HELLOWOR.BAS");
    });

    it("refuses a host name it can't convert", async () => {
        makeImage([HELLO]);
        const before = fs.readFileSync(imagePathname);
        const hostPathname = makeHostFile("123.txt", 5);

        await expect(runDisk("add", hostPathname)).rejects.toThrow("Give one with --as");
        expect(fs.readFileSync(imagePathname)).to.eql(before);
    });

    it("refuses a name that's on the disk, and changes nothing", async () => {
        makeImage([HELLO, WORLD]);
        const before = fs.readFileSync(imagePathname);
        const other = makeHostFile("other.txt", 10);
        const sub = path.join(dir, "sub");
        fs.mkdirSync(sub);
        const hostPathname = path.join(sub, "hello.bas");
        fs.writeFileSync(hostPathname, "10 PRINT");

        await expect(runDisk("add", other, hostPathname)).rejects.toThrow(
            "HELLO/BAS is already on the disk (use --overwrite to replace it)");
        expect(fs.readFileSync(imagePathname)).to.eql(before);
    });

    /**
     * The directory entry of the named file (such as "HELLO/BAS") on the saved image.
     */
    function getEntry(name: string) {
        const trsdos = openDiskSession(imagePathname).fileSystem;
        if (!(trsdos instanceof Trsdos)) {
            throw new Error("Not TRSDOS");
        }
        const dirEntry = trsdos.findFile(name);
        if (dirEntry === undefined) {
            throw new Error("No file " + name);
        }
        return dirEntry;
    }

    it("replaces a file that's on the disk with --overwrite, and keeps its attributes", async () => {
        makeImage([{...HELLO, invisible: true}, WORLD]);
        const worldBytes = fileBytes(imagePathname, "WORLD.BAS");
        const hostPathname = makeHostFile("hello.bas", 3000);

        const lines = await runDisk("add", hostPathname, "--raw", "--overwrite");
        expect(lines).to.eql(["Replaced HELLO/BAS (3,000 bytes).", "Saved " + imagePathname + "."]);
        expect(fileNames(imagePathname)).to.have.members(["HELLO.BAS", "WORLD.BAS"]);
        expect(fileBytes(imagePathname, "HELLO.BAS")).to.eql(new Uint8Array(fs.readFileSync(hostPathname)));
        expect(fileBytes(imagePathname, "WORLD.BAS")).to.eql(worldBytes);
        expect(getEntry("HELLO/BAS").isHidden()).to.eql(true);
    });

    it("adds new files and replaces existing ones in one --overwrite command", async () => {
        makeImage([HELLO, WORLD]);
        const fresh = makeHostFile("fresh.txt", 20, 2);
        const hostPathname = makeHostFile("world.bas", 40, 3);

        const lines = await runDisk("add", fresh, hostPathname, "--raw", "--overwrite");
        expect(lines).to.eql(["Added FRESH/TXT (20 bytes).", "Replaced WORLD/BAS (40 bytes).", "Saved " + imagePathname + "."]);
        expect(fileNames(imagePathname)).to.have.members(["HELLO.BAS", "WORLD.BAS", "FRESH.TXT"]);
        expect(fileBytes(imagePathname, "WORLD.BAS")).to.eql(new Uint8Array(fs.readFileSync(hostPathname)));
    });

    it("changes the flags that --overwrite is given, and keeps the others", async () => {
        makeImage([{...HELLO, invisible: true}, WORLD]);
        const hostPathname = makeHostFile("hello.bas", 10);

        await runDisk("add", hostPathname, "--raw", "--overwrite", "--system");
        expect(getEntry("HELLO/BAS").isSystemFile()).to.eql(true);
        expect(getEntry("HELLO/BAS").isHidden()).to.eql(true);
    });

    it("replaces a system file by name, keeping it a system file", async () => {
        const kernel: TestFile = {
            name: "KERNEL/SYS", extents: [{lump: 8, granuleOffset: 0, granuleCount: 2}], size: 500, system: true,
        };
        makeImage([HELLO, kernel]);
        const hostPathname = makeHostFile("kernel.sys", 100);

        const lines = await runDisk("add", hostPathname, "--raw", "--overwrite");
        expect(lines[0]).to.equal("Replaced KERNEL/SYS (100 bytes).");
        expect(getEntry("KERNEL/SYS").isSystemFile()).to.eql(true);
    });

    it("refuses to replace BOOT/SYS even with --system", async () => {
        makeImage([HELLO]);
        const before = fs.readFileSync(imagePathname);
        const hostPathname = makeHostFile("boot.sys", 100);

        await expect(runDisk("add", hostPathname, "--as", "BOOT/SYS", "--raw", "--overwrite", "--system"))
            .rejects.toThrow("BOOT/SYS can't be replaced");
        expect(fs.readFileSync(imagePathname)).to.eql(before);
    });

    it("warns when the new copy had to go over the old copy's space", async () => {
        makeImage([HELLO, WORLD]);
        const granules = freeGranules(imagePathname) + 2;
        const hostPathname = makeHostFile("hello.bas", granules*1280);

        const lines = await runDisk("add", hostPathname, "--raw", "--overwrite");
        expect(lines.length).to.equal(3);
        expect(lines[0]).to.equal("Replaced HELLO/BAS (" + (granules*1280).toLocaleString() + " bytes).");
        expect(lines[1]).to.include("HELLO/BAS didn't fit beside its old copy");
        expect(fileBytes(imagePathname, "HELLO.BAS")).to.eql(new Uint8Array(fs.readFileSync(hostPathname)));
    });

    it("changes nothing when a replacement doesn't fit, even if an earlier file did", async () => {
        makeImage([HELLO, WORLD]);
        const before = fs.readFileSync(imagePathname);
        const small = makeHostFile("small.txt", 10);
        const huge = makeHostFile("hello.bas", (freeGranules(imagePathname) + 3)*1280);

        await expect(runDisk("add", small, huge, "--raw", "--overwrite")).rejects.toThrow(
            /Can't replace HELLO\/BAS: not enough room/);
        expect(fs.readFileSync(imagePathname)).to.eql(before);
    });

    it("refuses two host files that would have the same name", async () => {
        makeImage([HELLO]);
        const before = fs.readFileSync(imagePathname);
        const a = makeHostFile("my-file.txt", 5);
        const b = makeHostFile("myfile.txt", 5);

        await expect(runDisk("add", a, b)).rejects.toThrow(/would both be MYFILE\/TXT/);
        expect(fs.readFileSync(imagePathname)).to.eql(before);
    });

    it("replaces a file with rm and add in one chain", async () => {
        makeImage([HELLO, WORLD]);
        const hostPathname = makeHostFile("hello.bas", 3000);

        const lines = await runDisk("rm", "HELLO/BAS", ":", "add", hostPathname, "--raw");
        expect(lines).to.eql(["Removed HELLO/BAS.", "Added HELLO/BAS (3,000 bytes).", "Saved " + imagePathname + "."]);
        expect(fileNames(imagePathname)).to.have.members(["HELLO.BAS", "WORLD.BAS"]);
        expect(fileBytes(imagePathname, "HELLO.BAS")).to.eql(new Uint8Array(fs.readFileSync(hostPathname)));
    });

    it("sets the system and invisible flags", async () => {
        makeImage([HELLO]);
        const hostPathname = makeHostFile("kernel.sys", 40);

        await runDisk("add", hostPathname, "--system", "--invisible");

        const session = openDiskSession(imagePathname);
        const names = sessionInputFiles(session, false).map(f => f.filename);
        expect(names).to.not.include("KERNEL.SYS");
        expect(sessionInputFiles(session, true).map(f => f.filename)).to.include("KERNEL.SYS");
    });

    it("warns that a TRSDOS 2.x disk doesn't store dates", async () => {
        makeImage([HELLO]);
        const hostPathname = makeHostFile("dated.txt", 10);

        const lines = await runDisk("add", hostPathname, "--date", "1983-05-01");
        expect(lines.length).to.equal(3);
        expect(lines[0]).to.equal("Added DATED/TXT (10 bytes).");
        expect(lines[1]).to.include("TRSDOS 2.x disks don't store file dates");
        expect(lines[2]).to.equal("Saved " + imagePathname + ".");
        expect(fileNames(imagePathname)).to.include("DATED.TXT");
    });

    it("refuses a malformed date", async () => {
        makeImage([HELLO]);
        const before = fs.readFileSync(imagePathname);
        const hostPathname = makeHostFile("a.txt", 10);

        for (const bad of ["1983-02-30", "83-1-1", "1983/05/01", "May 1", "1983-13-01"]) {
            await expect(runDisk("add", hostPathname, "--date", bad)).rejects.toThrow(
                "Invalid --date \"" + bad + "\": use YYYY-MM-DD");
        }
        expect(fs.readFileSync(imagePathname)).to.eql(before);
    });

    it("refuses a missing host file and a directory", async () => {
        makeImage([HELLO]);
        const before = fs.readFileSync(imagePathname);

        await expect(runDisk("add", path.join(dir, "nosuch.txt"))).rejects.toThrow(/Can't read .*nosuch.txt/);
        await expect(runDisk("add", dir)).rejects.toThrow(/isn't a regular file/);
        await expect(runDisk("add", path.join(dir, "*.nosuch"))).rejects.toThrow(ToolError);
        expect(fs.readFileSync(imagePathname)).to.eql(before);
    });

    it("leaves the image unchanged when the disk is full, even if earlier files fit", async () => {
        makeImage([HELLO]);
        const before = fs.readFileSync(imagePathname);
        const small = makeHostFile("small.txt", 10);
        const huge = makeHostFile("huge.dat", (freeGranules(imagePathname) + 1)*1280);

        await expect(runDisk("add", small, huge)).rejects.toThrow(/Can't add HUGE\/DAT: not enough room/);
        expect(fs.readFileSync(imagePathname)).to.eql(before);
        expect(fileNames(imagePathname)).to.eql(["HELLO.BAS"]);
    });

    it("never adds the disk image itself, from a wildcard or named outright as the shell would", async () => {
        makeImage([HELLO]);
        const a = makeHostFile("a.txt", 10);

        const lines = await runDisk("add", path.join(dir, "*"));
        expect(lines.some(line => line.includes("TEST/JV1"))).to.equal(false);
        expect(fileNames(imagePathname)).to.have.members(["HELLO.BAS", "A.TXT"]);

        // Linux and macOS shells expand "*" themselves, so the image arrives as a name, perhaps spelled another way.
        makeImage([HELLO]);
        await runDisk("add", a, dir + path.sep + "." + path.sep + "test.jv1");
        expect(fileNames(imagePathname)).to.have.members(["HELLO.BAS", "A.TXT"]);
    });

    it("never adds the --output file", async () => {
        makeImage([HELLO]);
        const outputPathname = path.join(dir, "out.jv1");
        fs.copyFileSync(imagePathname, outputPathname);
        makeHostFile("a.txt", 10);

        await runDisk("--output", outputPathname, "add", path.join(dir, "*"));
        expect(fileNames(outputPathname)).to.have.members(["HELLO.BAS", "A.TXT"]);
    });

    it("refuses an add whose only file is the disk image", async () => {
        makeImage([HELLO]);
        const before = fs.readFileSync(imagePathname);

        await expect(runDisk("add", imagePathname)).rejects.toThrow(/Nothing to add/);
        expect(fs.readFileSync(imagePathname)).to.eql(before);
    });

    it("saves nothing when a later command in the chain fails", async () => {
        makeImage([HELLO]);
        const before = fs.readFileSync(imagePathname);
        const hostPathname = makeHostFile("a.txt", 10);

        await expect(runDisk("add", hostPathname, ":", "rm", "NOSUCH")).rejects.toThrow(ToolError);
        expect(fs.readFileSync(imagePathname)).to.eql(before);
    });

    it("sees the new file in later commands of the chain", async () => {
        makeImage([HELLO]);
        const hostPathname = makeHostFile("a.txt", 10);

        const lines = await runDisk("add", hostPathname, ":", "dir");
        expect(lines.slice(1).join("\n")).to.include("A.TXT");
    });
    /**
     * A small system program that loads a few bytes at 0x5000 and starts there.
     */
    function makeSystemProgramBytes(): Uint8Array {
        const builder = new SystemProgramBuilder();
        builder.addBytes(0x5000, [0x3E, 0x2A, 0xC9]);
        return encodeSystemProgram("GAME", builder.getChunks(), 0x5000);
    }

    it("tokenizes a BASIC text file, and the disk holds a BASIC program", async () => {
        makeImage([HELLO]);
        const hostPathname = path.join(dir, "greet.bas");
        fs.writeFileSync(hostPathname, "10 PRINT \"HI\"\r\n20 GOTO 10\r\n");

        const lines = await runDisk("add", hostPathname);
        expect(lines).to.eql(["Tokenized greet.bas.", "Added GREET/BAS (" +
            (parseBasicText("10 PRINT \"HI\"\n20 GOTO 10") as Uint8Array).length + " bytes).", "Saved " + imagePathname + "."]);

        const stored = fileBytes(imagePathname, "GREET.BAS");
        const program = decodeTrs80File(stored);
        expect(program.className).to.equal("BasicProgram");
        if (program.className === "BasicProgram") {
            expect(program.error).to.equal(undefined);
            expect(program.asAscii()).to.equal("10 PRINT \"HI\"\n20 GOTO 10\n");
        }
    });

    it("keeps a BASIC text file as text with --ascii", async () => {
        makeImage([HELLO]);
        const hostPathname = path.join(dir, "greet.bas");
        fs.writeFileSync(hostPathname, "10 PRINT \"HI\"\n20 GOTO 10\n");

        await runDisk("add", hostPathname, "--ascii");
        expect(new TextDecoder().decode(fileBytes(imagePathname, "GREET.BAS"))).to.equal("10 PRINT \"HI\"\r20 GOTO 10\r");
    });

    it("refuses a BASIC file with a syntax error, and changes nothing", async () => {
        makeImage([HELLO]);
        const before = fs.readFileSync(imagePathname);
        const hostPathname = path.join(dir, "bad.bas");
        fs.writeFileSync(hostPathname, "10 PRINT 1\nHELLO\n");

        await expect(runDisk("add", hostPathname)).rejects.toThrow(/bad\.bas at line 2.*--ascii.*--raw/);
        expect(fs.readFileSync(imagePathname)).to.eql(before);
    });

    it("converts a .3bn file to a CMD program named with the CMD extension", async () => {
        makeImage([HELLO]);
        const hostPathname = path.join(dir, "game.3bn");
        fs.writeFileSync(hostPathname, makeSystemProgramBytes());

        const lines = await runDisk("add", hostPathname);
        expect(lines[0]).to.equal("Converted game.3bn to a CMD program.");
        expect(lines[1]).to.match(/^Added GAME\/CMD \(/);
        const stored = decodeTrs80File(fileBytes(imagePathname, "GAME.CMD"), {filename: "GAME.CMD"});
        expect(stored.className).to.equal("CmdProgram");
    });

    it("warns about a system program with a bad checksum, and adds it anyway", async () => {
        makeImage([HELLO]);
        const hostPathname = path.join(dir, "game.3bn");
        const bytes = makeSystemProgramBytes();
        // The last block's checksum is before the three bytes of the entry point record.
        bytes[bytes.length - 4] ^= 0xFF;
        fs.writeFileSync(hostPathname, bytes);

        const lines = await runDisk("add", hostPathname);
        expect(lines).to.include("game.3bn: bad checksum in 1 of 1 block.");
        expect(fileNames(imagePathname)).to.include("GAME.CMD");
    });

    it("converts a .cas file with a system program, and --as overrides the extension", async () => {
        makeImage([HELLO]);
        const hostPathname = path.join(dir, "game.cas");
        fs.writeFileSync(hostPathname, binaryAsCasFile(makeSystemProgramBytes(), CassetteSpeed.LOW));

        await runDisk("add", hostPathname, "--as", "play/cmd");
        expect(fileNames(imagePathname)).to.include("PLAY.CMD");
    });

    it("converts the line endings of a text file, and copies everything with --raw", async () => {
        makeImage([HELLO]);
        const notes = path.join(dir, "notes.txt");
        fs.writeFileSync(notes, "one\r\ntwo\nthree");

        const lines = await runDisk("add", notes);
        expect(lines[0]).to.equal("Converted line endings of notes.txt.");
        expect(new TextDecoder().decode(fileBytes(imagePathname, "NOTES.TXT"))).to.equal("one\rtwo\rthree");

        const other = path.join(dir, "other.txt");
        fs.writeFileSync(other, "a\nb\n");
        await runDisk("add", other, "--raw");
        expect(new TextDecoder().decode(fileBytes(imagePathname, "OTHER.TXT"))).to.equal("a\nb\n");
    });

    it("takes --raw by its old name, --binary", async () => {
        makeImage([HELLO]);
        const notes = path.join(dir, "notes.txt");
        fs.writeFileSync(notes, "a\nb\n");
        await runDisk("add", notes, "--binary");
        expect(new TextDecoder().decode(fileBytes(imagePathname, "NOTES.TXT"))).to.equal("a\nb\n");
        await expect(runDisk("add", notes, "--ascii", "--binary")).rejects.toThrow("--raw, not both");
    });

    it("refuses --ascii together with --raw", async () => {
        makeImage([HELLO]);
        const hostPathname = makeHostFile("a.dat", 5);

        await expect(runDisk("add", hostPathname, "--ascii", "--raw")).rejects.toThrow("not both");
    });

    describe("with --keep-going", () => {
        /**
         * Make a disk and these host files: small, huge (more than the disk has room for), and after.
         */
        function makeSmallHugeAfter(): string[] {
            makeImage([HELLO]);
            return [
                makeHostFile("small.dat", 10, 1),
                makeHostFile("huge.dat", (freeGranules(imagePathname) + 1)*1280, 2),
                makeHostFile("after.dat", 20, 3),
            ];
        }

        it("adds nothing without it, and suggests it", async () => {
            const hosts = makeSmallHugeAfter();
            const before = fs.readFileSync(imagePathname);

            await expect(runDisk("add", ...hosts)).rejects.toThrow(
                /not enough room.*; use --keep-going to add the others$/);
            expect(fs.readFileSync(imagePathname)).to.eql(before);
        });

        it("doesn't suggest it for a single file", async () => {
            const hosts = makeSmallHugeAfter();

            await expect(runDisk("add", hosts[1])).rejects.toThrow(/^Can't add HUGE\/DAT: not enough room[^;]*$/);
        });

        it("adds the files that fit, in order, and warns about the others", async () => {
            const hosts = makeSmallHugeAfter();

            const lines = await runDisk("add", ...hosts, "--keep-going");
            expect(lines.slice(0, 2)).to.eql(["Added SMALL/DAT (10 bytes).", "Added AFTER/DAT (20 bytes)."]);
            expect(lines[2]).to.match(/^Can't add HUGE\/DAT: not enough room: .*; skipped it\.$/);
            expect(lines[lines.length - 1]).to.equal("Saved " + imagePathname + ".");
            expect(fileNames(imagePathname)).to.have.members(["HELLO.BAS", "SMALL.DAT", "AFTER.DAT"]);
            expect(fileBytes(imagePathname, "AFTER.DAT")).to.eql(new Uint8Array(fs.readFileSync(hosts[2])));
            const checkLines = await runDisk("check");
            expect(checkLines[checkLines.length - 1]).to.equal("Safe to write.");
        });

        it("skips a name that's already on the disk, and adds the others", async () => {
            makeImage([HELLO, WORLD]);
            const hello = makeHostFile("hello.bas", 10);
            const other = makeHostFile("other.dat", 10);
            const helloBytes = fileBytes(imagePathname, "HELLO.BAS");

            const lines = await runDisk("add", hello, other, "--raw", "--keep-going");
            expect(lines).to.include("HELLO/BAS is already on the disk (use --overwrite to replace it); skipped it.");
            expect(lines).to.include("Added OTHER/DAT (10 bytes).");
            expect(fileBytes(imagePathname, "HELLO.BAS")).to.eql(helloBytes);
        });

        it("skips a replacement that's too big with --overwrite, leaving the old copy", async () => {
            makeImage([HELLO, WORLD]);
            const helloBytes = fileBytes(imagePathname, "HELLO.BAS");
            const huge = makeHostFile("hello.bas", (freeGranules(imagePathname) + 3)*1280);
            const small = makeHostFile("small.txt", 10);

            const lines = await runDisk("add", huge, small, "--raw", "--overwrite", "--keep-going");
            expect(lines.some(line => line.startsWith("Can't replace HELLO/BAS: not enough room") &&
                line.endsWith("; skipped it."))).to.equal(true);
            expect(lines).to.include("Added SMALL/TXT (10 bytes).");
            expect(fileBytes(imagePathname, "HELLO.BAS")).to.eql(helloBytes);
        });

        it("skips a missing host file, and without it the error and the exit code are unchanged", async () => {
            makeImage([HELLO]);
            const missing = path.join(dir, "nosuch.txt");
            const small = makeHostFile("small.dat", 10);
            const before = fs.readFileSync(imagePathname);

            await expect(runDisk("add", missing, small)).rejects.toThrow(
                /^Can't read .*nosuch\.txt": no such file; use --keep-going to add the others$/);
            expect(fs.readFileSync(imagePathname)).to.eql(before);

            const lines = await runDisk("add", missing, small, "--keep-going");
            expect(lines[0]).to.equal("Added SMALL/DAT (10 bytes).");
            expect(lines[1]).to.match(/^Can't read .*nosuch\.txt": no such file; skipped it\.$/);
            expect(fileNames(imagePathname)).to.have.members(["HELLO.BAS", "SMALL.DAT"]);
        });

        it("skips a directory", async () => {
            makeImage([HELLO]);
            const small = makeHostFile("small.dat", 10);
            fs.mkdirSync(path.join(dir, "sub"));

            const lines = await runDisk("add", path.join(dir, "sub"), small, "--keep-going");
            expect(lines.some(line => line.endsWith("isn't a regular file; skipped it."))).to.equal(true);
            expect(fileNames(imagePathname)).to.have.members(["HELLO.BAS", "SMALL.DAT"]);
        });

        it("adds the first of two host files with the same TRSDOS name, and skips the second", async () => {
            makeImage([HELLO]);
            const a = makeHostFile("my-file.txt", 5, 1);
            const b = makeHostFile("myfile.txt", 6, 2);

            const lines = await runDisk("add", a, b, "--keep-going");
            expect(lines).to.include("Added MYFILE/TXT (5 bytes).");
            expect(lines.some(line => line.includes("would both be MYFILE/TXT") && line.endsWith("; skipped it.")))
                .to.equal(true);
            expect(fileBytes(imagePathname, "MYFILE.TXT")).to.eql(new Uint8Array(fs.readFileSync(a)));
        });

        it("skips a BASIC file that won't tokenize", async () => {
            makeImage([HELLO]);
            const bad = makeHostFile("bad.bas", 0);
            fs.writeFileSync(bad, "10 PRINT 1\nHELLO\n");
            const small = makeHostFile("small.dat", 10);

            const lines = await runDisk("add", bad, small, "--keep-going");
            expect(lines).to.include("Added SMALL/DAT (10 bytes).");
            expect(lines.some(line => /bad\.bas at line 2.*; skipped it\.$/.test(line))).to.equal(true);
            expect(fileNames(imagePathname)).to.have.members(["HELLO.BAS", "SMALL.DAT"]);
        });

        it("changes and saves nothing when every file is skipped", async () => {
            makeImage([HELLO]);
            const before = fs.readFileSync(imagePathname);
            const huge = makeHostFile("huge.dat", (freeGranules(imagePathname) + 1)*1280);
            const missing = path.join(dir, "nosuch.txt");

            const lines = await runDisk("add", huge, missing, "--keep-going");
            expect(lines.filter(line => line.endsWith("; skipped it."))).to.have.length(2);
            expect(lines.some(line => line.startsWith("Saved"))).to.equal(false);
            expect(fs.readFileSync(imagePathname)).to.eql(before);
        });

        it("is taken back whole by one undo", async () => {
            const hosts = makeSmallHugeAfter();
            const before = fs.readFileSync(imagePathname);

            const lines = await runDisk("add", ...hosts, "--keep-going", ":", "undo");
            expect(lines.some(line => line.startsWith("Undid \"add "))).to.equal(true);
            expect(fs.readFileSync(imagePathname)).to.eql(before);
        });
    });
});

describe("disk add on a TRSDOS 1.3 disk", () => {
    let dir = "";
    let imagePathname = "";

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-add13-"));
        imagePathname = path.join(dir, "model3.dmk");
        const blank = formatTrsdosDataDisk({dos: TrsdosFormatDos.TRSDOS_1_3, cylinders: 40, sides: 1});
        if (typeof blank === "string") {
            throw new Error(blank);
        }
        fs.writeFileSync(imagePathname, blank.binary);
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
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

    it("adds files of several sizes, lists them, and extracts them back exactly", async () => {
        const sizes = [0, 255, 256, 257, 5000];
        const contents = sizes.map((size, i) => {
            const bytes = new Uint8Array(size);
            for (let j = 0; j < size; j++) {
                bytes[j] = (j*7 + (j >> 8)*13 + i*31) & 0xFF;
            }
            return bytes;
        });
        const hostPathnames = sizes.map((size, i) => {
            const pathname = path.join(dir, "F" + size + ".dat");
            fs.writeFileSync(pathname, contents[i]);
            return pathname;
        });

        const lines = await runDisk("add", ...hostPathnames);
        expect(lines[0]).to.equal("Added F0/DAT (0 bytes).");
        expect(lines[lines.length - 1]).to.equal("Saved " + imagePathname + ".");
        // The check has only a note about the boot granule, which no file claims on a data disk.
        const checkLines = await runDisk("check");
        expect(checkLines[checkLines.length - 1]).to.equal("Safe to write.");
        expect(checkLines.some(line => /problem|damage|error/i.test(line))).to.equal(false);

        const listing = await runDisk("dir");
        for (const size of sizes) {
            expect(listing.some(line => line.includes("F" + size + ".DAT"))).to.equal(true);
        }

        const outDir = path.join(dir, "out");
        await runDisk("extract", "*", "--out-dir", outDir);
        sizes.forEach((size, i) => {
            expect(new Uint8Array(fs.readFileSync(path.join(outDir, "F" + size + ".DAT")))).to.eql(contents[i]);
        });

        // Remove one and add another in the same run.
        await runDisk("rm", "F257/DAT", ":", "add", hostPathnames[0], "--as", "EMPTY/DAT");
        expect(sessionInputFiles(openDiskSession(imagePathname), false).map(f => f.filename))
            .to.have.members(["F0.DAT", "F255.DAT", "F256.DAT", "F5000.DAT", "EMPTY.DAT"]);
    });
});
