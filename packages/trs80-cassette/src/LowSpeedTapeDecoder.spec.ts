import {CassetteSpeed} from "trs80-base";
import {describe, expect, it} from "vitest";
import {AudioFile, concatAudio} from "./AudioUtils.js";
import {BitType} from "./BitType.js";
import {Decoder} from "./Decoder.js";
import {LowSpeedTapeDecoder} from "./LowSpeedTapeDecoder.js";
import {encodeLowSpeed, wrapLowSpeed} from "./LowSpeedTapeEncoder.js";
import {Program} from "./Program.js";
import {Tape} from "./Tape.js";

const SAMPLE_RATE = 44100;
const SPEED = CassetteSpeed.LOW;
// Audio samples per bit, rounded like the encoder does.
const PERIOD = Math.round(SAMPLE_RATE/SPEED.actualBaud/2)*2;
// All values, so that there are gaps in every kind of byte.
const BINARY = new Uint8Array(Array.from({length: 256}, (_, i) => i ^ 0x5A));
// The byte the tests damage, 0b10110011.
const BYTE_INDEX = 0xB3 ^ 0x5A;
// The silence that the encoder puts at each end.
const SILENCE_LENGTH = SAMPLE_RATE/2;

/**
 * The audio of the program on a clean tape.
 */
function makeSamples(): Int16Array {
    return encodeLowSpeed(wrapLowSpeed(BINARY), SAMPLE_RATE, SPEED);
}

/**
 * The first sample of a bit of the program. Its clock pulse is in the first half of the bit.
 *
 * @param bit 0 (the most significant) to 7.
 */
function bitStart(byteIndex: number, bit: number): number {
    // Half a second of silence, 255 zeros, and the sync byte.
    return SILENCE_LENGTH + ((256 + byteIndex)*8 + bit)*PERIOD;
}

/**
 * Turn down the volume of some of the bits, starting with the given one.
 */
function dropOut(samples: Int16Array, bit: number, bitCount: number, level: number): Int16Array {
    const start = bitStart(BYTE_INDEX, bit);
    return samples.map((sample, i) => i >= start && i < start + bitCount*PERIOD ? sample*level : sample);
}

/**
 * Insert silence before a bit.
 */
function pause(samples: Int16Array, bit: number, periods: number): Int16Array {
    const start = bitStart(BYTE_INDEX, bit);
    return Int16Array.from([
        ...samples.subarray(0, start),
        ...new Array(Math.round(periods*PERIOD)).fill(0),
        ...samples.subarray(start)]);
}

/**
 * Decode the program on the tape.
 */
function decode(samples: Int16Array): Program {
    const tape = new Tape("test", new AudioFile(SAMPLE_RATE, samples));
    const program = new LowSpeedTapeDecoder(tape, SPEED).findNextProgram(0, []);
    if (program === undefined) {
        throw new Error("No program on tape");
    }
    return program;
}

/**
 * The number of bits the decoder says it couldn't read.
 */
function badBitCount(program: Program): number {
    return program.bitData.filter(bit => bit.bitType === BitType.BAD).length;
}

/**
 * Find all programs in the audio.
 */
function decodeAll(samples: Int16Array): Program[] {
    const tape = new Tape("test", new AudioFile(SAMPLE_RATE, samples));
    new Decoder(tape).decode();
    return tape.programs;
}

describe("LowSpeedTapeDecoder", () => {
    it("reads a clean tape", () => {
        const program = decode(makeSamples());
        expect(program.binary).to.eql(BINARY);
        expect(badBitCount(program)).to.equal(0);
    });

    it("doesn't mind stray bits between the header and the sync byte, as the ROM doesn't", () => {
        // What Tandy's tapes have there, most often a byte of ones.
        for (const stray of [0xFF, 0xFE, 0xF0, 0xE0, 0xC0, 0x03]) {
            const wrapped = wrapLowSpeed(BINARY);
            wrapped[254] = stray;
            const program = decode(encodeLowSpeed(wrapped, SAMPLE_RATE, SPEED));
            expect(program.binary).to.eql(BINARY);
            expect(badBitCount(program)).to.equal(0);
        }
    });

    it("reads through a dropout that leaves faint pulses, and says which bits it's unsure of", () => {
        for (let bit = 0; bit < 8; bit++) {
            for (const bitCount of [2, 4]) {
                const program = decode(dropOut(makeSamples(), bit, bitCount, 0.19));
                expect(program.binary).to.eql(BINARY);
                expect(badBitCount(program)).to.equal(bitCount);
            }
        }
    });

    it("doesn't mind a slightly late pulse within a byte", () => {
        const program = decode(pause(makeSamples(), 3, 0.35));
        expect(program.binary).to.eql(BINARY);
        expect(badBitCount(program)).to.equal(0);
    });

    it("says so when a single bit within a byte is faint", () => {
        for (let bit = 1; bit < 8; bit++) {
            expect(badBitCount(decode(dropOut(makeSamples(), bit, 1, 0.19)))).to.be.greaterThan(0);
        }
    });

    it("keeps the bytes after a silent dropout within a byte where they belong", () => {
        for (let bit = 1; bit < 8; bit++) {
            const program = decode(dropOut(makeSamples(), bit, 1, 0));
            expect(program.binary.length).to.equal(BINARY.length);
            expect(program.binary.subarray(BYTE_INDEX + 1)).to.eql(BINARY.subarray(BYTE_INDEX + 1));
            expect(badBitCount(program)).to.equal(1);
        }
    });

    /**
     * Copy every clock pulse to where the data pulse of the bit goes, at another level.
     *
     * @param value the bits to do this to.
     */
    function setDataPulses(samples: Int16Array, value: 0 | 1, level: number): Int16Array {
        const out = samples.slice();
        for (let byteIndex = 0; byteIndex < BINARY.length; byteIndex++) {
            for (let bit = 0; bit < 8; bit++) {
                if (((BINARY[byteIndex] >> (7 - bit)) & 1) === value) {
                    const start = bitStart(byteIndex, bit);
                    for (let i = 0; i < PERIOD/2; i++) {
                        out[start + PERIOD/2 + i] = samples[start + i]*level;
                    }
                }
            }
        }
        return out;
    }

    it("doesn't take a weak bump after a clock pulse for a data pulse", () => {
        for (const level of [0.2, 0.3]) {
            const program = decode(setDataPulses(makeSamples(), 0, level));
            expect(program.binary).to.eql(BINARY);
            expect(badBitCount(program)).to.equal(0);
        }
    });

    it("still reads a data pulse that's half as strong as the clock pulse", () => {
        const program = decode(setDataPulses(makeSamples(), 1, 0.5));
        expect(program.binary).to.eql(BINARY);
        expect(badBitCount(program)).to.equal(0);
    });

    it("doesn't mind a pause between two bytes", () => {
        for (const periods of [0.25, 0.5, 0.7, 1, 1.3, 2, 3, 4.5]) {
            const program = decode(pause(makeSamples(), 0, periods));
            expect(program.binary).to.eql(BINARY);
            expect(badBitCount(program)).to.equal(0);
        }
    });

    it("finds a late pulse by the smaller of its two peaks", () => {
        // A pulse on the tape reaches the decoder as a positive peak with a negative one right beside it, and
        // the encoder's positive peak is the taller. Bit 3 of this byte is a clock pulse with no data pulse
        // on either side of it.
        const tape = new Tape("test", new AudioFile(SAMPLE_RATE, makeSamples()));
        const decoder = new LowSpeedTapeDecoder(tape, SPEED);
        const positivePeak = decoder.isPulseAt(bitStart(0x00 ^ 0x5A, 3) + PERIOD/4, 3000, false, false);
        expect(positivePeak.value).to.be.greaterThan(0);
        for (let distance = Math.round(PERIOD*0.3); distance < PERIOD*0.5; distance++) {
            const pulse = decoder.findNextClosePulse(positivePeak.frame - distance, 3000, false, false);
            expect(pulse?.value).to.be.lessThan(0);
            expect(Math.abs(pulse!.frame - positivePeak.frame)).to.be.lessThan(PERIOD/4);
        }
    });

    it("waits out a long silent pause between two bytes, as the ROM does", () => {
        for (const periods of [8, 25, 100, 480]) {
            const program = decode(pause(makeSamples(), 0, periods));
            expect(program.binary).to.eql(BINARY);
            expect(badBitCount(program)).to.equal(0);
        }
    });

    it("waits out the pauses in a SYSTEM program, even before a block of zeros and the entry point address", () => {
        const parts = [
            // The name.
            [0x55, 0x5A, 0x45, 0x52, 0x4F, 0x53, 0x20],
            // 256 zeros at 0x7000, then three bytes at 0x7100.
            [0x3C, 0x00, 0x00, 0x70, ...new Array<number>(256).fill(0), 0x70],
            [0x3C, 0x03, 0x00, 0x71, 0x01, 0x02, 0x03, 0x77],
            // The entry point address.
            [0x78, 0x00, 0x71],
        ];
        const binary = new Uint8Array(parts.flat());
        const samples = encodeLowSpeed(wrapLowSpeed(binary), SAMPLE_RATE, SPEED);
        const audio: Int16Array[] = [];
        let start = 0;
        let byteCount = 0;
        for (const part of parts) {
            byteCount += part.length;
            const end = bitStart(byteCount, 0);
            audio.push(samples.subarray(start, end), new Int16Array(25*PERIOD));
            start = end;
        }
        audio.push(samples.subarray(start));

        const program = decode(concatAudio(audio));
        expect(program.binary).to.eql(binary);
        expect(badBitCount(program)).to.equal(0);
    });

    it("ends the program at a silence that only a click follows", () => {
        // Keep two bytes' worth of pulses after the silence, and nothing after those.
        const samples = pause(makeSamples(), 0, 100);
        const clickEnd = bitStart(BYTE_INDEX, 0) + (100 + 16)*PERIOD;
        const program = decode(samples.map((sample, i) => i < clickEnd ? sample : 0));
        expect(program.binary).to.eql(BINARY.subarray(0, BYTE_INDEX));
        expect(badBitCount(program)).to.equal(0);
    });

    it("flags a late pulse within a byte, but leaves the bits alone, if it can't tell what's missing", () => {
        for (const periods of [0.75, 1.3, 2.25]) {
            const program = decode(pause(makeSamples(), 3, periods));
            expect(program.binary).to.eql(BINARY);
            expect(badBitCount(program)).to.equal(1);
        }
    });
});

describe("LowSpeedTapeDecoder with programs close together", () => {
    /**
     * The audio of some bits, without the silence around them.
     *
     * @param bitCount how many bits to keep, from the first.
     */
    function encodeBits(bytes: Uint8Array, bitCount: number): Int16Array {
        return encodeLowSpeed(bytes, SAMPLE_RATE, SPEED).subarray(SILENCE_LENGTH, SILENCE_LENGTH + bitCount*PERIOD);
    }

    /**
     * The audio of two programs with no silence between them, only some junk bits.
     */
    function encodeTwo(first: Uint8Array, junkBitCount: number, second: Uint8Array): Int16Array {
        const wrapped = wrapLowSpeed(first);
        const silence = new Int16Array(SILENCE_LENGTH);
        return concatAudio([
            silence,
            encodeBits(wrapped, wrapped.length*8),
            encodeBits(new Uint8Array([0xFF, 0xFF]), junkBitCount),
            encodeBits(wrapLowSpeed(second), (256 + second.length)*8),
            silence,
        ]);
    }

    it("finds the second one, however many bits are between them", () => {
        const second = new Uint8Array(BINARY).reverse();
        for (let junkBitCount = 0; junkBitCount <= 9; junkBitCount++) {
            const programs = decodeAll(encodeTwo(BINARY, junkBitCount, second));
            expect(programs.length).to.equal(2);
            expect(programs[0].binary.length).to.equal(BINARY.length + Math.ceil(junkBitCount/8));
            expect(programs[0].binary.subarray(0, BINARY.length)).to.eql(BINARY);
            expect(programs[1].binary).to.eql(second);
        }
    });

    it("finds the second one if there are stray bits before its sync byte", () => {
        const second = new Uint8Array(BINARY).reverse();
        for (const stray of [0xFF, 0xF0, 0xC0, 0x03]) {
            const wrapped = wrapLowSpeed(second);
            wrapped[254] = stray;
            const silence = new Int16Array(SILENCE_LENGTH);
            const programs = decodeAll(concatAudio([
                silence,
                encodeBits(wrapLowSpeed(BINARY), (256 + BINARY.length)*8),
                encodeBits(new Uint8Array(1), 8),
                encodeBits(wrapped, (256 + second.length)*8),
                silence,
            ]));
            expect(programs.length).to.equal(2);
            expect(programs[0].binary.subarray(0, BINARY.length)).to.eql(BINARY);
            expect(programs[1].binary).to.eql(second);
        }
    });

    it("finds the second one after a short silence too, and doesn't add it to the first", () => {
        const second = new Uint8Array(BINARY).reverse();
        // A whole header after the silence, and a short one as some data tapes have.
        for (const headerLength of [255, 8]) {
            const wrapped = wrapLowSpeed(second);
            const audio = concatAudio([
                new Int16Array(SILENCE_LENGTH),
                encodeBits(wrapLowSpeed(BINARY), (256 + BINARY.length)*8),
                new Int16Array(100*PERIOD),
                encodeBits(wrapped.subarray(255 - headerLength), (headerLength + 1 + second.length)*8),
                new Int16Array(SILENCE_LENGTH),
            ]);
            const program = new LowSpeedTapeDecoder(new Tape("test", new AudioFile(SAMPLE_RATE, audio)), SPEED)
                .findNextProgram(0, []);
            expect(program?.binary).to.eql(BINARY);
        }
    });

    it("finds the second one after a short silence if the start of its header is misread", () => {
        const second = new Uint8Array(BINARY).reverse();
        for (const junkBitCount of [13, 19, 32]) {
            // The recorder turns the first zeros into ones.
            const wrapped = wrapLowSpeed(second);
            for (let i = 0; i < junkBitCount; i++) {
                wrapped[i >> 3] |= 0x80 >> (i & 7);
            }
            const programs = decodeAll(concatAudio([
                new Int16Array(SILENCE_LENGTH),
                encodeBits(wrapLowSpeed(BINARY), (256 + BINARY.length)*8),
                new Int16Array(100*PERIOD),
                encodeBits(wrapped, (256 + second.length)*8),
                new Int16Array(SILENCE_LENGTH),
            ]));
            expect(programs.map(program => program.binary)).to.eql([BINARY, second]);
        }
    });

    it("doesn't take the hiss between them for pulses", () => {
        const second = new Uint8Array(BINARY).reverse();
        // Hiss 50 dB below the pulses, repeatable. It starts with one that's too faint to be a pulse, as when the
        // recorder is stopped.
        let seed = 1;
        const hiss = Int16Array.from({length: 400*PERIOD}, () => {
            seed = (seed*16807) % 0x7FFFFFFF;
            return seed % 201 - 100;
        });
        const audio = concatAudio([
            new Int16Array(SILENCE_LENGTH),
            encodeBits(wrapLowSpeed(BINARY), (256 + BINARY.length)*8),
            encodeBits(new Uint8Array([0x00]), 1).map(sample => sample*0.19),
            hiss,
            encodeBits(wrapLowSpeed(second), (256 + second.length)*8),
            new Int16Array(SILENCE_LENGTH),
        ]);
        const programs = decodeAll(audio);
        expect(programs.length).to.equal(2);
        expect(programs[0].binary).to.eql(BINARY);
        expect(badBitCount(programs[0])).to.equal(0);
        expect(programs[1].binary).to.eql(second);
    });

    it("keeps the first one's last byte if it ends in zero bits", () => {
        const first = new Uint8Array([0x12, 0x34, 0x80]);
        const programs = decodeAll(encodeTwo(first, 0, BINARY));
        expect(programs.length).to.equal(2);
        expect(programs[0].binary).to.eql(first);
        expect(programs[0].byteData.length).to.equal(first.length);
        expect(programs[0].bitData.at(-1)!.endFrame).to.equal(programs[0].byteData.at(-1)!.endFrame);
        expect(programs[1].binary).to.eql(BINARY);
    });

    it("doesn't end a program at a long run of zeros without a sync byte", () => {
        const binary = new Uint8Array(400);
        binary[0] = 0x12;
        binary[350] = 0xA4;
        binary[399] = 0xA5;
        const programs = decodeAll(encodeLowSpeed(wrapLowSpeed(binary), SAMPLE_RATE, SPEED));
        expect(programs.length).to.equal(1);
        expect(programs[0].binary).to.eql(binary);
    });
});

describe("late clock pulse", () => {
    /**
     * Insert a bit less than half a period before a byte, with a ripple in it.
     */
    function insertRipple(samples: Int16Array, byteIndex: number): Int16Array {
        const start = bitStart(byteIndex, 0);
        const length = Math.round(PERIOD*0.4);
        const ripple = Array.from({length}, (_, i) => 3000*Math.sin(2*Math.PI*i/length));
        return Int16Array.from([...samples.subarray(0, start), ...ripple, ...samples.subarray(start)]);
    }

    for (const byteIndex of [0, 1, BYTE_INDEX]) {
        for (const upsideDown of [false, true]) {
            it(`isn't mistaken for the ripple before it, at byte ${byteIndex}${upsideDown ? ", upside down" : ""}`, () => {
                const samples = insertRipple(makeSamples(), byteIndex);
                const program = decode(upsideDown ? samples.map(sample => -sample) : samples);
                expect(program.binary).to.eql(BINARY);
                expect(badBitCount(program)).to.equal(0);
            });
        }
    }

    it("isn't assumed when a clock pulse is only faint", () => {
        // The first bit of this byte is a one, so its data pulse is where a late clock pulse would be.
        const start = bitStart(BYTE_INDEX, 0);
        const samples = makeSamples().map((sample, i) => i >= start && i < start + PERIOD/2 ? sample*0.35 : sample);
        expect(decode(samples).binary).to.eql(BINARY);
    });
});

describe("dropout in the middle of a byte", () => {
    /**
     * A program with a dropout that starts with a pulse that's too faint, then has next to nothing.
     */
    function makeDropout(periods: number): Int16Array {
        const start = bitStart(BYTE_INDEX, 3) - PERIOD/4;
        return makeSamples().map((sample, i) => i < start || i >= start + periods*PERIOD ? sample
            : i < start + PERIOD ? sample*0.19 : sample*0.01);
    }

    it("doesn't end the program if the signal is back soon", () => {
        const program = decode(makeDropout(14));
        expect(program.binary.length).to.equal(BINARY.length);
        expect(program.binary.slice(BYTE_INDEX + 3)).to.eql(BINARY.slice(BYTE_INDEX + 3));
        expect(badBitCount(program)).to.be.greaterThan(0);
    });
});
