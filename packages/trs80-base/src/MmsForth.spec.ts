import {describe, expect, it} from "vitest";
import {Density, FloppyDisk, FloppyDiskGeometry, SectorData, SectorInfo, SectorPosition} from "./FloppyDisk.js";
import {decodeFloppyFileSystem} from "./FloppyFileSystem.js";
import {decodeMmsForth, MmsForth, mmsForthTextToHost} from "./MmsForth.js";

const SECTOR_SIZE = 256;

/**
 * Where a model's disks have their sectors, written out here so that the tests don't depend on the decoder's table.
 */
interface TestLayout {
    density: Density;
    sectorsPerTrack: number;
    firstSectorNumber: number;
}

const MODEL_I: TestLayout = { density: Density.SINGLE, sectorsPerTrack: 10, firstSectorNumber: 0 };
const MODEL_III: TestLayout = { density: Density.DOUBLE, sectorsPerTrack: 18, firstSectorNumber: 1 };

/**
 * A formatted MMSFORTH disk whose sectors are kept in a map.
 */
class MemoryFloppyDisk extends FloppyDisk {
    public readonly className = "MemoryFloppyDisk";
    private readonly geometry: FloppyDiskGeometry;
    private readonly sectors = new Map<string, SectorData>();

    /**
     * @param tracks the layout of each cylinder.
     * @param stamp what FORMAT writes at the end of each sector.
     */
    constructor(tracks: TestLayout[], stamp = " MMSFORTH (c) 1981 Miller Microcomputer Services") {
        super(new Uint8Array(0), undefined, []);

        const sectorInfos: SectorInfo[] = [];
        tracks.forEach((layout, cylinder) => {
            for (let i = 0; i < layout.sectorsPerTrack; i++) {
                const position = SectorPosition.make(cylinder, 0, layout.firstSectorNumber + i);
                sectorInfos.push(new SectorInfo(position, layout.density, SECTOR_SIZE));
                const data = new Uint8Array(SECTOR_SIZE).fill(0xE5);
                data.set(new TextEncoder().encode(stamp), 208);
                this.sectors.set(position.key(), new SectorData(data, position, layout.density));
            }
        });
        this.geometry = FloppyDiskGeometry.make(tracks.length, 1, sectorInfos)!;
    }

    public getDescription(): string {
        return "Test floppy";
    }

    public getGeometry(): FloppyDiskGeometry {
        return this.geometry;
    }

    public readSector(sectorPosition: SectorPosition): SectorData | undefined {
        return this.sectors.get(sectorPosition.key());
    }

    /**
     * Put bytes at the start of a sector.
     */
    public setBytes(cylinder: number, sectorNumber: number, bytes: ArrayLike<number>, offset = 0): void {
        this.sectors.get(SectorPosition.make(cylinder, 0, sectorNumber).key())!.data.set(bytes, offset);
    }

    /**
     * Make a sector unreadable, though the geometry still has it.
     */
    public removeSector(cylinder: number, sectorNumber: number): void {
        this.sectors.delete(SectorPosition.make(cylinder, 0, sectorNumber).key());
    }
}

/**
 * The layout of each cylinder of a disk that's the same all over.
 */
function makeTracks(layout: TestLayout, count: number): TestLayout[] {
    return new Array<TestLayout>(count).fill(layout);
}

/**
 * The bytes of an ASCII string.
 */
function ascii(s: string): Uint8Array {
    return new TextEncoder().encode(s);
}

/**
 * Make the boot section of a Model I system disk that loads the given number of sectors.
 */
function writeModelIBoot(disk: MemoryFloppyDisk, sectorCount: number): void {
    disk.setBytes(0, 0, [0xC3, 0x7C, 0x42, 0x00, 0x43, 0x00, 0x01, sectorCount]);
    // The banner runs from the first sector into the second.
    disk.setBytes(0, 0, ascii("MMSFORTH SYSTEM\rV2.0  S/N ###### Model I\rCopyright (c) 19"), 199);
    disk.setBytes(0, 1, ascii("81 by"));
}

describe("MMSFORTH", () => {
    it("reads a Model I data disk", () => {
        const disk = new MemoryFloppyDisk(makeTracks(MODEL_I, 35));
        // Block 40 is sectors 162 to 165 of the disk.
        disk.setBytes(16, 2, ascii("( DIRECTORY )".padEnd(64) + "HELLO".padEnd(192)));
        for (let sector = 3; sector <= 5; sector++) {
            disk.setBytes(16, sector, ascii(" ".repeat(256)));
        }
        const mmsForth = decodeMmsForth(disk)!;
        expect(mmsForth.nameAndVersion).to.equal("MMSFORTH");
        expect(mmsForth.blockCount).to.equal(87);
        expect(mmsForth.blocks.map(block => block.getFilename("."))).to.eql(["BLOCK040.FTH"]);
        expect(mmsForth.blocks[0].title).to.equal("( DIRECTORY )");
        expect(mmsForth.getFileSectorPositions(mmsForth.blocks[0]).map(p => p.key())).to.eql(
            [2, 3, 4, 5].map(sector => SectorPosition.make(16, 0, sector).key()));
        const text = new TextDecoder().decode(mmsForthTextToHost(mmsForth.readFile(mmsForth.blocks[0])));
        expect(text).to.equal("( DIRECTORY )\nHELLO\n" + "\n".repeat(14));
        expect(decodeFloppyFileSystem(disk)).to.be.instanceOf(MmsForth);
    });

    it("doesn't guess what a block is from its contents", () => {
        const disk = new MemoryFloppyDisk(makeTracks(MODEL_I, 35));
        // Block 40, source text that could be a BASIC program.
        const lines = ["10 PRINT 1", "20 GOTO 10"].map(line => line.padEnd(64)).join("");
        disk.setBytes(16, 2, ascii(lines.padEnd(256)));
        for (let sector = 3; sector <= 5; sector++) {
            disk.setBytes(16, sector, ascii(" ".repeat(256)));
        }
        // Block 41, code that could be a CMD program: a byte to load at 0x5200, and a transfer address.
        disk.setBytes(16, 6, [0x01, 0x03, 0x00, 0x52, 0xC9, 0x02, 0x02, 0x00, 0x52]);
        const mmsForth = decodeMmsForth(disk)!;
        expect(mmsForth.blocks.map(block => block.toTrs80File(mmsForth.readFile(block)).className)).to.eql(
            ["TextFile", "RawBinaryFile"]);
    });

    it("has the number of blocks in the manual", () => {
        expect(decodeMmsForth(new MemoryFloppyDisk(makeTracks(MODEL_I, 40)))!.blockCount).to.equal(99);
        expect(decodeMmsForth(new MemoryFloppyDisk(makeTracks(MODEL_III, 40)))!.blockCount).to.equal(179);
    });

    it("tells the compiled system from the rest", () => {
        const disk = new MemoryFloppyDisk(makeTracks(MODEL_I, 35));
        // Sectors 1 to 48, so to the middle of block 11.
        writeModelIBoot(disk, 48);
        disk.setBytes(4, 6, [1, 2, 3]);   // Block 11.
        disk.setBytes(5, 0, [1, 2, 3]);   // Block 12.
        const mmsForth = decodeMmsForth(disk)!;
        expect(mmsForth.nameAndVersion).to.equal("MMSFORTH 2.0");
        expect(mmsForth.getDirEntries(true).map(block => block.getFilename("/"))).to.eql(["BLOCK011/BIN", "BLOCK012/BIN"]);
        expect(mmsForth.getDirEntries(false).map(block => block.blockNumber)).to.eql([12]);
    });

    it("reads a Model III system disk", () => {
        const disk = new MemoryFloppyDisk(makeTracks(MODEL_III, 40));
        disk.setBytes(0, 1, [0xC3, 0xB4, 0x43, 0x00, 0x44, 0x00, 0x02, 48]);
        disk.setBytes(0, 2, ascii("MMSFORTH SYSTEM\rV2.0  S/N ###### Model III"), 16);
        // Block 40 starts at sector 162 of the disk, the first of cylinder 9.
        disk.setBytes(9, 1, [1, 2, 3]);
        const mmsForth = decodeMmsForth(disk)!;
        expect(mmsForth.layout.model).to.equal(3);
        expect(mmsForth.blocks.map(block => block.blockNumber)).to.eql([40]);
    });

    it("ignores tracks left by an earlier format", () => {
        const disk = new MemoryFloppyDisk([...makeTracks(MODEL_I, 35), ...makeTracks(MODEL_III, 6)]);
        expect(decodeMmsForth(disk)!.blockCount).to.equal(87);
    });

    it("reports a missing sector", () => {
        const disk = new MemoryFloppyDisk(makeTracks(MODEL_I, 35));
        disk.removeSector(16, 3);
        const mmsForth = decodeMmsForth(disk)!;
        expect(mmsForth.blocks.map(block => block.blockNumber)).to.eql([40]);
        expect(mmsForth.readFileWithDamage(mmsForth.blocks[0]).damage.missingSectors).to.have.lengthOf(1);
    });

    it("leaves other disks alone", () => {
        // Formatted by something else.
        expect(decodeMmsForth(new MemoryFloppyDisk(makeTracks(MODEL_I, 35), ""))).to.equal(undefined);
        // The boot code without the name, and the name without the boot code.
        const code = new MemoryFloppyDisk(makeTracks(MODEL_I, 35), "");
        code.setBytes(0, 0, [0xC3, 0x7C, 0x42, 0x00, 0x43, 0x00, 0x01, 48]);
        expect(decodeMmsForth(code)).to.equal(undefined);
        const name = new MemoryFloppyDisk(makeTracks(MODEL_I, 35), "");
        name.setBytes(0, 0, ascii("MMSFORTH SYSTEM"));
        expect(decodeMmsForth(name)).to.equal(undefined);
    });
});
