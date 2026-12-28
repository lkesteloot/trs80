import {describe, expect, it} from "vitest";
import {AudioFile} from "./AudioUtils.js";
import {Decoder} from "./Decoder.js";
import {HighSpeedTapeDecoder} from "./HighSpeedTapeDecoder.js";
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

    it("leaves a recording to the decoder of its own polarity", () => {
        const tape = new Tape("test", new AudioFile(44100, makeSamples(44100, true)));
        expect(new HighSpeedTapeDecoder(tape).findNextProgram(0, [])).toBeUndefined();
        expect(new HighSpeedTapeDecoder(tape, true).findNextProgram(0, [])).toBeDefined();
    });
});
