/**
 * Files that were compressed one at a time on CP/M, which changes the second letter of the extension to say so:
 *
 *     Q   squeezed, by Richard Greenlaw's SQ and others: 76h FFh, the sum of the original bytes (2), the original name
 *         ending in 00h, and squeezed data (see {@link unsqueeze})
 *     Z   crunched, by Steven Greenberg's CRUNCH: 76h FEh, the original name ending in 00h, and more
 *     Y   CrLZH, by Roger Warren's CRLZH: 76h FDh, and then like a crunched file
 *
 * The name in the last two can have a comment in brackets after it, or 01h and a date. After the name there's the
 * version that wrote the file, the oldest version that can read it (where 20h is 2.0), the type of checksum (0 for the
 * sum of the original bytes), a byte that isn't used, the compressed data, and the checksum (2).
 *
 * CrLZH's data is LZHUF's (see {@link decodeLzhuf}), with a code for the end. Strings are copied from at most 2048
 * bytes before, and version 2 takes a bit out of each distance, which leaves just enough for that. Every file that
 * we've seen is from version 1.
 *
 * We can't decompress crunched files. Ira Goldklang wrote the first version of this, for issue #296.
 */

import {assertNever} from "z80-base";
import {decodeLzhuf} from "./Lzhuf.js";
import {AbstractTrs80File} from "./Trs80File.js";
import {ProgramAnnotation} from "./ProgramAnnotation.js";
import {type DecompressedContents, unsqueeze} from "./Squeeze.js";

const SIGNATURE = 0x76;

/**
 * How a file is compressed.
 */
export enum CpmCompression {
    SQUEEZED,
    CRUNCHED,
    CRLZH,
}

/**
 * The name of the compression, for the middle of a phrase.
 */
export function cpmCompressionToString(compression: CpmCompression): string {
    switch (compression) {
        case CpmCompression.SQUEEZED: return "squeezed";
        case CpmCompression.CRUNCHED: return "crunched";
        case CpmCompression.CRLZH: return "CrLZH";
        default: assertNever(compression);
    }
}

/**
 * The compressions, by the second byte of the file.
 */
const COMPRESSIONS: ReadonlyMap<number, CpmCompression> = new Map([
    [0xFF, CpmCompression.SQUEEZED],
    [0xFE, CpmCompression.CRUNCHED],
    [0xFD, CpmCompression.CRLZH],
]);

/**
 * The size of what's between the name and the data of a CrLZH file, and where things are in it.
 */
const CRLZH_HEADER_SIZE = 4;
const CRLZH_READER_VERSION_OFFSET = 1;
const CRLZH_CHECKSUM_TYPE_OFFSET = 2;

/**
 * The version of CRLZH that changed the distances. It's also the newest one that we know of.
 */
const CRLZH_VERSION_2 = 0x20;

/**
 * The type of checksum that's the sum of the original bytes.
 */
const CRLZH_SUM = 0;

/**
 * The longest name to look for the end of, with its comment.
 */
const MAX_NAME_LENGTH = 255;

/**
 * A squeezed, crunched, or CrLZH file.
 */
export class CpmCompressedFile extends AbstractTrs80File {
    public readonly className = "CpmCompressedFile";
    public readonly compression: CpmCompression;
    /** The name that the file had before it was compressed. */
    public readonly originalFilename: string;
    /** The offset of what follows the name. */
    private readonly dataOffset: number;

    constructor(binary: Uint8Array, compression: CpmCompression, originalFilename: string, dataOffset: number) {
        super(binary, undefined, [
            new ProgramAnnotation("Header", 0, dataOffset),
            new ProgramAnnotation("Compressed data", dataOffset, binary.length),
        ]);
        this.compression = compression;
        this.originalFilename = originalFilename;
        this.dataOffset = dataOffset;
    }

    public override getDescription(): string {
        const compression = cpmCompressionToString(this.compression);
        return compression.charAt(0).toUpperCase() + compression.substring(1) + " file (" + this.originalFilename + ")";
    }

    /**
     * Decompress the file. The contents of a file from CP/M are whole 128-byte records.
     *
     * @return its contents, or undefined if we don't know how to undo its compression, or that version of it.
     */
    public decompress(): DecompressedContents | undefined {
        switch (this.compression) {
            case CpmCompression.SQUEEZED: {
                const binary = unsqueeze(this.binary.subarray(this.dataOffset));
                return {binary, isValid: computeSum(binary) === this.binary[2] + this.binary[3]*256};
            }
            case CpmCompression.CRUNCHED:
                return undefined;
            case CpmCompression.CRLZH:
                return decompressCrLzh(this.binary.subarray(this.dataOffset));
            default:
                assertNever(this.compression);
        }
    }
}

/**
 * The checksum of the original file: the sum of its bytes, in 16 bits.
 */
function computeSum(binary: Uint8Array): number {
    return binary.reduce((total, byte) => (total + byte) & 0xFFFF, 0);
}

/**
 * Undo CrLZH's compression.
 *
 * @param binary what follows the name.
 * @return the contents, or undefined if they're for a newer version than we know.
 */
function decompressCrLzh(binary: Uint8Array): DecompressedContents | undefined {
    const readerVersion = binary[CRLZH_READER_VERSION_OFFSET];
    if (readerVersion > CRLZH_VERSION_2) {
        return undefined;
    }

    const data = binary.subarray(CRLZH_HEADER_SIZE);
    const distanceLowSize = readerVersion < CRLZH_VERSION_2 ? 6 : 5;
    const contents = decodeLzhuf(data, {hasEndCode: true, distanceLowSize});
    const endOffset = contents.endOffset;
    // We can't check other types of checksum, but the end must be there.
    const isValid = endOffset !== undefined && (binary[CRLZH_CHECKSUM_TYPE_OFFSET] !== CRLZH_SUM ||
        computeSum(contents.binary) === data[endOffset] + data[endOffset + 1]*256);
    return {binary: contents.binary, isValid};
}

/**
 * Get the original name from the start of the file, leaving out the comment or date, and anything else after a
 * three-letter extension.
 *
 * @return the name, or undefined if it isn't one. It must have a period, so that other data isn't taken for a name.
 */
function decodeOriginalFilename(nameAndComment: string): string | undefined {
    return /^ *([^\x00-\x20\x7F.[]{1,8}\.[^\x00-\x20\x7F.[]{0,3})/.exec(nameAndComment)?.[1];
}

/**
 * Decode a squeezed, crunched, or CrLZH file, or return undefined if the binary isn't one.
 */
export function decodeCpmCompressedFile(binary: Uint8Array): CpmCompressedFile | undefined {
    const compression = binary[0] === SIGNATURE ? COMPRESSIONS.get(binary[1]) : undefined;
    if (compression === undefined) {
        return undefined;
    }

    const nameOffset = compression === CpmCompression.SQUEEZED ? 4 : 2;
    const nameLength = binary.subarray(nameOffset, nameOffset + MAX_NAME_LENGTH + 1).indexOf(0);
    if (nameLength <= 0) {
        return undefined;
    }

    const nameAndComment = binary.subarray(nameOffset, nameOffset + nameLength).map(c => c & 0x7F);
    const filename = decodeOriginalFilename(String.fromCharCode(...nameAndComment));
    return filename === undefined ? undefined :
        new CpmCompressedFile(binary, compression, filename, nameOffset + nameLength + 1);
}
