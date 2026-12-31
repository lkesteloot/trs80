import {AbstractTrs80File} from "./Trs80File.js";
import {isOriginalScripsitDocument} from "./ScripsitFile.js";
import {isZeusSource} from "./ZeusFile.js";

/**
 * The byte that ends a CP/M text file, and that pads out the last sector of one.
 */
const CTRL_Z = 0x1A;

/**
 * The largest share of the bytes of a file, as one in this many, that can be unprintable for the file to
 * still count as text. A little slack lets through a text file with a few stray graphics characters.
 */
const TEXT_BAD_BYTE_DIVISOR = 20;

/**
 * How many bytes of a text file there are before the trailing Ctrl-Z and NUL bytes, the padding that CP/M and the
 * DOS sector sizes leave.
 *
 * @param binary the bytes of the file.
 */
export function textLengthWithoutPadding(binary: Uint8Array): number {
    let length = binary.length;
    while (length > 0 && (binary[length - 1] === CTRL_Z || binary[length - 1] === 0)) {
        length--;
    }
    return length;
}

/**
 * Whether the bytes of a file are text, by this test: after removing trailing Ctrl-Z and NUL bytes (padding), the
 * file must have no NUL bytes at all, and at most one byte in twenty can be something other than a printable ASCII
 * character (0x20 to 0x7E), tab, CR, or LF. Tokenized Basic, CMD programs, and data files all have NULs, and they
 * have far more than one odd byte in twenty. An empty file counts as text (it lists as nothing), but a file of
 * nothing but padding does not. Source saved by Zeus isn't text either, even in the rare file with no NUL: its CR
 * and LF bytes aren't all line endings. Nor is a Scripsit document, which has its own bytes for them.
 *
 * This only looks at the bytes, so it's also true of formats that are stored as text, such as a Basic program saved
 * in ASCII, which {@link decodeTrs80File} decodes as a Basic program. A {@link TextFile} is text that's nothing else.
 *
 * @param binary the bytes of the file.
 */
export function looksLikeText(binary: Uint8Array): boolean {
    if (isZeusSource(binary) || isOriginalScripsitDocument(binary)) {
        return false;
    }
    const length = textLengthWithoutPadding(binary);
    if (length === 0) {
        return binary.length === 0;
    }

    let badCount = 0;
    for (let i = 0; i < length; i++) {
        const c = binary[i];
        if (c === 0) {
            return false;
        }
        const isOk = c === 0x09 || c === 0x0A || c === 0x0D || (c >= 0x20 && c < 0x7F);
        if (!isOk) {
            badCount++;
        }
    }

    return badCount*TEXT_BAD_BYTE_DIVISOR <= length;
}

/**
 * Plain text that isn't in any format of its own, such as documentation, a JCL or BLD file, or assembly source from
 * an editor other than EDTASM or Zeus.
 */
export class TextFile extends AbstractTrs80File {
    public readonly className = "TextFile";

    /**
     * @param binary the file's bytes, with whatever line endings and padding they have.
     */
    constructor(binary: Uint8Array) {
        super(binary, undefined, []);
    }

    public getDescription(): string {
        return "Text file";
    }
}

/**
 * Decode a plain text file, or return undefined if it doesn't look like one (see {@link looksLikeText}) or has no
 * bytes. Every format that's stored as text must be tried first.
 */
export function decodeTextFile(binary: Uint8Array): TextFile | undefined {
    return binary.length > 0 && looksLikeText(binary) ? new TextFile(binary) : undefined;
}
