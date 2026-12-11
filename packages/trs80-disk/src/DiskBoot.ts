import {
    Density, DosFamily, type DosName, type FloppyDisk, isTrsdos6Line, type KnownFloppyFileSystem, Trsdos, TrsdosVersion,
} from "trs80-base";
import {assertNever} from "z80-base";

// Choosing the TRS-80 model that "boot" runs a disk on, for trs80-tool's "boot" command and for the pages.

/**
 * A TRS-80 model that "boot" can run, by its number.
 */
export type BootModel = 1 | 3 | 4;

/**
 * The model that "boot" runs, and why.
 */
export interface BootModelChoice {
    /** The model. */
    model: BootModel;
    /** A short reason, such as "TRSDOS 1.3 is a Model III DOS", for showing to the user. */
    reason: string;
}

/**
 * Choose the model for a DOS that runs on more than one, by the density of its disk: single density is a
 * Model I's (a Model III can't boot one, and LDOS's single-density disks are its Model I ones), and double
 * density is a Model III's.
 *
 * @param name the DOS's name and version, for the reason.
 * @param density the density of the disk's data.
 */
function chooseModelByDensity(name: string, density: Density): BootModelChoice {
    switch (density) {
        case Density.SINGLE:
            return { model: 1, reason: name + " on a single-density disk is for a Model I" };
        case Density.DOUBLE:
            return { model: 3, reason: name + " on a double-density disk is for a Model III" };
        default:
            assertNever(density);
    }
}

/**
 * The model that a DOS is for, when its name alone says: 4 for TRSDOS 6, LS-DOS 6 and DOSPLUS IV, 1
 * for TRSDOS 2.x, and undefined for the others, whose disks say it only by their layout or density.
 */
function modelOfDos(dosName: DosName): BootModel | undefined {
    if (isTrsdos6Line(dosName)) {
        return 4;
    }

    switch (dosName.family) {
        case DosFamily.DOSPLUS_IV:
            return 4;

        case DosFamily.TRSDOS: {
            const isTrsdos2 = dosName.versions.length > 0 && dosName.versions.every(version => version.major() === 2);
            return isTrsdos2 ? 1 : undefined;
        }

        case DosFamily.UNKNOWN:
        case DosFamily.LDOS:
        case DosFamily.LS_DOS:
        case DosFamily.VTOS:
        case DosFamily.DOSPLUS:
        case DosFamily.DOSPLUS_II:
        case DosFamily.NEWDOS:
        case DosFamily.NEWDOS_PLUS:
        case DosFamily.NEWDOS_80:
        case DosFamily.NEWDOS_86:
        case DosFamily.NEWDOS_90:
        case DosFamily.G_DOS:
        case DosFamily.H_DOS:
        case DosFamily.DOUBLEDOS:
        case DosFamily.MULTIDOS:
        case DosFamily.MULTIDOS_II:
        case DosFamily.ESOTERIC:
        case DosFamily.Z_DOS:
        case DosFamily.ULTRADOS:
        case DosFamily.RAPIDOS:
        case DosFamily.SUPERDOS:
        case DosFamily.DOS500:
        case DosFamily.SUPER_UTILITY_PLUS:
        case DosFamily.BFLOADER:
        case DosFamily.FREHD_BOOT:
            return undefined;

        default:
            assertNever(dosName.family);
    }
}

/**
 * Choose the TRS-80 model to boot a disk on, from the DOS that the disk has:
 *
 * - TRSDOS 6 and LS-DOS 6 (and DOSPLUS IV) are Model 4 DOSes.
 * - TRSDOS 1.3 is a Model III DOS.
 * - TRSDOS 2.x, including Tandy's 2.7 and 2.8, are Model I DOSes.
 * - Any other DOS of the TRSDOS family (LDOS 5, DOSPLUS, NEWDOS/80, and the ones we don't recognize) is a
 *   Model I's if its disk is single density, and a Model III's if double.
 * - A disk with another kind of file system, or none we recognize, gets a Model III, the most common.
 *
 * @param fileSystem the disk's file system, or undefined if none was recognized.
 * @param floppy the disk, for its density.
 */
export function chooseBootModel(fileSystem: KnownFloppyFileSystem | undefined, floppy: FloppyDisk): BootModelChoice {
    if (!(fileSystem instanceof Trsdos)) {
        const what = fileSystem === undefined ? "No DOS was recognized on the disk" :
            fileSystem.nameAndVersion + " isn't a TRSDOS-family disk";
        return { model: 3, reason: what + ", so the default is a Model III" };
    }

    const name = fileSystem.nameAndVersion;
    const dosModel = modelOfDos(fileSystem.dosName);
    if (dosModel === 4) {
        return { model: 4, reason: name + " is a Model 4 DOS" };
    }

    switch (fileSystem.version) {
        case TrsdosVersion.V1_3:
            return { model: 3, reason: name + " is a Model III DOS" };

        case TrsdosVersion.V2_7:
            return { model: 1, reason: name + " is a Model I DOS" };

        case TrsdosVersion.V2_3:
            if (dosModel === 1) {
                return { model: 1, reason: name + " is a Model I DOS" };
            }
            return chooseModelByDensity(name, floppy.getGeometry().modalDataDensity);

        default:
            assertNever(fileSystem.version);
    }
}
