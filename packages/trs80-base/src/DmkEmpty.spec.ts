import {describe, expect, it} from "vitest";
import {makeBlankFloppy} from "./DmkBuilder.js";
import {FILE_HEADER_SIZE, TRACK_HEADER_SIZE} from "./DmkFloppyDisk.js";
import {TRSDOS_23_TRACK_LAYOUT} from "./TrackLayout.js";
import {decodeTrs80File} from "./Trs80FileDecoder.js";

/**
 * A DMK file of 35 cylinders with a header and no sectors, as a read of a blank disk leaves it: every track has an
 * empty table of pointers, then noise.
 */
function makeEmptyBinary(): Uint8Array {
    const floppy = makeBlankFloppy(TRSDOS_23_TRACK_LAYOUT, 35, 1);
    if (floppy === undefined) {
        throw new Error("Can't make the disk");
    }
    const binary = floppy.binary.slice().fill(0xFF, FILE_HEADER_SIZE);
    for (const track of floppy.tracks) {
        binary.fill(0, track.offset, track.offset + TRACK_HEADER_SIZE);
    }
    return binary;
}

/**
 * What decoding the file under this name says is wrong with it.
 */
function decodeError(binary: Uint8Array, filename = "blank.dmk"): string | undefined {
    const file = decodeTrs80File(binary, {filename});
    expect(file.className).to.equal("RawBinaryFile");
    return file.error;
}

describe("a DMK file with no disk in it", () => {
    it("says so when it has no sectors", () => {
        expect(decodeError(makeEmptyBinary())).to.equal(
            "the DMK file has no sectors, so the disk was blank or nothing on it could be read");
    });

    it("says so when it ends in the header or the first track", () => {
        for (const length of [16, 1000]) {
            expect(decodeError(makeEmptyBinary().subarray(0, length))).to.equal(
                "the DMK file ends before its first track does");
        }
    });

    it("says nothing when the header isn't a DMK's, or the file isn't named as one", () => {
        expect(decodeError(new Uint8Array(0))).to.equal(undefined);
        expect(decodeError(new Uint8Array(5000).fill(0xE5))).to.equal(undefined);
        expect(decodeError(makeEmptyBinary(), "blank.bin")).to.equal(undefined);
    });
});
