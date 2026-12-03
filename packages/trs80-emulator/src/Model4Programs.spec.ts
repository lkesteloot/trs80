import {
    CmdLoadBlockChunk, CmdTransferAddressChunk, decodeCmdProgram, encodeCmdProgram, type CmdProgram, type FloppyDisk,
    makeTrsdos23TestDisk,
} from "trs80-base";
import {describe, expect, it} from "vitest";
import {CassettePlayer} from "./CassettePlayer.js";
import {Config, ModelType} from "./Config.js";
import {Keyboard} from "./Keyboard.js";
import {SilentSoundPlayer} from "./SoundPlayer.js";
import {isModel4CmdProgram, Trs80} from "./Trs80.js";
import {Trs80Screen} from "./Trs80Screen.js";

// Tests for running CMD programs on a Model 4.

/**
 * Make a CMD program with one block and a transfer address at the block's start.
 *
 * @param address where the block loads.
 * @param bytes the block's bytes.
 */
function makeProgram(address: number, bytes: number[]): CmdProgram {
    const binary = encodeCmdProgram([
        CmdLoadBlockChunk.fromData(address, new Uint8Array(bytes)),
        CmdTransferAddressChunk.fromEntryPointAddress(address),
    ]);
    return decodeCmdProgram(binary)!;
}

/**
 * Make a machine of the given model, reset.
 */
function makeMachine(modelType: ModelType): Trs80 {
    const config = Config.makeDefault().edit().withModelType(modelType).build();
    const trs80 = new Trs80(config, new Trs80Screen(), new Keyboard(), new CassettePlayer(), new SilentSoundPlayer());
    trs80.reset();
    return trs80;
}

/**
 * Make a small floppy to stand in for a disk that a maker makes.
 */
function makeFloppy(): FloppyDisk {
    return makeTrsdos23TestDisk([]);
}

/**
 * Step the machine for the given number of emulated seconds.
 */
function runSeconds(trs80: Trs80, seconds: number): void {
    const end = trs80.tStateCount + trs80.clockHz*seconds;
    while (trs80.tStateCount < end) {
        trs80.step();
    }
}

describe("isModel4CmdProgram", () => {
    it("is true for a block below 0x3C00 only", () => {
        expect(isModel4CmdProgram(makeProgram(0x3000, [0xC9]))).to.equal(true);
        expect(isModel4CmdProgram(makeProgram(0x5200, [0xC9]))).to.equal(false);
    });
});

describe("running a CMD program on a Model 4", () => {
    it("makes the disks and mounts them in drives 0 and 1", () => {
        const trs80 = makeMachine(ModelType.MODEL4);
        const systemDisk = makeFloppy();
        const programDisk = makeFloppy();
        const calls: CmdProgram[] = [];
        trs80.setAutoRunDiskMaker(program => {
            calls.push(program);
            return {systemDisk, programDisk};
        });

        const program = makeProgram(0x3000, [0xC9]);
        trs80.runTrs80File(program);
        expect(calls).to.eql([program]);
        expect(trs80.getFloppyDisk(0)).to.equal(systemDisk);
        expect(trs80.getFloppyDisk(1)).to.equal(programDisk);
    });

    it("throws without a maker", () => {
        const trs80 = makeMachine(ModelType.MODEL4);
        expect(() => trs80.runCmdProgram(makeProgram(0x3000, [0xC9]))).to.throw(Error);
    });

    it("doesn't use the maker for a Model III program", () => {
        const trs80 = makeMachine(ModelType.MODEL4);
        let calls = 0;
        trs80.setAutoRunDiskMaker(() => {
            calls++;
            return {systemDisk: makeFloppy(), programDisk: makeFloppy()};
        });

        const bytes = [
            0x18, 0xFE,     // jr $
        ];
        trs80.runCmdProgram(makeProgram(0x5200, bytes));
        runSeconds(trs80, 0.2);
        expect(calls).to.equal(0);
        expect(trs80.readMemory(0x5200)).to.equal(0x18);
        expect(trs80.readMemory(0x5201)).to.equal(0xFE);
        expect(trs80.z80.regs.pc).to.equal(0x5200);
    });
});
