import {
    type DecodedPartition, findHardDiskPartitions, GAT_MEDIA_BLOCK_OFFSET, type HdvHardDisk, SectorPosition, Trsdos,
    type TrsdosFilename, TrsdosFormatDos,
} from "trs80-base";
import {assertNever} from "z80-base";
import {DiskError} from "./DiskError.js";
import {DiskSession, DiskWritePurpose} from "./DiskSession.js";
import {
    describeSystemDiskTemplate, type DiskTemplateSource, findSystemDiskTemplate, getHardDiskSystem,
    loadSystemDiskTemplate,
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
 * Find where each byte that a CONFIG/SYS loads is in the file, and where its drive table is.
 *
 * @throws Error if it isn't like the ones that the DOSes write, which means a bad build.
 */
function parseConfig(config: Uint8Array): {fileOffsets: Map<number, number>, tableOffset: number} {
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
        throw new Error("The template's " + CONFIG_FILENAME + " doesn't have one drive table");
    }
    return {fileOffsets, tableOffset: tableOffsets[0]};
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

    const {fileOffsets, tableOffset} = parseConfig(config);
    const rows: Uint8Array[] = [];
    for (let i = 0; i < DRIVE_COUNT; i++) {
        rows.push(config.slice(tableOffset + i*DRIVE_ROW_LENGTH, tableOffset + (i + 1)*DRIVE_ROW_LENGTH));
    }
    const isHardDiskRow = (row: Uint8Array) => (row[ROW_FLAGS_OFFSET] & ROW_FLAG_HARD_DISK) !== 0;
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
    const newRows = partitions.map(({partition, trsdos}) => {
        const gat = partition.readSector(trsdos.getGatPosition())?.data;
        if (gat === undefined) {
            throw new Error("Can't read a new partition's GAT");
        }
        const row = hardDiskRow.slice();
        row.set(gat.subarray(GAT_ROW_OFFSET, GAT_ROW_OFFSET + DRIVE_ROW_LENGTH - ROW_FLAGS_OFFSET), ROW_FLAGS_OFFSET);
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
