import {
    BootPathKind, classifyBootSector, type DecodedPartition, DosFamily, findHardDiskPartitions, type FloppyDisk,
    GAT_NAME_OFFSET, type HardDisk, SectorPosition, Trsdos, TrsdosFormatDos, type TrsdosWriter,
} from "trs80-base";
import {assertNever} from "z80-base";
import {type BootModel, type BootModelChoice, bootModelToString} from "./DiskBoot.js";
import {createFloppy} from "./DiskCreate.js";
import {DiskError} from "./DiskError.js";
import {DiskSession, DiskWritePurpose} from "./DiskSession.js";
import {type DiskTemplateSource, findSystemDiskTemplate, type SystemDiskTemplate} from "./DiskTemplates.js";
import {CONFIG_FILENAME, CONFIG_FLAG_OFFSET, CONFIG_FLAG_ON, isHardDiskDrive0, SETTINGS_SECTOR} from "./HardDiskSystem.js";

// Booting a hard disk. The ROM only boots floppies, and the DOS can't read the hard disk until it has loaded its
// driver. But a hard disk that was set up to boot has its driver saved in its CONFIG/SYS, so we make a floppy of the
// same DOS with that file on it. The DOS starts from the floppy, loads the file, and from then on drive 0 is
// normally the hard disk. See "Booting a hard disk" in trs80-base's FLOPPY_FORMATS.md.

/** The part of the DOS that's loaded at boot and stays in memory. */
const RESIDENT_FILENAME = "SYS0/SYS";

/** Where LS-DOS keeps the disk's name and date in the settings sector, and the offset just past them. */
const SETTINGS_NAME_BEGIN = 0x10;
const SETTINGS_NAME_END = 0x20;

/**
 * What it takes to boot a hard disk.
 */
export interface HardDiskBootPlan {
    /** The system disk that the boot floppy is made from, on the chosen model. */
    template: SystemDiskTemplate;
    /** The model that the hard disk's DOS is for, and why. */
    choice: BootModelChoice;
    /** The hard disk's CONFIG/SYS. */
    config: Uint8Array;
    /** The hard disk's SYS0/SYS, which can be another release's or be patched, or undefined if it has none. */
    resident: Uint8Array | undefined;
    /**
     * The hard disk's settings sector, or undefined if nothing filled it in, as when our "format" made the partition
     * and no DOS has set anything. The boot floppy then keeps its own.
     */
    settings: Uint8Array | undefined;
    /**
     * The end of the partition's GAT, from {@link GAT_NAME_OFFSET}, with its name, date, and AUTO command, which LDOS
     * shows and runs from the floppy. Undefined for LS-DOS, which has them in the settings sector.
     */
    gatInfo: Uint8Array | undefined;
    /**
     * Whether the DOS goes on using the boot floppy after it has loaded CONFIG/SYS, because that doesn't make the hard
     * disk drive 0.
     */
    floppyStays: boolean;
}

/**
 * The floppy that boots a hard disk, for the emulator.
 */
export interface HardDiskBootDisk {
    floppy: FloppyDisk;
    /** Whether it stays in the drive once the DOS uses the hard disk (see {@link HardDiskBootPlan.floppyStays}). */
    stays: boolean;
}

/**
 * The DOS of a partition, if it's one that we can boot, or undefined.
 */
function getBootableDos(trsdos: Trsdos): TrsdosFormatDos.LDOS_5_3 | TrsdosFormatDos.LSDOS_6_3 | undefined {
    const {family, versions} = trsdos.dosName;
    if (family === DosFamily.LDOS && versions.some(version => version.text.startsWith("5.3"))) {
        return TrsdosFormatDos.LDOS_5_3;
    }
    if (family === DosFamily.LS_DOS && versions.some(version => version.text.startsWith("6.3"))) {
        return TrsdosFormatDos.LSDOS_6_3;
    }
    return undefined;
}

/**
 * The command that makes a CONFIG/SYS, and has the DOS load it.
 */
function sysgenCommand(dos: TrsdosFormatDos.LDOS_5_3 | TrsdosFormatDos.LSDOS_6_3): string {
    switch (dos) {
        case TrsdosFormatDos.LDOS_5_3:
            return "SYSTEM (SYSGEN)";
        case TrsdosFormatDos.LSDOS_6_3:
            return "SYSGEN";
        default:
            assertNever(dos);
    }
}

/**
 * Read a file from a partition, or return undefined if it isn't there.
 *
 * @param trsdos the partition's file system.
 * @param name the file's name, such as "CONFIG/SYS".
 */
function readSystemFile(trsdos: Trsdos, name: string): Uint8Array | undefined {
    const dirEntry = trsdos.getDirEntries(true).find(entry => entry.getFilename("/") === name);
    return dirEntry === undefined ? undefined : trsdos.readFile(dirEntry);
}

/**
 * Read the name, date, and AUTO command from the end of a partition's GAT, or return undefined if the DOS doesn't get
 * them from there at boot.
 */
function readGatInfo(dos: TrsdosFormatDos.LDOS_5_3 | TrsdosFormatDos.LSDOS_6_3,
                     {partition, trsdos}: DecodedPartition): Uint8Array | undefined {

    switch (dos) {
        case TrsdosFormatDos.LDOS_5_3:
            return partition.readSector(trsdos.getGatPosition())?.data.slice(GAT_NAME_OFFSET);
        case TrsdosFormatDos.LSDOS_6_3:
            return undefined;
        default:
            assertNever(dos);
    }
}

/**
 * Whether nothing filled in a settings sector: it's all zeros except for its first byte, which is the DOS's version,
 * and the disk's name and date.
 */
function isBlankSettings(settings: Uint8Array): boolean {
    return settings.every((value, i) => value === 0 || i === 0 || (i >= SETTINGS_NAME_BEGIN && i < SETTINGS_NAME_END));
}

/**
 * Choose the model for a hard disk's DOS. LDOS is for the Model I or the Model III, which have different boot
 * sectors, even though the hard disk is never booted with them. If the boot sector is neither's, it's a guess.
 *
 * @param dos the DOS.
 * @param name the DOS's name and version, for the reason.
 * @param bootSector the partition's first sector.
 */
function chooseHardDiskModel(dos: TrsdosFormatDos.LDOS_5_3 | TrsdosFormatDos.LSDOS_6_3, name: string,
                             bootSector: Uint8Array): BootModelChoice {
    switch (dos) {
        case TrsdosFormatDos.LSDOS_6_3:
            return {model: 4, reason: name + " is a Model 4 DOS", guessed: false};
        case TrsdosFormatDos.LDOS_5_3: {
            const isModelI = classifyBootSector(bootSector, 1) === BootPathKind.LOADER;
            const isModelIII = classifyBootSector(bootSector, 3) === BootPathKind.LOADER;
            if (isModelI) {
                return {model: 1, reason: name + " has a Model I boot sector", guessed: false};
            }
            if (isModelIII) {
                return {model: 3, reason: name + " has a Model III boot sector", guessed: false};
            }
            return {model: 3, reason: name + "'s boot sector isn't for a particular model, so the default is a Model III",
                guessed: true};
        }
        default:
            assertNever(dos);
    }
}

/**
 * Work out how to boot a hard disk, from one of its partitions. That one's CONFIG/SYS says which partitions the DOS
 * uses and what their drive numbers are, so a disk can have several sets of them, each booted from its own.
 *
 * @param hardDisk the hard disk.
 * @param partitions its partitions, for a caller that has them already, since finding them takes a while.
 * @param partitionNumber the number of the partition to boot from, from 1.
 * @throws DiskError if it can't be booted, saying why.
 */
export function planHardDiskBoot(hardDisk: HardDisk,
                                 partitions: readonly DecodedPartition[] = findHardDiskPartitions(hardDisk),
                                 partitionNumber = 1): HardDiskBootPlan {

    if (partitions.length === 0) {
        throw new DiskError("Can't boot this hard disk: it has no partitions that we recognize.");
    }
    const bootPartition = partitions[partitionNumber - 1];
    if (bootPartition === undefined) {
        throw new DiskError("Can't boot this hard disk: it has no partition " + partitionNumber + ".");
    }
    const {partition, trsdos} = bootPartition;
    // How the messages name it.
    const which = partitionNumber === 1 ? "its first partition" : "its partition " + partitionNumber;

    const dos = getBootableDos(trsdos);
    if (dos === undefined) {
        throw new DiskError("Can't boot this hard disk: only LDOS 5.3 and LS-DOS 6.3 can be booted, and " +
            which + " has " + trsdos.nameAndVersion + ". Boot a floppy with a DOS that has its driver instead.");
    }

    const config = readSystemFile(trsdos, CONFIG_FILENAME);
    if (config === undefined) {
        throw new DiskError("Can't boot this hard disk: " + which + " has no " + CONFIG_FILENAME +
            ", which holds the DOS's hard disk driver. To make one, boot a floppy with that driver, and then use " +
            sysgenCommand(dos) + ".");
    }
    if (config.length === 0) {
        throw new DiskError("Can't boot this hard disk: the " + CONFIG_FILENAME + " on " + which + " is empty.");
    }

    const bootSector = hardDisk.readSector(partition.cylinderOffset, partition.headOffset, 0);
    const settings = hardDisk.readSector(partition.cylinderOffset, partition.headOffset, SETTINGS_SECTOR);
    if (bootSector === undefined || settings === undefined) {
        throw new DiskError("Can't boot this hard disk: its boot sectors are missing.");
    }
    if (settings[CONFIG_FLAG_OFFSET] !== CONFIG_FLAG_ON) {
        // The DOS would run from the floppy, without the hard disk.
        throw new DiskError("Can't boot this hard disk: the DOS on " + which + " is set not to load its " + CONFIG_FILENAME +
            ". Boot a floppy with its hard disk driver, and then use " + sysgenCommand(dos) + ".");
    }

    const choice = chooseHardDiskModel(dos, trsdos.nameAndVersion, bootSector);
    return {
        template: findSystemDiskTemplate(dos, choice.model),
        choice,
        config,
        resident: readSystemFile(trsdos, RESIDENT_FILENAME),
        // Copy it, since the disk may give us a view of the image.
        settings: isBlankSettings(settings) ? undefined : new Uint8Array(settings),
        gatInfo: readGatInfo(dos, bootPartition),
        // If we can't tell, assume the usual.
        floppyStays: isHardDiskDrive0(config) === false,
    };
}

/**
 * Why a hard disk can't be booted, or undefined if it can.
 *
 * @param hardDisk the hard disk.
 * @param partitions its partitions, for a caller that has them already, since finding them takes a while.
 */
export function hardDiskBootBlocker(hardDisk: HardDisk,
                                    partitions?: readonly DecodedPartition[] | undefined): string | undefined {
    try {
        planHardDiskBoot(hardDisk, partitions);
        return undefined;
    } catch (e) {
        if (e instanceof DiskError) {
            return e.message;
        }
        throw e;
    }
}

/**
 * Whether a model can boot a hard disk that's for another. A Model 4 is also a Model III. If the hard disk's own model
 * is a guess, then any of them may.
 *
 * @param plan the hard disk's plan.
 * @param model the model to boot it on.
 */
export function canModelBootHardDisk(plan: HardDiskBootPlan, model: BootModel): boolean {
    return model === plan.choice.model || (model === 4 && plan.choice.model === 3) || plan.choice.guessed;
}

/**
 * Refuse to boot a hard disk on a model that its DOS isn't for.
 *
 * @param plan the hard disk's plan.
 * @param model the model to boot it on.
 * @throws DiskError if the model can't boot it.
 */
export function checkHardDiskBootModel(plan: HardDiskBootPlan, model: BootModel): void {
    if (!canModelBootHardDisk(plan, model)) {
        throw new DiskError("Can't boot this hard disk on a " + bootModelToString(model) + ": " + plan.choice.reason + ".");
    }
}

/**
 * The system disk that the boot floppy is made from on a model.
 *
 * @param plan the hard disk's plan.
 * @param model the model, which must be one that can boot the hard disk (see {@link canModelBootHardDisk}).
 */
export function getHardDiskBootTemplate(plan: HardDiskBootPlan, model: BootModel): SystemDiskTemplate {
    // A Model 4 boots LDOS as a Model III.
    const templateModel = plan.choice.model !== 4 && model === 4 ? 3 : model;
    return findSystemDiskTemplate(plan.template.dos, templateModel);
}

/**
 * Put a system file on a floppy, replacing the one that's there, if any.
 */
function putSystemFile(writer: TrsdosWriter, name: string, contents: Uint8Array): void {
    const existing = writer.findFile(name);
    if (existing === undefined) {
        const [baseName, extension] = name.split("/");
        writer.addFile({name: baseName, extension}, contents, {system: true});
    } else {
        writer.replaceFile(existing, contents);
    }
}

/**
 * Make the floppy that boots a hard disk.
 *
 * @param templates where the system disk comes from, which must have the model's (see {@link getHardDiskBootTemplate}).
 * @param plan what {@link planHardDiskBoot} returned.
 * @param model the model that will boot it.
 * @throws DiskError if the template is missing or the floppy can't be written.
 */
export function makeHardDiskBootFloppy(templates: DiskTemplateSource, plan: HardDiskBootPlan,
                                       model: BootModel = plan.choice.model): FloppyDisk {

    const template = getHardDiskBootTemplate(plan, model);
    const session = DiskSession.fromBinary("boot.dmk", undefined, {templates});
    createFloppy(session, {
        format: {
            dos: template.dos,
            model: template.model,
            cylinders: undefined,
            sides: undefined,
            density: undefined,
            name: undefined,
            date: undefined,
        },
        system: true,
        // The programs come from the hard disk, and this makes room for its files.
        minimal: true,
        force: false,
    });

    session.changeTrsdos(DiskWritePurpose.CHANGE, writer => {
        if (plan.resident !== undefined) {
            putSystemFile(writer, RESIDENT_FILENAME, plan.resident);
        }
        putSystemFile(writer, CONFIG_FILENAME, plan.config);
    });
    session.changeSectors(overlay => {
        const settingsPosition = SectorPosition.make(0, 0, SETTINGS_SECTOR);
        const settings = plan.settings ?? overlay.readSector(settingsPosition)?.data.slice();
        if (settings !== undefined) {
            settings[CONFIG_FLAG_OFFSET] = CONFIG_FLAG_ON;
            overlay.writeSector(settingsPosition, settings);
        }
        const fileSystem = session.fileSystem;
        if (plan.gatInfo !== undefined && fileSystem instanceof Trsdos) {
            const gatPosition = fileSystem.getGatPosition();
            const gat = overlay.readSector(gatPosition)?.data.slice();
            if (gat !== undefined) {
                gat.set(plan.gatInfo, GAT_NAME_OFFSET);
                overlay.writeSector(gatPosition, gat);
            }
        }
    });

    return session.floppy;
}

/**
 * Make the floppy that boots a hard disk on a model, for the emulator's setHardDiskBootDiskMaker().
 *
 * @param templates where the system disks come from.
 * @param hardDisk the hard disk.
 * @param model the model that's booting.
 * @param partitionNumber the number of the partition to boot from, from 1.
 * @return the floppy, or undefined if the hard disk can't be booted on the model or its system disk isn't in the source.
 */
export function makeHardDiskBootFloppyFor(templates: DiskTemplateSource, hardDisk: HardDisk,
                                          model: BootModel, partitionNumber = 1): HardDiskBootDisk | undefined {
    try {
        const plan = planHardDiskBoot(hardDisk, undefined, partitionNumber);
        return canModelBootHardDisk(plan, model) ?
            {floppy: makeHardDiskBootFloppy(templates, plan, model), stays: plan.floppyStays} : undefined;
    } catch (e) {
        if (e instanceof DiskError) {
            return undefined;
        }
        throw e;
    }
}
