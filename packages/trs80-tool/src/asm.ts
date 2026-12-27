import * as fs from "fs";
import * as path from "path";
import {colors} from "./colors.js";
import {pluralizeWithCount, ToolError, writeOutputFile} from "./utils.js";
import {Z80_KNOWN_LABELS, toHex, toHexLong, toHexWord } from "z80-base";
import { asmToCmdBinary, asmToIntelHex, asmToRawBinary, asmToSystemBinary } from "trs80-asm";
import {Asm, FileSystem, MNEMONIC_VALUES, SymbolType} from "z80-asm";
import {DEFAULT_SAMPLE_RATE, binaryAsCasFile, casAsAudio, writeWavFile } from "trs80-cassette";
import {CassetteSpeed, TRS80_MODEL_III_BASIC_TOKENS_KNOWN_LABELS, TRS80_MODEL_III_KNOWN_LABELS, decodeEdtasmFile,
    decodeZeusFile, isZeusSource, withoutGzipSuffix } from "trs80-base";
import {ModelType, modelTypeAsmConstants} from "trs80-emulator";
import {assertNever} from "z80-base";

const TIME_ASM = false;

/**
 * Node fs implementation of FileSystem.
 */
class FileSystemImpl implements FileSystem {
    readBinaryFile(pathname: string): Uint8Array | undefined {
        try {
            return fs.readFileSync(pathname);
        } catch (e) {
            return undefined;
        }
    }

    readDirectory(pathname: string): string[] | undefined {
        try {
            return fs.readdirSync(pathname);
        } catch (e) {
            return undefined;
        }
    }

    /**
     * Read a source file as lines. Besides plain text, this reads what a TRS-80 saves: text whose lines end
     * in a bare CR, EDTASM's format, with its header and line numbers removed, and Zeus's, with its keywords spelled out.
     */
    readTextFile(pathname: string): string[] | undefined {
        let binary: Uint8Array;
        try {
            binary = fs.readFileSync(pathname);
        } catch (e) {
            return undefined;
        }
        const {lines, error} = sourceLines(binary);
        if (error !== undefined) {
            console.log(colors.warning("Warning: " + pathname + " is a damaged EDTASM file (" + error +
                "), so the lines from there on may be wrong"));
        }
        return lines;
    }
}

/**
 * The lines of a source file: an EDTASM file's lines without its header or line numbers, a Zeus file's lines with
 * their keywords spelled out (Zeus saves them as one-byte codes), or else the file as UTF-8
 * text, whose lines may end in LF, CRLF, or the TRS-80's bare CR. A text file saved on a TRS-80 ends at its
 * first 1Ah byte (anything after that is left over from an older version of the file), so reading stops
 * there. The bytes are decoded as UTF-8, or if they aren't valid UTF-8 (the TRS-80 has graphics characters
 * in 80h to FFh), one byte per character, so that byte B becomes the character with code B. The error is
 * the EDTASM decoder's, for a damaged file, which is read as far as it goes.
 */
export function sourceLines(binary: Uint8Array): { lines: string[], error: string | undefined } {
    const edtasmFile = decodeEdtasmFile(binary);
    if (edtasmFile !== undefined) {
        return { lines: edtasmFile.asSourceLines(), error: edtasmFile.error };
    }
    const zeusFile = decodeZeusFile(binary);
    if (zeusFile !== undefined) {
        return { lines: zeusFile.asSourceLines(), error: undefined };
    }
    const endIndex = binary.indexOf(0x1A);
    const text = endIndex === -1 ? binary : binary.subarray(0, endIndex);
    let decoded: string;
    try {
        decoded = new TextDecoder("utf-8", {fatal: true}).decode(text);
    } catch (e) {
        // Not UTF-8, so one byte per character (Latin-1).
        decoded = Buffer.from(text).toString("latin1");
    }
    return { lines: decoded.split(/\r\n|\r|\n/), error: undefined };
}

/**
 * Whether the file was saved by EDTASM or a relative, in its format, or by Zeus, which evaluates expressions
 * as EDTASM does (strictly left to right, with "<" shifting and "!" an or), so that it should be assembled
 * in EDTASM mode. False if it can't be read.
 */
export function isEdtasmFile(pathname: string): boolean {
    let binary: Uint8Array;
    try {
        binary = fs.readFileSync(pathname);
    } catch (e) {
        return false;
    }
    return decodeEdtasmFile(binary) !== undefined || isZeusSource(binary);
}

/**
 * Create an assembler for the given model, with the predefined labels and constants for that model.
 *
 * @param modelType the target model.
 * @param edtasm whether to read the source as EDTASM's.
 */
function createAsm(modelType: ModelType, edtasm: boolean): Asm {
    const asm = new Asm(new FileSystemImpl(), {edtasm});
    asm.addKnownLabels(Z80_KNOWN_LABELS);
    for (const {name, value} of modelTypeAsmConstants(modelType)) {
        asm.addConstant(name, value);
    }
    switch (modelType) {
        case ModelType.MODEL1:
            // The known labels we have are Model III ROM addresses, which are wrong for the Model I.
            break;

        case ModelType.MODEL3:
        case ModelType.MODEL4:
            asm.addKnownLabels(TRS80_MODEL_III_KNOWN_LABELS);
            asm.addKnownLabels(TRS80_MODEL_III_BASIC_TOKENS_KNOWN_LABELS);
            break;

        default:
            assertNever(modelType);
    }
    return asm;
}

/**
 * A symbol's value in hex for the symbol table: four digits, or eight if it doesn't fit in 16 bits. A negative
 * value is in two's complement, so that -1 is FFFF, as it is when stored in a word.
 */
function symbolValueToHex(value: number): string {
    return value >= -0x8000 && value <= 0xFFFF ? toHexWord(value & 0xFFFF) : toHexLong(value);
}

/**
 * The lines of the symbol table at the end of a listing, with a heading, or none if there are no symbols.
 * Each line has a symbol's name, "=" if it's a constant or variable instead of a label, its value in hex and
 * decimal, and notes. They're sorted by name, since the listing itself is in address order.
 *
 * The symbols are the global ones that the program defines, the predefined ones that it uses, and the ones it
 * uses that aren't defined. Those inside a #local are left out: most are branch targets, like "loop", that mean
 * nothing without the code around them.
 *
 * @param asm the assembler, after it has assembled the program.
 */
export function symbolTableLines(asm: Asm): string[] {
    const rows: { name: string, separator: string, hex: string, decimal: string, notes: string }[] = [];

    const symbols = [...asm.scopes[0].symbols.values()]
        .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const symbol of symbols) {
        const isDefined = symbol.definitions.length > 0;
        const isPredefined = isDefined && symbol.definitions.every(definition => definition.assembledLine === undefined);
        const isUsed = symbol.references.length > 0;

        if (!isDefined) {
            // A mnemonic used as a value, as in "dw ldir", isn't a symbol.
            if (!MNEMONIC_VALUES.has(symbol.name)) {
                rows.push({name: symbol.originalSpelling, separator: " ", hex: "", decimal: "", notes: "undefined"});
            }
        } else if (isUsed || !isPredefined) {
            rows.push({
                name: symbol.originalSpelling,
                separator: symbol.type === SymbolType.CONSTANT ? "=" : " ",
                hex: symbolValueToHex(symbol.value),
                decimal: symbol.value.toString(),
                notes: isPredefined ? "predefined" : isUsed ? "" : "unused",
            });
        }
    }
    if (rows.length === 0) {
        return [];
    }

    const nameWidth = Math.max(...rows.map(row => row.name.length));
    const hexWidth = Math.max(...rows.map(row => row.hex.length));
    const decimalWidth = Math.max(...rows.map(row => row.decimal.length));
    return [
        "Symbols:",
        "",
        ...rows.map(row => [
            row.name.padEnd(nameWidth) + " " + row.separator + " " + row.hex.padStart(hexWidth),
            row.decimal.padStart(decimalWidth),
            row.notes,
        ].join("  ").trimEnd()),
    ];
}

/**
 * Handle the "asm" command.
 *
 * @param edtasm whether to read the source as EDTASM's. It's also read that way if the file was saved by
 * EDTASM or by Zeus.
 */
export function asm(srcPathname: string, outPathname: string, speed: CassetteSpeed, lstPathname: string | undefined,
                    modelType: ModelType, edtasm: boolean): void {
    const { name } = path.parse(srcPathname);
    edtasm ||= isEdtasmFile(srcPathname);

    if (TIME_ASM) {
        for (let round = 0; round < 3; round++) {
            const COUNT = 100;
            const before = Date.now();
            for (let i = 0; i < COUNT; i++) {
                const asm = createAsm(modelType, edtasm);
                const sourceFile = asm.assembleFile(srcPathname);
            }
            const after = Date.now();
            console.log("Average time for round", round, "is", Math.round((after - before)/COUNT), "ms");
        }
    }

    // Assemble program.
    const asm = createAsm(modelType, edtasm);
    const sourceFile = asm.assembleFile(srcPathname);
    if (sourceFile === undefined) {
        console.log("Cannot read file " + srcPathname);
        return;
    }

    // Generate listing.
    if (lstPathname !== undefined) {
        // Collect the listing, since a name ending in ".gz" is written compressed, all at once.
        const lstLines: string[] = [];

        for (const line of asm.assembledLines) {
            // Skip lines that "nolist" hides, but never an error.
            if (!line.listed && line.error === undefined) {
                continue;
            }
            if (line.binary.length !== 0) {
                // Show four bytes at a time.
                let displayAddress = line.address;
                for (let i = 0; i < line.binary.length; i += 4) {
                    let result = toHex(displayAddress, 4) + ":";
                    for (let j = 0; j < 4 && i + j < line.binary.length; j++) {
                        result += " " + toHex(line.binary[i + j], 2);
                        displayAddress++;
                    }
                    if (i === 0) {
                        result = result.padEnd(24, " ") + line.line;
                    }
                    lstLines.push(result + "\n");
                }
            } else {
                lstLines.push(" ".repeat(24) + line.line + "\n");
            }
            if (line.error !== undefined) {
                lstLines.push("error: " + line.error + "\n");
            }
        }

        const symbolLines = symbolTableLines(asm);
        if (symbolLines.length > 0) {
            lstLines.push("\n", ...symbolLines.map(line => line + "\n"));
        }

        writeOutputFile(lstPathname, Buffer.from(lstLines.join("")));
    }

    // Show errors.
    let errorCount = 0;
    for (const line of asm.assembledLines) {
        if (line.error !== undefined) {
            console.log(colors.muted(line.line));
            console.log(colors.error("error: " + line.error));
            console.log();
            errorCount += 1;
        }
    }

    // Don't generate output if we have errors.
    if (errorCount !== 0) {
        throw new ToolError(pluralizeWithCount(errorCount, "error"));
    }

    // Guess the entry point if necessary.
    const { entryPoint, guessed } = asm.getEntryPoint();
    if (entryPoint === undefined) {
        throw new ToolError("No entry point specified");
    }

    if (guessed) {
        console.log("Warning: No entry point specified, guessing 0x" + toHexWord(entryPoint));
    }

    // Generate output.
    let binary: Uint8Array;
    const extension = path.parse(withoutGzipSuffix(outPathname)).ext.toUpperCase();
    switch (extension) {
        case ".CMD": {
            // Convert to CMD file.
            binary = asmToCmdBinary(name, entryPoint, asm);
            break;
        }

        case ".3BN":
        case ".CAS":
        case ".WAV": {
            // Convert to 3BN file.
            binary = asmToSystemBinary(name, entryPoint, asm);

            if (extension === ".CAS" || extension === ".WAV") {
                // Convert to CAS.
                binary = binaryAsCasFile(binary, speed);

                if (extension === ".WAV") {
                    // Convert to WAV.
                    const audio = casAsAudio(binary, speed, DEFAULT_SAMPLE_RATE);
                    binary = writeWavFile(audio, DEFAULT_SAMPLE_RATE);
                }
            }
            break;
        }

        case ".BIN":
            binary = asmToRawBinary(undefined, asm);
            break;

        case ".HEX": {
            const lines = asmToIntelHex(asm);
            const text = lines.join("\n") + "\n";
            binary = Buffer.from(text, "ascii");
            break;
        }

        default:
            console.log("Unknown output type: " + outPathname);
            return;
    }

    // Write output.
    writeOutputFile(outPathname, binary);
}
