import {
    makeBlankFloppy, makeTrsdos23TestDisk, SectorPosition, TRSDOS_23_TRACK_LAYOUT, Trsdos, type TestFile,
} from "trs80-base";
import {describe, expect, it} from "vitest";
import {DiskError, DiskErrorKind} from "./DiskError.js";
import {describeSectorRuns, placeBytes} from "./DiskPlace.js";
import {DiskSession} from "./DiskSession.js";

// Tests of the engine behind the "place" command.

/** A file on cylinder 20, which the test disk's boot sector doesn't know about. */
const GAME: TestFile = {name: "GAME/CMD", extents: [{lump: 20, granuleOffset: 0, granuleCount: 2}], size: 2000};

/** The start of NEWDOS/80 3.0's boot sector, which names the DOS and points to the directory on cylinder 17. */
const NEWDOS_80_3_BOOT = [0x00, 0xFE, 0x11, 0xF3, 0x11, 0x05, 0x00, 0xD9, 0x31, 0xE0, 0x41, 0x21, 0xFF, 0x51, 0xCD, 0x47, 0x43];

/** The offset in a JV1 image of the GAT sector, on the directory cylinder (17), and of a sector. */
const SECTORS_PER_TRACK = 10;
const SECTOR_SIZE = 256;
const GAT_OFFSET = 17*SECTORS_PER_TRACK*SECTOR_SIZE;

/**
 * Open a TRSDOS 2.3 test disk with the GAME/CMD file on it.
 *
 * @param force whether the session is forced.
 * @param mutate a change to make to the image before it's opened.
 */
function makeSession(force = false, mutate?: (binary: Uint8Array) => void): DiskSession {
    const binary = makeTrsdos23TestDisk([GAME]).binary;
    mutate?.(binary);
    return DiskSession.fromBinary("test.jv1", binary, {force});
}

/**
 * Open the same disk made into a NEWDOS/80 data disk, by giving it that DOS's boot sector and GAT version.
 */
function makeNewdos80Session(): DiskSession {
    return makeSession(false, binary => {
        binary.set(NEWDOS_80_3_BOOT, 0);
        binary[GAT_OFFSET + 0xCB] = 0x82;
    });
}

/**
 * Give the boot sector the 0xFE and directory cylinder that the 2.3-family DOSes find their directory by.
 */
function pointBootSectorAtDirectory(binary: Uint8Array): void {
    binary[1] = 0xFE;
    binary[2] = 17;
}

/**
 * Read a sector of the session's floppy.
 */
function readSector(session: DiskSession, cylinder: number, side: number, sector: number): Uint8Array {
    const data = session.floppy.readSector(SectorPosition.make(cylinder, side, sector));
    if (data === undefined) {
        throw new Error("No such sector");
    }
    return data.data;
}

/**
 * Make some bytes that aren't zero, with the TRSDOS boot sector's 0xFE and directory cylinder at its
 * start if asked.
 */
function makeBytes(length: number, keepBootPointer = false): Uint8Array {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
        bytes[i] = (i*7 + 3) & 0xFF | 1;
    }
    if (keepBootPointer) {
        bytes[1] = 0xFE;
        bytes[2] = 17;
    }
    return bytes;
}

/**
 * Run a function that should throw a DiskError and return the error.
 */
function expectDiskError(run: () => void): DiskError {
    try {
        run();
    } catch (e) {
        expect(e).to.be.instanceOf(DiskError);
        return e as DiskError;
    }
    throw new Error("Expected a DiskError");
}

describe("placeBytes", () => {
    it("places five sectors on the boot granule without --force", () => {
        const session = makeSession();
        const gatBefore = readSector(session, 17, 0, 0).slice();
        const dirBefore = readSector(session, 17, 0, 1).slice();
        const bytes = makeBytes(1100);

        const result = placeBytes(session, bytes, SectorPosition.make(0, 0, 0));

        expect(result.sectors.length).to.equal(5);
        expect(result.byteCount).to.equal(1100);
        expect(result.warnings).to.eql([]);
        for (let sector = 0; sector < 4; sector++) {
            expect(Array.from(readSector(session, 0, 0, sector))).to.eql(Array.from(bytes.subarray(sector*256, sector*256 + 256)));
        }
        const last = readSector(session, 0, 0, 4);
        expect(Array.from(last.subarray(0, 76))).to.eql(Array.from(bytes.subarray(1024)));
        expect(Array.from(last.subarray(76))).to.eql(new Array(180).fill(0));
        expect(Array.from(readSector(session, 17, 0, 0))).to.eql(Array.from(gatBefore));
        expect(Array.from(readSector(session, 17, 0, 1))).to.eql(Array.from(dirBefore));
        expect(describeSectorRuns(result.sectors, false)).to.equal("cylinder 0, sectors 0-4");
    });

    it("works twice with the same arguments", () => {
        const session = makeSession(false, pointBootSectorAtDirectory);
        const bytes = makeBytes(1280, true);
        placeBytes(session, bytes, SectorPosition.make(0, 0, 0));
        const result = placeBytes(session, bytes, SectorPosition.make(0, 0, 0));
        expect(result.warnings).to.eql([]);
        expect(Array.from(readSector(session, 0, 0, 4))).to.eql(Array.from(bytes.subarray(1024)));
    });

    it("works the same on a NEWDOS/80 data disk", () => {
        const session = makeNewdos80Session();
        expect(session.fileSystem?.nameAndVersion).to.contain("NEWDOS/80");
        const bytes = makeBytes(1280, true);
        bytes.set(NEWDOS_80_3_BOOT);
        const result = placeBytes(session, bytes, SectorPosition.make(0, 0, 0));
        expect(result.sectors.length).to.equal(5);
        expect(result.warnings).to.eql([]);
        expect(session.fileSystem).to.be.instanceOf(Trsdos);
        expect(Array.from(readSector(session, 0, 0, 1))).to.eql(Array.from(bytes.subarray(256, 512)));

        // A loader without NEWDOS/80 3.0's boot code makes the disk read as another release, which isn't worth a
        // warning, since the layout is the same.
        const other = placeBytes(session, makeBytes(256, true), SectorPosition.make(0, 0, 0));
        expect(session.fileSystem?.nameAndVersion).to.not.contain("v3.0");
        expect(other.warnings).to.eql([]);
    });

    it("refuses free space, and writes it with a warning when forced", () => {
        const session = makeSession();
        const bytes = makeBytes(256, true);
        const error = expectDiskError(() => placeBytes(session, bytes, SectorPosition.make(2, 0, 3)));
        expect(error.message).to.contain("Cylinder 2, sector 3 is free");
        expect(error.message).to.contain("--force");
        expect(session.hasChanges()).to.equal(false);

        const forced = makeSession(true);
        const result = placeBytes(forced, bytes, SectorPosition.make(2, 0, 3));
        expect(result.warnings.length).to.equal(1);
        expect(result.warnings[0]).to.contain("Cylinder 2, sector 3 is free");
        expect(Array.from(readSector(forced, 2, 0, 3))).to.eql(Array.from(bytes));
    });

    it("names the file whose sectors are in the way", () => {
        const session = makeSession();
        const error = expectDiskError(() => placeBytes(session, makeBytes(1000), SectorPosition.make(20, 0, 0)));
        expect(error.message).to.contain("Cylinder 20, sectors 0-3 belong to GAME/CMD");
        expect(session.hasChanges()).to.equal(false);
    });

    it("groups the sectors of a run that crosses two causes", () => {
        const session = makeSession();
        // The file takes cylinder 20; the cylinder after it is free.
        const error = expectDiskError(() => placeBytes(session, makeBytes(256*10 + 512), SectorPosition.make(20, 0, 0)));
        expect(error.message).to.contain("Cylinder 20, sectors 0-9 belong to GAME/CMD");
        expect(error.message).to.contain("Cylinder 21, sectors 0-1 are free");
    });

    it("refuses the directory", () => {
        const session = makeSession();
        const error = expectDiskError(() => placeBytes(session, makeBytes(300), SectorPosition.make(17, 0, 2)));
        expect(error.message).to.contain("are the directory");
    });

    it("fails when the data runs off the end of the disk", () => {
        const session = makeSession(true);
        const error = expectDiskError(() => placeBytes(session, makeBytes(256*3), SectorPosition.make(34, 0, 8)));
        expect(error.message).to.contain("off the end of the disk");
        expect(session.hasChanges()).to.equal(false);
    });

    it("fails for a sector that isn't on the image", () => {
        const session = makeSession(true);
        const error = expectDiskError(() => placeBytes(session, makeBytes(10), SectorPosition.make(0, 0, 10)));
        expect(error.message).to.contain("no sector 10");
        const noCylinder = expectDiskError(() => placeBytes(session, makeBytes(10), SectorPosition.make(50, 0, 0)));
        expect(noCylinder.message).to.contain("no sector 0");
        const noSide = expectDiskError(() => placeBytes(session, makeBytes(10), SectorPosition.make(0, 1, 0)));
        expect(noSide.message).to.contain("side");
    });

    it("fails with no bytes", () => {
        const session = makeSession();
        expectDiskError(() => placeBytes(session, new Uint8Array(0), SectorPosition.make(0, 0, 0)));
    });

    it("warns when the new boot sector loses the directory pointer", () => {
        const session = makeSession(false, pointBootSectorAtDirectory);
        const oldBoot = readSector(session, 0, 0, 0);
        expect(oldBoot[1]).to.equal(0xFE);
        const result = placeBytes(session, makeBytes(256), SectorPosition.make(0, 0, 0));
        expect(result.warnings.some(warning => warning.includes("doesn't point to the directory"))).to.equal(true);
        // The disk can no longer find its directory by the boot sector, so it may read as something else.
    });

    it("doesn't warn when the new boot sector keeps the pointer", () => {
        const session = makeSession(false, pointBootSectorAtDirectory);
        const result = placeBytes(session, makeBytes(256, true), SectorPosition.make(0, 0, 0));
        expect(result.warnings).to.eql([]);
        expect(session.fileSystem).to.be.instanceOf(Trsdos);
    });

    it("doesn't warn about the boot sector when it isn't written", () => {
        const session = makeSession();
        const result = placeBytes(session, makeBytes(256, true), SectorPosition.make(0, 0, 1));
        expect(result.warnings).to.eql([]);
    });

    it("counts as a change that undo takes back", async () => {
        const session = makeSession();
        const before = readSector(session, 0, 0, 0).slice();
        expect(session.hasChanges()).to.equal(false);
        let notifications = 0;
        session.onChange(() => notifications++);

        await session.runUndoable("place", () => {
            placeBytes(session, makeBytes(512, true), SectorPosition.make(0, 0, 0));
        });
        expect(session.hasChanges()).to.equal(true);
        expect(notifications).to.equal(1);
        expect(readSector(session, 0, 0, 0)[3]).not.to.equal(before[3]);

        session.undo();
        expect(Array.from(readSector(session, 0, 0, 0))).to.eql(Array.from(before));
    });

    it("refuses a write-protected image unless forced", () => {
        const flagged = (force: boolean) => {
            const session = makeSession(force);
            session.floppy.setMountedWriteProtected(true);
            return session;
        };
        const error = expectDiskError(() => placeBytes(flagged(false), makeBytes(256, true), SectorPosition.make(0, 0, 0)));
        expect(error.kind).to.equal(DiskErrorKind.WRITE_PROTECTED);

        const forced = flagged(true);
        placeBytes(forced, makeBytes(256, true), SectorPosition.make(0, 0, 0));
        expect(forced.hasChanges()).to.equal(true);
    });

    it("writes anywhere on a disk with no file system", () => {
        const blank = makeBlankFloppy(TRSDOS_23_TRACK_LAYOUT, 35, 1);
        if (blank === undefined) {
            throw new Error("Couldn't make the blank disk");
        }
        const session = DiskSession.fromBinary("blank.dmk", blank.binary);
        expect(session.fileSystem).to.equal(undefined);
        const bytes = makeBytes(256*12);
        const result = placeBytes(session, bytes, SectorPosition.make(17, 0, 4));
        expect(result.sectors.length).to.equal(12);
        expect(result.warnings).to.eql([]);
        expect(describeSectorRuns(result.sectors, false)).to.equal("cylinder 17, sectors 4-9 and cylinder 18, sectors 0-5");
        expect(Array.from(readSector(session, 18, 0, 5))).to.eql(Array.from(bytes.subarray(11*256)));
    });
});
