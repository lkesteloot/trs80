import {assertNever} from "z80-base";
import {DosVersion} from "./DosName.js";

/**
 * A program that a disk's boot sector starts, when that program isn't the DOS that laid out the
 * disk. It's separate from the DOS name ({@link Trsdos.dosName}): a FreHD boot floppy is an LDOS
 * 5.3 disk whose boot sector loads FREHD.ROM. See "Boot loaders" in FLOPPY_FORMATS.md.
 */
export enum BootLoader {
    // FreHD's boot floppy, which loads FREHD.ROM from the FreHD's SD card.
    FREHD,
    // Big Five Software's BFLOADER, which boots a game.
    BFLOADER,
}

/**
 * The loader's name for showing to the user, such as "FreHD".
 */
export function bootLoaderToString(loader: BootLoader): string {
    switch (loader) {
        case BootLoader.FREHD:
            return "FreHD";
        case BootLoader.BFLOADER:
            return "Big Five BFLOADER";
        default:
            assertNever(loader);
    }
}

/**
 * The boot loader that a disk has, and its releases if the disk says which.
 */
export interface BootLoaderName {
    /**
     * Which loader.
     */
    readonly loader: BootLoader;

    /**
     * The releases of the loader that the disk could be from, as decoded. Empty if the disk doesn't
     * say, as for both loaders that we know so far.
     */
    readonly versions: readonly DosVersion[];

    /**
     * The model byte that FreHD's loader sends to the FreHD (1, 3, 4, or 5 for the Model 4P), if the
     * disk has one. Only for {@link BootLoader.FREHD}.
     */
    readonly model?: number | undefined;
}

/**
 * Make a boot loader name.
 *
 * @param loader the loader.
 * @param versions the releases that the disk could be from, as decoded. None if it doesn't say.
 */
export function makeBootLoaderName(loader: BootLoader, ...versions: string[]): BootLoaderName {
    return {loader, versions: versions.map(text => new DosVersion(text))};
}

/**
 * The loader's name and version for showing to the user, such as "FreHD".
 */
export function bootLoaderNameToString(name: BootLoaderName): string {
    const parts = [bootLoaderToString(name.loader), ...name.versions.map(version => version.text)];
    return parts.join(" ");
}

/**
 * Boot sector openings of the loaders that are found by their first bytes, as space-separated hex
 * bytes with "xx" for a byte to ignore (the directory cylinder, as in the DOS table in Trsdos.ts).
 */
const BOOT_LOADER_PREFIX_SOURCES: readonly {loader: BootLoader, prefix: string}[] = [
    // Big Five's game loader, on game disks with no DOS.
    {loader: BootLoader.BFLOADER, prefix: "00 FE xx 31 FC 41 CD C9 01 F3 21 EC 37 36 D0 CD A5 42"},
];

/**
 * The boot loader prefixes parsed, with undefined for each byte to ignore.
 */
const BOOT_LOADER_PREFIXES: readonly {loader: BootLoader, bytes: (number | undefined)[]}[] =
    BOOT_LOADER_PREFIX_SOURCES.map(({loader, prefix}) => ({
        loader,
        bytes: prefix.split(" ").map(b => b === "xx" ? undefined : parseInt(b, 16)),
    }));

/**
 * FreHD's handshake: `OUT (C5h),A` (the model byte, or a command), `IN A,(C4h)`, and `CP FEh`. See
 * "Boot loaders" in FLOPPY_FORMATS.md.
 */
const FREHD_HANDSHAKE = [0xD3, 0xC5, 0xDB, 0xC4, 0xFE, 0xFE];

/**
 * Find the offset of FreHD's handshake in a sector, or undefined if it's not there.
 */
function findFrehdHandshake(sector: Uint8Array): number | undefined {
    for (let offset = 0; offset + FREHD_HANDSHAKE.length <= sector.length; offset++) {
        if (FREHD_HANDSHAKE.every((b, i) => sector[offset + i] === b)) {
            return offset;
        }
    }

    return undefined;
}

/**
 * Find the boot loader that a boot sector starts, or undefined if it's not one we know (including
 * every DOS's own boot sector).
 *
 * FreHD's loader is found by its handshake anywhere in the sector. When `LD A,n` (3E nn) comes
 * right before it, n is the model that the loader sends to the FreHD.
 *
 * @param sector the boot sector's contents.
 */
export function matchBootLoader(sector: Uint8Array): BootLoaderName | undefined {
    for (const {loader, bytes} of BOOT_LOADER_PREFIXES) {
        if (bytes.every((b, i) => b === undefined || sector[i] === b)) {
            return makeBootLoaderName(loader);
        }
    }

    const handshakeOffset = findFrehdHandshake(sector);
    if (handshakeOffset !== undefined) {
        const hasModel = handshakeOffset >= 2 && sector[handshakeOffset - 2] === 0x3E;
        const model = hasModel ? sector[handshakeOffset - 1] : undefined;
        return {...makeBootLoaderName(BootLoader.FREHD), model};
    }

    return undefined;
}
