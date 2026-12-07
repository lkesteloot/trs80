import {describe, expect, it} from "vitest";
import type {SectorPosition} from "./FloppyDisk.js";
import {SectorOverlay} from "./SectorOverlay.js";
import {decodeTrsdos, hashForFilename, type Trsdos, type TrsdosDirEntry} from "./Trsdos.js";
import {checkTrsdos, TrsdosFindingSeverity, trsdosFindingKindSeverity} from "./TrsdosCheck.js";
import {parseTrsdosFilename, type TrsdosFilename} from "./TrsdosFilename.js";
import {
    identifyTrsdosRuleSet, parseTrsdosRuleSet, trsdosRuleSetCliName, TrsdosRuleSet, trsdosRuleSetToString,
} from "./TrsdosRuleSet.js";
import {makeTrsdos23BDataDisk} from "./TrsdosTestDisk.js";
import {evaluateTrsdosWriteGate, TrsdosWriteAccess} from "./TrsdosWriteGate.js";
import {TrsdosWriter} from "./TrsdosWriter.js";

/**
 * Make a bare TRSDOS 2.3B data disk (see "TRSDOS 2.3B" in FLOPPY_FORMATS.md), wrapped in an overlay and
 * decoded, with a writer under the rules that the disk's DOS follows.
 */
function make23BFixture() {
    const disk = makeTrsdos23BDataDisk();
    const overlay = new SectorOverlay(disk);
    const trsdos = decodeTrsdos(overlay);
    if (trsdos === undefined) {
        throw new Error("Test disk didn't decode as TRSDOS");
    }
    return {disk, overlay, trsdos, writer: new TrsdosWriter(trsdos, TrsdosRuleSet.TRSDOS_2_3B)};
}

/**
 * Read a sector, failing the test if it's missing.
 */
function readBytes(volume: { readSector(sectorPosition: SectorPosition): { data: Uint8Array } | undefined },
                   sectorPosition: SectorPosition): Uint8Array {

    const sector = volume.readSector(sectorPosition);
    if (sector === undefined) {
        throw new Error("Missing sector " + sectorPosition.key());
    }
    return sector.data;
}

/**
 * Parse a file name, failing the test if it's bad.
 */
function name(text: string): TrsdosFilename {
    const filename = parseTrsdosFilename(text);
    if (typeof filename === "string") {
        throw new Error(filename);
    }
    return filename;
}

/**
 * Get a file, failing the test if it's missing.
 */
function getFile(source: Trsdos | TrsdosWriter, fileName: string): TrsdosDirEntry {
    const dirEntry = source.findFile(fileName);
    if (dirEntry === undefined) {
        throw new Error("No file " + fileName);
    }
    return dirEntry;
}

/**
 * The 32 bytes of a file's directory entry, and where they are.
 */
function entryOf(trsdos: Trsdos, fileName: string): { bytes: Uint8Array, dec: number, position: SectorPosition, offset: number } {
    const slot = trsdos.getDirectory().slots.find(slot => slot.dirEntry.getFilename("/") === fileName);
    if (slot === undefined) {
        throw new Error("No slot for " + fileName);
    }
    const {sectorPosition, offset} = trsdos.getDirEntryLocation(slot.hitIndex);
    return {
        bytes: readBytes(trsdos.disk, sectorPosition).slice(offset, offset + 32),
        dec: slot.hitIndex,
        position: sectorPosition,
        offset,
    };
}

/**
 * The text of a file name as a directory entry stores it: eight characters, then three.
 */
function rawName(text: string): string {
    const [base, extension] = text.split("/");
    return base.padEnd(8, " ") + (extension ?? "").padEnd(3, " ");
}

/**
 * Bytes that don't repeat in a short period, so that a misplaced sector shows.
 */
function makeContents(size: number): Uint8Array {
    const contents = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
        contents[i] = (i*7 + (i >> 8)*13 + 1) & 0xFF;
    }
    return contents;
}

/**
 * The GAT's bytes 0xC0 through 0xDF, which the writer must leave alone.
 */
function gatTail(volume: { readSector(sectorPosition: SectorPosition): { data: Uint8Array } | undefined },
                 trsdos: Trsdos): Uint8Array {

    return readBytes(volume, trsdos.getGatPosition()).slice(0xC0, 0xE0);
}

/**
 * The findings that mean the disk is damaged or has the wrong layout.
 */
function problems(trsdos: Trsdos): string[] {
    return checkTrsdos(trsdos).findings
        .filter(finding => [TrsdosFindingSeverity.LAYOUT, TrsdosFindingSeverity.DAMAGE]
            .includes(trsdosFindingKindSeverity(finding.kind)))
        .map(finding => finding.message);
}

describe("TrsdosWriter on TRSDOS 2.3B disks", () => {
    it("identifies the disk's rules and allows writing it", () => {
        const {trsdos} = make23BFixture();
        expect(trsdos.dosName.versions.map(v => v.toString())).to.eql(["2.3B"]);
        expect(trsdos.lastSectorIsCounted).to.equal(false);
        expect(identifyTrsdosRuleSet(trsdos).ruleSet).to.equal(TrsdosRuleSet.TRSDOS_2_3B);
        expect(problems(trsdos)).to.eql([]);
        const gate = evaluateTrsdosWriteGate(trsdos);
        expect(gate.blockers).to.eql([]);
        expect(gate.access).to.equal(TrsdosWriteAccess.WRITABLE);
        expect(gate.ruleSet).to.equal(TrsdosRuleSet.TRSDOS_2_3B);
    });

    it("names its rule set and parses the name back", () => {
        expect(trsdosRuleSetToString(TrsdosRuleSet.TRSDOS_2_3B)).to.equal("TRSDOS 2.3B");
        expect(trsdosRuleSetCliName(TrsdosRuleSet.TRSDOS_2_3B)).to.equal("trsdos-2.3b");
        expect(parseTrsdosRuleSet("trsdos-2.3b")).to.equal(TrsdosRuleSet.TRSDOS_2_3B);
        expect(parseTrsdosRuleSet("TRSDOS-2")).to.equal(TrsdosRuleSet.TRSDOS_2);
    });

    it("adds a file with a sector count that leaves out the partial last sector", () => {
        const {overlay, writer} = make23BFixture();
        const contents = makeContents(16744);
        writer.addFile(name("SAMPLE/SRC"), contents);
        const newTrsdos = writer.flush();

        // Bytes 0 to 21 as 2.3B's own COPY writes them: flags 10, bytes 1 and 2 zero, the EOF offset in byte
        // 3 (16744 % 256 = 104), byte 4 zero, the name, blank password hashes, and 65 full sectors.
        const entry = entryOf(newTrsdos, "SAMPLE/SRC");
        const expected = [0x10, 0x00, 0x00, 0x68, 0x00, ...[...rawName("SAMPLE/SRC")].map(c => c.charCodeAt(0)),
            0x96, 0x42, 0x96, 0x42, 0x41, 0x00];
        expect([...entry.bytes.subarray(0, 22)]).to.eql(expected);
        // User files go in entries 2 to 7 of a directory sector.
        expect(entry.dec >> 5).to.be.within(2, 7);
        expect(readBytes(overlay, newTrsdos.getHitPosition())[entry.dec])
            .to.equal(hashForFilename(rawName("SAMPLE/SRC")));

        const dirEntry = getFile(newTrsdos, "SAMPLE/SRC");
        expect(dirEntry.getSize()).to.equal(16744);
        expect(newTrsdos.readFile(dirEntry)).to.eql(contents);
        expect(problems(newTrsdos)).to.eql([]);
    });

    it("adds files that end on a sector boundary and files that are under a sector", () => {
        const {writer} = make23BFixture();
        const exact = makeContents(1024);
        const tiny = makeContents(100);
        writer.addFile(name("EXACT/DAT"), exact);
        writer.addFile(name("TINY/DAT"), tiny);
        const newTrsdos = writer.flush();

        const exactEntry = entryOf(newTrsdos, "EXACT/DAT").bytes;
        expect([exactEntry[3], exactEntry[20], exactEntry[21]]).to.eql([0, 4, 0]);
        const tinyEntry = entryOf(newTrsdos, "TINY/DAT").bytes;
        expect([tinyEntry[3], tinyEntry[20], tinyEntry[21]]).to.eql([100, 0, 0]);
        expect(newTrsdos.readFile(getFile(newTrsdos, "EXACT/DAT"))).to.eql(exact);
        expect(newTrsdos.readFile(getFile(newTrsdos, "TINY/DAT"))).to.eql(tiny);
        expect(getFile(newTrsdos, "TINY/DAT").getSize()).to.equal(100);
        expect(problems(newTrsdos)).to.eql([]);
    });

    it("deletes a file by zeroing its whole entry and its HIT byte, and frees its granules", () => {
        const {disk, overlay, writer} = make23BFixture();
        writer.addFile(name("SAMPLE/SRC"), makeContents(16744));
        const trsdos = writer.flush();
        const sample = entryOf(trsdos, "SAMPLE/SRC");
        const gatPosition = trsdos.getGatPosition();
        const emptyGat = readBytes(disk, gatPosition);
        expect(readBytes(overlay, gatPosition)).to.not.eql(emptyGat);

        const second = new TrsdosWriter(trsdos, TrsdosRuleSet.TRSDOS_2_3B);
        second.deleteFile(getFile(second, "SAMPLE/SRC"));
        const newTrsdos = second.flush();

        expect(newTrsdos.findFile("SAMPLE/SRC")).to.be.undefined;
        const dirSector = readBytes(overlay, sample.position);
        expect([...dirSector.subarray(sample.offset, sample.offset + 32)]).to.eql(new Array(32).fill(0));
        expect(readBytes(overlay, newTrsdos.getHitPosition())[sample.dec]).to.equal(0);
        // Every granule is free again, as on the disk before the file.
        expect(readBytes(overlay, gatPosition).slice(0, 0xC0)).to.eql(emptyGat.slice(0, 0xC0));
        expect(problems(newTrsdos)).to.eql([]);
    });

    it("renames a file, changing only its name and HIT byte", () => {
        const {overlay, writer} = make23BFixture();
        writer.addFile(name("HELLO/BAS"), makeContents(1000));
        const trsdos = writer.flush();
        const hello = entryOf(trsdos, "HELLO/BAS");

        const second = new TrsdosWriter(trsdos, TrsdosRuleSet.TRSDOS_2_3B);
        second.renameFile(getFile(second, "HELLO/BAS"), name("GREET/BAS"));
        const newTrsdos = second.flush();

        const expected = hello.bytes.slice();
        expected.set([...rawName("GREET/BAS")].map(c => c.charCodeAt(0)), 5);
        expect(readBytes(overlay, hello.position).slice(hello.offset, hello.offset + 32)).to.eql(expected);
        expect(readBytes(overlay, newTrsdos.getHitPosition())[hello.dec])
            .to.equal(hashForFilename(rawName("GREET/BAS")));
        expect(newTrsdos.readFile(getFile(newTrsdos, "GREET/BAS")).length).to.equal(1000);
    });

    it("changes a file's attributes without changing its size", () => {
        const {writer} = make23BFixture();
        writer.addFile(name("HELLO/BAS"), makeContents(1000));
        const trsdos = writer.flush();

        const second = new TrsdosWriter(trsdos, TrsdosRuleSet.TRSDOS_2_3B);
        second.setAttributes(getFile(second, "HELLO/BAS"), {invisible: true});
        const newTrsdos = second.flush();

        expect(entryOf(newTrsdos, "HELLO/BAS").bytes[0]).to.equal(0x10 | 0x08);
        expect(getFile(newTrsdos, "HELLO/BAS").getSize()).to.equal(1000);
    });

    it("leaves the GAT's bytes 0xC0 to 0xDF alone", () => {
        const {disk, trsdos, writer} = make23BFixture();
        const original = readBytes(disk, trsdos.getGatPosition()).slice(0xC0, 0xE0);
        expect(original[0]).to.equal(0x24);

        writer.addFile(name("HELLO/BAS"), makeContents(1000));
        const afterAdd = writer.flush();
        expect(gatTail(afterAdd.disk, afterAdd)).to.eql(original);

        const renamer = new TrsdosWriter(afterAdd, TrsdosRuleSet.TRSDOS_2_3B);
        renamer.renameFile(getFile(renamer, "HELLO/BAS"), name("GREET/BAS"));
        const afterRename = renamer.flush();
        expect(gatTail(afterRename.disk, afterRename)).to.eql(original);

        const killer = new TrsdosWriter(afterRename, TrsdosRuleSet.TRSDOS_2_3B);
        killer.deleteFile(getFile(killer, "GREET/BAS"));
        const afterKill = killer.flush();
        expect(gatTail(afterKill.disk, afterKill)).to.eql(original);
    });

    it("pads the AUTO command with spaces, as 2.3B's FORMAT does", () => {
        const {writer} = make23BFixture();
        writer.setDiskInfo({autoCommand: "BASIC"});
        const newTrsdos = writer.flush();
        const gat = readBytes(newTrsdos.disk, newTrsdos.getGatPosition());
        expect(String.fromCharCode(...gat.subarray(0xE0, 0xE5))).to.equal("BASIC");
        expect(gat[0xE5]).to.equal(0x0D);
        expect(gat[0xE6]).to.equal(0x20);
    });
});
