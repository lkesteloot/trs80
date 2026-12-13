import {
    type BasicDialect, decodeTrs80File, DeletedFileEvidence, DeletedFileStatus, deletedFileStatusToString, type FileDamage, type FloppyDirEntry, type FloppyFileSystem,
    findTrsdosDeletedFiles, guessBasicDialect, isDeletedFileExtractable, type KnownFloppyFileSystem, TrsdosDirEntry,
    type Trs80File, Trsdos, type TrsdosDeletedFile, trsdosBasicDialect, TrsdosDeletedKind, TrsdosProtectionLevel,
    trsdosProtectionLevelToString, UcsdPascal, UcsdPascalFile, ucsdPascalTextToHost, whyDeletedFileCantBeRestored,
    Mnfs, MnfsEntry, XenixTar,
} from "trs80-base";
import {formatYmd, type DiskSession, selectByPatterns, trsdosPasswordIsSet} from "trs80-disk";
import {assertNever} from "z80-base";
import {looksLikeText} from "./preview/TextPreview.js";

/**
 * What a file on a disk is, going by its bytes (not by its name's extension alone).
 */
export enum FileKind {
    /** A tokenized BASIC program. */
    BASIC,
    /** A CMD program (a load module). */
    CMD,
    /** A system program, which is what the DOS loads from a "/CMD" or tape SYSTEM format. */
    SYSTEM_PROGRAM,
    /** Plain text, or BASIC saved as text. */
    TEXT,
    /** EDTASM assembly source. */
    EDTASM,
    /** A hi-res screen dump. */
    HI_RES_SCREEN,
    /** Anything else. */
    DATA,
    /** A file with unreadable sectors or directory problems, whatever else it is. */
    DAMAGED,
    /** An empty folder (directory) of an MNFS disk. It has no bytes. */
    FOLDER,
}

/**
 * The name of a file kind, for a page to show.
 */
export function fileKindToString(kind: FileKind): string {
    switch (kind) {
        case FileKind.BASIC:
            return "BASIC program";
        case FileKind.CMD:
            return "CMD program";
        case FileKind.SYSTEM_PROGRAM:
            return "System program";
        case FileKind.TEXT:
            return "Text";
        case FileKind.EDTASM:
            return "EDTASM source";
        case FileKind.HI_RES_SCREEN:
            return "Hi-res screen";
        case FileKind.DATA:
            return "Data";
        case FileKind.DAMAGED:
            return "Damaged";
        case FileKind.FOLDER:
            return "Folder";
        default:
            assertNever(kind);
    }
}

/**
 * The attributes of a TRSDOS-family file.
 */
export interface TrsdosFileAttributes {
    /** Whether the file is hidden from directory listings. */
    invisible: boolean;
    /** Whether it's a system file. */
    system: boolean;
    /** The protection level. */
    protectionLevel: TrsdosProtectionLevel;
    /** The level's name as this DOS calls it, such as "KILL" or "REMOVE". */
    protection: string;
    /** Whether the file has an update (owner) password. */
    hasUpdatePassword: boolean;
    /** Whether it has an access (user) password. */
    hasAccessPassword: boolean;
    /** Whether it has either password. */
    hasPasswords: boolean;
}

/**
 * What a row that's a deleted file knows beyond a live row's facts.
 */
export interface DeletedRowInfo {
    /** What finding the deleted file said about it. */
    file: TrsdosDeletedFile;
    /** Whether its data looks whole, so that downloading or extracting it is allowed. */
    extractable: boolean;
    /** Why it can't be undeleted, or undefined if it can. */
    unkillRefusal: string | undefined;
    /**
     * The pattern that "unkill" takes to name this file: its plain "NAME/EXT" unless another deleted file (shown
     * or not) has that name, and then "NAME/EXT@slot".
     */
    unkillPattern: string;
    /** One short line for a tooltip, such as "Deleted, recoverable (CMD checked)", with the refusal if any. */
    description: string;
}

/**
 * One row of a file listing.
 */
export interface FileRow {
    /** The file's directory entry, as its file system gave it. */
    entry: FloppyDirEntry;
    /** The name without its extension, such as "HELLO". */
    name: string;
    /** The extension without its separator, such as "BAS", or "" if there's none. */
    extension: string;
    /** The full name as the DOS writes it, such as "HELLO/BAS" on TRSDOS. */
    fullName: string;
    /** The full name as a host would write it, with a ".", which is what patterns are matched against. */
    hostName: string;
    /** The file's size in bytes. */
    size: number;
    /** The file's date, or undefined if the DOS records none. */
    date: Date | undefined;
    /** The date as text: DD/MM/YYYY (and the time, if recorded) on TRSDOS, and YYYY-MM-DD elsewhere. Empty for none. */
    dateText: string;
    /** Whether the file system leaves the file out of directory listings. */
    isHidden: boolean;
    /** Whether it's a system file. */
    isSystem: boolean;
    /** The TRSDOS attributes, or undefined on any other file system. */
    attributes: TrsdosFileAttributes | undefined;
    /**
     * Whether this row is an empty folder of an MNFS disk rather than a file. Its names end in "/", it has no bytes,
     * and most actions don't apply to it. Only getFileRows() with includeFolders makes one.
     */
    isFolder: boolean;
    /** What the file is. */
    kind: FileKind;
    /** What's wrong with the file, or undefined if nothing is. */
    damage: FileDamage | undefined;
    /** The file's bytes as the disk holds them. */
    bytes: Uint8Array;
    /** The bytes that extracting writes: the same, except for a UCSD Pascal text file, which becomes host text. */
    extractBytes: Uint8Array;
    /** The file's bytes decoded. */
    trs80File: Trs80File;
    /** Whether a "/" in the name separates directories (Xenix tar). */
    hasDirectories: boolean;
    /** What's known of the file if it's a deleted one (listed only on request), and undefined for a live file. */
    deleted: DeletedRowInfo | undefined;
}

/**
 * The byte that starts a tokenized BASIC program saved to a disk. (The cassette header, 0xD3, is also accepted.)
 */
const BASIC_DISK_HEADER_BYTE = 0xFF;
const BASIC_TAPE_HEADER_BYTE = 0xD3;

/**
 * What kind of file a decoded file is.
 *
 * @param trs80File the decoded file.
 * @param binary its bytes on the disk.
 * @param damaged whether the file is damaged.
 */
function getFileKind(trs80File: Trs80File, binary: Uint8Array, damaged: boolean): FileKind {
    if (damaged) {
        return FileKind.DAMAGED;
    }

    // BASIC saved as text decodes as a program too, but it's more faithfully shown as the text it is.
    const firstByte = binary.length > 0 ? binary[0] : undefined;
    const isTokenized = firstByte === BASIC_DISK_HEADER_BYTE || firstByte === BASIC_TAPE_HEADER_BYTE;
    if (trs80File.className === "BasicProgram" && !isTokenized && looksLikeText(binary)) {
        return FileKind.TEXT;
    }

    switch (trs80File.className) {
        case "BasicProgram":
        case "Level1Program":
            return FileKind.BASIC;
        case "CmdProgram":
            return FileKind.CMD;
        case "SystemProgram":
            return FileKind.SYSTEM_PROGRAM;
        case "EdtasmFile":
            return FileKind.EDTASM;
        case "HiResScreen":
            return FileKind.HI_RES_SCREEN;
        case "RawBinaryFile":
            return looksLikeText(binary) ? FileKind.TEXT : FileKind.DATA;
        case "BootSector":
        case "TrsdosDirectoryFile":
        case "Cassette":
        case "Jv1FloppyDisk":
        case "Jv3FloppyDisk":
        case "DmkFloppyDisk":
        case "HfeFloppyDisk":
        case "ImdFloppyDisk":
        case "ScpFloppyDisk":
        case "HdvHardDisk":
            return FileKind.DATA;
        default:
            assertNever(trs80File);
    }
}

/**
 * Split a host-style file name into its name and extension at the last dot of its last component.
 *
 * @param hostName the name with a "." before its extension.
 */
function splitHostName(hostName: string): {name: string, extension: string} {
    const slash = hostName.lastIndexOf("/");
    const dot = hostName.lastIndexOf(".");
    if (dot <= slash + 1) {
        return {name: hostName, extension: ""};
    }

    return {name: hostName.substring(0, dot), extension: hostName.substring(dot + 1)};
}

/**
 * The attributes of a TRSDOS directory entry.
 *
 * @param trsdos the file system.
 * @param entry the file's primary entry.
 */
function getTrsdosAttributes(trsdos: Trsdos, entry: TrsdosDirEntry): TrsdosFileAttributes {
    const level = entry.getProtectionLevel();
    const hasUpdatePassword = trsdosPasswordIsSet(entry.updatePassword, entry.version);
    const hasAccessPassword = trsdosPasswordIsSet(entry.accessPassword, entry.version);

    return {
        invisible: entry.isHidden(),
        system: entry.isSystemFile(),
        protectionLevel: level,
        protection: trsdosProtectionLevelToString(level, trsdos.protectionNames),
        hasUpdatePassword,
        hasAccessPassword,
        hasPasswords: hasUpdatePassword || hasAccessPassword,
    };
}

/**
 * Whether a disk's deleted files can be listed, which is so when its file system is a TRSDOS-family one.
 *
 * @param session the disk's session.
 */
export function hasDeletedFileSupport(session: DiskSession): boolean {
    return session.fileSystem instanceof Trsdos;
}

/**
 * The words that describe a deleted file's status in a tooltip, as trs80-tool's "dir" does but with the status
 * only, such as "recoverable (CMD checked)" or "overwritten by LABELS/BAS: sector 7 holds FORMAT's fill".
 *
 * @param file the deleted file.
 */
function deletedStatusText(file: TrsdosDeletedFile): string {
    const contentNote = file.contentNote;
    const owners = file.overwrittenBy.map(dirEntry => dirEntry.getFilename("/"));
    if (file.lockedOut) {
        owners.push("locked-out granules");
    }
    const ownersText = owners.length === 0 ? "" : " by " + (owners.length === 1 ? owners[0] :
        owners.length === 2 ? owners[0] + " and " + owners[1] :
            owners.slice(0, -1).join(", ") + ", and " + owners[owners.length - 1]);
    const contentText = contentNote === undefined ? "" : (owners.length > 0 ? "; " : ": ") + contentNote;

    switch (file.status) {
        case DeletedFileStatus.RECOVERABLE:
            switch (file.evidence) {
                case DeletedFileEvidence.CONTENT:
                    return contentNote === undefined ? "recoverable" : "recoverable (" + contentNote + ")";

                case DeletedFileEvidence.ALLOCATION:
                    return "probably recoverable";

                default:
                    assertNever(file.evidence);
            }

        case DeletedFileStatus.DOUBTFUL:
            return "probably recoverable (GAT marks it used, no file owns it)";

        case DeletedFileStatus.CONFLICT:
            return "conflicts with " + file.conflictsWith.map(dirEntry => dirEntry.getFilename("/")).join(", ");

        case DeletedFileStatus.PARTLY_OVERWRITTEN:
        case DeletedFileStatus.OVERWRITTEN:
            return deletedFileStatusToString(file.status) + ownersText + contentText;

        default:
            assertNever(file.status);
    }
}

/**
 * One short line about a deleted file for a tooltip, matching what trs80-tool's "dir" says, such as "Deleted,
 * recoverable (CMD checked)", with " Can't be undeleted: <reason>." added when the file can't be.
 *
 * @param file the deleted file.
 * @param unkillRefusal why it can't be undeleted, or undefined.
 */
function describeDeletedFile(file: TrsdosDeletedFile, unkillRefusal: string | undefined): string {
    let prefix: string;
    switch (file.kind) {
        case TrsdosDeletedKind.KILLED:
            prefix = "Deleted, ";
            break;

        case TrsdosDeletedKind.UNREACHABLE:
            prefix = "Unreachable entry, ";
            break;

        default:
            assertNever(file.kind);
    }

    const sizeNote = file.sizeUnknown ? ", size unknown (partial write)" : "";
    const refusalText = unkillRefusal === undefined ? "" : " Can't be undeleted: " + unkillRefusal + ".";
    return prefix + deletedStatusText(file) + sizeNote + "." + refusalText;
}

/**
 * What building a row needs to know about the disk, worked out once for all its rows.
 */
interface RowContext {
    session: DiskSession;
    fileSystem: KnownFloppyFileSystem;
    generic: FloppyFileSystem;
    hasDirectories: boolean;
    dialect: BasicDialect;
}

/**
 * Make a row for a file, live or deleted.
 *
 * @param context the disk's facts.
 * @param entry the file's directory entry.
 * @param binary the file's bytes as the disk holds them.
 * @param damage what's wrong with the file's bytes.
 * @param deleted the file's deleted-file facts, or undefined for a live file.
 */
function makeRow(context: RowContext, entry: FloppyDirEntry, binary: Uint8Array, damage: FileDamage,
                 deleted: DeletedRowInfo | undefined): FileRow {

    const fileSystem = context.fileSystem;
    const damaged = damage.isDamaged();
    const hostName = entry.getFilename(".");

    let trs80File: Trs80File;
    let attributes: TrsdosFileAttributes | undefined = undefined;
    let fullName = hostName;
    let name: string;
    let extension: string;
    let dateText: string;
    if (fileSystem instanceof Trsdos && entry instanceof TrsdosDirEntry) {
        // A program's bytes can say that it's for the other BASIC than the DOS's.
        const basicDialect = guessBasicDialect(binary) ?? trsdosBasicDialect(fileSystem);
        trs80File = decodeTrs80File(binary, {filename: hostName, basicDialect});
        attributes = getTrsdosAttributes(fileSystem, entry);
        fullName = entry.getFilename("/");
        name = entry.getBasename();
        extension = entry.getExtension();
        dateText = entry.getFullDateString().trim();
    } else {
        trs80File = decodeTrs80File(binary, {filename: hostName, basicDialect: context.dialect});
        ({name, extension} = splitHostName(hostName));
        if (fileSystem instanceof Mnfs && entry instanceof MnfsEntry) {
            // Show only what the volume recorded: a month or a year isn't a day.
            dateText = entry.modified.toDisplayString();
        } else {
            const date = entry.getDate();
            dateText = date === undefined ? "" : formatYmd(date);
        }
    }

    let isHidden = entry.isHidden();
    if (deleted !== undefined) {
        // The name is only unique among the live files, and the slot makes this one so. It's also the form that
        // "unkill" and "extract --deleted" accept.
        fullName += "@" + deleted.file.hitIndex;
        // An entry whose byte 0 was zeroed has lost its attributes, so what they say isn't evidence.
        if (deleted.file.attributesUnknown) {
            isHidden = false;
        }
    }

    let extractBytes = binary;
    if (fileSystem instanceof UcsdPascal && entry instanceof UcsdPascalFile && entry.isText()) {
        extractBytes = ucsdPascalTextToHost(binary);
    }

    return {
        entry,
        name,
        extension,
        fullName,
        hostName,
        size: entry.getSize(),
        date: entry.getDate(),
        dateText,
        isHidden,
        isSystem: entry.isSystemFile(),
        attributes,
        isFolder: false,
        kind: getFileKind(trs80File, binary, damaged),
        damage: damaged ? damage : undefined,
        bytes: binary,
        extractBytes,
        trs80File,
        hasDirectories: context.hasDirectories,
        deleted,
    };
}

/**
 * The rows for the empty folders of an MNFS volume: those with no file anywhere below them, whether the file is
 * shown or not. A folder that holds files is implied by their paths, so it gets no row. A row's names are the
 * folder's path with a trailing "/", such as "DOCS/OLD/", which can't be a file's name.
 *
 * @param context the disk's facts.
 * @param mnfs the volume.
 * @param includeSystemFiles whether to include folders with the system attribute.
 */
function getFolderRows(context: RowContext, mnfs: Mnfs, includeSystemFiles: boolean): FileRow[] {
    const rows: FileRow[] = [];
    for (const entry of mnfs.getEmptyDirectories(includeSystemFiles)) {
        const name = entry.path.substring(1) + "/";
        const bytes = new Uint8Array(0);
        rows.push({
            entry,
            name,
            extension: "",
            fullName: name,
            hostName: name,
            size: 0,
            date: entry.getDate(),
            dateText: entry.modified.toDisplayString(),
            isHidden: entry.isHidden(),
            isSystem: entry.isSystemFile(),
            attributes: undefined,
            isFolder: true,
            kind: FileKind.FOLDER,
            damage: undefined,
            bytes,
            extractBytes: bytes,
            trs80File: decodeTrs80File(bytes, {filename: name, basicDialect: context.dialect}),
            hasDirectories: true,
            deleted: undefined,
        });
    }
    return rows;
}

/**
 * The rows for a TRSDOS-family disk's deleted files, in directory order.
 *
 * @param context the disk's facts.
 * @param trsdos the file system.
 * @param includeSystemFiles whether to include deleted system files.
 */
function getDeletedRows(context: RowContext, trsdos: Trsdos, includeSystemFiles: boolean): FileRow[] {
    const files = findTrsdosDeletedFiles(trsdos).files;
    const liveNames = new Set(trsdos.getDirEntries(true).map(entry => entry.getFilename("/").toUpperCase()));
    const ruleSet = context.session.getWriteGate()?.ruleSet;

    // How many deleted files (of all of them, whether shown or not) have each name.
    const nameCounts = new Map<string, number>();
    for (const file of files) {
        const name = file.dirEntry.getFilename("/").toUpperCase();
        nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
    }

    const rows: FileRow[] = [];
    for (const file of files) {
        if (!includeSystemFiles && file.dirEntry.isSystemFile()) {
            continue;
        }

        // Reading problems only, since overwritten sectors are what the verdict is about.
        const damaged = file.contents.damage.hasReadProblems();
        const unkillRefusal = whyDeletedFileCantBeRestored(file, damaged, ruleSet, liveNames);
        const plainName = file.dirEntry.getFilename("/");
        const unkillPattern = (nameCounts.get(plainName.toUpperCase()) ?? 0) > 1 ?
            plainName + "@" + file.hitIndex : plainName;
        const deleted: DeletedRowInfo = {
            file,
            extractable: isDeletedFileExtractable(file, damaged),
            unkillRefusal,
            unkillPattern,
            description: describeDeletedFile(file, unkillRefusal),
        };
        rows.push(makeRow(context, file.dirEntry, file.contents.binary, file.contents.damage, deleted));
    }

    return rows;
}

/**
 * The rows of a file listing, in directory order, as trs80-tool's "dir" lists them. This reads every file, to
 * decode it and find its kind and damage, so it's not cheap on a big disk; call it when the disk changes, not on
 * every redraw.
 *
 * @param session the disk's session.
 * @param includeSystemFiles whether to include system files.
 * @param includeDeleted whether to add the deleted files of a TRSDOS-family disk after the live ones. That scans
 * the directory and the allocation map and reads every deleted file, so it's done only when asked for.
 * @param includeFolders whether to add a row for each empty folder of an MNFS disk (see {@link FileRow.isFolder}),
 * in among the files in the volume's own order. Pages that don't handle folder rows leave it off.
 * @returns the rows, or an empty array if the disk has no file system that we recognize.
 */
export function getFileRows(session: DiskSession, includeSystemFiles: boolean, includeDeleted = false,
                            includeFolders = false): FileRow[] {

    const fileSystem: KnownFloppyFileSystem | undefined = session.fileSystem;
    if (fileSystem === undefined) {
        return [];
    }

    // Every file system's entries are its own kind, which the generic interface can read.
    const generic = fileSystem as FloppyFileSystem;
    const context: RowContext = {
        session,
        fileSystem,
        generic,
        hasDirectories: fileSystem instanceof XenixTar || fileSystem instanceof Mnfs,
        dialect: session.getBasicDialect(),
    };

    const rows = generic.getDirEntries(includeSystemFiles).map(entry => {
        const {binary, damage} = generic.readFileWithDamage(entry);
        return makeRow(context, entry, binary, damage, undefined);
    });

    if (includeDeleted && fileSystem instanceof Trsdos) {
        rows.push(... getDeletedRows(context, fileSystem, includeSystemFiles));
    }

    if (includeFolders && fileSystem instanceof Mnfs) {
        // The volume lists parents before what they hold, so merging by its order keeps each folder where it belongs.
        const order = new Map<FloppyDirEntry, number>(fileSystem.entries.map((entry, index) => [entry, index]));
        rows.push(... getFolderRows(context, fileSystem, includeSystemFiles));
        rows.sort((a, b) => (order.get(a.entry) ?? 0) - (order.get(b.entry) ?? 0));
    }

    return rows;
}

/**
 * Leave out the hidden (invisible) files, unless they're wanted. A hidden file that is also a system file stays,
 * since the rows are already the ones that the page chose to show: someone who asked for system files wants to
 * see them, and the DOS's own system files are usually invisible too.
 *
 * @param rows the rows.
 * @param showHidden whether hidden files are wanted, in which case all the rows are kept.
 */
export function omitHiddenRows(rows: FileRow[], showHidden: boolean): FileRow[] {
    return showHidden ? rows : rows.filter(row => !row.isHidden || row.isSystem);
}

/**
 * Keep the rows whose names match a filter, with the wildcards of the "dir" command: "*" matches any run of
 * characters, "?" one character, case doesn't matter, and a "/" in the pattern stands for the ".". Several
 * patterns separated by spaces match a row that any of them matches. A pattern without wildcards names one file
 * exactly. An empty filter keeps every row. System files match wildcards, since the rows are already the ones
 * that the page chose to show.
 *
 * @param rows the rows.
 * @param pattern the filter text.
 */
export function filterRows(rows: FileRow[], pattern: string): FileRow[] {
    const patterns = pattern.split(/\s+/).filter(word => word !== "");
    if (patterns.length === 0) {
        return rows;
    }

    // A pattern that matches nothing isn't an error for a filter, so the unmatched part is ignored.
    // A folder is matched by its path without the trailing "/".
    return selectByPatterns(rows, patterns, {
        name: row => row.isFolder ? row.hostName.substring(0, row.hostName.length - 1) : row.hostName,
        hasDirectories: row => row.hasDirectories,
        isSystem: row => row.isSystem,
    }, true).selected;
}
