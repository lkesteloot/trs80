import {describe, expect, it} from "vitest";
import {decodeHdvHardDisk, HdvHardDisk} from "./HdvHardDisk.js";
import {findLdosPartitions, makeDirectoryNames} from "./LdosHardDisk.js";
import {evaluateTrsdosWriteGate, TrsdosWriteAccess, TrsdosWriteBlockerKind} from "./TrsdosWriteGate.js";
import {
    ldosTestSector, makeBlankTestHdv, type ResolvedLdosTestPartition, resolveLdosTestPartition,
    writeLdosTestPartition,
} from "./LdosTestHardDisk.js";

/**
 * Describes a partition to write into an HDV, with every field filled in.
 */
type PartitionSpec = ResolvedLdosTestPartition;

const DEFAULT_SPEC: PartitionSpec = resolveLdosTestPartition({});

/**
 * Make an HDV of 0xE5 filler with the given geometry. The caller fills in the partitions.
 */
function makeBlankHdv(cylinderCount: number, headCount: number): Uint8Array {
    return makeBlankTestHdv(cylinderCount, headCount);
}

/**
 * The bytes of a sector of the partition, in the HDV.
 */
function logicalSector(binary: Uint8Array, diskHeads: number, spec: PartitionSpec, cylinder: number,
                       sector: number): Uint8Array {

    return ldosTestSector(binary, diskHeads, spec, cylinder, sector);
}

/**
 * Write an LDOS partition into the HDV, with BOOT/SYS, DIR/SYS and the file HELLO/TXT, whose text
 * is given.
 */
function writePartition(binary: Uint8Array, diskHeads: number, spec: PartitionSpec, fileText = "HELLO WORLD"): void {
    writeLdosTestPartition(binary, diskHeads, {
        ...spec,
        files: [{name: "HELLO/TXT", contents: new TextEncoder().encode(fileText)}],
    });
}

/**
 * Decode the HDV, which the tests make well-formed.
 */
function decodeHdv(binary: Uint8Array): HdvHardDisk {
    return decodeHdvHardDisk(binary)!;
}

/**
 * A partition of one head and 40 cylinders with the granules that Tandy's TRSDOS 6.2 formatter gives it: two of 16
 * sectors per cylinder.
 */
function tandyHeadSpec(head: number, name: string): PartitionSpec {
    return {...DEFAULT_SPEC, headOffset: head, headCount: 1, dirCylinder: 10, granulesPerCylinder: 2, version: 0x62,
        name};
}

/**
 * Find the partitions of the image, and describe each by its name, first head, number of heads, whether that number
 * is certain, and whether the write gate allows writing.
 */
function describePartitions(binary: Uint8Array): [string, number, number, boolean, boolean][] {
    return findLdosPartitions(decodeHdv(binary)).map(({diskName, partition, trsdos}) => [
        diskName, partition.headOffset, partition.headCount, partition.headCountCertain,
        evaluateTrsdosWriteGate(trsdos).access === TrsdosWriteAccess.WRITABLE,
    ]);
}

describe("makeDirectoryNames", () => {
    it("keeps unique names as they are", () => {
        expect(makeDirectoryNames(["HARDA", "HARDB", "LDOS-513", "VOL_1"]))
            .to.eql(["HARDA", "HARDB", "LDOS-513", "VOL_1"]);
    });

    it("adds a suffix to a name that's already taken, ignoring case", () => {
        expect(makeDirectoryNames(["HARDA", "HARDA", "hardA", "HARDB"]))
            .to.eql(["HARDA", "HARDA-2", "hardA-3", "HARDB"]);
    });

    it("skips a suffix that another partition's name already has", () => {
        expect(makeDirectoryNames(["HARDA", "HARDA-2", "HARDA"])).to.eql(["HARDA", "HARDA-2", "HARDA-3"]);
    });

    it("replaces characters that aren't safe in a directory name", () => {
        expect(makeDirectoryNames(["MY DISK", "A/B", "V.1"])).to.eql(["MY_DISK", "A_B", "V_1"]);
    });

    it("names a partition PART when its name has no letter or digit", () => {
        expect(makeDirectoryNames(["", "...", "PART", ""])).to.eql(["PART", "PART-2", "PART-3", "PART-4"]);
    });
});

describe("findLdosPartitions", () => {
    it("finds partitions split by cylinder, with and without a media data block", () => {
        const binary = makeBlankHdv(80, 2);
        const first: PartitionSpec = {...DEFAULT_SPEC, name: "FIRST"};
        const second: PartitionSpec = {...DEFAULT_SPEC, name: "SECOND", cylinderOffset: 40, mediaData: false};
        writePartition(binary, 2, first);
        writePartition(binary, 2, second, "SECOND FILE");

        const partitions = findLdosPartitions(decodeHdv(binary));
        expect(partitions.length).to.equal(2);

        const [p1, p2] = partitions;
        expect([p1.partition.cylinderOffset, p1.partition.headOffset, p1.partition.cylinderCount,
            p1.partition.headCount]).to.eql([0, 0, 40, 2]);
        expect([p2.partition.cylinderOffset, p2.partition.headOffset, p2.partition.cylinderCount,
            p2.partition.headCount]).to.eql([40, 0, 40, 2]);
        expect(p1.trsdos.nameAndVersion).to.equal("LS-DOS 6.3");
        expect(p1.trsdos.dirLumpNumber).to.equal(20);
        expect(p1.trsdos.granulesPerLump).to.equal(8);
        expect(p1.trsdos.sectorsPerGranule).to.equal(8);

        const gatInfo = p2.trsdos.getGatInfo();
        expect(typeof gatInfo === "string" ? gatInfo : gatInfo.name).to.equal("SECOND");
        expect(p2.diskName).to.equal("SECOND");
        expect(p2.directoryName).to.equal("SECOND");

        for (const [partition, text] of [[p1, "HELLO WORLD"], [p2, "SECOND FILE"]] as const) {
            const entries = partition.trsdos.getDirEntries(false);
            expect(entries.map(entry => entry.getFilename("/"))).to.eql(["HELLO/TXT"]);
            expect(new TextDecoder().decode(partition.trsdos.readFile(entries[0]))).to.equal(text);
            expect(partition.trsdos.getDirEntries(true).map(entry => entry.getFilename("/")))
                .to.eql(["BOOT/SYS", "HELLO/TXT", "DIR/SYS"]);
        }
    });

    it("finds partitions split by head", () => {
        const binary = makeBlankHdv(40, 3);
        const specs = [0, 1, 2].map((head): PartitionSpec => ({
            ...DEFAULT_SPEC, headOffset: head, headCount: 1, cylinderCount: 40, dirCylinder: 10,
            name: "HEAD" + head,
        }));
        specs.forEach((spec, head) => writePartition(binary, 3, spec, "FILE " + head));

        const partitions = findLdosPartitions(decodeHdv(binary));
        expect(partitions.map(p => p.partition.headOffset)).to.eql([0, 1, 2]);
        expect(partitions.map(p => p.trsdos.sectorsPerGranule)).to.eql([4, 4, 4]);
        for (const [i, partition] of partitions.entries()) {
            const entries = partition.trsdos.getDirEntries(false);
            expect(new TextDecoder().decode(partition.trsdos.readFile(entries[0]))).to.equal("FILE " + i);
        }
    });

    it("finds nothing on a disk of filler", () => {
        expect(findLdosPartitions(decodeHdv(makeBlankHdv(40, 2)))).to.eql([]);
    });

    it("finds nothing without a GAT at the directory cylinder", () => {
        const binary = makeBlankHdv(80, 2);
        writePartition(binary, 2, DEFAULT_SPEC);
        // Point the boot sector at a cylinder with filler.
        logicalSector(binary, 2, DEFAULT_SPEC, 0, 0)[2] = 30;
        expect(findLdosPartitions(decodeHdv(binary))).to.eql([]);
    });

    it("requires a known DOS when there's no media data block", () => {
        const binary = makeBlankHdv(80, 2);
        // A NEWDOS/80 version byte.
        writePartition(binary, 2, {...DEFAULT_SPEC, mediaData: false, version: 0x82});
        expect(findLdosPartitions(decodeHdv(binary))).to.eql([]);
    });

    it("reads DOSPLUS 3 partitions, with eight granules per cylinder", () => {
        const binary = makeBlankHdv(80, 2);
        const spec: PartitionSpec = {...DEFAULT_SPEC, mediaData: false, version: 0x35};
        writePartition(binary, 2, spec);
        // DOSPLUS's system partition's boot sector starts F3 FE. Its directory cylinder can have the high bit set.
        logicalSector(binary, 2, spec, 0, 0).set([0xF3, 0xFE, spec.dirCylinder | 0x80]);

        const partitions = findLdosPartitions(decodeHdv(binary));
        expect(partitions.length).to.equal(1);
        const {trsdos} = partitions[0];
        expect(trsdos.nameAndVersion).to.equal("DOSPLUS 3.5");
        expect(trsdos.granulesPerLump).to.equal(8);
        expect(trsdos.sectorsPerGranule).to.equal(8);
        // The GAT, the HIT, and 32 entry sectors take five granules of eight sectors.
        expect(trsdos.granulesPerDir).to.equal(5);
        const entries = trsdos.getDirEntries(false);
        expect(new TextDecoder().decode(trsdos.readFile(entries[0]))).to.equal("HELLO WORLD");
    });

    it("gets a DOSPLUS 3 partition's heads from the size of BOOT/SYS", () => {
        // Two partitions beside each other on a 5-head disk, with one and three heads.
        const binary = makeBlankHdv(40, 5);
        const spec: PartitionSpec = {...DEFAULT_SPEC, mediaData: false, version: 0x35};
        writePartition(binary, 5, {...spec, headCount: 1, name: "ONE"}, "FILE ONE");
        writePartition(binary, 5, {...spec, headOffset: 1, headCount: 3, name: "THREE"}, "FILE THREE");

        const partitions = findLdosPartitions(decodeHdv(binary));
        expect(partitions.map(p => [p.diskName, p.partition.headOffset, p.partition.headCount,
            p.trsdos.sectorsPerGranule, p.trsdos.granulesPerDir]))
            .to.eql([["ONE", 0, 1, 4, 8], ["THREE", 1, 3, 12, 3]]);
        expect(partitions.map(p =>
            new TextDecoder().decode(p.trsdos.readFile(p.trsdos.getDirEntries(false)[0])))).to.eql(["FILE ONE", "FILE THREE"]);
    });

    it("gives a DOSPLUS 3 partition the rest of the disk's heads when BOOT/SYS has another size", () => {
        const binary = makeBlankHdv(40, 2);
        const spec: PartitionSpec = {...DEFAULT_SPEC, mediaData: false, version: 0x35};
        writePartition(binary, 2, spec);
        // BOOT/SYS's sector count.
        logicalSector(binary, 2, spec, spec.dirCylinder, 2)[20] = 7;
        const partitions = findLdosPartitions(decodeHdv(binary));
        expect(partitions.map(p => [p.partition.headCount, p.trsdos.sectorsPerGranule])).to.eql([[2, 8]]);
        // That's a guess, so nothing may erase the partition.
        expect(partitions[0].partition.headCountCertain).to.equal(false);
    });

    it("skips a partition whose cylinders are doubled", () => {
        const binary = makeBlankHdv(80, 2);
        writePartition(binary, 2, DEFAULT_SPEC);
        // Set DBLBIT in FLAG2 of the media data block.
        logicalSector(binary, 2, DEFAULT_SPEC, DEFAULT_SPEC.dirCylinder, 0)[0xFA] |= 0x20;
        expect(findLdosPartitions(decodeHdv(binary))).to.eql([]);
    });

    it("skips a media data block that disagrees with the partition's position", () => {
        const binary = makeBlankHdv(80, 2);
        writePartition(binary, 2, DEFAULT_SPEC);
        logicalSector(binary, 2, DEFAULT_SPEC, DEFAULT_SPEC.dirCylinder, 0)[0xFB] = 7;
        expect(findLdosPartitions(decodeHdv(binary))).to.eql([]);
    });

    it("skips a partition that overlaps an earlier one", () => {
        const binary = makeBlankHdv(80, 2);
        writePartition(binary, 2, DEFAULT_SPEC);
        // A second partition at cylinder 10, which the first one covers.
        writePartition(binary, 2, {...DEFAULT_SPEC, cylinderOffset: 10, dirCylinder: 5, name: "INSIDE"});
        const partitions = findLdosPartitions(decodeHdv(binary));
        expect(partitions.length).to.equal(1);
        expect(partitions[0].partition.cylinderOffset).to.equal(0);
    });

    it("takes the heads from another driver's media data block, whose position is garbage", () => {
        // The partition on head 2 has neighbors on both sides, and heads 4 to 7 are free.
        const binary = makeBlankHdv(40, 8);
        const neighbor: PartitionSpec = {...DEFAULT_SPEC, headCount: 1, dirCylinder: 10};
        writePartition(binary, 8, {...neighbor, headOffset: 1, name: "BEFORE"});
        writePartition(binary, 8, {...tandyHeadSpec(2, "TANDY"), mediaDataLetters: "LSI"}, "TANDY FILE");
        writePartition(binary, 8, {...neighbor, headOffset: 3, name: "AFTER"}, "AFTER FILE");

        expect(describePartitions(binary)).to.eql([
            ["BEFORE", 1, 1, true, true], ["TANDY", 2, 1, true, true], ["AFTER", 3, 1, true, true],
        ]);
        const {trsdos} = findLdosPartitions(decodeHdv(binary))[1];
        expect(trsdos.sectorsPerGranule).to.equal(16);
        expect(new TextDecoder().decode(trsdos.readFile(trsdos.getDirEntries(false)[0]))).to.equal("TANDY FILE");
    });

    it("takes several heads from another driver's media data block", () => {
        // Nothing else would show that this isn't four heads.
        const binary = makeBlankHdv(40, 4);
        writePartition(binary, 4, {...DEFAULT_SPEC, granulesPerCylinder: 4, mediaDataLetters: "LSI"});
        expect(describePartitions(binary)).to.eql([["TESTPART", 0, 2, true, true]]);
    });

    it("ignores another driver's media data block that disagrees with the GAT", () => {
        const binary = makeBlankHdv(40, 8);
        const spec: PartitionSpec = {...tandyHeadSpec(2, "TANDY"), mediaDataLetters: "LSI"};
        writePartition(binary, 8, spec);
        // Six heads, with granules that would have to be 96 sectors. DIR/SYS still says one head.
        logicalSector(binary, 8, spec, spec.dirCylinder, 0)[0xFD] = (5 << 5) | 31;
        expect(describePartitions(binary)).to.eql([["TANDY", 2, 1, true, true]]);
    });

    it("knows a partition of one head by the size of DIR/SYS", () => {
        const binary = makeBlankHdv(40, 8);
        writePartition(binary, 8, {...tandyHeadSpec(2, "ALONE"), granulesPerCylinder: 8, mediaData: false});
        expect(describePartitions(binary)).to.eql([["ALONE", 2, 1, true, true]]);
    });

    it("ends a partition where one on a later head starts", () => {
        // With 8 granules, DIR/SYS's size only says that there's more than one head.
        const binary = makeBlankHdv(40, 4);
        writePartition(binary, 4, {...DEFAULT_SPEC, mediaData: false, name: "LOW"}, "LOW FILE");
        writePartition(binary, 4, {...DEFAULT_SPEC, headOffset: 2, mediaData: false, name: "HIGH"}, "HIGH FILE");
        expect(describePartitions(binary)).to.eql([["LOW", 0, 2, true, true], ["HIGH", 2, 2, true, true]]);
    });

    it("doesn't take a stray boot sector on a later head for a partition", () => {
        const binary = makeBlankHdv(40, 2);
        writePartition(binary, 2, {...DEFAULT_SPEC, mediaData: false});
        // Sector 32 of a cylinder is the first of head 1. There's no GAT where this one points.
        logicalSector(binary, 2, DEFAULT_SPEC, 30, 32).set([0x00, 0xFE, 5]);
        expect(describePartitions(binary)).to.eql([["TESTPART", 0, 2, true, true]]);
    });

    it("rules out heads whose granules are too small for the files", () => {
        // Each file fills its two granules of 32 sectors, so only the full eight heads fit.
        const binary = makeBlankHdv(40, 8);
        const files = ["ONE/DAT", "TWO/DAT"].map(name => ({name, contents: new Uint8Array(64*256)}));
        writeLdosTestPartition(binary, 8, {...DEFAULT_SPEC, headCount: 8, mediaData: false, files});
        expect(describePartitions(binary)).to.eql([["TESTPART", 0, 8, true, true]]);
    });

    it("doesn't let one file that's too big for its granules settle the heads", () => {
        const binary = makeBlankHdv(40, 8);
        const files = [{name: "ONE/DAT", contents: new Uint8Array(64*256)}];
        writeLdosTestPartition(binary, 8, {...DEFAULT_SPEC, headCount: 8, mediaData: false, files});
        expect(describePartitions(binary)).to.eql([["TESTPART", 0, 8, false, false]]);
    });

    it("refuses to write a partition whose heads nothing settles, which can't be forced", () => {
        // Two heads, but it could be up to four.
        const binary = makeBlankHdv(40, 4);
        writePartition(binary, 4, {...DEFAULT_SPEC, mediaData: false});
        expect(describePartitions(binary)).to.eql([["TESTPART", 0, 4, false, false]]);

        const gate = evaluateTrsdosWriteGate(findLdosPartitions(decodeHdv(binary))[0].trsdos);
        expect(gate.access).to.equal(TrsdosWriteAccess.READ_ONLY);
        expect(gate.blockers.map(b => [b.kind, b.forceable])).to.eql([[TrsdosWriteBlockerKind.UNSUPPORTED_LAYOUT, false]]);
        expect(gate.blockers[0].message).to.contain("how many heads");
    });
});
