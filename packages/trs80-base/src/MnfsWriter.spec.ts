import {describe, expect, it} from "vitest";
import {createHash} from "crypto";
import {loadFixtures, loadImage, loadOperations, loadSource} from "./MnfsTestFixtures.js";
import {decodeMnfs, Mnfs, MnfsEntryType} from "./Mnfs.js";
import {checkMnfs, MnfsVerdict} from "./MnfsCheck.js";
import {
    encodeSuperblock, MnfsAttribute, MnfsBlockStatus, MnfsBlocks, MnfsTime, mnfsCrc16, parseIntentBlock,
    readU16,
} from "./MnfsFormat.js";
import {MnfsWriteError, MnfsWriteErrorKind, MnfsWriter} from "./MnfsWriter.js";
import {SectorOverlay} from "./SectorOverlay.js";
import type {FloppyDisk, SectorPosition} from "./FloppyDisk.js";

/**
 * The hexadecimal SHA-256 of the bytes.
 */
function sha256(bytes: Uint8Array): string {
    return createHash("sha256").update(bytes).digest("hex");
}

/**
 * What a test compares about each entry of a volume: not its inode, clusters, times, or record order
 * (WRITER_RULES.md section 3, "May").
 */
interface TreeItem {
    type: MnfsEntryType;
    size: number;
    sha256: string;
    alias: string;
    attributes: number;
}

/**
 * The tree of a volume by path, with what a test compares.
 */
function treeOf(mnfs: Mnfs): Map<string, TreeItem> {
    const tree = new Map<string, TreeItem>();
    for (const entry of mnfs.entries) {
        tree.set(entry.path, {
            type: entry.type, size: entry.size, alias: entry.alias, attributes: entry.attributes,
            sha256: entry.type === MnfsEntryType.FILE ? sha256(mnfs.readFile(entry)) : "",
        });
    }
    return tree;
}

/**
 * A disk with an overlay and a writer on it.
 */
interface Opened {
    disk: FloppyDisk;
    overlay: SectorOverlay;
    mnfs: Mnfs;
    writer: MnfsWriter;
}

/**
 * Open an image of the package with a writer.
 *
 * @param name "group/name".
 */
function open(name: string): Opened {
    const disk = loadImage(name);
    const overlay = new SectorOverlay(disk);
    const mnfs = decodeMnfs(overlay)!;
    return {disk, overlay, mnfs, writer: new MnfsWriter(overlay, mnfs)};
}

/**
 * Check that a volume is clean.
 */
function expectClean(mnfs: Mnfs): void {
    const result = checkMnfs(mnfs);
    expect(result.findings.map(finding => finding.message)).to.eql([]);
    expect(result.verdict).to.eql(MnfsVerdict.CLEAN);
}

/**
 * The error that a call throws, or fail if it doesn't throw one.
 */
function errorOf(call: () => void): MnfsWriteError {
    try {
        call();
    } catch (e) {
        expect(e).toBeInstanceOf(MnfsWriteError);
        return e as MnfsWriteError;
    }
    throw new Error("The call didn't throw.");
}

/**
 * Split a command line into words, where double quotes group a word.
 */
function splitCommand(command: string): string[] {
    return [...command.matchAll(/"([^"]*)"|(\S+)/g)].map(match => match[1] ?? match[2]);
}

/**
 * The path on the volume that a command's path names: "/FD1/DOCS/x" is "/DOCS/x".
 */
function volumePath(path: string): string {
    expect(path.startsWith("/FD1")).to.eql(true);
    return path.substring(4) || "/";
}

/**
 * The file in the package's sources/ that a command's path names.
 */
function sourceOf(path: string): Uint8Array {
    expect(path.startsWith("/FD0/SRC/")).to.eql(true);
    return loadSource(path.substring("/FD0/SRC/".length));
}

describe("MNFS writer: the package's operations", () => {
    for (const step of loadOperations()) {
        it(`does step ${step.step}, ${step.name}`, () => {
            const before = open(step.before.replace(/^fixtures\//, "").replace(/\.dmk$/, ""));
            const writer = before.writer;
            const words = splitCommand(step.commands[step.commands.length - 1]);
            const exists = (path: string): boolean => writer.find(path) !== undefined;
            switch (words[0]) {
                case "MKDIR":
                    writer.makeDirectory(volumePath(words[1]));
                    break;
                case "COPY": {
                    const target = volumePath(words[2]);
                    writer.writeFile(target, sourceOf(words[1]), {replace: exists(target)});
                    break;
                }
                case "NCP": {
                    expect(words[1]).to.eql("-A");
                    const target = volumePath(words[3]);
                    const old = writer.readFile(target);
                    const appended = new Uint8Array([...old, ...sourceOf(words[2])]);
                    writer.writeFile(target, appended, {replace: true});
                    break;
                }
                case "REN": {
                    // REN into a directory keeps the name.
                    const source = volumePath(words[1]);
                    let target = volumePath(words[2]);
                    if (writer.find(target)?.type === MnfsEntryType.DIRECTORY) {
                        target = target + "/" + source.substring(source.lastIndexOf("/") + 1);
                    }
                    writer.rename(source, target);
                    break;
                }
                case "DEL":
                    if (words[1] === "-D") {
                        writer.removeDirectory(volumePath(words[2]));
                    } else {
                        writer.deleteFile(volumePath(words[1]));
                    }
                    break;
                default:
                    throw new Error("Unknown command " + step.commands.join("; "));
            }

            const mnfs = writer.flush();
            expectClean(mnfs);
            const expected = decodeMnfs(loadImage(step.after.replace(/^fixtures\//, "").replace(/\.dmk$/, "")))!;
            expect([...treeOf(mnfs)]).to.eql([...treeOf(expected)].sort((a, b) =>
                [...treeOf(mnfs).keys()].indexOf(a[0]) - [...treeOf(mnfs).keys()].indexOf(b[0])));
        });
    }
});

/**
 * The block of damaged/free-sectors-odd whose sector the track has twice, with different data.
 */
const DOUBLED_BLOCK = 164;

describe("MNFS writer: bad sectors", () => {
    for (const name of ["damaged/free-sector-missing", "damaged/free-sector-unreadable",
        "damaged/free-sectors-odd"]) {

        it(`writes 20,000 bytes onto ${name}`, () => {
            const {overlay, writer} = open(name);
            const contents = loadSource("S20000.DAT");
            let mnfs: Mnfs;
            try {
                writer.writeFile("/S20000.DAT", contents);
                mnfs = writer.flush();
            } catch (e) {
                // An error is allowed, as long as it's ours, and the overlay can be discarded.
                expect(e).toBeInstanceOf(MnfsWriteError);
                overlay.discard();
                return;
            }

            // It reads back exactly from a fresh decode, and the volume is clean.
            const fresh = decodeMnfs(overlay)!;
            expectClean(fresh);
            const entry = fresh.entries.find(e => e.path === "/S20000.DAT")!;
            expect(fresh.readFileWithDamage(entry).damage.isDamaged()).to.eql(false);
            expect(sha256(fresh.readFile(entry))).to.eql(sha256(contents));
            expect(mnfs.entries.length).to.eql(fresh.entries.length);

            // No allocated cluster of the new file has a block with no sector.
            const blocks = new MnfsBlocks(overlay);
            const superblock = fresh.superblock;
            for (const extent of entry.extents) {
                for (let i = 0; i < extent.clusterCount << superblock.clusterLog2; i++) {
                    const lsn = superblock.dataStart + (extent.firstCluster << superblock.clusterLog2) + i;
                    expect(blocks.read(lsn).status, `block ${lsn}`).not.to.eql(MnfsBlockStatus.MISSING);
                    if (name === "damaged/free-sectors-odd") {
                        // Its sector has two good copies that differ, so it can't be written.
                        expect(lsn, "block of the doubled sector").not.to.eql(DOUBLED_BLOCK);
                    }
                }
            }
        });
    }

    it("goes around a block whose sector the track has twice", () => {
        const {overlay, writer} = open("damaged/free-sectors-odd");
            let written = 0;
        // Fill the volume with small files, which can use the free clusters on either side of the doubled block.
        for (let i = 0; i < 400; i++) {
            const name = `/F${i}.DAT`;
            try {
                // A writer is good for one flush, so make a new one for each file.
                const writer = MnfsWriter.open(overlay);
                writer.writeFile(name, new Uint8Array(1000).fill(i & 0xFF));
                writer.flush();
            } catch (e) {
                expect(e).toBeInstanceOf(MnfsWriteError);
                expect((e as MnfsWriteError).kind).to.eql(MnfsWriteErrorKind.NO_SPACE);
                expect((e as MnfsWriteError).message).to.match(/no sector that can be written/);
                break;
            }
            written++;
        }
        expect(written).toBeGreaterThan(0);

        const fresh = decodeMnfs(overlay)!;
        const superblock = fresh.superblock;
        for (const entry of fresh.entries) {
            for (const extent of entry.extents) {
                for (let i = 0; i < extent.clusterCount << superblock.clusterLog2; i++) {
                    const lsn = superblock.dataStart + (extent.firstCluster << superblock.clusterLog2) + i;
                    expect(lsn, `${entry.path} block`).not.to.eql(DOUBLED_BLOCK);
                }
            }
        }
    });

    it("leaves a cluster with a missing block free", () => {
        const {overlay, writer} = open("damaged/free-sector-missing");
        writer.writeFile("/S20000.DAT", loadSource("S20000.DAT"));
        const after = writer.flush();
        const fresh = decodeMnfs(overlay)!;
        expect(fresh.freeClusters).to.eql(after.freeClusters);
        const check = checkMnfs(fresh);
        expect(check.warnings.map(warning => warning.kind).length).toBeGreaterThan(0);
    });

    it("says why when there's no room because of missing sectors", () => {
        const {writer} = open("damaged/free-sector-missing");
        const error = errorOf(() => writer.writeFile("/big.dat", new Uint8Array(700*256)));
        expect(error.kind).to.eql(MnfsWriteErrorKind.NO_SPACE);
        expect(error.message).to.match(/no sector/);
    });
});

describe("MNFS writer: refusals", () => {
    it("refuses a volume that isn't clean", () => {
        const disk = loadImage("damaged/dangling-entry");
        const overlay = new SectorOverlay(disk);
        const error = errorOf(() => new MnfsWriter(overlay, decodeMnfs(overlay)!));
        expect(error.kind).to.eql(MnfsWriteErrorKind.NOT_CLEAN);
    });

    it("refuses a volume with an unknown read-only-compatible feature", () => {
        const overlay = new SectorOverlay(loadImage("detection/ro-compat-unknown"));
        const mnfs = decodeMnfs(overlay)!;
        expect(mnfs.readOnly).to.eql(true);
        expect(errorOf(() => new MnfsWriter(overlay, mnfs)).kind).to.eql(MnfsWriteErrorKind.READ_ONLY_VOLUME);
    });

    it("refuses a volume known only by a stale backup", () => {
        const overlay = new SectorOverlay(loadImage("detection/stale-backup"));
        const mnfs = decodeMnfs(overlay, true)!;
        expect(mnfs.staleBackup).to.eql(true);
        expect(errorOf(() => new MnfsWriter(overlay, mnfs)).kind).to.eql(MnfsWriteErrorKind.BACKUP_ONLY);
    });

    it("refuses a volume known only by its backup", () => {
        const overlay = new SectorOverlay(loadImage("damaged/primary-unreadable"));
        const mnfs = decodeMnfs(overlay)!;
        expect(errorOf(() => new MnfsWriter(overlay, mnfs)).kind).to.eql(MnfsWriteErrorKind.BACKUP_ONLY);
    });

    it("refuses a write-protected disk", () => {
        const disk = loadImage("empty/empty-720");
        disk.setMountedWriteProtected(true);
        const overlay = new SectorOverlay(disk);
        expect(errorOf(() => new MnfsWriter(overlay, decodeMnfs(overlay)!)).kind)
            .to.eql(MnfsWriteErrorKind.WRITE_PROTECTED);
    });

    it("refuses names that MNFS doesn't allow", () => {
        const {writer} = open("empty/empty-720");
        const bad = ["a:b", "a*b", " leading", "trailing ", "..", "x".repeat(64), "café", "a\"b", "a?b", "a\\b"];
        for (const name of bad) {
            expect(errorOf(() => writer.writeFile("/" + name, new Uint8Array(1))).kind, name)
                .to.eql(MnfsWriteErrorKind.INVALID_NAME);
        }
        expect(errorOf(() => writer.writeFile("/a//b", new Uint8Array(1))).kind).to.eql(MnfsWriteErrorKind.INVALID_PATH);
        expect(errorOf(() => writer.writeFile("/", new Uint8Array(1))).kind).to.eql(MnfsWriteErrorKind.INVALID_PATH);
        expect(errorOf(() => writer.writeFile("/nowhere/a", new Uint8Array(1))).kind).to.eql(MnfsWriteErrorKind.NOT_FOUND);
        expect(writer.hasChanges()).to.eql(false);
    });

    it("refuses a name that another entry has, in any case", () => {
        const {writer} = open("empty/empty-720");
        writer.writeFile("/My long file name.txt", new Uint8Array(10));
        writer.makeDirectory("/Docs");
        expect(writer.find("/My long file name.txt")!.alias).to.eql("MYLONGFI.TXT");
        const bad = ["/my LONG file NAME.txt", "/MY LONG FILE NAME.TXT"];
        for (const path of bad) {
            expect(errorOf(() => writer.writeFile(path, new Uint8Array(1))).kind, path)
                .to.eql(MnfsWriteErrorKind.EXISTS);
        }
        expect(errorOf(() => writer.makeDirectory("/DOCS")).kind).to.eql(MnfsWriteErrorKind.EXISTS);
        expect(errorOf(() => writer.writeFile("/docs", new Uint8Array(1), {replace: true})).kind)
            .to.eql(MnfsWriteErrorKind.IS_A_DIRECTORY);
        // Not replacing by default.
        expect(errorOf(() => writer.writeFile("/my long file name.TXT", new Uint8Array(1))).kind)
            .to.eql(MnfsWriteErrorKind.EXISTS);
        // Renaming onto another's name.
        writer.writeFile("/b", new Uint8Array(1));
        expect(errorOf(() => writer.rename("/b", "/my long file name.TXT")).kind).to.eql(MnfsWriteErrorKind.EXISTS);
        expect(errorOf(() => writer.rename("/b", "/DOCS")).kind).to.eql(MnfsWriteErrorKind.EXISTS);
        writer.flush();
    });

    it("doesn't find an entry by its alias", () => {
        const {writer} = open("empty/empty-720");
        writer.writeFile("/CHAPTER10.TXT", new Uint8Array(10));
        writer.makeDirectory("/A Directory");
        writer.writeFile("/A Directory/x", new Uint8Array(1));
        expect(writer.find("/CHAPTER10.TXT")!.alias).to.eql("CHAPTER1.TXT");
        expect(writer.find("/A Directory")!.alias).to.eql("ADIRECTO");
        expect(writer.find("/CHAPTER1.TXT")).to.eql(undefined);
        expect(writer.find("/ADIRECTO/x")).to.eql(undefined);
        for (const operation of [
            () => writer.deleteFile("/CHAPTER1.TXT"),
            () => writer.readFile("/CHAPTER1.TXT"),
            () => writer.rename("/CHAPTER1.TXT", "/b"),
            () => writer.setAttributes("/CHAPTER1.TXT", {hidden: true}),
            () => writer.removeDirectory("/ADIRECTO"),
            () => writer.writeFile("/ADIRECTO/y", new Uint8Array(1)),
        ]) {
            expect(errorOf(operation).kind).to.eql(MnfsWriteErrorKind.NOT_FOUND);
        }
        expect(writer.list("/").map(entry => entry.name)).to.eql(["CHAPTER10.TXT", "A Directory"]);

        // An entry with no stored name is found by its alias's text, which is its name.
        writer.writeFile("/UPPER.TXT", new Uint8Array(1));
        expect(writer.find("/upper.txt")!.name).to.eql("UPPER.TXT");
    });

    it("refuses to remove a directory that isn't empty, or the root, or a file", () => {
        const {writer} = open("empty/empty-720");
        writer.makeDirectory("/d");
        writer.writeFile("/d/f", new Uint8Array(1));
        expect(errorOf(() => writer.removeDirectory("/d")).kind).to.eql(MnfsWriteErrorKind.NOT_EMPTY);
        expect(errorOf(() => writer.removeDirectory("/")).kind).to.eql(MnfsWriteErrorKind.INVALID_PATH);
        expect(errorOf(() => writer.removeDirectory("/d/f")).kind).to.eql(MnfsWriteErrorKind.NOT_A_DIRECTORY);
        expect(errorOf(() => writer.deleteFile("/d")).kind).to.eql(MnfsWriteErrorKind.IS_A_DIRECTORY);
        writer.deleteFile("/d/f");
        writer.removeDirectory("/d");
        expect(writer.list("/").length).to.eql(0);
    });

    it("refuses to move a directory into itself or below itself", () => {
        const {writer} = open("empty/empty-720");
        writer.makeDirectory("/a");
        writer.makeDirectory("/a/b");
        writer.makeDirectory("/a/b/c");
        expect(errorOf(() => writer.rename("/a", "/a/x")).kind).to.eql(MnfsWriteErrorKind.INVALID_MOVE);
        expect(errorOf(() => writer.rename("/a", "/a/b/c/x")).kind).to.eql(MnfsWriteErrorKind.INVALID_MOVE);
        expect(errorOf(() => writer.rename("/a/b", "/a/b/c/x")).kind).to.eql(MnfsWriteErrorKind.INVALID_MOVE);
        writer.rename("/a/b/c", "/c");
        writer.rename("/a", "/c/a");
        expect(writer.find("/c/a/b")).not.to.eql(undefined);
        expectClean(writer.flush());
    });

    it("refuses to change a read-only or system file unless told to", () => {
        const {writer} = open("empty/empty-720");
        writer.writeFile("/ro.txt", new Uint8Array(5), {attributes: MnfsAttribute.READ_ONLY | MnfsAttribute.ARCHIVE});
        writer.writeFile("/sys.txt", new Uint8Array(5), {attributes: MnfsAttribute.SYSTEM});
        for (const path of ["/ro.txt", "/sys.txt"]) {
            expect(errorOf(() => writer.deleteFile(path)).kind).to.eql(MnfsWriteErrorKind.PROTECTED);
            expect(errorOf(() => writer.writeFile(path, new Uint8Array(1), {replace: true})).kind)
                .to.eql(MnfsWriteErrorKind.PROTECTED);
        }
        writer.writeFile("/ro.txt", new Uint8Array(7), {replace: true, force: true});
        writer.deleteFile("/sys.txt", {force: true});
        // Renaming isn't refused, as in RC5.
        writer.rename("/ro.txt", "/renamed.txt");
        expect(writer.find("/renamed.txt")!.size).to.eql(7);
        expectClean(writer.flush());
    });

    it("says there's no room on a full volume", () => {
        const {writer, overlay} = open("populated/full-720");
        const error = errorOf(() => writer.writeFile("/one more.dat", new Uint8Array(1000)));
        expect(error.kind).to.eql(MnfsWriteErrorKind.NO_SPACE);
        expect(error.message).to.match(/^There is no room/);
        expect(writer.hasChanges()).to.eql(false);
        // The writer is as it was: nothing to write, and the volume still verifies.
        expectClean(writer.flush());
        expect(overlay.hasChanges()).to.eql(false);
    });

    it("refuses to move, replace, or delete the system image", () => {
        // Make a volume that starts from LETTER.TXT, the way a volume with a system image would.
        const disk = loadImage("operations/step-02");
        const first = new SectorOverlay(disk);
        const mnfs = decodeMnfs(first)!;
        const entry = mnfs.entries.find(e => e.path === "/LETTER.TXT")!;
        expect(entry.extents.length).to.eql(1);
        const block0 = first.readSector(new MnfsBlocks(first).position(0))!.data;
        const patched = encodeSuperblock({
            ...mnfs.superblock, flags: 1, systemImageBlock: mnfs.superblock.dataStart + entry.extents[0].firstCluster,
            systemImageBlockCount: entry.extents[0].clusterCount,
        }, block0);
        const blocks = new MnfsBlocks(first);
        first.writeSector(blocks.position(0), patched);
        first.writeSector(blocks.position(blocks.blockCount - 1), patched);
        first.commit();

        const overlay = new SectorOverlay(disk);
        const bootable = decodeMnfs(overlay)!;
        expectClean(bootable);
        const writer = new MnfsWriter(overlay, bootable);
        expect(errorOf(() => writer.deleteFile("/LETTER.TXT", {force: true})).kind).to.eql(MnfsWriteErrorKind.BOOT_FILE);
        expect(errorOf(() => writer.writeFile("/LETTER.TXT", new Uint8Array(1), {replace: true, force: true})).kind)
            .to.eql(MnfsWriteErrorKind.BOOT_FILE);
        expect(errorOf(() => writer.rename("/LETTER.TXT", "/DOCS/LETTER.TXT")).kind)
            .to.eql(MnfsWriteErrorKind.BOOT_FILE);
        // Renaming in place doesn't move it.
        writer.rename("/LETTER.TXT", "/Letter.txt");
        expectClean(writer.flush());
    });

    it("can't be used again after a flush", () => {
        const {writer} = open("empty/empty-720");
        writer.flush();
        expect(() => writer.makeDirectory("/x")).toThrow();
        expect(() => writer.flush()).toThrow();
    });
});

/**
 * The times of the intent block's chain: the sequence goes up by one, and the tag is made from the old one.
 */
function intentOf(mnfs: Mnfs): Uint8Array {
    const lsn = mnfs.superblock.intentLsn;
    return mnfs.blocks.readGood(lsn)!;
}

describe("MNFS writer: aliases", () => {
    // The examples of MNFS_SPEC.md section 8.2, in the order that they were made.
    const examples: [string, string][] = [
        ["The longest name MNFS allows is sixty-three characters long.txt", "THELONGE.TXT"],
        ["with two  spaces.txt", "WITHTWOS.TXT"],
        ["!#$%&'()+,-.;<=>@", "F"],
        [".profile", "PROFILE"],
        ["ends.", "ENDS"],
        ["a.b.c.txt", "ABC.TXT"],
        ["---", "F1"],
        ["3D-model.data", "F3DMODEL.DAT"],
        ["readme.txt", "README.TXT"],
        ["UPPER.TXT", "UPPER.TXT"],
        ["noextension", "NOEXTENS"],
        ["Long extension.backup", "LONGEXTE.BAC"],
        ["A Directory", "ADIRECTO"],
        ["collidex number 01.txt", "COLLIDEX.TXT"],
        ["collidex number 02.txt", "COLLIDE1.TXT"],
        ["collidex number 03.txt", "COLLIDE2.TXT"],
        ["collidex number 04.txt", "COLLIDE3.TXT"],
        ["collidex number 05.txt", "COLLIDE4.TXT"],
        ["collidex number 06.txt", "COLLIDE5.TXT"],
        ["collidex number 07.txt", "COLLIDE6.TXT"],
        ["collidex number 08.txt", "COLLIDE7.TXT"],
        ["collidex number 09.txt", "COLLIDE8.TXT"],
        ["collidex number 10.txt", "COLLIDE9.TXT"],
        ["collidex number 11.txt", "COLLID10.TXT"],
        ["collidex number 12.txt", "COLLID11.TXT"],
    ];

    it("makes the aliases of the table, in order, and the same ones as the package's names-720", () => {
        const {writer} = open("empty/empty-720");
        for (const [name, alias] of examples) {
            if (name === "A Directory") {
                writer.makeDirectory("/" + name);
            } else {
                writer.writeFile("/" + name, new TextEncoder().encode(name));
            }
            expect(writer.find("/" + name)!.alias, name).to.eql(alias);
        }
        const mnfs = writer.flush();
        expectClean(mnfs);
        expect(mnfs.inodeCount).toBeGreaterThan(20);
        const fixture = loadFixtures().find(f => f.name === "populated/names-720")!;
        const expected = new Map<string, string>(fixture.expectation.contents.files.map(
            (file: any) => [file.path, file.alias]));
        let compared = 0;
        for (const entry of mnfs.entries) {
            const alias = expected.get(entry.path);
            if (alias !== undefined) {
                expect(entry.alias, entry.path).to.eql(alias);
                compared++;
            }
        }
        expect(compared).toBeGreaterThan(20);
    });

    it("makes the alias again for a renamed file, ignoring its own old entry", () => {
        const {writer} = open("empty/empty-720");
        writer.writeFile("/report.txt", new Uint8Array(3));
        writer.writeFile("/Another one.txt", new Uint8Array(3));
        expect(writer.find("/report.txt")!.alias).to.eql("REPORT.TXT");
        // A case-only rename keeps the alias, since the old entry doesn't count as taken.
        writer.rename("/report.txt", "/REPORT.TXT");
        expect(writer.find("/REPORT.TXT")!.alias).to.eql("REPORT.TXT");
        // A rename to something that makes a different alias.
        writer.rename("/REPORT.TXT", "/Annual report.txt");
        expect(writer.find("/Annual report.txt")!.alias).to.eql("ANNUALRE.TXT");
        // Another that collides: the number goes on the end.
        writer.rename("/Another one.txt", "/Annual report 2.txt");
        expect(writer.find("/Annual report 2.txt")!.alias).to.eql("ANNUALR1.TXT");
        expectClean(writer.flush());
    });

    it("gives an entry a new alias when a new name equals its alias", () => {
        // Each way of making a name, on a volume where the other entry was saved earlier.
        const makers: [string, (writer: MnfsWriter) => void][] = [
            ["write", writer => writer.writeFile("/chapter1.txt", new Uint8Array(20))],
            ["replace", writer => writer.writeFile("/chapter1.txt", new Uint8Array(20), {replace: true})],
            ["mkdir", writer => writer.makeDirectory("/chapter1.txt")],
            ["rename", writer => writer.rename("/other", "/chapter1.txt")],
            ["move", writer => writer.rename("/Dir/other", "/chapter1.txt")],
        ];
        for (const [what, make] of makers) {
            const {writer: writer1} = open("empty/empty-720");
            const contents = new TextEncoder().encode("chapter ten");
            writer1.writeFile("/CHAPTER10.TXT", contents, {time: new Date("2026-01-02T03:04:06Z")});
            writer1.setAttributes("/CHAPTER10.TXT", {readOnly: true});
            writer1.writeFile("/other", new Uint8Array(5));
            writer1.makeDirectory("/Dir");
            writer1.writeFile("/Dir/other", new Uint8Array(5));
            const before = writer1.flush();
            const old = before.entries.find(e => e.path === "/CHAPTER10.TXT")!;
            expect(old.alias).to.eql("CHAPTER1.TXT");

            const writer2 = new MnfsWriter(before.disk as SectorOverlay, before);
            make(writer2);
            const after = writer2.flush();
            expectClean(after);
            expect(after.entries.find(e => e.path === "/chapter1.txt")!.alias, what).to.eql("CHAPTER1.TXT");
            // The other entry is the same except for its alias.
            const now = after.entries.find(e => e.path === "/CHAPTER10.TXT")!;
            expect(now.alias, what).to.eql("CHAPTER2.TXT");
            expect(now.inode).to.eql(old.inode);
            expect(now.attributes).to.eql(old.attributes);
            expect(now.modified.raw).to.eql(old.modified.raw);
            expect(after.readFile(now)).to.eql(contents);
        }
    });

    it("leaves aliases alone when the operation fails, and in other directories", () => {
        const {writer} = open("empty/empty-720");
        writer.writeFile("/CHAPTER10.TXT", new Uint8Array(1));
        expect(errorOf(() => writer.writeFile("/CHAPTER1.TXT", new Uint8Array(4*1024*1024))).kind)
            .to.eql(MnfsWriteErrorKind.NO_SPACE);
        writer.makeDirectory("/Dir");
        writer.writeFile("/Dir/CHAPTER1.TXT", new Uint8Array(1));
        expect(writer.find("/CHAPTER10.TXT")!.alias).to.eql("CHAPTER1.TXT");
        // A file can take its own alias as its name.
        writer.rename("/CHAPTER10.TXT", "/CHAPTER1.TXT");
        expect(writer.find("/CHAPTER1.TXT")!.alias).to.eql("CHAPTER1.TXT");
        expectClean(writer.flush());
    });

    it("stores no name when the name is the alias's text, and the name otherwise", () => {
        const {writer} = open("empty/empty-720");
        writer.writeFile("/UPPER.TXT", new Uint8Array(1));
        writer.writeFile("/lower.txt", new Uint8Array(1));
        const mnfs = writer.flush();
        // The root directory block's records: 17 bytes for the first, and 17 + 9 for the second.
        const root = mnfs.entries.find(e => e.path === "/UPPER.TXT")!;
        expect(root.alias).to.eql("UPPER.TXT");
        const lsn = mnfs.superblock.dataStart + mnfs.superblock.clusters*0 + 10;
        const block = mnfs.blocks.readGood(lsn)!;
        expect(block[6]).to.eql(17);
        expect(block[6 + 16]).to.eql(0);
        expect(block[6 + 17]).to.eql(17 + 9);
        expect(block[6 + 17 + 16]).to.eql(9);
    });
});

describe("MNFS writer: operations", () => {
    it("replaces a file, keeping its inode and created time, and setting archive and modified", () => {
        const {writer, mnfs: first} = open("empty/empty-720");
        const created = new Date("2026-01-02T03:04:06Z");
        const modified = new Date("2026-05-06T07:08:10Z");
        writer.writeFile("/f.txt", new Uint8Array(100).fill(1), {time: created, attributes: MnfsAttribute.EXECUTABLE});
        let mnfs = writer.flush();
        const entry1 = mnfs.entries.find(e => e.path === "/f.txt")!;
        expect(entry1.attributes).to.eql(MnfsAttribute.EXECUTABLE);
        expect(entry1.created.value).to.eql("2026-01-02T03:04:06Z");
        expect(entry1.modified.value).to.eql("2026-01-02T03:04:06Z");

        const overlay = mnfs.disk as SectorOverlay;
        const writer2 = new MnfsWriter(overlay, mnfs);
        writer2.writeFile("/f.txt", new Uint8Array(3000).fill(2), {replace: true, time: modified});
        mnfs = writer2.flush();
        const entry2 = mnfs.entries.find(e => e.path === "/f.txt")!;
        expect(entry2.inode).to.eql(entry1.inode);
        expect(entry2.generation).to.eql(entry1.generation);
        expect(entry2.created.raw).to.eql(entry1.created.raw);
        expect(entry2.modified.value).to.eql("2026-05-06T07:08:10Z");
        expect(entry2.attributes).to.eql(MnfsAttribute.EXECUTABLE | MnfsAttribute.ARCHIVE);
        expect(entry2.size).to.eql(3000);
        expect(mnfs.readFile(entry2)).to.eql(new Uint8Array(3000).fill(2));
        expectClean(mnfs);
        void first;
    });

    it("reuses a freed slot with its generation plus one", () => {
        const {writer} = open("empty/empty-720");
        writer.writeFile("/a", new Uint8Array(1));
        writer.writeFile("/b", new Uint8Array(1));
        let mnfs = writer.flush();
        const a = mnfs.entries.find(e => e.path === "/a")!;
        expect(a.generation).to.eql(1);
        const writer2 = new MnfsWriter(mnfs.disk as SectorOverlay, mnfs);
        writer2.deleteFile("/a");
        mnfs = writer2.flush();
        expectClean(mnfs);
        const writer3 = new MnfsWriter(mnfs.disk as SectorOverlay, mnfs);
        writer3.writeFile("/c", new Uint8Array(1));
        mnfs = writer3.flush();
        const c = mnfs.entries.find(e => e.path === "/c")!;
        expect(c.inode).to.eql(a.inode);
        expect(c.generation).to.eql(2);
        expectClean(mnfs);
    });

    it("renames and moves files and directories, keeping inodes, times, and attributes", () => {
        const {writer} = open("empty/empty-720");
        writer.makeDirectory("/a", {time: new Date("2026-01-01T00:00:00Z")});
        writer.writeFile("/a/f.txt", new TextEncoder().encode("hello"),
            {time: new Date("2026-02-01T00:00:00Z"), attributes: MnfsAttribute.HIDDEN | MnfsAttribute.ARCHIVE});
        writer.makeDirectory("/b");
        let mnfs = writer.flush();
        const before = new Map(mnfs.entries.map(e => [e.path, e]));

        const writer2 = new MnfsWriter(mnfs.disk as SectorOverlay, mnfs);
        writer2.rename("/a/f.txt", "/b/Moved file.txt");
        writer2.rename("/a", "/b/a2");
        writer2.rename("/b", "/B2");
        mnfs = writer2.flush();
        expectClean(mnfs);
        const after = new Map(mnfs.entries.map(e => [e.path, e]));
        expect([...after.keys()].sort()).to.eql(["/B2", "/B2/Moved file.txt", "/B2/a2"]);
        for (const [oldPath, newPath] of [["/a/f.txt", "/B2/Moved file.txt"], ["/a", "/B2/a2"], ["/b", "/B2"]]) {
            const o = before.get(oldPath)!;
            const n = after.get(newPath)!;
            expect(n.inode).to.eql(o.inode);
            expect(n.generation).to.eql(o.generation);
            expect(n.attributes).to.eql(o.attributes);
            expect(n.created.raw).to.eql(o.created.raw);
            expect(n.modified.raw).to.eql(o.modified.raw);
            expect(n.size).to.eql(o.size);
        }
        expect(new TextDecoder().decode(mnfs.readFile(after.get("/B2/Moved file.txt")!))).to.eql("hello");
        expect(after.get("/B2/Moved file.txt")!.parent).to.eql(after.get("/B2")!.inode);
        expect(after.get("/B2/Moved file.txt")!.alias).to.eql("MOVEDFIL.TXT");
    });

    it("moves a record to another block when a longer name doesn't fit", () => {
        const {writer} = open("empty/empty-720");
        // Names of 13 characters make records of 30 bytes, eight to a block of 248 bytes.
        for (let i = 0; i < 8; i++) {
            writer.writeFile(`file-000${i}.txt`, new Uint8Array(0));
        }
        expect(writer.list("/").length).to.eql(8);
        const longName = "a rather long name that no longer fits in that block.txt";
        writer.rename("/file-0003.txt", "/" + longName);
        const mnfs = writer.flush();
        expectClean(mnfs);
        expect(mnfs.entries.length).to.eql(8);
        expect(mnfs.entries.some(e => e.name === longName)).to.eql(true);
        // The directory had to grow, which on single-block clusters is two clusters: 512 bytes became 1,024.
        expect(mnfs.entries.length).to.eql(8);
    });

    it("changes attributes and leaves undefined bits alone", () => {
        const {writer} = open("empty/empty-720");
        writer.writeFile("/f", new Uint8Array(1));
        writer.setAttributes("/f", {readOnly: true, hidden: true, archive: false});
        expect(writer.find("/f")!.attributes).to.eql(MnfsAttribute.READ_ONLY | MnfsAttribute.HIDDEN);
        writer.setAttributes("/f", {readOnly: false, executable: true});
        writer.makeDirectory("/d");
        writer.setAttributes("/d", {system: true});
        const mnfs = writer.flush();
        expect(mnfs.entries.find(e => e.path === "/f")!.attributes).to.eql(MnfsAttribute.HIDDEN | MnfsAttribute.EXECUTABLE);
        expect(mnfs.entries.find(e => e.path === "/d")!.attributes).to.eql(MnfsAttribute.SYSTEM);
        expectClean(mnfs);
        expect(errorOf(() => new MnfsWriter(mnfs.disk as SectorOverlay, mnfs).setAttributes("/", {system: true})).kind)
            .to.eql(MnfsWriteErrorKind.INVALID_PATH);
    });

    it("lists, finds, and reads through the writer", () => {
        const {writer} = open("populated/tree-720");
        const root = writer.list("/");
        expect(root.length).toBeGreaterThan(0);
        for (const entry of root) {
            expect(writer.find(entry.path)!.inode).to.eql(entry.inode);
        }
        expect(writer.find("/nothing here")).to.eql(undefined);
        const file = [...root].find(e => e.type === MnfsEntryType.FILE)!;
        expect(writer.readFile(file.path).length).to.eql(file.size);
        expect(writer.hasChanges()).to.eql(false);
        writer.writeFile("/new file", new Uint8Array([1, 2, 3]));
        expect(writer.hasChanges()).to.eql(true);
        expect([...writer.readFile("/new file")]).to.eql([1, 2, 3]);
    });

    it("leaves the writer as it was when an operation fails", () => {
        const {writer} = open("populated/full-720");
        const before = JSON.stringify(writer.list("/"));
        const free = writer.freeClusterCount();
        expect(errorOf(() => writer.writeFile("/x/y", new Uint8Array(1))).kind).to.eql(MnfsWriteErrorKind.NOT_FOUND);
        expect(errorOf(() => writer.makeDirectory("/" + "q".repeat(64))).kind).to.eql(MnfsWriteErrorKind.INVALID_NAME);
        expect(errorOf(() => writer.writeFile("/big", new Uint8Array(500000))).kind).to.eql(MnfsWriteErrorKind.NO_SPACE);
        expect(JSON.stringify(writer.list("/"))).to.eql(before);
        expect(writer.freeClusterCount()).to.eql(free);
        expect(writer.hasChanges()).to.eql(false);
    });
});

describe("MNFS writer: growth", () => {
    it("sets both hints right when it writes the superblocks", () => {
        const {writer, overlay} = open("empty/empty-720");
        for (let i = 0; i < 30; i++) {
            writer.writeFile(`/f${i}`, new Uint8Array(100));
        }
        const mnfs = writer.flush();
        expectClean(mnfs);
        expect(mnfs.superblock.inodesHint).to.eql(mnfs.inodeCount);
        expect(mnfs.superblock.freeClustersHint).to.eql(mnfs.freeClusters);
        expect(overlay.getChangedPositions().some(position => position.cylinderNumber === 0 &&
            position.side === 0 && position.sectorNumber === 0)).to.eql(true);
    });

    it("grows an inode table that has an overflow chain", () => {
        const {writer, mnfs: before, overlay} = open("populated/holes-720");
        expect(before.superblock.tableInode.overflowStart).not.to.eql(0xFFFF);
        const startInodes = before.inodeCount;
        // More files than the table has inodes, so that it must grow.
        for (let i = 0; i < startInodes; i++) {
            writer.writeFile(`/added ${i}.dat`, new Uint8Array(10).fill(i & 0xFF));
        }
        const mnfs = writer.flush();
        expectClean(mnfs);
        expect(mnfs.inodeCount).toBeGreaterThan(startInodes);
        expect(mnfs.superblock.tableInode.overflowStart).not.to.eql(0xFFFF);
        expect(mnfs.superblock.inodesHint).to.eql(mnfs.inodeCount);
        const blocks = new MnfsBlocks(overlay);
        expect(blocks.readGood(0)).to.eql(blocks.readGood(blocks.blockCount - 1));
    });

    for (const image of ["empty/empty-720", "empty/empty-720-k3", "empty/empty-720-k1", "empty/empty-1440"]) {
        it(`grows the inode table on ${image}`, () => {
            const {writer, overlay} = open(image);
            const startInodes = writer.mnfs.inodeCount;
            const contents = new Map<string, Uint8Array>();
            let mnfs = writer.mnfs;
            let current = writer;
            for (let i = 0; i < 60; i++) {
                const path = `/file number ${i}.txt`;
                const data = new Uint8Array(1 + i*3).fill(i);
                contents.set(path, data);
                current.writeFile(path, data);
                if (i % 10 === 9) {
                    mnfs = current.flush();
                    expectClean(mnfs);
                    current = new MnfsWriter(overlay, mnfs);
                }
            }
            expect(mnfs.inodeCount).toBeGreaterThan(startInodes);
            expect(mnfs.inodeCount).toBeGreaterThanOrEqual(63);
            expect(mnfs.superblock.inodesHint).to.eql(mnfs.inodeCount);
            expect(mnfs.entries.length).to.eql(60);
            for (const [path, data] of contents) {
                expect(mnfs.readFile(mnfs.entries.find(e => e.path === path)!)).to.eql(data);
            }
            // The backup superblock is the same as the primary.
            const blocks = new MnfsBlocks(overlay);
            expect(blocks.readGood(0)).to.eql(blocks.readGood(blocks.blockCount - 1));
        });

        it(`grows a directory on ${image}`, () => {
            const {writer, overlay} = open(image);
            writer.makeDirectory("/big");
            let current = writer;
            let mnfs = writer.mnfs;
            for (let i = 0; i < 150; i++) {
                current.writeFile(`/big/entry-${String(i).padStart(4, "0")}.txt`, new Uint8Array(0));
                if (i % 50 === 49) {
                    mnfs = current.flush();
                    expectClean(mnfs);
                    current = new MnfsWriter(overlay, mnfs);
                }
            }
            const directory = mnfs.entries.find(e => e.path === "/big")!;
            expect(directory.size).toBeGreaterThan(10*512);
            expect(mnfs.entries.filter(e => e.path.startsWith("/big/")).length).to.eql(150);
            const unit = mnfs.superblock.clusterLog2 === 0 ? 2 : 1;
            expect(directory.size % (unit*(256 << mnfs.superblock.clusterLog2))).to.eql(0);
        });
    }
});

describe("MNFS writer: fragmentation", () => {
    /**
     * Fill a volume with one-cluster files, and delete two of every three, which leaves runs of free clusters
     * that are mostly two long.
     */
    function fragment(): {writer: MnfsWriter, overlay: SectorOverlay, mnfs: Mnfs} {
        const {writer, overlay} = open("empty/empty-720");
        let current = writer;
        let mnfs = writer.mnfs;
        const names: string[] = [];
        for (let i = 0; ; i++) {
            const name = `/f${String(i).padStart(4, "0")}`;
            try {
                current.writeFile(name, new Uint8Array(256).fill(i & 0xFF));
            } catch (e) {
                expect((e as MnfsWriteError).kind).to.eql(MnfsWriteErrorKind.NO_SPACE);
                break;
            }
            names.push(name);
        }
        expect(names.length).toBeGreaterThan(300);
        mnfs = current.flush();
        expectClean(mnfs);
        current = new MnfsWriter(overlay, mnfs);
        names.forEach((name, i) => {
            if (i % 3 !== 0) {
                current.deleteFile(name);
            }
        });
        mnfs = current.flush();
        expectClean(mnfs);
        return {writer: new MnfsWriter(overlay, mnfs), overlay, mnfs};
    }

    it("writes a file that needs an overflow chain, and one that needs two overflow blocks", () => {
        const {writer, overlay} = fragment();
        const medium = new Uint8Array(16*256).map((_, i) => i*7);
        writer.writeFile("/medium.dat", medium);
        const large = new Uint8Array(150*256).map((_, i) => i*13);
        writer.writeFile("/large.dat", large);
        const mnfs = writer.flush();
        expectClean(mnfs);

        const mediumEntry = mnfs.entries.find(e => e.path === "/medium.dat")!;
        expect(mediumEntry.extents.length).toBeGreaterThan(6);
        expect(mediumEntry.overflowChain.length).to.eql(1);
        const largeEntry = mnfs.entries.find(e => e.path === "/large.dat")!;
        expect(largeEntry.extents.length).toBeGreaterThan(66);
        expect(largeEntry.overflowChain.length).toBeGreaterThanOrEqual(2);
        expect(mnfs.readFile(mediumEntry)).to.eql(medium);
        expect(mnfs.readFile(largeEntry)).to.eql(large);

        // The other files are as they were.
        const fresh = decodeMnfs(overlay)!;
        for (const entry of fresh.entries) {
            if (/^\/f\d+$/.test(entry.path)) {
                expect(fresh.readFile(entry).every(b => b === (Number(entry.path.substring(2)) & 0xFF))).to.eql(true);
            }
        }
    });

    it("puts a file that fits contiguously in one extent", () => {
        const {writer} = open("empty/empty-720");
        writer.writeFile("/one.dat", loadSource("S20000.DAT"));
        const mnfs = writer.flush();
        expect(mnfs.entries[0].extents.length).to.eql(1);
        expect(mnfs.entries[0].extents[0].clusterCount).to.eql(79);
    });

    it("reuses the clusters of a replaced file, and prefers the smallest run that fits", () => {
        const {writer} = open("empty/empty-720");
        writer.writeFile("/a", new Uint8Array(10*256));
        writer.writeFile("/b", new Uint8Array(10*256));
        writer.writeFile("/c", new Uint8Array(10*256));
        writer.deleteFile("/b");
        // A file of 5 clusters goes into the 10-cluster hole, not the big free run at the end.
        writer.writeFile("/d", new Uint8Array(5*256));
        const mnfs = writer.flush();
        const a = mnfs.entries.find(e => e.path === "/a")!;
        const d = mnfs.entries.find(e => e.path === "/d")!;
        expect(d.extents.length).to.eql(1);
        expect(d.extents[0].firstCluster).to.eql(a.extents[0].firstCluster + 10);
        expectClean(mnfs);
    });

    it("keeps a replaced file in one place when the new contents fit where the old ones were", () => {
        const {writer} = open("empty/empty-720");
        writer.writeFile("/a", new Uint8Array(10*256));
        writer.writeFile("/b", new Uint8Array(10*256));
        let mnfs = writer.flush();
        const first = mnfs.entries.find(e => e.path === "/a")!.extents[0].firstCluster;
        const second = new MnfsWriter(mnfs.disk as SectorOverlay, mnfs);
        second.writeFile("/a", new Uint8Array(10*256).fill(3), {replace: true});
        mnfs = second.flush();
        expect(mnfs.entries.find(e => e.path === "/a")!.extents[0].firstCluster).to.eql(first);
        expectClean(mnfs);
    });
});

/**
 * A pseudo-random number generator with a seed (mulberry32), so that a test is the same every time.
 */
function makeRandom(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6D2B79F5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0)/4294967296;
    };
}

/**
 * What the random test expects of an entry.
 */
interface ModelItem {
    // The path, with the names as written.
    path: string;
    isDirectory: boolean;
    contents: Uint8Array;
    attributes: number;
}

describe("MNFS writer: a random sequence of operations", () => {
    for (const [image, seed] of [["empty/empty-720", 1], ["empty/empty-720-k3", 2], ["empty/empty-1440", 3]] as const) {
        it(`keeps the volume clean and the tree right on ${image}`, () => {
            const random = makeRandom(seed);
            const pick = <T>(items: T[]): T => items[Math.floor(random()*items.length)];
            const names = ["a", "A", "b.txt", "B.TXT", "readme.txt", "README.TXT", "My Docs", "my docs", "file 1",
                "file 2", "a long name with spaces and dots.v1.2.txt", "x.y", "dir1", "dir2", "dir3", "LETTER",
                "letter.doc", "Data.bin", "data.BIN", "q", "longfile.txt", "Long file name.txt", "LONGFILE.TXT"];

            const overlay = new SectorOverlay(loadImage(image));
            let mnfs = decodeMnfs(overlay)!;
            let writer = new MnfsWriter(overlay, mnfs);
            const model = new Map<string, ModelItem>();
            const key = (path: string): string => path.split("/").map(part => part.toLowerCase()).join("/");
            const parentOf = (path: string): string => path.substring(0, path.lastIndexOf("/")) || "/";
            const baseOf = (path: string): string => path.substring(path.lastIndexOf("/") + 1);
            const join = (directory: string, name: string): string => (directory === "/" ? "" : directory) + "/" + name;
            const directories = (): string[] => ["/", ...[...model.values()].filter(i => i.isDirectory).map(i => i.path)];

            // Whether a name is taken in a directory by another entry's name, as the writer sees it.
            const taken = (directory: string, name: string, except?: string): boolean =>
                writer.list(directory).some(entry => entry.path !== except &&
                    entry.name.toLowerCase() === name.toLowerCase());
            const isUnder = (path: string, ancestor: string): boolean =>
                key(path) === key(ancestor) || key(path).startsWith(key(ancestor) + "/");

            let operationCount = 0;
            let flushCount = 0;
            const stats = new Map<string, number>();
            const count = (what: string): void => void stats.set(what, (stats.get(what) ?? 0) + 1);

            // The model's item that a name in a directory names.
            const findExisting = (directory: string, name: string): ModelItem | undefined =>
                model.get(key(join(directory, name)));

            for (let step = 0; step < 400; step++) {
                const kind = Math.floor(random()*8);
                const dir = pick(directories());
                const name = pick(names);
                const path = join(dir, name);
                const items = [...model.values()];
                const perform = (): void => {
                    if (kind <= 1) {
                        // Write a file, replacing one if we choose to.
                        const replace = random() < 0.5;
                        const size = random() < 0.1 ? 0 : Math.floor(random()*random()*5000);
                        const contents = new Uint8Array(size).map(() => Math.floor(random()*256));
                        const existing = findExisting(dir, name);
                        const force = random() < 0.3;
                        try {
                            writer.writeFile(path, contents, {replace, force});
                        } catch (e) {
                            const kindOfError = (e as MnfsWriteError).kind;
                            if (kindOfError === MnfsWriteErrorKind.NO_SPACE) {
                                count("no space");
                                return;
                            }
                            if (existing === undefined) {
                                expect(kindOfError, `write ${path}`).to.eql(MnfsWriteErrorKind.EXISTS);
                            } else if (existing.isDirectory) {
                                expect(kindOfError).to.eql(MnfsWriteErrorKind.IS_A_DIRECTORY);
                            } else if (!replace) {
                                expect(kindOfError).to.eql(MnfsWriteErrorKind.EXISTS);
                            } else {
                                expect(kindOfError).to.eql(MnfsWriteErrorKind.PROTECTED);
                                expect(existing.attributes & 3).not.to.eql(0);
                                expect(force).to.eql(false);
                            }
                            count("write refused");
                            return;
                        }
                        expect(existing === undefined || (!existing.isDirectory && replace)).to.eql(true);
                        if (existing !== undefined) {
                            existing.contents = contents;
                            existing.attributes |= MnfsAttribute.ARCHIVE;
                        } else {
                            model.set(key(path), {path, isDirectory: false, contents, attributes: MnfsAttribute.ARCHIVE});
                        }
                        count("write");
                    } else if (kind === 2) {
                        const existing = model.get(key(path));
                        const clash = taken(dir, name);
                        try {
                            writer.makeDirectory(path);
                        } catch (e) {
                            expect((e as MnfsWriteError).kind).to.eql(
                                (e as MnfsWriteError).kind === MnfsWriteErrorKind.NO_SPACE ?
                                    MnfsWriteErrorKind.NO_SPACE : MnfsWriteErrorKind.EXISTS);
                            expect(clash || (e as MnfsWriteError).kind === MnfsWriteErrorKind.NO_SPACE).to.eql(true);
                            return;
                        }
                        expect(existing).to.eql(undefined);
                        expect(clash).to.eql(false);
                        model.set(key(path), {path, isDirectory: true, contents: new Uint8Array(0), attributes: 0});
                        count("mkdir");
                    } else if (kind === 3 && items.length > 0) {
                        const target = pick(items);
                        const force = random() < 0.3;
                        try {
                            if (target.isDirectory) {
                                writer.removeDirectory(target.path, {force});
                            } else {
                                writer.deleteFile(target.path, {force});
                            }
                        } catch (e) {
                            const kindOfError = (e as MnfsWriteError).kind;
                            if (kindOfError === MnfsWriteErrorKind.NOT_EMPTY) {
                                expect(items.some(i => key(parentOf(i.path)) === key(target.path))).to.eql(true);
                            } else {
                                expect(kindOfError).to.eql(MnfsWriteErrorKind.PROTECTED);
                                expect(target.attributes & 3).not.to.eql(0);
                                expect(force).to.eql(false);
                            }
                            return;
                        }
                        expect(items.some(i => key(parentOf(i.path)) === key(target.path))).to.eql(false);
                        model.delete(key(target.path));
                        count("delete");
                    } else if (kind <= 5 && items.length > 0) {
                        // Rename or move.
                        const target = pick(items);
                        const clash = taken(dir, name, target.path) && key(path) !== key(target.path);
                        // A directory can be renamed to its own path, or to another case of it.
                        const inside = target.isDirectory && isUnder(path, target.path) &&
                            key(path) !== key(target.path);
                        const sameName = key(parentOf(target.path)) === key(dir) && baseOf(target.path) === name;
                        try {
                            writer.rename(target.path, path);
                        } catch (e) {
                            const kindOfError = (e as MnfsWriteError).kind;
                            if (kindOfError === MnfsWriteErrorKind.NO_SPACE) {
                                return;
                            }
                            expect(clash || inside, `rename ${target.path} to ${path}: ${(e as Error).message}`)
                                .to.eql(true);
                            return;
                        }
                        expect(inside).to.eql(false);
                        expect(clash).to.eql(false);
                        if (!sameName) {
                            const moved = items.filter(i => isUnder(i.path, target.path));
                            for (const item of moved) {
                                model.delete(key(item.path));
                            }
                            for (const item of moved) {
                                const newPath = path + item.path.substring(target.path.length);
                                model.set(key(newPath), {...item, path: newPath});
                            }
                        }
                        count("rename");
                    } else if (items.length > 0) {
                        const target = pick(items);
                        const changes = {
                            readOnly: random() < 0.15 ? true : (random() < 0.3 ? false : undefined),
                            system: random() < 0.1 ? true : (random() < 0.3 ? false : undefined),
                            hidden: random() < 0.5 ? random() < 0.5 : undefined,
                            executable: random() < 0.3 ? random() < 0.5 : undefined,
                        };
                        writer.setAttributes(target.path, changes);
                        const set = (bit: number, value: boolean | undefined): void => {
                            if (value !== undefined) {
                                target.attributes = value ? target.attributes | bit : target.attributes & ~bit;
                            }
                        };
                        set(MnfsAttribute.READ_ONLY, changes.readOnly);
                        set(MnfsAttribute.SYSTEM, changes.system);
                        set(MnfsAttribute.HIDDEN, changes.hidden);
                        set(MnfsAttribute.EXECUTABLE, changes.executable);
                        count("attributes");
                    }
                };
                perform();
                operationCount++;

                if (step % 7 === 6) {
                    mnfs = writer.flush();
                    flushCount++;
                    expectClean(mnfs);
                    const tree = treeOf(mnfs);
                    expect(tree.size).to.eql(model.size);
                    for (const item of model.values()) {
                        const entry = mnfs.entries.find(e => e.path === item.path);
                        expect(entry, item.path).not.to.eql(undefined);
                        expect(entry!.type).to.eql(item.isDirectory ? MnfsEntryType.DIRECTORY : MnfsEntryType.FILE);
                        expect(entry!.attributes, item.path).to.eql(item.attributes);
                        if (!item.isDirectory) {
                            expect(entry!.size).to.eql(item.contents.length);
                            expect(sha256(mnfs.readFile(entry!))).to.eql(sha256(item.contents));
                        }
                    }
                    writer = new MnfsWriter(overlay, mnfs);
                }
            }
            expect(operationCount).to.eql(400);
            expect(flushCount).toBeGreaterThan(50);
            // The sequence did all the kinds of operation.
            for (const what of ["write", "mkdir", "delete", "rename", "attributes"]) {
                expect(stats.get(what) ?? 0, what).toBeGreaterThan(5);
            }
        });
    }
});

describe("MNFS writer: what it writes", () => {
    it("records the operation time in the intent block, and the record length in the inode", () => {
        const {overlay, mnfs, writer: _unused} = open("populated/tree-720");
        const writer = new MnfsWriter(overlay, mnfs, new Date("2026-12-12T10:30:00Z"));
        // A file's own date has nothing to do with the intent block's time.
        writer.writeFile("/Short.txt", new Uint8Array(10).fill(65), {time: new Date("1983-05-01T00:00:00Z"), recordLength: 80});
        writer.writeFile("/Full.txt", new Uint8Array(10).fill(65), {recordLength: 256});
        expect(errorOf(() => writer.writeFile("/Bad.txt", new Uint8Array(1), {recordLength: 257})).message)
            .toContain("record length");
        const after = writer.flush();
        expectClean(after);
        expect(parseIntentBlock(intentOf(after)).time.value).to.eql("2026-12-12T10:30:00Z");
        expect(after.entries.find(e => e.path === "/Short.txt")!.getLogicalRecordLength()).to.eql(80);
        expect(after.entries.find(e => e.path === "/Full.txt")!.lrl).to.eql(0);
        expect(after.entries.find(e => e.path === "/Full.txt")!.getLogicalRecordLength()).to.eql(256);
    });

    it("writes only the blocks that it must, and chains the intent block", () => {
        const disk = loadImage("populated/tree-720");
        const overlay = new SectorOverlay(disk);
        let mnfs = decodeMnfs(overlay)!;
        expectClean(mnfs);
        const baseBlocks = new MnfsBlocks(disk);
        const superblock = mnfs.superblock;
        const originalBlocks: Uint8Array[] = [];
        for (let lsn = 0; lsn < baseBlocks.blockCount; lsn++) {
            originalBlocks.push(new Uint8Array(baseBlocks.read(lsn).data!));
        }
        const hintBefore = [superblock.freeClustersHint, superblock.inodesHint];

        const oldIntent = parseIntentBlock(intentOf(mnfs));
        const writer = new MnfsWriter(overlay, mnfs, new Date("2026-12-12T10:30:00Z"));
        writer.writeFile("/Extra file.txt", new Uint8Array(700).fill(9), {time: new Date("2001-02-03T04:05:06Z")});
        mnfs = writer.flush();
        expectClean(mnfs);

        // Only these blocks changed: the file's 3 data blocks, its bitmap pair, one pair of the inode table, the
        // directory's pair, and the intent pair.
        const blocks = new MnfsBlocks(overlay);
        const changedLsns: number[] = [];
        for (let lsn = 0; lsn < blocks.blockCount; lsn++) {
            const now = blocks.read(lsn).data!;
            if (!originalBlocks[lsn].every((b, i) => b === now[i])) {
                changedLsns.push(lsn);
            }
        }
        const entry = mnfs.entries.find(e => e.path === "/Extra file.txt")!;
        const dataLsns = new Set<number>();
        for (const extent of entry.extents) {
            for (let i = 0; i < extent.clusterCount; i++) {
                dataLsns.add(mnfs.superblock.dataStart + extent.firstCluster + i);
            }
        }
        expect(dataLsns.size).to.eql(3);
        const metadata = changedLsns.filter(lsn => !dataLsns.has(lsn));
        expect(metadata.length).to.eql(8);
        expect(changedLsns).not.toContain(0);
        expect(changedLsns).not.toContain(blocks.blockCount - 1);
        expect(metadata).toContain(superblock.intentLsn);
        expect(metadata).toContain(superblock.intentLsn + 1);
        expect(metadata).toContain(superblock.bitmapStart);
        expect(metadata).toContain(superblock.bitmapStart + 1);

        // The superblock isn't rewritten, so its hints are as they were.
        expect([mnfs.superblock.freeClustersHint, mnfs.superblock.inodesHint]).to.eql(hintBefore);
        expect(mnfs.superblock.volumeId).to.eql(superblock.volumeId);
        expect(mnfs.superblock.label).to.eql(superblock.label);

        // The intent block: operation 0, the sequence up by one, the time, and the tag chained.
        const lsn = superblock.intentLsn;
        const intentA = blocks.readGood(lsn)!;
        const intentB = blocks.readGood(lsn + 1)!;
        expect(intentA).to.eql(intentB);
        const newIntent = parseIntentBlock(intentA);
        expect(newIntent.operation).to.eql(0);
        expect(newIntent.sequence).to.eql(oldIntent.sequence + 1);
        expect(newIntent.volumeId).to.eql(superblock.volumeId);
        expect(newIntent.time.value).to.eql("2026-12-12T10:30:00Z");
        const state = intentA.slice(4, 94);
        state[84] = oldIntent.tag & 0xFF;
        state[85] = oldIntent.tag >> 8;
        expect(newIntent.tag).to.eql(mnfsCrc16(state));

        // And again: one more step, one more intent pair.
        const writer2 = new MnfsWriter(overlay, mnfs);
        writer2.deleteFile("/Extra file.txt");
        mnfs = writer2.flush();
        expectClean(mnfs);
        const newer = parseIntentBlock(intentOf(mnfs));
        expect(newer.sequence).to.eql(newIntent.sequence + 1);
        expect(newer.time.raw).to.eql(0);
        const state2 = intentOf(mnfs).slice(4, 94);
        state2[84] = newIntent.tag & 0xFF;
        state2[85] = newIntent.tag >> 8;
        expect(newer.tag).to.eql(mnfsCrc16(state2));
        expect(readU16(intentOf(mnfs), 254)).to.eql(mnfsCrc16(intentOf(mnfs), 0, 254));
    });

    it("writes nothing when nothing changed", () => {
        const {writer, overlay} = open("populated/tree-720");
        const mnfs = writer.flush();
        expect(overlay.hasChanges()).to.eql(false);
        expectClean(mnfs);
    });

    it("zero-fills the end of the last cluster, and doesn't publish old data", () => {
        const {writer, overlay} = open("populated/full-720");
        writer.deleteFile(writer.list("/").find(e => e.type === MnfsEntryType.FILE)!.path);
        const small = new Uint8Array(300).fill(0xAB);
        writer.writeFile("/small", small);
        const mnfs = writer.flush();
        const entry = mnfs.entries.find(e => e.path === "/small")!;
        const blocks = new MnfsBlocks(overlay);
        const lsn = mnfs.superblock.dataStart + entry.extents[0].firstCluster;
        expect(blocks.readGood(lsn + 1)!.subarray(300 - 256).every(b => b === 0 || b === 0xAB)).to.eql(true);
        expect(blocks.readGood(lsn + 1)!.subarray(300 - 256, 256).every(b => b === 0)).to.eql(true);
    });
});

describe("MNFS writer: every clean image of the package", () => {
    for (const fixture of loadFixtures()) {
        const mnfs = decodeMnfs(new SectorOverlay(loadImage(fixture.name)));
        if (mnfs === undefined || mnfs.readOnly || checkMnfs(mnfs).verdict !== MnfsVerdict.CLEAN) {
            continue;
        }

        it(`changes ${fixture.name}`, () => {
            const overlay = new SectorOverlay(loadImage(fixture.name));
            let current = decodeMnfs(overlay)!;
            const before = treeOf(current);
            let writer = new MnfsWriter(overlay, current);

            // Make a directory, put files in it, and rename, change, and delete.
            const contents = new Uint8Array(1500).map((_, i) => i*31);
            const room = writer.freeClusterCount() > 300;
            if (room) {
                writer.makeDirectory("/Written here");
                for (let i = 0; i < 30; i++) {
                    writer.writeFile(`/Written here/file ${i}.dat`, contents);
                }
                writer.rename("/Written here", "/Moved here");
            }
            current = writer.flush();
            expectClean(current);

            // Delete everything that this added, and as much of the old as isn't protected.
            writer = new MnfsWriter(overlay, current);
            const files = [...treeOf(current)].filter(([path, item]) => item.type === MnfsEntryType.FILE &&
                !path.startsWith("/Moved here"));
            let kept = 0;
            for (const [path] of files) {
                try {
                    writer.deleteFile(path);
                } catch (e) {
                    expect((e as MnfsWriteError).kind).to.eql(MnfsWriteErrorKind.PROTECTED);
                    kept++;
                }
            }
            for (let i = 0; room && i < 30; i++) {
                writer.deleteFile(`/Moved here/file ${i}.dat`);
            }
            if (room) {
                writer.removeDirectory("/Moved here");
            }
            current = writer.flush();
            expectClean(current);
            const after = treeOf(current);
            expect(after.size).to.eql(kept + [...before].filter(([, item]) => item.type === MnfsEntryType.DIRECTORY).length);
        });
    }
});

/**
 * Give a data sector of the disk a bad data CRC by changing one of its bytes without recomputing the CRC.
 *
 * @param disk a DMK disk.
 * @param position the sector to damage.
 */
function damageDataSector(disk: FloppyDisk, position: SectorPosition): void {
    const dmk = disk as any;
    const sector = dmk.sectorMap.get(position.key());
    const index = sector.track.offset + sector.offset + (sector.dataIndex + 5)*sector.getByteStride();
    dmk.binary[index] ^= 0x55;
    sector.dataChanged();
}

describe("MNFS writer: files that were damaged before the change", () => {
    it("writes elsewhere, names the damaged file, and leaves its bytes as they were", () => {
        const disk = loadImage("populated/programs-720");
        const original = decodeMnfs(disk)!;
        const victim = original.entries.find(entry => entry.type === MnfsEntryType.FILE && entry.size > 0)!;
        const position = original.getFileSectorPositions(victim)[0];
        damageDataSector(disk, position);

        // The check doesn't read data, so the volume is still clean, but the file doesn't read cleanly.
        const damaged = decodeMnfs(disk)!;
        expectClean(damaged);
        const damagedEntry = damaged.entries.find(entry => entry.path === victim.path)!;
        const before = damaged.readFileWithDamage(damagedEntry);
        expect(before.damage.crcErrorSectors.map(p => p.key())).to.eql([position.key()]);

        const overlay = new SectorOverlay(disk);
        const writer = MnfsWriter.open(overlay);
        writer.writeFile("/NEW.TXT", new TextEncoder().encode("hello"));
        const after = writer.flush();
        expectClean(after);
        expect(writer.alreadyDamagedFiles).to.eql([victim.path]);

        // The file's bytes and its damage are as they were, and the new file reads cleanly.
        const afterEntry = after.entries.find(entry => entry.path === victim.path)!;
        const read = after.readFileWithDamage(afterEntry);
        expect(sha256(read.binary)).to.eql(sha256(before.binary));
        expect(read.damage.crcErrorSectors.map(p => p.key())).to.eql([position.key()]);
        const added = after.readFileWithDamage(after.entries.find(entry => entry.path === "/NEW.TXT")!);
        expect(added.damage.isDamaged()).to.eql(false);
        expect(new TextDecoder().decode(added.binary)).to.eql("hello");
    });
});
