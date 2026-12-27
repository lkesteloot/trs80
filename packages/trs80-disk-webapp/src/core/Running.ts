import {
    BasicDialect, type BasicProgram, type CmdProgram, decodeBasicProgram, ElementType, guessBasicDialect,
    isModel4CmdProgram, parseBasicText, type SystemProgram, TrsdosFormatDos, usesDiskBasic,
} from "trs80-base";
import {
    type AutoRunDisks, type BootModel, type BootModelChoice, chooseProgramModel, DiskError, type DiskSession,
    makeAutoRunDisks, makeDiskBasicAutoRunDisks,
} from "trs80-disk";
import {assertNever} from "z80-base";
import {modelName} from "./Booting.js";
import type {FileRow} from "./FileRows.js";
import type {OpenDisk} from "./OpenDisk.js";
import {ensureSystemDiskFor, TEMPLATES} from "./Templates.js";

// Running one of a disk's programs in the emulator, without booting the disk. This is how to run a program from a
// hard disk, which we can't boot, or from a disk with no DOS on it. A Model I or III program is put straight into
// memory and started, which is all that most games need. The ones that need a DOS go on a disk that we make: a Model 4
// program can't do anything without TRSDOS 6, so it goes on an LS-DOS one, and a BASIC program that needs Disk BASIC
// goes on an LDOS one. Either way the open disk isn't in the machine, so nothing changes it.

/**
 * A decoded file that can be run.
 */
export type RunnableProgram = CmdProgram | SystemProgram | BasicProgram;

/**
 * How to run a program.
 */
export interface RunPlan {
    /** The model to start with, and why. */
    choice: BootModelChoice;
    /** The program as it's put into the memory of a machine that has no DOS. */
    program: RunnableProgram;
    /** The program to run from an LS-DOS disk when the machine is a Model 4, or undefined if it doesn't need one. */
    lsdosProgram: CmdProgram | BasicProgram | undefined;
    /**
     * The program to run from an LDOS disk, for its Disk BASIC, on the models that don't run {@link lsdosProgram}, or
     * undefined if the BASIC in the ROM is enough.
     */
    ldosProgram: BasicProgram | undefined;
}

/**
 * The file as a program that can be run, or undefined if it isn't one.
 */
function asProgram(file: FileRow["trs80File"]): RunnableProgram | undefined {
    return file.className === "CmdProgram" || file.className === "SystemProgram" || file.className === "BasicProgram" ?
        file : undefined;
}

/**
 * Whether a file is a program, going by its bytes, whether or not something else stops it from being run.
 *
 * @param row the file.
 */
export function isProgram(row: FileRow): boolean {
    return !row.isFolder && asProgram(row.trs80File) !== undefined;
}

/**
 * Why a file can't be run, or undefined if it can.
 *
 * @param row the file.
 */
export function runBlocker(row: FileRow): string | undefined {
    if (row.isFolder) {
        return "A folder can't be run.";
    }
    if (row.deleted?.extractable === false) {
        return "Can't run " + row.fullName + ". " + row.deleted.description;
    }
    const program = asProgram(row.trs80File);
    if (program === undefined) {
        return "Only CMD, system, and BASIC programs can be run.";
    }
    if (program.error !== undefined) {
        return "Can't run " + row.fullName + ": " + program.error + ".";
    }
    if (program.className === "CmdProgram" && program.entryPointAddress === undefined) {
        return row.fullName + " doesn't say where it starts, so it can't be run by itself.";
    }
    return undefined;
}

/**
 * Tokenize a Model 4 BASIC program again for the BASIC in the ROMs, whose tokens are different, for when the user
 * switches to a model that can't run LS-DOS.
 *
 * @returns the program, or undefined if its text can't be tokenized.
 */
function tokenizeForRom(program: BasicProgram): BasicProgram | undefined {
    const text = program.elements
        .map(element => (element.elementType === ElementType.LINE_NUMBER ? "\n" : "") + element.text)
        .join("");
    const binary = parseBasicText(text, BasicDialect.MODEL_III);
    return typeof binary === "string" ? undefined : decodeBasicProgram(binary, BasicDialect.MODEL_III);
}

/**
 * Decide how to run a program: what it says about itself comes first, and then the disk that it's on.
 *
 * - A CMD program that loads where only a Model 4 has memory, and a BASIC program for the Model 4's BASIC, need a
 *   Model 4 and LS-DOS.
 * - Any other CMD program on a disk of a Model 4 DOS does too, since it's written for that DOS.
 * - A BASIC program for the other models that needs Disk BASIC runs under LDOS, on the disk's model.
 * - Everything else runs without a DOS, on the disk's model.
 *
 * @param session the disk's session.
 * @param row the file.
 * @throws DiskError if the file can't be run.
 */
export function planRun(session: DiskSession, row: FileRow): RunPlan {
    const blocker = runBlocker(row);
    const program = asProgram(row.trs80File);
    if (blocker !== undefined || program === undefined) {
        throw new DiskError(blocker ?? "That file isn't a program.");
    }

    const diskChoice = chooseProgramModel(session.fileSystem, session.isHardDisk() ? undefined : session.floppy);
    const isModel4Disk = diskChoice.model === 4;
    switch (program.className) {
        case "SystemProgram":
            return {choice: diskChoice, program, lsdosProgram: undefined, ldosProgram: undefined};

        case "CmdProgram": {
            const isModel4Program = isModel4CmdProgram(program);
            const choice: BootModelChoice = isModel4Program && !isModel4Disk ?
                {model: 4, reason: "Only a Model 4 has memory where the program loads", guessed: false} : diskChoice;
            return {choice, program, lsdosProgram: isModel4Program || isModel4Disk ? program : undefined,
                ldosProgram: undefined};
        }

        case "BasicProgram": {
            // The same choice of BASIC that getFileRows() made to decode it.
            const dialect = guessBasicDialect(row.bytes) ?? session.getBasicDialect();
            if (dialect !== BasicDialect.MODEL_4) {
                return {choice: diskChoice, program, lsdosProgram: undefined,
                    ldosProgram: usesDiskBasic(program) ? program : undefined};
            }
            const choice: BootModelChoice = isModel4Disk ? diskChoice :
                {model: 4, reason: "The program is in Model 4 BASIC", guessed: false};
            const romProgram = tokenizeForRom(program);
            return {choice, program: romProgram ?? program, lsdosProgram: program,
                ldosProgram: romProgram !== undefined && usesDiskBasic(romProgram) ? romProgram : undefined};
        }

        default:
            assertNever(program);
    }
}

/**
 * Make the disks that run a program under a DOS, for each model that needs them, fetching the DOS's system disk.
 *
 * @param plan how to run the program.
 * @param name the program's host file name.
 * @throws Error if a system disk can't be loaded, or a disk can't be made.
 */
async function makeDisksByModel(plan: RunPlan, name: string): Promise<ReadonlyMap<BootModel, AutoRunDisks>> {
    const disks = new Map<BootModel, AutoRunDisks>();
    if (plan.lsdosProgram !== undefined) {
        await ensureSystemDiskFor(TrsdosFormatDos.LSDOS_6_3, 4);
        disks.set(4, makeAutoRunDisks(TEMPLATES, plan.lsdosProgram, name));
    }
    if (plan.ldosProgram !== undefined) {
        const models: BootModel[] = [1, 3, 4];
        for (const model of models) {
            if (!disks.has(model)) {
                await ensureSystemDiskFor(TrsdosFormatDos.LDOS_5_3, model);
                disks.set(model, makeDiskBasicAutoRunDisks(TEMPLATES, plan.ldosProgram, name, model));
            }
        }
    }
    return disks;
}

/**
 * Run one of a disk's programs in the emulator, in a panel over the page, and wait until the user closes the panel.
 * The disk isn't changed.
 *
 * @param disk the disk that the program is on.
 * @param row the file.
 * @returns the model that the machine was when the panel was closed.
 * @throws DiskError if the file can't be run.
 */
export async function runProgram(disk: OpenDisk, row: FileRow): Promise<BootModel> {
    const plan = planRun(disk.session, row);
    const {runProgramInEmulator} = await import("./EmulatorPanel.js");

    // Only the file's own name, without the folders of an MNFS disk.
    const name = row.hostName.substring(row.hostName.lastIndexOf("/") + 1);
    const disks = await makeDisksByModel(plan, name);

    let model = plan.choice.model;
    await runProgramInEmulator({
        name: row.fullName,
        choice: plan.choice,
        program: plan.program,
        disks,
        noDosNote: plan.program.className === "BasicProgram" ?
            "No DOS is loaded, since the program doesn't use Disk BASIC." :
            "No DOS is loaded, so a program that uses disk files won't work.",
        onModel: newModel => {
            model = newModel;
        },
    });
    return model;
}

/**
 * What a run did, for a page to show.
 *
 * @param row the file that was run.
 * @param model what {@link runProgram} returned.
 */
export function describeRun(row: FileRow, model: BootModel): string {
    return "Ran " + row.fullName + " on a Model " + modelName(model) + ".";
}
