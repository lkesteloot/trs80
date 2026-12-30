import fs from "fs";
import {TrsdosFormatDos} from "trs80-base";
import {createHardDisk, DiskSession, DiskWritePurpose, killFiles} from "trs80-disk";
import {beforeEach, describe, expect, it, vi} from "vitest";
import {undo} from "./Actions.js";
import {boot, bootBlocker, describeBoot} from "./Booting.js";
import type {EmulatorRequest} from "./EmulatorPanel.js";
import {getFileRows} from "./FileRows.js";
import {OpenDisk} from "./OpenDisk.js";
import {ensureSystemDisk, TEMPLATES} from "./Templates.js";
import {makeBlankDisk, makeDiskWithFiles} from "./TestHelpers.js";

/** What the mocked emulator does while its panel is "open", set by each test. */
let runMachine: (request: EmulatorRequest) => void = () => {};

// The real panel needs a browser; this one runs the test's machine and closes at once.
vi.mock("./EmulatorPanel.js", () => ({
    runEmulator: async (request: EmulatorRequest): Promise<void> => runMachine(request),
}));

/**
 * Make an open hard disk with one LDOS partition.
 */
function makeHardDisk(): OpenDisk {
    const session = DiskSession.fromBinary("hard.hdv", undefined, {templates: TEMPLATES});
    createHardDisk(session, {dos: TrsdosFormatDos.LDOS_5_3, heads: 2, cylinders: 200, partitions: 1, model: undefined,
        name: undefined, date: undefined, force: false});
    return new OpenDisk(session, "hard.hdv");
}

/**
 * The names of the files on the disk, as it shows them.
 */
function names(session: DiskSession): string[] {
    return getFileRows(session, false).map(row => row.fullName);
}

describe("boot", () => {
    beforeEach(() => {
        runMachine = () => {};
    });

    it("records the DOS's writes as one change, which undo takes back", async () => {
        const disk = await makeDiskWithFiles();
        const session = disk.session;
        const historyLength = session.getHistory().entries.length;
        runMachine = request => {
            expect(request.booted).to.equal(session.floppy);
            expect(request.otherFloppies).to.eql([]);
            request.onSettings(request.choice.model, false);
            // The "DOS" deletes a file, writing to the floppy in place.
            killFiles(session, ["HELLO/BAS"]);
        };

        const {commandLine, result} = await boot(disk, []);
        expect(commandLine).to.equal("boot");
        expect(result.writeCount).to.be.greaterThan(0);
        expect(names(session)).to.eql(["PROG/CMD"]);
        expect(session.getHistory().entries).to.have.length(historyLength + 1);
        expect(session.getHistory().entries.at(-1)).to.equal("boot");
        expect(describeBoot(result).at(-1)).to.contain("which Undo takes back");

        undo(session);
        expect(names(session)).to.eql(["HELLO/BAS", "PROG/CMD"]);
    });

    it("records nothing if the DOS didn't write", async () => {
        const disk = await makeDiskWithFiles();
        const historyLength = disk.session.getHistory().entries.length;
        const {result} = await boot(disk, []);
        expect(result.writeCount).to.equal(0);
        expect(disk.session.getHistory().entries).to.have.length(historyLength);
        expect(describeBoot(result).at(-1)).to.equal("The DOS didn't change the disk.");
    });

    it("labels the change with the model and write protection that the panel was set to", async () => {
        const disk = await makeDiskWithFiles();
        const session = disk.session;
        runMachine = request => {
            request.onSettings(4, false);
            killFiles(session, ["HELLO/BAS"]);
        };
        expect((await boot(disk, [])).commandLine).to.equal("boot --model 4");
        expect(session.getHistory().entries.at(-1)).to.equal("boot --model 4");

        runMachine = request => request.onSettings(request.choice.model, true);
        expect((await boot(disk, [])).commandLine).to.equal("boot --write-protected");
    });

    it("puts the other open floppies in drives 1 to 3, where the DOS can write to them", async () => {
        const disk = await makeDiskWithFiles();
        const others = [await makeBlankDisk(), await makeBlankDisk(), await makeBlankDisk(), await makeBlankDisk()];
        const hard = makeHardDisk();
        runMachine = request => {
            expect(request.booted).to.equal(disk.session.floppy);
            expect(request.otherFloppies).to.have.length(3);
            expect(request.otherFloppies.every(floppy => !floppy.isWriteProtected())).to.equal(true);
        };

        const {result} = await boot(disk, [disk, hard, ...others]);
        expect(result.otherDrives).to.have.length(3);
        expect(result.hardDrives).to.eql(["hard.hdv"]);
        expect(result.changedOthers).to.eql([]);
    });

    it("lets the DOS write to the other floppies, as a change in each one's own history", async () => {
        const [disk, changed, unchanged] =
            [await makeDiskWithFiles(), await makeDiskWithFiles(), await makeDiskWithFiles()];
        const hard = makeHardDisk();
        const disks = [disk, changed, unchanged, hard];
        const lengthsBefore = disks.map(openDisk => openDisk.session.getHistory().entries.length);
        const unchangedFileSystem = unchanged.session.fileSystem;
        runMachine = () => {
            // The "DOS" deletes a file from one of them, and writes one to the hard disk.
            killFiles(changed.session, ["HELLO/BAS"]);
            hard.session.changeTrsdos(DiskWritePurpose.CHANGE, writer => {
                writer.addFile({name: "HELLO", extension: "BAS"}, new Uint8Array(100), {});
            });
        };

        const {result} = await boot(disk, [unchanged, hard, changed]);
        expect(result.writeCount).to.equal(0);
        expect(result.changedOthers).to.eql([changed.name, "hard.hdv"]);
        expect(describeBoot(result).at(-1)).to.equal(
            "The DOS changed " + changed.name + " and hard.hdv, which Undo on each of those disks takes back.");
        expect(disks.map((openDisk, index) => openDisk.session.getHistory().entries.length - lengthsBefore[index]))
            .to.eql([0, 1, 0, 1]);
        expect(changed.session.getHistory().entries.at(-1)).to.equal("boot of " + disk.name);
        expect(names(changed.session)).to.eql(["PROG/CMD"]);
        expect(unchanged.session.fileSystem).to.equal(unchangedFileSystem);

        undo(changed.session);
        expect(names(changed.session)).to.eql(["HELLO/BAS", "PROG/CMD"]);
        // The hard disk's change is its own.
        expect(names(hard.session)).to.eql(["HELLO/BAS"]);
    });

    it("puts the open hard disks in the hard drives", async () => {
        const disk = await makeDiskWithFiles();
        const hard = makeHardDisk();
        runMachine = request => {
            expect(request.booted).to.equal(disk.session.floppy);
            expect(request.otherFloppies).to.eql([]);
            expect(request.otherHardDisks).to.eql([hard.session.hardDisk]);
            expect(request.otherHardDiskNames).to.eql(["hard.hdv"]);
        };

        const {result} = await boot(disk, [hard]);
        expect(describeBoot(result)).to.contain("Hard drive 0 held hard.hdv.");
        expect(describeBoot(result).at(-1)).to.equal("The DOS didn't change the disk.");
    });

    it("lets the DOS write to the other hard disks, as a change in each one's own history", async () => {
        const disk = await makeDiskWithFiles();
        const [changed, unchanged] = [makeHardDisk(), makeHardDisk()];
        const lengthOf = (openDisk: OpenDisk): number => openDisk.session.getHistory().entries.length;
        const [diskLength, changedLength, unchangedLength] = [disk, changed, unchanged].map(lengthOf);
        runMachine = () => {
            // The "DOS" writes a file to one of them.
            changed.session.changeTrsdos(DiskWritePurpose.CHANGE, writer => {
                writer.addFile({name: "HELLO", extension: "BAS"}, new Uint8Array(100), {});
            });
        };

        const {result} = await boot(disk, [changed, unchanged]);
        expect(result.writeCount).to.equal(0);
        expect(result.changedOthers).to.eql(["hard.hdv"]);
        expect(describeBoot(result).at(-2)).to.equal("The DOS didn't change the booted disk.");
        expect(describeBoot(result).at(-1)).to.equal("The DOS changed hard.hdv, which Undo on that disk takes back.");
        expect(lengthOf(disk)).to.equal(diskLength);
        expect(lengthOf(unchanged)).to.equal(unchangedLength);
        expect(lengthOf(changed)).to.equal(changedLength + 1);
        expect(changed.session.getHistory().entries.at(-1)).to.equal("boot of " + disk.name);
        expect(names(changed.session)).to.eql(["HELLO/BAS"]);

        undo(changed.session);
        expect(names(changed.session)).to.eql([]);
    });

    it("boots a hard disk that has a CONFIG/SYS, and puts the other disks after it", async () => {
        await ensureSystemDisk("ldos-5.3.1-model3", async name => new Uint8Array(fs.readFileSync(
            new URL("../../../trs80-disk/templates/" + name + ".dmk.gz", import.meta.url))));
        const hard = makeHardDisk();
        const session = hard.session;
        const addFile = (name: string, extension: string): void =>
            session.changeTrsdos(DiskWritePurpose.CHANGE, writer => {
                writer.addFile({name, extension}, new Uint8Array(100), {system: name === "CONFIG"});
            });
        addFile("CONFIG", "SYS");
        // The settings byte that says that the DOS loads it.
        const settings = new Uint8Array(session.hardDisk.readSector(0, 0, 2)!);
        settings[1] = 0;
        session.hardDisk.writeSector(0, 0, 2, settings);
        const floppy = await makeBlankDisk();
        const otherHard = makeHardDisk();
        runMachine = request => {
            expect(request.booted).to.equal(session.hardDisk);
            expect(request.otherFloppies).to.eql([floppy.session.floppy]);
            expect(request.otherHardDisks).to.eql([otherHard.session.hardDisk]);
            expect(request.choice.model).to.equal(3);
            request.onSettings(3, false);
            // The "DOS" writes a file.
            addFile("HELLO", "BAS");
        };

        expect(bootBlocker(hard)).to.equal(undefined);
        const {result} = await boot(hard, [hard, floppy, otherHard]);
        expect(describeBoot(result)).to.contain("Hard drive 1 held hard.hdv.");
        expect(result.writeCount).to.be.greaterThan(0);
        expect(names(session)).to.eql(["HELLO/BAS"]);
        undo(session);
        expect(names(session)).to.eql([]);
    });

    it("boots the disk that's there once the emulator has loaded", async () => {
        const disks = [await makeDiskWithFiles(), await makeDiskWithFiles()];
        for (const {session} of disks) {
            await session.runUndoable("kill HELLO/BAS", () => {
                killFiles(session, ["HELLO/BAS"]);
            });
        }
        let ran = false;
        runMachine = request => {
            ran = true;
            expect(request.booted).to.equal(disks[0].session.floppy);
            expect(request.otherFloppies[0]).to.equal(disks[1].session.floppy);
        };
        const floppies = disks.map(disk => disk.session.floppy);
        const booting = boot(disks[0], [disks[1]]);
        // The user undoes something on each before it has, which makes new floppies.
        disks.forEach(disk => undo(disk.session));
        disks.forEach((disk, i) => expect(disk.session.floppy).not.to.equal(floppies[i]));
        await booting;
        expect(ran).to.equal(true);
    });

    it("says why it can't boot a hard disk", async () => {
        const hard = makeHardDisk();
        expect(bootBlocker(hard)).to.contain("no CONFIG/SYS");
        await expect(boot(hard, [])).rejects.toThrow("no CONFIG/SYS");
    });
});
