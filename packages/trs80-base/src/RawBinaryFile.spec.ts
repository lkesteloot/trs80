import {describe, expect, it} from "vitest";
import {RawBinaryFileBuilder} from "./RawBinaryFile.js";

/**
 * Make a builder with a byte at 0x5200, a gap, and two bytes at 0x5204.
 */
function makeBuilder(): RawBinaryFileBuilder {
    const builder = new RawBinaryFileBuilder();
    builder.addBytes(0x5204, [3, 4]);
    builder.addBytes(0x5200, [1]);
    return builder;
}

describe("RawBinaryFileBuilder", () => {
    it("starts at the lowest address when no org is given", () => {
        expect(Array.from(makeBuilder().getBinary(undefined))).to.eql([1, 0, 0, 0, 3, 4]);
    });
    it("starts at the given org", () => {
        expect(Array.from(makeBuilder().getBinary(0x51FE))).to.eql([0, 0, 1, 0, 0, 0, 3, 4]);
        expect(Array.from(makeBuilder().getBinary(0x5201))).to.eql([0, 0, 0, 3, 4]);
    });
    it("is empty without bytes", () => {
        expect(new RawBinaryFileBuilder().getBinary(undefined).length).to.equal(0);
    });
});
