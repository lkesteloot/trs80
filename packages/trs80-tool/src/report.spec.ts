import fs from "fs";
import os from "os";
import path from "path";
import {
    Density, findCpmVerifiedLayoutById, formatTrsdosDataDisk, makeCpmTestDisk, SectorData, TrsdosFormatDos,
} from "trs80-base";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {type DiskReport, infoJson, type ReportOutput} from "./report.js";

describe("info --report's write verdict", () => {
    let dir = "";

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-report-"));
    });

    afterEach(() => {
        fs.rmSync(dir, {recursive: true, force: true});
    });

    /**
     * Write an image to a file in the test's directory, run "info --report" on it, and return its report.
     */
    function reportOf(filename: string, binary: Uint8Array): DiskReport {
        const pathname = path.join(dir, filename);
        fs.writeFileSync(pathname, binary);
        const spy = vi.spyOn(console, "log").mockImplementation(() => {});
        try {
            infoJson([pathname]);
            const output = JSON.parse(spy.mock.calls[0][0] as string) as ReportOutput;
            return output.reports[0];
        } finally {
            spy.mockRestore();
        }
    }

    /**
     * A blank 40-cylinder TRSDOS 2.3 data disk, as a DMK image.
     */
    function trsdos23DataDisk(): Uint8Array {
        const floppy = formatTrsdosDataDisk({dos: TrsdosFormatDos.TRSDOS_2_3, cylinders: 40, sides: 1});
        if (typeof floppy === "string") {
            throw new Error(floppy);
        }
        return floppy.binary;
    }

    it("says a TRSDOS disk is writable, and by which rules", () => {
        const report = reportOf("trsdos.dmk", trsdos23DataDisk());
        expect(report.os?.write).to.eql({access: "writable", ruleSet: "TRSDOS 2.x", blockers: []});
        expect(report.os).not.to.have.property("writeException");
    });

    it("lists what stops a TRSDOS disk from being written", () => {
        const binary = trsdos23DataDisk().slice();
        // The DMK header's write-protect flag.
        binary[0] = 0xFF;
        const write = reportOf("protected.dmk", binary).os?.write;
        expect(write?.access).to.equal("read-only");
        expect(write?.blockers.map(blocker => [blocker.kind, blocker.forceable])).to.eql([["write-protected", true]]);
    });

    it("names the boot loader apart from the DOS, and leaves it out when the DOS boots itself", () => {
        const floppy = formatTrsdosDataDisk({dos: TrsdosFormatDos.LDOS_5_3, cylinders: 40, sides: 1});
        if (typeof floppy === "string") {
            throw new Error(floppy);
        }
        expect(reportOf("plain.dmk", floppy.binary).os).not.to.have.property("bootLoader");

        // FreHD's handshake, after the model byte, in the boot sector.
        const position = floppy.getGeometry().bootTrack!.firstSectorPosition();
        const data = floppy.readSector(position)!.data.slice();
        data.set([0x3E, 0x04, 0xD3, 0xC5, 0xDB, 0xC4, 0xFE, 0xFE], 0x80);
        floppy.writeSector(position, new SectorData(data, position, Density.DOUBLE));
        const os = reportOf("frehd.dmk", floppy.binary).os;
        expect(os?.bootLoader).to.equal("FreHD");
        expect(os?.name).to.equal("LDOS 5.3");
    });

    it("says a CP/M disk is writable, with no rules", () => {
        const layout = findCpmVerifiedLayoutById("mm-system");
        if (layout === undefined) {
            throw new Error("No mm-system preset");
        }
        const files = [{name: "A.TXT", contents: new TextEncoder().encode("Hello, world.\r\n\x1A")}];
        const binary = makeCpmTestDisk(layout, files, {banner: "Model 4 64K System CP/M 2.2 v2.32"}).binary;
        expect(reportOf("cpm.dmk", binary).os?.write).to.eql({access: "writable", blockers: []});
    });
});
