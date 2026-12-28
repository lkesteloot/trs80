import {BitData} from "./BitData.js";
import {BitType} from "./BitType.js";
import {Tape} from "./Tape.js";
import {TapeDecoder} from "./TapeDecoder.js";
import {TapeDecoderState} from "./TapeDecoderState.js";
import {ByteData} from "./ByteData.js";
import {Program} from "./Program.js";
import {LabelAnnotation, WaveformAnnotation} from "./Annotations.js";
import { CassetteSpeed } from "trs80-base";
import {centeredHighPassFilter} from "./AudioUtils.js";

// What distance away from 0 counts as "positive" (or, when negative, "negative").
const THRESHOLD = 500;

// The shortest and longest cycles that can be a bit, in frames at 44100 Hz.
const MIN_CYCLE_SIZE = 7;
const MAX_CYCLE_SIZE = 100;

// The longest pause between two bytes that we wait out, in seconds.
const MAX_PAUSE_TIME = 0.5;

// How many whole bytes we want to see after a pause, counting the one whose start bit has the pause in it.
const PAUSE_PROOF_BYTE_COUNT = 4;

// When looking for the end of a pause, what counts as positive or negative as a fraction of the height of the program's
// waveform. Ripples and noise in the pause are less than this.
const PAUSE_THRESHOLD_FRACTION = 1/8;

// How many bits at the end of the header we use to tell which way up the recording is.
const POLARITY_BIT_COUNT = 24;

/**
 * How much audio to average for the sharper filters, in seconds. The shorter it is, the faster the drift that the filter
 * can follow, but the more it distorts the signal itself, whose longest cycle is 0.75 ms. Neither of these is best for
 * every recording.
 */
export const SHARP_FILTER_TIMES = [0.0015, 0.001];

/**
 * Filter the tape's samples to remove more of the drift than the tape's own filter does. When the signal drifts so
 * fast that a cycle doesn't reach the axis, the decoder takes two bits for one, and everything after them is garbage.
 * This filter brings the cycle back to the axis, but on some other recordings it does harm.
 *
 * @param time how much audio to average, in seconds, from SHARP_FILTER_TIMES.
 */
export function sharpenHighSpeedSamples(tape: Tape, time: number): Int16Array {
    return centeredHighPassFilter(tape.filteredSamples.samplesList[0], tape.sampleRate*time);
}

/**
 * How much the lengths of cycles that should be alternately long and short differ, on average.
 */
function getContrast(lengths: number[]): number {
    const average = (remainder: number) => {
        const some = lengths.filter((_, i) => i % 2 === remainder);
        return some.reduce((sum, length) => sum + length, 0)/some.length;
    };
    return Math.abs(average(0) - average(1));
}

/**
 * Decodes high-speed (1500 baud) cassettes.
 *
 * Each bit is one cycle, and its length is the value of the bit. A cycle goes from one rising zero crossing to
 * the next, but some recordings are upside down (it depends on the wiring of the recorder), and there it goes
 * from one falling crossing to the next. Measured from the wrong crossings, a cycle is half of one bit and half
 * of the next, so a short bit next to a long one comes out as neither. An instance of this class only reads
 * recordings of the polarity that it's given.
 */
export class HighSpeedTapeDecoder implements TapeDecoder {
    private readonly samples: Int16Array;
    private readonly lengthMultiplier: number;
    // 1 if cycles start with a rising crossing, -1 if they start with a falling one.
    private readonly direction: 1 | -1;
    // Whether to read across pauses between bytes.
    private readonly acrossPauses: boolean;
    // The recent height of the waveform, or 0 if we don't know it yet.
    private level = 0;
    private state: TapeDecoderState = TapeDecoderState.UNDECIDED;
    private readonly programBytes: number[] = [];
    private readonly bits: BitData[] = [];
    private readonly byteData: ByteData[] = [];

    /**
     * @param inverted whether to look for programs that were recorded upside down.
     * @param samples the tape's samples to read, if not its usual filtered ones.
     * @param acrossPauses whether a program can have pauses between its bytes. The signal drifts during a pause, and
     * the tape's usual filter takes so long to bring it back that we'd miss the first bits after it, so this needs
     * samples from sharpenHighSpeedSamples().
     */
    constructor(tape: Tape, inverted: boolean = false, samples: Int16Array = tape.filteredSamples.samplesList[0],
                acrossPauses: boolean = false) {

        this.samples = samples;
        this.acrossPauses = acrossPauses;
        this.direction = inverted ? -1 : 1;

        // Our "number of samples" comparisons assume 44100 Hz, so adjust for that.
        this.lengthMultiplier = tape.sampleRate/44100;
    }

    public getName(): string {
        return "1500 baud";
    }

    public getSpeed(): CassetteSpeed {
        return CassetteSpeed.HIGH;
    }

    public findNextProgram(startFrame: number, waveformAnnotations: WaveformAnnotation[]): Program | undefined {
        const samples = this.samples;
        let programStartFrame: number | undefined = undefined;
        let bitCount = 0;
        let recentBits = 0;

        while (this.state !== TapeDecoderState.FINISHED) {
            const betweenBytes = this.state === TapeDecoderState.DETECTED && bitCount === 0;
            const endOfPause = this.acrossPauses && betweenBytes ? this.findEndOfPause(samples, startFrame) : undefined;
            // A pause makes the start bit longer, and we know its value.
            const bitInfo = endOfPause === undefined
                ? this.findBit(samples, startFrame)
                : [endOfPause, false] as const;
            if (bitInfo === undefined) {
                // Ran off the end of the cassette.
                this.state = TapeDecoderState.FINISHED;
            } else {
                const [crossing, bit] = bitInfo;
                if (bit === undefined) {
                    // Bad bit. If we've not started decoding yet, then it's noise we ignore. Otherwise it indicates
                    // the end of the recording.
                    if (this.state === TapeDecoderState.DETECTED) {
                        this.state = TapeDecoderState.FINISHED;
                    }
                } else {
                    // Bits are MSb to LSb.
                    recentBits = (recentBits << 1) | (bit ? 1 : 0);
                    bitCount += 1;

                    let bitType: BitType;
                    if (bitCount === 1 && this.state === TapeDecoderState.DETECTED) {
                        // Just got a start bit. Must be zero.
                        bitType = bit ? BitType.BAD : BitType.START;
                    } else {
                        bitType = bit ? BitType.ONE : BitType.ZERO;
                    }
                    this.bits.push(new BitData(startFrame, crossing, bitType));
                    if (this.acrossPauses && endOfPause === undefined) {
                        this.followLevel(samples, startFrame, crossing);
                    }

                    // If we're in the program, add the bit to our stream.
                    if (this.state === TapeDecoderState.DETECTED) {
                        // Got enough bits for a byte (including the start bit).
                        if (bitCount === 9) {
                            let byteValue = recentBits & 0xFF;
                            this.programBytes.push(byteValue);
                            this.byteData.push(new ByteData(byteValue,
                                this.bits[this.bits.length - 8].startFrame,
                                this.bits[this.bits.length - 1].endFrame));
                            bitCount = 0;
                        }
                    } else {
                        // Detect end of header.
                        if ((recentBits & 0xFFFFFFFF) === 0x5555557F && this.isRightPolarity(samples)) {
                            this.state = TapeDecoderState.DETECTED;

                            bitCount = 0;
                            recentBits = 0;
                            programStartFrame = startFrame;

                            waveformAnnotations.push(new LabelAnnotation("Sync",
                                this.bits[this.bits.length - 8].startFrame,
                                this.bits[this.bits.length - 1].endFrame,
                                false));
                        }
                    }
                }

                startFrame = crossing;
            }
        }

        if (programStartFrame === undefined) {
            return undefined;
        }

        return new Program(0, 0, programStartFrame, startFrame, this, CassetteSpeed.HIGH,
            this.getBinary(), this.getBitData(), this.getByteData());
    }

    /**
     * If the program pauses between the byte that ends at startFrame and the next one, find the end of the pause. Some
     * software takes its time between two blocks, for instance to compute a checksum.
     *
     * Only believe it if whole bytes follow, each with its start bit. The header of another program has none.
     *
     * @return the crossing at the end of the next byte's start bit, or undefined if there's no pause.
     */
    private findEndOfPause(samples: Int16Array, startFrame: number): number | undefined {
        const threshold = Math.max(THRESHOLD, this.level*PAUSE_THRESHOLD_FRACTION);
        const endOfPause = this.findCrossing(samples, startFrame, this.direction, threshold);
        if (endOfPause === undefined) {
            return undefined;
        }

        const cycleSize = endOfPause - startFrame;
        if (cycleSize < MAX_CYCLE_SIZE*this.lengthMultiplier ||
            cycleSize > MAX_PAUSE_TIME*44100*this.lengthMultiplier) {

            return undefined;
        }

        // The first byte's start bit is the pause itself.
        let frame = endOfPause;
        for (let i = 1; i < PAUSE_PROOF_BYTE_COUNT*9; i++) {
            const bitInfo = this.findBit(samples, frame);
            if (bitInfo === undefined) {
                return undefined;
            }
            const [crossing, bit] = bitInfo;
            const isStartBit = i % 9 === 0;
            if (bit === undefined || (isStartBit && bit)) {
                return undefined;
            }
            frame = crossing;
        }

        return endOfPause;
    }

    /**
     * Follow the height of the waveform, given the start and end of a bit.
     */
    private followLevel(samples: Int16Array, startFrame: number, endFrame: number): void {
        let peak = 0;
        for (let frame = startFrame; frame < endFrame; frame++) {
            peak = Math.max(peak, Math.abs(samples[frame]));
        }
        this.level = this.level === 0 ? peak : this.level + (peak - this.level)/8;
    }

    /**
     * Whether the header that we've just read (up to and including the sync byte) is the right way up for us.
     *
     * The header is alternating zeros and ones. Measured from the right crossings, long and short cycles
     * alternate. Measured from the wrong ones they're all about the same length, unless the waveform is lopsided,
     * so compare the two.
     */
    private isRightPolarity(samples: Int16Array): boolean {
        // The end of the header, without the sync byte.
        const bits = this.bits.slice(-8 - POLARITY_BIT_COUNT, -8);
        const ours = bits.map(bit => bit.endFrame - bit.startFrame);

        const otherCrossings: number[] = [];
        for (const bit of bits) {
            const crossing = this.findCrossing(samples, bit.startFrame, -this.direction);
            if (crossing === undefined) {
                return true;
            }
            otherCrossings.push(crossing);
        }
        const theirs = otherCrossings.slice(1).map((crossing, i) => crossing - otherCrossings[i]);

        const ourContrast = getContrast(ours);
        const theirContrast = getContrast(theirs);
        return this.direction === 1 ? ourContrast >= theirContrast : ourContrast > theirContrast;
    }

    /**
     * Find the next bit, starting at the crossing of the end of the previous bit. Returns
     * the crossing at the end of this bit, and the value of the bit. The bit is undefined
     * if the length was too short or too long. Returns undefined if we ran off the end of the tape.
     */
    private findBit(samples: Int16Array, startFrame: number): [number, boolean | undefined] | undefined {
        const crossing = this.findCrossing(samples, startFrame, this.direction);
        if (crossing === undefined) {
            // Ran off the end of the cassette.
            return undefined;
        }

        const cycleSize = crossing - startFrame;
        if (cycleSize > MIN_CYCLE_SIZE*this.lengthMultiplier && cycleSize < MAX_CYCLE_SIZE*this.lengthMultiplier) {
            // Long cycle is "0", short cycle is "1".
            const bit = cycleSize < 22*this.lengthMultiplier;

            return [crossing, bit];
        } else {
            return [crossing, undefined];
        }
    }

    /**
     * Find the next crossing, starting at startFrame. If none is found, returns undefined.
     *
     * @param direction 1 for a rising crossing, -1 for a falling one.
     * @param threshold what distance away from 0 counts as positive or negative.
     */
    private findCrossing(samples: Int16Array, startFrame: number, direction: number,
                         threshold: number = THRESHOLD): number | undefined {

        let oldSign = 0;

        for (let frame = startFrame; frame < samples.length; frame++) {
            const sample = samples[frame];
            const newSign = sample > threshold ? 1 : sample < -threshold ? -1 : 0;

            if (oldSign === -direction && newSign === direction) {
                return frame;
            }

            if (newSign !== 0) {
                oldSign = newSign;
            }
        }

        return undefined;
    }

    /**
     * Read a sequence of bits (the characters "0" and "1"). This is for testing.
     */
    public readBits(frame: number): [string, WaveformAnnotation[], string[]] {
        const samples = this.samples;
        let bits = "";
        const waveformAnnotation: WaveformAnnotation[] = [];
        const explanations: string[] = [];
        let firstBit = true;

        while (true) {
            const bitInfo = this.findBit(samples, frame);
            if (bitInfo === undefined) {
                // Ran off the end of the cassette.
                break;
            } else {
                const [crossing, bit] = bitInfo;
                if (bit === undefined) {
                    waveformAnnotation.push(new LabelAnnotation("Bad", frame, crossing, true));
                    if (bits.length !== 0) {
                        break;
                    }
                } else {
                    if (firstBit) {
                        waveformAnnotation.push(new LabelAnnotation("Ign", frame, crossing, true));
                        firstBit = false;
                    } else {
                        const bitChar = bit ? "1" : "0";
                        waveformAnnotation.push(new LabelAnnotation(bitChar, frame, crossing, true));
                        bits += bitChar;
                    }
                }

                frame = crossing;
            }
        }

        return [bits, waveformAnnotation, explanations];

    }

    public getState() {
        return this.state;
    }

    public getBinary() {
        const bytes = new Uint8Array(this.programBytes.length);
        for (let i = 0; i < bytes.length; i++) {
            bytes[i] = this.programBytes[i];
        }
        return bytes;
    }

    public getBitData(): BitData[] {
        return this.bits;
    }

    public getByteData(): ByteData[] {
        return this.byteData;
    }
}
