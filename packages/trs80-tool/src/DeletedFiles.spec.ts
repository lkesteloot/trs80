import fs from "fs";
import os from "os";
import path from "path";
import {FileDamage, formatTrsdosDataDisk, SectorPosition, TrsdosFormatDos} from "trs80-base";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {parseDeletedFileSpec} from "trs80-disk";
import {dirListingLines} from "./dir.js";
import {disk} from "./disk/disk.js";
import {extractInputFiles, makeExtractDeletedOptions} from "./extract.js";
import {deletedFileIsExtractable, deletedFileNote, type InputFile, loadInputFile, type DeletedFileInfo, type TrsdosInputFile} from "./InputFile.js";
import {damageToJson, filesInfileJson, fileToJson} from "./json.js";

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
        await addFile(image, "LIVE.DAT", makeContents(300, 1));
        await addFile(image, "GONE.DAT", makeContents(500, 2));
        await runDisk(image, "kill", "GONE.DAT");

        const plain = loadInputFile(image, false, false);
        expect(plain.inFiles.map(f => f.filename)).to.eql(["LIVE.DAT"]);
        expect(plain.deletedSummary).to.be.undefined;
        expect(plain.inFiles[0].deleted).to.be.undefined;

        const withDeleted = loadInputFile(image, false, false, undefined, true);
        expect(withDeleted.inFiles.map(f => f.filename)).to.eql(["LIVE.DAT", "GONE.DAT"]);
        const gone = withDeleted.inFiles[1];
        expect(gone.deleted?.kind).to.eql("killed");
        expect(gone.deleted?.status).to.eql("recoverable");
        // The scan must not change the image it reads, which is a Node Buffer whose slices share memory.
        expect((gone as TrsdosInputFile).dirEntry.storedByte0).to.eql(0);
        expect(Array.from(gone.binary)).to.eql(Array.from(makeContents(500, 2)));

        const lines = dirListingLines(withDeleted.inFiles, {note: withDeleted.deletedSummary?.note});
        expect(lines.length).to.eql(2);
        expect(lines[1]).to.contain("deleted, probably recoverable");
    });

    it("says there are no deleted files when --deleted finds none", async () => {
        const image = makeImage();
        await addFile(image, "LIVE.DAT", makeContents(300, 1));
        const loaded = loadInputFile(image, false, false, undefined, true);
        expect(dirListingLines(loaded.inFiles, {note: loaded.deletedSummary?.note}).pop()).to.eql("No deleted files");
    });

    it("leaves the \"deleted\" field out of a live file's JSON", async () => {
        const image = makeImage();
        await addFile(image, "LIVE.DAT", makeContents(300, 1));
        await addFile(image, "GONE.DAT", makeContents(500, 2));
        await runDisk(image, "kill", "GONE.DAT");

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
        await addFile(image, "X.DAT", makeContents(1000, 1));
        await addFile(image, "B.DAT", makeContents(1000, 2));
        await addFile(image, "A.DAT", makeContents(1000, 3));
        await runDisk(image, "kill", "X.DAT");
        await runDisk(image, "kill", "B.DAT");
        await runDisk(image, "kill", "A.DAT");
        await addFile(image, "A.DAT", makeContents(2000, 4));

        const allFiles = loadInputFile(image, false, false, undefined, true).inFiles;
        expect(allFiles.map(f => [f.filename, f.deleted?.status])).to.eql([
            ["A.DAT", undefined],
            ["B.DAT", "overwritten"],
            ["A.DAT", "recoverable"],
        ]);
        expect(allFiles[1].deleted?.overwrittenBy).to.eql(["A.DAT"]);
        expect(allFiles[1].deleted?.attributesUnknown).to.eql(true);

        const outDir = pathOf("out");
        const lines = captureLines(() => {
            extractInputFiles(allFiles, image, outDir, [], false, undefined, false, false, true, undefined,
                {deleted: true, markDeleted: false});
        });
        expect(lines.some(line => line.startsWith("Skipped B.DAT: deleted, overwritten by A.DAT"))).to.eql(true);
        expect(lines[lines.length - 1]).to.eql("Extracted 1 file");
        // The live A.DAT isn't extracted, and the deleted one has the live one's name plus the suffix.
        expect(fs.readdirSync(outDir)).to.eql(["A.DAT [DELETED]"]);
        expect(Array.from(fs.readFileSync(path.join(outDir, "A.DAT [DELETED]"))))
            .to.eql(Array.from(makeContents(1000, 3)));

        // A name nobody else has is marked only on request.
        const plainOutDir = pathOf("out2");
        captureLines(() => {
            extractInputFiles(allFiles.filter(f => f.filename !== "A.DAT" || f.deleted !== undefined), image, plainOutDir,
                ["a.dat"], false, undefined, false, false, true, undefined, {deleted: true, markDeleted: false});
        });
        expect(fs.readdirSync(plainOutDir)).to.eql(["A.DAT"]);
        const markedOutDir = pathOf("out3");
        captureLines(() => {
            extractInputFiles(allFiles.filter(f => f.filename !== "A.DAT" || f.deleted !== undefined), image, markedOutDir,
                ["a.dat"], false, undefined, false, false, true, undefined, {deleted: true, markDeleted: true});
        });
        expect(fs.readdirSync(markedOutDir)).to.eql(["A.DAT [DELETED]"]);
    });

    it("splits a name pattern from its directory slot", () => {
        expect(parseDeletedFileSpec("A.BAS@37")).to.eql({pattern: "A.BAS", slot: 37});
        expect(parseDeletedFileSpec("A.BAS@")).to.eql({pattern: "A.BAS@", slot: undefined});
        expect(parseDeletedFileSpec("A@B.BAS")).to.eql({pattern: "A@B.BAS", slot: undefined});
        expect(parseDeletedFileSpec("*@3")).to.eql({pattern: "*", slot: 3});
        expect(parseDeletedFileSpec("HARDA/X.CMD@12")).to.eql({pattern: "HARDA/X.CMD", slot: 12});
        expect(parseDeletedFileSpec("A.BAS@3x")).to.eql({pattern: "A.BAS@3x", slot: undefined});
    });

    /**
     * Make a disk with a live file and two deleted files of the same name, in slots 1 and 2, and return it.
     */
    async function makeTwoDeletedWithSameName(): Promise<string> {
        const image = makeImage();
        await addFile(image, "LIVE.DAT", makeContents(300, 1));
        await addFile(image, "A.DAT", makeContents(500, 2));
        await addFile(image, "B.DAT", makeContents(600, 3));
        await runDisk(image, "kill", "A.DAT");
        await runDisk(image, "rename", "B.DAT", "A.DAT");
        await runDisk(image, "kill", "A.DAT");
        return image;
    }

    it("extracts just one of two deleted files of the same name with NAME@SLOT", async () => {
        const image = await makeTwoDeletedWithSameName();
        const loaded = loadInputFile(image, false, false, undefined, true);
        const deleted = loaded.inFiles.filter(f => f.deleted !== undefined);
        expect(deleted.map(f => f.filename)).to.eql(["A.DAT", "A.DAT"]);
        const slots = deleted.map(f => f.deleted?.directorySlot.hitIndex as number);
        expect(slots[0]).not.to.eql(slots[1]);

        // dir shows the slot of each, and nothing on the live file.
        const lines = dirListingLines(loaded.inFiles, {note: undefined});
        expect(lines[0]).to.match(/^LIVE\.DAT /);
        expect(lines[1]).to.contain("A.DAT@" + slots[0]);
        expect(lines[2]).to.contain("A.DAT@" + slots[1]);

        // The first, 500 bytes, is one slot and the second, 600 bytes, is the other.
        for (const [index, size] of [[0, 500], [1, 600]]) {
            const outDir = pathOf("out" + index);
            const printed = captureLines(() => {
                extractInputFiles(loaded.inFiles, image, outDir, ["a.dat@" + slots[index]], false, undefined, false,
                    false, true, undefined, {deleted: true, markDeleted: false});
            });
            expect(printed[printed.length - 1]).to.eql("Extracted 1 file");
            const names = fs.readdirSync(outDir);
            expect(names.length).to.eql(1);
            expect(fs.readFileSync(path.join(outDir, names[0])).length).to.eql(size);
        }

        // An unmatched slot is reported as the user spelled it.
        expect(() => extractInputFiles(loaded.inFiles, image, pathOf("out9"), ["A.DAT@99"], false, undefined, false,
            false, true, undefined, {deleted: true, markDeleted: false})).to.throw("matches \"A.DAT@99\"");

        // The same selection for JSON.
        const json = filesInfileJson(image, false, false,
            {lowercase: false, markDamaged: false, patterns: ["A.DAT@" + slots[1]], deleted: true, markDeleted: false, includePartial: false},
            undefined, true);
        expect(json.files.map(f => f.size)).to.eql([600]);
    });

    it("says in JSON whether deleted files can be listed, and leaves it out without --deleted", async () => {
        const image = await makeTwoDeletedWithSameName();
        const withDeleted = filesInfileJson(image, false, false, undefined, undefined, true);
        expect(withDeleted.deletedFiles).to.eql({supported: true});
        expect(withDeleted.files.filter(f => f.deleted !== undefined).every(f => f.deleted?.extractable)).to.eql(true);

        const without = filesInfileJson(image, false, false, undefined, undefined, false);
        expect("deletedFiles" in without).to.eql(false);
        expect(without.files.some(f => "deleted" in f)).to.eql(false);

        const cpmImage = pathOf("cpm.dmk");
        await runDisk(cpmImage, "create", "cpm");
        const cpm = filesInfileJson(cpmImage, false, false, undefined, undefined, true);
        expect(cpm.deletedFiles?.supported).to.eql(false);
        expect(cpm.deletedFiles?.note).to.contain("isn't supported");
    });

    it("extracts a doubtful file, and describes the notes for locked-out granules and unknown size", async () => {
        const base: DeletedFileInfo = {
            kind: "killed", status: "doubtful", attributesUnknown: false, overwrittenBy: [], conflictsWith: [],
            lockedOut: false, sizeUnknown: false, extractable: true, evidence: "allocation", contentNote: undefined,
            directorySlot: {hitIndex: 3, sector: undefined as never, offset: 0},
        };
        expect(deletedFileIsExtractable({deleted: base} as InputFile)).to.eql(true);
        expect(deletedFileIsExtractable({deleted: {...base, extractable: false}} as InputFile)).to.eql(false);
        expect(deletedFileNote(base)).to.eql("deleted, probably recoverable (GAT marks it used, no file owns it)");
        expect(deletedFileNote({...base, status: "partlyOverwritten", overwrittenBy: ["A.BAS"], lockedOut: true}))
            .to.eql("deleted, partly overwritten by A.BAS and locked-out granules");
        expect(deletedFileNote({...base, status: "partlyOverwritten", overwrittenBy: ["A.BAS", "B.CMD"], lockedOut: true}))
            .to.eql("deleted, partly overwritten by A.BAS, B.CMD, and locked-out granules");
        expect(deletedFileNote({...base, status: "partlyOverwritten", lockedOut: true}))
            .to.eql("deleted, partly overwritten: locked-out granules");
        expect(deletedFileNote({...base, status: "overwritten", overwrittenBy: ["A.BAS", "B.CMD"]}))
            .to.eql("deleted, overwritten by A.BAS, B.CMD");
        expect(deletedFileNote({...base, status: "recoverable", sizeUnknown: true}))
            .to.eql("deleted, probably recoverable, size unknown (partial write)");
    });

    /**
     * Make a CMD program of load blocks of 200 bytes each, then a transfer address.
     */
    function makeCmd(size: number): Uint8Array {
        const data = makeContents(size, 5).map(b => 1 + (b % 250));
        const bytes: number[] = [];
        for (let start = 0; start < size; start += 200) {
            const block = data.subarray(start, start + 200);
            const address = 0x5000 + start;
            bytes.push(0x01, block.length + 2, address & 0xFF, address >> 8, ... block);
        }
        bytes.push(0x02, 0x02, 0x00, 0x50);
        return new Uint8Array(bytes);
    }

    /**
     * Make an image where P.DAT (two granules) was killed and then partly overwritten by a new file that took
     * the first granule of a killed decoy and the first granule of P.
     */
    async function makePartlyOverwrittenImage(): Promise<string> {
        const image = makeImage();
        await addFile(image, "Q.DAT", makeContents(1000, 1));
        await addFile(image, "P.DAT", makeContents(2000, 2));
        await runDisk(image, "kill", "Q.DAT");
        await runDisk(image, "kill", "P.DAT");
        await addFile(image, "N.DAT", makeContents(2000, 3));
        return image;
    }

    it("extracts a partly overwritten file with --include-partial, zero-filling the overwritten sectors", async () => {
        const image = await makePartlyOverwrittenImage();
        const allFiles = loadInputFile(image, false, false, undefined, true).inFiles;
        const partial = allFiles.find(f => f.deleted?.status === "partlyOverwritten");
        expect(partial?.filename).to.eql("P.DAT");
        expect(partial?.deleted?.extractable).to.eql(false);
        expect(partial?.damage?.toString()).to.eql("6 overwritten sectors");
        expect(partial?.binary.length).to.eql(2000);

        // Without the flag, it's skipped.
        const plainDir = pathOf("plain");
        const plainLines = captureLines(() => {
            extractInputFiles(allFiles, image, plainDir, ["P.DAT"], false, undefined, false, false, true, undefined,
                {deleted: true, markDeleted: false});
        });
        expect(plainLines.some(line => line.startsWith("Skipped P.DAT: deleted, partly overwritten by N.DAT"))).to.eql(true);
        expect(fs.existsSync(plainDir) ? fs.readdirSync(plainDir) : []).to.eql([]);

        // With it, it's written with zeros, and marked as damaged.
        const partialDir = pathOf("partial");
        const lines = captureLines(() => {
            extractInputFiles(allFiles, image, partialDir, ["P.DAT"], false, undefined, true, false, true, undefined,
                {deleted: true, markDeleted: false, includePartial: true});
        });
        expect(lines.some(line => line.includes("damaged: 6 overwritten sectors"))).to.eql(true);
        expect(fs.readdirSync(partialDir)).to.eql(["P.DAT [DAMAGED]"]);
        const written = fs.readFileSync(path.join(partialDir, "P.DAT [DAMAGED]"));
        const original = makeContents(2000, 2);
        expect(Array.from(written.subarray(0, 1536)).every(byte => byte === 0)).to.eql(true);
        expect(Array.from(written.subarray(1536))).to.eql(Array.from(original.subarray(1536)));
    });

    it("never writes a wholly overwritten file, even with --include-partial", async () => {
        const image = makeImage();
        await addFile(image, "Q.DAT", makeContents(1000, 1));
        await addFile(image, "P.DAT", makeContents(1000, 2));
        await runDisk(image, "kill", "Q.DAT");
        await runDisk(image, "kill", "P.DAT");
        await addFile(image, "N.DAT", makeContents(2000, 3));
        const allFiles = loadInputFile(image, false, false, undefined, true).inFiles;
        expect(allFiles.find(f => f.filename === "P.DAT")?.deleted?.status).to.eql("overwritten");
        const outDir = pathOf("none");
        const lines = captureLines(() => {
            extractInputFiles(allFiles, image, outDir, ["P.DAT"], false, undefined, false, false, true, undefined,
                {deleted: true, markDeleted: false, includePartial: true});
        });
        expect(lines.some(line => line.startsWith("Skipped P.DAT: deleted, overwritten by N.DAT"))).to.eql(true);
        expect(fs.readdirSync(outDir)).to.eql([]);
    });

    it("includes a partly overwritten file's contents in JSON only with --include-partial", async () => {
        const image = await makePartlyOverwrittenImage();
        const options = {lowercase: false, markDamaged: true, patterns: ["P.DAT"], deleted: true, markDeleted: false};
        const without = filesInfileJson(image, false, false, {...options, includePartial: false}, undefined, true);
        expect(without.files[0].contents).to.be.undefined;
        const withPartial = filesInfileJson(image, false, false, {...options, includePartial: true}, undefined, true);
        expect(withPartial.files[0].contents).to.be.a("string");
        expect(withPartial.files[0].outputName).to.eql("P.DAT [DAMAGED]");
        expect(withPartial.files[0].damage?.overwrittenSectors?.length).to.eql(6);
        expect(withPartial.files[0].deleted?.extractable).to.eql(false);
    });

    it("rejects --include-partial without --deleted", () => {
        expect(() => makeExtractDeletedOptions(false, false, true)).to.throw("--include-partial only makes sense with --deleted");
        expect(() => makeExtractDeletedOptions(false, true, false)).to.throw("--mark-deleted only makes sense with --deleted");
        expect(makeExtractDeletedOptions(true, false, true)).to.eql({deleted: true, markDeleted: false, includePartial: true});
    });

    it("says what a killed CMD file's check found, in the note and the JSON", async () => {
        const image = makeImage();
        await addFile(image, "PROG.CMD", makeCmd(1500));
        await addFile(image, "DATA.DAT", makeContents(500, 1));
        await runDisk(image, "kill", "PROG.CMD");
        await runDisk(image, "kill", "DATA.DAT");
        const allFiles = loadInputFile(image, false, false, undefined, true).inFiles;
        const prog = allFiles.find(f => f.filename === "PROG.CMD");
        const data = allFiles.find(f => f.filename === "DATA.DAT");
        expect(prog?.deleted?.evidence).to.eql("content");
        expect(prog?.deleted?.contentNote).to.eql("CMD checked");
        expect(prog?.deleted?.extractable).to.eql(true);
        expect(deletedFileNote(prog?.deleted as DeletedFileInfo)).to.eql("deleted, recoverable (CMD checked)");
        expect(data?.deleted?.evidence).to.eql("allocation");
        expect(data?.deleted?.contentNote).to.be.undefined;

        const progJson = fileToJson(prog as InputFile, undefined);
        expect(progJson.deleted?.evidence).to.eql("content");
        expect(progJson.deleted?.contentNote).to.eql("CMD checked");
        const dataJson = fileToJson(data as InputFile, undefined);
        expect(dataJson.deleted?.evidence).to.eql("allocation");
        expect("contentNote" in (dataJson.deleted ?? {})).to.eql(false);
    });

    it("describes a deleted file that its content shows is overwritten", () => {
        const base: DeletedFileInfo = {
            kind: "killed", status: "partlyOverwritten", attributesUnknown: false, overwrittenBy: [], conflictsWith: [],
            lockedOut: false, sizeUnknown: false, extractable: false, evidence: "content",
            contentNote: "sector 7 holds FORMAT's fill",
            directorySlot: {hitIndex: 3, sector: undefined as never, offset: 0},
        };
        expect(deletedFileNote(base)).to.eql("deleted, partly overwritten: sector 7 holds FORMAT's fill");
        expect(deletedFileNote({...base, overwrittenBy: ["A.BAS"]}))
            .to.eql("deleted, partly overwritten by A.BAS; sector 7 holds FORMAT's fill");
        expect(deletedFileNote({...base, status: "recoverable", extractable: true, contentNote: "BASIC checked"}))
            .to.eql("deleted, recoverable (BASIC checked)");
        expect(deletedFileNote({...base, status: "recoverable", evidence: "allocation", contentNote: undefined}))
            .to.eql("deleted, probably recoverable");
    });

    it("leaves overwrittenSectors out of a live file's damage JSON", () => {
        const damage = new FileDamage();
        damage.missingSectors.push(SectorPosition.make(1, 0, 2));
        expect("overwrittenSectors" in damageToJson(damage)).to.eql(false);
        damage.overwrittenSectors.push(SectorPosition.make(1, 0, 3));
        expect(damageToJson(damage).overwrittenSectors?.length).to.eql(1);
    });

    describe("unkill", () => {
        /**
         * Run the "disk" command on an image with these words after it, and return what it printed.
         */
        async function runDiskLines(imagePathname: string, ...words: string[]): Promise<string[]> {
            const spy = vi.spyOn(console, "log").mockImplementation(() => {});
            try {
                await disk([imagePathname, ...words]);
                return spy.mock.calls.map(args => args.join(" "));
            } finally {
                spy.mockRestore();
            }
        }

        /**
         * The names of the image's live files, in directory order.
         */
        function liveNames(image: string): string[] {
            return loadInputFile(image, false, false, undefined, false).inFiles.map(inFile => inFile.filename);
        }

        /**
         * The bytes of one of the image's live files.
         */
        function liveBytes(image: string, name: string): Uint8Array {
            const inFile = loadInputFile(image, false, false, undefined, false).inFiles.find(f => f.filename === name);
            if (inFile === undefined) {
                throw new Error("No file " + name);
            }
            return inFile.binary;
        }

        /**
         * The directory slot of the deleted file with this name and the given contents.
         */
        function slotsOf(image: string, name: string): number[] {
            return loadInputFile(image, false, false, undefined, true).inFiles
                .filter(inFile => inFile.deleted !== undefined && inFile.filename === name)
                .map(inFile => inFile.deleted?.directorySlot.hitIndex as number);
        }

        it("gives back the bytes that kill took, and undo takes it back again", async () => {
            const image = makeImage();
            await addFile(image, "HELLO.BAS", makeContents(1000, 1));
            await addFile(image, "WORLD.DAT", makeContents(3000, 2));
            const original = fs.readFileSync(image);

            await runDisk(image, "kill", "HELLO.BAS");
            const killed = fs.readFileSync(image);
            expect(Buffer.compare(killed, original)).not.to.eql(0);
            expect(liveNames(image)).to.eql(["WORLD.DAT"]);

            const lines = await runDiskLines(image, "unkill", "HELLO/BAS");
            expect(lines[0]).to.eql("Restored HELLO/BAS.");
            expect(liveNames(image)).to.eql(["HELLO.BAS", "WORLD.DAT"]);
            expect(liveBytes(image, "HELLO.BAS")).to.eql(makeContents(1000, 1));
            expect(Buffer.compare(fs.readFileSync(image), original)).to.eql(0);

            // Chained with undo, nothing is left to save but the killed state.
            await runDisk(image, "kill", "HELLO.BAS");
            await runDisk(image, "unkill", "HELLO.BAS", ":", "undo");
            expect(liveNames(image)).to.eql(["WORLD.DAT"]);
            expect(Buffer.compare(fs.readFileSync(image), killed)).to.eql(0);
        });

        it("has the aliases undelete and restore, and a JSON result", async () => {
            const image = makeImage();
            await addFile(image, "A.DAT", makeContents(500, 1));
            await addFile(image, "B.DAT", makeContents(500, 2));
            await runDisk(image, "kill", "A.DAT", "B.DAT");
            const first = await runDiskLines(image, "undelete", "A.DAT");
            expect(first[0]).to.eql("Restored A/DAT.");
            const lines = await runDiskLines(image, "--json", "restore", "B.DAT");
            const run = JSON.parse(lines[0]);
            expect(run.commands[0].name).to.eql("unkill");
            expect(run.commands[0].result).to.eql({restored: ["B.DAT"], skipped: []});
        });

        it("refuses a name that can't be restored, and changes nothing", async () => {
            const image = await makePartlyOverwrittenImage();
            const before = fs.readFileSync(image);
            await expect(runDisk(image, "unkill", "P.DAT")).rejects.toThrow("Can't restore P/DAT: it's partly overwritten by N/DAT");
            expect(Buffer.compare(fs.readFileSync(image), before)).to.eql(0);
            await expect(runDisk(image, "unkill", "NOSUCH.DAT")).rejects.toThrow("No deleted file matches \"NOSUCH.DAT\"");
        });

        it("skips with a wildcard the files that can't be restored, and restores the rest", async () => {
            const image = makeImage();
            await addFile(image, "Q.DAT", makeContents(1000, 1));
            await addFile(image, "P.DAT", makeContents(2000, 2));
            await addFile(image, "R.DAT", makeContents(500, 4));
            await runDisk(image, "kill", "Q.DAT");
            await runDisk(image, "kill", "P.DAT");
            await addFile(image, "N.DAT", makeContents(2000, 3));
            await runDisk(image, "kill", "R.DAT");
            const lines = await runDiskLines(image, "unkill", "*.DAT");
            expect(lines.some(line => line.startsWith("Restored R/DAT."))).to.eql(true);
            expect(lines.some(line => line.startsWith("Skipped P/DAT: it's partly overwritten by N/DAT"))).to.eql(true);
            expect(liveNames(image)).to.contain("R.DAT");
            expect(liveNames(image)).not.to.contain("P.DAT");
        });

        it("asks for NAME@SLOT where two deleted files have one name", async () => {
            const image = makeImage();
            await addFile(image, "X.DAT", makeContents(2000, 9));
            await addFile(image, "A.DAT", makeContents(500, 1));
            await runDisk(image, "kill", "A.DAT");
            await runDisk(image, "kill", "X.DAT");
            await addFile(image, "A.DAT", makeContents(500, 2));
            await runDisk(image, "kill", "A.DAT");
            const slots = slotsOf(image, "A.DAT");
            expect(slots.length).to.eql(2);

            await expect(runDisk(image, "unkill", "A.DAT")).rejects.toThrow(
                `2 deleted files are named A/DAT, in directory slots ${slots[0]} and ${slots[1]}`);
            await expect(runDisk(image, "unkill", "A.DAT@" + (slots[1] + 100))).rejects.toThrow("No deleted file matches");

            // Whichever of the two is restorable can be named by its slot.
            const infos = loadInputFile(image, false, false, undefined, true).inFiles.filter(f => f.filename === "A.DAT");
            const restorable = infos.find(f => f.deleted?.unkillRefusal === undefined);
            expect(restorable).not.to.be.undefined;
            const slot = restorable?.deleted?.directorySlot.hitIndex as number;
            const lines = await runDiskLines(image, "unkill", "A.DAT@" + slot);
            expect(lines[0]).to.eql("Restored A/DAT.");
            expect(liveNames(image)).to.contain("A.DAT");
        });

        it("says in dir's JSON why it would refuse a file, and says nothing for a file it would restore", async () => {
            const image = await makePartlyOverwrittenImage();
            const files = loadInputFile(image, false, false, undefined, true).inFiles;
            const partial = files.find(f => f.filename === "P.DAT");
            expect(fileToJson(partial as InputFile, undefined).deleted?.unkillRefusal)
                .to.eql("it's partly overwritten by N/DAT");

            const image2 = makeImage();
            await addFile(image2, "A.DAT", makeContents(500, 1));
            await runDisk(image2, "kill", "A.DAT");
            const killed = loadInputFile(image2, false, false, undefined, true).inFiles.find(f => f.filename === "A.DAT");
            const json = fileToJson(killed as InputFile, undefined).deleted;
            expect(json?.extractable).to.eql(true);
            expect("unkillRefusal" in (json ?? {})).to.eql(false);
        });
    });
});
