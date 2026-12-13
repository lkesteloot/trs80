import {describe, expect, it} from "vitest";
import {makeBlankFloppy} from "./DmkBuilder.js";
import {decodeMnfs, identifyMnfs, MnfsEntryType, MnfsIdentifyKind} from "./Mnfs.js";
import {checkMnfs, MnfsVerdict} from "./MnfsCheck.js";
import {
    layoutNewMnfsVolume, makeMnfsFloppy, makeMnfsVolume, MnfsCreateError, type MnfsFloppyOptions, newMnfsVolumeId,
} from "./MnfsCreate.js";
import {hexToBytes, MnfsBlockStatus, MnfsBlocks, MnfsTime} from "./MnfsFormat.js";
import {MnfsWriteError, MnfsWriteErrorKind, MnfsWriter} from "./MnfsWriter.js";
import {loadFixtures} from "./MnfsTestFixtures.js";
import {SectorOverlay} from "./SectorOverlay.js";
import {MNFS_TRACK_LAYOUT, TRSDOS_23_TRACK_LAYOUT} from "./TrackLayout.js";
import {Density, SectorPosition} from "./FloppyDisk.js";
import type {DmkFloppyDisk} from "./DmkFloppyDisk.js";
import {removeDmkId, setDmkConverterCrcMarker} from "./DmkTestArtifacts.js";

// The time that the package's empty images were made with: 2026-12-12T10:30:00Z.
const TIME = new MnfsTime(0x513F49D4);

// Some volume ID.
const VOLUME_ID = hexToBytes("0123456789abcdef");

/**
 * The error that a call throws, or fail if it doesn't throw an MnfsCreateError.
 */
function createErrorOf(call: () => void): MnfsCreateError {
    try {
        call();
    } catch (e) {
        expect(e).toBeInstanceOf(MnfsCreateError);
        return e as MnfsCreateError;
    }
    throw new Error("The call didn't throw.");
}

/**
 * Make a floppy or fail the test.
 */
function makeFloppy(options: Partial<MnfsFloppyOptions> & {sides: 1 | 2}): DmkFloppyDisk {
    return makeMnfsFloppy({volumeId: VOLUME_ID, time: TIME, ...options});
}

/**
 * Check that a floppy's volume is clean.
 */
function expectClean(disk: DmkFloppyDisk): void {
    const mnfs = decodeMnfs(disk);
    expect(mnfs).not.to.eql(undefined);
    const result = checkMnfs(mnfs!);
    expect(result.findings.map(finding => finding.message)).to.eql([]);
    expect(result.verdict).to.eql(MnfsVerdict.CLEAN);
}

describe("MNFS creation: the package's empty volumes", () => {
    const empties = loadFixtures().filter(fixture => fixture.name.startsWith("empty/"));
    it("has the four images", () => {
        expect(empties.map(fixture => fixture.name)).to.eql(
            ["empty/empty-1440", "empty/empty-720-k1", "empty/empty-720-k3", "empty/empty-720"]);
    });

    for (const fixture of empties) {
        it(`makes ${fixture.name} block for block`, () => {
            const volume = fixture.expectation.contents.volume;
            const sides: 1 | 2 = fixture.expectation.medium.sides;
            const made = makeFloppy({
                sides,
                clusterLog2: volume.cluster_log2,
                label: volume.label,
                volumeId: hexToBytes(volume.volume_id),
                time: new MnfsTime(parseInt(volume.created.raw.match(/../g).reverse().join(""), 16)),
            });

            // Every block is the same, the unused ones too: the package's images have the blank floppy's 0xE5 in them.
            const expected = new MnfsBlocks(fixture.disk);
            const actual = new MnfsBlocks(made);
            expect(actual.blockCount).to.eql(volume.blocks);
            expect(expected.blockCount).to.eql(volume.blocks);
            const differing: number[] = [];
            for (let lsn = 0; lsn < expected.blockCount; lsn++) {
                const a = actual.read(lsn);
                const e = expected.read(lsn);
                expect(a.status).to.eql(MnfsBlockStatus.GOOD);
                expect(e.status).to.eql(MnfsBlockStatus.GOOD);
                if (Buffer.compare(a.data!, e.data!) !== 0) {
                    differing.push(lsn);
                }
            }
            expect(differing).to.eql([]);

            // And the decoded volume has what the table of MNFS_SPEC.md section 12 says.
            const mnfs = decodeMnfs(made)!;
            const superblock = mnfs.superblock;
            expect(superblock.blocks).to.eql(volume.blocks);
            expect(superblock.clusterLog2).to.eql(volume.cluster_log2);
            expect(superblock.dataStart).to.eql(volume.data_start);
            expect(superblock.clusters).to.eql(volume.clusters);
            expect(superblock.bitmapPairs).to.eql(volume.bitmap_pairs);
            expect(superblock.intentLsn).to.eql(volume.intent_lsn);
            expect(superblock.label).to.eql(volume.label);
            expect(superblock.volumeId).to.eql(volume.volume_id);
            expect(superblock.inodesHint).to.eql(volume.inodes_hint);
            expect(superblock.freeClustersHint).to.eql(volume.free_clusters_hint);
            expect(mnfs.inodeCount).to.eql(volume.inodes);
            expect(mnfs.freeClusters).to.eql(volume.free_clusters);
            expect(mnfs.intent?.tag.toString(16).padStart(4, "0")).to.eql(volume.intent.tag);
            expect(mnfs.entries).to.eql([]);
            expectClean(made);
        });
    }

    it("lays out the volumes of the table", () => {
        const table = [
            // N, k, data_start, clusters, itc, rtc
            [720, 0, 5, 714, 10, 2],
            [720, 1, 6, 356, 5, 1],
            [720, 3, 8, 88, 2, 1],
            [1440, 0, 5, 1434, 22, 2],
        ];
        for (const [blocks, k, dataStart, clusters, itc, rtc] of table) {
            const layout = layoutNewMnfsVolume(blocks, k, Math.max(4, Math.floor(blocks/128)));
            expect(layout).to.include({dataStart, clusters, tableClusters: itc, rootClusters: rtc, bitmapPairs: 1});
        }
    });

    it("uses more bitmap pairs for more than 2,016 clusters", () => {
        const layout = layoutNewMnfsVolume(5000, 0, 4);
        expect(layout.bitmapPairs).to.eql(3);
        expect(layout.dataStart).to.eql(9);
        expect(layout.clusters).to.eql(4990);
        expect(layout.intentLsn).to.eql(7);
    });
});

describe("MNFS creation: new volumes", () => {
    for (const sides of [1, 2] as const) {
        for (let k = 0; k <= 7; k++) {
            const blocks = 720*sides;
            const clusters = Math.floor((blocks - 1 - Math.ceil(5/(1 << k))*(1 << k))/(1 << k));
            if (clusters < 8) {
                continue;
            }
            it(`makes a clean volume of ${sides} side(s) and k = ${k}, and the writer fills it`, () => {
                const disk = makeFloppy({sides, clusterLog2: k, label: "Mixed Case 1"});
                expectClean(disk);
                const before = decodeMnfs(disk)!;
                expect(before.superblock.label).to.eql("Mixed Case 1");
                expect(before.superblock.created.raw).to.eql(TIME.raw);

                const overlay = new SectorOverlay(disk);
                const writer = MnfsWriter.open(overlay);
                writer.makeDirectory("/DOCS", {time: TIME});
                writer.makeDirectory("/DOCS/MORE", {time: TIME});
                let count = 0;
                try {
                    for (let i = 0; i < 40; i++) {
                        const contents = new Uint8Array(1 + i*517).fill(i + 1);
                        writer.writeFile(["/", "/DOCS/", "/DOCS/MORE/"][i % 3] + "File " + i + ".txt", contents, {time: TIME});
                        count++;
                    }
                } catch (e) {
                    // Small volumes run out of room, which is fine.
                    expect(e).toBeInstanceOf(MnfsWriteError);
                    expect((e as MnfsWriteError).kind).to.eql(MnfsWriteErrorKind.NO_SPACE);
                }
                expect(count).to.be.greaterThan(0);
                writer.flush();
                overlay.commit();
                expectClean(disk);
                const after = decodeMnfs(disk)!;
                expect(after.entries.filter(entry => entry.type === MnfsEntryType.FILE).length).to.eql(count);
                expect(after.entries.filter(entry => entry.type === MnfsEntryType.DIRECTORY).length).to.eql(2);
            });
        }
    }

    it("identifies the new volume", () => {
        const disk = makeFloppy({sides: 1});
        expect(identifyMnfs(disk).kind).to.eql(MnfsIdentifyKind.PRIMARY);
        const mnfs = decodeMnfs(disk)!;
        expect(mnfs.superblock.label).to.eql("MNFS");
        expect(mnfs.superblock.volumeId).to.eql("0123456789abcdef");
        expect(mnfs.superblock.bootBlocks).to.eql(0);
    });

    it("makes the same volume from the same options", () => {
        const a = makeFloppy({sides: 2, clusterLog2: 2});
        const b = makeFloppy({sides: 2, clusterLog2: 2});
        expect(Buffer.compare(a.binary, b.binary)).to.eql(0);
        const c = makeMnfsFloppy({sides: 2, clusterLog2: 2, volumeId: hexToBytes("1123456789abcdef"), time: TIME});
        expect(Buffer.compare(a.binary, c.binary)).not.to.eql(0);
    });

    it("keeps the sectors' side bytes as the sides", () => {
        const disk = makeFloppy({sides: 2});
        for (const info of disk.getGeometry().sectorInfos) {
            const sector = disk.readSector(info.sectorPosition)!;
            expect(sector.sectorPosition.side).to.eql(info.sectorPosition.side);
            expect(info.density).to.eql(Density.DOUBLE);
            expect(info.sectorSize).to.eql(256);
        }
    });

    it("honors the size of the inode table", () => {
        const disk = makeFloppy({sides: 1, inodeTablePairs: 40});
        const mnfs = decodeMnfs(disk)!;
        expect(mnfs.inodeCount).to.eql(160);
        expect(mnfs.superblock.inodesHint).to.eql(160);
        expectClean(disk);
    });
});

describe("MNFS creation: refusals", () => {
    it("refuses a disk with a missing sector, and writes nothing", () => {
        const blank = makeBlankFloppy(MNFS_TRACK_LAYOUT, 40, 1)!;
        const disk = removeDmkId(blank, SectorPosition.make(12, 0, 5));
        const before = Buffer.from(disk.binary);
        const error = createErrorOf(() => makeMnfsVolume(disk, {volumeId: VOLUME_ID, time: TIME}));
        // Block 12*18 + 5.
        expect(error.message).to.match(/^Block 221 \(cylinder 12, side 0, sector 5\) has no usable sector/);
        expect(Buffer.compare(before, disk.binary)).to.eql(0);
    });

    it("refuses a disk that isn't 18 sectors of 256 bytes on every track", () => {
        const disk = makeBlankFloppy({...MNFS_TRACK_LAYOUT, sectorCount: 17}, 40, 1)!;
        const error = createErrorOf(() => makeMnfsVolume(disk, {volumeId: VOLUME_ID, time: TIME}));
        expect(error.message).to.match(/18 sectors of 256 bytes/);
    });

    it("refuses a bad label", () => {
        for (const label of ["café", "tab\there", "x".repeat(17)]) {
            const disk = makeBlankFloppy(MNFS_TRACK_LAYOUT, 40, 1)!;
            createErrorOf(() => makeMnfsVolume(disk, {volumeId: VOLUME_ID, time: TIME, label}));
            // Nothing was written.
            expect(decodeMnfs(disk)).to.eql(undefined);
        }
        const ok = makeBlankFloppy(MNFS_TRACK_LAYOUT, 40, 1)!;
        makeMnfsVolume(ok, {volumeId: VOLUME_ID, time: TIME, label: "x".repeat(16)});
        expect(decodeMnfs(ok)!.superblock.label).to.eql("x".repeat(16));
    });

    it("refuses a cluster size that leaves fewer than eight clusters", () => {
        const disk = makeBlankFloppy(MNFS_TRACK_LAYOUT, 40, 1)!;
        const error = createErrorOf(() => makeMnfsVolume(disk, {volumeId: VOLUME_ID, time: TIME, clusterLog2: 7}));
        expect(error.message).to.match(/at least 8/);
        expect(decodeMnfs(disk)).to.eql(undefined);
        createErrorOf(() => makeMnfsVolume(disk, {volumeId: VOLUME_ID, time: TIME, clusterLog2: 8}));
        createErrorOf(() => makeMnfsVolume(disk, {volumeId: VOLUME_ID, time: TIME, clusterLog2: -1}));
    });

    it("refuses a disk with too many clusters", () => {
        expect(() => layoutNewMnfsVolume(70000, 0, 4)).toThrow(/most that MNFS allows/);
    });

    it("refuses an inode table that leaves no cluster free, before writing anything", () => {
        const disk = makeBlankFloppy(MNFS_TRACK_LAYOUT, 40, 1)!;
        const error = createErrorOf(() => makeMnfsVolume(disk, {volumeId: VOLUME_ID, time: TIME, inodeTablePairs: 400}));
        expect(error.message).to.match(/at least one must be left free/);
        expect(decodeMnfs(disk)).to.eql(undefined);
        expect(identifyMnfs(disk).kind).to.eql(MnfsIdentifyKind.NONE);
        createErrorOf(() => makeFloppy({sides: 1, inodeTablePairs: 400}));
        expect(() => layoutNewMnfsVolume(720, 0, 1)).not.toThrow();
        expect(() => layoutNewMnfsVolume(720, 0, 1023)).toThrow(MnfsCreateError);
    });

    it("says MnfsCreateError when a blank disk can't be made", () => {
        createErrorOf(() => makeFloppy({sides: 1, cylinders: 1000 as unknown as 40}));
    });

    it("refuses a bad volume ID or inode table size", () => {
        const disk = makeBlankFloppy(MNFS_TRACK_LAYOUT, 40, 1)!;
        createErrorOf(() => makeMnfsVolume(disk, {volumeId: new Uint8Array(7), time: TIME}));
        createErrorOf(() => makeMnfsVolume(disk, {volumeId: VOLUME_ID, time: TIME, inodeTablePairs: 1025}));
        createErrorOf(() => makeMnfsVolume(disk, {volumeId: VOLUME_ID, time: TIME, inodeTablePairs: 0}));
    });

    it("refuses a write-protected disk", () => {
        const disk = makeBlankFloppy(MNFS_TRACK_LAYOUT, 40, 1)!;
        disk.writeProtected = true;
        const before = Buffer.from(disk.binary);
        createErrorOf(() => makeMnfsVolume(disk, {volumeId: VOLUME_ID, time: TIME}));
        expect(Buffer.compare(before, disk.binary)).to.eql(0);
    });

    it("refuses a disk of single density", () => {
        const disk = makeBlankFloppy(TRSDOS_23_TRACK_LAYOUT, 40, 1)!;
        createErrorOf(() => makeMnfsVolume(disk, {volumeId: VOLUME_ID, time: TIME}));
    });

    it("accepts a free sector with a bad data CRC, and gives it good data", () => {
        // A block in the middle of the free clusters.
        const position = SectorPosition.make(30, 0, 4);
        const disk = setDmkConverterCrcMarker(makeBlankFloppy(MNFS_TRACK_LAYOUT, 40, 1)!, position, 0x0001);
        expect(new MnfsBlocks(disk).read(30*18 + 4).status).to.eql(MnfsBlockStatus.UNREADABLE);
        makeMnfsVolume(disk, {volumeId: VOLUME_ID, time: TIME});
        expectClean(disk);
        // The volume's own blocks aren't the free one, so it stays as it was.
        expect(new MnfsBlocks(disk).read(30*18 + 4).status).to.eql(MnfsBlockStatus.UNREADABLE);
    });

    it("writes over a bad block that the volume uses", () => {
        // Block 5 is the first inode block.
        const position = SectorPosition.make(0, 0, 5);
        const disk = setDmkConverterCrcMarker(makeBlankFloppy(MNFS_TRACK_LAYOUT, 40, 1)!, position, 0x0001);
        makeMnfsVolume(disk, {volumeId: VOLUME_ID, time: TIME});
        expect(new MnfsBlocks(disk).read(5).status).to.eql(MnfsBlockStatus.GOOD);
        expectClean(disk);
    });
});

describe("MNFS volume IDs", () => {
    it("makes 8 random bytes that aren't all zero", () => {
        const a = newMnfsVolumeId();
        const b = newMnfsVolumeId();
        expect(a.length).to.eql(8);
        expect(a.some(byte => byte !== 0)).to.eql(true);
        expect(b.some(byte => byte !== 0)).to.eql(true);
        expect(Buffer.compare(a, b)).not.to.eql(0);
    });
});
