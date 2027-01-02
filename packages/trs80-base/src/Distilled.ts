/**
 * The compression that PAK added to ARC archives as "distilled": Huffman coding of bytes and of strings to copy from
 * what came before. The data is:
 *
 *     count   of the numbers in the tree (16 bits)
 *     size    of each of those numbers, in bits (8 bits)
 *     tree    pairs of numbers, for a 0 and for a 1. One that's less than the count is where the next pair is, and any
 *             other is the count plus a value. The root is the last pair.
 *     codes   of the values
 *
 * all low bit first. Values 0 to 255 are bytes, 256 is the end of the data, and 257 and up are strings of 3 bytes and
 * up. The distance of a string comes after it: a fixed code for its 6 high bits, and then its low bits, which aren't
 * coded. There are more low bits as there's more to copy from.
 *
 * This is adapted from Jason Summers's deark (the "Distilled" part of src/fmtutil-lzh.c), for issue #305.
 */

/*!
 * @license
 * Distilled.ts is adapted from Deark, https://github.com/jsummers/deark
 *
 * Copyright (C) 2016-2026 Jason Summers <jason1@pobox.com>
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */

/**
 * The value for the end of the data. Larger ones are strings.
 */
const END_VALUE = 256;

/**
 * The shortest and longest strings that are copied from what came before.
 */
const MIN_STRING = 3;
const MAX_STRING = 60;

/**
 * The most numbers that the tree can have: a pair for all but one of the values.
 */
const MAX_TREE_SIZE = (END_VALUE + MAX_STRING - MIN_STRING + 1)*2;

/**
 * The most bits that a number in the tree can have. They need 10 at most, but this is as many as deark allows.
 */
const MAX_NUMBER_SIZE = 12;

/**
 * The codes for the high bits of a distance, which are the same for every file, as strings of bits in the order that
 * they're read.
 */
const DISTANCE_CODES = [
    "000",
    "0100", "0010", "0011",
    "10000", "01100", "01010", "01110", "10001", "01101", "01011", "01111",
    "101000", "100100", "101100", "101010", "100110", "101110", "101001", "100101", "101101", "101011", "100111",
    "101111",
    "1100000", "1110000", "1101000", "1100100", "1110100", "1101100", "1100010", "1110010", "1101010", "1100110",
    "1110110", "1101110", "1100001", "1110001", "1101001", "1100101", "1110101", "1101101", "1100011", "1110011",
    "1101011", "1100111", "1110111", "1101111",
    "11110000", "11111000", "11110100", "11111100", "11110010", "11111010", "11110110", "11111110", "11110001",
    "11111001", "11110101", "11111101", "11110011", "11111011", "11110111", "11111111",
];

/**
 * The high bits of a distance, by their code.
 */
const DISTANCE_HIGH_BITS: ReadonlyMap<string, number> = new Map(DISTANCE_CODES.map((code, i) => [code, i]));

/**
 * The number of bits in DISTANCE_HIGH_BITS's values.
 */
const DISTANCE_HIGH_SIZE = 6;

/**
 * The most low bits that a distance can have, for strings that start up to 8192 bytes before.
 */
const MAX_DISTANCE_LOW_SIZE = 7;

/**
 * Undo PAK's "distilled" method.
 *
 * @param coded the compressed data.
 * @param maxSize the number of bytes to stop after, if the end of the data doesn't come first.
 * @return the decoded bytes, as far as they could be decoded.
 */
export function decodeDistilled(coded: Uint8Array, maxSize: number): Uint8Array {
    const bitCount = coded.length*8;
    let bitOffset = 0;
    const readBits = (count: number) => {
        let bits = 0;
        for (let i = 0; i < count; i++) {
            // There are no bits after the end, but what's left of the last number must come to something.
            bits |= (((coded[bitOffset >> 3] ?? 0) >> (bitOffset & 7)) & 1) << i;
            bitOffset++;
        }
        return bits;
    };

    const treeSize = readBits(16);
    const numberSize = readBits(8);
    if (treeSize === 0 || treeSize % 2 !== 0 || treeSize > MAX_TREE_SIZE || numberSize > MAX_NUMBER_SIZE) {
        // The data is damaged.
        return new Uint8Array(0);
    }
    const tree = Array.from({length: treeSize}, () => readBits(numberSize));
    if (tree.includes(treeSize - 1)) {
        // The tree is damaged, since there's no pair there.
        return new Uint8Array(0);
    }

    const decoded: number[] = [];
    while (decoded.length < maxSize) {
        let number = treeSize - 2;
        while (number < treeSize && bitOffset < bitCount) {
            number = tree[number + readBits(1)];
        }
        const value = number - treeSize;
        if (value < 0 || value === END_VALUE) {
            break;
        }
        if (value < END_VALUE) {
            decoded.push(value);
            continue;
        }

        // Every set of bits starts with one of the codes, so this ends.
        let code = "";
        let highBits: number | undefined = undefined;
        while (highBits === undefined) {
            code += readBits(1);
            highBits = DISTANCE_HIGH_BITS.get(code);
        }
        // There are enough bits for the distance to the start of the file, and to a string before that.
        const maxDistanceSize = 32 - Math.clz32(decoded.length + MAX_STRING);
        const lowSize = Math.min(maxDistanceSize - DISTANCE_HIGH_SIZE, MAX_DISTANCE_LOW_SIZE);
        const distance = (highBits << lowSize | readBits(lowSize)) + 1;
        if (bitOffset > bitCount) {
            break;
        }
        for (let i = value - END_VALUE - 1 + MIN_STRING; i > 0; i--) {
            // There are spaces before the start of the file.
            decoded.push(decoded[decoded.length - distance] ?? 0x20);
        }
    }

    return Uint8Array.from(decoded);
}
