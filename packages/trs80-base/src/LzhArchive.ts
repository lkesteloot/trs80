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
 * The "-lh1-" method is LZHUF's (see {@link decodeLzhuf}). Ira Goldklang wrote the first version of this, for issue
 * #306.
 */

import {AbstractTrs80File} from "./Trs80File.js";
import {computeArcCrc, msDosDateToDate} from "./ArcArchive.js";
import {decodeLzhuf, type LzhufFormat} from "./Lzhuf.js";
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
 * The data of the "-lh1-" method. It has no end code, since the header has the size.
 */
const LH1_FORMAT: LzhufFormat = {hasEndCode: false, distanceLowSize: 6};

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
                binary = decodeLzhuf(this.compressedBinary, LH1_FORMAT, this.originalSize).binary;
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
    /** What's wrong with the archive itself, as a clause, or undefined if nothing is. */
    public readonly problem: string | undefined;

    constructor(binary: Uint8Array, annotations: ProgramAnnotation[], files: readonly LzhFile[],
                problem: string | undefined) {

        super(binary, undefined, annotations);
        this.files = files;
        this.problem = problem;
    }

    public override getDescription(): string {
        return "LZH archive with " + this.files.length + (this.files.length === 1 ? " file" : " files");
    }

    /**
     * What's wrong with the archive, if anything. The files in it can have problems of their own.
     */
    public override getWarning(): string | undefined {
        return this.problem;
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

    // Whatever else stopped the loop is damage, and there may be files after it.
    const problem = binary[offset] === 0 ? undefined : "no end-of-archive mark";
    return files.length === 0 ? undefined : new LzhArchive(binary, annotations, files, problem);
}
