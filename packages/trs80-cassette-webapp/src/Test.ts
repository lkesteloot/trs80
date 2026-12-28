import {assertNever} from "z80-base";
import {CassetteSpeed} from "trs80-base";
import {
    HighSpeedTapeDecoder,
    LowSpeedTapeDecoder,
    Program,
    PulseResultType,
    Tape,
    WaveformAnnotation,
} from "trs80-cassette";


export enum TestType {
    // Expect a pulse half-way through the WAV file.
    LOW_SPEED_PULSE,
    // Expect no pulse half-way through the WAV file.
    LOW_SPEED_NO_PULSE,
    // Expect a sequence of header (zero) bits to be proofed. This is different than reading a bunch of zero bits.
    LOW_SPEED_PROOF,
    // Expect a few bits of zeros, then the sync byte, then more bits of data. The "bin" field is the bits
    // after the sync byte (e.g., D3 for a Basic program).
    LOW_SPEED_SYNC,
    // Expect a sequence of bits (in "bin" or "binUrl"). First sample of WAV is previous bit's clock pulse.
    LOW_SPEED_BITS,
    // Expect a sequence of bits (in "bin" or "binUrl"). Start and end WAV file part-way through pulses.
    HIGH_SPEED_BITS,
}

const STRING_TO_TEST_TYPE: {[key: string]: TestType} = {
    "low-speed-pulse": TestType.LOW_SPEED_PULSE,
    "low-speed-no-pulse": TestType.LOW_SPEED_NO_PULSE,
    "low-speed-proof": TestType.LOW_SPEED_PROOF,
    "low-speed-sync": TestType.LOW_SPEED_SYNC,
    "low-speed-bits": TestType.LOW_SPEED_BITS,
    "high-speed-bits": TestType.HIGH_SPEED_BITS,
};

/**
 * Individual test to run.
 */
export class Test {
    public readonly name: string;
    public readonly wavUrl: string;
    public readonly type: TestType;
    // If type == BITS, then exactly one of these must be set.
    // Sequence of "0" or "1" characters. Spaces are ignored.
    public readonly bin: string | undefined;
    public readonly binUrl: string | undefined;

    constructor(jsonTest: any) {
        this.name = jsonTest.name;
        this.wavUrl = jsonTest.wavUrl;
        this.type = STRING_TO_TEST_TYPE[jsonTest.type as string];
        this.bin = jsonTest.bin as string;
        this.binUrl = jsonTest.binUrl as string;
    }

    public isHighSpeed(): boolean {
        return this.type === TestType.HIGH_SPEED_BITS;
    }
}

/**
 * Batch of tests from a file.
 */
export class TestFile {
    public readonly name: string | undefined;
    public readonly url: string;
    public readonly tests: Test[] = [];
    public readonly includes: string[] = [];

    constructor(url: string, json: any) {
        this.url = url;
        this.name = json.name;

        const jsonTests = json.tests as any[];
        if (jsonTests === undefined) {
            throw new Error("file does not have top-level \"tests\" key");
        }

        for (const jsonTest of jsonTests) {
            if (typeof jsonTest === "string") {
                this.includes.push(jsonTest);
            } else {
                this.tests.push(new Test(jsonTest));
            }
        }
    }
}

/**
 * What came of running a test, with what's needed to show it on the page.
 */
export interface TestResult {
    readonly pass: boolean;
    /** What the decoder says about its decisions, or why the test failed. */
    readonly explanations: string[];
    /** If the test failed because of the wrong bits, the bits. */
    readonly wrongBits?: {readonly expected: string, readonly actual: string};
    readonly waveformAnnotations: WaveformAnnotation[];
    /** The program that was decoded, if the test decodes one. */
    readonly program?: Program;
}

/**
 * Run a test on the tape made from its WAV file. This doesn't use the page, so that the tests can also run
 * from the command line (see Test.spec.ts).
 */
export function runTest(test: Test, tape: Tape): TestResult {
    switch (test.type) {
        case TestType.LOW_SPEED_PULSE:
        case TestType.LOW_SPEED_NO_PULSE: {
            const decoder = new LowSpeedTapeDecoder(tape, CassetteSpeed.LOW);
            const middleFrame = Math.round(tape.originalSamples.samplesList[0].length / 2);
            const pulse = decoder.isPulseAt(middleFrame, LowSpeedTapeDecoder.DEFAULT_THRESHOLD, false, true);
            return {
                pass: (pulse.resultType === PulseResultType.PULSE) === (test.type === TestType.LOW_SPEED_PULSE),
                explanations: pulse.explanation === "" ? [] : [pulse.explanation],
                waveformAnnotations: pulse.waveformAnnotations,
            };
        }

        case TestType.LOW_SPEED_PROOF: {
            const decoder = new LowSpeedTapeDecoder(tape, CassetteSpeed.LOW);
            const pulse = decoder.findPulse(0, LowSpeedTapeDecoder.DEFAULT_THRESHOLD);
            if (pulse === undefined) {
                return makeEndOfTapeResult();
            }
            const waveformAnnotations: WaveformAnnotation[] = [];
            const pass = decoder.proofPulseDistance(pulse.frame, waveformAnnotations);
            return {pass, explanations: pass ? [] : ["Proof failed"], waveformAnnotations};
        }

        case TestType.LOW_SPEED_SYNC: {
            const decoder = new LowSpeedTapeDecoder(tape, CassetteSpeed.LOW);
            const pulse = decoder.findPulse(0, LowSpeedTapeDecoder.DEFAULT_THRESHOLD);
            if (pulse === undefined) {
                return makeEndOfTapeResult();
            }
            // Don't bother proofing.
            const waveformAnnotations: WaveformAnnotation[] = [];
            const program = decoder.loadData(pulse.frame, waveformAnnotations);
            const actualBits = Array.from(program.binary).map(b => b.toString(2).padStart(8, "0")).join("");
            return {...compareBits(test, actualBits), explanations: [], waveformAnnotations, program};
        }

        case TestType.LOW_SPEED_BITS:
        case TestType.HIGH_SPEED_BITS: {
            const decoder = test.type === TestType.LOW_SPEED_BITS
                ? new LowSpeedTapeDecoder(tape, CassetteSpeed.LOW)
                : new HighSpeedTapeDecoder(tape);
            const [actualBits, waveformAnnotations, explanations] = decoder.readBits(0);
            return {...compareBits(test, actualBits), explanations, waveformAnnotations};
        }

        default:
            return assertNever(test.type);
    }
}

/**
 * The result of a test whose tape has no pulse to start from.
 */
function makeEndOfTapeResult(): TestResult {
    return {pass: false, explanations: ["Ran off the end of the tape"], waveformAnnotations: []};
}

/**
 * Compare the bits that were read to those that the test expects.
 */
function compareBits(test: Test, actual: string): Pick<TestResult, "pass" | "wrongBits"> {
    if (test.bin === undefined) {
        // We don't yet support binUrl.
        throw new Error("must define bin for bits test");
    }
    const expected = test.bin.replace(/ /g, "");
    return actual === expected ? {pass: true} : {pass: false, wrongBits: {expected, actual}};
}
