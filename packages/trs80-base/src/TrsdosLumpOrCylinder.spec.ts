import {describe, expect, it} from "vitest";
import {makeBlankFloppy} from "./DmkBuilder.js";
import {type DmkFloppyDisk} from "./DmkFloppyDisk.js";
import {SectorPosition} from "./FloppyDisk.js";
import {SectorOverlay} from "./SectorOverlay.js";
import {LDOS_DD_TRACK_LAYOUT, TRSDOS_23_TRACK_LAYOUT} from "./TrackLayout.js";
import {decodeTrsdos, hashForFilename, type Trsdos, TRSDOS_BLANK_PASSWORD_HASH} from "./Trsdos.js";

/**
 * Decode a disk through an overlay, failing the test if it doesn't decode.
 */
function decode(disk: DmkFloppyDisk): Trsdos {
    const trsdos = decodeTrsdos(new SectorOverlay(disk));
    if (trsdos === undefined) {
        throw new Error("The test disk doesn't decode");
    }
    return trsdos;
}

describe("a directory that is at a whole cylinder and at a whole NEWDOS/80 lump", () => {
    /** Where a sector is on a two-sided disk of 18 sectors per track, numbered from 0, counting from cylinder 1. */
    const at = (linear: number) =>
        SectorPosition.make(1 + Math.floor(linear/36), Math.floor(linear/18) % 2, linear % 18);

    /** The first directory sector: lump 48 of 6 granules of 5 sectors, and the start of cylinder 41. */
    const DIR = 48*30;

    /**
     * A disk as G-DOS makes it for an 80-track drive: cylinder 0 in single density, then 80 cylinders in double
     * density, two-sided, with a directory of 6 granules. GAME/CMD is at number 3, granule 0. That is sector 90
     * counting in lumps from cylinder 1, which has 0x4C bytes, and the start of cylinder 3 in cylinders, which has 0x43.
     *
     * @param bootDir the directory's number in the boot sector.
     */
    function makeDisk(bootDir: number): DmkFloppyDisk {
        const disk = makeBlankFloppy(LDOS_DD_TRACK_LAYOUT, 81, 2, {cylinder0Layout: TRSDOS_23_TRACK_LAYOUT});
        if (disk === undefined) {
            throw new Error("Can't make the test disk");
        }
        const overlay = new SectorOverlay(disk);
        const boot = new Uint8Array(256);
        boot.set([0x00, 0xFE, bootDir]);
        overlay.writeSector(SectorPosition.make(0, 0, 0), boot);

        const gat = new Uint8Array(256).fill(0xFF);
        gat.fill(0xC0, 0, 96);
        gat[0] = 0xFF;
        gat[3] = 0xC1;
        gat[41] = 0xFF;
        gat[48] = 0xFF;
        gat.set([..."TESTDISK00/00/00"].map(c => c.charCodeAt(0)), 0xD0);
        gat[0xE0] = 0x0D;
        const hit = new Uint8Array(256);
        const sectors = Array.from({length: 28}, () => new Uint8Array(256));
        const blank = [TRSDOS_BLANK_PASSWORD_HASH & 0xFF, TRSDOS_BLANK_PASSWORD_HASH >> 8];
        // The name, the slot (GAME/CMD's is in the last granule of the directory), the flags, the sectors, and the extent.
        const files: [string, number, number, number, number, number][] = [
            ["GDOS    SYS", 0x00, 0x58, 5, 0, 1],
            ["INHALT  SYS", 0x01, 0x58, 10, bootDir, 6],
            ["GAME    CMD", 0x5A, 0x10, 5, 3, 1],
        ];
        for (const [rawName, dec, flags, sectorCount, lump, granuleCount] of files) {
            const entry = new Uint8Array(32).fill(0xFF);
            entry.set([flags, 0x20, 0, 0, 0, ...[...rawName].map(c => c.charCodeAt(0)), ...blank, ...blank,
                sectorCount, 0, lump, granuleCount - 1]);
            sectors[dec & 0x1F].set(entry, (dec >> 5)*32);
            hit[dec] = hashForFilename(rawName);
        }
        overlay.writeSector(at(DIR), gat);
        overlay.writeSector(at(DIR + 1), hit);
        sectors.forEach((bytes, i) => overlay.writeSector(at(DIR + 2 + i), bytes));
        for (let i = 0; i < 5; i++) {
            overlay.writeSector(at(90 + i), new Uint8Array(256).fill(0x4C));
            overlay.writeSector(SectorPosition.make(3, 0, i), new Uint8Array(256).fill(0x43));
        }
        overlay.commit();
        return disk;
    }

    it.each([
        {what: "lumps", bootDir: 48, sectorsPerGranule: 5, fill: 0x4C},
        {what: "cylinders", bootDir: 41, sectorsPerGranule: 6, fill: 0x43},
    ])("is read in $what when that is what the boot sector names", ({bootDir, sectorsPerGranule, fill}) => {
        const trsdos = decode(makeDisk(bootDir));
        expect(trsdos.dirLumpNumber).to.equal(bootDir);
        expect(trsdos.sectorsPerGranule).to.equal(sectorsPerGranule);
        const game = trsdos.getDirEntries(true).find(dirEntry => dirEntry.getFilename("/") === "GAME/CMD");
        expect(game === undefined ? undefined : trsdos.readFile(game)).to.eql(new Uint8Array(5*256).fill(fill));
    });
});
