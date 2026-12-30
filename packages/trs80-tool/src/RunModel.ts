import {decodeFloppyFileSystem, findHardDiskPartitions, isFloppy, isHardDisk, type Trs80File} from "trs80-base";
import {type AudioFile} from "trs80-cassette";
import {type BootModelChoice, chooseBootModel, hardDiskBootBlocker, planHardDiskBoot} from "trs80-disk";

// Choosing the TRS-80 model for the "run" command when the user doesn't.

/**
 * Choose the model for the "run" command by the disk that will boot: the program if it's a disk, or if there's no
 * program, the first mounted floppy, or if there's none of those either, the first mounted hard disk.
 *
 * @param program the program to run, or undefined if none.
 * @param mounted the mounted files, in order.
 * @return the choice, or undefined if no disk will boot, so that nothing says which model to use.
 * @throws DiskError if the program is a hard disk that can't be booted.
 */
export function chooseRunModel(program: Trs80File | undefined,
                               mounted: readonly (Trs80File | AudioFile)[]): BootModelChoice | undefined {

    if (program !== undefined) {
        if (isFloppy(program)) {
            return chooseBootModel(decodeFloppyFileSystem(program), program);
        }
        return isHardDisk(program) ? planHardDiskBoot(program).choice : undefined;
    }

    const files = mounted.filter(file => "className" in file);
    const floppy = files.find(isFloppy);
    if (floppy !== undefined) {
        return chooseBootModel(decodeFloppyFileSystem(floppy), floppy);
    }

    const hardDisk = files.find(isHardDisk);
    if (hardDisk === undefined) {
        return undefined;
    }
    // Mounting a hard disk that can't be booted is fine. The machine starts in Basic.
    const partitions = findHardDiskPartitions(hardDisk);
    return hardDiskBootBlocker(hardDisk, partitions) === undefined ?
        planHardDiskBoot(hardDisk, partitions).choice : undefined;
}
