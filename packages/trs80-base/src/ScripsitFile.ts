/**
 * Documents of Tandy's Scripsit word processors: the original disk Scripsit (Model I and III), SuperSCRIPSIT (Model I,
 * III, and 4), and SCRIPSIT Pro (Model 4). Tandy didn't publish the formats. Ira Goldklang worked them out from
 * documents and from David Goben's recovery programs of 1988 (SCR2ASC/BAS, SSREC/BAS, and SPREC/BAS); see issue #297.
 *
 * The original Scripsit saves the text, with 8Dh at the end of a line and 8Eh at the end of a paragraph, and 00h after
 * it. Whatever was in memory fills the rest of the last sector. Lines that start with ">" set the format, or are
 * comments (">*"), and aren't printed. There's no header, so {@link decodeScripsitFile} goes by the text.
 *
 * A SuperSCRIPSIT file is made of 256-byte records:
 *
 *     record 0      header: E0h, then the name at 01h (24 bytes), the printer driver at 1Ch (8), and the author at 78h,
 *                   operator at 98h, and comments at B8h (32 each), padded with 84h, or with "_" on the Model 4
 *     record 1      block index: the number of blocks, the number of the first one, then five bytes for each in the
 *                   order that they're read: the length of its text (2), its number of lines, flags, and the number of
 *                   the next block, FFh after the last
 *     record 6+4n   block n, which is 1,024 bytes: the length of its text (2), a paragraph format (5), and the text
 *
 * Where a block and the index disagree about the length, the block is right. The text of the blocks, joined, is one
 * stream. It starts with a paragraph format (five bytes and EFh), and so does what follows each end of a paragraph.
 *
 * A SCRIPSIT Pro file is E1h, the rest of a D2h-byte header, and one stream, in which a format runs from EEh to EDh.
 *
 * Both streams end at FFh, and have codes from E0h for everything but the characters (see {@link StreamCodes}).
 */

import {assertNever} from "z80-base";
import {AbstractTrs80File} from "./Trs80File.js";
import {ProgramAnnotation} from "./ProgramAnnotation.js";

/**
 * The word processor that a document is from.
 */
export enum ScripsitKind {
    SCRIPSIT,
    SUPERSCRIPSIT,
    SCRIPSIT_PRO,
}

/**
 * The name of the word processor, as Tandy wrote it.
 */
export function scripsitKindToString(kind: ScripsitKind): string {
    switch (kind) {
        case ScripsitKind.SCRIPSIT: return "Scripsit";
        case ScripsitKind.SUPERSCRIPSIT: return "SuperSCRIPSIT";
        case ScripsitKind.SCRIPSIT_PRO: return "SCRIPSIT Pro";
        default: assertNever(kind);
    }
}

/**
 * A Scripsit, SuperSCRIPSIT, or SCRIPSIT Pro document.
 */
export class ScripsitFile extends AbstractTrs80File {
    public readonly className = "ScripsitFile";
    public readonly kind: ScripsitKind;
    /**
     * The text, one string for each paragraph (or line, if the author ended it), without its formatting. Tabs are kept.
     */
    public readonly paragraphs: readonly string[];
    /** What's wrong with the document, as clauses. The paragraphs are then what could be read. */
    public readonly problems: readonly string[];

    constructor(binary: Uint8Array, annotations: ProgramAnnotation[], kind: ScripsitKind,
                paragraphs: readonly string[], problems: readonly string[]) {
        super(binary, undefined, annotations);
        this.kind = kind;
        this.paragraphs = paragraphs;
        this.problems = problems;
    }

    public override getDescription(): string {
        return scripsitKindToString(this.kind) + " document";
    }

    /**
     * What's wrong with the document, if anything.
     */
    public override getWarning(): string | undefined {
        return this.problems.length === 0 ? undefined : this.problems.join("; ");
    }

    /**
     * The document as plain text, a newline after each paragraph.
     */
    public asAscii(): string {
        return this.paragraphs.map(paragraph => paragraph + "\n").join("");
    }
}

/**
 * Whether the byte is a printable ASCII character.
 */
function isPrintable(c: number): boolean {
    return c >= 0x20 && c < 0x7F;
}

/**
 * Puts together paragraphs from their text.
 */
class ParagraphBuilder {
    public readonly paragraphs: string[] = [];
    private readonly parts: string[] = [];

    /**
     * Add text to the current paragraph.
     */
    public add(text: string): void {
        this.parts.push(text);
    }

    /**
     * End the current paragraph, which can be empty. The spaces at its end, such as the one where its last line
     * wrapped, are dropped.
     */
    public endParagraph(): void {
        this.paragraphs.push(this.parts.join("").replace(/ +$/, ""));
        this.parts.length = 0;
    }

    /**
     * End the last paragraph, if it has any text.
     */
    public finish(): void {
        if (this.parts.length > 0) {
            this.endParagraph();
        }
    }
}

// The original Scripsit.

const SCRIPSIT_END_OF_PAGE = 0x8C;
const SCRIPSIT_END_OF_LINE = 0x8D;
const SCRIPSIT_END_OF_PARAGRAPH = 0x8E;
const SCRIPSIT_FORMAT_LINE = ">".charCodeAt(0);

/**
 * Shorter text than this doesn't say enough to call it Scripsit's.
 */
const SCRIPSIT_MIN_TEXT_LENGTH = 32;

/**
 * The most bytes that can follow the 00h at the end of the text. Scripsit fills the last sector, and copying a file can
 * leave a little more.
 */
const SCRIPSIT_MAX_LEFTOVER_LENGTH = 1024;

/**
 * Without the 00h, there must be a mark for every this many bytes of text on average.
 */
const SCRIPSIT_MAX_BYTES_PER_MARK_WITHOUT_END = 512;

/**
 * At most one byte in this many of the text can be a graphics character that isn't a mark.
 */
const SCRIPSIT_GRAPHICS_DIVISOR = 50;

/**
 * The length of the text in an original Scripsit file, or undefined if the file isn't one. It must be printable
 * characters with marks, and none of the control characters of other text files, which end lines with 0Dh.
 */
function getScripsitTextLength(binary: Uint8Array): number | undefined {
    const endMark = binary.indexOf(0);
    const length = endMark === -1 ? binary.length : endMark;
    if (length < SCRIPSIT_MIN_TEXT_LENGTH || binary.length - length > SCRIPSIT_MAX_LEFTOVER_LENGTH) {
        return undefined;
    }

    let markCount = 0;
    let graphicsCount = 0;
    for (let i = 0; i < length; i++) {
        const c = binary[i];
        if (c === SCRIPSIT_END_OF_LINE || c === SCRIPSIT_END_OF_PARAGRAPH) {
            markCount++;
        } else if (c >= 0x80 && c < 0xA0) {
            if (c !== SCRIPSIT_END_OF_PAGE) {
                graphicsCount++;
            }
        } else if (!isPrintable(c)) {
            return undefined;
        }
    }

    const enoughMarks = endMark === -1 ? markCount*SCRIPSIT_MAX_BYTES_PER_MARK_WITHOUT_END >= length : markCount > 0;
    return enoughMarks && graphicsCount*SCRIPSIT_GRAPHICS_DIVISOR <= length ? length : undefined;
}

/**
 * Whether the binary is a document of the original Scripsit. Its text is nearly all printable characters, so other
 * tests for text need to rule it out.
 */
export function isOriginalScripsitDocument(binary: Uint8Array): boolean {
    return getScripsitTextLength(binary) !== undefined;
}

/**
 * Decode a document of the original Scripsit, given the length of its text. Leaves out what Scripsit doesn't print:
 * the format lines.
 */
function decodeOriginalScripsit(binary: Uint8Array, textLength: number): ScripsitFile {
    const builder = new ParagraphBuilder();
    let atLineStart = true;
    let inFormatLine = false;

    for (let i = 0; i < textLength; i++) {
        const c = binary[i];
        if (c === SCRIPSIT_END_OF_LINE || c === SCRIPSIT_END_OF_PARAGRAPH || c === SCRIPSIT_END_OF_PAGE) {
            if (!inFormatLine) {
                builder.endParagraph();
            }
            atLineStart = true;
            inFormatLine = false;
        } else {
            if (atLineStart && c === SCRIPSIT_FORMAT_LINE) {
                inFormatLine = true;
            }
            atLineStart = false;
            if (!inFormatLine && isPrintable(c)) {
                builder.add(String.fromCharCode(c));
            }
        }
    }
    builder.finish();

    const annotations = [new ProgramAnnotation("Text", 0, textLength)];
    if (textLength < binary.length) {
        annotations.push(new ProgramAnnotation("End of text", textLength, textLength + 1));
    }
    if (textLength + 1 < binary.length) {
        annotations.push(new ProgramAnnotation("Leftover data", textLength + 1, binary.length));
    }
    return new ScripsitFile(binary, annotations, ScripsitKind.SCRIPSIT, builder.paragraphs, []);
}

// The streams of the other two.

const STREAM_END_OF_PARAGRAPH = 0xFD;
const STREAM_END_OF_TEXT = 0xFF;

/**
 * What the codes in a stream mean, other than the ones that are the same in both kinds. Any that isn't here is dropped:
 * a few were seen that nobody has explained.
 */
interface StreamCodes {
    /** Codes that stand for text. */
    readonly text: ReadonlyMap<number, string>;
    /** A code that ends a line inside a paragraph, if there is one. */
    readonly lineBreak: number | undefined;
    /** The code before a character that names a print code, such as "-" for underlining, or a digit for the user's own. */
    readonly printCode: number;
    /**
     * Skip the format that goes with a code, if it has one.
     *
     * @param stream the stream.
     * @param offset the offset of the code.
     * @return the offset of what follows the code and its format, or undefined if the format is damaged.
     */
    skipFormat(stream: Uint8Array, offset: number): number | undefined;
}

/**
 * Decode a stream into paragraphs.
 *
 * @param stream the bytes of the stream.
 * @param start the offset in it to start at.
 * @param codes what its codes mean.
 * @param problems where to add what's wrong with the stream.
 */
function decodeStream(stream: Uint8Array, start: number, codes: StreamCodes, problems: string[]): string[] {
    const builder = new ParagraphBuilder();
    let i = start;
    while (i < stream.length && stream[i] !== STREAM_END_OF_TEXT) {
        const c = stream[i];
        let next: number | undefined = i + 1;
        if (isPrintable(c)) {
            builder.add(String.fromCharCode(c));
        } else if (c === codes.printCode) {
            if (next < stream.length && isPrintable(stream[next])) {
                next++;
            }
        } else {
            if (c === STREAM_END_OF_PARAGRAPH || c === codes.lineBreak) {
                builder.endParagraph();
            }
            const text = codes.text.get(c);
            if (text !== undefined) {
                builder.add(text);
            }
            next = codes.skipFormat(stream, i);
            if (next === undefined) {
                problems.push("damaged paragraph format");
                next = i + 1;
            }
        }
        i = next;
    }
    if (i >= stream.length) {
        problems.push("no end-of-text mark");
    }
    builder.finish();
    return builder.paragraphs;
}

// SuperSCRIPSIT.

const RECORD_SIZE = 256;
const SUPER_FIRST_BYTE = 0xE0;
const SUPER_PADDING = 0x84;
const SUPER_NAME_OFFSET = 0x01;
const SUPER_NAME_LENGTH = 24;
const SUPER_INDEX_ENTRIES_OFFSET = RECORD_SIZE + 2;
const SUPER_INDEX_ENTRY_SIZE = 5;
const SUPER_BLOCKS_OFFSET = 6*RECORD_SIZE;
const SUPER_BLOCK_SIZE = 4*RECORD_SIZE;
const SUPER_BLOCK_HEADER_SIZE = 7;
const SUPER_MAX_TEXT_LENGTH = SUPER_BLOCK_SIZE - SUPER_BLOCK_HEADER_SIZE;
const SUPER_LAST_BLOCK = 0xFF;
const SUPER_FORMAT_SIZE = 5;
const SUPER_END_OF_FORMAT = 0xEF;

/**
 * How far to look for the end of a paragraph format that isn't the usual size.
 */
const SUPER_MAX_FORMAT_SIZE = 16;

/**
 * The fields of the header that say something, for annotations.
 */
const SUPER_HEADER_FIELDS: readonly {name: string, offset: number, length: number}[] = [
    {name: "Document name", offset: SUPER_NAME_OFFSET, length: SUPER_NAME_LENGTH},
    {name: "Printer driver", offset: 0x1C, length: 8},
    {name: "Author", offset: 0x78, length: 32},
    {name: "Operator", offset: 0x98, length: 32},
    {name: "Comments", offset: 0xB8, length: 32},
];

const SUPER_CODES: StreamCodes = {
    text: new Map([
        [0xE5, "\t"],   // We think this is an indent.
        [0xF1, " "],    // Ends of lines, where the words wrapped.
        [0xF8, " "],
        [0xF9, " "],
        [0xF2, "\t"],
        [0xF3, "\t"],   // Lines up a column.
        [0xF7, "  "],
    ]),
    lineBreak: 0xFC,    // We think.
    printCode: 0xF5,

    /**
     * Skip the format of the next paragraph, which follows the end of a paragraph.
     */
    skipFormat(stream: Uint8Array, offset: number): number | undefined {
        const formatOffset = offset + 1;
        if (stream[offset] !== STREAM_END_OF_PARAGRAPH) {
            return formatOffset;
        }
        // The format can have any byte in it, so try the usual place first.
        if (stream[formatOffset + SUPER_FORMAT_SIZE] === SUPER_END_OF_FORMAT) {
            return formatOffset + SUPER_FORMAT_SIZE + 1;
        }
        const end = stream.indexOf(SUPER_END_OF_FORMAT, formatOffset);
        return end === -1 || end - formatOffset > SUPER_MAX_FORMAT_SIZE ? undefined : end + 1;
    },
};

/**
 * Decode a SuperSCRIPSIT document, or return undefined if the binary isn't laid out like one.
 */
function decodeSuperScripsit(binary: Uint8Array): ScripsitFile | undefined {
    if (binary.length < 2*RECORD_SIZE || binary[0] !== SUPER_FIRST_BYTE) {
        return undefined;
    }
    const name = binary.subarray(SUPER_NAME_OFFSET, SUPER_NAME_OFFSET + SUPER_NAME_LENGTH);
    const blockCount = binary[RECORD_SIZE];
    const indexEnd = SUPER_INDEX_ENTRIES_OFFSET + blockCount*SUPER_INDEX_ENTRY_SIZE;
    if (!name.every(c => c === SUPER_PADDING || isPrintable(c)) || blockCount === 0 ||
        indexEnd > Math.min(SUPER_BLOCKS_OFFSET, binary.length)) {

        return undefined;
    }

    const problems: string[] = [];
    const annotations = SUPER_HEADER_FIELDS.map(field =>
        new ProgramAnnotation(field.name, field.offset, field.offset + field.length));
    annotations.push(new ProgramAnnotation("Block index", RECORD_SIZE, indexEnd));

    // Follow the index, which has to be right for this to be a document, unlike what the blocks hold.
    const texts: Uint8Array[] = [];
    const seenBlocks = new Set<number>();
    let block = binary[RECORD_SIZE + 1];
    for (let i = 0; i < blockCount; i++) {
        const entryOffset = SUPER_INDEX_ENTRIES_OFFSET + i*SUPER_INDEX_ENTRY_SIZE;
        const indexLength = binary[entryOffset] + binary[entryOffset + 1]*256;
        const nextBlock = binary[entryOffset + 4];
        const isLast = i === blockCount - 1;
        if (indexLength > SUPER_MAX_TEXT_LENGTH || seenBlocks.has(block) || (nextBlock === SUPER_LAST_BLOCK) !== isLast) {
            return undefined;
        }
        seenBlocks.add(block);

        const blockOffset = SUPER_BLOCKS_OFFSET + block*SUPER_BLOCK_SIZE;
        const textOffset = blockOffset + SUPER_BLOCK_HEADER_SIZE;
        if (textOffset > binary.length) {
            problems.push("block " + block + " is missing");
        } else {
            let length = binary[blockOffset] + binary[blockOffset + 1]*256;
            if (length > SUPER_MAX_TEXT_LENGTH) {
                problems.push("block " + block + " has a bad length");
                length = indexLength;
            }
            if (textOffset + length > binary.length) {
                problems.push("block " + block + " is cut short");
                length = binary.length - textOffset;
            }
            texts.push(binary.subarray(textOffset, textOffset + length));
            annotations.push(new ProgramAnnotation("Block " + block + " header", blockOffset, textOffset));
            annotations.push(new ProgramAnnotation("Block " + block + " text", textOffset, textOffset + length));
        }
        block = nextBlock;
    }

    const stream = new Uint8Array(texts.reduce((sum, text) => sum + text.length, 0));
    let streamLength = 0;
    for (const text of texts) {
        stream.set(text, streamLength);
        streamLength += text.length;
    }

    let paragraphs: string[] = [];
    if (stream.length > 0) {
        // The first paragraph's format has no code before it.
        const hasFirstFormat = stream[SUPER_FORMAT_SIZE] === SUPER_END_OF_FORMAT;
        if (!hasFirstFormat) {
            problems.push("damaged paragraph format");
        }
        paragraphs = decodeStream(stream, hasFirstFormat ? SUPER_FORMAT_SIZE + 1 : 0, SUPER_CODES, problems);
    }

    // The blocks can be in any order in the file.
    annotations.sort((a, b) => a.begin - b.begin);
    return new ScripsitFile(binary, annotations, ScripsitKind.SUPERSCRIPSIT, paragraphs, problems);
}

// SCRIPSIT Pro.

const PRO_FIRST_BYTE = 0xE1;
const PRO_HEADER_SIZE = 0xD2;
const PRO_START_OF_FORMAT = 0xEE;
const PRO_END_OF_FORMAT = 0xED;

/**
 * How far the end of a format is from its start.
 */
const PRO_FORMAT_SIZE = 26;

const PRO_CODES: StreamCodes = {
    text: new Map([
        [0xE0, "\t"],
        [0xE1, "\t"],   // Lines up a column.
        [0xE9, "  "],
        [0xF8, " "],    // End of a line, where the words wrapped.
        [0xFA, "-"],    // Hyphen of a word split across lines.
    ]),
    lineBreak: undefined,
    printCode: 0xEA,

    /**
     * Skip a format, which has a code of its own.
     */
    skipFormat(stream: Uint8Array, offset: number): number | undefined {
        if (stream[offset] !== PRO_START_OF_FORMAT) {
            return offset + 1;
        }
        // The format can have any byte in it, so try the usual place first.
        if (stream[offset + PRO_FORMAT_SIZE] === PRO_END_OF_FORMAT) {
            return offset + PRO_FORMAT_SIZE + 1;
        }
        const end = stream.indexOf(PRO_END_OF_FORMAT, offset);
        return end === -1 ? undefined : end + 1;
    },
};

/**
 * Decode a SCRIPSIT Pro document, or return undefined if the binary isn't laid out like one.
 */
function decodeScripsitPro(binary: Uint8Array): ScripsitFile | undefined {
    if (binary[0] !== PRO_FIRST_BYTE || binary[PRO_HEADER_SIZE] !== PRO_START_OF_FORMAT ||
        binary[PRO_HEADER_SIZE + PRO_FORMAT_SIZE] !== PRO_END_OF_FORMAT) {

        return undefined;
    }

    const problems: string[] = [];
    const paragraphs = decodeStream(binary, PRO_HEADER_SIZE, PRO_CODES, problems);
    const annotations = [
        new ProgramAnnotation("Header", 0, PRO_HEADER_SIZE),
        new ProgramAnnotation("Text", PRO_HEADER_SIZE, binary.length),
    ];
    return new ScripsitFile(binary, annotations, ScripsitKind.SCRIPSIT_PRO, paragraphs, problems);
}

/**
 * Decode a document of any of the Scripsit word processors, or return undefined if the binary isn't one.
 */
export function decodeScripsitFile(binary: Uint8Array): ScripsitFile | undefined {
    const scripsitFile = decodeSuperScripsit(binary) ?? decodeScripsitPro(binary);
    if (scripsitFile !== undefined) {
        return scripsitFile;
    }
    const textLength = getScripsitTextLength(binary);
    return textLength === undefined ? undefined : decodeOriginalScripsit(binary, textLength);
}
