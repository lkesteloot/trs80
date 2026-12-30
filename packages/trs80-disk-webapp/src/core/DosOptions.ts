import {PARTITION_MAX_CYLINDERS, TrsdosFormatDos, trsdosFormatDosToString} from "trs80-base";
import {
    DEFAULT_HARD_DISK_CYLINDERS, DEFAULT_HARD_DISK_HEADS, describeHardDiskSize, MNFS_CLUSTER_SIZES, SYSTEM_DISK_TEMPLATES,
} from "trs80-disk";
import {assertNever} from "z80-base";

// What each DOS offers when a disk is made or formatted, shared by the New Disk panel and the Format sheet.

/**
 * The kinds of new disk that the pages offer.
 */
export enum NewDiskKind {
    /** An empty floppy. */
    DATA,
    /** A copy of the DOS's floppy. */
    SYSTEM,
    /** A hard disk with the DOS on it. */
    HARD_DISK,
}

/**
 * The extension of a new disk's file, which is also its image format.
 */
export function newDiskExtension(kind: NewDiskKind): string {
    switch (kind) {
        case NewDiskKind.DATA:
        case NewDiskKind.SYSTEM:
            return ".dmk";
        case NewDiskKind.HARD_DISK:
            return ".hdv";
        default:
            assertNever(kind);
    }
}

/**
 * The file name to suggest for a new disk, such as "ldos-5.3-system.dmk".
 */
export function suggestNewDiskName(kind: NewDiskKind, dos: TrsdosFormatDos): string {
    const dosName = trsdosFormatDosToString(dos).toLowerCase().replace(/[^a-z0-9.]+/g, "-");
    switch (kind) {
        case NewDiskKind.DATA:
            return "new" + newDiskExtension(kind);
        case NewDiskKind.SYSTEM:
            return dosName + "-system" + newDiskExtension(kind);
        case NewDiskKind.HARD_DISK:
            return dosName + "-hard" + newDiskExtension(kind);
        default:
            assertNever(kind);
    }
}

/**
 * The file name to use for a new disk: what the user typed, with the extension added if they left it off, or "" if they
 * typed nothing.
 */
export function completeNewDiskName(typed: string, kind: NewDiskKind): string {
    const name = typed.trim();
    return name === "" || name.includes(".") ? name : name + newDiskExtension(kind);
}

/** The shape of the hard disks that the pages make, which is the engine's default. */
export const NEW_HARD_DISK_SHAPE = {cylinders: DEFAULT_HARD_DISK_CYLINDERS, heads: DEFAULT_HARD_DISK_HEADS};

/** What the pages say about that shape. */
export const NEW_HARD_DISK_NOTE = "A new hard disk is " +
    describeHardDiskSize(NEW_HARD_DISK_SHAPE.heads, NEW_HARD_DISK_SHAPE.cylinders) + ", in " +
    Math.ceil(NEW_HARD_DISK_SHAPE.cylinders/PARTITION_MAX_CYLINDERS) + " partitions, and the first one boots.";

/**
 * What a DOS offers when making a disk, which is what the engine's "create" accepts (see TrsdosFormat.ts in
 * trs80-base for the cylinder ranges).
 */
export interface DosOptions {
    /** The cylinder counts to offer for a data disk, in increasing order. */
    cylinders: number[];
    /** The engine's default cylinder count for this DOS, which needs no --cylinders flag. */
    defaultCylinders: number;
    /** The cylinder count to select at first: 40 where it's offered, which is what most drives had. */
    initialCylinders: number;
    /** The side counts to offer for a data disk, in increasing order. The first is the default. */
    sides: number[];
    /** The models to offer, in increasing order, where the model decides the density, or empty. */
    models: (1 | 3)[];
    /** The engine's default model, which needs no --model flag, and the one to select at first. */
    defaultModel: 1 | 3;
    /** A phrase for the card, such as "Model I · single density". */
    summary: string;
}

/**
 * What a DOS offers.
 */
export function getDosOptions(dos: TrsdosFormatDos): DosOptions {
    switch (dos) {
        case TrsdosFormatDos.TRSDOS_2_3:
            return makeDosOptions([35, 40], 35, [1], [], 1, "Model I · single density");
        case TrsdosFormatDos.TRSDOS_1_3:
            return makeDosOptions([35, 40], 40, [1], [], 3, "Model III · double density");
        case TrsdosFormatDos.LDOS_5_3:
            return makeDosOptions([35, 40, 80], 40, [1, 2], [1, 3], 3, "Model I or III · single or double density");
        case TrsdosFormatDos.TRSDOS_6_2:
        case TrsdosFormatDos.LSDOS_6_3:
            return makeDosOptions([35, 40, 80], 40, [1, 2], [], 3, "Model 4 · double density");
        default:
            assertNever(dos);
    }
}

/**
 * Fill in a DOS's options, choosing the cylinder count to select at first.
 */
function makeDosOptions(cylinders: number[], defaultCylinders: number, sides: number[], models: (1 | 3)[],
                        defaultModel: 1 | 3, summary: string): DosOptions {

    const initialCylinders = cylinders.includes(40) ? 40 : defaultCylinders;
    return {cylinders, defaultCylinders, initialCylinders, sides, models, defaultModel, summary};
}

/**
 * Whether a DOS has a bootable system disk to copy.
 */
export function hasSystemDisk(dos: TrsdosFormatDos): boolean {
    return SYSTEM_DISK_TEMPLATES.some(template => template.dos === dos);
}

/**
 * The name of MyDOS/80's file system as a choice of DOS, which isn't one of the TRSDOS family's DOSes.
 */
export const MNFS_DOS_NAME = "MyDOS/80 (MNFS)";

/**
 * A phrase for the MNFS card, like {@link DosOptions.summary}.
 */
export const MNFS_SUMMARY = "Model III · double density";

/**
 * The cluster sizes to offer for an MNFS disk, in bytes: the smaller ones, since bigger clusters leave a floppy
 * with few of them.
 */
export const MNFS_OFFERED_CLUSTER_SIZES = MNFS_CLUSTER_SIZES.slice(0, 5);

/**
 * The text of a cluster size on a button, such as "256 B" or "2 KB".
 *
 * @param bytes the cluster size in bytes.
 */
export function clusterSizeToString(bytes: number): string {
    return bytes < 1024 ? bytes + " B" : bytes/1024 + " KB";
}
