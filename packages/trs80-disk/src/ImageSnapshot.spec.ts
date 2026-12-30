import {describe, expect, it} from "vitest";
import {ImageSnapshot} from "./ImageSnapshot.js";

/** An image size that isn't a whole number of blocks or words. */
const SIZE = 100_003;

/**
 * Make an image with a pattern in it.
 */
function makeImage(size: number = SIZE): Uint8Array {
    return Uint8Array.from({length: size}, (_, i) => (i*7 + (i >> 8)) & 0xFF);
}

describe("ImageSnapshot", () => {
    it("gives back the bytes as they were", () => {
        const image = makeImage();
        const snapshot = ImageSnapshot.capture(image, undefined);
        const expected = new Uint8Array(image);
        image.fill(0);
        expect(snapshot.length).to.equal(SIZE);
        expect(snapshot.toBytes()).to.eql(expected);

        // Nor does changing what it gave back change it.
        snapshot.toBytes().fill(1);
        expect(snapshot.toBytes()).to.eql(expected);
    });

    it("adds only the blocks that changed", () => {
        const image = makeImage();
        const first = ImageSnapshot.capture(image, undefined);
        expect(first.addedByteCount).to.equal(0);
        const before = new Uint8Array(image);

        // The first byte, and the last one, which is past the last whole word.
        image[0] ^= 0xFF;
        image[SIZE - 1] ^= 0xFF;
        const second = ImageSnapshot.capture(image, first);
        expect(second.addedByteCount).to.be.greaterThan(0);
        expect(second.addedByteCount).to.be.lessThan(SIZE/2);
        expect(second.toBytes()).to.eql(image);
        expect(first.toBytes()).to.eql(before);
    });

    it("is the same snapshot if nothing changed", () => {
        const image = makeImage();
        const snapshot = ImageSnapshot.capture(image, undefined);
        expect(ImageSnapshot.capture(new Uint8Array(image), snapshot)).to.equal(snapshot);
    });

    it("handles an image that changes size", () => {
        const image = makeImage();
        const snapshot = ImageSnapshot.capture(image, undefined);
        for (const size of [0, 16*1024, 32*1024, SIZE - 1, SIZE + 50_000]) {
            const other = makeImage(size);
            expect(ImageSnapshot.capture(other, snapshot).toBytes(), "size " + size).to.eql(other);
        }
    });

    it("handles bytes that aren't aligned in their buffer", () => {
        const image = makeImage();
        const snapshot = ImageSnapshot.capture(image, undefined);
        const buffer = new Uint8Array(SIZE + 1);
        buffer.set(image, 1);
        const unaligned = buffer.subarray(1);
        expect(ImageSnapshot.capture(unaligned, snapshot)).to.equal(snapshot);
        unaligned[5000] ^= 1;
        expect(ImageSnapshot.capture(unaligned, snapshot).toBytes()).to.eql(new Uint8Array(unaligned));
    });
});
