import {
    BasicDialect, bootLoaderNameToString, checkMnfs, Cpm, type CpmVerifiedLayout, type CpmLayout, CpmWriteBlockerKind, CpmWriteError, CpmWriteErrorKind, type CpmWriteGate,
    CpmWriter, decodeCpmWithLayout, decodeFloppyFileSystem, decodeTrs80File, decodeTrsdosHardDiskPartitionLike,
    decodeTrsdosWithLayout, describeCpmWithPreset, describeShortHardDisk, evaluateCpmWriteGate, findCpmFreeBlocks, findCpmVerifiedLayout,
    describeMnfsSizeMismatch, evaluateTrsdosWriteGate, findHardDiskPartitions, findUnusableFreeGranules, FloppyDisk, hardDiskWriteProtectionMessage, type HdvHardDisk,
    compressForName, isFloppy, isHardDisk,
    type KnownFloppyFileSystem, type DecodedPartition, findMicroDosOverlap, MicroDos, microDosLayoutWriteProblem,
    MicroDosWriteError, MicroDosWriteErrorKind, MicroDosWriter, Mnfs, MnfsSuperblockUsed, MnfsVerdict, MnfsWriteError,
    MnfsWriteErrorKind, MnfsWriter, mnfsVerdictToString, SectorOverlay, Trsdos, trsdosBasicDialect, TrsdosGranuleMap,
    type TrsdosRuleSet, TrsdosWriteAccess, type TrsdosWriteBlocker, TrsdosWriteBlockerKind, TrsdosWriteError,
    TrsdosWriteErrorKind, type TrsdosWriteGate, TrsdosWriter, type WritableDiskVolume, writeProtectionMessage, RawHardDisk,
} from "trs80-base";
import {assertNever} from "z80-base";
import {decodeWithCpmFormat} from "./CpmFormatOption.js";
import {DiskError, DiskErrorKind} from "./DiskError.js";
import type {DiskTemplateSource} from "./DiskTemplates.js";
import {ImageSnapshot} from "./ImageSnapshot.js";
import {pluralizeWithCount} from "./Plural.js";

/**
 * The free space on a TRSDOS-family disk in whole KB, rounded down, such as "23 KB free".
 */
function freeKilobytesText(granuleMap: TrsdosGranuleMap): string {
    return Math.floor(computeFreeSpace(granuleMap).freeBytes/1024).toLocaleString() + " KB free";
}

/**
 * The unit that a file system allocates space in, which is what its free space is counted in.
 */
export enum AllocationUnit {
    /** A TRSDOS-family granule. */
    GRANULE,

    /** A CP/M allocation block. */
    BLOCK,

    /** An MNFS cluster. */
    CLUSTER,
}

/**
 * The name of an allocation unit, in lower case, such as "granule". It's what the "free" command's JSON calls the
 * unit.
 */
export function allocationUnitToString(unit: AllocationUnit): string {
    switch (unit) {
        case AllocationUnit.GRANULE:
            return "granule";
        case AllocationUnit.BLOCK:
            return "block";
        case AllocationUnit.CLUSTER:
            return "cluster";
        default:
            assertNever(unit);
    }
}

/**
 * The space available for new files on a TRSDOS-family disk: the granules that the GAT and the files leave
 * free, less those that the writer never uses because the image doesn't fully hold them or they're past
 * the disk's end (see findUnusableFreeGranules() in trs80-base), which are counted apart.
 */
export function computeFreeSpace(granuleMap: TrsdosGranuleMap): GranuleFreeSpace {
    const trsdos = granuleMap.trsdos;
    const granuleBytes = trsdos.sectorsPerGranule*trsdos.geometry.modalDataSectorSize;
    const unusable = findUnusableFreeGranules(trsdos, granuleMap);
    const freeGranules = granuleMap.getFreeGranuleCount() - unusable.missing.length - unusable.pastEnd.length;
    return {
        unit: AllocationUnit.GRANULE,
        freeGranules,
        granuleBytes,
        freeBytes: freeGranules*granuleBytes,
        missingGranules: unusable.missing.length,
        pastEndGranules: unusable.pastEnd.length,
    };
}

/**
 * The space available for new files on a CP/M disk: the data blocks that no directory entry claims, less those
 * with a sector that is missing or has a CRC error (see findCpmFreeBlocks() in trs80-base), which are counted
 * apart.
 */
export function computeCpmFreeSpace(cpm: Cpm): BlockFreeSpace {
    const {free, unusable} = findCpmFreeBlocks(cpm);
    const blockBytes = cpm.format.blockSize;
    return {
        unit: AllocationUnit.BLOCK,
        freeBlocks: free.length,
        blockBytes,
        freeBytes: free.length*blockBytes,
        missingBlocks: unusable.length,
    };
}

/**
 * The bytes in an MNFS block, which a cluster holds 2^k of.
 */
const MNFS_BLOCK_BYTES = 256;

/**
 * The space available for new files on an MNFS disk: the clusters that the bitmap calls free.
 *
 * @param mnfs the volume.
 * @throws DiskError if the bitmap can't be read.
 */
export function computeMnfsFreeSpace(mnfs: Mnfs): ClusterFreeSpace {
    const freeClusters = mnfs.freeClusters;
    if (freeClusters === undefined) {
        throw new DiskError("Can't find the free space: the volume's bitmap can't be read");
    }
    const clusterBytes = MNFS_BLOCK_BYTES << mnfs.superblock.clusterLog2;
    return {
        unit: AllocationUnit.CLUSTER,
        freeClusters,
        clusterBytes,
        freeBytes: freeClusters*clusterBytes,
    };
}

/**
 * Say what the GAT calls free beyond the free space, for the end of a line about it, such as "; the GAT calls
 * 2 more granules free, which aren't fully on the image", or "" if there's nothing more.
 */
export function unusableFreeText(freeSpace: Omit<GranuleFreeSpace, "unit">): string {
    const {missingGranules, pastEndGranules} = freeSpace;
    const more = missingGranules + pastEndGranules;
    if (more === 0) {
        return "";
    }
    const start = "; the GAT calls " + pluralizeWithCount(more, "more granule", "more granules") + " free";
    const missingText = (missingGranules === 1 ? "isn't" : "aren't") + " fully on the image";
    const pastEndText = (pastEndGranules === 1 ? "is" : "are") + " past the disk's end";
    if (pastEndGranules === 0) {
        return start + ", which " + missingText;
    }
    if (missingGranules === 0) {
        return start + ", which " + pastEndText;
    }
    return start + ": " + missingGranules.toLocaleString() + " " + missingText + ", and " +
        pastEndGranules.toLocaleString() + " " + pastEndText;
}

/**
 * The space available for new files on a TRSDOS-family disk, counted in granules.
 */
export interface GranuleFreeSpace {
    /** What the space is counted in. */
    unit: AllocationUnit.GRANULE;
    /** How many granules are free. */
    freeGranules: number;
    /** How many bytes each granule holds. */
    granuleBytes: number;
    /** How many bytes are free in all. */
    freeBytes: number;
    /**
     * How many granules the GAT and the files leave free that the image doesn't fully hold, inside the disk's
     * proven size. The writer skips them, so they aren't in freeGranules.
     */
    missingGranules: number;
    /**
     * How many granules the GAT leaves free past the disk's proven size, which the writer never uses, so they
     * aren't in freeGranules either. Only TRSDOS 1.3's GAT has them, when the image has a tail.
     */
    pastEndGranules: number;
}

/**
 * The space available for new files on a CP/M disk, counted in allocation blocks. CP/M has no allocation map, so
 * the free blocks are the ones that no directory entry claims.
 */
export interface BlockFreeSpace {
    /** What the space is counted in. */
    unit: AllocationUnit.BLOCK;
    /** How many blocks are free. */
    freeBlocks: number;
    /** How many bytes each block holds. */
    blockBytes: number;
    /** How many bytes are free in all. */
    freeBytes: number;
    /**
     * How many blocks no entry claims but that have a sector the image doesn't have or that has a CRC error.
     * The writer skips them, so they aren't in freeBlocks.
     */
    missingBlocks: number;
}

/**
 * The space available for new files on an MNFS disk, counted in clusters, which the volume's bitmap says are free.
 */
export interface ClusterFreeSpace {
    /** What the space is counted in. */
    unit: AllocationUnit.CLUSTER;
    /** How many clusters are free. */
    freeClusters: number;
    /** How many bytes each cluster holds. */
    clusterBytes: number;
    /** How many bytes are free in all. */
    freeBytes: number;
}

/**
 * The space available for new files on a disk, in the units of its file system.
 */
export type FreeSpace = GranuleFreeSpace | BlockFreeSpace | ClusterFreeSpace;

/**
 * Why a command wants to write to the disk, which decides whether a damaged file system blocks it.
 */
export enum DiskWritePurpose {
    /** An ordinary change, such as removing or adding a file. Damage blocks it. */
    CHANGE,

    /** A repair of damage, which may write to a file system that is damaged but otherwise sound. */
    REPAIR,
}

/**
 * The result of {@link decideWrite}.
 */
export type DiskWriteDecision =
    /** The write may go ahead. The warning, if any, should be shown first (the write was forced). */
    { allowed: true, warning: string | undefined } |
    /** The write may not go ahead, for the reason in the error message, whose cause is errorKind. */
    { allowed: false, error: string, errorKind: DiskErrorKind };

/**
 * One reason that a disk's file system isn't fully writable, in terms that don't depend on the
 * file system's family.
 */
export interface DiskWriteBlocker {
    /** One or two complete sentences for the user. */
    message: string;

    /** Whether the user may override this blocker (with --force). */
    forceable: boolean;

    /** The kind of error for a write refused because of this blocker. */
    errorKind: DiskErrorKind;
}

/**
 * Whether a disk's file system is safe to write, in terms that don't depend on the file system's
 * family: the TRSDOS gate and the CP/M gate both convert to this.
 */
export interface DiskWriteGate {
    access: TrsdosWriteAccess;

    /** Why the access isn't {@link TrsdosWriteAccess.WRITABLE}. Empty when the disk is writable. */
    blockers: DiskWriteBlocker[];
}

/**
 * The kind of error for a write refused because of these blockers: write protection or damage if that's all
 * there is, and otherwise read-only.
 *
 * @param blockers the gate's blockers, at least one.
 */
export function writeBlockersErrorKind(blockers: DiskWriteBlocker[]): DiskErrorKind {
    const kinds = new Set(blockers.map(blocker => blocker.errorKind));
    const onlyKind = kinds.size === 1 ? kinds.values().next().value : undefined;
    return onlyKind ?? DiskErrorKind.READ_ONLY;
}

/**
 * The kind of error for a write refused because of one kind of TRSDOS blocker.
 */
function writeBlockerErrorKind(kind: TrsdosWriteBlockerKind): DiskErrorKind {
    switch (kind) {
        case TrsdosWriteBlockerKind.WRITE_PROTECTED:
            return DiskErrorKind.WRITE_PROTECTED;
        case TrsdosWriteBlockerKind.DAMAGE:
            return DiskErrorKind.DAMAGED;
        case TrsdosWriteBlockerKind.UNSUPPORTED_LAYOUT:
        case TrsdosWriteBlockerKind.UNKNOWN_DOS:
        case TrsdosWriteBlockerKind.UNSUPPORTED_DOS:
        case TrsdosWriteBlockerKind.DOS_MISMATCH:
        case TrsdosWriteBlockerKind.RULE_SET_LAYOUT_MISMATCH:
        case TrsdosWriteBlockerKind.IMAGE_CANT_HOLD_DIRECTORY:
        case TrsdosWriteBlockerKind.LAYOUT_DOUBT:
        case TrsdosWriteBlockerKind.SIDES_UNPROVEN:
        case TrsdosWriteBlockerKind.DIRECTORY_SIZE_UNPROVEN:
        case TrsdosWriteBlockerKind.PROGRAM_OUTSIDE_FILES:
            return DiskErrorKind.READ_ONLY;
        default:
            assertNever(kind);
    }
}

/**
 * The kind of error for a write refused because of one kind of CP/M blocker.
 */
function cpmWriteBlockerErrorKind(kind: CpmWriteBlockerKind): DiskErrorKind {
    switch (kind) {
        case CpmWriteBlockerKind.WRITE_PROTECTED:
            return DiskErrorKind.WRITE_PROTECTED;
        case CpmWriteBlockerKind.DAMAGE:
            return DiskErrorKind.DAMAGED;
        case CpmWriteBlockerKind.UNSUPPORTED_LAYOUT:
        case CpmWriteBlockerKind.CPM3_ENTRIES:
        case CpmWriteBlockerKind.DIRECTORY_UNREADABLE:
        case CpmWriteBlockerKind.LAYOUT_DOUBT:
            return DiskErrorKind.READ_ONLY;
        default:
            assertNever(kind);
    }
}

/**
 * Convert a TRSDOS write gate to the family-independent one.
 */
export function trsdosWriteGateToDiskWriteGate(gate: TrsdosWriteGate): DiskWriteGate {
    return {
        access: gate.access,
        blockers: gate.blockers.map((blocker: TrsdosWriteBlocker) => ({
            message: blocker.message,
            forceable: blocker.forceable,
            errorKind: writeBlockerErrorKind(blocker.kind),
        })),
    };
}

/**
 * Convert a CP/M write gate to the family-independent one.
 */
export function cpmWriteGateToDiskWriteGate(gate: CpmWriteGate): DiskWriteGate {
    return {
        access: gate.access,
        blockers: gate.blockers.map(blocker => ({
            message: blocker.message,
            forceable: blocker.forceable,
            errorKind: cpmWriteBlockerErrorKind(blocker.kind),
        })),
    };
}

/**
 * Decide whether a command may write to a disk. (Exported for tests.)
 *
 * @param gate the write gate of the disk's file system, or undefined if we can't write its family.
 * @param fileSystemName the name and version of the disk's file system, for the message when the gate is
 * undefined.
 * @param purpose why the command wants to write.
 * @param force whether the user gave --force, which overrides every blocker that is forceable.
 */
export function decideWrite(gate: DiskWriteGate | undefined, fileSystemName: string, purpose: DiskWritePurpose,
                            force: boolean): DiskWriteDecision {

    if (gate === undefined) {
        return {
            allowed: false,
            error: "Writing " + fileSystemName + " disks isn't supported.",
            errorKind: DiskErrorKind.READ_ONLY,
        };
    }

    switch (gate.access) {
        case TrsdosWriteAccess.WRITABLE:
            return { allowed: true, warning: undefined };
        case TrsdosWriteAccess.REPAIR_ONLY:
            switch (purpose) {
                case DiskWritePurpose.REPAIR:
                    return { allowed: true, warning: undefined };
                case DiskWritePurpose.CHANGE:
                    break;
                default:
                    assertNever(purpose);
            }
            break;
        case TrsdosWriteAccess.READ_ONLY:
            break;
        default:
            assertNever(gate.access);
    }

    // Something stands in the way. Only --force can get past it, and only if all of it can be forced.
    const messages = gate.blockers.map(blocker => blocker.message).join(" ");
    const allForceable = gate.blockers.every(blocker => blocker.forceable);
    if (force && allForceable) {
        return { allowed: true, warning: "Writing anyway (--force): " + messages };
    }

    return {
        allowed: false,
        error: "Can't write to this disk: " + messages + (allForceable ? " Use --force to write anyway." : ""),
        errorKind: writeBlockersErrorKind(gate.blockers),
    };
}

/**
 * The kind of {@link DiskError} for a refusal by the writer.
 */
function writeErrorKindToDiskErrorKind(kind: TrsdosWriteErrorKind): DiskErrorKind {
    switch (kind) {
        case TrsdosWriteErrorKind.OTHER:
            return DiskErrorKind.GENERAL;
        case TrsdosWriteErrorKind.NO_SPACE:
            return DiskErrorKind.DISK_FULL;
        default:
            assertNever(kind);
    }
}

/**
 * The kind of {@link DiskError} for a refusal by the CP/M writer.
 */
function cpmWriteErrorKindToDiskErrorKind(kind: CpmWriteErrorKind): DiskErrorKind {
    switch (kind) {
        case CpmWriteErrorKind.OTHER:
            return DiskErrorKind.GENERAL;
        case CpmWriteErrorKind.NO_SPACE:
            return DiskErrorKind.DISK_FULL;
        default:
            assertNever(kind);
    }
}

/**
 * The kind of {@link DiskError} for a refusal by the MNFS writer.
 */
function mnfsWriteErrorKindToDiskErrorKind(kind: MnfsWriteErrorKind): DiskErrorKind {
    switch (kind) {
        case MnfsWriteErrorKind.OTHER:
        case MnfsWriteErrorKind.NOT_MNFS:
        case MnfsWriteErrorKind.EXISTS:
        case MnfsWriteErrorKind.INVALID_NAME:
        case MnfsWriteErrorKind.INVALID_PATH:
        case MnfsWriteErrorKind.IS_A_DIRECTORY:
        case MnfsWriteErrorKind.NOT_A_DIRECTORY:
        case MnfsWriteErrorKind.NOT_EMPTY:
        case MnfsWriteErrorKind.PROTECTED:
        case MnfsWriteErrorKind.BOOT_FILE:
        case MnfsWriteErrorKind.INVALID_MOVE:
        case MnfsWriteErrorKind.TOO_LARGE:
            return DiskErrorKind.GENERAL;
        case MnfsWriteErrorKind.NOT_CLEAN:
        case MnfsWriteErrorKind.READ_ONLY_VOLUME:
        case MnfsWriteErrorKind.BACKUP_ONLY:
            return DiskErrorKind.READ_ONLY;
        case MnfsWriteErrorKind.WRITE_PROTECTED:
            return DiskErrorKind.WRITE_PROTECTED;
        case MnfsWriteErrorKind.NO_SPACE:
            return DiskErrorKind.DISK_FULL;
        case MnfsWriteErrorKind.NOT_FOUND:
            return DiskErrorKind.NOT_FOUND;
        default:
            assertNever(kind);
    }
}

/**
 * Work out whether the session's MNFS volume is safe to write, and why not, as the family-independent gate.
 * What stops MnfsWriter from opening a volume can't be forced past, and neither can a volume that isn't clean (see
 * checkMnfs()), since the writer refuses it. Only write protection can be forced. There is no repair, so the
 * access is writable or read-only, never repair-only.
 *
 * @param mnfs the volume as the session decoded it.
 * @param image the floppy it's on.
 */
export function evaluateMnfsWriteGate(mnfs: Mnfs, image: FloppyDisk): DiskWriteGate {
    const blockers: DiskWriteBlocker[] = [];

    const protectionMessage = writeProtectionMessage(image);
    if (protectionMessage !== undefined) {
        blockers.push({message: protectionMessage, forceable: true, errorKind: DiskErrorKind.WRITE_PROTECTED});
    }
    if (mnfs.superblockUsed === MnfsSuperblockUsed.BACKUP || mnfs.staleBackup) {
        blockers.push({
            message: "This volume is known only by its backup superblock, and nothing should be written to such a volume.",
            forceable: false,
            errorKind: DiskErrorKind.READ_ONLY,
        });
    }
    if (mnfs.readOnly) {
        blockers.push({
            message: "This volume has a feature that this program doesn't know, which allows reading it but not writing it.",
            forceable: false,
            errorKind: DiskErrorKind.READ_ONLY,
        });
    }
    const check = checkMnfs(mnfs);
    if (check.verdict !== MnfsVerdict.CLEAN) {
        const first = check.findings.length > 0 ? " " + check.findings[0].message : "";
        blockers.push({
            message: `The volume isn't clean (${mnfsVerdictToString(check.verdict)}), so nothing will be written to ` +
                `it.${first}`,
            forceable: false,
            errorKind: DiskErrorKind.READ_ONLY,
        });
    }

    return {
        access: blockers.length === 0 ? TrsdosWriteAccess.WRITABLE : TrsdosWriteAccess.READ_ONLY,
        blockers,
    };
}

/**
 * The kind of error for a refusal from {@link MicroDosWriter}.
 */
function microDosWriteErrorKindToDiskErrorKind(kind: MicroDosWriteErrorKind): DiskErrorKind {
    switch (kind) {
        case MicroDosWriteErrorKind.NOT_FOUND:
            return DiskErrorKind.NOT_FOUND;
        case MicroDosWriteErrorKind.FULL:
            return DiskErrorKind.DISK_FULL;
        case MicroDosWriteErrorKind.READ_ONLY:
            return DiskErrorKind.READ_ONLY;
        case MicroDosWriteErrorKind.BAD_NAME:
        case MicroDosWriteErrorKind.EXISTS:
        case MicroDosWriteErrorKind.VERIFY:
            return DiskErrorKind.GENERAL;
        default:
            assertNever(kind);
    }
}

/**
 * Work out whether the session's Percom MicroDOS disk is safe to write, and why not, as the family-independent
 * gate. Only the Model I layout is written (OS/80 III keeps its file list in a BASIC program), and not when two
 * files share sectors. Only write protection can be forced. There is no repair, so the access is writable or
 * read-only.
 *
 * @param microDos the file system as the session decoded it.
 * @param image the floppy it's on.
 */
export function evaluateMicroDosWriteGate(microDos: MicroDos, image: FloppyDisk): DiskWriteGate {
    const blockers: DiskWriteBlocker[] = [];

    const protectionMessage = writeProtectionMessage(image);
    if (protectionMessage !== undefined) {
        blockers.push({message: protectionMessage, forceable: true, errorKind: DiskErrorKind.WRITE_PROTECTED});
    }
    const layoutProblem = microDosLayoutWriteProblem(microDos);
    if (layoutProblem !== undefined) {
        blockers.push({message: layoutProblem, forceable: false, errorKind: DiskErrorKind.READ_ONLY});
    }
    const overlap = findMicroDosOverlap(microDos.files);
    if (overlap !== undefined) {
        blockers.push({message: overlap, forceable: false, errorKind: DiskErrorKind.DAMAGED});
    }

    return {
        access: blockers.length === 0 ? TrsdosWriteAccess.WRITABLE : TrsdosWriteAccess.READ_ONLY,
        blockers,
    };
}

/**
 * Why a CP/M disk with no files can't be saved, which is also what the session says when it refuses to.
 *
 * @param layoutName the name of the layout that the session reads the disk with: its preset, if it has one.
 */
function emptyCpmSaveMessage(layoutName: string): string {
    return `Can't save: when it's opened again, this empty disk wouldn't be recognized as ${layoutName}. ` +
        `Give --cpm-format ${layoutName}, or add a file first.`;
}

/**
 * How a session saves its changes. These come from the global options of the "disk" command.
 */
export interface DiskSessionOptions {
    /**
     * The hard disk partition to work on (--partition): its number from 1, or its disk name. Undefined
     * to choose automatically when there is only one.
     */
    partition?: string | undefined;
    /** Where to save changes instead of the image (--output), or undefined to replace the image. */
    outputPathname?: string | undefined;
    /** Whether to never write anything, which wins over outputPathname (--dry-run). */
    dryRun?: boolean | undefined;
    /** The DOS whose rules to write by (--dos), or undefined to go by what the disk says. */
    ruleSet?: TrsdosRuleSet | undefined;
    /**
     * The CP/M layout to read a floppy with (--cpm-format), whatever it would be detected as. Only for floppies.
     * Use resolveCpmFormat() to make it from what the user typed.
     */
    cpmFormat?: CpmVerifiedLayout | undefined;
    /** Whether to write despite blockers that can be overridden (--force). */
    force?: boolean | undefined;
    /**
     * Shows a warning to the user, such as that --force is overriding a blocker. Without it, warnings
     * aren't shown.
     */
    warn?: ((message: string) => void) | undefined;
    /**
     * Where the system disks and boot sectors come from, for the operations that make disks (see
     * {@link DiskSession.templates}). Without it those operations fail.
     */
    templates?: DiskTemplateSource | undefined;
    /**
     * The time of the operations, which an MNFS change records in its intent block, or undefined to ask the clock at
     * each change. This is only for tests that need a disk to repeat.
     */
    now?: Date | undefined;
}

/**
 * The most undo states to keep. Older ones are dropped.
 */
export const MAX_UNDO_STATES = 100;

/**
 * The most bytes of changed blocks to keep in the undo and redo stacks together, not counting one whole copy of the
 * image. The most recent state is always kept. States share the blocks that didn't change, so only repeatedly
 * replacing most of a large image, such as by formatting a hard disk, reaches this.
 */
export const MAX_UNDO_BYTES = 256*1024*1024;

/**
 * The file name extension that makes decodeTrs80File() decode a hard disk image.
 */
const HARD_DISK_EXTENSION = ".hdv";

/**
 * Where a partition starts on its hard disk, which identifies it across changes to the disk.
 */
export interface PartitionLocation {
    /** The first physical cylinder. */
    cylinderOffset: number;
    /** The first physical head. */
    headOffset: number;
}

/**
 * The kinds of images that a session holds.
 */
type DiskImage = FloppyDisk | HdvHardDisk;

/**
 * Find the partition that the user means.
 *
 * @param partitions the hard disk's partitions.
 * @param wanted a partition number from 1, or a disk name (ignoring case), or a partition's directory
 * name (which is its disk name made safe, and unique).
 * @param describeChoices lists the partitions, for the error messages.
 * @return the partition's index.
 * @throws DiskError if there's no such partition or the name fits several.
 */
export function findPartitionIndex(partitions: readonly DecodedPartition[], wanted: string,
                                   describeChoices: () => string): number {
    const text = wanted.trim();
    if (partitions.length === 0) {
        throw new DiskError("The disk has no partitions that we recognize");
    }
    if (/^\d+$/.test(text)) {
        const number = Number(text);
        if (number >= 1 && number <= partitions.length) {
            return number - 1;
        }
        throw new DiskError("There is no partition " + text + ".\n" + describeChoices(), DiskErrorKind.NOT_FOUND);
    }

    const upperText = text.toUpperCase();
    const byDiskName = partitions.flatMap((p, i) => p.diskName.toUpperCase() === upperText ? [i] : []);
    if (byDiskName.length === 1) {
        return byDiskName[0];
    }
    if (byDiskName.length > 1) {
        throw new DiskError("Several partitions are named \"" + text + "\"; choose one by number.\n" +
            describeChoices());
    }
    const byDirectoryName = partitions.flatMap((p, i) => p.directoryName.toUpperCase() === upperText ? [i] : []);
    if (byDirectoryName.length === 1) {
        return byDirectoryName[0];
    }
    throw new DiskError("No partition is named \"" + text + "\".\n" + describeChoices(), DiskErrorKind.NOT_FOUND);
}

/**
 * The name of a partition as the user types it and as the prompt shows it: its disk name, or
 * "partition N" if the disk has no name.
 *
 * @param partition the partition.
 * @param number its number, from 1.
 */
export function partitionDisplayName(partition: DecodedPartition, number: number): string {
    return partition.diskName !== "" ? partition.diskName : "partition " + number;
}

/**
 * The file name extension that makes decodeTrs80File() use the decoder that produced each kind of floppy,
 * keyed by the floppy's class name.
 */
const FLOPPY_CLASS_EXTENSIONS: { [className: string]: string } = {
    Jv1FloppyDisk: ".jv1",
    Jv3FloppyDisk: ".jv3",
    DmkFloppyDisk: ".dmk",
    ScpFloppyDisk: ".scp",
    HfeFloppyDisk: ".hfe",
    HxcMfmFloppyDisk: ".mfm",
    ImdFloppyDisk: ".imd",
};

/**
 * Everything needed to put a session back the way it was: the image (or the lack of one), and which
 * version of the disk it is, for working out whether the disk differs from what was last saved.
 */
interface DiskState {
    /** The image's bytes, or undefined if the session had no disk. */
    snapshot: ImageSnapshot | undefined;
    /** The file name extension that selects the decoder for the bytes, or undefined if there's no disk. */
    extension: string | undefined;
    /** The revision number of this version of the disk. */
    revision: number;
    /**
     * The layout of the CP/M file system that the disk had when the state was captured, or undefined if it had none.
     * An empty CP/M directory doesn't decode on its own, so restoring the state decodes with this instead of
     * detecting.
     */
    cpmLayout: CpmLayout | undefined;
    /** The session's {@link DiskSession.keepsProgramInFiles}, which is about this disk and not one that replaced it. */
    keepsProgramInFiles: boolean | undefined;
}

/**
 * The undo and redo history of a session, for showing it and for moving through it. See
 * {@link DiskSession.getHistory}.
 */
export interface DiskHistory {
    /**
     * The label of every entry, oldest first: the undo stack's labels, then the redo stack's in the order
     * that they would be redone.
     */
    entries: string[];
    /** How many entries are applied (the undo stack's length), so entries[position - 1] is the latest one. */
    position: number;
    /**
     * The position whose disk is what was last saved, or undefined if that disk isn't in the history any
     * more (its state was dropped for size, or the history never held it).
     */
    savedPosition: number | undefined;
}

/**
 * A step in the undo or redo history: a state to go back to, and the command that changed the disk
 * between that state and the one on the other side of it.
 */
interface DiskHistoryEntry {
    /** The command line that made the change, such as "add hello.bas". */
    label: string;
    /** The state to restore. */
    state: DiskState;
}

/**
 * How the interactive shell lets a command have the terminal to itself, as the command that runs the
 * emulator needs: the shell is reading lines from the terminal, and the command must be the only reader.
 */
export interface DiskShellTerminal {
    /** Stop reading lines, and give the terminal back to how it was before the shell took it. */
    release(): void;
    /** Take the terminal again after {@link release}, and carry on reading lines. */
    reacquire(): void;
}

/**
 * The open disk that every "disk" command works on. Commands change the in-memory floppy, and the
 * session writes the result once at the end (or when the user says "save"), so a chain of commands
 * either all takes effect or none of it does.
 *
 * A session can start with no disk, when the image file doesn't exist yet. Then only the commands
 * that make a disk (or that don't need one) can run, and {@link setFloppy} gives it the new disk.
 */
export class DiskSession {
    /**
     * The image's name as the user knows it, for messages: its host pathname in trs80-tool, its file
     * name in a browser.
     */
    public readonly name: string;
    /**
     * The decoded floppy or hard disk, or undefined if the image doesn't exist yet and no command has made a disk.
     */
    private currentImage: DiskImage | undefined;
    /**
     * The LDOS-family partitions of the hard disk, in disk order. Empty for a floppy and for a hard disk with
     * none that we recognize. After a change, the changed partition's entry is decoded again.
     */
    private partitions: DecodedPartition[] = [];
    /**
     * The index in {@link partitions} of the partition that the commands work on, or undefined if none is
     * chosen. The choice is part of the session and not of the undo states, so undo never changes it.
     */
    private selectedPartitionIndex: number | undefined = undefined;
    /**
     * The DOS on the floppy or the selected partition, or undefined if we didn't recognize one. Decoded again
     * after each change.
     */
    private currentFileSystem: KnownFloppyFileSystem | undefined;
    /**
     * Whether {@link currentFileSystem}'s CP/M layout was settled earlier, because it came from a remembered layout
     * (after a change, undo, redo, revert, or replaced image) and not from detecting one. The CP/M write gate then
     * doesn't doubt the layout. One consequence is that if the user forced past a doubt once, later commands in the
     * session don't need --force again. False whenever the file system was just detected: on open, refresh, or a new
     * floppy. Set wherever currentFileSystem is.
     */
    private layoutSettled = false;
    /**
     * The layout that the user named (--cpm-format) for the floppy's CP/M file system, or undefined if the user
     * named none (or this isn't a CP/M disk). The saved disk may not be recognized as this layout when opened
     * again, which is allowed, with a warning (see {@link getSaveWarning}). Cleared by {@link setFloppy}.
     */
    private namedCpmFormat: CpmVerifiedLayout | undefined = undefined;
    /** Cache for getGranuleMap(), null until the first call (undefined is a valid result). */
    private granuleMap: TrsdosGranuleMap | string | undefined | null = null;
    /** Cache for getWriteGate(), null until the first call (undefined is a valid result). */
    private writeGate: TrsdosWriteGate | undefined | null = null;
    /**
     * Whether the disk, when the write gate first looked at it, didn't boot a program from outside its files, so that
     * removing its last file doesn't make it look like one that does. Undefined until then.
     */
    private keepsProgramInFiles: boolean | undefined = undefined;
    /** Cache for getCpmWriteGate(), null until the first call (undefined is a valid result). */
    private cpmWriteGate: CpmWriteGate | undefined | null = null;

    /** Cache for getMnfsWriteGate(), null until the first call (undefined is a valid result). */
    private mnfsWriteGate: DiskWriteGate | undefined | null = null;
    /** Where the next save goes: the image, or the --output file (and then wherever the last save went). */
    private currentSaveName: string;
    /** Whether saving is pretended (--dry-run). */
    private readonly dryRunOption: boolean;
    /** Shows a warning to the user. Does nothing if the options gave none. */
    public readonly warn: (message: string) => void;
    /** Whether the floppy has been written since the last save. */
    private changed = false;
    /** Whether abort() was called, so that nothing is saved. */
    private aborted = false;
    /** The DOS rules the user named (--dos), or undefined. */
    private readonly ruleSet: TrsdosRuleSet | undefined;
    /** Whether the user allows overriding blockers (--force). */
    private readonly force: boolean;
    /** Where the templates for making disks come from, or undefined if this session has none. */
    private readonly templateSource: DiskTemplateSource | undefined;
    /** Whether requireWritable() has already shown the warning about forcing. */
    private forceWarningShown = false;
    /** Whether we've said that old undo states were dropped to save memory. */
    private undoDropWarningShown = false;
    /** How many times the floppy has been written or replaced, so that a command can tell if it changed anything. */
    private modificationCount = 0;
    /** The revision number of the current version of the disk. Every change makes a new number. */
    private currentRevision = 0;
    /** The highest revision number given out. */
    private lastRevision = 0;
    /** The revision that is on disk (or was when the session opened), so that hasChanges() survives undo. */
    private savedRevision = 0;
    /** The disk as last saved or as opened, which {@link revert} goes back to. */
    private savedState: DiskState;
    /** The snapshot of the disk that was last captured or restored, which the next one shares its blocks with. */
    private latestSnapshot: ImageSnapshot | undefined = undefined;
    /** The states that {@link undo} goes back to, oldest first. */
    private undoStack: DiskHistoryEntry[] = [];
    /** The states that {@link redo} goes forward to, most recently undone last. */
    private redoStack: DiskHistoryEntry[] = [];
    /** The functions to call when the session changes, in the order they subscribed. */
    private changeListeners: (() => void)[] = [];
    /** How many holds are active (see {@link holdNotifications}). Notifications wait while it's above zero. */
    private notificationHoldCount = 0;
    /** Whether a change happened during a hold, so that releasing the last hold sends a notification. */
    private notificationPending = false;
    /**
     * The interactive shell's hold on the terminal, or undefined when there's no shell (a chain of commands on
     * the command line, or a script), when the terminal is free for a command to use.
     */
    public shellTerminal: DiskShellTerminal | undefined = undefined;

    // The fixed time of operations from the options, or undefined to ask the clock.
    private readonly nowOption: Date | undefined;

    /**
     * Use DiskSession.fromBinary() instead.
     */
    private constructor(name: string, image: DiskImage | undefined, fileSystem: KnownFloppyFileSystem | undefined,
                        options: DiskSessionOptions) {

        this.name = name;
        this.currentImage = image;
        this.currentFileSystem = fileSystem;
        this.currentSaveName = options.outputPathname ?? name;
        this.dryRunOption = options.dryRun ?? false;
        this.warn = options.warn ?? (() => {});
        this.ruleSet = options.ruleSet;
        this.force = options.force ?? false;
        this.templateSource = options.templates;
        this.nowOption = options.now;
        if (image !== undefined) {
            this.watchImage(image);
        }
        this.savedState = this.captureState();
    }

    /**
     * The message for a disk that has no file system we recognize: "Can't find a DOS directory on "NAME"", with the
     * reason in parentheses if the disk holds an MNFS volume that doesn't fit its image.
     */
    public noFileSystemMessage(): string {
        const image = this.currentImage;
        const mismatch = image instanceof FloppyDisk ? describeMnfsSizeMismatch(image) : undefined;
        return "Can't find a DOS directory on \"" + this.name + "\"" + (mismatch === undefined ? "" : " (" + mismatch + ")");
    }

    /**
     * Ask to be told whenever something changes that a view of the session would show: the disk's
     * contents, undo, redo, revert, saving, a new image, a new file system decoding, the selected partition
     * and abort. A change inside {@link runUndoable} is announced once, when the command is done and its
     * history entry is recorded. A listener that throws doesn't stop the others.
     *
     * @param listener called after each change, with no arguments.
     * @returns a function that removes the listener.
     */
    public onChange(listener: () => void): () => void {
        this.changeListeners.push(listener);

        return () => {
            const index = this.changeListeners.indexOf(listener);
            if (index >= 0) {
                this.changeListeners.splice(index, 1);
            }
        };
    }

    /**
     * Tell the listeners that the session changed, or if notifications are held then remember to
     * tell them when the last hold is released.
     */
    private notifyChange(): void {
        if (this.notificationHoldCount > 0) {
            this.notificationPending = true;
            return;
        }

        // Copy the list, so that a listener can unsubscribe (itself or another) while we call them.
        for (const listener of [...this.changeListeners]) {
            try {
                listener();
            } catch (e) {
                console.error("Error in a disk session change listener:", e);
            }
        }
    }

    /**
     * Hold back notifications until the matching {@link releaseNotifications}, so that many changes
     * make one notification, sent after the state is consistent.
     */
    private holdNotifications(): void {
        this.notificationHoldCount++;
    }

    /**
     * End a hold from {@link holdNotifications}. When the last hold ends, send one notification if
     * anything changed during the holds.
     */
    private releaseNotifications(): void {
        this.notificationHoldCount--;
        if (this.notificationHoldCount === 0 && this.notificationPending) {
            this.notificationPending = false;
            this.notifyChange();
        }
    }

    /**
     * Note a change to the floppy or hard disk whenever it's written.
     */
    private watchImage(image: DiskImage): void {
        const noteWrite = (): void => {
            if (image === this.currentImage) {
                this.changed = true;
                this.modificationCount++;
                this.notifyChange();
            }
        };
        // The two kinds of disk have dispatchers of different types.
        if (image instanceof FloppyDisk) {
            image.onWrite.subscribe(noteWrite);
        } else {
            image.onWrite.subscribe(noteWrite);
        }
    }

    /**
     * Decode a floppy or hard disk image. A floppy whose file system we don't recognize still opens,
     * since commands that work on the image itself don't need one. If there are no bytes then the
     * session has no disk (see {@link hasDisk}), for a command such as "create" to make one.
     *
     * A hard disk opens with its LDOS-family partitions found. If options.partition names one then it's
     * selected, and otherwise it's selected if it's the only one. See {@link selectPartition}.
     *
     * @param name the image's name as the user knows it, for messages and for choosing the decoder by its
     * extension.
     * @param binary the image's bytes, or undefined if the image doesn't exist yet.
     * @param options where and whether to save changes.
     * @throws DiskError if the bytes aren't a TRS-80 file we can decode, aren't a
     * floppy or a hard disk, if options.ruleSet is given and the file system isn't TRSDOS-family, or if
     * options.partition is given and doesn't name a partition.
     */
    public static fromBinary(name: string, binary: Uint8Array | undefined,
                             options: DiskSessionOptions = {}): DiskSession {

        if (binary === undefined) {
            return new DiskSession(name, undefined, undefined, options);
        }

        const trs80File = decodeTrs80File(binary, { filename: name });
        if (trs80File.error !== undefined) {
            throw new DiskError("Can't open \"" + name + "\": " + trs80File.error);
        }
        if (isHardDisk(trs80File)) {
            const session = new DiskSession(name, trs80File, undefined, options);
            session.findPartitions(options.partition);
            if (options.ruleSet !== undefined && session.partitions.length === 0) {
                throw new DiskError("--dos only applies to TRSDOS-family disks");
            }
            const shortWarning = describeShortHardDisk(trs80File, session.partitions);
            if (shortWarning !== undefined) {
                session.warn(shortWarning);
            }
            return session;
        }
        if (trs80File instanceof RawHardDisk) {
            throw new DiskError("Can't open \"" + name + "\": a Xenix or TRSDOS-II hard disk can be read, " +
                "but not opened as a disk to change");
        }
        if (!isFloppy(trs80File)) {
            throw new DiskError("Can't open \"" + name + "\": it's not a floppy or hard disk image");
        }
        if (options.partition !== undefined) {
            throw new DiskError("--partition only applies to hard disks");
        }

        if (options.cpmFormat !== undefined) {
            return DiskSession.fromFloppyWithCpmFormat(name, trs80File, options.cpmFormat, options);
        }

        const fileSystem = decodeFloppyFileSystem(trs80File);
        if (options.ruleSet !== undefined && !(fileSystem instanceof Trsdos)) {
            throw new DiskError("--dos only applies to TRSDOS-family disks");
        }

        return new DiskSession(name, trs80File, fileSystem, options);
    }

    /**
     * Open a floppy whose CP/M layout the user named. The layout is settled (the write gate doesn't doubt it), the
     * session remembers that it was named, and a warning says so if the disk reads as something else without it.
     *
     * @throws DiskError if the image can't hold the layout, or --dos is also given (CP/M isn't TRSDOS-family).
     */
    private static fromFloppyWithCpmFormat(name: string, floppy: FloppyDisk, cpmFormat: CpmVerifiedLayout,
                                           options: DiskSessionOptions): DiskSession {

        if (options.ruleSet !== undefined) {
            throw new DiskError("--dos only applies to TRSDOS-family disks, and --cpm-format makes this a CP/M disk");
        }
        const {cpm, warning} = decodeWithCpmFormat(floppy, cpmFormat, false);
        const session = new DiskSession(name, floppy, cpm, options);
        session.layoutSettled = true;
        session.namedCpmFormat = cpmFormat;
        if (warning !== undefined) {
            session.warn(warning);
        }

        return session;
    }

    /**
     * Find the partitions of the hard disk, and choose the one the commands work on: the one asked for, or
     * the only one. The selection starts over from whatever was asked for, so call this when the disk
     * is new or has been put back by an undo.
     *
     * @param wanted the number or disk name that the user gave, or undefined for none.
     * @throws DiskError if wanted doesn't name exactly one partition.
     */
    private findPartitions(wanted: string | undefined): void {
        const image = this.currentImage;
        this.partitions = image === undefined || image instanceof FloppyDisk ? [] : findHardDiskPartitions(image);
        this.selectedPartitionIndex = undefined;
        if (wanted !== undefined) {
            this.selectedPartitionIndex = this.resolvePartition(wanted);
        } else if (this.partitions.length === 1) {
            this.selectedPartitionIndex = 0;
        }
        this.currentFileSystem = this.selectedPartitionIndex === undefined ? undefined :
            this.partitions[this.selectedPartitionIndex].trsdos;
        this.granuleMap = null;
        this.writeGate = null;
        this.forceWarningShown = false;
    }

    /**
     * Find the partitions of the hard disk after its contents changed. Keep the user's choice of one if there's still
     * a partition at the same place, even if its number changed (as when undoing the delete of an earlier one).
     */
    private findPartitionsAgain(): void {
        const selected = this.selectedPartitionIndex === undefined ? undefined :
            this.partitions[this.selectedPartitionIndex].partition;
        this.findPartitions(undefined);
        const index = selected === undefined ? -1 : this.partitions.findIndex(({partition}) =>
            partition.cylinderOffset === selected.cylinderOffset && partition.headOffset === selected.headOffset);
        if (index >= 0) {
            this.selectedPartitionIndex = index;
            this.currentFileSystem = this.partitions[index].trsdos;
        }
    }

    /**
     * Whether the session's disk is a hard disk.
     */
    public isHardDisk(): boolean {
        return this.currentImage !== undefined && !(this.currentImage instanceof FloppyDisk);
    }

    /**
     * The LDOS-family partitions of the hard disk, in disk order (partition 1 first). Empty for a floppy.
     */
    public getPartitions(): readonly DecodedPartition[] {
        return this.partitions;
    }

    /**
     * The number (from 1) of the partition that the commands work on, or undefined if none is chosen,
     * which is also the case for a floppy.
     */
    public get selectedPartitionNumber(): number | undefined {
        return this.selectedPartitionIndex === undefined ? undefined : this.selectedPartitionIndex + 1;
    }

    /**
     * The name of the selected partition, as the prompt shows it, or undefined if none is selected.
     */
    public get selectedPartitionName(): string | undefined {
        const index = this.selectedPartitionIndex;
        return index === undefined ? undefined : partitionDisplayName(this.partitions[index], index + 1);
    }

    /**
     * Find the partition that the user means. See {@link findPartitionIndex}.
     */
    private resolvePartition(wanted: string): number {
        return findPartitionIndex(this.partitions, wanted, () => this.describePartitionChoices());
    }

    /**
     * Choose the partition that the following commands work on.
     *
     * @param wanted a partition number from 1, or a disk name.
     * @throws DiskError if the disk isn't a hard disk, or wanted doesn't name exactly one partition.
     */
    public selectPartition(wanted: string): void {
        if (!this.isHardDisk()) {
            throw new DiskError("The disk is a floppy, which has no partitions");
        }
        this.selectedPartitionIndex = this.resolvePartition(wanted);
        this.currentFileSystem = this.partitions[this.selectedPartitionIndex].trsdos;
        this.granuleMap = null;
        this.writeGate = null;
        this.forceWarningShown = false;
        this.notifyChange();
    }

    /**
     * Find the partition that the user means, for a command that works on one (such as "partition --delete").
     *
     * @param wanted a partition number from 1, or a disk name (ignoring case).
     * @return the partition's number, from 1.
     * @throws DiskError if the disk isn't a hard disk, or wanted doesn't name exactly one partition.
     */
    public findPartitionNumber(wanted: string): number {
        if (!this.isHardDisk()) {
            throw new DiskError("The disk is a floppy, which has no partitions");
        }
        return this.resolvePartition(wanted) + 1;
    }

    /**
     * The partition that the commands work on.
     *
     * @throws DiskError if the disk isn't a hard disk, or no partition is selected (saying how to choose one).
     */
    public getSelectedPartition(): DecodedPartition {
        if (!this.isHardDisk()) {
            throw new DiskError("The disk is a floppy, which has no partitions");
        }
        const index = this.selectedPartitionIndex;
        if (index === undefined) {
            if (this.partitions.length === 0) {
                throw new DiskError("The disk has no partitions that we recognize; \"partition --add\" makes one");
            }
            throw this.makeNoPartitionError();
        }
        return this.partitions[index];
    }

    /**
     * Whether a partition can be written, as the write gate sees it, or the reason it can't. Uses the
     * rules the user named with --dos, if any.
     *
     * @param partition the partition.
     * @return undefined if it can be written, or the blockers' messages.
     */
    public partitionReadOnlyReason(partition: DecodedPartition): string | undefined {
        const gate = evaluateTrsdosWriteGate(partition.trsdos, this.ruleSet);
        switch (gate.access) {
            case TrsdosWriteAccess.WRITABLE:
                return undefined;
            case TrsdosWriteAccess.REPAIR_ONLY:
            case TrsdosWriteAccess.READ_ONLY:
                return gate.blockers.map(blocker => blocker.message).join(" ");
            default:
                assertNever(gate.access);
        }
    }

    /**
     * One line for each partition, for choosing among them: its number, where it is, its disk name, its DOS,
     * its number of files, and whether it can be written. The selected one is marked with "*".
     */
    public describePartitionLines(): string[] {
        return this.partitions.map((partition, index) => {
            const readOnlyReason = this.partitionReadOnlyReason(partition);
            const files = pluralizeWithCount(partition.trsdos.getDirEntries(false).length, "file");
            const mark = index === this.selectedPartitionIndex ? "*" : " ";
            return [
                mark + (index + 1).toString().padStart(2),
                "  " + partition.partition.describeLocation(),
                partition.diskName === "" ? "(no name)" : partition.diskName,
                partition.trsdos.nameAndVersion,
                files,
                readOnlyReason === undefined ? "writable" : "read-only",
            ].join("  ");
        });
    }

    /**
     * The partitions listed for the user to choose from, with how to choose, for an error message.
     */
    private describePartitionChoices(): string {
        return "Partitions:\n" + this.describePartitionLines().map(line => "  " + line).join("\n") +
            "\nChoose one with --partition N|NAME on the command line, or the \"partition\" command.";
    }

    /**
     * The error for a command that needs a file system on a hard disk where none is chosen: either there
     * are no partitions, or there are several and the user hasn't said which.
     */
    private makeNoPartitionError(): DiskError {
        if (this.partitions.length === 0) {
            return new DiskError("Can't find an LDOS, LS-DOS, DOSPLUS, NEWDOS/80, or MultiDOS partition on \"" + this.name +
                "\" (CP/M hard disks aren't supported yet)");
        }
        return new DiskError("This hard disk has " + this.partitions.length + " partitions, and the command works " +
            "on one.\n" + this.describePartitionChoices());
    }

    /**
     * Whether the session has a disk: the image existed when it was opened, or a command has made one.
     */
    public hasDisk(): boolean {
        return this.currentImage !== undefined;
    }

    /**
     * Check that the session has a disk, for the commands that need one.
     *
     * @throws DiskError saying that the image doesn't exist and how to make it, if there's no disk.
     */
    public requireDisk(): void {
        if (this.currentImage === undefined) {
            throw this.makeNoDiskError();
        }
    }

    /**
     * The error for a command that needs a disk when the session has none.
     */
    private makeNoDiskError(): DiskError {
        return new DiskError(this.name + " doesn't exist; use \"create\" to make it", DiskErrorKind.NOT_FOUND);
    }

    /**
     * The decoded floppy, for the commands that only work on floppy images.
     *
     * @throws DiskError if the session has no disk, or the disk is a hard disk.
     */
    public get floppy(): FloppyDisk {
        const image = this.currentImage;
        if (image === undefined) {
            throw this.makeNoDiskError();
        }
        if (!(image instanceof FloppyDisk)) {
            throw new DiskError("This command works on floppy images, not hard disks");
        }
        return image;
    }

    /**
     * The decoded hard disk.
     *
     * @throws DiskError if the session has no disk, or the disk is a floppy.
     */
    public get hardDisk(): HdvHardDisk {
        const image = this.image;
        if (image instanceof FloppyDisk) {
            throw new DiskError("This command works on hard disks, not floppy images");
        }
        return image;
    }

    /**
     * The decoded floppy or hard disk.
     *
     * @throws DiskError if the session has no disk.
     */
    public get image(): FloppyDisk | HdvHardDisk {
        if (this.currentImage === undefined) {
            throw this.makeNoDiskError();
        }
        return this.currentImage;
    }

    /**
     * Where the system disks and boot sectors for making disks come from.
     *
     * @throws DiskError if the session was opened without templates.
     */
    public get templates(): DiskTemplateSource {
        if (this.templateSource === undefined) {
            throw new DiskError("This build has no disk templates");
        }
        return this.templateSource;
    }

    /**
     * Where the next save goes: the image, or the --output file.
     */
    public get saveName(): string {
        return this.currentSaveName;
    }

    /**
     * Put a new floppy in the session, replacing the one it has if any (the caller decides whether that's
     * allowed). The new disk counts as a change that hasn't been saved, even if it's identical to the
     * old one, since it replaces the whole image. The file system is decoded again, and the caches and
     * the warning about forcing start over.
     *
     * @param floppy the new floppy, with the contents to be saved.
     */
    public setFloppy(floppy: FloppyDisk): void {
        // A new disk is detected afresh, whatever layout the old one had.
        this.installFloppy(floppy, decodeFloppyFileSystem(floppy), undefined);
    }

    /**
     * Put a new CP/M floppy in the session with the layout that the caller made it with, as {@link setFloppy} does
     * but without detecting the layout. The layout counts as named by the user (as if --cpm-format had been given),
     * so the write gate doesn't doubt it, and the disk can be saved even if it wouldn't be recognized as that
     * layout when it's opened again (see {@link getSaveWarning}).
     *
     * @param floppy the new floppy, with the contents to be saved.
     * @param preset the layout that the floppy was made with.
     * @throws DiskError if the image can't hold the layout.
     */
    public setCpmFloppy(floppy: FloppyDisk, preset: CpmVerifiedLayout): void {
        // A disk that was just made has nothing to say about what it reads as without the layout, so no warning.
        const {cpm} = decodeWithCpmFormat(floppy, preset, false);
        this.installFloppy(floppy, cpm, preset);
    }

    /**
     * Make a floppy the session's disk, with its file system already decoded.
     *
     * @param floppy the new floppy.
     * @param fileSystem its file system, or undefined if none was recognized.
     * @param namedCpmFormat the CP/M layout that the user named for it, if they did, which also settles the layout.
     */
    private installFloppy(floppy: FloppyDisk, fileSystem: KnownFloppyFileSystem | undefined,
                          namedCpmFormat: CpmVerifiedLayout | undefined): void {

        this.currentImage = floppy;
        this.partitions = [];
        this.selectedPartitionIndex = undefined;
        this.currentFileSystem = fileSystem;
        this.layoutSettled = namedCpmFormat !== undefined;
        this.namedCpmFormat = namedCpmFormat;
        this.granuleMap = null;
        this.writeGate = null;
        this.keepsProgramInFiles = undefined;
        this.cpmWriteGate = null;
        this.mnfsWriteGate = null;
        this.forceWarningShown = false;
        this.changed = true;
        this.modificationCount++;
        this.watchImage(floppy);
        this.notifyChange();
    }

    /**
     * Put a new hard disk in the session, replacing the disk it has if any (the caller decides whether that's
     * allowed). As with {@link setFloppy}, the new disk counts as a change that hasn't been saved. The
     * disk's partitions are found, so a disk that the caller has formatted partitions on already has them,
     * and the only one is selected.
     *
     * @param hardDisk the new disk, with the contents to be saved.
     */
    public setHardDisk(hardDisk: HdvHardDisk): void {
        this.currentImage = hardDisk;
        this.changed = true;
        this.modificationCount++;
        this.watchImage(hardDisk);
        this.findPartitions(undefined);
        this.notifyChange();
    }

    /**
     * Refuse to add, delete or format partitions on a NEWDOS/80 or MultiDOS hard disk. NEWDOS/80's PDRIVE
     * table describes its partitions, which we don't update, and both DOSes' partitions are a different
     * layout than the LDOS ones that we format. --force doesn't override this. Commands that change
     * partitions call this before anything else, so that this is the reason given; {@link changeHardDisk}
     * calls it too.
     *
     * @throws DiskError if any partition is NEWDOS/80's or MultiDOS's.
     */
    public checkPartitionsCanChange(): void {
        const newdos80 = this.partitions.some(partition => partition.trsdos.newdos80Partition !== undefined);
        if (newdos80) {
            throw new DiskError("This is a NEWDOS/80 hard disk, and adding, deleting or formatting its partitions " +
                "isn't supported yet.", DiskErrorKind.READ_ONLY);
        }
        const multidos = this.partitions.some(partition => partition.trsdos.multidosPartition);
        if (multidos) {
            throw new DiskError("This is a MultiDOS hard disk, and adding, deleting or formatting its partitions " +
                "isn't supported yet.", DiskErrorKind.READ_ONLY);
        }
    }

    /**
     * Change the hard disk's partitions, as "partition --add" and "format" do: run the change on the disk,
     * then find its partitions again, since the change can add, remove or rewrite them. The change counts as
     * a change to be saved and undone. Unlike {@link changeTrsdos} this isn't all or nothing, but a change
     * should check its arguments before it writes anything.
     *
     * A write-protected image is refused unless the user said to write anyway (--force, either the global
     * one or the command's own, which the caller passes as commandForce), as for writes to files.
     *
     * @param change makes the changes to the disk. It can throw a DiskError.
     * @param select where the partition to select afterward starts, or undefined to select none. As when the
     * disk is opened, the only partition is selected anyway.
     * @param commandForce whether the command itself was given --force.
     * @throws DiskError if the disk is a floppy, write-protected or NEWDOS/80's (see
     * {@link checkPartitionsCanChange}), or whatever change() throws.
     */
    public changeHardDisk(change: (hardDisk: HdvHardDisk) => void, select: PartitionLocation | undefined,
                          commandForce: boolean): void {

        this.checkPartitionsCanChange();
        const hardDisk = this.hardDisk;
        if (hardDisk.isWriteProtected()) {
            const message = hardDiskWriteProtectionMessage(hardDisk) ?? "The disk is write-protected.";
            if (!this.force && !commandForce) {
                throw new DiskError("Can't write to this disk: " + message + " Use --force to write anyway.",
                    DiskErrorKind.WRITE_PROTECTED);
            }
            if (!this.forceWarningShown) {
                this.warn("Writing anyway (--force): " + message);
                this.forceWarningShown = true;
            }
            this.clearWriteProtection();
        }

        this.holdNotifications();
        try {
            change(hardDisk);
        } finally {
            // Even if the change failed partway, the disk may have changed.
            this.findPartitions(undefined);
            if (select !== undefined) {
                const index = this.partitions.findIndex(p => p.partition.cylinderOffset === select.cylinderOffset &&
                    p.partition.headOffset === select.headOffset);
                if (index >= 0) {
                    this.selectedPartitionIndex = index;
                    this.currentFileSystem = this.partitions[index].trsdos;
                }
            }
            this.notificationPending = true;
            this.releaseNotifications();
        }
    }

    /**
     * Decode the file system again, and start the caches over, after something other than a command
     * wrote to the disk in place (such as a DOS running in the emulator, which can change anything,
     * even the layout of a track). The writes have already counted as changes to the disk.
     */
    public refreshFileSystem(): void {
        if (this.isHardDisk()) {
            this.findPartitionsAgain();
        } else {
            this.currentFileSystem = decodeFloppyFileSystem(this.floppy);
        }
        this.layoutSettled = false;
        // Detection chose the layout again, so it's no longer the one the user named.
        this.namedCpmFormat = undefined;
        this.granuleMap = null;
        this.writeGate = null;
        this.keepsProgramInFiles = undefined;
        this.cpmWriteGate = null;
        this.mnfsWriteGate = null;
        this.forceWarningShown = false;
        this.notifyChange();
    }

    /**
     * The DOS on the floppy, or on the selected partition of a hard disk, or undefined if we didn't recognize
     * one. After a change to the disk this is a new object, so don't hold on to the old one.
     *
     * @throws DiskError if the disk is a hard disk and no partition is selected: there are none that we
     * recognize, or several and the user hasn't chosen one.
     */
    public get fileSystem(): KnownFloppyFileSystem | undefined {
        if (this.isHardDisk() && this.selectedPartitionIndex === undefined) {
            throw this.makeNoPartitionError();
        }
        return this.currentFileSystem;
    }

    /**
     * Whether the user allows overriding blockers (--force), for operations that pass it on, such as deleting a file
     * that the file system marks read-only.
     */
    public get forced(): boolean {
        return this.force;
    }

    /**
     * Whether the floppy has been changed since it was opened or last saved.
     */
    public hasChanges(): boolean {
        return this.changed;
    }

    /**
     * Whether saving is pretended (--dry-run), so that nothing is written.
     */
    public get dryRun(): boolean {
        return this.dryRunOption;
    }

    /**
     * Whether {@link abort} was called, so that nothing is saved.
     */
    public isAborted(): boolean {
        return this.aborted;
    }

    /**
     * The bytes of the session's file as they're saved: the image, gzipped if {@link saveName} ends in ".gz".
     */
    public fileBytes(): Uint8Array {
        return compressForName(this.saveName, this.image.binary);
    }

    /**
     * Write the file's bytes (see {@link fileBytes}, which are compressed if the save name ends in ".gz") to
     * where the changes go (the image, or the --output file), if there are changes.
     * The write replaces the whole file at once, so a failure leaves the old file. After this, later saves go
     * to the same file. With --dry-run this writes nothing and the changes stay pending.
     *
     * @param write writes the bytes to the named place. It must either write the whole file or throw, so that
     * a failure leaves the old file.
     * @returns the name written, or undefined if nothing was written because there were no changes
     * (or because of --dry-run).
     * @throws DiskError if the file can't be written, or if {@link getSaveBlocker} gives a reason not to.
     */
    public save(write: (saveName: string, binary: Uint8Array) => void): string | undefined {
        if (!this.changed || this.dryRunOption) {
            return undefined;
        }
        this.requireSaveable();

        try {
            write(this.saveName, this.fileBytes());
        } catch (e: any) {
            throw new DiskError("Can't save \"" + this.saveName + "\": " + (e.message ?? String(e)));
        }
        this.markSaved();

        return this.saveName;
    }

    /**
     * Why the disk can't be saved as it is, or undefined if it can. Only CP/M and MNFS disks are ever refused (see
     * {@link getMnfsSaveBlocker} for MNFS). A CP/M disk
     * doesn't record its layout, so it's found by trying each layout and keeping the one whose directory reads best
     * (see decodeCpm() in trs80-base), or, for a disk with no files, the layouts that the blank-disk rules leave
     * (see decodeBlankCpm()). A session remembers the layout of a disk that it changed, so it can work on a disk that
     * a fresh open wouldn't recognize that way: one with no files that the blank-disk rules read some other way or
     * not at all, or with so few good entries left, next to bad ones, that another layout or none scores better. The
     * saved image would be misread or unrecognized when it's opened again, so this decodes the current image afresh,
     * as opening a file does, and refuses unless that gives the same layout, unless the user named the layout. Every
     * path that writes the session's image out (not an in-memory conversion) must check this: see
     * {@link requireSaveable}.
     *
     * @returns the message to show the user, or undefined if saving is allowed.
     */
    public getSaveBlocker(): string | undefined {
        if (this.isHardDisk()) {
            return undefined;
        }
        const fileSystem = this.currentFileSystem;
        const image = this.currentImage;
        if (fileSystem instanceof Mnfs && image instanceof FloppyDisk) {
            return this.getMnfsSaveBlocker(image);
        }
        if (!(fileSystem instanceof Cpm) || !(image instanceof FloppyDisk)) {
            return undefined;
        }

        // A layout that the user named is allowed to need the flag again (see getSaveWarning).
        if (this.namedCpmFormat !== undefined) {
            return undefined;
        }

        if (this.reopensAsSameLayout(fileSystem, image)) {
            return undefined;
        }

        // A file is an entry of user 0 to 15, which is what the decoder keeps.
        const empty = fileSystem.getDirEntries(true).length === 0;
        if (empty) {
            const preset = findCpmVerifiedLayout(fileSystem);
            return emptyCpmSaveMessage(preset === undefined ? fileSystem.nameAndVersion : preset.id);
        }
        return "Can't save: when it's opened again, this disk wouldn't be recognized as " +
            fileSystem.nameAndVersion + " with its current layout, because too few good directory entries are " +
            "left to tell. Add a file, or undo the change.";
    }

    /**
     * The MNFS half of {@link getSaveBlocker}. A volume that we could write to (see {@link getMnfsWriteGate}) has to
     * be a clean MNFS volume when it's opened afresh, as WRITER_RULES.md in the format's package says to check after
     * saving, or the image isn't saved. A volume that was never writable, because it was damaged when it was opened,
     * has only been changed in ways that don't touch its file system (its write-protect flag, say), so it saves.
     *
     * @param image the session's floppy.
     */
    private getMnfsSaveBlocker(image: FloppyDisk): string | undefined {
        const gate = this.getMnfsWriteGate();
        const wasWritable = gate !== undefined && gate.blockers.every(blocker => blocker.forceable);
        if (!wasWritable) {
            return undefined;
        }

        const reopened = decodeFloppyFileSystem(image);
        if (!(reopened instanceof Mnfs)) {
            return "Can't save: when it's opened again, this disk wouldn't be recognized as an MNFS disk.";
        }
        const check = checkMnfs(reopened);
        if (check.verdict !== MnfsVerdict.CLEAN) {
            return `Can't save: when it's opened again, this disk wouldn't be a clean MNFS volume (` +
                `${mnfsVerdictToString(check.verdict)}).`;
        }
        return undefined;
    }

    /**
     * Whether a fresh decoding of the image, as opening it does, gives the same CP/M layout as the session's.
     */
    private reopensAsSameLayout(fileSystem: Cpm, image: FloppyDisk): boolean {
        const reopened = decodeFloppyFileSystem(image);
        return reopened instanceof Cpm && reopened.sameLayout(fileSystem);
    }

    /**
     * A warning to show when saving, or undefined if there's none. It's for a CP/M disk whose layout the user named
     * (--cpm-format) and that wouldn't be recognized as that layout when it's opened again, so that the user knows
     * to name it again.
     */
    public getSaveWarning(): string | undefined {
        const fileSystem = this.currentFileSystem;
        const image = this.currentImage;
        const named = this.namedCpmFormat;
        if (named === undefined || !(fileSystem instanceof Cpm) || !(image instanceof FloppyDisk)) {
            return undefined;
        }
        return this.reopensAsSameLayout(fileSystem, image) ? undefined :
            `To read this disk again, give --cpm-format ${named.id}.`;
    }

    /**
     * Throw if the disk can't be saved as it is, as {@link getSaveBlocker} says.
     *
     * @throws DiskError if there's a reason not to save.
     */
    public requireSaveable(): void {
        const blocker = this.getSaveBlocker();
        if (blocker !== undefined) {
            throw new DiskError(blocker, DiskErrorKind.READ_ONLY);
        }
    }

    /**
     * Note that the current disk is the one that is saved (or, with --dry-run, that would have been): there
     * are no changes now, and {@link revert} goes back to this disk. The undo and redo history is kept.
     * {@link save} calls this; call it directly after writing the image some other way, or after
     * reporting a dry run.
     */
    public markSaved(): void {
        this.changed = false;
        this.savedRevision = this.currentRevision;
        this.savedState = this.captureState();
        this.notifyChange();
    }

    /**
     * Give up on the changes: nothing is saved from now on, including at the end of the run.
     *
     * @returns the pathname whose changes were discarded, or undefined if there were none.
     */
    public abort(): string | undefined {
        const discardedPathname = this.changed ? this.currentSaveName : undefined;
        this.aborted = true;
        this.changed = false;
        this.notifyChange();

        return discardedPathname;
    }

    /**
     * Capture the current disk, with a snapshot of its bytes.
     */
    private captureState(): DiskState {
        const image = this.currentImage;
        const snapshot = image === undefined ? undefined : ImageSnapshot.capture(image.binary, this.latestSnapshot);
        if (snapshot !== undefined) {
            this.latestSnapshot = snapshot;
        }
        return {
            snapshot,
            extension: image === undefined ? undefined : DiskSession.extensionForImage(image),
            revision: this.currentRevision,
            cpmLayout: this.currentFileSystem instanceof Cpm ? this.currentFileSystem.getLayout() : undefined,
            keepsProgramInFiles: this.keepsProgramInFiles,
        };
    }

    /**
     * The file name extension that makes {@link decodeTrs80File} choose the decoder that makes this kind of
     * floppy or hard disk.
     *
     * @throws Error if the image is of a kind that the session doesn't know (a bug).
     */
    private static extensionForImage(image: DiskImage): string {
        if (!(image instanceof FloppyDisk)) {
            return HARD_DISK_EXTENSION;
        }
        const extension = FLOPPY_CLASS_EXTENSIONS[image.className];
        if (extension === undefined) {
            throw new Error("Unknown kind of floppy: " + image.className);
        }
        return extension;
    }

    /**
     * Decode image bytes as the session's disk, as {@link fromBinary} does for a file, keeping the user's choice of
     * partition on a hard disk when the partitions are where they were.
     *
     * @param binary the bytes, which the new image owns.
     * @param extension the file name extension that sends them to the right decoder.
     * @param cpmLayout the layout of the CP/M file system that the floppy had, if it had one. It's decoded with
     * that layout instead of detecting one, since a CP/M disk with no files can't be detected. Detection stays the
     * only path for an image that's newly opened.
     * @throws Error if the bytes don't decode as a floppy or a hard disk (a bug, since they came from one).
     */
    private loadImage(binary: Uint8Array, extension: string, cpmLayout: CpmLayout | undefined): void {
        // The extension sends the bytes to the decoder that made this kind of floppy in the first place.
        const trs80File = decodeTrs80File(binary, { filename: "state" + extension });
        if (trs80File.error !== undefined) {
            throw new Error("Can't decode the disk again: " + trs80File.error);
        }
        if (isHardDisk(trs80File)) {
            this.currentImage = trs80File;
            this.layoutSettled = false;
            this.findPartitionsAgain();
        } else if (isFloppy(trs80File)) {
            this.currentImage = trs80File;
            this.partitions = [];
            this.selectedPartitionIndex = undefined;
            this.currentFileSystem = cpmLayout === undefined ? decodeFloppyFileSystem(trs80File) :
                decodeCpmWithLayout(trs80File, {...cpmLayout, geometry: trs80File.getGeometry()}, false);
            this.layoutSettled = cpmLayout !== undefined;
        } else {
            throw new Error("Can't decode the disk again: it didn't decode as a floppy or a hard disk");
        }
        this.watchImage(trs80File);
    }

    /**
     * Replace the disk with a copy of its image changed outside the file system (such as its write-protect
     * flag), which must decode as the same kind of image. It counts as a change to be saved and undone, and
     * the selected partition of a hard disk stays selected.
     *
     * @param binary the changed bytes, which the session owns from now on.
     */
    public replaceImageBinary(binary: Uint8Array): void {
        const image = this.currentImage;
        if (image === undefined) {
            throw this.makeNoDiskError();
        }
        // The file system isn't what changed, so a CP/M disk keeps its layout.
        const fileSystem = this.currentFileSystem;
        this.loadImage(binary, DiskSession.extensionForImage(image),
            fileSystem instanceof Cpm ? fileSystem.getLayout() : undefined);
        this.granuleMap = null;
        this.writeGate = null;
        this.cpmWriteGate = null;
        this.mnfsWriteGate = null;
        this.forceWarningShown = false;
        this.changed = true;
        this.modificationCount++;
        this.notifyChange();
    }

    /**
     * Put the session back to a captured state: decode its image again (from a copy, since the disk writes
     * into its own bytes), as {@link fromBinary} does for a file, and start the caches over. Whether the disk
     * counts as changed depends on whether it is the saved version.
     */
    private restoreState(state: DiskState): void {
        if (state.snapshot === undefined || state.extension === undefined) {
            this.currentImage = undefined;
            this.currentFileSystem = undefined;
            this.layoutSettled = false;
            this.partitions = [];
            this.selectedPartitionIndex = undefined;
        } else {
            this.latestSnapshot = state.snapshot;
            this.loadImage(state.snapshot.toBytes(), state.extension, state.cpmLayout);
        }
        this.granuleMap = null;
        this.writeGate = null;
        this.keepsProgramInFiles = state.keepsProgramInFiles;
        this.cpmWriteGate = null;
        this.mnfsWriteGate = null;
        this.currentRevision = state.revision;
        this.changed = state.revision !== this.savedRevision;
    }

    /**
     * Run a command that may change the disk, noting a way to undo it. If the command changes the disk (even
     * if it then fails, since the disk is left however it got to) then the state from before it is put on the
     * undo stack and the redo stack is cleared. If it changes nothing then nothing is recorded.
     *
     * @param label the command line, to say what {@link undo} undid, such as "add hello.bas", or a function that
     * gives it once the command is done (for a command whose options can change while it runs, such as booting
     * in a page, where the model can be changed in the emulator's panel).
     * @param run runs the command. If it returns a promise (as a command that runs the emulator does) then
     * the whole time until the promise settles is one step.
     * @returns a promise that resolves when the command is done.
     * @throws whatever run() throws, or rejects with.
     */
    public async runUndoable(label: string | (() => string), run: () => void | Promise<void>): Promise<void> {
        const before = this.captureState();
        const modificationCountBefore = this.modificationCount;
        // Hold notifications so that a listener sees the history entry along with the change.
        this.holdNotifications();
        try {
            await run();
        } finally {
            const modified = this.modificationCount !== modificationCountBefore;
            if (modified) {
                this.pushUndoState(typeof label === "string" ? label : label(), before);
            }
            this.releaseNotifications();
        }
    }

    /**
     * Record that the disk was just changed from the given state, giving the new disk a revision number.
     */
    private pushUndoState(label: string, before: DiskState): void {
        this.undoStack.push({ label, state: before });
        this.redoStack = [];
        this.currentRevision = ++this.lastRevision;
        this.trimUndoHistory();
    }

    /**
     * Drop the oldest undo states while there are too many, or while they hold too many bytes in total.
     * The newest state is always kept. The first time that states are dropped for their size, say so.
     */
    private trimUndoHistory(): void {
        for (;;) {
            const tooMany = this.undoStack.length > MAX_UNDO_STATES;
            const tooBig = this.undoStack.length > 1 && this.historyByteCount() > MAX_UNDO_BYTES;
            if (!tooMany && !tooBig) {
                break;
            }

            this.undoStack.shift();
            if (!tooMany && !this.undoDropWarningShown) {
                // Say so once, since losing the ability to undo is a surprise.
                this.undoDropWarningShown = true;
                this.warn("The changes to the disk take a lot of memory, so the oldest ones can no longer be undone.");
            }
        }
    }

    /**
     * The number of bytes that the undo and redo stacks take, not counting one whole copy of the image.
     */
    private historyByteCount(): number {
        // States can have the same snapshot, such as when a command writes the bytes that were already there.
        const snapshots = new Set<ImageSnapshot>();
        for (const entry of [...this.undoStack, ...this.redoStack]) {
            if (entry.state.snapshot !== undefined) {
                snapshots.add(entry.state.snapshot);
            }
        }

        let byteCount = 0;
        for (const snapshot of snapshots) {
            byteCount += snapshot.addedByteCount;
        }

        return byteCount;
    }

    /**
     * Undo the most recent change to the disk, restoring it as it was before. The change can be redone.
     *
     * @returns the command line of the change that was undone, or undefined if there is nothing to undo.
     */
    public undo(): string | undefined {
        const entry = this.undoStack.pop();
        if (entry === undefined) {
            return undefined;
        }

        this.redoStack.push({ label: entry.label, state: this.captureState() });
        this.restoreState(entry.state);
        this.notifyChange();

        return entry.label;
    }

    /**
     * Redo the change that was most recently undone.
     *
     * @returns the command line of the change that was redone, or undefined if there is nothing to redo.
     */
    public redo(): string | undefined {
        const entry = this.redoStack.pop();
        if (entry === undefined) {
            return undefined;
        }

        this.undoStack.push({ label: entry.label, state: this.captureState() });
        this.restoreState(entry.state);
        this.notifyChange();

        return entry.label;
    }

    /**
     * Put the disk back the way it was when it was last saved (or when the session opened, if it hasn't
     * been saved). If the saved disk is still in the history, this undoes (or redoes) the changes back to it,
     * as that many undos would. Otherwise (the change after it was dropped to save memory, or it was undone and
     * then replaced by another change) this is a change like any other, which can be undone, and which clears
     * the redo stack.
     *
     * @returns whether anything was reverted: false if the disk is already as last saved.
     */
    public revert(): boolean {
        if (this.currentRevision === this.savedRevision) {
            return false;
        }

        const savedIsUndone = this.undoStack.some(entry => entry.state.revision === this.savedRevision);
        const savedIsRedone = this.redoStack.some(entry => entry.state.revision === this.savedRevision);
        if (savedIsUndone) {
            // Each undo entry holds the disk from before its change, and the redo entry that it becomes holds
            // the disk from after it, which is the one before the next.
            let after = this.captureState();
            while (after.revision !== this.savedRevision) {
                const entry = this.undoStack.pop() as DiskHistoryEntry;
                this.redoStack.push({label: entry.label, state: after});
                after = entry.state;
            }
            this.restoreState(after);
        } else if (savedIsRedone) {
            let before = this.captureState();
            while (before.revision !== this.savedRevision) {
                const entry = this.redoStack.pop() as DiskHistoryEntry;
                this.undoStack.push({label: entry.label, state: before});
                before = entry.state;
            }
            this.restoreState(before);
        } else {
            this.pushUndoState("revert", this.captureState());
            this.restoreState(this.savedState);
        }
        this.notifyChange();

        return true;
    }

    /**
     * The undo and redo history, for showing it. Entries are in the order they happened, and the redo stack
     * follows the undo stack.
     */
    public getHistory(): DiskHistory {
        const entries = [...this.undoStack, ...[...this.redoStack].reverse()].map(entry => entry.label);

        // Positions run from 0 (before every entry) to entries.length (after all). The disk at position i,
        // for i below the undo count, is the state stored in undoStack[i]. The current disk is at the undo
        // count. Redo entry j (counting from the next one to redo) stores the disk after it was applied,
        // which is position undoCount + j + 1.
        let savedPosition: number | undefined = undefined;
        const undoCount = this.undoStack.length;
        if (this.currentRevision === this.savedRevision) {
            savedPosition = undoCount;
        } else {
            for (let i = 0; i < undoCount; i++) {
                if (this.undoStack[i].state.revision === this.savedRevision) {
                    savedPosition = i;
                    break;
                }
            }
            if (savedPosition === undefined) {
                for (let j = 0; j < this.redoStack.length; j++) {
                    const entry = this.redoStack[this.redoStack.length - 1 - j];
                    if (entry.state.revision === this.savedRevision) {
                        savedPosition = undoCount + j + 1;
                        break;
                    }
                }
            }
        }

        return { entries, position: undoCount, savedPosition };
    }

    /**
     * Undo or redo until exactly the given number of history entries are applied, and send one
     * notification.
     *
     * @param position the number of entries to have applied, from 0 to the history's length.
     * @throws DiskError if position is out of range.
     */
    public goToHistoryPosition(position: number): void {
        const length = this.undoStack.length + this.redoStack.length;
        if (!Number.isInteger(position) || position < 0 || position > length) {
            throw new DiskError("History position " + position + " is out of range (0 to " + length + ").");
        }

        this.holdNotifications();
        try {
            while (this.undoStack.length > position) {
                this.undo();
            }
            while (this.undoStack.length < position) {
                this.redo();
            }
        } finally {
            this.releaseNotifications();
        }
    }

    /**
     * The BASIC that the disk's programs are for, from its DOS (going by the rules the user named with --dos, if
     * any). The Model III's, unless the DOS is TRSDOS 6 or LS-DOS 6.
     */
    public getBasicDialect(): BasicDialect {
        return this.fileSystem instanceof Trsdos ? trsdosBasicDialect(this.fileSystem, this.ruleSet) :
            BasicDialect.MODEL_III;
    }

    /**
     * How every granule of a TRSDOS-family disk is used. It's computed on the first call and then kept.
     *
     * @returns the map, a string saying why one can't be made, or undefined if the disk has no
     * file system or its file system isn't TRSDOS-family.
     */
    public getGranuleMap(): TrsdosGranuleMap | string | undefined {
        if (this.granuleMap === null) {
            this.granuleMap = this.fileSystem instanceof Trsdos ? TrsdosGranuleMap.make(this.fileSystem) : undefined;
        }

        return this.granuleMap;
    }

    /**
     * Whether the TRSDOS-family file system on the disk is safe to write, and why not, going by the rules of
     * the DOS the user named (--dos) if any. It's computed on the first call and then kept.
     *
     * @returns the gate, or undefined if the disk has no file system or its file system isn't TRSDOS-family.
     */
    public getWriteGate(): TrsdosWriteGate | undefined {
        if (this.writeGate === null) {
            this.writeGate = this.fileSystem instanceof Trsdos ?
                evaluateTrsdosWriteGate(this.fileSystem, this.ruleSet, this.keepsProgramInFiles) : undefined;
            if (this.writeGate !== undefined && this.keepsProgramInFiles === undefined) {
                this.keepsProgramInFiles = !this.writeGate.blockers.some(blocker =>
                    blocker.kind === TrsdosWriteBlockerKind.PROGRAM_OUTSIDE_FILES);
            }
        }

        return this.writeGate;
    }

    /**
     * Whether the CP/M file system on the floppy is safe to write, and why not. It's computed on the first call and
     * then kept. It ranks the layouts that the disk could be read with, so it isn't cheap.
     *
     * @returns the gate, or undefined if the disk has no file system, or its file system isn't CP/M, or the disk
     * isn't a floppy.
     */
    public getCpmWriteGate(): CpmWriteGate | undefined {
        if (this.cpmWriteGate === null) {
            const fileSystem = this.fileSystem;
            const image = this.currentImage;
            // The gate wants whole records, and the session's file system clips text files.
            this.cpmWriteGate = fileSystem instanceof Cpm && image instanceof FloppyDisk ?
                evaluateCpmWriteGate(decodeCpmWithLayout(image, fileSystem, true), {layoutSettled: this.layoutSettled}) :
                undefined;
        }

        return this.cpmWriteGate;
    }

    /**
     * Whether the MNFS file system on the floppy is safe to write, and why not. It's computed on the first call and
     * then kept.
     *
     * @returns the gate, or undefined if the disk has no file system, or its file system isn't MNFS, or the disk
     * isn't a floppy.
     */
    public getMnfsWriteGate(): DiskWriteGate | undefined {
        if (this.mnfsWriteGate === null) {
            const fileSystem = this.currentFileSystem;
            const image = this.currentImage;
            this.mnfsWriteGate = fileSystem instanceof Mnfs && image instanceof FloppyDisk ?
                evaluateMnfsWriteGate(fileSystem, image) : undefined;
        }

        return this.mnfsWriteGate;
    }

    /**
     * Whether the Percom MicroDOS file system on the floppy is safe to write, and why not.
     *
     * @returns the gate, or undefined if the disk has no file system, or its file system isn't MicroDOS, or the disk
     * isn't a floppy.
     */
    public getMicroDosWriteGate(): DiskWriteGate | undefined {
        const fileSystem = this.currentFileSystem;
        const image = this.currentImage;
        return fileSystem instanceof MicroDos && image instanceof FloppyDisk ?
            evaluateMicroDosWriteGate(fileSystem, image) : undefined;
    }

    /**
     * The family-independent write gate of the disk's file system, which the checks before a write use.
     * TRSDOS-family, CP/M, MNFS, and Percom MicroDOS file systems have one.
     *
     * @returns the gate, or undefined if we can't write the disk's file system family.
     */
    private getDiskWriteGate(): DiskWriteGate | undefined {
        const trsdosGate = this.getWriteGate();
        if (trsdosGate !== undefined) {
            return trsdosWriteGateToDiskWriteGate(trsdosGate);
        }
        const cpmGate = this.getCpmWriteGate();
        if (cpmGate !== undefined) {
            return cpmWriteGateToDiskWriteGate(cpmGate);
        }
        return this.getMnfsWriteGate() ?? this.getMicroDosWriteGate();
    }

    /**
     * Why the disk's file system can't be written, in one or more sentences, or undefined if it can.
     */
    public getReadOnlyReason(): string | undefined {
        if (!this.hasDisk()) {
            return this.name + " doesn't exist yet.";
        }
        if (this.isHardDisk() && this.selectedPartitionIndex === undefined) {
            // Each partition has its own answer; "partition" lists them.
            return this.partitions.length === 0 ? "No file system was found on the disk." : undefined;
        }
        if (this.fileSystem === undefined) {
            return "No file system was found on the disk.";
        }
        const gate = this.getDiskWriteGate();
        if (gate === undefined) {
            return "Writing " + this.fileSystem.nameAndVersion + " disks isn't supported.";
        }
        switch (gate.access) {
            case TrsdosWriteAccess.WRITABLE:
                return undefined;
            case TrsdosWriteAccess.REPAIR_ONLY:
            case TrsdosWriteAccess.READ_ONLY:
                return gate.blockers.map(blocker => blocker.message).join(" ");
            default:
                assertNever(gate.access);
        }
    }

    /**
     * Check that a command may write to the disk, before it changes anything. With --force, blockers that
     * can be overridden don't stop it, and a warning saying so is printed (the first time only).
     *
     * @param purpose why the command wants to write.
     * @throws DiskError if the session has no disk, the disk has no file system, or the write isn't allowed.
     */
    public requireWritable(purpose: DiskWritePurpose): void {
        this.requireDisk();
        if (this.fileSystem === undefined) {
            throw new DiskError(this.noFileSystemMessage());
        }

        if (this.fileSystem instanceof Cpm && purpose === DiskWritePurpose.REPAIR) {
            // The CP/M gate calls damage repair-only, but there's no CP/M repair.
            throw new DiskError("Repairing CP/M disks isn't supported.", DiskErrorKind.READ_ONLY);
        }

        if (this.fileSystem instanceof Mnfs && purpose === DiskWritePurpose.REPAIR) {
            throw new DiskError("Repairing MNFS disks isn't supported.", DiskErrorKind.READ_ONLY);
        }

        if (this.fileSystem instanceof MicroDos && purpose === DiskWritePurpose.REPAIR) {
            throw new DiskError("Repairing MicroDOS disks isn't supported.", DiskErrorKind.READ_ONLY);
        }

        const decision = decideWrite(this.getDiskWriteGate(), this.fileSystem.nameAndVersion, purpose, this.force);
        if (!decision.allowed) {
            throw new DiskError(decision.error, decision.errorKind);
        }
        if (decision.warning !== undefined && !this.forceWarningShown) {
            this.warn(decision.warning);
            this.forceWarningShown = true;
        }
    }

    /**
     * Change the disk's TRSDOS-family file system. The change is made through a {@link TrsdosWriter} on a
     * {@link SectorOverlay}, so it is all or nothing: the writer verifies the result, and only then are the
     * changed sectors written to the in-memory floppy, which counts as a change to be saved. Afterwards the
     * file system is decoded again, so {@link fileSystem} and the caches reflect the new disk.
     *
     * @param purpose why the command wants to write, which decides whether the disk's state allows it.
     * @param change makes the changes with the writer. If it makes none then nothing is written.
     * @throws DiskError if the disk can't be written, or the writer refuses or can't verify the change, in
     * which case the disk is unchanged.
     */
    public changeTrsdos(purpose: DiskWritePurpose, change: (writer: TrsdosWriter) => void): void {
        // The commit writes many sectors; announce them once, with the new file system in place.
        this.holdNotifications();
        try {
            this.changeTrsdosHeld(purpose, change);
        } finally {
            this.releaseNotifications();
        }
    }

    /**
     * The body of {@link changeTrsdos}, run with notifications held.
     */
    private changeTrsdosHeld(purpose: DiskWritePurpose, change: (writer: TrsdosWriter) => void): void {
        this.requireWritable(purpose);
        this.clearWriteProtection();

        const sessionTrsdos = this.currentFileSystem;
        if (!(sessionTrsdos instanceof Trsdos)) {
            // requireWritable() has already refused anything that isn't TRSDOS-family.
            throw new DiskError("Writing " + (sessionTrsdos?.nameAndVersion ?? "this") + " disks isn't supported.",
                DiskErrorKind.READ_ONLY);
        }

        const overlay = new SectorOverlay(this.writableVolume());
        let flushed: Trsdos | undefined = undefined;
        try {
            // The session's file system was decoded from these bytes, so use its layout rather than
            // search again. If the change makes another layout read better, the flush refuses it.
            const trsdos = decodeTrsdosWithLayout(overlay, sessionTrsdos);
            if (trsdos === undefined) {
                throw new DiskError("Can't change this disk: it doesn't decode the same way when it is prepared for writing.",
                    DiskErrorKind.READ_ONLY);
            }

            // requireWritable() has already refused a disk with no rule set.
            const ruleSet = this.getWriteGate()?.ruleSet;
            if (ruleSet === undefined) {
                throw new DiskError("Can't change this disk: no DOS rules apply to it.", DiskErrorKind.READ_ONLY);
            }
            const writer = new TrsdosWriter(trsdos, ruleSet);
            change(writer);
            if (writer.hasChanges()) {
                flushed = writer.flush();
                overlay.commit();
            }
        } catch (e) {
            overlay.discard();
            if (e instanceof TrsdosWriteError) {
                throw new DiskError(e.message, writeErrorKindToDiskErrorKind(e.kind));
            }
            throw e;
        }

        if (flushed !== undefined) {
            this.currentFileSystem = this.decodeFileSystemAfterChange(sessionTrsdos, flushed);
            this.layoutSettled = false;
            this.granuleMap = null;
            this.writeGate = null;
            this.cpmWriteGate = null;
            this.mnfsWriteGate = null;
            if (!(this.currentFileSystem instanceof Trsdos)) {
                // The writer verified the change, so this shouldn't happen. But the floppy in memory
                // has already changed, so make sure that nothing saves it.
                this.abort();
                throw new DiskError("After the change, the disk's file system isn't recognized, so nothing " +
                    "will be saved.");
            }
        }
    }

    /**
     * Write raw sectors of the floppy, for a command that places bytes where no file system looks, such as "place".
     * The writes go through a {@link SectorOverlay}, so they are all or nothing, and only when the change has
     * finished are they written to the in-memory floppy, which counts as a change to be saved and undone. If
     * anything was written, the file system is decoded again, so {@link fileSystem} and the caches reflect the new
     * disk. Nothing here checks what the sectors hold; that's up to the caller.
     *
     * A write-protected image is refused unless the user said to write anyway (--force), as for writes to files.
     *
     * @param change writes sectors to the overlay. It can throw a DiskError. If it writes none then nothing
     * changes. A sector that can't be written (it isn't on the image, or has no data field) makes the overlay
     * throw, which is turned into a DiskError.
     * @throws DiskError if the session has no disk, the disk is a hard disk, the image is write-protected (or
     * its format can't be written), or the change fails, in which case the disk is unchanged.
     */
    public changeSectors(change: (overlay: SectorOverlay) => void): void {
        const floppy = this.floppy;
        const protectionMessage = writeProtectionMessage(floppy);
        if (protectionMessage !== undefined) {
            if (!this.force) {
                throw new DiskError("Can't write to this disk: " + protectionMessage + " Use --force to write anyway.",
                    DiskErrorKind.WRITE_PROTECTED);
            }
            if (!this.forceWarningShown) {
                this.warn("Writing anyway (--force): " + protectionMessage);
                this.forceWarningShown = true;
            }
            this.clearWriteProtection();
            if (floppy.isWriteProtected()) {
                // The format can't be written at all, so --force doesn't help.
                throw new DiskError("Can't write to this disk: " + protectionMessage, DiskErrorKind.READ_ONLY);
            }
        }

        // The commit writes many sectors; announce them once, with the new file system in place.
        this.holdNotifications();
        try {
            const overlay = new SectorOverlay(floppy);
            let wrote = false;
            try {
                change(overlay);
                if (overlay.hasChanges()) {
                    overlay.commit();
                    wrote = true;
                }
            } catch (e) {
                overlay.discard();
                if (e instanceof DiskError) {
                    throw e;
                }
                throw new DiskError(e instanceof Error ? e.message : String(e));
            }
            if (wrote) {
                this.refreshFileSystem();
            }
        } finally {
            this.releaseNotifications();
        }
    }

    /**
     * Change the disk's CP/M file system. The change is made through a {@link CpmWriter} on a
     * {@link SectorOverlay}, so it is all or nothing: the writer verifies the result, and only then are the
     * changed sectors written to the in-memory floppy, which counts as a change to be saved. Afterwards the
     * file system is decoded again, with the layout it had, so {@link fileSystem} and the caches reflect the new
     * disk. A CP/M disk with no files left stays a CP/M disk in the session (see {@link getSaveBlocker}).
     *
     * @param purpose why the command wants to write, which decides whether the disk's state allows it.
     * @param change makes the changes with the writer. If it makes none then nothing is written.
     * @throws DiskError if the disk can't be written, or the writer refuses or can't verify the change, in
     * which case the disk is unchanged.
     */
    public changeCpm(purpose: DiskWritePurpose, change: (writer: CpmWriter) => void): void {
        // The commit writes many sectors; announce them once, with the new file system in place.
        this.holdNotifications();
        try {
            this.changeCpmHeld(purpose, change);
        } finally {
            this.releaseNotifications();
        }
    }

    /**
     * The body of {@link changeCpm}, run with notifications held.
     */
    private changeCpmHeld(purpose: DiskWritePurpose, change: (writer: CpmWriter) => void): void {
        this.requireWritable(purpose);
        this.clearWriteProtection();

        const sessionCpm = this.currentFileSystem;
        const floppy = this.image;
        if (!(sessionCpm instanceof Cpm) || !(floppy instanceof FloppyDisk)) {
            // requireWritable() has already refused anything that isn't a CP/M floppy.
            throw new DiskError("Writing " + (sessionCpm?.nameAndVersion ?? "this") + " disks isn't supported.",
                DiskErrorKind.READ_ONLY);
        }

        const overlay = new SectorOverlay(floppy);
        let flushed = false;
        try {
            // The session's file system was decoded from these bytes, so use its layout rather than
            // search again. If the change makes another layout read better, the flush refuses it.
            const cpm = decodeCpmWithLayout(overlay, sessionCpm, true);
            const writer = new CpmWriter(overlay, cpm);
            change(writer);
            if (writer.hasChanges()) {
                writer.flush();
                overlay.commit();
                flushed = true;
            }
        } catch (e) {
            overlay.discard();
            if (e instanceof CpmWriteError) {
                throw new DiskError(e.message, cpmWriteErrorKindToDiskErrorKind(e.kind));
            }
            throw e;
        }

        if (flushed) {
            this.currentFileSystem = decodeCpmWithLayout(floppy, sessionCpm, false);
            this.layoutSettled = true;
            this.granuleMap = null;
            this.writeGate = null;
            this.cpmWriteGate = null;
            this.mnfsWriteGate = null;
        }
    }

    /**
     * Change the disk's MNFS file system. The change is made through an {@link MnfsWriter} on a
     * {@link SectorOverlay}, so it is all or nothing: the writer verifies the result (see {@link MnfsWriter.flush}),
     * and only then are the changed sectors written to the in-memory floppy, which counts as a change to be
     * saved. Afterwards the file system is decoded again, so {@link fileSystem} and the caches reflect the new disk.
     * Only floppies are supported.
     *
     * @param purpose why the command wants to write, which decides whether the disk's state allows it.
     * @param change makes the changes with the writer. If it makes none then nothing is written.
     * @throws DiskError if the disk can't be written, or the writer refuses or can't verify the change, in
     * which case the disk is unchanged.
     */
    public changeMnfs(purpose: DiskWritePurpose, change: (writer: MnfsWriter) => void): void {
        // The commit writes many sectors; announce them once, with the new file system in place.
        this.holdNotifications();
        try {
            this.changeMnfsHeld(purpose, change);
        } finally {
            this.releaseNotifications();
        }
    }

    /**
     * The body of {@link changeMnfs}, run with notifications held.
     */
    private changeMnfsHeld(purpose: DiskWritePurpose, change: (writer: MnfsWriter) => void): void {
        this.requireWritable(purpose);
        this.clearWriteProtection();

        const sessionMnfs = this.currentFileSystem;
        const floppy = this.currentImage;
        if (!(sessionMnfs instanceof Mnfs) || !(floppy instanceof FloppyDisk)) {
            // requireWritable() has already refused anything that isn't an MNFS floppy.
            throw new DiskError("Writing " + (sessionMnfs?.nameAndVersion ?? "this") + " disks isn't supported.",
                DiskErrorKind.READ_ONLY);
        }

        const overlay = new SectorOverlay(floppy);
        let flushed = false;
        try {
            const writer = MnfsWriter.open(overlay, this.nowOption ?? new Date());
            change(writer);
            if (writer.hasChanges()) {
                writer.flush();
                overlay.commit();
                flushed = true;
                for (const path of writer.alreadyDamagedFiles) {
                    this.warn(path.substring(1) + " was already damaged before this change, and still is.");
                }
            }
        } catch (e) {
            overlay.discard();
            if (e instanceof MnfsWriteError) {
                // The writer says "unless you insist", which here means --force, the run-wide option. It shows paths
                // from the root, as "/DOCS", where the commands show them without the "/".
                const message = e.message
                    .replace(" unless you insist.", " without --force (which goes before the first command).")
                    .replace(/"\/([^"]+)"/g, "\"$1\"");
                throw new DiskError(message, mnfsWriteErrorKindToDiskErrorKind(e.kind));
            }
            throw e;
        }

        if (flushed) {
            this.currentFileSystem = decodeFloppyFileSystem(floppy);
            this.layoutSettled = false;
            this.granuleMap = null;
            this.writeGate = null;
            this.cpmWriteGate = null;
            this.mnfsWriteGate = null;
            if (!(this.currentFileSystem instanceof Mnfs)) {
                // The writer verified the change, so this shouldn't happen. But the floppy in memory
                // has already changed, so make sure that nothing saves it.
                this.abort();
                throw new DiskError("After the change, the disk's file system isn't recognized, so nothing " +
                    "will be saved.");
            }
        }
    }

    /**
     * Change the disk's Percom MicroDOS file system. The change is made through a {@link MicroDosWriter} on a
     * {@link SectorOverlay}, so it is all or nothing: the writer verifies the result (see {@link MicroDosWriter.flush}),
     * and only then are the changed sectors written to the in-memory floppy, which counts as a change to be saved.
     * Afterwards the file system is decoded again, so {@link fileSystem} reflects the new disk.
     *
     * @param purpose why the command wants to write, which decides whether the disk's state allows it.
     * @param change makes the changes with the writer. If it makes none then nothing is written.
     * @throws DiskError if the disk can't be written, or the writer refuses or can't verify the change, in
     * which case the disk is unchanged.
     */
    public changeMicroDos(purpose: DiskWritePurpose, change: (writer: MicroDosWriter) => void): void {
        this.holdNotifications();
        try {
            this.changeMicroDosHeld(purpose, change);
        } finally {
            this.releaseNotifications();
        }
    }

    /**
     * The body of {@link changeMicroDos}, run with notifications held.
     */
    private changeMicroDosHeld(purpose: DiskWritePurpose, change: (writer: MicroDosWriter) => void): void {
        this.requireWritable(purpose);
        this.clearWriteProtection();

        const sessionMicroDos = this.currentFileSystem;
        const floppy = this.currentImage;
        if (!(sessionMicroDos instanceof MicroDos) || !(floppy instanceof FloppyDisk)) {
            // requireWritable() has already refused anything that isn't a MicroDOS floppy.
            throw new DiskError("Writing " + (sessionMicroDos?.nameAndVersion ?? "this") + " disks isn't supported.",
                DiskErrorKind.READ_ONLY);
        }

        const overlay = new SectorOverlay(floppy);
        let flushed = false;
        try {
            const writer = MicroDosWriter.open(overlay);
            change(writer);
            if (writer.hasChanges()) {
                writer.flush();
                overlay.commit();
                flushed = true;
            }
        } catch (e) {
            overlay.discard();
            if (e instanceof MicroDosWriteError) {
                throw new DiskError(e.message, microDosWriteErrorKindToDiskErrorKind(e.kind));
            }
            throw e;
        }

        if (flushed) {
            this.currentFileSystem = decodeFloppyFileSystem(floppy);
            this.layoutSettled = false;
            this.granuleMap = null;
            this.writeGate = null;
            this.cpmWriteGate = null;
            this.mnfsWriteGate = null;
            if (!(this.currentFileSystem instanceof MicroDos)) {
                // The writer verified the change, so this shouldn't happen. But the floppy in memory
                // has already changed, so make sure that nothing saves it.
                this.abort();
                throw new DiskError("After the change, the disk's file system isn't recognized, so nothing " +
                    "will be saved.");
            }
        }
    }

    /**
     * The volume that the file system is on, which changes are written to: the floppy, or the selected
     * partition of the hard disk.
     *
     * @throws DiskError if the session has no disk, or the disk is a hard disk with no partition selected.
     */
    private writableVolume(): WritableDiskVolume {
        const image = this.image;
        if (image instanceof FloppyDisk) {
            return image;
        }
        const index = this.selectedPartitionIndex;
        if (index === undefined) {
            throw this.makeNoPartitionError();
        }
        return this.partitions[index].partition;
    }

    /**
     * Decode the file system again after a change was committed to the disk. A floppy has the layout that
     * the writer's flush found when it searched afresh, and a partition's is the one it had, since a
     * partition's layout is given by its GAT and not guessed. The partition's entry in the list gets the new
     * file system, and its disk name, which a change can make different.
     *
     * @param before the file system as it was decoded before the change.
     * @param flushed the file system that the writer's flush decoded on the overlay, before it was committed.
     * @return the new file system, or undefined if it doesn't decode.
     */
    private decodeFileSystemAfterChange(before: Trsdos, flushed: Trsdos): KnownFloppyFileSystem | undefined {
        const image = this.image;
        if (image instanceof FloppyDisk) {
            return decodeTrsdosWithLayout(image, flushed);
        }

        const index = this.selectedPartitionIndex;
        if (index === undefined) {
            return undefined;
        }
        const old = this.partitions[index];
        const trsdos = decodeTrsdosHardDiskPartitionLike(old.partition, before);
        if (trsdos !== undefined) {
            const gatInfo = trsdos.getGatInfo();
            this.partitions[index] = {
                ...old,
                trsdos,
                diskName: typeof gatInfo === "string" ? old.diskName : gatInfo.name,
            };
        }
        return trsdos;
    }

    /**
     * Let the disk be written. The gate lets a write-protected image through only with --force, and
     * then it's the user's call, so clear the write-protect state in memory. The image's own flag stays
     * in its header, so the saved image is still marked write-protected. Formats that can't be written at
     * all stay write-protected, and the write fails with that message.
     */
    private clearWriteProtection(): void {
        const image = this.image;
        if (image instanceof FloppyDisk) {
            image.setMountedWriteProtected(false);
        }
        image.clearImageWriteProtected();
    }

    /**
     * The space available for new files, as numbers, in the units of the disk's file system: granules for a
     * TRSDOS-family disk, blocks for a CP/M one, and clusters for an MNFS one (see {@link FreeSpace}).
     *
     * @throws DiskError if the disk has no file system, if its file system is none of TRSDOS-family, CP/M, or MNFS, or
     * if the granule map can't be made.
     */
    public getFreeSpace(): FreeSpace {
        const fileSystem = this.fileSystem;
        if (fileSystem === undefined) {
            throw new DiskError(this.noFileSystemMessage());
        }
        if (fileSystem instanceof Cpm) {
            return computeCpmFreeSpace(fileSystem);
        }
        if (fileSystem instanceof Mnfs) {
            return computeMnfsFreeSpace(fileSystem);
        }
        const granuleMap = this.getGranuleMap();
        if (granuleMap === undefined) {
            throw new DiskError("Free space isn't known for " + fileSystem.nameAndVersion + " disks yet");
        }
        if (typeof granuleMap === "string") {
            throw new DiskError("Can't find the free space: " + granuleMap);
        }

        return computeFreeSpace(granuleMap);
    }

    /**
     * The space available for new files, such as "112 KB free (90 granules of 1,280 bytes each)" for a TRSDOS
     * disk, followed by what else the GAT calls free (see {@link unusableFreeText}), or "170 KB free (85 blocks of
     * 2,048 bytes each)" for a CP/M disk, followed by any free blocks that can't be used.
     *
     * @throws DiskError if the disk has no file system, if its file system is none of TRSDOS-family, CP/M, or MNFS, or
     * if the granule map can't be made.
     */
    public getFreeSpaceText(): string {
        const freeSpace = this.getFreeSpace();
        const kilobytes = Math.floor(freeSpace.freeBytes/1024).toLocaleString() + " KB free (";
        switch (freeSpace.unit) {
            case AllocationUnit.GRANULE: {
                const {freeGranules, granuleBytes} = freeSpace;
                return kilobytes + pluralizeWithCount(freeGranules, "granule") + " of " +
                    granuleBytes.toLocaleString() + " bytes" + (freeGranules === 1 ? "" : " each") + ")" +
                    unusableFreeText(freeSpace);
            }

            case AllocationUnit.BLOCK: {
                const {freeBlocks, blockBytes, missingBlocks} = freeSpace;
                const unusable = missingBlocks === 0 ? "" : "; " + pluralizeWithCount(missingBlocks, "more block") +
                    " look" + (missingBlocks === 1 ? "s" : "") + " free but " + (missingBlocks === 1 ? "has" : "have") +
                    " a sector that is missing or bad";
                return kilobytes + pluralizeWithCount(freeBlocks, "block") + " of " + blockBytes.toLocaleString() +
                    " bytes" + (freeBlocks === 1 ? "" : " each") + ")" + unusable;
            }

            case AllocationUnit.CLUSTER: {
                const {freeClusters, clusterBytes} = freeSpace;
                return kilobytes + pluralizeWithCount(freeClusters, "cluster") + " of " +
                    clusterBytes.toLocaleString() + " bytes" + (freeClusters === 1 ? "" : " each") + ")";
            }

            default:
                assertNever(freeSpace);
        }
    }

    /**
     * The end of the one-line summary of a hard disk: how many partitions it has, or the selected one's DOS,
     * files and free space.
     */
    private describePartitionSummary(): string {
        const index = this.selectedPartitionIndex;
        if (this.partitions.length === 0) {
            return ", no LDOS, LS-DOS, DOSPLUS, NEWDOS/80, or MultiDOS partitions found";
        }
        if (index === undefined) {
            return ", " + pluralizeWithCount(this.partitions.length, "partition") +
                " (use \"partition\" to choose one)";
        }

        const fileSystem = this.fileSystem;
        let description = ", partition " + (index + 1) + " (" + this.selectedPartitionName + ")";
        if (fileSystem !== undefined) {
            description += ": " + fileSystem.nameAndVersion + ", " +
                pluralizeWithCount(fileSystem.getDirEntries(false).length, "file");
            const granuleMap = this.getGranuleMap();
            if (granuleMap !== undefined && typeof granuleMap !== "string") {
                description += ", " + freeKilobytesText(granuleMap);
            }
        }
        return description;
    }

    /**
     * A one-line summary of the disk, such as "disk.dmk: Floppy disk (DMK), TRSDOS 2.3, 12 files, 23 KB free",
     * then ", boots" and the boot loader if the disk has one, or a note that the image doesn't exist yet.
     */
    public describe(): string {
        if (!this.hasDisk()) {
            return this.name + " doesn't exist yet; use \"create\" to make it.";
        }

        let description = this.name + ": " + this.image.getDescription();
        if (this.isHardDisk()) {
            return description + this.describePartitionSummary();
        }
        if (this.fileSystem === undefined) {
            description += ", no file system found";
        } else {
            // Users don't care about system files.
            const fileSystem = this.fileSystem;
            // A CP/M disk with a verified layout gets its preset's name, which is how users learn it.
            const name = fileSystem instanceof Cpm ? describeCpmWithPreset(fileSystem) : fileSystem.nameAndVersion;
            description += ", " + name + ", " +
                pluralizeWithCount(fileSystem.getDirEntries(false).length, "file");

            // The free space is only known for some file systems, and not if the GAT is unreadable.
            const granuleMap = this.getGranuleMap();
            if (granuleMap !== undefined && typeof granuleMap !== "string") {
                description += ", " + freeKilobytesText(granuleMap);
            }

            // As "info" says it, which also gives a reason for the rules that some loaders decide.
            if (fileSystem instanceof Trsdos && fileSystem.bootLoader !== undefined) {
                description += ", boots " + bootLoaderNameToString(fileSystem.bootLoader);
            }
        }

        return description;
    }
}
