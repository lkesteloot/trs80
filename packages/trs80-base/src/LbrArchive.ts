/**
 * LBR libraries, from Gary Novosielski's LU for CP/M and the programs that followed it, such as NULU. A library is
 * made of 128-byte records, and starts with a directory of 32-byte entries. The numbers are little endian:
 *
 *     00h   status: 00h for a file, FEh for a deleted one, and FFh for an entry that was never used
 *     01h   name (8) and extension (3), padded with spaces
 *     0Ch   first record (2)
 *     0Eh   number of records (2)
 *     10h   CRC of the records (2), or 0 if whatever made the library doesn't write CRCs
 *     12h   day that the file was created (2) and last changed (2), where 1 is January 1, 1978, and 0 is no date
 *     16h   time that it was created (2) and last changed (2), as MS-DOS keeps it
 *     1Ah   number of bytes at the end of the last record that aren't part of the file
 *
 * The first entry is for the directory itself, with a blank name. The files aren't compressed by the library, though
 * they often were before they went in (see {@link CpmCompressedFile}). Ira Goldklang wrote the first version of this,
 * for issue #296.
 */

import {CRC_16_CCITT} from "./Crc16.js";
import {AbstractTrs80File} from "./Trs80File.js";
import {ProgramAnnotation} from "./ProgramAnnotation.js";

const RECORD_SIZE = 128;
const ENTRY_SIZE = 32;
const STATUS_ACTIVE = 0x00;
const NAME_OFFSET = 1;
const EXTENSION_OFFSET = 9;
const NAME_END = 12;

/**
 * A file in a library.
 */
export interface LbrFile {
    /** The name, with a period before the extension, if there is one. */
    readonly filename: string;
    /** The file's bytes: whole records, unless the library says how much of the last one it has. */
    readonly binary: Uint8Array;
    /** Whether the binary is known to be whole records, whose end can be padding. */
    readonly wholeRecords: boolean;
    /** Whether the CRC is right, or undefined if the library doesn't have one. */
    readonly crcIsValid: boolean | undefined;
    /** Whether the library ends before the file does. */
    readonly cutShort: boolean;
    /** When the file was created, if the library says. */
    readonly created: Date | undefined;
    /** When the file was last changed, if the library says. */
    readonly updated: Date | undefined;
}

/**
 * An LBR library.
 */
export class LbrArchive extends AbstractTrs80File {
    public readonly className = "LbrArchive";
    public readonly files: readonly LbrFile[];

    constructor(binary: Uint8Array, annotations: ProgramAnnotation[], files: readonly LbrFile[]) {
        super(binary, undefined, annotations);
        this.files = files;
    }

    public override getDescription(): string {
        return "LBR library with " + this.files.length + (this.files.length === 1 ? " file" : " files");
    }
}

/**
 * Convert a date and time from the directory, or return undefined if there's no date.
 */
function decodeDate(day: number, time: number): Date | undefined {
    return day === 0 ? undefined : new Date(1978, 0, day, time >> 11, (time >> 5) & 0x3F, (time & 0x1F)*2);
}

/**
 * Decode part of a name, without its padding. Some programs use bit 7 of the characters for attributes.
 */
function decodeName(field: Uint8Array): string {
    return String.fromCharCode(...field.map(c => c & 0x7F)).trimEnd();
}

/**
 * Decode an LBR library, or return undefined if the binary isn't one: it must start with a directory entry for the
 * directory itself.
 */
export function decodeLbrArchive(binary: Uint8Array): LbrArchive | undefined {
    if (binary.length < RECORD_SIZE || binary[0] !== STATUS_ACTIVE ||
        !binary.subarray(NAME_OFFSET, NAME_END).every(c => c === 0x20)) {

        return undefined;
    }
    const view = new DataView(binary.buffer, binary.byteOffset, binary.byteLength);
    const directorySize = view.getUint16(0x0E, true)*RECORD_SIZE;
    if (view.getUint16(0x0C, true) !== 0 || directorySize === 0 || directorySize > binary.length) {
        return undefined;
    }

    const files: LbrFile[] = [];
    const annotations = [new ProgramAnnotation("Directory", 0, directorySize)];
    for (let entry = ENTRY_SIZE; entry < directorySize; entry += ENTRY_SIZE) {
        if (binary[entry] !== STATUS_ACTIVE) {
            continue;
        }
        const name = decodeName(binary.subarray(entry + NAME_OFFSET, entry + EXTENSION_OFFSET));
        const extension = decodeName(binary.subarray(entry + EXTENSION_OFFSET, entry + NAME_END));
        const filename = extension === "" ? name : name + "." + extension;
        const begin = view.getUint16(entry + 0x0C, true)*RECORD_SIZE;
        const end = begin + view.getUint16(entry + 0x0E, true)*RECORD_SIZE;
        const records = binary.subarray(begin, end);
        const crc = view.getUint16(entry + 0x10, true);
        // Older programs leave whatever was in memory here, so it can be too large.
        const padSize = binary[entry + 0x1A] < RECORD_SIZE ? binary[entry + 0x1A] : 0;

        files.push({
            filename,
            binary: records.subarray(0, Math.max(0, Math.min(records.length, end - begin - padSize))),
            wholeRecords: padSize === 0,
            crcIsValid: crc === 0 ? undefined : records.reduce((c, byte) => CRC_16_CCITT.update(c, byte), 0) === crc,
            cutShort: end > binary.length,
            created: decodeDate(view.getUint16(entry + 0x12, true), view.getUint16(entry + 0x16, true)),
            updated: decodeDate(view.getUint16(entry + 0x14, true), view.getUint16(entry + 0x18, true)),
        });
        if (records.length > 0) {
            annotations.push(new ProgramAnnotation(filename, begin, begin + records.length));
        }
    }

    // The files can be in any order.
    annotations.sort((a, b) => a.begin - b.begin);
    return new LbrArchive(binary, annotations, files);
}
