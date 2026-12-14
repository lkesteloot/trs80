import {describe, expect, it} from "vitest";
import {type FloppyDisk, SectorPosition, TrackPosition} from "./FloppyDisk.js";
import {SectorOverlay} from "./SectorOverlay.js";
import {decodeTrsdos, type Trsdos} from "./Trsdos.js";
import {
    DeletedFileStatus, findTrsdosDeletedFiles, type TrsdosDeletedFile, whyDeletedFileCantBeRestored,
} from "./TrsdosDeletedFiles.js";
import {parseTrsdosFilename} from "./TrsdosFilename.js";
import {TrsdosRuleSet} from "./TrsdosRuleSet.js";
import {makeTrsdos23TestDisk, type TestDiskOptions, type TestFile, type TestGranule, testUserSlotDec} from "./TrsdosTestDisk.js";
import {TrsdosWriteError, TrsdosWriter} from "./TrsdosWriter.js";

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
 * Every sector of the 35-cylinder test disk as the overlay shows it, for comparing a whole image.
 */
function snapshot(overlay: SectorOverlay): (number[] | null)[] {
    const sectors: (number[] | null)[] = [];
    for (let cylinder = 0; cylinder < 35; cylinder++) {
        for (let sector = 0; sector < 12; sector++) {
            const data = overlay.readSector(new SectorPosition(new TrackPosition(cylinder, 0), sector))?.data;
            sectors.push(data === undefined ? null : [...data]);
        }
    }
    return sectors;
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
 * Delete files by name under LDOS 5's rules, which leave the entry for an undelete.
 */
function kill(trsdos: Trsdos, names: string[]): Trsdos {
    return withWriter(trsdos, TrsdosRuleSet.LDOS_5, writer => {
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
 * Add a file of some size under LDOS 5's rules.
 */
function addFile(trsdos: Trsdos, name: string, size: number): Trsdos {
    const filename = parseTrsdosFilename(name);
    if (typeof filename === "string") {
        throw new Error(filename);
    }
    return withWriter(trsdos, TrsdosRuleSet.LDOS_5, writer => {
        writer.addFile(filename, new Uint8Array(size).fill(0x55));
    });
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

/**
 * Restore a deleted file under some rules and flush.
 */
function restore(trsdos: Trsdos, name: string, ruleSet = TrsdosRuleSet.LDOS_5): Trsdos {
    return withWriter(trsdos, ruleSet, writer => writer.restoreFile(getDeleted(trsdos, name)));
}

/**
 * The message of the error that an operation throws, failing the test if it doesn't throw a TrsdosWriteError.
 */
function refusal(operation: () => void): string {
    try {
        operation();
    } catch (e) {
        if (e instanceof TrsdosWriteError) {
            return e.message;
        }
        throw e;
    }
    throw new Error("Expected a TrsdosWriteError");
}

/**
 * Change the bytes of a directory entry on the overlay.
 */
function patchEntry(overlay: SectorOverlay, trsdos: Trsdos, hitIndex: number,
                    patch: (bytes: Uint8Array) => void): void {

    const {sectorPosition, offset} = trsdos.getDirEntryLocation(hitIndex);
    patchSector(overlay, sectorPosition, bytes => patch(bytes.subarray(offset, offset + trsdos.dirEntryLength)));
}

/**
 * Change a sector on the overlay.
 */
function patchSector(overlay: SectorOverlay, position: SectorPosition, patch: (bytes: Uint8Array) => void): void {
    const sector = overlay.readSector(position);
    if (sector === undefined) {
        throw new Error("Missing sector " + position.key());
    }
    const bytes = sector.data.slice();
    patch(bytes);
    overlay.writeSector(position, bytes);
}

/**
 * Read one byte of a directory entry from the overlay.
 */
function entryByte(overlay: SectorOverlay, trsdos: Trsdos, hitIndex: number, offset: number): number {
    const location = trsdos.getDirEntryLocation(hitIndex);
    const sector = overlay.readSector(location.sectorPosition);
    if (sector === undefined) {
        throw new Error("Missing directory sector");
    }
    return sector.data[location.offset + offset];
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
 * The second granule of every lump but the directory's, so that a new file of several granules gets one extent
 * per granule, and so extended directory entries.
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

const HELLO: TestFile = {name: "HELLO/BAS", extents: [{lump: 3, granuleOffset: 0, granuleCount: 2}], size: 1000};
const WORLD: TestFile = {
    name: "WORLD/TXT",
    extents: [{lump: 12, granuleOffset: 0, granuleCount: 1}, {lump: 14, granuleOffset: 1, granuleCount: 1}],
};

/**
 * A disk with a file of five extents (so an extended entry), made by the writer, and its fixture.
 */
function makeBigFixture(): {overlay: SectorOverlay, withBig: Trsdos} {
    const {overlay, trsdos} = makeFixture([HELLO, WORLD], {gatUsed: scatteredGranules()});
    const filename = parseTrsdosFilename("BIG/DAT");
    if (typeof filename === "string") {
        throw new Error(filename);
    }
    const bigBytes = new Uint8Array(5*1280 - 100).map((_, i) => (i*7) & 0xFF);
    const withBig = withWriter(trsdos, TrsdosRuleSet.LDOS_5, writer => writer.addFile(filename, bigBytes));
    expect(withBig.getDirectory().slots.filter(slot => slot.dirEntry.isExtendedEntry()).length).to.eql(1);
    return {overlay, withBig};
}

describe("TrsdosWriter.restoreFile", () => {
    it("puts back byte for byte what KILL took away, under LDOS rules", () => {
        const {overlay, trsdos} = makeFixture([HELLO, WORLD]);
        const before = snapshot(overlay);
        const killed = kill(trsdos, ["HELLO/BAS"]);
        expect(snapshot(overlay)).not.to.eql(before);

        const restored = restore(killed, "HELLO/BAS");
        expect(snapshot(overlay)).to.eql(before);
        expect(restored.getDirEntries(true).map(d => d.getFilename("/"))).to.contain("HELLO/BAS");
        expect(findTrsdosDeletedFiles(restored).files).to.eql([]);
    });

    it("does the same for a file with an extended entry", () => {
        const {overlay, withBig} = makeBigFixture();
        const before = snapshot(overlay);
        const original = withBig.readFile(withBig.findFile("BIG/DAT") as never);
        const killed = kill(withBig, ["BIG/DAT"]);
        expect(snapshot(overlay)).not.to.eql(before);

        const restored = restore(killed, "BIG/DAT");
        expect(snapshot(overlay)).to.eql(before);
        expect(restored.readFile(restored.findFile("BIG/DAT") as never)).to.eql(original);
    });

    it("sets byte 0 to 10h and 90h when a killed entry has 00 there", () => {
        const {overlay, withBig} = makeBigFixture();
        const killed = kill(withBig, ["BIG/DAT"]);
        const file = getDeleted(killed, "BIG/DAT");
        const fxdeDec = file.dirEntry.nextDec as number;
        // TRSDOS 2.1's KILL leaves 00 in the extended entry too.
        patchEntry(overlay, killed, fxdeDec, bytes => {
            bytes[0] = 0x00;
        });
        expect(entryByte(overlay, killed, file.hitIndex, 0)).to.eql(0x00);

        const sameFile = getDeleted(redecode(overlay), "BIG/DAT");
        const restored = withWriter(redecode(overlay), TrsdosRuleSet.LDOS_5, writer => writer.restoreFile(sameFile));
        expect(entryByte(overlay, restored, file.hitIndex, 0)).to.eql(0x10);
        expect(entryByte(overlay, restored, fxdeDec, 0)).to.eql(0x90);
    });

    it("sets only the HIT byte of an unreachable entry", () => {
        const {overlay, trsdos} = makeFixture([HELLO, WORLD]);
        const before = snapshot(overlay);
        patchSector(overlay, trsdos.getHitPosition(), bytes => {
            bytes[testUserSlotDec(1)] = 0;
        });
        const unreachable = redecode(overlay);
        const file = getDeleted(unreachable, "WORLD/TXT");
        expect(entryByte(overlay, unreachable, file.hitIndex, 0) & 0x10).to.eql(0x10);

        restore(unreachable, "WORLD/TXT");
        expect(snapshot(overlay)).to.eql(before);
    });

    it("restores a doubtful file and leaves its granule used", () => {
        const {overlay, trsdos} = makeFixture([HELLO, WORLD]);
        const killed = kill(trsdos, ["HELLO/BAS"]);
        patchSector(overlay, killed.getGatPosition(), bytes => {
            bytes[3] |= 0x01;
        });
        const doubtful = redecode(overlay);
        expect(getDeleted(doubtful, "HELLO/BAS").status).to.eql(DeletedFileStatus.DOUBTFUL);

        const restored = restore(doubtful, "HELLO/BAS");
        const gat = overlay.readSector(restored.getGatPosition())?.data as Uint8Array;
        expect(gat[3] & 0x03).to.eql(0x03);
        expect(restored.getDirEntries(true).map(d => d.getFilename("/"))).to.contain("HELLO/BAS");
    });

    describe("refusals", () => {
        it("refuses a file whose name a live file has", () => {
            // The new file takes the first free slot, HELLO's, so it's WORLD that stays deleted.
            const {overlay, trsdos} = makeFixture([HELLO, WORLD]);
            const killed = kill(trsdos, ["HELLO/BAS", "WORLD/TXT"]);
            const withNew = addFile(killed, "world/txt", 10);
            const before = snapshot(overlay);
            const writer = new TrsdosWriter(withNew, TrsdosRuleSet.LDOS_5);
            const message = refusal(() => writer.restoreFile(getDeleted(withNew, "WORLD/TXT")));
            expect(message).to.contain("a file named WORLD/TXT exists");
            expect(writer.hasChanges()).to.eql(false);
            expect(snapshot(overlay)).to.eql(before);
        });

        it("refuses a file that a live file has taken the granules of", () => {
            // WORLD is first, so a new file takes WORLD's slot and the first free granule, which is HELLO's.
            const {overlay, trsdos} = makeFixture([WORLD, HELLO], {gatUsed: allGranules()});
            const killed = kill(trsdos, ["WORLD/TXT", "HELLO/BAS"]);
            const deleted = getDeleted(killed, "HELLO/BAS");
            const before = snapshot(overlay);

            // Added in the same writer, after the deleted file was found.
            const writer = new TrsdosWriter(killed, TrsdosRuleSet.LDOS_5);
            const filename = parseTrsdosFilename("NEW/DAT");
            if (typeof filename === "string") {
                throw new Error(filename);
            }
            writer.addFile(filename, new Uint8Array(4*1280));
            const message = refusal(() => writer.restoreFile(deleted));
            expect(message).to.contain("can't be given to a file");
            expect(writer.findFile("HELLO/BAS")).to.be.undefined;
            expect(snapshot(overlay)).to.eql(before);

            // And as the file system shows it afterwards.
            const withNew = addFile(killed, "NEW/DAT", 4*1280);
            const partly = getDeleted(withNew, "HELLO/BAS");
            expect(partly.status).to.eql(DeletedFileStatus.OVERWRITTEN);
            const message2 = refusal(() => new TrsdosWriter(withNew, TrsdosRuleSet.LDOS_5).restoreFile(partly));
            expect(message2).to.contain("it's overwritten by NEW/DAT");
        });

        it("refuses a file with a locked-out granule", () => {
            // An LDOS disk: under TRSDOS 2.x's rules a lockout bit on a granule the GAT calls free doesn't count.
            const {overlay, trsdos} = makeFixture([HELLO, WORLD], {dosVersion: 0x51});
            const killed = kill(trsdos, ["WORLD/TXT"]);
            patchSector(overlay, killed.getGatPosition(), bytes => {
                bytes[0x60 + 12] = 0xFF;
            });
            const locked = redecode(overlay);
            const file = getDeleted(locked, "WORLD/TXT");
            const writer = new TrsdosWriter(locked, TrsdosRuleSet.LDOS_5);
            expect(refusal(() => writer.restoreFile(file))).to.contain("partly overwritten by locked-out granules");

            // Past the shared rule, the writer's own check.
            const forced = {...file, status: DeletedFileStatus.RECOVERABLE, lockedOut: false, overwrittenBy: [],
                overwrittenSectors: []};
            expect(refusal(() => writer.restoreFile(forced))).to.contain("is locked out");
            expect(writer.hasChanges()).to.eql(false);
        });

        it("refuses extended entries under MultiDOS rules", () => {
            const {overlay, withBig} = makeBigFixture();
            const killed = kill(withBig, ["BIG/DAT"]);
            const before = snapshot(overlay);
            const writer = new TrsdosWriter(killed, TrsdosRuleSet.MULTIDOS);
            const message = refusal(() => writer.restoreFile(getDeleted(killed, "BIG/DAT")));
            expect(message).to.contain("writing MultiDOS's extended directory entries isn't supported");
            expect(writer.hasChanges()).to.eql(false);
            expect(snapshot(overlay)).to.eql(before);
        });

        it("refuses a file whose size is unknown", () => {
            const {overlay, trsdos} = makeFixture([HELLO, WORLD]);
            const killed = kill(trsdos, ["HELLO/BAS"]);
            patchEntry(overlay, killed, testUserSlotDec(0), bytes => {
                bytes[3] = 0;
                bytes[19] = 0;
                bytes[20] = 0;
                bytes[21] = 0;
            });
            const patched = redecode(overlay);
            const before = snapshot(overlay);
            const writer = new TrsdosWriter(patched, TrsdosRuleSet.LDOS_5);
            expect(refusal(() => writer.restoreFile(getDeleted(patched, "HELLO/BAS")))).to.contain("its size is unknown");
            expect(snapshot(overlay)).to.eql(before);
        });
    });

    it("counts a restored file as live for the rest of the writer", () => {
        const {overlay, trsdos} = makeFixture([HELLO, WORLD], {gatUsed: allGranules()});
        const killed = kill(trsdos, ["HELLO/BAS"]);
        const killedImage = snapshot(overlay);
        const deleted = getDeleted(killed, "HELLO/BAS");

        const writer = new TrsdosWriter(killed, TrsdosRuleSet.LDOS_5);
        writer.restoreFile(deleted);
        const found = writer.findFile("hello/bas");
        expect(found).to.equal(deleted.dirEntry);
        expect(writer.getFiles()).to.contain(deleted.dirEntry);

        // Its granules are the only free ones, and they're taken.
        const filename = parseTrsdosFilename("NEW/DAT");
        if (typeof filename === "string") {
            throw new Error(filename);
        }
        expect(refusal(() => writer.addFile(filename, new Uint8Array(1280)))).to.contain("NEW/DAT");
        // A second restore of the same file is refused too.
        expect(refusal(() => writer.restoreFile(deleted))).to.contain("a file named HELLO/BAS exists");

        // It can be deleted again, which brings back the killed image.
        writer.deleteFile(deleted.dirEntry);
        expect(writer.findFile("HELLO/BAS")).to.be.undefined;
        writer.flush();
        expect(snapshot(overlay)).to.eql(killedImage);
    });

    it("flushes a restored file only if it reads as before", () => {
        const {overlay, trsdos} = makeFixture([HELLO, WORLD]);
        const killed = kill(trsdos, ["HELLO/BAS"]);
        const writer = new TrsdosWriter(killed, TrsdosRuleSet.LDOS_5);
        writer.restoreFile(getDeleted(killed, "HELLO/BAS"));
        const result = writer.flush();
        const file = result.findFile("HELLO/BAS");
        expect(file).not.to.be.undefined;
        expect(result.readFile(file as never).length).to.eql(1000);
        expect(redecode(overlay).getDirEntries(true).length).to.eql(result.getDirEntries(true).length);
    });
});

describe("whyDeletedFileCantBeRestored", () => {
    const noNames: ReadonlySet<string> = new Set();

    it("takes a recoverable file", () => {
        const {trsdos} = makeFixture([HELLO, WORLD]);
        const killed = kill(trsdos, ["HELLO/BAS"]);
        const file = getDeleted(killed, "HELLO/BAS");
        expect(whyDeletedFileCantBeRestored(file, false, TrsdosRuleSet.LDOS_5, new Set(["WORLD/TXT"]))).to.be.undefined;
    });

    it("refuses a disk whose DOS isn't recognized", () => {
        const {trsdos} = makeFixture([HELLO, WORLD]);
        const file = getDeleted(kill(trsdos, ["HELLO/BAS"]), "HELLO/BAS");
        expect(whyDeletedFileCantBeRestored(file, false, undefined, noNames)).to.eql("the disk's DOS isn't recognized (name it with --dos)");
    });

    it("refuses a file that isn't extractable, in dir's words", () => {
        const {trsdos} = makeFixture([WORLD, HELLO], {gatUsed: allGranules()});
        const killed = kill(trsdos, ["WORLD/TXT", "HELLO/BAS"]);
        const withNew = addFile(killed, "NEW/DAT", 4*1280);
        const overwritten = getDeleted(withNew, "HELLO/BAS");
        expect(whyDeletedFileCantBeRestored(overwritten, false, TrsdosRuleSet.LDOS_5, noNames))
            .to.eql("it's overwritten by NEW/DAT");

        const plain = getDeleted(kill(makeFixture([HELLO, WORLD]).trsdos, ["HELLO/BAS"]), "HELLO/BAS");
        expect(whyDeletedFileCantBeRestored(plain, true, TrsdosRuleSet.LDOS_5, noNames)).to.eql("it's damaged");
        expect(whyDeletedFileCantBeRestored({...plain, sizeUnknown: true}, false, TrsdosRuleSet.LDOS_5, noNames))
            .to.eql("its size is unknown");
    });

    it("refuses a file whose name a live file has, ignoring case in the names it's given", () => {
        const {trsdos} = makeFixture([HELLO, WORLD]);
        const file = getDeleted(kill(trsdos, ["HELLO/BAS"]), "HELLO/BAS");
        expect(whyDeletedFileCantBeRestored(file, false, TrsdosRuleSet.LDOS_5, new Set(["HELLO/BAS"])))
            .to.eql("a file named HELLO/BAS exists");
    });

    it("refuses extended entries where the rule set can't write them", () => {
        const {withBig} = makeBigFixture();
        const file = getDeleted(kill(withBig, ["BIG/DAT"]), "BIG/DAT");
        expect(whyDeletedFileCantBeRestored(file, false, TrsdosRuleSet.LDOS_5, noNames)).to.be.undefined;
        expect(whyDeletedFileCantBeRestored(file, false, TrsdosRuleSet.NEWDOS_80, noNames)).to.be.undefined;
        expect(whyDeletedFileCantBeRestored(file, false, TrsdosRuleSet.TRSDOS_2, noNames)).to.be.undefined;
        expect(whyDeletedFileCantBeRestored(file, false, TrsdosRuleSet.TRSDOS_2_7, noNames))
            .to.contain("TRSDOS 2.7's extended directory entries");
        expect(whyDeletedFileCantBeRestored(file, false, TrsdosRuleSet.MULTIDOS, noNames))
            .to.contain("MultiDOS's extended directory entries");
    });

    it("refuses the files that the DOS needs where they are", () => {
        const {overlay, trsdos} = makeFixture([HELLO, WORLD]);
        const killed = kill(trsdos, ["HELLO/BAS"]);
        patchEntry(overlay, killed, testUserSlotDec(0), bytes => {
            bytes.set(new TextEncoder().encode("BOOT    SYS"), 5);
        });
        const file = getDeleted(redecode(overlay), "BOOT/SYS");
        expect(whyDeletedFileCantBeRestored(file, false, TrsdosRuleSet.LDOS_5, noNames))
            .to.eql("BOOT/SYS is a file that the DOS needs where it is");
    });
});
