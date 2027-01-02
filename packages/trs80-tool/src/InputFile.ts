import * as fs from "fs";
import * as path from "path";
import {
    type AchFile, achMethodToString, type ArcFile, BasicDialect, CassetteFile,
    CassetteSpeed,
    type CpmCompressedFile,
    cpmCompressionToString,
    type LbrFile,
    type LzhFile,
    type DecompressedContents,
    FileDamage,
    findCpmTextEnd,
    Trs80File,
    BootTrackDos, Cpm, CpmFile, type CpmVerifiedLayout, MicroDos, MicroDosFile, ModelIITrsdos, ModelIITrsdosDirEntry, Trsdos, TrsdosDirEntry, TrsdosII,
    TrsdosIIFile, TrsdosIIFileType, TrsdosIIRecordType, UcsdPascal, UcsdPascalFile, MmsForth, MmsForthBlock, mmsForthTextToHost, XenixTar, XenixTarFile, XenixFs, XenixFsFile, Mnfs, MnfsEntry, decodeFloppyFileSystem, type FloppyDisk, type KnownFloppyFileSystem,
    decodeTrs80CassetteFile, decodeTrs80File, findHardDiskPartitions, guessBasicDialect, getTrs80FileExtension, isFloppy, isHardDisk, knownTrsdosPassword, microDosFileTypeToString, trsdosIIProtectionLevelToString,
    trsdosAccessPasswordHoldsTimeStamp, trsdosBasicDialect, trsdosDateFormHasTimes, deletedFileEvidenceToJsonName, deletedFileStatusToJsonName,
    findTrsdosDeletedFiles, identifyTrsdosRuleSet, isDeletedFileExtractable, whyDeletedFileCantBeRestored, type DeletedFileStatusJsonName, type SectorPosition, type TrsdosDeletedFile,
    DatePrecision, describeMnfsSizeMismatch, describeShortHardDisk, type DecodedPartition, type HdvHardDisk, TrsdosDeletedKind, trsdosProtectionLevelToString, ucsdPascalFileKindToString, ucsdPascalTextToHost, uncompressFile, RawHardDisk} from "trs80-base";
import {Decoder, Program, Tape, readWavFile } from "trs80-cassette";
import {decodeWithCpmFormat, fileNameMatchesPattern, mnfsPathMatchesPattern, parseDeletedFileSpec} from "trs80-disk";
import {assertNever} from "z80-base";
import {TRS80_FLOPPY_LOGGER} from "z80-logger";
import {
    hostFileError, ToolError, type PatternSelection, formatDate, jsonDate, modelIITrsdosFlagsString, trsdosIIFlagsString, xenixTarModeString,
    xenixTarTypeLetter, xenixFsModeString, selectByPatterns, mnfsAttributesString, mnfsTimeToJsonString, mnfsTimeToListingString, pluralizeWithCount,
} from "./utils.js";
import {colorDate} from "./lscolors.js";
import type {ArcFileJson, CassetteFileJson, ContainerJson, GranuleExtentJson, MnfsFileJson, TrsdosFileJson, TrsdosIIFileJson, XenixFileJson, XenixTarFileJson} from "./json.js";

/**
 * What a deleted file's directory entry says, and whether its data is still there. Not tied to a file system,
 * so that any one that can list deleted files can fill it in.
 */
export interface DeletedFileInfo {
    /** How the entry was found: "killed", or "unreachable" for an entry that the directory doesn't reach. */
    kind: "killed" | "unreachable";
    /** Whether the file's data is still there, judged from allocation alone. */
    status: DeletedFileStatusJsonName;
    /** Whether byte 0 of the entry was 00, so that its attributes may have been lost (see DeletedFileJson). */
    attributesUnknown: boolean;
    /** The names of the live files that hold the deleted file's data now. */
    overwrittenBy: string[];
    /** The names of other deleted files that claim the same data. */
    conflictsWith: string[];
    /** Whether some of the file's granules are locked out, which counts against it (see TrsdosDeletedFile). */
    lockedOut: boolean;
    /** Whether the entry records extents but a size of 0, so that the file's end is unknown. */
    sizeUnknown: boolean;
    /** Whether "extract --deleted" writes the file (see DeletedFileJson). */
    extractable: boolean;
    /** What the status rests on: the file's bytes as well as allocation, or allocation alone (see DeletedFileJson). */
    evidence: "content" | "allocation";
    /** What the content check said, such as "CMD checked", or undefined if there's nothing to say. */
    contentNote: string | undefined;
    /**
     * Why "disk IMAGE unkill" would refuse the file, from the file and the directory alone (see DeletedFileJson), or
     * undefined if it would restore it.
     */
    unkillRefusal?: string | undefined;
    /** Where the file's primary directory entry is. */
    directorySlot: {
        /** The entry's number in the directory. */
        hitIndex: number;
        /** The directory sector that holds the entry. */
        sector: SectorPosition;
        /** The offset of the entry in that sector. */
        offset: number;
    };
}

/**
 * The note that "dir" shows at the end of a deleted file's line, and that "extract" gives for a deleted file that
 * it skips, such as "deleted, overwritten by LABELS.BAS".
 */
export function deletedFileNote(deleted: DeletedFileInfo): string {
    const contentNote = deleted.contentNote;
    let status: string;
    switch (deleted.status) {
        case "recoverable":
            switch (deleted.evidence) {
                case "content":
                    status = contentNote === undefined ? "recoverable" : "recoverable (" + contentNote + ")";
                    break;

                case "allocation":
                    status = "probably recoverable";
                    break;

                default:
                    assertNever(deleted.evidence);
            }
            break;

        case "doubtful":
            status = "probably recoverable (GAT marks it used, no file owns it)";
            break;

        case "conflict":
            status = "conflicts with " + deleted.conflictsWith.join(", ");
            break;

        case "partlyOverwritten":
            status = "partly overwritten" + overwrittenByText(deleted) + contentNoteText(deleted);
            break;

        case "overwritten":
            status = "overwritten" + overwrittenByText(deleted) + contentNoteText(deleted);
            break;

        default:
            assertNever(deleted.status);
    }

    let prefix: string;
    switch (deleted.kind) {
        case "killed":
            prefix = "deleted, ";
            break;

        case "unreachable":
            prefix = "unreachable entry, ";
            break;

        default:
            assertNever(deleted.kind);
    }

    const sizeNote = deleted.sizeUnknown ? ", size unknown (partial write)" : "";
    return prefix + status + sizeNote;
}

/**
 * Why "extract" skips a deleted file: its note, plus ", damaged" when damage is the only reason (the note
 * already says every other reason).
 *
 * @param deleted the deleted file.
 * @param damaged whether reading the file reported damage.
 */
export function deletedFileSkipReason(deleted: DeletedFileInfo, damaged: boolean): string {
    let onlyDamageStopsIt: boolean;
    switch (deleted.status) {
        case "recoverable":
        case "doubtful":
            onlyDamageStopsIt = damaged && !deleted.sizeUnknown;
            break;

        case "conflict":
        case "partlyOverwritten":
        case "overwritten":
            onlyDamageStopsIt = false;
            break;

        default:
            assertNever(deleted.status);
    }

    return deletedFileNote(deleted) + (onlyDamageStopsIt ? ", damaged" : "");
}

/**
 * What a content check adds to the end of a note about a file that's overwritten: "; sector 7 holds FORMAT's fill",
 * or ": sector 7 holds FORMAT's fill" when no live file or locked-out granule has been named before it.
 */
function contentNoteText(deleted: DeletedFileInfo): string {
    if (deleted.contentNote === undefined) {
        return "";
    }
    const namesSomething = deleted.overwrittenBy.length > 0 || deleted.lockedOut;
    return (namesSomething ? "; " : ": ") + deleted.contentNote;
}

/**
 * What follows "overwritten" in a deleted file's note: " by A.BAS, B.CMD", with "locked-out granules" as the last
 * item if some of its granules are locked out (and as the only thing, after a colon, if no live file holds any).
 * It's empty if neither names anything, as when only the file's content showed that it was overwritten.
 */
function overwrittenByText(deleted: DeletedFileInfo): string {
    const names = deleted.overwrittenBy;
    if (!deleted.lockedOut) {
        // A file whose content check found fill has no live owner to name.
        return names.length === 0 ? "" : " by " + names.join(", ");
    }
    if (names.length === 0) {
        return ": locked-out granules";
    }
    return " by " + (names.length === 1 ? names[0] + " and" : names.join(", ") + ", and") + " locked-out granules";
}

/**
 * Whether a deleted file's data may have been overwritten, which "dir" shows in the error color.
 */
export function deletedFileIsOverwritten(deleted: DeletedFileInfo): boolean {
    return deleted.status === "overwritten" || deleted.status === "partlyOverwritten";
}

/**
 * The lowercase names of the live files (not the deleted ones), for finding a deleted file whose name a live one
 * shares. See {@link deletedFileNeedsSuffix}.
 */
export function liveFileNames(inFiles: InputFile[]): Set<string> {
    return new Set(inFiles.filter(inFile => inFile.deleted === undefined)
        .map(inFile => inFile.filename.toLowerCase()));
}

/**
 * Whether "extract" adds " [DELETED]" to a file's output name: it's deleted and either the user asked
 * for it (--mark-deleted) or a live file on the same disk has the same name, ignoring case, so that a
 * later extraction of the live files into the same directory can't clash with it.
 *
 * @param inFile the file.
 * @param markDeleted whether --mark-deleted was given.
 * @param liveNames the lowercase names of the live files, from {@link liveFileNames}.
 */
export function deletedFileNeedsSuffix(inFile: InputFile, markDeleted: boolean,
                                       liveNames: ReadonlySet<string>): boolean {

    return inFile.deleted !== undefined && (markDeleted || liveNames.has(inFile.filename.toLowerCase()));
}

/**
 * Whether "extract" writes the file. Live files are always written, and a deleted file only if its
 * data looks whole (see DeletedFileInfo.extractable), or, with --include-partial, if it's partly overwritten
 * or shares space with another deleted file and its size is known. A file that's wholly overwritten is never
 * written.
 *
 * @param inFile the file.
 * @param includePartial whether --include-partial was given.
 */
export function deletedFileIsExtractable(inFile: InputFile, includePartial = false): boolean {
    const deleted = inFile.deleted;
    if (deleted === undefined || deleted.extractable) {
        return true;
    }
    if (!includePartial || deleted.sizeUnknown) {
        return false;
    }

    switch (deleted.status) {
        case "conflict":
        case "partlyOverwritten":
            return true;

        case "recoverable":
        case "doubtful":
        case "overwritten":
            return false;

        default:
            assertNever(deleted.status);
    }
}

/**
 * Choose among deleted files, for "extract --deleted". Each pattern may end in "@" and a directory slot, which
 * restricts that pattern to the deleted files in that slot (see {@link parseDeletedFileSpec}). Otherwise this
 * works as {@link selectInputFiles} does.
 *
 * @param deletedFiles the deleted files to choose from (not the live ones).
 * @param patterns the patterns to match, or an empty array to choose every file.
 * @param wildcardsMatchSystemFiles see {@link selectInputFiles}.
 * @return the chosen files, each once and in their original order, and the first pattern (as the user spelled it,
 * with its "@" and slot) that matched no file.
 */
export function selectDeletedInputFiles(deletedFiles: InputFile[], patterns: string[],
                                        wildcardsMatchSystemFiles = true): PatternSelection<InputFile> {

    if (patterns.length === 0) {
        return selectInputFiles(deletedFiles, patterns, wildcardsMatchSystemFiles);
    }

    const chosen = new Set<InputFile>();
    let unmatchedPattern: string | undefined = undefined;
    let unmatchedOnlySystem = false;
    for (const userPattern of patterns) {
        const {pattern, slot} = parseDeletedFileSpec(userPattern);
        const candidates = slot === undefined ? deletedFiles :
            deletedFiles.filter(inFile => inFile.deleted?.directorySlot.hitIndex === slot);
        const selection = selectInputFiles(candidates, [pattern], wildcardsMatchSystemFiles);
        for (const inFile of selection.selected) {
            chosen.add(inFile);
        }
        if (selection.unmatchedPattern !== undefined && unmatchedPattern === undefined) {
            unmatchedPattern = userPattern;
            unmatchedOnlySystem = selection.unmatchedOnlySystem;
        }
    }

    return {
        selected: deletedFiles.filter(inFile => chosen.has(inFile)),
        unmatchedPattern,
        unmatchedOnlySystem,
    };
}

/**
 * Information about each input file.
 */
export class InputFile {
    // Filename in local (Linux/MacOS) style.
    public readonly filename: string;
    // The raw binary, before decoding.
    public binary: Uint8Array;
    // The decoded program.
    public trs80File: Trs80File;
    // What's wrong with the file, or undefined if nothing is, or if the file didn't come from a floppy.
    public damage: FileDamage | undefined;
    // Why the file's contents can't be read, in which case the binary is empty, or undefined if they can.
    public unreadable: string | undefined = undefined;
    // Set for a deleted file (listed only on request), undefined for a live one.
    public deleted: DeletedFileInfo | undefined = undefined;

    constructor(filename: string, binary: Uint8Array, trs80File: Trs80File, damage?: FileDamage) {
        this.filename = filename;
        this.binary = binary;
        this.trs80File = trs80File;
        this.damage = damage !== undefined && damage.isDamaged() ? damage : undefined;
    }

    /**
     * Set the Trs80File for this input file.
     */
    public setFile(trs80File: Trs80File): void {
        this.trs80File = trs80File;
    }

    /**
     * Optional cassette speed, if applicable.
     */
    public getSpeed(): CassetteSpeed | undefined {
        return undefined;
    }

    /**
     * Optional date, if applicable.
     */
    public getDate(): Date | undefined {
        return undefined;
    }

    /**
     * How much of getDate() is meaningful. Only meaningful when getDate() is defined. A subclass overrides this
     * to say what its container records; the base is an exact instant, as a host file's time is.
     */
    public getDatePrecision(): DatePrecision {
        return DatePrecision.MOMENT;
    }

    /**
     * The logical record length that the container records for the file, 1 to 256, or undefined if it records none.
     * A subclass overrides this.
     */
    public getRecordLength(): number | undefined {
        return undefined;
    }

    /**
     * The date for JSON output (see jsonDate()), or undefined if the file has none. A subclass
     * overrides this to format its date the way getDirExtras() does.
     */
    public getJsonDate(): string | undefined {
        return undefined;
    }

    /**
     * The size to show in a directory listing, or undefined if the file is unreadable and nothing records its size. A
     * subclass overrides this if its container does.
     */
    public getListedSize(): number | undefined {
        return this.unreadable === undefined ? this.binary.length : undefined;
    }

    /**
     * Any extra columns to include in a directory listing.
     */
    public getDirExtras(): string[] {
        return [];
    }

    /**
     * The attributes of the file that depend on the container that it came from, for JSON output.
     * A subclass overrides this to return an object with one field named after its container.
     * The base class is for inputs that weren't in a container, which have none.
     */
    public getJsonContainer(): ContainerJson {
        return {};
    }

    /**
     * The file's contents converted to host text, or undefined if the file isn't a kind that
     * needs conversion. A subclass overrides this (see UcsdPascalInputFile).
     */
    public getHostText(): Uint8Array | undefined {
        return undefined;
    }

    /**
     * The bytes that "extract" writes. Normally the same as the raw binary, but text files that
     * have a host text version (see getHostText()) are converted to it.
     *
     * @param convertText whether to convert text files to host text.
     */
    public getExtractedBinary(convertText: boolean): Uint8Array {
        return (convertText ? this.getHostText() : undefined) ?? this.binary;
    }

    /**
     * Whether the container marks the file as a system file. A subclass overrides this. Wildcards
     * don't select system files (see selectInputFiles()).
     */
    public isSystemFile(): boolean {
        return false;
    }

    /**
     * Whether a "/" in the filename separates directories, which extract recreates. Only on
     * file systems that have directories; elsewhere a "/" is just a character of the name.
     */
    public hasDirectories(): boolean {
        return false;
    }

    /**
     * Whether the file's name matches a pattern (see fileNameMatchesPattern()). File systems whose names have their
     * own rules override this.
     *
     * @param pattern the pattern to match.
     */
    public matchesPattern(pattern: string): boolean {
        return fileNameMatchesPattern(this.filename, this.hasDirectories(), pattern);
    }

    /**
     * What may be wrong with the file even though it decoded, as a clause, or undefined if nothing is. This version
     * goes by the contents alone (see Trs80File's getWarning()).
     */
    public getWarning(): string | undefined {
        return this.trs80File.getWarning();
    }
}

/**
 * What "dir" shows after the size of a file from a cassette: its speed, and its name on the tape if it has one.
 */
function cassetteDirExtras(speed: CassetteSpeed, trs80File: Trs80File): string[] {
    const extras = [speed.nominalBaud + " baud"];
    const tapeName = trs80File.getTapeName();
    if (tapeName !== undefined) {
        extras.push("name " + tapeName);
    }
    return extras;
}

/**
 * The part of the JSON of a file from a cassette that comes from its contents: its name on the tape if it has
 * one, a system program's blocks, and how far a Basic program's lines link up.
 */
function cassetteContentsJson(trs80File: Trs80File):
    Pick<CassetteFileJson, "name" | "blocks" | "badChecksums" | "linkedLines" | "linksComplete"> {

    const name = trs80File.getTapeName();
    const links = trs80File.className === "BasicProgram" ? trs80File.getLineLinks() : undefined;
    return {
        ...(name === undefined ? {} : {name}),
        ...(trs80File.className !== "SystemProgram" ? {} :
            {blocks: trs80File.chunks.length, badChecksums: trs80File.getBadChecksumCount()}),
        ...(links === undefined ? {} : {linkedLines: links.lines, linksComplete: links.complete}),
    };
}

/**
 * Input file that came from an audio file.
 */
export class WavInputFile extends InputFile {
    public readonly program: Program;

    constructor(program: Program) {
        const trs80File = decodeTrs80CassetteFile(program.binary, false);
        const filename = program.getPseudoFilename() + getTrs80FileExtension(trs80File);
        super(filename, program.binary, trs80File);
        this.program = program;
    }

    public override getDirExtras(): string[] {
        return cassetteDirExtras(this.program.speed, this.trs80File);
    }

    /**
     * Also warns about bits that couldn't be read from the audio.
     */
    public override getWarning(): string | undefined {
        const badBits = this.program.countBitErrors();
        const warnings = [super.getWarning(), badBits === 0 ? undefined : pluralizeWithCount(badBits, "bad bit")]
            .filter(warning => warning !== undefined);
        return warnings.length === 0 ? undefined : warnings.join(", ");
    }

    public override getSpeed(): CassetteSpeed | undefined {
        return this.program.speed;
    }

    /**
     * The baud rate, where on the tape the program was, and what its contents say about it.
     */
    public override getJsonContainer(): ContainerJson {
        const bitErrors = this.program.getBitErrors();
        return {
            cassette: {
                baud: this.program.speed.nominalBaud,
                track: this.program.trackNumber,
                copy: this.program.copyNumber,
                ...this.program.getRecordedFrames(),
                badBits: bitErrors.length,
                ...(bitErrors.length === 0 ? {} : {
                    badBitPositions: bitErrors.map(({frame, byteIndex}) =>
                        ({frame, ...(byteIndex === undefined ? {} : {offset: byteIndex})})),
                }),
                ...cassetteContentsJson(this.trs80File),
            },
        };
    }
}

/**
 * Input file that came from a CAS file.
 */
export class CasInputFile extends InputFile {
    public readonly cassetteFile: CassetteFile;

    constructor(filename: string, cassetteFile: CassetteFile) {
        super(filename, cassetteFile.binary, cassetteFile.file);
        this.cassetteFile = cassetteFile;
    }

    public override getDirExtras(): string[] {
        return cassetteDirExtras(this.cassetteFile.speed, this.trs80File);
    }

    public override getSpeed(): CassetteSpeed | undefined {
        return this.cassetteFile.speed;
    }

    /**
     * The baud rate, and what the file's contents say about it.
     */
    public override getJsonContainer(): ContainerJson {
        return {
            cassette: {
                baud: this.cassetteFile.speed.nominalBaud,
                ...cassetteContentsJson(this.trs80File),
            },
        };
    }
}

/**
 * The size of a CP/M record, in bytes.
 */
const CPM_RECORD_SIZE = 128;

/**
 * What's wrong with the contents of a file from an archive, if anything.
 *
 * @param contents the decompressed contents, or undefined if they couldn't be decompressed at all.
 * @param problem what it means for the contents not to be valid.
 */
function decompressionDamage(contents: DecompressedContents | undefined, problem: string): FileDamage {
    const damage = new FileDamage();
    if (contents !== undefined && !contents.isValid) {
        damage.contentErrors.push(problem);
    }
    return damage;
}

/**
 * Why a file is unreadable that's compressed in a way that we can't undo.
 *
 * @param compression the name of the compression, such as "crushed".
 */
function unsupportedCompressionMessage(compression: string): string {
    return "compressed in a way that isn't supported (" + compression + ")";
}

/**
 * Input file that came from an ARC archive, or from another archive whose files have the same attributes.
 */
export class ArcInputFile extends InputFile {
    public readonly arcFile: ArcFile | LzhFile;

    constructor(arcFile: ArcFile | LzhFile, problem = "bad CRC, or it has a password") {
        const contents = arcFile.decompress();
        const binary = contents?.binary ?? new Uint8Array(0);
        super(arcFile.filename, binary, decodeTrs80File(binary, { filename: arcFile.filename }),
            decompressionDamage(contents, problem));
        this.arcFile = arcFile;
        if (contents === undefined) {
            this.unreadable = unsupportedCompressionMessage(arcFile.getMethodName());
        }
    }

    /**
     * The original size that the archive records.
     */
    public override getListedSize(): number {
        return this.arcFile.originalSize;
    }

    /**
     * The date and time, blank for a file that has none, padded to line up.
     */
    public override getDirExtras(): string[] {
        const date = this.arcFile.date;
        return [colorDate((date === undefined ? "" : formatDate(date, false, true)).padEnd(16, " "))];
    }

    /**
     * When the file was last written.
     */
    public override getDate(): Date | undefined {
        return this.arcFile.date;
    }

    /**
     * The archive has a date and time with no time zone.
     */
    public override getDatePrecision(): DatePrecision {
        return DatePrecision.MINUTE;
    }

    /**
     * The date and time.
     */
    public override getJsonDate(): string | undefined {
        const date = this.arcFile.date;
        return date === undefined ? undefined : jsonDate(date, false, true);
    }

    /**
     * How the file is compressed.
     */
    public override getJsonContainer(): ContainerJson {
        return {
            arc: this.getArcJson(),
        };
    }

    /**
     * The attributes that ARC and LZH archives both have.
     */
    protected getArcJson(): ArcFileJson {
        return {
            method: this.arcFile.getMethodName(),
            compressedSize: this.arcFile.compressedBinary.length,
            originalSize: this.arcFile.originalSize,
        };
    }
}

/**
 * Input file that came from an LZH archive.
 */
export class LzhInputFile extends ArcInputFile {
    constructor(lzhFile: LzhFile) {
        super(lzhFile, "bad CRC");
    }

    /**
     * The same attributes as for an ARC archive, under the archive's own name.
     */
    public override getJsonContainer(): ContainerJson {
        return {
            lzh: this.getArcJson(),
        };
    }
}

/**
 * Input file that came from an ACH archive.
 */
export class AchInputFile extends InputFile {
    public readonly achFile: AchFile;

    constructor(achFile: AchFile) {
        const contents = achFile.decompress();
        super(achFile.filename, contents.binary, decodeTrs80File(contents.binary, { filename: achFile.filename }),
            decompressionDamage(contents, "the file ends too early"));
        this.achFile = achFile;
    }

    /**
     * The archive keeps this so that it can restore it.
     */
    public override getRecordLength(): number {
        return this.achFile.recordLength;
    }

    /**
     * How the file is compressed.
     */
    public override getJsonContainer(): ContainerJson {
        return {
            ach: {
                method: achMethodToString(this.achFile.method),
                compressedSize: this.achFile.compressedBinary.length,
                originalSize: this.achFile.originalSize,
            },
        };
    }
}

/**
 * End a text file that's stored as whole CP/M records at its Ctrl-Z, as is done for the files on a CP/M disk.
 *
 * @param binary the contents of the file.
 * @param filename the name of the file, whose extension helps decide whether it's text.
 */
function trimCpmText(binary: Uint8Array, filename: string): Uint8Array {
    const wholeRecords = binary.length % CPM_RECORD_SIZE === 0;
    return wholeRecords ? binary.subarray(0, findCpmTextEnd(binary, path.extname(filename).substring(1))) : binary;
}

/**
 * Input file that came from an LBR library.
 */
export class LbrInputFile extends InputFile {
    public readonly lbrFile: LbrFile;
    /** Whether to list dates, which some libraries have none of. */
    private readonly showDate: boolean;

    /**
     * @param lbrFile the file.
     * @param showDate whether to list dates.
     * @param cpmWholeRecords whether to keep whole 128-byte records instead of ending text files at Ctrl-Z.
     */
    constructor(lbrFile: LbrFile, showDate: boolean, cpmWholeRecords: boolean) {
        const filename = lbrFile.filename;
        // A file whose exact size the library has is never trimmed.
        const binary = lbrFile.wholeRecords && !cpmWholeRecords ? trimCpmText(lbrFile.binary, filename) :
            lbrFile.binary;
        const damage = new FileDamage();
        if (lbrFile.cutShort) {
            damage.contentErrors.push("the library ends before the file does");
        } else if (lbrFile.crcIsValid === false) {
            damage.contentErrors.push("bad CRC");
        }
        super(filename, binary, decodeTrs80File(binary, { filename }), damage);
        this.lbrFile = lbrFile;
        this.showDate = showDate;
    }

    /**
     * The date, and the time if the library has them, if they're shown, blank for a file that has none, padded to line
     * up.
     */
    public override getDirExtras(): string[] {
        const date = this.getDate();
        const hasTime = this.lbrFile.datesHaveTimes;
        return this.showDate ?
            [colorDate((date === undefined ? "" : formatDate(date, false, hasTime)).padEnd(hasTime ? 16 : 10, " "))] : [];
    }

    /**
     * When the file was last changed, or else created.
     */
    public override getDate(): Date | undefined {
        return this.lbrFile.updated ?? this.lbrFile.created;
    }

    /**
     * The library has a date, and maybe a time, with no time zone.
     */
    public override getDatePrecision(): DatePrecision {
        return this.lbrFile.datesHaveTimes ? DatePrecision.MINUTE : DatePrecision.DAY;
    }

    /**
     * The date, and the time if there is one.
     */
    public override getJsonDate(): string | undefined {
        const date = this.getDate();
        return date === undefined ? undefined : jsonDate(date, false, this.lbrFile.datesHaveTimes);
    }

    /**
     * Both dates.
     */
    public override getJsonContainer(): ContainerJson {
        const hasTime = this.lbrFile.datesHaveTimes;
        return {
            lbr: {
                ...stampJson("created", this.lbrFile.created, hasTime),
                ...stampJson("updated", this.lbrFile.updated, hasTime),
            },
        };
    }
}

/**
 * The file that was squeezed, crunched, or compressed by CRLZH, which has its original name.
 */
export class CpmCompressedInputFile extends InputFile {
    public readonly compressedFile: CpmCompressedFile;

    /**
     * @param compressedFile the compressed file.
     * @param cpmWholeRecords whether to keep whole 128-byte records instead of ending text files at Ctrl-Z.
     */
    constructor(compressedFile: CpmCompressedFile, cpmWholeRecords: boolean) {
        const filename = compressedFile.originalFilename;
        const contents = compressedFile.decompress();
        const records = contents?.binary ?? new Uint8Array(0);
        const binary = cpmWholeRecords ? records : trimCpmText(records, filename);
        super(filename, binary, decodeTrs80File(binary, { filename }), decompressionDamage(contents, "bad checksum"));
        this.compressedFile = compressedFile;
        if (contents === undefined) {
            this.unreadable = unsupportedCompressionMessage(cpmCompressionToString(compressedFile.compression));
        }
    }

    /**
     * How the file is compressed.
     */
    public override getJsonContainer(): ContainerJson {
        return { cpmCompressed: { method: cpmCompressionToString(this.compressedFile.compression) } };
    }
}

/**
 * Which BASIC to read tokenized programs on a disk as.
 */
export interface BasicChoice {
    /** The BASIC of the disk's DOS, or the one the user chose. */
    dialect: BasicDialect;

    /**
     * Whether the user chose the BASIC, so that it's used for every program. Otherwise a program whose bytes
     * clearly belong to the other BASIC is read as that one (see guessBasicDialect()), since a disk can hold
     * programs from either.
     */
    forced: boolean;
}

/**
 * A TRSDOS directory entry's date for JSON output: "YYYY-MM-DD", with "THH:MM" if the entry has a time
 * stamp, or only "YYYY-MM" where the DOS records no day (such as TRSDOS 1.3), rather than making up the day. Undefined
 * if the entry has no date (see TrsdosDirEntry.hasDate()). Both "dir --json" (FileJson.date) and the "disk" command's
 * attributes use it, so that they agree.
 *
 * @param dirEntry the file's primary directory entry.
 */
export function trsdosDirEntryJsonDate(dirEntry: TrsdosDirEntry): string | undefined {
    const date = dirEntry.getDate();
    if (date === undefined) {
        return undefined;
    }

    if (dirEntry.day === 0) {
        return jsonDate(date, false, false).substring(0, 7);
    }

    const hasTime = dirEntry.hour !== undefined && dirEntry.minute !== undefined;
    return jsonDate(date, false, hasTime);
}

/**
 * What the tool reports about a deleted file of a TRSDOS-family disk.
 */
function trsdosDeletedFileInfo(trsdos: Trsdos, deletedFile: TrsdosDeletedFile, damaged: boolean,
                               liveNames: ReadonlySet<string>): DeletedFileInfo {

    let kind: DeletedFileInfo["kind"];
    switch (deletedFile.kind) {
        case TrsdosDeletedKind.KILLED:
            kind = "killed";
            break;

        case TrsdosDeletedKind.UNREACHABLE:
            kind = "unreachable";
            break;

        default:
            assertNever(deletedFile.kind);
    }

    const location = trsdos.getDirEntryLocation(deletedFile.hitIndex);
    return {
        kind,
        status: deletedFileStatusToJsonName(deletedFile.status),
        attributesUnknown: deletedFile.attributesUnknown,
        overwrittenBy: deletedFile.overwrittenBy.map(dirEntry => dirEntry.getFilename(".")),
        conflictsWith: deletedFile.conflictsWith.map(dirEntry => dirEntry.getFilename(".")),
        lockedOut: deletedFile.lockedOut,
        sizeUnknown: deletedFile.sizeUnknown,
        extractable: isDeletedFileExtractable(deletedFile, damaged),
        evidence: deletedFileEvidenceToJsonName(deletedFile.evidence),
        contentNote: deletedFile.contentNote,
        unkillRefusal: whyDeletedFileCantBeRestored(deletedFile, damaged, identifyTrsdosRuleSet(trsdos).ruleSet, liveNames),
        directorySlot: {hitIndex: deletedFile.hitIndex, sector: location.sectorPosition, offset: location.offset},
    };
}

/**
 * Input file that came from a TRSDOS floppy, or from a partition of a hard disk.
 */
export class TrsdosInputFile extends InputFile {
    public readonly trsdos: Trsdos;
    public readonly dirEntry: TrsdosDirEntry;
    // The directory that holds the file, ending in "/", or an empty string if it's not in one.
    // Hard disk partitions are directories.
    private readonly directory: string;

    /**
     * @param trsdos the file system that holds the file.
     * @param dirEntry the file's directory entry.
     * @param directory the directory to put the file in, ending in "/", or an empty string for none.
     * @param basicChoice which BASIC to read a tokenized program as. Default is the one that the file
     * system's DOS runs, unless the file's bytes say otherwise.
     * @param deletedFile the deleted file that dirEntry is the entry of, or undefined for a live file.
     * @param liveNames the upper-case names (with "/") of the file system's live files, for a deleted file to find
     * out whether one has its name.
     */
    constructor(trsdos: Trsdos, dirEntry: TrsdosDirEntry, directory = "", basicChoice?: BasicChoice,
                deletedFile?: TrsdosDeletedFile, liveNames: ReadonlySet<string> = new Set()) {

        const name = dirEntry.getFilename(".");
        // A deleted file was read, and checked, when it was found.
        const {binary, damage} = deletedFile !== undefined ? deletedFile.contents : trsdos.readFileWithDamage(dirEntry);
        const choice = basicChoice ?? {dialect: trsdosBasicDialect(trsdos), forced: false};
        const basicDialect = choice.forced ? choice.dialect : guessBasicDialect(binary) ?? choice.dialect;
        const trs80File = decodeTrs80File(binary, { filename: name, basicDialect });
        super(directory + name, binary, trs80File, damage);
        this.trsdos = trsdos;
        this.dirEntry = dirEntry;
        this.directory = directory;
        if (deletedFile !== undefined) {
            // Overwritten sectors don't count against extractability: the status says so already.
            this.deleted = trsdosDeletedFileInfo(trsdos, deletedFile, damage.hasReadProblems(), liveNames);
        }
    }

    /**
     * Whether the file is a system file.
     */
    public override isSystemFile(): boolean {
        return this.dirEntry.isSystemFile();
    }

    /**
     * Only if the file is in a directory (a hard disk partition's).
     */
    public override hasDirectories(): boolean {
        return this.directory !== "";
    }

    public override getDirExtras(): string[] {
        // Pad the dates to line up: "DD/MM/YYYY", plus " HH:MM" on disks with time stamps, where
        // some files have only a date. TRSDOS 1.3's system files have no date.
        const date = this.dirEntry.getFullDateString().padEnd(trsdosDateFormHasTimes(this.trsdos.dateForm) ? 16 : 10, " ");
        return [
            colorDate(date),
            trsdosProtectionLevelToString(this.dirEntry.getProtectionLevel(), this.trsdos.protectionNames),
        ];
    }

    public override getDate(): Date | undefined {
        return this.dirEntry.getDate();
    }

    /**
     * The precision that the container recorded the date with.
     */
    public override getDatePrecision(): DatePrecision {
        return this.dirEntry.getDatePrecision();
    }

    /**
     * The file's logical record length, from its directory entry.
     */
    public override getRecordLength(): number | undefined {
        return this.dirEntry.lrl;
    }

    /**
     * The date, with the time only if the entry has one (only some disks have time stamps), and without
     * the day where the DOS records none. See trsdosDirEntryJsonDate().
     */
    public override getJsonDate(): string | undefined {
        return trsdosDirEntryJsonDate(this.dirEntry);
    }

    /**
     * The protection level and where the file is on the disk.
     */
    public override getJsonContainer(): ContainerJson {
        // Follow the chain of directory entries to collect all extents.
        const extents: GranuleExtentJson[] = [];
        for (let dirEntry: TrsdosDirEntry | undefined = this.dirEntry; dirEntry !== undefined;
             dirEntry = dirEntry.nextDirEntry) {

            for (const extent of dirEntry.extents) {
                extents.push({
                    cylinder: extent.cylinderNumber,
                    granule: extent.granuleOffset,
                    granuleCount: extent.granuleCount,
                });
            }
        }

        const dirEntry = this.dirEntry;
        const version = this.trsdos.version;
        const trsdos: TrsdosFileJson = {
            osFile: dirEntry.isSystemFile(),
            hidden: dirEntry.isHidden(),
            protection: trsdosProtectionLevelToString(dirEntry.getProtectionLevel(), this.trsdos.protectionNames),
            extents,
            timeStampsReplaceAccessPassword: trsdosAccessPasswordHoldsTimeStamp(this.trsdos),
        };
        if (dirEntry.updatePassword !== undefined) {
            trsdos.updatePasswordHash = dirEntry.updatePassword;
        }
        if (dirEntry.accessPassword !== undefined) {
            trsdos.accessPasswordHash = dirEntry.accessPassword;
        }
        const updatePassword = knownTrsdosPassword(dirEntry.updatePassword, version);
        if (updatePassword !== undefined) {
            trsdos.updatePassword = updatePassword;
        }
        const accessPassword = knownTrsdosPassword(dirEntry.accessPassword, version);
        if (accessPassword !== undefined) {
            trsdos.accessPassword = accessPassword;
        }
        if (dirEntry.storedByte0 !== undefined) {
            trsdos.entryByte0 = dirEntry.storedByte0;
        }
        if (dirEntry.storedByte1 !== undefined) {
            trsdos.entryByte1 = dirEntry.storedByte1;
        }

        return { trsdos };
    }
}

/**
 * A CP/M 3 stamp or an LBR library's date as a JSON field, or nothing if the file doesn't have that one.
 */
function stampJson(key: "created" | "accessed" | "updated", date: Date | undefined, hasTime = true):
    Record<string, string> {

    return date === undefined ? {} : {[key]: jsonDate(date, false, hasTime)};
}

/**
 * Input file that came from a CP/M floppy.
 */
export class CpmInputFile extends InputFile {
    public readonly cpm: Cpm;
    public readonly cpmFile: CpmFile;
    // Whether to list the user number, which only matters if some files aren't user 0.
    private readonly showUser: boolean;

    constructor(cpm: Cpm, cpmFile: CpmFile, showUser: boolean, wholeRecords = false) {
        const filename = cpmFile.getFilename(".");
        const {binary, damage} = cpm.readFileWithDamage(cpmFile, wholeRecords);
        const trs80File = decodeTrs80File(binary, { filename });
        super(filename, binary, trs80File, damage);
        this.cpm = cpm;
        this.cpmFile = cpmFile;
        this.showUser = showUser;
    }

    /**
     * Whether the file is a system file.
     */
    public override isSystemFile(): boolean {
        return this.cpmFile.isSystemFile();
    }

    /**
     * The date and time (only on a CP/M 3 disk with date stamps and a label, blank for a file that has none, padded
     * to line up), the user number if it's shown, and the attributes.
     */
    public override getDirExtras(): string[] {
        const extras: string[] = [];
        if (this.cpm.hasDateStamps && this.cpm.label !== undefined) {
            const date = this.getDate();
            extras.push(colorDate((date === undefined ? "" : formatDate(date, false, true)).padEnd(16, " ")));
        }
        if (this.showUser) {
            extras.push(("user " + this.cpmFile.user).padEnd(7));
        }
        extras.push(this.cpmFile.getAttributesString());
        return extras;
    }

    /**
     * When the file was last written, or else created, from CP/M 3's date stamps.
     */
    public override getDate(): Date | undefined {
        return this.cpmFile.getDate();
    }

    /**
     * The precision that the container recorded the date with.
     */
    public override getDatePrecision(): DatePrecision {
        return this.cpmFile.getDatePrecision();
    }

    /**
     * The date and time, from CP/M 3's date stamps.
     */
    public override getJsonDate(): string | undefined {
        const date = this.getDate();
        return date === undefined ? undefined : jsonDate(date, false, true);
    }

    /**
     * The user number, the attributes, and the allocation blocks.
     */
    public override getJsonContainer(): ContainerJson {
        const attributes: string[] = [];
        if (this.cpmFile.isReadOnly()) {
            attributes.push("R/O");
        }
        if (this.cpmFile.isSystemFile()) {
            attributes.push("SYS");
        }
        if (this.cpmFile.extents[0].archived) {
            attributes.push("ARC");
        }

        return {
            cpm: {
                osFile: this.cpmFile.isSystemFile(),
                hidden: this.cpmFile.isHidden(),
                user: this.cpmFile.user,
                attributes,
                blocks: this.cpmFile.getBlocks(),
                ...stampJson("created", this.cpmFile.getCreateDate()),
                ...stampJson("accessed", this.cpmFile.getAccessDate()),
                ...stampJson("updated", this.cpmFile.getUpdateDate()),
            },
        };
    }
}

/**
 * Input file that came from a Percom MicroDOS floppy.
 */
export class MicroDosInputFile extends InputFile {
    public readonly microDos: MicroDos;
    public readonly microDosFile: MicroDosFile;

    constructor(microDos: MicroDos, microDosFile: MicroDosFile) {
        const filename = microDosFile.getFilename(".");
        const {binary, damage} = microDos.readFileWithDamage(microDosFile);
        const trs80File = decodeTrs80File(binary, { filename });
        super(filename, binary, trs80File, damage);
        this.microDos = microDos;
        this.microDosFile = microDosFile;
    }

    /**
     * Whether the file is a system file.
     */
    public override isSystemFile(): boolean {
        return this.microDosFile.isSystemFile();
    }

    public override getDirExtras(): string[] {
        return [
            microDosFileTypeToString(this.microDosFile.type).padEnd(5),
            this.microDosFile.remark,
        ];
    }

    /**
     * The file type, the remark, and the range of sectors.
     */
    public override getJsonContainer(): ContainerJson {
        return {
            microDos: {
                osFile: this.microDosFile.isSystemFile(),
                hidden: this.microDosFile.isHidden(),
                type: microDosFileTypeToString(this.microDosFile.type),
                remark: this.microDosFile.remark,
                firstSector: this.microDosFile.firstSector,
                lastSector: this.microDosFile.lastSector,
            },
        };
    }
}

/**
 * Input file that came from a UCSD Pascal floppy.
 */
export class UcsdPascalInputFile extends InputFile {
    public readonly ucsdPascal: UcsdPascal;
    public readonly file: UcsdPascalFile;

    constructor(ucsdPascal: UcsdPascal, file: UcsdPascalFile) {
        const filename = file.getFilename(".");
        const {binary, damage} = ucsdPascal.readFileWithDamage(file);
        const trs80File = decodeTrs80File(binary, { filename });
        super(filename, binary, trs80File, damage);
        this.ucsdPascal = ucsdPascal;
        this.file = file;
    }

    /**
     * Whether the file is a system file.
     */
    public override isSystemFile(): boolean {
        return this.file.isSystemFile();
    }

    /**
     * The file's date (blank if the entry has none, padded to line up) and its kind, such as "Code" or "Text".
     */
    public override getDirExtras(): string[] {
        const date = this.getDate();
        return [
            colorDate((date === undefined ? "" : formatDate(date, false, false)).padEnd(10, " ")),
            ucsdPascalFileKindToString(this.file.kind),
        ];
    }

    public override getDate(): Date | undefined {
        return this.file.getDate();
    }

    /**
     * The precision that the container recorded the date with.
     */
    public override getDatePrecision(): DatePrecision {
        return this.file.getDatePrecision();
    }

    /**
     * The date, without a time.
     */
    public override getJsonDate(): string | undefined {
        const date = this.getDate();
        return date === undefined ? undefined : jsonDate(date, false, false);
    }

    /**
     * The kind of file and where it is on the disk.
     */
    public override getJsonContainer(): ContainerJson {
        return {
            ucsdPascal: {
                osFile: this.file.isSystemFile(),
                hidden: this.file.isHidden(),
                kind: ucsdPascalFileKindToString(this.file.kind),
                firstBlock: this.file.firstBlock,
                nextBlock: this.file.nextBlock,
            },
        };
    }

    /**
     * For a text file, the plain host text (see ucsdPascalTextToHost()). Other files have none.
     */
    public override getHostText(): Uint8Array | undefined {
        return this.file.isText() ? ucsdPascalTextToHost(this.binary) : undefined;
    }
}

/**
 * A block of an MMSFORTH floppy.
 */
export class MmsForthInputFile extends InputFile {
    public readonly block: MmsForthBlock;

    /**
     * @param mmsForth the disk that the block is on.
     * @param block the block.
     */
    constructor(mmsForth: MmsForth, block: MmsForthBlock) {
        const {binary, damage} = mmsForth.readFileWithDamage(block);
        super(block.getFilename("."), binary, block.toTrs80File(binary), damage);
        this.block = block;
    }

    /**
     * Whether the block is part of the compiled system.
     */
    public override isSystemFile(): boolean {
        return this.block.isSystemFile();
    }

    /**
     * The first line of a source block, which says what it is.
     */
    public override getDirExtras(): string[] {
        return [this.block.title];
    }

    /**
     * The number and title of the block.
     */
    public override getJsonContainer(): ContainerJson {
        return {
            mmsForth: {
                osFile: this.block.isSystemFile(),
                hidden: this.block.isHidden(),
                block: this.block.blockNumber,
                title: this.block.title,
            },
        };
    }

    /**
     * For a block of source text, its lines (see mmsForthTextToHost()). Other blocks have none.
     */
    public override getHostText(): Uint8Array | undefined {
        return this.block.isText() ? mmsForthTextToHost(this.binary) : undefined;
    }
}

/**
 * Input file that came from a Tandy Model II TRSDOS 1.x or 2.0 floppy.
 */
export class ModelIITrsdosInputFile extends InputFile {
    public readonly modelIITrsdos: ModelIITrsdos;
    public readonly dirEntry: ModelIITrsdosDirEntry;

    constructor(modelIITrsdos: ModelIITrsdos, dirEntry: ModelIITrsdosDirEntry) {
        const filename = dirEntry.getFilename(".");
        const {binary, damage} = modelIITrsdos.readFileWithDamage(dirEntry);
        const trs80File = decodeTrs80File(binary, { filename });
        super(filename, binary, trs80File, damage);
        this.modelIITrsdos = modelIITrsdos;
        this.dirEntry = dirEntry;
    }

    /**
     * Whether the file is a system file.
     */
    public override isSystemFile(): boolean {
        return this.dirEntry.isSystemFile();
    }

    /**
     * The date last updated (blank if the entry has none, padded to line up), the flags
     * (S for system, P for program), and the protection level.
     */
    public override getDirExtras(): string[] {
        const date = this.getDate();
        return [
            colorDate((date === undefined ? "" : formatDate(date, false, false)).padEnd(10, " ")),
            modelIITrsdosFlagsString(this.dirEntry),
            "level " + this.dirEntry.protectionLevel,
        ];
    }

    public override getDate(): Date | undefined {
        return this.dirEntry.getDate();
    }

    /**
     * The precision that the container recorded the date with.
     */
    public override getDatePrecision(): DatePrecision {
        return this.dirEntry.getDatePrecision();
    }

    /**
     * The date, without a time.
     */
    public override getJsonDate(): string | undefined {
        const date = this.getDate();
        return date === undefined ? undefined : jsonDate(date, false, false);
    }

    /**
     * The flags, the protection level, the record length, and where the file is on the disk.
     */
    public override getJsonContainer(): ContainerJson {
        return {
            modelIITrsdos: {
                osFile: this.dirEntry.isSystemFile(),
                hidden: this.dirEntry.isHidden(),
                program: this.dirEntry.isProgram(),
                protectionLevel: this.dirEntry.protectionLevel,
                lrl: this.dirEntry.lrl,
                extents: this.dirEntry.extents.map(extent => ({
                    cylinder: extent.cylinder,
                    granule: extent.granule,
                    granuleCount: extent.granuleCount,
                })),
            },
        };
    }
}

/**
 * Input file that came from a TRSDOS-II 4.x floppy.
 */
export class TrsdosIIInputFile extends InputFile {
    public readonly trsdosII: TrsdosII;
    public readonly file: TrsdosIIFile;

    constructor(trsdosII: TrsdosII, file: TrsdosIIFile) {
        const filename = file.getFilename(".");
        const {binary, damage} = trsdosII.readFileWithDamage(file);
        const trs80File = decodeTrs80File(binary, { filename });
        super(filename, binary, trs80File, damage);
        this.trsdosII = trsdosII;
        this.file = file;
    }

    /**
     * Whether the file is a system file.
     */
    public override isSystemFile(): boolean {
        return this.file.isSystemFile();
    }

    /**
     * The date last modified (blank if the entry has none, padded to line up), the flags
     * (program or data, fixed or variable records, system), and the protection level.
     */
    public override getDirExtras(): string[] {
        const date = this.getDate();
        return [
            colorDate((date === undefined ? "" : formatDate(date, false, true)).padEnd(16, " ")),
            trsdosIIFlagsString(this.file),
            trsdosIIProtectionLevelToString(this.file.getProtectionLevel()).padEnd(6),
        ];
    }

    public override getDate(): Date | undefined {
        return this.file.getDate();
    }

    /**
     * The precision that the container recorded the date with.
     */
    public override getDatePrecision(): DatePrecision {
        return this.file.getDatePrecision();
    }

    /**
     * The date, with the time.
     */
    public override getJsonDate(): string | undefined {
        const date = this.getDate();
        return date === undefined ? undefined : jsonDate(date, false, true);
    }

    /**
     * The flags, the protection level, the record length, and where the file is on the disk.
     */
    public override getJsonContainer(): ContainerJson {
        const fileTypeValue = this.file.getFileType();
        let program: boolean;
        switch (fileTypeValue) {
            case TrsdosIIFileType.PROGRAM: program = true; break;
            case TrsdosIIFileType.DATA: program = false; break;
            default: assertNever(fileTypeValue);
        }

        const recordTypeValue = this.file.getRecordType();
        let fixedRecords: boolean;
        switch (recordTypeValue) {
            case TrsdosIIRecordType.FIXED: fixedRecords = true; break;
            case TrsdosIIRecordType.VARIABLE: fixedRecords = false; break;
            default: assertNever(recordTypeValue);
        }

        const trsdosII: TrsdosIIFileJson = {
            osFile: this.file.isSystemFile(),
            hidden: this.file.isHidden(),
            protection: trsdosIIProtectionLevelToString(this.file.getProtectionLevel()),
            program,
            fixedRecords,
            lrl: this.file.lrl,
            subdirectory: this.file.subdirectory,
            granuleRuns: this.file.extents.map(extent => ({
                startGranule: extent.startGranule,
                count: extent.count,
            })),
        };
        if (this.file.blockTableError !== undefined) {
            trsdosII.blockTableError = this.file.blockTableError;
        }

        return { trsdosII };
    }
}

/**
 * Input file that came from a Xenix floppy that holds a tar archive. Its filename is the path
 * within the archive and can contain "/".
 */
export class XenixTarInputFile extends InputFile {
    public readonly xenixTar: XenixTar;
    public readonly file: XenixTarFile;

    constructor(xenixTar: XenixTar, file: XenixTarFile) {
        const filename = file.getFilename(".");
        const {binary, damage} = xenixTar.readFileWithDamage(file);
        const trs80File = decodeTrs80File(binary, { filename });
        super(filename, binary, trs80File, damage);
        this.xenixTar = xenixTar;
        this.file = file;
    }

    /**
     * Whether the file is a system file.
     */
    public override isSystemFile(): boolean {
        return this.file.isSystemFile();
    }

    /**
     * The modification time in UTC, the permission bits in octal, and the owner's user and group IDs.
     */
    public override getDirExtras(): string[] {
        const date = this.getDate();
        return [
            colorDate((date === undefined ? "" : formatDate(date, true, true)).padEnd(16, " ")),
            xenixTarModeString(this.file),
            this.file.uid + "/" + this.file.gid,
        ];
    }

    public override getDate(): Date | undefined {
        return this.file.getDate();
    }

    /**
     * The precision that the container recorded the date with.
     */
    public override getDatePrecision(): DatePrecision {
        return this.file.getDatePrecision();
    }

    /**
     * The date with the time, in UTC.
     */
    public override getJsonDate(): string | undefined {
        const date = this.getDate();
        return date === undefined ? undefined : jsonDate(date, true, true);
    }

    /**
     * The permissions, the owner, the type of the member, and which part of the file it holds.
     */
    public override getJsonContainer(): ContainerJson {
        const xenixTar: XenixTarFileJson = {
            osFile: this.file.isSystemFile(),
            hidden: this.file.isHidden(),
            mode: xenixTarModeString(this.file),
            uid: this.file.uid,
            gid: this.file.gid,
            typeFlag: xenixTarTypeLetter(this.file),
        };
        if (this.file.linkName !== "") {
            xenixTar.linkName = this.file.linkName;
        }
        const extent = this.file.extent;
        if (extent !== undefined) {
            xenixTar.extent = {
                part: extent.number,
                partCount: extent.count,
                fileSize: extent.fileSize,
            };
        }

        return { xenixTar };
    }

    /**
     * Tar names are paths, such as "usr/bin/vi".
     */
    public override hasDirectories(): boolean {
        return true;
    }
}

/**
 * Input file that came from a Xenix file system, on a floppy or a hard disk. Its filename is the path from the root, without the
 * leading "/", and can contain "/".
 */
export class XenixFsInputFile extends InputFile {
    public readonly xenix: XenixFs;
    public readonly file: XenixFsFile;

    constructor(xenix: XenixFs, file: XenixFsFile) {
        const filename = file.getFilename(".");
        const {binary, damage} = xenix.readFileWithDamage(file);
        const trs80File = decodeTrs80File(binary, { filename });
        super(filename, binary, trs80File, damage);
        this.xenix = xenix;
        this.file = file;
    }

    /**
     * Whether the file is a system file, which on Unix it never is.
     */
    public override isSystemFile(): boolean {
        return this.file.isSystemFile();
    }

    /**
     * The modification time in UTC, the permission bits in octal, and the owner's user and group IDs.
     */
    public override getDirExtras(): string[] {
        const date = this.getDate();
        return [
            colorDate((date === undefined ? "" : formatDate(date, true, true)).padEnd(16, " ")),
            xenixFsModeString(this.file),
            this.file.inode.uid + "/" + this.file.inode.gid,
        ];
    }

    /**
     * The modification time.
     */
    public override getDate(): Date | undefined {
        return this.file.getDate();
    }

    /**
     * The precision that the file system recorded the date with.
     */
    public override getDatePrecision(): DatePrecision {
        return this.file.getDatePrecision();
    }

    /**
     * The date with the time, in UTC.
     */
    public override getJsonDate(): string | undefined {
        const date = this.getDate();
        return date === undefined ? undefined : jsonDate(date, true, true);
    }

    /**
     * The permissions, the owner, the inode, and the name the file was first listed under if this is another.
     */
    public override getJsonContainer(): ContainerJson {
        const inode = this.file.inode;
        const xenix: XenixFileJson = {
            osFile: this.file.isSystemFile(),
            hidden: this.file.isHidden(),
            mode: xenixFsModeString(this.file),
            uid: inode.uid,
            gid: inode.gid,
            inode: inode.number,
            linkCount: inode.nlink,
        };
        if (this.file.linkName !== "") {
            xenix.linkName = this.file.linkName;
        }

        return { xenix };
    }

    /**
     * Names are paths, such as "usr/bin/vi".
     */
    public override hasDirectories(): boolean {
        return true;
    }
}

/**
 * Input file that came from an MNFS floppy (MyDOS/80's native file system). Its filename is the path
 * within the volume, without the leading "/", and can contain "/".
 */
export class MnfsInputFile extends InputFile {
    public readonly mnfs: Mnfs;
    public readonly file: MnfsEntry;

    constructor(mnfs: Mnfs, file: MnfsEntry) {
        const filename = file.getFilename(".");
        const {binary, damage} = mnfs.readFileWithDamage(file);
        const trs80File = decodeTrs80File(binary, { filename });
        super(filename, binary, trs80File, damage);
        this.mnfs = mnfs;
        this.file = file;
    }

    /**
     * Whether the file has the system attribute.
     */
    public override isSystemFile(): boolean {
        return this.file.isSystemFile();
    }

    /**
     * The modified time, in the style of formatDate() and padded to line up, and the attribute flags.
     */
    public override getDirExtras(): string[] {
        return [
            colorDate(mnfsTimeToListingString(this.file.modified).padEnd(16, " ")),
            mnfsAttributesString(this.file),
        ];
    }

    /**
     * The modified time as a Date, which is local time for all but the UTC kind.
     */
    public override getDate(): Date | undefined {
        return this.file.modified.toDate();
    }

    /**
     * The precision that the container recorded the date with.
     */
    public override getDatePrecision(): DatePrecision {
        return this.file.getDatePrecision();
    }

    /**
     * The file's logical record length, with 0 meaning 256.
     */
    public override getRecordLength(): number | undefined {
        return this.file.getLogicalRecordLength();
    }

    /**
     * The modified time, as precise as the volume recorded it (see mnfsTimeToJsonString()).
     */
    public override getJsonDate(): string | undefined {
        return mnfsTimeToJsonString(this.file.modified);
    }

    /**
     * The attributes, the logical record length, the alias, the creation time, and the inode.
     */
    public override getJsonContainer(): ContainerJson {
        const mnfs: MnfsFileJson = {
            osFile: this.file.isSystemFile(),
            hidden: this.file.isHidden(),
            alias: this.file.alias,
            attributes: this.file.getAttributeNames(),
            lrl: this.file.lrl,
            inode: this.file.inode,
        };
        const created = mnfsTimeToJsonString(this.file.created);
        if (created !== undefined) {
            mnfs.created = created;
        }

        return { mnfs };
    }

    /**
     * MNFS names are paths, such as "DOCS/LEVEL2/S20000.DAT".
     */
    public override hasDirectories(): boolean {
        return true;
    }

    /**
     * A name without wildcards is that path from the root, and a wildcard pattern matches as it does on other file
     * systems with directories (see mnfsPathMatchesPattern()). So "LETTER.TXT" doesn't select "DOCS/LETTER.TXT".
     */
    public override matchesPattern(pattern: string): boolean {
        return mnfsPathMatchesPattern(this.filename, pattern);
    }
}

/**
 * The deleted files of a TRSDOS-family file system, as input files, and a note about them.
 *
 * @param trsdos the file system.
 * @param includeSystemFiles whether to include system files.
 * @param directory the directory to put the files in, ending in "/", or an empty string for none.
 * @param basicChoice which BASIC to read tokenized programs as.
 * @return the files, in directory order, and a note explaining why there are none or why the search couldn't
 * run, if there's one.
 */
function trsdosDeletedInputFiles(trsdos: Trsdos, includeSystemFiles: boolean, directory: string,
                                 basicChoice: BasicChoice | undefined): { inFiles: InputFile[], note: string | undefined } {

    const {files, note} = findTrsdosDeletedFiles(trsdos);
    const liveNames = new Set(trsdos.getDirEntries(true).map(dirEntry => dirEntry.getFilename("/").toUpperCase()));
    const inFiles = files
        .filter(file => includeSystemFiles || !file.dirEntry.isSystemFile())
        .map(file => new TrsdosInputFile(trsdos, file.dirEntry, directory, basicChoice, file, liveNames));
    return {inFiles, note};
}

/**
 * The files of a decoded floppy file system, as input files, and a note about its deleted files.
 *
 * @param fileSystem the file system of the floppy.
 * @param includeSystemFiles whether to include system files.
 * @param basicChoice which BASIC to read tokenized programs as, on a TRSDOS-family disk. Default is the one
 * that the DOS runs.
 * @param includeDeleted whether to list deleted files after the live ones. Only TRSDOS-family file systems
 * can; the note says so for the others.
 * @param cpmWholeRecords whether CP/M files keep their whole 128-byte records, however the file system was decoded.
 * @return the files, and the summary of the deleted files (undefined unless includeDeleted).
 */
export function floppyInputFilesWithNote(fileSystem: KnownFloppyFileSystem, includeSystemFiles: boolean,
                                         basicChoice?: BasicChoice, includeDeleted = false,
                                         cpmWholeRecords = false):
    { inFiles: InputFile[], deletedSummary: DeletedSummary | undefined } {

    const inFiles: InputFile[] = [];
    let deletedSummary: DeletedSummary | undefined = undefined;

    if (fileSystem instanceof Trsdos) {
        for (const dirEntry of fileSystem.getDirEntries(includeSystemFiles)) {
            inFiles.push(new TrsdosInputFile(fileSystem, dirEntry, "", basicChoice));
        }
        if (includeDeleted) {
            const deleted = trsdosDeletedInputFiles(fileSystem, includeSystemFiles, "", basicChoice);
            inFiles.push(...deleted.inFiles);
            deletedSummary = {supported: true, note: deleted.note};
        }
    } else if (fileSystem instanceof Cpm) {
        const cpmFiles = fileSystem.getDirEntries(includeSystemFiles);
        const showUser = cpmFiles.some(cpmFile => cpmFile.user !== 0);
        for (const cpmFile of cpmFiles) {
            inFiles.push(new CpmInputFile(fileSystem, cpmFile, showUser, cpmWholeRecords));
        }
    } else if (fileSystem instanceof MicroDos) {
        for (const microDosFile of fileSystem.getDirEntries(includeSystemFiles)) {
            inFiles.push(new MicroDosInputFile(fileSystem, microDosFile));
        }
    } else if (fileSystem instanceof ModelIITrsdos) {
        for (const dirEntry of fileSystem.getDirEntries(includeSystemFiles)) {
            inFiles.push(new ModelIITrsdosInputFile(fileSystem, dirEntry));
        }
    } else if (fileSystem instanceof TrsdosII) {
        for (const file of fileSystem.getDirEntries(includeSystemFiles)) {
            inFiles.push(new TrsdosIIInputFile(fileSystem, file));
        }
    } else if (fileSystem instanceof UcsdPascal) {
        for (const file of fileSystem.getDirEntries(includeSystemFiles)) {
            inFiles.push(new UcsdPascalInputFile(fileSystem, file));
        }
    } else if (fileSystem instanceof MmsForth) {
        for (const block of fileSystem.getDirEntries(includeSystemFiles)) {
            inFiles.push(new MmsForthInputFile(fileSystem, block));
        }
    } else if (fileSystem instanceof XenixTar) {
        for (const file of fileSystem.getDirEntries(includeSystemFiles)) {
            inFiles.push(new XenixTarInputFile(fileSystem, file));
        }
    } else if (fileSystem instanceof XenixFs) {
        for (const file of fileSystem.files) {
            inFiles.push(new XenixFsInputFile(fileSystem, file));
        }
        // The members of a tar archive after the file system.
        const archive = fileSystem.trailingArchive;
        for (const file of archive?.getDirEntries(includeSystemFiles) ?? []) {
            inFiles.push(new XenixTarInputFile(archive!, file));
        }
        // The problems were logged as warnings when the disk was decoded.
    } else if (fileSystem instanceof Mnfs) {
        for (const file of fileSystem.getDirEntries(includeSystemFiles)) {
            inFiles.push(new MnfsInputFile(fileSystem, file));
        }
        // The deleted-files note only shows with --deleted, so a damaged volume is reported as a warning.
        const problemCount = fileSystem.problems.length;
        if (problemCount > 0) {
            TRS80_FLOPPY_LOGGER.warn("MNFS: " + pluralizeWithCount(problemCount, "entry", "entries") + " couldn't be read" +
                " completely, so some files may be missing or damaged");
        }
    } else if (fileSystem instanceof BootTrackDos) {
        // A DOS known only from its boot track: there are no files that we can read.
    } else {
        assertNever(fileSystem);
    }

    if (includeDeleted && !(fileSystem instanceof Trsdos)) {
        deletedSummary = {
            supported: false,
            note: "Listing deleted files isn't supported for " + fileSystem.nameAndVersion,
        };
    }

    return {inFiles, deletedSummary};
}

/**
 * The files of a decoded floppy file system, as input files.
 *
 * @param fileSystem the file system of the floppy.
 * @param includeSystemFiles whether to include system files.
 * @param basicChoice which BASIC to read tokenized programs as, on a TRSDOS-family disk. Default is the one
 * that the DOS runs.
 * @param includeDeleted whether to list deleted files after the live ones, on a TRSDOS-family disk. See
 * {@link floppyInputFilesWithNote} for the note about them.
 * @param cpmWholeRecords whether CP/M files keep their whole 128-byte records, however the file system was decoded.
 */
export function floppyInputFiles(fileSystem: KnownFloppyFileSystem, includeSystemFiles: boolean,
                                 basicChoice?: BasicChoice, includeDeleted = false,
                                 cpmWholeRecords = false): InputFile[] {

    return floppyInputFilesWithNote(fileSystem, includeSystemFiles, basicChoice, includeDeleted,
        cpmWholeRecords).inFiles;
}

/**
 * Result of loading an input file.
 */
export interface LoadedInput {
    // The contained files if the input was a container, otherwise just the input itself.
    inFiles: InputFile[];
    // Whether the input was a container (a floppy, hard disk, CAS file, WAV file, or archive) that we
    // expanded.
    isContainer: boolean;
    // The name and version of the floppy's operating system (the first partition's, for a hard
    // disk), or undefined if the input wasn't a floppy or hard disk.
    os: string | undefined;
    // Only when deleted files were asked for, and the input is a container: whether its deleted files can be
    // listed, and a note about them (see DeletedSummary). Undefined otherwise.
    deletedSummary: DeletedSummary | undefined;
    // The directories of an MNFS floppy that have no file below them (see mnfsEmptyDirectories()), which no input
    // file implies. Empty for everything else.
    emptyDirectories: string[];
}

/**
 * The paths of the empty directories of an MNFS volume (see Mnfs.getEmptyDirectories()), such as "DOCS/OLD", parents
 * first, in the form that input files' names have: no leading or trailing "/". A directory that holds a file is
 * implied by the file's name, so it isn't listed. Any other file system has no directories, so it gives none.
 *
 * @param fileSystem the floppy's file system.
 * @param includeSystemFiles whether to include directories with the system attribute.
 */
export function mnfsEmptyDirectories(fileSystem: KnownFloppyFileSystem, includeSystemFiles: boolean): string[] {
    if (!(fileSystem instanceof Mnfs)) {
        return [];
    }
    return fileSystem.getEmptyDirectories(includeSystemFiles).map(entry => entry.getFilename("/"));
}

/**
 * Whether a pattern names an empty directory, in the same way that it names a file: a name without wildcards
 * names one path from the root, and a wildcard matches (see mnfsPathMatchesPattern()).
 *
 * @param directory the directory's path, such as "DOCS/OLD".
 * @param pattern the pattern.
 */
export function patternMatchesDirectory(directory: string, pattern: string): boolean {
    return mnfsPathMatchesPattern(directory, pattern);
}

/**
 * The empty directories that the patterns select, in their order. With no patterns they're all selected, as every
 * file is.
 *
 * @param directories the empty directories (see {@link mnfsEmptyDirectories}).
 * @param patterns the patterns, or an empty array for all.
 */
export function selectEmptyDirectories(directories: string[], patterns: string[]): string[] {
    if (patterns.length === 0) {
        return directories;
    }
    return directories.filter(directory => patterns.some(pattern => patternMatchesDirectory(directory, pattern)));
}

/**
 * What loading says about the deleted files of one input, when they were asked for.
 */
export interface DeletedSummary {
    /** False for file systems whose deleted files can't be listed (everything but the TRSDOS family). */
    supported: boolean;
    /**
     * Why none are listed, or why they can't be, or undefined if there's nothing to say. For a hard disk, each
     * partition's note starts with its directory name.
     */
    note: string | undefined;
}

/**
 * Decode a floppy as CP/M with the layout that the user named, logging a warning if that overrides what the disk
 * reads as without it.
 *
 * @throws ToolError if the image can't hold the layout.
 */
export function decodeNamedCpmFormat(floppy: FloppyDisk, cpmFormat: CpmVerifiedLayout, cpmWholeRecords: boolean): Cpm {
    const {cpm, warning} = decodeWithCpmFormat(floppy, cpmFormat, cpmWholeRecords);
    if (warning !== undefined) {
        TRS80_FLOPPY_LOGGER.warn(warning);
    }
    return cpm;
}

/**
 * Log a warning if a hard disk image looks like it's missing its end, since then partitions can be missing too.
 *
 * @param hardDisk the hard disk.
 * @param partitions its partitions.
 * @param name what to call the image in the warning, or undefined if it's clear which one it's about.
 */
export function warnIfShortHardDisk(hardDisk: HdvHardDisk, partitions: readonly DecodedPartition[], name?: string): void {
    const warning = describeShortHardDisk(hardDisk, partitions);
    if (warning !== undefined) {
        TRS80_FLOPPY_LOGGER.warn((name === undefined ? "" : name + ": ") + warning);
    }
}

/**
 * Load the file and, if it can contain other files (floppies, hard disks, cassettes, wav files, and archives),
 * expand it. The files of each partition of a hard disk are in a directory named for the partition,
 * usually its disk name, such as "HARDA/" (see makeDirectoryNames() in trs80-base).
 *
 * @param inFilename the file to load.
 * @param includeSystemFiles whether to include system files from floppies and hard disks.
 * @param cpmWholeRecords whether CP/M files keep their whole 128-byte records instead of
 * ending text files at their Ctrl-Z.
 * @param cpmFormat the CP/M layout that the user named (--cpm-format), to read a floppy with whatever it
 * would be detected as, or undefined to detect it. Other input is unaffected.
 * @param includeDeleted whether to list the deleted files of floppies and hard disks after the live ones
 * (--deleted). Only TRSDOS-family file systems can; the summary in the result says so for the others.
 * @return the contained files, whether the input was a container (if it wasn't, the result is
 * the single input file), the operating system of a floppy or hard disk, and the summary of the deleted files.
 * @throws ToolError if the file can't be read or decoded, or the image can't hold the named CP/M layout.
 */
export function loadInputFile(inFilename: string, includeSystemFiles: boolean, cpmWholeRecords: boolean,
                              cpmFormat?: CpmVerifiedLayout, includeDeleted = false): LoadedInput {
    const inFiles: InputFile[] = [];
    let isContainer = true;
    let os: string | undefined = undefined;
    let deletedSummary: DeletedSummary | undefined = undefined;
    let emptyDirectories: string[] = [];

    let buffer;
    try {
        buffer = fs.readFileSync(inFilename);
    } catch (e) {
        throw hostFileError("Can't open \"" + inFilename + "\"", e);
    }

    // A ".gz" file is decompressed, and the rest of its name decides how to read it.
    let uncompressedName: string;
    try {
        const uncompressed = uncompressFile(inFilename, buffer);
        uncompressedName = uncompressed.name;
        buffer = uncompressed.bytes;
    } catch (e: any) {
        throw new ToolError("Can't open \"" + inFilename + "\": " + (e.message ?? String(e)));
    }
    const { base, ext } = path.parse(uncompressedName);

    if (ext.toLowerCase() === ".wav") {
        // Parse a cassette WAV file.
        const wavFile = readWavFile(buffer);
        const tape = new Tape(base, wavFile);
        const decoder = new Decoder(tape);
        decoder.decode();
        for (const program of tape.programs) {
            inFiles.push(new WavInputFile(program));
        }
    } else {
        const trs80File = decodeTrs80File(buffer, { filename: uncompressedName });
        if (trs80File.error !== undefined) {
            throw new ToolError("Can't open \"" + inFilename + "\": " + trs80File.error);
        }

        if (isFloppy(trs80File)) {
            const fileSystem = cpmFormat === undefined ? decodeFloppyFileSystem(trs80File, cpmWholeRecords) :
                decodeNamedCpmFormat(trs80File, cpmFormat, cpmWholeRecords);
            if (fileSystem === undefined) {
                const mismatch = describeMnfsSizeMismatch(trs80File);
                throw new ToolError("Can't find a DOS directory on \"" + inFilename + "\"" +
                    (mismatch === undefined ? "" : " (" + mismatch + ")"));
            }

            os = fileSystem.nameAndVersion;

            const floppy = floppyInputFilesWithNote(fileSystem, includeSystemFiles, undefined, includeDeleted);
            inFiles.push(...floppy.inFiles);
            deletedSummary = floppy.deletedSummary;
            emptyDirectories = mnfsEmptyDirectories(fileSystem, includeSystemFiles);
        } else if (trs80File instanceof RawHardDisk) {
            const fileSystem = trs80File.fileSystem;
            if (fileSystem === undefined) {
                throw new ToolError("Can't find a file system on \"" + inFilename + "\"");
            }
            os = fileSystem.nameAndVersion;
            inFiles.push(...floppyInputFilesWithNote(fileSystem, includeSystemFiles).inFiles);
        } else if (isHardDisk(trs80File)) {
            const partitions = findHardDiskPartitions(trs80File);
            warnIfShortHardDisk(trs80File, partitions);
            if (partitions.length === 0) {
                throw new ToolError("Can't find a DOS directory on \"" + inFilename + "\"");
            }

            os = partitions[0].trsdos.nameAndVersion;

            // Expand each partition into a directory.
            const deletedNotes: string[] = [];
            for (const {trsdos, directoryName} of partitions) {
                for (const dirEntry of trsdos.getDirEntries(includeSystemFiles)) {
                    inFiles.push(new TrsdosInputFile(trsdos, dirEntry, directoryName + "/"));
                }
                if (includeDeleted) {
                    const deleted = trsdosDeletedInputFiles(trsdos, includeSystemFiles, directoryName + "/", undefined);
                    inFiles.push(...deleted.inFiles);
                    if (deleted.note !== undefined) {
                        deletedNotes.push(directoryName + ": " + deleted.note);
                    }
                }
            }
            if (includeDeleted) {
                deletedSummary = {
                    supported: true,
                    note: deletedNotes.length > 0 ? deletedNotes.join("; ") : undefined,
                };
            }
        } else if (trs80File.className === "Cassette") {
            // Expand .CAS file.
            let counter = 1;
            for (const cassetteFile of trs80File.files) {
                const filename = "T" + counter + getTrs80FileExtension(cassetteFile.file);
                inFiles.push(new CasInputFile(filename, cassetteFile));
                counter++;
            }
        } else if (trs80File.className === "ArcArchive") {
            inFiles.push(...trs80File.files.map(arcFile => new ArcInputFile(arcFile)));
            const warning = trs80File.getWarning();
            if (warning !== undefined) {
                TRS80_FLOPPY_LOGGER.warn(warning);
            }
        } else if (trs80File.className === "AchArchive") {
            inFiles.push(...trs80File.files.map(achFile => new AchInputFile(achFile)));
        } else if (trs80File.className === "LbrArchive") {
            const showDate = trs80File.files.some(lbrFile => (lbrFile.updated ?? lbrFile.created) !== undefined);
            inFiles.push(...trs80File.files.map(lbrFile => new LbrInputFile(lbrFile, showDate, cpmWholeRecords)));
        } else if (trs80File.className === "LzhArchive") {
            inFiles.push(...trs80File.files.map(lzhFile => new LzhInputFile(lzhFile)));
            const warning = trs80File.getWarning();
            if (warning !== undefined) {
                TRS80_FLOPPY_LOGGER.warn(warning);
            }
        } else if (trs80File.className === "CpmCompressedFile") {
            inFiles.push(new CpmCompressedInputFile(trs80File, cpmWholeRecords));
        } else {
            isContainer = false;
            inFiles.push(new InputFile(base, buffer, trs80File));
        }
    }

    if (includeDeleted && isContainer && deletedSummary === undefined) {
        // A cassette, WAV file, or archive has no deleted files.
        deletedSummary = {supported: false, note: undefined};
    }

    return { inFiles, isContainer, os, deletedSummary, emptyDirectories };
}

/**
 * Load the file. If the file can contain other files (floppies, cassettes, wav files, and archives),
 * then expand the file and return the contained files. Otherwise just return the file.
 *
 * @param inFilename the file to load.
 * @param includeSystemFiles whether to include system files from floppies.
 * @param cpmWholeRecords whether CP/M files keep their whole 128-byte records instead of
 * ending text files at their Ctrl-Z.
 * @param cpmFormat the CP/M layout that the user named (--cpm-format), to read a floppy with whatever it
 * would be detected as, or undefined to detect it. Other input is unaffected.
 * @param includeDeleted whether to list deleted files after the live ones (see {@link loadInputFile}).
 */
export function expandFile(inFilename: string, includeSystemFiles: boolean, cpmWholeRecords: boolean,
                           cpmFormat?: CpmVerifiedLayout, includeDeleted = false): InputFile[] {
    return loadInputFile(inFilename, includeSystemFiles, cpmWholeRecords, cpmFormat, includeDeleted).inFiles;
}

/**
 * The error for an input that "extract" can't use because it isn't a container.
 */
export function notContainerError(inFilename: string): ToolError {
    return new ToolError("Can't extract from \"" + inFilename +
        "\": it's not a floppy image, hard disk image, CAS file, WAV file, or archive that can be read");
}

/**
 * Load the file, which must be a container (a floppy, hard disk, CAS file, WAV file, or archive), and return
 * the files it contains. Unlike expandFile(), this never returns the input itself: if
 * the decoder doesn't recognize the input as a container (for example a truncated floppy
 * image that decodes as a raw binary), it throws.
 *
 * @param inFilename the container file to load.
 * @param includeSystemFiles whether to include system files from floppies.
 * @param cpmWholeRecords whether CP/M files keep their whole 128-byte records instead of
 * ending text files at their Ctrl-Z.
 * @param cpmFormat the CP/M layout that the user named (--cpm-format), to read a floppy with whatever it
 * would be detected as, or undefined to detect it. Other input is unaffected.
 * @param includeDeleted whether to list deleted files after the live ones (see {@link loadInputFile}).
 * @throws ToolError if the file can't be read or isn't a container.
 */
export function expandContainer(inFilename: string, includeSystemFiles: boolean, cpmWholeRecords: boolean,
                                cpmFormat?: CpmVerifiedLayout, includeDeleted = false): InputFile[] {
    const { inFiles, isContainer } = loadInputFile(inFilename, includeSystemFiles, cpmWholeRecords, cpmFormat,
        includeDeleted);
    if (!isContainer) {
        throw notContainerError(inFilename);
    }

    return inFiles;
}

/**
 * Choose the files whose names match at least one of the patterns (see selectByPatterns(), which decides
 * what a pattern can select).
 *
 * @param inFiles the files in a container.
 * @param patterns the patterns to match, or an empty array to choose every file.
 * @param wildcardsMatchSystemFiles whether system files can match wildcards. Names without wildcards always
 * select system files that are in inFiles. The default is for the commands that choose which system files
 * are in inFiles in the first place.
 * @returns the chosen files, in their original order, the first pattern that matched no file at
 * all (undefined if every pattern matched something), and whether that pattern is a wildcard that only
 * system files would match.
 */
export function selectInputFiles(inFiles: InputFile[], patterns: string[], wildcardsMatchSystemFiles = true):
    PatternSelection<InputFile> {

    return selectByPatterns(inFiles, patterns, {
        name: inFile => inFile.filename,
        hasDirectories: inFile => inFile.hasDirectories(),
        isSystem: inFile => inFile.isSystemFile(),
        matches: (inFile, pattern) => inFile.matchesPattern(pattern),
    }, wildcardsMatchSystemFiles);
}
