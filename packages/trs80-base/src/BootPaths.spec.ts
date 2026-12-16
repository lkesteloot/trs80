import {describe, expect, it} from "vitest";
import {
    bootPathKindToString,
    bootPathModels,
    BootPathKind,
    classifyBootSector,
    describeBootPaths,
    findBootPaths,
} from "./BootPaths.js";
import {Density, FloppyDisk, FloppyDiskGeometry, SectorData, SectorInfo, SectorPosition} from "./FloppyDisk.js";

/**
 * A floppy that holds only cylinder 0's boot sectors, each in the density given, the way a dual-boot disk holds a
 * single-density sector 0 and a double-density sector 1 on one track.
 */
class BootTrackFloppy extends FloppyDisk {
    public readonly className = "BootTrackFloppy";
    private readonly geometry: FloppyDiskGeometry;
    private readonly sectors: {sector: number, density: Density, data: Uint8Array}[];

    constructor(sectors: {sector: number, density: Density, data: Uint8Array}[]) {
        super(new Uint8Array(0), undefined, []);
        this.sectors = sectors;
        const infos = sectors.map(s => new SectorInfo(SectorPosition.make(0, 0, s.sector), s.density, 256));
        // A second cylinder so that the geometry has a data track.
        infos.push(new SectorInfo(SectorPosition.make(1, 0, 0), Density.SINGLE, 256));
        this.geometry = FloppyDiskGeometry.make(2, 1, infos)!;
    }

    public getDescription(): string {
        return "Boot track floppy";
    }

    public getGeometry(): FloppyDiskGeometry {
        return this.geometry;
    }

    /**
     * The sector in the density asked for if there's one, else any sector of that number, as the DMK reader does.
     */
    public readSector(sectorPosition: SectorPosition, density?: Density): SectorData | undefined {
        if (sectorPosition.trackPosition.cylinderNumber !== 0 || sectorPosition.trackPosition.side !== 0) {
            return undefined;
        }
        const candidates = this.sectors.filter(s => s.sector === sectorPosition.sectorNumber);
        const found = candidates.find(s => s.density === density) ?? candidates[0];
        return found === undefined ? undefined : new SectorData(found.data, sectorPosition, found.density);
    }
}

/**
 * A 256-byte sector that starts with the bytes and is zero after them.
 */
function sector(...bytes: number[]): Uint8Array {
    const data = new Uint8Array(256);
    data.set(bytes);
    return data;
}

/**
 * A 256-byte sector of the text, padded with spaces.
 */
function textSector(text: string): Uint8Array {
    return Uint8Array.from(text.padEnd(256), c => c.charCodeAt(0));
}

// Model I loader: LD HL,37ECh (the controller's command register).
const MODEL_I_LOADER = sector(0x00, 0xFE, 0x11, 0x21, 0xEC, 0x37, 0x36, 0x88);
// Model III loader: OUT (F4h),A to select a drive, then IN A,(F0h).
const MODEL_III_LOADER = sector(0xF3, 0x3E, 0x81, 0xD3, 0xF4, 0xDB, 0xF0);
// A loader that goes to a hard disk's ports, as the FreHD boot floppies do.
const HARD_DISK_LOADER = sector(0x00, 0xFE, 0x11, 0xED, 0x56, 0x3E, 0x10, 0xD3, 0xC4);
const MESSAGE = textSector("\x00\xFE\x11!\x14B~#\xCD3\x00 THIS DISKETTE IS FOR THE MODEL 4");
const FILL = new Uint8Array(256).fill(0xE5);

describe("classifyBootSector", () => {
    it("tells loaders from messages and filler", () => {
        expect(classifyBootSector(MODEL_I_LOADER, 1)).to.equal(BootPathKind.LOADER);
        expect(classifyBootSector(MODEL_III_LOADER, 3)).to.equal(BootPathKind.LOADER);
        expect(classifyBootSector(HARD_DISK_LOADER, 1)).to.equal(BootPathKind.LOADER);
        expect(classifyBootSector(HARD_DISK_LOADER, 3)).to.equal(BootPathKind.LOADER);
        expect(classifyBootSector(MESSAGE, 1)).to.equal(BootPathKind.MESSAGE);
        expect(classifyBootSector(FILL, 3)).to.equal(BootPathKind.FILL);
    });

    it("goes by each model's controller", () => {
        // The Model III's ports in a Model I boot sector, and the reverse, aren't how that machine reads a floppy.
        expect(classifyBootSector(MODEL_III_LOADER, 1)).to.equal(BootPathKind.MESSAGE);
        expect(classifyBootSector(MODEL_I_LOADER, 3)).to.equal(BootPathKind.MESSAGE);
    });
});

describe("findBootPaths", () => {
    it("finds both loaders on a dual-boot track", () => {
        const paths = findBootPaths(new BootTrackFloppy([
            {sector: 0, density: Density.SINGLE, data: MODEL_I_LOADER},
            {sector: 1, density: Density.DOUBLE, data: MODEL_III_LOADER},
        ]));
        expect(paths.modelI?.kind).to.equal(BootPathKind.LOADER);
        expect(paths.modelIII?.kind).to.equal(BootPathKind.LOADER);
        expect(bootPathModels(paths)).to.eql([1, 3]);
        expect(describeBootPaths(paths)).to.equal("Model I: loader; Model III: loader");
    });

    it("ignores a sector in the other model's density", () => {
        // A Model III disk: cylinder 0 is all double density, so sector 0 isn't what a Model I's ROM reads.
        const paths = findBootPaths(new BootTrackFloppy([
            {sector: 0, density: Density.DOUBLE, data: MODEL_I_LOADER},
            {sector: 1, density: Density.DOUBLE, data: MODEL_III_LOADER},
        ]));
        expect(paths.modelI).to.be.undefined;
        expect(bootPathModels(paths)).to.eql([3]);
        expect(describeBootPaths(paths)).to.equal("Model III: loader");
    });

    it("reports a wrong-machine message as a message", () => {
        const paths = findBootPaths(new BootTrackFloppy([
            {sector: 0, density: Density.SINGLE, data: MESSAGE},
            {sector: 1, density: Density.DOUBLE, data: MODEL_III_LOADER},
        ]));
        expect(bootPathModels(paths)).to.eql([3]);
        expect(describeBootPaths(paths)).to.equal("Model I: message; Model III: loader");
    });

    it("finds nothing on a disk without a cylinder 0", () => {
        const paths = findBootPaths(new BootTrackFloppy([]));
        expect(paths.modelI).to.be.undefined;
        expect(paths.modelIII).to.be.undefined;
        expect(describeBootPaths(paths)).to.be.undefined;
    });

    it("names the kinds", () => {
        expect([BootPathKind.LOADER, BootPathKind.MESSAGE, BootPathKind.FILL].map(bootPathKindToString))
            .to.eql(["loader", "message", "fill"]);
    });
});
