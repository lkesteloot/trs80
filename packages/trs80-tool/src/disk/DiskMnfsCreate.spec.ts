import fs from "fs";
import os from "os";
import path from "path";
import {checkMnfs, decodeFloppyFileSystem, decodeTrs80File, type FloppyDisk, isFloppy, Mnfs, MnfsVerdict} from "trs80-base";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {setColorLevel} from "../colors.js";
import {ToolError} from "../utils.js";
import {disk} from "./disk.js";
import type {DiskCommandJson, DiskRunJson} from "./DiskJson.js";

describe("create mnfs and format mnfs", () => {
    let dir = "";
    let imagePathname = "";

    beforeEach(() => {
        setColorLevel("off");
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-mnfs-create-"));
        imagePathname = path.join(dir, "new.dmk");
        process.exitCode = undefined;
    });

    afterEach(() => {
        fs.rmSync(dir, {recursive: true, force: true});
        process.exitCode = undefined;
    });

    /**
     * Run the "disk" command on an image (the test image by default) with these words after it, and return what it
     * printed.
     */
    async function runOn(pathname: string, ...words: string[]): Promise<string[]> {
        const spy = vi.spyOn(console, "log").mockImplementation(() => {});
        try {
            await disk([pathname, ...words]);
            return spy.mock.calls.map(args => args.join(" "));
        } finally {
            spy.mockRestore();
        }
    }

    /**
     * Run "disk" on the test image.
     */
    function run(...words: string[]): Promise<string[]> {
        return runOn(imagePathname, ...words);
    }

    /**
     * Run "disk" on the test image and return the error it fails with, failing the test if it doesn't.
     */
    async function runExpectingError(...words: string[]): Promise<ToolError> {
        let error: unknown = undefined;
        try {
            await run(...words);
        } catch (e) {
            error = e;
        }
        expect(error).to.be.instanceOf(ToolError);
        return error as ToolError;
    }

    /**
     * Open an image from the host, check that its volume is clean, and return it.
     */
    function openClean(pathname = imagePathname): Mnfs {
        const floppy = decodeTrs80File(new Uint8Array(fs.readFileSync(pathname)), {filename: pathname});
        expect(isFloppy(floppy)).to.equal(true);
        const mnfs = decodeFloppyFileSystem(floppy as FloppyDisk);
        expect(mnfs).to.be.instanceOf(Mnfs);
        const result = checkMnfs(mnfs as Mnfs);
        expect(result.findings.map(finding => finding.message)).to.eql([]);
        expect(result.verdict).to.equal(MnfsVerdict.CLEAN);
        return mnfs as Mnfs;
    }

    /**
     * Make a host file of some bytes and return its pathname.
     */
    function makeHostFile(name: string, size: number): string {
        const pathname = path.join(dir, name);
        fs.writeFileSync(pathname, Uint8Array.from({length: size}, (_, i) => (i*7 + (i >> 8)*13 + 31) & 0xFF));
        return pathname;
    }

    describe("create mnfs", () => {
        it("makes one side, 256-byte clusters, and the label MNFS, dated now", async () => {
            const before = Date.now();
            const lines = await run("create", "mnfs");
            const after = Date.now();
            expect(lines[0]).to.match(/^Created .*new\.dmk: Floppy disk \(DMK\), MNFS 1\.0 draft 2, 0 files/);
            expect(lines).to.include("Volume \"MNFS\", 256-byte clusters, 1 side.");
            expect(lines[lines.length - 1]).to.equal("Saved " + imagePathname + ".");

            const mnfs = openClean();
            const superblock = mnfs.superblock;
            expect(superblock.label).to.equal("MNFS");
            expect(superblock.blocks).to.equal(720);
            expect(superblock.clusterLog2).to.equal(0);
            expect(superblock.bootBlocks).to.equal(0);
            expect(superblock.volumeId).not.to.equal("0000000000000000");
            // The time is the current one, in UTC, to the 2 seconds that the format stores.
            const created = Date.parse(superblock.created.value!);
            expect(created).to.be.within(before - 2000, after);
            expect(mnfs.entries).to.have.length(0);
        });

        it("makes two sides, 2048-byte clusters, a mixed-case label with a space, and a date", async () => {
            const lines = await run("create", "mnfs", "--sides", "2", "--cluster-size", "2048", "--name", "My Disk",
                "--date", "1984-07-04");
            expect(lines).to.include("Volume \"My Disk\", 2048-byte clusters, 2 sides.");
            const mnfs = openClean();
            expect(mnfs.superblock.blocks).to.equal(1440);
            expect(mnfs.superblock.clusterLog2).to.equal(3);
            expect(mnfs.superblock.label).to.equal("My Disk");
            expect(mnfs.superblock.created.value).to.equal("1984-07-04T00:00:00Z");
        });

        it("makes a different volume ID each time", async () => {
            await run("create", "mnfs");
            const first = openClean().superblock.volumeId;
            fs.rmSync(imagePathname);
            await run("create", "mnfs");
            expect(openClean().superblock.volumeId).not.to.equal(first);
        });

        it("accepts the options that fit, and --density double and --cylinders 40", async () => {
            await run("create", "mnfs", "--density", "double", "--cylinders", "40");
            expect(openClean().superblock.blocks).to.equal(720);
        });

        it("adds files in the same run, into a directory, and the saved disk reopens clean", async () => {
            const host = makeHostFile("some.dat", 5000);
            const lines = await run("create", "mnfs", "--name", "Work", ":", "mkdir", "A", ":", "add", host,
                "--as", "A/F.DAT", ":", "dir", ":", "check");
            expect(lines).to.include("Added A/F.DAT (5,000 bytes).");
            const mnfs = openClean();
            expect(mnfs.entries.map(entry => entry.path)).to.eql(["/A", "/A/F.DAT"]);
            expect(Array.from(mnfs.readFile(mnfs.entries[1]))).to.eql(Array.from(fs.readFileSync(host)));
        });

        it("says what it made in JSON", async () => {
            const lines = await run("--json", "create", "mnfs", "--sides", "2", "--name", "Json");
            const commands = (JSON.parse(lines[0]) as DiskRunJson).commands as DiskCommandJson[];
            expect(commands[0].result).to.include({replaced: false});
            expect((commands[0].result as any).mnfs).to.eql({label: "Json", clusterSize: 256, sides: 2});
        });

        it("refuses what MNFS disks can't have, and makes no file", async () => {
            expect((await runExpectingError("create", "mnfs", "--system")).message)
                .to.match(/^--system doesn't apply to mnfs disks: MyDOS\/80's system disk isn't something this tool can make/);
            expect((await runExpectingError("create", "mnfs", "--model", "3")).message)
                .to.match(/^--model doesn't apply to mnfs disks/);
            expect((await runExpectingError("create", "mnfs", "--minimal")).message)
                .to.match(/^--minimal doesn't apply to mnfs disks/);
            expect((await runExpectingError("create", "mnfs", "--cpm-format", "mm-data")).message)
                .to.match(/^--cpm-format doesn't apply to mnfs disks/);
            expect((await runExpectingError("create", "mnfs", "--cylinders", "80")).message)
                .to.match(/MNFS disks have 40 cylinders.*--cylinders can only be 40/);
            expect((await runExpectingError("create", "mnfs", "--density", "single")).message)
                .to.match(/MNFS disks are double density/);
            expect((await runExpectingError("create", "mnfs", "--sides", "3")).message).to.match(/--sides/);
            expect((await runExpectingError("create", "mnfs", "--cluster-size", "3000")).message)
                .to.match(/--cluster-size must be one of 256, 512, 1024/);
            expect((await runExpectingError("create", "mnfs", "--cluster-size", "32768")).message)
                .to.match(/only \d+ clusters.*at least 8/);
            expect((await runExpectingError("create", "mnfs", "--name", "x".repeat(17))).message)
                .to.match(/Invalid --name .*it is 17 characters, and the longest allowed is 16/);
            expect((await runExpectingError("create", "mnfs", "--name", "café")).message)
                .to.match(/Invalid --name .*isn't printable ASCII/);
            expect((await runExpectingError("create", "mnfs", "--date", "1960-01-01")).message)
                .to.match(/1970 to 2149/);
            expect(fs.existsSync(imagePathname)).to.equal(false);
        });

        it("refuses --cluster-size for other DOSes, and mnfs for hard disks and other images", async () => {
            expect((await runExpectingError("create", "ldos-5.3", "--cluster-size", "512")).message)
                .to.equal("--cluster-size only applies to mnfs disks, not this DOS");
            expect((await runExpectingError("create", "cpm", "--cluster-size", "512")).message)
                .to.equal("--cluster-size only applies to mnfs disks, not cpm disks");
            const hard = path.join(dir, "hard.hdv");
            let error: unknown = undefined;
            try {
                await runOn(hard, "create", "mnfs");
            } catch (e) {
                error = e;
            }
            expect((error as ToolError).message).to.match(/^MNFS hard disks aren't supported/);
            const jv1 = path.join(dir, "x.jv1");
            try {
                error = undefined;
                await runOn(jv1, "create", "mnfs");
            } catch (e) {
                error = e;
            }
            expect((error as ToolError).message).to.match(/create makes DMK images/);
        });

        it("refuses an existing disk without --force, and replaces it with it", async () => {
            await run("create", "mnfs");
            expect((await runExpectingError("create", "mnfs")).message).to.match(/already has a disk; use --force/);
            const lines = await run("create", "mnfs", "--force", "--sides", "2");
            expect(lines).to.include("Replaced the disk in memory; nothing is saved until quit.");
            expect(openClean().superblock.blocks).to.equal(1440);
        });

        it("lists mnfs in the help", async () => {
            for (const command of ["create", "format"]) {
                const lines = await run("help", command);
                expect(lines).to.include("  mnfs        MNFS 1.0 draft 2, MyDOS/80's file system (data disks only)");
                expect(lines.join("\n")).to.contain("--cluster-size <BYTES>");
            }
        });
    });

    describe("format mnfs", () => {
        it("formats a TRSDOS disk with no files, and refuses one with files without --force", async () => {
            const pathname = path.join(dir, "old.dmk");
            await runOn(pathname, "create", "ldos-5.3", ":", "add", makeHostFile("a.bin", 100), makeHostFile("b.bin", 100));
            const before = fs.readFileSync(pathname);
            let error: unknown = undefined;
            try {
                await runOn(pathname, "format", "mnfs");
            } catch (e) {
                error = e;
            }
            expect((error as ToolError).message).to.equal(
                "format would erase 2 files from the disk; use --force to go ahead");
            expect(fs.readFileSync(pathname)).to.eql(before);

            const lines = await runOn(pathname, "format", "mnfs", "--force", "--name", "Fresh");
            expect(lines).to.include("Replaced the disk in memory with a blank MNFS disk; nothing is saved until quit.");
            expect(lines).to.include("Volume \"Fresh\", 256-byte clusters, 1 side.");
            const mnfs = openClean(pathname);
            expect(mnfs.superblock.label).to.equal("Fresh");
            expect(mnfs.entries).to.have.length(0);
        });

        it("keeps the sides of the disk it formats", async () => {
            const pathname = path.join(dir, "old.dmk");
            await runOn(pathname, "create", "lsdos-6.3", "--sides", "2");
            await runOn(pathname, "format", "mnfs");
            expect(openClean(pathname).superblock.blocks).to.equal(1440);
            // And --sides overrides it.
            await runOn(pathname, "format", "mnfs", "--force", "--sides", "1");
            expect(openClean(pathname).superblock.blocks).to.equal(720);
        });

        it("defaults to mnfs on an MNFS disk, keeping its sides, label, and cluster size", async () => {
            await run("create", "mnfs", "--sides", "2", "--name", "Keep Me", "--cluster-size", "1024");
            const first = openClean().superblock.volumeId;

            // It has no files, so no --force is needed.
            const lines = await run("format");
            expect(lines).to.include("Volume \"Keep Me\", 1024-byte clusters, 2 sides.");
            const mnfs = openClean();
            expect(mnfs.superblock.blocks).to.equal(1440);
            expect(mnfs.superblock.label).to.equal("Keep Me");
            expect(mnfs.superblock.clusterLog2).to.equal(2);
            // A new volume has a new ID.
            expect(mnfs.superblock.volumeId).not.to.equal(first);

            // The options override.
            await run("format", "--name", "Other", "--cluster-size", "512", "--sides", "1");
            const other = openClean();
            expect(other.superblock.label).to.equal("Other");
            expect(other.superblock.clusterLog2).to.equal(1);
            expect(other.superblock.blocks).to.equal(720);
        });

        it("counts files and directories on an MNFS disk, and needs --force to erase them", async () => {
            await run("create", "mnfs", ":", "mkdir", "A", ":", "add", makeHostFile("f.dat", 10), "--as", "A/F");
            expect((await runExpectingError("format")).message)
                .to.equal("format would erase 1 file and 1 directory from the disk; use --force to go ahead");
            const lines = await run("format", "--force");
            expect(lines.some(line => line.startsWith("Formatted "))).to.equal(true);
            expect(openClean().entries).to.have.length(0);
        });

        it("refuses what MNFS disks can't have", async () => {
            await run("create", "mnfs");
            expect((await runExpectingError("format", "--model", "3")).message).to.match(/^--model doesn't apply to mnfs/);
            expect((await runExpectingError("format", "mnfs", "--cylinders", "35")).message).to.match(/only be 40/);
        });
    });
});
