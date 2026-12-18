/**
 * Helpers shared by the floppy file system decoders: the text that disk structures hold
 * (file names, banners, and the like), and sector ordering.
 */

/**
 * A banner that a DOS's system disks carry, such as "LDOS - The Logical Disk Operating System
 * - Ver 5.3.1", and how to turn it into the DOS's name and version. See "Identifying the DOS"
 * in FLOPPY_FORMATS.md. The name is text, or a {@link DosName} for the TRSDOS family's banners.
 */
export interface DosBanner<Name = string> {
    // What the banner says, usually with the version in a group.
    readonly pattern: RegExp;
    // The name and version, such as "LDOS 5.3.1", from the pattern's match.
    readonly name: (match: RegExpMatchArray) => Name;
}

/**
 * Search the texts for the banners, trying each banner on every text before the next, so
 * that the order of the banners decides between texts that hold different ones. Returns the
 * name and version that the first banner found gives, or undefined if there's none.
 */
export function findDosBanner<Name>(banners: readonly DosBanner<Name>[], texts: readonly string[]): Name | undefined {
    for (const banner of banners) {
        for (const text of texts) {
            const match = text.match(banner.pattern);
            if (match !== null) {
                return banner.name(match);
            }
        }
    }

    return undefined;
}

/**
 * A byte pattern, written as space-separated hex with "xx" for a byte that can be anything (see
 * {@link parseHexPattern}), as its bytes with undefined for each "xx".
 */
export type HexPattern = readonly (number | undefined)[];

/**
 * Parse a byte pattern written as space-separated hex, such as "00 FE xx 31", where "xx" stands for a
 * byte that can be anything.
 */
export function parseHexPattern(hex: string): HexPattern {
    return hex.split(" ").map(b => b === "xx" ? undefined : parseInt(b, 16));
}

/**
 * Whether the bytes starting at the offset match the pattern. False if the data ends first.
 *
 * @param data the bytes to look at.
 * @param pattern the pattern, from {@link parseHexPattern}.
 * @param offset where in the data the pattern starts.
 */
export function matchesHexPattern(data: Uint8Array, pattern: HexPattern, offset = 0): boolean {
    return pattern.every((b, i) => b === undefined || data[offset + i] === b);
}

/**
 * Bytes as Latin-1 text, one character per byte. Not String.fromCharCode(... bytes), which
 * throws on arrays of more than about 100K, and not TextDecoder("latin1"), which browsers
 * treat as Windows-1252, changing bytes 0x80-0x9F.
 */
export function bytesToText(bytes: Uint8Array): string {
    let text = "";
    for (const b of bytes) {
        text += String.fromCharCode(b);
    }
    return text;
}

/**
 * Whether every character of the string is printable ASCII (32 to 126).
 */
export function isPrintable(s: string): boolean {
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c < 32 || c > 126) {
            return false;
        }
    }
    return true;
}

/**
 * Make a sector translation table: the physical sector index (from 0) of each logical
 * sector on a track, the way cpmtools does for CP/M. The skew is the distance between
 * consecutive logical sectors, which UCSD Pascal calls the interleave.
 */
export function makeSkewTable(sectorsPerTrack: number, skew: number): number[] {
    const table: number[] = [];
    const used = new Set<number>();
    let physical = 0;
    for (let logical = 0; logical < sectorsPerTrack; logical++) {
        // Wrapping can land on a used sector, so take the next free one.
        while (used.has(physical)) {
            physical = (physical + 1) % sectorsPerTrack;
        }
        table.push(physical);
        used.add(physical);
        physical = (physical + skew) % sectorsPerTrack;
    }
    return table;
}

/**
 * Whether a byte (ignoring bit 7, which WordStar sets on many characters) is a text
 * character: printable ASCII, tab, line feed, form feed, or carriage return.
 */
export function isTextByte(byte: number): boolean {
    const ch = byte & 0x7F;
    return (ch >= 0x20 && ch <= 0x7E) || ch === 0x09 || ch === 0x0A || ch === 0x0C || ch === 0x0D;
}

/**
 * Whether the bytes at "begin" in the binary match the letters in "text".
 */
export function matchesAscii(binary: Uint8Array, begin: number, text: string): boolean {
    for (let i = 0; i < text.length; i++) {
        if (binary[begin + i] !== text.codePointAt(i)) {
            return false;
        }
    }

    return true;
}

/**
 * Read a big-endian 16-bit number.
 */
export function readBe16(bytes: Uint8Array, offset: number): number {
    return (bytes[offset] << 8) | bytes[offset + 1];
}

/**
 * Read a big-endian 24-bit number.
 */
export function readBe24(bytes: Uint8Array, offset: number): number {
    return (bytes[offset] << 16) | (bytes[offset + 1] << 8) | bytes[offset + 2];
}

/**
 * Read a big-endian 32-bit number, as a non-negative number.
 */
export function readBe32(bytes: Uint8Array, offset: number): number {
    return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}
