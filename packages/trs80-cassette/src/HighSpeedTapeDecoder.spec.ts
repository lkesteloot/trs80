import {describe, expect, it} from "vitest";
import {LabelAnnotation} from "./Annotations.js";
import {AudioFile} from "./AudioUtils.js";
import {Decoder} from "./Decoder.js";
import {HighSpeedTapeDecoder, SHARP_FILTER_TIMES, sharpenHighSpeedSamples} from "./HighSpeedTapeDecoder.js";
import {encodeHighSpeed, wrapHighSpeed} from "./HighSpeedTapeEncoder.js";
import {Program} from "./Program.js";
import {Tape} from "./Tape.js";

// All values.
const BINARY = new Uint8Array(Array.from({length: 256}, (_, i) => i ^ 0x5A));

/**
 * The audio of the program, optionally upside down.
 */
function makeSamples(sampleRate: number, inverted: boolean): Int16Array {
    const samples = encodeHighSpeed(wrapHighSpeed(BINARY), sampleRate);
    return inverted ? samples.map(sample => -sample) : samples;
}

/**
 * Push part of the audio away from the axis, as a drifting recording does, so that long cycles in it don't reach the
 * axis. The drift comes and goes several times.
 *
 * @param height how far the drift goes, as a sample value.
 * @param frequency how many times a second it comes and goes.
 */
function addDrift(samples: Int16Array, rate: number, height: number = 20000, frequency: number = 60): Int16Array {
    const start = Math.round(samples.length*0.6);
    return samples.map((sample, i) => i < start ? sample
        : Math.max(-32768, Math.min(32767, sample/2 + height*Math.sin((i - start)/rate*2*Math.PI*frequency))));
}

/**
 * Find all programs in the audio.
 */
function decode(samples: Int16Array, rate: number): Program[] {
    const tape = new Tape("test", new AudioFile(rate, samples));
    new Decoder(tape).decode();
    return tape.programs;
}

describe("high speed tape decoder", () => {
    for (const rate of [22050, 44100, 48000]) {
        for (const inverted of [false, true]) {
            it(`reads ${inverted ? "an upside down" : "a"} recording at ${rate} Hz, once`, () => {
                const programs = decode(makeSamples(rate, inverted), rate);
                expect(programs.length).toBe(1);
                expect(programs[0].speed.nominalBaud).toBe(1500);
                expect(Array.from(programs[0].binary.slice(0, BINARY.length))).toEqual(Array.from(BINARY));
                expect(programs[0].countBitErrors()).toBe(0);
            });
        }
    }

    it("reads two programs of opposite polarity on one tape", () => {
        const rate = 44100;
        const first = makeSamples(rate, false);
        const second = makeSamples(rate, true);
        const samples = new Int16Array(first.length + rate + second.length);
        samples.set(first);
        samples.set(second, first.length + rate);
        const programs = decode(samples, rate);
        expect(programs.length).toBe(2);
        for (const program of programs) {
            expect(Array.from(program.binary.slice(0, BINARY.length))).toEqual(Array.from(BINARY));
        }
    });

    for (const inverted of [false, true]) {
        it(`reads ${inverted ? "an upside down" : "a"} recording that drifts`, () => {
            const samples = addDrift(makeSamples(44100, inverted), 44100);
            const tape = new Tape("test", new AudioFile(44100, samples));

            // The usual filter leaves too much of the drift.
            const usual = new HighSpeedTapeDecoder(tape, inverted).findNextProgram(0, [])!;
            expect(Array.from(usual.binary.slice(0, BINARY.length))).not.toEqual(Array.from(BINARY));

            new Decoder(tape).decode();
            expect(tape.programs.length).toBe(1);
            expect(Array.from(tape.programs[0].binary.slice(0, BINARY.length))).toEqual(Array.from(BINARY));
            expect(tape.programs[0].countBitErrors()).toBe(0);
        });
    }

    for (const [frequency, onlyFilterTime] of [[250, 0.0015], [400, 0.001]]) {
        it(`reads a recording that drifts at ${frequency} Hz, which only one of the sharper filters can`, () => {
            const tape = new Tape("test", new AudioFile(44100, addDrift(makeSamples(44100, false), 44100, 16000, frequency)));
            for (const filterTime of SHARP_FILTER_TIMES) {
                const decoder = new HighSpeedTapeDecoder(tape, false, sharpenHighSpeedSamples(tape, filterTime), true);
                const binary = decoder.findNextProgram(0, [])!.binary.slice(0, BINARY.length);
                expect(Buffer.from(binary).equals(BINARY)).toBe(filterTime === onlyFilterTime);
            }

            new Decoder(tape).decode();
            expect(tape.programs.length).toBe(1);
            expect(Array.from(tape.programs[0].binary.slice(0, BINARY.length))).toEqual(Array.from(BINARY));
        });
    }

    it("annotates a program that all the filters read once", () => {
        const tape = new Tape("test", new AudioFile(44100, makeSamples(44100, false)));
        new Decoder(tape).decode();
        const labels = tape.waveformAnnotations.filter(annotation => annotation instanceof LabelAnnotation);
        expect(labels.map(label => label.label)).toEqual(["Sync"]);
    });

    it("leaves a recording to the decoder of its own polarity", () => {
        const tape = new Tape("test", new AudioFile(44100, makeSamples(44100, true)));
        expect(new HighSpeedTapeDecoder(tape).findNextProgram(0, [])).toBeUndefined();
        expect(new HighSpeedTapeDecoder(tape, true).findNextProgram(0, [])).toBeDefined();
    });

    describe("pause between two bytes", () => {
        const rate = 44100;

        /**
         * The first sample of a byte's start bit.
         */
        function byteStart(byteIndex: number): number {
            const bitLength = (bit: number) => Math.round((bit ? 0.00034 : 0.00072)*rate);
            const wrapped = wrapHighSpeed(BINARY);
            let frame = rate/2;
            for (let i = 0; i < 257*8 + byteIndex*9; i++) {
                frame += bitLength((wrapped[i >> 3] >> (7 - i % 8)) & 1);
            }
            return frame;
        }

        /**
         * Insert a pause into the start bit of a byte. That holds the level of the bit's first half, which drifts
         * past zero on the recording, and the baseline takes a while to come back after it.
         */
        function pause(samples: Int16Array, byteIndex: number, seconds: number): Int16Array {
            const start = byteStart(byteIndex);
            const crest = start + Math.round(0.00018*rate);
            const middle = start + Math.round(0.00036*rate);
            const length = Math.round(seconds*rate);
            const drift = Array.from({length}, (_, i) => 16000 - 24000*Math.min(1, i/170));
            const rest = Array.from(samples.subarray(middle), (sample, i) => sample - 8000*Math.exp(-i/200));
            return Int16Array.from([...samples.subarray(0, crest), ...drift, ...rest]);
        }

        for (const inverted of [false, true]) {
            for (const seconds of [0.004, 0.02, 0.2]) {
                it(`of ${seconds} s doesn't end ${inverted ? "an upside down" : "a"} program`, () => {
                    // Two of them. The later one first, since that moves everything after it.
                    let samples = pause(pause(makeSamples(rate, false), 180, seconds), 40, seconds);
                    if (inverted) {
                        samples = samples.map(sample => -sample);
                    }
                    const programs = decode(samples, rate);
                    expect(programs.length).toBe(1);
                    expect(Array.from(programs[0].binary.slice(0, BINARY.length))).toEqual(Array.from(BINARY));
                    expect(programs[0].countBitErrors()).toBe(0);
                });
            }
        }

        it("doesn't join a program to the next one", () => {
            const first = makeSamples(rate, false);
            // Leave out the encoder's silence between them.
            const samples = Int16Array.from([
                ...first.subarray(0, first.length - rate/2),
                ...new Array(rate/20).fill(0),
                ...first.subarray(rate/2)]);
            const programs = decode(samples, rate);
            expect(programs.length).toBe(2);
            for (const program of programs) {
                expect(Array.from(program.binary.slice(0, BINARY.length))).toEqual(Array.from(BINARY));
                expect(program.binary.length).toBeLessThan(BINARY.length + 4);
            }
        });
    });
});
