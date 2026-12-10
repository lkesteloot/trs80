import {describe, expect, it} from "vitest";
import {type Cpm, decodeCpmWithLayout, encodeCpm3Stamp} from "./Cpm.js";
import {type CpmFilename} from "./CpmFilename.js";
import {type CpmTestFile, makeCpmTestDisk} from "./CpmTestDisk.js";
import {CpmWriteBlockerKind, evaluateCpmWriteGate, findCpm3EntryProblem, findCpmVerifiedLayoutById,
    makeCpmLayout} from "./CpmWriteGate.js";
import {CpmWriter} from "./CpmWriter.js";
import type {DmkFloppyDisk} from "./DmkFloppyDisk.js";
import {SectorOverlay} from "./SectorOverlay.js";

// Radio Shack CP/M Plus, whose disks these rules were measured on (see "CP/M 3 labels and date stamps" in
// FLOPPY_FORMATS.md).
const LAYOUT = findCpmVerifiedLayoutById("cpm3-system")!;
const DIR_ENTRY_SIZE = 32;

// A stamp that an erased file left behind: 30 June 1983, 11:00.
const STALE = [0xD7, 0x07, 0x11, 0x00];

function name(text: string): CpmFilename {
    const [fileName, extension = ""] = text.split(".");
    return {name: fileName, extension};
}

function pattern(length: number, seed: number): Uint8Array {
    return Uint8Array.from({length}, (_, i) => (i*31 + seed + (i >> 7)*5) & 0xFF);
}

/**
 * A directory as INITDIR and SET leave it: A.TXT in slot 0, B.BIN in slot 1, the label in slot 2, a date stamp
 * entry in every fourth slot, and B.BIN's password entry (delete protection, password "PW") in slot 4. The date
 * stamp fields of the free slots 5, 6 and 8 to 10 hold stamps of erased files.
 *
 * @param labelFlags the label's byte 12.
 * @param withLabel whether to have the label (and so the password entry).
 */
function makeDisk(labelFlags: number, withLabel = true): DmkFloppyDisk {
    const files: CpmTestFile[] = [
        {name: "A.TXT", contents: pattern(100, 1)},
        {name: "B.BIN", contents: pattern(3000, 2)},
    ];
    const rawEntries: {slot: number, bytes: Uint8Array}[] = [];
    if (withLabel) {
        const label = new Uint8Array(DIR_ENTRY_SIZE);
        label[0] = 0x20;
        label.set(new TextEncoder().encode("TESTDISK   "), 1);
        label[12] = labelFlags;
        rawEntries.push({slot: 2, bytes: label});

        const password = new Uint8Array(DIR_ENTRY_SIZE);
        password[0] = 0x10;
        password.set(new TextEncoder().encode("B       BIN"), 1);
        password[12] = 0x20;
        password[13] = 0x67;
        password.set([0x47, 0x47, 0x47, 0x47, 0x47, 0x47, 0x30, 0x37], 16);
        rawEntries.push({slot: 4, bytes: password});
    }
    for (let slot = 3; slot < 64; slot += 4) {
        const stamps = new Uint8Array(DIR_ENTRY_SIZE);
        stamps[0] = 0x21;
        if (slot === 3) {
            // B.BIN (slot 1): its stamps and its password mode.
            stamps.set([...STALE, ...STALE, 0x20], 11);
        }
        if (slot === 7) {
            // Slots 5 and 6.
            stamps.set([...STALE, ...STALE], 11);
            stamps.set([...STALE, ...STALE], 21);
        }
        if (slot === 11) {
            // Slots 8, 9 and 10.
            for (let i = 0; i < 3; i++) {
                stamps.set([...STALE, ...STALE], 1 + i*10);
            }
        }
        rawEntries.push({slot, bytes: stamps});
    }
    return makeCpmTestDisk(LAYOUT, files, {rawEntries});
}

function decode(disk: DmkFloppyDisk, volume: DmkFloppyDisk | SectorOverlay = disk): Cpm {
    const layout = makeCpmLayout(LAYOUT, disk.getGeometry());
    if (typeof layout === "string") {
        throw new Error(layout);
    }
    return decodeCpmWithLayout(volume, layout, true);
}

/**
 * Make changes and return the directory's bytes after the flush.
 */
function change(disk: DmkFloppyDisk, run: (writer: CpmWriter) => void): Uint8Array {
    const overlay = new SectorOverlay(disk);
    const writer = new CpmWriter(overlay, decode(disk, overlay));
    run(writer);
    return writer.flush().readDirectoryBytes();
}

/**
 * The 10-byte date stamp field of a slot.
 */
function field(directory: Uint8Array, slot: number): number[] {
    const start = (slot | 3)*DIR_ENTRY_SIZE + 1 + (slot & 3)*10;
    return Array.from(directory.subarray(start, start + 10));
}

const JULY_4_1983 = new Date(1983, 6, 4, 13, 45);
const STAMP = Array.from(encodeCpm3Stamp(JULY_4_1983)!);

describe("Writing CP/M 3 directories", () => {
    it("encodes a stamp", () => {
        expect(STAMP).to.eql([0xDB, 0x07, 0x13, 0x45]);
        expect(Array.from(encodeCpm3Stamp(new Date(1978, 0, 1, 0, 0))!)).to.eql([1, 0, 0, 0]);
        expect(encodeCpm3Stamp(new Date(1977, 11, 31))).to.equal(undefined);
    });

    it("writes a directory with a label, date stamps and passwords", () => {
        const cpm = decode(makeDisk(0xB1));
        expect(findCpm3EntryProblem(cpm)).to.equal(undefined);
        const kinds = evaluateCpmWriteGate(cpm).blockers.map(blocker => blocker.kind);
        expect(kinds).not.to.contain(CpmWriteBlockerKind.CPM3_ENTRIES);
    });

    it("stamps a new file's first entry as the label asks, and clears the field of an entry without a date", () => {
        const directory = change(makeDisk(0x31), writer => {
            writer.addFile(name("NEW.TXT"), pattern(500, 3), {date: JULY_4_1983});
            writer.addFile(name("PLAIN.TXT"), pattern(500, 4));
        });
        expect(directory[5*DIR_ENTRY_SIZE + 1]).to.equal("N".charCodeAt(0));
        expect(field(directory, 5)).to.eql([...STAMP, ...STAMP, 0, 0]);
        expect(directory[6*DIR_ENTRY_SIZE + 1]).to.equal("P".charCodeAt(0));
        expect(field(directory, 6)).to.eql(new Array(10).fill(0));
    });

    it("stamps only the first entry of a file with several", () => {
        const directory = change(makeDisk(0x31), writer => {
            // 40K: three entries of 16K, in slots 5, 6 and 8.
            writer.addFile(name("BIG.DAT"), pattern(40000, 5), {date: JULY_4_1983});
        });
        expect(field(directory, 5)).to.eql([...STAMP, ...STAMP, 0, 0]);
        expect(field(directory, 6)).to.eql(new Array(10).fill(0));
        expect(field(directory, 8)).to.eql(new Array(10).fill(0));
        // Slot 9 isn't used, and keeps what was there.
        expect(field(directory, 9)).to.eql([...STALE, ...STALE, 0, 0]);
    });

    it("writes access and update stamps, or only one of them, as the label asks", () => {
        let directory = change(makeDisk(0x61), writer => {
            writer.addFile(name("NEW.TXT"), pattern(500, 3), {date: JULY_4_1983});
        });
        expect(field(directory, 5)).to.eql([...STAMP, ...STAMP, 0, 0]);
        directory = change(makeDisk(0x41), writer => {
            writer.addFile(name("NEW.TXT"), pattern(500, 3), {date: JULY_4_1983});
        });
        expect(field(directory, 5)).to.eql([...STAMP, 0, 0, 0, 0, 0, 0]);
        directory = change(makeDisk(0x21), writer => {
            writer.addFile(name("NEW.TXT"), pattern(500, 3), {date: JULY_4_1983});
        });
        expect(field(directory, 5)).to.eql([0, 0, 0, 0, ...STAMP, 0, 0]);
        // A label that stamps nothing.
        directory = change(makeDisk(0x01), writer => {
            writer.addFile(name("NEW.TXT"), pattern(500, 3), {date: JULY_4_1983});
        });
        expect(field(directory, 5)).to.eql(new Array(10).fill(0));
    });

    it("erases the password entry and the password mode with the file, and keeps its stamps", () => {
        const disk = makeDisk(0xB1);
        const directory = change(disk, writer => {
            writer.deleteFile(writer.findFiles(name("B.BIN"))[0]);
        });
        expect(directory[1*DIR_ENTRY_SIZE]).to.equal(0xE5);
        expect(directory[4*DIR_ENTRY_SIZE]).to.equal(0xE5);
        expect(field(directory, 1)).to.eql([...STALE, ...STALE, 0, 0]);
        // The label is as it was.
        expect(directory[2*DIR_ENTRY_SIZE]).to.equal(0x20);
    });

    it("renames the password entry with the file", () => {
        const directory = change(makeDisk(0xB1), writer => {
            writer.renameFile(writer.findFiles(name("B.BIN"))[0], name("C.DAT"));
        });
        const text = (slot: number): string =>
            new TextDecoder().decode(directory.subarray(slot*DIR_ENTRY_SIZE + 1, slot*DIR_ENTRY_SIZE + 12));
        expect(text(1)).to.equal("C       DAT");
        expect(directory[4*DIR_ENTRY_SIZE]).to.equal(0x10);
        expect(text(4)).to.equal("C       DAT");
        expect(field(directory, 1)).to.eql([...STALE, ...STALE, 0x20, 0]);
    });

    it("keeps the password entry and mode when a file is replaced", () => {
        const directory = change(makeDisk(0xB1), writer => {
            writer.replaceFile(writer.findFiles(name("B.BIN"))[0], pattern(500, 6), {date: JULY_4_1983});
        });
        // The new copy takes B.BIN's old slot, and the password entry is still in slot 4.
        expect(directory[1*DIR_ENTRY_SIZE]).to.equal(0);
        expect(directory[1*DIR_ENTRY_SIZE + 1]).to.equal("B".charCodeAt(0));
        expect(directory[4*DIR_ENTRY_SIZE]).to.equal(0x10);
        expect(field(directory, 1)).to.eql([...STAMP, ...STAMP, 0x20, 0]);
    });

    it("refuses CP/M 3 entries that aren't as CP/M 3 makes them", () => {
        // INITDIR's entries without a label are fine while they're blank, as CP/M 3 leaves them.
        const blank = new Uint8Array(32);
        blank[0] = 0x21;
        const initdirOnly = makeCpmTestDisk(LAYOUT, [{name: "A.TXT", contents: pattern(100, 1)}], {
            rawEntries: [3, 7, 11, 15].map(slot => ({slot, bytes: blank})),
        });
        expect(findCpm3EntryProblem(decode(initdirOnly))).to.equal(undefined);

        // Users 16 to 31 without a label.
        const noLabel = makeCpmTestDisk(LAYOUT, [{name: "A.TXT", contents: pattern(100, 1)}], {
            rawEntries: [{slot: 1, bytes: Uint8Array.from({length: 32}, (_, i) => i === 0 ? 0x10 : 0x41)}],
        });
        expect(findCpm3EntryProblem(decode(noLabel))).to.contain("without a label");
        const kinds = evaluateCpmWriteGate(decode(noLabel)).blockers.map(blocker => blocker.kind);
        expect(kinds).to.contain(CpmWriteBlockerKind.CPM3_ENTRIES);

        // A date stamp entry out of place.
        const stamps = new Uint8Array(32);
        stamps[0] = 0x21;
        const misplaced = makeCpmTestDisk(LAYOUT, [{name: "A.TXT", contents: pattern(100, 1)}], {
            rawEntries: [{slot: 2, bytes: stamps}],
        });
        expect(findCpm3EntryProblem(decode(misplaced))).to.contain("slot 2");

        // Stamps without a label (Z-System's, on a CP/M 2.2 disk).
        expect(findCpm3EntryProblem(decode(makeDisk(0, false)))).to.contain("date stamps without a label");
        const stamped = new Uint8Array(32);
        stamped.set([0x21, 0x00, 0xD0, 0x13, 0xD0, 0x13]);
        const zSystem = makeCpmTestDisk(LAYOUT, [{name: "A.TXT", contents: pattern(100, 1)}], {
            rawEntries: [{slot: 3, bytes: stamped}],
        });
        expect(findCpm3EntryProblem(decode(zSystem))).to.contain("date stamps without a label");

        // Two labels.
        const label = new Uint8Array(32).fill(0x20);
        label[12] = 1;
        const twoLabels = makeCpmTestDisk(LAYOUT, [{name: "A.TXT", contents: pattern(100, 1)}], {
            rawEntries: [{slot: 1, bytes: label}, {slot: 2, bytes: label}],
        });
        expect(findCpm3EntryProblem(decode(twoLabels))).to.equal("2 labels");
    });
});
