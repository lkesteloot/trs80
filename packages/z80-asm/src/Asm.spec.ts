import {describe, expect, it} from "vitest";
import {Asm, AsmOptions, FileSystem, SymbolType, trs80Filename} from "./Asm.js";
import {AsmTokenizer} from "./AsmTokenizer.js";
import {MNEMONIC_VALUES} from "./MnemonicValues.js";
import {mnemonicMap, opcodeVariantToString } from "z80-inst";
import {Disasm} from "z80-disasm";
import {hi, lo} from "z80-base";
import {normalize} from "./path.js";

// Test tokenizer.
describe("tokenizer", () => {
   it("simple identifier", () => {
       const tokenizer = new AsmTokenizer("a");
       expect(tokenizer.matches("a")).to.be.true;
       expect(tokenizer.matches("b")).to.be.false;
    });
    it("simple identifiers", () => {
        const tokenizer = new AsmTokenizer("a b c");
        expect(tokenizer.found("a")).to.be.true;
        expect(tokenizer.found("b")).to.be.true;
        expect(tokenizer.found("c")).to.be.true;
        expect(tokenizer.found("d")).to.be.false;
    });
    it("all token types", () => {
        const tokenizer = new AsmTokenizer("a + 20 <= \"abc\" ; yeah");
        expect(tokenizer.found("a")).to.be.true;
        expect(tokenizer.found("+")).to.be.true;
        expect(tokenizer.found("20")).to.be.true;
        expect(tokenizer.found("<=")).to.be.true;
        expect(tokenizer.found("\"abc\"")).to.be.true;
        expect(tokenizer.found("; yeah")).to.be.true;
        expect(tokenizer.found("; yeah")).to.be.false;
        expect(tokenizer.isEndOfLine()).to.be.true;
    });
    it("identifiers with dots", () => {
        const tokenizer = new AsmTokenizer("abc .abc . ab.cd x. .5");
        expect(tokenizer.found("abc")).to.be.true;
        expect(tokenizer.found(".abc")).to.be.true;
        expect(tokenizer.found(".")).to.be.false;
        tokenizer.tokenIndex += 1;
        expect(tokenizer.found("ab.cd")).to.be.true;
        expect(tokenizer.found("x.")).to.be.true;
        // A digit can't start a name, even after a period.
        expect(tokenizer.found(".5")).to.be.false;
    });
    it("hex number in identifier", () => {
        // We used to mis-parse "CHKX" as the hex number "CH".
        const tokenizer = new AsmTokenizer("CHKX");
        expect(tokenizer.found("chkx")).to.be.true;
        expect(tokenizer.isEndOfLine()).to.be.true;
    });
    it("af' register", () => {
        const tokenizer = new AsmTokenizer("af'");
        expect(tokenizer.found("af'")).to.be.true;
        expect(tokenizer.isEndOfLine()).to.be.true;
    })
});

interface TestLine {
    line: string;
    opcodes?: number[];
    error?: boolean;
}

function linesToFileSystem(lines: string[]): FileSystem {
    return {
        readBinaryFile(pathname: string): Uint8Array | undefined {
            return undefined;
        }, readDirectory(pathname: string): string[] | undefined {
            return undefined;
        }, readTextFile(pathname: string): string[] | undefined {
            return lines;
        }
    };
}

function runTest(testLines: TestLine[]): Asm {
    const asm = new Asm(linesToFileSystem(testLines.map(testLine => testLine.line)));
    const sourceFile = asm.assembleFile("unused.asm");
    if (sourceFile === undefined) {
        throw new Error("File not found");
    }
    const assembledLines = sourceFile.assembledLines;
    expect(assembledLines.length).to.be.equal(testLines.length);
    for (let i = 0; i < testLines.length; i++) {
        if (testLines[i].error) {
            expect(assembledLines[i].error).to.not.be.undefined;
        } else {
            expect(assembledLines[i].error).to.be.undefined;
        }
        expect(assembledLines[i].binary).to.deep.equal(testLines[i].opcodes ?? []);
    }
    return asm;
}

describe("assemble", () => {
    it("comment", () => {
        runTest([
            { line: " ; hello!", opcodes: [] },
        ]);
        runTest([
            { line: " nop ; hello!", opcodes: [0] },
        ]);
    });

    it("nop", () => {
        runTest([
            { line: " nop", opcodes: [0] },
        ]);
    });

    it("label", () => {
        const asm = runTest([
            { line: " .org 5" },
            { line: "main" },
            { line: " nop", opcodes: [0x00] },
            { line: " jp main", opcodes: [0xC3, 0x05, 0x00] }
        ]);
        expect(asm.scopes[0].get("main")?.value).to.equal(5);

    });

    it("case-insensitive label", () => {
        // Identifiers are case-insensitive.
        const asm = runTest([
            { line: " .org 5" },
            { line: " nop", opcodes: [0x00] },
            { line: "ChKX" },
            { line: " nop", opcodes: [0x00] },
            { line: " jp CHKx", opcodes: [0xC3, 0x06, 0x00] },
            { line: " jp chkx", opcodes: [0xC3, 0x06, 0x00] },
        ]);
        expect(asm.scopes[0].get("chkx")?.value).to.equal(6);
    });

    it("label w/colon", () => {
        const asm = runTest([
            { line: " .org 5" },
            { line: "main:" },
        ]);
        expect(asm.scopes[0].get("main")?.value).to.equal(5);
    });

    // Mnemonics are allowed as labels, with a colon.
    it("nop (as label)", () => {
        const asm = runTest([
            { line: " .org 5" },
            { line: "nop:" },
        ]);
        expect(asm.scopes[0].get("nop")?.value).to.equal(5);
    });

    it("label w/inst", () => {
        const asm = runTest([
            { line: " .org 5" },
            { line: "main nop", opcodes: [0] },
        ]);
        expect(asm.scopes[0].get("main")?.value).to.equal(5);
    });

    it("ld a,c", () => {
        runTest([
            { line: " ld a,c", opcodes: [0x79] },
        ]);
    });

    it("LD A,C", () => {
        runTest([
            { line: " LD A,C", opcodes: [0x79] },
        ]);
    });

    it("or 0x55", () => {
        runTest([
            { line: " or 0x55", opcodes: [0xF6, 0x55] },
        ]);
    });

    // Alternative syntaxes. https://48k.ca/zmac.html#zsyn
    it("add 0x55", () => {
        runTest([
            { line: " add 0x55", opcodes: [0xC6, 0x55] },
        ]);
    });
    it("adc 0x55", () => {
        runTest([
            { line: " adc 0x55", opcodes: [0xCE, 0x55] },
        ]);
    });
    it("sub a,0x55", () => {
        runTest([
            { line: " sub a,0x55", opcodes: [0xD6, 0x55] },
        ]);
    });
    it("sbc 0x55", () => {
        runTest([
            { line: " sbc 0x55", opcodes: [0xDE, 0x55] },
        ]);
    });
    it("cp a,0x55", () => {
        runTest([
            { line: " cp a,0x55", opcodes: [0xFE, 0x55] },
        ]);
    });
    it("and a,0x55", () => {
        runTest([
            { line: " and a,0x55", opcodes: [0xE6, 0x55] },
        ]);
    });
    it("xor a,0x55", () => {
        runTest([
            { line: " xor a,0x55", opcodes: [0xEE, 0x55] },
        ]);
    });
    it("or a,0x55", () => {
        runTest([
            { line: " or a,0x55", opcodes: [0xF6, 0x55] },
        ]);
    });
    it("jp hl", () => {
        runTest([
            { line: " jp hl", opcodes: [0xE9] },
        ]);
    });
    it("jp ix", () => {
        runTest([
            { line: " jp ix", opcodes: [0xDD, 0xE9] },
        ]);
    });
    it("jp iy", () => {
        runTest([
            { line: " jp iy", opcodes: [0xFD, 0xE9] },
        ]);
    });
    it("ex hl,de", () => {
        runTest([
            { line: " ex hl,de", opcodes: [0xEB] },
        ]);
    });
    it("ex hl,(sp)", () => {
        runTest([
            { line: " ex hl,(sp)", opcodes: [0xE3] },
        ]);
    });
    it("ex ix,(sp)", () => {
        runTest([
            { line: " ex ix,(sp)", opcodes: [0xDD, 0xE3] },
        ]);
    });
    it("ex iy,(sp)", () => {
        runTest([
            { line: " ex iy,(sp)", opcodes: [0xFD, 0xE3] },
        ]);
    });
    it("in a,0x55", () => {
        runTest([
            { line: " in a,0x55", opcodes: [0xDB, 0x55] },
        ]);
    });
    it("out 0x55,a", () => {
        runTest([
            { line: " out 0x55,a", opcodes: [0xD3, 0x55] },
        ]);
    });
    it("in a,(bc)", () => {
        runTest([
            { line: " in a,(bc)", opcodes: [0xED, 0x78] },
        ]);
    });
    it("out (bc),a", () => {
        runTest([
            { line: " out (bc),a", opcodes: [0xED, 0x79] },
        ]);
    });

    // Expression that starts with (. Disable this, it's hard to handle and user can add 0+ at the front.
    // it("ld a,(2+3)+2", () => {
    //     runTest([
    //         { line: " ld a,(2+3)+2", opcodes: [0x3E, 0x07] },
    //     ]);
    // });

    it("ld a,c w/spaces", () => {
        runTest([
            { line: " ld a , c ", opcodes: [0x79] },
        ]);
    });

    it("ddcb param", () => {
        runTest([
            { line: " rlc (ix+0x56)", opcodes: [0xDD, 0xCB, 0x56, 0x06] },
        ]);
    });

    it("bad mnemonic", () => {
        runTest([
            { line: " foo", error: true },
        ]);
    });

    it("present identifier", () => {
        runTest([
            { line: "foo .equ 6" },
            { line: " ld a,foo", opcodes: [0x3E, 0x06] },
        ]);
    });

    it("missing identifier", () => {
        runTest([
            { line: " ld a,main", opcodes: [0x3E, 0x00], error: true },
        ]);
    });

    it("#code without address", () => {
        runTest([
            { line: "#code FOO" },
            { line: " jp $", opcodes: [0xC3, 0x00, 0x00] },
        ]);
    });

    it("#code with address", () => {
        runTest([
            { line: "#code FOO, 0x4000" },
            { line: " jp $", opcodes: [0xC3, 0x00, 0x40] },
        ]);
    });

    // Positive index offset.
    it("inc (ix+5)", () => {
        runTest([
            { line: " inc (ix+5)", opcodes: [0xDD, 0x34, 0x05] },
        ]);
    });

    // Negative index offset.
    it("inc (ix-5)", () => {
        runTest([
            { line: " inc (ix-5)", opcodes: [0xDD, 0x34, 0xFB] },
        ]);
    });

    // Expression starting with negative sign. (Must not parse as "ix-(5+2)".)
    it("inc (ix-5+2)", () => {
        runTest([
            { line: " inc (ix-5+2)", opcodes: [0xDD, 0x34, 0xFD] },
        ]);
    });

    // Data pseudo-mnemonics.
    it(" .text 'ABC'", () => {
        runTest([
            { line: " .text 'ABC'", opcodes: [0x41, 0x42, 0x43] },
        ]);
    });

    it("db of equ", () => {
        runTest([
            { line: "xyz equ 255", opcodes: [] },
            { line: "abc db 255", opcodes: [0xFF] },
            { line: "def db xyz", opcodes: [0xFF] },
        ]);
    });

    it("handling of af'", () => {
        runTest([
            { line: " ex af,af'", opcodes: [0x08] },
            { line: " push af", opcodes: [0xF5] },
            { line: " push af'", error: true },
        ]);
    });

    it("assemble to documented", () => {
        runTest([
            // The last byte can be 0x40 to 0x47, but 0x46 is what's documented.
            { line: " BIT 0,(IX+$07)", opcodes: [0xDD, 0xCB, 0x07, 0x46] },
        ]);
    });
});

describe("all opcodes", () => {
    for (const [mnemonic, variants] of mnemonicMap) {
        for (const variant of variants) {
            if (variant.aliasOf !== undefined) {
                // Don't test for aliases, we don't assemble to them.
                continue;
            }
            const loadAddress = 100; // Non-zero to test the offsets.
            const disasm = new Disasm();
            const opcodes: number[] = [];
            const value = loadAddress - 10;
            for (const opcode of variant.opcodes) {
                if (typeof opcode === "number") {
                    opcodes.push(opcode);
                } else {
                    switch (opcode) {
                        case "nnnn":
                            opcodes.push(lo(value));
                            opcodes.push(hi(value));
                            break;

                        case "nn":
                            opcodes.push(lo(value));
                            break;

                        case "dd":
                            opcodes.push(lo(value));
                            break;

                        case "offset":
                            opcodes.push(lo(value - loadAddress - opcodes.length - 1));
                            break;
                    }
                }
            }
            disasm.addChunk(opcodes, loadAddress);
            disasm.addEntryPoint(loadAddress);
            const instructions = disasm.disassemble();
            const testLines: TestLine[] = [{
                line: " .org " + loadAddress,
            }].concat(instructions.map(instruction => ({
                    line: " " + instruction.toText(false),
                    opcodes: instruction.bin,
            })));
            it(opcodeVariantToString(variant), () => {
                runTest(testLines);
            });
        }
    }
});

describe("expressions", () => {
    const tests = [
        // Decimal.
        [ '0', 0 ],
        [ '00', 0 ],
        [ '5', 5 ],
        [ '123', 123 ],
        [ '0123', 123 ], // 0 prefix is not octal.
        [ '123D', 123 ], // Obscure D suffix.

        // Hex.
        [ '$AB', 0xAB ],
        [ '0xAB', 0xAB ], // Looks like B suffix.
        [ '0xAD', 0xAD ], // Looks like D suffix.
        [ '0ABH', 0xAB ],
        [ '0B1H', 0xB1 ], // Looks like 0x start.

        // Binary.
        // [ '%1010', 0b1010 ], // See SUPPORT_PERCENT_BINARY
        [ '0b1010', 0b1010 ],
        [ '1010B', 0b1010 ],

        // Octal.
        [ '0123o', 0o123 ],
        [ '0777o', 0o777 ],
        [ '0o123', 0o123 ],
        [ '0o777', 0o777 ],

        // Current address.
        [ '$', 0x1234 ],
        [ '$+1', 0x1235 ],
        [ '$-1', 0x1233 ],

        // Characters.
        [ '"A"', 65 ],
        [ "'A'", 65 ],
        [ '"A" + 1', 66 ],
        [ '1 + "A"', 66 ],
        [ '"A" | 128', 65 | 128 ],

        // Negative numbers.
        [ '-5', -5 ],
        [ '--5', 5 ],
        [ '10+---4', 6 ],
        [ '-0xAB', -0xAB ],
        [ '-0b1010', -0b1010 ],
        [ '-0ABH', -0xAB ],
        [ '-1010B', -0b1010 ],
        [ '-$AB', -0xAB ],
        // [ '-%1010', -0b1010 ], // See SUPPORT_PERCENT_BINARY
        [ '-$', -0x1234 ],

        // Function-like operators.
        [ 'lo(0x1234)', 0x34 ],
        [ 'lo 0x1234', 0x34 ],
        [ 'low(0x1234)', 0x34 ],
        [ 'low 0x1234', 0x34 ],
        [ 'hi(0x1234)', 0x12 ],
        [ 'hi 0x1234', 0x12 ],
        [ 'high(0x1234)', 0x12 ],
        [ 'high 0x1234', 0x12 ],
        [ '(high 0x1234) + 1', 0x13 ],
        [ 'high 0x1234 + 1', 0x13 ],
        [ 'high(0x1234 + 1)', 0x12 ],

        // Arithmetic operators
        ['2 + 3', 5],
        ['5 - 2', 3],
        ['4 * 6', 24],
        ['8 / 2', 4],
        ['-3 / 2', -1], // truncate
        ['7 % 3', 1],
        ['7 mod 3', 1], // zmac syntax
        ['7 Mod 3', 1], // zmac syntax (case-insensitive)

        // Bitwise operators
        ['2 & 3', 2],
        ['2 and 3', 2], // zmac syntax
        ['5 | 3', 7],
        ['5 or 3', 7], // zmac syntax
        ['6 ^ 3', 5],
        ['6 xor 3', 5], // zmac syntax
        ['~2', -3],
        ['2 << 3', 16],
        ['2 shl 3', 16], // zmac syntax
        ['8 >> 2', 2],
        ['8 shr 2', 2], // zmac syntax

        // Relational operators
        ['2 < 3', 1],
        ['2 lt 3', 1], // zmac syntax
        ['5 <= 3', 0],
        ['5 le 3', 0], // zmac syntax
        ['4 > 6', 0],
        ['4 gt 6', 0], // zmac syntax
        ['8 >= 2', 1],
        ['8 ge 2', 1], // zmac syntax

        // Equality operators
        ['2 == 3', 0],
        ['2 = 3', 0], // zmac syntax
        ['2 eq 3', 0], // zmac syntax
        ['5 != 3', 1],
        ['5 <> 3', 1], // zmac syntax
        ['5 ne 3', 1], // zmac syntax

        // Logical operators
        ['1 && 0', 0],
        ['1 || 0', 1],

        // Conditional (Ternary) operator
        ['2 > 3 ? 4 : 5', 5],

        // Complex expressions with various operators and parentheses
        ['2 + 3 * 4', 14],
        ['(2 + 3) * 4', 20],
        ['2 * 3 + 4', 10],
        ['2 * (3 + 4)', 14],
        ['8 / 2 + 3', 7],
        ['8 / (2 + 3)', 1],
        ['2 + 3 % 2', 3],
        ['(2 + 3) % 2', 1],
        ['2 << 3 + 1', 32],
        ['(2 << 3) + 1', 17],
        ['2 & 3 | 1', 3],
        ['2 ^ 3 & 1', 3],
        ['1 | 2 & 3', 3],
        ['~(2 | 3) & 0x0F', 12],
        ['2 == 3 && 4 != 5', 0],
        ['(2 == 3) || (4 != 5)', 1],
        ['2 > 3 ? 4 + 5 : 6 * 7', 42],
        ['(2 > 3 ? 4 : 5) + 6', 11],
    ];

    for (const test of tests) {
        const input = test[0];
        const expected = test[1];

        it("parsing " + input, () => {
            const asm = runTest([
                { line: " .org 0x1234" },
                { line: "foo .equ " + input },
            ]);

            expect(asm.scopes[0].get("foo")?.value).to.be.equal(expected);
        });
    }
});

function runMacroTest(testLines: string | string[], expectedOpcodes: number[]): void {
    if (typeof testLines === "string") {
        testLines = testLines.split("\n");
    }
    const asm = new Asm(linesToFileSystem(testLines));
    asm.assembleFile("unused.asm");
    const opcodes: number[] = [];
    for (const assembledLine of asm.assembledLines) {
        if (assembledLine.error !== undefined) {
            throw new Error(assembledLine.error + " in line: " + assembledLine.line);
        }
        opcodes.push(... assembledLine.binary);
    }
    expect(opcodes).to.deep.equal(expectedOpcodes);
}

/**
 * Assemble the lines with the given predefined constants (as set by addConstant()) and return the
 * assembler, throwing if any line has an error.
 */
function assembleWithConstants(testLines: string[], constants: {name: string, value: number}[]): Asm {
    const asm = new Asm(linesToFileSystem(testLines));
    for (const {name, value} of constants) {
        asm.addConstant(name, value);
    }
    asm.assembleFile("unused.asm");
    for (const assembledLine of asm.assembledLines) {
        if (assembledLine.error !== undefined) {
            throw new Error(assembledLine.error + " in line: " + assembledLine.line);
        }
    }
    return asm;
}

describe("predefined constants", () => {
    const lines = [
        "    if __MODEL__ == __MODEL_1__",
        "    ld hl,0",
        "    else",
        "    ld de,0",
        "    endif",
    ];

    /**
     * Assemble the test lines with the given current model and return all the generated bytes.
     */
    function opcodesForModel(model: number): number[] {
        const asm = assembleWithConstants(lines, [
            {name: "__MODEL__", value: model},
            {name: "__MODEL_1__", value: 1},
            {name: "__MODEL_3__", value: 3},
        ]);
        return asm.assembledLines.flatMap(line => line.binary);
    }

    it("true branch", () => {
        expect(opcodesForModel(1)).to.deep.equal([0x21, 0x00, 0x00]);
    });
    it("false branch", () => {
        expect(opcodesForModel(3)).to.deep.equal([0x11, 0x00, 0x00]);
    });
    it("false branch in #local", () => {
        // Pass 1 must see the global constants from inside the #local, or it picks the
        // wrong branch, sizes it differently from pass 2, and the label after it moves.
        const asm = assembleWithConstants([
            "    ld hl,after",
            "#local",
            "    if __MODEL__ == __MODEL_1__",
            "    nop",
            "    else",
            "    ld de,0",
            "    endif",
            "#endlocal",
            "after:",
        ], [
            {name: "__MODEL__", value: 3},
            {name: "__MODEL_1__", value: 1},
        ]);
        expect(asm.assembledLines.flatMap(line => line.binary)).to.deep.equal(
            [0x21, 0x06, 0x00, 0x11, 0x00, 0x00]);
    });
    it("constant type", () => {
        // Address 3 holds code here, but the constant must not be inferred to be code.
        const asm = assembleWithConstants(["    nop", "    nop", "    nop", "    nop"],
            [{name: "__MODEL_3__", value: 3}]);
        const symbolInfo = asm.scopes[0].get("__model_3__");
        expect(symbolInfo?.value).to.equal(3);
        expect(symbolInfo?.originalSpelling).to.equal("__MODEL_3__");
        expect(symbolInfo?.type).to.equal(SymbolType.CONSTANT);
    });
    it("constant type when used above its definition", () => {
        const asm = assembleWithConstants(["    ld a,later", "    nop", "later equ 2", "    nop"], []);
        expect(asm.scopes[0].get("later")?.type).to.equal(SymbolType.CONSTANT);
    });
    it("redefined by the program", () => {
        // A predefined constant isn't part of the program, so the program may define its own.
        const asm = assembleWithConstants([
            "__MODEL__ equ 4",
            "    ld a,__MODEL__",
        ], [{name: "__MODEL__", value: 3}]);
        expect(asm.assembledLines.map(line => line.error)).to.deep.equal([undefined, undefined]);
        expect(asm.assembledLines.flatMap(line => line.binary)).to.deep.equal([0x3E, 0x04]);
    });
});

describe("assemble", () => {
    it("macro label first", () => {
        runMacroTest([
            "foo macro",
            "    nop",
            "    endm",
            "    foo",
            "    foo",
        ], [0, 0]);
    });
    it("macro label last", () => {
        runMacroTest([
            "    macro foo",
            "    nop",
            "    endm",
            "    foo",
            "    foo",
        ], [0, 0]);
    });
    it("macro param label first", () => {
        runMacroTest([
            "foo macro p1",
            "    ld a, &p1",
            "    endm",
            "    foo 1",
            "    foo 2",
        ], [0x3E, 1, 0x3E, 2]);
    });
    it("macro param label last", () => {
        runMacroTest([
            "    macro foo p1",
            "    ld a, \\p1",
            "    endm",
            "    foo 1",
            "    foo 2",
        ], [0x3E, 1, 0x3E, 2]);
    });
    it("macro params", () => {
        runMacroTest([
            "    macro foo p1, p2",
            "    ld a, \\p1",
            "    ld a, \\p2",
            "    endm",
            "    foo 1, 2",
            "    foo 3, 4",
        ], [0x3E, 1, 0x3E, 2, 0x3E, 3, 0x3E, 4]);
    });
    it("macro tag", () => {
        runMacroTest([
            "    macro foo #p1, #p2",
            "    ld a, #p1",
            "    ld a, #p2",
            "    endm",
            "    foo 1, 2",
            "    foo 3, 4",
        ], [0x3E, 1, 0x3E, 2, 0x3E, 3, 0x3E, 4]);
    });
    it("macro arg", () => {
        runMacroTest([
            "    macro foo p",
            "    .text \\p",
            "    endm",
            "    foo 'A,B;C'",
            "    foo \"A,B;C\"",
        ], [0x41, 0x2C, 0x42, 0x3B, 0x43, 0x41, 0x2C, 0x42, 0x3B, 0x43]);
    });
    it("macro def after use", () => {
        runMacroTest(`
foo     macro
        ld a,5
        endm

        foo

bar     macro
        ld a,5
        endm`,
            [0x3E, 0x05]);
    });
    it("macro local label", () => {
        runMacroTest(`
foo     macro #abc,?def
?def:
        ld a,#abc
        jr z,?def
        endm

        foo 5
        foo 6`,
            [0x3E, 0x05, 0x28, 0xFC, 0x3E, 0x06, 0x28, 0xFC]);
    });
    it("macro <arg>", () => {
        runMacroTest(`
foo     macro #abc
        ld #abc
        endm

        foo <a,5>
        foo <a,(hl)>`,
            [0x3E, 0x05, 0x7E]);
    });
    it("if in macro", ()=>{
        runMacroTest([
            "foo macro p",
            "    if &p>0",
            "     ld hl,0",
            "    else",
            "     ld de,0",
            "    endif",
            "    endm",
            "    foo 10",
            "    foo 0",
        ], [0x21, 0x00, 0x00, 0x11, 0x00, 0x00]);
    })
    // The assembler doesn't support these yet.
    it.skip("rept in macro", ()=>{
        runMacroTest([
            "incs macro &n",
            "     rept &n",
            "      inc hl",
            "     endm",
            "    endm",
            "    incs 5",
        ], [0x23, 0x23, 0x23, 0x23, 0x23]);
    })
    it.skip("macro arg concat", ()=>{
        runMacroTest([
            "test macro &aa, &bb",
            "     ld a, &aa.&bb",
            "    endm",
            "    foo.bar equ 5",
            "    test foo, bar",
        ], [0x3e, 0x05]);
    })
});

/**
 * Assemble main.asm from the given files, and return the errors of every line, in listing order.
 */
function includeErrors(files: Map<string, string[]>): string[] {
    const asm = new Asm({
        readBinaryFile(pathname: string): Uint8Array | undefined {
            return undefined;
        }, readDirectory(pathname: string): string[] | undefined {
            return undefined;
        }, readTextFile(pathname: string): string[] | undefined {
            // Look up by the last component, so that any path to a file finds it.
            return files.get(pathname.replace(/.*\//, ""));
        }
    });
    asm.assembleFile("main.asm");
    return asm.assembledLines.flatMap(line => line.error === undefined ? [] : [line.error]);
}

describe("include", () => {
    it("loop through another file", () => {
        const errors = includeErrors(new Map([
            ["main.asm", ["#include \"other.asm\""]],
            ["other.asm", ["#include \"main.asm\""]],
        ]));
        expect(errors).to.deep.equal(["./main.asm includes itself"]);
    });
    it("loop with different paths", () => {
        // Each path is new, so only the depth limit stops it.
        const errors = includeErrors(new Map([
            ["main.asm", ["#include \"sub/../main.asm\""]],
        ]));
        expect(errors).to.deep.equal(["includes nested more than 64 deep"]);
    });
});

/**
 * Assemble main.asm from the given text and binary files, which are keyed by simplified path
 * ("sub/x.asm"), and return the bytes and the errors of every line, in listing order.
 */
function assembleFiles(files: Record<string, string[]>, binaries: Record<string, number[]> = {}):
    {bytes: number[], errors: string[]} {

    const asm = new Asm({
        readBinaryFile(pathname: string): Uint8Array | undefined {
            const bytes = binaries[normalize(pathname)];
            return bytes === undefined ? undefined : new Uint8Array(bytes);
        }, readDirectory(pathname: string): string[] | undefined {
            return undefined;
        }, readTextFile(pathname: string): string[] | undefined {
            return files[normalize(pathname)];
        }
    });
    asm.assembleFile("main.asm");
    return {
        bytes: asm.assembledLines.flatMap(line => line.binary),
        errors: asm.assembledLines.flatMap(line => line.error === undefined ? [] : [line.error]),
    };
}

describe("include spellings", () => {
    // Every spelling that includes "sub/lib.asm", written two ways.
    const spellings = [
        "#include", "include", "read", "import", ".include", "INCLUDE", "*include", "*get",
    ];
    for (const spelling of spellings) {
        const isFirstColumn = spelling.startsWith("*");
        const indent = isFirstColumn ? "" : "    ";
        for (const quote of ["\"", ""]) {
            it(spelling + " with " + (quote === "" ? "no quotes" : "quotes"), () => {
                const {bytes, errors} = assembleFiles({
                    "main.asm": [indent + spelling + " " + quote + "sub/lib.asm" + quote + " ; comment", "    db 2"],
                    "sub/lib.asm": ["    db 1"],
                });
                expect(errors).to.deep.equal([]);
                expect(bytes).to.deep.equal([1, 2]);
            });
        }
    }
    it("unquoted path with ..", () => {
        const {bytes, errors} = assembleFiles({
            "main.asm": ["    include ../lib/defs.asm"],
            "../lib/defs.asm": ["    db 7"],
        });
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([7]);
    });
    it("unquoted name ends at a comma, which is junk", () => {
        const {errors} = assembleFiles({
            "main.asm": ["    include x.asm,y"],
            "x.asm": ["    db 1"],
        });
        expect(errors.length).to.equal(1);
        expect(errors[0]).to.contain("syntax error");
    });
    it("missing filename", () => {
        expect(assembleFiles({"main.asm": ["    include"]}).errors).to.deep.equal(["missing included filename"]);
        expect(assembleFiles({"main.asm": ["    include ; none"]}).errors)
            .to.deep.equal(["missing included filename"]);
        expect(assembleFiles({"main.asm": ["*include"]}).errors).to.deep.equal(["missing included filename"]);
    });
    it("unreadable file", () => {
        expect(assembleFiles({"main.asm": ["    include nope.asm"]}).errors)
            .to.deep.equal(["cannot read file ./nope.asm"]);
    });
    it("unquoted #include of a name that looks like a keyword", () => {
        const {bytes, errors} = assembleFiles({
            "main.asm": ["#include library.asm"],
            "library.asm": ["    db 1"],
        });
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([1]);
    });
    it("include of itself", () => {
        expect(assembleFiles({"main.asm": ["    include main.asm"]}).errors)
            .to.deep.equal(["./main.asm includes itself"]);
    });
    it("*include and *get only in the first column", () => {
        const files = {"main.asm": ["    *include x.asm", "    *get x.asm"], "x.asm": ["    db 1"]};
        expect(assembleFiles(files).errors.length).to.equal(2);
    });
    it("*inc is *include, as MRAS spells it", () => {
        const {bytes, errors} = assembleFiles({"main.asm": ["*inc x.asm", "    db 2"], "x.asm": ["    db 1"]});
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([1, 2]);
    });
    it("a comment starting with * is still an error", () => {
        expect(assembleFiles({"main.asm": ["* includes stuff"]}).errors.length).to.equal(1);
        expect(assembleFiles({"main.asm": ["*included x.asm"]}).errors.length).to.equal(1);
    });
    it("maclib adds .lib", () => {
        const files = {"main.asm": ["    maclib sub/util"], "sub/util.lib": ["    db 9"], "sub/util": ["    db 8"]};
        const {bytes, errors} = assembleFiles(files);
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([9]);
    });
    it("label on an include line", () => {
        const {bytes, errors} = assembleFiles({
            "main.asm": ["    nop", "here: include x.asm", "    dw here"],
            "x.asm": ["    db 1"],
        });
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([0, 1, 1, 0]);
    });
    it("include in a false if does nothing", () => {
        const {bytes, errors} = assembleFiles({
            "main.asm": [
                "    if 0",
                "    include nope.asm",
                "    read nope.asm",
                "    import nope.asm",
                "    maclib nope",
                "    incbin nope.bin",
                "*include nope.asm",
                "*get nope.asm",
                "lbl: include nope.asm",
                "    else",
                "    db 5",
                "    endif",
            ],
        });
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([5]);
    });
    it("include in a true if", () => {
        const {bytes, errors} = assembleFiles({
            "main.asm": ["    if 1", "    include x.asm", "    endif"],
            "x.asm": ["    db 4"],
        });
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([4]);
    });
});

describe("import", () => {
    it("skips a file already included", () => {
        const {bytes, errors} = assembleFiles({
            "main.asm": ["#include \"x.asm\"", "    import x.asm", "    db 2"],
            "x.asm": ["    db 1"],
        });
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([1, 2]);
    });
    it("skips a file already imported", () => {
        const {bytes, errors} = assembleFiles({
            "main.asm": ["    import \"x.asm\"", "    import x.asm", "    db 2"],
            "x.asm": ["    db 1"],
        });
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([1, 2]);
    });
    it("skips a file already brought in by any spelling", () => {
        for (const first of ["include x.asm", "read x.asm", "*include x.asm", "*get x.asm", "maclib x"]) {
            const {bytes, errors} = assembleFiles({
                "main.asm": [first.startsWith("*") ? first : "    " + first,
                    first === "maclib x" ? "    import x.lib" : "    import x.asm", "    db 2"],
                "x.asm": ["    db 1"],
                "x.lib": ["    db 1"],
            });
            expect(errors).to.deep.equal([]);
            expect(bytes).to.deep.equal([1, 2]);
        }
    });
    it("skips a file reached by a different relative path", () => {
        const {bytes, errors} = assembleFiles({
            "main.asm": ["    include sub/x.asm", "    import other/../sub/./x.asm", "    import sub/y.asm"],
            "sub/x.asm": ["    db 1", "    import ../sub/y.asm"],
            "sub/y.asm": ["    db 2"],
        });
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([1, 2]);
    });
    it("skips a file imported from another directory", () => {
        const {bytes, errors} = assembleFiles({
            "main.asm": ["    import sub/a.asm", "    import sub/b.asm"],
            "sub/a.asm": ["    db 1", "    import common.asm"],
            "sub/b.asm": ["    db 2", "    import common.asm", "    import ../sub/common.asm"],
            "sub/common.asm": ["    db 3"],
        });
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([1, 3, 2]);
    });
    it("skips the main file", () => {
        const {bytes, errors} = assembleFiles({
            "main.asm": ["    db 1", "    import main.asm", "    import ./main.asm"],
        });
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([1]);
    });
    it("is followed by include, which includes again", () => {
        const {bytes, errors} = assembleFiles({
            "main.asm": ["    import x.asm", "    include x.asm", "    #include x.asm", "    import x.asm"],
            "x.asm": ["    db 1"],
        });
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([1, 1, 1]);
    });
    it("skips a file brought in by include library", () => {
        const asm = new Asm({
            readBinaryFile: () => undefined,
            readDirectory: (pathname) => pathname === "./lib" ? ["util.asm"] : undefined,
            readTextFile: (pathname) => ({
                "main.asm": ["    call util", "    import lib/util.asm", "#include library \"lib\""],
                "lib/util.asm": ["util: ret"],
            } as Record<string, string[]>)[normalize(pathname)],
        });
        asm.assembleFile("main.asm");
        // The import comes before the library include, so the file is imported first, and then the
        // library sees that it defines util already.
        const errors = asm.assembledLines.flatMap(line => line.error === undefined ? [] : [line.error]);
        expect(errors).to.deep.equal([]);
        expect(asm.assembledLines.flatMap(line => line.binary)).to.deep.equal([0xCD, 0x03, 0x00, 0xC9]);
    });
    it("is not run twice by later passes", () => {
        // Later passes don't include; the second pass must not report the repeat as an error.
        const {errors} = assembleFiles({
            "main.asm": ["    import x.asm", "    import x.asm", "    jp later", "later:"],
            "x.asm": ["    db 1"],
        });
        expect(errors).to.deep.equal([]);
    });
});

describe("incbin", () => {
    for (const spelling of ["incbin", "#insert", ".incbin", "INCBIN"]) {
        for (const quote of ["\"", ""]) {
            it(spelling + " with " + (quote === "" ? "no quotes" : "quotes"), () => {
                const {bytes, errors} = assembleFiles({
                    "main.asm": ["    " + spelling + " " + quote + "sub/data.bin" + quote, "    db 9"],
                }, {"sub/data.bin": [1, 2, 3]});
                expect(errors).to.deep.equal([]);
                expect(bytes).to.deep.equal([1, 2, 3, 9]);
            });
        }
    }
    it("missing file and missing name", () => {
        expect(assembleFiles({"main.asm": ["    incbin nope.bin"]}).errors)
            .to.deep.equal(["file \"./nope.bin\" not found"]);
        expect(assembleFiles({"main.asm": ["    incbin"]}).errors)
            .to.deep.equal(["must specify pathname of file to insert"]);
    });
    it("label on an incbin line", () => {
        const {bytes, errors} = assembleFiles({
            "main.asm": ["    nop", "data: incbin d.bin", "    dw data"],
        }, {"d.bin": [5, 6]});
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([0, 5, 6, 1, 0]);
    });
});

/**
 * Assemble the lines as a file, and return the assembler.
 *
 * @param lines the file's lines.
 * @param options the assembler's options.
 */
function assembleLines(lines: string[], options: AsmOptions = {}): Asm {
    const asm = new Asm(linesToFileSystem(lines), options);
    asm.assembleFile("unused.asm");
    return asm;
}

describe("macro limits", () => {
    it("recursion that stops", () => {
        // A macro may call itself, if a condition stops it.
        const asm = assembleLines([
            "    macro count #n",
            "    if #n > 0",
            "    db #n",
            "    count #n-1",
            "    endif",
            "    endm",
            "    count 5",
        ]);
        expect(asm.assembledLines.flatMap(line => line.error ?? [])).to.deep.equal([]);
        expect(asm.assembledLines.flatMap(line => line.binary)).to.deep.equal([5, 4, 3, 2, 1]);
    });
    it("recursion that doubles", () => {
        // Each call makes two, so the depth limit alone would allow 2^100 lines.
        const asm = assembleLines([
            "    macro twice",
            "    twice",
            "    twice",
            "    endm",
            "    twice",
        ]);
        const errors = new Set(asm.assembledLines.flatMap(line => line.error ?? []));
        expect(errors.has("macros expanded to more than 200000 lines")).to.be.true;
    });
});

/**
 * Assemble the lines, and return the bytes of all lines and the distinct errors.
 */
function assembleBytesAndErrors(lines: string[], options: AsmOptions = {}):
    {asm: Asm, bytes: number[], errors: string[]} {

    const asm = assembleLines(lines, options);
    return {
        asm,
        bytes: asm.assembledLines.flatMap(line => line.binary),
        errors: asm.assembledLines.flatMap(line => line.error ?? []),
    };
}

describe("forward references", () => {
    it("ds with a later constant", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "    ds cnt",
            "    jp target",
            "target: nop",
            "cnt equ 3",
        ]);
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([0xC3, 0x06, 0x00, 0x00]);
    });
    it("org with a later constant", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "    org base",
            "start: jp start",
            "base equ 100h",
        ]);
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([0xC3, 0x00, 0x01]);
    });
    it("align with a later value", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "    nop",
            "    align boundary",
            "here: jp here",
            "boundary equ 8",
        ]);
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([0x00, 0, 0, 0, 0, 0, 0, 0, 0xC3, 0x08, 0x00]);
    });
    it("ds with a later negative length", () => {
        const {errors} = assembleBytesAndErrors([
            "    ds cnt",
            "    nop",
            "cnt equ -1",
        ]);
        expect(errors).to.deep.equal(["length cannot be negative"]);
    });
    it("align with a later zero value", () => {
        const {errors} = assembleBytesAndErrors([
            "    align boundary",
            "    nop",
            "boundary equ 0",
        ]);
        expect(errors).to.deep.equal(["alignment value expected"]);
    });
    it("if with a later nonzero symbol", () => {
        const {errors} = assembleBytesAndErrors([
            "    if later",
            "    nop",
            "    endif",
            "later equ 1",
        ]);
        expect(errors).to.deep.equal(["if condition changed after the first pass; define its symbols above the if"]);
    });
    it("if with a later zero symbol", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "    if later",
            "    nop",
            "    endif",
            "later equ 0",
        ]);
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([]);
    });
    it("chain that needs several passes", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "    ds first",
            "    jp t",
            "t:  nop",
            "first equ second",
            "second equ 2",
        ]);
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([0xC3, 0x05, 0x00, 0x00]);
    });
    it("values that never settle", () => {
        // Each pass moves t to where the previous pass's ds would have put it: 2, 0, 2, ...
        const {errors} = assembleBytesAndErrors([
            "    ds 2-t",
            "t:  nop",
        ]);
        expect(errors).to.deep.equal(["t's value doesn't settle between passes"]);
    });
    it("entry point without a shift", () => {
        const {asm, errors} = assembleBytesAndErrors([
            "    nop",
            "start: nop",
            "    end start",
        ]);
        expect(errors).to.deep.equal([]);
        expect(asm.getEntryPoint().entryPoint).to.equal(1);
    });
    it("entry point that moves between passes", () => {
        const {asm, errors} = assembleBytesAndErrors([
            "    ds cnt",
            "start: nop",
            "cnt equ 3",
            "    end start",
        ]);
        expect(errors).to.deep.equal([]);
        expect(asm.getEntryPoint().entryPoint).to.equal(3);
    });
});

/**
 * Assemble one line and return its bytes and errors.
 */
function assembleOne(line: string): {bytes: number[], errors: string[]} {
    const {bytes, errors} = assembleBytesAndErrors(["    " + line]);
    return {bytes, errors};
}

describe("range checks", () => {
    /**
     * Check that a line assembles to the given bytes with no error.
     */
    function expectOk(line: string, expected: number[]): void {
        const {bytes, errors} = assembleOne(line);
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal(expected);
    }

    /**
     * Check that a line gives the given error and still assembles to the given (truncated) bytes.
     */
    function expectError(line: string, message: string, expected: number[]): void {
        const {bytes, errors} = assembleOne(line);
        expect(errors).to.deep.equal([message]);
        expect(bytes).to.deep.equal(expected);
    }

    it("byte edges", () => {
        expectOk("db -128", [0x80]);
        expectOk("db 255", [0xFF]);
        expectOk("ld a,-128", [0x3E, 0x80]);
        expectOk("ld a,255", [0x3E, 0xFF]);
        expectOk("out (254),a", [0xD3, 0xFE]);
        expectOk("ld (ix+1),255", [0xDD, 0x36, 0x01, 0xFF]);
    });
    it("byte out of range", () => {
        expectError("db 256", "256 doesn't fit in a byte (-128 to 255)", [0x00]);
        expectError("db -129", "-129 doesn't fit in a byte (-128 to 255)", [0x7F]);
        expectError("ld a,300", "300 doesn't fit in a byte (-128 to 255)", [0x3E, 0x2C]);
        expectError("ld a,-129", "-129 doesn't fit in a byte (-128 to 255)", [0x3E, 0x7F]);
        expectError("out (256),a", "256 doesn't fit in a byte (-128 to 255)", [0xD3, 0x00]);
        expectError("ld (ix+1),256", "256 doesn't fit in a byte (-128 to 255)", [0xDD, 0x36, 0x01, 0x00]);
        expectError("db 1,2,300,4", "300 doesn't fit in a byte (-128 to 255)", [1, 2, 0x2C, 4]);
    });
    it("fill value", () => {
        expectOk("ds 2,255", [0xFF, 0xFF]);
        expectOk("ds 2,-128", [0x80, 0x80]);
        expectError("ds 2,256", "256 doesn't fit in a byte (-128 to 255)", [0, 0]);
        expectError(".block 2,-129", "-129 doesn't fit in a byte (-128 to 255)", [0x7F, 0x7F]);
        expectOk("align 4,255", []);
        const {bytes, errors} = assembleBytesAndErrors(["    nop", "    align 4,256"]);
        expect(errors).to.deep.equal(["256 doesn't fit in a byte (-128 to 255)"]);
        expect(bytes).to.deep.equal([0, 0, 0, 0]);
    });
    it("word edges", () => {
        expectOk("dw -32768", [0x00, 0x80]);
        expectOk("dw 65535", [0xFF, 0xFF]);
        expectOk("ld hl,-32768", [0x21, 0x00, 0x80]);
        expectOk("jp 65535", [0xC3, 0xFF, 0xFF]);
    });
    it("word out of range", () => {
        expectError("dw 70000", "70000 doesn't fit in a word (-32768 to 65535)", [0x70, 0x11]);
        expectError("dw -32769", "-32769 doesn't fit in a word (-32768 to 65535)", [0xFF, 0x7F]);
        expectError("ld hl,65536", "65536 doesn't fit in a word (-32768 to 65535)", [0x21, 0x00, 0x00]);
        expectError("jp 70000", "70000 doesn't fit in a word (-32768 to 65535)", [0xC3, 0x70, 0x11]);
    });
    it("long edges and out of range", () => {
        expectOk(".long -2147483648", [0x00, 0x00, 0x00, 0x80]);
        expectOk(".long 4294967295", [0xFF, 0xFF, 0xFF, 0xFF]);
        expectError(".long 4294967296", "4294967296 doesn't fit in a long (-2147483648 to 4294967295)",
            [0x00, 0x00, 0x00, 0x00]);
        expectError(".long -2147483649", "-2147483649 doesn't fit in a long (-2147483648 to 4294967295)",
            [0xFF, 0xFF, 0xFF, 0x7F]);
    });
    it("index offset", () => {
        expectOk("ld a,(ix+127)", [0xDD, 0x7E, 0x7F]);
        expectOk("ld a,(ix-128)", [0xDD, 0x7E, 0x80]);
        expectOk("ld a,(iy+0)", [0xFD, 0x7E, 0x00]);
        expectError("ld a,(ix+128)", "index offset 128 is out of range (-128 to 127)", [0xDD, 0x7E, 0x80]);
        expectError("ld a,(ix-129)", "index offset -129 is out of range (-128 to 127)", [0xDD, 0x7E, 0x7F]);
        expectError("ld (ix+200),1", "index offset 200 is out of range (-128 to 127)", [0xDD, 0x36, 0xC8, 0x01]);
        expectError("ld a,(iy+256)", "index offset 256 is out of range (-128 to 127)", [0xFD, 0x7E, 0x00]);
    });
    it("org", () => {
        for (const value of [0, 65535]) {
            const {errors} = assembleBytesAndErrors(["    org " + value, "    nop"]);
            expect(errors).to.deep.equal([]);
        }
        let result = assembleBytesAndErrors(["    org 65536", "    nop"]);
        expect(result.errors).to.deep.equal(["address 65536 is out of range (0 to 65535)"]);
        result = assembleBytesAndErrors(["    org -1", "    nop"]);
        expect(result.errors).to.deep.equal(["address -1 is out of range (0 to 65535)"]);
    });
    it("division by zero", () => {
        expectError("db 7/0", "division by zero", [0]);
        expectError("db 7%0", "division by zero", [0]);
        expectError("db 7 mod 0", "division by zero", [0]);
        expectError("db 1,7/0,3", "division by zero", [1, 0, 3]);
        expectOk("db 7/2,7%4", [3, 3]);
    });
    it("forward reference that is out of range only in pass 1", () => {
        let result = assembleBytesAndErrors([
            "    ld a,b2-b1",
            "b1: nop",
            "    nop",
            "b2: nop",
        ]);
        expect(result.errors).to.deep.equal([]);
        expect(result.bytes).to.deep.equal([0x3E, 0x02, 0, 0, 0]);

        result = assembleBytesAndErrors([
            "    db 6/two",
            "two equ 2",
        ]);
        expect(result.errors).to.deep.equal([]);
        expect(result.bytes).to.deep.equal([3]);

        result = assembleBytesAndErrors([
            "    db 6%two",
            "two equ 4",
        ]);
        expect(result.errors).to.deep.equal([]);
        expect(result.bytes).to.deep.equal([2]);

        result = assembleBytesAndErrors([
            "    ld a,(ix+off)",
            "off equ 5",
        ]);
        expect(result.errors).to.deep.equal([]);
        expect(result.bytes).to.deep.equal([0xDD, 0x7E, 0x05]);
    });
    it("division by zero by a symbol defined later is still an error", () => {
        const result = assembleBytesAndErrors([
            "    db 6/zero",
            "zero equ 0",
        ]);
        expect(result.errors).to.deep.equal(["division by zero"]);
    });
});

describe("error messages", () => {
    /** Assembles one line, indented, and returns its error messages. */
    function errorsFor(line: string): string[] {
        return assembleOne("    " + line).errors;
    }

    it("names the operand problem", () => {
        expect(errorsFor("ld ixh,h")).to.deep.equal(["invalid operands for ld: ixh,h"]);
        expect(errorsFor("ex af,af")).to.deep.equal(["invalid operands for ex: af,af"]);
        expect(errorsFor("ld a,1 2")).to.deep.equal(["invalid operands for ld: a,1 2"]);
        expect(errorsFor("ld b,c,d")).to.deep.equal(["invalid operands for ld: b,c,d"]);
        expect(errorsFor("ld a,b+")).to.deep.equal(["invalid operands for ld: a,b+"]);
        expect(errorsFor("ld a ; comment")).to.deep.equal(["invalid operands for ld: a"]);
    });
    it("instruction that takes no operands", () => {
        expect(errorsFor("nop 5")).to.deep.equal(["nop takes no operands"]);
    });
    it("missing operands", () => {
        expect(errorsFor("push")).to.deep.equal(["missing operands for push"]);
        expect(errorsFor("ld")).to.deep.equal(["missing operands for ld"]);
        expect(errorsFor("ld ; comment")).to.deep.equal(["missing operands for ld"]);
    });
    it("missing close parenthesis", () => {
        expect(errorsFor("ld a,(1")).to.deep.equal(["missing close parenthesis"]);
        expect(errorsFor("ld (hl")).to.deep.equal(["missing close parenthesis"]);
    });
    it("keeps the operand's own error", () => {
        expect(errorsFor("ld a,'ABC'")).to.deep.equal(["invalid character constant"]);
        expect(errorsFor("dw 'ABC'")).to.deep.equal(["invalid character constant"]);
    });
    it("tokenizer errors win", () => {
        expect(errorsFor("ld a,18o")).to.deep.equal(["found O at end of non-octal number: 18o"]);
        expect(errorsFor("dw 18o")).to.deep.equal(["found O at end of non-octal number: 18o"]);
        expect(errorsFor("db \"abc")).to.deep.equal(["string is missing end quote"]);
        expect(errorsFor("ld a,\"abc")).to.deep.equal(["string is missing end quote"]);
        expect(errorsFor("db 5 {")).to.deep.equal(["invalid character \"{\""]);
        expect(errorsFor("ld a,5 {")).to.deep.equal(["invalid character \"{\""]);
    });
    it("operands that tokenize fine but don't parse", () => {
        // "0" and "x" are separate valid tokens, and % isn't binary here.
        expect(errorsFor("ld a,%1010")).to.deep.equal(["invalid operands for ld: a,%1010"]);
        expect(errorsFor("ld a,0x")).to.deep.equal(["invalid operands for ld: a,0x"]);
        expect(errorsFor("dw 0x")).to.deep.equal(["syntax error (\"x\")"]);
        expect(errorsFor("jp 12h3")).to.deep.equal(["invalid operands for jp: 12h3"]);
        expect(errorsFor("ld a")).to.deep.equal(["invalid operands for ld: a"]);
        expect(errorsFor("db 1+")).to.deep.equal(["syntax error at end of line"]);
    });
    it("does not add errors to lines that are fine", () => {
        expect(errorsFor("ld a,5")).to.deep.equal([]);
        const result = assembleBytesAndErrors([
            "    if 0",
            "    ld a,5 @",
            "    db \"abc",
            "    endif",
            "    macro mac #x",
            "    ld a,#x",
            "    endm",
            "    mac 5",
        ]);
        expect(result.errors).to.deep.equal([]);
        expect(result.bytes).to.deep.equal([0x3E, 5]);
    });
    it("macro and error text is not judged by its tokens", () => {
        expect(errorsFor("error it's broken")).to.deep.equal(["it's broken"]);
        const result = assembleBytesAndErrors([
            "    macro mac #x",
            "    ld a,#x",
            "    endm",
            "    mac 1,@",
        ]);
        expect(result.errors).to.deep.equal(["macro got too many arguments (2 instead of 1)"]);
    });
});

describe("first column", () => {
    /**
     * The errors of assembling the lines, which aren't indented for them.
     */
    function errorsOf(lines: string[]): string[] {
        return assembleBytesAndErrors(lines).errors;
    }

    it("rejects an instruction or directive taken as a label", () => {
        expect(errorsOf(["nop"])).to.deep.equal([
            "\"nop\" in the first column is a label; indent it, or add a colon to keep it a label"]);
        expect(errorsOf(["LD A,5"])).to.deep.equal([
            "\"LD\" in the first column is a label; indent it, or add a colon to keep it a label"]);
        expect(errorsOf([".org 100h"])).to.deep.equal([
            "\".org\" in the first column is a label; indent it, or add a colon to keep it a label"]);
        expect(errorsOf(["halt ; stop"])).to.have.length(1);
        expect(errorsOf(["end start"])).to.have.length(1);
    });
    it("checks lines in a skipped if", () => {
        // Otherwise an endif in the first column would quietly skip the rest of the file.
        expect(errorsOf(["    if 0", "endif", "    endif"])).to.have.length(1);
    });
    it("allows a label named after one with a colon or a command after it", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "nop:",
            "halt: halt",
            "data db 1",
            "ret ret",
            "org equ 5",
            "ds = 6",
            "    macro mac",
            "    db 7",
            "    endm",
            "cp mac",
        ]);
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([0x76, 1, 0xC9, 7]);
    });
});

describe("set and aset", () => {
    it("are defl with a label and one expression", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "k set 5",
            "    db k",
            "k SET k+1      ; comment, with a comma",
            "    db k",
            "j aset 7",
            "    db j",
            "j aset 8",
            "    db j",
        ]);
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([5, 6, 7, 8]);
    });
    it("is the instruction otherwise", () => {
        const {asm, bytes, errors} = assembleBytesAndErrors([
            "    set 3,a",
            "lab set 3,(ix+2)",
            "    set 3,(iy+2),a",
        ]);
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([0xCB, 0xDF, 0xDD, 0xCB, 0x02, 0xDE, 0xFD, 0xCB, 0x02, 0xDF]);
        expect(asm.scopes[0].get("lab")?.value).to.equal(2);
    });
    it("can't redefine a constant", () => {
        const {errors} = assembleBytesAndErrors([
            "k equ 5",
            "k set 6",
        ]);
        expect(errors).to.have.length(1);
    });
});

describe("two-character constants", () => {
    it("are 16-bit values with the first character in the low byte", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "    dw 'AB'",
            "    ld hl,'AB'",
            "    dw \"AB\"+1",
            "    ld bc,'A'+'B'*256",
            "    db 'AB'",
            "k   equ 'OK'",
            "    dw k",
        ]);
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([
            0x41, 0x42,
            0x21, 0x41, 0x42,
            0x42, 0x42,
            0x01, 0x41, 0x42,
            0x41, 0x42,
            0x4F, 0x4B,
        ]);
    });
    it("don't fit in a byte", () => {
        expect(assembleOne("ld a,'AB'").errors).to.deep.equal(["16961 doesn't fit in a byte (-128 to 255)"]);
        expect(assembleOne("dw 'A€'").errors).to.deep.equal(["8364 doesn't fit in a byte"]);
    });
});

describe("fill lengths", () => {
    it("reject a string, rather than reading it as a 16-bit length", () => {
        expect(assembleOne("ds \"ab\"").errors).to.deep.equal([
            "ds takes a length, not a string (use db for text)"]);
        expect(assembleOne("ds 'AB',0").errors).to.have.length(1);
        expect(assembleOne("dc 'AB',0").errors).to.deep.equal([
            "dc takes one string, or a length and a value"]);
        expect(assembleOne("ds 'A',0").bytes).to.have.length(65);
    });
});

describe("dc", () => {
    it("stores one string with the high bit of its last character set", () => {
        expect(assembleOne("dc \"abc\"")).to.deep.equal({bytes: [0x61, 0x62, 0xE3], errors: []});
        expect(assembleOne("dc 'OK' ; comment")).to.deep.equal({bytes: [0x4F, 0xCB], errors: []});
        expect(assembleOne("dc 'A'")).to.deep.equal({bytes: [0xC1], errors: []});
    });
    it("is still a fill with a number", () => {
        expect(assembleOne("dc 2,5")).to.deep.equal({bytes: [5, 5], errors: []});
        expect(assembleOne("dc 'A',0").bytes).to.have.length(65);
    });
    it("rejects an empty string and more than one", () => {
        expect(assembleOne("dc \"\"").errors).to.deep.equal(["dc needs at least one character"]);
        expect(assembleOne("dc \"ab\",\"cd\"").errors).to.have.length(1);
    });
});

describe("in and out with (bc)", () => {
    it("work for the C register", () => {
        expect(assembleOne("in c,(bc)")).to.deep.equal({bytes: [0xED, 0x48], errors: []});
        expect(assembleOne("out (bc),c")).to.deep.equal({bytes: [0xED, 0x49], errors: []});
        expect(assembleOne("in bc,(bc)").errors).to.have.length(1);
        expect(assembleOne("out (bc),bc").errors).to.have.length(1);
    });
});

describe("zmac's spellings", () => {
    it("in f,(c)", () => {
        expect(assembleOne("in f,(c)")).to.deep.equal({bytes: [0xED, 0x70], errors: []});
        expect(assembleOne("in f,(bc)")).to.deep.equal({bytes: [0xED, 0x70], errors: []});
    });
    it("sl1", () => {
        expect(assembleOne("sl1 b")).to.deep.equal({bytes: [0xCB, 0x30], errors: []});
        expect(assembleOne("SL1 (ix+2),a")).to.deep.equal({bytes: [0xDD, 0xCB, 0x02, 0x37], errors: []});
    });
    it("halves of ix and iy", () => {
        const pairs: [string, string][] = [
            ["hx", "ixh"], ["xh", "ixh"], ["lx", "ixl"], ["xl", "ixl"],
            ["hy", "iyh"], ["yh", "iyh"], ["ly", "iyl"], ["yl", "iyl"],
        ];
        for (const [alias, register] of pairs) {
            expect(assembleOne("ld a," + alias)).to.deep.equal(assembleOne("ld a," + register.toUpperCase()));
            expect(assembleOne("ld a," + alias).errors).to.deep.equal([]);
        }
        expect(assembleOne("ld HX,lx")).to.deep.equal({bytes: [0xDD, 0x65], errors: []});
    });
    it("halves of ix and iy aren't symbols", () => {
        expect(assembleBytesAndErrors(["hx equ 5"]).errors).to.have.length(1);
    });
});

describe("conditionals", () => {
    it("reject a second else", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "    if 1",
            "    db 1",
            "    else",
            "    db 2",
            "    else",
            "    db 3",
            "    endif",
        ]);
        expect(errors).to.deep.equal(["second else for the same if"]);
        expect(bytes).to.deep.equal([1]);
    });
    it("allow an else in each nested if", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "    if 0",
            "    if 1",
            "    else",
            "    endif",
            "    else",
            "    if 0",
            "    else",
            "    db 4",
            "    endif",
            "    endif",
        ]);
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([4]);
    });
});

describe("ifdef and ifndef", () => {
    /**
     * Assembles the lines and returns the bytes and errors.
     */
    function run(lines: string[]): {bytes: number[], errors: string[]} {
        const {bytes, errors} = assembleBytesAndErrors(lines);
        return {bytes, errors};
    }

    it("sees a symbol defined above", () => {
        expect(run([
            "foo equ 0",
            "    ifdef foo",
            "    db 1",
            "    endif",
            "    ifndef foo",
            "    db 2",
            "    endif",
        ])).to.deep.equal({bytes: [1], errors: []});
    });
    it("sees a label and a variable defined above", () => {
        expect(run([
            "lab: nop",
            "var defl 0",
            "    ifdef lab",
            "    db 1",
            "    endif",
            "    ifdef VAR",
            "    db 2",
            "    endif",
        ])).to.deep.equal({bytes: [0, 1, 2], errors: []});
    });
    it("doesn't see a symbol defined below, in any pass", () => {
        expect(run([
            "    ifdef foo",
            "    db 1",
            "    else",
            "    db 2",
            "    endif",
            "    ifndef foo",
            "    db 3",
            "    endif",
            "foo equ 5",
        ])).to.deep.equal({bytes: [2, 3], errors: []});
    });
    it("doesn't see a symbol that's never defined", () => {
        expect(run([
            "    ifdef nothing",
            "    db 1",
            "    endif",
            "    ifndef nothing",
            "    db 2",
            "    endif",
        ])).to.deep.equal({bytes: [2], errors: []});
    });
    it("works with the leading-dot spelling", () => {
        expect(run([
            "foo equ 1",
            "    .ifdef foo",
            "    db 1",
            "    .endif",
        ])).to.deep.equal({bytes: [1], errors: []});
    });
    it("sees a predefined symbol", () => {
        const asm = assembleWithConstants([
            "    ifdef known",
            "    db 1",
            "    endif",
            "    ifndef unknown",
            "    db 2",
            "    endif",
        ], [{name: "KNOWN", value: 0}]);
        expect(asm.assembledLines.flatMap(line => line.binary)).to.deep.equal([1, 2]);
    });
    it("counts as a reference to a symbol that's defined, and doesn't record one that isn't", () => {
        const asm = assembleWithConstants([
            "foo equ 1",
            "    ifdef foo",
            "    endif",
            "    ifndef unknown",
            "    endif",
        ], []);
        const references = asm.scopes[0].get("foo")?.references ?? [];
        expect(references.map(reference => reference.assembledLine?.line)).to.deep.equal(["    ifdef foo"]);
        expect(references.map(reference => reference.column)).to.deep.equal([10]);
        expect(asm.scopes[0].get("unknown")).to.equal(undefined);
    });
    it("sees a symbol in an enclosing scope but not in a sibling scope", () => {
        expect(run([
            "outer equ 1",
            "#local",
            "inner equ 1",
            "    ifdef outer",
            "    db 1",
            "    endif",
            "    ifdef inner",
            "    db 2",
            "    endif",
            "#endlocal",
            "#local",
            "    ifdef inner",
            "    db 3",
            "    endif",
            "    ifdef outer",
            "    db 4",
            "    endif",
            "#endlocal",
            "    ifdef inner",
            "    db 5",
            "    endif",
        ])).to.deep.equal({bytes: [1, 2, 4], errors: []});
    });
    it("doesn't count a definition in a skipped section", () => {
        expect(run([
            "    if 0",
            "foo equ 1",
            "    endif",
            "    ifdef foo",
            "    db 1",
            "    else",
            "    db 2",
            "    endif",
        ])).to.deep.equal({bytes: [2], errors: []});
    });
    it("sees a macro defined above but not below", () => {
        expect(run([
            "    ifdef above",
            "    db 1",
            "    endif",
            "    macro above",
            "    endm",
            "    ifdef above",
            "    db 2",
            "    endif",
            "    ifdef below",
            "    db 3",
            "    endif",
            "    macro below",
            "    endm",
        ])).to.deep.equal({bytes: [2], errors: []});
    });
    it("doesn't make the symbol look used", () => {
        const {asm, errors} = assembleBytesAndErrors([
            "    ifdef foo",
            "    endif",
        ]);
        expect(errors).to.deep.equal([]);
        expect(asm.scopes[0].get("foo")).to.equal(undefined);
    });
    it("doesn't bring in a library file", () => {
        const files = new Map<string, string[]>([
            ["/main.asm", ["    ifdef util", "    db 1", "    endif", "    #include library \"lib\""]],
            ["/lib/util.asm", ["util: nop"]],
        ]);
        const asm = new Asm({
            readBinaryFile(pathname: string): Uint8Array | undefined {
                return undefined;
            }, readDirectory(pathname: string): string[] | undefined {
                const prefix = pathname.replace(/\/*$/, "/");
                const names = [...files.keys()].filter(path => path.startsWith(prefix))
                    .map(path => path.substring(prefix.length));
                return names.length === 0 ? undefined : names;
            }, readTextFile(pathname: string): string[] | undefined {
                return files.get(pathname);
            }
        });
        asm.assembleFile("/main.asm");
        expect(asm.assembledLines.flatMap(line => line.error ?? [])).to.deep.equal([]);
        expect(asm.assembledLines.flatMap(line => line.binary)).to.deep.equal([]);
    });
    it("pairs else and endif inside a skipped section", () => {
        expect(run([
            "    if 0",
            "    ifdef foo",
            "    db 1",
            "    else",
            "    db 2",
            "    endif",
            "    ifndef foo",
            "    db 3",
            "    endif",
            "    else",
            "    db 4",
            "    endif",
            "    db 5",
        ])).to.deep.equal({bytes: [4, 5], errors: []});
    });
    it("rejects bad operands", () => {
        expect(run(["    ifdef", "    endif"]).errors).to.deep.equal(["ifdef needs a symbol name"]);
        expect(run(["    ifdef 5", "    endif"]).errors).to.deep.equal(["ifdef needs a symbol name"]);
        expect(run(["    ifndef foo bar", "    endif"]).errors).to.deep.equal(["syntax error (\"bar\")"]);
        expect(run(["    ifdef foo,bar", "    endif"]).errors).to.deep.equal(["syntax error (\",\")"]);
    });
});

describe("ifeq, ifne, iflt, and ifgt", () => {
    /**
     * Returns the bytes of an if of the given form on a and b, which is [1] if it's true.
     */
    function check(form: string, a: string, b: string): number[] {
        const {bytes, errors} = assembleBytesAndErrors([
            "    " + form + " " + a + "," + b,
            "    db 1",
            "    endif",
        ]);
        expect(errors).to.deep.equal([]);
        return bytes;
    }

    it("compare signed values", () => {
        expect(check("ifeq", "-1", "-1")).to.deep.equal([1]);
        expect(check("ifeq", "-1", "1")).to.deep.equal([]);
        expect(check("ifne", "-1", "1")).to.deep.equal([1]);
        expect(check("ifne", "2", "2")).to.deep.equal([]);
        expect(check("iflt", "-2", "-1")).to.deep.equal([1]);
        expect(check("iflt", "-1", "-1")).to.deep.equal([]);
        expect(check("iflt", "1", "-1")).to.deep.equal([]);
        expect(check("ifgt", "-1", "-2")).to.deep.equal([1]);
        expect(check("ifgt", "-1", "-1")).to.deep.equal([]);
        expect(check("ifgt", "-2", "-1")).to.deep.equal([]);
    });
    it("take expressions and the leading-dot spelling", () => {
        expect(check(".ifeq", "1+1", "2")).to.deep.equal([1]);
        expect(check("IFLT", "1<<2", "5")).to.deep.equal([1]);
    });
    it("work with else and nesting", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "    ifeq 1,2",
            "    db 1",
            "    else",
            "    ifgt 3,2",
            "    db 2",
            "    endif",
            "    endif",
            "    if 0",
            "    iflt 1,2",
            "    db 3",
            "    else",
            "    db 4",
            "    endif",
            "    else",
            "    db 5",
            "    endif",
        ]);
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([2, 5]);
    });
    it("evaluate a forward reference as an if does", () => {
        const {errors} = assembleBytesAndErrors([
            "    ifeq later,5",
            "    db 1",
            "    endif",
            "later equ 5",
        ]);
        expect(errors).to.deep.equal(["if condition changed after the first pass; define its symbols above the if"]);
    });
    it("define a label as an if does", () => {
        const {asm, errors} = assembleBytesAndErrors([
            "    nop",
            "lab: ifeq 1,2",
            "    endif",
        ]);
        expect(errors).to.deep.equal([]);
        expect(asm.scopes[0].get("lab")?.value).to.equal(1);
    });
    it("reject a missing comma or value", () => {
        expect(assembleBytesAndErrors(["    ifeq 1", "    endif"]).errors)
            .to.deep.equal(["ifeq needs two values, separated by a comma"]);
        expect(assembleBytesAndErrors(["    iflt", "    endif"]).errors)
            .to.deep.equal(["syntax error at end of line"]);
        expect(assembleBytesAndErrors(["    ifne 1,", "    endif"]).errors.length).to.equal(1);
        expect(assembleBytesAndErrors(["    ifgt 1,2,3", "    endif"]).errors.length).to.equal(1);
    });
});

describe("assert", () => {
    it("passes when true", () => {
        const {bytes, errors} = assembleBytesAndErrors(["    assert 1", "    assert -1", "    nop"]);
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([0]);
    });
    it("fails when 0, naming the expression as written", () => {
        const {bytes, errors} = assembleBytesAndErrors(["    assert 2-2    ; comment", "    nop"]);
        expect(errors).to.deep.equal(["assertion failed: 2-2"]);
        expect(bytes).to.deep.equal([0]);
    });
    it("accepts a forward reference that ends up true", () => {
        const {errors} = assembleBytesAndErrors([
            "    assert later == 5",
            "later equ 5",
        ]);
        expect(errors).to.deep.equal([]);
    });
    it("fails for a forward reference that ends up false", () => {
        const {errors} = assembleBytesAndErrors([
            "    assert later == 5",
            "later equ 6",
        ]);
        expect(errors).to.deep.equal(["assertion failed: later == 5"]);
    });
    it("defines a label", () => {
        const {asm, errors} = assembleBytesAndErrors(["    nop", "lab: assert 1"]);
        expect(errors).to.deep.equal([]);
        expect(asm.scopes[0].get("lab")?.value).to.equal(1);
    });
    it("is skipped in a false if", () => {
        const {errors} = assembleBytesAndErrors(["    if 0", "    assert 0", "    endif"]);
        expect(errors).to.deep.equal([]);
    });
    it("needs an expression", () => {
        expect(assembleBytesAndErrors(["    assert"]).errors.length).to.equal(1);
    });
    it("works with the leading-dot spelling", () => {
        expect(assembleBytesAndErrors(["    .assert 0"]).errors).to.deep.equal(["assertion failed: 0"]);
    });
});

describe("labels on conditional lines", () => {
    it("are defined at the line's address", () => {
        const {asm, errors} = assembleBytesAndErrors([
            "    nop",
            "a1: if 0",
            "    nop",
            "a2: else",
            "    nop",
            "a3: endif",
            "    jp a1",
        ]);
        expect(errors).to.deep.equal([]);
        expect(asm.scopes[0].get("a1")?.value).to.equal(1);
        expect(asm.scopes[0].get("a2")?.value).to.equal(1);
        expect(asm.scopes[0].get("a3")?.value).to.equal(2);
    });
    it("aren't defined in a skipped section", () => {
        const {asm, errors} = assembleBytesAndErrors([
            "    if 0",
            "b1: if 1",
            "b2: else",
            "b3: endif",
            "    endif",
        ]);
        expect(errors).to.deep.equal([]);
        expect(asm.scopes[0].get("b1")).to.equal(undefined);
        expect(asm.scopes[0].get("b2")).to.equal(undefined);
        expect(asm.scopes[0].get("b3")).to.equal(undefined);
    });
});

describe("directives in a skipped section", () => {
    it("are skipped like any other line", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "    if 0",
            "#include \"missing.asm\"",
            "#local",
            "    endif",
            "    if 1",
            "#local",
            "    db 1",
            "#endlocal",
            "    endif",
        ]);
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([1]);
    });
});

describe("error directive", () => {
    it("has a message even with no text", () => {
        expect(assembleOne("error").errors).to.deep.equal(["error directive"]);
        expect(assembleOne("error Out of room").errors).to.deep.equal(["Out of room"]);
    });
});

describe("shifts", () => {
    it("shift every bit out for a count of 32 or more", () => {
        expect(assembleOne("dw 1<<32").bytes).to.deep.equal([0, 0]);
        expect(assembleOne("dw 3 shl 100").bytes).to.deep.equal([0, 0]);
        expect(assembleOne("db 255>>32").bytes).to.deep.equal([0]);
        expect(assembleOne("db -1>>32").bytes).to.deep.equal([0xFF]);
        expect(assembleOne("dw 1<<31>>31").bytes).to.deep.equal([0xFF, 0xFF]);
    });
    it("reject a negative count", () => {
        expect(assembleOne("db 1<<-1").errors).to.deep.equal(["shift count -1 is negative"]);
        expect(assembleOne("db 1>>-2").errors).to.deep.equal(["shift count -2 is negative"]);
    });
});

describe("characters above 255", () => {
    it("are an error in a string", () => {
        const {bytes, errors} = assembleOne("db \"a€\"");
        expect(errors).to.deep.equal(["8364 doesn't fit in a byte (-128 to 255)"]);
        expect(bytes).to.deep.equal([0x61, 0xAC]);
        expect(assembleOne("db \"é\"")).to.deep.equal({bytes: [0xE9], errors: []});
    });
    it("are an error in #insert text", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "#insert",
            "a€",
            "#endinsert",
        ]);
        expect(errors).to.deep.equal(["8364 doesn't fit in a byte (-128 to 255)"]);
        expect(bytes).to.deep.equal([0x61, 0xAC, 10]);
    });
});

describe("#endinsert", () => {
    it("can be indented and in any case", () => {
        for (const marker of ["#endinsert", "    #endinsert", "\t#ENDINSERT ; done", "# endinsert"]) {
            const {bytes, errors} = assembleBytesAndErrors([
                "    #insert",
                "x",
                marker,
                "    db 1",
            ]);
            expect(errors).to.deep.equal([]);
            expect(bytes).to.deep.equal([0x78, 10, 1]);
        }
    });
    it("isn't a longer name", () => {
        const {errors} = assembleBytesAndErrors([
            "#insert",
            "#endinsertion",
        ]);
        expect(errors).to.deep.equal(["missing #endinsert"]);
    });
});

describe("macro parameters", () => {
    it("match in any case", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "    macro mac Val, ?Top",
            "?TOP: db \\val,\\VAL,\\Val",
            "    jr ?top",
            "    endm",
            "    mac 5",
        ]);
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([5, 5, 5, 0x18, 0xFB]);
    });
});

describe("macro label parameters", () => {
    it("can come first", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "    macro spin ?top",
            "?top: jr ?top",
            "    endm",
            "    spin",
            "    macro spin2 ?top, #n, ?out",
            "?top: djnz ?top",
            "?out: db #n",
            "    endm",
            "    spin2 7",
        ]);
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([0x18, 0xFE, 0x10, 0xFE, 7]);
    });
    it("don't choose the tag", () => {
        const {errors} = assembleBytesAndErrors([
            "    macro mixed ?top, a, #b",
            "    endm",
        ]);
        expect(errors).to.deep.equal(["Inconsistent tags in macro: \\ and #"]);
    });
});

describe("one error per mistake", () => {
    it("a bad macro header still consumes its body", () => {
        for (const header of ["    macro bad a b", "    macro bad &a, #b", "    macro bad 5", "    macro",
                              "    macro early"]) {
            const {asm, bytes, errors} = assembleBytesAndErrors([
                "    macro early",
                "    endm",
                header,
                "    db 1",
                "    jp later",
                "    endm",
                "later: db 2",
            ]);
            expect(errors, header).to.have.length(1);
            expect(bytes, header).to.deep.equal([2]);
            expect(asm.macros.has("bad"), header).to.equal(false);
        }
    });
    it("a bad macro header with no endm reports only the header", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "    macro bad a b",
            "    db 1",
        ]);
        expect(errors).to.deep.equal(["syntax error (\"b\")"]);
        expect(bytes).to.deep.equal([]);
    });
    it("an if with a bad condition is still opened", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "    if nope",
            "    db 1",
            "    else",
            "    db 2",
            "    endif",
        ]);
        expect(errors).to.deep.equal(["unknown identifier \"nope\""]);
        expect(bytes).to.deep.equal([2]);
    });
});

describe("macro tags", () => {
    it("can be any of the tag characters, written before the name", () => {
        for (const tag of ["!", "#", "$", "%", "&", ".", ":", "@", "\\", "^", "|", "~"]) {
            const {bytes, errors} = assembleBytesAndErrors([
                "    macro mac " + tag + "x, " + tag + "y",
                "    db " + tag + "x," + tag + "y",
                "    endm",
                "    mac 1,2",
            ]);
            expect(errors, tag).to.deep.equal([]);
            expect(bytes, tag).to.deep.equal([1, 2]);
        }
    });
});

describe("nested macro definitions", () => {
    it("are an error on the inner macro line", () => {
        const {asm, bytes, errors} = assembleBytesAndErrors([
            "    macro outer",
            "inner macro",
            "    db 1",
            "    endm",
            "    db 2",
            "    endm",
            "    db 3",
        ]);
        expect(errors).to.deep.equal(["macros can't be defined inside macros"]);
        expect(bytes).to.deep.equal([3]);
        expect(asm.macros.has("outer")).to.equal(false);
        expect(asm.macros.has("inner")).to.equal(false);
    });
});

describe("#include library", () => {
    /**
     * Assembles "/main.asm" with a library in "/lib", from a map of full paths to lines.
     */
    function assembleWithLibrary(files: Map<string, string[]>): {bytes: number[], errors: string[]} {
        const asm = new Asm({
            readBinaryFile(pathname: string): Uint8Array | undefined {
                return undefined;
            }, readDirectory(pathname: string): string[] | undefined {
                const prefix = pathname.replace(/\/*$/, "/");
                const names = [...files.keys()].filter(path => path.startsWith(prefix)).map(path => path.substring(prefix.length));
                return names.length === 0 ? undefined : names;
            }, readTextFile(pathname: string): string[] | undefined {
                return files.get(pathname);
            }
        });
        asm.assembleFile("/main.asm");
        return {
            bytes: asm.assembledLines.flatMap(line => line.binary),
            errors: asm.assembledLines.flatMap(line => line.error ?? []),
        };
    }

    it("follows a chain of library files", () => {
        const {bytes, errors} = assembleWithLibrary(new Map([
            ["/main.asm", ["    call first", "    #include library \"lib\""]],
            ["/lib/first.asm", ["first: call second"]],
            ["/lib/SECOND.S", ["second: call third"]],
            ["/lib/third.Asm", ["third: ret"]],
        ]));
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([0xCD, 3, 0, 0xCD, 6, 0, 0xCD, 9, 0, 0xC9]);
    });
    it("includes a file once even if it doesn't define its name", () => {
        const {errors} = assembleWithLibrary(new Map([
            ["/main.asm", ["    call odd", "    #include library \"lib\""]],
            ["/lib/odd.asm", ["    nop"]],
        ]));
        expect(errors).to.deep.equal(["unknown identifier \"odd\""]);
    });
    it("skips a symbol defined below", () => {
        const {bytes, errors} = assembleWithLibrary(new Map([
            ["/main.asm", ["    call later", "    #include library \"lib\"", "later: ret"]],
            ["/lib/later.asm", ["later: nop"]],
        ]));
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([0xCD, 3, 0, 0xC9]);
    });
    it("rejects two files for one name", () => {
        const {errors} = assembleWithLibrary(new Map([
            ["/main.asm", ["    call both", "    #include library \"lib\""]],
            ["/lib/both.asm", ["both: ret"]],
            ["/lib/both.s", ["both: ret"]],
        ]));
        expect(errors).to.include("library has more than one file for \"both\": both.asm, both.s");
    });
});

/**
 * Assemble the lines, and return each line that has an error as "line: error", with the
 * line's zero-based index in the listing.
 */
function errorsByLine(lines: string[]): string[] {
    const asm = assembleLines(lines);
    return asm.assembledLines.flatMap((line, i) => line.error === undefined ? [] : [i + ": " + line.error]);
}

describe("unclosed blocks", () => {
    it("#local is reported on its line", () => {
        expect(errorsByLine([
            "#local",
            "#local",
            "    nop",
            "#endlocal",
            "    nop",
        ])).to.deep.equal(["0: missing #endlocal"]);
    });
    it("each open #local is reported", () => {
        expect(errorsByLine([
            "#local",
            "#local",
            "    nop",
        ])).to.deep.equal(["0: missing #endlocal", "1: missing #endlocal"]);
    });
    it("#insert is reported on its line", () => {
        expect(errorsByLine([
            "    nop",
            "#insert",
            "text",
        ])).to.deep.equal(["1: missing #endinsert"]);
    });
});

describe("errors in included files", () => {
    /**
     * Assembles "/main.asm" from a map of full paths to lines, and returns the rolled-up error
     * of each line of the main file, by zero-based line number.
     */
    function mainFileErrors(files: Map<string, string[]>): Map<number, string | undefined> {
        const asm = new Asm({
            readBinaryFile(pathname: string): Uint8Array | undefined {
                return undefined;
            }, readDirectory(pathname: string): string[] | undefined {
                const prefix = pathname.replace(/\/*$/, "/");
                const names = [...files.keys()].filter(path => path.startsWith(prefix)).map(path => path.substring(prefix.length));
                return names.length === 0 ? undefined : names;
            }, readTextFile(pathname: string): string[] | undefined {
                return files.get(pathname);
            }
        });
        const sourceFile = asm.assembleFile("/main.asm");
        const errors = new Map<number, string | undefined>();
        for (const line of sourceFile!.assembledLines) {
            if (line.fileInfo === sourceFile!.fileInfo && line.lineNumber !== undefined) {
                errors.set(line.lineNumber, line.rolledUpError);
            }
        }
        return errors;
    }

    it("shows on the #include line", () => {
        const errors = mainFileErrors(new Map([
            ["/main.asm", ["    nop", "#include \"bad.asm\"", "    nop"]],
            ["/bad.asm", ["    nop", "    ld a,", "    ld b,"]],
        ]));
        expect([...errors.values()]).to.deep.equal([
            undefined, "bad.asm line 2: invalid operands for ld: a,", undefined]);
    });
    it("names the innermost file through nested includes", () => {
        const errors = mainFileErrors(new Map([
            ["/main.asm", ["#include \"inc/outer.asm\""]],
            ["/inc/outer.asm", ["    nop", "#include \"inner.asm\""]],
            ["/inc/inner.asm", ["    foo"]],
        ]));
        expect(errors.get(0)).to.equal("inner.asm line 1: unknown mnemonic \"foo\"");
    });
    it("uses the line of the macro call in the included file", () => {
        const errors = mainFileErrors(new Map([
            ["/main.asm", ["    macro bad", "    ld a,", "    endm", "#include \"calls.asm\""]],
            ["/calls.asm", ["    nop", "    bad"]],
        ]));
        expect(errors.get(3)).to.equal("calls.asm line 2: invalid operands for ld: a,");
    });
    it("doesn't replace the #include line's own error", () => {
        const errors = mainFileErrors(new Map([
            ["/main.asm", ["#include \"bad.asm\" junk"]],
            ["/bad.asm", ["    ld a,"]],
        ]));
        expect(errors.get(0)).to.contain("syntax error");
    });
    it("shows on the #include library line", () => {
        const errors = mainFileErrors(new Map([
            ["/main.asm", ["    call first", "    #include library \"lib\""]],
            ["/lib/first.asm", ["first: call second"]],
            ["/lib/second.asm", ["second: ld a,"]],
        ]));
        expect(errors.get(1)).to.equal("second.asm line 1: invalid operands for ld: a,");
    });
});

describe("messages for forms that don't exist", () => {
    it("list the allowed values", () => {
        expect(assembleOne(" out (c),1").errors).to.deep.equal(["1 is not a valid value for out; it must be 0"]);
        expect(assembleOne(" im 3").errors).to.deep.equal(["3 is not a valid value for im; it must be 0, 1, or 2"]);
        expect(assembleOne(" set 8,(hl)").errors).to.deep.equal(["8 is not a valid value for set; it must be 0 to 7"]);
    });
    it("don't list too many values", () => {
        expect(assembleOne(" rst 9").errors).to.deep.equal(["9 is not a valid value for rst"]);
    });
    it("say a target is quoted", () => {
        expect(assembleOne("#target \"rom\"").errors).to.deep.equal(["target \"rom\" must not be in quotes"]);
        expect(assembleOne("#target \"rom").errors).to.deep.equal(["string is missing end quote"]);
    });
    it("say an #insert filename is unterminated", () => {
        expect(assembleOne("#insert \"data.bin").errors).to.deep.equal(["string is missing end quote"]);
    });
});

describe("mnemonics as values", () => {
    /**
     * The value that zmac gives the bytes of an instruction: the bytes in memory order, from
     * the low byte up.
     */
    function bytesAsValue(bytes: number[]): number {
        return bytes.reduceRight((value, byte) => value*256 + byte, 0);
    }

    // The form of each mnemonic that takes operands that its value is the opcode of.
    const FORMS = new Map([
        ["adc", "adc a,b"], ["add", "add a,b"], ["and", "and b"], ["bit", "bit 0,b"],
        ["call", "call 0"], ["cp", "cp b"], ["dec", "dec b"], ["djnz", "djnz $+2"],
        ["ex", "ex de,hl"], ["im", "im 0"], ["in", "in a,(0)"], ["inc", "inc b"],
        ["jp", "jp 0"], ["jr", "jr $+2"], ["ld", "ld b,b"], ["or", "or b"],
        ["out", "out (0),a"], ["pop", "pop bc"], ["push", "push bc"], ["res", "res 0,b"],
        ["rl", "rl b"], ["rlc", "rlc b"], ["rr", "rr b"], ["rrc", "rrc b"], ["rst", "rst 0"],
        ["sbc", "sbc a,b"], ["set", "set 0,b"], ["sl1", "sl1 b"], ["sla", "sla b"],
        ["sll", "sll b"], ["sra", "sra b"], ["srl", "srl b"], ["sub", "sub b"], ["xor", "xor b"],
    ]);

    it("are the opcodes of the instructions", () => {
        for (const [mnemonic, value] of MNEMONIC_VALUES) {
            const form = FORMS.get(mnemonic) ?? mnemonic;
            const {bytes, errors} = assembleOne(form);
            expect(errors, form).to.deep.equal([]);
            // Drop the operand bytes.
            const opcodeLength = Math.max(1, Math.ceil(Math.log2(value + 1)/8));
            expect(bytesAsValue(bytes.slice(0, opcodeLength)), form).to.equal(value);
        }
    });
    it("cover every mnemonic", () => {
        // Every mnemonic we assemble has a value, as in zmac.
        for (const mnemonic of mnemonicMap.keys()) {
            expect(MNEMONIC_VALUES.has(mnemonic), mnemonic).to.be.true;
        }
    });
    it("are values in expressions", () => {
        expect(assembleOne("dw ldir").bytes).to.deep.equal([0xED, 0xB0]);
        expect(assembleOne("dw LdIr+1").bytes).to.deep.equal([0xEE, 0xB0]);
        expect(assembleOne("ld a,ret").bytes).to.deep.equal([0x3E, 0xC9]);
        expect(assembleOne("db and").bytes).to.deep.equal([0xA0]);
    });
    it("lose to a symbol with the same name", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "    dw ldir",
            "ldir equ 5",
        ]);
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([5, 0]);
    });
    it("don't include other names", () => {
        expect(assembleOne("db xra").errors).to.deep.equal(["unknown identifier \"xra\""]);
    });
});

describe("macro names", () => {
    it("can't be instructions", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "    macro LD a",
            "    nop",
            "    endm",
            "    ld a,b",
        ]);
        expect(errors).to.deep.equal(["\"ld\" is an instruction, so it can't be a macro name"]);
        expect(bytes).to.deep.equal([0x78]);
    });
    it("can't be directives, in either form", () => {
        const {errors} = assembleBytesAndErrors([
            "    macro defs",
            "    endm",
            "db macro",
            "    endm",
        ]);
        expect(errors).to.deep.equal([
            "\"defs\" is a directive, so it can't be a macro name",
            "\"db\" is a directive, so it can't be a macro name",
        ]);
    });
});

describe("parenthesized values in operands", () => {
    it("are values when the operand goes on after the parenthesis", () => {
        expect(assembleOne("ld a,(2+3)*4").bytes).to.deep.equal([0x3E, 20]);
        expect(assembleOne("ld a,(2+3) * 4 ; comment").bytes).to.deep.equal([0x3E, 20]);
        expect(assembleOne("ld hl,(4000h)+1").bytes).to.deep.equal([0x21, 0x01, 0x40]);
        expect(assembleOne("bit (1+1)*2,a").bytes).to.deep.equal([0xCB, 0x67]);
    });
    it("are memory references when the parenthesis ends the operand", () => {
        expect(assembleOne("ld a,(5)").bytes).to.deep.equal([0x3A, 5, 0]);
        expect(assembleOne("ld a,(5) ; comment").bytes).to.deep.equal([0x3A, 5, 0]);
        expect(assembleOne("ex (sp),hl").bytes).to.deep.equal([0xE3]);
        expect(assembleOne("ld (ix+(2)),a").bytes).to.deep.equal([0xDD, 0x77, 2]);
        expect(assembleOne("ld a,((2+3)*4)").bytes).to.deep.equal([0x3A, 20, 0]);
    });
    it("need a form that takes a value", () => {
        expect(assembleOne("ld (5)+1,a").errors).to.deep.equal(["invalid operands for ld: (5)+1,a"]);
        expect(assembleOne("ld a,(1+2").errors).to.deep.equal(["missing close parenthesis"]);
    });
});

describe("register and flag names", () => {
    it("can't be labels", () => {
        expect(assembleBytesAndErrors(["hl:: nop", "Nz equ 1", "xh = 2"]).errors).to.deep.equal([
            "\"hl\" is a register, so it can't be a label",
            "\"Nz\" is a flag, so it can't be a label",
            "\"xh\" is a register, so it can't be a label",
        ]);
    });
    it("can't be macro names, in either form", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "    macro c",
            "    endm",
            "m: macro",
            "    endm",
            "    nop",
        ]);
        expect(errors).to.deep.equal([
            "\"c\" is a register, so it can't be a macro name",
            "\"m\" is a flag, so it can't be a macro name",
        ]);
        expect(bytes).to.deep.equal([0]);
    });
    it("can start longer names", () => {
        expect(assembleBytesAndErrors(["hlx: nop", "m2 equ 1"]).errors).to.deep.equal([]);
    });
});

describe("$ followed by a word", () => {
    it("is a hex number if it's one", () => {
        expect(assembleOne("ld hl,$abc").bytes).to.deep.equal([0x21, 0xBC, 0x0A]);
        expect(assembleOne("ld hl,$12h").bytes).to.deep.equal([0x21, 0x12, 0x00]);
    });
    it("is an error if it's an operator word", () => {
        const message = (word: string) => "\"" + word + "\" isn't a hex number; for the address, put a space after the $";
        expect(assembleOne("ld hl,$and 0ffh").errors).to.deep.equal([message("$and")]);
        expect(assembleOne("ld hl,$or 1").errors).to.deep.equal([message("$or")]);
        expect(assembleOne("ld hl,$SHL 1").errors).to.deep.equal([message("$SHL")]);
    });
    it("is a name otherwise", () => {
        expect(assembleOne("ld hl,$abz").errors).to.deep.equal(["unknown identifier \"$abz\""]);
        expect(assembleClean(["$HIMEM equ 4049h", "    ld hl,($HIMEM)"])).to.deep.equal([0x2A, 0x49, 0x40]);
        expect(assembleClean(["$12xy equ 5", "    ld a,$12xy"])).to.deep.equal([0x3E, 5]);
    });
    it("is the address when followed by a space or an operator", () => {
        expect(assembleOne("ld hl,$ or 1").bytes).to.deep.equal([0x21, 0x01, 0x00]);
        expect(assembleOne("ld hl,$+1").bytes).to.deep.equal([0x21, 0x01, 0x00]);
    });
    it("is a tag and name in a macro header", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "    macro mac $val, $ab",
            "    db $val, $ab",
            "    endm",
            "    mac 1,2",
        ]);
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([1, 2]);
    });
});

/**
 * Assemble the lines, expect no errors, and return the bytes.
 */
function assembleClean(lines: string[]): number[] {
    const {bytes, errors} = assembleBytesAndErrors(lines);
    expect(errors).to.deep.equal([]);
    return bytes;
}

// The manual's porting chapter lists only what differs from other assemblers. These are
// the features it no longer lists because they work unchanged.
describe("other assemblers' syntax that works unchanged", () => {
    it("EDTASM", () => {
        expect(assembleClean([
            "    org 5200h",
            "start ld a,'A'",
            "    ld hl,0a000h",
            "    ld a,17o",
            "    ld a,100d",
            "    db 'A'+80h",
            "    defm 'Hi'",
            "    defw 1234h",
            "    defb 1,2",
            "    defs 3",
            "    ld a,0ffh&0fh",
            "    ld hl,$+3",
            "    end start",
        ])).to.deep.equal([
            0x3E, 0x41, 0x21, 0x00, 0xA0, 0x3E, 0x0F, 0x3E, 0x64, 0xC1, 0x48, 0x69,
            0x34, 0x12, 0x01, 0x02, 0x3E, 0x0F, 0x21, 0x18, 0x52,
        ]);
        expect(assembleOne("ld a,ffh").errors).to.have.length(1);
    });
    it("M80", () => {
        expect(assembleClean([
            "disk equ 1",
            "start: db 1,2",
            "    dw 1234h",
            "    ds 2,0",
            "    defm \"Hi\"",
            "    if disk",
            "    ld a,1",
            "    else",
            "    ld a,2",
            "    endif",
            "    dc 2,0",
            "k   set 5",
            "k   defl 5",
            "k   = 6",
            "    ld a,k",
            "    title Test",
            "    subttl Part",
            "    page 50",
            "    name ('test')",
            "    .list",
            "*eject",
            "    cond 1",
            "GO::",
            "    db \"a\"\"b\"",
            "    endc",
            "    dc 'AB'",
        ])).to.deep.equal([0x01, 0x02, 0x34, 0x12, 0x00, 0x00, 0x48, 0x69, 0x3E, 0x01, 0x00, 0x00, 0x3E, 0x06, 0x61, 0x22, 0x62, 0x41, 0xC2]);
    });
    it("zmac data and symbols", () => {
        expect(assembleClean([
            "    ld hl,'LH'",
            "    dw ldir",
            "    ds 2",
            "    ds 2,0",
            "    dc 2,5",
            "    dc \"ab\"",
            "k   aset 5",
            "k   set 5",
            "k   defl 5",
            "k   = k+1",
            "    ld a,k",
        ])).to.deep.equal([0x21, 0x4C, 0x48, 0xED, 0xB0, 0x00, 0x00, 0x05, 0x05, 0x61, 0xE2, 0x3E, 0x06]);
    });
    it("zmac data spellings", () => {
        expect(assembleClean([
            "    text \"a\"",
            "    ascii \"b\"",
            "    byte 1",
            "    word 2",
            "    defd 3",
            "    dword 4",
            "    def3 5",
            "    d3 6",
            "    block 1,7",
            "    rmem 1,8",
            "    bytes 1,9",
            "    bytes \"ab\"",
        ])).to.deep.equal([
            0x61, 0x62, 0x01, 0x02, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00,
            0x05, 0x00, 0x00, 0x06, 0x00, 0x00, 0x07, 0x08, 0x09, 0x61, 0xE2,
        ]);
        expect(assembleOne("bytes \"\"").errors).to.deep.equal(["bytes needs at least one character"]);
    });
    it("zmac's leading dot on any directive", () => {
        expect(assembleClean([
            "    .defb 1",
            "    .defw 2",
            "    .defs 1,3",
            "    .if 1",
            "    .def3 4",
            "    .else",
            "    .defb 5",
            "    .endif",
            "k   .equ 6",
            "    .rmem 1,k",
            "    .end",
        ])).to.deep.equal([0x01, 0x02, 0x00, 0x03, 0x04, 0x00, 0x00, 0x06]);
        // A label that starts with a dot is still a label, even if the rest is a directive.
        expect(assembleClean([".end:", "    jr .end"])).to.deep.equal([0x18, 0xFE]);
        // Instructions don't take the dot, and directives take only one.
        expect(assembleOne(".nop").errors).to.have.length(1);
        expect(assembleOne("..db 1").errors).to.have.length(1);
        // Nor can a dotted directive be a macro's name.
        expect(assembleBytesAndErrors(["    macro .defb", "    endm"]).errors).to.have.length(1);
    });
    it("zmac macros", () => {
        expect(assembleClean([
            "    macro put2 #value",
            "    ld a,#value",
            "    endm",
            "    put2 6",
            "    macro emit list",
            "    db \\list",
            "    endm",
            "    emit <1,2>",
            "    macro join a, b",
            "    db \\a\\b",
            "    endm",
            "    join 1,2",
        ])).to.deep.equal([0x3E, 0x06, 0x01, 0x02, 0x0C]);
    });
    it("zmac operators", () => {
        const cases: [string, number][] = [
            ["2+2*3", 8], ["10 mod 3", 1], ["1 shl 3", 8], ["3 le 4", 1], ["5 <> 4", 1],
            ["6 and 3", 2], ["6 xor 3", 5], ["6 or 3", 7], ["hi 1234h", 0x12], ["1==1", 1], ["1&&2", 1],
        ];
        for (const [expression, value] of cases) {
            expect(assembleOne("ld a," + expression), expression).to.deep.equal({bytes: [0x3E, value], errors: []});
        }
    });
    it("zmac undocumented instructions and syntax variants", () => {
        const cases: [string, number[]][] = [
            ["sl1 b", [0xCB, 0x30]],
            ["sll b", [0xCB, 0x30]],
            ["in (c)", [0xED, 0x70]],
            ["in f,(c)", [0xED, 0x70]],
            ["out (c),0", [0xED, 0x71]],
            ["res 0,(ix+1),b", [0xDD, 0xCB, 0x01, 0x80]],
            ["ld a,ixh", [0xDD, 0x7C]],
            ["ld a,hx", [0xDD, 0x7C]],
            ["ld a,xh", [0xDD, 0x7C]],
            ["add b", [0x80]],
            ["jp hl", [0xE9]],
            ["ex hl,de", [0xEB]],
            ["in b,(bc)", [0xED, 0x40]],
            ["in c,(bc)", [0xED, 0x48]],
            ["out (bc),c", [0xED, 0x49]],
            ["in c,(c)", [0xED, 0x48]],
            ["out (c),c", [0xED, 0x49]],
        ];
        for (const [line, bytes] of cases) {
            expect(assembleOne(line), line).to.deep.equal({bytes, errors: []});
        }
    });
    it("zasm", () => {
        expect(assembleClean([
            "#local",
            "t   equ 4",
            "    ld a,t",
            "#endlocal",
            "    db hi(1234h)",
            "    db lo(1234h)",
            "    db \"ab\",\"c\"+80h",
        ])).to.deep.equal([0x3E, 0x04, 0x12, 0x34, 0x61, 0x62, 0xE3]);
    });
});

describe("zmac compatibility additions", () => {
    it("octal with a q suffix", () => {
        expect(assembleOne("ld a,17q")).to.deep.equal({bytes: [0x3E, 0x0F], errors: []});
        expect(assembleOne("ld a,17Q")).to.deep.equal({bytes: [0x3E, 0x0F], errors: []});
        expect(assembleOne("ld a,17o")).to.deep.equal({bytes: [0x3E, 0x0F], errors: []});
        expect(assembleOne("ld a,18q").errors).to.deep.equal(["found Q at end of non-octal number: 18q"]);
    });
    it("not is ~", () => {
        expect(assembleOne("ld a,not 0")).to.deep.equal({bytes: [0x3E, 0xFF], errors: []});
        expect(assembleOne("ld a,NOT 0Fh")).to.deep.equal({bytes: [0x3E, 0xF0], errors: []});
        expect(assembleOne("ld a,not not 5")).to.deep.equal({bytes: [0x3E, 0x05], errors: []});
        expect(assembleOne("ld a,not 0 and 7")).to.deep.equal({bytes: [0x3E, 0x07], errors: []});
    });
    it("square brackets group", () => {
        expect(assembleOne("ld a,[1+2]")).to.deep.equal({bytes: [0x3E, 0x03], errors: []});
        expect(assembleOne("ld a,(1+2)")).to.deep.equal({bytes: [0x3A, 0x03, 0x00], errors: []});
        expect(assembleOne("ld a,[1+2]*2")).to.deep.equal({bytes: [0x3E, 0x06], errors: []});
        expect(assembleOne("ld a,[[1+2]*2]+1")).to.deep.equal({bytes: [0x3E, 0x07], errors: []});
        expect(assembleOne("ld a,([1+2])")).to.deep.equal({bytes: [0x3A, 0x03, 0x00], errors: []});
        expect(assembleOne("db [1+2]")).to.deep.equal({bytes: [0x03], errors: []});
        expect(assembleOne("ld a,[1+2").errors).to.deep.equal(["missing close bracket"]);
        expect(assembleOne("ld a,[1+2)").errors).to.deep.equal(["missing close bracket"]);
    });
    it("assignment shorthand", () => {
        const cases: [string, number][] = [
            ["+= 5", 6], ["-= 5", -4], ["*= 2+3", 5], ["/= 2", 0], ["%= 2", 1], ["&= 3", 1], ["|= 6", 7],
            ["^= 3", 2], ["&&= 5", 1], ["||= 0", 1], ["<<= 3", 8], [">>= 1", 0], ["++", 2], ["--", 0],
        ];
        for (const [operation, value] of cases) {
            const lines = ["n   defl 1", "n   " + operation, "    db n"];
            expect(assembleBytesAndErrors(lines), operation).to.deep.include({errors: [], bytes: [value & 0xFF]});
        }
        // Spacing.
        expect(assembleClean(["n = 1", "n ++", "n++", "n += 1", "n+=1", "n -- ", "n--", "n-=1", "    db n"]))
            .to.deep.equal([2]);
        // A variable starts from any earlier definition, and the old value is used.
        expect(assembleClean(["n = 3", "n *= n", "    db n", "n |= 0x10", "    db n"])).to.deep.equal([9, 0x19]);
    });
    it("assignment shorthand errors", () => {
        expect(assembleBytesAndErrors(["n equ 5", "n += 1"]).errors)
            .to.deep.equal(["n is already defined with a different value"]);
        expect(assembleBytesAndErrors(["n: nop", "n++"]).errors)
            .to.deep.equal(["n is already defined with a different value"]);
        // Without an earlier value it's the same error as "xx defl xx+1".
        expect(assembleBytesAndErrors(["xx += 1"]).errors)
            .to.deep.equal(assembleBytesAndErrors(["xx defl xx+1"]).errors);
        expect(assembleBytesAndErrors(["xx += 1"]).errors).to.have.length(1);
        expect(assembleBytesAndErrors(["    += 1"]).errors).to.deep.equal(["must have label for constant"]);
        expect(assembleBytesAndErrors(["    ++"]).errors).to.deep.equal(["must have label for constant"]);
        expect(assembleBytesAndErrors(["n = 1", "n += 1 2"]).errors).to.have.length(1);
        expect(assembleBytesAndErrors(["n = 1", "n /= 0"]).errors).to.deep.equal(["division by zero"]);
        expect(assembleBytesAndErrors(["n = 1", "n ++ 1"]).errors).to.have.length(1);
        // "+ =" isn't an operator.
        expect(assembleBytesAndErrors(["n = 1", "n + = 1"]).errors).to.have.length(1);
    });
    it("min and max", () => {
        expect(assembleClean(["lo1 min 3,5", "hi1 max 3,5", "    db lo1,hi1"])).to.deep.equal([3, 5]);
        expect(assembleClean(["lo1 min -1,1", "hi1 max -1,1", "    db lo1,hi1"])).to.deep.equal([0xFF, 1]);
        expect(assembleClean(["val min 1+1,3", "val max val,1", "    db val"])).to.deep.equal([2]);
        expect(assembleClean(["val: MIN 7,2", "    db val"])).to.deep.equal([2]);
        expect(assembleClean(["val .max 7,2", "    db val"])).to.deep.equal([7]);
        // Defines a variable.
        expect(assembleClean(["val min 3,5", "val min 1,2", "    db val"])).to.deep.equal([1]);
        expect(assembleBytesAndErrors(["val equ 3", "val min 1,2"]).errors)
            .to.deep.equal(["val is already defined with a different value"]);
        expect(assembleOne("min 1,2").errors).to.deep.equal(["must have label for min"]);
        expect(assembleOne("max 1,2").errors).to.deep.equal(["must have label for max"]);
        expect(assembleBytesAndErrors(["val min 1"]).errors).to.deep.equal(["min needs two values, separated by a comma"]);
        expect(assembleBytesAndErrors(["val min 1,2,3"]).errors).to.have.length(1);
    });
    it("pfix and pfiy", () => {
        expect(assembleOne("pfix")).to.deep.equal({bytes: [0xDD], errors: []});
        expect(assembleOne("PFIY")).to.deep.equal({bytes: [0xFD], errors: []});
        expect(assembleClean(["    pfix", "    ld a,b"])).to.deep.equal([0xDD, 0x78]);
        expect(assembleOne("pfix 5").errors).to.have.length(1);
        expect(assembleOne("pfiy a").errors).to.have.length(1);
    });
});

/**
 * Assemble the lines and return, for each line of the assembly (including expanded ones), whether
 * it's listed, as "L" or "-".
 */
function listedFlags(lines: string[], options: AsmOptions = {}): string {
    const asm = assembleLines(lines, options);
    return asm.assembledLines.map(line => line.listed ? "L" : "-").join("");
}

describe("list and nolist", () => {
    it("controls which lines are listed", () => {
        expect(listedFlags(["    nop", "    nolist", "    nop", "    nop", "    list", "    nop"])).to.equal("LL--LL");
    });
    it("accepts a leading dot", () => {
        expect(listedFlags(["    .nolist", "    nop", "    .list", "    nop"])).to.equal("L-LL");
    });
    it("lists everything without them", () => {
        expect(listedFlags(["    nop", "    nop"])).to.equal("LL");
    });
    it("starts on again each pass", () => {
        // The forward reference forces more than one pass, and the lines are still listed after a nolist.
        expect(listedFlags(["    nolist", "    jp later", "later: nop", "    list", "    nop"])).to.equal("L--LL");
    });
    it("lists a nolist when already off", () => {
        expect(listedFlags(["    nolist", "    nolist", "    nop", "    list", "    list"])).to.equal("LL-LL");
    });
    it("takes an expression for list", () => {
        expect(listedFlags(["    nolist", "    list 1", "    nop"])).to.equal("LLL");
        expect(listedFlags(["    list -1", "    nop", "    list 1", "    nop"])).to.equal("L-LL");
        expect(listedFlags(["    nolist", "    list 0", "    nop"])).to.equal("LL-");
        expect(listedFlags(["    list 0", "    nop"])).to.equal("LL");
        expect(listedFlags(["    list 1-2", "    nop"])).to.equal("L-");
    });
    it("reports a bad expression for list", () => {
        expect(assembleOne("    list (").errors).to.have.length(1);
        expect(assembleOne("    nolist 1").errors).to.have.length(1);
    });
    it("carries across an include", () => {
        const files = new Map<string, string[]>([
            ["main.asm", ["    nop", "    nolist", "#include \"other.asm\"", "    nop", "    list", "    nop"]],
            ["other.asm", ["    nop", "    nop"]],
        ]);
        const asm = new Asm({
            readBinaryFile(pathname: string): Uint8Array | undefined {
                return undefined;
            }, readDirectory(pathname: string): string[] | undefined {
                return undefined;
            }, readTextFile(pathname: string): string[] | undefined {
                return files.get(pathname.replace(/.*\//, ""));
            }
        });
        asm.assembleFile("main.asm");
        expect(asm.assembledLines.flatMap(line => line.error ?? [])).to.deep.equal([]);
        // main nop, nolist, the #include line, its two lines, nop (all off), list, nop.
        expect(asm.assembledLines.map(line => line.listed ? "L" : "-").join("")).to.equal("LL----LL");
    });
    it("carries a change out of an include", () => {
        const files = new Map<string, string[]>([
            ["main.asm", ["#include \"other.asm\"", "    nop"]],
            ["other.asm", ["    nolist"]],
        ]);
        const asm = new Asm({
            readBinaryFile(pathname: string): Uint8Array | undefined {
                return undefined;
            }, readDirectory(pathname: string): string[] | undefined {
                return undefined;
            }, readTextFile(pathname: string): string[] | undefined {
                return files.get(pathname.replace(/.*\//, ""));
            }
        });
        asm.assembleFile("main.asm");
        expect(asm.assembledLines.map(line => line.listed ? "L" : "-").join("")).to.equal("LL-");
    });
    it("carries across a macro expansion", () => {
        const asm = assembleLines([
            "    macro quiet",
            "    nolist",
            "    nop",
            "    endm",
            "    nop",
            "    quiet",
            "    nop",
            "    list",
        ]);
        expect(asm.assembledLines.flatMap(line => line.error ?? [])).to.deep.equal([]);
        const listed = asm.assembledLines.map(line => line.line.trim() + (line.listed ? "+" : "-"));
        // The call line is listed (the state before it), its expanded lines and the line after are not.
        expect(listed.slice(4)).to.deep.equal(["nop+", "quiet+", "nolist+", "nop-", "nop-", "list+"]);
    });
    it("does nothing in a false if", () => {
        expect(listedFlags(["    if 0", "    nolist", "    endif", "    nop"])).to.equal("LLLL");
        expect(listedFlags(["    nolist", "    if 0", "    list", "    endif", "    nop"])).to.equal("L----");
    });
    it("works in a true if", () => {
        expect(listedFlags(["    if 1", "    nolist", "    endif", "    nop"])).to.equal("LL--");
    });
    it("defines a label on the line", () => {
        const asm = assembleLines(["here: nolist", "    ld hl,here"]);
        expect(asm.assembledLines.flatMap(line => line.error ?? [])).to.deep.equal([]);
        expect(asm.assembledLines.flatMap(line => line.binary)).to.deep.equal([0x21, 0, 0]);
    });
});

describe("directives accepted and ignored", () => {
    const lines = [
        "title", "title \"My program\"", "title My program", ".title 'x'", "title (", "subttl \"Part 2\"", "subttl",
        "page", "page 5", "eject", ".eject", "space", "space 3", "space (",
        "elist", "elist 1", "flist -1", "glist", "mlist 0", ".mlist",
        "pragma", "pragma bds foo bar", "name", "name 'prog'", "name ('prog')", "name prog", "wsym", "wsym out.sym",
    ];
    for (const line of lines) {
        it("ignores \"" + line + "\"", () => {
            const {bytes, errors} = assembleBytesAndErrors(["    " + line, "    nop"]);
            expect(errors).to.deep.equal([]);
            expect(bytes).to.deep.equal([0]);
        });
    }
    it("ignores a trailing comment", () => {
        expect(assembleClean(["    title \"x\" ; hello", "    page ; new", "    nop"])).to.deep.equal([0]);
    });
    it("lets any of them have a label", () => {
        for (const word of ["title", "subttl", "page", "eject", "space", "elist", "flist", "glist", "mlist",
            "pragma", "name", "wsym"]) {

            const asm = assembleLines(["here: " + word, "    ld hl,here"]);
            expect(asm.assembledLines.flatMap(line => line.error ?? [])).to.deep.equal([]);
            expect(asm.assembledLines.flatMap(line => line.binary)).to.deep.equal([0x21, 0, 0]);
        }
    });
    it("lists them", () => {
        expect(listedFlags(["    nolist", "    title x", "    page"])).to.equal("L--");
    });
    it("doesn't take them in a false if", () => {
        expect(assembleClean(["    if 0", "    title \"unterminated", "    endif", "    nop"])).to.deep.equal([0]);
    });
});

describe("rsym", () => {
    it("is an error that says it's unsupported", () => {
        const {errors} = assembleBytesAndErrors(["    rsym other.sym", "    nop"]);
        expect(errors).to.have.length(1);
        expect(errors[0]).to.contain("rsym isn't supported");
        expect(assembleOne("    .rsym").errors[0]).to.contain("rsym isn't supported");
    });
});

const EDTASM: AsmOptions = {edtasm: true};

/**
 * Assemble the lines, with or without EDTASM mode, and return the bytes and errors.
 */
function assembleEdtasm(lines: string[], edtasm = true): {bytes: number[], errors: string[]} {
    const {bytes, errors} = assembleBytesAndErrors(lines, {edtasm});
    return {bytes, errors};
}

/**
 * Assemble "main.asm" from the files, which can include each other, with a directory listing so
 * that a name can be found in any case. Returns the bytes and errors.
 *
 * @param files the files' lines, by pathname.
 * @param options the assembler's options.
 */
function assembleFilesWithListing(files: Record<string, string[]>, options: AsmOptions = {}):
    {bytes: number[], errors: string[]} {

    const asm = new Asm({
        readBinaryFile(pathname: string): Uint8Array | undefined {
            return undefined;
        }, readDirectory(pathname: string): string[] | undefined {
            const dir = normalize(pathname);
            const prefix = dir === "" || dir === "." ? "" : dir + "/";
            return Object.keys(files).filter(name => name.startsWith(prefix))
                .map(name => name.substring(prefix.length)).filter(name => !name.includes("/"));
        }, readTextFile(pathname: string): string[] | undefined {
            return files[normalize(pathname)];
        }
    }, options);
    asm.assembleFile("main.asm");
    return {
        bytes: asm.assembledLines.flatMap(line => line.binary),
        errors: asm.assembledLines.flatMap(line => line.error === undefined ? [] : [line.error]),
    };
}

describe("TRS-80 filenames in includes", () => {
    it("converts NAME/EXT and adds .ASM", () => {
        expect(trs80Filename("MACROS/ASM")).to.equal("MACROS.ASM");
        expect(trs80Filename("EQUATES")).to.equal("EQUATES.ASM");
        expect(trs80Filename("equates")).to.equal("equates.asm");
        expect(trs80Filename("EQUATES:1")).to.equal("EQUATES.ASM");
        expect(trs80Filename("DEFS/EQU:0")).to.equal("DEFS.EQU");
        expect(trs80Filename("x.asm")).to.equal("x.asm");
        // Two slashes, or a long extension, is a host path.
        expect(trs80Filename("a/b/c.asm")).to.equal("a/b/c.asm");
        expect(trs80Filename("lib/util.asm")).to.equal("lib/util.asm");
    });
    it("finds NAME/EXT as NAME.EXT", () => {
        const {bytes, errors} = assembleFilesWithListing({
            "main.asm": ["*GET LIB/ASM", "    db 2"], "LIB.ASM": ["    db 1"]});
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([1, 2]);
    });
    it("adds .ASM", () => {
        const {bytes, errors} = assembleFilesWithListing({
            "main.asm": ["*GET EQUATES:1", "    db 2"], "EQUATES.ASM": ["    db 1"]});
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([1, 2]);
    });
    it("matches in any case", () => {
        const {bytes, errors} = assembleFilesWithListing({
            "main.asm": ["*GET LIB/ASM", "    include Other.Asm"], "lib.asm": ["    db 1"], "OTHER.ASM": ["    db 2"]});
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([1, 2]);
    });
    it("prefers the name as written", () => {
        const {bytes, errors} = assembleFilesWithListing({
            "main.asm": ["*GET LIB/X"], "LIB/X": ["    db 1"], "LIB.X": ["    db 2"]});
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([1]);
    });
    it("reports the name as written when none is found", () => {
        expect(assembleFilesWithListing({"main.asm": ["*GET NOPE/ASM"]}).errors)
            .to.deep.equal(["cannot read file ./NOPE/ASM"]);
    });
    it("finds an included file that includes itself", () => {
        expect(assembleFilesWithListing({"main.asm": ["*GET LIB"], "LIB.ASM": ["*GET LIB"]}).errors)
            .to.deep.equal(["./LIB.ASM includes itself"]);
    });
    it("lets import skip a file included by its TRS-80 name", () => {
        const {bytes, errors} = assembleFilesWithListing({
            "main.asm": ["*GET LIB", "    import LIB.ASM"], "LIB.ASM": ["    db 1"]});
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([1]);
    });
});

describe("* directives", () => {
    it("turn the listing on and off", () => {
        expect(listedFlags(["    nop", "*LIST OFF", "    nop", "*list on", "    nop"])).to.equal("LL-LL");
        expect(listedFlags(["*LIST OFF ; quiet", "    nop", "*LIST", "    nop"])).to.equal("L-LL");
    });
    it("need on or off after *list", () => {
        expect(assembleEdtasm(["*LIST MAYBE"], false).errors).to.deep.equal(["list takes on or off"]);
    });
    it("ignore the listing's page and title directives, and *mod", () => {
        for (const edtasm of [false, true]) {
            expect(assembleEdtasm(["*EJECT", "*PAGE", "*TITLE Hello there", "*MOD", "    nop"], edtasm))
                .to.deep.equal({bytes: [0], errors: []});
        }
    });
    it("are an error otherwise", () => {
        expect(assembleEdtasm(["*SEARCH LIB"], false).errors).to.deep.equal(
            ["unknown \"*\" directive; a comment starts with \";\""]);
        expect(assembleEdtasm(["**** banner ****"], false).errors).to.have.length(1);
    });
    it("are skipped in a false if", () => {
        expect(assembleEdtasm(["    if 0", "*NOPE", "*GET MISSING", "    endif", "    nop"], false))
            .to.deep.equal({bytes: [0], errors: []});
    });
});

describe("TRS-80 names", () => {
    it("can have an @ anywhere", () => {
        expect(assembleClean(["@KEY equ 49h", "a@b equ 2", "    call @KEY", "    ld a,a@b"]))
            .to.deep.equal([0xCD, 0x49, 0x00, 0x3E, 2]);
    });
    it("can have a $ after the first character", () => {
        expect(assembleClean(["KFLAG$ equ 449fh", "    ld a,(KFLAG$)"])).to.deep.equal([0x3A, 0x9F, 0x44]);
    });
    it("can be high and low when nothing follows", () => {
        expect(assembleClean(["    ld hl,high", "    ld a,(low)", "high: nop", "low: nop"]))
            .to.deep.equal([0x21, 6, 0, 0x3A, 7, 0, 0, 0]);
        // An operand after it makes it the operator.
        expect(assembleClean(["    ld a,high 1234h"])).to.deep.equal([0x3E, 0x12]);
    });
    it("don't change macro tags", () => {
        const {bytes, errors} = assembleBytesAndErrors([
            "    macro mac @x, @y",
            "    db @x,@y",
            "    endm",
            "    mac 1,2",
        ]);
        expect(errors).to.deep.equal([]);
        expect(bytes).to.deep.equal([1, 2]);
    });
});

describe("EDTASM mode", () => {
    /**
     * Expect the line to assemble to the bytes in EDTASM mode, and to the other bytes (or an
     * error, if undefined) without it.
     */
    function expectModes(lines: string[], edtasmBytes: number[], plainBytes: number[] | undefined): void {
        expect(assembleEdtasm(lines), "EDTASM").to.deep.equal({bytes: edtasmBytes, errors: []});
        const plain = assembleEdtasm(lines, false);
        if (plainBytes === undefined) {
            expect(plain.errors, "plain").to.not.deep.equal([]);
        } else {
            expect(plain, "plain").to.deep.equal({bytes: plainBytes, errors: []});
        }
    }

    it("takes an index offset of 128 to 255 as its signed byte", () => {
        expectModes(["    ld a,(ix+0c0h)"], [0xDD, 0x7E, 0xC0], undefined);
        expectModes(["    ld (iy+255),0"], [0xFD, 0x36, 0xFF, 0x00], undefined);
        expect(assembleEdtasm(["    ld a,(ix+256)"]).errors).to.deep.equal(["index offset 256 is out of range (-128 to 127)"]);
        expect(assembleEdtasm(["    ld a,(ix-129)"]).errors).to.have.length(1);
    });
    it("allows ? in names", () => {
        expectModes(["FD?C equ 0e4h", "    in a,(FD?C)"], [0xDB, 0xE4], undefined);
        // With spaces, ? is still the ternary operator.
        expectModes(["    db 1 ? 2 : 3"], [2], [2]);
    });
    it("reads $BEEF as a name", () => {
        expectModes(["$BEEF equ 5", "    ld hl,$BEEF"], [0x21, 5, 0], undefined);
        expectModes(["    ld hl,$+1"], [0x21, 1, 0], [0x21, 1, 0]);
        expect(assembleEdtasm(["    ld hl,$BEEF"], false).bytes).to.deep.equal([0x21, 0xEF, 0xBE]);
    });
    it("evaluates strictly left to right", () => {
        expectModes(["    db 2+3*4"], [20], [14]);
        expectModes(["    db 10-2-3"], [5], [5]);
        expectModes(["    db 1+6/2"], [3], [4]);
        expectModes(["    db -1+3"], [2], [2]);
        expectModes(["    db 2*(1+2)"], [6], [6]);
    });
    it("reads < as a shift", () => {
        expectModes(["    db 1<3"], [8], [1]);
        expectModes(["    dw 1234h<-8"], [0x12, 0x00], [0, 0]);
        expectModes(["    db 3+1<2"], [16], [0]);
    });
    it("reads ! as bitwise or", () => {
        expectModes(["    db 1!2"], [3], undefined);
    });
    it("recognizes MRAS's operators, even in names", () => {
        expectModes(["    db 6 .and. 3"], [2], undefined);
        expectModes(["    db 6.AND.3, 5.or.2, 6.xor.3, 1.shl.3, 16.shr.2, 7.mod.4"], [2, 7, 5, 8, 4, 3], undefined);
        expectModes(["x equ 4", "y equ 1", "    db x.or.y"], [5], undefined);
        expectModes(["    db .not.1+1, .low.1234h, .high.1234h"], [0xFF, 0x34, 0x12], undefined);
        expectModes(["    db $.and.0"], [0], undefined);
    });
    it("gives -1 for true", () => {
        expectModes(["    dw 1==1, 1 eq 2, 1 <> 2, 2 gt 1"], [0xFF, 0xFF, 0, 0, 0xFF, 0xFF, 0xFF, 0xFF],
            [1, 0, 0, 0, 1, 0, 1, 0]);
        expectModes(["    dw 2.gt.1, 1.lt.2, 1.ge.2"], [0xFF, 0xFF, 0xFF, 0xFF, 0, 0], undefined);
        expectModes(["    dw 1+1=2, 1 && 2, 0 || 3"], [0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF], [1, 0, 1, 0, 1, 0]);
    });
    it("gives the word operators and = lower precedence", () => {
        expectModes(["    db 1+1=2"], [0xFF], [1]);
        expectModes(["    db 3 and 1+1"], [2], [2]);
        expectModes(["    db 1 or 2<1"], [5], [1]);
    });
    it("applies ~ to the rest of the chain, and -, low, and high to one operand", () => {
        expectModes(["    db ~1+1"], [0xFD], [0xFF]);
        expectModes(["    db high 1234h+1"], [0x13], [0x13]);
        expectModes(["    db -2*3+1"], [0xFB], [0xFB]);
        expectModes(["    db low 1234h*2"], [0x68], [0x68]);
    });
    it("reads hi and lo as names", () => {
        expectModes(["hi equ 1000h", "offset equ 10h", "    ld bc,hi-offset+1"], [0x01, 0xF1, 0x0F], [0x01, 0x00, 0x01]);
    });
    it("takes on and off for list", () => {
        expect(listedFlags(["    list off", "    nop", "    list on", "    nop"], EDTASM)).to.equal("L-LL");
        expect(assembleEdtasm(["    list off"], false).errors).to.have.length(1);
    });
    it("gives ? in a name a letter after *mod", () => {
        // Before the first *mod, it's a "?"; after each, it's the module's letter, as in MRAS.
        expect(assembleEdtasm(["X?Y equ 3", "    db X?Y", "*MOD", "L?1 equ 1", "    db L?1",
            "*MOD", "L?1 equ 2", "    db L?1, LA1, LB1"])).to.deep.equal({bytes: [3, 1, 2, 1, 2], errors: []});
    });
    it("ends only an included file at its end", () => {
        const files = {"main.asm": ["*GET LIB", "    db 2", "    end"], "LIB.ASM": ["    db 1", "    end", "    db 9"]};
        expect(assembleFilesWithListing(files, EDTASM)).to.deep.equal({bytes: [1, 2], errors: []});
        expect(assembleFilesWithListing(files)).to.deep.equal({bytes: [1], errors: []});
    });
    it("matches the bytes that Radio Shack's Series I Disk EDTASM 1.0 made", () => {
        // Each line's bytes were measured by assembling it with the real EDTASM in an emulator.
        const cases: [string, number[]][] = [
            ["defw 4&1+3", [0x03, 0x00]],
            ["defw 8<1+1", [0x11, 0x00]],
            ["defw 256<-1", [0x80, 0x00]],
            ["defw 1-2-3", [0xFC, 0xFF]],
            ["defw 'A'+1", [0x42, 0x00]],
            ["defw 17q", [0x0F, 0x00]],
            ["defw 17o", [0x0F, 0x00]],
            ["defw 0-1&255", [0xFF, 0x00]],
            ["defw 1+2-3+4", [0x04, 0x00]],
            ["defw 0ffffh+2", [0x01, 0x00]],
            ["defb -1", [0xFF]],
            ["defb 300", [0x2C]],
            ["ld (ix+127),a", [0xDD, 0x77, 0x7F]],
            ["ld (ix-1),a", [0xDD, 0x77, 0xFF]],
            ["ld (ix+128),a", [0xDD, 0x77, 0x80]],
            ["ld (ix+255),a", [0xDD, 0x77, 0xFF]],
        ];
        for (const [source, expected] of cases) {
            expect(assembleEdtasm(["    org 7000h", "    " + source]), source).to.deep.equal({bytes: expected, errors: []});
        }
        // $ is the address of the instruction.
        expect(assembleEdtasm(["    org 700ah", "    defw $+2"]).bytes).to.deep.equal([0x0C, 0x70]);
    });
    it("keeps the low bits of a value that doesn't fit, without an error", () => {
        expectModes(["    defb 300", "    db -129", "    defw 65537, -32769"], [0x2C, 0x7F, 1, 0, 0xFF, 0x7F], undefined);
        expect(assembleEdtasm(["    db 'A'+256"])).to.deep.equal({bytes: [0x41], errors: []});
        // A long still checks its range, and so does an index offset.
        expect(assembleEdtasm(["    dl 4294967296"]).errors).to.have.length(1);
        expect(assembleEdtasm(["    ld a,(ix+256)"]).errors).to.have.length(1);
    });
    it("lets a macro call leave out trailing arguments, and gives %% as the count", () => {
        const rpush = [
            "RPUSH   MACRO   #P1,#P2,#P3",
            "        PUSH    #P1",
            "        IFGT    %%,1",
            "        PUSH    #P2",
            "        ENDIF",
            "        IFGT    %%,2",
            "        PUSH    #P3",
            "        ENDIF",
            "        ENDM",
        ];
        expect(assembleEdtasm([...rpush, "    RPUSH BC"])).to.deep.equal({bytes: [0xC5], errors: []});
        expect(assembleEdtasm([...rpush, "    RPUSH BC,DE"])).to.deep.equal({bytes: [0xC5, 0xD5], errors: []});
        expect(assembleEdtasm([...rpush, "    RPUSH BC,DE,HL"]))
            .to.deep.equal({bytes: [0xC5, 0xD5, 0xE5], errors: []});
        expect(assembleEdtasm([...rpush, "    RPUSH BC,DE,HL,AF"]).errors)
            .to.deep.equal(["macro got too many arguments (4 instead of 3)"]);
        // The count is of the arguments given, and a missing one is empty.
        expect(assembleEdtasm(["two macro #a,#b", "    db %%,#a", "    endm", "    two 7"]))
            .to.deep.equal({bytes: [1, 7], errors: []});
        // Outside EDTASM mode, every argument is needed, and %% isn't special.
        expect(assembleEdtasm([...rpush, "    RPUSH BC"], false).errors).to.deep.equal(["macro missing \"p2\" argument"]);
    });
    it("has a com directive for the CMD file's copyright notice", () => {
        const texts = (lines: string[]) =>
            assembleBytesAndErrors(lines, EDTASM).asm.assembledLines.flatMap(line => line.copyrightText ?? []);
        expect(texts(["    com '<(c) 1995 by A. Person>'"])).to.deep.equal(["(c) 1995 by A. Person"]);
        expect(texts(["    com <(c) 1995>"])).to.deep.equal(["(c) 1995"]);
        expect(texts(["    COM 'it''s mine'"])).to.deep.equal(["it's mine"]);
        expect(texts(["    com   bare text  ; a comment"])).to.deep.equal(["bare text"]);
        expect(texts(["    com 'a;b' ; c"])).to.deep.equal(["a;b"]);
        expect(texts(["    com 'one'", "    nop", "    com two"])).to.deep.equal(["one", "two"]);
        // It makes no bytes.
        expect(assembleEdtasm(["    com 'x'", "    nop"])).to.deep.equal({bytes: [0], errors: []});
        // A label named COM still works when an instruction follows.
        expect(assembleEdtasm(["COM nop", "    jp COM"])).to.deep.equal({bytes: [0, 0xC3, 0, 0], errors: []});
        expect(assembleEdtasm(["    com"]).errors).to.deep.equal(["com needs the text"]);
        expect(assembleEdtasm(["    com ; nothing"]).errors).to.deep.equal(["com needs the text"]);
        expect(assembleEdtasm(["    com ''"]).errors).to.deep.equal(["com needs the text"]);
        // Outside EDTASM mode it's not a directive.
        expect(assembleEdtasm(["    com 'x'"], false).errors).to.have.length(1);
        expect(assembleEdtasm(["COM nop"], false)).to.deep.equal({bytes: [0], errors: []});
    });
    it("splits MRAS operators out of names in the tokenizer", () => {
        const tokens = (line: string, edtasm: boolean) => new AsmTokenizer(line, edtasm).tokens.map(token => token.text);
        expect(tokens("a.or.b", true)).to.deep.equal(["a", ".or.", "b"]);
        expect(tokens("a.or.b", false)).to.deep.equal(["a.or.b"]);
        expect(tokens("FD?C+$BEEF", true)).to.deep.equal(["FD?C", "+", "$BEEF"]);
        expect(tokens("'a.or.b'", true)).to.deep.equal(["'a.or.b'"]);
    });
});
