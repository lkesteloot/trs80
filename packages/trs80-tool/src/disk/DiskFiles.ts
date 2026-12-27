import fs from "fs";
import {BasicDialect} from "trs80-base";
import {DiskSession, type DiskSessionOptions} from "trs80-disk";
import {colors} from "../colors.js";
import {floppyInputFiles, type InputFile} from "../InputFile.js";
import {ToolError, writeFileAtomically} from "../utils.js";
import {NODE_TEMPLATES} from "./NodeTemplates.js";
import {type DiskOutput, type SaveOutcome, TEXT_OUTPUT} from "./DiskOutput.js";

/**
 * Open a disk image file as a session, the way the "disk" command does: read the file from the host, and
 * show the session's warnings in the warning color on the console. A file that doesn't exist gives a
 * session with no disk, for a command such as "create" to make one.
 *
 * @param pathname the host pathname of the image.
 * @param options where and whether to save changes. If it has no warn function then warnings are
 * printed to the console. If it has no templates then the ones embedded in the tool are used.
 * @throws ToolError if the file exists but can't be read, or for any reason that
 * {@link DiskSession.fromBinary} throws.
 */
export function openDiskSession(pathname: string, options: DiskSessionOptions = {}): DiskSession {
    let binary: Uint8Array | undefined;
    try {
        binary = fs.readFileSync(pathname);
    } catch (e: any) {
        if (e.code !== "ENOENT") {
            throw new ToolError("Can't open \"" + pathname + "\": " + e.message);
        }
        binary = undefined;
    }

    const warn = options.warn ?? ((message: string) => console.log(colors.warning(message)));
    return DiskSession.fromBinary(pathname, binary, {templates: NODE_TEMPLATES, ...options, warn});
}

/**
 * Save a session's changes to a host file, if there are any, replacing the whole file at once (see
 * {@link DiskSession.save}).
 *
 * @param session the session to save.
 * @returns the pathname written, or undefined if nothing was written because there were no changes
 * (or because of --dry-run).
 * @throws ToolError if the file can't be written.
 */
export function saveDiskSession(session: DiskSession): string | undefined {
    return session.save(writeFileAtomically);
}

/**
 * Save the changes and say so, or with --dry-run say what would have been saved (and forget the changes).
 * Does nothing after abort().
 *
 * @param session the session to save.
 * @param announceNoChanges whether to say so when there's nothing to save, as the "save" command does.
 * @param out where to say it, and to record what happened for --json (the console by default).
 * @returns what happened: the pathname written (null if nothing was written, because there were no
 * changes, or --dry-run, or abort), and whether --dry-run kept changes from being written.
 * @throws ToolError if the file can't be written.
 * @throws DiskError if the session can't be saved as it is (see {@link DiskSession.getSaveBlocker}), which
 * --dry-run reports too.
 */
export function saveAndReport(session: DiskSession, announceNoChanges: boolean,
                              out: DiskOutput = TEXT_OUTPUT): SaveOutcome {

    if (session.isAborted()) {
        return {saved: null, wouldHaveChanged: false};
    }

    if (!session.hasChanges()) {
        if (announceNoChanges) {
            out.line("No changes to save.");
        }
        return {saved: null, wouldHaveChanged: false};
    }

    // The check comes before the dry run's message, so that --dry-run says the save would fail.
    session.requireSaveable();
    const saveWarning = session.getSaveWarning();
    if (saveWarning !== undefined) {
        out.warning(saveWarning);
    }

    let outcome: SaveOutcome;
    if (session.dryRun) {
        out.line("Not saved (--dry-run): " + session.saveName + " would have changed.");
        session.markSaved();
        outcome = {saved: null, wouldHaveChanged: true};
    } else {
        const savedPathname = saveDiskSession(session);
        out.line("Saved " + savedPathname + ".");
        outcome = {saved: savedPathname ?? null, wouldHaveChanged: false};
    }
    out.saved(outcome);

    return outcome;
}

/**
 * The files on the disk, as input files so that commands can reuse the listing and extraction code.
 *
 * @param session the session whose disk to list.
 * @param includeSystemFiles whether to include system files.
 * @param basic the BASIC that the user chose to read tokenized programs as, or undefined to use the DOS's
 * (see {@link DiskSession.getBasicDialect}), unless a program's bytes clearly say it's for the other.
 * @param cpmWholeRecords whether CP/M files keep their whole 128-byte records instead of ending at a Ctrl-Z.
 * @throws ToolError if the session has no disk, or the disk has no file system we recognize.
 */
export function sessionInputFiles(session: DiskSession, includeSystemFiles: boolean,
                                  basic?: BasicDialect, cpmWholeRecords = false): InputFile[] {

    session.requireDisk();
    const fileSystem = session.fileSystem;
    if (fileSystem === undefined) {
        throw new ToolError(session.noFileSystemMessage());
    }

    const basicChoice = {dialect: basic ?? session.getBasicDialect(), forced: basic !== undefined};
    return floppyInputFiles(fileSystem, includeSystemFiles, basicChoice, false, cpmWholeRecords);
}
