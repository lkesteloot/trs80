import {CassetteSpeed} from "trs80-base";
import {describe, expect, it} from "vitest";
import {BitData} from "./BitData.js";
import {BitType} from "./BitType.js";
import {ByteData} from "./ByteData.js";
import {LowSpeedTapeDecoder} from "./LowSpeedTapeDecoder.js";
import {Program} from "./Program.js";
import {AudioFile} from "./AudioUtils.js";
import {Tape} from "./Tape.js";
import {DEFAULT_SAMPLE_RATE} from "./WavFile.js";

/**
 * A program whose bits are each ten frames long, laid out the way the decoders lay them out.
 *
 * @param speed low speed has eight bits a byte, high speed a start bit before them.
 * @param leaderBits bits before the first byte.
 * @param byteCount number of bytes after the leader.
 * @param badBits indices of the bits to mark as bad.
 */
function makeProgram(speed: CassetteSpeed, leaderBits: number, byteCount: number, badBits: number[]): Program {
    const tape = new Tape("test", new AudioFile(DEFAULT_SAMPLE_RATE, new Int16Array(0)));
    const bitsPerByte = speed === CassetteSpeed.HIGH ? 9 : 8;
    const bitData: BitData[] = [];
    const byteData: ByteData[] = [];
    const bitCount = leaderBits + byteCount*bitsPerByte;
    for (let i = 0; i < bitCount; i++) {
        bitData.push(new BitData(i*10, i*10 + 10, badBits.includes(i) ? BitType.BAD : BitType.ZERO));
    }
    for (let i = 0; i < byteCount; i++) {
        // The decoders give a byte the frames of its eight data bits.
        const lastBit = leaderBits + (i + 1)*bitsPerByte - 1;
        byteData.push(new ByteData(0, bitData[lastBit - 7].startFrame, bitData[lastBit].endFrame));
    }
    return new Program(1, 1, 0, bitCount*10, new LowSpeedTapeDecoder(tape, CassetteSpeed.LOW), speed,
        new Uint8Array(byteCount), bitData, byteData);
}

describe("a program's bit errors", () => {
    it("are none when every bit was read", () => {
        expect(makeProgram(CassetteSpeed.LOW, 16, 4, []).getBitErrors()).to.eql([]);
    });

    it("name the byte each one is part of at low speed", () => {
        // The first and last bits of byte 0, a bit of byte 2, and the last bit of the last byte.
        const program = makeProgram(CassetteSpeed.LOW, 16, 4, [16, 23, 35, 47]);
        expect(program.getBitErrors()).to.eql([
            {frame: 160, byteIndex: 0},
            {frame: 230, byteIndex: 0},
            {frame: 350, byteIndex: 2},
            {frame: 470, byteIndex: 3},
        ]);
        expect(program.countBitErrors()).to.equal(4);
    });

    it("name no byte for a bit of the leader", () => {
        const program = makeProgram(CassetteSpeed.LOW, 16, 4, [3, 15, 16]);
        expect(program.getBitErrors()).to.eql([
            {frame: 30, byteIndex: undefined},
            {frame: 150, byteIndex: undefined},
            {frame: 160, byteIndex: 0},
        ]);
    });

    it("give a high-speed byte its start bit", () => {
        // Bit 16 is the start bit of byte 0, bit 25 that of byte 1, and bit 43 that of byte 3.
        const program = makeProgram(CassetteSpeed.HIGH, 16, 4, [15, 16, 25, 43]);
        expect(program.getBitErrors()).to.eql([
            {frame: 150, byteIndex: undefined},
            {frame: 160, byteIndex: 0},
            {frame: 250, byteIndex: 1},
            {frame: 430, byteIndex: 3},
        ]);
    });
});

describe("a program found on the same part of the tape as another", () => {
    /**
     * Move a made-up program to where we want it.
     */
    function at(program: Program, startFrame: number, endFrame: number): Program {
        program.startFrame = startFrame;
        program.endFrame = endFrame;
        return program;
    }
    const real = at(makeProgram(CassetteSpeed.LOW, 16, 4, []), 1000, 9000);

    it("is a misreading if it has more bad bits, even if it starts a little early or ends a little late", () => {
        const phantom = makeProgram(CassetteSpeed.HIGH, 16, 4, [20, 21, 30]);
        for (const [startFrame, endFrame] of [[6000, 9000], [6000, 9300], [900, 2000], [950, 9050]]) {
            expect(at(phantom, startFrame, endFrame).isMisreadOf(real)).to.equal(true);
        }
    });

    it("is not a misreading if it reads as well, runs on, or comes before or after", () => {
        const clean = makeProgram(CassetteSpeed.HIGH, 16, 4, []);
        expect(at(clean, 6000, 9000).isMisreadOf(real)).to.equal(false);

        const bad = makeProgram(CassetteSpeed.HIGH, 16, 4, [20]);
        for (const [startFrame, endFrame] of [[6000, 9600], [500, 2000], [100, 900], [9100, 9400]]) {
            expect(at(bad, startFrame, endFrame).isMisreadOf(real)).to.equal(false);
        }
        expect(real.isMisreadOf(at(bad, 6000, 9000))).to.equal(false);
    });

    it("is a worse reading if less of it is readable", () => {
        const whole = at(makeProgram(CassetteSpeed.HIGH, 16, 20, []), 1000, 9000);
        const garbled = at(makeProgram(CassetteSpeed.HIGH, 16, 20, [20, 21, 30]), 1000, 9000);
        // Stopped after four bytes, so it has fewer bad bits than the garbled one.
        const short = at(makeProgram(CassetteSpeed.HIGH, 16, 4, []), 1000, 3000);
        expect(garbled.isWorseReadingThan(whole)).to.equal(true);
        expect(short.isWorseReadingThan(whole)).to.equal(true);
        expect(short.isWorseReadingThan(garbled)).to.equal(true);
        expect(whole.isWorseReadingThan(garbled)).to.equal(false);
        expect(garbled.isWorseReadingThan(short)).to.equal(false);
        // As good isn't worse.
        expect(whole.isWorseReadingThan(whole)).to.equal(false);
        // A longer program at another speed is only better if it has fewer bad bits.
        expect(real.isWorseReadingThan(at(garbled, 1000, 9000))).to.equal(false);
    });
});
