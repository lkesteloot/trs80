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

    it("stay locked out when a file on one is killed", () => {
        // The file is on cylinders 0 to 5, and a lockout is then put on cylinder 3, in the middle of it.
        const disk = withGat([]);
        const adder = new TrsdosWriter(decode(disk), TrsdosRuleSet.TRSDOS_1_3);
        adder.addFile(name("BIG/DAT"), new Uint8Array(30*3*256).fill(0x42));
        adder.addFile(name("SMALL/DAT"), new Uint8Array(1000).fill(0x43));
        adder.flush();
        adder.overlay.commit();
        const overlay = new SectorOverlay(disk);
        const gat = new Uint8Array(overlay.readSector(GAT_POSITION)?.data ?? []);
        gat[3] = 0xFF;
        gat[FLAW_TABLE_OFFSET + 3] = 0xFF;
        overlay.writeSector(GAT_POSITION, gat);
        overlay.commit();

        const trsdos = decode(disk);
        expect(trsdos.gatPassesStrictCheck).to.equal(true);
        const big = trsdos.getDirectory().files.find(dirEntry => dirEntry.getFilename("/") === "BIG/DAT");
        if (big === undefined) {
            throw new Error("BIG/DAT isn't on the test disk");
        }
        expect([...trsdos.getFileExtents(big)].some(extent => extent.cylinderNumber <= 3 &&
            extent.cylinderNumber*6 + extent.granuleOffset + extent.granuleCount > 3*6)).to.equal(true);

        const writer = new TrsdosWriter(trsdos, TrsdosRuleSet.TRSDOS_1_3);
        for (const dirEntry of writer.getFiles()) {
            if (dirEntry.getFilename("/") === "BIG/DAT") {
                writer.deleteFile(dirEntry);
            }
        }
        const after = writer.flush();
        expect(after.getDirEntries(true).map(dirEntry => dirEntry.getFilename("/"))).to.eql(["SMALL/DAT"]);
        expect(after.gatPassesStrictCheck).to.equal(true);
        const gatInfo = after.getGatInfo();
        if (typeof gatInfo === "string") {
            throw new Error(gatInfo);
        }
        expect(gatInfo.gat[3]).to.equal(0xFF);
        expect(gatInfo.gat[2]).to.equal(0x00);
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
