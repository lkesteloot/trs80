import {describe, expect, it} from "vitest";
import {
    BootLoader, bootLoaderNameToString, bootLoaderToString, makeBootLoaderName, matchBootLoader,
} from "./BootLoader.js";

/**
 * Make a 256-byte sector with these bytes at this offset.
 */
function sectorWith(offset: number, bytes: number[]): Uint8Array {
    const sector = new Uint8Array(256);
    sector.set(bytes, offset);
    return sector;
}

const FREHD_HANDSHAKE = [0xD3, 0xC5, 0xDB, 0xC4, 0xFE, 0xFE];

describe("matchBootLoader", () => {
    it("finds FreHD's handshake anywhere in the sector, with the model byte before it", () => {
        const found = matchBootLoader(sectorWith(0x40, [0x3E, 0x03, ...FREHD_HANDSHAKE]));
        expect(found?.loader).to.equal(BootLoader.FREHD);
        expect(found?.model).to.equal(3);
    });

    it("finds FreHD's handshake with no model byte before it", () => {
        const found = matchBootLoader(sectorWith(0x40, [0x00, 0x01, ...FREHD_HANDSHAKE]));
        expect(found?.loader).to.equal(BootLoader.FREHD);
        expect(found?.model).to.be.undefined;
        // At the very start of the sector there's no room for a model byte.
        expect(matchBootLoader(sectorWith(0, FREHD_HANDSHAKE))?.model).to.be.undefined;
    });

    it("finds FreHD's handshake at the end of the sector", () => {
        expect(matchBootLoader(sectorWith(250, FREHD_HANDSHAKE))?.loader).to.equal(BootLoader.FREHD);
    });

    it("needs the whole handshake", () => {
        expect(matchBootLoader(sectorWith(0x40, [0xD3, 0xC5, 0xDB, 0xC4, 0xFE, 0xFD]))).to.be.undefined;
    });

    it("finds BFLOADER by its opening, whatever the directory cylinder", () => {
        const opening = [0x00, 0xFE, 0x11, 0x31, 0xFC, 0x41, 0xCD, 0xC9, 0x01, 0xF3, 0x21, 0xEC, 0x37, 0x36, 0xD0,
            0xCD, 0xA5, 0x42];
        expect(matchBootLoader(sectorWith(0, opening))?.loader).to.equal(BootLoader.BFLOADER);
        opening[2] = 0x20;
        expect(matchBootLoader(sectorWith(0, opening))?.loader).to.equal(BootLoader.BFLOADER);
    });

    it("finds nothing in a blank sector", () => {
        expect(matchBootLoader(new Uint8Array(256))).to.be.undefined;
    });
});

describe("bootLoaderToString", () => {
    it("shows the loader's name", () => {
        expect(bootLoaderToString(BootLoader.FREHD)).to.equal("FreHD");
        expect(bootLoaderToString(BootLoader.BFLOADER)).to.equal("Big Five BFLOADER");
        expect(bootLoaderNameToString(makeBootLoaderName(BootLoader.FREHD))).to.equal("FreHD");
        expect(bootLoaderNameToString(makeBootLoaderName(BootLoader.FREHD, "1.0"))).to.equal("FreHD 1.0");
    });
});
