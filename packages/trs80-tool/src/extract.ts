import * as fs from "fs";
import * as path from "path";
import { type CpmVerifiedLayout, type Trs80File, type XenixTarExtent } from "trs80-base";
import {
    deletedFileIsExtractable, deletedFileNeedsSuffix, deletedFileSkipReason, type InputFile, liveFileNames, loadInputFile,
    notContainerError, patternMatchesDirectory, selectDeletedInputFiles, selectEmptyDirectories, selectInputFiles,
    XenixTarInputFile,
} from "./InputFile.js";
import {
    extractedTextForHost, hostLineEnding, type LineEnding, lineEndingToString, textForHost, textHint,
} from "./hostText.js";
import { filesInfileJson, printInfilesJson } from "./json.js";
import {
    DAMAGED_SUFFIX, outputPathComponents, pluralizeWithCount, renamedDeviceNames, renamedForbiddenNames, safeOutputPath, systemWildcardHint, ToolError, ToolErrorKind,
    writeOutputFile,
} from "./utils.js";

/**
 * Give the path a name that no earlier file of this extraction has, so that it doesn't overwrite
 * one. Names are compared ignoring case, as macOS and Windows do: a disk can have both "PRINTER"
 * and "Printer", and --lowercase makes "FOO" and "foo" the same everywhere. The first file keeps
 * its name, and later ones get " (2)", " (3)", and so on. The result is added to usedPaths.
 *
 * @param components the path to create in the output directory, which may be changed.
 * @param usedPaths paths written so far, joined with "/" and in lower case.
 */
function makeUniquePath(components: string[], usedPaths: Set<string>): void {
    const last = components.length - 1;
    const name = components[last];
    for (let copy = 2; usedPaths.has(components.join("/").toLowerCase()); copy++) {
        components[last] = name + " (" + copy + ")";
    }
    usedPaths.add(components.join("/").toLowerCase());
}

/**
 * A file that {@link extractInputFiles} or {@link extractOneInputFile} wrote.
 */
export interface ExtractedFile {
    /** The file's name on the disk or tape. */
    name: string;
    /** The host path that it was written to. */
    pathname: string;
    /** Whether the file was written as text with converted line endings, which only --text does. */
    textConverted: boolean;
}

/**
 * The options of an extraction that concern deleted files.
 */
export interface ExtractDeletedOptions {
    /** Whether to extract only the deleted files (--deleted), and not the live ones. */
    deleted: boolean;
    /** Whether to add " [DELETED]" to the names of deleted files (--mark-deleted). */
    markDeleted: boolean;
    /**
     * Whether to also extract deleted files that are partly overwritten or that share space with another deleted
     * file, with the overwritten sectors as zeros (--include-partial). Only with "deleted".
     */
    includePartial?: boolean;
}

/**
 * Make the options of an extraction that concern deleted files, from the command line's flags.
 *
 * @param deleted whether --deleted was given.
 * @param markDeleted whether --mark-deleted was given.
 * @param includePartial whether --include-partial was given.
 * @throws ToolError if --mark-deleted or --include-partial was given without --deleted.
 */
export function makeExtractDeletedOptions(deleted: boolean, markDeleted: boolean, includePartial: boolean):
    ExtractDeletedOptions {

    if (markDeleted && !deleted) {
        throw new ToolError("--mark-deleted only makes sense with --deleted");
    }
    if (includePartial && !deleted) {
        throw new ToolError("--include-partial only makes sense with --deleted");
    }
    return {deleted, markDeleted, includePartial};
}

/**
 * Show a line of the report of an extraction on the console, which is where it goes unless the caller says
 * otherwise.
 */
function printReportLine(text: string): void {
    console.log(text);
}

/**
 * Whether the error is the file system's complaint that a file is in the way of a directory or a
 * directory in the way of a file, as when a disk has both a file "a" and a file "a/b".
 */
function isPathClash(error: unknown): boolean {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EEXIST" || code === "ENOTDIR" || code === "EISDIR";
}

/**
 * The part of a "Wrote" or "Appended" line after the byte count that mentions damage to the file
 * and an error or warning from decoding it, or an empty string if there's none. The result goes inside the parentheses.
 */
function damageNotes(infile: InputFile): string {
    return (infile.damage !== undefined ? ", damaged: " + infile.damage.toString() : "") +
        [infile.trs80File.error, infile.getWarning()]
            .map(problem => problem === undefined ? "" : ", " + problem).join("");
}

/**
 * The part of a "Wrote" line after the byte count that says why parts of the path were renamed on Windows
 * (see safeOutputPath()), or an empty string if none were. The result goes inside the parentheses.
 *
 * @param deviceNames the parts of the path that Windows keeps for devices, as they were before.
 * @param forbiddenNames the parts of the path that hold characters Windows doesn't allow, as they were before.
 */
function renameNote(deviceNames: string[], forbiddenNames: string[]): string {
    const reasons: string[] = [];
    if (deviceNames.length > 0) {
        reasons.push(deviceNames.join(" and ") +
            (deviceNames.length === 1 ? " is a Windows device name" : " are Windows device names"));
    }
    if (forbiddenNames.length > 0) {
        reasons.push(forbiddenNames.join(" and ") +
            (forbiddenNames.length === 1 ? " has a character" : " have characters") + " Windows doesn't allow");
    }
    return reasons.length === 0 ? "" : ", renamed because " + reasons.join(" and ");
}

/**
 * Whether the path exists and is a regular file.
 */
function isRegularFile(pathname: string): boolean {
    return fs.statSync(pathname, { throwIfNoEntry: false })?.isFile() === true;
}

/**
 * Append a later part (extent 2 or higher) of a file that's split across the disks of a set to the
 * file that the earlier parts made in the output directory. The file has to be where the first part
 * would have put it, with or without the " [DAMAGED]" suffix. Nothing is written, and a message says
 * why, if the earlier parts aren't there, the file is already complete, or the part doesn't fit
 * after what's there.
 *
 * @param infile the input file holding this part.
 * @param extent which part it is.
 * @param filename the name of the file, as extract() would name it (already lowercased, if asked).
 * @param outDirname existing directory that the files are written to.
 * @param markDamaged whether to add " [DAMAGED]" to the name of a file that had damage.
 * @param usedPaths paths written so far, joined with "/" and in lower case, which this adds to.
 * @param line shows a line of the report.
 * @returns whether the part was appended.
 */
function appendExtent(infile: InputFile, extent: XenixTarExtent, filename: string, outDirname: string,
                      markDamaged: boolean, usedPaths: Set<string>, line: (text: string) => void): boolean {

    const components = safeOutputPath(filename, infile.hasDirectories());
    let outpath = path.join(outDirname, ... components);
    if (!isRegularFile(outpath)) {
        // The first part may have been marked as damaged.
        const damagedPath = outpath + DAMAGED_SUFFIX;
        if (isRegularFile(damagedPath)) {
            outpath = damagedPath;
            components[components.length - 1] += DAMAGED_SUFFIX;
        } else {
            line("Skipped " + outpath + ": part " + extent.number + " of " + extent.count +
                " of a " + extent.fileSize.toLocaleString() + "-byte file, and the earlier parts aren't in " +
                outDirname + ". Extract the disk with part 1 into this directory first.");
            return false;
        }
    }

    const existingSize = fs.statSync(outpath).size;
    if (existingSize === extent.fileSize) {
        line("Skipped " + outpath + ": already complete (" +
            pluralizeWithCount(extent.fileSize, "byte") + ")");
        return false;
    }

    const binary = infile.getExtractedBinary(true);
    const newSize = existingSize + binary.length;
    // The last part must finish the file exactly. We can't tell exactly where a middle part
    // belongs, only that it leaves room for the parts after it.
    const fits = extent.number === extent.count ? newSize === extent.fileSize : newSize < extent.fileSize;
    if (!fits) {
        line("Skipped " + outpath + ": part " + extent.number + " of " + extent.count +
            " doesn't follow the existing " + pluralizeWithCount(existingSize, "byte") +
            " file (the whole file is " + pluralizeWithCount(extent.fileSize, "byte") +
            "). Extract the parts in order, starting with part 1.");
        return false;
    }

    fs.appendFileSync(outpath, binary);

    // Mark the file as damaged if this part was, even though the earlier parts weren't.
    let renamed = false;
    if (infile.damage !== undefined && markDamaged && !outpath.endsWith(DAMAGED_SUFFIX)) {
        const damagedPath = outpath + DAMAGED_SUFFIX;
        if (fs.existsSync(damagedPath)) {
            line("Not renaming " + outpath + ": " + damagedPath + " already exists");
        } else {
            fs.renameSync(outpath, damagedPath);
            outpath = damagedPath;
            components[components.length - 1] += DAMAGED_SUFFIX;
            renamed = true;
        }
    }
    usedPaths.add(components.join("/").toLowerCase());

    const date = infile.getDate();
    if (date !== undefined) {
        fs.utimesSync(outpath, date, date);
    }
    line("Appended part " + extent.number + " of " + extent.count + " to " + outpath + " (" +
        pluralizeWithCount(binary.length, "byte") + ", now " + newSize.toLocaleString() + " of " +
        extent.fileSize.toLocaleString() + (newSize === extent.fileSize ? ", complete" : "") +
        damageNotes(infile) + (renamed ? ", renamed to mark the damage" : "") + ")");
    return true;
}

/**
 * What to write for a file, given what --text asks for.
 *
 * @param trs80File the decoded file.
 * @param extractedBinary the file's bytes as extraction would write them without --text.
 * @param textLineEnding the line ending for --text, or undefined without it.
 * @param isSplitPart whether the file is the first part of one that's split across Xenix disks, which is never
 * converted.
 * @returns "binary", the bytes to write; "textConverted", whether they're converted text; and "hintable",
 * whether the file wasn't converted but looks like text whose line endings --text would change here (so that
 * the tool mentions --text).
 */
function chooseOutputBytes(trs80File: Trs80File, extractedBinary: Uint8Array, textLineEnding: LineEnding | undefined,
                           isSplitPart: boolean): { binary: Uint8Array, textConverted: boolean, hintable: boolean } {

    if (isSplitPart) {
        return { binary: extractedBinary, textConverted: false, hintable: false };
    }
    if (textLineEnding !== undefined) {
        const text = extractedTextForHost(trs80File, extractedBinary, textLineEnding);
        if (text !== undefined) {
            return { binary: text, textConverted: true, hintable: false };
        }
        return { binary: extractedBinary, textConverted: false, hintable: false };
    }

    const hostText = textForHost(extractedBinary, hostLineEnding());
    const hintable = hostText !== undefined && !sameBytes(hostText, extractedBinary);
    return { binary: extractedBinary, textConverted: false, hintable };
}

/**
 * Whether two byte arrays hold the same bytes.
 */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
    return a.length === b.length && a.every((value, index) => value === b[index]);
}

/**
 * The part of a "Wrote" line after the byte count that says the file was converted as text, or an empty
 * string if it wasn't. The result goes inside the parentheses.
 */
function textNote(textConverted: boolean, textLineEnding: LineEnding | undefined): string {
    if (!textConverted || textLineEnding === undefined) {
        return "";
    }
    return ", text with " + lineEndingToString(textLineEnding) + " line endings";
}

/**
 * Make sure that the output directory can be written to.
 *
 * @param outDirname the directory that files will be written to, which may not exist yet.
 * @throws ToolError if the path exists but isn't a directory.
 */
function checkOutputDirectory(outDirname: string): void {
    const outStat = fs.statSync(outDirname, { throwIfNoEntry: false });
    if (outStat !== undefined && !outStat.isDirectory()) {
        throw new ToolError("\"" + outDirname + "\" is not a directory");
    }
}

/**
 * Handle the "extract" command: write the files inside a container (a floppy image,
 * CAS file, cassette WAV file, or archive) to a directory, creating the directory if needed. Existing
 * host files with the same names are overwritten. See extractInputFiles() for the details.
 *
 * @param inFilename the container to extract from.
 * @param outDirname directory to write the files to. It's created if it doesn't exist.
 * @param patterns patterns for the names of the files to extract (see fileNameMatchesPattern()), or
 * an empty array to extract every file.
 * @param includeSystemFiles whether to include system files from floppies.
 * @param cpmWholeRecords whether CP/M files keep their whole 128-byte records instead of
 * ending text files at their Ctrl-Z.
 * @param ucsdPascalRawText whether UCSD Pascal text files are written as they are on the disk,
 * instead of converted to host text.
 * @param textLineEnding the line ending to write text files with (--text), or undefined to write every file as it
 * is. With it, a file that looks like text (see looksLikeText()) is written with this line ending in place of
 * its own, without its trailing Ctrl-Z and NUL padding. A part of a file that's split across Xenix disks is never
 * converted, since converting the parts separately could split a CRLF. Without it, the tool says which files look
 * like text.
 * @param markDamaged whether to add " [DAMAGED]" to the name of each file that had unreadable
 * sectors, CRC errors, or directory problems. Damaged files are mentioned in the output either way.
 * @param lowercase whether to write the files with lowercase names, as in "foo.cmd" for "FOO.CMD".
 * @param cpmFormat the CP/M layout to read floppies with (--cpm-format), or undefined to detect it.
 * @param deletedOptions whether to extract the deleted files instead of the live ones, whether to mark
 * their names, and whether to include the partly overwritten ones.
 * @throws ToolError if the output path exists but isn't a directory, if the input isn't a readable
 * container, or if a pattern matches no file. Nothing is written in the last two cases.
 */
export function extract(inFilename: string, outDirname: string, patterns: string[], includeSystemFiles: boolean,
                        cpmWholeRecords: boolean, ucsdPascalRawText: boolean,
                        textLineEnding: LineEnding | undefined, markDamaged: boolean,
                        lowercase: boolean, cpmFormat?: CpmVerifiedLayout,
                        deletedOptions: ExtractDeletedOptions = {deleted: false, markDeleted: false}): void {

    // Check the destination before reading the input.
    checkOutputDirectory(outDirname);

    const {inFiles, isContainer, deletedSummary, emptyDirectories} = loadInputFile(inFilename, includeSystemFiles, cpmWholeRecords,
        cpmFormat, deletedOptions.deleted);
    if (!isContainer) {
        throw notContainerError(inFilename);
    }
    extractInputFiles(inFiles, inFilename, outDirname, patterns, ucsdPascalRawText, textLineEnding, markDamaged,
        lowercase, true, printReportLine, deletedOptions, emptyDirectories);
    const deletedNote = deletedSummary?.note;
    if (deletedOptions.deleted && deletedNote !== undefined && !inFiles.some(inFile => inFile.deleted !== undefined)) {
        console.log(deletedNote);
    }
}

/**
 * Write the files of an already-loaded container that match the patterns to a directory, creating the
 * directory if needed. Existing host files with the same names are overwritten. Each file's modification
 * time is set to its date on the disk, when it has one.
 *
 * A Xenix tar floppy can hold just a part (an extent) of a file that's split across the disks of
 * a set. The first part is written as a file, with a warning that it's incomplete. Extracting each
 * later disk into the same directory, in order, appends its part to that file, so that the file
 * is whole after the last disk. A later part is skipped, with a message, if the earlier parts aren't
 * in the directory, if the file is already complete, or if the part doesn't fit after what's there.
 *
 * @param allFiles all the files in the container.
 * @param containerName how to refer to the container in error messages, such as its host pathname.
 * @param outDirname directory to write the files to. It's created if it doesn't exist.
 * @param patterns patterns for the names of the files to extract (see fileNameMatchesPattern()), or
 * an empty array to extract every file.
 * @param ucsdPascalRawText whether UCSD Pascal text files are written as they are on the disk,
 * instead of converted to host text.
 * @param textLineEnding the line ending to write text files with (--text), or undefined to write every file as it
 * is. With it, a file that looks like text (see looksLikeText()) is written with this line ending in place of
 * its own, without its trailing Ctrl-Z and NUL padding. A part of a file that's split across Xenix disks is never
 * converted, since converting the parts separately could split a CRLF. Without it, the tool says which files look
 * like text.
 * @param markDamaged whether to add " [DAMAGED]" to the name of each file that had unreadable
 * sectors, CRC errors, or directory problems. Damaged files are mentioned in the output either way.
 * @param lowercase whether to write the files with lowercase names, as in "foo.cmd" for "FOO.CMD".
 * @param wildcardsMatchSystemFiles whether system files in allFiles can match wildcards (see selectInputFiles()).
 * @param line shows a line of the report (default: print it on the console).
 * @param deletedOptions with "deleted", the files to choose from are only the deleted ones in allFiles, and
 * only those whose data looks intact are written (the others are reported as skipped), plus the partly
 * overwritten and conflicting ones with "includePartial". A deleted file's name gets " [DELETED]" added if
 * "markDeleted" is set, or if a live file in allFiles has the same name.
 * @param emptyDirectories the paths of the container's empty directories (see mnfsEmptyDirectories()). Those that
 * the patterns select (all of them, with no patterns) are created in the output directory, since no file's path
 * would make them, and a pattern that names only an empty directory isn't an error. Not used with "deleted".
 * @returns the files written (not the parts appended to files, or the directories made).
 * @throws ToolError if the output path exists but isn't a directory, or if a pattern matches no file.
 * Nothing is written in either case.
 */
export function extractInputFiles(allFiles: InputFile[], containerName: string, outDirname: string,
                                  patterns: string[], ucsdPascalRawText: boolean,
                                  textLineEnding: LineEnding | undefined, markDamaged: boolean,
                                  lowercase: boolean, wildcardsMatchSystemFiles = true,
                                  line: (text: string) => void = printReportLine,
                                  deletedOptions: ExtractDeletedOptions = {deleted: false, markDeleted: false},
                                  emptyDirectories: string[] = []): ExtractedFile[] {

    checkOutputDirectory(outDirname);

    const liveNames = liveFileNames(allFiles);
    const candidates = deletedOptions.deleted ? allFiles.filter(inFile => inFile.deleted !== undefined) : allFiles;
    const directories = deletedOptions.deleted ? [] : selectEmptyDirectories(emptyDirectories, patterns);
    const { selected: inFiles, unmatchedPattern: firstUnmatched, unmatchedOnlySystem: firstOnlySystem } =
        deletedOptions.deleted ? selectDeletedInputFiles(candidates, patterns, wildcardsMatchSystemFiles) :
            selectInputFiles(candidates, patterns, wildcardsMatchSystemFiles);
    let unmatchedPattern = firstUnmatched;
    let unmatchedOnlySystem = firstOnlySystem;
    if (firstUnmatched !== undefined && directories.length > 0) {
        // A pattern that matches no file is fine if it names an empty directory, but another may still match nothing.
        unmatchedPattern = undefined;
        for (const pattern of patterns) {
            const byFiles = selectInputFiles(candidates, [pattern], wildcardsMatchSystemFiles);
            const isDirectory = emptyDirectories.some(directory => patternMatchesDirectory(directory, pattern));
            if (byFiles.unmatchedPattern !== undefined && !isDirectory) {
                unmatchedPattern = pattern;
                unmatchedOnlySystem = byFiles.unmatchedOnlySystem;
                break;
            }
        }
    }
    if (unmatchedPattern !== undefined) {
        // People used to give the output directory here.
        const isDirectory = fs.statSync(unmatchedPattern, { throwIfNoEntry: false })?.isDirectory() === true;
        throw new ToolError("No file in \"" + containerName + "\" matches \"" + unmatchedPattern + "\"" +
            systemWildcardHint(unmatchedOnlySystem) +
            (isDirectory ? ". To extract into that directory, use --out-dir " + unmatchedPattern : ""),
            ToolErrorKind.NOT_FOUND);
    }

    fs.mkdirSync(outDirname, { recursive: true });

    const written: ExtractedFile[] = [];
    let writtenCount = 0;
    let appendedCount = 0;
    const textHintNames: string[] = [];
    const usedPaths = new Set<string>();
    for (const infile of inFiles) {
        if (infile.deleted !== undefined && !deletedFileIsExtractable(infile, deletedOptions.includePartial ?? false)) {
            line("Skipped " + infile.filename + ": " + deletedFileSkipReason(infile.deleted, infile.damage !== undefined));
            continue;
        }

        if (infile.unreadable !== undefined) {
            line("Skipped " + infile.filename + ": " + infile.unreadable);
            continue;
        }

        const damage = infile.damage;
        const filename = lowercase ? infile.filename.toLowerCase() : infile.filename;
        const extent = infile instanceof XenixTarInputFile ? infile.file.extent : undefined;
        if (extent !== undefined && extent.number > 1) {
            const appended = appendExtent(infile, extent, filename, outDirname, markDamaged, usedPaths, line);
            if (appended) {
                appendedCount++;
            }
            continue;
        }

        const components = outputPathComponents(infile.filename, infile.hasDirectories(), damage !== undefined,
            lowercase, markDamaged, deletedFileNeedsSuffix(infile, deletedOptions.markDeleted, liveNames));
        makeUniquePath(components, usedPaths);
        const outpath = path.join(outDirname, ... components);
        const extractedBinary = infile.getExtractedBinary(!ucsdPascalRawText);
        const { binary, textConverted, hintable } = chooseOutputBytes(infile.trs80File, extractedBinary, textLineEnding,
            extent !== undefined);
        try {
            fs.mkdirSync(path.dirname(outpath), { recursive: true });
            fs.writeFileSync(outpath, binary);
        } catch (error) {
            if (!isPathClash(error)) {
                throw error;
            }
            // Skip the file rather than stop, so that one odd name doesn't lose the rest.
            line("Skipped " + outpath + ": a file and a directory have the same name");
            continue;
        }
        writtenCount++;
        written.push({name: infile.filename, pathname: outpath, textConverted});
        if (hintable) {
            textHintNames.push(infile.filename);
        }
        const date = infile.getDate();
        if (date !== undefined) {
            fs.utimesSync(outpath, date, date);
        }
        line("Wrote " + outpath + " (" +
            pluralizeWithCount(binary.length, "byte") + textNote(textConverted, textLineEnding) +
            damageNotes(infile) + renameNote(renamedDeviceNames(filename, infile.hasDirectories()),
                renamedForbiddenNames(filename, infile.hasDirectories())) + ")");
        if (extent !== undefined) {
            line("  Only part " + extent.number + " of " + extent.count + " of a " +
                extent.fileSize.toLocaleString() + "-byte file. Extract the disks with the other parts " +
                "into this directory, in order, to complete it.");
        }
    }

    // The directories that no file's path made. Each one is made only if nothing is in its way.
    let madeCount = 0;
    for (const directory of directories) {
        const components = safeOutputPath(lowercase ? directory.toLowerCase() : directory, true);
        const directoryPath = path.join(outDirname, ... components);
        try {
            fs.mkdirSync(directoryPath, { recursive: true });
        } catch (error) {
            if (!isPathClash(error)) {
                throw error;
            }
            line("Skipped " + directoryPath + ": a file and a directory have the same name");
            continue;
        }
        madeCount++;
        line("Made directory " + directoryPath + ".");
    }

    line("Extracted " + pluralizeWithCount(writtenCount, "file") +
        (appendedCount > 0 ? ", appended " + pluralizeWithCount(appendedCount, "part") : "") +
        (madeCount > 0 ? ", made " + pluralizeWithCount(madeCount, "empty directory", "empty directories") : ""));
    const hint = textHint(textHintNames);
    if (hint !== undefined) {
        line(hint);
    }

    return written;
}


/**
 * Write the one file of an already-loaded container that matches the patterns to an exact host
 * pathname, creating its directory if needed and overwriting any existing file. The file's modification
 * time is set to its date on the disk, when it has one. A file that's one part of a set split across
 * disks is written as it is, not appended to an earlier part.
 *
 * @param allFiles all the files in the container.
 * @param containerName how to refer to the container in error messages, such as its host pathname.
 * @param outPathname the host pathname to write to.
 * @param patterns patterns for the names of the files to choose (see fileNameMatchesPattern()).
 * @param ucsdPascalRawText whether a UCSD Pascal text file is written as it is on the disk,
 * instead of converted to host text.
 * @param textLineEnding the line ending to write text files with (--text), or undefined to write every file as it
 * is. With it, a file that looks like text (see looksLikeText()) is written with this line ending in place of
 * its own, without its trailing Ctrl-Z and NUL padding. A part of a file that's split across Xenix disks is never
 * converted, since converting the parts separately could split a CRLF. Without it, the tool says which files look
 * like text.
 * @param wildcardsMatchSystemFiles whether system files in allFiles can match wildcards (see selectInputFiles()).
 * @param line shows a line of the report (default: print it on the console).
 * @returns the file written.
 * @throws ToolError if a pattern matches no file, if the patterns don't choose exactly one file, or if
 * the output path is a directory. Nothing is written in these cases.
 */
export function extractOneInputFile(allFiles: InputFile[], containerName: string, outPathname: string,
                                    patterns: string[], ucsdPascalRawText: boolean,
                                    textLineEnding: LineEnding | undefined,
                                    wildcardsMatchSystemFiles = true,
                                    line: (text: string) => void = printReportLine): ExtractedFile {

    const { selected: inFiles, unmatchedPattern, unmatchedOnlySystem } =
        selectInputFiles(allFiles, patterns, wildcardsMatchSystemFiles);
    if (unmatchedPattern !== undefined) {
        throw new ToolError("No file in \"" + containerName + "\" matches \"" + unmatchedPattern + "\"" +
            systemWildcardHint(unmatchedOnlySystem), ToolErrorKind.NOT_FOUND);
    }
    if (inFiles.length !== 1) {
        throw new ToolError("--as needs exactly one file, but " + patterns.map(p => "\"" + p + "\"").join(", ") +
            " matches " + inFiles.length + ": " + inFiles.map(f => f.filename).join(", "));
    }

    const infile = inFiles[0];
    if (infile.unreadable !== undefined) {
        throw new ToolError("Can't extract " + infile.filename + ": " + infile.unreadable);
    }
    const extractedBinary = infile.getExtractedBinary(!ucsdPascalRawText);
    const { binary, textConverted, hintable } = chooseOutputBytes(infile.trs80File, extractedBinary, textLineEnding,
        infile instanceof XenixTarInputFile && infile.file.extent !== undefined);
    const outStat = fs.statSync(outPathname, { throwIfNoEntry: false });
    if (outStat !== undefined && outStat.isDirectory()) {
        throw new ToolError("\"" + outPathname + "\" is a directory");
    }
    fs.mkdirSync(path.dirname(outPathname), { recursive: true });
    // The name is the user's, so a ".gz" name compresses.
    writeOutputFile(outPathname, binary);
    const date = infile.getDate();
    if (date !== undefined) {
        fs.utimesSync(outPathname, date, date);
    }
    line("Wrote " + outPathname + " (" + pluralizeWithCount(binary.length, "byte") +
        textNote(textConverted, textLineEnding) + damageNotes(infile) + ")");
    const hint = textHint(hintable ? [infile.filename] : []);
    if (hint !== undefined) {
        line(hint);
    }
    return {name: infile.filename, pathname: outPathname, textConverted};
}

/**
 * Handle the "extract" command with "--json": print the files inside a container (a floppy image,
 * CAS file, cassette audio file, or archive) as one JSON object, including their contents in base64, instead
 * of writing them to a directory. Nothing is written to disk. A part of a file that's split across
 * disks is reported as it is, with its extent, and isn't appended to the earlier parts. A pattern
 * that matches no file is reported as the entry's error.
 *
 * @param inFilename the container to extract from.
 * @param patterns patterns for the names of the files to include (see fileNameMatchesPattern()), or
 * an empty array to include every file.
 * @param includeSystemFiles whether to include system files from floppies.
 * @param cpmWholeRecords whether CP/M files keep their whole 128-byte records instead of
 * ending text files at their Ctrl-Z.
 * @param textLineEnding the line ending for --text, or undefined without it. With it, each file that would be
 * written as text (see extractInputFiles()) also has a "text" field with the converted contents.
 * @param markDamaged whether the output name of each damaged file has " [DAMAGED]" added.
 * @param lowercase whether the output names are lowercase.
 * @param cpmFormat the CP/M layout to read floppies with (--cpm-format), or undefined to detect it.
 * @param deletedOptions whether to include only the deleted files instead of the live ones (a deleted file
 * that isn't recoverable has no contents, unless it's partly overwritten and "includePartial" is set), and
 * whether to mark their output names.
 */
export function extractJson(inFilename: string, patterns: string[], includeSystemFiles: boolean,
                            cpmWholeRecords: boolean, textLineEnding: LineEnding | undefined,
                            markDamaged: boolean, lowercase: boolean,
                            cpmFormat?: CpmVerifiedLayout,
                            deletedOptions: ExtractDeletedOptions = {deleted: false, markDeleted: false}): void {

    printInfilesJson([filesInfileJson(inFilename, includeSystemFiles, cpmWholeRecords,
        { lowercase, markDamaged, patterns, textLineEnding, deleted: deletedOptions.deleted,
            markDeleted: deletedOptions.markDeleted, includePartial: deletedOptions.includePartial ?? false },
        cpmFormat, deletedOptions.deleted)]);
}
