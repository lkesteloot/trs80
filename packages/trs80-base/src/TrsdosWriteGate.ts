import {assertNever} from "z80-base";
import {DmkFloppyDisk} from "./DmkFloppyDisk.js";
import {BYTES_PER_SECTOR, FloppyDisk, SectorPosition, TrackPosition} from "./FloppyDisk.js";
import {type HardDisk} from "./HardDisk.js";
import {HardDiskPartition} from "./HardDiskPartition.js";
import {HdvHardDisk} from "./HdvHardDisk.js";
import {HfeFloppyDisk} from "./HfeFloppyDisk.js";
import {ImdFloppyDisk} from "./ImdFloppyDisk.js";
import {Jv1FloppyDisk, JV1_DIRECTORY_CYLINDER} from "./Jv1FloppyDisk.js";
import {Jv3FloppyDisk} from "./Jv3FloppyDisk.js";
import {SectorOverlay} from "./SectorOverlay.js";
import {BOOT_SYS_RAW_FILENAME, isActiveEntryNamed, type Trsdos, TrsdosDeletedKind, TrsdosVersion} from "./Trsdos.js";
import {newdos80DirectorySizeRecorded, newdos80LayoutProblem} from "./TrsdosNewdos80.js";
import {
    isMultidosRuleSet, multidosGatSize, multidosLayoutProblem, multidosPartitionLayoutProblem, namesMultidos,
} from "./TrsdosMultidos.js";
import {findProtectionSigns} from "./CopyProtection.js";
import {
    analyzeFloppyTail, describeTailKeepReason, isFillerSector, TailKeepReason,
} from "./FloppyTail.js";
import {readPdriveTable} from "./Pdrive.js";
import {BootLoader, type BootLoaderName, bootLoaderNameToString} from "./BootLoader.js";
import {bootPathModels, findBootPaths} from "./BootPaths.js";
import {DosFamily, type DosName, dosNameToString, isUnknownDosName} from "./DosName.js";
import {
    checkTrsdos,
    type TrsdosCheckResult,
    TrsdosFindingSeverity,
    trsdosFindingKindSeverity,
} from "./TrsdosCheck.js";
import {type TrsdosGranuleMap} from "./TrsdosGranuleMap.js";
import {
    identifyTrsdosRuleSet,
    loaderThatDecidesRules,
    ruleSetForDisk,
    TrsdosRuleSet,
    trsdosRuleSetLayout,
    trsdosRuleSetCliName,
} from "./TrsdosRuleSet.js";

// The sector count of a granule in the NEWDOS/80 candidates, which try any granules per lump.
const NEWDOS80_SECTORS_PER_GRANULE = 5;
// The range of granules per lump that the NEWDOS/80 candidates try.
const NEWDOS80_MIN_GRANULES_PER_LUMP = 2;
const NEWDOS80_MAX_GRANULES_PER_LUMP = 8;

// The number of cylinders that a hard disk partition's GAT has a byte for: bytes 0x00 to 0xCA, since
// 0xCB is the version. See "Partitions" in FLOPPY_FORMATS.md.
const HARD_DISK_GAT_CYLINDER_BYTES = 0xCB;

/**
 * How much we'll let a write tool do to a disk, by default (without the user forcing it).
 */
export enum TrsdosWriteAccess {
    /**
     * Any write is fine.
     */
    WRITABLE,

    /**
     * The layout is certain but the file system is damaged, so only a repair may write.
     */
    REPAIR_ONLY,

    /**
     * Nothing may write, not even a repair.
     */
    READ_ONLY,
}

/**
 * A short lowercase name for an access level, such as "repair-only".
 */
export function trsdosWriteAccessToString(access: TrsdosWriteAccess): string {
    switch (access) {
        case TrsdosWriteAccess.WRITABLE:
            return "writable";
        case TrsdosWriteAccess.REPAIR_ONLY:
            return "repair-only";
        case TrsdosWriteAccess.READ_ONLY:
            return "read-only";
        default:
            assertNever(access);
    }
}

/**
 * The reasons we might not let a tool write to a disk. They're declared in the order that
 * {@link TrsdosWriteGate.blockers} lists them.
 */
export enum TrsdosWriteBlockerKind {
    /**
     * We have no writer for this layout: lumps that aren't cylinders (except under the NEWDOS/80 rules,
     * which also refuse a NEWDOS/80 disk that disagrees with itself or isn't version 2, and the MultiDOS
     * rules, for "P" density), a MultiDOS disk that disagrees with itself, isn't a release we write, or
     * is written under another DOS's rules, a hard disk partition of a DOS other than LDOS 5, TRSDOS 6, DOSPLUS 3,
     * NEWDOS/80, and MultiDOS (or one of the last two's that disagrees with itself), one whose number of heads isn't certain,
     * or a volume that is neither a floppy nor a hard disk partition.
     */
    UNSUPPORTED_LAYOUT,

    /**
     * The disk doesn't say which DOS wrote it, and the user didn't name a rule set. The DOS decides
     * how files are written, and forcing can't choose it. See {@link TrsdosRuleSet}.
     */
    UNKNOWN_DOS,

    /**
     * The disk names a DOS that we have no rules for.
     */
    UNSUPPORTED_DOS,

    /**
     * The user named a rule set, but the disk names a different DOS: one that we have rules for, or one
     * that we don't.
     */
    DOS_MISMATCH,

    /**
     * The user named a rule set whose layout isn't the disk's.
     */
    RULE_SET_LAYOUT_MISMATCH,

    /**
     * The image says it's write-protected, or its format can't be written.
     */
    WRITE_PROTECTED,

    /**
     * The image can't store the directory. A JV1 image keeps no data address marks, and reads only
     * cylinder 17's sectors as deleted, so a directory elsewhere would lose its deleted marks when
     * saved. In any format, the GAT's or the HIT's sector may be one that can't be written without
     * losing data (see {@link DiskVolume.sectorWriteProblem}).
     */
    IMAGE_CANT_HOLD_DIRECTORY,

    /**
     * A layout finding of {@link checkTrsdos}: we may have guessed the disk's layout wrong.
     */
    LAYOUT_DOUBT,

    /**
     * The image has two sides, but the decoder picked one allocation side only because nothing on
     * the disk shows side 1 in use. See "One side unless proven otherwise" in FLOPPY_TODO.md.
     */
    SIDES_UNPROVEN,

    /**
     * The directory's size was chosen among candidates rather than read from the disk. See "Directory
     * size is tried, not read" in FLOPPY_TODO.md.
     */
    DIRECTORY_SIZE_UNPROVEN,

    /**
     * The disk boots a program that isn't in any file, and the GAT doesn't mark where it is, so a new file could
     * overwrite it. See {@link countSectorsOutsideFiles}.
     */
    PROGRAM_OUTSIDE_FILES,

    /**
     * The file system is damaged (the layout is fine). Only a repair should write.
     */
    DAMAGE,
}

/**
 * A short lowercase name for a kind of blocker, such as "layout-doubt".
 */
export function trsdosWriteBlockerKindToString(kind: TrsdosWriteBlockerKind): string {
    switch (kind) {
        case TrsdosWriteBlockerKind.UNSUPPORTED_LAYOUT:
            return "unsupported-layout";
        case TrsdosWriteBlockerKind.UNKNOWN_DOS:
            return "unknown-dos";
        case TrsdosWriteBlockerKind.UNSUPPORTED_DOS:
            return "unsupported-dos";
        case TrsdosWriteBlockerKind.DOS_MISMATCH:
            return "dos-mismatch";
        case TrsdosWriteBlockerKind.RULE_SET_LAYOUT_MISMATCH:
            return "rule-set-layout-mismatch";
        case TrsdosWriteBlockerKind.WRITE_PROTECTED:
            return "write-protected";
        case TrsdosWriteBlockerKind.IMAGE_CANT_HOLD_DIRECTORY:
            return "image-cant-hold-directory";
        case TrsdosWriteBlockerKind.LAYOUT_DOUBT:
            return "layout-doubt";
        case TrsdosWriteBlockerKind.SIDES_UNPROVEN:
            return "sides-unproven";
        case TrsdosWriteBlockerKind.DIRECTORY_SIZE_UNPROVEN:
            return "directory-size-unproven";
        case TrsdosWriteBlockerKind.PROGRAM_OUTSIDE_FILES:
            return "program-outside-files";
        case TrsdosWriteBlockerKind.DAMAGE:
            return "damage";
        default:
            assertNever(kind);
    }
}

/**
 * One reason that a disk isn't fully writable.
 */
export interface TrsdosWriteBlocker {
    kind: TrsdosWriteBlockerKind;

    /**
     * One or two complete sentences for the user, saying why and, where something would help, what.
     */
    message: string;

    /**
     * Whether the user may override this blocker (with --force). False where we have no writer at
     * all, or no rules to write with, so there's nothing to force.
     */
    forceable: boolean;
}

/**
 * The result of {@link evaluateTrsdosWriteGate}.
 */
export interface TrsdosWriteGate {
    access: TrsdosWriteAccess;

    /**
     * Why the access isn't {@link TrsdosWriteAccess.WRITABLE}, in the order of the
     * {@link TrsdosWriteBlockerKind} enum. Empty when the disk is writable.
     */
    blockers: TrsdosWriteBlocker[];

    /**
     * The check that the blockers were based on, so that callers needn't run it again.
     */
    check: TrsdosCheckResult;

    /**
     * The rule set that applies to writes: the one the user named, or else the one the disk's DOS
     * follows. Undefined if there's neither.
     */
    ruleSet: TrsdosRuleSet | undefined;
}

/**
 * The access level that a kind of blocker allows, if it were the only one.
 */
export function trsdosWriteBlockerKindAccess(kind: TrsdosWriteBlockerKind): TrsdosWriteAccess {
    switch (kind) {
        case TrsdosWriteBlockerKind.UNSUPPORTED_LAYOUT:
        case TrsdosWriteBlockerKind.UNKNOWN_DOS:
        case TrsdosWriteBlockerKind.UNSUPPORTED_DOS:
        case TrsdosWriteBlockerKind.DOS_MISMATCH:
        case TrsdosWriteBlockerKind.RULE_SET_LAYOUT_MISMATCH:
        case TrsdosWriteBlockerKind.WRITE_PROTECTED:
        case TrsdosWriteBlockerKind.IMAGE_CANT_HOLD_DIRECTORY:
        case TrsdosWriteBlockerKind.LAYOUT_DOUBT:
        case TrsdosWriteBlockerKind.SIDES_UNPROVEN:
        case TrsdosWriteBlockerKind.DIRECTORY_SIZE_UNPROVEN:
        case TrsdosWriteBlockerKind.PROGRAM_OUTSIDE_FILES:
            return TrsdosWriteAccess.READ_ONLY;
        case TrsdosWriteBlockerKind.DAMAGE:
            return TrsdosWriteAccess.REPAIR_ONLY;
        default:
            assertNever(kind);
    }
}

/**
 * The access level for a set of blockers: the most restrictive one that any of them imposes, or
 * writable if there are none.
 */
export function trsdosWriteAccessForBlockerKinds(kinds: TrsdosWriteBlockerKind[]): TrsdosWriteAccess {
    let access = TrsdosWriteAccess.WRITABLE;
    for (const kind of kinds) {
        const kindAccess = trsdosWriteBlockerKindAccess(kind);
        // The enum is declared from least to most restrictive.
        if (kindAccess > access) {
            access = kindAccess;
        }
    }
    return access;
}

/**
 * Whether every sector of a cylinder, on every side, reads without a CRC error and is filler (see
 * isFillerSector()), and there's at least one.
 */
function cylinderHoldsOnlyFiller(floppy: FloppyDisk, cylinder: number): boolean {
    let count = 0;
    for (const info of floppy.getGeometry().sectorInfos) {
        if (info.sectorPosition.trackPosition.cylinderNumber !== cylinder) {
            continue;
        }
        const sector = floppy.readSector(info.sectorPosition);
        if (sector === undefined || sector.crcError || !isFillerSector(sector.data)) {
            return false;
        }
        count += 1;
    }
    return count > 0;
}

/**
 * Why an image's cylinders past the disk's end keep us from writing it, or undefined if they don't. The
 * DOS's records must prove the disk's size ({@link analyzeFloppyTail}), and no cylinder past it may hold
 * anything the DOS or a protection scheme uses: no file or directory, no free space in the GAT, no boot
 * pointer, no sign of copy protection, no IDs naming another cylinder or other format unless the cylinder holds
 * nothing but filler (an 80-track drive's overrun, or an earlier format's empty tracks), and not a tail too long
 * to call leftovers ({@link TailKeepReason}). A cylinder formatted like the disk may hold data that an
 * earlier format left (see "Writing MultiDOS" in FLOPPY_FORMATS.md): the DOS can't see it, and since a proven
 * size means the GAT has no free space past the end, nothing is ever allocated there, so a write leaves it as
 * it is. Only MultiDOS's gate uses this, since it's the only one that compares the GAT's size with the image's,
 * and a disk whose GAT gives fewer cylinders than the image would otherwise be refused.
 *
 * @param trsdos the file system.
 * @param floppy the disk it's on (not an overlay).
 * @return a sentence for the user, ending in a period, or undefined.
 */
function tailProblem(trsdos: Trsdos, floppy: FloppyDisk): string | undefined {
    const imageCylinders = floppy.getGeometry().cylinderCount;
    const tail = analyzeFloppyTail(floppy, trsdos, findProtectionSigns(floppy, trsdos));
    if (tail.size === undefined) {
        return `This disk's size isn't proven (${tail.unproven}), so writing it isn't supported.`;
    }
    // The first cylinder that something keeps as part of the disk. Leftover data on a cylinder that's
    // formatted like the disk doesn't: trim keeps such a cylinder for its format alone.
    const kept = tail.cylinders.find(tailCylinder => {
        const reason = tailCylinder.keepReason;
        switch (reason) {
            case undefined:
            case TailKeepReason.LIKE_DISK:
            case TailKeepReason.LATER_CYLINDER_KEPT:
                return false;
            case TailKeepReason.TOO_LONG:
            case TailKeepReason.DISK_PROTECTION_SIGN:
            case TailKeepReason.CLAIMED:
            case TailKeepReason.BOOT_POINTER:
            case TailKeepReason.FREE_SPACE:
            case TailKeepReason.PROTECTION_SIGN:
                return true;
            case TailKeepReason.FOREIGN_IDS:
            case TailKeepReason.OTHER_FORMAT:
                // A cylinder that holds nothing but FORMAT's filler holds no data, whatever its IDs or format.
                return !cylinderHoldsOnlyFiller(floppy, tailCylinder.cylinder);
            default:
                assertNever(reason);
        }
    });
    if (kept === undefined) {
        return undefined;
    }
    const clause = describeTailKeepReason(tail, kept, floppy.getGeometry().sideCount);
    return `The image has ${imageCylinders} cylinders, but ${tail.size.source} says the disk has ` +
        `${tail.size.cylinderCount}, and cylinder ${kept.cylinder} might not be empty (${clause}), so ` +
        `writing it isn't supported.`;
}

/**
 * Why we have no writer for this file system's layout, or undefined if we do. (Exported for tests.)
 *
 * @param trsdos the decoded file system.
 * @param ruleSet the rules the disk would be written under, if any. Under NEWDOS/80's, lumps that aren't
 * cylinders are fine, and the disk must pass {@link newdos80LayoutProblem}. Under MultiDOS's, the disk must
 * pass {@link multidosLayoutProblem}, which allows the lumps of "P" density, and any cylinders past the
 * end that its GAT gives must be empty (see tailProblem()). A disk that names MultiDOS (or
 * MultiDOS II) is written under MultiDOS's rules or not at all, since its slots, dates and lockout table
 * differ from the other DOSes'.
 */
export function unsupportedLayoutMessage(trsdos: Trsdos, ruleSet: TrsdosRuleSet | undefined): string | undefined {
    const volume = volumeOf(trsdos);
    if (volume instanceof HardDiskPartition) {
        // NEWDOS/80's partitions have their own layout (sectors over some heads, lumps that aren't cylinders, and
        // a PDRIVE table that describes them), which only its own rules go with.
        if (trsdos.newdos80Partition !== undefined) {
            if (ruleSet !== undefined && ruleSet !== TrsdosRuleSet.NEWDOS_80) {
                return "This is a partition of a NEWDOS/80 hard disk, which is written only under NEWDOS/80's rules " +
                    `(--dos newdos-80), not under --dos ${trsdosRuleSetCliName(ruleSet)}.`;
            }
            return newdos80LayoutProblem(trsdos);
        }
        // MultiDOS's partitions have the LDOS layout, but their GAT can run into 0xCB, and only its own rules
        // go with their directory entries.
        if (trsdos.multidosPartition) {
            return multidosPartitionLayoutProblem(trsdos, ruleSet);
        }
        // Otherwise the layout is the LDOS one, which the writer handles. A DOSPLUS 3 partition has to show its
        // granule size, which its GAT leaves out.
        const isDosplus = identifyTrsdosRuleSet(trsdos).ruleSet === TrsdosRuleSet.DOSPLUS;
        if (isDosplus && !dosplusGranuleSizeRecorded(trsdos)) {
            return "This DOSPLUS hard disk partition's BOOT/SYS isn't one granule long, as DOSPLUS makes it, and " +
                "nothing else on the disk records the size of a granule, so writing it isn't supported.";
        }
        // With the wrong number of heads, a write could land in another partition.
        if (!volume.headCountCertain) {
            return "Nothing on the disk settles how many heads this hard disk partition has " +
                `(${volume.headCount} at most), so writing it could damage another partition, and isn't supported.`;
        }
        // The GAT keeps one byte per cylinder up to 0xCA, and the version and geometry fields follow.
        if (trsdos.lumpCount > HARD_DISK_GAT_CYLINDER_BYTES) {
            return `This hard disk partition has ${trsdos.lumpCount} cylinders, but a GAT only records ` +
                `${HARD_DISK_GAT_CYLINDER_BYTES} of them, so writing it isn't supported.`;
        }
        return undefined;
    }
    if (!(volume instanceof FloppyDisk)) {
        return "Writing to this kind of disk isn't supported yet.";
    }
    if (ruleSet === TrsdosRuleSet.NEWDOS_80) {
        return newdos80LayoutProblem(trsdos);
    }
    if (ruleSet !== undefined && isMultidosRuleSet(ruleSet)) {
        return multidosLayoutProblem(trsdos, volume, ruleSet) ?? tailProblem(trsdos, volume);
    }
    if (ruleSet !== undefined && namesMultidos(trsdos.dosName)) {
        const own = identifyTrsdosRuleSet(trsdos).ruleSet;
        const multidosRuleSet = own !== undefined && isMultidosRuleSet(own) ? own : TrsdosRuleSet.MULTIDOS;
        return `This disk says it's ${dosNameToString(trsdos.dosName)}, which is written only under ` +
            `MultiDOS's rules (--dos ${trsdosRuleSetCliName(multidosRuleSet)}), not under ` +
            `--dos ${trsdosRuleSetCliName(ruleSet)}.`;
    }
    if (!trsdos.lumpsAreCylinders && trsdos.dosName.family !== DosFamily.DOUBLEDOS) {
        return "This disk allocates space in lumps that aren't whole cylinders (as NEWDOS/80 does), " +
            "and writing that layout isn't supported yet.";
    }
    return undefined;
}

/**
 * The volume that a file system lives on, looking through a {@link SectorOverlay}, which the
 * writer's decoding goes through.
 */
function volumeOf(trsdos: Trsdos): Trsdos["disk"] {
    return trsdos.disk instanceof SectorOverlay ? trsdos.disk.base : trsdos.disk;
}

/**
 * Whether a DOSPLUS 3 hard disk partition confirms the granule size it was decoded with. Its GAT doesn't record one,
 * but its FORMAT makes BOOT/SYS exactly one granule long. See "Partitions" in FLOPPY_FORMATS.md.
 */
function dosplusGranuleSizeRecorded(trsdos: Trsdos): boolean {
    const bootSys = trsdos.getDirEntries(true).find(entry => entry.rawFilename === BOOT_SYS_RAW_FILENAME);
    return bootSys !== undefined && bootSys.getSize() === trsdos.sectorsPerGranule*BYTES_PER_SECTOR;
}

/**
 * Why a hard disk image can't be written, or undefined if it can. (Exported for tests.) This looks
 * at the disk as it is, including any flag that the session cleared in memory.
 *
 * @param disk the hard disk image.
 */
export function hardDiskWriteProtectionMessage(disk: HardDisk): string | undefined {
    if (!disk.isWriteProtected()) {
        return undefined;
    }

    if (disk instanceof HdvHardDisk && disk.writeProtected) {
        return "The image's write-protect flag is set.";
    }
    return "The hard disk is write-protected.";
}

/**
 * Why a floppy image can't be written, or undefined if it can. (Exported for tests.) This looks at
 * the disk as it is, including any write-protect the user mounted it with.
 *
 * @param disk the floppy image.
 */
export function writeProtectionMessage(disk: FloppyDisk): string | undefined {
    const writeProtected = disk.isWriteProtected();
    if (!writeProtected) {
        return undefined;
    }

    // These are the formats that can be written. Their images can carry a write-protect flag.
    const imageFlagSet = (disk instanceof DmkFloppyDisk && disk.writeProtected) ||
        (disk instanceof Jv3FloppyDisk && disk.writeProtected) ||
        (disk instanceof HfeFloppyDisk && disk.writeProtected);
    if (imageFlagSet) {
        return "The image's write-protect flag is set.";
    }

    const formatCanBeWritten = disk instanceof DmkFloppyDisk || disk instanceof Jv1FloppyDisk ||
        disk instanceof Jv3FloppyDisk || disk instanceof HfeFloppyDisk || disk instanceof ImdFloppyDisk;
    if (formatCanBeWritten) {
        return "The image is mounted write-protected.";
    }

    return `Writing ${floppyFormatName(disk)} images isn't supported yet.`;
}

/**
 * Why the image can't store the disk's directory as the DOS needs it, or undefined if it can.
 * (Exported for tests.) A JV1 image keeps no data address marks, and reads cylinder 17's sectors as
 * deleted and all others as normal, so a directory on any other cylinder would lose its deleted
 * marks when saved, and the DOS would no longer find it. In any format, adding, killing, and renaming
 * files change the GAT or the HIT, so they'd all fail if either one's sector can't be written.
 *
 * @param trsdos the decoded file system.
 */
export function imageCantHoldDirectoryMessage(trsdos: Trsdos): string | undefined {
    const directoryOnJv1Cylinder = trsdos.lumpsAreCylinders && trsdos.dirLumpNumber === JV1_DIRECTORY_CYLINDER;
    if (trsdos.disk instanceof Jv1FloppyDisk && !directoryOnJv1Cylinder) {
        return `JV1 images can't store the deleted marks of a directory on ${trsdos.lumpTerm} ` +
            `${trsdos.dirLumpNumber}. Convert the disk to DMK to write to it.`;
    }

    for (const [name, position] of [["GAT", trsdos.getGatPosition()], ["HIT", trsdos.getHitPosition()]] as const) {
        const problem = trsdos.disk.sectorWriteProblem?.(position);
        if (problem !== undefined) {
            return `The ${name} (cylinder ${position.cylinderNumber}, side ${position.side}, sector ` +
                `${position.sectorNumber}) can't be written: ${problem}.`;
        }
    }

    return undefined;
}

/**
 * The name of a floppy image's format, such as "HFE", taken from its description, which looks like
 * "Floppy disk (HFE)".
 */
function floppyFormatName(disk: FloppyDisk): string {
    const description = disk.getDescription();
    const match = /\(([^)]+)\)\s*$/.exec(description);
    return match === null ? description : match[1];
}

/**
 * Whether the decoder chose one allocation side by default on an image that has two sides. The
 * 2.3-family generator tries both and prefers one when nothing shows side 1 in use; two sides take
 * evidence. TRSDOS 1.3 is only ever one side, which is the DOS's rule, not a choice. (Exported for tests.)
 *
 * @param version the DOS layout the decoder chose.
 * @param allocationSides the number of sides the decoder allocates granules on.
 * @param physicalSides the number of sides the image has.
 */
export function sidesAreUnproven(version: TrsdosVersion, allocationSides: number, physicalSides: number): boolean {
    switch (version) {
        case TrsdosVersion.V2_3:
            return physicalSides > 1 && allocationSides === 1;
        case TrsdosVersion.V1_3:
        case TrsdosVersion.V2_7:
            // The DOS has one side.
            return false;
        default:
            assertNever(version);
    }
}

/**
 * Whether the disk's own GAT settles the number of allocation sides. The LDOS line (LDOS 5 and
 * TRSDOS 6 / LS-DOS 6) records whether the disk is double-sided in GAT byte 0xCD, and that bit
 * matched the allocation sides on every such disk checked (see "GAT bytes 0xCB-0xCD" in
 * FLOPPY_FORMATS.md). Other DOSes leave it zero or wrong, so it counts for nothing there. NEWDOS/80's
 * PDRIVE table settles it instead: its SPT counts both sides, so it proves the sides when it equals the
 * layout's sectors per cylinder. Goes by the DOS the disk names, not by a rule set the user chose.
 * (Exported for tests.)
 *
 * @param trsdos the decoded file system.
 */
export function gatProvesSides(trsdos: Trsdos): boolean {
    const ruleSet = identifyTrsdosRuleSet(trsdos).ruleSet;
    let gatIsReliable: boolean;
    switch (ruleSet) {
        case undefined:
        case TrsdosRuleSet.TRSDOS_2:
        case TrsdosRuleSet.TRSDOS_2_3B:
        case TrsdosRuleSet.TRSDOS_1_3:
        case TrsdosRuleSet.DOSPLUS:
        case TrsdosRuleSet.TRSDOS_2_7:
            gatIsReliable = false;
            break;
        case TrsdosRuleSet.NEWDOS_80: {
            const table = readPdriveTable(trsdos.disk);
            return table !== undefined && table.sectorsPerTrack === trsdos.sectorsPerCylinder;
        }
        case TrsdosRuleSet.MULTIDOS:
            // MultiDOS 1.x's GAT doesn't record the sides.
            gatIsReliable = false;
            break;
        case TrsdosRuleSet.MULTIDOS_2_10:
        case TrsdosRuleSet.MULTIDOS_4: {
            // 2.10 and later write GAT bytes 0xCC and 0xCD in LDOS's form, two-sided bit and all (0x65 on every
            // two-sided disk of theirs checked, 0xC2 on a one-sided 2.10 one), and that form is read only when its
            // sides agree with the allocation sides.
            const gat = trsdos.disk.readSector(trsdos.getGatPosition());
            return gat !== undefined && multidosGatSize(trsdos, gat.data)?.form === "ldos";
        }
        case TrsdosRuleSet.LDOS_5:
        case TrsdosRuleSet.DOSPLUS_IV:
        case TrsdosRuleSet.TRSDOS_6:
            gatIsReliable = true;
            break;
        default:
            assertNever(ruleSet);
    }
    if (!gatIsReliable) {
        return false;
    }

    const gatInfo = trsdos.getGatInfo();
    return typeof gatInfo !== "string" && gatInfo.sideCount === trsdos.allocationSides;
}

/**
 * Whether the image's second side shows that the DOS doesn't use it, on a two-sided image of a disk
 * read with one allocation side. A DOS that allocates both sides formats both sides of each cylinder
 * alike, keeps one directory, and puts files on side 1. So any one of these settles it (see
 * "Allocation sides are not media sides" in FLOPPY_FORMATS.md):
 *
 * - Side 1 is laid out differently (density, sector range or size) from side 0 on most cylinders.
 * - Side 1 has a directory of its own: where side 0 has BOOT/SYS's entry, side 1 has another one.
 *   That's a flippy disk: two one-sided disks, the second written with the disk turned over.
 * - Side 1 holds only its format fill, although the GAT's bits for the granules that a two-sided
 *   reading would put there are set (in use) in every lump.
 *
 * (Exported for tests.)
 *
 * @param trsdos the decoded file system.
 */
export function secondSideShowsOneSidedUse(trsdos: Trsdos): boolean {
    const volume = volumeOf(trsdos);
    if (!(volume instanceof FloppyDisk) || trsdos.allocationSides !== 1 || trsdos.geometry.sideCount !== 2) {
        return false;
    }
    const geometry = volume.getGeometry();
    const cylinderCount = trsdos.geometry.cylinderCount;

    // Laid out differently. Cylinder 0 is left out: its boot track can differ on its own.
    let compared = 0;
    let differ = 0;
    for (let cylinder = 1; cylinder < cylinderCount; cylinder++) {
        const side0 = geometry.getTrack(new TrackPosition(cylinder, 0));
        const side1 = geometry.getTrack(new TrackPosition(cylinder, 1));
        if (side0 === undefined || side1 === undefined) {
            continue;
        }
        compared++;
        if (!side0.hasSameLayoutAs(side1)) {
            differ++;
        }
    }
    if (compared > 0 && differ*2 > compared) {
        return true;
    }

    // A directory of its own: BOOT/SYS's entry is the directory's first.
    const bootLocation = trsdos.getDirEntryLocation(0);
    const side0Position = bootLocation.sectorPosition;
    if (side0Position.side === 0) {
        const side1Sector = trsdos.disk.readSector(
            SectorPosition.make(side0Position.cylinderNumber, 1, side0Position.sectorNumber));
        const ownBootSys = side1Sector !== undefined &&
            isActiveEntryNamed(side1Sector.data, bootLocation.offset, BOOT_SYS_RAW_FILENAME);
        if (ownBootSys) {
            return true;
        }
    }

    // Only the format fill on side 1, though a two-sided reading of the GAT has it in use.
    if (!trsdos.lumpsAreCylinders) {
        return false;
    }
    const granulesPerTrack = trsdos.granulesPerLump;
    const sideOneMask = ((1 << Math.min(8, 2*granulesPerTrack)) - 1) & ~((1 << granulesPerTrack) - 1);
    const gatSector = trsdos.disk.readSector(trsdos.getGatPosition());
    if (sideOneMask === 0 || gatSector === undefined) {
        return false;
    }
    for (let lump = 0; lump < trsdos.lumpCount; lump++) {
        if ((gatSector.data[lump] & sideOneMask) !== sideOneMask) {
            return false;
        }
    }
    let fill: Uint8Array | undefined = undefined;
    for (let cylinder = 0; cylinder < cylinderCount; cylinder++) {
        const track = geometry.getTrack(new TrackPosition(cylinder, 1));
        if (track === undefined) {
            return false;
        }
        for (const sectorNumber of track.sectorNumbers) {
            const sector = trsdos.disk.readSector(SectorPosition.make(cylinder, 1, sectorNumber));
            if (sector === undefined || !isFillerSector(sector.data)) {
                return false;
            }
            if (fill === undefined) {
                fill = sector.data;
            } else if (fill[0] !== sector.data[0] || fill[1] !== sector.data[1]) {
                return false;
            }
        }
    }
    return fill !== undefined;
}

/**
 * The directory sizes, in granules, that the decoder's generators try for a layout, apart from the
 * one a NEWDOS/80 HIT may ask for beyond its lump. If this has more than one entry, the size the
 * decoder chose is a choice among them. (Exported for tests.)
 *
 * The 2.3 generator tries the whole lump, and on two allocation sides also a side-0 directory
 * (granules per track). The 1.3 and 2.7 generators try only the whole lump. The NEWDOS/80
 * generator tries every size from 2 to the lump, for 5-sector granules and any granules per lump,
 * which includes layouts that look just like the 2.3 family's when its lumps are cylinders. It
 * skips cylinder 0 when that differs from the others, so such a layout has no NEWDOS/80 twin.
 *
 * @param version the DOS layout the decoder chose.
 * @param allocationSides the number of sides the decoder allocates granules on.
 * @param granulesPerLump the granules per lump of the chosen layout.
 * @param sectorsPerGranule the sectors per granule of the chosen layout.
 * @param cylinder0Differs whether the image's cylinder 0 differs from the other cylinders.
 */
export function directorySizesTried(version: TrsdosVersion, allocationSides: number, granulesPerLump: number,
                                    sectorsPerGranule: number, cylinder0Differs: boolean): number[] {

    const sizes = new Set<number>([granulesPerLump]);
    switch (version) {
        case TrsdosVersion.V2_3:
            if (allocationSides > 1) {
                sizes.add(granulesPerLump/allocationSides);
            }
            if (sectorsPerGranule === NEWDOS80_SECTORS_PER_GRANULE && !cylinder0Differs &&
                granulesPerLump >= NEWDOS80_MIN_GRANULES_PER_LUMP && granulesPerLump <= NEWDOS80_MAX_GRANULES_PER_LUMP) {

                for (let size = 2; size <= granulesPerLump; size++) {
                    sizes.add(size);
                }
            }
            break;
        case TrsdosVersion.V1_3:
        case TrsdosVersion.V2_7:
            break;
        default:
            assertNever(version);
    }
    return [...sizes].sort((a, b) => a - b);
}

/**
 * Whether DIR/SYS's entry exists and its extents cover exactly the directory's granules, which
 * proves the directory's size from the disk. (Exported for tests.)
 *
 * @param trsdos the decoded file system.
 */
export function dirSysCoversDirectory(trsdos: Trsdos): boolean {
    return trsdos.dirSysCoversDirectory();
}

/**
 * What the DOS rules say about writing a disk. See {@link evaluateDosRules}.
 */
export interface TrsdosDosRulesVerdict {
    /**
     * The rule set that applies, or undefined if none does.
     */
    ruleSet: TrsdosRuleSet | undefined;

    /**
     * The DOS blockers (of the four DOS kinds), if any.
     */
    blockers: TrsdosWriteBlocker[];
}

/**
 * Decide which rule set applies to a disk, and what stands in the way. (Exported for tests.)
 * Without a rule set from the user, the disk has to name a DOS that we have rules for. With one,
 * its layout has to be the disk's, and the disk may only name that DOS or none.
 *
 * @param dosName the DOS the disk names ({@link Trsdos.dosName}).
 * @param bootLoader the disk's boot loader ({@link Trsdos.bootLoader}), if any. It decides the rules
 * when it refuses writes, or when the DOS is unknown and it has rules (see loaderThatDecidesRules()).
 * @param layout the layout the disk was decoded with.
 * @param givenRuleSet the user's choice, if any.
 * @param messageStubDataDisk whether the disk is a data disk whose boot sector only prints a message
 * ({@link Trsdos.hasDataDiskMessageStub}).
 * @param trsdos2BootDataDisk whether the disk is a data disk with TRSDOS 2.x's own boot sector
 * ({@link Trsdos.hasTrsdos2DataDiskBootSector}).
 */
export function evaluateDosRules(dosName: DosName, bootLoader: BootLoaderName | undefined, layout: TrsdosVersion,
                                 givenRuleSet: TrsdosRuleSet | undefined,
                                 messageStubDataDisk = false,
                                 trsdos2BootDataDisk = false): TrsdosDosRulesVerdict {

    const identifiedRuleSet = ruleSetForDisk(dosName, bootLoader, layout);
    const decidingLoader = loaderThatDecidesRules(dosName, bootLoader);
    const recognized = !isUnknownDosName(dosName) || decidingLoader !== undefined;
    const nameAndVersion = dosNameToString(dosName);
    // What the disk says it is, for the messages: its loader if that decides, else its DOS.
    const bootsWhat = decidingLoader === undefined || bootLoader === undefined ? undefined :
        bootLoaderNameToString(bootLoader);

    if (givenRuleSet !== undefined) {
        const ruleSetLayout = trsdosRuleSetLayout(givenRuleSet);
        if (ruleSetLayout !== layout) {
            return {
                ruleSet: givenRuleSet,
                blockers: [{
                    kind: TrsdosWriteBlockerKind.RULE_SET_LAYOUT_MISMATCH,
                    message: `--dos ${trsdosRuleSetCliName(givenRuleSet)} doesn't fit this disk's ` +
                        `${layoutDescription(layout)} layout.`,
                    forceable: false,
                }],
            };
        }
        if (recognized && identifiedRuleSet !== givenRuleSet) {
            return {
                ruleSet: givenRuleSet,
                blockers: [{
                    kind: TrsdosWriteBlockerKind.DOS_MISMATCH,
                    message: (bootsWhat === undefined ? `The disk says it's ${nameAndVersion}` :
                        `The disk boots ${bootsWhat}`) + `, not --dos ${trsdosRuleSetCliName(givenRuleSet)}.`,
                    forceable: true,
                }],
            };
        }
        return {ruleSet: givenRuleSet, blockers: []};
    }

    // A data disk that Super Utility+ formatted names no DOS, but every DOS on the 2.3 layout reads TRSDOS 2.x's
    // entries (no dates, blank passwords, the 16 system slots kept free), so those are written unless --dos says
    // otherwise, unless a boot loader decides. See "Writing Super Utility+ data disks" in FLOPPY_FORMATS.md.
    const isSuperUtilityDataDisk = dosName.family === DosFamily.SUPER_UTILITY_PLUS && dosName.or === undefined &&
        layout === TrsdosVersion.V2_3 && decidingLoader === undefined;
    if (isSuperUtilityDataDisk) {
        return {ruleSet: TrsdosRuleSet.TRSDOS_2, blockers: []};
    }
    // The same goes for a data disk that names no DOS at all, when its boot sector only prints a message and
    // nothing else on cylinder 0 boots. See "Data disks with a message-only boot sector" in FLOPPY_FORMATS.md.
    const isMessageStubDataDisk = messageStubDataDisk && dosName.family === DosFamily.UNKNOWN &&
        dosName.or === undefined && layout === TrsdosVersion.V2_3 && decidingLoader === undefined;
    if (isMessageStubDataDisk) {
        return {ruleSet: TrsdosRuleSet.TRSDOS_2, blockers: []};
    }
    // And for a data disk that names no DOS but carries TRSDOS 2.x's boot sector, which only the FORMATs of TRSDOS 2.x
    // and NEWDOS 2.1 and 3.0 write, all of them under TRSDOS 2.x's rules. See "Data disks with TRSDOS 2.x's boot
    // sector" in FLOPPY_FORMATS.md.
    const isTrsdos2BootDataDisk = trsdos2BootDataDisk && dosName.family === DosFamily.UNKNOWN &&
        dosName.or === undefined && layout === TrsdosVersion.V2_3 && decidingLoader === undefined;
    if (isTrsdos2BootDataDisk) {
        return {ruleSet: TrsdosRuleSet.TRSDOS_2, blockers: []};
    }
    if (!recognized) {
        return {
            ruleSet: undefined,
            blockers: [{
                kind: TrsdosWriteBlockerKind.UNKNOWN_DOS,
                message: `Can't tell which DOS wrote this disk, and that decides how files are written. ` +
                    `Name it with --dos; "help dos" lists the choices.`,
                forceable: false,
            }],
        };
    }
    if (identifiedRuleSet === undefined) {
        return {
            ruleSet: undefined,
            blockers: [{
                kind: TrsdosWriteBlockerKind.UNSUPPORTED_DOS,
                message: bootsWhat === undefined ? `Writing ${nameAndVersion} disks isn't supported yet.` :
                    `Writing disks that boot ${bootsWhat} isn't supported.`,
                forceable: false,
            }],
        };
    }
    return {ruleSet: identifiedRuleSet, blockers: []};
}

/**
 * Describe a layout for a message, such as "TRSDOS 2.3-style".
 */
function layoutDescription(layout: TrsdosVersion): string {
    switch (layout) {
        case TrsdosVersion.V2_3:
            return "TRSDOS 2.3-style";
        case TrsdosVersion.V1_3:
            return "TRSDOS 1.3-style";
        case TrsdosVersion.V2_7:
            return "TRSDOS 2.7-style";
        default:
            assertNever(layout);
    }
}

/**
 * Pick the singular or plural form of "problem" for a count.
 */
function problems(count: number): string {
    return count === 1 ? "1 problem" : count + " problems";
}

/**
 * On a disk that boots its own program without keeping it in a file, how many sectors in granules that the GAT says are
 * free hold something other than filler. Zero for every other disk.
 *
 * Such a disk has a boot sector that is no DOS's, which a ROM can start, and a directory that lists nothing but BOOT/SYS
 * and DIR/SYS. The loader reads the program from fixed sectors. With files on the disk, the same data is far more likely
 * to be left from deleted ones, and an entry that a KILL left says that there were files too. See "Programs outside
 * files" in FLOPPY_FORMATS.md.
 */
export function countSectorsOutsideFiles(trsdos: Trsdos, granuleMap: TrsdosGranuleMap | undefined): number {
    const disk = volumeOf(trsdos);
    const loader = trsdos.bootLoader?.loader;
    if (granuleMap === undefined || !(disk instanceof FloppyDisk) || trsdos.getBootSectorDos() !== undefined ||
        (loader !== undefined && loader !== BootLoader.KIM_WATT_BOOT) ||
        bootPathModels(findBootPaths(disk)).length === 0) {

        return 0;
    }

    const hasFiles = trsdos.getDirEntries(true).some(entry =>
        !["BOOT/SYS", "DIR/SYS"].includes(entry.getFilename("/").toUpperCase()));
    if (hasFiles) {
        return 0;
    }

    // The DOSes whose KILL zeroes the whole entry (TRSDOS 1.3 and 2.x) leave nothing to find here.
    const deletedSlots = trsdos.getDeletedDirSlots();
    if (typeof deletedSlots !== "string" && deletedSlots.some(slot => slot.kind === TrsdosDeletedKind.KILLED)) {
        return 0;
    }

    return granuleMap.granules
        .filter(granule => granule.isFree())
        .flatMap(granule => trsdos.getGranuleSectorPositions(granule.lump, granule.granule))
        .filter(position => trsdos.disk.hasSectorData(position))
        .filter(position => {
            const sector = trsdos.disk.readSector(position);
            return sector !== undefined && !isFillerSector(sector.data);
        }).length;
}

/**
 * Decide whether a decoded TRSDOS-family floppy is safe to write, and if not, why. Writing on a
 * wrong guess of the layout destroys the disk, so a disk with any doubt about its layout is
 * read-only; a disk whose layout is sound but whose file system is damaged may be repaired but not
 * otherwise written. Each reason is a blocker that a forced write could override, except
 * where we have no writer. Reads the disk (the check does) and changes nothing.
 *
 * Writing also needs to know which DOS's rules to follow; see {@link TrsdosRuleSet}. The disk's own
 * name decides that unless the user names a rule set.
 *
 * @param trsdos the decoded file system.
 * @param givenRuleSet the rule set the user chose (with --dos), if any.
 * @param keepsProgramInFiles whether the caller knows that the disk isn't one that keeps its program outside its files,
 * because it saw the disk before its last file was removed.
 */
export function evaluateTrsdosWriteGate(trsdos: Trsdos, givenRuleSet?: TrsdosRuleSet,
                                        keepsProgramInFiles = false): TrsdosWriteGate {

    const check = checkTrsdos(trsdos);
    const blockers: TrsdosWriteBlocker[] = [];

    let ruleSet = givenRuleSet ?? identifyTrsdosRuleSet(trsdos).ruleSet;
    const unsupported = unsupportedLayoutMessage(trsdos, ruleSet);
    if (unsupported !== undefined) {
        blockers.push({kind: TrsdosWriteBlockerKind.UNSUPPORTED_LAYOUT, message: unsupported, forceable: false});
    }

    // The rules are for a layout we can write, as with the sides and the directory size below.
    if (unsupported === undefined) {
        const verdict = evaluateDosRules(trsdos.dosName, trsdos.bootLoader, trsdos.version, givenRuleSet,
            trsdos.hasDataDiskMessageStub(), trsdos.hasTrsdos2DataDiskBootSector());
        blockers.push(...verdict.blockers);
        ruleSet = verdict.ruleSet;
    }

    const volume = volumeOf(trsdos);
    if (volume instanceof FloppyDisk) {
        const protectionMessage = writeProtectionMessage(volume);
        if (protectionMessage !== undefined) {
            blockers.push({kind: TrsdosWriteBlockerKind.WRITE_PROTECTED, message: protectionMessage, forceable: true});
        }
    } else if (volume instanceof HardDiskPartition) {
        const protectionMessage = hardDiskWriteProtectionMessage(volume.disk);
        if (protectionMessage !== undefined) {
            blockers.push({kind: TrsdosWriteBlockerKind.WRITE_PROTECTED, message: protectionMessage, forceable: true});
        }

        // The DOSPLUS rules, named with --dos, don't make another DOS's partition one of DOSPLUS's.
        if (unsupported === undefined && ruleSet === TrsdosRuleSet.DOSPLUS &&
            identifyTrsdosRuleSet(trsdos).ruleSet !== TrsdosRuleSet.DOSPLUS) {

            blockers.push({
                kind: TrsdosWriteBlockerKind.UNSUPPORTED_LAYOUT,
                message: "This hard disk partition isn't DOSPLUS's, so it can't be written under DOSPLUS's rules.",
                forceable: false,
            });
        }
    }

    const directoryMessage = imageCantHoldDirectoryMessage(trsdos);
    if (directoryMessage !== undefined) {
        blockers.push({kind: TrsdosWriteBlockerKind.IMAGE_CANT_HOLD_DIRECTORY, message: directoryMessage, forceable: false});
    }

    for (const finding of check.findings) {
        if (trsdosFindingKindSeverity(finding.kind) === TrsdosFindingSeverity.LAYOUT) {
            blockers.push({kind: TrsdosWriteBlockerKind.LAYOUT_DOUBT, message: finding.message, forceable: true});
        }
    }

    // The sides and the directory size describe a layout that we can write, so there's no point
    // in asking about them for a layout that we can't.
    if (unsupported === undefined) {
        if (sidesAreUnproven(trsdos.version, trsdos.allocationSides, trsdos.geometry.sideCount) &&
            !gatProvesSides(trsdos) && !secondSideShowsOneSidedUse(trsdos)) {
            blockers.push({
                kind: TrsdosWriteBlockerKind.SIDES_UNPROVEN,
                message: "The image has two sides, but nothing on the disk shows whether the DOS uses the second, " +
                    "so how granules map to sectors is a guess.",
                forceable: true,
            });
        }

        // A partition's directory size follows from its DOS: the partition decoder tries no other size.
        const sizesTried = volume instanceof HardDiskPartition ? [trsdos.granulesPerDir] :
            directorySizesTried(trsdos.version, trsdos.allocationSides, trsdos.granulesPerLump,
                trsdos.sectorsPerGranule, trsdos.geometry.cylinder0Differs);
        const directorySizeIsOnlyChoice = sizesTried.length <= 1;
        const sizeProven = dirSysCoversDirectory(trsdos) ||
            (ruleSet === TrsdosRuleSet.NEWDOS_80 && newdos80DirectorySizeRecorded(trsdos));
        if (!directorySizeIsOnlyChoice && !sizeProven) {
            blockers.push({
                kind: TrsdosWriteBlockerKind.DIRECTORY_SIZE_UNPROVEN,
                message: "The directory's size isn't recorded on this disk, so a new entry could land in a " +
                    "sector the DOS doesn't consider part of the directory.",
                forceable: true,
            });
        }
    }

    const outsideFilesCount = keepsProgramInFiles ? 0 : countSectorsOutsideFiles(trsdos, check.granuleMap);
    if (outsideFilesCount > 0) {
        blockers.push({
            kind: TrsdosWriteBlockerKind.PROGRAM_OUTSIDE_FILES,
            message: `This disk boots a program that isn't in any of its files, and ` +
                `${outsideFilesCount === 1 ? "1 sector" : outsideFilesCount + " sectors"} of the space that the ` +
                `directory calls free ${outsideFilesCount === 1 ? "holds" : "hold"} data, so a new file could overwrite ` +
                `the program.`,
            forceable: true,
        });
    }

    const damageCount = check.findings.filter(finding =>
        trsdosFindingKindSeverity(finding.kind) === TrsdosFindingSeverity.DAMAGE).length;
    if (damageCount > 0) {
        blockers.push({
            kind: TrsdosWriteBlockerKind.DAMAGE,
            message: `The file system is damaged (${problems(damageCount)}), so writing to it could make things worse. ` +
                `The "check" command lists the problems.`,
            forceable: true,
        });
    }

    return {
        access: trsdosWriteAccessForBlockerKinds(blockers.map(blocker => blocker.kind)),
        blockers,
        check,
        ruleSet,
    };
}
