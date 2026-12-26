import fs from "fs";
import zlib from "zlib";
import {BasicDialect, checkMnfs, type FloppyDisk, makeTrsdos23TestDisk, Mnfs, MnfsAttribute, MnfsEntryType, MnfsVerdict} from "trs80-base";
import {describe, expect, it} from "vitest";
import {DiskError, DiskErrorKind} from "./DiskError.js";
import {
    type AddOptions, addFiles, changeAttributes, changeDiskInfo, killFiles, listAttributes, makeDirectories, moveFiles, planAdd,
    readDiskInfo, removeDirectories, renameFile, unkillFiles,
} from "./DiskFileOperations.js";
import {AllocationUnit, DiskSession, DiskWritePurpose} from "./DiskSession.js";
import {countFilesToErase, describeFilesToErase} from "./DiskCreate.js";
import {readMnfsLabel} from "./DiskFileOperations.js";

const DEFAULT_OPTIONS: AddOptions = {
    ascii: false, binary: false, text: false, basic: BasicDialect.MODEL_III, system: false, invisible: false,
    overwrite: false,
};

/**
 * Open one of the MNFS package's images, as a session on a fresh copy.
 *
 * @param name the image's group and name, such as "populated/tree-720".
 * @param force whether the session has --force.
 */
function openFixture(name: string, force = false): DiskSession {
    const url = new URL(`../../trs80-base/testdata/mnfs/fixtures/${name}.dmk.gz`, import.meta.url);
    const binary = new Uint8Array(zlib.gunzipSync(fs.readFileSync(url)));
    return DiskSession.fromBinary("test.dmk", binary, {force});
}

/**
 * A session on a TRSDOS 2.3 disk, which has no directories.
 */
function trsdosSession(): DiskSession {
    return DiskSession.fromBinary("t.jv1", makeTrsdos23TestDisk([{name: "HELLO/BAS",
        extents: [{lump: 3, granuleOffset: 0, granuleCount: 2}], size: 1000}]).binary);
}

/**
 * Open the session's image again from its bytes, as saving it and opening the file would.
 */
function reopen(session: DiskSession): DiskSession {
    session.requireSaveable();
    return DiskSession.fromBinary("test.dmk", session.fileBytes());
}

/**
 * The paths of everything on the session's disk, without the leading "/", with "/" after a directory's.
 */
function paths(session: DiskSession): string[] {
    const mnfs = session.fileSystem;
    expect(mnfs).to.be.instanceOf(Mnfs);
    return (mnfs as Mnfs).entries.map(entry => entry.path.substring(1) +
        (entry.type === MnfsEntryType.DIRECTORY ? "/" : "")).sort();
}

/**
 * The reopened disk's files by path, checking that it's a clean MNFS volume.
 */
function reopenedPaths(session: DiskSession): string[] {
    const again = reopen(session);
    const mnfs = again.fileSystem;
    expect(mnfs).to.be.instanceOf(Mnfs);
    expect(checkMnfs(mnfs as Mnfs).verdict).to.equal(MnfsVerdict.CLEAN);
    return paths(again);
}

/**
 * The contents of a file of the session's disk.
 */
function contentsOf(session: DiskSession, path: string): Uint8Array {
    const mnfs = session.fileSystem as Mnfs;
    const entry = mnfs.entries.find(entry => entry.path === "/" + path);
    expect(entry).to.not.equal(undefined);
    return mnfs.readFile(entry!);
}

/**
 * A host file made from text.
 */
function hostFile(name: string, text: string): {label: string, name: string, bytes: Uint8Array} {
    return {label: "dir/" + name, name, bytes: new TextEncoder().encode(text)};
}

/**
 * Add one host file, planning and adding as the commands do.
 */
function add(session: DiskSession, name: string, text: string, options: Partial<AddOptions> = {}) {
    const fullOptions = {...DEFAULT_OPTIONS, ...options};
    const plan = planAdd(session, [hostFile(name, text)], fullOptions);
    return addFiles(session, plan, fullOptions);
}

/**
 * The error that the function throws, failing the test if it doesn't throw a DiskError.
 */
function errorOf(run: () => void): DiskError {
    try {
        run();
    } catch (e) {
        expect(e).to.be.instanceOf(DiskError);
        return e as DiskError;
    }
    expect.fail("expected a DiskError");
}

describe("writing MNFS disks", () => {
    it("is writable when clean", () => {
        expect(openFixture("populated/tree-720").getReadOnlyReason()).to.equal(undefined);
        expect(openFixture("empty/empty-720").getReadOnlyReason()).to.equal(undefined);
    });

    describe("add", () => {
        it("copies a host file byte for byte under its own name", () => {
            const session = openFixture("empty/empty-720");
            const result = add(session, "Hello World.TXT", "one\ntwo\r\n");
            expect(result.files.map(file => file.name)).to.eql(["Hello World.TXT"]);
            expect(new TextDecoder().decode(contentsOf(session, "Hello World.TXT"))).to.equal("one\ntwo\r\n");
            expect(reopenedPaths(session)).to.eql(["Hello World.TXT"]);
        });

        it("puts a file in a directory with --as, and records its time in UTC", () => {
            const session = openFixture("populated/tree-720");
            const plan = planAdd(session, [{...hostFile("x.dat", "data"), date: new Date(Date.UTC(2020, 4, 6, 7, 8, 10))}],
                {...DEFAULT_OPTIONS, as: "docs/x.txt"});
            expect(plan[0].problem).to.equal(undefined);
            addFiles(session, plan, {...DEFAULT_OPTIONS, as: "docs/x.txt"});

            const again = reopen(session).fileSystem as Mnfs;
            const entry = again.entries.find(entry => entry.path === "/DOCS/x.txt");
            expect(entry).to.not.equal(undefined);
            expect(entry!.modified.value).to.equal("2020-05-06T07:08:10Z");
            expect(entry!.attributes).to.equal(MnfsAttribute.ARCHIVE);
        });

        it("takes --date as a date only and --system and --invisible as attributes", () => {
            const session = openFixture("empty/empty-720");
            add(session, "a.bin", "x", {system: true, invisible: true, date: new Date(1983, 4, 1)});
            const entry = (reopen(session).fileSystem as Mnfs).entries[0];
            expect(entry.attributes).to.equal(MnfsAttribute.ARCHIVE | MnfsAttribute.SYSTEM | MnfsAttribute.HIDDEN);
            expect(entry.modified.value).to.equal("1983-05-01");
        });

        it("converts line endings only with --text", () => {
            const session = openFixture("empty/empty-720");
            const result = add(session, "a.txt", "one\ntwo\r\nthree\n", {text: true});
            expect(Array.from(contentsOf(session, "a.txt"))).to.eql(Array.from(new TextEncoder().encode("one\rtwo\rthree\r")));
            expect(result.files[0].conversionMessages).to.eql(["Converted line endings of a.txt."]);
        });

        it("doesn't tokenize BASIC", () => {
            const session = openFixture("empty/empty-720");
            add(session, "prog.bas", "10 PRINT 1\n");
            expect(new TextDecoder().decode(contentsOf(session, "prog.bas"))).to.equal("10 PRINT 1\n");
        });

        it("refuses --ascii", () => {
            const session = openFixture("empty/empty-720");
            const message = errorOf(() => planAdd(session, [hostFile("a.txt", "x")], {...DEFAULT_OPTIONS, ascii: true})).message;
            expect(message).to.contain("--ascii doesn't apply to MNFS disks");
        });

        it("replaces a file only with --overwrite", () => {
            const session = openFixture("populated/tree-720");
            const options = {...DEFAULT_OPTIONS, as: "letter.txt"};
            const plan = planAdd(session, [hostFile("x", "new")], options);
            expect(plan[0].existingName).to.equal("LETTER.TXT");
            expect(errorOf(() => addFiles(session, plan, options)).message).to.contain("already on the disk");
            expect(paths(session)).to.contain("LETTER.TXT");

            const result = addFiles(session, plan, {...options, overwrite: true});
            expect(result.files).to.eql([{name: "LETTER.TXT", size: 3, replaced: true, conversionMessages: []}]);
            expect(new TextDecoder().decode(contentsOf(session, "LETTER.TXT"))).to.equal("new");
            expect(reopenedPaths(session)).to.contain("LETTER.TXT");
        });

        it("puts files in the directory that --into names, each under its host name", () => {
            const session = openFixture("populated/tree-720");
            const plan = planAdd(session, [hostFile("one.txt", "1"), hostFile("two.txt", "2")],
                {...DEFAULT_OPTIONS, into: "/docs/"});
            expect(plan.map(item => item.problem)).to.eql([undefined, undefined]);
            expect(plan.map(item => item.name)).to.eql(["docs/one.txt", "docs/two.txt"]);
            addFiles(session, plan, {...DEFAULT_OPTIONS, into: "docs"});
            expect(reopenedPaths(session)).to.contain("DOCS/one.txt");
            expect(reopenedPaths(session)).to.contain("DOCS/two.txt");

            // "/" is the top level.
            const top = planAdd(session, [hostFile("three.txt", "3")], {...DEFAULT_OPTIONS, into: "/"});
            expect(top[0].name).to.equal("three.txt");
        });

        it("refuses --into with --as, on a disk without directories, and for a directory that isn't there", () => {
            const session = openFixture("populated/tree-720");
            expect(errorOf(() => planAdd(session, [hostFile("x", "1")], {...DEFAULT_OPTIONS, into: "DOCS", as: "a"}))
                .message).to.contain("--into and --as");
            expect(planAdd(session, [hostFile("x", "1")], {...DEFAULT_OPTIONS, into: "NOPE"})[0].problem)
                .to.contain("\"mkdir\" makes it");
            expect(planAdd(session, [hostFile("x", "1")], {...DEFAULT_OPTIONS, into: "LETTER.TXT"})[0].problem)
                .to.contain("is a file, not a directory");

            const trsdos = trsdosSession();
            expect(errorOf(() => planAdd(trsdos, [hostFile("x", "1")], {...DEFAULT_OPTIONS, into: "DOCS"})).message)
                .to.contain("--into only applies to MNFS");
        });

        it("adds a file whose name is another file's alias", () => {
            const session = openFixture("empty/empty-720");
            add(session, "CHAPTER10.TXT", "chapter ten");
            const plan = planAdd(session, [hostFile("CHAPTER1.TXT", "chapter one")], DEFAULT_OPTIONS);
            expect(plan[0].existingName).to.equal(undefined);
            addFiles(session, plan, {...DEFAULT_OPTIONS, overwrite: true});
            expect(reopenedPaths(session)).to.eql(["CHAPTER1.TXT", "CHAPTER10.TXT"]);
            const mnfs = session.fileSystem as Mnfs;
            const text = (path: string): string =>
                new TextDecoder().decode(mnfs.readFile(mnfs.entries.find(entry => entry.path === path)!));
            expect(text("/CHAPTER10.TXT")).to.equal("chapter ten");
            expect(text("/CHAPTER1.TXT")).to.equal("chapter one");
        });

        it("finds a collision with a name in another case, in its directory", () => {
            const session = openFixture("populated/tree-720");
            const plan = planAdd(session, [hostFile("x", "x")], {...DEFAULT_OPTIONS, as: "DOCS/note.txt"});
            expect(plan[0].existingName).to.equal(undefined);
            const deep = planAdd(session, [hostFile("x", "x")], {...DEFAULT_OPTIONS, as: "Docs/Level2/Level3/Level4/Level5/Level6/NOTE.TXT"});
            expect(deep[0].existingName).to.equal("DOCS/LEVEL2/LEVEL3/LEVEL4/LEVEL5/LEVEL6/note.txt");
        });

        it("reports a bad name, a missing directory, and a directory's name as problems", () => {
            const session = openFixture("populated/tree-720");
            const problems = ["a:b", "NOPE/x.txt", "LETTER.TXT/x", "DOCS", "docs//x", "DOCS/ x", "x".repeat(64)].map(as =>
                planAdd(session, [hostFile("h", "x")], {...DEFAULT_OPTIONS, as})[0].problem);
            expect(problems[0]).to.contain("isn't a name that MNFS allows");
            expect(problems[1]).to.contain("\"mkdir\" makes it");
            expect(problems[2]).to.contain("is a file, not a directory");
            expect(problems[3]).to.contain("is a directory on the disk");
            expect(problems[4]).to.contain("empty name");
            expect(problems[5]).to.contain("starts or ends with a space");
            expect(problems[6]).to.contain("longest allowed");
            // A host name that isn't allowed is a problem too, and nothing changes.
            const hostProblem = planAdd(session, [hostFile("a?b.txt", "x")], DEFAULT_OPTIONS)[0].problem;
            expect(hostProblem).to.contain("isn't a name that MNFS allows");
        });

        it("refuses two files with one name, in any case", () => {
            const session = openFixture("empty/empty-720");
            const plan = planAdd(session, [hostFile("a.txt", "1"), hostFile("A.TXT", "2")], DEFAULT_OPTIONS);
            expect(plan[0].problem).to.equal(undefined);
            expect(plan[1].problem).to.contain("would both be A.TXT");
        });

        it("adds nothing when one file doesn't fit", () => {
            const session = openFixture("empty/empty-720");
            const before = session.fileBytes();
            const big = new Uint8Array(2*1024*1024);
            const plan = planAdd(session, [hostFile("small.txt", "x"), {label: "big", name: "big.dat", bytes: big}],
                DEFAULT_OPTIONS);
            const error = errorOf(() => addFiles(session, plan, DEFAULT_OPTIONS));
            expect(error.kind).to.equal(DiskErrorKind.DISK_FULL);
            expect(session.hasChanges()).to.equal(false);
            expect(Array.from(session.fileBytes())).to.eql(Array.from(before));
        });
    });

    describe("kill", () => {
        it("removes a wildcard's files in every directory", () => {
            const session = openFixture("populated/tree-720");
            const removed = killFiles(session, ["*.txt"]);
            expect(removed.sort()).to.eql(["DOCS/LEVEL2/LEVEL3/LEVEL4/LEVEL5/LEVEL6/note.txt", "LETTER.TXT"]);
            expect(reopenedPaths(session)).to.not.contain("LETTER.TXT");
        });

        it("takes a name without wildcards as a path from the root", () => {
            const session = openFixture("populated/tree-720");
            add(session, "S3000.DAT", "x");
            expect(killFiles(session, ["s3000.dat"])).to.eql(["S3000.DAT"]);
            expect(paths(session)).to.contain("DOCS/S3000.DAT");
            expect(killFiles(session, ["/docs/s3000.dat"])).to.eql(["DOCS/S3000.DAT"]);
        });

        it("doesn't take a file's alias as its name", () => {
            const session = openFixture("populated/tree-720");
            add(session, "Letter to Bob.txt", "x");
            const alias = (session.fileSystem as Mnfs).entries.find(entry => entry.path === "/Letter to Bob.txt")!.alias;
            expect(alias).to.not.equal("Letter to Bob.txt");

            expect(errorOf(() => killFiles(session, [alias])).kind).to.equal(DiskErrorKind.NOT_FOUND);
            expect(errorOf(() => killFiles(session, [alias.slice(0, -1) + "?"])).kind).to.equal(DiskErrorKind.NOT_FOUND);
            expect(killFiles(session, ["letter TO bob.txt"])).to.eql(["Letter to Bob.txt"]);
        });

        it("tells a name that ends in a dot from one that doesn't", () => {
            const session = openFixture("empty/empty-720");
            add(session, "ends", "x");
            expect(errorOf(() => killFiles(session, ["ends."])).kind).to.equal(DiskErrorKind.NOT_FOUND);
            add(session, "ends.", "x");
            expect(killFiles(session, ["ends."])).to.eql(["ends."]);
            expect(paths(session)).to.eql(["ends"]);
        });

        it("limits a wildcard with a directory to it", () => {
            const session = openFixture("populated/tree-720");
            expect(killFiles(session, ["docs/*.dat"])).to.eql(["DOCS/S3000.DAT"]);
            expect(paths(session)).to.contain("DOCS/LEVEL2/S20000.DAT");
        });

        it("refuses a directory and says to use rmdir", () => {
            const session = openFixture("populated/tree-720");
            const error = errorOf(() => killFiles(session, ["docs"]));
            expect(error.message).to.contain("is a directory; use rmdir");
            expect(session.hasChanges()).to.equal(false);
        });

        it("reports a pattern that matches nothing, and removes nothing", () => {
            const session = openFixture("populated/tree-720");
            const error = errorOf(() => killFiles(session, ["*.dat", "*.nope"]));
            expect(error.kind).to.equal(DiskErrorKind.NOT_FOUND);
            expect(session.hasChanges()).to.equal(false);
        });

        it("never lets a wildcard match a system file, but a name does", () => {
            const session = openFixture("populated/tree-720");
            changeAttributes(session, ["S0.DAT"], {system: true});
            expect(killFiles(session, ["s*.dat"])).to.not.contain("S0.DAT");
            // Named, it needs --force.
            expect(errorOf(() => killFiles(session, ["s0.dat"])).message).to.contain("without --force");
        });

        it("removes a read-only file only with --force", () => {
            const session = openFixture("populated/tree-720");
            changeAttributes(session, ["LETTER.TXT"], {readOnly: true});
            const error = errorOf(() => killFiles(session, ["LETTER.TXT"]));
            expect(error.message).to.contain("can't be deleted without --force (which goes before the first command).");
            expect(paths(session)).to.contain("LETTER.TXT");

            const forced = openFixture("populated/tree-720", true);
            changeAttributes(forced, ["LETTER.TXT"], {readOnly: true});
            expect(killFiles(forced, ["LETTER.TXT"])).to.eql(["LETTER.TXT"]);
        });

        it("includes hidden files in a wildcard", () => {
            const session = openFixture("populated/tree-720");
            changeAttributes(session, ["LETTER.TXT"], {invisible: true});
            expect(killFiles(session, ["*.txt"])).to.contain("LETTER.TXT");
        });
    });

    describe("rename", () => {
        it("renames in place, and keeps the directory when the new name has no slash", () => {
            const session = openFixture("populated/tree-720");
            expect(renameFile(session, "docs/s3000.dat", "Data.BIN")).to.eql(
                {oldName: "DOCS/S3000.DAT", newName: "DOCS/Data.BIN"});
            expect(reopenedPaths(session)).to.contain("DOCS/Data.BIN");
        });

        it("moves into a directory that exists, keeping the name", () => {
            const session = openFixture("populated/tree-720");
            expect(renameFile(session, "LETTER.TXT", "emptydir")).to.eql(
                {oldName: "LETTER.TXT", newName: "EMPTYDIR/LETTER.TXT"});
            expect(reopenedPaths(session)).to.contain("EMPTYDIR/LETTER.TXT");
        });

        it("moves to a path", () => {
            const session = openFixture("populated/tree-720");
            renameFile(session, "LETTER.TXT", "EMPTYDIR/Letter2.txt");
            expect(reopenedPaths(session)).to.contain("EMPTYDIR/Letter2.txt");
        });

        it("renames a directory, and treats a change of case as a rename", () => {
            const session = openFixture("populated/tree-720");
            expect(renameFile(session, "emptydir", "EmptyDir").newName).to.equal("EmptyDir");
            expect(reopenedPaths(session)).to.contain("EmptyDir/");
        });

        it("refuses an existing file's name", () => {
            const session = openFixture("populated/tree-720");
            expect(errorOf(() => renameFile(session, "S0.DAT", "s1.dat")).message).to.contain("can't be used");
            expect(errorOf(() => renameFile(session, "nope", "x")).kind).to.equal(DiskErrorKind.NOT_FOUND);
            expect(session.hasChanges()).to.equal(false);
        });

        it("refuses to move a directory into itself", () => {
            const session = openFixture("populated/tree-720");
            expect(errorOf(() => renameFile(session, "DOCS", "DOCS/LEVEL2")).message).to.contain("into itself");
        });

        it("moves a file to the top level when the new name is \"/\"", () => {
            const session = openFixture("populated/tree-720");
            expect(renameFile(session, "DOCS/S3000.DAT", "/")).to.eql({oldName: "DOCS/S3000.DAT", newName: "S3000.DAT"});
            expect(reopenedPaths(session)).to.contain("S3000.DAT");
            expect(reopenedPaths(session)).not.to.contain("DOCS/S3000.DAT");
        });
    });

    describe("moveFiles", () => {
        it("moves several files and directories into a directory, in one change", () => {
            const session = openFixture("populated/tree-720");
            const result = moveFiles(session, ["LETTER.TXT", "DOCS/S3000.DAT", "docs/level2"], "emptydir");
            expect(result).to.eql([
                {oldName: "LETTER.TXT", newName: "EMPTYDIR/LETTER.TXT"},
                {oldName: "DOCS/S3000.DAT", newName: "EMPTYDIR/S3000.DAT"},
                {oldName: "DOCS/LEVEL2", newName: "EMPTYDIR/LEVEL2"},
            ]);
            const after = reopenedPaths(session);
            expect(after).to.contain("EMPTYDIR/LETTER.TXT");
            expect(after).to.contain("EMPTYDIR/S3000.DAT");
            expect(after).to.contain("EMPTYDIR/LEVEL2/");
        });

        it("moves into the top level with \"/\"", () => {
            const session = openFixture("populated/tree-720");
            expect(moveFiles(session, ["DOCS/S3000.DAT", "DOCS/LEVEL2/S20000.DAT"], "/").map(item => item.newName))
                .to.eql(["S3000.DAT", "S20000.DAT"]);
            expect(reopenedPaths(session)).to.contain("S20000.DAT");
        });

        it("changes nothing when any one can't move", () => {
            const session = openFixture("populated/tree-720");
            // DOCS gets a file named LETTER.TXT, which a move of the top level's LETTER.TXT would collide with.
            renameFile(session, "S0.DAT", "DOCS/LETTER.TXT");
            const before = Array.from(session.fileBytes());
            const stays = () => expect(Array.from(session.fileBytes())).to.eql(before);

            // The last one is a directory that would go into itself.
            expect(errorOf(() => moveFiles(session, ["LETTER.TXT", "DOCS"], "DOCS/LEVEL2")).message)
                .to.contain("into itself");
            stays();
            // A name that's taken, though the first would go.
            expect(errorOf(() => moveFiles(session, ["S1.DAT", "LETTER.TXT"], "DOCS")).message).to.contain("can't be used");
            stays();
            // A missing source, a missing directory, and a file as the directory.
            expect(errorOf(() => moveFiles(session, ["S1.DAT", "nope"], "EMPTYDIR")).kind).to.equal(DiskErrorKind.NOT_FOUND);
            expect(errorOf(() => moveFiles(session, ["S1.DAT"], "NOPE")).kind).to.equal(DiskErrorKind.NOT_FOUND);
            expect(errorOf(() => moveFiles(session, ["S1.DAT"], "LETTER.TXT")).message).to.contain("not a directory");
            stays();
        });

        it("isn't for disks without directories", () => {
            const session = trsdosSession();
            const message = errorOf(() => moveFiles(session, ["A", "B"], "C")).message;
            expect(message).to.contain("no directories");
            expect(message).to.contain("several files");
        });

        it("says that a name ending in a slash must be a directory", () => {
            const session = openFixture("populated/tree-720");
            expect(errorOf(() => renameFile(session, "LETTER.TXT", "NOSUCH/")).message)
                .to.equal("No directory on the disk is called NOSUCH");
            expect(errorOf(() => renameFile(session, "S1.DAT", "LETTER.TXT/")).message)
                .to.equal("LETTER.TXT is a file, not a directory");
            expect(session.hasChanges()).to.equal(false);
            expect(renameFile(session, "LETTER.TXT", "docs/").newName).to.equal("DOCS/LETTER.TXT");
        });

        it("shows paths in a writer's error without the leading slash", () => {
            const session = openFixture("populated/tree-720");
            expect(errorOf(() => makeDirectories(session, ["DOCS"])).message).to.not.contain("\"/");
            expect(errorOf(() => renameFile(session, "DOCS", "DOCS/LEVEL2")).message).to.not.contain("\"/");
        });
    });

    describe("attrib", () => {
        it("changes read-only, system, and hidden, and lists them", () => {
            const session = openFixture("populated/tree-720");
            const result = changeAttributes(session, ["s25*.dat"], {readOnly: true, invisible: true});
            expect(result.files).to.eql(["S255.DAT", "S256.DAT", "S257.DAT"]);

            const again = reopen(session);
            const listing = listAttributes(again, ["S256.DAT"]);
            expect(listing.dirEntries).to.have.length(1);
            const entry = listing.dirEntries[0];
            expect("attributes" in entry && entry.attributes).to.equal(
                MnfsAttribute.ARCHIVE | MnfsAttribute.READ_ONLY | MnfsAttribute.HIDDEN);

            changeAttributes(again, ["S256.DAT"], {readOnly: false, invisible: false, system: true});
            const second = listAttributes(again, ["S256.DAT"]).dirEntries[0];
            expect("attributes" in second && second.attributes).to.equal(MnfsAttribute.ARCHIVE | MnfsAttribute.SYSTEM);
        });

        it("refuses what MNFS lacks", () => {
            const session = openFixture("populated/tree-720");
            for (const request of [{protect: "READ"}, {updatePassword: "X"}, {accessPassword: "X"}, {date: new Date()}, {date: null}]) {
                expect(errorOf(() => changeAttributes(session, ["S0.DAT"], request)).message)
                    .to.contain("don't apply to MNFS disks");
            }
            expect(session.hasChanges()).to.equal(false);
        });

        it("refuses a directory", () => {
            const session = openFixture("populated/tree-720");
            expect(errorOf(() => changeAttributes(session, ["DOCS"], {readOnly: true})).message)
                .to.contain("is a directory");
        });
    });

    describe("mkdir and rmdir", () => {
        it("makes nested directories in one change and removes them", () => {
            const session = openFixture("empty/empty-720");
            expect(makeDirectories(session, ["A", "/a/b/", "A/B/C"])).to.eql(["A", "A/b", "A/b/C"].map((name, i) =>
                i === 1 ? "A/b" : name));
            expect(reopenedPaths(session)).to.eql(["A/", "A/b/", "A/b/C/"]);

            expect(removeDirectories(session, ["A/b/C", "a/B"])).to.eql(["A/b/C", "A/b"]);
            expect(reopenedPaths(session)).to.eql(["A/"]);
        });

        it("refuses a name that's taken, or a missing parent", () => {
            const session = openFixture("populated/tree-720");
            expect(errorOf(() => makeDirectories(session, ["emptydir"])).message).to.contain("already");
            expect(errorOf(() => makeDirectories(session, ["NEW", "NOPE/X"])).message).to.contain("NOPE");
            // All or nothing.
            expect(session.hasChanges()).to.equal(false);
        });

        it("refuses to remove a directory that isn't empty, or a file", () => {
            const session = openFixture("populated/tree-720");
            expect(errorOf(() => removeDirectories(session, ["DOCS"])).message).to.contain("isn't empty");
            expect(errorOf(() => removeDirectories(session, ["LETTER.TXT"])).message).to.contain("not a directory");
            expect(errorOf(() => removeDirectories(session, ["nope"])).kind).to.equal(DiskErrorKind.NOT_FOUND);
            expect(session.hasChanges()).to.equal(false);
        });

        it("fails on a disk without directories", () => {
            const session = DiskSession.fromBinary("test.jv1", makeTrsdos23TestDisk([]).binary);
            const error = errorOf(() => makeDirectories(session, ["A"]));
            expect(error.message).to.match(/ has no directories\.$/);
            expect(errorOf(() => removeDirectories(session, ["A"])).message).to.match(/ has no directories\.$/);
        });
    });

    describe("what MNFS doesn't have", () => {
        it("keeps no deleted files and no label", () => {
            const session = openFixture("populated/tree-720");
            expect(errorOf(() => unkillFiles(session, ["x"])).message).to.equal("MNFS keeps no deleted files to bring back.");
            expect(errorOf(() => changeDiskInfo(session, {name: "X"})).message)
                .to.equal("Changing an MNFS disk's label isn't supported.");
            expect(errorOf(() => readDiskInfo(session)).message).to.contain("MNFS");
        });

        it("shows its label but can't change it", () => {
            const session = openFixture("populated/tree-720");
            expect(readMnfsLabel(session)).to.equal("TREE720");
        });

        it("has no repair", () => {
            const session = openFixture("populated/tree-720");
            expect(errorOf(() => session.requireWritable(DiskWritePurpose.REPAIR)).message)
                .to.equal("Repairing MNFS disks isn't supported.");
        });
    });

    describe("saving", () => {
        it("saves a clean volume that reopens clean with the expected tree", () => {
            const session = openFixture("populated/tree-720");
            makeDirectories(session, ["NEW"]);
            add(session, "f.txt", "hi", {as: "NEW/f.txt"} as Partial<AddOptions>);
            killFiles(session, ["s0.dat"]);
            renameFile(session, "LETTER.TXT", "NEW");
            expect(session.getSaveBlocker()).to.equal(undefined);
            const paths2 = reopenedPaths(session);
            expect(paths2).to.contain("NEW/f.txt");
            expect(paths2).to.contain("NEW/LETTER.TXT");
            expect(paths2).to.not.contain("S0.DAT");
            expect(paths2).to.not.contain("LETTER.TXT");
        });

        it("undoes and redoes a change", async () => {
            const session = openFixture("populated/tree-720");
            await session.runUndoable("kill s0.dat", () => {
                killFiles(session, ["S0.DAT"]);
            });
            expect(paths(session)).to.not.contain("S0.DAT");
            session.undo();
            expect(paths(session)).to.contain("S0.DAT");
            session.redo();
            expect(paths(session)).to.not.contain("S0.DAT");
        });
    });

    describe("a damaged volume", () => {
        it("refuses every change, with or without --force", () => {
            for (const force of [false, true]) {
                const session = openFixture("damaged/dangling-entry", force);
                expect(session.getReadOnlyReason()).to.contain("isn't clean");
                const before = session.fileBytes();
                const errors = [
                    errorOf(() => makeDirectories(session, ["NEW"])),
                    errorOf(() => killFiles(session, ["*"])),
                    errorOf(() => renameFile(session, "A", "B")),
                    errorOf(() => add(session, "a.txt", "x")),
                ];
                for (const error of errors) {
                    expect(error.message).to.contain("isn't clean");
                    expect(error.kind).to.equal(DiskErrorKind.READ_ONLY);
                }
                expect(session.hasChanges()).to.equal(false);
                expect(Array.from(session.fileBytes())).to.eql(Array.from(before));
            }
        });
    });

    describe("a write-protected disk", () => {
        it("is refused without --force and written with it", () => {
            const session = openFixture("empty/empty-720");
            (session.image as FloppyDisk).setMountedWriteProtected(true);
            expect(session.getReadOnlyReason()).to.contain("write-protected");
            expect(errorOf(() => makeDirectories(session, ["A"])).kind).to.equal(DiskErrorKind.WRITE_PROTECTED);

            const forced = openFixture("empty/empty-720", true);
            (forced.image as FloppyDisk).setMountedWriteProtected(true);
            makeDirectories(forced, ["A"]);
            expect(paths(forced)).to.eql(["A/"]);
        });
    });
});

describe("MNFS free space, format messages, and damaged files", () => {
    it("counts the free clusters", () => {
        const session = openFixture("empty/empty-720");
        const free = session.getFreeSpace();
        expect(free.unit).to.equal(AllocationUnit.CLUSTER);
        const mnfs = session.fileSystem as Mnfs;
        expect(free.freeBytes).to.equal(mnfs.freeClusters!*256);
        expect(session.getFreeSpaceText()).to.match(/^\d+ KB free \([\d,]+ clusters of 256 bytes each\)$/);
    });

    it("counts files and directories that a format would erase", () => {
        const session = openFixture("populated/tree-720");
        const count = countFilesToErase(session)!;
        expect(describeFilesToErase(session, count)).to.equal("9 files and 7 directories");
    });

    it("warns about a file that was already damaged, and writes anyway", () => {
        const warnings: string[] = [];
        const binary = new Uint8Array(zlib.gunzipSync(fs.readFileSync(new URL(
            "../../trs80-base/testdata/mnfs/fixtures/populated/tree-720.dmk.gz", import.meta.url))));
        const session = DiskSession.fromBinary("test.dmk", binary, {warn: message => warnings.push(message)});
        const mnfs = session.fileSystem as Mnfs;
        const victim = mnfs.entries.find(entry => entry.path === "/LETTER.TXT")!;
        const position = mnfs.getFileSectorPositions(victim)[0];
        const dmk = session.floppy as any;
        const sector = dmk.sectorMap.get(position.key());
        dmk.binary[sector.track.offset + sector.offset + (sector.dataIndex + 5)*sector.getByteStride()] ^= 0x55;
        sector.dataChanged();
        const damaged = DiskSession.fromBinary("test.dmk", dmk.binary, {warn: message => warnings.push(message)});
        expect(checkMnfs(damaged.fileSystem as Mnfs).verdict).to.equal(MnfsVerdict.CLEAN);

        add(damaged, "new.txt", "hello");
        expect(warnings).to.eql(["LETTER.TXT was already damaged before this change, and still is."]);
        expect(paths(damaged)).to.contain("new.txt");
    });
});
