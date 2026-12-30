import fs from "fs";
import path from "path";
import {fileURLToPath} from "url";
import zlib from "zlib";
import {
    BasicDialect, CmdLoadBlockChunk, CmdTransferAddressChunk, decodeBasicProgram, decodeCmdProgram,
    decodeFloppyFileSystem, encodeCmdProgram, parseBasicText, Trsdos,
} from "trs80-base";
import {describe, expect, it} from "vitest";
import {autoRunFileName, makeAutoRunDisks, makeDiskBasicAutoRunDisks} from "./AutoRunDisks.js";
import {DiskError} from "./DiskError.js";
import {DiskSession} from "./DiskSession.js";
import {readDiskInfo} from "./DiskFileOperations.js";
import type {DiskTemplateSource, HardDiskSystemJson} from "./DiskTemplates.js";

/** The folder with the engine's templates, which these tests read as a browser would fetch them. */
const TEMPLATES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "../templates");

/**
 * Templates from the real files, as a browser page would get them from the server.
 */
const TEMPLATES: DiskTemplateSource = {
    systemDisk(name: string): Uint8Array | undefined {
        const pathname = path.join(TEMPLATES_DIR, name + ".dmk.gz");
        return fs.existsSync(pathname) ? new Uint8Array(zlib.gunzipSync(fs.readFileSync(pathname))) : undefined;
    },
    bootSectorsHex(key: string): readonly string[] | undefined {
        const all = JSON.parse(fs.readFileSync(path.join(TEMPLATES_DIR, "data-disk-boot-sectors.json"), "utf8"));
        return all[key];
    },
    montezumaSystemTracksHex(presetId: string): string | undefined {
        const all = JSON.parse(fs.readFileSync(path.join(TEMPLATES_DIR, "montezuma-cpm-2.32-system-tracks.json"), "utf8"));
        return all[presetId];
    },
    hardDiskSystem(name: string): HardDiskSystemJson | undefined {
        const all = JSON.parse(fs.readFileSync(path.join(TEMPLATES_DIR, "hard-disk-systems.json"), "utf8"));
        return all[name];
    },
};

/**
 * Templates with nothing in them.
 */
const NO_TEMPLATES: DiskTemplateSource = {
    systemDisk: () => undefined,
    bootSectorsHex: () => undefined,
    montezumaSystemTracksHex: () => undefined,
    hardDiskSystem: () => undefined,
};

/**
 * A small CMD program: one block at 0x3000 and a transfer address.
 */
function makeProgram() {
    const bytes = encodeCmdProgram([
        CmdLoadBlockChunk.fromData(0x3000, new Uint8Array([0x3E, 0x2A, 0xC9])),
        CmdTransferAddressChunk.fromEntryPointAddress(0x3000),
    ]);
    return decodeCmdProgram(bytes)!;
}

describe("autoRunFileName", () => {
    it("makes TRSDOS names from host names", () => {
        expect(autoRunFileName("zork1.cmd")).to.equal("ZORK1");
        expect(autoRunFileName("Zork I.CMD")).to.equal("ZORKI");
        expect(autoRunFileName("12345.cmd")).to.equal("PROGRAM");
        expect(autoRunFileName(undefined)).to.equal("PROGRAM");
        expect(autoRunFileName("averylongprogramname.cmd")).to.equal("AVERYLON");
    });
});

describe("makeAutoRunDisks", () => {
    it("makes a system disk with an AUTO command and a disk with the program", () => {
        const program = makeProgram();
        const disks = makeAutoRunDisks(TEMPLATES, program, "hello.cmd");
        expect(disks.autoCommand).to.equal("HELLO/CMD:1");

        const systemFs = decodeFloppyFileSystem(disks.systemDisk)!;
        expect(systemFs).to.be.instanceOf(Trsdos);
        const systemSession = DiskSession.fromBinary("system.dmk", disks.systemDisk.binary, {templates: TEMPLATES});
        expect(readDiskInfo(systemSession).autoCommand).to.equal("HELLO/CMD:1");

        const programFs = decodeFloppyFileSystem(disks.programDisk) as Trsdos;
        expect(programFs).to.be.instanceOf(Trsdos);
        const dirEntry = programFs.getDirEntries(true).find(entry => entry.getFilename("/") === "HELLO/CMD")!;
        expect(dirEntry).to.not.equal(undefined);
        expect(Array.from(programFs.readFile(dirEntry))).to.eql(Array.from(program.binary));
    });

    it("runs a BASIC program with the DOS's BASIC", () => {
        const binary = parseBasicText("10 PRINT \"HI\"\n", BasicDialect.MODEL_4) as Uint8Array;
        const program = decodeBasicProgram(binary, BasicDialect.MODEL_4)!;
        const disks = makeAutoRunDisks(TEMPLATES, program, "hi.bas");
        expect(disks.autoCommand).to.equal("BASIC HI/BAS:1");
        const programFs = decodeFloppyFileSystem(disks.programDisk) as Trsdos;
        const dirEntry = programFs.getDirEntries(true).find(entry => entry.getFilename("/") === "HI/BAS")!;
        expect(Array.from(programFs.readFile(dirEntry))).to.eql(Array.from(binary));
    });

    it("throws a DiskError without a system disk template", () => {
        expect(() => makeAutoRunDisks(NO_TEMPLATES, makeProgram(), "hello.cmd")).to.throw(DiskError);
    });
});

describe("makeDiskBasicAutoRunDisks", () => {
    /** A BASIC program in the Model III's tokens. */
    const binary = parseBasicText("10 CMD\"T\"\n", BasicDialect.MODEL_III) as Uint8Array;

    it("runs a BASIC program with LDOS's BASIC on each model", () => {
        const program = decodeBasicProgram(binary, BasicDialect.MODEL_III)!;
        for (const model of [1, 3, 4] as const) {
            const disks = makeDiskBasicAutoRunDisks(TEMPLATES, program, "longname.bas", model);
            expect(disks.dosName).to.equal("LDOS");
            const systemSession = DiskSession.fromBinary("system.dmk", disks.systemDisk.binary, {templates: TEMPLATES});
            expect(readDiskInfo(systemSession).autoCommand).to.equal("BASIC RUN\"LONGNAME/BAS:1\"");
            const programFs = decodeFloppyFileSystem(disks.programDisk) as Trsdos;
            const dirEntry = programFs.getDirEntries(true).find(entry => entry.getFilename("/") === "LONGNAME/BAS")!;
            expect(Array.from(programFs.readFile(dirEntry))).to.eql(Array.from(binary));
        }
    });

    it("gives a program with a cassette header a disk one", () => {
        const program = decodeBasicProgram(new Uint8Array([0xD3, 0xD3, 0xD3, 0x41, ...binary.slice(1)]))!;
        const disks = makeDiskBasicAutoRunDisks(TEMPLATES, program, "tape.bas", 3);
        const programFs = decodeFloppyFileSystem(disks.programDisk) as Trsdos;
        const dirEntry = programFs.getDirEntries(true).find(entry => entry.getFilename("/") === "TAPE/BAS")!;
        expect(Array.from(programFs.readFile(dirEntry))).to.eql(Array.from(binary));
    });
});
