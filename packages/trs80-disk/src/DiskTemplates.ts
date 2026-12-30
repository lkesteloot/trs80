/**
 * The templates that ship inside the tool: the DOSes' own data-disk boot sectors, which make "create" and
 * "format" disks (and hard disk partitions) that match what each DOS's FORMAT makes, six bootable system
 * disks for "create --system", and Montezuma Micro CP/M's system disk and no-system boot sectors, which CP/M disks
 * are made from (they're kept apart from the TRSDOS-family ones, since CP/M isn't a {@link TrsdosFormatDos}).
 * The files are in trs80-disk's templates/ (see its README.md), and trs80-tool's tools/GenerateTemplates.ts embeds
 * them in its Templates.ts. Here the templates come through a {@link DiskTemplateSource}, so that a browser can fetch them as
 * files instead.
 */

import {
    BYTES_PER_SECTOR, decodeTrs80File, Density, DmkFloppyDisk, TrsdosFormatDos, trsdosFormatDosToString,
} from "trs80-base";
import {assertNever} from "z80-base";
import {DiskError} from "./DiskError.js";
import type {HardDiskSystem} from "./HardDiskSystem.js";

/**
 * A {@link HardDiskSystem} as it is in templates/hard-disk-systems.json, with the files as hex strings.
 */
export interface HardDiskSystemJson {
    /** The hard disk driver's file name, such as "RSHARD5/DCT". */
    driverName: string;
    /** The driver. */
    driver: string;
    /** The CONFIG/SYS that loads it. */
    config: string;
}

/**
 * Where the system disks and boot sectors that create, format and partition need come from.
 */
export interface DiskTemplateSource {
    /** The named system disk's DMK image, unzipped, or undefined if this build doesn't have it. */
    systemDisk(name: string): Uint8Array | undefined;
    /** The named boot sectors, as hex strings, or undefined if there are none by that name. */
    bootSectorsHex(key: string): readonly string[] | undefined;
    /**
     * The hex string of a Montezuma Micro CP/M preset's BIOS 2.32 system tracks, as in
     * montezuma-cpm-2.32-system-tracks.json, or undefined if the preset has none.
     */
    montezumaSystemTracksHex(presetId: string): string | undefined;
    /**
     * The hard disk driver and CONFIG/SYS of the named system disk's DOS, as in hard-disk-systems.json, or undefined if
     * it has none.
     */
    hardDiskSystem(name: string): HardDiskSystemJson | undefined;
}

/**
 * A bootable system disk that "create --system" copies.
 */
export interface SystemDiskTemplate {
    /** The template's name, which is its file name in templates/ without ".dmk.gz". */
    name: string;
    /** The DOS on the disk. */
    dos: TrsdosFormatDos;
    /** The TRS-80 model that the disk boots on: 1, 3, or 4. */
    model: 1 | 3 | 4;
    /** The DOS's version, such as "5.3.1", which the disk's name shows and the format options don't. */
    version: string;
}

/**
 * Every system disk, in the order to list them.
 */
export const SYSTEM_DISK_TEMPLATES: readonly SystemDiskTemplate[] = [
    {name: "trsdos-2.3-model1", dos: TrsdosFormatDos.TRSDOS_2_3, model: 1, version: "2.3"},
    {name: "trsdos-1.3-model3", dos: TrsdosFormatDos.TRSDOS_1_3, model: 3, version: "1.3"},
    {name: "ldos-5.3.1-model1", dos: TrsdosFormatDos.LDOS_5_3, model: 1, version: "5.3.1"},
    {name: "ldos-5.3.1-model3", dos: TrsdosFormatDos.LDOS_5_3, model: 3, version: "5.3.1"},
    {name: "trsdos-6.2.1-model4", dos: TrsdosFormatDos.TRSDOS_6_2, model: 4, version: "6.2.1"},
    {name: "lsdos-6.3.1-model4", dos: TrsdosFormatDos.LSDOS_6_3, model: 4, version: "6.3.1"},
];

/**
 * Describe a template for the user, such as "LS-DOS 6.3.1 system disk for the Model 4".
 */
export function describeSystemDiskTemplate(template: SystemDiskTemplate): string {
    // The format name has the version of the DOS without the release, as in "LS-DOS 6.3".
    const dosName = trsdosFormatDosToString(template.dos).replace(/ [\d.]+$/, "");
    return dosName + " " + template.version + " system disk for the Model " + template.model;
}

/**
 * Find the system disk to use for a DOS.
 *
 * @param dos the DOS.
 * @param model the TRS-80 model the user asked for, or undefined if they didn't say. Only LDOS 5.3 has
 * disks for more than one model: the Model I's for model 1, and the Model III's for anything else (it
 * also runs on the Model 4 in Model III mode). The other DOSes have only one disk each.
 */
export function findSystemDiskTemplate(dos: TrsdosFormatDos, model: 1 | 3 | 4 | undefined): SystemDiskTemplate {
    let name: string;
    switch (dos) {
        case TrsdosFormatDos.TRSDOS_2_3:
            name = "trsdos-2.3-model1";
            break;
        case TrsdosFormatDos.TRSDOS_1_3:
            name = "trsdos-1.3-model3";
            break;
        case TrsdosFormatDos.LDOS_5_3:
            name = model === 1 ? "ldos-5.3.1-model1" : "ldos-5.3.1-model3";
            break;
        case TrsdosFormatDos.TRSDOS_6_2:
            name = "trsdos-6.2.1-model4";
            break;
        case TrsdosFormatDos.LSDOS_6_3:
            name = "lsdos-6.3.1-model4";
            break;
        default:
            assertNever(dos);
    }

    const template = SYSTEM_DISK_TEMPLATES.find(t => t.name === name);
    if (template === undefined) {
        throw new Error("No system disk template named " + name);
    }
    return template;
}

/**
 * Make a new copy of a system disk image, writable and not write-protected, ready to change. (The templates
 * are write-protected or not as the original disks were; the copy never is.)
 *
 * @param source where the templates come from.
 * @param name the template's name.
 * @throws DiskError if the template is missing or isn't a DMK image, which means a bad build.
 */
function loadSystemDiskImage(source: DiskTemplateSource, name: string): DmkFloppyDisk {
    const original = source.systemDisk(name);
    if (original === undefined) {
        throw new DiskError("The system disk " + name + " isn't in this build of the tool");
    }

    // Change a copy, so that the source's own bytes stay as they were.
    const binary = new Uint8Array(original);
    // The first byte of a DMK image is its write-protect flag.
    binary[0] = 0;
    const floppy = decodeTrs80File(binary, {filename: name + ".dmk"});
    if (!(floppy instanceof DmkFloppyDisk)) {
        throw new DiskError("The system disk " + name + " doesn't decode as a DMK image");
    }
    return floppy;
}

/**
 * Make a new copy of a system disk, writable and not write-protected, ready to change. (The templates
 * are write-protected or not as the original disks were; the copy never is.)
 *
 * @param source where the templates come from.
 * @param template the system disk to copy.
 * @throws DiskError if the template is missing or isn't a DMK image, which means a bad build.
 */
export function loadSystemDiskTemplate(source: DiskTemplateSource, template: SystemDiskTemplate): DmkFloppyDisk {
    return loadSystemDiskImage(source, template.name);
}

/**
 * The name of the Montezuma Micro CP/M system disk template, which is its file name in templates/ without ".dmk.gz".
 * It's BIOS 2.32 (64K), the last version, for the Model 4, one-sided with 40 cylinders of 18 sectors of 256
 * bytes, and has 22 files. Kept apart from {@link SYSTEM_DISK_TEMPLATES}, which are TRSDOS-family disks.
 */
export const MONTEZUMA_SYSTEM_DISK_NAME = "montezuma-cpm-2.32-model4";

/**
 * The length of a preset's Montezuma system tracks: two tracks of 18 sectors of 256 bytes.
 */
const MONTEZUMA_SYSTEM_TRACKS_LENGTH = 2*18*256;

/**
 * Describe the Montezuma system disk for the user, such as "Montezuma Micro CP/M 2.2 BIOS 2.32 system disk for the Model 4".
 */
export function describeMontezumaSystemDisk(): string {
    return "Montezuma Micro CP/M 2.2 BIOS 2.32 system disk for the Model 4";
}

/**
 * Make a new copy of the Montezuma Micro CP/M system disk, writable and not write-protected, ready to change or
 * to copy system tracks from.
 *
 * @param source where the templates come from.
 * @throws DiskError if the template is missing or isn't a DMK image, which means a bad build.
 */
export function loadMontezumaSystemDisk(source: DiskTemplateSource): DmkFloppyDisk {
    return loadSystemDiskImage(source, MONTEZUMA_SYSTEM_DISK_NAME);
}

/**
 * The BIOS 2.32 system tracks that Montezuma's CONFIG saved for a preset's drive (its sides and cylinders), which a
 * new disk of that preset gets so that it boots and addresses the disk as that shape. They're two tracks of 18
 * sectors of 256 bytes, in logical order. See "Making Montezuma disks" in FLOPPY_FORMATS.md.
 *
 * @param source where the templates come from.
 * @param presetId the preset's id, such as "mm-ds-system".
 * @return the bytes (reserved track 0's sectors 1 to 18, then reserved track 1's), or undefined if the preset has
 * none (it's not one of the four 18 x 256 BIOS 2.x presets, or this build lacks them).
 * @throws Error if the stored table has an entry of the wrong length, which means a bad build.
 */
export function getMontezumaSystemTracks(source: DiskTemplateSource, presetId: string): Uint8Array | undefined {
    const hex = source.montezumaSystemTracksHex(presetId);
    if (hex === undefined) {
        return undefined;
    }
    const bytes = decodeHex(hex);
    if (bytes.length !== MONTEZUMA_SYSTEM_TRACKS_LENGTH) {
        throw new Error("The system tracks for " + presetId + " are " + bytes.length + " bytes");
    }
    return bytes;
}

/**
 * The key in the boot-sector table for Montezuma's FORMAT's no-system boot sector in a sector size, or undefined
 * if we have none for it. The sector is the boot sector that its FORMAT leaves in track 0's first sector of a system
 * format that hasn't been SYSGENed, and its 10 x 512 version starts with the 18 x 256 one.
 */
function montezumaBootSectorKey(sectorSize: number): string | undefined {
    switch (sectorSize) {
        case 256:
            return "montezuma-cpm-no-system-256";
        case 512:
            return "montezuma-cpm-no-system-512";
        default:
            return undefined;
    }
}

/**
 * The boot sector that Montezuma Micro's FORMAT leaves in track 0 sector 1 of a system format that hasn't been
 * SYSGENed (the one that says there's no CP/M on the disk), copied from disks that it formatted.
 *
 * @param source where the templates come from.
 * @param sectorSize the sector size of the format: 256 or 512.
 * @return the sector, or undefined if we have none for that size, in which case the caller should leave it out.
 */
export function getMontezumaNoSystemBootSector(source: DiskTemplateSource, sectorSize: number): Uint8Array | undefined {
    const key = montezumaBootSectorKey(sectorSize);
    return key === undefined ? undefined : decodeBootSectors(source, key, sectorSize)?.[0];
}

/**
 * The key in the boot-sector table for a DOS, density and model, or undefined if we don't have the DOS's own
 * boot sectors for that combination (the DOS's FORMAT was only measured at one density for some). Only LDOS's
 * depend on the model: its Model I double-density sectors are the Model I's code, with the step rate that
 * FORMAT offered by default under FDUBL.
 */
function bootSectorKey(dos: TrsdosFormatDos, density: Density, model: 1 | 3 | 4 | undefined): string | undefined {
    switch (dos) {
        case TrsdosFormatDos.TRSDOS_2_3:
            return density === Density.SINGLE ? "trsdos-2.3" : undefined;
        case TrsdosFormatDos.TRSDOS_1_3:
            return density === Density.DOUBLE ? "trsdos-1.3" : undefined;
        case TrsdosFormatDos.LDOS_5_3:
            if (density === Density.SINGLE) {
                return "ldos-5.3-single";
            }
            return model === 1 ? "ldos-5.3-double-model1" : "ldos-5.3-double";
        case TrsdosFormatDos.TRSDOS_6_2:
            return density === Density.DOUBLE ? "trsdos-6.2" : undefined;
        case TrsdosFormatDos.LSDOS_6_3:
            return density === Density.DOUBLE ? "lsdos-6.3" : undefined;
        default:
            assertNever(dos);
    }
}

/**
 * The boot sectors that a DOS's FORMAT writes on a data disk, copied from disks that it formatted.
 *
 * @param source where the templates come from.
 * @param dos the DOS.
 * @param density the disk's density.
 * @param model the TRS-80 the disk is for, if the user said: LDOS's double-density sectors differ on the Model I.
 * @return the sectors in the order that {@link TrsdosFormatOptions.bootSectors} takes them, or undefined
 * if we have none for that DOS and density, in which case the caller should leave that option out.
 */
export function getDataDiskBootSectors(source: DiskTemplateSource, dos: TrsdosFormatDos, density: Density,
                                       model: 1 | 3 | 4 | undefined): Uint8Array[] | undefined {

    const key = bootSectorKey(dos, density, model);
    return key === undefined ? undefined : decodeBootSectors(source, key);
}

/**
 * The key in the boot-sector table for a DOS's hard disk data partition, or undefined if we have none
 * for it. LDOS 5.3 has one for the Model I and one for the Model III (which also serves the Model 4).
 */
function hardDiskBootSectorKey(dos: TrsdosFormatDos, model: 1 | 3 | 4 | undefined): string | undefined {
    switch (dos) {
        case TrsdosFormatDos.LDOS_5_3:
            return model === 1 ? "ldos-5.3-hard-model1" : "ldos-5.3-hard-model3";
        case TrsdosFormatDos.LSDOS_6_3:
            return "lsdos-6.3-hard";
        case TrsdosFormatDos.TRSDOS_2_3:
        case TrsdosFormatDos.TRSDOS_1_3:
        case TrsdosFormatDos.TRSDOS_6_2:
            return undefined;
        default:
            assertNever(dos);
    }
}

/**
 * The boot sectors that a DOS's hard disk FORMAT writes at the start of a data partition, copied from
 * partitions that it formatted.
 *
 * @param source where the templates come from.
 * @param dos the DOS.
 * @param model the TRS-80 model the user asked for, or undefined if they didn't say. Only LDOS 5.3 has
 * sectors for more than one: the Model I's for model 1, and the Model III's for anything else.
 * @return the two sectors in the order that {@link LdosPartitionOptions.bootSectors} takes them, or undefined
 * if we have none for that DOS, in which case the caller should leave that option out.
 */
export function getHardDiskBootSectors(source: DiskTemplateSource, dos: TrsdosFormatDos,
                                       model: 1 | 3 | 4 | undefined): Uint8Array[] | undefined {

    const key = hardDiskBootSectorKey(dos, model);
    return key === undefined ? undefined : decodeBootSectors(source, key);
}

/**
 * Get the hard disk driver and CONFIG/SYS that go with a system disk.
 *
 * @param source where the templates come from.
 * @param template the system disk.
 * @throws DiskError if this build has none for it.
 */
export function getHardDiskSystem(source: DiskTemplateSource, template: SystemDiskTemplate): HardDiskSystem {
    const system = source.hardDiskSystem(template.name);
    if (system === undefined) {
        throw new DiskError("There's no hard disk driver for the " + describeSystemDiskTemplate(template));
    }
    return {
        driverName: system.driverName,
        driver: decodeHex(system.driver),
        config: decodeHex(system.config),
    };
}

/**
 * Decode a string of hex digit pairs, such as "00ff10", into bytes.
 *
 * @throws Error if the string has an odd length or a character that isn't a hex digit.
 */
function decodeHex(hex: string): Uint8Array {
    if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
        throw new Error("Invalid hex string in a template");
    }
    const bytes = new Uint8Array(hex.length/2);
    for (let i = 0; i < bytes.length; i++) {
        bytes[i] = parseInt(hex.substring(i*2, i*2 + 2), 16);
    }
    return bytes;
}

/**
 * Decode the boot sectors stored under a key.
 *
 * @param source where the templates come from.
 * @param key the name of the boot sectors.
 * @param sectorSize the size of each sector in bytes (default 256, as the TRSDOS-family DOSes' are).
 * @return the sectors, or undefined if the key isn't in this build.
 */
function decodeBootSectors(source: DiskTemplateSource, key: string,
                           sectorSize: number = BYTES_PER_SECTOR): Uint8Array[] | undefined {
    const hexStrings = source.bootSectorsHex(key);
    if (hexStrings === undefined) {
        return undefined;
    }

    return hexStrings.map(hex => {
        const bootSector = decodeHex(hex);
        if (bootSector.length !== sectorSize) {
            throw new Error("Boot sector " + key + " is " + bootSector.length + " bytes");
        }
        return bootSector;
    });
}
