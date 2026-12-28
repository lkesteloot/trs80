import fs from "fs";
import os from "os";
import path from "path";
import {
    decodeTrsdos, type DmkFloppyDisk, formatTrsdosDataDisk, parseTrsdosFilename, removeDmkId, SectorOverlay, SectorPosition,
    TrsdosFormatDos, TrsdosRuleSet, TrsdosWriter,
} from "trs80-base";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {sectors, sectorsJsonInfiles} from "./sectors.js";

/** The sectors on a track of the test disk, which is TRSDOS 2.3's. */
const SECTOR_NUMBERS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

describe("sectors --bad on a disk with lost cylinders", () => {
    let dir = "";
    let imagePathname = "";
    let floppy: DmkFloppyDisk;
    /** The cylinders that BIG/DAT is on. */
    let fileCylinders: number[] = [];

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-sectors-"));
        imagePathname = path.join(dir, "test.dmk");
        const blank = formatTrsdosDataDisk({dos: TrsdosFormatDos.TRSDOS_2_3, cylinders: 35, sides: 1});
        if (typeof blank === "string") {
            throw new Error(blank);
        }
        floppy = blank;

        // A file of more than one cylinder.
        const overlay = new SectorOverlay(floppy);
        const writer = new TrsdosWriter(decodeTrsdos(overlay)!, TrsdosRuleSet.TRSDOS_2);
        const filename = parseTrsdosFilename("BIG/DAT");
        if (typeof filename === "string") {
            throw new Error(filename);
        }
        writer.addFile(filename, new Uint8Array(25*256).fill(0x41));
        writer.flush();
        overlay.commit();
        const trsdos = decodeTrsdos(floppy)!;
        const positions = [... trsdos.getFileSectorPositions(trsdos.getDirEntries(false)[0])];
        fileCylinders = [... new Set(positions.map(position => position.cylinderNumber))];
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    /**
     * Write the image without these sectors of a cylinder.
     */
    function loseSectors(cylinder: number, sectorNumbers: number[]): void {
        for (const sectorNumber of sectorNumbers) {
            floppy = removeDmkId(floppy, SectorPosition.make(cylinder, 0, sectorNumber));
        }
        fs.writeFileSync(imagePathname, floppy.binary);
    }

    /**
     * What "sectors --bad" prints for the image.
     */
    function badText(): string[] {
        const spy = vi.spyOn(console, "log").mockImplementation(() => {});
        try {
            sectors(imagePathname, false, true, false);
            return spy.mock.calls.map(args => args.join(" "));
        } finally {
            spy.mockRestore();
        }
    }

    it("lists every sector of a cylinder that a file uses, as it does when only some are lost", () => {
        // The file fills this one. Its first cylinder is 0, which is only partly its own.
        const cylinder = fileCylinders[1];
        loseSectors(cylinder, SECTOR_NUMBERS.slice(1));
        const [partlyLost] = sectorsJsonInfiles([imagePathname], false, true, false);
        expect(partlyLost.sectors.map(sector => sector.sector)).to.eql(SECTOR_NUMBERS.slice(1));

        loseSectors(cylinder, [0]);
        const [lost] = sectorsJsonInfiles([imagePathname], false, true, false);
        expect(lost.sectors).to.eql(SECTOR_NUMBERS.map(sector =>
            ({cylinder, side: 0, sector, missing: true, outsideUsualNumbers: false, files: ["BIG.DAT"]})));

        const lines = badText();
        expect(lines).to.include(`Cylinder ${cylinder}, side 0, sector 0: missing`);
        expect(lines.filter(line => line === "File at this sector: BIG.DAT").length).to.equal(SECTOR_NUMBERS.length);
    });

    it("lists a cylinder that no file uses if a later one has sectors", () => {
        loseSectors(33, SECTOR_NUMBERS);
        const [infile] = sectorsJsonInfiles([imagePathname], false, true, false);
        expect(infile.sectors.map(sector => sector.cylinder)).to.eql(SECTOR_NUMBERS.map(() => 33));
        expect(infile.sectors.every(sector => sector.missing && sector.files.length === 0)).to.equal(true);
    });

    it("takes empty cylinders at the end for ones that were never formatted", () => {
        loseSectors(33, SECTOR_NUMBERS);
        loseSectors(34, SECTOR_NUMBERS);
        expect(sectorsJsonInfiles([imagePathname], false, true, false)).to.eql([]);
        expect(badText()).to.eql([]);
    });
});
