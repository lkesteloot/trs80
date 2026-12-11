import {describe, expect, it} from "vitest";
import {BYTES_PER_SECTOR} from "./FloppyDisk.js";
import {decodeTrs80File} from "./Trs80FileDecoder.js";
import {decodeTrsdos} from "./Trsdos.js";
import {decodeTrsdosDirectoryFile} from "./TrsdosDirectoryFile.js";
import {formatTrsdosDataDisk, TRSDOS_FORMAT_DOSES, trsdosFormatDosToString} from "./TrsdosFormat.js";

/**
 * A directory of the given number of sectors with DIR/SYS in the second entry sector, as FORMAT leaves it.
 */
function makeDirectory(sectorCount: number, hitHash: number): Uint8Array {
    const binary = new Uint8Array(sectorCount*BYTES_PER_SECTOR);
    const offset = 3*BYTES_PER_SECTOR;
    binary[offset] = 0x5D;
    binary.set(Array.from("DIR     SYS", c => c.charCodeAt(0)), offset + 5);
    binary[BYTES_PER_SECTOR + 0x01] = hitHash;
    return binary;
}

describe("decodeTrsdosDirectoryFile", () => {
    it("recognizes a directory by its own entry", () => {
        const file = decodeTrsdosDirectoryFile(makeDirectory(10, 0xC4));
        expect(file?.className).to.equal("TrsdosDirectoryFile");
        expect(file?.getDescription()).to.equal("Directory file");
        expect(file?.entryCount).to.equal(1);
        expect(file?.annotations.map(annotation => annotation.text)).to.eql([
            "Granule allocation table (GAT)", "Hash index table (HIT)", "Entry for DIR/SYS"]);
    });

    it("accepts the hash that old Model I disks store for DIR/SYS", () => {
        expect(decodeTrsdosDirectoryFile(makeDirectory(10, 0x2C))).to.not.equal(undefined);
    });

    it("refuses a file whose DIR/SYS entry has no hash in the HIT", () => {
        expect(decodeTrsdosDirectoryFile(makeDirectory(10, 0x00))).to.equal(undefined);
    });

    it("refuses a file whose DIR/SYS entry isn't in use", () => {
        const binary = makeDirectory(10, 0xC4);
        binary[3*BYTES_PER_SECTOR] = 0x00;
        expect(decodeTrsdosDirectoryFile(binary)).to.equal(undefined);
    });

    it("ignores a partial last sector", () => {
        const file = decodeTrsdosDirectoryFile(makeDirectory(10, 0xC4).subarray(0, 9*BYTES_PER_SECTOR + 34));
        expect(file?.entryCount).to.equal(1);
    });

    it("refuses files that are too short or are something else", () => {
        expect(decodeTrsdosDirectoryFile(makeDirectory(10, 0xC4).subarray(0, 2*BYTES_PER_SECTOR))).to.equal(undefined);
        expect(decodeTrsdosDirectoryFile(new Uint8Array(10*BYTES_PER_SECTOR))).to.equal(undefined);
    });

    it("is only tried for .SYS files", () => {
        const binary = makeDirectory(10, 0xC4);
        expect(decodeTrs80File(binary, {filename: "DIR.SYS"}).className).to.equal("TrsdosDirectoryFile");
        expect(decodeTrs80File(binary, {filename: "DIR.DAT"}).className).to.not.equal("TrsdosDirectoryFile");
    });

    it("recognizes DIR/SYS on a disk from every DOS that FORMAT can make, where the DOS lists it", () => {
        const listed: string[] = [];
        for (const dos of TRSDOS_FORMAT_DOSES) {
            const disk = formatTrsdosDataDisk({dos, cylinders: 40, sides: 1});
            if (typeof disk === "string") {
                continue;
            }
            const trsdos = decodeTrsdos(disk);
            expect(trsdos, trsdosFormatDosToString(dos)).to.not.equal(undefined);
            const dirSys = trsdos!.getDirEntries(true).find(dirEntry => dirEntry.getFilename("/") === "DIR/SYS");
            if (dirSys === undefined) {
                continue;
            }
            const file = decodeTrs80File(trsdos!.readFile(dirSys), {filename: dirSys.getFilename(".")});
            expect(file.className, trsdosFormatDosToString(dos)).to.equal("TrsdosDirectoryFile");
            listed.push(trsdosFormatDosToString(dos));
        }
        // TRSDOS 1.3 has its own directory layout and lists no DIR/SYS.
        expect(listed).to.include("LDOS 5.3");
        expect(listed).to.include("TRSDOS 2.3");
    });
});
