import {describe, expect, it} from "vitest";
import {CassettePlayer} from "./CassettePlayer.js";
import {Config, getDefaultRamSize, ModelType, RamSize} from "./Config.js";
import {Keyboard} from "./Keyboard.js";
import {SilentSoundPlayer} from "./SoundPlayer.js";
import {MemoryMap, Trs80} from "./Trs80.js";
import {Trs80Screen} from "./Trs80Screen.js";

// Tests for the Model 4's RAM across the memory maps that port 0x84's low two bits select.

// Port 0x84 values for the memory maps.
const MAP_MODEL_III = 0x00;
const MAP_MODEL_4 = 0x02;
const MAP_ALL_RAM = 0x03;

// Where a DOS's boot sector loads, which it runs from as it leaves the Model III map.
const BOOT_ADDRESS = 0x4300;

/**
 * Make a Model 4 with the given amount of RAM, in the Model III memory map.
 */
function makeModel4(ramSize: RamSize): Trs80 {
    const config = Config.makeDefault().edit()
        .withModelType(ModelType.MODEL4)
        .withRamSize(ramSize)
        .build();
    return new Trs80(config, new Trs80Screen(), new Keyboard(), new CassettePlayer(), new SilentSoundPlayer());
}

describe("Model 4 memory maps", () => {
    for (const ramSize of [RamSize.RAM_48_KB, RamSize.RAM_64_KB, RamSize.RAM_128_KB]) {
        it(`keep RAM at the same addresses with RAM size ${RamSize[ramSize]}`, () => {
            const trs80 = makeModel4(ramSize);
            trs80.writeMemory(BOOT_ADDRESS, 0x12);
            trs80.writeMemory(0xE000, 0x34);

            for (const map of [MAP_MODEL_4, MAP_ALL_RAM, MAP_MODEL_III]) {
                trs80.writePort(0x84, map);
                expect(trs80.readMemory(BOOT_ADDRESS)).to.equal(0x12);
                expect(trs80.readMemory(0xE000)).to.equal(0x34);
                expect(trs80.getMemory()[BOOT_ADDRESS]).to.equal(0x12);
            }
        });
    }

    it("have RAM under the ROM with 64 KB", () => {
        const trs80 = makeModel4(RamSize.RAM_64_KB);
        trs80.writePort(0x84, MAP_ALL_RAM);
        trs80.writeMemory(0x0100, 0x56);
        expect(trs80.readMemory(0x0100)).to.equal(0x56);
    });

    it("have no RAM under the ROM with 48 KB", () => {
        const trs80 = makeModel4(RamSize.RAM_48_KB);
        trs80.writePort(0x84, MAP_ALL_RAM);
        trs80.writeMemory(0x0100, 0x56);
        expect(trs80.readMemory(0x0100)).to.equal(0xFF);
    });

    it("survive a save and restore", () => {
        const trs80 = makeModel4(RamSize.RAM_64_KB);
        // Map 2 with 80x24 and video page 1, as LS-DOS boots.
        trs80.writePort(0x84, 0x86);
        trs80.writeMemory(0x0100, 0x56);
        trs80.writeMemory(0xF800, 0x41);
        const state = trs80.save();

        trs80.reset();
        expect(trs80.getMemoryMap()).to.equal(MemoryMap.MODEL_III);

        trs80.restore(state);
        expect(trs80.getMemoryMap()).to.equal(MemoryMap.MODEL_4);
        expect(trs80.readMemory(0x0100)).to.equal(0x56);
        expect(trs80.readMemory(0xF800)).to.equal(0x41);
        expect(trs80.save().model4Config).to.equal(0x86);
    });

    it("get 64 KB by default", () => {
        expect(getDefaultRamSize(ModelType.MODEL4)).to.equal(RamSize.RAM_64_KB);
        expect(getDefaultRamSize(ModelType.MODEL3)).to.equal(RamSize.RAM_48_KB);
    });
});

// Port 0x84 bits for the 128 KB banking.
const BANK_ENABLE = 0x20;
const BANK_UPPER = 0x10;
const BANK_LOW_HALF = 0x40;

describe("Model 4 128 KB banking", () => {
    it("banks the second 64 KB into the upper half", () => {
        const trs80 = makeModel4(RamSize.RAM_128_KB);
        trs80.writePort(0x84, MAP_MODEL_4);
        trs80.writeMemory(0x9000, 0x11);

        trs80.writePort(0x84, MAP_MODEL_4 | BANK_ENABLE);
        expect(trs80.readMemory(0x9000)).to.equal(0x00);
        trs80.writeMemory(0x9000, 0x22);

        trs80.writePort(0x84, MAP_MODEL_4 | BANK_ENABLE | BANK_UPPER);
        expect(trs80.readMemory(0x9000)).to.equal(0x00);
        trs80.writeMemory(0x9000, 0x33);

        trs80.writePort(0x84, MAP_MODEL_4);
        expect(trs80.readMemory(0x9000)).to.equal(0x11);
        trs80.writePort(0x84, MAP_MODEL_4 | BANK_ENABLE);
        expect(trs80.readMemory(0x9000)).to.equal(0x22);
        trs80.writePort(0x84, MAP_MODEL_4 | BANK_ENABLE | BANK_UPPER);
        expect(trs80.readMemory(0x9000)).to.equal(0x33);
    });

    it("banks the same RAM into the lower half", () => {
        const trs80 = makeModel4(RamSize.RAM_128_KB);
        trs80.writePort(0x84, MAP_MODEL_4);
        trs80.writeMemory(0x1000, 0x44);

        // Write each bank through the upper half, then read it through the lower half.
        trs80.writePort(0x84, MAP_MODEL_4 | BANK_ENABLE);
        trs80.writeMemory(0x9000, 0x22);
        trs80.writePort(0x84, MAP_MODEL_4 | BANK_ENABLE | BANK_UPPER);
        trs80.writeMemory(0x9000, 0x33);

        trs80.writePort(0x84, MAP_MODEL_4 | BANK_ENABLE | BANK_LOW_HALF);
        expect(trs80.readMemory(0x1000)).to.equal(0x22);
        expect(trs80.readMemory(0x9000)).to.equal(0x00);
        trs80.writePort(0x84, MAP_MODEL_4 | BANK_ENABLE | BANK_LOW_HALF | BANK_UPPER);
        expect(trs80.readMemory(0x1000)).to.equal(0x33);

        trs80.writePort(0x84, MAP_MODEL_4);
        expect(trs80.readMemory(0x1000)).to.equal(0x44);
    });

    it("leaves the keyboard and video above the banked RAM", () => {
        const trs80 = makeModel4(RamSize.RAM_128_KB);
        trs80.writePort(0x84, MAP_MODEL_4);
        trs80.writeMemory(0xF800, 0x41);

        trs80.writePort(0x84, MAP_MODEL_4 | BANK_ENABLE | BANK_UPPER);
        expect(trs80.readMemory(0xF800)).to.equal(0x41);
        trs80.writeMemory(0xF800, 0x42);
        trs80.writePort(0x84, MAP_MODEL_4);
        expect(trs80.readMemory(0xF800)).to.equal(0x42);
    });

    it("leaves the ROM above the banked RAM", () => {
        const trs80 = makeModel4(RamSize.RAM_128_KB);
        const rom = trs80.readMemory(0x0000);
        trs80.writePort(0x84, MAP_MODEL_III | BANK_ENABLE | BANK_LOW_HALF);
        expect(trs80.readMemory(0x0000)).to.equal(rom);
    });

    it("does nothing with 64 KB", () => {
        const trs80 = makeModel4(RamSize.RAM_64_KB);
        trs80.writePort(0x84, MAP_MODEL_4);
        trs80.writeMemory(0x1000, 0x44);
        trs80.writeMemory(0x9000, 0x11);
        for (const bits of [BANK_ENABLE, BANK_ENABLE | BANK_UPPER, BANK_ENABLE | BANK_LOW_HALF]) {
            trs80.writePort(0x84, MAP_MODEL_4 | bits);
            expect(trs80.readMemory(0x1000)).to.equal(0x44);
            expect(trs80.readMemory(0x9000)).to.equal(0x11);
        }
    });

    it("survives a save and restore", () => {
        const trs80 = makeModel4(RamSize.RAM_128_KB);
        trs80.writePort(0x84, MAP_MODEL_4 | BANK_ENABLE | BANK_UPPER);
        trs80.writeMemory(0x9000, 0x33);
        const state = trs80.save();

        trs80.reset();
        expect(trs80.readMemory(0x9000)).to.not.equal(0x33);

        trs80.restore(state);
        expect(trs80.readMemory(0x9000)).to.equal(0x33);
    });
});
