import {describe, expect, it} from "vitest";
import {concatByteArrays} from "teamten-ts-utils";
import {makeBlankFloppy} from "./DmkBuilder.js";
import {decodeDmkFloppyDisk} from "./DmkFloppyDisk.js";
import {TRSDOS_23_TRACK_LAYOUT} from "./TrackLayout.js";

/**
 * A formatted disk of 35 cylinders, as an ordinary DMK file.
 */
function makeStandardBinary(): Uint8Array {
    const blank = makeBlankFloppy(TRSDOS_23_TRACK_LAYOUT, 35, 1);
    if (blank === undefined) {
        throw new Error("Can't make the blank disk");
    }
    return blank.binary;
}

/**
 * The file with 8 bytes added after its header, as cw2dmk wrote on a 64-bit computer before version 4.6.0.
 */
function lengthenHeader(binary: Uint8Array, extraByte = 0): Uint8Array {
    return concatByteArrays([binary.subarray(0, 16), new Uint8Array(8).fill(extraByte), binary.subarray(16)]);
}

describe("a DMK file with a 24-byte header", () => {
    it("decodes as the same disk with an ordinary header", () => {
        const standard = makeStandardBinary();
        const floppy = decodeDmkFloppyDisk(lengthenHeader(standard), {requireBootTrack: true});
        expect(floppy?.binary).to.eql(standard);
        expect(floppy?.getGeometry().cylinderCount).to.equal(35);
        expect(floppy?.tracks.every(track => track.sectors.length === 10)).to.equal(true);
    });

    it("decodes when the file was cut short", () => {
        const long = lengthenHeader(makeStandardBinary());
        const floppy = decodeDmkFloppyDisk(long.subarray(0, long.length/2), {requireBootTrack: true});
        expect(floppy?.tracks.length).to.equal(17);
    });

    it("must have zeros in the extra bytes", () => {
        expect(decodeDmkFloppyDisk(lengthenHeader(makeStandardBinary(), 1), {requireBootTrack: false})).to.equal(undefined);
    });

    it("isn't found in a file with no sectors", () => {
        const standard = makeStandardBinary();
        const blank = standard.slice().fill(0, 16);
        expect(decodeDmkFloppyDisk(blank, {requireBootTrack: false})).to.equal(undefined);
        expect(decodeDmkFloppyDisk(lengthenHeader(blank), {requireBootTrack: false})).to.equal(undefined);
    });
});
