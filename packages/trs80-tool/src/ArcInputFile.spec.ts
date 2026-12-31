import fs from "fs";
import os from "os";
import path from "path";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {HexFormat} from "z80-disasm";
import {setColorLevel} from "./colors.js";
import {convert} from "./convert.js";
import {dirJsonInfiles, dirListingLines} from "./dir.js";
import {disasm} from "./disasm.js";
import {extract} from "./extract.js";
import {infoJsonInfiles} from "./info.js";
import {expandFile} from "./InputFile.js";
import {fileToJson} from "./json.js";

/**
 * A file in an ARC archive.
 */
interface Entry {
    name: string;
    /** 2 is stored, and 10 is crushed, which we can't undo. */
    method: number;
    data: string;
    crc: number;
    /** Whether the archive has a date for it. */
    dated: boolean;
}

const HELLO: Entry = {name: "HELLO.TXT", method: 2, data: "HELLO\r", crc: 0xF5E0, dated: true};
const DAMAGED: Entry = {...HELLO, name: "BAD.TXT", data: "HELLA\r"};
const CRUSHED: Entry = {...HELLO, name: "CRUSHED.TXT", method: 10, dated: false};

/**
 * Make an ARC archive.
 */
function makeArc(entries: Entry[]): Uint8Array {
    const word = (value: number) => [value & 0xFF, value >> 8];
    return Uint8Array.from([...entries.flatMap(entry => [
        0x1A, entry.method,
        ...Buffer.from(entry.name.padEnd(13, "\0"), "latin1"),
        ...word(entry.data.length), 0, 0,
        // May 12, 1991, at 5:36 pm.
        ...word(entry.dated ? (11 << 9) | (5 << 5) | 12 : 0), ...word(entry.dated ? (17 << 11) | (36 << 5) : 0),
        ...word(entry.crc),
        ...word(entry.data.length), 0, 0,
        ...Buffer.from(entry.data, "latin1"),
    ]), 0x1A, 0x00]);
}

describe("a file in an ARC archive", () => {
    let dir = "";
    let pathname = "";

    beforeEach(() => {
        setColorLevel("off");
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-arc-"));
        pathname = path.join(dir, "test.arc");
        fs.writeFileSync(pathname, makeArc([HELLO, DAMAGED, CRUSHED]));
    });

    afterEach(() => {
        fs.rmSync(dir, {recursive: true, force: true});
    });

    /**
     * Run a command and return what it printed.
     */
    async function output(command: () => void | Promise<void>): Promise<string> {
        const spy = vi.spyOn(console, "log").mockImplementation(() => {});
        try {
            await command();
            return spy.mock.calls.map(call => call.join(" ")).join("\n");
        } finally {
            spy.mockRestore();
        }
    }

    /**
     * Extract the archive's files to the "out" directory, and return what was printed.
     */
    function runExtract(): Promise<string> {
        return output(() =>
            extract(pathname, path.join(dir, "out"), [], false, false, false, undefined, false, false));
    }

    it("is listed with its original size, its date, and what's wrong with it", () => {
        expect(dirListingLines(expandFile(pathname, false, false)).map(line => line.trimEnd())).to.eql([
            "HELLO.TXT          6  12/05/1991 17:36",
            "BAD.TXT            6  12/05/1991 17:36 damaged: bad CRC, or it has a password",
            "CRUSHED.TXT        6                   compressed in a way that isn't supported (crushed)",
        ]);
    });

    it("has its attributes in the JSON", () => {
        const [hello, bad, crushed] = expandFile(pathname, false, false).map(inFile => fileToJson(inFile, undefined));
        expect(hello.size).to.equal(6);
        expect(hello.contentType).to.equal("text");
        expect(hello.date).to.equal("1991-05-12T17:36");
        expect(hello.arc).to.eql({method: "stored", compressedSize: 6, originalSize: 6});
        expect(hello.damage).to.be.undefined;
        expect(hello.unreadable).to.be.undefined;
        expect(bad.damage?.contentErrors).to.eql(["bad CRC, or it has a password"]);
        expect(crushed.size).to.equal(0);
        expect(crushed.arc?.originalSize).to.equal(6);
        expect(crushed.unreadable).to.equal("compressed in a way that isn't supported (crushed)");
        expect(crushed.damage).to.be.undefined;
        expect(crushed.date).to.be.undefined;
    });

    it("is counted by info", () => {
        const [json] = infoJsonInfiles([pathname], false);
        expect(json.contentType).to.equal("arcArchive");
        expect(json.archive).to.eql({fileCount: 3});
        expect(json.warnings).to.eql([]);
    });

    it("is extracted with its date, unless it can't be read", async () => {
        const lines = await runExtract();
        expect(lines).to.include("BAD.TXT (6 bytes, damaged: bad CRC, or it has a password)");
        expect(lines).to.include("Skipped CRUSHED.TXT: compressed in a way that isn't supported (crushed)");
        const outDir = path.join(dir, "out");
        expect(fs.readdirSync(outDir).sort()).to.eql(["BAD.TXT", "HELLO.TXT"]);
        expect(fs.readFileSync(path.join(outDir, "HELLO.TXT"), "latin1")).to.equal(HELLO.data);
        expect(fs.statSync(path.join(outDir, "HELLO.TXT")).mtime).to.eql(new Date(1991, 4, 12, 17, 36));
    });

    it("can't be converted or disassembled if it can't be read", () => {
        fs.writeFileSync(pathname, makeArc([CRUSHED]));
        const reason = "CRUSHED.TXT: compressed in a way that isn't supported (crushed)";
        expect(() => convert([pathname], path.join(dir, "out.cmd"), undefined, undefined, false, false, false))
            .to.throw("Can't convert " + reason);
        expect(() => disasm(pathname, false, undefined, [], false, false, false, HexFormat.C, false, false,
            false)).to.throw("Can't disassemble " + reason);
    });

    it("has a warning if the end of the archive is missing", () => {
        fs.writeFileSync(pathname, makeArc([HELLO]).subarray(0, -2));
        const [json] = dirJsonInfiles([pathname], false, false, undefined, false);
        expect(json.files?.length).to.equal(1);
        expect(json.warnings).to.eql(["no end-of-archive mark"]);
    });
});
