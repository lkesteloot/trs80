import {concatByteArrays} from "teamten-ts-utils";
import {describe, expect, it} from "vitest";
import {Cassette} from "./Cassette.js";
import {decodeTrs80File} from "./Trs80FileDecoder.js";

/**
 * A low-speed CAS file holding the BASIC program "10 PRINT".
 */
function makeLowSpeedCas(): Uint8Array {
    const header = new Array(256).fill(0x00);
    const sync = [0xA5];
    // Tape header and name, then one line (next-line address, line number, PRINT), then the end.
    const program = [0xD3, 0xD3, 0xD3, 0x41, 0xF0, 0x42, 0x0A, 0x00, 0xB2, 0x00, 0x00, 0x00];
    return new Uint8Array([...header, ...sync, ...program]);
}

/**
 * A low-speed CAS file holding the program, after a header and sync byte.
 */
function makeCas(program: number[]): Uint8Array {
    return new Uint8Array([...new Array(256).fill(0x00), 0xA5, ...program]);
}

/** The bytes of ASCII text. */
function bytes(text: string): number[] {
    return [...text].map(c => c.charCodeAt(0));
}

/**
 * Shift the bits of the binary right, as if the recording had started that many bits early.
 */
function shiftRight(binary: Uint8Array, bitCount: number): Uint8Array {
    const result = new Uint8Array(binary.length + 1);
    for (let i = 0; i < binary.length; i++) {
        result[i] |= binary[i] >> bitCount;
        result[i + 1] |= (binary[i] << (8 - bitCount)) & 0xFF;
    }
    return result;
}

/**
 * Decode the binary as a CAS file, which must be a cassette.
 */
function decodeCas(binary: Uint8Array): Cassette {
    const file = decodeTrs80File(binary, {filename: "test.cas"});
    if (!(file instanceof Cassette)) {
        throw new Error("didn't decode a cassette, got " + file.className);
    }
    return file;
}

describe("cassette", () => {
    it("decodes a low-speed file", () => {
        const cassette = decodeCas(makeLowSpeedCas());
        expect(cassette.files.length).to.equal(1);
        expect(cassette.files[0].file.className).to.equal("BasicProgram");
        expect(cassette.files[0].file.error).to.be.undefined;
    });
    it("decodes a low-speed file that isn't byte-aligned", () => {
        // This used to throw.
        const aligned = decodeCas(makeLowSpeedCas());
        for (let bitCount = 1; bitCount < 8; bitCount++) {
            const cassette = decodeCas(shiftRight(makeLowSpeedCas(), bitCount));
            expect(cassette.files.length).to.equal(1);
            expect(cassette.files[0].file.className).to.equal("BasicProgram");
            expect(Array.from(cassette.files[0].binary.subarray(0, 12)))
                .to.eql(Array.from(aligned.files[0].binary));
        }
    });

    it("ends a file that isn't the last one before the next file's header", () => {
        const basic = makeLowSpeedCas();
        // A one-block system program named P: LD A,1 and RET at 0x5200.
        const system = makeCas([0x55, ...bytes("P     "), 0x3C, 0x03, 0x00, 0x52, 0x3E, 0x01, 0xC9, 0x5A,
            0x78, 0x00, 0x52]);
        // An EDTASM file named TEST with one line, numbered 00010.
        const edtasm = makeCas([0xD3, ...bytes("TEST  "), 0xB0, 0xB0, 0xB0, 0xB1, 0xB0, ...bytes(" \tEND\r"), 0x1A]);

        const files = decodeCas(new Uint8Array([...basic, ...system, ...edtasm, ...basic, ...basic])).files;
        expect(files.map(file => file.file.className)).to.eql(
            ["BasicProgram", "SystemProgram", "EdtasmFile", "BasicProgram", "BasicProgram"]);
        expect(files.map(file => file.binary.length)).to.eql([12, 18, 19, 12, 12]);
        expect(files.map(file => file.file.error)).to.eql(new Array(5).fill(undefined));
        expect(Array.from(files[0].binary)).to.eql(Array.from(files[4].binary));
        expect(files.map(file => file.file.getTapeName())).to.eql(["A", "P", "TEST", "A", "A"]);
    });

    it("gives its files' warnings, numbering the files if there are several", () => {
        // A one-block system program whose checksum should be 0x5A.
        const system = (checksum: number) => makeCas([0x55, ...bytes("P     "), 0x3C, 0x03, 0x00, 0x52, 0x3E, 0x01,
            0xC9, checksum, 0x78, 0x00, 0x52]);
        const warning = (...parts: Uint8Array[]) => decodeCas(concatByteArrays(parts)).getWarning();
        expect(warning(system(0x5A))).to.be.undefined;
        expect(warning(system(0x5B))).to.equal("bad checksum in 1 of 1 block");
        expect(warning(system(0x5B), makeLowSpeedCas(), system(0x5A), system(0x00))).to.equal(
            "file 1: bad checksum in 1 of 1 block; file 4: bad checksum in 1 of 1 block");
    });

    it("leaves a file with no end marker as it is, up to the next file", () => {
        const data = [1, 2, 3, 4, 5, 6, 7, 8];
        const files = decodeCas(new Uint8Array([...makeCas(data), ...makeLowSpeedCas()])).files;
        expect(files.map(file => file.file.className)).to.eql(["RawBinaryFile", "BasicProgram"]);
        expect(files[0].binary.length).to.equal(data.length + 257);
    });
});
