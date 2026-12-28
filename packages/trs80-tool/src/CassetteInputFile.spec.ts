import fs from "fs";
import os from "os";
import path from "path";
import {Cassette, CassetteSpeed, decodeTrs80File} from "trs80-base";
import {binaryAsCasFile, casAsAudio, concatAudio, writeWavFile} from "trs80-cassette";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {setColorLevel} from "./colors.js";
import {convert} from "./convert.js";
import {dirListingLines} from "./dir.js";
import {extract} from "./extract.js";
import {info, infoJsonInfiles} from "./info.js";
import {CasInputFile, expandFile} from "./InputFile.js";
import {fileToJson} from "./json.js";

/**
 * A low-speed CAS file.
 *
 * @param program the bytes of its only program, as they are after the sync byte.
 */
function makeCas(program: number[]): Uint8Array {
    return new Uint8Array([...new Array(256).fill(0x00), 0xA5, ...program]);
}

/**
 * A system program named P with one block, which holds a RET at 0x5200.
 *
 * @param checksum the block's checksum, which should be 0x1B.
 */
function systemProgram(checksum: number): number[] {
    return [0x55, 0x50, 0x20, 0x20, 0x20, 0x20, 0x20, 0x3C, 0x01, 0x00, 0x52, 0xC9, checksum, 0x78, 0x00, 0x52];
}

/**
 * The input file for the only program on a low-speed cassette.
 *
 * @param program the bytes of the program, as they are after the sync byte.
 */
function casInputFile(program: number[]): CasInputFile {
    const cassette = decodeTrs80File(makeCas(program), {filename: "test.cas"});
    if (!(cassette instanceof Cassette) || cassette.files.length !== 1) {
        throw new Error("Not a cassette with one file");
    }
    return new CasInputFile("T1", cassette.files[0]);
}

/**
 * The BASIC program "10 PRINT" on a cassette.
 *
 * @param name the byte that holds its name.
 */
function basicInputFile(name: number): CasInputFile {
    return casInputFile([0xD3, 0xD3, 0xD3, name, 0xF0, 0x42, 0x0A, 0x00, 0xB2, 0x00, 0x00, 0x00]);
}

describe("a file on a cassette", () => {
    it("is listed with a BASIC program's one-character name", () => {
        const inFile = basicInputFile(0x41);
        expect(inFile.getDirExtras()).to.eql(["500 baud", "name A"]);
        expect(inFile.getJsonContainer()).to.eql({cassette: {baud: 500, name: "A", linkedLines: 1, linksComplete: true}});
    });

    it("is listed with a system program's name, without its padding", () => {
        const inFile = casInputFile(systemProgram(0x1B));
        expect(inFile.getDirExtras()).to.eql(["500 baud", "name P"]);
        expect(inFile.getJsonContainer()).to.eql({cassette: {baud: 500, name: "P", blocks: 1, badChecksums: 0}});
    });

    it("is listed without a name if it has none, or one that can't be printed", () => {
        expect(casInputFile([1, 2, 3, 4, 5, 6, 7, 8]).getDirExtras()).to.eql(["500 baud"]);
        expect(casInputFile([1, 2, 3, 4, 5, 6, 7, 8]).getJsonContainer()).to.eql({cassette: {baud: 500}});
        for (const inFile of [basicInputFile(0x00), basicInputFile(0x20)]) {
            expect(inFile.getDirExtras()).to.eql(["500 baud"]);
            expect(inFile.getJsonContainer()).to.eql({cassette: {baud: 500, linkedLines: 1, linksComplete: true}});
        }
    });
});

describe("a system program with a bad checksum", () => {
    const WARNING = "bad checksum in 1 of 1 block";
    let dir = "";
    let goodPathname = "";
    let badPathname = "";

    beforeEach(() => {
        setColorLevel("off");
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-system-"));
        goodPathname = path.join(dir, "good.cas");
        badPathname = path.join(dir, "bad.cas");
        fs.writeFileSync(goodPathname, makeCas(systemProgram(0x1B)));
        fs.writeFileSync(badPathname, makeCas(systemProgram(0x1C)));
    });

    afterEach(() => {
        fs.rmSync(dir, {recursive: true, force: true});
    });

    /**
     * Run a command and return what it printed.
     */
    async function output(command: () => void | Promise<void>): Promise<string> {
        const spy = vi.spyOn(console, "log").mockImplementation(() => {});
        try {
            await command();
            return spy.mock.calls.map(call => call.join(" ")).join("\n");
        } finally {
            spy.mockRestore();
        }
    }

    it("is marked in dir and its JSON", () => {
        const good = casInputFile(systemProgram(0x1B));
        expect(dirListingLines([good])[0]).to.not.include("checksum");
        expect(fileToJson(good, undefined).warning).to.be.undefined;

        const bad = casInputFile(systemProgram(0x1C));
        expect(dirListingLines([bad])[0]).to.include("name P " + WARNING);
        const json = fileToJson(bad, undefined);
        expect(json.error).to.be.undefined;
        expect(json.warning).to.equal(WARNING);
        expect(json.cassette).to.eql({baud: 500, name: "P", blocks: 1, badChecksums: 1});
    });

    it("is marked in info and its JSON", async () => {
        expect(await output(() => info([goodPathname], false, false, false))).to.not.include("checksum");
        expect(await output(() => info([badPathname], false, false, false))).to.include("(" + WARNING + ")");
        const [good, bad] = infoJsonInfiles([goodPathname, badPathname], false);
        expect(good.warnings).to.eql([]);
        expect(bad.error).to.be.undefined;
        expect(bad.warnings).to.eql([WARNING]);
    });

    it("is extracted with a warning", async () => {
        const run = (pathname: string) => output(() =>
            extract(pathname, dir, [], false, false, false, undefined, false, false));
        expect(await run(goodPathname)).to.not.include("checksum");
        expect(await run(badPathname)).to.include("(16 bytes, " + WARNING + ")");
    });

    it("is converted with a warning, from a CAS or WAV file", async () => {
        const run = (input: string, extension: string) => output(() =>
            convert([input], path.join(dir, "out" + extension), undefined, undefined, false, false, false));
        expect(await run(goodPathname, ".cmd")).to.not.include("Warning");
        expect(await run(badPathname, ".cmd")).to.include("Warning: T1.3BN: " + WARNING);
        expect(fs.existsSync(path.join(dir, "out.cmd"))).to.equal(true);

        await run(badPathname, ".wav");
        const wavPathname = path.join(dir, "out.wav");
        expect(await run(wavPathname, ".cmd")).to.include("Warning: T1-C1.3BN: " + WARNING);
        expect(await output(() => info([wavPathname], false, false, false))).to.include("(T1-C1: " + WARNING + ")");
        expect(infoJsonInfiles([wavPathname], false)[0].warnings).to.eql(["T1-C1: " + WARNING]);
    });
});

describe("a file on a WAV file", () => {
    const RATE = 22050;
    let dir = "";
    let pathname = "";

    beforeEach(() => {
        setColorLevel("off");
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-wav-"));
        pathname = path.join(dir, "tape.wav");
    });

    afterEach(() => {
        fs.rmSync(dir, {recursive: true, force: true});
    });

    /**
     * The audio of a system program of 200 bytes, long enough not to be taken for noise at high speed.
     */
    function makeAudio(speed: CassetteSpeed): Int16Array {
        const data = new Array<number>(200).fill(0x01);
        const program = new Uint8Array([0x55, 0x50, 0x20, 0x20, 0x20, 0x20, 0x20,
            0x3C, data.length, 0x00, 0x52, ...data, (0x52 + data.length) & 0xFF, 0x78, 0x00, 0x52]);
        return casAsAudio(binaryAsCasFile(program, speed), speed, RATE);
    }

    for (const speed of [CassetteSpeed.LOW, CassetteSpeed.HIGH]) {
        it("says where its recording is at " + speed.nominalBaud + " baud", () => {
            const audio = makeAudio(speed);
            const silence = new Int16Array(2*RATE);
            fs.writeFileSync(pathname, writeWavFile(concatAudio([silence, audio, silence, audio, silence]), RATE));

            const files = expandFile(pathname, false, false).map(inFile => fileToJson(inFile, undefined));
            expect(files.length).to.equal(2);
            files.forEach((file, index) => {
                // The audio has half a second of silence of its own at each end. The low-speed decoder looks for
                // the leader in steps of 50 bits, a tenth of a second.
                const audioStart = silence.length + index*(audio.length + silence.length);
                expect(file.cassette?.startFrame).to.be.closeTo(audioStart + RATE/2, RATE/10);
                expect(file.cassette?.endFrame).to.be.closeTo(audioStart + audio.length - RATE/2, RATE/100);
                expect(file.cassette?.badBits).to.equal(0);
                expect(file.warning).to.be.undefined;
            });
            const [json] = infoJsonInfiles([pathname], false);
            expect(json.cassette).to.eql({fileCount: 2, sampleRate: RATE});
        });
    }

    it("warns about bits that couldn't be read", () => {
        // Make the sound faint for ten bits near the end: too loud for silence, and too quiet for pulses.
        const audio = makeAudio(CassetteSpeed.LOW);
        const faintStart = Math.round(audio.length*0.9);
        for (let i = faintStart; i < faintStart + RATE/50; i++) {
            audio[i] *= 0.19;
        }
        const silence = new Int16Array(RATE);
        fs.writeFileSync(pathname, writeWavFile(concatAudio([silence, audio, silence]), RATE));

        const [inFile] = expandFile(pathname, false, false);
        const json = fileToJson(inFile, undefined);
        const badBits = json.cassette?.badBits;
        expect(badBits).to.be.greaterThan(0);
        expect(json.warning).to.include(badBits + " bad bit");
        expect(dirListingLines([inFile])[0]).to.include(badBits + " bad bit");
        expect(infoJsonInfiles([pathname], false)[0].warnings[0]).to.include("T1-C1: ").and.to.include(badBits + " bad bit");
    });

    it("says where the bits that couldn't be read are", () => {
        // The same faint stretch: a fiftieth of a second, which is ten bits at 500 baud, so at most three bytes.
        const audio = makeAudio(CassetteSpeed.LOW);
        const faintStart = Math.round(audio.length*0.9);
        const faintLength = RATE/50;
        for (let i = faintStart; i < faintStart + faintLength; i++) {
            audio[i] *= 0.19;
        }
        const silence = new Int16Array(RATE);
        fs.writeFileSync(pathname, writeWavFile(concatAudio([silence, audio, silence]), RATE));

        const [inFile] = expandFile(pathname, false, false);
        const cassette = fileToJson(inFile, undefined).cassette;
        const positions = cassette?.badBitPositions ?? [];
        expect(positions.length).to.equal(cassette?.badBits).and.to.be.greaterThan(0);

        // Every bit is in the faint stretch, give or take a bit, and they are in tape order. The encoder writes
        // each bit in a whole number of frames.
        const bitFrames = Math.round(RATE/500);
        const faintFrame = silence.length + faintStart;
        let previousFrame = -1;
        for (const position of positions) {
            expect(position.frame).to.be.greaterThan(previousFrame);
            expect(position.frame).to.be.greaterThan(faintFrame - bitFrames).and.to.be.lessThan(faintFrame + faintLength + bitFrames);
            previousFrame = position.frame;
        }

        // The audio is half a second of silence, 255 leader bytes and the sync byte, then the file, eight bits
        // a byte, so the offset of each bit's byte follows from its frame.
        const fileFrame = silence.length + RATE/2 + 256*8*bitFrames;
        for (const position of positions) {
            expect(position.offset).to.equal(Math.floor((position.frame - fileFrame)/(8*bitFrames)));
        }
        const offsets = new Set(positions.map(position => position.offset));
        expect(offsets.size).to.be.lessThanOrEqual(3);
    });

    it("gives no positions when every bit was read", () => {
        const silence = new Int16Array(RATE);
        fs.writeFileSync(pathname, writeWavFile(concatAudio([silence, makeAudio(CassetteSpeed.LOW), silence]), RATE));
        const [inFile] = expandFile(pathname, false, false);
        expect(fileToJson(inFile, undefined).cassette).not.to.have.property("badBitPositions");
    });
});

describe("a BASIC program written to a cassette", () => {
    let dir = "";

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-name-"));
        vi.spyOn(console, "log").mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
        fs.rmSync(dir, {recursive: true, force: true});
    });

    /**
     * Convert the inputs to one tape, and return the names of the programs on it.
     */
    function convertedNames(inputs: string[], output: string): (string | undefined)[] {
        const outPathname = path.join(dir, output);
        convert(inputs, outPathname, undefined, undefined, false, false, false);
        return expandFile(outPathname, false, false).map(inFile => inFile.trs80File.getTapeName());
    }

    it("is named after its file, alone or with others", () => {
        const [menu, second, symbols] = ["menu.bas", "_2nd.bas", "--.bas"].map(name => {
            const pathname = path.join(dir, name);
            fs.writeFileSync(pathname, "10 PRINT\n");
            return pathname;
        });
        expect(convertedNames([menu], "one.cas")).to.eql(["M"]);
        expect(convertedNames([menu], "one.wav")).to.eql(["M"]);
        expect(convertedNames([menu, second, symbols], "all.cas")).to.eql(["M", "2", "A"]);
    });

    it("keeps the name it had if it came from one", () => {
        const program = [0xD3, 0xD3, 0xD3, 0x51, 0xF0, 0x42, 0x0A, 0x00, 0xB2, 0x00, 0x00, 0x00];
        const pathname = path.join(dir, "menu.cas");
        fs.writeFileSync(pathname, makeCas(program));
        expect(convertedNames([pathname], "one.wav")).to.eql(["Q"]);
        expect(convertedNames([pathname, pathname], "two.cas")).to.eql(["Q", "Q"]);
    });
});
