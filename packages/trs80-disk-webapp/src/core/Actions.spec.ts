import fs from "fs";
import zlib from "zlib";
import {BasicDialect, Mnfs, MnfsAttribute, type MnfsEntry, TrsdosProtectionLevel} from "trs80-base";
import {createHardDisk, DiskSession} from "trs80-disk";
import {describe, expect, it} from "vitest";
import {
    addPlanned, attrib, choosePartition, format, formatDryRun, formatMnfs, formatMnfsDryRun, goToHistoryPosition, kill, label, makeFolders, moveItems, planAddFiles,
    protect, redo, removeFolders, rename, repair, repairDryRun, revert, trim, trimDryRun, undo, unkill,
} from "./Actions.js";
import {FileKind, filterRows, getFileRows} from "./FileRows.js";
import {planExtraction} from "./Extracting.js";
import {TEMPLATES} from "./Templates.js";
import {makeBlankDisk, makeDiskWithFiles, textFile} from "./TestHelpers.js";
import {TrsdosFormatDos} from "trs80-base";

/**
 * The names of the files on the disk, as it shows them.
 */
function names(session: DiskSession): string[] {
    return getFileRows(session, false).map(row => row.fullName);
}

/** The add options with nothing special. */
const PLAIN_ADD = {ascii: false, binary: false, text: false, system: false, invisible: false, overwrite: false};

describe("Actions", () => {
    it("kills files, and undoes and redoes it", async () => {
        const disk = await makeDiskWithFiles();
        const session = disk.session;
        const {commandLine, result} = await kill(session, ["HELLO/BAS"]);
        expect(commandLine).to.equal("kill HELLO/BAS");
        expect(result).to.eql(["HELLO/BAS"]);
        expect(names(session)).to.eql(["PROG/CMD"]);

        expect(undo(session).commandLine).to.equal("undo");
        expect(names(session)).to.eql(["HELLO/BAS", "PROG/CMD"]);
        expect(redo(session).result.labels).to.eql(["kill HELLO/BAS"]);
        expect(names(session)).to.eql(["PROG/CMD"]);
    });

    it("undeletes a killed file, and undoes it", async () => {
        const disk = await makeDiskWithFiles();
        const session = disk.session;
        const original = getFileRows(session, false)[0].bytes;
        await kill(session, ["HELLO/BAS"]);
        const deleted = getFileRows(session, false, true).find(row => row.deleted !== undefined)!;
        expect(names(session)).to.eql(["PROG/CMD"]);

        const {commandLine, result} = await unkill(session, [deleted.deleted!.unkillPattern]);
        expect(commandLine).to.equal("unkill HELLO/BAS");
        expect(result.restored).to.eql(["HELLO/BAS"]);
        expect(names(session).sort()).to.eql(["HELLO/BAS", "PROG/CMD"]);
        const restored = getFileRows(session, false, true);
        expect(restored.every(row => row.deleted === undefined)).to.equal(true);
        expect(Array.from(restored.find(row => row.fullName === "HELLO/BAS")!.bytes)).to.eql(Array.from(original));

        undo(session);
        expect(names(session)).to.eql(["PROG/CMD"]);
        expect(getFileRows(session, false, true).filter(row => row.deleted !== undefined).length).to.equal(1);
    });

    it("marks a deleted file that shares a live file's name when extracting both", async () => {
        const disk = await makeDiskWithFiles();
        const session = disk.session;
        await kill(session, ["HELLO/BAS"]);
        await rename(session, "PROG/CMD", "HELLO/BAS");
        const rows = getFileRows(session, false, true);
        expect(rows.length).to.equal(2);
        expect(planExtraction(rows).map(file => file.path.join("/"))).to.eql(["HELLO.BAS", "HELLO.BAS [DELETED]"]);
    });

    it("renames a file", async () => {
        const disk = await makeDiskWithFiles();
        const {commandLine} = await rename(disk.session, "HELLO/BAS", "BYE/BAS");
        expect(commandLine).to.equal("rename HELLO/BAS BYE/BAS");
        expect(names(disk.session)).to.eql(["BYE/BAS", "PROG/CMD"]);
        undo(disk.session);
        expect(names(disk.session)).to.eql(["HELLO/BAS", "PROG/CMD"]);
    });

    it("changes attributes", async () => {
        const disk = await makeDiskWithFiles();
        const {commandLine, result} = await attrib(disk.session, ["PROG/CMD"], {invisible: true, protect: "EXEC"});
        expect(commandLine).to.equal("attrib PROG/CMD --invisible --protect EXEC");
        expect(result.files).to.eql(["PROG/CMD"]);
        const prog = getFileRows(disk.session, false).find(row => row.fullName === "PROG/CMD");
        expect(prog?.attributes?.invisible).to.equal(true);
        expect(prog?.attributes?.protectionLevel).to.equal(TrsdosProtectionLevel.EXEC);

        undo(disk.session);
        const after = getFileRows(disk.session, false).find(row => row.fullName === "PROG/CMD");
        expect(after?.attributes?.invisible).to.equal(false);
    });

    it("changes the label", async () => {
        const disk = await makeDiskWithFiles();
        const {commandLine, result} = await label(disk.session, {name: "NEWNAME"});
        expect(commandLine).to.equal("label --name NEWNAME");
        expect(result.name).to.equal("NEWNAME");
        undo(disk.session);
    });

    it("sets and clears write protection", async () => {
        const disk = await makeDiskWithFiles();
        const on = await protect(disk.session, true);
        expect(on.commandLine).to.equal("protect on");
        expect(on.result).to.equal(true);
        const before = disk.session.getHistory().entries.length;
        expect(before).to.be.greaterThan(0);
        undo(disk.session);
        expect(disk.session.getHistory().entries.length).to.equal(before);
        const off = await protect(disk.session, false);
        expect(off.commandLine).to.equal("protect off");
        expect(off.result).to.equal(false);
    });

    it("repairs, with a dry run that changes nothing", async () => {
        const disk = await makeDiskWithFiles();
        const options = {freeUnclaimed: true, fixProgramSizes: false, markMissingUsed: false};
        const positionBefore = disk.session.getHistory().position;
        const dry = repairDryRun(disk.session, options);
        expect(dry.commandLine).to.equal("repair --free-unclaimed");
        expect(dry.result.repaired).to.be.an("object");
        expect(disk.session.getHistory().position).to.equal(positionBefore);

        const real = await repair(disk.session, options);
        expect(real.commandLine).to.equal("repair --free-unclaimed");
        expect(real.result.damagedBefore).to.equal(false);
    });

    it("trims, with a dry run that changes nothing", async () => {
        const disk = await makeDiskWithFiles();
        const request = {cylinders: undefined, dropSide: false, force: false};
        const binaryBefore = new Uint8Array(disk.session.image.binary);
        const dry = trimDryRun(disk.session, request);
        expect(dry.commandLine).to.equal("trim");
        expect(dry.result).to.be.an("object");
        expect(new Uint8Array(disk.session.image.binary)).to.eql(binaryBefore);

        const real = await trim(disk.session, request);
        expect(real.commandLine).to.equal("trim");
        expect(real.result).to.be.an("object");
        expect(names(disk.session)).to.eql(["HELLO/BAS", "PROG/CMD"]);
    });

    it("formats, and takes it back", async () => {
        const disk = await makeDiskWithFiles();
        const request = {
            format: {dos: TrsdosFormatDos.LDOS_5_3, cylinders: undefined, sides: undefined, density: undefined,
                model: undefined, name: "EMPTY", date: new Date(1990, 0, 2)},
            force: true,
        };
        const {commandLine} = await format(disk.session, request);
        expect(commandLine).to.equal("format ldos-5.3 --name EMPTY --date 1990-01-02 --force");
        expect(names(disk.session)).to.eql([]);
        undo(disk.session);
        expect(names(disk.session)).to.eql(["HELLO/BAS", "PROG/CMD"]);
    });

    it("tries a format on a copy, and says what the engine would refuse", async () => {
        const disk = await makeDiskWithFiles();
        const request = {format: {dos: TrsdosFormatDos.LDOS_5_3, cylinders: undefined, sides: undefined,
            density: undefined, model: undefined, name: undefined, date: undefined}, force: true};

        // With force the dry run succeeds and changes nothing.
        const {commandLine} = formatDryRun(disk.session, request);
        expect(commandLine).to.equal("format ldos-5.3 --force");
        expect(names(disk.session)).to.eql(["HELLO/BAS", "PROG/CMD"]);
        expect(disk.session.getHistory().entries.length).to.equal(1);

        // Without it, the disk's files stop the format, as they would for the real one.
        let message = "";
        try {
            formatDryRun(disk.session, {...request, force: false});
        } catch (e: any) {
            expect(e.name).to.equal("DiskError");
            message = e.message;
        }
        expect(message).to.contain("would erase 2 files");
        expect(names(disk.session)).to.eql(["HELLO/BAS", "PROG/CMD"]);
    });

    it("reverts to the saved disk, and goes to a history position", async () => {
        const disk = await makeDiskWithFiles();
        const session = disk.session;
        session.markSaved();
        await kill(session, ["HELLO/BAS"]);
        await kill(session, ["PROG/CMD"]);
        expect(names(session)).to.eql([]);

        const back = goToHistoryPosition(session, session.getHistory().position - 2);
        expect(back.commandLine).to.equal("undo : undo");
        expect(back.result.labels).to.eql(["kill PROG/CMD", "kill HELLO/BAS"]);
        expect(names(session)).to.eql(["HELLO/BAS", "PROG/CMD"]);

        const forward = goToHistoryPosition(session, session.getHistory().position + 1);
        expect(forward.commandLine).to.equal("redo");
        expect(names(session)).to.eql(["PROG/CMD"]);

        const reverted = revert(session);
        expect(reverted.commandLine).to.equal("revert");
        expect(reverted.result).to.equal(true);
        expect(names(session)).to.eql(["HELLO/BAS", "PROG/CMD"]);
        expect(revert(session).result).to.equal(false);
    });

    it("reverts by moving through the history while the saved disk is in it", async () => {
        const disk = await makeDiskWithFiles();
        const session = disk.session;
        session.markSaved();
        const savedPosition = session.getHistory().position;
        await kill(session, ["HELLO/BAS"]);
        await kill(session, ["PROG/CMD"]);
        const entries = session.getHistory().entries;

        // Back: the two kills are undone, and stay as redos.
        expect(revert(session).result).to.equal(true);
        expect(names(session)).to.eql(["HELLO/BAS", "PROG/CMD"]);
        expect(session.hasChanges()).to.equal(false);
        expect(session.getHistory().entries).to.eql(entries);
        expect(session.getHistory().position).to.equal(savedPosition);
        expect(undo(session).result.labels.length).to.be.greaterThan(0);

        // Forward: saved after the kills, then undone past them.
        const disk2 = await makeDiskWithFiles();
        const session2 = disk2.session;
        await kill(session2, ["HELLO/BAS"]);
        await kill(session2, ["PROG/CMD"]);
        session2.markSaved();
        const entries2 = session2.getHistory().entries;
        const savedPosition2 = session2.getHistory().position;
        goToHistoryPosition(session2, savedPosition2 - 2);
        expect(revert(session2).result).to.equal(true);
        expect(names(session2)).to.eql([]);
        expect(session2.hasChanges()).to.equal(false);
        expect(session2.getHistory().entries).to.eql(entries2);
        expect(session2.getHistory().position).to.equal(savedPosition2);
    });

    it("reverts with a new history entry when the saved disk has left the history", async () => {
        const disk = await makeDiskWithFiles();
        const session = disk.session;
        await kill(session, ["HELLO/BAS"]);
        session.markSaved();
        undo(session);
        await kill(session, ["PROG/CMD"]);
        const length = session.getHistory().entries.length;

        expect(revert(session).result).to.equal(true);
        expect(names(session)).to.eql(["PROG/CMD"]);
        expect(session.hasChanges()).to.equal(false);
        expect(session.getHistory().entries.length).to.equal(length + 1);
        expect(session.getHistory().entries[length]).to.equal("revert");
    });

    it("throws the engine's errors", async () => {
        const disk = await makeDiskWithFiles();
        let message = "";
        try {
            await kill(disk.session, ["NOPE/BAS"]);
        } catch (e: any) {
            expect(e.name).to.equal("DiskError");
            message = e.message;
        }
        expect(message).to.contain("NOPE/BAS");
        expect(disk.session.getHistory().entries.length).to.equal(1);
    });
});

describe("choosePartition", () => {
    /**
     * Make a hard disk session with two LDOS partitions.
     */
    function makeHardDisk(): DiskSession {
        const session = DiskSession.fromBinary("test.hdv", undefined, {templates: TEMPLATES});
        createHardDisk(session, {dos: TrsdosFormatDos.LDOS_5_3, heads: 2, cylinders: 200, partitions: 2, model: undefined,
            name: undefined, date: undefined, force: false});
        return session;
    }

    it("chooses a partition, with the command line and no history entry", () => {
        const session = makeHardDisk();
        expect(session.getPartitions().length).to.equal(2);
        const {commandLine} = choosePartition(session, 2);
        expect(commandLine).to.equal("partition 2");
        expect(session.selectedPartitionNumber).to.equal(2);
        expect(session.getHistory().entries).to.eql([]);
    });

    it("refuses a partition that isn't there, and a floppy", async () => {
        const session = makeHardDisk();
        expect(() => choosePartition(session, 3)).to.throw("There is no partition 3");
        const floppy = await makeBlankDisk();
        expect(() => choosePartition(floppy.session, 1)).to.throw("floppy");
    });
});

describe("planAddFiles and addPlanned", () => {
    it("plans from File objects", async () => {
        const disk = await makeBlankDisk();
        const plan = await planAddFiles(disk.session, [textFile("notes.txt", "hi\n"), textFile("a.bas", "10 END\n")],
            {...PLAIN_ADD, basic: BasicDialect.MODEL_4});
        expect(plan.map(item => item.name)).to.eql(["NOTES/TXT", "A/BAS"]);
        expect(plan.every(item => item.problem === undefined)).to.equal(true);
        expect(plan[0].source.label).to.equal("notes.txt");
        expect(plan[0].conversionMessages).to.eql(["Converted line endings of notes.txt."]);
        expect(plan[0].plannedConversionMessages).to.eql(["Converts line endings of notes.txt."]);
        expect(plan[1].conversionMessages.length).to.be.greaterThan(0);
        // Planning changes nothing.
        expect(names(disk.session)).to.eql([]);
    });

    it("adds as one undoable step, with the command line", async () => {
        const disk = await makeBlankDisk();
        const options = {...PLAIN_ADD, system: true};
        const plan = await planAddFiles(disk.session, [textFile("notes.txt", "hi\n")], options);
        const {commandLine, result} = await addPlanned(disk.session, plan, options);
        expect(commandLine).to.equal("add notes.txt --system");
        expect(result.files.map(file => file.name)).to.eql(["NOTES/TXT"]);
        expect(getFileRows(disk.session, true).map(row => row.fullName)).to.contain("NOTES/TXT");
        expect(disk.session.getHistory().entries).to.eql(["add notes.txt --system"]);
        undo(disk.session);
        expect(names(disk.session)).to.eql([]);
    });

    it("reports an existing file, and replaces it with overwrite", async () => {
        const disk = await makeDiskWithFiles();
        const plan = await planAddFiles(disk.session, [textFile("hello.bas", "10 END\n")], PLAIN_ADD);
        expect(plan[0].existingName).to.equal("HELLO/BAS");
        let failed = false;
        try {
            await addPlanned(disk.session, plan, PLAIN_ADD);
        } catch (e: any) {
            failed = true;
            expect(e.message).to.contain("already on the disk");
        }
        expect(failed).to.equal(true);

        const overwrite = {...PLAIN_ADD, overwrite: true};
        const replan = await planAddFiles(disk.session, [textFile("hello.bas", "10 END\n")], overwrite);
        const {result} = await addPlanned(disk.session, replan, overwrite);
        expect(result.files[0].replaced).to.equal(true);
    });

    it("gives each file its own date with useFileDates, one add per day", async () => {
        const disk = await makeBlankDisk();
        const options = {...PLAIN_ADD, useFileDates: true};
        const files = [
            textFile("a.txt", "a\n", new Date(1999, 2, 4, 12).getTime()),
            textFile("b.txt", "b\n", new Date(2005, 6, 8, 12).getTime()),
            textFile("c.txt", "c\n", new Date(1999, 2, 4, 18).getTime()),
        ];
        const plan = await planAddFiles(disk.session, files, options);
        const {commandLine, result} = await addPlanned(disk.session, plan, options);
        expect(commandLine).to.equal("add a.txt c.txt --date 1999-03-04 : add b.txt --date 2005-07-08");
        expect(result.files.length).to.equal(3);

        const rows = getFileRows(disk.session, false);
        const yearOf = (name: string): number | undefined => rows.find(row => row.fullName === name)?.date?.getFullYear();
        expect(yearOf("A/TXT")).to.equal(1999);
        expect(yearOf("B/TXT")).to.equal(2005);
        expect(yearOf("C/TXT")).to.equal(1999);
        // One undoable step for all of it.
        expect(disk.session.getHistory().entries.length).to.equal(1);
        undo(disk.session);
        expect(names(disk.session)).to.eql([]);
    });

    it("uses one date for every file when it's given", async () => {
        const disk = await makeBlankDisk();
        const options = {...PLAIN_ADD, useFileDates: true, date: new Date(1985, 11, 25)};
        const plan = await planAddFiles(disk.session, [textFile("a.txt", "a\n"), textFile("b.txt", "b\n")], options);
        const {commandLine} = await addPlanned(disk.session, plan, options);
        expect(commandLine).to.equal("add a.txt b.txt --date 1985-12-25");
    });
});

describe("planExtraction", () => {
    it("names files as extract does", async () => {
        const disk = await makeDiskWithFiles();
        const rows = getFileRows(disk.session, false);
        const extra = [rows[0], rows[0], rows[1]];
        const plain = planExtraction(extra);
        expect(plain.map(file => file.path.join("/"))).to.eql(["HELLO.BAS", "HELLO.BAS (2)", "PROG.CMD"]);
        const lower = planExtraction(rows, {lowercase: true});
        expect(lower.map(file => file.path.join("/"))).to.eql(["hello.bas", "prog.cmd"]);
        expect(lower[1].bytes.length).to.equal(11);
    });

    it("changes an MNFS disk: folders, adding with paths and file times, renaming, and deleting", async () => {
        const url = new URL("../../../trs80-base/testdata/mnfs/fixtures/empty/empty-720.dmk.gz", import.meta.url);
        const binary = new Uint8Array(zlib.gunzipSync(fs.readFileSync(url)));
        const session = DiskSession.fromBinary("mnfs.dmk", binary);
        expect(session.getReadOnlyReason()).to.equal(undefined);

        expect((await makeFolders(session, ["DOCS", "DOCS/OLD"])).commandLine).to.equal("mkdir DOCS DOCS/OLD");
        const options = {...PLAIN_ADD, as: "DOCS/Letter.txt"};
        const plan = await planAddFiles(session, [textFile("letter.txt", "one\ntwo\n")], options);
        expect(plan[0].problem).to.equal(undefined);
        expect(plan[0].name).to.equal("DOCS/Letter.txt");
        await addPlanned(session, plan, options);
        expect(names(session)).to.eql(["DOCS/Letter.txt"]);

        // The file keeps the time that the browser gave, in UTC, and its bytes as they are.
        const mnfs = session.fileSystem as Mnfs;
        expect(mnfs.entries.find(entry => entry.path === "/DOCS/Letter.txt")!.modified.value).to.equal("2001-06-15T12:00:00Z");
        expect(new TextDecoder().decode(getFileRows(session, false)[0].bytes)).to.equal("one\ntwo\n");

        expect((await rename(session, "DOCS/Letter.txt", "Note.txt")).result.newName).to.equal("DOCS/Note.txt");
        await removeFolders(session, ["docs/old"]);
        expect((await kill(session, ["DOCS/Note.txt"])).result).to.eql(["DOCS/Note.txt"]);
        expect(names(session)).to.eql([]);

        undo(session);
        expect(names(session)).to.eql(["DOCS/Note.txt"]);
    });
});

/**
 * A session on an empty MNFS volume, made from the package's fixture.
 */
function makeMnfsSession(): DiskSession {
    const url = new URL("../../../trs80-base/testdata/mnfs/fixtures/empty/empty-720.dmk.gz", import.meta.url);
    return DiskSession.fromBinary("mnfs.dmk", new Uint8Array(zlib.gunzipSync(fs.readFileSync(url))));
}

describe("MNFS moving and adding into folders", () => {
    /**
     * An MNFS session with A and B folders, A/SUB, and files A/ONE.TXT, A/TWO.TXT, and B/ONE.TXT.
     */
    async function makeTree(): Promise<DiskSession> {
        const session = makeMnfsSession();
        await makeFolders(session, ["A", "A/SUB", "B"]);
        const files = ["A/ONE.TXT", "A/TWO.TXT", "B/ONE.TXT"];
        for (const path of files) {
            const options = {...PLAIN_ADD, as: path};
            await addPlanned(session, await planAddFiles(session, [textFile("x.txt", path + "\n")], options), options);
        }
        return session;
    }

    /** The full names of all the rows, folders included, sorted. */
    function allNames(session: DiskSession): string[] {
        return getFileRows(session, true, false, true).map(row => row.fullName).sort();
    }

    it("moves several items into a folder as one undoable step, and to the top level", async () => {
        const session = await makeTree();
        const before = allNames(session);

        const moved = await moveItems(session, ["A/TWO.TXT", "A/SUB/"], "B");
        expect(moved.commandLine).to.equal("rename A/TWO.TXT A/SUB B");
        expect(moved.result).to.eql([{oldName: "A/TWO.TXT", newName: "B/TWO.TXT"}, {oldName: "A/SUB", newName: "B/SUB"}]);
        expect(allNames(session)).to.eql(["A/", "A/ONE.TXT", "B/", "B/ONE.TXT", "B/SUB/", "B/TWO.TXT"]);

        undo(session);
        expect(allNames(session)).to.eql(before);
        redo(session);

        const toTop = await moveItems(session, ["B/TWO.TXT"], "");
        expect(toTop.commandLine).to.equal("rename B/TWO.TXT /");
        expect(allNames(session)).to.eql(["A/", "A/ONE.TXT", "B/", "B/ONE.TXT", "B/SUB/", "TWO.TXT"]);
        // Both moves are separate undo steps.
        undo(session);
        expect(allNames(session)).to.contain("B/TWO.TXT");
    });

    it("refuses a move that can't be done, and changes nothing", async () => {
        const session = await makeTree();
        const before = allNames(session);

        // B already has an ONE.TXT.
        let error = "";
        try {
            await moveItems(session, ["A/TWO.TXT", "A/ONE.TXT"], "B");
        } catch (e: any) {
            error = e.message;
        }
        expect(error).to.contain("ONE.TXT");
        expect(allNames(session)).to.eql(before);

        // A folder can't go into itself or below itself.
        error = "";
        try {
            await moveItems(session, ["A"], "A/SUB");
        } catch (e: any) {
            error = e.message;
        }
        expect(error).to.contain("itself");
        expect(allNames(session)).to.eql(before);

        // The target must be a folder that exists.
        error = "";
        try {
            await moveItems(session, ["A/ONE.TXT"], "NOPE");
        } catch (e: any) {
            error = e.message;
        }
        expect(error).to.contain("NOPE");
        expect(allNames(session)).to.eql(before);
    });

    it("adds files into a folder, with the command line saying so", async () => {
        const session = await makeTree();
        const options = {...PLAIN_ADD, into: "A/SUB"};
        const plan = await planAddFiles(session, [textFile("a.txt", "a"), textFile("b.txt", "b")], options);
        expect(plan.map(item => item.name)).to.eql(["A/SUB/a.txt", "A/SUB/b.txt"]);

        const added = await addPlanned(session, plan, options);
        expect(added.commandLine).to.equal("add a.txt b.txt --into A/SUB");
        expect(allNames(session)).to.contain("A/SUB/a.txt");
        expect(allNames(session)).to.contain("A/SUB/b.txt");
        undo(session);
        expect(allNames(session)).not.to.contain("A/SUB/a.txt");

        // The folder must exist.
        const missing = await planAddFiles(session, [textFile("a.txt", "a")], {...PLAIN_ADD, into: "NOPE"});
        expect(missing[0].problem).to.contain("NOPE");
    });
});

describe("MNFS folders, attributes, and format", () => {
    it("shows every folder as a row, which filters and removals treat as folders", async () => {
        const session = makeMnfsSession();
        await makeFolders(session, ["DOCS", "DOCS/OLD", "EMPTY"]);
        const options = {...PLAIN_ADD, as: "DOCS/Letter.txt"};
        await addPlanned(session, await planAddFiles(session, [textFile("letter.txt", "hi\n")], options), options);

        // Every folder has a row, whether it holds anything or not.
        const rows = getFileRows(session, true, false, true);
        expect(rows.map(row => row.fullName).sort()).to.eql(["DOCS/", "DOCS/Letter.txt", "DOCS/OLD/", "EMPTY/"]);
        expect(rows.find(row => row.fullName === "DOCS/")!.folderContents).to.eql({items: 2, files: 1, folders: 1});
        expect(rows.find(row => row.fullName === "DOCS/OLD/")!.parentPath).to.equal("DOCS");
        expect(rows.find(row => row.fullName === "DOCS/Letter.txt")!.parentPath).to.equal("DOCS");
        expect(rows.find(row => row.fullName === "EMPTY/")!.parentPath).to.equal("");
        expect(getFileRows(session, true).map(row => row.fullName)).to.eql(["DOCS/Letter.txt"]);

        const folder = rows.find(row => row.fullName === "EMPTY/")!;
        expect(folder.isFolder).to.equal(true);
        expect(folder.kind).to.equal(FileKind.FOLDER);
        expect(folder.size).to.equal(0);
        expect(folder.bytes.length).to.equal(0);
        expect(rows.find(row => row.fullName === "DOCS/Letter.txt")!.isFolder).to.equal(false);

        // A filter for files leaves the folders out, and a name finds one.
        expect(filterRows(rows, "*.TXT").map(row => row.fullName)).to.eql(["DOCS/Letter.txt"]);
        expect(filterRows(rows, "empty").map(row => row.fullName)).to.eql(["EMPTY/"]);

        // Extracting plans a folder as a path with no bytes.
        const planned = planExtraction(rows).find(file => file.row.isFolder && file.path[0] === "EMPTY")!;
        expect(planned.path).to.eql(["EMPTY"]);
        expect(planned.isFolder).to.equal(true);
        expect(planned.bytes.length).to.equal(0);
    });

    it("removes folders, deepest first, and renames one", async () => {
        const session = makeMnfsSession();
        await makeFolders(session, ["A", "A/B", "C"]);
        // A and A/B hold no file, so both are rows, and A can go only after A/B.
        const before = getFileRows(session, true, false, true).map(row => row.fullName);
        expect(before).to.eql(["A/", "A/B/", "C/"]);

        const renamed = await rename(session, "C/", "D");
        expect(renamed.result).to.eql({oldName: "C", newName: "D"});
        expect(getFileRows(session, true, false, true).map(row => row.fullName)).to.eql(["A/", "A/B/", "D/"]);

        const removed = await removeFolders(session, ["A/", "A/B/"]);
        expect(removed.commandLine).to.equal("rmdir A/B/ A/");
        expect(removed.result).to.eql(["A/B", "A"]);
        expect(getFileRows(session, true, false, true).map(row => row.fullName)).to.eql(["D/"]);

        undo(session);
        expect(getFileRows(session, true, false, true).map(row => row.fullName)).to.eql(["A/", "A/B/", "D/"]);
    });

    it("changes read-only, system, and hidden on a file", async () => {
        const session = makeMnfsSession();
        const options = {...PLAIN_ADD, as: "Letter.txt"};
        await addPlanned(session, await planAddFiles(session, [textFile("letter.txt", "hi\n")], options), options);

        const changed = await attrib(session, ["Letter.txt"], {readOnly: true, system: true, invisible: true});
        expect(changed.commandLine).to.equal("attrib Letter.txt --invisible --system --read-only");
        const row = getFileRows(session, true)[0];
        const bits = (row.entry as MnfsEntry).attributes;
        expect(bits & MnfsAttribute.READ_ONLY).to.equal(MnfsAttribute.READ_ONLY);
        expect(row.isSystem).to.equal(true);
        expect(row.isHidden).to.equal(true);

        await attrib(session, ["Letter.txt"], {readOnly: false, system: false, invisible: false});
        const after = getFileRows(session, true)[0];
        expect((after.entry as MnfsEntry).attributes & (MnfsAttribute.READ_ONLY | MnfsAttribute.SYSTEM |
            MnfsAttribute.HIDDEN)).to.equal(0);
        expect(after.isHidden).to.equal(false);
    });

    it("formats an MNFS disk as MNFS, keeping its shape unless told otherwise", async () => {
        const session = makeMnfsSession();
        await makeFolders(session, ["DOCS"]);
        const oldMnfs = session.fileSystem as Mnfs;
        const oldLabel = oldMnfs.superblock.label;

        // The dry run checks the format on a copy.
        const dry = formatMnfsDryRun(session, {
            sides: undefined, cylinders: undefined, density: undefined, label: undefined, date: undefined,
            clusterSize: undefined, force: true,
        });
        expect(dry.commandLine).to.equal("format mnfs --force");
        expect((session.fileSystem as Mnfs).entries.length).to.equal(1);

        const made = await formatMnfs(session, {
            sides: undefined, cylinders: undefined, density: undefined, label: "Fresh", date: undefined,
            clusterSize: 1024, force: true,
        });
        expect(made.commandLine).to.equal("format mnfs --name Fresh --force --cluster-size 1024");
        const mnfs = session.fileSystem as Mnfs;
        expect(mnfs).to.be.instanceOf(Mnfs);
        expect(mnfs.superblock.label).to.equal("Fresh");
        expect(256 << mnfs.superblock.clusterLog2).to.equal(1024);
        expect(mnfs.entries.length).to.equal(0);

        // Undo brings the old disk back.
        undo(session);
        expect((session.fileSystem as Mnfs).superblock.label).to.equal(oldLabel);
        expect((session.fileSystem as Mnfs).entries.length).to.equal(1);
    });
});
