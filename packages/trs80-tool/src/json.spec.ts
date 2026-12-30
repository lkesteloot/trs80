import {decodeTrs80File} from "trs80-base";
import {describe, expect, it} from "vitest";
import {contentTypeOf} from "./json.js";

describe("contentTypeOf", () => {
    it("tells text from other files that aren't programs", () => {
        const text = Uint8Array.from("BASIC\rRUN \"MENU\"\r", ch => ch.charCodeAt(0));
        expect(contentTypeOf(decodeTrs80File(text, {filename: "START.BLD"}))).to.equal("text");
        expect(contentTypeOf(decodeTrs80File(Uint8Array.from([0xFE, 0x11, 0x3E, 0x00])))).to.equal("binary");
        expect(contentTypeOf(decodeTrs80File(new Uint8Array(0)))).to.equal("binary");
    });
});
