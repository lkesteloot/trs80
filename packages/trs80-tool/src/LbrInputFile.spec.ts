import fs from "fs";
import os from "os";
import path from "path";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {setColorLevel} from "./colors.js";
import {dirListingLines} from "./dir.js";
import {extract} from "./extract.js";
import {infoJsonInfiles} from "./info.js";
import {expandFile} from "./InputFile.js";
import {fileToJson} from "./json.js";

const RECORD_SIZE = 128;

/**
 * Pad the bytes to a whole number of CP/M records with Ctrl-Zs.
 */
function toRecords(bytes: number[]): number[] {
    return [...bytes, ...new Array<number>(-bytes.length & (RECORD_SIZE - 1)).fill(0x1A)];
}

/**
 * A file in a library.
 */
interface Entry {
    /** The name and extension, padded to 11 characters. */
    name: string;
    contents: string;
    crc: number;
    /** The day it was last changed, or 0 for none. */
    day: number;
}

/**
 * Make a library of files of one record each.
 */
function makeLbr(entries: Entry[]): Uint8Array {
    const word = (value: number) => [value & 0xFF, value >> 8];
    return Uint8Array.from([
        0, ...new Array<number>(11).fill(0x20), 0, 0, 1, 0, ...new Array<number>(16).fill(0),
        ...entries.flatMap((entry, i) => [0, ...Buffer.from(entry.name, "latin1"), ...word(i + 1), 1, 0,
            ...word(entry.crc), 0, 0, ...word(entry.day), 0, 0, ...word(entry.day === 0 ? 0 : 12 << 11),
            0, 0, 0, 0, 0, 0]),
        ...new Array<number>((3 - entries.length)*32).fill(0xFF),
        ...entries.flatMap(entry => toRecords(Array.from(Buffer.from(entry.contents, "latin1")))),
    ]);
}

/**
 * Make a squeezed file whose original contents are a record with "AAB" and Ctrl-Zs.
 *
 * @param sumError what to add to the sum of the bytes.
 */
function makeSqueezed(sumError: number): Uint8Array {
    const sum = 65 + 65 + 66 + 125*0x1A + sumError;
    // The codes are 0 for a Ctrl-Z, 10 for A, 110 for B, and 111 for the end, low bit first.
    const codes = "10" + "10" + "110" + "0".repeat(125) + "111";
    const bytes = (codes.match(/.{1,8}/g) ?? []).map(bits => parseInt([...bits].reverse().join(""), 2));
    const leaf = (value: number) => [(-1 - value) & 0xFF, ((-1 - value) >> 8) & 0xFF];
    return Uint8Array.from([0x76, 0xFF, sum & 0xFF, sum >> 8, ...Buffer.from("HELLO.TXT\0", "latin1"),
        3, 0, ...leaf(0x1A), 1, 0, ...leaf(65), 2, 0, ...leaf(66), ...leaf(256), ...bytes]);
}

describe("a file in an LBR library, or a squeezed file", () => {
    let dir = "";

    beforeEach(() => {
        setColorLevel("off");
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-lbr-"));
    });

    afterEach(() => {
        fs.rmSync(dir, {recursive: true, force: true});
    });

    /**
     * Write an input file and return its pathname.
     */
    function write(name: string, contents: Uint8Array): string {
        const pathname = path.join(dir, name);
        fs.writeFileSync(pathname, contents);
        return pathname;
    }

    /**
     * List a file as "dir" does.
     */
    function list(pathname: string, cpmWholeRecords = false): string[] {
        return dirListingLines(expandFile(pathname, false, cpmWholeRecords)).map(line => line.trimEnd());
    }

    it("is listed with the size that extract writes, its date, and what's wrong with it", () => {
        const pathname = write("test.lbr", makeLbr([
            {name: "HELLO   TXT", contents: "Hello\r\n", crc: 0, day: 1},
            {name: "BAD     DAT", contents: "Hello", crc: 1, day: 0},
        ]));
        expect(list(pathname)).to.eql([
            "HELLO.TXT        7  01/01/1978 12:00",
            "BAD.DAT          5                   damaged: bad CRC",
        ]);
        expect(list(pathname, true)[0]).to.equal("HELLO.TXT      128  01/01/1978 12:00");

        const [hello, bad] = expandFile(pathname, false, false).map(inFile => fileToJson(inFile, undefined));
        expect(hello.date).to.equal("1978-01-01T12:00");
        expect(hello.lbr).to.eql({updated: "1978-01-01T12:00"});
        expect(hello.damage).to.be.undefined;
        expect(bad.lbr).to.eql({});
        expect(bad.damage?.contentErrors).to.eql(["bad CRC"]);

        const [json] = infoJsonInfiles([pathname], false);
        expect(json.contentType).to.equal("lbrArchive");
        expect(json.archive).to.eql({fileCount: 2});
    });

    it("has no column for dates if the library has none", () => {
        const pathname = write("test.lbr", makeLbr([{name: "HELLO   TXT", contents: "Hello\r\n", crc: 0, day: 0}]));
        expect(list(pathname)).to.eql(["HELLO.TXT        7"]);
    });

    it("is unsqueezed under its original name", async () => {
        const pathname = write("HELLO.TQT", makeSqueezed(0));
        expect(list(pathname)).to.eql(["HELLO.TXT        3"]);
        expect(list(pathname, true)).to.eql(["HELLO.TXT      128"]);
        const [file] = expandFile(pathname, false, false).map(inFile => fileToJson(inFile, undefined));
        expect(file.cpmCompressed).to.eql({method: "squeezed"});
        expect(infoJsonInfiles([pathname], false)[0].contentType).to.equal("cpmCompressed");

        const spy = vi.spyOn(console, "log").mockImplementation(() => {});
        try {
            await extract(pathname, path.join(dir, "out"), [], false, false, false, undefined, false, false);
        } finally {
            spy.mockRestore();
        }
        expect(fs.readFileSync(path.join(dir, "out", "HELLO.TXT"), "latin1")).to.equal("AAB");
    });

    it("is damaged if its checksum is wrong", () => {
        expect(list(write("HELLO.TQT", makeSqueezed(1)))).to.eql(["HELLO.TXT        3  damaged: bad checksum"]);
    });

    it("is listed without a size if it's crunched, since nothing says what it is", () => {
        const pathname = write("HELLO.TZT", Uint8Array.from([0x76, 0xFE, ...Buffer.from("HELLO.TXT\0", "latin1"), 1]));
        expect(list(pathname)).to.eql(["HELLO.TXT           compressed in a way that isn't supported (crunched)"]);
        const [file] = expandFile(pathname, false, false).map(inFile => fileToJson(inFile, undefined));
        expect(file.unreadable).to.equal("compressed in a way that isn't supported (crunched)");
        expect(file.cpmCompressed).to.eql({method: "crunched"});
    });
});
