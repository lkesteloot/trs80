import {
    type DecodedPartition, decodeTrsdosWithLayout, evaluateTrsdosWriteGate, findHardDiskPartitions,
    GAT_MEDIA_BLOCK_OFFSET, type HdvHardDisk, SectorOverlay, SectorPosition, Trsdos, type TrsdosFilename, TrsdosFormatDos,
    TrsdosWriteError, TrsdosWriter,
} from "trs80-base";
import {assertNever} from "z80-base";
import {DiskError} from "./DiskError.js";
import {DiskSession, DiskWritePurpose, type PartitionLocation} from "./DiskSession.js";
import {
    describeSystemDiskTemplate, type DiskTemplateSource, findSystemDiskTemplate, getHardDiskSystem,
    loadSystemDiskTemplate, SYSTEM_DISK_TEMPLATES,
} from "./DiskTemplates.js";

// Putting a DOS on a new hard disk so that it boots: the files of the DOS's system disk, its hard disk driver, and a
// CONFIG/SYS that loads the driver. The CONFIG/SYS is one that the DOS itself saved, with the drive table rewritten for
// the new disk's partitions. See "CONFIG/SYS" in trs80-base's FLOPPY_FORMATS.md.

/** The file with the DOS's saved configuration, including its hard disk driver and what each drive is. */
export const CONFIG_FILENAME = "CONFIG/SYS";

/**
 * The boot track's sector with the DOS's settings, such as whether there's a CONFIG/SYS to load and whether to ask for
 * the date. It's the same sector on floppies and hard disks.
 */
export const SETTINGS_SECTOR = 2;

/** Where the settings sector says whether the DOS loads its CONFIG/SYS, and the value that says that it does. */
export const CONFIG_FLAG_OFFSET = 1;
export const CONFIG_FLAG_ON = 0x00;

/** Where LS-DOS keeps the disk's name in the settings sector, and the offset just past it. */
const SETTINGS_NAME_BEGIN = 0x10;
const SETTINGS_NAME_END = 0x18;

/** The files that every formatted partition has already. */
const FORMATTED_FILENAMES = ["BOOT/SYS", "DIR/SYS"];

/** The number of drives that LDOS and LS-DOS have, and the length of each one's row in the drive table. */
const DRIVE_COUNT = 8;
const DRIVE_ROW_LENGTH = 10;

/**
 * The most partitions that a hard disk can have to boot. They and the floppies share the DOS's drives, and this leaves
 * two for floppies.
 */
export const MAX_BOOTABLE_PARTITIONS = 6;

/** The types of the records in a CONFIG/SYS that we need: bytes to load at an address, and the end. */
const RECORD_LOAD = 0x01;
const RECORD_END = 0x02;

/** The first byte of a row of the drive table: a JP if the drive is enabled, and a RET if not. */
const ROW_ENABLED = 0xC3;
const ROW_DISABLED = 0xC9;

/** The byte of a row that says what kind of drive it is, and the bit that's set for a hard disk. */
const ROW_FLAGS_OFFSET = 3;
const ROW_FLAG_HARD_DISK = 0x08;

/** The byte of a row with a flag that LS-DOS only sets on drive 0, which says not to check that the drive is ready. */
const ROW_DRIVE_0_FLAG_OFFSET = 4;
const ROW_DRIVE_0_FLAG = 0x80;

/** The highest cylinder that a disabled drive's row says, which is what the DOSes put there. */
const ROW_MAX_CYLINDER_OFFSET = 6;
const DISABLED_MAX_CYLINDER = 39;

/** Where a row's seven bytes that describe a partition are in the media data block, which starts with 4 others. */
const GAT_ROW_OFFSET = GAT_MEDIA_BLOCK_OFFSET + 4;

/**
 * How the hard disk driver starts: a JR over its header, and at an offset of 4 its name with its length before it. The
 * number of cylinders of the whole disk (two bytes) and of heads are right after the name.
 */
const DRIVER_FIRST_BYTE = 0x18;
const DRIVER_NAME_OFFSET = 4;
const DRIVER_NAME = [0x03, 0x52, 0x53, 0x48];
const DRIVER_SIZE_OFFSET = DRIVER_NAME_OFFSET + DRIVER_NAME.length;

/**
 * Find where each byte that a CONFIG/SYS loads is in the file, and where its drive table is, or return undefined if it
 * isn't like the ones that the DOSes write.
 */
function parseConfig(config: Uint8Array): {fileOffsets: Map<number, number>, tableOffset: number} | undefined {
    const fileOffsets = new Map<number, number>();
    const tableOffsets: number[] = [];
    let offset = 0;
    while (offset + 1 < config.length && config[offset] !== RECORD_END) {
        const type = config[offset];
        // The length counts the load address, and 0 to 2 mean 256 to 258.
        let length = config[offset + 1];
        if (type === RECORD_LOAD) {
            if (length <= 2) {
                length += 256;
            }
            const address = config[offset + 2] | (config[offset + 3] << 8);
            const begin = offset + 4;
            const end = offset + 2 + length;
            if (end - begin === DRIVE_COUNT*DRIVE_ROW_LENGTH) {
                // It's loaded in a buffer, and copied to the table's own address last.
                tableOffsets.push(begin);
            } else {
                for (let i = begin; i < end; i++) {
                    fileOffsets.set(address + i - begin, i);
                }
            }
        }
        offset += 2 + length;
    }
    if (config[offset] !== RECORD_END || tableOffsets.length !== 1) {
        return undefined;
    }
    return {fileOffsets, tableOffset: tableOffsets[0]};
}

/**
 * Whether a row of the drive table is for a hard disk.
 */
function isHardDiskRow(row: Uint8Array): boolean {
    return (row[ROW_FLAGS_OFFSET] & ROW_FLAG_HARD_DISK) !== 0;
}

/**
 * Whether a CONFIG/SYS makes the hard disk drive 0, which is where the DOS gets its system files. If it doesn't, then
 * the DOS goes on using the floppy that it booted from. Undefined if we can't find the file's drive table.
 */
export function isHardDiskDrive0(config: Uint8Array): boolean | undefined {
    const parsed = parseConfig(config);
    return parsed === undefined ? undefined :
        isHardDiskRow(config.subarray(parsed.tableOffset, parsed.tableOffset + DRIVE_ROW_LENGTH));
}

/**
 * Get the bytes at the end of a partition's GAT that say where it is, which are also what the drive table has for it, or
 * undefined if the GAT can't be read.
 */
function readPartitionRow({partition, trsdos}: DecodedPartition): Uint8Array | undefined {
    return partition.readSector(trsdos.getGatPosition())?.data
        .slice(GAT_ROW_OFFSET, GAT_ROW_OFFSET + DRIVE_ROW_LENGTH - ROW_FLAGS_OFFSET);
}

/**
 * Rewrite a CONFIG/SYS for a hard disk: make its partitions drives 0 and up, and the floppies the drives after them.
 *
 * @param config one of the templates', which has a hard disk drive and its driver. It isn't changed.
 * @param cylinders the number of cylinders of the whole disk.
 * @param heads the number of heads of the whole disk.
 * @param partitions the disk's partitions, which our "format" made, so that their GATs say where they are.
 * @return the new file, and how many of the drives are enabled floppies.
 * @throws Error if the file isn't what we expect, which means a bad build.
 */
export function configureDrives(config: Uint8Array, cylinders: number, heads: number,
                                partitions: readonly DecodedPartition[]): {config: Uint8Array, floppyCount: number} {

    const parsed = parseConfig(config);
    if (parsed === undefined) {
        throw new Error("The template's " + CONFIG_FILENAME + " doesn't have one drive table");
    }
    const {fileOffsets, tableOffset} = parsed;
    const rows: Uint8Array[] = [];
    for (let i = 0; i < DRIVE_COUNT; i++) {
        rows.push(config.slice(tableOffset + i*DRIVE_ROW_LENGTH, tableOffset + (i + 1)*DRIVE_ROW_LENGTH));
    }
    const hardDiskRow = rows.find(row => row[0] === ROW_ENABLED && isHardDiskRow(row));
    const floppyRows = rows.filter(row => !isHardDiskRow(row));
    if (hardDiskRow === undefined || floppyRows.length === 0) {
        throw new Error("The template's " + CONFIG_FILENAME + " has no hard disk or no floppy");
    }

    // The whole disk's size, which is in the driver. Its address is in its drives' rows.
    const driverAddress = hardDiskRow[1] | (hardDiskRow[2] << 8);
    const driverByte = (offset: number) => {
        const fileOffset = fileOffsets.get(driverAddress + offset);
        if (fileOffset === undefined) {
            throw new Error("The template's " + CONFIG_FILENAME + " doesn't load its hard disk driver");
        }
        return fileOffset;
    };
    if (config[driverByte(0)] !== DRIVER_FIRST_BYTE ||
        DRIVER_NAME.some((value, i) => config[driverByte(DRIVER_NAME_OFFSET + i)] !== value)) {

        throw new Error("The template's " + CONFIG_FILENAME + " has a hard disk driver that we don't know");
    }
    const newConfig = config.slice();
    newConfig[driverByte(DRIVER_SIZE_OFFSET)] = cylinders & 0xFF;
    newConfig[driverByte(DRIVER_SIZE_OFFSET + 1)] = cylinders >> 8;
    newConfig[driverByte(DRIVER_SIZE_OFFSET + 2)] = heads;

    // The table. The end of each partition's GAT has its row, except for the driver's address.
    const newRows = partitions.map(partition => {
        const partitionRow = readPartitionRow(partition);
        if (partitionRow === undefined) {
            throw new Error("Can't read a partition's GAT");
        }
        const row = hardDiskRow.slice();
        row.set(partitionRow, ROW_FLAGS_OFFSET);
        return row;
    });
    newRows.push(...floppyRows.map(row => row.slice()));
    const disabledRow = new Uint8Array(DRIVE_ROW_LENGTH);
    disabledRow.set(floppyRows[0].subarray(0, ROW_FLAGS_OFFSET));
    disabledRow[0] = ROW_DISABLED;
    disabledRow[ROW_MAX_CYLINDER_OFFSET] = DISABLED_MAX_CYLINDER;
    while (newRows.length < DRIVE_COUNT) {
        newRows.push(disabledRow);
    }
    newRows.length = DRIVE_COUNT;

    // Drive 0's own flag stays with drive 0.
    const drive0Flag = rows[0][ROW_DRIVE_0_FLAG_OFFSET] & ROW_DRIVE_0_FLAG;
    newRows.forEach((row, i) => {
        row[ROW_DRIVE_0_FLAG_OFFSET] = (row[ROW_DRIVE_0_FLAG_OFFSET] & ~ROW_DRIVE_0_FLAG) | (i === 0 ? drive0Flag : 0);
        newConfig.set(row, tableOffset + i*DRIVE_ROW_LENGTH);
    });
    const floppyCount = newRows.filter(row => row[0] === ROW_ENABLED && !isHardDiskRow(row)).length;
    return {config: newConfig, floppyCount};
}

/**
 * The files that make a hard disk boot, for a template.
 */
export interface HardDiskSystem {
    /** The hard disk driver's file name, such as "RSHARD5/DCT". */
    driverName: string;
    /** The driver. */
    driver: Uint8Array;
    /** A CONFIG/SYS that loads the driver, for {@link configureDrives}. */
    config: Uint8Array;
}

/**
 * What {@link installHardDiskSystem} did.
 */
export interface HardDiskSystemInstall {
    /** What the DOS's files were copied from, such as "LS-DOS 6.3.1 system disk for the Model 4". */
    description: string;
    /** The model that boots the disk. */
    model: 1 | 3 | 4;
    /** The hard disk driver's file name. */
    driverName: string;
    /** The number of drives after the partitions' that are floppies. */
    floppyCount: number;
    /** The names of the system disk's files that "minimal" left out, such as "HELP/CMD". */
    leftOutNames: string[];
}

/**
 * Whether the DOS keeps the disk's name in the settings sector.
 */
function hasNameInSettings(dos: TrsdosFormatDos): boolean {
    switch (dos) {
        case TrsdosFormatDos.LSDOS_6_3:
        case TrsdosFormatDos.TRSDOS_6_2:
            return true;
        case TrsdosFormatDos.LDOS_5_3:
        case TrsdosFormatDos.TRSDOS_2_3:
        case TrsdosFormatDos.TRSDOS_1_3:
            return false;
        default:
            assertNever(dos);
    }
}

/**
 * Split a file name from a directory, such as "RSHARD5/DCT". The extension can be missing.
 */
function splitFilename(filename: string): TrsdosFilename {
    const [name, extension] = filename.split("/");
    return {name, extension: extension ?? ""};
}

/**
 * Put a DOS on the first partition of a new hard disk, so that it boots.
 *
 * @param templates where the system disks and drivers come from.
 * @param hardDisk the disk, whose partitions are formatted for the DOS and have no files, and the first one of which was
 * formatted as a system partition. There are at most {@link MAX_BOOTABLE_PARTITIONS}. It's changed.
 * @param dos the DOS.
 * @param model the TRS-80 model that the user asked for, or undefined if they didn't say.
 * @param minimal whether to leave out the DOS's files that aren't system files, except the driver.
 * @return what was put there.
 * @throws DiskError if the files don't fit or this build doesn't have them.
 */
export function installHardDiskSystem(templates: DiskTemplateSource, hardDisk: HdvHardDisk, dos: TrsdosFormatDos,
                                      model: 1 | 3 | 4 | undefined, minimal: boolean): HardDiskSystemInstall {

    const template = findSystemDiskTemplate(dos, model);
    const system = getHardDiskSystem(templates, template);
    const partitions = findHardDiskPartitions(hardDisk);
    const floppy = loadSystemDiskTemplate(templates, template);
    const source = DiskSession.fromBinary(template.name + ".dmk", floppy.binary).fileSystem;
    if (!(source instanceof Trsdos)) {
        throw new DiskError("The system disk " + template.name + " doesn't decode");
    }
    const geometry = hardDisk.getGeometry();
    const {config, floppyCount} = configureDrives(system.config, geometry.cylinderCount, geometry.headCount, partitions);

    const session = DiskSession.fromBinary("new.hdv", hardDisk.binary, {templates});
    session.selectPartition("1");
    const leftOutNames: string[] = [];
    session.changeTrsdos(DiskWritePurpose.CHANGE, writer => {
        for (const dirEntry of source.getDirEntries(true)) {
            const name = dirEntry.getFilename("/");
            if (FORMATTED_FILENAMES.includes(name) || name === CONFIG_FILENAME) {
                continue;
            }
            if (minimal && !dirEntry.isSystemFile()) {
                leftOutNames.push(name);
                continue;
            }
            writer.addFile(splitFilename(name), source.readFile(dirEntry),
                {system: dirEntry.isSystemFile(), invisible: dirEntry.isHidden(), date: dirEntry.getDate()});
        }
        for (const [name, contents, isSystem] of [
            [CONFIG_FILENAME, config, true], [system.driverName, system.driver, false]] as const) {

            writer.addFile(splitFilename(name), contents, {system: isSystem});
        }
    });
    hardDisk.binary.set(session.hardDisk.binary);

    // The settings are the system disk's too, but the disk's name is its own.
    const {cylinderOffset, headOffset} = partitions[0].partition;
    const settings = floppy.readSector(SectorPosition.make(0, 0, SETTINGS_SECTOR))?.data.slice();
    const oldSettings = hardDisk.readSector(cylinderOffset, headOffset, SETTINGS_SECTOR);
    if (settings === undefined || oldSettings === undefined) {
        throw new DiskError("The system disk " + template.name + " has no settings sector");
    }
    settings[0] = oldSettings[0];
    settings[CONFIG_FLAG_OFFSET] = CONFIG_FLAG_ON;
    if (hasNameInSettings(dos)) {
        settings.set(oldSettings.subarray(SETTINGS_NAME_BEGIN, SETTINGS_NAME_END), SETTINGS_NAME_BEGIN);
    }
    hardDisk.writeSector(cylinderOffset, headOffset, SETTINGS_SECTOR, settings);

    return {
        description: describeSystemDiskTemplate(template),
        model: template.model,
        driverName: system.driverName,
        floppyCount,
        leftOutNames,
    };
}

/**
 * Describe the drives of a new hard disk that boots, for the user, such as "Drives 0 to 4 are its partitions, and 5 to 7
 * are floppies.".
 */
export function describeHardDiskDrives(partitionCount: number, floppyCount: number): string {
    const range = (first: number, count: number) => count === 1 ? String(first) :
        first + (count === 2 ? " and " : " to ") + (first + count - 1);
    return (partitionCount === 1 ? "Drive 0 is its partition" : "Drives " + range(0, partitionCount) + " are its partitions") +
        ", and " + range(partitionCount, floppyCount) + (floppyCount === 1 ? " is a floppy." : " are floppies.");
}

/**
 * Read a partition's CONFIG/SYS, or return undefined if it has none.
 */
function readConfig({trsdos}: DecodedPartition): Uint8Array | undefined {
    const dirEntry = trsdos.getDirEntries(true).find(entry => entry.getFilename("/") === CONFIG_FILENAME);
    return dirEntry === undefined ? undefined : trsdos.readFile(dirEntry);
}

/**
 * Whether two files are the same.
 */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
    return a.length === b.length && a.every((value, i) => value === b[i]);
}

/**
 * Make the CONFIG/SYS that {@link installHardDiskSystem} would for a disk, whose partitions past the first
 * {@link MAX_BOOTABLE_PARTITIONS} get no drives.
 */
function configureDisk(config: Uint8Array, hardDisk: HdvHardDisk,
                       partitions: readonly DecodedPartition[]): {config: Uint8Array, floppyCount: number} {

    const {cylinderCount, headCount} = hardDisk.getGeometry();
    return configureDrives(config, cylinderCount, headCount, partitions.slice(0, MAX_BOOTABLE_PARTITIONS));
}

/**
 * Find the template of the CONFIG/SYS on a disk's first partition, if the file is just what {@link installHardDiskSystem}
 * makes for the disk as it is. One that the user has saved from the DOS since, or that another driver is in, has none.
 *
 * @return the template's CONFIG/SYS, or undefined if the file isn't ours or there's none.
 */
function findOwnConfig(templates: DiskTemplateSource, hardDisk: HdvHardDisk,
                       partitions: readonly DecodedPartition[]): Uint8Array | undefined {

    const config = partitions.length === 0 ? undefined : readConfig(partitions[0]);
    if (config === undefined || partitions.some(partition => readPartitionRow(partition) === undefined)) {
        return undefined;
    }
    return SYSTEM_DISK_TEMPLATES
        .filter(template => templates.hardDiskSystem(template.name) !== undefined)
        .map(template => getHardDiskSystem(templates, template).config)
        .find(templateConfig => sameBytes(configureDisk(templateConfig, hardDisk, partitions).config, config));
}

/**
 * Replace the CONFIG/SYS on a partition.
 *
 * @return whether it could be. If not, nothing was written.
 */
function replaceConfig({partition, trsdos}: DecodedPartition, config: Uint8Array): boolean {
    const overlay = new SectorOverlay(partition);
    const overlayTrsdos = decodeTrsdosWithLayout(overlay, trsdos);
    const ruleSet = evaluateTrsdosWriteGate(trsdos).ruleSet;
    if (overlayTrsdos === undefined || ruleSet === undefined) {
        return false;
    }
    try {
        const writer = new TrsdosWriter(overlayTrsdos, ruleSet);
        const dirEntry = writer.findFile(CONFIG_FILENAME);
        if (dirEntry === undefined) {
            return false;
        }
        writer.replaceFile(dirEntry, config);
        writer.flush();
        overlay.commit();
        return true;
    } catch (e) {
        overlay.discard();
        if (e instanceof TrsdosWriteError) {
            return false;
        }
        throw e;
    }
}

/**
 * Change a hard disk's partitions, as {@link DiskSession.changeHardDisk} does, and then make the CONFIG/SYS that the DOS
 * boots with match, if it's one that we made. If it isn't, it's left alone, and the session warns that the DOS still has
 * the old partitions.
 *
 * @param session the session, whose disk is a hard disk.
 * @param change makes the change to the disk. It can throw a DiskError.
 * @param select where the partition to select afterward starts, or undefined to select none.
 * @param force whether the command was given --force.
 * @return what the DOS's drives are now, for the user, or undefined if no CONFIG/SYS was changed.
 * @throws DiskError if the disk can't be written, or whatever change() throws.
 */
export function changePartitions(session: DiskSession, change: (hardDisk: HdvHardDisk) => void,
                                 select: PartitionLocation | undefined, force: boolean): string | undefined {

    let drives: string | undefined = undefined;
    let staleNumbers: number[] = [];
    session.changeHardDisk(hardDisk => {
        const oldPartitions = session.getPartitions();
        const oldRows = oldPartitions.map(readPartitionRow);
        const ownConfig = findOwnConfig(session.templates, hardDisk, oldPartitions);

        change(hardDisk);

        const partitions = findHardDiskPartitions(hardDisk);
        const rows = partitions.map(readPartitionRow);
        if (String(rows) === String(oldRows)) {
            // Such as when a partition is formatted again.
            return;
        }
        staleNumbers = partitions.flatMap((partition, i) => readConfig(partition) === undefined ? [] : [i + 1]);
        // Deleting the first partition takes our file with it.
        if (ownConfig === undefined || staleNumbers[0] !== 1 || rows.includes(undefined)) {
            return;
        }
        const {config, floppyCount} = configureDisk(ownConfig, hardDisk, partitions);
        const replaced = replaceConfig(partitions[0], config);
        if (replaced) {
            staleNumbers.shift();
            const withDrives = Math.min(partitions.length, MAX_BOOTABLE_PARTITIONS);
            drives = describeHardDiskDrives(withDrives, floppyCount) + (withDrives === partitions.length ? "" :
                " The partitions after the first " + withDrives + " have no drives, because the DOS has only " +
                DRIVE_COUNT + ".");
        }
    }, select, force);

    for (const number of staleNumbers) {
        session.warn("The " + CONFIG_FILENAME + " on partition " + number + " still has the old partitions, and isn't one " +
            "that we can update. Before the DOS writes to this disk, set up its hard disk driver again, and save that " +
            "with SYSTEM (SYSGEN) in LDOS or SYSGEN in LS-DOS.");
    }
    return drives;
}
