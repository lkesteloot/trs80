import {describe, expect, it} from "vitest";
import {type DmkFloppyDisk} from "./DmkFloppyDisk.js";
import {SectorPosition} from "./FloppyDisk.js";
import {SectorOverlay} from "./SectorOverlay.js";
import {decodeTrsdos, type Trsdos} from "./Trsdos.js";
import {parseTrsdosFilename, type TrsdosFilename} from "./TrsdosFilename.js";
import {formatTrsdosDataDisk, TrsdosFormatDos} from "./TrsdosFormat.js";
import {TrsdosRuleSet} from "./TrsdosRuleSet.js";
import {TrsdosWriter} from "./TrsdosWriter.js";

/**
 * Decode a disk through an overlay, as the writer needs, failing the test if it doesn't decode.
 */
function decode(disk: DmkFloppyDisk): Trsdos {
    const trsdos = decodeTrsdos(new SectorOverlay(disk));
    if (trsdos === undefined) {
        throw new Error("The test disk doesn't decode");
    }
    return trsdos;
}

/**
 * Parse a file name, failing the test if it isn't one.
 */
function name(text: string): TrsdosFilename {
    const filename = parseTrsdosFilename(text);
    if (typeof filename === "string") {
        throw new Error(filename);
    }
    return filename;
}

/**
 * The names of a disk's files.
 */
function names(trsdos: Trsdos): string[] {
    return trsdos.getDirEntries(true).map(dirEntry => dirEntry.getFilename("/"));
}

describe("TRSDOS 1.3 disk with an older copy of its directory on the next cylinder", () => {
    it("still reads from the directory that the boot sector names after files are killed", () => {
        const disk = formatTrsdosDataDisk({
            dos: TrsdosFormatDos.TRSDOS_1_3, cylinders: 40, sides: 1, date: new Date(1984, 1, 6),
        });
        if (typeof disk === "string") {
            throw new Error(disk);
        }
        const adder = new TrsdosWriter(decode(disk), TrsdosRuleSet.TRSDOS_1_3);
        for (const text of ["ONE/DAT", "TWO/DAT", "THREE/DAT", "FOUR/DAT"]) {
            adder.addFile(name(text), new Uint8Array(1000).fill(0x42));
        }
        adder.flush();
        adder.overlay.commit();
        const copier = new SectorOverlay(disk);
        for (let sector = 1; sector <= 18; sector++) {
            const data = copier.readSector(SectorPosition.make(17, 0, sector));
            copier.writeSector(SectorPosition.make(18, 0, sector), new Uint8Array(data?.data ?? []));
        }
        copier.commit();

        let trsdos = decode(disk);
        expect(trsdos.dirLumpNumber).to.equal(17);
        for (const killed of [["TWO/DAT"], ["ONE/DAT", "FOUR/DAT"]]) {
            const before = names(trsdos);
            const writer = new TrsdosWriter(trsdos, TrsdosRuleSet.TRSDOS_1_3);
            for (const dirEntry of writer.getFiles()) {
                if (killed.includes(dirEntry.getFilename("/"))) {
                    writer.deleteFile(dirEntry);
                }
            }
            writer.flush();
            writer.overlay.commit();
            trsdos = decode(disk);
            expect(trsdos.dirLumpNumber).to.equal(17);
            expect(names(trsdos)).to.eql(before.filter(text => !killed.includes(text)));
        }
    });
});
