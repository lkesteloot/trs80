import {describe, expect, it} from "vitest";
import {TRS80_MODEL_1_AND_3_SCREEN_BEGIN, TRS80_MODEL_1_AND_3_SCREEN_SIZE} from "trs80-base";
import {CassettePlayer} from "./CassettePlayer.js";
import {Config, ModelType} from "./Config.js";
import {Keyboard} from "./Keyboard.js";
import {SilentSoundPlayer} from "./SoundPlayer.js";
import {Trs80} from "./Trs80.js";
import {model1ScreenCodeToModel3, ScreenMode, Trs80Screen} from "./Trs80Screen.js";

// Tests for Trs80Screen.getScreenshot() and Trs80Screen.displayScreenshot().

const SCREEN_SIZE = TRS80_MODEL_1_AND_3_SCREEN_SIZE;
const MODEL_4_SCREEN_SIZE = 80*24;
const model4Config = Config.makeDefault().edit().withModelType(ModelType.MODEL4).build();

/**
 * Make a machine with a fresh screen.
 */
function makeMachine(config: Config): {trs80: Trs80, screen: Trs80Screen} {
    const screen = new Trs80Screen();
    const trs80 = new Trs80(config, screen, new Keyboard(), new CassettePlayer(), new SilentSoundPlayer());
    return {trs80, screen};
}

/**
 * Put the screen contents into a machine, take a screenshot, and return it.
 */
function makeScreenshot(screen: number[], expanded = false, config = Config.makeDefault()): string {
    const machine = makeMachine(config);
    for (let i = 0; i < SCREEN_SIZE; i++) {
        machine.trs80.writeMemory(TRS80_MODEL_1_AND_3_SCREEN_BEGIN + i, screen[i]);
    }
    // Set the screen mode the way a program would. On the Model III, bit 3 clear selects the
    // alternate (Katakana) characters, so set it to stay in the normal ones.
    if (config.modelType === ModelType.MODEL1) {
        machine.trs80.writePort(0xFF, expanded ? 0x08 : 0x00);
    } else {
        machine.trs80.writePort(0xEC, expanded ? 0x0C : 0x08);
    }
    return machine.screen.getScreenshot();
}

/**
 * Decode the screenshot into a fresh screen.
 */
function displayScreenshot(screenshot: string, config = Config.makeDefault()): Trs80Screen {
    const screen = new Trs80Screen();
    screen.setConfig(config);
    screen.displayScreenshot(screenshot);
    return screen;
}

/**
 * Get the characters shown on the screen, as an array.
 */
function chars(screen: Trs80Screen): number[] {
    return Array.from(screen.getDisplayedChars());
}

/**
 * Check that the screen survives a round trip through a screenshot.
 */
function expectRoundTrip(screen: number[], expanded = false): void {
    const decoded = displayScreenshot(makeScreenshot(screen, expanded));
    expect(chars(decoded)).to.eql(screen);
    expect(decoded.isExpandedCharacters()).to.equal(expanded);
}

/**
 * Make a screen from a list of (value, count) runs, padded with spaces.
 */
function makeScreen(runs: [number, number][]): number[] {
    const screen: number[] = [];
    for (const [value, count] of runs) {
        for (let i = 0; i < count; i++) {
            screen.push(value);
        }
    }
    while (screen.length < SCREEN_SIZE) {
        screen.push(32);
    }
    return screen;
}

/**
 * Small deterministic random number generator, so failures are reproducible.
 */
function makeRandom(seed: number): () => number {
    return () => {
        seed = (seed*1103515245 + 12345) & 0x7FFFFFFF;
        return seed/0x80000000;
    };
}

describe("screenshot round trip", () => {
    it("blank screen", () => {
        expectRoundTrip(makeScreen([]));
    });
    it("expanded mode", () => {
        expectRoundTrip(makeScreen([[65, 10]]), true);
    });
    it("all literals", () => {
        const screen = new Array<number>(SCREEN_SIZE);
        for (let i = 0; i < SCREEN_SIZE; i++) {
            screen[i] = 33 + i % 95;
        }
        expectRoundTrip(screen);
    });
    it("run of every non-literal value", () => {
        const screen = new Array<number>(SCREEN_SIZE);
        for (let i = 0; i < SCREEN_SIZE; i++) {
            const value = Math.floor(i/4);
            screen[i] = value > 32 && value < 128 ? 0 : value;
        }
        expectRoundTrip(screen);
    });
    it("run longer than 255", () => {
        expectRoundTrip(makeScreen([[0x80, 600], [65, 1]]));
    });
    it("run whose count equals the next byte", () => {
        // This used to increment the "A" instead of starting a run of spaces.
        expectRoundTrip(makeScreen([[32, 32], [65, 1], [32, 5], [66, 1]]));
    });
    it("graphics run whose count equals the next byte", () => {
        expectRoundTrip(makeScreen([[32, 129], [65, 1], [129, 3], [66, 1]]));
    });
    it("run of 255 followed by literal and same value", () => {
        expectRoundTrip(makeScreen([[0xBF, 255], [65, 1], [0xBF, 2]]));
    });
    it("random screens", () => {
        const random = makeRandom(1);
        for (let iteration = 0; iteration < 1000; iteration++) {
            const runs: [number, number][] = [];
            let length = 0;
            while (length < SCREEN_SIZE) {
                const value = Math.floor(random()*256);
                const count = random() < 0.5 ? 1 : Math.floor(random()*300) + 1;
                runs.push([value, count]);
                length += count;
            }
            expectRoundTrip(makeScreen(runs).slice(0, SCREEN_SIZE));
        }
    });
});

describe("screenshot decoding", () => {
    it("empty string is blank", () => {
        expect(chars(displayScreenshot(""))).to.eql(makeScreen([]));
    });
    it("short screenshot is padded", () => {
        const screenshot = "0:" + btoa(String.fromCharCode(0, 65, 66));
        expect(chars(displayScreenshot(screenshot))).to.eql(makeScreen([[65, 1], [66, 1]]));
    });
    it("missing count is padded", () => {
        const screenshot = "0:" + btoa(String.fromCharCode(0, 65, 0x80));
        expect(chars(displayScreenshot(screenshot))).to.eql(makeScreen([[65, 1]]));
    });
    it("long screenshot is clipped", () => {
        const screenshot = "0:" + btoa(String.fromCharCode(0, 0x80, 255, 0x80, 255, 0x80, 255, 0x80, 255, 0x80, 255));
        expect(chars(displayScreenshot(screenshot))).to.eql(makeScreen([[0x80, SCREEN_SIZE]]));
    });
});

describe("Model I screenshots", () => {
    const model1 = Config.makeDefault().edit().withModelType(ModelType.MODEL1).build();

    it("converts the Level II ROM's capitals and the high graphics", () => {
        const screen = makeScreen([[0x00, 1], [0x08, 1], [0x1F, 1], [0x20, 1], [0x41, 1], [0x7F, 1],
            [0x80, 1], [0xBF, 1], [0xC0, 1], [0xFF, 1]]);
        const decoded = displayScreenshot(makeScreenshot(screen, false, model1));
        expect(chars(decoded).slice(0, 10)).to.eql([0x40, 0x48, 0x5F, 0x20, 0x41, 0x7F, 0x80, 0xBF, 0x80, 0xBF]);
    });
    it("leaves a Model III screen alone", () => {
        const screen = makeScreen([[0x00, 1], [0xC0, 1]]);
        expect(chars(displayScreenshot(makeScreenshot(screen)))).to.eql(screen);
    });
    it("keeps the expanded mode flag", () => {
        const decoded = displayScreenshot(makeScreenshot(makeScreen([[0x01, 3]]), true, model1));
        expect(decoded.isExpandedCharacters()).to.equal(true);
        expect(chars(decoded).slice(0, 3)).to.eql([0x41, 0x41, 0x41]);
    });
    it("converts single codes", () => {
        expect(model1ScreenCodeToModel3(0x1F)).to.equal(0x5F);
        expect(model1ScreenCodeToModel3(0x20)).to.equal(0x20);
        expect(model1ScreenCodeToModel3(0xBF)).to.equal(0xBF);
        expect(model1ScreenCodeToModel3(0xC0)).to.equal(0x80);
    });
});

describe("screenshot versions", () => {
    it("writes version 0 for a plain 64x16 screen", () => {
        const screenshot = makeScreenshot(makeScreen([[65, 3]]));
        expect(screenshot.startsWith("0:")).to.equal(true);
        expect(atob(screenshot.substring(2)).charCodeAt(0)).to.equal(0);
    });
    it("writes version 0 for an expanded 64x16 screen", () => {
        const screenshot = makeScreenshot(makeScreen([[65, 3]]), true);
        expect(screenshot.startsWith("0:")).to.equal(true);
        expect(atob(screenshot.substring(2)).charCodeAt(0)).to.equal(1);
    });
    it("round trips an 80x24 Model 4 screen", () => {
        const {screen} = makeMachine(model4Config);
        const expected: number[] = [];
        for (let i = 0; i < MODEL_4_SCREEN_SIZE; i++) {
            const value = 33 + i % 95;
            expected.push(value);
            screen.writeChar(i, value);
        }
        screen.setScreenMode(ScreenMode.TEXT_80_BY_24);
        const screenshot = screen.getScreenshot();
        expect(screenshot.startsWith("1:")).to.equal(true);

        const decoded = displayScreenshot(screenshot, model4Config);
        expect(decoded.getScreenMode()).to.equal(ScreenMode.TEXT_80_BY_24);
        expect(chars(decoded)).to.eql(expected);
        expect(decoded.isExpandedCharacters()).to.equal(false);
        expect(decoded.getInverseVideo()).to.equal(false);
        expect(decoded.isAlternateCharacters()).to.equal(false);
    });
    it("round trips inverse video", () => {
        const {screen} = makeMachine(model4Config);
        screen.writeChar(0, 0xC1);
        screen.setInverseVideo(true);
        const screenshot = screen.getScreenshot();
        expect(screenshot.startsWith("1:")).to.equal(true);

        const decoded = displayScreenshot(screenshot, model4Config);
        expect(decoded.getInverseVideo()).to.equal(true);
        expect(decoded.isAlternateCharacters()).to.equal(false);
        expect(decoded.getScreenMode()).to.equal(ScreenMode.TEXT_64_BY_16);
        expect(chars(decoded)[0]).to.equal(0xC1);
    });
    it("writes version 0 when inverse video and alternate characters change nothing", () => {
        const {screen} = makeMachine(model4Config);
        screen.writeChar(0, 0x41);
        screen.writeChar(1, 0x81);
        screen.setAlternateCharacters(true);
        expect(screen.getScreenshot().startsWith("0:")).to.equal(true);
        screen.writeChar(1, 0x41);
        screen.setInverseVideo(true);
        expect(screen.getScreenshot().startsWith("0:")).to.equal(true);
    });
    it("round trips alternate characters and expanded mode", () => {
        const {screen} = makeMachine(model4Config);
        screen.writeChar(0, 0xC1);
        screen.setAlternateCharacters(true);
        screen.setExpandedCharacters(true);
        const screenshot = screen.getScreenshot();
        expect(screenshot.startsWith("1:")).to.equal(true);

        const decoded = displayScreenshot(screenshot, model4Config);
        expect(decoded.isAlternateCharacters()).to.equal(true);
        expect(decoded.isExpandedCharacters()).to.equal(true);
        expect(decoded.getInverseVideo()).to.equal(false);
    });
    it("captures what's displayed when the start address is not zero", () => {
        const {trs80, screen} = makeMachine(model4Config);
        for (let i = 0; i < 1024; i++) {
            screen.writeChar(i, 65);
            screen.writeChar(1024 + i, 66);
        }
        trs80.writePort(0x88, 12);
        trs80.writePort(0x89, 4);
        const screenshot = screen.getScreenshot();

        const decoded = displayScreenshot(screenshot, model4Config);
        expect(chars(decoded)).to.eql(new Array<number>(1024).fill(66));
        // The start address is back at 0, so the characters are at the start of video memory.
        expect(decoded.readChar(0)).to.equal(66);
        expect(decoded.readChar(1023)).to.equal(66);
    });
    it("resets the start address when displaying a screenshot", () => {
        const {trs80, screen} = makeMachine(model4Config);
        const screenshot = makeScreenshot(makeScreen([[65, 1]]));
        trs80.writePort(0x88, 12);
        trs80.writePort(0x89, 4);
        screen.displayScreenshot(screenshot);
        expect(chars(screen)).to.eql(makeScreen([[65, 1]]));
    });
    it("throws on an unknown version", () => {
        expect(() => displayScreenshot("2:" + btoa(String.fromCharCode(0, 65)))).to.throw();
    });
});
