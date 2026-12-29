import {describe, expect, it} from "vitest";
import {decodeHdvHardDisk, HdvHardDisk} from "./HdvHardDisk.js";
import {findHardDiskPartitions, findLdosPartitions} from "./LdosHardDisk.js";
import {findMultidosPartitions} from "./MultidosHardDisk.js";
import {
    makeDefaultMultidosTestPartitions, makeMultidosTestContents, makeMultidosTestHardDiskBinary, multidosTestSector,
} from "./MultidosTestHardDisk.js";
import {TRSDOS_BLANK_PASSWORD_HASH, TrsdosDateForm} from "./Trsdos.js";
import {checkTrsdos} from "./TrsdosCheck.js";
import {TrsdosGranuleMap} from "./TrsdosGranuleMap.js";
import {multidos4ReservedDecs} from "./TrsdosMultidos.js";
import {TrsdosRuleSet} from "./TrsdosRuleSet.js";
import {evaluateTrsdosWriteGate, TrsdosWriteAccess} from "./TrsdosWriteGate.js";

/**
 * Decode the HDV, which the tests make well-formed.
 */
function decodeHdv(binary: Uint8Array): HdvHardDisk {
    return decodeHdvHardDisk(binary)!;
}

describe("findMultidosPartitions", () => {
    it("finds each partition, with the layout from its GAT", () => {
        const disk = decodeHdv(makeMultidosTestHardDiskBinary(makeDefaultMultidosTestPartitions()));
        const partitions = findHardDiskPartitions(disk);

        expect(partitions.map(p => [p.partition.cylinderOffset, p.partition.headOffset,
            p.partition.cylinderCount, p.partition.headCount])).to.eql([[0, 0, 100, 2], [100, 0, 204, 2]]);
        expect(partitions.map(p => p.diskName)).to.eql(["MULTIDOS", "* DATA *"]);
        // Nothing on the partitions names a DOS, so they're taken to be MultiDOS's or Esoteric's.
        expect(partitions.map(p => p.trsdos.nameAndVersion)).to.eql(["MultiDOS or Esoteric", "MultiDOS or Esoteric"]);
        expect(partitions.map(p => p.trsdos.multidosPartition)).to.eql([true, true]);
        expect(partitions.map(p => p.trsdos.sectorsPerGranule)).to.eql([16, 8]);
        expect(partitions.map(p => p.trsdos.granulesPerLump)).to.eql([4, 8]);
        // The second directory cylinder is past 127, which the LDOS finder would mask off.
        expect(partitions.map(p => p.trsdos.dirLumpNumber)).to.eql([50, 203]);
        expect(partitions.map(p => p.trsdos.lumpTerm)).to.eql(["cylinder", "cylinder"]);
        // The directory is the granules that 34 sectors need, not the whole cylinder.
        expect(partitions.map(p => p.trsdos.granulesPerDir)).to.eql([3, 5]);
        expect(partitions.map(p => p.trsdos.dirSysConfirmsSize)).to.eql([true, true]);

        const [system, data] = partitions;
        expect(system.trsdos.getDirEntries(true).map(entry => entry.getFilename("/")))
            .to.eql(["BOOT/SYS", "DIR/SYS", "HELLO/TXT"]);
        // This file is in the directory's cylinder, past the directory, as MultiDOS puts some of its own.
        const hello = system.trsdos.getDirEntries(false)[0];
        expect(new TextDecoder().decode(system.trsdos.readFile(hello))).to.equal("HELLO FROM MULTIDOS");

        // This one runs from one cylinder into the next.
        const big = data.trsdos.getDirEntries(false)[0];
        expect(big.getFilename("/")).to.equal("BIG/DAT");
        expect(data.trsdos.readFile(big)).to.eql(makeMultidosTestContents(30*256 + 17));
    });

    it("reads dates in the form of MultiDOS 4.01 and later, even on a partition that names no release", () => {
        const disk = decodeHdv(makeMultidosTestHardDiskBinary(makeDefaultMultidosTestPartitions()));
        for (const {trsdos} of findHardDiskPartitions(disk)) {
            expect(trsdos.dateForm).to.equal(TrsdosDateForm.MULTIDOS_4);
            expect(trsdos.hasTimeStamps).to.be.false;
            // The test disk's entries have 54 E7 00 00 in bytes 16 to 19, and the blank hash in bytes 1 and 2.
            const entry = trsdos.getDirEntries(false)[0];
            expect([entry.year, entry.month, entry.day, entry.hour, entry.minute]).to.eql([2022, 7, 7, 0, 0]);
            expect(entry.accessPassword).to.equal(TRSDOS_BLANK_PASSWORD_HASH);
            expect(entry.updatePassword).to.be.undefined;
        }
    });

    it("isn't found by the LDOS partition finder", () => {
        const disk = decodeHdv(makeMultidosTestHardDiskBinary(makeDefaultMultidosTestPartitions()));
        expect(findLdosPartitions(disk)).to.eql([]);
        expect(findMultidosPartitions(disk).length).to.equal(2);
    });

    it("counts the GAT's whole last byte, 0xCB, and the directory cylinder's free granules", () => {
        const disk = decodeHdv(makeMultidosTestHardDiskBinary(makeDefaultMultidosTestPartitions()));
        const [system, data] = findHardDiskPartitions(disk).map(p => p.trsdos);

        expect(data.lumpCount).to.equal(204);
        const dataMap = TrsdosGranuleMap.make(data);
        if (typeof dataMap === "string") {
            throw new Error(dataMap);
        }
        // BOOT/SYS's one, the directory's five and the file's four. The directory cylinder's other three
        // granules (GAT byte 0xCB) are free.
        expect(dataMap.getFreeGranuleCount()).to.equal(204*8 - 10);
        expect(checkTrsdos(data).findings.map(finding => finding.kind)).to.eql([]);

        const systemMap = TrsdosGranuleMap.make(system);
        if (typeof systemMap === "string") {
            throw new Error(systemMap);
        }
        expect(systemMap.getFreeGranuleCount()).to.equal(100*4 - 5);
        expect(checkTrsdos(system).findings.map(finding => finding.kind)).to.eql([]);
    });

    it("skips a boot sector whose directory cylinder is past the partition's end", () => {
        const partitions = makeDefaultMultidosTestPartitions();
        const binary = makeMultidosTestHardDiskBinary(partitions);
        // Cylinder 100 is the GAT's 0xCC + 35, so a directory there is past the 100 cylinders.
        const [system] = partitions;
        multidosTestSector(binary, system, 0, 0)[2] = 100;
        expect(findHardDiskPartitions(decodeHdv(binary)).map(p => p.partition.cylinderOffset)).to.eql([100]);
    });

    it("skips a partition with no directory", () => {
        const partitions = makeDefaultMultidosTestPartitions();
        const binary = makeMultidosTestHardDiskBinary(partitions);
        const [, data] = partitions;
        multidosTestSector(binary, data, 203, 1).fill(0xE5);
        multidosTestSector(binary, data, 203, 2).fill(0xE5);
        multidosTestSector(binary, data, 203, 3).fill(0xE5);
        multidosTestSector(binary, data, 203, 4).fill(0xE5);
        expect(findHardDiskPartitions(decodeHdv(binary)).map(p => p.partition.cylinderOffset)).to.eql([0]);
    });

    it("is writable, under the rules of MultiDOS 4.01 and later only", () => {
        const disk = decodeHdv(makeMultidosTestHardDiskBinary(makeDefaultMultidosTestPartitions()));
        for (const {trsdos} of findHardDiskPartitions(disk)) {
            const gate = evaluateTrsdosWriteGate(trsdos);
            expect(gate.blockers).to.eql([]);
            expect(gate.access).to.equal(TrsdosWriteAccess.WRITABLE);
            expect(gate.ruleSet).to.equal(TrsdosRuleSet.MULTIDOS_4);
            // Where XSYSRES/SYS is on some system partitions.
            expect(multidos4ReservedDecs(trsdos)).to.contain(0x66);

            const ldosGate = evaluateTrsdosWriteGate(trsdos, TrsdosRuleSet.LDOS_5);
            expect(ldosGate.access).to.equal(TrsdosWriteAccess.READ_ONLY);
            expect(ldosGate.blockers[0].message).to.equal("This is a partition of a MultiDOS hard disk, which is " +
                "written only under the rules of MultiDOS 4.01 and later (--dos multidos-4), not under --dos ldos-5.");
        }
    });

    it("isn't writable with more cylinders than its GAT has bytes for", () => {
        const partitions = makeDefaultMultidosTestPartitions();
        const binary = makeMultidosTestHardDiskBinary(partitions);
        const [, data] = partitions;
        // One cylinder more, 205, whose byte would be 0xCC, the cylinder count itself.
        multidosTestSector(binary, data, 203, 0)[0xCC] += 1;
        const {trsdos} = findHardDiskPartitions(decodeHdv(binary))[1];
        expect(trsdos.lumpCount).to.equal(205);
        const gate = evaluateTrsdosWriteGate(trsdos);
        expect(gate.access).to.equal(TrsdosWriteAccess.READ_ONLY);
        expect(gate.blockers[0].message).to.equal("This MultiDOS hard disk partition has 205 cylinders, but a GAT only " +
            "records 204 of them, so writing it isn't supported.");
    });
});
