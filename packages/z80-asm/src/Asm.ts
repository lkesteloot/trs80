import {assertNever, hi, KnownLabel, lo, toHexWord} from "z80-base";
import {basename, dirname, normalize, parse, resolve} from "./path.js";
import {MNEMONIC_VALUES} from "./MnemonicValues.js";
import {isOpcodeTemplateOperand, mnemonicMap, OpcodeTemplateOperand, OpcodeVariant, opcodeVariantToString} from "z80-inst";
import {isLegalIdentifierCharacter, parseDigit, PositionRequirement, AsmTokenizer, INDEX_HALF_ALIASES, reservedNameKind} from "./AsmTokenizer.js";

// Page title and subtitle, which only matter to a printed listing. They read the rest of the line as
// text, with optional quotes, and do nothing.
const PSEUDO_TITLE = new Set(["title", ".title", "subttl"]);

// Turn the listing on ("list") or off ("nolist").
const PSEUDO_LIST = new Set(["list", "nolist"]);

// The one in PSEUDO_LIST that turns the listing off.
const PSEUDO_NOLIST = new Set(["nolist"]);

// Page layout for a printed listing. They accept any operands and do nothing.
const PSEUDO_PAGE = new Set(["page", "eject", "space"]);

// Which kinds of lines a printed listing shows. They accept any operands and do nothing.
const PSEUDO_LIST_OPTIONS = new Set(["elist", "flist", "glist", "mlist"]);

// Directives for other tools, from zmac. They read the rest of the line as text and do nothing.
const PSEUDO_IGNORED_TEXT = new Set(["pragma", "name", "wsym"]);

// Read a symbol file written by another assembly. Not supported.
const PSEUDO_RSYM = new Set(["rsym"]);

// Force an error (for programmer errors).
const PSEUDO_ERROR = new Set(["error"]);

// Ranges of values that fit in a byte, word, or long, as the union of the signed and unsigned ranges.
const BYTE_MIN = -128;
const BYTE_MAX = 255;
const WORD_MIN = -32768;
const WORD_MAX = 65535;
const THREE_BYTES_MIN = -8388608;
const THREE_BYTES_MAX = 16777215;
const LONG_MIN = -2147483648;
const LONG_MAX = 4294967295;

// Byte-defining pseudo instructions.
// https://k1.spdns.de/Develop/Projects/zasm/Documentation/z54.htm
// https://k1.spdns.de/Develop/Projects/zasm/Documentation/z51.htm
// https://k1.spdns.de/Develop/Projects/zasm/Documentation/z59.htm
// zmac's are at https://48k.ca/zmac.html.
const PSEUDO_DEF_BYTES = new Set(["defb", "db", ".db", "byte", ".byte", "defm", "dm", ".dm", "text", ".text",
    "ascii", ".ascii", ".asciz"]);

// Word-defining pseudo instructions.
// https://k1.spdns.de/Develop/Projects/zasm/Documentation/z52.htm
const PSEUDO_DEF_WORDS = new Set(["defw", "dw", ".dw", "word", ".word"]);

// Long-defining pseudo instructions.
// https://k1.spdns.de/Develop/Projects/zasm/Documentation/z53.htm
const PSEUDO_DEF_LONGS = new Set([".long", "defd", "dword"]);

// Pseudo instructions that define 24-bit values, as in zmac.
const PSEUDO_DEF_THREES = new Set(["def3", "d3"]);

// Instruction to assign a value to a symbol. A "set" with a label and no comma in its
// operands is also "defl" (as in zmac), but it isn't listed here, since it's usually
// the Z80 instruction; see operandsHaveComma().
// https://k1.spdns.de/Develop/Projects/zasm/Documentation/z71.htm
// https://k1.spdns.de/Develop/Projects/zasm/Documentation/z72.htm
const PSEUDO_EQU = new Set(["equ", ".equ", "defl", "aset", "="]);

// The ones in PSEUDO_EQU that define a variable, whose value may change.
const PSEUDO_DEFL = new Set(["defl", "aset", "="]);

// Pseudo instructions that set a variable to the smaller or larger of two values, as in zmac.
const PSEUDO_MINMAX = new Set(["min", "max"]);

// Pseudo instructions that emit a single index-register prefix byte, DD or FD, as in zmac.
const PSEUDO_PFIX = new Set(["pfix", "pfiy"]);

// Org-setting pseudo instructions.
// https://k1.spdns.de/Develop/Projects/zasm/Documentation/z50.htm
const PSEUDO_ORG = new Set(["org", ".org", ".loc"]);

// Alignment pseudo instructions.
// https://k1.spdns.de/Develop/Projects/zasm/Documentation/z57.htm
const PSEUDO_ALIGN = new Set(["align", ".align"]);

// Fill pseudo instructions.
// https://k1.spdns.de/Develop/Projects/zasm/Documentation/z56.htm
const PSEUDO_FILL = new Set(["defs", "ds", ".ds", "block", ".block", ".blkb", "rmem", "data", "dc", "bytes"]);

// The ones in PSEUDO_FILL that also take one string, and set the high bit of its last character.
// zmac's "bytes" is its spelling of "dc".
const PSEUDO_DC = new Set(["dc", "bytes"]);

// Pseudo instructions to start and end macro definitions.
// https://k1.spdns.de/Develop/Projects/zasm/Documentation/z64.htm#A
const PSEUDO_MACRO = new Set(["macro", ".macro"]);
const PSEUDO_ENDM = new Set(["endm", ".endm"]);

// Pseudo instructions for if/else/endif.
const PSEUDO_IF = new Set(["if", "cond"]);
const PSEUDO_ELSE = new Set(["else"]);
const PSEUDO_ENDIF = new Set(["endif", "endc"]);

// "ifdef" is true if its symbol is defined above the line, and "ifndef" if it isn't (zmac).
const PSEUDO_IFDEF = new Set(["ifdef", "ifndef"]);

// Comparisons that open a conditional: "ifeq a,b" is "if a == b", and so on (zmac).
const PSEUDO_IFCMP = new Set(["ifeq", "ifne", "iflt", "ifgt"]);

// An error if its expression is 0, in the later passes (zmac).
const PSEUDO_ASSERT = new Set(["assert"]);

// End file instruction. Followed by optional entry address or label.
const PSEUDO_END = new Set(["end"]);

// Include another source file, without the "#". "*include" and "*get" are only recognized in the
// first column (MRAS spellings), and "maclib" adds ".lib" to the name (from Digital Research's MAC).
const PSEUDO_INCLUDE = new Set(["include", "read", "*include", "*get", "*inc", "maclib"]);

// The ones in PSEUDO_INCLUDE that append ".lib" to the filename.
const PSEUDO_MACLIB = new Set(["maclib"]);

// Include another source file, unless it's already been brought in.
const PSEUDO_IMPORT = new Set(["import"]);

// Insert a binary file, like "#insert" with a filename.
const PSEUDO_INCBIN = new Set(["incbin"]);

// EDAS and MRAS put a copyright notice into the CMD file. A directive only in EDTASM mode, so it isn't
// in PSEUDO_WORDS, which hold the directives of every mode.
const PSEUDO_COM = new Set(["com"]);

// Every directive spelled as a word, to catch one in the first column, where it would be a label,
// and as a macro name.
const PSEUDO_WORDS = new Set([
    PSEUDO_TITLE, PSEUDO_LIST, PSEUDO_PAGE, PSEUDO_LIST_OPTIONS, PSEUDO_IGNORED_TEXT, PSEUDO_RSYM,
    PSEUDO_ERROR, PSEUDO_DEF_BYTES, PSEUDO_DEF_WORDS, PSEUDO_DEF_LONGS, PSEUDO_DEF_THREES, PSEUDO_EQU,
    PSEUDO_MINMAX, PSEUDO_PFIX, PSEUDO_ORG, PSEUDO_ALIGN, PSEUDO_FILL, PSEUDO_MACRO, PSEUDO_ENDM, PSEUDO_IF, PSEUDO_ELSE,
    PSEUDO_ENDIF, PSEUDO_IFDEF, PSEUDO_IFCMP, PSEUDO_ASSERT, PSEUDO_END, PSEUDO_INCLUDE, PSEUDO_IMPORT, PSEUDO_INCBIN,
].flatMap((set) => [...set]).filter((word) => word !== "="));

/**
 * The directive that a word (in lower case) spells, or undefined if it isn't one. As in zmac, a
 * directive can also be written with a leading dot, so ".defb" is "defb".
 */
function directiveName(name: string): string | undefined {
    if (PSEUDO_WORDS.has(name)) {
        return name;
    }
    // Only one dot: "..db" isn't ".db".
    const withoutDot = name.substring(1);
    const isDotted = name.startsWith(".") && !withoutDot.startsWith(".");
    return isDotted && PSEUDO_WORDS.has(withoutDot) ? withoutDot : undefined;
}

/**
 * The operator in an assignment shorthand, such as "+" in "x += 1".
 */
type AssignmentOperator = "+" | "-" | "*" | "/" | "%" | "&" | "|" | "^" | "&&" | "||" | "<<" | ">>";

// The operators that can be followed by "=" in an assignment shorthand, as in zmac.
const ASSIGNMENT_OPERATORS: AssignmentOperator[] = ["+", "-", "*", "/", "%", "&", "|", "^", "&&", "||", "<<", ">>"];

/**
 * An assignment shorthand: "x += expr" (and the other "op=" forms), or "x++" and "x--", which
 * are "x += 1" and "x -= 1".
 */
interface AssignmentShorthand {
    operator: AssignmentOperator;
    // Whether it's "++" or "--", with no expression.
    isIncrement: boolean;
}

// Valid extensions for files in library directories. Use the same list as zasm.
const LIBRARY_EXTS = new Set([".s", ".ass", ".asm"]);

// Possible tags for macro parameters.
// https://k1.spdns.de/Develop/Projects/zasm/Documentation/z65.htm#A
const MACRO_TAGS = ["!", "#", "$", "%", "&", ".", ":", "?", "@", "\\", "^", "_", "|", "~"];

/**
 * An operator of EDTASM mode's strictly left-to-right expressions. "shift" is EDTASM's "<",
 * which shifts left, or right if the count is negative.
 */
type EdtasmOperator = "+" | "-" | "*" | "/" | "%" | "&" | "|" | "^" | "<<" | ">>" | "shift" |
    "==" | "!=" | "<" | "<=" | ">" | ">=";

/**
 * EDTASM mode's binary operators, by how they're written, in lower case. As in zmac's --mras mode,
 * they all have the same precedence, above the unary "~" and "not" and the word operators "and",
 * "or", "xor", and "=" (which have the usual precedence), and are evaluated left to right. "!" is
 * bitwise or. ("gt" is here, though zmac leaves it with the usual precedence, unlike "lt".)
 */
const EDTASM_BINARY_OPERATORS: ReadonlyMap<string, EdtasmOperator> = new Map<string, EdtasmOperator>([
    ["+", "+"], ["-", "-"], ["*", "*"], ["/", "/"],
    ["%", "%"], ["mod", "%"], [".mod.", "%"],
    ["&", "&"], [".and.", "&"],
    ["|", "|"], ["!", "|"], [".or.", "|"],
    ["^", "^"], [".xor.", "^"],
    ["<<", "<<"], ["shl", "<<"], [".shl.", "<<"],
    [">>", ">>"], ["shr", ">>"], [".shr.", ">>"],
    ["<", "shift"],
    ["==", "=="], ["eq", "=="], [".eq.", "=="],
    ["!=", "!="], ["<>", "!="], ["ne", "!="], [".ne.", "!="],
    ["lt", "<"], [".lt.", "<"],
    ["<=", "<="], ["le", "<="], [".le.", "<="],
    [">", ">"], ["gt", ">"], [".gt.", ">"],
    [">=", ">="], ["ge", ">="], [".ge.", ">="],
]);

// Unary operators that are words, which a name can also be.
const WORD_UNARY_OPERATORS = new Set(["not", "low", "lo", "high", "hi", ".not.", ".low.", ".high."]);

// The line that ends a filename-less #insert. Like other directives, it can be indented, and
// its name is case-insensitive.
const ENDINSERT_RE = /^\s*#\s*endinsert\b/i;

// Type of target we can handle.
type Target = "bin" | "rom";

/**
 * The byte that "align" fills with when it's given no fill value, as in zasm: $FF for a ROM,
 * which is what an erased EPROM holds, and 0 otherwise.
 */
function targetDefaultFill(target: Target): number {
    switch (target) {
        case "bin":
            return 0x00;
        case "rom":
            return 0xFF;
        default:
            return assertNever(target);
    }
}

/**
 * The name of the module after this one, for MRAS's "*mod", as zmac counts them: "A", "B", and so
 * on to "Y", then "AA". In EDTASM mode, a "?" in a name stands for it.
 *
 * @param moduleName the current module's name, or undefined before the first "*mod".
 */
function nextModuleName(moduleName: string | undefined): string {
    const chars = (moduleName ?? "").padStart(4, "@").split("");
    for (let i = chars.length - 1; i >= 0; i--) {
        const next = String.fromCharCode(chars[i].charCodeAt(0) + 1);
        if (next < "Z") {
            chars[i] = next;
            break;
        }
        chars[i] = "A";
    }
    return chars.join("").replace(/^@+/, "");
}

/**
 * The host form of a TRS-80 filename, as an MRAS-style "*get" names a file and zmac's --mras mode
 * reads it: "NAME/EXT" becomes "NAME.EXT" (if there's one slash and the extension is three
 * characters or fewer), a name with no extension gets ".ASM" (".asm" if it's in lower case), and a
 * drive number (":1") is dropped. Returns the filename unchanged if none of these apply.
 */
export function trs80Filename(filename: string): string {
    let name = filename.replace(/:\d$/, "");
    const slash = name.indexOf("/");
    if (slash !== -1 && name.indexOf("/", slash + 1) === -1 && name.length - slash - 1 <= 3) {
        name = name.substring(0, slash) + "." + name.substring(slash + 1);
    }
    if (!basename(name).includes(".")) {
        name += name === name.toLowerCase() ? ".asm" : ".ASM";
    }
    return name;
}

/**
 * Documentation about a set of (synonym) directives.
 */
export interface AsmDirectiveDoc {
    // These are all synonyms for the same directive.
    directives: Set<string>;
    description: string;
}

/**
 * Documentation about the assembly directives we support. This is
 * for interactive (IDE) auto-complete.
 */
export function getAsmDirectiveDocs(): AsmDirectiveDoc[] {
    return [
        {
            directives: PSEUDO_TITLE,
            description: "Set the title or subtitle of a printed listing. Accepted and ignored.",
        },
        {
            directives: PSEUDO_LIST,
            description: "Turn the listing on or off.",
        },
        {
            directives: PSEUDO_PAGE,
            description: "Page layout for a printed listing. Accepted and ignored.",
        },
        {
            directives: PSEUDO_LIST_OPTIONS,
            description: "Choose which lines a printed listing shows. Accepted and ignored.",
        },
        {
            directives: PSEUDO_IGNORED_TEXT,
            description: "zmac directives for its other output files. Accepted and ignored.",
        },
        {
            directives: PSEUDO_ERROR,
            description: "Force an error.",
        },
        {
            directives: PSEUDO_DEF_BYTES,
            description: "Define a sequence of bytes, text, or strings.",
        },
        {
            directives: PSEUDO_DEF_WORDS,
            description: "Define a sequence of 16-bit words.",
        },
        {
            directives: PSEUDO_DEF_LONGS,
            description: "Define a sequence of 32-bit longs.",
        },
        {
            directives: PSEUDO_DEF_THREES,
            description: "Define a sequence of 24-bit values.",
        },
        {
            directives: PSEUDO_EQU,
            description: "Assign a value to a symbol.",
        },
        {
            directives: PSEUDO_MINMAX,
            description: "Set a variable to the smaller (min) or larger (max) of two values.",
        },
        {
            directives: PSEUDO_PFIX,
            description: "Emit the index-register prefix byte DD (pfix) or FD (pfiy).",
        },
        {
            directives: PSEUDO_ORG,
            description: "Specify address of next instruction.",
        },
        {
            directives: PSEUDO_ALIGN,
            description: "Add fill bytes until address is multiple of specified value.",
        },
        {
            directives: PSEUDO_FILL,
            description: "Fill memory with repeated bytes.",
        },
        {
            directives: PSEUDO_MACRO,
            description: "Start a macro definition.",
        },
        {
            directives: PSEUDO_ENDM,
            description: "End a macro definition.",
        },
        {
            directives: PSEUDO_IF,
            description: "If conditional.",
        },
        {
            directives: PSEUDO_ELSE,
            description: "Else conditional.",
        },
        {
            directives: PSEUDO_ENDIF,
            description: "End of if conditional.",
        },
        {
            directives: PSEUDO_IFDEF,
            description: "If a symbol is defined above (ifdef) or not (ifndef).",
        },
        {
            directives: PSEUDO_IFCMP,
            description: "If two values are equal (ifeq), unequal (ifne), less (iflt), or greater (ifgt).",
        },
        {
            directives: PSEUDO_ASSERT,
            description: "Make it an error if an expression is 0.",
        },
        {
            directives: PSEUDO_END,
            description: "End of file, optionally followed by entry address or label.",
        },
        {
            directives: new Set(["#target"]),
            description: "Specify whether targeting bin or rom.",
        },
        {
            directives: new Set(["#code"]),
            description: "Start a new code segment.",
        },
        {
            directives: new Set(["#include", ...PSEUDO_INCLUDE]),
            description: "Include an assembly file or library directory.",
        },
        {
            directives: PSEUDO_IMPORT,
            description: "Include an assembly file unless it was already brought in.",
        },
        {
            directives: new Set(["#local"]),
            description: "Start a local scope.",
        },
        {
            directives: new Set(["#endlocal"]),
            description: "End a local scope.",
        },
        {
            directives: new Set(["#insert", ...PSEUDO_INCBIN]),
            description: "Insert a binary file.",
        },
    ];
}

// An appearance of a symbol somewhere in the code.
export class SymbolAppearance {
    public readonly symbol: SymbolInfo;
    // Undefined if pre-defined (outside of source files).
    public readonly assembledLine: AssembledLine | undefined;
    // 0-based.
    public readonly column: number;
    // Index in the SymbolInfo's definitions/references array.
    public readonly index: number;

    constructor(symbol: SymbolInfo, assembledLine: AssembledLine | undefined, column: number, index: number) {
        this.symbol = symbol;
        this.assembledLine = assembledLine;
        this.column = column;
        this.index = index;
    }

    // Whether the specified point is in this appearance, assuming the line matches.
    public matches(column: number) {
        return column >= this.column && column <= this.column + this.symbol.name.length;
    }

    /**
     * Compare to the other, excluding index.
     */
    public equals(other: SymbolAppearance | undefined): boolean {
        return other !== undefined &&
            this.symbol === other.symbol &&
            this.assembledLine === other.assembledLine &&
            this.column === other.column;
    }
}

// Type of the symbol, as far as we can tell.
export enum SymbolType {
    // We don't know, not yet analyzed.
    UNKNOWN,
    // This is a constant ("equ"), it doesn't refer to a memory location.
    CONSTANT,
    // Next byte in memory is an opcode.
    CODE,
    // Next symbol is one byte away.
    BYTE,
    // Next symbol is two bytes away.
    WORD,
    // Next symbol is more than two bytes away.
    ARRAY,
}

/**
 * A definition of a symbol, for checking the next definition against.
 */
interface LastDefinition {
    // The pass that made it. Compared by identity, since several later passes may run.
    pass: Pass;
    value: number;
    // Whether it was a variable (defl or =), which a later definition may change.
    isVariable: boolean;
}

// Information about a symbol (label, constant).
export class SymbolInfo {
    // Lower-case version of symbol name:
    public readonly name: string;
    // How it was originally written the first time we saw it:
    public readonly originalSpelling: string;
    // Value of this symbol. This is usually an address.
    public value: number;
    // Guessed size of symbol.
    public size: number = 0;
    // Guessed type of symbol.
    public type: SymbolType = SymbolType.UNKNOWN;
    // All definitions of this symbol.
    public definitions: SymbolAppearance[] = [];
    // All references to this symbol.
    public references: SymbolAppearance[] = [];
    // If it has multiple definitions with different values.
    public changesValue = false;
    // The last definition in the source on a line without an error, to check that a later
    // definition doesn't change a constant. Undefined if there's none (it's predefined or only
    // used so far).
    public lastDefinition: LastDefinition | undefined = undefined;

    constructor(name: string, originalSpelling: string, value: number) {
        this.name = name;
        this.originalSpelling = originalSpelling;
        this.value = value;
    }
}

// Deepest that macro calls can nest, to stop a macro that calls itself.
const MAX_MACRO_DEPTH = 100;

// Most lines that macros can expand to in all, to stop a macro that calls itself more than once,
// which can grow exponentially before it reaches MAX_MACRO_DEPTH.
const MAX_MACRO_LINES = 200_000;

// Most passes in all, including the first, to stop symbol values that never settle (such as a
// label whose address depends on a "ds" that depends on that label).
const MAX_PASSES = 10;

// Deepest that includes can nest. Includes in a loop are caught by name, but a loop that names
// its files with different paths (such as "a/../x.asm") is caught only by this limit.
const MAX_INCLUDE_DEPTH = 64;

/**
 * Drop "./" components from a path, so that two spellings of the same file compare equal.
 */
function dropDotComponents(pathname: string): string {
    return pathname.split("/").filter(part => part !== ".").join("/");
}

// Information about each file that was read. Note that we may have more than one of these
// objects for one physical file if the file is included more than once.
export class FileInfo {
    public readonly pathname: string;
    // File that included this file, or undefined if it's the top file.
    public readonly parentFileInfo: FileInfo | undefined;
    // The #include line that included this file, or undefined if it's the top file.
    public readonly includeLine: AssembledLine | undefined;
    // Depth of include, with 0 meaning top level.
    public readonly depth: number;
    // Line number in listing, inclusive.
    public beginLineNumber = 0;
    // Line number in listing, exclusive.
    public endLineNumber = 0;
    // Files included by this file.
    public readonly childFiles: FileInfo[] = [];
    // Lines in listing that correspond to this file.
    public readonly lineNumbers: number[] = [];

    constructor(pathname: string, includeLine: AssembledLine | undefined) {
        const parentFileInfo = includeLine?.fileInfo;
        this.pathname = pathname;
        this.parentFileInfo = parentFileInfo;
        this.includeLine = includeLine;
        this.depth = parentFileInfo === undefined ? 0 : parentFileInfo.depth + 1;

        if (parentFileInfo !== undefined) {
            parentFileInfo.childFiles.push(this);
        }
    }

    /**
     * Whether this file or one of the files that included it has the given path, so that
     * including it here would include it in itself.
     */
    public isWithin(pathname: string): boolean {
        const normalized = dropDotComponents(pathname);
        for (let fileInfo: FileInfo | undefined = this; fileInfo !== undefined; fileInfo = fileInfo.parentFileInfo) {
            if (dropDotComponents(fileInfo.pathname) === normalized) {
                return true;
            }
        }
        return false;
    }
}

/**
 * Information about a conditional (if/endif).
 */
class Conditional {
    // Line that the "if" is on.
    public readonly line: AssembledLine;

    // Current value. This is the value of the conditional between
    // the "if" and "else" and its opposite between "else" and "endif".
    public value: boolean;

    // Whether the "else" has been seen, since there may be only one.
    public sawElse = false;

    constructor(line: AssembledLine, value: boolean) {
        this.line = line;
        this.value = value;
    }
}

/**
 * The end of the message for an operand that isn't one of the allowed values, listing them,
 * such as "; it must be 0, 1, or 2". A run of four or more consecutive values is shown as a
 * range. Empty if there are too many values to list, as for "rst".
 */
function describeAllowedValues(values: number[]): string {
    if (values.length === 0 || values.length > 8) {
        return "";
    }
    const sorted = [...values].sort((a, b) => a - b);
    const parts: string[] = [];
    let i = 0;
    while (i < sorted.length) {
        // Find the end of this run of consecutive values.
        let j = i + 1;
        while (j < sorted.length && sorted[j] === sorted[j - 1] + 1) {
            j++;
        }
        if (j - i >= 4) {
            parts.push(sorted[i] + " to " + sorted[j - 1]);
        } else {
            for (let k = i; k < j; k++) {
                parts.push(sorted[k].toString());
            }
        }
        i = j;
    }
    let list: string;
    if (parts.length === 1) {
        list = parts[0];
    } else if (parts.length === 2) {
        list = parts[0] + " or " + parts[1];
    } else {
        list = parts.slice(0, -1).join(", ") + ", or " + parts[parts.length - 1];
    }
    return "; it must be " + list;
}

/**
 * The line that this line was expanded from, through any number of macro calls and library
 * includes, or the line itself if it wasn't expanded from another.
 */
function expansionRoot(line: AssembledLine): AssembledLine {
    while (line.expandedFrom !== undefined) {
        line = line.expandedFrom;
    }
    return line;
}

/**
 * A line from a source file that was assembled, along with all associated information.
 */
export class AssembledLine {
    // Source of line.
    public readonly fileInfo: FileInfo;
    // Line number in original file, or undefined if it's a synthetic line.
    public readonly lineNumber: number | undefined;
    // Text of line.
    public readonly line: string;
    // Line number in the listing.
    public listingLineNumber = 0;
    // Whether the listing includes this line, as set by the "list" and "nolist" directives. A
    // line with an error should be shown whatever this says. Set by each pass.
    public listed = true;
    // Address of this line.
    public address = 0;
    // Decoded opcodes and parameters:
    public binary: number[] = [];
    // Any error found in the line.
    public error: string | undefined;
    // The variant of the instruction, if any.
    public variant: OpcodeVariant | undefined;
    // List of symbols defined or referenced on this line.
    public readonly symbolsDefined: SymbolAppearance[] = [];
    public readonly symbolsReferenced: SymbolAppearance[] = [];
    // The next address, if it was explicitly specified.
    private specifiedNextAddress: number | undefined;
    // For a macro definition's first line, the listing line number after the definition's
    // "endm", where later passes continue. Set in the first pass, even if the header has an error.
    public macroEndListingLineNumber: number | undefined = undefined;
    // The value of this line's "if" condition in the first pass, if it's an enabled "if" there.
    // Later passes must take the same branch, since the first pass did the expansion work.
    public firstPassCondition: boolean | undefined = undefined;
    // Line that this line was expanded from (say, a macro or include statement).
    public expandedFrom: AssembledLine | undefined;
    // Lines that this line expanded to, if any.
    public expandedTo: AssembledLine[] = [];
    // Binary rolled up from the expanded lines (say, macro lines). Useful when displaying
    // lines from the source (as opposed to the asm).
    public rolledUpBinary: number[] = [];
    // Error rolled up from the expanded lines (say, macro lines). Useful when displaying
    // lines from the source (as opposed to the asm).
    public rolledUpError: string | undefined;
    // The column where we found the mnemonic, if any. This is in logical columns, so a tab
    // counts as one column.
    public mnemonicColumn: number | undefined = undefined;
    // Whether this line sits between #insert (filename-less) and #endinsert markers.
    // The marker lines themselves are not flagged.
    public insideInsert = false;
    // The text of the copyright notice that a "com" directive on this line puts in the CMD file, in
    // EDTASM mode, or undefined if the line has no such directive. The line itself makes no bytes.
    public copyrightText: string | undefined = undefined;

    constructor(fileInfo: FileInfo, lineNumber: number | undefined, line: string) {
        this.fileInfo = fileInfo;
        this.lineNumber = lineNumber;
        this.line = line;
    }

    set nextAddress(nextAddress: number) {
        this.specifiedNextAddress = nextAddress;
    }

    /**
     * Forget any explicitly specified next address, so that a repeated pass starts fresh.
     */
    public clearNextAddress(): void {
        this.specifiedNextAddress = undefined;
    }

    get nextAddress(): number {
        // Return explicit if provided, otherwise compute.
        return this.specifiedNextAddress ?? this.endAddress();
    }

    /**
     * One past the last address used by this line.
     */
    public endAddress(): number {
        return this.address + this.binary.length;
    }

    /**
     * Whether this line holds data, e.g. from a ".byte" directive.
     */
    public isData(): boolean {
        return this.binary.length > 0 && this.variant === undefined;
    }

    /**
     * Whether these two assembled lines equal each other, in the sense
     * of where they're stored in memory. Does not consider things like
     * symbols.
     */
    public equals(other: AssembledLine): boolean {
        if (this.address !== other.address) {
            return false;
        }

        const b1 = this.binary;
        const b2 = other.binary;
        if (b1.length !== b2.length) {
            return false;
        }

        for (let i = 0; i < b1.length; i++) {
            if (b1[i] !== b2[i]) {
                return false;
            }
        }

        return true;
    }
}

/**
 * Virtual file system, used by the assembler to read files and directories. All
 * pathname parameters are relative to the top-level file being assembled.
 */
export interface FileSystem {
    // Read the lines of a file, or undefined if the file cannot be read.
    readTextFile(pathname: string): string[] | undefined;

    // Read the file as a blob, or undefined if the file cannot be read.
    readBinaryFile(pathname: string): Uint8Array | undefined;

    // Read all filenames in a directory, or undefined if the directory cannot be read.
    readDirectory(pathname: string): string[] | undefined;
}

/**
 * Information about a particular file and the lines assembled in it.
 */
export class SourceFile {
    public readonly fileInfo: FileInfo;
    public readonly assembledLines: AssembledLine[];

    constructor(fileInfo: FileInfo, assembledLines: AssembledLine[]) {
        this.fileInfo = fileInfo;
        this.assembledLines = assembledLines;
    }
}

/**
 * Macro definition.
 */
class Macro {
    public readonly name: string;
    // Single-character tag, like "&", "\\", or "#".
    public readonly tag: string;
    // Parameter names, not including the tags.
    public readonly params: string[];
    // Label names, not including the ?.
    public readonly labels: string[];
    // Line number of ".macro" in the listing.
    public readonly macroListingLineNumber: number;
    // Line number of ".endm" in the listing.
    public readonly endmListingLineNumber: number;
    // Lines of text, not including .macro or endm.
    public readonly lines: string[];

    constructor(name: string, tag: string, params: string[], labels: string[],
                macroListingLineNumber: number, endmListingLineNumber: number, lines: string[]) {
        this.name = name;
        this.tag = tag;
        this.params = params;
        this.labels = labels;
        this.macroListingLineNumber = macroListingLineNumber;
        this.endmListingLineNumber = endmListingLineNumber;
        this.lines = lines;
    }
}

/**
 * Scope for symbols.
 */
class Scope {
    public readonly symbols = new Map<string, SymbolInfo>();
    public readonly parent: Scope | undefined;

    constructor(parent: Scope | undefined) {
        this.parent = parent;
    }

    /**
     * Get a symbol for this identifier in this scope.
     * @param identifier the name of the symbol.
     * @param propagateUp whether to propagate to the outermost scopes if not found
     * in this scope.
     */
    public get(identifier: string, propagateUp?: boolean): SymbolInfo | undefined {
        let symbolInfo = this.symbols.get(identifier);
        if (symbolInfo === undefined && propagateUp && this.parent !== undefined) {
            symbolInfo = this.parent.get(identifier, propagateUp);
        }

        return symbolInfo;
    }

    public set(symbolInfo: SymbolInfo): void {
        this.symbols.set(symbolInfo.name, symbolInfo);
    }

    public remove(identifier: string): void {
        this.symbols.delete(identifier);
    }
}

// Token to trie node for the variants reachable after parsing that token.
export type AsmTrieMap = Map<string,AsmTrieNode>;

export type AsmTrieExpression = {expr: OpcodeTemplateOperand, trieNode: AsmTrieNode} | Map<number, AsmTrieNode> | undefined;

/**
 * Trie node to parse a set of variants of a mnemonic.
 */
export class AsmTrieNode {
    // Variant at this node, if the line stops here.
    public readonly variant: OpcodeVariant | undefined;
    // Map from tokens to other trie nodes.
    public readonly tokens: AsmTrieMap;
    // Pseudo-token for expressions (nnnn, etc.) or numeric constants (RST 8).
    public readonly expression: AsmTrieExpression;
    // Children are commands (mnemonics, pseudo-mnemonics, macros). They're always followed by a space.
    public readonly isCommand: boolean;

    constructor(variant: OpcodeVariant | undefined,
                tokens: AsmTrieMap,
                expression: AsmTrieExpression,
                isCommand: boolean) {

        this.variant = variant;
        this.tokens = tokens;
        this.expression = expression;
        this.isCommand = isCommand;
    }

    public dump(indent = "") {
        if (this.variant !== undefined) {
            console.log(indent, this.variant.mnemonic + " " + this.variant.tokens.join(""));
        }
        for (const [token, subtrie] of this.tokens.entries()) {
            console.log(indent, "[" + token + "]");
            subtrie.dump(indent + "    ");
        }
        if (this.expression instanceof Map) {
            for (const [constValue, subtrie] of this.expression.entries()) {
                console.log(indent, "[" + constValue + "]");
                subtrie.dump(indent + "    ");
            }
        } else if (this.expression !== undefined) {
            const {expr, trieNode} = this.expression;
            console.log(indent, "[" + expr + "]");
            trieNode.dump(indent + "    ");
        }
    }
}

/**
 * Given a list of variants and the index of tokens within their token list, makes a trie node
 * that selects those variants given those tokens.
 */
function makeTrieNodeFromVariants(variants: OpcodeVariant[], tokenIndex: number): AsmTrieNode {
    // Group into variants by branching token.
    let terminalVariant: OpcodeVariant | undefined;
    const variantsByToken = new Map<string,OpcodeVariant[]>();
    for (const variant of variants) {
        if (variant.aliasOf !== undefined) {
            // Don't add aliases to trie, they're longer than the thing they're an alias for.
            continue;
        }
        if (tokenIndex >= variant.tokens.length) {
            if (terminalVariant !== undefined) {
                // Internal error.
                throw new Error("same sequence of tokens leads to different trie node: " + opcodeVariantToString(terminalVariant));
            }
            terminalVariant = variant;
        } else {
            let token = variant.tokens[tokenIndex];
            if (token === "+" && variant.tokens[tokenIndex + 1] === "dd") {
                // Skip the "+" to make it easier to detect later, and to more easily allow negative sign there.
                token = "dd";
            }
            let tokenVariants = variantsByToken.get(token);
            if (tokenVariants === undefined) {
                tokenVariants = [];
                variantsByToken.set(token, tokenVariants);
            }
            tokenVariants.push(variant);
        }
    }

    // Make a new trie node for each group of variants.
    const tokens = new Map<string,AsmTrieNode>();
    let expression: AsmTrieExpression = undefined;
    for (const [token, tokenVariants] of variantsByToken.entries()) {
        const skip = token === "dd" ? 2 : 1;
        const subtrieNode = makeTrieNodeFromVariants(tokenVariants, tokenIndex + skip);
        if (isOpcodeTemplateOperand(token)) {
            if (expression !== undefined) {
                // Internal error.
                throw new Error("can only have one expression trie node");
            }
            expression = { expr: token, trieNode: subtrieNode };
        } else if (parseDigit(token[0], 10) !== undefined) {
            if (expression === undefined) {
                expression = new Map<number, AsmTrieNode>();
            } else if (!(expression instanceof Map)) {
                // Internal error.
                throw new Error("can only have one expression trie node");
            }
            // The opcode table writes its numeric constants in hex without a suffix, as in
            // "rst 38" for the restart at 38h. (The others, like "im 1" or "bit 7,a", are
            // single digits that read the same either way.)
            expression.set(parseInt(token, 16), subtrieNode);
            // This assembler used to read them as decimal, so keep that reading as an alias
            // for old source that writes "rst 38". The two readings never collide: the
            // decimal values of "10" to "38" aren't multiples of 8, so no other rst means them.
            // The hex value goes in first, so that it's the one an editor lists.
            const decimalValue = parseInt(token, 10);
            if (!expression.has(decimalValue)) {
                expression.set(decimalValue, subtrieNode);
            }
        } else {
            tokens.set(token, subtrieNode);
        }
    }

    return new AsmTrieNode(terminalVariant, tokens, expression, false);
}

/**
 * Adds zmac's restart numbers to the "rst" trie node: "rst 1" through "rst 7" for "rst 8"
 * through "rst 38h". They never collide with an address, since the addresses are multiples
 * of 8. They go in after the addresses, so that an editor lists the addresses.
 */
function addRstNumberAliases(rstTrie: AsmTrieNode | undefined): void {
    const expression = rstTrie?.expression;
    if (!(expression instanceof Map)) {
        // Internal error.
        throw new Error("rst has no constant operands");
    }
    for (let restart = 1; restart < 8; restart++) {
        const subtrieNode = expression.get(restart*8);
        if (subtrieNode === undefined) {
            // Internal error.
            throw new Error("rst " + restart*8 + " is missing");
        }
        if (!expression.has(restart)) {
            expression.set(restart, subtrieNode);
        }
    }
}

/**
 * Makes the alias mean the same as the mnemonic, for another assembler's spelling of it.
 */
function addMnemonicAlias(treeMap: Map<string,AsmTrieNode>, alias: string, mnemonic: string): void {
    const trie = treeMap.get(mnemonic);
    if (trie === undefined) {
        // Internal error.
        throw new Error("no mnemonic " + mnemonic + " for alias " + alias);
    }
    treeMap.set(alias, trie);
}

// Root instruction trie node.
let g_instructionTrie: AsmTrieNode | undefined;

/**
 * Creates (and caches) the instructions trie.
 */
export function getAsmInstructionTrie(): AsmTrieNode {
    if (g_instructionTrie === undefined) {
        const treeMap = new Map<string,AsmTrieNode>();
        for (const [mnemonic, variants] of mnemonicMap.entries()) {
            const trie = makeTrieNodeFromVariants(variants, 0);
            treeMap.set(mnemonic, trie);
        }
        addRstNumberAliases(treeMap.get("rst"));
        // zmac's name for the undocumented shift that puts a 1 into bit 0.
        addMnemonicAlias(treeMap, "sl1", "sll");
        g_instructionTrie = new AsmTrieNode(undefined, treeMap, undefined, true);
        // g_instructionTrie.dump();
    }

    return g_instructionTrie;
}

/**
 * Options for the assembler.
 */
export interface AsmOptions {
    /**
     * Whether to read the source as EDTASM's (and its descendants', like EDAS), following zmac's
     * --mras mode: expressions are evaluated strictly left to right, "<" shifts, "!" is bitwise
     * or, MRAS's operators like ".and." are recognized even inside names, logical operators
     * give -1 for true, a name can have a "?", "$BEEF" is a name (hex is written 0BEEFH), an
     * index offset of 128 to 255 is its signed byte, "list" takes "on" or "off", "*mod" makes
     * a "?" in a name stand for a new letter, and "end" in an included file only ends that file.
     */
    edtasm?: boolean | undefined;
}

/**
 * Assembler.
 */
export class Asm {
    // Interface for fetching a file's lines.
    public readonly fileSystem: FileSystem;
    // Whether to read the source as EDTASM's. See AsmOptions.
    public readonly edtasm: boolean;
    // Index 0 is global scope, then one scope for each #local.
    public readonly scopes: Scope[] = [new Scope(undefined)];
    // All assembled lines.
    public assembledLines: AssembledLine[] = [];
    // Cache from full directory path to list of filenames in the directory.
    private dirCache = new Map<string,string[]>();
    // Map from macro name (lower case) to its definition.
    public macros = new Map<string,Macro>();
    // Entry point into program.
    public entryPoint: number | undefined = undefined;
    // The normalized pathnames of the source files brought in so far, by any spelling of include,
    // so that "import" can skip one. Only filled in during the first pass, which is the only one
    // that includes files.
    public readonly broughtInFiles = new Set<string>();
    // All symbols, sorted by value.
    public readonly symbols: SymbolInfo[] = [];

    constructor(fileSystem: FileSystem, options: AsmOptions = {}) {
        this.fileSystem = fileSystem;
        this.edtasm = options.edtasm ?? false;
    }

    /**
     * Add a global symbol outside the code, perhaps in the ROM or OS.
     */
    public addKnownLabel({ name, address }: KnownLabel): void {
        const symbolInfo = new SymbolInfo(name.toLowerCase(), name, address);
        symbolInfo.definitions.push(new SymbolAppearance(
            symbolInfo, undefined, 0, symbolInfo.definitions.length));
        this.scopes[0].set(symbolInfo);
    }

    /**
     * Define a global constant from outside the source (as if by "equ"), such as a predefined
     * value describing the target machine. Unlike addKnownLabel(), the value is not an address,
     * so the symbol is typed as a constant and is not inferred to be code or data based on
     * what lives at that address.
     */
    public addConstant(name: string, value: number): void {
        const symbolInfo = new SymbolInfo(name.toLowerCase(), name, value);
        symbolInfo.type = SymbolType.CONSTANT;
        symbolInfo.definitions.push(new SymbolAppearance(
            symbolInfo, undefined, 0, symbolInfo.definitions.length));
        this.scopes[0].set(symbolInfo);
    }

    /**
     * Add a global symbols outside the code, perhaps in the ROM or OS.
     */
    public addKnownLabels(knownLabels: KnownLabel[]): void {
        for (const knownLabel of knownLabels) {
            this.addKnownLabel(knownLabel);
        }
    }

    /**
     * Returns the current value of every symbol in every scope.
     */
    private snapshotSymbolValues(): Map<SymbolInfo, number> {
        const values = new Map<SymbolInfo, number>();
        for (const scope of this.scopes) {
            for (const symbol of scope.symbols.values()) {
                values.set(symbol, symbol.value);
            }
        }
        return values;
    }

    public assembleFile(pathname: string): SourceFile | undefined {
        // Load the top-level file.
        const sourceFile = this.loadSourceFile(pathname, undefined);
        if (sourceFile === undefined) {
            return undefined;
        }

        // This array will grow as we include files and expand macros.
        this.assembledLines = sourceFile.assembledLines.slice();

        // The top file counts as brought in, so that "import" of it does nothing.
        this.broughtInFiles.clear();
        this.broughtInFiles.add(normalize(pathname));

        // FIRST PASS. Expand include files and macros, assemble instructions so that each
        // label knows where it'll be. Symbols that aren't defined yet read as 0.
        new Pass(this, 1).run();

        // Pass 1 makes structural errors (includes, macros) that later passes don't repeat, and
        // later passes only add value-dependent errors. Restore these before each later pass so
        // that only the last pass's value-dependent errors survive. Later passes never insert
        // lines, so the count doesn't change.
        const firstPassErrors = this.assembledLines.map(line => line.error);

        // LATER PASSES. Patch up references and generate error messages for undefined symbols.
        // Repeat until no symbol's value changes during a pass, since then the forward references
        // in that pass read final values. Usually that's pass 2, but an "org", "ds", or "align"
        // that uses a symbol defined below it can move labels after it, which can change other
        // symbols, and so on.
        let previousValues = this.snapshotSymbolValues();
        let changedSymbols: SymbolInfo[] = [];
        for (let passNumber = 2; passNumber <= MAX_PASSES; passNumber++) {
            for (let i = 0; i < this.assembledLines.length; i++) {
                this.assembledLines[i].error = firstPassErrors[i];
            }
            new Pass(this, passNumber).run();
            const values = this.snapshotSymbolValues();
            changedSymbols = [];
            for (const [symbol, value] of values) {
                if (previousValues.get(symbol) !== value) {
                    changedSymbols.push(symbol);
                }
            }
            previousValues = values;
            if (changedSymbols.length === 0) {
                break;
            }
        }
        // If we ran out of passes, flag the symbols that were still changing.
        for (const symbol of changedSymbols) {
            const line = symbol.definitions[0]?.assembledLine;
            if (line !== undefined && line.error === undefined) {
                line.error = symbol.originalSpelling + "'s value doesn't settle between passes";
            }
        }

        // Fix up line numbers in FileInfo structures.
        for (let lineNumber = 0; lineNumber < this.assembledLines.length; lineNumber++) {
            const assembledLine = this.assembledLines[lineNumber];
            assembledLine.fileInfo.lineNumbers.push(lineNumber);
        }
        // Fix up begin/end line numbers in FileInfo structures.
        const computeBeginEndLineNumbers = (fileInfo: FileInfo) => {
            if (fileInfo.lineNumbers.length === 0) {
                throw new Error("File info for \"" + fileInfo.pathname + "\" has no lines");
            }

            fileInfo.beginLineNumber = fileInfo.lineNumbers[0];
            fileInfo.endLineNumber = fileInfo.lineNumbers[fileInfo.lineNumbers.length - 1] + 1;

            for (const child of fileInfo.childFiles) {
                // Process children first.
                computeBeginEndLineNumbers(child);
                fileInfo.beginLineNumber = Math.min(fileInfo.beginLineNumber, child.beginLineNumber);
                fileInfo.endLineNumber = Math.max(fileInfo.endLineNumber, child.endLineNumber);
            }
        };
        computeBeginEndLineNumbers(sourceFile.fileInfo);

        // Fill in symbols of each line.
        for (const scope of this.scopes) {
            for (const symbol of scope.symbols.values()) {
                this.symbols.push(symbol);
                for (const reference of symbol.definitions) {
                    if (reference.assembledLine !== undefined) {
                        reference.assembledLine.symbolsDefined.push(reference);
                    }
                }
                for (const reference of symbol.references) {
                    if (reference.assembledLine !== undefined) {
                        reference.assembledLine.symbolsReferenced.push(reference);
                    }
                }
            }
        }

        // Roll up binary and errors for expanded lines (macros, library includes) to the line
        // they were expanded from. An error in an included file also rolls up to each #include
        // line that it came through, naming where it is, so that an including file shows it.
        for (const line of this.assembledLines) {
            const orig = expansionRoot(line);
            orig.rolledUpBinary.push(...line.binary);
            if (orig.rolledUpError === undefined) {
                orig.rolledUpError = line.error;
            }

            if (line.error !== undefined) {
                const where = basename(orig.fileInfo.pathname) +
                    (orig.lineNumber === undefined ? "" : " line " + (orig.lineNumber + 1));
                const message = where + ": " + line.error;
                for (let fileInfo = orig.fileInfo; fileInfo.includeLine !== undefined;
                     fileInfo = fileInfo.includeLine.fileInfo) {

                    const includeRoot = expansionRoot(fileInfo.includeLine);
                    if (includeRoot.rolledUpError === undefined) {
                        includeRoot.rolledUpError = message;
                    }
                }
            }
        }

        // Sort symbols by value.
        this.symbols.sort((a, b) => {
            return a.value - b.value;
        });

        // Keep track of all lines we know are code and addresses.
        const codeAddresses = new Set<number>();
        const dataAddresses = new Set<number>();
        for (const line of this.assembledLines) {
            const set = line.isData() ? dataAddresses : codeAddresses;
            for (let i = 0; i < line.binary.length; i++) {
                set.add(line.address + i);
            }
        }

        // Find type of each symbol.
        for (let i = 0; i < this.symbols.length; i++) {
            const symbol = this.symbols[i];
            if (symbol.type === SymbolType.UNKNOWN) {
                if (codeAddresses.has(symbol.value)) {
                    symbol.type = SymbolType.CODE;
                } else {
                    // Because of the fill instructions, which can just leave space, we can't really
                    // check the data addresses. We just assume anything not code is data.
                    let nextAddress: number;
                    if (i + 1 < this.symbols.length) {
                        nextAddress = this.symbols[i + 1].value;
                    } else {
                        // Last symbol, assume it goes to the end of the file.
                        // Not Math.max(...lines), which overflows the stack on a long listing.
                        nextAddress = this.assembledLines.reduce(
                            (max, line) => Math.max(max, line.endAddress()), -Infinity);
                    }
                    symbol.size = nextAddress - symbol.value;
                    switch (symbol.size) {
                        case 0:
                            symbol.type = SymbolType.UNKNOWN;
                            break;

                        case 1:
                            symbol.type = SymbolType.BYTE;
                            break;

                        case 2:
                            symbol.type = SymbolType.WORD;
                            break;

                        default:
                            symbol.type = SymbolType.ARRAY;
                            break;
                    }
                }
            }
        }

        return sourceFile;
    }

    /**
     * Load a source file as an array of AssembledLine objects, or undefined if the
     * file can't be loaded.
     *
     * @param pathname the file to load.
     * @param includeLine the #include line that includes it, or undefined for the top file.
     */
    public loadSourceFile(pathname: string, includeLine: AssembledLine | undefined): SourceFile | undefined {
        const lines = this.fileSystem.readTextFile(pathname);
        if (lines === undefined) {
            return undefined;
        }

        const fileInfo = new FileInfo(pathname, includeLine);

        // Converted to assembled lines.
        const assembledLines: AssembledLine[] = [];
        for (let lineNumber = 0; lineNumber < lines.length; lineNumber++) {
            assembledLines.push(new AssembledLine(fileInfo, lineNumber, lines[lineNumber]));
        }

        return new SourceFile(fileInfo, assembledLines);
    }

    /**
     * Reads a directory, caching the results.
     *
     * @return a list of filenames in the directory, or undefined if an error occurs.
     */
    public readDir(dir: string): string[] | undefined {
        let filenames = this.dirCache.get(dir);
        if (filenames === undefined) {
            filenames = this.fileSystem.readDirectory(dir);
            if (filenames === undefined) {
                // Can't read dir.
                return undefined;
            }
            this.dirCache.set(dir, filenames);
        }

        return filenames;
    }

    /**
     * Get the entry point of the program, guessing if necessary.
     */
    public getEntryPoint(): { entryPoint: number | undefined, guessed: boolean } {
        let entryPoint = this.entryPoint;
        let guessed = false;
        if (entryPoint === undefined) {
            for (const line of this.assembledLines) {
                if (line.binary.length > 0) {
                    entryPoint = line.address;
                    break;
                }
            }

            guessed = true;
        }

        return { entryPoint, guessed };
    }
}

/**
 * Represents a pass through all the files.
 */
class Pass {
    public readonly asm: Asm;
    public readonly passNumber: number;
    // The current scope, local or global.
    public currentScope: Scope;
    // Number of scopes defined so far in this pass, including global (index 0).
    public scopeCount = 1;
    // Target type (bin, rom).
    public target: Target = "bin";
    // Number (in listing) of line we're assembling.
    private listingLineNumber = 0;
    // Whether lines are currently listed. "list" and "nolist" change it, and each pass starts with
    // it on.
    public listed = true;
    // Number of library files we included.
    public libraryIncludeCount = 0;
    // Library files included so far, by full path, so that none is included twice.
    public readonly libraryFiles = new Set<string>();
    // Whether we've seen an "end" directive.
    public sawEnd = false;
    // In EDTASM mode, the included file whose "end" we've seen, whose remaining lines are ignored.
    public endedFile: FileInfo | undefined = undefined;
    // Stack of nested conditionals. The last entry is for the most nested if/else.
    // The code is assembled if no element in this array is false.
    public readonly conditionals: Conditional[] = [];
    // Counter for automatically-generated labels in macros.
    public labelCounter = 1;
    // Number of lines that macros have expanded to so far.
    public macroLineCount = 0;
    // The #insert line (without filename) that started the section we're in, if we're between it
    // and its #endinsert.
    public insertLine: AssembledLine | undefined = undefined;
    // The #local lines of the scopes we're in, innermost last.
    public readonly localLines: AssembledLine[] = [];
    // In EDTASM mode, what a "?" in a name stands for: nothing until the first "*mod", then
    // "a", "b", and so on, as in MRAS.
    public moduleName: string | undefined = undefined;

    constructor(asm: Asm, passNumber: number) {
        this.asm = asm;
        this.passNumber = passNumber;
        this.currentScope = this.asm.scopes[0];
    }

    /**
     * Assembles the lines of the file. Returns a FileInfo object for this tree, or undefined
     * if the file couldn't be read.
     *
     * @return the number of errors.
     */
    public run(): number {
        const before = Date.now();

        let errorCount = 0;

        // The entry point is set by "end", so start over each pass.
        this.asm.entryPoint = undefined;

        // Assemble every line.
        this.listingLineNumber = 0;
        this.listed = true;
        while (true) {
            const assembledLine = this.getNextLine();
            if (assembledLine === undefined) {
                break;
            }
            new LineParser(this, assembledLine).assemble();

            if (assembledLine.error !== undefined) {
                errorCount++;
            }
        }

        // Make sure our #local and #endlocal are balanced.
        for (const line of this.localLines) {
            if (line.error === undefined) {
                line.error = "missing #endlocal";
            }
        }

        // Make sure if/endif are balanced.
        for (const c of this.conditionals) {
            c.line.error = "missing endif for if";
        }

        // Make sure #insert and #endinsert are balanced.
        if (this.insertLine !== undefined && this.insertLine.error === undefined) {
            this.insertLine.error = "missing #endinsert";
        }

        const after = Date.now();

        /*
        console.log("Pass " + this.passNumber + " time: " + (after - before) +
            ", library includes: " + this.libraryIncludeCount +
            ", errors: " + errorCount);
         */

        return errorCount;
    }

    /**
     * Return the next line of the listing file, or undefined if there are no more.
     */
    public getNextLine(): AssembledLine | undefined {
        if (this.listingLineNumber < 0 || this.listingLineNumber >= this.asm.assembledLines.length) {
            return undefined;
        }

        const listingLineNumber = this.listingLineNumber++;
        const assembledLine = this.asm.assembledLines[listingLineNumber];
        assembledLine.listingLineNumber = listingLineNumber;
        assembledLine.listed = this.listed;
        assembledLine.address = listingLineNumber === 0 ? 0 : this.asm.assembledLines[listingLineNumber - 1].nextAddress;

        return assembledLine;
    }

    /**
     * Rewind or skip ahead to this location. This line will be parsed next.
     * Will throw if going backward in listing.
     */
    public setListingLineNumber(listingLineNumber: number): void {
        // Don't allow going backwards, that can cause infinite loop.
        if (listingLineNumber < this.listingLineNumber) {
            throw new Error(`Can't go backward in listing (${listingLineNumber} < ${this.listingLineNumber})`);
        }
        this.listingLineNumber = listingLineNumber;
    }

    /**
     * Insert the specified lines immediately after the line currently being assembled.
     * @param assembledLines
     */
    public insertLines(assembledLines: AssembledLine[]): void {
        this.asm.assembledLines.splice(this.listingLineNumber, 0, ...assembledLines);
    }

    /**
     * Return the scope for global symbols.
     */
    public globals(): Scope {
        return this.asm.scopes[0];
    }

    /**
     * Return the scope for the innermost #local, which could just be the global scope.
     */
    public locals(): Scope {
        return this.currentScope;
    }

    /**
     * Create a new scope, when we hit #local.
     */
    public enterScope(): Scope {
        if (this.passNumber === 1) {
            this.currentScope = new Scope(this.currentScope);
            this.asm.scopes.push(this.currentScope);
            this.scopeCount++;
        } else {
            this.currentScope = this.asm.scopes[this.scopeCount++];
        }
        return this.currentScope;
    }

    /**
     * Exit the current scope, when we hit #endlocal.
     *
     * @return whether successful. Might fail if we're already at the global scope.
     */
    public leaveScope(): boolean {
        const scope = this.currentScope.parent;
        if (scope === undefined) {
            return false;
        }

        this.currentScope = scope;

        return true;
    }

    /**
     * Whether we're currently in an enabled section. Conditionals like "if" can disable code.
     */
    public isEnabled(): boolean {
        // No entry can be false.
        for (const c of this.conditionals) {
            if (!c.value) {
                return false;
            }
        }
        return true;
    }
}

/**
 * Parser for one single line.
 */
class LineParser {
    private readonly pass: Pass;
    private readonly assembledLine: AssembledLine;
    private readonly tokenizer: AsmTokenizer;
    // Whether this line's text was read raw (the "error" directive's message, or macro call arguments)
    // or has its own messages for bad tokens (a macro definition), so that a bad token on the line
    // isn't the cause of its error.
    private readRawText = false;
    // Whether to read the line as EDTASM source. See AsmOptions.
    private readonly edtasm: boolean;

    constructor(pass: Pass, assembledLine: AssembledLine) {
        this.pass = pass;
        this.assembledLine = assembledLine;
        this.edtasm = pass.asm.edtasm;
        this.tokenizer = new AsmTokenizer(assembledLine.line, this.edtasm);
        // Names are in lower case.
        this.tokenizer.questionMarkReplacement = pass.moduleName?.toLowerCase();
    }

    public assemble(): void {
        try {
            this.assembleOrThrow();
        } catch (e: any) {
            if (this.assembledLine.error === undefined) {
                this.assembledLine.error = e.message;
            }
        }

        // A bad token (invalid number, unterminated string, stray character) makes every
        // parser see nothing there, so the line's own error is a generic one. If the line
        // failed, the tokenizer's message is the real cause. Lines that assembled fine, such
        // as disabled ones, keep having no error.
        if (this.assembledLine.error !== undefined && !this.readRawText) {
            const tokenError = this.tokenizer.getFirstError();
            if (tokenError !== undefined) {
                this.assembledLine.error = tokenError;
            }
        }
    }

    private assembleOrThrow(): void {
        this.assembledLine.insideInsert = false;
        // Forget any next address from a previous pass, in case this line no longer sets one.
        this.assembledLine.clearNextAddress();
        this.assembledLine.copyrightText = undefined;

        // See if we're #inserting.
        if (this.pass.insertLine !== undefined && !ENDINSERT_RE.test(this.assembledLine.line)) {
            this.assembledLine.insideInsert = true;
            // The line is text, not tokens, so its tokenizer errors don't apply.
            this.readRawText = true;
            this.assembledLine.binary.length = 0;
            this.pushCharacters(this.assembledLine.line);
            // Newline:
            this.assembledLine.binary.push(10);
            return;
        }

        // Convenience.
        const thisAddress = this.assembledLine.address;

        // Clear out anything we put in previous passes.
        this.assembledLine.binary.length = 0;

        if (this.pass.sawEnd) {
            // Ignore all lines after "end".
            return;
        }
        if (this.pass.endedFile !== undefined) {
            if (this.assembledLine.fileInfo === this.pass.endedFile) {
                // Ignore the rest of an included file after its "end".
                return;
            }
            this.pass.endedFile = undefined;
        }

        // See if this line is disabled by an if/else.
        const enabledLine = this.pass.isEnabled();

        // What value to assign to the label we parse, if any.
        let labelValue: number | undefined;

        // Type of the symbol we're defining, if any.
        let symbolType = SymbolType.UNKNOWN;

        // Whether the symbol we're defining is a variable (defl or =), which may change value.
        let labelIsVariable = false;

        // Look for compiler directive. In a skipped section, skip it like any other line.
        const isDirective = this.tokenizer.found("#");
        if (isDirective) {
            if (enabledLine) {
                this.parseDirective();
            } else {
                this.tokenizer.skipToEndOfLine();
            }
            return;
        }

        // Look for MRAS's directives, like "*get" and "*list", in the first column.
        const firstToken = this.tokenizer.tokens[0];
        const isStarLine = firstToken !== undefined && firstToken.text === "*" && firstToken.begin === 0 &&
            firstToken.error === undefined;
        if (isStarLine) {
            if (enabledLine) {
                this.parseStarDirective();
            } else {
                this.tokenizer.skipToEndOfLine();
            }
            return;
        }

        // Look for label in the first column.
        let label: string | undefined;
        let originalSpelling: string | undefined;
        let labelIsGlobal = false;
        let labelInfo = this.tokenizer.readIdentifier(false, PositionRequirement.FIRST_COLUMN);
        if (labelInfo === undefined) {
            // A register or flag in the first column would be a label, but can't be one.
            const labelIndex = this.tokenizer.tokenIndex;
            const reservedLabel = this.tokenizer.readIdentifier(true, PositionRequirement.FIRST_COLUMN);
            const kind = reservedLabel === undefined ? undefined : reservedNameKind(reservedLabel.name);
            if (reservedLabel !== undefined && kind !== undefined) {
                // Skip the colon or colons ("hl::").
                if (this.tokenizer.found(":")) {
                    this.tokenizer.found(":");
                }
                const nextWord = this.tokenizer.readIdentifier(true)?.name;
                const startsMacro = nextWord !== undefined && PSEUDO_MACRO.has(nextWord);
                this.tokenizer.tokenIndex = labelIndex;
                if (startsMacro) {
                    // Let the macro definition report it, so that it also skips the body.
                    labelInfo = this.tokenizer.readIdentifier(true, PositionRequirement.FIRST_COLUMN);
                } else {
                    this.assembledLine.error = "\"" + reservedLabel.originalSpelling + "\" is a " + kind +
                        ", so it can't be a label";
                    return;
                }
            }
        }
        if (labelInfo !== undefined) {
            label = labelInfo.name;
            originalSpelling = labelInfo.originalSpelling;

            // By default assign it to current address, but can be overwritten
            // by .equ below.
            labelValue = thisAddress;

            // Parse optional colons.
            let labelHasColon = false;
            if (this.tokenizer.found(':')) {
                labelHasColon = true;
                if (this.tokenizer.found(':')) {
                    // Double colons indicate global symbols (not local to #local).
                    labelIsGlobal = true;
                }
            }

            // An instruction or directive in the first column is a label. That's almost always
            // a mistake (code pasted without its indentation), unless a command follows it.
            // (Macro names aren't checked here, since a later pass knows macros defined below.)
            if (!labelHasColon && this.isMnemonicOrDirective(label) && !this.atCommand()) {
                this.assembledLine.error = "\"" + originalSpelling + "\" in the first column is a label; " +
                    "indent it, or add a colon to keep it a label";
                return;
            }

            // Ignore labels on disabled lines. (We have to parse them above though.)
            if (!enabledLine) {
                label = undefined;
                labelValue = undefined;
                originalSpelling = undefined;
            }
        }

        // Parse mnemonic.
        let mnemonic: string | undefined = undefined;
        let shorthand: AssignmentShorthand | undefined = undefined;
        const mnemonicInfo = this.tokenizer.readIdentifier(false, PositionRequirement.NOT_FIRST_COLUMN);
        if (mnemonicInfo !== undefined) {
            mnemonic = directiveName(mnemonicInfo.name) ?? mnemonicInfo.name;
            this.assembledLine.mnemonicColumn = mnemonicInfo.column;
            const isSetDirective = mnemonic === "set" && labelInfo !== undefined && !this.operandsHaveComma();
            if (isSetDirective) {
                mnemonic = "defl";
            }
        } else {
            // Special check for "=", which is the same as "defl".
            let currentColumn = this.tokenizer.getCurrentColumn();
            if (currentColumn > 0 && this.tokenizer.found("=")) {
                mnemonic = "=";
                this.assembledLine.mnemonicColumn = currentColumn;
            } else if (currentColumn > 0) {
                // "x += 1", "x++", and so on.
                shorthand = this.readAssignmentShorthand();
                if (shorthand !== undefined) {
                    // Not a name that any directive or instruction uses.
                    mnemonic = "op=";
                    this.assembledLine.mnemonicColumn = currentColumn;
                }
            }
        }
        if (mnemonic !== undefined) {
            // We must parse the if/else/endif ones specially since they're only partially
            // affected by whether this line is enabled.
            if (PSEUDO_IF.has(mnemonic) || PSEUDO_IFDEF.has(mnemonic) || PSEUDO_IFCMP.has(mnemonic)) {
                if (enabledLine) {
                    // Parse the condition normally. If it has an error, open the if anyway (as
                    // false), so that its else and endif don't give more errors.
                    let condition = this.readIfCondition(mnemonic);
                    if (this.pass.passNumber === 1) {
                        this.assembledLine.firstPassCondition = condition;
                    } else if (this.assembledLine.firstPassCondition !== undefined &&
                        condition !== this.assembledLine.firstPassCondition) {

                        // Pass 1 expanded macros and includes along its branch, so we must take
                        // the same one, even though the symbols have since moved.
                        if (this.assembledLine.error === undefined) {
                            this.assembledLine.error = "if condition changed after the first pass; " +
                                "define its symbols above the if";
                        }
                        condition = this.assembledLine.firstPassCondition;
                    }
                    this.pass.conditionals.push(new Conditional(this.assembledLine, condition));
                } else {
                    // We're disabled, don't parse the condition, it might refer
                    // to a symbol we skipped over. But keep track of this if in
                    // the stack so we can properly deal with it at its else/endif.
                    this.tokenizer.skipToEndOfLine();
                    // Value doesn't matter:
                    this.pass.conditionals.push(new Conditional(this.assembledLine, false));
                }
                this.ensureEndOfLine();
                // The label is outside the if, so it's defined if the line before is enabled.
                this.defineConditionalLabel(labelInfo, enabledLine, labelIsGlobal, thisAddress);
                return;
            } else if (PSEUDO_ELSE.has(mnemonic)) {
                const c = this.pass.conditionals.at(-1);
                if (c === undefined) {
                    this.assembledLine.error = "else without if";
                    return;
                }
                if (c.sawElse) {
                    // A second else would flip the condition back, which is never what's meant.
                    this.assembledLine.error = "second else for the same if";
                    return;
                }
                c.sawElse = true;
                c.value = !c.value;
                this.ensureEndOfLine();
                // The label is defined whichever branch is taken, if the code around the if is enabled.
                const enclosingEnabled = this.pass.conditionals.slice(0, -1).every(conditional => conditional.value);
                this.defineConditionalLabel(labelInfo, enclosingEnabled, labelIsGlobal, thisAddress);
                return;
            } else if (PSEUDO_ENDIF.has(mnemonic)) {
                if (this.pass.conditionals.length === 0) {
                    this.assembledLine.error = "endif without if";
                    return;
                }
                this.pass.conditionals.pop();
                this.ensureEndOfLine();
                this.defineConditionalLabel(labelInfo, this.pass.isEnabled(), labelIsGlobal, thisAddress);
                return;
            }

            // Do no more processing if we're disabled.
            if (!enabledLine) {
                return;
            }

            if (PSEUDO_TITLE.has(mnemonic) || PSEUDO_PAGE.has(mnemonic) || PSEUDO_LIST_OPTIONS.has(mnemonic) ||
                PSEUDO_IGNORED_TEXT.has(mnemonic)) {

                // We don't do anything with these. Whatever follows is read as-is, since zmac
                // takes quotes, parentheses, or nothing, and a printed listing's options aren't ours.
                this.readRawText = true;
                this.tokenizer.readToEndOfLine();
            } else if (this.edtasm && PSEUDO_COM.has(mnemonic)) {
                this.parseCom();
            } else if (PSEUDO_LIST.has(mnemonic)) {
                this.parseList(mnemonic);
            } else if (PSEUDO_RSYM.has(mnemonic)) {
                this.assembledLine.error = "rsym isn't supported; #include the other program's equ lines instead";
                this.readRawText = true;
                this.tokenizer.readToEndOfLine();
                return;
            } else if (PSEUDO_ASSERT.has(mnemonic)) {
                const operandText = this.getOperandText(this.tokenizer.tokenIndex);
                const value = this.readExpressionUpdateError();
                // The first pass reads a forward reference as 0, so only the later passes check.
                if (this.pass.passNumber > 1 && value === 0 && this.assembledLine.error === undefined) {
                    this.assembledLine.error = "assertion failed: " + operandText;
                }
            } else if (PSEUDO_ERROR.has(mnemonic)) {
                // Rest of the line is not a string, just read it as-is.
                this.readRawText = true;
                const text = this.tokenizer.readToEndOfLine();
                // An empty message would look like no error to code that tests it for truth.
                this.assembledLine.error = text === "" ? "error directive" : text;
                return;
            } else if (PSEUDO_DEF_BYTES.has(mnemonic)) {
                while (true) {
                    const argTokenIndex = this.tokenizer.tokenIndex;
                    // An earlier item on this line may have set an error (such as a range error).
                    const errorBeforeString = this.assembledLine.error;
                    let s = this.readString();
                    if (s !== undefined && s.length === 1) {
                        this.tokenizer.tokenIndex = argTokenIndex;
                        // It's a single byte, might be part of an expression, re-parse it that way.
                        s = undefined;
                    }
                    if (s === undefined) {
                        if (this.assembledLine.error !== errorBeforeString) {
                            // Error parsing string.
                            return;
                        }
                        // Try some pre-defined names. These are only valid here.
                        s = this.parsePredefinedName();
                        if (s === undefined) {
                            // Try a normal expression.
                            const value = this.readExpression();
                            this.checkByte(value);
                            this.assembledLine.binary.push(lo(value));
                        }
                    }
                    if (s !== undefined) {
                        this.pushCharacters(s);
                    }
                    if (!this.tokenizer.found(',')) {
                        break;
                    }
                }

                if (mnemonic === ".asciz") {
                    // Terminating nul.
                    this.assembledLine.binary.push(0);
                }
            } else if (PSEUDO_DEF_WORDS.has(mnemonic)) {
                while (true) {
                    const value = this.readExpression();
                    this.checkWord(value);
                    this.assembledLine.binary.push(lo(value));
                    this.assembledLine.binary.push(hi(value));
                    if (!this.tokenizer.found(',')) {
                        break;
                    }
                }
            } else if (PSEUDO_DEF_LONGS.has(mnemonic)) {
                while (true) {
                    const value = this.readExpression();
                    this.checkRange(value, LONG_MIN, LONG_MAX, "a long");
                    this.assembledLine.binary.push(lo(value));
                    this.assembledLine.binary.push(hi(value));
                    this.assembledLine.binary.push(lo(value >> 16));
                    this.assembledLine.binary.push(hi(value >> 16));
                    if (!this.tokenizer.found(',')) {
                        break;
                    }
                }
            } else if (PSEUDO_DEF_THREES.has(mnemonic)) {
                while (true) {
                    const value = this.readExpression();
                    this.checkRange(value, THREE_BYTES_MIN, THREE_BYTES_MAX, "three bytes");
                    this.assembledLine.binary.push(lo(value));
                    this.assembledLine.binary.push(hi(value));
                    this.assembledLine.binary.push(lo(value >> 16));
                    if (!this.tokenizer.found(',')) {
                        break;
                    }
                }
            } else if (PSEUDO_EQU.has(mnemonic)) {
                const value = this.readExpression();
                if (label === undefined) {
                    this.assembledLine.error = "must have label for constant";
                } else {
                    // Remember constant.
                    labelValue = value;
                    symbolType = SymbolType.CONSTANT;
                    labelIsVariable = PSEUDO_DEFL.has(mnemonic);
                }
            } else if (shorthand !== undefined) {
                // The same as "label defl label op (expression)".
                if (label === undefined || originalSpelling === undefined) {
                    // Read the expression anyway, so that its own errors come first.
                    if (!shorthand.isIncrement) {
                        this.readExpression();
                    }
                    this.assembledLine.error = "must have label for constant";
                } else {
                    const oldValue = this.readSymbolValue(label, 0, originalSpelling);
                    const operand = shorthand.isIncrement ? 1 : this.readExpression();
                    labelValue = this.applyAssignmentOperator(shorthand.operator, oldValue, operand);
                    symbolType = SymbolType.CONSTANT;
                    labelIsVariable = true;
                }
            } else if (PSEUDO_MINMAX.has(mnemonic)) {
                const first = this.readExpression();
                if (!this.tokenizer.found(",")) {
                    throw new Error(mnemonic + " needs two values, separated by a comma");
                }
                const second = this.readExpression();
                if (label === undefined) {
                    this.assembledLine.error = "must have label for " + mnemonic;
                } else {
                    // Remember the variable, as "defl" does.
                    labelValue = mnemonic === "max" ? Math.max(first, second) : Math.min(first, second);
                    symbolType = SymbolType.CONSTANT;
                    labelIsVariable = true;
                }
            } else if (PSEUDO_PFIX.has(mnemonic)) {
                this.assembledLine.binary.push(mnemonic === "pfix" ? 0xDD : 0xFD);
            } else if (PSEUDO_ORG.has(mnemonic)) {
                const address = this.readExpression();
                this.checkAddress(address);
                this.assembledLine.nextAddress = address;
            } else if (PSEUDO_ALIGN.has(mnemonic)) {
                const align = this.readExpression();
                if (align <= 0) {
                    // In pass 1 a forward reference reads as 0, so only complain later. Don't align.
                    if (this.pass.passNumber > 1) {
                        this.assembledLine.error = "alignment value expected";
                    }
                } else {
                    // Unlike defs, align always writes bytes, as in zasm.
                    let fillChar = targetDefaultFill(this.pass.target);
                    if (this.tokenizer.found(",")) {
                        fillChar = this.readExpression();
                        this.checkByte(fillChar);
                        fillChar = lo(fillChar);
                    }

                    let address = thisAddress;
                    while ((address % align) !== 0) {
                        this.assembledLine.binary.push(fillChar);
                        address++;
                    }
                }
            } else if (PSEUDO_FILL.has(mnemonic)) {
                const token = this.tokenizer.getCurrentValidToken();
                const firstIsString = token !== undefined && token.tag === "string";
                const isDc = PSEUDO_DC.has(mnemonic);
                if (isDc && firstIsString && this.isLastOperand(this.tokenizer.tokenIndex)) {
                    this.defineHighBitString(mnemonic, token.value);
                    return;
                }
                if (firstIsString && token.value.length > 1) {
                    // A two-character string would be a 16-bit length, which is never what's meant.
                    this.assembledLine.error = isDc
                        ? mnemonic + " takes one string, or a length and a value"
                        : mnemonic + " takes a length, not a string (use db for text)";
                    return;
                }
                const length = this.readExpression();
                if (length < 0) {
                    // In pass 1 a forward reference reads as 0, so only complain later. Don't fill.
                    if (this.pass.passNumber > 1) {
                        this.assembledLine.error = "length cannot be negative";
                    }
                } else {
                    let fillChar: number | undefined;
                    if (this.tokenizer.found(",")) {
                        fillChar = this.readExpression();
                    }

                    if (fillChar === undefined) {
                        // Don't fill with zeros, just skip the bytes.
                        this.assembledLine.nextAddress = thisAddress + length;
                    } else {
                        this.checkByte(fillChar);
                        fillChar = lo(fillChar);

                        for (let i = 0; i < length; i++) {
                            this.assembledLine.binary.push(fillChar);
                        }
                    }
                }
            } else if (PSEUDO_MACRO.has(mnemonic)) {
                // Macro definition. Its parameters can have tags that aren't valid tokens
                // (such as "@x"), and its own messages say more about them.
                this.readRawText = true;
                const macroLabel = label;
                // The label is the macro's name, not a symbol.
                label = undefined;

                if (this.pass.passNumber > 1) {
                    // The first pass read the definition, so skip it, whether or not it had an error.
                    const endListingLineNumber = this.assembledLine.macroEndListingLineNumber;
                    if (endListingLineNumber !== undefined) {
                        this.pass.setListingLineNumber(endListingLineNumber);
                    }
                    return;
                }

                this.defineMacro(macroLabel);
                return;
            } else if (PSEUDO_ENDM.has(mnemonic)) {
                this.assembledLine.error = "endm outside of macro definition";
                return;
            } else if (PSEUDO_INCLUDE.has(mnemonic) || PSEUDO_IMPORT.has(mnemonic) || PSEUDO_INCBIN.has(mnemonic)) {
                this.parseFileWord(mnemonic);
            } else if (PSEUDO_END.has(mnemonic)) {
                // End of source file. See if there's an optional entry address or label.
                if (!this.tokenizer.isEndOfLine()) {
                    this.pass.asm.entryPoint = this.readExpression();
                }

                // In EDTASM mode, as in zmac, an "end" in an included file only ends that file.
                const isIncludedFile = this.assembledLine.fileInfo.includeLine !== undefined;
                if (this.edtasm && isIncludedFile) {
                    this.pass.endedFile = this.assembledLine.fileInfo;
                } else {
                    this.pass.sawEnd = true;
                }
            } else {
                this.processOpCode(mnemonic);
            }
        }

        // Make sure there's no extra junk.
        this.ensureEndOfLine();

        // If we're defining a new symbol, record it.
        if (label !== undefined && labelValue !== undefined && originalSpelling !== undefined) {
            this.defineSymbol(label, originalSpelling, labelValue, labelIsGlobal, symbolType, labelIsVariable);
        }
    }

    /**
     * Handles "com", in EDTASM mode: EDAS and MRAS's copyright notice for the CMD file. The text is the
     * rest of the line, read as it is, without a comment after a ";" that's outside quotes. It can be
     * written as '<text>', <text>, 'text' (where '' is a quote), or bare text. The line makes no bytes;
     * the text is saved in the line's copyrightText.
     */
    private parseCom(): void {
        this.readRawText = true;
        const rest = this.tokenizer.readToEndOfLine();

        // Drop a comment.
        let inQuote = false;
        let end = rest.length;
        for (let i = 0; i < rest.length; i++) {
            const ch = rest.charAt(i);
            if (ch === "'") {
                inQuote = !inQuote;
            } else if (ch === ";" && !inQuote) {
                end = i;
                break;
            }
        }
        let text = rest.substring(0, end).trim();

        // Unquote, turning '' into '. Without a closing quote, take the rest.
        if (text.startsWith("'")) {
            let unquoted = "";
            let i = 1;
            while (i < text.length) {
                if (text.charAt(i) !== "'") {
                    unquoted += text.charAt(i);
                    i++;
                } else if (text.charAt(i + 1) === "'") {
                    unquoted += "'";
                    i += 2;
                } else {
                    break;
                }
            }
            text = unquoted.trim();
        }
        if (text.startsWith("<") && text.endsWith(">")) {
            text = text.substring(1, text.length - 1).trim();
        }

        if (text === "") {
            this.assembledLine.error = "com needs the text";
        } else {
            this.assembledLine.copyrightText = text;
        }
    }

    /**
     * Handles "list" and "nolist". The line itself is always listed, so that a reader sees where
     * the listing stops and starts. As in zmac, "list" takes an optional expression, where a positive
     * value turns the listing on, a negative one turns it off, and 0 leaves it as it was. Unlike
     * zmac, "nolist" always turns it off.
     *
     * @param mnemonic the directive, in lower case, in PSEUDO_LIST.
     */
    private parseList(mnemonic: string): void {
        this.assembledLine.listed = true;
        if (this.edtasm && !PSEUDO_NOLIST.has(mnemonic) && (this.tokenizer.matches("on") || this.tokenizer.matches("off"))) {
            this.parseListOnOff();
        } else if (PSEUDO_NOLIST.has(mnemonic)) {
            this.pass.listed = false;
        } else if (this.tokenizer.isEndOfLine()) {
            this.pass.listed = true;
        } else {
            const value = this.readExpressionUpdateError();
            if (value > 0) {
                this.pass.listed = true;
            } else if (value < 0) {
                this.pass.listed = false;
            }
        }
    }

    /**
     * Handles a line that starts with "*" in the first column, as MRAS and its relatives (like
     * EDTASM and EDAS) write some directives, and as zmac's --mras mode reads them: "*get" and
     * "*include" include a file, "*list" takes "on" or "off", and "*mod" starts a module, which in
     * EDTASM mode gives a "?" in a name a new letter to stand for. The listing's page and title
     * directives, like "*eject", are ignored, as they are without the "*". Anything else is an
     * error, since a "*" doesn't start a comment.
     */
    private parseStarDirective(): void {
        const wordToken = this.tokenizer.tokens[1];
        const word = wordToken !== undefined && wordToken.tag === "identifier" && wordToken.begin === 1
            ? wordToken.text.toLowerCase()
            : undefined;
        this.tokenizer.tokenIndex = 2;
        if (word !== undefined && PSEUDO_INCLUDE.has("*" + word)) {
            this.parseFileWord("include");
            this.ensureEndOfLine();
        } else if (word === "list") {
            this.parseListOnOff();
        } else if (word === "mod") {
            this.pass.moduleName = nextModuleName(this.pass.moduleName);
            this.ensureEndOfLine();
        } else if (word !== undefined && (PSEUDO_PAGE.has(word) || PSEUDO_TITLE.has(word))) {
            this.readRawText = true;
            this.tokenizer.skipToEndOfLine();
        } else {
            this.assembledLine.error = "unknown \"*\" directive; a comment starts with \";\"";
            this.readRawText = true;
        }
    }

    /**
     * Reads "on" or "off" after "*list" (or after "list", in EDTASM mode), as in MRAS, and turns the
     * listing on or off. With neither, it's turned on.
     */
    private parseListOnOff(): void {
        this.assembledLine.listed = true;
        if (this.tokenizer.found("on") || this.tokenizer.isEndOfLine()) {
            this.pass.listed = true;
        } else if (this.tokenizer.found("off")) {
            this.pass.listed = false;
        } else {
            this.assembledLine.error = "list takes on or off";
            return;
        }
        this.ensureEndOfLine();
    }

    /**
     * Includes the files of a library directory that the program needs, in the first pass. A
     * file is needed if its name (without the extension, and in any case) is a symbol that's
     * used and not defined, either above or in the first column of a later line. After the
     * files, the directive is repeated, to include the files that those files need.
     *
     * @param dir the library directory, relative to the directory of this line's file.
     */
    private includeLibrary(dir: string): void {
        const fileInfo = this.assembledLine.fileInfo;
        const libraryDir = resolve(dirname(fileInfo.pathname), dir);
        const filenames = this.pass.asm.readDir(libraryDir);
        if (filenames === undefined) {
            this.assembledLine.error = "can't read directory \"" + libraryDir + "\"";
            return;
        }

        // The library's files by symbol name, in the directory's order.
        const filesByName = new Map<string, string[]>();
        for (const filename of filenames) {
            const parsedPath = parse(filename);
            if (LIBRARY_EXTS.has(parsedPath.ext.toLowerCase())) {
                const name = parsedPath.name.toLowerCase();
                const files = filesByName.get(name) ?? [];
                files.push(filename);
                filesByName.set(name, files);
            }
        }

        const includeLines: AssembledLine[] = [];
        const definedBelow = this.firstColumnNamesBelow();
        for (const [name, files] of filesByName) {
            const symbol = this.pass.globals().get(name);
            const needed = symbol !== undefined && symbol.definitions.length === 0 && !definedBelow.has(name);
            if (!needed) {
                continue;
            }
            if (files.length > 1) {
                if (this.assembledLine.error === undefined) {
                    this.assembledLine.error = "library has more than one file for \"" + name + "\": " +
                        files.join(", ");
                }
                continue;
            }
            const libraryFile = resolve(libraryDir, files[0]);
            if (this.pass.libraryFiles.has(libraryFile)) {
                // Included already, but it didn't define the symbol.
                continue;
            }
            this.pass.libraryFiles.add(libraryFile);
            includeLines.push(new AssembledLine(fileInfo, undefined, "#include \"" + resolve(dir, files[0]) + "\""));
            this.pass.libraryIncludeCount++;
        }

        if (includeLines.length > 0) {
            // The files may use more of the library, so look again after them.
            includeLines.push(new AssembledLine(fileInfo, undefined, "#include library \"" + dir + "\""));
            // These lines aren't in the source, so their errors (and those of the files they
            // include) roll up to this line.
            for (const includeLine of includeLines) {
                includeLine.expandedFrom = this.assembledLine;
                this.assembledLine.expandedTo.push(includeLine);
            }
            this.pass.insertLines(includeLines);
        }
    }

    /**
     * The names, in lower case, that start lines after this one in the first column: the labels
     * and constants that the program defines below this line, as far as the first pass has
     * read files in.
     */
    private firstColumnNamesBelow(): Set<string> {
        const names = new Set<string>();
        const lines = this.pass.asm.assembledLines;
        for (let i = this.assembledLine.listingLineNumber + 1; i < lines.length; i++) {
            const name = new AsmTokenizer(lines[i].line, this.edtasm)
                .readIdentifier(false, PositionRequirement.FIRST_COLUMN)?.name;
            if (name !== undefined) {
                names.add(name);
            }
        }
        return names;
    }

    /**
     * Reads a macro definition, in the first pass: the header on this line, then the body
     * up to "endm". The body is consumed even if the header has an error, so that it isn't
     * assembled as code, which would give more errors; but then the macro isn't defined.
     *
     * @param label the label on the line, which is the macro's name if there is one.
     */
    private defineMacro(label: string | undefined): void {
        let name: string | undefined;
        let tag: string;
        if (label !== undefined) {
            name = label;
            tag = "&";
        } else {
            name = this.tokenizer.readIdentifier(true)?.name;
            tag = "\\";
        }
        const params: string[] = [];
        const labels: string[] = [];

        if (name === undefined) {
            this.assembledLine.error = "must specify name of macro";
        } else {
            // Convert to lower case because all mnemonics are case-insensitive.
            name = name.toLowerCase();
            const isInstruction = getAsmInstructionTrie().tokens.has(name);
            const kind = reservedNameKind(name);
            if (kind !== undefined) {
                // It could be defined, but a call would read it as a register or flag.
                this.assembledLine.error = "\"" + name + "\" is a " + kind + ", so it can't be a macro name";
            } else if (isInstruction || directiveName(name) !== undefined || (this.edtasm && PSEUDO_COM.has(name))) {
                // A macro named after an instruction would replace it everywhere after, and one
                // named after a directive could never be called.
                this.assembledLine.error = "\"" + name + "\" is " +
                    (isInstruction ? "an instruction" : "a directive") + ", so it can't be a macro name";
            } else if (this.pass.asm.macros.has(name)) {
                this.assembledLine.error = "macro \"" + name + "\" already defined";
            } else {
                const parsedTag = this.readMacroParameters(tag, params, labels);
                if (parsedTag !== undefined) {
                    tag = parsedTag;
                    // Make sure there's no extra junk.
                    this.ensureEndOfLine();
                }
            }
        }

        // Eat rest of macro. A definition inside it is an error, but its endm must not end this one.
        const macroListingLineNumber = this.assembledLine.listingLineNumber;
        let endmListingLineNumber: number | undefined = undefined;
        const lines: string[] = [];
        let nestedDepth = 0;
        let hasNestedDefinition = false;
        while (true) {
            const assembledLine = this.pass.getNextLine();
            if (assembledLine === undefined) {
                break;
            }

            const lineParser = new LineParser(this.pass, assembledLine);
            // TODO check to make sure macro doesn't contain a # directive, unless the tag is
            // # and the directive is one of the param names.
            const token = lineParser.tokenizer.readIdentifier(false)?.name;
            if (token !== undefined && PSEUDO_ENDM.has(token)) {
                if (nestedDepth === 0) {
                    endmListingLineNumber = assembledLine.listingLineNumber;
                    break;
                }
                nestedDepth -= 1;
            } else {
                // Either "macro name" or "name macro".
                const secondToken = lineParser.tokenizer.readIdentifier(false)?.name;
                const startsDefinition = (token !== undefined && PSEUDO_MACRO.has(token)) ||
                    (secondToken !== undefined && PSEUDO_MACRO.has(secondToken));
                if (startsDefinition) {
                    nestedDepth += 1;
                    hasNestedDefinition = true;
                    if (assembledLine.error === undefined) {
                        assembledLine.error = "macros can't be defined inside macros";
                    }
                }
            }

            lines.push(assembledLine.line);
        }
        // Lines inserted later in this pass (by includes and macro calls) all come after this point,
        // so the listing line number stays valid in later passes.
        this.assembledLine.macroEndListingLineNumber = endmListingLineNumber === undefined
            ? this.pass.asm.assembledLines.length
            : endmListingLineNumber + 1;

        if (endmListingLineNumber === undefined) {
            if (this.assembledLine.error === undefined) {
                this.assembledLine.error = "macro has no endm";
            }
            return;
        }

        if (name !== undefined && this.assembledLine.error === undefined && !hasNestedDefinition) {
            this.pass.asm.macros.set(name, new Macro(name, tag, params, labels,
                macroListingLineNumber, endmListingLineNumber, lines));
        }
    }

    /**
     * Reads a macro parameter's tag character, if there is one. "\\" isn't valid elsewhere, so
     * it's an error token, and "@" alone is a name, but here they're tags. (A "." or "@" tag
     * followed by a name is read as part of the name, and split off by the caller.)
     *
     * @return the tag, or undefined if the parameter doesn't start with one.
     */
    private readMacroTag(): string | undefined {
        const token = this.tokenizer.getCurrentToken();
        if (token !== undefined && (token.tag === "error" || token.tag === "identifier") &&
            (token.text === "@" || token.text === "\\")) {
            this.tokenizer.tokenIndex += 1;
            return token.text;
        }
        return this.tokenizer.foundAnyOf(MACRO_TAGS);
    }

    /**
     * Reads the parameters of a macro definition's header, if any, into the arrays.
     *
     * @param defaultTag the tag to use if the parameters don't choose one.
     * @param params where to put the ordinary parameters' names.
     * @param labels where to put the label ("?") parameters' names.
     * @return the tag, or undefined if there's an error, which is set on the line.
     */
    private readMacroParameters(defaultTag: string, params: string[], labels: string[]): string | undefined {
        let tag = defaultTag;
        if (this.tokenizer.isEndOfLine()) {
            return tag;
        }

        // The first ordinary parameter may choose the tag; it's okay to not have one.
        // The others use it, with or without writing it. "?" is reserved for labels,
        // which may come anywhere, even first.
        let tagChosen = false;
        do {
            let paramTag: string | undefined;
            let param: string | undefined;
            const token = this.tokenizer.getCurrentToken();
            const dollarParam = token === undefined ? null : /^\$([a-z_][a-z0-9_]*)$/i.exec(token.text);
            if (dollarParam !== null && (token?.tag === "identifier" || token?.tag === "number")) {
                // A "$" tag and its name, like "$x" or "$ab", are read as one word, since that's
                // how a hex number starts.
                this.tokenizer.tokenIndex += 1;
                paramTag = "$";
                param = dollarParam[1].toLowerCase();
            } else {
                paramTag = this.readMacroTag();
                param = this.tokenizer.readIdentifier(true)?.name;
            }
            if (param === undefined) {
                this.assembledLine.error = "expected macro parameter name";
                return undefined;
            }
            if (paramTag === undefined && param.length > 1 && (param.startsWith(".") || param.startsWith("@"))) {
                // A name can start with a period or "@", so ".x" is read as one name. Here it's the tag.
                paramTag = param[0];
                param = param.substring(1);
            }

            if (paramTag !== "?") {
                const thisTag = paramTag ?? tag;
                if (!tagChosen) {
                    tag = thisTag;
                    tagChosen = true;
                } else if (thisTag !== tag) {
                    this.assembledLine.error = "Inconsistent tags in macro: " + tag + " and " + thisTag;
                    return undefined;
                }
            }

            if (paramTag === "?") {
                labels.push(param);
            } else {
                params.push(param);
            }
        } while (this.tokenizer.found(","));

        return tag;
    }

    /**
     * Reads the operands of an "if" or one of its variants and returns whether the condition is
     * true. If the operands have an error, sets the line's error and returns false.
     *
     * @param mnemonic the directive, in lower case, in PSEUDO_IF, PSEUDO_IFDEF, or PSEUDO_IFCMP.
     */
    private readIfCondition(mnemonic: string): boolean {
        if (PSEUDO_IFDEF.has(mnemonic)) {
            const identifierInfo = this.tokenizer.readIdentifier(false);
            if (identifierInfo === undefined) {
                if (this.assembledLine.error === undefined) {
                    this.assembledLine.error = mnemonic + " needs a symbol name";
                }
                return false;
            }
            const symbolInfo = this.findSymbolDefinedAbove(identifierInfo.name);
            if (symbolInfo !== undefined && this.pass.passNumber === 1) {
                // The symbol is used here. Don't record a name that isn't defined, since that's not an error.
                symbolInfo.references.push(new SymbolAppearance(symbolInfo,
                    this.assembledLine, identifierInfo.column, symbolInfo.references.length));
            }
            const isDefined = symbolInfo !== undefined || this.isMacroDefinedAbove(identifierInfo.name);
            return isDefined === (mnemonic === "ifdef");
        } else if (PSEUDO_IFCMP.has(mnemonic)) {
            const first = this.readExpressionUpdateError();
            if (!this.tokenizer.found(",")) {
                if (this.assembledLine.error === undefined) {
                    this.assembledLine.error = mnemonic + " needs two values, separated by a comma";
                }
                return false;
            }
            const second = this.readExpressionUpdateError();
            switch (mnemonic) {
                case "ifeq":
                    return first === second;
                case "ifne":
                    return first !== second;
                case "iflt":
                    return first < second;
                case "ifgt":
                    return first > second;
                default:
                    throw new Error("internal error reading condition of " + mnemonic);
            }
        } else {
            return this.readExpressionUpdateError() !== 0;
        }
    }

    /**
     * The symbol of this name that's defined on a line above this one, in the current scope or
     * an enclosing one, or is predefined, or undefined if there's none. A definition below doesn't
     * count, in any pass, so the answer is the same in every pass. Records no reference to the name.
     *
     * @param name the name, in lower case.
     */
    private findSymbolDefinedAbove(name: string): SymbolInfo | undefined {
        const lineNumber = this.assembledLine.listingLineNumber;
        for (let scope: Scope | undefined = this.pass.locals(); scope !== undefined; scope = scope.parent) {
            const symbolInfo = scope.get(name);
            const isDefined = symbolInfo !== undefined && symbolInfo.definitions.some(definition =>
                definition.assembledLine === undefined || definition.assembledLine.listingLineNumber < lineNumber);
            if (isDefined) {
                return symbolInfo;
            }
        }
        return undefined;
    }

    /**
     * Whether a macro of this name is defined on a line above this one.
     *
     * @param name the name, in lower case.
     */
    private isMacroDefinedAbove(name: string): boolean {
        const macro = this.pass.asm.macros.get(name);
        return macro !== undefined && macro.macroListingLineNumber < this.assembledLine.listingLineNumber;
    }

    /**
     * Defines the label of an if, else, or endif line, as the address, if there is one and the
     * code around the if is enabled. The label belongs to that code, not to either branch.
     *
     * @param labelInfo the label read from the first column, if any.
     * @param enclosingEnabled whether the code around the if is enabled.
     * @param isGlobal whether it's global even inside a #local ("label::").
     * @param address the line's address.
     */
    private defineConditionalLabel(labelInfo: { name: string, originalSpelling: string } | undefined,
                                   enclosingEnabled: boolean, isGlobal: boolean, address: number): void {
        if (labelInfo !== undefined && enclosingEnabled) {
            this.defineSymbol(labelInfo.name, labelInfo.originalSpelling, address, isGlobal,
                SymbolType.UNKNOWN, false);
        }
    }

    /**
     * Records the definition of a symbol on this line: a label, or a constant or variable.
     *
     * @param name the symbol's name, in lower case.
     * @param originalSpelling the name as written, for messages.
     * @param value the symbol's value.
     * @param isGlobal whether it's global even inside a #local ("label::").
     * @param symbolType the kind of symbol, or UNKNOWN to leave it as it is.
     * @param isVariable whether it's a variable (defl or =), which may change value.
     */
    private defineSymbol(name: string, originalSpelling: string, value: number, isGlobal: boolean,
                         symbolType: SymbolType, isVariable: boolean): void {
        const scope = isGlobal ? this.pass.globals() : this.pass.locals();
        let symbolInfo = scope.get(name);
        if (symbolInfo !== undefined) {
            // Check if value is changing.
            if (symbolInfo.definitions.length > 0 && symbolInfo.value !== value) {
                symbolInfo.changesValue = true;
            }
            // Only a variable may change value. Check in the later passes (errors from all but
            // the last are discarded, and in the last the values are final), and only against
            // this pass's definitions, so that a predefined symbol may be redefined.
            const last = symbolInfo.lastDefinition;
            const changesConstant = this.pass.passNumber > 1 &&
                last !== undefined &&
                last.pass === this.pass &&
                last.value !== value &&
                !(last.isVariable && isVariable);
            if (changesConstant && this.assembledLine.error === undefined) {
                this.assembledLine.error = originalSpelling + " is already defined with a different value";
            }
            symbolInfo.value = value;
        } else {
            symbolInfo = new SymbolInfo(name, originalSpelling, value);
            scope.set(symbolInfo);
        }
        // Not only for a new symbol, since a reference above the definition already made it.
        if (symbolType !== SymbolType.UNKNOWN) {
            symbolInfo.type = symbolType;
        }
        if (this.pass.passNumber === 1) {
            symbolInfo.definitions.push(new SymbolAppearance(
                symbolInfo, this.assembledLine, 0, symbolInfo.definitions.length));
        }
        // A line with an error may not have meant to define the symbol, as when "k set 5"
        // fails and defines k as an address, so don't hold the next definition to it.
        if (this.assembledLine.error === undefined) {
            symbolInfo.lastDefinition = {
                pass: this.pass,
                value: value,
                isVariable: isVariable,
            };
        }
    }

    // Parse a pre-defined name that stands for a string, returning its value.
    private parsePredefinedName(): string | undefined {
        const name = this.tokenizer.foundAnyOf(["__date__", "__time__", "__file__"]);
        if (name === undefined) {
            return undefined;
        }

        let value: string | undefined = undefined;

        // https://k1.spdns.de/Develop/Projects/zasm/Documentation/z54.htm
        switch (name) {
            case "__date__": {
                const date = new Date();
                value = date.getFullYear() + "-" + (date.getMonth() + 1).toString().padStart(2, "0") + "-" +
                    date.getDate().toString().padStart(2, "0");
                break;
            }

            case "__time__": {
                const date = new Date();
                value = date.getHours().toString().padStart(2, "0") + ":" +
                    date.getMinutes().toString().padStart(2, "0") + ":" +
                    date.getSeconds().toString().padStart(2, "0");
                break;
            }

            case "__file__":
                value = this.assembledLine.fileInfo.pathname;
                break;
        }

        if (value === undefined) {
            throw new Error("internal error getting predefined name " + name);
        }

        return value;
    }

    // Make sure there's no junk at the end of the line.
    private ensureEndOfLine(): void {
        const token = this.tokenizer.ensureEndOfLine();
        if (token !== undefined && this.assembledLine.error === undefined) {
            this.assembledLine.error = "syntax error (\"" + token.text + "\")";
        }
    }

    /**
     * Read the filename of an include or insert, in quotes or bare. Bare text isn't tokens, so
     * the line's token errors are ignored when it's used.
     *
     * @return the filename as written, or undefined if there's none (with no error set unless the
     * string was malformed).
     */
    private readFilename(): string | undefined {
        const result = this.tokenizer.readFilename();
        if (result === undefined) {
            return undefined;
        }
        if (!result.quoted) {
            this.readRawText = true;
        }
        return result.filename;
    }

    /**
     * Handle a directive that takes a filename: "include", "read", "maclib", "import", and
     * "incbin" (as words or after a "#"), and "insert" with a filename.
     *
     * @param word the directive, in lower case and without any "#", dot, or "*".
     */
    private parseFileWord(word: string): void {
        const filename = this.readFilename();
        if (filename === undefined) {
            if (this.assembledLine.error === undefined) {
                this.assembledLine.error = PSEUDO_INCBIN.has(word) || word === "insert"
                    ? "must specify pathname of file to insert"
                    : "missing included filename";
            }
        } else if (PSEUDO_INCBIN.has(word) || word === "insert") {
            this.insertBinaryFile(filename);
        } else if (PSEUDO_IMPORT.has(word)) {
            this.importFile(filename);
        } else if (PSEUDO_MACLIB.has(word)) {
            this.includeFile(filename + ".lib");
        } else {
            this.includeFile(filename);
        }
    }

    /**
     * Includes a source file, in the first pass: its lines are inserted after this line. Errors if
     * the file includes itself, nests too deep, or can't be read.
     *
     * @param filename the filename as written, relative to the directory of this line's file.
     */
    private includeFile(filename: string): void {
        if (this.pass.passNumber !== 1) {
            return;
        }
        const fileInfo = this.assembledLine.fileInfo;
        if (fileInfo.depth >= MAX_INCLUDE_DEPTH) {
            this.assembledLine.error = "includes nested more than " + MAX_INCLUDE_DEPTH + " deep";
            return;
        }
        for (const includePathname of this.includePathnames(filename)) {
            if (fileInfo.isWithin(includePathname)) {
                this.assembledLine.error = includePathname + " includes itself";
                return;
            }
            const sourceFile = this.pass.asm.loadSourceFile(includePathname, this.assembledLine);
            if (sourceFile !== undefined) {
                this.pass.asm.broughtInFiles.add(normalize(includePathname));
                // Insert the included lines right in our listing.
                this.pass.insertLines(sourceFile.assembledLines);
                return;
            }
        }
        this.assembledLine.error = "cannot read file " + resolve(dirname(fileInfo.pathname), filename);
    }

    /**
     * The pathnames that an included filename may name, best first: the name as written, then, for
     * a TRS-80 program's "*get", its host form (see trs80Filename()), then for each of those a file
     * in the same directory whose name differs only in case.
     *
     * @param filename the filename as written, relative to the directory of this line's file.
     */
    private includePathnames(filename: string): string[] {
        const dir = dirname(this.assembledLine.fileInfo.pathname);
        const pathnames = [resolve(dir, filename)];
        const hostFilename = trs80Filename(filename);
        if (hostFilename !== filename) {
            pathnames.push(resolve(dir, hostFilename));
        }
        for (const pathname of pathnames.slice()) {
            const name = basename(pathname).toLowerCase();
            const fileDir = dirname(pathname);
            for (const entry of this.pass.asm.readDir(fileDir) ?? []) {
                if (entry.toLowerCase() === name) {
                    pathnames.push(resolve(fileDir, entry));
                }
            }
        }
        return [...new Set(pathnames)];
    }

    /**
     * Includes a source file like includeFile(), unless it has already been brought in by any
     * include, in which case it does nothing. Files are compared by their resolved paths, in any
     * of the forms that includeFile() tries.
     *
     * @param filename the filename as written, relative to the directory of this line's file.
     */
    private importFile(filename: string): void {
        if (this.pass.passNumber !== 1) {
            return;
        }
        const alreadyBroughtIn = this.includePathnames(filename)
            .some(pathname => this.pass.asm.broughtInFiles.has(normalize(pathname)));
        if (!alreadyBroughtIn) {
            this.includeFile(filename);
        }
    }

    /**
     * Adds the bytes of a binary file to this line.
     *
     * @param pathname the file, relative to the directory of this line's file.
     */
    private insertBinaryFile(pathname: string): void {
        // Pathname is relative to including file.
        const resolvedPathname = resolve(dirname(this.assembledLine.fileInfo.pathname), pathname);

        // Load the file.
        const binary = this.pass.asm.fileSystem.readBinaryFile(resolvedPathname);
        if (binary === undefined) {
            this.assembledLine.error = "file \"" + resolvedPathname + "\" not found";
            return;
        }

        this.assembledLine.binary.push(...binary);
    }

    private parseDirective(): void {
        const directive = this.tokenizer.readIdentifier(true)?.name;
        if (directive === undefined || directive === "") {
            this.assembledLine.error = "must specify directive after #";
            return;
        }

        switch (directive) {
            case "target":
                const target = this.tokenizer.readIdentifier(false)?.name;
                if (target === "bin" || target === "rom") {
                    this.pass.target = target;
                } else {
                    if (target === undefined) {
                        const quotedTarget = this.readString();
                        if (quotedTarget !== undefined) {
                            this.assembledLine.error = "target \"" + quotedTarget + "\" must not be in quotes";
                        } else if (this.assembledLine.error === undefined) {
                            this.assembledLine.error = "must specify target";
                        }
                    } else {
                        this.assembledLine.error = "unknown target " + target;
                    }
                    return;
                }
                break;

            case "code":
                const segmentName = this.tokenizer.readIdentifier(true)?.name;
                if (segmentName === undefined) {
                    this.assembledLine.error = "segment name expected";
                } else if (this.tokenizer.found(',')) {
                    if (this.tokenizer.found("*")) {
                        // Keep start address unchanged.
                    } else {
                        this.assembledLine.nextAddress = this.readExpression();
                    }

                    if (this.tokenizer.found(',')) {
                        // The length is read but not used.
                        this.readExpression();
                    }
                }
                break;

            case "include": {
                const filenameIndex = this.tokenizer.tokenIndex;
                const token = this.tokenizer.readIdentifier(false)?.name;
                if (token === "library") {
                    const dir = this.readString();
                    if (dir === undefined) {
                        this.assembledLine.error = "missing library directory";
                    } else if (this.pass.passNumber === 1) {
                        this.includeLibrary(dir);
                    }
                } else {
                    // Not "library", so it's a filename, which may be bare text.
                    this.tokenizer.tokenIndex = filenameIndex;
                    const filename = this.readFilename();
                    if (filename === undefined) {
                        if (this.assembledLine.error === undefined) {
                            this.assembledLine.error = "missing included filename";
                        }
                    } else {
                        this.includeFile(filename);
                    }
                }
                break;
            }

            case "local":
                this.pass.enterScope();
                this.pass.localLines.push(this.assembledLine);
                break;

            case "endlocal":
                // When we leave a scope, we must push symbols that are both references and undefined out
                // to the outer scope, since that's where they might be defined.
                const scope = this.pass.locals();
                if (scope.parent === undefined) {
                    this.assembledLine.error = "#endlocal without #local";
                } else {
                    for (const [identifier, symbol] of scope.symbols) {
                        if (symbol.references.length > 0 && symbol.definitions.length === 0) {
                            // TODO are we permitted to do this while iterating through it?
                            scope.remove(identifier);

                            // Merge with this symbol in the parent, if any.
                            const parentSymbol = scope.parent.get(identifier);
                            if (parentSymbol === undefined) {
                                // Doesn't exist in parent.
                                scope.parent.set(symbol);
                            } else {
                                // Already exists in parent, move references there.
                                for (let i = 0; i < symbol.references.length; i++) {
                                    const ref = symbol.references[i];
                                    parentSymbol.references.push(new SymbolAppearance(parentSymbol,
                                        ref.assembledLine, ref.column, parentSymbol.references.length));
                                }
                            }
                        }
                    }
                    this.pass.leaveScope();
                    this.pass.localLines.pop();
                }
                break;

            case "insert": {
                // If we're missing a filename, then it's the start of an insert section, which ends with #endinsert.
                if (this.tokenizer.isEndOfLine()) {
                    this.pass.insertLine = this.assembledLine;
                    break;
                }

                this.parseFileWord("insert");
                break;
            }

            case "endinsert":
                if (this.pass.insertLine !== undefined) {
                    this.pass.insertLine = undefined;
                } else {
                    this.assembledLine.error = "#endinsert without #insert";
                }
                break;

            default:
                this.assembledLine.error = "unknown directive #" + directive;
                break;
        }

        // Make sure there's no extra junk.
        this.ensureEndOfLine();
    }

    /**
     * Process a macro or normal Z80 mnemonic.
     */
    private processOpCode(mnemonic: string): void {
        // See if we should expand a macro.
        const macro = this.pass.asm.macros.get(mnemonic);
        if (macro !== undefined) {
            // The arguments are read as raw text, not tokens.
            this.readRawText = true;
            if (this.pass.passNumber > 1) {
                // We expand on pass 1, so just check for error here.
                if (this.assembledLine.listingLineNumber > macro.endmListingLineNumber) {
                    // Valid, used after definition. Skip macro call.
                    this.tokenizer.skipToEndOfLine();
                    return;
                } else {
                    // Ignore, will probably be an error below.
                }
            } else {
                // Pass 1, expand macro.

                // Parse arguments.
                let args: string[];
                try {
                    args = this.tokenizer.readMacroArgs();
                } catch (e: any) {
                    this.assembledLine.error = e.message;
                    return;
                }

                // Make sure we got the right number. EDTASM mode lets a call leave out trailing
                // arguments, which are empty, and "%%" in the body is the number given.
                const argCount = args.length;
                if (this.edtasm && args.length < macro.params.length) {
                    args = [...args];
                    while (args.length < macro.params.length) {
                        args.push("");
                    }
                }
                if (args.length < macro.params.length) {
                    // Give name of argument as hint to what to type next.
                    this.assembledLine.error = "macro missing \"" + macro.params[args.length] + "\" argument";
                    return;
                }
                if (args.length > macro.params.length) {
                    this.assembledLine.error = "macro got too many arguments (" + args.length +
                        " instead of " + macro.params.length + ")";
                    return;
                }

                // Stop runaway recursion.
                let depth = 0;
                for (let line = this.assembledLine.expandedFrom; line !== undefined; line = line.expandedFrom) {
                    depth += 1;
                }
                if (depth >= MAX_MACRO_DEPTH) {
                    this.assembledLine.error = "macro calls nested more than " + MAX_MACRO_DEPTH + " deep";
                    return;
                }
                this.pass.macroLineCount += macro.lines.length;
                if (this.pass.macroLineCount > MAX_MACRO_LINES) {
                    this.assembledLine.error = "macros expanded to more than " + MAX_MACRO_LINES + " lines";
                    return;
                }

                // Come up with unique labels.
                const labels: string[] = [];
                for (const label of macro.labels) {
                    labels.push("tmp" + this.pass.labelCounter++);
                }
                // Insert the macro, expanding the parameters.
                const assembledLines = macro.lines.map((line) => {
                    const a = new AssembledLine(this.assembledLine.fileInfo, undefined,
                        this.performMacroSubstitutions(line, macro, args, argCount, labels));
                    a.expandedFrom = this.assembledLine;
                    this.assembledLine.expandedTo.push(a);
                    return a;
                });
                this.pass.insertLines(assembledLines);
                return;
            }
        }

        // See if it's a Z80 mnemonic.
        const trieOrUndefined = getAsmInstructionTrie().tokens.get(mnemonic);
        if (trieOrUndefined === undefined) {
            this.assembledLine.error = "unknown mnemonic \"" + mnemonic + "\"";
            if (this.tokenizer.matches(":")) {
                this.assembledLine.error += " (if it's a label, unindent it)";
            }
            return;
        }
        const rootTrie = trieOrUndefined;
        let trie = rootTrie;

        // Index of the first operand token, for error messages.
        const firstOperandIndex = this.tokenizer.tokenIndex;

        // Map from template operand like "nnnn" to the value of the expression we parsed at that location.
        const args = new Map<OpcodeTemplateOperand, number>();

        // Descend down the trie.
        while (true) {
            const token = this.tokenizer.getCurrentValidToken();
            if (token === undefined || token.tag === "comment") {
                // End of line.
                if (trie.variant !== undefined) {
                    // Found variant. Generate opcodes.
                    this.assembledLine.binary = [];
                    for (const op of trie.variant.opcodes) {
                        if (typeof op === "number") {
                            this.assembledLine.binary.push(op);
                        } else {
                            const value = args.get(op);
                            if (value === undefined) {
                                // Internal error.
                                throw new Error("did not find arg " + op);
                            }
                            switch (op) {
                                case "nn":
                                    this.checkByte(value);
                                    this.assembledLine.binary.push(lo(value));
                                    break;

                                case "dd":
                                    // EDTASM takes an offset of 128 to 255 as its signed byte.
                                    this.checkIndexOffset(this.edtasm && value >= 128 && value <= 255
                                        ? value - 256 : value);
                                    this.assembledLine.binary.push(lo(value));
                                    break;

                                case "offset":
                                    // Already range-checked where it was computed.
                                    this.assembledLine.binary.push(lo(value));
                                    break;

                                case "nnnn":
                                    this.checkWord(value);
                                    this.assembledLine.binary.push(lo(value));
                                    this.assembledLine.binary.push(hi(value));
                                    break;
                            }
                        }
                    }

                    this.assembledLine.variant = trie.variant;
                    return;
                } else {
                    // Syntax error, end of line without finding variant.
                    // TODO provide list of available tokens for IDE auto-complete.
                    this.setNoVariantError(mnemonic, firstOperandIndex, rootTrie, trie, true);
                    return;
                }
            } else {
                const text = token.text.toLowerCase();
                // An operand like "(2+3)*4" is a value, not a memory reference, if the
                // instruction takes a value here.
                const isParenthesizedValue = text === "(" && trie.expression !== undefined &&
                    this.parenthesisContinuesOperand(token.tag);
                const subtrie = isParenthesizedValue
                    ? undefined
                    : trie.tokens.get(INDEX_HALF_ALIASES.get(text) ?? text);
                if (subtrie !== undefined) {
                    // Eat this token.
                    trie = subtrie;
                    this.tokenizer.tokenIndex += 1;
                } else if (trie.expression === undefined) {
                    // Can't accept expression here.
                    this.setNoVariantError(mnemonic, firstOperandIndex, rootTrie, trie, false);
                    return;
                } else {
                    // No explicit token. Try an expression.
                    if (trie.expression instanceof Map) {
                        const value = this.readExpressionUpdateError();
                        const subtrie = trie.expression.get(value);
                        if (subtrie !== undefined) {
                            // Eat expression and continue.
                            trie = subtrie;
                        } else {
                            this.assembledLine.error = value + " is not a valid value for " + mnemonic +
                                describeAllowedValues([...trie.expression.keys()]);
                            return;
                        }
                    } else {
                        if (args.has(trie.expression.expr)) {
                            // Internal error.
                            throw new Error("multiple expressions for arg " + trie.expression.expr);
                        }
                        let value: number;
                        if (trie.expression.expr === "dd") {
                            // For "dd", allow no expression, or any expression that starts with + or -.
                            if (token.text === ")") {
                                value = 0;
                            } else if (token.text === "+" || token.text === "-") {
                                value = this.readExpressionUpdateError();
                            } else {
                                this.assembledLine.error = "invalid expression for +dd offset";
                                return;
                            }
                        } else {
                            // For other template operands, just parse expression normally.
                            value = this.readExpressionUpdateError();
                        }
                        if (trie.expression.expr === "offset") {
                            // Compute relative offset, make sure it's not too far.
                            const offset = value - this.assembledLine.address - this.assembledLine.binary.length - 2;
                            if (this.pass.passNumber > 1 && (offset < -128 || offset > 127)) {
                                // Too far for relative jump.
                                const excess = offset < -128 ? -128 - offset : offset - 127;
                                if (this.assembledLine.error === undefined) {
                                    this.assembledLine.error = "destination is too far by " + excess + " byte" +
                                        (excess === 1 ? "" : "s") + " for relative jump";
                                    if (mnemonic === "jr") {
                                        this.assembledLine.error += "; use jp";
                                    }
                                }
                                // Continue or the assembled code is mangled.
                                value = 0;
                            } else {
                                value = offset;
                            }
                        }
                        args.set(trie.expression.expr, value);
                        trie = trie.expression.trieNode;
                    }
                }
            }
        }
    }

    /**
     * The operands of this line as written, from the token at the given index to the
     * comment or the end of the line, without trailing whitespace. Empty if there are none.
     */
    private getOperandText(firstOperandIndex: number): string {
        const tokens = this.tokenizer.tokens;
        if (firstOperandIndex >= tokens.length || tokens[firstOperandIndex].tag === "comment") {
            return "";
        }
        let lastIndex = firstOperandIndex;
        while (lastIndex + 1 < tokens.length && tokens[lastIndex + 1].tag !== "comment") {
            lastIndex += 1;
        }
        return this.tokenizer.line.substring(tokens[firstOperandIndex].begin, tokens[lastIndex].end).trimEnd();
    }

    /**
     * Whether the operand that starts with the current token, an open parenthesis, goes on
     * after its matching close parenthesis, as in "(2+3)*4", rather than ending there (at the
     * end of the line or at a comma), as a memory reference like "(hl)" or "(5)" does. False
     * if the parenthesis isn't matched, so that the memory reference reports it.
     *
     * @param tag the tag of the current token, so that a "(" in a string isn't counted.
     */
    private parenthesisContinuesOperand(tag: string): boolean {
        if (tag !== "symbol") {
            return false;
        }
        const tokens = this.tokenizer.tokens;
        let depth = 0;
        for (let i = this.tokenizer.tokenIndex; i < tokens.length; i++) {
            const token = tokens[i];
            if (token.tag === "symbol" && token.text === "(") {
                depth += 1;
            } else if (token.tag === "symbol" && token.text === ")") {
                depth -= 1;
                if (depth === 0) {
                    const next = tokens[i + 1];
                    const endsOperand = next === undefined || next.tag === "comment" ||
                        (next.tag === "symbol" && next.text === ",");
                    return !endsOperand;
                }
            }
        }
        return false;
    }

    /**
     * Whether the token at the index is the last one on the line, not counting a comment.
     */
    private isLastOperand(tokenIndex: number): boolean {
        const tokens = this.tokenizer.tokens;
        return tokenIndex + 1 >= tokens.length || tokens[tokenIndex + 1].tag === "comment";
    }

    /**
     * Stores the string, which is the current token, with the high bit of its last character
     * set, as zmac's and M80's "dc" does. A common way to end a string in TRS-80 code.
     *
     * @param mnemonic the directive's spelling, for the message.
     * @param text the string.
     */
    private defineHighBitString(mnemonic: string, text: string): void {
        this.tokenizer.tokenIndex += 1;
        if (text.length === 0) {
            this.assembledLine.error = mnemonic + " needs at least one character";
            return;
        }
        for (let i = 0; i < text.length; i++) {
            const ch = text.charCodeAt(i);
            this.checkByte(ch);
            const isLast = i === text.length - 1;
            this.assembledLine.binary.push(lo(isLast ? ch | 0x80 : ch));
        }
    }

    /**
     * If the line continues with an assignment shorthand ("+=", "-=", "*=", "/=", "%=", "&=", "|=",
     * "^=", "&&=", "||=", "<<=", ">>=", "++", or "--"), skips it and returns it. The characters of
     * the operator must be adjacent, so "+ =" isn't one. Returns undefined, and doesn't move the
     * tokenizer, if it isn't there.
     */
    private readAssignmentShorthand(): AssignmentShorthand | undefined {
        const tokens = this.tokenizer.tokens;
        const index = this.tokenizer.tokenIndex;
        const first = tokens[index];
        const second = tokens[index + 1];
        if (first === undefined || first.tag !== "symbol" || first.error !== undefined) {
            return undefined;
        }

        // "++" and "--".
        const isIncrement = (first.text === "+" || first.text === "-") && second !== undefined &&
            second.tag === "symbol" && second.text === first.text && second.begin === first.end;
        if (isIncrement) {
            this.tokenizer.tokenIndex += 2;
            return {operator: first.text === "+" ? "+" : "-", isIncrement: true};
        }

        // "op=".
        const operator = ASSIGNMENT_OPERATORS.find((op) => op === first.text);
        const isAssignment = operator !== undefined && second !== undefined && second.tag === "symbol" &&
            second.text === "=" && second.begin === first.end;
        if (operator !== undefined && isAssignment) {
            this.tokenizer.tokenIndex += 2;
            return {operator, isIncrement: false};
        }

        return undefined;
    }

    /**
     * Applies the operator of an assignment shorthand, with the same results as the operator
     * in an expression.
     *
     * @param operator the operator.
     * @param left the symbol's current value.
     * @param right the value of the expression (or 1 for "++" and "--").
     */
    private applyAssignmentOperator(operator: AssignmentOperator, left: number, right: number): number {
        switch (operator) {
            case "+":
                return left + right;

            case "-":
                return left - right;

            case "*":
                return left * right;

            case "/":
                return right === 0 ? this.divisionByZero() : Math.trunc(left / right);

            case "%":
                return right === 0 ? this.divisionByZero() : left % right;

            case "&":
                return left & right;

            case "|":
                return left | right;

            case "^":
                return left ^ right;

            case "&&":
                return left !== 0 && right !== 0 ? 1 : 0;

            case "||":
                return left !== 0 || right !== 0 ? 1 : 0;

            case "<<":
                return this.shift(left, right, true);

            case ">>":
                return this.shift(left, right, false);

            default:
                return assertNever(operator);
        }
    }

    /**
     * Whether the rest of the line, up to any comment, has a comma outside strings. That tells
     * the Z80 "set" instruction, which always has one ("set 3,a"), from the "set" that means
     * "defl" ("k set 5"). Doesn't move the tokenizer.
     */
    private operandsHaveComma(): boolean {
        const tokens = this.tokenizer.tokens;
        for (let i = this.tokenizer.tokenIndex; i < tokens.length; i++) {
            const token = tokens[i];
            if (token.tag === "comment") {
                break;
            }
            if (token.tag === "symbol" && token.text === ",") {
                return true;
            }
        }
        return false;
    }

    /**
     * Whether the name, in lower case, is a Z80 instruction or a directive.
     */
    private isMnemonicOrDirective(name: string): boolean {
        return getAsmInstructionTrie().tokens.has(name) || PSEUDO_WORDS.has(name) ||
            (this.edtasm && PSEUDO_COM.has(name));
    }

    /**
     * Whether the next token starts a statement: an instruction, a directive, or a macro
     * (or "=", which is "defl"). Doesn't move the tokenizer.
     */
    private atCommand(): boolean {
        const token = this.tokenizer.getCurrentValidToken();
        if (token === undefined) {
            return false;
        }
        switch (token.tag) {
            case "identifier":
                const name = token.text.toLowerCase();
                return this.isMnemonicOrDirective(name) || directiveName(name) !== undefined ||
                    this.pass.asm.macros.has(name);
            case "symbol":
                return token.text === "=";
            default:
                return false;
        }
    }

    /**
     * Sets the error for an instruction whose operands didn't match any variant. Keeps a more specific
     * error that was already set while reading an operand. Otherwise names the problem: operands
     * on an instruction that takes none, missing operands, a missing close parenthesis, or the
     * invalid operands themselves.
     *
     * @param mnemonic the instruction's mnemonic, in lower case.
     * @param firstOperandIndex index of the token after the mnemonic.
     * @param rootTrie the trie node for the mnemonic, before any operands.
     * @param trie the trie node where matching stopped.
     * @param atEndOfLine whether the line ended while the trie wanted more.
     */
    private setNoVariantError(mnemonic: string, firstOperandIndex: number, rootTrie: AsmTrieNode,
                              trie: AsmTrieNode, atEndOfLine: boolean): void {

        // Keep an error from reading an operand, such as "invalid character constant", but not the
        // generic one from an expression that couldn't be parsed at all, which doesn't say anything
        // about what's wrong with the instruction.
        const existingError = this.assembledLine.error;
        if (existingError !== undefined && !existingError.startsWith("syntax error")) {
            return;
        }

        const operands = this.getOperandText(firstOperandIndex);
        if (rootTrie.variant !== undefined && rootTrie.tokens.size === 0 && rootTrie.expression === undefined) {
            this.assembledLine.error = mnemonic + " takes no operands";
        } else if (operands === "") {
            this.assembledLine.error = "missing operands for " + mnemonic;
        } else if (atEndOfLine && trie.tokens.has(")")) {
            this.assembledLine.error = "missing close parenthesis";
        } else {
            this.assembledLine.error = "invalid operands for " + mnemonic + ": " + operands;
        }
    }

    /**
     * Substitute macro parameters. Like the parameters, the argument count is replaced everywhere in
     * the line, including inside quoted strings.
     *
     * @param line the line of the macro's body.
     * @param macro the macro.
     * @param args the arguments, one per parameter (empty strings for the ones a call left out).
     * @param argCount how many arguments the call actually gave, which "%%" is replaced by in EDTASM mode.
     * @param labels the unique labels for the macro's "?" names.
     */
    private performMacroSubstitutions(line: string, macro: Macro, args: string[], argCount: number,
                                      labels: string[]): string {
        const parts: string[] = [];

        let i = 0;
        while (i < line.length) {
            const ch = line.charAt(i);
            if (this.edtasm && ch === "%" && line.charAt(i + 1) === "%") {
                parts.push(String(argCount));
                i += 2;
            } else if (ch === macro.tag || ch === "?") {
                const beginName = i + 1;
                let endName = beginName;
                while (endName < line.length && isLegalIdentifierCharacter(line.charAt(endName), endName === beginName)) {
                    endName++;
                }

                // Parameter names are stored in lower case, and like other names they're
                // case-insensitive.
                const name = line.substring(beginName, endName).toLowerCase();
                const params = ch === "?" ? macro.labels : macro.params;
                const subs = ch === "?" ? labels : args;
                const argIndex = params.indexOf(name);
                if (argIndex >= 0) {
                    parts.push(subs[argIndex]);
                    i = endName;
                } else {
                    parts.push(ch);
                    i++;
                }
            } else {
                parts.push(ch);
                i++;
            }
        }

        return parts.join("");
    }

    /**
     * Reads a string like "abc", or undefined if didn't find a string.
     * If found the beginning of a string but not the end, sets this.assembledLine.error
     * and returns undefined.
     */
    private readString(): string | undefined {
        try {
            return this.tokenizer.readString();
        } catch (e: any) {
            this.assembledLine.error = e.message;
            return undefined;
        }
    }

    /**
     * Read an expression. On error, return 0, update line error, and continue parsing.
     */
    private readExpressionUpdateError() {
        try {
            return this.readExpression();
        } catch (e: any) {
            if (this.assembledLine.error === undefined) {
                this.assembledLine.error = e.message;
            }
            return 0;
        }
    }

    /**
     * Read an expression.
     *
     * @return the value of the expression.
     *
     * @throws Error if a parse error is found.
     */
    private readExpression(): number {
        return this.readTernary();
    }

    private readTernary(): number {
        const condition = this.readLogicalOr();
        if (this.tokenizer.found("?")) {
            const thenValue = this.readTernary();
            if (!this.tokenizer.found(":")) {
                throw new Error("ternary expression is missing colon");
            }
            const elseValue = this.readTernary();

            return condition ? thenValue : elseValue;
        }

        return condition;
    }

    /**
     * Read "a || b || ...", which is 1 (-1 in EDTASM mode) if any operand isn't 0, else 0, as in C
     * and zmac. Every operand is read and checked, as in zmac, even when the value is already known.
     */
    private readLogicalOr(): number {
        let value = this.readLogicalAnd();

        while (this.tokenizer.foundAnyOf(['||'])) {
            const subValue = this.readLogicalAnd();
            value = value !== 0 || subValue !== 0 ? this.trueValue() : 0;
        }

        return value;
    }

    /**
     * Read "a && b && ...", which is 1 (-1 in EDTASM mode) if no operand is 0, else 0, as in C and
     * zmac. Every operand is read and checked, as in zmac, even when the value is already known.
     */
    private readLogicalAnd(): number {
        let value = this.readBitwiseOr();

        while (this.tokenizer.foundAnyOf(['&&'])) {
            const subValue = this.readBitwiseOr();
            value = value !== 0 && subValue !== 0 ? this.trueValue() : 0;
        }

        return value;
    }

    /**
     * Read "a | b | ...", or with "or". In EDTASM mode "|" is left to readEdtasmChain().
     */
    private readBitwiseOr(): number {
        let value = this.readBitwiseXor();

        while (this.tokenizer.foundAnyOf(this.edtasm ? ["or"] : ['|', "or"])) {
            const subValue = this.readBitwiseXor();
            value |= subValue;
        }

        return value;
    }

    /**
     * Read "a ^ b ^ ...", or with "xor". In EDTASM mode "^" is left to readEdtasmChain().
     */
    private readBitwiseXor(): number {
        let value = this.readBitwiseAnd();

        while (this.tokenizer.foundAnyOf(this.edtasm ? ["xor"] : ['^', "xor"])) {
            const subValue = this.readBitwiseAnd();
            value ^= subValue;
        }

        return value;
    }

    /**
     * Read "a & b & ...", or with "and". In EDTASM mode "&" is left to readEdtasmChain().
     */
    private readBitwiseAnd(): number {
        let value = this.readEquality();

        while (this.tokenizer.foundAnyOf(this.edtasm ? ["and"] : ['&', "and"])) {
            const subValue = this.readEquality();
            value &= subValue;
        }

        return value;
    }

    /**
     * Read "a == b", "a != b", and their synonyms. In EDTASM mode only "=" is here, and the rest
     * of the expression's operators are left to readEdtasmChain().
     */
    private readEquality(): number {
        let value = 0;
        let op: "==" | "!=" | undefined = undefined;

        while (true) {
            const subValue = this.edtasm ? this.readEdtasmChain() : this.readInequality();
            switch (op) {
                case "==":
                    value = value == subValue ? this.trueValue() : 0;
                    break;

                case "!=":
                    value = value != subValue ? 1 : 0;
                    break;

                case undefined:
                    value = subValue;
                    break;
            }

            if (this.tokenizer.foundAnyOf(this.edtasm ? ["="] : ["==", "=", "eq"])) {
                op = "==";
            } else if (!this.edtasm && this.tokenizer.foundAnyOf(["!=", "<>", "ne"])) {
                op = "!=";
            } else {
                break;
            }
        }

        return value;
    }

    private readInequality(): number {
        let value = 0;
        let op: "<" | "<=" | ">" | ">=" | undefined = undefined;

        while (true) {
            const subValue = this.readShift();
            switch (op) {
                case "<":
                    value = value < subValue ? 1 : 0;
                    break;

                case "<=":
                    value = value <= subValue ? 1 : 0;
                    break;

                case ">":
                    value = value > subValue ? 1 : 0;
                    break;

                case ">=":
                    value = value >= subValue ? 1 : 0;
                    break;

                case undefined:
                    value = subValue;
                    break;
            }

            if (this.tokenizer.foundAnyOf(["<", "lt"])) {
                op = "<";
            } else if (this.tokenizer.foundAnyOf(["<=", "le"])) {
                op = "<=";
            } else if (this.tokenizer.foundAnyOf([">", "gt"])) {
                op = ">";
            } else if (this.tokenizer.foundAnyOf([">=", "ge"])) {
                op = ">=";
            } else {
                break;
            }
        }

        return value;
    }

    /**
     * The value of a true comparison or logical operator: 1, as in C, or -1 in EDTASM mode, as
     * in MRAS (and zmac's --mras mode).
     */
    private trueValue(): number {
        return this.edtasm ? -1 : 1;
    }

    /**
     * In EDTASM mode, reads a chain of the operators that MRAS (and zmac's --mras mode) evaluate
     * strictly left to right, with no precedence: arithmetic, bitwise, shift, and comparison, as
     * symbols or as MRAS's words like ".and.". See EDTASM_BINARY_OPERATORS.
     */
    private readEdtasmChain(): number {
        let value = this.readEdtasmOperand();

        while (true) {
            const token = this.tokenizer.getCurrentValidToken();
            const operator = token !== undefined && (token.tag === "symbol" || token.tag === "identifier")
                ? EDTASM_BINARY_OPERATORS.get(token.text.toLowerCase())
                : undefined;
            if (operator === undefined) {
                break;
            }
            this.tokenizer.tokenIndex += 1;
            const right = this.readEdtasmOperand();
            value = this.applyEdtasmOperator(operator, value, right);
        }

        return value;
    }

    /**
     * Applies one of EDTASM mode's binary operators.
     *
     * @param operator the operator.
     * @param left its left operand.
     * @param right its right operand.
     */
    private applyEdtasmOperator(operator: EdtasmOperator, left: number, right: number): number {
        const truth = (condition: boolean) => condition ? this.trueValue() : 0;
        switch (operator) {
            case "+":
                return left + right;
            case "-":
                return left - right;
            case "*":
                return left * right;
            case "/":
                return right === 0 ? this.divisionByZero() : Math.trunc(left / right);
            case "%":
                return right === 0 ? this.divisionByZero() : left % right;
            case "&":
                return left & right;
            case "|":
                return left | right;
            case "^":
                return left ^ right;
            case "<<":
                return this.shift(left, right, true);
            case ">>":
                return this.shift(left, right, false);
            case "shift":
                return right < 0 ? this.shift(left, -right, false) : this.shift(left, right, true);
            case "==":
                return truth(left === right);
            case "!=":
                return truth(left !== right);
            case "<":
                return truth(left < right);
            case "<=":
                return truth(left <= right);
            case ">":
                return truth(left > right);
            case ">=":
                return truth(left >= right);
            default:
                return assertNever(operator);
        }
    }

    /**
     * In EDTASM mode, reads an operand of readEdtasmChain(), with its unary operators. "+", "-",
     * "low", "high", and MRAS's ".not.", ".low.", and ".high." apply to just the operand after
     * them, as in zmac's --mras mode; "~" and "not" apply to the whole chain after them. "lo" and
     * "hi", which zmac doesn't have, are names, since TRS-80 programs use them as labels.
     */
    private readEdtasmOperand(): number {
        const operator = this.foundUnaryOperator(["+", "-", "~", "not", ".not.", "low", ".low.", "high", ".high."]);
        switch (operator) {
            case undefined:
                return this.readAtom();
            case "+":
                return this.readEdtasmOperand();
            case "-":
                return -this.readEdtasmOperand();
            case "~":
            case "not":
                return ~this.readEdtasmChain();
            case ".not.":
                return ~this.readEdtasmOperand();
            case "low":
            case ".low.":
                return lo(this.readEdtasmOperand());
            case "high":
            case ".high.":
                return hi(this.readEdtasmOperand());
            default:
                throw new Error("unknown unary operator " + operator);
        }
    }

    /**
     * If the next token is one of the given unary operators, skips it and returns it in lower case.
     * A word operator, like "high", with nothing after it that could be its operand (the end of the
     * line, a comma, or a closing parenthesis or bracket) is a name instead, since TRS-80 programs
     * have names like "HIGH" and "LOW".
     *
     * @param operators the operators to look for, in lower case.
     */
    private foundUnaryOperator(operators: string[]): string | undefined {
        const token = this.tokenizer.getCurrentValidToken();
        if (token === undefined || (token.tag !== "symbol" && token.tag !== "identifier")) {
            return undefined;
        }
        const operator = token.text.toLowerCase();
        if (!operators.includes(operator)) {
            return undefined;
        }
        if (WORD_UNARY_OPERATORS.has(operator)) {
            const next = this.tokenizer.tokens[this.tokenizer.tokenIndex + 1];
            const operandFollows = next !== undefined && next.tag !== "comment" &&
                next.text !== "," && next.text !== ")" && next.text !== "]";
            if (!operandFollows) {
                return undefined;
            }
        }
        this.tokenizer.tokenIndex += 1;
        return operator;
    }

    /**
     * Shifts a 32-bit signed value. JavaScript takes the count modulo 32, so a count of 32 or
     * more is handled here: it shifts every bit out, leaving 0, or -1 for a negative value
     * shifted right (the right shift copies the sign bit). A negative count is an error,
     * reported only in later passes, since in the first a forward reference reads as 0.
     *
     * @param value the value to shift.
     * @param count how many bits to shift it by.
     * @param left whether to shift left (otherwise right).
     */
    private shift(value: number, count: number, left: boolean): number {
        if (count < 0) {
            if (this.pass.passNumber > 1 && this.assembledLine.error === undefined) {
                this.assembledLine.error = "shift count " + count + " is negative";
            }
            return 0;
        }
        if (count >= 32) {
            return left ? 0 : (value | 0) < 0 ? -1 : 0;
        }
        return left ? value << count : value >> count;
    }

    /**
     * Read a shift (<< and >>) expression.
     */
    private readShift(): number {
        let value = 0;
        let op: "<<" | ">>" | undefined = undefined;

        while (true) {
            const subValue = this.readSum();

            if (op === "<<") {
                value = this.shift(value, subValue, true);
            } else if (op === ">>") {
                value = this.shift(value, subValue, false);
            } else {
                value = subValue;
            }

            if (this.tokenizer.foundAnyOf(["<<", "shl"])) {
                op = "<<";
            } else if (this.tokenizer.foundAnyOf([">>", "shr"])) {
                op = ">>";
            } else {
                break;
            }
        }

        return value;
    }

    /**
     * Read a term (+, -).
     */
    private readSum(): number {
        let value = 0;
        let sign = 1;

        while (true) {
            const subValue = this.readProduct();
            value += sign * subValue;

            if (this.tokenizer.found('+')) {
                sign = 1;
            } else if (this.tokenizer.found('-')) {
                sign = -1;
            } else {
                break;
            }
        }

        return value;
    }

    /**
     * Check that a value fits a range, setting the line's error if not. This is done only in later
     * passes, because in pass 1 forward references read as 0 and labels may be at the wrong address.
     * Doesn't replace an existing error. The caller still emits the truncated bytes, so that the
     * line's size doesn't change between passes.
     *
     * @param value the value to check.
     * @param min the smallest allowed value.
     * @param max the largest allowed value.
     * @param description what the value is, such as "a byte"; used in the error message.
     */
    private checkRange(value: number, min: number, max: number, description: string): void {
        if (this.pass.passNumber > 1 && (value < min || value > max) && this.assembledLine.error === undefined) {
            this.assembledLine.error = value + " doesn't fit in " + description +
                " (" + min + " to " + max + ")";
        }
    }

    /**
     * Stores each character of the text as a byte, its character code. A code above 255
     * (such as the euro sign's) doesn't fit, so it's an error.
     */
    private pushCharacters(text: string): void {
        for (let i = 0; i < text.length; i++) {
            const ch = text.charCodeAt(i);
            this.checkByte(ch);
            this.assembledLine.binary.push(lo(ch));
        }
    }

    /**
     * Check that a value fits in a byte, signed or unsigned (-128 to 255). In EDTASM mode there's no
     * check, since EDTASM keeps the low eight bits without an error. That includes the characters of a
     * string, where a code above 255 can't come from a TRS-80 file, so it makes no difference.
     */
    private checkByte(value: number): void {
        if (this.edtasm) {
            return;
        }
        this.checkRange(value, BYTE_MIN, BYTE_MAX, "a byte");
    }

    /**
     * Check that a value fits in a word, signed or unsigned (-32768 to 65535). In EDTASM mode there's no
     * check, since EDTASM keeps the low sixteen bits without an error.
     */
    private checkWord(value: number): void {
        if (this.edtasm) {
            return;
        }
        this.checkRange(value, WORD_MIN, WORD_MAX, "a word");
    }

    /**
     * Check that an IX or IY index offset is in -128 to 127. Only done in later passes.
     */
    private checkIndexOffset(value: number): void {
        if (this.pass.passNumber > 1 && (value < -128 || value > 127) && this.assembledLine.error === undefined) {
            this.assembledLine.error = "index offset " + value + " is out of range (-128 to 127)";
        }
    }

    /**
     * Check that an address is in 0 to 65535. Only done in later passes.
     */
    private checkAddress(value: number): void {
        if (this.pass.passNumber > 1 && (value < 0 || value > WORD_MAX) && this.assembledLine.error === undefined) {
            this.assembledLine.error = "address " + value + " is out of range (0 to 65535)";
        }
    }

    /**
     * Handle a division or remainder by zero. In pass 1 a forward reference reads as 0, so this
     * is silent then. In later passes it sets the line's error. Doesn't throw, because that would
     * lose the line's bytes and shift later addresses between passes.
     *
     * @return the value to use for the result, which is always 0.
     */
    private divisionByZero(): number {
        if (this.pass.passNumber > 1 && this.assembledLine.error === undefined) {
            this.assembledLine.error = "division by zero";
        }
        return 0;
    }

    /**
     * Read a factor (*, /, %).
     */
    private readProduct(): number {
        let value = 1;
        let op: "*" | "/" | "%" = "*";

        while (true) {
            const subValue = this.readMonadic();
            switch (op) {
                case "*":
                    value *= subValue;
                    break;

                case "/":
                    if (subValue === 0) {
                        value = this.divisionByZero();
                    } else {
                        value = Math.trunc(value / subValue);
                    }
                    break;

                case "%":
                    if (subValue === 0) {
                        value = this.divisionByZero();
                    } else {
                        value %= subValue;
                    }
                    break;
            }

            if (this.tokenizer.found('*')) {
                op = "*";
            } else if (this.tokenizer.found('/')) {
                op = "/";
            } else if (this.tokenizer.foundAnyOf(['%', "mod"])) {
                op = "%";
            } else {
                break;
            }
        }

        return value;
    }

    /**
     * Read a monadic (unary prefix operator) expression.
     */
    private readMonadic(): number {
        let ch = this.foundUnaryOperator(["+", "-", "~", "not", "!", "low", "lo", "high", "hi"]);
        if (ch !== undefined) {
            const value = this.readMonadic();
            switch (ch) {
                case "+":
                default:
                    return value;

                case "-":
                    return -value;

                case "~":
                case "not":
                    return ~value;

                case "!":
                    return !value ? 1 : 0;

                case "low":
                case "lo":
                    return lo(value);

                case "high":
                case "hi":
                    return hi(value);
            }
        } else {
            return this.readAtom();
        }
    }

    /**
     * Read an atom (number constant, identifier) expression.
     */
    private readAtom(): number {
        // Parenthesized expression.
        if (this.tokenizer.found('(')) {
            const value = this.readExpression();
            if (!this.tokenizer.found(')')) {
                throw new Error("missing close parenthesis");
            }
            return value;
        }

        // Square brackets also group, as in zmac. In an instruction's operand they never mean
        // memory, only parentheses do.
        if (this.tokenizer.found('[')) {
            const value = this.readExpression();
            if (!this.tokenizer.found(']')) {
                throw new Error("missing close bracket");
            }
            return value;
        }

        // The line number, counting from 1. A line from a macro has the line number of the call.
        if (this.tokenizer.found("__line__")) {
            const lineNumber = expansionRoot(this.assembledLine).lineNumber;
            return lineNumber === undefined ? 0 : lineNumber + 1;
        }

        // Try identifier.
        const identifierInfo = this.tokenizer.readIdentifier(false);
        if (identifierInfo !== undefined) {
            // Must be symbol reference. Get address of identifier or value of constant.
            return this.readSymbolValue(identifierInfo.name, identifierInfo.column,
                identifierInfo.originalSpelling);
        }

        return this.readLiteralOrFail();
    }

    /**
     * Returns the value of a symbol that the line refers to, recording the reference in the first
     * pass. Throws if the symbol isn't defined, or is a variable that changes value but isn't
     * defined yet here.
     *
     * @param identifier the symbol's name, in lower case.
     * @param identifierColumn the column of the reference, for the symbol's list of references.
     * @param originalSpelling the name as written, for the symbol's list of references.
     */
    private readSymbolValue(identifier: string, identifierColumn: number, originalSpelling: string): number {
        // Local symbols can shadow global ones, and might not be defined yet, so only check
        // the local scope in pass 1. In pass 2 the identifier must have been defined somewhere.
        let symbolInfo = this.pass.locals().get(identifier, this.pass.passNumber !== 1);
        if (symbolInfo === undefined) {
            if (this.pass.passNumber === 1) {
                // Record that this identifier was used so that we can include its file with
                // library includes. We don't know whether it's a local or global symbol.
                // Assume local and push it out in #endlocal.
                symbolInfo = new SymbolInfo(identifier, originalSpelling, 0);
                this.pass.locals().set(symbolInfo);
            } else {
                // Programmer error.
                throw new Error("Identifier " + identifier + " was not defined in pass 1");
            }
        }
        // A mnemonic that isn't a symbol stands for its opcode, as in zmac.
        const mnemonicValue = MNEMONIC_VALUES.get(identifier.toLowerCase());
        if (this.pass.passNumber === 1) {
            const symbolAppearance = new SymbolAppearance(symbolInfo,
                this.assembledLine, identifierColumn, symbolInfo.references.length);
            symbolInfo.references.push(symbolAppearance);
        } else if (symbolInfo.definitions.length === 0) {
            if (mnemonicValue !== undefined) {
                return mnemonicValue;
            }
            throw new Error("unknown identifier \"" + identifier + "\"");
        } else if (symbolInfo.definitions.length > 1 &&
            symbolInfo.changesValue &&
            symbolInfo.definitions[0].assembledLine !== undefined &&
            symbolInfo.definitions[0].assembledLine.listingLineNumber >= this.assembledLine.listingLineNumber) {

            throw new Error("label \"" + identifier + "\" not yet defined here");
        }
        if (this.pass.passNumber === 1 && symbolInfo.definitions.length === 0) {
            // Not (yet) defined in this scope. For the value, fall back to an enclosing
            // scope's definition, if any, so that pass 1 sees predefined and earlier global
            // symbols. Otherwise an "if" in a #local can pick a different branch here than
            // in pass 2, and every label after it moves.
            return this.pass.locals().parent?.get(identifier, true)?.value ?? mnemonicValue ?? 0;
        }
        return symbolInfo.value;
    }

    /**
     * Reads a character constant or number at the current position, or throws a syntax error.
     */
    private readLiteralOrFail(): number {
        // Try literal character, like 'a'.
        const ch = this.tokenizer.readCharConstant();
        if (ch !== undefined) {
            return ch;
        }

        // Try numeric literal.
        const value = this.tokenizer.readNumericConstant(this.assembledLine.address);
        if (value !== undefined) {
            return value;
        }

        // Couldn't parse anything.
        const token = this.tokenizer.getCurrentToken();
        if (token !== undefined) {
            throw new Error("syntax error (\"" + token.text + "\")");
        } else {
            throw new Error("syntax error at end of line");
        }
    }
}
