import {
    BasicDialect, type BasicProgram, type CmdProgram, decodeBasicProgram, ElementType, guessBasicDialect,
    isModel4CmdProgram, parseBasicText, type SystemProgram,
} from "trs80-base";
import {
    type AutoRunDisks, type BootModel, type BootModelChoice, chooseProgramModel, DiskError, type DiskSession,
    makeAutoRunDisks,
} from "trs80-disk";
import {assertNever} from "z80-base";
import {modelName} from "./Booting.js";
import type {FileRow} from "./FileRows.js";
import type {OpenDisk} from "./OpenDisk.js";
import {ensureSystemDisk, TEMPLATES} from "./Templates.js";

// Running one of a disk's programs in the emulator, without booting the disk. This is how to run a program from a
// hard disk, which we can't boot, or from a disk with no DOS on it. A Model I or III program is put straight into
// memory and started, which is all that most games need. A Model 4 program can't do anything without TRSDOS 6, so it
// goes on an LS-DOS disk that we make. Either way the open disk isn't in the machine, so nothing changes it.

/** The system disk that Model 4 programs run from, which makeAutoRunDisks() copies. */
const MODEL_4_SYSTEM_DISK = "lsdos-6.3.1-model4";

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
            return {choice: diskChoice, program, lsdosProgram: undefined};

        case "CmdProgram": {
            const isModel4Program = isModel4CmdProgram(program);
            const choice: BootModelChoice = isModel4Program && !isModel4Disk ?
                {model: 4, reason: "Only a Model 4 has memory where the program loads", guessed: false} : diskChoice;
            return {choice, program, lsdosProgram: isModel4Program || isModel4Disk ? program : undefined};
        }

        case "BasicProgram": {
            // The same choice of BASIC that getFileRows() made to decode it.
            const dialect = guessBasicDialect(row.bytes) ?? session.getBasicDialect();
            if (dialect !== BasicDialect.MODEL_4) {
                return {choice: diskChoice, program, lsdosProgram: undefined};
            }
            const choice: BootModelChoice = isModel4Disk ? diskChoice :
                {model: 4, reason: "The program is in Model 4 BASIC", guessed: false};
            return {choice, program: tokenizeForRom(program) ?? program, lsdosProgram: program};
        }

        default:
            assertNever(program);
    }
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

    let lsdosDisks: AutoRunDisks | undefined = undefined;
    if (plan.lsdosProgram !== undefined) {
        await ensureSystemDisk(MODEL_4_SYSTEM_DISK);
        // Only the file's own name, without the folders of an MNFS disk.
        const name = row.hostName.substring(row.hostName.lastIndexOf("/") + 1);
        lsdosDisks = makeAutoRunDisks(TEMPLATES, plan.lsdosProgram, name);
    }

    let model = plan.choice.model;
    await runProgramInEmulator({
        name: row.fullName,
        choice: plan.choice,
        program: plan.program,
        lsdosDisks,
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
