import {describe, expect, it} from "vitest";
import {CassettePlayer} from "./CassettePlayer.js";
import {Config, ModelType} from "./Config.js";
import {Keyboard} from "./Keyboard.js";
import {SilentSoundPlayer} from "./SoundPlayer.js";
import {Trs80} from "./Trs80.js";
import {Trs80Screen} from "./Trs80Screen.js";

// Tests for the Model 4's two CPU speeds, which port 0xEC bit 6 selects, and the timer rate
// that goes with each.

// Port 0xEC value for fast mode (4 MHz).
const FAST = 0x40;
// Port 0xEC value for slow mode (2 MHz).
const SLOW = 0x00;
// Port 0x84 value for the all-RAM memory map, so that we can put a handler at 0x0038.
const MAP_ALL_RAM = 0x03;
// Port 0xE0 bit that enables the timer interrupt.
const TIMER_IRQ_MASK = 0x04;
// Where the test programs go.
const PROGRAM_ADDRESS = 0x5000;
// Where the interrupt handler counts interrupts.
const COUNTER_ADDRESS = 0x6000;
// T-states in one pass of the counting loop: INC BC (6) and JR (12).
const LOOP_T_STATES = 18;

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
 * Write a program into memory at the given address.
 */
function writeProgram(trs80: Trs80, address: number, bytes: number[]): void {
    bytes.forEach((value, i) => trs80.writeMemory(address + i, value));
}

/**
 * Step the machine for the given number of clocks (t-states of the machine's clockHz).
 */
function runFor(trs80: Trs80, clocks: number): void {
    const end = trs80.tStateCount + clocks;
    while (trs80.tStateCount < end) {
        trs80.step();
    }
}

/**
 * Run a loop that counts in BC with interrupts off, for a tenth of a second of the machine's
 * clock, and return how many times it went around.
 */
function countLoopsInTenthSecond(trs80: Trs80): number {
    writeProgram(trs80, PROGRAM_ADDRESS, [
        0xF3,           // di
        0x03,           // loop: inc bc
        0x18, 0xFD,     // jr loop
    ]);
    trs80.jumpTo(PROGRAM_ADDRESS);
    trs80.step(); // The di.
    trs80.z80.regs.bc = 0;
    runFor(trs80, trs80.clockHz/10);
    return trs80.z80.regs.bc;
}

/**
 * Run a Model 4 for one second of its clock with the timer interrupt on, and return how many
 * interrupts it took. The handler is at 0x0038, in the all-RAM memory map.
 */
function countTimerInterruptsInOneSecond(trs80: Trs80): number {
    trs80.writePort(0x84, MAP_ALL_RAM);
    writeProgram(trs80, 0x0038, [
        0xF5,                                               // push af
        0xDB, 0xEC,                                         // in a,(0xEC) ; Acknowledge.
        0x3A, COUNTER_ADDRESS & 0xFF, COUNTER_ADDRESS >> 8, // ld a,(COUNTER_ADDRESS)
        0x3C,                                               // inc a
        0x32, COUNTER_ADDRESS & 0xFF, COUNTER_ADDRESS >> 8, // ld (COUNTER_ADDRESS),a
        0xF1,                                               // pop af
        0xFB,                                               // ei
        0xC9,                                               // ret
    ]);
    writeProgram(trs80, PROGRAM_ADDRESS, [
        0x31, 0x00, 0x70,   // ld sp,0x7000
        0xED, 0x56,         // im 1
        0xFB,               // ei
        0x18, 0xFE,         // jr $
    ]);
    trs80.writeMemory(COUNTER_ADDRESS, 0);
    trs80.writePort(0xE0, TIMER_IRQ_MASK);
    trs80.jumpTo(PROGRAM_ADDRESS);
    // A little past one second, so that the last tick has certainly fired.
    runFor(trs80, trs80.clockHz + 1000);
    return trs80.readMemory(COUNTER_ADDRESS);
}

describe("Model 4 CPU speed", () => {
    // The Model III's 2.02752 MHz, in passes of the loop per tenth of a second.
    const SLOW_LOOPS = 2_027_520/10/LOOP_T_STATES;

    it("runs the Model III at 2 MHz", () => {
        const trs80 = makeMachine(ModelType.MODEL3);
        expect(countLoopsInTenthSecond(trs80)).to.be.closeTo(SLOW_LOOPS, 1);
    });

    it("starts in slow mode", () => {
        const trs80 = makeMachine(ModelType.MODEL4);
        expect(countLoopsInTenthSecond(trs80)).to.be.closeTo(SLOW_LOOPS, 1);
        expect(trs80.readPort(0xFF) & FAST).to.equal(0);
    });

    it("switches with port 0xEC bit 6", () => {
        const trs80 = makeMachine(ModelType.MODEL4);
        trs80.writePort(0xEC, FAST);
        expect(countLoopsInTenthSecond(trs80)).to.be.closeTo(2*SLOW_LOOPS, 1);
        expect(trs80.readPort(0xFF) & FAST).to.equal(FAST);

        trs80.writePort(0xEC, SLOW);
        expect(countLoopsInTenthSecond(trs80)).to.be.closeTo(SLOW_LOOPS, 1);
    });

    it("goes back to slow mode on reset", () => {
        const trs80 = makeMachine(ModelType.MODEL4);
        trs80.writePort(0xEC, FAST);
        trs80.reset();
        expect(countLoopsInTenthSecond(trs80)).to.be.closeTo(SLOW_LOOPS, 1);
    });

    it("keeps its speed across save and restore", () => {
        const trs80 = makeMachine(ModelType.MODEL4);
        trs80.writePort(0xEC, FAST);
        const state = trs80.save();
        trs80.reset();
        trs80.restore(state);
        expect(countLoopsInTenthSecond(trs80)).to.be.closeTo(2*SLOW_LOOPS, 1);
    });

    it("isn't changed by port 0xEC on the Model III", () => {
        const trs80 = makeMachine(ModelType.MODEL3);
        trs80.writePort(0xEC, FAST);
        expect(countLoopsInTenthSecond(trs80)).to.be.closeTo(SLOW_LOOPS, 1);
    });
});

describe("Model 4 timer", () => {
    it("interrupts 30 times a second in slow mode", () => {
        const trs80 = makeMachine(ModelType.MODEL4);
        expect(countTimerInterruptsInOneSecond(trs80)).to.equal(30);
    });

    it("interrupts 60 times a second in fast mode", () => {
        const trs80 = makeMachine(ModelType.MODEL4);
        trs80.writePort(0xEC, FAST);
        expect(countTimerInterruptsInOneSecond(trs80)).to.equal(60);
    });
});
