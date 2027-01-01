import {assertNever} from "z80-base";
import {BasicDialect} from "./BasicDialect.js";
import {type Trsdos, TrsdosVersion} from "./Trsdos.js";
import {BootLoader, type BootLoaderName} from "./BootLoader.js";
import {DosFamily, type DosName, type DosVersion, isNewdosBeforeNewdos80, isUnknownDosName} from "./DosName.js";

/**
 * The rules of the DOS that a disk is written under. The TRSDOS 2.3 family's DOSes share a layout
 * but disagree on details that a writer must get right, such as file dates (only the LDOS line
 * has them), the flags in the first byte of a directory entry, the reserved directory slots, and
 * the protection levels. See "Which DOSes share a layout" in FLOPPY_FORMATS.md.
 *
 * This is separate from the layout ({@link Trsdos.version}), which says where things are, not how
 * they're filled in. One layout serves several rule sets.
 */
export enum TrsdosRuleSet {
    /**
     * TRSDOS 2.0 through 2.3, and the disks that say only "TRSDOS 2.x". Also Apparat's NEWDOS 2.1 and 3.0
     * and NEWDOS+ 2.1, which follow its rules.
     */
    TRSDOS_2,

    /**
     * Model III TRSDOS 1.x, on its own incompatible layout.
     */
    TRSDOS_1_3,

    /**
     * LDOS 5.x.
     */
    LDOS_5,

    /**
     * TRSDOS 6.x and LS-DOS 6.x, which are LDOS's descendants and share its rules.
     */
    TRSDOS_6,

    /**
     * DOSPLUS 3.x, the Model I and III one.
     */
    DOSPLUS,

    /**
     * Tandy's Model I TRSDOS 2.7DD, 2.7SD and 2.8, on their own layout.
     */
    TRSDOS_2_7,

    /**
     * NEWDOS/80 versions 1.0 and 2.x (Apparat), on the TRSDOS 2.3 layout with its own file flags, no file
     * dates, and a granule existence table in the GAT. The two versions differ only in byte 1 of a new
     * file's entry, which the writer takes from the disk, and version 1.0 only in one layout, which the
     * write gate checks. See "Writing NEWDOS/80" in FLOPPY_FORMATS.md.
     */
    NEWDOS_80,

    /**
     * MultiDOS 1.0 through 2.00 (V. B. Hester, Cosmopolitan Electronics), on the TRSDOS 2.3 layout with
     * cylinders or, on "P" density disks, NEWDOS/80-style lumps. See "Writing MultiDOS" in FLOPPY_FORMATS.md.
     */
    MULTIDOS,

    /**
     * DOSPLUS IV 1.0 (Micro Systems Software), the Model 4 DOSPLUS. Its directory is LDOS's, with LDOS's
     * file dates, and it keeps its AUTO command in the GAT as LDOS 5 does, but its system files are in
     * other slots (SYS0-SYS13 at DECs 0x02-0x0F, SYS14-SYS16 at 0x20-0x22), its Basic is TRSDOS 6's,
     * its KILL clears all of byte 0, and it keeps mixed-case disk names. See "Writing DOSPLUS IV" in
     * FLOPPY_FORMATS.md.
     */
    DOSPLUS_IV,

    /**
     * MultiDOS 2.10 (1987), which is MultiDOS 2.00's in everything but bytes 18 and 19 of a directory entry:
     * they hold a time stamp in LDOS 5.3's form (hour, minute, year since 1980) where the access password was.
     * See "Writing MultiDOS 2.10 and later" in FLOPPY_FORMATS.md.
     */
    MULTIDOS_2_10,

    /**
     * MultiDOS 4.01 (2005) and later, and V. B. Hester's Esoteric for the Model 4, whose FORMAT writes the same
     * disk. Their entries keep the (one) password hash in bytes 1 and 2 and the date and time in bytes 16 to 19,
     * in MS-DOS's form; otherwise they're MultiDOS 2.00's. See "Writing MultiDOS 2.10 and later" in
     * FLOPPY_FORMATS.md.
     */
    MULTIDOS_4,

    /**
     * TRSDOS 2.3B, which follows 2.3's rules except that its sector count leaves out a partial last
     * sector and its FORMAT pads the AUTO field with spaces. See "TRSDOS 2.3B" in FLOPPY_FORMATS.md.
     */
    TRSDOS_2_3B,
}

/**
 * How much of a killed file's directory entry a DOS's KILL clears, besides its HIT byte.
 */
export enum TrsdosKillClearing {
    /** Only the in-use bit of byte 0, leaving the name and extents for an undelete. */
    IN_USE_BIT,
    /** All of byte 0, leaving the rest of the entry. */
    BYTE_0,
    /** The whole entry. */
    WHOLE_ENTRY,
}

/**
 * How much of a killed file's directory entry the DOS's KILL clears. TRSDOS 2.2, 2.3 and 1.3 zero the whole
 * entry, DOSPLUS IV zeroes byte 0, and the others clear only the in-use bit. See "Deleting a file" and
 * "Writing DOSPLUS IV" in FLOPPY_FORMATS.md.
 */
export function trsdosKillClearing(ruleSet: TrsdosRuleSet): TrsdosKillClearing {
    switch (ruleSet) {
        case TrsdosRuleSet.TRSDOS_2:
        case TrsdosRuleSet.TRSDOS_2_3B:
        case TrsdosRuleSet.TRSDOS_1_3:
            return TrsdosKillClearing.WHOLE_ENTRY;

        case TrsdosRuleSet.DOSPLUS_IV:
            return TrsdosKillClearing.BYTE_0;

        case TrsdosRuleSet.LDOS_5:
        case TrsdosRuleSet.TRSDOS_6:
        case TrsdosRuleSet.DOSPLUS:
        case TrsdosRuleSet.TRSDOS_2_7:
        case TrsdosRuleSet.NEWDOS_80:
        case TrsdosRuleSet.MULTIDOS:
        case TrsdosRuleSet.MULTIDOS_2_10:
        case TrsdosRuleSet.MULTIDOS_4:
            // NEWDOS/80's KILL clears only the in-use bit and the HIT byte (NEWDOS/80 Version 2.0 manual,
            // PDF page 98), and so does MultiDOS's, whose RESTOR sets the bit again (see "Writing MultiDOS"
            // in FLOPPY_FORMATS.md). MultiDOS 2.10 and 4.01 were seen doing it in the emulator (0x18 -> 0x08).
            return TrsdosKillClearing.IN_USE_BIT;

        default:
            assertNever(ruleSet);
    }
}

/**
 * How much of a killed file's directory entry the KILL of the disk's own DOS clears. This is the rule set's
 * ({@link trsdosKillClearing}) except where a DOS written under another's rules has its own KILL, which zeroes only
 * byte 0 and keeps the name and extents for an undelete: SuperDOS 1.3, written under TRSDOS 1.3's rules (the zap to
 * 1.3's KILL; measured under SuperDOS, see "Writing SuperDOS 1.3" in FLOPPY_FORMATS.md), and NEWDOS 2.1 through 3.0,
 * written under TRSDOS 2.x's (see "Writing NEWDOS 2.1 and 3.0" in FLOPPY_FORMATS.md). Their data disks name no DOS,
 * so they get the rule set's.
 *
 * @param ruleSet the rules the disk is written under.
 * @param dosName the DOS the disk names, if known.
 */
export function trsdosKillClearingForDisk(ruleSet: TrsdosRuleSet, dosName: DosName | undefined): TrsdosKillClearing {
    const superdos = ruleSet === TrsdosRuleSet.TRSDOS_1_3 && dosName !== undefined && isSuperdos13(dosName);
    const newdos = ruleSet === TrsdosRuleSet.TRSDOS_2 && dosName !== undefined && isNewdosBeforeNewdos80(dosName);
    return superdos || newdos ? TrsdosKillClearing.BYTE_0 : trsdosKillClearing(ruleSet);
}

/**
 * Whether a name is SuperDOS 1.3, alone or as every candidate.
 */
function isSuperdos13(name: DosName): boolean {
    const here = name.family === DosFamily.SUPERDOS && name.versions.length > 0 &&
        name.versions.every(version => version.is("1.3"));
    return here && (name.or === undefined || isSuperdos13(name.or));
}

/**
 * Whether the DOS's KILL zeroes the whole directory entry, leaving nothing for an undelete to find.
 *
 * @param ruleSet the rules the disk is written under.
 * @param dosName the DOS the disk names, if known, whose own KILL may differ from the rule set's.
 */
export function trsdosKillZeroesEntry(ruleSet: TrsdosRuleSet, dosName?: DosName): boolean {
    const clearing = trsdosKillClearingForDisk(ruleSet, dosName);
    switch (clearing) {
        case TrsdosKillClearing.WHOLE_ENTRY:
            return true;
        case TrsdosKillClearing.IN_USE_BIT:
        case TrsdosKillClearing.BYTE_0:
            return false;
        default:
            assertNever(clearing);
    }
}

/**
 * Why we don't write, rename, or restore files with extended directory entries (FXDEs) under a DOS's rules, as the
 * end of a sentence, or undefined if we do.
 *
 * - TRSDOS 2.x and 2.3B: written. A real TRSDOS 2.3 writes them in LDOS's form, with the primary's hash in each
 *   one's HIT byte, and the disks whose FXDEs hold another byte hold one that a RENAME left, since RENAME rewrites
 *   only the primary's (see "An FXDE" and "The HIT" in FLOPPY_FORMATS.md).
 * - TRSDOS 2.7 and 2.8: their entries have the 2.3 family's link to a next entry, but no disk we've seen has
 *   an extended entry, so we don't know what the DOS writes in one.
 * - NEWDOS/80: written, because 24 of the 25 extended entries on the NEWDOS/80 version 2 disks that we
 *   measured are in the form that we write for LDOS ("Writing NEWDOS/80" in FLOPPY_FORMATS.md).
 * - MultiDOS: not written, since only one of the MultiDOS 1.x and 2.00 disks we measured has an extended
 *   entry, which isn't enough to say what the DOS writes in one. The later releases' rule sets follow it.
 * - TRSDOS 1.3 has no extended entries, so the question doesn't arise.
 *
 * @param ruleSet the rules the disk is written under.
 */
export function trsdosExtendedEntriesUnsupported(ruleSet: TrsdosRuleSet): string | undefined {
    switch (ruleSet) {
        case TrsdosRuleSet.TRSDOS_2_7:
            return "writing TRSDOS 2.7's extended directory entries isn't supported, since no disk we've seen " +
                "has one";

        case TrsdosRuleSet.MULTIDOS:
        case TrsdosRuleSet.MULTIDOS_2_10:
        case TrsdosRuleSet.MULTIDOS_4:
            return "writing MultiDOS's extended directory entries isn't supported, since too few disks we've " +
                "seen have one";

        case TrsdosRuleSet.TRSDOS_2:
        case TrsdosRuleSet.TRSDOS_2_3B:
        case TrsdosRuleSet.TRSDOS_1_3:
        case TrsdosRuleSet.LDOS_5:
        case TrsdosRuleSet.DOSPLUS_IV:
        case TrsdosRuleSet.TRSDOS_6:
        case TrsdosRuleSet.DOSPLUS:
        case TrsdosRuleSet.NEWDOS_80:
            return undefined;

        default:
            assertNever(ruleSet);
    }
}

/**
 * Convert the enum to a string for the user, such as "LDOS 5".
 */
export function trsdosRuleSetToString(ruleSet: TrsdosRuleSet): string {
    switch (ruleSet) {
        case TrsdosRuleSet.TRSDOS_2:
            return "TRSDOS 2.x";
        case TrsdosRuleSet.TRSDOS_1_3:
            return "TRSDOS 1.3";
        case TrsdosRuleSet.LDOS_5:
            return "LDOS 5";
        case TrsdosRuleSet.TRSDOS_6:
            return "TRSDOS 6 and LS-DOS 6";
        case TrsdosRuleSet.DOSPLUS:
            return "DOSPLUS 3";
        case TrsdosRuleSet.TRSDOS_2_7:
            return "TRSDOS 2.7 and 2.8";
        case TrsdosRuleSet.NEWDOS_80:
            return "NEWDOS/80";
        case TrsdosRuleSet.MULTIDOS:
            return "MultiDOS 1.x and 2.00";
        case TrsdosRuleSet.DOSPLUS_IV:
            return "DOSPLUS IV";
        case TrsdosRuleSet.MULTIDOS_2_10:
            return "MultiDOS 2.10";
        case TrsdosRuleSet.MULTIDOS_4:
            return "MultiDOS 4.01 and later";
        case TrsdosRuleSet.TRSDOS_2_3B:
            return "TRSDOS 2.3B";
        default:
            assertNever(ruleSet);
    }
}

/**
 * The name that the user types for a rule set (as the value of --dos), such as "ldos-5".
 * {@link parseTrsdosRuleSet} accepts it back.
 */
export function trsdosRuleSetCliName(ruleSet: TrsdosRuleSet): string {
    switch (ruleSet) {
        case TrsdosRuleSet.TRSDOS_2:
            return "trsdos-2";
        case TrsdosRuleSet.TRSDOS_1_3:
            return "trsdos-1.3";
        case TrsdosRuleSet.LDOS_5:
            return "ldos-5";
        case TrsdosRuleSet.TRSDOS_6:
            return "trsdos-6";
        case TrsdosRuleSet.DOSPLUS:
            return "dosplus";
        case TrsdosRuleSet.TRSDOS_2_7:
            return "trsdos-2.7";
        case TrsdosRuleSet.NEWDOS_80:
            return "newdos-80";
        case TrsdosRuleSet.MULTIDOS:
            return "multidos";
        case TrsdosRuleSet.DOSPLUS_IV:
            return "dosplus-iv";
        case TrsdosRuleSet.MULTIDOS_2_10:
            return "multidos-2.10";
        case TrsdosRuleSet.MULTIDOS_4:
            return "multidos-4";
        case TrsdosRuleSet.TRSDOS_2_3B:
            return "trsdos-2.3b";
        default:
            assertNever(ruleSet);
    }
}

/**
 * Every rule set, in the order of the enum, for listing the choices.
 */
export const TRSDOS_RULE_SETS: readonly TrsdosRuleSet[] = [
    TrsdosRuleSet.TRSDOS_2,
    TrsdosRuleSet.TRSDOS_1_3,
    TrsdosRuleSet.LDOS_5,
    TrsdosRuleSet.TRSDOS_6,
    TrsdosRuleSet.DOSPLUS,
    TrsdosRuleSet.TRSDOS_2_7,
    TrsdosRuleSet.NEWDOS_80,
    TrsdosRuleSet.MULTIDOS,
    TrsdosRuleSet.DOSPLUS_IV,
    TrsdosRuleSet.MULTIDOS_2_10,
    TrsdosRuleSet.MULTIDOS_4,
    TrsdosRuleSet.TRSDOS_2_3B,
];

/**
 * Other names that parseTrsdosRuleSet() accepts for a rule set, besides its CLI name. LDOS 6 and
 * LS-DOS 6 are what some people call TRSDOS 6, and TRSDOS 2.8 follows 2.7's rules.
 */
export function trsdosRuleSetAliases(ruleSet: TrsdosRuleSet): string[] {
    switch (ruleSet) {
        case TrsdosRuleSet.TRSDOS_2:
        case TrsdosRuleSet.TRSDOS_2_3B:
        case TrsdosRuleSet.TRSDOS_1_3:
        case TrsdosRuleSet.LDOS_5:
        case TrsdosRuleSet.DOSPLUS:
            return [];
        case TrsdosRuleSet.TRSDOS_6:
            return ["ldos-6", "ls-dos-6"];
        case TrsdosRuleSet.TRSDOS_2_7:
            return ["trsdos-2.8"];
        case TrsdosRuleSet.NEWDOS_80:
            return ["newdos80", "newdos/80"];
        case TrsdosRuleSet.MULTIDOS:
            return [];
        case TrsdosRuleSet.DOSPLUS_IV:
            return ["dosplus-4", "dosplus4", "dosplusiv"];
        case TrsdosRuleSet.MULTIDOS_2_10:
            return ["multidos-2.1"];
        case TrsdosRuleSet.MULTIDOS_4:
            return ["esoteric"];
        default:
            assertNever(ruleSet);
    }
}

/**
 * Find the rule set that the user named, ignoring case. This accepts the names from
 * {@link trsdosRuleSetCliName} and those from {@link trsdosRuleSetAliases}.
 *
 * @param name what the user typed, such as the value of --dos.
 * @returns the rule set, or undefined if the name isn't one.
 */
export function parseTrsdosRuleSet(name: string): TrsdosRuleSet | undefined {
    const lowerName = name.trim().toLowerCase();
    for (const ruleSet of TRSDOS_RULE_SETS) {
        if (trsdosRuleSetCliName(ruleSet) === lowerName) {
            return ruleSet;
        }
    }
    return TRSDOS_RULE_SETS.find(ruleSet => trsdosRuleSetAliases(ruleSet).includes(lowerName));
}

/**
 * The layout that a rule set's DOS uses for its disks.
 */
export function trsdosRuleSetLayout(ruleSet: TrsdosRuleSet): TrsdosVersion {
    switch (ruleSet) {
        case TrsdosRuleSet.TRSDOS_1_3:
            return TrsdosVersion.V1_3;
        case TrsdosRuleSet.TRSDOS_2:
        case TrsdosRuleSet.TRSDOS_2_3B:
        case TrsdosRuleSet.LDOS_5:
        case TrsdosRuleSet.TRSDOS_6:
        case TrsdosRuleSet.DOSPLUS:
        case TrsdosRuleSet.NEWDOS_80:
        case TrsdosRuleSet.MULTIDOS:
        case TrsdosRuleSet.DOSPLUS_IV:
        case TrsdosRuleSet.MULTIDOS_2_10:
        case TrsdosRuleSet.MULTIDOS_4:
            return TrsdosVersion.V2_3;
        case TrsdosRuleSet.TRSDOS_2_7:
            return TrsdosVersion.V2_7;
        default:
            assertNever(ruleSet);
    }
}

// The TRSDOS 2.x releases that follow TRSDOS 2.3's rules (2.1C is a variant of 2.1, 2.3A a revision of 2.3
// whose directory, FORMAT and COPY are 2.3's), including the data disks that only know their GAT says 0x21.
// Not 2.3B, which differs from 2.3 and has a rule set of its own (see "TRSDOS 2.3B" and "Writing TRSDOS
// 2.3A" in FLOPPY_FORMATS.md).
const TRSDOS_2_VERSIONS = ["2.0", "2.1", "2.2", "2.3", "2.3A", "2.0C", "2.1C", "2.2C", "2.3C", "2.x"];

// TRSDOS 2.3B, as its banner and data disks name it.
const TRSDOS_2_3B_VERSIONS = ["2.3B"];

// Tandy's 2.7DD, 2.7SD and 2.8.0 as their banners name them, and the data disks that only know
// their layout.
const TRSDOS_2_7_VERSIONS = ["2.7", "2.7DD", "2.7SD", "2.8", "2.8.0"];

// MultiDOS 2.00 as its banner and Ira's table of FORMAT's GAT bytes name it.
const MULTIDOS_2_00_VERSIONS = ["2.00", "2.0.0", "2.0"];

// MultiDOS 2.10 as its banners name it: "Version 2.10" on the Model I and III, "2.1.0" in the Model 4 disks'
// names. Its FORMAT's data disks are "MultiDOS 2.10" too (the 1.7 stub with 0xFF at GAT 0xCB).
const MULTIDOS_2_10_VERSIONS = ["2.10", "2.1.0", "2.1"];

// Apparat's NEWDOS 2.1 and 3.0, built on TRSDOS 2.1, fill in their directories as TRSDOS 2.x does: no
// file dates, blank password hashes, and system files only in TRSDOS 2.x's reserved slots. NEWDOS+ 3.0
// and NEWDOS+++ have the same banners, so they're included, and so is NEWDOS+ 2.2 ("NEWDOS - VERSION
// 2.2", Breeze Computing's changes to Apparat's NEWDOS+), whose disks are in the same form. See
// "Writing NEWDOS 2.1 and 3.0" in FLOPPY_FORMATS.md.
const NEWDOS_VERSIONS = ["2.1", "2.2", "3.0"];

// NEWDOS+ 2.1, as its banner names it ("VER 2.1+").
const NEWDOS_PLUS_VERSIONS = ["2.1"];

// RAPIDOS's releases: 1.3 for the Model III and the Model 4, 1.5 and 2.0 for the Model 4. See "Writing RAPIDOS" in
// FLOPPY_FORMATS.md.
const RAPIDOS_VERSIONS = ["1.3", "1.5", "2.0"];

// UltraDOS's releases (Level IV Products, 1980-81; 4.2 by Vernon Hester): TRSDOS 2.x's directory, entries and
// reserved slots. See "Writing UltraDOS" in FLOPPY_FORMATS.md.
const ULTRADOS_VERSIONS = ["4.1", "4.2"];

/**
 * The rule set that one release of a family follows, or undefined if we have none. Among the
 * releases that have none on purpose:
 *
 * - DOSPLUS with no version, which is 4.0 or 3.4a. (DOSPLUS 4.0 itself, the Model I and III hard disk
 *   release, follows DOSPLUS 3's rules; DOSPLUS IV, the Model 4 DOSPLUS, is a family of its own.)
 *
 * @param family the DOS's family.
 * @param version one of its releases.
 */
function ruleSetForVersion(family: DosFamily, version: DosVersion): TrsdosRuleSet | undefined {
    const isOneOf = (texts: readonly string[]) => texts.some(text => version.is(text));
    switch (family) {
        case DosFamily.TRSDOS:
            switch (version.major()) {
                case 1:
                    // Every 1.x, including the data disks that only know they're "TRSDOS 1.x".
                    return TrsdosRuleSet.TRSDOS_1_3;
                case 2:
                    return isOneOf(TRSDOS_2_VERSIONS) ? TrsdosRuleSet.TRSDOS_2 :
                        isOneOf(TRSDOS_2_3B_VERSIONS) ? TrsdosRuleSet.TRSDOS_2_3B :
                        isOneOf(TRSDOS_2_7_VERSIONS) ? TrsdosRuleSet.TRSDOS_2_7 : undefined;
                case 3:
                    // Tandy's Model I TRSDOS 3.0 (1981) keeps TRSDOS 2.3's directory, entries and reserved slots
                    // (see "Writing TRSDOS 3.0" in FLOPPY_FORMATS.md).
                    return version.is("3.0") ? TrsdosRuleSet.TRSDOS_2 : undefined;
                case 6:
                    return TrsdosRuleSet.TRSDOS_6;
                default:
                    return undefined;
            }

        case DosFamily.LDOS:
            return version.major() === 5 ? TrsdosRuleSet.LDOS_5 : undefined;

        case DosFamily.LS_DOS:
            // TRSDOS 6 under another name.
            return version.major() === 6 ? TrsdosRuleSet.TRSDOS_6 : undefined;

        case DosFamily.DOSPLUS:
            // 3.x, and 4.0, the hard disk release for the Model I and III, whose floppies are in 3.x's form.
            return version.major() === 3 || version.major() === 4 ? TrsdosRuleSet.DOSPLUS : undefined;

        case DosFamily.NEWDOS_80:
            // Version 2, 3.0 (whose directory entries are version 2's; see "Writing NEWDOS/80 3.0"
            // in FLOPPY_FORMATS.md), and 1.0 (there was no 1.1), whose disks the write gate allows in one layout
            // only (see newdos80LayoutProblem()).
            return version.major() === 2 || version.is("3.0") || version.is("1.0") ?
                TrsdosRuleSet.NEWDOS_80 : undefined;

        case DosFamily.MULTIDOS:
            // Every 1.x and 2.00, whose directory entries have the date in bytes 1 and 2 and the password
            // hashes in bytes 16 to 19. In 2.10 bytes 18 and 19 hold a time stamp instead of the access
            // password, and from 4.01 (there was no 3.x) bytes 1 and 2 hold the password and bytes 16 to 19
            // the date and time. See "Writing MultiDOS" and "Writing MultiDOS 2.10 and later" in
            // FLOPPY_FORMATS.md.
            if (version.major() === 1 || isOneOf(MULTIDOS_2_00_VERSIONS)) {
                return TrsdosRuleSet.MULTIDOS;
            }
            if (isOneOf(MULTIDOS_2_10_VERSIONS)) {
                return TrsdosRuleSet.MULTIDOS_2_10;
            }
            return (version.major() ?? 0) >= 4 ? TrsdosRuleSet.MULTIDOS_4 : undefined;

        case DosFamily.Z_DOS:
            // Cosmopolitan's Z'DOS 1.00, 1.00D and 1.00S (1982) are MultiDOS 1.x under another name: the same resident,
            // FORMAT, directory and entries (dates in bytes 1 and 2), and system files in the same slots. See "Writing
            // Z'DOS" in FLOPPY_FORMATS.md.
            return version.major() === 1 ? TrsdosRuleSet.MULTIDOS : undefined;

        case DosFamily.ESOTERIC:
            // Hester's Model 4 DOS after MultiDOS 4.01, whose FORMAT writes the same disk as MultiDOS 4.01's
            // and later ones, and whose entries are in the same form in every release (see "Writing MultiDOS
            // 2.10 and later" in FLOPPY_FORMATS.md).
            return TrsdosRuleSet.MULTIDOS_4;

        case DosFamily.NEWDOS:
            return isOneOf(NEWDOS_VERSIONS) ? TrsdosRuleSet.TRSDOS_2 : undefined;

        case DosFamily.NEWDOS_PLUS:
            return isOneOf(NEWDOS_PLUS_VERSIONS) ? TrsdosRuleSet.TRSDOS_2 : undefined;

        case DosFamily.RAPIDOS:
            // The Model 4's releases write TRSDOS 6's GAT and keep no system files in the directory but BOOT/SYS and
            // DIR/SYS. The Model III's 1.3, on the TRSDOS 1.3 layout, is handled in ruleSetForFirstCandidate().
            return isOneOf(RAPIDOS_VERSIONS) ? TrsdosRuleSet.TRSDOS_6 : undefined;

        case DosFamily.DOSPLUS_IV:
            // Only 1.0 was released (1.00 in its banner; the releases of 1983-85 differ only in their
            // programs). A disk that names no version is handled in ruleSetWithoutVersion().
            return version.major() === 1 ? TrsdosRuleSet.DOSPLUS_IV : undefined;

        case DosFamily.DOUBLEDOS:
            // Percom's DoubleDOS 4.20 to 4.24: TRSDOS 2.x's directory on 10-sector lumps counted from cylinder 1.
            return TrsdosRuleSet.TRSDOS_2;

        case DosFamily.ULTRADOS:
            // UltraDOS 4.1 and 4.2 keep TRSDOS 2.x's entries (bytes 1 and 2 zero, no dates) and its system
            // file slots, entries 0 and 1 of the first eight directory sectors (see "Writing UltraDOS" in
            // FLOPPY_FORMATS.md).
            return isOneOf(ULTRADOS_VERSIONS) ? TrsdosRuleSet.TRSDOS_2 : undefined;

        case DosFamily.VTOS:
            // VTOS 3.0, 3.0.0, and 3.0.1 write their entries as TRSDOS 2.x does (no dates, bytes 1 and 2 zero; see
            // "Writing VTOS 3.0" in FLOPPY_FORMATS.md). VTOS 4.0, 4.0.1, and 4.0.2, LDOS 5's predecessor, keep LDOS
            // 5's directory.
            return version.major() === 3 ? TrsdosRuleSet.TRSDOS_2 :
                version.major() === 4 ? TrsdosRuleSet.LDOS_5 : undefined;

        case DosFamily.SUPERDOS:
            // Sandy Bair's SuperDOS 1.3 is Model III TRSDOS 1.3 with its system files in Tandy's slots (the HIT's table
            // at 0xE0 is Tandy's), and its COPY writes 1.3's directory entries byte for byte. Its KILL carries the
            // well-known zap that leaves the entry for an undelete; see trsdosKillClearingForDisk() and "Writing
            // SuperDOS 1.3" in FLOPPY_FORMATS.md.
            return version.is("1.3") ? TrsdosRuleSet.TRSDOS_1_3 : undefined;

        case DosFamily.DOS500:
            // Prologica's DOS500 1.3 for the Brazilian CP-500 is Model III TRSDOS 1.3 translated: its SYS2 (open and
            // create, which builds new entries) and SYS3 (close and KILL) are Tandy's byte for byte but for the
            // copyright in the sectors' unused bytes and SYS2's cylinder limit (80, where 1.3 has 40), its entries
            // are 1.3's (blank passwords EF 5C), and its system files are in Tandy's slots. See "Writing DOS500 1.3"
            // in FLOPPY_FORMATS.md.
            return version.is("1.3") ? TrsdosRuleSet.TRSDOS_1_3 : undefined;

        case DosFamily.UNKNOWN:
        case DosFamily.DOSPLUS_II:
        case DosFamily.NEWDOS_86:
        case DosFamily.NEWDOS_90:
        case DosFamily.G_DOS:
        case DosFamily.H_DOS:
        case DosFamily.MULTIDOS_II:
        case DosFamily.LAZYDOS:
        case DosFamily.XDOS:
        case DosFamily.SUPER_UTILITY_PLUS:
            // DOSPLUS II is another machine's; MultiDOS II is Cosmopolitan's other DOS, not
            // a MultiDOS release; the rest we haven't written rules for. The ones that give no
            // version of their own are handled in ruleSetWithoutVersion().
            return undefined;

        default:
            assertNever(family);
    }
}

/**
 * The rule set of a name's first candidate when it gives no version, or undefined if the DOS's releases don't all
 * have the same one, or we have none.
 */
function ruleSetWithoutVersion(name: DosName): TrsdosRuleSet | undefined {
    switch (name.family) {
        case DosFamily.DOSPLUS_IV:
            // It had one release, 1.0. A disk that its FORMAT made carries no banner, only DOSPLUS's empty boot
            // sector and BOOT/SYS's DD 23 password on a GAT of 0x60 (see Trsdos.dosName).
            return TrsdosRuleSet.DOSPLUS_IV;

        case DosFamily.ESOTERIC:
            return TrsdosRuleSet.MULTIDOS_4;

        case DosFamily.MULTIDOS:
            // MultiDOS 4.01 and later, and Esoteric, format the same data disk, with nothing that names the release
            // (Trsdos.decodeMultiDosVersion() names it "MultiDOS or Esoteric"), and all of them follow one rule set.
            // A MultiDOS with no version and no Esoteric beside it could be any release, so it isn't written.
            return name.or?.family === DosFamily.ESOTERIC ? TrsdosRuleSet.MULTIDOS_4 : undefined;

        case DosFamily.NEWDOS_86:
        case DosFamily.NEWDOS_90:
            // NEWDOS/80 version 2 with more system files. Their banners give no version of their own. Their disks
            // are in NEWDOS/80 version 2's form (see "Writing NEWDOS/80" in FLOPPY_FORMATS.md), and the write gate
            // checks the layout as it does for NEWDOS/80.
            return TrsdosRuleSet.NEWDOS_80;

        case DosFamily.MULTIDOS_II:
            // MultiDOS II (Cosmopolitan Electronics, 1983) has no releases to tell apart, and its entries are in
            // MultiDOS 1.x's form: the date in bytes 1 and 2, password hashes in bytes 16 to 19, and system files
            // only in TRSDOS 2.x's reserved slots (see "Writing MultiDOS II" in FLOPPY_FORMATS.md).
            return TrsdosRuleSet.MULTIDOS;

        case DosFamily.LAZYDOS:
            // MultiDOS 1.6 with commands removed. Nothing on its disks gives a release. See "LazyDos" in
            // FLOPPY_FORMATS.md.
            return TrsdosRuleSet.MULTIDOS;

        case DosFamily.XDOS:
            // It writes files with TRSDOS 1.3's own code: its SYS3 (close and KILL) is Tandy's byte for byte, and so
            // is its SYS2 (open and create) but for unused bytes. Nothing on its disks gives a release. See "The
            // TRSDOS 1.3 layout's DOSes" in FLOPPY_FORMATS.md.
            return TrsdosRuleSet.TRSDOS_1_3;

        case DosFamily.UNKNOWN:
        case DosFamily.TRSDOS:
        case DosFamily.LDOS:
        case DosFamily.LS_DOS:
        case DosFamily.VTOS:
        case DosFamily.DOSPLUS:
        case DosFamily.DOSPLUS_II:
        case DosFamily.NEWDOS:
        case DosFamily.NEWDOS_PLUS:
        case DosFamily.NEWDOS_80:
        case DosFamily.G_DOS:
        case DosFamily.H_DOS:
        case DosFamily.DOUBLEDOS:
        case DosFamily.Z_DOS:
        case DosFamily.ULTRADOS:
        case DosFamily.RAPIDOS:
        case DosFamily.SUPERDOS:
        case DosFamily.DOS500:
        case DosFamily.SUPER_UTILITY_PLUS:
            return undefined;

        default:
            assertNever(name.family);
    }
}

/**
 * The rule set of a name's first candidate (ignoring {@link DosName.or}), or undefined if we have
 * none, or its releases don't all have the same one, or it doesn't fit the layout.
 */
function ruleSetForFirstCandidate(name: DosName, layout: TrsdosVersion): TrsdosRuleSet | undefined {
    // DOSPLUS's passwords on a GAT that another DOS wrote don't make the disk DOSPLUS's to write.
    if (name.fromPasswordsOnly === true) {
        return undefined;
    }
    if (name.versions.length === 0) {
        const ruleSet = ruleSetWithoutVersion(name);
        return ruleSet !== undefined && trsdosRuleSetLayout(ruleSet) === layout ? ruleSet : undefined;
    }
    // RAPIDOS 1.3 came for both the Model III, on TRSDOS 1.3's layout and following its rules, and the Model 4, so
    // the version doesn't say which rules a disk follows; the layout does.
    if (name.family === DosFamily.RAPIDOS && layout === TrsdosVersion.V1_3) {
        return name.versions.every(version => version.is("1.3")) ? TrsdosRuleSet.TRSDOS_1_3 : undefined;
    }

    const ruleSets = name.versions.map(version => ruleSetForVersion(name.family, version));
    const ruleSet = ruleSets[0];
    if (ruleSet === undefined || ruleSets.some(other => other !== ruleSet) ||
        trsdosRuleSetLayout(ruleSet) !== layout) {

        return undefined;
    }
    return ruleSet;
}

/**
 * The rule set for a DOS, as {@link Trsdos.dosName} gives it, on a layout. This is the only place
 * that maps a DOS to its rules. (Exported for tests.)
 *
 * @param name the DOS, such as LDOS 5.1.4.
 * @param layout the layout the disk was decoded with.
 * @returns the rule set, or undefined if we have none for that DOS, or its rule set doesn't fit the
 * layout (an "LDOS" on the 1.3 layout is not one we know), or the name has candidates
 * ({@link DosName.or}) that don't all have the same one.
 */
export function ruleSetForDosName(name: DosName, layout: TrsdosVersion): TrsdosRuleSet | undefined {
    const ruleSet = ruleSetForFirstCandidate(name, layout);
    if (name.or === undefined) {
        return ruleSet;
    }
    return ruleSetForDosName(name.or, layout) === ruleSet ? ruleSet : undefined;
}

/**
 * What a boot loader says about a disk's rules. Rules it gives apply only when the disk's DOS is unknown, since a
 * recognized DOS decides its own, but a refusal applies whatever the DOS (see {@link loaderThatDecidesRules}). See
 * "Boot loaders" in FLOPPY_FORMATS.md.
 *
 * @param loader the loader the disk boots.
 * @returns the rule set that the loader's disks follow; "refuse" if the loader's disks can't be written
 * at all, even under a DOS that the user names; or undefined if the loader has no opinion (the
 * unknown DOS decides, so the user can name it with --dos).
 */
export function bootLoaderRuleSet(loader: BootLoader): TrsdosRuleSet | "refuse" | undefined {
    switch (loader) {
        case BootLoader.BFLOADER:
            // A game loader with no DOS to follow, whose layout we don't write.
            return "refuse";
        case BootLoader.FREHD:
            // FreHD's boot floppy is any DOS's disk, with the loader on its boot sector.
            return undefined;
        case BootLoader.SUPERMOVE:
        case BootLoader.KIM_WATT_FILE_TRANSFER:
        case BootLoader.ZIPCOPY:
            // The transfer disks have LDOS 5's directory, which the DOSes that read them with COPY expect.
            return TrsdosRuleSet.LDOS_5;
        case BootLoader.KIM_WATT_BOOT:
            // The same boot sector is on Make-80 and on game disks, so it doesn't say whose rules apply.
            return undefined;
        default:
            assertNever(loader);
    }
}

/**
 * The loader that decides a disk's rules instead of its DOS, or undefined if the DOS decides. A loader
 * with no opinion ({@link bootLoaderRuleSet} gives undefined) never decides. One that gives rules decides
 * only when the disk's DOS is unknown; a recognized DOS decides its own rules. One that refuses
 * decides whatever the DOS says, because the disk isn't that DOS's to write: the DOS name only comes from
 * the layout the disk happens to fit.
 */
export function loaderThatDecidesRules(dosName: DosName,
                                       bootLoader: BootLoaderName | undefined): BootLoader | undefined {

    if (bootLoader === undefined) {
        return undefined;
    }

    const loaderRuleSet = bootLoaderRuleSet(bootLoader.loader);
    if (loaderRuleSet === undefined) {
        return undefined;
    }

    return loaderRuleSet === "refuse" || isUnknownDosName(dosName) ? bootLoader.loader : undefined;
}

/**
 * The rule set for a disk, from its DOS and its boot loader, on a layout. Every caller that needs a
 * disk's rules uses this: a recognized DOS gives its own rules (unless the loader refuses, which
 * makes the disk unwritable), and an unknown DOS gets its loader's, if the loader gives any and they
 * fit the layout. A Super Utility+ data disk gets none here, since its DOS is unknown; only the write
 * gate writes it by TRSDOS 2.x's rules (see evaluateDosRules() in TrsdosWriteGate.ts), so that trim and
 * the GAT checks don't take it for a TRSDOS 2.x disk.
 *
 * @param dosName the DOS the disk names ({@link Trsdos.dosName}).
 * @param bootLoader the disk's boot loader ({@link Trsdos.bootLoader}), if any.
 * @param layout the layout the disk was decoded with.
 * @returns the rule set, or undefined if we have none for the disk.
 */
export function ruleSetForDisk(dosName: DosName, bootLoader: BootLoaderName | undefined,
                               layout: TrsdosVersion): TrsdosRuleSet | undefined {

    const deciding = loaderThatDecidesRules(dosName, bootLoader);
    if (deciding === undefined) {
        return ruleSetForDosName(dosName, layout);
    }

    const loaderRuleSet = bootLoaderRuleSet(deciding);
    const fits = loaderRuleSet !== "refuse" && loaderRuleSet !== undefined &&
        trsdosRuleSetLayout(loaderRuleSet) === layout;
    return fits ? loaderRuleSet : undefined;
}

/**
 * Which DOS a disk says it belongs to.
 */
export interface TrsdosDosIdentity {
    /**
     * The rule set that the disk follows, or undefined if it's none that we have.
     */
    ruleSet: TrsdosRuleSet | undefined;

    /**
     * Whether the disk names a DOS, or a boot loader that decides its rules, at all. If this is true and the
     * rule set is undefined, the disk is one that we don't write. If false, we can't tell which DOS it is.
     */
    recognized: boolean;
}

/**
 * Work out which rules apply to a decoded disk, from the DOS it names and its boot loader.
 */
export function identifyTrsdosRuleSet(trsdos: Trsdos): TrsdosDosIdentity {
    return {
        ruleSet: ruleSetForDisk(trsdos.dosName, trsdos.bootLoader, trsdos.version),
        recognized: !isUnknownDosName(trsdos.dosName) ||
            loaderThatDecidesRules(trsdos.dosName, trsdos.bootLoader) !== undefined,
    };
}

/**
 * The Basic that a DOS's disks run, which decides what its tokenized programs look like. Only TRSDOS 6
 * and LS-DOS 6, on the Model 4, have their own.
 */
export function trsdosRuleSetBasicDialect(ruleSet: TrsdosRuleSet): BasicDialect {
    switch (ruleSet) {
        case TrsdosRuleSet.TRSDOS_2:
        case TrsdosRuleSet.TRSDOS_2_3B:
        case TrsdosRuleSet.TRSDOS_1_3:
        case TrsdosRuleSet.LDOS_5:
        case TrsdosRuleSet.DOSPLUS:
        case TrsdosRuleSet.TRSDOS_2_7:
        case TrsdosRuleSet.NEWDOS_80:
        case TrsdosRuleSet.MULTIDOS:
        case TrsdosRuleSet.MULTIDOS_2_10:
        case TrsdosRuleSet.MULTIDOS_4:
            // MultiDOS's SUPERBASIC takes the Model III's tokens on its Model 4 releases too (run under 6.20 and
            // Esoteric 3.20).
            return BasicDialect.MODEL_III;
        case TrsdosRuleSet.TRSDOS_6:
        case TrsdosRuleSet.DOSPLUS_IV:
            // DOSPLUS IV's BASIC/CMD is TRSDOS 6's ("BASIC 01.00.00 for TRSDOS Version 6").
            return BasicDialect.MODEL_4;
        default:
            assertNever(ruleSet);
    }
}

/**
 * The Basic that a decoded disk's own DOS runs. A disk whose DOS we don't know gets the Model III's, as
 * everything does by default.
 *
 * @param trsdos the decoded file system.
 * @param givenRuleSet the rule set the user chose (with --dos), which overrides what the disk says.
 */
export function trsdosBasicDialect(trsdos: Trsdos, givenRuleSet?: TrsdosRuleSet): BasicDialect {
    const ruleSet = givenRuleSet ?? identifyTrsdosRuleSet(trsdos).ruleSet;
    return ruleSet === undefined ? BasicDialect.MODEL_III : trsdosRuleSetBasicDialect(ruleSet);
}
