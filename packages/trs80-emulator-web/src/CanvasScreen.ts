import {Trs80WebScreen} from "./Trs80WebScreen.js";
import {CGChip, Config, DisplayType, ModelType, Phosphor, ScreenMode, Trs80ScreenState, VIDEO_MEMORY_SIZE} from "trs80-emulator";
import {assertNever, toHexByte} from "z80-base";
import {
    MODEL1A_FONT,
    MODEL1B_FONT,
    MODEL3_ALT_FONT,
    MODEL3_FONT,
    MODEL4_ALT_FONT,
    MODEL4_FONT,
    TRS80_CHAR_WIDTH_IN_BLOCKS,
    TRS80_CHAR_HEIGHT_IN_BLOCKS,
    TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_CHARS,
    TRS80_MODEL_1_AND_3_SCREEN_HEIGHT_IN_CHARS,
    TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_BLOCKS,
    TRS80_MODEL_1_AND_3_SCREEN_HEIGHT_IN_BLOCKS,
    TRS80_MODEL_4_SCREEN_WIDTH_IN_CHARS,
    TRS80_MODEL_4_SCREEN_HEIGHT_IN_CHARS,
} from "trs80-base";
import {SimpleEventDispatcher} from "strongly-typed-events";
import {FlipCard, FlipCardSide} from "./FlipCard.js";
import {g_amber_blue, g_amber_green, g_amber_red} from "./amber.js";
import {g_p4_blue, g_p4_green, g_p4_red} from "./p4.js";
import {g_green2_blue, g_green2_green, g_green2_red} from "./green2.js";
import {ScreenSize, ScreenSizeProvider} from "./ScreenSize.js";

/**
 * These are the units used in this file, from largest to smallest:
 *
 * - Raster: The area the monitor scans, which is fixed per model and is 4:3. It's 512x384
 *   dots on the Model I and III, and 640x480 dots on the Model 4. The text area is always
 *   the full width of the raster and is centered in it. Each model's native mode fills the
 *   raster. The Model 4's 64x16 mode doesn't fill its height, so it has extra margin above
 *   and below, and its chars are 10 dots wide (the 8-texel font stretched, as on the Model I).
 * - Char: A character position. The screen is 64x16 chars, or 80x24 on the Model 4.
 * - Block: A TRS-80 graphics block, the 2x3 cells that make up a graphics character. The
 *   screen is 128x48 blocks, or 160x72.
 * - Dot: The square rendering unit that the CRT passes work in. A char is 8x24 dots, or
 *   8x20 in 80x24 mode, or 10x24 in the Model 4's 64x16 mode. A real character is 12
 *   scanlines tall (10 in 80x24 mode), but the font doubles each row, so one scanline is
 *   two dots tall and our dots are square. The Model I's characters are 6 scanned dots
 *   wide, which we stretch to 8.
 * - Font texel: One texel of the font sheet and of the raw screen texture, which is
 *   font.width x font.height per char. That's the same as a dot except on the Model I,
 *   whose font is 6 texels wide. Used only in the first pass (DRAW_CHARS) and for the
 *   size of the raw texture.
 * - Canvas pixel: A pixel of the canvas itself. This is a device pixel (such as retina)
 *   when the device pixel ratio is used, and is the unit of the canvas's width and height.
 * - CSS pixel: A pixel as described by CSS px.
 *
 * Sizes and scales are named for their units, like charHeightInDots or dotWidthInCssPixels
 * (the width of a dot in CSS pixels, which is also its height since dots are square), even
 * when they're only scale factors. The size of the screen is set by its text width, which is
 * the width of the raster in CSS pixels.
 */

const TIME_RENDERING = false;
let TIME_BANNER: HTMLElement | undefined = undefined;

const CAMERA_NODE_ID = "trs80_emulator_web_camera_id";

// Standard deviations of the blurs.
const HORIZONTAL_BLUR_IN_DOTS = 0.72;
const VERTICAL_BLUR_IN_DOTS = 0.20;
const HALATION_BLUR_IN_DOTS = 1.5;
// Resolution at which halation is computed. The halation blur is several dots wide, so it
// doesn't need the full canvas resolution.
const DOT_WIDTH_IN_HALATION_TEXELS = 1;
// In texels of the camera texture.
const REFLECTION_BLUR_IN_TEXELS = 3;

// Switch between display modes automatically to test interfaces that don't have a
// control panel.
const AUTO_TOGGLE_DISPLAY_TYPE = false;

const DEMO_MODE_ENABLED = false;
enum DemoMode {
    OFF,

    CRT_CURVATURE,
    SCANLINES,
    DOT_BLUR,
    PHOSPHOR,
    SCANLINE_BLOOM,
    HALATION,
    BLACKPOINT,
    VIGNETTE,
    REFLECTION,

    ZOOM,
    ALL,
}

/**
 * The geometry of the screen for a model and screen mode, in dots and chars.
 */
interface ScreenGeometry {
    // The raster is the area that the monitor scans, which is fixed per model and 4:3.
    rasterWidthInDots: number;
    rasterHeightInDots: number;
    screenWidthInChars: number;
    screenHeightInChars: number;
    charWidthInDots: number;
    charHeightInDots: number;
}

/**
 * The model whose monitor and character generator show the specified mode. Only a Model 4 has
 * the 80x24 mode, so a screen configured as another model (such as a thumbnail showing a Model 4
 * screenshot) is drawn as a Model 4 while it's in that mode.
 */
function getDisplayModelType(modelType: ModelType, screenMode: ScreenMode): ModelType {
    switch (screenMode) {
        case ScreenMode.TEXT_64_BY_16:
            return modelType;

        case ScreenMode.TEXT_80_BY_24:
            return ModelType.MODEL4;

        default:
            assertNever(screenMode);
    }
}

/**
 * Compute the screen geometry. Each model's monitor scans a fixed raster (512x384 dots for
 * the Model I and III, 640x480 for the Model 4), which the model's native mode fills. Other
 * modes are centered in the raster: the Model 4's 64x16 mode has chars that are 10 dots wide
 * (stretched, like the Model I's) and 24 tall, so it's 640x384 dots with a margin above and below.
 * The text area is always the full width of the raster. The raster is that of the model that
 * displays the mode (see {@link getDisplayModelType}).
 *
 * @throws Error if the raster width isn't a multiple of the screen width in chars.
 */
function computeScreenGeometry(modelType: ModelType, screenMode: ScreenMode): ScreenGeometry {
    let rasterWidthInDots: number;
    let rasterHeightInDots: number;
    const displayModelType = getDisplayModelType(modelType, screenMode);
    switch (displayModelType) {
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
            assertNever(displayModelType);
    }

    let screenWidthInChars: number;
    let screenHeightInChars: number;
    let charHeightInDots: number;
    switch (screenMode) {
        case ScreenMode.TEXT_64_BY_16:
            screenWidthInChars = TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_CHARS;
            screenHeightInChars = TRS80_MODEL_1_AND_3_SCREEN_HEIGHT_IN_CHARS;
            charHeightInDots = 24;
            break;

        case ScreenMode.TEXT_80_BY_24:
            screenWidthInChars = TRS80_MODEL_4_SCREEN_WIDTH_IN_CHARS;
            screenHeightInChars = TRS80_MODEL_4_SCREEN_HEIGHT_IN_CHARS;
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

export const AUTHENTIC_BACKGROUND = "#334843";
export const BLACK_BACKGROUND = "#000000";

// Corner radius of the screen, as a fraction of the text width. This was 8 Model III dots.
const BORDER_RADIUS_FRACTION = 8/512;

// Padding around the text area when there's no frame, as a fraction of the text width.
// These were 10 and 30 Model III dots.
const SIMPLE_PADDING_FRACTION = 10/512;
const AUTHENTIC_PADDING_FRACTION = 30/512;

// Size of the texture holding video memory. It's all of it, since the CRTC's start address
// can show any part. Characters are in memory order, 64 per row (which divides the size).
const MEMORY_TEXTURE_WIDTH = 64;
const MEMORY_TEXTURE_HEIGHT = VIDEO_MEMORY_SIZE/MEMORY_TEXTURE_WIDTH;

const DEFAULT_CRT_CURVATURE = 0.06;
const DEFAULT_SCANLINES = 1;
const DEFAULT_SCANLINE_BLOOM = 0.55;
const DEFAULT_PHOSPHOR = 1;
const DEFAULT_HALATION = 0.4;
const DEFAULT_BLACKPOINT = 0.06;
const DEFAULT_VIGNETTE = 0.12;
const DEFAULT_REFLECTION = 0.10;
const DEFAULT_ZOOM = 1;
const ZOOM_POINTS = [
    [0.5, 0.5],
    [0.2, 0.2],
    [0.2, 0.8],
];

// Modifier keys required for demo mode.
function demoModifierKeys(event: KeyboardEvent | MouseEvent): boolean {
    return event.shiftKey && event.ctrlKey && !event.metaKey && !event.altKey;
}

// Clamp value to min and max.
function clamp(min: number, value: number, max: number): number {
    return Math.min(Math.max(value, min), max);
}

/**
 * Describes the color of the screen (phosphor and glass).
 */
export class ScreenColor {
    public constructor(public readonly textColor: string,
                       public readonly backgroundColor: string) {
        // Nothing.
    }

    public equals(other: ScreenColor) {
        return this.textColor === other.textColor &&
            this.backgroundColor === other.backgroundColor;
    }
}

/**
 * Vertex shader used for all passes. Just uses parameters as-is to draw a rectangle.
 */
const VERTEX_SHADER_SOURCE = `#version 300 es
 
in vec4 a_position;
in vec2 a_texcoord;
out vec2 v_texcoord;
 
void main() {
    gl_Position = a_position;
    v_texcoord = a_texcoord;
}
`;

/**
 * The first pass shader, used by both simple mode and authentic mode. Draws the
 * characters from the memory map to a plain bitmap.
 *
 * @param screenWidthInChars number of chars per row.
 * @param screenHeightInChars number of lines on the screen.
 * @param charWidthInFontTexels width of a character in font texels (6 on the Model I, which
 * the later passes stretch to the 8 dots of a char).
 * @param charHeightInFontTexels height of a character in font texels.
 */
function DRAW_CHARS_FRAGMENT_SHADER_SOURCE(screenWidthInChars: number, screenHeightInChars: number,
                                           charWidthInFontTexels: number, charHeightInFontTexels: number) {
    return `#version 300 es
 
precision highp float;
precision highp usampler2D;

uniform float u_displayOffset;
uniform sampler2D u_fontTexture;
uniform ivec2 u_fontTextureSize;
uniform usampler2D u_memoryTexture;
uniform bool u_expanded;
in vec2 v_texcoord;
out vec4 outColor;

const ivec2 g_screenSizeInChars = ivec2(${screenWidthInChars}, ${screenHeightInChars});
const ivec2 g_charSizeInFontTexels = ivec2(${charWidthInFontTexels}, ${charHeightInFontTexels});

void main() {
    // Integer texel coordinate.
    ivec2 t = ivec2(floor(v_texcoord));

    // Remove black border.
    t -= 1;
    
    // Expanded mode, double each font texel.
    if (u_expanded) {
        t.x = int(floor(float(t.x) / 2.0));
    }

    // Character position.
    ivec2 c = ivec2(floor(vec2(t)/vec2(g_charSizeInFontTexels)));

    // Every other memory location for expanded mode.
    if (u_expanded) {
        c.x *= 2;
    }

    if (c.x >= 0 && c.x < g_screenSizeInChars.x && c.y >= 0 && c.y < g_screenSizeInChars.y) {
        // Character sub-position.
        ivec2 s = t % g_charSizeInFontTexels;

        // Index of the character in video memory. Our c.y counts up from the bottom of the
        // screen, and memory goes down from the top. The display offset (the CRTC's start
        // address) wraps around within the video memory.
        int row = g_screenSizeInChars.y - 1 - c.y;
        int i = (row*g_screenSizeInChars.x + c.x + int(u_displayOffset)) % ${VIDEO_MEMORY_SIZE};

        // Character to draw.
        int ch = int(texelFetch(u_memoryTexture, ivec2(i % ${MEMORY_TEXTURE_WIDTH}, i / ${MEMORY_TEXTURE_WIDTH}), 0).r);

        // Where to look in the font texture.
        vec2 fontCoord = vec2(ch*g_charSizeInFontTexels.x + s.x, g_charSizeInFontTexels.y - 1 - s.y)/vec2(u_fontTextureSize);
        vec4 fontTexel = texture(u_fontTexture, fontCoord);
        if (fontTexel.r > 0.5) {
            outColor = vec4(1.0, 1.0, 1.0, 1.0);
        } else {
            outColor = vec4(0.0, 0.0, 0.0, 1.0);
        }
    } else {
        outColor = vec4(0.0, 0.0, 0.0, 1.0);
    }
}
`;
}

/**
 * Second (and final) pass for the simple display. Scales up to device resolution;
 * adds padding, color, and rounded corners.
 */
function RENDER_SIMPLE_SCREEN_FRAGMENT_SHADER_SOURCE(screenWidthInChars: number, screenHeightInChars: number,
                                                     charWidthInDots: number, charHeightInDots: number): string {
    return `#version 300 es
 
precision highp float;
precision highp usampler2D;

uniform sampler2D u_inputTexture;
uniform sampler2D u_colorMapTexture;
uniform vec2 u_paddingInDots;
uniform float u_dotWidthInCanvasPixels;
uniform float u_radiusInCanvasPixels; // Zero for square corners.
uniform vec2 u_outputSize;
in vec2 v_texcoord; // In canvas pixels.
out vec4 outColor;

const ivec2 g_screenSizeInChars = ivec2(${screenWidthInChars}, ${screenHeightInChars});
const ivec2 g_charSizeInDots = ivec2(${charWidthInDots}, ${charHeightInDots});
const vec2 g_screenSizeInDots = vec2(g_screenSizeInChars*g_charSizeInDots);
const vec2 g_screenSizeWithBorderInDots = g_screenSizeInDots + 2.0;

void main() {
    // Convert canvas pixels to dots.
    vec2 p = v_texcoord/u_dotWidthInCanvasPixels - u_paddingInDots;

    // Text area (add border)
    vec2 t = p + 1.0;

    float c = t.x >= 0.0 && t.y >= 0.0 && t.x < g_screenSizeWithBorderInDots.x && t.y < g_screenSizeWithBorderInDots.y
        ? texture(u_inputTexture, t/g_screenSizeWithBorderInDots).r
        : 0.0;

    // Phosphor and background color.
    outColor = texture(u_colorMapTexture, vec2(c, 0.5));

    // Round corners.
    if (u_radiusInCanvasPixels > 0.0) {
        float dist = length(max(abs(v_texcoord - u_outputSize/2.0) - (u_outputSize/2.0 - u_radiusInCanvasPixels), 0.0));
        outColor *= smoothstep(1.0, 0.0, dist - u_radiusInCanvasPixels);
    }
}
`;
}

/**
 * Main pass of the authentic display. Scales up the character bitmap, adds CRT curvature,
 * adds scanlines and scanline bloom.
 */
function RENDER_SCREEN_FRAGMENT_SHADER_SOURCE(screenWidthInChars: number, screenHeightInChars: number,
                                              charWidthInDots: number, charHeightInDots: number,
                                              rasterWidthInDots: number, rasterHeightInDots: number): string {
    return `#version 300 es
 
precision highp float;
precision highp usampler2D;

uniform sampler2D u_inputTexture;
uniform float u_time; // Seconds.
uniform vec2 u_paddingInDots;
uniform float u_dotWidthInCanvasPixels;
uniform float u_crtCurvature; // 0-
uniform float u_scanlines; // 0-1
uniform float u_scanlineBloom; // 0-
in vec2 v_texcoord;
out vec4 outColor;

const ivec2 g_screenSizeInChars = ivec2(${screenWidthInChars}, ${screenHeightInChars});
const ivec2 g_charSizeInDots = ivec2(${charWidthInDots}, ${charHeightInDots});
const vec2 g_screenSizeInDots = vec2(g_screenSizeInChars*g_charSizeInDots);
const vec2 g_rasterSizeInDots = vec2(${rasterWidthInDots}, ${rasterHeightInDots});
const vec2 g_screenSizeWithBorderInDots = g_screenSizeInDots + 2.0;
const float PI = ${Math.PI};
const float SCANLINE_WIDTH = 0.2;

void main() {
    // Modulator, for testing.
    float modulation = (-cos(u_time) + 1.0)/2.0;

    // Unscaled.
    vec2 p = v_texcoord/u_dotWidthInCanvasPixels;

    // Text area.
    vec2 t = p - u_paddingInDots;
    
    // CRT curvature.
    vec2 middle = g_screenSizeInDots/2.0;
    t = t - middle;
    float r2 = 4.0*dot(t, t)/dot(g_rasterSizeInDots, g_rasterSizeInDots);
    float r4 = r2*r2;
    float mult = 1.0 + u_crtCurvature*r2 + u_crtCurvature*r4;
    t = middle + t*mult;

    // Scanline.
    float scanline = pow(abs(sin(t.y*PI/2.0)), 1.0/SCANLINE_WIDTH);
    scanline = (1.0 - u_scanlines) + u_scanlines*scanline;

    // Add border.
    t += 1.0;
    float brightness = t.x >= 0.0 && t.y >= 0.0 && t.x < g_screenSizeWithBorderInDots.x && t.y < g_screenSizeWithBorderInDots.y
        ? texture(u_inputTexture, t/g_screenSizeWithBorderInDots).r
        : 0.0;

    // Scanline bloom.
    if (u_scanlineBloom > 0.0 && brightness > 0.5) {
        scanline += u_scanlineBloom*(1.0 - scanline)*(brightness - 0.5)/0.5;
    }

    float c = brightness*scanline;
    outColor = vec4(c, c, c, 1.0);
}
`;
}

/**
 * Maximum number of tap pairs in a blur kernel. Each pair covers two texels on each side
 * of the center, so this allows a radius of twice this many texels.
 */
const MAX_BLUR_TAPS = 32;

/**
 * Generic shader to blur the input texture in one direction (horizontal or vertical).
 * The weights come from a BlurKernel. Each tap samples halfway between two texels
 * (at the offset that weights them correctly), so that the texture unit's linear
 * filtering does half the work. That requires the input texture to use LINEAR filtering.
 * The output can be smaller than the input: the blur is in input texels, and acts as the
 * filter that keeps the smaller output from aliasing.
 */
const BLUR_FRAGMENT_SHADER_SOURCE = `#version 300 es

precision highp float;
precision highp sampler2D;

const int MAX_TAPS = ${MAX_BLUR_TAPS};

uniform sampler2D u_inputTexture;
uniform ivec2 u_inputTextureSize;
uniform float u_centerWeight;
uniform vec2 u_taps[MAX_TAPS]; // Offset in texels, weight. Mirrored on both sides.
uniform int u_tapCount;
uniform float u_boost;
uniform bool u_vertical;
uniform vec2 u_outputSize;
in vec2 v_texcoord;
out vec4 outColor;

void main() {
    vec2 uv = v_texcoord/u_outputSize;
    vec4 color = texture(u_inputTexture, uv);
    if (u_tapCount == 0) {
        // No blur (sigma of zero), and no boost either.
        outColor = color;
    } else {
        // One input texel, in the direction of the blur.
        vec2 delta = (u_vertical ? vec2(0.0, 1.0) : vec2(1.0, 0.0))/vec2(u_inputTextureSize);
        color *= u_centerWeight;
        for (int i = 0; i < u_tapCount; i++) {
            vec2 offset = delta*u_taps[i].x;
            color += (texture(u_inputTexture, uv + offset) +
                      texture(u_inputTexture, uv - offset))*u_taps[i].y;
        }
        outColor = color*u_boost;
    }
}
`;

/**
 * Finishing pass of the authentic display. Adds phosphor colors, bezel, vignetting,
 * halation, and reflection.
 */
const COLOR_MAP_FRAGMENT_SHADER_SOURCE = `#version 300 es

precision highp float;
precision highp sampler2D;

uniform sampler2D u_inputTexture;
uniform ivec2 u_inputTextureSize;
uniform sampler2D u_halationTexture;
uniform sampler2D u_colorMapTexture;
uniform sampler2D u_cameraTexture;
uniform float u_zoom;
uniform vec2 u_zoomPoint;
uniform float u_halation;
uniform float u_blackpoint;
uniform float u_phosphor;
uniform float u_vignette;
uniform float u_crtCurvature;
uniform float u_reflection;
uniform float u_bezel; // Whether to draw our own bezel (0 or 1).
in vec2 v_texcoord;
out vec4 outColor;
const float RADIUS = 50.0;

vec2 curve(vec2 p, vec2 size, float curvature) {
    vec2 middle = size/2.0;
    p = p - middle;
    float r2 = 4.0*dot(p, p)/dot(size, size);
    float r4 = r2*r2;
    float mult = 1.0 + curvature*r2 + curvature*r4;
    return middle + p*mult;
}

float bezel(vec2 uv, vec2 size) {
    // Subtract center of bezel.
    uv -= size/2.0;
    
    // Absolute value to just get the positive coordinates, it's all symmetrical.
    uv = abs(uv);
    
    // Subtract the rectangle minus the radius.
    uv -= size/2.0 - RADIUS;
    
    // Clamp at zero to just get distance outside.
    uv = max(uv, 0.0);
    
    // Get distance to zero.
    float d = length(uv);
    
    return smoothstep(1.0, 0.0, d - RADIUS);
}

// uv = -0.5 to 0.5
float getCameraWarp(vec2 uv) {
    // Inches.
    float screenSize = 7.0;
    float R = 12.0;
    float D = 18.0;

    float dist = length(uv)*screenSize;
    float A = sqrt(R*R - dist*dist);
    float B = D + R - A;
    float alpha = atan(dist, A); 
    float beta = atan(dist, B);
    float gamma = 2.0*alpha + beta;
    return tan(gamma);
}

// uv = 0 to 1
vec2 getCameraUv(vec2 uv) {
    uv = uv - 0.5;
    float pt = getCameraWarp(uv);
    float edge = getCameraWarp(vec2(0.5, 0.5)); // TODO could do this outside, it's static.
    
    return normalize(uv)*pt/edge + 0.5;
}

float grid(vec2 uv, float count) {
    uv *= count;
    uv = mod(uv, 1.0);
    
    return uv.x < 0.1 || uv.y < 0.1 ? 1.0 : 0.0;
}

void main() {
    vec2 center = vec2(u_inputTextureSize)*u_zoomPoint;
    vec2 zoomedUv = (v_texcoord - center)/u_zoom + center;

    vec2 uv = zoomedUv/vec2(u_inputTextureSize);

    // Add halation.
    float brightness = max(texture(u_inputTexture, uv).r, texture(u_halationTexture, uv).r*u_halation);

    // Blackpoint adjustment.
    brightness += (1.0 - brightness)*u_blackpoint;

    // Map to color, including background.
    vec4 phosphorColor = texture(u_colorMapTexture, vec2(brightness, 0.5));
    if (u_phosphor == 1.0) {
        outColor = phosphorColor;
    } else {
        vec4 grayscale = vec4(brightness, brightness, brightness, 1.0);
        outColor = grayscale*(1.0 - u_phosphor) + phosphorColor*u_phosphor;
    }

    // Vignette.
    if (u_vignette > 0.0) {
        vec2 delta = uv - 0.5;
        float d = length(delta) / 0.7071;
        float c = cos(d * u_vignette * 3.14159);
        if (c < 0.0) {
            c = 0.0;
        }
        if (c > 1.0) {
            c = 1.0;
        }
        c = c*c;
        c = c*c;
        outColor.rgb *= c;
    }
    
    // Reflection.
    if (u_reflection > 0.0) {
        vec2 reflectionUv = getCameraUv(1.0 - uv);
        vec4 camera = texture(u_cameraTexture, reflectionUv);
        // camera = max(camera, grid(reflectionUv, 16.0));
        outColor.rgb = outColor.rgb*(1.0 - u_reflection) + camera.rgb*u_reflection;
    }

    // Anti-alias the bezel outline.
    if (u_bezel > 0.0) {
        vec2 size = vec2(u_inputTextureSize);
        float a = 0.0;
        for (int dx = -1; dx <= 1; dx++) {
            for (int dy = -1; dy <= 1; dy++) {
                a += bezel(curve(zoomedUv + vec2(dx, dy)/3.0, size, u_crtCurvature*1.5), size);
            }
        }
        outColor *= a/9.0;
    }

    // To see the color map:
    // outColor = texture(u_colorMapTexture, vec2(uv.x, 0.5));
}
`;

/**
 * Create a WebGL shader from source. Throws on error.
 */
function createShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
    const shader = gl.createShader(type);
    if (shader === null) {
        throw new Error("Can't create GLSL shader");
    }

    gl.shaderSource(shader, source);
    gl.compileShader(shader);

    const success = gl.getShaderParameter(shader, gl.COMPILE_STATUS);
    if (!success) {
        const error = gl.getShaderInfoLog(shader);
        gl.deleteShader(shader);
        throw new Error("Can't create GLSL shader: " + error);
    }

    return shader;
}

/**
 * Create a WebGL program from a vertex and a fragment shader. Throws on error.
 */
function createProgram(gl: WebGL2RenderingContext, vertexShader: WebGLShader, fragmentShader: WebGLShader): WebGLProgram {
    const program = gl.createProgram();
    if (program === null) {
        throw new Error("Can't create GLSL program");
    }

    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);

    const success = gl.getProgramParameter(program, gl.LINK_STATUS);
    if (!success) {
        const error = gl.getProgramInfoLog(program);
        gl.deleteProgram(program);
        throw new Error("Can't create GLSL program: " + error);
    }

    return program;
}

/**
 * Create an intermediate texture (8-bit RGBA) to use between render passes.
 */
function createIntermediateTexture(gl: WebGL2RenderingContext, width: number, height: number): SizedTexture {
    const texture = SizedTexture.create(gl, width, height);

    gl.bindTexture(gl.TEXTURE_2D, texture.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    return texture;
}

/**
 * Convert three maps (256 entries -> 0..1) to a flattened RGBA (0..255) array for a color map.
 */
function makeColorMap(red: number[], green: number[], blue: number[], backgroundHex: string): Uint8Array {
    const bgRed = parseInt(backgroundHex.substring(1, 3), 16)/255;
    const bgGreen = parseInt(backgroundHex.substring(3, 5), 16)/255;
    const bgBlue = parseInt(backgroundHex.substring(5, 7), 16)/255;

    return new Uint8Array(red.flatMap((_, i) => [
        Math.floor(Math.max(bgRed, red[i])*255.99),
        Math.floor(Math.max(bgGreen, green[i])*255.99),
        Math.floor(Math.max(bgBlue, blue[i])*255.99),
        255]));
}

/**
 * Make a texture that can be used as a phosphor lookup table.
 */
function makePhosphorTexture(gl: WebGL2RenderingContext, colorMap: Uint8Array): SizedTexture {
    const sizedTexture = SizedTexture.create(gl, 256, 1);

    gl.bindTexture(gl.TEXTURE_2D, sizedTexture.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, sizedTexture.width, sizedTexture.height,
        0, gl.RGBA, gl.UNSIGNED_BYTE, colorMap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    return sizedTexture;
}

/**
 * Gl Texture and its size.
 */
class SizedTexture {
    public constructor(public readonly width: number,
                       public readonly height: number,
                       public readonly texture: WebGLTexture) {

        // Nothing.
    }

    public static create(gl: WebGL2RenderingContext, width: number, height: number): SizedTexture {
        return new SizedTexture(width, height, gl.createTexture() as WebGLTexture);
    }
}

/**
 * Sized texture and the "in" name it has in the fragment shader.
 */
class NamedTexture {
    public constructor(public readonly name: string,
                       public texture: SizedTexture) {

        // Nothing.
    }

    /**
     * Bind this variable's texture in this program.
     */
    public bind(gl: WebGL2RenderingContext, program: WebGLProgram, index: number): void {
        const location = gl.getUniformLocation(program, this.name);
        if (location === null) {
            throw new Error("Can't find texture variable \"" + this.name + "\"");
        }
        gl.uniform1i(location, index);
        gl.activeTexture(gl.TEXTURE0 + index);
        gl.bindTexture(gl.TEXTURE_2D, this.texture.texture);

        // Optional "...Size" ivec2.
        const sizeLocation = gl.getUniformLocation(program, this.name + "Size");
        if (sizeLocation !== null) {
            gl.uniform2i(sizeLocation, this.texture.width, this.texture.height);
        }
    }
}

/**
 * Something that sets uniform variables in a shader program before a render pass.
 */
interface ShaderVariable {
    /**
     * Set this object's uniforms in this program.
     */
    bind(gl: WebGL2RenderingContext, program: WebGLProgram): void;
}

/**
 * A variable in a shader that has a name and a value. The value can be a scalar or vector.
 */
class NamedVariable implements ShaderVariable {
    public readonly values: number[];

    public constructor(public readonly name: string,
                       values: number[],
                       private readonly optional = false) {

        // Make a copy so we can modify ours.
        this.values = [...values];
    }

    /**
     * Bind this variable's value in this program.
     */
    public bind(gl: WebGL2RenderingContext, program: WebGLProgram): void {
        const location = gl.getUniformLocation(program, this.name);
        if (location === null) {
            if (this.optional) {
                // Quietly ignore. This is for debug variables that might be optimized away if they're not used.
                return;
            } else {
                throw new Error("Can't find uniform variable \"" + this.name + "\"");
            }
        }
        switch (this.values.length) {
            case 1: gl.uniform1fv(location, this.values); break;
            case 2: gl.uniform2fv(location, this.values); break;
            case 3: gl.uniform3fv(location, this.values); break;
            case 4: gl.uniform4fv(location, this.values); break;
            default: throw new Error("Invalid number of values for uniform variable \"" + this.name + "\": " + this.values.length);
        }
    }
}

/**
 * Get the location of a uniform that the shader must have. Throws if it's missing.
 */
function getRequiredUniformLocation(gl: WebGL2RenderingContext, program: WebGLProgram,
                                    name: string): WebGLUniformLocation {

    const location = gl.getUniformLocation(program, name);
    if (location === null) {
        throw new Error("Can't find uniform variable \"" + name + "\"");
    }
    return location;
}

/**
 * The weights of a one-dimensional Gaussian blur, for BLUR_FRAGMENT_SHADER_SOURCE. The
 * kernel covers three sigmas on each side, normalized to sum to one. Rather than one
 * tap per texel, the texels on each side are paired up, and each pair is a single tap
 * whose offset falls between the two texels in proportion to their weights, so that
 * linear filtering returns their weighted sum. The weights are computed here, once per
 * change of sigma, rather than per texel in the shader.
 */
class BlurKernel implements ShaderVariable {
    private currentSigma = -1;
    private centerWeight = 1;
    private tapCount = 0;
    // Pairs of (offset in texels, weight), for one side.
    private readonly taps = new Float32Array(MAX_BLUR_TAPS*2);

    public constructor(sigma: number) {
        this.sigma = sigma;
    }

    /**
     * Standard deviation of the blur, in texels.
     */
    public get sigma(): number {
        return this.currentSigma;
    }

    /**
     * Set the standard deviation of the blur, in texels, and recompute the taps.
     * Zero means no blur.
     */
    public set sigma(sigma: number) {
        if (sigma === this.currentSigma) {
            return;
        }
        this.currentSigma = sigma;

        this.taps.fill(0);
        if (sigma === 0) {
            this.centerWeight = 1;
            this.tapCount = 0;
            return;
        }

        // Truncate absurdly wide blurs to what the shader can do.
        const radius = Math.min(Math.ceil(sigma*3), MAX_BLUR_TAPS*2);
        const weight = (dx: number) => dx > radius ? 0 : Math.exp(-dx*dx/(2*sigma*sigma));

        let total = weight(0);
        for (let dx = 1; dx <= radius; dx++) {
            total += 2*weight(dx);
        }

        this.centerWeight = weight(0)/total;
        this.tapCount = 0;
        for (let dx = 1; dx <= radius; dx += 2) {
            const w1 = weight(dx);
            const w2 = weight(dx + 1);
            const w = w1 + w2;
            this.taps[this.tapCount*2] = (dx*w1 + (dx + 1)*w2)/w;
            this.taps[this.tapCount*2 + 1] = w/total;
            this.tapCount += 1;
        }
    }

    /**
     * Set the kernel's uniforms in this program.
     */
    public bind(gl: WebGL2RenderingContext, program: WebGLProgram): void {
        gl.uniform1f(getRequiredUniformLocation(gl, program, "u_centerWeight"), this.centerWeight);
        gl.uniform2fv(getRequiredUniformLocation(gl, program, "u_taps"), this.taps);
        gl.uniform1i(getRequiredUniformLocation(gl, program, "u_tapCount"), this.tapCount);
    }
}

/**
 * A pass that runs a pixel shader, perhaps on input textures, either generating an
 * off-screen texture or rendering to the canvas.
 */
class RenderPass {
    private readonly namedVariables: ShaderVariable[];
    private readonly fb: WebGLFramebuffer | undefined;
    private readonly program: WebGLProgram;
    private readonly vao: WebGLVertexArrayObject;

    public constructor(gl: WebGL2RenderingContext,
                       fragmentSource: string,
                       private readonly namedTextures: NamedTexture[],
                       namedVariables: ShaderVariable[],
                       private readonly output: SizedTexture | { width: number, height: number }) {

        this.namedVariables = [
            ... namedVariables,

            // Add optional size of output (vec2), for shaders that want that:
            new NamedVariable("u_outputSize", [output.width, output.height], true),
        ];

        if (this.output instanceof SizedTexture) {
            // Create and bind the framebuffer we'll be drawing into.
            this.fb = gl.createFramebuffer() as WebGLFramebuffer;
            gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.output.texture, 0);
        } else {
            // Render to canvas.
            this.fb = undefined;
        }

        // Create our program.
        const vertexShader = createShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
        const fragmentShader1 = createShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
        this.program = createProgram(gl, vertexShader, fragmentShader1);

        // Create the vertex array for the raw screen texture.
        this.vao = gl.createVertexArray() as WebGLVertexArrayObject;
        gl.bindVertexArray(this.vao);

        // Vertex coordinates.
        const vertices = [
            -1, -1, 0, 1, // Lower left
            1, -1, 0, 1,  // Lower right
            -1, 1, 0, 1,  // Upper left
            1, 1, 0, 1,   // Upper right
        ];
        const vertexBuffer = gl.createBuffer() as WebGLBuffer;
        gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);
        const positionAttributeLocation = gl.getAttribLocation(this.program, "a_position");
        gl.enableVertexAttribArray(positionAttributeLocation);
        gl.vertexAttribPointer(positionAttributeLocation, 4, gl.FLOAT, false, 0, 0);

        // Texture coordinates.
        const texcoord = [
            0, 0,                           // Lower left
            output.width, 0,                // Lower right
            0, output.height,               // Upper left
            output.width, output.height,    // Upper right
        ];
        const texcoordBuffer = gl.createBuffer() as WebGLBuffer;
        gl.bindBuffer(gl.ARRAY_BUFFER, texcoordBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(texcoord), gl.STATIC_DRAW);
        const texcoordAttributeLocation = gl.getAttribLocation(this.program, "a_texcoord");
        gl.enableVertexAttribArray(texcoordAttributeLocation);
        gl.vertexAttribPointer(texcoordAttributeLocation, 2, gl.FLOAT, false, 0, 0);
    }

    /**
     * Run this render pass.
     */
    public render(gl: WebGL2RenderingContext) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb ?? null);
        gl.viewport(0, 0, this.output.width, this.output.height);
        gl.useProgram(this.program);

        // Assign textures to texture units.
        this.namedTextures.forEach((namedTexture, i) =>
            namedTexture.bind(gl, this.program, i));

        // Assign the uniform variables.
        this.namedVariables.forEach(namedVariable =>
            namedVariable.bind(gl, this.program));

        // Flat rectangle to draw on.
        gl.bindVertexArray(this.vao);

        // Draw the rectangle!
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
}

/**
 * Type of mouse event.
 */
export type ScreenMouseEventType = "mousedown" | "mouseup" | "mousemove";

/**
 * Position of the mouse on the screen.
 */
export class ScreenMousePosition {
    // Block position (128x48 or 160x72).
    public readonly blockX: number;
    public readonly blockY: number;
    // Character position (64x16).
    public readonly charX: number;
    public readonly charY: number;
    // Block within the character (2x3).
    public readonly subBlockX: number;
    public readonly subBlockY: number;
    // Bit of the block within the character's 2x3 blocks (0-5), row-major.
    public readonly bit: number;
    // Mask of the above bit (0x01, 0x02, 0x04, 0x08, 0x10, 0x20).
    public readonly mask: number;
    // Offset of the character position within the screen (0-1023).
    public readonly offset: number;
    // Address in memory (15360-16383).
    public readonly address: number;

    public constructor(blockX: number, blockY: number, screenWidthInChars: number) {
        this.blockX = blockX;
        this.blockY = blockY;
        this.charX = Math.floor(blockX / TRS80_CHAR_WIDTH_IN_BLOCKS);
        this.charY = Math.floor(blockY / TRS80_CHAR_HEIGHT_IN_BLOCKS);
        this.subBlockX = blockX % TRS80_CHAR_WIDTH_IN_BLOCKS;
        this.subBlockY = blockY % TRS80_CHAR_HEIGHT_IN_BLOCKS;
        this.bit = this.subBlockY * TRS80_CHAR_WIDTH_IN_BLOCKS + this.subBlockX;
        this.mask = 1 << this.bit;
        this.offset = this.charY * screenWidthInChars + this.charX;
        this.address = this.offset; // TODO take paging and offset into account.
    }
}

/**
 * An event representing a mouse action on the screen.
 */
export class ScreenMouseEvent {
    public readonly type: ScreenMouseEventType;
    public readonly position: ScreenMousePosition;
    public readonly shiftKey: boolean;

    public constructor(type: ScreenMouseEventType, position: ScreenMousePosition, shiftKey: boolean) {
        this.type = type;
        this.position = position;
        this.shiftKey = shiftKey;
    }
}

/**
 * A rectangular selection of blocks.
 */
export class Selection {
    public readonly x1: number;
    public readonly y1: number;
    public readonly width: number;
    public readonly height: number;

    constructor(x: number, y: number, width: number, height: number) {
        this.x1 = x;
        this.y1 = y;
        this.width = width;
        this.height = height;
    }

    // Exclusive.
    public get x2(): number {
        return this.x1 + this.width;
    }

    // Exclusive.
    public get y2(): number {
        return this.y1 + this.height;
    }

    public contains(x: number, y: number): boolean {
        return x >= this.x1 && y >= this.y1 && x < this.x2 && y < this.y2;
    }

    public isEmpty(): boolean {
        return this.width <= 0 || this.height <= 0;
    }

    public equals(other: Selection): boolean {
        return this.x1 === other.x1 &&
            this.y1 === other.y1 &&
            this.width === other.width &&
            this.height === other.height;
    }
}

export const FULL_SCREEN_SELECTION = new Selection(0, 0,
    TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_BLOCKS, TRS80_MODEL_1_AND_3_SCREEN_HEIGHT_IN_BLOCKS); // TODO Model 4 size.
export const EMPTY_SELECTION = new Selection(0, 0, 0, 0);

/**
 * Options for the overlay.
 */
export interface OverlayOptions {
    // Whether to show the block (fine) grid.
    showBlockGrid?: boolean;
    // Whether to show the character (coarse) grid.
    showCharGrid?: boolean;
    // Whether to highlight an entire block column or row.
    showHighlight?: boolean;
    highlightBlockColumn?: number;
    highlightBlockRow?: number;

    // Whether to show a character cursor, and where.
    showCursor?: boolean;
    cursorPosition?: number; // 0 to 1023.

    // Rectangular selection area.
    showSelection?: boolean;
    selection?: Selection;
    selectionAntsOffset?: number;
}

type FullOverlayOptions = Required<OverlayOptions>;

const DEFAULT_OVERLAY_OPTIONS = {
    showBlockGrid: false,
    showCharGrid: false,
    showHighlight: false,
    highlightBlockColumn: 0,
    highlightBlockRow: 0,
    showCursor: false,
    cursorPosition: 0,
    showSelection: false,
    selection: EMPTY_SELECTION,
    selectionAntsOffset: 0,
} as const satisfies FullOverlayOptions;

function overlayOptionsEqual(a: FullOverlayOptions, b: FullOverlayOptions): boolean {
    return a.showBlockGrid === b.showBlockGrid &&
        a.showCharGrid === b.showCharGrid &&
        a.showHighlight === b.showHighlight &&
        a.highlightBlockColumn === b.highlightBlockColumn &&
        a.highlightBlockRow === b.highlightBlockRow &&
        a.showCursor === b.showCursor &&
        a.cursorPosition === b.cursorPosition &&
        a.showSelection === b.showSelection &&
        a.selection.equals(b.selection) &&
        a.selectionAntsOffset === b.selectionAntsOffset;
}

/**
 * A fixed size for the screen, in CSS pixels, for when something else (like a
 * picture of the computer) provides its edge. The text area is centered in it,
 * the rest is filled with the background color, and the screen doesn't draw its
 * own rounded corners or bezel.
 */
export interface ScreenFrame {
    width: number;
    height: number;
}

const GRID_COLOR = "rgba(160, 160, 255, 0.5)";
const GRID_HIGHLIGHT_COLOR = "rgba(255, 255, 160, 0.5)";

/**
 * A canvas that's been configured for a particular Config. I originally created this
 * because I thought it was the easiest way to deal with changing padding when the
 * display type changes. I eventually found a better way (the listeners), so this
 * could possibly be removed and the canvas not re-created each time.
 */
class ConfiguredCanvas {
    public readonly canvas: HTMLCanvasElement;
    public screenWidthInChars: number;
    public screenHeightInChars: number;
    public screenWidthInBlocks: number;
    public screenHeightInBlocks: number;
    public screenCharCount: number;
    public charWidthInDots: number;
    public charHeightInDots: number;
    // The raster, which is the area scanned by the monitor, fixed per model. The text area
    // is the full width of the raster and is centered in it.
    public readonly rasterWidthInDots: number;
    public readonly rasterHeightInDots: number;
    public readonly rasterWidthInCssPixels: number;
    public readonly rasterHeightInCssPixels: number;
    // Width of a dot in CSS pixels. Dots are square, so this is also their height.
    public readonly dotWidthInCssPixels: number;
    // Sizes of blocks and chars in CSS pixels. These can be fractional.
    public readonly blockWidthInCssPixels: number;
    public readonly blockHeightInCssPixels: number;
    public readonly charWidthInCssPixels: number;
    public readonly charHeightInCssPixels: number;
    private readonly camera: HTMLVideoElement | undefined;
    // Size of the whole canvas element, including padding.
    public readonly widthInCssPixels: number;
    public readonly heightInCssPixels: number;
    // Offset of the text area in the canvas, in CSS pixels and in dots.
    public readonly paddingWidthInCssPixels: number;
    public readonly paddingHeightInCssPixels: number;
    private readonly paddingWidthInDots: number;
    private readonly paddingHeightInDots: number;
    public readonly fontTexture: SizedTexture;
    public readonly memoryTexture: SizedTexture;
    public readonly cameraTexture: SizedTexture;
    public readonly colorMap: Uint8Array;
    public readonly colorMapNamedTexture: NamedTexture;
    public readonly time: NamedVariable;
    public readonly startTime: number;
    public readonly dotHorizontalBlurMaxInCanvasPixels: number;
    public readonly dotVerticalBlurMaxInCanvasPixels: number;
    public readonly expandedVariable: NamedVariable;
    public readonly displayOffsetVariable: NamedVariable;
    public readonly paddingVariable: NamedVariable;
    public readonly crtCurvature: NamedVariable;
    public readonly scanlines: NamedVariable;
    public readonly scanlineBloom: NamedVariable;
    public readonly dotHorizontalBlur: BlurKernel;
    public readonly dotVerticalBlur: BlurKernel;
    public readonly phosphor: NamedVariable;
    public readonly halation: NamedVariable;
    public readonly blackpoint: NamedVariable;
    public readonly vignette: NamedVariable;
    public readonly reflection: NamedVariable;
    public readonly zoom: NamedVariable;
    public readonly zoomPoint: NamedVariable;
    private readonly renderPasses: RenderPass[] = [];
    // What the font texture currently holds.
    private alternateCharacters: boolean;
    private inverseVideo: boolean;
    // The model whose font we draw with, which is a Model 4 in 80x24 whatever the config says.
    private readonly displayModelType: ModelType;
    public needRedraw = true;

    public constructor(public readonly config: Config,
                       textWidthInCssPixels: number,
                       frame: ScreenFrame | undefined,
                       private readonly devicePixelRatio: number,
                       private readonly memory: Uint8Array,
                       expandedCharacters: boolean,
                       alternateCharacters: boolean,
                       screenMode: ScreenMode,
                       inverseVideo: boolean,
                       displayOffset: number) {

        this.alternateCharacters = alternateCharacters;
        this.inverseVideo = inverseVideo;
        this.displayModelType = getDisplayModelType(config.modelType, screenMode);
        this.canvas = document.createElement("canvas");
        // Make it block so we don't have any weird text margins on the bottom.
        this.canvas.style.display = "block";

        const geometry = computeScreenGeometry(config.modelType, screenMode);
        this.rasterWidthInDots = geometry.rasterWidthInDots;
        this.rasterHeightInDots = geometry.rasterHeightInDots;
        this.screenWidthInChars = geometry.screenWidthInChars;
        this.screenHeightInChars = geometry.screenHeightInChars;
        this.charWidthInDots = geometry.charWidthInDots;
        this.charHeightInDots = geometry.charHeightInDots;
        this.dotWidthInCssPixels = textWidthInCssPixels / this.rasterWidthInDots;
        this.rasterWidthInCssPixels = textWidthInCssPixels;
        this.rasterHeightInCssPixels = this.rasterHeightInDots * this.dotWidthInCssPixels;
        this.blockWidthInCssPixels = this.charWidthInDots / TRS80_CHAR_WIDTH_IN_BLOCKS * this.dotWidthInCssPixels;
        this.blockHeightInCssPixels = this.charHeightInDots / TRS80_CHAR_HEIGHT_IN_BLOCKS * this.dotWidthInCssPixels;
        this.charWidthInCssPixels = this.charWidthInDots * this.dotWidthInCssPixels;
        this.charHeightInCssPixels = this.charHeightInDots * this.dotWidthInCssPixels;

        this.screenWidthInBlocks = this.screenWidthInChars * TRS80_CHAR_WIDTH_IN_BLOCKS;
        this.screenHeightInBlocks = this.screenHeightInChars * TRS80_CHAR_HEIGHT_IN_BLOCKS;
        this.screenCharCount = this.screenWidthInChars * this.screenHeightInChars;
        const screenWidthInDots = this.screenWidthInChars * this.charWidthInDots;
        const screenHeightInDots = this.screenHeightInChars * this.charHeightInDots;

        if (frame === undefined) {
            const paddingFraction = this.config.displayType === DisplayType.SIMPLE
                ? SIMPLE_PADDING_FRACTION : AUTHENTIC_PADDING_FRACTION;
            const paddingInCssPixels = Math.round(textWidthInCssPixels * paddingFraction);
            // The text area is centered vertically in the raster, so add the margin to the padding.
            const marginHeightInCssPixels = (this.rasterHeightInDots - screenHeightInDots)/2 * this.dotWidthInCssPixels;
            this.paddingWidthInCssPixels = paddingInCssPixels;
            this.paddingHeightInCssPixels = paddingInCssPixels + marginHeightInCssPixels;
            this.paddingWidthInDots = this.paddingWidthInCssPixels/this.dotWidthInCssPixels;
            this.paddingHeightInDots = this.paddingHeightInCssPixels/this.dotWidthInCssPixels;
            this.widthInCssPixels = this.rasterWidthInCssPixels + 2 * paddingInCssPixels;
            this.heightInCssPixels = this.rasterHeightInCssPixels + 2 * paddingInCssPixels;
        } else {
            this.widthInCssPixels = frame.width;
            this.heightInCssPixels = frame.height;
            this.paddingWidthInCssPixels = (frame.width - screenWidthInDots * this.dotWidthInCssPixels)/2;
            this.paddingHeightInCssPixels = (frame.height - screenHeightInDots * this.dotWidthInCssPixels)/2;
            this.paddingWidthInDots = this.paddingWidthInCssPixels/this.dotWidthInCssPixels;
            this.paddingHeightInDots = this.paddingHeightInCssPixels/this.dotWidthInCssPixels;
        }
        this.canvas.style.width = `${this.widthInCssPixels}px`;
        this.canvas.style.height = `${this.heightInCssPixels}px`;
        // In canvas pixels:
        this.canvas.width = Math.round(this.widthInCssPixels * devicePixelRatio);
        this.canvas.height = Math.round(this.heightInCssPixels * devicePixelRatio);

        if (this.config.displayType === DisplayType.AUTHENTIC && this.config.reflection) {
            // Re-use or make a video element.
            let camera = document.querySelector("#" + CAMERA_NODE_ID) as (HTMLVideoElement | null);
            if (camera === null) {
                camera = document.createElement("video");
                camera.id = CAMERA_NODE_ID;
                camera.style.display = "none";
                camera.style.width = "512px";
                camera.style.height = "512px";
                camera.controls = true;
                camera.playsInline = true; // Examples use empty string for iOS.
                camera.crossOrigin = "anonymous";
                document.body.append(camera);

                const validCamera = camera;

                // Hook it up to the camera.
                navigator.mediaDevices.getUserMedia({
                    video: true,
                    audio: false,
                }).then(
                    stream => validCamera.srcObject = stream,
                    error => console.log(error));

                // Shouldn't have to click, but browser (sometimes) requires it to allow play().
                document.body.addEventListener("click", async () => {
                    await validCamera.play();
                }, {
                    once: true,
                });
            }
            this.camera = camera;
        } else {
            this.camera = undefined;
        }

        const gl = this.getContext();
        const font = this.getFont(alternateCharacters);

        // Textures to pass between rendering passes.
        // Add a 1-texel black border to help with antialiasing.
        const rawWidthInFontTexels = this.screenWidthInChars*font.width + 2;
        const rawHeightInFontTexels = this.screenHeightInChars*font.height + 2;
        const rawScreenTexture = createIntermediateTexture(gl, rawWidthInFontTexels, rawHeightInFontTexels);
        const renderedTexture = createIntermediateTexture(gl, this.canvas.width, this.canvas.height);
        const horizontallyBlurredTexture = createIntermediateTexture(gl, this.canvas.width, this.canvas.height);
        const blurredTexture = createIntermediateTexture(gl, this.canvas.width, this.canvas.height);
        // Halation is a wide, soft glow, so it's computed at a lower resolution, tied to
        // the dots rather than the canvas pixels, so that its cost doesn't grow with
        // the window. Never more than the canvas's. The horizontal pass shrinks the width
        // and the vertical pass the height.
        const halationTexelWidthInCanvasPixels = Math.max(1, devicePixelRatio*this.dotWidthInCssPixels/DOT_WIDTH_IN_HALATION_TEXELS);
        const halationWidthInTexels = Math.ceil(this.canvas.width/halationTexelWidthInCanvasPixels);
        const halationHeightInTexels = Math.ceil(this.canvas.height/halationTexelWidthInCanvasPixels);
        const horizontallyBlurredHalationTexture = createIntermediateTexture(gl, halationWidthInTexels, this.canvas.height);
        const halationTexture = createIntermediateTexture(gl, halationWidthInTexels, halationHeightInTexels);
        const horizontallyBlurredReflectionTexture = createIntermediateTexture(gl, 512, 512);
        const blurredReflectionTexture = createIntermediateTexture(gl, 512, 512);

        // Make the font texture.
        this.fontTexture = SizedTexture.create(gl, 256 * font.width, font.height);
        this.configureFont();
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

        // Make the memory texture.
        this.memoryTexture = SizedTexture.create(gl, MEMORY_TEXTURE_WIDTH, MEMORY_TEXTURE_HEIGHT);
        gl.bindTexture(gl.TEXTURE_2D, this.memoryTexture.texture);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8UI, this.memoryTexture.width, this.memoryTexture.height, 0,
            gl.RED_INTEGER, gl.UNSIGNED_BYTE, this.memory);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

        // Make the camera texture.
        this.cameraTexture = SizedTexture.create(gl, 512, 512);
        gl.bindTexture(gl.TEXTURE_2D, this.cameraTexture.texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.cameraTexture.width, this.cameraTexture.height, 0,
            gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

        // Make the phosphor texture.
        switch (this.config.phosphor) {
            case Phosphor.WHITE:
            default:
                this.colorMap = makeColorMap(g_p4_red, g_p4_green, g_p4_blue, AUTHENTIC_BACKGROUND);
                break;

            case Phosphor.GREEN:
                this.colorMap = makeColorMap(g_green2_red, g_green2_green, g_green2_blue, BLACK_BACKGROUND);
                break;

            case Phosphor.AMBER:
                this.colorMap = makeColorMap(g_amber_red, g_amber_green, g_amber_blue, BLACK_BACKGROUND);
                break;
        }
        this.colorMapNamedTexture = new NamedTexture("u_colorMapTexture", makePhosphorTexture(gl, this.colorMap));

        this.dotHorizontalBlurMaxInCanvasPixels = HORIZONTAL_BLUR_IN_DOTS * devicePixelRatio * this.dotWidthInCssPixels;
        this.dotVerticalBlurMaxInCanvasPixels = VERTICAL_BLUR_IN_DOTS * devicePixelRatio * this.dotWidthInCssPixels;

        this.time = new NamedVariable("u_time", [0], true);
        this.expandedVariable = new NamedVariable("u_expanded", [expandedCharacters ? 1 : 0]);
        this.displayOffsetVariable = new NamedVariable("u_displayOffset", [displayOffset]);
        this.paddingVariable = new NamedVariable("u_paddingInDots", [this.paddingWidthInDots, this.paddingHeightInDots]);
        this.crtCurvature = new NamedVariable("u_crtCurvature", [DEFAULT_CRT_CURVATURE]);
        this.scanlines = new NamedVariable("u_scanlines", [DEFAULT_SCANLINES]);
        this.scanlineBloom = new NamedVariable("u_scanlineBloom", [DEFAULT_SCANLINE_BLOOM]);
        this.dotHorizontalBlur = new BlurKernel(this.dotHorizontalBlurMaxInCanvasPixels);
        this.dotVerticalBlur = new BlurKernel(this.dotVerticalBlurMaxInCanvasPixels);
        this.phosphor = new NamedVariable("u_phosphor", [DEFAULT_PHOSPHOR]);
        this.halation = new NamedVariable("u_halation", [DEFAULT_HALATION]);
        this.blackpoint = new NamedVariable("u_blackpoint", [DEFAULT_BLACKPOINT]);
        this.vignette = new NamedVariable("u_vignette", [DEFAULT_VIGNETTE]);
        // Without a camera there's nothing to reflect, and mixing in the black texture
        // would only dim the screen.
        this.reflection = new NamedVariable("u_reflection", [this.camera === undefined ? 0 : DEFAULT_REFLECTION]);
        this.zoom = new NamedVariable("u_zoom", [DEFAULT_ZOOM]);
        this.zoomPoint = new NamedVariable("u_zoomPoint", ZOOM_POINTS[0]);
        this.startTime = Date.now() / 1000;

        const dotWidthInCanvasPixels = devicePixelRatio * this.dotWidthInCssPixels;
        if (this.config.displayType === DisplayType.SIMPLE) {
            this.renderPasses = [
                // Renders video memory (chars) to a simple on/off grid of font texels (with one-texel padding).
                new RenderPass(gl, DRAW_CHARS_FRAGMENT_SHADER_SOURCE(this.screenWidthInChars, this.screenHeightInChars, font.width, font.height), [
                    new NamedTexture("u_fontTexture", this.fontTexture),
                    new NamedTexture("u_memoryTexture", this.memoryTexture),
                ], [
                    this.expandedVariable,
                    this.displayOffsetVariable,
                ], rawScreenTexture),

                // Padding, colors.
                new RenderPass(gl, RENDER_SIMPLE_SCREEN_FRAGMENT_SHADER_SOURCE(this.screenWidthInChars, this.screenHeightInChars,
                    this.charWidthInDots, this.charHeightInDots), [
                    new NamedTexture("u_inputTexture", rawScreenTexture),
                    this.colorMapNamedTexture,
                ], [
                    new NamedVariable("u_dotWidthInCanvasPixels", [dotWidthInCanvasPixels]),
                    new NamedVariable("u_radiusInCanvasPixels", [frame === undefined ? BORDER_RADIUS_FRACTION * this.rasterWidthInCssPixels * devicePixelRatio : 0]),
                    this.paddingVariable,
                ], {width: this.canvas.width, height: this.canvas.height}),
            ];
        } else {
            const halationBlur = new BlurKernel(HALATION_BLUR_IN_DOTS * devicePixelRatio * this.dotWidthInCssPixels);
            const reflectionBlur = new BlurKernel(REFLECTION_BLUR_IN_TEXELS);
            this.renderPasses = [
                // Renders video memory (chars) to a simple on/off grid of font texels (with one-texel padding).
                new RenderPass(gl, DRAW_CHARS_FRAGMENT_SHADER_SOURCE(this.screenWidthInChars, this.screenHeightInChars, font.width, font.height), [
                    new NamedTexture("u_fontTexture", this.fontTexture),
                    new NamedTexture("u_memoryTexture", this.memoryTexture),
                ], [
                    this.expandedVariable,
                    this.displayOffsetVariable,
                ], rawScreenTexture),

                // Curvature, scanlines, and scanline bloom.
                new RenderPass(gl, RENDER_SCREEN_FRAGMENT_SHADER_SOURCE(this.screenWidthInChars, this.screenHeightInChars,
                    this.charWidthInDots, this.charHeightInDots, this.rasterWidthInDots, this.rasterHeightInDots), [
                    new NamedTexture("u_inputTexture", rawScreenTexture),
                ], [
                    this.time,
                    new NamedVariable("u_dotWidthInCanvasPixels", [dotWidthInCanvasPixels]),
                    this.paddingVariable,
                    this.crtCurvature,
                    this.scanlines,
                    this.scanlineBloom,
                ], renderedTexture),

                // Scale up and horizontally blur the rendered screen.
                new RenderPass(gl, BLUR_FRAGMENT_SHADER_SOURCE, [
                    new NamedTexture("u_inputTexture", renderedTexture),
                ], [
                    this.dotHorizontalBlur,
                    new NamedVariable("u_boost", [1.0 + 0.5 * this.scanlines.values[0]]),
                    new NamedVariable("u_vertical", [0]),
                ], horizontallyBlurredTexture),

                // Vertically blur the rendered screen.
                new RenderPass(gl, BLUR_FRAGMENT_SHADER_SOURCE, [
                    new NamedTexture("u_inputTexture", horizontallyBlurredTexture),
                ], [
                    this.dotVerticalBlur,
                    new NamedVariable("u_boost", [1.0 + 0.5 * this.scanlines.values[0]]),
                    new NamedVariable("u_vertical", [1]),
                ], blurredTexture),

                // Horizontally blur for halation.
                new RenderPass(gl, BLUR_FRAGMENT_SHADER_SOURCE, [
                    new NamedTexture("u_inputTexture", blurredTexture),
                ], [
                    halationBlur,
                    new NamedVariable("u_boost", [1.0 + 0.5 * this.scanlines.values[0]]),
                    new NamedVariable("u_vertical", [0]),
                ], horizontallyBlurredHalationTexture),

                // Vertically blur for halation.
                new RenderPass(gl, BLUR_FRAGMENT_SHADER_SOURCE, [
                    new NamedTexture("u_inputTexture", horizontallyBlurredHalationTexture),
                ], [
                    halationBlur,
                    new NamedVariable("u_boost", [1.0 + 0.5 * this.scanlines.values[0]]),
                    new NamedVariable("u_vertical", [1]),
                ], halationTexture),

                // Blur the camera reflection. Without a camera, the reflection texture
                // stays black (WebGL zero-fills new textures), which is what blurring
                // the empty camera texture would produce, so skip it.
                ... (this.camera === undefined ? [] : [
                    // Horizontally blur camera reflection.
                    new RenderPass(gl, BLUR_FRAGMENT_SHADER_SOURCE, [
                        new NamedTexture("u_inputTexture", this.cameraTexture),
                    ], [
                        reflectionBlur,
                        new NamedVariable("u_boost", [1.0]),
                        new NamedVariable("u_vertical", [0]),
                    ], horizontallyBlurredReflectionTexture),

                    // Vertically blur camera reflection.
                    new RenderPass(gl, BLUR_FRAGMENT_SHADER_SOURCE, [
                        new NamedTexture("u_inputTexture", horizontallyBlurredReflectionTexture),
                    ], [
                        reflectionBlur,
                        new NamedVariable("u_boost", [1.0]),
                        new NamedVariable("u_vertical", [1]),
                    ], blurredReflectionTexture),
                ]),

                // Halation, phosphor color, vignette, bezel.
                new RenderPass(gl, COLOR_MAP_FRAGMENT_SHADER_SOURCE, [
                    new NamedTexture("u_inputTexture", blurredTexture),
                    new NamedTexture("u_halationTexture", halationTexture),
                    this.colorMapNamedTexture,
                    new NamedTexture("u_cameraTexture", blurredReflectionTexture),
                ], [
                    this.zoom,
                    this.zoomPoint,
                    this.phosphor,
                    this.halation,
                    this.blackpoint,
                    this.vignette,
                    this.reflection,
                    this.crtCurvature,
                    new NamedVariable("u_bezel", [frame === undefined ? 1 : 0]),
                ], {width: this.canvas.width, height: this.canvas.height}),
            ];
        }

        // Draw now rather than waiting for the first animation frame. The caller usually
        // puts this canvas on the page from within an animation frame callback (the
        // emulator's tick), and a callback requested then runs only in the next frame,
        // so this frame would show the blank (transparent) canvas.
        this.needRedraw = false;
        this.refresh();
        this.scheduleRefresh();
    }

    /**
     * Get a drawing context for the canvas.
     */
    public getContext(): WebGL2RenderingContext {
        const gl = this.canvas.getContext("webgl2", {
            // Need this for makeSelectionCanvas() to work.
            preserveDrawingBuffer: true,
        });
        if (gl === null) {
            throw new Error("WebGL2 is not supported");
        }

        return gl;
    }

    /**
     * Enable or disable expanded (wide) character mode.
     */
    public setExpandedCharacters(expandedCharacters: boolean): void {
        this.expandedVariable.values[0] = expandedCharacters ? 1 : 0;
        this.needRedraw = true;
    }

    /**
     * Enable or disable alternate (Katakana) character mode.
     */
    public setAlternateCharacters(alternateCharacters: boolean): void {
        this.alternateCharacters = alternateCharacters;
        this.configureFont();
        this.needRedraw = true;
    }

    /**
     * Enable or disable inverse video, where characters 128 to 255 are drawn as the
     * inverse of characters 0 to 127.
     */
    public setInverseVideo(inverseVideo: boolean): void {
        this.inverseVideo = inverseVideo;
        this.configureFont();
        this.needRedraw = true;
    }

    /**
     * Set the display offset (the CRTC's start address), the index in video memory of the
     * character at the upper-left of the screen.
     */
    public setDisplayOffset(offset: number): void {
        this.displayOffsetVariable.values[0] = offset;
        this.needRedraw = true;
    }

    /**
     * Fill the font texture for the current config, alternate characters, and inverse video.
     * Leaves the texture bound.
     */
    private configureFont(): void {
        const gl = this.getContext();
        gl.bindTexture(gl.TEXTURE_2D, this.fontTexture.texture);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, this.fontTexture.width, this.fontTexture.height, 0,
            gl.RED, gl.UNSIGNED_BYTE,
            new Uint8Array(this.getFont(this.alternateCharacters).makeFontSheet(this.inverseVideo)));
    }

    /**
     * Get the font for the current config and the specified setting of alternate characters.
     * The model comes from the screen mode as well as the config (see {@link getDisplayModelType}),
     * so 80x24 uses the Model 4's font unless the config has the Model I's original character generator.
     */
    private getFont(alternateCharacters: boolean) {
        let font;
        switch (this.config.cgChip) {
            case CGChip.ORIGINAL:
                font = MODEL1A_FONT;
                break;
            case CGChip.LOWER_CASE:
            default:
                switch (this.displayModelType) {
                    case ModelType.MODEL1:
                        font = MODEL1B_FONT;
                        break;
                    case ModelType.MODEL3:
                    default:
                        font = alternateCharacters ? MODEL3_ALT_FONT : MODEL3_FONT;
                        break;
                    case ModelType.MODEL4:
                        font = alternateCharacters ? MODEL4_ALT_FONT : MODEL4_FONT; // TODO only in 80x24
                        break;
                }
                break;
        }
        return font;
    }

    public getScreenSize(): ScreenSize {
        return new ScreenSize(this.getWidth(), this.getHeight(), this.paddingWidthInCssPixels, this.paddingHeightInCssPixels);
    }

    /**
     * Width of the entire screen, including margins, in CSS pixels.
     */
    public getWidth(): number {
        return this.widthInCssPixels;
    }

    /**
     * Height of the entire screen, including margins, in CSS pixels.
     */
    public getHeight(): number {
        return this.heightInCssPixels;
    }

    /**
     * Get the curvature of the screen, according to the display type.
     */
    public getCrtCurvature(): number {
        return this.config.displayType === DisplayType.SIMPLE
            ? 0
            : this.crtCurvature.values[0];
    }

    /**
     * Kick off an automatic refresh of the display.
     */
    private scheduleRefresh(): void {
        window.requestAnimationFrame(() => {
            if (this.canvas.parentNode !== null) {
                this.redrawIfNecessary();
                this.scheduleRefresh();
            }
        });
    }

    /**
     * Redraw the screen if it's changed since the last time it was drawn.
     */
    private redrawIfNecessary(): void {
        if (this.needRedraw || this.camera !== undefined) {
            this.needRedraw = false;
            this.refresh();
        }
    }

    /**
     * Refresh the display based on what we've kept track of.
     */
    private refresh(): void {
        const gl = this.getContext();
        const now = Date.now();

        // Update memory texture.
        gl.bindTexture(gl.TEXTURE_2D, this.memoryTexture.texture);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, MEMORY_TEXTURE_WIDTH, MEMORY_TEXTURE_HEIGHT,
            gl.RED_INTEGER, gl.UNSIGNED_BYTE, this.memory);

        // Update reflection image.
        if (this.camera !== undefined) {
            gl.bindTexture(gl.TEXTURE_2D, this.cameraTexture.texture);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.camera);
        }

        // Update time.
        this.time.values[0] = now/1000 - this.startTime;

        // Render each pass.
        for (const renderPass of this.renderPasses) {
            renderPass.render(gl);
        }

        if (TIME_RENDERING) {
            if (TIME_BANNER === undefined) {
                TIME_BANNER = document.createElement("div");
                TIME_BANNER.style.position = "fixed";
                TIME_BANNER.style.bottom = "10px";
                TIME_BANNER.style.right = "10px";
                TIME_BANNER.style.background = "#444";
                TIME_BANNER.style.color = "#aaa";
                TIME_BANNER.style.fontFamily = "sans-serif";
                TIME_BANNER.style.borderRadius = "8px";
                TIME_BANNER.style.padding = "0.5em 1em";
                document.body.append(TIME_BANNER);
            }
            const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
            if (fence === null) {
                throw new Error("cannot create fence");
            }
            gl.flush();
            const checkFence = () => {
                // Always returns immediately (the max timeout is zero), so we poll.
                const status = gl.clientWaitSync(fence, 0, 0);
                switch (status) {
                    case gl.TIMEOUT_EXPIRED:
                        setTimeout(checkFence);
                        break;

                    case gl.WAIT_FAILED:
                        throw new Error("clientWaitSync failed: " + gl.getError());

                    default:
                        gl.deleteSync(fence);

                        const after = Date.now();
                        const elapsed = Math.round(after - now) + " ms";
                        // console.log("render time", elapsed);
                        if (TIME_BANNER !== undefined) {
                            TIME_BANNER.innerText = elapsed;
                        }
                        break;
                }
            };
            setTimeout(checkFence);
        }
    }

    /**
     * Make a canvas from the sub-rectangle section.
     */
    public makeSelectionCanvas(selection: Selection): HTMLCanvasElement {
        const canvas = document.createElement("canvas");
        const blockWidthInCssPixels = this.blockWidthInCssPixels;
        const blockHeightInCssPixels = this.blockHeightInCssPixels;
        canvas.width = selection.width*blockWidthInCssPixels;
        canvas.height = selection.height*blockHeightInCssPixels;
        const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;

        ctx.drawImage(this.canvas,
            // Source:
            (selection.x1*blockWidthInCssPixels + this.paddingWidthInCssPixels)*this.devicePixelRatio,
            (selection.y1*blockHeightInCssPixels + this.paddingHeightInCssPixels)*this.devicePixelRatio,
            (selection.width*blockWidthInCssPixels)*this.devicePixelRatio,
            (selection.height*blockHeightInCssPixels)*this.devicePixelRatio,
            // Destination:
            0, 0, canvas.width, canvas.height);

        return canvas;
    }

    /**
     * Returns the canvas as an <img> element that can be resized. Despite the
     * "async" name, there's still some synchronous work, about 13ms.
     */
    public asImageAsync(): Promise<HTMLImageElement> {
        return new Promise<HTMLImageElement>((resolve, reject) => {
            // According to this answer:
            //     https://stackoverflow.com/a/59025746/211234
            // the toBlob() method still has to copy the image synchronously, so this whole method still
            // takes about 13ms. It's better than toDataUrl() because it doesn't have to make an actual
            // base64 string. The Object URL is just a reference to the blob.
            this.redrawIfNecessary();
            this.canvas.toBlob(blob => {
                if (blob === null) {
                    reject("Cannot make image from screen");
                } else {
                    const image = document.createElement("img");
                    const url = URL.createObjectURL(blob);
                    image.addEventListener("load", () => {
                        URL.revokeObjectURL(url);
                        // Resolve when the image is fully loaded so that there's no UI glitching.
                        resolve(image);
                    });
                    image.src = url;
                }
            });
        });
    }
}

// Options for configuring the canvas screen.
type CanvasScreenOptions = {
    // Width of the text area (the monitor's raster), not counting padding, in CSS pixels.
    // This is the same for every model and mode. Defaults to 512.
    textWidth: number;

    // Whether to render at a higher ratio for things like retina screen. Set this to true
    // when directly displaying the screen, but false when generating image (asImageAsync())
    // or the image will be too large. Defaults to true.
    useDevicePixelRatio: boolean;

    // Whether the screen is initially visible (see setVisible()). Defaults to true.
    initiallyVisible: boolean;
};
const DEFAULT_CANVAS_SCREEN_OPTIONS = {
    textWidth: 512,
    useDevicePixelRatio: true,
    initiallyVisible: true,
} satisfies CanvasScreenOptions;

/**
 * TRS-80 screen based on an HTML canvas element.
 */
export class CanvasScreen extends Trs80WebScreen implements FlipCardSide, ScreenSizeProvider {
    // Width of the text area (the raster), not counting padding, in CSS pixels.
    public textWidth: number;
    private frame: ScreenFrame | undefined = undefined;
    private visible: boolean;
    private readonly devicePixelRatio: number;
    private readonly node: HTMLElement;
    private configuredCanvas: ConfiguredCanvas | undefined;
    public readonly mouseActivity = new SimpleEventDispatcher<ScreenMouseEvent>();
    private readonly onScreenSize = new SimpleEventDispatcher<ScreenSize>();
    private readonly onScreenColor = new SimpleEventDispatcher<ScreenColor>();
    private flipCard: FlipCard | undefined = undefined;
    private lastMouseEvent: MouseEvent | undefined = undefined;
    private overlayCanvas: HTMLCanvasElement | undefined = undefined;
    private overlayOptions: FullOverlayOptions = DEFAULT_OVERLAY_OPTIONS;
    private demoMode = DemoMode.OFF;
    private zoomPointIndex = 0;
    // Cache of curvature mapping.
    private readonly straightPosToCurvedPosMap: number[] = [];
    private straightPosToCurvedPosMapCurvature = 0;

    /**
     * Create a canvas screen.
     */
    constructor(options: (number | Partial<CanvasScreenOptions>) = 1) {
        super();

        const fullOptions = {
            ... DEFAULT_CANVAS_SCREEN_OPTIONS,
            ... (typeof options === "number" ? { textWidth: options } : options),
        } satisfies CanvasScreenOptions;

        this.textWidth = fullOptions.textWidth;
        this.visible = fullOptions.initiallyVisible;

        // TODO maybe set this to 1 for simple mode? may not be buying us anything.
        // Or at least check if it would help, like if it would make the canvas
        // size at least as large as the TRS-80 block resolution. Though also maybe
        // by the time this is greater than 1 you probably have a good enough GPU?
        // It actually makes the font nicely blurred, tho.
        this.devicePixelRatio = fullOptions.useDevicePixelRatio
            ? (window.devicePixelRatio ?? 1)
            : 1;

        this.node = document.createElement("div");
        // Fit canvas horizontally so that the nested objects (panels and progress bars) are
        // displayed in the canvas.
        this.node.style.maxWidth = "max-content";

        if (this.visible) {
            this.configuredCanvas = new ConfiguredCanvas(this.config, this.textWidth, this.frame, this.devicePixelRatio,
                this.memory, this.isExpandedCharacters(), this.isAlternateCharacters(), this.getScreenMode(),
                this.getInverseVideo(), this.displayOffset);
            this.node.append(this.configuredCanvas.canvas);
            this.configuredCanvas.canvas.addEventListener("mousemove", (event) => this.onMouseEvent("mousemove", event));
            this.configuredCanvas.canvas.addEventListener("mousedown", (event) => this.onMouseEvent("mousedown", event));
            this.configuredCanvas.canvas.addEventListener("mouseup", (event) => this.onMouseEvent("mouseup", event));
        } else {
            this.configuredCanvas = undefined;
        }

        // We don't have a good way to unsubscribe from these two. We could add some kind of close() method.
        // We could also check in the callback that the canvas's ancestor is window.
        window.addEventListener("keydown", (event) => this.onKeyEvent(event), {
            capture: true,
            passive: true,
        });
        window.addEventListener("keyup", (event) => this.onKeyEvent(event), {
            capture: true,
            passive: true,
        });

        this.updateFromConfig();

        if (DEMO_MODE_ENABLED) {
            // Start the demo with everything off.
            this.setDemoModeParameter(DemoMode.ALL, 0);
        }

        if (AUTO_TOGGLE_DISPLAY_TYPE) {
            setInterval(() => {
                const newDisplayType = this.config.displayType === DisplayType.SIMPLE
                    ? DisplayType.AUTHENTIC
                    : DisplayType.SIMPLE;
                this.setConfig(this.config.edit().withDisplayType(newDisplayType).build());
            }, 5000);
        }
    }

    /**
     * Set whether this screen is visible to the user. When made invisible,
     * the WebGL context is destroyed and the screen is blank. This is useful
     * if there are many screens on a page (too many for Chrome to display)
     * but they're not all visible at the same time.
     */
    public setVisible(visible: boolean): void {
        if (visible !== this.visible) {
            this.visible = visible;
            this.updateFromConfig(true);
        }
    }

    /**
     * Update the size of the display.
     *
     * @param textWidth the width of the text area in CSS pixels, not counting padding, as with the constructor.
     * @param frame if specified, the screen is exactly this size, which must fit the text area.
     */
    public setTextWidth(textWidth: number, frame?: ScreenFrame | undefined): void {
        this.textWidth = textWidth;
        this.frame = frame;
        this.updateFromConfig(true);
    }

    didAttachToFlipCard(flipCard: FlipCard): void {
        this.flipCard = flipCard;
    }

    willDetachFromFlipCard(): void {
        this.flipCard = undefined;
    }

    /**
     * Update the overlay options.
     */
    public setOverlayOptions(userOptions: OverlayOptions): void {
        // Fill in defaults.
        const options = {
            ...DEFAULT_OVERLAY_OPTIONS,
            ...userOptions
        } satisfies FullOverlayOptions;
        if (overlayOptionsEqual(options, this.overlayOptions)) {
            return;
        }
        this.overlayOptions = options;
        this.updateOverlay();
    }

    /**
     * Update the overlay canvas given the overlay options and the config.
     */
    private updateOverlay(): void {
        const configuredCanvas = this.configuredCanvas;
        if (configuredCanvas === undefined) {
            return;
        }

        const options = {
            ... this.overlayOptions,
            ... (this.config.grid ? {
                showBlockGrid: true,
                showCharGrid: true,
            } : {})
        };

        const showSelection = options.showSelection && !options.selection.isEmpty();
        const showOverlay = options.showBlockGrid || options.showCharGrid ||
            options.showHighlight !== undefined || options.showCursor || showSelection;
        if (showOverlay) {
            const width = configuredCanvas.canvas.width;
            const height = configuredCanvas.canvas.height;

            // Create overlay canvas if necessary.
            let overlayCanvas = this.overlayCanvas;
            if (overlayCanvas === undefined) {
                overlayCanvas = document.createElement("canvas");
                overlayCanvas.style.position = "absolute";
                overlayCanvas.style.top = "0";
                overlayCanvas.style.left = "0";
                overlayCanvas.style.pointerEvents = "none";
                this.node.append(overlayCanvas);

                this.overlayCanvas = overlayCanvas;
            }

            // Match the screen canvas. Do this before drawing, since resizing clears the canvas.
            overlayCanvas.style.width = configuredCanvas.canvas.style.width;
            overlayCanvas.style.height = configuredCanvas.canvas.style.height;
            if (overlayCanvas.width !== width || overlayCanvas.height !== height) {
                overlayCanvas.width = width;
                overlayCanvas.height = height;
            }

            // Whether to highlight a grid line.
            function isHighlighted(showHighlight: boolean, highlightValue: number, value: number): boolean {
                return showHighlight && (highlightValue === value || highlightValue + 1 === value);
            }

            // Clear the overlay. We draw in canvas pixels.
            const ctx = overlayCanvas.getContext("2d")!;
            ctx.save();
            ctx.clearRect(0, 0, width, height);

            // Draw columns.
            for (let x = 0; x <= configuredCanvas.screenWidthInBlocks; x++) {
                const highlighted = isHighlighted(options.showHighlight, options.highlightBlockColumn, x);
                const isCharLine = options.showCharGrid && x % TRS80_CHAR_WIDTH_IN_BLOCKS === 0;
                if (highlighted || options.showBlockGrid || isCharLine) {
                    ctx.lineWidth = isCharLine && !highlighted ? 2 : 1;
                    ctx.strokeStyle = highlighted ? GRID_HIGHLIGHT_COLOR : GRID_COLOR;
                    ctx.beginPath();
                    this.drawCurvedGridLine(ctx, x, 0, x, configuredCanvas.screenHeightInBlocks);
                    ctx.stroke();
                }
            }

            // Draw rows.
            for (let y = 0; y <= configuredCanvas.screenHeightInBlocks; y++) {
                const highlighted = isHighlighted(options.showHighlight, options.highlightBlockRow, y);
                const isCharLine = options.showCharGrid && y % TRS80_CHAR_HEIGHT_IN_BLOCKS === 0;
                if (highlighted || options.showBlockGrid || isCharLine) {
                    ctx.lineWidth = isCharLine && !highlighted ? 2 : 1;
                    ctx.strokeStyle = highlighted ? GRID_HIGHLIGHT_COLOR : GRID_COLOR;
                    ctx.beginPath();
                    this.drawCurvedGridLine(ctx, 0, y, configuredCanvas.screenWidthInBlocks, y);
                    ctx.stroke();
                }
            }

            // Draw cursor.
            if (options.showCursor && options.cursorPosition >= 0 && options.cursorPosition < configuredCanvas.screenCharCount) {
                const x = options.cursorPosition % configuredCanvas.screenWidthInChars;
                const y = Math.floor(options.cursorPosition / configuredCanvas.screenWidthInChars);

                ctx.fillStyle = GRID_HIGHLIGHT_COLOR;
                const charWidthInCssPixels = configuredCanvas.charWidthInCssPixels;
                const charHeightInCssPixels = configuredCanvas.charHeightInCssPixels;
                const pos1 = this.straightPosToCurvedPos(x * charWidthInCssPixels, y * charHeightInCssPixels);
                const pos2 = this.straightPosToCurvedPos((x + 1) * charWidthInCssPixels, y * charHeightInCssPixels);
                const pos3 = this.straightPosToCurvedPos((x + 1) * charWidthInCssPixels, (y + 1) * charHeightInCssPixels);
                const pos4 = this.straightPosToCurvedPos(x * charWidthInCssPixels, (y + 1) * charHeightInCssPixels);
                ctx.beginPath();
                ctx.moveTo(pos1.x, pos1.y);
                ctx.lineTo(pos2.x, pos2.y);
                ctx.lineTo(pos3.x, pos3.y);
                ctx.lineTo(pos4.x, pos4.y);
                ctx.fill();
            }

            // Draw selection.
            if (showSelection) {
                const dash = 5*this.devicePixelRatio;
                ctx.save();
                ctx.setLineDash([dash, dash]);
                for (let pass = 0; pass < 2; pass++) {
                    ctx.lineDashOffset = options.selectionAntsOffset*this.devicePixelRatio + pass*dash;
                    ctx.strokeStyle = ["black", "white"][pass];
                    ctx.beginPath();
                    this.drawCurvedGridLine(ctx, options.selection.x1, options.selection.y1,
                        options.selection.x2, options.selection.y1);
                    this.drawCurvedGridLine(ctx, options.selection.x2, options.selection.y1,
                        options.selection.x2, options.selection.y2);
                    this.drawCurvedGridLine(ctx, options.selection.x1, options.selection.y1,
                        options.selection.x1, options.selection.y2);
                    this.drawCurvedGridLine(ctx, options.selection.x1, options.selection.y2,
                        options.selection.x2, options.selection.y2);
                    ctx.stroke();
                }
                ctx.restore();
            }
            ctx.restore();
        } else {
            // Remove overlay.
            if (this.overlayCanvas !== undefined) {
                this.overlayCanvas.remove();
                this.overlayCanvas = undefined;
            }
        }
    }

    public setConfig(config: Config): void {
        super.setConfig(config);
        this.updateFromConfig();
    }

    public getConfig(): Config {
        return this.config;
    }

    /**
     * Convert curved (by CRT curvature) XY position to the original rectangular position.
     */
    private curvedPosToStraightPos(x: number, y: number): {x: number, y: number} {
        const configuredCanvas = this.configuredCanvas;
        if (configuredCanvas === undefined) {
            throw new Error("Screen is not visible");
        }
        // Correct for CRT curvature. It's centered on the text area (which is centered in the
        // raster) but normalized by the raster, so that every mode curves the same.
        const screenWidthInCssPixels = configuredCanvas.screenWidthInChars*configuredCanvas.charWidthInCssPixels;
        const screenHeightInCssPixels = configuredCanvas.screenHeightInChars*configuredCanvas.charHeightInCssPixels;
        const rasterWidthInCssPixels = configuredCanvas.rasterWidthInCssPixels;
        const rasterHeightInCssPixels = configuredCanvas.rasterHeightInCssPixels;
        const curvature = configuredCanvas.getCrtCurvature();
        x -= screenWidthInCssPixels/2;
        y -= screenHeightInCssPixels/2;
        const r2 = 4*(x*x + y*y)/(rasterWidthInCssPixels*rasterWidthInCssPixels + rasterHeightInCssPixels*rasterHeightInCssPixels);
        const r4 = r2*r2;
        const mult = 1 + curvature*r2 + curvature*r4;
        x = x*mult + screenWidthInCssPixels/2;
        y = y*mult + screenHeightInCssPixels/2;

        return {x, y};
    }

    /**
     * Convert rectangular XY position (CSS pixels, relative to the text area) to curved (by CRT
     * curvature) position (canvas pixels, relative to the canvas).
     */
    private straightPosToCurvedPos(x: number, y: number): {x: number, y: number} {
        const configuredCanvas = this.configuredCanvas;
        if (configuredCanvas === undefined) {
            throw new Error("Screen is not visible");
        }
        const devicePixelRatio = this.devicePixelRatio;
        x *= devicePixelRatio;
        y *= devicePixelRatio;
        // The curvature is centered on the text area (which is centered in the raster) but
        // normalized by the raster, so that every mode curves the same.
        const screenWidthInCanvasPixels = configuredCanvas.screenWidthInChars*configuredCanvas.charWidthInCssPixels*devicePixelRatio;
        const screenHeightInCanvasPixels = configuredCanvas.screenHeightInChars*configuredCanvas.charHeightInCssPixels*devicePixelRatio;
        const rasterWidthInCanvasPixels = configuredCanvas.rasterWidthInCssPixels*devicePixelRatio;
        const rasterHeightInCanvasPixels = configuredCanvas.rasterHeightInCssPixels*devicePixelRatio;
        const rasterDiagonalSquared = rasterWidthInCanvasPixels*rasterWidthInCanvasPixels +
            rasterHeightInCanvasPixels*rasterHeightInCanvasPixels;
        const curvature = configuredCanvas.getCrtCurvature();

        // I don't know how to invert this math, so build an inverse map. Make it on demand.
        if (this.straightPosToCurvedPosMap.length === 0 || this.straightPosToCurvedPosMapCurvature !== curvature) {
            this.invalidateStraightPosToCurvedPosMap();
            this.straightPosToCurvedPosMapCurvature = curvature;
            let prevStraightR = 0;
            let i = 0;
            // A straight radius is at least its curved one, so going to the corner of the
            // raster (which contains the text area) covers every straight radius in it.
            const maxR = Math.ceil(Math.hypot(rasterWidthInCanvasPixels, rasterHeightInCanvasPixels)/2) + 2;
            for (let r = 0; r < maxR; r++) {
                const r2 = 4*r*r/rasterDiagonalSquared;
                const r4 = r2*r2;
                const mult = 1 + curvature*r2 + curvature*r4;
                const straightR = r*mult;
                if (straightR > prevStraightR) {
                    while (i <= straightR) {
                        const t = (i - prevStraightR) / (straightR - prevStraightR);
                        this.straightPosToCurvedPosMap[i] = (r - 1) + t;
                        i += 1;
                    }
                }
                prevStraightR = straightR;
            }
            if (3 < 2) { // Disable code without generating a warning.
                // Plot curve, including error. For input to Plotter program.
                console.log("x [domain]\ty [hide]\tfixed x [hide]\terror");
                for (let i = 0; i < this.straightPosToCurvedPosMap.length; i++) {
                    const r = this.straightPosToCurvedPosMap[i];
                    const r2 = 4 * r * r / rasterDiagonalSquared;
                    const r4 = r2 * r2;
                    const mult = 1 + curvature * r2 + curvature * r4;
                    const straightR = r * mult;
                    console.log(i, r, straightR, straightR - i);
                }
            }
        }

        x -= screenWidthInCanvasPixels/2;
        y -= screenHeightInCanvasPixels/2;
        const rectR = Math.sqrt(x*x + y*y);
        const rectRFloor = Math.floor(rectR);
        const rectRFract = rectR - rectRFloor;
        const r = this.straightPosToCurvedPosMap[rectRFloor]*(1 - rectRFract) + this.straightPosToCurvedPosMap[rectRFloor + 1]*rectRFract;
        const ratio = rectR === 0 ? 1 : r/rectR;
        x = x*ratio + screenWidthInCanvasPixels/2 + configuredCanvas.paddingWidthInCssPixels*devicePixelRatio;
        y = y*ratio + screenHeightInCanvasPixels/2 + configuredCanvas.paddingHeightInCssPixels*devicePixelRatio;
        return {x, y};
    }

    /**
     * Invalidate the cache of straight-to-curved positions.
     */
    private invalidateStraightPosToCurvedPosMap() {
        this.straightPosToCurvedPosMap.splice(0, this.straightPosToCurvedPosMap.length);
    }

    /**
     * Draw a horizontal or vertical line that follows CRT curvature. Coordinates
     * are in blocks.
     */
    private drawCurvedGridLine(ctx: CanvasRenderingContext2D,
                               x1: number, y1: number,
                               x2: number, y2: number): void {

        const configuredCanvas = this.configuredCanvas;
        if (configuredCanvas === undefined) {
            throw new Error("Screen is not visible");
        }
        const blockWidthInCssPixels = configuredCanvas.blockWidthInCssPixels;
        const blockHeightInCssPixels = configuredCanvas.blockHeightInCssPixels;

        if (x1 === x2) {
            // Vertical line.
            const x = x1*blockWidthInCssPixels;
            for (let y = y1; y <= y2; y++) {
                let pos = this.straightPosToCurvedPos(x, y*blockHeightInCssPixels);
                if (y === y1) {
                    ctx.moveTo(pos.x, pos.y);
                } else {
                    ctx.lineTo(pos.x, pos.y);
                }
            }
        } else {
            // Horizontal line.
            const y = y1*blockHeightInCssPixels;
            for (let x = x1; x <= x2; x++) {
                let pos = this.straightPosToCurvedPos(x*blockWidthInCssPixels, y);
                if (x === x1) {
                    ctx.moveTo(pos.x, pos.y);
                } else {
                    ctx.lineTo(pos.x, pos.y);
                }
            }
        }
    }

    /**
     * Send a new mouse event to listeners.
     */
    private emitMouseActivity(type: ScreenMouseEventType, event: MouseEvent, shiftKey: boolean): void {
        const configuredCanvas = this.configuredCanvas;
        if (configuredCanvas === undefined) {
            return;
        }
        // Position in CSS pixels, relative to upper-left.
        const {x, y} = this.curvedPosToStraightPos(
            event.offsetX - configuredCanvas.paddingWidthInCssPixels,
            event.offsetY - configuredCanvas.paddingHeightInCssPixels);

        // Convert to blocks.
        const blockX = Math.min(configuredCanvas.screenWidthInBlocks - 1, Math.max(0, Math.floor(x / configuredCanvas.blockWidthInCssPixels)));
        const blockY = Math.min(configuredCanvas.screenHeightInBlocks - 1, Math.max(0, Math.floor(y / configuredCanvas.blockHeightInCssPixels)));
        const position = new ScreenMousePosition(blockX, blockY, configuredCanvas.screenWidthInChars);
        this.mouseActivity.dispatch(new ScreenMouseEvent(type, position, shiftKey));
    }

    /**
     * Handle a new mouse event.
     */
    private onMouseEvent(type: ScreenMouseEventType, event: MouseEvent): void {
        if (this.configuredCanvas === undefined) {
            return;
        }
        if (type === "mousemove" &&
            this.lastMouseEvent !== undefined &&
            (this.lastMouseEvent.buttons & 1) !== 0 &&
            (event.buttons & 1) === 0) {

            // Mouse was release since the last event, probably outside the canvas or window.
            // Fake a mouse up event.
            this.emitMouseActivity("mouseup", event, event.shiftKey);
        }
        this.lastMouseEvent = event;
        this.emitMouseActivity(type, event, event.shiftKey);

        if (DEMO_MODE_ENABLED && type === "mousemove" && demoModifierKeys(event)) {
            const value = Math.max((1 - this.devicePixelRatio*event.offsetY/this.configuredCanvas.canvas.height)*1.5, 0);
            this.setDemoModeParameter(this.demoMode, value);
        }
    }

    /**
     * Handle a new keyboard events.
     */
    private onKeyEvent(event: KeyboardEvent): void {
        if (this.configuredCanvas === undefined) {
            return;
        }
        if (this.lastMouseEvent !== undefined) {
            // Only shift keys really matter.
            this.emitMouseActivity("mousemove", this.lastMouseEvent, event.shiftKey);
        }

        if (DEMO_MODE_ENABLED && event.type === "keydown" && demoModifierKeys(event)) {
            if (event.key === "A") {
                this.demoMode = DemoMode.ALL;
            } else if (event.key === "Z") {
                if (this.demoMode === DemoMode.ZOOM) {
                    this.zoomPointIndex = (this.zoomPointIndex + 1) % ZOOM_POINTS.length;
                } else {
                    this.demoMode = DemoMode.ZOOM;
                }
                this.configuredCanvas.zoomPoint.values[0] = ZOOM_POINTS[this.zoomPointIndex][0];
                this.configuredCanvas.zoomPoint.values[1] = ZOOM_POINTS[this.zoomPointIndex][1];
                this.configuredCanvas.needRedraw = true;
            } else if (event.key === "X") {
                this.setDemoModeParameter(this.demoMode, 1.0);
            } else if (event.key === "S") {
                this.setDemoModeParameter(this.demoMode, 0.0);
            } else if (event.code >= "Digit0" && event.code <= "Digit9") {
                this.demoMode = parseInt(event.code.substring(5)) as DemoMode;
            }
        }
    }

    private setDemoModeParameter(demoMode: DemoMode, value: number) {
        if (this.configuredCanvas === undefined) {
            return;
        }

        switch (demoMode) {
            case DemoMode.OFF:
                // Do nothing.
                break;

            case DemoMode.CRT_CURVATURE:
                this.configuredCanvas.crtCurvature.values[0] = clamp(0, value*DEFAULT_CRT_CURVATURE, DEFAULT_CRT_CURVATURE*2);
                break;

            case DemoMode.SCANLINES:
                this.configuredCanvas.scanlines.values[0] = clamp(0, value*DEFAULT_SCANLINES, 1);
                break;

            case DemoMode.DOT_BLUR:
                this.configuredCanvas.dotHorizontalBlur.sigma = clamp(0, value*this.configuredCanvas.dotHorizontalBlurMaxInCanvasPixels, this.configuredCanvas.dotHorizontalBlurMaxInCanvasPixels*2);
                this.configuredCanvas.dotVerticalBlur.sigma = clamp(0, value*this.configuredCanvas.dotVerticalBlurMaxInCanvasPixels, this.configuredCanvas.dotVerticalBlurMaxInCanvasPixels*2);
                break;

            case DemoMode.PHOSPHOR:
                this.configuredCanvas.phosphor.values[0] = clamp(0, value*DEFAULT_PHOSPHOR, 1);
                break;

            case DemoMode.SCANLINE_BLOOM:
                this.configuredCanvas.scanlineBloom.values[0] = clamp(0, value*DEFAULT_SCANLINE_BLOOM, DEFAULT_SCANLINE_BLOOM*2);
                break;

            case DemoMode.HALATION:
                this.configuredCanvas.halation.values[0] = clamp(0, value*DEFAULT_HALATION, DEFAULT_HALATION*2);
                break;

            case DemoMode.BLACKPOINT:
                this.configuredCanvas.blackpoint.values[0] = clamp(0, value*DEFAULT_BLACKPOINT, DEFAULT_BLACKPOINT*2);
                break;

            case DemoMode.VIGNETTE:
                this.configuredCanvas.vignette.values[0] = clamp(0, value*DEFAULT_VIGNETTE, DEFAULT_VIGNETTE*2);
                break;

            case DemoMode.REFLECTION:
                this.configuredCanvas.reflection.values[0] = clamp(0, value*DEFAULT_REFLECTION, DEFAULT_REFLECTION*2);
                break;

            case DemoMode.ZOOM:
                this.configuredCanvas.zoom.values[0] = clamp(1, 1 + value*8, 1000);
                break;

            case DemoMode.ALL:
                this.setDemoModeParameter(DemoMode.CRT_CURVATURE, value);
                this.setDemoModeParameter(DemoMode.SCANLINES, value);
                this.setDemoModeParameter(DemoMode.DOT_BLUR, value);
                this.setDemoModeParameter(DemoMode.PHOSPHOR, value);
                this.setDemoModeParameter(DemoMode.SCANLINE_BLOOM, value);
                this.setDemoModeParameter(DemoMode.HALATION, value);
                this.setDemoModeParameter(DemoMode.BLACKPOINT, value);
                this.setDemoModeParameter(DemoMode.VIGNETTE, value);
                this.setDemoModeParameter(DemoMode.REFLECTION, value);
                // Not zoom.
                break;
        }

        this.configuredCanvas.needRedraw = true;
    }

    /**
     * Update the screen from the config and other state.
     */
    private updateFromConfig(force = false): void {
        if (this.visible) {
            // Remember old values.
            const oldScreenSize = this.configuredCanvas === undefined ? undefined : this.getScreenSize();
            const oldScreenColor = this.configuredCanvas === undefined ? undefined : this.getScreenColor();

            if (force ||
                this.configuredCanvas === undefined ||
                !this.configuredCanvas.config.equals(this.config)) {

                // Make a new configured canvas.
                const oldCanvas = this.configuredCanvas?.canvas;
                // Free the old WebGL context now rather than when it's collected, since
                // browsers limit how many can be alive at once.
                this.configuredCanvas?.getContext().getExtension("WEBGL_lose_context")?.loseContext();
                this.configuredCanvas = new ConfiguredCanvas(this.config, this.textWidth, this.frame, this.devicePixelRatio,
                    this.memory, this.isExpandedCharacters(), this.isAlternateCharacters(), this.getScreenMode(),
                    this.getInverseVideo(), this.displayOffset);
                if (oldCanvas !== undefined) {
                    oldCanvas.replaceWith(this.configuredCanvas.canvas);
                } else {
                    this.node.append(this.configuredCanvas.canvas);
                }
                this.configuredCanvas.canvas.addEventListener("mousemove", (event) => this.onMouseEvent("mousemove", event));
                this.configuredCanvas.canvas.addEventListener("mousedown", (event) => this.onMouseEvent("mousedown", event));
                this.configuredCanvas.canvas.addEventListener("mouseup", (event) => this.onMouseEvent("mouseup", event));
            }

            // Update grid.
            this.updateOverlay();

            // Call listeners.
            const newScreenSize = this.getScreenSize();
            if (oldScreenSize === undefined || !oldScreenSize.equals(newScreenSize)) {
                this.invalidateStraightPosToCurvedPosMap();
                this.onScreenSize.dispatch(newScreenSize);
            }
            const newScreenColor = this.getScreenColor();
            if (oldScreenColor === undefined || !oldScreenColor.equals(newScreenColor)) {
                this.onScreenColor.dispatch(newScreenColor);
            }
        } else {
            if (this.configuredCanvas !== undefined) {
                this.configuredCanvas.canvas.remove();
                this.configuredCanvas = undefined;
            }
        }
    }

    writeChar(address: number, value: number): void {
        super.writeChar(address, value);
        if (this.configuredCanvas !== undefined) {
            this.configuredCanvas.needRedraw = true;
        }
    }

    /**
     * Get the foreground color as a CSS color based on the current config.
     */
    public getForegroundColor(): string {
        if (this.configuredCanvas === undefined) {
            throw new Error("Screen is not visible");
        }
        // The brightest color actually looks a bit wrong when used in CSS
        // (it's too desaturated), so use nearly the brightest color.
        const FRACTION = 0.8;
        const colorMap = this.configuredCanvas.colorMap;
        const entry = Math.floor(FRACTION * colorMap.length / 4);
        const index = entry*4;
        return "#" + toHexByte(colorMap[index]) +
            toHexByte(colorMap[index + 1]) + toHexByte(colorMap[index + 2]);
    }

    /**
     * Get the background color as a CSS color based on the current config.
     */
    public getBackgroundColor(): string {
        if (this.configuredCanvas === undefined) {
            throw new Error("Screen is not visible");
        }
        const color = this.configuredCanvas.colorMap.subarray(0, 3);
        return "#" + toHexByte(color[0]) + toHexByte(color[1]) + toHexByte(color[2]);
    }

    /**
     * The border radius of the screen, in CSS pixels ("px" units).
     */
    public getBorderRadius(): number {
        return this.frame === undefined ? BORDER_RADIUS_FRACTION*this.textWidth : 0;
    }

    /**
     * The height of a character in the current screen mode, in CSS pixels. This works even
     * when the screen is invisible and has no canvas.
     */
    public getCharHeightInCssPixels(): number {
        const geometry = computeScreenGeometry(this.config.modelType, this.getScreenMode());
        return geometry.charHeightInDots*this.textWidth/geometry.rasterWidthInDots;
    }

    getNode(): HTMLElement {
        return this.node;
    }

    setExpandedCharacters(expanded: boolean): void {
        if (expanded !== this.isExpandedCharacters()) {
            super.setExpandedCharacters(expanded);
            this.configuredCanvas?.setExpandedCharacters(expanded);
        }
    }

    setAlternateCharacters(alternate: boolean): void {
        if (alternate !== this.isAlternateCharacters()) {
            super.setAlternateCharacters(alternate);
            this.configuredCanvas?.setAlternateCharacters(alternate);
        }
    }

    setScreenMode(screenMode: ScreenMode) {
        if (screenMode !== this.getScreenMode()) {
            super.setScreenMode(screenMode);
            this.updateFromConfig(true);
        }
    }

    setInverseVideo(inverseVideo: boolean) {
        if (inverseVideo !== this.getInverseVideo()) {
            super.setInverseVideo(inverseVideo);
            this.configuredCanvas?.setInverseVideo(inverseVideo);
        }
    }

    /**
     * Also tell the canvas, so that it redraws with the new offset.
     */
    protected setDisplayOffset(offset: number): void {
        if (offset !== this.displayOffset) {
            super.setDisplayOffset(offset);
            this.configuredCanvas?.setDisplayOffset(offset);
        }
    }

    /**
     * The setters that the base class calls take care of the modes, so only redraw the
     * restored video memory.
     */
    restore(state: Trs80ScreenState): void {
        super.restore(state);
        if (this.configuredCanvas !== undefined) {
            this.configuredCanvas.needRedraw = true;
        }
    }

    /**
     * Returns the canvas as an <img> element that can be resized. Despite the
     * "async" name, there's still some synchronous work, about 13ms.
     */
    public asImageAsync(): Promise<HTMLImageElement> {
        if (this.configuredCanvas === undefined) {
            return Promise.reject(new Error("Screen is not visible"));
        }
        return this.configuredCanvas.asImageAsync();
    }

    /**
     * Make a canvas from the sub-rectangle section.
     */
    public makeSelectionCanvas(selection: Selection): HTMLCanvasElement {
        if (this.configuredCanvas === undefined) {
            throw new Error("Screen is not visible");
        }
        return this.configuredCanvas.makeSelectionCanvas(selection);
    }

    public getScreenSize(): ScreenSize {
        if (this.configuredCanvas === undefined) {
            throw new Error("Screen is not visible");
        }
        return this.configuredCanvas.getScreenSize();
    }

    /**
     * Get the color of the phosphor and background.
     */
    public getScreenColor(): ScreenColor {
        return new ScreenColor(
            this.getForegroundColor(),
            this.getBackgroundColor()
        );
    }

    /**
     * Registers a callback for changes to the screen size. The callback is called synchronously
     * immediately with the current screen size, and subsequently whenever the size changes.
     * Returns a function that can be used to unsubscribe.
     */
    public listenForScreenSize(callback: (screenSize: ScreenSize) => void): () => void {
        const unsub = this.onScreenSize.subscribe(callback);
        callback(this.getScreenSize());
        return unsub;
    }

    /**
     * Registers a callback for changes to the screen color. The callback is called synchronously
     * immediately with the current screen color, and subsequently whenever the color changes.
     * Returns a function that can be used to unsubscribe.
     */
    public listenForScreenColor(callback: (screenSize: ScreenColor) => void): () => void {
        const unsub = this.onScreenColor.subscribe(callback);
        callback(this.getScreenColor());
        return unsub;
    }
}
