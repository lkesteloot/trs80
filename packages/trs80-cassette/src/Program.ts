import {BitData} from "./BitData.js";
import {DisplaySamples} from "./DisplaySamples.js";
import {ByteData} from "./ByteData.js";
import {SimpleEventDispatcher} from "strongly-typed-events";
import {BitType} from "./BitType.js";
import {TapeDecoder} from "./TapeDecoder.js";
import {encodeHighSpeed, wrapHighSpeed} from "./HighSpeedTapeEncoder.js";
import {encodeLowSpeed, wrapLowSpeed} from "./LowSpeedTapeEncoder.js";
import {DEFAULT_SAMPLE_RATE, writeWavFile} from "./WavFile.js";
import {CassetteEncoding, CassetteSpeed, ProgramAnnotation, isEdtasmProgram} from "trs80-base";

/**
 * Get the binary wrapped in a CAS.
 */
export function binaryAsCasFile(binary: Uint8Array, speed: CassetteSpeed): Uint8Array {
    return speed.encoding === CassetteEncoding.FSK ? wrapHighSpeed(binary) : wrapLowSpeed(binary);
}

/**
 * Get the audio for a CAS binary (not including the WAV header).
 */
export function casAsAudio(cas: Uint8Array, speed: CassetteSpeed, sampleRate: number): Int16Array {
    return speed.encoding === CassetteEncoding.FSK
        ? encodeHighSpeed(cas, sampleRate)
        : encodeLowSpeed(cas, sampleRate, speed);
}

/**
 * Where a bit that couldn't be read is.
 */
export interface BitError {
    /** The audio frame where the bit starts. */
    frame: number;
    /** The index in the program's binary of the byte that the bit is part of, if it's part of one. */
    byteIndex: number | undefined;
}

/**
 * Represents a program on a tape.
 */
export class Program {
    public trackNumber: number;
    public copyNumber: number;
    public startFrame: number;
    public endFrame: number;
    public decoder: TapeDecoder;
    public readonly speed: CassetteSpeed;
    public binary: Uint8Array;
    public bitData: BitData[];
    // Index by byte index in the "binary" array.
    public byteData: ByteData[];
    // Annotation that can be used by specialized reader.
    public annotations: ProgramAnnotation[] | undefined;
    public reconstructedSamples: DisplaySamples | undefined;
    public name: string = "";
    public notes: string = "";
    public screenshot: string = "";
    public readonly onName = new SimpleEventDispatcher<string>();
    public readonly onNotes = new SimpleEventDispatcher<string>();
    public readonly onScreenshot = new SimpleEventDispatcher<string>();

    constructor(trackNumber: number, copyNumber: number, startFrame: number, endFrame: number,
                decoder: TapeDecoder, speed: CassetteSpeed, binary: Uint8Array,
                bitData: BitData[], byteData: ByteData[]) {

        this.trackNumber = trackNumber;
        this.copyNumber = copyNumber;
        this.startFrame = startFrame;
        this.endFrame = endFrame;
        this.decoder = decoder;
        this.speed = speed;
        this.binary = binary;
        this.bitData = bitData;
        this.byteData = byteData;
    }

    /**
     * Set the high-speed samples reconstructed from the binary.
     */
    public setReconstructedSamples(reconstructedSamples: Int16Array): void {
        this.reconstructedSamples = new DisplaySamples(reconstructedSamples);
    }

    /**
     * Get a generic label for the program.
     */
    public getLabel(): string {
        return "Track " + this.trackNumber + ", copy " + this.copyNumber + ", " + this.decoder.getName();
    }

    /**
     * Get a generic short label for the program.
     */
    public getShortLabel(): string {
        return "T" + this.trackNumber + " C" + this.copyNumber;
    }

    /**
     * Returns a filename-like string for this program, without an extension.
     */
    public getPseudoFilename(): string {
        return "T" + this.trackNumber + "-C" + this.copyNumber;
    }

    /**
     * Whether the binary represents a Basic program.
     */
    public isBasicProgram(): boolean {
        return this.binary != null &&
            this.binary.length >= 3 &&
            this.binary[0] === 0xD3 &&
            this.binary[1] === 0xD3 &&
            this.binary[2] === 0xD3;
    }

    /**
     * Set the name of the program, as set by the user.
     */
    public setName(name: string): void {
        if (name !== this.name) {
            this.name = name;
            this.onName.dispatch(name);
        }
    }

    /**
     * Set the notes for the program, as set by the user.
     */
    public setNotes(notes: string): void {
        if (notes !== this.notes) {
            this.notes = notes;
            this.onNotes.dispatch(notes);
        }
    }

    /**
     * Set the screenshot for the program.
     */
    public setScreenshot(screenshot: string): void {
        if (screenshot !== this.screenshot) {
            this.screenshot = screenshot;
            this.onScreenshot.dispatch(screenshot);
        }
    }

    /**
     * Get a representative timestamp for this program, in seconds.
     */
    public getTimestamp(sampleRate: number): number {
        return (this.startFrame + this.endFrame)/2/sampleRate;
    }

    /**
     * Whether the given timestamp (in seconds) could apply to this program.
     */
    public isForTimestamp(timestamp: number, sampleRate: number): boolean {
        const startTimestamp = this.startFrame/sampleRate;
        const endTimestamp = this.endFrame/sampleRate;

        return startTimestamp <= timestamp && timestamp <= endTimestamp;
    }

    /**
     * Whether the binary represents an EDTASM program.
     */
    public isEdtasmProgram(): boolean {
        return isEdtasmProgram(this.binary);
    }

    /**
     * Whether these two programs have the same binaries.
     */
    public sameBinaryAs(other: Program): boolean {
        if (this.binary.length !== other.binary.length) {
            return false;
        }

        for (let i = 0; i < this.binary.length; i++) {
            if (this.binary[i] !== other.binary[i]) {
                return false;
            }
        }

        return true;
    }

    /**
     * Return a .cas file version of the binary.
     *
     * @param speed the speed, or undefined to use the original.
     */
    public asCasFile(speed?: CassetteSpeed): Uint8Array {
        speed ??= this.decoder.getSpeed();
        return binaryAsCasFile(this.binary, speed);
    }

    /**
     * Return just the audio portion of a WAV file for this program.
     *
     * @param speed the output speed, or undefined to use the original.
     */
    public asAudio(speed?: CassetteSpeed): Int16Array {
        speed ??= this.decoder.getSpeed();
        return casAsAudio(this.asCasFile(speed), speed, DEFAULT_SAMPLE_RATE);
    }

    /**
     * Return a .wav file version of the binary.
     */
    public asWavFile(): Uint8Array {
        return writeWavFile(this.asAudio(), DEFAULT_SAMPLE_RATE);
    }

    /**
     * Whether this program is another decoder's misreading of the other program: nearly all of it is on the same
     * part of the tape, and it has more bits that couldn't be read. The high-speed decoder sometimes finds such a
     * "program" in a low-speed one, starting a little before it or running a little past its end.
     */
    public isMisreadOf(other: Program): boolean {
        return this.isMostlyCoveredBy(other) && this.countBitErrors() > other.countBitErrors();
    }

    /**
     * Whether the other program is a better reading of this one, or this one is a misreading of it. Two readings at the
     * same speed are compared by how much of them is readable, since the one with fewer bit errors may only have
     * stopped sooner: the high-speed decoder can take a cycle that it can't make out for the end of the program.
     */
    public isWorseReadingThan(other: Program): boolean {
        if (this.speed !== other.speed) {
            return this.isMisreadOf(other);
        }
        return this.isMostlyCoveredBy(other) && this.estimateReadableLength() < other.estimateReadableLength();
    }

    /**
     * Estimate how many bytes of a high-speed program were read right. Once the decoder has taken two bits for one, the
     * rest of the program is garbage, and about half of its bytes have a bad start bit.
     */
    private estimateReadableLength(): number {
        return this.binary.length - 2*this.countBitErrors();
    }

    /**
     * Whether these two programs share any part of the tape.
     */
    public overlaps(other: Program): boolean {
        return this.getOverlap(other) > 0;
    }

    /**
     * Whether nearly all of this program is on the same part of the tape as the other program.
     */
    private isMostlyCoveredBy(other: Program): boolean {
        return this.getOverlap(other) > (this.endFrame - this.startFrame)*0.9;
    }

    /**
     * How many frames of the tape these two programs share. Zero or negative if they don't share any.
     */
    private getOverlap(other: Program): number {
        return Math.min(this.endFrame, other.endFrame) - Math.max(this.startFrame, other.startFrame);
    }

    /**
     * Whether this program is strictly nested in the other program, with margin to spare.
     */
    public isNestedIn(candidate: Program, marginFrames: number): boolean {
        // Full nested, but also with margin on at least one side.
        return this.startFrame > candidate.startFrame &&
            this.endFrame < candidate.endFrame &&
            (this.startFrame > candidate.startFrame + marginFrames ||
                this.endFrame < candidate.endFrame - marginFrames);
    }

    /**
     * The frames of the audio that the program's recording covers, from its leader to its last bit. At high speed
     * this isn't the same as startFrame and endFrame, which leave out the leader and include the silence that
     * follows the program. The start may be late by a tenth of a second, since the low-speed decoder looks for the
     * leader in steps, or early if there's noise just before the leader. A program that didn't come from audio has
     * no bits, so it gets its startFrame and endFrame.
     */
    public getRecordedFrames(): {startFrame: number, endFrame: number} {
        if (this.bitData.length === 0) {
            return {startFrame: this.startFrame, endFrame: this.endFrame};
        }
        return {
            startFrame: this.bitData[0].startFrame,
            endFrame: this.bitData[this.bitData.length - 1].endFrame,
        };
    }

    /**
     * Where each bit error is: the frame where the bit starts and the index in "binary" of the byte it's part of,
     * in tape order. The index is undefined for a bit that's not part of any byte (in the leader or the sync byte,
     * or after the last whole byte). A high-speed byte's start bit counts as part of that byte.
     */
    public getBitErrors(): BitError[] {
        const errors: BitError[] = [];
        const startBitsBelong = this.speed.encoding !== CassetteEncoding.FM;
        let byteIndex = 0;

        for (const bitData of this.bitData) {
            if (bitData.bitType === BitType.BAD) {
                // Bits and bytes are both in tape order, and a byte's frames are those of its first and last bits.
                while (byteIndex < this.byteData.length && this.byteData[byteIndex].endFrame < bitData.endFrame) {
                    byteIndex += 1;
                }
                const byteData = byteIndex < this.byteData.length ? this.byteData[byteIndex] : undefined;
                const inByte = byteData !== undefined &&
                    (byteData.startFrame <= bitData.startFrame ||
                        (startBitsBelong && byteData.startFrame === bitData.endFrame));
                errors.push({frame: bitData.startFrame, byteIndex: inByte ? byteIndex : undefined});
            }
        }

        return errors;
    }

    /**
     * Return the number of bit errors we've found. This is not super cheap, cache if you need it a lot.
     */
    public countBitErrors(): number {
        let count = 0;

        for (const bitData of this.bitData) {
            if (bitData.bitType === BitType.BAD) {
                count += 1;
            }
        }

        return count;
    }
}
