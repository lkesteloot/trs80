import {describe, expect, it} from "vitest";
import {ArcArchive, decodeArcArchive, msDosDateToDate} from "./ArcArchive.js";
import {unpackRuns, unsqueeze} from "./Squeeze.js";
import {decodeTrs80File} from "./Trs80FileDecoder.js";

/**
 * What Unix's "compress -b 12" makes of makeLzwOriginal(), without its header. Its codes grow from 9 bits to 10.
 */
const LZW_CODES = Uint8Array.from(atob(
    "AAAMOOCgwgcVOIxcSeNn0ipi4Pht2OEl0Cln+EQ86ePq2wQkgHDNe+Gm1TsZeHwdiOJp3Q5G4GgsGucj0z0ruDT8Kefk1ghIAOCM" +
    "u+KsyC8duGzcyuFryDIq4NjsW+Qh1hFveCS8auLu0QxsgFBM++Oi2yMh+FydCeFt0xYO4EitmeEv2SUzOBR8q+XozBAQAMANO+Wo" +
    "zhclOExcSOBv3jpy4Lht2+Yt3Dl3+AQ86ODixxQ0gDDNeuauwQspeDwdi+dhyR5W4CgsGeQr3w07uPT9KOTswhhYAKCMuuek1D8t" +
    "uCzcyeZj1AI64JjsWuEpwiF/eOS9aefm3Rx8gBBM+uCqxzMx+BydCOZl3yYe4AitmOYnxTVDONR9quLg2CAgAAAzyBEOVPOJGjgY" +
    "cE0qfkyxAgHg8LLJHl4EcYID+IjzTC+ufDIJIoDgMccbbrTxhhx4+HFIJJ6ssgsz4NCzwAg+ZHGHJbho808JTtwxCjQAwDDGJc4U" +
    "8IMeuNhzQx6+DLAEJeCwsMcyHsRxjAd4SPNCI+48MQsGgKAzxS8udPKAIPi4cU4Y3myxDRfgkLHOHP4kcoEpOCjzRT3qDQMGAKAM" +
    "cY4jNXyjCA7mXJKEP7OsQQI="), c => c.charCodeAt(0));

/**
 * The bytes that were compressed to LZW_CODES.
 */
function makeLzwOriginal(): Uint8Array {
    return Uint8Array.from({length: 400}, (_, i) => (i*i*7) >> 3);
}

/**
 * The codes of "AAB" when it's squeezed: two nodes, for A and the other node, and for B and the end.
 */
const SQUEEZED_AAB = [0x02, 0x00, 0xBE, 0xFF, 0x01, 0x00, 0xBD, 0xFF, 0xFF, 0xFE, 0x34];

/**
 * The CRC that ARC stores for "AAB".
 */
const AAB_CRC = 0x75E0;

/**
 * The header and data of a file in an archive, dated May 12, 1991, at 5:36 pm.
 *
 * @param size the original size, which method 1 leaves out.
 */
function makeEntry(name: string, method: number, data: ArrayLike<number>, size: number, crc: number): number[] {
    const word = (value: number) => [value & 0xFF, value >> 8];
    return [
        0x1A, method,
        ...Array.from({length: 13}, (_, i) => i < name.length ? name.charCodeAt(i) : 0),
        ...word(data.length), 0, 0,
        ...word((11 << 9) | (5 << 5) | 12), ...word((17 << 11) | (36 << 5)),
        ...word(crc),
        ...(method === 1 ? [] : [...word(size), 0, 0]),
        ...Array.from(data),
    ];
}

/**
 * An archive of entries from makeEntry().
 */
function makeArchive(...entries: number[][]): Uint8Array {
    return Uint8Array.from([...entries.flat(), 0x1A, 0x00]);
}

/**
 * Decode an archive that must be one.
 */
function decode(binary: Uint8Array): ArcArchive {
    const archive = decodeArcArchive(binary);
    if (archive === undefined) {
        throw new Error("Not an ARC archive");
    }
    return archive;
}

/**
 * Decompress the only file in an archive, whose original contents are "AAB".
 */
function decompressAab(method: number, data: number[]): string {
    const contents = decode(makeArchive(makeEntry("A.TXT", method, data, 3, AAB_CRC))).files[0].decompress();
    return contents === undefined ? "unsupported" :
        String.fromCharCode(...contents.binary) + (contents.isValid ? "" : " (not valid)");
}

describe("run-length packing", () => {
    it("expands a run, whose length includes the byte before the mark", () => {
        expect(Array.from(unpackRuns(Uint8Array.from([1, 2, 0x90, 4, 3])))).to.eql([1, 2, 2, 2, 2, 3]);
    });

    it("takes a length of 0 as the byte 90h itself", () => {
        expect(Array.from(unpackRuns(Uint8Array.from([1, 0x90, 0, 2])))).to.eql([1, 0x90, 2]);
    });

    it("ignores a mark that the data ends after", () => {
        expect(Array.from(unpackRuns(Uint8Array.from([1, 0x90])))).to.eql([1]);
    });
});

describe("unsqueezing", () => {
    it("decodes up to the end code", () => {
        expect(String.fromCharCode(...unsqueeze(Uint8Array.from(SQUEEZED_AAB)))).to.equal("AAB");
    });

    it("decodes an empty file, and survives data that's cut short or has a bad tree", () => {
        expect(unsqueeze(Uint8Array.from([0, 0])).length).to.equal(0);
        for (let length = 0; length < SQUEEZED_AAB.length; length++) {
            expect(unsqueeze(Uint8Array.from(SQUEEZED_AAB.slice(0, length))).length).to.equal(0);
        }
        expect(unsqueeze(Uint8Array.from([1, 0, 5, 0, 5, 0, 0xFF])).length).to.equal(0);
    });
});

describe("an ARC archive", () => {
    it("is recognized whatever its name, except as a .BIN file", () => {
        const binary = makeArchive(makeEntry("A.TXT", 2, [65, 65, 66], 3, AAB_CRC));
        expect(decodeTrs80File(binary, {filename: "x.arc"}).className).to.equal("ArcArchive");
        expect(decodeTrs80File(binary, {filename: "x/pak"}).className).to.equal("ArcArchive");
        expect(decodeTrs80File(binary, {filename: "x.bin"}).className).to.equal("RawBinaryFile");
    });

    it("has the names, sizes, and dates of its files", () => {
        const archive = decode(makeArchive(
            makeEntry("A.TXT", 1, [65, 65, 66], 3, AAB_CRC),
            makeEntry("LONGNAME.BAS", 4, SQUEEZED_AAB, 3, AAB_CRC)));
        expect(archive.getDescription()).to.equal("ARC archive with 2 files");
        expect(archive.getWarning()).to.be.undefined;
        expect(archive.files.map(file => [file.filename, file.getMethodName(), file.compressedBinary.length,
            file.originalSize])).to.eql([["A.TXT", "stored", 3, 3], ["LONGNAME.BAS", "squeezed", 11, 3]]);
        expect(archive.files[1].date).to.eql(new Date(1991, 4, 12, 17, 36));
    });

    it("decompresses each method", () => {
        expect(decompressAab(1, [65, 65, 66])).to.equal("AAB");
        expect(decompressAab(2, [65, 65, 66])).to.equal("AAB");
        expect(decompressAab(3, [65, 0x90, 2, 66])).to.equal("AAB");
        expect(decompressAab(4, SQUEEZED_AAB)).to.equal("AAB");
        // Three 9-bit codes.
        expect(decompressAab(8, [12, 65, 130, 8, 1])).to.equal("AAB");
        expect(decompressAab(9, [65, 130, 8, 1])).to.equal("AAB");
        expect(decompressAab(10, [65, 65, 66])).to.equal("unsupported");
    });

    it("decodes LZW codes that grow", () => {
        // The CRC is wrong, since only the bytes matter here. Method 9 has no run-length packing.
        const file = decode(makeArchive(makeEntry("A.DAT", 9, LZW_CODES, 400, 0))).files[0];
        expect(file.decompress()?.binary).to.eql(makeLzwOriginal());
    });

    it("decodes LZW codes after a clear code, which skips the rest of its group of eight", () => {
        // A, the clear code, and then 9 bytes in all before B.
        expect(decompressAab(9, [65, 0, 2, 0, 0, 0, 0, 0, 0, 65, 132, 0])).to.equal("AAB");
    });

    it("says when a file's size or CRC is wrong", () => {
        expect(decompressAab(2, [65, 65, 67])).to.equal("AAC (not valid)");
        expect(decompressAab(2, [65, 65])).to.equal("AA (not valid)");
        expect(decompressAab(8, [])).to.equal(" (not valid)");
        expect(decompressAab(8, [99, 65])).to.equal(" (not valid)");
    });

    it("keeps the files before damage, and says that the end is missing", () => {
        const binary = makeArchive(makeEntry("A.TXT", 2, [65, 65, 66], 3, AAB_CRC),
            makeEntry("B.TXT", 2, [65, 65, 66], 3, AAB_CRC));
        // Cut in the data of the second file, and in its header.
        for (const [length, fileCount] of [[binary.length - 4, 2], [40, 1]]) {
            const archive = decode(binary.subarray(0, length));
            expect(archive.files.length).to.equal(fileCount);
            expect(archive.files[0].decompress()?.isValid).to.equal(true);
            expect(archive.getWarning()).to.equal("no end-of-archive mark");
        }
    });

    it("isn't seen in other data that starts with 1Ah", () => {
        expect(decodeArcArchive(Uint8Array.from([]))).to.be.undefined;
        expect(decodeArcArchive(Uint8Array.from([0x1A, 0x00]))).to.be.undefined;
        expect(decodeArcArchive(new Uint8Array(100).fill(0x1A))).to.be.undefined;
        expect(decodeArcArchive(makeArchive(makeEntry("", 2, [65], 1, 0)))).to.be.undefined;
        expect(decodeArcArchive(makeArchive(makeEntry("A B", 2, [65], 1, 0)))).to.be.undefined;
        expect(decodeArcArchive(makeArchive(makeEntry("A.TXT", 99, [65], 1, 0)))).to.be.undefined;
    });
});

describe("an MS-DOS date", () => {
    it("is undefined if it's zero or impossible", () => {
        expect(msDosDateToDate(0, 0)).to.be.undefined;
        expect(msDosDateToDate((11 << 9) | (2 << 5) | 30, 0)).to.be.undefined;
        expect(msDosDateToDate((11 << 9) | (2 << 5) | 28, 0)).to.eql(new Date(1991, 1, 28));
    });
});
