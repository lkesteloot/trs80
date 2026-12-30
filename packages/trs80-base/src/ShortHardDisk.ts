import {HARD_DISK_SECTORS_PER_TRACK} from "./HardDisk.js";
import type {HdvHardDisk} from "./HdvHardDisk.js";
import {type DecodedPartition, readPartitionStart} from "./LdosHardDisk.js";

/**
 * Whether the image is missing the end of a partition that was found, which can happen to one that reaches the
 * image's last cylinder when the file ends partway through it.
 */
function isPartitionCutOff(disk: HdvHardDisk, {partition}: DecodedPartition): boolean {
    // If we only guessed how tall the partition is, it may not have the missing sectors.
    return partition.headCountCertain && disk.readSector(partition.cylinderOffset + partition.cylinderCount - 1,
        partition.headOffset + partition.headCount - 1, HARD_DISK_SECTORS_PER_TRACK - 1) === undefined;
}

/**
 * Find a partition of the LDOS family that starts in the image and runs past its end, which
 * {@link findHardDiskPartitions} doesn't find.
 *
 * @return a phrase for where it starts and how far it goes, or undefined if there's none.
 */
function findCutOffPartition(disk: HdvHardDisk, partitions: readonly DecodedPartition[]): string | undefined {
    const {cylinderCount, headCount} = disk.getGeometry();
    for (let cylinder = 0; cylinder < cylinderCount; cylinder++) {
        for (let head = 0; head < headCount; head++) {
            const start = readPartitionStart(disk, cylinder, head);
            if (start === undefined || cylinder + (start.cylinderCount ?? start.dirCylinder + 1) <= cylinderCount) {
                continue;
            }
            // A file's data can look like the start of a partition.
            const inPartition = partitions.some(({partition}) =>
                cylinder >= partition.cylinderOffset && cylinder < partition.cylinderOffset + partition.cylinderCount &&
                head >= partition.headOffset && head < partition.headOffset + partition.headCount);
            if (!inPartition) {
                return `the partition at cylinder ${cylinder}, head ${head} ` + (start.cylinderCount === undefined ?
                    `has its directory on cylinder ${cylinder + start.dirCylinder}` :
                    `goes up to cylinder ${cylinder + start.cylinderCount - 1}`);
            }
        }
    }

    const index = partitions.findIndex(partition => isPartitionCutOff(disk, partition));
    return index === -1 ? undefined : `partition ${index + 1} goes past that`;
}

/**
 * Say why an HDV image looks like it's missing its end, or return undefined if it doesn't. The image may have been cut
 * short, or made by an emulator that only writes the part that's in use. Any partition that runs past the end isn't
 * found, so without this the user has no way to know that there was one. See "The HDV file" in FLOPPY_FORMATS.md.
 *
 * The header's cylinder count is often too low, but we know of no image where it's too high. So one that's higher than
 * what the file holds means that the end is missing, and otherwise we look for a partition that runs past the end.
 *
 * @param disk the hard disk.
 * @param partitions the partitions that {@link findHardDiskPartitions} found on it.
 * @return a sentence or two for the user.
 */
export function describeShortHardDisk(disk: HdvHardDisk, partitions: readonly DecodedPartition[]): string | undefined {
    const {cylinderCount} = disk.getGeometry();
    const reason = disk.headerCylinderCount > cylinderCount ? `its header says ${disk.headerCylinderCount} cylinders` :
        findCutOffPartition(disk, partitions);
    if (reason === undefined) {
        return undefined;
    }
    return `This hard disk image looks cut short: it ends on cylinder ${cylinderCount - 1}, but ${reason}. ` +
        "Partitions that run past the end are missing or incomplete.";
}
