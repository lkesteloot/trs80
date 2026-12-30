import {describe, expect, it} from "vitest";
import {decodeHdvHardDisk} from "./HdvHardDisk.js";
import {findHardDiskPartitions} from "./LdosHardDisk.js";
import {
    type LdosTestHardDiskOptions, type LdosTestPartition, makeBlankTestHdv, makeLdosTestHardDiskBinary,
} from "./LdosTestHardDisk.js";
import {describeShortHardDisk} from "./ShortHardDisk.js";

/** The bytes in a cylinder of the two-headed test disks. */
const CYLINDER_SIZE = 2*32*256;

/** Two partitions of 40 cylinders, whose directories are on their cylinder 20. */
const BY_CYLINDER: LdosTestPartition[] = [{name: "ONE"}, {name: "TWO", cylinderOffset: 40}];

/**
 * Decode an image, and get the number of partitions found and the warning.
 */
function check(binary: Uint8Array): {found: number, warning: string | undefined} {
    const disk = decodeHdvHardDisk(binary)!;
    const partitions = findHardDiskPartitions(disk);
    return {found: partitions.length, warning: describeShortHardDisk(disk, partitions)};
}

/**
 * Make a disk with partitions and check it.
 */
function checkPartitions(partitions: LdosTestPartition[], options: LdosTestHardDiskOptions = {}) {
    return check(makeLdosTestHardDiskBinary(partitions, options));
}

describe("describeShortHardDisk", () => {
    it("says nothing about a whole image, whatever is wrong with its header", () => {
        expect(checkPartitions(BY_CYLINDER)).to.eql({found: 2, warning: undefined});
        // The header is usually too low.
        const binary = makeLdosTestHardDiskBinary(BY_CYLINDER);
        binary[28] = 40;
        expect(check(binary)).to.eql({found: 2, warning: undefined});
        expect(check(makeBlankTestHdv(40, 2))).to.eql({found: 0, warning: undefined});
    });

    it("goes by a header that has more cylinders than the file", () => {
        const binary = makeBlankTestHdv(40, 2);
        binary[27] = 1;
        binary[28] = 4;
        const {warning} = check(binary);
        expect(warning).to.contain("it ends on cylinder 39, but its header says 260 cylinders.");
        // The last cylinder can be incomplete.
        binary[27] = 0;
        binary[28] = 40;
        expect(check(binary.slice(0, binary.length - 256)).warning).to.equal(undefined);
    });

    it("finds a partition that runs past the end", () => {
        const {found, warning} = checkPartitions(BY_CYLINDER, {truncateBytes: 10*CYLINDER_SIZE});
        expect(found).to.equal(1);
        expect(warning).to.contain("it ends on cylinder 69, but the partition at cylinder 40, head 0 goes up to cylinder 79.");
    });

    it("finds a partition whose directory is past the end", () => {
        const {found, warning} = checkPartitions(BY_CYLINDER, {truncateBytes: 30*CYLINDER_SIZE});
        expect(found).to.equal(1);
        expect(warning).to.contain("it ends on cylinder 49, but the partition at cylinder 40, head 0 has its directory on " +
            "cylinder 60.");
    });

    it("finds partitions by head that all run past the end", () => {
        const {found, warning} = checkPartitions([{headCount: 1}, {headCount: 1, headOffset: 1}],
            {truncateBytes: CYLINDER_SIZE});
        expect(found).to.equal(0);
        expect(warning).to.contain("the partition at cylinder 0, head 0 goes up to cylinder 39");
    });

    it("finds a partition that's missing part of its last cylinder", () => {
        const {found, warning} = checkPartitions(BY_CYLINDER, {truncateBytes: 256});
        expect(found).to.equal(2);
        expect(warning).to.contain("it ends on cylinder 79, but partition 2 goes past that.");
        // It's no matter if no partition has the missing head.
        expect(checkPartitions([{headCount: 1}], {headCount: 2, truncateBytes: 256}).warning).to.equal(undefined);
    });

    it("isn't fooled by a file with the start of a partition in it", () => {
        const binary = makeLdosTestHardDiskBinary(BY_CYLINDER);
        // On the last cylinder of the second partition, so that its directory would be past the end.
        binary.set([0x00, 0xFE, 0x14], binary.length - CYLINDER_SIZE);
        expect(check(binary)).to.eql({found: 2, warning: undefined});
    });
});
