import {describe, expect, it} from "vitest";
import {type FloppyDisk, SectorPosition} from "./FloppyDisk.js";
import {SectorOverlay} from "./SectorOverlay.js";
import {decodeTrsdos, type Trsdos, TrsdosDeletedKind} from "./Trsdos.js";
import {DeletedFileEvidence, DeletedFileStatus, findTrsdosDeletedFiles, isDeletedFileExtractable, type TrsdosDeletedFile} from "./TrsdosDeletedFiles.js";
import {formatTrsdosDataDisk, TrsdosFormatDos} from "./TrsdosFormat.js";
import {parseTrsdosFilename} from "./TrsdosFilename.js";
import {TrsdosRuleSet} from "./TrsdosRuleSet.js";
import {makeTrsdos23TestDisk, type TestDiskOptions, type TestFile, type TestGranule, testUserSlotDec} from "./TrsdosTestDisk.js";
import {TrsdosWriter} from "./TrsdosWriter.js";

/**
 * A disk under an overlay, decoded as TRSDOS.
 */
interface Fixture {
    disk: FloppyDisk;
    overlay: SectorOverlay;
    trsdos: Trsdos;
}

/**
 * Make a test disk, wrap it in an overlay, and decode it as TRSDOS.
 */
function makeFixture(files: TestFile[], options: TestDiskOptions = {}): Fixture {
    const disk = makeTrsdos23TestDisk(files, options);
    const overlay = new SectorOverlay(disk);
    const trsdos = decodeTrsdos(overlay);
    if (trsdos === undefined) {
        throw new Error("Test disk didn't decode as TRSDOS");
    }
    return {disk, overlay, trsdos};
}

/**
 * Decode the overlay again, after something changed it.
 */
function redecode(overlay: SectorOverlay): Trsdos {
    const trsdos = decodeTrsdos(overlay);
    if (trsdos === undefined) {
        throw new Error("Overlay didn't decode as TRSDOS");
    }
    return trsdos;
}

/**
 * Run an operation with a writer that follows some rules, flush it, and return the new file system.
 */
function withWriter(trsdos: Trsdos, ruleSet: TrsdosRuleSet, operation: (writer: TrsdosWriter) => void): Trsdos {
    const writer = new TrsdosWriter(trsdos, ruleSet);
    operation(writer);
    return writer.flush();
}

/**
 * Delete files by name with a writer that follows some rules.
 */
function deleteFiles(trsdos: Trsdos, ruleSet: TrsdosRuleSet, names: string[]): Trsdos {
    return withWriter(trsdos, ruleSet, writer => {
        for (const name of names) {
            const dirEntry = writer.findFile(name);
            if (dirEntry === undefined) {
                throw new Error("No file " + name);
            }
            writer.deleteFile(dirEntry);
        }
    });
}

/**
 * Add a file of some size to a writer's disk.
 */
function addFile(trsdos: Trsdos, ruleSet: TrsdosRuleSet, name: string, size: number): Trsdos {
    const filename = parseTrsdosFilename(name);
    if (typeof filename === "string") {
        throw new Error(filename);
    }
    return withWriter(trsdos, ruleSet, writer => {
        writer.addFile(filename, new Uint8Array(size).fill(0x55));
    });
}

/**
 * Every granule of a 35-cylinder disk except the directory's lump, to mark as used so that only the granules
 * that something frees are available.
 */
function allGranules(): TestGranule[] {
    const granules: TestGranule[] = [];
    for (let lump = 0; lump < 35; lump++) {
        if (lump !== 17) {
            granules.push({lump, granule: 0}, {lump, granule: 1});
        }
    }
    return granules;
}

/**
 * The second granule of every lump but the directory's, to mark as used so that a new file of more than one
 * granule is split into one extent per granule.
 */
function scatteredGranules(): TestGranule[] {
    const granules: TestGranule[] = [{lump: 0, granule: 1}];
    for (let lump = 1; lump < 35; lump++) {
        if (lump !== 17) {
            granules.push({lump, granule: 1});
        }
    }
    return granules;
}

/**
 * Change the bytes of a directory entry on the overlay.
 */
function patchEntry(overlay: SectorOverlay, trsdos: Trsdos, hitIndex: number,
                    patch: (bytes: Uint8Array) => void): void {

    const {sectorPosition, offset} = trsdos.getDirEntryLocation(hitIndex);
    const bytes = readBytes(overlay, sectorPosition).slice();
    patch(bytes.subarray(offset, offset + trsdos.dirEntryLength));
    overlay.writeSector(sectorPosition, bytes);
}

/**
 * Change a sector on the overlay.
 */
function patchSector(overlay: SectorOverlay, position: SectorPosition, patch: (bytes: Uint8Array) => void): void {
    const bytes = readBytes(overlay, position).slice();
    patch(bytes);
    overlay.writeSector(position, bytes);
}

/**
 * Read a sector's data, failing the test if it's missing.
 */
function readBytes(overlay: SectorOverlay, position: SectorPosition): Uint8Array {
    const sector = overlay.readSector(position);
    if (sector === undefined) {
        throw new Error("Missing sector " + position.key());
    }
    return sector.data;
}

/**
 * The names of the deleted files that were found, in order.
 */
function names(files: TrsdosDeletedFile[]): string[] {
    return files.map(file => file.dirEntry.getFilename("/"));
}

/**
 * Find a deleted file by name, failing the test if it's missing.
 */
function getDeleted(trsdos: Trsdos, name: string): TrsdosDeletedFile {
    const file = findTrsdosDeletedFiles(trsdos).files.find(file => file.dirEntry.getFilename("/") === name);
    if (file === undefined) {
        throw new Error("No deleted file " + name);
    }
    return file;
}

const HELLO: TestFile = {name: "HELLO/BAS", extents: [{lump: 3, granuleOffset: 0, granuleCount: 2}], size: 1000};
const WORLD: TestFile = {
    name: "WORLD/TXT",
    extents: [{lump: 12, granuleOffset: 0, granuleCount: 1}, {lump: 14, granuleOffset: 1, granuleCount: 1}],
};

describe("findTrsdosDeletedFiles", () => {
    it("finds a file killed under LDOS rules, which reads back as it was", () => {
        const {overlay, trsdos} = makeFixture([HELLO, WORLD]);
        const helloBytes = trsdos.readFile(trsdos.findFile("HELLO/BAS") as never);
        const worldBytes = trsdos.readFile(trsdos.findFile("WORLD/TXT") as never);
        const liveNames = trsdos.getDirEntries(true).map(d => d.getFilename("/"));
        const killed = deleteFiles(trsdos, TrsdosRuleSet.LDOS_5, ["HELLO/BAS"]);
        expect(redecode(overlay)).not.to.be.undefined;

        const {files, note} = findTrsdosDeletedFiles(killed);
        expect(note).to.be.undefined;
        expect(names(files)).to.eql(["HELLO/BAS"]);
        expect(files[0].kind).to.eql(TrsdosDeletedKind.KILLED);
        expect(files[0].status).to.eql(DeletedFileStatus.RECOVERABLE);
        expect(files[0].hitIndex).to.eql(testUserSlotDec(0));
        expect(killed.readFile(files[0].dirEntry)).to.eql(helloBytes);
        expect(killed.readFile(killed.findFile("WORLD/TXT") as never)).to.eql(worldBytes);
        expect(killed.getDirEntries(true).map(d => d.getFilename("/")))
            .to.eql(liveNames.filter(name => name !== "HELLO/BAS"));
    });

    it("never lists a never-used slot", () => {
        const {trsdos} = makeFixture([HELLO]);
        expect(findTrsdosDeletedFiles(trsdos).files).to.eql([]);
    });

    it("says that TRSDOS 2.x zeroes killed entries, which is probably why none were found", () => {
        const {trsdos} = makeFixture([HELLO, WORLD]);
        const killed = deleteFiles(trsdos, TrsdosRuleSet.TRSDOS_2, ["HELLO/BAS"]);
        const {files, note} = findTrsdosDeletedFiles(killed);
        expect(files).to.eql([]);
        expect(note).to.eql(`${killed.nameAndVersion}'s KILL zeroes the directory entries of killed files, which is probably why none were found`);
    });

    it("says a file is overwritten, or partly overwritten, when live files hold its granules", () => {
        // The killed file's slot is the second one, so that a new file takes the first slot, not its slot.
        // Only the freed granules are free, so a new file lands on them. Each case needs its own disk,
        // since the writer changes the overlay.
        const makeKilled = () => {
            const pad: TestFile = {name: "PAD/DAT", extents: [{lump: 20, granuleOffset: 0, granuleCount: 1}]};
            // HELLO's size is under one granule, so use a file that fills its two.
            const full: TestFile = {name: "HELLO/BAS", extents: HELLO.extents};
            const {overlay, trsdos} = makeFixture([pad, full, WORLD], {gatUsed: allGranules()});
            const killed = deleteFiles(trsdos, TrsdosRuleSet.LDOS_5, ["PAD/DAT", "HELLO/BAS"]);
            // Take PAD's granule back out of the free ones.
            patchSector(overlay, killed.getGatPosition(), bytes => {
                bytes[20] |= 0x01;
            });
            return redecode(overlay);
        };

        const both = addFile(makeKilled(), TrsdosRuleSet.LDOS_5, "NEW/DAT", 2*1280);
        const bothResult = getDeleted(both, "HELLO/BAS");
        expect(bothResult.status).to.eql(DeletedFileStatus.OVERWRITTEN);
        expect(bothResult.overwrittenBy.map(d => d.getFilename("/"))).to.eql(["NEW/DAT"]);

        const one = addFile(makeKilled(), TrsdosRuleSet.LDOS_5, "NEW/DAT", 1280);
        const oneResult = getDeleted(one, "HELLO/BAS");
        expect(oneResult.status).to.eql(DeletedFileStatus.PARTLY_OVERWRITTEN);
        expect(oneResult.overwrittenBy.map(d => d.getFilename("/"))).to.eql(["NEW/DAT"]);
    });

    it("says a file is doubtful when the GAT marks its granules used with no owner", () => {
        const {overlay, trsdos} = makeFixture([HELLO, WORLD]);
        const killed = deleteFiles(trsdos, TrsdosRuleSet.LDOS_5, ["HELLO/BAS"]);
        patchSector(overlay, killed.getGatPosition(), bytes => {
            bytes[3] |= 0x01;
        });

        const result = getDeleted(redecode(overlay), "HELLO/BAS");
        expect(result.status).to.eql(DeletedFileStatus.DOUBTFUL);
        expect(result.overwrittenBy).to.eql([]);
    });

    it("reports a conflict between deleted files that claim the same granule", () => {
        const a: TestFile = {name: "A/DAT", extents: [{lump: 3, granuleOffset: 0, granuleCount: 2}]};
        const b: TestFile = {name: "B/DAT", extents: [{lump: 3, granuleOffset: 1, granuleCount: 2}]};
        const {trsdos} = makeFixture([a, b, WORLD]);
        const killed = deleteFiles(trsdos, TrsdosRuleSet.LDOS_5, ["A/DAT", "B/DAT"]);

        const {files} = findTrsdosDeletedFiles(killed);
        expect(names(files)).to.eql(["A/DAT", "B/DAT"]);
        expect(files.map(file => file.status)).to.eql([DeletedFileStatus.CONFLICT, DeletedFileStatus.CONFLICT]);
        expect(files[0].conflictsWith).to.eql([files[1].dirEntry]);
        expect(files[1].conflictsWith).to.eql([files[0].dirEntry]);
    });

    it("reassembles a killed file with extended entries, and reports a broken chain", () => {
        // Every lump's second granule is used, so the new file gets five extents: a primary entry and an
        // extended one, as LDOS writes them.
        const {overlay, trsdos} = makeFixture([HELLO, WORLD], {gatUsed: scatteredGranules()});
        const bigBytes = new Uint8Array(5*1280 - 100).map((_, i) => (i*7) & 0xFF);
        const filename = parseTrsdosFilename("BIG/DAT");
        if (typeof filename === "string") {
            throw new Error(filename);
        }
        const withBig = withWriter(trsdos, TrsdosRuleSet.LDOS_5, writer => writer.addFile(filename, bigBytes));
        const bigSlots = withBig.getDirectory().slots.filter(slot => slot.dirEntry.getFilename("/") === "BIG/DAT" ||
            slot.dirEntry.isExtendedEntry());
        expect(bigSlots.length).to.eql(2);
        const killed = deleteFiles(withBig, TrsdosRuleSet.LDOS_5, ["BIG/DAT"]);

        const {files} = findTrsdosDeletedFiles(killed);
        expect(names(files)).to.eql(["BIG/DAT"]);
        expect(files[0].status).to.eql(DeletedFileStatus.RECOVERABLE);
        expect([...killed.getFileExtents(files[0].dirEntry)].length).to.eql(5);
        const contents = killed.readFileWithDamage(files[0].dirEntry);
        expect(contents.binary).to.eql(bigBytes);
        expect(contents.damage.directoryErrors).to.eql([]);

        // A live file takes the extended entry's slot (a copy of WORLD's entry and HIT byte).
        const fxdeDec = bigSlots[1].hitIndex;
        const worldDec = testUserSlotDec(1);
        const worldBytes = new Uint8Array(32);
        patchEntry(overlay, killed, worldDec, bytes => worldBytes.set(bytes));
        patchEntry(overlay, killed, fxdeDec, bytes => bytes.set(worldBytes));
        const hit = killed.getHitPosition();
        patchSector(overlay, hit, bytes => {
            bytes[fxdeDec] = bytes[worldDec];
        });

        const broken = getDeleted(redecode(overlay), "BIG/DAT");
        expect(broken.dirEntry.nextDirEntry).to.be.undefined;
        const brokenContents = redecode(overlay).readFileWithDamage(broken.dirEntry);
        expect(brokenContents.damage.directoryErrors).to.contain("missing extended directory entry");
    });

    it("finds an entry whose byte 0 is 00, and says its attributes are unknown", () => {
        const hidden: TestFile = {...HELLO, invisible: true};
        const {overlay, trsdos} = makeFixture([hidden, WORLD]);
        const killed = deleteFiles(trsdos, TrsdosRuleSet.LDOS_5, ["HELLO/BAS"]);
        const known = getDeleted(killed, "HELLO/BAS");
        expect(known.attributesUnknown).to.eql(false);
        expect(known.dirEntry.storedByte0).to.eql(0x08);
        expect(known.dirEntry.isHidden()).to.eql(true);

        patchEntry(overlay, killed, testUserSlotDec(0), bytes => {
            bytes[0] = 0x00;
        });
        const lost = getDeleted(redecode(overlay), "HELLO/BAS");
        expect(lost.attributesUnknown).to.eql(true);
        expect(lost.dirEntry.storedByte0).to.eql(0);
        expect(lost.dirEntry.isActive()).to.eql(true);
        expect(lost.status).to.eql(DeletedFileStatus.RECOVERABLE);
    });

    it("lists an unreachable entry, unless it duplicates a live file's extents", () => {
        const dup: TestFile = {name: "DUP/TXT", extents: WORLD.extents};
        const {overlay, trsdos} = makeFixture([HELLO, WORLD]);
        patchSector(overlay, trsdos.getHitPosition(), bytes => {
            bytes[testUserSlotDec(1)] = 0;
        });
        const unreachable = findTrsdosDeletedFiles(redecode(overlay)).files;
        expect(names(unreachable)).to.eql(["WORLD/TXT"]);
        expect(unreachable[0].kind).to.eql(TrsdosDeletedKind.UNREACHABLE);

        const withDup = makeFixture([HELLO, WORLD, dup]);
        patchSector(withDup.overlay, withDup.trsdos.getHitPosition(), bytes => {
            bytes[testUserSlotDec(1)] = 0;
        });
        expect(findTrsdosDeletedFiles(redecode(withDup.overlay)).files).to.eql([]);
    });

    it("counts a locked-out granule as overwritten, with no file to blame", () => {
        // An LDOS disk: under TRSDOS 2.x's rules a lockout bit on a granule the GAT calls free doesn't count.
        const {overlay, trsdos} = makeFixture([HELLO, WORLD], {dosVersion: 0x51});
        const killed = deleteFiles(trsdos, TrsdosRuleSet.LDOS_5, ["WORLD/TXT"]);
        // The lockout table has a byte for each cylinder: FFh locks it out, FCh doesn't. WORLD has a granule
        // in each of lumps 12 and 14.
        const lock = (lump12: number, lump14: number): void => {
            patchSector(overlay, killed.getGatPosition(), bytes => {
                bytes[0x60 + 12] = lump12;
                bytes[0x60 + 14] = lump14;
            });
        };

        lock(0xFC, 0xFC);
        const clean = getDeleted(redecode(overlay), "WORLD/TXT");
        expect(clean.lockedOut).to.eql(false);
        expect(clean.status).to.eql(DeletedFileStatus.RECOVERABLE);

        lock(0xFF, 0xFC);
        const partly = getDeleted(redecode(overlay), "WORLD/TXT");
        expect(partly.status).to.eql(DeletedFileStatus.PARTLY_OVERWRITTEN);
        expect(partly.lockedOut).to.eql(true);
        expect(partly.overwrittenBy).to.eql([]);

        lock(0xFF, 0xFF);
        const all = getDeleted(redecode(overlay), "WORLD/TXT");
        expect(all.status).to.eql(DeletedFileStatus.OVERWRITTEN);
        expect(all.lockedOut).to.eql(true);
    });

    it("flags a size of 0 with extents as unknown, without changing the status", () => {
        const {overlay, trsdos} = makeFixture([HELLO, WORLD]);
        const killed = deleteFiles(trsdos, TrsdosRuleSet.LDOS_5, ["HELLO/BAS"]);
        expect(getDeleted(killed, "HELLO/BAS").sizeUnknown).to.eql(false);

        // The size is the EOF offset (byte 3) and the record count (bytes 20 and 21).
        patchEntry(overlay, killed, testUserSlotDec(0), bytes => {
            bytes[3] = 0;
            bytes[19] = 0;
            bytes[20] = 0;
            bytes[21] = 0;
        });
        const result = getDeleted(redecode(overlay), "HELLO/BAS");
        expect(result.dirEntry.getSize()).to.eql(0);
        expect(result.sizeUnknown).to.eql(true);
        expect(result.status).to.eql(DeletedFileStatus.RECOVERABLE);
    });

    it("takes a killed TRSDOS 1.3 entry whose bit 7 is set", () => {
        const formatted = formatTrsdosDataDisk({dos: TrsdosFormatDos.TRSDOS_1_3, cylinders: 40, sides: 1});
        if (typeof formatted === "string") {
            throw new Error(formatted);
        }
        const overlay = new SectorOverlay(formatted);
        const trsdos = decodeTrsdos(overlay);
        if (trsdos === undefined) {
            throw new Error("Didn't decode as TRSDOS");
        }
        const filename = parseTrsdosFilename("GONE/DAT");
        if (typeof filename === "string") {
            throw new Error(filename);
        }
        const withFile = withWriter(trsdos, TrsdosRuleSet.TRSDOS_1_3,
            writer => writer.addFile(filename, new Uint8Array(500).fill(0x55)));
        // A TRSDOS 1.3 KILL patched to clear only bit 4 leaves the entry as it was, and frees the HIT
        // slot and the granules. Do the same by hand, leaving the GAT's bits set so that the file is doubtful.
        const dec = withFile.getDirectory().slots.find(slot => slot.dirEntry.getFilename("/") === "GONE/DAT")?.hitIndex;
        if (dec === undefined) {
            throw new Error("No file");
        }
        patchEntry(overlay, withFile, dec, bytes => {
            bytes[0] &= ~0x10;
        });
        patchSector(overlay, withFile.getHitPosition(), bytes => {
            bytes[dec] = 0;
        });
        const killed = redecode(overlay);
        const plain = findTrsdosDeletedFiles(killed).files;
        expect(names(plain)).to.eql(["GONE/DAT"]);

        const hitIndex = plain[0].hitIndex;
        patchEntry(overlay, killed, hitIndex, bytes => {
            bytes[0] |= 0x80;
        });
        const withBit7 = findTrsdosDeletedFiles(redecode(overlay)).files;
        expect(names(withBit7)).to.eql(["GONE/DAT"]);
        expect(withBit7[0].status).to.eql(DeletedFileStatus.DOUBTFUL);
    });
});

describe("isDeletedFileExtractable", () => {
    /**
     * A deleted file with only the fields that matter here.
     */
    function fileWith(status: DeletedFileStatus, sizeUnknown: boolean): TrsdosDeletedFile {
        return {status, sizeUnknown} as TrsdosDeletedFile;
    }

    it("takes recoverable and doubtful files that are whole, undamaged, and of known size", () => {
        const expected = new Map<DeletedFileStatus, boolean>([
            [DeletedFileStatus.RECOVERABLE, true],
            [DeletedFileStatus.DOUBTFUL, true],
            [DeletedFileStatus.CONFLICT, false],
            [DeletedFileStatus.PARTLY_OVERWRITTEN, false],
            [DeletedFileStatus.OVERWRITTEN, false],
        ]);
        for (const [status, extractable] of expected) {
            expect(isDeletedFileExtractable(fileWith(status, false), false)).to.eql(extractable);
            expect(isDeletedFileExtractable(fileWith(status, false), true)).to.eql(false);
            expect(isDeletedFileExtractable(fileWith(status, true), false)).to.eql(false);
            expect(isDeletedFileExtractable(fileWith(status, true), true)).to.eql(false);
        }
    });
});

/**
 * Make a CMD program of load blocks of 200 bytes each holding some size of data, then a transfer address.
 */
function makeCmd(size: number, seed = 1): Uint8Array {
    const data = new Uint8Array(size).map((_, i) => 1 + ((i*7 + seed*31 + (i >> 4)) % 250));
    const bytes: number[] = [];
    for (let start = 0; start < size; start += 200) {
        const block = data.subarray(start, start + 200);
        const address = 0x5000 + start;
        bytes.push(0x01, block.length + 2, address & 0xFF, address >> 8, ... block);
    }
    bytes.push(0x02, 0x02, 0x00, 0x50);
    return new Uint8Array(bytes);
}

/**
 * A sector of FORMAT's fill.
 */
function formatFill(): Uint8Array {
    const sector = new Uint8Array(256).fill(0xE5);
    sector.set(Array.from("(c) 1980 Tandy  ", c => c.charCodeAt(0)), 240);
    return sector;
}

describe("findTrsdosDeletedFiles with content checks", () => {
    // A CMD program in 10 sectors, the 2 granules of lump 3.
    const cmdBytes = makeCmd(2300);
    const PROG: TestFile = {
        name: "PROG/CMD", extents: [{lump: 3, granuleOffset: 0, granuleCount: 2}], size: cmdBytes.length,
        contents: cmdBytes,
    };

    it("takes a killed CMD file that checks out as recoverable by content", () => {
        const {trsdos} = makeFixture([PROG, WORLD]);
        const killed = deleteFiles(trsdos, TrsdosRuleSet.LDOS_5, ["PROG/CMD"]);
        const file = getDeleted(killed, "PROG/CMD");
        expect(file.status).to.eql(DeletedFileStatus.RECOVERABLE);
        expect(file.evidence).to.eql(DeletedFileEvidence.CONTENT);
        expect(file.contentNote).to.eql("CMD checked");
        expect(file.overwrittenSectors).to.eql([]);
        expect(file.contents.binary).to.eql(cmdBytes);
        expect(file.contents.damage.isDamaged()).to.be.false;
        expect(isDeletedFileExtractable(file, file.contents.damage.hasReadProblems())).to.be.true;
    });

    it("leaves a data file's verdict to allocation", () => {
        const {trsdos} = makeFixture([HELLO]);
        const file = getDeleted(deleteFiles(trsdos, TrsdosRuleSet.LDOS_5, ["HELLO/BAS"]), "HELLO/BAS");
        expect(file.status).to.eql(DeletedFileStatus.RECOVERABLE);
        expect(file.evidence).to.eql(DeletedFileEvidence.ALLOCATION);
        expect(file.contentNote).to.be.undefined;
    });

    it("finds a sector of fill in a CMD file, and zero-fills it in the contents", () => {
        const {overlay, trsdos} = makeFixture([PROG, WORLD]);
        const killed = deleteFiles(trsdos, TrsdosRuleSet.LDOS_5, ["PROG/CMD"]);
        const sectors = killed.getFileSectorPositions(getDeleted(killed, "PROG/CMD").dirEntry);
        patchSector(overlay, sectors[4], bytes => bytes.set(formatFill()));

        const file = getDeleted(redecode(overlay), "PROG/CMD");
        expect(file.status).to.eql(DeletedFileStatus.PARTLY_OVERWRITTEN);
        expect(file.evidence).to.eql(DeletedFileEvidence.CONTENT);
        expect(file.contentNote).to.eql("sector 5 holds FORMAT's fill");
        expect(file.overwrittenSectors.map(position => position.key())).to.eql([sectors[4].key()]);
        expect(file.contents.binary.subarray(4*256, 5*256)).to.eql(new Uint8Array(256));
        expect(file.contents.binary.subarray(0, 4*256)).to.eql(cmdBytes.subarray(0, 4*256));
        expect(file.contents.binary.subarray(5*256)).to.eql(cmdBytes.subarray(5*256));
        expect(file.contents.damage.overwrittenSectors.length).to.eql(1);
        expect(file.contents.damage.toString()).to.eql("1 overwritten sector");
        // Damage from the overwrite doesn't count as damage from reading, and the verdict keeps it from extraction.
        expect(file.contents.damage.hasReadProblems()).to.be.false;
        expect(isDeletedFileExtractable(file, file.contents.damage.hasReadProblems())).to.be.false;
    });

    it("says a file whose every sector is fill is overwritten", () => {
        const {overlay, trsdos} = makeFixture([PROG, WORLD]);
        const killed = deleteFiles(trsdos, TrsdosRuleSet.LDOS_5, ["PROG/CMD"]);
        for (const position of killed.getFileSectorPositions(getDeleted(killed, "PROG/CMD").dirEntry)) {
            patchSector(overlay, position, bytes => bytes.set(formatFill()));
        }
        const file = getDeleted(redecode(overlay), "PROG/CMD");
        expect(file.status).to.eql(DeletedFileStatus.OVERWRITTEN);
        expect(file.evidence).to.eql(DeletedFileEvidence.CONTENT);
        expect(file.contents.binary.every(byte => byte === 0)).to.be.true;
    });

    it("fails a CMD file that breaks without fill, with nothing to zero", () => {
        const {overlay, trsdos} = makeFixture([PROG, WORLD]);
        const killed = deleteFiles(trsdos, TrsdosRuleSet.LDOS_5, ["PROG/CMD"]);
        const sectors = killed.getFileSectorPositions(getDeleted(killed, "PROG/CMD").dirEntry);
        patchSector(overlay, sectors[3], bytes => bytes.fill(0xF5));
        const file = getDeleted(redecode(overlay), "PROG/CMD");
        expect(file.status).to.eql(DeletedFileStatus.PARTLY_OVERWRITTEN);
        expect(file.evidence).to.eql(DeletedFileEvidence.CONTENT);
        expect(file.overwrittenSectors).to.eql([]);
        expect(file.contents.damage.isDamaged()).to.be.false;
    });

    it("zero-fills the sectors of a granule that a live file owns, and skips the content check", () => {
        const makeKilled = () => {
            const pad: TestFile = {name: "PAD/DAT", extents: [{lump: 20, granuleOffset: 0, granuleCount: 1}]};
            const {overlay, trsdos} = makeFixture([pad, PROG, WORLD], {gatUsed: allGranules()});
            const killed = deleteFiles(trsdos, TrsdosRuleSet.LDOS_5, ["PAD/DAT", "PROG/CMD"]);
            patchSector(overlay, killed.getGatPosition(), bytes => {
                bytes[20] |= 0x01;
            });
            return redecode(overlay);
        };
        const withNew = addFile(makeKilled(), TrsdosRuleSet.LDOS_5, "NEW/DAT", 1280);
        const file = getDeleted(withNew, "PROG/CMD");
        expect(file.status).to.eql(DeletedFileStatus.PARTLY_OVERWRITTEN);
        expect(file.evidence).to.eql(DeletedFileEvidence.ALLOCATION);
        expect(file.contentNote).to.be.undefined;
        expect(file.overwrittenBy.map(d => d.getFilename("/"))).to.eql(["NEW/DAT"]);
        expect(file.overwrittenSectors.length).to.eql(5);
        const zeroedRuns = [0, 1].map(granule => file.contents.binary.subarray(granule*1280, (granule + 1)*1280)
            .every(byte => byte === 0));
        expect(zeroedRuns.filter(zeroed => zeroed).length).to.eql(1);
        expect(file.contents.damage.overwrittenSectors.length).to.eql(5);
    });

    it("settles a conflict between two deleted files by their content", () => {
        // B comes first, so that A's data is written over the shared granule: A holds a whole CMD program, and the
        // start of B is the tail of A's, which isn't a program.
        const b: TestFile = {name: "B/CMD", extents: [{lump: 3, granuleOffset: 1, granuleCount: 2}]};
        const {trsdos} = makeFixture([b, PROG, WORLD]);
        const killed = deleteFiles(trsdos, TrsdosRuleSet.LDOS_5, ["PROG/CMD", "B/CMD"]);
        const prog = getDeleted(killed, "PROG/CMD");
        const second = getDeleted(killed, "B/CMD");
        expect(prog.status).to.eql(DeletedFileStatus.RECOVERABLE);
        expect(prog.evidence).to.eql(DeletedFileEvidence.CONTENT);
        expect(second.status).to.eql(DeletedFileStatus.PARTLY_OVERWRITTEN);
        expect(second.evidence).to.eql(DeletedFileEvidence.CONTENT);
        // The shared granules aren't called overwritten sectors, since their data may be the file's own.
        expect(second.overwrittenSectors).to.eql([]);
    });

    it("says a data file that shares granules with a good CMD file doesn't hold them", () => {
        const b: TestFile = {name: "B/DAT", extents: [{lump: 3, granuleOffset: 1, granuleCount: 2}]};
        const {trsdos} = makeFixture([b, PROG, WORLD]);
        const killed = deleteFiles(trsdos, TrsdosRuleSet.LDOS_5, ["PROG/CMD", "B/DAT"]);
        expect(getDeleted(killed, "PROG/CMD").status).to.eql(DeletedFileStatus.RECOVERABLE);
        const second = getDeleted(killed, "B/DAT");
        expect(second.status).to.eql(DeletedFileStatus.PARTLY_OVERWRITTEN);
        expect(second.contentNote).to.eql("PROG.CMD holds the shared granules");
    });

    it("leaves a conflict between two data files as it is", () => {
        const a: TestFile = {name: "A/DAT", extents: [{lump: 3, granuleOffset: 0, granuleCount: 2}]};
        const b: TestFile = {name: "B/DAT", extents: [{lump: 3, granuleOffset: 1, granuleCount: 2}]};
        const {trsdos} = makeFixture([a, b, WORLD]);
        const killed = deleteFiles(trsdos, TrsdosRuleSet.LDOS_5, ["A/DAT", "B/DAT"]);
        for (const name of ["A/DAT", "B/DAT"]) {
            const file = getDeleted(killed, name);
            expect(file.status).to.eql(DeletedFileStatus.CONFLICT);
            expect(file.evidence).to.eql(DeletedFileEvidence.ALLOCATION);
        }
    });
});
