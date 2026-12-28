import {CassetteSpeed} from "trs80-base";
import {describe, expect, it} from "vitest";
import {AudioFile, concatAudio} from "./AudioUtils.js";
import {Decoder} from "./Decoder.js";
import {encodeLowSpeed, wrapLowSpeed} from "./LowSpeedTapeEncoder.js";
import {Program} from "./Program.js";
import {Tape} from "./Tape.js";

const SAMPLE_RATE = 44100;
const SPEED = CassetteSpeed.LOW;
// Audio samples per bit, rounded like the encoder does.
const PERIOD = Math.round(SAMPLE_RATE/SPEED.actualBaud/2)*2;
// All values, so that there are gaps in every kind of byte.
const BINARY = new Uint8Array(Array.from({length: 256}, (_, i) => i ^ 0x5A));
// The silence that the encoder puts at each end.
const SILENCE_LENGTH = SAMPLE_RATE/2;

/**
 * Find all programs in the audio.
 */
function decodeAll(samples: Int16Array): Program[] {
    const tape = new Tape("test", new AudioFile(SAMPLE_RATE, samples));
    new Decoder(tape).decode();
    return tape.programs;
}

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
