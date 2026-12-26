/**
 * Zeus is an editor/assembler by Vernon B. Hester (Cosmopolitan Electronics, 1983, and Hester's own editions
 * for MultiDOS and Esoteric DOS to 2023). It doesn't save source as text. Each line is a record:
 *
 *     length    one byte, counting itself and the 0Dh at the end
 *     header    one byte; its low three bits are how many object bytes follow
 *     object    0 to 4 bytes, the line's code as Zeus last assembled it
 *     text      the line, with each mnemonic, pseudo-op, register and condition as one byte of 80h or more
 *     0Dh
 *
 * The file ends after the last record, or is filled to the end of its last sector, with 00h bytes or with
 * whatever was in memory, such as part of the symbol table. In the text, every byte of 80h or more is a
 * keyword: the first in a line is from the mnemonic table, the rest from the operand table, four characters
 * an entry with trailing spaces. "(IX" and "(IY" are followed in the text by the sign and offset, as in
 * "(IX" "+5)". Everything else, labels, numbers, strings, comments and the tabs or spaces between the fields,
 * is kept as typed. This is how ZEUS/CMD lists a line (at 596Dh in version 1.0).
 *
 * The tables are copied from ZEUS/CMD: versions 1.0 and 1.1 (1983) have the mnemonics up to DW; the Model 4
 * version 1.4 and the 7.x versions for MultiDOS 4 and 5 add WAIT, SHOW, MESV and MESP. The operand table is
 * the same in all of them.
 * The header's other bits and the object bytes are Zeus's own bookkeeping for assembling (the object bytes
 * have zeros where a value wasn't known yet), and aren't needed for the text. The Zeus reference manual
 * (11th printing, 2022, "Line format") describes the header: bit 7 marks a DB, DEFB, DM, DEFM, DW or DEFW
 * line, whose object bytes hold only its first value; bit 6 a line with a label and an opcode; bits 5-3 what
 * is left to evaluate (001 an RST, 010 one byte, 011 a CB opcode, 101 two bytes, 110 a word, 111 a BIT, SET
 * or RES); and bits 2-0 the number of object bytes.
 */

import {AbstractTrs80File} from "./Trs80File.js";
import {ProgramAnnotation} from "./ProgramAnnotation.js";

const CR = 0x0D;
const TAB = 0x09;
const FIRST_TOKEN = 0x80;
const MAX_OBJECT_BYTES = 4;
const SECTOR_SIZE = 256;

/**
 * Mnemonics and pseudo-ops, from token 80h.
 */
export const ZEUS_MNEMONICS: readonly string[] = [
    "NOP", "RLCA", "RRCA", "RLA", "RRA", "DAA", "CPL", "SCF", "CCF", "HALT", "DI", "EI", "EXX", "NEG", "RLD", "RRD",
    "LDI", "CPI", "INI", "OUTI", "LDIR", "CPIR", "INIR", "OTIR", "LDD", "CPD", "IND", "OUTD", "LDDR", "CPDR", "INDR", "OTDR",
    "RETI", "RETN", "AND", "CP", "OR", "SUB", "XOR", "RL", "RLC", "RR", "RRC", "SLA", "SLL", "SRA", "SRL", "BIT",
    "RES", "SET", "ADC", "SBC", "ADD", "DEC", "INC", "CALL", "RET", "JP", "RST", "IN", "OUT", "EX", "PUSH", "POP",
    "LD", "JR", "DJNZ", "IM", "ENIF", "END", "ORG", "EQU", "IF", "COMM", "SBTL", "TITL", "LIST", "GET", "PAGE", "ERR",
    "DEFS", "DS", "DEFL", "DL", "DEFM", "DM", "DEFB", "DB", "DEFW", "DW", "WAIT", "SHOW", "MESV", "MESP",
];

/**
 * Registers, conditions and the words of IF NOT and LIST ON/OFF, from token 80h. The last two are
 * followed by the offset's sign in the text.
 */
export const ZEUS_OPERANDS: readonly string[] = [
    "B", "C", "D", "E", "H", "L", "(HL)", "A", "BC", "DE", "HL", "SP", "(BC)", "(DE)", "AF", "AF'",
    "NZ", "Z", "NC", "NOT", "PO", "PE", "P", "M", "(C)", "I", "R", "(SP)", "HX", "LX", "HY", "LY",
    "OFF", "ON", "IX", "IY", "(IX)", "(IY)", "(IX", "(IY",
];

/**
 * One line of Zeus source.
 */
export class ZeusLine {
    /** The object bytes Zeus kept with the line. */
    public readonly objectCode: Uint8Array;
    /** The line as text, keywords spelled out, tabs kept, no newline. */
    public readonly text: string;

    constructor(objectCode: Uint8Array, text: string) {
        this.objectCode = objectCode;
        this.text = text;
    }
}

/**
 * Where one record of a Zeus file is, and where its text starts.
 */
interface ZeusRecord {
    begin: number;      // The length byte.
    textBegin: number;  // After the object bytes.
    end: number;        // After the 0Dh.
    hasKeyword: boolean;
}

/**
 * Whether the byte may be in a line's text: a tab, printable ASCII, or a keyword in the right table.
 */
function isTextByte(b: number, firstKeyword: boolean): boolean {
    if (b === TAB || (b >= 0x20 && b < 0x7F)) {
        return true;
    }
    const table = firstKeyword ? ZEUS_MNEMONICS : ZEUS_OPERANDS;
    return b >= FIRST_TOKEN && b < FIRST_TOKEN + table.length;
}

/**
 * The record at the given position, or undefined if there isn't a valid one: it must end in 0Dh where its
 * length says, have no more than four object bytes, and have only tabs, printable characters and known
 * keywords in its text.
 */
function zeusRecordAt(binary: Uint8Array, begin: number): ZeusRecord | undefined {
    const length = binary[begin];
    const end = begin + length;
    if (length < 3 || end > binary.length || binary[end - 1] !== CR) {
        return undefined;
    }
    const objectLength = binary[begin + 1] & 0x07;
    const textBegin = begin + 2 + objectLength;
    if (objectLength > MAX_OBJECT_BYTES || textBegin > end - 1) {
        return undefined;
    }
    let hasKeyword = false;
    for (let i = textBegin; i < end - 1; i++) {
        const b = binary[i];
        if (!isTextByte(b, !hasKeyword)) {
            return undefined;
        }
        if (b >= FIRST_TOKEN) {
            hasKeyword = true;
        }
    }
    return {begin, textBegin, end, hasKeyword};
}

/**
 * Whether what follows the last record can be there in a Zeus file: nothing, 00h padding, or, in a file of
 * whole sectors, anything at all in the rest of the last sector.
 */
function isValidTail(binary: Uint8Array, begin: number): boolean {
    const tail = binary.subarray(begin);
    return tail.every(b => b === 0) ||
        (binary.length % SECTOR_SIZE === 0 && tail.length < SECTOR_SIZE);
}

/**
 * Walk the records, or return undefined if the binary isn't Zeus source: the records must run to the end of
 * the file or to a valid tail (see isValidTail()), and the file must hold at least one keyword, which a Zeus
 * line with an instruction always has.
 */
function zeusRecords(binary: Uint8Array): ZeusRecord[] | undefined {
    const records: ZeusRecord[] = [];
    let pos = 0;
    while (pos < binary.length) {
        const record = zeusRecordAt(binary, pos);
        if (record === undefined) {
            break;
        }
        records.push(record);
        pos = record.end;
    }
    return records.some(record => record.hasKeyword) && isValidTail(binary, pos) ? records : undefined;
}

/**
 * The text of a line, keywords spelled out.
 */
function lineText(binary: Uint8Array, begin: number, end: number): string {
    const parts: string[] = [];
    let firstKeyword = true;
    for (let i = begin; i < end; i++) {
        const b = binary[i];
        if (b >= FIRST_TOKEN) {
            parts.push((firstKeyword ? ZEUS_MNEMONICS : ZEUS_OPERANDS)[b - FIRST_TOKEN]);
            firstKeyword = false;
        } else {
            parts.push(String.fromCharCode(b));
        }
    }
    return parts.join("");
}

/**
 * Whether the binary is source saved by Zeus.
 */
export function isZeusSource(binary: Uint8Array): boolean {
    return zeusRecords(binary) !== undefined;
}

/**
 * Assembly language source saved by Zeus.
 */
export class ZeusFile extends AbstractTrs80File {
    public readonly className = "ZeusFile";
    public readonly lines: ZeusLine[];

    public override getDescription(): string {
        return "Zeus source";
    }

    constructor(binary: Uint8Array, annotations: ProgramAnnotation[], lines: ZeusLine[]) {
        super(binary, undefined, annotations);
        this.lines = lines;
    }

    /**
     * The program as plain text, a newline after each line.
     */
    public asAscii(): string {
        return this.lines.map(line => line.text + "\n").join("");
    }

    /**
     * The program's lines as an assembler reads them.
     */
    public asSourceLines(): string[] {
        return this.lines.map(line => line.text);
    }
}

/**
 * Decode Zeus source, or return undefined if the binary isn't Zeus source.
 */
export function decodeZeusFile(binary: Uint8Array): ZeusFile | undefined {
    const records = zeusRecords(binary);
    if (records === undefined) {
        return undefined;
    }

    const annotations: ProgramAnnotation[] = [];
    const lines: ZeusLine[] = [];
    for (const record of records) {
        const objectBegin = record.begin + 2;
        annotations.push(new ProgramAnnotation("Line length", record.begin, record.begin + 1));
        annotations.push(new ProgramAnnotation("Line header", record.begin + 1, objectBegin));
        if (record.textBegin > objectBegin) {
            annotations.push(new ProgramAnnotation("Object code", objectBegin, record.textBegin));
        }
        annotations.push(new ProgramAnnotation("Line text", record.textBegin, record.end));
        lines.push(new ZeusLine(binary.slice(objectBegin, record.textBegin),
            lineText(binary, record.textBegin, record.end - 1)));
    }
    const last = records[records.length - 1].end;
    if (last < binary.length) {
        const isPadding = binary.subarray(last).every(b => b === 0);
        annotations.push(new ProgramAnnotation(isPadding ? "Padding" : "Leftover data", last, binary.length));
    }

    return new ZeusFile(binary, annotations, lines);
}
