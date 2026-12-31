import {TRS80_BASE_LOGGER} from "z80-logger";
import {HARD_DISK_SECTORS_PER_TRACK, type HardDisk} from "./HardDisk.js";
import {HardDiskPartition} from "./HardDiskPartition.js";
import {
    BOOT_SYS_RAW_FILENAME, compactDirGranules, decodeTrsdosHardDiskPartition, DIR_SYS_RAW_FILENAME, isActiveEntryNamed,
    type Trsdos,
} from "./Trsdos.js";
import {findNewdos80Partitions} from "./Newdos80HardDisk.js";
import {findMultidosPartitions} from "./MultidosHardDisk.js";

/**
 * A partition of a hard disk and the file system found in it: LDOS, LS-DOS or DOSPLUS 3 (see
 * {@link findLdosPartitions}), NEWDOS/80 (see {@link findNewdos80Partitions}), or MultiDOS (see
 * {@link findMultidosPartitions}).
 */
export interface DecodedPartition {
    /**
     * Where the partition is on the disk, and a way to read its sectors.
     */
    readonly partition: HardDiskPartition;

    /**
     * The decoded file system.
     */
    readonly trsdos: Trsdos;

    /**
     * The disk name that FORMAT wrote in the partition's GAT, or an empty string if it has none.
     */
    readonly diskName: string;

    /**
     * A name for the partition that's unique on the disk, ignoring case, and safe to use as a
     * directory name on the host. It's usually the disk name (see makeDirectoryNames()).
     */
    readonly directoryName: string;
}

/**
 * The directory name for a partition whose disk name has nothing usable in it.
 */
const FALLBACK_DIRECTORY_NAME = "PART";

/**
 * Make a directory name for each partition from its disk name, in disk order. A name keeps its
 * letters, digits, "-" and "_"; anything else becomes "_". A name with no letter or digit becomes
 * "PART". If the result is already taken (ignoring case, since host file systems often do), it
 * gets the first free suffix of "-2", "-3" and so on, so the first partition with a name keeps it.
 *
 * @param diskNames the disk names of the partitions, in disk order.
 * @return the directory names, in the same order.
 */
export function makeDirectoryNames(diskNames: string[]): string[] {
    const used = new Set<string>();

    return diskNames.map(diskName => {
        const safeName = diskName.replace(/[^A-Za-z0-9_-]/g, "_");
        const baseName = /[A-Za-z0-9]/.test(safeName) ? safeName : FALLBACK_DIRECTORY_NAME;

        let name = baseName;
        for (let suffix = 2; used.has(name.toUpperCase()); suffix++) {
            name = `${baseName}-${suffix}`;
        }
        used.add(name.toUpperCase());

        return name;
    });
}

/**
 * The second byte of a partition's boot sector, as on 2.3-family floppies. The first is usually 0
 * but is 0xF3 on DOSPLUS's system partition, and the third is the directory's cylinder, whose high
 * bit DOSPLUS can set. See "Boot sector prefixes" in FLOPPY_FORMATS.md.
 */
const BOOT_SECTOR_MAGIC_0 = 0x00;
const BOOT_SECTOR_MAGIC_1 = 0xFE;

/**
 * Where the GAT keeps the media data block that LS-DOS 6.2 and later write (and LDOS 5.3 does too,
 * with some drivers): a byte with the value 3, then three letters that name who made the formatter or
 * the driver. With these letters, every field is filled in. With others, only the partition's shape can
 * be trusted, not its position (see getMediaDataHeadCount()). See "Hard disk images" in FLOPPY_FORMATS.md.
 */
const MEDIA_DATA_OFFSET = 0xF5;
const MEDIA_DATA_MARK = 0x03;
const MEDIA_DATA_FULL_LETTERS = "RSH";

/**
 * The bit in the GAT's byte 0xCD and in the media data block's FLAG2 that means each logical
 * cylinder is two physical ones (DBLBIT). We don't read such partitions.
 */
const DOUBLE_CYLINDER_BIT = 0x20;

/**
 * The version bytes (GAT byte 0xCB) of the DOSes that use the LDOS/TRSDOS 6 GAT layout: LDOS 5.x
 * (0x50-0x53), and TRSDOS 6.x and LS-DOS 6.3 (0x60-0x63), as listed in "GAT bytes 0xCB-0xCD" in
 * FLOPPY_FORMATS.md. Other DOSes' hard disks (such as DOSPLUS 3.5's, whose GATs say 0x35) can have
 * a boot sector and GAT that look like these, but lay out their granules differently, so a GAT
 * without the media data block has to carry one of them.
 */
const HARD_DISK_DOS_VERSIONS = [0x50, 0x51, 0x52, 0x53, 0x60, 0x61, 0x62, 0x63];

/**
 * The version bytes of DOSPLUS 3.x (0x31-0x35). Its hard disk partitions have the LDOS layout, but
 * its GAT leaves the granules per cylinder (byte 0xCD) at 0. See "DOSPLUS 3.5" under "Partitions" in
 * FLOPPY_FORMATS.md.
 */
const DOSPLUS_3_VERSIONS = [0x31, 0x32, 0x33, 0x34, 0x35];

/**
 * The granules in each cylinder of a DOSPLUS 3 hard disk partition, however many heads it has.
 */
const DOSPLUS_GRANULES_PER_CYLINDER = 8;

/**
 * The most heads that a DOSPLUS 3 hard disk partition can have.
 */
const DOSPLUS_MAX_HEADS = 8;

/**
 * The number of heads in a DOSPLUS 3 hard disk partition. Its GAT doesn't say, but its FORMAT makes BOOT/SYS exactly
 * one granule long, and a granule is an eighth of a cylinder. If BOOT/SYS doesn't give a usable size, the partition is
 * taken to have the rest of the disk's heads, and the number isn't certain.
 *
 * @param firstEntrySector the first sector of directory entries, whose first entry is BOOT/SYS.
 * @param availableHeads the number of heads from the partition's first to the disk's last.
 */
function getDosplusHeadCount(firstEntrySector: Uint8Array | undefined,
                             availableHeads: number): {headCount: number, certain: boolean} {

    const maxHeads = Math.min(availableHeads, DOSPLUS_MAX_HEADS);
    if (firstEntrySector === undefined || !isActiveEntryNamed(firstEntrySector, 0, BOOT_SYS_RAW_FILENAME)) {
        return {headCount: maxHeads, certain: false};
    }
    const sectorsPerGranule = firstEntrySector[20] | (firstEntrySector[21] << 8);
    const headCount = sectorsPerGranule*DOSPLUS_GRANULES_PER_CYLINDER/HARD_DISK_SECTORS_PER_TRACK;
    const certain = Number.isInteger(headCount) && headCount >= 1 && headCount <= maxHeads;
    return {headCount: certain ? headCount : maxHeads, certain};
}

/**
 * The most sectors that a granule can have. The drive code table has five bits for it.
 */
const MAX_SECTORS_PER_GRANULE = 32;

/**
 * The number of sectors that LDOS's and TRSDOS 6's hard disk formatters give DIR/SYS: the whole cylinder
 * on a partition of one head, and what the directory can use on a taller one. See "Head count without a
 * media data block" in FLOPPY_FORMATS.md.
 */
const DIR_SECTORS_ONE_HEAD = HARD_DISK_SECTORS_PER_TRACK;
const DIR_SECTORS_MORE_HEADS = 34;

/**
 * The number of files that must be too big for their granules to rule out a granule size. One could be a
 * damaged entry.
 */
const MIN_OVERFLOWING_FILES = 2;

/**
 * The letters of the GAT's media data block, or undefined if it has no block.
 */
function getMediaDataLetters(gat: Uint8Array): string | undefined {
    if (gat[MEDIA_DATA_OFFSET] !== MEDIA_DATA_MARK) {
        return undefined;
    }
    const letters = String.fromCharCode(...gat.subarray(MEDIA_DATA_OFFSET + 1, MEDIA_DATA_OFFSET + 4));
    return /^[A-Z]{3}$/.test(letters) ? letters : undefined;
}

/**
 * The number of heads that the GAT's media data block gives, whatever its letters, or undefined if there's no
 * block or it disagrees with the rest of the GAT or with the boot sector. This uses only the fields that mean
 * the same to every driver (cylinders, heads, sectors, granules, and directory), and not the starting
 * cylinder and head, which some drivers leave out or use for something else.
 *
 * @param gat the partition's GAT, with the LDOS layout.
 * @param dirCylinder the directory cylinder that the boot sector gives.
 */
function getMediaDataHeadCount(gat: Uint8Array, dirCylinder: number): number | undefined {
    if (getMediaDataLetters(gat) === undefined) {
        return undefined;
    }
    const maxcyl = gat[0xFC];
    const headCount = (gat[0xFD] >> 5) + 1;
    const sectorsPerTrack = (gat[0xFD] & 0x1F) + 1;
    const granulesPerCylinder = (gat[0xFE] >> 5) + 1;
    const sectorsPerGranule = (gat[0xFE] & 0x1F) + 1;
    const dircyl = gat[0xFF];
    const agrees = maxcyl + 1 === gat[0xCC] + 35 &&
        dircyl === dirCylinder &&
        sectorsPerTrack === HARD_DISK_SECTORS_PER_TRACK &&
        granulesPerCylinder === (gat[0xCD] & 0x07) + 1 &&
        granulesPerCylinder*sectorsPerGranule === headCount*sectorsPerTrack;
    return agrees ? headCount : undefined;
}

/**
 * What the start of a partition of the LDOS family says about it.
 */
export interface PartitionStart {
    /** The directory's cylinder, from the partition's first. */
    dirCylinder: number;
    /** The number of cylinders, or undefined if the image ends before the directory, which has it. */
    cylinderCount: number | undefined;
}

/**
 * Read the start of a partition of the LDOS family, going by its boot sector, its GAT's version and size, and its
 * BOOT/SYS entry. It needn't be one that we can decode, and can run past the end of the disk. If the directory is past
 * the end, there's only the boot sector to go by.
 *
 * @return what it says, or undefined if no partition starts at this cylinder and head.
 */
export function readPartitionStart(disk: HardDisk, cylinder: number, head: number): PartitionStart | undefined {
    const bootSector = disk.readSector(cylinder, head, 0);
    if (bootSector === undefined || bootSector[1] !== BOOT_SECTOR_MAGIC_1) {
        return undefined;
    }
    const dirCylinder = bootSector[2] & 0x7F;
    const gat = disk.readSector(cylinder + dirCylinder, head, 0);
    const firstEntrySector = disk.readSector(cylinder + dirCylinder, head, 2);
    if (gat === undefined || firstEntrySector === undefined) {
        return bootSector[0] === BOOT_SECTOR_MAGIC_0 ? {dirCylinder, cylinderCount: undefined} : undefined;
    }
    const cylinderCount = gat[0xCC] + 35;
    const isStart = (HARD_DISK_DOS_VERSIONS.includes(gat[0xCB]) || DOSPLUS_3_VERSIONS.includes(gat[0xCB])) &&
        dirCylinder < cylinderCount && isActiveEntryNamed(firstEntrySector, 0, BOOT_SYS_RAW_FILENAME);
    return isStart ? {dirCylinder, cylinderCount} : undefined;
}

/**
 * Whether a partition of the LDOS family starts at this cylinder and head, and fits on the disk. It needn't be one that
 * we can decode.
 */
function isPartitionStart(disk: HardDisk, cylinder: number, head: number): boolean {
    const cylinderCount = readPartitionStart(disk, cylinder, head)?.cylinderCount;
    return cylinderCount !== undefined && cylinder + cylinderCount <= disk.getGeometry().cylinderCount;
}

/**
 * The most heads that a partition can have: up to the next head where another partition starts, on any of the
 * same cylinders, or to the disk's last.
 *
 * @param disk the disk.
 * @param cylinder the partition's first cylinder.
 * @param head the partition's first head.
 * @param cylinderCount the number of cylinders in the partition.
 */
function getAvailableHeads(disk: HardDisk, cylinder: number, head: number, cylinderCount: number): number {
    const diskHeadCount = disk.getGeometry().headCount;
    for (let laterHead = head + 1; laterHead < diskHeadCount; laterHead++) {
        for (let i = 0; i < cylinderCount; i++) {
            if (isPartitionStart(disk, cylinder + i, laterHead)) {
                return laterHead - head;
            }
        }
    }
    return diskHeadCount - head;
}

/**
 * Whether a partition's files fit in the granules that they were given, with the granule size that the partition
 * was decoded with. BOOT/SYS doesn't count: it's five sectors in one granule even when a granule has four.
 */
function filesFitGranules(trsdos: Trsdos): boolean {
    const overflowing = trsdos.getDirEntries(true).filter(entry =>
        entry.rawFilename !== BOOT_SYS_RAW_FILENAME &&
        entry.sectorCount > trsdos.getFileGranuleIndexes(entry).length*trsdos.sectorsPerGranule);
    return overflowing.length < MIN_OVERFLOWING_FILES;
}

/**
 * Work out the number of heads in an LDOS or TRSDOS 6 partition whose GAT has no usable media data block, by
 * trying each and ruling out those that contradict the disk: a partition on a later head, a granule size that
 * the DOS can't have, DIR/SYS's size, or files too big for their granules. If several are left, this returns the
 * tallest, so that nothing takes the heads for free space, and says that it isn't certain. See "Head count without
 * a media data block" in FLOPPY_FORMATS.md.
 *
 * @param disk the disk.
 * @param cylinder the partition's first cylinder.
 * @param head the partition's first head.
 * @param dirCylinder the directory's cylinder, relative to the partition.
 * @param cylinderCount the number of cylinders in the partition.
 * @param granulesPerCylinder the number of granules in each cylinder.
 * @return the heads, and whether it's the only number that fits, or undefined if the file system doesn't decode
 * with any.
 */
function inferHeadCount(disk: HardDisk, cylinder: number, head: number, dirCylinder: number, cylinderCount: number,
                        granulesPerCylinder: number): {headCount: number, certain: boolean} | undefined {

    const dirSysSector = disk.readSector(cylinder + dirCylinder, head, 3);
    const dirSectorCount = dirSysSector !== undefined && isActiveEntryNamed(dirSysSector, 0, DIR_SYS_RAW_FILENAME) ?
        dirSysSector[20] | (dirSysSector[21] << 8) : undefined;

    const decodable: number[] = [];
    const fitting: number[] = [];
    const availableHeads = getAvailableHeads(disk, cylinder, head, cylinderCount);
    for (let headCount = 1; headCount <= availableHeads; headCount++) {
        const partition = new HardDiskPartition(disk, cylinder, head, cylinderCount, headCount);
        const trsdos = decodeTrsdosHardDiskPartition(partition, dirCylinder, granulesPerCylinder);
        if (trsdos === undefined) {
            continue;
        }
        decodable.push(headCount);

        // Another size, which these formatters don't write, says nothing.
        const dirSysFits = dirSectorCount === DIR_SECTORS_ONE_HEAD ? headCount === 1 :
            dirSectorCount === DIR_SECTORS_MORE_HEADS ? headCount > 1 : true;
        if (trsdos.sectorsPerGranule <= MAX_SECTORS_PER_GRANULE && dirSysFits && filesFitGranules(trsdos)) {
            fitting.push(headCount);
        }
    }

    const headCount = fitting.at(-1) ?? decodable.at(-1);
    return headCount === undefined ? undefined : {headCount, certain: fitting.length === 1};
}

/**
 * The size and shape of a partition, as recorded in its GAT.
 */
interface PartitionLayout {
    cylinderCount: number;
    headCount: number;
    /**
     * Whether the disk settles the number of heads (see {@link HardDiskPartition.headCountCertain}).
     */
    headCountCertain: boolean;
    granulesPerCylinder: number;
    granulesPerDir: number;
}

/**
 * Work out a partition's layout from its GAT, or return undefined if the GAT doesn't describe a
 * partition that starts at the candidate position. If the GAT has a media data block with every field
 * filled in, they must agree with the candidate position and the boot sector. Otherwise the GAT must
 * be from a DOS that we know (see HARD_DISK_DOS_VERSIONS and DOSPLUS_3_VERSIONS), and the number of heads
 * comes from the shape in another driver's block (see getMediaDataHeadCount()), or else from what fits
 * the rest of the disk (see inferHeadCount()). DOSPLUS's partitions have no block, and record their heads
 * elsewhere (see getDosplusHeadCount()).
 *
 * @param gat the sector that the boot sector points to.
 * @param disk the disk.
 * @param cylinder the candidate partition's first cylinder.
 * @param head the candidate partition's first head.
 * @param dirCylinder the directory cylinder that the boot sector gives.
 */
function getPartitionLayout(gat: Uint8Array, disk: HardDisk, cylinder: number, head: number,
                            dirCylinder: number): PartitionLayout | undefined {

    const diskGeometry = disk.getGeometry();

    let layout: PartitionLayout;
    if (getMediaDataLetters(gat) === MEDIA_DATA_FULL_LETTERS) {
        // These are bytes 3 to 9 of the drive code table, described in the TRSDOS 6 programmer's guide.
        const flag1 = gat[0xF9];
        const flag2 = gat[0xFA];
        const curcyl = gat[0xFB];
        const maxcyl = gat[0xFC];
        const geometryByte = gat[0xFD];
        const granuleByte = gat[0xFE];
        const dircyl = gat[0xFF];

        if ((flag2 & DOUBLE_CYLINDER_BIT) !== 0 || (gat[0xCD] & DOUBLE_CYLINDER_BIT) !== 0) {
            TRS80_BASE_LOGGER.warn(`Skipping the hard disk partition at cylinder ${cylinder} head ${head}: ` +
                "its logical cylinders are two physical cylinders, which isn't supported");
            return undefined;
        }

        const startCylinder = ((flag1 & 0x03) << 8) | curcyl;
        const startHead = flag2 & 0x0F;
        const headCount = (geometryByte >> 5) + 1;
        const sectorsPerTrack = (geometryByte & 0x1F) + 1;
        const granulesPerCylinder = (granuleByte >> 5) + 1;
        const sectorsPerGranule = (granuleByte & 0x1F) + 1;
        const agrees = startCylinder === cylinder && startHead === head && dircyl === dirCylinder &&
            sectorsPerTrack === HARD_DISK_SECTORS_PER_TRACK &&
            granulesPerCylinder*sectorsPerGranule === headCount*sectorsPerTrack;
        if (!agrees) {
            return undefined;
        }

        layout = {cylinderCount: maxcyl + 1, headCount, headCountCertain: true, granulesPerCylinder,
            granulesPerDir: granulesPerCylinder};
    } else {
        // Silently skip a GAT that has the bit or that isn't from one of these DOSes, because it's
        // probably not a GAT at all, or it's another DOS's.
        const version = gat[0xCB];
        const cylinderCount = gat[0xCC] + 35;
        let headCount: number;
        let headCountCertain = true;
        let granulesPerCylinder: number;
        let granulesPerDir: number;
        if (HARD_DISK_DOS_VERSIONS.includes(version)) {
            if ((gat[0xCD] & DOUBLE_CYLINDER_BIT) !== 0) {
                return undefined;
            }
            granulesPerCylinder = (gat[0xCD] & 0x07) + 1;
            granulesPerDir = granulesPerCylinder;

            const mediaDataHeadCount = getMediaDataHeadCount(gat, dirCylinder);
            if (mediaDataHeadCount !== undefined) {
                headCount = mediaDataHeadCount;
            } else {
                const inferred = inferHeadCount(disk, cylinder, head, dirCylinder, cylinderCount, granulesPerCylinder);
                if (inferred === undefined) {
                    return undefined;
                }
                headCount = inferred.headCount;
                headCountCertain = inferred.certain;
            }
        } else if (DOSPLUS_3_VERSIONS.includes(version)) {
            const recorded = getDosplusHeadCount(disk.readSector(cylinder + dirCylinder, head, 2),
                diskGeometry.headCount - head);
            headCount = recorded.headCount;
            headCountCertain = recorded.certain;
            granulesPerCylinder = DOSPLUS_GRANULES_PER_CYLINDER;
            granulesPerDir = compactDirGranules(headCount*HARD_DISK_SECTORS_PER_TRACK, granulesPerCylinder);
        } else {
            return undefined;
        }

        layout = {cylinderCount, headCount, headCountCertain, granulesPerCylinder, granulesPerDir};
    }

    const fits = cylinder + layout.cylinderCount <= diskGeometry.cylinderCount &&
        head + layout.headCount <= diskGeometry.headCount &&
        dirCylinder < layout.cylinderCount;
    return fits ? layout : undefined;
}

/**
 * Find the partitions with LDOS's layout on a hard disk (LDOS, LS-DOS and DOSPLUS 3), in disk order
 * (by cylinder, then head).
 *
 * Every partition starts with a boot sector, whose second byte is FE and whose third is the
 * directory cylinder (relative to the partition), so look for those at every head of every cylinder.
 * The GAT is sector 0 of the directory cylinder; cylinder 0 also holds a stale copy of it, so only
 * a GAT that a boot sector points to counts. A candidate is a partition only if its file system
 * decodes (see decodeTrsdosHardDiskPartition()), so other DOSes' disks, and sectors that happen to
 * start with these bytes, yield nothing. A partition that overlaps an earlier one is dropped. See
 * "Hard disk images" in FLOPPY_FORMATS.md.
 */
export function findLdosPartitions(disk: HardDisk): DecodedPartition[] {
    return nameDecodedPartitions(findLdosPartitionFileSystems(disk));
}

/**
 * Find the partitions of a hard disk with any file system we can read, in disk order (by cylinder, then
 * head): those of the LDOS family (see {@link findLdosPartitions}), those of NEWDOS/80 (see
 * {@link findNewdos80Partitions}), and those of MultiDOS (see {@link findMultidosPartitions}). A partition
 * that overlaps an earlier one is dropped.
 */
export function findHardDiskPartitions(disk: HardDisk): DecodedPartition[] {
    const found = findLdosPartitionFileSystems(disk);
    for (const newdos80 of findNewdos80Partitions(disk)) {
        const overlapped = found.some(other => other.partition.overlaps(newdos80.partition));
        if (overlapped) {
            TRS80_BASE_LOGGER.warn(`Skipping the NEWDOS/80 partition at ${newdos80.partition.describeLocation()} ` +
                "because it overlaps an LDOS-style partition");
            continue;
        }
        found.push(newdos80);
    }
    for (const multidos of findMultidosPartitions(disk)) {
        const overlapped = found.some(other => other.partition.overlaps(multidos.partition));
        if (overlapped) {
            TRS80_BASE_LOGGER.warn(`Skipping the MultiDOS partition at cylinder ${multidos.partition.cylinderOffset} ` +
                `head ${multidos.partition.headOffset} because it overlaps another DOS's partition`);
            continue;
        }
        found.push(multidos);
    }
    found.sort((a, b) => a.partition.cylinderOffset - b.partition.cylinderOffset ||
        a.partition.headOffset - b.partition.headOffset);

    return nameDecodedPartitions(found);
}

/**
 * Give each partition its disk name and a directory name, in the order given.
 */
function nameDecodedPartitions(found: {partition: HardDiskPartition, trsdos: Trsdos}[]): DecodedPartition[] {
    const diskNames = found.map(({trsdos}) => {
        const gatInfo = trsdos.getGatInfo();
        return typeof gatInfo === "string" ? "" : gatInfo.name;
    });
    const directoryNames = makeDirectoryNames(diskNames);

    return found.map(({partition, trsdos}, index) => ({
        partition,
        trsdos,
        diskName: diskNames[index],
        directoryName: directoryNames[index],
    }));
}

/**
 * The partitions of {@link findLdosPartitions}, without their names.
 */
function findLdosPartitionFileSystems(disk: HardDisk): {partition: HardDiskPartition, trsdos: Trsdos}[] {
    const diskGeometry = disk.getGeometry();
    const ldosPartitions: {partition: HardDiskPartition, trsdos: Trsdos}[] = [];

    for (let cylinder = 0; cylinder < diskGeometry.cylinderCount; cylinder++) {
        for (let head = 0; head < diskGeometry.headCount; head++) {
            const bootSector = disk.readSector(cylinder, head, 0);
            if (bootSector === undefined || bootSector[1] !== BOOT_SECTOR_MAGIC_1) {
                continue;
            }

            const dirCylinder = bootSector[2] & 0x7F;
            const gat = disk.readSector(cylinder + dirCylinder, head, 0);
            if (gat === undefined) {
                continue;
            }
            const layout = getPartitionLayout(gat, disk, cylinder, head, dirCylinder);
            if (layout === undefined) {
                continue;
            }

            const partition = new HardDiskPartition(disk, cylinder, head, layout.cylinderCount, layout.headCount,
                layout.headCountCertain);
            const trsdos = decodeTrsdosHardDiskPartition(partition, dirCylinder, layout.granulesPerCylinder,
                layout.granulesPerDir);
            if (trsdos === undefined) {
                continue;
            }

            const overlapped = ldosPartitions.some(other => other.partition.overlaps(partition));
            if (overlapped) {
                TRS80_BASE_LOGGER.warn(`Skipping the hard disk partition at cylinder ${cylinder} head ${head} ` +
                    "because it overlaps an earlier one");
                continue;
            }

            ldosPartitions.push({partition, trsdos});
        }
    }

    return ldosPartitions;
}
