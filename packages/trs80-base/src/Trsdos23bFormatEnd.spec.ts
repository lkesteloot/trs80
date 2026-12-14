import {describe, expect, it} from "vitest";
import {type DmkFloppyDisk} from "./DmkFloppyDisk.js";
import {SectorPosition} from "./FloppyDisk.js";
import {SectorOverlay} from "./SectorOverlay.js";
import {decodeTrsdos, type Trsdos} from "./Trsdos.js";
import {findTrsdosProvenCylinderCount} from "./TrsdosDiskSize.js";
import {parseTrsdosFilename, type TrsdosFilename} from "./TrsdosFilename.js";
import {formatTrsdosDataDisk, TrsdosFormatDos} from "./TrsdosFormat.js";
import {TrsdosGranuleMap} from "./TrsdosGranuleMap.js";
import {TrsdosRuleSet} from "./TrsdosRuleSet.js";
import {evaluateTrsdosWriteGate, TrsdosWriteAccess} from "./TrsdosWriteGate.js";
import {TrsdosWriter} from "./TrsdosWriter.js";

// TRSDOS 2.3B's FORMAT writes 35 cylinders whatever the drive has. On a 40-cylinder disk it leaves the GAT
// byte and the lockout table byte of cylinders 35-39 at 0x00, where the 2.3 family otherwise has the unused
// high bits set, and the tracks keep whatever format they had before.

const FORMAT_DATE = new Date(1982, 0, 30);
const LOCKOUT_OFFSET = 0x60;
const GAT_POSITION = SectorPosition.make(17, 0, 0);

/**
 * A 40-cylinder TRSDOS 2.3 data disk with these bytes changed in its GAT sector.
 */
function withGat(changes: [offset: number, value: number][]): DmkFloppyDisk {
    const disk = formatTrsdosDataDisk({dos: TrsdosFormatDos.TRSDOS_2_3, cylinders: 40, sides: 1, date: FORMAT_DATE});
    if (typeof disk === "string") {
        throw new Error(disk);
    }
    const overlay = new SectorOverlay(disk);
    const gat = new Uint8Array(overlay.readSector(GAT_POSITION)?.data ?? []);
    for (const [offset, value] of changes) {
        gat[offset] = value;
    }
    overlay.writeSector(GAT_POSITION, gat);
    overlay.commit();
    return disk;
}

/**
 * The GAT as 2.3B's FORMAT leaves it on a 40-cylinder disk: cylinders 35-39 zero in both tables.
 */
function as23bLeavesIt(): [number, number][] {
    const changes: [number, number][] = [];
    for (let cylinder = 35; cylinder < 40; cylinder++) {
        changes.push([cylinder, 0x00], [LOCKOUT_OFFSET + cylinder, 0x00]);
    }
    return changes;
}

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

describe("a TRSDOS 2.3B disk of 35 cylinders on a 40-cylinder image", () => {
    it("passes the strict GAT check and can be written", () => {
        const trsdos = decode(withGat(as23bLeavesIt()));
        expect(trsdos.gatPassesStrictCheck).to.equal(true);
        expect(trsdos.granulesPerLump).to.equal(2);
        expect(evaluateTrsdosWriteGate(trsdos).access).to.equal(TrsdosWriteAccess.WRITABLE);
    });

    it("is 35 cylinders, and its zero bytes past them aren't free space", () => {
        const trsdos = decode(withGat(as23bLeavesIt()));
        const map = TrsdosGranuleMap.make(trsdos);
        if (typeof map === "string") {
            throw new Error(map);
        }
        expect(findTrsdosProvenCylinderCount(trsdos, map)).to.equal(35);

        // Everything free inside the 35 cylinders fits; one granule more doesn't, and nothing lands past 34.
        const inside = map.granules.filter(granule => granule.lump < 35 && granule.isFree()).length;
        const granuleBytes = trsdos.sectorsPerGranule*256;
        const writer = new TrsdosWriter(trsdos, TrsdosRuleSet.TRSDOS_2);
        const bytes = Uint8Array.from({length: inside*granuleBytes}, (_, i) => i & 0xFF);
        writer.addFile(name("ALL/DAT"), bytes);
        const after = writer.flush();
        const file = after.getDirectory().files.find(dirEntry => dirEntry.getFilename("/") === "ALL/DAT");
        expect(file).to.not.equal(undefined);
        if (file !== undefined) {
            expect(after.readFile(file)).to.eql(bytes);
            expect([...after.getFileExtents(file)].every(extent => extent.cylinderNumber < 35)).to.equal(true);
        }

        const tooBig = new TrsdosWriter(decode(withGat(as23bLeavesIt())), TrsdosRuleSet.TRSDOS_2);
        expect(() => tooBig.addFile(name("ALL/DAT"), new Uint8Array((inside + 1)*granuleBytes))).to.throw();
    });

    it("still fails the strict check when a cylinder past 34 has its lockout byte", () => {
        const changes = as23bLeavesIt().filter(([offset]) => offset !== LOCKOUT_OFFSET + 37);
        expect(decode(withGat(changes)).gatPassesStrictCheck).to.equal(false);
    });

    it("still fails the strict check when the zero bytes start before cylinder 35", () => {
        const changes: [number, number][] = [...as23bLeavesIt(), [34, 0x00], [LOCKOUT_OFFSET + 34, 0x00]];
        expect(decode(withGat(changes)).gatPassesStrictCheck).to.equal(false);
    });
});
