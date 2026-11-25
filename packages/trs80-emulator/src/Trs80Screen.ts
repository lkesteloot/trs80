import {CGChip, Config, Configurable, ModelType} from "./Config.js";
import {
    TRS80_MODEL_1_AND_3_SCREEN_BEGIN,
    TRS80_MODEL_1_AND_3_SCREEN_END,
    TRS80_MODEL_4_SCREEN_BEGIN,
    TRS80_MODEL_4_SCREEN_END
} from "trs80-base";
import {assertNever, word} from "z80-base";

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
                       public readonly inverseVideo: boolean) {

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
        return new Trs80ScreenState(this.memory, this.expanded, this.alternate, this.screenMode, this.inverseVideo);
    }

    /**
     * Restore state saved by {@link #save()}.
     */
    public restore(state: Trs80ScreenState): void {
        this.memory.set(state.memory);
        this.expanded = state.expanded;
        this.alternate = state.alternate;
        this.screenMode = state.screenMode;
        this.inverseVideo = state.inverseVideo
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
            this.setDisplayOffset(word(this.crtcRegisters[12], this.crtcRegisters[13]) % VIDEO_MEMORY_SIZE);
        }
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
        // Get the number of displayed characters.
        let size: number;
        switch (this.screenMode) {
            case ScreenMode.TEXT_64_BY_16:
                size = 64*16;
                break;
            case ScreenMode.TEXT_80_BY_24:
                size = 80*24;
                break;
            default:
                assertNever(this.screenMode);
        }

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
     * Clear the screen with spaces.
     */
    public cls(): void {
        this.memory.fill(32);
    }

    /**
     * Get the string as one long string (without newlines). On a Model I the
     * screen codes are converted the way they look, since the Level II ROM stores capitals
     * as 0x00 to 0x1F.
     */
    public asString(): string {
        const isModel1 = this.config.modelType === ModelType.MODEL1;
        const displayedChars = this.getDisplayedChars();

        let contents = "";
        for (let i = 0; i < displayedChars.length; i++) {
            const value = displayedChars[i];
            contents += String.fromCharCode(isModel1 ? model1ScreenCodeToModel3(value) : value);
        }
        return contents;
    }

    /**
     * Fill the screen with the screenshot.
     */
    public displayScreenshot(screenshot: string): void {
        const begin = this.config.modelType === ModelType.MODEL4
            ? TRS80_MODEL_4_SCREEN_BEGIN
            : TRS80_MODEL_1_AND_3_SCREEN_BEGIN;
        const end = this.config.modelType === ModelType.MODEL4
            ? TRS80_MODEL_4_SCREEN_END
            : TRS80_MODEL_1_AND_3_SCREEN_END;

        // Make it blank if screenshot string is blank.
        if (screenshot === "") {
            for (let address = begin; address < end; address++) {
                this.writeChar(address, 32);
            }
            return;
        }

        if (!screenshot.startsWith("0:")) {
            throw new Error("Invalid screenshot version number");
        }

        // Decode screenshot.
        const s = atob(screenshot.substring(2));
        if (s.length === 0) {
            throw new Error("Screenshot string is empty");
        }

        // Set expanded mode.
        this.setExpandedCharacters(s.charCodeAt(0) === 1);

        // Until October 2026 the encoder in Trs80.getScreenshot() could corrupt the
        // run-length encoding, so some saved screenshots decode to the wrong length.
        // Rather than throw, show what we can: drop anything past the end of the screen
        // and pad a short one with spaces.
        let address = begin;
        for (let i = 1; i < s.length && address < end; i++) {
            const value = s.charCodeAt(i);
            let count = 1;
            if (value > 32 && value < 128) {
                // Implicit count of 1.
            } else {
                i++;
                if (i === s.length) {
                    // Missing count, stop here and pad below.
                    break;
                }
                count = s.charCodeAt(i);
            }

            // Emit "count" values.
            while (count-- > 0 && address < end) {
                this.writeChar(address++, value);
            }
        }

        // Pad a short screenshot.
        while (address < end) {
            this.writeChar(address++, 32);
        }
    }

    /**
     * Get an opaque string that represents the state of the screen.
     *
     * Might want to also call flashNode() in the trs80-emulator-web project.
     */
    public getScreenshot(): string {
        const buf: number[] = [];
        const displayedChars = this.getDisplayedChars();

        // First byte is screen mode, where 0 means normal (64 columns) and 1 means wide (32 columns).
        buf.push(this.isExpandedCharacters() ? 1 : 0);

        // Run-length encode bytes with (value,count) pairs, with a max count of 255. Bytes
        // in the range 33 to 127 inclusive have an implicit count of 1.
        // Index in buf of the count of the run we're in, or undefined if the last entry was
        // a byte without a count. We can't just look at the last two bytes of buf, since they
        // might not be a (value,count) pair.
        let runCountIndex: number | undefined = undefined;
        const isModel1 = this.config.modelType === ModelType.MODEL1;
        for (let i = 0; i < displayedChars.length; i++) {
            let value = displayedChars[i];
            if (isModel1) {
                // Screenshots are drawn later on a Model III screen, so use the codes that look the same there.
                value = model1ScreenCodeToModel3(value);
            }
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

        // Convert to a binary string.
        let s = buf.map(n => String.fromCharCode(n)).join("");

        // Base-64 encode and prefix with version number.
        return "0:" + btoa(s);
    }
}
