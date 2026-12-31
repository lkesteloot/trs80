/**
 * Tools for dealing with CMD (machine language) programs.
 *
 * https://www.trs-80.com/wordpress/tips/formats/#cmdfile
 */

import {ByteReader, concatByteArrays, EOF} from "teamten-ts-utils";
import {hi, lo, toHexByte, toHexWord, word} from "z80-base";
import {ProgramAnnotation} from "./ProgramAnnotation.js";
import {AbstractTrs80File} from "./Trs80File.js";
import {
    encodeSystemProgram,
    MAX_SYSTEM_CHUNK_DATA_SIZE,
    SystemChunk,
    SystemProgram
} from "./SystemProgram.js";
import {ProgramBuilder} from "./ProgramBuilder.js";
import {TRS80_MODEL_1_AND_3_SCREEN_BEGIN, TRS80_MODEL_1_AND_3_SCREEN_END} from "./Constants.js";

// Chunk types.
export const CMD_EASTER_EGG = 0x00;
export const CMD_LOAD_BLOCK = 0x01;
export const CMD_TRANSFER_ADDRESS = 0x02;
export const CMD_END_OF_FILE = 0x03;
export const CMD_END_OF_PDS_MEMBER = 0x04;
export const CMD_LOAD_MODULE_HEADER = 0x05;
export const CMD_PATCH_NAME_HEADER = 0x07;
export const CMD_ISAM_DIRECTORY_ENTRY = 0x08;
export const CMD_PDS_DIRECTORY_ENTRY = 0x0C;
export const CMD_YANKED_LOAD_BLOCK = 0x10;
export const CMD_COPYRIGHT = 0x1F;
export const CMD_MAX_TYPE = 0x1F;

/**
 * The first data byte of a type 0x04 chunk that holds one relocated word in Tandy's relocatable
 * modules. The meaning of the value itself is unknown.
 */
export const CMD_RELOCATED_WORD_FLAG = 0x0F;

/**
 * Where to show a relocatable module by default. Its own addresses are offsets from 0, so at 0 they'd
 * be confused with the ROM's addresses that it calls; here they're clear of the ROM and of the
 * DOS, and their low bytes are still the module's offsets.
 */
export const RELOCATABLE_MODULE_DEFAULT_ADDRESS = 0x8000;

export const MAX_CMD_CHUNK_DATA_SIZE = 256;

/**
 * The most text that we write in a copyright block. Its length byte could say 256 as 0, but a length
 * that fits in a byte is the safe one.
 */
export const MAX_CMD_COPYRIGHT_SIZE = 255;

/**
 * A friendly (not so technical) name for the block type.
 * See page 43 of The LDOS Quarterly, Volume 1, Number 4.
 * https://www.tim-mann.org/trs80/doc/ldosq1-4.pdf
 * http://www.vintagecomputer.net/fjkraan/comp/trs80/doc/Trscmdff.txt
 * https://tim-mann.org/trs80/doc/gocmd.pdf
 * http://www.manmrk.net/tutorials/TRS80/Software/ldos/trs80/doc/ldosq1-4.txt
 */
export const CMD_CHUNK_TYPE_NAME = new Map<number, string>([
    [CMD_EASTER_EGG, "easter egg"], // Used by Model I TRSDOS BOOT/SYS easter egg.
    [CMD_LOAD_BLOCK, "data"], // Originally "object code".
    [CMD_TRANSFER_ADDRESS, "jump address"], // Originally "transfer address".
    [CMD_END_OF_FILE, "end of file"], // No transfer address, length not even necessary.
    [CMD_END_OF_PDS_MEMBER, "end of PDS member"],
    [CMD_LOAD_MODULE_HEADER, "header"], // Originally "load module header".
    [0x06, "PDS header"],
    [CMD_PATCH_NAME_HEADER, "patch name header"],
    [CMD_ISAM_DIRECTORY_ENTRY, "ISAM directory entry"],
    [0x0A, "end of ISAM directory"],
    [CMD_PDS_DIRECTORY_ENTRY, "PDS directory entry"],
    [0x0E, "end of PDS directory"],
    [CMD_YANKED_LOAD_BLOCK, "yanked load block"],
    [CMD_COPYRIGHT, "copyright block"],
]);

/**
 * The name of a block type to start a line with, such as "Yanked load block", or "Unknown type" if we don't know it.
 */
export function cmdChunkTypeToLabel(type: number): string {
    const name = CMD_CHUNK_TYPE_NAME.get(type);
    return name === undefined ? "Unknown type" : name.charAt(0).toUpperCase() + name.substring(1);
}

/**
 * Decode the name inside a chunk.
 */
function decodeName(data: Uint8Array): string {
    if (data.length >= 2) {
        const location = word(data[1], data[0]);
        if (location >= TRS80_MODEL_1_AND_3_SCREEN_BEGIN && location < TRS80_MODEL_1_AND_3_SCREEN_END) {
            // We've seen headers that contain graphic characters that are meant to be
            // displayed on the screen at a particular location. This is not useful
            // as a name, even the text is too verbose to extract anything useful from.
            //
            // For an example of this, see SCRIPSIT.CMD.
            return "";
        }
    }

    return new TextDecoder().decode(data).trim().replace(/ +/g, " ");
}
/**
 * Represents a chunk of bytes from the file.
 */
abstract class CmdAbstractChunk {
    public abstract readonly className: string;
    public abstract readonly type: number;
    public readonly offset: number; // Within the file.
    public readonly rawData: Uint8Array;

    protected constructor(offset: number, data: Uint8Array) {
        this.offset = offset;
        this.rawData = data;
    }

    /**
     * Add annotations about this chunk, assuming its data is at "addr".
     */
    public abstract fillAnnotations(annotations: ProgramAnnotation[], addr: number): void;
}

/**
 * A chunk for loading data into memory.
 */
export class CmdLoadBlockChunk extends CmdAbstractChunk {
    public readonly className = "CmdLoadBlockChunk";
    public readonly type: number;
    public readonly address: number;
    public readonly loadData: Uint8Array;

    constructor(type: number, offset: number, data: Uint8Array) {
        super(offset, data);
        this.type = type;
        this.address = word(data[1], data[0]);
        this.loadData = data.slice(2);
    }

    /**
     * Make a chunk from the data to load into memory.
     */
    public static fromData(address: number, chunkData: Uint8Array): CmdLoadBlockChunk {
        if (chunkData.length > MAX_CMD_CHUNK_DATA_SIZE) {
            throw new Error("cmd chunks can at most hold " + MAX_CMD_CHUNK_DATA_SIZE + " bytes");
        }
        const data = new Uint8Array([lo(address), hi(address), ... chunkData]);
        return new CmdLoadBlockChunk(CMD_LOAD_BLOCK, 0, data);
    }

    public override fillAnnotations(annotations: ProgramAnnotation[], addr: number): void {
        annotations.push(new ProgramAnnotation("Load address (0x" + toHexWord(this.address) + ")", addr, addr + 2));
        annotations.push(new ProgramAnnotation("Data (" + this.loadData.length + " byte" +
            (this.loadData.length === 1 ? "" : "s") + ")", addr + 2, addr + 2 + this.loadData.length));
    }
}

/**
 * A chunk for jumping to the start of the program. The address is its first two bytes, even if the
 * chunk is longer, because the DOS's loader reads those two and ignores the length (Model III TRSDOS
 * 1.3I's ICSPRTDR has a length of 3).
 */
export class CmdTransferAddressChunk extends CmdAbstractChunk {
    public readonly className = "CmdTransferAddressChunk";
    public readonly type = CMD_TRANSFER_ADDRESS;
    public readonly address: number;

    constructor(offset: number, data: Uint8Array) {
        super(offset, data);
        this.address = data.length >= 2 ? word(data[1], data[0]) : 0;
    }

    /**
     * Make a chunk from an entry point address.
     */
    public static fromEntryPointAddress(entryPointAddress: number): CmdTransferAddressChunk {
        const data = new Uint8Array([lo(entryPointAddress), hi(entryPointAddress)]);
        return new CmdTransferAddressChunk(0, data);
    }

    public override fillAnnotations(annotations: ProgramAnnotation[], addr: number): void {
        annotations.push(new ProgramAnnotation("Jump address (0x" + toHexWord(this.address) + ")", addr, addr + 2));
    }
}

/**
 * A header chunk for the filename.
 */
export class CmdLoadModuleHeaderChunk extends CmdAbstractChunk {
    public readonly className = "CmdLoadModuleHeaderChunk";
    public readonly type = CMD_LOAD_MODULE_HEADER;
    public readonly filename: string;

    constructor(offset: number, data: Uint8Array) {
        super(offset, data);
        this.filename = decodeName(data);
    }

    /**
     * Make a chunk from the filename.
     */
    public static fromFilename(filename: string): CmdLoadModuleHeaderChunk {
        const data = new TextEncoder().encode(filename.toUpperCase());
        return new CmdLoadModuleHeaderChunk(0, data);
    }

    public override fillAnnotations(annotations: ProgramAnnotation[], addr: number): void {
        annotations.push(new ProgramAnnotation("Name (" + this.filename + ")", addr, addr + this.rawData.length));
    }
}

/**
 * A copyright block (type 1Fh), whose data is a text notice that nothing loads or shows. EDAS and MRAS
 * write one for their "com" directive, right after the header.
 */
export class CmdCopyrightChunk extends CmdAbstractChunk {
    public readonly className = "CmdCopyrightChunk";
    public readonly type = CMD_COPYRIGHT;
    public readonly text: string;

    constructor(offset: number, data: Uint8Array) {
        super(offset, data);
        // One byte per character, so that every byte is some character.
        this.text = String.fromCharCode(...data);
    }

    /**
     * Make a chunk from the notice's text, with one byte per character (the low eight bits of its
     * code). Text over MAX_CMD_COPYRIGHT_SIZE characters is cut to fit.
     */
    public static fromText(text: string): CmdCopyrightChunk {
        const data = new Uint8Array([...text.substring(0, MAX_CMD_COPYRIGHT_SIZE)].map(c => c.charCodeAt(0) & 0xFF));
        return new CmdCopyrightChunk(0, data);
    }

    /**
     * The notice on one line, with a space for each run of characters that aren't printable ASCII.
     */
    public getDisplayText(): string {
        return this.text.replace(/[^\x20-\x7E]+/g, " ").trim();
    }

    public override fillAnnotations(annotations: ProgramAnnotation[], addr: number): void {
        annotations.push(new ProgramAnnotation("Text (" + this.text + ")", addr, addr + this.rawData.length));
    }
}

/**
 * Not sure what this is, seems embedded between data chunks in SYS6 of VTOS. Has names like "SYS6C2".
 */
export class CmdPatchNameHeaderChunk extends CmdAbstractChunk {
    public readonly className = "CmdPatchNameHeaderChunk";
    public readonly type = CMD_PATCH_NAME_HEADER;
    public readonly filename: string;

    constructor(offset: number, data: Uint8Array) {
        super(offset, data);
        this.filename = decodeName(data);
    }

    public override fillAnnotations(annotations: ProgramAnnotation[], addr: number): void {
        annotations.push(new ProgramAnnotation("Name (" + this.filename + ")", addr, addr + this.rawData.length));
    }
}

/**
 * Describes an entry point and chunk of code internal to the file.
 */
export class CmdIsamDirectoryEntryChunk extends CmdAbstractChunk {
    public static readonly MIN_DATA_SIZE = 6;
    public readonly className = "CmdIsamDirectoryEntryChunk";
    public readonly type = CMD_ISAM_DIRECTORY_ENTRY;
    public readonly key: number; // AKA ISAM entry number.
    public readonly transferAddress: number;
    public readonly sectorNumber: number;
    public readonly sectorOffset: number; // Within the sector.

    constructor(offset: number, data: Uint8Array) {
        super(offset, data);

        // Data is guaranteed to be the minimum length.
        this.key = data[0];
        this.transferAddress = word(data[2], data[1]);
        this.sectorNumber = word(data[4], data[3]);
        this.sectorOffset = data[5];
        // Some later models have three more bytes, another NRN/offset pair for the end of the data.
    }

    public override fillAnnotations(annotations: ProgramAnnotation[], addr: number): void {
        annotations.push(new ProgramAnnotation("Key (0x" + toHexByte(this.key) + ")", addr, addr + 1));
        annotations.push(new ProgramAnnotation("Jump address (0x" + toHexWord(this.transferAddress) + ")", addr + 1, addr + 3));
        annotations.push(new ProgramAnnotation("Sector (0x" + toHexWord(this.sectorNumber) + ")", addr + 3, addr + 5));
        annotations.push(new ProgramAnnotation("Offset (0x" + toHexByte(this.sectorOffset) + ")", addr + 5, addr + 6));
    }
}

/**
 * A chunk of unknown meaning.
 */
export class CmdUnknownChunk extends CmdAbstractChunk {
    public readonly className = "CmdUnknownChunk";
    public readonly type: number;

    constructor(type: number, offset: number, data: Uint8Array) {
        super(offset, data);
        this.type = type;
    }

    public override fillAnnotations(annotations: ProgramAnnotation[], addr: number): void {
        // Nothing for unknown chunks.
    }
}

/**
 * One of the possible kinds of blocks.
 */
export type CmdChunk = CmdLoadBlockChunk |
    CmdTransferAddressChunk |
    CmdLoadModuleHeaderChunk |
    CmdPatchNameHeaderChunk |
    CmdCopyrightChunk |
    CmdIsamDirectoryEntryChunk |
    CmdUnknownChunk;

/**
 * A relocatable module put back together as it would be in memory once loaded.
 */
export interface CmdRelocatableImage {
    /**
     * Where the module was relocated to, which is where the image's first byte belongs.
     */
    address: number;

    /**
     * The module's bytes, with each relocated word back in place and relocated.
     */
    data: Uint8Array;

    /**
     * The relocated entry point, if the file has a transfer address.
     */
    entryPointAddress: number | undefined;
}

/**
 * Class representing a CMD (machine language) program. If the "error" field is set, then something
 * went wrong with the program and the data may be partially loaded.
 */
export class CmdProgram extends AbstractTrs80File {
    public readonly className = "CmdProgram";
    public chunks: CmdChunk[];
    public filename: string | undefined;
    public entryPointAddress: number | undefined;
    /** The offset in the file of the record that the error is about, or undefined if there's no error. */
    public readonly errorOffset: number | undefined;

    constructor(binary: Uint8Array, error: string | undefined, annotations: ProgramAnnotation[],
                chunks: CmdChunk[], filename: string | undefined, entryPointAddress: number | undefined,
                errorOffset: number | undefined = undefined) {

        super(binary, error, annotations);
        this.chunks = chunks;
        this.filename = filename;
        this.entryPointAddress = entryPointAddress;
        this.errorOffset = errorOffset;
    }

    public getDescription(): string {
        return "CMD program" + (this.filename !== undefined ? ` (${this.filename})` : "");
    }

    /**
     * Does some sanity checks to see if we accidentally parsed this file as CMD: no error, every chunk of a known
     * type, and at least one load block, since a program loads something. A text file that starts with a line
     * feed (0x0A, a known type) otherwise passes, its first line taken as the chunk's data.
     */
    public isProbablyCmdProgram(): boolean {
        if (this.error !== undefined) {
            return false;
        }
        for (const chunk of this.chunks) {
            if (CMD_CHUNK_TYPE_NAME.get(chunk.type) === undefined) {
                return false;
            }
        }
        return this.chunks.some(chunk => chunk instanceof CmdLoadBlockChunk);
    }

    /**
     * Reassemble a Tandy relocatable module. TRSDOS 2.7DD/2.8 (Model I) and Model III TRSDOS 1.3I
     * ship some drivers in this form. The code is assembled from address 0, and each two-byte
     * module-relative address inside it is left out of the load blocks and stored in a 3-byte
     * type 0x04 chunk of its own, "0F lo hi", at the point where it belongs. The next load block
     * starts exactly two bytes after the previous one ended. The format is undocumented and was
     * worked out from the files; see FLOPPY_FORMATS.md.
     *
     * Concatenating the load data and the relocated words in file order gives the module as it
     * would be in memory at its first load block's address. Adding the distance it's moved to each
     * relocated word, as the DOS's loader must, gives it anywhere else.
     *
     * @param address where to relocate the module to.
     * @returns the image, or undefined if this file isn't a relocatable module.
     */
    public getRelocatableImage(address = RELOCATABLE_MODULE_DEFAULT_ADDRESS): CmdRelocatableImage | undefined {
        // The words aren't relocated until we know the origin, so keep their offsets in the image.
        const parts: Uint8Array[] = [];
        const relocatedWordOffsets: number[] = [];
        let imageLength = 0;
        let origin: number | undefined = undefined;
        let endAddress = 0;

        for (const chunk of this.chunks) {
            if (chunk instanceof CmdLoadBlockChunk) {
                if (chunk.type !== CMD_LOAD_BLOCK) {
                    // Yanked block.
                    return undefined;
                }
                if (origin === undefined) {
                    origin = chunk.address;
                } else if (chunk.address !== endAddress) {
                    return undefined;
                }
                parts.push(chunk.loadData);
                imageLength += chunk.loadData.length;
                endAddress = chunk.address + chunk.loadData.length;
            } else if (chunk instanceof CmdIsamDirectoryEntryChunk) {
                // A real PDS file.
                return undefined;
            } else if (chunk instanceof CmdTransferAddressChunk) {
                // Ignore everything after it, like the disassembler does.
                break;
            } else if (chunk.type === CMD_END_OF_PDS_MEMBER) {
                if (origin === undefined || chunk.rawData.length !== 3 ||
                    chunk.rawData[0] !== CMD_RELOCATED_WORD_FLAG) {

                    return undefined;
                }
                parts.push(chunk.rawData.slice(1));
                relocatedWordOffsets.push(imageLength);
                imageLength += 2;
                endAddress += 2;
            }
        }

        if (origin === undefined || relocatedWordOffsets.length === 0) {
            return undefined;
        }

        const distance = address - origin;
        const data = concatByteArrays(parts);
        for (const offset of relocatedWordOffsets) {
            const value = (word(data[offset + 1], data[offset]) + distance) & 0xFFFF;
            data[offset] = lo(value);
            data[offset + 1] = hi(value);
        }
        const entryPointAddress = this.entryPointAddress === undefined ? undefined :
            (this.entryPointAddress + distance) & 0xFFFF;

        return {address, data, entryPointAddress};
    }

    /**
     * Convert an address in memory to the original byte offset in the binary. Returns undefined if
     * not found in any chunk.
     */
    public addressToByteOffset(address: number): number | undefined {
        // Offset in the binary of first byte of chunk.
        let offset = 0;

        for (const chunk of this.chunks) {
            if (chunk.className === "CmdLoadBlockChunk") {
                if (address >= chunk.address && address < chunk.address + chunk.loadData.length) {
                    // Skip type, length, and address.
                    return offset + 4 + (address - chunk.address);
                }
            }

            // Skip type, length and data.
            offset += 2 + chunk.rawData.length;
        }

        return undefined;
    }

    /**
     * Convert the Command program to an equivalent system program, dropping any
     * chunks that can't be encoded in system programs.
     *
     * @param filename optional filename to use for system program, in case the
     * command program doesn't have one.
     */
    public toSystemProgram(filename?: string): SystemProgram {
        // Prefer the filename in the command program.
        if (this.filename !== undefined && this.filename !== "") {
            filename = this.filename;
        } else if (filename === undefined || filename === "") {
            filename = "CMD";
        }

        const systemChunks: SystemChunk[] = [];
        let firstChunkAddress = 0;
        for (const chunk of this.chunks) {
            switch (chunk.className) {
                case "CmdLoadBlockChunk":
                    if (firstChunkAddress === 0) {
                        firstChunkAddress = chunk.address;
                    }
                    // CMD chunks can hold more than system program chunks can (by two bytes!) so
                    // we have to split them up.
                    let begin = 0;
                    while (begin < chunk.loadData.length) {
                        const length = Math.min(chunk.loadData.length - begin, MAX_SYSTEM_CHUNK_DATA_SIZE);
                        systemChunks.push(new SystemChunk(chunk.address + begin,
                            chunk.loadData.subarray(begin, begin + length)));
                        begin += length;
                    }
                    break;

                case "CmdTransferAddressChunk":
                case "CmdLoadModuleHeaderChunk":
                case "CmdCopyrightChunk":
                case "CmdUnknownChunk":
                    // Drop it.
                    break;
            }
        }

        const entryPointAddress = this.entryPointAddress ?? firstChunkAddress;
        const binary = encodeSystemProgram(filename, systemChunks, entryPointAddress);
        return new SystemProgram(binary, undefined, filename, systemChunks, entryPointAddress, []);
    }
}

/**
 * Whether a CMD program is for the Model 4's TRSDOS 6 instead of the Model III. TRSDOS 6 programs load at
 * 0x3000 and up, and a Model III program can't load below 0x3C00, which is the Model III's ROM and keyboard.
 */
export function isModel4CmdProgram(program: CmdProgram): boolean {
    return program.chunks.some(chunk => chunk.className === "CmdLoadBlockChunk" && chunk.address < 0x3C00);
}

/**
 * Whether the bytes from offset on are whole CMD records that load something: every record
 * complete, at least one load block, up to a transfer address or the end of the file. Used to tell
 * a 0x03 chunk that ends the file from one that is only a comment. A transfer address with no load
 * block before it isn't enough, because data files can happen to parse as a few short records
 * ending in a 0x02.
 */
function wholeRecordsFollow(binary: Uint8Array, offset: number): boolean {
    let loads = 0;
    while (offset < binary.length) {
        const type = binary[offset];
        if (type > CMD_MAX_TYPE || offset + 1 >= binary.length) {
            return false;
        }
        if (type === CMD_TRANSFER_ADDRESS) {
            // The loaders read the two address bytes, whatever the length byte says, and stop.
            return loads > 0 && offset + 4 <= binary.length;
        }
        let length = binary[offset + 1];
        if ((type === CMD_LOAD_BLOCK || type === CMD_YANKED_LOAD_BLOCK) && length <= 2) {
            length += 256;
        } else if (length === 0) {
            length = 256;
        }
        if (offset + 2 + length > binary.length) {
            return false;
        }
        if (type === CMD_LOAD_BLOCK) {
            loads++;
        }
        offset += 2 + length;
    }
    return loads > 0;
}

/**
 * Decodes a CMD program from the binary. If the binary is not at all a CMD
 * program, returns undefined. If it's a CMD program with decoding errors, returns
 * partially-decoded binary and sets the "error" field.
 */
export function decodeCmdProgram(binary: Uint8Array): CmdProgram | undefined {
    let error: string | undefined;
    const annotations: ProgramAnnotation[] = [];
    const chunks: CmdChunk[] = [];
    let filename: string | undefined;
    let entryPointAddress: number | undefined;
    // Where the latest chunk starts, which is the one that any error is about.
    let chunkOffset = 0;
    const b = new ByteReader(binary);

    // Read each chunk.
    while (error === undefined) {
        // Offset into the file.
        const offset = b.addr();
        chunkOffset = offset;

        // First byte is type of chunk.
        const type = b.read();

        // End of file or invalid type?
        if (type === EOF || type > CMD_MAX_TYPE) {
            break;
        }

        annotations.push(new ProgramAnnotation("Type of chunk (" +
            (CMD_CHUNK_TYPE_NAME.get(type) ?? "unknown") + ")", b.addr() - 1, b.addr()));

        // Second byte is length, in bytes.
        let length = b.read();
        if (length === EOF) {
            if (type === CMD_END_OF_FILE) {
                // Length not needed. Don't bother making a chunk.
                break;
            }
            error = "File is truncated at length";
            break;
        }

        // Adjust load block length.
        if ((type === CMD_LOAD_BLOCK || type === CMD_YANKED_LOAD_BLOCK) && length <= 2) {
            length += 256;
        } else if (length === 0) {
            length = 256;
        }

        annotations.push(new ProgramAnnotation("Length of chunk (" + length +
            " byte" + (length === 1 ? "" : "s") + ")", b.addr() - 1, b.addr()));

        // Read the raw bytes.
        const dataAddr = b.addr();
        const data = b.readBytes(length);
        // The DOS loaders read a transfer chunk's two address bytes and ignore its length, and some
        // real files end with a transfer chunk whose length is 0x00 (256) followed by only the
        // address, so two bytes are enough for that chunk.
        const enough = type === CMD_TRANSFER_ADDRESS ? Math.min(length, 2) : length;
        if (data.length < enough) {
            error = "File is truncated";
            // We continue so we can create a partial chunk. The loop will stop at the top of the next
            // iteration. Not sure this is the right thing to do.
        }

        // Create type-specific chunk objects.
        let chunk: CmdChunk;
        switch (type) {
            case CMD_LOAD_BLOCK:
            case CMD_YANKED_LOAD_BLOCK:
                chunk = new CmdLoadBlockChunk(type, offset, data);
                break;

            case CMD_TRANSFER_ADDRESS: {
                const cmdTransferAddressChunk = new CmdTransferAddressChunk(offset, data);
                entryPointAddress = cmdTransferAddressChunk.address;
                chunk = cmdTransferAddressChunk;
                break;
            }

            case CMD_LOAD_MODULE_HEADER: {
                const cmdLoadModuleHeaderChunk = new CmdLoadModuleHeaderChunk(offset, data);
                filename = cmdLoadModuleHeaderChunk.filename;
                if (filename === "") {
                    filename = undefined;
                }
                chunk = cmdLoadModuleHeaderChunk;
                break;
            }

            case CMD_PATCH_NAME_HEADER:
                chunk = new CmdPatchNameHeaderChunk(offset, data);
                break;

            case CMD_COPYRIGHT:
                chunk = new CmdCopyrightChunk(offset, data);
                break;

            case CMD_ISAM_DIRECTORY_ENTRY:
                if (data.length < CmdIsamDirectoryEntryChunk.MIN_DATA_SIZE) {
                    error = "ISAM directory entry is truncated";
                    chunk = new CmdUnknownChunk(type, offset, data);
                } else {
                    chunk = new CmdIsamDirectoryEntryChunk(offset, data);
                }
                break;

            default:
                chunk = new CmdUnknownChunk(type, offset, data);
                break;
        }

        chunk.fillAnnotations(annotations, dataAddr);
        chunks.push(chunk);

        // Just saw jump? There's typically junk after this and it can make it seem like there's an error.
        if (chunk.type === CMD_TRANSFER_ADDRESS) {
            break;
        }

        // An end-of-file chunk ends the program only if nothing loadable follows it. The DOS loaders
        // (TRSDOS 2.3's SYS0, NEWDOS/80's 4C28H, LS-DOS 6.3's LOADER) skip a 0x03 record like any
        // other type below 0x20 and keep loading, so a 0x03 followed by whole records is a comment.
        // Some cracked programs open with one that holds the cracker's credit, and some patched
        // programs turn their 0x02 into a 0x03 so that the loader goes on to a module appended after it.
        if (chunk.type === CMD_END_OF_FILE && !wholeRecordsFollow(binary, b.addr())) {
            break;
        }
    }

    if (chunks.length === 0) {
        // Not a CMD file.
        return undefined;
    }
    return new CmdProgram(binary.subarray(0, b.addr()), error, annotations, chunks, filename, entryPointAddress,
        error === undefined ? undefined : chunkOffset);
}

/**
 * Create the binary version of a Cmd program from a list of chunks.
 */
export function encodeCmdProgram(chunks: CmdChunk[]): Uint8Array {
    const binaryParts: Uint8Array[] = [];

    for (const chunk of chunks) {
        binaryParts.push(new Uint8Array([chunk.type, chunk.rawData.length % 256]));
        binaryParts.push(chunk.rawData);
    }

    return concatByteArrays(binaryParts);
}

/**
 * Builds a command program from chunks of memory.
 */
export class CmdProgramBuilder extends ProgramBuilder {
    /**
     * Get command load block chunks for the bytes given so far.
     */
    public getChunks(): CmdLoadBlockChunk[] {
        // Sort blocks by address.
        this.blocks.sort((a, b) => a.address - b.address);

        return this.blocks
            .flatMap(block => block.breakInto(MAX_CMD_CHUNK_DATA_SIZE))
            .map(block => CmdLoadBlockChunk.fromData(block.address, new Uint8Array(block.bytes)));
    }
}

