import {describe, expect, it} from "vitest";
import {decodeArcArchive} from "./ArcArchive.js";
import {decodeDistilled} from "./Distilled.js";

/**
 * A listing of a BASIC program. It starts with spaces, since strings can be copied from before the start of the file,
 * and it's long enough for distances of every size.
 */
const LISTING = " ".repeat(10) + Array.from({length: 110}, (_, i) =>
    (i + 1)*10 + ' PRINT "THIS IS LINE ' + (i + 1) + ' OF 110":GOSUB 2000\r').join("");
const LISTING_CRC = 0xE21E;

/**
 * LISTING, compressed by a separate program that was written for this test.
 */
const DISTILLED_LISTING = Uint8Array.from(atob(
    "SAAJXvN0Qgr1qwACBtAg0IpHAQAGXR2osRRJwqVNVQRxwmBBAwUOiho5egRCBCRKmDSZQEFCBYukHlxwhbGHTx8/NGzIwPEHUCA9PHwA2apDCAQi" +
    "Tv9qbrbsieQ0NyktSyLVzUXWRHJGV92UTK6qJaXPnJLqkMHdZpZuR317fYn64utrrK5+dYvzzdfvMVn3k41YffjVZyw3/XIrzl/+fDU+aDeViX6y" +
    "yoT1k1Ymrp+8cgH9JZSL6C+jXEh/KeVi+sspF9RfUrmo/rL5D8QL/7KbR9vxePKIv6TNRe1f1ubC9i9tc3H7l7e5wP1L3Fzk/mVuLnT/UjcXu3+5" +
    "hcvNp8NPM2NZPp6FMS0xrjK2H9/CGJePc2Gsy8e7MObl414Y+/LxL5xB+TkUzqL8PCrnkT8N/5R59PWPv/IJ6j9D5VPU+BzySX4pKxez/nJWLmj9" +
    "Ja1c1PrLWrmw9Ze2cnHrL2/j8uar0a9ydmr7bm3s2PZd29i57bu3sYNb7GLZyd/NjR3dvqsbO7t9dzd2ePsub+z09t3e2e35dPDTjLHdP747Y7x/" +
    "nHfGev9474z5/nHfGfs9xr+cgZ+DzlnoPw+dM9F/Ljpno/98DM5HPh/9POdFGH8ZBi/E+EsxeDHGX47BCzL+kgxelPGXZfDCjHhp5MX5yzN4gcZf" +
    "osGLNP4yTV6m/GnwTxmfzvznM/mE5j+jyac0/zlNPqn5z2ryac1/XpNPbP4zm3xqMz43+eT+2U0u3vnLd3H55puR3+RYadZXm8WKs77qLFae9dVn" +
    "sQKtr0KLlWh9NVqsSOur0mJlWl+dFivUilVKVipZrWTFilXLZJe2WL1MVjCLVcxkJbNYzUxWNItVzWRls1jdTFY4i1XOZKWzWO1MVjyLVc9k5bMY" +
    "LpyHjBg2HAE="), c => c.charCodeAt(0));

/**
 * Put numbers together, low bit first.
 *
 * @param numbers each number and its size in bits.
 */
function packBits(...numbers: [number, number][]): Uint8Array {
    const bits = numbers.flatMap(([number, size]) => Array.from({length: size}, (_, i) => (number >> i) & 1));
    return Uint8Array.from({length: Math.ceil(bits.length/8)}, (_, i) =>
        bits.slice(i*8, i*8 + 8).reduce((byte, bit, j) => byte | bit << j, 0));
}

/**
 * Decode distilled data to text.
 */
function decodeText(coded: Uint8Array, maxSize = 1000): string {
    return String.fromCharCode(...decodeDistilled(coded, maxSize));
}

/**
 * The tree of a file with only A (0), B (10), and the end (11): four numbers of 9 bits, the first two of which are the
 * pair for B and the end.
 */
const AB_TREE: [number, number][] = [[4, 16], [9, 8], [4 + 66, 9], [4 + 256, 9], [4 + 65, 9], [0, 9]];

describe("PAK's distilled method", () => {
    it("decodes bytes and strings up to the end code", () => {
        expect(decodeText(DISTILLED_LISTING, Infinity)).to.equal(LISTING);
    });

    it("is read from an ARC archive", () => {
        const word = (value: number) => [value & 0xFF, value >> 8];
        const archive = decodeArcArchive(Uint8Array.from([
            0x1A, 11, ...Buffer.from("LINES.BAS\0\0\0\0"), ...word(DISTILLED_LISTING.length), 0, 0, 0, 0, 0, 0,
            ...word(LISTING_CRC), ...word(LISTING.length), 0, 0, ...DISTILLED_LISTING, 0x1A, 0,
        ]));
        const file = archive!.files[0];
        expect(file.getMethodName()).to.equal("distilled");
        expect(file.decompress()?.isValid).to.equal(true);
    });

    it("stops at the end code or the size, whichever is first", () => {
        // A, A, B, the end, and A.
        const coded = packBits(...AB_TREE, [0, 2], [0b01, 2], [0b11, 2], [0, 1]);
        expect(decodeText(coded)).to.equal("AAB");
        expect(decodeText(coded, 2)).to.equal("AA");
    });

    it("decodes what there is of data that's cut short", () => {
        // Without only the last byte, all that's missing is some of the end code.
        for (let length = 0; length < DISTILLED_LISTING.length - 1; length += 6) {
            const text = decodeText(DISTILLED_LISTING.subarray(0, length), LISTING.length);
            expect(LISTING.startsWith(text)).to.equal(true);
            expect(text.length).to.be.lessThan(LISTING.length);
        }
    });

    it("decodes nothing if the tree is damaged", () => {
        for (const numbers of [
            // No pairs, half of one, and too many.
            [[0, 16], [9, 8]], [[3, 16], [9, 8]], [[630, 16], [9, 8]],
            // Numbers that are too large, and that have no bits.
            [[4, 16], [13, 8]], [[4, 16], [0, 8]],
            // A pair that's its own child, and one that's only half there.
            [[2, 16], [9, 8], [0, 9], [0, 9]], [[2, 16], [9, 8], [1, 9], [1, 9]],
        ] as [number, number][][]) {
            expect(decodeText(packBits(...numbers, [0, 24], [0, 24], [0, 24]))).to.equal("");
        }
    });
});
