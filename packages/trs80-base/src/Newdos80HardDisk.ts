import {TRS80_BASE_LOGGER} from "z80-logger";
import {HARD_DISK_SECTORS_PER_TRACK, type HardDisk} from "./HardDisk.js";
import {SectorPosition} from "./FloppyDisk.js";
import {HardDiskPartition} from "./HardDiskPartition.js";
import {type PdriveHardDiskSlot, readPdriveHardDiskSlots} from "./Pdrive.js";
import {decodeNewdos80HardDiskPartition, type Trsdos} from "./Trsdos.js";

/**
 * The first two bytes of a NEWDOS/80 boot sector. The third is the directory's lump.
 */
const BOOT_SECTOR_MAGIC_0 = 0x00;
const BOOT_SECTOR_MAGIC_1 = 0xFE;

/**
 * The partition that a slot describes. One that's all of its heads' only head is a block, and any other is a run of
 * sectors over its heads.
 *
 * @return the partition, or undefined if its size isn't a whole number of tracks, which we don't handle.
 */
function makePartition(disk: HardDisk, slot: PdriveHardDiskSlot): HardDiskPartition | undefined {
    if (slot.sectorCount % HARD_DISK_SECTORS_PER_TRACK !== 0) {
        TRS80_BASE_LOGGER.warn(`Skipping PDRIVE slot ${slot.slot} of the NEWDOS/80 hard disk, because its ` +
            `${slot.sectorCount} sectors aren't a whole number of tracks`);
        return undefined;
    }

    const trackCount = slot.sectorCount / HARD_DISK_SECTORS_PER_TRACK;
    if (slot.headCount === 1 && slot.firstSector === 0 && trackCount === slot.cylinderCount) {
        return new HardDiskPartition(disk, 0, slot.head, slot.cylinderCount, 1);
    }
    return HardDiskPartition.makeSectorRun(disk, slot.head, slot.headCount, {firstSector: slot.firstSector, trackCount});
}

/**
 * Find the partitions of a NEWDOS/80 hard disk, in disk order (by head), each with its decoded file
 * system. Each partition is described by a slot of the PDRIVE table on cylinder 0, head 0, which gives its
 * place, its size, and its sectors per granule. It's a run of sectors over one or more heads: often a whole
 * head, but several partitions can follow one another over the same heads. The directory's lump comes
 * from the partition's own boot sector, since FORMAT can have been told a different one than the
 * table's. Slots whose partition has no boot sector or doesn't decode (one that was never formatted, or
 * a disk that isn't NEWDOS/80's) yield nothing, as do later slots for a partition already found, such as the
 * one that a disk set up to boot has in both slot 0 and its own. See
 * "NEWDOS/80 on hard disks" in FLOPPY_FORMATS.md.
 */
export function findNewdos80Partitions(disk: HardDisk): {partition: HardDiskPartition, trsdos: Trsdos}[] {
    const diskGeometry = disk.getGeometry();
    const found: {partition: HardDiskPartition, trsdos: Trsdos}[] = [];

    const slots = readPdriveHardDiskSlots((cylinder, head, sector) => disk.readSector(cylinder, head, sector));
    for (const slot of slots) {
        if (slot.head + slot.headCount > diskGeometry.headCount || slot.cylinderCount > diskGeometry.cylinderCount) {
            continue;
        }

        const partition = makePartition(disk, slot);
        if (partition === undefined) {
            continue;
        }

        const bootSector = partition.readSector(SectorPosition.make(0, 0, 0))?.data;
        if (bootSector === undefined || bootSector[0] !== BOOT_SECTOR_MAGIC_0 || bootSector[1] !== BOOT_SECTOR_MAGIC_1) {
            continue;
        }

        const dirLumpNumber = bootSector[2];
        const trsdos = decodeNewdos80HardDiskPartition(partition, slot, dirLumpNumber);
        if (trsdos === undefined) {
            continue;
        }

        const location = partition.describeLocation();
        if (found.some(other => other.partition.describeLocation() === location)) {
            // The same partition under another drive number.
            continue;
        }
        const overlapped = found.some(other => other.partition.overlaps(partition));
        if (overlapped) {
            TRS80_BASE_LOGGER.warn(`Skipping PDRIVE slot ${slot.slot} for ${location} ` +
                "of the NEWDOS/80 hard disk, because it overlaps an earlier slot's");
            continue;
        }

        found.push({partition, trsdos});
    }

    found.sort((a, b) => a.partition.headOffset - b.partition.headOffset ||
        a.partition.cylinderOffset - b.partition.cylinderOffset);
    return found;
}
