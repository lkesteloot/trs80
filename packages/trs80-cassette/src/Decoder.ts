
// Uses tape decoders to work through the tape, finding programs and decoding them.

import {HighSpeedTapeDecoder, SHARP_FILTER_TIMES, sharpenHighSpeedSamples} from "./HighSpeedTapeDecoder.js";
import {Program} from "./Program.js";
import {Tape} from "./Tape.js";
import {TapeDecoder} from "./TapeDecoder.js";
import {WaveformAnnotation} from "./Annotations.js";
import {encodeHighSpeed, wrapHighSpeed} from "./HighSpeedTapeEncoder.js";
import {LowSpeedTapeDecoder} from "./LowSpeedTapeDecoder.js";
import {encodeLowSpeed, wrapLowSpeed} from "./LowSpeedTapeEncoder.js";
import {CassetteEncoding, CassetteSpeed } from "trs80-base";

class Transition {
    public candidate: Program;
    public isStart: boolean;
    public frame: number;

    constructor(candidate: Program, isStart: boolean, frame: number) {
        this.candidate = candidate;
        this.isStart = isStart;
        this.frame = frame;
    }
}

/**
 * Add the programs from another reading of the tape to those we have so far, where they're new or were read better.
 * Where neither reading is better, the earlier one stays.
 *
 * @param candidates programs of the readings so far, modified in place.
 * @param newCandidates programs of the new reading.
 * @return the programs that the readings so far had missed.
 */
function addBetterCandidates(candidates: Program[], newCandidates: Program[]): Program[] {
    const missedPrograms: Program[] = [];
    for (const newCandidate of newCandidates) {
        const rivals = candidates.filter(candidate => candidate.overlaps(newCandidate));
        if (rivals.every(rival => rival.isWorseReadingThan(newCandidate))) {
            for (const rival of rivals) {
                candidates.splice(candidates.indexOf(rival), 1);
            }
            candidates.push(newCandidate);
            if (rivals.length === 0) {
                missedPrograms.push(newCandidate);
            }
        }
    }
    return missedPrograms;
}

/**
 * Uses various decoders to decode an audio file.
 */
export class Decoder {
    private readonly tape: Tape;

    constructor(tape: Tape) {
        this.tape = tape;
    }

    /**
     * Decode the tape, populating the tape's "programs" array.
     */
    public decode() {
        // Clear all annotations.
        this.tape.waveformAnnotations.splice(0, this.tape.waveformAnnotations.length);

        // All decoders we're interested in. We use factories because they're created
        // multiple times, once for each program found.
        const candidates = this.findCandidates([
            () => new LowSpeedTapeDecoder(this.tape, CassetteSpeed.VERY_LOW),
            () => new LowSpeedTapeDecoder(this.tape, CassetteSpeed.LOW),
            // Disabling this, I don't have any samples:
            // () => new LowSpeedTapeDecoder(this.tape, 1000),
            () => new HighSpeedTapeDecoder(this.tape),
            () => new HighSpeedTapeDecoder(this.tape, true),
        ], (_, annotations) => this.tape.waveformAnnotations.push(...annotations));

        // Read the tape again with sharper filters, which read some high-speed recordings better and others worse. They
        // also let us read across pauses in a program.
        for (const filterTime of SHARP_FILTER_TIMES) {
            // Only programs that we'd missed so far get their waveform annotations, or most would be there repeatedly.
            const sharpAnnotations = new Map<Program, WaveformAnnotation[]>();
            const sharpSamples = sharpenHighSpeedSamples(this.tape, filterTime);
            const sharpCandidates = this.findCandidates([
                () => new HighSpeedTapeDecoder(this.tape, false, sharpSamples, true),
                () => new HighSpeedTapeDecoder(this.tape, true, sharpSamples, true),
            ], (program, annotations) => sharpAnnotations.set(program, annotations));
            for (const program of addBetterCandidates(candidates, sharpCandidates)) {
                this.tape.waveformAnnotations.push(...sharpAnnotations.get(program) ?? []);
            }
        }

        // Sort programs by tape order.
        candidates.sort((a, b) => a.startFrame - b.startFrame);

        // Convert remaining candidates to programs.
        let trackNumber = 0;
        let copyNumber = 0;
        let endOfLastProgram = 0;
        for (const candidate of candidates) {
            // See how long it took to find it. A large gap means a new track.
            const leadTime = (candidate.startFrame - endOfLastProgram) / this.tape.sampleRate;
            if (trackNumber === 0 || leadTime > 5) {
                trackNumber++;
                copyNumber = 1;
            } else {
                copyNumber += 1;
            }
            candidate.trackNumber = trackNumber;
            candidate.copyNumber = copyNumber;
            candidate.setReconstructedSamples(this.reencode(candidate));
            this.tape.addProgram(candidate);

            endOfLastProgram = candidate.endFrame;
        }
    }

    /**
     * Feed the whole tape to each decoder, and return the programs they find, without the clearly bad ones.
     *
     * @param onProgram called with each program found (even a bad one) and its waveform annotations.
     */
    private findCandidates(tapeDecoderFactories: (() => TapeDecoder)[],
                           onProgram: (program: Program, annotations: WaveformAnnotation[]) => void): Program[] {

        // All programs we detect.
        const candidates: Program[] = [];

        // Try each decoder, feeding it the whole tape.
        for (const tapeDecoderFactory of tapeDecoderFactories) {
            let startFrame = 0;

            while (true) {
                const tapeDecoder = tapeDecoderFactory();
                const annotations: WaveformAnnotation[] = [];
                const program = tapeDecoder.findNextProgram(startFrame, annotations);
                if (program === undefined) {
                    break;
                }
                onProgram(program, annotations);
                candidates.push(program);
                startFrame = Math.round(program.endFrame + this.tape.sampleRate*0.01);
            }
        }

        // Make a sorted list of start/end of candidates.
        const transitions: Transition[] = [];
        for (const candidate of candidates) {
            transitions.push(new Transition(candidate, true, candidate.startFrame));
            transitions.push(new Transition(candidate, false, candidate.endFrame));
        }
        transitions.sort((a, b) => a.frame - b.frame);

        // Go through them, keeping track of which candidates are active, and deleting
        // clearly bad candidates (those completely nested in others).
        candidates.splice(0, candidates.length);
        const activeCandidates: Program[] = [];
        for (const transition of transitions) {
            // See if this new one is nested in an active one.
            if (transition.isStart) {
                let keepCandidate = true;
                for (const candidate of activeCandidates) {
                    if (transition.candidate.isNestedIn(candidate, this.tape.sampleRate * 0.1)) {
                        keepCandidate = false;
                        break;
                    }
                }

                if (keepCandidate) {
                    activeCandidates.push(transition.candidate);
                    candidates.push(transition.candidate);
                }
            } else {
                const index = activeCandidates.indexOf(transition.candidate);
                if (index !== -1) {
                    activeCandidates.splice(index, 1);
                }
            }
        }

        // Delete what one decoder made of a program that another one read better, and very short programs, which are
        // mis-detects.
        return candidates.filter(candidate => !candidates.some(other => candidate.isMisreadOf(other)) &&
            candidate.endFrame - candidate.startFrame > this.tape.sampleRate / 10);
    }

    /**
     * Re-encodes a binary as clean audio.
     */
    private reencode(program: Program): Int16Array {
        const binary = program.binary;
        const speed = program.speed;

        if (speed.encoding === CassetteEncoding.FM) {
            return encodeLowSpeed(wrapLowSpeed(binary), this.tape.sampleRate, speed);
        } else {
            // Low-speed programs end in two 0x00, but high-speed programs
            // end in three 0x00. Add the additional 0x00 since we're
            // saving high-speed.
            // Note: I think that's true of Basic programs, but maybe not of other programs.
            let highSpeedBytes;
            if (binary.length >= 3 &&
                binary[binary.length - 1] === 0x00 &&
                binary[binary.length - 2] === 0x00 &&
                binary[binary.length - 3] !== 0x00) {

                highSpeedBytes = new Uint8Array(binary.length + 1);
                highSpeedBytes.set(binary);
                highSpeedBytes[highSpeedBytes.length - 1] = 0x00;
            } else {
                highSpeedBytes = binary;
            }

            return encodeHighSpeed(wrapHighSpeed(highSpeedBytes), this.tape.sampleRate);
        }
    }
}
