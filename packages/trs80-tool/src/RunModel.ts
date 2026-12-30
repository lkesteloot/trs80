import {
    decodeFloppyFileSystem, findHardDiskPartitions, FloppyDisk, type HardDisk, isFloppy, isHardDisk, type Trs80File,
} from "trs80-base";
import {type AudioFile} from "trs80-cassette";
import {
    type BootModel, type BootModelChoice, checkHardDiskBootModel, chooseBootModel, findPartitionIndex,
    hardDiskBootBlocker, partitionDisplayName, planHardDiskBoot,
} from "trs80-disk";
import {ToolError} from "./utils.js";

// Working out what the "run" command boots, and on which TRS-80 model when the user doesn't say.

/**
 * How the "run" command boots.
 */
export interface RunPlan {
    /** The model to boot on and why, or undefined if the user chose it, or if no disk will boot to say which. */
    choice: BootModelChoice | undefined;
    /** The number (from 1) of the partition that a hard disk boots from. */
    partitionNumber: number;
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
 * partition that can't be. Mounting a hard disk that can't be booted is fine, and the machine starts in Basic.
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
        return {choice, partitionNumber: 1};
    }

    const partitions = findHardDiskPartitions(bootDisk);
    const partitionNumber = partition === undefined ? 1 : findPartitionIndex(partitions, partition, () =>
        partitions.map((p, i) => "  " + (i + 1) + "  " + partitionDisplayName(p, i + 1)).join("\n")) + 1;
    const mustBoot = program !== undefined || partition !== undefined;
    if (!mustBoot && hardDiskBootBlocker(bootDisk, partitions) !== undefined) {
        return {choice: undefined, partitionNumber};
    }

    const plan = planHardDiskBoot(bootDisk, partitions, partitionNumber);
    if (model !== undefined && mustBoot) {
        checkHardDiskBootModel(plan, model);
    }
    return {choice: model === undefined ? plan.choice : undefined, partitionNumber};
}
