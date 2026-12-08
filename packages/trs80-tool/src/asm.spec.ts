import {describe, expect, it} from "vitest";
import {sourceLines} from "./asm.js";

/** The bytes of ASCII text. */
function bytes(text: string): number[] {
    return [...text].map(c => c.charCodeAt(0));
}

/** A line number as EDTASM saves it: five digits with bit 7 set. */
function lineNumber(n: number): number[] {
    return [...n.toString().padStart(5, "0")].map(c => c.charCodeAt(0) | 0x80);
}

describe("sourceLines", () => {
    it("splits text at LF, CRLF, or the TRS-80's bare CR", () => {
        for (const eol of ["\n", "\r\n", "\r"]) {
            const text = "START\tORG\t7000H" + eol + "\tRET" + eol + "\tEND\tSTART" + eol;
            expect(sourceLines(new Uint8Array(bytes(text)))).to.eql({
                lines: ["START\tORG\t7000H", "\tRET", "\tEND\tSTART", ""],
                error: undefined,
            });
        }
    });

    it("reads an EDTASM file without its line numbers", () => {
        const binary = new Uint8Array([0xD3, ...bytes("TEST  "),
            ...lineNumber(10), ...bytes(" START\tORG\t7000H\r"), ...lineNumber(20), ...bytes(" \tRET\r"),
            ...lineNumber(30), ...bytes(" \tEND\tSTART\r"), 0x1A]);
        expect(sourceLines(binary)).to.eql({
            lines: ["START  ORG     7000H", "       RET", "       END     START"],
            error: undefined,
        });
    });

    it("reports a damaged EDTASM file", () => {
        const binary = new Uint8Array([0xD3, ...bytes("TEST  "),
            ...lineNumber(10), ...bytes(" \tRET\r"), ...bytes("GARBAGE\r"), 0x1A]);
        expect(sourceLines(binary).error).to.not.be.undefined;
    });
});
