import {describe, expect, it} from "vitest";
import {CassettePlayer} from "./CassettePlayer.js";
import {Config, ModelType} from "./Config.js";
import {Keyboard} from "./Keyboard.js";
import {SilentSoundPlayer} from "./SoundPlayer.js";
import {Trs80} from "./Trs80.js";
import {ScreenMode, Trs80Screen} from "./Trs80Screen.js";

// Tests for the Model 4's CRTC start address, driven the way a program would, through ports and
// CPU memory.

const model4Config = Config.makeDefault().edit().withModelType(ModelType.MODEL4).build();
const model3Config = Config.makeDefault().edit().withModelType(ModelType.MODEL3).build();

// Where the CPU sees video memory in the Model III memory map.
const VIDEO_BEGIN = 0x3C00;
// Port 0x84 bit 7 selects which 1 KB page the CPU sees at 0x3C00.
const CPU_PAGE_1 = 0x00;
const CPU_PAGE_2 = 0x80;
// Port 0x84 bit 2 selects 80x24.
const MODE_80_BY_24 = 0x04;

/**
 * A machine and the screen it draws on.
 */
interface Machine {
    trs80: Trs80;
    screen: Trs80Screen;
}

/**
 * Make a machine with the given config, in the Model III memory map with no start address.
 */
function makeMachine(config: Config): Machine {
    const screen = new Trs80Screen();
    const trs80 = new Trs80(config, screen, new Keyboard(), new CassettePlayer(), new SilentSoundPlayer());
    return {trs80, screen};
}

/**
 * Write a string into the page of video memory that the CPU currently sees, at the given
 * offset from the start of the page.
 */
function writeText(trs80: Trs80, offset: number, text: string): void {
    for (let i = 0; i < text.length; i++) {
        trs80.writeMemory(VIDEO_BEGIN + offset + i, text.charCodeAt(i));
    }
}

/**
 * Set the CRTC's start address through the given pair of ports (0x88/0x89 or 0x8A/0x8B).
 */
function setStartAddress(trs80: Trs80, address: number, addressPort = 0x88): void {
    trs80.writePort(addressPort, 12);
    trs80.writePort(addressPort + 1, address >> 8);
    trs80.writePort(addressPort, 13);
    trs80.writePort(addressPort + 1, address & 0xFF);
}

/**
 * The first characters displayed, as a string.
 */
function displayedPrefix(screen: Trs80Screen, length: number): string {
    return String.fromCharCode(...screen.getDisplayedChars().subarray(0, length));
}

/**
 * Make a Model 4 with "PAGE ONE" in page 1 and "PAGE TWO" in page 2.
 */
function makeTwoPages(): Machine {
    const machine = makeMachine(model4Config);
    machine.trs80.writePort(0x84, CPU_PAGE_1);
    writeText(machine.trs80, 0, "PAGE ONE");
    machine.trs80.writePort(0x84, CPU_PAGE_2);
    writeText(machine.trs80, 0, "PAGE TWO");
    machine.trs80.writePort(0x84, CPU_PAGE_1);
    return machine;
}

describe("Model 4 CRTC start address", () => {
    it("flips between pages in the Model III memory map", () => {
        const {trs80, screen} = makeTwoPages();
        expect(displayedPrefix(screen, 8)).to.equal("PAGE ONE");
        expect(screen.asString().startsWith("PAGE ONE")).to.equal(true);

        trs80.writePort(0x88, 12);
        trs80.writePort(0x89, 4);
        expect(displayedPrefix(screen, 8)).to.equal("PAGE TWO");
        expect(screen.asString().startsWith("PAGE TWO")).to.equal(true);

        trs80.writePort(0x89, 0);
        expect(displayedPrefix(screen, 8)).to.equal("PAGE ONE");
    });
    it("keeps the CPU's page independent of the displayed page", () => {
        const {trs80, screen} = makeTwoPages();
        expect(displayedPrefix(screen, 8)).to.equal("PAGE ONE");

        // Write to page 2 while page 1 is displayed.
        trs80.writePort(0x84, CPU_PAGE_2);
        writeText(trs80, 0, "CHANGED!");
        expect(displayedPrefix(screen, 8)).to.equal("PAGE ONE");

        // And the other way: display page 2 while the CPU sees page 1.
        trs80.writePort(0x84, CPU_PAGE_1);
        setStartAddress(trs80, 0x0400);
        expect(displayedPrefix(screen, 8)).to.equal("CHANGED!");
        writeText(trs80, 0, "PAGE 1 2");
        expect(displayedPrefix(screen, 8)).to.equal("CHANGED!");
        expect(trs80.readMemory(VIDEO_BEGIN)).to.equal("P".charCodeAt(0));
    });
    it("decodes ports 0x8A and 0x8B like 0x88 and 0x89", () => {
        const {trs80, screen} = makeTwoPages();
        setStartAddress(trs80, 0x0400, 0x8A);
        expect(displayedPrefix(screen, 8)).to.equal("PAGE TWO");
        setStartAddress(trs80, 0, 0x8A);
        expect(displayedPrefix(screen, 8)).to.equal("PAGE ONE");

        // The pairs share a register select.
        trs80.writePort(0x8A, 12);
        trs80.writePort(0x89, 4);
        expect(displayedPrefix(screen, 8)).to.equal("PAGE TWO");
    });
    it("wraps around video memory in 80x24 mode", () => {
        // Fill video memory through the screen, since the CPU only sees 1 KB at a time.
        const {trs80, screen} = makeMachine(model4Config);
        for (let i = 0; i < 2048; i++) {
            screen.writeChar(i, 33 + i % 90);
        }
        trs80.writePort(0x84, MODE_80_BY_24);
        expect(screen.getScreenMode()).to.equal(ScreenMode.TEXT_80_BY_24);
        expect(screen.getDisplayedChars().length).to.equal(80*24);

        // 0x07F0 is 16 characters before the end of video memory.
        setStartAddress(trs80, 0x07F0);
        const chars = screen.getDisplayedChars();
        for (let i = 0; i < chars.length; i++) {
            const memoryIndex = (0x07F0 + i) % 2048;
            expect(chars[i]).to.equal(33 + memoryIndex % 90);
        }
        // Spot check the wrap itself.
        expect(chars[15]).to.equal(33 + 2047 % 90);
        expect(chars[16]).to.equal(33);
    });
    it("is cleared when the config changes to a Model III", () => {
        const {trs80, screen} = makeTwoPages();
        setStartAddress(trs80, 0x0400);
        expect(displayedPrefix(screen, 8)).to.equal("PAGE TWO");

        trs80.setConfig(model3Config);
        expect(screen.save().crtcRegisters[12]).to.equal(0);
        expect(displayedPrefix(screen, 8)).to.equal("PAGE ONE");
    });
    it("is ignored by a Model III", () => {
        const {trs80, screen} = makeMachine(model3Config);
        writeText(trs80, 0, "PAGE ONE");
        for (let i = 0; i < 8; i++) {
            screen.writeChar(1024 + i, "PAGE TWO".charCodeAt(i));
        }
        setStartAddress(trs80, 0x0400);
        setStartAddress(trs80, 0x0400, 0x8A);
        expect(displayedPrefix(screen, 8)).to.equal("PAGE ONE");
        expect(screen.save().crtcRegisters[12]).to.equal(0);
    });
});
