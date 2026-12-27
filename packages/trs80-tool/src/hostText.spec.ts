import {describe, expect, it} from "vitest";
import {
    convertTextLineEndings, hostLineEnding, LineEnding, lineEndingToString, parseLineEndingOptions,
    parseTextOptions, textForHost, textHint,
} from "./hostText.js";

/**
 * The bytes of a string, one byte per character.
 */
function bytesOf(text: string): Uint8Array {
    return Uint8Array.from(text, c => c.charCodeAt(0));
}

/**
 * A string of the bytes, one character per byte.
 */
function textOf(binary: Uint8Array): string {
    return String.fromCharCode(...binary);
}

describe("convertTextLineEndings", () => {
    it("converts CR, CRLF, LF, and a mix to LF", () => {
        expect(textOf(convertTextLineEndings(bytesOf("a\rb\r"), LineEnding.LF))).to.equal("a\nb\n");
        expect(textOf(convertTextLineEndings(bytesOf("a\r\nb\r\n"), LineEnding.LF))).to.equal("a\nb\n");
        expect(textOf(convertTextLineEndings(bytesOf("a\nb\n"), LineEnding.LF))).to.equal("a\nb\n");
        expect(textOf(convertTextLineEndings(bytesOf("a\rb\r\nc\nd"), LineEnding.LF))).to.equal("a\nb\nc\nd");
    });

    it("converts to CRLF without doubling", () => {
        expect(textOf(convertTextLineEndings(bytesOf("a\rb\r\nc\n\r\rd"), LineEnding.CRLF)))
            .to.equal("a\r\nb\r\nc\r\n\r\n\r\nd");
    });

    it("drops trailing Ctrl-Z and NUL padding, and keeps interior ones", () => {
        expect(textOf(convertTextLineEndings(bytesOf("a\r\x1A\x1A\0\0"), LineEnding.LF))).to.equal("a\n");
        expect(textOf(convertTextLineEndings(bytesOf("a\x1Ab\0c\x80\r"), LineEnding.LF))).to.equal("a\x1Ab\0c\x80\n");
    });
});

describe("textForHost", () => {
    it("is undefined for a binary file", () => {
        expect(textForHost(bytesOf("a\0b\r"), LineEnding.LF)).to.equal(undefined);
    });

    it("converts text", () => {
        expect(textOf(textForHost(bytesOf("a\r"), LineEnding.CRLF)!)).to.equal("a\r\n");
    });
});

describe("lineEndingToString and hostLineEnding", () => {
    it("names the endings", () => {
        expect(lineEndingToString(LineEnding.LF)).to.equal("LF");
        expect(lineEndingToString(LineEnding.CRLF)).to.equal("CRLF");
        expect(lineEndingToString(LineEnding.CR)).to.equal("CR");
        expect([LineEnding.LF, LineEnding.CRLF]).to.include(hostLineEnding());
    });
});

describe("parseTextOptions", () => {
    it("gives undefined without --text", () => {
        expect(parseTextOptions(false, false, false)).to.equal(undefined);
    });

    it("gives the host's ending, or the one asked for", () => {
        expect(parseTextOptions(true, false, false)).to.equal(hostLineEnding());
        expect(parseTextOptions(true, true, false)).to.equal(LineEnding.CRLF);
        expect(parseTextOptions(true, false, true)).to.equal(LineEnding.LF);
    });

    it("rejects --crlf or --lf without --text, and both together", () => {
        expect(() => parseTextOptions(false, true, false)).to.throw("--crlf and --lf only make sense with --text");
        expect(() => parseTextOptions(false, false, true)).to.throw("--crlf and --lf only make sense with --text");
        expect(() => parseTextOptions(true, true, true)).to.throw("Use either --crlf or --lf, not both");
    });
});

describe("parseLineEndingOptions", () => {
    it("gives the ending asked for, or the host's", () => {
        expect(parseLineEndingOptions(true, false, false)).to.equal(LineEnding.CR);
        expect(parseLineEndingOptions(false, true, false)).to.equal(LineEnding.CRLF);
        expect(parseLineEndingOptions(false, false, true)).to.equal(LineEnding.LF);
        expect(parseLineEndingOptions(false, false, false)).to.equal(hostLineEnding());
    });

    it("rejects more than one", () => {
        expect(() => parseLineEndingOptions(true, true, false)).to.throw("Use only one of --cr, --crlf, and --lf");
        expect(() => parseLineEndingOptions(true, true, true)).to.throw("Use only one of --cr, --crlf, and --lf");
    });
});

describe("textHint", () => {
    it("says nothing for no files", () => {
        expect(textHint([])).to.equal(undefined);
    });

    it("names one file", () => {
        expect(textHint(["README.TXT"])).to.equal(
            "README.TXT looks like text; add --text to give it this computer's line endings.");
    });

    it("lists two or three with an Oxford comma", () => {
        expect(textHint(["A", "B", "C"])).to.equal(
            "A, B, and C look like text; add --text to give them this computer's line endings.");
        expect(textHint(["A", "B"])).to.equal(
            "A and B look like text; add --text to give them this computer's line endings.");
    });

    it("counts the rest after three", () => {
        expect(textHint(["A", "B", "C", "D", "E"])).to.equal(
            "A, B, C, and 2 more look like text; add --text to give them this computer's line endings.");
    });
});
