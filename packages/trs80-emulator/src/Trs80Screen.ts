import {CGChip, Config, Configurable, ModelType} from "./Config.js";
import {assertNever, word} from "z80-base";
import {modelTypeFromString, modelTypeToNumber} from "./ModelType.js";

// How much memory in the video system.
const MODEL_1_AND_3_VIDEO_MEMORY_SIZE = 1024;
const MODEL_4_VIDEO_MEMORY_SIZE = 2048;
/**
 * Bytes of video memory we allocate, the most that any model needs. The CRTC's start
 * address wraps around within it.
 */
export const VIDEO_MEMORY_SIZE = Math.max(MODEL_1_AND_3_VIDEO_MEMORY_SIZE, MODEL_4_VIDEO_MEMORY_SIZE);

/**
 * What mode the screen is in right now.
 */
export enum ScreenMode {
    TEXT_64_BY_16,
    TEXT_80_BY_24,
}

/**
 * For saving the internal state of the TRS-80 screen.
 */
export class Trs80ScreenState {
    public constructor(public readonly memory: Uint8Array<ArrayBuffer>,
                       public readonly expanded: boolean,
                       public readonly alternate: boolean,
                       public readonly screenMode: ScreenMode,
                       public readonly inverseVideo: boolean,
                       public readonly crtcAddress: number,
                       public readonly crtcRegisters: Uint8Array<ArrayBuffer>) {

        // Nothing.
    }
}

/**
 * Convert a Model I video RAM byte to the Model III character code that looks the same, for
 * consumers that draw with the Model III font.
 *
 * The Model I Level II ROM stores capital letters as 0x00 to 0x1F, which the Model I's lowercase
 * character generator (the Radio Shack modification) displays as capitals. It displays 0xC0 to 0xFF
 * as the same 2x3 graphics as 0x80 to 0xBF. The Model III font has other glyphs at those codes.
 * (With the original character generator, bit 6 is computed in video RAM so none of these values
 * ever appear.) Everything else is the same on both models.
 */
export function model1ScreenCodeToModel3(value: number): number {
    if (value < 0x20) {
        return value + 0x40;
    } else if (value >= 0xC0) {
        return value - 0x40;
    } else {
        return value;
    }
}

/**
 * See the FONT.md file for an explanation of this, but basically bit 6 is the NOR of bits 5 and 7.
 */
function computeVideoBit6(value: number): number {
    const bit5 = (value >> 5) & 1;
    const bit7 = (value >> 7) & 1;
    const bit6 = (bit5 | bit7) ^ 1;

    return (value & 0xBF) | (bit6 << 6);
}

/**
 * Width and height, in characters, of the screen in the given mode.
 */
export function getScreenModeDimensions(screenMode: ScreenMode): {width: number, height: number} {
    switch (screenMode) {
        case ScreenMode.TEXT_64_BY_16:
            return {width: 64, height: 16};
        case ScreenMode.TEXT_80_BY_24:
            return {width: 80, height: 24};
        default:
            assertNever(screenMode);
    }
}

/**
 * Number of characters on the screen in the given mode.
 */
function getScreenModeSize(screenMode: ScreenMode): number {
    const {width, height} = getScreenModeDimensions(screenMode);
    return width*height;
}

/**
 * The character generator that a model came with, which a screenshot leaves out.
 */
function getStockCgChip(modelType: ModelType): CGChip {
    switch (modelType) {
        case ModelType.MODEL1:
            return CGChip.ORIGINAL;

        case ModelType.MODEL3:
        case ModelType.MODEL4:
            return CGChip.LOWER_CASE;

        default:
            assertNever(modelType);
    }
}

/**
 * The name of a character generator in a screenshot.
 */
function cgChipToScreenshotString(cgChip: CGChip): string {
    switch (cgChip) {
        case CGChip.ORIGINAL:
            return "original";

        case CGChip.LOWER_CASE:
            return "lowerCase";

        default:
            assertNever(cgChip);
    }
}

/**
 * Parse the name of a character generator from a screenshot. Throws on an unknown name.
 */
function screenshotStringToCgChip(name: string): CGChip {
    switch (name) {
        case "original":
            return CGChip.ORIGINAL;

        case "lowerCase":
            return CGChip.LOWER_CASE;

        default:
            throw new Error("Invalid screenshot character generator " + name);
    }
}

/**
 * The name of a screen mode in a screenshot.
 */
function screenModeToScreenshotString(screenMode: ScreenMode): string {
    switch (screenMode) {
        case ScreenMode.TEXT_64_BY_16:
            return "64x16";

        case ScreenMode.TEXT_80_BY_24:
            return "80x24";

        default:
            assertNever(screenMode);
    }
}

/**
 * Parse the name of a screen mode from a screenshot. Throws on an unknown name.
 */
function screenshotStringToScreenMode(name: string): ScreenMode {
    switch (name) {
        case "64x16":
            return ScreenMode.TEXT_64_BY_16;

        case "80x24":
            return ScreenMode.TEXT_80_BY_24;

        default:
            throw new Error("Invalid screenshot screen mode " + name);
    }
}

/**
 * A screenshot as JSON. Only the model and the characters are always there. The other fields
 * are left out when they have their default value, which is the stock character generator
 * for the model, 64x16, and false.
 */
interface ScreenshotJson {
    // The model's number as a string ("1", "3", or "4"), as the command line's --model takes.
    model: string;
    // See cgChipToScreenshotString().
    characterGenerator?: string;
    // See screenModeToScreenshotString().
    mode?: string;
    expanded?: boolean;
    alternate?: boolean;
    inverse?: boolean;
    // Base-64 encoding of the run-length-encoded displayed characters (see encodeRunLengths()).
    chars: string;
}

/**
 * Get an optional boolean field from a parsed screenshot, defaulting to false. Throws if it's
 * there but isn't a boolean.
 */
function getScreenshotBoolean(json: Record<string, unknown>, name: string): boolean {
    const value = json[name];
    if (value === undefined) {
        return false;
    }
    if (typeof value !== "boolean") {
        throw new Error(`Invalid screenshot ${name} value ${value}`);
    }
    return value;
}

/**
 * Get an optional string field from a parsed screenshot. Throws if it's there but isn't a string.
 */
function getScreenshotString(json: Record<string, unknown>, name: string): string | undefined {
    const value = json[name];
    if (value !== undefined && typeof value !== "string") {
        throw new Error(`Invalid screenshot ${name} value ${value}`);
    }
    return value;
}

/**
 * Run-length encode characters for a screenshot, as (value,count) pairs with a max count
 * of 255. Bytes in the range 33 to 127 inclusive have an implicit count of 1.
 */
function encodeRunLengths(chars: Uint8Array): number[] {
    const buf: number[] = [];

    // Index in buf of the count of the run we're in, or undefined if the last entry was
    // a byte without a count. We can't just look at the last two bytes of buf, since they
    // might not be a (value,count) pair.
    let runCountIndex: number | undefined = undefined;
    for (const value of chars) {
        if (value > 32 && value < 128) {
            // Bytes in this range don't store a count.
            buf.push(value);
            runCountIndex = undefined;
        } else if (runCountIndex !== undefined && buf[runCountIndex - 1] === value && buf[runCountIndex] < 255) {
            // Increment existing count.
            buf[runCountIndex] += 1;
        } else {
            // New entry.
            buf.push(value, 1);
            runCountIndex = buf.length - 1;
        }
    }

    return buf;
}

/**
 * Base class for displaying a screen.
 */
export class Trs80Screen implements Configurable {
    /** Display memory (distinct from system RAM). We can't ever reassign this because a reference
     * to it is kept in a shader in CanvasScreen. So allocate the most we'll need from it. */
    protected readonly memory = new Uint8Array(VIDEO_MEMORY_SIZE);
    protected config = Config.makeDefault();
    private expanded = false;
    private alternate = false;
    private screenMode = ScreenMode.TEXT_64_BY_16;
    private inverseVideo = false;
    // Motorola MC6835 (Model 4):
    private crtcAddress = 0;
    private crtcRegisters = new Uint8Array(16);
    protected displayOffset = 0;

    /**
     * Set the config for this screen.
     */
    public setConfig(config: Config): void {
        this.config = config;

        switch (this.config.modelType) {
            case ModelType.MODEL1:
            case ModelType.MODEL3:
                // Only the Model 4 has 80x24, so leave it if we were a Model 4 in that mode.
                this.screenMode = ScreenMode.TEXT_64_BY_16;
                // We only emulate the Model 4's CRTC, so forget its start address.
                this.crtcAddress = 0;
                this.crtcRegisters.fill(0);
                this.setDisplayOffset(0);
                break;

            case ModelType.MODEL4:
                break;

            default:
                assertNever(this.config.modelType);
        }
    }

    /**
     * Get the config for this screen.
     */
    public getConfig(): Config {
        return this.config;
    }

    /**
     * Return a state structure for later restoring with {@link #restore()}.
     */
    public save(): Trs80ScreenState {
        // Copy the arrays, since they keep changing as the program runs. The display offset is
        // derived from the CRTC registers.
        return new Trs80ScreenState(this.memory.slice(), this.expanded, this.alternate, this.screenMode,
            this.inverseVideo, this.crtcAddress, this.crtcRegisters.slice());
    }

    /**
     * Restore state saved by {@link #save()}. The modes go through their setters, so that
     * subclasses can react to them (for example by resizing their display).
     */
    public restore(state: Trs80ScreenState): void {
        this.memory.set(state.memory);
        this.setExpandedCharacters(state.expanded);
        this.setAlternateCharacters(state.alternate);
        this.setScreenMode(state.screenMode);
        this.setInverseVideo(state.inverseVideo);
        this.crtcAddress = state.crtcAddress;
        this.crtcRegisters.set(state.crtcRegisters);
        this.setDisplayOffset(this.computeDisplayOffset());
    }

    /**
     * Write a character to screen memory.
     * @param address address of the character, from 0.
     * @param value the 0-255 value to write.
     */
    public writeChar(address: number, value: number): void {
        if (this.config.cgChip === CGChip.ORIGINAL) {
            // No bit 6 in video memory, need to compute it.
            value = computeVideoBit6(value);
        }

        this.memory[address] = value;
    }

    /**
     * Read a character from screen memory.
     * @param address address of the character, from 0.
     * @return value the 0-255 value.
     */
    public readChar(address: number): number {
        return this.memory[address];
    }

    /**
     * Bulk-read characters from screen memory.
     * @param target the array to write the bytes to.
     * @param targetOffset start address within the target array.
     * @param begin start address within our own memory.
     * @param length number of bytes to copy.
     */
    public readChars(target: Uint8Array, targetOffset: number, begin: number, length: number): void {
        target.set(this.memory.subarray(begin, begin + length), targetOffset);
    }

    /**
     * Enable or disable expanded (wide) character mode.
     */
    public setExpandedCharacters(expanded: boolean): void {
        this.expanded = expanded;
    }

    /**
     * Return whether we're in expanded (wide) character mode.
     */
    public isExpandedCharacters(): boolean {
        return this.expanded;
    }

    /**
     * Enable or disable alternate (Katakana) character mode.
     */
    public setAlternateCharacters(alternate: boolean): void {
        this.alternate = alternate;
    }

    /**
     * Return whether we're in alternate (Katakana) character mode.
     */
    public isAlternateCharacters(): boolean {
        return this.alternate;
    }

    /** Set the current major screen mode. */
    public setScreenMode(screenMode: ScreenMode): void {
        this.screenMode = screenMode;
    }

    /** Get the current major screen mode. */
    public getScreenMode(): ScreenMode {
        return this.screenMode;
    }

    /** Set whether 128..255 should be inverse video of 0.127. */
    public setInverseVideo(inverseVideo: boolean): void {
        this.inverseVideo = inverseVideo;
    }

    /** Get whether 128..255 should be inverse video of 0.127. */
    public getInverseVideo(): boolean {
        return this.inverseVideo;
    }

    /**
     * Set the Motorola MC6835 address for the next register write.
     */
    public setCrtcAddress(address: number): void {
        this.crtcAddress = address & 0x0F;
    }

    /**
     * Set the Motorola MC6835 value for the address set by {@link setCrtcAddress}.
     */
    public setCrtcRegister(value: number): void {
        // Most of these are ignored by us, and, in fact, on a MC6835 (Model 4),
        // are fixed at the factory.
        this.crtcRegisters[this.crtcAddress] = value;
        if (this.crtcAddress === 12 || this.crtcAddress === 13) {
            this.setDisplayOffset(this.computeDisplayOffset());
        }
    }

    /**
     * Compute the display start offset within video memory from the CRTC's start address
     * registers, R12 (high) and R13 (low).
     */
    private computeDisplayOffset(): number {
        return word(this.crtcRegisters[12], this.crtcRegisters[13]) % VIDEO_MEMORY_SIZE;
    }

    /**
     * Set the character display offset as an 11-bit value (2 kB). Defaults to 0. The
     * upper-left of the screen should show the character at this.memory[offset].
     */
    protected setDisplayOffset(offset: number): void {
        this.displayOffset = offset;
    }

    /**
     * Get the characters on the screen, in row-major order: 64×16 or 80×24 of them,
     * depending on the screen mode, starting at the CRTC's start address and wrapping
     * around within video memory. Returns a copy, which the caller may keep.
     */
    public getDisplayedChars(): Uint8Array {
        const size = getScreenModeSize(this.screenMode);

        // Common case, no wrap-around. The display offset is always 0 on the Model I and III.
        const begin = this.displayOffset;
        const end = begin + size;
        if (end <= VIDEO_MEMORY_SIZE) {
            return this.memory.slice(begin, end);
        }

        // Wraps around the end of video memory.
        const displayedChars = new Uint8Array(size);
        const firstPart = this.memory.subarray(begin, VIDEO_MEMORY_SIZE);
        displayedChars.set(firstPart, 0);
        displayedChars.set(this.memory.subarray(0, size - firstPart.length), firstPart.length);

        return displayedChars;
    }

    /**
     * Width and height, in characters, of what the screen shows: in expanded mode each character
     * is two columns wide, so 64×16 becomes 32×16 and 80×24 becomes 40×24.
     */
    public getVisibleDimensions(): {width: number, height: number} {
        const {width, height} = getScreenModeDimensions(this.screenMode);
        return {width: this.expanded ? width/2 : width, height};
    }

    /**
     * Get the characters the screen shows, in row-major order, as many as
     * {@link getVisibleDimensions} says. In expanded mode the hardware shows only the
     * characters in the even columns of {@link getDisplayedChars}, each twice as wide, so this
     * leaves out the odd ones. Returns a copy, which the caller may keep.
     */
    public getVisibleChars(): Uint8Array {
        const displayedChars = this.getDisplayedChars();
        if (!this.expanded) {
            return displayedChars;
        }

        return displayedChars.filter((_, i) => i % 2 === 0);
    }

    /**
     * Convert an index into {@link getDisplayedChars} to one into {@link getVisibleChars}. In
     * expanded mode a character in an odd column isn't shown; this gives the visible character
     * that covers its place, the one to its left.
     */
    public displayedIndexToVisibleIndex(displayedIndex: number): number {
        return this.expanded ? Math.floor(displayedIndex/2) : displayedIndex;
    }

    /**
     * Clear the screen with spaces.
     */
    public cls(): void {
        this.memory.fill(32);
    }

    /**
     * Get the string as one long string (without newlines) of the characters the screen shows,
     * as {@link getVisibleChars} gives them. On a Model I the screen codes are converted the way
     * they look, since the Level II ROM stores capitals as 0x00 to 0x1F.
     */
    public asString(): string {
        const isModel1 = this.config.modelType === ModelType.MODEL1;
        const visibleChars = this.getVisibleChars();

        let contents = "";
        for (let i = 0; i < visibleChars.length; i++) {
            const value = visibleChars[i];
            contents += String.fromCharCode(isModel1 ? model1ScreenCodeToModel3(value) : value);
        }
        return contents;
    }

    /**
     * Fill the screen with the screenshot, which was made by {@link getScreenshot}. Sets the
     * config's model and character generator, the screen mode, the expanded, inverse video,
     * and alternate character modes, and the display start address (to 0), then writes the
     * characters. An empty string is a blank screen.
     *
     * Also reads the original format, version 0, which is "0:" and a base-64 encoding of one
     * byte that's 1 if the characters are expanded and 0 otherwise, then the run-length-encoded
     * characters. These were always drawn on a Model III, with Model I screen codes converted
     * to the ones that look the same there, so they're shown on a Model III.
     *
     * @throws Error if the screenshot is in neither format, or a field is invalid.
     */
    public displayScreenshot(screenshot: string): void {
        let modelType = ModelType.MODEL3;
        let cgChip = CGChip.LOWER_CASE;
        let screenMode = ScreenMode.TEXT_64_BY_16;
        let expanded = false;
        let inverseVideo = false;
        let alternate = false;
        // The run-length-encoded characters, as a binary string.
        let runs = "";

        if (screenshot.startsWith("{")) {
            const json: unknown = JSON.parse(screenshot);
            if (typeof json !== "object" || json === null || Array.isArray(json)) {
                throw new Error("Screenshot is not a JSON object");
            }
            const fields = json as Record<string, unknown>;

            const modelName = getScreenshotString(fields, "model");
            const parsedModelType = modelName === undefined ? undefined : modelTypeFromString(modelName);
            if (parsedModelType === undefined) {
                throw new Error("Invalid screenshot model " + modelName);
            }
            modelType = parsedModelType;

            const cgChipName = getScreenshotString(fields, "characterGenerator");
            cgChip = cgChipName === undefined ? getStockCgChip(modelType) : screenshotStringToCgChip(cgChipName);

            const modeName = getScreenshotString(fields, "mode");
            screenMode = modeName === undefined ? ScreenMode.TEXT_64_BY_16 : screenshotStringToScreenMode(modeName);

            expanded = getScreenshotBoolean(fields, "expanded");
            alternate = getScreenshotBoolean(fields, "alternate");
            inverseVideo = getScreenshotBoolean(fields, "inverse");

            const chars = getScreenshotString(fields, "chars");
            if (chars === undefined) {
                throw new Error("Screenshot has no characters");
            }
            runs = atob(chars);
        } else if (screenshot.startsWith("0:")) {
            const s = atob(screenshot.substring(2));
            if (s.length === 0) {
                throw new Error("Screenshot string is empty");
            }
            expanded = s.charCodeAt(0) === 1;
            runs = s.substring(1);
        } else if (screenshot !== "") {
            throw new Error("Invalid screenshot format");
        }

        const config = this.config.edit().withModelType(modelType).withCGChip(cgChip).build();
        if (!config.isValid()) {
            throw new Error("Invalid screenshot character generator for the model");
        }
        if (screenMode === ScreenMode.TEXT_80_BY_24 && modelType !== ModelType.MODEL4) {
            throw new Error("Screenshot is 80x24 but not from a Model 4");
        }

        // Set the config first, since for a Model I or III it puts the screen back in 64x16.
        this.setConfig(config);
        this.setScreenMode(screenMode);
        this.setExpandedCharacters(expanded);
        this.setInverseVideo(inverseVideo);
        this.setAlternateCharacters(alternate);
        this.resetDisplayStart();
        this.writeRunLengths(runs, getScreenModeSize(screenMode));
    }

    /**
     * Write run-length-encoded characters (see {@link encodeRunLengths}) to the start of video
     * memory. Until October 2026 the encoder could corrupt the run-length encoding, so some
     * saved screenshots decode to the wrong length. Rather than throw, show what we can: drop
     * anything past the end of the screen and pad a short one with spaces.
     *
     * @param runs the encoded characters, as a binary string.
     * @param size the number of characters on the screen.
     */
    private writeRunLengths(runs: string, size: number): void {
        let index = 0;
        for (let i = 0; i < runs.length && index < size; i++) {
            const value = runs.charCodeAt(i);
            let count = 1;
            if (value > 32 && value < 128) {
                // Implicit count of 1.
            } else {
                i++;
                if (i === runs.length) {
                    // Missing count, stop here and pad below.
                    break;
                }
                count = runs.charCodeAt(i);
            }

            // Emit "count" values.
            while (count-- > 0 && index < size) {
                this.writeChar(index++, value);
            }
        }

        // Pad a short screenshot.
        while (index < size) {
            this.writeChar(index++, 32);
        }
    }

    /**
     * Make the screen show video memory from its start, clearing the CRTC's start address.
     */
    public resetDisplayStart(): void {
        this.crtcRegisters[12] = 0;
        this.crtcRegisters[13] = 0;
        this.setDisplayOffset(0);
    }

    /**
     * Get a string that records what the screen shows, for {@link displayScreenshot}. It's a
     * JSON object (see {@link ScreenshotJson}) with the model, the characters as displayed
     * (so the CRTC's start address isn't recorded), and whatever modes aren't at their defaults.
     *
     * Might want to also call flashNode() in the trs80-emulator-web project.
     */
    public getScreenshot(): string {
        const modelType = this.config.modelType;
        const screenMode = this.getScreenMode();

        const runs = encodeRunLengths(this.getDisplayedChars());
        // Everything but the characters, which go last, after the short fields, for whoever
        // reads the database.
        const json: Omit<ScreenshotJson, "chars"> = {
            model: modelTypeToNumber(modelType).toString(),
        };
        if (this.config.cgChip !== getStockCgChip(modelType)) {
            json.characterGenerator = cgChipToScreenshotString(this.config.cgChip);
        }
        if (screenMode !== ScreenMode.TEXT_64_BY_16) {
            json.mode = screenModeToScreenshotString(screenMode);
        }
        if (this.isExpandedCharacters()) {
            json.expanded = true;
        }
        if (this.isAlternateCharacters()) {
            json.alternate = true;
        }
        if (this.getInverseVideo()) {
            json.inverse = true;
        }
        const screenshot: ScreenshotJson = {
            ...json,
            chars: btoa(runs.map(n => String.fromCharCode(n)).join("")),
        };

        return JSON.stringify(screenshot);
    }
}
