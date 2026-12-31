import {Density, SectorPosition} from "./FloppyDisk.js";
import {DosFamily} from "./DosName.js";
import {type PdriveHardDiskSlot, readPdriveHardDiskSlots, readPdriveTable} from "./Pdrive.js";
import {trsdos23SystemFilename, type Trsdos, TrsdosVersion} from "./Trsdos.js";

/**
 * The most lumps that a disk can have and still have a granule existence table in its GAT (bytes
 * 0x60-0xBF). With more, the allocation table runs through 0xBF. See "Writing NEWDOS/80" in
 * FLOPPY_FORMATS.md.
 */
export const NEWDOS80_MAX_LUMPS_WITH_EXISTENCE_TABLE = 96;

/**
 * The most lumps that the GAT can hold: its bytes 0x00-0xBF.
 */
export const NEWDOS80_MAX_LUMPS = 192;

/**
 * The highest lump number that a directory entry's extent can name (NEWDOS/80 Version 2.0 manual, PDF
 * page 100).
 */
export const NEWDOS80_MAX_EXTENT_LUMP = 191;

/**
 * The HIT byte that holds how many directory entry sectors there are beyond the first 8: 0, 5, 10, 15
 * or 20. See "Writing NEWDOS/80" in FLOPPY_FORMATS.md.
 */
export const NEWDOS80_EXTRA_DIR_SECTORS_OFFSET = 0x1F;

// The GAT byte that holds the DOS's version marker, and its values for NEWDOS/80 versions 1.0 and 2.
const GAT_VERSION_OFFSET = 0xCB;
const GAT_VERSION_NEWDOS80_V1 = 0x80;
const GAT_VERSION_NEWDOS80_V2 = 0x82;
// TRSDOS 2.x's value, which NEWDOS/80 1.0's FORMAT also writes in single density when DoubleZap 1.10 is
// installed. Its boot sector is still version 1.0's. See "What each FORMAT writes, from Ira's bare disks" in
// FLOPPY_FORMATS.md.
const GAT_VERSION_TRSDOS_2 = 0x21;

// The only layout that NEWDOS/80 version 1.0 disks are written in: single density, one side, 10 sectors and two
// granules to a lump, which is a cylinder. See "Version 1.0's own writes" in FLOPPY_FORMATS.md.
const NEWDOS80_V1_SECTORS_PER_CYLINDER = 10;
const NEWDOS80_V1_GRANULES_PER_LUMP = 2;

// The offset in the GAT of the granule existence table, one byte per lump.
const GAT_EXISTENCE_OFFSET = 0x60;

// The sectors in a NEWDOS/80 granule.
const NEWDOS80_SECTORS_PER_GRANULE = 5;

// The directory sectors that every NEWDOS/80 directory has beyond the GAT and HIT.
const NEWDOS80_BASE_DIR_ENTRY_SECTORS = 8;

/**
 * The number of lumps that the DOS may allocate on a disk: the layout's lump count, or the lump
 * count in the disk's PDRIVE table if there's one and it's smaller. Granules in lumps at or past
 * this are never allocated or freed. A hard disk partition's lumps come from its PDRIVE slot to begin with. See
 * "Writing NEWDOS/80" in FLOPPY_FORMATS.md.
 */
export function newdos80DosLumpCount(trsdos: Trsdos): number {
    if (trsdos.newdos80Partition !== undefined) {
        // This is the table's count already.
        return trsdos.lumpCount;
    }
    const table = readPdriveTable(trsdos.disk);
    if (table?.lumpCount !== undefined && table.lumpCount < trsdos.lumpCount) {
        return table.lumpCount;
    }
    return trsdos.lumpCount;
}

/**
 * Whether the GAT has a granule existence table at 0x60: the disk has 96 lumps or fewer, and GAT
 * byte 0x60 isn't 0xFF. A table's first byte is lump 0's, which always has a granule that exists
 * (the boot sector's), so 0xFF there means that whatever formatted the disk wrote no table, and the
 * DOS's own DIRCHECK reads it that way. See "Writing NEWDOS/80" in FLOPPY_FORMATS.md.
 *
 * @param trsdos the file system.
 * @param gatBytes the raw bytes of the GAT sector.
 */
export function newdos80HasExistenceTable(trsdos: Trsdos, gatBytes: Uint8Array): boolean {
    return trsdos.lumpCount <= NEWDOS80_MAX_LUMPS_WITH_EXISTENCE_TABLE &&
        (gatBytes[GAT_EXISTENCE_OFFSET] ?? 0) !== 0xFF;
}

/**
 * Whether the DOS must never allocate (or free) a granule: it's in a lump past what the DOS
 * allocates, or past the end of the volume, or the GAT's existence table, if it has one
 * ({@link newdos80HasExistenceTable}), says it doesn't exist. See "Writing NEWDOS/80" in FLOPPY_FORMATS.md.
 *
 * @param trsdos the file system.
 * @param gatBytes the raw bytes of the GAT sector.
 * @param dosLumpCount the lumps the DOS allocates, from {@link newdos80DosLumpCount} (which reads the disk, so
 * the caller works it out once).
 * @param lump the lump.
 * @param granule the granule within the lump.
 */
export function newdos80GranuleNeverAllocated(trsdos: Trsdos, gatBytes: Uint8Array, dosLumpCount: number,
                                              lump: number, granule: number): boolean {

    if (lump >= dosLumpCount) {
        return true;
    }
    if (lump*trsdos.granulesPerLump + granule >= trsdos.granuleCount) {
        // Past the end of a hard disk partition, in its partial last lump.
        return true;
    }
    if (!newdos80HasExistenceTable(trsdos, gatBytes)) {
        return false;
    }
    const existence = gatBytes[GAT_EXISTENCE_OFFSET + lump] ?? 0;
    return ((existence >> granule) & 1) !== 0;
}

/**
 * Whether the HIT's byte 0x1F agrees with the size of the directory that we decoded: the directory
 * is 8 entry sectors plus that byte. False if the HIT can't be read. See "Writing NEWDOS/80" in
 * FLOPPY_FORMATS.md.
 */
export function newdos80DirectorySizeRecorded(trsdos: Trsdos): boolean {
    const hitInfo = trsdos.getHitInfo();
    if (typeof hitInfo === "string") {
        return false;
    }
    const extra = hitInfo.hit[NEWDOS80_EXTRA_DIR_SECTORS_OFFSET];
    if (extra === undefined) {
        return false;
    }
    const entrySectors = trsdos.dirSectorCount - 2;
    return entrySectors === NEWDOS80_BASE_DIR_ENTRY_SECTORS + extra;
}

/**
 * Check a decoded disk's PDRIVE table against the layout we decoded. Only a system disk's table is checked: on a
 * data disk, sector 2 of cylinder 0 is whatever the disk it was copied or formatted from left there, not a
 * description of this disk. The directory's size (DDGA, or DDSA in a version 3 table) isn't checked: FORMAT uses it
 * to make a new directory, and the HIT, which {@link newdos80LayoutProblem} checks first
 * ({@link newdos80DirectorySizeRecorded}), says how big this one is. See "Writing NEWDOS/80" in FLOPPY_FORMATS.md.
 *
 * @return a message naming the first disagreement, or undefined if the table agrees or there is none.
 */
function pdriveProblem(trsdos: Trsdos): string | undefined {
    if (!trsdos.isSystemDisk()) {
        return undefined;
    }
    const table = readPdriveTable(trsdos.disk);
    if (table === undefined) {
        return undefined;
    }

    const kFlag = trsdos.firstDataCylinder === 1;
    // A version 3 table gives the granule size.
    const sizeChecks: [string, number | boolean, number | boolean][] = table.sectorsPerGranule !== undefined ?
        [["SPG", table.sectorsPerGranule, trsdos.sectorsPerGranule]] : [];
    const checks: [string, number | boolean, number | boolean][] = [
        ["GPL", table.granulesPerLump, trsdos.granulesPerLump],
        ["SPT", table.sectorsPerTrack, trsdos.sectorsPerCylinder],
        ["DDSL", table.dirStartLump, trsdos.dirLumpNumber],
        ...sizeChecks,
        ["the K flag of TI", table.track0OtherDensity, kFlag],
        ["the I flag of TI", table.sectorOneLowest, false],
        ["the J flag of TI", table.trackOneLowest, false],
    ];
    for (const [name, tableValue, layoutValue] of checks) {
        if (tableValue !== layoutValue) {
            return `The disk's PDRIVE table says ${name}=${tableValue}, but the disk is laid out with ` +
                `${name}=${layoutValue}, so writing it isn't supported.`;
        }
    }

    // Whether the GAT's bytes 0x60-0xBF are allocation or existence depends on the lump count.
    const tableLumps = table.lumpCount ?? 0;
    const tableHasExistence = tableLumps <= NEWDOS80_MAX_LUMPS_WITH_EXISTENCE_TABLE;
    const layoutHasExistence = trsdos.lumpCount <= NEWDOS80_MAX_LUMPS_WITH_EXISTENCE_TABLE;
    if (tableHasExistence !== layoutHasExistence) {
        return `The disk's PDRIVE table says it has ${tableLumps} lumps, but the disk is laid out with ` +
            `${trsdos.lumpCount}, which changes what the GAT's bytes 0x60-0xBF mean, so writing it isn't supported.`;
    }
    return undefined;
}

/**
 * Whether the disk's DOS is NEWDOS/80 version 1.0, whose files are written with byte 1 = 0 rather than version
 * 2's 0x20. The DOS the disk names decides: a version 1.0 system, or a version 2 one (on a disk that version 1.0
 * formatted, say). A disk that names no NEWDOS/80 release (written with --dos newdos-80) goes by its GAT's byte
 * 0xCB, which is 0x80 for version 1.0's FORMAT. See "Writing NEWDOS/80" in FLOPPY_FORMATS.md.
 */
export function newdos80IsVersion1(trsdos: Trsdos): boolean {
    const name = trsdos.dosName;
    if (name.family === DosFamily.NEWDOS_80 && name.versions.length > 0) {
        return name.versions.every(version => version.major() === 1);
    }
    const gat = trsdos.disk.readSector(trsdos.getGatPosition());
    return gat?.data[GAT_VERSION_OFFSET] === GAT_VERSION_NEWDOS80_V1;
}

// Circle J's DoubleZap for NEWDOS/80 1.0: a single-density cylinder 0 of 10 sectors, then 18 double-density sectors
// to a track, and lumps of two 5-sector granules counted from cylinder 1.
const DOUBLEZAP_SECTORS_PER_TRACK = 18;
const DOUBLEZAP_BOOT_TRACK_SECTORS = 10;
const DOUBLEZAP_SECTORS_PER_GRANULE = 5;
const DOUBLEZAP_GRANULES_PER_LUMP = 2;

/**
 * Whether a double-density disk that NEWDOS/80 version 1.0 formatted is in the layout of Circle J's DoubleZap
 * (versions 1.10, 2.00 and 2.10 alike): cylinder 0 single density with 10 sectors, every other track double
 * density with 18, one side, and lumps of two 5-sector granules counted from cylinder 1. DoubleZap 2.10 itself
 * writes them as NEWDOS/80 version 1.0 does (measured in the emulator); see "Writing NEWDOS/80 1.0 with DoubleZap"
 * in FLOPPY_FORMATS.md.
 */
function isDoubleZapLayout(trsdos: Trsdos): boolean {
    const geometry = trsdos.geometry;
    const bootTrack = geometry.bootTrack;
    return geometry.modalDataDensity === Density.DOUBLE &&
        geometry.modalDataSectorSpan === DOUBLEZAP_SECTORS_PER_TRACK &&
        geometry.sideCount === 1 && geometry.cylinder0Differs &&
        bootTrack !== undefined && bootTrack.modalDensity === Density.SINGLE && !bootTrack.mixedDensity &&
        bootTrack.sectorSpan() === DOUBLEZAP_BOOT_TRACK_SECTORS &&
        trsdos.allocationSides === 1 && trsdos.firstDataCylinder === 1 &&
        trsdos.sectorsPerGranule === DOUBLEZAP_SECTORS_PER_GRANULE &&
        trsdos.granulesPerLump === DOUBLEZAP_GRANULES_PER_LUMP && !trsdos.lumpsAreCylinders;
}

/**
 * Why a disk that NEWDOS/80 version 1.0 formatted (GAT byte 0xCB = 0x80, or 0x21 with version 1.0's boot sector
 * when DoubleZap 1.10 was installed) isn't in the one version 1.0 layout we write, or undefined if it is. That's
 * single density and single sided, with lumps of two granules that are cylinders, starting at cylinder 0: what
 * Ira's disks made by version 1.0 itself show. The others are refused:
 *
 * - Double density, which version 1.0 has only through third-party patches such as DoubleZap, and whose
 *   double-sided disks store their sectors in an order that version 2 can't read (NEWDOS/80 Version 2.0 manual,
 *   PDF page 189).
 * - Single density on two sides (`SPT=20,GPL=4` by the same page), which no disk in our collection shows.
 * - A disk with a PDRIVE table, which version 1.0 doesn't write: the disks named version 1.0 that have one are
 *   NEWDOS/86 disks formatted by it.
 *
 * A version 1.0 system disk that another DOS formatted (see {@link isNewdos80SystemOnForeignFormat}) is held to
 * the same layout.
 *
 * See "Writing NEWDOS/80" in FLOPPY_FORMATS.md.
 *
 * @param markerText GAT byte 0xCB, as hex for the user.
 * @param formattedByNewdos80 whether GAT byte 0xCB is version 1.0's own, for the message.
 */
function version1LayoutProblem(trsdos: Trsdos, markerText: string, formattedByNewdos80: boolean): string | undefined {
    const prefix = formattedByNewdos80 ?
        `This disk was formatted by NEWDOS/80 version 1.0 (GAT byte 0xCB is ${markerText})` :
        `This is a NEWDOS/80 version 1.0 system disk that another DOS formatted (GAT byte 0xCB is ${markerText})`;
    const singleDensity = trsdos.geometry.modalDataDensity === Density.SINGLE && !trsdos.geometry.cylinder0Differs;
    if (!singleDensity) {
        if (isDoubleZapLayout(trsdos)) {
            return readPdriveTable(trsdos.disk) === undefined ? undefined :
                `${prefix}, but it has a PDRIVE table, which version 1.0 doesn't write, so it may be another ` +
                "DOS's disk, and writing it isn't supported.";
        }
        return `${prefix}, but it's double density in a layout other than Circle J's DoubleZap's, the one ` +
            "version 1.0 double-density layout we write, so writing it isn't supported.";
    }
    const isSingleSidedCylinderLayout = trsdos.allocationSides === 1 &&
        trsdos.sectorsPerCylinder === NEWDOS80_V1_SECTORS_PER_CYLINDER &&
        trsdos.granulesPerLump === NEWDOS80_V1_GRANULES_PER_LUMP && trsdos.lumpsAreCylinders &&
        trsdos.firstDataCylinder === 0;
    if (!isSingleSidedCylinderLayout) {
        return `${prefix}, but it isn't single sided with 10 sectors and two granules to a cylinder, the one ` +
            "version 1.0 layout we write, so writing it isn't supported.";
    }
    const table = readPdriveTable(trsdos.disk);
    if (table !== undefined) {
        return `${prefix}, but it has a PDRIVE table, which version 1.0 doesn't write, so it may be another ` +
            "DOS's disk, and writing it isn't supported.";
    }
    return undefined;
}

/**
 * Whether the GAT could be that of a disk of {@link lumpCount} lumps, at most 96, that has a granule
 * existence table at 0x60, as NEWDOS/80's FORMAT writes it: every allocation byte from lump
 * {@link lumpCount} to 0x5F is 0xFF (past the formatted lumps), so is every existence byte from
 * 0x60 + {@link lumpCount} to 0xBF, and below that each lump's existence bits are among its allocation
 * bits. See "Writing NEWDOS/80" in FLOPPY_FORMATS.md.
 *
 * @param gatBytes the raw bytes of the GAT sector.
 * @param lumpCount the lump count to try, 0 to 96.
 * @param granulesPerLump the granules per lump, whose bits the existence rule compares.
 */
function fitsExistenceTableGat(gatBytes: Uint8Array, lumpCount: number, granulesPerLump: number): boolean {
    const mask = (1 << granulesPerLump) - 1;
    for (let lump = 0; lump < NEWDOS80_MAX_LUMPS_WITH_EXISTENCE_TABLE; lump++) {
        const allocation = gatBytes[lump] ?? 0;
        const existence = gatBytes[GAT_EXISTENCE_OFFSET + lump] ?? 0;
        if (lump < lumpCount) {
            if ((existence & mask & ~allocation) !== 0) {
                return false;
            }
        } else if (allocation !== 0xFF || existence !== 0xFF) {
            return false;
        }
    }
    return true;
}

/**
 * Why a disk of more than 96 lumps with no PDRIVE table can't be shown to have a GAT that runs through
 * 0xBF, or undefined if it can. Only a system disk has a PDRIVE table, so this is how a NEWDOS/80 data
 * disk that big is written. The image must not be a smaller disk imaged with extra cylinders, whose
 * GAT bytes from 0x60 are its existence table, not the allocation of lumps 96 and up. So:
 *
 * - The GAT ends where the image does: the last lump has a free granule, and the bytes past it, to 0xBF,
 *   are 0xFF. (A disk imaged with extra cylinders has 0xFF for its missing lumps.)
 * - The GAT can't be read as one of 96 lumps or fewer with an existence table (see
 *   {@link fitsExistenceTableGat}), for any lump count. NEWDOS/80's FORMAT writes such a GAT for every
 *   disk of up to 96 lumps, and allocation keeps it so, since a non-existent granule is always marked used.
 * - Every sector of every lump is on the image, so its cylinders are formatted in the layout.
 *
 * A disk that is really this big but fails (its last lump full, say) is refused, which is safe.
 * See "Writing NEWDOS/80" in FLOPPY_FORMATS.md.
 *
 * @param trsdos the file system, of more than 96 lumps.
 * @param gatBytes the raw bytes of the GAT sector.
 */
function unprovenExtendedGatMessage(trsdos: Trsdos, gatBytes: Uint8Array): string | undefined {
    const lumpCount = trsdos.lumpCount;
    const prefix = `This disk has ${lumpCount} lumps and no PDRIVE table`;
    const mask = (1 << trsdos.granulesPerLump) - 1;

    const lastLumpHasFreeGranule = ((gatBytes[lumpCount - 1] ?? 0xFF) & mask) !== mask;
    let pastEndIsUsed = true;
    for (let lump = lumpCount; lump < NEWDOS80_MAX_LUMPS; lump++) {
        if (gatBytes[lump] !== 0xFF) {
            pastEndIsUsed = false;
        }
    }
    if (!lastLumpHasFreeGranule || !pastEndIsUsed) {
        return `${prefix}, and its GAT doesn't end at lump ${lumpCount - 1}, so it may be a smaller disk ` +
            "imaged with extra cylinders, and writing it isn't supported.";
    }

    for (let smallerCount = 0; smallerCount <= NEWDOS80_MAX_LUMPS_WITH_EXISTENCE_TABLE; smallerCount++) {
        const fits = fitsExistenceTableGat(gatBytes, smallerCount, trsdos.granulesPerLump);
        if (fits) {
            return `${prefix}, and its GAT also reads as that of a ${smallerCount}-lump disk imaged with ` +
                "extra cylinders, so writing it isn't supported.";
        }
    }

    for (let lump = 0; lump < lumpCount; lump++) {
        const positions = trsdos.getExtentSectorPositions([
            {lump, granuleOffset: 0, granuleCount: trsdos.granulesPerLump},
        ]);
        for (const position of positions) {
            const sectorData = trsdos.disk.readSector(position);
            if (sectorData === undefined) {
                return `${prefix}, and sector ${position.sectorNumber} of cylinder ${position.cylinderNumber}, ` +
                    `side ${position.side} (in lump ${lump}) isn't on the image, so writing it isn't supported.`;
            }
        }
    }
    return undefined;
}

/**
 * The most sectors that the directory of a hard disk partition can have, GAT and HIT included. One more, and the last
 * directory sector's first entry would have its hash in the HIT byte that holds the directory's size.
 */
const NEWDOS80_MAX_PARTITION_DIR_SECTORS = 33;

/**
 * The slot that describes how a partition was formatted, which FORMAT leaves in the partition's own sector 2 as
 * slot 0 of a table, or undefined if there isn't one there. At the start of the disk this is the disk's table, whose
 * slot 0 is that partition's. See "Writing NEWDOS/80 hard disks" in FLOPPY_FORMATS.md.
 */
function readPartitionOwnSlot(trsdos: Trsdos, slot: PdriveHardDiskSlot): PdriveHardDiskSlot | undefined {
    const slots = readPdriveHardDiskSlots((cylinder, _head, sector) =>
        trsdos.disk.readSector(SectorPosition.make(cylinder, 0, sector))?.data);
    return slots.find(own => own.slot === 0 && own.head === slot.head && own.headCount === slot.headCount);
}

/**
 * Why we won't write a partition of a NEWDOS/80 hard disk, or undefined if we will. The partition was decoded with
 * the sizes in its PDRIVE slot, so this looks for anything else on it that disagrees with them: its GAT must be
 * version 2's, end where the partition does (0xFF for the lumps past the last, and used bits for the granules that a
 * partial last lump lacks), and the slot that FORMAT left on the partition itself must have the same sizes. See
 * "Writing NEWDOS/80 hard disks" in FLOPPY_FORMATS.md.
 *
 * @param trsdos the file system, decoded as a partition.
 * @param slot the partition's slot in the disk's PDRIVE table.
 * @return one or two sentences for the user, ending in a period, or undefined.
 */
function newdos80PartitionProblem(trsdos: Trsdos, slot: PdriveHardDiskSlot): string | undefined {
    const gat = trsdos.disk.readSector(trsdos.getGatPosition())?.data;
    const marker = gat?.[GAT_VERSION_OFFSET];
    if (gat === undefined || marker !== GAT_VERSION_NEWDOS80_V2) {
        const markerText = marker === undefined ? "unreadable" : "0x" + marker.toString(16).toUpperCase().padStart(2, "0");
        return `This partition's GAT wasn't written by NEWDOS/80 version 2 (byte 0xCB is ${markerText}), ` +
            "so writing it isn't supported.";
    }

    if (trsdos.lumpCount > NEWDOS80_MAX_LUMPS) {
        return `This partition has ${trsdos.lumpCount} lumps, but NEWDOS/80's GAT holds at most ` +
            `${NEWDOS80_MAX_LUMPS}, so writing it isn't supported.`;
    }

    if (trsdos.dirSectorCount > NEWDOS80_MAX_PARTITION_DIR_SECTORS || !newdos80DirectorySizeRecorded(trsdos)) {
        return "The directory size that this partition's HIT records (byte 0x1F) isn't one that NEWDOS/80 makes, " +
            "so writing it isn't supported.";
    }

    const gatEnd = newdos80HasExistenceTable(trsdos, gat) ? GAT_EXISTENCE_OFFSET : NEWDOS80_MAX_LUMPS;
    let gatEndsWithPartition = gat.subarray(trsdos.lumpCount, gatEnd).every(byte => byte === 0xFF);
    for (let index = trsdos.granuleCount; index < trsdos.lumpCount*trsdos.granulesPerLump; index++) {
        const used = ((gat[Math.floor(index/trsdos.granulesPerLump)] ?? 0) >> (index % trsdos.granulesPerLump)) & 1;
        if (used === 0) {
            gatEndsWithPartition = false;
        }
    }
    if (!gatEndsWithPartition) {
        return "This partition's GAT doesn't end where the PDRIVE table says that the partition does, so writing it " +
            "isn't supported.";
    }

    const ownSlot = readPartitionOwnSlot(trsdos, slot);
    if (ownSlot !== undefined) {
        const checks: [string, number, number][] = [
            ["sectors per granule", ownSlot.sectorsPerGranule, slot.sectorsPerGranule],
            ["granules per lump", ownSlot.granulesPerLump, slot.granulesPerLump],
            ["lumps", ownSlot.lumpCount, slot.lumpCount],
            ["cylinders", ownSlot.cylinderCount, slot.cylinderCount],
            ["sectors", ownSlot.sectorCount, slot.sectorCount],
        ];
        for (const [what, ownValue, tableValue] of checks) {
            if (ownValue !== tableValue) {
                return `This partition was formatted with ${ownValue} ${what}, but the disk's PDRIVE table says ` +
                    `${tableValue}, so writing it isn't supported.`;
            }
        }
        if (ownSlot.firstSector !== slot.firstSector) {
            return `This partition was formatted to start at sector ${ownSlot.firstSector} of its heads, but the ` +
                `disk's PDRIVE table says ${slot.firstSector}, so writing it isn't supported.`;
        }
    }
    return undefined;
}

/**
 * Whether the disk is a NEWDOS/80 system disk whatever its GAT's byte 0xCB says: its system files name NEWDOS/80
 * (version 1.0 or 2), and one of them is in its slot. Such a disk was formatted by another DOS or a utility,
 * or had the byte changed since. NEWDOS/80 doesn't go by the byte: it takes the layout from PDRIVE, and its
 * own files are on these disks with its own marks. The rest of {@link newdos80LayoutProblem} still has to pass.
 * A disk that names no NEWDOS/80 (a data disk, or one written with --dos newdos-80) has only the byte to
 * say that the GAT is NEWDOS/80's, so it isn't covered. See "Writing NEWDOS/80" in FLOPPY_FORMATS.md.
 */
function isNewdos80SystemOnForeignFormat(trsdos: Trsdos): boolean {
    const name = trsdos.dosName;
    return name.family === DosFamily.NEWDOS_80 && name.versions.length > 0 &&
        name.versions.every(version => version.major() === 1 || version.major() === 2) &&
        newdos80IsSystemDisk(trsdos);
}

/**
 * Why we won't write a disk under NEWDOS/80's rules, or undefined if we will. The checks are in
 * order and the first failure is reported. See "Writing NEWDOS/80" in FLOPPY_FORMATS.md.
 *
 * @return one or two sentences for the user, ending in a period, or undefined.
 */
export function newdos80LayoutProblem(trsdos: Trsdos): string | undefined {
    if (trsdos.version !== TrsdosVersion.V2_3) {
        return "This disk isn't on the layout that NEWDOS/80 uses, so writing it isn't supported.";
    }
    if (trsdos.newdos80Partition !== undefined) {
        return newdos80PartitionProblem(trsdos, trsdos.newdos80Partition.slot);
    }

    // The decoder reads a double-density disk whose cylinder 0 isn't on the image as one that counts its
    // lumps from cylinder 1 (see generateNewdos80Candidates()). That reads its files, but the image isn't
    // the whole disk, and nothing on it says what cylinder 0 was.
    if (trsdos.firstDataCylinder === 1 && !trsdos.geometry.cylinder0Differs) {
        return "The image has no cylinder 0, and the disk was read as one whose lumps start at cylinder 1, " +
            "so writing it isn't supported.";
    }

    const gat = trsdos.disk.readSector(trsdos.getGatPosition());
    const marker = gat?.data[GAT_VERSION_OFFSET];
    const markerText = marker === undefined ? "unreadable" : "0x" + marker.toString(16).toUpperCase().padStart(2, "0");
    const isDoubleZapSingleDensity = marker === GAT_VERSION_TRSDOS_2 && trsdos.hasNewdos80Version1BootSector();
    const formattedByVersion1 = marker === GAT_VERSION_NEWDOS80_V1 || isDoubleZapSingleDensity;
    const formattedByNewdos80 = marker === GAT_VERSION_NEWDOS80_V2 || formattedByVersion1;
    if (gat === undefined || (!formattedByNewdos80 && !isNewdos80SystemOnForeignFormat(trsdos))) {
        return `This disk's GAT wasn't written by NEWDOS/80 version 1.0 or 2 (byte 0xCB is ${markerText}), ` +
            "and it isn't a NEWDOS/80 system disk, so writing it isn't supported.";
    }
    // On another DOS's format, the system on the disk says which version writes it.
    const isVersion1 = formattedByNewdos80 ? formattedByVersion1 : newdos80IsVersion1(trsdos);
    if (isVersion1) {
        const version1Message = version1LayoutProblem(trsdos, markerText, formattedByNewdos80);
        if (version1Message !== undefined) {
            return version1Message;
        }
    }

    if (trsdos.sectorsPerGranule !== NEWDOS80_SECTORS_PER_GRANULE) {
        return `This disk has ${trsdos.sectorsPerGranule} sectors per granule, not the 5 that NEWDOS/80 uses, ` +
            "so writing it isn't supported.";
    }

    if (trsdos.lumpCount > NEWDOS80_MAX_LUMPS) {
        return `This disk has ${trsdos.lumpCount} lumps, but NEWDOS/80's GAT holds at most ${NEWDOS80_MAX_LUMPS}, ` +
            "so writing it isn't supported.";
    }

    if (!newdos80DirectorySizeRecorded(trsdos)) {
        return "The directory size that the HIT records (byte 0x1F) doesn't match the directory we decoded, " +
            "so writing the disk isn't supported.";
    }

    const pdriveMessage = pdriveProblem(trsdos);
    if (pdriveMessage !== undefined) {
        return pdriveMessage;
    }

    const table = readPdriveTable(trsdos.disk);
    if (trsdos.lumpCount > NEWDOS80_MAX_LUMPS_WITH_EXISTENCE_TABLE && table === undefined) {
        const extendedGatMessage = unprovenExtendedGatMessage(trsdos, gat.data);
        if (extendedGatMessage !== undefined) {
            return extendedGatMessage;
        }
    }

    if (newdos80HasExistenceTable(trsdos, gat.data)) {
        const mask = (1 << trsdos.granulesPerLump) - 1;
        for (let lump = 0; lump < trsdos.lumpCount; lump++) {
            const allocation = gat.data[lump] ?? 0;
            const existence = (gat.data[GAT_EXISTENCE_OFFSET + lump] ?? 0) & mask;
            if ((existence & ~allocation) !== 0) {
                return `The GAT's existence table marks a granule of lump ${lump} as non-existent, ` +
                    "but its allocation bit isn't set, so writing the disk isn't supported.";
            }
        }
    }

    return undefined;
}

/**
 * Whether the disk is a system disk: some live primary entry in one of the SYS0-SYS29 slots is named
 * that slot's system file. See "Writing NEWDOS/80" in FLOPPY_FORMATS.md.
 */
export function newdos80IsSystemDisk(trsdos: Trsdos): boolean {
    return trsdos.getDirectory().slots.some(slot => {
        if (slot.dirEntry.isExtendedEntry() || slot.hitIndex <= 1) {
            return false;
        }
        const name = trsdos23SystemFilename(slot.hitIndex);
        return name !== undefined && slot.dirEntry.rawFilename === name;
    });
}
