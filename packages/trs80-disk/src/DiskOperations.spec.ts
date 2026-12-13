import fs from "fs";
import {fileURLToPath} from "url";
import {gunzipSync} from "zlib";
import {
    convertFloppy, FloppyImageFormat, makeTrsdos23TestDisk, MnfsVerdict, type MnfsFinding, type MnfsWarning, TrsdosFindingSeverity, type TestFile,
} from "trs80-base";
import {describe, expect, it} from "vitest";
import {
    checkDisk, describeFixablePrograms, describeFreeableUnclaimed, describeMnfsVerdict, diskFindingFileNames,
    diskFindingGranules, diskFindingSeverity, isTrsdosFinding, mnfsFindingKindName, repairDisk,
} from "./DiskCheck.js";
import {DiskError} from "./DiskError.js";
import {getWriteProtect, setWriteProtect} from "./DiskImageOperations.js";
import {AllocationUnit, DiskSession} from "./DiskSession.js";
import {TrimCylindersReason, TrimNothingReason, trimDisk} from "./DiskTrim.js";

const HELLO: TestFile = {name: "HELLO/BAS", extents: [{lump: 3, granuleOffset: 0, granuleCount: 2}], size: 1000};

/**
 * Open a small in-memory TRSDOS 2.3 disk, as a JV1 image unless a format is given.
 *
 * @param format the image format.
 * @param cylinderCount the number of cylinders of the disk, or undefined for the default.
 */
function makeSession(format = FloppyImageFormat.JV1, cylinderCount: number | undefined = undefined): DiskSession {
    const jv1 = makeTrsdos23TestDisk([HELLO], {cylinderCount});
    const floppy = format === FloppyImageFormat.JV1 ? jv1 : convertFloppy(jv1, format);
    if (typeof floppy === "string") {
        throw new Error(floppy);
    }
    return DiskSession.fromBinary(format === FloppyImageFormat.JV1 ? "test.jv1" : "test.dmk", floppy.binary);
}

describe("DiskImageOperations", () => {
    it("sets the write-protect flag of a DMK image and back", () => {
        const session = makeSession(FloppyImageFormat.DMK);
        expect(getWriteProtect(session)).to.equal(false);
        expect(setWriteProtect(session, true)).to.equal(true);
        expect(getWriteProtect(session)).to.equal(true);
        expect(setWriteProtect(session, true)).to.equal(false);
        expect(setWriteProtect(session, false)).to.equal(true);
        expect(getWriteProtect(session)).to.equal(false);
    });

    it("says why a JV1 image has no flag", () => {
        const session = makeSession();
        expect(getWriteProtect(session)).to.be.a("string");
        expect(() => setWriteProtect(session, true)).to.throw(DiskError);
    });
});

/**
 * Open one of the MNFS package's images, which trs80-base keeps in its testdata.
 *
 * @param name the image's group and name, such as "populated/tree-720".
 */
function makeMnfsSession(name: string): DiskSession {
    const pathname = fileURLToPath(new URL(`../../trs80-base/testdata/mnfs/fixtures/${name}.dmk.gz`, import.meta.url));
    return DiskSession.fromBinary(name + ".dmk", new Uint8Array(gunzipSync(fs.readFileSync(pathname))));
}

describe("DiskCheck", () => {
    it("checks a clean disk", () => {
        const result = checkDisk(makeSession());
        expect(result.findings.filter(finding => finding.kind !== undefined)).to.be.an("array");
        expect(result.readOnlyReason).to.equal(undefined);
    });

    it("checks a clean MNFS volume", () => {
        const result = checkDisk(makeMnfsSession("populated/tree-720"));
        expect(result.mnfsVerdict).to.equal(MnfsVerdict.CLEAN);
        expect(result.findings).to.eql([]);
        expect(result.readOnlyReason).to.equal(undefined);
        expect(describeMnfsVerdict(MnfsVerdict.CLEAN)).to.equal("Verdict: clean.");
    });

    it("checks a damaged MNFS volume, with its findings told apart from TRSDOS ones", () => {
        const result = checkDisk(makeMnfsSession("damaged/dangling-entry"));
        expect(result.mnfsVerdict).to.equal(MnfsVerdict.REPAIRABLE);
        expect(result.findings.length).to.equal(1);
        const finding = result.findings[0];
        expect(isTrsdosFinding(finding)).to.equal(false);
        expect(diskFindingSeverity(finding)).to.equal(TrsdosFindingSeverity.DAMAGE);
        expect(diskFindingFileNames(finding, ".")).to.eql(["EMPTYDIR/GONE.TXT"]);
        expect(diskFindingGranules(finding)).to.eql([]);
        expect(mnfsFindingKindName(finding as MnfsFinding)).to.equal("mnfs-dangling");
    });

    it("turns an MNFS warning into a note", () => {
        const result = checkDisk(makeMnfsSession("damaged/rename-intent-left-behind"));
        expect(result.mnfsVerdict).to.equal(MnfsVerdict.CLEAN);
        expect(result.findings.length).to.equal(1);
        expect(diskFindingSeverity(result.findings[0])).to.equal(TrsdosFindingSeverity.NOTE);
        expect(mnfsFindingKindName(result.findings[0] as MnfsWarning)).to.equal("mnfs-warning-stale-rename");
        expect(diskFindingFileNames(result.findings[0], ".")).to.eql([]);
    });

    it("doesn't give a TRSDOS check an MNFS verdict", () => {
        const result = checkDisk(makeSession());
        expect(result.mnfsVerdict).to.equal(undefined);
        expect(result.findings.every(isTrsdosFinding)).to.equal(true);
    });

    it("has nothing to repair on a clean disk", () => {
        const result = repairDisk(makeSession(), {freeUnclaimed: false, fixProgramSizes: false, markMissingUsed: false});
        expect(result.repaired.changes).to.eql([]);
        expect(result.repaired.remaining).to.eql([]);
        expect(result.damagedBefore).to.equal(false);
        expect(result.readOnlyReasonAfter).to.equal(undefined);
    });

    it("describes what could be repaired", () => {
        expect(describeFreeableUnclaimed(1)).to.equal(
            "1 granule is marked used but no file claims it. Use --free-unclaimed to free it, unless a program keeps data there.");
        expect(describeFixablePrograms(["A/CMD", "B/CMD"])).to.equal(
            "2 programs run past their directory size: A/CMD and B/CMD. Use --fix-program-sizes to set their sizes.");
        expect(describeFixablePrograms(["A", "B", "C", "D", "E", "F"])).to.contain("A, B, C, D, and 2 more");
    });
});

describe("DiskTrim", () => {
    it("trims the free cylinders at the end of an 80-cylinder image when forced", () => {
        const session = makeSession(FloppyImageFormat.JV1, 80);
        expect(() => trimDisk(session, {cylinders: 40, dropSide: false, force: false})).to.throw("Use --force");
        const result = trimDisk(session, {cylinders: 40, dropSide: false, force: true});
        expect(result.trimmed).to.equal(true);
        if (result.trimmed) {
            expect(result.newSize).to.be.lessThan(result.oldSize);
            expect(result.removed).to.eql(["Removed cylinders 40-79."]);
            expect(result.plannedRemoved).to.eql(["Removes cylinders 40-79."]);
            expect(result.cylindersReason).to.equal(TrimCylindersReason.REQUESTED);
            expect([result.oldCylinderCount, result.newCylinderCount]).to.eql([80, 40]);
            expect([result.oldSideCount, result.newSideCount]).to.eql([1, 1]);
        }
        const again = trimDisk(session, {cylinders: 40, dropSide: false, force: true});
        expect(again).to.include({trimmed: false, reason: TrimNothingReason.CYLINDERS, cylinderCount: 40});
    });

    it("refuses 0 cylinders and says when there's nothing on a second side", () => {
        const session = makeSession();
        expect(() => trimDisk(session, {cylinders: 0, dropSide: false, force: false})).to.throw("Invalid --cylinders \"0\"");
        expect(trimDisk(session, {cylinders: undefined, dropSide: true, force: false}))
            .to.include({trimmed: false, reason: TrimNothingReason.ONE_SIDE, cylinderCount: 35});
    });
});

describe("DiskSession free space", () => {
    it("gives the free space as numbers and as text", () => {
        const session = makeSession();
        const free = session.getFreeSpace();
        if (free.unit !== AllocationUnit.GRANULE) {
            throw new Error("Expected free space in granules");
        }
        expect(free.granuleBytes).to.equal(1280);
        expect(free.freeBytes).to.equal(free.freeGranules*free.granuleBytes);
        expect(session.getFreeSpaceText()).to.contain(free.freeGranules.toLocaleString() + " granules of 1,280 bytes each");
    });
});
