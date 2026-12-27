import {describe, expect, it} from "vitest";
import {decodeSystemProgram} from "./SystemProgram.js";

describe("system program", () => {
    it("reports a file truncated at the checksum", () => {
        // Header, filename, data chunk marker, length, address, data, but no checksum.
        const binary = new Uint8Array([
            0x55, 0x41, 0x42, 0x43, 0x20, 0x20, 0x20,
            0x3C, 0x02, 0x00, 0x70, 0x01, 0x02,
        ]);
        const program = decodeSystemProgram(binary, false);
        expect(program?.error).to.equal("File is truncated at checksum");
        expect(program?.chunks.length).to.equal(0);
    });

    it("warns about bad checksums, which aren't an error", () => {
        // Two one-byte blocks, at 0x7000 and 0x7001, with these checksums.
        const decode = (checksum1: number, checksum2: number) => decodeSystemProgram(new Uint8Array([
            0x55, 0x41, 0x42, 0x43, 0x20, 0x20, 0x20,
            0x3C, 0x01, 0x00, 0x70, 0x01, checksum1,
            0x3C, 0x01, 0x01, 0x70, 0x02, checksum2,
            0x78, 0x00, 0x70]), false);

        const good = decode(0x71, 0x73);
        expect(good?.getBadChecksumCount()).to.equal(0);
        expect(good?.getWarning()).to.be.undefined;

        const bad = decode(0x71, 0x74);
        expect(bad?.error).to.be.undefined;
        expect(bad?.chunks.length).to.equal(2);
        expect(bad?.getBadChecksumCount()).to.equal(1);
        expect(bad?.getWarning()).to.equal("bad checksum in 1 of 2 blocks");
    });
});
