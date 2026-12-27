import {Density} from "trs80-base";
import {ToolError} from "../utils.js";
import {commanderErrorToToolError, makeDiskCommand, makeDiskOptionParser} from "./DiskCommander.js";

/**
 * Describes one option (such as "--out-dir DIR" or "--force") of a command or of the
 * whole run.
 */
export interface DiskOptionSpec {
    /** The long form, including the dashes, such as "--out-dir". */
    name: string;
    /**
     * A former name of a flag, including the dashes, such as "--binary". It still works and means the same thing,
     * but help doesn't show it.
     */
    oldName?: string | undefined;
    /** The short form, including the dash, such as "-o". */
    shortName?: string | undefined;
    /** Placeholder for the value shown in help, such as "DIR". Undefined for a boolean flag. */
    valueName: string | undefined;
    /** One-line description for help. */
    description: string;
    /** What the value names on the host computer, if anything, so that the shell completes it to host paths. */
    hostPath?: HostPathKind | undefined;
}

/**
 * What kind of host path a command's argument or an option's value is, for completing it in the shell.
 */
export enum HostPathKind {
    /** A file (or a directory to descend into on the way to one). */
    FILE,
    /** A directory. */
    DIRECTORY,
}

/**
 * One row of a list in help text: a term (such as a command's name) and what it means.
 */
export interface DiskHelpItem {
    /** What the row is about, such as "dir" or "-o, --output <FILE>". */
    term: string;
    /** What it means. This is wrapped to the terminal's width. */
    description: string;
}

/**
 * A list in help text, such as the DOSes that "create" takes: a title, then a row for each item with
 * the descriptions lined up.
 */
export interface DiskHelpList {
    /** The heading above the list, such as "DOS is one of:". */
    title: string;
    /** Whether the terms are colored as commands or as options. */
    style: "command" | "option";
    /** The rows. */
    items: DiskHelpItem[];
}

/**
 * A block of help text that's shown as it is, never wrapped, such as a table with aligned columns.
 */
export interface DiskHelpPreformatted {
    /** The heading above the block, such as "The CP/M formats are:". */
    title: string;
    /** The lines, which are indented under the title. */
    lines: string[];
}

/**
 * A part of help text: a paragraph, which is wrapped to the terminal's width, a list, or a preformatted block.
 */
export type DiskHelpSection = string | DiskHelpList | DiskHelpPreformatted;

/**
 * Describes one disk command, such as "dir" or "kill". The parser and the help are both made from this
 * by Commander (see DiskCommander.ts).
 */
export interface DiskCommandSpec {
    /** The canonical name, such as "dir". */
    name: string;
    /** Other names that mean the same thing, such as "ls". They're named in the command's own help only. */
    aliases: string[];
    /**
     * The positional arguments, in Commander's syntax: "<NAME>" is required, "[NAME]" is optional, and
     * "NAME..." takes the rest, as in "<NAME...>" or "<OLDNAME> <NEWNAME>". Empty for none. Help shows
     * these in the usage line, after "[options]" if there are options.
     */
    args: string;
    /** One-line summary for help, which is wrapped to the terminal's width. */
    summary: string;
    /** The options this command accepts. */
    options: DiskOptionSpec[];
    /** What the positional arguments name on the host computer, if they do, so that the shell completes them to host paths. */
    hostPathArgs?: HostPathKind | undefined;
    /** More help for "help COMMAND", after the options and aliases, such as a list of choices. */
    extraHelp?: DiskHelpSection[] | undefined;
}

/**
 * The options given on a command line (or to one command), keyed by the long name
 * of the option. If an option is repeated then the last value wins.
 */
export class DiskOptionValues {
    /**
     * The value of each option given, keyed by its long name including the dashes (such as
     * "--out-dir"). The value is the string given for an option that takes one, or true for a flag.
     */
    private readonly values = new Map<string, string | true>();

    /**
     * Record the value of an option, replacing any earlier value.
     *
     * @param name the long name of the option, such as "--out-dir".
     * @param value the string value, or true for a boolean flag.
     */
    public set(name: string, value: string | true): void {
        this.values.set(name, value);
    }

    /**
     * Whether the option was given at all (as a flag or with a value).
     *
     * @param name the long name of the option.
     */
    public has(name: string): boolean {
        return this.values.has(name);
    }

    /**
     * The string value of an option, or undefined if the option was not given
     * or is a boolean flag.
     *
     * @param name the long name of the option.
     */
    public getString(name: string): string | undefined {
        const value = this.values.get(name);
        return typeof value === "string" ? value : undefined;
    }

    /**
     * The options as words, in the order they were first given, such as ["--force", "--out-dir", "x"],
     * for showing the command that was run. The words are not quoted.
     */
    public toWords(): string[] {
        const words: string[] = [];
        for (const [name, value] of this.values) {
            words.push(name);
            if (value !== true) {
                words.push(value);
            }
        }
        return words;
    }
}

/**
 * One command from a command line, with its arguments and options.
 */
export interface ParsedDiskCommand {
    /** The spec of the command that the user's name resolved to. */
    spec: DiskCommandSpec;
    /** The name as typed by the user (possibly an alias, in any case). */
    name: string;
    /** The positional arguments, in order. */
    args: string[];
    /** The options given to this command. */
    options: DiskOptionValues;
}

/**
 * A whole parsed command line: the global options and then the commands in order.
 */
export interface ParsedDiskCommandLine {
    /** The options that apply to the whole run. */
    globalOptions: DiskOptionValues;
    /** The commands, possibly empty. */
    commands: ParsedDiskCommand[];
}

/**
 * The separator between commands.
 */
const COMMAND_SEPARATOR = ":";

/**
 * Parse the value of a --date option (of "add", "attrib", "label", "create"), which must be YYYY-MM-DD.
 *
 * @param text what the user gave.
 * @return the date at local midnight.
 * @throws ToolError if it isn't a real calendar date in that form.
 */
export function parseAddDate(text: string): Date {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (match !== null) {
        const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
        const date = new Date(year, month - 1, day);
        // Reject days that roll over, such as February 30.
        if (date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day) {
            return date;
        }
    }
    throw new ToolError("Invalid --date \"" + text + "\": use YYYY-MM-DD, such as 1983-05-01");
}

/**
 * Parse an option whose value is a whole number.
 *
 * @param options the command's options.
 * @param name the long name of the option, such as "--cylinders".
 * @return the number, or undefined if the option wasn't given.
 * @throws ToolError if the value isn't a whole number.
 */
export function parseCountOption(options: DiskOptionValues, name: string): number | undefined {
    const text = options.getString(name);
    if (text === undefined) {
        return undefined;
    }
    if (!/^\d{1,5}$/.test(text)) {
        throw new ToolError("Invalid " + name + " \"" + text + "\": use a number");
    }
    return Number(text);
}

/**
 * Parse the --sides option.
 *
 * @param options the command's options.
 * @return the number of sides, or undefined if the option wasn't given.
 * @throws ToolError if the value isn't 1 or 2.
 */
export function parseSidesOption(options: DiskOptionValues): number | undefined {
    const sides = parseCountOption(options, "--sides");
    if (sides !== undefined && sides !== 1 && sides !== 2) {
        throw new ToolError("Invalid --sides \"" + sides + "\": use 1 or 2");
    }
    return sides;
}

/**
 * Parse the --density option.
 *
 * @param options the command's options.
 * @return the density, or undefined if the option wasn't given.
 * @throws ToolError if the value isn't single or double (or sd or dd).
 */
export function parseDensityOption(options: DiskOptionValues): Density | undefined {
    const densityText = options.getString("--density");
    if (densityText === undefined) {
        return undefined;
    }
    switch (densityText.toLowerCase()) {
        case "single":
        case "sd":
            return Density.SINGLE;
        case "double":
        case "dd":
            return Density.DOUBLE;
        default:
            throw new ToolError("Invalid --density \"" + densityText + "\": use single or double");
    }
}

/**
 * Parse the --model option.
 *
 * @param options the command's options.
 * @return the model, or undefined if the option wasn't given.
 * @throws ToolError if the value isn't 1, 3, or 4.
 */
export function parseModelOption(options: DiskOptionValues): 1 | 3 | 4 | undefined {
    const modelText = options.getString("--model");
    if (modelText === undefined) {
        return undefined;
    }
    if (modelText !== "1" && modelText !== "3" && modelText !== "4") {
        throw new ToolError("Invalid --model \"" + modelText + "\": use 1, 3, or 4");
    }
    return Number(modelText) as 1 | 3 | 4;
}

/**
 * Find a command by name or alias, ignoring case.
 *
 * @param name the name as typed.
 * @param commandSpecs all known commands.
 * @returns the matching spec, or undefined.
 */
export function findDiskCommandSpec(name: string, commandSpecs: DiskCommandSpec[]): DiskCommandSpec | undefined {
    const lower = name.toLowerCase();
    return commandSpecs.find(spec => spec.name.toLowerCase() === lower ||
        spec.aliases.some(alias => alias.toLowerCase() === lower));
}

/**
 * Parse the words of a single command (its name first, with no ":" in them) with Commander.
 *
 * @param words the words of the command, which is not empty.
 * @param commandSpecs all known commands.
 * @returns the parsed command.
 * @throws ToolError for unknown commands or options, or the wrong number of arguments.
 */
function parseOneCommand(words: string[], commandSpecs: DiskCommandSpec[]): ParsedDiskCommand {
    const name = words[0];
    const spec = findDiskCommandSpec(name, commandSpecs);
    if (spec === undefined) {
        throw new ToolError("Unknown command \"" + name + "\"");
    }

    const options = new DiskOptionValues();
    const command = makeDiskCommand(spec, options);
    try {
        command.parse(words.slice(1), { from: "user" });
    } catch (e) {
        throw commanderErrorToToolError(e, spec.name);
    }

    return { spec, name, args: command.args, options };
}

/**
 * Take the options for the whole run off the front of the words, with Commander.
 *
 * @param words the words, which start with the global options (if any) and then the first command.
 * @param globalOptionSpecs the options accepted.
 * @returns the options given, and the words after them.
 * @throws ToolError for an unknown option or one with no value.
 */
function parseGlobalOptions(words: string[], globalOptionSpecs: DiskOptionSpec[]):
    { globalOptions: DiskOptionValues, rest: string[] } {

    const globalOptions = new DiskOptionValues();
    const command = makeDiskOptionParser(globalOptionSpecs, globalOptions);
    try {
        command.parse(words, { from: "user" });
    } catch (e) {
        throw commanderErrorToToolError(e, undefined);
    }

    return { globalOptions, rest: command.args };
}

/**
 * Parse the words of a "disk" invocation that follow the disk image.
 *
 * The grammar is: optional global options, then zero or more commands separated by a
 * lone ":" word (like BASIC's statement separator). A ":" inside a word, such as
 * "HELLO/BAS:1", is not a separator. Command names and aliases are case-insensitive.
 *
 * Each command's words are parsed by Commander, with the options and arguments in the command's spec.
 * Options may appear before, between, or after a command's arguments, in the forms
 * "--name=value", "--name value", and "-o value". A word of just "-" is an argument. A lone "--"
 * ends option parsing for the rest of that command, so later words are arguments even if they start
 * with a dash. A ":" after "--" still separates commands, since a TRSDOS file can't be named ":"
 * and it keeps scripts predictable.
 *
 * Empty commands, as in ": :" or a ":" at either end, are skipped. Having no commands at all
 * is valid and gives an empty command list (callers can treat that as a request for an
 * interactive shell).
 *
 * @param words the words following the disk image.
 * @param globalOptionSpecs the options accepted before the first command.
 * @param commandSpecs the known commands.
 * @returns the parsed command line.
 * @throws ToolError for any syntax error, with a message suitable for the user.
 */
export function parseDiskCommandLine(words: string[], globalOptionSpecs: DiskOptionSpec[],
                                     commandSpecs: DiskCommandSpec[]): ParsedDiskCommandLine {

    // Global options come first, up to the first word that isn't an option.
    const { globalOptions, rest } = parseGlobalOptions(words, globalOptionSpecs);

    // Split the rest into commands at lone colons.
    const groups: string[][] = [];
    if (rest.length > 0) {
        let group: string[] = [];
        for (const word of rest) {
            if (word === COMMAND_SEPARATOR) {
                groups.push(group);
                group = [];
            } else {
                group.push(word);
            }
        }
        groups.push(group);
    }

    // Empty commands (": :", or a ":" at either end) are skipped.
    const commands = groups
        .filter(group => group.length > 0)
        .map(group => parseOneCommand(group, commandSpecs));

    return { globalOptions, commands };
}

/**
 * Split one line, typed at a shell prompt or read from a script, into words. This works
 * roughly like a POSIX shell, but simpler:
 *
 * - Words are separated by runs of whitespace.
 * - Single and double quotes group text (including spaces) and may be adjacent to other
 *   text, so --auto="BASIC RUN" is the single word --auto=BASIC RUN. An empty pair of
 *   quotes makes an empty word.
 * - Inside double quotes a backslash escapes only a double quote or a backslash (any
 *   other backslash is literal). Inside single quotes everything is literal.
 * - Outside quotes a backslash escapes the next character, so a\ b is the word "a b".
 *   (Backslash is therefore always an escape here; these lines are typed into our own
 *   shell, so Windows paths are not a concern, and should be quoted or use slashes.)
 *   A backslash at the very end of the line is kept literally.
 * - A "#" at the start of a word, outside quotes, starts a comment that runs to the end
 *   of the line. "HELLO#2" is not a comment.
 *
 * Quoting does not protect a ":" from being a command separator: the separation is done
 * later, by parseDiskCommandLine(), on words, and the words no longer remember whether
 * they were quoted. A file can't be named ":" anyway (TRSDOS names can't).
 *
 * @param line the line of text.
 * @returns the words, which is empty for a blank or comment-only line.
 * @throws ToolError if a quote is not closed.
 */
export function splitCommandLine(line: string): string[] {
    const words: string[] = [];
    let current = "";
    // True if we're in a word, even if it's empty so far (as with "").
    let inWord = false;
    let quote: string | undefined = undefined;

    for (let i = 0; i < line.length; i++) {
        const c = line[i];

        if (quote === "'") {
            if (c === "'") {
                quote = undefined;
            } else {
                current += c;
            }
        } else if (quote === "\"") {
            if (c === "\"") {
                quote = undefined;
            } else if (c === "\\" && i + 1 < line.length && (line[i + 1] === "\"" || line[i + 1] === "\\")) {
                i++;
                current += line[i];
            } else {
                current += c;
            }
        } else if (c === "'" || c === "\"") {
            quote = c;
            inWord = true;
        } else if (c === "\\") {
            inWord = true;
            if (i + 1 < line.length) {
                i++;
                current += line[i];
            } else {
                current += c;
            }
        } else if (c === " " || c === "\t" || c === "\r" || c === "\n") {
            if (inWord) {
                words.push(current);
                current = "";
                inWord = false;
            }
        } else if (c === "#" && !inWord) {
            // Comment to the end of the line.
            break;
        } else {
            current += c;
            inWord = true;
        }
    }

    if (quote !== undefined) {
        throw new ToolError("Unterminated " + (quote === "'" ? "single" : "double") + " quote");
    }
    if (inWord) {
        words.push(current);
    }

    return words;
}
