import fs from "fs";
import path from "path";
import {fileURLToPath} from "url";
import {BasicDialect, decodeBasicProgram, TrsdosFormatDos, Trsdos, decodeFloppyFileSystem} from "trs80-base";
import {type BootModel, createHardDisk, type CreateHardDiskRequest, DiskSession} from "trs80-disk";
import {beforeEach, describe, expect, it, vi} from "vitest";
import {addPlanned, kill, planAddFiles} from "./Actions.js";
import type {ProgramRequest} from "./EmulatorPanel.js";
import {type FileRow, getFileRows} from "./FileRows.js";
import {OpenDisk} from "./OpenDisk.js";
import {newDisk} from "./Opening.js";
import {describeRun, isProgram, planRun, runBlocker, runProgram} from "./Running.js";
import {ensureSystemDisk, TEMPLATES} from "./Templates.js";
import {blankLdosRequest, cmdFile, makeDiskWithFiles, textFile} from "./TestHelpers.js";

/** The folder with the system disks, which a page would fetch. */
const TEMPLATES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../trs80-disk/templates");

/** The requests that the mocked emulator got. */
const requests: ProgramRequest[] = [];
/** What the mocked emulator does while its panel is "open", set by each test. */
let useMachine: (request: ProgramRequest) => void = () => {};

// The real panel needs a browser; this one keeps the request and closes at once.
vi.mock("./EmulatorPanel.js", () => ({
    runProgramInEmulator: async (request: ProgramRequest): Promise<void> => {
        requests.push(request);
        useMachine(request);
    },
}));

/**
 * Make a CMD program with one block at an address, which is also where it starts.
 */
function cmdFileAt(name: string, address: number): File {
    const low = address & 0xFF;
    const high = address >> 8;
    return new File([new Uint8Array([0x01, 0x05, low, high, 0x3E, 0x01, 0xC9, 0x02, 0x02, low, high])], name,
        {lastModified: Date.UTC(2001, 5, 15, 12)});
}

/**
 * Add host files to a disk as a page does.
 */
async function addTo(session: DiskSession, files: File[]): Promise<void> {
    const options = {ascii: false, binary: false, text: false, system: false, invisible: false, overwrite: false};
    await addPlanned(session, await planAddFiles(session, files, options), options);
}

/**
 * Load system disks from the engine's folder, so that the page's code doesn't fetch them.
 */
async function ensureTemplates(...names: string[]): Promise<void> {
    for (const name of names) {
        await ensureSystemDisk(name,
            async name => new Uint8Array(fs.readFileSync(path.join(TEMPLATES_DIR, name + ".dmk.gz"))));
    }
}

/**
 * Make an LS-DOS 6.3 disk, which is a Model 4's, with a CMD program that loads where any model has memory, and a
 * BASIC program.
 */
async function makeModel4Disk(): Promise<OpenDisk> {
    const request = blankLdosRequest();
    const {disk} = await newDisk({...request, format: {...request.format, dos: TrsdosFormatDos.LSDOS_6_3}});
    await addTo(disk.session, [cmdFile("prog.cmd"), textFile("hello.bas", "10 PRINT \"HELLO\"\n20 END\n")]);
    return disk;
}

/**
 * Make an open hard disk with one LDOS 5.3 partition that has a CMD program on it.
 */
async function makeHardDisk(): Promise<OpenDisk> {
    const session = DiskSession.fromBinary("hard.hdv", undefined, {templates: TEMPLATES});
    const request: CreateHardDiskRequest = {dos: TrsdosFormatDos.LDOS_5_3, heads: 2, cylinders: 200, partitions: 1,
        model: undefined, name: undefined, date: undefined, force: false};
    createHardDisk(session, request);
    session.selectPartition("1");
    await addTo(session, [cmdFile("prog.cmd")]);
    return new OpenDisk(session, "hard.hdv");
}

/**
 * The row of a file, by its name on the disk.
 */
function rowOf(disk: OpenDisk, name: string): FileRow {
    const row = getFileRows(disk.session, false, true).find(row => row.fullName.replace(/@.*/, "") === name);
    if (row === undefined) {
        throw new Error("No " + name);
    }
    return row;
}

describe("runBlocker", () => {
    it("allows programs and refuses other files", async () => {
        const disk = await makeDiskWithFiles();
        await addTo(disk.session, [textFile("notes.txt", "Just some notes.\n")]);
        expect(runBlocker(rowOf(disk, "PROG/CMD"))).to.equal(undefined);
        expect(runBlocker(rowOf(disk, "HELLO/BAS"))).to.equal(undefined);
        expect(isProgram(rowOf(disk, "HELLO/BAS"))).to.equal(true);
        expect(isProgram(rowOf(disk, "NOTES/TXT"))).to.equal(false);
        expect(runBlocker(rowOf(disk, "NOTES/TXT"))).to.contain("Only CMD, system, and BASIC programs");
        expect(() => planRun(disk.session, rowOf(disk, "NOTES/TXT"))).to.throw("Only CMD");
    });

    it("refuses a CMD file without a start address", async () => {
        const disk = await makeDiskWithFiles();
        const bytes = new Uint8Array([0x01, 0x05, 0x00, 0x50, 0x3E, 0x01, 0xC9]);
        await addTo(disk.session, [new File([bytes], "part.cmd")]);
        const row = rowOf(disk, "PART/CMD");
        expect(isProgram(row)).to.equal(true);
        expect(runBlocker(row)).to.equal("PART/CMD doesn't say where it starts, so it can't be run by itself.");
    });

    it("allows a deleted program whose data is still there", async () => {
        const disk = await makeDiskWithFiles();
        await kill(disk.session, ["PROG/CMD"]);
        const row = rowOf(disk, "PROG/CMD");
        expect(row.deleted?.extractable).to.equal(true);
        expect(runBlocker(row)).to.equal(undefined);
    });
});

describe("planRun", () => {
    it("runs a Model III disk's programs without a DOS", async () => {
        const disk = await makeDiskWithFiles();
        for (const name of ["PROG/CMD", "HELLO/BAS"]) {
            const plan = planRun(disk.session, rowOf(disk, name));
            expect(plan.choice.model).to.equal(3);
            expect(plan.lsdosProgram).to.equal(undefined);
            expect(plan.ldosProgram).to.equal(undefined);
        }
    });

    it("runs a BASIC program that needs Disk BASIC under LDOS", async () => {
        const disk = await makeDiskWithFiles();
        await addTo(disk.session, [textFile("disk.bas", "10 CMD\"T\"\n")]);
        const plan = planRun(disk.session, rowOf(disk, "DISK/BAS"));
        expect(plan.choice.model).to.equal(3);
        expect(plan.lsdosProgram).to.equal(undefined);
        expect(plan.ldosProgram).to.equal(plan.program);
    });

    it("runs a program that loads below 3C00h on a Model 4, whatever disk it's on", async () => {
        const disk = await makeDiskWithFiles();
        await addTo(disk.session, [cmdFileAt("four.cmd", 0x3000)]);
        const plan = planRun(disk.session, rowOf(disk, "FOUR/CMD"));
        expect(plan.choice.model).to.equal(4);
        expect(plan.choice.reason).to.equal("Only a Model 4 has memory where the program loads");
        expect(plan.lsdosProgram).to.equal(plan.program);
    });

    it("runs a Model 4 disk's CMD programs under LS-DOS", async () => {
        const disk = await makeModel4Disk();
        const plan = planRun(disk.session, rowOf(disk, "PROG/CMD"));
        expect(plan.choice.model).to.equal(4);
        expect(plan.lsdosProgram).to.equal(plan.program);
    });

    it("tokenizes a Model 4 BASIC program for each BASIC", async () => {
        const disk = await makeModel4Disk();
        const plan = planRun(disk.session, rowOf(disk, "HELLO/BAS"));
        expect(plan.choice.model).to.equal(4);
        const text = "10 PRINT \"HELLO\"\n20 END\n";
        expect(decodeBasicProgram(plan.lsdosProgram!.binary, BasicDialect.MODEL_4)!.asAscii()).to.equal(text);
        expect(decodeBasicProgram(plan.program.binary, BasicDialect.MODEL_III)!.asAscii()).to.equal(text);
    });

    it("runs a program from a hard disk", async () => {
        const disk = await makeHardDisk();
        const plan = planRun(disk.session, rowOf(disk, "PROG/CMD"));
        expect(plan.choice.model).to.equal(3);
        expect(plan.choice.guessed).to.equal(true);
        expect(plan.lsdosProgram).to.equal(undefined);
    });
});

describe("runProgram", () => {
    beforeEach(() => {
        requests.length = 0;
        useMachine = () => {};
    });

    it("runs the program, and leaves the disk and its history alone", async () => {
        const disk = await makeDiskWithFiles();
        const before = disk.session.floppy.binary.slice();
        const history = disk.session.getHistory();
        const row = rowOf(disk, "PROG/CMD");
        useMachine = request => request.onModel(1);
        const model = await runProgram(disk, row);
        expect(model).to.equal(1);
        expect(describeRun(row, model)).to.equal("Ran PROG/CMD on a Model I.");
        expect(requests).to.have.length(1);
        expect(requests[0].name).to.equal("PROG/CMD");
        expect(requests[0].program).to.equal(row.trs80File);
        expect(requests[0].disks.size).to.equal(0);
        expect(disk.session.floppy.binary).to.eql(before);
        expect(disk.session.getHistory()).to.eql(history);
    });

    it("gives a program that needs Disk BASIC an LDOS disk for each model", async () => {
        await ensureTemplates("ldos-5.3.1-model1", "ldos-5.3.1-model3", "lsdos-6.3.1-model4");
        const disk = await makeDiskWithFiles();
        await addTo(disk.session, [textFile("disk.bas", "10 CMD\"T\"\n")]);
        await runProgram(disk, rowOf(disk, "DISK/BAS"));
        expect([1, 3, 4].map(model => requests[0].disks.get(model as BootModel)?.dosName)).to.eql(["LDOS", "LDOS", "LDOS"]);
        expect(requests[0].disks.get(3)!.autoCommand).to.equal("BASIC RUN\"DISK/BAS:1\"");

        // A Model 4 program runs under LS-DOS on a Model 4, and LDOS if the user switches to another model.
        const model4Disk = await makeModel4Disk();
        await addTo(model4Disk.session, [textFile("disk.bas", "10 PRINT &H10\n")]);
        await runProgram(model4Disk, rowOf(model4Disk, "DISK/BAS"));
        expect([1, 3, 4].map(model => requests[1].disks.get(model as BootModel)?.dosName)).to.eql(["LDOS", "LDOS", "LS-DOS"]);
    });

    it("gives a Model 4 program an LS-DOS disk that runs it", async () => {
        await ensureTemplates("lsdos-6.3.1-model4");
        const disk = await makeModel4Disk();
        await runProgram(disk, rowOf(disk, "PROG/CMD"));
        await runProgram(disk, rowOf(disk, "HELLO/BAS"));
        expect(requests.map(request => request.disks.get(4)?.autoCommand)).to.eql(["PROG/CMD:1", "BASIC HELLO/BAS:1"]);
        const programDisk = decodeFloppyFileSystem(requests[1].disks.get(4)!.programDisk) as Trsdos;
        expect(programDisk.getDirEntries(false).map(entry => entry.getFilename("/"))).to.eql(["HELLO/BAS"]);
    });
});
