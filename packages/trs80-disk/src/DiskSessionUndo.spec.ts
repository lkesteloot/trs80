import {describe, expect, it} from "vitest";
import {createHardDisk} from "./DiskCreate.js";
import {DiskSession, MAX_UNDO_STATES} from "./DiskSession.js";

// The undo command's own tests are in trs80-tool. These are for a hard disk, whose image is big enough that the
// history can't hold a copy of it for each step.

/**
 * Make a session with a 40 MB hard disk with no partitions, which counts as saved.
 *
 * @param warnings where to put the session's warnings.
 */
function makeHardDiskSession(warnings: string[]): DiskSession {
    const session = DiskSession.fromBinary("hard.hdv", undefined, {warn: message => warnings.push(message)});
    createHardDisk(session, {dos: undefined, heads: 8, cylinders: 640, partitions: undefined, model: undefined,
        name: undefined, date: undefined, force: false});
    session.markSaved();
    return session;
}

/** The byte that the session's hard disk starts a cylinder with. */
function readMark(session: DiskSession, cylinder: number): number {
    return session.hardDisk.readSector(cylinder, 0, 0)![0];
}

/**
 * Fill the first sector of a cylinder, as one undoable step.
 */
async function writeMark(session: DiskSession, cylinder: number, value: number): Promise<void> {
    await session.runUndoable("mark " + value, () =>
        session.hardDisk.writeSector(cylinder, 0, 0, new Uint8Array(256).fill(value)));
}

describe("undo on a hard disk", () => {
    it("keeps as many steps as on a floppy", async () => {
        const warnings: string[] = [];
        const session = makeHardDiskSession(warnings);
        expect(session.hardDisk.binary.length).to.be.greaterThan(40_000_000);
        const original = new Uint8Array(session.hardDisk.binary);
        for (let i = 1; i <= MAX_UNDO_STATES; i++) {
            await writeMark(session, 500 + i % 3, i);
        }
        const changed = new Uint8Array(session.hardDisk.binary);
        expect(session.getHistory().position).to.equal(MAX_UNDO_STATES);
        expect(warnings).to.eql([]);

        // One step back changes only the last mark (step 100 was on cylinder 501, and so was step 97).
        session.undo();
        expect(readMark(session, 501)).to.equal(97);
        expect(readMark(session, 500)).to.equal(99);

        session.goToHistoryPosition(0);
        expect(session.hasChanges()).to.equal(false);
        expect(Buffer.compare(session.hardDisk.binary, original)).to.equal(0);
        session.goToHistoryPosition(MAX_UNDO_STATES);
        expect(Buffer.compare(session.hardDisk.binary, changed)).to.equal(0);
    });

    it("drops the oldest steps when they replace too much of the disk, and says so once", async () => {
        const warnings: string[] = [];
        const session = makeHardDiskSession(warnings);
        const {cylinderCount, headCount, sectorsPerTrack} = session.hardDisk.getGeometry();
        for (let i = 1; i <= 10; i++) {
            await session.runUndoable("fill " + i, () => {
                const data = new Uint8Array(256).fill(i);
                for (let cylinder = 1; cylinder < cylinderCount; cylinder++) {
                    for (let head = 0; head < headCount; head++) {
                        for (let sector = 0; sector < sectorsPerTrack; sector++) {
                            session.hardDisk.writeSector(cylinder, head, sector, data);
                        }
                    }
                }
            });
        }
        expect(warnings).to.have.length(1);
        expect(warnings[0]).to.contain("can no longer be undone");
        const position = session.getHistory().position;
        expect(position).to.be.greaterThan(1).and.lessThan(10);

        // What's left still works, and revert goes past it.
        session.goToHistoryPosition(0);
        expect(readMark(session, 1)).to.equal(10 - position);
        session.revert();
        expect(session.hasChanges()).to.equal(false);
    });
});
