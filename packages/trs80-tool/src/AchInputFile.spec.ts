import fs from "fs";
import os from "os";
import path from "path";
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {setColorLevel} from "./colors.js";
import {dirListingLines} from "./dir.js";
import {expandFile} from "./InputFile.js";

/**
 * Make an ACH archive of "HELLO.TXT", which is stored, and "RUN.TXT", which is run-length packed.
 *
 * @param runSize the size that the index gives for the original of RUN.TXT, which is really 6.
 */
function makeAch(runSize: number): Uint8Array {
    const binary = new Uint8Array(2048 + 5 + 4).fill(0);
    binary.fill(0xFF, 0x13, 0x20);
    binary.fill(0xFF, 0x39, 0x40);
    binary.set([...Buffer.from("HELLO   TXT", "latin1"), 0xFD, 0, 0, 0, 5, 0, 8, 0], 0);
    binary.set([...Buffer.from("RUN     TXT", "latin1"), 0xFD, 80, 0, 0, 4, 0, 8, 5, 0x53, 0, 0, runSize, 0xFF, 1], 32);
    binary.set([...Buffer.from("HelloA", "latin1"), 1, 5, 0x42], 2048);
    return binary;
}

describe("a file in an ACH archive", () => {
    let dir = "";

    beforeEach(() => {
        setColorLevel("off");
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-ach-"));
    });

    afterEach(() => {
        fs.rmSync(dir, {recursive: true, force: true});
    });

    /**
     * Write the archive that makeAch() makes, and get its files.
     */
    function expand(runSize: number) {
        const pathname = path.join(dir, "test.ach");
        fs.writeFileSync(pathname, makeAch(runSize));
        return expandFile(pathname, false, false);
    }

    it("is decompressed and has its record length", () => {
        const inFiles = expand(6);
        expect(inFiles.map(inFile => inFile.filename)).to.eql(["HELLO.TXT", "RUN.TXT"]);
        expect(inFiles.map(inFile => Buffer.from(inFile.binary).toString("latin1"))).to.eql(["Hello", "ABBBBB"]);
        expect(inFiles.map(inFile => inFile.getRecordLength())).to.eql([256, 80]);
        expect(inFiles.map(inFile => inFile.getJsonContainer())).to.eql([
            {ach: {method: "stored", compressedSize: 5, originalSize: 5}},
            {ach: {method: "run-length", compressedSize: 4, originalSize: 6}},
        ]);
    });

    it("is marked as damaged if it's too short", () => {
        const lines = dirListingLines(expand(7)).map(line => line.trimEnd());
        expect(lines[0]).not.to.contain("damaged");
        expect(lines[1]).to.contain("damaged: the file ends too early");
    });
});
