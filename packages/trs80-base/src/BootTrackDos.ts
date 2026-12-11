/**
 * Percom disks that we can name from their boot track but whose directory we can't read. See "Percom MicroDOS"
 * in FLOPPY_FORMATS.md.
 */

import {assertNever} from "z80-base";
import {bytesToText} from "./DiskUtils.js";
import type {FloppyFileContents} from "./FileDamage.js";
import {Density, FloppyDisk, SectorPosition} from "./FloppyDisk.js";
import type {FloppyDirEntry, FloppyFileSystem} from "./FloppyFileSystem.js";
import {findMicroDosName} from "./MicroDos.js";

/**
 * A DOS that we recognize only by its boot track.
 */
export enum BootTrackDosKind {
    // Percom MicroDOS on a disk with no MicroDOS directory: a turnkey disk (programs at fixed sectors), or one
    // whose directory is in another format.
    PERCOM_MICRODOS,
    // Percom OS/80 III, whose BASIC loads files by absolute sector.
    PERCOM_OS_80_III,
}

/**
 * A readable name for the kind, such as "Percom MicroDOS", without a version.
 */
export function bootTrackDosKindToString(kind: BootTrackDosKind): string {
    switch (kind) {
        case BootTrackDosKind.PERCOM_MICRODOS: return "Percom MicroDOS";
        case BootTrackDosKind.PERCOM_OS_80_III: return "Percom OS/80 III";
        default: assertNever(kind);
    }
}

/**
 * What identifies one kind of DOS.
 */
interface BootTrackDosSpec {
    readonly kind: BootTrackDosKind;
    // Where the boot sector is: cylinder 0, side 0, and this sector.
    readonly bootSector: number;
    // The first bytes of the boot sector.
    readonly prefix: readonly number[];
    // The geometry that the DOS requires.
    readonly sectorsPerTrack: number;
    readonly density: Density;
    // The TRS-80 model that the DOS runs on.
    readonly model: 1 | 3;
    // Sides that the DOS uses, for the report.
    readonly sideCount: number;
}

// The known kinds, tried in order. See "Boot sector code by DOS" in FLOPPY_FORMATS.md.
const SPECS: readonly BootTrackDosSpec[] = [
    {
        kind: BootTrackDosKind.PERCOM_MICRODOS,
        bootSector: 0,
        prefix: [0xFE, 0x00, 0x31, 0xFC, 0x41, 0xCD, 0xC9, 0x01, 0x01, 0x00, 0x43, 0x11, 0xEC, 0x37],
        sectorsPerTrack: 10,
        density: Density.SINGLE,
        model: 1,
        sideCount: 1,
    },
    {
        kind: BootTrackDosKind.PERCOM_OS_80_III,
        bootSector: 1,
        prefix: [0xFE, 0x00, 0x3E, 0xD0, 0xD3, 0xF0, 0x3E, 0xC3, 0x32, 0x49, 0x40, 0x21, 0x7C, 0x43],
        sectorsPerTrack: 18,
        density: Density.DOUBLE,
        model: 3,
        sideCount: 1,
    },
];

// The DOS's banner on cylinder 1, side 0, sector 0, which gives the DOS's version, not the system disk menu's.
const OS_80_III_BANNER = /Percom OS\/80 III Version (\d\.\d+)\r/;

/**
 * A disk whose DOS we know from its boot track alone. The disk has no directory that we can read (OS-80 III's BASIC
 * loads files by absolute sector, turnkey MicroDOS disks keep programs at fixed sectors, and revisions of MicroDOS
 * may keep a directory in a format of their own), so it has no files. It exists so that the DOS gets a name.
 */
export class BootTrackDos implements FloppyFileSystem {
    public readonly disk: FloppyDisk;
    public readonly kind: BootTrackDosKind;
    public readonly nameAndVersion: string;
    // The TRS-80 model that the DOS runs on.
    public readonly model: 1 | 3;
    // Sides that the DOS uses.
    public readonly sideCount: number;
    // Sectors on each track.
    public readonly sectorsPerTrack: number;

    /**
     * @param disk the floppy.
     * @param kind which DOS.
     * @param nameAndVersion the DOS's name, with its version if we found one.
     * @param model the TRS-80 model that the DOS runs on.
     * @param sideCount sides that the DOS uses.
     * @param sectorsPerTrack sectors on each track.
     */
    constructor(disk: FloppyDisk, kind: BootTrackDosKind, nameAndVersion: string, model: 1 | 3, sideCount: number,
                sectorsPerTrack: number) {

        this.disk = disk;
        this.kind = kind;
        this.nameAndVersion = nameAndVersion;
        this.model = model;
        this.sideCount = sideCount;
        this.sectorsPerTrack = sectorsPerTrack;
    }

    /**
     * There are no files that we can read.
     */
    public getDirEntries(_includeSystemFiles: boolean): FloppyDirEntry[] {
        return [];
    }

    /**
     * Always throws: this file system has no entries to pass.
     */
    public getFileSectorPositions(_dirEntry: FloppyDirEntry): SectorPosition[] {
        throw new Error(this.nameAndVersion + " has no files that we can read");
    }

    /**
     * Always throws: this file system has no entries to pass.
     */
    public readFile(_dirEntry: FloppyDirEntry): Uint8Array {
        throw new Error(this.nameAndVersion + " has no files that we can read");
    }

    /**
     * Always throws: this file system has no entries to pass.
     */
    public readFileWithDamage(_dirEntry: FloppyDirEntry): FloppyFileContents {
        throw new Error(this.nameAndVersion + " has no files that we can read");
    }
}

/**
 * Whether the bytes start with the prefix.
 */
function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
    return bytes.length >= prefix.length && prefix.every((b, i) => bytes[i] === b);
}

/**
 * The name and version of the DOS of this kind on the disk, with just the name if the disk doesn't give a version.
 */
function findName(disk: FloppyDisk, kind: BootTrackDosKind): string {
    switch (kind) {
        case BootTrackDosKind.PERCOM_MICRODOS:
            return findMicroDosName(disk);

        case BootTrackDosKind.PERCOM_OS_80_III: {
            const name = bootTrackDosKindToString(kind);
            const sector = disk.readSector(SectorPosition.make(1, 0, 0));
            const match = sector === undefined ? null : bytesToText(sector.data).match(OS_80_III_BANNER);
            return match === null ? name : name + " " + match[1];
        }

        default:
            assertNever(kind);
    }
}

/**
 * Recognize a DOS from its boot track, or return undefined if it isn't one we know. This is strict, because it runs
 * on every floppy that nothing else recognized: the geometry must fit the DOS, and the boot sector must start with
 * the DOS's code.
 */
export function decodeBootTrackDos(disk: FloppyDisk): BootTrackDos | undefined {
    const geometry = disk.getGeometry();
    for (const spec of SPECS) {
        if (geometry.modalDataSectorSpan !== spec.sectorsPerTrack || geometry.modalDataDensity !== spec.density) {
            continue;
        }
        const sector = disk.readSector(SectorPosition.make(0, 0, spec.bootSector));
        if (sector === undefined || !startsWith(sector.data, spec.prefix)) {
            continue;
        }
        return new BootTrackDos(disk, spec.kind, findName(disk, spec.kind), spec.model, spec.sideCount,
            spec.sectorsPerTrack);
    }

    return undefined;
}
