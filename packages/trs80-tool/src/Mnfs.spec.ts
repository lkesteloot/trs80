import fs from "fs";
import os from "os";
import path from "path";
import {fileURLToPath} from "url";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {decodeFloppyFileSystem, decodeTrs80File, isFloppy, MnfsTime, type Trs80Floppy} from "trs80-base";
import {chooseBootModel} from "trs80-disk";
import {extract, extractJson} from "./extract.js";
import {floppyToInfoJson} from "./info.js";
import {floppyInputFiles, MnfsInputFile, loadInputFile, patternMatchesDirectory, selectInputFiles} from "./InputFile.js";
import {infoJson, type ReportOutput} from "./report.js";
import {mnfsTimeToJsonString, mnfsTimeToListingString} from "./utils.js";

// A volume with a tree of directories, in the testdata of trs80-base.
const TREE_720 = fileURLToPath(new URL(
    "../../trs80-base/testdata/mnfs/fixtures/populated/tree-720.dmk.gz", import.meta.url));

/**
 * Read the gzipped DMK image that holds the tree volume, as a floppy.
 */
function readTree(): Trs80Floppy {
    const decoded = decodeTrs80File(fs.readFileSync(TREE_720), {filename: "tree-720.dmk.gz"});
    if (!isFloppy(decoded)) {
        throw new Error("The tree image isn't a floppy");
    }
    return decoded;
}

describe("MNFS times in the tool", () => {
    // Raw values from the table in MNFS_SPEC.md section 9, with what each kind shows in a listing and in JSON.
    const cases: [number, string, string | undefined][] = [
        [0x2B08A8BF, "29/02/2000 23:59", "2000-02-29T23:59Z"],
        [0x14B2A8C0, "04/07/1984 00:00", "1984-07-04T00:00"],
        [0x13D9FFFF, "30/11/1983", "1983-11-30"],
        [0x115AFFFE, "03/1982", "1982-03"],
        [0x0FB2FFFD, "1981", "1981"],
        [0, "", undefined],
    ];

    for (const [raw, listing, json] of cases) {
        it(`formats 0x${raw.toString(16)}`, () => {
            const time = new MnfsTime(raw);
            expect(mnfsTimeToListingString(time)).to.equal(listing);
            expect(mnfsTimeToJsonString(time)).to.equal(json);
        });
    }
});

describe("MNFS volumes in the tool", () => {
    it("lists the files by path, with sizes and dates", () => {
        const fileSystem = decodeFloppyFileSystem(readTree());
        expect(fileSystem).not.to.equal(undefined);
        const inFiles = floppyInputFiles(fileSystem!, false);
        const byName = new Map(inFiles.map(inFile => [inFile.filename, inFile]));
        expect(byName.has("DOCS/LEVEL2/S20000.DAT")).to.equal(true);
        expect(byName.has("LETTER.TXT")).to.equal(true);
        expect(inFiles.length).to.equal(9);

        const big = byName.get("DOCS/LEVEL2/S20000.DAT")!;
        expect(big).to.be.instanceOf(MnfsInputFile);
        expect(big.binary.length).to.equal(20000);
        expect(big.hasDirectories()).to.equal(true);
        expect(big.getJsonDate()).to.equal("2026-12-12T10:30Z");
        expect(byName.get("LETTER.TXT")!.binary.length).to.equal(318);
    });

    it("takes a name without wildcards as a path from the root, but a wildcard in every directory", () => {
        const fileSystem = decodeFloppyFileSystem(readTree());
        const inFiles = floppyInputFiles(fileSystem!, false);
        const select = (pattern: string): string[] =>
            selectInputFiles(inFiles, [pattern]).selected.map(inFile => inFile.filename);

        expect(select("s1.dat")).to.eql(["S1.DAT"]);
        expect(select("/S1.DAT")).to.eql(["S1.DAT"]);
        // S3000.DAT is in DOCS, not at the top.
        expect(selectInputFiles(inFiles, ["S3000.DAT"]).unmatchedPattern).to.equal("S3000.DAT");
        expect(select("docs/s3000.dat")).to.eql(["DOCS/S3000.DAT"]);
        expect(select("s3*.dat")).to.eql(["DOCS/S3000.DAT"]);
        expect(select("DOCS/*.DAT")).to.eql(["DOCS/S3000.DAT"]);
        expect(select("DOCS/**.DAT")).to.eql(["DOCS/LEVEL2/S20000.DAT", "DOCS/S3000.DAT"]);
        expect(patternMatchesDirectory("EMPTYDIR", "emptydir")).to.equal(true);
        expect(patternMatchesDirectory("DOCS/EMPTYDIR", "emptydir")).to.equal(false);
        expect(patternMatchesDirectory("DOCS/EMPTYDIR", "*dir")).to.equal(true);
    });

    it("gives the container JSON", () => {
        const fileSystem = decodeFloppyFileSystem(readTree());
        const inFile = floppyInputFiles(fileSystem!, false).find(f => f.filename === "S1.DAT")!;
        const container = inFile.getJsonContainer();
        expect(container.mnfs).to.eql({
            osFile: false,
            hidden: false,
            alias: "S1.DAT",
            attributes: ["archive"],
            lrl: 0,
            inode: container.mnfs!.inode,
            created: "2026-12-12T10:30Z",
        });
    });

    it("loads through loadInputFile", () => {
        const loaded = loadInputFile(TREE_720, false, false);
        expect(loaded.os).to.equal("MNFS 1.0 draft 2");
        expect(loaded.inFiles.length).to.equal(9);
    });

    it("says in info --json that it's MNFS and a Model III disk", () => {
        const info = floppyToInfoJson(readTree(), true, undefined);
        expect(info.os!.name).to.equal("MNFS 1.0 draft 2");
        expect(info.os!.fileCount).to.equal(9);
        expect(info.os!.mnfs).to.eql({
            label: "TREE720",
            volumeId: "b241edd8edd8ee0a",
            version: "1.0",
            draftRevision: 2,
            blocks: 720,
            clusterSizeBlocks: 1,
            fileCount: 9,
            directoryCount: 7,
            readOnly: false,
            superblockUsed: "primary",
            bootable: false,
            problemCount: 0,
        });
        expect(info.model!.number).to.equal(3);
        expect(info.model!.guessed).to.equal(false);
    });

    it("chooses a Model III to boot", () => {
        const floppy = readTree();
        const choice = chooseBootModel(decodeFloppyFileSystem(floppy), floppy);
        expect(choice.model).to.equal(3);
        expect(choice.guessed).to.equal(false);
    });

    describe("info --report", () => {
        afterEach(() => {
            vi.restoreAllMocks();
        });

        it("reports the files", () => {
            const spy = vi.spyOn(console, "log").mockImplementation(() => {});
            infoJson([TREE_720]);
            const output = JSON.parse(spy.mock.calls[0][0] as string) as ReportOutput;
            const report = output.reports[0];
            expect(report.os!.name).to.equal("MNFS 1.0 draft 2");
            expect(report.os!.sideCount).to.equal(1);
            expect(report.os!.sectorsPerTrack).to.equal(18);
            const files = report.files!;
            expect(files.length).to.equal(9);
            const big = files.find(file => file.filename === "DOCS/LEVEL2/S20000.DAT")!;
            expect(big.size).to.equal(20000);
            expect(big.date).to.equal("12/12/2026 10:30");
            expect(big.flags).to.equal("---A-");
            expect(big.isSystem).to.equal(false);
            expect(big.isHidden).to.equal(false);
        });
    });

    describe("extract", () => {
        let dir: string;
        beforeEach(() => {
            dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-mnfs-"));
            vi.spyOn(console, "log").mockImplementation(() => {});
        });
        afterEach(() => {
            vi.restoreAllMocks();
            fs.rmSync(dir, { recursive: true, force: true });
        });

        /** The lines that extract printed. */
        function printed(): string[] {
            return vi.mocked(console.log).mock.calls.map(call => String(call[0]));
        }

        it("makes the empty directories along with the files", () => {
            const out = path.join(dir, "out");
            extract(TREE_720, out, [], false, false, false, undefined, false, false);
            expect(fs.statSync(path.join(out, "EMPTYDIR")).isDirectory()).to.equal(true);
            expect(fs.readdirSync(path.join(out, "EMPTYDIR"))).to.eql([]);
            expect(fs.statSync(path.join(out, "DOCS", "S3000.DAT")).size).to.equal(3000);
            expect(printed()).to.contain("Made directory " + path.join(out, "EMPTYDIR") + ".");
            expect(printed()).to.contain("Extracted 9 files, made 1 empty directory");
        });

        it("makes an empty directory that a pattern selects, and only then", () => {
            const named = path.join(dir, "named");
            extract(TREE_720, named, ["EMPTYDIR"], false, false, false, undefined, false, false);
            expect(fs.readdirSync(named)).to.eql(["EMPTYDIR"]);

            const files = path.join(dir, "files");
            extract(TREE_720, files, ["*.DAT"], false, false, false, undefined, false, false);
            expect(fs.existsSync(path.join(files, "EMPTYDIR"))).to.equal(false);

            expect(() => extract(TREE_720, path.join(dir, "none"), ["EMPTYDIR", "NOPE"], false, false, false,
                undefined, false, false)).toThrow(/matches "NOPE"/);
        });

        it("lowercases the directory's name with the files'", () => {
            const out = path.join(dir, "lower");
            extract(TREE_720, out, [], false, false, false, undefined, false, true);
            expect(fs.readdirSync(out)).to.contain("emptydir");
        });

        it("records the empty directories in the JSON", () => {
            extractJson(TREE_720, [], false, false, undefined, false, false);
            const output = JSON.parse(printed()[0]) as {infiles: {emptyDirectories?: string[]}[]};
            expect(output.infiles[0].emptyDirectories).to.eql(["EMPTYDIR"]);
        });
    });
});
