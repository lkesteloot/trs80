import {describe, expect, it} from "vitest";
import {Density, SectorData, SectorPosition} from "./FloppyDisk.js";
import {decodeHdvHardDisk, HdvHardDisk} from "./HdvHardDisk.js";
import {findHardDiskPartitions, findLdosPartitions} from "./LdosHardDisk.js";
import {findNewdos80Partitions} from "./Newdos80HardDisk.js";
import {
    makeDefaultNewdos80TestHeads, makeNewdos80TestContents, makeNewdos80TestHardDiskBinary,
    makeNewdos80TestRunsBinary, newdos80TestRunSector, newdos80TestSector,
} from "./Newdos80TestHardDisk.js";
import {readPdriveHardDiskSlots} from "./Pdrive.js";
import {describeShortHardDisk} from "./ShortHardDisk.js";
import {checkTrsdos} from "./TrsdosCheck.js";
import {TrsdosGranuleMap} from "./TrsdosGranuleMap.js";
import {SectorOverlay} from "./SectorOverlay.js";
import {hashForFilename, type Trsdos} from "./Trsdos.js";
import {parseTrsdosFilename, type TrsdosFilename} from "./TrsdosFilename.js";
import {TrsdosRuleSet} from "./TrsdosRuleSet.js";
import {
    evaluateTrsdosWriteGate, TrsdosWriteAccess, TrsdosWriteBlockerKind, type TrsdosWriteGate,
} from "./TrsdosWriteGate.js";
import {decodeTrsdosOnOverlay, TrsdosWriter} from "./TrsdosWriter.js";

/**
 * Decode the HDV, which the tests make well-formed.
 */
function decodeHdv(binary: Uint8Array): HdvHardDisk {
    return decodeHdvHardDisk(binary)!;
}

describe("readPdriveHardDiskSlots", () => {
    it("reads the hard disk slots and skips the floppy ones", () => {
        const disk = decodeHdv(makeNewdos80TestHardDiskBinary(makeDefaultNewdos80TestHeads()));
        const slots = readPdriveHardDiskSlots((cylinder, head, sector) => disk.readSector(cylinder, head, sector));
        expect(slots).to.eql([
            {slot: 1, head: 0, headCount: 1, cylinderCount: 40, firstSector: 0, sectorCount: 1280, sectorsPerGranule: 5, granulesPerLump: 8, lumpCount: 32, dirStartLump: 4},
            {slot: 2, head: 1, headCount: 1, cylinderCount: 40, firstSector: 0, sectorCount: 1280, sectorsPerGranule: 22, granulesPerLump: 8, lumpCount: 8, dirStartLump: 4},
            {slot: 3, head: 2, headCount: 1, cylinderCount: 40, firstSector: 0, sectorCount: 1280, sectorsPerGranule: 22, granulesPerLump: 8, lumpCount: 8, dirStartLump: 4},
        ]);
    });
});

describe("findNewdos80Partitions", () => {
    it("finds a partition per formatted head, with the granule size from its slot", () => {
        const disk = decodeHdv(makeNewdos80TestHardDiskBinary(makeDefaultNewdos80TestHeads()));
        const partitions = findHardDiskPartitions(disk);

        // Head 2 has a slot but was never formatted.
        expect(partitions.map(p => [p.partition.cylinderOffset, p.partition.headOffset,
            p.partition.cylinderCount, p.partition.headCount])).to.eql([[0, 0, 40, 1], [0, 1, 40, 1]]);
        expect(partitions.map(p => p.diskName)).to.eql(["SYSTEM", "DATA"]);
        expect(partitions.map(p => p.trsdos.sectorsPerGranule)).to.eql([5, 22]);
        expect(partitions.map(p => p.trsdos.granulesPerLump)).to.eql([8, 8]);
        // The directory lump is the boot sector's, not the slot's.
        expect(partitions.map(p => p.trsdos.dirLumpNumber)).to.eql([4, 1]);
        expect(partitions.map(p => p.trsdos.lumpTerm)).to.eql(["lump", "lump"]);
        expect(partitions.map(p => p.trsdos.dirSectorCount)).to.eql([33, 33]);
        expect(partitions.map(p => p.trsdos.granulesPerDir)).to.eql([7, 2]);
        expect(partitions.map(p => p.trsdos.dirSysConfirmsSize)).to.eql([true, true]);
        expect(partitions.map(p => p.trsdos.gatPassesStrictCheck)).to.eql([true, true]);

        const [system, data] = partitions;
        expect(system.trsdos.getDirEntries(true).map(entry => entry.getFilename("/")))
            .to.eql(["BOOT/SYS", "DIR/SYS", "HELLO/TXT"]);
        const hello = system.trsdos.getDirEntries(false)[0];
        expect(new TextDecoder().decode(system.trsdos.readFile(hello))).to.equal("HELLO WORLD");

        // This file's entry is in the directory's last sector, and its granules start partway
        // through a track and run across several.
        const big = data.trsdos.getDirEntries(false)[0];
        expect(big.getFilename("/")).to.equal("BIG/DAT");
        expect(data.trsdos.readFile(big)).to.eql(makeNewdos80TestContents(30*256 + 17));
    });

    it("isn't found by the LDOS partition finder", () => {
        const disk = decodeHdv(makeNewdos80TestHardDiskBinary(makeDefaultNewdos80TestHeads()));
        expect(findLdosPartitions(disk)).to.eql([]);
        expect(findNewdos80Partitions(disk).length).to.equal(2);
    });

    it("finds nothing without a hard disk slot", () => {
        const binary = makeNewdos80TestHardDiskBinary(makeDefaultNewdos80TestHeads());
        // Make the slots floppies' by clearing the hard disk bit.
        const table = newdos80TestSector(binary, 0, 2);
        for (let slot = 0; slot < 10; slot++) {
            table[slot*16 + 13] &= ~0x40;
        }
        expect(findHardDiskPartitions(decodeHdv(binary))).to.eql([]);
    });

    it("rejects a slot whose lump count disagrees with the head's size", () => {
        const binary = makeNewdos80TestHardDiskBinary(makeDefaultNewdos80TestHeads());
        newdos80TestSector(binary, 0, 2)[2*16 + 1] = 9;
        expect(findHardDiskPartitions(decodeHdv(binary)).map(p => p.partition.headOffset)).to.eql([0]);
    });

    it("counts a partial last lump, whose missing granules the GAT marks used", () => {
        const disk = decodeHdv(makeNewdos80TestHardDiskBinary(makeDefaultNewdos80TestHeads()));
        const data = findHardDiskPartitions(disk)[1].trsdos;

        // 1,280 sectors: seven lumps of 176, then two granules of 22 and four sectors over.
        expect(data.lumpCount).to.equal(8);
        expect(data.granuleCount).to.equal(58);
        const map = TrsdosGranuleMap.make(data);
        if (typeof map === "string") {
            throw new Error(map);
        }
        expect(map.granules.filter(granule => granule.pastEnd).map(granule => granule.lump*8 + granule.granule))
            .to.eql([58, 59, 60, 61, 62, 63]);
        // BOOT/SYS, the directory's two and the file's two are used.
        expect(map.getFreeGranuleCount()).to.equal(58 - 5);
        expect(checkTrsdos(data).findings.map(finding => finding.kind)).to.eql([]);
    });
});

describe("NEWDOS/80 partitions that follow one another over every head", () => {
    it("reads their slots", () => {
        const disk = decodeHdv(makeNewdos80TestRunsBinary());
        const slots = readPdriveHardDiskSlots((cylinder, head, sector) => disk.readSector(cylinder, head, sector));
        expect(slots.map(slot => [slot.slot, slot.head, slot.headCount, slot.cylinderCount, slot.firstSector,
            slot.sectorCount])).to.eql([[0, 0, 3, 40, 0, 1280], [1, 0, 3, 40, 0, 1280], [2, 0, 3, 40, 1280, 1280]]);
    });

    it("finds them, one of them starting partway along a cylinder", () => {
        const disk = decodeHdv(makeNewdos80TestRunsBinary());
        const partitions = findHardDiskPartitions(disk);
        // Slot 0 is the same partition as slot 1.
        expect(partitions.map(p => p.diskName)).to.eql(["SYSTEM", "DATA"]);
        expect(partitions.map(p => p.partition.describeLocation())).to.eql([
            "cylinder 0, head 0 to cylinder 13, head 0", "cylinder 13, head 1 to cylinder 26, head 1"]);
        const [system, data] = partitions;
        expect(new TextDecoder().decode(system.trsdos.readFile(system.trsdos.getDirEntries(false)[0])))
            .to.equal("HELLO WORLD");
        expect(data.trsdos.readFile(data.trsdos.getDirEntries(false)[0]))
            .to.eql(makeNewdos80TestContents(30*256 + 17));
        expect(describeShortHardDisk(disk, partitions)).to.equal(undefined);
    });

    it("writes only to the partition's own sectors", () => {
        const binary = makeNewdos80TestRunsBinary();
        const disk = decodeHdv(binary);
        const before = disk.binary.slice();
        const {partition, trsdos} = findHardDiskPartitions(disk)[1];
        expect(evaluateTrsdosWriteGate(trsdos, TrsdosRuleSet.NEWDOS_80).access).to.equal(TrsdosWriteAccess.WRITABLE);
        const lastTrack = SectorPosition.make(39, 0, 31);
        partition.writeSector(lastTrack, new SectorData(new Uint8Array(256).fill(0x5A), lastTrack, Density.DOUBLE));
        const changed = Array.from({length: 3840}, (_, n) => n).filter(n =>
            newdos80TestRunSector(before, n).some((byte, i) => byte !== newdos80TestRunSector(disk.binary, n)[i]));
        expect(changed).to.eql([2559]);
    });

    it("isn't written if the partition was formatted to start somewhere else", () => {
        const binary = makeNewdos80TestRunsBinary();
        newdos80TestRunSector(binary, 1280 + 2)[0xB2] = 0x20;
        const gate = evaluateTrsdosWriteGate(findHardDiskPartitions(decodeHdv(binary))[1].trsdos, undefined);
        expect(gate.access).to.equal(TrsdosWriteAccess.READ_ONLY);
        expect(gate.blockers.map(blocker => blocker.message).join()).to.contain("start at sector 1312");
    });

    it("leaves out a slot that goes past its heads and cylinders, or is for another drive", () => {
        const pastEnd = makeNewdos80TestRunsBinary();
        newdos80TestRunSector(pastEnd, 2).set([0x20, 0x0A], 0xB2 + 2*3);
        expect(findHardDiskPartitions(decodeHdv(pastEnd)).map(p => p.diskName)).to.eql(["SYSTEM"]);

        const otherDrive = makeNewdos80TestRunsBinary();
        newdos80TestRunSector(otherDrive, 2)[2*16 + 6] |= 0x40;
        expect(findHardDiskPartitions(decodeHdv(otherDrive)).map(p => p.diskName)).to.eql(["SYSTEM"]);
    });
});

describe("evaluateTrsdosWriteGate on a NEWDOS/80 hard disk partition", () => {
    /**
     * The write gate of the test disk's head 1, whose directory is in lump 1, after a change to the image.
     *
     * @param change changes the image, given a function that gets one of the head's sectors.
     */
    function gateAfter(change: (sector: (n: number) => Uint8Array) => void,
                       ruleSet: TrsdosRuleSet | undefined = undefined): TrsdosWriteGate {

        const binary = makeNewdos80TestHardDiskBinary(makeDefaultNewdos80TestHeads());
        change(n => newdos80TestSector(binary, 1, n));
        return evaluateTrsdosWriteGate(findHardDiskPartitions(decodeHdv(binary))[1].trsdos, ruleSet);
    }

    /**
     * Expect one blocker that can't be forced, whose message contains some text.
     */
    function expectRefusal(gate: TrsdosWriteGate, text: string): void {
        expect(gate.access).to.equal(TrsdosWriteAccess.READ_ONLY);
        const blockers = gate.blockers.filter(b => b.kind === TrsdosWriteBlockerKind.UNSUPPORTED_LAYOUT);
        expect(blockers.map(b => b.forceable)).to.eql([false]);
        expect(blockers[0].message).to.contain(text);
    }

    it("lets every partition be written, by NEWDOS/80's rules", () => {
        const disk = decodeHdv(makeNewdos80TestHardDiskBinary(makeDefaultNewdos80TestHeads()));
        for (const {trsdos} of findHardDiskPartitions(disk)) {
            const gate = evaluateTrsdosWriteGate(trsdos, TrsdosRuleSet.NEWDOS_80);
            expect(gate.blockers).to.eql([]);
            expect(gate.access).to.equal(TrsdosWriteAccess.WRITABLE);
        }
    });

    it("refuses another DOS's rules", () => {
        expectRefusal(gateAfter(() => {}, TrsdosRuleSet.LDOS_5), "only under NEWDOS/80's rules");
    });

    it("refuses a GAT that isn't version 2's", () => {
        expectRefusal(gateAfter(sector => { sector(176)[0xCB] = 0x80; }, TrsdosRuleSet.NEWDOS_80), "byte 0xCB is 0x80");
    });

    it("refuses a GAT that doesn't end where the partition does", () => {
        // A lump past the last, and a granule past the end of the partial last lump.
        const text = "GAT doesn't end where the PDRIVE table says";
        expectRefusal(gateAfter(sector => { sector(176)[8] = 0x00; }, TrsdosRuleSet.NEWDOS_80), text);
        expectRefusal(gateAfter(sector => { sector(176)[7] &= ~0x04; }, TrsdosRuleSet.NEWDOS_80), text);
    });

    it("refuses a partition that was formatted with other sizes than the table's", () => {
        expectRefusal(gateAfter(sector => { sector(2)[3] = 18; }, TrsdosRuleSet.NEWDOS_80),
            "formatted with 18 sectors per granule, but the disk's PDRIVE table says 22");
        // Without a slot of its own there's nothing to compare.
        expect(gateAfter(sector => { sector(2).fill(0); }, TrsdosRuleSet.NEWDOS_80).access)
            .to.equal(TrsdosWriteAccess.WRITABLE);
    });
});

describe("TrsdosWriter on a NEWDOS/80 hard disk partition", () => {
    /**
     * Change one partition of a disk, and decode the disk again.
     *
     * @param disk the disk, which is changed.
     * @param index the partition's index.
     * @param change makes the changes.
     * @return the partition's file system, decoded from the changed disk's bytes.
     */
    function write(disk: HdvHardDisk, index: number, change: (writer: TrsdosWriter) => void): Trsdos {
        const {partition, trsdos} = findHardDiskPartitions(disk)[index];
        const overlay = new SectorOverlay(partition);
        const writer = new TrsdosWriter(decodeTrsdosOnOverlay(overlay, trsdos)!, TrsdosRuleSet.NEWDOS_80);
        change(writer);
        writer.flush();
        overlay.commit();
        return findHardDiskPartitions(decodeHdv(disk.binary))[index].trsdos;
    }

    /**
     * Parse a filename that the test knows is good.
     */
    function name(text: string): TrsdosFilename {
        const filename = parseTrsdosFilename(text);
        if (typeof filename === "string") {
            throw new Error(filename);
        }
        return filename;
    }

    /**
     * The number of free granules.
     */
    function freeGranules(trsdos: Trsdos): number {
        const map = TrsdosGranuleMap.make(trsdos);
        if (typeof map === "string") {
            throw new Error(map);
        }
        return map.getFreeGranuleCount();
    }

    it("adds, renames, and deletes files, and touches only that head", () => {
        const disk = decodeHdv(makeNewdos80TestHardDiskBinary(makeDefaultNewdos80TestHeads()));
        const before = new Uint8Array(disk.binary);
        // Three granules of 22 sectors.
        const contents = makeNewdos80TestContents(50*256 + 3);

        const trsdos = write(disk, 1, writer => {
            writer.addFile(name("NEW/DAT"), contents);
            writer.renameFile(writer.findFile("BIG/DAT")!, name("LARGE/DAT"));
        });
        expect(trsdos.getDirEntries(false).map(entry => entry.getFilename("/")).sort()).to.eql(["LARGE/DAT", "NEW/DAT"]);
        expect(trsdos.readFile(trsdos.findFile("NEW/DAT")!)).to.eql(contents);
        expect(trsdos.readFile(trsdos.findFile("LARGE/DAT")!)).to.eql(makeNewdos80TestContents(30*256 + 17));
        expect(checkTrsdos(trsdos).findings).to.eql([]);
        expect(freeGranules(trsdos)).to.equal(58 - 5 - 3);

        // The other heads' sectors are as they were, and so is this head's boot sector and slot.
        const headSectorCount = 40*32;
        for (const head of [0, 2]) {
            for (let n = 0; n < headSectorCount; n++) {
                expect(newdos80TestSector(disk.binary, head, n)).to.eql(newdos80TestSector(before, head, n));
            }
        }
        for (const n of [0, 1, 2]) {
            expect(newdos80TestSector(disk.binary, 1, n)).to.eql(newdos80TestSector(before, 1, n));
        }

        // Deleting it all leaves only the system files' granules, and the ones past the end marked used.
        const empty = write(disk, 1, writer => {
            writer.deleteFile(writer.findFile("NEW/DAT")!);
            writer.deleteFile(writer.findFile("LARGE/DAT")!);
        });
        expect(freeGranules(empty)).to.equal(58 - 3);
        expect(newdos80TestSector(disk.binary, 1, 176)[7]).to.equal(0xFC);
        expect(checkTrsdos(empty).findings).to.eql([]);
    });

    it("puts a file's extended entries beside its primary entry, and in other sectors when that one is full", () => {
        const disk = decodeHdv(makeNewdos80TestHardDiskBinary(makeDefaultNewdos80TestHeads()));
        const hashSector = hashForFilename("FRAG    DAT") & 0x1F;
        // One-granule files, every other one then deleted, make a file of ten granules need ten extents.
        const granuleSize = 5*256;
        const contents = makeNewdos80TestContents(10*granuleSize - 9);
        write(disk, 0, writer => {
            for (let i = 0; i < 20; i++) {
                writer.addFile(name("H" + i), makeNewdos80TestContents(granuleSize));
            }
        });
        const free = freeGranules(findHardDiskPartitions(disk)[0].trsdos);
        write(disk, 0, writer => {
            for (let left = free, i = 0; left > 0; left -= 100, i++) {
                writer.addFile(name("FILL" + i), new Uint8Array(Math.min(left, 100)*granuleSize));
            }
            for (let i = 0; i < 20; i += 2) {
                writer.deleteFile(writer.findFile("H" + i)!);
            }
        });

        /**
         * The directory sectors of FRAG/DAT's entries, in the order of its chain, once it's checked.
         */
        const entrySectors = (trsdos: Trsdos): number[] => {
            const file = trsdos.findFile("FRAG/DAT")!;
            expect([...trsdos.getFileExtents(file)].length).to.equal(10);
            expect(trsdos.readFile(file)).to.eql(contents);
            expect(checkTrsdos(trsdos).findings).to.eql([]);
            return trsdos.getDirectory().slots
                .filter(slot => slot.dirEntry.isExtendedEntry() || slot.dirEntry === file ||
                    slot.dirEntry.getFilename("/") === "FRAG/DAT")
                .map(slot => slot.hitIndex & 0x1F);
        };

        expect(entrySectors(write(disk, 0, writer => writer.addFile(name("FRAG/DAT"), contents))))
            .to.eql([hashSector, hashSector, hashSector]);

        // Fill that sector but for one entry, with empty files whose hashes pick it.
        const spilled = write(disk, 0, writer => {
            writer.deleteFile(writer.findFile("FRAG/DAT")!);
            const used = findHardDiskPartitions(disk)[0].trsdos.getDirEntries(true)
                .filter(entry => (hashForFilename(entry.rawFilename) & 0x1F) === hashSector &&
                    entry.getFilename("/") !== "FRAG/DAT").length;
            for (let i = 0, added = used; added < 7; i++) {
                if ((hashForFilename(("Z" + i).padEnd(11)) & 0x1F) === hashSector) {
                    writer.addFile(name("Z" + i), new Uint8Array(0));
                    added++;
                }
            }
            writer.addFile(name("FRAG/DAT"), contents);
        });
        const sectors = entrySectors(spilled);
        expect(sectors.length).to.equal(3);
        expect(sectors.filter(sector => sector === hashSector).length).to.equal(1);
    });

    it("fills the partition to its last whole granule and no further", () => {
        const disk = decodeHdv(makeNewdos80TestHardDiskBinary(makeDefaultNewdos80TestHeads()));
        const free = freeGranules(findHardDiskPartitions(disk)[1].trsdos);
        const contents = makeNewdos80TestContents(free*22*256);

        const overlay = new SectorOverlay(findHardDiskPartitions(disk)[1].partition);
        const tooBig = new TrsdosWriter(decodeTrsdosOnOverlay(overlay, findHardDiskPartitions(disk)[1].trsdos)!,
            TrsdosRuleSet.NEWDOS_80);
        expect(() => tooBig.addFile(name("FULL/DAT"), makeNewdos80TestContents(free*22*256 + 1))).to.throw();

        const trsdos = write(disk, 1, writer => writer.addFile(name("FULL/DAT"), contents));
        expect(freeGranules(trsdos)).to.equal(0);
        expect(trsdos.readFile(trsdos.findFile("FULL/DAT")!)).to.eql(contents);
        expect(checkTrsdos(trsdos).findings).to.eql([]);
    });

    it("fills the directory without using the entries of a sector that isn't there", () => {
        const disk = decodeHdv(makeNewdos80TestHardDiskBinary(makeDefaultNewdos80TestHeads()));
        const fileCount = 31*8 - 3;
        const trsdos = write(disk, 1, writer => {
            // Empty files, so that the directory fills before the disk does.
            for (let i = 0; i < fileCount; i++) {
                writer.addFile(name("F" + i), new Uint8Array(0));
            }
            expect(() => writer.addFile(name("ONEMORE"), new Uint8Array(0))).to.throw("full");
        });
        expect(trsdos.getDirEntries(false).length).to.equal(fileCount + 1);
        const hit = newdos80TestSector(disk.binary, 1, 177);
        // The directory's size, and the HIT bytes of entries that would be in a 32nd sector.
        expect([0x1F, 0x3F, 0x5F, 0x7F, 0x9F, 0xBF, 0xDF, 0xFF].map(dec => hit[dec])).to.eql([23, 0, 0, 0, 0, 0, 0, 0]);
        expect(checkTrsdos(trsdos).findings).to.eql([]);
    });
});
