import {describe, expect, it} from "vitest";
import {CMD_YANKED_LOAD_BLOCK, CmdCopyrightChunk, cmdChunkTypeToLabel} from "./CmdProgram.js";

describe("cmdChunkTypeToLabel", () => {
    it("names the types that we know", () => {
        expect(cmdChunkTypeToLabel(CMD_YANKED_LOAD_BLOCK)).to.equal("Yanked load block");
        expect(cmdChunkTypeToLabel(0x1B)).to.equal("Unknown type");
    });
});

describe("CmdCopyrightChunk", () => {
    it("shows its text on one line", () => {
        const chunk = CmdCopyrightChunk.fromText("Copyright 1984\r\nby Someone\x03");
        expect(chunk.getDisplayText()).to.equal("Copyright 1984 by Someone");
        expect(chunk.text).to.contain("\r");
    });
});
