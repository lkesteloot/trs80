import {describe, expect, it} from "vitest";
import {decodeZeusFile, isZeusSource, ZEUS_MNEMONICS, ZEUS_OPERANDS, ZeusFile} from "./ZeusFile.js";
import {decodeTrs80File, getTrs80FileExtension} from "./Trs80FileDecoder.js";

/** The bytes of ASCII text. */
function bytes(text: string): number[] {
    return [...text].map(c => c.charCodeAt(0));
}

/** The token for a mnemonic or pseudo-op. */
function op(name: string): number {
    const index = ZEUS_MNEMONICS.indexOf(name);
    expect(index).to.be.at.least(0);
    return 0x80 + index;
}

/** The token for a register, condition or other operand word. */
function reg(name: string): number {
    const index = ZEUS_OPERANDS.indexOf(name);
    expect(index).to.be.at.least(0);
    return 0x80 + index;
}

/**
 * A Zeus record: the length, the header (its low three bits the number of object bytes), the object
 * bytes, the text and the 0Dh.
 */
function record(header: number, object: number[], text: (number | string)[]): number[] {
    const textBytes = text.flatMap(t => typeof t === "string" ? bytes(t) : [t]);
    const body = [header, ...object, ...textBytes, 0x0D];
    return [body.length + 1, ...body];
}

// The first records of real files, as Zeus saved them.
// Z80E/ASM on the Zeus disk (1983): "Z80E NOP" and "LD BC,WORD".
const Z80E_START = [
    0x0A, 0x01, 0x00, 0x5A, 0x38, 0x30, 0x45, 0x09, 0x80, 0x0D,
    0x0F, 0x33, 0x01, 0x00, 0x00, 0x09, 0xC0, 0x09, 0x88, 0x2C, 0x57, 0x4F, 0x52, 0x44, 0x0D,
];
// CAPMEM/ASM on the CP-500 DOS500 disk: a label, a comment, and spaces between fields in the second line.
const CAPMEM_START = [
    ...bytes("("), 0x00, 0x09, 0xC6, 0x09, ...bytes("0EFFFH          ;ENDERECO DE CARGA\r"),
    ...bytes("-"), 0x73, 0xCD, 0xC9, 0x01, ...bytes("INICIO\t"), 0xB7, ...bytes("\t1C9H            ;CLS          \r"),
];

describe("Zeus source", () => {
    it("spells out the keywords of real files", () => {
        const file = decodeZeusFile(new Uint8Array(Z80E_START));
        expect(file).to.be.instanceOf(ZeusFile);
        expect(file?.asSourceLines()).to.eql(["Z80E\tNOP", "\tLD\tBC,WORD"]);
        expect([...file!.lines[1].objectCode]).to.eql([0x01, 0x00, 0x00]);

        const capmem = decodeZeusFile(new Uint8Array(CAPMEM_START));
        expect(capmem?.asAscii()).to.equal(
            "\tORG\t0EFFFH          ;ENDERECO DE CARGA\n" +
            "INICIO\tCALL\t1C9H            ;CLS          \n");
    });

    it("reads the first keyword as a mnemonic and the rest as operands", () => {
        // 80h is NOP as a mnemonic and B as an operand.
        const file = decodeZeusFile(new Uint8Array([
            ...record(0x01, [0x78], ["\t", op("LD"), "\t", reg("A"), ",", reg("B")]),
            ...record(0x01, [0x00], ["\t", op("NOP")]),
        ]));
        expect(file?.asSourceLines()).to.eql(["\tLD\tA,B", "\tNOP"]);
    });

    it("keeps the sign and offset after (IX and (IY", () => {
        const file = decodeZeusFile(new Uint8Array([
            ...record(0x13, [0xDD, 0x34, 0x00], ["\t", op("INC"), "\t", reg("(IX"), "-OSET)"]),
            ...record(0x2C, [0xFD, 0x36, 0x00, 0x00], ["\t", op("LD"), "\t", reg("(IY"), "+OSET),BYTE"]),
        ]));
        expect(file?.asSourceLines()).to.eql(["\tINC\t(IX-OSET)", "\tLD\t(IY+OSET),BYTE"]);
    });

    it("keeps strings, comments and comment-only lines as typed", () => {
        const file = decodeZeusFile(new Uint8Array([
            ...record(0x00, [], [";Equates for Model 4"]),
            ...record(0x40, [], ["@IPL\t", op("EQU"), "\t0\t;REBOOT"]),
            ...record(0x51, [0x2A], ["MSG\t", op("DEFM"), "\t'*** Hi ***',0DH"]),
            ...record(0x00, [], ["\t", op("TITL"), "\t'No closing quote"]),
        ]));
        expect(file?.asSourceLines()).to.eql([
            ";Equates for Model 4",
            "@IPL\tEQU\t0\t;REBOOT",
            "MSG\tDEFM\t'*** Hi ***',0DH",
            "\tTITL\t'No closing quote",
        ]);
    });

    it("knows the pseudo-ops of the later versions", () => {
        const file = decodeZeusFile(new Uint8Array(record(0x00, [], ["\t", op("MESP"), "\t'Done"])));
        expect(file?.asSourceLines()).to.eql(["\tMESP\t'Done"]);
        expect(ZEUS_MNEMONICS).to.have.length(94);
        expect(ZEUS_OPERANDS).to.have.length(40);
    });

    it("allows 00h padding after the last record, and nothing else in a file of any length", () => {
        const padded = decodeZeusFile(new Uint8Array([...Z80E_START, 0, 0, 0, 0]));
        expect(padded?.lines).to.have.length(2);
        expect(padded?.annotations.at(-1)?.text).to.equal("Padding");
        expect(isZeusSource(new Uint8Array([...Z80E_START, 0, 0, 0x41, 0]))).to.be.false;
        expect(isZeusSource(new Uint8Array([...Z80E_START, 0x1A]))).to.be.false;
    });

    it("allows leftover data in the last sector of a file of whole sectors", () => {
        // Part of a symbol table: each entry is a length, a name, and an address.
        const leftover = [...bytes("AR2r\x07READDAY"), 0xB1, 0x70, 0x05, ...bytes("START"), 0x00, 0x70];
        const source = [...Z80E_START, ...record(0x00, [], ["\t", op("END"), "\tZ80E"])];
        /** The source, then the leftover data over and over up to the given size. */
        const fill = (size: number): Uint8Array =>
            Uint8Array.from({length: size}, (_, i) => i < source.length ? source[i] :
                leftover[(i - source.length) % leftover.length]);

        const file = decodeZeusFile(fill(256));
        expect(file?.asSourceLines()).to.eql(["Z80E\tNOP", "\tLD\tBC,WORD", "\tEND\tZ80E"]);
        expect(file?.annotations.at(-1)?.text).to.equal("Leftover data");
        expect(file?.annotations.at(-1)?.begin).to.equal(source.length);
        expect(file?.annotations.at(-1)?.end).to.equal(256);

        // Not whole sectors, and more than the rest of a sector.
        expect(isZeusSource(fill(255))).to.be.false;
        expect(isZeusSource(fill(512))).to.be.false;
        // No record before the leftover data.
        expect(isZeusSource(fill(256 + source.length).subarray(source.length))).to.be.false;
    });

    it("isn't fooled by other files", () => {
        // Text with CR line endings.
        expect(isZeusSource(new Uint8Array(bytes("\tORG\t7000H\r\tRET\r\tEND\r")))).to.be.false;
        // EDTASM, with its header.
        expect(isZeusSource(new Uint8Array([0xD3, ...bytes("TEST  "), 0xB0, 0xB0, 0xB0, 0xB1, 0xB0,
            ...bytes(" \tNOP\r"), 0x1A]))).to.be.false;
        // A record whose last byte isn't 0Dh.
        expect(isZeusSource(new Uint8Array([0x05, 0x00, 0x09, op("NOP"), 0x20]))).to.be.false;
        // More than four object bytes.
        expect(isZeusSource(new Uint8Array(record(0x05, [1, 2, 3, 4, 5], ["\t", op("NOP")])))).to.be.false;
        // An operand code past the table.
        expect(isZeusSource(new Uint8Array(record(0x00, [], ["\t", op("LD"), "\t", 0x80 + 40])))).to.be.false;
        // A mnemonic code past the table.
        expect(isZeusSource(new Uint8Array(record(0x00, [], ["\t", 0x80 + 94])))).to.be.false;
        // A control character in the text.
        expect(isZeusSource(new Uint8Array(record(0x00, [], ["\t", op("NOP"), 0x01])))).to.be.false;
        // Records with no keyword at all.
        expect(isZeusSource(new Uint8Array(record(0x00, [], [";just a comment"])))).to.be.false;
        expect(isZeusSource(new Uint8Array([]))).to.be.false;
    });

    it("is found by the file decoder", () => {
        const file = decodeTrs80File(new Uint8Array(Z80E_START), {filename: "Z80E.ASM"});
        expect(file.className).to.equal("ZeusFile");
        expect(file.getDescription()).to.equal("Zeus source");
        expect(getTrs80FileExtension(file)).to.equal(".ASM");
    });
});
