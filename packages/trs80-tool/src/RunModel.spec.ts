import {
    CmdLoadBlockChunk, CmdTransferAddressChunk, decodeCmdProgram, encodeCmdProgram, type HdvHardDisk, type Trs80File,
    TrsdosFormatDos,
} from "trs80-base";
import {
    type BootModel, createHardDisk, DiskSession, DiskWritePurpose, findSystemDiskTemplate, loadSystemDiskTemplate,
} from "trs80-disk";
import {describe, expect, it} from "vitest";
import {NODE_TEMPLATES} from "./disk/NodeTemplates.js";
import {planRun} from "./RunModel.js";

/** Each DOS that boots hard disks, with a model that it's for. */
const DOSES: [TrsdosFormatDos, BootModel][] = [
    [TrsdosFormatDos.LDOS_5_3, 1], [TrsdosFormatDos.LDOS_5_3, 3], [TrsdosFormatDos.LSDOS_6_3, 4],
];

/**
 * Get a system disk.
 */
function makeFloppy(dos: TrsdosFormatDos, model: BootModel): Trs80File {
    return loadSystemDiskTemplate(NODE_TEMPLATES, findSystemDiskTemplate(dos, model));
}

/**
 * Make a hard disk.
 *
 * @param dos the partitions' DOS.
 * @param model the model whose boot sectors they get.
 * @param bootable whether to give the last partition a CONFIG/SYS, and the setting that says to load it.
 * @param partitions the number of partitions.
 */
function makeHardDisk(dos: TrsdosFormatDos, model: BootModel, bootable = true, partitions = 1): HdvHardDisk {
    const session = DiskSession.fromBinary("hard.hdv", undefined, {templates: NODE_TEMPLATES});
    createHardDisk(session, {dos, heads: 2, cylinders: 100, partitions, model, name: undefined, date: undefined,
        force: false});
    if (bootable) {
        session.selectPartition(String(partitions));
        session.changeTrsdos(DiskWritePurpose.CHANGE, writer => {
            writer.addFile({name: "CONFIG", extension: "SYS"}, new Uint8Array(10), {system: true});
        });
        const partition = session.getSelectedPartition().partition;
        const settings = new Uint8Array(session.hardDisk.readSector(partition.cylinderOffset, partition.headOffset, 2)!);
        settings[1] = 0x00;
        session.hardDisk.writeSector(partition.cylinderOffset, partition.headOffset, 2, settings);
    }
    return session.hardDisk as HdvHardDisk;
}

/**
 * Make a program that isn't a disk.
 */
function makeProgram(): Trs80File {
    return decodeCmdProgram(encodeCmdProgram([
        CmdLoadBlockChunk.fromData(0x8000, new Uint8Array([0x18, 0xFE])),
        CmdTransferAddressChunk.fromEntryPointAddress(0x8000),
    ]))!;
}

describe("planRun", () => {
    it("goes by the disk that's the program", () => {
        for (const [dos, model] of DOSES) {
            expect(planRun(makeFloppy(dos, model), [], undefined, undefined).choice?.model).to.equal(model);
            expect(planRun(makeHardDisk(dos, model), [], undefined, undefined).choice?.model).to.equal(model);
        }
    });

    it("goes by the program and not the mounted disks", () => {
        const model1 = makeFloppy(TrsdosFormatDos.LDOS_5_3, 1);
        const model4 = makeFloppy(TrsdosFormatDos.LSDOS_6_3, 4);
        expect(planRun(model1, [model4], undefined, undefined).choice?.model).to.equal(1);
        expect(planRun(makeProgram(), [model4], undefined, undefined).choice).to.equal(undefined);
    });

    it("goes by the mounted disk that boots when there's no program", () => {
        const hardDisk = makeHardDisk(TrsdosFormatDos.LSDOS_6_3, 4);
        expect(planRun(undefined, [hardDisk], undefined, undefined).choice?.model).to.equal(4);
        // The floppy boots, even if it's mounted after the hard disk.
        const floppy = makeFloppy(TrsdosFormatDos.LDOS_5_3, 1);
        expect(planRun(undefined, [hardDisk, floppy], undefined, undefined).choice?.model).to.equal(1);
    });

    it("has no choice when nothing boots", () => {
        const unbootable = makeHardDisk(TrsdosFormatDos.LSDOS_6_3, 4, false);
        expect(planRun(undefined, [], undefined, undefined).choice).to.equal(undefined);
        expect(planRun(undefined, [unbootable], undefined, undefined).choice).to.equal(undefined);
    });

    it("has no choice when the user chose the model, which must be able to boot the hard disk", () => {
        const hardDisk = makeHardDisk(TrsdosFormatDos.LDOS_5_3, 3);
        expect(planRun(hardDisk, [], 4, undefined).choice).to.equal(undefined);
        expect(() => planRun(hardDisk, [], 1, undefined)).to.throw("on a Model I: LDOS 5.3");
    });

    it("says why it can't boot a hard disk that's the program", () => {
        const hardDisk = makeHardDisk(TrsdosFormatDos.LDOS_5_3, 3, false);
        expect(() => planRun(hardDisk, [], undefined, undefined)).to.throw("no CONFIG/SYS");
    });

    it("boots from the partition that the user asked for", () => {
        const hardDisk = makeHardDisk(TrsdosFormatDos.LSDOS_6_3, 4, true, 2);
        expect(() => planRun(hardDisk, [], undefined, undefined)).to.throw("its first partition has no CONFIG/SYS");
        for (const wanted of ["2", "HARDB", "hardb"]) {
            const plan = planRun(hardDisk, [], undefined, wanted);
            expect(plan.partitionNumber).to.equal(2);
            expect(plan.choice?.model).to.equal(4);
        }
        expect(planRun(undefined, [hardDisk], undefined, "2").partitionNumber).to.equal(2);
        // Asking for one means that it must boot, even if the disk is only mounted.
        expect(() => planRun(undefined, [hardDisk], undefined, "1")).to.throw("no CONFIG/SYS");
        expect(() => planRun(hardDisk, [], undefined, "3")).to.throw("There is no partition 3.\n  1  HARDA\n  2  HARDB");
    });

    it("refuses a partition when no hard disk will boot", () => {
        const floppy = makeFloppy(TrsdosFormatDos.LSDOS_6_3, 4);
        const hardDisk = makeHardDisk(TrsdosFormatDos.LSDOS_6_3, 4);
        expect(() => planRun(undefined, [], undefined, "1")).to.throw("no hard disk will boot");
        expect(() => planRun(floppy, [hardDisk], undefined, "1")).to.throw("no hard disk will boot");
    });
});
