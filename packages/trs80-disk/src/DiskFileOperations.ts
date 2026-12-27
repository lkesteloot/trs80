import {
    type BasicDialect, Cpm, DatePrecision, foldMnfsName, Mnfs, MnfsAttribute, type MnfsTime, mnfsTimeFromDate, MnfsEntry, MnfsEntryType, mnfsNameProblem,
    type MnfsWriter, type MnfsWriterEntry, findTrsdosDeletedFiles, type TrsdosDeletedFile, type CpmAddResult, CpmFile, type CpmFilename, cpmFilenameFromHost, cpmFilenameToString,
    knownTrsdosPassword, parseCpmFilename, parseTrsdosFilename, parseTrsdosProtectionLevel, readTrsdosDiskInfo,
    Trsdos, trsdosBlankPasswordHash, type TrsdosVersion, type TrsdosAttributeChanges, type TrsdosDirEntry, type TrsdosDiskInfo,
    type TrsdosAddResult, type TrsdosDiskInfoChanges, type TrsdosFilename, trsdosFilenameFromHost,
    trsdosFilenameToString, type TrsdosProtectionLevel, trsdosProtectionLevels, trsdosProtectionLevelToString,
    TrsdosProtectionNames, trsdosCanStoreDate, uncompressFile, MicroDos, MicroDosFile, type MicroDosWriterEntry, MICRODOS_RESERVED_SECTOR_COUNT,
    microDosNameFromHost, microDosNameProblem,
} from "trs80-base";
import {DiskError, DiskErrorKind} from "./DiskError.js";
import {
    checkImportOptions, importCpmHostFile, importHostFile, importMnfsHostFile, type ImportOptions, stemOf,
} from "./DiskImport.js";
import {DiskSession, DiskWritePurpose} from "./DiskSession.js";
import {
    mnfsPathMatchesPattern, parseDeletedFileSpec, patternHasWildcards, selectByPatterns, systemWildcardHint,
} from "./Patterns.js";
import {pluralizeWithCount} from "./Plural.js";

// The operations behind the disk commands that change files and labels ("kill", "rename", "attrib", "add",
// "mkdir", "rmdir", and "label"). Each does its work on a DiskSession and returns what it did as data, without printing, so
// that the command line and a web page can each show the result their own way. Each works on TRSDOS-family
// disks, on CP/M disks, and on MNFS disks, branching on the session's file system. A CP/M disk's files are in every user area
// (see "CP/M" in FLOPPY_FORMATS.md), which the operations treat as follows: "add" writes user 0, and the others
// match files of every user by name, and refuse a name that matches files in more than one user rather than
// guess.

/**
 * The words for a CP/M user area in a message, such as "user 0 and user 3".
 *
 * @param users the user numbers, in order.
 */
function describeUsers(users: number[]): string {
    return users.map(user => "user " + user).join(" and ");
}

/**
 * Refuse a selection of CP/M files in which one name belongs to files in more than one user area.
 *
 * @param files the selected files.
 * @throws DiskError that names the name and the users.
 */
function requireOneUserPerName(files: CpmFile[]): void {
    for (const file of files) {
        const users = files.filter(other => other.getFilename(".").toUpperCase() === file.getFilename(".").toUpperCase())
            .map(other => other.user);
        if (users.length > 1) {
            throw new DiskError(file.getFilename(".") + " is on the disk in more than one user area (" +
                describeUsers(users) + "), and only user 0 can be named yet, so it can't be told which one you mean");
        }
    }
}

/**
 * What "label" says on a CP/M disk.
 */
const CPM_NO_DISK_INFO = "CP/M 2.2 disks have no name or date.";

/**
 * What readDiskInfo() says on an MNFS disk, which has a label and none of the rest.
 */
const MNFS_NO_DISK_INFO = "An MNFS disk has a label, not a TRSDOS-style name, date, master password, and AUTO command.";

/**
 * The words for what CP/M 2.2 lacks, for the attributes that only TRSDOS has.
 */
const CPM_LACKS_PROTECTION = "CP/M 2.2 has no protection levels, passwords, or dates";

/**
 * What an MNFS file or directory needs for the commands to pick it: the path, the type, and the attributes. Both
 * {@link MnfsEntry} (from a volume that was read) and {@link MnfsWriterEntry} (from a writer, with the changes made
 * so far) have these.
 */
interface MnfsNamed {
    /** The full path, starting with "/". */
    path: string;
    /** Whether it's a file or a directory. */
    type: MnfsEntryType;
    /** The attribute bits (see MnfsAttribute). */
    attributes: number;
}

/**
 * Make an MNFS path from what the user typed: the text without any "/" at the start or end, which every command
 * takes to mean the same thing, since all paths are from the root.
 *
 * @param text the path as typed, such as "DOCS/Letter.txt" or "/DOCS/".
 * @throws DiskError if nothing is left.
 */
function mnfsPathFromText(text: string): string {
    const path = text.trim().replace(/^\/+/, "").replace(/\/+$/, "");
    if (path === "") {
        throw new DiskError("A path is needed, and \"" + text + "\" is the root directory or nothing.");
    }
    return path;
}

/**
 * Whether text names the root directory of an MNFS disk: only "/" characters, and at least one.
 *
 * @param text the path as typed.
 */
function isMnfsRootText(text: string): boolean {
    return /^\/+$/.test(text.trim());
}

/**
 * Every file and directory that a writer holds now, each directory before what's in it.
 *
 * @param writer the writer.
 */
function listMnfsWriterTree(writer: MnfsWriter): MnfsWriterEntry[] {
    const entries: MnfsWriterEntry[] = [];
    const visit = (path: string): void => {
        for (const entry of writer.list(path)) {
            entries.push(entry);
            if (entry.type === MnfsEntryType.DIRECTORY) {
                visit(entry.path);
            }
        }
    };
    visit("/");
    return entries;
}

/**
 * Choose the files of an MNFS volume that the patterns select. Patterns are matched in any case, as
 * {@link mnfsPathMatchesPattern} says. Directories are never selected. As with the other file systems, a name without wildcards selects a system
 * file, and a wildcard never does; hidden files are selected by wildcards.
 *
 * @param all every file and directory of the volume.
 * @param patterns the patterns the user gave. Each must match a file.
 * @param directoryAdvice what to say after the name of a directory that a pattern matched, when it matched no file,
 * such as "use rmdir to remove it."
 * @return the selected files, in the order given.
 * @throws DiskError if a pattern matches no file.
 */
function selectMnfsFiles<T extends MnfsNamed>(all: T[], patterns: string[], directoryAdvice: string): T[] {
    const files = all.filter(entry => entry.type === MnfsEntryType.FILE);
    const {selected, unmatchedPattern, unmatchedOnlySystem} = selectByPatterns<T>(files, patterns, {
        name: entry => entry.path,
        hasDirectories: () => true,
        isSystem: entry => (entry.attributes & MnfsAttribute.SYSTEM) !== 0,
        matches: (entry, pattern) => mnfsPathMatchesPattern(entry.path, pattern),
    }, false);
    if (unmatchedPattern !== undefined) {
        const directory = all.find(entry => entry.type === MnfsEntryType.DIRECTORY &&
            mnfsPathMatchesPattern(entry.path, unmatchedPattern));
        if (directory !== undefined) {
            throw new DiskError("\"" + directory.path.substring(1) + "\" is a directory; " + directoryAdvice);
        }
        throw new DiskError("No file on the disk matches \"" + unmatchedPattern + "\"" +
            systemWildcardHint(unmatchedOnlySystem), DiskErrorKind.NOT_FOUND);
    }

    return selected;
}

/**
 * The words for what MNFS lacks, for the attributes that only TRSDOS has.
 */
const MNFS_LACKS_PROTECTION = "MNFS has no protection levels, passwords, or dates to change";

/**
 * Choose the files that the patterns select, for the commands that take TRS-80 name patterns. A name
 * without wildcards selects the file of that name even if it's a system file, but a wildcard never
 * selects a system file (see selectByPatterns()).
 *
 * @param allEntries the primary entries of the files on the disk (TRSDOS directory entries or CP/M files), in
 * directory order, including system files.
 * @param patterns the name patterns the user gave. Each must match a file.
 * @return the files that any pattern matches, once each, in directory order.
 * @throws DiskError if a pattern matches no file.
 */
export function selectDirEntries<T extends TrsdosDirEntry | CpmFile>(allEntries: T[], patterns: string[]): T[] {
    const { selected, unmatchedPattern, unmatchedOnlySystem } = selectByPatterns<T>(allEntries, patterns, {
        name: dirEntry => dirEntry.getFilename("."),
        hasDirectories: () => false,
        isSystem: dirEntry => dirEntry.isSystemFile(),
    }, false);
    if (unmatchedPattern !== undefined) {
        throw new DiskError("No file on the disk matches \"" + unmatchedPattern + "\"" +
            systemWildcardHint(unmatchedOnlySystem), DiskErrorKind.NOT_FOUND);
    }

    return selected;
}

/**
 * The MicroDOS directory entries that the patterns select, as {@link selectDirEntries} does for TRSDOS. The DOS
 * and the directory count as system files, so a wildcard doesn't select them.
 *
 * @throws DiskError if a pattern matches no file.
 */
function selectMicroDosEntries(entries: readonly MicroDosWriterEntry[], patterns: string[]): MicroDosWriterEntry[] {
    const { selected, unmatchedPattern, unmatchedOnlySystem } = selectByPatterns<MicroDosWriterEntry>([...entries],
        patterns, {
            name: entry => entry.name,
            hasDirectories: () => false,
            isSystem: entry => entry.firstSector < MICRODOS_RESERVED_SECTOR_COUNT,
        }, false);
    if (unmatchedPattern !== undefined) {
        throw new DiskError("No file on the disk matches \"" + unmatchedPattern + "\"" +
            systemWildcardHint(unmatchedOnlySystem), DiskErrorKind.NOT_FOUND);
    }
    return selected;
}

/**
 * Refuse an operation that MicroDOS has nothing for.
 *
 * @throws DiskError if the session's disk is MicroDOS.
 */
function refuseMicroDos(session: DiskSession, what: string): void {
    if (session.fileSystem instanceof MicroDos) {
        throw new DiskError("MicroDOS has no " + what + ".");
    }
}

/**
 * Remove files from the disk, freeing their space. Every pattern must match a file or nothing is removed,
 * and a file that several patterns match is removed once. All the files are removed in one change.
 *
 * @param session the open disk.
 * @param patterns the TRS-80 name patterns that select the files to remove.
 * @return the names of the removed files as the disk shows them (such as "HELLO/BAS", "HELLO.TXT" on CP/M, or
 * "DOCS/Letter.txt" on MNFS, where the names are paths and a wildcard can match in several directories), in
 * directory order. An MNFS read-only or system file is removed only if the session has --force.
 * @throws DiskError if a pattern matches no file or the disk can't be written.
 */
export function killFiles(session: DiskSession, patterns: string[]): string[] {
    const removedNames: string[] = [];

    if (session.fileSystem instanceof Mnfs) {
        session.changeMnfs(DiskWritePurpose.CHANGE, writer => {
            // Reset in case the change runs again.
            removedNames.length = 0;
            const toRemove = selectMnfsFiles(listMnfsWriterTree(writer), patterns, "use rmdir to remove it.");
            for (const entry of toRemove) {
                writer.deleteFile(entry.path, {force: session.forced});
                removedNames.push(entry.path.substring(1));
            }
        });
        return removedNames;
    }

    if (session.fileSystem instanceof MicroDos) {
        session.changeMicroDos(DiskWritePurpose.CHANGE, writer => {
            // Reset in case the change runs again.
            removedNames.length = 0;
            for (const entry of selectMicroDosEntries(writer.getEntries(), patterns)) {
                writer.kill(entry.name);
                removedNames.push(entry.name);
            }
        });
        return removedNames;
    }

    if (session.fileSystem instanceof Cpm) {
        session.changeCpm(DiskWritePurpose.CHANGE, writer => {
            const toRemove = selectDirEntries(writer.getFiles(), patterns);
            requireOneUserPerName(toRemove);
            for (const file of toRemove) {
                writer.deleteFile(file);
                removedNames.push(file.getFilename("."));
            }
        });
        return removedNames;
    }

    session.changeTrsdos(DiskWritePurpose.CHANGE, writer => {
        // Check every pattern before removing anything. The files come in directory order, so the
        // report is stable.
        const toRemove = selectDirEntries(writer.getFiles(), patterns);
        for (const dirEntry of toRemove) {
            writer.deleteFile(dirEntry);
            removedNames.push(dirEntry.getFilename("/"));
        }
    });

    return removedNames;
}

/**
 * What unkillFiles() did.
 */
export interface UnkillResult {
    /** The names of the restored files as the disk shows them (such as "HELLO/BAS"), in directory order. */
    restored: string[];

    /**
     * The deleted files that a wildcard matched but that can't be restored, in directory order, each with the
     * reason (such as "it's partly overwritten by LABELS/BAS").
     */
    skipped: {name: string, reason: string}[];
}

/**
 * Restore deleted files whose data is still there, as TRSDOS 2.7/2.8's UNKILL does (see
 * {@link TrsdosWriter.restoreFile}). Each pattern is a name pattern as the other commands take, and may end in "@"
 * and the file's directory slot (as in "HELLO/BAS@37") to pick one of several deleted files with the same name
 * (see {@link parseDeletedFileSpec}). Wildcards don't select system files, as with "kill", but a name does.
 *
 * - A pattern without wildcards names files that must all be restorable, or nothing is restored.
 * - A pattern with wildcards selects only the restorable deleted files that it matches. The others are in
 *   the result's skipped list.
 * - Every pattern must match at least one deleted file, or nothing is restored.
 * - Two chosen files with the same name are an error that asks for a slot.
 *
 * All the files are restored in one change, so that undo reverses them together. TRSDOS-family disks only.
 *
 * @param session the open disk.
 * @param patterns the TRS-80 name patterns, each with an optional slot, that select the files to restore.
 * @return the restored and skipped files.
 * @throws DiskError if a pattern matches no deleted file, a named file can't be restored, a name is ambiguous, the
 * disk isn't TRSDOS-family, or the disk can't be written.
 */
export function unkillFiles(session: DiskSession, patterns: string[]): UnkillResult {
    if (session.fileSystem instanceof Mnfs) {
        throw new DiskError("MNFS keeps no deleted files to bring back.");
    }
    refuseMicroDos(session, "deleted files to bring back: deleting moves the entries after it up");
    if (!(session.fileSystem instanceof Trsdos)) {
        throw new DiskError("Restoring deleted files isn't supported for " +
            (session.fileSystem?.nameAndVersion ?? "this kind of") + " disks yet.");
    }
    if (patterns.length === 0) {
        throw new DiskError("Name the deleted files to restore.");
    }

    const result: UnkillResult = {restored: [], skipped: []};
    session.changeTrsdos(DiskWritePurpose.CHANGE, writer => {
        // Reset in case the change runs again.
        result.restored = [];
        result.skipped = [];

        const deletedFiles = findTrsdosDeletedFiles(writer.trsdos).files;
        const chosen = new Set<TrsdosDeletedFile>();
        const skipped = new Set<TrsdosDeletedFile>();
        const reasons = new Map<TrsdosDeletedFile, string>();
        for (const file of deletedFiles) {
            const reason = writer.whyFileCantBeRestored(file);
            if (reason !== undefined) {
                reasons.set(file, reason);
            }
        }

        for (const userPattern of patterns) {
            const {pattern, slot} = parseDeletedFileSpec(userPattern);
            const candidates = slot === undefined ? deletedFiles :
                deletedFiles.filter(file => file.hitIndex === slot);
            const {selected, unmatchedPattern, unmatchedOnlySystem} = selectByPatterns<TrsdosDeletedFile>(
                candidates, [pattern], {
                    name: file => file.dirEntry.getFilename("."),
                    hasDirectories: () => false,
                    isSystem: file => file.dirEntry.isSystemFile(),
                }, false);
            if (unmatchedPattern !== undefined) {
                throw new DiskError("No deleted file matches \"" + userPattern + "\"" +
                    systemWildcardHint(unmatchedOnlySystem), DiskErrorKind.NOT_FOUND);
            }

            if (patternHasWildcards(pattern)) {
                for (const file of selected) {
                    if (reasons.has(file)) {
                        skipped.add(file);
                    } else {
                        chosen.add(file);
                    }
                }
            } else {
                if (selected.length > 1) {
                    throw new DiskError(describeAmbiguousDeletedName(selected));
                }
                for (const file of selected) {
                    const reason = reasons.get(file);
                    if (reason !== undefined) {
                        throw new DiskError("Can't restore " + file.dirEntry.getFilename("/") + ": " + reason);
                    }
                    chosen.add(file);
                }
            }
        }

        // Wildcards can choose two files of one name.
        const chosenFiles = deletedFiles.filter(file => chosen.has(file));
        for (const file of chosenFiles) {
            const sameName = chosenFiles.filter(other => other.dirEntry.getFilename("/").toUpperCase() ===
                file.dirEntry.getFilename("/").toUpperCase());
            if (sameName.length > 1) {
                throw new DiskError(describeAmbiguousDeletedName(sameName));
            }
        }

        for (const file of chosenFiles) {
            writer.restoreFile(file);
            result.restored.push(file.dirEntry.getFilename("/"));
        }
        for (const file of deletedFiles.filter(file => skipped.has(file) && !chosen.has(file))) {
            result.skipped.push({name: file.dirEntry.getFilename("/"), reason: reasons.get(file) ?? ""});
        }
    });

    return result;
}

/**
 * The error text for deleted files that have one name and can't be told apart by it.
 *
 * @param files the deleted files with the same name, in directory order.
 */
function describeAmbiguousDeletedName(files: TrsdosDeletedFile[]): string {
    const name = files[0].dirEntry.getFilename("/");
    const slots = files.map(file => file.hitIndex);
    const slotList = slots.length === 2 ? slots.join(" and ") : slots.slice(0, -1).join(", ") + ", and " +
        slots[slots.length - 1];
    return `${files.length} deleted files are named ${name}, in directory slots ${slotList}. ` +
        `Choose one with ${name}@${slots[0]}, for example.`;
}

/**
 * What renameFile() did.
 */
export interface RenameResult {
    /** The old name of the file as it is on the disk, such as "HELLO/BAS". */
    oldName: string;
    /** The new name, such as "HI/BAS". */
    newName: string;
}

/**
 * Rename the one file called oldText to newText, with no wildcards. It's an error if there's no such
 * file or if the new name belongs to another file. The file can be a system file, since it's named.
 *
 * @param session the open disk.
 * @param oldText the file's current name, in any form that parseTrsdosFilename() accepts (parseCpmFilename() on
 * a CP/M disk, and a path on an MNFS disk, such as "DOCS/Letter.txt").
 * @param newText the new name, in the same forms. On an MNFS disk, if it names a directory that exists then the file
 * goes into that directory under its own name (as MyDOS/80's REN does); otherwise it's the new path, and a name
 * without a "/" leaves the file in its directory. "/" is the root directory, so it moves the file to the top level.
 * @throws DiskError if a name is invalid, the file doesn't exist (or on CP/M exists in several users), or the disk
 * can't be written.
 */
export function renameFile(session: DiskSession, oldText: string, newText: string): RenameResult {
    if (session.fileSystem instanceof Cpm) {
        return renameCpmFile(session, oldText, newText);
    }
    if (session.fileSystem instanceof Mnfs) {
        return renameMnfsFile(session, oldText, newText);
    }
    if (session.fileSystem instanceof MicroDos) {
        return renameMicroDosFile(session, oldText, newText);
    }

    const oldFilename = parseTrsdosFilename(oldText);
    if (typeof oldFilename === "string") {
        throw new DiskError(oldFilename);
    }
    const newFilename = parseTrsdosFilename(newText);
    if (typeof newFilename === "string") {
        throw new DiskError(newFilename);
    }
    const oldName = trsdosFilenameToString(oldFilename);
    const newName = trsdosFilenameToString(newFilename);

    let shownOldName = oldName;
    session.changeTrsdos(DiskWritePurpose.CHANGE, writer => {
        const dirEntry = writer.findFile(oldName);
        if (dirEntry === undefined) {
            throw new DiskError("No file on the disk is called " + oldName, DiskErrorKind.NOT_FOUND);
        }
        // The name as it is on the disk.
        shownOldName = dirEntry.getFilename("/");
        writer.renameFile(dirEntry, newFilename);
    });

    return { oldName: shownOldName, newName };
}

/**
 * The MicroDOS half of renameFile(). Names are kept as typed, in upper case, as MicroDOS's file manager keeps them.
 */
function renameMicroDosFile(session: DiskSession, oldText: string, newText: string): RenameResult {
    const oldName = oldText.trim().toUpperCase();
    const newName = newText.trim().toUpperCase();
    const problem = microDosNameProblem(newName);
    if (problem !== undefined) {
        throw new DiskError(problem);
    }
    session.changeMicroDos(DiskWritePurpose.CHANGE, writer => {
        if (writer.find(oldName) === undefined) {
            throw new DiskError("No file on the disk is called " + oldName, DiskErrorKind.NOT_FOUND);
        }
        writer.rename(oldName, newName);
    });
    return { oldName, newName };
}

/**
 * The MNFS half of renameFile(). It moves a file or a directory (the one writer call does both).
 */
function renameMnfsFile(session: DiskSession, oldText: string, newText: string): RenameResult {
    const oldPath = mnfsPathFromText(oldText);
    const toRoot = isMnfsRootText(newText);
    const newPath = toRoot ? "" : mnfsPathFromText(newText);
    // A "/" at the end of the new name says that it's a directory to move into.
    const wantsDirectory = !toRoot && newText.trim().endsWith("/");

    let shownOldName = oldPath;
    let shownNewName = newPath;
    session.changeMnfs(DiskWritePurpose.CHANGE, writer => {
        const entry = writer.find("/" + oldPath);
        if (entry === undefined) {
            throw new DiskError("No file on the disk is called " + oldPath, DiskErrorKind.NOT_FOUND);
        }
        // The name as it is on the disk.
        shownOldName = entry.path.substring(1);

        // The new name is a directory to move into if there's one by that name, other than the object itself (which
        // makes a change of case a rename).
        const destination = toRoot ? undefined : writer.find("/" + newPath);
        if (wantsDirectory) {
            if (destination === undefined) {
                throw new DiskError("No directory on the disk is called " + newPath, DiskErrorKind.NOT_FOUND);
            }
            if (destination.type !== MnfsEntryType.DIRECTORY) {
                throw new DiskError(destination.path.substring(1) + " is a file, not a directory");
            }
        }
        let target: string;
        if (toRoot) {
            target = "/" + entry.name;
        } else if (destination !== undefined && destination.type === MnfsEntryType.DIRECTORY &&
            destination.inode !== entry.inode) {

            target = destination.path + "/" + entry.name;
        } else if (newPath.includes("/")) {
            target = "/" + newPath;
        } else {
            target = entry.path.substring(0, entry.path.lastIndexOf("/") + 1) + newPath;
        }
        writer.rename(entry.path, target);
        shownNewName = (writer.find(target)?.path ?? target).substring(1);
    });

    return { oldName: shownOldName, newName: shownNewName };
}

/**
 * Move files and directories into one existing directory of an MNFS disk, each under its own name, in one change: if
 * any can't go then none does. This is "rename" with several sources.
 *
 * @param session the open disk.
 * @param oldTexts the paths of what to move, such as "DOCS/Letter.txt" and "NOTES".
 * @param directoryText the path of the directory to move them into, which must exist, or "/" for the top level.
 * @return what was moved, in order, with its old and new paths as the disk shows them.
 * @throws DiskError if the disk has no directories, a source or the directory isn't on the disk, the directory
 * is a file, a name is already taken there, a directory would move into itself, or the disk can't be written.
 */
export function moveFiles(session: DiskSession, oldTexts: string[], directoryText: string): RenameResult[] {
    requireDirectories(session, "Moving several files into a directory (rename with several names)");
    const toRoot = isMnfsRootText(directoryText);
    const directoryPath = toRoot ? "" : "/" + mnfsPathFromText(directoryText);

    const results: RenameResult[] = [];
    session.changeMnfs(DiskWritePurpose.CHANGE, writer => {
        // Reset in case the change runs again.
        results.length = 0;
        let directoryName = "";
        if (!toRoot) {
            const directory = writer.find(directoryPath);
            if (directory === undefined) {
                throw new DiskError("No directory on the disk is called " + directoryPath.substring(1),
                    DiskErrorKind.NOT_FOUND);
            }
            if (directory.type !== MnfsEntryType.DIRECTORY) {
                throw new DiskError(directory.path.substring(1) + " is a file, not a directory");
            }
            directoryName = directory.path;
        }

        for (const oldText of oldTexts) {
            const oldPath = mnfsPathFromText(oldText);
            const entry = writer.find("/" + oldPath);
            if (entry === undefined) {
                throw new DiskError("No file on the disk is called " + oldPath, DiskErrorKind.NOT_FOUND);
            }
            const target = directoryName + "/" + entry.name;
            const shownOldName = entry.path.substring(1);
            writer.rename(entry.path, target);
            results.push({oldName: shownOldName, newName: (writer.find(target)?.path ?? target).substring(1)});
        }
    });
    return results;
}

/**
 * The CP/M half of renameFile().
 */
function renameCpmFile(session: DiskSession, oldText: string, newText: string): RenameResult {
    const oldFilename = parseCpmFilename(oldText);
    if (typeof oldFilename === "string") {
        throw new DiskError(oldFilename);
    }
    const newFilename = parseCpmFilename(newText);
    if (typeof newFilename === "string") {
        throw new DiskError(newFilename);
    }
    const oldName = cpmFilenameToString(oldFilename);
    const newName = cpmFilenameToString(newFilename);

    let shownOldName = oldName;
    session.changeCpm(DiskWritePurpose.CHANGE, writer => {
        const files = writer.findFiles(oldFilename);
        if (files.length === 0) {
            throw new DiskError("No file on the disk is called " + oldName, DiskErrorKind.NOT_FOUND);
        }
        requireOneUserPerName(files);
        // The name as it is on the disk.
        shownOldName = files[0].getFilename(".");
        writer.renameFile(files[0], newFilename);
    });

    return { oldName: shownOldName, newName };
}

/**
 * Format a date as YYYY-MM-DD, which is how the user gives one.
 *
 * @param date the date, in local time.
 */
export function formatYmd(date: Date): string {
    return date.getFullYear().toString().padStart(4, "0") + "-" +
        (date.getMonth() + 1).toString().padStart(2, "0") + "-" + date.getDate().toString().padStart(2, "0");
}

/**
 * Find the protection level that the user named for a disk, by the names its DOS uses.
 *
 * @param text the value of --protect: a level's name or its number.
 * @param names which DOS's names the disk uses.
 * @throws DiskError if the text isn't a level, listing the ones that are.
 */
export function parseProtectLevel(text: string, names: TrsdosProtectionNames): TrsdosProtectionLevel {
    const level = parseTrsdosProtectionLevel(text, names);
    if (level === undefined) {
        const valid = trsdosProtectionLevels(names).map(l => trsdosProtectionLevelToString(l, names) + " (" + l + ")");
        throw new DiskError("Invalid --protect \"" + text + "\": use one of " + valid.join(", ") + " (or a number 0 to 7)");
    }
    return level;
}

/**
 * Describe what an "attrib" command asked for, such as "invisible, protection READ, update password set".
 *
 * @param changes the changes, with the protection level resolved.
 * @param names which DOS's protection names the disk uses.
 */
export function describeChanges(changes: AppliedAttributeChanges, names: TrsdosProtectionNames): string {
    const parts: string[] = [];
    if (changes.invisible !== undefined) {
        parts.push(changes.invisible ? "invisible" : "visible");
    }
    if (changes.system !== undefined) {
        parts.push(changes.system ? "system" : "user file");
    }
    if (changes.readOnly !== undefined) {
        parts.push(changes.readOnly ? "read-only" : "read-write");
    }
    if (changes.protectionLevel !== undefined) {
        parts.push("protection " + trsdosProtectionLevelToString(changes.protectionLevel, names));
    }
    if (changes.updatePassword !== undefined) {
        parts.push(changes.updatePassword === "" ? "update password removed" : "update password set");
    }
    if (changes.accessPassword !== undefined) {
        parts.push(changes.accessPassword === "" ? "access password removed" : "access password set");
    }
    if (changes.date === null) {
        parts.push("no date");
    } else if (changes.date !== undefined) {
        parts.push("date " + formatYmd(changes.date));
    }
    return parts.join(", ");
}

/**
 * Describe a file's attributes for "attrib" without changing anything, such as
 * "HELLO/BAS: protection READ, invisible, update password, date 01/05/1983" or, for a CP/M file,
 * "HELLO.TXT: read-only, system", or, for an MNFS file, "DOCS/Letter.txt: read-only, hidden, archive".
 *
 * @param dirEntry the file's primary directory entry, or the CP/M file, or the MNFS file.
 * @param names which DOS's protection names the disk uses.
 */
export function describeAttributes(dirEntry: TrsdosDirEntry | CpmFile | MnfsEntry,
                                   names: TrsdosProtectionNames): string {

    if (dirEntry instanceof MnfsEntry) {
        const mnfsParts = dirEntry.getAttributeNames().map(name => name.replace("_", "-"));
        return dirEntry.getFilename(".") + ": " + (mnfsParts.length === 0 ? "no attributes" : mnfsParts.join(", "));
    }
    if (dirEntry instanceof CpmFile) {
        const cpmParts: string[] = [];
        if (dirEntry.isReadOnly()) {
            cpmParts.push("read-only");
        }
        if (dirEntry.isSystemFile()) {
            cpmParts.push("system");
        }
        if (dirEntry.extents[0].archived) {
            cpmParts.push("archived");
        }
        return dirEntry.getFilename(".") + ": " + (cpmParts.length === 0 ? "no attributes" : cpmParts.join(", "));
    }

    const parts = ["protection " + trsdosProtectionLevelToString(dirEntry.getProtectionLevel(), names)];
    if (dirEntry.isHidden()) {
        parts.push("invisible");
    }
    if (dirEntry.isSystemFile()) {
        parts.push("system");
    }
    if (trsdosPasswordIsSet(dirEntry.updatePassword, dirEntry.version)) {
        parts.push("update password");
    }
    if (trsdosPasswordIsSet(dirEntry.accessPassword, dirEntry.version)) {
        parts.push("access password");
    }
    if (dirEntry.hasDate()) {
        parts.push("date " + dirEntry.getFullDateString().trim());
    }
    return dirEntry.getFilename("/") + ": " + parts.join(", ");
}

/**
 * What the user asked changeAttributes() to change. Every field that is undefined is left alone.
 */
export interface AttributeRequest {
    /** Whether to hide the files from directory listings. */
    invisible?: boolean | undefined;
    /** Whether to make the files system files. */
    system?: boolean | undefined;
    /** Whether to make the files read-only (R/O). Only CP/M has this attribute; TRSDOS has protection levels. */
    readOnly?: boolean | undefined;
    /**
     * The protection level as the user typed it, a name or a number. It's parsed against the names that
     * the disk's own DOS uses, inside the change.
     */
    protect?: string | undefined;
    /** The update (owner) password, or "" for none. */
    updatePassword?: string | undefined;
    /** The access (user) password, or "" for none. */
    accessPassword?: string | undefined;
    /** The date, or null to remove it. */
    date?: Date | null | undefined;
}

/**
 * The attributes that changeAttributes() applied: TRSDOS's, and CP/M's read-only flag.
 */
export interface AppliedAttributeChanges extends TrsdosAttributeChanges {
    /** Whether the files became read-only (true) or read-write (false). Only on a CP/M disk. */
    readOnly?: boolean | undefined;
}

/**
 * What changeAttributes() did.
 */
export interface AttributeChangeResult {
    /** The names of the files that changed as the disk shows them (such as "HELLO/BAS"), in directory order. */
    files: string[];
    /**
     * The changes as applied, with the protection level resolved. On a CP/M disk these are the ones that were
     * asked for (invisible and system both mean SYS there, and read-only is R/O).
     */
    changes: AppliedAttributeChanges;
    /**
     * The disk's protection names, for describing the changes with describeChanges(). A CP/M disk has no protection
     * levels, so it has TRSDOS's default names, which nothing shows.
     */
    protectionNames: TrsdosProtectionNames;
}

/**
 * Change attributes on the files that the patterns select, in one change, so that either every file
 * changes or none does. Every pattern must match a file.
 *
 * @param session the open disk.
 * @param patterns the TRS-80 name patterns that select the files.
 * @param request what to change.
 * @throws DiskError if the protection level is invalid, a pattern matches no file, or the disk can't be written.
 */
export function changeAttributes(session: DiskSession, patterns: string[],
                                 request: AttributeRequest): AttributeChangeResult {

    refuseMicroDos(session, "attributes (only a type letter and a remark)");
    if (session.fileSystem instanceof Cpm) {
        return changeCpmAttributes(session, patterns, request);
    }
    if (session.fileSystem instanceof Mnfs) {
        return changeMnfsAttributes(session, patterns, request);
    }
    if (request.readOnly !== undefined) {
        throw new DiskError("TRSDOS has protection levels, not a read-only attribute; use --protect");
    }

    const changes: TrsdosAttributeChanges = {};
    changes.invisible = request.invisible;
    changes.system = request.system;
    changes.updatePassword = request.updatePassword;
    changes.accessPassword = request.accessPassword;
    changes.date = request.date;

    const files: string[] = [];
    let protectionNames: TrsdosProtectionNames | undefined;
    session.changeTrsdos(DiskWritePurpose.CHANGE, writer => {
        // The level's name depends on the disk, so it's parsed here. Everything is checked before
        // the first file changes.
        const names = writer.trsdos.protectionNames;
        protectionNames = names;
        if (request.protect !== undefined) {
            changes.protectionLevel = parseProtectLevel(request.protect, names);
        }
        const selected = selectDirEntries(writer.getFiles(), patterns);
        for (const dirEntry of selected) {
            writer.setAttributes(dirEntry, changes);
            files.push(dirEntry.getFilename("/"));
        }
    });

    // changeTrsdos() either runs the callback or throws.
    return { files, changes, protectionNames: protectionNames! };
}

/**
 * The CP/M half of changeAttributes(): R/O and SYS, in every directory entry of each file. The TRSDOS-only options
 * are refused before anything changes.
 */
function changeCpmAttributes(session: DiskSession, patterns: string[],
                             request: AttributeRequest): AttributeChangeResult {

    if (request.protect !== undefined || request.updatePassword !== undefined ||
        request.accessPassword !== undefined || request.date !== undefined) {

        throw new DiskError("--protect, --password, --access-password, --date, and --no-date don't apply to CP/M " +
            "disks: " + CPM_LACKS_PROTECTION);
    }
    // Both mean SYS, which hides the file from DIR.
    if (request.invisible !== undefined && request.system !== undefined && request.invisible !== request.system) {
        throw new DiskError("On a CP/M disk, invisible and system both mean SYS, so they can't ask for different things");
    }
    const system = request.invisible ?? request.system;

    const changes: AppliedAttributeChanges = {
        invisible: request.invisible,
        system: request.system,
        readOnly: request.readOnly,
    };
    const files: string[] = [];
    session.changeCpm(DiskWritePurpose.CHANGE, writer => {
        const selected = selectDirEntries(writer.getFiles(), patterns);
        requireOneUserPerName(selected);
        for (const file of selected) {
            writer.setAttributes(file, {system, readOnly: request.readOnly});
            files.push(file.getFilename("."));
        }
    });

    return { files, changes, protectionNames: TrsdosProtectionNames.LDOS };
}

/**
 * The MNFS half of changeAttributes(): read-only, system, and hidden (which is what --invisible sets). The
 * TRSDOS-only options are refused before anything changes.
 */
function changeMnfsAttributes(session: DiskSession, patterns: string[],
                              request: AttributeRequest): AttributeChangeResult {

    if (request.protect !== undefined || request.updatePassword !== undefined ||
        request.accessPassword !== undefined || request.date !== undefined) {

        throw new DiskError("--protect, --password, --access-password, --date, and --no-date don't apply to MNFS " +
            "disks: " + MNFS_LACKS_PROTECTION);
    }

    const changes: AppliedAttributeChanges = {
        invisible: request.invisible,
        system: request.system,
        readOnly: request.readOnly,
    };
    const files: string[] = [];
    session.changeMnfs(DiskWritePurpose.CHANGE, writer => {
        // Reset in case the change runs again.
        files.length = 0;
        const selected = selectMnfsFiles(listMnfsWriterTree(writer), patterns,
            "only the attributes of files can be changed.");
        for (const entry of selected) {
            writer.setAttributes(entry.path, {
                readOnly: request.readOnly,
                system: request.system,
                hidden: request.invisible,
            });
            files.push(entry.path.substring(1));
        }
    });

    return { files, changes, protectionNames: TrsdosProtectionNames.LDOS };
}

/**
 * The attributes of some files, as listAttributes() returns them.
 */
export interface AttributeListing {
    /**
     * The primary directory entries of the selected files (or CP/M files), in directory order. The files of a
     * CP/M disk have R/O and SYS, and no protection level, passwords or date. The files of an MNFS disk have its
     * attribute bits, and the same lack.
     */
    dirEntries: (TrsdosDirEntry | CpmFile | MnfsEntry)[];
    /** The disk's protection names, for describing the entries with describeAttributes(). */
    protectionNames: TrsdosProtectionNames;
}

/**
 * Read the attributes of the files that the patterns select, changing nothing.
 *
 * @param session the open disk.
 * @param patterns the TRS-80 name patterns that select the files. Each must match a file.
 * @throws DiskError if the disk is neither TRSDOS-family, CP/M, nor MNFS, or a pattern matches no file.
 */
export function listAttributes(session: DiskSession, patterns: string[]): AttributeListing {
    const trsdos = session.fileSystem;
    if (trsdos instanceof Cpm) {
        return { dirEntries: selectDirEntries(trsdos.getDirEntries(true), patterns),
            protectionNames: TrsdosProtectionNames.LDOS };
    }
    if (trsdos instanceof Mnfs) {
        return { dirEntries: selectMnfsFiles(trsdos.entries, patterns, "only the attributes of files can be shown."),
            protectionNames: TrsdosProtectionNames.LDOS };
    }
    if (!(trsdos instanceof Trsdos)) {
        throw new DiskError("Can't show attributes: " + (trsdos === undefined ?
            "can't find a DOS directory on \"" + session.name + "\"" :
            trsdos.nameAndVersion + " disks aren't TRSDOS-family"));
    }
    const dirEntries = selectDirEntries(trsdos.getDirEntries(true), patterns);
    return { dirEntries, protectionNames: trsdos.protectionNames };
}

/**
 * Describe a disk's master password for the user, without revealing more than the hash tells us: the
 * password is only known if it's one of the two common ones.
 *
 * @param passwordHash the hash of the password.
 * @param version the disk's layout, whose hash it is (TRSDOS 1.3 has its own).
 */
export function describeMasterPassword(passwordHash: number, version: TrsdosVersion): string {
    const password = knownTrsdosPassword(passwordHash, version);
    if (password === undefined) {
        return "set (hash 0x" + passwordHash.toString(16).toUpperCase().padStart(4, "0") + ")";
    }
    return password === "" ? "blank" : password;
}

/**
 * Whether a directory entry's password hash is that of a real password, not the blank one.
 *
 * @param hash the hash, or undefined if the entry has none (an access password whose bytes hold a time stamp,
 * or a TRSDOS 1.3 system file).
 * @param version the disk's layout, whose blank hash differs on TRSDOS 1.3.
 */
export function trsdosPasswordIsSet(hash: number | undefined, version: TrsdosVersion): boolean {
    return hash !== undefined && hash !== trsdosBlankPasswordHash(version);
}

/**
 * Describe a disk's AUTO command for the user.
 *
 * @param autoCommand the command, empty for none, or undefined if the disk has no place to keep it.
 */
export function describeAutoCommand(autoCommand: string | undefined): string {
    if (autoCommand === undefined) {
        return "unknown (the disk has no system information sector)";
    }
    return autoCommand === "" ? "none" : autoCommand;
}

/**
 * Read the name, date, master password and AUTO command of the session's disk.
 *
 * @param session the open disk.
 * @return the information. The disk's DOS decides where the AUTO command is read from.
 * @throws DiskError if the disk isn't TRSDOS-family or its information can't be read.
 */
export function readDiskInfo(session: DiskSession): TrsdosDiskInfo {
    refuseMicroDos(session, "disk name, date or password");
    const trsdos = session.fileSystem;
    if (trsdos instanceof Cpm) {
        throw new DiskError(CPM_NO_DISK_INFO);
    }
    if (trsdos instanceof Mnfs) {
        throw new DiskError(MNFS_NO_DISK_INFO);
    }
    if (!(trsdos instanceof Trsdos)) {
        throw new DiskError("Can't show the disk's information: " + (trsdos === undefined ?
            "can't find a DOS directory on \"" + session.name + "\"" :
            trsdos.nameAndVersion + " disks aren't TRSDOS-family"));
    }
    const info = readTrsdosDiskInfo(trsdos, session.getWriteGate()?.ruleSet);
    if (typeof info === "string") {
        throw new DiskError("Can't read the disk's information: " + info);
    }
    return info;
}

/**
 * Read the volume label of an MNFS disk. "label" shows it, but can't change it yet.
 *
 * @param session the open disk.
 * @return the label, which is up to 16 characters.
 * @throws DiskError if the disk isn't MNFS.
 */
export function readMnfsLabel(session: DiskSession): string {
    const mnfs = session.fileSystem;
    if (!(mnfs instanceof Mnfs)) {
        throw new DiskError("The disk isn't an MNFS disk.");
    }
    return mnfs.superblock.label;
}

/**
 * Change the disk's name, date, master password or AUTO command in one write.
 *
 * @param session the open disk.
 * @param changes what to change.
 * @return the disk's information read back after the change, which may differ from what was asked for
 * (an uppercased name, for instance).
 * @throws DiskError if the disk can't be written or a value isn't accepted.
 */
export function changeDiskInfo(session: DiskSession, changes: TrsdosDiskInfoChanges): TrsdosDiskInfo {
    refuseMicroDos(session, "disk name, date or password");
    if (session.fileSystem instanceof Cpm) {
        throw new DiskError(CPM_NO_DISK_INFO);
    }
    if (session.fileSystem instanceof Mnfs) {
        throw new DiskError("Changing an MNFS disk's label isn't supported.");
    }
    session.changeTrsdos(DiskWritePurpose.CHANGE, writer => {
        writer.setDiskInfo(changes);
    });
    return readDiskInfo(session);
}

/**
 * A host file to add: its bytes, and how to refer to it.
 */
export interface AddFileSource {
    /** How the user named it, for messages that name the file (the CLI's host pathname). */
    label: string;
    /** Its name without directories, which its TRSDOS name and conversion come from. */
    name: string;
    /** Its bytes, before any conversion. */
    bytes: Uint8Array;
    /**
     * How to convert this file, instead of the options' binary and sourceBasic (which every file without this
     * gets), such as to copy a file that came off another disk byte for byte but still convert its BASIC
     * when the disks' BASICs differ.
     */
    conversion?: Pick<ImportOptions, "binary" | "sourceBasic"> | undefined;
    /**
     * The file's own date, recorded when options.date is undefined, and only if the DOS can store it as it is
     * (otherwise the file gets none, without a warning, since the user didn't ask for a date). On CP/M, only a CP/M 3
     * disk that keeps date stamps records it. An MNFS disk always records it as the file's modified time, at the precision
     * below.
     */
    date?: Date | undefined;
    /**
     * How much of date is meaningful, as the source recorded it. Defaults to MOMENT (an exact instant, as a host file's
     * time is). An MNFS disk keeps it, so that a date-only value stays a date; other disks ignore it.
     */
    datePrecision?: DatePrecision | undefined;
    /**
     * The logical record length that the source DOS recorded, 1 to 256, or undefined if it has none (a host file). An
     * MNFS disk records it in the file's inode; other disks ignore it.
     */
    recordLength?: number | undefined;
    /** Whether the file is a system file, in addition to the options' system. On CP/M this means SYS. */
    system?: boolean | undefined;
    /** Whether the file is hidden from directory listings, in addition to the options' invisible. On CP/M this means SYS. */
    invisible?: boolean | undefined;
}

/**
 * How to add files (the add command's options, parsed).
 */
export interface AddOptions {
    /**
     * The TRSDOS (or CP/M) name for the one file (--as), or undefined to make names from the host names. On an MNFS
     * disk it's a path, such as "DOCS/Letter.txt", into a directory that exists.
     */
    as?: string | undefined;
    /**
     * The MNFS directory that the files go in (--into), such as "DOCS" or "/DOCS/LETTERS", which must exist, or
     * undefined or "/" for the top level. Each file is named from its host name as usual. It's an error on other
     * disks, and with --as.
     */
    into?: string | undefined;
    /** Keep BASIC programs as text instead of tokenizing them (--ascii). Not on CP/M, where .bas is text anyway. */
    ascii: boolean;
    /** Copy every file exactly as it is (--binary). */
    binary: boolean;
    /** Treat every file as text, converting only its line endings (--text). */
    text: boolean;
    /** The BASIC to tokenize for (--basic, or the disk's). */
    basic: BasicDialect;
    /**
     * The BASIC of the disk that the files were copied from, when they came from one (a page's copy between
     * disks; the command line has no option for it), or undefined. Tokenized programs are
     * read as this BASIC's when their bytes don't say, and converted if it isn't the disk's.
     */
    sourceBasic?: BasicDialect | undefined;
    /** Make the files system files (--system). On CP/M this and --invisible both mean SYS. On MNFS --invisible is hidden. */
    system: boolean;
    /** Hide the files from directory listings (--invisible). */
    invisible: boolean;
    /** Replace files that are already on the disk (--overwrite). */
    overwrite: boolean;
    /**
     * The date to record on the files (--date). CP/M 2.2 records none, so it's refused there, and so is it on a CP/M 3
     * disk without date stamp entries or a label that turns stamps on. On an MNFS disk it's recorded as a date only
     * (no time), and overrides the source's own date.
     */
    date?: Date | undefined;
}

/**
 * What will happen to one host file, as planAdd() works it out.
 */
export interface AddPlanItem {
    /** The host file. */
    source: AddFileSource;
    /**
     * Why this file can't be added (the message of the error that the add command throws for it), or
     * undefined if it can.
     */
    problem: string | undefined;
    /**
     * Its TRSDOS name, or undefined if no name could be made for it. It's set even when there's a
     * problem, if the problem comes after the name (a name that an earlier file has too). A CP/M name has the
     * same shape.
     */
    filename: TrsdosFilename | CpmFilename | undefined;
    /** Its name as text, such as "HELLO/BAS" (or "HELLO.TXT" on CP/M), or "" if filename is undefined. */
    name: string;
    /** Whether the name differs from the host name (so the CLI says "x will be Y."). */
    nameChanged: boolean;
    /** The bytes to store, after conversion, or undefined if the conversion failed. */
    contents: Uint8Array | undefined;
    /** What the conversion did, such as "Tokenized hello.bas.", to show when the file is added. */
    conversionMessages: string[];
    /** The same, worded for a preview before the file is added, such as "Tokenizes hello.bas.". */
    plannedConversionMessages: string[];
    /** What may be wrong with the host file, though it was converted (see ImportResult.warnings). */
    conversionWarnings: string[];
    /** The name (as the disk shows it) of the file already on the disk that this would replace, or undefined. */
    existingName: string | undefined;
}

/**
 * Check that --as is used with exactly one host file.
 *
 * @param as the --as value, or undefined if it wasn't given.
 * @param fileCount how many host files were given.
 * @throws DiskError if --as was given and the count isn't one.
 */
function checkAddAsCount(as: string | undefined, fileCount: number): void {
    if (as !== undefined && fileCount !== 1) {
        throw new DiskError("--as names one file, but " + pluralizeWithCount(fileCount, "host file") +
            " " + (fileCount === 1 ? "was" : "were") + " given");
    }
}

/**
 * Work out what adding host files would do, without changing anything: convert each file for the disk,
 * choose its TRSDOS name, and find which files on the disk it would replace. A problem with one file
 * goes in that item's problem and planning carries on, so that every problem can be shown at once. A file
 * that's already on the disk isn't a problem here (see existingName); addFiles() decides about that.
 *
 * This doesn't check that the disk can be written, which addFiles() does.
 *
 * @param session the open disk.
 * @param sources the host files, in order.
 * @param options how to add them.
 * @throws DiskError for a problem with the whole request: --as with other than one file, --into with --as or
 * on a disk without directories, or --binary with --ascii or --text.
 */
export function planAdd(session: DiskSession, sources: AddFileSource[], options: AddOptions): AddPlanItem[] {
    checkAddAsCount(options.as, sources.length);
    checkImportOptions(options);

    const fileSystem = session.fileSystem;
    if (options.into !== undefined) {
        if (options.as !== undefined) {
            throw new DiskError("--into and --as can't be used together; give --as the full path");
        }
        if (!(fileSystem instanceof Mnfs)) {
            throw new DiskError("--into only applies to MNFS disks, which have directories");
        }
    }
    if (fileSystem instanceof Mnfs) {
        return planMnfsAdd(fileSystem, sources, options);
    }
    if (fileSystem instanceof MicroDos) {
        return planMicroDosAdd(fileSystem, sources, options);
    }
    const isCpm = fileSystem instanceof Cpm;
    if (isCpm) {
        if (options.ascii) {
            throw new DiskError("--ascii doesn't apply to CP/M disks, where .bas files are text unless they're " +
                "tokenized; use --binary to copy a file as it is");
        }
        if (options.date !== undefined && !fileSystem.recordsDates) {
            throw new DiskError("--date doesn't apply to this CP/M disk: CP/M 2.2 records no dates, and CP/M 3 " +
                "records them only when INITDIR has made date stamp entries and the label turns stamps on");
        }
    }
    // The existing files whose names a new one can collide with: CP/M adds to user 0 only.
    const existingEntries: (TrsdosDirEntry | CpmFile)[] = fileSystem instanceof Trsdos ? fileSystem.getDirEntries(true) :
        fileSystem instanceof Cpm ? fileSystem.getDirEntries(true).filter(file => file.user === 0) : [];
    const separator = isCpm ? "." : "/";

    const items: AddPlanItem[] = [];
    for (const originalSource of sources) {
        let source = originalSource;
        let gzipProblem: string | undefined;
        try {
            // A gzipped host file is added as the file inside it, under the name without ".gz".
            const uncompressed = uncompressFile(originalSource.name, originalSource.bytes);
            // Keep any other properties of the source, which a caller may have added.
            source = {...originalSource, name: uncompressed.name, bytes: uncompressed.bytes};
        } catch (e: any) {
            gzipProblem = "Can't read \"" + originalSource.label + "\": " + (e.message ?? String(e));
        }

        const item: AddPlanItem = {
            source,
            problem: undefined,
            filename: undefined,
            name: "",
            nameChanged: false,
            contents: undefined,
            conversionMessages: [],
            plannedConversionMessages: [],
            conversionWarnings: [],
            existingName: undefined,
        };
        items.push(item);
        if (gzipProblem !== undefined) {
            item.problem = gzipProblem;
            continue;
        }

        // Convert before choosing the name, since the conversion can change the extension.
        let imported;
        try {
            const conversion = source.conversion;
            imported = (isCpm ? importCpmHostFile : importHostFile)(source.name, source.bytes, {
                ascii: options.ascii,
                binary: conversion === undefined ? options.binary : conversion.binary,
                text: options.text,
                basic: options.basic,
                sourceBasic: conversion === undefined ? options.sourceBasic : conversion.sourceBasic,
            });
        } catch (e) {
            if (e instanceof DiskError) {
                item.problem = e.message;
                continue;
            }
            throw e;
        }
        item.contents = imported.contents;
        item.conversionMessages = imported.messages;
        item.plannedConversionMessages = imported.plannedMessages;
        item.conversionWarnings = imported.warnings;

        if (options.as !== undefined) {
            const parsed = isCpm ? parseCpmFilename(options.as) : parseTrsdosFilename(options.as);
            if (typeof parsed === "string") {
                item.problem = parsed;
                continue;
            }
            item.filename = parsed;
        } else {
            const nameToConvert = imported.extension === undefined ? source.name :
                stemOf(source.name) + "." + imported.extension;
            const converted = isCpm ? cpmFilenameFromHost(nameToConvert) : trsdosFilenameFromHost(nameToConvert);
            if (typeof converted === "string") {
                item.problem = converted;
                continue;
            }
            item.filename = converted.filename;
            item.nameChanged = converted.changed;
        }
        item.name = isCpm ? cpmFilenameToString(item.filename) : trsdosFilenameToString(item.filename);

        const duplicate = items.find(other => other !== item && other.filename !== undefined &&
            other.name === item.name);
        if (duplicate !== undefined) {
            item.problem = "\"" + duplicate.source.label + "\" and \"" + source.label + "\" would both be " +
                item.name + " on the disk";
            continue;
        }

        const upperName = item.name.toUpperCase();
        const existing = existingEntries.find(dirEntry => dirEntry.getFilename(separator).toUpperCase() === upperName);
        if (existing !== undefined) {
            // The name as it is on the disk.
            item.existingName = existing.getFilename(separator);
        }
    }

    return items;
}

/**
 * The MicroDOS half of planAdd(). A file is converted as for TRSDOS (a .bas text file is tokenized, which makes it a
 * program, "P"; anything else is data, "D"), and named after the host file's name without its extension, in upper
 * case and cut to ten characters, or as --as says.
 */
function planMicroDosAdd(microDos: MicroDos, sources: AddFileSource[], options: AddOptions): AddPlanItem[] {
    if (options.date !== undefined) {
        throw new DiskError("--date doesn't apply to MicroDOS disks, which record no dates");
    }
    const items: AddPlanItem[] = [];
    for (const originalSource of sources) {
        let source = originalSource;
        const item: AddPlanItem = {
            source,
            problem: undefined,
            filename: undefined,
            name: "",
            nameChanged: false,
            contents: undefined,
            conversionMessages: [],
            plannedConversionMessages: [],
            conversionWarnings: [],
            existingName: undefined,
        };
        items.push(item);
        try {
            const uncompressed = uncompressFile(originalSource.name, originalSource.bytes);
            source = {...originalSource, name: uncompressed.name, bytes: uncompressed.bytes};
            item.source = source;
        } catch (e: any) {
            item.problem = "Can't read \"" + originalSource.label + "\": " + (e.message ?? String(e));
            continue;
        }

        try {
            const conversion = source.conversion;
            const imported = importHostFile(source.name, source.bytes, {
                ascii: options.ascii,
                binary: conversion === undefined ? options.binary : conversion.binary,
                text: options.text,
                basic: options.basic,
                sourceBasic: conversion === undefined ? options.sourceBasic : conversion.sourceBasic,
            });
            item.contents = imported.contents;
            item.conversionMessages = imported.messages;
            item.plannedConversionMessages = imported.plannedMessages;
            item.conversionWarnings = imported.warnings;
        } catch (e) {
            if (e instanceof DiskError) {
                item.problem = e.message;
                continue;
            }
            throw e;
        }

        const name = options.as !== undefined ? options.as.trim().toUpperCase() : microDosNameFromHost(source.name);
        if (name === undefined) {
            item.problem = "Can't make a MicroDOS filename from \"" + source.name + "\"; give one with --as";
            continue;
        }
        const nameProblem = microDosNameProblem(name);
        if (nameProblem !== undefined) {
            item.problem = nameProblem;
            continue;
        }
        item.name = name;
        item.nameChanged = options.as === undefined && name !== source.name;

        const duplicate = items.find(other => other !== item && other.name === item.name);
        if (duplicate !== undefined) {
            item.problem = "\"" + duplicate.source.label + "\" and \"" + source.label + "\" would both be " +
                item.name + " on the disk";
            continue;
        }
        const existing = microDos.files.find((file: MicroDosFile) => file.name === name);
        if (existing !== undefined) {
            item.existingName = existing.name;
        }
    }
    return items;
}

/**
 * The MicroDOS half of addFiles(): each file goes into the first run of free sectors that holds it (see
 * {@link MicroDosWriter.writeFile}), as a program if it's tokenized BASIC and as data otherwise. Replacing a file
 * keeps its directory entry's place and remark.
 */
function addMicroDosFiles(session: DiskSession, plan: AddPlanItem[], options: AddOptions): AddFilesResult {
    const files: AddedFile[] = [];
    session.changeMicroDos(DiskWritePurpose.CHANGE, writer => {
        // Reset in case the change runs again.
        files.length = 0;
        for (const item of plan) {
            const contents = item.contents!;
            const replaced = writer.find(item.name) !== undefined;
            if (replaced && !options.overwrite) {
                throw new DiskError(item.name + " is already on the disk (use --overwrite to replace it)");
            }
            writer.writeFile(item.name, contents, {replace: replaced});
            files.push({name: item.name, size: contents.length, replaced, conversionMessages: item.conversionMessages});
        }
    });
    return { files, warnings: [] };
}

/**
 * Why an MNFS path isn't one to put a new file at, or undefined if it is, going by the volume as it is. Every part
 * must be a name that the format allows, and every directory on the way must exist.
 *
 * @param mnfs the volume.
 * @param path the path without its leading "/".
 */
function mnfsPathProblem(mnfs: Mnfs, path: string): string | undefined {
    const parts = path.split("/");
    for (const part of parts) {
        if (part === "") {
            return "\"" + path + "\" has an empty name in it";
        }
        const problem = mnfsNameProblem(part);
        if (problem !== undefined) {
            return "\"" + part + "\" isn't a name that MNFS allows: " + problem;
        }
    }

    for (let i = 1; i < parts.length; i++) {
        const directoryPath = "/" + parts.slice(0, i).join("/");
        const folded = foldMnfsName(directoryPath);
        const directory = mnfs.entries.find(entry => foldMnfsName(entry.path) === folded);
        if (directory === undefined) {
            return "the directory \"" + directoryPath.substring(1) + "\" isn't on the disk (\"mkdir\" makes it)";
        }
        if (directory.type !== MnfsEntryType.DIRECTORY) {
            return "\"" + directoryPath.substring(1) + "\" is a file, not a directory";
        }
    }
    return undefined;
}

/**
 * The entry of an MNFS volume that a new path would collide with: one in the same directory with the same name,
 * ignoring case. An entry whose alias equals the name isn't one, since the writer gives it another alias.
 *
 * @param mnfs the volume.
 * @param path the new path without its leading "/".
 */
function findMnfsCollision(mnfs: Mnfs, path: string): MnfsEntry | undefined {
    const folded = foldMnfsName("/" + path);
    return mnfs.entries.find(entry => foldMnfsName(entry.path) === folded);
}

/**
 * The MNFS half of planAdd(). Names are the host file's name as it is, or the path given by --as, with no
 * conversion of the name (MNFS keeps case and long names), and the contents are copied as they are unless --text
 * says to convert line endings.
 *
 * @param mnfs the volume.
 * @param sources the host files.
 * @param options how to add them.
 * @throws DiskError for --ascii, which has no meaning here.
 */
function planMnfsAdd(mnfs: Mnfs, sources: AddFileSource[], options: AddOptions): AddPlanItem[] {
    if (options.ascii) {
        throw new DiskError("--ascii doesn't apply to MNFS disks, which keep BASIC programs as they are; use --text " +
            "to convert a text file's line endings");
    }

    const items: AddPlanItem[] = [];
    for (const originalSource of sources) {
        let source = originalSource;
        let gzipProblem: string | undefined;
        try {
            // A gzipped host file is added as the file inside it, under the name without ".gz".
            const uncompressed = uncompressFile(originalSource.name, originalSource.bytes);
            // Keep any other properties of the source, which a caller may have added.
            source = {...originalSource, name: uncompressed.name, bytes: uncompressed.bytes};
        } catch (e: any) {
            gzipProblem = "Can't read \"" + originalSource.label + "\": " + (e.message ?? String(e));
        }

        const item: AddPlanItem = {
            source,
            problem: undefined,
            // An MNFS name is a path, which the name holds.
            filename: undefined,
            name: "",
            nameChanged: false,
            contents: undefined,
            conversionMessages: [],
            plannedConversionMessages: [],
            conversionWarnings: [],
            existingName: undefined,
        };
        items.push(item);
        if (gzipProblem !== undefined) {
            item.problem = gzipProblem;
            continue;
        }

        try {
            const conversion = source.conversion;
            const imported = importMnfsHostFile(source.name, source.bytes, {
                ascii: options.ascii,
                binary: conversion === undefined ? options.binary : conversion.binary,
                text: options.text,
                basic: options.basic,
                sourceBasic: conversion === undefined ? options.sourceBasic : conversion.sourceBasic,
            });
            item.contents = imported.contents;
            item.conversionMessages = imported.messages;
            item.plannedConversionMessages = imported.plannedMessages;
            item.conversionWarnings = imported.warnings;
        } catch (e) {
            if (e instanceof DiskError) {
                item.problem = e.message;
                continue;
            }
            throw e;
        }

        let path: string;
        if (options.as !== undefined) {
            path = options.as.trim().replace(/^\/+/, "");
        } else if (options.into !== undefined) {
            const directory = options.into.trim().replace(/^\/+/, "").replace(/\/+$/, "");
            path = directory === "" ? source.name : directory + "/" + source.name;
        } else {
            path = source.name;
        }
        const pathProblem = mnfsPathProblem(mnfs, path);
        if (pathProblem !== undefined) {
            item.problem = "Can't add \"" + source.label + "\" as \"" + path + "\": " + pathProblem;
            continue;
        }
        item.name = path;

        const folded = foldMnfsName(path);
        const duplicate = items.find(other => other !== item && other.name !== "" &&
            foldMnfsName(other.name) === folded);
        if (duplicate !== undefined) {
            item.problem = "\"" + duplicate.source.label + "\" and \"" + source.label + "\" would both be " +
                item.name + " on the disk";
            continue;
        }

        const existing = findMnfsCollision(mnfs, path);
        if (existing !== undefined) {
            if (existing.type === MnfsEntryType.DIRECTORY) {
                item.problem = "Can't add \"" + source.label + "\" as \"" + path + "\": " +
                    existing.getFilename(".") + " is a directory on the disk";
                continue;
            }
            // The name as it is on the disk.
            item.existingName = existing.getFilename(".");
        }
    }

    return items;
}

/**
 * A file that addFiles() put on the disk.
 */
export interface AddedFile {
    /** The file's name as the disk shows it, such as "HELLO/BAS". */
    name: string;
    /** The file's size in bytes. */
    size: number;
    /** Whether the file replaced one that was already on the disk. */
    replaced: boolean;
    /** What the conversion did, such as "Tokenized hello.bas.". */
    conversionMessages: string[];
}

/**
 * What addFiles() did.
 */
export interface AddFilesResult {
    /** The files that were added or replaced, in order. */
    files: AddedFile[];
    /** The distinct warnings from converting the files and then from the writer, in order, without a trailing period. */
    warnings: string[];
}

/**
 * Add the planned files to the disk in one change, so that either every file is added or none is. A name
 * that's already on the disk is an error unless options.overwrite says to replace that file, in which case
 * the new copy keeps the old file's attributes (a system file included) except for the flags in the options.
 *
 * @param session the open disk.
 * @param plan the plan from planAdd(), in which no item may have a problem.
 * @param options the same options that the plan was made with.
 * @throws DiskError with the first item's problem if any item has one, if the disk can't be written, with
 * a message saying that a file is already on the disk if it is and options.overwrite is false, or if
 * the writer refuses.
 */
export function addFiles(session: DiskSession, plan: AddPlanItem[], options: AddOptions): AddFilesResult {
    for (const item of plan) {
        if (item.problem !== undefined) {
            throw new DiskError(item.problem);
        }
    }
    session.requireWritable(DiskWritePurpose.CHANGE);
    if (!options.overwrite) {
        for (const item of plan) {
            if (item.existingName !== undefined) {
                throw new DiskError(item.existingName + " is already on the disk (use --overwrite to replace it)");
            }
        }
    }

    const addToFileSystem = session.fileSystem instanceof Cpm ? addCpmFiles :
        session.fileSystem instanceof Mnfs ? addMnfsFiles :
        session.fileSystem instanceof MicroDos ? addMicroDosFiles : addTrsdosFiles;
    const {files, warnings} = addToFileSystem(session, plan, options);
    return {files, warnings: [...new Set([...plan.flatMap(item => item.conversionWarnings), ...warnings])]};
}

/**
 * The TRSDOS half of addFiles(): a new file gets the flags and date from the options or its source, and replacing
 * one keeps the old file's attributes except for the flags that were given.
 */
function addTrsdosFiles(session: DiskSession, plan: AddPlanItem[], options: AddOptions): AddFilesResult {
    const files: AddedFile[] = [];
    const warnings = new Set<string>();
    session.changeTrsdos(DiskWritePurpose.CHANGE, writer => {
        for (const item of plan) {
            // The plan has no problems, so these are set.
            const filename = item.filename!;
            const contents = item.contents!;

            const existing = writer.findFile(trsdosFilenameToString(filename));
            const system = options.system || item.source.system === true;
            const invisible = options.invisible || item.source.invisible === true;
            const date = options.date ?? storableSourceDate(session, item, existing !== undefined);
            let result: TrsdosAddResult;
            let replaced: boolean;
            if (existing === undefined) {
                result = writer.addFile(filename, contents, {system, invisible, date});
                replaced = false;
            } else {
                if (!options.overwrite) {
                    // The name as it is on the disk.
                    throw new DiskError(existing.getFilename("/") +
                        " is already on the disk (use --overwrite to replace it)");
                }
                // Only the flags that were given change; the new copy keeps the rest of the old file's.
                result = writer.replaceFile(existing, contents, {
                    system: system ? true : undefined,
                    invisible: invisible ? true : undefined,
                    date,
                });
                replaced = true;
            }
            files.push({
                name: result.name,
                size: result.size,
                replaced,
                conversionMessages: item.conversionMessages,
            });
            if (result.warning !== undefined) {
                warnings.add(result.warning);
            }
        }
    });

    return { files, warnings: [...warnings] };
}

/**
 * The date that a planned file brings with it (see AddFileSource.date), if the disk's DOS can store it.
 *
 * @param session the open disk, which is TRSDOS-family.
 * @param item the planned file.
 * @param replacing whether the file replaces one that's already on the disk.
 * @returns the date, or undefined if the file has none or the DOS can't record it.
 */
function storableSourceDate(session: DiskSession, item: AddPlanItem, replacing: boolean): Date | undefined {
    const date = item.source.date;
    const ruleSet = session.getWriteGate()?.ruleSet;
    const fileSystem = session.fileSystem;
    if (date === undefined || ruleSet === undefined || !(fileSystem instanceof Trsdos)) {
        return undefined;
    }
    return trsdosCanStoreDate(fileSystem, ruleSet, date, replacing) ? date : undefined;
}

/**
 * The CP/M half of addFiles(): files go to user 0, and replacing one keeps its R/O and SYS attributes unless
 * --system or --invisible (both mean SYS) say to set SYS.
 */
function addCpmFiles(session: DiskSession, plan: AddPlanItem[], options: AddOptions): AddFilesResult {
    const files: AddedFile[] = [];
    session.changeCpm(DiskWritePurpose.CHANGE, writer => {
        for (const item of plan) {
            // The plan has no problems, so these are set.
            const filename = item.filename!;
            const contents = item.contents!;

            const existing = writer.findFiles(filename).find(file => file.user === 0);
            const system = options.system || options.invisible || item.source.system === true ||
                item.source.invisible === true ? true : undefined;
            // A CP/M 3 disk that keeps stamps gets --date, or else the date the file brings (from another disk).
            const date = writer.cpm.recordsDates ? options.date ?? item.source.date : undefined;
            let result: CpmAddResult;
            let replaced: boolean;
            if (existing === undefined) {
                result = writer.addFile(filename, contents, {system, date});
                replaced = false;
            } else {
                if (!options.overwrite) {
                    // The name as it is on the disk.
                    throw new DiskError(existing.getFilename(".") +
                        " is already on the disk (use --overwrite to replace it)");
                }
                // Only the flags that were given change; the new copy keeps the rest of the old file's.
                result = writer.replaceFile(existing, contents, {system, date});
                replaced = true;
            }
            files.push({
                name: result.name,
                size: result.size,
                replaced,
                conversionMessages: item.conversionMessages,
            });
        }
    });

    return { files, warnings: [] };
}

/**
 * The time to record on an MNFS file: the calendar day of options.date (a date only), or else the source's own date at
 * its own precision, or else undefined (unknown).
 *
 * @throws DiskError if the date is outside what MNFS can store.
 */
function mnfsAddTime(options: AddOptions, source: AddFileSource): MnfsTime | undefined {
    try {
        if (options.date !== undefined) {
            return mnfsTimeFromDate(options.date, DatePrecision.DAY);
        }
        if (source.date !== undefined) {
            return mnfsTimeFromDate(source.date, source.datePrecision ?? DatePrecision.MOMENT);
        }
    } catch (e) {
        if (e instanceof RangeError) {
            throw new DiskError(e.message);
        }
        throw e;
    }
    return undefined;
}

/**
 * The MNFS half of addFiles(): each file goes where its name (a path) says, into a directory that exists, with the
 * archive attribute and, with --system or --invisible, the system or hidden attribute. Its time is the calendar day
 * of options.date (a date only), or else the source's own date at its own precision, or else unknown. Replacing a file keeps its attributes
 * except for the ones that --system and --invisible add, and a read-only or system file is replaced only if the
 * session has --force.
 */
function addMnfsFiles(session: DiskSession, plan: AddPlanItem[], options: AddOptions): AddFilesResult {
    const files: AddedFile[] = [];
    session.changeMnfs(DiskWritePurpose.CHANGE, writer => {
        // Reset in case the change runs again.
        files.length = 0;
        for (const item of plan) {
            // The plan has no problems, so these are set.
            const path = "/" + item.name;
            const contents = item.contents!;

            const system = options.system || item.source.system === true;
            const hidden = options.invisible || item.source.invisible === true;
            // --date is a calendar day, and a file's own date has the precision that its source recorded.
            const time = mnfsAddTime(options, item.source);
            const recordLength = item.source.recordLength;

            const existing = writer.find(path);
            const replaced = existing !== undefined;
            if (existing === undefined) {
                const attributes = MnfsAttribute.ARCHIVE | (system ? MnfsAttribute.SYSTEM : 0) |
                    (hidden ? MnfsAttribute.HIDDEN : 0);
                writer.writeFile(path, contents, {time, attributes, recordLength});
            } else {
                if (!options.overwrite) {
                    throw new DiskError(existing.path.substring(1) +
                        " is already on the disk (use --overwrite to replace it)");
                }
                writer.writeFile(path, contents, {replace: true, time, recordLength, force: session.forced});
                if (system || hidden) {
                    writer.setAttributes(path, {system: system ? true : undefined, hidden: hidden ? true : undefined});
                }
            }
            files.push({
                name: (writer.find(path)?.path ?? path).substring(1),
                size: contents.length,
                replaced,
                conversionMessages: item.conversionMessages,
            });
        }
    });

    return { files, warnings: [] };
}

/**
 * Make directories on an MNFS disk, in one change. A directory may be inside one made earlier in the list.
 *
 * @param session the open disk.
 * @param paths the directories' paths, such as "DOCS" and "DOCS/LETTERS". Each is made in the directory that
 * its path names, which must exist.
 * @return the names as the disk shows them, in order.
 * @throws DiskError if the disk has no directories, a name is taken or isn't allowed, there's no room, or the disk
 * can't be written.
 */
export function makeDirectories(session: DiskSession, paths: string[]): string[] {
    requireDirectories(session);
    const made: string[] = [];
    session.changeMnfs(DiskWritePurpose.CHANGE, writer => {
        // Reset in case the change runs again.
        made.length = 0;
        for (const text of paths) {
            const path = "/" + mnfsPathFromText(text);
            writer.makeDirectory(path);
            made.push((writer.find(path)?.path ?? path).substring(1));
        }
    });
    return made;
}

/**
 * Remove empty directories from an MNFS disk, in one change. A directory may be emptied by earlier removals in the
 * list, or by "kill" before.
 *
 * @param session the open disk.
 * @param paths the directories' paths.
 * @return the names as the disk shows them, in order.
 * @throws DiskError if the disk has no directories, a path names no directory or one that isn't empty, or the disk
 * can't be written. A read-only or system directory is removed only if the session has --force.
 */
export function removeDirectories(session: DiskSession, paths: string[]): string[] {
    requireDirectories(session);
    const removed: string[] = [];
    session.changeMnfs(DiskWritePurpose.CHANGE, writer => {
        // Reset in case the change runs again.
        removed.length = 0;
        for (const text of paths) {
            const path = "/" + mnfsPathFromText(text);
            const entry = writer.find(path);
            if (entry === undefined) {
                throw new DiskError("No directory on the disk is called " + path.substring(1), DiskErrorKind.NOT_FOUND);
            }
            writer.removeDirectory(path, {force: session.forced});
            removed.push(entry.path.substring(1));
        }
    });
    return removed;
}

/**
 * Throw unless the session's disk has directories, which only MNFS does among the file systems that we write.
 *
 * @param session the open disk.
 * @param need what needs directories, for the message, such as "Moving several files into a directory", or
 * undefined to say only that the disk has none.
 * @throws DiskError if the disk has no file system or no directories.
 */
function requireDirectories(session: DiskSession, need?: string): void {
    const fileSystem = session.fileSystem;
    if (fileSystem === undefined) {
        throw new DiskError(session.noFileSystemMessage());
    }
    if (!(fileSystem instanceof Mnfs)) {
        throw new DiskError(need === undefined ? fileSystem.nameAndVersion + " has no directories." :
            need + " needs a disk with directories (MNFS), and " + fileSystem.nameAndVersion + " has no directories.");
    }
}
