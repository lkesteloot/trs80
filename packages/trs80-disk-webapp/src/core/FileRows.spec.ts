import fs from "fs";
import {fileURLToPath} from "url";
import {describe, expect, it} from "vitest";
import {CPM_VERIFIED_LAYOUTS, makeCpmTestDisk} from "trs80-base";
import {DiskSession} from "trs80-disk";
import {kill, rename} from "./Actions.js";
import {FileKind, fileKindToString, filterRows, getFileRows, hasDeletedFileSupport} from "./FileRows.js";
import {OpenDisk} from "./OpenDisk.js";
import {openFiles} from "./Opening.js";
import {makeBlankDisk, makeDiskWithFiles} from "./TestHelpers.js";

describe("getFileRows", () => {
    it("lists a BASIC program and a CMD file", async () => {
        const disk = await makeDiskWithFiles();
        const rows = getFileRows(disk.session, false);
        expect(rows.map(row => row.fullName)).to.eql(["HELLO/BAS", "PROG/CMD"]);

        const [hello, prog] = rows;
        expect(hello.name).to.equal("HELLO");
        expect(hello.extension).to.equal("BAS");
        expect(hello.hostName).to.equal("HELLO.BAS");
        expect(hello.kind).to.equal(FileKind.BASIC);
        expect(fileKindToString(hello.kind)).to.equal("BASIC program");
        expect(hello.size).to.be.greaterThan(0);
        expect(hello.attributes?.invisible).to.equal(false);
        expect(hello.attributes?.system).to.equal(false);
        expect(hello.attributes?.hasPasswords).to.equal(false);
        expect(hello.attributes?.protection).to.be.a("string");
        expect(hello.damage).to.equal(undefined);
        expect(hello.date?.getFullYear()).to.equal(2001);
        expect(hello.dateText).to.contain("2001");

        expect(prog.kind).to.equal(FileKind.CMD);
        expect(prog.size).to.equal(11);
        expect(prog.bytes.length).to.equal(11);
    });

    it("has no rows for an empty disk", async () => {
        const disk = await makeBlankDisk();
        expect(getFileRows(disk.session, false)).to.eql([]);
        expect(getFileRows(disk.session, true).length).to.be.greaterThan(0);
    });
});

describe("filterRows", () => {
    it("matches wildcards, case-insensitively, as the CLI does", async () => {
        const disk = await makeDiskWithFiles();
        const rows = getFileRows(disk.session, false);
        expect(filterRows(rows, "").length).to.equal(2);
        expect(filterRows(rows, "*.bas").map(row => row.fullName)).to.eql(["HELLO/BAS"]);
        expect(filterRows(rows, "*/cmd").map(row => row.fullName)).to.eql(["PROG/CMD"]);
        expect(filterRows(rows, "h* p*").length).to.equal(2);
        expect(filterRows(rows, "hel").length).to.equal(0);
    });
});

describe("deleted file rows", () => {
    it("has no deleted rows unless they're asked for", async () => {
        const disk = await makeDiskWithFiles();
        await kill(disk.session, ["HELLO/BAS"]);
        expect(getFileRows(disk.session, false).map(row => row.fullName)).to.eql(["PROG/CMD"]);
        expect(getFileRows(disk.session, true, false).every(row => row.deleted === undefined)).to.equal(true);
        expect(getFileRows(disk.session, false).every(row => row.deleted === undefined)).to.equal(true);
    });

    it("lists a killed file after the live ones, named by its slot", async () => {
        const disk = await makeDiskWithFiles();
        const original = getFileRows(disk.session, false)[0];
        await kill(disk.session, ["HELLO/BAS"]);

        const rows = getFileRows(disk.session, false, true);
        expect(rows.length).to.equal(2);
        const live = rows[0];
        const deleted = rows[1];
        expect(live.fullName).to.equal("PROG/CMD");
        expect(live.deleted).to.equal(undefined);

        expect(deleted.fullName).to.match(/^HELLO\/BAS@\d+$/);
        expect(deleted.name).to.equal("HELLO");
        expect(deleted.extension).to.equal("BAS");
        expect(deleted.hostName).to.equal("HELLO.BAS");
        expect(deleted.deleted?.extractable).to.equal(true);
        expect(deleted.deleted?.unkillRefusal).to.equal(undefined);
        expect(deleted.deleted?.unkillPattern).to.equal("HELLO/BAS");
        expect(deleted.deleted?.description).to.match(/^Deleted, /);
        expect(Array.from(deleted.bytes)).to.eql(Array.from(original.bytes));
    });

    it("gives two deleted files of one name different names, and unkill patterns with slots", async () => {
        const disk = await makeDiskWithFiles();
        await kill(disk.session, ["HELLO/BAS"]);
        await rename(disk.session, "PROG/CMD", "HELLO/BAS");
        await kill(disk.session, ["HELLO/BAS"]);

        const rows = getFileRows(disk.session, false, true);
        expect(rows.length).to.equal(2);
        expect(rows.every(row => row.deleted !== undefined)).to.equal(true);
        expect(rows.every(row => row.name === "HELLO" && row.extension === "BAS")).to.equal(true);
        expect(rows[0].fullName).to.not.equal(rows[1].fullName);
        for (const row of rows) {
            expect(row.deleted?.unkillPattern).to.equal(row.fullName);
        }
    });

    it("says that deleted files are supported on TRSDOS-family disks but not on CP/M", async () => {
        const disk = await makeBlankDisk();
        expect(hasDeletedFileSupport(disk.session)).to.equal(true);

        const layout = CPM_VERIFIED_LAYOUTS.find(layout => layout.name === "Standard system")!;
        const image = makeCpmTestDisk(layout, [], {banner: "Model 4 64K System CP/M 2.2 v2.32"});
        const session = DiskSession.fromBinary("cpm.dmk", new Uint8Array(image.binary));
        const cpmDisk = new OpenDisk(session, "cpm.dmk");
        expect(hasDeletedFileSupport(cpmDisk.session)).to.equal(false);
        expect(getFileRows(cpmDisk.session, false, true).every(row => row.deleted === undefined)).to.equal(true);
    });
});

describe("MNFS rows", () => {
    it("lists the files by path, with dates as precise as the volume recorded", async () => {
        const treePath = fileURLToPath(new URL(
            "../../../trs80-base/testdata/mnfs/fixtures/populated/tree-720.dmk.gz", import.meta.url));
        const bytes = new Uint8Array(fs.readFileSync(treePath));
        const result = await openFiles([{file: new File([bytes as BlobPart], "tree-720.dmk.gz")}]);
        expect(result.disks.length).to.equal(1);

        const rows = getFileRows(result.disks[0].session, false);
        expect(rows.length).to.equal(9);
        const row = rows.find(r => r.hostName === "DOCS/LEVEL2/S20000.DAT");
        expect(row).not.to.equal(undefined);
        expect(row!.hasDirectories).to.equal(true);
        expect(row!.size).to.equal(20000);
        expect(row!.dateText).to.equal("2026-12-12 10:30");
    });
});
