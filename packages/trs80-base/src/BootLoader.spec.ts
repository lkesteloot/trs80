import {describe, expect, it} from "vitest";
import {
    BootLoader, bootLoaderNameToString, bootLoaderToString, findSystemFileBootLoader, makeBootLoaderName,
    matchBootLoader, textSignsOnKimWattFileTransfer,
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

    it("finds each of Kim Watt's four boot sector openings, whatever the directory cylinder", () => {
        const openings = [
            [0x00, 0xFE, 0x11, 0xCD, 0xC9, 0x01, 0x11, 0x34, 0x12, 0x2E, 0xFF, 0xD9, 0xCD, 0x51, 0x42, 0x3D, 0x28, 0x23,
                0x3D, 0x28, 0x10, 0xFE, 0x1E, 0xD2],
            [0x00, 0xFE, 0x11, 0xCD, 0xF6, 0x42, 0x2E, 0xFF, 0xD9, 0xCD, 0x4E, 0x42, 0x3D, 0x28, 0x23, 0x3D, 0x28, 0x10,
                0xFE, 0x1E, 0xD2],
            [0x00, 0xFE, 0x11, 0xF3, 0x11, 0x00, 0x01, 0x2E, 0xFF, 0xD9, 0xCD, 0x51, 0x42, 0xFE, 0x01, 0x28, 0x24, 0xFE,
                0x02, 0x28, 0x10, 0xFE],
            [0x00, 0xFE, 0x11, 0x31, 0x00, 0x42, 0x21, 0x43, 0x42, 0xCD, 0xC9, 0x01, 0x01, 0xFF, 0x4D, 0x11, 0x05, 0x00,
                0xD9, 0x18, 0x45],
        ];
        for (const opening of openings) {
            expect(matchBootLoader(sectorWith(0, opening))?.loader).to.equal(BootLoader.KIM_WATT_BOOT);
            opening[2] = 0x22;
            expect(matchBootLoader(sectorWith(0, opening))?.loader).to.equal(BootLoader.KIM_WATT_BOOT);
        }
    });

    it("finds nothing in a blank sector", () => {
        expect(matchBootLoader(new Uint8Array(256))).to.be.undefined;
    });
});

describe("bootLoaderToString", () => {
    it("shows the loader's name", () => {
        expect(bootLoaderToString(BootLoader.FREHD)).to.equal("FreHD");
        expect(bootLoaderToString(BootLoader.BFLOADER)).to.equal("Big Five BFLOADER");
        expect(bootLoaderToString(BootLoader.SUPERMOVE)).to.equal("SuperMOVE");
        expect(bootLoaderToString(BootLoader.KIM_WATT_FILE_TRANSFER)).to.equal("Kim Watt's File Transfer Utility");
        expect(bootLoaderToString(BootLoader.KIM_WATT_BOOT)).to.equal("Kim Watt's boot loader");
        expect(bootLoaderToString(BootLoader.ZIPCOPY)).to.equal("ZIPCOPY");
        expect(bootLoaderNameToString(makeBootLoaderName(BootLoader.FREHD))).to.equal("FreHD");
        expect(bootLoaderNameToString(makeBootLoaderName(BootLoader.FREHD, "1.0"))).to.equal("FreHD 1.0");
    });
});

describe("findSystemFileBootLoader", () => {
    it("finds SuperMOVE's sign-on for each model", () => {
        for (const model of ["I", "III"]) {
            expect(findSystemFileBootLoader(["x", `...SuperMOVE - Mod ${model} Transfer Utility...`])?.loader)
                .to.equal(BootLoader.SUPERMOVE);
        }
    });

    it("finds the LDOS File Transfer Utility's sign-on", () => {
        expect(findSystemFileBootLoader(["LDOS File Transfer Utility  **  by Kim Watt"])?.loader)
            .to.equal(BootLoader.KIM_WATT_FILE_TRANSFER);
    });

    it("prefers SuperMOVE when both are there, and finds nothing otherwise", () => {
        expect(findSystemFileBootLoader(["LDOS File Transfer Utility ** by Kim Watt",
            "SuperMOVE - Mod III Transfer Utility"])?.loader).to.equal(BootLoader.SUPERMOVE);
        expect(findSystemFileBootLoader(["LDOS, DOSPLUS, MULTIDOS use COPY"])).to.be.undefined;
    });
});

describe("findSystemFileBootLoader and ZIPCOPY", () => {
    it("finds ZIPCOPY with its version", () => {
        const found = findSystemFileBootLoader(["ZIPCOPY 3.0 - (c) 1991 David Goben  Disk File Transfer Utility"]);
        expect(found?.loader).to.equal(BootLoader.ZIPCOPY);
        expect(found && bootLoaderNameToString(found)).to.equal("ZIPCOPY 3.0");
    });

    it("needs ZIPCOPY's whole sign-on", () => {
        expect(findSystemFileBootLoader(["ZIPCOPY 3.0 - something else"])).to.be.undefined;
    });
});

describe("textSignsOnKimWattFileTransfer", () => {
    it("needs both phrases, in any case", () => {
        expect(textSignsOnKimWattFileTransfer("FILE TRANSFER UTILITY ... by Kim Watt")).to.equal(true);
        expect(textSignsOnKimWattFileTransfer("File Transfer Utility III ... BY KIM WATT")).to.equal(true);
        expect(textSignsOnKimWattFileTransfer("FILE TRANSFER UTILITY")).to.equal(false);
        expect(textSignsOnKimWattFileTransfer("by Kim Watt")).to.equal(false);
        expect(textSignsOnKimWattFileTransfer("MAKE-80 Version 1.2 by Kim Watt")).to.equal(false);
    });

    it("finds a sign-on whose name is cut by a sector end or has control characters before it", () => {
        expect(textSignsOnKimWattFileTransfer("File Transfer Utility III  **  -  by Kim Wa")).to.equal(true);
        expect(textSignsOnKimWattFileTransfer("FILE TRANSFER UTILITY I  **  -  by\x1B\x5B Kim Watt")).to.equal(true);
    });

    it("ignores bit 7 of every character", () => {
        const high = [..."FILE TRANSFER UTILITY, by Kim Watt"].map(c => String.fromCharCode(c.charCodeAt(0) | 0x80)).join("");
        expect(textSignsOnKimWattFileTransfer(high)).to.equal(true);
    });
});
