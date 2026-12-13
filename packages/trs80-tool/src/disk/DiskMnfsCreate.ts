import {HARD_DISK_FORMAT_DOSES} from "trs80-base";
import {createMnfsFloppy, type DiskSession, formatMnfsFloppy, type MnfsDiskRequest, type MnfsDiskResult} from "trs80-disk";
import {ToolError} from "../utils.js";
import type {DiskOutput} from "./DiskOutput.js";
import {
    type DiskOptionSpec, parseAddDate, parseCountOption, parseDensityOption, type ParsedDiskCommand, parseSidesOption,
} from "./DiskCommandParser.js";
import type {CreateResultJson} from "./DiskJson.js";
import {formatDosHelpLines} from "./DiskHelp.js";

// The part of "create" and "format" for MNFS disks (the DOS argument "mnfs"), MyDOS/80's native file system. It makes
// no TRSDOS-family disk and so doesn't share their option handling. The engine is trs80-disk's MnfsCreate.ts.

/**
 * The option of "create" and "format" that only applies to MNFS.
 */
export const MNFS_FORMAT_OPTION_SPEC: DiskOptionSpec = {
    name: "--cluster-size",
    valueName: "BYTES",
    description: "for mnfs, the size of a cluster, which is how files are allocated: 256, 512, and so on to 32768 " +
        "(default: 256, or on format the disk's own if it's MNFS)",
};

/**
 * The options that only mean something for MNFS disks.
 */
const MNFS_ONLY_OPTIONS = ["--cluster-size"];

/**
 * The options of "create" and "format" that other disks have and MNFS disks don't, with why.
 */
const NOT_FOR_MNFS_OPTIONS: {name: string, reason: string}[] = [
    {name: "--system", reason: "MyDOS/80's system disk isn't something this tool can make; make a data disk, " +
            "or use MyDOS/80's own"},
    {name: "--model", reason: "an MNFS disk is the same for every model"},
    {name: "--minimal", reason: "it goes with --system, which MNFS disks don't have"},
    {name: "--cpm-format", reason: "it only applies to cpm disks"},
    {name: "--system-from", reason: "it only applies to cpm disks"},
    {name: "--keep-system", reason: "it only applies to cpm disks"},
];

/**
 * Refuse the options that only apply to MNFS, for a command that isn't making an MNFS disk.
 *
 * @param command the parsed "create" or "format".
 * @param what what the command makes, for the message, such as "a hard disk image".
 * @throws ToolError if one is given.
 */
export function rejectMnfsOnlyOptions(command: ParsedDiskCommand, what: string): void {
    for (const name of MNFS_ONLY_OPTIONS) {
        if (command.options.has(name)) {
            throw new ToolError(name + " only applies to mnfs disks, not " + what);
        }
    }
}

/**
 * Read the options that say what MNFS disk to make.
 *
 * @param command the parsed "create" or "format" with the DOS argument "mnfs".
 * @throws ToolError if an option has a bad value or one that doesn't apply to MNFS is given.
 */
function parseMnfsChoices(command: ParsedDiskCommand): MnfsDiskRequest {
    const options = command.options;
    for (const {name, reason} of NOT_FOR_MNFS_OPTIONS) {
        if (options.has(name)) {
            throw new ToolError(name + " doesn't apply to mnfs disks: " + reason);
        }
    }
    if (command.args.length > 1) {
        throw new ToolError("Too many arguments: the DOS is the only one");
    }

    const dateText = options.getString("--date");
    return {
        sides: parseSidesOption(options),
        cylinders: parseCountOption(options, "--cylinders"),
        density: parseDensityOption(options),
        label: options.getString("--name"),
        date: dateText === undefined ? undefined : parseAddDate(dateText),
        clusterSize: parseCountOption(options, "--cluster-size"),
    };
}

/**
 * Describe the volume of a new MNFS disk, such as "Volume \"MNFS\", 256-byte clusters, 1 side.".
 */
function describeVolume(result: MnfsDiskResult): string {
    return "Volume \"" + result.label + "\", " + result.clusterSize + "-byte clusters, " + result.sides +
        (result.sides === 1 ? " side." : " sides.");
}

/**
 * The result of "create mnfs" and "format mnfs", as JSON.
 */
function resultJson(session: DiskSession, result: MnfsDiskResult): CreateResultJson {
    return {
        description: session.describe(),
        replaced: result.replaced,
        mnfs: {label: result.label, clusterSize: result.clusterSize, sides: result.sides},
    };
}

/**
 * Do "create mnfs": make an empty MNFS disk (see {@link createMnfsFloppy}).
 *
 * @param session the session.
 * @param command the parsed command.
 * @param out where the command's output goes.
 * @param printReplaced says that a disk in memory was replaced, as "create" does for the other DOSes.
 * @param printSummary prints the new disk's description, as "create" does for the other DOSes.
 * @throws ToolError if the options don't make a disk, or there's a disk already and no --force.
 */
export function createMnfsFromCommand(session: DiskSession, command: ParsedDiskCommand, out: DiskOutput,
                                      printReplaced: (replaced: boolean) => void, printSummary: () => void): void {

    const choices = parseMnfsChoices(command);
    const result = createMnfsFloppy(session, {...choices, force: command.options.has("--force")});
    printReplaced(result.replaced);
    printSummary();
    out.line(describeVolume(result));
    out.result(resultJson(session, result));
}

/**
 * Do "format mnfs": replace the disk in memory with an empty MNFS disk (see {@link formatMnfsFloppy}).
 *
 * @param session the session, whose disk is a floppy (or there's none).
 * @param command the parsed command.
 * @param out where the command's output goes.
 * @param printSummary prints the new disk's description, as "format" does for the other DOSes.
 * @throws ToolError if the options don't make a disk, or the disk has files and there's no --force.
 */
export function formatMnfsFromCommand(session: DiskSession, command: ParsedDiskCommand, out: DiskOutput,
                                      printSummary: () => void): void {

    const choices = parseMnfsChoices(command);
    const result = formatMnfsFloppy(session, {...choices, force: command.options.has("--force")});
    out.line("Replaced the disk in memory with a blank MNFS disk; nothing is saved until quit.");
    printSummary();
    out.line(describeVolume(result));
    out.result(resultJson(session, result));
}

/**
 * The error for "create" or "format" on a hard disk with the DOS mnfs.
 */
export function mnfsHardDiskError(): ToolError {
    return new ToolError("MNFS hard disks aren't supported; mnfs makes floppy images. The DOSes for hard " +
        "disks are:\n" + formatDosHelpLines(HARD_DISK_FORMAT_DOSES).join("\n"));
}
