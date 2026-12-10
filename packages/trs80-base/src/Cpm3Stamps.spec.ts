import {describe, expect, it} from "vitest";
import {type Cpm, decodeCpm3Stamp, decodeCpmWithLayout, getCpm3StampField} from "./Cpm.js";
import {findCpmVerifiedLayoutById, makeCpmLayout} from "./CpmWriteGate.js";
import {type CpmTestFile, makeCpmTestDisk} from "./CpmTestDisk.js";

// Radio Shack CP/M Plus, whose disks these entries were measured on (see "CP/M 3 labels and date stamps" in
// FLOPPY_FORMATS.md).
const LAYOUT = findCpmVerifiedLayoutById("cpm3-system")!;

// 30 June 1983 is day 0x07D7, counting 1 January 1978 as day 1.
const JUNE_30_1983 = [0xD7, 0x07];

/**
 * A stamp: the day, then the hour and the minute in BCD.
 */
function stamp(hour: number, minute: number): number[] {
    return [...JUNE_30_1983, hour, minute];
}

/**
 * A label entry with these flags, made at 10:00 and changed at 11:00.
 */
function labelEntry(flags: number): Uint8Array {
    const bytes = new Uint8Array(32);
    bytes[0] = 0x20;
    bytes.set(new TextEncoder().encode("TESTDISK   "), 1);
    bytes[12] = flags;
    bytes.set([...stamp(0x10, 0x00), ...stamp(0x11, 0x00)], 24);
    return bytes;
}

/**
 * A date stamp entry with three fields of ten bytes.
 */
function stampsEntry(fields: number[][]): Uint8Array {
    const bytes = new Uint8Array(32);
    bytes[0] = 0x21;
    fields.forEach((field, i) => bytes.set(field, 1 + i*10));
    return bytes;
}

function files(): CpmTestFile[] {
    return [
        {name: "STAMPED.TXT", contents: new TextEncoder().encode("Stamped\r\n")},
        {name: "PLAIN.TXT", contents: new TextEncoder().encode("Plain\r\n")},
    ];
}

function decode(rawEntries: {slot: number, bytes: Uint8Array}[]): Cpm {
    const disk = makeCpmTestDisk(LAYOUT, files(), {rawEntries});
    const layout = makeCpmLayout(LAYOUT, disk.getGeometry());
    if (typeof layout === "string") {
        throw new Error(layout);
    }
    return decodeCpmWithLayout(disk, layout, true);
}

function file(cpm: Cpm, name: string) {
    return cpm.getDirEntries(true).find(file => file.getFilename(".") === name)!;
}

describe("CP/M 3 date stamps", () => {
    it("decodes a stamp", () => {
        expect(decodeCpm3Stamp(new Uint8Array(stamp(0x13, 0x45)))?.toString())
            .to.equal(new Date(1983, 5, 30, 13, 45).toString());
        expect(decodeCpm3Stamp(new Uint8Array([1, 0, 0, 0]))?.toString())
            .to.equal(new Date(1978, 0, 1, 0, 0).toString());
        // Blank, and not BCD.
        expect(decodeCpm3Stamp(new Uint8Array([0, 0, 0x12, 0]))).to.equal(undefined);
        expect(decodeCpm3Stamp(new Uint8Array([0xD7, 0x07, 0x1A, 0]))).to.equal(undefined);
        expect(decodeCpm3Stamp(new Uint8Array([0xD7, 0x07, 0x24, 0]))).to.equal(undefined);
    });

    it("reads create and update stamps from the field of the file's first entry", () => {
        const cpm = decode([
            {slot: 2, bytes: labelEntry(0x31)},
            {slot: 3, bytes: stampsEntry([[...stamp(0x10, 0x00), ...stamp(0x11, 0x30), 0, 0], [], stamp(0x10, 0x00)])},
        ]);
        expect(cpm.hasDateStamps).to.equal(true);
        const stamped = file(cpm, "STAMPED.TXT");
        expect(stamped.getCreateDate()?.toString()).to.equal(new Date(1983, 5, 30, 10, 0).toString());
        expect(stamped.getUpdateDate()?.toString()).to.equal(new Date(1983, 5, 30, 11, 30).toString());
        expect(stamped.getAccessDate()).to.equal(undefined);
        expect(stamped.getDate()?.toString()).to.equal(new Date(1983, 5, 30, 11, 30).toString());
        const plain = file(cpm, "PLAIN.TXT");
        expect(plain.getDate()).to.equal(undefined);
        expect(plain.stamps?.passwordMode).to.equal(0);
    });

    it("reads the label", () => {
        const cpm = decode([{slot: 2, bytes: labelEntry(0xB1)}]);
        const label = cpm.label!;
        expect(label.getFullName()).to.equal("TESTDISK");
        expect(label.slot).to.equal(2);
        expect([label.createStamps, label.accessStamps, label.updateStamps, label.passwordsEnabled])
            .to.eql([true, false, true, true]);
        expect(label.created?.toString()).to.equal(new Date(1983, 5, 30, 10, 0).toString());
        expect(label.updated?.toString()).to.equal(new Date(1983, 5, 30, 11, 0).toString());
        // A label alone, without INITDIR's entries, records no file dates.
        expect(cpm.hasDateStamps).to.equal(false);
        expect(file(cpm, "STAMPED.TXT").stamps).to.equal(undefined);
    });

    it("reads no stamps without a label, since other systems use the entries differently", () => {
        const cpm = decode([
            {slot: 3, bytes: stampsEntry([[...stamp(0x10, 0x00), ...stamp(0x11, 0x30), 0, 0]])},
        ]);
        expect(cpm.hasDateStamps).to.equal(true);
        expect(cpm.label).to.equal(undefined);
        expect(file(cpm, "STAMPED.TXT").getDate()).to.equal(undefined);
    });

    it("reads an access stamp when the label asks for them instead of create stamps", () => {
        const cpm = decode([
            {slot: 2, bytes: labelEntry(0x61)},
            {slot: 3, bytes: stampsEntry([[...stamp(0x15, 0x20), 0, 0, 0, 0, 0, 0]])},
        ]);
        const stamped = file(cpm, "STAMPED.TXT");
        expect(stamped.getAccessDate()?.toString()).to.equal(new Date(1983, 5, 30, 15, 20).toString());
        expect(stamped.getCreateDate()).to.equal(undefined);
        // The last access isn't the file's date.
        expect(stamped.getDate()).to.equal(undefined);
    });

    it("finds a slot's field only in the last slot of its group of four", () => {
        const directory = new Uint8Array(64*32).fill(0xE5);
        directory.set(stampsEntry([[1], [2], [3]]), 7*32);
        expect(getCpm3StampField(directory, 4)?.[0]).to.equal(1);
        expect(getCpm3StampField(directory, 6)?.[0]).to.equal(3);
        expect(getCpm3StampField(directory, 7)).to.equal(undefined);
        expect(getCpm3StampField(directory, 0)).to.equal(undefined);
        // A 0x21 entry anywhere else isn't a date stamp entry.
        directory.set(stampsEntry([[9]]), 9*32);
        expect(getCpm3StampField(directory, 8)).to.equal(undefined);
    });
});
