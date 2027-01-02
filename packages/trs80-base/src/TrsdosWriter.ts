import {assertNever, toHexByte, word} from "z80-base";
import {DosFamily} from "./DosName.js";
import type {SectorPosition} from "./FloppyDisk.js";
import {HardDiskPartition} from "./HardDiskPartition.js";
import {SectorOverlay} from "./SectorOverlay.js";
import {
    decodeDirEntry, decodeTrsdos, decodeTrsdosHardDiskPartitionLike, encodeTrsdos13DirEntry, encodeTrsdos23DirEntry, encodeTrsdos23ExtendedDirEntry,
    explainTrsdosWithLayoutFailure, hashForFilename, TRSDOS_13_EXTENTS_PER_ENTRY,
    TRSDOS_BLANK_PASSWORD_HASH, type Trsdos, type Trsdos23TimeStamp, trsdos23TimeStampToWord, TrsdosDateForm,
    trsdosCountsLastSector, type TrsdosDirEntry, type TrsdosDirectory, type TrsdosDirSlot, TrsdosProtectionLevel,
    TrsdosVersion,
} from "./Trsdos.js";
import {
    allocateGranules, type AllocatedExtent, findUnwritableGranuleSectors, freeGranuleFlags, maxGranulesPerExtent,
} from "./TrsdosAllocator.js";
import {
    analyzeProgramPastEof, checkHitByte, checkTrsdos, findPrimariesOfExtendedEntries, findUnusableFreeGranules,
    makeOrphanFinding, type TrsdosFinding, TrsdosFindingKind, TrsdosFindingSeverity, trsdosFindingKindSeverity,
} from "./TrsdosCheck.js";
import {type TrsdosDeletedFile, whyDeletedFileCantBeRestored} from "./TrsdosDeletedFiles.js";
import {chooseDirSlots, systemFileSlot} from "./TrsdosDirSlots.js";
import {findTrsdosProvenCylinderCount, isGranuleInsideCylinders} from "./TrsdosDiskSize.js";
import {trsdosFilenameToRaw, trsdosFilenameToString, type TrsdosFilename} from "./TrsdosFilename.js";
import {hashTrsdosPasswordForVersion, trsdosBlankPasswordHash} from "./TrsdosFormat.js";
import {type TrsdosGranule, TrsdosGranuleMap} from "./TrsdosGranuleMap.js";
import {
    formatTrsdosGatDate, GAT_AUTO_OFFSET, GAT_DATE_OFFSET, GAT_NAME_OFFSET, GAT_PASSWORD_OFFSET, GAT_TEXT_LENGTH,
    GAT_MEDIA_BLOCK_OFFSET, gatHasMediaBlock, isTrsdosSystemInformationSector, readTrsdosDiskInfo, SYSINFO_AUTO_LENGTH, SYSINFO_AUTO_OFFSET,
    type TrsdosDiskInfo, trsdosGatDateYearRange, trsdosKeepsAutoInSystemInformation, trsdosSystemInformationPosition,
} from "./TrsdosDiskInfo.js";
import {isMultidosRuleSet, isTrsdosProtectedRawFilename, MULTIDOS_MARKER_RAW_FILENAME} from "./TrsdosMultidos.js";
import {
    NEWDOS80_MAX_EXTENT_LUMP, newdos80DosLumpCount, newdos80GranuleNeverAllocated, newdos80IsVersion1,
} from "./TrsdosNewdos80.js";
import {
    trsdosExtendedEntriesUnsupported, TrsdosKillClearing, trsdosKillClearingForDisk, TrsdosRuleSet, trsdosRuleSetLayout,
    trsdosRuleSetToString,
} from "./TrsdosRuleSet.js";

/**
 * The directory entry flag that says the entry is an extended entry (FXDE) of a TRSDOS 2.3-family layout.
 */
const FLAG_EXTENDED_ENTRY = 0x80;

/**
 * The directory entry flag that says the entry is in use. Clearing it deletes the entry.
 */
const FLAG_IN_USE = 0x10;

/**
 * The directory entry flag for a system file.
 */
const FLAG_SYSTEM = 0x40;

/**
 * The directory entry flag for an invisible file.
 */
const FLAG_INVISIBLE = 0x08;

/**
 * Byte 1 of an LDOS-line entry: the bit that says the file changed since the last backup, which the
 * DOS sets when it writes a file. See "Directory entries (2.3 family)" in FLOPPY_FORMATS.md.
 */
const BYTE1_MODIFIED = 0x40;

/**
 * Byte 1 of an LDOS-line entry: the bit that says the system date wasn't maintained when the file
 * was written, so the date in the entry (if any) isn't to be trusted.
 */
const BYTE1_DATE_NOT_SET = 0x10;

/**
 * Byte 1 of a NEWDOS/80 entry: the bit that says the file was written since the flag was last cleared, which
 * the DOS sets on every file it writes. NEWDOS/80 has no file dates, so the rest of the byte is flags that
 * we leave alone (bit 7: may not be extended, bit 6: CLOSE may not free excess granules). See "Writing
 * NEWDOS/80" in FLOPPY_FORMATS.md.
 */
const NEWDOS80_BYTE1_WRITTEN = 0x20;

/**
 * The bits of a directory entry's byte 0 that hold the protection level.
 */
const PROTECTION_LEVEL_MASK = 0x07;

/**
 * Byte 1 of an LDOS-line entry: the bits that {@link TrsdosWriter.setAttributes} keeps when it changes the
 * date, which are the bit that says the file was CREATEd (bit 7), the modified bit (bit 6), and the bit
 * that says the file is open (bit 5). The rest of the byte is the date-not-set bit and the month. DOSPLUS 3.5's
 * entries have the modified bit too.
 */
const BYTE1_KEPT_BITS = 0xE0;

/**
 * Byte 1 of a TRSDOS 1.3 entry: the bits above the month nibble, which {@link TrsdosWriter.setAttributes} and
 * {@link TrsdosWriter.replaceFile} keep when they change the date. TRSDOS 1.3 doesn't use them (byte 1 is the
 * month), but an entry may hold something there.
 */
const BYTE1_13_KEPT_BITS = 0xF0;

/**
 * The offset in a directory entry of the 11 bytes of the file's name and extension.
 */
const NAME_OFFSET = 5;

/**
 * The most extents that one primary directory entry holds.
 */
const EXTENTS_PER_ENTRY = 4;

/**
 * The most DECs that a repair names in a message before saying "and N more".
 */
const MAX_DECS_IN_MESSAGE = 8;

/**
 * The size of the sectors that the writer can fill with file data.
 */
const SECTOR_SIZE = 256;

/**
 * The years that the LDOS line's directory dates hold without a time stamp: byte 2 has three bits for
 * the year, from 1980.
 */
const FIRST_YEAR = 1980;
const LAST_YEAR_WITHOUT_TIME_STAMP = 1987;

/**
 * The last year that TRSDOS 1.3's DATE command accepts, since it takes two digits. (The entry's year byte holds
 * more, but the DOS never writes them.)
 */
const LAST_YEAR_13 = 1999;

/**
 * The last year that an LDOS 5.3 or LS-DOS 6.3 time stamp holds (five bits for the year, from 1980).
 */
const LAST_YEAR_WITH_TIME_STAMP = 2011;

/**
 * The last year that MultiDOS 4.01 and later store in a file's date. The date word looks like MS-DOS's, with
 * seven bits for the year since 1980, but the DOS uses only six: the top bit is a flag that its memory disk
 * drivers set on the files they write and that its CLOSE keeps. A new file leaves it clear, so its year is at
 * most 63 past 1980. See "Writing MultiDOS 2.10 and later" in FLOPPY_FORMATS.md.
 */
const LAST_YEAR_MULTIDOS_4 = 2043;

/**
 * The date and time that MultiDOS 4.01 and later (and Esoteric) keep in bytes 16 to 19 of a directory entry, as
 * the values to give its password fields so that the entry's bytes come out right: a date word in bytes 16 and 17
 * and a time word in bytes 18 and 19, each high byte first, in MS-DOS's form (year since 1980 << 9 | month << 5 |
 * day, and hour << 11 | minute << 5 | seconds / 2). That's what the DOS's own SAVE writes: a program saved on
 * 12/04/25 at 15:36:02 under 4.01 gets `5B 84 7C 81`. With no date, all four bytes are zero. See "Writing MultiDOS
 * 2.10 and later" in FLOPPY_FORMATS.md.
 *
 * @param date the file's date, in local time, whose year the caller has checked, or undefined for none.
 */
export function multidos4DateWords(date: Date | undefined): {bytes16And17: number, bytes18And19: number} {
    if (date === undefined) {
        return {bytes16And17: 0, bytes18And19: 0};
    }
    const dateWord = ((date.getFullYear() - FIRST_YEAR) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    const timeWord = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
    // The password fields are little endian, and these words are stored high byte first.
    const swap = (word: number) => ((word & 0xFF) << 8) | (word >> 8);
    return {bytes16And17: swap(dateWord), bytes18And19: swap(timeWord)};
}

/**
 * Whether a disk written under DOSPLUS 3's rules is DOSPLUS 3.5's, the only release that dates its files: 3.1 to 3.4
 * and 4.0 leave bytes 1 and 2 of an entry zero. A disk that could also be from another release doesn't count. See
 * "DOSPLUS file dates" in FLOPPY_FORMATS.md.
 */
function isDosplus35(trsdos: Trsdos): boolean {
    const name = trsdos.dosName;
    return name.family === DosFamily.DOSPLUS && name.or === undefined && name.versions.length > 0 &&
        name.versions.every(version => version.is("3.5"));
}

/**
 * Why a disk that doesn't store file dates ({@link trsdosFileDateYears}) can't be given one, as a clause.
 *
 * @param ruleSet the rules the disk is written under.
 */
function noFileDatesReason(ruleSet: TrsdosRuleSet): string {
    switch (ruleSet) {
        case TrsdosRuleSet.DOSPLUS:
            return "DOSPLUS disks from before version 3.5 don't store file dates";

        case TrsdosRuleSet.TRSDOS_2:
        case TrsdosRuleSet.TRSDOS_2_3B:
        case TrsdosRuleSet.NEWDOS_80:
        case TrsdosRuleSet.LDOS_5:
        case TrsdosRuleSet.DOSPLUS_IV:
        case TrsdosRuleSet.TRSDOS_6:
        case TrsdosRuleSet.TRSDOS_1_3:
        case TrsdosRuleSet.TRSDOS_2_7:
        case TrsdosRuleSet.MULTIDOS:
        case TrsdosRuleSet.MULTIDOS_2_10:
        case TrsdosRuleSet.MULTIDOS_4:
            return `${trsdosRuleSetToString(ruleSet)} disks don't store file dates`;

        default:
            assertNever(ruleSet);
    }
}

/**
 * The years that a disk's directory entries can hold as a file's date. LDOS 5.3 and LS-DOS 6.3 disks, which have time
 * stamps, hold more years than the rest of their line, and only DOSPLUS 3.5 of the DOSPLUS 3 releases has dates.
 *
 * @param trsdos the file system.
 * @param ruleSet the rules the disk is written under.
 * @returns the first and last years, or undefined if the DOS doesn't store file dates.
 */
export function trsdosFileDateYears(trsdos: Trsdos, ruleSet: TrsdosRuleSet):
    {first: number, last: number} | undefined {

    switch (ruleSet) {
        case TrsdosRuleSet.TRSDOS_2:
        case TrsdosRuleSet.TRSDOS_2_3B:
        case TrsdosRuleSet.NEWDOS_80:
            return undefined;

        case TrsdosRuleSet.DOSPLUS:
            return isDosplus35(trsdos) ? {first: FIRST_YEAR, last: LAST_YEAR_WITHOUT_TIME_STAMP} : undefined;

        case TrsdosRuleSet.MULTIDOS:
            return {first: FIRST_YEAR, last: LAST_YEAR_WITHOUT_TIME_STAMP};

        case TrsdosRuleSet.MULTIDOS_2_10:
            // The time stamp's five bits of year, as on LDOS 5.3.
            return {first: FIRST_YEAR, last: LAST_YEAR_WITH_TIME_STAMP};

        case TrsdosRuleSet.MULTIDOS_4:
            return {first: FIRST_YEAR, last: LAST_YEAR_MULTIDOS_4};

        case TrsdosRuleSet.LDOS_5:
        case TrsdosRuleSet.DOSPLUS_IV:
        case TrsdosRuleSet.TRSDOS_6:
            return {first: FIRST_YEAR, last: trsdos.hasTimeStamps ? LAST_YEAR_WITH_TIME_STAMP : LAST_YEAR_WITHOUT_TIME_STAMP};

        case TrsdosRuleSet.TRSDOS_1_3:
        case TrsdosRuleSet.TRSDOS_2_7:
            return {first: FIRST_YEAR, last: LAST_YEAR_13};

        default:
            assertNever(ruleSet);
    }
}

/**
 * Whether a file's date, which came from somewhere other than the user (such as the file it was copied from),
 * can be recorded on a disk, so that a caller can leave it off instead of getting the writer's warning (which
 * reads as though the user asked for the date) or its error for a year that doesn't fit.
 *
 * @param trsdos the file system.
 * @param ruleSet the rules the disk is written under.
 * @param date the date.
 * @param replacing whether the file replaces one that's already on the disk, which MultiDOS doesn't give a date
 * (see TrsdosWriter.replaceFile()).
 * @returns whether the DOS would record the date as it is.
 */
export function trsdosCanStoreDate(trsdos: Trsdos, ruleSet: TrsdosRuleSet, date: Date,
                                   replacing: boolean): boolean {
    const years = trsdosFileDateYears(trsdos, ruleSet);
    if (years === undefined || (replacing && isMultidosRuleSet(ruleSet))) {
        return false;
    }
    const year = date.getFullYear();
    return !Number.isNaN(year) && year >= years.first && year <= years.last;
}

/**
 * A change to a TRSDOS disk was refused, or didn't verify. The message is suitable for showing to a
 * user. If it comes from {@link TrsdosWriter.flush}, the overlay holds a change that didn't verify
 * and the caller must discard it.
 */
export class TrsdosWriteError extends Error {
    /** What kind of refusal this is, for callers that act on the cause. */
    public readonly kind: TrsdosWriteErrorKind;

    /**
     * @param message what went wrong.
     * @param kind what kind of refusal this is.
     */
    constructor(message: string, kind: TrsdosWriteErrorKind = TrsdosWriteErrorKind.OTHER) {
        super(message);
        this.name = "TrsdosWriteError";
        this.kind = kind;
    }
}

/**
 * The kinds of {@link TrsdosWriteError}, for the causes that a caller may want to tell apart without
 * reading the message.
 */
export enum TrsdosWriteErrorKind {
    /** Anything not listed below. */
    OTHER,

    /** There's no room for the file: too few free granules, or no free directory entries. */
    NO_SPACE,
}

/**
 * Name a layout for the messages that say rules don't fit it, such as "2.3 family".
 */
function layoutName(layout: TrsdosVersion): string {
    switch (layout) {
        case TrsdosVersion.V2_3:
            return "2.3 family";
        case TrsdosVersion.V1_3:
            return "TRSDOS 1.3";
        case TrsdosVersion.V2_7:
            return "TRSDOS 2.7";
        default:
            assertNever(layout);
    }
}

/**
 * Whether the disk's directory entries keep a time stamp where the access password would go (LDOS 5.3,
 * LS-DOS 6.3, and MultiDOS 2.10), in which case {@link TrsdosWriter.setAttributes} refuses to set an access
 * password. See "Time stamps (LDOS 5.3 and LS-DOS 6.3)" and "MultiDOS 2.10: time stamps in bytes 18 and 19" in
 * FLOPPY_FORMATS.md.
 */
export function trsdosAccessPasswordHoldsTimeStamp(trsdos: Trsdos): boolean {
    return trsdos.hasTimeStamps || trsdos.dateForm === TrsdosDateForm.MULTIDOS_2_10;
}

/**
 * Why {@link TrsdosWriter.setAttributes} refuses to change each of a file's attributes on a disk, whatever
 * the file. Each is the end of a sentence that starts "Can't set the date of HELLO/BAS: ", or undefined if the
 * attribute can change. Every rule set changes the visibility, the system flag, and the protection level.
 */
interface TrsdosAttributeRefusals {
    /** Why the update password can't be set. */
    updatePassword: string | undefined;
    /** Why the access password can't be set. */
    accessPassword: string | undefined;
    /** Why the date can't be set or cleared. */
    date: string | undefined;
}

/**
 * Work out which of a file's attributes {@link TrsdosWriter.setAttributes} refuses to change on this disk under
 * these rules, and why. This is the one place that decides it, for both the writer and
 * {@link trsdosAttributeAbilities}.
 */
function trsdosAttributeRefusals(trsdos: Trsdos, ruleSet: TrsdosRuleSet): TrsdosAttributeRefusals {
    const accessPassword = trsdosAccessPasswordHoldsTimeStamp(trsdos) ?
        "entries on this disk keep a time stamp where the access password would go" : undefined;

    switch (ruleSet) {
        case TrsdosRuleSet.MULTIDOS:
        case TrsdosRuleSet.MULTIDOS_2_10:
        case TrsdosRuleSet.MULTIDOS_4: {
            // MultiDOS 2.10 keeps a time stamp in the access password bytes, and 4.01 on keep the access
            // password in bytes 1 and 2 and the date in bytes 16 to 19. A file that one of them wrote can be
            // on a 1.x disk, and its entry can't be told from a 1.x one, so neither is written over.
            const reason = "later MultiDOS releases keep dates and passwords in each other's bytes, and an entry " +
                "that one of them wrote can't be told from one that MultiDOS 1.x wrote";
            return {updatePassword: reason, accessPassword: reason, date: reason};
        }

        case TrsdosRuleSet.TRSDOS_2:
        case TrsdosRuleSet.TRSDOS_2_3B:
        case TrsdosRuleSet.DOSPLUS:
        case TrsdosRuleSet.NEWDOS_80:
            return {
                updatePassword: undefined,
                accessPassword,
                date: trsdosFileDateYears(trsdos, ruleSet) === undefined ? noFileDatesReason(ruleSet) : undefined,
            };

        case TrsdosRuleSet.LDOS_5:
        case TrsdosRuleSet.DOSPLUS_IV:
        case TrsdosRuleSet.TRSDOS_6:
        case TrsdosRuleSet.TRSDOS_1_3:
        case TrsdosRuleSet.TRSDOS_2_7:
            return {updatePassword: undefined, accessPassword, date: undefined};

        default:
            assertNever(ruleSet);
    }
}

/**
 * Refuse to change an attribute that the disk can't have changed.
 *
 * @param name the file's name, for the message.
 * @param what the attribute, such as "update password".
 * @param change the new value, or undefined if the caller isn't changing it.
 * @param reason why the disk can't have it changed, or undefined if it can.
 * @throws TrsdosWriteError if the attribute is being changed and can't be.
 */
function refuseAttribute(name: string, what: string, change: unknown, reason: string | undefined): void {
    if (change !== undefined && reason !== undefined) {
        throw new TrsdosWriteError(`Can't set the ${what} of ${name}: ${reason}`);
    }
}

/**
 * Which of a file's attributes {@link TrsdosWriter.setAttributes} changes on a disk, so that a program can offer
 * only those. Every rule set changes the visibility, the system flag, and the protection level. A file can still
 * be refused what its disk allows: on LDOS 5.3 and LS-DOS 6.3, the date of a system file, or of a file whose entry
 * keeps an access password where the time stamp would go; and the system flag of a file that the DOS needs as it
 * is. Nothing can be changed on a disk that the write gate refuses.
 */
export interface TrsdosAttributeAbilities {
    /** Whether the update password can be set. */
    updatePassword: boolean;
    /** Whether the access password can be set. */
    accessPassword: boolean;
    /** Whether the date can be set or cleared. */
    date: boolean;
    /** The years that a date can have, if the date can be set. */
    dateYears: {first: number, last: number} | undefined;
}

/**
 * Which of a file's attributes {@link TrsdosWriter.setAttributes} changes on this disk under these rules.
 */
export function trsdosAttributeAbilities(trsdos: Trsdos, ruleSet: TrsdosRuleSet): TrsdosAttributeAbilities {
    const refusals = trsdosAttributeRefusals(trsdos, ruleSet);
    const date = refusals.date === undefined;
    return {
        updatePassword: refusals.updatePassword === undefined,
        accessPassword: refusals.accessPassword === undefined,
        date,
        dateYears: date ? trsdosFileDateYears(trsdos, ruleSet) : undefined,
    };
}

/**
 * Whether bits 7 and 6 of a directory entry's byte 1 are the DOS's "CREATEd" and "modified since the last
 * backup" (MOD) flags, as on the LDOS line (LDOS 5, TRSDOS 6, LS-DOS 6, and DOSPLUS IV, which follows LDOS 5's
 * entries). The other DOSes use byte 1 for the date or other flags.
 */
export function trsdosHasCreatedAndModifiedBits(ruleSet: TrsdosRuleSet): boolean {
    switch (ruleSet) {
        case TrsdosRuleSet.LDOS_5:
        case TrsdosRuleSet.DOSPLUS_IV:
        case TrsdosRuleSet.TRSDOS_6:
            return true;

        case TrsdosRuleSet.TRSDOS_2:
        case TrsdosRuleSet.TRSDOS_2_3B:
        case TrsdosRuleSet.DOSPLUS:
        case TrsdosRuleSet.NEWDOS_80:
        case TrsdosRuleSet.TRSDOS_1_3:
        case TrsdosRuleSet.TRSDOS_2_7:
        case TrsdosRuleSet.MULTIDOS:
        case TrsdosRuleSet.MULTIDOS_2_10:
        case TrsdosRuleSet.MULTIDOS_4:
            return false;

        default:
            assertNever(ruleSet);
    }
}

/**
 * What to do differently when adding a file.
 */
export interface TrsdosAddOptions {
    /**
     * Whether to make it a system file. On TRSDOS 2.x, LDOS 5, and TRSDOS 6 system disks, a new SYS0/SYS to SYS13/SYS
     * then goes in the directory entry where the DOS looks for it, if that's free.
     */
    system?: boolean | undefined;

    /**
     * Whether to hide it from directory listings.
     */
    invisible?: boolean | undefined;

    /**
     * The date to record in the file's directory entry, in local time, or undefined to record none.
     * Only the LDOS line of DOSes has file dates; on others the date is ignored and the result says so.
     */
    date?: Date | undefined;
}

/**
 * What {@link TrsdosWriter.addFile} did.
 */
export interface TrsdosAddResult {
    /**
     * The file's name with a slash before any extension, such as "HELLO/BAS".
     */
    name: string;

    /**
     * The file's size in bytes.
     */
    size: number;

    /**
     * A message for the user about something the writer did not do as asked, such as that the DOS
     * doesn't store dates, or undefined if it did everything.
     */
    warning: string | undefined;
}

/**
 * What {@link TrsdosWriter.setAttributes} changes. A field that's undefined is left as it is.
 */
export interface TrsdosAttributeChanges {
    /**
     * Whether to hide the file from directory listings.
     */
    invisible?: boolean | undefined;

    /**
     * Whether to make the file a system file. BOOT/SYS and DIR/SYS can't change.
     */
    system?: boolean | undefined;

    /**
     * The protection level, which is what the file's access password lets a user do.
     */
    protectionLevel?: TrsdosProtectionLevel | undefined;

    /**
     * The update (owner) password, which always allows full access; empty for none.
     */
    updatePassword?: string | undefined;

    /**
     * The access (user) password, which allows access up to the protection level; empty for none. Disks
     * with time stamps (LDOS 5.3 and LS-DOS 6.3) don't have it.
     */
    accessPassword?: string | undefined;

    /**
     * The date to record, in local time, or null to record none. Only the LDOS line of DOSes has file dates.
     */
    date?: Date | null | undefined;
}

/**
 * What {@link TrsdosWriter.setDiskInfo} changes. A field that's undefined is left as it is.
 */
export interface TrsdosDiskInfoChanges {
    /**
     * The disk's name, up to eight characters. See {@link TrsdosWriter.setDiskInfo} for what is accepted.
     */
    name?: string | undefined;

    /**
     * The disk's date, in local time, which the DOS stores as MM/DD/YY.
     */
    date?: Date | undefined;

    /**
     * The master password, up to eight letters and digits starting with a letter; empty for a blank one.
     */
    masterPassword?: string | undefined;

    /**
     * The AUTO command, which the DOS runs when it boots; empty for none.
     */
    autoCommand?: string | undefined;
}

/**
 * The date fields of a directory entry as the decoder reads them.
 */
interface ExpectedDate {
    /**
     * The month, 0 for none.
     */
    month: number;

    /**
     * The day, 0 for none.
     */
    day: number;

    /**
     * The year, or undefined if the decoder reads none.
     */
    year: number | undefined;

    /**
     * The hour, or undefined if the entry has no time stamp.
     */
    hour: number | undefined;

    /**
     * The minute, or undefined if the entry has no time stamp.
     */
    minute: number | undefined;
}

/**
 * What the decoded primary entry of a file must read as after {@link TrsdosWriter.setAttributes}
 * has changed it, kept for the final verification.
 */
interface AttributeExpectation {
    /**
     * Byte 0, of which the low seven bits are compared.
     */
    flags: number;

    /**
     * The update password hash.
     */
    updatePassword: number | undefined;

    /**
     * The access password hash as the decoder reads it, which is undefined when the entry holds a time
     * stamp. Null if we don't know how the decoder will read it, so it isn't checked.
     */
    accessPassword: number | undefined | null;

    /**
     * The date fields, or null if we don't know how the decoder will read them, so they aren't checked.
     */
    date: ExpectedDate | null;
}

/**
 * What {@link TrsdosWriter.repair} may do.
 */
export interface TrsdosRepairOptions {
    /**
     * Whether to free the granules that the GAT marks used but no file claims. Off by default, since some
     * programs keep data in granules that no file claims. Granules in the directory, on the boot cylinder
     * and locked out are never freed.
     */
    freeUnclaimed?: boolean | undefined;

    /**
     * Whether to set the size of each program whose transfer record is past its directory size, further into its
     * last sector, so that the size reaches the record. Off by default, since it changes files that the DOS loads
     * fine, often on factory DOS disks. See "Programs that run past their EOF byte" in FLOPPY_FORMATS.md.
     */
    fixProgramSizes?: boolean | undefined;

    /**
     * Whether to mark used in the GAT the free granules that the image doesn't fully hold (the "free-but-missing"
     * note of {@link checkTrsdos}), so that the DOS won't hand them out either. Off by default, since the real
     * disk may well have those sectors, which the imager lost; the writer's allocator skips them all the same.
     */
    markMissingUsed?: boolean | undefined;
}

/**
 * A problem that {@link TrsdosWriter.repair} could not fix.
 */
export interface TrsdosRepairRemaining {
    /**
     * The finding, as {@link checkTrsdos} reports it.
     */
    finding: TrsdosFinding;

    /**
     * Why it isn't fixed and what the user could do, as a sentence.
     */
    advice: string;
}

/**
 * The sentences that a repair collects about what it changes, worded both ways: as done, for after the repair,
 * and as planned, for a preview of it.
 */
class RepairChanges {
    /** The sentences worded as done, such as "Fixed the HIT byte of HELLO/BAS.". */
    public readonly done: string[] = [];
    /** The same sentences worded as planned, such as "Fix the HIT byte of HELLO/BAS.". */
    public readonly planned: string[] = [];

    /**
     * Add one change.
     *
     * @param done the sentence worded as done.
     * @param planned the sentence worded as planned.
     */
    public add(done: string, planned: string): void {
        this.done.push(done);
        this.planned.push(planned);
    }
}

/**
 * What {@link TrsdosWriter.repair} did.
 */
export interface TrsdosRepairResult {
    /**
     * What it changed, as sentences for the user, such as "Marked 2 granules used in the GAT for HELLO/CMD.".
     * Empty if there was nothing to fix.
     */
    changes: string[];

    /**
     * The same sentences worded for a preview of the repair, before it's done, such as "Mark 2 granules used in the
     * GAT for HELLO/CMD.". (A dry run is a real repair of a copy, so its {@link changes} are worded as done.)
     */
    plannedChanges: string[];

    /**
     * The damage that it can't fix, in the order {@link checkTrsdos} reports it.
     */
    remaining: TrsdosRepairRemaining[];

    /**
     * The granules that the GAT marks used and no file claims and that a repair never frees: those on the boot
     * cylinder and the locked-out ones.
     */
    keptUnclaimed: TrsdosGranule[];

    /**
     * The granules that the GAT marks used and no file claims and that {@link TrsdosRepairOptions.freeUnclaimed}
     * would free. Empty if it was on, since they were freed.
     */
    freeableUnclaimed: TrsdosGranule[];

    /**
     * The programs (primary entries) that run past their directory size and that
     * {@link TrsdosRepairOptions.fixProgramSizes} would fix. Empty if it was on, since they were fixed.
     */
    fixablePrograms: TrsdosDirEntry[];

    /**
     * The free granules that the image doesn't fully hold, which {@link TrsdosRepairOptions.markMissingUsed}
     * would mark used. Empty if it was on, since they were marked.
     */
    markableMissing: TrsdosGranule[];
}

/**
 * What {@link TrsdosWriter.flush} must find after a repair, kept for the final verification.
 */
interface RepairExpectation {
    /**
     * The number of orphaned extended entries that the repair left alone.
     */
    unfixedOrphans: number;

    /**
     * The number of used-but-unclaimed granules that must remain if the repair freed them.
     */
    keptUnclaimedGranules: number;

    /**
     * Whether the repair freed unclaimed granules, so that the number kept can be checked.
     */
    freedUnclaimed: boolean;

    /**
     * The files that the repair gave a larger size, by primary entry, each with the contents it must read as
     * after the repair: the original binary followed by the rest of the program from its last sector.
     */
    programsPastEof: Map<TrsdosDirEntry, Uint8Array>;

    /**
     * Whether the repair was asked to fix the sizes of programs, so that none may remain.
     */
    fixedProgramSizes: boolean;

    /**
     * Whether the repair marked used the free granules that the image doesn't fully hold, so that none may remain.
     */
    markedMissingUsed: boolean;
}

/**
 * A file that {@link TrsdosWriter.addFile} has added, kept for the final verification.
 */
interface AddedFile {
    /**
     * The name with a slash before any extension, in the case the file was added with.
     */
    name: string;

    /**
     * The contents the file must read back as.
     */
    contents: Uint8Array;

    /**
     * What the file's entry must read as, if the file replaced another and so carries that file's
     * attributes, or undefined if the attributes aren't checked.
     */
    attributes: AttributeExpectation | undefined;
}

/**
 * The attributes of a new primary directory entry, worked out by {@link TrsdosWriter.addFile} from its options
 * or by {@link TrsdosWriter.replaceFile} from the file it replaces.
 */
interface NewEntryAttributes {
    /**
     * Byte 0, including the in-use bit.
     */
    flags: number;

    /**
     * Byte 1.
     */
    byte1: number;

    /**
     * Byte 2.
     */
    byte2: number;

    /**
     * The logical record length.
     */
    lrl: number;

    /**
     * The update password hash, bytes 16-17.
     */
    updatePassword: number;

    /**
     * The bytes 18-19 as a password hash (little endian), used unless there's a time stamp.
     */
    accessPassword: number;

    /**
     * The time stamp for bytes 18-19, or undefined to write the access password there.
     */
    timeStamp: Trsdos23TimeStamp | undefined;

    /**
     * A message for the user about something that wasn't done as asked, or undefined.
     */
    warning: string | undefined;

    /**
     * What the entry must read as once decoded, or undefined if that isn't checked.
     */
    expected: AttributeExpectation | undefined;
}

/**
 * A sector of new file data waiting to be written to the overlay by {@link TrsdosWriter.flush}.
 */
interface PendingSector {
    /**
     * Where the sector goes.
     */
    sectorPosition: SectorPosition;

    /**
     * The sector's data.
     */
    bytes: Uint8Array;
}

/**
 * A copy of one sector's bytes that the writer is changing, and whether it has changed.
 */
interface SectorCopy {
    /**
     * Where the sector is on the disk.
     */
    sectorPosition: SectorPosition;

    /**
     * The working copy of the sector's data.
     */
    bytes: Uint8Array;

    /**
     * Whether the working copy differs from what the overlay had when we copied it.
     */
    dirty: boolean;
}

/**
 * Whether two byte arrays have the same contents.
 */
function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) {
        return false;
    }
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) {
            return false;
        }
    }
    return true;
}

/**
 * Decode the file system on an overlay, as the file system that it was before the change was made
 * was decoded. A floppy is decoded afresh, which finds its layout again. A hard disk partition's
 * layout isn't found but given (by its boot sector and GAT), so it's decoded with the same
 * layout as the original. See "Hard disk images" in FLOPPY_FORMATS.md.
 *
 * @param overlay the overlay, over a floppy or a hard disk partition.
 * @param like the file system as it was decoded before the change.
 * @return the file system, or undefined if the overlay doesn't decode as one.
 */
export function decodeTrsdosOnOverlay(overlay: SectorOverlay, like: Trsdos): Trsdos | undefined {
    if (overlay.base instanceof HardDiskPartition) {
        return decodeTrsdosHardDiskPartitionLike(overlay, like);
    }
    return decodeTrsdos(overlay);
}

/**
 * Makes changes to a TRSDOS floppy or hard disk partition: the writer's core and its operations, deleting, adding,
 * replacing and renaming files and changing their attributes.
 *
 * The writer reads the GAT, the HIT and the directory sectors it changes into memory, makes every
 * change there, and writes back only the sectors that changed, into a {@link SectorOverlay} (so
 * nothing reaches the disk until the caller commits the overlay). {@link flush} then decodes the
 * overlay again and compares it with the disk as it was when the writer was made, and refuses (by
 * throwing) if anything differs that shouldn't. The caller discards the overlay on any error.
 *
 * The writer doesn't decide whether the disk is safe to write; the caller checks the write gate first.
 * A writer is used for one flush: once {@link flush} succeeds, make a new writer from the returned
 * file system.
 */
export class TrsdosWriter {
    /**
     * The file system being changed, as decoded when the writer was made. It sits on {@link overlay}.
     */
    public readonly trsdos: Trsdos;

    /**
     * The overlay holding the changes, which is {@link trsdos}'s disk.
     */
    public readonly overlay: SectorOverlay;

    /**
     * The directory as it was when the writer was made. The entries here are the ones the writer's
     * methods take, and the ones in {@link granuleMap}.
     */
    private readonly directory: TrsdosDirectory;

    /**
     * The directory slot of each entry (primary and extended) that has one.
     */
    private readonly slotsByEntry = new Map<TrsdosDirEntry, TrsdosDirSlot>();

    /**
     * Who owns each granule, from the original directory.
     */
    private readonly granuleMap: TrsdosGranuleMap;

    /**
     * Each file's contents before any change, in the order of {@link directory}'s files.
     */
    private readonly originalContents = new Map<TrsdosDirEntry, Uint8Array>();

    /**
     * The layout and damage problems that the disk had to begin with, as "kind|message".
     */
    private readonly originalProblems: Set<string>;

    /**
     * The GAT sector's working copy.
     */
    private readonly gat: SectorCopy;

    /**
     * The HIT sector's working copy.
     */
    private readonly hit: SectorCopy;

    /**
     * The working copy of the system information sector (cylinder 0, sector 2), made the first time
     * {@link setDiskInfo} changes an AUTO command that TRSDOS 6 keeps there.
     */
    private sysInfo: SectorCopy | undefined = undefined;

    /**
     * What the disk's name, date, master password and AUTO command must read as after {@link setDiskInfo}
     * has changed them, or undefined if it hasn't.
     */
    private expectedDiskInfo: TrsdosDiskInfo | undefined = undefined;

    /**
     * The working copies of the directory sectors we've changed, by position key.
     */
    private readonly dirSectors = new Map<string, SectorCopy>();

    /**
     * The primary entries that have been deleted.
     */
    private readonly deleted = new Set<TrsdosDirEntry>();

    /**
     * The new name of each primary entry that {@link renameFile} has renamed, with a slash before any
     * extension, such as "HELLO/BAS". Use {@link currentName} to read a name.
     */
    private readonly renamed = new Map<TrsdosDirEntry, string>();

    /**
     * What each primary entry that {@link setAttributes} has changed must read as afterwards.
     */
    private readonly attributeExpectations = new Map<TrsdosDirEntry, AttributeExpectation>();

    /**
     * The rules the disk is written under, which decide what the DOS puts in a new directory entry
     * and which slots are reserved.
     */
    private readonly ruleSet: TrsdosRuleSet;

    /**
     * Whether each granule is free to be given to a new file, by linear index (lump*granulesPerLump +
     * granule), as of the changes so far: the granules that deleting files freed are free, and those
     * that adding files took are not. A granule that the image doesn't fully hold is never free (see
     * {@link canAllocate}).
     */
    private readonly freeGranules: boolean[];

    /**
     * The GAT sector's bytes as they were on the disk, for {@link isNeverAllocated}, which the constructor
     * needs before {@link gat} is read. NEWDOS/80's granule existence table is in it, and nothing changes that
     * table.
     */
    private readonly originalGatBytes: Uint8Array;

    /**
     * The disk's cylinders by its DOS's own records ({@link findTrsdosProvenCylinderCount}), past which no
     * granule is given to a file, or undefined where they prove no size (and on hard disk partitions).
     */
    private readonly provenCylinderCount: number | undefined;

    /**
     * Under NEWDOS/80's rules, the number of lumps the DOS allocates ({@link newdos80DosLumpCount}), worked out
     * once since it reads the PDRIVE table. The layout's lump count under other rules.
     */
    private readonly dosLumpCount: number;

    /**
     * Under NEWDOS/80's rules, the written bit that the disk's DOS sets in byte 1 of every file it writes: 0x20 for
     * version 2, but nothing for version 1.0, whose files have byte 1 = 0 ({@link newdos80IsVersion1}). 0 under other
     * rules.
     */
    private readonly newdos80WrittenBit: number;

    /**
     * The files that {@link addFile} has added.
     */
    private readonly added: AddedFile[] = [];

    /**
     * The data sectors of the added files, waiting to be written by {@link flush}.
     */
    private readonly pendingSectors: PendingSector[] = [];

    /**
     * What a repair promised, or undefined if {@link repair} hasn't been called.
     */
    private repairExpectation: RepairExpectation | undefined = undefined;

    /**
     * Whether {@link flush} has succeeded.
     */
    private flushed = false;

    /**
     * Read the disk's GAT, HIT and directory into memory, and each file's contents and the disk's
     * problems for the final comparison.
     *
     * @param trsdos the file system, whose disk must be a {@link SectorOverlay}.
     * @param ruleSet the rules the disk is written under, from the write gate. Each rule set goes with its own
     * DOS's layout and no other (see {@link trsdosRuleSetLayout}).
     * @throws TrsdosWriteError if the disk isn't an overlay, the rules don't fit the layout, or the GAT or
     * HIT can't be read.
     */
    constructor(trsdos: Trsdos, ruleSet: TrsdosRuleSet) {
        if (!(trsdos.disk instanceof SectorOverlay)) {
            throw new TrsdosWriteError("The disk must be a SectorOverlay to be written");
        }
        const rulesFitLayout = trsdosRuleSetLayout(ruleSet) === trsdos.version;
        if (!rulesFitLayout) {
            throw new TrsdosWriteError(`${trsdosRuleSetToString(ruleSet)} rules don't fit a disk in the ` +
                `${layoutName(trsdos.version)} layout`);
        }
        this.trsdos = trsdos;
        this.overlay = trsdos.disk;
        this.ruleSet = ruleSet;

        this.directory = trsdos.getDirectory();
        for (const slot of this.directory.slots) {
            this.slotsByEntry.set(slot.dirEntry, slot);
        }

        const granuleMap = TrsdosGranuleMap.make(trsdos, this.directory.files, this.ruleSet);
        if (typeof granuleMap === "string") {
            throw new TrsdosWriteError(granuleMap);
        }
        this.granuleMap = granuleMap;
        this.originalGatBytes = trsdos.disk.readSector(trsdos.getGatPosition())?.data ?? new Uint8Array(0);
        this.dosLumpCount = ruleSet === TrsdosRuleSet.NEWDOS_80 ? newdos80DosLumpCount(trsdos) : trsdos.lumpCount;
        this.newdos80WrittenBit = ruleSet === TrsdosRuleSet.NEWDOS_80 && !newdos80IsVersion1(trsdos) ?
            NEWDOS80_BYTE1_WRITTEN : 0;
        this.provenCylinderCount = findTrsdosProvenCylinderCount(trsdos, granuleMap);
        this.freeGranules = freeGranuleFlags(granuleMap).map((free, index) => free && this.canAllocate(index));

        this.gat = this.copySector(trsdos.getGatPosition(), "GAT");
        this.hit = this.copySector(trsdos.getHitPosition(), "HIT");

        for (const dirEntry of this.directory.files) {
            this.originalContents.set(dirEntry, trsdos.readFile(dirEntry));
        }
        this.originalProblems = TrsdosWriter.problemKeys(trsdos);
    }

    /**
     * The files in the writer's directory that it hasn't deleted: the primary entries, including system
     * files, in directory order.
     */
    public getFiles(): TrsdosDirEntry[] {
        return this.directory.files.filter(dirEntry => !this.deleted.has(dirEntry));
    }

    /**
     * Find a file by name in the writer's directory, ignoring files it has deleted and using the
     * new names of files it has renamed.
     *
     * @param name the name with a slash before the extension, as {@link TrsdosDirEntry.getFilename}
     * gives it, such as "HELLO/BAS". The case doesn't matter.
     * @return the file's primary entry, or undefined if there's no such file.
     */
    public findFile(name: string): TrsdosDirEntry | undefined {
        const upperName = name.toUpperCase();
        return this.directory.files.find(dirEntry =>
            !this.deleted.has(dirEntry) && this.currentName(dirEntry).toUpperCase() === upperName);
    }

    /**
     * A file's name as of the changes so far: the name {@link renameFile} gave it if it has one,
     * otherwise the name it had on the disk. Everything that compares names goes through this.
     *
     * @param dirEntry the file's primary entry.
     * @return the name with a slash before any extension, such as "HELLO/BAS".
     */
    private currentName(dirEntry: TrsdosDirEntry): string {
        return this.renamed.get(dirEntry) ?? dirEntry.getFilename("/");
    }

    /**
     * Add a file: choose its granules and a directory slot, and fill in a primary directory entry,
     * the HIT byte and the GAT bits, the way the DOS's own rules would (see {@link TrsdosRuleSet}).
     * The file's data reaches the overlay at {@link flush}, with the rest. A file in a granule
     * freed by {@link deleteFile} reuses it. If this throws, the writer is as it was before the call.
     *
     * The 2.3 family's layouts and TRSDOS 1.3's are supported. In the 2.3 family a file with more than four extents
     * gets extended directory entries (FXDEs), each holding four more, chained from the primary entry. TRSDOS 1.3 has
     * no extended entries, so a file there is limited to the 13 extents of its one entry, and free space that is too
     * fragmented to hold the file in 13 is refused.
     *
     * @param filename the file's name, which must not be on the disk already (case doesn't matter).
     * @param contents the file's bytes, which are stored as they are.
     * @param options the attributes and date.
     * @return what was added, and a warning if something asked for couldn't be done.
     * @throws TrsdosWriteError if the file can't be added.
     */
    public addFile(filename: TrsdosFilename, contents: Uint8Array, options: TrsdosAddOptions = {}): TrsdosAddResult {
        this.checkNotFlushed();
        const name = trsdosFilenameToString(filename);
        const rawFilename = trsdosFilenameToRaw(filename);
        this.checkFilesWritable("Adding files");

        const upperName = name.toUpperCase();
        const alreadyOnDisk = this.getFiles().some(dirEntry => this.currentName(dirEntry).toUpperCase() === upperName) ||
            this.added.some(addedFile => addedFile.name.toUpperCase() === upperName);
        if (alreadyOnDisk) {
            throw new TrsdosWriteError(`${name} is already on the disk`);
        }

        // The attributes and the date, by the DOS's rules.
        const attributes = this.attributesForAdd(options);
        return this.placeFile(name, rawFilename, contents, attributes, undefined);
    }

    /**
     * Replace a file that's on the disk with new contents, under the same name. The new contents get new
     * granules first, and only then are the old file's granules freed, so that the new copy never lands
     * on the old copy's sectors (see "Writing a file safely" in FLOPPY_WRITING.md, the rule that matters
     * for any commit order that writes in place). Then the old entries are deleted and the new ones
     * added, as {@link deleteFile} and {@link addFile} would, by the same code.
     *
     * The new copy keeps the old entry's attributes: the system and invisible flags, the protection
     * level, both passwords, the logical record length, and the date (and time stamp), except as
     * the options say. It also keeps the old directory slot, as the DOS does when it rewrites a file:
     * the new primary entry goes in the old primary entry's slot, and the extended entries, if the new
     * copy needs any, go in the old extended entries' slots first and then in the lowest free ones. On the
     * LDOS line the modified-since-backup bit is set, as it is for any file the DOS writes.
     *
     * If the new copy doesn't fit in the free space without the old copy's granules (and only then), it is
     * written into the old copy's space after that is freed, and the result's warning says so: the DOS
     * itself would have run out of room, and a write interrupted at the wrong moment would lose both
     * copies. Nothing is lost here, since nothing reaches the disk until {@link flush}. If this throws, the
     * writer is as it was before the call.
     *
     * The 2.3 family's layouts and TRSDOS 1.3's are supported. BOOT/SYS and DIR/SYS can't be replaced. The file is
     * given as its primary entry from the writer's directory, so a file added in this writer can't be replaced.
     * After the call, {@link findFile} no longer finds the file, as with {@link deleteFile}, but
     * {@link addFile} refuses its name, and {@link renameFile} refuses to take it.
     *
     * @param dirEntry the file's primary entry, from {@link findFile} or the writer's directory.
     * @param contents the new bytes, which are stored as they are.
     * @param options the attributes and date to change; an undefined field keeps the old file's, unlike
     * {@link addFile}, where it means "no".
     * @return what was written, under the old file's current name (a rename counts), and a warning if
     * something asked for couldn't be done or the fallback was needed.
     * @throws TrsdosWriteError if the file can't be replaced.
     */
    public replaceFile(dirEntry: TrsdosDirEntry, contents: Uint8Array, options: TrsdosAddOptions = {}): TrsdosAddResult {
        this.checkNotFlushed();
        const name = this.currentName(dirEntry);
        if (!this.directory.files.includes(dirEntry)) {
            throw new TrsdosWriteError(`${name} isn't a file in this directory`);
        }
        if (this.deleted.has(dirEntry)) {
            throw new TrsdosWriteError(`${name} has been deleted`);
        }
        if (!this.slotsByEntry.has(dirEntry)) {
            throw new TrsdosWriteError(`${name} is a system file that this DOS doesn't list in its directory, ` +
                `so it can't be replaced`);
        }
        if (this.isProtectedEntry(dirEntry)) {
            throw new TrsdosWriteError(`${name} can't be replaced: the DOS needs it where it is`);
        }
        this.checkFilesWritable("Replacing files");

        // The old entry's bytes as they are now, which include any renaming or attribute change made
        // in this writer, so the name comes from there.
        const slot = this.slotsByEntry.get(dirEntry);
        if (slot === undefined) {
            throw new TrsdosWriteError(`${name} has a directory entry that can't be found`);
        }
        const {sectorPosition, offset} = this.trsdos.getDirEntryLocation(slot.hitIndex);
        const oldBytes = this.getDirSectorCopy(sectorPosition).bytes.slice(offset, offset + this.trsdos.dirEntryLength);
        const rawFilename = String.fromCharCode(...oldBytes.subarray(NAME_OFFSET, NAME_OFFSET + 11));

        const attributes = this.attributesForReplace(name, oldBytes, slot, options);
        return this.placeFile(name, rawFilename, contents, attributes, dirEntry);
    }

    /**
     * Throw if this disk's layout isn't one that files can be written to.
     *
     * @param activity what the caller wants to do, capitalized and in the plural, such as "Adding files",
     * which begins the message.
     * @throws TrsdosWriteError if the DOS version or the sector size isn't supported.
     */
    private checkFilesWritable(activity: string): void {
        const trsdos = this.trsdos;
        switch (trsdos.version) {
            case TrsdosVersion.V2_3:
            case TrsdosVersion.V1_3:
            case TrsdosVersion.V2_7:
                break;

            default:
                assertNever(trsdos.version);
        }
        if (trsdos.geometry.modalDataSectorSize !== SECTOR_SIZE) {
            throw new TrsdosWriteError(`${activity} isn't supported on disks with ${trsdos.geometry.modalDataSectorSize}-byte sectors`);
        }
    }

    /**
     * The hash that a directory entry holds for a blank password, which differs between the layouts: TRSDOS 1.3
     * and TRSDOS 2.7 each hash with their own algorithm. See "Password hashes" in FLOPPY_FORMATS.md.
     */
    private blankPasswordHash(): number {
        return trsdosBlankPasswordHash(this.trsdos.version);
    }

    /**
     * The most extents that a primary directory entry holds in this layout.
     */
    private extentsPerEntry(): number {
        switch (this.trsdos.version) {
            case TrsdosVersion.V2_3:
            case TrsdosVersion.V2_7:
                return EXTENTS_PER_ENTRY;

            case TrsdosVersion.V1_3:
                return TRSDOS_13_EXTENTS_PER_ENTRY;

            default:
                assertNever(this.trsdos.version);
        }
    }

    /**
     * The most extents that a file can have in this layout: unlimited in the 2.3 family as far as the allocator is
     * concerned (extended entries hold the extents past the first entry's, and the directory slots decide whether they
     * fit), and what the one entry holds in TRSDOS 1.3, which has no extended entries.
     */
    private maxExtentsPerFile(): number {
        switch (this.trsdos.version) {
            case TrsdosVersion.V2_3:
            case TrsdosVersion.V2_7:
                return Infinity;

            case TrsdosVersion.V1_3:
                return TRSDOS_13_EXTENTS_PER_ENTRY;

            default:
                assertNever(this.trsdos.version);
        }
    }

    /**
     * The value for a directory entry's sector count (bytes 20 and 21) for a file of this size. It follows
     * how the decoded disk counts a partial last sector (see {@link trsdosCountsLastSector}), not the rule
     * set, so that the file reads back at the size we wrote.
     */
    private sectorCountField(size: number): number {
        const countsLastSector = trsdosCountsLastSector(this.trsdos.version, this.trsdos.lastSectorIsCounted);
        return countsLastSector ? Math.ceil(size/SECTOR_SIZE) : Math.floor(size/SECTOR_SIZE);
    }

    /**
     * Build the bytes of a file's primary directory entry in this layout. The size rule is the disk's (see
     * {@link sectorCountField}): the 2.3 family counts a partly filled last sector in the entry's sector count, while
     * TRSDOS 1.3, 2.7, and 2.3B count only full sectors and add the end-of-file offset to them (see "File sizes" and
     * "TRSDOS 2.3B" in FLOPPY_FORMATS.md). TRSDOS 2.7's entry
     * is the 2.3 family's, except that it keeps 1.3's size rule, its dates and its granule counts (stored as they
     * are, not less one); see "Which DOSes share a layout" in FLOPPY_FORMATS.md.
     *
     * @param rawFilename the name as it's stored, 11 characters.
     * @param size the file's size in bytes.
     * @param attributes the new entry's attributes.
     * @param extents the extents that go in this entry.
     * @param nextDec the DEC of the file's next entry, or undefined if it has none (always so in TRSDOS 1.3).
     */
    private encodePrimaryEntry(rawFilename: string, size: number, attributes: NewEntryAttributes,
                               extents: AllocatedExtent[], nextDec: number | undefined): Uint8Array {

        switch (this.trsdos.version) {
            case TrsdosVersion.V2_3:
                return encodeTrsdos23DirEntry({
                    flags: attributes.flags,
                    byte1: attributes.byte1,
                    byte2: attributes.byte2,
                    eofOffset: size % SECTOR_SIZE,
                    lrl: attributes.lrl,
                    rawFilename,
                    updatePassword: attributes.updatePassword,
                    accessPassword: attributes.accessPassword,
                    timeStamp: attributes.timeStamp,
                    sectorCount: this.sectorCountField(size),
                    extents,
                    nextDec,
                    granuleCountBasis: 1,
                });

            case TrsdosVersion.V1_3:
                return encodeTrsdos13DirEntry({
                    flags: attributes.flags,
                    month: attributes.byte1,
                    year: attributes.byte2,
                    eofOffset: size % SECTOR_SIZE,
                    lrl: attributes.lrl,
                    rawFilename,
                    updatePassword: attributes.updatePassword,
                    accessPassword: attributes.accessPassword,
                    sectorCount: this.sectorCountField(size),
                    extents,
                });

            case TrsdosVersion.V2_7:
                return encodeTrsdos23DirEntry({
                    flags: attributes.flags,
                    byte1: attributes.byte1,
                    byte2: attributes.byte2,
                    eofOffset: size % SECTOR_SIZE,
                    lrl: attributes.lrl,
                    rawFilename,
                    updatePassword: attributes.updatePassword,
                    accessPassword: attributes.accessPassword,
                    timeStamp: undefined,
                    sectorCount: this.sectorCountField(size),
                    extents,
                    nextDec,
                    granuleCountBasis: 0,
                });

            default:
                assertNever(this.trsdos.version);
        }
    }

    /**
     * The attributes of a file that's new to the disk: blank passwords, a zero record length, and
     * the flags and date that the options ask for.
     *
     * @param options what the caller asked for.
     * @throws TrsdosWriteError if the date can't be stored.
     */
    private attributesForAdd(options: TrsdosAddOptions): NewEntryAttributes {
        const datePart = this.makeDateFields(options.date);
        // MultiDOS 4.01 and later keep the password in bytes 1 and 2 (makeDateFields() puts the blank one there) and
        // the date and time in bytes 16 to 19.
        const dateWords = this.ruleSet === TrsdosRuleSet.MULTIDOS_4 ? multidos4DateWords(options.date) : undefined;
        return {
            flags: FLAG_IN_USE | (options.system === true ? FLAG_SYSTEM : 0) |
                (options.invisible === true ? FLAG_INVISIBLE : 0),
            byte1: datePart.byte1,
            byte2: datePart.byte2,
            lrl: 0,
            updatePassword: dateWords?.bytes16And17 ?? this.blankPasswordHash(),
            accessPassword: dateWords?.bytes18And19 ?? this.blankPasswordHash(),
            timeStamp: datePart.timeStamp,
            warning: datePart.warning,
            expected: undefined,
        };
    }

    /**
     * The attributes of a file that replaces another: everything from the old entry's bytes, except
     * what the options change.
     *
     * - Flags: the old byte 0, with the in-use bit, and the system and invisible bits if the options give them.
     * - Passwords and record length: the old ones.
     * - Date: the old bytes 1 and 2 and the time stamp, except that on the LDOS line the modified bit is set. If
     *   the options give a date, the date is stored as {@link makeDateFields} says, keeping byte 1's created and
     *   open bits; with a time stamp it replaces a blank access password but not a real one.
     *
     * @param name the file's name, for messages.
     * @param oldBytes the old primary entry's bytes as the writer has them.
     * @param slot the old primary entry's slot.
     * @param options what the caller asked for.
     * @throws TrsdosWriteError if the old entry can't be read or the date can't be stored.
     */
    private attributesForReplace(name: string, oldBytes: Uint8Array, slot: TrsdosDirSlot,
                                 options: TrsdosAddOptions): NewEntryAttributes {

        const trsdos = this.trsdos;
        const current = decodeDirEntry(oldBytes, trsdos.geometry, trsdos.version, this.hit.bytes[slot.hitIndex],
            trsdos.dateForm);
        if (current === undefined || typeof current === "string") {
            throw new TrsdosWriteError(`${name} has a directory entry that can't be read`);
        }

        // Byte 0.
        let flags = oldBytes[0] | FLAG_IN_USE;
        if (options.system !== undefined) {
            flags = options.system ? flags | FLAG_SYSTEM : flags & ~FLAG_SYSTEM;
        }
        if (options.invisible !== undefined) {
            flags = options.invisible ? flags | FLAG_INVISIBLE : flags & ~FLAG_INVISIBLE;
        }
        const wasSystem = (oldBytes[0] & FLAG_SYSTEM) !== 0;
        const isSystem = (flags & FLAG_SYSTEM) !== 0;

        let byte1 = oldBytes[1];
        let byte2 = oldBytes[2];
        let timeStamp: Trsdos23TimeStamp | undefined = undefined;
        let warning: string | undefined = undefined;
        const expected: AttributeExpectation = {
            flags,
            updatePassword: current.updatePassword,
            accessPassword: current.accessPassword,
            date: {month: current.month, day: current.day, year: current.year, hour: current.hour, minute: current.minute},
        };
        let accessPassword = word(oldBytes[19], oldBytes[18]);

        switch (this.ruleSet) {
            case TrsdosRuleSet.TRSDOS_2:
            case TrsdosRuleSet.TRSDOS_2_3B:
                // No file dates: bytes 1 and 2 stay as they were, and a date is ignored, with a warning.
                warning = this.makeDateFields(options.date).warning;
                break;

            case TrsdosRuleSet.DOSPLUS:
                // As TRSDOS 2.x, except on DOSPLUS 3.5, which has dates. Without a date in the options, the old date
                // stays, and either way so do the bits above the month.
                if (options.date !== undefined) {
                    const date = options.date;
                    const datePart = this.makeDateFields(date);
                    warning = datePart.warning;
                    if (warning === undefined) {
                        byte1 = (oldBytes[1] & BYTE1_KEPT_BITS) | datePart.byte1;
                        byte2 = datePart.byte2;
                        expected.date = {
                            month: date.getMonth() + 1,
                            day: date.getDate(),
                            year: date.getFullYear(),
                            hour: undefined,
                            minute: undefined,
                        };
                    }
                }
                break;

            case TrsdosRuleSet.NEWDOS_80:
                // No file dates either, but version 2 sets the written bit on any file it writes, and bits 7 and
                // 6 stay as they were.
                warning = this.makeDateFields(options.date).warning;
                byte1 |= this.newdos80WrittenBit;
                break;

            case TrsdosRuleSet.MULTIDOS:
            case TrsdosRuleSet.MULTIDOS_2_10:
            case TrsdosRuleSet.MULTIDOS_4:
                // Bytes 1 and 2 and 16 to 19 stay as they were. A file that a later MultiDOS wrote keeps its
                // access password in bytes 1 and 2 and its date in 16 to 19, which can't be told from a 1.x
                // entry, so a date isn't stored over them. (Each release's COPY keeps a file's entry bytes, so
                // any of the three forms can be on any MultiDOS disk.)
                if (options.date !== undefined) {
                    warning = "The date of a file that replaces another isn't changed on MultiDOS disks, " +
                        "so the date was ignored";
                }
                break;

            case TrsdosRuleSet.LDOS_5:
            case TrsdosRuleSet.DOSPLUS_IV:
            case TrsdosRuleSet.TRSDOS_6:
                // The DOS sets this bit on any file it writes.
                byte1 |= BYTE1_MODIFIED;
                if (options.date !== undefined) {
                    const date = options.date;
                    const datePart = this.makeDateFields(date);
                    if (trsdos.hasTimeStamps) {
                        if (isSystem) {
                            throw new TrsdosWriteError(`Can't set the date of ${name}: system files have no dates on this disk`);
                        }
                        if (datePart.timeStamp !== undefined) {
                            accessPassword = TrsdosWriter.checkTimeStamp(name, current, datePart.timeStamp);
                            timeStamp = datePart.timeStamp;
                            expected.accessPassword = undefined;
                        }
                    }
                    byte1 = (oldBytes[1] & BYTE1_KEPT_BITS) | (datePart.byte1 & ~BYTE1_KEPT_BITS & 0xFF) | BYTE1_MODIFIED;
                    byte2 = datePart.byte2;
                    expected.date = {
                        month: date.getMonth() + 1,
                        day: date.getDate(),
                        year: date.getFullYear(),
                        hour: datePart.timeStamp === undefined ? undefined : date.getHours(),
                        minute: datePart.timeStamp === undefined ? undefined : date.getMinutes(),
                    };
                }
                break;

            case TrsdosRuleSet.TRSDOS_1_3:
            case TrsdosRuleSet.TRSDOS_2_7:
                // The month is the low nibble of byte 1 and the year minus 1900 is byte 2. Without a date in the
                // options, the old date stays.
                if (options.date !== undefined) {
                    const date = options.date;
                    const datePart = this.makeDateFields(date);
                    byte1 = (oldBytes[1] & BYTE1_13_KEPT_BITS) | datePart.byte1;
                    byte2 = datePart.byte2;
                    expected.date = {
                        month: date.getMonth() + 1,
                        day: 0,
                        year: date.getFullYear(),
                        hour: undefined,
                        minute: undefined,
                    };
                }
                break;

            default:
                assertNever(this.ruleSet);
        }
        if (trsdos.hasTimeStamps && isSystem !== wasSystem) {
            // The decoder reads bytes 18-19 and the year differently for system files, so we
            // can't say what it will make of them.
            expected.accessPassword = null;
            expected.date = null;
        }

        return {
            flags,
            byte1,
            byte2,
            lrl: oldBytes[4],
            updatePassword: word(oldBytes[17], oldBytes[16]),
            accessPassword,
            timeStamp,
            warning,
            expected,
        };
    }

    /**
     * Check that a time stamp can replace the access password bytes of an entry.
     *
     * @param name the file's name, for messages.
     * @param current the entry as it reads now.
     * @param timeStamp the time stamp to store.
     * @return the time stamp as a 16-bit word.
     * @throws TrsdosWriteError if the entry has a real access password there, or the stamp would read as a blank one.
     */
    private static checkTimeStamp(name: string, current: TrsdosDirEntry, timeStamp: Trsdos23TimeStamp): number {
        if (current.accessPassword !== undefined && current.accessPassword !== TRSDOS_BLANK_PASSWORD_HASH) {
            throw new TrsdosWriteError(`Can't set the date of ${name}: its access password bytes hold ` +
                `something other than a time stamp, which the time stamp would replace`);
        }
        const stamp = trsdos23TimeStampToWord(timeStamp);
        if (stamp === TRSDOS_BLANK_PASSWORD_HASH) {
            throw new TrsdosWriteError(`Can't set the date of ${name} to that time: its time stamp ` +
                `would read as a blank access password`);
        }
        return stamp;
    }

    /**
     * Write a new file into the working copies: choose its granules and directory slots, and fill in its
     * entries, the HIT bytes and the GAT bits. This is the common part of {@link addFile} and
     * {@link replaceFile}; everything is checked before anything changes, so a throw leaves the writer as it was.
     *
     * @param name the file's name with a slash before any extension.
     * @param rawFilename the name as it's stored, 11 characters.
     * @param contents the file's bytes.
     * @param attributes the new entry's attributes.
     * @param replacing the primary entry of the file being replaced, or undefined if the file is new. Its
     * granules are only taken if the new file doesn't fit without them, and its entries are deleted, with
     * their slots reused.
     * @return what was written.
     * @throws TrsdosWriteError if the file can't be written.
     */
    private placeFile(name: string, rawFilename: string, contents: Uint8Array, attributes: NewEntryAttributes,
                      replacing: TrsdosDirEntry | undefined): TrsdosAddResult {

        const trsdos = this.trsdos;
        const verb = replacing === undefined ? "add" : "replace";
        const warnings: string[] = attributes.warning === undefined ? [] : [attributes.warning];

        // Granules.
        const size = contents.length;
        const sectorCount = Math.ceil(size/SECTOR_SIZE);
        if (sectorCount > 0xFFFF) {
            throw new TrsdosWriteError(`${name} is too big: a file can have at most 65,535 sectors`);
        }
        const neededGranules = Math.ceil(sectorCount/trsdos.sectorsPerGranule);
        // In the 2.3 family, ask for any number of extents: the directory slots below decide whether they fit
        // (extended entries hold more), and the allocator's choice doesn't depend on the limit. TRSDOS 1.3 has no
        // extended entries, so the one entry's 13 extents are all there are.
        const maxExtents = this.maxExtentsPerFile();
        let extents = allocateGranules(this.freeGranules, trsdos.granulesPerLump, neededGranules,
            maxGranulesPerExtent(trsdos.version), maxExtents);
        if (typeof extents === "string" && replacing !== undefined) {
            // It doesn't fit beside the old copy. Try again with the old copy's granules free.
            const freeWithoutOld = this.freeGranules.slice();
            for (const index of this.releasableGranules(replacing)) {
                freeWithoutOld[index] = true;
            }
            extents = allocateGranules(freeWithoutOld, trsdos.granulesPerLump, neededGranules,
                maxGranulesPerExtent(trsdos.version), maxExtents);
            if (typeof extents !== "string") {
                warnings.push(`${name} didn't fit beside its old copy, so the new copy was written over the old ` +
                    `copy's space`);
            }
        }
        if (typeof extents === "string") {
            // Fragmentation can also stop it, so say it's out of space only if the granules are too few.
            const available = this.freeGranules.slice();
            if (replacing !== undefined) {
                for (const index of this.releasableGranules(replacing)) {
                    available[index] = true;
                }
            }
            const freeCount = available.filter(free => free).length;
            const kind = freeCount < neededGranules ? TrsdosWriteErrorKind.NO_SPACE : TrsdosWriteErrorKind.OTHER;
            throw new TrsdosWriteError(`Can't ${verb} ${name}: ${extents.charAt(0).toLowerCase()}${extents.substring(1)}`,
                kind);
        }
        const maxLump = this.ruleSet === TrsdosRuleSet.NEWDOS_80 ? NEWDOS80_MAX_EXTENT_LUMP : 0xFD;
        if (extents.some(extent => extent.lump > maxLump)) {
            throw new TrsdosWriteError(`Can't ${verb} ${name}: it would need a lump that a directory entry can't hold`);
        }
        // The directory slots: one for the primary entry, and one for each extended entry (FXDE) that
        // holds the extents past the first four. Asking for them all at once reports a full directory
        // before anything changes.
        const extentGroups: AllocatedExtent[][] = [];
        const extentsPerEntry = this.extentsPerEntry();
        for (let i = 0; i < Math.max(extents.length, 1); i += extentsPerEntry) {
            extentGroups.push(extents.slice(i, i + extentsPerEntry));
        }
        const extendedEntriesUnsupported = this.extendedEntriesUnsupported();
        if (extentGroups.length > 1 && extendedEntriesUnsupported !== undefined) {
            throw new TrsdosWriteError(`Can't ${verb} ${name}: the free space is fragmented, so it needs ` +
                `${extents.length} extents, and ${extendedEntriesUnsupported}`);
        }

        // A replacement takes its old entries' slots first, in the chain's order, and the lowest free
        // slots for any entries past those.
        const oldChain = replacing === undefined ? [] : TrsdosWriter.entryChain(replacing);
        const oldSlots: TrsdosDirSlot[] = [];
        for (const entry of oldChain) {
            const slot = this.slotsByEntry.get(entry);
            if (slot === undefined) {
                throw new TrsdosWriteError(`${name} has a directory entry that can't be found`);
            }
            oldSlots.push(slot);
        }
        // On a hard disk partition, a file's FXDEs must be in the same directory sector as its primary
        // entry: LS-DOS's DIR hangs otherwise, even on the entries that LS-DOS itself writes (see "Writing
        // to partitions" in FLOPPY_FORMATS.md). So all of a multi-entry file's slots are chosen together in
        // one sector, with the replaced file's old slots counted as free. NEWDOS/80 reads them anywhere.
        const mustShareSector = this.overlay.base instanceof HardDiskPartition && extentGroups.length > 1 &&
            this.ruleSet !== TrsdosRuleSet.NEWDOS_80;
        const reusedDecs = mustShareSector ? [] : oldSlots.slice(0, extentGroups.length).map(slot => slot.hitIndex);
        const decs = [...reusedDecs];
        // The DOS finds its own files by where they are in the directory, so one of those goes there if it's free.
        if (replacing === undefined && !mustShareSector && (attributes.flags & FLAG_SYSTEM) !== 0) {
            const systemSlot = systemFileSlot(trsdos, this.ruleSet, rawFilename);
            if (systemSlot !== undefined && this.hit.bytes[systemSlot] === 0) {
                decs.push(systemSlot);
            }
        }
        const moreEntriesNeeded = extentGroups.length - decs.length;
        if (mustShareSector) {
            const hitWithoutOld = new Uint8Array(this.hit.bytes);
            for (const slot of oldSlots) {
                hitWithoutOld[slot.hitIndex] = 0;
            }
            const sameSectorDecs = chooseDirSlots(trsdos, this.ruleSet, hitWithoutOld, extentGroups.length, true);
            if (typeof sameSectorDecs === "string") {
                throw new TrsdosWriteError(`Can't ${verb} ${name}: it needs ${extents.length} extents (a run of up to ` +
                    `32 granules is one), so ${extentGroups.length} directory entries, and on a hard disk they must be ` +
                    `in one directory sector because LS-DOS's DIR fails otherwise. The directory is too fragmented ` +
                    `for a file this size: ${sameSectorDecs.charAt(0).toLowerCase()}${sameSectorDecs.substring(1)}`);
            }
            decs.push(...sameSectorDecs);
        } else if (moreEntriesNeeded > 0) {
            // A new primary entry may go where its hash says (NEWDOS/80); a replaced file keeps its old slot.
            const primaryHash = decs.length === 0 ? hashForFilename(rawFilename) : undefined;
            const moreDecs = chooseDirSlots(trsdos, this.ruleSet, this.hit.bytes, moreEntriesNeeded, false, primaryHash);
            if (typeof moreDecs === "string") {
                const reason = `${moreDecs.charAt(0).toLowerCase()}${moreDecs.substring(1)}`;
                const fragmentation = extentGroups.length > 1 ?
                    `the free space is fragmented, so it needs ${extents.length} extents; ` : "";
                // The slots can be in any sector, so if the HIT can be read, the directory is full.
                const hitReadable = typeof trsdos.getHitInfo() !== "string";
                throw new TrsdosWriteError(`Can't ${verb} ${name}: ${fragmentation}${reason}`,
                    hitReadable ? TrsdosWriteErrorKind.NO_SPACE : TrsdosWriteErrorKind.OTHER);
            }
            decs.push(...moreDecs);
        }
        const hash = hashForFilename(rawFilename);

        // The directory entries: the primary, then the chain of FXDEs. Each FXDE points back to the
        // entry before it, and each entry points ahead to the next.
        const entries = extentGroups.map((group, i) => {
            const nextDec = i + 1 < decs.length ? decs[i + 1] : undefined;
            if (i === 0) {
                return this.encodePrimaryEntry(rawFilename, size, attributes, group, nextDec);
            } else {
                return encodeTrsdos23ExtendedDirEntry({prevDec: decs[i - 1], extents: group, nextDec});
            }
        });

        // Everything has been checked; now change the working copies. A replaced file is deleted first, so that
        // its slots and granules are free, and the new file then takes what it chose (the granules were
        // chosen without regard to the old ones unless it had to).
        if (replacing !== undefined) {
            for (const slot of oldSlots) {
                this.clearDirEntry(slot);
            }
            this.releaseGranules(replacing);
            this.deleted.add(replacing);
        }

        entries.forEach((entryBytes, i) => {
            const {sectorPosition, offset} = trsdos.getDirEntryLocation(decs[i]);
            const dirCopy = this.getDirSectorCopy(sectorPosition);
            dirCopy.bytes.set(entryBytes, offset);
            dirCopy.dirty = true;

            // A new FXDE's HIT byte is its primary entry's hash (see "The HIT" in FLOPPY_FORMATS.md).
            this.hit.bytes[decs[i]] = hash;
        });
        this.hit.dirty = true;

        for (const extent of extents) {
            const start = extent.lump*trsdos.granulesPerLump + extent.granuleOffset;
            for (let index = start; index < start + extent.granuleCount; index++) {
                this.freeGranules[index] = false;
                this.gat.bytes[Math.floor(index/trsdos.granulesPerLump)] |= 1 << (index % trsdos.granulesPerLump);
            }
        }
        if (extents.length > 0) {
            this.gat.dirty = true;
        }

        const sectorPositions = trsdos.getExtentSectorPositions(extents);
        sectorPositions.forEach((position, i) => {
            const bytes = new Uint8Array(SECTOR_SIZE);
            bytes.set(contents.subarray(i*SECTOR_SIZE, (i + 1)*SECTOR_SIZE));
            this.pendingSectors.push({sectorPosition: position, bytes});
        });

        this.added.push({name, contents: new Uint8Array(contents), attributes: attributes.expected});
        return {name, size, warning: warnings.length === 0 ? undefined : warnings.join("; ")};
    }

    /**
     * Work out the date-related bytes of a new directory entry under the writer's rule set.
     *
     * @param date the date the caller wants stored, or undefined.
     * @return byte 1 and byte 2 of the entry, the time stamp if bytes 18-19 get one, and a warning if the
     * date can't be stored.
     * @throws TrsdosWriteError if the date can't be stored in this DOS's entries.
     */
    private makeDateFields(date: Date | undefined): {
        byte1: number, byte2: number, timeStamp: Trsdos23TimeStamp | undefined, warning: string | undefined,
    } {

        switch (this.ruleSet) {
            case TrsdosRuleSet.TRSDOS_2:
            case TrsdosRuleSet.TRSDOS_2_3B: {
                // TRSDOS 2.x has no file dates, so bytes 1 and 2 stay zero.
                const warning = date === undefined ? undefined :
                    `${noFileDatesReason(this.ruleSet)}, so the date was ignored`;
                return {byte1: 0, byte2: 0, timeStamp: undefined, warning};
            }

            case TrsdosRuleSet.DOSPLUS: {
                // DOSPLUS 3.5 keeps the month in byte 1, with no other bits set by its COPY, and the day and the year
                // since 1980 in byte 2, as the LDOS line does. With no date both are zero, as they always are in the
                // other releases, which have no dates. See "DOSPLUS file dates" in FLOPPY_FORMATS.md.
                if (date === undefined) {
                    return {byte1: 0, byte2: 0, timeStamp: undefined, warning: undefined};
                }
                if (trsdosFileDateYears(this.trsdos, this.ruleSet) === undefined) {
                    const warning = `${noFileDatesReason(this.ruleSet)}, so the date was ignored`;
                    return {byte1: 0, byte2: 0, timeStamp: undefined, warning};
                }
                const year = this.checkDateYear(date);
                const byte2 = (date.getDate() << 3) | ((year - FIRST_YEAR) & 0x07);
                return {byte1: date.getMonth() + 1, byte2, timeStamp: undefined, warning: undefined};
            }

            case TrsdosRuleSet.NEWDOS_80: {
                // NEWDOS/80 has no file dates: byte 1 holds flags, and version 2 sets the written bit on a new
                // file (version 1.0 leaves the byte 0). Byte 2 is reserved and zero.
                const warning = date === undefined ? undefined :
                    `${noFileDatesReason(this.ruleSet)}, so the date was ignored`;
                return {byte1: this.newdos80WrittenBit, byte2: 0, timeStamp: undefined, warning};
            }

            case TrsdosRuleSet.MULTIDOS: {
                // MultiDOS 1.x and 2.00 keep the month in the low nibble of byte 1, whose other bits are zero on
                // nearly every file, and the day and the year since 1980 in byte 2, as the LDOS line does. With no
                // date both are zero. See "Writing MultiDOS" in FLOPPY_FORMATS.md.
                if (date === undefined) {
                    return {byte1: 0, byte2: 0, timeStamp: undefined, warning: undefined};
                }
                const year = this.checkDateYear(date);
                const byte2 = (date.getDate() << 3) | ((year - FIRST_YEAR) & 0x07);
                return {byte1: date.getMonth() + 1, byte2, timeStamp: undefined, warning: undefined};
            }

            case TrsdosRuleSet.MULTIDOS_2_10: {
                // As 2.00 in bytes 1 and 2, and LDOS 5.3's time stamp in bytes 18 and 19 (hour, minute, year since
                // 1980), which is what 2.10's own SAVE writes, with no bits set in byte 1 beside the month.
                // With no date, all four bytes are zero, so the DOS doesn't read the blank password hash as a time.
                if (date === undefined) {
                    return {byte1: 0, byte2: 0, timeStamp: {hour: 0, minute: 0, year: FIRST_YEAR}, warning: undefined};
                }
                const year = this.checkDateYear(date);
                const byte2 = (date.getDate() << 3) | ((year - FIRST_YEAR) & 0x07);
                const timeStamp = {hour: date.getHours(), minute: date.getMinutes(), year};
                return {byte1: date.getMonth() + 1, byte2, timeStamp, warning: undefined};
            }

            case TrsdosRuleSet.MULTIDOS_4: {
                // Bytes 1 and 2 hold the password, blank on a new file; attributesForAdd() puts the date in bytes
                // 16 to 19 (see multidos4DateWords()).
                if (date !== undefined) {
                    this.checkDateYear(date);
                }
                const blank = this.blankPasswordHash();
                return {byte1: blank & 0xFF, byte2: blank >> 8, timeStamp: undefined, warning: undefined};
            }

            case TrsdosRuleSet.LDOS_5:
            case TrsdosRuleSet.DOSPLUS_IV:
            case TrsdosRuleSet.TRSDOS_6: {
                if (date === undefined) {
                    // No date: month 0 says the date was not set, and bit 4 says the system date wasn't
                    // maintained (LDOS 5.1 manual, PDF page 211).
                    return {byte1: BYTE1_MODIFIED | BYTE1_DATE_NOT_SET, byte2: 0, timeStamp: undefined, warning: undefined};
                }

                const year = this.checkDateYear(date);
                const hasTimeStamps = this.trsdos.hasTimeStamps;

                const byte1 = BYTE1_MODIFIED | (date.getMonth() + 1);
                const byte2 = (date.getDate() << 3) | ((year - FIRST_YEAR) & 0x07);
                const timeStamp = hasTimeStamps ?
                    {hour: date.getHours(), minute: date.getMinutes(), year} : undefined;
                return {byte1, byte2, timeStamp, warning: undefined};
            }

            case TrsdosRuleSet.TRSDOS_1_3:
            case TrsdosRuleSet.TRSDOS_2_7: {
                // The month is byte 1 and the year minus 1900 is byte 2, with no day. With no date both are zero.
                if (date === undefined) {
                    return {byte1: 0, byte2: 0, timeStamp: undefined, warning: undefined};
                }
                const year = this.checkDateYear(date);
                return {byte1: date.getMonth() + 1, byte2: year - 1900, timeStamp: undefined, warning: undefined};
            }

            default:
                assertNever(this.ruleSet);
        }
    }

    /**
     * Check that this DOS's directory entries can hold a date's year (see {@link trsdosFileDateYears}).
     *
     * @param date the date, on a DOS that stores file dates.
     * @return the date's year.
     * @throws TrsdosWriteError if the year doesn't fit.
     */
    private checkDateYear(date: Date): number {
        const years = trsdosFileDateYears(this.trsdos, this.ruleSet);
        if (years === undefined) {
            throw new Error(noFileDatesReason(this.ruleSet));
        }
        const year = date.getFullYear();
        if (Number.isNaN(year) || year < years.first || year > years.last) {
            throw new TrsdosWriteError(`${trsdosRuleSetToString(this.ruleSet)} disks can't store the year ` +
                `${Number.isNaN(year) ? "of that date" : year}; give a date from ${years.first} to ${years.last}, or none`);
        }
        return year;
    }

    /**
     * Whether this DOS's file dates are a month and a year with no day (TRSDOS 1.3 and 2.7), rather than the LDOS
     * line's full date. (The DOSes with no file dates don't get this far.)
     */
    private datesAreMonthAndYear(): boolean {
        switch (this.ruleSet) {
            case TrsdosRuleSet.TRSDOS_1_3:
            case TrsdosRuleSet.TRSDOS_2_7:
                return true;

            case TrsdosRuleSet.TRSDOS_2:
            case TrsdosRuleSet.TRSDOS_2_3B:
            case TrsdosRuleSet.LDOS_5:
            case TrsdosRuleSet.DOSPLUS_IV:
            case TrsdosRuleSet.TRSDOS_6:
            case TrsdosRuleSet.DOSPLUS:
            case TrsdosRuleSet.NEWDOS_80:
            case TrsdosRuleSet.MULTIDOS:
            case TrsdosRuleSet.MULTIDOS_2_10:
            case TrsdosRuleSet.MULTIDOS_4:
                return false;

            default:
                assertNever(this.ruleSet);
        }
    }

    /**
     * Why we don't write or rename files with extended directory entries (FXDEs) under this writer's rules, as the end
     * of a sentence, or undefined if we do. See {@link trsdosExtendedEntriesUnsupported}.
     */
    private extendedEntriesUnsupported(): string | undefined {
        return trsdosExtendedEntriesUnsupported(this.ruleSet);
    }

    /**
     * Whether an entry must stay as it is, because the DOS needs it where it is: BOOT/SYS and DIR/SYS, and under
     * MultiDOS's rules the NoDOS/Ind marker entry that its FORMAT writes, which isn't a user file (see
     * {@link MULTIDOS_MARKER_RAW_FILENAME}).
     */
    private isProtectedEntry(dirEntry: TrsdosDirEntry): boolean {
        return isTrsdosProtectedRawFilename(this.ruleSet, dirEntry.rawFilename);
    }

    /**
     * Delete a file: clear the in-use bit of its primary entry and of each extended entry, clear their
     * HIT bytes, and free the granules that only this file used. Whether the rest of each entry stays (so that an
     * undelete is possible) is the DOS's choice, which {@link clearDirEntry} follows. Nothing reaches the
     * overlay until {@link flush}.
     *
     * The 2.3 family's layouts, TRSDOS 1.3's and TRSDOS 2.7's are supported. BOOT/SYS and DIR/SYS can't be deleted,
     * and neither can TRSDOS 1.3's and 2.7's system files, which have no directory entries.
     *
     * @param dirEntry the file's primary entry, from {@link findFile} or the writer's directory.
     * @throws TrsdosWriteError if the file can't be deleted.
     */
    public deleteFile(dirEntry: TrsdosDirEntry): void {
        this.checkNotFlushed();
        const name = this.currentName(dirEntry);
        if (!this.directory.files.includes(dirEntry)) {
            throw new TrsdosWriteError(`${name} isn't a file in this directory`);
        }
        if (this.deleted.has(dirEntry)) {
            throw new TrsdosWriteError(`${name} has already been deleted`);
        }
        if (!this.slotsByEntry.has(dirEntry)) {
            throw new TrsdosWriteError(`${name} is a system file that this DOS doesn't list in its directory, ` +
                `so it can't be deleted`);
        }
        if (this.isProtectedEntry(dirEntry)) {
            throw new TrsdosWriteError(`${name} can't be deleted: the DOS needs it where it is`);
        }

        switch (this.trsdos.version) {
            case TrsdosVersion.V2_3:
            case TrsdosVersion.V1_3:
            case TrsdosVersion.V2_7:
                break;

            default:
                assertNever(this.trsdos.version);
        }

        // The primary entry and its chain of extended entries.
        const chain = TrsdosWriter.entryChain(dirEntry);
        for (const entry of chain) {
            const slot = this.slotsByEntry.get(entry);
            if (slot === undefined) {
                throw new TrsdosWriteError(`${name} has a directory entry that can't be found`);
            }
            this.clearDirEntry(slot);
        }

        this.releaseGranules(dirEntry);
        this.deleted.add(dirEntry);
    }

    /**
     * Why {@link restoreFile} would refuse a deleted file on account of the file and the directory as they are now
     * (see {@link whyDeletedFileCantBeRestored}), counting the files that this writer has deleted, renamed, added,
     * or restored. It doesn't look at the granules, which only {@link restoreFile} checks.
     *
     * @param deleted the deleted file, from {@link findTrsdosDeletedFiles}.
     * @return the reason, or undefined if the shared rule would take the file.
     */
    public whyFileCantBeRestored(deleted: TrsdosDeletedFile): string | undefined {
        const liveNames = new Set(this.getFiles().map(dirEntry => this.currentName(dirEntry).toUpperCase()));
        const damaged = deleted.contents.damage.hasReadProblems();
        return whyDeletedFileCantBeRestored(deleted, damaged, this.ruleSet, liveNames);
    }

    /**
     * Undelete a file, as TRSDOS 2.7/2.8's UNKILL does: set the in-use bit of its primary entry and of each
     * extended entry, put the name's hash back in their HIT bytes, and mark its granules used in the GAT.
     * Nothing reaches the overlay until {@link flush}. If this throws, the writer is as it was before the call.
     *
     * The file must come from {@link findTrsdosDeletedFiles} on this writer's {@link trsdos}, so that its entries
     * are this layout's. {@link whyDeletedFileCantBeRestored} decides whether it's restorable at all; beyond that
     * this refuses a file whose granules or directory slots something has taken in this writer (a file added or
     * restored since), and any of whose granules is locked out, is in the directory, or can't be allocated, in
     * every extent of its chain, since the DOS freed all of them when it killed the file.
     *
     * Every byte of the entries but byte 0 and the HIT byte stays as the KILL left it. Byte 0 gets its in-use
     * bit back, or, if it's 00 (TRSDOS 2.1's KILL, or a plain file's killed entry), 10h for a primary entry and 90h
     * for an extended one.
     *
     * Afterwards the file counts as live for this writer: {@link findFile} and {@link getFiles} include it (after
     * the files that were on the disk, and under the name its entry has), {@link addFile} can't take its granules or
     * slots, {@link deleteFile} can delete it, and {@link flush} checks that it reads as it did when it was deleted.
     *
     * @param deleted the deleted file, from {@link findTrsdosDeletedFiles}.
     * @throws TrsdosWriteError if the file can't be restored.
     */
    public restoreFile(deleted: TrsdosDeletedFile): void {
        this.checkNotFlushed();
        const trsdos = this.trsdos;
        const primary = deleted.dirEntry;
        const name = primary.getFilename("/");

        const refusal = this.whyFileCantBeRestored(deleted);
        if (refusal !== undefined) {
            throw new TrsdosWriteError(`Can't restore ${name}: ${refusal}`);
        }

        // The entries and their slots: the primary's, then those that its chain of links leads to.
        const chain = TrsdosWriter.entryChain(primary);
        const decs: number[] = [deleted.hitIndex];
        for (let i = 0; i + 1 < chain.length; i++) {
            const nextDec = chain[i].nextDec;
            if (nextDec === undefined) {
                throw new TrsdosWriteError(`Can't restore ${name}: its directory entries aren't linked`);
            }
            decs.push(nextDec);
        }
        const last = chain[chain.length - 1];
        if (last.nextDec !== undefined) {
            throw new TrsdosWriteError(`Can't restore ${name}: its chain of directory entries is broken`);
        }
        for (const dec of decs) {
            // A slot whose HIT byte isn't 0 now holds something else, such as a file added since.
            const taken = !trsdos.hitIgnored && this.hit.bytes[dec] !== 0;
            const live = this.directory.slots.some(slot => slot.hitIndex === dec);
            if (taken || live) {
                throw new TrsdosWriteError(`Can't restore ${name}: its directory slot ${dec} is in use`);
            }
        }

        // The granules of every extent, whatever the size needs, since the DOS freed them all.
        const granulesPerLump = trsdos.granulesPerLump;
        const granuleCount = trsdos.lumpCount*granulesPerLump;
        const indexes = new Set<number>();
        for (const extent of trsdos.getFileExtents(primary)) {
            const start = extent.cylinderNumber*granulesPerLump + extent.granuleOffset;
            const end = Math.min(start + extent.granuleCount, granuleCount);
            for (let index = start; index < end; index++) {
                indexes.add(index);
            }
        }
        for (const index of indexes) {
            const granule = this.granuleMap.granules[index];
            const liveOwner = granule.owners.find(owner => !this.deleted.has(owner));
            if (liveOwner !== undefined) {
                throw new TrsdosWriteError(`Can't restore ${name}: its granule ${index} belongs to ` +
                    `${this.currentName(liveOwner)}`);
            }
            if (granule.lockedOut || granule.inDirectory || granule.pastEnd) {
                throw new TrsdosWriteError(`Can't restore ${name}: its granule ${index} is ` +
                    `${granule.inDirectory ? "in the directory" : granule.lockedOut ? "locked out" : "past the disk's end"}`);
            }
            // A granule that the GAT marks used now, but that it didn't when the writer was made, was taken since.
            const gatUsedNow = (this.gat.bytes[Math.floor(index/granulesPerLump)] & (1 << (index % granulesPerLump))) !== 0;
            // The boot sector's granule is never given to a new file, but it can go back to a file that held it.
            const allocatable = this.canAllocate(index) || this.holdsBootSector(index);
            if (!allocatable || (gatUsedNow && !granule.gatUsed)) {
                throw new TrsdosWriteError(`Can't restore ${name}: its granule ${index} can't be given to a file`);
            }
        }

        // Everything has been checked; get the directory sectors (which can fail) before changing anything.
        const locations = decs.map(dec => trsdos.getDirEntryLocation(dec));
        const copies = locations.map(location => this.getDirSectorCopy(location.sectorPosition));

        const hash = hashForFilename(primary.rawFilename);
        decs.forEach((dec, i) => {
            const copy = copies[i];
            const offset = locations[i].offset;
            const oldByte = copy.bytes[offset];
            let newByte: number;
            if (oldByte === 0) {
                newByte = i === 0 ? FLAG_IN_USE : FLAG_IN_USE | FLAG_EXTENDED_ENTRY;
            } else {
                newByte = oldByte | FLAG_IN_USE;
            }
            if (newByte !== oldByte) {
                copy.bytes[offset] = newByte;
                copy.dirty = true;
            }
            this.hit.bytes[dec] = hash;
            this.hit.dirty = true;
        });

        for (const index of indexes) {
            const lump = Math.floor(index/granulesPerLump);
            this.gat.bytes[lump] |= 1 << (index % granulesPerLump);
            this.freeGranules[index] = false;
            this.granuleMap.granules[index].owners.push(primary);
        }
        this.gat.dirty = true;

        // From here on the file is one of the writer's own.
        chain.forEach((entry, i) => {
            const slot: TrsdosDirSlot = {dirEntry: entry, hitIndex: decs[i], hitByte: hash, nameWasBlank: false};
            this.directory.slots.push(slot);
            this.slotsByEntry.set(entry, slot);
        });
        this.directory.files.push(primary);
        this.originalContents.set(primary, trsdos.readFile(primary));
    }

    /**
     * Rename a file: write the new name into its primary entry and update the HIT byte of that entry
     * and of each extended entry, since the HIT byte is the hash of the name. Nothing else about the
     * file changes: not its granules, its dates or its attributes. Nothing reaches the overlay until
     * {@link flush}. If this throws, the writer is as it was before the call.
     *
     * The 2.3 family's layouts, TRSDOS 1.3's and TRSDOS 2.7's are supported. BOOT/SYS and DIR/SYS can't be renamed.
     * Renaming a file to its own name changes nothing. A file with extended entries can't be renamed under rules whose
     * extended entries we don't write (see {@link trsdosExtendedEntriesUnsupported}): TRSDOS 2.7's and MultiDOS's.
     *
     * @param dirEntry the file's primary entry, from {@link findFile} or the writer's directory.
     * @param newFilename the new name, which must not belong to another file (case doesn't matter).
     * @throws TrsdosWriteError if the file can't be renamed.
     */
    public renameFile(dirEntry: TrsdosDirEntry, newFilename: TrsdosFilename): void {
        this.checkNotFlushed();
        const name = this.currentName(dirEntry);
        const newName = trsdosFilenameToString(newFilename);
        if (!this.directory.files.includes(dirEntry)) {
            throw new TrsdosWriteError(`${name} isn't a file in this directory`);
        }
        if (this.deleted.has(dirEntry)) {
            throw new TrsdosWriteError(`${name} has been deleted`);
        }
        if (!this.slotsByEntry.has(dirEntry)) {
            throw new TrsdosWriteError(`${name} is a system file that this DOS doesn't list in its directory, ` +
                `so it can't be renamed`);
        }
        if (this.isProtectedEntry(dirEntry)) {
            throw new TrsdosWriteError(`${name} can't be renamed: the DOS needs it where it is`);
        }

        switch (this.trsdos.version) {
            case TrsdosVersion.V2_3:
            case TrsdosVersion.V1_3:
            case TrsdosVersion.V2_7:
                break;

            default:
                assertNever(this.trsdos.version);
        }

        // The name must be free. The file's own name doesn't count, so that a change of case works.
        const upperNewName = newName.toUpperCase();
        const inUse = this.getFiles().some(other =>
                other !== dirEntry && this.currentName(other).toUpperCase() === upperNewName) ||
            this.added.some(addedFile => addedFile.name.toUpperCase() === upperNewName);
        if (inUse) {
            throw new TrsdosWriteError(`${newName} is already on the disk`);
        }

        const chain = TrsdosWriter.entryChain(dirEntry);
        const extendedEntriesUnsupported = this.extendedEntriesUnsupported();
        if (chain.length > 1 && extendedEntriesUnsupported !== undefined) {
            throw new TrsdosWriteError(`Can't rename ${name}: it has extended directory entries, and ` +
                extendedEntriesUnsupported);
        }
        const slots: TrsdosDirSlot[] = [];
        for (const entry of chain) {
            const slot = this.slotsByEntry.get(entry);
            if (slot === undefined) {
                throw new TrsdosWriteError(`${name} has a directory entry that can't be found`);
            }
            slots.push(slot);
        }

        // Everything has been checked; now change the working copies. The name is in the primary
        // entry only. The DOS's RENAME rewrites only that entry's HIT byte; we give the extended
        // entries the new hash too, which the DOS doesn't mind (it only wants them non-zero).
        const rawFilename = trsdosFilenameToRaw(newFilename);
        const hash = hashForFilename(rawFilename);
        const {sectorPosition, offset} = this.trsdos.getDirEntryLocation(slots[0].hitIndex);
        const dirCopy = this.getDirSectorCopy(sectorPosition);
        for (let i = 0; i < rawFilename.length; i++) {
            const byte = rawFilename.charCodeAt(i);
            if (dirCopy.bytes[offset + NAME_OFFSET + i] !== byte) {
                dirCopy.bytes[offset + NAME_OFFSET + i] = byte;
                dirCopy.dirty = true;
            }
        }
        for (const slot of slots) {
            if (this.hit.bytes[slot.hitIndex] !== hash) {
                this.hit.bytes[slot.hitIndex] = hash;
                this.hit.dirty = true;
            }
        }

        this.renamed.set(dirEntry, newName);
    }

    /**
     * Change a file's attributes: the invisible and system flags, the protection level, the update and access
     * passwords, and the date. Only what's given changes, and only in the file's primary entry (extended
     * entries have no attributes). Nothing reaches the overlay until {@link flush}. If this throws, the writer is
     * as it was before the call.
     *
     * The 2.3 family's layouts, TRSDOS 1.3's and TRSDOS 2.7's are supported. BOOT/SYS and DIR/SYS can't change between
     * system and user file, but their other attributes can change. TRSDOS 1.3's and 2.7's passwords use their own hashes.
     *
     * Dates are only stored by the LDOS line and by TRSDOS 1.3 and 2.7 (which keep a month and a year, and no day). A date on another DOS is an error here, unlike in
     * {@link addFile}, since a date is all that the caller asked for. Changing the date keeps the entry's other
     * flag bits in byte 1, including the "modified since backup" bit: the file's contents didn't change, so
     * it doesn't need backing up again. On LDOS 5.3 and LS-DOS 6.3 disks the time stamp takes the place of the access
     * password, so those disks can't have an access password set, can't date a system file (whose dates the
     * decoder ignores), and keep a password that is there rather than overwrite it with a time stamp. Clearing the date
     * there puts back the blank access password.
     *
     * @param dirEntry the file's primary entry, from {@link findFile} or the writer's directory.
     * @param changes what to change.
     * @throws TrsdosWriteError if the attributes can't be changed.
     */
    public setAttributes(dirEntry: TrsdosDirEntry, changes: TrsdosAttributeChanges): void {
        this.checkNotFlushed();
        const trsdos = this.trsdos;
        const name = this.currentName(dirEntry);
        if (!this.directory.files.includes(dirEntry)) {
            throw new TrsdosWriteError(`${name} isn't a file in this directory`);
        }
        if (this.deleted.has(dirEntry)) {
            throw new TrsdosWriteError(`${name} has been deleted`);
        }
        const slot = this.slotsByEntry.get(dirEntry);
        if (slot === undefined) {
            throw new TrsdosWriteError(`${name} is a system file that this DOS doesn't list in its directory, ` +
                `so its attributes can't be changed`);
        }

        switch (trsdos.version) {
            case TrsdosVersion.V2_3:
            case TrsdosVersion.V1_3:
            case TrsdosVersion.V2_7:
                break;

            default:
                assertNever(trsdos.version);
        }
        switch (this.ruleSet) {
            case TrsdosRuleSet.TRSDOS_2:
            case TrsdosRuleSet.TRSDOS_2_3B:
            case TrsdosRuleSet.LDOS_5:
            case TrsdosRuleSet.DOSPLUS_IV:
            case TrsdosRuleSet.TRSDOS_6:
            case TrsdosRuleSet.DOSPLUS:
            case TrsdosRuleSet.TRSDOS_1_3:
            case TrsdosRuleSet.TRSDOS_2_7:
            case TrsdosRuleSet.NEWDOS_80:
                break;

            case TrsdosRuleSet.MULTIDOS:
            case TrsdosRuleSet.MULTIDOS_2_10:
            case TrsdosRuleSet.MULTIDOS_4: {
                if (dirEntry.rawFilename === MULTIDOS_MARKER_RAW_FILENAME) {
                    throw new TrsdosWriteError(`${name} is the marker that MultiDOS's FORMAT writes, not a file, ` +
                        `so its attributes can't be changed`);
                }
                break;
            }

            default:
                assertNever(this.ruleSet);
        }

        // What no file on this disk can have changed.
        const refusals = trsdosAttributeRefusals(trsdos, this.ruleSet);
        refuseAttribute(name, "update password", changes.updatePassword, refusals.updatePassword);
        refuseAttribute(name, "access password", changes.accessPassword, refusals.accessPassword);
        refuseAttribute(name, "date", changes.date, refusals.date);

        // Work on a copy of the entry, so that a refusal leaves the writer as it was.
        const {sectorPosition, offset} = trsdos.getDirEntryLocation(slot.hitIndex);
        const dirCopy = this.getDirSectorCopy(sectorPosition);
        const entryLength = trsdos.dirEntryLength;
        const bytes = dirCopy.bytes.slice(offset, offset + entryLength);
        const current = decodeDirEntry(bytes, trsdos.geometry, trsdos.version, this.hit.bytes[slot.hitIndex],
            trsdos.dateForm);
        if (current === undefined || typeof current === "string") {
            throw new TrsdosWriteError(`${name} has a directory entry that can't be read`);
        }
        // A copy, so that a refusal below leaves the expectation as it was.
        const expected: AttributeExpectation = {...this.attributeExpectations.get(dirEntry) ?? {
            flags: current.flags,
            updatePassword: current.updatePassword,
            accessPassword: current.accessPassword,
            date: {month: current.month, day: current.day, year: current.year, hour: current.hour, minute: current.minute},
        }};

        // Byte 0.
        let flags = bytes[0];
        if (changes.invisible !== undefined) {
            flags = changes.invisible ? flags | FLAG_INVISIBLE : flags & ~FLAG_INVISIBLE;
        }
        const wasSystem = (flags & FLAG_SYSTEM) !== 0;
        if (changes.system !== undefined && changes.system !== wasSystem) {
            if (this.isProtectedEntry(dirEntry)) {
                throw new TrsdosWriteError(`${name} can't become ${wasSystem ? "a user" : "a system"} file: ` +
                    `the DOS needs it as it is`);
            }
            flags = changes.system ? flags | FLAG_SYSTEM : flags & ~FLAG_SYSTEM;
        }
        const isSystem = (flags & FLAG_SYSTEM) !== 0;
        if (changes.protectionLevel !== undefined) {
            const level: number = changes.protectionLevel;
            if (!Number.isInteger(level) || level < TrsdosProtectionLevel.FULL || level > TrsdosProtectionLevel.NO_ACCESS) {
                throw new TrsdosWriteError(`${level} isn't a protection level; use 0 to 7`);
            }
            flags = (flags & ~PROTECTION_LEVEL_MASK) | level;
        }
        bytes[0] = flags;
        expected.flags = flags;

        // The passwords, bytes 16-19.
        if (changes.updatePassword !== undefined) {
            const hash = this.hashPassword(changes.updatePassword);
            bytes[16] = hash & 0xFF;
            bytes[17] = hash >> 8;
        }
        // MultiDOS 4.01 and later have no update password: bytes 16 and 17 are the date.
        expected.updatePassword = current.updatePassword === undefined ? undefined : word(bytes[17], bytes[16]);
        if (changes.accessPassword !== undefined) {
            const hash = this.hashPassword(changes.accessPassword);
            bytes[18] = hash & 0xFF;
            bytes[19] = hash >> 8;
            expected.accessPassword = hash;
        }

        // The date, bytes 1-2, and the time stamp in bytes 18-19 if the disk has them.
        if (changes.date !== undefined) {
            // Only DOSes that store file dates get here (see trsdosAttributeRefusals()).
            const date = changes.date;
            const datePart = this.makeDateFields(date === null ? undefined : date);
            if (trsdos.hasTimeStamps) {
                if (isSystem) {
                    throw new TrsdosWriteError(`Can't set the date of ${name}: system files have no dates on this disk`);
                }
                if (datePart.timeStamp !== undefined) {
                    const stamp = TrsdosWriter.checkTimeStamp(name, current, datePart.timeStamp);
                    bytes[18] = stamp >> 8;
                    bytes[19] = stamp & 0xFF;
                    expected.accessPassword = undefined;
                } else if (current.accessPassword === undefined) {
                    // Take the time stamp out, leaving the old style of entry with no password.
                    bytes[18] = TRSDOS_BLANK_PASSWORD_HASH & 0xFF;
                    bytes[19] = TRSDOS_BLANK_PASSWORD_HASH >> 8;
                    expected.accessPassword = TRSDOS_BLANK_PASSWORD_HASH;
                }
            }
            const monthAndYear = this.datesAreMonthAndYear();
            const keptBits = monthAndYear ? BYTE1_13_KEPT_BITS : BYTE1_KEPT_BITS;
            bytes[1] = (bytes[1] & keptBits) | (datePart.byte1 & ~keptBits & 0xFF);
            bytes[2] = datePart.byte2;
            // No date reads as year 1980 in the LDOS line's entries and as 1900 in TRSDOS 1.3's and 2.7's.
            const noDateYear = monthAndYear ? 1900 : FIRST_YEAR;
            expected.date = date === null ?
                {month: 0, day: 0, year: noDateYear, hour: undefined, minute: undefined} :
                {
                    month: date.getMonth() + 1,
                    day: monthAndYear ? 0 : date.getDate(),
                    year: date.getFullYear(),
                    hour: datePart.timeStamp === undefined ? undefined : date.getHours(),
                    minute: datePart.timeStamp === undefined ? undefined : date.getMinutes(),
                };
        }
        if (trsdos.hasTimeStamps && isSystem !== wasSystem) {
            // The decoder reads bytes 18-19 and the year differently for system files, so we
            // can't say what it will make of them.
            expected.accessPassword = null;
            expected.date = null;
        }

        // Everything has been checked; now change the working copy.
        for (let i = 0; i < entryLength; i++) {
            if (dirCopy.bytes[offset + i] !== bytes[i]) {
                dirCopy.bytes[offset + i] = bytes[i];
                dirCopy.dirty = true;
            }
        }
        this.attributeExpectations.set(dirEntry, expected);
    }

    /**
     * Change the disk's name, date, master password and AUTO command, which are in the GAT (except the
     * AUTO command of TRSDOS 6 and LS-DOS 6, which is in the system information sector). Only what's given
     * changes. Nothing reaches the overlay until {@link flush}, which verifies that the disk reads back
     * with the new values and the old values of the rest. If this throws, the writer is as it was before the call.
     * See "The GAT's name, date and AUTO command" in FLOPPY_FORMATS.md.
     *
     * The 2.3 family's layouts, TRSDOS 1.3's and TRSDOS 2.7's are supported. TRSDOS 1.3 keeps the same fields at the same
     * offsets, hashes the master password its own way, and keeps its AUTO command in the GAT too (32 bytes at 0xE0: the
     * command, a 0x0D, then spaces, as its AUTO command leaves them). TRSDOS 2.7 does the same with its own hash, but
     * leaves the GAT's last byte (0x0D on its system disks) out of the AUTO field.
     *
     * - The name is trimmed, then must be one to eight printable ASCII characters. It's stored padded with
     *   spaces, and uppercased except on DOSPLUS, whose names are mixed case.
     * - The date's year must be one that the DOS can enter: 1980 to 1999, or to 2011 on LDOS 5.3 and LS-DOS 6.3
     *   disks (1978 to 1999 on TRSDOS 2.x).
     * - The master password is hashed like the file passwords.
     * - The AUTO command is trimmed, then must be printable ASCII, and at most 31 characters on the DOSes that
     *   keep it in the GAT (32 bytes at 0xE0 including the 0x0D terminator, fewer if the GAT ends with a media
     *   block, and 30 on TRSDOS 2.7) or 79 on TRSDOS 6 and LS-DOS 6 (80 bytes at 0x20 of the system information sector). A disk
     *   that has no such sector (one that a different formatter made) is refused. Whatever the DOS keeps
     *   elsewhere in that sector, including the DOS version banner at 0x10, stays as it is.
     *
     * @param changes what to change.
     * @throws TrsdosWriteError if the information can't be changed, or a value isn't acceptable.
     */
    public setDiskInfo(changes: TrsdosDiskInfoChanges): void {
        this.checkNotFlushed();
        const trsdos = this.trsdos;

        switch (trsdos.version) {
            case TrsdosVersion.V2_3:
            case TrsdosVersion.V1_3:
            case TrsdosVersion.V2_7:
                break;

            default:
                assertNever(trsdos.version);
        }
        switch (this.ruleSet) {
            case TrsdosRuleSet.TRSDOS_2:
            case TrsdosRuleSet.TRSDOS_2_3B:
            case TrsdosRuleSet.LDOS_5:
            case TrsdosRuleSet.DOSPLUS_IV:
            case TrsdosRuleSet.TRSDOS_6:
            case TrsdosRuleSet.DOSPLUS:
            case TrsdosRuleSet.TRSDOS_1_3:
            case TrsdosRuleSet.TRSDOS_2_7:
            case TrsdosRuleSet.NEWDOS_80:
                break;

            case TrsdosRuleSet.MULTIDOS:
            case TrsdosRuleSet.MULTIDOS_2_10:
            case TrsdosRuleSet.MULTIDOS_4:
                // MultiDOS's AUTO commands start with a flag character ("#DIR", "!.CC/CMD") that we haven't
                // worked out, and FORMAT leaves its copyright in the field.
                if (changes.autoCommand !== undefined) {
                    throw new TrsdosWriteError("Changing the AUTO command isn't supported on MultiDOS disks");
                }
                break;

            default:
                assertNever(this.ruleSet);
        }
        // RAPIDOS keeps its AUTO command in cylinder 0, sector 2, at offset 4, where neither of the rule sets that
        // its disks are written under looks (see "Writing RAPIDOS" in FLOPPY_FORMATS.md).
        if (changes.autoCommand !== undefined && trsdos.dosName.family === DosFamily.RAPIDOS) {
            throw new TrsdosWriteError("Changing the AUTO command isn't supported on RAPIDOS disks");
        }
        if (trsdos.geometry.modalDataSectorSize !== SECTOR_SIZE) {
            throw new TrsdosWriteError(`Changing the disk's information isn't supported on disks with ` +
                `${trsdos.geometry.modalDataSectorSize}-byte sectors`);
        }

        // What the disk reads as now, which the changes go over. A copy, so that a refusal below leaves
        // the expectation as it was.
        const current = this.expectedDiskInfo ?? readTrsdosDiskInfo(trsdos, this.ruleSet);
        if (typeof current === "string") {
            throw new TrsdosWriteError(`Can't read the disk's information: ${current}`);
        }
        const expected: TrsdosDiskInfo = {...current};
        const gatBytes = this.gat.bytes.slice();

        if (changes.name !== undefined) {
            const name = this.checkDiskName(changes.name);
            TrsdosWriter.putPaddedText(gatBytes, GAT_NAME_OFFSET, name);
            expected.name = name;
        }

        if (changes.date !== undefined) {
            const date = changes.date;
            const year = date.getFullYear();
            const range = trsdosGatDateYearRange(this.ruleSet, trsdos.hasTimeStamps);
            if (Number.isNaN(year) || year < range.first || year > range.last) {
                throw new TrsdosWriteError(`${trsdosRuleSetToString(this.ruleSet)} disks can't store the year ` +
                    `${Number.isNaN(year) ? "of that date" : year}; give a date from ${range.first} to ${range.last}`);
            }
            const dateText = formatTrsdosGatDate(date);
            TrsdosWriter.putPaddedText(gatBytes, GAT_DATE_OFFSET, dateText);
            expected.date = dateText;
        }

        if (changes.masterPassword !== undefined) {
            const hash = this.hashPassword(changes.masterPassword);
            gatBytes[GAT_PASSWORD_OFFSET] = hash & 0xFF;
            gatBytes[GAT_PASSWORD_OFFSET + 1] = hash >> 8;
            expected.passwordHash = hash;
        }

        let sysInfoBytes: Uint8Array | undefined = undefined;
        if (changes.autoCommand !== undefined) {
            const command = TrsdosWriter.checkAutoCommand(changes.autoCommand);
            if (trsdosKeepsAutoInSystemInformation(this.ruleSet)) {
                const sysInfo = this.getSysInfoCopy();
                if (!isTrsdosSystemInformationSector(sysInfo.bytes)) {
                    throw new TrsdosWriteError("Can't change the AUTO command: the disk has no system " +
                        "information sector (cylinder 0, sector 2), which is where TRSDOS 6 and LS-DOS 6 keep it");
                }
                if (command.length >= SYSINFO_AUTO_LENGTH) {
                    throw new TrsdosWriteError(`The AUTO command is ${command.length} characters, but at most ` +
                        `${SYSINFO_AUTO_LENGTH - 1} fit on this disk`);
                }
                // The command and its terminator, then zeros as FORMAT leaves it.
                sysInfoBytes = sysInfo.bytes.slice();
                sysInfoBytes.fill(0, SYSINFO_AUTO_OFFSET, SYSINFO_AUTO_OFFSET + SYSINFO_AUTO_LENGTH);
                TrsdosWriter.putAutoCommand(sysInfoBytes, SYSINFO_AUTO_OFFSET, command);
            } else {
                // The field runs to the end of the sector, or to the media block if the GAT has one. TRSDOS 2.7's
                // AUTO leaves the last byte alone.
                const fieldEnd = gatHasMediaBlock(gatBytes) ? GAT_MEDIA_BLOCK_OFFSET - 1 :
                    this.ruleSet === TrsdosRuleSet.TRSDOS_2_7 ? SECTOR_SIZE - 1 : SECTOR_SIZE;
                const fieldLength = fieldEnd - GAT_AUTO_OFFSET;
                if (command.length >= fieldLength) {
                    throw new TrsdosWriteError(`The AUTO command is ${command.length} characters, but at most ` +
                        `${fieldLength - 1} fit on this disk`);
                }
                // The DOSes that keep it here pad with spaces (TRSDOS 2.3B among them), except TRSDOS 2.x and
                // NEWDOS/80, whose FORMAT leaves 0xFF.
                const filler = this.ruleSet === TrsdosRuleSet.TRSDOS_2 || this.ruleSet === TrsdosRuleSet.NEWDOS_80 ?
                    0xFF : 0x20;
                gatBytes.fill(filler, GAT_AUTO_OFFSET, fieldEnd);
                TrsdosWriter.putAutoCommand(gatBytes, GAT_AUTO_OFFSET, command);
            }
            expected.autoCommand = command;
        }

        // Everything has been checked; now change the working copies.
        for (let i = 0; i < SECTOR_SIZE; i++) {
            if (this.gat.bytes[i] !== gatBytes[i]) {
                this.gat.bytes[i] = gatBytes[i];
                this.gat.dirty = true;
            }
        }
        if (sysInfoBytes !== undefined && this.sysInfo !== undefined) {
            for (let i = 0; i < SECTOR_SIZE; i++) {
                if (this.sysInfo.bytes[i] !== sysInfoBytes[i]) {
                    this.sysInfo.bytes[i] = sysInfoBytes[i];
                    this.sysInfo.dirty = true;
                }
            }
        }
        this.expectedDiskInfo = expected;
    }

    /**
     * Check a disk name and put it in the form that the GAT holds it as far as the decoder is concerned.
     *
     * @param name what the caller gave.
     * @return the trimmed name, in the case the DOS stores.
     * @throws TrsdosWriteError if the DOS wouldn't accept the name.
     */
    private checkDiskName(name: string): string {
        const trimmed = name.trim();
        if (trimmed === "") {
            throw new TrsdosWriteError("A disk name can't be empty");
        }
        if (trimmed.length > GAT_TEXT_LENGTH) {
            throw new TrsdosWriteError(`The disk name "${trimmed}" is too long: a name is up to ${GAT_TEXT_LENGTH} characters`);
        }
        if (!/^[\x20-\x7E]+$/.test(trimmed)) {
            throw new TrsdosWriteError(`The disk name "${trimmed}" has characters that a name can't have: ` +
                `use printable ASCII characters`);
        }
        switch (this.ruleSet) {
            case TrsdosRuleSet.DOSPLUS:
            case TrsdosRuleSet.DOSPLUS_IV:
            case TrsdosRuleSet.MULTIDOS:
            case TrsdosRuleSet.MULTIDOS_2_10:
            case TrsdosRuleSet.MULTIDOS_4:
                // These keep mixed-case names ("Multidos", DOSPLUS IV's "DOS:IVa").
                return trimmed;

            case TrsdosRuleSet.TRSDOS_2:
            case TrsdosRuleSet.TRSDOS_2_3B:
            case TrsdosRuleSet.TRSDOS_1_3:
            case TrsdosRuleSet.LDOS_5:
            case TrsdosRuleSet.TRSDOS_6:
            case TrsdosRuleSet.TRSDOS_2_7:
            case TrsdosRuleSet.NEWDOS_80:
                return trimmed.toUpperCase();

            default:
                assertNever(this.ruleSet);
        }
    }

    /**
     * Check an AUTO command.
     *
     * @param command what the caller gave, empty for none.
     * @return the command without leading or trailing spaces.
     * @throws TrsdosWriteError if the command has characters that can't be typed.
     */
    private static checkAutoCommand(command: string): string {
        const trimmed = command.trim();
        if (!/^[\x20-\x7E]*$/.test(trimmed)) {
            throw new TrsdosWriteError("The AUTO command has characters that can't be stored: " +
                "use printable ASCII characters");
        }
        return trimmed;
    }

    /**
     * Write text into a fixed-width field, padded on the right with spaces.
     *
     * @param bytes the sector.
     * @param offset where the field starts.
     * @param text the text, at most {@link GAT_TEXT_LENGTH} characters.
     */
    private static putPaddedText(bytes: Uint8Array, offset: number, text: string): void {
        const padded = text.padEnd(GAT_TEXT_LENGTH, " ");
        for (let i = 0; i < GAT_TEXT_LENGTH; i++) {
            bytes[offset + i] = padded.charCodeAt(i);
        }
    }

    /**
     * Write an AUTO command and its 0x0D terminator.
     *
     * @param bytes the sector.
     * @param offset where the command goes.
     * @param command the command, printable ASCII.
     */
    private static putAutoCommand(bytes: Uint8Array, offset: number, command: string): void {
        for (let i = 0; i < command.length; i++) {
            bytes[offset + i] = command.charCodeAt(i);
        }
        bytes[offset + command.length] = 0x0D;
    }

    /**
     * The working copy of the system information sector, made the first time it's asked for.
     *
     * @throws TrsdosWriteError if the sector can't be read.
     */
    private getSysInfoCopy(): SectorCopy {
        if (this.sysInfo === undefined) {
            this.sysInfo = this.copySector(trsdosSystemInformationPosition(), "system information");
        }
        return this.sysInfo;
    }

    /**
     * Hash a password for a directory entry or the GAT with the hash of the disk's layout (TRSDOS 1.3 and 2.7 have their
     * own),
     * turning the hash function's error into a write error.
     *
     * @param password the password, or empty for none.
     * @throws TrsdosWriteError if the DOS wouldn't accept the password.
     */
    private hashPassword(password: string): number {
        try {
            return hashTrsdosPasswordForVersion(password, this.trsdos.version);
        } catch (e) {
            throw new TrsdosWriteError(e instanceof Error ? e.message : String(e));
        }
    }

    /**
     * Repair the damage that {@link checkTrsdos} finds and that can be fixed without guessing, in the GAT, the
     * HIT and the directory sectors, and nothing else. Nothing reaches the overlay until {@link flush}, which
     * verifies that the fixed findings are gone, that no problem is new, and that every file reads as before.
     *
     * - A granule that a file uses but the GAT says is free is marked used.
     * - A primary entry's HIT byte that isn't the hash of its file's name is set to it. An extended entry's byte
     *   is left alone: after the DOS's RENAME it holds the old name's hash (see "The HIT" in FLOPPY_FORMATS.md).
     * - An extended entry that no file's chain reaches is deleted, if it looks like one: it has no name. One with
     *   a name may be a file with an unusual flag byte, so it is left alone and reported as remaining. (TRSDOS 1.3
     *   has no extended entries, so there is nothing of the kind to find there.)
     * - With {@link TrsdosRepairOptions.freeUnclaimed}, a granule that the GAT marks used and no file claims is
     *   freed, unless it is on the boot cylinder or locked out. (Directory granules aren't unclaimed, and neither are
     *   TRSDOS 1.3's and 2.7's system files, which the HIT sector lists.)
     *
     * - With {@link TrsdosRepairOptions.fixProgramSizes}, a program whose directory size ends before its transfer
     *   record, which is further into its last sector, gets the size that reaches it (see "Programs that run past
     *   their EOF byte" in FLOPPY_FORMATS.md). Otherwise such programs are returned as fixable.
     *
     * Shared granules, extents off the disk and damaged files can't be fixed automatically and are returned as
     * remaining. A repair must be the only change made in this writer, and can be made once. The 2.3 family's
     * layouts, TRSDOS 1.3's and TRSDOS 2.7's are supported.
     *
     * @param options what the repair may do.
     * @return what was changed, and what was left.
     * @throws TrsdosWriteError if the layout is in doubt, the writer has other changes, or the layout isn't
     * supported.
     */
    public repair(options: TrsdosRepairOptions = {}): TrsdosRepairResult {
        this.checkNotFlushed();
        if (this.repairExpectation !== undefined) {
            throw new TrsdosWriteError("This writer has already repaired the disk");
        }
        const otherChanges = this.hasChanges() || this.deleted.size > 0 || this.renamed.size > 0 ||
            this.added.length > 0 || this.attributeExpectations.size > 0 || this.expectedDiskInfo !== undefined;
        if (otherChanges) {
            throw new TrsdosWriteError("A repair must be the only change made in a writer");
        }
        const originalFindings = checkTrsdos(this.trsdos).findings;
        const layoutDoubt = originalFindings.find(finding =>
            trsdosFindingKindSeverity(finding.kind) === TrsdosFindingSeverity.LAYOUT);
        if (layoutDoubt !== undefined) {
            throw new TrsdosWriteError("Can't repair a disk whose layout is in doubt: " + layoutDoubt.message);
        }

        const changes = new RepairChanges();
        const remaining: TrsdosRepairRemaining[] = [];

        this.repairClaimedButFree(changes);
        this.repairHitBytes(changes);
        const unfixedOrphans = this.repairOrphanExtendedEntries(changes, remaining);
        const {kept: keptUnclaimed, freeable: freeableUnclaimed} =
            this.repairUnclaimed(options.freeUnclaimed === true, changes);
        const {fixed: programsPastEof, fixable: fixablePrograms} =
            this.repairProgramsPastEof(options.fixProgramSizes === true, changes);
        const {marked: markedMissing, markable: markableMissing} =
            this.repairMissing(options.markMissingUsed === true, changes);

        // The damage that can't be fixed. The orphans that were left alone were added above, so sort
        // by kind (a stable sort) to put everything in the check's order.
        for (const finding of originalFindings) {
            const advice = TrsdosWriter.repairAdvice(finding.kind);
            if (advice !== null) {
                remaining.push({finding, advice});
            }
        }
        remaining.sort((a, b) => a.finding.kind - b.finding.kind);

        this.repairExpectation = {
            unfixedOrphans,
            // The granules marked used are claimed by no file, so they're unclaimed now too.
            keptUnclaimedGranules: keptUnclaimed.length + markedMissing,
            freedUnclaimed: options.freeUnclaimed === true,
            programsPastEof,
            fixedProgramSizes: options.fixProgramSizes === true,
            markedMissingUsed: options.markMissingUsed === true,
        };
        return {changes: changes.done, plannedChanges: changes.planned, remaining, keptUnclaimed, freeableUnclaimed,
            fixablePrograms, markableMissing};
    }

    /**
     * What to tell the user about damage that {@link repair} can't fix, by the kind of finding.
     *
     * @param kind the kind of finding.
     * @return a sentence, or null for a kind that the repair does fix (or that isn't damage).
     */
    private static repairAdvice(kind: TrsdosFindingKind): string | null {
        switch (kind) {
            case TrsdosFindingKind.SHARED_GRANULES:
                return "Shared granules can't be repaired automatically: extract the files you need, delete one " +
                    "of the files that share, and add it again.";
            case TrsdosFindingKind.EXTENT_OUT_OF_RANGE:
                return "A file that runs off the disk can't be repaired automatically.";
            case TrsdosFindingKind.DAMAGED_FILE:
                return "A damaged file can't be repaired automatically: extract what can be read.";
            case TrsdosFindingKind.PROGRAM_PAST_EOF:
            case TrsdosFindingKind.BOOT_TRACK_PLACEHOLDER:
                return null;
            case TrsdosFindingKind.GAT_UNREADABLE:
            case TrsdosFindingKind.GAT_NOT_STRICT:
            case TrsdosFindingKind.HIT_IGNORED:
            case TrsdosFindingKind.GAT_TEXT_IGNORED:
            case TrsdosFindingKind.CLAIMED_BUT_FREE:
            case TrsdosFindingKind.HIT_MISMATCH:
            case TrsdosFindingKind.ORPHAN_EXTENDED_ENTRY:
            case TrsdosFindingKind.USED_BUT_UNCLAIMED:
            case TrsdosFindingKind.FREE_BUT_MISSING:
            case TrsdosFindingKind.DIR_SYS_EXTENT_OVERRUN:
            case TrsdosFindingKind.BOOT_SYS_OVERLAP:
            case TrsdosFindingKind.HIT_MISMATCH_UNTYPEABLE:
                return null;
            default:
                assertNever(kind);
        }
    }

    /**
     * Mark in the GAT, in memory, every granule that a file claims and the GAT says is free.
     *
     * @param changes the user-facing lines, to which the lines for this fix are added.
     */
    private repairClaimedButFree(changes: RepairChanges): void {
        const fixed = new Set<TrsdosGranule>();
        for (const file of this.directory.files) {
            // A granule that two files claim is fixed, and mentioned, once.
            const granules = this.granuleMap.granules.filter(granule =>
                granule.owners.includes(file) && !granule.gatUsed && !fixed.has(granule));
            if (granules.length === 0) {
                continue;
            }

            for (const granule of granules) {
                fixed.add(granule);
                this.gat.bytes[granule.lump] |= 1 << granule.granule;
                this.gat.dirty = true;
            }
            const what = `${granules.length.toLocaleString()} ${granules.length === 1 ? "granule" : "granules"} ` +
                `used in the GAT for ${file.getFilename("/")}.`;
            changes.add("Marked " + what, "Mark " + what);
        }
    }

    /**
     * Set, in memory, the HIT byte of every primary entry that holds something other than the hash of its file's
     * name. An extended entry's byte is left as it is (see {@link checkHitByte}), and so is that of a file that no
     * command can name.
     *
     * @param changes the user-facing lines, to which the lines for this fix are added.
     */
    private repairHitBytes(changes: RepairChanges): void {
        for (const slot of this.directory.slots) {
            const finding = checkHitByte(this.trsdos, slot);
            if (finding === undefined || finding.kind === TrsdosFindingKind.HIT_MISMATCH_UNTYPEABLE) {
                // Nothing wrong, or a label whose byte the publisher left as it is.
                continue;
            }
            const dirEntry = slot.dirEntry;
            this.hit.bytes[slot.hitIndex] = hashForFilename(dirEntry.rawFilename);
            this.hit.dirty = true;
            const what = `the HIT byte of ${dirEntry.getFilename("/")}.`;
            changes.add("Fixed " + what, "Fix " + what);
        }
    }

    /**
     * Delete, in memory, every extended directory entry that no file's chain reaches and that looks like one (see
     * {@link repair}).
     *
     * @param changes the user-facing lines, to which the line for this fix is added.
     * @param remaining the damage that isn't fixed, to which the orphans left alone are added.
     * @return the number of orphans left alone.
     */
    private repairOrphanExtendedEntries(changes: RepairChanges, remaining: TrsdosRepairRemaining[]): number {
        const primaryOfExtended = findPrimariesOfExtendedEntries(this.directory.files);
        const decs: string[] = [];
        let unfixed = 0;
        for (const slot of this.directory.slots) {
            if (!slot.dirEntry.isExtendedEntry() || primaryOfExtended.has(slot.dirEntry)) {
                continue;
            }

            const advice = this.trsdos.version === TrsdosVersion.V2_7 ?
                "TRSDOS 2.7's extended entries aren't understood, so it was left alone." :
                !this.hasBlankName(slot) ?
                    "It has a name, so it may be a file with an unusual flag byte, and it was left alone." :
                    undefined;
            if (advice !== undefined) {
                remaining.push({finding: makeOrphanFinding(slot), advice});
                unfixed += 1;
                continue;
            }

            this.clearDirEntry(slot);
            decs.push(toHexByte(slot.hitIndex));
        }

        if (decs.length > 0) {
            const shown = decs.slice(0, MAX_DECS_IN_MESSAGE).join(", ") +
                (decs.length > MAX_DECS_IN_MESSAGE ? `, and ${decs.length - MAX_DECS_IN_MESSAGE} more` : "");
            const what = decs.length === 1 ?
                `the extended directory entry at DEC ${shown}, which isn't part of any file.` :
                `${decs.length.toLocaleString()} extended directory entries that aren't part of any file ` +
                `(DEC ${shown}).`;
            changes.add("Deleted " + what, "Delete " + what);
        }
        return unfixed;
    }

    /**
     * Whether a directory entry's name field is empty: all zero bytes or spaces, as an extended entry's is.
     *
     * @param slot the entry's slot.
     */
    private hasBlankName(slot: TrsdosDirSlot): boolean {
        const {sectorPosition, offset} = this.trsdos.getDirEntryLocation(slot.hitIndex);
        const bytes = this.getDirSectorCopy(sectorPosition).bytes.subarray(offset + NAME_OFFSET, offset + NAME_OFFSET + 11);
        return bytes.every(byte => byte === 0 || byte === 0x20);
    }

    /**
     * Set, in memory, the size of every program that runs past its EOF byte (see {@link findProgramPastEof}) to
     * the size that reaches its transfer record, by the layout's size rule (see {@link encodePrimaryEntry}).
     * Files that cover the directory are left alone.
     *
     * @param fix whether to fix them; if not, they are only found.
     * @param changes the user-facing lines, to which the lines for this fix are added.
     * @return the contents that each fixed file must read as afterwards, by primary entry, and the programs
     * that could be fixed but weren't because {@code fix} is false.
     */
    private repairProgramsPastEof(fix: boolean, changes: RepairChanges):
        { fixed: Map<TrsdosDirEntry, Uint8Array>, fixable: TrsdosDirEntry[] } {

        const expected = new Map<TrsdosDirEntry, Uint8Array>();
        const fixable: TrsdosDirEntry[] = [];
        for (const file of this.directory.files) {
            if (this.coversDirectory(file)) {
                continue;
            }
            const program = analyzeProgramPastEof(this.trsdos, file);
            if (program === undefined) {
                continue;
            }
            const slot = this.slotsByEntry.get(file);
            if (slot === undefined) {
                continue;
            }
            if (!fix) {
                fixable.push(file);
                continue;
            }

            const newSize = program.binary.length;
            const oldSize = file.getSize();
            const sectorCount = this.sectorCountField(newSize);

            const {sectorPosition, offset} = this.trsdos.getDirEntryLocation(slot.hitIndex);
            const copy = this.getDirSectorCopy(sectorPosition);
            copy.bytes[offset + 3] = newSize % SECTOR_SIZE;
            copy.bytes[offset + 20] = sectorCount & 0xFF;
            copy.bytes[offset + 21] = (sectorCount >> 8) & 0xFF;
            copy.dirty = true;

            expected.set(file, program.binary);
            const what = `${file.getFilename("/")}'s size to ${newSize.toLocaleString()} bytes, ` +
                `the end of the program, from ${oldSize.toLocaleString()}.`;
            changes.add("Set " + what, "Set " + what);
        }
        return {fixed: expected, fixable};
    }

    /**
     * Free, in the GAT in memory, the granules that are marked used and that no file claims, if asked to, except
     * those that are never freed: the boot cylinder's, and locked-out ones. (A TRSDOS 1.3 GAT has no lockout
     * bits, but it has a table of cylinders that don't exist or are flawed, and a granule on such a cylinder
     * is kept too. Under NEWDOS/80's rules, a granule that the GAT's existence table says doesn't exist, or that
     * is in a lump the DOS doesn't allocate, is kept as well.) Under MultiDOS's rules none is freed, since some
     * editions keep their resident on the boot track or below the directory, outside any file.
     *
     * @param free whether to free the granules.
     * @param changes the user-facing lines, to which the line for this fix is added.
     * @return the granules that are never freed, and those that would be freed but were not because
     * {@code free} is false.
     */
    private repairUnclaimed(free: boolean, changes: RepairChanges): { kept: TrsdosGranule[], freeable: TrsdosGranule[] } {
        const gatInfo = this.trsdos.getGatInfo();
        const existenceTable = this.trsdos.version === TrsdosVersion.V1_3 && typeof gatInfo !== "string" ?
            gatInfo.lockOut : undefined;
        const kept: TrsdosGranule[] = [];
        const freeable: TrsdosGranule[] = [];
        let freedCount = 0;
        for (const granule of this.granuleMap.getUsedButUnclaimedGranules()) {
            const neverFreed = granule.lump === 0 || granule.lockedOut ||
                (existenceTable !== undefined && (existenceTable[granule.lump] ?? 0) !== 0) ||
                isMultidosRuleSet(this.ruleSet) ||
                (this.ruleSet === TrsdosRuleSet.NEWDOS_80 &&
                    this.isNeverAllocated(granule.lump*this.trsdos.granulesPerLump + granule.granule));
            if (neverFreed) {
                kept.push(granule);
            } else if (free) {
                this.gat.bytes[granule.lump] &= ~(1 << granule.granule);
                this.gat.dirty = true;
                freedCount += 1;
            } else {
                freeable.push(granule);
            }
        }

        if (freedCount > 0) {
            const granules = `${freedCount.toLocaleString()} ${freedCount === 1 ? "granule" : "granules"}`;
            changes.add(`Freed ${granules} that the GAT marked used and no file claims.`,
                `Free ${granules} that the GAT marks used and no file claims.`);
        }
        return {kept, freeable};
    }

    /**
     * Mark used in the GAT, in memory, the free granules that the image doesn't fully hold, if asked to. They're
     * the same granules that the check's "free-but-missing" note lists ({@link findUnusableFreeGranules}), inside
     * the disk's proven size; those past it are left alone, since they're no part of the disk.
     *
     * @param mark whether to mark them, or only to report them.
     * @param changes the user-facing lines, to which the line for this fix is added.
     * @return the number marked, and the granules that could have been marked (none if they were).
     */
    private repairMissing(mark: boolean, changes: RepairChanges): { marked: number, markable: TrsdosGranule[] } {
        const missing = findUnusableFreeGranules(this.trsdos, this.granuleMap).missing;
        if (!mark) {
            return {marked: 0, markable: missing};
        }

        for (const granule of missing) {
            this.gat.bytes[granule.lump] |= 1 << granule.granule;
            this.gat.dirty = true;
            this.freeGranules[granule.lump*this.trsdos.granulesPerLump + granule.granule] = false;
        }
        if (missing.length > 0) {
            const what = `${missing.length.toLocaleString()} ${missing.length === 1 ? "granule" : "granules"} ` +
                `used in the GAT that the image doesn't fully hold.`;
            changes.add("Marked " + what, "Mark " + what);
        }
        return {marked: missing.length, markable: []};
    }

    /**
     * Throw if the disk, decoded after a repair, doesn't show what the repair promised: no granule claimed but
     * free, no orphaned extended entry, no HIT mismatch beyond those left alone, no more unclaimed
     * granules than were kept, and, if it marked them, no free granules that the image doesn't fully hold.
     *
     * @param newTrsdos the file system decoded after the change.
     * @param expectation what the repair promised.
     */
    private static verifyRepair(newTrsdos: Trsdos, expectation: RepairExpectation): void {
        const findings = checkTrsdos(newTrsdos).findings;
        const claimedButFree = findings.find(finding => finding.kind === TrsdosFindingKind.CLAIMED_BUT_FREE);
        if (claimedButFree !== undefined) {
            throw new TrsdosWriteError("After the repair, the disk still has a problem it should have fixed: " +
                claimedButFree.message);
        }
        const pastEof = findings.find(finding => finding.kind === TrsdosFindingKind.PROGRAM_PAST_EOF);
        if (expectation.fixedProgramSizes && pastEof !== undefined) {
            throw new TrsdosWriteError("After the repair, the disk still has a problem it should have fixed: " +
                pastEof.message);
        }
        const missing = findings.find(finding => finding.kind === TrsdosFindingKind.FREE_BUT_MISSING);
        if (expectation.markedMissingUsed && missing !== undefined) {
            throw new TrsdosWriteError("After the repair, the disk still has a problem it should have fixed: " +
                missing.message);
        }
        const orphans = findings.filter(finding => finding.kind === TrsdosFindingKind.ORPHAN_EXTENDED_ENTRY);
        if (orphans.length !== expectation.unfixedOrphans) {
            throw new TrsdosWriteError(`After the repair, the disk has ${orphans.length} orphaned extended entries ` +
                `instead of ${expectation.unfixedOrphans}`);
        }
        const mismatches = findings.filter(finding => finding.kind === TrsdosFindingKind.HIT_MISMATCH);
        if (mismatches.length !== 0) {
            throw new TrsdosWriteError("After the repair, the disk still has a problem it should have fixed: " +
                mismatches[0].message);
        }
        if (expectation.freedUnclaimed) {
            const unclaimedCount = findings
                .filter(finding => finding.kind === TrsdosFindingKind.USED_BUT_UNCLAIMED)
                .reduce((sum, finding) => sum + finding.granules.length, 0);
            if (unclaimedCount !== expectation.keptUnclaimedGranules) {
                throw new TrsdosWriteError(`After the repair, the disk has ${unclaimedCount} unclaimed granules ` +
                    `instead of ${expectation.keptUnclaimedGranules}`);
            }
        }
    }

    /**
     * Whether anything has been changed in memory since the writer was made, not counting changes
     * that put a byte back to what it was.
     */
    public hasChanges(): boolean {
        return this.gat.dirty || this.hit.dirty || [...this.dirSectors.values()].some(copy => copy.dirty) ||
            this.sysInfo?.dirty === true || this.pendingSectors.length > 0;
    }

    /**
     * Write the changed sectors to the overlay, decode the overlay again, and verify the result:
     * it must have the same layout, hold the files it had before less the deleted ones and plus the
     * added ones (which include the replacements), with the renamed ones under their new names, read every remaining file exactly as before (except any file that includes the
     * directory sectors), read every added file as the contents given, show the attributes
     * that {@link setAttributes} set, read the disk information that {@link setDiskInfo} set, and have no layout or damage problem it didn't have. With no changes, nothing is written and the
     * result is verified all the same.
     *
     * @return the file system decoded from the changed overlay.
     * @throws TrsdosWriteError if the result differs from what was intended. The overlay then holds
     * the change, and the caller must discard it.
     */
    public flush(): Trsdos {
        this.checkNotFlushed();

        // The new files' data first, then the metadata that points to it.
        for (const pending of this.pendingSectors) {
            try {
                this.overlay.writeSector(pending.sectorPosition, pending.bytes);
            } catch (e) {
                throw new TrsdosWriteError(e instanceof Error ? e.message : String(e));
            }
        }
        const copies = [this.gat, this.hit, ...this.dirSectors.values()];
        if (this.sysInfo !== undefined) {
            copies.push(this.sysInfo);
        }
        for (const copy of copies) {
            if (copy.dirty) {
                try {
                    this.overlay.writeSector(copy.sectorPosition, copy.bytes);
                } catch (e) {
                    throw new TrsdosWriteError(e instanceof Error ? e.message : String(e));
                }
            }
        }

        const newTrsdos = decodeTrsdosOnOverlay(this.overlay, this.trsdos);
        if (newTrsdos === undefined) {
            let message = "After the change, the disk doesn't decode as a TRSDOS disk";
            const reason = explainTrsdosWithLayoutFailure(this.overlay, this.trsdos);
            if (reason !== undefined) {
                message += ": " + reason;
            }
            message += this.emptyDirectoryHint();
            throw new TrsdosWriteError(message);
        }
        this.verify(newTrsdos);

        this.flushed = true;
        return newTrsdos;
    }

    /**
     * A sentence to add to an error about the disk's layout when the change leaves no user files in
     * the directory. The directory's hashes are the main evidence of the layout, so a disk with none may
     * not be recognized, unless something else vouches for it (see Trsdos.evaluate()). System files
     * left behind don't count, since they aren't always enough: where the DIR/SYS entry can't be read,
     * BOOT/SYS alone is one hash, not the two the 2.3 layout needs.
     *
     * @return the sentence, starting with a period, or an empty string if the directory has user files.
     */
    private emptyDirectoryHint(): string {
        const noUserFiles = this.getFiles().every(dirEntry => dirEntry.isSystemFile()) && this.added.length === 0;
        return noUserFiles ?
            ". With no user files in its directory, nothing on the disk shows its layout, so keep at least one file" : "";
    }

    /**
     * Throw if the writer has already flushed, since its snapshot is then out of date.
     */
    private checkNotFlushed(): void {
        if (this.flushed) {
            throw new TrsdosWriteError("This writer has already been flushed; make a new one");
        }
    }

    /**
     * A file's primary entry followed by its chain of extended entries, in order.
     */
    private static entryChain(dirEntry: TrsdosDirEntry): TrsdosDirEntry[] {
        const chain: TrsdosDirEntry[] = [];
        for (let entry: TrsdosDirEntry | undefined = dirEntry; entry !== undefined && !chain.includes(entry);
             entry = entry.nextDirEntry) {

            chain.push(entry);
        }
        return chain;
    }

    /**
     * Copy a sector from the overlay.
     *
     * @param sectorPosition the sector.
     * @param description what the sector is, for the error message.
     */
    private copySector(sectorPosition: SectorPosition, description: string): SectorCopy {
        const sectorData = this.overlay.readSector(sectorPosition);
        if (sectorData === undefined) {
            throw new TrsdosWriteError(`Can't read the ${description} sector`);
        }
        return {sectorPosition, bytes: new Uint8Array(sectorData.data), dirty: false};
    }

    /**
     * The working copy of a directory sector, made the first time it's asked for.
     */
    private getDirSectorCopy(sectorPosition: SectorPosition): SectorCopy {
        const key = sectorPosition.key();
        let copy = this.dirSectors.get(key);
        if (copy === undefined) {
            copy = this.copySector(sectorPosition, "directory");
            this.dirSectors.set(key, copy);
        }
        return copy;
    }

    /**
     * Delete one directory entry in memory: clear its in-use bit and its HIT byte, as the DOS's own KILL does. The
     * KILLs of TRSDOS 1.3 (Model III TRSDOS Commented, PDF page 77) and of TRSDOS 2.2 and 2.3 (SYS3/SYS at 5005H)
     * also zero the rest of the entry, so it does here under their rules, and DOSPLUS IV's, SuperDOS 1.3's and NEWDOS
     * 2.1's to 3.0's zero all of byte 0 (see trsdosKillClearingForDisk()). The others, TRSDOS 2.7 and 2.8 among them,
     * leave the rest, which their UNKILL needs, as do NEWDOS/80's and MultiDOS's. See "Deleting a file", "Writing
     * DOSPLUS IV", "Writing SuperDOS 1.3" and "Writing NEWDOS 2.1 and 3.0" in FLOPPY_FORMATS.md.
     */
    private clearDirEntry(slot: TrsdosDirSlot): void {
        const {sectorPosition, offset} = this.trsdos.getDirEntryLocation(slot.hitIndex);
        const copy = this.getDirSectorCopy(sectorPosition);

        // How many bytes of the entry to clear, and which bits of them to keep.
        let length: number;
        let keptBits: number;
        const clearing = trsdosKillClearingForDisk(this.ruleSet, this.trsdos.dosName);
        switch (clearing) {
            case TrsdosKillClearing.WHOLE_ENTRY:
                length = this.trsdos.dirEntryLength;
                keptBits = 0;
                break;
            case TrsdosKillClearing.BYTE_0:
                length = 1;
                keptBits = 0;
                break;
            case TrsdosKillClearing.IN_USE_BIT:
                length = 1;
                keptBits = ~FLAG_IN_USE;
                break;
            default:
                assertNever(clearing);
        }
        for (let i = 0; i < length; i++) {
            const oldByte = copy.bytes[offset + i];
            const newByte = oldByte & keptBits;
            if (newByte !== oldByte) {
                copy.bytes[offset + i] = newByte;
                copy.dirty = true;
            }
        }

        if (this.hit.bytes[slot.hitIndex] !== 0) {
            this.hit.bytes[slot.hitIndex] = 0;
            this.hit.dirty = true;
        }
    }

    /**
     * The granules that a file's extents cover and that nothing else needs: no other file that's still
     * on the disk claims it, it isn't in the directory, it isn't locked out, and the DOS would allocate it
     * ({@link isNeverAllocated}). These are the ones that deleting the file frees. The others stay marked
     * used, so that the DOS won't give them out either: killing the MultiDOS file that holds the boot sector
     * (DOS/SYS, or SYSRES/SYS from 1.7) leaves the boot sector's granule used, with no file claiming it.
     *
     * @param dirEntry the file's primary entry.
     * @return the granules' linear indexes (lump*granulesPerLump + granule).
     */
    private releasableGranules(dirEntry: TrsdosDirEntry): number[] {
        const trsdos = this.trsdos;
        const granulesPerLump = trsdos.granulesPerLump;
        const granuleCount = trsdos.lumpCount*granulesPerLump;
        const indexes: number[] = [];

        for (const extent of trsdos.getFileExtents(dirEntry)) {
            const start = extent.cylinderNumber*granulesPerLump + extent.granuleOffset;
            const end = Math.min(start + extent.granuleCount, granuleCount);
            for (let index = start; index < end; index++) {
                const granule = this.granuleMap.granules[index];
                const stillClaimed = granule.owners.some(owner => owner !== dirEntry && !this.deleted.has(owner));
                const neverAllocated = this.isNeverAllocated(index);
                if (!stillClaimed && !granule.inDirectory && !granule.lockedOut && !neverAllocated &&
                    !this.isFlawLockout(granule.lump)) {
                    indexes.push(index);
                }
            }
        }
        return indexes;
    }

    /**
     * Whether a TRSDOS 1.3 cylinder is locked out in both the flaw table and the GAT, whose byte is then 0xFF, every
     * bit set. A file can be on one all the same. Killing it keeps the lockout: with only the file's bits
     * cleared, the byte would be neither a lockout nor what the DOS writes, and the track is flawed anyway. See
     * "TRSDOS 1.3's flawed cylinders" in FLOPPY_FORMATS.md.
     */
    private isFlawLockout(lump: number): boolean {
        const gatInfo = this.trsdos.getGatInfo();
        return this.trsdos.version === TrsdosVersion.V1_3 && typeof gatInfo !== "string" &&
            gatInfo.gat[lump] === 0xFF && gatInfo.lockOut[lump] === 0xFF;
    }

    /**
     * Free, in the GAT in memory and in {@link freeGranules}, the granules that a file's extents cover and that nothing else
     * needs (see {@link releasableGranules}).
     */
    private releaseGranules(dirEntry: TrsdosDirEntry): void {
        const granulesPerLump = this.trsdos.granulesPerLump;

        for (const index of this.releasableGranules(dirEntry)) {
            // Free for the next file to be added, as well as in the GAT.
            this.freeGranules[index] = this.canAllocate(index);

            const lump = Math.floor(index/granulesPerLump);
            const bit = 1 << (index % granulesPerLump);

            if ((this.gat.bytes[lump] & bit) !== 0) {
                this.gat.bytes[lump] &= ~bit;
                this.gat.dirty = true;
            }
        }
    }

    /**
     * Whether a granule that the GAT and the files leave free may be given to a new file: the DOS would
     * allocate it ({@link isNeverAllocated}), it's inside the disk's proven size, under every rule set
     * (TRSDOS 1.3's GAT says the cylinders of a tail past its 40 are free; see
     * {@link isGranuleInsideCylinders}), and the image holds all its sectors, so that writing them won't
     * fail at the flush ({@link findUnwritableGranuleSectors}). A granule that the image lacks sectors of
     * stays free in the GAT, since the real disk may well have them; "check" notes it.
     *
     * @param index the granule's linear index (lump*granulesPerLump + granule).
     */
    private canAllocate(index: number): boolean {
        const granulesPerLump = this.trsdos.granulesPerLump;
        const lump = Math.floor(index/granulesPerLump);
        const granule = index % granulesPerLump;
        return !this.isNeverAllocated(index) &&
            isGranuleInsideCylinders(this.trsdos, lump, granule, this.provenCylinderCount) &&
            findUnwritableGranuleSectors(this.trsdos, lump, granule).length === 0;
    }

    /**
     * Whether a granule is never given to a new file, whatever the GAT says. On every DOS that's the granule
     * holding the boot sector ({@link holdsBootSector}), which a GAT can leave free once the file holding it is
     * gone (as on a MultiDOS disk whose DOS/SYS or SYSRES/SYS was killed by an earlier version of this writer).
     * On TRSDOS 2.7 it's the whole boot cylinder: it's single density, with fewer sectors than its granules count,
     * and the DOS's own GATs mark it all used. Under NEWDOS/80's rules it's a granule in a lump that the DOS
     * doesn't allocate, or one that the GAT's existence table says doesn't exist (see
     * {@link newdos80GranuleNeverAllocated}). This reads the GAT as it was on the disk, since the constructor
     * calls it before {@link gat} is set.
     *
     * @param index the granule's linear index (lump*granulesPerLump + granule).
     */
    private isNeverAllocated(index: number): boolean {
        if (this.holdsBootSector(index)) {
            return true;
        }
        const granulesPerLump = this.trsdos.granulesPerLump;
        const lump = Math.floor(index/granulesPerLump);
        if (this.ruleSet === TrsdosRuleSet.NEWDOS_80) {
            return newdos80GranuleNeverAllocated(this.trsdos, this.originalGatBytes, this.dosLumpCount, lump,
                index % granulesPerLump);
        }
        switch (this.trsdos.version) {
            case TrsdosVersion.V2_3:
            case TrsdosVersion.V1_3:
                return false;

            case TrsdosVersion.V2_7:
                return lump === 0;

            default:
                assertNever(this.trsdos.version);
        }
    }

    /**
     * Whether a granule holds the boot sector, the first sector of cylinder 0's side 0: the first granule of
     * lump 0, unless the layout's lumps start past cylinder 0. A file written there would replace the boot code,
     * or a data disk's "not a system disk" stub, and the disk's boot sector is also how we tell some DOSes apart.
     *
     * @param index the granule's linear index (lump*granulesPerLump + granule).
     */
    private holdsBootSector(index: number): boolean {
        return index === 0 && this.trsdos.firstDataCylinder === 0;
    }

    /**
     * Whether any of a file's granules are in the directory's range, so that the file's contents
     * include the GAT, the HIT and the directory sectors.
     */
    private coversDirectory(dirEntry: TrsdosDirEntry): boolean {
        return this.granuleMap.granules.some(granule => granule.inDirectory && granule.owners.includes(dirEntry));
    }

    /**
     * The layout and damage problems that checkTrsdos() finds, each as "kind|message", ignoring notes.
     */
    private static problemKeys(trsdos: Trsdos): Set<string> {
        const keys = new Set<string>();
        for (const finding of checkTrsdos(trsdos).findings) {
            const severity = trsdosFindingKindSeverity(finding.kind);
            if (severity === TrsdosFindingSeverity.LAYOUT || severity === TrsdosFindingSeverity.DAMAGE) {
                keys.add(finding.kind + "|" + finding.message);
            }
        }
        return keys;
    }

    /**
     * Throw if a file's entry, decoded after the change, doesn't read as {@link setAttributes} meant.
     *
     * @param name the file's name.
     * @param expected what the entry must read as.
     * @param newEntry the entry as decoded after the change.
     */
    private static verifyAttributes(name: string, expected: AttributeExpectation, newEntry: TrsdosDirEntry): void {
        if ((newEntry.flags & 0x7F) !== (expected.flags & 0x7F)) {
            throw new TrsdosWriteError(`After the change, the attributes of ${name} read as 0x${toHexByte(newEntry.flags & 0x7F)} ` +
                `instead of 0x${toHexByte(expected.flags & 0x7F)}`);
        }
        if (newEntry.updatePassword !== expected.updatePassword) {
            throw new TrsdosWriteError(`After the change, the update password of ${name} reads differently`);
        }
        if (expected.accessPassword !== null && newEntry.accessPassword !== expected.accessPassword) {
            throw new TrsdosWriteError(`After the change, the access password of ${name} reads differently`);
        }
        const date = expected.date;
        if (date !== null && (newEntry.month !== date.month || newEntry.day !== date.day ||
            newEntry.year !== date.year || newEntry.hour !== date.hour || newEntry.minute !== date.minute)) {

            throw new TrsdosWriteError(`After the change, the date of ${name} reads differently`);
        }
    }

    /**
     * What a file must read as after the change, given what it read as before. A file on cylinder 0
     * (BOOT/SYS) includes the system information sector, so if {@link setDiskInfo} changed that sector,
     * the file reads with the new sector in place of the old one.
     *
     * @param dirEntry the file's primary entry.
     * @param original the file's contents before the change.
     * @return the contents the file must have now.
     */
    private withSystemInformation(dirEntry: TrsdosDirEntry, original: Uint8Array): Uint8Array {
        if (this.sysInfo === undefined || !this.sysInfo.dirty) {
            return original;
        }
        const key = this.sysInfo.sectorPosition.key();
        const index = this.trsdos.getFileSectorPositions(dirEntry).findIndex(position => position.key() === key);
        if (index < 0 || index*SECTOR_SIZE >= original.length) {
            return original;
        }
        const expected = original.slice();
        expected.set(this.sysInfo.bytes.subarray(0, Math.min(SECTOR_SIZE, original.length - index*SECTOR_SIZE)),
            index*SECTOR_SIZE);
        return expected;
    }

    /**
     * Throw if the disk's name, date, master password and AUTO command, read after the change, aren't
     * what {@link setDiskInfo} meant them to be.
     *
     * @param newTrsdos the file system decoded after the change.
     * @param expected what the information must read as, which includes the fields that didn't change.
     */
    private verifyDiskInfo(newTrsdos: Trsdos, expected: TrsdosDiskInfo): void {
        const info = readTrsdosDiskInfo(newTrsdos, this.ruleSet);
        if (typeof info === "string") {
            throw new TrsdosWriteError(`After the change, the disk's information can't be read: ${info}`);
        }
        if (info.name !== expected.name) {
            throw new TrsdosWriteError(`After the change, the disk's name reads as "${info.name}" instead of "${expected.name}"`);
        }
        if (info.date !== expected.date) {
            throw new TrsdosWriteError(`After the change, the disk's date reads as "${info.date}" instead of "${expected.date}"`);
        }
        if (info.passwordHash !== expected.passwordHash) {
            throw new TrsdosWriteError("After the change, the disk's master password reads differently");
        }
        if (info.autoCommand !== expected.autoCommand) {
            throw new TrsdosWriteError(`After the change, the disk's AUTO command reads as "${info.autoCommand}" ` +
                `instead of "${expected.autoCommand}"`);
        }
    }

    /**
     * Compare the disk decoded after the change with the disk as it was, and throw if the
     * difference isn't exactly the files we deleted, added, renamed and changed the attributes of.
     */
    private verify(newTrsdos: Trsdos): void {
        // The layout.
        const oldTrsdos = this.trsdos;
        const layoutFields = [
            "version", "allocationSides", "granulesPerLump", "sectorsPerGranule", "dirLumpNumber",
            "granulesPerDir", "firstDataCylinder", "hitIgnored", "lumpCount",
        ] as const;
        for (const field of layoutFields) {
            if (oldTrsdos[field] !== newTrsdos[field]) {
                throw new TrsdosWriteError(`After the change, the disk's ${field} reads as ${newTrsdos[field]} ` +
                    `instead of ${oldTrsdos[field]}${this.emptyDirectoryHint()}`);
            }
        }

        // The files. The expected ones are the original ones, in order, less the deleted, under their
        // new names if renamed, and the added.
        const expectedEntries = this.directory.files.filter(dirEntry => !this.deleted.has(dirEntry));
        const newEntries = newTrsdos.getDirEntries(true);
        const expectedNames = [
            ...expectedEntries.map(dirEntry => this.currentName(dirEntry)),
            ...this.added.map(addedFile => addedFile.name),
        ];
        const newNames = newEntries.map(dirEntry => dirEntry.getFilename("/"));
        for (const name of expectedNames) {
            if (!newNames.includes(name)) {
                throw new TrsdosWriteError(`After the change, ${name} is missing`);
            }
        }
        for (const name of newNames) {
            if (!expectedNames.includes(name)) {
                throw new TrsdosWriteError(`After the change, ${name} is on the disk unexpectedly`);
            }
        }
        if (expectedNames.length !== newNames.length) {
            throw new TrsdosWriteError(`After the change, the disk has ${newNames.length} files ` +
                `instead of ${expectedNames.length}`);
        }

        // Each remaining file must read as before, except for the files that cover the directory
        // (DIR/SYS), whose contents are the sectors we've just changed. Files are matched by name,
        // since a new file can take a slot between old ones, and a damaged disk can have two files
        // of the same name, which are matched in directory order.
        const newEntriesByName = new Map<string, TrsdosDirEntry[]>();
        for (const newEntry of newEntries) {
            const name = newEntry.getFilename("/");
            newEntriesByName.set(name, [...newEntriesByName.get(name) ?? [], newEntry]);
        }
        for (const expectedEntry of expectedEntries) {
            const name = this.currentName(expectedEntry);
            const newEntry = newEntriesByName.get(name)?.shift();
            const attributes = this.attributeExpectations.get(expectedEntry);
            if (attributes !== undefined && newEntry !== undefined) {
                TrsdosWriter.verifyAttributes(name, attributes, newEntry);
            }
            if (this.coversDirectory(expectedEntry)) {
                continue;
            }
            const originalBinary = this.repairExpectation?.programsPastEof.get(expectedEntry) ??
                this.originalContents.get(expectedEntry);
            const expectedBinary = originalBinary === undefined ? undefined :
                this.withSystemInformation(expectedEntry, originalBinary);
            if (newEntry === undefined || expectedBinary === undefined ||
                !bytesEqual(expectedBinary, newTrsdos.readFile(newEntry))) {

                throw new TrsdosWriteError(`After the change, ${name} reads differently`);
            }
        }

        // Each added file must read back as given. Its name is unique among the others.
        for (const addedFile of this.added) {
            const newEntry = newEntriesByName.get(addedFile.name)?.shift();
            if (newEntry === undefined || !bytesEqual(addedFile.contents, newTrsdos.readFile(newEntry))) {
                throw new TrsdosWriteError(`After the change, ${addedFile.name} reads differently from what was added`);
            }
            if (addedFile.attributes !== undefined) {
                TrsdosWriter.verifyAttributes(addedFile.name, addedFile.attributes, newEntry);
            }
        }

        // The disk's name, date, master password and AUTO command.
        if (this.expectedDiskInfo !== undefined) {
            this.verifyDiskInfo(newTrsdos, this.expectedDiskInfo);
        }

        // What a repair promised.
        if (this.repairExpectation !== undefined) {
            TrsdosWriter.verifyRepair(newTrsdos, this.repairExpectation);
        }

        // No new problems.
        for (const key of TrsdosWriter.problemKeys(newTrsdos)) {
            if (!this.originalProblems.has(key)) {
                throw new TrsdosWriteError(`After the change, the disk has a new problem: ${key.substring(key.indexOf("|") + 1)}`);
            }
        }
    }
}
