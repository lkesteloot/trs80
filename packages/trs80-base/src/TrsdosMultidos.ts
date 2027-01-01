import {assertNever} from "z80-base";
import {Density, type FloppyDisk, SectorPosition, TrackPosition} from "./FloppyDisk.js";
import {DosFamily, type DosName, dosNameToString, isUnknownDosName} from "./DosName.js";
import {
    BOOT_SYS_RAW_FILENAME, DIR_SYS_RAW_FILENAME, isActiveEntryNamed, type Trsdos, TrsdosVersion,
} from "./Trsdos.js";
import {ruleSetForDisk, trsdosRuleSetCliName, trsdosRuleSetToString, TrsdosRuleSet} from "./TrsdosRuleSet.js";

/**
 * The raw name of the entry that MultiDOS 1.x's FORMAT writes where other DOSes put BOOT/SYS, in mixed
 * case. It's FORMAT's marker, not a user file, so it's never deleted, renamed or replaced, and stays a
 * system file. See "Writing MultiDOS" in FLOPPY_FORMATS.md.
 */
export const MULTIDOS_MARKER_RAW_FILENAME = "NoDOS   Ind";

/**
 * The raw names of the files that can't be deleted, renamed, or restored, because the DOS needs them where they are.
 */
const PROTECTED_RAW_FILENAMES = ["BOOT    SYS", "DIR     SYS"];

/**
 * Whether a file must stay as it is, because the DOS needs it where it is: BOOT/SYS and DIR/SYS, and under
 * MultiDOS's rules the NoDOS/Ind marker entry that its FORMAT writes, which isn't a user file (see
 * {@link MULTIDOS_MARKER_RAW_FILENAME}).
 *
 * @param ruleSet the rules the disk is written under.
 * @param rawFilename the file's 11-character name as stored in its directory entry.
 */
export function isTrsdosProtectedRawFilename(ruleSet: TrsdosRuleSet, rawFilename: string): boolean {
    return PROTECTED_RAW_FILENAMES.includes(rawFilename) ||
        (isMultidosRuleSet(ruleSet) && rawFilename === MULTIDOS_MARKER_RAW_FILENAME);
}

/**
 * Whether a rule set is one of MultiDOS's: 1.x and 2.00, 2.10, or 4.01 and later (with Esoteric). They differ
 * only in what a directory entry's bytes 1, 2 and 16 to 19 hold, and share the rest: the system file slots, the
 * GAT, the layouts and KILL.
 */
export function isMultidosRuleSet(ruleSet: TrsdosRuleSet): boolean {
    switch (ruleSet) {
        case TrsdosRuleSet.MULTIDOS:
        case TrsdosRuleSet.MULTIDOS_2_10:
        case TrsdosRuleSet.MULTIDOS_4:
            return true;

        case TrsdosRuleSet.TRSDOS_2:
        case TrsdosRuleSet.TRSDOS_2_3B:
        case TrsdosRuleSet.TRSDOS_1_3:
        case TrsdosRuleSet.LDOS_5:
        case TrsdosRuleSet.TRSDOS_6:
        case TrsdosRuleSet.DOSPLUS:
        case TrsdosRuleSet.TRSDOS_2_7:
        case TrsdosRuleSet.NEWDOS_80:
        case TrsdosRuleSet.DOSPLUS_IV:
            return false;

        default:
            assertNever(ruleSet);
    }
}

/**
 * The most lumps that MultiDOS's GAT holds: bytes 0x00-0xBF. MultiDOS 1.6 keeps its retry count at
 * 0xC4, and later releases fill 0xC0-0xCB with 0xFF on floppies.
 */
const MULTIDOS_MAX_LUMPS = 0xC0;

/**
 * The most cylinders that MultiDOS's FORMAT makes, which is also the most that a lockout table can
 * cover.
 */
const MULTIDOS_MAX_CYLINDERS = 96;

// The GAT bytes that describe the disk's size, in one of two forms (see multidosGatSize()).
const GAT_SIZE_OFFSET = 0xCC;
const GAT_FLAGS_OFFSET = 0xCD;

// The bits of GAT byte 0xCD in its LDOS form.
const GAT_FLAG_DOUBLE_DENSITY = 0x40;
const GAT_FLAG_TWO_SIDED = 0x20;
const GAT_FLAG_GRANULES_MASK = 0x07;

// LDOS's excess-35 cylinder count in 0xCC.
const GAT_CYLINDER_EXCESS = 35;

// The lockout table: one byte per cylinder from 0x60, 0xFF for a cylinder that isn't there.
const GAT_LOCKOUT_OFFSET = 0x60;
const GAT_LOCKOUT_MISSING = 0xFF;

// A "P" (pseudo double) density disk: NEWDOS/80-style lumps of two 5-sector granules on 18-sector
// double-density tracks, after a single-density cylinder 0.
const P_DENSITY_SECTORS_PER_TRACK = 18;
const P_DENSITY_SECTORS_PER_GRANULE = 5;
const P_DENSITY_GRANULES_PER_LUMP = 2;

// The most cylinders that a hard disk partition can have: the GAT has a byte for each, up to the size at 0xCC.
const MULTIDOS_MAX_PARTITION_CYLINDERS = GAT_SIZE_OFFSET;

// The directory sectors among the first of which entries 0 and 1 hold system files (see multidosReservedDecs()).
const SYSTEM_FILE_SECTOR_COUNT = 16;
const SYSTEM_FILE_ENTRIES_PER_SECTOR = 2;

// The entries of the last directory sector that MultiDOS 1.7 on keeps DIR/SYS and SYSRES/SYS in.
const LAST_SECTOR_SYSTEM_ENTRIES = [6, 7];

// The directory sectors that a DEC can address: 32 sectors of 8 entries.
const MAX_DEC_SECTORS = 32;

/**
 * What GAT bytes 0xCC and 0xCD say about a disk's size, in whichever of MultiDOS's two forms agrees with
 * the layout we decoded.
 */
export interface MultidosGatSize {
    /**
     * Which form the bytes are in: "counts" (0xCC the number of lumps and 0xCD the number of physical
     * cylinders, which MultiDOS 1.x writes, and which every release writes on a "P" density disk), or
     * "ldos" (0xCC the cylinders less 35 and 0xCD LDOS's flags, as from 2.0). Or "lockout" when neither form
     * agrees on a 1.x or 2.00 disk and the size is the lockout table's, which is where those releases' DIR
     * takes it from (see {@link multidosGatSize}).
     */
    form: "counts" | "ldos" | "lockout";

    /**
     * The number of physical cylinders, cylinder 0 included.
     */
    cylinderCount: number;
}

/**
 * Whether a disk names MultiDOS, MultiDOS II, or LazyDos (a cut-down MultiDOS 1.6) as its DOS, or as one of the
 * candidates.
 */
export function namesMultidos(name: DosName): boolean {
    for (let candidate: DosName | undefined = name; candidate !== undefined; candidate = candidate.or) {
        if (candidate.family === DosFamily.MULTIDOS || candidate.family === DosFamily.MULTIDOS_II ||
            candidate.family === DosFamily.LAZYDOS) {

            return true;
        }
    }
    return false;
}

/**
 * Whether the decoded layout is a "P" density one: lumps of two 5-sector granules on 18-sector
 * double-density tracks, starting at cylinder 1, on one side.
 */
function isPDensityLayout(trsdos: Trsdos): boolean {
    return !trsdos.lumpsAreCylinders &&
        trsdos.firstDataCylinder === 1 &&
        trsdos.allocationSides === 1 &&
        trsdos.sectorsPerCylinder === P_DENSITY_SECTORS_PER_TRACK &&
        trsdos.sectorsPerGranule === P_DENSITY_SECTORS_PER_GRANULE &&
        trsdos.granulesPerLump === P_DENSITY_GRANULES_PER_LUMP &&
        trsdos.geometry.modalDataDensity === Density.DOUBLE;
}

/**
 * How many lumps a disk of some number of cylinders has under the decoded layout.
 */
function lumpsForCylinders(trsdos: Trsdos, cylinderCount: number): number {
    const sectorsPerLump = trsdos.sectorsPerGranule*trsdos.granulesPerLump;
    return Math.floor((cylinderCount - trsdos.firstDataCylinder)*trsdos.sectorsPerCylinder/sectorsPerLump);
}

/**
 * Read GAT bytes 0xCC and 0xCD in whichever of MultiDOS's two forms agrees with the decoded layout. In the
 * "counts" form (MultiDOS 1.x, and every "P" density disk), 0xCC is the number of lumps and 0xCD the number
 * of physical cylinders, and the two must agree with each other under the layout. In the "ldos" form (2.0
 * on), 0xCC is the cylinders less 35 and 0xCD has LDOS's flags: bit 6 double density, bit 5 two sides, and
 * bits 2-0 the granules per track (or, on one 2.0 disk, per cylinder) less one. A GAT that describes a
 * larger disk than the image doesn't agree, except in the counts form on a "P" density disk, whose two bytes
 * are two different numbers. One that describes a smaller disk does, since an imager can
 * read past a disk's last cylinder, but nothing on the cylinders past its end may then be part of the disk
 * (the write gate checks that).
 *
 * When neither form agrees, a one-sided 1.x or 2.00 disk whose lumps are cylinders gets its size from the lockout table
 * instead: one past the last of its bytes at 0x60 that isn't 0xFF. MultiDOS 1.3a, 1.6 and 1.7's DIR give that as
 * the disk's cylinders whatever 0xCC and 0xCD hold, so it may be more than the image has, as on a 40-cylinder
 * disk imaged with 35. See "Writing MultiDOS" in FLOPPY_FORMATS.md.
 *
 * @param trsdos the file system.
 * @param gat the GAT sector's bytes.
 * @return the size, or undefined if neither form agrees with the layout and the lockout table gives none.
 */
export function multidosGatSize(trsdos: Trsdos, gat: Uint8Array): MultidosGatSize | undefined {
    const imageCylinders = trsdos.geometry.cylinderCount;
    const candidates = [countsFormSize(trsdos, gat), ldosFormSize(trsdos, gat)]
        .filter(candidate => candidate !== undefined)
        .filter(candidate => candidate.cylinderCount > trsdos.firstDataCylinder &&
            (candidate.cylinderCount <= imageCylinders || isShortPDensityImage(trsdos, candidate)));

    // A form that describes the image exactly wins. Otherwise only one form may describe a smaller disk,
    // since small bytes can read as either.
    const exact = candidates.find(candidate => candidate.cylinderCount === imageCylinders);
    if (exact !== undefined) {
        return exact;
    }
    if (candidates.length === 1) {
        return candidates[0];
    }
    return candidates.length === 0 ? lockoutTableSize(trsdos, gat) : undefined;
}

/**
 * Whether a size in the counts form is a "P" density disk's that the image stops short of. There 0xCC and 0xCD
 * are two different numbers that agree with each other under the layout (70 lumps and 40 cylinders), so they're
 * trusted past the image's last cylinder, as when a 40-cylinder disk was imaged with 35.
 */
function isShortPDensityImage(trsdos: Trsdos, size: MultidosGatSize): boolean {
    return size.form === "counts" && isPDensityLayout(trsdos) && size.cylinderCount <= MULTIDOS_MAX_CYLINDERS;
}

/**
 * Read the lockout table as the disk's size (see {@link multidosGatSize}): one byte per cylinder from 0x60,
 * and the cylinders run to the last byte that isn't 0xFF. Every byte up to there must have the bits past the
 * lump's granules set, as FORMAT writes them (0xF8 for three free granules, 0xFA with the second locked out),
 * so that a GAT whose bytes there mean something else gives no size. Only on a one-sided 1.x or 2.00 disk
 * whose lumps are cylinders: "P" density disks have no lockout table, and two-sided disks and the later
 * releases weren't measured.
 *
 * @return the size, or undefined if the disk isn't one of those or the table isn't one.
 */
function lockoutTableSize(trsdos: Trsdos, gat: Uint8Array): MultidosGatSize | undefined {
    if (!trsdos.lumpsAreCylinders || trsdos.allocationSides !== 1 ||
        ruleSetForDisk(trsdos.dosName, trsdos.bootLoader, trsdos.version) !== TrsdosRuleSet.MULTIDOS) {
        return undefined;
    }
    const unusedBits = 0xFF & ~((1 << trsdos.granulesPerLump) - 1);
    let cylinderCount = 0;
    for (let cylinder = 0; cylinder < MULTIDOS_MAX_CYLINDERS; cylinder++) {
        if ((gat[GAT_LOCKOUT_OFFSET + cylinder] ?? GAT_LOCKOUT_MISSING) !== GAT_LOCKOUT_MISSING) {
            cylinderCount = cylinder + 1;
        }
    }
    for (let cylinder = 0; cylinder < cylinderCount; cylinder++) {
        if (((gat[GAT_LOCKOUT_OFFSET + cylinder] ?? 0) & unusedBits) !== unusedBits) {
            return undefined;
        }
    }
    return cylinderCount > trsdos.firstDataCylinder ? {form: "lockout", cylinderCount} : undefined;
}

/**
 * Read GAT bytes 0xCC and 0xCD in the "counts" form (see {@link multidosGatSize}): 0xCD the cylinders, and
 * 0xCC the lumps that those cylinders have under the decoded layout.
 *
 * @return the size, or undefined if 0xCC isn't the lump count for 0xCD's cylinders.
 */
function countsFormSize(trsdos: Trsdos, gat: Uint8Array): MultidosGatSize | undefined {
    const size = gat[GAT_SIZE_OFFSET] ?? 0;
    const cylinderCount = gat[GAT_FLAGS_OFFSET] ?? 0;
    return size === lumpsForCylinders(trsdos, cylinderCount) ? {form: "counts", cylinderCount} : undefined;
}

/**
 * Read GAT bytes 0xCC and 0xCD in the "ldos" form (see {@link multidosGatSize}): 0xCC the cylinders less
 * 35, and 0xCD's flags matching the decoded layout. Only for layouts whose lumps are cylinders.
 *
 * @return the size, or undefined if the flags don't match the layout.
 */
function ldosFormSize(trsdos: Trsdos, gat: Uint8Array): MultidosGatSize | undefined {
    if (!trsdos.lumpsAreCylinders) {
        return undefined;
    }
    const size = gat[GAT_SIZE_OFFSET] ?? 0;
    const flags = gat[GAT_FLAGS_OFFSET] ?? 0;
    const sides = (flags & GAT_FLAG_TWO_SIDED) !== 0 ? 2 : 1;
    const density = (flags & GAT_FLAG_DOUBLE_DENSITY) !== 0 ? Density.DOUBLE : Density.SINGLE;
    const granules = (flags & GAT_FLAG_GRANULES_MASK) + 1;
    const granulesAgree = granules === trsdos.granulesPerLump/trsdos.allocationSides ||
        granules === trsdos.granulesPerLump;
    const flagsAgree = sides === trsdos.allocationSides && density === trsdos.geometry.modalDataDensity &&
        granulesAgree;
    return flagsAgree ? {form: "ldos", cylinderCount: size + GAT_CYLINDER_EXCESS} : undefined;
}

/**
 * Whether any sector on the floppy's second side has an ID that says side 0. A disk with one volume per
 * side (a directory on each) is formatted like two single-sided disks, so that its second side's IDs say
 * side 0.
 */
function secondSideSaysSideZero(floppy: FloppyDisk): boolean {
    const geometry = floppy.getGeometry();
    for (let cylinder = 0; cylinder < geometry.cylinderCount; cylinder++) {
        for (let sector = geometry.firstSectorNumber; sector <= geometry.lastSectorNumber; sector++) {
            const sectorData = floppy.readSector(new SectorPosition(new TrackPosition(cylinder, 1), sector));
            if (sectorData !== undefined && sectorData.sectorPosition.trackPosition.side === 0) {
                return true;
            }
        }
    }
    return false;
}

/**
 * Whether any sector on the floppy's second side holds a directory entry in use for BOOT/SYS or DIR/SYS, at the
 * start of a 32-byte slot. A volume on the second side would have its own directory, and DIR/SYS can't be killed.
 */
function secondSideHasDirectory(floppy: FloppyDisk): boolean {
    for (const info of floppy.getGeometry().sectorInfos) {
        if (info.sectorPosition.trackPosition.side !== 1) {
            continue;
        }
        const data = floppy.readSector(info.sectorPosition)?.data;
        if (data === undefined) {
            continue;
        }
        for (let offset = 0; offset < data.length; offset += 32) {
            const systemEntry = isActiveEntryNamed(data, offset, BOOT_SYS_RAW_FILENAME) ||
                isActiveEntryNamed(data, offset, DIR_SYS_RAW_FILENAME);
            if (systemEntry) {
                return true;
            }
        }
    }
    return false;
}

/**
 * Why we won't write a disk under MultiDOS's rules, or undefined if we will. None of these can be forced.
 * The checks are in order and the first failure is reported. See "Writing MultiDOS" in FLOPPY_FORMATS.md.
 *
 * - The disk must name a MultiDOS release that follows the rule set given (1.x and 2.00, 2.10, or 4.01 and later
 *   with Esoteric), not MultiDOS II or a MultiDOS with no version (unless it's "MultiDOS or Esoteric").
 * - A two-sided image must allocate both sides as one volume, or else have no directory on the second side, and
 *   the second side's IDs must say side 1. MultiDOS also makes disks with a volume on each side, which we'd write
 *   as one-sided; such a disk has a directory on each side.
 * - The layout must be one that MultiDOS makes: whole cylinders of 5- or 6-sector granules, or "P" density.
 * - GAT bytes 0xCC and 0xCD must agree with the layout (see {@link multidosGatSize}), on the image's
 *   cylinders or fewer, or else on a 1.x or 2.00 disk the lockout table must give a size. When fewer than the
 *   image's, the write gate also needs nothing on the cylinders past them to be part
 *   of the disk.
 *
 * @param trsdos the file system.
 * @param floppy the disk it's on (not an overlay).
 * @param ruleSet the MultiDOS rule set the disk is to be written under.
 * @return one or two sentences for the user, ending in a period, or undefined.
 */
export function multidosLayoutProblem(trsdos: Trsdos, floppy: FloppyDisk,
                                      ruleSet: TrsdosRuleSet): string | undefined {
    if (trsdos.version !== TrsdosVersion.V2_3) {
        return "This disk isn't on the layout that MultiDOS uses, so writing it isn't supported.";
    }

    // The three rule sets fill in an entry's dates and passwords differently, so a disk is written only under
    // its own release's.
    if (ruleSetForDisk(trsdos.dosName, trsdos.bootLoader, trsdos.version) !== ruleSet) {
        const says = isUnknownDosName(trsdos.dosName) ? "doesn't say which DOS wrote it" :
            `says it's ${dosNameToString(trsdos.dosName)}`;
        const rules = ruleSet === TrsdosRuleSet.MULTIDOS ? "MultiDOS's rules" : `--dos ${trsdosRuleSetCliName(ruleSet)}`;
        return `This disk ${says}, and only ${trsdosRuleSetToString(ruleSet)} disks are written under ${rules}.`;
    }

    if (floppy.getGeometry().sideCount > 1) {
        if (trsdos.allocationSides === 1 && secondSideHasDirectory(floppy)) {
            return "The image has two sides but the disk allocates only the first, and MultiDOS also makes " +
                "disks with a directory on each side, so writing it isn't supported.";
        }
        if (secondSideSaysSideZero(floppy)) {
            return "Sectors on the second side say they're on side 0, as on a MultiDOS disk with a directory " +
                "on each side, so writing it isn't supported.";
        }
    }

    const cylinderLayout = trsdos.lumpsAreCylinders &&
        (trsdos.sectorsPerGranule === 5 || trsdos.sectorsPerGranule === 6);
    if (!cylinderLayout && !isPDensityLayout(trsdos)) {
        return `This disk has ${trsdos.granulesPerLump} granules of ${trsdos.sectorsPerGranule} sectors per ` +
            `${trsdos.lumpTerm}, which isn't a layout that MultiDOS makes, so writing it isn't supported.`;
    }

    if (trsdos.geometry.cylinderCount > MULTIDOS_MAX_CYLINDERS || trsdos.lumpCount > MULTIDOS_MAX_LUMPS) {
        return `This disk has ${trsdos.geometry.cylinderCount} cylinders and ${trsdos.lumpCount} ` +
            `${trsdos.lumpTerm}s, more than MultiDOS's GAT can hold, so writing it isn't supported.`;
    }

    const gat = trsdos.disk.readSector(trsdos.getGatPosition());
    if (gat === undefined) {
        return "This disk's GAT can't be read, so writing it isn't supported.";
    }
    if (multidosGatSize(trsdos, gat.data) === undefined) {
        const hex = (offset: number) =>
            "0x" + (gat.data[offset] ?? 0).toString(16).toUpperCase().padStart(2, "0");
        const size = trsdos.lumpsAreCylinders ? `${trsdos.geometry.cylinderCount} cylinders` :
            `${trsdos.geometry.cylinderCount} cylinders and ${trsdos.lumpCount} lumps`;
        return `This disk's GAT bytes 0xCC and 0xCD (${hex(GAT_SIZE_OFFSET)} and ${hex(GAT_FLAGS_OFFSET)}) don't ` +
            `describe its ${size} in either of the forms MultiDOS writes, so writing it isn't supported.`;
    }

    return undefined;
}

/**
 * Why a partition of a MultiDOS hard disk can't be written, or undefined if it can. The layout is LDOS's, which
 * the writer handles, but the DOS takes the number of cylinders from GAT byte 0xCC (plus 35) and searches the GAT's
 * bytes up to there, so a byte for each cylinder has to fit before 0xCC. See "Writing MultiDOS's partitions" in
 * FLOPPY_FORMATS.md.
 *
 * @param ruleSet the rules the partition is to be written under, if any. Every release that has hard disks (5.10
 * on, and Esoteric) follows {@link TrsdosRuleSet.MULTIDOS_4}.
 * @return one or two sentences for the user, ending in a period, or undefined.
 */
export function multidosPartitionLayoutProblem(trsdos: Trsdos, ruleSet: TrsdosRuleSet | undefined): string | undefined {
    if (ruleSet !== undefined && ruleSet !== TrsdosRuleSet.MULTIDOS_4) {
        return "This is a partition of a MultiDOS hard disk, which is written only under the rules of MultiDOS 4.01 " +
            `and later (--dos ${trsdosRuleSetCliName(TrsdosRuleSet.MULTIDOS_4)}), not under ` +
            `--dos ${trsdosRuleSetCliName(ruleSet)}.`;
    }

    if (trsdos.lumpCount > MULTIDOS_MAX_PARTITION_CYLINDERS) {
        return `This MultiDOS hard disk partition has ${trsdos.lumpCount} cylinders, but a GAT only records ` +
            `${MULTIDOS_MAX_PARTITION_CYLINDERS} of them, so writing it isn't supported.`;
    }

    return undefined;
}

/**
 * The directory slots (DECs) that MultiDOS's system files can take, which a user file must never take:
 *
 * - Entries 0 and 1 of each of the first 16 directory sectors. MultiDOS 1.0-1.6 put their system files in
 *   the first 16 slots in DEC order (entry 0 of sectors 0-15 on a 16-sector directory, or of sectors 0-7
 *   and then entry 1 of sectors 0-7 on an 8-sector one), and PACK/SYS after them; 1.7 and 2.00 put theirs
 *   in entries 0 and 1 of sectors 0-11.
 * - Entries 6 and 7 of the last directory sector, where 1.7 and 2.00 keep DIR/SYS and SYSRES/SYS.
 *
 * That's more than any one release uses, but which release copied the system to a disk can't always be
 * told. See "Writing MultiDOS" in FLOPPY_FORMATS.md.
 */
export function multidosReservedDecs(trsdos: Trsdos): number[] {
    const entrySectorCount = trsdos.granulesPerDir*trsdos.sectorsPerGranule - 2;
    const decs: number[] = [];
    for (let entryIndex = 0; entryIndex < SYSTEM_FILE_ENTRIES_PER_SECTOR; entryIndex++) {
        for (let sectorIndex = 0; sectorIndex < Math.min(SYSTEM_FILE_SECTOR_COUNT, entrySectorCount); sectorIndex++) {
            decs.push(trsdos.dirEntryToHitNumber(sectorIndex, entryIndex));
        }
    }
    if (entrySectorCount > 0 && entrySectorCount <= MAX_DEC_SECTORS) {
        for (const entryIndex of LAST_SECTOR_SYSTEM_ENTRIES) {
            decs.push(trsdos.dirEntryToHitNumber(entrySectorCount - 1, entryIndex));
        }
    }
    return decs;
}

/**
 * Where MultiDOS 4.01 and later keep system files beside the slots that {@link multidosReservedDecs} gives, as
 * [directory sector, entry]: OPT/BOL and UTILA/BOL (4.01 to 5.10, at DECs 0x43 and 0x44 or 0x64 and 0x65), and the
 * hard disk residents XSYSRES/SYS and XESORES/SYS (5.11 to 6.20, at DEC 0x40, or 0x38 on the double-sided disks).
 * See "Writing MultiDOS 2.10 and later" in FLOPPY_FORMATS.md.
 */
const MULTIDOS_4_MORE_SYSTEM_SLOTS: readonly [number, number][] = [[3, 2], [4, 2], [4, 3], [5, 3], [0, 2], [24, 1]];

/**
 * One more, on a hard disk partition: XSYSRES/SYS and XESORES/SYS are at DEC 0x66 on some system partitions.
 */
const MULTIDOS_PARTITION_MORE_SYSTEM_SLOT: readonly [number, number] = [6, 3];

/**
 * The directory slots (DECs) that MultiDOS 4.01's and later releases' system files can take: those of
 * {@link multidosReservedDecs}, and the ones where those releases keep their Basic overlays and hard disk residents,
 * on a directory with those sectors.
 */
export function multidos4ReservedDecs(trsdos: Trsdos): number[] {
    const entrySectorCount = trsdos.granulesPerDir*trsdos.sectorsPerGranule - 2;
    const decs = multidosReservedDecs(trsdos);
    const moreSlots = trsdos.multidosPartition ?
        [...MULTIDOS_4_MORE_SYSTEM_SLOTS, MULTIDOS_PARTITION_MORE_SYSTEM_SLOT] : MULTIDOS_4_MORE_SYSTEM_SLOTS;
    for (const [sectorIndex, entryIndex] of moreSlots) {
        if (sectorIndex < entrySectorCount && entryIndex < trsdos.dirEntriesPerSector) {
            decs.push(trsdos.dirEntryToHitNumber(sectorIndex, entryIndex));
        }
    }
    return decs;
}
