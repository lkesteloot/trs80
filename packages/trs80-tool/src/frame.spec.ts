import {CGChip, ModelType, ScreenMode} from "trs80-emulator";
import {describe, expect, it} from "vitest";
import {FrameRenderer, type ScreenSnapshot} from "./frame.js";

const FOREGROUND = [0xFF, 0xFF, 0xFF];
const BACKGROUND = [0x33, 0x48, 0x43];

/**
 * Make a snapshot of a screen full of spaces in the given mode, with "set" applied to it.
 */
function makeSnapshot(screenMode: ScreenMode, set: (chars: Uint8Array) => void,
                      options: Partial<ScreenSnapshot> = {}): ScreenSnapshot {

    const chars = new Uint8Array(screenMode === ScreenMode.TEXT_64_BY_16 ? 64*16 : 80*24).fill(32);
    set(chars);
    return {chars, screenMode, expanded: false, alternate: false, inverse: false, ...options};
}

/**
 * Render a snapshot and return a function that tells whether a dot in the frame is foreground.
 */
function renderToDots(renderer: FrameRenderer, snapshot: ScreenSnapshot): (x: number, y: number) => boolean {
    const out = new Uint8Array(renderer.width*renderer.height*3);
    renderer.render(snapshot, out);
    return (x, y) => {
        const o = (y*renderer.width + x)*3;
        const color = [out[o], out[o + 1], out[o + 2]];
        expect(color).to.eql(color[0] === FOREGROUND[0] ? FOREGROUND : BACKGROUND);
        return color[0] === FOREGROUND[0];
    };
}

/**
 * Count the foreground dots in a rectangle of the frame.
 */
function countForeground(isOn: (x: number, y: number) => boolean, x0: number, y0: number,
                         width: number, height: number): number {

    let count = 0;
    for (let y = y0; y < y0 + height; y++) {
        for (let x = x0; x < x0 + width; x++) {
            if (isOn(x, y)) {
                count++;
            }
        }
    }
    return count;
}

describe("FrameRenderer", () => {
    it("sizes the frame by model", () => {
        const model3 = new FrameRenderer(ModelType.MODEL3, CGChip.LOWER_CASE);
        expect(model3.width).to.equal(532);
        expect(model3.height).to.equal(404);
        const model4 = new FrameRenderer(ModelType.MODEL4, CGChip.LOWER_CASE);
        expect(model4.width).to.equal(664);
        expect(model4.height).to.equal(504);
    });

    it("draws a graphics char in the right cell of a Model III", () => {
        const renderer = new FrameRenderer(ModelType.MODEL3, CGChip.LOWER_CASE);
        const isOn = renderToDots(renderer,
            makeSnapshot(ScreenMode.TEXT_64_BY_16, chars => chars[3*64 + 5] = 0xBF));
        // Cells are 8x24 dots, with a 10 dot margin.
        expect(countForeground(isOn, 10 + 5*8, 10 + 3*24, 8, 24)).to.equal(8*24);
        // The whole frame has only that cell.
        expect(countForeground(isOn, 0, 0, renderer.width, renderer.height)).to.equal(8*24);
    });

    it("draws a graphics char in the right cell of a Model 4 in 80x24", () => {
        const renderer = new FrameRenderer(ModelType.MODEL4, CGChip.LOWER_CASE);
        const isOn = renderToDots(renderer,
            makeSnapshot(ScreenMode.TEXT_80_BY_24, chars => chars[7*80 + 12] = 0xBF));
        // Cells are 8x20 dots, filling the 640x480 raster, with a 12 dot margin.
        expect(countForeground(isOn, 12 + 12*8, 12 + 7*20, 8, 20)).to.equal(8*20);
        expect(countForeground(isOn, 0, 0, renderer.width, renderer.height)).to.equal(8*20);
    });

    it("centers the Model 4's 64x16 mode vertically", () => {
        const renderer = new FrameRenderer(ModelType.MODEL4, CGChip.LOWER_CASE);
        const isOn = renderToDots(renderer, makeSnapshot(ScreenMode.TEXT_64_BY_16, chars => {
            chars[0] = 0xBF;
            chars[15*64 + 63] = 0xBF;
        }));
        // Cells are 10x24 dots, in a 384 dot tall text area with a 48 dot margin above and below.
        expect(countForeground(isOn, 12, 12 + 48, 10, 24)).to.equal(10*24);
        expect(countForeground(isOn, 12 + 63*10, 12 + 48 + 15*24, 10, 24)).to.equal(10*24);
        expect(countForeground(isOn, 0, 0, renderer.width, renderer.height)).to.equal(2*10*24);
    });

    it("doubles the width in expanded mode and skips the odd columns", () => {
        const renderer = new FrameRenderer(ModelType.MODEL3, CGChip.LOWER_CASE);
        const isOn = renderToDots(renderer, makeSnapshot(ScreenMode.TEXT_64_BY_16, chars => {
            chars[2*64 + 4] = 0xBF;
            chars[2*64 + 5] = 0xBF;
            chars[4*64 + 7] = 0xBF;
        }, {expanded: true}));
        // The char in even column 4 covers columns 4 and 5.
        expect(countForeground(isOn, 10 + 4*8, 10 + 2*24, 16, 24)).to.equal(16*24);
        // The one in odd column 7 is never drawn.
        expect(countForeground(isOn, 0, 0, renderer.width, renderer.height)).to.equal(16*24);
    });

    it("draws chars with bit 7 set in inverse video", () => {
        const renderer = new FrameRenderer(ModelType.MODEL3, CGChip.LOWER_CASE);
        const normal = renderToDots(renderer,
            makeSnapshot(ScreenMode.TEXT_64_BY_16, chars => chars[0] = 0xA0));
        // Without inverse video 0xA0 is a graphics block with a single 4x8 block lit.
        expect(countForeground(normal, 0, 0, renderer.width, renderer.height)).to.equal(4*8);
        const inverse = renderToDots(renderer,
            makeSnapshot(ScreenMode.TEXT_64_BY_16, chars => chars[0] = 0xA0, {inverse: true}));
        // With it, 0xA0 is an inverted space.
        expect(countForeground(inverse, 10, 10, 8, 24)).to.equal(8*24);
    });
});
