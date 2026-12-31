import type {CpmVerifiedLayout} from "trs80-base";
import {deletedFileIsOverwritten, deletedFileNote, InputFile, loadInputFile} from "./InputFile.js";
import {pagerYield} from "./pager.js";
import {colorError, colorFilename, colorSize} from "./lscolors.js";
import {combineExitCodes, ToolError, toolErrorExitCode, type ToolExitCode} from "./utils.js";
import {filesInfileJson, type FilesInfileJson, printInfilesJson} from "./json.js";

/**
 * Handle the "dir" command.
 *
 * @param json whether to print one JSON object for all the input files instead of text.
 * @param cpmFormat the CP/M layout to read floppies with (--cpm-format), or undefined to detect it.
 * @param includeDeleted whether to also list deleted files, with whether their data is still there (--deleted).
 */
export async function dir(inFilenames: string[], showSystemFiles: boolean, cpmWholeRecords: boolean,
                          json: boolean, cpmFormat?: CpmVerifiedLayout, includeDeleted = false): Promise<void> {

    if (json) {
        printInfilesJson(dirJsonInfiles(inFilenames, showSystemFiles, cpmWholeRecords, cpmFormat, includeDeleted));
        return;
    }

    const multipleInputFiles = inFilenames.length > 1;
    let firstFile = true;
    const exitCodes: ToolExitCode[] = [];

    for (const inFilename of inFilenames) {
        if (multipleInputFiles) {
            if (!firstFile) {
                console.log();
            }
            console.log(inFilename + ":");
        }
        try {
            dirFile(inFilename, showSystemFiles, cpmWholeRecords, cpmFormat, includeDeleted);
        } catch (e) {
            // Report the error and go on to the next file, like ls does.
            if (!(e instanceof ToolError)) {
                throw e;
            }
            console.log(colorError(e.message));
            if (e.details !== undefined) {
                console.log(e.details);
            }
            exitCodes.push(toolErrorExitCode(e));
        }
        firstFile = false;
        await pagerYield();
    }
    if (exitCodes.length > 0) {
        process.exitCode = combineExitCodes(exitCodes);
    }
}

/**
 * The "infiles" of "dir --json", without printing them.
 *
 * @param inFilenames the input files, with wildcards already expanded.
 * @param showSystemFiles whether to include system files from floppies.
 * @param cpmWholeRecords whether CP/M files keep their whole 128-byte records.
 * @param cpmFormat the CP/M layout to read floppies with (--cpm-format), or undefined to detect it.
 * @param includeDeleted whether to also list deleted files (--deleted).
 */
export function dirJsonInfiles(inFilenames: string[], showSystemFiles: boolean, cpmWholeRecords: boolean,
                               cpmFormat?: CpmVerifiedLayout, includeDeleted = false): FilesInfileJson[] {

    return inFilenames.map(inFilename =>
        filesInfileJson(inFilename, showSystemFiles, cpmWholeRecords, undefined, cpmFormat, includeDeleted));
}

/**
 * List the files in one input file.
 */
function dirFile(inFilename: string, showSystemFiles: boolean, cpmWholeRecords: boolean,
                 cpmFormat: CpmVerifiedLayout | undefined, includeDeleted: boolean): void {

    const {inFiles, deletedSummary} = loadInputFile(inFilename, showSystemFiles, cpmWholeRecords, cpmFormat,
        includeDeleted);
    printDirListing(inFiles, includeDeleted ? {note: deletedSummary?.note} : undefined);
}

/**
 * What the listing says about deleted files when the user asked for them.
 */
export interface DeletedListing {
    /** Why there are no deleted files, or what couldn't be listed, or undefined if there's nothing to say. */
    note: string | undefined;
}

/**
 * Print the directory listing of a set of files: a line for each with its name, size, and details,
 * or "No files" if there are none.
 *
 * @param inFiles the files, which include the deleted ones if they were asked for.
 * @param deletedListing set if deleted files were asked for, to say so if there are none.
 */
export function printDirListing(inFiles: InputFile[], deletedListing?: DeletedListing): void {
    for (const line of dirListingLines(inFiles, deletedListing)) {
        console.log(line);
    }
}

/**
 * The lines of the directory listing of a set of files: a line for each with its name, size, and details,
 * or "No files" if there are none. The lines have color codes unless colors are off.
 *
 * @param inFiles the files, which include the deleted ones if they were asked for.
 * @param deletedListing set if deleted files were asked for. If there are none, a line says so, with the
 * note if there is one. If there are some and there's a note, it gets a line of its own.
 */
export function dirListingLines(inFiles: InputFile[], deletedListing?: DeletedListing): string[] {
    const lines = inFiles.length === 0 ? ["No files"] : fileLines(inFiles);

    if (deletedListing !== undefined) {
        const note = deletedListing.note;
        if (inFiles.some(inFile => inFile.deleted !== undefined)) {
            if (note !== undefined) {
                lines.push(note);
            }
        } else {
            lines.push("No deleted files" + (note === undefined ? "" : ": " + note));
        }
    }

    return lines;
}

/**
 * The lines for a nonempty set of files.
 */
function fileLines(inFiles: InputFile[]): string[] {
    // A deleted file that shares its name with another file shows its slot, for "extract --deleted NAME@SLOT".
    const nameCounts = new Map<string, number>();
    for (const inFile of inFiles) {
        const key = inFile.filename.toLowerCase();
        nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
    }
    const slotSuffixes = inFiles.map(inFile => inFile.deleted !== undefined &&
        (nameCounts.get(inFile.filename.toLowerCase()) ?? 0) > 1 ? "@" + inFile.deleted.directorySlot.hitIndex : "");

    // Find max filename length.
    const maxFilenameLength = Math.max(... inFiles.map((inFile, i) => inFile.filename.length + slotSuffixes[i].length));

    return inFiles.map((inFile, i) => {
        const filename = inFile.filename;
        const slotSuffix = slotSuffixes[i];
        const size = inFile.getListedSize();
        const parts = [
            // Pad separately, since the color codes would throw off padEnd().
            colorFilename(filename, inFile.trs80File) + slotSuffix +
                " ".repeat(maxFilenameLength - filename.length - slotSuffix.length),
            colorSize((size === undefined ? "" : size.toLocaleString()).padStart(8), size ?? 0) + " ",
            ... inFile.getDirExtras(),
        ];
        if (inFile.unreadable !== undefined) {
            parts.push(colorError(inFile.unreadable));
        }
        // A deleted file's note says how it was overwritten, so its damage shows only what reading it found.
        const isDeleted = inFile.deleted !== undefined;
        const damageText = inFile.damage === undefined ? "" : inFile.damage.toString(!isDeleted);
        if (damageText !== "") {
            parts.push(colorError("damaged: " + damageText));
        }
        // An overwritten deleted file's bytes are partly zeros or someone else's, so a decoding error or
        // warning says nothing.
        const overwritten = inFile.deleted !== undefined && deletedFileIsOverwritten(inFile.deleted);
        if (!overwritten) {
            const problems = [inFile.trs80File.error, inFile.getWarning()].filter(problem => problem !== undefined);
            if (problems.length > 0) {
                parts.push(colorError(problems.join(", ")));
            }
        }
        if (inFile.deleted !== undefined) {
            const note = deletedFileNote(inFile.deleted);
            parts.push(deletedFileIsOverwritten(inFile.deleted) ? colorError(note) : note);
        }

        return parts.join(" ");
    });
}
