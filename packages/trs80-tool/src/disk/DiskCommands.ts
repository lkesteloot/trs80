import fs from "fs";
import path from "path";
import {
    findImagingArtifacts, findProtectionSigns, FloppyDisk, Trsdos, trsdosAttributeAbilities, type TrsdosDiskInfo,
    type TrsdosDiskInfoChanges, type TrsdosFindingSeverity, Mnfs, mnfsVerdictToString, trsdosRuleSetCliName,
    trsdosRuleSetToString,
} from "trs80-base";
import {assertNever} from "z80-base";
import {dirListingLines} from "../dir.js";
import {type ExtractedFile, extractInputFiles, extractOneInputFile} from "../extract.js";
import {checkRawOption, parseTextOptions} from "../hostText.js";
import {floppyDetailLines, floppyGeometryToJson, osToJson} from "../info.js";
import {mnfsEmptyDirectories, selectInputFiles} from "../InputFile.js";
import {fileToJson} from "../json.js";
import {imagingArtifactsToLines, imagingArtifactToJson} from "../artifacts.js";
import {protectionSignsToLines, protectionSignToJson} from "../protection.js";
import {expandInputPatterns, isSameHostFile, pluralizeWithCount, systemWildcardHint, ToolError, ToolErrorKind} from "../utils.js";
import {DiskCommandSpec, DiskOptionSpec, DiskOptionValues, HostPathKind, parseAddDate, ParsedDiskCommand} from "./DiskCommandParser.js";
import {CREATE_COMMAND, FORMAT_COMMAND} from "./DiskCreate.js";
import {BOOT_COMMAND} from "./DiskBoot.js";
import {TRIM_COMMAND} from "./DiskTrim.js";
import {REPAIR_COMMAND} from "./DiskRepair.js";
import {REDO_COMMAND, REVERT_COMMAND, UNDO_COMMAND} from "./DiskUndo.js";
import {
    type AddFileSource, type AddOptions, type AttributeRequest, changeAttributes, changeDiskInfo,
    checkDisk, describeAttributes, describeMnfsVerdict, diskFindingSeverity, describeAutoCommand, describeChanges, describeMasterPassword, DiskSession,
    findingSeverityHeading, formatCommandLine, getWriteProtect, killFiles, listAttributes, makeDirectories, moveFiles, planAdd, readDiskInfo, readMnfsLabel, removeDirectories,
    renameFile, unkillFiles,
} from "trs80-disk";
import {addPlannedFiles, type PlannedEntry} from "./AddPlanned.js";
import {IMPORT_COMMAND} from "./DiskImportCommand.js";
import {LIST_COMMAND} from "./DiskList.js";
import {MAP_COMMAND} from "./DiskMap.js";
import {parseBasicName, printDiskHelp} from "./DiskHelp.js";
import {PARTITION_COMMAND} from "./DiskPartition.js";
import {PLACE_COMMAND} from "./DiskPlace.js";
import {PROTECT_COMMAND} from "./DiskProtect.js";
import {saveAndReport, sessionInputFiles} from "./DiskFiles.js";
import {
    type AttribChangesJson, attribFileToJson, type CheckResultJson, dateToJson, diskInfoToJson, findingToJson,
    attributeAbilitiesToJson, freeSpaceToJson, type InfoResultJson, type LabelResultJson, partitionsToJson, protectionToJson,
    shownNameToJson, trsdosNameToJson,
} from "./DiskJson.js";
import {type DiskOutput, type DiskRunOutput, TEXT_RUN_OUTPUT} from "./DiskOutput.js";
import {makeLineHelpOutput} from "./DiskCommander.js";

/**
 * One command of the "disk" command: its syntax (for the parser and for help) and what it does.
 */
export interface DiskCommand {
    /** The syntax of the command. */
    spec: DiskCommandSpec;

    /** Whether running this command ends the session, so that no later command in the chain or script runs. */
    endsSession: boolean;

    /**
     * Whether the command can run when the session has no disk, because the image doesn't exist yet.
     * Without this, running the command in that state fails, telling the user to make the disk. Leave
     * it out for the commands that work on a disk.
     */
    worksWithoutDisk?: boolean;

    /**
     * Whether the command works on the undo history itself (as "undo", "redo" and "revert" do), so that
     * it isn't itself something to undo. Leave it out for every other command: any change that they make
     * to the disk is recorded so that "undo" can take it back.
     */
    managesHistory?: boolean;

    /**
     * Whether the command only works on floppy images (because it makes or reshapes a floppy, or runs
     * its sectors), and so is refused on a hard disk. Leave it out for the commands that work on a file system.
     */
    floppyOnly?: boolean;

    /**
     * Whether the command writes host files other than the image (as "extract" does), so that a caller that
     * mustn't change anything, such as the MCP server's read-only "disk" tool, can refuse it. Leave it out
     * for the commands that only change the disk in memory.
     */
    writesHostFiles?: boolean;

    /**
     * Run the command.
     *
     * @param session the open disk.
     * @param command the parsed command, with its arguments and options.
     * @param globalOptions the options that apply to the whole run.
     * @param out where the command's output goes: every line it prints goes through this, not to the console
     * (so that it can go in JSON), and a command that has a result for --json gives it here.
     * @returns nothing, or a promise for a command that has to wait for something (such as the emulator
     * running until the user stops it), which the commands after it wait for too.
     * @throws ToolError if the command fails, which stops the chain of commands.
     */
    run(session: DiskSession, command: ParsedDiskCommand, globalOptions: DiskOptionValues,
        out: DiskOutput): void | Promise<void>;
}

/**
 * The options that apply to the whole run, given before the first command.
 */
export const DISK_GLOBAL_OPTIONS: DiskOptionSpec[] = [
    {
        name: "--output",
        shortName: "-o",
        valueName: "FILE",
        description: "save changes to FILE instead of replacing the image",
    },
    {
        name: "--dry-run",
        valueName: undefined,
        description: "write nothing, and say whether the disk would have changed (overrides --output)",
    },
    {
        name: "--partition",
        valueName: "N|NAME",
        description: "work on this partition of a hard disk, by number (from 1) or disk name (see \"partition\")",
    },
    {
        name: "--dos",
        valueName: "NAME",
        description: "write by the rules of this DOS, if the disk doesn't say or says otherwise (\"help dos\" lists them)",
    },
    {
        name: "--cpm-format",
        valueName: "NAME",
        description: "read a CP/M floppy with this layout, whatever it would be detected as (\"help cpm-format\" lists them)",
    },
    {
        name: "--force",
        valueName: undefined,
        description: "write even where the disk looks doubtful, if the doubt can be overridden, and change MNFS " +
            "read-only and system files",
    },
    {
        name: "--json",
        valueName: undefined,
        description: "print one JSON object describing the whole run, instead of text",
    },
];

/**
 * The "dir" command: list the files on the disk, optionally only those matching patterns.
 */
const DIR_COMMAND: DiskCommand = {
    spec: {
        name: "dir",
        aliases: ["ls"],
        args: "[PATTERN...]",
        summary: "list the files on the disk, optionally only those matching the TRS-80 name patterns",
        options: [
            {
                name: "--system",
                valueName: undefined,
                description: "let the listing and wildcards include system files (a system file's name always finds it)",
            },
            {
                name: "--raw",
                valueName: undefined,
                description: "show the sizes that \"extract --raw\" writes, which include all of a CP/M text file's " +
                    "last 128-byte record",
            },
        ],
    },

    endsSession: false,

    /**
     * Print the listing, which is the same as the top-level "dir" command's. System files are listed only
     * with --system, or when a pattern names one without wildcards.
     */
    run(session, command, globalOptions, out) {
        const allFiles = sessionInputFiles(session, true, undefined, command.options.has("--raw"));
        const { selected, unmatchedPattern, unmatchedOnlySystem } =
            selectInputFiles(allFiles, command.args, command.options.has("--system"));
        if (unmatchedPattern !== undefined) {
            throw new ToolError("No file on the disk matches \"" + unmatchedPattern + "\"" +
                systemWildcardHint(unmatchedOnlySystem), ToolErrorKind.NOT_FOUND);
        }
        for (const line of dirListingLines(selected)) {
            out.line(line);
        }
        const readOnlyReason = session.getReadOnlyReason();
        out.result({
            os: session.fileSystem?.nameAndVersion ?? "",
            files: selected.map(inFile => fileToJson(inFile, undefined)),
            writable: readOnlyReason === undefined,
            ...(readOnlyReason === undefined ? {} : {readOnlyReason}),
        });
    },
};

/**
 * The "extract" command: copy files from the disk to the host, like the top-level command of that name.
 */
const EXTRACT_COMMAND: DiskCommand = {
    spec: {
        name: "extract",
        aliases: ["get", "export"],
        args: "<NAME...>",
        summary: "copy files from the disk to the host (use \"*\" for all of them)",
        options: [
            {
                name: "--out-dir",
                valueName: "DIR",
                description: "directory to write the files to, created if needed (default: the current directory)",
                hostPath: HostPathKind.DIRECTORY,
            },
            {
                name: "--as",
                valueName: "HOSTPATH",
                description: "write the one selected file to exactly this host path",
            },
            {
                name: "--lowercase",
                valueName: undefined,
                description: "write the files with lowercase names",
            },
            {
                name: "--raw",
                valueName: undefined,
                description: "copy every file exactly as it is on the disk, with no conversion: CP/M files keep " +
                    "their whole 128-byte records, and UCSD Pascal text stays as it is",
            },
            {
                name: "--text",
                valueName: undefined,
                description: "write text files with this computer's line endings (CRLF on Windows, LF elsewhere), and " +
                    "drop their trailing Ctrl-Z and NUL padding; other files are written as they are",
            },
            {
                name: "--crlf",
                valueName: undefined,
                description: "with --text, end lines with CRLF",
            },
            {
                name: "--lf",
                valueName: undefined,
                description: "with --text, end lines with LF",
            },
            {
                name: "--mark-damaged",
                valueName: undefined,
                description: "add \"[DAMAGED]\" to the name of files with unreadable sectors or other damage",
            },
        ],
    },

    endsSession: false,

    writesHostFiles: true,

    /**
     * Write the selected files to the host, as the top-level "extract" command does, or with --as write the
     * one selected file to the given path. Nothing is written if a name matches no file. A system file is
     * extracted only by naming it, never by a wildcard.
     */
    run(session, command, globalOptions, out) {
        const outDir = command.options.getString("--out-dir");
        const asPathname = command.options.getString("--as");
        if (asPathname !== undefined && outDir !== undefined) {
            throw new ToolError("Use either --as or --out-dir, not both");
        }

        const raw = command.options.has("--raw");
        checkRawOption(raw, command.options.has("--text"));
        const textLineEnding = parseTextOptions(command.options.has("--text"), command.options.has("--crlf"),
            command.options.has("--lf"));

        const allFiles = sessionInputFiles(session, true, undefined, raw);
        let written: ExtractedFile[];
        if (asPathname !== undefined) {
            written = [extractOneInputFile(allFiles, session.name, asPathname, command.args, raw, textLineEnding,
                false, text => out.line(text))];
        } else {
            // A wildcard never matches a system directory, as it never matches a system file.
            const fileSystem = session.fileSystem;
            const emptyDirectories = fileSystem === undefined ? [] : mnfsEmptyDirectories(fileSystem, false);
            written = extractInputFiles(allFiles, session.name, outDir ?? ".", command.args, raw, textLineEnding,
                command.options.has("--mark-damaged"), command.options.has("--lowercase"), false,
                text => out.line(text), undefined, emptyDirectories);
        }
        out.result({
            files: written.map(file => ({name: file.name, path: file.pathname, textConverted: file.textConverted})),
        });
    },
};

/**
 * The "kill" command (as TRSDOS calls it): remove files from the disk.
 */
const KILL_COMMAND: DiskCommand = {
    spec: {
        name: "kill",
        aliases: ["rm", "del", "delete", "remove"],
        args: "<NAME...>",
        summary: "remove files from the disk (BOOT/SYS and DIR/SYS can't be removed)",
        options: [],
        extraHelp: [
            "A wildcard never matches a system file; to remove one, give its name.",
            "On an MNFS disk a name is a path, such as DOCS/Letter.txt. A name with no \"/\" in a wildcard matches in " +
            "every directory, and DOCS/* only in DOCS. Directories are removed with \"rmdir\", and a read-only or " +
            "system file only with --force.",
        ],
    },

    endsSession: false,

    /**
     * Remove the files that the names and patterns select, freeing their space. Every pattern must
     * match a file or nothing is removed, and a file that several patterns match is removed once.
     * Then say which files were removed.
     */
    run(session, command, globalOptions, out) {
        const removedNames = killFiles(session, command.args);

        for (const name of removedNames) {
            out.line("Removed " + name + ".");
        }
        out.result({removed: removedNames.map(name => shownNameToJson(session, name))});
    },
};

/**
 * The "unkill" command (as TRSDOS 2.7's UNKILL calls it): restore deleted files.
 */
const UNKILL_COMMAND: DiskCommand = {
    spec: {
        name: "unkill",
        aliases: ["undelete", "restore"],
        args: "<NAME...>",
        summary: "restore deleted files whose data is still there",
        options: [],
        extraHelp: [
            "The top-level command \"trs80-tool dir --deleted IMAGE\" lists the deleted files and shows which can be " +
            "restored. Where several deleted files have one name, add \"@\" and the directory slot that its --json " +
            "shows, as in HELLO/BAS@37.",
            "A name must be of a file that can be restored. A wildcard restores the files it matches that can be, " +
            "skips the others and says why, and never matches a system file.",
        ],
    },

    endsSession: false,

    /**
     * Restore the deleted files that the names and patterns select (see {@link unkillFiles}), then say which files
     * were restored and which a wildcard skipped.
     */
    run(session, command, globalOptions, out) {
        const {restored, skipped} = unkillFiles(session, command.args);

        for (const name of restored) {
            out.line("Restored " + name + ".");
        }
        for (const file of skipped) {
            out.line("Skipped " + file.name + ": " + file.reason);
        }
        out.result({
            restored: restored.map(trsdosNameToJson),
            skipped: skipped.map(file => ({name: trsdosNameToJson(file.name), reason: file.reason})),
        });
    },
};

/**
 * The "rename" command (as TRSDOS calls it): rename a file on the disk.
 */
const RENAME_COMMAND: DiskCommand = {
    spec: {
        name: "rename",
        aliases: ["mv", "ren", "move"],
        args: "<NAME...>",
        summary: "rename a file on the disk (BOOT/SYS and DIR/SYS can't be renamed)",
        options: [],
        extraHelp: [
            "Give the file's OLDNAME, then its NEWNAME.",
            "On an MNFS disk the names are paths, and a file or directory can move. If NEWNAME is a directory that " +
            "exists, the file goes into it under its own name; otherwise NEWNAME is the new path, and a name with " +
            "no \"/\" leaves the file where it is. \"/\" is the top level.",
            "With more than two names on an MNFS disk, the last must be a directory that exists (or \"/\"), and " +
            "every other name, a file or directory, moves into it under its own name, as with mv. If any can't " +
            "move, none do.",
        ],
    },

    endsSession: false,

    /**
     * Rename the one file called OLDNAME to NEWNAME, with no wildcards. It's an error if there's no such
     * file or if the new name belongs to another file. The file can be a system file, since it's named.
     * Then say what was renamed.
     */
    run(session, command, globalOptions, out) {
        const names = command.args;
        if (names.length < 2) {
            throw new ToolError("rename needs the old name and the new name");
        }
        if (names.length > 2) {
            // Several sources move into the last name, a directory.
            const moved = moveFiles(session, names.slice(0, -1), names[names.length - 1]);
            for (const {oldName, newName} of moved) {
                out.line("Moved " + oldName + " to " + newName + ".");
            }
            out.result({moved: moved.map(({oldName, newName}) =>
                ({from: shownNameToJson(session, oldName), to: shownNameToJson(session, newName)}))});
            return;
        }

        const { oldName, newName } = renameFile(session, names[0], names[1]);

        out.line("Renamed " + oldName + " to " + newName + ".");
        out.result({from: shownNameToJson(session, oldName), to: shownNameToJson(session, newName)});
    },
};

/**
 * The "mkdir" command: make directories on an MNFS disk.
 */
const MKDIR_COMMAND: DiskCommand = {
    spec: {
        name: "mkdir",
        aliases: ["md"],
        args: "<PATH...>",
        summary: "make directories on an MNFS disk",
        options: [],
        extraHelp: [
            "Each directory is made inside the directory that its path names, which must exist, so \"mkdir DOCS " +
            "DOCS/LETTERS\" makes both. Only MNFS disks (MyDOS/80's) have directories.",
        ],
    },

    endsSession: false,

    /**
     * Make the directories in one change, so that either all are made or none, and say which.
     */
    run(session, command, globalOptions, out) {
        const made = makeDirectories(session, command.args);

        for (const name of made) {
            out.line("Made directory " + name + ".");
        }
        out.result({made: made.map(name => shownNameToJson(session, name))});
    },
};

/**
 * The "rmdir" command: remove empty directories from an MNFS disk.
 */
const RMDIR_COMMAND: DiskCommand = {
    spec: {
        name: "rmdir",
        aliases: ["rd"],
        args: "<PATH...>",
        summary: "remove empty directories from an MNFS disk",
        options: [],
        extraHelp: [
            "A directory must be empty, and a read-only or system one is removed only with --force. Remove the files " +
            "in it with \"kill\" first.",
        ],
    },

    endsSession: false,

    /**
     * Remove the directories in one change, so that either all are removed or none, and say which.
     */
    run(session, command, globalOptions, out) {
        const removed = removeDirectories(session, command.args);

        for (const name of removed) {
            out.line("Removed directory " + name + ".");
        }
        out.result({removed: removed.map(name => shownNameToJson(session, name))});
    },
};

/**
 * Check that at most one of two mutually exclusive options was given.
 *
 * @param options the command's options.
 * @param first the long name of one option, such as "--invisible".
 * @param second the long name of the other.
 * @throws ToolError if both were given.
 */
function requireNotBoth(options: DiskOptionValues, first: string, second: string): void {
    if (options.has(first) && options.has(second)) {
        throw new ToolError("Use either " + first + " or " + second + ", not both");
    }
}

/**
 * The "attrib" command (as LDOS and TRSDOS 6 call it): change or show the attributes of files on the disk.
 */
const ATTRIB_COMMAND: DiskCommand = {
    spec: {
        name: "attrib",
        aliases: ["attr"],
        args: "<PATTERN...>",
        summary: "change the attributes of files on the disk",
        options: [
            {
                name: "--invisible",
                valueName: undefined,
                description: "hide the files from directory listings (the hidden attribute on MNFS disks)",
            },
            {
                name: "--visible",
                valueName: undefined,
                description: "show the files in directory listings",
            },
            {
                name: "--system",
                valueName: undefined,
                description: "make the files system files (BOOT/SYS and DIR/SYS can't change)",
            },
            {
                name: "--no-system",
                valueName: undefined,
                description: "make the files user files",
            },
            {
                name: "--read-only",
                valueName: undefined,
                description: "make the files read-only (CP/M and MNFS disks only)",
            },
            {
                name: "--no-read-only",
                valueName: undefined,
                description: "make the files read-write (CP/M and MNFS disks only)",
            },
            {
                name: "--protect",
                valueName: "LEVEL",
                description: "set the protection level, by the names the disk's DOS uses (such as READ or EXEC) or 0-7",
            },
            {
                name: "--password",
                valueName: "PW",
                description: "set the update (owner) password, up to 8 letters and digits; \"\" for none",
            },
            {
                name: "--access-password",
                valueName: "PW",
                description: "set the access (user) password; \"\" for none (not on LDOS 5.3 and LS-DOS 6.3 disks)",
            },
            {
                name: "--date",
                valueName: "YYYY-MM-DD",
                description: "set the date, on DOSes that store dates",
            },
            {
                name: "--no-date",
                valueName: undefined,
                description: "remove the date",
            },
        ],
        extraHelp: [
            "A wildcard never matches a system file; to change one, give its name.",
            "An MNFS disk has the read-only, system, and hidden attributes, and no protection levels, passwords, or " +
            "dates. Its names are paths, as for \"kill\".",
        ],
    },

    endsSession: false,

    /**
     * Change the attributes that the options name on the files that the patterns select, in one change, so
     * that either every file changes or none does, and say what changed. Every pattern must match a file.
     * With no attribute options, show the selected files' attributes and change nothing.
     */
    run(session, command, globalOptions, out) {
        const options = command.options;
        requireNotBoth(options, "--invisible", "--visible");
        requireNotBoth(options, "--system", "--no-system");
        requireNotBoth(options, "--read-only", "--no-read-only");
        requireNotBoth(options, "--date", "--no-date");

        const request: AttributeRequest = {};
        if (options.has("--invisible") || options.has("--visible")) {
            request.invisible = options.has("--invisible");
        }
        if (options.has("--system") || options.has("--no-system")) {
            request.system = options.has("--system");
        }
        if (options.has("--read-only") || options.has("--no-read-only")) {
            request.readOnly = options.has("--read-only");
        }
        request.protect = options.getString("--protect");
        request.updatePassword = options.getString("--password");
        request.accessPassword = options.getString("--access-password");
        const dateText = options.getString("--date");
        if (dateText !== undefined) {
            request.date = parseAddDate(dateText);
        } else if (options.has("--no-date")) {
            request.date = null;
        }

        const changing = Object.values(request).some(value => value !== undefined);
        if (!changing) {
            // Just show the attributes.
            const { dirEntries, protectionNames } = listAttributes(session, command.args);
            for (const dirEntry of dirEntries) {
                out.line(describeAttributes(dirEntry, protectionNames));
            }
            out.result({files: dirEntries.map(dirEntry => attribFileToJson(dirEntry, protectionNames))});
            return;
        }

        const { files, changes, protectionNames } = changeAttributes(session, command.args, request);
        const changeText = describeChanges(changes, protectionNames);
        for (const file of files) {
            out.line("Changed " + file + ": " + changeText + ".");
        }

        const changesJson: AttribChangesJson = {};
        if (changes.invisible !== undefined) {
            changesJson.invisible = changes.invisible;
        }
        if (changes.system !== undefined) {
            changesJson.system = changes.system;
        }
        if (changes.readOnly !== undefined) {
            changesJson.readOnly = changes.readOnly;
        }
        if (changes.protectionLevel !== undefined) {
            changesJson.protection = protectionToJson(changes.protectionLevel, protectionNames);
        }
        if (changes.updatePassword !== undefined) {
            changesJson.updatePassword = changes.updatePassword === "" ? "removed" : "set";
        }
        if (changes.accessPassword !== undefined) {
            changesJson.accessPassword = changes.accessPassword === "" ? "removed" : "set";
        }
        if (changes.date !== undefined) {
            changesJson.date = dateToJson(changes.date);
        }
        out.result({files: files.map(name => shownNameToJson(session, name)), changes: changesJson});
    },
};

/**
 * A host file selected for "add", and what became of it while reading and planning.
 */
interface AddEntry extends PlannedEntry {
    /** What to plan for the file, or undefined if it couldn't be read. */
    source: AddFileSource | undefined;
}

/**
 * The "add" command: copy files from the host onto the disk.
 */
const ADD_COMMAND: DiskCommand = {
    spec: {
        name: "add",
        aliases: ["put"],
        args: "<HOSTFILE...>",
        hostPathArgs: HostPathKind.FILE,
        summary: "copy files from the host onto the disk, converting BASIC, system programs, and text (no conversion on MNFS disks)",
        options: [
            {
                name: "--as",
                valueName: "NAME",
                description: "the TRSDOS (or CP/M) name for the one host file, or on an MNFS disk its path, such as " +
                    "DOCS/Letter.txt (default: made from the host name, which MNFS keeps as it is)",
            },
            {
                name: "--into",
                valueName: "DIR",
                description: "on an MNFS disk, the existing directory to put the files in, such as DOCS/LETTERS, " +
                    "each named from its host name (default: the top level; not with --as)",
            },
            {
                name: "--ascii",
                valueName: undefined,
                description: "keep BASIC programs as text with CR line endings, instead of tokenizing them",
            },
            {
                name: "--raw",
                oldName: "--binary",
                valueName: undefined,
                description: "copy every file exactly as it is, with no conversion (what an MNFS disk does anyway)",
            },
            {
                name: "--text",
                valueName: undefined,
                description: "treat every file as text, whatever its extension: convert its line endings " +
                    "to CR, and nothing else",
            },
            {
                name: "--basic",
                valueName: "3|4",
                description: "tokenize BASIC for Model III or Model 4 BASIC (default: the disk's DOS's; not on MNFS disks)",
            },
            {
                name: "--system",
                valueName: undefined,
                description: "make the files system files",
            },
            {
                name: "--invisible",
                valueName: undefined,
                description: "hide the files from directory listings",
            },
            {
                name: "--date",
                valueName: "YYYY-MM-DD",
                description: "record this date on the files, on DOSes that store dates (default: none; on MNFS disks, " +
                    "each file's own modified time)",
            },
            {
                name: "--overwrite",
                valueName: undefined,
                description: "replace files that are already on the disk, keeping their attributes, passwords, " +
                    "and date unless --system, --invisible, or --date say otherwise (on an MNFS disk the " +
                    "replacement keeps the attributes and gets the host file's time, or the --date)",
            },
            {
                name: "--keep-going",
                valueName: undefined,
                description: "skip a file that can't be added, with a warning, and add the rest, instead " +
                    "of adding nothing",
            },
        ],
    },

    endsSession: false,

    /**
     * Read the host files, convert them for the disk (see importHostFile()), and choose their TRSDOS
     * names, then add them all in one change, so that either every file is added or none is (unless --keep-going
     * says to skip each file that can't be added, with a warning, and add the rest one at a time). The disk
     * image itself (and the --output file) is never added, even when a wildcard matches it.
     * A name that's already on the disk is an error, unless --overwrite says to replace that file
     * in which case the new copy keeps the old file's attributes (a system file included).
     * Then say what was converted and which files were added or replaced, and warn once if the DOS couldn't
     * store the date or a new copy had to be written over its old copy's space.
     */
    run(session, command, globalOptions, out) {
        const asText = command.options.getString("--as");
        const dateText = command.options.getString("--date");
        const date = dateText === undefined ? undefined : parseAddDate(dateText);

        const basicText = command.options.getString("--basic");
        if (basicText !== undefined && session.fileSystem instanceof Mnfs) {
            throw new ToolError("--basic doesn't apply to MNFS disks, which keep BASIC programs as they are; use " +
                "--text to convert a text file's line endings");
        }
        const addOptions: AddOptions = {
            as: asText,
            into: command.options.getString("--into"),
            ascii: command.options.has("--ascii"),
            raw: command.options.has("--raw"),
            text: command.options.has("--text"),
            basic: basicText === undefined ? session.getBasicDialect() : parseBasicName(basicText),
            system: command.options.has("--system"),
            invisible: command.options.has("--invisible"),
            overwrite: command.options.has("--overwrite"),
            date,
        };

        // The disk image, and the --output file if there is one, are never added to the disk: a wildcard
        // such as "*.*" matches them (whether the shell expanded it or expandInputPatterns() did), and no
        // image fits on itself. They're skipped without a word, wherever they come in the list.
        const sessionFiles = [session.name, session.saveName];
        const pathnames = expandInputPatterns(command.args)
            .filter(pathname => !sessionFiles.some(sessionFile => isSameHostFile(pathname, sessionFile)));
        if (pathnames.length === 0) {
            throw new ToolError("Nothing to add: the only file given is the disk image itself");
        }

        // Read every file before changing anything. A file that can't be read is a problem with that file.
        const entries: AddEntry[] = pathnames.map(pathname => {
            const entry: AddEntry = {label: pathname, item: undefined, problem: undefined, source: undefined};
            const stat = fs.statSync(pathname, {throwIfNoEntry: false});
            if (stat === undefined) {
                entry.problem = "Can't read \"" + pathname + "\": no such file";
                entry.problemKind = ToolErrorKind.NOT_FOUND;
            } else if (!stat.isFile()) {
                entry.problem = "Can't add \"" + pathname + "\": it isn't a regular file";
            } else {
                try {
                    const bytes = fs.readFileSync(pathname);
                    entry.source = {label: pathname, name: path.basename(pathname), bytes};
                    if (session.fileSystem instanceof Mnfs) {
                        // MNFS records a modified time on every file, in UTC; the others record a date only on request.
                        entry.source.date = stat.mtime;
                    }
                } catch (e: any) {
                    entry.problem = "Can't read \"" + pathname + "\": " + e.message;
                }
            }
            return entry;
        });

        // Convert and choose the names of the files that could be read.
        const readable = entries.filter(entry => entry.source !== undefined);
        const plan = readable.length === 0 ? [] : planAdd(session, readable.map(entry => entry.source!), addOptions);
        readable.forEach((entry, index) => {
            entry.item = plan[index];
            entry.problem = plan[index].problem;
        });

        const keepGoing = command.options.has("--keep-going");
        const {added, skipped} = addPlannedFiles(session, entries, addOptions, keepGoing, "add", out);
        out.result({
            files: added.map(file => ({
                host: file.label,
                name: shownNameToJson(session, file.name),
                size: file.size,
                replaced: file.replaced,
                conversions: file.item.conversionMessages,
            })),
            skipped: skipped.map(skip => ({host: skip.label, problem: skip.problem})),
        });
    },
};

/**
 * The disk's name, date, master password and AUTO command as the "label" command's JSON result, with the
 * date's century taken from the disk's DOS.
 *
 * @param session the open disk.
 * @param info the disk's information.
 */
function labelResultToJson(session: DiskSession, info: TrsdosDiskInfo): LabelResultJson {
    return diskInfoToJson(info, session.getWriteGate()?.ruleSet);
}

/**
 * The "label" command: show or change the disk's name, date, master password and AUTO command.
 */
const LABEL_COMMAND: DiskCommand = {
    spec: {
        name: "label",
        aliases: [],
        args: "",
        summary: "show or change the disk's name, date, master password, and AUTO command (an MNFS disk's label can only be shown)",
        options: [
            {
                name: "--name",
                valueName: "NAME",
                description: "set the disk's name, up to 8 characters",
            },
            {
                name: "--date",
                valueName: "YYYY-MM-DD",
                description: "set the disk's date, as the years of the disk's DOS allow",
            },
            {
                name: "--password",
                valueName: "PW",
                description: "set the master password, up to 8 letters and digits; \"\" for none",
            },
            {
                name: "--auto",
                valueName: "COMMAND",
                description: "set the command that the DOS runs at boot, such as 'BASIC RUN\"MENU\"'",
            },
            {
                name: "--no-auto",
                valueName: undefined,
                description: "remove the AUTO command",
            },
        ],
    },

    endsSession: false,

    /**
     * With no options, show the disk's name, date, master password (as "PASSWORD", "blank", or its hash) and
     * AUTO command, and change nothing. Otherwise make the changes in one write and say what the disk now
     * has in the fields that changed.
     */
    run(session, command, globalOptions, out) {
        const options = command.options;
        requireNotBoth(options, "--auto", "--no-auto");

        const changes: TrsdosDiskInfoChanges = {};
        changes.name = options.getString("--name");
        const dateText = options.getString("--date");
        if (dateText !== undefined) {
            changes.date = parseAddDate(dateText);
        }
        changes.masterPassword = options.getString("--password");
        if (options.has("--no-auto")) {
            changes.autoCommand = "";
        } else {
            changes.autoCommand = options.getString("--auto");
        }

        const changing = Object.values(changes).some(value => value !== undefined);
        if (!changing && session.fileSystem instanceof Mnfs) {
            // An MNFS disk has only a label.
            const label = readMnfsLabel(session);
            out.line("Label: " + label);
            out.result({label});
            return;
        }
        if (!changing) {
            // Just show the information.
            const info = readDiskInfo(session);
            out.line("Name: " + info.name);
            out.line("Date: " + (info.date === "" ? "none" : info.date));
            out.line("Master password: " + describeMasterPassword(info.passwordHash, info.version));
            out.line("AUTO command: " + describeAutoCommand(info.autoCommand));
            out.result(labelResultToJson(session, info));
            return;
        }

        // Say what the disk holds now, in the fields that changed, which may differ from what the user
        // typed (an uppercased name, for instance).
        const info = changeDiskInfo(session, changes);
        const sentences: string[] = [];
        if (changes.name !== undefined) {
            sentences.push("Name is now " + info.name + ".");
        }
        if (changes.date !== undefined) {
            sentences.push("Date is now " + info.date + ".");
        }
        if (changes.masterPassword !== undefined) {
            sentences.push(changes.masterPassword.trim() === "" ? "Master password is now blank." :
                "Master password is changed.");
        }
        if (changes.autoCommand !== undefined) {
            sentences.push(changes.autoCommand === "" ? "AUTO command is removed." :
                "AUTO command is now " + describeAutoCommand(info.autoCommand) + ".");
        }
        out.line(sentences.join(" "));
        out.result(labelResultToJson(session, info));
    },
};

/**
 * The detail lines of "info" for a hard disk, after its one-line description: the geometry, the partitions,
 * and, if one is selected, its layout and file system.
 *
 * @param session the open hard disk.
 * @returns the lines, without indentation.
 */
function hardDiskInfoLines(session: DiskSession): string[] {
    const lines: string[] = [];
    const geometry = session.hardDisk.getGeometry();
    lines.push("Geometry: " + pluralizeWithCount(geometry.cylinderCount, "cylinder") + ", " +
        pluralizeWithCount(geometry.headCount, "head") + ", " + geometry.sectorsPerTrack + " sectors per track, " +
        geometry.sectorSize + " bytes per sector");
    for (const line of session.describePartitionLines()) {
        lines.push("Partition " + line.trimStart());
    }

    const partitionNumber = session.selectedPartitionNumber;
    const partition = partitionNumber === undefined ? undefined : session.getPartitions()[partitionNumber - 1];
    if (partition === undefined) {
        if (session.getPartitions().length > 1) {
            lines.push("No partition is selected; use \"partition N|NAME\" to choose one.");
        }
        return lines;
    }

    const trsdos = partition.trsdos;
    lines.push("Selected partition: " + partitionNumber + " (" + session.selectedPartitionName + "), " +
        partition.partition.describeLocation());
    const gatInfo = trsdos.getGatInfo();
    if (typeof gatInfo === "string") {
        lines.push("Error: " + gatInfo);
    } else {
        lines.push("Disk name: " + gatInfo.name);
        if (gatInfo.date !== "") {
            lines.push("Disk date: " + gatInfo.date);
        }
        if (gatInfo.autoCommand !== "") {
            lines.push("Auto command: " + gatInfo.autoCommand);
        }
    }
    // A NEWDOS/80 partition's lumps aren't cylinders.
    lines.push("Directory " + trsdos.lumpTerm + ": " + trsdos.dirLumpNumber);
    lines.push("Granules per " + trsdos.lumpTerm + ": " + trsdos.granulesPerLump);
    lines.push("Sectors per granule: " + trsdos.sectorsPerGranule);
    lines.push(...freeSpaceLines(session));
    lines.push(...rulesAndWritableLines(session));
    return lines;
}

/**
 * The line of "info" about the free space, if it's known (or why it isn't).
 *
 * @param session the open disk.
 * @returns no lines, or one.
 */
function freeSpaceLines(session: DiskSession): string[] {
    const granuleMap = session.getGranuleMap();
    if (typeof granuleMap === "string") {
        return ["Free space: unknown (" + granuleMap + ")"];
    } else if (granuleMap !== undefined) {
        return ["Free space: " + session.getFreeSpaceText()];
    }
    return [];
}

/**
 * The lines of "info" about which DOS's rules apply and whether the disk can be written.
 *
 * @param session the open disk.
 */
function rulesAndWritableLines(session: DiskSession): string[] {
    const lines: string[] = [];
    const gate = session.getWriteGate();
    if (gate !== undefined) {
        lines.push("Rules: " + (gate.ruleSet === undefined ? "unknown" : trsdosRuleSetToString(gate.ruleSet)));
    }
    const readOnlyReason = session.getReadOnlyReason();
    lines.push("Writable: " + (readOnlyReason === undefined ? "yes" : "no. " + readOnlyReason));
    return lines;
}

/**
 * The "info" command: describe the disk and its layout.
 */
const INFO_COMMAND: DiskCommand = {
    spec: {
        name: "info",
        aliases: [],
        args: "",
        summary: "describe the disk image, its layout, and its file system",
        options: [],
    },

    endsSession: false,

    /**
     * Print the one-line description, then the same details as the top-level "info --verbose", then the
     * free space if it's known.
     */
    run(session, command, globalOptions, out) {
        const description = session.describe();
        let details: string[];
        if (session.isHardDisk()) {
            details = hardDiskInfoLines(session);
        } else {
            details = [
                ...floppyDetailLines(session.floppy, session.fileSystem),
                ...freeSpaceLines(session),
                ...rulesAndWritableLines(session),
            ];
        }
        out.line(description);
        for (const line of details) {
            out.line("    " + line);
        }

        const readOnlyReason = session.getReadOnlyReason();
        const writeProtected = getWriteProtect(session);
        // A hard disk has no file system until a partition is chosen (and asking for it is an error).
        const hasFileSystemChoice = !session.isHardDisk() || session.selectedPartitionNumber !== undefined;
        const fileSystem = hasFileSystemChoice ? session.fileSystem : undefined;
        let layout: Pick<InfoResultJson, "geometry" | "hardDiskGeometry">;
        if (session.isHardDisk()) {
            const geometry = session.hardDisk.getGeometry();
            layout = {
                hardDiskGeometry: {
                    cylinderCount: geometry.cylinderCount,
                    headCount: geometry.headCount,
                    sectorsPerTrack: geometry.sectorsPerTrack,
                    sectorSize: geometry.sectorSize,
                },
            };
        } else {
            layout = {geometry: floppyGeometryToJson(session.floppy)};
        }
        const result: InfoResultJson = {
            description,
            os: fileSystem === undefined ? null : osToJson(fileSystem, true),
            ...layout,
            writable: readOnlyReason === undefined,
            writeProtected: typeof writeProtected === "string" ? null : writeProtected,
        };
        const gate = fileSystem === undefined ? undefined : session.getWriteGate();
        if (gate !== undefined) {
            result.rules = gate.ruleSet === undefined ? null : trsdosRuleSetCliName(gate.ruleSet);
            if (gate.ruleSet !== undefined && fileSystem instanceof Trsdos) {
                result.attributes = attributeAbilitiesToJson(trsdosAttributeAbilities(fileSystem, gate.ruleSet));
            }
        }
        if (readOnlyReason !== undefined) {
            result.readOnlyReason = readOnlyReason;
        }
        const granuleMap = hasFileSystemChoice ? session.getGranuleMap() : undefined;
        if (granuleMap !== undefined && typeof granuleMap !== "string") {
            result.free = freeSpaceToJson(session.getFreeSpace());
        }
        if (session.isHardDisk()) {
            result.partitions = partitionsToJson(session);
        }
        out.result(result);
    },
};

/**
 * The "free" command: show how much room is left for new files.
 */
const FREE_COMMAND: DiskCommand = {
    spec: {
        name: "free",
        aliases: [],
        args: "",
        summary: "show the space available for new files",
        options: [],
    },

    endsSession: false,

    /**
     * Print the free space, from the granule map.
     */
    run(session, command, globalOptions, out) {
        out.line(session.getFreeSpaceText());
        out.result(freeSpaceToJson(session.getFreeSpace()));
    },
};

/**
 * The "check" command: report what's inconsistent in the file system, changing nothing.
 */
const CHECK_COMMAND: DiskCommand = {
    spec: {
        name: "check",
        aliases: [],
        args: "",
        summary: "check the file system for problems and say whether it's safe to write, changing nothing",
        options: [],
    },

    endsSession: false,

    /**
     * Print the findings, grouped by severity, then a floppy's signs of copy protection and its imaging
     * artifacts (if it has any), then whether the disk can be written and why not.
     */
    run(session, command, globalOptions, out) {
        const {findings, mnfsVerdict, readOnlyReason} = checkDisk(session);
        if (mnfsVerdict !== undefined) {
            // An MNFS check has a verdict, which says what the findings add up to.
            out.line(describeMnfsVerdict(mnfsVerdict));
        } else if (findings.length === 0) {
            out.line("No problems found.");
        }
        let previousSeverity: TrsdosFindingSeverity | undefined = undefined;
        for (const finding of findings) {
            // The findings are in order of severity.
            const severity = diskFindingSeverity(finding);
            if (severity !== previousSeverity) {
                out.line(findingSeverityHeading(severity));
                previousSeverity = severity;
            }
            out.line("  " + finding.message);
        }

        // Protection is about the floppy's tracks, which a hard disk partition doesn't have.
        const image = session.image;
        const protectionSigns = image instanceof FloppyDisk ? findProtectionSigns(image, session.fileSystem) : undefined;
        // Most disks have none, so say nothing then rather than add a line to every check.
        if (protectionSigns !== undefined && protectionSigns.length > 0) {
            out.line("Signs of copy protection:");
            for (const line of protectionSignsToLines(protectionSigns)) {
                out.line("  " + line);
            }
        }

        // Sectors that the imager lost or cut short, and CRCs that a converter made up. They're still damage
        // to the image, so they don't change whether it's writable.
        const artifacts = image instanceof FloppyDisk ? findImagingArtifacts(image) : undefined;
        if (artifacts !== undefined && artifacts.length > 0) {
            out.line("Imaging artifacts, which the imager or a converter left in the image:");
            for (const line of imagingArtifactsToLines(artifacts)) {
                out.line("  " + line);
            }
        }

        out.line(readOnlyReason === undefined ? "Safe to write." : "Read-only: " + readOnlyReason);

        const result: CheckResultJson = {
            findings: findings.map(findingToJson),
            writable: readOnlyReason === undefined,
        };
        if (mnfsVerdict !== undefined) {
            result.verdict = mnfsVerdictToString(mnfsVerdict);
        }
        if (readOnlyReason !== undefined) {
            result.readOnlyReason = readOnlyReason;
        }
        if (protectionSigns !== undefined) {
            result.protection = protectionSigns.map(protectionSignToJson);
        }
        if (artifacts !== undefined) {
            result.imagingArtifacts = artifacts.map(imagingArtifactToJson);
        }
        out.result(result);
    },
};

/**
 * The "quit" command: save the disk if it changed, and leave the shell.
 */
const QUIT_COMMAND: DiskCommand = {
    spec: {
        name: "quit",
        aliases: ["exit"],
        args: "",
        summary: "save the disk if it changed, and leave the shell",
        options: [],
    },

    endsSession: true,
    worksWithoutDisk: true,

    /**
     * Save the changes, if any (there are none if no disk was made). If that fails then the error is
     * reported as usual and the session doesn't end, so the shell is still there to try again or to abort.
     */
    run(session, command, globalOptions, out) {
        saveAndReport(session, false, out);
    },
};

/**
 * The "abort" command: leave the shell, throwing away any changes.
 */
const ABORT_COMMAND: DiskCommand = {
    spec: {
        name: "abort",
        aliases: [],
        args: "",
        summary: "leave the shell, discarding any changes",
        options: [],
    },

    endsSession: true,
    worksWithoutDisk: true,

    /**
     * Discard the changes, if any, so that nothing is saved at the end.
     */
    run(session, command, globalOptions, out) {
        const discardedPathname = session.abort();
        if (discardedPathname !== undefined) {
            out.line("Discarded the changes to " + discardedPathname + ".");
        }
    },
};

/**
 * The "save" command: write the changes to the disk image now, and carry on.
 */
const SAVE_COMMAND: DiskCommand = {
    spec: {
        name: "save",
        aliases: [],
        args: "",
        summary: "save the changes and carry on",
        options: [],
    },

    endsSession: false,

    /**
     * Save the changes, saying so if there weren't any.
     */
    run(session, command, globalOptions, out) {
        const outcome = saveAndReport(session, true, out);
        out.result({saved: outcome.saved});
    },
};

/**
 * The "help" command: list the commands, or describe one.
 */
const HELP_COMMAND: DiskCommand = {
    spec: {
        name: "help",
        aliases: [],
        args: "[COMMAND]",
        summary: "list the commands, or describe one and name its aliases",
        options: [],
    },

    endsSession: false,
    worksWithoutDisk: true,

    /**
     * Print the list of commands, or the help for the named one, wrapped to the terminal's width.
     */
    run(session, command, globalOptions, out) {
        printDiskHelp(command.args[0], DISK_COMMANDS.map(c => c.spec), DISK_GLOBAL_OPTIONS,
            makeLineHelpOutput(line => out.line(line)));
    },
};

/**
 * All the commands of the "disk" command, in the order that help lists them.
 */
export const DISK_COMMANDS: DiskCommand[] = [
    DIR_COMMAND,
    EXTRACT_COMMAND,
    LIST_COMMAND,
    ADD_COMMAND,
    IMPORT_COMMAND,
    PLACE_COMMAND,
    KILL_COMMAND,
    UNKILL_COMMAND,
    RENAME_COMMAND,
    MKDIR_COMMAND,
    RMDIR_COMMAND,
    ATTRIB_COMMAND,
    LABEL_COMMAND,
    PROTECT_COMMAND,
    INFO_COMMAND,
    PARTITION_COMMAND,
    FREE_COMMAND,
    MAP_COMMAND,
    CHECK_COMMAND,
    REPAIR_COMMAND,
    CREATE_COMMAND,
    FORMAT_COMMAND,
    TRIM_COMMAND,
    BOOT_COMMAND,
    UNDO_COMMAND,
    REDO_COMMAND,
    REVERT_COMMAND,
    SAVE_COMMAND,
    QUIT_COMMAND,
    ABORT_COMMAND,
    HELP_COMMAND,
];

/**
 * The text of a command as the user typed it, such as "add hello.bas --raw", for saying which
 * command "undo" undid, and for --json. Words that need it are put in double quotes (see
 * {@link quoteCommandWord}), so that the text splits back into the same words.
 */
export function commandLineText(command: ParsedDiskCommand): string {
    return formatCommandLine([command.name, ...command.args, ...command.options.toWords()]);
}

/**
 * Run parsed commands on the session, in order. The first command to fail stops the rest.
 * The chain on the command line, each line of the shell, and each line of a script all run this way.
 *
 * @param session the open disk.
 * @param commands the commands to run.
 * @param globalOptions the options that apply to the whole run.
 * Each command that changes the disk can be taken back with the "undo" command.
 * @param runOutput where the commands' output goes, which is the console unless the run is described as JSON.
 * If the run is JSON then a command that fails is recorded (see {@link DiskRunOutput.failCommand}) before its
 * error is thrown.
 *
 * @returns a promise for whether a command ended the session (such as "quit"), in which case the commands
 * after it did not run and the caller should stop reading more.
 * @throws ToolError (as a rejection) if a command fails.
 */
export async function runDiskCommands(session: DiskSession, commands: ParsedDiskCommand[],
                                      globalOptions: DiskOptionValues,
                                      runOutput: DiskRunOutput = TEXT_RUN_OUTPUT): Promise<boolean> {

    for (const command of commands) {
        const diskCommand = DISK_COMMANDS.find(c => c.spec === command.spec);
        if (diskCommand === undefined) {
            throw new Error("Parsed command has no implementation: " + command.spec.name);
        }
        const commandText = commandLineText(command);
        const out = runOutput.beginCommand(commandText, diskCommand.spec.name);
        try {
            if (diskCommand.worksWithoutDisk !== true) {
                session.requireDisk();
            }
            if (diskCommand.floppyOnly === true && session.isHardDisk()) {
                throw new ToolError(diskCommand.spec.name + " works on floppy images, not hard disks");
            }
            if (diskCommand.managesHistory === true) {
                await diskCommand.run(session, command, globalOptions, out);
            } else {
                // Any change the command makes to the disk can be undone. This is done here, around every command,
                // so that a new command can't forget to make its change undoable.
                await session.runUndoable(commandText, () => diskCommand.run(session, command, globalOptions, out));
            }
        } catch (e) {
            if (runOutput.json && e instanceof ToolError) {
                runOutput.failCommand(e);
            }
            throw e;
        }
        if (diskCommand.endsSession) {
            return true;
        }
    }

    return false;
}
