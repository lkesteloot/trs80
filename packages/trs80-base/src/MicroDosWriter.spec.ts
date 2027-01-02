import {describe, expect, it} from "vitest";
import {type SectorPosition} from "./FloppyDisk.js";
import {decodeJv1FloppyDisk, type Jv1FloppyDisk} from "./Jv1FloppyDisk.js";
import {decodeMicroDos, MicroDosFileType} from "./MicroDos.js";
import {
    MICRODOS_MAX_FILES,
    microDosFileSectors,
    microDosNameFromHost,
    microDosNameProblem,
    MicroDosWriteError,
    MicroDosWriteErrorKind,
    MicroDosWriter,
} from "./MicroDosWriter.js";
import {SectorOverlay} from "./SectorOverlay.js";

const CYLINDER_COUNT = 40;
const SECTOR_SIZE = 256;

/**
 * A 45-byte directory entry.
 */
function entryBytes(name: string, first: number, last: number, type: string, remark: string): number[] {
    const bytes = Array.from(name.padEnd(10), c => c.charCodeAt(0));
    bytes.push(first & 0xFF, first >> 8, last & 0xFF, last >> 8, type.charCodeAt(0));
    bytes.push(...Array.from(remark.padEnd(30), c => c.charCodeAt(0)));
    return bytes;
}

/**
 * A JV1 MicroDOS disk (single density, 10 sectors of 256 bytes, which is MicroDOS's layout) with the DOS, the
 * directory, and a one-sector program at 30.
 */
function makeDisk(extraEntries: number[][] = []): Jv1FloppyDisk {
    const image = new Uint8Array(CYLINDER_COUNT*10*SECTOR_SIZE).fill(0xE5);
    const entries = [
        entryBytes("MICRODOS", 0, 19, "D", "DISK OPERATING SYSTEM"),
        entryBytes("DIRECTORY", 20, 29, "D", "DISK DIRECTORY"),
        entryBytes("MENU", 30, 30, "P", "SYSTEM MENU"),
        ...extraEntries,
        entryBytes("%%%%%%%%%%", 0, 0, "D", ""),
    ];
    for (let sector = 20; sector < 30; sector++) {
        const offset = sector*SECTOR_SIZE;
        image.fill(0, offset, offset + SECTOR_SIZE);
        image[offset] = 0xE1;
        for (let i = 0; i < 5; i++) {
            const entry = entries[(sector - 20)*5 + i];
            if (entry !== undefined) {
                image.set(entry, offset + 1 + i*45);
            }
        }
    }
    // MENU: "10 END".
    image.set([6, 0x00, 0x40, 0x0A, 0x00, 0x80, 0x00], 30*SECTOR_SIZE);
    const disk = decodeJv1FloppyDisk(image);
    if (disk === undefined) {
        throw new Error("test JV1 didn't decode");
    }
    return disk;
}

/**
 * A test disk where one sector, numbered from the start of the disk, can't be written.
 */
function makeDiskWithProblem(badSector: number): Jv1FloppyDisk {
    const disk = makeDisk();
    Object.defineProperty(disk, "sectorWriteProblem", {
        value: (position: SectorPosition) => position.cylinderNumber*10 + position.sectorNumber === badSector ?
            "a drive would never find it" : undefined,
    });
    return disk;
}

/**
 * Open a writer on an overlay of the disk.
 */
function open(disk: Jv1FloppyDisk = makeDisk()): {overlay: SectorOverlay, writer: MicroDosWriter} {
    const overlay = new SectorOverlay(disk);
    return {overlay, writer: MicroDosWriter.open(overlay)};
}

/**
 * Expect the call to throw a MicroDosWriteError of the kind.
 */
function expectRefusal(call: () => unknown, kind: MicroDosWriteErrorKind): void {
    try {
        call();
    } catch (e) {
        expect(e).to.be.instanceOf(MicroDosWriteError);
        expect((e as MicroDosWriteError).kind).to.equal(kind);
        return;
    }
    throw new Error("expected a refusal");
}

const DATA = Uint8Array.from({length: 600}, (_, i) => (i*7 + 3) & 0xFF);

describe("MicroDosWriter", () => {
    it("adds a data file on the first free track and reads it back", () => {
        const {overlay, writer} = open();
        const entry = writer.writeFile("NOTES", DATA, {remark: "SOME NOTES"});
        // 600 bytes are three sectors of up to 255; 31-39 are free, but a new file starts on a track.
        expect([entry.firstSector, entry.lastSector]).to.eql([40, 42]);
        const microDos = writer.flush();
        const notes = microDos.files.find(file => file.name === "NOTES")!;
        expect(notes.type).to.equal(MicroDosFileType.DATA);
        expect(notes.remark).to.equal("SOME NOTES");
        expect(Array.from(microDos.readFile(notes))).to.eql(Array.from(DATA));
        // The sector holds the count, the data, and zeros.
        const last = overlay.readSector(microDos.getFileSectorPositions(notes)[2])!;
        expect(last.data[0]).to.equal(600 - 2*255);
    });

    it("stores a tokenized BASIC file as a program, without its 0xFF", () => {
        const {writer} = open();
        const program = new Uint8Array([0xFF, 0x00, 0x40, 0x0A, 0x00, 0x80, 0x00, 0x00, 0x00]);
        writer.writeFile("PROG", program);
        const microDos = writer.flush();
        const prog = microDos.files.find(file => file.name === "PROG")!;
        expect(prog.type).to.equal(MicroDosFileType.PROGRAM);
        expect(Array.from(microDos.readFile(prog))).to.eql(Array.from(program));
        expect(microDosFileSectors(program, MicroDosFileType.PROGRAM)[0][0]).to.equal(program.length - 1);
    });

    it("stores an empty file as one sector holding nothing", () => {
        const {writer} = open();
        writer.writeFile("EMPTY", new Uint8Array(0));
        const microDos = writer.flush();
        const empty = microDos.files.find(file => file.name === "EMPTY")!;
        expect([empty.firstSector, empty.lastSector]).to.eql([40, 40]);
        expect(microDos.readFile(empty).length).to.equal(0);
    });

    it("removes an entry and moves the later ones up, leaving the sectors", () => {
        const disk = makeDisk([entryBytes("A", 40, 40, "D", ""), entryBytes("B", 50, 50, "D", "")]);
        const {writer} = open(disk);
        writer.kill("A");
        const microDos = writer.flush();
        expect(microDos.files.map(file => file.name)).to.eql(["MICRODOS", "DIRECTORY", "MENU", "B"]);
    });

    it("reuses a removed file's sectors", () => {
        const disk = makeDisk([entryBytes("A", 40, 49, "D", "")]);
        const {writer} = open(disk);
        writer.kill("A");
        expect(writer.writeFile("NEW", DATA).firstSector).to.equal(40);
    });

    it("passes over free sectors that can't be written", () => {
        const {writer} = open(makeDiskWithProblem(41));
        const entry = writer.writeFile("NOTES", DATA);
        expect([entry.firstSector, entry.lastSector]).to.eql([50, 52]);
        const microDos = writer.flush();
        expect(Array.from(microDos.readFile(microDos.files[3]))).to.eql(Array.from(DATA));
    });

    it("refuses when a directory sector can't be written", () => {
        const {writer} = open(makeDiskWithProblem(22));
        writer.writeFile("NOTES", DATA);
        expectRefusal(() => writer.flush(), MicroDosWriteErrorKind.READ_ONLY);
    });

    it("renames, and refuses a name that's taken", () => {
        const {writer} = open();
        writer.writeFile("ONE", DATA);
        writer.rename("ONE", "TWO");
        expectRefusal(() => writer.rename("TWO", "MENU"), MicroDosWriteErrorKind.EXISTS);
        const microDos = writer.flush();
        const two = microDos.files.find(file => file.name === "TWO")!;
        expect(Array.from(microDos.readFile(two))).to.eql(Array.from(DATA));
    });

    it("replaces a file only when asked, keeping its place and remark", () => {
        const {writer} = open();
        expectRefusal(() => writer.writeFile("MENU", DATA), MicroDosWriteErrorKind.EXISTS);
        writer.writeFile("MENU", DATA, {replace: true});
        const microDos = writer.flush();
        expect(microDos.files[2].name).to.equal("MENU");
        expect(microDos.files[2].remark).to.equal("SYSTEM MENU");
        expect(Array.from(microDos.readFile(microDos.files[2]))).to.eql(Array.from(DATA));
    });

    it("refuses to remove the DOS or the directory", () => {
        const {writer} = open();
        expectRefusal(() => writer.kill("MICRODOS"), MicroDosWriteErrorKind.READ_ONLY);
        expectRefusal(() => writer.kill("DIRECTORY"), MicroDosWriteErrorKind.READ_ONLY);
        expectRefusal(() => writer.kill("NOPE"), MicroDosWriteErrorKind.NOT_FOUND);
    });

    it("refuses when there's no room", () => {
        const {writer} = open();
        expectRefusal(() => writer.writeFile("BIG", new Uint8Array(400*255)), MicroDosWriteErrorKind.FULL);
    });

    it("refuses a full directory", () => {
        const {writer} = open();
        for (let i = writer.getEntries().length; i < MICRODOS_MAX_FILES; i++) {
            writer.writeFile("F" + i, new Uint8Array(1));
        }
        expectRefusal(() => writer.writeFile("ONEMORE", new Uint8Array(1)), MicroDosWriteErrorKind.FULL);
        const microDos = writer.flush();
        expect(microDos.files.length).to.equal(MICRODOS_MAX_FILES);
    });

    it("refuses a disk whose files share sectors", () => {
        const disk = makeDisk([entryBytes("A", 30, 31, "D", "")]);
        expectRefusal(() => open(disk), MicroDosWriteErrorKind.READ_ONLY);
    });

    it("leaves the disk alone until the overlay is committed", () => {
        const disk = makeDisk();
        const {writer} = open(disk);
        writer.writeFile("NOTES", DATA);
        writer.flush();
        expect(decodeMicroDos(disk)!.files.map(file => file.name)).to.eql(["MICRODOS", "DIRECTORY", "MENU"]);
    });
});

describe("MicroDOS names", () => {
    it("allows what FILEMGR can type", () => {
        expect(microDosNameProblem("NOTEBOOKFL")).to.be.undefined;
        expect(microDosNameProblem("OS/80 III")).to.be.undefined;
        expect(microDosNameProblem("")).to.not.be.undefined;
        expect(microDosNameProblem("ELEVENCHARS")).to.not.be.undefined;
        expect(microDosNameProblem("lower")).to.not.be.undefined;
        expect(microDosNameProblem("A,B")).to.not.be.undefined;
        expect(microDosNameProblem("%%%%%%%%%%")).to.not.be.undefined;
    });

    it("makes names from host files", () => {
        expect(microDosNameFromHost("hello.bas")).to.equal("HELLO");
        expect(microDosNameFromHost("dir/longer-name-here.txt")).to.equal("LONGER-NAM");
        expect(microDosNameFromHost(".txt")).to.equal(".TXT");
    });
});
