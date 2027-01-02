/**
 * The compression of LZHUF, which LZH archives' "-lh1-" method and CP/M's CrLZH share: adaptive Huffman coding of bytes
 * and of strings to copy from what came before, whose distances have a fixed code.
 *
 * This is based on LZHUF.C (1988-1989), by Haruyasu Yoshizaki, with Haruhiko Okumura and Kenji Rikitake. Its terms
 * weren't clear: some copies have none, and a line that allowed only non-commercial use was added in 1989, at
 * Rikitake's request. In 2001, Okumura, who hadn't known about that line, agreed to "Use, distribute, and modify this
 * program freely". Rikitake didn't object, and Yoshizaki couldn't be reached (see lzhuf-post.txt in Russell Marks's
 * lbrate).
 *
 * Ira Goldklang wrote the first version of this, for issue #306.
 */

/**
 * The shortest string that's copied from what came before.
 */
const MIN_STRING = 3;

/**
 * The longest string that's copied from what came before.
 */
const MAX_STRING = 60;

/**
 * The value for the end of the data, in formats that have one.
 */
const END_VALUE = 256;

/**
 * The tree is rebuilt with about half the frequencies when the root's gets to this.
 */
const MAX_FREQUENCY = 0x8000;

/**
 * How many codes there are of each size, from 3 bits to 8, for the high bits of a distance. They're in order.
 */
const DISTANCE_CODE_COUNTS = [1, 3, 8, 12, 24, 16];

/**
 * What differs between the formats that use this.
 */
export interface LzhufFormat {
    /** Whether there's a code for the end of the data, which comes between the bytes and the strings. */
    readonly hasEndCode: boolean;
    /** The number of low bits of a distance that aren't coded. */
    readonly distanceLowSize: number;
}

/**
 * What came out of the data.
 */
export interface LzhufContents {
    /** The decoded bytes, as far as they could be decoded. */
    readonly binary: Uint8Array;
    /** The offset of the first byte after the end code, or undefined if there wasn't one. */
    readonly endOffset: number | undefined;
}

/**
 * A Huffman tree that changes with each value that's decoded, so that the data doesn't need to have it.
 *
 * The nodes are in order of frequency, and the root is the last one. The children of a node are a pair of nodes, and
 * children[] has the first one, except that a leaf has the number of nodes plus its value.
 */
class AdaptiveTree {
    private readonly leafCount: number;
    private readonly nodeCount: number;
    private readonly root: number;
    private readonly frequencies: number[];
    private readonly children: number[];
    /** The parents of the nodes, and after them, the nodes of the values. */
    private readonly parents: number[];

    /**
     * Start with every value equally frequent.
     *
     * @param leafCount the number of values.
     */
    constructor(leafCount: number) {
        this.leafCount = leafCount;
        this.nodeCount = leafCount*2 - 1;
        this.root = this.nodeCount - 1;
        this.frequencies = new Array<number>(this.nodeCount).fill(0);
        this.children = new Array<number>(this.nodeCount).fill(0);
        this.parents = new Array<number>(this.nodeCount + leafCount).fill(0);
        for (let i = 0; i < leafCount; i++) {
            this.frequencies[i] = 1;
            this.setChild(i, this.nodeCount + i);
        }
        for (let node = leafCount, child = 0; node < this.nodeCount; node++, child += 2) {
            this.frequencies[node] = this.frequencies[child] + this.frequencies[child + 1];
            this.setChild(node, child);
        }
    }

    /**
     * Go down the tree to a value, and count it.
     */
    public decode(readBit: () => number): number {
        let child = this.children[this.root];
        while (child < this.nodeCount) {
            child = this.children[child + readBit()];
        }
        const value = child - this.nodeCount;
        this.count(value);
        return value;
    }

    /**
     * Add 1 to the frequencies of the value's node and the ones over it, and keep them in order.
     */
    private count(value: number): void {
        if (this.frequencies[this.root] === MAX_FREQUENCY) {
            this.rebuild();
        }
        let node = this.parents[this.nodeCount + value];
        while (true) {
            const frequency = ++this.frequencies[node];
            if (node === this.root) {
                break;
            }
            // If it's now more than the next one, trade places with the last node that it's more than.
            let other = node;
            while (other < this.root && frequency > this.frequencies[other + 1]) {
                other++;
            }
            if (other !== node) {
                this.frequencies[node] = this.frequencies[other];
                this.frequencies[other] = frequency;
                const child = this.children[node];
                this.setChild(node, this.children[other]);
                this.setChild(other, child);
                node = other;
            }
            node = this.parents[node];
        }
    }

    /**
     * Halve the frequencies of the values, and make the tree again.
     */
    private rebuild(): void {
        let leaf = 0;
        for (let node = 0; node < this.nodeCount; node++) {
            if (this.children[node] >= this.nodeCount) {
                this.frequencies[leaf] = (this.frequencies[node] + 1) >> 1;
                this.children[leaf] = this.children[node];
                leaf++;
            }
        }
        for (let node = this.leafCount, child = 0; node < this.nodeCount; node++, child += 2) {
            const frequency = this.frequencies[child] + this.frequencies[child + 1];
            // Insert it after the ones that aren't more than it.
            let position = node;
            while (frequency < this.frequencies[position - 1]) {
                position--;
            }
            this.frequencies.splice(position, 0, frequency);
            this.frequencies.splice(node + 1, 1);
            this.children.splice(position, 0, child);
            this.children.splice(node + 1, 1);
        }
        for (let node = 0; node < this.nodeCount; node++) {
            this.setChild(node, this.children[node]);
        }
    }

    /**
     * Set a node's children, or its value, and their parent.
     */
    private setChild(node: number, child: number): void {
        this.children[node] = child;
        this.parents[child] = node;
        if (child < this.nodeCount) {
            this.parents[child + 1] = node;
        }
    }
}

/**
 * Undo LZHUF's compression. The codes are high bit first.
 *
 * @param coded the compressed data, and maybe what follows it, if the format has an end code.
 * @param format what kind of data it is.
 * @param maxSize the number of bytes to stop after, if it's known.
 */
export function decodeLzhuf(coded: Uint8Array, format: LzhufFormat, maxSize = Infinity): LzhufContents {
    const decoded: number[] = [];
    const firstString = format.hasEndCode ? END_VALUE + 1 : END_VALUE;
    const tree = new AdaptiveTree(firstString + MAX_STRING - MIN_STRING + 1);
    const bitCount = coded.length*8;
    let bitOffset = 0;
    let endOffset: number | undefined = undefined;
    const readBit = () => {
        // There are no bits after the end, but what's left of the last code must come to something.
        const bit = bitOffset < bitCount ? (coded[bitOffset >> 3] >> (7 - (bitOffset & 7))) & 1 : 0;
        bitOffset++;
        return bit;
    };

    while (decoded.length < maxSize) {
        const value = tree.decode(readBit);
        let distance = 0;
        if (value >= firstString) {
            // The codes of each size follow the ones of the size before.
            let code = readBit() << 1 | readBit();
            let firstCode = 0;
            let highBits = 0;
            for (const count of DISTANCE_CODE_COUNTS) {
                code = code << 1 | readBit();
                firstCode <<= 1;
                if (code - firstCode < count) {
                    highBits += code - firstCode;
                    break;
                }
                firstCode += count;
                highBits += count;
            }
            for (let i = 0; i < format.distanceLowSize; i++) {
                highBits = highBits << 1 | readBit();
            }
            distance = highBits + 1;
        }
        if (bitOffset > bitCount) {
            break;
        }
        if (value >= firstString) {
            for (let i = value - firstString + MIN_STRING; i > 0; i--) {
                // There are spaces before the start of the file.
                decoded.push(decoded[decoded.length - distance] ?? 0x20);
            }
        } else if (value === END_VALUE) {
            endOffset = Math.ceil(bitOffset/8);
            break;
        } else {
            decoded.push(value);
        }
    }

    return {binary: Uint8Array.from(decoded), endOffset};
}
