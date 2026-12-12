import {assertNever} from "z80-base";
import {DosVersion} from "./DosName.js";
import {type HexPattern, matchesHexPattern, parseHexPattern} from "./DiskUtils.js";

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
    // Kim Watt's SuperMOVE (1982), which copies a disk's files to the user's DOS disk. It's in ordinary /SYS files.
    SUPERMOVE,
    // Kim Watt's File Transfer Utility (1981-82), which does the same from the boot track and the cylinders after it,
    // or from XFER1/SYS and XFER3/SYS in its LDOS edition.
    KIM_WATT_FILE_TRANSFER,
    // One of Kim Watt's boot sectors, found by its opening, with no sign-on to say which program it starts.
    KIM_WATT_BOOT,
    // David Goben's ZIPCOPY (1991), in ZIPCOPY/SYS, which copies the disk's files to the user's DOS disk. The
    // loader's name carries its version.
    ZIPCOPY,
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
        case BootLoader.SUPERMOVE:
            return "SuperMOVE";
        case BootLoader.KIM_WATT_FILE_TRANSFER:
            return "Kim Watt's File Transfer Utility";
        case BootLoader.KIM_WATT_BOOT:
            return "Kim Watt's boot loader";
        case BootLoader.ZIPCOPY:
            return "ZIPCOPY";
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
     * say. Of the loaders we know, only ZIPCOPY gives one, in its sign-on.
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
    // Kim Watt's four boot sectors (Ira, #179), newest to oldest. The last is also on Make-80 and on game disks,
    // so it names no transfer program by itself.
    {loader: BootLoader.KIM_WATT_BOOT, prefix: "00 FE xx CD C9 01 11 xx xx 2E FF D9 CD 51 42 3D 28 23 3D 28 10 FE 1E D2"},
    {loader: BootLoader.KIM_WATT_BOOT, prefix: "00 FE xx CD F6 42 2E FF D9 CD 4E 42 3D 28 23 3D 28 10 FE 1E D2"},
    {loader: BootLoader.KIM_WATT_BOOT, prefix: "00 FE xx F3 11 00 01 2E FF D9 CD 51 42 FE 01 28 24 FE 02 28 10 FE"},
    {loader: BootLoader.KIM_WATT_BOOT, prefix: "00 FE xx 31 00 42 21 43 42 CD C9 01 01 FF 4D 11 05 00 D9 18 45"},
];

/**
 * The boot loader prefixes parsed, with undefined for each byte to ignore.
 */
const BOOT_LOADER_PREFIXES: readonly {loader: BootLoader, pattern: HexPattern}[] =
    BOOT_LOADER_PREFIX_SOURCES.map(({loader, prefix}) => ({loader, pattern: parseHexPattern(prefix)}));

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
 * every DOS's own boot sector). Kim Watt's boot sectors give only {@link BootLoader.KIM_WATT_BOOT}; the
 * program they start is found by {@link findSystemFileBootLoader} and {@link textSignsOnKimWattFileTransfer}.
 *
 * FreHD's loader is found by its handshake anywhere in the sector. When `LD A,n` (3E nn) comes
 * right before it, n is the model that the loader sends to the FreHD.
 *
 * @param sector the boot sector's contents.
 */
export function matchBootLoader(sector: Uint8Array): BootLoaderName | undefined {
    for (const {loader, pattern} of BOOT_LOADER_PREFIXES) {
        if (matchesHexPattern(sector, pattern)) {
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

/**
 * SuperMOVE's sign-on, in its system files (PMOVE1/SYS, SMOVE1/SYS, PMOVE3/SYS, and SMOVE3/SYS). It
 * names no DOS of its own, but its notes list the DOSes that can read the disk. See "Boot loaders" in
 * FLOPPY_FORMATS.md.
 */
const SUPERMOVE_SIGN_ON = /SuperMOVE - Mod I{1,3} Transfer Utility/;

/**
 * Kim Watt's LDOS File Transfer Utility's sign-on, in XFER1/SYS and XFER3/SYS.
 */
const LDOS_FILE_TRANSFER_SIGN_ON = /LDOS File Transfer Utility {1,4}\*\* {1,4}by Kim Watt/;

/**
 * David Goben's ZIPCOPY sign-on, in ZIPCOPY/SYS, with its version in the first group. Its notes list the DOSes
 * that can read the disk ("such as MULTIDOS, DOSPLUS, LDOS, and LS-DOS 6"), which must not name the disk's DOS.
 * See "Boot loaders" in FLOPPY_FORMATS.md.
 */
const ZIPCOPY_SIGN_ON = /ZIPCOPY (\d\.\d+) -.{0,40}Disk File Transfer Utility/;

/**
 * Find a transfer program (Kim Watt's SuperMOVE or File Transfer Utility, or ZIPCOPY) from the text of a disk's
 * system files, or undefined if none of them signs on as one. SuperMOVE is checked first, then the File Transfer
 * Utility's LDOS edition, then ZIPCOPY.
 *
 * @param texts the text of each system file, in whatever forms (as loaded, as stored) are worth searching.
 */
export function findSystemFileBootLoader(texts: readonly string[]): BootLoaderName | undefined {
    if (texts.some(text => SUPERMOVE_SIGN_ON.test(text))) {
        return makeBootLoaderName(BootLoader.SUPERMOVE);
    }
    if (texts.some(text => LDOS_FILE_TRANSFER_SIGN_ON.test(text))) {
        return makeBootLoaderName(BootLoader.KIM_WATT_FILE_TRANSFER);
    }
    for (const text of texts) {
        const match = ZIPCOPY_SIGN_ON.exec(text);
        if (match !== null) {
            return makeBootLoaderName(BootLoader.ZIPCOPY, match[1]);
        }
    }

    return undefined;
}

/**
 * Whether the text of one cylinder carries the File Transfer Utility's sign-on: both "FILE TRANSFER
 * UTILITY" (which also finds "File Transfer Utility III") and "Kim Wa", the start of "by Kim Watt", in any
 * case, with bit 7 of every character ignored. The two are matched separately, since a sign-on can be split
 * across sectors whose order isn't the text's, and the second stops at "Kim Wa" because the split can fall
 * inside the name, or be after "by" with control characters between. See "Boot loaders" in FLOPPY_FORMATS.md.
 *
 * @param cylinderText the cylinder's bytes as one character each.
 */
export function textSignsOnKimWattFileTransfer(cylinderText: string): boolean {
    let stripped = "";
    for (let i = 0; i < cylinderText.length; i++) {
        stripped += String.fromCharCode(cylinderText.charCodeAt(i) & 0x7F);
    }
    const lower = stripped.toLowerCase();

    return lower.includes("file transfer utility") && lower.includes("kim wa");
}
