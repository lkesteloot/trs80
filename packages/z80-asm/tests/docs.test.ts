import * as fs from "fs";
import {describe, expect, it} from "vitest";
import {Asm, AssembledLine, FileSystem, getAsmDirectiveDocs} from "../src/Asm.js";
import {
    AsmExample, buildAssemblerDocsHtml, DOCS_HTML_PATH, extractAsmExamples, findDirectiveId,
    readDocChapters
} from "../tools/AssemblerDocs.js";

const chapters = readDocChapters();

/**
 * Normalize a pathname the assembler asks for, by dropping a leading "./".
 */
function normalizePath(pathname: string): string {
    return pathname.replace(/^\.\//, "");
}

/**
 * File system for an example: example.asm, plus the chapter's files.
 */
function exampleFileSystem(example: AsmExample): FileSystem {
    const files = new Map(example.files);
    files.set("example.asm", example.lines);
    return {
        readTextFile(pathname: string): string[] | undefined {
            return files.get(normalizePath(pathname));
        },
        readBinaryFile(pathname: string): Uint8Array | undefined {
            const lines = files.get(normalizePath(pathname));
            return lines === undefined ? undefined : new TextEncoder().encode(lines.join("\n"));
        },
        readDirectory(pathname: string): string[] | undefined {
            const dir = normalizePath(pathname);
            const prefix = dir === "." ? "" : dir.replace(/\/?$/, "/");
            const names = [...files.keys()].filter(name => name.startsWith(prefix)).map(name => name.substring(prefix.length));
            return names.length > 0 ? names : undefined;
        },
    };
}

/**
 * Format bytes as hex, for messages.
 */
function hex(bytes: number[]): string {
    return bytes.map(b => b.toString(16).toUpperCase().padStart(2, "0")).join(" ") || "(none)";
}

/**
 * Assemble the example and check its expectations.
 */
function runExample(example: AsmExample): void {
    const asm = new Asm(exampleFileSystem(example), {edtasm: example.edtasm});
    const sourceFile = asm.assembleFile("example.asm");
    expect(sourceFile, "example.asm not found").to.not.be.undefined;

    // Match source lines by line number (0-based) in the top file, since macros and includes add lines.
    const byLineNumber = new Map<number, AssembledLine>();
    for (const line of sourceFile!.assembledLines) {
        if (line.fileInfo === sourceFile!.fileInfo && line.lineNumber !== undefined) {
            byLineNumber.set(line.lineNumber, line);
        }
    }

    example.lines.forEach((text, index) => {
        const where = example.chapter + ":" + (example.line + 1 + index) + ": " + text.trim();
        const line = byLineNumber.get(index);
        expect(line, where + ": line not assembled").to.not.be.undefined;
        const error = line!.error ?? line!.rolledUpError;
        const expectation = example.expectations.get(index);
        if (expectation === undefined) {
            expect(error, where + ": unexpected error").to.be.undefined;
            return;
        }
        switch (expectation.kind) {
            case "error":
                expect(error, where + ": expected an error").to.not.be.undefined;
                if (expectation.text !== undefined) {
                    expect(error, where + ": wrong error").to.contain(expectation.text);
                }
                break;
            case "nothing":
            case "bytes": {
                const expected = expectation.kind === "bytes" ? expectation.bytes : [];
                expect(error, where + ": unexpected error").to.be.undefined;
                const actual = line!.rolledUpBinary.length > 0 ? line!.rolledUpBinary : line!.binary;
                expect(hex(actual), where + ": assembled to the first, but the example says " + hex(expected))
                    .to.equal(hex(expected));
                break;
            }
        }
    });
}

describe("assembler docs", () => {
    describe("examples", () => {
        for (const example of extractAsmExamples(chapters)) {
            it(example.chapter + ":" + example.line, () => runExample(example));
        }
    });

    it("documents every directive", () => {
        const html = buildAssemblerDocsHtml(chapters);
        const ids = new Set([...html.matchAll(/ id="([^"]+)"/g)].map(match => match[1]));
        for (const doc of getAsmDirectiveDocs()) {
            const id = findDirectiveId(doc.directives, ids);
            expect(id, "no section for directives: " + [...doc.directives].join(" ")).to.not.be.undefined;
        }
    });

    it("has no broken links within the page", () => {
        const html = buildAssemblerDocsHtml(chapters);
        const ids = new Set([...html.matchAll(/ id="([^"]+)"/g)].map(match => match[1]));
        const broken = [...html.matchAll(/ href="#([^"]+)"/g)]
            .map(match => match[1])
            .filter(id => !ids.has(id));
        expect(broken, "links to missing anchors").to.eql([]);
    });

    it("has a fresh generated page", () => {
        const expected = buildAssemblerDocsHtml(chapters);
        const actual = fs.existsSync(DOCS_HTML_PATH) ? fs.readFileSync(DOCS_HTML_PATH, "utf-8") : "";
        expect(actual === expected,
            "docs/assembler/index.html is stale; run: npm run generateDocs -w packages/z80-asm").to.be.true;
    });
});
