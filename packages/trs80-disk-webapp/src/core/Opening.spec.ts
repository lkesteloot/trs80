import JSZip from "jszip";
import fs from "fs";
import path from "path";
import {fileURLToPath} from "url";
import {checkMnfs, gunzipBytes, gzipBytes, Mnfs, MnfsVerdict, TrsdosFormatDos} from "trs80-base";
import {describe, expect, it} from "vitest";
import {bootBlocker} from "./Booting.js";
import {completeNewDiskName, NewDiskKind, suggestNewDiskName} from "./DosOptions.js";
import {DiskStore} from "./DiskStore.js";
import {OpenDisk, SaveKind, saveKindToString} from "./OpenDisk.js";
import {describeNewHardDisk, newHardDisk, newMnfsDisk, openFiles} from "./Opening.js";
import {saveDisk} from "./Saving.js";
import {ensureSystemDisk, hasHardDiskSystem, newDiskSummary} from "./Templates.js";
import {makeBlankDisk, makeDiskWithFiles, textFile} from "./TestHelpers.js";

/**
 * The bytes of a new disk's image.
 */
async function makeImageBytes(): Promise<Uint8Array> {
    const disk = await makeDiskWithFiles();
    return new Uint8Array(disk.session.image.binary);
}

/**
 * A file handle that remembers what's written through it, for testing saves.
 */
class FakeHandle {
    public readonly name: string;
    public written: Uint8Array | undefined;

    /**
     * @param name the file's name.
     */
    constructor(name: string) {
        this.name = name;
    }

    /**
     * A writable stream that keeps the last thing written to it.
     */
    public async createWritable(): Promise<{write: (bytes: Uint8Array) => Promise<void>, close: () => Promise<void>}> {
        return {
            write: async (bytes: Uint8Array) => {
                this.written = bytes;
            },
            close: async () => {},
        };
    }
}

describe("newDisk", () => {
    it("makes an unsaved disk with a handle-less download save", async () => {
        const disk = await makeBlankDisk();
        expect(disk.name).to.equal("untitled.dmk");
        expect(disk.session.hasChanges()).to.equal(true);
        expect(disk.saveKind).to.equal(SaveKind.DOWNLOAD);
        expect(saveKindToString(disk.saveKind)).to.equal("download");
        expect(disk.session.fileSystem?.nameAndVersion).to.contain("LDOS");
    });

    it("gives each disk its own ID", async () => {
        const a = await makeBlankDisk();
        const b = await makeBlankDisk();
        expect(a.id).to.not.equal(b.id);
    });
});

describe("newHardDisk", () => {
    const request = {dos: TrsdosFormatDos.LSDOS_6_3, heads: undefined, cylinders: undefined, partitions: undefined,
        model: undefined, name: undefined, date: undefined, system: true, force: false};

    it("makes an unsaved hard disk that boots, and says what's on it", async () => {
        const templatesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../trs80-disk/templates");
        await ensureSystemDisk("lsdos-6.3.1-model4",
            async name => new Uint8Array(fs.readFileSync(path.join(templatesDir, name + ".dmk.gz"))));
        const {disk, result, commandLine} = await newHardDisk(request, "mine.hdv");
        expect(commandLine).to.equal("create lsdos-6.3 --system");
        expect(disk.name).to.equal("mine.hdv");
        expect(disk.session.hasChanges()).to.equal(true);
        expect(disk.session.getPartitions().length).to.equal(5);
        expect(bootBlocker(disk)).to.equal(undefined);
        expect(describeNewHardDisk(result)).to.equal("Made a hard disk with the files of the LS-DOS 6.3.1 system disk " +
            "for the Model 4. Drives 0 to 4 are its partitions, and 5 and 6 are floppies.");
    });

    it("refuses another kind of file name", async () => {
        await expect(newHardDisk(request, "mine.dmk")).rejects.toThrow("must end in .hdv");
    });

    it("is for the DOSes that have a hard disk driver", () => {
        expect(hasHardDiskSystem(TrsdosFormatDos.LDOS_5_3)).to.equal(true);
        expect(hasHardDiskSystem(TrsdosFormatDos.LSDOS_6_3)).to.equal(true);
        expect(hasHardDiskSystem(TrsdosFormatDos.TRSDOS_6_2)).to.equal(false);
        expect(hasHardDiskSystem(TrsdosFormatDos.TRSDOS_1_3)).to.equal(false);
        expect(newDiskSummary(TrsdosFormatDos.LSDOS_6_3)).to.equal("Model 4 · double density floppy, or hard disk");
        expect(newDiskSummary(TrsdosFormatDos.TRSDOS_6_2)).to.equal("Model 4 · double density");
    });

    it("has names to suggest, and completes the user's", () => {
        expect(suggestNewDiskName(NewDiskKind.DATA, TrsdosFormatDos.LDOS_5_3)).to.equal("new.dmk");
        expect(suggestNewDiskName(NewDiskKind.SYSTEM, TrsdosFormatDos.LDOS_5_3)).to.equal("ldos-5.3-system.dmk");
        expect(suggestNewDiskName(NewDiskKind.HARD_DISK, TrsdosFormatDos.LSDOS_6_3)).to.equal("ls-dos-6.3-hard.hdv");
        expect(completeNewDiskName(" work ", NewDiskKind.HARD_DISK)).to.equal("work.hdv");
        expect(completeNewDiskName("work.HDV", NewDiskKind.HARD_DISK)).to.equal("work.HDV");
        expect(completeNewDiskName(" ", NewDiskKind.DATA)).to.equal("");
    });
});

describe("newMnfsDisk", () => {
    it("makes an unsaved, clean, empty MNFS disk, and says what command it equals", () => {
        const made = newMnfsDisk({
            sides: 2, cylinders: undefined, density: undefined, label: "Web Disk", date: undefined, clusterSize: 1024,
            force: false,
        }, "mine.dmk");
        expect(made.commandLine).to.equal("create mnfs --sides 2 --name \"Web Disk\" --cluster-size 1024");
        expect(made.disk.name).to.equal("mine.dmk");
        expect(made.disk.session.hasChanges()).to.equal(true);
        const mnfs = made.disk.session.fileSystem;
        expect(mnfs).to.be.instanceOf(Mnfs);
        expect((mnfs as Mnfs).superblock.label).to.equal("Web Disk");
        expect((mnfs as Mnfs).superblock.blocks).to.equal(1440);
        expect(checkMnfs(mnfs as Mnfs).verdict).to.equal(MnfsVerdict.CLEAN);
    });

    it("turns a bad label into a DiskError", () => {
        expect(() => newMnfsDisk({
            sides: undefined, cylinders: undefined, density: undefined, label: "x".repeat(17), date: undefined,
            clusterSize: undefined, force: false,
        })).toThrow(/Invalid --name/);
    });
});

describe("openFiles", () => {
    it("opens a disk image", async () => {
        const bytes = await makeImageBytes();
        const result = await openFiles([{file: new File([bytes as BlobPart], "mine.dmk")}]);
        expect(result.unopened).to.eql([]);
        expect(result.disks.length).to.equal(1);
        expect(result.disks[0].name).to.equal("mine.dmk");
        expect(result.disks[0].session.hasChanges()).to.equal(false);
        expect(result.disks[0].session.fileSystem?.getDirEntries(false).length).to.equal(2);
    });

    it("warns about a hard disk image that's missing its end", async () => {
        const {disk} = await newHardDisk({
            dos: TrsdosFormatDos.LDOS_5_3, model: undefined, heads: 2, cylinders: 100, partitions: 2, name: undefined,
            date: undefined, system: false, force: false,
        }, "hard.hdv");
        const bytes = new Uint8Array(disk.session.image.binary);
        const whole = await openFiles([{file: new File([bytes as BlobPart], "hard.hdv")}]);
        expect(whole.warnings).to.eql([]);

        const short = await openFiles([{file: new File([bytes.slice(0, 256 + 80*2*8192) as BlobPart], "hard.hdv")}]);
        expect(short.disks.length).to.equal(1);
        expect(short.warnings.length).to.equal(1);
        expect(short.warnings[0].disk).to.equal(short.disks[0]);
        expect(short.warnings[0].message).to.contain("it ends on cylinder 79, but its header says 100 cylinders");
    });

    it("opens each image in a ZIP, and reports what isn't a disk", async () => {
        const bytes = await makeImageBytes();
        const zip = new JSZip();
        zip.file("one.dmk", bytes);
        zip.file("folder/two.dmk", bytes);
        zip.file("readme.txt", "Not a disk image.\n");
        const zipBytes = await zip.generateAsync({type: "uint8array"});

        const result = await openFiles([{file: new File([zipBytes as BlobPart], "set.zip")}]);
        expect(result.disks.map(disk => disk.name)).to.eql(["one.dmk", "two.dmk"]);
        expect(result.disks.every(disk => disk.saveKind === SaveKind.DOWNLOAD)).to.equal(true);
        expect(result.unopened.map(file => file.name)).to.eql(["readme.txt"]);
        expect(result.unopened[0].message).to.contain("readme.txt");
    });

    it("opens a .gz file under its own name, and saves it gzipped through its handle", async () => {
        const bytes = await makeImageBytes();
        const gzipped = gzipBytes(bytes);
        const handle = new FakeHandle("mine.dmk.gz");

        const result = await openFiles([{
            file: new File([gzipped as BlobPart], "mine.dmk.gz"),
            handle: handle as unknown as FileSystemFileHandle,
        }]);
        expect(result.unopened).to.eql([]);
        expect(result.disks.map(disk => disk.name)).to.eql(["mine.dmk.gz"]);
        expect(result.disks[0].saveKind).to.equal(SaveKind.WRITE_BACK);
        expect(result.disks[0].session.image.binary.length).to.equal(bytes.length);

        await saveDisk(result.disks[0]);
        expect(handle.written).to.not.equal(undefined);
        expect(Array.from(gunzipBytes(handle.written!))).to.eql(Array.from(bytes));
    });

    it("opens a .gz file inside a ZIP", async () => {
        const bytes = await makeImageBytes();
        const zip = new JSZip();
        zip.file("one.dmk.gz", gzipBytes(bytes));
        const zipBytes = await zip.generateAsync({type: "uint8array"});

        const result = await openFiles([{file: new File([zipBytes as BlobPart], "set.zip")}]);
        expect(result.unopened).to.eql([]);
        expect(result.disks.map(disk => disk.name)).to.eql(["one.dmk.gz"]);
    });

    it("reports a .gz file that isn't gzip data", async () => {
        const bytes = await makeImageBytes();
        const result = await openFiles([{file: new File([bytes as BlobPart], "bad.dmk.gz")}]);
        expect(result.disks).to.eql([]);
        expect(result.unopened.length).to.equal(1);
        expect(result.unopened[0].message).to.contain("gzip");
    });

    it("returns a file that isn't a disk, with its contents", async () => {
        const result = await openFiles([{file: textFile("notes.txt", "Just some notes.\n")}]);
        expect(result.disks).to.eql([]);
        expect(result.unopened.length).to.equal(1);
        expect(result.unopened[0].name).to.equal("notes.txt");
        expect(result.unopened[0].message).to.be.a("string").and.not.equal("");
        expect(await result.unopened[0].file.text()).to.equal("Just some notes.\n");
    });
});

describe("OpenDisk and DiskStore", () => {
    it("passes on the session's changes", async () => {
        const disk = await makeBlankDisk();
        let count = 0;
        disk.onChange(() => count++);
        disk.session.markSaved();
        expect(count).to.equal(1);
        disk.setFile("other.dmk", undefined);
        expect(count).to.equal(2);
        expect(disk.name).to.equal("other.dmk");
    });

    it("tells the store's listeners about added, removed and changed disks", async () => {
        const store = new DiskStore();
        const events: string[] = [];
        store.onAdded(disk => events.push("added " + disk.name));
        store.onRemoved(disk => events.push("removed " + disk.name));
        store.onChanged(disk => events.push("changed " + disk.name));

        const disk: OpenDisk = await makeBlankDisk();
        store.add(disk);
        store.add(disk);
        expect(store.list()).to.eql([disk]);
        disk.session.markSaved();
        expect(store.remove(disk.id)).to.equal(true);
        expect(store.remove(disk)).to.equal(false);
        // Once removed, a disk no longer reaches the store.
        disk.session.markSaved();

        expect(events).to.eql(["added untitled.dmk", "changed untitled.dmk", "removed untitled.dmk"]);
        expect(store.list()).to.eql([]);
    });
});
