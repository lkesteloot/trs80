import {describe, expect, it} from "vitest";
import {type DmkFloppyDisk} from "./DmkFloppyDisk.js";
import {SectorPosition} from "./FloppyDisk.js";
import {SectorOverlay} from "./SectorOverlay.js";
import {decodeTrsdos, type Trsdos, TrsdosVersion} from "./Trsdos.js";
import {checkTrsdos, TrsdosFindingKind} from "./TrsdosCheck.js";
import {parseTrsdosFilename, type TrsdosFilename} from "./TrsdosFilename.js";
import {formatTrsdosDataDisk, TrsdosFormatDos} from "./TrsdosFormat.js";
import {TrsdosRuleSet} from "./TrsdosRuleSet.js";
import {evaluateTrsdosWriteGate, TrsdosWriteAccess} from "./TrsdosWriteGate.js";
import {TrsdosWriter} from "./TrsdosWriter.js";

// TRSDOS 1.3's FORMAT puts 0xFF in the flaw table (GAT offset 0x60 plus the cylinder) for a track that
// won't verify, and leaves the cylinder's GAT byte at 0x00. A few published disks have 0xFF in the GAT
// byte too, which sets the two unused high bits. That is a lockout, not a sign of a different layout.

const FORMAT_DATE = new Date(1982, 4, 22);
const FLAW_TABLE_OFFSET = 0x60;
const GAT_POSITION = SectorPosition.make(17, 0, 1);

/**
 * A blank 40-cylinder TRSDOS 1.3 data disk with these bytes changed in its GAT sector.
 */
function withGat(changes: [offset: number, value: number][]): DmkFloppyDisk {
    const disk = formatTrsdosDataDisk({dos: TrsdosFormatDos.TRSDOS_1_3, cylinders: 40, sides: 1, date: FORMAT_DATE});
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

describe("TRSDOS 1.3 cylinders locked out in both the flaw table and the GAT", () => {
    // Scattered cylinders near the end, some of them next to each other.
    const locked = [32, 33, 37, 38, 39];
    const changes: [number, number][] = locked.flatMap(cylinder =>
        [[cylinder, 0xFF], [FLAW_TABLE_OFFSET + cylinder, 0xFF]] as [number, number][]);

    it("pass the strict GAT check, so the layout isn't a guess", () => {
        const trsdos = decode(withGat(changes));
        expect(trsdos.version).to.equal(TrsdosVersion.V1_3);
        expect(trsdos.gatPassesStrictCheck).to.equal(true);
        expect(trsdos.granulesPerLump).to.equal(6);
        expect(checkTrsdos(trsdos).findings.map(finding => finding.kind))
            .to.not.include(TrsdosFindingKind.GAT_NOT_STRICT);
        expect(evaluateTrsdosWriteGate(trsdos).access).to.equal(TrsdosWriteAccess.WRITABLE);
    });

    it("are never given to a file", () => {
        const trsdos = decode(withGat(changes));
        const writer = new TrsdosWriter(trsdos, TrsdosRuleSet.TRSDOS_1_3);
        // 192 granules: more than the 185 free below cylinder 32, so it must go past the locked ones.
        const size = 32*6*3*256;
        const bytes = Uint8Array.from({length: size}, (_, i) => i & 0xFF);
        writer.addFile(name("BIG/DAT"), bytes);
        const after = writer.flush();
        const file = after.getDirectory().files.find(dirEntry => dirEntry.getFilename("/") === "BIG/DAT");
        expect(file).to.not.equal(undefined);
        if (file !== undefined) {
            expect(after.readFile(file)).to.eql(bytes);
            const cylinders = [...after.getFileExtents(file)].map(extent => extent.cylinderNumber);
            expect(cylinders.some(cylinder => locked.includes(cylinder))).to.equal(false);
        }
        expect(after.gatPassesStrictCheck).to.equal(true);
    });

    it("still fail it when the flaw table doesn't mark the cylinder", () => {
        const trsdos = decode(withGat([[32, 0xFF]]));
        expect(trsdos.gatPassesStrictCheck).to.equal(false);
    });

    it("still fail it when the GAT byte has only some high bits set", () => {
        const trsdos = decode(withGat([[32, 0xC0], [FLAW_TABLE_OFFSET + 32, 0xFF]]));
        expect(trsdos.gatPassesStrictCheck).to.equal(false);
    });
});
