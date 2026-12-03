import {CGChip, computeScreenGeometry, getScreenFont, ModelType, ScreenMode} from "trs80-emulator";
import type {Font} from "trs80-base";

// What trs80-emulator-web shows by default: white P4 phosphor on a dark green
// screen (AUTHENTIC_BACKGROUND in CanvasScreen.ts).
const FOREGROUND = [0xFF, 0xFF, 0xFF];
const BACKGROUND = [0x33, 0x48, 0x43];

/**
 * Everything about the screen that {@link FrameRenderer} needs to draw it, kept as a copy
 * so that a recording can hold many of them.
 */
export interface ScreenSnapshot {
    /** The displayed characters, 64x16 or 80x24 of them, including the unseen odd columns of expanded mode. */
    chars: Uint8Array;
    screenMode: ScreenMode;
    /** Whether the characters are double width. */
    expanded: boolean;
    /** Whether the alternate character set is selected. */
    alternate: boolean;
    /** Whether characters 128 to 255 are drawn as inverse video of 0 to 127. */
    inverse: boolean;
}

/**
 * Rasterizes screen snapshots into RGB24 frames, for one model and character generator. The
 * frame is the model's raster plus a margin on every side, drawn as trs80-emulator-web's canvas
 * would, with the same geometry and fonts, but with nearest-neighbor sampling and no effects.
 */
export class FrameRenderer {
    /** Width of a frame, in dots. */
    public readonly width: number;
    /** Height of a frame, in dots. */
    public readonly height: number;
    private readonly padding: number;
    private readonly rasterWidth: number;
    private readonly rasterHeight: number;
    private readonly fontSheets = new Map<Font, [Uint8Array | undefined, Uint8Array | undefined]>();

    /**
     * Make a renderer for this model and character generator. The frame has a margin around
     * the raster, in the same dots, so that text and graphics don't sit flush against the
     * edge: 10 dots for the 512-dot raster (what trs80-emulator-web uses for its default display
     * type), scaled with the raster's width and kept even so that the frame's dimensions are
     * even, which yuv420p H.264 requires.
     */
    constructor(private readonly modelType: ModelType, private readonly cgChip: CGChip) {
        const geometry = computeScreenGeometry(modelType, ScreenMode.TEXT_64_BY_16);
        this.rasterWidth = geometry.rasterWidthInDots;
        this.rasterHeight = geometry.rasterHeightInDots;
        this.padding = 2*Math.round(this.rasterWidth*10/512/2);
        this.width = this.rasterWidth + 2*this.padding;
        this.height = this.rasterHeight + 2*this.padding;
    }

    /**
     * The font sheet for a font, cached because making one is slow.
     */
    private getFontSheet(font: Font, inverse: boolean): Uint8Array {
        let sheets = this.fontSheets.get(font);
        if (sheets === undefined) {
            sheets = [undefined, undefined];
            this.fontSheets.set(font, sheets);
        }
        const index = inverse ? 1 : 0;
        let sheet = sheets[index];
        if (sheet === undefined) {
            sheet = new Uint8Array(font.makeFontSheet(inverse));
            sheets[index] = sheet;
        }
        return sheet;
    }

    /**
     * Draw a snapshot into "out", an RGB24 buffer of width*height*3 bytes.
     */
    render(snapshot: ScreenSnapshot, out: Uint8Array): void {
        for (let i = 0; i < this.width*this.height; i++) {
            out[i*3 + 0] = BACKGROUND[0];
            out[i*3 + 1] = BACKGROUND[1];
            out[i*3 + 2] = BACKGROUND[2];
        }

        const geometry = computeScreenGeometry(this.modelType, snapshot.screenMode);
        const font = getScreenFont(this.modelType, this.cgChip, snapshot.screenMode, snapshot.alternate);
        const sheet = this.getFontSheet(font, snapshot.inverse);
        const {screenWidthInChars, screenHeightInChars, charWidthInDots, charHeightInDots} = geometry;
        const textHeight = screenHeightInChars*charHeightInDots;
        const top = this.padding + (this.rasterHeight - textHeight)/2;
        const cellWidth = snapshot.expanded ? 2*charWidthInDots : charWidthInDots;
        const sheetRowStride = 256*font.width;

        // The font texel column for each dot of a cell, and the cell's column for each dot.
        const texelColumns = new Int32Array(this.rasterWidth);
        const charColumns = new Int32Array(this.rasterWidth);
        for (let x = 0; x < this.rasterWidth; x++) {
            const cell = Math.floor(x/cellWidth);
            const dotInCell = x - cell*cellWidth;
            if (snapshot.expanded) {
                charColumns[x] = 2*cell;
                texelColumns[x] = Math.floor(dotInCell*font.width/cellWidth);
            } else {
                charColumns[x] = cell;
                texelColumns[x] = Math.floor(dotInCell*font.width/charWidthInDots);
            }
        }

        for (let y = 0; y < textHeight; y++) {
            const row = Math.floor(y/charHeightInDots);
            const texelRow = Math.floor((y - row*charHeightInDots)*font.height/charHeightInDots);
            const sheetRow = texelRow*sheetRowStride;
            let o = ((top + y)*this.width + this.padding)*3;
            for (let x = 0; x < this.rasterWidth; x++) {
                const ch = snapshot.chars[row*screenWidthInChars + charColumns[x]];
                const color = sheet[sheetRow + ch*font.width + texelColumns[x]] === 0 ? BACKGROUND : FOREGROUND;
                out[o++] = color[0];
                out[o++] = color[1];
                out[o++] = color[2];
            }
        }
    }
}
