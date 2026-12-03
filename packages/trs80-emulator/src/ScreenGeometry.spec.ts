import {describe, expect, it} from "vitest";
import {CGChip, ModelType} from "./Config.js";
import {computeScreenGeometry, getScreenFont} from "./ScreenGeometry.js";
import {ScreenMode} from "./Trs80Screen.js";

describe("getScreenFont", () => {
    const MODES: [ModelType, ScreenMode][] = [
        [ModelType.MODEL1, ScreenMode.TEXT_64_BY_16],
        [ModelType.MODEL3, ScreenMode.TEXT_64_BY_16],
        [ModelType.MODEL4, ScreenMode.TEXT_64_BY_16],
        [ModelType.MODEL4, ScreenMode.TEXT_80_BY_24],
    ];

    for (const [modelType, screenMode] of MODES) {
        it("fits the cell on model " + modelType + " in mode " + screenMode, () => {
            // Each font row is half a scan line, so no row is stretched more than another.
            const geometry = computeScreenGeometry(modelType, screenMode);
            for (const alternate of [false, true]) {
                const font = getScreenFont(modelType, CGChip.LOWER_CASE, screenMode, alternate);
                expect(font.height).to.equal(geometry.charHeightInDots);
            }
        });
    }
});
