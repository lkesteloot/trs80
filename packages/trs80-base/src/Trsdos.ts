/**
 * Classes for handling TRSDOS diskettes.
 *
 * http://www.trs-80.com/wordpress/zaps-patches-pokes-tips/zaps-and-patches/#guidedtour
 * http://www.manmrk.net/tutorials/TRS80/Software/ldos/trs80/doc/prgguide.pdf
 * https://www.tim-mann.org/trs80/doc/ld51man3.pdf
 */

import {concatByteArrays} from "teamten-ts-utils";
import {BYTES_PER_SECTOR, Density, SectorPosition, TrackPosition} from "./FloppyDisk.js";
import {CachedDiskVolume} from "./CachedDiskVolume.js";
import type {DiskVolume, VolumeGeometry} from "./DiskVolume.js";
import {assertNever, toHexByte, word} from "z80-base";
import {TRS80_BASE_LOGGER} from "z80-logger";
import {FileDamage, type FloppyFileContents} from "./FileDamage.js";
import {CmdLoadBlockChunk, decodeCmdProgram} from "./CmdProgram.js";
import type {FloppyDirEntry, FloppyFileSystem} from "./FloppyFileSystem.js";
import {bytesToText, type DosBanner, findDosBanner, type HexPattern, matchesHexPattern, parseHexPattern} from "./DiskUtils.js";
import {DosFamily, type DosName, dosNameToString, isNewdos80Line, isNewdosBeforeNewdos80, isTrsdos6Line,
    isUnknownDosName, makeDosName, UNKNOWN_DOS_NAME} from "./DosName.js";
import {ruleSetForDisk, TrsdosRuleSet} from "./TrsdosRuleSet.js";
import {
    BootLoader, type BootLoaderName, findSystemFileBootLoader, makeBootLoaderName, matchBootLoader,
    textSignsOnKimWattFileTransfer,
} from "./BootLoader.js";
import type {AllocatedExtent} from "./TrsdosAllocator.js";
import {type PdriveHardDiskSlot, type PdriveSettings, PdriveSource, readPdriveTable} from "./Pdrive.js";
import {DatePrecision} from "./DatePrecision.js";

// Copyright in the last 16 bytes of each directory sector, for Model III TRSDOS.
const EXPECTED_TANDY = "(c) 1980 Tandy";

// Whether to check that the Tandy string appears in at least some directory sectors.
const CHECK_EXPECTED_TANDY = true;

// Password value that means "no password".
const NO_PASSWORD = 0xEF5C;

// Password value for "PASSWORD".
const PASSWORD = 0xD38F;

/**
 * The boot sector that one major version of Kim Watt's Super Utility+ writes on a disk that it
 * formats, from byte 3 (after the 00 FE that the directory cylinder follows) through the end of its
 * message. Super Utility+ also writes its own version at GAT byte 0xCB. See "Super Utility+" in
 * FLOPPY_FORMATS.md.
 */
interface SuperUtilityBootSector {
    // The major version, which is the high digit of the version at 0xCB.
    readonly major: number;
    // The boot code, which prints the message and halts.
    readonly code: readonly number[];
    // The message that the code prints.
    readonly message: string;
}

/**
 * The boot sectors of Super Utility+ 2.x and 3.x.
 */
const SUPER_UTILITY_BOOT_SECTORS: readonly SuperUtilityBootSector[] = [
    {
        major: 2,
        code: [0x21, 0x14, 0x42, 0x7E, 0x23, 0xB7, 0x28, 0x05, 0xCD, 0x33, 0x00, 0x18, 0xF6, 0xCD, 0x40, 0x00,
            0x76, 0x1C, 0x1F, 0x17],
        message: "NOT A SYSTEM DISK. ",
    },
    {
        major: 3,
        code: [0xCD, 0x0B, 0x00, 0x11, 0x13, 0x00, 0x19, 0x7E, 0x23, 0xFE, 0x00, 0x28, 0x05, 0xCD, 0x33, 0x00,
            0x18, 0xF5, 0xCD, 0x40, 0x00, 0xC7, 0x1C, 0x1F],
        message: "Not A System Disk:",
    },
];

// Names (in upper case) of the files that hold the boot track, in the DOSes that have one.
// MultiDOS 1.x calls it DOS/SYS, and 1.7 to 6.20 SYSRES/SYS (some 1.7 disks RESIDENT/SYS, as MultiDOS II does).
const BOOT_FILENAMES = new Set(["BOOT/SYS", "DOS/SYS", "RESIDENT/SYS", "SYSRES/SYS"]);

/**
 * A banner in a system disk's system files, and which of their texts to search for it.
 */
interface SystemFileBanner extends DosBanner<DosName> {
    // Only search system files with names that match this.
    readonly file?: RegExp;
    // Search the whole file, not just the bytes its load records load, and the sectors where
    // MultiDOS keeps its resident outside its files.
    readonly raw?: boolean;
}

/**
 * "MULTIDOS" as a word of its own, and not in a list of DOSes. Not the MULTIDOSMULTIDOS... fill that
 * MultiDOS's FORMAT leaves in unused sectors (other DOSes' disks keep it, so it says nothing), and not a
 * program's or publisher's note that a disk can be read "by LDOS, MULTIDOS, AND DOSPLUS" or "by any DOS ...
 * such as MULTIDOS, DOSPLUS, LDOS", which disks that no MultiDOS made carry in their system files and boot
 * tracks (file-transfer programs' notes). See "MultiDOS, Z'DOS and Esoteric" in FLOPPY_FORMATS.md.
 */
const MULTIDOS_WORD = new RegExp(
    "(?<!\\b(?:LDOS|TRSDOS|LS-DOS|DOSPLUS|NEWDOS(?:/80)?)\\b[^.\\n]{0,24})" +
    "\\bMULTIDOS\\b" +
    "(?![^.\\n]{0,24}\\b(?:LDOS|TRSDOS|LS-DOS|DOSPLUS|NEWDOS)\\b)");

/**
 * One text that a system file holds (see Trsdos.getSystemFileTexts()).
 */
interface SystemFileText {
    /**
     * The file's name, such as "SYS0/SYS".
     */
    readonly filename: string;

    /**
     * The text, one character per byte.
     */
    readonly text: string;

    /**
     * Whether the text is the file as stored, rather than the bytes that it loads.
     */
    readonly raw: boolean;
}

/**
 * Banners that system disks' system files carry, each turned into a DOS name. See
 * "Identifying the DOS" in FLOPPY_FORMATS.md.
 */
const SYSTEM_BANNERS: readonly SystemFileBanner[] = [
    // LazyDos is MultiDOS 1.6 with commands taken out, and its files still say MULTIDOS and Cosmopolitan, so its
    // own prompt must come before MultiDOS's banners. The prompt is in the resident, below the directory. See
    // "LazyDos" in FLOPPY_FORMATS.md.
    {pattern: /\bLazydos ready\b/, name: () => makeDosName(DosFamily.LAZYDOS), raw: true},
    // V. B. Hester's MultiDOS and Esoteric, and Cosmopolitan Electronics's Z'DOS, draw their names
    // in graphics characters next to "Model III, Version 1.6" and the like; see "MultiDOS, Z'DOS
    // and Esoteric" in FLOPPY_FORMATS.md. Esoteric's says no model, and its resident file is
    // ESORES/SYS. Hard disk editions add "HD" (in XSYSRES/SYS and XESORES/SYS); a floppy boots
    // the other one. Before MultiDOS 1.7, the resident file (DOS/SYS) is a short CMD loader
    // followed by the resident itself, past the transfer address, so search all of it.
    {pattern: /Version (?!\d\.\d+\w*HD)(\d\.\d+[A-Za-z]*)/, name: m => makeDosName(DosFamily.ESOTERIC, m[1]), file: /^ESORES\/SYS$/i},
    {pattern: /\btm\W{1,4}MODEL\W+(?:I{1,3}|4),\W+VERSION\W+(?!\d\.\d+\w*HD)(\d\.\d+[A-Za-z]*)/i,
        name: m => makeDosName(DosFamily.MULTIDOS, m[1]), raw: true},
    // Z'DOS's has graphics where MultiDOS's has "tm", so it must come after MultiDOS's.
    {pattern: /MODEL[ \x80-\xBF]I{1,3},[\x80-\xBF]{1,3}VERSION[\x80-\xBF](\d\.\d+[A-Z]?)/i, name: m => makeDosName(DosFamily.Z_DOS, m[1]), raw: true},
    // MultiDOS 1.0 and 1.1 for the Model III, and the 1.6K edition.
    {pattern: /Model III, Version (\d\.\d+)/, name: m => makeDosName(DosFamily.MULTIDOS, m[1]), raw: true},
    {pattern: /Multidos (\d\.\d+[A-Z]?) \(C\)\d{4} Cosmopolitan/, name: m => makeDosName(DosFamily.MULTIDOS, m[1]), raw: true},
    {pattern: /Multidos[\x80-\xBF](\d\.\d+[A-Za-z]?)[\x80-\xBF]/, name: m => makeDosName(DosFamily.MULTIDOS, m[1]), raw: true},
    // MultiDOS 1.0-1.2 for the Model I keep their banner backwards in the boot sector, which
    // copies it to the screen from the end, so this matches the boot track reversed.
    {pattern: /Multidos(?:, [\w-]+)? Disk Operating System, (?:Model III, )?Version (\d\.\d+[A-Z]?)/,
        name: m => makeDosName(DosFamily.MULTIDOS, m[1])},
    // A MultiDOS disk whose resident we can't read (see MULTIDOS_WORD).
    {pattern: new RegExp(MULTIDOS_WORD.source + "|Cosmopolitan Electronics"),
        name: () => makeDosName(DosFamily.MULTIDOS)},
    // W. S. and D. S. Sands's extensions of NEWDOS/80 v2.0, which keep its disk format, so only
    // their system disks can be told apart. Must come before NEWDOS/80's banners, which they keep.
    {pattern: /a NewDos ?(86|90) SYSTEM disk/i, name: m => makeDosName(m[1] === "86" ? DosFamily.NEWDOS_86 : DosFamily.NEWDOS_90)},
    // There was no NEWDOS/80 1.1: a banner that says "Version 1.1" is 1.0 with DoubleZap 1.1 installed, though
    // nothing else on the disk names DoubleZap (see "Identifying the DOS" in FLOPPY_FORMATS.md).
    {pattern: /NEWDOS80[^\n]{0,60}?VERSION (\d\.\d)/i,
        name: m => makeDosName(DosFamily.NEWDOS_80, m[1] === "1.1" ? "1.0" : m[1])},
    // NEWDOS/80 v2 draws its name in graphics characters; only the rest is text. Some zap
    // levels shorten "VERSION 2.0" to "VER 2.1 Z38", "Vr2.0 Zap 82" or "V 2.0  Z 85", and the
    // German edition says "Apparat Inc." and "Vers. 2.052".
    {pattern: /APPARAT,? INC\.[\s\S]{0,60}?(?:VERSION |VER |VERS\. |Vr|V )(\d\.[\dX]\d*)/i, name: m => makeDosName(DosFamily.NEWDOS_80, m[1])},
    // Others drop "APPARAT, INC." for the zap level, as in "VERSION 2.0" then "Z=90 SD".
    {pattern: /VERSION (\d\.\d+)[\s\S]{0,60}?Z=\d+ [SD]D/, name: m => makeDosName(DosFamily.NEWDOS_80, m[1]), file: /^SYS0\/SYS$/i},
    // NEWDOS 2.2 (NEWDOS+) says it this way.
    {pattern: /NEWDOS - VERSION (\d\.\d)/, name: m => makeDosName(DosFamily.NEWDOS, m[1])},
    {pattern: /NEWDOS - DISK OPERATING SYSTEM - VER (\d\.\d)/, name: m => makeDosName(DosFamily.NEWDOS, m[1])},
    {pattern: /NEWDOS 40 TRK OPERATING SYSTEM - VER (\d\.\d)/, name: m => makeDosName(DosFamily.NEWDOS, m[1])},
    {pattern: /NEWDOS\+- DISK OPERATING SYSTEM - VER (\d\.\d)\+/, name: m => makeDosName(DosFamily.NEWDOS_PLUS, m[1])},
    // NEWDOS 2.1's second line, which a copy that calls itself "TRS-80 - DISK OPERATING SYSTEM"
    // keeps. Must come before TRSDOS's banners.
    {pattern: /DISK OPERATING SYSTEM - VER (\d\.\d)[\s\S]{1,4}THIS DOS \(BOOT, SYS0-SYS6, FORMAT\) ORIGINALLY/,
        name: m => makeDosName(DosFamily.NEWDOS, m[1])},
    {pattern: /DBLDOS - DISK OPERATING SYSTEM - VER (\d\.\d+)/, name: m => makeDosName(DosFamily.DOUBLEDOS, m[1])},
    {pattern: /VTOS - VIRTUAL TECHNOLOGY'S OPERATING SYSTEM - VER (\d\.\d(?:\.\d)?)/, name: m => makeDosName(DosFamily.VTOS, m[1])},
    {pattern: /DOSPLUS IV - Model 4 Disk Operating System - Version (\d\.\d+)/,
        name: m => makeDosName(DosFamily.DOSPLUS_IV, m[1].replace(/^(\d\.\d)0$/, "$1"))},
    {pattern: /DOS ?PLUS IV/, name: () => makeDosName(DosFamily.DOSPLUS_IV)},
    // The Model II's, by MicroPower: "DosPLUS II - Series A.00", and from A.01 "DP-II Series A.01 - Disk
    // Operation System for Mods II, ...".
    {pattern: /DosPLUS II - Series ([A-Z]\.\d+)/, name: m => makeDosName(DosFamily.DOSPLUS_II, m[1])},
    {pattern: /DP-II Series ([A-Z]\.\d+) - Disk Operation System/, name: m => makeDosName(DosFamily.DOSPLUS_II, m[1])},
    // DOSPLUS 3.5 says "3.50" but writes 0x35 at 0xCB; use the shorter form for both.
    {pattern: /DOS ?PLUS\b[^\n]{0,50}?(\d\.\d+[a-z]?(?:\.\d+)?)/, name: m => makeDosName(DosFamily.DOSPLUS, m[1].replace(/^(\d\.\d)0$/, "$1"))},
    // "VER 5.1.4", "Ver 5.1.4", "VER. 5.0.1" (the Lobo edition), and "VER 513/R".
    {pattern: /L ?D ?O ?S - [^\n]{0,60}?VER\.? ?(\d)\.?(\d)\.?(\d)/i, name: m => makeDosName(DosFamily.LDOS, `${m[1]}.${m[2]}.${m[3]}`)},
    {pattern: /LS-DOS 0?(\d)\.0?(\d)\.0?(\d)/, name: m => makeDosName(DosFamily.LS_DOS, `${m[1]}.${m[2]}.${m[3]}`)},
    {pattern: /TRSDOS 0?(6)\.0?(\d)\.0?(\d)/, name: m => makeDosName(DosFamily.TRSDOS, `${m[1]}.${m[2]}.${m[3]}`)},
    // "TRSDOS - DISK OPERATING SYSTEM - VER 2.3", "... VER 2.3B", "...   VER 2.3" (the Japanese
    // edition), and Percom's patched editions.
    {pattern: /TRSDOS - DISK OPERATING SYSTEM *-? *VER (\d\.\d[A-Z]?)/, name: m => makeDosName(DosFamily.TRSDOS, m[1])},
    {pattern: /TRSDOS \+ PERCOM PATCH PAK #\d\/\d+ +VER (\d\.\d)/, name: m => makeDosName(DosFamily.TRSDOS, m[1])},
];

/**
 * Banners in the system files of the DOSes that use Model III TRSDOS's layout, as in
 * SYSTEM_BANNERS. See "The TRSDOS 1.3 layout's DOSes" in FLOPPY_FORMATS.md.
 */
const TRSDOS13_BANNERS: readonly SystemFileBanner[] = [
    {pattern: /SUPERDOS Ver(?:sion)? (\d\.\d+)/, name: m => makeDosName(DosFamily.SUPERDOS, m[1])},
    {pattern: /PROLOGICA +\* +CP-500 +\* +DOS500 V(\d\.\d+)/, name: m => makeDosName(DosFamily.DOS500, m[1])},
    // XDOS's boot track still says TRSDOS's "version 1.3"; its BACKUP and FORMAT say "XDOS Model 3 ... Ver 1.3
    // compatible", which is the TRSDOS it matches, not a release of its own.
    {pattern: /\bXDOS Model 3\b/, name: () => makeDosName(DosFamily.XDOS)},
    {pattern: /Version (\d\.\d+)[^\n]{0,10}\d{4} Rapidynamic Software/, name: m => makeDosName(DosFamily.RAPIDOS, m[1])},
    // "TRSDOS version 1.3.2", "1.3I", "Fast Boot 40Track Version 1.3", and Model 4's "01.04.00".
    {pattern: /TRSDOS (?:Fast Boot \w+ )?version (\d+\.\d+(?:\.\d+)?[A-Z]?)/i,
        name: m => makeDosName(DosFamily.TRSDOS, m[1].replace(/^0(\d)\.0(\d)\.00$/, "$1.$2"))},
    // GRL Software's 1.5.
    {pattern: /Super Charged TRS80 Model III operating System (\d\.\d)/, name: m => makeDosName(DosFamily.TRSDOS, m[1])},
];

/**
 * The code at 0x4D00 in NEWDOS/80 2.x's SYS0/SYS that sets the top of memory, for system disks whose owner
 * wrote over the banner. 2.0 looks for the top of memory; 2.5, which keeps code of its own from 0xF900 up, sets it
 * to 0xF8FF. Each ends with an LD (nn),HL, whose address is 0x43A9 on the Model I and 0x42C9 on the Model III, and
 * the first byte of the next one. (NEWDOS/86 and /90 store it elsewhere.) See "NEWDOS/80 2.x system disks without a
 * banner" in FLOPPY_FORMATS.md.
 */
const NEWDOS_80_2_CODE: readonly SystemFileBanner[] = [
    // IM 1; LD HL,0FFFFH; LD A,(HL); CPL; LD (HL),A; CP (HL); DEC HL; JR NZ,$-5; CPL; INC HL; LD (HL),A.
    {pattern: /\xA5\xED\x56\x21\xFF\xFF\x7E\x2F\x77\xBE\x2B\x20\xF9\x2F\x23\x77\x22(?:\xA9\x43|\xC9\x42)\x22/,
        name: () => makeDosName(DosFamily.NEWDOS_80, "2.0"), file: /^SYS0\/SYS$/i},
    // IM 1; LD HL,0FF45H; LD B,0B9H; LD (HL),0; INC HL; DJNZ $-3; LD HL,0F8FFH.
    {pattern: /\xA5\xED\x56\x21\x45\xFF\x06\xB9\x36\x00\x23\x10\xFB\x21\xFF\xF8\x22(?:\xA9\x43|\xC9\x42)\x22/,
        name: () => makeDosName(DosFamily.NEWDOS_80, "2.5"), file: /^SYS0\/SYS$/i},
];

/**
 * Whether the DOS's disks can have lumps that aren't whole cylinders: NEWDOS/80's (and so NEWDOS/86's
 * and /90's), MultiDOS's (and so Z'DOS's, LazyDos's, and Esoteric's), and DoubleDOS's. A banner of another
 * DOS on such a disk isn't the DOS that wrote it.
 */
function writesPartialLumps(family: DosFamily): boolean {
    switch (family) {
        case DosFamily.NEWDOS_80:
        case DosFamily.NEWDOS_86:
        case DosFamily.NEWDOS_90:
        case DosFamily.MULTIDOS:
        case DosFamily.MULTIDOS_II:
        case DosFamily.Z_DOS:
        case DosFamily.LAZYDOS:
        case DosFamily.ESOTERIC:
        case DosFamily.DOUBLEDOS:
            return true;

        case DosFamily.UNKNOWN:
        case DosFamily.TRSDOS:
        case DosFamily.LDOS:
        case DosFamily.LS_DOS:
        case DosFamily.VTOS:
        case DosFamily.DOSPLUS:
        case DosFamily.DOSPLUS_II:
        case DosFamily.DOSPLUS_IV:
        case DosFamily.NEWDOS:
        case DosFamily.NEWDOS_PLUS:
        case DosFamily.G_DOS:
        case DosFamily.H_DOS:
        case DosFamily.ULTRADOS:
        case DosFamily.RAPIDOS:
        case DosFamily.SUPERDOS:
        case DosFamily.DOS500:
        case DosFamily.XDOS:
        case DosFamily.SUPER_UTILITY_PLUS:
            return false;

        default:
            assertNever(family);
    }
}

/**
 * Reverse the order of the characters.
 */
function reverseText(text: string): string {
    return Array.from(text).reverse().join("");
}

/**
 * Negate each character (256 minus its code), the way TRSDOS 2.x and VTOS store their banners.
 */
function negateText(text: string): string {
    let negated = "";
    for (let i = 0; i < text.length; i++) {
        negated += String.fromCharCode((256 - text.charCodeAt(i)) & 0xFF);
    }
    return negated;
}

// Rotate an 8-bit byte left, putting bit 7 into bit 0.
function rotateByteLeft(x: number): number {
    // Make integer.
    x |= 0;

    // Rotate left.
    const highBitSet = (x & 0x80) !== 0;
    return ((x << 1) | (highBitSet ? 1 : 0)) & 0xFF;
}

/**
 * Compute the number of lumps on a floppy, given the geometry and lump parameters.
 */
function computeLumpCount(geometry: VolumeGeometry, firstDataCylinder: number,
                          sectorsPerCylinder: number, sectorsPerLump: number) {

    const dataCylindersCount = geometry.cylinderCount - firstDataCylinder;
    return Math.floor(dataCylindersCount * sectorsPerCylinder / sectorsPerLump);
}

interface Evaluation {
    /**
     * Integer score for this evaluation. A higher score is better. Evaluations with negative scores
     * are disqualified completely.
     */
    score: number;
    /**
     * The reason for the score (one line).
     */
    reason: string;
}

function evaluationToString(evaluation: Evaluation): string {
    return `${evaluation.score} (${evaluation.reason})`;
}

/**
 * The 2.3 family's 16-bit hash of a blank password (eight spaces), which is what a
 * directory entry holds when the file has no password. See "Password hashes" in
 * FLOPPY_FORMATS.md for the algorithm. TRSDOS 1.3 hashes differently.
 */
export const TRSDOS_BLANK_PASSWORD_HASH = 0x4296;

/**
 * The 2.3 family's 16-bit hash of "PASSWORD", TRSDOS's default master password, which
 * is what most GATs hold.
 */
export const TRSDOS_DEFAULT_PASSWORD_HASH = 0x42E0;

/**
 * The longest password that the 2.3 family accepts.
 */
const TRSDOS_PASSWORD_LENGTH = 8;

/**
 * Hash a password the way the 2.3 family does, for the update and access passwords in a directory
 * entry and the master password in the GAT. The password is uppercased and padded with spaces to
 * eight characters (so trailing spaces don't matter), so an empty password gives {@link TRSDOS_BLANK_PASSWORD_HASH}. The algorithm is in
 * "Password hashes" in FLOPPY_FORMATS.md. (TRSDOS 1.3 hashes differently, and this doesn't do that.)
 *
 * @param password one to eight letters and digits, starting with a letter, in any case; or empty for none.
 * @returns the 16-bit hash.
 * @throws Error if the DOS wouldn't accept the password.
 */
export function hashTrsdosPassword(password: string): number {
    // Trailing spaces are the padding, so they don't count.
    const upperPassword = password.toUpperCase().replace(/ +$/, "");
    if (password.length > TRSDOS_PASSWORD_LENGTH || (upperPassword !== "" && !/^[A-Z][A-Z0-9]*$/.test(upperPassword))) {
        throw new Error(`Invalid password "${password}": a password is up to ${TRSDOS_PASSWORD_LENGTH} letters and ` +
            `digits, starting with a letter`);
    }

    const padded = upperPassword.padEnd(TRSDOS_PASSWORD_LENGTH, " ");
    let hi = 0xFF;
    let lo = 0xFF;
    for (let i = padded.length - 1; i >= 0; i--) {
        const c = padded.charCodeAt(i);
        const t = lo ^ ((lo & 7) << 5);
        const newHi = (t ^ (t >> 4) ^ c) & 0xFF;
        const newLo = (((t << 4) & 0xFF) ^ (t >> 3) ^ hi) & 0xFF;
        hi = newHi;
        lo = newLo;
    }

    return (hi << 8) | lo;
}

// The raw name of the directory's own file, as the directory stores it (8 + 3 characters).
export const DIR_SYS_RAW_FILENAME = "DIR     SYS";
// The raw name of the boot sector's file, as the directory stores it.
export const BOOT_SYS_RAW_FILENAME = "BOOT    SYS";

/**
 * Whether the directory entry at this offset of a sector is in use (bit 4 of byte 0) and has this raw name (bytes
 * 5-15, as {@link DIR_SYS_RAW_FILENAME}), for looking at sectors outside the decoded directory.
 */
export function isActiveEntryNamed(data: Uint8Array, offset: number, rawFilename: string): boolean {
    if (offset + 5 + rawFilename.length > data.length || (data[offset] & 0x10) === 0) {
        return false;
    }
    for (let i = 0; i < rawFilename.length; i++) {
        if (data[offset + 5 + i] !== rawFilename.charCodeAt(i)) {
            return false;
        }
    }
    return true;
}
// DEC of DIR/SYS's fixed directory slot in the 2.3 family.
const DIR_SYS_HIT_INDEX = 0x01;
// DEC of DIR/SYS's slot under Percom DoubleDOS, which lists no BOOT/SYS and puts DIR/SYS first.
const DOUBLEDOS_DIR_SYS_HIT_INDEX = 0x00;
// What old Model I disks store in that HIT slot instead of DIR/SYS's real hash (0xC4).
const OLD_DIR_SYS_HASH = 0x2C;

/**
 * Whether a HIT byte is the wrong hash that old Model I disks store for DIR/SYS. The
 * NEWDOS/80 manual (section 5.6.2) documents the bug, and every TRSDOS 2.x disk we have
 * shows it. Accept it only in DIR/SYS's own slot, so that it's as specific as a real match:
 * DEC 0x01, or DEC 0x00 where Percom DoubleDOS keeps it. A data disk fresh from DoubleDOS's
 * FORMAT has no other entry, so without this its directory has no hash hit at all.
 */
function isOldDirSysHash(version: TrsdosVersion, hitIndex: number, rawFilename: string, hitHash: number): boolean {
    return (hitIndex === DIR_SYS_HIT_INDEX || hitIndex === DOUBLEDOS_DIR_SYS_HIT_INDEX) &&
        isOldDirSysHashInAnySlot(version, rawFilename, hitHash);
}

/**
 * Whether a HIT byte is the old wrong hash for DIR/SYS, wherever DIR/SYS's entry is. The decoder
 * accepts it only in DIR/SYS's two known slots (see isOldDirSysHash()); a consistency check
 * shouldn't call it a mismatch in any other slot either.
 */
export function isOldDirSysHashInAnySlot(version: TrsdosVersion, rawFilename: string, hitHash: number): boolean {
    return version === TrsdosVersion.V2_3 &&
        rawFilename === DIR_SYS_RAW_FILENAME &&
        hitHash === OLD_DIR_SYS_HASH;
}

/**
 * Whether a HIT byte is one that a directory stores for its own DIR/SYS entry: the hash of the
 * name, or the old wrong hash (see isOldDirSysHash()). With no disk at hand there's no version
 * to check, so this accepts the old hash from any DOS, which is specific enough to tell a
 * DIR/SYS file from other data.
 */
export function isDirSysHitHash(hitHash: number): boolean {
    return hitHash === hashForFilename(DIR_SYS_RAW_FILENAME) || hitHash === OLD_DIR_SYS_HASH;
}

/**
 * The raw 11-character name that the 2.3 family puts in the system file at a given DEC,
 * or undefined for any other DEC. BOOT/SYS is at 0x00, DIR/SYS at 0x01, SYS0-SYS5 at
 * 0x02-0x07, SYS6-SYS13 at 0x20-0x27, SYS14-SYS21 at 0x40-0x47 (NEWDOS/80 v2), and
 * SYS22-SYS29 at 0x60-0x67 (NEWDOS/90). See "The HIT" in FLOPPY_FORMATS.md.
 */
export function trsdos23SystemFilename(hitIndex: number): string | undefined {
    const row = hitIndex >> 5;
    const column = hitIndex & 0x1F;
    if (row > 3 || column > 7) {
        return undefined;
    }

    if (row === 0 && column === 0) {
        return "BOOT    SYS";
    }
    if (row === 0 && column === 1) {
        return "DIR     SYS";
    }

    const n = row*8 + column - 2;
    return ("SYS" + n).padEnd(8, " ") + "SYS";
}

/**
 * Whether a raw filename is entirely spaces.
 */
export function isBlankFilename(rawFilename: string): boolean {
    return rawFilename.trim() === "";
}

/**
 * Try to recover the name of a system file whose name was overwritten with spaces. A
 * one-byte hash can't recover a name, but it can confirm the one name that the DOS would
 * have put in that slot: the standard system filename for the entry's DEC, if its hash
 * (or DIR/SYS's old wrong hash) matches the HIT byte. Returns undefined if the entry isn't
 * a blank-named primary system entry on a 2.3 family disk, or if the hash doesn't confirm
 * the name.
 */
function reconstructBlankFilename(version: TrsdosVersion, hitIndex: number, hitHash: number,
                                  dirEntry: TrsdosDirEntry): string | undefined {

    if (version !== TrsdosVersion.V2_3 || dirEntry.isExtendedEntry() || !dirEntry.isSystemFile() ||
        !isBlankFilename(dirEntry.rawFilename)) {

        return undefined;
    }

    const name = trsdos23SystemFilename(hitIndex);
    if (name === undefined) {
        return undefined;
    }

    if (hashForFilename(name) === hitHash || isOldDirSysHash(version, hitIndex, name, hitHash)) {
        return name;
    }

    return undefined;
}

/**
 * Compute the one-byte HIT hash for an 11-letter filename. Use spaces to fill in
 * the file or extension if necessary (e.g., "FOO     BAS").
 *
 * Based on the assembly code in TRSDOS:
 *
 * https://www.trs-80.com/wordpress/dos-trsdos-v2-3-disassembled/model-i-trsdos-sys2-sys/#509BH
 */
export function hashForFilename(filename: string): number {
    let hash = 0;

    // 8 characters for base name, 3 for extension.
    for (let i = 0; i < 11; i++) {
        // Use space if too short.
        const n = i < filename.length ? filename.charCodeAt(i) : 32;

        // XOR in the new byte, then rotate left.
        hash = rotateByteLeft(n ^ hash);
    }

    // Don't let it be 0, that means "no file".
    if (hash === 0) {
        hash = 1;
    }

    return hash;
}

/**
 * The DOS whose FORMAT wrote a disk's boot sector, as far as the boot sector's opening bytes can
 * tell. Some entries name a family of DOSes that share a FORMAT, and one a game loader that isn't a
 * DOS. See "Boot sector code by DOS" in FLOPPY_FORMATS.md.
 */
export enum BootSectorDos {
    TRSDOS_1,
    TRSDOS_2,
    VTOS_3,
    LDOS,
    // TRSDOS 6's and LS-DOS 6.3's system disks.
    TRSDOS_6,
    // The data-disk stub of TRSDOS 6.0.0 and 6.01.00 ("No system").
    TRSDOS_6_0_STUB,
    // The data-disk stub of TRSDOS 6.01.01 and 6.01.02 ("Can not boot, Model-4 DATA DISK!").
    TRSDOS_6_1_STUB,
    // The data-disk stub of TRSDOS 6.02.00 and 6.02.01 and LS-DOS 6.3.0 and 6.3.1 ("Cannot boot,
    // DATA DISK!").
    TRSDOS_6_2_STUB,
    // The data-disk stub of David Goben's FFORMAT for TRSDOS 6 and LS-DOS 6 ("Cannot boot: DATA DISK!").
    FFORMAT_STUB,
    DOSPLUS_3,
    DOSPLUS_EMPTY,
    DOSPLUS_IV,
    // NEWDOS/80 1.x and 2.x.
    NEWDOS_80,
    // NEWDOS/80 3.0 for the Model III.
    NEWDOS_80_3,
    // MultiDOS 1.0 for the Model I.
    MULTIDOS_1_0,
    // The data-disk stub of MultiDOS 1.0 (Model III) through 1.4.
    MULTIDOS_1_0_STUB,
    // The data-disk stub of MultiDOS 1.5 and 1.6.
    MULTIDOS_1_5_STUB,
    // The data-disk stub of MultiDOS 1.7 through 2.10.
    MULTIDOS_1_7_STUB,
    MULTIDOS_II,
    MULTIDOS_ESOTERIC,
    // UltraDOS 4.1's boot sector.
    ULTRADOS_4_1,
    // RAPIDOS 1.3 for the Model III.
    RAPIDOS_3,
    // The data-disk stub of RAPIDOS 1.3 for the Model III.
    RAPIDOS_3_STUB,
    // TRSDOS 2.7DD's and 2.8's system disks, for Tandy's and Percom's doublers.
    TRSDOS_2_7,
    // The data-disk stub of TRSDOS 2.7DD and 2.8.
    TRSDOS_2_7_STUB,
    // TRSDOS 2.7SD, the single-density edition.
    TRSDOS_2_7_SD,
    // UltraDOS 4.2's system and data-disk boot sectors.
    ULTRADOS_4_2,
    // Percom's DoubleDOS 4.2x for the Model I, system disks.
    DOUBLEDOS,
    // DoubleDOS's data-disk stub ("NO SYSTEM").
    DOUBLEDOS_STUB,
    // RAPIDOS 1.3, 1.5 and 2.0 for the Model 4.
    RAPIDOS_4,
    // The data-disk stub of RAPIDOS 1.3, 1.5 and 2.0 for the Model 4.
    RAPIDOS_4_STUB,
}

/**
 * Convert the enum to a string, for debugging and notes.
 */
export function bootSectorDosToString(bootSectorDos: BootSectorDos): string {
    switch (bootSectorDos) {
        case BootSectorDos.TRSDOS_1:
            return "TRSDOS 1.x";

        case BootSectorDos.TRSDOS_2:
            return "TRSDOS 2.x family";

        case BootSectorDos.VTOS_3:
            return "VTOS 3";

        case BootSectorDos.LDOS:
            return "LDOS 5 and VTOS 4.0";

        case BootSectorDos.TRSDOS_6:
            return "TRSDOS 6 and LS-DOS 6.3";

        case BootSectorDos.TRSDOS_6_0_STUB:
            return "TRSDOS 6.0.0 and 6.1.0 data disks";

        case BootSectorDos.TRSDOS_6_1_STUB:
            return "TRSDOS 6.1.1 and 6.1.2 data disks";

        case BootSectorDos.TRSDOS_6_2_STUB:
            return "TRSDOS 6.2 and LS-DOS 6.3 data disks";

        case BootSectorDos.FFORMAT_STUB:
            return "FFORMAT data disks (TRSDOS 6 and LS-DOS 6)";

        case BootSectorDos.DOSPLUS_3:
            return "DOSPLUS 3";

        case BootSectorDos.DOSPLUS_EMPTY:
            return "DOSPLUS 3.5 and IV data disks";

        case BootSectorDos.DOSPLUS_IV:
            return "DOSPLUS IV";

        case BootSectorDos.NEWDOS_80:
            return "NEWDOS/80";

        case BootSectorDos.NEWDOS_80_3:
            return "NEWDOS/80 3.0";

        case BootSectorDos.MULTIDOS_1_0:
            return "MultiDOS 1.0 (Model I)";

        case BootSectorDos.MULTIDOS_1_0_STUB:
            return "MultiDOS 1.0-1.4 data disks";

        case BootSectorDos.MULTIDOS_1_5_STUB:
            return "MultiDOS 1.5 and 1.6 data disks";

        case BootSectorDos.MULTIDOS_1_7_STUB:
            return "MultiDOS 1.7-2.10 data disks";

        case BootSectorDos.MULTIDOS_II:
            return "MultiDOS II";

        case BootSectorDos.MULTIDOS_ESOTERIC:
            return "MultiDOS/Esoteric";

        case BootSectorDos.ULTRADOS_4_1:
            return "UltraDOS 4.1";

        case BootSectorDos.RAPIDOS_3:
            return "RAPIDOS (Model III)";

        case BootSectorDos.RAPIDOS_3_STUB:
            return "RAPIDOS (Model III) data disks";

        case BootSectorDos.TRSDOS_2_7:
            return "TRSDOS 2.7 and 2.8";

        case BootSectorDos.TRSDOS_2_7_STUB:
            return "TRSDOS 2.7 and 2.8 data disks";

        case BootSectorDos.TRSDOS_2_7_SD:
            return "TRSDOS 2.7SD";

        case BootSectorDos.ULTRADOS_4_2:
            return "UltraDOS 4.2";

        case BootSectorDos.DOUBLEDOS:
            return "DoubleDOS";

        case BootSectorDos.DOUBLEDOS_STUB:
            return "DoubleDOS data disks";

        case BootSectorDos.RAPIDOS_4:
            return "RAPIDOS (Model 4)";

        case BootSectorDos.RAPIDOS_4_STUB:
            return "RAPIDOS (Model 4) data disks";

        default:
            assertNever(bootSectorDos);
    }
}

/**
 * Openings of boot sectors, as space-separated hex bytes, with "xx" for a byte to ignore. FORMAT
 * writes the same boot sector on every disk it makes, data disks included, so the opening bytes
 * name the DOS that formatted the disk (see "Boot sector code by DOS" in FLOPPY_FORMATS.md). The
 * ignored bytes are the directory cylinder (byte 2 when byte 1 is FE, byte 1 when byte 0 is FE)
 * and MultiDOS's format flag (byte 0). The first match wins, so keep DOSPLUS_EMPTY, which is
 * mostly zeros, last.
 */
const BOOT_SECTOR_PREFIX_SOURCES: readonly {dos: BootSectorDos, prefix: string}[] = [
    {dos: BootSectorDos.TRSDOS_1, prefix: "FE xx 3E D0 D3 F0 21 02 00 22 EA 43"},
    {dos: BootSectorDos.TRSDOS_1, prefix: "FE xx 3A D0 00 D3 F0"},
    {dos: BootSectorDos.TRSDOS_2, prefix: "00 FE xx F3 31 FC 41 21 E2 42 CD 9A 42 3E 01 32 E1 37"},
    {dos: BootSectorDos.VTOS_3, prefix: "00 FE xx F3 31 E0 41 21 E2 42 CD 9A 42 3E 01 32 E1 37"},
    // Model I single density.
    {dos: BootSectorDos.LDOS, prefix: "00 FE xx F3 31 E0 41 FD 21 00 00"},
    // Model I double density.
    {dos: BootSectorDos.LDOS, prefix: "00 FE xx F3 31 E0 41 FD 21 1C 42"},
    // Model III.
    {dos: BootSectorDos.LDOS, prefix: "00 FE xx F3 3A 02 43 57 1E 04"},
    // Lobo MAX-80, whose byte 1 isn't FE.
    {dos: BootSectorDos.LDOS, prefix: "00 1E 14 06 00"},
    // Data disks.
    {dos: BootSectorDos.TRSDOS_6_0_STUB, prefix: "00 FE xx F3 21 0E 43"},
    {dos: BootSectorDos.TRSDOS_6_1_STUB, prefix: "00 FE xx F3 00 00 00 00 00 00 00 00 00 00 00 00 11 87 FB"},
    {dos: BootSectorDos.TRSDOS_6_2_STUB, prefix: "00 FE xx F3 00 00 00 00 00 00 00 00 00 00 00 00 11 8D FB"},
    // David Goben's FFORMAT (Computer News 80), whose byte 3 isn't F3.
    {dos: BootSectorDos.FFORMAT_STUB, prefix: "00 FE xx 83 F3 00 00 00 00 00 00 00 00 00 00 00 21 28 43 11 15 3E 01 17"},
    // System disks.
    {dos: BootSectorDos.TRSDOS_6, prefix: "00 FE xx F3 3E 86 D3 84 32 78 00"},
    // 3.1.
    {dos: BootSectorDos.DOSPLUS_3, prefix: "00 FE xx F3 31 FC 41 CD C9 01 3E 01 32 E1 37 3A 02 42 57"},
    // 3.2.
    {dos: BootSectorDos.DOSPLUS_3, prefix: "F3 FE xx 31 FC 41 CD C9 01 3A 02 42 57"},
    // 3.4.
    {dos: BootSectorDos.DOSPLUS_3, prefix: "00 FE xx 06 0C 21 13 43 7E 23 CD 33 00"},
    // 3.3's Model I data disks: the same "NO SYSTEM!" stub, at 4200h.
    {dos: BootSectorDos.DOSPLUS_3, prefix: "F3 FE xx 06 0D 21 13 42 7E 23 CD 33 00"},
    {dos: BootSectorDos.DOSPLUS_IV, prefix: "00 FE xx 3E 86 D3 84 21 00 F8"},
    // 1.0.
    {dos: BootSectorDos.NEWDOS_80, prefix: "00 FE xx 21 11 42 7E 23 CD 33 00"},
    // 2.x Model I.
    {dos: BootSectorDos.NEWDOS_80, prefix: "00 FE xx F3 21 EC 37 36 xx 36 D0"},
    // 2.x Model III.
    {dos: BootSectorDos.NEWDOS_80, prefix: "00 FE xx F3 11 05 00 D9 31 E0 41 21 FF 51 CD 45 43"},
    // 3.0 Model III.
    {dos: BootSectorDos.NEWDOS_80_3, prefix: "00 FE xx F3 11 05 00 D9 31 E0 41 21 FF 51 CD 47 43"},
    {dos: BootSectorDos.MULTIDOS_1_0, prefix: "00 FE xx 32 20 40 0F C5 F5 7B AD 47"},
    {dos: BootSectorDos.MULTIDOS_1_0_STUB, prefix: "xx FE xx CD 0B 00 11 0E 00 19 CD 67 44"},
    {dos: BootSectorDos.MULTIDOS_1_5_STUB, prefix: "xx FE xx CD 0B 00 11 2E 00 19 7E 23 B7"},
    {dos: BootSectorDos.MULTIDOS_1_7_STUB, prefix: "xx FE xx 3A 03 00 FE 17 28 24 CD 0B 00 11 2F 00"},
    {dos: BootSectorDos.MULTIDOS_II, prefix: "00 FE xx ED 56 3A 00 42 B7 20 6F"},
    {dos: BootSectorDos.MULTIDOS_ESOTERIC, prefix: "xx FE xx CD 0B 00 11 10 00 19 7E 23 CD 33 00 B7 20 F8"},
    {dos: BootSectorDos.ULTRADOS_4_1, prefix: "00 FE xx F3 31 00 42 CD C9 01 01 00 4D"},
    // RAPIDOS for the Model III: system disks, then data disks.
    {dos: BootSectorDos.RAPIDOS_3, prefix: "FE xx AF 32 EB 43"},
    {dos: BootSectorDos.RAPIDOS_3_STUB, prefix: "FE xx 21 10 43 11 00 3C 01 11 00 ED B0 C3 0D 43"},
    // TRSDOS 2.7 and 2.8, with Tandy's doubler.
    {dos: BootSectorDos.TRSDOS_2_7, prefix: "FE xx 3E 81 32 EE 37"},
    // With Percom's.
    {dos: BootSectorDos.TRSDOS_2_7, prefix: "FE xx 3E FF 32 EC 37"},
    {dos: BootSectorDos.TRSDOS_2_7_STUB, prefix: "FE xx F3 31 71 40 CD C9 01"},
    {dos: BootSectorDos.TRSDOS_2_7_SD, prefix: "FE xx 31 FF 41 3E A0"},
    // UltraDOS 4.2's system disks, then its data disks.
    {dos: BootSectorDos.ULTRADOS_4_2, prefix: "00 FE xx F3 11 01 3C"},
    {dos: BootSectorDos.ULTRADOS_4_2, prefix: "00 FE xx F3 31 00 42 21 4A 42"},
    // DoubleDOS, whose boot sectors have no directory cylinder.
    {dos: BootSectorDos.DOUBLEDOS, prefix: "36 FF 36 D0 31 FC 41 CD C9 01"},
    {dos: BootSectorDos.DOUBLEDOS_STUB, prefix: "21 10 42 7E CD 33 00 23 FE 0D 20 F7 CD 40 00 76"},
    // RAPIDOS for the Model 4: system disks, then data disks.
    {dos: BootSectorDos.RAPIDOS_4, prefix: "00 FE xx 3E 82 D3 84"},
    {dos: BootSectorDos.RAPIDOS_4_STUB, prefix: "00 FE xx 21 11 43 11 00 3C 01 11 00 ED B0 C3 0E 43"},
    // Last, since it's mostly zeros.
    {dos: BootSectorDos.DOSPLUS_EMPTY, prefix: "00 FE xx 00 00 00 00 00 00 00 00 00 00 00 00 00"},
];

/**
 * The boot sector prefixes parsed, with undefined for each byte to ignore.
 */
const BOOT_SECTOR_PREFIXES: readonly {dos: BootSectorDos, pattern: HexPattern}[] =
    BOOT_SECTOR_PREFIX_SOURCES.map(({dos, prefix}) => ({dos, pattern: parseHexPattern(prefix)}));

/**
 * Find the DOS whose FORMAT wrote a boot sector, from its opening bytes, or undefined if
 * we don't recognize it.
 */
export function matchBootSectorDos(sector: Uint8Array): BootSectorDos | undefined {
    for (const {dos, pattern} of BOOT_SECTOR_PREFIXES) {
        if (matchesHexPattern(sector, pattern)) {
            return dos;
        }
    }

    return undefined;
}

/**
 * Boot sectors that only print a message and wait for a key or reboot, as space-separated hex bytes with "xx" for
 * the directory cylinder, from FORMAT programs that no DOS here is named after. None reads the disk, so they say
 * nothing about which DOS wrote it, only that it isn't a system disk. See "Data disks with a message-only boot
 * sector" in FLOPPY_FORMATS.md.
 */
const DATA_DISK_MESSAGE_STUB_SOURCES: readonly string[] = [
    // Post Man's: prints the text at 421Fh up to its 03h, waits for ENTER at 3840h, then jumps to 0000h.
    "00 FE xx F3 21 1F 42 7E 23 FE 03 CA 14 42 CD 33 00 C3 07 42 21 40 38 CB 46 CA 14 42 C3 00 00",
    // Kim Watt's: prints "NOT A SYSTEM DISK." at 4214h up to its 00h, then waits in 0040h and halts.
    "00 FE xx 21 14 42 7E 23 B7 28 05 CD 33 00 18 F6 CD 40 00 76",
    // Micro Adventure Language's: prints "Non-system disk. Press any key to reboot." at 4214h, waits in 0049h, then
    // jumps to 0000h.
    "00 FE xx 21 14 42 7E 23 CD 33 00 B7 20 F8 CD 49 00 C3 00 00",
];

/**
 * The message-only boot sectors parsed, with undefined for each byte to ignore.
 */
const DATA_DISK_MESSAGE_STUBS: readonly HexPattern[] = DATA_DISK_MESSAGE_STUB_SOURCES.map(parseHexPattern);

/**
 * Whether a boot sector is one of {@link DATA_DISK_MESSAGE_STUB_SOURCES}. (Exported for tests.)
 */
export function isDataDiskMessageStub(sector: Uint8Array): boolean {
    return DATA_DISK_MESSAGE_STUBS.some(pattern => matchesHexPattern(sector, pattern));
}

/**
 * Whether the boot sector is one of the LDOS line's (LDOS 5, TRSDOS 6 and LS-DOS 6.3), whose
 * system sector holds the release. Undefined (no boot sector we recognize) isn't.
 */
function isLdosLineBootSectorDos(bootSectorDos: BootSectorDos | undefined): boolean {
    if (bootSectorDos === undefined) {
        return false;
    }

    switch (bootSectorDos) {
        case BootSectorDos.LDOS:
        case BootSectorDos.TRSDOS_6:
        case BootSectorDos.TRSDOS_6_0_STUB:
        case BootSectorDos.TRSDOS_6_1_STUB:
        case BootSectorDos.TRSDOS_6_2_STUB:
        case BootSectorDos.FFORMAT_STUB:
            return true;

        case BootSectorDos.TRSDOS_1:
        case BootSectorDos.TRSDOS_2:
        case BootSectorDos.VTOS_3:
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
        case BootSectorDos.RAPIDOS_3:
        case BootSectorDos.RAPIDOS_3_STUB:
        case BootSectorDos.TRSDOS_2_7:
        case BootSectorDos.TRSDOS_2_7_STUB:
        case BootSectorDos.TRSDOS_2_7_SD:
        case BootSectorDos.ULTRADOS_4_2:
        case BootSectorDos.DOUBLEDOS:
        case BootSectorDos.DOUBLEDOS_STUB:
        case BootSectorDos.RAPIDOS_4:
        case BootSectorDos.RAPIDOS_4_STUB:
            return false;

        default:
            assertNever(bootSectorDos);
    }
}

/**
 * Whether the boot sector is MultiDOS's, before 4.01 (whose FORMAT also writes Esoteric's disks).
 * Undefined (no boot sector we recognize) isn't.
 */
function isMultiDosBootSectorDos(bootSectorDos: BootSectorDos | undefined): boolean {
    if (bootSectorDos === undefined) {
        return false;
    }

    switch (bootSectorDos) {
        case BootSectorDos.MULTIDOS_1_0:
        case BootSectorDos.MULTIDOS_1_0_STUB:
        case BootSectorDos.MULTIDOS_1_5_STUB:
        case BootSectorDos.MULTIDOS_1_7_STUB:
        case BootSectorDos.MULTIDOS_II:
            return true;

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
        case BootSectorDos.MULTIDOS_ESOTERIC:
        case BootSectorDos.ULTRADOS_4_1:
        case BootSectorDos.RAPIDOS_3:
        case BootSectorDos.RAPIDOS_3_STUB:
        case BootSectorDos.TRSDOS_2_7:
        case BootSectorDos.TRSDOS_2_7_STUB:
        case BootSectorDos.TRSDOS_2_7_SD:
        case BootSectorDos.ULTRADOS_4_2:
        case BootSectorDos.DOUBLEDOS:
        case BootSectorDos.DOUBLEDOS_STUB:
        case BootSectorDos.RAPIDOS_4:
        case BootSectorDos.RAPIDOS_4_STUB:
            return false;

        default:
            assertNever(bootSectorDos);
    }
}

/**
 * Whether the boot sector is Tandy's Model I TRSDOS 2.7 or 2.8 (the system disk's, or the data disk's
 * stub), whose byte 1 is the directory cylinder. Undefined (no boot sector we recognize) isn't.
 */
function isTrsdos27BootSectorDos(bootSectorDos: BootSectorDos | undefined): boolean {
    if (bootSectorDos === undefined) {
        return false;
    }

    switch (bootSectorDos) {
        case BootSectorDos.TRSDOS_2_7:
        case BootSectorDos.TRSDOS_2_7_STUB:
        case BootSectorDos.TRSDOS_2_7_SD:
            return true;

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
        case BootSectorDos.RAPIDOS_3:
        case BootSectorDos.RAPIDOS_3_STUB:
        case BootSectorDos.ULTRADOS_4_2:
        case BootSectorDos.DOUBLEDOS:
        case BootSectorDos.DOUBLEDOS_STUB:
        case BootSectorDos.RAPIDOS_4:
        case BootSectorDos.RAPIDOS_4_STUB:
            return false;

        default:
            assertNever(bootSectorDos);
    }
}

/**
 * Whether the boot sector is the Model III RAPIDOS's, system disk or data-disk stub. Undefined (no boot
 * sector we recognize) isn't.
 */
function isRapidos3BootSectorDos(bootSectorDos: BootSectorDos | undefined): boolean {
    if (bootSectorDos === undefined) {
        return false;
    }

    switch (bootSectorDos) {
        case BootSectorDos.RAPIDOS_3:
        case BootSectorDos.RAPIDOS_3_STUB:
            return true;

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
        case BootSectorDos.RAPIDOS_4:
        case BootSectorDos.RAPIDOS_4_STUB:
            return false;

        default:
            assertNever(bootSectorDos);
    }
}

/**
 * Whether the boot sector is the Model 4 RAPIDOS's, system disk or data-disk stub. Undefined (no boot
 * sector we recognize) isn't.
 */
function isRapidos4BootSectorDos(bootSectorDos: BootSectorDos | undefined): boolean {
    if (bootSectorDos === undefined) {
        return false;
    }

    switch (bootSectorDos) {
        case BootSectorDos.RAPIDOS_4:
        case BootSectorDos.RAPIDOS_4_STUB:
            return true;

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
        case BootSectorDos.RAPIDOS_3:
        case BootSectorDos.RAPIDOS_3_STUB:
        case BootSectorDos.TRSDOS_2_7:
        case BootSectorDos.TRSDOS_2_7_STUB:
        case BootSectorDos.TRSDOS_2_7_SD:
        case BootSectorDos.ULTRADOS_4_2:
        case BootSectorDos.DOUBLEDOS:
        case BootSectorDos.DOUBLEDOS_STUB:
            return false;

        default:
            assertNever(bootSectorDos);
    }
}

/**
 * Whether the bytes starting at the offset are these, given as space-separated hex, where "xx"
 * matches any byte. False if there are no bytes.
 */
function hexBytesAt(data: Uint8Array | undefined, offset: number, hex: string): boolean {
    return data !== undefined && matchesHexPattern(data, parseHexPattern(hex), offset);
}

/**
 * A MultiDOS release, or else the Esoteric release that writes the same disk.
 *
 * @param multiDosVersion the MultiDOS release, or none if we can't tell.
 * @param esotericVersion the Esoteric release, or none if we can't tell.
 */
function multiDosOrEsoteric(multiDosVersion?: string, esotericVersion?: string): DosName {
    const versions = (version: string | undefined) => version === undefined ? [] : [version];
    return {
        ...makeDosName(DosFamily.MULTIDOS, ...versions(multiDosVersion)),
        or: makeDosName(DosFamily.ESOTERIC, ...versions(esotericVersion)),
    };
}

/**
 * MultiDOS 1.x for the Model III, from the resident's notice on the boot track, for system disks whose
 * system files name no release. From 1.1 to 1.6d (1982-1984) the Model III releases put
 * "* - MULTIDOS - ** (c),(p) 1983 ** Cosmopolitan **  Electronics ** Corporation. *" there, with the year
 * and no release; 2.00 (1986) and later don't. All of them write by the rules of 1.x and 2.00
 * (TrsdosRuleSet.MULTIDOS), so the release doesn't matter for writing.
 */
function decodeMultiDos1Resident(bootTrack: string): DosName | undefined {
    return /\* - MULTIDOS - \*\* \(c\),\(p\) 198[2-4] \*\* Cosmopolitan/.test(bootTrack) ?
        makeDosName(DosFamily.MULTIDOS, "1.x") : undefined;
}

/**
 * The DIR/SYS passwords (directory entry bytes 0x10 on) that copying the system of a MultiDOS
 * release from 4.01 on, or of an Esoteric release, writes, and the releases that write them. Two
 * releases can share them. Only the ones that the disks we have confirm. See "MultiDOS, Z'DOS and
 * Esoteric" in FLOPPY_FORMATS.md.
 */
const MULTIDOS_DIR_SYS_PASSWORDS: readonly {passwords: string, name: DosName}[] = [
    {passwords: "B1 01 00 00", name: multiDosOrEsoteric("5.11", "2.12")},
    {passwords: "BD 18", name: makeDosName(DosFamily.ESOTERIC, "2.11")},
    {passwords: "D2 44 00 00", name: multiDosOrEsoteric("6.00", "3.00")},
    {passwords: "D6 63 7B C0", name: multiDosOrEsoteric("6.20", "3.20")},
];

/**
 * DIR/SYS's name on Computer Shack's edition of MultiDOS 1.3 (1.3CS), which also renames DOS/SYS and DOS0-6/SYS
 * to CSN/SYS and CS0-6/SYS.
 */
const COMPUTER_SHACK_DIR_SYS_RAW_FILENAME = "FILES   SYS";

/**
 * The boot sectors of MultiDOS 1.x and 2.00 system disks, each with the DIR/SYS passwords (bytes 16 to 19 of
 * its entry) that the same releases' FORMAT writes, and the releases that the two together name. Used only
 * when the disk has no banner left, as after killing its system files, and only when both agree, since
 * releases from 2.10 on share 2.00's boot sector, and Z'DOS some of 1.5's. Byte 2 is the directory cylinder,
 * and from 1.3P to 1.6 bytes 0 and 7 are the format type, so they're ignored. Model III 1.0 to 1.6 aren't
 * here: they share their boot sector and passwords with Z'DOS. See "MultiDOS system disks without a banner"
 * in FLOPPY_FORMATS.md.
 */
const MULTIDOS_SYSTEM_BOOT_SECTORS: readonly {prefix: string, passwords: string, versions: string[]}[] = [
    // Model I.
    {prefix: "01 xx xx 4D 32 20 40", passwords: "FF FF FF FF", versions: ["1.0", "1.1", "1.2"]},
    {prefix: "01 xx xx 4D 3A 00 42 3D 20", passwords: "FF FF FF FF", versions: ["1.3"]},
    // Computer Shack's edition of 1.3 for its own programs ("Version 1.3CS"), which renames DIR/SYS to
    // FILES/SYS (see COMPUTER_SHACK_DIR_SYS_RAW_FILENAME).
    {prefix: "01 xx xx 4D 3A 00 42 3D 20", passwords: "9A BC DE F0", versions: ["1.3CS"]},
    {prefix: "xx FE xx 3A 00 42 D6 xx 20", passwords: "FF FF FF FF", versions: ["1.3"]},
    {prefix: "xx FE xx 3A 00 42 D6 xx 20", passwords: "89 AB CD EF", versions: ["1.4"]},
    {prefix: "00 FE xx 3A 00 42 B7 20", passwords: "89 AB CD EF", versions: ["1.4"]},
    {prefix: "xx FE xx ED 56 3A 00 42 FE xx 20 6E E5 FD E1 11 E2 42", passwords: "89 AB CD EF", versions: ["1.5"]},
    {prefix: "00 FE xx ED 56 3A 01 42 FE FE 20 39 11 E3 42", passwords: "89 AB CD EF", versions: ["1.5"]},
    {prefix: "00 FE xx ED 56 3A 00 42 B7 20 3A 11 DB 42", passwords: "89 AB CD EF", versions: ["1.5"]},
    {prefix: "xx FE xx ED 56 3A 00 42 D6 xx 20 7B E5 FD E1 11 EA 42", passwords: "89 AB CD EF", versions: ["1.6"]},
    {prefix: "xx FE xx ED 56 3A 00 42 D6 xx 20 76 E5 FD E1 11 E6 42", passwords: "89 AB CD EF", versions: ["1.6"]},
    {prefix: "00 FE xx ED 56 3A 00 42 B7 20 74 E5 FD E1 11 E3 42", passwords: "89 AB CD EF", versions: ["1.6"]},
    {prefix: "xx FE xx ED 56 E5 DD E1 11 00 50 43 48 CD 71 42 11 E9 42", passwords: "52 44 96 42", versions: ["1.7", "1.71"]},
    {prefix: "00 FE xx ED 56 E5 DD E1 11 00 4F 43 48 CD 72 42 11 EA 42", passwords: "52 44 96 42", versions: ["1.7"]},
    {prefix: "00 FE xx ED 56 E5 DD E1 11 00 50 43 48 CD 74 42 11 E8 42", passwords: "52 44 96 42", versions: ["2.00"]},
    // Model III: "MULTIDOS!" after the prefix, and another that 1.71 and 2.00 share.
    {prefix: "00 FE xx 4D 55 4C 54 49 44 4F 53 21", passwords: "52 44 96 42", versions: ["1.7", "1.71", "2.00"]},
    {prefix: "xx FE xx ED 56 3A 04 43 FE 56 C2 00 00", passwords: "52 44 96 42", versions: ["1.71", "2.00"]},
];

/**
 * The LDOS 5.1 releases whose FORMAT gave BOOT/SYS the passwords that this one has, and padded
 * its unused extents with 0xFF (5.1.4) or zeros. "LDOS 5.1" if the passwords don't say, as when
 * they've been cleared. See "Boot sector code by DOS" in FLOPPY_FORMATS.md.
 *
 * @param bootSys BOOT/SYS's directory entry, if the disk has one.
 */
function decodeLdos51Release(bootSys: Uint8Array | undefined): DosName {
    if (hexBytesAt(bootSys, 0x10, "20 C2 52 C3")) {
        return makeDosName(DosFamily.LDOS, "5.1.0", "5.1.1");
    }
    if (bootSys !== undefined && hexBytesAt(bootSys, 0x10, "AE 01 F5 9C")) {
        return bootSys[0x1A] === 0xFF ? makeDosName(DosFamily.LDOS, "5.1.4") : makeDosName(DosFamily.LDOS, "5.1.2", "5.1.3");
    }
    return makeDosName(DosFamily.LDOS, "5.1");
}

/**
 * "LDOS 5.3.1" if its FORMAT's passwords on BOOT/SYS or DIR/SYS say so, otherwise "LDOS 5.3",
 * since 5.3.0's passwords are also on 5.3.1 disks. See "Boot sector code by DOS" in
 * FLOPPY_FORMATS.md.
 *
 * @param bootSys BOOT/SYS's directory entry, if the disk has one.
 * @param dirSys DIR/SYS's directory entry, if the disk has one.
 */
function decodeLdos53Release(bootSys: Uint8Array | undefined, dirSys: Uint8Array | undefined): DosName {
    const is531 = hexBytesAt(dirSys, 0x10, "AE 01 96 42") || hexBytesAt(bootSys, 0x10, "5F 01");
    return makeDosName(DosFamily.LDOS, is531 ? "5.3.1" : "5.3");
}

// Various TRSDOS versions. All other TRS-80 DOS formats are variants of one of these.
export enum TrsdosVersion {
    V2_3,  // TRSDOS 2.3
    V1_3,  // TRSDOS 1.3
    // Tandy's Model I TRSDOS 2.7DD/2.8 (and 2.7SD): 1.3's geometry with 32-byte entries. See
    // "Which DOSes share a layout" in FLOPPY_FORMATS.md.
    V2_7,
}

/**
 * Convert the enum to a string.
 */
export function trsdosVersionToString(trsdosVersion: TrsdosVersion): string {
    switch (trsdosVersion) {
        case TrsdosVersion.V2_3:
            return "Model I";

        case TrsdosVersion.V1_3:
            return "Model III";

        case TrsdosVersion.V2_7:
            return "Model I 2.7";

        default:
            assertNever(trsdosVersion);
    }
}

/**
 * The number of bytes in each directory entry for this version.
 */
function getDirEntryLength(version: TrsdosVersion): number {
    switch (version) {
        case TrsdosVersion.V2_3:
        case TrsdosVersion.V2_7:
            return 32;

        case TrsdosVersion.V1_3:
            return 48;

        default:
            assertNever(version);
    }
}

/**
 * Return the number of the first sector on a track for this version. This might not apply to the very
 * first track if it's a dual-boot disk.
 */
function getFirstSectorNumber(version: TrsdosVersion): number {
    switch (version) {
        case TrsdosVersion.V2_3:
            return 0;

        case TrsdosVersion.V1_3:
        case TrsdosVersion.V2_7:
            return 1;

        default:
            assertNever(version);
    }
}

/**
 * The number that the DOS gives the first sector of cylinder 0 side 0, which is usually the same as on
 * the other tracks ({@link getFirstSectorNumber}). TRSDOS 2.7SD's cylinder 0 is the Model I ROM's boot
 * track, whose sectors are numbered from 0, not 1 like the rest of the disk, and it keeps a file there:
 * SYS0, which its boot sector reads from track 0 sector 2 on. That's told by a boot track that starts at
 * sector 0 and has as many sectors as the other tracks. (2.7DD's single-density cylinder 0 is shorter
 * than its other tracks and holds no file, so it's left as it is.) See "TRSDOS 2.7 system files" in
 * FLOPPY_FORMATS.md.
 */
function getBootTrackFirstSectorNumber(version: TrsdosVersion, geometry: VolumeGeometry): number {
    const firstSectorNumber = getFirstSectorNumber(version);
    switch (version) {
        case TrsdosVersion.V2_3:
        case TrsdosVersion.V1_3:
            return firstSectorNumber;

        case TrsdosVersion.V2_7: {
            const bootTrack = geometry.bootTrack;
            const fullBootTrackFromZero = bootTrack !== undefined && bootTrack.firstSectorNumber === 0 &&
                bootTrack.lastSectorNumber + 1 === geometry.modalDataSectorSpan;
            return fullBootTrackFromZero ? 0 : firstSectorNumber;
        }

        default:
            assertNever(version);
    }
}

/**
 * Represents the position of a directory entry.
 */
class DirEntryPosition {
    // Zero-based sector index into the directory lump, after the GAT and HIT.
    public readonly sectorIndex: number;
    // Zero-based index of the directory entry into the sector.
    public readonly dirEntryIndex: number;

    constructor(sectorIndex: number, dirEntryIndex: number) {
        this.sectorIndex = sectorIndex;
        this.dirEntryIndex = dirEntryIndex;
    }

    /**
     * Make a string that represents this object, to use as a key in a Map.
     */
    public key(): string {
        return this.sectorIndex + ":" + this.dirEntryIndex;
    }
}

/**
 * Decodes binary into an ASCII string. Returns undefined if any non-ASCII value is
 * found in the string, where "ASCII" is defined as being in the range 32 to 126 inclusive.
 */
function decodeAscii(binary: Uint8Array, trim: boolean = true): string | undefined {
    const parts: string[] = [];

    for (const b of binary) {
        if (b === 0x0D || b === 0x00) {
            // Auto command ends with carriage return, but also support nul.
            break;
        }
        if (b < 32 || b >= 127) {
            return undefined;
        }

        parts.push(String.fromCodePoint(b));
    }

    let s = parts.join("");

    if (trim) {
        s = s.trim();
    }

    return s;
}

/**
 * Decode the GAT's disk name or date. Like decodeAscii(), but it also accepts the TRS-80's
 * graphics characters (0x80-0xBF), which NEWDOS/80 lets the user type in a disk name, and shows
 * them as ".". Returns undefined if any other byte isn't printable ASCII.
 */
function decodeGatText(binary: Uint8Array): string | undefined {
    const graphicsFree = binary.map(b => b >= 0x80 && b < 0xC0 ? 0x2E : b);
    return decodeAscii(graphicsFree);
}

/**
 * Decode the GAT's AUTO command, which ends at 0x0D, 0x00, 0x03 (DOSPLUS 3.x), 0xFF (filler), or
 * the end of the sector. Other bytes outside printable ASCII are shown as ".". (Exported for
 * {@link readTrsdosDiskInfo}, which also reads the AUTO command from TRSDOS 6's system information sector.)
 */
export function decodeAutoCommand(binary: Uint8Array): string {
    const parts: string[] = [];

    for (const b of binary) {
        if (b === 0x0D || b === 0x00 || b === 0x03 || b === 0xFF) {
            break;
        }

        parts.push(b >= 32 && b < 127 ? String.fromCodePoint(b) : ".");
    }

    return parts.join("").trim();
}

/**
 * Lowest three bits of the directory entry's flag.
 */
export enum TrsdosProtectionLevel {
    FULL = 0,
    REMOVE = 1,
    RENAME = 2,
    WRITE = 3,
    UPDATE = 4,
    READ = 5,
    EXEC = 6,
    NO_ACCESS = 7,
}

/**
 * Which DOSes' names for the protection levels a disk follows. The levels are numbers 0-7 in the
 * directory entry, and the DOSes disagree on what to call 1, 3 and 4. See "Protection level names"
 * under "Directory entries (2.3 family)" in FLOPPY_FORMATS.md.
 */
export enum TrsdosProtectionNames {
    /**
     * 1 is KILL, 3 is unused (reserved for LDOS), and 4 is WRITE. TRSDOS 2.x, LDOS 5, NEWDOS/80 and
     * the other DOSes on the 2.3 layout.
     */
    LDOS,

    /**
     * 1 is REMOVE, 3 is WRITE, and 4 is UPDATE. TRSDOS 6 and LS-DOS 6, and TRSDOS 1.3 and 2.7, which
     * descend from Model II TRSDOS.
     */
    TRSDOS_6,
}

/**
 * Work out which names a disk's DOS gives the protection levels.
 *
 * @param version the disk's layout.
 * @param dosName the DOS, as {@link Trsdos.dosName} gives it. TRSDOS 6 and LS-DOS 6 number them
 * like TRSDOS 6.
 */
export function trsdosProtectionNamesFor(version: TrsdosVersion, dosName: DosName): TrsdosProtectionNames {
    switch (version) {
        case TrsdosVersion.V2_3:
            return isTrsdos6Line(dosName) ? TrsdosProtectionNames.TRSDOS_6 : TrsdosProtectionNames.LDOS;

        case TrsdosVersion.V1_3:
        case TrsdosVersion.V2_7:
            // TRSDOS 2.7 descends from Model II TRSDOS like 1.3 does, so we use 1.3's names for it,
            // but we haven't confirmed that 2.7 itself uses them.
            return TrsdosProtectionNames.TRSDOS_6;

        default:
            assertNever(version);
    }
}

/**
 * Gets the string version of the protection level enum.
 *
 * @param level the level.
 * @param names which DOS's names to use, from {@link Trsdos.protectionNames}.
 */
export function trsdosProtectionLevelToString(level: TrsdosProtectionLevel, names: TrsdosProtectionNames): string {
    let useTrsdos6Names: boolean;
    switch (names) {
        case TrsdosProtectionNames.LDOS:
            useTrsdos6Names = false;
            break;

        case TrsdosProtectionNames.TRSDOS_6:
            useTrsdos6Names = true;
            break;

        default:
            assertNever(names);
    }

    switch (level) {
        case TrsdosProtectionLevel.FULL:
            return "FULL";
        case TrsdosProtectionLevel.REMOVE:
            return useTrsdos6Names ? "REMOVE" : "KILL";
        case TrsdosProtectionLevel.RENAME:
            return "RENAME";
        case TrsdosProtectionLevel.WRITE:
            return useTrsdos6Names ? "WRITE" : "UNUSED";
        case TrsdosProtectionLevel.UPDATE:
            return useTrsdos6Names ? "UPDATE" : "WRITE";
        case TrsdosProtectionLevel.READ:
            return "READ";
        case TrsdosProtectionLevel.EXEC:
            return "EXEC";
        case TrsdosProtectionLevel.NO_ACCESS:
            return "NO_ACCESS";
        default:
            return "UNKNOWN";
    }
}

/**
 * Every protection level that a DOS names and lets the user choose, in numeric order, so the names can
 * be listed. This leaves out level 3 on the LDOS names, which LDOS reserves.
 *
 * @param names which DOS's names to use.
 */
export function trsdosProtectionLevels(names: TrsdosProtectionNames): TrsdosProtectionLevel[] {
    const levels = [
        TrsdosProtectionLevel.FULL, TrsdosProtectionLevel.REMOVE, TrsdosProtectionLevel.RENAME,
        TrsdosProtectionLevel.WRITE, TrsdosProtectionLevel.UPDATE, TrsdosProtectionLevel.READ,
        TrsdosProtectionLevel.EXEC, TrsdosProtectionLevel.NO_ACCESS,
    ];
    switch (names) {
        case TrsdosProtectionNames.LDOS:
            return levels.filter(level => level !== TrsdosProtectionLevel.WRITE);

        case TrsdosProtectionNames.TRSDOS_6:
            return levels;

        default:
            assertNever(names);
    }
}

/**
 * Find the protection level that the user named, ignoring case. This accepts the names that
 * {@link trsdosProtectionLevelToString} gives (and "UNUSED" for level 3 on the LDOS names), a few
 * spellings the manuals use ("ALL" for FULL; "KILL" and "REMOVE" for level 1 under either set of names;
 * "EXECUTE"; "NONE", "NO ACCESS" and "NO-ACCESS" for level 7), and the numbers 0-7.
 *
 * @param text what the user typed.
 * @param names which DOS's names to use, which decide what 3 and 4 mean.
 * @returns the level, or undefined if the text is none.
 */
export function parseTrsdosProtectionLevel(text: string, names: TrsdosProtectionNames): TrsdosProtectionLevel | undefined {
    const upperText = text.trim().toUpperCase();
    if (/^[0-7]$/.test(upperText)) {
        return Number(upperText) as TrsdosProtectionLevel;
    }

    if (upperText === "ALL") {
        return TrsdosProtectionLevel.FULL;
    }
    if (upperText === "KILL" || upperText === "REMOVE") {
        return TrsdosProtectionLevel.REMOVE;
    }
    if (upperText === "EXECUTE") {
        return TrsdosProtectionLevel.EXEC;
    }
    if (upperText === "NONE" || upperText === "NO ACCESS" || upperText === "NO-ACCESS") {
        return TrsdosProtectionLevel.NO_ACCESS;
    }
    for (let number = 0; number < 8; number++) {
        if (trsdosProtectionLevelToString(number as TrsdosProtectionLevel, names) === upperText) {
            return number as TrsdosProtectionLevel;
        }
    }
    return undefined;
}

/**
 * A contiguous number of granules for storing part of a file. The extent starts at the specified location
 * (cylinder and granule) and continues for the specified number of granules, wrapping to side 1 if possible,
 * then advancing to the next cylinder.
 */
export class TrsdosExtent {
    public readonly cylinderNumber: number;
    public readonly granuleOffset: number;
    public readonly granuleCount: number;

    constructor(cylinderNumber: number, granuleOffset: number, granuleCount: number) {
        this.cylinderNumber = cylinderNumber;
        this.granuleOffset = granuleOffset;
        this.granuleCount = granuleCount;
    }

    public toString(): string {
        return `Extent[${this.cylinderNumber}:${this.granuleOffset}:${this.granuleCount}]`;
    }
}

/**
 * Decode a directory entry's extents, each a cylinder byte and then a granule byte.
 *
 * @param binary bytes we'll be pulling the extents from.
 * @param begin index of first extent in binary.
 * @param end index past last extent in binary.
 * @param geometry the disk geometry, for error checking.
 * @param version version of TRSDOS.
 * @return the decoded extents, or an error message if any cylinder was out of bounds.
 */
function decodeExtents(binary: Uint8Array, begin: number, end: number,
                       geometry: VolumeGeometry,
                       version: TrsdosVersion): TrsdosExtent[] | string {

    const extents: TrsdosExtent[] = [];
    let granuleCountBasis: number;
    switch (version) {
        case TrsdosVersion.V2_3:
            granuleCountBasis = 1;
            break;

        case TrsdosVersion.V1_3:
        case TrsdosVersion.V2_7:
            granuleCountBasis = 0;
            break;

        default:
            assertNever(version);
    }

    for (let i = begin; i < end; i += 2) {
        // 0xFF means end of extents, 0xFE means extension pointer to another directory entry. Either
        // way we're done reading these extends.
        if (binary[i] === 0xFF || binary[i] === 0xFE) {
            break;
        }

        const cylinderNumber = binary[i];
        const granuleByte = binary[i + 1];
        const granuleOffset = granuleByte >> 5;
        const granuleCount = granuleCountBasis + (granuleByte & 0x1F);

        if (cylinderNumber >= geometry.cylinderCount && false) { // TODO these are lumps, can't compare to cylinders.
            // Not a TRSDOS disk.
            return "Invalid extent: index " + i + ", cylinder " + cylinderNumber +
                ", granuleByte 0x" + toHexByte(granuleByte) + ", offset " +
                granuleOffset + ", count " + granuleCount;
        }

        extents.push(new TrsdosExtent(cylinderNumber, granuleOffset, granuleCount));
    }

    return extents;
}

/**
 * The cylinders that Model I TRSDOS 2.x's FORMAT writes, whatever the drive has.
 */
export const TRSDOS_2_CYLINDERS = 35;

/**
 * The Granule Allocation Table sector info.
 */
export class TrsdosGatInfo {
    // One byte for every track. Each bit indicates a free (0) or used (1) granule, with bit 0 corresponding
    // to first granule in track, etc. In Model 1/4, higher bits are 1, in Model 3 they're zero.
    public readonly gat: Uint8Array;

    // Lock out table, one byte per track. These are per-track, not per-granule.
    // 0xFF means locked out, 0xFC means available.
    public readonly lockOut: Uint8Array;

    // All models:
    public readonly password: number;
    public readonly name: string;
    public readonly date: string;
    public readonly autoCommand: string;

    // Encoded in hex, e.g., 0x51 means LDOS 5.1.
    public readonly osVersion: number;

    // For LDOS only:
    public readonly cylinderCount: number;
    public readonly granulesPerTrack: number;
    public readonly sideCount: number;
    public readonly density: Density;

    constructor(gat: Uint8Array, lockOut: Uint8Array,
                password: number, name: string, date: string, autoCommand: string,
                osVersion: number, cylinderCount: number, granulesPerTrack: number,
                sideCount: number, density: Density) {

        this.gat = gat;
        this.lockOut = lockOut;
        this.password = password;
        this.name = name;
        this.date = date;
        this.autoCommand = autoCommand;
        this.osVersion = osVersion;
        this.cylinderCount = cylinderCount;
        this.granulesPerTrack = granulesPerTrack;
        this.sideCount = sideCount;
        this.density = density;
    }

    /**
     * Whether every lump's unused high bits hold what the DOS writes there: set in the 2.3
     * family and NEWDOS/80, clear in TRSDOS 1.3 and 2.7. This pins down the granules per lump, but some
     * formatters leave the bits clear and a damaged GAT fails it, so it's a preference among
     * candidates, not a requirement.
     *
     * TRSDOS 1.3 has one exception: a cylinder that the flaw table (GAT offset 0x60) marks 0xFF may
     * also be 0xFF in the GAT, every bit set. Tandy's FORMAT and BACKUP leave such a cylinder's GAT
     * byte at 0x00, and the DOS will then allocate on the flawed track; something else set it to 0xFF
     * on a few published disks, which only keeps the DOS off that track.
     */
    public hasValidHighBits(granulesPerLump: number, lumpCount: number, version: TrsdosVersion): boolean {
        // Past where TRSDOS 2.3B's FORMAT stopped there's nothing of the DOS's to check.
        const checkedLumps = version === TrsdosVersion.V2_3 ? this.trsdos2FormatEnd(lumpCount) ?? lumpCount : lumpCount;

        // The mask for the unused bits in the GAT, and the value we expect to see there.
        const mask = (0xFF << granulesPerLump) & 0xFF;
        let expectedValue: number;
        switch (version) {
            case TrsdosVersion.V2_3:
                expectedValue = mask;
                break;

            case TrsdosVersion.V1_3:
            case TrsdosVersion.V2_7:
                expectedValue = 0x00;
                break;

            default:
                assertNever(version);
        }

        for (let lump = 0; lump < checkedLumps; lump++) {
            // The GAT holds at most a sector's worth of lumps, so a candidate with more is wrong.
            const g = this.gat[lump];
            if (g === undefined) {
                return false;
            }
            const isFlawLockout = version === TrsdosVersion.V1_3 && g === 0xFF && this.lockOut[lump] === 0xFF;
            if ((g & mask) !== expectedValue && !isFlawLockout) {
                TRS80_BASE_LOGGER.trace("GAT: high bits are not correct: 0x" + toHexByte(g) +
                    " lump " + lump + " with " + granulesPerLump + " granules per lump");
                return false;
            }
        }

        return true;
    }

    /**
     * Where TRSDOS 2.3B's FORMAT stopped, on an image with more cylinders than it formats. FORMAT writes 35
     * cylinders whatever the drive has, and leaves both the GAT byte and the lockout table byte of every
     * cylinder past them 0x00 (a disk ZAPped to more cylinders has the high bits set there). Measured under
     * 2.3B on a 40-cylinder blank; see "TRSDOS 2.3B on a 40-cylinder disk" in FLOPPY_FORMATS.md.
     *
     * @param lumpCount the lumps of the layout being tried, which on these disks are cylinders.
     * @return 35 when every lump from 35 on is 0x00 in both tables, otherwise undefined.
     */
    public trsdos2FormatEnd(lumpCount: number): number | undefined {
        if (lumpCount <= TRSDOS_2_CYLINDERS) {
            return undefined;
        }
        for (let lump = TRSDOS_2_CYLINDERS; lump < lumpCount; lump++) {
            if (this.gat[lump] !== 0x00 || this.lockOut[lump] !== 0x00) {
                return undefined;
            }
        }
        return TRSDOS_2_CYLINDERS;
    }
}

/**
 * Converts a sector to a GAT object, or a string with an error if we don't think this is a GAT sector.
 *
 * @param textIgnored whether to accept a disk name or date that isn't text, and leave it blank, rather than
 * take it for a sign that this isn't a GAT. See {@link Trsdos.gatTextIgnored}.
 */
function decodeGatInfo(binary: Uint8Array, lumpCount: number,
                       geometry: VolumeGeometry, version: TrsdosVersion,
                       textIgnored = false): TrsdosGatInfo | string {

    // Its fields run to the end of a 256-byte sector. Disks with smaller sectors (CP/M's 128,
    // for example) aren't any of these DOSes, and reading past the end would give undefined bytes.
    if (binary.length < BYTES_PER_SECTOR) {
        return `sector has only ${binary.length} bytes`;
    }

    // One byte for each lump. Each bit is a granule, 0 means free and 1 means used.
    const gat = binary.subarray(0, lumpCount);

    // Lock out table, one byte per track. These are per-track, not per-granule.
    // 0xFF means locked out, 0xFC means available.
    const lockOut = binary.subarray(0x60, 0x60 + geometry.cylinderCount);

    // Little endian, like every password hash.
    const password = word(binary[0xCF], binary[0xCE]);
    const name = decodeGatText(binary.subarray(0xD0, 0xD8)) ?? (textIgnored ? "" : undefined);
    // Some formatters leave the date as the 0xFF filler of an unused field.
    const dateBinary = binary.subarray(0xD8, 0xE0);
    const date = dateBinary.every(b => b === 0xFF) ? "" :
        decodeGatText(dateBinary) ?? (textIgnored ? "" : undefined);

    // This is only before version 6. At 6 they moved this elsewhere and put other things here that we ignore.
    // Most DOSes end it with 0x0D, but DOSPLUS 3.x ends it with 0x03, and some disks leave the
    // 0xFF filler of an unused field. It's what the user typed, which can include control
    // characters (clear screen, or a line feed between commands), so it isn't evidence either way.
    const autoCommand = decodeAutoCommand(binary.subarray(0xE0));

    // Implies that this is not a TRSDOS disk.
    if (name === undefined) {
        return "name is missing";
    }
    if (date === undefined) {
        return "date is missing";
    }

    // Additional fields for Model 1.
    const osVersion = binary[0xCB];

    // Additional fields for LDOS.
    const cylinderCount = binary[0xCC] + 35;
    const flags = binary[0xCD];
    const granulesPerTrack = (flags & 0x07) + 1;
    const sideCount = (flags & 0x20) !== 0 ? 2 : 1;
    const density = (flags & 0x40) !== 0 ? Density.DOUBLE : Density.SINGLE;

    return new TrsdosGatInfo(gat, lockOut, password, name, date, autoCommand,
        osVersion, cylinderCount, granulesPerTrack, sideCount, density);
}

/**
 * The number of system file slots in a TRSDOS 1.3 HIT sector, SYS0 through SYS14.
 */
const TRSDOS13_SYSTEM_FILE_COUNT = 15;

/**
 * The Hash Allocation Table sector info.
 */
export class TrsdosHitInfo {
    // 80 bytes for Model III, 128 bytes for Model I 2.7, 256 bytes for Models 1 and 4:
    public readonly hit: Uint8Array;
    // TRSDOS 1.3 and 2.7 only: the extent of each system file, indexed by its number (SYS0, SYS1, ...),
    // undefined where there's none. Empty for the other versions.
    public readonly systemFiles: (TrsdosExtent | undefined)[];
    // TRSDOS 2.7 only: the number of sectors in each system file, parallel to systemFiles, since 2.7's
    // table counts sectors rather than granules. Empty for the other versions, whose system files fill
    // their granules.
    public readonly systemFileSectorCounts: (number | undefined)[];

    constructor(hit: Uint8Array, systemFiles: (TrsdosExtent | undefined)[],
                systemFileSectorCounts: (number | undefined)[] = []) {

        this.hit = hit;
        this.systemFiles = systemFiles;
        this.systemFileSectorCounts = systemFileSectorCounts;
    }
}

/**
 * Decode the extents of TRSDOS 1.3's system files, which have no directory entries. The HIT sector
 * holds one two-byte extent for each at 0xE0, granule byte first, with 0xFF 0xFF for a missing file,
 * and the slot after the last holds 0xFF 0xFF. See "TRSDOS 1.3 system files" in FLOPPY_FORMATS.md.
 */
function decodeTrsdos13SystemFiles(binary: Uint8Array): (TrsdosExtent | undefined)[] {
    const systemFiles: (TrsdosExtent | undefined)[] = [];

    for (let i = 0; i < TRSDOS13_SYSTEM_FILE_COUNT; i++) {
        const granuleByte = binary[0xE0 + 2*i];
        const cylinderNumber = binary[0xE0 + 2*i + 1];
        const missing = granuleByte === 0xFF && cylinderNumber === 0xFF;
        // As in 1.3's directory entries, the count isn't less one.
        systemFiles.push(missing ? undefined : new TrsdosExtent(cylinderNumber, granuleByte >> 5, granuleByte & 0x1F));
    }

    return systemFiles;
}

/**
 * The number of system file slots in a TRSDOS 2.7DD/2.8 HIT sector, SYS0 through SYS23.
 */
const TRSDOS27_SYSTEM_FILE_COUNT = 24;

/**
 * Where TRSDOS 2.7DD/2.8's system file table starts in the HIT sector (SYSOFF in Tandy's SYSLOAD.SRC).
 */
const TRSDOS27_SYSTEM_FILE_TABLE = 0xD0;

/**
 * The 2.7 system file table's slot for one file: its extent in whole granules, and its length in sectors.
 */
interface Trsdos27SystemFileSlot {
    extent: TrsdosExtent;
    sectorCount: number;
}

/**
 * Decode the extents of TRSDOS 2.7DD/2.8's system files, which have no directory entries. The HIT sector
 * holds one two-byte slot for each at 0xD0, through SYS23 at 0xFE: a granule byte, then the cylinder. Unlike
 * 1.3's, the granule byte's low five bits count sectors, not granules, and a file runs on from its first
 * granule through as many sectors as that says, into the next cylinder if need be. A cylinder of 0xFF marks
 * a slot with no file (a data disk). See "TRSDOS 2.7 system files" in FLOPPY_FORMATS.md.
 */
function decodeTrsdos27SystemFiles(binary: Uint8Array, sectorsPerGranule: number): (Trsdos27SystemFileSlot | undefined)[] {
    const slots: (Trsdos27SystemFileSlot | undefined)[] = [];

    for (let i = 0; i < TRSDOS27_SYSTEM_FILE_COUNT; i++) {
        const granuleByte = binary[TRSDOS27_SYSTEM_FILE_TABLE + 2*i];
        const cylinderNumber = binary[TRSDOS27_SYSTEM_FILE_TABLE + 2*i + 1];
        const sectorCount = granuleByte & 0x1F;
        if (cylinderNumber === 0xFF || sectorCount === 0) {
            slots.push(undefined);
        } else {
            const granuleCount = Math.ceil(sectorCount / sectorsPerGranule);
            slots.push({extent: new TrsdosExtent(cylinderNumber, granuleByte >> 5, granuleCount), sectorCount});
        }
    }

    return slots;
}

/**
 * Decode the Hash Index Table sector.
 */
function decodeHitInfo(binary: Uint8Array, version: TrsdosVersion, sectorsPerGranule: number): TrsdosHitInfo {
    // One byte for each file.
    let hitLength: number;
    let systemFiles: (TrsdosExtent | undefined)[];
    let systemFileSectorCounts: (number | undefined)[] = [];
    switch (version) {
        case TrsdosVersion.V2_3:
            hitLength = 256;
            systemFiles = [];
            break;

        case TrsdosVersion.V1_3:
            hitLength = 80;
            systemFiles = decodeTrsdos13SystemFiles(binary);
            break;

        case TrsdosVersion.V2_7: {
            // Up to 16 entry sectors of 8 entries. The system file table starts at 0xD0.
            hitLength = 128;
            const slots = decodeTrsdos27SystemFiles(binary, sectorsPerGranule);
            systemFiles = slots.map(slot => slot?.extent);
            systemFileSectorCounts = slots.map(slot => slot?.sectorCount);
            break;
        }

        default:
            assertNever(version);
    }
    const hit = binary.subarray(0, hitLength);

    return new TrsdosHitInfo(hit, systemFiles, systemFileSectorCounts);
}

/**
 * One active slot of the directory: an entry, primary or extended, and where the HIT lists it.
 */
export interface TrsdosDirSlot {
    /**
     * The entry, after the decoder has named blank-named entries and linked extended entries to
     * their primaries (prevDirEntry and nextDirEntry).
     */
    dirEntry: TrsdosDirEntry;

    /**
     * The entry's position in the HIT (its DEC, the directory entry code).
     */
    hitIndex: number;

    /**
     * The HIT's byte for this slot, which should be the hash of the file's name. Undefined when the
     * HIT is ignored or can't be read.
     */
    hitByte: number | undefined;

    /**
     * Whether the entry's name was blank on disk. The decoder restores or invents a name for these,
     * so the name's hash can't be compared with the HIT byte.
     */
    nameWasBlank: boolean;
}

/**
 * How a deleted directory entry was found.
 */
export enum TrsdosDeletedKind {
    /**
     * Killed: bit 4 of byte 0 is clear and the HIT byte is 0, and the name is still there.
     */
    KILLED,

    /**
     * Bit 4 is set but the HIT byte is 0: left over from a directory sector copied over another (see
     * {@link Trsdos.getDirEntries}).
     */
    UNREACHABLE,
}

/**
 * Convert the enum to a string for the user.
 */
export function trsdosDeletedKindToString(kind: TrsdosDeletedKind): string {
    switch (kind) {
        case TrsdosDeletedKind.KILLED:
            return "killed";

        case TrsdosDeletedKind.UNREACHABLE:
            return "unreachable";

        default:
            assertNever(kind);
    }
}

/**
 * A primary directory entry of a deleted file, found by {@link Trsdos.getDeletedDirSlots}.
 */
export interface TrsdosDeletedDirSlot {
    /**
     * The primary entry, decoded as if it were live, and linked to its extended entries (when they
     * could be found).
     */
    dirEntry: TrsdosDirEntry;

    /**
     * How the entry was found.
     */
    kind: TrsdosDeletedKind;

    /**
     * The entry's position in the HIT (its DEC, the directory entry code).
     */
    hitIndex: number;

    /**
     * Whether byte 0 was 00 on disk. That's what most DOSes' KILL leaves of a plain visible file (10h),
     * whose attributes are then right, but TRSDOS 2.1's KILL also writes 00 after wiping the attributes,
     * so the protection level and the system and invisible bits may be wrong.
     */
    attributesUnknown: boolean;
}

/**
 * Where a directory entry's bytes are on the disk.
 */
export interface TrsdosDirEntryLocation {
    /**
     * The directory sector that holds the entry.
     */
    sectorPosition: SectorPosition;

    /**
     * The offset of the entry's first byte within that sector.
     */
    offset: number;
}

/**
 * The result of reading the directory: its slots and the files made from them.
 */
export interface TrsdosDirectory {
    /**
     * Every active slot, primary and extended, in directory order.
     */
    slots: TrsdosDirSlot[];

    /**
     * The primary entries, including system files and TRSDOS 1.3's synthesized ones. The entries
     * from slots are the same objects as in the slots.
     */
    files: TrsdosDirEntry[];
}

/**
 * Whether a directory entry's sector count (bytes 20 and 21) includes a partial last sector, as TRSDOS 2.3's
 * does, rather than leaving it out, as TRSDOS 1.3's, 2.7's, and 2.3B's do. Both the decoder and the writer
 * use this, so that what we write reads back the same size.
 *
 * @param version the layout of the disk.
 * @param lastSectorIsCounted the disk's own answer if it differs from its layout's (see
 * {@link Trsdos.lastSectorIsCounted}), or undefined to follow the layout.
 */
export function trsdosCountsLastSector(version: TrsdosVersion, lastSectorIsCounted: boolean | undefined): boolean {
    switch (version) {
        case TrsdosVersion.V2_3:
            return lastSectorIsCounted ?? true;

        case TrsdosVersion.V1_3:
        case TrsdosVersion.V2_7:
            return lastSectorIsCounted ?? false;

        default:
            assertNever(version);
    }
}

/**
 * Whether a DOS counts a partial last sector in its directory entries' sector count, for the DOSes that differ
 * from others with the same layout, or undefined for the ones that follow it (see {@link trsdosCountsLastSector}).
 * TRSDOS 2.3B leaves it out, unlike 2.3, and TRSDOS 1.1 and 1.2 count it, unlike 1.3. See "File sizes" in
 * FLOPPY_FORMATS.md.
 *
 * @param version the layout of the disk.
 * @param dosName the DOS that wrote the disk. If it may be one of several releases, they must all agree.
 */
function dosCountsLastSector(version: TrsdosVersion, dosName: DosName): boolean | undefined {
    if (dosName.family !== DosFamily.TRSDOS || dosName.versions.length === 0) {
        return undefined;
    }
    if (dosName.versions.every(release => release.is("2.3B"))) {
        return false;
    }
    if (version === TrsdosVersion.V1_3 && dosName.versions.every(release => release.is("1.1") || release.is("1.2"))) {
        return true;
    }
    return undefined;
}

/**
 * The full filename for a raw filename (8 + 3 characters, padded with spaces), without its
 * spaces. If the file has an extension, it's preceded by the specified separator.
 */
export function rawFilenameToFilename(rawFilename: string, extensionSeparator: string): string {
    const basename = rawFilename.substring(0, 8).trim();
    const extension = rawFilename.substring(8).trim();
    return basename + (extension === "" ? "" : extensionSeparator + extension);
}

/**
 * Single (valid) directory entry for a file.
 */
export class TrsdosDirEntry implements FloppyDirEntry {
    public readonly version: TrsdosVersion;
    public readonly flags: number;
    public readonly day: number;
    public readonly month: number;
    // Undefined if the file has no date, as with system files on TRSDOS 1.3 (which have no
    // directory entries) and on LDOS 5.3 and LS-DOS 6.3. See decodeDirEntry().
    public readonly year: number | undefined;
    // The time of day, only on LDOS 5.3, LS-DOS 6.3, MultiDOS 2.10, and MultiDOS 4.01 and later disks. See
    // decodeDirEntry().
    public readonly hour: number | undefined;
    public readonly minute: number | undefined;
    public readonly lastSectorSize: number;
    // Logical record length. I think this is unused.
    public readonly lrl: number;
    public readonly rawFilename: string;
    // Undefined for TRSDOS 1.3's system files, which have no directory entries, and on MultiDOS 4.01 and
    // later, which have only one password.
    public readonly updatePassword: number | undefined;
    // Undefined when the entry's bytes hold a time stamp instead (LDOS 5.3, LS-DOS 6.3, and MultiDOS 2.10).
    public readonly accessPassword: number | undefined;
    // This is the number of *full* sectors. It doesn't include a possible
    // additional partial sector of "lastSectorSize" bytes.
    public readonly sectorCount: number;
    // Directory entry code of the primary directory entry, if any.
    public readonly prevDec: number | undefined;
    // Directory entry code of the extended directory entry, if any.
    public readonly nextDec: number | undefined;
    // Link to previous (primary) directory entry.
    public prevDirEntry: TrsdosDirEntry | undefined = undefined;
    // Link to next (extended) directory entry.
    public nextDirEntry: TrsdosDirEntry | undefined = undefined;
    public readonly extents: TrsdosExtent[];
    // Bytes 0 and 1 of the entry as stored, whose bits mean different things to different DOSes (see
    // "Directory entries (2.3 family)" in FLOPPY_FORMATS.md). Byte 0 is before decodeDirEntry() clears a
    // MultiDOS primary entry's extended-entry bit, which {@link flags} has done. Undefined for TRSDOS 1.3's
    // system files, which have no directory entries.
    public readonly storedByte0: number | undefined;
    public readonly storedByte1: number | undefined;
    // Whether the sector count includes the partial last sector, when the DOS differs from its layout's
    // rule in getSize(): TRSDOS 2.3B has the 2.3 layout but counts only full sectors, as 1.3 and 2.7 do.
    // Undefined to follow the layout.
    public readonly lastSectorIsCounted: boolean | undefined;

    constructor(version: TrsdosVersion, flags: number, day: number, month: number, year: number | undefined,
                hour: number | undefined, minute: number | undefined,
                lastSectorSize: number, lrl: number,
                filename: string, updatePassword: number | undefined, accessPassword: number | undefined,
                sectorCount: number,
                prevDec: number | undefined,
                nextDec: number | undefined,
                extents: TrsdosExtent[],
                storedByte0: number | undefined = undefined,
                storedByte1: number | undefined = undefined,
                lastSectorIsCounted: boolean | undefined = undefined) {

        this.version = version;
        this.flags = flags;
        this.day = day;
        this.month = month;
        this.year = year;
        this.hour = hour;
        this.minute = minute;
        this.lastSectorSize = lastSectorSize;
        this.lrl = lrl;
        this.rawFilename = filename;
        this.updatePassword = updatePassword;
        this.accessPassword = accessPassword;
        this.sectorCount = sectorCount;
        this.prevDec = prevDec;
        this.nextDec = nextDec;
        this.extents = extents;
        this.storedByte0 = storedByte0;
        this.storedByte1 = storedByte1;
        this.lastSectorIsCounted = lastSectorIsCounted;
    }

    /**
     * Return a copy of this entry with a different name and everything else the same. The
     * prev/next entry links are not copied, since they're set later.
     */
    public withRawFilename(rawFilename: string): TrsdosDirEntry {
        return new TrsdosDirEntry(this.version, this.flags, this.day, this.month, this.year,
            this.hour, this.minute, this.lastSectorSize, this.lrl, rawFilename, this.updatePassword, this.accessPassword,
            this.sectorCount, this.prevDec, this.nextDec, this.extents, this.storedByte0, this.storedByte1,
            this.lastSectorIsCounted);
    }

    /**
     * Return a copy of this entry with a different stored byte 0 and everything else the same. The
     * prev/next entry links are not copied, since they're set later.
     */
    public withStoredByte0(storedByte0: number | undefined): TrsdosDirEntry {
        return new TrsdosDirEntry(this.version, this.flags, this.day, this.month, this.year,
            this.hour, this.minute, this.lastSectorSize, this.lrl, this.rawFilename, this.updatePassword, this.accessPassword,
            this.sectorCount, this.prevDec, this.nextDec, this.extents, storedByte0, this.storedByte1,
            this.lastSectorIsCounted);
    }

    /**
     * Get the protection level for the file.
     */
    public getProtectionLevel(): TrsdosProtectionLevel {
        return (this.flags & 0x07) as TrsdosProtectionLevel;
    }

    /**
     * Whether the file is hidden in a directory listing.
     */
    public isHidden(): boolean {
        return (this.flags & 0x08) !== 0;
    }

    /**
     * Whether the file has an entry in the HIT table. This bit is set to 0 when
     * deleting a file.
     */
    public isActive(): boolean {
        return (this.flags & 0x10) !== 0;
    }

    /**
     * Whether there should be limitations to how many times you can copy this file.
     * Other docs (maybe for LDOS) say that this indicates "Partitioned Data Set".
     */
    public hasBackupLimitation(): boolean {
        return (this.flags & 0x20) !== 0;
    }

    /**
     * Whether this is a system file (as opposed to user file).
     */
    public isSystemFile(): boolean {
        return (this.flags & 0x40) !== 0;
    }

    /**
     * Whether this is an extended entry (as opposed to primary entry). Each entry has a limited
     * number of extents, so subsequent extents are stored in extended entries.
     *
     * Never on TRSDOS 1.3, whose 48-byte entries hold 13 extents and have no extended entries. The
     * DOS opens and runs an entry that has bit 7 of the flag byte set, so it is a file like any
     * other. See "Bit 7 of the flag byte" in FLOPPY_FORMATS.md.
     */
    public isExtendedEntry(): boolean {
        return this.version !== TrsdosVersion.V1_3 && (this.flags & 0x80) !== 0;
    }

    /**
     * Get a user-visible string version of the flags.
     *
     * @param protectionNames which DOS's names to use for the protection level, from
     * {@link Trsdos.protectionNames}.
     */
    public getFlagsString(protectionNames: TrsdosProtectionNames): string {
        const parts: string[] = [];

        parts.push(trsdosProtectionLevelToString(this.getProtectionLevel(), protectionNames));
        if (this.isHidden()) {
            parts.push("hidden");
        }
        if (!this.isActive()) {
            // Should never happen.
            parts.push("inactive");
        }
        if (this.hasBackupLimitation()) {
            parts.push("limits");
        }
        if (this.isSystemFile()) {
            parts.push("system");
        }
        if (this.isExtendedEntry()) {
            parts.push("extended");
        }

        return "[" + parts.join(",") + "]";
    }

    /**
     * Get the basename (part before the period) of the filename.
     */
    public getBasename(): string {
        return this.rawFilename.substring(0, 8).trim();
    }

    /**
     * Get the extension of the filename.
     */
    public getExtension(): string {
        return this.rawFilename.substring(8).trim();
    }

    /**
     * Get the full filename (without the internal spaces of the raw filename). If the
     * file has an extension, it will be preceded by the specified separator.
     */
    public getFilename(extensionSeparator: string): string {
        return rawFilenameToFilename(this.rawFilename, extensionSeparator);
    }

    /**
     * Return the size of the file in bytes.
     */
    public getSize(): number {
        let size = this.sectorCount*BYTES_PER_SECTOR + this.lastSectorSize;

        // On model 1/4, the last sector size byte represents the size of the last sector, which is
        // counted in the sector count. On model 3 (and 2.7) it's in addition to the sector count.
        // A count of zero can't include it, so then the byte is the whole size.
        const lastSectorIsCounted = trsdosCountsLastSector(this.version, this.lastSectorIsCounted);
        if (lastSectorIsCounted && this.lastSectorSize > 0 && this.sectorCount > 0) {
            size -= BYTES_PER_SECTOR;
        }

        return size;
    }

    /**
     * Whether the entry has a date. A month of zero means that no date was set (or the DOS has no dates),
     * whatever the year bits say: a blank entry's year bits read as the DOS's first year. See the
     * directory entry layout in FLOPPY_FORMATS.md.
     */
    public hasDate(): boolean {
        return this.year !== undefined && this.month !== 0;
    }

    /**
     * Return the date in DD/MM/YYYY format, where the day is blank if the DOS records none (as TRSDOS 1.3 doesn't), followed
     * by the time in HH:MM format if the entry has one. Empty if the file has no date.
     */
    public getFullDateString(): string {
        if (!this.hasDate() || this.year === undefined) {
            return "";
        }
        return (this.day === 0 ? "   " : this.day.toString().padStart(2, "0") + "/") +
            this.month.toString().padStart(2, "0") + "/" +
            this.year.toString() +
            (this.hour === undefined || this.minute === undefined ? "" :
                " " + this.hour.toString().padStart(2, "0") + ":" + this.minute.toString().padStart(2, "0"));
    }

    /**
     * Return the date (and time, if known) as an object, or undefined if the file has no date (see
     * {@link hasDate}). A missing day (zero, as on TRSDOS 1.3) becomes the first, rather than rolling
     * back into the previous month.
     */
    public getDate(): Date | undefined {
        if (!this.hasDate() || this.year === undefined) {
            return undefined;
        }
        const day = this.day === 0 ? 1 : this.day;
        return new Date(this.year, this.month - 1, day, this.hour ?? 0, this.minute ?? 0);
    }

    /**
     * The precision of {@link getDate}: the month if the DOS records no day (TRSDOS 1.3, LDOS 5.1), the minute if
     * the entry has a time stamp (LDOS 5.3, LS-DOS 6.3, MultiDOS), and otherwise the day. A stamp of exactly 00:00 is
     * taken as no time (the DOS stamps a date given without a time that way, and a real midnight is rare), so it's the
     * day.
     */
    public getDatePrecision(): DatePrecision {
        if (this.day === 0) {
            return DatePrecision.MONTH;
        }
        if (this.hour !== undefined && this.minute !== undefined && (this.hour !== 0 || this.minute !== 0)) {
            return DatePrecision.MINUTE;
        }
        return DatePrecision.DAY;
    }
}

/**
 * Where a disk's directory entries keep a file's date and time, and so which of bytes 1, 2, and 16 to 19
 * hold passwords. See {@link decodeDirEntry}.
 */
export enum TrsdosDateForm {
    /**
     * The date in bytes 1 and 2, the update password in bytes 16 and 17, and the access password in bytes
     * 18 and 19, with no time. Most DOSes, MultiDOS 1.x and 2.00 among them.
     */
    BYTES_1_AND_2,

    /**
     * As {@link BYTES_1_AND_2}, except that bytes 18 and 19 can hold a time stamp in place of the access
     * password (LDOS 5.3 and LS-DOS 6.3; see {@link Trsdos.hasTimeStamps}).
     */
    LDOS_TIME_STAMP,

    /**
     * MultiDOS 2.10: as {@link BYTES_1_AND_2}, but bytes 18 and 19 always hold a time stamp, and there's no
     * access password.
     */
    MULTIDOS_2_10,

    /**
     * MultiDOS 4.01 and later, and Esoteric: the one password in bytes 1 and 2, and the date and time in bytes
     * 16 to 19.
     */
    MULTIDOS_4,

    /**
     * NEWDOS/86 and NEWDOS/90: the date in bytes 1 and 2 in a form of their own, with no time. The day is in
     * bits 0-4 of byte 1 (zero for no date), whose bit 5 is still NEWDOS/80's written flag; the month is in the
     * low nibble of byte 2 and the year less 1986 in its high nibble. See "NEWDOS/86 and NEWDOS/90 file dates"
     * in FLOPPY_FORMATS.md.
     */
    NEWDOS_86,
}

/**
 * Whether directory entries in this form can hold a time of day.
 */
export function trsdosDateFormHasTimes(dateForm: TrsdosDateForm): boolean {
    switch (dateForm) {
        case TrsdosDateForm.BYTES_1_AND_2:
        case TrsdosDateForm.NEWDOS_86:
            return false;
        case TrsdosDateForm.LDOS_TIME_STAMP:
        case TrsdosDateForm.MULTIDOS_2_10:
        case TrsdosDateForm.MULTIDOS_4:
            return true;
        default:
            assertNever(dateForm);
    }
}

/**
 * Where a disk's directory entries keep their dates, from the rules of the DOS it names and whether its GAT
 * says LDOS 5.3 or LS-DOS 6.3. The MultiDOS releases are told apart by the same rule sets that the writer
 * uses, so that the two read an entry the same way.
 *
 * @param ruleSet the rule set of the disk's DOS (see {@link ruleSetForDisk}), or undefined if it has none.
 * @param hasTimeStamps whether the disk is an LDOS 5.3 or LS-DOS 6.3 disk (see {@link Trsdos.hasTimeStamps}).
 * @param multidosPartition whether the volume is a partition of a MultiDOS hard disk (see
 * {@link Trsdos.multidosPartition}). The releases that have hard disks (5.10 on) and Esoteric all keep 4.01's
 * form, so a data partition, which names no release, gets it too.
 * @param newdos86 whether the disk names NEWDOS/86 or NEWDOS/90, which are written under NEWDOS/80's rules but
 * keep a date in bytes 1 and 2 that NEWDOS/80 doesn't.
 */
function dateFormFor(ruleSet: TrsdosRuleSet | undefined, hasTimeStamps: boolean,
                     multidosPartition: boolean, newdos86: boolean): TrsdosDateForm {
    if (newdos86) {
        return TrsdosDateForm.NEWDOS_86;
    }
    switch (ruleSet) {
        case TrsdosRuleSet.MULTIDOS_2_10:
            return TrsdosDateForm.MULTIDOS_2_10;
        case TrsdosRuleSet.MULTIDOS_4:
            return TrsdosDateForm.MULTIDOS_4;
        case TrsdosRuleSet.TRSDOS_2:
        case TrsdosRuleSet.TRSDOS_2_3B:
        case TrsdosRuleSet.TRSDOS_1_3:
        case TrsdosRuleSet.LDOS_5:
        case TrsdosRuleSet.TRSDOS_6:
        case TrsdosRuleSet.DOSPLUS:
        case TrsdosRuleSet.TRSDOS_2_7:
        case TrsdosRuleSet.NEWDOS_80:
        case TrsdosRuleSet.MULTIDOS:
        case TrsdosRuleSet.DOSPLUS_IV:
        case undefined:
            return multidosPartition ? TrsdosDateForm.MULTIDOS_4 :
                hasTimeStamps ? TrsdosDateForm.LDOS_TIME_STAMP : TrsdosDateForm.BYTES_1_AND_2;
        default:
            assertNever(ruleSet);
    }
}

// The year that NEWDOS/86's and NEWDOS/90's file dates count from.
const NEWDOS_86_FIRST_YEAR = 1986;

/**
 * Decodes a directory entry from a 32- or 48-byte chunk, undefined if the directory entry is not active,
 * or a decoding error.
 *
 * @param hitHash the entry's HIT byte, or undefined if unknown. Used to tell a primary entry with
 * its extended-entry bit set from a real extended entry.
 * @param dateForm where the disk's entries keep the date and time (see {@link Trsdos.dateForm}).
 * @param lastSectorIsCounted whether the sector count includes a partial last sector, or undefined to
 * follow the layout (see {@link Trsdos.lastSectorIsCounted}).
 */
export function decodeDirEntry(binary: Uint8Array, geometry: VolumeGeometry, version: TrsdosVersion,
                        hitHash: number | undefined, dateForm: TrsdosDateForm,
                        lastSectorIsCounted: boolean | undefined = undefined): TrsdosDirEntry | undefined | string {

    let flags = binary[0];
    if ((flags & 0x10) === 0) { // TODO merge with isActive().
        // Don't parse an inactive entry, it might be corrupted.
        return undefined;
    }

    const filename = decodeAscii(binary.subarray(5, 16));
    if (filename === undefined) {
        return "can't decode directory entry filename";
    }

    // Some MultiDOS disks set the extended-entry bit on every entry, presumably to hide the
    // files from DIR and COPY, though the DOS still finds them through the HIT. An extended
    // entry has no name of its own, and its HIT byte is its primary entry's hash, so an entry
    // whose own non-blank name matches its HIT byte is a primary entry.
    const isPrimaryWithExtendedBit = version === TrsdosVersion.V2_3 && (flags & 0x80) !== 0 &&
        hitHash !== undefined && filename.trim() !== "" && hashForFilename(filename) === hitHash;
    if (isPrimaryWithExtendedBit) {
        flags &= 0x7F;
    }

    // DEC to previous entry, if we're an extended entry. TRSDOS 1.3 has none, and byte 1 is its month.
    const prevDec = version !== TrsdosVersion.V1_3 && (flags & 0x80) !== 0 ? binary[1] : undefined;

    // Date.
    let month = binary[1] & 0x0F;
    // binary[1] has a few extra bits on Model 1/4 that we don't care about.

    // Date info.
    let day: number;
    // Undefined for no date.
    let year: number | undefined;
    switch (version) {
        case TrsdosVersion.V2_3:
            day = binary[2] >> 3;
            year = (binary[2] & 0x07) + 1980;
            break;

        case TrsdosVersion.V1_3:
        case TrsdosVersion.V2_7:
            // No day, and the year is the whole byte minus 1900.
            day = 0;
            year = binary[2] + 1900;
            break;

        default:
            assertNever(version);
    }

    // Number of bytes on last sector.
    const lastSectorSize = binary[3];

    // Logical record length.
    const lrl = ((binary[4] - 1) & 0xFF) + 1; // 0 -> 256.

    // Password hashes, little endian.
    let updatePassword: number | undefined = word(binary[17], binary[16]);
    let accessPassword: number | undefined = word(binary[19], binary[18]);

    let hour: number | undefined = undefined;
    let minute: number | undefined = undefined;
    switch (dateForm) {
        case TrsdosDateForm.BYTES_1_AND_2:
            break;

        case TrsdosDateForm.LDOS_TIME_STAMP:
            // LDOS 5.3 and LS-DOS 6.3 replace the access password with a time stamp, big endian: bits
            // 15-11 the hour, bits 10-5 the minute, and bits 4-0 the year minus 1980, whose low three bits
            // repeat byte 2's. An entry that still has the blank password hash is in the old style, with
            // only a date; COPY and BACKUP convert those. See "Time stamps (LDOS 5.3 and LS-DOS 6.3)" in
            // FLOPPY_FORMATS.md.
            if ((flags & 0x40) !== 0) {
                // Some system files keep something other than a time stamp here, which can look like one.
                // Nobody needs their dates, so leave them undated rather than risk a wrong date.
                year = undefined;
            } else if (accessPassword !== TRSDOS_BLANK_PASSWORD_HASH) {
                const timeStamp = word(binary[18], binary[19]);
                const stampHour = timeStamp >> 11;
                const stampMinute = (timeStamp >> 5) & 0x3F;
                const stampYear = timeStamp & 0x1F;
                // A few files keep a password hash here, or a time whose year doesn't match byte 2's.
                const isTimeStamp = month >= 1 && month <= 12 && stampHour < 24 && stampMinute < 60 &&
                    (stampYear & 0x07) === (binary[2] & 0x07);
                if (isTimeStamp) {
                    hour = stampHour;
                    minute = stampMinute;
                    year = 1980 + stampYear;
                    accessPassword = undefined;
                }
            }
            break;

        case TrsdosDateForm.MULTIDOS_2_10:
            // MultiDOS 2.10 keeps a time stamp in bytes 18 and 19 of every entry, system files included, in
            // LDOS 5.3's form (big endian: the hour, the minute, and the year minus 1980), and has no access
            // password. Its DIR shows the stamp's hour and minute, and takes the year's two high bits from the
            // stamp and the three low ones from byte 2, whatever the stamp holds, even a password hash. A stamp
            // whose hour or minute is out of range (DIR shows 31:63 for FF FF) gives no time, and the date stays
            // as bytes 1 and 2 have it. See "MultiDOS 2.10: time stamps in bytes 18 and 19" in FLOPPY_FORMATS.md.
            if (prevDec === undefined) {
                accessPassword = undefined;
                const timeStamp = word(binary[18], binary[19]);
                const stampHour = timeStamp >> 11;
                const stampMinute = (timeStamp >> 5) & 0x3F;
                if (stampHour < 24 && stampMinute < 60) {
                    hour = stampHour;
                    minute = stampMinute;
                    year = 1980 + ((timeStamp & 0x18) | (binary[2] & 0x07));
                }
            }
            break;

        case TrsdosDateForm.MULTIDOS_4:
            // MultiDOS 4.01 and later, and Esoteric, keep their one password in bytes 1 and 2 (which a 1.x
            // entry's date would read as 06/08/1982 when blank) and the date and time in bytes 16 to 19, each a
            // big-endian word in MS-DOS's form: (year - 1980) << 9 | month << 5 | day, and hour << 11 | minute
            // << 5 | seconds / 2. Bit 15 of the date (bit 7 of byte 16) isn't part of it: MultiDOS's CLOSE sets
            // it to mark a MEGADISK/XMEMDISK file, so it's masked. An entry with zeros there (or anything that
            // isn't a date) has no date. See "MultiDOS 4.01 and later: dates in bytes 16 to 19" in
            // FLOPPY_FORMATS.md.
            if (prevDec === undefined) {
                accessPassword = word(binary[2], binary[1]);
                updatePassword = undefined;
                const dateWord = word(binary[16], binary[17]) & 0x7FFF;
                const timeWord = word(binary[18], binary[19]);
                const dateMonth = (dateWord >> 5) & 0x0F;
                const dateDay = dateWord & 0x1F;
                const timeHour = timeWord >> 11;
                const timeMinute = (timeWord >> 5) & 0x3F;
                const isDate = dateMonth >= 1 && dateMonth <= 12 && dateDay >= 1 && timeHour < 24 &&
                    timeMinute < 60 && (timeWord & 0x1F) < 30;
                month = isDate ? dateMonth : 0;
                day = isDate ? dateDay : 0;
                year = isDate ? 1980 + (dateWord >> 9) : undefined;
                hour = isDate ? timeHour : undefined;
                minute = isDate ? timeMinute : undefined;
            }
            break;

        case TrsdosDateForm.NEWDOS_86:
            // NEWDOS/86 and NEWDOS/90 keep the day in bits 0-4 of byte 1 (zero for no date; bit 5 is the written
            // flag, which DIR shows as U), the month in the low nibble of byte 2, and the year less 1986 in its
            // high nibble, so 1986 to 2001. Their DATE command doesn't check a date, so the fields can hold any
            // value that fits. See "NEWDOS/86 and NEWDOS/90 file dates" in FLOPPY_FORMATS.md.
            if (prevDec === undefined) {
                day = binary[1] & 0x1F;
                month = binary[2] & 0x0F;
                year = day === 0 ? undefined : NEWDOS_86_FIRST_YEAR + (binary[2] >> 4);
            }
            break;

        default:
            assertNever(dateForm);
    }

    // Number of sectors in the file. Little endian.
    const sectorCount = word(binary[21], binary[20]);

    // Number of extents listed in the directory entry.
    let extentsCount: number;
    switch (version) {
        case TrsdosVersion.V2_3:
        case TrsdosVersion.V2_7:
            extentsCount = 5;
            break;

        case TrsdosVersion.V1_3:
            extentsCount = 13;
            break;

        default:
            assertNever(version);
    }

    // Byte offsets.
    const extentsStart = 22;
    const extentsEnd = extentsStart + 2*extentsCount; // Two bytes per extent.
    const extents = decodeExtents(binary, extentsStart, extentsEnd, geometry, version);
    if (typeof extents === "string") {
        // Not a TRSDOS disk.
        return extents;
    }

    // On model 1/4 (and 2.7) bytes 30 and 31 point to extended directory entry, if any.
    let hasNextDecLink: boolean;
    switch (version) {
        case TrsdosVersion.V2_3:
        case TrsdosVersion.V2_7:
            hasNextDecLink = true;
            break;

        case TrsdosVersion.V1_3:
            hasNextDecLink = false;
            break;

        default:
            assertNever(version);
    }
    const nextDec = hasNextDecLink && binary[30] === 0xFE ? binary[31] : undefined;

    return new TrsdosDirEntry(version, flags, day, month, year, hour, minute, lastSectorSize, lrl, filename,
        updatePassword, accessPassword, sectorCount, prevDec, nextDec, extents, binary[0], binary[1],
        lastSectorIsCounted);
}

/**
 * The time of day and year that LDOS 5.3 and LS-DOS 6.3 keep in directory bytes 18-19 in place of
 * the access password. See "Time stamps (LDOS 5.3 and LS-DOS 6.3)" in FLOPPY_FORMATS.md.
 */
export interface Trsdos23TimeStamp {
    /**
     * The hour, 0 to 23.
     */
    hour: number;

    /**
     * The minute, 0 to 59.
     */
    minute: number;

    /**
     * The year, 1980 to 2011. Byte 2 of the entry must hold the year's low three bits.
     */
    year: number;
}

/**
 * The fields of a primary directory entry in the TRSDOS 2.3 family, as {@link encodeTrsdos23DirEntry}
 * writes them. Each is the raw value that goes in the entry, so that the caller (which knows
 * the DOS's rules) decides what the bytes mean. See "Directory entries (2.3 family)" in FLOPPY_FORMATS.md.
 */
export interface Trsdos23DirEntryFields {
    /**
     * Byte 0: the in-use, system and invisible bits and the protection level.
     */
    flags: number;

    /**
     * Byte 1: on the LDOS line the date flags and the month; on TRSDOS 2.7 the month; zero elsewhere.
     */
    byte1: number;

    /**
     * Byte 2: on the LDOS line the day and the low three bits of the year; on TRSDOS 2.7 the year minus 1900;
     * zero elsewhere.
     */
    byte2: number;

    /**
     * Byte 3: the offset of the end of file within the last sector (0 when it ends on a sector boundary).
     */
    eofOffset: number;

    /**
     * Byte 4: the logical record length, where 256 is stored as 0.
     */
    lrl: number;

    /**
     * Bytes 5-15: the name and extension, space padded, 11 characters.
     */
    rawFilename: string;

    /**
     * Bytes 16-17: the update (owner) password hash.
     */
    updatePassword: number;

    /**
     * Bytes 18-19: the access (user) password hash. Ignored if {@link timeStamp} is given.
     */
    accessPassword: number;

    /**
     * Bytes 18-19 as a time stamp, in place of the access password, or undefined to write the access password.
     */
    timeStamp?: Trsdos23TimeStamp | undefined;

    /**
     * Bytes 20-21: the number of sectors, counting a partly filled last sector.
     */
    sectorCount: number;

    /**
     * Bytes 22-29: up to four extents.
     */
    extents: AllocatedExtent[];

    /**
     * Bytes 30-31: the DEC of the extended entry that continues the file, or undefined for none.
     */
    nextDec: number | undefined;

    /**
     * What an extent's granule count is stored less: 1 in the 2.3 family (the default), and 0 on TRSDOS 2.7's
     * layout, which uses this entry with the count stored as it is.
     */
    granuleCountBasis?: 0 | 1 | undefined;
}

/**
 * Write up to four extents into bytes 22-29 of a 2.3-family directory entry, as the decoder reads them.
 *
 * @param binary the entry's 32 bytes.
 * @param extents the extents, at most four.
 * @param granuleCountBasis what each granule count is stored less (see {@link Trsdos23DirEntryFields}).
 * @throws Error if an extent doesn't fit its two bytes.
 */
function writeTrsdos23Extents(binary: Uint8Array, extents: AllocatedExtent[], granuleCountBasis: 0 | 1): void {
    extents.forEach((extent, i) => {
        const storedCount = extent.granuleCount - granuleCountBasis;
        if (extent.granuleCount < 1 || storedCount > 0x1F || extent.granuleOffset < 0 ||
            extent.granuleOffset > 7 || extent.lump < 0 || extent.lump > 0xFD) {

            throw new Error(`Extent ${i} (lump ${extent.lump}, granule ${extent.granuleOffset}, ` +
                `count ${extent.granuleCount}) doesn't fit in a directory entry`);
        }
        binary[22 + 2*i] = extent.lump;
        binary[23 + 2*i] = (extent.granuleOffset << 5) | storedCount;
    });
}

/**
 * Pack a time stamp into the 16-bit value that LDOS 5.3 and LS-DOS 6.3 keep in directory bytes 18-19,
 * high byte first: the hour in bits 15-11, the minute in bits 10-5, and the year minus 1980 in bits 4-0.
 * See "Time stamps (LDOS 5.3 and LS-DOS 6.3)" in FLOPPY_FORMATS.md.
 */
export function trsdos23TimeStampToWord(timeStamp: Trsdos23TimeStamp): number {
    return (timeStamp.hour << 11) | (timeStamp.minute << 5) | ((timeStamp.year - 1980) & 0x1F);
}

/**
 * Build the 32 bytes of a primary directory entry in the TRSDOS 2.3 family, the inverse of what
 * {@link decodeDirEntry} reads. Unused extents are 0xFF, and so is the link when there's none. The
 * fields aren't interpreted, only checked to fit their bytes.
 *
 * @param fields the entry's fields.
 * @return the entry's bytes.
 * @throws Error if a field doesn't fit, such as more than four extents.
 */
export function encodeTrsdos23DirEntry(fields: Trsdos23DirEntryFields): Uint8Array {
    if (fields.rawFilename.length !== 11) {
        throw new Error(`The raw file name "${fields.rawFilename}" isn't 11 characters`);
    }
    if (fields.extents.length > 4) {
        throw new Error(`A directory entry holds 4 extents, not ${fields.extents.length}`);
    }
    if (fields.sectorCount < 0 || fields.sectorCount > 0xFFFF) {
        throw new Error(`The sector count ${fields.sectorCount} doesn't fit in 16 bits`);
    }

    const binary = new Uint8Array(32);
    binary[0] = fields.flags;
    binary[1] = fields.byte1;
    binary[2] = fields.byte2;
    binary[3] = fields.eofOffset;
    binary[4] = fields.lrl & 0xFF;
    for (let i = 0; i < 11; i++) {
        binary[5 + i] = fields.rawFilename.charCodeAt(i);
    }
    binary[16] = fields.updatePassword & 0xFF;
    binary[17] = fields.updatePassword >> 8;
    if (fields.timeStamp === undefined) {
        binary[18] = fields.accessPassword & 0xFF;
        binary[19] = fields.accessPassword >> 8;
    } else {
        // Big endian, unlike the password.
        const stamp = trsdos23TimeStampToWord(fields.timeStamp);
        binary[18] = stamp >> 8;
        binary[19] = stamp & 0xFF;
    }
    binary[20] = fields.sectorCount & 0xFF;
    binary[21] = fields.sectorCount >> 8;

    binary.fill(0xFF, 22, 32);
    writeTrsdos23Extents(binary, fields.extents, fields.granuleCountBasis ?? 1);
    if (fields.nextDec !== undefined) {
        binary[30] = 0xFE;
        binary[31] = fields.nextDec;
    }

    return binary;
}

/**
 * Byte 0 of an extended directory entry (FXDE) in the TRSDOS 2.3 family: the extended-entry bit
 * (bit 7) and the in-use bit (bit 4), and nothing else. See "Directory entries (2.3 family)" in
 * FLOPPY_FORMATS.md.
 */
export const TRSDOS_23_EXTENDED_ENTRY_FLAGS = 0x90;

/**
 * The fields of an extended directory entry (FXDE) in the TRSDOS 2.3 family, as
 * {@link encodeTrsdos23ExtendedDirEntry} writes them.
 */
export interface Trsdos23ExtendedDirEntryFields {
    /**
     * Byte 1: the DEC of the entry before this one in the file's chain: the primary entry for the
     * first FXDE, and the previous FXDE for the later ones.
     */
    prevDec: number;

    /**
     * Bytes 22-29: up to four more extents of the file.
     */
    extents: AllocatedExtent[];

    /**
     * Bytes 30-31: the DEC of the next FXDE in the chain, or undefined for the last.
     */
    nextDec: number | undefined;
}

/**
 * Build the 32 bytes of an extended directory entry (FXDE) in the TRSDOS 2.3 family, the inverse of
 * what {@link decodeDirEntry} reads for an entry with bit 7 set. Every byte the FXDE doesn't use
 * (2-21) is zero, which is what LDOS 5 and DOSPLUS write ("Directory entries (2.3 family)" in
 * FLOPPY_FORMATS.md). Unused extents are 0xFF, and so is the link when there's none.
 *
 * @param fields the entry's fields.
 * @return the entry's bytes.
 * @throws Error if a field doesn't fit, such as more than four extents.
 */
export function encodeTrsdos23ExtendedDirEntry(fields: Trsdos23ExtendedDirEntryFields): Uint8Array {
    if (fields.extents.length > 4) {
        throw new Error(`A directory entry holds 4 extents, not ${fields.extents.length}`);
    }
    if (fields.prevDec < 0 || fields.prevDec > 0xFF) {
        throw new Error(`The previous DEC ${fields.prevDec} doesn't fit in a byte`);
    }

    const binary = new Uint8Array(32);
    binary[0] = TRSDOS_23_EXTENDED_ENTRY_FLAGS;
    binary[1] = fields.prevDec;

    binary.fill(0xFF, 22, 32);
    writeTrsdos23Extents(binary, fields.extents, 1);
    if (fields.nextDec !== undefined) {
        binary[30] = 0xFE;
        binary[31] = fields.nextDec;
    }

    return binary;
}

/**
 * The most extents that a TRSDOS 1.3 directory entry holds, which is all a file can have since 1.3 has
 * no extended entries. See "Directory entries (TRSDOS 1.3)" in FLOPPY_FORMATS.md.
 */
export const TRSDOS_13_EXTENTS_PER_ENTRY = 13;

/**
 * The 16-bit hash of a blank password under TRSDOS 1.3's own hash, which is what a 1.3 directory entry
 * holds when the file has no password. The algorithm is {@link hashTrsdos13Password}'s; see "Password
 * hashes" in FLOPPY_FORMATS.md.
 */
export const TRSDOS_13_BLANK_PASSWORD_HASH = 0x5CEF;

/**
 * The 16-bit hash of a blank password under TRSDOS 2.7 and 2.8's own hash, which is what their directory
 * entries hold when the file has no password (stored CD 40). See "Password hashes" in FLOPPY_FORMATS.md.
 */
export const TRSDOS_27_BLANK_PASSWORD_HASH = 0x40CD;

/**
 * The fields of a TRSDOS 1.3 directory entry, as {@link encodeTrsdos13DirEntry} writes them. Each is
 * the raw value that goes in the entry, so that the caller (which knows the DOS's rules) decides
 * what the bytes mean. See "Directory entries (TRSDOS 1.3)" in FLOPPY_FORMATS.md.
 */
export interface Trsdos13DirEntryFields {
    /**
     * Byte 0: the in-use, system, limited-backup and invisible bits and the protection level.
     */
    flags: number;

    /**
     * Byte 1: the month of the file's creation, 0 for none.
     */
    month: number;

    /**
     * Byte 2: the year of the file's creation minus 1900.
     */
    year: number;

    /**
     * Byte 3: the offset of the end of file within the sector after the full ones (0 when the file
     * ends on a sector boundary).
     */
    eofOffset: number;

    /**
     * Byte 4: the logical record length, where 256 is stored as 0.
     */
    lrl: number;

    /**
     * Bytes 5-15: the name and extension, space padded, 11 characters.
     */
    rawFilename: string;

    /**
     * Bytes 16-17: the update (owner) password hash.
     */
    updatePassword: number;

    /**
     * Bytes 18-19: the access (user) password hash.
     */
    accessPassword: number;

    /**
     * Bytes 20-21: the number of full sectors in the file, not counting a partly filled last one.
     */
    sectorCount: number;

    /**
     * Bytes 22-47: up to 13 extents, each with a granule count of 1 to 31.
     */
    extents: AllocatedExtent[];
}

/**
 * Build the 48 bytes of a TRSDOS 1.3 directory entry, the inverse of what {@link decodeDirEntry}
 * reads for that version. Unused extent bytes are 0xFF, as TRSDOS 1.3 leaves them in a new
 * entry. The fields aren't interpreted, only checked to fit their bytes.
 *
 * @param fields the entry's fields.
 * @return the entry's bytes.
 * @throws Error if a field doesn't fit, such as more than 13 extents or an extent of 32 granules.
 */
export function encodeTrsdos13DirEntry(fields: Trsdos13DirEntryFields): Uint8Array {
    if (fields.rawFilename.length !== 11) {
        throw new Error(`The raw file name "${fields.rawFilename}" isn't 11 characters`);
    }
    if (fields.extents.length > TRSDOS_13_EXTENTS_PER_ENTRY) {
        throw new Error(`A TRSDOS 1.3 directory entry holds ${TRSDOS_13_EXTENTS_PER_ENTRY} extents, ` +
            `not ${fields.extents.length}`);
    }
    if (fields.sectorCount < 0 || fields.sectorCount > 0xFFFF) {
        throw new Error(`The sector count ${fields.sectorCount} doesn't fit in 16 bits`);
    }
    if (fields.month < 0 || fields.month > 0xFF || fields.year < 0 || fields.year > 0xFF) {
        throw new Error(`The date (month ${fields.month}, year ${fields.year}) doesn't fit in the entry`);
    }

    const binary = new Uint8Array(48);
    binary[0] = fields.flags;
    binary[1] = fields.month;
    binary[2] = fields.year;
    binary[3] = fields.eofOffset;
    binary[4] = fields.lrl & 0xFF;
    for (let i = 0; i < 11; i++) {
        binary[5 + i] = fields.rawFilename.charCodeAt(i);
    }
    binary[16] = fields.updatePassword & 0xFF;
    binary[17] = fields.updatePassword >> 8;
    binary[18] = fields.accessPassword & 0xFF;
    binary[19] = fields.accessPassword >> 8;
    binary[20] = fields.sectorCount & 0xFF;
    binary[21] = fields.sectorCount >> 8;

    binary.fill(0xFF, 22, 48);
    fields.extents.forEach((extent, i) => {
        // The count is stored as is (not less one) in five bits, so 1 to 31.
        if (extent.granuleCount < 1 || extent.granuleCount > 31 || extent.granuleOffset < 0 ||
            extent.granuleOffset > 7 || extent.lump < 0 || extent.lump > 0xFD) {

            throw new Error(`Extent ${i} (lump ${extent.lump}, granule ${extent.granuleOffset}, ` +
                `count ${extent.granuleCount}) doesn't fit in a directory entry`);
        }
        binary[22 + 2*i] = extent.lump;
        binary[23 + 2*i] = (extent.granuleOffset << 5) | extent.granuleCount;
    });

    return binary;
}

/**
 * The directory's lump as a boot sector gives it, or undefined if the sector isn't a 2.3-family one (byte 1
 * is not 0xFE). Byte 2, masked with 0x7F, is how the DOS finds its directory: the cylinder, or NEWDOS/80's
 * starting lump. See "Evidence that turned out to be reliable" in FLOPPY_FORMATS.md.
 *
 * @param data the bytes of the boot sector (cylinder 0, side 0, the first sector).
 */
export function bootSectorDirLump(data: Uint8Array): number | undefined {
    if (data.length < 3 || data[1] !== 0xFE) {
        return undefined;
    }
    return data[2] & 0x7F;
}

/**
 * A TRSDOS diskette.
 *
 * We access physical disks with (cylinder,side,sector number) tuples. This would work for TRSDOS too,
 * except that NEWDOS/80 introduced the concept of "lumps" to replace cylinders. They did this
 * to solve the problem of having 5-sector granules on double-density disks. This size worked
 * on single-density disks (10 sectors per track), but on double-density disks (18 sectors per track)
 * the track or cylinder was no longer a multiple of 5 sectors. TRSDOS 1.3 (Model III) solved this problem
 * by changing the size of the granule, LDOS solved it by making the granule size configurable in
 * the GAT, and NEWDOS/80 solved it by keeping 5-sector granules but using logical cylinders (called
 * "lumps") that didn't match up with physical ones.
 *
 * Since the lump model is flexible enough to also model physical cylinders, we use it in the
 * Trsdos class as our logical sector position. We model the floppy as having a continuous sequence
 * of sectors, starting with cylinder 0, side 0, first sector, continuing through the end of that track,
 * flipping to side 1 if it's used by the DOS on that disk, then going back to side 0 on the next cylinder.
 * (On NEWDOS/80 disks, the first cylinder is skipped if its density or sector count differs from the rest
 * of the disk, which makes it bootable by the Model I ROM. In the other DOSes a lump is always a physical
 * cylinder, so nothing is skipped.)
 *
 * The position of sectors is then logically described with (lump,granule,sector index) tuples. Note that
 * here the sector is an _index_ (0-based) within the granule, whereas the physical tuple above uses
 * sector _numbers_, which are labels recorded in the sector IDAM. (The latter are zero-based on TRSDOS 2.3-based
 * systems and 1-based on TRSDOS 1.3-based systems.)
 *
 * See the {@link Trsdos.logicalToPhysical} method for the mapping from logical to physical sectors.
 */
export class Trsdos implements FloppyFileSystem<TrsdosDirEntry> {
    public readonly disk: DiskVolume;
    public readonly geometry: VolumeGeometry;
    public readonly version: TrsdosVersion;
    public readonly allocationSides: number;
    public readonly granulesPerLump: number;
    public readonly sectorsPerGranule: number;
    public readonly dirLumpNumber: number;
    public readonly granulesPerDir: number;
    public readonly firstDataCylinder: number;
    /**
     * Whether this candidate reads the directory without its HIT, because the HIT sector is missing or
     * holds something else (see decodeTrsdos()). Every entry in use is then a file, and entries count
     * as evidence by decoding cleanly rather than by matching their hashes.
     */
    public readonly hitIgnored: boolean;
    /**
     * Whether this candidate accepts a GAT that can't be read at all, or whose name and date are garbage, because
     * the GAT sector is damaged or holds something else (see decodeTrsdos()). The HIT must then vouch for the
     * directory, along with DIR/SYS if there is one.
     */
    public readonly gatTextIgnored: boolean;
    /**
     * For a partition of a NEWDOS/80 hard disk, what its PDRIVE slot and HIT say about its layout;
     * undefined for every other volume. See {@link Newdos80PartitionLayout}.
     */
    public readonly newdos80Partition: Newdos80PartitionLayout | undefined;
    /**
     * Whether this is a partition of a MultiDOS hard disk (see findMultidosPartitions()). Its data
     * partitions carry nothing that names a DOS, so one that names none is taken to be MultiDOS's or
     * Esoteric's, as their floppy data disks are.
     */
    public readonly multidosPartition: boolean;
    // Derived fields:
    /**
     * The number of sectors in the directory, GAT and HIT included: its granules' sectors, except on a
     * NEWDOS/80 hard disk partition, where the directory needn't fill its last granule.
     */
    public readonly dirSectorCount: number;
    public readonly dirEntryLength: number;
    public readonly dirEntriesPerSector: number;
    public readonly sectorsPerLump: number;
    public readonly sectorsPerCylinder: number;
    public readonly lumpCount: number;
    /**
     * The number of granules on the volume. That's every lump's, except on a NEWDOS/80 hard disk
     * partition, whose last lump can be partial: its GAT counts the lump, and marks the granules that
     * are past the end of the partition as used.
     */
    public readonly granuleCount: number;
    /**
     * Whether a lump is exactly a physical cylinder (both allocated sides), as in every DOS but
     * NEWDOS/80, and in NEWDOS/80 when its settings happen to line up with the cylinders.
     */
    public readonly lumpsAreCylinders: boolean;
    public readonly lumpTerm: string;
    /**
     * The number of the first sector of cylinder 0 side 0, as {@link logicalToPhysical} numbers them.
     * The same as {@link firstSectorNumber} except on TRSDOS 2.7SD (see {@link getBootTrackFirstSectorNumber}).
     */
    private readonly bootTrackFirstSectorNumber: number;
    /**
     * An integer score estimating whether we think this is a valid TRSDOS disk and configuration.
     * Negative scores mean that we're pretty sure this isn't a TRSDOS disk. Higher scores are better.
     */
    public readonly evaluation: Evaluation;
    /**
     * Whether the GAT's unused high bits are what the DOS writes there, given this candidate's
     * granules per lump. See "Evidence that turned out to be reliable" in FLOPPY_FORMATS.md.
     */
    public readonly gatPassesStrictCheck: boolean;
    /**
     * Whether DIR/SYS's extents cover exactly this candidate's directory granules, which is the
     * disk's own record of how big the directory is. See {@link dirSysCoversDirectory}.
     */
    public readonly dirSysConfirmsSize: boolean;
    /**
     * Whether the boot sector is Kim Watt's and names this candidate's directory lump in its byte 2,
     * for a candidate that isn't disqualified and whose directory lists no DIR/SYS. See
     * {@link kimWattBootSectorNamesDir}.
     */
    public readonly kimWattBootSectorConfirmsDir: boolean;
    /**
     * Whether the GAT says this is an LDOS 5.3 or LS-DOS 6.3 disk, whose directory entries
     * can hold a time stamp in place of the access password. Disks that carry NEWDOS 3.0 sometimes
     * have the same GAT byte, but their entries hold an access password, so they don't count.
     */
    public readonly hasTimeStamps: boolean;
    /**
     * Where the disk's directory entries keep a file's date and time, which on MultiDOS depends on the
     * release (see {@link TrsdosDateForm}).
     */
    public readonly dateForm: TrsdosDateForm;
    /**
     * Whether a directory entry's sector count includes the partial last sector, when the DOS
     * differs from its layout (see {@link TrsdosDirEntry.getSize}), or undefined to follow the
     * layout (see {@link dosCountsLastSector}). evaluate() runs before the DOS is named, so it uses the
     * layout's rule. On 2.3B that gives the smaller size, so no file looks short. On TRSDOS 1.1 and 1.2
     * it gives the larger one, so a file that fills its last granule can look a sector short.
     */
    public readonly lastSectorIsCounted: boolean | undefined;
    /**
     * The DOS that wrote the disk, such as LDOS 5.1.4 or NEWDOS/80 v2.0, or {@link UNKNOWN_DOS_NAME}
     * when the disk doesn't say. Only decoded for candidates that aren't disqualified, because it
     * reads the system files.
     */
    public readonly dosName: DosName;
    /**
     * The program that the boot sector starts when it isn't the DOS's own, such as FreHD's loader, or
     * undefined when the DOS boots itself, which is most disks. See {@link BootLoader}. It's separate
     * from {@link dosName}, which says which DOS laid out the disk.
     */
    public readonly bootLoader: BootLoaderName | undefined;

    /**
     * What getSystemFileTexts() found, once it has run.
     */
    private systemFileTexts: readonly SystemFileText[] | undefined = undefined;
    /**
     * Which DOS's names this disk's DOS gives the protection levels, from the layout and
     * {@link dosName}. Disks whose DOS we don't know get the LDOS names on the 2.3 layout.
     */
    public readonly protectionNames: TrsdosProtectionNames;

    constructor(
        disk: DiskVolume,
        geometry: VolumeGeometry,
        version: TrsdosVersion,
        allocationSides: number,
        granulesPerLump: number,
        sectorsPerGranule: number,
        dirLumpNumber: number,
        granulesPerDir: number,
        firstDataCylinder: number,
        hitIgnored = false,
        newdos80Partition: Newdos80PartitionLayout | undefined = undefined,
        multidosPartition = false,
        gatTextIgnored = false) {

        this.disk = disk;
        this.geometry = geometry;
        this.version = version;
        this.allocationSides = allocationSides;
        this.granulesPerLump = granulesPerLump;
        this.sectorsPerGranule = sectorsPerGranule;
        this.dirLumpNumber = dirLumpNumber;
        this.granulesPerDir = granulesPerDir;
        this.firstDataCylinder = firstDataCylinder;
        this.hitIgnored = hitIgnored;
        this.gatTextIgnored = gatTextIgnored;
        this.newdos80Partition = newdos80Partition;
        this.multidosPartition = multidosPartition;

        this.dirSectorCount = newdos80Partition?.dirSectorCount ?? granulesPerDir*sectorsPerGranule;
        this.dirEntryLength = getDirEntryLength(version);
        this.dirEntriesPerSector = Math.floor(geometry.modalDataSectorSize / this.dirEntryLength);
        this.sectorsPerLump = this.sectorsPerGranule * this.granulesPerLump;
        this.sectorsPerCylinder = geometry.modalDataSectorSpan*this.allocationSides;
        // A NEWDOS/80 partition's GAT counts its partial last lump.
        this.lumpCount = newdos80Partition?.slot.lumpCount ??
            computeLumpCount(geometry, firstDataCylinder, this.sectorsPerCylinder, this.sectorsPerLump);
        this.granuleCount = newdos80Partition === undefined ? this.lumpCount*this.granulesPerLump :
            Math.min(this.lumpCount*this.granulesPerLump,
                Math.floor(geometry.cylinderCount*this.sectorsPerCylinder / this.sectorsPerGranule));
        this.lumpsAreCylinders = this.sectorsPerLump === this.sectorsPerCylinder && this.firstDataCylinder === 0;
        this.lumpTerm = this.lumpsAreCylinders ? "cylinder" : "lump";
        // Before getGatInfo(), which maps sectors with it.
        this.bootTrackFirstSectorNumber = getBootTrackFirstSectorNumber(version, geometry);

        // Before evaluate(), which decodes the directory and uses the strict GAT check.
        const gatInfo = this.getGatInfo();
        this.gatPassesStrictCheck = typeof gatInfo !== "string" &&
            gatInfo.hasValidHighBits(this.granulesPerLump, this.lumpCount, this.version);
        // Provisional: evaluate() and decodeDosName() decode the directory but look at neither the
        // dates nor the passwords, which are all that these change.
        const gatSaysTimeStamps = this.version === TrsdosVersion.V2_3 && typeof gatInfo !== "string" &&
            (gatInfo.osVersion === 0x53 || gatInfo.osVersion === 0x63);
        this.hasTimeStamps = gatSaysTimeStamps;
        this.dateForm = dateFormFor(undefined, gatSaysTimeStamps, false, false);
        this.evaluation = this.evaluate(gatInfo);
        this.dirSysConfirmsSize = this.evaluation.score >= 0 && this.dirSysCoversDirectory();
        // Only where the directory lists no DIR/SYS, as his transfer disks don't: a DOS disk that boots
        // through his loader has DIR/SYS to say where its directory is, and it may not be the lump the
        // boot sector names.
        this.kimWattBootSectorConfirmsDir = this.evaluation.score >= 0 && this.kimWattBootSectorNamesDir() &&
            !this.getDirEntries(true).some(dirEntry => dirEntry.rawFilename === DIR_SYS_RAW_FILENAME);
        // Before the DOS name, which the loader doesn't affect but the rules do.
        this.bootLoader = this.evaluation.score >= 0 ? this.decodeBootLoader() : undefined;
        const decodedDosName = this.evaluation.score >= 0 ? this.decodeDosName() : UNKNOWN_DOS_NAME;
        this.dosName = multidosPartition && this.evaluation.score >= 0 && isUnknownDosName(decodedDosName) ?
            {...makeDosName(DosFamily.MULTIDOS), or: makeDosName(DosFamily.ESOTERIC)} : decodedDosName;
        this.protectionNames = trsdosProtectionNamesFor(this.version, this.dosName);
        // Some disks that carry NEWDOS 3.0 have 0x53 there too, though NEWDOS keeps an access
        // password in bytes 18-19, not a time stamp. See "Time stamps (LDOS 5.3 and LS-DOS 6.3)" in
        // FLOPPY_FORMATS.md. On a MultiDOS hard disk's partition, the byte can be an allocation byte.
        this.hasTimeStamps = gatSaysTimeStamps && !isNewdosBeforeNewdos80(this.dosName) && !multidosPartition;
        const isNewdos86 = this.dosName.family === DosFamily.NEWDOS_86 ||
            this.dosName.family === DosFamily.NEWDOS_90;
        this.dateForm = dateFormFor(ruleSetForDisk(this.dosName, this.bootLoader, this.version), this.hasTimeStamps,
            multidosPartition, isNewdos86);
        this.lastSectorIsCounted = dosCountsLastSector(this.version, this.dosName);
    }

    /**
     * The name and version of the DOS that wrote the disk, as we show it, such as "LDOS 5.1.4",
     * "NEWDOS/80 v2.0, v2.5 or v2.74" or "Unknown DOS". Code that acts on the DOS uses
     * {@link dosName} instead.
     */
    public get nameAndVersion(): string {
        return dosNameToString(this.dosName);
    }

    /**
     * Compare this candidate interpretation of the disk with another, for sorting best first:
     * negative if this one is better, positive if the other is, zero if they're equally good.
     * Each rule below only applies when all the rules before it are tied.
     */
    public compareTo(other: Trsdos): number {
        // A negative score means "not this", so a disqualified candidate sorts after every
        // candidate that isn't, whatever else it has going for it.
        const thisDisqualified = this.evaluation.score < 0;
        const otherDisqualified = other.evaluation.score < 0;
        if (thisDisqualified !== otherDisqualified) {
            return thisDisqualified ? 1 : -1;
        }

        // A GAT whose unused high bits are what the DOS writes there is strong evidence that
        // the granules per lump are right, which hash hits can't tell us (they come from the
        // directory, not the allocation). Passing sorts first.
        if (this.gatPassesStrictCheck !== other.gatPassesStrictCheck) {
            return this.gatPassesStrictCheck ? -1 : 1;
        }

        // Kim Watt's boot sector names the directory the File Transfer Utility reads (its byte 2), and
        // his disks list only the programs they carry, so the hash hits there drop as files are killed.
        // His dual-boot disks also keep a Model III directory (TRSDOS 1.3 layout, on cylinder 6) with
        // its own copies of the programs, which a kill on the Model I side doesn't touch. Without this,
        // killing one program leaves that directory with more hits, and the disk reads as the other one.
        // The directory the boot sector names sorts first.
        if (this.kimWattBootSectorConfirmsDir !== other.kimWattBootSectorConfirmsDir) {
            return this.kimWattBootSectorConfirmsDir ? -1 : 1;
        }

        // Hash hits minus misses and impossible extents. Higher sorts first.
        if (this.evaluation.score !== other.evaluation.score) {
            return other.evaluation.score - this.evaluation.score;
        }

        // When nothing above tells one side from two, nothing on the disk uses side 1: it's
        // double-sided media used single-sided, and side 1 may be left over from an earlier
        // format. Fewer sides sort first.
        if (this.allocationSides !== other.allocationSides) {
            return this.allocationSides - other.allocationSides;
        }

        // A GAT made for few granules per lump also passes the strict check for more, because the
        // DOS sets every bit past its last granule, and the hashes and directory sectors are the
        // same when the directory starts at the same sector. But then the extra granules would be
        // allocated in every lump without any file using them. Fewer granules per lump sort first.
        if (this.granulesPerLump !== other.granulesPerLump) {
            return this.granulesPerLump - other.granulesPerLump;
        }

        // DIR/SYS is the file that holds the directory, so its extents say how big the directory is.
        // That settles it where the layouts below can't be told apart by their hashes: on a
        // two-sided disk, the hashes of a directory that stops at the end of side 0 and one that
        // runs through side 1 are the same when side 1 holds no files, and only DIR/SYS's extent
        // says which the DOS made (see "Cylinders, sides, and allocation" in FLOPPY_FORMATS.md).
        if (this.dirSysConfirmsSize !== other.dirSysConfirmsSize) {
            return this.dirSysConfirmsSize ? -1 : 1;
        }

        // In double density, a lump of 6 granules of 5 sectors and a cylinder of 6 granules of 6 can reach the
        // same directory, from different lump numbers, and then the hashes are the same too. Byte 2 of the
        // boot sector is the number that the DOS uses. The one it names sorts first. This comes after DIR/SYS
        // because the boot sector of a copy-protected disk can name a second, identical directory (see
        // "Evidence that turned out to be reliable" in FLOPPY_FORMATS.md).
        const thisNamed = this.version === TrsdosVersion.V2_3 && this.getBootSectorDirLump() === this.dirLumpNumber;
        const otherNamed = other.version === TrsdosVersion.V2_3 && other.getBootSectorDirLump() === other.dirLumpNumber;
        if (thisNamed !== otherNamed) {
            return thisNamed ? -1 : 1;
        }

        // As with sides, for the directory: if the rest of its lump adds nothing, the directory doesn't
        // extend there (DOSPLUS keeps it on side 0 of the directory cylinder, and a NEWDOS/80
        // directory can be smaller than its lump). A directory that doesn't fill its lump
        // sorts first. Among sizes that don't, and among those that fill or run past it, the
        // generators' order (smallest first) decides.
        const thisDirFillsLump = this.granulesPerDir >= this.granulesPerLump;
        const otherDirFillsLump = other.granulesPerDir >= other.granulesPerLump;
        if (thisDirFillsLump !== otherDirFillsLump) {
            return thisDirFillsLump ? 1 : -1;
        }

        return 0;
    }

    /**
     * Compute an integer score estimating whether we think this is a valid TRSDOS disk and configuration.
     * Negative scores mean that we're pretty sure this isn't a TRSDOS disk. Higher scores are better.
     *
     * @param gatInfo what {@link getGatInfo} returned, which the constructor has already decoded.
     */
    private evaluate(gatInfo: TrsdosGatInfo | string): Evaluation {
        if (typeof gatInfo === "string" && !this.gatTextIgnored) {
            return { score: -1, reason: gatInfo };
        }

        // Whether at least half the directory sectors carry Tandy's filler string, which marks a
        // 1.3 directory even when it holds no files.
        let hasTandyFiller = false;

        // Check directory sectors for magic string.
        if (CHECK_EXPECTED_TANDY && this.version === TrsdosVersion.V1_3) {
            let totalDirSectors = 0;
            let dirSectorsWithTandy = 0;

            for (const { dirPosition } of this.getDirSectors()) {
                const dirSector = this.disk.readSector(dirPosition);
                if (dirSector !== undefined) {
                    totalDirSectors += 1;

                    // Just past the last entry.
                    const tandyIndex = this.dirEntriesPerSector * this.dirEntryLength;
                    const tandy = decodeAscii(dirSector.data.subarray(tandyIndex));
                    if (tandy === EXPECTED_TANDY) {
                        dirSectorsWithTandy += 1;
                    }
                }
            }

            if (totalDirSectors < 5) {
                return { score: -1, reason: `Too few directory sectors (${totalDirSectors})` };
            }

            // I've seen floppies missing this in some sectors, so as long as at least half
            // the sectors have it, we can be pretty sure that this was at least originally
            // a Model 3 disk. Disks written by other tools and DOSes have other filler (zeros,
            // spaces, their own notices), so without it the hashes must vouch for the layout.
            hasTandyFiller = dirSectorsWithTandy >= totalDirSectors / 2;
        }

        // Make sure HIT can be read and parsed, unless we're ignoring it: on a damaged disk its sector
        // can be missing.
        const hitInfo = this.hitIgnored ? undefined : this.getHitInfo();
        if (typeof hitInfo === "string") {
            return { score: -1, reason: hitInfo };
        }

        let hashHits = 0;
        let hashMisses = 0;
        // Entries with an extent that starts past the end of its lump or of the disk, which no DOS
        // writes. Reading a double-sided disk single-sided makes every file that starts on side 1
        // look like this. Count entries, not extents, so that such an entry costs what its hash
        // hit gained: leftover bytes whose name happens to match the HIT are no evidence either way,
        // however many garbage extents they hold.
        let badExtentEntries = 0;
        // Reachable entries by DEC, and the extended entries (FXDEs) with their HIT bytes. An
        // FXDE has no name, and its HIT byte is the hash of the file it continues, so it can
        // only be checked once we've seen that file's primary entry.
        const entriesByDec = new Map<number, TrsdosDirEntry>();
        const extendedEntries: { dirEntry: TrsdosDirEntry, hitHash: number | undefined }[] = [];
        // Whether DIR/SYS's extent names our directory lump, which is how a candidate that
        // ignores the HIT shows that it's reading the real directory.
        let dirSysConfirmsDir = false;

        // console.log(`--- Computing score for track ${this.dirCylinderNumber}`)

        for (const { sectorIndex, dirPosition } of this.getDirSectors()) {
            const dirSector = this.disk.readSector(dirPosition);
            if (dirSector !== undefined) {
                for (let i = 0; i < this.dirEntriesPerSector; i++) {
                    // decodeDirEntry() ignores a slot that isn't in use, so skip it before slicing it,
                    // which is most of the time on a disk's blank sectors.
                    if ((dirSector.data[i * this.dirEntryLength] & 0x10) === 0) {
                        continue;
                    }
                    const dirEntryBinary = dirSector.data.subarray(i * this.dirEntryLength, (i + 1) * this.dirEntryLength);
                    const index = this.dirEntryToHitNumber(sectorIndex, i);
                    const hitHash = hitInfo?.hit[index];
                    let dirEntry = decodeDirEntry(dirEntryBinary, this.geometry, this.version, hitHash, this.dateForm);
                    // console.log({side, sectorIndex, i, filename: dirEntry?.getFilename("/"), system: dirEntry?.isSystemFile()});
                    if (typeof dirEntry === "string") {
                        // A slot marked in use whose name or extents are garbage isn't a file. Count
                        // it as a miss rather than rejecting the candidate, since real directories
                        // have these too; a wrong candidate still loses by reading mostly garbage.
                        // As elsewhere, a slot the HIT doesn't list is no evidence either way. Nor is
                        // one whose HIT byte is the hash of its garbage name: some tool that rebuilt
                        // the HIT read these same bytes as an entry, so the slot agrees with this
                        // layout, but it's still not a file.
                        const rawHashMatches = hitHash !== undefined &&
                            hashForFilename(bytesToText(dirEntryBinary.subarray(5, 16))) === hitHash;
                        if (hitHash !== 0 && !rawHashMatches) {
                            hashMisses += 1;
                        }
                        continue;
                    }
                    if (dirEntry !== undefined) {
                        // Don't record deleted entries.
                        // An entry with an empty HIT slot is a leftover the DOS can't reach, not a
                        // file, so it's no evidence either way, and its extents can be anything.
                        if (hitHash === 0) {
                            continue;
                        }
                        // A blank name has no hash to check. Some disks have the names of their
                        // system entries overwritten with spaces but keep the HIT bytes. If the
                        // slot's standard system name matches the HIT byte, restore it and count
                        // it as a hit like any other. If not, the entry is neither a hit nor a
                        // miss, since we can't check a hash against a missing name.
                        let nameMissing = false;
                        if (!dirEntry.isExtendedEntry() && isBlankFilename(dirEntry.rawFilename)) {
                            const reconstructedName = hitHash === undefined ? undefined :
                                reconstructBlankFilename(this.version, index, hitHash, dirEntry);
                            if (reconstructedName !== undefined) {
                                dirEntry = dirEntry.withRawFilename(reconstructedName);
                            } else {
                                nameMissing = true;
                            }
                        }
                        const computedHash = hashForFilename(dirEntry.rawFilename);
                        entriesByDec.set(index, dirEntry);
                        // console.log(`Comparing hits at ${side}:${sectorIndex}:${i} = ${index}: ${computedHash} vs. ${hitHash} ${dirEntry.rawFilename}`);
                        if (dirEntry.isExtendedEntry()) {
                            extendedEntries.push({dirEntry, hitHash});
                        } else if (!nameMissing) {
                            // Without the HIT, an entry that decodes is all the evidence there is.
                            if (hitHash === undefined || computedHash === hitHash ||
                                isOldDirSysHash(this.version, index, dirEntry.rawFilename, hitHash)) {
                                hashHits += 1;
                            } else {
                                hashMisses += 1;
                            }
                        }
                        const hasBadExtent = dirEntry.extents.some(extent => this.isBadExtent(extent));
                        if (hasBadExtent) {
                            badExtentEntries += 1;
                        }
                        // DIR/SYS is the file that holds the directory, so if there is one, it must
                        // start at our directory lump. Otherwise we're reading some other layout
                        // that happens to reach the same sectors, or a leftover directory. Only in
                        // the 2.3 family: Tandy's 1.3 and 2.7 write no DIR/SYS, and a disk in the
                        // 1.3 layout made by another tool can have one that points anywhere. The
                        // DOS itself finds the directory through the boot sector, not DIR/SYS, so
                        // a disk whose directory was moved can keep the old DIR/SYS entry; accept
                        // it when the boot sector names our lump.
                        if (dirEntry.getFilename("/") === "DIR/SYS" && dirEntry.extents.length > 0) {
                            const dirSysLump = dirEntry.extents[0].cylinderNumber;
                            const dirSysPointsElsewhere = dirSysLump !== this.dirLumpNumber;
                            if (this.version === TrsdosVersion.V2_3 && dirSysPointsElsewhere) {
                                const bootSectorNamesDir = this.getBootSectorDirLump() === this.dirLumpNumber;
                                if (!bootSectorNamesDir) {
                                    return { score: -1, reason: `DIR/SYS is on lump ${dirSysLump}, not the directory's lump` };
                                }
                            } else {
                                dirSysConfirmsDir = true;
                            }
                        }
                    }
                }
            }
        }

        // An FXDE is a hit if its HIT byte is the hash of the primary entry that its chain of
        // back links leads to.
        // Without the HIT, it's a hit if the chain leads to a primary entry at all.
        for (const { dirEntry, hitHash } of extendedEntries) {
            const primary = this.findPrimaryEntry(dirEntry, entriesByDec);
            if (primary !== undefined && (hitHash === undefined || hashForFilename(primary.rawFilename) === hitHash)) {
                hashHits += 1;
            } else {
                hashMisses += 1;
            }
        }

        // Entries that merely decode are weak evidence: any sector of file data with a few bytes
        // in the right places would do. So without the HIT, DIR/SYS must say where the directory is.
        if (this.hitIgnored && !dirSysConfirmsDir) {
            return { score: -1, reason: "Without the HIT, DIR/SYS must confirm the directory's lump" };
        }

        // Whether the hashes clearly favor this layout. Without Tandy's filler, the 1.3 layout needs
        // this: reading a TRSDOS 2.7DD directory (32-byte entries) as 1.3 lines up one entry by chance.
        // The 2.7 layout has no filler to fall back on, and no system files in its directory.
        const hashesVouch = hashHits > 0 && hashHits >= 2*hashMisses;
        switch (this.version) {
            case TrsdosVersion.V2_3:
                if (hashHits < 2 && !(hashHits === 1 && (dirSysConfirmsDir || this.kimWattBootSectorNamesDir())) &&
                    !this.isSparseTrsdos23BDirectory(hashMisses, badExtentEntries)) {
                    // Even blank disks have DIR/SYS and BOOT/SYS, except on DOSes whose directory
                    // doesn't list BOOT/SYS (MultiDOS 1.x and 2.00), where DIR/SYS naming this
                    // directory's lump is enough, and TRSDOS 2.3B, which lists neither. Nor do Kim Watt's
                    // transfer disks, which list only the programs they carry, so one hit is
                    // enough when his boot sector names this lump in its byte 2, as DIR/SYS would.
                    // Otherwise killing one of a disk's two programs leaves a disk we can't read.
                    return { score: -1, reason: "Didn't find required system files" };
                }
                break;

            case TrsdosVersion.V1_3:
                if (!hasTandyFiller && !hashesVouch &&
                    !this.isEmptyTrsdos13Directory(hashHits, hashMisses, badExtentEntries)) {
                    return { score: -1, reason: `No "${EXPECTED_TANDY}" filler, and hashes don't vouch for the layout` };
                }
                if (!hasTandyFiller) {
                    // A TRSDOS 2.7 or 2.8 directory holding only a few files has as many hash hits read as
                    // 1.3 as read as 2.7, since its system files are in the HIT's table, not the directory
                    // (as after killing every file and adding one). Its boot sector settles it.
                    const bootSector = this.getBootSector();
                    if (bootSector !== undefined && isTrsdos27BootSectorDos(bootSector.dos) &&
                        bootSector.data[1] === this.dirLumpNumber) {
                        return { score: -1, reason: `No "${EXPECTED_TANDY}" filler, and the boot sector is TRSDOS 2.7's` };
                    }
                }
                break;

            case TrsdosVersion.V2_7:
                if (!hashesVouch) {
                    // These DOSes keep their system files in a table in the HIT, not in the
                    // directory, so an emptied or freshly formatted directory has no hashes. Then
                    // the boot sector must vouch: it names the family and the directory cylinder
                    // (its byte 1). The GAT's strict check alone is too weak, since a zeroed GAT
                    // passes it for every candidate cylinder. Cheap conditions first, so the boot
                    // sector is read only when needed.
                    const emptyDirectory = hashHits === 0 && hashMisses === 0 && badExtentEntries === 0;
                    let bootSectorVouches = false;
                    if (emptyDirectory && this.gatPassesStrictCheck) {
                        const bootSector = this.getBootSector();
                        bootSectorVouches = bootSector !== undefined &&
                            isTrsdos27BootSectorDos(bootSector.dos) &&
                            bootSector.data[1] === this.dirLumpNumber;
                    }
                    if (!bootSectorVouches) {
                        return { score: -1, reason: "Hashes don't vouch for the layout" };
                    }
                }
                break;

            default:
                assertNever(this.version);
        }

        // Files whose extents hold fewer sectors than their size needs. Reading a disk with granules
        // that are too small (5 sectors where the DOS used 6) shortens every file that ends in the
        // last sector of its last granule, while the directory and hashes stay just as valid. A file
        // whose entries have a bad extent was already counted above, so don't count it again.
        let shortFiles = 0;
        for (const dirEntry of this.getDirEntries(true)) {
            const sectorsInFile = Math.ceil(dirEntry.getSize() / BYTES_PER_SECTOR);
            const isShort = this.getExtentSectorCount(dirEntry) < sectorsInFile;
            const hasBadExtent = [...this.getFileExtents(dirEntry)].some(extent => this.isBadExtent(extent));
            if (isShort && !hasBadExtent) {
                shortFiles += 1;
            }
        }

        // Without the GAT's name and date there's less to say that this is a directory at all, so ask for more
        // from the rest of it. TRSDOS 1.3 and 2.7 write no DIR/SYS, and some disks of the 2.3 family list none.
        // There the hashes are all there is, so ask for twice as many, and for twice as few that disagree.
        if (this.gatTextIgnored) {
            const hitsNeeded = dirSysConfirmsDir ? 4 : 8;
            if (hashHits < hitsNeeded || hashHits < hitsNeeded*(hashMisses + badExtentEntries)) {
                return { score: -1, reason: "Without the GAT's name and date, the HIT must clearly vouch for the directory" };
            }
        }

        const score = hashHits - hashMisses - badExtentEntries - shortFiles;
        const reason = `${hashHits} hash hits, ${hashMisses} hash misses, ${badExtentEntries} entries with bad extents, ` +
            `${shortFiles} short files`;

        return { score, reason };
    }

    /**
     * Whether DIR/SYS's entry exists and its extents cover exactly this candidate's directory
     * granules, which proves the directory's size from the disk rather than from a guess.
     */
    public dirSysCoversDirectory(): boolean {
        const dirSys = this.getDirEntries(true).find(dirEntry => dirEntry.rawFilename === DIR_SYS_RAW_FILENAME);
        if (dirSys === undefined) {
            return false;
        }

        // Granules counted from the start of the disk.
        const claimed = new Set<number>();
        for (const extent of this.getFileExtents(dirSys)) {
            const start = extent.cylinderNumber*this.granulesPerLump + extent.granuleOffset;
            for (let granule = start; granule < start + extent.granuleCount; granule++) {
                claimed.add(granule);
            }
        }

        const dirStart = this.dirLumpNumber*this.granulesPerLump;
        if (claimed.size !== this.granulesPerDir) {
            return false;
        }
        for (let granule = dirStart; granule < dirStart + this.granulesPerDir; granule++) {
            if (!claimed.has(granule)) {
                return false;
            }
        }
        return true;
    }

    /**
     * Follow an extended entry's back links (each FXDE holds the DEC of the entry it extends)
     * to the file's primary entry. Returns undefined if a link leads to an entry that isn't in
     * the map or the links loop.
     */
    private findPrimaryEntry(dirEntry: TrsdosDirEntry, entriesByDec: Map<number, TrsdosDirEntry>): TrsdosDirEntry | undefined {
        let entry: TrsdosDirEntry | undefined = dirEntry;
        // Bounds the walk, since a garbage directory can link in a loop.
        for (let i = 0; i <= entriesByDec.size && entry !== undefined; i++) {
            if (!entry.isExtendedEntry()) {
                return entry;
            }
            entry = entry.prevDec === undefined ? undefined : entriesByDec.get(entry.prevDec);
        }

        return undefined;
    }

    public summary(): string {
        return `${trsdosVersionToString(this.version)}, dir on ${this.lumpTerm} ${this.dirLumpNumber}, ${this.granulesPerLump} granules per ${this.lumpTerm}, ${this.allocationSides} sides`;
    }

    /**
     * The NEWDOS/80 PDRIVE settings for this disk. A NEWDOS/80 system disk's own drive table comes
     * first, since only it has TI's interface letter and TSR (see {@link readPdriveTable}). Without
     * one (data disks have none), the settings are worked out from the layout we decoded, which
     * works on data disks too, since they don't say what wrote them.
     *
     * @return the settings, or undefined for a disk that isn't NEWDOS/80's and whose lumps are
     * cylinders: any DOS's settings would read it, so PDRIVE says nothing about it. Also undefined for
     * a NEWDOS/80 hard disk partition, whose settings aren't a floppy drive's.
     */
    public getPdriveSettings(): PdriveSettings | undefined {
        // These describe a floppy drive. A hard disk partition's PDRIVE slot means something else.
        if (this.newdos80Partition !== undefined) {
            return undefined;
        }
        const isNewdos80 = isNewdos80Line(this.dosName);
        if (isNewdos80) {
            const table = readPdriveTable(this.disk);
            if (table !== undefined) {
                return table;
            }
        }
        if (this.lumpsAreCylinders && !isNewdos80) {
            return undefined;
        }
        return this.getLayoutPdriveSettings();
    }

    /**
     * The NEWDOS/80 PDRIVE settings that read this disk the way we decoded it, worked out from its
     * layout rather than read from the disk. See "PDRIVE" in FLOPPY_FORMATS.md.
     */
    public getLayoutPdriveSettings(): PdriveSettings {
        // The drive types for 5" disks, and the most sectors per side that one holds; more
        // means 8". See the sector table in FLOPPY_FORMATS.md.
        const sectorsPerSide = this.geometry.modalDataSectorSpan;
        const doubleSided = this.allocationSides === 2;
        let driveType: string;
        let maxFiveInchSectors: number;
        const density = this.geometry.modalDataDensity;
        switch (density) {
            case Density.SINGLE:
                driveType = doubleSided ? "C" : "A";
                maxFiveInchSectors = 10;
                break;
            case Density.DOUBLE:
                driveType = doubleSided ? "G" : "E";
                maxFiveInchSectors = 18;
                break;
            default:
                assertNever(density);
        }
        if (sectorsPerSide > maxFiveInchSectors) {
            // The 8" letters follow each 5" one.
            driveType = String.fromCharCode(driveType.charCodeAt(0) + 1);
        }

        return {
            source: PdriveSource.LAYOUT,
            sectorOneLowest: false,
            trackOneLowest: false,
            track0OtherDensity: this.firstDataCylinder === 1,
            driveType,
            trackCount: this.geometry.cylinderCount - this.firstDataCylinder,
            sectorsPerTrack: this.sectorsPerCylinder,
            granulesPerLump: this.granulesPerLump,
            dirStartLump: this.dirLumpNumber,
            dirGranules: this.granulesPerDir,
        };
    }

    /**
     * Map a directory sector and dir entry index to an index into the HIT (zero-based), the entry's
     * DEC. The sector index counts directory sectors from the one after the GAT and HIT, as
     * {@link getDirSectors} does. The result isn't checked against the directory's or the HIT's size.
     */
    public dirEntryToHitNumber(sectorIndex: number,
                                dirEntryIndex: number): number {

        switch (this.version) {
            case TrsdosVersion.V2_3:
                // If you change this, update hitNumberToDirEntry().
                return (dirEntryIndex << 5) | sectorIndex;

            case TrsdosVersion.V1_3:
            case TrsdosVersion.V2_7:
                // Dense, with no reserved slots. If you change this, update hitNumberToDirEntry().
                return sectorIndex * this.dirEntriesPerSector + dirEntryIndex;

            default:
                assertNever(this.version);
        }
    }

    /**
     * Map an index into the HIT (zero-based) to its sector index and dir entry index.
     */
    private hitNumberToDirEntry(hitIndex: number): DirEntryPosition {
        let sectorIndex: number;
        let dirEntryIndex: number;

        switch (this.version) {
            case TrsdosVersion.V2_3:
                // The hit index has format IIISSSSS where III is the index within
                // the sector (0-7, Model 1 has 8 dir entries per sector), and SSSSS
                // is the sector index. The sector index starts after the GAT
                // and HIT sectors.

                // Also, entry indexes 0 and 1 are reserved for system files.
                // Entry 0 on sector index 0 is BOOT/SYS, followed by entry 0 on
                // sector index 1 (DIR/SYS), entry 0 on sector index 2 (SYS0/SYS), and
                // so on, wrapping back to entry 1 on sector index 0 (SYS6/SYS).
                // The algorithm that looks for empty HIT entries when creating
                // a new file (0x50AB in SYS2/SYS) does not even consider entries
                // 0 and 1 of each sector. This leaves 48 possible HIT entries
                // for user files: 6 entries per sector, times 8 sectors (10
                // sectors per track minus 2 for HIT and GAT).

                // Note that the sectorIndex variable is in the range [0,31], but
                // disks can have 18 sectors per side (when double density), for a total
                // of 36, minus 2 for GAT and HIT. The last two sectors of side 1 can't
                // be reached and LDOS leaves them empty.

                // If you change this, update dirEntryToHitNumber().
                sectorIndex = hitIndex & 0x1F;
                dirEntryIndex = hitIndex >> 5;
                break;

            case TrsdosVersion.V1_3:
            case TrsdosVersion.V2_7:
                // These are laid out continuously.
                // If you change this, update dirEntryToHitNumber().
                sectorIndex = Math.floor(hitIndex / this.dirEntriesPerSector);
                dirEntryIndex = hitIndex % this.dirEntriesPerSector;
                break;

            default:
                assertNever(this.version);
        }

        return new DirEntryPosition(sectorIndex, dirEntryIndex);
    }

    /**
     * The number of the first sector on a track, which this DOS's version decides (0 or 1). A track's sectors
     * are numbered consecutively from it, for the sectors that the file system uses.
     */
    public get firstSectorNumber(): number {
        return getFirstSectorNumber(this.version);
    }

    /**
     * The physical positions of the sectors of one granule, in order. A granule need not sit on one track:
     * where lumps don't line up with cylinders (see "NEWDOS/80 lumps" in FLOPPY_FORMATS.md), or when a
     * granule is the last on a side, it continues on the next track.
     *
     * @param lumpNumber the lump (the cylinder, where lumps are cylinders) that holds the granule.
     * @param granule the granule's index within its lump.
     * @return one position for each sector of the granule.
     */
    public getGranuleSectorPositions(lumpNumber: number, granule: number): SectorPosition[] {
        const positions: SectorPosition[] = [];
        for (let sectorOffset = 0; sectorOffset < this.sectorsPerGranule; sectorOffset++) {
            positions.push(this.logicalToPhysical(lumpNumber, granule, sectorOffset));
        }
        return positions;
    }

    /**
     * Convert a lump-based sector position to a physical track-based sector position.
     *
     * The granule and sectorOffsets are not checked against bounds, so (for example), the sectorOffset could
     * extend past the end of the granule, and it would do the right thing (in case the caller wants to
     * think of terms of lumps and sectors, not granules).
     */
    private logicalToPhysical(lumpNumber: number, granule: number, sectorOffset: number, debug: boolean = false): SectorPosition {
        // Global index into the whole floppy (perhaps excluding cylinder 0). This starts at the first sector
        // of the first data cylinder, continues for every sector on that track, goes to the second side of
        // that cylinder (if the DOS is using side 1 on this floppy), then on to the next cylinder.
        const globalSectorIndex = lumpNumber*this.sectorsPerLump + granule*this.sectorsPerGranule + sectorOffset;

        const cylinderNumber = this.firstDataCylinder + Math.floor(globalSectorIndex / this.sectorsPerCylinder);
        const cylinderSectorIndex = globalSectorIndex % this.sectorsPerCylinder;

        const sectorsPerTrack = this.geometry.modalDataSectorSpan;
        const side = Math.floor(cylinderSectorIndex / sectorsPerTrack);
        const firstSectorNumber = cylinderNumber === 0 && side === 0 ?
            this.bootTrackFirstSectorNumber : this.firstSectorNumber;
        const sectorNumber = firstSectorNumber + cylinderSectorIndex % sectorsPerTrack;

        const sectorPosition = SectorPosition.make(cylinderNumber, side, sectorNumber);
        if (debug) {
            // TODO remove.
            console.log(`${lumpNumber}:${granule}:${sectorOffset} -> ${sectorPosition.key()}`);
        }
        return sectorPosition;
    }

    /**
     * The physical position of the sector that holds the GAT: the first sector of the directory lump.
     */
    public getGatPosition(): SectorPosition {
        return this.logicalToPhysical(this.dirLumpNumber, 0, 0);
    }

    /**
     * The physical position of the sector that holds the HIT: the second sector of the directory lump.
     */
    public getHitPosition(): SectorPosition {
        return this.logicalToPhysical(this.dirLumpNumber, 0, 1);
    }

    /**
     * Where a directory entry lives, given its index in the HIT (its DEC, as in
     * {@link TrsdosDirSlot.hitIndex}). Like {@link getDirSectors}, this counts directory sectors
     * from the one after the GAT and HIT. The index isn't checked against the directory's size.
     */
    public getDirEntryLocation(hitIndex: number): TrsdosDirEntryLocation {
        const position = this.hitNumberToDirEntry(hitIndex);
        // Skip the GAT and HIT sectors, as getDirSectors() does.
        const gatHitSectorCount = 2;
        return {
            sectorPosition: this.logicalToPhysical(this.dirLumpNumber, 0, position.sectorIndex + gatHitSectorCount),
            offset: position.dirEntryIndex*this.dirEntryLength,
        };
    }

    public getGatInfo(): TrsdosGatInfo | string {
        // Should we decide this by the first sector in the geometry, or the sector we know is first in the version?
        // Probably the latter, to help reject badly-guessed disks.
        const gatPosition = this.logicalToPhysical(this.dirLumpNumber, 0, 0);
        const gatSector = this.disk.readSector(gatPosition);
        if (gatSector === undefined) {
            return "Can't read GAT sector";
        }
        const gatInfo = decodeGatInfo(gatSector.data, this.lumpCount, this.geometry, this.version,
            this.gatTextIgnored);
        if (typeof gatInfo === "string") {
            return "Can't decode GAT (" + gatInfo + ")";
        }

        return gatInfo;
    }

    /**
     * Get the HIT information for the disk, or an error message (which typically implies that this
     * is not a TRSDOS disk).
     */
    public getHitInfo(): TrsdosHitInfo | string {
        // Decode Hash Index Table sector.
        const hitPosition = this.logicalToPhysical(this.dirLumpNumber, 0, 1);
        const hitSector = this.disk.readSector(hitPosition);
        if (hitSector === undefined) {
            return "Can't read HIT sector";
        }
        return decodeHitInfo(hitSector.data, this.version, this.sectorsPerGranule);
    }

    /**
     * What's wrong with the GAT of a disk that was read without its name and date (see {@link gatTextIgnored}), as
     * the start of a sentence.
     */
    public describeGatProblem(): string {
        return typeof this.getGatInfo() === "string" ? "The directory's GAT can't be read" :
            "The GAT's disk name or date is garbage";
    }

    /**
     * What's wrong with the HIT of a disk that was read without it (see {@link hitIgnored}), as the start of
     * a sentence.
     */
    public describeHitProblem(): string {
        return typeof this.getHitInfo() === "string" ? "The directory's HIT can't be read" :
            "The HIT doesn't match the directory";
    }

    /**
     * Generate all sectors on the directory lump that holds directory entries.
     */
    public *getDirSectors(): Generator<{ sectorIndex: number, dirPosition: SectorPosition }> {
        // Skip GAT and HIT.
        const gatHitSectorCount = 2;
        const sectorCount = this.dirSectorCount - gatHitSectorCount;
        for (let sectorIndex = 0; sectorIndex < sectorCount; sectorIndex++) {
            if (this.version === TrsdosVersion.V2_3 && sectorIndex >= 32) {
                // Inaccessible, the sector index is stored in 5 bits.
                continue;
            }

            const dirPosition = this.logicalToPhysical(this.dirLumpNumber, 0, sectorIndex + gatHitSectorCount);
            yield {sectorIndex, dirPosition};
        }
    }

    /**
     * Read all active directory entries in the directory. An entry whose HIT slot is empty isn't
     * active even if its in-use bit is set: the DOS finds files through the HIT, so it can't reach
     * the entry, which is left over from an earlier directory. Disks made by copying a directory
     * sector have these, often with the same names as live files.
     *
     * Only primary entries are returned. See {@link getDirectory} for the extended ones.
     */
    public getDirEntries(includeSystemFiles: boolean): TrsdosDirEntry[] {
        return this.getDirectory().files.filter(d => includeSystemFiles || !d.isSystemFile());
    }

    /**
     * Read every active slot of the directory, including extended entries, each with its position in
     * the HIT and its HIT byte. These are the same slots (and the same entry objects) that
     * {@link getDirEntries} considers, in directory order, but without TRSDOS 1.3's synthesized
     * system files, which have no slot. Each call decodes the directory again, so use
     * {@link getDirectory} when you need the slots and the files together.
     */
    public getDirSlots(): TrsdosDirSlot[] {
        return this.getDirectory().slots;
    }

    /**
     * Read the directory once and return both its active slots (primary and extended) and the files
     * built from them, so that the entry objects in the two agree. Extended entries are linked to
     * their primaries through prevDirEntry and nextDirEntry. See {@link getDirEntries} for which
     * entries are active.
     */
    public getDirectory(): TrsdosDirectory {
        // Map from position of directory entry to its slot. The key is the key() result
        // of DirEntryPosition.
        const slotsByPosition = new Map<string, TrsdosDirSlot>();
        // Without a readable HIT, or when ignoring it, assume it lists every entry.
        const hitInfo = this.hitIgnored ? "ignored" : this.getHitInfo();
        // Count of entries whose names are still blank, for naming them.
        let blankCount = 0;

        // Decode directory entries.
        for (const { sectorIndex, dirPosition } of this.getDirSectors()) {
            const dirSector = this.disk.readSector(dirPosition);
            if (dirSector !== undefined) {
                for (let i = 0; i < this.dirEntriesPerSector; i++) {
                    const dirEntryBinary = dirSector.data.subarray(i * this.dirEntryLength, (i + 1) * this.dirEntryLength);
                    const hitIndex = this.dirEntryToHitNumber(sectorIndex, i);
                    const hitHash = typeof hitInfo === "string" ? undefined : hitInfo.hit[hitIndex];
                    let dirEntry = decodeDirEntry(dirEntryBinary, this.geometry, this.version, hitHash, this.dateForm,
                        this.lastSectorIsCounted);
                    // console.log({side, sectorIndex, i, filename: dirEntry?.getFilename("/"), system: dirEntry?.isSystemFile()});
                    if (typeof dirEntry === "string") {
                        // TODO what to do with this error? Abort this method?
                    } else if (dirEntry !== undefined) {
                        // Don't record deleted entries, or ones the HIT doesn't list.
                        const unreachable = typeof hitInfo !== "string" && hitInfo.hit[hitIndex] === 0;
                        if (!unreachable) {
                            // Entries with blank names (see evaluate()): restore a system file's name
                            // if its slot and HIT byte confirm it. Name any other one BLANK<n>, since a
                            // blank name extracts as "_" and two of them would overwrite each other.
                            // Do this before the entry goes in the map so that the linking below uses
                            // the renamed objects. No warning here, since this method is called often.
                            let nameWasBlank = false;
                            if (!dirEntry.isExtendedEntry() && isBlankFilename(dirEntry.rawFilename)) {
                                nameWasBlank = true;
                                const reconstructedName = typeof hitInfo === "string" ? undefined :
                                    reconstructBlankFilename(this.version, hitIndex, hitInfo.hit[hitIndex], dirEntry);
                                if (reconstructedName !== undefined) {
                                    dirEntry = dirEntry.withRawFilename(reconstructedName);
                                } else {
                                    blankCount += 1;
                                    dirEntry = dirEntry.withRawFilename(("BLANK" + blankCount).padEnd(11, " "));
                                }
                            }
                            slotsByPosition.set(new DirEntryPosition(sectorIndex, i).key(), {
                                dirEntry,
                                hitIndex,
                                hitByte: typeof hitInfo === "string" ? undefined : hitInfo.hit[hitIndex],
                                nameWasBlank,
                            });
                        }
                    }
                }
            }
        }

        // Look up continuations by sector/index and update original entries.
        for (const {dirEntry} of slotsByPosition.values()) {
            if (dirEntry.prevDec !== undefined) {
                const position = this.hitNumberToDirEntry(dirEntry.prevDec);
                const prevDirEntry = slotsByPosition.get(position.key())?.dirEntry;
                if (prevDirEntry !== undefined) {
                    dirEntry.prevDirEntry = prevDirEntry;
                }
            }
            if (dirEntry.nextDec !== undefined) {
                const position = this.hitNumberToDirEntry(dirEntry.nextDec);
                const nextDirEntry = slotsByPosition.get(position.key())?.dirEntry;
                if (nextDirEntry !== undefined) {
                    dirEntry.nextDirEntry = nextDirEntry;
                }
            }
        }

        const slots = [...slotsByPosition.values()];

        // TRSDOS 1.3's and 2.7's system files aren't in the directory.
        const hitSystemFiles = typeof hitInfo === "string" ? [] :
            this.getHitSystemFiles(hitInfo, slots.map(slot => slot.dirEntry));

        // The files are the primary entries, leaving out the extended ones.
        const files = [...hitSystemFiles, ...slots.map(slot => slot.dirEntry)]
            .filter(d => !d.isExtendedEntry());

        return {slots, files};
    }

    /**
     * Find the primary directory entries of deleted files, scanning the directory sectors separately
     * from {@link getDirectory}, which never sees them. See "Deleting a file" in FLOPPY_FORMATS.md for
     * what each DOS leaves behind. Every TRSDOS-family disk is scanned whatever its DOS, since a file
     * may have been killed by another DOS than the one that wrote the disk.
     *
     * A candidate is accepted only if it decodes as a file with a name and extents that are on the
     * volume and outside the directory. Entries are linked to their extended entries when those can
     * be found; a broken link is left for {@link readFileWithDamage} to report. Unreachable entries
     * that duplicate a live file's extents are left out.
     *
     * @return the deleted files in directory order (by DEC), or a string saying why the scan can't run.
     */
    public getDeletedDirSlots(): TrsdosDeletedDirSlot[] | string {
        const directory = this.getDirectory();
        const liveHitIndexes = new Set<number>(directory.slots.map(slot => slot.hitIndex));
        // Without a HIT (or when ignoring it) nothing says which slots are free, so find only killed
        // entries, by bit 4 alone.
        const hitInfo = this.hitIgnored ? "ignored" : this.getHitInfo();
        const hit = typeof hitInfo === "string" ? undefined : hitInfo.hit;

        // Read every directory entry's bytes, by DEC.
        const rawEntries = new Map<number, Uint8Array>();
        for (const { sectorIndex, dirPosition } of this.getDirSectors()) {
            const dirSector = this.disk.readSector(dirPosition);
            if (dirSector !== undefined) {
                for (let i = 0; i < this.dirEntriesPerSector; i++) {
                    // Copy the bytes with the Uint8Array constructor: slice() on a Node Buffer shares memory.
                    const bytes = new Uint8Array(dirSector.data.subarray(i*this.dirEntryLength, (i + 1)*this.dirEntryLength));
                    rawEntries.set(this.dirEntryToHitNumber(sectorIndex, i), bytes);
                }
            }
        }
        if (rawEntries.size === 0) {
            return "can't read the directory";
        }

        // Extents of the live files, to recognize leftovers that duplicate them.
        const liveExtents = new Set<string>();
        for (const file of directory.files) {
            liveExtents.add(this.extentsKey(file));
        }

        const deletedSlots: TrsdosDeletedDirSlot[] = [];
        for (const [hitIndex, bytes] of rawEntries) {
            if (liveHitIndexes.has(hitIndex)) {
                continue;
            }
            const byte0 = bytes[0];
            // Bit 7 set is an extended entry (or a MultiDOS primary, which we can't tell; see FLOPPY_TODO.md).
            // TRSDOS 1.3 has no extended entries and doesn't use bit 7, so a killed entry there may have it.
            let bit7MarksExtended: boolean;
            switch (this.version) {
                case TrsdosVersion.V1_3:
                    bit7MarksExtended = false;
                    break;

                case TrsdosVersion.V2_3:
                case TrsdosVersion.V2_7:
                    bit7MarksExtended = true;
                    break;

                default:
                    assertNever(this.version);
            }
            if (bit7MarksExtended && (byte0 & 0x80) !== 0) {
                continue;
            }
            const hitIsZero = hit !== undefined && hit[hitIndex] === 0;

            let kind: TrsdosDeletedKind;
            if ((byte0 & 0x10) === 0) {
                kind = TrsdosDeletedKind.KILLED;
            } else if (hitIsZero) {
                kind = TrsdosDeletedKind.UNREACHABLE;
            } else {
                // Live, or something else.
                continue;
            }
            if (hit !== undefined && !hitIsZero) {
                // A non-zero HIT byte says the slot is in use, so it isn't deleted.
                continue;
            }

            // Decode a killed entry as if it were live, so that its fields come out as a live file's do.
            const dirEntry = this.decodeDeletedEntry(bytes, kind === TrsdosDeletedKind.KILLED ? 0x10 : 0);
            if (dirEntry === undefined || isBlankFilename(dirEntry.rawFilename) ||
                !this.hasPlausibleExtents(dirEntry)) {

                continue;
            }

            this.linkDeletedChain(dirEntry, hitIndex, kind, rawEntries, liveHitIndexes, hit);

            if (kind === TrsdosDeletedKind.UNREACHABLE && liveExtents.has(this.extentsKey(dirEntry))) {
                continue;
            }

            deletedSlots.push({dirEntry, kind, hitIndex, attributesUnknown: byte0 === 0x00});
        }

        deletedSlots.sort((a, b) => a.hitIndex - b.hitIndex);
        return deletedSlots;
    }

    /**
     * Decode a directory entry that isn't live, from a copy of its bytes with some bits of byte 0 set,
     * so that the decoder accepts it. The result keeps the byte 0 that's on disk.
     *
     * @param bytes the entry's bytes, which this doesn't change.
     * @param bitsToSet the bits to set in the copy's byte 0.
     * @return the entry, or undefined if it doesn't decode.
     */
    private decodeDeletedEntry(bytes: Uint8Array, bitsToSet: number): TrsdosDirEntry | undefined {
        const copy = new Uint8Array(bytes);
        copy[0] |= bitsToSet;
        switch (this.version) {
            case TrsdosVersion.V1_3:
                // Bit 7 means nothing here, and the decoder would read it as an extended entry.
                copy[0] &= 0x7F;
                break;

            case TrsdosVersion.V2_3:
            case TrsdosVersion.V2_7:
                break;

            default:
                assertNever(this.version);
        }
        const dirEntry = decodeDirEntry(copy, this.geometry, this.version, undefined, this.dateForm,
            this.lastSectorIsCounted);
        if (dirEntry === undefined || typeof dirEntry === "string") {
            return undefined;
        }
        return dirEntry.withStoredByte0(bytes[0]);
    }

    /**
     * Whether an entry has extents that could belong to a file: at least one, each with granules,
     * all on the volume, and none in the directory's granules.
     */
    private hasPlausibleExtents(dirEntry: TrsdosDirEntry): boolean {
        if (dirEntry.extents.length === 0) {
            return false;
        }

        const dirStart = this.dirLumpNumber*this.granulesPerLump;
        const dirEnd = dirStart + this.granulesPerDir;
        for (const extent of dirEntry.extents) {
            const start = extent.cylinderNumber*this.granulesPerLump + extent.granuleOffset;
            const end = start + extent.granuleCount;
            if (extent.granuleCount < 1 || end > this.granuleCount || (start < dirEnd && end > dirStart)) {
                return false;
            }
        }
        return true;
    }

    /**
     * A string that's equal for two files with the same extents, in order, following each file's
     * chain of extended entries.
     */
    private extentsKey(firstDirEntry: TrsdosDirEntry): string {
        const parts: string[] = [];
        for (const extent of this.getFileExtents(firstDirEntry)) {
            parts.push(extent.cylinderNumber + ":" + extent.granuleOffset + ":" + extent.granuleCount);
        }
        return parts.join(",");
    }

    /**
     * Follow a deleted primary entry's links to extended entries and attach each one that passes the
     * checks, setting prevDirEntry and nextDirEntry. The first link that fails ends the chain and leaves
     * the last entry's nextDirEntry undefined, so that reading the file reports the missing entry.
     *
     * @param primary the deleted primary entry.
     * @param primaryHitIndex the primary's DEC.
     * @param kind how the primary was found, which decides what an extended entry's byte 0 may be.
     * @param rawEntries every directory entry's bytes, by DEC.
     * @param liveHitIndexes the DECs of live entries, which can't be part of a deleted file.
     * @param hit the HIT, or undefined if it can't be used.
     */
    private linkDeletedChain(primary: TrsdosDirEntry, primaryHitIndex: number, kind: TrsdosDeletedKind,
                             rawEntries: Map<number, Uint8Array>, liveHitIndexes: Set<number>,
                             hit: Uint8Array | undefined): void {

        const visited = new Set<number>([primaryHitIndex]);
        let current = primary;
        let currentDec = primaryHitIndex;
        while (current.nextDec !== undefined) {
            const nextDec = current.nextDec;
            const bytes = rawEntries.get(nextDec);
            if (bytes === undefined || visited.has(nextDec) || liveHitIndexes.has(nextDec)) {
                return;
            }
            if (hit !== undefined && hit[nextDec] !== 0) {
                return;
            }
            // An extended entry's byte 1 is the DEC of the entry before it, and bytes 2-21 are zero.
            if (bytes[1] !== currentDec || !bytes.subarray(2, 22).every(b => b === 0)) {
                return;
            }

            let bitsToSet: number;
            switch (kind) {
                case TrsdosDeletedKind.KILLED:
                    // Killed, with bit 4 cleared from 0x90, or by TRSDOS 2.1's KILL.
                    if (bytes[0] !== 0x80 && bytes[0] !== 0x00) {
                        return;
                    }
                    bitsToSet = 0x90;
                    break;

                case TrsdosDeletedKind.UNREACHABLE:
                    if (bytes[0] !== 0x90) {
                        return;
                    }
                    bitsToSet = 0;
                    break;

                default:
                    assertNever(kind);
            }

            const next = this.decodeDeletedEntry(bytes, bitsToSet);
            if (next === undefined || !this.hasPlausibleExtents(next)) {
                return;
            }

            next.prevDirEntry = current;
            current.nextDirEntry = next;
            visited.add(nextDec);
            current = next;
            currentDec = nextDec;
        }
    }

    /**
     * Make directory entries for TRSDOS 1.3's and 2.7's system files, whose extents are in the HIT
     * sector rather than the directory, named SYS0/SYS through SYS14/SYS (1.3) or SYS23/SYS (2.7) by
     * their slots. Empty for the other versions. Skips slots whose extents can't be right (no
     * granules, past the disk or the lump, or in the directory), and clips each extent where the
     * next system file or the directory begins, because Tandy's 1.3 system disks give SYS3 three
     * granules where it has one (and 2.7SD gives SYS9 23 sectors where it has 16). Also skips a
     * system file that shares a granule with a file in the directory, whose entry the HIT vouches
     * for: the HIT's table outlives the system files on disks that were written over. On 2.7 a
     * file's size is the number of sectors its slot gives (clipped the same way), since 2.7 counts
     * sectors there. See "TRSDOS 1.3 system files" and "TRSDOS 2.7 system files" in FLOPPY_FORMATS.md.
     *
     * @param dirEntries the files in the directory.
     */
    private getHitSystemFiles(hitInfo: TrsdosHitInfo, dirEntries: TrsdosDirEntry[]): TrsdosDirEntry[] {
        // The first granule of the directory and of each system file, counting from the start of the disk.
        const dirStart = this.dirLumpNumber*this.granulesPerLump;
        const dirEnd = dirStart + this.granulesPerDir;
        const starts = new Map<number, number>();
        for (let i = 0; i < hitInfo.systemFiles.length; i++) {
            const extent = hitInfo.systemFiles[i];
            if (extent !== undefined && extent.granuleCount > 0 &&
                extent.granuleOffset < this.granulesPerLump && extent.cylinderNumber < this.lumpCount) {

                const start = extent.cylinderNumber*this.granulesPerLump + extent.granuleOffset;
                if (start < dirStart || start >= dirEnd) {
                    starts.set(i, start);
                }
            }
        }

        // The granules of the files in the directory.
        const usedGranules = new Set<number>();
        for (const dirEntry of dirEntries) {
            for (const extent of dirEntry.extents) {
                const start = extent.cylinderNumber*this.granulesPerLump + extent.granuleOffset;
                for (let granule = start; granule < start + extent.granuleCount; granule++) {
                    usedGranules.add(granule);
                }
            }
        }

        const boundaries = [dirStart, ...starts.values()];
        const systemFiles: TrsdosDirEntry[] = [];
        for (const [i, start] of starts) {
            const extent = hitInfo.systemFiles[i] as TrsdosExtent;
            const end = Math.min(start + extent.granuleCount, ...boundaries.filter(boundary => boundary > start));
            let overlapsDirFile = false;
            for (let granule = start; granule < end; granule++) {
                if (usedGranules.has(granule)) {
                    overlapsDirFile = true;
                }
            }
            if (overlapsDirFile) {
                continue;
            }

            const granuleCount = end - start;
            // 1.3's files fill their granules; 2.7's slot says how many sectors.
            const sectorCount = Math.min(granuleCount*this.sectorsPerGranule,
                hitInfo.systemFileSectorCounts[i] ?? Number.MAX_SAFE_INTEGER);
            const filename = ("SYS" + i).padEnd(8, " ") + "SYS";
            // In use, system, and invisible, like the 2.3 family's system files, with no date or passwords.
            const flags = 0x58;
            systemFiles.push(new TrsdosDirEntry(this.version, flags, 0, 0, undefined, undefined, undefined,
                0, 256, filename, undefined, undefined, sectorCount, undefined, undefined,
                [new TrsdosExtent(extent.cylinderNumber, extent.granuleOffset, granuleCount)]));
        }

        return systemFiles;
    }

    /**
     * Filename must be in TRSDOS format ("FOO/CMD").
     */
    public findFile(filename: string): TrsdosDirEntry | undefined {
        // TODO make this more efficient, maybe pass in filter.
        const entries = this.getDirEntries(true);
        for (const entry of entries) {
            if (entry.getFilename("/") === filename) {
                return entry;
            }
        }

        return undefined;
    }

    /**
     * The contents of the sectors on lump 1 (cylinder 1, since a lump is a cylinder in the layouts
     * that use this), as text with one character per byte. Tandy's 2.7DD/2.8 puts its version banner
     * there, in the second stage of its boot loader.
     */
    private getFirstDataCylinderText(): string {
        let text = "";
        for (let sectorOffset = 0; sectorOffset < this.sectorsPerLump; sectorOffset++) {
            const sectorPosition = this.logicalToPhysical(1, 0, sectorOffset);
            const data = this.disk.readSector(sectorPosition)?.data;
            if (data !== undefined) {
                text += bytesToText(data);
            }
        }

        return text;
    }

    /**
     * Decide which DOS wrote the disk, from what the disk says about itself.
     */
    private decodeDosName(): DosName {
        const gatInfo = this.getGatInfo();
        if (typeof gatInfo === "string") {
            return UNKNOWN_DOS_NAME;
        }

        const bootTrack = this.disk.getBootTrackText();
        const bootSector = this.getBootSector();
        const bootSectorDos = bootSector?.dos;

        switch (this.version) {
            case TrsdosVersion.V2_3:
                // Check the many DOSes that use this layout below.
                break;

            case TrsdosVersion.V1_3: {
                // System disks name their DOS in their system files, or in the resident, which
                // isn't always among them. Model III TRSDOS also names its version on the boot
                // track, data disks included.
                const banner = this.findSystemBanner(TRSDOS13_BANNERS, [{text: this.getResidentText(), raw: false}]);
                if (banner !== undefined) {
                    return banner;
                }
                const match = bootTrack.match(/version (1\.\d)/);
                if (match !== null) {
                    return makeDosName(DosFamily.TRSDOS, match[1]);
                }
                // The Model III's RAPIDOS is 1.3, with the TRSDOS 1.3 layout and its own boot sector.
                if (isRapidos3BootSectorDos(bootSectorDos)) {
                    return makeDosName(DosFamily.RAPIDOS, "1.3");
                }
                return this.decodeTrsdos1Release(bootSector);
            }

            case TrsdosVersion.V2_7: {
                // System disks name their version, such as "TRSDOS version 2.7DD", "2.7SD" or "2.8.0".
                // The text isn't on the single-density boot track (cylinder 0) but on cylinder 1.
                const match = this.getFirstDataCylinderText().match(/TRSDOS version (2\.\d[\w.]*)/);
                return match === null ? this.decodeTrsdos27Release(bootSector) : makeDosName(DosFamily.TRSDOS, match[1]);
            }

            default:
                assertNever(this.version);
        }

        // German NEWDOS/80 builds rename BOOT/SYS to GDOS/SYS or HDOS/SYS and DIR/SYS to INHALT/SYS,
        // and keep NEWDOS/80's banner.
        if (this.findFile("INHALT/SYS") !== undefined) {
            if (this.findFile("GDOS/SYS") !== undefined) {
                return makeDosName(DosFamily.G_DOS);
            }
            if (this.findFile("HDOS/SYS") !== undefined) {
                return makeDosName(DosFamily.H_DOS);
            }
        }

        // A banner only counts if its DOS could have written this layout: lumps that aren't whole
        // cylinders are NEWDOS/80's (and so NEWDOS/86's and /90's), MultiDOS's (and so Z'DOS's, LazyDos's,
        // and Esoteric's), and DoubleDOS's. (A NEWDOS/80 disk can carry another DOS's system files, which
        // then can't boot it.)
        // MultiDOS keeps its resident outside its files, on the boot track or on the cylinder
        // below the directory, and some editions keep their banner backwards.
        const dirCylinder = this.logicalToPhysical(this.dirLumpNumber, 0, 0).trackPosition.cylinderNumber;
        const banner = this.findSystemBanner(SYSTEM_BANNERS, [
            {text: reverseText(bootTrack), raw: false},
            {text: bootTrack, raw: true},
            {text: this.getCylinderText(dirCylinder - 1), raw: true},
        ]);
        if (banner !== undefined && (this.lumpTerm === "cylinder" || writesPartialLumps(banner.family))) {
            // "MultiDOS" with no version is also what the AUTO text that MultiDOS's FORMAT
            // leaves in the GAT (inside DIR/SYS) gives, so let its stub give the version.
            if (banner.family === DosFamily.MULTIDOS && banner.versions.length === 0) {
                return this.decodeMultiDosVersion(bootSectorDos, gatInfo.osVersion) ??
                    decodeMultiDos1Resident(bootTrack) ?? banner;
            }
            return banner;
        }

        // MultiDOS 1.4 through 1.7 boot sectors start with 3B FE. Something fills unused sectors
        // with "MULTIDOS" over and over, and that fill is left on disks that other DOSes and game
        // loaders formatted later, so it doesn't count, and neither does MULTIDOS in a list of DOSes
        // (see MULTIDOS_WORD). See "MultiDOS, Z'DOS and Esoteric" in FLOPPY_FORMATS.md.
        // Nor does text in a user file's sectors, which the DOS may have given to files like any others (see
        // "MultiDOS, Z'DOS and Esoteric"). Finding those sectors takes the whole directory, so only when the
        // text is there at all.
        const namesMultiDos = (text: string) =>
            MULTIDOS_WORD.test(text.replace(/(?:MULTIDOS){2,}/g, "")) || /Cosmopolitan|C\.E\.C\.|\(c\) CEC/.test(text);
        const bootTrackTextNamesMultiDos = namesMultiDos(bootTrack) &&
            namesMultiDos(this.getBootTrackTextOutsideUserFiles());
        const isMultiDos = bootTrackTextNamesMultiDos ||
            this.bootSectorStartsWith(0x3B, 0xFE) || isMultiDosBootSectorDos(bootSectorDos);
        if (isMultiDos || bootSectorDos === BootSectorDos.MULTIDOS_ESOTERIC) {
            return this.decodeMultiDosVersion(bootSectorDos, gatInfo.osVersion) ?? decodeMultiDos1Resident(bootTrack) ??
                (isMultiDos ? makeDosName(DosFamily.MULTIDOS) : multiDosOrEsoteric());
        }
        // UltraDOS's FORMAT writes "U" and the version in ASCII at 0xCB-0xCD ("U41").
        const ultraDosGatText = this.getGatText(0xCB, 0xCE);
        const hasUltraDosGat = /^U4\d$/.test(ultraDosGatText);
        if (bootTrack.includes("ULTRADOS") || hasUltraDosGat || bootSectorDos === BootSectorDos.ULTRADOS_4_1 ||
            bootSectorDos === BootSectorDos.ULTRADOS_4_2) {

            return this.decodeUltraDosRelease(bootTrack, bootSectorDos, ultraDosGatText);
        }
        if (bootTrack.includes("RAPIDOS") || isRapidos4BootSectorDos(bootSectorDos)) {
            const match = bootTrack.match(/Version (\d\.\d)/);
            if (match !== null) {
                return makeDosName(DosFamily.RAPIDOS, match[1]);
            }
            // The Model 4's RAPIDOS writes TRSDOS 6's GAT, with 2.0's FORMAT writing 0x62 and 1.3's
            // and 1.5's 0x60 (Ira).
            return gatInfo.osVersion === 0x62 ? makeDosName(DosFamily.RAPIDOS, "2.0") :
                gatInfo.osVersion === 0x60 ? makeDosName(DosFamily.RAPIDOS, "1.3", "1.5") : makeDosName(DosFamily.RAPIDOS);
        }

        // DoubleDOS writes TRSDOS 2.x's 0x21 at 0xCB, so its boot sector decides. Its system boot
        // sector doesn't tell its releases apart; its FORMAT's stub ends with its own version, at
        // byte 0x4F ("... UTILITY VERSION 1.20" or "1.21"). See "Boot sector code by DOS" in
        // FLOPPY_FORMATS.md.
        if (bootSectorDos === BootSectorDos.DOUBLEDOS) {
            return makeDosName(DosFamily.DOUBLEDOS, "4.2", "4.23", "4.24");
        }
        if (bootSectorDos === BootSectorDos.DOUBLEDOS_STUB && bootSector !== undefined) {
            const formatVersion = bootSector.data[0x4F];
            return formatVersion === 0x30 ? makeDosName(DosFamily.DOUBLEDOS, "4.2", "4.23") :
                formatVersion === 0x31 ? makeDosName(DosFamily.DOUBLEDOS, "4.24") : makeDosName(DosFamily.DOUBLEDOS);
        }

        // Super Utility+ writes its own version at 0xCB (0x22 and 0x31 look like TRSDOS 2.2 and
        // DOSPLUS 3.1, but aren't), so its data disks don't say which DOS used them. A version from
        // another major release means a DOS rewrote the GAT later, so then it's that DOS's.
        const superUtilityMajor = this.getSuperUtilityMajorVersion();
        const gatVersion = gatInfo.osVersion;
        if (superUtilityMajor !== undefined && gatVersion >> 4 === superUtilityMajor && (gatVersion & 0x0F) <= 9) {
            return makeDosName(DosFamily.SUPER_UTILITY_PLUS, `${superUtilityMajor}.${gatVersion & 0x0F}`);
        }

        // The LDOS line also writes its release number in the system sector. Where it disagrees
        // with the GAT's, the system sector's agrees with the banner on every system disk, so it
        // wins, but only when the boot sector is the LDOS line's. See "Boot sector code by DOS" in
        // FLOPPY_FORMATS.md.
        const isLdosVersion = (version: number): boolean =>
            (version >= 0x50 && version <= 0x53) || (version >= 0x60 && version <= 0x63);
        const systemSectorVersion = this.getSystemSectorVersion();
        let osVersion = gatVersion;
        if (isLdosLineBootSectorDos(bootSectorDos) && systemSectorVersion !== undefined &&
            isLdosVersion(systemSectorVersion)) {

            osVersion = systemSectorVersion;
        }
        const gat = this.disk.readSector(this.getGatPosition())?.data;
        const bootSys = this.getSystemDirEntryBytes("BOOT    SYS");
        const dirSys = this.getSystemDirEntryBytes("DIR     SYS");
        // FFORMAT writes 0x01 on some disks where FORMAT writes the DOS's version. They are TRSDOS 6's in
        // every other way, and LS-DOS 6.3.1 reads and writes them as its own and leaves the 0x01. Nothing
        // on them says which release FFORMAT ran under, so name the line only.
        const fformatWithoutVersion = bootSectorDos === BootSectorDos.FFORMAT_STUB && osVersion === 0x01;
        if (fformatWithoutVersion) {
            return {
                ...makeDosName(DosFamily.TRSDOS, "6"),
                or: makeDosName(DosFamily.LS_DOS, "6"),
            };
        }

        // The name for a version byte, from the GAT or the system sector.
        const nameForVersion = (version: number): DosName => {
            switch (version) {
                case 0x00:
                    return this.hasTrsdos23BBootSector() ? makeDosName(DosFamily.TRSDOS, "2.3B") : UNKNOWN_DOS_NAME;
                case 0x20:
                    return makeDosName(DosFamily.TRSDOS, "2.0");
                case 0x21:
                    // NEWDOS/80 1.0's FORMAT writes 0x21 too in single density on a system with
                    // DoubleZap 1.10 installed, but keeps its own boot sector. See "What each
                    // FORMAT writes, from Ira's bare disks" in FLOPPY_FORMATS.md.
                    if (this.hasNewdos80Version1BootSector()) {
                        return makeDosName(DosFamily.NEWDOS_80, "1.0");
                    }
                    // TRSDOS 2.1 through 2.3 all write 0x21, as do their derivatives NEWDOS 2.1,
                    // NEWDOS 3.0 and DoubleDOS, whose system disks are named by their banners. Only
                    // the 2.2 and 2.3 FORMATs write 0xB6 at 0x7D of the boot sector. The others write
                    // 0xE1, which every 2.x system disk also has, so 0xE1 says nothing.
                    if (bootSectorDos === BootSectorDos.TRSDOS_2 && bootSector !== undefined &&
                        bootSector.data[0x7D] === 0xB6) {

                        return makeDosName(DosFamily.TRSDOS, "2.2", "2.3");
                    }
                    return makeDosName(DosFamily.TRSDOS, "2.x");
                case 0x30:
                    // VTOS 3.0, 3.0.0 and 3.0.1 write the same boot sector and GAT (Ira).
                    return makeDosName(DosFamily.VTOS, "3.0", "3.0.0", "3.0.1");
                case 0x31: case 0x32: case 0x33: case 0x34: case 0x35:
                    return makeDosName(DosFamily.DOSPLUS, `3.${version & 0x0F}`);
                case 0x40:
                    // Written by VTOS 4.0, DOSPLUS 3.4a and 3.4D, and the Model I and III DOSPLUS 4.0
                    // (not DOSPLUS IV, which writes 0x60).
                    if (bootTrack.includes("VTOS")) {
                        return makeDosName(DosFamily.VTOS, "4.0");
                    }
                    if (bootSectorDos === BootSectorDos.LDOS) {
                        // VTOS 4.0 shares LDOS's boot sector.
                        return makeDosName(DosFamily.VTOS, "4.0");
                    }
                    if (bootSectorDos === BootSectorDos.DOSPLUS_3) {
                        return makeDosName(DosFamily.DOSPLUS, "3.4");
                    }
                    if (bootSectorDos === BootSectorDos.DOSPLUS_EMPTY) {
                        // Could be 3.4a or the Model I and III's 4.0.
                        return makeDosName(DosFamily.DOSPLUS);
                    }
                    // DOSPLUS's FORMAT gives the master password no password (96 42), where the other
                    // DOSes that write 0x40 give it PASSWORD (E0 42) (Ira).
                    return bootTrack.includes("DOSPLUS") || hexBytesAt(gat, 0xCE, "96 42") ? makeDosName(DosFamily.DOSPLUS) :
                        UNKNOWN_DOS_NAME;
                case 0x50:
                    // Kim Watt's utility disks also write 0x50, with neither of these.
                    if (bootSectorDos === BootSectorDos.LDOS || systemSectorVersion === 0x50) {
                        return makeDosName(DosFamily.LDOS, "5.0");
                    }
                    return this.decodeDosplusFromPasswords(bootSys) ?? UNKNOWN_DOS_NAME;
                case 0x51:
                    return bootSectorDos === BootSectorDos.LDOS ? decodeLdos51Release(bootSys) : makeDosName(DosFamily.LDOS, "5.1");
                case 0x53:
                    // Disks with TRSDOS 2.x's boot sector and 0x53 carry NEWDOS 3.0's system on
                    // cylinder 0, though NEWDOS 3.0's FORMAT writes 0x21. LDOS has its own boot sector.
                    // See "Boot sector code by DOS" in FLOPPY_FORMATS.md.
                    if (bootSectorDos === BootSectorDos.TRSDOS_2) {
                        return makeDosName(DosFamily.NEWDOS, "3.0");
                    }
                    return bootSectorDos === BootSectorDos.LDOS ? decodeLdos53Release(bootSys, dirSys) : makeDosName(DosFamily.LDOS, "5.3");
                case 0x60:
                    // DOSPLUS IV writes the TRSDOS 6 GAT, so test for it first.
                    if (bootTrack.includes("DOSPLUS") || bootSectorDos === BootSectorDos.DOSPLUS_IV ||
                        bootSectorDos === BootSectorDos.DOSPLUS_EMPTY || hexBytesAt(bootSys, 0x10, "DD 23")) {

                        return makeDosName(DosFamily.DOSPLUS_IV);
                    }
                    return makeDosName(DosFamily.TRSDOS, bootSectorDos === BootSectorDos.TRSDOS_6_0_STUB ? "6.0.0" : "6.0");
                case 0x61:
                    // TRSDOS 6.01.00 writes 6.0.0's stub.
                    if (bootSectorDos === BootSectorDos.TRSDOS_6_0_STUB) {
                        return makeDosName(DosFamily.TRSDOS, "6.1.0");
                    }
                    return bootSectorDos === BootSectorDos.TRSDOS_6_1_STUB ? makeDosName(DosFamily.TRSDOS, "6.1.1", "6.1.2") : makeDosName(DosFamily.TRSDOS, "6.1");
                case 0x62:
                    // 6.02.00 and 6.02.01 write the same data disk.
                    return makeDosName(DosFamily.TRSDOS, "6.2");
                case 0x63:
                    return this.decodeLsdos63Release(bootSys);
                case 0x80:
                    return makeDosName(DosFamily.NEWDOS_80, "1.0");
                case 0x82:
                    // 2.0, 2.5, and 2.74 write the same data disk, and 3.0 has its own boot sector. A system
                    // disk whose banner was written over still has its release's code.
                    return bootSectorDos === BootSectorDos.NEWDOS_80_3 ? makeDosName(DosFamily.NEWDOS_80, "3.0") :
                        this.findSystemBanner(NEWDOS_80_2_CODE) ?? makeDosName(DosFamily.NEWDOS_80, "2.0", "2.5", "2.74");
                case 0xFC:
                    return makeDosName(DosFamily.TRSDOS, "3.0");
                default:
                    // Among others: 0x22 (Super Utility+ 2.2's version, not TRSDOS 2.2, on a disk
                    // whose boot sector isn't Super Utility+'s), and 0x55 (UltraDOS's "U").
                    return this.decodeDosplusFromPasswords(bootSys) ?? UNKNOWN_DOS_NAME;
            }
        };

        // FFORMAT writes the same version byte in the GAT and the system sector, so where they disagree,
        // something rewrote one of them later, and nothing says which DOS that was.
        const fformatVersionsDisagree = bootSectorDos === BootSectorDos.FFORMAT_STUB &&
            systemSectorVersion !== undefined && isLdosVersion(systemSectorVersion) && isLdosVersion(gatVersion) &&
            systemSectorVersion !== gatVersion;
        if (fformatVersionsDisagree) {
            return {...nameForVersion(gatVersion), or: nameForVersion(systemSectorVersion)};
        }
        return nameForVersion(osVersion);
    }

    /**
     * The release of UltraDOS: the banner's, or the one whose boot sector the disk has, which is the
     * system last put on it, or else the one whose FORMAT wrote the GAT. See "Boot sector code by
     * DOS" in FLOPPY_FORMATS.md.
     *
     * @param bootTrack the boot track's text.
     * @param bootSectorDos the DOS of the boot sector, if we recognize it.
     * @param gatText GAT bytes 0xCB-0xCD as text, which UltraDOS's FORMAT sets to "U41" or "U42".
     */
    private decodeUltraDosRelease(bootTrack: string, bootSectorDos: BootSectorDos | undefined,
                                  gatText: string): DosName {

        const match = bootTrack.match(/ULTRADOS DISK OPERATING SYSTEM VERSION (\d\.\d)/);
        if (match !== null) {
            return makeDosName(DosFamily.ULTRADOS, match[1]);
        }
        if (bootSectorDos === BootSectorDos.ULTRADOS_4_1) {
            return makeDosName(DosFamily.ULTRADOS, "4.1");
        }
        if (bootSectorDos === BootSectorDos.ULTRADOS_4_2) {
            return makeDosName(DosFamily.ULTRADOS, "4.2");
        }
        const gatMatch = gatText.match(/^U(\d)(\d)$/);
        return gatMatch === null ? makeDosName(DosFamily.ULTRADOS) :
            makeDosName(DosFamily.ULTRADOS, `${gatMatch[1]}.${gatMatch[2]}`);
    }

    /**
     * The release of TRSDOS 2.7 or 2.8 on a disk with no banner, from its boot sector, or "TRSDOS
     * 2.7" if we don't recognize that. See "Boot sector code by DOS" in FLOPPY_FORMATS.md.
     *
     * @param bootSector the boot sector, if we recognize it.
     */
    private decodeTrsdos27Release(bootSector: {dos: BootSectorDos, data: Uint8Array} | undefined): DosName {
        if (bootSector?.dos === BootSectorDos.TRSDOS_2_7_SD) {
            return makeDosName(DosFamily.TRSDOS, "2.7SD");
        }
        if (bootSector?.dos === BootSectorDos.TRSDOS_2_7_STUB) {
            // Their FORMATs write the same stub.
            return makeDosName(DosFamily.TRSDOS, "2.7", "2.8");
        }
        if (bootSector?.dos === BootSectorDos.TRSDOS_2_7) {
            // The system boot sector names its release at 0xF6-0xF8.
            if (hexBytesAt(bootSector.data, 0xF6, "00 52 08")) {
                return makeDosName(DosFamily.TRSDOS, "2.7DD");
            }
            if (hexBytesAt(bootSector.data, 0xF6, "01 21 58")) {
                return makeDosName(DosFamily.TRSDOS, "2.8");
            }
        }
        return makeDosName(DosFamily.TRSDOS, "2.7");
    }

    /**
     * The release of Model III TRSDOS that formatted a disk with no banner, from the release byte
     * in Tandy's boot sector, and for 1.3's byte, the GAT, the HIT and BOOT/SYS. "TRSDOS 1.x" if
     * they don't say. See "The TRSDOS 1.3 layout's DOSes" in FLOPPY_FORMATS.md.
     *
     * @param bootSector the boot sector, if we recognize it.
     */
    private decodeTrsdos1Release(bootSector: {dos: BootSectorDos, data: Uint8Array} | undefined): DosName {
        const unknown = makeDosName(DosFamily.TRSDOS, "1.x");

        // Tandy's boot sector keeps the release in BCD at 0xFE, with 0x28 at 0xFF.
        if (bootSector === undefined || bootSector.dos !== BootSectorDos.TRSDOS_1 || bootSector.data[0xFF] !== 0x28) {
            return unknown;
        }
        // Only the releases that exist: 1.1 through 1.5.
        const release = bootSector.data[0xFE];
        if (release < 0x11 || release > 0x15) {
            return unknown;
        }

        // Only GRL's 1.5 FORMAT adds a BOOT/SYS entry, so one on another disk means something
        // else formatted it.
        const hasBootSys = this.findFile("BOOT/SYS") !== undefined;
        if (release !== 0x13) {
            return hasBootSys ? unknown : makeDosName(DosFamily.TRSDOS, `1.${release & 0x0F}`);
        }

        // 1.3.2, 1.3I, 1.4's FORMAT and GRL's 1.5 also write 1.3's byte. GRL's FORMAT writes its
        // own master password hash and BOOT/SYS passwords.
        const gat = this.disk.readSector(this.getGatPosition())?.data;
        const bootSys = this.getSystemDirEntryBytes("BOOT    SYS");
        if (hexBytesAt(gat, 0xCE, "F2 92") || hexBytesAt(bootSys, 0x10, "87 55 EF 5C")) {
            return makeDosName(DosFamily.TRSDOS, "1.5");
        }
        if (hasBootSys) {
            return unknown;
        }
        // 1.4's FORMAT also writes 0xFF at HIT byte 0xC0, and 1.3.2's, 1.3I's and 1.4's the blank
        // master password (1.3's is PASSWORD).
        const hit = this.disk.readSector(this.getHitPosition())?.data;
        if (hit?.[0xC0] === 0xFF) {
            return makeDosName(DosFamily.TRSDOS, "1.4");
        }
        if (hexBytesAt(gat, 0xCE, "EF 5C")) {
            return makeDosName(DosFamily.TRSDOS, "1.3.2", "1.3I", "1.4");
        }
        return makeDosName(DosFamily.TRSDOS, "1.3");
    }

    /**
     * The name and releases of a MultiDOS disk with no banner, from the data-disk stub that its
     * FORMAT wrote and the directory, or undefined if they don't say. See "MultiDOS, Z'DOS and
     * Esoteric" in FLOPPY_FORMATS.md.
     *
     * @param bootSectorDos the DOS of the boot sector, if we recognize it.
     * @param gatVersion GAT byte 0xCB.
     */
    private decodeMultiDosVersion(bootSectorDos: BootSectorDos | undefined, gatVersion: number): DosName | undefined {
        switch (bootSectorDos) {
            case BootSectorDos.MULTIDOS_1_5_STUB:
                return gatVersion === 0x15 ? makeDosName(DosFamily.MULTIDOS, "1.5") : gatVersion === 0x16 ? makeDosName(DosFamily.MULTIDOS, "1.6") : undefined;

            case BootSectorDos.MULTIDOS_1_7_STUB:
                if (gatVersion === 0xFF) {
                    return makeDosName(DosFamily.MULTIDOS, "2.10");
                }
                if (gatVersion === 0x17) {
                    // FORMAT adds a BOOT/SYS entry from 2.00 on.
                    return this.getSystemDirEntryBytes("BOOT    SYS") !== undefined
                        ? makeDosName(DosFamily.MULTIDOS, "2.00") : makeDosName(DosFamily.MULTIDOS, "1.7", "1.7.1", "1.71");
                }
                return undefined;

            case BootSectorDos.MULTIDOS_ESOTERIC: {
                // These FORMATs all write the same disk, but copying the system writes each release's
                // own DIR/SYS passwords.
                const dirSys = this.getSystemDirEntryBytes("DIR     SYS");
                return MULTIDOS_DIR_SYS_PASSWORDS.find(({passwords}) => hexBytesAt(dirSys, 0x10, passwords))?.name;
            }

            case BootSectorDos.MULTIDOS_II:
                // A DOS of its own, whose version no disk of ours records outside its banner.
                return makeDosName(DosFamily.MULTIDOS_II);

            default:
                // We have no disks to check Ira's rules for the others' data disks against. A system
                // disk can still be told by its boot sector and DIR/SYS's passwords.
                return this.decodeMultiDosSystemRelease();
        }
    }

    /**
     * The releases of a MultiDOS 1.x or 2.00 system disk with no banner (as after killing its system files),
     * from its boot sector and DIR/SYS's passwords, which must agree, or undefined if they don't, or we don't
     * know them. See {@link MULTIDOS_SYSTEM_BOOT_SECTORS}.
     */
    private decodeMultiDosSystemRelease(): DosName | undefined {
        const bootTrack = this.geometry.bootTrack;
        const bootSector = bootTrack === undefined ? undefined :
            this.disk.readSector(bootTrack.firstSectorPosition())?.data;
        // Not getSystemDirEntryBytes(), since from 1.7 on DIR/SYS is in the last directory sector.
        const slots = this.getDirectory().slots;
        const dirSysSlot = slots.find(slot => slot.dirEntry.rawFilename === DIR_SYS_RAW_FILENAME) ??
            slots.find(slot => slot.dirEntry.rawFilename === COMPUTER_SHACK_DIR_SYS_RAW_FILENAME &&
                slot.dirEntry.isSystemFile());
        let dirSys: Uint8Array | undefined;
        if (dirSysSlot !== undefined) {
            const {sectorPosition, offset} = this.getDirEntryLocation(dirSysSlot.hitIndex);
            dirSys = this.disk.readSector(sectorPosition)?.data.subarray(offset, offset + this.dirEntryLength);
        }
        const match = MULTIDOS_SYSTEM_BOOT_SECTORS.find(({prefix, passwords}) =>
            hexBytesAt(bootSector, 0, prefix) && hexBytesAt(dirSys, 0x10, passwords));
        return match === undefined ? undefined : makeDosName(DosFamily.MULTIDOS, ...match.versions);
    }

    /**
     * The release of LS-DOS 6.3 that formatted a disk with no banner, from the media block (GAT
     * bytes 0xF6-0xF8) and BOOT/SYS's update password, which change together. See "Boot sector
     * code by DOS" in FLOPPY_FORMATS.md.
     *
     * @param bootSys BOOT/SYS's directory entry, if the disk has one.
     */
    private decodeLsdos63Release(bootSys: Uint8Array | undefined): DosName {
        const mediaText = this.getGatText(0xF6, 0xF9);
        if (mediaText === "631" && hexBytesAt(bootSys, 0x10, "F4 71")) {
            return makeDosName(DosFamily.LS_DOS, "6.3.1");
        }
        if (mediaText === "LSI" && hexBytesAt(bootSys, 0x10, "F6 37")) {
            return makeDosName(DosFamily.LS_DOS, "6.3.0");
        }
        return makeDosName(DosFamily.LS_DOS, "6.3");
    }

    /**
     * DOSPLUS and the releases whose FORMAT gives BOOT/SYS the passwords that this one has, or
     * undefined if they aren't DOSPLUS's. For disks whose GAT byte 0xCB names no DOS. See "Boot
     * sector code by DOS" in FLOPPY_FORMATS.md. The name is marked
     * {@link DosName.fromPasswordsOnly}, which gets it no rule set in `ruleSetForDisk()`, since
     * something other than DOSPLUS may have written the GAT, unless the boot sector is DOSPLUS's
     * too: then two things that only DOSPLUS's FORMAT writes agree, and the disk is DOSPLUS's.
     *
     * @param bootSys BOOT/SYS's directory entry, if the disk has one.
     */
    private decodeDosplusFromPasswords(bootSys: Uint8Array | undefined): DosName | undefined {
        let versions: string[];
        if (hexBytesAt(bootSys, 0x10, "7E B2 82 2A")) {
            versions = ["3.1", "3.2"];
        } else if (hexBytesAt(bootSys, 0x10, "27 0B 82 2A")) {
            versions = ["3.2.1", "3.3", "3.4"];
        } else {
            return undefined;
        }
        const name = makeDosName(DosFamily.DOSPLUS, ...versions);
        return this.getBootSectorDos() === BootSectorDos.DOSPLUS_3 ? name : {...name, fromPasswordsOnly: true};
    }

    /**
     * The directory entry of BOOT/SYS or DIR/SYS, which FORMAT puts in DEC 0x00 or 0x01 (MultiDOS
     * has DIR/SYS in either), or undefined if neither slot holds an active entry with that name.
     *
     * @param rawFilename the name as the entry stores it, padded to 8 and 3 characters.
     */
    private getSystemDirEntryBytes(rawFilename: "BOOT    SYS" | "DIR     SYS"): Uint8Array | undefined {
        for (const hitIndex of [0x00, 0x01]) {
            const location = this.getDirEntryLocation(hitIndex);
            const sector = this.disk.readSector(location.sectorPosition)?.data;
            if (sector === undefined) {
                continue;
            }
            const entry = sector.subarray(location.offset, location.offset + this.dirEntryLength);
            const isActive = (entry[0] & 0x10) !== 0;
            if (isActive && bytesToText(entry.subarray(5, 16)) === rawFilename) {
                return entry;
            }
        }

        return undefined;
    }

    /**
     * Search the text of the system files for one of the banners, returning the DOS it names, or
     * undefined if there isn't one.
     */
    private findSystemBanner(banners: readonly SystemFileBanner[] = SYSTEM_BANNERS,
                             otherTexts: {text: string, raw: boolean}[] = []): DosName | undefined {

        // Each system file's text, then the other texts to search, each searched by the banners with
        // the same "raw".
        const texts = [...this.getSystemFileTexts(), ...otherTexts.map(({text, raw}) => ({filename: "", text, raw}))];

        for (const banner of banners) {
            const bannerTexts = texts
                .filter(({filename, raw}) => raw === (banner.raw ?? false) &&
                    (banner.file === undefined || banner.file.test(filename)))
                .map(({text}) => text);
            const name = findDosBanner([banner], bannerTexts);
            if (name !== undefined) {
                return name;
            }
        }

        return undefined;
    }

    /**
     * The text of each system file (extension SYS), as loaded and as stored, each also negated, with the file's
     * name and whether the text is the stored one ("raw"). Reads the directory and files, and needs no DOS name.
     * Both the boot loader and the DOS name search it, so it's kept after the first call.
     */
    private getSystemFileTexts(): readonly SystemFileText[] {
        if (this.systemFileTexts !== undefined) {
            return this.systemFileTexts;
        }
        const texts: SystemFileText[] = [];
        for (const dirEntry of this.getDirEntries(true)) {
            if (dirEntry.getExtension().toUpperCase() === "SYS") {
                const filename = dirEntry.getFilename("/");
                const binary = this.readFileData(dirEntry, undefined);
                const text = this.getProgramText(binary);
                const rawText = bytesToText(binary);
                texts.push({filename, text, raw: false}, {filename, text: negateText(text), raw: false},
                    {filename, text: rawText, raw: true}, {filename, text: negateText(rawText), raw: true});
            }
        }

        this.systemFileTexts = texts;
        return texts;
    }

    /**
     * The bytes a program loads, as Latin-1 text. Strings in a CMD file can straddle the headers
     * of its load records, so join the records' data. Other files are taken as is.
     */
    private getProgramText(binary: Uint8Array): string {
        const cmdProgram = decodeCmdProgram(binary);
        const loadBlocks = cmdProgram?.chunks.filter((chunk): chunk is CmdLoadBlockChunk =>
            chunk instanceof CmdLoadBlockChunk) ?? [];
        return loadBlocks.length > 0
            ? loadBlocks.map(chunk => bytesToText(chunk.loadData)).join("")
            : bytesToText(binary);
    }

    /**
     * The boot track's text, as from getBootTrackText(), but without the sectors that user (non-system) files
     * own or that the GAT says are free. On DOSes that let files use the boot track's free granules, as LDOS and NEWDOS/80 do, a file's data
     * there is the user's, not the DOS's, and may name another DOS. System files stay in, since MultiDOS's own
     * resident is one on some disks. See "MultiDOS, Z'DOS and Esoteric" in FLOPPY_FORMATS.md.
     */
    private getBootTrackTextOutsideUserFiles(): string {
        const bootTrack = this.geometry.bootTrack;
        if (bootTrack === undefined) {
            return "";
        }
        const skipped = new Set<string>();
        for (const dirEntry of this.getDirEntries(false)) {
            for (const position of this.getFileSectorPositions(dirEntry)) {
                skipped.add(position.key());
            }
        }
        // Nor the granules that the GAT says are free: they hold what a killed file left there, and
        // killing a file mustn't change the disk's DOS (a mailing list or a document's trademark
        // notice names Cosmopolitan Electronics or MultiDOS often enough).
        const gatInfo = this.getGatInfo();
        if (typeof gatInfo !== "string") {
            const lumpCount = Math.min(this.lumpCount, gatInfo.gat.length);
            for (let lump = 0; lump < lumpCount; lump++) {
                for (let granule = 0; granule < this.granulesPerLump; granule++) {
                    if ((gatInfo.gat[lump] & (1 << granule)) === 0) {
                        for (const position of this.getGranuleSectorPositions(lump, granule)) {
                            skipped.add(position.key());
                        }
                    }
                }
            }
        }
        let text = "";
        for (const sectorPosition of bootTrack.sectorPositions()) {
            const data = skipped.has(sectorPosition.key()) ? undefined : this.disk.readSector(sectorPosition)?.data;
            if (data !== undefined) {
                text += bytesToText(data);
            }
        }
        return text;
    }

    /**
     * The contents of side 0 of a cylinder, in sector number order, as text with one character
     * per byte. Sectors that can't be read are skipped.
     */
    private getCylinderText(cylinder: number): string {
        // Sectors are numbered from 0 or from 1, so try both ends.
        const trackPosition = new TrackPosition(cylinder, 0);
        let text = "";
        for (let sectorNumber = 0; sectorNumber <= this.geometry.modalDataSectorSpan; sectorNumber++) {
            const sectorPosition = new SectorPosition(trackPosition, sectorNumber);
            if (this.disk.hasSectorData(sectorPosition)) {
                const data = this.disk.readSector(sectorPosition)?.data;
                if (data !== undefined) {
                    text += bytesToText(data);
                }
            }
        }
        return text;
    }

    /**
     * The text of the resident DOS of the TRSDOS 1.3 layout, which is a load module on cylinder
     * 0 after the boot sector, and which the system file table can leave out. See "TRSDOS 1.3
     * system files" in FLOPPY_FORMATS.md. Empty if there's no boot track.
     */
    private getResidentText(): string {
        const sectorPositions = this.geometry.bootTrack?.sectorPositions() ?? [];
        const parts: Uint8Array[] = [];
        for (const sectorPosition of sectorPositions.slice(1)) {
            const data = this.disk.readSector(sectorPosition)?.data;
            if (data !== undefined) {
                parts.push(data);
            }
        }
        return this.getProgramText(concatByteArrays(parts));
    }

    /**
     * Bytes [begin, end) of the GAT sector as Latin-1 text, or an empty string if it can't be read.
     */
    private getGatText(begin: number, end: number): string {
        const gatSector = this.disk.readSector(this.logicalToPhysical(this.dirLumpNumber, 0, 0));
        return gatSector === undefined ? "" : bytesToText(gatSector.data.subarray(begin, end));
    }

    /**
     * The DOS whose FORMAT wrote this disk's boot sector, as far as its opening bytes can tell, or
     * undefined if there's no boot sector or we don't recognize it.
     */
    public getBootSectorDos(): BootSectorDos | undefined {
        return this.getBootSector()?.dos;
    }

    /**
     * Whether this is a system disk, which holds its DOS's own files, rather than a data disk. A disk is a
     * system disk if its directory (including system files) has a file whose name ends in /SYS, other than
     * BOOT/SYS and DIR/SYS, which every DOS's FORMAT puts on data disks too. RAPIDOS is the exception: it keeps its
     * system on the boot track, with only BOOT/SYS in the directory, so a RAPIDOS disk is a system disk
     * unless its boot sector is the data-disk stub that RAPIDOS's FORMAT writes. See "System disks and data
     * disks" in FLOPPY_FORMATS.md.
     */
    public isSystemDisk(): boolean {
        if (this.dosName.family === DosFamily.RAPIDOS) {
            const bootSectorDos = this.getBootSectorDos();
            return bootSectorDos !== BootSectorDos.RAPIDOS_3_STUB && bootSectorDos !== BootSectorDos.RAPIDOS_4_STUB;
        }

        return this.getDirEntries(true).some(entry => {
            const name = entry.getFilename("/").toUpperCase();
            return name.endsWith("/SYS") && name !== "BOOT/SYS" && name !== "DIR/SYS";
        });
    }

    /**
     * Whether this is a data disk whose boot sector only prints a message ({@link isDataDiskMessageStub}), with
     * nothing else a ROM could boot: the Model I ROM boots the boot track's first sector, and the Model III and 4
     * ROMs boot cylinder 0 sector 1 in double density only, so that sector has to be missing, single density, or
     * one byte over and over, since copy and game disks may keep such a stub in sector 0 and their own loader in
     * sector 1. See "Data disks with a message-only boot sector" in FLOPPY_FORMATS.md.
     */
    public hasDataDiskMessageStub(): boolean {
        const bootTrack = this.geometry.bootTrack;
        if (bootTrack === undefined || this.isSystemDisk()) {
            return false;
        }

        const firstSector = this.disk.readSector(bootTrack.firstSectorPosition());
        if (firstSector === undefined || !isDataDiskMessageStub(firstSector.data)) {
            return false;
        }

        const sectorOne = SectorPosition.make(0, bootTrack.trackPosition.side, 1);
        if (!this.disk.hasSectorData(sectorOne)) {
            return true;
        }
        const sectorOneData = this.disk.readSector(sectorOne);
        return sectorOneData !== undefined && (sectorOneData.density === Density.SINGLE ||
            sectorOneData.data.every(b => b === sectorOneData.data[0]));
    }

    /**
     * Whether this is a data disk (no system files) with TRSDOS 2.x's boot sector, the one that TRSDOS 2.x's and
     * NEWDOS 2.1's and 3.0's FORMATs write, which says "NO SYSTEM" when there's no SYS0. This doesn't look at the
     * GAT: the write gate uses it only when the disk names no DOS. See "Data disks with TRSDOS 2.x's boot sector"
     * in FLOPPY_FORMATS.md.
     */
    public hasTrsdos2DataDiskBootSector(): boolean {
        return !this.isSystemDisk() && this.getBootSectorDos() === BootSectorDos.TRSDOS_2;
    }

    /**
     * The boot sector's contents and the DOS whose FORMAT wrote it, if we recognize it. This looks
     * at the boot track's first sector, then at cylinder 0 sector 1 on the same side, since the
     * Model III and 4 ROMs boot that one. Undefined if there's no boot track, the sectors can't
     * be read, or nothing matches.
     */
    private getBootSector(): {dos: BootSectorDos, data: Uint8Array} | undefined {
        for (const data of this.getBootSectorCandidates()) {
            const dos = matchBootSectorDos(data);
            if (dos !== undefined) {
                return {dos, data};
            }
        }

        return undefined;
    }

    /**
     * The contents of the sectors that a boot could start from: the boot track's first sector, then
     * cylinder 0 sector 1 on the same side. Only those that exist and can be read, so that disks
     * without a sector 1 log nothing.
     */
    private getBootSectorCandidates(): Uint8Array[] {
        const bootTrack = this.geometry.bootTrack;
        if (bootTrack === undefined) {
            return [];
        }

        const side = bootTrack.trackPosition.side;
        const sectorPositions = [bootTrack.firstSectorPosition(), SectorPosition.make(0, side, 1)]
            .filter(sectorPosition => this.disk.hasSectorData(sectorPosition));
        const candidates: Uint8Array[] = [];
        for (const sectorPosition of sectorPositions) {
            const data = this.disk.readSector(sectorPosition)?.data;
            if (data !== undefined) {
                candidates.push(data);
            }
        }

        return candidates;
    }

    /**
     * The program that the boot sector starts, if it's one we know that isn't a DOS (see
     * {@link BootLoader}), or undefined.
     */
    private decodeBootLoader(): BootLoaderName | undefined {
        // A transfer program's sign-on in a system file is the most specific evidence, so it goes first.
        const systemFileTexts = this.getSystemFileTexts().map(({text}) => text);
        const programInFiles = findSystemFileBootLoader(systemFileTexts);
        if (programInFiles !== undefined) {
            return programInFiles;
        }

        for (const data of this.getBootSectorCandidates()) {
            const bootLoader = matchBootLoader(data);
            if (bootLoader !== undefined) {
                // Kim Watt's File Transfer Utility keeps its sign-on on one of the cylinders after the boot track.
                const isKimWattBoot = bootLoader.loader === BootLoader.KIM_WATT_BOOT;
                const signsOn = isKimWattBoot && [1, 2, 3].some(cylinder =>
                    textSignsOnKimWattFileTransfer(this.getCylinderText(cylinder)));
                return signsOn ? makeBootLoaderName(BootLoader.KIM_WATT_FILE_TRANSFER) : bootLoader;
            }
        }

        return undefined;
    }

    /**
     * Byte 0 of cylinder 0 sector 2 (on the boot track's side), where the LDOS line writes its
     * release number. Undefined if there's no boot track or the sector can't be read.
     */
    private getSystemSectorVersion(): number | undefined {
        const bootTrack = this.geometry.bootTrack;
        if (bootTrack === undefined) {
            return undefined;
        }

        const sectorPosition = SectorPosition.make(0, bootTrack.trackPosition.side, 2);
        return this.disk.hasSectorData(sectorPosition) ? this.disk.readSector(sectorPosition)?.data[0] : undefined;
    }

    /**
     * Whether the boot sector starts with these bytes. False if the disk has no boot track.
     */
    private bootSectorStartsWith(...bytes: number[]): boolean {
        const bootTrack = this.geometry.bootTrack;
        if (bootTrack === undefined) {
            return false;
        }
        const bootSector = this.disk.readSector(bootTrack.firstSectorPosition());
        return bootSector !== undefined && bytes.every((b, i) => bootSector.data[i] === b);
    }

    /**
     * Whether the boot sector is one of Kim Watt's and names this candidate's directory lump in its byte 2.
     * His transfer disks list no BOOT/SYS or DIR/SYS, so this stands in for DIR/SYS. See "Kim Watt's transfer
     * programs" in FLOPPY_FORMATS.md.
     */
    private kimWattBootSectorNamesDir(): boolean {
        const bootTrack = this.geometry.bootTrack;
        const bootSector = bootTrack === undefined ? undefined : this.disk.readSector(bootTrack.firstSectorPosition());
        return bootSector !== undefined && matchBootLoader(bootSector.data)?.loader === BootLoader.KIM_WATT_BOOT &&
            this.getBootSectorDirLump() === this.dirLumpNumber;
    }

    /**
     * The major version of the Super Utility+ whose boot sector this disk has, or undefined if it
     * has another or no boot track.
     */
    private getSuperUtilityMajorVersion(): number | undefined {
        const bootTrack = this.geometry.bootTrack;
        if (bootTrack === undefined) {
            return undefined;
        }
        const bootSector = this.disk.readSector(bootTrack.firstSectorPosition());
        if (bootSector === undefined) {
            return undefined;
        }
        const data = bootSector.data;
        for (const superUtility of SUPER_UTILITY_BOOT_SECTORS) {
            const expected = [...superUtility.code, ...[...superUtility.message].map(c => c.charCodeAt(0))];
            const matches = data.length >= 3 + expected.length && expected.every((b, i) => data[3 + i] === b);
            if (matches) {
                return superUtility.major;
            }
        }
        return undefined;
    }

    /**
     * Whether the boot sector is one in TRSDOS 1.3's layout (byte 0 is 0xFE) whose byte 1 names this candidate's
     * directory cylinder.
     */
    public trsdos13BootSectorNamesDir(): boolean {
        return this.getBootSectorCandidates().some(data => data[0] === 0xFE && data[1] === this.dirLumpNumber);
    }

    /**
     * The directory's lump as the boot sector gives it, or undefined if the disk has no boot track
     * or its boot sector isn't a 2.3-family one (byte 1 0xFE). Byte 2, masked with 0x7F, is how the
     * DOS finds its directory: the cylinder, or NEWDOS/80's starting lump. See "Evidence that turned
     * out to be reliable" in FLOPPY_FORMATS.md.
     */
    private getBootSectorDirLump(): number | undefined {
        const bootTrack = this.geometry.bootTrack;
        if (bootTrack === undefined) {
            return undefined;
        }
        const bootSector = this.disk.readSector(bootTrack.firstSectorPosition());
        return bootSector === undefined ? undefined : bootSectorDirLump(bootSector.data);
    }

    /**
     * Whether this 1.3 layout candidate is an empty disk whose boot sector vouches for the layout, in place of
     * Tandy's filler and the hashes: the directory has no entries in use, the GAT passes the strict check, and
     * the boot sector names this directory cylinder in its byte 1. The boot sector must be RAPIDOS_3's, whose
     * FORMAT leaves a disk like that, or TRSDOS 1.x's, if the directory still has entries of killed files. See
     * "Reading a blank RAPIDOS Model III disk" in FLOPPY_FORMATS.md.
     */
    private isEmptyTrsdos13Directory(hashHits: number, hashMisses: number, badExtentEntries: number): boolean {
        if (hashHits !== 0 || hashMisses !== 0 || badExtentEntries !== 0 || !this.gatPassesStrictCheck) {
            return false;
        }
        const bootSector = this.getBootSector();
        return bootSector !== undefined && bootSector.data[1] === this.dirLumpNumber &&
            (isRapidos3BootSectorDos(bootSector.dos) ||
                (bootSector.dos === BootSectorDos.TRSDOS_1 && this.hasKilledTrsdos13Entry()));
    }

    /**
     * Whether the directory, read in the 1.3 layout, has the entry of a killed file: its first byte is zero, but its
     * name and first extent are still there. TRSDOS 1.3's own KILL zeroes the whole entry, but SuperDOS's and patched
     * versions of 1.3 don't.
     */
    private hasKilledTrsdos13Entry(): boolean {
        for (const { dirPosition } of this.getDirSectors()) {
            const dirSector = this.disk.readSector(dirPosition);
            if (dirSector === undefined) {
                continue;
            }
            for (let i = 0; i < this.dirEntriesPerSector; i++) {
                const entry = dirSector.data.subarray(i*this.dirEntryLength, (i + 1)*this.dirEntryLength);
                const filename = decodeAscii(entry.subarray(5, 16));
                const firstExtentCylinder = entry[22];
                if (entry[0] === 0 && filename !== undefined && /^[A-Z][A-Z0-9 ]*$/.test(filename) &&
                    firstExtentCylinder < this.geometry.cylinderCount) {

                    return true;
                }
            }
        }
        return false;
    }

    /**
     * Whether this is a TRSDOS 2.3B data disk as its FORMAT leaves it, with no files or with just one:
     * 2.3B lists neither BOOT/SYS nor DIR/SYS, so there are no hashes or only one, and the boot sector
     * must vouch instead. It must be 2.3B's, name this directory cylinder in its byte 2, and the GAT must
     * pass the strict check, and no entry may be wrong. See "TRSDOS 2.3B" in FLOPPY_FORMATS.md.
     */
    private isSparseTrsdos23BDirectory(hashMisses: number, badExtentEntries: number): boolean {
        return hashMisses === 0 && badExtentEntries === 0 &&
            this.gatPassesStrictCheck && this.hasTrsdos23BBootSector() &&
            this.getBootSectorDirLump() === this.dirLumpNumber;
    }

    /**
     * Whether the extent starts past the end of its lump or of the disk, which no DOS writes.
     */
    private isBadExtent(extent: TrsdosExtent): boolean {
        return extent.granuleOffset >= this.granulesPerLump || extent.cylinderNumber >= this.lumpCount;
    }

    /**
     * Whether the boot sector is the one that NEWDOS/80 1.0's FORMAT writes (`00 FE xx 21 11 42 7E 23 CD 33 00`,
     * which prints "NO SYSTEM"), rather than version 2's. False if the disk has no boot track.
     */
    public hasNewdos80Version1BootSector(): boolean {
        const bootTrack = this.geometry.bootTrack;
        if (bootTrack === undefined) {
            return false;
        }
        const bootSector = this.disk.readSector(bootTrack.firstSectorPosition());
        if (bootSector === undefined) {
            return false;
        }
        const data = bootSector.data;
        const expected = [0x21, 0x11, 0x42, 0x7E, 0x23, 0xCD, 0x33, 0x00];
        return data[0] === 0x00 && data[1] === 0xFE && expected.every((b, i) => data[3 + i] === b);
    }

    /**
     * Whether the boot sector loads SYS0/SYS from cylinder 0 sector 5 the way only TRSDOS 2.3B's
     * does (LD D,0; LD E,5), rather than through the directory. False if the disk has no boot track.
     */
    private hasTrsdos23BBootSector(): boolean {
        const bootTrack = this.geometry.bootTrack;
        if (bootTrack === undefined) {
            return false;
        }
        const bootSector = this.disk.readSector(bootTrack.firstSectorPosition());
        if (bootSector === undefined) {
            return false;
        }
        const data = bootSector.data;
        for (let i = 0; i + 3 < data.length; i++) {
            if (data[i] === 0x16 && data[i + 1] === 0x00 && data[i + 2] === 0x1E && data[i + 3] === 0x05) {
                return true;
            }
        }
        return false;
    }

    /**
     * Generate the extents of a file, in order, given its primary directory entry. This follows the
     * chain of extended directory entries, without revisiting any (a corrupt directory can have
     * entries that point to each other).
     */
    public *getFileExtents(firstDirEntry: TrsdosDirEntry): Generator<TrsdosExtent> {
        // Corrupt directories can have entries that point to each other, so don't revisit any.
        const visitedDirEntries = new Set<TrsdosDirEntry>();
        let dirEntry: TrsdosDirEntry | undefined = firstDirEntry;
        while (dirEntry !== undefined && !visitedDirEntries.has(dirEntry)) {
            visitedDirEntries.add(dirEntry);
            yield* dirEntry.extents;

            // Follow the linked list of directory entries.
            dirEntry = dirEntry.nextDirEntry;
        }
    }

    /**
     * The number of sectors that a file's extents hold, which may be more or fewer than its size needs.
     */
    private getExtentSectorCount(firstDirEntry: TrsdosDirEntry): number {
        let sectorCount = 0;
        for (const extent of this.getFileExtents(firstDirEntry)) {
            sectorCount += extent.granuleCount * this.sectorsPerGranule;
        }
        return sectorCount;
    }

    /**
     * Get the position of all the sectors of the file.
     */
    public getFileSectorPositions(firstDirEntry: TrsdosDirEntry): SectorPosition[] {
        const sectorPositions: SectorPosition[] = [];

        // Number of sectors left to read.
        // TODO aren't sector sizes not fixed?
        const sectorsInFile = Math.ceil(firstDirEntry.getSize() / BYTES_PER_SECTOR);

        for (const extent of this.getFileExtents(firstDirEntry)) {
            const sectorCount = extent.granuleCount * this.sectorsPerGranule;
            for (let i = 0; i < sectorCount && sectorPositions.length < sectorsInFile; i++) {
                sectorPositions.push(this.logicalToPhysical(extent.cylinderNumber, extent.granuleOffset, i));
            }
        }

        // BOOT/SYS claims whole granules of the boot track, but on disks whose boot track is formatted
        // with fewer sectors than the others (single density on a double-density disk), the sectors
        // past the end of the track were never formatted. They aren't missing, they don't exist.
        // A boot track that mixes densities holds a boot sector for each ROM, and the sectors in the
        // other density belong to the other machine (on a dual-boot disk, the Model III's boot and
        // unwritten fill; see FLOPPY_FORMATS.md). The file has the boot sector and the sectors in the
        // DOS's own density, and the rest of its granules don't exist. MultiDOS calls its boot file
        // DOS/SYS and later SYSRES/SYS (on the Model I's double-density disks it claims all of cylinder 0
        // as 18 sectors), and MultiDOS II calls it Resident/sys. If the disk has no boot track at all,
        // those sectors are missing from the image, so we don't filter them.
        const filename = firstDirEntry.getFilename("/").toUpperCase();
        const bootTrack = this.geometry.bootTrack;
        if (bootTrack !== undefined && BOOT_FILENAMES.has(filename)) {
            return sectorPositions.filter(sectorPosition => {
                if (!sectorPosition.trackPosition.equals(bootTrack.trackPosition)) {
                    return true;
                }
                if (bootTrack.mixedDensity) {
                    return sectorPosition.sectorNumber === bootTrack.firstSectorNumber ||
                        bootTrack.sectorDensity(sectorPosition.sectorNumber) === this.geometry.modalDataDensity;
                }
                return sectorPosition.sectorNumber <= bootTrack.lastSectorNumber;
            });
        }

        return sectorPositions;
    }

    /**
     * The linear indexes (lump*granulesPerLump + granule) of the granules that hold a file's data, in
     * order: the granules of its extents, stopping once they cover the sectors that its size needs.
     * A file of size 0 holds none.
     */
    public getFileGranuleIndexes(firstDirEntry: TrsdosDirEntry): number[] {
        const indexes: number[] = [];
        const sectorsInFile = Math.ceil(firstDirEntry.getSize() / BYTES_PER_SECTOR);
        let coveredSectors = 0;

        for (const extent of this.getFileExtents(firstDirEntry)) {
            const start = extent.cylinderNumber*this.granulesPerLump + extent.granuleOffset;
            for (let i = 0; i < extent.granuleCount && coveredSectors < sectorsInFile; i++) {
                indexes.push(start + i);
                coveredSectors += this.sectorsPerGranule;
            }
        }

        return indexes;
    }

    /**
     * The positions of the sectors that some extents cover, in order, as the extents of a file
     * would be read. Unlike {@link getFileSectorPositions}, which stops at the file's size, this
     * lists every sector of every granule, so that a writer can find where to put a new file's data.
     * It doesn't change how files are decoded.
     *
     * @param extents the extents, in the form that {@link allocateGranules} gives.
     */
    public getExtentSectorPositions(extents: AllocatedExtent[]): SectorPosition[] {
        const sectorPositions: SectorPosition[] = [];
        for (const extent of extents) {
            const sectorCount = extent.granuleCount*this.sectorsPerGranule;
            for (let i = 0; i < sectorCount; i++) {
                sectorPositions.push(this.logicalToPhysical(extent.lump, extent.granuleOffset, i));
            }
        }
        return sectorPositions;
    }

    /**
     * Read the binary for a file on the diskette. This doesn't report damage; see readFileWithDamage().
     */
    public readFile(firstDirEntry: TrsdosDirEntry): Uint8Array {
        return this.readFileWithDamage(firstDirEntry).binary;
    }

    /**
     * Read the binary for a file on the diskette, and report what's wrong with it: sectors that
     * are missing or have CRC errors, and broken chains of directory entries.
     */
    public readFileWithDamage(firstDirEntry: TrsdosDirEntry): FloppyFileContents {
        const damage = new FileDamage();
        const binary = this.readFileData(firstDirEntry, damage);
        // A sector that the DOS leaves off the disk on purpose isn't damage. (This can't be done in
        // readFileData(), which the constructor calls before it knows the DOS.)
        const missingSectors = damage.missingSectors.filter(position => !this.isMissingOnPurpose(position));
        damage.missingSectors.splice(0, damage.missingSectors.length, ...missingSectors);
        this.checkDirectoryChain(firstDirEntry, damage);
        return {binary, damage};
    }

    /**
     * Check a file's chain of directory entries, recording problems in the damage: a link to an
     * entry that doesn't exist, or a loop. This doesn't compare the extents with the file's size,
     * because too many intact files have fewer sectors than their size says (see FLOPPY_TODO.md).
     */
    private checkDirectoryChain(firstDirEntry: TrsdosDirEntry, damage: FileDamage): void {
        const visitedDirEntries = new Set<TrsdosDirEntry>();
        let dirEntry: TrsdosDirEntry | undefined = firstDirEntry;
        while (dirEntry !== undefined) {
            if (visitedDirEntries.has(dirEntry)) {
                damage.directoryErrors.push("directory entries form a loop");
                break;
            }
            visitedDirEntries.add(dirEntry);

            if (dirEntry.nextDec !== undefined && dirEntry.nextDirEntry === undefined) {
                damage.directoryErrors.push("missing extended directory entry");
                break;
            }
            dirEntry = dirEntry.nextDirEntry;
        }
    }

    /**
     * Whether the DOS leaves this sector off the disk on purpose, so that its absence isn't damage. VTOS 3.0's
     * FORMAT and BACKUP write cylinder 0 without sector 4, whose place the mini-sectors (IDs 124-127) take, and
     * BOOT/SYS's granule still covers it. See "VTOS 3.0's mini-sectors" in FLOPPY_FORMATS.md.
     */
    private isMissingOnPurpose(sectorPosition: SectorPosition): boolean {
        const isVtos3 = this.dosName.family === DosFamily.VTOS && this.dosName.versions.length > 0 &&
            this.dosName.versions.every(version => version.major() === 3);
        return isVtos3 && sectorPosition.cylinderNumber === 0 && sectorPosition.side === 0 &&
            sectorPosition.sectorNumber === VTOS_3_MISSING_SECTOR &&
            VTOS_MINI_SECTOR_NUMBERS.some(sectorNumber =>
                this.disk.hasSectorData(SectorPosition.make(0, 0, sectorNumber)));
    }

    /**
     * Read the binary for a file on the diskette, optionally recording sectors that are
     * missing or have CRC errors.
     *
     * @param firstDirEntry the file's first directory entry.
     * @param damage where to record damage, or undefined to ignore it.
     */
    private readFileData(firstDirEntry: TrsdosDirEntry, damage: FileDamage | undefined): Uint8Array {
        const sectors: Uint8Array[] = [];
        const sectorPositions = this.getFileSectorPositions(firstDirEntry);

        for (const sectorPosition of sectorPositions) {
            const sector = this.disk.readSector(sectorPosition);
            if (sector === undefined) {
                damage?.missingSectors.push(sectorPosition);
                // Keep the rest of the file in place.
                sectors.push(new Uint8Array(this.geometry.modalDataSectorSize));
            } else {
                if (sector.crcError) {
                    damage?.crcErrorSectors.push(sectorPosition);
                }
                sectors.push(sector.data);
            }
        }

        // All sectors.
        const binary = concatByteArrays(sectors);

        // Clip to size. In principle this is cheap because it's a view.
        return binary.subarray(0, firstDirEntry.getSize());
    }
}

// The sector of cylinder 0 that VTOS 3.0 leaves unformatted, and the IDs of the mini-sectors in its place.
const VTOS_3_MISSING_SECTOR = 4;
const VTOS_MINI_SECTOR_NUMBERS = [0x7C, 0x7D, 0x7E, 0x7F];

// Sectors on a Model II double-density track under LS-DOS and DOSPLUS II.
const MODEL_II_DOUBLE_DENSITY_SECTORS_PER_TRACK = 30;
// DOSPLUS II's granules per track there, of 5 sectors each (its manual, page 104).
const DOSPLUS_II_GRANULES_PER_TRACK = 6;

/**
 * Generate the candidates for the TRSDOS 2.3 family, where a lump is a cylinder. See decodeTrsdos()
 * for hitIgnored.
 */
function generateTrsdos23Candidates(disk: DiskVolume, hitIgnored: boolean): Trsdos[] {
    const candidates: Trsdos[] = [];

    const geometry = disk.getGeometry();
    const sectorsPerTrack = geometry.modalDataSectorSpan;
    const density = geometry.modalDataDensity;

    // Most DOSes use 2 granules per track in single density and 3 in double, but DOSPLUS II
    // uses six 5-sector granules on the Model II's 30-sector tracks, so try that there too; the
    // strict GAT check tells them apart. Trying every count that divides the track would be
    // wrong: 8 granules per lump leave no unused GAT bits, so any GAT passes the check (see
    // "Granules per track without the GAT header" in FLOPPY_FORMATS.md).
    const granulesPerTrackOptions = [density === Density.SINGLE ? 2 : 3];
    if (sectorsPerTrack === MODEL_II_DOUBLE_DENSITY_SECTORS_PER_TRACK) {
        granulesPerTrackOptions.push(DOSPLUS_II_GRANULES_PER_TRACK);
    }

    for (const granulesPerTrack of granulesPerTrackOptions) {
        candidates.push(... generateTrsdos23CandidatesWithGranules(disk, granulesPerTrack, hitIgnored));
    }

    return candidates;
}

/**
 * Generate the candidates for the TRSDOS 2.3 family with a given number of granules per track.
 * See decodeTrsdos() for hitIgnored.
 */
function generateTrsdos23CandidatesWithGranules(disk: DiskVolume, granulesPerTrack: number,
                                                hitIgnored: boolean): Trsdos[] {

    const candidates: Trsdos[] = [];

    const version = TrsdosVersion.V2_3;
    const geometry = disk.getGeometry();
    const sectorsPerTrack = geometry.modalDataSectorSpan;
    const sectorsPerGranule = Math.floor(sectorsPerTrack / granulesPerTrack);

    // Allocation sides are the DOS's, not the image's: double-sided media can be used
    // single-sided, and a double-sided disk can be imaged single-sided. Try both and let
    // the evaluation decide. Don't clamp to geometry.sideCount: on a double-sided disk
    // imaged single-sided, reading one side silently pulls the wrong cylinder's data into
    // every file that continues onto side 1, where reading two honestly reports those
    // sectors as missing.
    for (const allocationSides of [1, 2]) {
        // A GAT byte, and an extent's granule field, can't address more than 8 granules.
        if (granulesPerTrack * allocationSides > 8) {
            continue;
        }
        const granulesPerLump = granulesPerTrack * allocationSides;

        // LDOS puts directory entries on both sides of the directory cylinder, DOSPLUS
        // only on side 0. If you change the sizes tried, update directorySizesTried() in
        // TrsdosWriteGate.ts.
        const granulesPerDirOptions = allocationSides === 1 ? [granulesPerLump] : [granulesPerTrack, granulesPerLump];

        for (const granulesPerDir of granulesPerDirOptions) {
            for (let dirLumpNumber = 0; dirLumpNumber < geometry.cylinderCount; dirLumpNumber++) {
                candidates.push(new Trsdos(disk, geometry, version, allocationSides, granulesPerLump, sectorsPerGranule,
                    dirLumpNumber, granulesPerDir, 0, hitIgnored));
            }
        }
    }

    return candidates;
}

// The Model III's double-density track, which is all that TRSDOS 1.3 formats: six granules of three sectors.
const TRSDOS_1_3_SECTORS_PER_TRACK = 18;

/**
 * A mostly single-density disk's geometry as the TRSDOS 1.3 layout sees it when its directory and files are on
 * the disk's double-density cylinders: 18 double-density sectors to a track.
 */
function trsdos13DoubleDensityGeometry(geometry: VolumeGeometry): VolumeGeometry {
    return {...geometry, modalDataDensity: Density.DOUBLE, modalDataSectorSpan: TRSDOS_1_3_SECTORS_PER_TRACK};
}

/**
 * The geometry that a layout was decoded with: the disk's own, except for the double-density reading of a
 * mostly single-density disk on the 1.3 layout (see generateTrsdos13Candidates()).
 */
function layoutGeometry(disk: DiskVolume, like: Trsdos): VolumeGeometry {
    const geometry = disk.getGeometry();
    return like.version === TrsdosVersion.V1_3 && geometry.modalDataDensity === Density.SINGLE &&
        like.geometry.modalDataDensity === Density.DOUBLE ? trsdos13DoubleDensityGeometry(geometry) : geometry;
}

function generateTrsdos13Candidates(disk: DiskVolume): Trsdos[] {
    const candidates: Trsdos[] = [];

    const version = TrsdosVersion.V1_3;
    const geometry = disk.getGeometry();
    const allocationSides = 1; // TRSDOS 1.3 only supported single-sided disks, so ignore geometry here.
    const density = geometry.modalDataDensity;

    // The granules as the most common track has them, and, when most tracks are single density, also as
    // TRSDOS 1.3's double-density track has them: some Model I/III disks keep the Model III's directory and
    // files on double-density cylinders among more single-density ones, so the most common track doesn't say
    // how the directory's granules are laid out. The strict GAT check and the directory tell them apart. See
    // "Mixed-density disks on the TRSDOS 1.3 layout" in FLOPPY_FORMATS.md.
    const geometries = [geometry];
    if (density === Density.SINGLE) {
        geometries.push(trsdos13DoubleDensityGeometry(geometry));
    }

    for (const candidateGeometry of geometries) {
        const sectorsPerGranule = candidateGeometry.modalDataDensity === Density.SINGLE ? 2 : 3;
        const granulesPerLump = Math.floor(candidateGeometry.modalDataSectorSpan / sectorsPerGranule) * allocationSides;
        for (let dirLumpNumber = 0; dirLumpNumber < geometry.cylinderCount; dirLumpNumber++) {
            candidates.push(new Trsdos(disk, candidateGeometry, version, allocationSides, granulesPerLump,
                sectorsPerGranule, dirLumpNumber, granulesPerLump, 0));
        }
    }

    return candidates;
}

/**
 * Generate the candidates for Tandy's Model I TRSDOS 2.7DD/2.8 layout: 1.3's geometry (sectors
 * numbered from 1, granules of 2 sectors in single density and 3 in double, one side, a lump
 * is a cylinder) with 2.3-style 32-byte entries. Every cylinder is a possible directory.
 */
function generateTrsdos27Candidates(disk: DiskVolume): Trsdos[] {
    const candidates: Trsdos[] = [];

    const version = TrsdosVersion.V2_7;
    const geometry = disk.getGeometry();
    const allocationSides = 1;
    const density = geometry.modalDataDensity;
    const sectorsPerGranule = density === Density.SINGLE ? 2 : 3;
    const granulesPerLump = Math.floor(geometry.modalDataSectorSpan / sectorsPerGranule) * allocationSides;

    for (let dirLumpNumber = 0; dirLumpNumber < geometry.cylinderCount; dirLumpNumber++) {
        candidates.push(new Trsdos(disk, geometry, version, allocationSides, granulesPerLump, sectorsPerGranule,
            dirLumpNumber, granulesPerLump, 0));
    }

    return candidates;
}

/**
 * The HIT byte where NEWDOS/80 records the number of directory sectors beyond 10.
 */
const NEWDOS80_HIT_DIR_SIZE_OFFSET = 0x1F;

/**
 * The number of sectors in a NEWDOS/80 directory, GAT and HIT included, according to its HIT. Byte 0x1F
 * holds the number of directory sectors beyond 10 (see "HIT sector" in FLOPPY_FORMATS.md), and the
 * directory must also reach every sector that the HIT lists an entry in, since some disks list
 * entries past what byte 0x1F says.
 *
 * @param hit the HIT sector's bytes.
 */
function getNewdos80DirSectorCount(hit: Uint8Array): number {
    let sectorCount = 10 + hit[NEWDOS80_HIT_DIR_SIZE_OFFSET];
    for (let hitIndex = 0; hitIndex < hit.length; hitIndex++) {
        if (hitIndex !== NEWDOS80_HIT_DIR_SIZE_OFFSET && hit[hitIndex] !== 0) {
            // The low five bits are the entry sector, counted after the GAT and HIT.
            sectorCount = Math.max(sectorCount, (hitIndex & 0x1F) + 3);
        }
    }
    return sectorCount;
}

/**
 * The size of the directory in 5-sector granules according to the candidate's HIT, if it reads as a
 * NEWDOS/80 floppy's HIT, or undefined if it doesn't. On a floppy, byte 0x1F is 0, 5, 10, 15 or 20
 * (see getNewdos80DirSectorCount()).
 */
function getNewdos80GranulesPerDir(candidate: Trsdos): number | undefined {
    const hitInfo = candidate.getHitInfo();
    if (typeof hitInfo === "string") {
        return undefined;
    }

    const hit = hitInfo.hit;
    const extraSectors = hit[NEWDOS80_HIT_DIR_SIZE_OFFSET];
    if (extraSectors % 5 !== 0 || extraSectors > 20) {
        return undefined;
    }

    // At most 6 granules (28 entry sectors).
    const granulesPerDir = Math.ceil(getNewdos80DirSectorCount(hit) / 5);
    return granulesPerDir <= 6 ? granulesPerDir : undefined;
}

/**
 * Generate the candidates for NEWDOS/80-style lumps of 5-sector granules. See decodeTrsdos()
 * for hitIgnored.
 */
function generateNewdos80Candidates(disk: DiskVolume, hitIgnored: boolean): Trsdos[] {
    const candidates: Trsdos[] = [];

    const version = TrsdosVersion.V2_3;
    const geometry = disk.getGeometry();
    const sectorsPerGranule = 5;

    // A Model I double-density disk keeps cylinder 0 in single density and counts its lumps from cylinder 1.
    // When the image has no sector of cylinder 0 on side 0 (the single-density track didn't read, which is
    // common), nothing says whether there was one, so try both. A directory lines up with only one of them, since
    // a cylinder (18 or 36 sectors) is never a whole number of 5-sector granules. See "NEWDOS/80 lumps" in
    // FLOPPY_FORMATS.md.
    const cylinder0IsLost = geometry.bootTrack === undefined && geometry.modalDataDensity === Density.DOUBLE;
    const firstDataCylinders = geometry.cylinder0Differs ? [1] : cylinder0IsLost ? [0, 1] : [0];

    // As with the 2.3 family, allocation sides are the DOS's, so try both, and don't clamp
    // to geometry.sideCount (see generateTrsdos23Candidates()).
    for (const firstDataCylinder of firstDataCylinders) {
        for (const allocationSides of [1, 2]) {
            for (let granulesPerLump = 2; granulesPerLump <= 8; granulesPerLump++) {
                const sectorsPerLump = granulesPerLump * sectorsPerGranule;
                const sectorsPerCylinder = geometry.modalDataSectorSpan*allocationSides;
                const lumpCount = computeLumpCount(geometry, firstDataCylinder, sectorsPerCylinder, sectorsPerLump);

                // The directory needn't fill its lump (with GPL=6 it can be 3 granules), and reading
                // the rest of the lump as entries hits file data and rejects the candidate.
                // NEWDOS/80 records the size in HIT byte 0x1F, but trying every size is simpler, and
                // compareTo() prefers a directory that doesn't fill its lump. If you change the sizes
                // tried, update directorySizesTried() in TrsdosWriteGate.ts.
                for (let granulesPerDir = 2; granulesPerDir <= granulesPerLump; granulesPerDir++) {
                    for (let dirLumpNumber = 0; dirLumpNumber < lumpCount; dirLumpNumber++) {
                        const candidate = new Trsdos(disk, geometry, version, allocationSides, granulesPerLump, sectorsPerGranule,
                            dirLumpNumber, granulesPerDir, firstDataCylinder, hitIgnored);
                        candidates.push(candidate);

                        // The directory can also run past its lump, since its size (DDGA, 2 to 6 granules)
                        // doesn't depend on GPL. Try that size only when the HIT asks for it, rather than
                        // every size, which would read many more sectors that aren't there.
                        if (granulesPerDir === 2 && !hitIgnored) {
                            const largerGranulesPerDir = getNewdos80GranulesPerDir(candidate);
                            if (largerGranulesPerDir !== undefined && largerGranulesPerDir > granulesPerLump) {
                                candidates.push(new Trsdos(disk, geometry, version, allocationSides, granulesPerLump,
                                    sectorsPerGranule, dirLumpNumber, largerGranulesPerDir, firstDataCylinder));
                            }
                        }
                    }
                }
            }
        }
    }

    return candidates;
}

/**
 * Decode a TRSDOS diskette, or return undefined if this does not look like such a diskette.
 *
 * If no candidate passes, try the 2.3-family layouts again ignoring the HIT. Some disks have a
 * valid directory whose HIT sector is missing or holds something else (a copy of a file sector), so
 * no hash matches. Such a reading needs DIR/SYS to name its directory lump, and a GAT that passes the
 * strict check, since entries that merely decode are weak evidence.
 *
 * If that fails too, try every layout once more accepting a GAT that can't be read, or whose disk name and date
 * are garbage, as when its sector is damaged or was written over. The HIT must then clearly vouch for the
 * directory, more so on a disk without DIR/SYS, such as every TRSDOS 1.3 disk.
 */
export function decodeTrsdos(disk: DiskVolume): Trsdos | undefined {
    // Every DOS of these families uses 256-byte sectors. Other sizes are other systems (TRSDOS-II,
    // Xenix and CP/M use 512), where a candidate can still find something that reads as a directory.
    if (disk.getGeometry().modalDataSectorSize !== BYTES_PER_SECTOR) {
        return undefined;
    }

    // The candidates read the same few sectors thousands of times, so they read through a cache.
    // The winner is made again on the disk itself, which keeps no cache that could go stale.
    const cached = new CachedDiskVolume(disk);
    const best = findBestCandidate([
        ... generateTrsdos23Candidates(cached, false),
        ... generateTrsdos13Candidates(cached),
        ... generateTrsdos27Candidates(cached),
        ... generateNewdos80Candidates(cached, false),
    ]);
    if (best !== undefined) {
        return makeCandidateWithLayout(disk, best);
    }

    const hitIgnoredCandidates = [
        ... generateTrsdos23Candidates(cached, true),
        ... generateNewdos80Candidates(cached, true),
    ].filter(candidate => candidate.gatPassesStrictCheck);
    const bestIgnoringHit = findBestCandidate(hitIgnoredCandidates);
    if (bestIgnoringHit !== undefined) {
        TRS80_BASE_LOGGER.warn(bestIgnoringHit.describeHitProblem() + ", so it was read without it");
        return makeCandidateWithLayout(disk, bestIgnoringHit);
    }

    // The GAT sector, whose end holds the disk's name and date, can be lost, damaged or written over while the HIT
    // and the directory's entries are fine.
    const gatTextIgnoredCandidates = [
        ... generateTrsdos23Candidates(cached, false),
        ... generateTrsdos13Candidates(cached),
        ... generateTrsdos27Candidates(cached),
        ... generateNewdos80Candidates(cached, false),
    ].filter(candidate => typeof candidate.getGatInfo() === "string")
        .map(like => new Trsdos(cached, like.geometry, like.version, like.allocationSides, like.granulesPerLump,
            like.sectorsPerGranule, like.dirLumpNumber, like.granulesPerDir, like.firstDataCylinder, false,
            undefined, false, true));
    const bestIgnoringGatText = findBestCandidate(gatTextIgnoredCandidates);
    if (bestIgnoringGatText !== undefined) {
        TRS80_BASE_LOGGER.warn(bestIgnoringGatText.describeGatProblem() + ", so the disk was read without it");
        return makeCandidateWithLayout(disk, bestIgnoringGatText);
    }
    return undefined;
}

/**
 * Decode a disk with the layout of an earlier decoding, rather than search for its layout as
 * {@link decodeTrsdos} does, which tries thousands of layouts. For when the caller knows the layout
 * hasn't changed, such as a disk just changed by a {@link TrsdosWriter}, whose flush searched afresh
 * and checked that it found the same layout.
 *
 * @param disk the disk, which may be the same one that "like" is on, or an overlay on it.
 * @param like the earlier decoding, whose layout is used.
 * @return the file system, or undefined if the disk doesn't decode with that layout.
 */
export function decodeTrsdosWithLayout(disk: DiskVolume, like: Trsdos): Trsdos | undefined {
    const candidate = makeCandidateWithLayout(disk, like);

    // decodeTrsdos() accepts a reading that ignores the HIT only if its GAT passes the strict check.
    if (candidate.hitIgnored && !candidate.gatPassesStrictCheck) {
        return undefined;
    }
    return findBestCandidate([candidate]);
}

/**
 * Why a disk doesn't decode with the layout of an earlier decoding, the reason that
 * {@link decodeTrsdosWithLayout} returns undefined. For error messages.
 *
 * @param disk the disk, which may be the same one that "like" is on, or an overlay on it.
 * @param like the earlier decoding, whose layout is used.
 * @return why the layout is rejected, or undefined if it isn't.
 */
export function explainTrsdosWithLayoutFailure(disk: DiskVolume, like: Trsdos): string | undefined {
    const candidate = makeCandidateWithLayout(disk, like);

    if (candidate.hitIgnored && !candidate.gatPassesStrictCheck) {
        return candidate.describeHitProblem() + ", and the GAT fails the strict check";
    }
    return candidate.evaluation.score < 0 ? candidate.evaluation.reason : undefined;
}

/**
 * The candidate that reads a disk with the layout of an earlier decoding, whether or not it passes.
 *
 * @param disk the disk, which may be the same one that "like" is on, or an overlay on it.
 * @param like the earlier decoding, whose layout is used.
 */
function makeCandidateWithLayout(disk: DiskVolume, like: Trsdos): Trsdos {
    return new Trsdos(disk, layoutGeometry(disk, like), like.version, like.allocationSides,
        like.granulesPerLump, like.sectorsPerGranule, like.dirLumpNumber, like.granulesPerDir,
        like.firstDataCylinder, like.hitIgnored, like.newdos80Partition, like.multidosPartition,
        like.gatTextIgnored);
}

/**
 * Decode the file system in a partition of a hard disk, whose directory cylinder the caller found
 * from the partition's boot sector. A partition is a disk with one side, whose tracks are as long
 * as all its heads together, so this reads it as the 2.3 family with a lump per cylinder, and the
 * granules per cylinder the partition's GAT gives. The floppy layouts (2 or 3 granules per track,
 * Tandy's older DOSes, NEWDOS/80's lumps) don't apply, so they aren't tried. See "Hard disk images"
 * in FLOPPY_FORMATS.md.
 *
 * As with a floppy, if the HIT doesn't match the directory, it tries again without the HIT.
 *
 * @param volume the partition.
 * @param dirCylinder the directory's cylinder, relative to the partition.
 * @param granulesPerCylinder the number of granules in each cylinder.
 * @param granulesPerDir the number of granules that the directory takes, from the start of its cylinder. LDOS keeps
 * the whole cylinder for it; for the DOSes that don't, see {@link compactDirGranules}.
 * @param multidosPartition whether the partition is a MultiDOS hard disk's (see {@link Trsdos.multidosPartition}).
 * @return the decoded file system, or undefined if this doesn't look like one.
 */
export function decodeTrsdosHardDiskPartition(volume: DiskVolume, dirCylinder: number,
                                              granulesPerCylinder: number,
                                              granulesPerDir = granulesPerCylinder,
                                              multidosPartition = false): Trsdos | undefined {

    const geometry = volume.getGeometry();
    const sectorsPerCylinder = geometry.modalDataSectorSpan;
    if (geometry.modalDataSectorSize !== BYTES_PER_SECTOR ||
        granulesPerCylinder < 1 || granulesPerCylinder > 8 ||
        sectorsPerCylinder % granulesPerCylinder !== 0 ||
        dirCylinder < 0 || dirCylinder >= geometry.cylinderCount) {

        return undefined;
    }

    const sectorsPerGranule = sectorsPerCylinder / granulesPerCylinder;
    const makeCandidate = (hitIgnored: boolean) => new Trsdos(volume, geometry, TrsdosVersion.V2_3, 1,
        granulesPerCylinder, sectorsPerGranule, dirCylinder, granulesPerDir, 0, hitIgnored, undefined,
        multidosPartition);

    const best = findBestCandidate([makeCandidate(false)]);
    if (best !== undefined) {
        return best;
    }

    const hitIgnoredCandidate = makeCandidate(true);
    const bestIgnoringHit = hitIgnoredCandidate.gatPassesStrictCheck ?
        findBestCandidate([hitIgnoredCandidate]) : undefined;
    if (bestIgnoringHit !== undefined) {
        TRS80_BASE_LOGGER.warn(bestIgnoringHit.describeHitProblem() + ", so it was read without it");
    }
    return bestIgnoringHit;
}

/**
 * Decode the file system in a partition of a hard disk that's been decoded before, such as after a change, with the
 * same layout (see {@link decodeTrsdosHardDiskPartition} and {@link decodeNewdos80HardDiskPartition}).
 *
 * @param volume the partition, or an overlay over it.
 * @param like the file system as it was decoded before.
 * @return the file system, or undefined if the volume doesn't decode as one.
 */
export function decodeTrsdosHardDiskPartitionLike(volume: DiskVolume, like: Trsdos): Trsdos | undefined {
    if (like.newdos80Partition !== undefined) {
        return decodeNewdos80HardDiskPartition(volume, like.newdos80Partition.slot, like.dirLumpNumber);
    }
    return decodeTrsdosHardDiskPartition(volume, like.dirLumpNumber, like.granulesPerLump, like.granulesPerDir,
        like.multidosPartition);
}

/**
 * The number of granules in the directory of a hard disk partition whose DOS gives it only what it needs: the GAT,
 * the HIT, and up to 32 entry sectors, or the whole cylinder if that's smaller. This is DIR/SYS's extent under
 * MultiDOS and DOSPLUS 3, which put files in the rest of the cylinder. See "Partitions" in FLOPPY_FORMATS.md.
 *
 * @param sectorsPerCylinder the number of sectors in each of the partition's cylinders, across all its heads.
 * @param granulesPerCylinder the number of granules in each cylinder.
 */
export function compactDirGranules(sectorsPerCylinder: number, granulesPerCylinder: number): number {
    const dirSectorCount = Math.min(MAX_DIR_SECTOR_COUNT, sectorsPerCylinder);
    return Math.ceil(dirSectorCount*granulesPerCylinder/sectorsPerCylinder);
}

/**
 * What a NEWDOS/80 hard disk partition's PDRIVE slot and HIT say about its layout, which the floppy
 * candidates can't work out: the granule size and the number of lumps come from the slot, and the
 * directory's size from the HIT. See "NEWDOS/80 on hard disks" in FLOPPY_FORMATS.md.
 */
export interface Newdos80PartitionLayout {
    /**
     * The PDRIVE slot that describes the partition.
     */
    readonly slot: PdriveHardDiskSlot;

    /**
     * The number of sectors in the directory, GAT and HIT included. It needn't be a whole number of
     * granules.
     */
    readonly dirSectorCount: number;
}

/**
 * The most sectors a 2.3-family directory can have: the GAT, the HIT, and the 32 entry sectors that
 * a HIT byte's five bits of sector can reach.
 */
const MAX_DIR_SECTOR_COUNT = 34;

/**
 * Decode the file system in one partition of a NEWDOS/80 hard disk. The sectors per granule,
 * granules per lump and number of lumps come from the partition's PDRIVE slot; the caller found the
 * directory's lump in the partition's boot sector, and the directory's size comes from its HIT. Only that
 * one layout is tried. As with a floppy, if the HIT doesn't match the directory, it tries again without
 * the HIT. See "NEWDOS/80 on hard disks" in FLOPPY_FORMATS.md.
 *
 * @param volume the partition, with tracks of 32 sectors.
 * @param slot the partition's PDRIVE slot.
 * @param dirLumpNumber the directory's lump, from the partition's boot sector.
 * @return the decoded file system, or undefined if this doesn't look like one.
 */
export function decodeNewdos80HardDiskPartition(volume: DiskVolume, slot: PdriveHardDiskSlot,
                                                dirLumpNumber: number): Trsdos | undefined {

    const geometry = volume.getGeometry();
    const sectorsPerTrack = geometry.modalDataSectorSpan;
    const sectorsPerLump = slot.sectorsPerGranule*slot.granulesPerLump;
    // The GAT records a partial last lump, with its missing granules marked in use.
    const lumpCount = Math.ceil(geometry.cylinderCount*sectorsPerTrack / sectorsPerLump);
    if (geometry.modalDataSectorSize !== BYTES_PER_SECTOR || geometry.sideCount !== 1 ||
        lumpCount !== slot.lumpCount || dirLumpNumber >= lumpCount) {

        return undefined;
    }

    // The HIT is the directory's second sector. Partition sectors are numbered from 0.
    const hitSectorIndex = dirLumpNumber*sectorsPerLump + 1;
    const hitPosition = SectorPosition.make(Math.floor(hitSectorIndex / sectorsPerTrack), 0,
        hitSectorIndex % sectorsPerTrack);
    const hitSector = volume.readSector(hitPosition);
    if (hitSector === undefined || hitSector.data.length < BYTES_PER_SECTOR) {
        return undefined;
    }
    const dirSectorCount = getNewdos80DirSectorCount(hitSector.data);
    if (dirSectorCount > MAX_DIR_SECTOR_COUNT) {
        return undefined;
    }
    const granulesPerDir = Math.ceil(dirSectorCount / slot.sectorsPerGranule);

    const layout: Newdos80PartitionLayout = {slot, dirSectorCount};
    const makeCandidate = (hitIgnored: boolean) => new Trsdos(volume, geometry, TrsdosVersion.V2_3, 1,
        slot.granulesPerLump, slot.sectorsPerGranule, dirLumpNumber, granulesPerDir, 0, hitIgnored, layout);

    const best = findBestCandidate([makeCandidate(false)]);
    if (best !== undefined) {
        return best;
    }

    const hitIgnoredCandidate = makeCandidate(true);
    const bestIgnoringHit = hitIgnoredCandidate.gatPassesStrictCheck ?
        findBestCandidate([hitIgnoredCandidate]) : undefined;
    if (bestIgnoringHit !== undefined) {
        TRS80_BASE_LOGGER.warn(bestIgnoringHit.describeHitProblem() + ", so it was read without it");
    }
    return bestIgnoringHit;
}

/**
 * The best of the candidates, or undefined if none passes.
 */
function findBestCandidate(candidates: Trsdos[]): Trsdos | undefined {
    // Best first.
    candidates.sort((a, b) => a.compareTo(b));

    if (false) {
        for (const trsdos of candidates) {
            if (trsdos.evaluation.score >= 0 || true) {
                console.log(`${trsdos.summary()} has ${evaluationToString(trsdos.evaluation)}`);
            }
        }
    }

    if (candidates.length === 0 || candidates[0].evaluation.score < 0) {
        return undefined;
    }

    // A disk in the TRSDOS 1.3 layout can hold an older copy of its directory on another cylinder, with its
    // own GAT and HIT. Killing a file leaves the copy with more hash hits than the real one. The DOS
    // finds its directory through byte 1 of the boot sector, so when that names another candidate that
    // differs from the best only in its cylinder, it's that one.
    const best = candidates[0];
    if (best.version === TrsdosVersion.V1_3 && !best.trsdos13BootSectorNamesDir()) {
        const named = candidates.find(candidate => candidate.evaluation.score >= 0 &&
            candidate.version === best.version && candidate.allocationSides === best.allocationSides &&
            candidate.granulesPerLump === best.granulesPerLump &&
            candidate.sectorsPerGranule === best.sectorsPerGranule &&
            candidate.gatPassesStrictCheck === best.gatPassesStrictCheck && candidate.trsdos13BootSectorNamesDir());
        if (named !== undefined) {
            return named;
        }
    }
    return best;
}
