/**
 * Files that were compressed one at a time on CP/M, which changes the second letter of the extension to say so:
 *
 *     Q   squeezed, by Richard Greenlaw's SQ and others: 76h FFh, the sum of the original bytes (2), the original name
 *         ending in 00h, and squeezed data (see {@link unsqueeze})
 *     Z   crunched, by Steven Greenberg's CRUNCH: 76h FEh, the original name ending in 00h, and more
 *     Y   CrLZH, by Roger Warren's CRLZH: 76h FDh, and then like a crunched file
 *
 * The name in the last two can have a comment in brackets after it, or 01h and a date. We can only decompress squeezed
 * files. Ira Goldklang wrote the first version of this, for issue #296.
 */

import {assertNever} from "z80-base";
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
     * @return its contents, or undefined if we don't know how to undo its compression.
     */
    public decompress(): DecompressedContents | undefined {
        switch (this.compression) {
            case CpmCompression.SQUEEZED: {
                const binary = unsqueeze(this.binary.subarray(this.dataOffset));
                const sum = binary.reduce((total, byte) => (total + byte) & 0xFFFF, 0);
                return {binary, isValid: sum === this.binary[2] + this.binary[3]*256};
            }
            case CpmCompression.CRUNCHED:
            case CpmCompression.CRLZH:
                return undefined;
            default:
                assertNever(this.compression);
        }
    }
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
