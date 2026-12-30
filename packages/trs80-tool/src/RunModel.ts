import {
    decodeFloppyFileSystem, findHardDiskPartitions, FloppyDisk, type HardDisk, isFloppy, isHardDisk, isModel4CmdProgram,
    type Trs80File,
} from "trs80-base";
import {type AudioFile} from "trs80-cassette";
import {
    type BootModel, type BootModelChoice, checkHardDiskBootModel, chooseBootModel, DiskError, findPartitionIndex,
    hardDiskBootBlocker, makeHardDiskBootFloppy, partitionDisplayName, planHardDiskBoot,
} from "trs80-disk";
import {FLOPPY_DRIVE_COUNT, HARD_DRIVE_COUNT} from "trs80-emulator";
import {NODE_TEMPLATES} from "./disk/NodeTemplates.js";
import {ToolError} from "./utils.js";

// Working out what the "run" command boots, on which TRS-80 model when the user doesn't say, and which drives the
// disks go in.

/**
 * How the "run" command boots.
 */
export interface RunPlan {
    /** The model to boot on and why, or undefined if the user chose it, or if no disk will boot to say which. */
    choice: BootModelChoice | undefined;
    /** The number (from 1) of the partition that a hard disk boots from. */
    partitionNumber: number;
    /** Why the only disks there are, mounted hard disks, won't boot, or undefined if that isn't so. */
    note: string | undefined;
}

/**
 * The first drives that the "run" command mounts disks in. Floppy and hard drives are numbered separately.
 */
export interface FirstDrives {
    /** The first floppy drive. */
    floppy: number;
    /** The first hard drive. */
    hard: number;
}

/**
 * The kinds of files that the emulator can run, other than disks.
 */
const RUNNABLE_CLASS_NAMES: Trs80File["className"][] =
    ["CmdProgram", "Cassette", "SystemProgram", "BasicProgram", "Level1Program"];

/**
 * Whether the emulator can run a file: programs, floppies, and HDV hard disks, but not other hard disks (such as
 * XENIX's) or other files.
 */
export function canRunFile(file: Trs80File): boolean {
    return isFloppy(file) || isHardDisk(file) || RUNNABLE_CLASS_NAMES.includes(file.className);
}

/**
 * Find the disk that will boot: the program if it's a disk, or if there's no program, the first mounted floppy, or if
 * there's none of those either, the first mounted hard disk.
 *
 * @param program the program to run, or undefined if none.
 * @param mounted the mounted files, in order.
 */
function findBootDisk(program: Trs80File | undefined,
                      mounted: readonly (Trs80File | AudioFile)[]): FloppyDisk | HardDisk | undefined {

    if (program !== undefined) {
        return isFloppy(program) || isHardDisk(program) ? program : undefined;
    }
    const files = mounted.filter(file => "className" in file);
    return files.find(isFloppy) ?? files.find(isHardDisk);
}

/**
 * Work out how the "run" command boots.
 *
 * @param program the program to run, or undefined if none.
 * @param mounted the mounted files, in order.
 * @param model the model that the user asked for, or undefined to go by the disk.
 * @param partition the number (from 1) or name of the partition that the user asked to boot a hard disk from, or
 * undefined for the first.
 * @throws DiskError if the program is a hard disk that can't be booted, or not on that model, or if the user asked for a
 * partition that can't be. Mounting a hard disk that can't be booted is fine, and the machine starts in Basic, with
 * a note that says why.
 * @throws ToolError if the user asked for a partition and no hard disk will boot.
 */
export function planRun(program: Trs80File | undefined, mounted: readonly (Trs80File | AudioFile)[],
                        model: BootModel | undefined, partition: string | undefined): RunPlan {

    const bootDisk = findBootDisk(program, mounted);
    if (bootDisk === undefined || bootDisk instanceof FloppyDisk) {
        if (partition !== undefined) {
            throw new ToolError("--partition is the partition to boot a hard disk from, and no hard disk will boot");
        }
        const choice = model !== undefined || bootDisk === undefined ? undefined :
            chooseBootModel(decodeFloppyFileSystem(bootDisk), bootDisk);
        return {choice, partitionNumber: 1, note: undefined};
    }

    const partitions = findHardDiskPartitions(bootDisk);
    const partitionNumber = partition === undefined ? 1 : findPartitionIndex(partitions, partition, () =>
        partitions.map((p, i) => "  " + (i + 1) + "  " + partitionDisplayName(p, i + 1)).join("\n")) + 1;
    const mustBoot = program !== undefined || partition !== undefined;
    const blocker = mustBoot ? undefined : hardDiskBootBlocker(bootDisk, partitions);
    if (blocker !== undefined) {
        return {choice: undefined, partitionNumber, note: blocker};
    }

    const plan = planHardDiskBoot(bootDisk, partitions, partitionNumber);
    if (model !== undefined) {
        try {
            checkHardDiskBootModel(plan, model);
        } catch (e) {
            if (mustBoot || !(e instanceof DiskError)) {
                throw e;
            }
            return {choice: undefined, partitionNumber, note: e.message};
        }
    }
    // The emulator makes the floppy that boots it later, when there's no good way to report a problem.
    makeHardDiskBootFloppy(NODE_TEMPLATES, plan, model);
    return {choice: model === undefined ? plan.choice : undefined, partitionNumber, note: undefined};
}

/**
 * Work out which drives the "run" command mounts disks in, and check that everything can be mounted.
 *
 * If the program is a floppy, it's the boot disk in drive 0, so the mounted floppies go in the next drives. If it's a
 * hard disk, then floppy drive 0 must stay empty, or the machine would boot that floppy. A Model 4 program is run with
 * two floppies that we make.
 *
 * @param program the program to run, or undefined if none.
 * @param mounted the mounted files, in order, with their names for messages.
 * @param model the model that will run.
 * @throws ToolError if there are too many of something, or a file can't be mounted.
 */
export function planDrives(program: Trs80File | undefined, mounted: readonly {filename: string, file: Trs80File | AudioFile}[],
                           model: BootModel): FirstDrives {

    const programIsHardDisk = program !== undefined && isHardDisk(program);
    const programIsFloppy = program !== undefined && isFloppy(program);
    const programHasFloppies = model === 4 && program?.className === "CmdProgram" && isModel4CmdProgram(program);
    const first: FirstDrives = {
        floppy: programHasFloppies ? 2 : programIsFloppy || programIsHardDisk ? 1 : 0,
        hard: programIsHardDisk ? 1 : 0,
    };

    let floppyCount = 0;
    let hardDiskCount = 0;
    let cassetteCount = 0;
    for (const {filename, file} of mounted) {
        if (!("className" in file) || file.className === "Cassette") {
            cassetteCount++;
        } else if (isFloppy(file)) {
            floppyCount++;
        } else if (isHardDisk(file)) {
            hardDiskCount++;
        } else {
            throw new ToolError("Can only mount cassettes, floppies, or HDV hard disks: " + filename);
        }
    }
    if (cassetteCount > 1) {
        throw new ToolError("Can only mount a single cassette");
    }
    const maxFloppyCount = FLOPPY_DRIVE_COUNT - first.floppy;
    if (floppyCount > maxFloppyCount) {
        const reason = programHasFloppies ? ", since the program runs from two of its own" :
            programIsHardDisk ? ", since drive 0 must be empty for the hard disk to boot" :
                programIsFloppy ? ", since the one that you run is in drive 0" : "";
        throw new ToolError("Can only mount " + maxFloppyCount + " floppies" + reason);
    }
    const maxHardDiskCount = HARD_DRIVE_COUNT - first.hard;
    if (hardDiskCount > maxHardDiskCount) {
        throw new ToolError("Can only mount " + maxHardDiskCount + " hard disks" +
            (programIsHardDisk ? ", since the one that you run is in hard drive 0" : ""));
    }
    return first;
}
