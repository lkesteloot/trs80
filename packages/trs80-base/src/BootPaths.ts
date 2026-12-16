/**
 * What each model's ROM finds when it boots a floppy. See "Boot paths" in FLOPPY_FORMATS.md.
 *
 * The Model I's ROM reads cylinder 0, sector 0 in single density into 4200h and jumps there. The Model III's (and
 * a Model 4's in Model III mode) reads cylinder 0, sector 1 in double density into 4300h and jumps there. A dual-boot
 * disk carries both: a cylinder 0 with a single-density sector 0 and a double-density sector 1, each holding a loader
 * for its own machine. That's a fact about the bytes. It isn't proof that the disk boots and runs on both machines:
 * some disks carry both sectors and still fail on one machine.
 */

import {assertNever} from "z80-base";
import {Density, type FloppyDisk, SectorPosition} from "./FloppyDisk.js";

/**
 * What a boot sector holds.
 */
export enum BootPathKind {
    // Code that reads the disk or a hard disk: it uses the Model I's memory-mapped controller (37E0h-37EFh), or
    // the Model III's controller ports (F0h-F4h), or a hard disk's ports (C0h-CFh).
    LOADER,
    // Something else: a message such as "NO SYSTEM" or "This diskette is for the Model 4", or code that never
    // reads anything.
    MESSAGE,
    // One or two byte values repeated: FORMAT's filler.
    FILL,
}

/**
 * The word for the kind, as "info" and the JSON give it.
 */
export function bootPathKindToString(kind: BootPathKind): string {
    switch (kind) {
        case BootPathKind.LOADER: return "loader";
        case BootPathKind.MESSAGE: return "message";
        case BootPathKind.FILL: return "fill";
        default: assertNever(kind);
    }
}

/**
 * The sector that one model's ROM boots.
 */
export interface BootPath {
    // The model whose ROM reads it.
    readonly model: 1 | 3;
    // The sector number on cylinder 0, side 0.
    readonly sector: number;
    // The density it's read in.
    readonly density: Density;
    // What it holds.
    readonly kind: BootPathKind;
}

/**
 * The boot sectors that each model's ROM finds, or undefined where the disk has no such sector.
 */
export interface BootPaths {
    readonly modelI: BootPath | undefined;
    readonly modelIII: BootPath | undefined;
}

/**
 * Whether the bytes are FORMAT's filler: at most two distinct values.
 */
function isFill(data: Uint8Array): boolean {
    return new Set(data).size <= 2;
}

/**
 * Whether the code addresses the Model I's memory-mapped floppy controller, 37E0h to 37EFh, as a little-endian
 * address (LD A,(37ECh), LD HL,37ECh and the like). A false positive needs those two bytes in a message.
 */
function addressesModelIController(data: Uint8Array): boolean {
    for (let i = 0; i + 1 < data.length; i++) {
        if (data[i + 1] === 0x37 && data[i] >= 0xE0 && data[i] <= 0xEF) {
            return true;
        }
    }
    return false;
}

/**
 * Whether the code uses one of the ports in the range: OUT (n),A, IN A,(n), or LD C,n for the IN r,(C), OUT (C),r
 * and block I/O instructions.
 */
function usesPortInRange(data: Uint8Array, first: number, last: number): boolean {
    for (let i = 0; i + 1 < data.length; i++) {
        const opcode = data[i];
        const port = data[i + 1];
        if ((opcode === 0xD3 || opcode === 0xDB || opcode === 0x0E) && port >= first && port <= last) {
            return true;
        }
    }
    return false;
}

/**
 * What a boot sector for the model holds.
 */
export function classifyBootSector(data: Uint8Array, model: 1 | 3): BootPathKind {
    if (isFill(data)) {
        return BootPathKind.FILL;
    }
    // Both models' loaders may go to a hard disk instead (the FreHD boot floppies do).
    const readsHardDisk = usesPortInRange(data, 0xC0, 0xCF);
    const readsFloppy = model === 1 ? addressesModelIController(data) : usesPortInRange(data, 0xF0, 0xF4);
    return readsFloppy || readsHardDisk ? BootPathKind.LOADER : BootPathKind.MESSAGE;
}

/**
 * The model's boot sector, if the disk has it in that model's density.
 */
function findBootPath(disk: FloppyDisk, model: 1 | 3, sector: number, density: Density): BootPath | undefined {
    const sectorData = disk.readSector(SectorPosition.make(0, 0, sector), density);
    // A format that keeps one sector per position returns the one it has, whatever its density.
    if (sectorData === undefined || sectorData.density !== density) {
        return undefined;
    }
    return {model, sector, density, kind: classifyBootSector(sectorData.data, model)};
}

/**
 * The boot sectors that the Model I's and the Model III's ROMs find on the disk.
 */
export function findBootPaths(disk: FloppyDisk): BootPaths {
    return {
        modelI: findBootPath(disk, 1, 0, Density.SINGLE),
        modelIII: findBootPath(disk, 3, 1, Density.DOUBLE),
    };
}

/**
 * The models whose boot sector is a loader, in order. Both, for a disk built to boot on either machine.
 */
export function bootPathModels(paths: BootPaths): (1 | 3)[] {
    return [paths.modelI, paths.modelIII]
        .filter((path): path is BootPath => path !== undefined && path.kind === BootPathKind.LOADER)
        .map(path => path.model);
}

/**
 * One line for "info", such as "Model I: loader; Model III: loader", with an entry for each model whose ROM finds a
 * boot sector, or undefined if neither does.
 */
export function describeBootPaths(paths: BootPaths): string | undefined {
    const parts = [paths.modelI, paths.modelIII]
        .filter((path): path is BootPath => path !== undefined)
        .map(path => (path.model === 1 ? "Model I" : "Model III") + ": " + bootPathKindToString(path.kind));
    return parts.length === 0 ? undefined : parts.join("; ");
}
