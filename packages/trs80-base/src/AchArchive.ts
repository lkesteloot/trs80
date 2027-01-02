/**
 * ACH archives, from Charles Harper's ARCHIVE4 for the Model 4 and his ARCHIVE3. Versions before 3.3.0 named them .ARC,
 * but they have nothing to do with ARC archives. An archive starts with an index of 64 entries of 32 bytes, which his
 * manual describes:
 *
 *     00h   name (8) and extension (3), padded with spaces. An entry that isn't used is all 00h
 *     0Bh   FDh if version 3.2.0 or later wrote or updated the entry, otherwise 00h
 *     0Ch   logical record length, where 0 is 256
 *     0Dh   size of the file in the archive (3)
 *     10h   where the file starts in the archive (3)
 *     13h   53h if the file is compressed, otherwise it and the rest of the entry are FFh
 *     14h   size of the original file (3)
 *     17h   how it's compressed: FFh for run-length, or FEh for Huffman
 *     18h   run-length: the byte that marks a run; Huffman: the number of different bytes in the file
 *     1Eh   FEh if the file is protected, otherwise FFh
 *
 * The numbers are big endian. In entries that have 00h at 0Bh, the sizes of the original files (which, for a file
 * that isn't compressed, is its size in the archive) are one too small.
 *
 * The manual doesn't say how the compression works. That comes from ARCHIVE4's code:
 *
 * - Run-length: the mark, a count, and a byte stand for that many of the byte, and the mark and 00h stand for the mark.
 *
 * - Huffman: this isn't really Huffman coding. The data starts with a table of the different bytes in the file, most
 *   common first. After that there's a code for each byte, high bit first: N 0s and a 1 for the Nth byte of the
 *   table, counting from 1, or else a 1 and then N in 8 bits. ARCHIVE4 uses the first kind up to N = 6.
 *
 * There are no CRCs. Ira Goldklang wrote the first version of this.
 */

import {assertNever} from "z80-base";
import {AbstractTrs80File} from "./Trs80File.js";
import {ProgramAnnotation} from "./ProgramAnnotation.js";
import {type DecompressedContents} from "./Squeeze.js";

const ENTRY_SIZE = 32;
const INDEX_SIZE = 64*ENTRY_SIZE;
const EXTENSION_OFFSET = 8;
const NAME_END = 11;
const VERSION_OFFSET = 0x0B;
const RECORD_LENGTH_OFFSET = 0x0C;
const SIZE_OFFSET = 0x0D;
const BEGIN_OFFSET = 0x10;
const COMPRESSED_OFFSET = 0x13;
const ORIGINAL_SIZE_OFFSET = 0x14;
const METHOD_OFFSET = 0x17;
const PARAMETER_OFFSET = 0x18;

const OLD_VERSION = 0x00;
const NEW_VERSION = 0xFD;
const COMPRESSED = 0x53;
const NOT_COMPRESSED = 0xFF;

/**
 * How a file in an ACH archive is compressed.
 */
export enum AchMethod {
    STORED,
    RUN_LENGTH,
    HUFFMAN,
}

const METHOD_BYTES: ReadonlyMap<number, AchMethod> = new Map([
    [0xFF, AchMethod.RUN_LENGTH],
    [0xFE, AchMethod.HUFFMAN],
]);

/**
 * Get a name for the method, such as "Huffman".
 */
export function achMethodToString(method: AchMethod): string {
    switch (method) {
        case AchMethod.STORED: return "stored";
        case AchMethod.RUN_LENGTH: return "run-length";
        case AchMethod.HUFFMAN: return "Huffman";
        default: assertNever(method);
    }
}

/**
 * Undo run-length packing.
 *
 * @param packed the packed bytes.
 * @param mark the byte that marks a run.
 * @param maxSize the most bytes to return.
 */
function unpackAchRuns(packed: Uint8Array, mark: number, maxSize: number): Uint8Array {
    const unpacked: number[] = [];
    let i = 0;
    while (i < packed.length && unpacked.length < maxSize) {
        const byte = packed[i++];
        if (byte !== mark) {
            unpacked.push(byte);
        } else if (packed[i] === 0) {
            unpacked.push(mark);
            i++;
        } else if (i + 1 < packed.length) {
            for (let count = packed[i]; count > 0; count--) {
                unpacked.push(packed[i + 1]);
            }
            i += 2;
        } else {
            // The run is cut short.
            break;
        }
    }
    return Uint8Array.from(unpacked.slice(0, maxSize));
}

/**
 * Undo the "Huffman" coding.
 *
 * @param coded the table and the codes.
 * @param tableSize the size of the table.
 * @param maxSize the most bytes to return.
 * @return the decoded bytes, as far as they could be decoded.
 */
function decodeAchHuffman(coded: Uint8Array, tableSize: number, maxSize: number): Uint8Array {
    const decoded: number[] = [];
    const bitCount = coded.length*8;
    let bitOffset = tableSize*8;
    const nextBit = () => {
        const bit = (coded[bitOffset >> 3] >> (7 - (bitOffset & 7))) & 1;
        bitOffset++;
        return bit;
    };

    while (bitOffset < bitCount && decoded.length < maxSize) {
        let n = 0;
        if (nextBit() === 1) {
            if (bitOffset + 8 > bitCount) {
                break;
            }
            for (let i = 0; i < 8; i++) {
                n = n*2 + nextBit();
            }
        } else {
            n = 1;
            while (bitOffset < bitCount && nextBit() === 0) {
                n++;
            }
            if (bitOffset === bitCount && (coded[coded.length - 1] & 1) === 0) {
                // These are the 0s that fill up the last byte.
                break;
            }
        }
        if (n < 1 || n > tableSize) {
            // The data is damaged.
            break;
        }
        decoded.push(coded[n - 1]);
    }
    return Uint8Array.from(decoded);
}

/**
 * A file in an ACH archive.
 */
export class AchFile {
    public readonly filename: string;
    public readonly method: AchMethod;
    /** The bytes in the archive. */
    public readonly compressedBinary: Uint8Array;
    /** The mark for run-length, or the size of the table for Huffman. */
    public readonly parameter: number;
    /** The size of the original file, going by the index, and allowing for old versions giving one too few. */
    public readonly originalSize: number;
    /** Whether the index entry comes from a version that gives one too few for the original size. */
    private readonly isOldVersion: boolean;
    /** The logical record length, 1 to 256. */
    public readonly recordLength: number;

    constructor(filename: string, method: AchMethod, compressedBinary: Uint8Array, parameter: number,
                originalSize: number, isOldVersion: boolean, recordLength: number) {

        this.filename = filename;
        this.method = method;
        this.compressedBinary = compressedBinary;
        this.parameter = parameter;
        this.originalSize = originalSize;
        this.isOldVersion = isOldVersion;
        this.recordLength = recordLength;
    }

    /**
     * Decompress the file. Its contents are only valid if they have the right size, which is all there is to go by.
     */
    public decompress(): DecompressedContents {
        let binary: Uint8Array;
        switch (this.method) {
            case AchMethod.STORED:
                binary = this.compressedBinary;
                break;
            case AchMethod.RUN_LENGTH:
                binary = unpackAchRuns(this.compressedBinary, this.parameter, this.originalSize);
                break;
            case AchMethod.HUFFMAN:
                binary = decodeAchHuffman(this.compressedBinary, this.parameter, this.originalSize);
                break;
            default:
                assertNever(this.method);
        }
        // The last byte of a compressed file from an old version may not be there.
        const mayLackLastByte = this.isOldVersion && this.method !== AchMethod.STORED;
        return {binary, isValid: binary.length >= this.originalSize - (mayLackLastByte ? 1 : 0)};
    }
}

/**
 * An ACH archive.
 */
export class AchArchive extends AbstractTrs80File {
    public readonly className = "AchArchive";
    public readonly files: readonly AchFile[];

    constructor(binary: Uint8Array, annotations: ProgramAnnotation[], files: readonly AchFile[]) {
        super(binary, undefined, annotations);
        this.files = files;
    }

    public override getDescription(): string {
        return "ACH archive with " + this.files.length + (this.files.length === 1 ? " file" : " files");
    }
}

/**
 * Decode an ACH archive, or return undefined if the binary isn't one. Nothing marks it as one, so every entry of the
 * index must make sense, and the files must follow the index and each other.
 */
export function decodeAchArchive(binary: Uint8Array): AchArchive | undefined {
    if (binary.length < INDEX_SIZE) {
        return undefined;
    }
    const number24 = (offset: number) => binary[offset] << 16 | binary[offset + 1] << 8 | binary[offset + 2];

    const files: AchFile[] = [];
    const annotations = [new ProgramAnnotation("Index", 0, INDEX_SIZE)];
    let minBegin = INDEX_SIZE;
    let entry = 0;
    for (; entry < INDEX_SIZE && binary[entry] !== 0; entry += ENTRY_SIZE) {
        const nameField = binary.subarray(entry, entry + NAME_END);
        const version = binary[entry + VERSION_OFFSET];
        const begin = number24(entry + BEGIN_OFFSET);
        const size = number24(entry + SIZE_OFFSET);
        const compressed = binary[entry + COMPRESSED_OFFSET];
        const method = compressed === COMPRESSED ? METHOD_BYTES.get(binary[entry + METHOD_OFFSET]) :
            compressed === NOT_COMPRESSED ? AchMethod.STORED : undefined;
        // Old versions leave a byte after a file that isn't compressed, since its size is one too small.
        const isFirst = files.length === 0;
        if (nameField[0] === 0x20 || !nameField.every(c => c >= 0x20 && c < 0x7F) ||
            version !== OLD_VERSION && version !== NEW_VERSION || method === undefined ||
            begin < minBegin || begin > minBegin + (isFirst ? 0 : 1)) {

            return undefined;
        }

        const name = String.fromCharCode(...nameField.subarray(0, EXTENSION_OFFSET)).trimEnd();
        const extension = String.fromCharCode(...nameField.subarray(EXTENSION_OFFSET)).trimEnd();
        const filename = extension === "" ? name : name + "." + extension;
        const isOldVersion = version === OLD_VERSION;
        const extra = isOldVersion ? 1 : 0;
        const isStored = method === AchMethod.STORED;
        // If the next file begins where that extra byte should be, then this one has lost it.
        const nextEntry = entry + ENTRY_SIZE;
        const isLast = nextEntry >= INDEX_SIZE || binary[nextEntry] === 0;
        const maxEnd = isLast ? binary.length : number24(nextEntry + BEGIN_OFFSET);
        const end = Math.min(begin + size + (isStored ? extra : 0), maxEnd, binary.length);
        const data = binary.subarray(begin, end);

        files.push(new AchFile(filename, method, data, binary[entry + PARAMETER_OFFSET],
            (isStored ? size : number24(entry + ORIGINAL_SIZE_OFFSET)) + extra, isOldVersion,
            binary[entry + RECORD_LENGTH_OFFSET] || 256));
        if (data.length > 0) {
            annotations.push(new ProgramAnnotation(filename, begin, begin + data.length));
        }
        minBegin = begin + size;
    }

    // The unused entries are all 0.
    return files.length > 0 && binary.subarray(entry, INDEX_SIZE).every(b => b === 0) ?
        new AchArchive(binary, annotations, files) : undefined;
}
