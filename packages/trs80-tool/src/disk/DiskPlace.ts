import fs from "fs";
import {SectorPosition} from "trs80-base";
import {describeSectorRuns, placeBytes} from "trs80-disk";
import {pluralizeWithCount, ToolError, ToolErrorKind} from "../utils.js";
import {sectorPositionToJson} from "../json.js";
import {HostPathKind} from "./DiskCommandParser.js";
import type {DiskCommand} from "./DiskCommands.js";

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
 * Read the host file whose bytes are to be placed. Every file is taken as it is: a CMD file's records are written
 * like any other bytes, so a program that has to be on the disk as it is in memory should be assembled to a .bin file.
 *
 * @param pathname the host file.
 * @return the file's bytes.
 * @throws ToolError if the file can't be read or is empty.
 */
function readPlaceFile(pathname: string): Uint8Array {
    let contents: Uint8Array;
    try {
        contents = fs.readFileSync(pathname);
    } catch (e: any) {
        const missing = e.code === "ENOENT";
        throw new ToolError("Can't read \"" + pathname + "\": " + (missing ? "no such file" : e.message),
            missing ? ToolErrorKind.NOT_FOUND : ToolErrorKind.GENERAL);
    }
    if (contents.length === 0) {
        throw new ToolError("\"" + pathname + "\" is empty, so there's nothing to place");
    }
    return contents;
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
            "Every file is written as it is, a .cmd file included: its load records go on the disk, which is " +
                "what a DOS's loader reads. For a program that has to be on the disk as it is in memory, such as a " +
                "boot sector, assemble a .bin file (\"trs80-tool asm boot.asm boot.bin\").",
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
     * Read the host file and write its bytes to the sectors from --at on (see placeBytes() in trs80-disk, which
     * checks what's there). Says where they went, and any warnings.
     */
    run(session, command, globalOptions, out) {
        const atText = command.options.getString("--at");
        if (atText === undefined) {
            throw new ToolError("place needs --at POSITION, the first sector to write, such as --at 0/0");
        }
        const start = parsePlacePosition(atText);
        const hostFile = command.args[0];
        const bytes = readPlaceFile(hostFile);

        const result = placeBytes(session, bytes, start);

        const showSide = session.floppy.getGeometry().sideCount > 1;
        out.line("Placed " + pluralizeWithCount(result.byteCount, "byte") + " from " + hostFile + " on " +
            describeSectorRuns(result.sectors, showSide) + ".");
        for (const warning of result.warnings) {
            out.warning(warning);
        }
        out.result({
            host: hostFile,
            bytes: result.byteCount,
            sectors: result.sectors.map(sectorPositionToJson),
            warnings: result.warnings,
        });
    },
};
