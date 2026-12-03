import {describe, expect, it} from "vitest";
import {ModelType} from "./Config.js";
import {Keyboard, TRS80_MODEL_1_AND_3_KEYBOARD_BEGIN, TRS80_MODEL_4_KEYBOARD_BEGIN} from "./Keyboard.js";

// Tests for the keyboard's text simulation.

// Address that reads the keyboard byte holding the Shift key.
const SHIFT_ADDRESS = TRS80_MODEL_1_AND_3_KEYBOARD_BEGIN + 0x80;
const SHIFT_BIT = 0x01;

/**
 * Type the text on a keyboard of this model and return whether Shift was down for the first
 * key press, and which of the keyboard's data bytes (at the given address) it set.
 */
function firstKeyPress(modelType: ModelType, text: string, keyAddress: number): {shift: boolean, keys: number} {
    const keyboard = new Keyboard();
    keyboard.setModelType(modelType);
    keyboard.simulateKeyboardText(text);

    // Reading dequeues the first press, which may come after a step that only changes Shift.
    // Each read here is past the previous step's hold time.
    let clock = 1;
    let keys = keyboard.readKeyboard(keyAddress, clock);
    while (keys === 0 && keyboard.keyQueue.length > 0) {
        clock += 200_000;
        keys = keyboard.readKeyboard(keyAddress, clock);
    }
    const shift = (keyboard.readKeyboard(SHIFT_ADDRESS, clock) & SHIFT_BIT) !== 0;
    return {shift, keys};
}

describe("simulateKeyboardText", () => {
    // The "D" key is bit 4 of the first keyboard byte.
    const D_ADDRESS = TRS80_MODEL_1_AND_3_KEYBOARD_BEGIN + 0x01;
    const D_BIT = 0x10;

    it("presses Shift for capitals on the Model III", () => {
        const capital = firstKeyPress(ModelType.MODEL3, "D", D_ADDRESS);
        expect(capital.keys).to.equal(D_BIT);
        expect(capital.shift).to.equal(true);
        expect(firstKeyPress(ModelType.MODEL3, "d", D_ADDRESS).shift).to.equal(false);
    });
    it("presses Shift for capitals on the Model 4", () => {
        expect(firstKeyPress(ModelType.MODEL4, "D", D_ADDRESS).shift).to.equal(true);
    });
    it("swaps the case of letters on the Model I", () => {
        // An unshifted letter is a capital on a Model I, and Shift gives lowercase.
        const capital = firstKeyPress(ModelType.MODEL1, "D", D_ADDRESS);
        expect(capital.keys).to.equal(D_BIT);
        expect(capital.shift).to.equal(false);
        const lowercase = firstKeyPress(ModelType.MODEL1, "d", D_ADDRESS);
        expect(lowercase.keys).to.equal(D_BIT);
        expect(lowercase.shift).to.equal(true);
    });
    it("leaves other characters alone on the Model I", () => {
        // "1" is bit 1 of the fifth keyboard byte, unshifted. "!" is the same key shifted.
        const one = firstKeyPress(ModelType.MODEL1, "1", TRS80_MODEL_1_AND_3_KEYBOARD_BEGIN + 0x10);
        expect(one.keys).to.equal(0x02);
        expect(one.shift).to.equal(false);
        expect(firstKeyPress(ModelType.MODEL1, "!", TRS80_MODEL_1_AND_3_KEYBOARD_BEGIN + 0x10).shift).to.equal(true);
    });
    it("doesn't swap keys sent to keyEvent() on the Model I", () => {
        const keyboard = new Keyboard();
        keyboard.setModelType(ModelType.MODEL1);
        keyboard.keyEvent("D", true);
        keyboard.readKeyboard(D_ADDRESS, 1);
        expect((keyboard.readKeyboard(SHIFT_ADDRESS, 1) & SHIFT_BIT) !== 0).to.equal(true);
    });
});

describe("key timing", () => {
    // The "D" key is bit 4 of the first keyboard byte. Break is in the row at 0x3840.
    const D_ADDRESS = TRS80_MODEL_1_AND_3_KEYBOARD_BEGIN + 0x01;
    const D_BIT = 0x10;
    const BREAK_ROW_ADDRESS = TRS80_MODEL_1_AND_3_KEYBOARD_BEGIN + 0x40;

    it("holds typed keys until a read of their row sees them", () => {
        const keyboard = new Keyboard();
        keyboard.simulateKeyboardText("d");
        // A Break check dequeues the press but can't see it.
        keyboard.readKeyboard(BREAK_ROW_ADDRESS, 1);
        // Much later the scanner sees it, and it's held from then on.
        expect(keyboard.readKeyboard(D_ADDRESS, 1_000_000)).to.equal(D_BIT);
        expect(keyboard.readKeyboard(D_ADDRESS, 1_090_000)).to.equal(D_BIT);
        expect(keyboard.readKeyboard(D_ADDRESS, 1_110_000)).to.equal(0);
        expect(keyboard.keyQueue.length).to.equal(0);
    });
    it("doesn't wait forever for host key events that nothing reads", () => {
        const keyboard = new Keyboard();
        keyboard.keyEvent("d", true);
        keyboard.keyEvent("d", false);
        keyboard.readKeyboard(BREAK_ROW_ADDRESS, 1);
        // The press timed out unseen, so this read takes the release.
        expect(keyboard.readKeyboard(D_ADDRESS, 200_000)).to.equal(0);
    });
});

describe("forced Shift", () => {
    // The "D" key is bit 4 of row 0, and ":" is bit 2 of row 5.
    const D_ADDRESS = TRS80_MODEL_1_AND_3_KEYBOARD_BEGIN + 0x01;
    const D_BIT = 0x10;
    const COLON_ADDRESS = TRS80_MODEL_1_AND_3_KEYBOARD_BEGIN + 0x20;
    const COLON_BIT = 0x04;

    /** Whether the machine sees Shift down at this clock. */
    function isShiftDown(keyboard: Keyboard, clock: number): boolean {
        return (keyboard.readKeyboard(SHIFT_ADDRESS, clock) & SHIFT_BIT) !== 0;
    }

    it("presses Shift before a key that needs it", () => {
        const keyboard = new Keyboard();
        keyboard.simulateKeyboardText("D");
        // The first step only presses Shift.
        expect(isShiftDown(keyboard, 1)).to.equal(true);
        expect(keyboard.readKeyboard(D_ADDRESS, 1)).to.equal(0);
        // The next one presses the key, with Shift still down.
        expect(keyboard.readKeyboard(D_ADDRESS, 200_000)).to.equal(D_BIT);
        expect(isShiftDown(keyboard, 200_000)).to.equal(true);
    });
    it("lifts a held Shift before a key that needs it up", () => {
        // On a PC keyboard ":" is Shift-semicolon, but on the TRS-80 it's unshifted.
        const keyboard = new Keyboard();
        keyboard.keyEvent("Shift", true);
        keyboard.keyEvent(":", true);
        expect(isShiftDown(keyboard, 1)).to.equal(true);
        // The next step only lifts Shift.
        expect(isShiftDown(keyboard, 200_000)).to.equal(false);
        expect(keyboard.readKeyboard(COLON_ADDRESS, 200_000)).to.equal(0);
        // Then the key goes down, with Shift still up.
        expect(keyboard.readKeyboard(COLON_ADDRESS, 400_000)).to.equal(COLON_BIT);
        expect(isShiftDown(keyboard, 400_000)).to.equal(false);
    });
    it("lets go of a forced Shift when the host's Shift is released", () => {
        const keyboard = new Keyboard();
        keyboard.keyEvent("Shift", true);
        keyboard.keyEvent("D", true);
        keyboard.keyEvent("D", false);
        keyboard.keyEvent("Shift", false);
        expect(keyboard.readKeyboard(D_ADDRESS, 1)).to.equal(0);
        expect(keyboard.readKeyboard(D_ADDRESS, 200_000)).to.equal(D_BIT);
        // Releasing the letter keeps Shift down.
        expect(keyboard.readKeyboard(D_ADDRESS, 400_000)).to.equal(0);
        expect(isShiftDown(keyboard, 400_000)).to.equal(true);
        // Releasing Shift lets go of it.
        expect(isShiftDown(keyboard, 600_000)).to.equal(false);
    });
    it("takes no extra step when Shift is already right", () => {
        const keyboard = new Keyboard();
        keyboard.simulateKeyboardText("d");
        expect(keyboard.readKeyboard(D_ADDRESS, 1)).to.equal(D_BIT);
        expect(isShiftDown(keyboard, 1)).to.equal(false);
    });
});

describe("Model 4 keys", () => {
    // Row 7 holds Shift, CTRL, CAPS, F1, F2, and F3, and the C key is bit 3 of row 0.
    const ROW_7_ADDRESS = TRS80_MODEL_4_KEYBOARD_BEGIN + 0x80;
    const ROW_0_ADDRESS = TRS80_MODEL_4_KEYBOARD_BEGIN + 0x01;
    const KEYS: [string, number][] = [["Control", 0x04], ["CapsLock", 0x08], ["F1", 0x10], ["F2", 0x20], ["F3", 0x40]];

    /** Make a keyboard of this model. */
    function makeKeyboard(modelType: ModelType): Keyboard {
        const keyboard = new Keyboard();
        keyboard.setModelType(modelType);
        return keyboard;
    }

    for (const [key, bit] of KEYS) {
        it("presses and releases " + key + " on the Model 4", () => {
            const keyboard = makeKeyboard(ModelType.MODEL4);
            keyboard.keyEvent(key, true);
            keyboard.keyEvent(key, false);
            expect(keyboard.readKeyboard(ROW_7_ADDRESS, 1)).to.equal(bit);
            // Past the hold time, so the release is taken.
            expect(keyboard.readKeyboard(ROW_7_ADDRESS, 200_000)).to.equal(0);
        });
        it("ignores " + key + " on the Model III", () => {
            const keyboard = makeKeyboard(ModelType.MODEL3);
            keyboard.keyEvent(key, true);
            expect(keyboard.keyQueue.length).to.equal(0);
            expect(keyboard.readKeyboard(ROW_7_ADDRESS, 1)).to.equal(0);
        });
    }
    it("keeps CTRL down with a lowercase letter", () => {
        const keyboard = makeKeyboard(ModelType.MODEL4);
        keyboard.keyEvent("Control", true);
        keyboard.keyEvent("c", true);
        // The first read takes CTRL, and a later one takes the letter.
        expect(keyboard.readKeyboard(ROW_7_ADDRESS, 1)).to.equal(0x04);
        expect(keyboard.readKeyboard(ROW_7_ADDRESS, 200_000)).to.equal(0x04);
        expect(keyboard.readKeyboard(ROW_0_ADDRESS, 200_000)).to.equal(0x08);
    });
});
