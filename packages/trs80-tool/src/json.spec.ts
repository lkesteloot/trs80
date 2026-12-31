import {
    decodeHdvHardDisk, decodeTrs80File, findHardDiskPartitions, type HardDisk, makeDefaultNewdos80TestHeads,
    makeNewdos80TestHardDiskBinary, makeNewdos80TestRunsBinary,
} from "trs80-base";
import {describe, expect, it} from "vitest";
import {contentTypeOf, sectorRunToJson} from "./json.js";

describe("contentTypeOf", () => {
    it("tells text from other files that aren't programs", () => {
        const text = Uint8Array.from("BASIC\rRUN \"MENU\"\r", ch => ch.charCodeAt(0));
        expect(contentTypeOf(decodeTrs80File(text, {filename: "START.BLD"}))).to.equal("text");
        expect(contentTypeOf(decodeTrs80File(Uint8Array.from([0xFE, 0x11, 0x3E, 0x00])))).to.equal("binary");
        expect(contentTypeOf(decodeTrs80File(new Uint8Array(0)))).to.equal("binary");
    });
});

describe("sectorRunToJson", () => {
    /**
     * The sector runs of the partitions of a hard disk image.
     */
    function sectorRuns(binary: Uint8Array): object[] {
        return findHardDiskPartitions(decodeHdvHardDisk(binary) as HardDisk)
            .map(({partition}) => sectorRunToJson(partition));
    }

    it("says where partitions are that aren't a block of cylinders and heads", () => {
        expect(sectorRuns(makeNewdos80TestRunsBinary())).to.eql([
            {sectorRun: {firstSector: 0, sectorCount: 1280}},
            {sectorRun: {firstSector: 1280, sectorCount: 1280}},
        ]);
    });

    it("is left out for partitions that are", () => {
        expect(sectorRuns(makeNewdos80TestHardDiskBinary(makeDefaultNewdos80TestHeads()))).to.eql([{}, {}]);
    });
});
