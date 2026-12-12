import {describe, expect, it} from "vitest";
import fs from "fs";
import path from "path";
import {createHash} from "crypto";
import {fileURLToPath} from "url";
import {decodeDmkFloppyDisk} from "./DmkFloppyDisk.js";
import {FloppyDisk} from "./FloppyDisk.js";
import {gunzipBytes} from "./Gzip.js";
import {decodeFloppyFileSystem} from "./FloppyFileSystem.js";
import {
    decodeMnfs, identifyMnfs, Mnfs, MnfsEntryType, MnfsIdentifyKind, mnfsCrc16, mnfsEntryTypeToString,
    mnfsNameHash, MnfsTime, mnfsTimeKindToString, mnfsSuperblockUsedToString, mnfsAttributesToStrings,
} from "./Mnfs.js";

const TESTDATA_DIR = fileURLToPath(new URL("../testdata/mnfs", import.meta.url));

// What the expectation files say about a time.
interface ExpectedTime {
    raw: string;
    kind: string;
    value: string | null;
}

/**
 * One image of the package, with what its expectation file says.
 */
interface Fixture {
    // "group/name", such as "populated/tree-720".
    name: string;
    disk: FloppyDisk;
    // The parsed expectation file, which the package documents in EXPECTATIONS.md.
    expectation: any;
}

/**
 * Read a gzipped file of the testdata.
 */
function readGzipped(relativePath: string): Uint8Array {
    return gunzipBytes(fs.readFileSync(path.join(TESTDATA_DIR, relativePath)));
}

/**
 * Load every image of the package with its expectation file.
 */
function loadFixtures(): Fixture[] {
    const fixtures: Fixture[] = [];
    const fixturesDir = path.join(TESTDATA_DIR, "fixtures");
    for (const group of fs.readdirSync(fixturesDir).sort()) {
        for (const filename of fs.readdirSync(path.join(fixturesDir, group)).sort()) {
            const name = group + "/" + filename.replace(/\.dmk\.gz$/, "");
            const disk = decodeDmkFloppyDisk(readGzipped(`fixtures/${group}/${filename}`), {requireBootTrack: false});
            if (disk === undefined) {
                throw new Error("Can't decode " + name);
            }
            const expectation = JSON.parse(new TextDecoder().decode(readGzipped(`expectations/${name}.json.gz`)));
            fixtures.push({name, disk, expectation});
        }
    }
    return fixtures;
}

/**
 * A time as the expectation files show it.
 */
function expectedTime(time: MnfsTime): ExpectedTime {
    return {raw: time.rawHex, kind: mnfsTimeKindToString(time.kind), value: time.value ?? null};
}

/**
 * The hexadecimal SHA-256 of the bytes.
 */
function sha256(bytes: Uint8Array): string {
    return createHash("sha256").update(bytes).digest("hex");
}

/**
 * The CRC of bytes given as hexadecimal text.
 */
function crcOfHex(hex: string): number {
    return mnfsCrc16(new Uint8Array((hex.match(/../g) ?? []).map(byte => parseInt(byte, 16))));
}

describe("MNFS primitives", () => {
    it("computes the CRC test vectors of MNFS_SPEC.md section 1", () => {
        expect(crcOfHex("313233343536373839")).to.eql(0x29B1);
        expect(crcOfHex("00")).to.eql(0xE1F0);
        expect(mnfsCrc16(new Uint8Array(254))).to.eql(0x592D);
        expect(mnfsCrc16(new Uint8Array(62))).to.eql(0xC9DB);
        expect(mnfsCrc16(new Uint8Array(0))).to.eql(0xFFFF);
    });

    it("hashes the names of MNFS_SPEC.md section 8.1", () => {
        expect(mnfsNameHash("A")).to.eql(0x61);
        expect(mnfsNameHash("a")).to.eql(0x61);
        expect(mnfsNameHash("README.TXT")).to.eql(0xF7);
        expect(mnfsNameHash("readme.txt")).to.eql(0xF7);
        expect(mnfsNameHash("My File.txt")).to.eql(0xF1);
        expect(mnfsNameHash("with two  spaces.txt")).to.eql(0x4B);
    });

    it("decodes the times of MNFS_SPEC.md section 9", () => {
        const examples: [string, string, string | null][] = [
            ["00000000", "unknown", null],
            ["01000000", "utc", "1970-01-01T00:00:02Z"],
            ["bfa8082b", "utc", "2000-02-29T23:59:58Z"],
            ["d4493f51", "utc", "2026-12-12T10:30:00Z"],
            ["bfa8ffff", "utc", "2149-06-06T23:59:58Z"],
            ["c0a8b214", "local", "1984-07-04T00:00"],
            ["5faeb214", "local", "1984-07-04T23:59"],
            ["ffffd913", "date", "1983-11-30"],
            ["ffff0000", "date", "1970-01-01"],
            ["feff5a11", "month", "1982-03"],
            ["fdffb20f", "year", "1981"],
            ["50c33f51", "reserved", null],
        ];
        for (const [hex, kind, value] of examples) {
            const bytes = (hex.match(/../g) ?? []).map(byte => parseInt(byte, 16));
            const raw = (bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) >>> 0;
            const time = new MnfsTime(raw);
            expect(expectedTime(time)).to.eql({raw: hex, kind, value});
        }
    });

    it("turns times into dates", () => {
        const utc = new MnfsTime(0x513F49D4);
        expect(utc.toDate()!.toISOString()).to.eql("2026-12-12T10:30:00.000Z");
        const local = new MnfsTime(0x14B2A8C0);
        const localDate = local.toDate()!;
        expect([localDate.getFullYear(), localDate.getMonth(), localDate.getDate(), localDate.getHours()])
            .to.eql([1984, 6, 4, 0]);
        expect(new MnfsTime(0).toDate()).to.eql(undefined);
    });

    it("rejects a month or year that's not on the first", () => {
        // Day 1 (1970-01-02) with the month-only and year-only codes.
        expect(mnfsTimeKindToString(new MnfsTime(0x0001FFFE).kind)).to.eql("invalid-month");
        expect(mnfsTimeKindToString(new MnfsTime(0x0001FFFD).kind)).to.eql("invalid-year");
    });

    it("names attributes in the package's order", () => {
        expect(mnfsAttributesToStrings(0x1F)).to.eql(["read_only", "system", "hidden", "archive", "executable"]);
        expect(mnfsAttributesToStrings(8)).to.eql(["archive"]);
        expect(mnfsAttributesToStrings(0xE0)).to.eql([]);
    });
});

const fixtures = loadFixtures();

describe("MNFS detection", () => {
    for (const fixture of fixtures) {
        it("detects " + fixture.name, () => {
            const mnfs = decodeMnfs(fixture.disk);
            expect(mnfs !== undefined).to.eql(fixture.expectation.identify.is_mnfs);

            // Through the whole detection order, the same disks must be MNFS and no others. In particular, a
            // disk that only a backup superblock of an older volume identifies must not.
            const fileSystem = decodeFloppyFileSystem(fixture.disk);
            expect(fileSystem instanceof Mnfs).to.eql(fixture.expectation.identify.is_mnfs);
        });
    }

    it("sees the stale backup, but doesn't use it unless asked", () => {
        const disk = fixtures.find(fixture => fixture.name === "detection/stale-backup")!.disk;
        expect(identifyMnfs(disk).kind).to.eql(MnfsIdentifyKind.FOREIGN_BACKUP);
        expect(decodeMnfs(disk)).to.eql(undefined);
        expect(decodeMnfs(disk, true) !== undefined).to.eql(true);
        expect(decodeFloppyFileSystem(disk) instanceof Mnfs).to.eql(false);
    });

    it("refuses the volumes of other revisions", () => {
        for (const name of ["major-2", "primary-major-2", "revision-1", "revision-3", "draft-bit-clear",
            "incompat-unknown", "block-log2-9"]) {

            const disk = fixtures.find(fixture => fixture.name === "detection/" + name)!.disk;
            expect(identifyMnfs(disk).kind, name).to.eql(MnfsIdentifyKind.REFUSED);
        }
    });

    it("finds the marker of an unfinished format", () => {
        const disk = fixtures.find(fixture => fixture.name === "interrupted/mkfs-markers")!.disk;
        expect(identifyMnfs(disk).kind).to.eql(MnfsIdentifyKind.UNFINISHED);
    });

    it("reads a volume with an unknown read-only-compatible feature as read only", () => {
        const disk = fixtures.find(fixture => fixture.name === "detection/ro-compat-unknown")!.disk;
        expect(decodeMnfs(disk)!.readOnly).to.eql(true);
        const normal = fixtures.find(fixture => fixture.name === "detection/compat-unknown")!.disk;
        expect(decodeMnfs(normal)!.readOnly).to.eql(false);
    });
});

describe("MNFS reading", () => {
    for (const fixture of fixtures) {
        const contents = fixture.expectation.contents;
        if (contents === null || contents === undefined) {
            continue;
        }

        it("reads " + fixture.name, () => {
            const mnfs = decodeMnfs(fixture.disk)!;
            expect(mnfs).not.to.eql(undefined);

            // The volume.
            const volume = contents.volume;
            const superblock = mnfs.superblock;
            expect(mnfsSuperblockUsedToString(mnfs.superblockUsed)).to.eql(volume.superblock_used);
            expect(superblock.label).to.eql(volume.label);
            expect(superblock.volumeId).to.eql(volume.volume_id);
            expect(superblock.blocks).to.eql(volume.blocks);
            expect(superblock.clusterLog2).to.eql(volume.cluster_log2);
            expect(superblock.clusters).to.eql(volume.clusters);
            expect(superblock.dataStart).to.eql(volume.data_start);
            expect(superblock.bootBlocks).to.eql(volume.boot_blocks);
            expect(superblock.bitmapStart).to.eql(volume.bitmap_start);
            expect(superblock.bitmapPairs).to.eql(volume.bitmap_pairs);
            expect(superblock.draftRevision).to.eql(volume.draft_revision);
            expect(superblock.intentLsn).to.eql(volume.intent_lsn);
            expect([superblock.majorVersion, superblock.minorVersion]).to.eql(volume.version);
            expect({
                compat: superblock.compatibleFeatures,
                incompat: superblock.incompatibleFeatures,
                ro_compat: superblock.readOnlyCompatibleFeatures,
            }).to.eql(volume.features);
            expect(expectedTime(superblock.created)).to.eql(volume.created);
            expect(superblock.freeClustersHint).to.eql(volume.free_clusters_hint);
            expect(superblock.inodesHint).to.eql(volume.inodes_hint);
            expect(mnfs.inodeCount).to.eql(volume.inodes);
            expect(mnfs.freeClusters ?? null).to.eql(volume.free_clusters);
            if (volume.intent === null) {
                expect(mnfs.intent).to.eql(undefined);
            } else {
                const intent = mnfs.intent!;
                expect(intent.inodeA).to.eql(volume.intent.inode_a);
                expect(intent.inodeB).to.eql(volume.intent.inode_b);
                expect(intent.inodeC).to.eql(volume.intent.inode_c);
                expect(intent.name).to.eql(volume.intent.name);
                expect(intent.operation).to.eql(volume.intent.operation);
                expect(intent.sequence).to.eql(volume.intent.sequence);
                expect(intent.tag.toString(16).padStart(4, "0")).to.eql(volume.intent.tag);
                expect(intent.volumeId).to.eql(volume.intent.volume_id);
                expect(expectedTime(intent.time)).to.eql(volume.intent.time);
            }

            // The files.
            const expectedPaths = new Set<string>(contents.files.map((file: any) => file.path));
            for (const expected of contents.files) {
                const entry = mnfs.entries.find(entry => entry.path === expected.path);
                expect(entry, expected.path).not.to.eql(undefined);
                if (entry === undefined) {
                    continue;
                }
                expect(mnfsEntryTypeToString(entry.type), expected.path).to.eql(expected.type);
                expect(entry.alias, expected.path).to.eql(expected.alias);
                expect(entry.getAttributeNames(), expected.path).to.eql(expected.attributes);
                expect(entry.lrl, expected.path).to.eql(expected.lrl);
                expect(expectedTime(entry.modified), expected.path).to.eql(expected.modified);
                expect(expectedTime(entry.created), expected.path).to.eql(expected.created);
                expect(entry.inode, expected.path).to.eql(expected.inode.number);
                expect(entry.generation, expected.path).to.eql(expected.inode.generation);
                expect(entry.parent, expected.path).to.eql(expected.inode.parent);
                expect(entry.size, expected.path).to.eql(expected.inode.size);
                expect(entry.extents.map(extent => [extent.firstCluster, extent.clusterCount]), expected.path)
                    .to.eql(expected.inode.extents);
                expect(entry.overflowChain.length > 0, expected.path).to.eql(expected.inode.overflow_chain.length > 0);

                if (expected.length !== undefined) {
                    const result = mnfs.readFileWithDamage(entry);
                    expect(result.damage.isDamaged(), expected.path).to.eql(false);
                    expect(result.binary.length, expected.path).to.eql(expected.length);
                    expect(sha256(result.binary), expected.path).to.eql(expected.sha256);
                }
            }

            // Every entry that the expectations don't call good must be one they call unreadable.
            const unreadablePaths = new Set<string>(contents.unreadable_files.map((file: any) => file.path));
            for (const entry of mnfs.entries) {
                if (!expectedPaths.has(entry.path)) {
                    expect(unreadablePaths.has(entry.path), "unexpected " + entry.path).to.eql(true);
                }
            }

            // Everything unreadable is on the problem list, and a file of it doesn't come out as good data.
            for (const unreadablePath of unreadablePaths) {
                expect(mnfs.problems.some(problem => problem.path === unreadablePath), unreadablePath)
                    .to.eql(true);
                const entry = mnfs.entries.find(entry => entry.path === unreadablePath);
                if (entry !== undefined && entry.type === MnfsEntryType.FILE) {
                    expect(mnfs.readFileWithDamage(entry).damage.isDamaged(), unreadablePath).to.eql(true);
                }
            }

            // The files list holds the files only.
            expect(mnfs.getDirEntries(true).every(entry => entry.type === MnfsEntryType.FILE)).to.eql(true);
        });
    }

    it("names the version and lists files by their paths without the leading slash", () => {
        const disk = fixtures.find(fixture => fixture.name === "populated/tree-720")!.disk;
        const mnfs = decodeMnfs(disk)!;
        expect(mnfs.nameAndVersion).to.eql("MNFS 1.0 draft 2");
        expect(mnfs.getDirEntries(true).map(entry => entry.getFilename("."))).to.include("DOCS/LEVEL2/LEVEL3/" +
            "LEVEL4/LEVEL5/LEVEL6/note.txt");
    });
});
