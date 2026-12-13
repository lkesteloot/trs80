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
});
