import {describe, expect, it} from "vitest";
import {makeBlankFloppy} from "./DmkBuilder.js";
import {decodeDmkFloppyDisk, DmkFloppyDisk} from "./DmkFloppyDisk.js";
import {SectorData, SectorPosition} from "./FloppyDisk.js";
import {SectorOverlay} from "./SectorOverlay.js";
import {TRSDOS_13_TRACK_LAYOUT, TRSDOS_23_TRACK_LAYOUT, type TrackLayout} from "./TrackLayout.js";
import {decodeTrsdos, type Trsdos} from "./Trsdos.js";
import {parseTrsdosFilename} from "./TrsdosFilename.js";
import {formatTrsdosDataDisk, TrsdosFormatDos} from "./TrsdosFormat.js";
import {TrsdosRuleSet} from "./TrsdosRuleSet.js";
import {evaluateTrsdosWriteGate, TrsdosWriteAccess} from "./TrsdosWriteGate.js";
import {TrsdosWriter} from "./TrsdosWriter.js";

/** The cylinder whose track the tests damage. */
const CYLINDER = 5;

/**
 * A copy of a one-sided disk where one sector has a bad CRC in its ID field or its data field.
 *
 * @param sectorNumber the sector, or undefined for the first on the track.
 */
function damageCrc(disk: DmkFloppyDisk, field: "id" | "data", cylinder: number, sectorNumber?: number): DmkFloppyDisk {
    const binary = new Uint8Array(disk.binary);
    const sector = decodeDmkFloppyDisk(binary, {requireBootTrack: true})!.tracks[cylinder].sectors
        .find(candidate => sectorNumber === undefined || candidate.getSectorNumber() === sectorNumber)!;
    const stride = sector.getByteStride();
    // The ID field's CRC is its sixth and seventh byte. The data field's first data byte is at dataIndex.
    const begin = sector.track.offset + sector.offset + (field === "id" ? 5 : sector.dataIndex!)*stride;
    for (let i = 0; i < stride; i++) {
        binary[begin + i] ^= 0xFF;
    }
    return decodeDmkFloppyDisk(binary, {requireBootTrack: true})!;
}

/**
 * A blank disk where the first sector of one track has a bad CRC in its ID field or its data field.
 */
function withBadCrc(layout: TrackLayout, field: "id" | "data"): DmkFloppyDisk {
    return damageCrc(makeBlankFloppy(layout, 10, 1)!, field, CYLINDER);
}

describe.each([
    ["single", TRSDOS_23_TRACK_LAYOUT],
    ["double", TRSDOS_13_TRACK_LAYOUT],
])("a DMK sector with a CRC error, %s density", (_, layout) => {
    it("can't be written if the error is in its ID field", () => {
        const floppy = withBadCrc(layout, "id");
        const sector = floppy.tracks[CYLINDER].sectors[0];
        const position = SectorPosition.make(CYLINDER, 0, sector.getSectorNumber());

        expect(sector.hasValidIdCrc()).to.equal(false);
        expect(floppy.sectorWriteProblem(position)).to.contain("its ID field has a CRC error");
        const data = new SectorData(new Uint8Array(sector.getSectorSize()), position, sector.density);
        expect(() => floppy.writeSector(position, data)).to.throw(/its ID field has a CRC error/);
    });

    it("can be written if the error is in its data, which the write replaces", () => {
        const floppy = withBadCrc(layout, "data");
        const sector = floppy.tracks[CYLINDER].sectors[0];
        const position = SectorPosition.make(CYLINDER, 0, sector.getSectorNumber());

        expect(floppy.readSector(position)?.crcError).to.equal(true);
        expect(floppy.sectorWriteProblem(position)).to.equal(undefined);
        floppy.writeSector(position, new SectorData(new Uint8Array(sector.getSectorSize()), position, sector.density));
        expect(decodeDmkFloppyDisk(floppy.binary, {requireBootTrack: true})!.readSector(position)?.crcError).to.equal(false);
    });
});

describe("a TRSDOS 1.3 disk with a bad ID CRC in its directory", () => {
    const DIR_CYLINDER = 17;

    /**
     * Decode a blank data disk whose directory cylinder has a bad ID CRC in one sector.
     */
    function decodeWithBadDirSector(sectorNumber: number): Trsdos {
        const disk = formatTrsdosDataDisk({
            dos: TrsdosFormatDos.TRSDOS_1_3, cylinders: 40, sides: 1, date: new Date(1983, 4, 17),
        });
        if (typeof disk === "string") {
            throw new Error(disk);
        }
        return decodeTrsdos(new SectorOverlay(damageCrc(disk, "id", DIR_CYLINDER, sectorNumber)))!;
    }

    it("puts new entries in the sectors that can be written", () => {
        // Sector 3 is the first after the GAT and the HIT, so its slots would be the first ones given out.
        const trsdos = decodeWithBadDirSector(3);
        expect(evaluateTrsdosWriteGate(trsdos).access).to.equal(TrsdosWriteAccess.WRITABLE);

        const writer = new TrsdosWriter(trsdos, TrsdosRuleSet.TRSDOS_1_3);
        const names = ["ONE/DAT", "TWO/DAT", "THREE/DAT", "FOUR/DAT", "FIVE/DAT", "SIX/DAT"];
        for (const name of names) {
            const filename = parseTrsdosFilename(name);
            if (typeof filename === "string") {
                throw new Error(filename);
            }
            writer.addFile(filename, new Uint8Array(300).fill(0x42));
        }
        const after = writer.flush();
        expect(after.getDirEntries(true).map(dirEntry => dirEntry.getFilename("/"))).to.eql(names);
        for (const slot of after.getDirectory().slots) {
            expect(after.getDirEntryLocation(slot.hitIndex).sectorPosition.sectorNumber).to.be.greaterThan(3);
        }
    });

    it("is read-only if it's in the GAT or the HIT", () => {
        for (const sectorNumber of [1, 2]) {
            const gate = evaluateTrsdosWriteGate(decodeWithBadDirSector(sectorNumber));
            expect(gate.access).to.equal(TrsdosWriteAccess.READ_ONLY);
        }
    });
});
