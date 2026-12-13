import fs from "fs";
import zlib from "zlib";
import {DiskSession} from "trs80-disk";
import {describe, expect, it} from "vitest";
import {addPlanned, makeFolders, planAddFiles} from "./Actions.js";
import {type FileRow, filterRows, getFileRows} from "./FileRows.js";
import {planExtraction} from "./Extracting.js";
import {expandFolderRows, folderLeftFull, listFolder, moveProblem, parentFolder, relativeName, resolveFolder, rowsToMove, withoutNestedRows} from "./Folders.js";
import {textFile} from "./TestHelpers.js";

/**
 * An MNFS session with the folders A, A/SUB, B, and EMPTY and the files A/ONE.BAS, A/SUB/DEEP.BAS, A/SUB/NOTE.TXT, B/TWO.TXT,
 * and TOP.TXT.
 */
async function makeTree(): Promise<{session: DiskSession, rows: FileRow[]}> {
    const url = new URL("../../../trs80-base/testdata/mnfs/fixtures/empty/empty-720.dmk.gz", import.meta.url);
    const session = DiskSession.fromBinary("mnfs.dmk", new Uint8Array(zlib.gunzipSync(fs.readFileSync(url))));
    await makeFolders(session, ["A", "A/SUB", "B", "EMPTY"]);
    for (const path of ["A/ONE.BAS", "A/SUB/DEEP.BAS", "A/SUB/NOTE.TXT", "B/TWO.TXT", "TOP.TXT"]) {
        const options = {ascii: false, binary: false, text: false, system: false, invisible: false, overwrite: false, as: path};
        await addPlanned(session, await planAddFiles(session, [textFile("x.txt", "hi\n")], options), options);
    }
    return {session, rows: getFileRows(session, true, false, true)};
}

/** The full names of rows. */
function namesOf(rows: readonly FileRow[]): string[] {
    return rows.map(row => row.fullName);
}

describe("folder paths", () => {
    it("finds a folder's parent", () => {
        expect(parentFolder("A/SUB")).to.equal("A");
        expect(parentFolder("A")).to.equal("");
        expect(parentFolder("")).to.equal("");
    });
});

describe("listFolder", () => {
    it("lists a folder's own folders first, and then its files", async () => {
        const {rows} = await makeTree();
        expect(namesOf(listFolder(rows, "", "", false)).sort()).to.eql(["A/", "B/", "EMPTY/", "TOP.TXT"]);
        // The folders come before the files.
        expect(namesOf(listFolder(rows, "", "", false)).indexOf("TOP.TXT")).to.equal(3);
        expect(namesOf(listFolder(rows, "A", "", false))).to.eql(["A/SUB/", "A/ONE.BAS"]);
        expect(namesOf(listFolder(rows, "A/SUB", "", false)).sort()).to.eql(["A/SUB/DEEP.BAS", "A/SUB/NOTE.TXT"]);
        expect(listFolder(rows, "EMPTY", "", false)).to.eql([]);
    });

    it("searches the folder and everything below it, with names relative to it", async () => {
        const {rows} = await makeTree();
        const found = listFolder(rows, "A", "*.BAS", false);
        expect(namesOf(found).sort()).to.eql(["A/ONE.BAS", "A/SUB/DEEP.BAS"]);
        expect(found.map(row => relativeName(row, "A")).sort()).to.eql(["ONE.BAS", "SUB/DEEP.BAS"]);

        // Names outside the folder don't match, and a name finds a folder.
        expect(namesOf(listFolder(rows, "A/SUB", "*.BAS", false))).to.eql(["A/SUB/DEEP.BAS"]);
        expect(namesOf(listFolder(rows, "A", "sub", false))).to.eql(["A/SUB/"]);
        // A name without a "/" matches the last part, in any folder below.
        expect(namesOf(listFolder(rows, "", "two.txt", false))).to.eql(["B/TWO.TXT"]);
        expect(namesOf(listFolder(rows, "A", "two.txt", false))).to.eql([]);
        expect(namesOf(listFolder(rows, "", "B/two.txt", false))).to.eql(["B/TWO.TXT"]);
        // Folders don't match a wildcard for files.
        expect(namesOf(listFolder(rows, "", "*.TXT", false)).sort()).to.eql(["A/SUB/NOTE.TXT", "B/TWO.TXT", "TOP.TXT"]);
    });

    it("leaves out hidden rows unless they're wanted", async () => {
        const {rows} = await makeTree();
        const hidden = rows.map(row => row.fullName === "TOP.TXT" ? {...row, isHidden: true} : row);
        expect(namesOf(listFolder(hidden, "", "", false)).sort()).to.eql(["A/", "B/", "EMPTY/"]);
        expect(namesOf(listFolder(hidden, "", "", true))).to.contain("TOP.TXT");
    });
});

describe("filtering inside a folder", () => {
    it("never matches rows outside the folder", async () => {
        const {rows} = await makeTree();
        // TOP.TXT is in no folder, and its name past "A/".length would otherwise be cut and compared.
        const found = namesOf(filterRows(rows, "*.TXT", "A"));
        expect(found).to.eql(["A/SUB/NOTE.TXT"]);
        expect(namesOf(filterRows(rows, "*.TXT", "B"))).to.eql(["B/TWO.TXT"]);
    });
});

describe("resolveFolder", () => {
    it("keeps a folder that exists, in the disk's spelling, and otherwise falls back to the nearest ancestor", async () => {
        const {rows} = await makeTree();
        expect(resolveFolder(rows, "A/SUB")).to.equal("A/SUB");
        expect(resolveFolder(rows, "a/sub")).to.equal("A/SUB");
        expect(resolveFolder(rows, "A/GONE/DEEPER")).to.equal("A");
        expect(resolveFolder(rows, "GONE")).to.equal("");
        expect(resolveFolder(rows, "")).to.equal("");
    });
});

describe("expandFolderRows", () => {
    it("adds what's below each selected folder, once", async () => {
        const {rows} = await makeTree();
        const byName = (name: string): FileRow => rows.find(row => row.fullName === name)!;
        const expanded = expandFolderRows(rows, [byName("A/"), byName("A/ONE.BAS"), byName("TOP.TXT")]);
        expect(namesOf(expanded).sort()).to.eql(["A/", "A/ONE.BAS", "A/SUB/", "A/SUB/DEEP.BAS", "A/SUB/NOTE.TXT", "TOP.TXT"]);
        expect(namesOf(expandFolderRows(rows, [byName("EMPTY/")]))).to.eql(["EMPTY/"]);
    });
});

describe("moveProblem", () => {
    it("refuses a folder into itself or below, and rows that are there already", async () => {
        const {rows} = await makeTree();
        const byName = (name: string): FileRow => rows.find(row => row.fullName === name)!;
        expect(moveProblem([byName("A/")], "A")).to.contain("itself");
        expect(moveProblem([byName("A/")], "A/SUB")).to.contain("itself");
        expect(moveProblem([byName("A/")], "B")).to.equal(undefined);
        expect(moveProblem([byName("A/ONE.BAS")], "A")).to.contain("already");
        expect(moveProblem([byName("A/ONE.BAS"), byName("TOP.TXT")], "A")).to.equal(undefined);
        expect(namesOf(rowsToMove([byName("A/ONE.BAS"), byName("TOP.TXT")], "A"))).to.eql(["TOP.TXT"]);
        expect(moveProblem([byName("TOP.TXT")], "")).to.contain("already");
    });
});

describe("rows inside a folder that's also selected", () => {
    it("goes along with the folder when moving, and lets a folder be deleted if all of it is selected", async () => {
        const {rows} = await makeTree();
        const byName = (name: string): FileRow => rows.find(row => row.fullName === name)!;
        const selected = [byName("A/"), byName("A/ONE.BAS"), byName("A/SUB/DEEP.BAS"), byName("TOP.TXT")];
        expect(namesOf(withoutNestedRows(selected))).to.eql(["A/", "TOP.TXT"]);
        expect(namesOf(rowsToMove(selected, "B"))).to.eql(["A/", "TOP.TXT"]);
        expect(moveProblem([byName("A/"), byName("A/ONE.BAS")], "")).to.contain("already");

        expect(folderLeftFull(rows, [byName("A/")])?.fullName).to.equal("A/");
        expect(folderLeftFull(rows, [byName("EMPTY/")])).to.equal(undefined);
        const everything = rows.filter(row => row.fullName.startsWith("A/"));
        expect(folderLeftFull(rows, everything)).to.equal(undefined);
        expect(folderLeftFull(rows, everything.filter(row => row.fullName !== "A/SUB/NOTE.TXT"))?.fullName).to.equal("A/");
    });
});

describe("extracting from inside a folder", () => {
    it("keeps whole paths, as trs80-tool does, and a selected folder brings what's in it", async () => {
        const {rows} = await makeTree();
        const byName = (name: string): FileRow => rows.find(row => row.fullName === name)!;
        const expanded = expandFolderRows(rows, [byName("A/SUB/"), byName("A/ONE.BAS")]);

        const atTop = planExtraction(expanded, {}).map(file => file.path.join("/"));
        expect(atTop.sort()).to.eql(["A/ONE.BAS", "A/SUB", "A/SUB/DEEP.BAS", "A/SUB/NOTE.TXT"]);
    });
});
