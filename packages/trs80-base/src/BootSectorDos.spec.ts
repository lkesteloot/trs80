import {describe, expect, it} from "vitest";
import {BootSectorDos, matchBootSectorDos} from "./Trsdos.js";

/**
 * Make a 256-byte boot sector that starts with the given hex bytes, with 0x55 for each "xx".
 */
function makeSector(prefix: string): Uint8Array {
    const sector = new Uint8Array(256);
    prefix.split(" ").forEach((b, i) => sector[i] = b === "xx" ? 0x55 : parseInt(b, 16));
    return sector;
}

describe("matchBootSectorDos for RAPIDOS", () => {
    it("gives the system value for each system disk prefix", () => {
        expect(matchBootSectorDos(makeSector("FE xx AF 32 EB 43"))).to.equal(BootSectorDos.RAPIDOS_3);
        expect(matchBootSectorDos(makeSector("00 FE xx 3E 82 D3 84"))).to.equal(BootSectorDos.RAPIDOS_4);
    });

    it("gives the stub value for each data disk prefix", () => {
        expect(matchBootSectorDos(makeSector("FE xx 21 10 43 11 00 3C 01 11 00 ED B0 C3 0D 43")))
            .to.equal(BootSectorDos.RAPIDOS_3_STUB);
        expect(matchBootSectorDos(makeSector("00 FE xx 21 11 43 11 00 3C 01 11 00 ED B0 C3 0E 43")))
            .to.equal(BootSectorDos.RAPIDOS_4_STUB);
    });
});

describe("matchBootSectorDos for DOSPLUS's data disk stub", () => {
    it("finds both the Model III form (at 4300h) and the Model I form (at 4200h)", () => {
        expect(matchBootSectorDos(makeSector("00 FE xx 06 0C 21 13 43 7E 23 CD 33 00 10 F9 CD 49 00 76")))
            .to.equal(BootSectorDos.DOSPLUS_3);
        expect(matchBootSectorDos(makeSector("F3 FE xx 06 0D 21 13 42 7E 23 CD 33 00 10 F9 CD 49 00 76")))
            .to.equal(BootSectorDos.DOSPLUS_3);
    });
});
