import {describe, expect, it} from "vitest";
import {type CmdLoadMap, getCmdLoadMap} from "./CmdLoadMap.js";
import {CmdProgram, decodeCmdProgram} from "./CmdProgram.js";

/**
 * Decode a CMD program that must at least start like one.
 */
function decode(...bytes: number[]): CmdProgram {
    const program = decodeCmdProgram(Uint8Array.from(bytes));
    if (program === undefined) {
        throw new Error("Test file didn't decode as a CMD program");
    }
    return program;
}

/**
 * The load map of a CMD program with these bytes.
 */
function loadMap(...bytes: number[]): CmdLoadMap {
    return getCmdLoadMap(decode(...bytes));
}

describe("getCmdLoadMap", () => {
    it("gives the ranges, entry point, records, and end", () => {
        const map = loadMap(
            0x05, 0x02, 0x48, 0x49,
            0x01, 0x04, 0x00, 0x80, 0xC9, 0x00,
            0x01, 0x03, 0x00, 0x90, 0x00,
            0x02, 0x02, 0x00, 0x80,
            0xE5, 0xE5, 0xE5, 0xE5);
        expect(map.entryPointAddress).to.equal(0x8000);
        expect(map.loadRanges).to.eql([{address: 0x8000, length: 2}, {address: 0x9000, length: 1}]);
        expect(map.loadRecordCount).to.equal(2);
        expect(map.loadedByteCount).to.equal(3);
        expect([...map.recordCounts]).to.eql([[0x05, 1], [0x01, 2], [0x02, 1]]);
        expect(map.endOffset).to.equal(19);
    });

    it("joins only records that follow one another in the file and in memory", () => {
        const map = loadMap(
            0x01, 0x04, 0x00, 0x80, 0x11, 0x22,
            0x01, 0x03, 0x02, 0x80, 0x33,
            0x01, 0x03, 0x00, 0x70, 0x44,
            0x01, 0x03, 0x01, 0x80, 0x55);
        expect(map.loadRanges).to.eql([
            {address: 0x8000, length: 3}, {address: 0x7000, length: 1}, {address: 0x8001, length: 1}]);
        expect(map.loadedByteCount).to.equal(5);
    });

    it("counts yanked records but doesn't load them", () => {
        const map = loadMap(
            0x10, 0x04, 0x00, 0x70, 0xC9, 0x00,
            0x01, 0x04, 0x00, 0x80, 0xC9, 0x00,
            0x02, 0x02, 0x00, 0x80);
        expect(map.loadRanges).to.eql([{address: 0x8000, length: 2}]);
        expect(map.loadRecordCount).to.equal(1);
        expect([...map.recordCounts]).to.eql([[0x10, 1], [0x01, 1], [0x02, 1]]);
    });

    it("ends the program after the entry point's address, whatever the record's length", () => {
        const map = loadMap(
            0x01, 0x03, 0x00, 0x80, 0xC9,
            0x02, 0x00, 0x00, 0x80,
            0xE5, 0xE5, 0xE5);
        expect(map.entryPointAddress).to.equal(0x8000);
        expect(map.endOffset).to.equal(9);
    });

    it("goes on at 0 after the top of memory", () => {
        expect(loadMap(0x01, 0x05, 0xFE, 0xFF, 0x11, 0x22, 0x33).loadRanges)
            .to.eql([{address: 0xFFFE, length: 2}, {address: 0x0000, length: 1}]);
    });

    it("gives what comes before an error", () => {
        const program = decode(
            0x01, 0x03, 0x00, 0x80, 0xC9,
            0x01, 0x10, 0x00, 0x90, 0x11, 0x22);
        expect(program.error).to.equal("File is truncated");
        expect(program.errorOffset).to.equal(5);
        const map = getCmdLoadMap(program);
        expect(map.entryPointAddress).to.equal(undefined);
        expect(map.loadRanges).to.eql([{address: 0x8000, length: 1}, {address: 0x9000, length: 2}]);
        expect(map.endOffset).to.equal(11);
    });

    it("has no entry point if the file is cut short inside it", () => {
        const program = decode(0x01, 0x03, 0x00, 0x80, 0xC9, 0x02, 0x02, 0x00);
        expect(program.errorOffset).to.equal(5);
        expect(getCmdLoadMap(program).entryPointAddress).to.equal(undefined);
    });
});

describe("CmdProgram.errorOffset", () => {
    it("is where a record starts that has no length", () => {
        const program = decode(0x01, 0x03, 0x00, 0x80, 0xC9, 0x01);
        expect(program.error).to.equal("File is truncated at length");
        expect(program.errorOffset).to.equal(5);
    });

    it("isn't there without an error", () => {
        expect(decode(0x01, 0x03, 0x00, 0x80, 0xC9).errorOffset).to.equal(undefined);
    });
});
