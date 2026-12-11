import {describe, expect, it} from "vitest";
import {BootTrackDos, BootTrackDosKind, bootTrackDosKindToString, decodeBootTrackDos} from "./BootTrackDos.js";
import {Density, FloppyDisk, FloppyDiskGeometry, SectorData, SectorInfo, SectorPosition} from "./FloppyDisk.js";
import {decodeFloppyFileSystem} from "./FloppyFileSystem.js";
import {MicroDos} from "./MicroDos.js";

const CYLINDER_COUNT = 40;
const SECTOR_SIZE = 256;

// The boot sector code that each DOS starts with.
const MICRODOS_PREFIX = [0xFE, 0x00, 0x31, 0xFC, 0x41, 0xCD, 0xC9, 0x01, 0x01, 0x00, 0x43, 0x11, 0xEC, 0x37];
const OS_80_III_PREFIX = [0xFE, 0x00, 0x3E, 0xD0, 0xD3, 0xF0, 0x3E, 0xC3, 0x32, 0x49, 0x40, 0x21, 0x7C, 0x43];

/**
 * A single-sided floppy kept in memory, with sectors numbered from 0 and filled with 0xE5.
 */
class MemoryFloppyDisk extends FloppyDisk {
    public readonly className = "MemoryFloppyDisk";
    private readonly geometry: FloppyDiskGeometry;
    private readonly sectors = new Map<string, Uint8Array>();
    private readonly density: Density;

    /**
     * @param sectorsPerTrack sectors on every track.
     * @param density the density of every sector.
     */
    constructor(sectorsPerTrack: number, density: Density) {
        super(new Uint8Array(0), undefined, []);

        this.density = density;
        const sectorInfos: SectorInfo[] = [];
        for (let cylinder = 0; cylinder < CYLINDER_COUNT; cylinder++) {
            for (let sector = 0; sector < sectorsPerTrack; sector++) {
                const position = SectorPosition.make(cylinder, 0, sector);
                sectorInfos.push(new SectorInfo(position, density, SECTOR_SIZE));
                this.sectors.set(position.key(), new Uint8Array(SECTOR_SIZE).fill(0xE5));
            }
        }
        this.geometry = FloppyDiskGeometry.make(CYLINDER_COUNT, 1, sectorInfos)!;
    }

    /**
     * Describes the test disk.
     */
    public getDescription(): string {
        return "Test floppy";
    }

    public getGeometry(): FloppyDiskGeometry {
        return this.geometry;
    }

    /**
     * Read a sector from the map.
     */
    public readSector(sectorPosition: SectorPosition): SectorData | undefined {
        const data = this.sectors.get(sectorPosition.key());
        return data === undefined ? undefined : new SectorData(data, sectorPosition, this.density);
    }

    /**
     * Put text, as Latin-1 bytes, at the start of a sector.
     */
    public setSector(cylinder: number, sector: number, bytes: readonly number[]): void {
        this.sectors.get(SectorPosition.make(cylinder, 0, sector).key())!.set(bytes);
    }
}

/**
 * The bytes of text, one per character.
 */
function textBytes(text: string): number[] {
    return Array.from(text, c => c.charCodeAt(0));
}

/**
 * A single-density, 10-sector disk with the MicroDOS boot sector, and the resident's banner on the boot track if given.
 */
function makeMicroDosDisk(banner: string | undefined): MemoryFloppyDisk {
    const disk = new MemoryFloppyDisk(10, Density.SINGLE);
    disk.setSector(0, 0, MICRODOS_PREFIX);
    if (banner !== undefined) {
        disk.setSector(0, 3, textBytes(banner));
    }
    return disk;
}

/**
 * A double-density, 18-sector disk with the OS-80 III boot sector in sector 1, and the DOS's banner on cylinder 1 if given.
 */
function makeOs80Disk(banner: string | undefined): MemoryFloppyDisk {
    const disk = new MemoryFloppyDisk(18, Density.DOUBLE);
    disk.setSector(0, 1, OS_80_III_PREFIX);
    if (banner !== undefined) {
        disk.setSector(1, 0, [0xFF, 0xC3, 0, 0, 0xC3, 0, 0, 0xC3, 0, 0, 0xC3, 0, 0, ...textBytes(banner)]);
    }
    return disk;
}

describe("decodeBootTrackDos", () => {
    it("names MicroDOS from the resident's banner", () => {
        const dos = decodeBootTrackDos(makeMicroDosDisk("PERCOM MICRODOS VERSION 1.12\rCOPYRIGHT"))!;
        expect(dos).to.be.instanceOf(BootTrackDos);
        expect(dos.kind).to.equal(BootTrackDosKind.PERCOM_MICRODOS);
        expect(dos.nameAndVersion).to.equal("Percom MicroDOS 1.12");
        expect(dos.getDirEntries(true)).to.eql([]);
        expect(dos.model).to.equal(1);
    });

    it("names MicroDOS without a version when the boot track has no banner", () => {
        const dos = decodeBootTrackDos(makeMicroDosDisk(undefined))!;
        expect(dos.nameAndVersion).to.equal("Percom MicroDOS");
        expect(dos.model).to.equal(1);
    });

    it("names OS-80 III from the banner on cylinder 1", () => {
        const dos = decodeBootTrackDos(makeOs80Disk("Percom OS/80 III Version 2.10\rCopyright"))!;
        expect(dos.kind).to.equal(BootTrackDosKind.PERCOM_OS_80_III);
        expect(dos.nameAndVersion).to.equal("Percom OS/80 III 2.10");
        expect(dos.getDirEntries(false)).to.eql([]);
        expect(dos.model).to.equal(3);
        expect(dos.sectorsPerTrack).to.equal(18);
    });

    it("names OS-80 III without a version when there's no banner", () => {
        expect(decodeBootTrackDos(makeOs80Disk(undefined))!.nameAndVersion).to.equal("Percom OS/80 III");
    });

    it("rejects the OS-80 III boot sector on a single-density disk", () => {
        const disk = new MemoryFloppyDisk(10, Density.SINGLE);
        disk.setSector(0, 1, OS_80_III_PREFIX);
        expect(decodeBootTrackDos(disk)).to.be.undefined;
    });

    it("rejects a disk with neither boot sector", () => {
        expect(decodeBootTrackDos(new MemoryFloppyDisk(10, Density.SINGLE))).to.be.undefined;
        expect(decodeBootTrackDos(new MemoryFloppyDisk(18, Density.DOUBLE))).to.be.undefined;
    });

    it("throws if asked to read a file", () => {
        const dos = decodeBootTrackDos(makeOs80Disk(undefined))!;
        const entry = {} as never;
        expect(() => dos.readFile(entry)).to.throw("no files");
        expect(() => dos.readFileWithDamage(entry)).to.throw("no files");
        expect(() => dos.getFileSectorPositions(entry)).to.throw("no files");
    });

    it("has a name for every kind", () => {
        expect(bootTrackDosKindToString(BootTrackDosKind.PERCOM_MICRODOS)).to.equal("Percom MicroDOS");
        expect(bootTrackDosKindToString(BootTrackDosKind.PERCOM_OS_80_III)).to.equal("Percom OS/80 III");
    });

    it("is found by decodeFloppyFileSystem()", () => {
        const fileSystem = decodeFloppyFileSystem(makeOs80Disk("Percom OS/80 III Version 2.02\rCopyright"));
        expect(fileSystem).to.be.instanceOf(BootTrackDos);
        expect(fileSystem?.nameAndVersion).to.equal("Percom OS/80 III 2.02");
    });

    it("loses to MicroDOS when the disk has a directory", () => {
        const disk = makeMicroDosDisk("PERCOM MICRODOS VERSION 1.12\rCOPYRIGHT");
        // Ten directory sectors in sectors 20-29, each with its count byte and the end marker as the first entry
        // (the name, then a type letter at offset 14).
        for (let sector = 20; sector < 30; sector++) {
            disk.setSector(Math.floor(sector/10), sector % 10,
                [0xE1, ...textBytes("%%%%%%%%%%"), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x44]);
        }
        const fileSystem = decodeFloppyFileSystem(disk);
        expect(fileSystem).to.be.instanceOf(MicroDos);
        expect(fileSystem?.nameAndVersion).to.equal("Percom MicroDOS 1.12");
    });
});
