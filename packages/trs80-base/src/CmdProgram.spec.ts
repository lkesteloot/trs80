import {describe, expect, it} from "vitest";
import {CmdIsamDirectoryEntryChunk, CmdProgram, decodeCmdProgram} from "./CmdProgram.js";
import {disasmForTrs80Program} from "./Disasm.js";
import {decodeTrs80File} from "./Trs80FileDecoder.js";

/**
 * Decode a CMD program from bytes that must be valid.
 */
function decodeCmd(bytes: number[]): CmdProgram {
    const program = decodeCmdProgram(new Uint8Array(bytes));
    if (program === undefined) {
        throw new Error("not a CMD program");
    }
    return program;
}

/**
 * Make a small synthetic relocatable module: "ld a,0xFF", then "ld (nn),a" whose address word
 * is held out in a type 0x04 chunk, then "ret". The image is 3E FF 32 05 00 C9 at 0x0000.
 *
 * @param secondBlockAddress where the second load block starts (0x0005 when well-formed).
 * @param relocatedChunk the type 0x04 chunk, with its type and length bytes.
 */
function makeRelocatableModule(secondBlockAddress = 0x0005, relocatedChunk = [0x04, 0x03, 0x0F, 0x05, 0x00]): number[] {
    return [
        0x01, 0x05, 0x00, 0x00, 0x3E, 0xFF, 0x32,
        ... relocatedChunk,
        0x01, 0x03, secondBlockAddress & 0xFF, secondBlockAddress >> 8, 0xC9,
        0x02, 0x02, 0x00, 0x00,
    ];
}

describe("cmd program", () => {
    it("keeps the file offset and sector offset of an ISAM directory entry separate", () => {
        const chunk = new CmdIsamDirectoryEntryChunk(0x1234, new Uint8Array([0x07, 0x00, 0x50, 0x03, 0x00, 0x80]));
        expect(chunk.offset).to.equal(0x1234);
        expect(chunk.sectorOffset).to.equal(0x80);
        expect(chunk.sectorNumber).to.equal(3);
        expect(chunk.transferAddress).to.equal(0x5000);
    });
    it("isn't guessed for a text file that starts with a line feed", () => {
        // The 0x0A reads as an "end of ISAM directory" chunk holding the first line, and the decoder stops at the
        // next byte, which no chunk type has, but nothing loads.
        const text = new TextEncoder().encode("\n(Internal notes for developers.)\n\nTo add a dependency:\n");
        expect(decodeCmdProgram(text)?.isProbablyCmdProgram()).to.equal(false);
        expect(decodeTrs80File(text, {filename: "NOTES"}).className).to.not.equal("CmdProgram");
    });

    it("has no entry point without a transfer address chunk", () => {
        // A load block of two bytes at 0x5000.
        const loadBlock = [0x01, 0x04, 0x00, 0x50, 0xC9, 0x00];
        const noTransfer = decodeCmdProgram(new Uint8Array(loadBlock));
        expect(noTransfer?.error).to.be.undefined;
        expect(noTransfer?.entryPointAddress).to.be.undefined;

        const withTransfer = decodeCmdProgram(new Uint8Array([...loadBlock, 0x02, 0x02, 0x00, 0x50]));
        expect(withTransfer?.entryPointAddress).to.equal(0x5000);
    });
    it("loads past an end-of-file chunk that whole records follow", () => {
        const comment = [0x03, 0x05, 0x5A, 0x4F, 0x52, 0x52, 0x4F];
        const program = decodeCmd([...comment, 0x01, 0x04, 0x00, 0x50, 0xC9, 0x00, 0x02, 0x02, 0x00, 0x50]);
        expect(program.error).to.be.undefined;
        expect(program.chunks.map(chunk => chunk.type)).to.eql([0x03, 0x01, 0x02]);
        expect(program.entryPointAddress).to.equal(0x5000);
    });
    it("stops at an end-of-file chunk that only junk follows", () => {
        const program = decodeCmd([0x01, 0x04, 0x00, 0x50, 0xC9, 0x00, 0x03, 0x02, 0xE5, 0xE5, 0xE5]);
        expect(program.error).to.be.undefined;
        expect(program.chunks.map(chunk => chunk.type)).to.eql([0x01, 0x03]);
        expect(program.entryPointAddress).to.be.undefined;
    });
    it("stops at an end-of-file chunk that only a transfer address follows", () => {
        const program = decodeCmd([0x01, 0x04, 0x00, 0x50, 0xC9, 0x00, 0x03, 0x01, 0x00, 0x02, 0x02, 0x07, 0x02]);
        expect(program.error).to.be.undefined;
        expect(program.chunks.map(chunk => chunk.type)).to.eql([0x01, 0x03]);
        expect(program.entryPointAddress).to.be.undefined;
    });
    it("takes a transfer chunk whose length runs past the end of the file", () => {
        // Length 0x00 means 256, but only the address follows.
        const program = decodeCmd([0x01, 0x04, 0x00, 0x50, 0xC9, 0x00, 0x02, 0x00, 0x00, 0x50]);
        expect(program.error).to.be.undefined;
        expect(program.entryPointAddress).to.equal(0x5000);
    });
    it("still reports a transfer chunk cut off inside its address", () => {
        const program = decodeCmd([0x01, 0x04, 0x00, 0x50, 0xC9, 0x00, 0x02, 0x02, 0x00]);
        expect(program.error).to.equal("File is truncated");
    });
    it("takes the transfer address from the first two bytes of a longer chunk", () => {
        const program = decodeCmd([0x01, 0x04, 0x00, 0x50, 0xC9, 0x00, 0x02, 0x03, 0x01, 0x50, 0xE5]);
        expect(program.entryPointAddress).to.equal(0x5001);
    });
    it("reassembles a Tandy relocatable module", () => {
        const image = decodeCmd(makeRelocatableModule()).getRelocatableImage(0x0000);
        expect(image?.address).to.equal(0x0000);
        expect(image?.entryPointAddress).to.equal(0x0000);
        expect(Array.from(image?.data ?? [])).to.eql([0x3E, 0xFF, 0x32, 0x05, 0x00, 0xC9]);
    });
    it("relocates a Tandy relocatable module", () => {
        const image = decodeCmd(makeRelocatableModule()).getRelocatableImage(0x5200);
        expect(image?.address).to.equal(0x5200);
        expect(image?.entryPointAddress).to.equal(0x5200);
        // Only the held-out word moves.
        expect(Array.from(image?.data ?? [])).to.eql([0x3E, 0xFF, 0x32, 0x05, 0x52, 0xC9]);
    });
    it("isn't relocatable if the load blocks don't chain", () => {
        expect(decodeCmd(makeRelocatableModule(0x0003)).getRelocatableImage()).to.be.undefined;
    });
    it("isn't relocatable if the type 4 chunk doesn't start with 0x0F", () => {
        const program = decodeCmd(makeRelocatableModule(0x0005, [0x04, 0x03, 0x0E, 0x05, 0x00]));
        expect(program.getRelocatableImage()).to.be.undefined;
    });
    it("isn't relocatable if the type 4 chunk isn't three bytes long", () => {
        const program = decodeCmd(makeRelocatableModule(0x0005, [0x04, 0x04, 0x0F, 0x05, 0x00, 0x00]));
        expect(program.getRelocatableImage()).to.be.undefined;
    });
    it("isn't relocatable if there's an ISAM directory entry", () => {
        const isamEntry = [0x08, 0x06, 0x01, 0x00, 0x00, 0x03, 0x00, 0x80];
        const program = decodeCmd([...isamEntry, ...makeRelocatableModule()]);
        expect(program.getRelocatableImage()).to.be.undefined;
    });
    it("isn't relocatable without a type 4 chunk", () => {
        const program = decodeCmd([0x01, 0x04, 0x00, 0x50, 0xC9, 0x00, 0x02, 0x02, 0x00, 0x50]);
        expect(program.getRelocatableImage()).to.be.undefined;
    });
    it("disassembles a relocatable module with its words in place", () => {
        const disasm = disasmForTrs80Program(decodeCmd(makeRelocatableModule()));
        const instructions = disasm.disassemble();
        const instruction = instructions.find(i => i.address === 0x8002);
        expect(instruction).to.not.be.undefined;
        expect(Array.from(instruction?.bin ?? [])).to.eql([0x32, 0x05, 0x80]);
    });
});
