// Builds the Z80 assembler reference manual, docs/assembler/index.html, from the Markdown
// chapters in packages/z80-asm/docs/. This library is shared by the generator
// (GenerateDocs.ts) and the test (tests/docs.test.ts). It has no top-level side effects.
//
// Regenerate the page with "npm run generateDocs -w packages/z80-asm". The committed page
// must match what this produces, which the freshness test checks.
//
// NOTES FOR CHAPTER WRITERS
//
// Chapters are the *.md files in packages/z80-asm/docs/, concatenated in filename order.
// Each starts with an h2. Use h3 for sections (directives are "### DEFB", in upper case),
// and h4 sparingly (h4s get ids but aren't in the table of contents). Every h2, h3, and h4 gets an
// anchor id: the text lower-cased, a leading "#" turned into "hash-", runs of anything other
// than letters, digits, and "." turned into "-", and "-" trimmed from the ends. So "### DEFB"
// is #defb, "### .ASCIZ" is #.asciz, and "### #INCLUDE" is #hash-include. Duplicate ids fail
// the build.
//
// Markers, each on its own line with blank lines around it:
//
//     <!-- toc -->                            Table of contents (once, in 00-intro.md).
//     <!-- generated: directive-summary -->   Table of every directive, from the code.
//     <!-- generated: accepted-spellings -->  Zilog form versus accepted spelling table.
//     <!-- generated: shorthands -->          Pseudo-instructions that expand to several real ones.
//     <!-- generated: instructions -->        One table per mnemonic (h4 headings).
//
// EXAMPLES. Every fenced block that starts at column 0 and has an info string beginning
// with "asm" is a code example, and the test assembles it:
//
//     ```asm                 Assembled on its own, as a file named example.asm.
//     ```asm edtasm          The same, in EDTASM mode.
//     ```asm file=NAME       Not assembled alone. A file named NAME that every example in
//                            the same chapter can #include or #insert. For #insert, its
//                            bytes are the UTF-8 encoding of its text.
//     ```asm-untested        Rendered like an example but never assembled. Use only for
//                            fragments that can't stand alone, and say why in an HTML
//                            comment next to it.
//
// The info strings don't appear in the HTML.
//
// Expectations go in a line's comment, ending with "=> ...":
//
//     ld a,5      ; load a => 3E 05     The line must produce exactly these hex bytes.
//     ld a,%1     ; => error            The line must have an error.
//     ld a,%1     ; => error: variant   The line must have an error containing this text.
//     equ_label equ 5  ; => nothing     The line must produce no bytes.
//
// For a line that expands (a macro call, an #include), the bytes compared are the rolled-up
// ones from all the lines it expands to. Every line without a "=>" must assemble without an
// error.

import * as fs from "fs";
import {fileURLToPath} from "url";
import {Marked} from "marked";
import {Disasm} from "z80-disasm";
import {getAsmDirectiveDocs} from "../src/Asm.js";
import {mnemonicMap, OpcodeTemplate, OpcodeVariant, opcodeVariantToString} from "z80-inst";

/**
 * Absolute path of the generated page.
 */
export const DOCS_HTML_PATH = fileURLToPath(new URL("../../../docs/assembler/index.html", import.meta.url));

/**
 * One chapter of the manual.
 */
export interface DocChapter {
    // File name, like "10-syntax.md".
    name: string;
    // Markdown text.
    text: string;
}

/**
 * What a line of an example must do.
 */
export type ExampleExpectation =
    { kind: "bytes", bytes: number[] } |
    { kind: "nothing" } |
    { kind: "error", text: string | undefined };

/**
 * A code example from a chapter, to be assembled by the test.
 */
export interface AsmExample {
    // Chapter file name.
    chapter: string;
    // 1-based line number in the chapter of the opening fence.
    line: number;
    // Lines of the example, without the fences.
    lines: string[];
    // Expectation by 0-based index into lines, for the lines that have one.
    expectations: Map<number, ExampleExpectation>;
    // Files (by name) that this example can include or insert, from the same chapter.
    files: Map<string, string[]>;
    // Whether to assemble it in EDTASM mode.
    edtasm: boolean;
}

/**
 * A fenced code block found by the scanner.
 */
interface CodeBlock {
    // 1-based line of the opening fence.
    line: number;
    // Info string after the fence, trimmed.
    info: string;
    lines: string[];
}

/**
 * Read all the chapters, sorted by file name.
 */
export function readDocChapters(): DocChapter[] {
    const dir = fileURLToPath(new URL("../docs/", import.meta.url));
    return fs.readdirSync(dir)
        .filter(name => name.endsWith(".md"))
        .sort()
        .map(name => ({name, text: fs.readFileSync(dir + name, "utf-8")}));
}

/**
 * Escape text for HTML.
 */
function escapeHtml(text: string): string {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * Turn a heading's text into its anchor id. See the notes at the top of this file.
 */
export function headingToId(text: string): string {
    return text.toLowerCase()
        .replace(/^#/, "hash-")
        .replace(/[^a-z0-9.]+/g, "-")
        .replace(/^-+|-+$/g, "");
}

/**
 * Find the column-0 fenced code blocks in Markdown text.
 */
function findCodeBlocks(text: string): CodeBlock[] {
    const blocks: CodeBlock[] = [];
    const lines = text.split("\n");
    let current: CodeBlock | undefined;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (current === undefined) {
            if (line.startsWith("```")) {
                current = {line: i + 1, info: line.substring(3).trim(), lines: []};
            }
        } else if (line.trimEnd() === "```") {
            blocks.push(current);
            current = undefined;
        } else {
            current.lines.push(line);
        }
    }
    if (current !== undefined) {
        throw new Error("Unterminated code block at line " + current.line);
    }
    return blocks;
}

/**
 * Parse the "=> ..." expectation in a line's comment, if any.
 */
function parseExpectation(line: string, where: string): ExampleExpectation | undefined {
    const match = /;.*=>\s*(.*?)\s*$/.exec(line);
    if (match === null) {
        return undefined;
    }
    const spec = match[1];
    if (spec === "nothing") {
        return {kind: "nothing"};
    }
    if (spec === "error") {
        return {kind: "error", text: undefined};
    }
    if (spec.startsWith("error:")) {
        return {kind: "error", text: spec.substring(6).trim()};
    }
    if (/^[0-9a-f]{2}(\s+[0-9a-f]{2})*$/i.test(spec)) {
        return {kind: "bytes", bytes: spec.split(/\s+/).map(s => parseInt(s, 16))};
    }
    throw new Error(where + ": can't parse expectation \"=> " + spec + "\"");
}

/**
 * The file name of a code block whose info string is "asm file=NAME", or undefined for
 * any other block.
 */
function infoFileName(info: string): string | undefined {
    const words = info.trim().split(/\s+/);
    if (words[0] === "asm" && words.length === 2 && words[1].startsWith("file=")) {
        return words[1].substring(5);
    }
    return undefined;
}

/**
 * Extract the examples from the chapters, for the test.
 */
export function extractAsmExamples(chapters: DocChapter[]): AsmExample[] {
    const examples: AsmExample[] = [];
    for (const chapter of chapters) {
        const blocks = findCodeBlocks(chapter.text);

        // First find the files.
        const files = new Map<string, string[]>();
        for (const block of blocks) {
            const fileName = infoFileName(block.info);
            if (fileName !== undefined) {
                files.set(fileName, block.lines);
            }
        }

        for (const block of blocks) {
            if (block.info !== "asm" && block.info !== "asm edtasm") {
                continue;
            }
            const where = chapter.name + ":" + block.line;
            const expectations = new Map<number, ExampleExpectation>();
            block.lines.forEach((line, index) => {
                const expectation = parseExpectation(line, where);
                if (expectation !== undefined) {
                    expectations.set(index, expectation);
                }
            });
            examples.push({chapter: chapter.name, line: block.line, lines: block.lines, expectations, files,
                edtasm: block.info === "asm edtasm"});
        }
    }
    return examples;
}

/**
 * A heading found while rendering, for the table of contents.
 */
interface Heading {
    depth: number;
    text: string;
    id: string;
}

/**
 * Format a variant's opcodes, like "DD 36 dd nn".
 */
function opcodesToString(opcodes: OpcodeTemplate[]): string {
    return opcodes.map(op => typeof op === "number"
        ? op.toString(16).toUpperCase().padStart(2, "0") : op).join(" ");
}

/**
 * The generator's view of which variants are real and which are pseudo.
 */
interface VariantClasses {
    // Pseudo variants with the same bytes as a real one: pseudo variant and the real one.
    spellings: {pseudo: OpcodeVariant, real: OpcodeVariant}[];
    // Pseudo variants with no real equivalent.
    shorthands: OpcodeVariant[];
}

/**
 * Split the pseudo variants into spellings of real instructions and shorthands.
 */
function classifyVariants(): VariantClasses {
    const realByBytes = new Map<string, OpcodeVariant>();
    for (const variants of mnemonicMap.values()) {
        for (const variant of variants) {
            const key = opcodesToString(variant.opcodes);
            if (!variant.isPseudo && variant.aliasOf === undefined && !realByBytes.has(key)) {
                realByBytes.set(key, variant);
            }
        }
    }
    const classes: VariantClasses = {spellings: [], shorthands: []};
    for (const variants of mnemonicMap.values()) {
        for (const variant of variants) {
            if (variant.isPseudo) {
                const real = realByBytes.get(opcodesToString(variant.opcodes));
                if (real === undefined) {
                    classes.shorthands.push(variant);
                } else {
                    classes.spellings.push({pseudo: variant, real});
                }
            }
        }
    }
    return classes;
}

/**
 * Wrap rows in a table with a header.
 */
function table(headers: string[], rows: string[][]): string {
    return "<table>\n<thead><tr>" + headers.map(h => "<th>" + h + "</th>").join("") + "</tr></thead>\n<tbody>\n" +
        rows.map(row => "<tr>" + row.map(cell => "<td>" + cell + "</td>").join("") + "</tr>").join("\n") +
        "\n</tbody>\n</table>";
}

/**
 * Wrap text in <code>, escaped.
 */
function code(text: string): string {
    return "<code>" + escapeHtml(text) + "</code>";
}

/**
 * Directive spelling to use for the link to its section: the first one (sorted) whose
 * id is in the set, or undefined.
 */
export function findDirectiveId(spellings: Iterable<string>, ids: Set<string>): string | undefined {
    for (const spelling of [...spellings].sort()) {
        const id = headingToId(spelling);
        if (id !== "" && ids.has(id)) {
            return id;
        }
    }
    return undefined;
}

/**
 * Generated table of all directives, sorted by the first spelling of each, ignoring a
 * leading ".", "#", or "*", so that "#include" sorts with the i's.
 */
function directiveSummary(ids: Set<string>): string {
    const sortKey = (spelling: string) => spelling.replace(/^[.#*]/, "");
    const rows = getAsmDirectiveDocs().map(doc => ({doc, spellings: [...doc.directives].sort()}));
    rows.sort((a, b) => {
        const keyA = sortKey(a.spellings[0]);
        const keyB = sortKey(b.spellings[0]);
        return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
    });
    return table(["Directive", "Description"], rows.map(({doc, spellings}) => {
        const id = findDirectiveId(spellings, ids);
        const names = spellings.map(code).join(" ");
        return [id === undefined ? names : "<a href=\"#" + id + "\">" + names + "</a>",
            escapeHtml(doc.description)];
    }));
}

/**
 * Generated table of alternate spellings of real instructions.
 */
function acceptedSpellings(classes: VariantClasses): string {
    const byZilog = new Map<string, string[]>();
    for (const {pseudo, real} of classes.spellings) {
        const zilog = opcodeVariantToString(real);
        const list = byZilog.get(zilog) ?? [];
        list.push(opcodeVariantToString(pseudo));
        byZilog.set(zilog, list);
    }
    return table(["Zilog form", "Accepted spelling"],
        [...byZilog].map(([zilog, spellings]) => [code(zilog), spellings.map(code).join(" ")]));
}

/**
 * Disassemble the bytes of a variant, using 0 for operands, into the instructions it stands for.
 */
function expandShorthand(variant: OpcodeVariant): string {
    const bytes: number[] = [];
    for (const op of variant.opcodes) {
        if (typeof op === "number") {
            bytes.push(op);
        } else if (op === "nnnn") {
            bytes.push(0, 0);
        } else {
            bytes.push(0);
        }
    }
    const disasm = new Disasm();
    disasm.addChunk(bytes, 0);
    disasm.addEntryPoint(0);
    return disasm.disassemble().map(instruction => instruction.toText(false)).join("; ");
}

/**
 * Generated table of shorthands.
 */
function shorthands(classes: VariantClasses): string {
    return table(["Shorthand", "Bytes", "Same as"], classes.shorthands.map(variant => [
        code(opcodeVariantToString(variant)),
        code(opcodesToString(variant.opcodes)),
        code(expandShorthand(variant)),
    ]));
}

/**
 * Plain-text version of an HTML fragment, for a tooltip.
 */
function stripTags(html: string): string {
    return html.replace(/<[^>]*>/g, "");
}

/**
 * Generated instruction tables, one per mnemonic. An accepted spelling isn't a row of its
 * own; it's noted on the row of the instruction it spells.
 */
function instructions(classes: VariantClasses, addHeading: (depth: number, text: string) => string): string {
    const spellingsOf = new Map<OpcodeVariant, OpcodeVariant[]>();
    for (const {pseudo, real} of classes.spellings) {
        const list = spellingsOf.get(real) ?? [];
        list.push(pseudo);
        spellingsOf.set(real, list);
    }
    const spellings = new Set(classes.spellings.map(spelling => spelling.pseudo));

    const parts: string[] = [];
    for (const [mnemonic, variants] of mnemonicMap) {
        const id = addHeading(4, mnemonic.toUpperCase());
        const rows: string[][] = [];
        for (const variant of variants) {
            if (variant.aliasOf !== undefined || spellings.has(variant)) {
                continue;
            }
            const clr = variant.clr;
            const notes: string[] = [];
            if (variant.isPseudo) {
                // The opcode data marks these undocumented, but they're the assembler's, not the Z80's.
                notes.push("Assembler shorthand");
            } else if (clr.undocumented) {
                notes.push("Undocumented");
            }
            const otherSpellings = spellingsOf.get(variant) ?? [];
            if (otherSpellings.length > 0) {
                notes.push("Also " + otherSpellings.map(other => code(opcodeVariantToString(other))).join(", "));
            }
            const tStates = clr.with_jump_clock_count === clr.without_jump_clock_count
                ? String(clr.with_jump_clock_count)
                : clr.with_jump_clock_count + "/" + clr.without_jump_clock_count;
            rows.push([
                "<code title=\"" + escapeHtml(stripTags(clr.description)) + "\">" +
                    escapeHtml(opcodeVariantToString(variant)) + "</code>",
                code(opcodesToString(variant.opcodes)),
                tStates,
                code(clr.flags),
                notes.join(", "),
            ]);
        }
        parts.push("<h4 id=\"" + id + "\">" + escapeHtml(mnemonic.toUpperCase()) + "</h4>\n" +
            table(["Instruction", "Bytes", "T-states", "Flags", "Notes"], rows));
    }
    return parts.join("\n");
}

/**
 * Build the whole page from the chapters. The output is deterministic.
 */
export function buildAssemblerDocsHtml(chapters: DocChapter[]): string {
    const headings: Heading[] = [];
    const ids = new Set<string>();
    const classes = classifyVariants();

    // Register a heading and return its id.
    const addHeading = (depth: number, text: string): string => {
        const id = headingToId(text);
        if (id === "") {
            throw new Error("Heading has no id: " + text);
        }
        if (ids.has(id)) {
            throw new Error("Duplicate heading id: " + id);
        }
        ids.add(id);
        headings.push({depth, text, id});
        return id;
    };

    // Directive summary needs every id, so first collect those from the Markdown headings
    // (the generated h4s can't collide with a directive heading unless the test says so).
    const markdownIds = new Set<string>();
    for (const chapter of chapters) {
        for (const match of chapter.text.matchAll(/^#{2,4} (.*)$/gm)) {
            markdownIds.add(headingToId(match[1].replace(/[`]/g, "")));
        }
    }

    let chapterName = "";
    let codeBlockCount = 0;
    const marked = new Marked({
        renderer: {
            heading({tokens, depth}) {
                const text = tokens.map(token => token.raw).join("").replace(/`/g, "");
                const id = addHeading(depth, text);
                return "<h" + depth + " id=\"" + id + "\">" + this.parser.parseInline(tokens) + "</h" + depth + ">\n";
            },
            code({text, lang}) {
                codeBlockCount++;
                const fileName = infoFileName(lang ?? "");
                const label = fileName === undefined ? "" :
                    "<div class=\"code-file-name\">" + escapeHtml(fileName) + "</div>\n";
                return label + "<pre><code>" + escapeHtml(text) + "</code></pre>\n";
            },
            html({text}) {
                const marker = /^<!-- generated: ([a-z-]+) -->$/.exec(text.trim());
                if (marker === null) {
                    return text;
                }
                switch (marker[1]) {
                    case "directive-summary":
                        return directiveSummary(markdownIds) + "\n";
                    case "accepted-spellings":
                        return acceptedSpellings(classes) + "\n";
                    case "shorthands":
                        return shorthands(classes) + "\n";
                    case "instructions":
                        return instructions(classes, addHeading) + "\n";
                    default:
                        throw new Error(chapterName + ": unknown generated marker: " + marker[1]);
                }
            },
        },
    });

    const body: string[] = [];
    for (const chapter of chapters) {
        chapterName = chapter.name;
        codeBlockCount = 0;
        body.push(marked.parse(chapter.text, {async: false}));
        const expectedBlocks = findCodeBlocks(chapter.text).length;
        if (codeBlockCount !== expectedBlocks) {
            throw new Error(chapter.name + ": " + expectedBlocks + " column-0 code blocks, but " +
                codeBlockCount + " rendered; code blocks must start at column 0, not inside lists");
        }
    }

    // Table of contents from h2 and h3.
    const tocLines: string[] = ["<nav class=\"toc\">", "<ul>"];
    let inSub = false;
    for (const heading of headings) {
        if (heading.depth === 2) {
            if (inSub) {
                tocLines.push("</ul></li>");
                inSub = false;
            } else if (tocLines[tocLines.length - 1].startsWith("<li>")) {
                tocLines.push("</li>");
            }
            tocLines.push("<li><a href=\"#" + heading.id + "\">" + escapeHtml(heading.text) + "</a>");
        } else if (heading.depth === 3) {
            if (!inSub) {
                tocLines.push("<ul>");
                inSub = true;
            }
            tocLines.push("<li><a href=\"#" + heading.id + "\">" + escapeHtml(heading.text) + "</a></li>");
        }
    }
    tocLines.push(inSub ? "</ul></li>" : "</li>", "</ul>", "</nav>");
    const toc = tocLines.join("\n");

    const content = body.join("").replace("<!-- toc -->", toc);

    return "<!DOCTYPE html>\n<html>\n<head>\n<meta charset=\"utf-8\">\n" +
        "<title>Z80 Assembler Reference</title>\n" +
        "<link href=\"../style.css\" rel=\"stylesheet\">\n</head>\n" +
        "<body class=\"dark-mode\">\n<section class=\"wide\">\n" +
        "<h1>Z80 Assembler Reference</h1>\n" + content + "</section>\n</body>\n</html>\n";
}
