import {describe, expect, it} from "vitest";
import {DosFamily, type DosName, makeDosName} from "./DosName.js";
import {BYTES_PER_SECTOR, type SectorPosition} from "./FloppyDisk.js";
import {decodeTrsdos, type Trsdos} from "./Trsdos.js";
import {chooseDirSlots, reservedDecs, systemFileSlot} from "./TrsdosDirSlots.js";
import {TrsdosRuleSet} from "./TrsdosRuleSet.js";
import {makeTrsdos23TestDisk, testUserSlotDec, type TestFile} from "./TrsdosTestDisk.js";

// The test disk is single density with 10 sectors per track, and the directory is on cylinder 17.
const SECTORS_PER_TRACK = 10;
const DIR_CYLINDER = 17;
const GAT_FLAGS_OFFSET = 0xCD;

// Entries 0 and 1 of the first eight directory sectors.
const SYSTEM_FILE_DECS = [
    0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
    0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27,
];

// A system file in DEC 0x02, which makes the test disk a system disk.
const SYS0_FILE: TestFile = {name: "SYS0/SYS", extents: [{lump: 2, granuleOffset: 0, granuleCount: 1}], system: true,
    dec: 0x02};

/**
 * Make a decoded test disk, optionally marked in its GAT as a TRSDOS 6 data disk.
 */
function makeTrsdos(files: TestFile[] = [], dataDisk: boolean = false): Trsdos {
    const disk = makeTrsdos23TestDisk(files);
    if (dataDisk) {
        disk.binary[DIR_CYLINDER*SECTORS_PER_TRACK*BYTES_PER_SECTOR + GAT_FLAGS_OFFSET] |= 0x80;
    }
    const trsdos = decodeTrsdos(disk);
    if (trsdos === undefined) {
        throw new Error("Test disk didn't decode as TRSDOS");
    }
    return trsdos;
}

/**
 * Give a decoded disk another DOS name, as if its boot sector or banner had named that DOS.
 */
function withName(trsdos: Trsdos, dosName: DosName): Trsdos {
    Object.defineProperty(trsdos, "dosName", {value: dosName});
    return trsdos;
}

/**
 * A copy of the disk's HIT, for passing to chooseDirSlots().
 */
function getHit(trsdos: Trsdos): Uint8Array {
    const hitInfo = trsdos.getHitInfo();
    if (typeof hitInfo === "string") {
        throw new Error(hitInfo);
    }
    return new Uint8Array(hitInfo.hit);
}

/**
 * The sorted contents of a set.
 */
function sorted(set: Set<number>): number[] {
    return [...set].sort((a, b) => a - b);
}

describe("reservedDecs", () => {
    it("reserves entries 0 and 1 of eight sectors in TRSDOS 2.x and LDOS 5", () => {
        const trsdos = makeTrsdos();
        for (const ruleSet of [TrsdosRuleSet.TRSDOS_2, TrsdosRuleSet.LDOS_5]) {
            expect(sorted(reservedDecs(trsdos, ruleSet))).to.eql(SYSTEM_FILE_DECS);
        }
    });

    it("reserves the slots of the system files that a DOSPLUS 3 disk's release has", () => {
        // The first DECs in order on this directory of eight sectors.
        const inOrder = [...SYSTEM_FILE_DECS, 0x40, 0x41, 0x42];
        const cases: [string[], number][] = [
            [["3.1"], 11], [["3.2.1"], 11], [["3.3"], 16], [["3.4a"], 18], [["3.5"], 19],
            // The most of the releases that it could be, or of them all.
            [["3.2.1", "3.3", "3.4"], 18], [[], 19],
        ];
        for (const [versions, count] of cases) {
            const trsdos = withName(makeTrsdos([SYS0_FILE]), makeDosName(DosFamily.DOSPLUS, ...versions));
            expect(trsdos.isSystemDisk()).to.be.true;
            expect(sorted(reservedDecs(trsdos, TrsdosRuleSet.DOSPLUS)), versions.join()).to.eql(inOrder.slice(0, count));
        }
    });

    it("reserves DOSPLUS 3's slots across the 16 sectors of a double-density directory", () => {
        const trsdos = withName(makeTrsdos([SYS0_FILE]), makeDosName(DosFamily.DOSPLUS, "3.5"));
        // The test disk's directory has eight sectors, so read it before pretending that it has sixteen.
        const directory = trsdos.getDirectory();
        Object.defineProperties(trsdos, {
            isSystemDisk: {value: () => true},
            getDirectory: {value: () => directory},
            getDirSectors: {value: () => Array.from({length: 16}, (_, sectorIndex) => ({sectorIndex}))},
        });
        expect(sorted(reservedDecs(trsdos, TrsdosRuleSet.DOSPLUS))).to.eql([
            0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F,
            0x20, 0x21, 0x22,
        ]);
    });

    it("reserves the slots up to a system file that DOSPLUS's release doesn't have", () => {
        const sys9: TestFile = {name: "SYS9/SYS", extents: [{lump: 3, granuleOffset: 0, granuleCount: 1}], system: true,
            dec: 0x23};
        const trsdos = withName(makeTrsdos([SYS0_FILE, sys9]), makeDosName(DosFamily.DOSPLUS, "3.1"));
        expect(sorted(reservedDecs(trsdos, TrsdosRuleSet.DOSPLUS))).to.eql(SYSTEM_FILE_DECS.slice(0, 12));
    });

    it("reserves only DECs 0 and 1 on a DOSPLUS 3 data disk", () => {
        const trsdos = withName(makeTrsdos(), makeDosName(DosFamily.DOSPLUS, "3.5"));
        expect(trsdos.isSystemDisk()).to.be.false;
        expect(sorted(reservedDecs(trsdos, TrsdosRuleSet.DOSPLUS))).to.eql([0, 1]);
    });

    it("reserves the same 16 on a TRSDOS 6 system disk", () => {
        expect(sorted(reservedDecs(makeTrsdos(), TrsdosRuleSet.TRSDOS_6))).to.eql(SYSTEM_FILE_DECS);
    });

    it("reserves only DECs 0 and 1 on a TRSDOS 6 data disk", () => {
        expect(sorted(reservedDecs(makeTrsdos([], true), TrsdosRuleSet.TRSDOS_6))).to.eql([0, 1]);
    });

    it("looks at the data disk flag only for TRSDOS 6", () => {
        expect(sorted(reservedDecs(makeTrsdos([], true), TrsdosRuleSet.LDOS_5))).to.eql(SYSTEM_FILE_DECS);
    });

    it("reserves DOSPLUS IV's slots on a DOSPLUS 4.0 disk written under DOSPLUS 3's rules", () => {
        const dosplus4 = withName(makeTrsdos(), makeDosName(DosFamily.DOSPLUS, "4.0"));
        expect(sorted(reservedDecs(dosplus4, TrsdosRuleSet.DOSPLUS)))
            .to.eql(sorted(reservedDecs(dosplus4, TrsdosRuleSet.DOSPLUS_IV)));
        const dosplus3 = withName(makeTrsdos([SYS0_FILE]), makeDosName(DosFamily.DOSPLUS, "3.3"));
        expect(sorted(reservedDecs(dosplus3, TrsdosRuleSet.DOSPLUS))).to.eql(SYSTEM_FILE_DECS);
    });

    it("reserves nothing in TRSDOS 1.3, whose system files aren't in the directory", () => {
        expect(reservedDecs(makeTrsdos(), TrsdosRuleSet.TRSDOS_1_3).size).to.equal(0);
    });
});

describe("systemFileSlot", () => {
    it("gives the slots of SYS0/SYS to SYS13/SYS", () => {
        const trsdos = makeTrsdos([SYS0_FILE]);
        for (const ruleSet of [TrsdosRuleSet.TRSDOS_2, TrsdosRuleSet.LDOS_5, TrsdosRuleSet.TRSDOS_6]) {
            expect(systemFileSlot(trsdos, ruleSet, "SYS0    SYS")).to.equal(0x02);
            expect(systemFileSlot(trsdos, ruleSet, "SYS5    SYS")).to.equal(0x07);
            expect(systemFileSlot(trsdos, ruleSet, "SYS6    SYS")).to.equal(0x20);
            expect(systemFileSlot(trsdos, ruleSet, "SYS13   SYS")).to.equal(0x27);
        }
    });

    it("gives none for other files, other DOSes, and data disks", () => {
        const trsdos = makeTrsdos([SYS0_FILE]);
        for (const name of ["SYS14   SYS", "SYS00   SYS", "SYS1    CMD", "CONFIG  SYS", "SYS     SYS"]) {
            expect(systemFileSlot(trsdos, TrsdosRuleSet.LDOS_5, name), name).to.equal(undefined);
        }
        expect(systemFileSlot(trsdos, TrsdosRuleSet.NEWDOS_80, "SYS0    SYS")).to.equal(undefined);
        expect(systemFileSlot(makeTrsdos([], true), TrsdosRuleSet.TRSDOS_6, "SYS0    SYS")).to.equal(undefined);
    });
});

describe("chooseDirSlots", () => {
    it("skips the reserved slots of an empty disk and goes in DEC order", () => {
        const trsdos = makeTrsdos();
        const hit = getHit(trsdos);
        // Entry 2 of sectors 0 to 7, then entry 3 of sector 0.
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.TRSDOS_2, hit, 10))
            .to.eql([0x40, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x60, 0x61]);
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.TRSDOS_2, hit, 1)).to.eql([testUserSlotDec(0)]);
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.TRSDOS_2, hit, 0)).to.eql([]);
    });

    it("skips the slots that files use", () => {
        // The builder puts files in entries 2 to 7 of directory sector 0 first.
        const trsdos = makeTrsdos([
            {name: "ONE/DAT", extents: [{lump: 3, granuleOffset: 0, granuleCount: 1}]},
            {name: "TWO/DAT", extents: [{lump: 4, granuleOffset: 0, granuleCount: 1}]},
        ]);
        expect(testUserSlotDec(0)).to.equal(0x40);
        expect(testUserSlotDec(1)).to.equal(0x60);
        const hit = getHit(trsdos);
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.LDOS_5, hit, 3)).to.eql([0x41, 0x42, 0x43]);
        // The second file's slot, 0x60, falls between 0x47 and 0x61.
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.LDOS_5, hit, 9))
            .to.eql([0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x61, 0x62]);
    });

    it("treats a HIT byte of 0 in the passed array as free", () => {
        const trsdos = makeTrsdos([
            {name: "ONE/DAT", extents: [{lump: 3, granuleOffset: 0, granuleCount: 1}]},
            {name: "TWO/DAT", extents: [{lump: 4, granuleOffset: 0, granuleCount: 1}]},
        ]);
        const hit = getHit(trsdos);
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.LDOS_5, hit, 1)).to.eql([0x41]);

        // Delete the first file in the working copy, and take a slot in the working copy.
        hit[testUserSlotDec(0)] = 0;
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.LDOS_5, hit, 2)).to.eql([0x40, 0x41]);
        hit[0x41] = 0x55;
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.LDOS_5, hit, 2)).to.eql([0x40, 0x42]);

        // The disk's own HIT is untouched.
        expect(getHit(trsdos)[testUserSlotDec(0)]).to.not.equal(0);
    });

    it("never gives out a reserved slot even when its HIT byte is 0", () => {
        const trsdos = makeTrsdos();
        const hit = getHit(trsdos);
        hit[0x05] = 0;
        hit[0x22] = 0;
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.TRSDOS_2, hit, 1)).to.eql([0x40]);
    });

    it("reports a full directory", () => {
        const trsdos = makeTrsdos();
        const hit = getHit(trsdos);
        // 8 sectors with 6 user entries each.
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.TRSDOS_2, hit, 48)).to.have.length(48);
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.TRSDOS_2, hit, 49))
            .to.equal("The directory is full: the file needs 49 entries and there are 48 free");

        for (const dec of chooseDirSlots(trsdos, TrsdosRuleSet.TRSDOS_2, hit, 47) as number[]) {
            hit[dec] = 0x77;
        }
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.TRSDOS_2, hit, 2))
            .to.equal("The directory is full: the file needs 2 entries and there are 1 free");
    });

    it("gives out the slots that a TRSDOS 6 data disk leaves unreserved", () => {
        const trsdos = makeTrsdos([], true);
        const hit = getHit(trsdos);
        // Entry 0 of sector 2 (DEC 2) onward, since DEC 0 and 1 hold BOOT/SYS and DIR/SYS.
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.TRSDOS_6, hit, 3)).to.eql([0x02, 0x03, 0x04]);
        // 64 slots exist (8 entries in each of 8 sectors), less the two reserved.
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.TRSDOS_6, hit, 62)).to.have.length(62);
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.TRSDOS_6, hit, 63))
            .to.equal("The directory is full: the file needs 63 entries and there are 62 free");
    });

    it("ignores TRSDOS 1.3's rule set when it reserves nothing", () => {
        // The reserved set is empty, so the free slots are exactly those with a zero HIT byte (the
        // test disk has the 2.3 layout, so this checks only that the rule set is what decides).
        const trsdos = makeTrsdos();
        const hit = getHit(trsdos);
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.TRSDOS_1_3, hit, 1)).to.eql([0x02]);
    });
});

describe("chooseDirSlots with a directory sector that can't be written", () => {
    /**
     * A test disk where the given directory entry sector (numbered from 0, after the GAT and HIT) can't be written.
     */
    const makeWithProblem = (sectorIndex: number): Trsdos => {
        const trsdos = makeTrsdos();
        Object.defineProperty(trsdos.disk, "sectorWriteProblem", {
            value: (position: SectorPosition) => position.cylinderNumber === DIR_CYLINDER &&
                position.sectorNumber === sectorIndex + 2 ? "it would destroy another" : undefined,
        });
        return trsdos;
    };

    it("skips its slots", () => {
        const trsdos = makeWithProblem(0);
        const hit = getHit(trsdos);
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.TRSDOS_2, hit, 8))
            .to.eql([0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x61]);
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.TRSDOS_2, hit, 2, true)).to.eql([0x41, 0x61]);
        // Six user slots in each of the other seven sectors.
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.TRSDOS_2, hit, 42)).to.have.length(42);
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.TRSDOS_2, hit, 43)).to.contain("The directory is full");
    });

    it("doesn't change the sector that NEWDOS/80's hash picks", () => {
        // The hash's low five bits pick sector 5 of 8, which is writable, so it's as if all of them were.
        const hash = 5;
        const expected = chooseDirSlots(makeTrsdos(), TrsdosRuleSet.NEWDOS_80, getHit(makeTrsdos()), 1, false, hash);
        const trsdos = makeWithProblem(0);
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.NEWDOS_80, getHit(trsdos), 1, false, hash)).to.eql(expected);
        expect((expected as number[])[0] & 0x1F).to.equal(5);

        // When it's the sector that can't be written, the entry goes in the lowest free slot elsewhere.
        const other = makeWithProblem(5);
        const decs = chooseDirSlots(other, TrsdosRuleSet.NEWDOS_80, getHit(other), 1, false, hash) as number[];
        expect(decs).to.have.length(1);
        expect(decs[0] & 0x1F).not.to.equal(5);
    });
});

describe("chooseDirSlots in one sector", () => {
    it("takes the lowest sector with room, and the lowest free slots in it", () => {
        const trsdos = makeTrsdos();
        const hit = getHit(trsdos);
        // Sector 0 has entries 2 to 7 free, so three entries fit there.
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.TRSDOS_2, hit, 3, true)).to.eql([0x40, 0x60, 0x80]);
    });

    it("skips a sector that's too full, and gives the same answer as before for one entry", () => {
        const trsdos = makeTrsdos();
        const hit = getHit(trsdos);
        // Leave only entry 7 free in sector 0 (take entries 2 to 6).
        for (const dec of [0x40, 0x60, 0x80, 0xA0, 0xC0]) {
            hit[dec] = 0x55;
        }
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.TRSDOS_2, hit, 2, true)).to.eql([0x41, 0x61]);
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.TRSDOS_2, hit, 1, true)).to.eql([0x41]);
    });

    it("reports when no sector has room", () => {
        const trsdos = makeTrsdos();
        const hit = getHit(trsdos);
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.TRSDOS_2, hit, 7, true)).to.be.a("string");
        expect(chooseDirSlots(trsdos, TrsdosRuleSet.TRSDOS_2, hit, 6, true)).to.have.length(6);
    });
});

