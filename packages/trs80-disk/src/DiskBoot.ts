import {
    type BootPaths, bootPathModels, BootSectorDos, BootTrackDos, Cpm, Density, findBootPaths, DosFamily, type DosName, type FloppyDisk, isTrsdos6Line, type KnownFloppyFileSystem, MicroDos, MicroDosLayout, MmsForth, Mnfs, Trsdos, TrsdosVersion,
    UcsdPascal,
} from "trs80-base";
import {assertNever} from "z80-base";

// Choosing the TRS-80 model that "boot" runs a disk on, for trs80-tool's "boot" command and for the pages.

/**
 * A TRS-80 model that "boot" can run, by its number.
 */
export type BootModel = 1 | 3 | 4;

/**
 * The model's name, such as "Model III", for showing to the user.
 */
export function bootModelToString(model: BootModel): string {
    switch (model) {
        case 1:
            return "Model I";
        case 3:
            return "Model III";
        case 4:
            return "Model 4";
        default:
            assertNever(model);
    }
}

/**
 * The model that "boot" runs, and why.
 */
export interface BootModelChoice {
    /** The model. */
    model: BootModel;
    /** A short reason, such as "TRSDOS 1.3 is a Model III DOS", for showing to the user. */
    reason: string;
    /**
     * True when only the disk's density or the default decided the model, so it may be wrong. False when the
     * DOS (or its boot sector) settles it.
     */
    guessed: boolean;
}

/**
 * Choose the model for a disk without a TRSDOS-family DOS, such as a self-booting game, by what each model's ROM
 * finds on cylinder 0 (see "Boot paths" in FLOPPY_FORMATS.md). Only a disk whose one loader is the Model I's is
 * settled: a Model III's ROM finds nothing there that it can boot. A loader for the Model III alone may still be
 * a Model 4 program, and a disk with a loader for each may run on only one of them, so those stay guesses, as does
 * a disk with neither: that one goes by its density, since a Model III's ROM boots only from a double-density
 * sector, which a single-density disk rarely has.
 *
 * @param what why the DOS doesn't decide, such as "No DOS was recognized on the disk", for the reason.
 * @param paths the disk's boot sectors.
 * @param density the density of the disk's data.
 */
function chooseModelByBootPaths(what: string, paths: BootPaths, density: Density): BootModelChoice {
    const models = bootPathModels(paths);
    const hasModelI = models.includes(1);
    const hasModelIII = models.includes(3);
    if (hasModelI && !hasModelIII) {
        return { model: 1, reason: what + ", and only its Model I boot sector is a loader", guessed: false };
    }
    if (hasModelIII && !hasModelI) {
        return { model: 3, reason: what + ", and only its Model III boot sector is a loader", guessed: true };
    }
    if (hasModelI && hasModelIII) {
        return { model: 3, reason: what + ", and it has a loader for each model, so the default is a Model III",
            guessed: true };
    }
    if (density === Density.SINGLE) {
        return { model: 1, reason: what + ", it has no loader for either model, and it's single density, " +
            "which a Model III can't boot", guessed: true };
    }
    return { model: 3, reason: what + ", so the default is a Model III", guessed: true };
}

/**
 * Choose the model for a DOS that runs on more than one, by the density of its disk: single density is a
 * Model I's (a Model III can boot only a double-density sector, which such a disk rarely has, and LDOS's
 * single-density disks are its Model I ones), and double
 * density is a Model III's.
 *
 * @param name the DOS's name and version, for the reason.
 * @param density the density of the disk's data.
 */
function chooseModelByDensity(name: string, density: Density): BootModelChoice {
    switch (density) {
        case Density.SINGLE:
            return { model: 1, reason: name + " on a single-density disk is for a Model I", guessed: true };
        case Density.DOUBLE:
            return { model: 3, reason: name + " on a double-density disk is for a Model III", guessed: true };
        default:
            assertNever(density);
    }
}

/**
 * Choose the model for a DOS that runs on more than one: by its boot track if only a Model I can boot it (a
 * single-density track 0 has a Model I boot sector and no Model III one, as on a Model I double-density disk),
 * as a Model III if its data is single density but the Model III has a loader (a self-booting disk, whose Model I
 * loader, if it has one too, is less likely to be intact), and otherwise by the density of its data.
 *
 * @param name the DOS's name and version, for the reason.
 * @param floppy the disk, for its boot sectors and its density.
 */
function chooseModelByBootTrack(name: string, floppy: FloppyDisk): BootModelChoice {
    const paths = findBootPaths(floppy);
    if (paths.modelI !== undefined && paths.modelIII === undefined) {
        return { model: 1, reason: name + " has a boot sector for the Model I and none for the Model III",
            guessed: false };
    }
    const density = floppy.getGeometry().modalDataDensity;
    const models = bootPathModels(paths);
    if (density === Density.SINGLE && models.includes(3)) {
        // Still a guess, since the loader may be a Model 4 program's.
        const reason = models.includes(1)
            ? name + " is on a single-density disk that has a loader for each model, so the default is a Model III"
            : name + " is on a single-density disk, but only its Model III boot sector is a loader";
        return { model: 3, reason: reason, guessed: true };
    }
    return chooseModelByDensity(name, density);
}

/**
 * The model that a DOS is for, when its name alone says: 4 for TRSDOS 6, LS-DOS 6, DOSPLUS IV and Esoteric
 * (a Model 4 release), 1 for TRSDOS 2.x, and undefined for the others, whose disks say it only by their layout or density.
 */
function modelOfDos(dosName: DosName): BootModel | undefined {
    if (isTrsdos6Line(dosName)) {
        return 4;
    }

    switch (dosName.family) {
        case DosFamily.DOSPLUS_IV:
        case DosFamily.ESOTERIC:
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
        case DosFamily.Z_DOS:
        case DosFamily.LAZYDOS:
        case DosFamily.ULTRADOS:
        case DosFamily.RAPIDOS:
        case DosFamily.SUPERDOS:
        case DosFamily.DOS500:
        case DosFamily.XDOS:
        case DosFamily.SUPER_UTILITY_PLUS:
            return undefined;

        default:
            assertNever(dosName.family);
    }
}

/**
 * Whether a DOS of the TRSDOS family is one of the Model II's, which "boot" can't run: DOSPLUS II. ("info" gives
 * such a disk no model, as it gives none to the Model II's own file systems, such as TRSDOS-II.)
 */
export function isModelIIDos(dosName: DosName): boolean {
    return dosName.family === DosFamily.DOSPLUS_II;
}

/**
 * The model that a boot sector is for, when it says: RAPIDOS's boot sectors (system disk or data-disk stub)
 * name their model, and undefined for the others.
 */
function modelOfBootSectorDos(dos: BootSectorDos): BootModel | undefined {
    switch (dos) {
        case BootSectorDos.RAPIDOS_3:
        case BootSectorDos.RAPIDOS_3_STUB:
            return 3;

        case BootSectorDos.RAPIDOS_4:
        case BootSectorDos.RAPIDOS_4_STUB:
            return 4;

        case BootSectorDos.TRSDOS_1:
        case BootSectorDos.TRSDOS_2:
        case BootSectorDos.VTOS_3:
        case BootSectorDos.LDOS:
        case BootSectorDos.TRSDOS_6:
        case BootSectorDos.TRSDOS_6_0_STUB:
        case BootSectorDos.TRSDOS_6_1_STUB:
        case BootSectorDos.TRSDOS_6_2_STUB:
        case BootSectorDos.FFORMAT_STUB:
        case BootSectorDos.DOSPLUS_3:
        case BootSectorDos.DOSPLUS_EMPTY:
        case BootSectorDos.DOSPLUS_IV:
        case BootSectorDos.NEWDOS_80:
        case BootSectorDos.NEWDOS_80_3:
        case BootSectorDos.MULTIDOS_1_0:
        case BootSectorDos.MULTIDOS_1_0_STUB:
        case BootSectorDos.MULTIDOS_1_5_STUB:
        case BootSectorDos.MULTIDOS_1_7_STUB:
        case BootSectorDos.MULTIDOS_II:
        case BootSectorDos.MULTIDOS_ESOTERIC:
        case BootSectorDos.ULTRADOS_4_1:
        case BootSectorDos.TRSDOS_2_7:
        case BootSectorDos.TRSDOS_2_7_STUB:
        case BootSectorDos.TRSDOS_2_7_SD:
        case BootSectorDos.ULTRADOS_4_2:
        case BootSectorDos.DOUBLEDOS:
        case BootSectorDos.DOUBLEDOS_STUB:
            return undefined;

        default:
            assertNever(dos);
    }
}

/**
 * The model that a MicroDOS layout is for: Percom MicroDOS runs on the Model I, and OS/80 III, its port, on the
 * Model III.
 */
function modelOfMicroDosLayout(layout: MicroDosLayout): BootModel {
    switch (layout) {
        case MicroDosLayout.MODEL_I:
            return 1;
        case MicroDosLayout.OS_80_III:
            return 3;
        default:
            assertNever(layout);
    }
}

/**
 * The model that a CP/M disk boots: a Model 4 for Montezuma Micro's CP/M and Digital Research's CP/M Plus, and a
 * Model I for Lifeboat's, FMG's, and TPM. Undefined for a disk that doesn't boot, such as a data disk, which any
 * machine with the right BIOS can read, and for the CP/M of other machines (LNW, Genie III, Le Guepard, and so on).
 *
 * It takes both a system on the reserved tracks and a loader that the model's ROM finds, since Montezuma's FORMAT
 * leaves a loader on data disks too. A Model 4's ROM looks where a Model III's does.
 */
function modelOfCpm(cpm: Cpm, paths: BootPaths): BootModel | undefined {
    const models = bootPathModels(paths);
    switch (cpm.format.name) {
        case "Montezuma Micro":
            return models.includes(3) && cpm.hasSystem() ? 4 : undefined;

        // The reserved tracks have only CP/M 3's loader, which reads the system from a file.
        case "Digital Research":
            return models.includes(3) && cpm.hasSystem() &&
                cpm.getDirEntries(true).some(file => file.getFilename(".").toUpperCase() === "CPM3.SYS") ?
                4 : undefined;

        // FMG's CP/M and TPM have Lifeboat's layout.
        case "Lifeboat":
            return models.includes(1) && cpm.hasSystem() ? 1 : undefined;

        default:
            return undefined;
    }
}

/**
 * Whether a CP/M disk is a Montezuma Micro data disk with the loader that its FORMAT writes. The disk doesn't boot,
 * but on a Model 4 the loader says that there's no CP/M on the disk, where a Model III shows only a blank screen.
 */
function isMontezumaDataDiskWithLoader(cpm: Cpm, paths: BootPaths): boolean {
    return cpm.format.name === "Montezuma Micro" && bootPathModels(paths).includes(3) && !cpm.hasSystem();
}

/**
 * Choose the TRS-80 model to boot a disk on, from the DOS that the disk has:
 *
 * - DOSPLUS II is a Model II DOS, which we can't emulate, so it gets the default, a Model III.
 * - TRSDOS 6 and LS-DOS 6 (and DOSPLUS IV and Esoteric) are Model 4 DOSes.
 * - A boot sector that names its model (RAPIDOS's) settles it.
 * - TRSDOS 1.3 is a Model III DOS.
 * - TRSDOS 2.x, including Tandy's 2.7 and 2.8, are Model I DOSes.
 * - Any other DOS of the TRSDOS family (LDOS 5, DOSPLUS, NEWDOS/80, and the ones we don't recognize) is a
 *   Model I's if its disk has a boot sector for the Model I and none for the Model III (a Model I
 *   double-density disk), a Model III's if its disk is single density but only its Model III boot sector is a
 *   loader (a self-booting Model III disk), and otherwise a Model I's if its disk is single density, and a
 *   Model III's if double.
 * - Percom MicroDOS is a Model I DOS (10 single-density sectors), and Percom OS/80 III, its port, a Model III
 *   DOS (18 double-density sectors); a DOS known only from its boot track runs on the model that its kind says.
 * - An MMSFORTH disk is a Model I's if it's single density and a Model III's if it's double.
 * - An MNFS disk is a Model III disk: MNFS is MyDOS/80's file system, and MyDOS/80 runs on the Model III.
 * - A CP/M disk that boots a TRS-80 gets the model it boots (see modelOfCpm()), and a Montezuma Micro data disk with
 *   a loader gets a Model 4, where the loader says that the disk has no CP/M.
 * - A disk with another kind of file system, or none we recognize, gets a Model I if only its Model I boot sector
 *   is a loader (a self-booting Model I disk) or if it has no loader and is single density, and otherwise a
 *   Model III, the most common.
 *
 * @param fileSystem the disk's file system, or undefined if none was recognized.
 * @param floppy the disk, for its density and its boot sectors.
 */
export function chooseBootModel(fileSystem: KnownFloppyFileSystem | undefined, floppy: FloppyDisk): BootModelChoice {
    if (fileSystem instanceof BootTrackDos) {
        return { model: fileSystem.model, reason: fileSystem.nameAndVersion + " is a " +
            bootModelToString(fileSystem.model) + " DOS", guessed: false };
    }
    if (fileSystem instanceof MicroDos) {
        const model = modelOfMicroDosLayout(fileSystem.layout);
        return { model, reason: fileSystem.nameAndVersion + " is a " + bootModelToString(model) + " DOS",
            guessed: false };
    }
    if (fileSystem instanceof MmsForth) {
        const model = fileSystem.layout.model;
        return { model, reason: fileSystem.nameAndVersion + " with this layout is for a " + bootModelToString(model),
            guessed: false };
    }
    if (fileSystem instanceof Mnfs) {
        return { model: 3, reason: "MNFS is MyDOS/80's file system, a Model III DOS", guessed: false };
    }
    if (fileSystem instanceof Cpm) {
        const model = modelOfCpm(fileSystem, findBootPaths(floppy));
        if (model !== undefined) {
            return { model, reason: fileSystem.nameAndVersion + "'s system is on the disk, and it boots a " +
                bootModelToString(model), guessed: false };
        }
        if (isMontezumaDataDiskWithLoader(fileSystem, findBootPaths(floppy))) {
            return { model: 4, reason: fileSystem.nameAndVersion + " has no system on this disk, but its loader is " +
                "for a Model 4", guessed: true };
        }
    }
    if (!(fileSystem instanceof Trsdos)) {
        const what = fileSystem === undefined ? "No DOS was recognized on the disk" :
            fileSystem.nameAndVersion + " isn't a TRSDOS-family disk";
        return chooseModelByBootPaths(what, findBootPaths(floppy), floppy.getGeometry().modalDataDensity);
    }

    const name = fileSystem.nameAndVersion;
    if (isModelIIDos(fileSystem.dosName)) {
        return { model: 3, reason: name + " is a Model II DOS, which can't be emulated, so the default is a Model III",
            guessed: true };
    }
    const dosModel = modelOfDos(fileSystem.dosName);
    if (dosModel === 4) {
        return { model: 4, reason: name + " is a Model 4 DOS", guessed: false };
    }

    const bootSectorDos = fileSystem.getBootSectorDos();
    const bootSectorModel = bootSectorDos === undefined ? undefined : modelOfBootSectorDos(bootSectorDos);
    if (bootSectorModel !== undefined) {
        return { model: bootSectorModel, reason: name + " has a " + bootModelToString(bootSectorModel) + " boot sector",
            guessed: false };
    }

    switch (fileSystem.version) {
        case TrsdosVersion.V1_3:
            return { model: 3, reason: name + " is a Model III DOS", guessed: false };

        case TrsdosVersion.V2_7:
            return { model: 1, reason: name + " is a Model I DOS", guessed: false };

        case TrsdosVersion.V2_3:
            if (dosModel === 1) {
                return { model: 1, reason: name + " is a Model I DOS", guessed: false };
            }
            return chooseModelByBootTrack(name, floppy);

        default:
            assertNever(fileSystem.version);
    }
}

/**
 * Choose the model to run one of a disk's programs on, going by the disk alone: the model that a floppy boots on, and
 * for a hard disk, whose boot sectors don't say, the model that its DOS is for. Most programs run on either a Model I
 * or a Model III, so it doesn't matter much that a hard disk's DOS is often for both.
 *
 * @param fileSystem the file system that holds the program.
 * @param floppy the disk, or undefined if it's a hard disk.
 */
export function chooseProgramModel(fileSystem: KnownFloppyFileSystem | undefined,
                                   floppy: FloppyDisk | undefined): BootModelChoice {

    if (floppy !== undefined) {
        return chooseBootModel(fileSystem, floppy);
    }

    const dosModel = fileSystem instanceof Trsdos ? modelOfDos(fileSystem.dosName) : undefined;
    const name = fileSystem === undefined ? "The disk" : fileSystem.nameAndVersion;
    return dosModel === undefined ?
        { model: 3, reason: name + " doesn't say which model it's for, so the default is a Model III", guessed: true } :
        { model: dosModel, reason: name + " is a " + bootModelToString(dosModel) + " DOS", guessed: false };
}

/**
 * Whether a UCSD Pascal disk boots: its boot sector is a loader for either model, and it has the p-System itself.
 * FMG's other disks have the same loader without the system, and go to Basic.
 */
function isPascalSystemDisk(fileSystem: UcsdPascal, paths: BootPaths): boolean {
    return bootPathModels(paths).length > 0 &&
        fileSystem.getDirEntries(true).some(file => file.name.toUpperCase() === "SYSTEM.PASCAL");
}

/**
 * The model that "info" shows for a disk: chooseBootModel()'s, for a disk of the TRS-80 Models I, III, and 4's own
 * DOSes or with no file system we recognize, or a CP/M or UCSD Pascal disk that boots one of them, and undefined for the
 * others, such as a Model II DOS, a CP/M data disk, or Xenix.
 *
 * @param fileSystem the disk's file system, or undefined if none was recognized.
 * @param floppy the disk, for its density and its boot sectors.
 */
export function chooseInfoBootModel(fileSystem: KnownFloppyFileSystem | undefined,
                                    floppy: FloppyDisk): BootModelChoice | undefined {

    const trsdosForBoot = fileSystem instanceof Trsdos && !isModelIIDos(fileSystem.dosName);
    const hasModel = trsdosForBoot || fileSystem instanceof MicroDos || fileSystem instanceof BootTrackDos ||
        fileSystem instanceof MmsForth || fileSystem instanceof Mnfs || fileSystem === undefined ||
        (fileSystem instanceof Cpm && modelOfCpm(fileSystem, findBootPaths(floppy)) !== undefined) ||
        (fileSystem instanceof UcsdPascal && isPascalSystemDisk(fileSystem, findBootPaths(floppy)));
    return hasModel ? chooseBootModel(fileSystem, floppy) : undefined;
}
