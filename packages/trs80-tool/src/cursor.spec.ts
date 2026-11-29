import {describe, expect, it} from "vitest";
import {BasicLevel, CassettePlayer, Config, getDefaultRamSize, Keyboard, ModelType, SilentSoundPlayer, Trs80, Trs80Screen} from "trs80-emulator";
import {findCursorVideoIndex} from "./cursor.js";

// Port 0x84 values: the memory map in bits 0 and 1, 80x24 in bit 2, and the video page in bit 7.
const MODEL_III_MAP_PAGE_2 = 0x80;
const MODEL_III_NO_ROM_MAP = 0x01;
const LS_DOS_MAP = 0x86;
const ALL_RAM_MAP = 0x87;

// Where LS-DOS 6.3 puts the video driver, and the cursor address its data holds, for row 21,
// column 43 of 80x24.
const DRIVER_ADDRESS = 0x0B88;
const CURSOR_ADDRESS = 0xF800 + 21*80 + 43;

/**
 * Make a machine of this model, without booting it.
 */
function makeTrs80(modelType: ModelType): Trs80 {
    const config = Config.makeDefault().edit()
        .withModelType(modelType)
        .withRamSize(getDefaultRamSize(modelType, BasicLevel.LEVEL2))
        .build();
    return new Trs80(config, new Trs80Screen(), new Keyboard(), new CassettePlayer(), new SilentSoundPlayer());
}

/**
 * Write bytes to memory, with strings as their ASCII codes.
 */
function poke(trs80: Trs80, address: number, ...values: (number | string)[]): void {
    for (const value of values) {
        if (typeof value === "string") {
            for (const ch of value) {
                trs80.writeMemory(address++, ch.charCodeAt(0));
            }
        } else {
            trs80.writeMemory(address++, value);
        }
    }
}

/**
 * Set up the *DO DCB and its video driver the way LS-DOS 6.3 does, with the given module name.
 */
function setUpLsDos(trs80: Trs80, moduleName = "$DO"): void {
    trs80.writePort(0x84, LS_DOS_MAP);
    // The DCB: type, driver address, three system bytes, and the name.
    poke(trs80, 0x0210, 0x07, DRIVER_ADDRESS & 0xFF, DRIVER_ADDRESS >> 8, 0, 0, 0, "DO");
    // The module header: JR, last byte used, name length and name, DCB address, spare word.
    // Then the data: flags, the cursor address, the character under it, and the cursor character.
    poke(trs80, DRIVER_ADDRESS, 0x18, 0x12, 0x00, 0x0E, moduleName.length, moduleName, 0x10, 0x02, 0, 0,
        0x00, CURSOR_ADDRESS & 0xFF, CURSOR_ADDRESS >> 8, 0x20, 0x5F);
}

describe("findCursorVideoIndex", () => {
    it("reads the ROM's cursor in the Model III memory map", () => {
        const trs80 = makeTrs80(ModelType.MODEL3);
        poke(trs80, 0x4020, 0x64, 0x3C);
        expect(findCursorVideoIndex(trs80)).to.equal(100);
    });
    it("ignores a ROM cursor outside video memory", () => {
        const trs80 = makeTrs80(ModelType.MODEL3);
        poke(trs80, 0x4020, 0x00, 0x40);
        expect(findCursorVideoIndex(trs80)).to.equal(undefined);
    });
    it("allows for the Model 4's second video page in the Model III memory map", () => {
        const trs80 = makeTrs80(ModelType.MODEL4);
        trs80.writePort(0x84, MODEL_III_MAP_PAGE_2);
        poke(trs80, 0x4020, 0x64, 0x3C);
        expect(findCursorVideoIndex(trs80)).to.equal(1024 + 100);
    });
    it("reads LS-DOS 6's cursor in the Model 4 memory map", () => {
        const trs80 = makeTrs80(ModelType.MODEL4);
        setUpLsDos(trs80);
        expect(findCursorVideoIndex(trs80)).to.equal(21*80 + 43);
    });
    it("reads LS-DOS 6's cursor in the all-RAM memory map", () => {
        const trs80 = makeTrs80(ModelType.MODEL4);
        setUpLsDos(trs80);
        trs80.writePort(0x84, ALL_RAM_MAP);
        expect(findCursorVideoIndex(trs80)).to.equal(21*80 + 43);
    });
    it("finds no cursor when a filter is attached to *DO", () => {
        const trs80 = makeTrs80(ModelType.MODEL4);
        setUpLsDos(trs80, "$FL");
        expect(findCursorVideoIndex(trs80)).to.equal(undefined);
    });
    it("finds no cursor without TRSDOS 6's DCB", () => {
        const trs80 = makeTrs80(ModelType.MODEL4);
        setUpLsDos(trs80);
        poke(trs80, 0x0216, "PR");
        expect(findCursorVideoIndex(trs80)).to.equal(undefined);
    });
    it("finds no cursor in the Model III memory map without the ROM", () => {
        const trs80 = makeTrs80(ModelType.MODEL4);
        poke(trs80, 0x4020, 0x64, 0x3C);
        trs80.writePort(0x84, MODEL_III_NO_ROM_MAP);
        expect(findCursorVideoIndex(trs80)).to.equal(undefined);
    });
});
