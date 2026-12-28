import {describe, expect, it} from "vitest";
import {removeDmkId} from "./DmkTestArtifacts.js";
import {decodeDmkFloppyDisk, type DmkFloppyDisk} from "./DmkFloppyDisk.js";
import {SectorData, SectorPosition} from "./FloppyDisk.js";
import {SectorOverlay} from "./SectorOverlay.js";
import {decodeTrsdos, type Trsdos, TrsdosVersion} from "./Trsdos.js";
import {parseTrsdosFilename} from "./TrsdosFilename.js";
import {formatTrsdosDataDisk, TrsdosFormatDos} from "./TrsdosFormat.js";
import {TrsdosRuleSet} from "./TrsdosRuleSet.js";
import {evaluateTrsdosWriteGate, TrsdosWriteAccess, TrsdosWriteBlockerKind} from "./TrsdosWriteGate.js";
import {TrsdosWriter} from "./TrsdosWriter.js";

// Tests of a directory whose HIT or GAT sector is lost, or whose GAT sector has a garbled name and date, while its
// entries are fine. Raw reads of old disks have all three.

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
 * A TRSDOS 2.3 data disk with the files, or only the first few of them.
 */
function makeDisk(fileCount = FILENAMES.length): DmkFloppyDisk {
    const disk = formatTrsdosDataDisk({dos: TrsdosFormatDos.TRSDOS_2_3, cylinders: 35, sides: 1,
        date: new Date(1983, 4, 17)});
    if (typeof disk === "string") {
        throw new Error(disk);
    }
    addFiles(disk, TrsdosRuleSet.TRSDOS_2, FILENAMES.slice(0, fileCount));
    return disk;
}

/**
 * The names of this many files, sorted.
 */
function makeFilenames(fileCount: number): string[] {
    return Array.from({length: fileCount}, (_, i) => `FILE${String.fromCharCode(0x41 + i)}/DAT`);
}

/**
 * A TRSDOS 1.3 data disk with this many files. Its directory has no DIR/SYS.
 */
function makeTrsdos13Disk(fileCount: number): DmkFloppyDisk {
    const disk = formatTrsdosDataDisk({dos: TrsdosFormatDos.TRSDOS_1_3, cylinders: 40, sides: 1,
        date: new Date(1983, 4, 17)});
    if (typeof disk === "string") {
        throw new Error(disk);
    }
    addFiles(disk, TrsdosRuleSet.TRSDOS_1_3, makeFilenames(fileCount));
    return disk;
}

/**
 * Add files to a disk. Their data is no text, so that it can't pass for the name and date of a GAT.
 */
function addFiles(disk: DmkFloppyDisk, ruleSet: TrsdosRuleSet, filenames: string[]): void {
    const overlay = new SectorOverlay(disk);
    const trsdos = decodeTrsdos(overlay);
    if (trsdos === undefined) {
        throw new Error("The test disk doesn't decode");
    }
    const writer = new TrsdosWriter(trsdos, ruleSet);
    for (const text of filenames) {
        const filename = parseTrsdosFilename(text);
        if (typeof filename === "string") {
            throw new Error(filename);
        }
        writer.addFile(filename, new Uint8Array(300).fill(0xC9));
    }
    writer.flush();
    overlay.commit();
}

/**
 * The disk with garbage where the GAT has the disk's name and date, and the CRC it had before.
 */
function garbleGatText(disk: DmkFloppyDisk): DmkFloppyDisk {
    const position = decode(disk).getGatPosition();
    const track = disk.tracks.find(track => track.trackPosition.equals(position.trackPosition));
    const sector = track?.sectors.find(sector => sector.getSectorNumber() === position.sectorNumber);
    if (track === undefined || sector?.dataIndex === undefined) {
        throw new Error("No GAT sector");
    }
    const binary = disk.binary.slice();
    const stride = sector.getByteStride();
    for (let i = 0xD0; i < 0xE0; i++) {
        binary.fill(0xC1, track.offset + sector.offset + (sector.dataIndex + i)*stride,
            track.offset + sector.offset + (sector.dataIndex + i + 1)*stride);
    }
    const garbled = decodeDmkFloppyDisk(binary, {requireBootTrack: false});
    if (garbled === undefined) {
        throw new Error("The garbled image doesn't decode");
    }
    return garbled;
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

    it("is read when the GAT sector is lost", () => {
        const disk = makeDisk();
        const trsdos = decode(removeDmkId(disk, decode(disk).getGatPosition()));
        expect(trsdos.gatTextIgnored).to.equal(true);
        expect(filenames(trsdos)).to.eql(FILENAMES);
        const gate = evaluateTrsdosWriteGate(trsdos);
        expect(gate.access).to.equal(TrsdosWriteAccess.READ_ONLY);
        expect(gate.blockers.map(blocker => blocker.message)).to.include(
            "The GAT can't be read (Can't read GAT sector), so the granules can't be checked.");
    });

    it("isn't guessed at when the GAT sector is lost and too few entries vouch for it", () => {
        const disk = makeDisk(1);
        expect(decodeTrsdos(removeDmkId(disk, decode(disk).getGatPosition()))).to.equal(undefined);
    });

    it("is read when the GAT's name and date are garbage", () => {
        const trsdos = decode(garbleGatText(makeDisk()));
        expect(trsdos.gatTextIgnored).to.equal(true);
        expect(filenames(trsdos)).to.eql(FILENAMES);
        expect(evaluateTrsdosWriteGate(trsdos).access).to.equal(TrsdosWriteAccess.READ_ONLY);
    });

    it("is read-only when the GAT's name and date are garbage, even if its CRC is good", () => {
        const disk = garbleGatText(makeDisk());
        const position = decode(disk).getGatPosition();
        const sector = disk.readSector(position)!;
        expect(sector.crcError).to.equal(true);
        const goodSector = new SectorData(sector.data, position, sector.density);
        goodSector.deleted = sector.deleted;
        disk.writeSector(position, goodSector);
        expect(disk.readSector(position)!.crcError).to.equal(false);

        const gate = evaluateTrsdosWriteGate(decode(disk));
        expect(gate.access).to.equal(TrsdosWriteAccess.READ_ONLY);
        expect(gate.blockers.map(blocker => blocker.kind)).to.eql([TrsdosWriteBlockerKind.LAYOUT_DOUBT]);
    });

    it("isn't guessed at when too few entries vouch for it", () => {
        expect(decodeTrsdos(garbleGatText(makeDisk(1)))).to.equal(undefined);
    });

    it("is read when a TRSDOS 1.3 GAT is garbage, though there's no DIR/SYS to vouch for it", () => {
        const trsdos = decode(garbleGatText(makeTrsdos13Disk(8)));
        expect(trsdos.version).to.equal(TrsdosVersion.V1_3);
        expect(trsdos.gatTextIgnored).to.equal(true);
        expect(filenames(trsdos)).to.eql(makeFilenames(8));
        expect(evaluateTrsdosWriteGate(trsdos).access).to.equal(TrsdosWriteAccess.READ_ONLY);
    });

    it("isn't guessed at when there's no DIR/SYS and too few entries vouch for it", () => {
        expect(decodeTrsdos(garbleGatText(makeTrsdos13Disk(7)))).to.equal(undefined);
    });

    it("needs neither on an undamaged disk", () => {
        const trsdos = decode(makeDisk());
        expect(trsdos.hitIgnored).to.equal(false);
        expect(trsdos.gatTextIgnored).to.equal(false);
    });
});
