import {describe, expect, it} from "vitest";
import {removeDmkId} from "./DmkTestArtifacts.js";
import {type DmkFloppyDisk} from "./DmkFloppyDisk.js";
import {SectorPosition} from "./FloppyDisk.js";
import {SectorOverlay} from "./SectorOverlay.js";
import {decodeTrsdos, type Trsdos} from "./Trsdos.js";
import {parseTrsdosFilename} from "./TrsdosFilename.js";
import {formatTrsdosDataDisk, TrsdosFormatDos} from "./TrsdosFormat.js";
import {TrsdosRuleSet} from "./TrsdosRuleSet.js";
import {evaluateTrsdosWriteGate, TrsdosWriteAccess} from "./TrsdosWriteGate.js";
import {TrsdosWriter} from "./TrsdosWriter.js";

// Tests of a directory whose HIT sector is lost, while its entries are fine. Raw reads of old disks have this.

const FILENAMES = ["A/DAT", "B/DAT", "C/DAT", "D/DAT"];

/**
 * Decode a disk, failing the test if it doesn't.
 */
function decode(disk: DmkFloppyDisk): Trsdos {
    const trsdos = decodeTrsdos(new SectorOverlay(disk));
    if (trsdos === undefined) {
        throw new Error("The test disk doesn't decode");
    }
    return trsdos;
}

/**
 * A TRSDOS 2.3 data disk with the files.
 */
function makeDisk(): DmkFloppyDisk {
    const disk = formatTrsdosDataDisk({dos: TrsdosFormatDos.TRSDOS_2_3, cylinders: 35, sides: 1,
        date: new Date(1983, 4, 17)});
    if (typeof disk === "string") {
        throw new Error(disk);
    }
    const overlay = new SectorOverlay(disk);
    const trsdos = decodeTrsdos(overlay);
    if (trsdos === undefined) {
        throw new Error("The test disk doesn't decode");
    }
    const writer = new TrsdosWriter(trsdos, TrsdosRuleSet.TRSDOS_2);
    for (const text of FILENAMES) {
        const filename = parseTrsdosFilename(text);
        if (typeof filename === "string") {
            throw new Error(filename);
        }
        writer.addFile(filename, new Uint8Array(300).fill(0x41));
    }
    writer.flush();
    overlay.commit();
    return disk;
}

/**
 * The names of the disk's visible files, sorted.
 */
function filenames(trsdos: Trsdos): string[] {
    return trsdos.getDirEntries(false).map(dirEntry => dirEntry.getFilename("/")).sort();
}

describe("a damaged directory", () => {
    it("is read when the HIT sector is lost", () => {
        const disk = makeDisk();
        const trsdos = decode(removeDmkId(disk, SectorPosition.make(decode(disk).dirLumpNumber, 0, 1)));
        expect(trsdos.hitIgnored).to.equal(true);
        expect(filenames(trsdos)).to.eql(FILENAMES);
        const gate = evaluateTrsdosWriteGate(trsdos);
        expect(gate.access).to.equal(TrsdosWriteAccess.READ_ONLY);
        expect(gate.blockers[0].message).to.equal("The directory's HIT can't be read, so files were found without it.");
    });

    it("isn't read without the HIT when the disk is undamaged", () => {
        const trsdos = decode(makeDisk());
        expect(trsdos.hitIgnored).to.equal(false);
    });
});
