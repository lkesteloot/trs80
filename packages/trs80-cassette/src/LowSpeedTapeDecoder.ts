
import {TapeDecoder} from "./TapeDecoder.js";
import {Tape} from "./Tape.js";
import {TapeDecoderState} from "./TapeDecoderState.js";
import {BitData} from "./BitData.js";
import {ByteData} from "./ByteData.js";
import {Program} from "./Program.js";
import {BitType} from "./BitType.js";
import {
    HorizontalLineAnnotation,
    LabelAnnotation,
    PointAnnotation,
    VerticalLineAnnotation,
    WaveformAnnotation
} from "./Annotations.js";
import {clampToInt16, highPassFilter} from "./AudioUtils.js";
import {withCommas} from "teamten-ts-utils";
import { CassetteSpeed } from "trs80-base";
import {assertNever} from "z80-base";

const SYNC_BYTE = 0xA5;

// The longest pause between two bytes that we wait out, in bit periods.
const MAX_PAUSE_PERIODS = 1000;

// A peak that's this much smaller than the last clock pulse is not a pulse, it's what's left of one after filtering.
const RIPPLE_FRACTION = 0.4;

// The number of clock pulses that we want to see after the one that we take instead of a ripple.
const RIPPLE_PROOF_BIT_COUNT = 8;

// The number of evenly spaced clock pulses that we want to see after a pause.
const PAUSE_PROOF_BIT_COUNT = 64;

// How many bits at the start of a header can be misread, while the recorder adjusts to the level.
const HEADER_JUNK_BIT_COUNT = 32;

// A data pulse is about as strong as the clock pulse before it. A bump that's this much weaker isn't one, it's what
// the tape or the recorder made of the clock pulse, or noise where the level is coming back after a dropout.
const DATA_PULSE_FRACTION = 0.35;

// The first byte of a SYSTEM program's data block, and of the block with its entry point address, which is its last.
const SYSTEM_DATA_BLOCK = 0x3C;
const SYSTEM_ENTRY_BLOCK = 0x78;
const SYSTEM_ENTRY_BLOCK_BIT_COUNT = 3*8;

// The longest dropout that we read on through, in bit periods, and how many periods of steady signal we want to see then.
const MAX_DROPOUT_PERIODS = 50;
const DROPOUT_PROOF_PERIODS = 8;

// The fewest zero bits before a sync byte that we'll take for a program's header. Expect 255 bytes, but be sloppy.
const MIN_HEADER_BIT_COUNT = 250*8;

// How many stray bits there can be between a header's zeros and its sync byte. The ROM doesn't look at them, it only waits
// for eight bits that make a sync byte, and some of Tandy's tapes have a byte like 0xFF, 0xF0, 0xC0, or 0x03 there. Don't
// allow more than that byte: a program can have a long run of zeros too, and the more places we look for a sync byte after
// it, the likelier we are to find one in the program's own data and end the program there.
const MAX_SYNC_JUNK_BIT_COUNT = 8;

// The fewest zero bits that make a header when stray bits follow it.
const MIN_HEADER_BIT_COUNT_BEFORE_JUNK = 64*8;

// When not finding a pulse, what kind of audio we found.
export enum PulseResultType {
    // Pulse found.
    PULSE,
    // No usable pulse found, but there should have been one here. The tape has a dropout.
    MISSED,
    // No pulse found but there was audio there. Could be a mis-read.
    NOISE,
    // Mostly just silence.
    SILENCE,
}

// Result of a pulse detection.
export class Pulse {
    public readonly resultType: PulseResultType;
    public readonly value: number;
    public readonly frame: number;
    public readonly range: number;
    public readonly explanation: string;
    public readonly waveformAnnotations: WaveformAnnotation[] = [];

    constructor(resultType: PulseResultType, value: number, frame: number, range: number, explanation: string) {
        this.resultType = resultType;
        this.value = value;
        this.frame = frame;
        this.range = range;
        this.explanation = explanation;
    }
}

/**
 * A run of zero bits after the sync byte, which might be the header of the next program.
 */
interface ZeroRun {
    // The number of zero bits so far.
    length: number;
    // The number of bytes before the run, including the one it started in the middle of, if any.
    readonly byteCount: number;
    // The number of entries in the "bitData" array up to the end of those bytes.
    readonly bitCount: number;
    // The position of the bit before the run.
    readonly frame: number;
}

/**
 * How many of the bits are zeros before the first one.
 */
function countLeadingZeros(bits: boolean[]): number {
    const firstOne = bits.indexOf(true);
    return firstOne === -1 ? bits.length : firstOne;
}

/**
 * The value of the eight bits at "start", most significant first. Bits past the end count as zeros.
 */
function getByte(bits: boolean[], start: number): number {
    let value = 0;
    for (let i = start; i < start + 8; i++) {
        value = (value << 1) | (bits[i] === true ? 1 : 0);
    }
    return value;
}

/**
 * Whether a program goes on after a silence, rather than something else following it: a click, or the header of
 * another program or data record.
 *
 * @param bits the bits after the silence, up to the first one that isn't where it should be.
 */
function programGoesOn(bits: boolean[]): boolean {
    const firstByte = getByte(bits, 0);
    if (firstByte === SYSTEM_ENTRY_BLOCK && bits.length >= SYSTEM_ENTRY_BLOCK_BIT_COUNT) {
        // This may be all that's left of the program.
        return true;
    }
    if (bits.length < PAUSE_PROOF_BIT_COUNT) {
        // Only a click.
        return false;
    }

    // Data records can have a short header.
    const leadingZeroCount = countLeadingZeros(bits);
    if (leadingZeroCount >= 16 && getByte(bits, leadingZeroCount) === SYNC_BYTE) {
        return false;
    }

    // The start of a header, whose first bits may have been misread, is nearly all zeros. So can a SYSTEM program's
    // block be, but its first byte says what it is.
    const laterBits = bits.slice(HEADER_JUNK_BIT_COUNT, HEADER_JUNK_BIT_COUNT + PAUSE_PROOF_BIT_COUNT);
    const zeroCount = laterBits.filter(bit => !bit).length;
    return firstByte === SYSTEM_DATA_BLOCK || zeroCount < laterBits.length*7/8;
}

/**
 * Low-speed (250, 500, and 1000 baud) decoder.
 *
 * Originally based on: https://github.com/anteo/wav2cas
 */
export class LowSpeedTapeDecoder implements TapeDecoder {
    /**
     * Differentiating filter to accentuate pulses.
     *
     * @param samples samples to filter.
     * @param sampleRate number of samples per second in the recording.
     * @returns filtered samples.
     */
    public static filterSamples(samples: Int16Array, sampleRate: number): Int16Array {
        const out = new Int16Array(samples.length);

        // Number of samples between the top of the pulse and the bottom of it. Each pulse
        // lasts 125µs, so assume the distance between crest and trough is 125µs.
        const pulseWidth = Math.round(125e-6*sampleRate);

         // Convolution with a pulse similar to what the original should have looked like (125 µs pulse
        let posSum = 0;
        let negSum = 0;
        let denom = pulseWidth * 2;
        for (let i = 0; i < samples.length; i++) {
            let aheadSample = i + pulseWidth >= samples.length ? 0 : samples[i + pulseWidth];
            let nowSample = samples[i];
            let behindSample = i - pulseWidth < 0 ? 0 : samples[i - pulseWidth];

            posSum += nowSample - behindSample;
            negSum += aheadSample - nowSample;

            out[i] = clampToInt16((posSum - negSum) / denom);
        }

        // TODO do we still need this filter before this function?
        // TOOD replace with better filter in branch.
        return highPassFilter(out, 500)
    }

    public static DEFAULT_THRESHOLD = 3000;
    private readonly samples: Int16Array;
    private readonly speed: CassetteSpeed;
    // Distance between two clock pulses.
    private readonly period: number;
    private readonly halfPeriod: number;
    private readonly quarterPeriod: number;
    private readonly clockPulseSearchRadius: number;
    private readonly dataPulseSearchRadius: number;
    private state: TapeDecoderState = TapeDecoderState.UNDECIDED;
    private peakThreshold = LowSpeedTapeDecoder.DEFAULT_THRESHOLD;

    constructor(tape: Tape, speed: CassetteSpeed) {
        const samples = tape.lowSpeedSamples.samplesList[0];
        if (true) {
            this.samples = samples;
        } else {
            // Invert samples.
            this.samples = new Int16Array(samples.length);
            for (let i = 0; i < samples.length; i++) {
                this.samples[i] = -samples[i];
            }
        }
        this.speed = speed;
        this.period = Math.round(tape.sampleRate/speed.actualBaud);
        this.halfPeriod = Math.round(this.period / 2);
        this.quarterPeriod = Math.round(this.period / 4);
        this.clockPulseSearchRadius = Math.round(this.period * 0.3);
        // Be more strict about data pulse, there should be less variance there and we don't want to risk
        // accidentally reading the next clock pulse.
        this.dataPulseSearchRadius = Math.round(this.period * 0.15);
    }

    public findNextProgram(frame: number, waveformAnnotations: WaveformAnnotation[]): Program | undefined {
        while (true) {
            const pulse = this.findPulse(frame, this.peakThreshold);
            if (pulse === undefined) {
                // Ran off the end of the tape.
                return undefined;
            }

            frame = pulse.frame;
            const success = this.proofPulseDistance(frame, waveformAnnotations);
            if (success) {
                const program = this.loadData(frame, waveformAnnotations);
                if (program.binary.length > 0) {
                    return program;
                }
            }

            // Jump forward 1/10 second.
            frame += this.period*50;
        }
    }

    /**
     * Verifies that we have pulses every period starting at frame.
     */
    public proofPulseDistance(frame: number, waveformAnnotations: WaveformAnnotation[]): boolean {
        const startFrame = frame;
        let lastPulseFrame = frame;

        for (let i = 0; i < 200; i++) {
            // We expect a pulse every period.
            const expectedPulse = this.isPulseAt(frame, this.peakThreshold, false, false);
            if (expectedPulse.resultType !== PulseResultType.PULSE) {
                // This creates a lot of noise. If we really find it useful, maybe suppress it from the middle
                // of successfully-decoded programs.
                // waveformAnnotations.push(new LabelAnnotation("Missing pulse", startFrame, frame, false));
                return false;
            }
            lastPulseFrame = expectedPulse.frame;

            // And no pulse in between, which would indicate a "1" bit.
            const expectedNoPulse = this.isPulseAt(frame + this.halfPeriod, expectedPulse.range / 2, true, true);
            if (expectedNoPulse.resultType === PulseResultType.PULSE) {
                // This creates a lot of noise. If we really find it useful, maybe suppress it from the middle
                // of successfully-decoded programs.
                // waveformAnnotations.push(new LabelAnnotation("Extra pulse", startFrame, expectedNoPulse.frame, false));
                return false;
            }

            frame = expectedPulse.frame + this.period;
            this.peakThreshold = Math.round(expectedPulse.range/4);
        }

        waveformAnnotations.push(new LabelAnnotation("Proof", startFrame, lastPulseFrame, false));

        return true;
    }

    /**
     * Whether there's a steady signal, as strong as the program's, once the longest dropout would be over. A click
     * isn't steady, and hiss isn't strong.
     *
     * @param frame where the signal became too faint.
     */
    private isSignalBackSoon(frame: number): boolean {
        for (let i = 0; i < DROPOUT_PROOF_PERIODS; i++) {
            // Every period has a clock pulse in it.
            const start = Math.round(frame + (MAX_DROPOUT_PERIODS + i)*this.period);
            const end = Math.min(start + this.period, this.samples.length);
            let minValue = 0;
            let maxValue = 0;
            for (let j = start; j < end; j++) {
                minValue = Math.min(minValue, this.samples[j]);
                maxValue = Math.max(maxValue, this.samples[j]);
            }
            if (maxValue - minValue <= this.peakThreshold) {
                return false;
            }
        }
        return true;
    }

    /**
     * Load the program starting at the start frame.
     */
    public loadData(startFrame: number, waveformAnnotations: WaveformAnnotation[]): Program {
        // We want a sequence of 0 bit followed by the sync byte, so initialize our recent bits to
        // all ones so that if we happen to land at the beginning of a sync byte (preceded by
        // non-zeros) we don't wrongly detect it. Force all these 1s to get flushed out by
        // real zeros.
        let recentBits = 0xFFFFFFFF;
        let frame = startFrame;
        let foundSyncByte = false;
        let bitCount = 0;
        const bitData: BitData[] = [];
        const byteData: ByteData[] = [];
        const binary: number[] = [];

        // Sometimes there's a gap so short between programs that we "recover" and continue reading.
        // This ends up looking like the end of the previous program, followed by 255 zeros, followed
        // by the sync byte. So keep track of when we see the beginning of such a sequence. If we find it,
        // rewind and end the program there. Count bits, not bytes, since whatever we read in the gap
        // needn't be a whole number of bytes. It's unlikely that someone would have embedded that sequence
        // on purpose (waiting all that space). This assumes that the previous program's data
        // doesn't have trailing zeros we care about. If this is ever a problem, we can clip off at most
        // 255 zero bytes. Or we can include all zeros in the previous program, it shouldn't hurt.

        // The run of zeros we're in, if any.
        let zeroRun: ZeroRun | undefined = undefined;
        // The last run long enough to be a header.
        let header: ZeroRun | undefined = undefined;
        // The number of entries in the "bitData" array at the end of the sync byte that would follow "header", if there
        // are no stray bits before it.
        let headerSyncEnd = 0;
        // Before the sync byte, the number of zero bits in the run we're in.
        let leaderLength = 0;
        // The last number of entries in the "bitData" array at which we take a sync byte that has stray bits before it.
        let strayEnd = 0;

        // Bits lost in a dropout, to be handled before we go on reading the tape after it.
        let missedBits: [boolean, Pulse, Pulse][] = [];
        // The recent average distance between clock pulses, since tapes run a bit fast or slow.
        let averagePeriod = this.period;

        while (true) {
            let [bit, clockPulse, dataPulse] = missedBits.shift() ?? this.readBit(frame);
            let isSuspect = false;
            if (clockPulse.resultType === PulseResultType.SILENCE && foundSyncByte && bitCount === 0) {
                // The tape may only have paused between two bytes, which the ROM waits out however long it is.
                [bit, clockPulse, dataPulse] = this.readBitAfterPause(frame) ?? [bit, clockPulse, dataPulse];
            } else if (clockPulse.resultType === PulseResultType.PULSE && foundSyncByte && bitCount === 0) {
                [bit, clockPulse, dataPulse] = this.readBitAfterRipple(frame, clockPulse) ?? [bit, clockPulse, dataPulse];
            }
            if (clockPulse.resultType === PulseResultType.PULSE) {
                const distance = clockPulse.frame - frame;
                if (Math.abs(distance - this.period) < this.period * 0.1) {
                    averagePeriod += (distance - averagePeriod) / 16;
                } else if (foundSyncByte && distance > this.period + this.clockPulseSearchRadius) {
                    // The clock pulse is late. See if the tape only paused, or if we've lost bits.
                    missedBits = this.findMissedBits(frame, clockPulse, averagePeriod, bitCount === 0);
                    [bit, clockPulse, dataPulse] = missedBits.shift() ?? [bit, clockPulse, dataPulse];
                    // Even if we can't tell which bits are missing, a pulse this late within a byte isn't right.
                    isSuspect = bitCount !== 0 && distance > averagePeriod * 1.45;
                }
            }
            if (clockPulse.resultType === PulseResultType.SILENCE) {
                // End of program.
                waveformAnnotations.push(new LabelAnnotation("Silence", frame, frame, false));
                break;
            }

            let nextFrame: number;
            let bitType: BitType;
            if (clockPulse.resultType === PulseResultType.NOISE) {
                nextFrame = frame + this.period;
                bitType = BitType.BAD;
            } else if (clockPulse.resultType === PulseResultType.MISSED) {
                // The binary gets our best guess at the bit, but we don't vouch for it.
                nextFrame = clockPulse.frame;
                bitType = BitType.BAD;
            } else {
                nextFrame = clockPulse.frame;
                bitType = isSuspect ? BitType.BAD : bit ? BitType.ONE : BitType.ZERO;
            }
            bitData.push(new BitData(nextFrame - this.quarterPeriod, nextFrame + this.period - this.quarterPeriod, bitType));
            recentBits = (recentBits << 1) | (bit ? 1 : 0);
            if (foundSyncByte) {
                // See if this might be the header of the next program.
                if (bit) {
                    if (zeroRun !== undefined && zeroRun.length >= MIN_HEADER_BIT_COUNT) {
                        // This would be the first bit of the sync byte.
                        header = zeroRun;
                        headerSyncEnd = bitData.length + 7;
                    }
                    zeroRun = undefined;
                } else {
                    if (zeroRun === undefined) {
                        // Keep track of where we are so we can later rewind.
                        const bitsToByteEnd = bitCount === 0 ? 0 : 8 - bitCount;
                        zeroRun = {
                            length: 0,
                            byteCount: binary.length + (bitCount === 0 ? 0 : 1),
                            bitCount: bitData.length - 1 + bitsToByteEnd,
                            frame: frame,
                        };
                    }
                    zeroRun.length += 1;
                }
                if (header !== undefined && bitData.length >= headerSyncEnd &&
                    bitData.length <= headerSyncEnd + MAX_SYNC_JUNK_BIT_COUNT && (recentBits & 0xFF) === SYNC_BYTE) {

                    // Rewind and stop reading.
                    binary.splice(header.byteCount);
                    byteData.splice(header.byteCount);
                    bitData.splice(header.bitCount);
                    frame = header.frame;
                    break;
                }

                bitCount += 1;
                if (bitCount === 8) {
                    const byteValue = recentBits & 0xFF;
                    binary.push(byteValue);
                    byteData.push(new ByteData(byteValue, bitData[bitData.length - 8].startFrame, bitData[bitData.length - 1].endFrame));
                    bitCount = 0;
                }
            } else {
                if (bit) {
                    if (leaderLength >= MIN_HEADER_BIT_COUNT_BEFORE_JUNK) {
                        strayEnd = bitData.length + 7 + MAX_SYNC_JUNK_BIT_COUNT;
                    }
                    leaderLength = 0;
                } else {
                    leaderLength += 1;
                }
                if (recentBits === SYNC_BYTE || ((recentBits & 0xFF) === SYNC_BYTE && bitData.length <= strayEnd)) {
                    waveformAnnotations.push(new LabelAnnotation("Sync", bitData[bitData.length - 8].startFrame, bitData[bitData.length - 1].endFrame, false));
                    foundSyncByte = true;
                    bitCount = 0;
                }
            }

            frame = nextFrame;
            switch (clockPulse.resultType) {
                case PulseResultType.PULSE:
                    this.peakThreshold = Math.round(clockPulse.range / 4);
                    break;

                case PulseResultType.NOISE:
                    // There was something here, but too faint. If the program goes on after a dropout, then take
                    // anything for a pulse until it does. Otherwise listen more closely in case the level dropped, but
                    // not so closely that we'd take the hiss after the end of the program for pulses.
                    this.peakThreshold = this.isSignalBackSoon(frame) ? 0 : Math.round(this.peakThreshold / 2);
                    break;

                case PulseResultType.MISSED:
                    // Don't adapt to the level in a dropout, the tape is back to normal after it.
                    break;

                default:
                    assertNever(clockPulse.resultType);
            }
        }

        // Remove trailing BAD bits, they're probably just junk after the last bit.
        while (bitData.length > 0 && bitData[bitData.length - 1].bitType === BitType.BAD) {
            bitData.splice(bitData.length - 1, 1);
        }

        return new Program(0, 0, startFrame, frame,
            this, this.speed, new Uint8Array(binary), bitData, byteData);
    }

    /**
     * A clock pulse came later than expected. Figure out whether the tape only paused, in which case nothing
     * is missing, or whether it had a dropout, in which case we've lost the bits in between and everything
     * after them would be shifted.
     *
     * The software that wrote the tape can pause between two bytes, when it has work to do, but not within a
     * byte. So within a byte we've lost bits if the late pulse is a whole number of periods away. A dropout
     * can also start between two bytes, but there we need to see what's left of each lost clock pulse, since
     * a pause is silent.
     *
     * @param frame the position of the last clock pulse before the gap.
     * @param latePulse the first pulse after the gap.
     * @param period the distance between two clock pulses on this part of the tape.
     * @param betweenBytes whether the late pulse would be the first bit of a byte.
     * @return the lost bits, as returned by readBit(), or an empty array if the tape only paused, or if we
     * can't tell where the lost bits were.
     */
    private findMissedBits(frame: number, latePulse: Pulse, period: number,
                           betweenBytes: boolean): [boolean, Pulse, Pulse][] {

        const distance = (latePulse.frame - frame) / period;
        const periodCount = Math.round(distance);
        if (Math.abs(distance - periodCount) > 0.15) {
            return [];
        }

        // Use half the normal threshold. Below that is silence, see isPulseAt().
        const threshold = this.peakThreshold / 2;
        const missedBits: [boolean, Pulse, Pulse][] = [];
        for (let i = 1; i < periodCount; i++) {
            const expectedFrame = Math.round(frame + (latePulse.frame - frame) * i / periodCount);
            const faintPulse = this.isPulseAt(expectedFrame, threshold, false, false);
            const isFaintPulse = faintPulse.resultType === PulseResultType.PULSE &&
                (faintPulse.value > 0) === (latePulse.value > 0) &&
                Math.abs(faintPulse.frame - expectedFrame) <= period * 0.1;
            if (betweenBytes && !isFaintPulse) {
                return [];
            }

            const clockFrame = isFaintPulse ? faintPulse.frame : expectedFrame;
            const clockPulse = new Pulse(PulseResultType.MISSED, faintPulse.value, clockFrame, faintPulse.range, "");
            const dataPulse = this.isPulseAt(clockFrame + this.halfPeriod, threshold, true, false);
            missedBits.push([dataPulse.resultType === PulseResultType.PULSE, clockPulse, dataPulse]);
        }

        return missedBits;
    }

    /**
     * The tape went silent after the clock pulse at "frame", between two bytes. See if the program goes on
     * after a pause, as the ROM would: it waits for the next pulse however long that takes. Some software
     * writes the name of a SYSTEM program, or one of its blocks, then takes its time before writing the next.
     *
     * @return the first bit after the pause, as returned by readBit(), or undefined if the program doesn't go on.
     */
    private readBitAfterPause(frame: number): [boolean, Pulse, Pulse] | undefined {
        const positive = this.samples[frame] > 0;
        const end = Math.min(frame + this.period * MAX_PAUSE_PERIODS, this.samples.length);
        for (let i = frame + this.period; i < end; i += this.clockPulseSearchRadius) {
            const clockPulse = this.isPulseAt(i, this.peakThreshold, false, false, positive);
            if (clockPulse.resultType !== PulseResultType.PULSE || (clockPulse.value > 0) !== positive) {
                continue;
            }
            const dataPulse = this.isPulseAt(clockPulse.frame + this.halfPeriod, this.peakThreshold, true, false);
            const firstBit = dataPulse.resultType === PulseResultType.PULSE;

            // Look ahead, past what can be misread at the start of a header, and to the end of a whole one's zeros.
            const bits = [firstBit];
            let nextFrame = clockPulse.frame;
            while (bits.length < HEADER_JUNK_BIT_COUNT + PAUSE_PROOF_BIT_COUNT ||
                bits.length < countLeadingZeros(bits) + 8) {

                const [bit, nextClockPulse] = this.readBit(nextFrame);
                if (nextClockPulse.resultType !== PulseResultType.PULSE ||
                    Math.abs(nextClockPulse.frame - nextFrame - this.period) > this.clockPulseSearchRadius) {
                    break;
                }
                bits.push(bit);
                nextFrame = nextClockPulse.frame;
            }
            return programGoesOn(bits) ? [firstBit, clockPulse, dataPulse] : undefined;
        }
        return undefined;
    }

    /**
     * The ROM takes a while between two bytes, most of all after the sync byte, where the next clock pulse is
     * about half a period late. The search window is then between pulses, with only some ripple in it, but the
     * edge of the window can be on the slope of a pulse, which makes the range large enough for the ripple to
     * pass for a pulse. If "clockPulse" is one of those, find the real one that's right after it.
     *
     * @param frame the position of the last clock pulse.
     * @param clockPulse what was found where the next clock pulse was expected.
     * @return the bit at the real clock pulse, as returned by readBit(), or undefined if "clockPulse" is fine.
     */
    private readBitAfterRipple(frame: number, clockPulse: Pulse): [boolean, Pulse, Pulse] | undefined {
        const lastValue = this.samples[frame];
        const minValue = Math.abs(lastValue) * RIPPLE_FRACTION;
        if (Math.abs(clockPulse.value) >= minValue) {
            return undefined;
        }

        // Stop short of the clock pulse after that, in case this one is only faint.
        for (let i = this.quarterPeriod; i <= this.period * 0.6; i += this.quarterPeriod) {
            const pulse = this.isPulseAt(frame + this.period + i, this.peakThreshold, false, false, lastValue > 0);
            if (pulse.resultType === PulseResultType.PULSE && (pulse.value > 0) === (lastValue > 0) &&
                pulse.frame > clockPulse.frame && Math.abs(pulse.value) >= minValue) {

                // Where the tape is damaged, "clockPulse" could be a faint clock pulse, and this its data pulse. Make
                // sure that the clock goes on from here.
                let nextFrame = pulse.frame;
                for (let j = 0; j < RIPPLE_PROOF_BIT_COUNT; j++) {
                    const nextPulse = this.isPulseAt(nextFrame + this.period, this.peakThreshold, false, false, lastValue > 0);
                    if (nextPulse.resultType !== PulseResultType.PULSE || (nextPulse.value > 0) !== (lastValue > 0) ||
                        Math.abs(nextPulse.value) < minValue) {
                        return undefined;
                    }
                    nextFrame = nextPulse.frame;
                }

                const dataPulse = this.isPulseAt(pulse.frame + this.halfPeriod, this.peakThreshold, true, false);
                return [dataPulse.resultType === PulseResultType.PULSE, pulse, dataPulse];
            }
        }

        return undefined;
    }

    /**
     * Read a bit at position "frame", which should be the position of the previous bit's clock pulse.
     * @return the value of the bit, the clock pulse, and the data pulse.
     */
    private readBit(frame: number, includeExplanation: boolean = false): [boolean, Pulse, Pulse] {
        // Clock pulse is one period away.
        let clockPulse = this.isPulseAt(frame + this.period, this.peakThreshold, false, includeExplanation);
        if (clockPulse.resultType !== PulseResultType.PULSE) {
            const latePulse = this.findNextClosePulse(frame + this.period, this.peakThreshold,
                this.samples[frame] > 0, includeExplanation);
            if (latePulse === undefined) {
                // Failed to find late pulse.
                return [false, clockPulse, clockPulse];
            }

            clockPulse = latePulse;
        }

        // Data pulse is half a period after the clock pulse.
        const dataThreshold = Math.max(this.peakThreshold, Math.round(clockPulse.range*DATA_PULSE_FRACTION));
        const dataPulse = this.isPulseAt(clockPulse.frame + this.halfPeriod, dataThreshold, true, includeExplanation);
        const bit = dataPulse.resultType === PulseResultType.PULSE;

        return [bit, clockPulse, dataPulse];
    }

    /**
     * Read a sequence of bits (the characters "0" and "1"). Frame is the position of the previous clock bit.
     * This is for testing.
     */
    public readBits(frame: number): [string, WaveformAnnotation[], string[]] {
        let bits = "";
        const waveformAnnotation: WaveformAnnotation[] = [];
        const explanations: string[] = [];

        waveformAnnotation.push(new LabelAnnotation("Previous", frame, frame, true));

        while (true) {
            const expectedNextFrame = frame + this.period;

            const [bit, clockPulse, dataPulse] = this.readBit(frame, true);

            if (clockPulse.resultType === PulseResultType.NOISE || clockPulse.resultType === PulseResultType.SILENCE) {
                const left = expectedNextFrame - this.quarterPeriod;
                const right = expectedNextFrame + this.period - this.quarterPeriod;
                waveformAnnotation.push(new LabelAnnotation(clockPulse.resultType === PulseResultType.NOISE ? "Noise" : "Silence",
                    left, right, true));

                if (clockPulse.explanation !== "") {
                    explanations.push(clockPulse.explanation);
                }
                waveformAnnotation.push(... clockPulse.waveformAnnotations);

                break;
            }

            const bitChar = bit ? "1" : "0";
            bits += bitChar;

            if (clockPulse.explanation !== "") {
                explanations.push(clockPulse.explanation);
            }
            if (dataPulse.explanation !== "") {
                explanations.push(dataPulse.explanation);
            }
            waveformAnnotation.push(... clockPulse.waveformAnnotations);
            waveformAnnotation.push(... dataPulse.waveformAnnotations);

            const nextFrame = clockPulse.frame;
            const left = nextFrame - this.quarterPeriod;
            const right = nextFrame + this.period - this.quarterPeriod;
            waveformAnnotation.push(new LabelAnnotation(bitChar, left, right, true));

            frame = nextFrame;
            this.peakThreshold = Math.round(clockPulse.range/4);
        }

        return [bits, waveformAnnotation, explanations];
    }

    /**
     * Look for a pulse in the samples, starting at frame. The pulse may not be the very next one; this
     * is a fast algorithm to find the pulses in the header.
     *
     * @return a pulse if one was found. If one was not found, then the frame ran off the end of the audio.
     */
    public findPulse(frame: number, threshold: number): Pulse | undefined {
        while (frame < this.samples.length) {
            let maxAbsValue = 0;
            let maxPulse: Pulse | undefined = undefined;

            for (let i = 0; i < this.period * 2; i += this.clockPulseSearchRadius) {
                const pulse = this.isPulseAt(frame + i, LowSpeedTapeDecoder.DEFAULT_THRESHOLD, false, false);
                if (pulse.resultType === PulseResultType.PULSE) {
                    const absValue = Math.abs(pulse.value);
                    if (absValue > maxAbsValue) {
                        maxAbsValue = absValue;
                        maxPulse = pulse;
                    }
                }
            }
            if (maxPulse !== undefined) {
                return maxPulse;
            }
            frame += this.period * 50;
        }

        return undefined;
    }

    /**
     * Find the very next pulse of the specified polarity. The pulse must be in the next six periods.
     */
    public findNextClosePulse(frame: number, threshold: number, positive: boolean, includeExplanation: boolean): Pulse | undefined {
        for (let i = 0; i < this.period * 6; i += this.clockPulseSearchRadius) {
            const pulse = this.isPulseAt(frame + i, threshold, false, includeExplanation, positive);
            if (pulse.resultType === PulseResultType.PULSE && (positive ? (pulse.value > 0) : (pulse.value < 0))) {
                return pulse;
            }
        }

        return undefined;
    }

    /**
     * Look for a pulse around frame.
     *
     * A pulse on the tape shows up here as a positive peak with a negative one right beside it, and both can
     * be in the search window. We then return the larger of the two, unless the caller wants a specific one.
     *
     * @param positive if specified, the polarity to return when the window has a peak of each polarity.
     */
    public isPulseAt(frame: number, peakThreshold: number, isDataPulse: boolean, includeExplanation: boolean,
                     positive?: boolean): Pulse {
        const searchRadius = isDataPulse ? this.dataPulseSearchRadius : this.clockPulseSearchRadius;
        const searchStart = Math.max(frame - searchRadius, 0);
        const searchEnd = Math.min(frame + searchRadius, this.samples.length - 1);

        // Find min and max around frame.
        let minFrame = searchStart;
        let maxFrame = searchStart;
        let minValue = this.samples[minFrame];
        let maxValue = this.samples[maxFrame];
        for (let frame = searchStart; frame <= searchEnd; frame++) {
            const value = this.samples[frame];
            if (value < minValue) {
                minValue = value;
                minFrame = frame;
            }
            if (value > maxValue) {
                maxValue = value;
                maxFrame = frame;
            }
        }

        const range = maxValue - minValue;
        let pulseEndOffset = peakThreshold / 4;
        const posPulseEndThreshold = maxValue - pulseEndOffset;
        const negPulseEndThreshold = minValue + pulseEndOffset;
        const annotations: WaveformAnnotation[] = [];

        if (range > peakThreshold) {
            if (includeExplanation) {
                annotations.push(new PointAnnotation(searchStart, this.samples[searchStart], false));
                annotations.push(new PointAnnotation(searchEnd, this.samples[searchEnd], false));
                annotations.push(new HorizontalLineAnnotation(posPulseEndThreshold, searchStart, searchEnd));
                annotations.push(new HorizontalLineAnnotation(negPulseEndThreshold, searchStart, searchEnd));
            }

            let foundPosPulse = this.samples[searchStart] < posPulseEndThreshold &&
                this.samples[searchEnd] < posPulseEndThreshold;
            let foundNegPulse = this.samples[searchStart] > negPulseEndThreshold &&
                this.samples[searchEnd] > negPulseEndThreshold;

            // If we found both, prefer the one that has the highest peak.
            if (foundPosPulse && foundNegPulse) {
                if (positive ?? maxValue > -minValue) {
                    foundNegPulse = false;
                } else {
                    foundPosPulse = false;
                }
            }

            if (foundPosPulse) {
                const explanation = includeExplanation ?
                    "Looked for pulse at " + withCommas(frame) + " and found it at " + withCommas(maxFrame) +
                    ", which is within the search radius of " + withCommas(searchRadius) + ". " +
                    "Range " + withCommas(range) + " is greater than pulse threshold " + withCommas(peakThreshold) +
                    ", start " + withCommas(this.samples[searchStart]) + " < " + withCommas(posPulseEndThreshold) +
                    ", and end " + withCommas(this.samples[searchEnd]) + " < " + withCommas(posPulseEndThreshold) + "." : "";
                let pulse = new Pulse(PulseResultType.PULSE, maxValue, maxFrame, range, explanation);
                if (includeExplanation) {
                    pulse.waveformAnnotations.push(new PointAnnotation(pulse.frame, pulse.value, true));
                    pulse.waveformAnnotations.push(new VerticalLineAnnotation(frame));
                    pulse.waveformAnnotations.push(... annotations);
                }
                return pulse;
            }

            if (foundNegPulse) {
                const explanation = includeExplanation ?
                    "Looked for pulse at " + withCommas(frame) + " and found it at " + withCommas(minFrame) +
                    ", which is within the search radius of " + withCommas(searchRadius) + ". " +
                    "Range " + withCommas(range) + " is greater than pulse threshold " + withCommas(peakThreshold) +
                    ", start " + withCommas(this.samples[searchStart]) + " > " + withCommas(negPulseEndThreshold) +
                    ", and end " + withCommas(this.samples[searchEnd]) + " > " + withCommas(negPulseEndThreshold) + "." : "";
                const pulse = new Pulse(PulseResultType.PULSE, minValue, minFrame, range, explanation);
                if (includeExplanation) {
                    pulse.waveformAnnotations.push(new PointAnnotation(pulse.frame, pulse.value, true));
                    pulse.waveformAnnotations.push(new VerticalLineAnnotation(frame));
                    pulse.waveformAnnotations.push(... annotations);
                }
                return pulse;
            }

            const explanation = includeExplanation ? "Range " + range + " is greater than pulse threshold " + withCommas(peakThreshold) +
                " but the sides don't pull away enough." : "";
            const pulse = new Pulse(PulseResultType.NOISE, 0, 0, 0, explanation);
            pulse.waveformAnnotations.push(... annotations);
            return pulse;
        }

        const noiseThreshold = peakThreshold / 2;
        if (range > noiseThreshold) {
            const explanation = includeExplanation ? "Range " + range + " is less than pulse threshold " + withCommas(peakThreshold) +
                " but greater than noise threshold " + noiseThreshold + "." : "";
            const pulse = new Pulse(PulseResultType.NOISE, 0, 0, 0, explanation);
            pulse.waveformAnnotations.push(... annotations);
            return pulse;
        }

        const explanation = includeExplanation ? "Range " + range + " is less than or equal to noise threshold " + noiseThreshold + "." : "";
        let pulse = new Pulse(PulseResultType.SILENCE, 0, 0, 0, explanation);
        pulse.waveformAnnotations.push(... annotations);
        return pulse;
    }

    getBinary(): Uint8Array {
        return new Uint8Array(0);
    }

    getBitData(): BitData[] {
        return [];
    }

    getByteData(): ByteData[] {
        return [];
    }

    getName(): string {
        return `${this.speed.nominalBaud} baud`;
    }

    getSpeed(): CassetteSpeed {
        return this.speed;
    }

    getState(): TapeDecoderState {
        return this.state;
    }
}
