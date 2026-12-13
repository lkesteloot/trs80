import {checkMnfs, Density, Mnfs, MnfsVerdict} from "trs80-base";
import {describe, expect, it} from "vitest";
import {countFilesToErase} from "./DiskCreate.js";
import {DiskError} from "./DiskError.js";
import {DiskWritePurpose, DiskSession} from "./DiskSession.js";
import {createMnfsFloppy, type CreateMnfsRequest, formatMnfsFloppy, sessionDiskIsMnfs} from "./MnfsCreate.js";

// Some volume ID, and a moment: 2026-12-12T10:30:00Z.
const VOLUME_ID = Uint8Array.from([0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef]);
const NOW = new Date("2026-12-12T10:30:00Z");

/**
 * A request for the defaults, with some changes.
 */
function request(changes: Partial<CreateMnfsRequest> = {}): CreateMnfsRequest {
    return {
        sides: undefined, cylinders: undefined, density: undefined, label: undefined, date: undefined,
        clusterSize: undefined, volumeId: VOLUME_ID, now: NOW, force: false, ...changes,
    };
}

/**
 * Open a session with no disk, as a name that "create" can make a DMK image for.
 */
function emptySession(name = "new.dmk"): DiskSession {
    return DiskSession.fromBinary(name, undefined);
}

/**
 * The session's volume, which must be an MNFS one.
 */
function mnfsOf(session: DiskSession): Mnfs {
    const fileSystem = session.fileSystem;
    expect(fileSystem).to.be.instanceOf(Mnfs);
    return fileSystem as Mnfs;
}

describe("createMnfsFloppy", () => {
    it("makes the defaults: one side, 256-byte clusters, the label MNFS, and the time given", () => {
        const session = emptySession();
        const result = createMnfsFloppy(session, request());
        expect(result).to.eql({replaced: false, label: "MNFS", clusterSize: 256, sides: 1});

        const mnfs = mnfsOf(session);
        expect(mnfs.superblock.blocks).to.equal(720);
        expect(mnfs.superblock.label).to.equal("MNFS");
        expect(mnfs.superblock.volumeId).to.equal("0123456789abcdef");
        expect(mnfs.superblock.created.value).to.equal("2026-12-12T10:30:00Z");
        expect(checkMnfs(mnfs).verdict).to.equal(MnfsVerdict.CLEAN);
        expect(session.hasChanges()).to.equal(true);
        expect(session.getReadOnlyReason()).to.equal(undefined);
        expect(sessionDiskIsMnfs(session)).to.equal(true);
    });

    it("takes --date as that day in UTC", () => {
        const session = emptySession();
        createMnfsFloppy(session, request({date: new Date(1984, 6, 4)}));
        expect(mnfsOf(session).superblock.created.value).to.equal("1984-07-04T00:00:00Z");
    });

    it("makes two sides and bigger clusters", () => {
        const session = emptySession();
        const result = createMnfsFloppy(session, request({sides: 2, clusterSize: 4096, label: "Big one"}));
        expect(result.clusterSize).to.equal(4096);
        const mnfs = mnfsOf(session);
        expect(mnfs.superblock.blocks).to.equal(1440);
        expect(mnfs.superblock.clusterLog2).to.equal(4);
        expect(mnfs.superblock.label).to.equal("Big one");
    });

    it("can be written to at once, with the volume staying clean", () => {
        const session = emptySession();
        createMnfsFloppy(session, request());
        session.changeMnfs(DiskWritePurpose.CHANGE, writer => {
            writer.makeDirectory("/A");
            writer.writeFile("/A/F.TXT", new Uint8Array(1000).fill(65));
        });
        const again = DiskSession.fromBinary("new.dmk", session.fileBytes());
        const mnfs = mnfsOf(again);
        expect(mnfs.entries.map(entry => entry.path)).to.eql(["/A", "/A/F.TXT"]);
        expect(checkMnfs(mnfs).verdict).to.equal(MnfsVerdict.CLEAN);
    });

    it("refuses what an MNFS disk can't have, leaving the session as it was", () => {
        const session = emptySession();
        const message = (changes: Partial<CreateMnfsRequest>): string => {
            try {
                createMnfsFloppy(session, request(changes));
            } catch (e) {
                expect(e).to.be.instanceOf(DiskError);
                return (e as DiskError).message;
            }
            throw new Error("Didn't throw.");
        };
        expect(message({cylinders: 80})).to.match(/only be 40/);
        expect(message({density: Density.SINGLE})).to.match(/double density/);
        expect(message({sides: 3})).to.match(/1 or 2 sides/);
        expect(message({clusterSize: 300})).to.match(/--cluster-size must be one of/);
        expect(message({clusterSize: 32768})).to.match(/at least 8/);
        expect(message({label: "0123456789abcdefg"})).to.match(/Invalid --name/);
        expect(message({label: "é"})).to.match(/Invalid --name/);
        expect(message({date: new Date(1960, 0, 1)})).to.match(/1970 to 2149/);
        expect(session.hasDisk()).to.equal(false);
    });

    it("refuses a name for another kind of image, and an existing disk without force", () => {
        expect(() => createMnfsFloppy(emptySession("x.jv1"), request())).toThrow(/create makes DMK images/);
        const session = emptySession();
        createMnfsFloppy(session, request());
        expect(() => createMnfsFloppy(session, request())).toThrow(/use --force/);
        const result = createMnfsFloppy(session, request({force: true, sides: 2}));
        expect(result.replaced).to.equal(true);
        expect(mnfsOf(session).superblock.blocks).to.equal(1440);
    });
});

describe("formatMnfsFloppy", () => {
    it("counts an MNFS volume's files and directories", () => {
        const session = emptySession();
        createMnfsFloppy(session, request());
        expect(countFilesToErase(session)).to.equal(0);
        session.changeMnfs(DiskWritePurpose.CHANGE, writer => {
            writer.makeDirectory("/A");
            writer.writeFile("/A/F", new Uint8Array(10));
            writer.writeFile("/G", new Uint8Array(10));
        });
        expect(countFilesToErase(session)).to.equal(3);
    });

    it("refuses a volume with files without force, and erases it with force", () => {
        const session = emptySession();
        createMnfsFloppy(session, request({sides: 2, label: "Old", clusterSize: 1024}));
        session.changeMnfs(DiskWritePurpose.CHANGE, writer => writer.writeFile("/G", new Uint8Array(10)));
        expect(() => formatMnfsFloppy(session, request())).toThrow(/format would erase 1 file from the disk/);
        expect(mnfsOf(session).entries).to.have.length(1);

        const result = formatMnfsFloppy(session, request({force: true, volumeId: new Uint8Array(8).fill(0x11)}));
        // It keeps the volume's sides, label, and clusters.
        expect(result).to.eql({replaced: true, label: "Old", clusterSize: 1024, sides: 2});
        const mnfs = mnfsOf(session);
        expect(mnfs.entries).to.have.length(0);
        expect(mnfs.superblock.blocks).to.equal(1440);
        expect(mnfs.superblock.volumeId).to.equal("1111111111111111");
    });
});
