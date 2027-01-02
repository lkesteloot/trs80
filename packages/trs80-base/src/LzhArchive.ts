/**
 * LZH archives, from Haruyasu Yoshizaki's LHarc on MS-DOS, and LZHUF4 on the Model 4. An archive is a series of files,
 * each with a header:
 *
 *     00h   size of the header after these two bytes (1), or 0 at the end of the archive
 *     01h   sum of the rest of the header (1)
 *     02h   method, such as "-lh1-" (5)
 *     07h   size of the compressed data (4)
 *     0Bh   size of the original file (4)
 *     0Fh   time and date, as MS-DOS keeps them (4)
 *     13h   attributes (1)
 *     14h   level of the header, which is 0 here (1)
 *     15h   size of the name (1), and the name
 *           CRC of the original file (2), and maybe other things
 *
 * and then its data. The numbers are little endian. The CRC is the same kind that ARC uses.
 *
 * The decoder for "-lh1-" is based on LZHUF.C (1988-1989), by Haruyasu Yoshizaki, with Haruhiko Okumura and Kenji
 * Rikitake. It came without clear terms. Okumura later gave them as "Use, distribute, and modify this program freely",
 * and Rikitake didn't object (see lzhuf-post.txt in Russell Marks's lbrate). Ira Goldklang wrote the first version of
 * this, for issue #306.
 */

import {AbstractTrs80File} from "./Trs80File.js";
import {computeArcCrc, msDosDateToDate} from "./ArcArchive.js";
import {ProgramAnnotation} from "./ProgramAnnotation.js";
import {type DecompressedContents} from "./Squeeze.js";

const METHOD_OFFSET = 2;
const METHOD_SIZE = 5;
const COMPRESSED_SIZE_OFFSET = 7;
const ORIGINAL_SIZE_OFFSET = 11;
const TIME_OFFSET = 15;
const DATE_OFFSET = 17;
const LEVEL_OFFSET = 20;
const NAME_SIZE_OFFSET = 21;
const NAME_OFFSET = 22;
const CRC_SIZE = 2;

/**
 * The size of the header that its size and checksum leave out: themselves.
 */
const UNCOUNTED_SIZE = 2;

/**
 * The names of the methods that we can undo.
 */
const METHOD_NAMES: ReadonlyMap<string, string> = new Map([
    ["-lh0-", "stored"],
    ["-lh1-", "frozen"],
]);

/**
 * The shortest string that's copied from what came before.
 */
const MIN_STRING = 3;

/**
 * The values that have codes: the 256 bytes, and the sizes of strings, from 3 to 60.
 */
const LEAF_COUNT = 256 + 58;

/**
 * The nodes of the tree. The root is the last one.
 */
const NODE_COUNT = LEAF_COUNT*2 - 1;
const ROOT = NODE_COUNT - 1;

/**
 * The tree is rebuilt with about half the frequencies when the root's gets to this.
 */
const MAX_FREQUENCY = 0x8000;

/**
 * A Huffman tree that changes with each value that's decoded, so that the archive doesn't need to have it.
 *
 * The nodes are in order of frequency. The children of a node are a pair of nodes, and children[] has the first one,
 * except that a leaf has NODE_COUNT plus its value.
 */
class AdaptiveTree {
    private readonly frequencies = new Array<number>(NODE_COUNT).fill(0);
    private readonly children = new Array<number>(NODE_COUNT).fill(0);
    /** The parents of the nodes, and after them, the nodes of the values. */
    private readonly parents = new Array<number>(NODE_COUNT + LEAF_COUNT).fill(0);

    /**
     * Start with every value equally frequent.
     */
    constructor() {
        for (let i = 0; i < LEAF_COUNT; i++) {
            this.frequencies[i] = 1;
            this.children[i] = NODE_COUNT + i;
            this.parents[NODE_COUNT + i] = i;
        }
        for (let node = LEAF_COUNT, child = 0; node < NODE_COUNT; node++, child += 2) {
            this.frequencies[node] = this.frequencies[child] + this.frequencies[child + 1];
            this.children[node] = child;
            this.parents[child] = node;
            this.parents[child + 1] = node;
        }
    }

    /**
     * Go down the tree to a value, and count it.
     */
    public decode(readBit: () => number): number {
        let child = this.children[ROOT];
        while (child < NODE_COUNT) {
            child = this.children[child + readBit()];
        }
        const value = child - NODE_COUNT;
        this.count(value);
        return value;
    }

    /**
     * Add 1 to the frequencies of the value's node and the ones over it, and keep them in order.
     */
    private count(value: number): void {
        if (this.frequencies[ROOT] === MAX_FREQUENCY) {
            this.rebuild();
        }
        let node = this.parents[NODE_COUNT + value];
        while (true) {
            const frequency = ++this.frequencies[node];
            if (node === ROOT) {
                break;
            }
            // If it's now more than the next one, trade places with the last node that it's more than.
            let other = node;
            while (other < ROOT && frequency > this.frequencies[other + 1]) {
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
        for (let node = 0; node < NODE_COUNT; node++) {
            if (this.children[node] >= NODE_COUNT) {
                this.frequencies[leaf] = (this.frequencies[node] + 1) >> 1;
                this.children[leaf] = this.children[node];
                leaf++;
            }
        }
        for (let node = LEAF_COUNT, child = 0; node < NODE_COUNT; node++, child += 2) {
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
        for (let node = 0; node < NODE_COUNT; node++) {
            this.setChild(node, this.children[node]);
        }
    }

    /**
     * Set a node's children, or its value, and their parent.
     */
    private setChild(node: number, child: number): void {
        this.children[node] = child;
        this.parents[child] = node;
        if (child < NODE_COUNT) {
            this.parents[child + 1] = node;
        }
    }
}

/**
 * How many codes there are of each size, from 3 bits to 8, for the high bits of a distance. They're in order.
 */
const DISTANCE_CODE_COUNTS = [1, 3, 8, 12, 24, 16];

/**
 * The bits of a distance that aren't coded.
 */
const DISTANCE_LOW_SIZE = 6;

/**
 * Undo the "-lh1-" method: adaptive Huffman coding of bytes and of strings to copy from the 4096 bytes before, whose
 * distances have a fixed code. The codes are high bit first.
 *
 * @return the decoded bytes, as far as they could be decoded.
 */
function decodeLh1(coded: Uint8Array, originalSize: number): Uint8Array {
    const decoded: number[] = [];
    const tree = new AdaptiveTree();
    const bitCount = coded.length*8;
    let bitOffset = 0;
    const readBit = () => {
        // There are no bits after the end, but what's left of the last code must come to something.
        const bit = bitOffset < bitCount ? (coded[bitOffset >> 3] >> (7 - (bitOffset & 7))) & 1 : 0;
        bitOffset++;
        return bit;
    };

    while (decoded.length < originalSize) {
        const value = tree.decode(readBit);
        let distance = 0;
        if (value >= 256) {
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
            for (let i = 0; i < DISTANCE_LOW_SIZE; i++) {
                highBits = highBits << 1 | readBit();
            }
            distance = highBits + 1;
        }
        if (bitOffset > bitCount) {
            break;
        }
        if (value < 256) {
            decoded.push(value);
        } else {
            for (let i = value - 256 + MIN_STRING; i > 0; i--) {
                // There are spaces before the start of the file.
                decoded.push(decoded[decoded.length - distance] ?? 0x20);
            }
        }
    }

    return Uint8Array.from(decoded);
}

/**
 * A file in an LZH archive.
 */
export class LzhFile {
    public readonly filename: string;
    /** How the file is compressed, such as "-lh1-". */
    public readonly method: string;
    /** The compressed bytes. */
    public readonly compressedBinary: Uint8Array;
    /** The size of the original file, going by the header. */
    public readonly originalSize: number;
    /** The CRC of the original file, going by the header. */
    public readonly crc: number;
    /** When the original file was last written, if the archive says. */
    public readonly date: Date | undefined;

    constructor(filename: string, method: string, compressedBinary: Uint8Array, originalSize: number, crc: number,
                date: Date | undefined) {

        this.filename = filename;
        this.method = method;
        this.compressedBinary = compressedBinary;
        this.originalSize = originalSize;
        this.crc = crc;
        this.date = date;
    }

    /**
     * How the file is compressed, such as "frozen", which is what LHarc calls it.
     */
    public getMethodName(): string {
        return METHOD_NAMES.get(this.method) ?? "method " + this.method;
    }

    /**
     * Decompress the file.
     *
     * @return its contents, or undefined if we don't know how to undo its method.
     */
    public decompress(): DecompressedContents | undefined {
        let binary: Uint8Array;
        switch (this.method) {
            case "-lh0-":
                binary = this.compressedBinary;
                break;
            case "-lh1-":
                binary = decodeLh1(this.compressedBinary, this.originalSize);
                break;
            default:
                return undefined;
        }
        return {binary, isValid: binary.length === this.originalSize && computeArcCrc(binary) === this.crc};
    }
}

/**
 * An LZH archive.
 */
export class LzhArchive extends AbstractTrs80File {
    public readonly className = "LzhArchive";
    public readonly files: readonly LzhFile[];

    constructor(binary: Uint8Array, annotations: ProgramAnnotation[], files: readonly LzhFile[]) {
        super(binary, undefined, annotations);
        this.files = files;
    }

    public override getDescription(): string {
        return "LZH archive with " + this.files.length + (this.files.length === 1 ? " file" : " files");
    }
}

/**
 * Decode an LZH archive, or return undefined if the binary isn't one: it must start with the header of a file, with a
 * good checksum. If the archive is damaged, it has the files before the damage.
 */
export function decodeLzhArchive(binary: Uint8Array): LzhArchive | undefined {
    const view = new DataView(binary.buffer, binary.byteOffset, binary.byteLength);
    const annotations: ProgramAnnotation[] = [];
    const files: LzhFile[] = [];
    let offset = 0;

    while (offset + NAME_OFFSET < binary.length && binary[offset] !== 0) {
        const dataOffset = offset + UNCOUNTED_SIZE + binary[offset];
        const nameOffset = offset + NAME_OFFSET;
        const crcOffset = nameOffset + binary[offset + NAME_SIZE_OFFSET];
        const methodOffset = offset + METHOD_OFFSET;
        const method = String.fromCharCode(...binary.subarray(methodOffset, methodOffset + METHOD_SIZE));
        const sum = binary.subarray(offset + UNCOUNTED_SIZE, dataOffset).reduce((a, b) => a + b, 0);
        if (dataOffset > binary.length || crcOffset + CRC_SIZE > dataOffset || !/^-l[hz].-$/.test(method) ||
            binary[offset + LEVEL_OFFSET] !== 0 || (sum & 0xFF) !== binary[offset + 1]) {

            break;
        }
        // The name can have a directory in front of it.
        const filename = String.fromCharCode(...binary.subarray(nameOffset, crcOffset)).replace(/^.*[\\/:\xFF]/, "");
        const dataEnd = Math.min(dataOffset + view.getUint32(offset + COMPRESSED_SIZE_OFFSET, true), binary.length);
        files.push(new LzhFile(filename, method, binary.subarray(dataOffset, dataEnd),
            view.getUint32(offset + ORIGINAL_SIZE_OFFSET, true), view.getUint16(crcOffset, true),
            msDosDateToDate(view.getUint16(offset + DATE_OFFSET, true), view.getUint16(offset + TIME_OFFSET, true))));
        annotations.push(new ProgramAnnotation("Header of " + filename, offset, dataOffset));
        annotations.push(new ProgramAnnotation("Data of " + filename, dataOffset, dataEnd));
        offset = dataEnd;
    }

    return files.length === 0 ? undefined : new LzhArchive(binary, annotations, files);
}
