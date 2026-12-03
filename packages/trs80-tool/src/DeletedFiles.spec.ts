import fs from "fs";
import os from "os";
import path from "path";
import {formatTrsdosDataDisk, TrsdosFormatDos} from "trs80-base";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {dirListingLines} from "./dir.js";
import {disk} from "./disk/disk.js";
import {extractInputFiles} from "./extract.js";
import {loadInputFile, type TrsdosInputFile} from "./InputFile.js";
import {fileToJson} from "./json.js";

describe("deleted files", () => {
    let dir = "";

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-deleted-"));
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    /**
     * The pathname of a name in the temporary directory.
     */
    function pathOf(name: string): string {
        return path.join(dir, name);
    }

    /**
     * Run the "disk" command on an image with these words after it, swallowing what it prints.
     */
    async function runDisk(imagePathname: string, ...words: string[]): Promise<void> {
        const spy = vi.spyOn(console, "log").mockImplementation(() => {});
        try {
            await disk([imagePathname, ...words]);
        } finally {
            spy.mockRestore();
        }
    }

    /**
     * Make a blank LS-DOS 6.3 disk image and return its pathname.
     */
    function makeImage(): string {
        const floppy = formatTrsdosDataDisk({dos: TrsdosFormatDos.LSDOS_6_3, cylinders: 35, sides: 1});
        if (typeof floppy === "string") {
            throw new Error("Format failed: " + floppy);
        }
        const image = pathOf("test.dmk");
        fs.writeFileSync(image, floppy.binary);
        return image;
    }

    /**
     * Add a host file of the given contents to the image, as a binary file with the given name.
     */
    async function addFile(image: string, name: string, contents: Uint8Array): Promise<void> {
        const host = pathOf(name);
        fs.writeFileSync(host, contents);
        await runDisk(image, "add", host, "--binary");
        fs.rmSync(host);
    }

    /**
     * Make bytes that are different for each seed.
     */
    function makeContents(size: number, seed: number): Uint8Array {
        return new Uint8Array(size).map((_, i) => (i*7 + seed*31) & 0xFF);
    }

    /**
     * Swallow what a function prints and return the lines it printed.
     */
    function captureLines(f: () => void): string[] {
        const spy = vi.spyOn(console, "log").mockImplementation(() => {});
        try {
            f();
            return spy.mock.calls.map(args => args.join(" "));
        } finally {
            spy.mockRestore();
        }
    }

    it("lists a killed file after the live ones, and nothing new without the flag", async () => {
        const image = makeImage();
        await addFile(image, "LIVE.TXT", makeContents(300, 1));
        await addFile(image, "GONE.TXT", makeContents(500, 2));
        await runDisk(image, "kill", "GONE.TXT");

        const plain = loadInputFile(image, false, false);
        expect(plain.inFiles.map(f => f.filename)).to.eql(["LIVE.TXT"]);
        expect(plain.deletedNote).to.be.undefined;
        expect(plain.inFiles[0].deleted).to.be.undefined;

        const withDeleted = loadInputFile(image, false, false, undefined, true);
        expect(withDeleted.inFiles.map(f => f.filename)).to.eql(["LIVE.TXT", "GONE.TXT"]);
        const gone = withDeleted.inFiles[1];
        expect(gone.deleted?.kind).to.eql("killed");
        expect(gone.deleted?.status).to.eql("recoverable");
        // The scan must not change the image it reads, which is a Node Buffer whose slices share memory.
        expect((gone as TrsdosInputFile).dirEntry.storedByte0).to.eql(0);
        expect(Array.from(gone.binary)).to.eql(Array.from(makeContents(500, 2)));

        const lines = dirListingLines(withDeleted.inFiles, {note: withDeleted.deletedNote});
        expect(lines.length).to.eql(2);
        expect(lines[1]).to.contain("deleted, recoverable");
    });

    it("says there are no deleted files when --deleted finds none", async () => {
        const image = makeImage();
        await addFile(image, "LIVE.TXT", makeContents(300, 1));
        const loaded = loadInputFile(image, false, false, undefined, true);
        expect(dirListingLines(loaded.inFiles, {note: loaded.deletedNote}).pop()).to.eql("No deleted files");
    });

    it("leaves the \"deleted\" field out of a live file's JSON", async () => {
        const image = makeImage();
        await addFile(image, "LIVE.TXT", makeContents(300, 1));
        await addFile(image, "GONE.TXT", makeContents(500, 2));
        await runDisk(image, "kill", "GONE.TXT");

        const [live, gone] = loadInputFile(image, false, false, undefined, true).inFiles;
        expect("deleted" in fileToJson(live, undefined)).to.eql(false);
        const goneJson = fileToJson(gone, undefined);
        expect(goneJson.deleted?.status).to.eql("recoverable");
        expect(goneJson.deleted?.kind).to.eql("killed");
        expect(goneJson.deleted?.directorySlot.sector.cylinder).to.eql(17);
    });

    it("extracts recoverable deleted files, skips overwritten ones, and marks a name that a live file has", async () => {
        const image = makeImage();
        // A new file takes the first free directory slot and granules. X's are the first, and B's follow them, so
        // a new file of two granules takes X's slot, and overwrites the data of X and of B, which keeps its entry.
        await addFile(image, "X.TXT", makeContents(1000, 1));
        await addFile(image, "B.TXT", makeContents(1000, 2));
        await addFile(image, "A.TXT", makeContents(1000, 3));
        await runDisk(image, "kill", "X.TXT");
        await runDisk(image, "kill", "B.TXT");
        await runDisk(image, "kill", "A.TXT");
        await addFile(image, "A.TXT", makeContents(2000, 4));

        const allFiles = loadInputFile(image, false, false, undefined, true).inFiles;
        expect(allFiles.map(f => [f.filename, f.deleted?.status])).to.eql([
            ["A.TXT", undefined],
            ["B.TXT", "overwritten"],
            ["A.TXT", "recoverable"],
        ]);
        expect(allFiles[1].deleted?.overwrittenBy).to.eql(["A.TXT"]);
        expect(allFiles[1].deleted?.attributesUnknown).to.eql(true);

        const outDir = pathOf("out");
        const lines = captureLines(() => {
            extractInputFiles(allFiles, image, outDir, [], false, false, false, true, undefined,
                {deleted: true, markDeleted: false});
        });
        expect(lines.some(line => line.startsWith("Skipped B.TXT: deleted, overwritten by A.TXT"))).to.eql(true);
        expect(lines[lines.length - 1]).to.eql("Extracted 1 file");
        // The live A.TXT isn't extracted, and the deleted one has the live one's name plus the suffix.
        expect(fs.readdirSync(outDir)).to.eql(["A.TXT [DELETED]"]);
        expect(Array.from(fs.readFileSync(path.join(outDir, "A.TXT [DELETED]"))))
            .to.eql(Array.from(makeContents(1000, 3)));

        // A name nobody else has is marked only on request.
        const plainOutDir = pathOf("out2");
        captureLines(() => {
            extractInputFiles(allFiles.filter(f => f.filename !== "A.TXT" || f.deleted !== undefined), image, plainOutDir,
                ["a.txt"], false, false, false, true, undefined, {deleted: true, markDeleted: false});
        });
        expect(fs.readdirSync(plainOutDir)).to.eql(["A.TXT"]);
        const markedOutDir = pathOf("out3");
        captureLines(() => {
            extractInputFiles(allFiles.filter(f => f.filename !== "A.TXT" || f.deleted !== undefined), image, markedOutDir,
                ["a.txt"], false, false, false, true, undefined, {deleted: true, markDeleted: true});
        });
        expect(fs.readdirSync(markedOutDir)).to.eql(["A.TXT [DELETED]"]);
    });
});
