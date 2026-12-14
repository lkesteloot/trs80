import fs from "fs";
import {CmdLoadBlockChunk, decodeCmdProgram, decodeSystemProgram, SectorPosition} from "trs80-base";
import {describeSectorRuns, placeBytes} from "trs80-disk";
import {pluralizeWithCount, ToolError, ToolErrorKind} from "../utils.js";
import {sectorPositionToJson} from "../json.js";
import {HostPathKind} from "./DiskCommandParser.js";
import type {DiskCommand} from "./DiskCommands.js";

/**
 * Some bytes that load at an address.
 */
export interface LoadBlock {
    /** The address of the first byte. */
    address: number;
    /** The bytes. */
    data: Uint8Array;
}

/**
 * A program flattened into the bytes that loading it would put in memory.
 */
export interface FlattenedProgram {
    /** The lowest address that any block loads at. */
    startAddress: number;
    /** The highest address that any block loads at. */
    endAddress: number;
    /** The bytes from startAddress to endAddress, with zeros where no block loads. */
    bytes: Uint8Array;
}

/**
 * Lay out load blocks as they'd be in memory after loading: the bytes run from the lowest address loaded to the
 * highest, gaps are zeros, and where blocks overlap the later one wins.
 *
 * @param blocks the blocks in file order.
 * @return the memory image, or undefined if there are no bytes in the blocks.
 */
export function flattenLoadBlocks(blocks: LoadBlock[]): FlattenedProgram | undefined {
    const loaded = blocks.filter(block => block.data.length > 0);
    if (loaded.length === 0) {
        return undefined;
    }

    const startAddress = Math.min(...loaded.map(block => block.address));
    const endAddress = Math.max(...loaded.map(block => block.address + block.data.length - 1));
    const bytes = new Uint8Array(endAddress - startAddress + 1);
    for (const block of loaded) {
        bytes.set(block.data, block.address - startAddress);
    }
    return {startAddress, endAddress, bytes};
}

/**
 * Parse the position given to --at: "C/S" for a cylinder and sector on side 0, or "C/H/S" for a cylinder, side, and
 * sector, all in decimal.
 *
 * @param text what the user typed.
 * @throws ToolError if it doesn't have that form.
 */
export function parsePlacePosition(text: string): SectorPosition {
    const parts = text.split("/");
    const valid = (parts.length === 2 || parts.length === 3) && parts.every(part => /^\d{1,5}$/.test(part));
    if (!valid) {
        throw new ToolError("Invalid --at \"" + text + "\": use CYLINDER/SECTOR (on side 0) or CYLINDER/SIDE/SECTOR, " +
            "in decimal, such as 0/0 or 12/1/3");
    }
    const numbers = parts.map(part => parseInt(part, 10));
    return numbers.length === 2 ? SectorPosition.make(numbers[0], 0, numbers[1]) :
        SectorPosition.make(numbers[0], numbers[1], numbers[2]);
}

/**
 * The text of an address as the assembler shows it, such as "4200h".
 */
function addressToString(address: number): string {
    return address.toString(16).toUpperCase().padStart(4, "0") + "h";
}

/**
 * Read a host file and work out the bytes to place: a CMD or 3BN file's load blocks laid out as in memory, and any
 * other file as it is.
 *
 * @param pathname the host file.
 * @return the bytes, and for a program the addresses they load at.
 * @throws ToolError if the file can't be read, is a CMD or 3BN file that doesn't decode or loads nothing, or is empty.
 */
function readPlaceFile(pathname: string): {bytes: Uint8Array, startAddress?: number, endAddress?: number} {
    let contents: Uint8Array;
    try {
        contents = fs.readFileSync(pathname);
    } catch (e: any) {
        const missing = e.code === "ENOENT";
        throw new ToolError("Can't read \"" + pathname + "\": " + (missing ? "no such file" : e.message),
            missing ? ToolErrorKind.NOT_FOUND : ToolErrorKind.GENERAL);
    }

    const lower = pathname.toLowerCase();
    let program: FlattenedProgram | undefined;
    if (lower.endsWith(".cmd")) {
        const cmd = decodeCmdProgram(contents);
        if (cmd === undefined) {
            throw new ToolError("\"" + pathname + "\" isn't a CMD file");
        }
        if (cmd.error !== undefined) {
            throw new ToolError("\"" + pathname + "\" isn't a valid CMD file: " + cmd.error);
        }
        const blocks = cmd.chunks.filter(chunk => chunk instanceof CmdLoadBlockChunk)
            .map(chunk => ({address: chunk.address, data: chunk.loadData}));
        program = flattenLoadBlocks(blocks);
        if (program === undefined) {
            throw new ToolError("\"" + pathname + "\" has no load blocks, so there's nothing to place");
        }
    } else if (lower.endsWith(".3bn")) {
        const system = decodeSystemProgram(contents, false);
        if (system === undefined) {
            throw new ToolError("\"" + pathname + "\" isn't a 3BN (system program) file");
        }
        if (system.error !== undefined) {
            throw new ToolError("\"" + pathname + "\" isn't a valid 3BN file: " + system.error);
        }
        program = flattenLoadBlocks(system.chunks.map(chunk => ({address: chunk.loadAddress, data: chunk.data})));
        if (program === undefined) {
            throw new ToolError("\"" + pathname + "\" has no data chunks, so there's nothing to place");
        }
    }

    if (program !== undefined) {
        return {bytes: program.bytes, startAddress: program.startAddress, endAddress: program.endAddress};
    }
    if (contents.length === 0) {
        throw new ToolError("\"" + pathname + "\" is empty, so there's nothing to place");
    }
    return {bytes: contents};
}

/**
 * The "place" command: write a host file's bytes to raw sectors.
 */
export const PLACE_COMMAND: DiskCommand = {
    spec: {
        name: "place",
        aliases: [],
        args: "<HOSTFILE>",
        hostPathArgs: HostPathKind.FILE,
        summary: "write a host file's bytes to raw sectors, such as a boot loader to cylinder 0, without touching the " +
            "GAT or directory",
        options: [
            {
                name: "--at",
                valueName: "POSITION",
                description: "the first sector to write, as CYLINDER/SECTOR (side 0) or CYLINDER/SIDE/SECTOR, in decimal " +
                    "(required)",
            },
        ],
        extraHelp: [
            "The position uses the sector numbers that \"sectors\" shows: they start at 0 on a Model I disk and " +
                "at 1 on a Model III disk. The bytes fill one sector after another, each as full as it can be, in the " +
                "order the DOS uses: up the track's sector numbers, then side 1 of the same cylinder if the image " +
                "has one, then the next cylinder. The last sector is padded with zeros. If the data doesn't fit on " +
                "the disk, nothing is written.",
            "A .cmd or .3bn file is laid out as it would be in memory: from the lowest address it loads to the " +
                "highest, with zeros in the gaps, and later blocks winning where blocks overlap. The transfer " +
                "address is ignored. Any other file is written as it is.",
            "On a TRSDOS-family disk, \"place\" only writes over the boot sector's granule (or BOOT/SYS's) and " +
                "space the DOS reserved, and refuses sectors that are free, belong to a file, or are the directory. " +
                "With --force it writes anyway, with a warning for each. It warns if the new boot sector no longer " +
                "points to the directory, or if the disk's layout reads differently afterward. A CP/M, MNFS, or " +
                "other disk with a file system we recognize is refused without --force; a disk with none takes the " +
                "bytes anywhere. It doesn't change the GAT or the directory.",
        ],
    },

    endsSession: false,
    floppyOnly: true,

    /**
     * Read the host file, turn a CMD or 3BN file into the bytes it would load, and write them to the sectors
     * from --at on (see placeBytes() in trs80-disk, which checks what's there). Says where they went, with
     * the program's addresses if it has them, and any warnings.
     */
    run(session, command, globalOptions, out) {
        const atText = command.options.getString("--at");
        if (atText === undefined) {
            throw new ToolError("place needs --at POSITION, the first sector to write, such as --at 0/0");
        }
        const start = parsePlacePosition(atText);
        const hostFile = command.args[0];
        const input = readPlaceFile(hostFile);

        const result = placeBytes(session, input.bytes, start);

        const showSide = session.floppy.getGeometry().sideCount > 1;
        const addresses = input.startAddress === undefined || input.endAddress === undefined ? "" :
            " (" + addressToString(input.startAddress) + "-" + addressToString(input.endAddress) + ")";
        out.line("Placed " + pluralizeWithCount(result.byteCount, "byte") + " from " + hostFile + addresses + " on " +
            describeSectorRuns(result.sectors, showSide) + ".");
        for (const warning of result.warnings) {
            out.warning(warning);
        }
        out.result({
            host: hostFile,
            bytes: result.byteCount,
            sectors: result.sectors.map(sectorPositionToJson),
            ...(input.startAddress === undefined ? {} : {startAddress: input.startAddress}),
            ...(input.endAddress === undefined ? {} : {endAddress: input.endAddress}),
            warnings: result.warnings,
        });
    },
};
