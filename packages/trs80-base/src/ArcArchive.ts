/**
 * ARC archives, from System Enhancement Associates' ARC and the many programs that read and write the same format, such
 * as ARC4 and XARC4 on the Model 4. An archive is a series of files, each with a header:
 *
 *     1Ah       mark
 *     method    how the file is compressed (1), or 0 at the end of the archive, which has no more of the header
 *     name      ending in 00h (13)
 *     size      of the compressed data (4)
 *     date      as MS-DOS keeps it (2), and time (2)
 *     CRC       of the original file (2)
 *     size      of the original file (4), except that method 1 doesn't have it, since it's the same
 *
 * and then its data. The numbers are little endian. Ira Goldklang wrote the first version of this, for issue #294.
 */

import {decodeDistilled} from "./Distilled.js";
import {AbstractTrs80File} from "./Trs80File.js";
import {ProgramAnnotation} from "./ProgramAnnotation.js";
import {type DecompressedContents, unpackRuns, unsqueeze} from "./Squeeze.js";

const HEADER_MARK = 0x1A;
const NAME_OFFSET = 2;
const NAME_SIZE = 13;
const HEADER_SIZE = 29;

/**
 * The size of the header of a file of method 1, which has no original size.
 */
const SHORT_HEADER_SIZE = 25;

// Methods.
const END_OF_ARCHIVE = 0;
const STORED_SHORT_HEADER = 1;
const STORED = 2;
const PACKED = 3;
const SQUEEZED = 4;
const CRUNCHED = 8;
const SQUASHED = 9;
const DISTILLED = 11;

/**
 * The names of the methods, including the ones that we can't undo. PAK, a later program, added the last two.
 */
const METHOD_NAMES: ReadonlyMap<number, string> = new Map([
    [STORED_SHORT_HEADER, "stored"],
    [STORED, "stored"],
    [PACKED, "packed"],
    [SQUEEZED, "squeezed"],
    [5, "crunched (method 5)"],
    [6, "crunched (method 6)"],
    [7, "crunched (method 7)"],
    [CRUNCHED, "crunched"],
    [SQUASHED, "squashed"],
    [10, "crushed"],
    [DISTILLED, "distilled"],
]);

/**
 * The CRC-16 that ARC uses: the polynomial 8005h with its bits in reverse, starting from 0.
 */
export function computeArcCrc(binary: Uint8Array): number {
    let crc = 0;
    for (const byte of binary) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) {
            crc = (crc & 1) === 0 ? crc >> 1 : (crc >> 1) ^ 0xA001;
        }
    }
    return crc;
}

/**
 * The smallest code size, which LZW starts with, and goes back to after a clear code.
 */
const LZW_MIN_CODE_SIZE = 9;

/**
 * The code that clears the table. The codes under it are the bytes.
 */
const LZW_CLEAR_CODE = 256;

/**
 * Undo LZW coding, as Unix's "compress" does it. Codes are packed low bit first, and get longer as the table fills up.
 * They're written in groups of eight, and when the size of the codes changes, the rest of the group is skipped.
 *
 * @param coded the codes.
 * @param maxCodeSize the largest size of a code, in bits.
 * @return the decoded bytes, as far as they could be decoded.
 */
function decodeLzw(coded: Uint8Array, maxCodeSize: number): Uint8Array {
    const decoded: number[] = [];
    const tableSize = 1 << maxCodeSize;
    // The string of a code is the string of its prefix, and its last byte.
    const prefixes = new Uint16Array(tableSize);
    const lastBytes = Uint8Array.from({length: tableSize}, (_, code) => code < LZW_CLEAR_CODE ? code : 0);

    let codeSize = LZW_MIN_CODE_SIZE;
    let nextCode = LZW_CLEAR_CODE + 1;
    let previousCode: number | undefined = undefined;
    // Where the codes of the current size start, and how many of them we've read.
    let codesOffset = 0;
    let codeCount = 0;

    while (true) {
        const bitOffset = codesOffset*8 + codeCount*codeSize;
        if (bitOffset + codeSize > coded.length*8) {
            break;
        }
        const byteOffset = bitOffset >> 3;
        const bits = coded[byteOffset] | (coded[byteOffset + 1] ?? 0) << 8 | (coded[byteOffset + 2] ?? 0) << 16;
        const code = (bits >> (bitOffset & 7)) & ((1 << codeSize) - 1);
        codeCount++;

        let newCodeSize = codeSize;
        if (code === LZW_CLEAR_CODE) {
            nextCode = LZW_CLEAR_CODE + 1;
            previousCode = undefined;
            newCodeSize = LZW_MIN_CODE_SIZE;
        } else {
            // A code can be the one that it's about to define, whose string is the previous one and its first byte.
            const isNextCode = code === nextCode && previousCode !== undefined;
            if (code >= nextCode && !isNextCode) {
                // The data is damaged.
                break;
            }
            const string: number[] = [];
            let stringCode = isNextCode ? previousCode! : code;
            while (stringCode > LZW_CLEAR_CODE) {
                string.push(lastBytes[stringCode]);
                stringCode = prefixes[stringCode];
            }
            string.push(stringCode);
            string.reverse();
            if (isNextCode) {
                string.push(string[0]);
            }
            for (const byte of string) {
                decoded.push(byte);
            }

            if (previousCode !== undefined && nextCode < tableSize) {
                prefixes[nextCode] = previousCode;
                lastBytes[nextCode] = string[0];
                nextCode++;
            }
            previousCode = code;
            if (nextCode >= 1 << codeSize && codeSize < maxCodeSize) {
                newCodeSize = codeSize + 1;
            }
        }

        if (newCodeSize !== codeSize || code === LZW_CLEAR_CODE) {
            // A group of eight codes has as many bytes as a code has bits.
            codesOffset += Math.ceil(codeCount/8)*codeSize;
            codeCount = 0;
            codeSize = newCodeSize;
        }
    }

    return Uint8Array.from(decoded);
}

/**
 * A file in an ARC archive.
 */
export class ArcFile {
    public readonly filename: string;
    /** The byte that says how the file is compressed. */
    public readonly method: number;
    /** The compressed bytes. */
    public readonly compressedBinary: Uint8Array;
    /** The size of the original file, going by the header. */
    public readonly originalSize: number;
    /** The CRC of the original file, going by the header. */
    public readonly crc: number;
    /** When the original file was last written, if the archive says. */
    public readonly date: Date | undefined;

    constructor(filename: string, method: number, compressedBinary: Uint8Array, originalSize: number, crc: number,
                date: Date | undefined) {

        this.filename = filename;
        this.method = method;
        this.compressedBinary = compressedBinary;
        this.originalSize = originalSize;
        this.crc = crc;
        this.date = date;
    }

    /**
     * How the file is compressed, such as "squeezed".
     */
    public getMethodName(): string {
        return METHOD_NAMES.get(this.method) ?? "method " + this.method;
    }

    /**
     * Decompress the file. If its contents aren't valid, the archive is damaged, or the file has a password, which
     * nothing in the archive says.
     *
     * @return its contents, or undefined if we don't know how to undo its method.
     */
    public decompress(): DecompressedContents | undefined {
        const compressed = this.compressedBinary;
        let binary: Uint8Array;
        switch (this.method) {
            case STORED_SHORT_HEADER:
            case STORED:
                binary = compressed;
                break;
            case PACKED:
                binary = unpackRuns(compressed);
                break;
            case SQUEEZED:
                binary = unsqueeze(compressed);
                break;
            case CRUNCHED: {
                // The first byte is the largest size of a code, which is always 12 for ARC. Larger ones are damage.
                const maxCodeSize = compressed[0];
                binary = maxCodeSize >= LZW_MIN_CODE_SIZE && maxCodeSize <= 16 ?
                    unpackRuns(decodeLzw(compressed.subarray(1), maxCodeSize)) : new Uint8Array(0);
                break;
            }
            case SQUASHED:
                binary = decodeLzw(compressed, 13);
                break;
            case DISTILLED:
                binary = decodeDistilled(compressed, this.originalSize);
                break;
            default:
                return undefined;
        }
        return {binary, isValid: binary.length === this.originalSize && computeArcCrc(binary) === this.crc};
    }
}

/**
 * An ARC archive.
 */
export class ArcArchive extends AbstractTrs80File {
    public readonly className = "ArcArchive";
    public readonly files: readonly ArcFile[];
    /** What's wrong with the archive itself, as a clause, or undefined if nothing is. */
    public readonly problem: string | undefined;

    constructor(binary: Uint8Array, annotations: ProgramAnnotation[], files: readonly ArcFile[],
                problem: string | undefined) {

        super(binary, undefined, annotations);
        this.files = files;
        this.problem = problem;
    }

    public override getDescription(): string {
        return "ARC archive with " + this.files.length + (this.files.length === 1 ? " file" : " files");
    }

    /**
     * What's wrong with the archive, if anything. The files in it can have problems of their own.
     */
    public override getWarning(): string | undefined {
        return this.problem;
    }
}

/**
 * Convert an MS-DOS date and time, or return undefined if there's no date, or an impossible one.
 */
export function msDosDateToDate(date: number, time: number): Date | undefined {
    const year = 1980 + (date >> 9);
    const month = (date >> 5) & 0x0F;
    const day = date & 0x1F;
    const result = new Date(year, month - 1, day, time >> 11, (time >> 5) & 0x3F, (time & 0x1F)*2);
    return date !== 0 && result.getMonth() === month - 1 && result.getDate() === day ? result : undefined;
}

/**
 * The name in the header at the offset, or undefined if it isn't one: up to 12 printable characters and a 00h.
 */
function decodeName(binary: Uint8Array, headerOffset: number): string | undefined {
    const field = binary.subarray(headerOffset + NAME_OFFSET, headerOffset + NAME_OFFSET + NAME_SIZE);
    const length = field.indexOf(0);
    const name = field.subarray(0, Math.max(length, 0));
    return length > 0 && name.every(c => c > 0x20 && c < 0x7F) ? String.fromCharCode(...name) : undefined;
}

/**
 * Decode an ARC archive, or return undefined if the binary isn't one: it must start with the header of a file. If the
 * archive is damaged, it has the files before the damage.
 */
export function decodeArcArchive(binary: Uint8Array): ArcArchive | undefined {
    const view = new DataView(binary.buffer, binary.byteOffset, binary.byteLength);
    const annotations: ProgramAnnotation[] = [];
    const files: ArcFile[] = [];
    let problem: string | undefined = "no end-of-archive mark";
    let offset = 0;

    while (binary[offset] === HEADER_MARK && offset + 1 < binary.length) {
        const method = binary[offset + 1];
        if (method === END_OF_ARCHIVE) {
            annotations.push(new ProgramAnnotation("End of archive", offset, offset + 2));
            problem = undefined;
            break;
        }
        const headerSize = method === STORED_SHORT_HEADER ? SHORT_HEADER_SIZE : HEADER_SIZE;
        const filename = decodeName(binary, offset);
        if (!METHOD_NAMES.has(method) && files.length === 0 || filename === undefined ||
            offset + headerSize > binary.length) {

            break;
        }

        const compressedSize = view.getUint32(offset + 15, true);
        const dataOffset = offset + headerSize;
        const dataEnd = Math.min(dataOffset + compressedSize, binary.length);
        files.push(new ArcFile(filename, method, binary.subarray(dataOffset, dataEnd),
            method === STORED_SHORT_HEADER ? compressedSize : view.getUint32(offset + 25, true),
            view.getUint16(offset + 23, true),
            msDosDateToDate(view.getUint16(offset + 19, true), view.getUint16(offset + 21, true))));
        annotations.push(new ProgramAnnotation("Header of " + filename, offset, dataOffset));
        annotations.push(new ProgramAnnotation("Data of " + filename, dataOffset, dataEnd));
        offset = dataEnd;
    }

    return files.length === 0 ? undefined : new ArcArchive(binary, annotations, files, problem);
}
