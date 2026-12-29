import fs from "fs";
import {Command, Option, program} from "commander";
import {version} from "./version.js";
import {HexFormat} from "z80-disasm";
import {colors, honorNoColor, setColorLevel} from "./colors.js";
import {HELP_OUTPUT_COLORS, HELP_STYLE} from "./helpStyle.js";
import {BasicLevel, basicLevelFromString, Config, getDefaultRamSize, ModelType, modelTypeFromString,} from "trs80-emulator";
import {dir} from "./dir.js";
import {info} from "./info.js";
import {convert} from "./convert.js";
import {checkRawOption, parseLineEndingOptions, parseTextOptions} from "./hostText.js";
import {text} from "./text.js";
import {extract, extractJson, makeExtractDeletedOptions} from "./extract.js";
import {sectors, sectorsJson} from "./sectors.js";
import {hexdump} from "./hexdump.js";
import {asm} from "./asm.js";
import {disasm} from "./disasm.js";
import {run} from "./run.js";
import {repl} from "./repl.js";
import {mcp} from "./mcp.js";
import {BUILD_DATE, BUILD_GIT_HASH} from "./build.js";
import {disk} from "./disk/disk.js";
import {DISK_COMMANDS, DISK_GLOBAL_OPTIONS} from "./disk/DiskCommands.js";
import {HELP_JSON_OPTION, makeHelpJson} from "./helpJson.js";
import {printJson} from "./json.js";
import {diskOverviewSections, renderHelpSections} from "./disk/DiskHelp.js";
import {LogLevel, LogSink, MAIN_SINK, MODULE_NAME_TO_LOGGER} from "z80-logger";
import { CassetteSpeed, type CpmVerifiedLayout } from "trs80-base";
import {cpmFormatNameMissingError, resolveCpmFormat} from "trs80-disk";
import {
    EXIT_CODES_HELP, expandInputPattern, expandInputPatterns, ToolError, toolErrorExitCode, wordsAfterSubcommand,
    wrapMessage,
} from "./utils.js";
import {PagerClosedError, pagerYield, startPager, stopPager} from "./pager.js";

/**
 * The program-level options that take a value, which the disk command must skip to find its words.
 */
const PROGRAM_OPTIONS_WITH_VALUES = ["--color", "--trace", "--log-file"];

const HELP_TEXT = `
A file name ending in .gz is read decompressed and written compressed, whatever the kind of file
(game.dmk.gz, hello.cmd.gz). The name decides, not the contents. .zip isn't supported.

${EXIT_CODES_HELP}

See this page for full documentation: https://my-trs-80.com/tool
`

/**
 * Sink that writes colored text to the console.
 */
const COLORED_SINK = (level: LogLevel, message: string): void => {
    switch (level) {
        case LogLevel.TRACE:
            console.log(colors.muted(message));
            break;

        case LogLevel.INFO:
            console.log(colors.info(message));
            break;

        case LogLevel.WARN:
            console.log(colors.warning(message));
            break;
    }
};

/**
 * The CP/M layout that the user named with --cpm-format.
 *
 * @param name the option's value: a name, true if the option was given without one, or undefined if it wasn't
 * given.
 * @throws ToolError if it isn't a preset, or there's no name, listing the names.
 */
function parseCpmFormatOption(name: string | true | undefined): CpmVerifiedLayout | undefined {
    if (name === true) {
        throw cpmFormatNameMissingError("");
    }
    return name === undefined ? undefined : resolveCpmFormat(name);
}

/**
 * Make a log sink that writes to a file.
 */
function makeFileLogSink(pathname: string): LogSink {
    const fd = fs.openSync(pathname, "w");

    return (level: LogLevel, message: string): void => {
        const now = new Date();
        const hour = now.getHours().toString().padStart(2, "0");
        const minute = now.getMinutes().toString().padStart(2, "0");
        const second = now.getSeconds().toString().padStart(2, "0");
        const millisecond = now.getMilliseconds().toString().padStart(3, "0");
        const timestamp = `${hour}:${minute}:${second}.${millisecond}`;

        let label: string;
        switch (level) {
            case LogLevel.TRACE:
                label = "TRACE";
                break;

            case LogLevel.INFO:
                label = "INFO";
                break;

            case LogLevel.WARN:
                label = "WARN";
                break;
        }
        label = label.padEnd(5, " ");

        fs.writeSync(fd, `${timestamp} ${label} ${message}\n`);
    };
}

/**
 * Wrap a command's action so that its output goes to a pager, unless the user
 * turned that off with --no-pager. See pager.ts.
 */
function paged<T extends any[]>(action: (...args: T) => void | Promise<void>): (...args: T) => Promise<void> {
    return async (...args: T) => {
        if (program.opts().pager) {
            startPager();
        }
        await action(...args);
    };
}

/**
 * Parse a baud rate string into a speed.
 */
function parseBaud(baudString: string | undefined): CassetteSpeed | undefined {
    if (baudString === undefined) {
        return undefined;
    }
    const baud = parseInt(baudString);
    const speed = CassetteSpeed.fromNominalBaud(baud);
    if (speed === undefined) {
        throw new ToolError("Baud rate must be 250, 500, or 1500: " + baud);
    }

    return speed;
}

async function main(): Promise<void> {
    honorNoColor();

    MAIN_SINK.delegatedSinks.splice(0);
    // Important that this is first, we might replace it in the run() command. Don't use
    // a batching sink for the terminal, since it won't have a chance to flush its last line.
    MAIN_SINK.delegatedSinks.push(COLORED_SINK);

    const fullVersion = version + " (git " + BUILD_GIT_HASH.substring(0, 7) +
        ", built " + new Date(BUILD_DATE * 1000).toLocaleDateString() + ")";
    program
        .storeOptionsAsProperties(false)
        // Set before adding commands, since they inherit these.
        .configureHelp(HELP_STYLE)
        .configureOutput(HELP_OUTPUT_COLORS)
        .name("trs80-tool")
        .addHelpText("after", HELP_TEXT)
        .version(fullVersion)
        .addOption(new Option("--color <color>", "color output")
            .choices(["off", "16", "256", "16m", "auto"])
            .default("auto")
            .argParser(setColorLevel))
        .addOption(new Option("--trace <module>", "show trace logs for module")
            .choices(Object.keys(MODULE_NAME_TO_LOGGER).sort())
            .argParser(moduleName => {
                const moduleLogger = MODULE_NAME_TO_LOGGER[moduleName];
                if (moduleLogger === undefined) {
                    throw new ToolError("Unknown logger module: " + moduleName);
                }
                moduleLogger.minLevel = LogLevel.TRACE;
            }))
        .addOption(new Option("--log-file <pathname>", "write logs to the specified file")
            .argParser(pathname => {
                MAIN_SINK.delegatedSinks.push(makeFileLogSink(pathname));
            }))
        .option("--no-pager", "don't send output to a pager");
    program
        .command("dir <infiles...>")
        .description("list files in the infiles", {
            infiles: "floppy (JV1, JV3, DMK, DSK, HFE, MFM, IMD, SCP), hard disk (HDV; Xenix or TRSDOS-II as DSK, EMU, or F48), CAS, or WAV file",
        })
        .option("--system", "include system files from floppies and hard disks")
        .option("--cpm-records", "keep CP/M files' whole 128-byte records instead of ending text files at Ctrl-Z")
        .option("--cpm-format [name]", "read a CP/M floppy with this layout, whatever it would be detected as " +
            "(give it alone to list the names)")
        .option("--raw", "show the sizes that \"extract --raw\" writes (--cpm-records)")
        .option("--deleted", "also list deleted files, with whether their data is still there")
        .option("--json", "output one JSON object for all the infiles instead of text")
        .action(paged(async (infiles, options) => {
            await dir(expandInputPatterns(infiles), options.system ?? false,
                (options.cpmRecords ?? false) || (options.raw ?? false), options.json ?? false, parseCpmFormatOption(options.cpmFormat), options.deleted ?? false);
        }));
    program
        .command("info <infiles...>")
        .description("show information about each file", {
            infiles: "any TRS-80 files",
        })
        .option("--verbose", "output more information about each file")
        .option("--cpm-format [name]", "read a CP/M floppy with this layout, whatever it would be detected as " +
            "(give it alone to list the names)")
        .option("--json", "output one JSON object for all the infiles instead of text")
        .addOption(new Option("--report", "output a detailed JSON report, for regression testing").hideHelp())
        .action(paged(async (infiles, options) => {
            await info(expandInputPatterns(infiles), options.verbose ?? false, options.json ?? false,
                options.report ?? false, parseCpmFormatOption(options.cpmFormat));
        }));
    program
        .command("convert <files...>")
        .description("convert one or more infiles to one outfile", {
            files: "one or more infiles (any TRS-80 file), then the outfile (WAV, CAS, CMD, 3BN, BAS, TXT, or ASC file), " +
                "or a floppy image (DMK, JV1, JV3, HFE, or IMD) to convert to another floppy image format, " +
                "or a hi-res screen (HR, HRG, HRX, CHR, or SHR) and a PNG file",
        })
        .option("--baud <baud>", "output baud rate (250, 500, or 1500)")
        .option("--start <address>", "new start address of system program, or \"auto\" to guess")
        .option("--system", "include system files from source floppies and hard disks")
        .option("--cpm-records", "keep CP/M files' whole 128-byte records instead of ending text files at Ctrl-Z")
        .option("--force", "write a floppy image even if its new format can't hold everything on the disk")
        .action((files, options) => {
            const speed = parseBaud(options.baud);
            const start = options.start !== undefined ? options.start === "auto" ? "auto" : parseInt(options.start) : undefined;
            const includeSystemFiles = options.system;
            if (files.length < 2) {
                throw new ToolError("Must specify at least one infile and exactly one outfile");
            }
            const infiles = expandInputPatterns(files.slice(0, files.length - 1));
            const outfile = files[files.length - 1];
            convert(infiles, outfile, speed, start, includeSystemFiles, options.cpmRecords, options.force ?? false);
        });
    program
        .command("text <infile> <outfile>")
        .description("convert the line endings of a text file", {
            infile: "text file, with any line endings",
            outfile: "text file to write, with this computer's line endings (CRLF on Windows, LF elsewhere) " +
                "unless a flag says otherwise",
        })
        .option("--cr", "end lines with CR, as on the TRS-80")
        .option("--crlf", "end lines with CRLF")
        .option("--lf", "end lines with LF")
        .action((infile, outfile, options) => {
            text(expandInputPattern(infile), outfile,
                parseLineEndingOptions(options.cr ?? false, options.crlf ?? false, options.lf ?? false));
        });
    program
        .command("extract <infile> [names...]")
        .description("extract the files in a floppy, hard disk, CAS, or WAV file into a directory", {
            infile: "floppy (JV1, JV3, DMK, DSK, HFE, MFM, IMD, SCP), hard disk (HDV; Xenix or TRSDOS-II as DSK, EMU, or F48), CAS, or WAV file",
            names: "files to extract, which may have wildcards (quote them, as in \"*.bas\"); all files if left out",
        })
        .option("--out-dir <dir>", "directory to write the files to, created if needed (default: the current directory)")
        .option("--system", "include system files from the floppy or hard disk")
        .option("--cpm-records", "keep CP/M files' whole 128-byte records instead of ending text files at Ctrl-Z")
        .option("--ucsd-pascal-raw", "keep UCSD Pascal text files as they are on the disk instead of converting them to host text")
        .option("--raw", "copy every file exactly as it is on the disk, with no conversion (--cpm-records and " +
            "--ucsd-pascal-raw together, on any disk)")
        .option("--text", "write text files with this computer's line endings (CRLF on Windows, LF elsewhere), and " +
            "drop their trailing Ctrl-Z and NUL padding; other files are written as they are")
        .option("--crlf", "with --text, end lines with CRLF")
        .option("--lf", "with --text, end lines with LF")
        .option("--mark-damaged", "add \"[DAMAGED]\" to the name of files with unreadable sectors or other damage")
        .option("--deleted", "extract deleted files whose data is still there, instead of the live files")
        .option("--mark-deleted", "add \"[DELETED]\" to the names of deleted files")
        .option("--include-partial", "also extract deleted files that are partly overwritten or that share space " +
            "with another deleted file, with the overwritten sectors as zeros")
        .option("--lowercase", "write the files with lowercase names")
        .option("--cpm-format [name]", "read a CP/M floppy with this layout, whatever it would be detected as " +
            "(give it alone to list the names)")
        .option("--json", "write one JSON object, with the files' contents in base64, to standard output instead of writing files")
        .action((infile, names, options) => {
            const expandedInfile = expandInputPattern(infile);
            const cpmFormat = parseCpmFormatOption(options.cpmFormat);
            const deletedOptions = makeExtractDeletedOptions(options.deleted ?? false, options.markDeleted ?? false,
                options.includePartial ?? false);
            const raw = options.raw ?? false;
            checkRawOption(raw, options.text ?? false);
            const textLineEnding = parseTextOptions(options.text ?? false, options.crlf ?? false, options.lf ?? false);
            if (options.json) {
                if (options.outDir !== undefined) {
                    throw new ToolError("Leave out --out-dir with --json, which prints to standard output");
                }
                if (options.ucsdPascalRaw) {
                    throw new ToolError("--json can't be used with --ucsd-pascal-raw: the JSON has both versions of text files");
                }
                extractJson(expandedInfile, names, options.system ?? false, (options.cpmRecords ?? false) || raw,
                    textLineEnding, options.markDamaged ?? false, options.lowercase ?? false, cpmFormat, deletedOptions);
            } else {
                extract(expandedInfile, options.outDir ?? ".", names, options.system ?? false,
                    (options.cpmRecords ?? false) || raw, (options.ucsdPascalRaw ?? false) || raw, textLineEnding,
                    options.markDamaged ?? false,
                    options.lowercase ?? false, cpmFormat, deletedOptions);
            }
        });
    program
        .command("disk [image] [words...]")
        .description("operate on one floppy or hard disk image: disk IMAGE [COMMAND ... [: COMMAND ...]]", {
            image: "floppy image (JV1, JV3, DMK, DSK, HFE, MFM, IMD, SCP) or hard disk image (HDV, one partition at a time)",
            words: "commands to run in order, separated by a lone \":\" (try \"dir\"); program options such as " +
                "--color must come before \"disk\"",
        })
        .addHelpText("after", ({command}) => "\n" +
            renderHelpSections(command, diskOverviewSections(DISK_COMMANDS.map(c => c.spec), DISK_GLOBAL_OPTIONS)))
        .helpOption(false)
        .allowUnknownOption()
        .allowExcessArguments()
        .action(async (_image, _words, _options, command: Command) => {
            // Commander eats options it knows anywhere on the line and drops some "--", so ignore its
            // idea of the arguments and take the raw words.
            const words = wordsAfterSubcommand(process.argv.slice(2), "disk", PROGRAM_OPTIONS_WITH_VALUES) ?? [];
            if (words.length === 0 || words[0] === "-h" || words[0] === "--help") {
                command.outputHelp();
            } else if (words[0].startsWith("-")) {
                throw new ToolError("The disk image comes first: trs80-tool disk IMAGE [COMMAND ...]");
            } else {
                await disk([expandInputPattern(words[0]), ...words.slice(1)]);
            }
        });
    program
        .command("sectors <infiles...>")
        .description("show a sector map for each floppy file", {
            infiles: "any TRS-80 floppy files",
        })
        .option("--contents", "show the contents of the sectors")
        .option("--bad", "show only the bad sectors and their files")
        .option("--protection", "list the signs of copy protection instead of the map")
        .option("--json", "output one JSON object for all the infiles instead of text")
        .action(paged(async (infiles, options) => {
            const showProtection = options.protection ?? false;
            if (options.json) {
                sectorsJson(expandInputPatterns(infiles), options.contents ?? false, options.bad ?? false,
                    showProtection);
            } else {
                if (showProtection && (options.contents || options.bad)) {
                    throw new ToolError("--protection lists the signs instead of the sectors, so it can't be " +
                        "combined with --contents or --bad (except with --json)");
                }
                for (const infile of expandInputPatterns(infiles)) {
                    sectors(infile, options.contents ?? false, options.bad ?? false, showProtection);
                    await pagerYield();
                }
            }
        }));
    program
        .command("hexdump <infile>")
        .description("display an annotated hexdump of infile", {
            infile: "any TRS-80 file",
        })
        .option("--no-collapse", "show every line, instead of collapsing identical ones")
        .action(paged((infile, options) => {
            hexdump(expandInputPattern(infile), options.collapse);
        }));
    program
        .command("asm <infile> <outfile>")
        .description("assemble a program", {
            infile: "ASM file",
            outfile: "CMD, 3BN, CAS, WAV, BIN, or HEX file",
        })
        .option("--baud <baud>", "baud rate for CAS and WAV files (250, 500, or 1500), defaults to 500")
        .option("--listing <filename>", "generate listing file")
        .option("--model <model>", "which model (1, 3, or 4), defaults to 3")
        .option("--edtasm", "read the source as EDTASM's (the default for a file saved by EDTASM or Zeus; see EDTASM mode below)")
        .addHelpText("after", "\nAssembler manual: https://lkesteloot.github.io/trs80/assembler/\n" +
            "EDTASM mode:      https://lkesteloot.github.io/trs80/assembler/#edtasm-mode")
        .action((infile, outfile, options) => {
            const speed = parseBaud(options.baud) ?? CassetteSpeed.LOW;
            const modelName = options.model ?? "3";
            const modelType = modelTypeFromString(modelName);
            if (modelType === undefined) {
                throw new ToolError("Invalid model: " + modelName);
            }
            asm(expandInputPattern(infile), outfile, speed, options.listing, modelType, options.edtasm ?? false);
        });
    program
        .command("disasm <infile>")
        .description("disassemble a program", {
            infile: "CMD, 3BN, ROM, or BIN",
        })
        .option("--listing", "generate a listing instead of assembly language")
        .option('--org <address>', "where to assume the binary is loaded, or to relocate a relocatable module")
        .option("--entry <addresses>", "add entry points of binary (comma-separated)")
        .option("--no-labels", "do not generate labels for jump targets")
        .option("--no-known", "do not use labels for known ROM locations")
        .option("--no-binary", "do not show program binary in listing")
        .option("--upper", "generate upper case output")
        .option("--full", "assume there are only instructions")
        .option("--data-comment", "add comments for each instruction as ASCII")
        .option("--hex-format <format>", "format for hex numbers: c for 0x12, dollar for $12, and h for 12h",
            "c")
        .action(paged((infile, options) => {
            const org = options.org === undefined ? undefined : parseInt(options.org);
            const entryPoints = options.entry !== undefined ? (options.entry as string).split(",").map(x => parseInt(x)) : [];
            const hexFormatString = options.hexFormat as string;
            if (hexFormatString !== "c" && hexFormatString !== "dollar" && hexFormatString !== "h") {
                throw new ToolError("Invalid hex format: " + hexFormatString);
            }
            const hexFormat = hexFormatString === "c" ? HexFormat.C : hexFormatString === "dollar" ? HexFormat.DOLLAR : HexFormat.H;
            disasm(expandInputPattern(infile), options.listing, org, entryPoints, options.labels, options.known, options.binary, hexFormat,
                options.upper, options.full, options.dataComment);
        }));
    program
        .command("mcp")
        .description("run an MCP server on stdio, for driving the emulator from an AI assistant")
        .action(() => {
            mcp();
        });
    program
        .command("run [program]")
        .description("run a TRS-80 emulator", {
            program: "optional program file to run"
        })
        .option("--model <model>", "which model (1, 3, or 4), defaults to 3")
        .option("--level <level>", "which level (1 or 2), defaults to 2")
        .option("--mount <files...>", "cassettes, floppies, or hard disks to mount")
        .option("--writable", "let the emulator write to disks, saving changes to their files")
        .option("--printer <file>", "send printer output to the specified file")
        .action((program, options) => {
            const modelName = options.model ?? "3";
            const levelName = options.level ?? "2";
            const printerPathname = options.printer ?? undefined;

            const modelType = modelTypeFromString(modelName);
            if (modelType === undefined) {
                throw new ToolError("Invalid model: " + modelName);
            }
            const basicLevel = basicLevelFromString(levelName);
            if (basicLevel === undefined) {
                throw new ToolError("Invalid Basic level: " + levelName);
            }

            if (basicLevel === BasicLevel.LEVEL1 && modelType !== ModelType.MODEL1) {
                throw new ToolError("Can only run Level 1 Basic with Model I");
            }

            const config = Config.makeDefault()
                .edit()
                .withModelType(modelType)
                .withBasicLevel(basicLevel)
                .withRamSize(getDefaultRamSize(modelType))
                .build();
            if (!config.isValid()) {
                // Kinda generic!
                throw new ToolError("Invalid model and Basic level configuration");
            }

            run(program === undefined ? undefined : expandInputPattern(program),
                expandInputPatterns(options.mount ?? []), options.writable ?? false, config, printerPathname);
        });
    program
        .command("repl")
        .description("interactive prompt for exploring the Z80")
        .action(() => {
            repl();
        });
    // Commander's own help command, but with --json. It's listed and behaves as Commander's does, so --json
    // isn't a Commander option, which would add "[options]" to the listing; it's read from the raw words.
    program.helpCommand(false);
    program
        .command("help [command]")
        .description("display help for command")
        .addHelpText("after", () => "\n" + wrapMessage("Options:\n  " + HELP_JSON_OPTION.name + "  " +
            HELP_JSON_OPTION.description))
        .helpOption(false)
        .allowUnknownOption()
        .allowExcessArguments()
        .action(() => {
            const words = wordsAfterSubcommand(process.argv.slice(2), "help", PROGRAM_OPTIONS_WITH_VALUES) ?? [];
            const json = words.includes(HELP_JSON_OPTION.name);
            const name = words.find(word => word !== HELP_JSON_OPTION.name);
            if (json) {
                printJson(makeHelpJson(program, name));
            } else if (name === undefined) {
                program.help();
            } else {
                // As Commander's help command does: the command's help, or the program's as an error.
                const command = program.commands.find(c => c.name() === name || c.aliases().includes(name));
                if (command === undefined) {
                    program.help({error: true});
                } else {
                    command.help();
                }
            }
        });

    let error: unknown = undefined;
    try {
        await program.parseAsync();
    } catch (e) {
        if (e instanceof ToolError) {
            console.log(wrapMessage(e.message));
            if (e.details !== undefined) {
                console.log(e.details);
            }
            process.exitCode = toolErrorExitCode(e);
        } else if (!(e instanceof PagerClosedError)) {
            error = e;
        }
    }

    // Wait for the user to quit the pager, if any.
    await stopPager();

    if (error !== undefined) {
        throw error;
    }
}

main();
