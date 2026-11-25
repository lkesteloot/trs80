import {describe, expect, it} from "vitest";
import {ScreenMode, Trs80Screen} from "./Trs80Screen.js";

// Tests for saving and restoring the screen.

/**
 * Write a string to video memory starting at the given index.
 */
function writeString(screen: Trs80Screen, index: number, text: string): void {
    for (let i = 0; i < text.length; i++) {
        screen.writeChar(index + i, text.charCodeAt(i));
    }
}

/**
 * Set the CRTC's start address (R12 and R13).
 */
function setStartAddress(screen: Trs80Screen, address: number): void {
    screen.setCrtcAddress(12);
    screen.setCrtcRegister(address >> 8);
    screen.setCrtcAddress(13);
    screen.setCrtcRegister(address & 0xFF);
}

/**
 * Get the first characters that are displayed, as a string.
 */
function displayedPrefix(screen: Trs80Screen, length: number): string {
    return String.fromCharCode(...screen.getDisplayedChars().subarray(0, length));
}

describe("screen save and restore", () => {
    it("brings back the start address and characters", () => {
        const screen = new Trs80Screen();
        writeString(screen, 0, "PAGE ONE");
        writeString(screen, 1024, "PAGE TWO");
        setStartAddress(screen, 0x0400);
        screen.setCrtcAddress(7);
        expect(displayedPrefix(screen, 8)).to.equal("PAGE TWO");
        const state = screen.save();

        // Change everything.
        setStartAddress(screen, 0);
        writeString(screen, 0, "XXXXXXXX");
        writeString(screen, 1024, "YYYYYYYY");
        screen.setCrtcAddress(3);
        expect(displayedPrefix(screen, 8)).to.equal("XXXXXXXX");

        screen.restore(state);
        expect(displayedPrefix(screen, 8)).to.equal("PAGE TWO");
        expect(screen.readChar(0)).to.equal("P".charCodeAt(0));
        expect(screen.save().crtcAddress).to.equal(7);
        expect(screen.save().crtcRegisters[12]).to.equal(4);
    });
    it("restores a zero start address", () => {
        const screen = new Trs80Screen();
        writeString(screen, 0, "PAGE ONE");
        const state = screen.save();
        setStartAddress(screen, 0x0400);
        screen.restore(state);
        expect(displayedPrefix(screen, 8)).to.equal("PAGE ONE");
    });
    it("is not changed by later writes", () => {
        const screen = new Trs80Screen();
        writeString(screen, 0, "ABCD");
        const state = screen.save();
        writeString(screen, 0, "WXYZ");
        setStartAddress(screen, 0x0123);
        expect(state.memory[0]).to.equal("A".charCodeAt(0));
        expect(state.crtcRegisters[12]).to.equal(0);
        expect(state.crtcRegisters[13]).to.equal(0);
    });
    it("keeps the screen mode", () => {
        const screen = new Trs80Screen();
        screen.setScreenMode(ScreenMode.TEXT_80_BY_24);
        const state = screen.save();
        screen.setScreenMode(ScreenMode.TEXT_64_BY_16);
        screen.restore(state);
        expect(screen.getDisplayedChars().length).to.equal(80*24);
    });
});
