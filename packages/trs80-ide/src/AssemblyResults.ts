
import {EditorState} from "@codemirror/state";
import {Asm, AssembledLine, SourceFile, SymbolAppearance, SymbolInfo, SymbolType} from "z80-asm";
import {ScreenshotSection} from "./ScreenshotSection";
import {SymbolHit} from "./SymbolHit";

// Error is required.
export type ErrorAssembledLine = AssembledLine & { rolledUpError: string };

/**
 * Wrap various statistics about the assembled program.
 */
export interface AssemblyStats {
    codeSize: number;
    dataSize: number;
    totalSize: number;
    // Bytes that land in ROM (below the model's ROM size).
    romBytes: number;
}

/**
 * The T-states of a line of the edited file: its instruction, or everything it expands to.
 */
export interface LineTiming {
    // With every jump taken and every repeat repeating.
    taken: number;
    // With no jump taken and no repeat repeating. The running total adds this one.
    notTaken: number;
}

/**
 * Everything we know about the assembled code.
 */
export class AssemblyResults {
    public readonly asm: Asm;
    public readonly sourceFile: SourceFile;
    public readonly screenshotSections: ScreenshotSection[];
    // Size of the ROM of the machine we assembled for, in bytes.
    public readonly romSize: number;
    // Map from 1-based line number to assembled line.
    public readonly lineMap = new Map<number, AssembledLine>();
    public readonly errorLines: ErrorAssembledLine[];
    public readonly errorLineNumbers: number[]; // 1-based.
    // Map from 1-based line number to timing (clocks since most recent loop).
    public readonly timingMap = new Map<number, number>();
    // Map from 1-based line number to the line's own time, including what a macro call
    // or #include expands to.
    public readonly lineTimingMap = new Map<number, LineTiming>();
    // From 16-bit address to 1-based line number.
    public readonly addressToLineMap = new Map<number, number>();
    // From value to list of symbols with that value.
    public readonly valueToSymbols = new Map<number, SymbolInfo[]>();
    // All variable symbol references (not jump/code references).
    public readonly variableReferences: SymbolAppearance[] = [];
    // All variable symbol definitions (not jump/code references).
    public readonly variableDefinitions: SymbolAppearance[] = [];

    constructor(asm: Asm, sourceFile: SourceFile, screenshotSections: ScreenshotSection[], romSize: number) {
        this.asm = asm;
        this.sourceFile = sourceFile;
        this.screenshotSections = screenshotSections;
        this.romSize = romSize;

        // Gather all errors.
        const errorLines: ErrorAssembledLine[] = [];
        const errorLineNumbers: number[] = []; // 1-based.
        for (const line of sourceFile.assembledLines) {
            if (line.lineNumber !== undefined) {
                this.lineMap.set(line.lineNumber + 1, line);
            }

            if (line.lineNumber !== undefined && line.rolledUpBinary.length > 0) {
                this.addressToLineMap.set(line.address, line.lineNumber + 1);
            }

            if (line.rolledUpError !== undefined) {
                // Too bad TS can't detect this narrowing.
                errorLines.push(line as ErrorAssembledLine);

                if (line.lineNumber !== undefined) {
                    errorLineNumbers.push(line.lineNumber + 1);
                }
            }


            // Append to list of all appearances.
            for (const ref of line.symbolsReferenced) {
                switch (ref.symbol.type) {
                    case SymbolType.UNKNOWN:
                    case SymbolType.CODE:
                    default:
                        // Skip it.
                        break;

                    case SymbolType.BYTE:
                    case SymbolType.WORD:
                    case SymbolType.ARRAY:
                        this.variableReferences.push(ref);
                        break;
                }
            }

            // Append to list of all definitions.
            for (const ref of line.symbolsDefined) {
                switch (ref.symbol.type) {
                    case SymbolType.UNKNOWN:
                    case SymbolType.CODE:
                    default:
                        // Skip it.
                        break;

                    case SymbolType.BYTE:
                    case SymbolType.WORD:
                    case SymbolType.ARRAY:
                        this.variableDefinitions.push(ref);
                        break;
                }
            }
        }

        this.computeTiming();

        // Make symbol map.
        for (const symbol of asm.symbols) {
            let symbols = this.valueToSymbols.get(symbol.value);
            if (symbols === undefined) {
                symbols = [];
                this.valueToSymbols.set(symbol.value, symbols);
            }
            symbols.push(symbol);
        }

        this.errorLines = errorLines;
        this.errorLineNumbers = errorLineNumbers;
    }

    /**
     * Fill the timing maps. Every instruction counts toward the line of the edited file that it
     * comes from: itself, or the macro call or #include line that it was expanded from. The
     * listing has the lines in order, with expanded and included lines right after the line
     * they came from.
     */
    private computeTiming(): void {
        const mainFileInfo = this.sourceFile.fileInfo;
        let timing = 0;
        let mainLine: AssembledLine | undefined = undefined;
        for (const line of this.asm.assembledLines) {
            const isMainLine = line.fileInfo === mainFileInfo && line.expandedFrom === undefined;
            if (isMainLine) {
                mainLine = line;
                // Restart timing if there's a label, assume it's a loop.
                if (line.symbolsDefined.length > 0) {
                    timing = 0;
                }
            }
            const clr = line.variant?.clr;
            if (clr !== undefined && mainLine !== undefined && mainLine.lineNumber !== undefined) {
                const lineNumber = mainLine.lineNumber + 1;
                timing += clr.without_jump_clock_count;
                this.timingMap.set(lineNumber, timing);
                const lineTiming = this.lineTimingMap.get(lineNumber) ?? {taken: 0, notTaken: 0};
                lineTiming.taken += clr.with_jump_clock_count;
                lineTiming.notTaken += clr.without_jump_clock_count;
                this.lineTimingMap.set(lineNumber, lineTiming);
            }
        }
    }

    // Whether the line containing pos sits between #insert/#endinsert markers.
    public isInsertLine(state: EditorState, pos: number): boolean {
        return this.lineMap.get(state.doc.lineAt(pos).number)?.insideInsert ?? false;
    }

    // Find symbol usage at a location, or undefined if we're not on a symbol.
    public findSymbolAt(lineNumber: number, column: number): SymbolHit | undefined {
        const assembledLine = this.sourceFile.assembledLines[lineNumber];

        // See if we're at a definition.
        for (const appearance of assembledLine.symbolsDefined) {
            if (appearance.matches(column)) {
                return new SymbolHit(appearance.symbol, true, appearance.index);
            }
        }

        // See if we're at a use.
        for (const appearance of assembledLine.symbolsReferenced) {
            if (appearance.matches(column)) {
                return new SymbolHit(appearance.symbol, false, appearance.index);
            }
        }

        return undefined;
    }

    /**
     * Compute various statistics about the assembled program.
     *
     * @param lineFilter determine which lines to count, or undefined for all.
     */
    public getStats(lineFilter?: (line: AssembledLine) => boolean): AssemblyStats {
        const stats: AssemblyStats = {
            codeSize: 0,
            dataSize: 0,
            totalSize: 0,
            romBytes: 0,
        };

        for (const line of this.asm.assembledLines) {
            if (lineFilter === undefined || lineFilter(line)) {
                const size = line.binary.length;
                if (line.isData()) {
                    stats.dataSize += size;
                } else {
                    stats.codeSize += size;
                }
                stats.totalSize += size;
                stats.romBytes += Math.max(0, Math.min(size, this.romSize - line.address));
            }
        }

        return stats;
    }

    // Whether these two assembly results are the same.
    public equals(other: AssemblyResults): boolean {
        // Not clear what to compare here. Do the simple thing and compare
        // all assembled lines, since that's what ends up in memory, and
        // entry point, but maybe other things matter too.
        if (this.asm.entryPoint !== other.asm.entryPoint) {
            return false;
        }

        const lines1 = this.asm.assembledLines;
        const lines2 = other.asm.assembledLines;

        let i1 = 0;
        let i2 = 0;

        while (true) {
            // It's nice to ignore blank lines, so that we can add comments without
            // restarting everything.
            while (i1 < lines1.length && lines1[i1].binary.length === 0) i1 += 1;
            while (i2 < lines2.length && lines2[i2].binary.length === 0) i2 += 1;

            if (i1 === lines1.length && i2 === lines2.length) {
                // Reached end on both.
                return true;
            }
            if (i1 === lines1.length || i2 === lines2.length) {
                // Reached end on one, the other has extra lines.
                return false;
            }

            // Compare contents of lines.
            if (!lines1[i1].equals(lines2[i2])) {
                return false;
            }

            i1 += 1;
            i2 += 1;
        }
    }
}
