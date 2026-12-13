import {TrsdosFormatDos} from "trs80-base";
import {MNFS_CLUSTER_SIZES, SYSTEM_DISK_TEMPLATES} from "trs80-disk";
import {assertNever} from "z80-base";

// What each DOS offers when a floppy is made or formatted, shared by the New Disk panel and the Format sheet.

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
