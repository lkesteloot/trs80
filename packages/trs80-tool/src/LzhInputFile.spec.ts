import fs from "fs";
import os from "os";
import path from "path";
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {setColorLevel} from "./colors.js";
import {dirJsonInfiles, dirListingLines} from "./dir.js";
import {infoJsonInfiles} from "./info.js";
import {expandFile} from "./InputFile.js";
import {fileToJson} from "./json.js";

/**
 * An LZH archive of a stored file, dated May 12, 1991, at 5:36 pm, and one of a method that isn't supported.
 */
function makeLzh(crc: number): Uint8Array {
    const entry = (name: string, method: string) => {
        const header = [
            ...Buffer.from(method), 6, 0, 0, 0, 6, 0, 0, 0, 0x80, 0x8C, 0xAC, 0x16, 0x20, 0,
            name.length, ...Buffer.from(name), crc & 0xFF, crc >> 8];
        return [header.length, header.reduce((a, b) => a + b, 0) & 0xFF, ...header, ...Buffer.from("HELLO\r")];
    };
    return Uint8Array.from([...entry("HELLO.TXT", "-lh0-"), ...entry("NEW.TXT", "-lh5-"), 0]);
}

describe("a file in an LZH archive", () => {
    let dir = "";
    let pathname = "";

    beforeEach(() => {
        setColorLevel("off");
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-lzh-"));
        pathname = path.join(dir, "test.lzh");
        fs.writeFileSync(pathname, makeLzh(0xF5E0));
    });

    afterEach(() => {
        fs.rmSync(dir, {recursive: true, force: true});
    });

    it("is listed with its original size, its date, and what's wrong with it", () => {
        const list = () => dirListingLines(expandFile(pathname, false, false)).map(line => line.trimEnd());
        const unsupported = "NEW.TXT          6  12/05/1991 17:36 compressed in a way that isn't supported (method -lh5-)";
        expect(list()).to.eql(["HELLO.TXT        6  12/05/1991 17:36", unsupported]);
        fs.writeFileSync(pathname, makeLzh(0));
        expect(list()).to.eql(["HELLO.TXT        6  12/05/1991 17:36 damaged: bad CRC", unsupported]);
    });

    it("has its attributes in the JSON", () => {
        const [hello, unsupported] = expandFile(pathname, false, false).map(inFile => fileToJson(inFile, undefined));
        expect(hello.lzh).to.eql({method: "stored", compressedSize: 6, originalSize: 6});
        expect(hello.arc).to.be.undefined;
        expect(hello.date).to.equal("1991-05-12T17:36");
        expect(unsupported.unreadable).to.equal("compressed in a way that isn't supported (method -lh5-)");
    });

    it("is counted by info", () => {
        const [json] = infoJsonInfiles([pathname], false);
        expect(json.contentType).to.equal("lzhArchive");
        expect(json.archive).to.eql({fileCount: 2});
        expect(json.warnings).to.eql([]);
    });

    it("has a warning if the end of the archive is missing", () => {
        fs.writeFileSync(pathname, makeLzh(0xF5E0).subarray(0, -1));
        const [dirJson] = dirJsonInfiles([pathname], false, false, undefined, false);
        expect(dirJson.files?.length).to.equal(2);
        expect(dirJson.warnings).to.eql(["no end-of-archive mark"]);
        const [infoJson] = infoJsonInfiles([pathname], false);
        expect(infoJson.warnings).to.eql(["no end-of-archive mark"]);
    });
});
