import {
    CmdLoadBlockChunk, CmdTransferAddressChunk, decodeCmdProgram, encodeCmdProgram, type HdvHardDisk, type Trs80File,
    TrsdosFormatDos,
} from "trs80-base";
import {
    type BootModel, createHardDisk, DiskSession, DiskWritePurpose, findSystemDiskTemplate, loadSystemDiskTemplate,
} from "trs80-disk";
import {describe, expect, it} from "vitest";
import {NODE_TEMPLATES} from "./disk/NodeTemplates.js";
import {chooseRunModel} from "./RunModel.js";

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
 * Make a hard disk with one partition.
 *
 * @param dos the partition's DOS.
 * @param model the model whose boot sectors it gets.
 * @param bootable whether to give it a CONFIG/SYS, and the setting that says to load it.
 */
function makeHardDisk(dos: TrsdosFormatDos, model: BootModel, bootable = true): HdvHardDisk {
    const session = DiskSession.fromBinary("hard.hdv", undefined, {templates: NODE_TEMPLATES});
    createHardDisk(session, {dos, heads: 2, cylinders: 100, partitions: 1, model, name: undefined, date: undefined,
        force: false});
    if (bootable) {
        session.changeTrsdos(DiskWritePurpose.CHANGE, writer => {
            writer.addFile({name: "CONFIG", extension: "SYS"}, new Uint8Array(10), {system: true});
        });
        const settings = new Uint8Array(session.hardDisk.readSector(0, 0, 2)!);
        settings[1] = 0x00;
        session.hardDisk.writeSector(0, 0, 2, settings);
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

describe("chooseRunModel", () => {
    it("goes by the disk that's the program", () => {
        for (const [dos, model] of DOSES) {
            expect(chooseRunModel(makeFloppy(dos, model), [])?.model).to.equal(model);
            expect(chooseRunModel(makeHardDisk(dos, model), [])?.model).to.equal(model);
        }
    });

    it("goes by the program and not the mounted disks", () => {
        const model4 = makeFloppy(TrsdosFormatDos.LSDOS_6_3, 4);
        expect(chooseRunModel(makeFloppy(TrsdosFormatDos.LDOS_5_3, 1), [model4])?.model).to.equal(1);
        expect(chooseRunModel(makeProgram(), [model4])).to.equal(undefined);
    });

    it("goes by the mounted disk that boots when there's no program", () => {
        const hardDisk = makeHardDisk(TrsdosFormatDos.LSDOS_6_3, 4);
        expect(chooseRunModel(undefined, [hardDisk])?.model).to.equal(4);
        // The floppy boots, even if it's mounted after the hard disk.
        expect(chooseRunModel(undefined, [hardDisk, makeFloppy(TrsdosFormatDos.LDOS_5_3, 1)])?.model).to.equal(1);
    });

    it("has no choice when nothing boots", () => {
        expect(chooseRunModel(undefined, [])).to.equal(undefined);
        expect(chooseRunModel(undefined, [makeHardDisk(TrsdosFormatDos.LSDOS_6_3, 4, false)])).to.equal(undefined);
    });

    it("says why it can't boot a hard disk that's the program", () => {
        const hardDisk = makeHardDisk(TrsdosFormatDos.LDOS_5_3, 3, false);
        expect(() => chooseRunModel(hardDisk, [])).to.throw("no CONFIG/SYS");
    });
});
