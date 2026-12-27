import {describe, expect, it} from "vitest";
import {Asm} from "z80-asm";
import {asmToCmdBinary} from "trs80-asm";
import {decodeCmdProgram, CmdCopyrightChunk} from "trs80-base";
import fs from "fs";
import os from "os";
import path from "path";
import {isEdtasmFile, sourceLines} from "./asm.js";

/** The bytes of ASCII text. */
function bytes(text: string): number[] {
    return [...text].map(c => c.charCodeAt(0));
}

/** A line number as EDTASM saves it: five digits with bit 7 set. */
function lineNumber(n: number): number[] {
    return [...n.toString().padStart(5, "0")].map(c => c.charCodeAt(0) | 0x80);
}

describe("sourceLines", () => {
    it("splits text at LF, CRLF, or the TRS-80's bare CR", () => {
        for (const eol of ["\n", "\r\n", "\r"]) {
            const text = "START\tORG\t7000H" + eol + "\tRET" + eol + "\tEND\tSTART" + eol;
            expect(sourceLines(new Uint8Array(bytes(text)))).to.eql({
                lines: ["START\tORG\t7000H", "\tRET", "\tEND\tSTART", ""],
                error: undefined,
            });
        }
    });

    it("stops at the first 1Ah, ignoring what an older version of the file left after it", () => {
        const binary = new Uint8Array([...bytes("\tORG\t7000H\r\tRET\r"), 0x1A, ...bytes("\tNOP\r\tHALT\r")]);
        expect(sourceLines(binary)).to.eql({lines: ["\tORG\t7000H", "\tRET", ""], error: undefined});
    });

    it("reads bytes 80h to FFh as one character each when the file isn't UTF-8", () => {
        const binary = new Uint8Array([...bytes("\tDB\t'A"), 0x8C, 0xFF, ...bytes("B'\r")]);
        const {lines} = sourceLines(binary);
        expect(lines).to.have.length(2);
        expect([...lines[0]].map(c => c.charCodeAt(0))).to.eql([...bytes("\tDB\t'A"), 0x8C, 0xFF, ...bytes("B'")]);
    });

    it("leaves a valid UTF-8 file alone", () => {
        const binary = new Uint8Array(Buffer.from("\tDB\t'caf\u00e9 \u2713'\n\tRET\n", "utf-8"));
        expect(sourceLines(binary)).to.eql({lines: ["\tDB\t'caf\u00e9 \u2713'", "\tRET", ""], error: undefined});
    });

    it("reads an EDTASM file without its line numbers", () => {
        const binary = new Uint8Array([0xD3, ...bytes("TEST  "),
            ...lineNumber(10), ...bytes(" START\tORG\t7000H\r"), ...lineNumber(20), ...bytes(" \tRET\r"),
            ...lineNumber(30), ...bytes(" \tEND\tSTART\r"), 0x1A]);
        expect(sourceLines(binary)).to.eql({
            lines: ["START\tORG\t7000H", "\tRET", "\tEND\tSTART"],
            error: undefined,
        });
    });

    it("reads a file with EDTASM's header and no line numbers without the header", () => {
        const binary = new Uint8Array([0xD3, ...bytes("STRONG\tORG\t4500H\rPAUSE?\tRET\r\tEND\r"), 0x1A, ...bytes("old")]);
        expect(sourceLines(binary)).to.eql({lines: ["\tORG\t4500H", "PAUSE?\tRET", "\tEND"], error: undefined});
    });

    it("reports a damaged EDTASM file", () => {
        const binary = new Uint8Array([0xD3, ...bytes("TEST  "),
            ...lineNumber(10), ...bytes(" \tRET\r"), ...bytes("GARBAGE\r"), 0x1A]);
        expect(sourceLines(binary).error).to.not.be.undefined;
    });
});

describe("Zeus source", () => {
    /**
     * A Zeus record: the length (counting itself and the 0Dh), the header (its low three bits the number of
     * object bytes), the object bytes, the text with one-byte keywords, and 0Dh.
     */
    function record(header: number, object: number[], text: (number | string)[]): number[] {
        const body = [header, ...object, ...text.flatMap(t => typeof t === "string" ? bytes(t) : [t]), 0x0D];
        return [body.length + 1, ...body];
    }

    // Mnemonics C6h ORG, C0h LD, BEh PUSH, B9h JP, C5h END; operands 87h A, 86h (HL), A2h IX, 90h NZ, A6h "(IX".
    const ZEUS = new Uint8Array([
        ...record(0x00, [], ["\t", 0xC6, "\t7000H"]),
        ...record(0x41, [0x7E], ["START\t", 0xC0, "\t", 0x87, ",", 0x86]),
        ...record(0x02, [0xDD, 0xE5], ["\t", 0xBE, "\t", 0xA2]),
        ...record(0x13, [0xDD, 0x7E, 0x05], ["\t", 0xC0, "\t", 0x87, ",", 0xA6, "+5)\t;X"]),
        ...record(0x33, [0xC2, 0x00, 0x70], ["\t", 0xB9, "\t", 0x90, ",START"]),
        ...record(0x00, [], ["\t", 0xC5, "\tSTART"]),
    ]);

    it("reads the lines with their keywords spelled out", () => {
        expect(sourceLines(ZEUS)).to.eql({
            lines: ["\tORG\t7000H", "START\tLD\tA,(HL)", "\tPUSH\tIX", "\tLD\tA,(IX+5)\t;X", "\tJP\tNZ,START",
                "\tEND\tSTART"],
            error: undefined,
        });
    });

    it("assembles", () => {
        const asm = new Asm({
            readTextFile: () => sourceLines(ZEUS).lines,
            readBinaryFile: () => undefined,
            readDirectory: () => undefined,
        });
        asm.assembleFile("x.asm");
        expect(asm.assembledLines.flatMap(line => line.error ?? [])).to.eql([]);
        expect(asm.assembledLines.flatMap(line => [...line.binary])).to.eql([
            0x7E, 0xDD, 0xE5, 0xDD, 0x7E, 0x05, 0xC2, 0x00, 0x70,
        ]);
    });

    it("is assembled in EDTASM mode, since Zeus also evaluates left to right", () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-zeus-"));
        try {
            const zeusPathname = path.join(dir, "zeus.asm");
            fs.writeFileSync(zeusPathname, ZEUS);
            expect(isEdtasmFile(zeusPathname)).to.be.true;
            const textPathname = path.join(dir, "text.asm");
            fs.writeFileSync(textPathname, "\tORG\t7000H\n\tRET\n");
            expect(isEdtasmFile(textPathname)).to.be.false;
        } finally {
            fs.rmSync(dir, {recursive: true, force: true});
        }
    });
});

describe("com in a CMD file", () => {
    /**
     * Assemble the source lines in EDTASM mode and make the CMD binary for entry point 7000h.
     */
    function assembleCmd(lines: string[]): Uint8Array {
        const asm = new Asm({
            readTextFile: () => lines,
            readBinaryFile: () => undefined,
            readDirectory: () => undefined,
        }, {edtasm: true});
        asm.assembleFile("x.asm");
        expect(asm.assembledLines.flatMap(line => line.error ?? [])).to.eql([]);
        return asmToCmdBinary("EDIT4", 0x7000, asm);
    }

    it("writes a 1Fh block per com line, after the header and before the code", () => {
        const binary = assembleCmd(["    org 7000h", "    com '<(c) 1995>'", "    com two", "    nop"]);
        expect([...binary]).to.eql([
            0x05, 5, ...bytes("EDIT4"),
            0x1F, 8, ...bytes("(c) 1995"),
            0x1F, 3, ...bytes("two"),
            0x01, 3, 0x00, 0x70, 0x00,
            0x02, 2, 0x00, 0x70,
        ]);
        // The reader knows the block.
        const program = decodeCmdProgram(binary);
        expect(program?.error).to.be.undefined;
        const chunk = program?.chunks[1];
        expect(chunk instanceof CmdCopyrightChunk ? chunk.text : undefined).to.eql("(c) 1995");
        expect(program?.entryPointAddress).to.eql(0x7000);
    });

    it("cuts text that is too long for a block", () => {
        const binary = assembleCmd(["    org 7000h", "    com " + "x".repeat(300), "    nop"]);
        expect(binary[7 + 0]).to.eql(0x1F);
        expect(binary[7 + 1]).to.eql(255);
    });
});
