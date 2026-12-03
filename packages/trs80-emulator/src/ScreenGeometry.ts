import {CGChip, ModelType} from "./Config.js";
import {getScreenModeDimensions, ScreenMode} from "./Trs80Screen.js";
import {assertNever} from "z80-base";
import {
    Font,
    MODEL1A_FONT,
    MODEL1B_FONT,
    MODEL3_ALT_FONT,
    MODEL3_FONT,
    MODEL4_ALT_FONT,
    MODEL4_FONT,
} from "trs80-base";

/**
 * The geometry of the screen for a model and screen mode, in dots and chars.
 */
export interface ScreenGeometry {
    // The raster is the area that the monitor scans, which is fixed per model and 4:3.
    rasterWidthInDots: number;
    rasterHeightInDots: number;
    screenWidthInChars: number;
    screenHeightInChars: number;
    charWidthInDots: number;
    charHeightInDots: number;
}

/**
 * Compute the screen geometry. Each model's monitor scans a fixed raster (512x384 dots for
 * the Model I and III, 640x480 for the Model 4), which the model's native mode fills. Other
 * modes are centered in the raster: the Model 4's 64x16 mode has chars that are 10 dots wide
 * (stretched, like the Model I's) and 24 tall, so it's 640x384 dots with a margin above and below.
 * The text area is always the full width of the raster.
 *
 * @throws Error if the raster width isn't a multiple of the screen width in chars.
 */
export function computeScreenGeometry(modelType: ModelType, screenMode: ScreenMode): ScreenGeometry {
    let rasterWidthInDots: number;
    let rasterHeightInDots: number;
    switch (modelType) {
        case ModelType.MODEL1:
        case ModelType.MODEL3:
            rasterWidthInDots = 512;
            rasterHeightInDots = 384;
            break;

        case ModelType.MODEL4:
            rasterWidthInDots = 640;
            rasterHeightInDots = 480;
            break;

        default:
            assertNever(modelType);
    }

    const {width: screenWidthInChars, height: screenHeightInChars} = getScreenModeDimensions(screenMode);
    let charHeightInDots: number;
    switch (screenMode) {
        case ScreenMode.TEXT_64_BY_16:
            charHeightInDots = 24;
            break;

        case ScreenMode.TEXT_80_BY_24:
            charHeightInDots = 20;
            break;

        default:
            assertNever(screenMode);
    }

    // The shaders bake the char size into an ivec2, so it must be whole.
    const charWidthInDots = rasterWidthInDots / screenWidthInChars;
    if (!Number.isInteger(charWidthInDots)) {
        throw new Error(`Char width of ${charWidthInDots} dots is not an integer (raster width ${rasterWidthInDots}, ` +
            `${screenWidthInChars} chars)`);
    }

    return {
        rasterWidthInDots,
        rasterHeightInDots,
        screenWidthInChars,
        screenHeightInChars,
        charWidthInDots,
        charHeightInDots,
    };
}

/**
 * Get the font for a model, its character generator chip, the screen mode, and the setting
 * of alternate characters. The Model 4 has the Model III's character generator, and its
 * font is as tall as its cells, which are 12 lines in 64x16 and 10 in 80x24, so that no
 * glyph row is stretched.
 */
export function getScreenFont(modelType: ModelType, cgChip: CGChip, screenMode: ScreenMode,
                              alternateCharacters: boolean): Font {
    switch (cgChip) {
        case CGChip.ORIGINAL:
            return MODEL1A_FONT;

        case CGChip.LOWER_CASE:
            switch (modelType) {
                case ModelType.MODEL1:
                    return MODEL1B_FONT;

                case ModelType.MODEL3:
                    return alternateCharacters ? MODEL3_ALT_FONT : MODEL3_FONT;

                case ModelType.MODEL4:
                    switch (screenMode) {
                        case ScreenMode.TEXT_64_BY_16:
                            return alternateCharacters ? MODEL3_ALT_FONT : MODEL3_FONT;

                        case ScreenMode.TEXT_80_BY_24:
                            return alternateCharacters ? MODEL4_ALT_FONT : MODEL4_FONT;

                        default:
                            assertNever(screenMode);
                    }

                default:
                    assertNever(modelType);
            }

        default:
            assertNever(cgChip);
    }
}
