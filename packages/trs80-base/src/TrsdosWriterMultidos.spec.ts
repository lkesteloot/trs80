import {describe, expect, it} from "vitest";
import {makeBlankFloppy, makeDmkImage} from "./DmkBuilder.js";
import {type FloppyDisk, type FormattedTrack, SectorPosition, TrackPosition} from "./FloppyDisk.js";
import {SectorOverlay} from "./SectorOverlay.js";
import {buildFormattedTrack, LDOS_DD_TRACK_LAYOUT, LDOS_SD_TRACK_LAYOUT} from "./TrackLayout.js";
import {
    decodeTrsdos,
    hashForFilename,
    TRSDOS_BLANK_PASSWORD_HASH,
    type Trsdos,
    TrsdosDateForm,
    type TrsdosDirEntry,
} from "./Trsdos.js";
import {checkTrsdos, TrsdosFindingSeverity, trsdosFindingKindSeverity} from "./TrsdosCheck.js";
import {reservedDecs} from "./TrsdosDirSlots.js";
import {findTrsdosDeletedFiles} from "./TrsdosDeletedFiles.js";
import {readTrsdosDiskInfo} from "./TrsdosDiskInfo.js";
import {findTrsdosDiskSize} from "./TrsdosDiskSize.js";
import {parseTrsdosFilename, type TrsdosFilename} from "./TrsdosFilename.js";
import {multidos4ReservedDecs, multidosGatSize, multidosLayoutProblem, multidosReservedDecs} from "./TrsdosMultidos.js";
import {identifyTrsdosRuleSet, TrsdosRuleSet} from "./TrsdosRuleSet.js";
import {makeTrsdos23TestDisk, type TestFile} from "./TrsdosTestDisk.js";
import {evaluateTrsdosWriteGate, TrsdosWriteAccess, TrsdosWriteBlockerKind} from "./TrsdosWriteGate.js";
import {
    multidos4DateWords, trsdosAccessPasswordHoldsTimeStamp, trsdosAttributeAbilities, TrsdosWriteError, TrsdosWriter,
} from "./TrsdosWriter.js";

/**
 * The boot sector code after the 3-byte prefix of MultiDOS 1.5 and 1.6's data disks, which with GAT byte 0xCB
 * = 0x16 names the disk MultiDOS 1.6. See "Boot sector code by DOS" in FLOPPY_FORMATS.md.
 */
const STUB_1_6 = [0xCD, 0x0B, 0x00, 0x11, 0x2E, 0x00, 0x19, 0x7E, 0x23, 0xB7];

/**
 * The same for MultiDOS 1.7 through 2.10, which with 0x17 and no BOOT/SYS names the disk MultiDOS 1.7, 1.7.1 or
 * 1.71, and with 0xFF MultiDOS 2.10.
 */
const STUB_1_7 = [0x3A, 0x03, 0x00, 0xFE, 0x17, 0x28, 0x24, 0xCD, 0x0B, 0x00, 0x11, 0x2F, 0x00];

/**
 * The raw name of MultiDOS FORMAT's marker entry.
 */
const MARKER = "NoDOS   Ind";

/**
 * Empty the GAT's lockout table, as on a disk without one.
 */
const NO_LOCKOUT = (gat: Uint8Array): void => {
    gat.fill(0xFF, 0x60, 0xC0);
};

/**
 * A change to the GAT and the HIT before they're written.
 */
type Patch = (gat: Uint8Array, hit: Uint8Array) => void;

/**
 * Rewrite the GAT (and the HIT) of a committed disk, and put the 0xFE that MultiDOS's boot sectors have in byte 1
 * of its boot sector.
 */
function patchGatAndHit(disk: FloppyDisk, patch: Patch): void {
    const trsdos = decodeTrsdos(disk);
    if (trsdos === undefined) {
        throw new Error("The disk didn't decode before the patch");
    }
    const gat = readBytes(disk, trsdos.getGatPosition()).slice();
    const hit = readBytes(disk, trsdos.getHitPosition()).slice();
    patch(gat, hit);
    const bootPosition = SectorPosition.make(0, 0, 0);
    const boot = readBytes(disk, bootPosition).slice();
    boot[1] = 0xFE;
    const setup = new SectorOverlay(disk);
    setup.writeSector(trsdos.getGatPosition(), gat);
    setup.writeSector(trsdos.getHitPosition(), hit);
    setup.writeSector(bootPosition, boot);
    setup.commit();
}

/**
 * Make the single-density test disk: the TRSDOS 2.3 builder's 35-cylinder disk (cylinder lumps of two 5-sector
 * granules, directory on cylinder 17 with 8 entry sectors) with MultiDOS 1.6's data-disk boot code and GAT byte,
 * GAT bytes 0xCC and 0xCD in the counts form (35 lumps, 35 cylinders), FORMAT's NoDOS/Ind marker at DEC 2, and a
 * user file HELLO/BAS on lump 5.
 *
 * @param files more files.
 * @param options granules to mark used, and a change to the GAT.
 */
function makeSdFixture(files: TestFile[] = [], options: {gatUsed?: {lump: number, granule: number}[], patch?: Patch} = {}) {
    const disk = makeTrsdos23TestDisk([
        {name: "HELLO/BAS", extents: [{lump: 5, granuleOffset: 0, granuleCount: 2}], size: 2000},
        {name: "NoDOS/Ind", extents: [], size: 0, system: true, invisible: true, dec: 2},
        ...files,
    ], {dosVersion: 0x16, bootCode: new Uint8Array(STUB_1_6), gatUsed: options.gatUsed});
    patchGatAndHit(disk, gat => {
        gat[0xCC] = 35;
        gat[0xCD] = 35;
        options.patch?.(gat, new Uint8Array(256));
    });
    const overlay = new SectorOverlay(disk);
    const trsdos = decodeTrsdos(overlay);
    if (trsdos === undefined) {
        throw new Error("The single-density test disk didn't decode");
    }
    return {disk, overlay, trsdos, makeWriter: () => new TrsdosWriter(trsdos, TrsdosRuleSet.MULTIDOS)};
}

/**
 * A file on the double-density test disks: one extent.
 */
interface DdFile {
    /** The raw 11-character name. */
    rawName: string;
    /** The DEC (HIT index) of its slot. */
    dec: number;
    /** The entry's byte 0. */
    flags: number;
    /** Its extent, or undefined for none. */
    extent: {lump: number, granule: number, granuleCount: number} | undefined;
    /** The size in bytes. */
    size: number;
    /** The byte that fills its data sectors, or undefined to write none. */
    fill: number | undefined;
    /** Bytes 16 to 19, default blank passwords. */
    passwords?: number[];
}

/**
 * The layout of one of the double-density test disks.
 */
interface DdLayout {
    /** Whether it's "P" density (a single-density cylinder 0, then lumps of 10 sectors), or else cylinder lumps. */
    pDensity: boolean;
    /** Whether cylinder 0 is a single-density boot track of 10 sectors, as on the Model I's double-density disks. */
    sdBootTrack?: boolean;
    /** The image's sides, 1 or 2. Only the cylinder-lump disks have two. */
    sides: number;
    /** The sides that the file system allocates. */
    allocSides: number;
    /** Sectors per granule. */
    sectorsPerGranule: number;
    /** Granules per lump. */
    granulesPerLump: number;
    /** The directory's lump and its granules. */
    dirLump: number;
    dirGranules: number;
    /** The number of lumps. */
    lumpCount: number;
}

/**
 * The "P" density test disk: 40 cylinders, the first single density, then 39 of 18 double-density sectors, which
 * is 70 lumps of two 5-sector granules. The directory is in sectors 8 to 17 of cylinder 10, which is lump 17, as
 * MultiDOS's FORMAT puts it.
 */
const P_LAYOUT: DdLayout = {
    pDensity: true, sides: 1, allocSides: 1, sectorsPerGranule: 5, granulesPerLump: 2, dirLump: 17, dirGranules: 2, lumpCount: 70,
};

/**
 * The double-sided double-density test disk: 40 cylinders of two sides of 18 sectors, each a lump of six 6-sector
 * granules, with the directory in the three granules of side 0 of cylinder 20.
 */
const DS_LAYOUT: DdLayout = {
    pDensity: false, sides: 2, allocSides: 2, sectorsPerGranule: 6, granulesPerLump: 6, dirLump: 20, dirGranules: 3,
    lumpCount: 40,
};

/**
 * A two-sided image whose file system is on side 0 only: cylinder lumps of three 6-sector granules, with the
 * directory in cylinder 20, and nothing on side 1.
 */
const ONE_SIDE_OF_TWO_LAYOUT: DdLayout = {...DS_LAYOUT, allocSides: 1, granulesPerLump: 3};

/**
 * Where a sector of a lump is on a double-density test disk.
 *
 * @param layout the disk's layout.
 * @param lump the lump.
 * @param sectorInLump the sector within the lump, from 0.
 */
function ddPosition(layout: DdLayout, lump: number, sectorInLump: number): SectorPosition {
    if (layout.pDensity) {
        const linear = lump*layout.sectorsPerGranule*layout.granulesPerLump + sectorInLump;
        return SectorPosition.make(1 + Math.floor(linear/18), 0, linear % 18);
    }
    return SectorPosition.make(lump, Math.floor(sectorInLump/18), sectorInLump % 18);
}

/**
 * Make a 32-byte directory entry as MultiDOS 1.x writes it: the month in byte 1 and the day and year in byte 2
 * (09/01/81), and the passwords in bytes 16 to 19.
 */
function makeEntry(file: DdFile): Uint8Array {
    const entry = new Uint8Array(32).fill(0xFF);
    const sectors = Math.ceil(file.size/256);
    entry.set([file.flags, 9, (1 << 3) | 1, file.size % 256, 0], 0);
    entry.set([...file.rawName].map(c => c.charCodeAt(0)), 5);
    entry.set(file.passwords ?? [TRSDOS_BLANK_PASSWORD_HASH & 0xFF, TRSDOS_BLANK_PASSWORD_HASH >> 8,
        TRSDOS_BLANK_PASSWORD_HASH & 0xFF, TRSDOS_BLANK_PASSWORD_HASH >> 8], 16);
    entry.set([sectors & 0xFF, sectors >> 8], 20);
    if (file.extent !== undefined) {
        entry.set([file.extent.lump, (file.extent.granule << 5) | (file.extent.granuleCount - 1)], 22);
    }
    return entry;
}

/**
 * Options for the double-density test disks.
 */
interface DdOptions {
    /** Whether to make the second side's sector IDs say side 0, as on a disk with a volume on each side. */
    sideOneSaysSideZero?: boolean;
    /** Granules to mark used in the GAT, as [lump, granule]. */
    usedGranules?: [number, number][];
    /** A change to the GAT and the HIT before they're written. */
    patch?: Patch;
    /** More files. */
    extraFiles?: DdFile[];
    /**
     * A 41st cylinder past the 40 that the GAT describes, as an imager might add: formatted like the disk with
     * filler, formatted like the disk with data in its first sector, unformatted, or a re-read of cylinder 39.
     */
    tail?: TailKind;
}

/**
 * What the extra cylinder of a test disk with a tail holds (see {@link DdOptions.tail}).
 */
type TailKind = "blank" | "data" | "unformatted" | "reRead" | "foreignBlank" | "foreignData";

/**
 * The bytes that the "data" tail's first sector holds.
 */
const TAIL_DATA = new Uint8Array(256).map((_, i) => i);

/**
 * Make the tracks of a double-density test disk's image, formatted as its FORMAT would.
 *
 * @param layout the disk's layout.
 * @param cylinders the cylinders that the file system covers.
 * @param options whether side 1's IDs say side 0, and what an extra cylinder holds.
 */
function makeDdTracks(layout: DdLayout, cylinders: number, options: DdOptions): FormattedTrack[] {
    const tracks: FormattedTrack[] = [];
    const sideOneSaysSideZero = options.sideOneSaysSideZero === true;
    const addTrack = (cylinder: number, side: number, idCylinder: number) => {
        const trackLayout = layout.pDensity && cylinder === 0 ? LDOS_SD_TRACK_LAYOUT : LDOS_DD_TRACK_LAYOUT;
        const track = buildFormattedTrack(trackLayout, new TrackPosition(idCylinder, sideOneSaysSideZero ? 0 : side),
            layout.sides);
        if (track === undefined) {
            throw new Error("Can't make a track");
        }
        tracks.push({...track, trackPosition: new TrackPosition(cylinder, side)});
    };
    for (let cylinder = 0; cylinder < cylinders; cylinder++) {
        for (let side = 0; side < layout.sides; side++) {
            addTrack(cylinder, side, cylinder);
        }
    }
    for (let side = 0; side < layout.sides; side++) {
        switch (options.tail) {
            case undefined:
            case "unformatted":
                break;
            case "blank":
            case "data":
                addTrack(cylinders, side, cylinders);
                break;
            case "reRead":
                // A drive that couldn't step past cylinder 39 read it again.
                addTrack(cylinders, side, cylinders - 1);
                break;
            case "foreignBlank":
            case "foreignData":
                // IDs that name a cylinder the image doesn't have, as an 80-track drive's overrun leaves.
                addTrack(cylinders, side, cylinders + 3);
                break;
        }
    }
    return tracks;
}

/**
 * Make one of the double-density MultiDOS test disks: DIR/SYS at DEC 0 covering the directory, FORMAT's marker at
 * DEC 1, and HELLO/BAS (whose extent crosses a track boundary on the "P" disk, and is on side 1 of the two-sided
 * one). The GAT has no lockout table on the "P" disk (0xFF from 0x60, as FORMAT leaves it) and one on the other, and
 * bytes 0xCC and 0xCD in the counts form (on the two-sided disk, the LDOS form). The boot code names MultiDOS 1.6 on
 * the "P" disk and MultiDOS 1.7, 1.7.1 or 1.71 on the other.
 *
 * @param layout the disk's layout.
 * @param options what to change.
 * @return the disk, committed, and its overlay and decoded file system.
 */
function makeDdFixture(layout: DdLayout, options: DdOptions = {}) {
    const cylinders = 40;
    let disk;
    if (options.sideOneSaysSideZero === true || options.tail !== undefined) {
        const imageCylinders = options.tail === undefined ? cylinders : cylinders + 1;
        disk = makeDmkImage(makeDdTracks(layout, cylinders, options), imageCylinders, layout.sides);
    } else {
        disk = makeBlankFloppy(LDOS_DD_TRACK_LAYOUT, cylinders, layout.sides,
            {cylinder0Layout: layout.pDensity || layout.sdBootTrack === true ? LDOS_SD_TRACK_LAYOUT : undefined});
    }
    if (disk === undefined) {
        throw new Error("Can't make the test disk");
    }

    const helloLump = 5;
    // On side 1 of the two-sided disk.
    const helloGranule = layout.allocSides === 2 ? 3 : 0;
    const files: DdFile[] = [
        {rawName: "DIR     SYS", dec: 0, flags: 0x5D, size: 0, fill: undefined,
            extent: {lump: layout.dirLump, granule: 0, granuleCount: layout.dirGranules}},
        {rawName: MARKER, dec: 1, flags: 0x5F, size: 0, fill: undefined, extent: undefined,
            passwords: [0x12, 0x34, 0x56, 0x78]},
        {rawName: "HELLO   BAS", dec: 0x42, flags: 0x10, size: 2000, fill: 0x48,
            extent: {lump: helloLump, granule: helloGranule, granuleCount: 2}},
        ...options.extraFiles ?? [],
    ];

    const gat = new Uint8Array(256).fill(0xFF);
    const hit = new Uint8Array(256);
    const freeByte = (0xFF << layout.granulesPerLump) & 0xFF;
    for (let lump = 0; lump < layout.lumpCount; lump++) {
        gat[lump] = freeByte;
        if (!layout.pDensity) {
            gat[0x60 + lump] = freeByte;
        }
    }
    if (!layout.pDensity) {
        // The boot cylinder's first granule.
        gat[0] |= 0x01;
    }
    const markUsed = (lump: number, granule: number) => {
        gat[lump] |= 1 << granule;
    };
    const sectorData: [SectorPosition, Uint8Array][] = [];
    for (const file of files) {
        hit[file.dec] = hashForFilename(file.rawName);
        const extent = file.extent;
        if (extent === undefined) {
            continue;
        }
        for (let i = 0; i < extent.granuleCount; i++) {
            markUsed(extent.lump, extent.granule + i);
        }
        if (file.fill !== undefined) {
            for (let s = 0; s < Math.ceil(file.size/256); s++) {
                sectorData.push([ddPosition(layout, extent.lump, extent.granule*layout.sectorsPerGranule + s),
                    new Uint8Array(256).fill(file.fill)]);
            }
        }
    }
    for (const [lump, granule] of options.usedGranules ?? []) {
        markUsed(lump, granule);
    }

    // The disk's information, as MultiDOS's FORMAT writes it.
    gat[0xCB] = layout.pDensity ? 0x16 : 0x17;
    if (layout.pDensity) {
        gat[0xCC] = layout.lumpCount;
        gat[0xCD] = cylinders;
    } else {
        gat[0xCC] = cylinders - 35;
        gat[0xCD] = 0x40 | (layout.allocSides === 2 ? 0x20 : 0) | (layout.granulesPerLump/layout.allocSides - 1);
    }
    gat.set([0xE0, 0x42], 0xCE);
    gat.set([..."Multidos"].map(c => c.charCodeAt(0)), 0xD0);
    gat.set([..."09/01/81"].map(c => c.charCodeAt(0)), 0xD8);
    gat.set([..."MULTIDOS format."].map(c => c.charCodeAt(0)), 0xE0);
    options.patch?.(gat, hit);

    const setup = new SectorOverlay(disk);
    const boot = new Uint8Array(256);
    boot.set([layout.pDensity ? 0x3B : 0x00, 0xFE, layout.dirLump, ...(layout.pDensity ? STUB_1_6 : STUB_1_7)]);
    setup.writeSector(SectorPosition.make(0, 0, 0), boot);
    setup.writeSector(ddPosition(layout, layout.dirLump, 0), gat);
    setup.writeSector(ddPosition(layout, layout.dirLump, 1), hit);
    const entrySectorCount = layout.dirGranules*layout.sectorsPerGranule - 2;
    const dirSectors = Array.from({length: entrySectorCount}, () => new Uint8Array(256));
    for (const file of files) {
        dirSectors[file.dec & 0x1F].set(makeEntry(file), (file.dec >> 5)*32);
    }
    dirSectors.forEach((bytes, i) => setup.writeSector(ddPosition(layout, layout.dirLump, 2 + i), bytes));
    for (const [position, bytes] of sectorData) {
        setup.writeSector(position, bytes);
    }
    if (options.tail === "data") {
        setup.writeSector(SectorPosition.make(cylinders, 0, 0), TAIL_DATA);
    }
    if (options.tail === "foreignData") {
        // Found by the physical track, whose IDs say cylinder 43.
        setup.writeSector(SectorPosition.make(cylinders, 0, 0), TAIL_DATA);
    }
    setup.commit();

    const overlay = new SectorOverlay(disk);
    const trsdos = decodeTrsdos(overlay);
    if (trsdos === undefined) {
        throw new Error("The double-density test disk didn't decode");
    }
    return {disk, overlay, trsdos, makeWriter: () => new TrsdosWriter(trsdos, TrsdosRuleSet.MULTIDOS)};
}

/**
 * A disk to write, built by one of the builders above.
 */
interface Fixture {
    overlay: SectorOverlay;
    trsdos: Trsdos;
    makeWriter: () => TrsdosWriter;
}

/**
 * The kinds of test disk, to run each rule's test on.
 */
const FIXTURES: [string, () => Fixture][] = [
    ["single density", () => makeSdFixture()],
    ["P density", () => makeDdFixture(P_LAYOUT)],
    ["double-sided double density", () => makeDdFixture(DS_LAYOUT)],
];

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
 * Read a sector, failing the test if it's missing.
 */
function readBytes(volume: Trsdos["disk"], sectorPosition: SectorPosition): Uint8Array {
    const sector = volume.readSector(sectorPosition);
    if (sector === undefined) {
        throw new Error("Missing sector " + sectorPosition.key());
    }
    return sector.data;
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
 * Make test contents: a pattern that differs from byte to byte.
 */
function makeContents(size: number, seed = 1): Uint8Array {
    const contents = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
        contents[i] = (i*7 + (i >> 8)*13 + seed*31) & 0xFF;
    }
    return contents;
}

/**
 * The layout and damage findings of a disk, which a write must not add.
 */
function problems(trsdos: Trsdos): string[] {
    return checkTrsdos(trsdos).findings
        .filter(finding => [TrsdosFindingSeverity.LAYOUT, TrsdosFindingSeverity.DAMAGE]
            .includes(trsdosFindingKindSeverity(finding.kind)))
        .map(finding => finding.message);
}

/**
 * The messages of a disk's unforceable UNSUPPORTED_LAYOUT blockers.
 */
function layoutBlockers(trsdos: Trsdos, ruleSet?: TrsdosRuleSet): string[] {
    return evaluateTrsdosWriteGate(trsdos, ruleSet).blockers
        .filter(blocker => blocker.kind === TrsdosWriteBlockerKind.UNSUPPORTED_LAYOUT && !blocker.forceable)
        .map(blocker => blocker.message);
}

describe("MultiDOS test disks", () => {
    it("decodes the single-density disk as MultiDOS 1.6, writable under its rules", () => {
        const {trsdos} = makeSdFixture();
        expect(trsdos.nameAndVersion).to.equal("MultiDOS 1.6");
        expect(trsdos.lumpsAreCylinders).to.be.true;
        expect(identifyTrsdosRuleSet(trsdos).ruleSet).to.equal(TrsdosRuleSet.MULTIDOS);
        const gate = evaluateTrsdosWriteGate(trsdos);
        expect(gate.blockers).to.eql([]);
        expect(gate.access).to.equal(TrsdosWriteAccess.WRITABLE);
        expect(gate.ruleSet).to.equal(TrsdosRuleSet.MULTIDOS);
        expect(problems(trsdos)).to.eql([]);
    });

    it("decodes the P density disk with lumps after cylinder 0, writable under its rules", () => {
        const {trsdos} = makeDdFixture(P_LAYOUT);
        expect(trsdos.nameAndVersion).to.equal("MultiDOS 1.6");
        expect(trsdos.lumpsAreCylinders).to.be.false;
        expect(trsdos.firstDataCylinder).to.equal(1);
        expect(trsdos.lumpCount).to.equal(70);
        expect(trsdos.dirLumpNumber).to.equal(17);
        const gate = evaluateTrsdosWriteGate(trsdos);
        expect(gate.blockers).to.eql([]);
        expect(gate.access).to.equal(TrsdosWriteAccess.WRITABLE);
        expect(problems(trsdos)).to.eql([]);
    });

    it("decodes the double-sided disk as one volume of MultiDOS 1.7, writable under its rules", () => {
        const {trsdos} = makeDdFixture(DS_LAYOUT);
        expect(trsdos.nameAndVersion).to.equal("MultiDOS 1.7, 1.7.1 or 1.71");
        expect(trsdos.allocationSides).to.equal(2);
        expect(trsdos.granulesPerLump).to.equal(6);
        const gate = evaluateTrsdosWriteGate(trsdos);
        expect(gate.blockers).to.eql([]);
        expect(gate.access).to.equal(TrsdosWriteAccess.WRITABLE);
        expect(problems(trsdos)).to.eql([]);
    });
});

describe("MultiDOS system disks without a banner", () => {
    /**
     * MultiDOS 1.6S's system boot sector from byte 3 on, then the "(c) CEC" that marks the boot track as
     * MultiDOS's.
     */
    const BOOT_1_6S = [0xED, 0x56, 0x3A, 0x00, 0x42, 0xB7, 0x20, 0x74, 0xE5, 0xFD, 0xE1, 0x11, 0xE3, 0x42,
        ...[..." (c) CEC"].map(c => c.charCodeAt(0))];

    /**
     * MultiDOS 2.00's (and 2.10's and later releases') Model I system boot sector from byte 3 on, then the
     * "(c) CEC".
     */
    const BOOT_2_00 = [0xED, 0x56, 0xE5, 0xDD, 0xE1, 0x11, 0x00, 0x50, 0x43, 0x48, 0xCD, 0x74, 0x42, 0x11, 0xE8,
        0x42, ...[..." (c) CEC"].map(c => c.charCodeAt(0))];

    /**
     * The single-density test disk with a system disk's boot sector instead of the data disk's stub, no
     * system files that could carry a banner, GAT byte 0xCB as on 1.x system disks, and these DIR/SYS
     * passwords.
     *
     * @param bootCode the boot sector from byte 3 on.
     * @param passwords bytes 16 to 19 of DIR/SYS's entry.
     */
    function makeSystemFixture(bootCode: number[], passwords: number[]): Trsdos {
        const disk = makeTrsdos23TestDisk([
            {name: "HELLO/BAS", extents: [{lump: 5, granuleOffset: 0, granuleCount: 2}], size: 2000},
        ], {dosVersion: 0x00, bootCode: new Uint8Array(bootCode)});
        patchGatAndHit(disk, gat => {
            gat[0xCC] = 35;
            gat[0xCD] = 35;
        });
        const before = decodeTrsdos(disk);
        if (before === undefined) {
            throw new Error("The system test disk didn't decode");
        }
        const entry = entryOf(before, "DIR/SYS");
        const sector = readBytes(disk, entry.position).slice();
        sector.set(passwords, entry.offset + 16);
        const setup = new SectorOverlay(disk);
        setup.writeSector(entry.position, sector);
        setup.commit();
        const trsdos = decodeTrsdos(disk);
        if (trsdos === undefined) {
            throw new Error("The system test disk didn't decode with its passwords");
        }
        return trsdos;
    }

    /**
     * Boot code (from byte 3) that holds a Model III MultiDOS 1.x resident's notice with this year.
     */
    function bootWithNotice(year: number): number[] {
        const notice = `* - MULTIDOS - ** (c),(p) ${year} ** Cosmopolitan **  Electronics ** Corporation. *`;
        return [0x4D, ...[...notice].map(c => c.charCodeAt(0))];
    }

    it("names MultiDOS 1.x from the Model III resident's notice, and writes it", () => {
        const trsdos = makeSystemFixture(bootWithNotice(1983), [0xFF, 0xFF, 0xFF, 0xFF]);
        expect(trsdos.nameAndVersion).to.equal("MultiDOS 1.x");
        expect(identifyTrsdosRuleSet(trsdos).ruleSet).to.equal(TrsdosRuleSet.MULTIDOS);
        expect(evaluateTrsdosWriteGate(trsdos).access).to.equal(TrsdosWriteAccess.WRITABLE);
    });

    it("doesn't name a release from a notice dated after 1.x", () => {
        const trsdos = makeSystemFixture(bootWithNotice(1986), [0xFF, 0xFF, 0xFF, 0xFF]);
        expect(trsdos.nameAndVersion).to.equal("MultiDOS");
        expect(identifyTrsdosRuleSet(trsdos).ruleSet).to.be.undefined;
    });

    it("names the release from the boot sector when DIR/SYS's passwords agree, and writes it", () => {
        const trsdos = makeSystemFixture(BOOT_1_6S, [0x89, 0xAB, 0xCD, 0xEF]);
        expect(trsdos.nameAndVersion).to.equal("MultiDOS 1.6");
        expect(evaluateTrsdosWriteGate(trsdos).access).to.equal(TrsdosWriteAccess.WRITABLE);
    });

    it("names no release when DIR/SYS's passwords are another group's", () => {
        const trsdos = makeSystemFixture(BOOT_1_6S, [0x52, 0x44, 0x96, 0x42]);
        expect(trsdos.nameAndVersion).to.equal("MultiDOS");
        expect(identifyTrsdosRuleSet(trsdos).ruleSet).to.be.undefined;
    });

    it("names Computer Shack's 1.3CS, whose DIR/SYS is FILES/SYS, and writes it", () => {
        // 1.3's Model I system boot sector from byte 3 on (byte 0 is 01), with FILES/SYS's passwords.
        const boot13 = [0x4D, 0x3A, 0x00, 0x42, 0x3D, 0x20, ...[..." (c) CEC"].map(c => c.charCodeAt(0))];
        const named = makeSystemFixture(boot13, [0x9A, 0xBC, 0xDE, 0xF0]);
        const entry = entryOf(named, "DIR/SYS");
        const sector = readBytes(named.disk, entry.position).slice();
        sector.set([..."FILES   SYS"].map(c => c.charCodeAt(0)), entry.offset + 5);
        const hit = readBytes(named.disk, named.getHitPosition()).slice();
        hit[entry.dec] = hashForFilename("FILES   SYS");
        const boot = readBytes(named.disk, SectorPosition.make(0, 0, 0)).slice();
        boot[0] = 0x01;
        const setup = new SectorOverlay(named.disk as FloppyDisk);
        setup.writeSector(entry.position, sector);
        setup.writeSector(named.getHitPosition(), hit);
        setup.writeSector(SectorPosition.make(0, 0, 0), boot);
        setup.commit();
        const trsdos = decodeTrsdos(named.disk)!;
        expect(trsdos.nameAndVersion).to.equal("MultiDOS 1.3CS");
        expect(evaluateTrsdosWriteGate(trsdos).access).to.equal(TrsdosWriteAccess.WRITABLE);
    });

    it("tells 2.00 from 2.10, which share a boot sector, by DIR/SYS's passwords", () => {
        expect(makeSystemFixture(BOOT_2_00, [0x52, 0x44, 0x96, 0x42]).nameAndVersion).to.equal("MultiDOS 2.00");
        const later = makeSystemFixture(BOOT_2_00, [0xFF, 0xFF, 0x00, 0x07]);
        expect(later.nameAndVersion).to.equal("MultiDOS");
        expect(identifyTrsdosRuleSet(later).ruleSet).to.be.undefined;
    });
});

describe("multidosGatSize", () => {
    it("reads 0xCC and 0xCD as lumps and cylinders, or in LDOS's form", () => {
        const counts = makeSdFixture().trsdos;
        expect(multidosGatSize(counts, readBytes(counts.disk, counts.getGatPosition())))
            .to.eql({form: "counts", cylinderCount: 35});
        // 35 cylinders, single density, one side, two granules per track.
        const ldos = makeSdFixture([], {patch: gat => gat.set([0x00, 0x01], 0xCC)}).trsdos;
        expect(multidosGatSize(ldos, readBytes(ldos.disk, ldos.getGatPosition())))
            .to.eql({form: "ldos", cylinderCount: 35});
        const ds = makeDdFixture(DS_LAYOUT).trsdos;
        expect(multidosGatSize(ds, readBytes(ds.disk, ds.getGatPosition()))).to.eql({form: "ldos", cylinderCount: 40});
        // One MultiDOS 2.0 disk gives granules per cylinder, not per track.
        const perCylinder = makeDdFixture(DS_LAYOUT, {patch: gat => gat[0xCD] = 0x65}).trsdos;
        expect(multidosGatSize(perCylinder, readBytes(perCylinder.disk, perCylinder.getGatPosition())))
            .to.eql({form: "ldos", cylinderCount: 40});
    });

    it("rejects a GAT that describes another disk", () => {
        // 40 cylinders on a 35-cylinder image; 35 lumps but 40 cylinders; 70 lumps in LDOS's form on a P disk.
        // With no lockout table, which would otherwise give the size.
        for (const patch of [(gat: Uint8Array) => gat.set([40, 40], 0xCC), (gat: Uint8Array) => gat[0xCD] = 40,
            (gat: Uint8Array) => gat.set([0x00, 0x01], 0xCD)]) {
            const {trsdos} = makeSdFixture([], {patch: gat => { patch(gat); NO_LOCKOUT(gat); }});
            expect(multidosGatSize(trsdos, readBytes(trsdos.disk, trsdos.getGatPosition()))).to.be.undefined;
        }
        const p = makeDdFixture(P_LAYOUT, {patch: gat => gat.set([5, 0x41], 0xCC)}).trsdos;
        expect(multidosGatSize(p, readBytes(p.disk, p.getGatPosition()))).to.be.undefined;
        // The LDOS form with the wrong sides.
        const ds = makeDdFixture(DS_LAYOUT, {patch: gat => gat[0xCD] = 0x42}).trsdos;
        expect(multidosGatSize(ds, readBytes(ds.disk, ds.getGatPosition()))).to.be.undefined;
    });

    it("gives the disk's size from whichever form agrees", () => {
        const sd = makeSdFixture();
        expect(findTrsdosDiskSize(sd.trsdos, sd.disk)).to.eql({cylinderCount: 35, source: "GAT byte 0xCD"});
        const p = makeDdFixture(P_LAYOUT);
        expect(findTrsdosDiskSize(p.trsdos, p.disk)).to.eql({cylinderCount: 40, source: "GAT byte 0xCD"});
        const ds = makeDdFixture(DS_LAYOUT);
        expect(findTrsdosDiskSize(ds.trsdos, ds.disk)).to.eql({cylinderCount: 40, source: "GAT byte 0xCC"});
        const bad = makeSdFixture([], {patch: gat => { gat.set([40, 40], 0xCC); NO_LOCKOUT(gat); }});
        expect(findTrsdosDiskSize(bad.trsdos, bad.disk)).to.be.a("string");
    });

    it("falls back on 1.x's lockout table when neither form agrees, as 1.x's DIR does", () => {
        // 0xCC and 0xCD that agree with nothing ("Lazy dos": 05 00 on a double-density disk; 1.3a: 28 45).
        const lazy = makeSdFixture([], {patch: gat => gat.set([0x05, 0x00], 0xCC)});
        expect(multidosGatSize(lazy.trsdos, readBytes(lazy.disk, lazy.trsdos.getGatPosition())))
            .to.eql({form: "lockout", cylinderCount: 35});
        expect(findTrsdosDiskSize(lazy.trsdos, lazy.disk))
            .to.eql({cylinderCount: 35, source: "the GAT's lockout table"});
        expect(multidosLayoutProblem(lazy.trsdos, lazy.disk, TrsdosRuleSet.MULTIDOS)).to.be.undefined;

        // A 40-cylinder disk imaged with 35 cylinders: 0xCC, 0xCD and the lockout table all say 40.
        const short = makeSdFixture([], {patch: gat => { gat.set([40, 40], 0xCC); gat.fill(0xFC, 0x60, 0x60 + 40); }});
        expect(findTrsdosDiskSize(short.trsdos, short.disk))
            .to.eql({cylinderCount: 40, source: "the GAT's lockout table"});
        expect(multidosLayoutProblem(short.trsdos, short.disk, TrsdosRuleSet.MULTIDOS)).to.be.undefined;
        expect(evaluateTrsdosWriteGate(short.trsdos).access).to.equal(TrsdosWriteAccess.WRITABLE);
    });

    it("trusts a P density disk's counts past the image's end", () => {
        // 79 lumps and 45 cylinders on the 40-cylinder P test disk.
        const p = makeDdFixture(P_LAYOUT, {patch: gat => gat.set([79, 45], 0xCC)});
        expect(multidosGatSize(p.trsdos, readBytes(p.disk, p.trsdos.getGatPosition())))
            .to.eql({form: "counts", cylinderCount: 45});
        expect(multidosLayoutProblem(p.trsdos, p.disk, TrsdosRuleSet.MULTIDOS)).to.be.undefined;
    });

    it("doesn't read a lockout table whose bytes aren't FORMAT's", () => {
        // Zeros where the bits past the lump's two granules should be set.
        const zeros = makeSdFixture([], {patch: gat => {
            gat.set([0x05, 0x00], 0xCC);
            gat.fill(0x00, 0x60, 0x60 + 35);
        }});
        expect(multidosGatSize(zeros.trsdos, readBytes(zeros.disk, zeros.trsdos.getGatPosition()))).to.be.undefined;
    });

    it("doesn't use the lockout table when one form agrees, or on a P density disk", () => {
        const sd = makeSdFixture([], {patch: gat => gat.fill(0xFC, 0x60, 0x60 + 40)});
        expect(multidosGatSize(sd.trsdos, readBytes(sd.disk, sd.trsdos.getGatPosition())))
            .to.eql({form: "counts", cylinderCount: 35});
        const p = makeDdFixture(P_LAYOUT, {patch: gat => {
            gat.set([5, 0x41], 0xCC);
            gat.fill(0xFC, 0x60, 0x60 + 40);
        }}).trsdos;
        expect(multidosGatSize(p, readBytes(p.disk, p.getGatPosition()))).to.be.undefined;
    });
});

describe("The write gate on MultiDOS disks", () => {
    it("refuses a disk whose GAT contradicts its layout, even with --force", () => {
        const {trsdos} = makeSdFixture([], {patch: gat => { gat.set([40, 40], 0xCC); NO_LOCKOUT(gat); }});
        expect(layoutBlockers(trsdos)).to.have.length(1);
        expect(layoutBlockers(trsdos)[0]).to.contain("GAT bytes 0xCC and 0xCD (0x28 and 0x28)");
        expect(evaluateTrsdosWriteGate(trsdos).access).to.equal(TrsdosWriteAccess.READ_ONLY);
        const good = makeSdFixture();
        expect(multidosLayoutProblem(good.trsdos, good.disk, TrsdosRuleSet.MULTIDOS)).to.be.undefined;
    });

    it("refuses a two-sided image that allocates one side when the second has a directory of its own", () => {
        // A directory entry for DIR/SYS in use on side 1, as a volume of its own there would have.
        const {disk} = makeDdFixture(ONE_SIDE_OF_TWO_LAYOUT);
        const position = SectorPosition.make(20, 1, 2);
        const sector = disk.readSector(position)!;
        sector.data.set([0x5D, 0, 0, 0, 0, ...Array.from("DIR     SYS", ch => ch.charCodeAt(0))], 0);
        disk.writeSector(position, sector);
        const trsdos = decodeTrsdos(new SectorOverlay(disk))!;
        expect(trsdos.allocationSides).to.equal(1);
        expect(layoutBlockers(trsdos)).to.eql(["The image has two sides but the disk allocates only the first, and " +
            "MultiDOS also makes disks with a directory on each side, so writing it isn't supported."]);
    });

    it("writes a two-sided 1.x image that allocates one side when the second side is blank", () => {
        // 1.x's GAT doesn't record the sides, but the second side holds only FORMAT's fill although a two-sided
        // reading of the GAT would have all its granules in use, so the DOS doesn't use it.
        const {trsdos} = makeDdFixture(ONE_SIDE_OF_TWO_LAYOUT);
        expect(trsdos.allocationSides).to.equal(1);
        expect(layoutBlockers(trsdos)).to.eql([]);
        expect(evaluateTrsdosWriteGate(trsdos).access).to.equal(TrsdosWriteAccess.WRITABLE);
    });

    it("leaves a two-sided 1.x image that allocates one side, with data but no directory on the second, to the " +
        "sides check", () => {

        // 1.x's GAT doesn't record the sides, and nothing on the second side shows whether the DOS uses it.
        const {disk, overlay} = makeDdFixture(ONE_SIDE_OF_TWO_LAYOUT);
        for (const info of disk.getGeometry().sectorInfos) {
            const position = info.sectorPosition;
            if (position.trackPosition.side === 1) {
                overlay.writeSector(position, Uint8Array.from({length: 256},
                    (_, i) => (i*7 + position.cylinderNumber*13) & 0xFF));
            }
        }
        const trsdos = decodeTrsdos(overlay)!;
        expect(trsdos.allocationSides).to.equal(1);
        expect(layoutBlockers(trsdos)).to.eql([]);
        const gate = evaluateTrsdosWriteGate(trsdos);
        expect(gate.access).to.equal(TrsdosWriteAccess.READ_ONLY);
        expect(gate.blockers.map(blocker => blocker.message).join(" ")).to.contain("nothing on the disk shows whether");
    });

    it("writes a two-sided 2.10 image that allocates one side when the GAT's LDOS form says one side", () => {
        // MultiDOS 2.10's 0xCB, and 0xCC and 0xCD in the LDOS form: 40 cylinders, double density, one side, three
        // granules a track (0x05 0xC2, as on Lazy Writer 3.5's MultiDOS edition).
        const {trsdos} = makeDdFixture(ONE_SIDE_OF_TWO_LAYOUT, {patch: gat => gat.set([0xFF, 0x05, 0xC2], 0xCB)});
        expect(trsdos.nameAndVersion).to.equal("MultiDOS 2.10");
        expect(trsdos.allocationSides).to.equal(1);
        expect(multidosGatSize(trsdos, readBytes(trsdos.disk, trsdos.getGatPosition()))?.form).to.equal("ldos");
        const gate = evaluateTrsdosWriteGate(trsdos);
        expect(gate.blockers).to.eql([]);
        expect(gate.access).to.equal(TrsdosWriteAccess.WRITABLE);
    });

    it("refuses a disk whose second side's IDs say side 0", () => {
        const {trsdos} = makeDdFixture(DS_LAYOUT, {sideOneSaysSideZero: true});
        expect(trsdos.allocationSides).to.equal(2);
        expect(layoutBlockers(trsdos)).to.eql(["Sectors on the second side say they're on side 0, as on a MultiDOS " +
            "disk with a directory on each side, so writing it isn't supported."]);
    });

    it("writes a later release only under its own rules", () => {
        // MultiDOS 2.10's stub and GAT byte.
        const {trsdos} = makeDdFixture(DS_LAYOUT, {patch: gat => gat[0xCB] = 0xFF});
        expect(trsdos.nameAndVersion).to.equal("MultiDOS 2.10");
        const gate = evaluateTrsdosWriteGate(trsdos);
        expect(gate.ruleSet).to.equal(TrsdosRuleSet.MULTIDOS_2_10);
        expect(gate.access).to.equal(TrsdosWriteAccess.WRITABLE);
        expect(layoutBlockers(trsdos, TrsdosRuleSet.MULTIDOS)).to.eql(["This disk says it's MultiDOS 2.10, and only " +
            "MultiDOS 1.x and 2.00 disks are written under MultiDOS's rules."]);
        expect(layoutBlockers(trsdos, TrsdosRuleSet.MULTIDOS_4)).to.eql(["This disk says it's MultiDOS 2.10, and only " +
            "MultiDOS 4.01 and later disks are written under --dos multidos-4."]);
        expect(layoutBlockers(trsdos, TrsdosRuleSet.LDOS_5)).to.eql(["This disk says it's MultiDOS 2.10, which is " +
            "written only under MultiDOS's rules (--dos multidos-2.10), not under --dos ldos-5."]);
    });

    it("writes a MultiDOS disk under MultiDOS's rules only", () => {
        const {trsdos} = makeSdFixture();
        expect(layoutBlockers(trsdos, TrsdosRuleSet.LDOS_5)).to.eql(["This disk says it's MultiDOS 1.6, which is " +
            "written only under MultiDOS's rules (--dos multidos), not under --dos ldos-5."]);
        expect(evaluateTrsdosWriteGate(trsdos, TrsdosRuleSet.LDOS_5).access).to.equal(TrsdosWriteAccess.READ_ONLY);
        expect(evaluateTrsdosWriteGate(trsdos, TrsdosRuleSet.MULTIDOS).access).to.equal(TrsdosWriteAccess.WRITABLE);
    });

    it("doesn't write another DOS's disk under MultiDOS's rules", () => {
        const trsdos = decodeTrsdos(makeTrsdos23TestDisk([]));
        expect(trsdos).to.not.be.undefined;
        expect(layoutBlockers(trsdos!, TrsdosRuleSet.MULTIDOS)).to.eql([`This disk says it's ${trsdos!.nameAndVersion}, ` +
            "and only MultiDOS 1.x and 2.00 disks are written under MultiDOS's rules."]);
        expect(evaluateTrsdosWriteGate(trsdos!, TrsdosRuleSet.MULTIDOS).access).to.equal(TrsdosWriteAccess.READ_ONLY);
    });
});

describe("multidosReservedDecs", () => {
    it("reserves entries 0 and 1 of the first 16 directory sectors and entries 6 and 7 of the last", () => {
        // 8 entry sectors.
        const sd = makeSdFixture().trsdos;
        expect(multidosReservedDecs(sd).sort((a, b) => a - b)).to.eql([
            0, 1, 2, 3, 4, 5, 6, 7, 32, 33, 34, 35, 36, 37, 38, 39, (6 << 5) | 7, (7 << 5) | 7]);
        expect([...reservedDecs(sd, TrsdosRuleSet.MULTIDOS)].sort((a, b) => a - b))
            .to.eql(multidosReservedDecs(sd).sort((a, b) => a - b));
        // 16 entry sectors.
        const ds = makeDdFixture(DS_LAYOUT).trsdos;
        const decs = multidosReservedDecs(ds);
        expect(decs).to.have.length(34);
        for (let sector = 0; sector < 16; sector++) {
            expect(decs).to.include(sector);
            expect(decs).to.include(32 | sector);
        }
        expect(decs).to.include.members([(6 << 5) | 15, (7 << 5) | 15]);
    });
});

for (const [label, make] of FIXTURES) {
    describe(`TrsdosWriter under MultiDOS rules, ${label}`, () => {
        it("adds a file with a MultiDOS date and blank passwords in an unreserved slot, and reads it back", () => {
            const {trsdos, makeWriter} = make();
            const writer = makeWriter();
            const contents = makeContents(3*256 + 10);
            const result = writer.addFile(name("NEWFILE/DAT"), contents, {date: new Date(1983, 4, 17)});
            expect(result.warning).to.be.undefined;
            const newTrsdos = writer.flush();

            const entry = entryOf(newTrsdos, "NEWFILE/DAT");
            expect(entry.bytes[0]).to.equal(0x10);
            expect(entry.bytes[1]).to.equal(5);
            expect(entry.bytes[2]).to.equal((17 << 3) | 3);
            expect([...entry.bytes.subarray(16, 20)]).to.eql([0x96, 0x42, 0x96, 0x42]);
            expect(multidosReservedDecs(trsdos)).to.not.include(entry.dec);
            const dirEntry = getFile(newTrsdos, "NEWFILE/DAT");
            expect(newTrsdos.readFile(dirEntry)).to.eql(contents);
            expect(dirEntry.getDate()?.getFullYear()).to.equal(1983);
            expect(problems(newTrsdos)).to.eql([]);
        });

        it("adds a file with no date as zeros, and refuses a year that byte 2 can't hold", () => {
            const {makeWriter} = make();
            const writer = makeWriter();
            expect(() => writer.addFile(name("LATE/DAT"), makeContents(10), {date: new Date(1990, 0, 1)}))
                .to.throw(TrsdosWriteError, "give a date from 1980 to 1987");
            writer.addFile(name("UNDATED/DAT"), makeContents(10));
            const newTrsdos = writer.flush();
            const entry = entryOf(newTrsdos, "UNDATED/DAT").bytes;
            expect([entry[1], entry[2]]).to.eql([0, 0]);
        });

        it("doesn't write extended entries", () => {
            // Granule 0 of every lump used, so that a file of 6 granules needs 6 extents.
            const usedGranules: [number, number][] = [];
            for (let lump = 0; lump < 70; lump++) {
                usedGranules.push([lump, 0]);
            }
            const fixture = label === "single density" ?
                makeSdFixture([], {gatUsed: usedGranules.filter(([lump]) => lump < 35).map(([lump, granule]) => ({lump, granule}))}) :
                label === "P density" ? makeDdFixture(P_LAYOUT, {usedGranules}) :
                    makeDdFixture(DS_LAYOUT, {usedGranules: usedGranules.filter(([lump]) => lump < 40)
                        .flatMap(([lump]) => [0, 2, 4].map(granule => [lump, granule] as [number, number]))});
            const writer = fixture.makeWriter();
            const granuleSize = fixture.trsdos.sectorsPerGranule*256;
            expect(() => writer.addFile(name("BIG/DAT"), makeContents(6*granuleSize)))
                .to.throw(TrsdosWriteError, "MultiDOS's extended directory entries");
        });

        it("kills a file by changing only bit 4 of byte 0, the HIT byte and the GAT bits", () => {
            const {overlay, trsdos, makeWriter} = make();
            const writer = makeWriter();
            const hello = entryOf(trsdos, "HELLO/BAS");
            const oldGat = readBytes(overlay, trsdos.getGatPosition()).slice();
            const oldHit = readBytes(overlay, trsdos.getHitPosition()).slice();
            const oldDirSector = readBytes(overlay, hello.position).slice();
            const extent = [...trsdos.getFileExtents(getFile(trsdos, "HELLO/BAS"))][0];

            writer.deleteFile(getFile(writer, "HELLO/BAS"));
            const newTrsdos = writer.flush();
            expect(newTrsdos.findFile("HELLO/BAS")).to.be.undefined;

            const expectedDirSector = oldDirSector.slice();
            expectedDirSector[hello.offset] &= ~0x10;
            expect(readBytes(overlay, hello.position)).to.eql(expectedDirSector);
            const expectedHit = oldHit.slice();
            expectedHit[hello.dec] = 0;
            expect(readBytes(overlay, newTrsdos.getHitPosition())).to.eql(expectedHit);
            const expectedGat = oldGat.slice();
            for (let i = 0; i < extent.granuleCount; i++) {
                expectedGat[extent.cylinderNumber] &= ~(1 << (extent.granuleOffset + i));
            }
            expect(readBytes(overlay, newTrsdos.getGatPosition())).to.eql(expectedGat);
            expect(problems(newTrsdos)).to.eql([]);
        });

        it("decodes a disk whose only directory entry is DIR/SYS, which MultiDOS's directory doesn't pair with BOOT/SYS", () => {
            const {overlay, trsdos} = make();
            // Erase every entry but DIR/SYS, and its hash, as a disk with no marker has.
            const hit = readBytes(overlay, trsdos.getHitPosition()).slice();
            for (const slot of trsdos.getDirectory().slots) {
                if (slot.dirEntry.getFilename("/") !== "DIR/SYS") {
                    const {sectorPosition, offset} = trsdos.getDirEntryLocation(slot.hitIndex);
                    const sector = readBytes(overlay, sectorPosition).slice();
                    sector.fill(0, offset, offset + trsdos.dirEntryLength);
                    overlay.writeSector(sectorPosition, sector);
                    hit[slot.hitIndex] = 0;
                }
            }
            overlay.writeSector(trsdos.getHitPosition(), hit);
            const newTrsdos = decodeTrsdos(overlay);
            expect(newTrsdos).to.not.be.undefined;
            expect(newTrsdos!.version).to.equal(trsdos.version);
            expect(newTrsdos!.dirLumpNumber).to.equal(trsdos.dirLumpNumber);
            expect(newTrsdos!.granulesPerLump).to.equal(trsdos.granulesPerLump);
            expect(newTrsdos!.getDirEntries(true).map(dirEntry => dirEntry.getFilename("/"))).to.eql(["DIR/SYS"]);
        });

        it("won't kill, rename, replace or change FORMAT's marker or DIR/SYS", () => {
            const {makeWriter} = make();
            const writer = makeWriter();
            const marker = writer.getFiles().find(dirEntry => dirEntry.rawFilename === MARKER);
            expect(marker).to.not.be.undefined;
            expect(() => writer.deleteFile(marker!)).to.throw(TrsdosWriteError, "can't be deleted");
            expect(() => writer.renameFile(marker!, name("FOO/BAR"))).to.throw(TrsdosWriteError, "can't be renamed");
            expect(() => writer.replaceFile(marker!, makeContents(10))).to.throw(TrsdosWriteError, "can't be replaced");
            expect(() => writer.setAttributes(marker!, {system: false})).to.throw(TrsdosWriteError, "not a file");
            expect(() => writer.setAttributes(marker!, {invisible: false})).to.throw(TrsdosWriteError, "not a file");
            expect(() => writer.deleteFile(getFile(writer, "DIR/SYS"))).to.throw(TrsdosWriteError, "can't be deleted");
            expect(writer.hasChanges()).to.be.false;
        });

        it("renames a file, changing only its name and HIT byte", () => {
            const {overlay, trsdos, makeWriter} = make();
            const writer = makeWriter();
            const hello = entryOf(trsdos, "HELLO/BAS");
            writer.renameFile(getFile(writer, "HELLO/BAS"), name("GREET/BAS"));
            const newTrsdos = writer.flush();

            const expected = hello.bytes.slice();
            expected.set([..."GREET   BAS"].map(c => c.charCodeAt(0)), 5);
            expect(readBytes(overlay, hello.position).slice(hello.offset, hello.offset + 32)).to.eql(expected);
            expect(readBytes(overlay, newTrsdos.getHitPosition())[hello.dec]).to.equal(hashForFilename("GREET   BAS"));
        });

        it("sets protection and invisibility, leaving bytes 1, 2 and 16-19, and refuses passwords and dates", () => {
            const {trsdos, makeWriter} = make();
            const oldEntry = entryOf(trsdos, "HELLO/BAS").bytes;
            const writer = makeWriter();
            const hello = getFile(writer, "HELLO/BAS");
            expect(() => writer.setAttributes(hello, {updatePassword: "SECRET"})).to.throw(TrsdosWriteError, "passwords");
            expect(() => writer.setAttributes(hello, {accessPassword: ""})).to.throw(TrsdosWriteError, "passwords");
            expect(() => writer.setAttributes(hello, {date: new Date(1983, 1, 20)})).to.throw(TrsdosWriteError, "date");
            expect(() => writer.setAttributes(hello, {date: null})).to.throw(TrsdosWriteError, "date");
            writer.setAttributes(hello, {protectionLevel: 5, invisible: true});
            const newTrsdos = writer.flush();
            const entry = entryOf(newTrsdos, "HELLO/BAS").bytes;
            expect(entry[0]).to.equal(0x10 | 0x08 | 5);
            expect([...entry.subarray(1, 32)]).to.eql([...oldEntry.subarray(1, 32)]);
        });

        it("keeps a replaced file's bytes 1, 2 and 16-19, ignoring a date with a warning", () => {
            const {trsdos, makeWriter} = make();
            const oldEntry = entryOf(trsdos, "HELLO/BAS").bytes;
            const writer = makeWriter();
            const contents = makeContents(700);
            const result = writer.replaceFile(getFile(writer, "HELLO/BAS"), contents, {date: new Date(1984, 1, 1)});
            expect(result.warning).to.contain("the date was ignored");
            const newTrsdos = writer.flush();
            const entry = entryOf(newTrsdos, "HELLO/BAS").bytes;
            expect([entry[1], entry[2]]).to.eql([oldEntry[1], oldEntry[2]]);
            expect([...entry.subarray(16, 20)]).to.eql([...oldEntry.subarray(16, 20)]);
            expect(newTrsdos.readFile(getFile(newTrsdos, "HELLO/BAS"))).to.eql(contents);
        });

        it("changes the disk's name in its own case, its date and password, but not its AUTO command", () => {
            const {overlay, trsdos, makeWriter} = make();
            const writer = makeWriter();
            const oldGat = readBytes(overlay, trsdos.getGatPosition()).slice();
            expect(() => writer.setDiskInfo({autoCommand: "DIR"})).to.throw(TrsdosWriteError, "AUTO command");
            writer.setDiskInfo({name: "MyDisk", date: new Date(1984, 9, 7), masterPassword: "PASSWORD"});
            const newTrsdos = writer.flush();
            const info = readTrsdosDiskInfo(newTrsdos, TrsdosRuleSet.MULTIDOS);
            expect(info).to.not.be.a("string");
            expect(info).to.include({name: "MyDisk", date: "10/07/84"});
            const gat = readBytes(overlay, newTrsdos.getGatPosition());
            expect(gat.subarray(0, 0xCE)).to.eql(oldGat.subarray(0, 0xCE));
            expect(gat.subarray(0xE0)).to.eql(oldGat.subarray(0xE0));
        });

        it("never frees unclaimed granules on repair", () => {
            const {overlay, trsdos, makeWriter} = label === "single density" ?
                makeSdFixture([], {gatUsed: [{lump: 30, granule: 1}]}) :
                makeDdFixture(label === "P density" ? P_LAYOUT : DS_LAYOUT, {usedGranules: [[30, 1]]});
            const oldGat = readBytes(overlay, trsdos.getGatPosition()).slice();
            const writer = makeWriter();
            const result = writer.repair({freeUnclaimed: true});
            expect(result.keptUnclaimed.map(granule => [granule.lump, granule.granule])).to.deep.include([30, 1]);
            expect(result.changes).to.eql([]);
            writer.flush();
            expect(readBytes(overlay, trsdos.getGatPosition())).to.eql(oldGat);
        });
    });
}

describe("TrsdosWriter under MultiDOS rules, P density's GAT", () => {
    it("doesn't read GAT bytes 0x60 on as a lockout table, so every free granule can be allocated", () => {
        const {trsdos, makeWriter} = makeDdFixture(P_LAYOUT);
        // FORMAT leaves 0xFF from 0x60, which as a lockout table would lock out every lump.
        expect(readBytes(trsdos.disk, trsdos.getGatPosition())[0x60]).to.equal(0xFF);
        const writer = makeWriter();
        // 70 lumps of 2 granules, less the directory's 2 and HELLO/BAS's 2.
        const freeGranules = 70*2 - 4;
        const contents = makeContents(4*5*256);
        writer.addFile(name("FOUR/DAT"), contents);
        const newTrsdos = writer.flush();
        expect(newTrsdos.readFile(getFile(newTrsdos, "FOUR/DAT"))).to.eql(contents);
        const gat = readBytes(newTrsdos.disk, newTrsdos.getGatPosition());
        let used = 0;
        for (let lump = 0; lump < 70; lump++) {
            used += (gat[lump] & 1) + ((gat[lump] >> 1) & 1);
        }
        expect(140 - used).to.equal(freeGranules - 4);
        expect(gat.subarray(0x60, 0xC0).every(byte => byte === 0xFF)).to.be.true;
    });
});

/**
 * Every sector of a cylinder's tracks, keyed by position, to see whether a write changed any.
 */
function cylinderBytes(volume: Trsdos["disk"], cylinder: number): Map<string, string> {
    const bytes = new Map<string, string>();
    for (let side = 0; side < 2; side++) {
        for (let sector = 0; sector < 18; sector++) {
            const sectorPosition = SectorPosition.make(cylinder, side, sector);
            const data = volume.readSector(sectorPosition)?.data;
            if (data !== undefined) {
                bytes.set(sectorPosition.key(), [...data].join(","));
            }
        }
    }
    return bytes;
}

describe("MultiDOS disks with a cylinder past the GAT's end", () => {
    const layouts: [string, DdLayout, string][] = [
        ["P density", P_LAYOUT, "GAT byte 0xCD"],
        ["double-sided double density", DS_LAYOUT, "GAT byte 0xCC"],
    ];
    for (const [label, layout, source] of layouts) {
        for (const tail of ["blank", "unformatted", "reRead"] as const) {
            it(`writes a ${label} disk whose 41st cylinder is ${tail}, as the GAT's 40-cylinder disk`, () => {
                const {disk, trsdos} = makeDdFixture(layout, {tail});
                expect(trsdos.geometry.cylinderCount).to.equal(41);
                expect(multidosGatSize(trsdos, readBytes(trsdos.disk, trsdos.getGatPosition())))
                    .to.eql({form: layout.pDensity ? "counts" : "ldos", cylinderCount: 40});
                expect(findTrsdosDiskSize(trsdos, disk)).to.eql({cylinderCount: 40, source});
                const gate = evaluateTrsdosWriteGate(trsdos);
                expect(gate.blockers).to.eql([]);
                expect(gate.access).to.equal(TrsdosWriteAccess.WRITABLE);
            });
        }

        it(`writes a ${label} disk whose 41st cylinder holds an earlier format's data, and leaves it as it is`, () => {
            const {overlay, trsdos, makeWriter} = makeDdFixture(layout, {tail: "data"});
            expect(layoutBlockers(trsdos)).to.eql([]);
            expect(evaluateTrsdosWriteGate(trsdos).access).to.equal(TrsdosWriteAccess.WRITABLE);
            const before = cylinderBytes(overlay, 40);
            expect(before.size).to.be.greaterThan(0);
            const writer = makeWriter();
            const contents = makeContents(3*256);
            writer.addFile(name("PROBE/TXT"), contents);
            const newTrsdos = writer.flush();
            expect(newTrsdos.readFile(getFile(newTrsdos, "PROBE/TXT"))).to.eql(contents);
            expect(cylinderBytes(overlay, 40)).to.eql(before);
            expect(problems(newTrsdos)).to.eql([]);
        });

        it(`writes a ${label} disk whose 41st cylinder has IDs for another cylinder but holds only filler`, () => {
            const {trsdos} = makeDdFixture(layout, {tail: "foreignBlank"});
            expect(trsdos.geometry.cylinderCount).to.equal(41);
            expect(layoutBlockers(trsdos)).to.eql([]);
            expect(evaluateTrsdosWriteGate(trsdos).access).to.equal(TrsdosWriteAccess.WRITABLE);
        });

        it(`refuses a ${label} disk whose 41st cylinder has IDs for another cylinder and holds data`, () => {
            const {trsdos} = makeDdFixture(layout, {tail: "foreignData"});
            expect(layoutBlockers(trsdos)).to.have.length(1);
            expect(layoutBlockers(trsdos)[0]).to.contain("cylinder 40 might not be empty");
        });

        it(`refuses a ${label} disk whose GAT has free space past the end it gives`, () => {
            // The 41st cylinder's lump free in the GAT (and not locked out), as if the DOS counted it.
            const lastLump = layout.pDensity ? 70 : 40;
            const freeByte = (0xFF << layout.granulesPerLump) & 0xFF;
            const {trsdos} = makeDdFixture(layout, {tail: "blank", patch: gat => {
                gat[lastLump] = freeByte;
                if (!layout.pDensity) {
                    gat[0x60 + lastLump] = freeByte;
                }
            }});
            expect(layoutBlockers(trsdos)).to.eql([`This disk's size isn't proven (${source} says 40 cylinders, but ` +
                "the GAT uses cylinder 40), so writing it isn't supported."]);
        });

        it(`never allocates past the GAT's end on a ${label} disk, even when the disk fills up`, () => {
            const {overlay, trsdos, makeWriter} = makeDdFixture(layout, {tail: "blank"});
            const before = cylinderBytes(overlay, 40);
            expect(before.size).to.be.greaterThan(0);
            const oldGat = readBytes(overlay, trsdos.getGatPosition()).slice();
            const writer = makeWriter();
            // Files of 16 granules until there's no room.
            const fileSize = 16*trsdos.sectorsPerGranule*256;
            let added = 0;
            expect(() => {
                for (; added < 100; added++) {
                    writer.addFile(name(`FILL${added}/DAT`), makeContents(fileSize, added));
                }
            }).to.throw(TrsdosWriteError);
            expect(added).to.be.greaterThan(3);
            const newTrsdos = writer.flush();
            expect(cylinderBytes(overlay, 40)).to.eql(before);
            const gat = readBytes(newTrsdos.disk, newTrsdos.getGatPosition());
            const gatLumps = layout.pDensity ? 70 : 40;
            expect([...gat.subarray(gatLumps, 0x60)]).to.eql([...oldGat.subarray(gatLumps, 0x60)]);
            expect([...gat.subarray(0xC0)]).to.eql([...oldGat.subarray(0xC0)]);
            expect(problems(newTrsdos)).to.eql([]);
            for (let i = 0; i < added; i++) {
                expect(newTrsdos.readFile(getFile(newTrsdos, `FILL${i}/DAT`))).to.eql(makeContents(fileSize, i));
            }
        });
    }

    it("reads a counts-form GAT that describes fewer cylinders than the image", () => {
        const {disk, trsdos} = makeSdFixture([], {patch: gat => gat.set([34, 34], 0xCC)});
        expect(multidosGatSize(trsdos, readBytes(trsdos.disk, trsdos.getGatPosition())))
            .to.eql({form: "counts", cylinderCount: 34});
        // The test disk's GAT has cylinder 34 free, so the GAT contradicts that size.
        expect(findTrsdosDiskSize(trsdos, disk)).to.equal("GAT byte 0xCD says 34 cylinders, but the GAT uses cylinder 34");
        expect(evaluateTrsdosWriteGate(trsdos).access).to.equal(TrsdosWriteAccess.READ_ONLY);
    });
});

describe("The boot sector's granule under MultiDOS rules", () => {
    const BOOT_POSITION = SectorPosition.make(0, 0, 0);

    /**
     * The single-density test disk with its boot file named DOS/SYS, as on MultiDOS 1.6's system disks, whose
     * directory has no BOOT/SYS. It holds the boot granule, and kill doesn't protect it by name.
     */
    function makeDosSysFixture(): { overlay: SectorOverlay, trsdos: Trsdos } {
        const {overlay, trsdos} = makeSdFixture();
        const rawName = "DOS     SYS";
        const entry = entryOf(trsdos, "BOOT/SYS");
        const sector = readBytes(overlay, entry.position).slice();
        sector.set([...rawName].map(c => c.charCodeAt(0)), entry.offset + 5);
        overlay.writeSector(entry.position, sector);
        const hit = readBytes(overlay, trsdos.getHitPosition()).slice();
        hit[entry.dec] = hashForFilename(rawName);
        overlay.writeSector(trsdos.getHitPosition(), hit);
        const renamed = decodeTrsdos(overlay);
        if (renamed === undefined) {
            throw new Error("The disk with DOS/SYS didn't decode");
        }
        return {overlay, trsdos: renamed};
    }

    /**
     * Whether the GAT marks the boot granule (lump 0, granule 0) used.
     */
    function bootGranuleUsed(trsdos: Trsdos): boolean {
        return (readBytes(trsdos.disk, trsdos.getGatPosition())[0] & 0x01) !== 0;
    }

    it("keeps the granule used when the file holding it is killed, and puts new files elsewhere", () => {
        const {overlay, trsdos} = makeDosSysFixture();
        const bootSector = readBytes(overlay, BOOT_POSITION).slice();
        const writer = new TrsdosWriter(trsdos, TrsdosRuleSet.MULTIDOS);
        writer.deleteFile(getFile(writer, "DOS/SYS"));
        const contents = makeContents(1);
        writer.addFile(name("ONEBYTE/BIN"), contents);
        const newTrsdos = writer.flush();

        expect(bootGranuleUsed(newTrsdos)).to.be.true;
        expect(readBytes(overlay, BOOT_POSITION)).to.eql(bootSector);
        const dirEntry = getFile(newTrsdos, "ONEBYTE/BIN");
        expect(newTrsdos.getFileGranuleIndexes(dirEntry)).to.not.include(0);
        expect(newTrsdos.readFile(dirEntry)).to.eql(contents);
        expect(problems(newTrsdos)).to.eql([]);
    });

    it("never gives the granule to a new file, even when the GAT says it's free", () => {
        const {overlay, trsdos} = makeDosSysFixture();
        const first = new TrsdosWriter(trsdos, TrsdosRuleSet.MULTIDOS);
        first.deleteFile(getFile(first, "DOS/SYS"));
        const emptied = first.flush();
        // Free it, as this writer's kill once did.
        const gat = readBytes(overlay, emptied.getGatPosition()).slice();
        gat[0] &= ~0x01;
        overlay.writeSector(emptied.getGatPosition(), gat);
        const freed = decodeTrsdos(overlay);
        expect(freed).to.not.be.undefined;
        expect(bootGranuleUsed(freed!)).to.be.false;
        const bootSector = readBytes(overlay, BOOT_POSITION).slice();

        const writer = new TrsdosWriter(freed!, TrsdosRuleSet.MULTIDOS);
        writer.addFile(name("ONEBYTE/BIN"), makeContents(1));
        writer.addFile(name("ZEROS/BIN"), new Uint8Array(3000));
        const newTrsdos = writer.flush();

        expect(readBytes(overlay, BOOT_POSITION)).to.eql(bootSector);
        for (const fileName of ["ONEBYTE/BIN", "ZEROS/BIN"]) {
            expect(newTrsdos.getFileGranuleIndexes(getFile(newTrsdos, fileName))).to.not.include(0);
        }
    });

    it("gives the granule back to the killed file when it's restored", () => {
        const {trsdos} = makeDosSysFixture();
        const first = new TrsdosWriter(trsdos, TrsdosRuleSet.MULTIDOS);
        first.deleteFile(getFile(first, "DOS/SYS"));
        const emptied = first.flush();
        const deleted = findTrsdosDeletedFiles(emptied).files.find(file => file.dirEntry.getFilename("/") === "DOS/SYS");
        expect(deleted).to.not.be.undefined;

        const writer = new TrsdosWriter(emptied, TrsdosRuleSet.MULTIDOS);
        writer.restoreFile(deleted!);
        const newTrsdos = writer.flush();
        expect(newTrsdos.getFileGranuleIndexes(getFile(newTrsdos, "DOS/SYS"))).to.eql([0]);
        expect(bootGranuleUsed(newTrsdos)).to.be.true;
    });
});

describe("The TRSDOS 2.3 hash floor", () => {
    it("doesn't decode a 2.3-layout disk whose only entry is not DIR/SYS", () => {
        const disk = makeTrsdos23TestDisk([
            {name: "HELLO/BAS", extents: [{lump: 5, granuleOffset: 0, granuleCount: 2}], size: 2000},
        ]);
        const trsdos = decodeTrsdos(disk);
        expect(trsdos).to.not.be.undefined;
        // Erase DIR/SYS and BOOT/SYS, leaving only HELLO/BAS.
        const overlay = new SectorOverlay(disk);
        const hit = readBytes(overlay, trsdos!.getHitPosition()).slice();
        for (const slot of trsdos!.getDirectory().slots) {
            if (slot.dirEntry.getFilename("/") !== "HELLO/BAS") {
                const {sectorPosition, offset} = trsdos!.getDirEntryLocation(slot.hitIndex);
                const sector = readBytes(overlay, sectorPosition).slice();
                sector.fill(0, offset, offset + trsdos!.dirEntryLength);
                overlay.writeSector(sectorPosition, sector);
                hit[slot.hitIndex] = 0;
            }
        }
        overlay.writeSector(trsdos!.getHitPosition(), hit);
        expect(decodeTrsdos(overlay)).to.be.undefined;
    });
});

/**
 * The data-disk boot code after the 3-byte prefix that the FORMATs of MultiDOS 4.01 to 6.20 and of Esoteric write,
 * which names the disk "MultiDOS or Esoteric".
 */
const STUB_4_01 = [0xCD, 0x0B, 0x00, 0x11, 0x10, 0x00, 0x19, 0x7E, 0x23, 0xCD, 0x33, 0x00, 0xB7, 0x20, 0xF8];

/**
 * The double-sided test disk as MultiDOS 2.10's FORMAT leaves it (the 1.7 stub with 0xFF at GAT 0xCB), or as
 * MultiDOS 4.01's and later ones do (their own stub).
 *
 * @param release which FORMAT.
 */
function makeLaterFixture(release: "2.10" | "4.01") {
    const {disk} = makeDdFixture(DS_LAYOUT, {patch: gat => gat[0xCB] = 0xFF});
    if (release === "4.01") {
        const boot = new Uint8Array(256);
        boot.set([0x81, 0xFE, DS_LAYOUT.dirLump, ...STUB_4_01]);
        const setup = new SectorOverlay(disk);
        setup.writeSector(SectorPosition.make(0, 0, 0), boot);
        setup.commit();
    }
    const overlay = new SectorOverlay(disk);
    const trsdos = decodeTrsdos(overlay);
    if (trsdos === undefined) {
        throw new Error("The test disk didn't decode");
    }
    const ruleSet = identifyTrsdosRuleSet(trsdos).ruleSet;
    if (ruleSet === undefined) {
        throw new Error("The test disk has no rule set");
    }
    return {disk, overlay, trsdos, makeWriter: () => new TrsdosWriter(trsdos, ruleSet)};
}

describe("TrsdosWriter under MultiDOS 2.10's rules", () => {
    it("names the disk and writes it under them", () => {
        const {trsdos} = makeLaterFixture("2.10");
        expect(trsdos.nameAndVersion).to.equal("MultiDOS 2.10");
        expect(identifyTrsdosRuleSet(trsdos).ruleSet).to.equal(TrsdosRuleSet.MULTIDOS_2_10);
        expect(evaluateTrsdosWriteGate(trsdos).access).to.equal(TrsdosWriteAccess.WRITABLE);
    });

    it("adds a file with the date in bytes 1 and 2, the blank update password, and a time stamp in 18 and 19", () => {
        const {trsdos, makeWriter} = makeLaterFixture("2.10");
        const writer = makeWriter();
        const contents = makeContents(700);
        writer.addFile(name("NEWFILE/DAT"), contents, {date: new Date(1987, 11, 4, 15, 31)});
        const newTrsdos = writer.flush();
        const entry = entryOf(newTrsdos, "NEWFILE/DAT");
        // As MultiDOS 2.10's own SAVE wrote PROG1/BAS at 15:31 on 12/04/87: 0C 27 ... 96 42 7B E7.
        expect([...entry.bytes.subarray(0, 3)]).to.eql([0x10, 0x0C, 0x27]);
        expect([...entry.bytes.subarray(16, 20)]).to.eql([0x96, 0x42, 0x7B, 0xE7]);
        expect(multidosReservedDecs(trsdos)).to.not.include(entry.dec);
        expect(newTrsdos.readFile(getFile(newTrsdos, "NEWFILE/DAT"))).to.eql(contents);
        expect(problems(newTrsdos)).to.eql([]);
    });

    it("adds a file with no date as zeros, and refuses a year that the time stamp can't hold", () => {
        const {makeWriter} = makeLaterFixture("2.10");
        const writer = makeWriter();
        expect(() => writer.addFile(name("LATE/DAT"), makeContents(10), {date: new Date(2012, 0, 1)}))
            .to.throw(TrsdosWriteError, "give a date from 1980 to 2011");
        writer.addFile(name("UNDATED/DAT"), makeContents(10));
        const entry = entryOf(writer.flush(), "UNDATED/DAT").bytes;
        expect([entry[1], entry[2], entry[16], entry[17], entry[18], entry[19]]).to.eql([0, 0, 0x96, 0x42, 0, 0]);
    });

    it("kills a file by clearing bit 4 of byte 0, as 2.10's KILL does", () => {
        const {trsdos, makeWriter} = makeLaterFixture("2.10");
        const writer = makeWriter();
        const hello = entryOf(trsdos, "HELLO/BAS");
        writer.deleteFile(getFile(writer, "HELLO/BAS"));
        const newTrsdos = writer.flush();
        const after = readBytes(newTrsdos.disk, hello.position).slice(hello.offset, hello.offset + 32);
        const expected = hello.bytes.slice();
        expected[0] &= ~0x10;
        expect(after).to.eql(expected);
    });

    it("refuses passwords and dates in attrib, and keeps a replaced file's bytes", () => {
        const {makeWriter} = makeLaterFixture("2.10");
        const writer = makeWriter();
        const hello = getFile(writer, "HELLO/BAS");
        expect(() => writer.setAttributes(hello, {updatePassword: "SECRET"})).to.throw(TrsdosWriteError, "passwords");
        expect(() => writer.setAttributes(hello, {date: new Date(1987, 1, 20)})).to.throw(TrsdosWriteError, "date");
        const result = writer.replaceFile(hello, makeContents(300), {date: new Date(1987, 1, 1)});
        expect(result.warning).to.include("date was ignored");
    });
});

describe("TrsdosWriter under the rules of MultiDOS 4.01 and later", () => {
    it("names a data disk that their FORMATs made, and writes it under them", () => {
        const {trsdos} = makeLaterFixture("4.01");
        expect(trsdos.nameAndVersion).to.equal("MultiDOS or Esoteric");
        expect(identifyTrsdosRuleSet(trsdos).ruleSet).to.equal(TrsdosRuleSet.MULTIDOS_4);
        expect(evaluateTrsdosWriteGate(trsdos).access).to.equal(TrsdosWriteAccess.WRITABLE);
        expect(layoutBlockers(trsdos, TrsdosRuleSet.MULTIDOS)).to.have.length(1);
    });

    it("adds a file with the blank password in bytes 1 and 2 and the date and time in 16 to 19", () => {
        const {trsdos, makeWriter} = makeLaterFixture("4.01");
        const writer = makeWriter();
        const contents = makeContents(1000);
        writer.addFile(name("NEWFILE/DAT"), contents, {date: new Date(2025, 11, 4, 15, 36, 2)});
        const newTrsdos = writer.flush();
        const entry = entryOf(newTrsdos, "NEWFILE/DAT");
        // As MultiDOS 4.01's own SAVE wrote PROG1/BAS at 15:36:02 on 12/04/25: 96 42 ... 5B 84 7C 81.
        expect([...entry.bytes.subarray(0, 3)]).to.eql([0x10, 0x96, 0x42]);
        expect([...entry.bytes.subarray(16, 20)]).to.eql([0x5B, 0x84, 0x7C, 0x81]);
        expect(multidos4ReservedDecs(trsdos)).to.not.include(entry.dec);
        expect(newTrsdos.readFile(getFile(newTrsdos, "NEWFILE/DAT"))).to.eql(contents);
        expect(problems(newTrsdos)).to.eql([]);
    });

    it("adds a file with no date as zeros in 16 to 19, and refuses a year past 2043", () => {
        const {makeWriter} = makeLaterFixture("4.01");
        const writer = makeWriter();
        expect(() => writer.addFile(name("LATE/DAT"), makeContents(10), {date: new Date(2044, 0, 1)}))
            .to.throw(TrsdosWriteError, "give a date from 1980 to 2043");
        writer.addFile(name("UNDATED/DAT"), makeContents(10));
        const entry = entryOf(writer.flush(), "UNDATED/DAT").bytes;
        expect([...entry.subarray(1, 3)]).to.eql([0x96, 0x42]);
        expect([...entry.subarray(16, 20)]).to.eql([0, 0, 0, 0]);
    });

    it("kills a file by clearing bit 4 of byte 0, as 4.01's KILL does", () => {
        const {trsdos, makeWriter} = makeLaterFixture("4.01");
        const writer = makeWriter();
        const hello = entryOf(trsdos, "HELLO/BAS");
        writer.deleteFile(getFile(writer, "HELLO/BAS"));
        const newTrsdos = writer.flush();
        const after = readBytes(newTrsdos.disk, hello.position).slice(hello.offset, hello.offset + 32);
        const expected = hello.bytes.slice();
        expected[0] &= ~0x10;
        expect(after).to.eql(expected);
    });

    it("keeps the slots of 4.01's Basic overlays and of the hard disk residents free of new files", () => {
        const {trsdos} = makeLaterFixture("4.01");
        const decs = [...reservedDecs(trsdos, TrsdosRuleSet.MULTIDOS_4)];
        expect(decs).to.include.members([...multidosReservedDecs(trsdos), 0x40, 0x43, 0x44, 0x64, 0x65]);
        // A 16-sector directory has no sector 24.
        expect(decs).to.not.include(0x38);
        expect([...reservedDecs(trsdos, TrsdosRuleSet.MULTIDOS_2_10)].sort((a, b) => a - b))
            .to.eql(multidosReservedDecs(trsdos).sort((a, b) => a - b));
    });

    it("packs the date and time as MS-DOS does, high byte first", () => {
        expect(multidos4DateWords(undefined)).to.eql({bytes16And17: 0, bytes18And19: 0});
        // 0x5B77 is 11/23/2025, as on a file that trs80-tool added and MultiDOS 4.01's DIR shows as 11/23/25.
        expect(multidos4DateWords(new Date(2025, 10, 23))).to.eql({bytes16And17: 0x775B, bytes18And19: 0});
    });
});

describe("MultiDOS's resident on a Model I double-density disk", () => {
    /**
     * A Model I double-density disk: a single-density boot track of 10 sectors, then 18-sector cylinders of three
     * 6-sector granules, with the resident file in DEC 0xEF claiming all three granules of cylinder 0 and two of
     * cylinder 1 for 26 sectors, as on MultiDOS 2.10's and 5.10's Model I disks.
     *
     * @param residentName the resident's raw name.
     */
    function makeModel1DdFixture(residentName: string) {
        const layout: DdLayout = {
            pDensity: false, sdBootTrack: true, sides: 1, allocSides: 1, sectorsPerGranule: 6, granulesPerLump: 3,
            dirLump: 17, dirGranules: 3, lumpCount: 40,
        };
        return makeDdFixture(layout, {
            usedGranules: [[0, 1], [0, 2], [1, 0], [1, 1]],
            extraFiles: [{rawName: residentName, dec: 0xEF, flags: 0x5F, size: 26*256, fill: undefined,
                extent: {lump: 0, granule: 0, granuleCount: 5}}],
        });
    }

    it("reads SYSRES/SYS without the sectors that the single-density boot track doesn't have", () => {
        const {trsdos} = makeModel1DdFixture("SYSRES  SYS");
        const sysres = getFile(trsdos, "SYSRES/SYS");
        const positions = trsdos.getFileSectorPositions(sysres);
        // Sectors 0-9 of the boot track and the first 8 of cylinder 1, not sectors 10-17 of cylinder 0.
        expect(positions.filter(position => position.cylinderNumber === 0).map(position => position.sectorNumber))
            .to.eql([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
        expect(positions.filter(position => position.cylinderNumber === 1)).to.have.length(8);
        expect(trsdos.readFileWithDamage(sysres).damage.isDamaged()).to.be.false;
        expect(problems(trsdos)).to.eql([]);
    });

    it("still counts the missing sectors of a file that isn't the resident", () => {
        const {trsdos} = makeModel1DdFixture("OTHER   SYS");
        const damage = trsdos.readFileWithDamage(getFile(trsdos, "OTHER/SYS")).damage;
        expect(damage.missingSectors).to.have.length(8);
    });
});

/**
 * The disk of {@link makeLaterFixture}, with HELLO/BAS's bytes 1 and 2 and 16 to 19 set as given, decoded again.
 *
 * @param release which FORMAT made the disk.
 * @param bytes1And2 HELLO/BAS's bytes 1 and 2.
 * @param bytes16To19 HELLO/BAS's bytes 16 to 19.
 */
function makeDatedFixture(release: "2.10" | "4.01", bytes1And2: number[], bytes16To19: number[]): Trsdos {
    const {disk, trsdos} = makeLaterFixture(release);
    const hello = entryOf(trsdos, "HELLO/BAS");
    const sector = readBytes(disk, hello.position).slice();
    sector.set(bytes1And2, hello.offset + 1);
    sector.set(bytes16To19, hello.offset + 16);
    const setup = new SectorOverlay(disk);
    setup.writeSector(hello.position, sector);
    setup.commit();
    const decoded = decodeTrsdos(disk);
    if (decoded === undefined) {
        throw new Error("The test disk didn't decode");
    }
    return decoded;
}

/**
 * An entry's date and time, as [year, month, day, hour, minute].
 */
function when(entry: TrsdosDirEntry): (number | undefined)[] {
    return [entry.year, entry.month, entry.day, entry.hour, entry.minute];
}

describe("Time stamps on MultiDOS 2.10", () => {
    it("reads the time from bytes 18 and 19, and no access password", () => {
        // HELP/CMD on 2.10's system disks, which DIR shows as 09/07/87 16:02.
        const trsdos = makeDatedFixture("2.10", [0x09, 0x3F], [0x96, 0x42, 0x80, 0x47]);
        expect(trsdos.dateForm).to.equal(TrsdosDateForm.MULTIDOS_2_10);
        expect(trsdos.hasTimeStamps).to.be.false;
        const hello = getFile(trsdos, "HELLO/BAS");
        expect(when(hello)).to.eql([1987, 9, 7, 16, 2]);
        expect(hello.updatePassword).to.equal(TRSDOS_BLANK_PASSWORD_HASH);
        expect(hello.accessPassword).to.be.undefined;
    });

    it("takes the year's high bits from the stamp, as the DOS does", () => {
        // CAT/CMD on the Model 4 double-sided disk: byte 2 says 1982, and DIR shows 10/31/90 23:54.
        expect(when(getFile(makeDatedFixture("2.10", [0x0A, 0xFA], [0x96, 0x42, 0xBE, 0xCA]), "HELLO/BAS")))
            .to.eql([1990, 10, 31, 23, 54]);
        // A password hash where the stamp goes: DIR shows 10/25/87 18:50 and 10/25/03 05:20.
        expect(when(getFile(makeDatedFixture("2.10", [0x0A, 0xCF], [0x96, 0x42, 0x96, 0x42]), "HELLO/BAS")))
            .to.eql([1987, 10, 25, 18, 50]);
        expect(when(getFile(makeDatedFixture("2.10", [0x0A, 0xCF], [0x96, 0x42, 0x2A, 0x91]), "HELLO/BAS")))
            .to.eql([2003, 10, 25, 5, 20]);
    });

    it("dates system files too", () => {
        const trsdos = makeDatedFixture("2.10", [0x09, 0x3F], [0x96, 0x42, 0x80, 0x47]);
        const system = trsdos.getDirectory().slots.map(slot => slot.dirEntry).find(entry => entry.isSystemFile());
        expect(system).to.not.be.undefined;
        // The test disk's system files have 09/01/81 and blank hashes, which as a stamp is 18:50.
        expect(when(system!)).to.eql([1981, 9, 1, 18, 50]);
    });

    it("gives no time for a stamp that isn't one, and keeps the date", () => {
        // DIR shows 09/07/11 31:63.
        expect(when(getFile(makeDatedFixture("2.10", [0x09, 0x3F], [0x96, 0x42, 0xFF, 0xFF]), "HELLO/BAS")))
            .to.eql([1987, 9, 7, undefined, undefined]);
    });

    it("leaves MultiDOS 2.00's entries as they were", () => {
        // 2.00's data disks have the 1.7 stub and a zero GAT byte.
        const {disk, trsdos} = makeDdFixture(DS_LAYOUT, {patch: gat => gat[0xCB] = 0x00});
        expect(trsdos.nameAndVersion).to.not.equal("MultiDOS 2.10");
        expect(trsdos.dateForm).to.equal(TrsdosDateForm.BYTES_1_AND_2);
        const hello = entryOf(trsdos, "HELLO/BAS");
        const sector = readBytes(disk, hello.position).slice();
        sector.set([0x09, 0x3F], hello.offset + 1);
        sector.set([0x96, 0x42, 0x80, 0x47], hello.offset + 16);
        const setup = new SectorOverlay(disk);
        setup.writeSector(hello.position, sector);
        setup.commit();
        const entry = getFile(decodeTrsdos(disk)!, "HELLO/BAS");
        expect(when(entry)).to.eql([1987, 9, 7, undefined, undefined]);
        expect(entry.accessPassword).to.equal(0x4780);
    });

    it("reads back the date and time that the writer gives a file", () => {
        const {makeWriter} = makeLaterFixture("2.10");
        const writer = makeWriter();
        writer.addFile(name("DATED/TXT"), makeContents(10), {date: new Date(2003, 9, 25, 14, 7)});
        writer.addFile(name("UNDATED/TXT"), makeContents(10));
        const newTrsdos = writer.flush();
        expect(when(getFile(newTrsdos, "DATED/TXT"))).to.eql([2003, 10, 25, 14, 7]);
        expect(getFile(newTrsdos, "UNDATED/TXT").hasDate()).to.be.false;
    });
});

describe("Dates on MultiDOS 4.01 and later", () => {
    it("reads the date and time from bytes 16 to 19 and the password from bytes 1 and 2", () => {
        // What MultiDOS 4.01's SAVE wrote at 15:36:02 on 12/04/25.
        const trsdos = makeDatedFixture("4.01", [0x96, 0x42], [0x5B, 0x84, 0x7C, 0x81]);
        expect(trsdos.dateForm).to.equal(TrsdosDateForm.MULTIDOS_4);
        const hello = getFile(trsdos, "HELLO/BAS");
        expect(when(hello)).to.eql([2025, 12, 4, 15, 36]);
        expect(hello.accessPassword).to.equal(TRSDOS_BLANK_PASSWORD_HASH);
        expect(hello.updatePassword).to.be.undefined;
    });

    it("ignores bit 15 of the date, and reads zeros as no date", () => {
        // BOOT/SYS's date from 4.01's FORMAT on 12/04/25.
        const flagged = getFile(makeDatedFixture("4.01", [0xFF, 0xFF], [0xDB, 0x84, 0x00, 0x00]), "HELLO/BAS");
        expect(when(flagged)).to.eql([2025, 12, 4, 0, 0]);
        const undated = getFile(makeDatedFixture("4.01", [0x96, 0x42], [0, 0, 0, 0]), "HELLO/BAS");
        expect(undated.year).to.be.undefined;
        expect(undated.hasDate()).to.be.false;
    });

    it("reads back the date and time that the writer gives a file", () => {
        const {makeWriter} = makeLaterFixture("4.01");
        const writer = makeWriter();
        writer.addFile(name("DATED/TXT"), makeContents(10), {date: new Date(2025, 11, 4, 15, 36, 2)});
        writer.addFile(name("UNDATED/TXT"), makeContents(10));
        const newTrsdos = writer.flush();
        expect(when(getFile(newTrsdos, "DATED/TXT"))).to.eql([2025, 12, 4, 15, 36]);
        expect(getFile(newTrsdos, "UNDATED/TXT").hasDate()).to.be.false;
    });

    it("changes a file's flags without taking its date for an update password", () => {
        const {makeWriter} = makeLaterFixture("4.01");
        const writer = makeWriter();
        writer.addFile(name("DATED/TXT"), makeContents(10), {date: new Date(2025, 11, 4, 15, 36, 2)});
        const second = new TrsdosWriter(writer.flush(), TrsdosRuleSet.MULTIDOS_4);
        second.setAttributes(getFile(second, "DATED/TXT"), {invisible: true});
        // findFile() leaves out invisible files.
        const entry = second.flush().getDirectory().files.find(file => file.getFilename("/") === "DATED/TXT");
        expect(entry?.isHidden()).to.be.true;
        expect(when(entry!)).to.eql([2025, 12, 4, 15, 36]);
    });
});

describe("What attrib changes on MultiDOS", () => {
    it("says that 2.10 keeps a time stamp where the access password would go", () => {
        const later = makeDdFixture(DS_LAYOUT, {patch: gat => gat[0xCB] = 0xFF}).trsdos;
        expect(later.nameAndVersion).to.equal("MultiDOS 2.10");
        expect(trsdosAccessPasswordHoldsTimeStamp(later)).to.be.true;
        const older = makeDdFixture(DS_LAYOUT).trsdos;
        expect(older.nameAndVersion).to.not.equal("MultiDOS 2.10");
        expect(trsdosAccessPasswordHoldsTimeStamp(older)).to.be.false;
    });

    it("offers only what setAttributes takes", () => {
        for (const [gatByte, ruleSet] of [[0x00, TrsdosRuleSet.MULTIDOS], [0xFF, TrsdosRuleSet.MULTIDOS_2_10]] as const) {
            const {trsdos} = makeDdFixture(DS_LAYOUT, {patch: gat => gat[0xCB] = gatByte});
            expect(trsdosAttributeAbilities(trsdos, ruleSet)).to.eql(
                {updatePassword: false, accessPassword: false, date: false, dateYears: undefined});
            const writer = new TrsdosWriter(trsdos, ruleSet);
            const hello = getFile(writer, "HELLO/BAS");
            expect(() => writer.setAttributes(hello, {updatePassword: "SECRET"})).to.throw(TrsdosWriteError);
            expect(() => writer.setAttributes(hello, {accessPassword: "SECRET"})).to.throw(TrsdosWriteError);
            expect(() => writer.setAttributes(hello, {date: new Date(1985, 9, 25)})).to.throw(TrsdosWriteError);
            writer.setAttributes(hello, {invisible: true, protectionLevel: 5});
        }
    });
});
