import fs from "fs";
import os from "os";
import path from "path";
import {fileURLToPath} from "url";
import zlib from "zlib";
import {checkMnfs, decodeFloppyFileSystem, decodeTrs80File, Mnfs, MnfsVerdict} from "trs80-base";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {setColorLevel} from "../colors.js";
import {disk} from "./disk.js";
import type {DiskCommandJson, DiskRunJson} from "./DiskJson.js";

/**
 * The pathname of one of the MNFS package's images, in the testdata of trs80-base.
 *
 * @param name the image's group and name, such as "populated/tree-720".
 */
function fixture(name: string): string {
    return fileURLToPath(new URL(`../../../trs80-base/testdata/mnfs/fixtures/${name}.dmk.gz`, import.meta.url));
}

describe("disk commands that write MNFS disks", () => {
    let directory: string;

    beforeEach(() => {
        setColorLevel("off");
        process.exitCode = undefined;
        directory = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-mnfs-write-"));
    });

    afterEach(() => {
        process.exitCode = undefined;
        fs.rmSync(directory, {recursive: true, force: true});
    });

    /**
     * Make an uncompressed copy of a fixture in the temporary directory.
     *
     * @param name the fixture's group and name.
     * @returns the copy's pathname.
     */
    function copyFixture(name: string): string {
        const pathname = path.join(directory, "disk.dmk");
        fs.writeFileSync(pathname, zlib.gunzipSync(fs.readFileSync(fixture(name))));
        return pathname;
    }

    /**
     * Run the "disk" command with these words and return what it printed.
     */
    async function run(...words: string[]): Promise<string[]> {
        const spy = vi.spyOn(console, "log").mockImplementation(() => {});
        try {
            await disk(words);
            return spy.mock.calls.map(args => args.join(" "));
        } finally {
            spy.mockRestore();
        }
    }

    /**
     * Run "disk --json" and return its commands.
     */
    async function runJson(image: string, ...words: string[]): Promise<DiskCommandJson[]> {
        const lines = await run(image, "--json", ...words);
        expect(lines.length).to.equal(1);
        return (JSON.parse(lines[0]) as DiskRunJson).commands;
    }

    /**
     * Open the image from the host and return its volume, checking that it's clean.
     */
    function openClean(pathname: string): Mnfs {
        const floppy = decodeTrs80File(new Uint8Array(fs.readFileSync(pathname)), {filename: pathname});
        const mnfs = decodeFloppyFileSystem(floppy as any);
        expect(mnfs).to.be.instanceOf(Mnfs);
        expect(checkMnfs(mnfs as Mnfs).verdict).to.equal(MnfsVerdict.CLEAN);
        return mnfs as Mnfs;
    }

    it("makes a directory, adds a file into it, and the result reopens clean", async () => {
        const image = copyFixture("populated/tree-720");
        const host = path.join(directory, "letter.dat");
        fs.writeFileSync(host, "hello\nthere\n");
        fs.utimesSync(host, new Date(Date.UTC(2021, 1, 3, 4, 5, 6)), new Date(Date.UTC(2021, 1, 3, 4, 5, 6)));

        const lines = await run(image, "mkdir", "NEW", ":", "add", host, "--as", "NEW/A.TXT", ":", "rename", "NEW/A.TXT",
            "NEW/B.TXT", ":", "attrib", "NEW/B.TXT", "--read-only");
        expect(lines).to.include("Made directory NEW.");
        expect(lines).to.include("Added NEW/A.TXT (12 bytes).");
        expect(lines).to.include("Renamed NEW/A.TXT to NEW/B.TXT.");

        const mnfs = openClean(image);
        const entry = mnfs.entries.find(entry => entry.path === "/NEW/B.TXT")!;
        expect(entry).to.not.equal(undefined);
        expect(new TextDecoder().decode(mnfs.readFile(entry))).to.equal("hello\nthere\n");
        expect(entry.modified.value).to.equal("2021-02-03T04:05:06Z");
        expect(entry.getAttributeNames()).to.eql(["read_only", "archive"]);
        expect(mnfs.entries.some(entry => entry.path === "/NEW/A.TXT")).to.equal(false);

        const listing = await run(image, "dir");
        expect(listing.some(line => line.includes("NEW/B.TXT"))).to.equal(true);
    });

    it("gives paths in the JSON results", async () => {
        const image = copyFixture("populated/tree-720");
        const commands = await runJson(image, "mkdir", "NEW", ":", "rename", "DOCS/S3000.DAT", "NEW", ":", "kill", "NEW/*.DAT",
            ":", "rmdir", "NEW");
        expect(commands.map(command => command.error)).to.eql([undefined, undefined, undefined, undefined]);
        expect(commands[0].result).to.eql({made: ["NEW"]});
        expect(commands[1].result).to.eql({from: "DOCS/S3000.DAT", to: "NEW/S3000.DAT"});
        expect(commands[2].result).to.eql({removed: ["NEW/S3000.DAT"]});
        expect(commands[3].result).to.eql({removed: ["NEW"]});
        openClean(image);
    });

    it("adds several files with --into, and moves several into a directory or the top level", async () => {
        const image = copyFixture("populated/tree-720");
        const one = path.join(directory, "one.txt");
        const two = path.join(directory, "two.txt");
        fs.writeFileSync(one, "1\n");
        fs.writeFileSync(two, "2\n");

        const commands = await runJson(image, "add", one, two, "--into", "EMPTYDIR", ":", "mkdir", "NEW", ":",
            "rename", "EMPTYDIR/one.txt", "EMPTYDIR/two.txt", "LETTER.TXT", "NEW", ":", "rename", "NEW/one.txt",
            "NEW/LETTER.TXT", "/");
        expect(commands.map(command => command.error)).to.eql([undefined, undefined, undefined, undefined]);
        expect(commands[2].result).to.eql({moved: [
            {from: "EMPTYDIR/one.txt", to: "NEW/one.txt"},
            {from: "EMPTYDIR/two.txt", to: "NEW/two.txt"},
            {from: "LETTER.TXT", to: "NEW/LETTER.TXT"},
        ]});
        expect(commands[3].result).to.eql({moved: [
            {from: "NEW/one.txt", to: "one.txt"},
            {from: "NEW/LETTER.TXT", to: "LETTER.TXT"},
        ]});

        const paths = openClean(image).entries.map(entry => entry.path);
        expect(paths).to.include.members(["/one.txt", "/LETTER.TXT", "/NEW/two.txt"]);
        expect(paths).not.to.include("/EMPTYDIR/one.txt");
        const listing = await run(image, "dir");
        expect(listing.some(line => line.includes("NEW/two.txt"))).to.equal(true);
    });

    it("refuses --into with --as or on a TRSDOS disk, and a move that can't all be done, changing nothing", async () => {
        const image = copyFixture("populated/tree-720");
        const host = path.join(directory, "one.txt");
        fs.writeFileSync(host, "1\n");
        // DOCS gets a LETTER.TXT, which the top level's would collide with.
        await run(image, "rename", "S0.DAT", "DOCS/LETTER.TXT");
        const before = fs.readFileSync(image);

        const commands = await runJson(image, "add", host, "--into", "DOCS", "--as", "x.txt");
        expect(commands[0].error).to.contain("--into and --as");
        const taken = await runJson(image, "rename", "S1.DAT", "LETTER.TXT", "DOCS");
        expect(taken[0].error).to.contain("can't be used");
        const lone = await runJson(image, "rename", "LETTER.TXT");
        expect(lone[0].error).to.be.a("string");
        expect(Buffer.compare(before, fs.readFileSync(image))).to.equal(0);

        const trsdos = path.join(directory, "t.dmk");
        await run(trsdos, "create", "trsdos-2.3");
        const refused = await runJson(trsdos, "add", host, "--into", "DOCS");
        expect(refused[0].error).to.contain("--into only applies to MNFS");
    });

    it("shows attributes of an MNFS file", async () => {
        const image = copyFixture("populated/tree-720");
        const lines = await run(image, "attrib", "LETTER.TXT");
        expect(lines).to.eql(["LETTER.TXT: archive"]);
    });

    it("refuses to write a damaged volume, and leaves the image alone", async () => {
        const image = copyFixture("damaged/dangling-entry");
        const before = fs.readFileSync(image);
        const commands = await runJson(image, "mkdir", "NEW");
        expect(commands[0].error).to.contain("isn't clean");
        expect(Buffer.compare(before, fs.readFileSync(image))).to.equal(0);
    });

    it("refuses mkdir on a TRSDOS disk", async () => {
        // A freshly made TRSDOS 2.3 image.
        const image = path.join(directory, "t.dmk");
        await run(image, "create", "trsdos-2.3");
        const commands = await runJson(image, "mkdir", "NEW");
        expect(commands[0].error).to.match(/ has no directories\.$/);
    });

    it("imports into a directory with --into, and refuses --into with --as and --basic on MNFS", async () => {
        const image = copyFixture("populated/tree-720");
        const source = path.join(directory, "source.dmk");
        fs.writeFileSync(source, zlib.gunzipSync(fs.readFileSync(fixture("populated/tree-720"))));

        const commands = await runJson(image, "import", source, "docs/*.dat", "--into", "EMPTYDIR");
        expect(commands[0].error).to.equal(undefined);
        const withAs = await runJson(image, "import", source, "S1.DAT", "--into", "EMPTYDIR", "--as", "X");
        expect(withAs[0].error).to.contain("--into and --as");
        const basic = await runJson(image, "add", source, "--basic", "3");
        expect(basic[0].error).to.contain("--basic doesn't apply to MNFS");
        expect(openClean(image).entries.map(entry => entry.path)).to.include("/EMPTYDIR/S3000.DAT");
    });

    it("shows and frees: free space in clusters, and the label", async () => {
        const image = copyFixture("populated/tree-720");
        const free = await runJson(image, "free");
        expect(free[0].result).to.include({unit: "cluster", clusterBytes: 256});
        expect((await run(image, "free"))[0]).to.match(/KB free \([\d,]+ clusters of 256 bytes each\)/);
        expect(await run(image, "label")).to.eql(["Label: TREE720"]);
        const changed = await runJson(image, "label", "--name", "X");
        expect(changed[0].error).to.contain("isn't supported");
    });

    it("selects a name without wildcards only at the top in extract and dir, and says --force's place", async () => {
        const image = copyFixture("populated/tree-720");
        const outDir = path.join(directory, "out");
        const extracted = await runJson(image, "extract", "s3000.dat", "--out-dir", outDir);
        expect(extracted[0].error).to.contain("matches");
        expect(fs.existsSync(path.join(outDir, "DOCS", "S3000.DAT"))).to.equal(false);
        const lines = await run(image, "dir", "S1.DAT");
        expect(lines.some(line => line.includes("S1.DAT"))).to.equal(true);

        await run(image, "attrib", "LETTER.TXT", "--read-only");
        const commands = await runJson(image, "kill", "LETTER.TXT");
        expect(commands[0].error).to.contain("without --force (which goes before the first command)");
    });

    it("knows that an MNFS volume covers the whole image when it trims", async () => {
        const image = copyFixture("populated/tree-720");
        const plain = await runJson(image, "trim");
        expect(plain[0].error).to.equal(undefined);
        expect(JSON.stringify(plain[0].result)).to.not.contain("don't record their size");

        const shorter = await runJson(image, "trim", "--cylinders", "39");
        expect(shorter[0].error).to.contain("the MNFS volume covers cylinders 0-39, with its backup superblock on cylinder 39");
    });
});
