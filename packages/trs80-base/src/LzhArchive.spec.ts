import {describe, expect, it} from "vitest";
import {computeArcCrc, decodeArcArchive} from "./ArcArchive.js";
import {decodeLzhArchive, type LzhArchive} from "./LzhArchive.js";
import {decodeTrs80File} from "./Trs80FileDecoder.js";

/**
 * A listing of a BASIC program, which starts with spaces, since LZH can copy those from before the start of the file.
 */
const LISTING = " ".repeat(10) +
    Array.from({length: 30}, (_, i) => (i + 1)*10 + ' PRINT "LINE ' + (i + 1) + '"\r').join("");

/**
 * LISTING, compressed with "-lh1-" by a separate program that was written for this test.
 */
const LH1_DATA = Uint8Array.from(atob(
    "kwBvd5rO53ur2vBha7sX990bmJeZnfS4RtrFvv7MI2VqpwKYRn57HBrhGsnm4UgRlapuHIEaKqniThGLhTxaAjOQfJw54cT54Cc9" +
    "PaWPebLnw4/Pl58fUko+5I5+KZP1bR/MdP9riAQiQGD6BQjQOESCGlBTMgyKQd8dB3y0HLUg5t/X+7sAYg7y0Heag5GIOVyDoag6" +
    "nIOtqDscg7GoOwUH/9BwBBx+g5Ag6j6DrhQc"), c => c.charCodeAt(0));
const LH1_CRC = 0x2477;

/**
 * The header and data of a file in an archive, dated May 12, 1991, at 5:36 pm.
 */
function makeEntry(name: string, method: string, data: ArrayLike<number>, size: number, crc: number): number[] {
    const word = (value: number) => [value & 0xFF, (value >> 8) & 0xFF];
    const long = (value: number) => [...word(value), ...word(value >>> 16)];
    const chars = (s: string) => Array.from(s, c => c.charCodeAt(0));
    const header = [
        ...chars(method), ...long(data.length), ...long(size),
        ...word((17 << 11) | (36 << 5)), ...word((11 << 9) | (5 << 5) | 12), 0x20, 0,
        name.length, ...chars(name), ...word(crc),
    ];
    return [header.length, header.reduce((a, b) => a + b, 0) & 0xFF, ...header, ...Array.from(data)];
}

const AAB = makeEntry("A.TXT", "-lh0-", [65, 65, 66], 3, 0x75E0);
const LH1 = makeEntry("DIR\\B.DAT", "-lh1-", LH1_DATA, LISTING.length, LH1_CRC);

/**
 * Decode an archive of the entries, if it is one.
 */
function decode(...entries: number[][]): LzhArchive | undefined {
    return decodeLzhArchive(Uint8Array.from([...entries.flat(), 0]));
}

describe("an LZH archive", () => {
    it("is recognized whatever its name", () => {
        expect(decodeTrs80File(Uint8Array.from([...AAB, 0]), {filename: "A.DAT"}).className).to.equal("LzhArchive");
        expect(decode(AAB)?.getDescription()).to.equal("LZH archive with 1 file");
    });

    it("has the names, sizes, and dates of its files", () => {
        const files = decode(AAB, LH1)!.files;
        expect(files.map(file => file.filename)).to.eql(["A.TXT", "B.DAT"]);
        expect(files.map(file => file.originalSize)).to.eql([3, LISTING.length]);
        expect(files.map(file => file.getMethodName())).to.eql(["stored", "frozen"]);
        expect(files[0].date).to.eql(new Date(1991, 4, 12, 17, 36));
    });

    it("decompresses each method", () => {
        const files = decode(AAB, LH1)!.files;
        expect(files[0].decompress()).to.eql({binary: Uint8Array.of(65, 65, 66), isValid: true});
        const {binary, isValid} = files[1].decompress()!;
        expect(String.fromCharCode(...binary)).to.equal(LISTING);
        expect(isValid).to.equal(true);
    });

    it("rebuilds its tree when the frequencies get too large", () => {
        // Any bits can be decoded, and it takes this many to rebuild the tree twice. The size and CRC of what they
        // make are from a separate program that was written for this test.
        let random = 1;
        const data = Uint8Array.from({length: 80000}, () => random = (random*75 + 74) % 65537);
        const file = decode(makeEntry("A.DAT", "-lh1-", data, 529076, 0xBCA4))!.files[0];
        expect(file.decompress()?.isValid).to.equal(true);
    });

    it("isn't taken for an ARC archive, whose header can look the same", () => {
        // With this name and contents, the first two bytes are also ARC's mark and one of its methods, and what follows
        // could be a name.
        const contents = new Uint8Array(65).fill(65);
        const binary = Uint8Array.from([...makeEntry("A.LZ", "-lh0-", contents, 65, computeArcCrc(contents)), 0]);
        expect(decodeArcArchive(binary)).not.to.be.undefined;
        expect(decodeTrs80File(binary, {filename: "A.LZH"}).className).to.equal("LzhArchive");
    });

    it("says when a file is damaged, or its method isn't supported", () => {
        const half = LH1_DATA.subarray(0, LH1_DATA.length >> 1);
        expect(decode(makeEntry("B.DAT", "-lh1-", half, LISTING.length, LH1_CRC))!.files[0].decompress()?.isValid)
            .to.equal(false);
        const unsupported = decode(makeEntry("C.DAT", "-lh5-", [1, 2, 3], 3, 0))!.files[0];
        expect(unsupported.decompress()).to.be.undefined;
        expect(unsupported.getMethodName()).to.equal("method -lh5-");
    });

    it("keeps the files before damage, and says that the end is missing", () => {
        const badHeader = AAB.map((byte, i) => i === 1 ? byte ^ 1 : byte);
        const whole = Uint8Array.from([...LH1, ...AAB, 0]);
        expect(decodeLzhArchive(whole)?.getWarning()).to.be.undefined;
        // A bad header, and then cut after the first file, in the header of the second, in its data, and after it.
        const damaged: [Uint8Array, number][] = [
            [Uint8Array.from([...LH1, ...badHeader, ...AAB, 0]), 1],
            [whole.subarray(0, LH1.length), 1],
            [whole.subarray(0, LH1.length + 10), 1],
            [whole.subarray(0, whole.length - 3), 2],
            [whole.subarray(0, whole.length - 1), 2],
        ];
        for (const [binary, fileCount] of damaged) {
            const archive = decodeLzhArchive(binary)!;
            expect(archive.files).to.have.length(fileCount);
            expect(archive.files[0].decompress()?.isValid).to.equal(true);
            expect(archive.getWarning()).to.equal("no end-of-archive mark");
        }
        expect(decode(badHeader)).to.be.undefined;
    });

    it("can have anything after its end", () => {
        const archive = decodeLzhArchive(Uint8Array.from([...AAB, 0, 0x1A, 0x1A]))!;
        expect(archive.files).to.have.length(1);
        expect(archive.getWarning()).to.be.undefined;
    });
});
