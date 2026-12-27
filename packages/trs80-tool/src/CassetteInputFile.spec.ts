import {Cassette, decodeTrs80File} from "trs80-base";
import {describe, expect, it} from "vitest";
import {CasInputFile} from "./InputFile.js";

/**
 * The input file for the only program on a low-speed cassette.
 *
 * @param program the bytes of the program, as they are after the sync byte.
 */
function casInputFile(program: number[]): CasInputFile {
    const cas = new Uint8Array([...new Array(256).fill(0x00), 0xA5, ...program]);
    const cassette = decodeTrs80File(cas, {filename: "test.cas"});
    if (!(cassette instanceof Cassette) || cassette.files.length !== 1) {
        throw new Error("Not a cassette with one file");
    }
    return new CasInputFile("T1", cassette.files[0]);
}

/**
 * The BASIC program "10 PRINT" on a cassette.
 *
 * @param name the byte that holds its name.
 */
function basicInputFile(name: number): CasInputFile {
    return casInputFile([0xD3, 0xD3, 0xD3, name, 0xF0, 0x42, 0x0A, 0x00, 0xB2, 0x00, 0x00, 0x00]);
}

describe("a file on a cassette", () => {
    it("is listed with a BASIC program's one-character name", () => {
        const inFile = basicInputFile(0x41);
        expect(inFile.getDirExtras()).to.eql(["500 baud", "name A"]);
        expect(inFile.getJsonContainer()).to.eql({cassette: {baud: 500, name: "A"}});
    });

    it("is listed with a system program's name, without its padding", () => {
        const inFile = casInputFile([0x55, 0x50, 0x20, 0x20, 0x20, 0x20, 0x20, 0x3C, 0x01, 0x00, 0x52, 0xC9, 0x1B,
            0x78, 0x00, 0x52]);
        expect(inFile.getDirExtras()).to.eql(["500 baud", "name P"]);
        expect(inFile.getJsonContainer()).to.eql({cassette: {baud: 500, name: "P"}});
    });

    it("is listed without a name if it has none, or one that can't be printed", () => {
        for (const inFile of [casInputFile([1, 2, 3, 4, 5, 6, 7, 8]), basicInputFile(0x00), basicInputFile(0x20)]) {
            expect(inFile.getDirExtras()).to.eql(["500 baud"]);
            expect(inFile.getJsonContainer()).to.eql({cassette: {baud: 500}});
        }
    });
});
