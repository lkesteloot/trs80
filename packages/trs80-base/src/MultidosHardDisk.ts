import {TRS80_BASE_LOGGER} from "z80-logger";
import {HARD_DISK_SECTORS_PER_TRACK, type HardDisk} from "./HardDisk.js";
import {HardDiskPartition} from "./HardDiskPartition.js";
import {compactDirGranules, decodeTrsdosHardDiskPartition, type Trsdos} from "./Trsdos.js";
import {namesMultidos} from "./TrsdosMultidos.js";
import {DosFamily, type DosName} from "./DosName.js";

/**
 * The first byte of a MultiDOS partition's boot sector. The second is 0x00, or 0xFE on 5.10's system
 * partitions and on those with FORMAT's stub, and the third is the directory's cylinder, relative to the
 * partition.
 */
const BOOT_SECTOR_BYTE_0 = 0x00;
const BOOT_SECTOR_BYTE_1_VALUES = [0x00, 0xFE];

/**
 * The GAT's byte 0xCC holds the partition's cylinders less this, as on floppies.
 */
const GAT_CYLINDER_BIAS = 35;

/**
 * Find the partitions of a MultiDOS hard disk, in disk order (by cylinder, then head), each with its decoded
 * file system.
 *
 * MultiDOS lays a partition out as LDOS does (a lump is a cylinder of every head the partition has, the
 * GAT is sector 0 of the directory cylinder and the HIT sector 1), but the LDOS finder misses its
 * partitions: most of their boot sectors start `00 00` (a bare data partition's is all zero but the
 * directory cylinder), the directory cylinder uses all eight bits (FORMAT can put it on the partition's
 * last cylinder, 203 on a 204-cylinder partition), and the GAT's byte 0xCB is no version (it's a
 * cylinder's allocation byte on a partition of more than 203 cylinders, and 0xFF otherwise). Here the
 * GAT's bytes 0xCC (cylinders less 35) and 0xCD (granules per cylinder less one, in bits 2-0) give the
 * layout, the partition is taken to span the rest of the disk's heads, and a candidate is a partition
 * only if its file system decodes and names MultiDOS or Esoteric (a data partition names nothing, so
 * it's taken to be MultiDOS's or Esoteric's; see {@link Trsdos.multidosPartition}). A partition that overlaps an
 * earlier one is dropped. See "MultiDOS on hard disks" in FLOPPY_FORMATS.md.
 */
export function findMultidosPartitions(disk: HardDisk): {partition: HardDiskPartition, trsdos: Trsdos}[] {
    const diskGeometry = disk.getGeometry();
    const found: {partition: HardDiskPartition, trsdos: Trsdos}[] = [];

    for (let cylinder = 0; cylinder < diskGeometry.cylinderCount; cylinder++) {
        for (let head = 0; head < diskGeometry.headCount; head++) {
            const bootSector = disk.readSector(cylinder, head, 0);
            if (bootSector === undefined || bootSector[0] !== BOOT_SECTOR_BYTE_0 ||
                !BOOT_SECTOR_BYTE_1_VALUES.includes(bootSector[1])) {

                continue;
            }

            // A directory on the partition's first cylinder would be on top of the boot sector.
            const dirCylinder = bootSector[2];
            if (dirCylinder === 0) {
                continue;
            }
            const gat = disk.readSector(cylinder + dirCylinder, head, 0);
            if (gat === undefined) {
                continue;
            }
            const cylinderCount = gat[0xCC] + GAT_CYLINDER_BIAS;
            const headCount = diskGeometry.headCount - head;
            const granulesPerCylinder = (gat[0xCD] & 0x07) + 1;
            if (cylinder + cylinderCount > diskGeometry.cylinderCount || dirCylinder >= cylinderCount) {
                continue;
            }

            const partition = new HardDiskPartition(disk, cylinder, head, cylinderCount, headCount);
            const granulesPerDir = compactDirGranules(headCount*HARD_DISK_SECTORS_PER_TRACK, granulesPerCylinder);
            const trsdos = decodeTrsdosHardDiskPartition(partition, dirCylinder, granulesPerCylinder,
                granulesPerDir, true);
            if (trsdos === undefined || !namesMultidosOrEsoteric(trsdos.dosName)) {
                continue;
            }

            const overlapped = found.some(other => other.partition.overlaps(partition));
            if (overlapped) {
                TRS80_BASE_LOGGER.warn(`Skipping the MultiDOS hard disk partition at cylinder ${cylinder} head ` +
                    `${head} because it overlaps an earlier one`);
                continue;
            }

            found.push({partition, trsdos});
        }
    }

    return found;
}

/**
 * Whether a name is MultiDOS's or Esoteric's (which is MultiDOS for the Model 4 with another memory map),
 * or has one of them as a candidate.
 */
function namesMultidosOrEsoteric(name: DosName): boolean {
    for (let candidate: DosName | undefined = name; candidate !== undefined; candidate = candidate.or) {
        if (candidate.family === DosFamily.ESOTERIC) {
            return true;
        }
    }
    return namesMultidos(name);
}
