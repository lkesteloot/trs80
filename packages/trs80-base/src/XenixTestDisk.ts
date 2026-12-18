/**
 * An in-memory floppy in the Xenix layout, for the tests of the Xenix tar and file system decoders. It isn't exported
 * from the package.
 */

import {Density, FloppyDisk, FloppyDiskGeometry, SectorData, SectorInfo, SectorPosition} from "./FloppyDisk.js";

const SECTOR_SIZE = 512;
const SECTORS_PER_TRACK = 16;
const FILL_BYTE = 0xE5;

/**
 * A floppy in the Xenix layout: an unused FM boot track on cylinder 0 side 0, and MFM tracks of
 * sixteen 512-byte sectors numbered from 1 everywhere else. The sectors are kept in a map.
 */
export class XenixTestFloppyDisk extends FloppyDisk {
    public readonly className = "XenixTestFloppyDisk";
    private readonly geometry: FloppyDiskGeometry;
    private readonly sectors = new Map<string, Uint8Array>();
    private readonly crcErrorKeys = new Set<string>();

    /**
     * @param cylinderCount the number of cylinders.
     * @param sideCount the number of sides.
     */
    constructor(cylinderCount: number, sideCount: number) {
        super(new Uint8Array(0), undefined, []);

        const sectorInfos: SectorInfo[] = [];
        for (let cylinder = 0; cylinder < cylinderCount; cylinder++) {
            for (let side = 0; side < sideCount; side++) {
                if (cylinder === 0 && side === 0) {
                    // The boot track, FM with 26 sectors of 128 bytes.
                    for (let sector = 1; sector <= 26; sector++) {
                        const position = SectorPosition.make(0, 0, sector);
                        sectorInfos.push(new SectorInfo(position, Density.SINGLE, 128));
                        this.sectors.set(position.key(), new Uint8Array(128).fill(FILL_BYTE));
                    }
                } else {
                    for (let sector = 1; sector <= SECTORS_PER_TRACK; sector++) {
                        const position = SectorPosition.make(cylinder, side, sector);
                        sectorInfos.push(new SectorInfo(position, Density.DOUBLE, SECTOR_SIZE));
                        this.sectors.set(position.key(), new Uint8Array(SECTOR_SIZE).fill(FILL_BYTE));
                    }
                }
            }
        }
        this.geometry = FloppyDiskGeometry.make(cylinderCount, sideCount, sectorInfos)!;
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
        if (data === undefined) {
            return undefined;
        }
        const sectorData = new SectorData(data, sectorPosition, Density.DOUBLE);
        sectorData.crcError = this.crcErrorKeys.has(sectorPosition.key());
        return sectorData;
    }

    /**
     * Make a sector read with a CRC error.
     */
    public setSectorCrcError(position: SectorPosition): void {
        this.crcErrorKeys.add(position.key());
    }

    /**
     * Remove a sector so that it can't be read.
     */
    public removeSector(position: SectorPosition): void {
        this.sectors.delete(position.key());
    }

    /**
     * Write bytes to the block stream, in order, starting at linear track 1, where track = cylinder*sides + side.
     * A short last sector is left padded with the fill byte.
     *
     * @param archive the bytes, such as a tar archive or a file system.
     * @param sideCount the sides the stream spans, by default the disk's. A one-sided stream on a two-sided disk
     * leaves side 1 as filler.
     */
    public writeStream(archive: Uint8Array, sideCount = this.geometry.sideCount): void {
        const sectorCount = Math.ceil(archive.length/SECTOR_SIZE);
        for (let i = 0; i < sectorCount; i++) {
            const track = 1 + Math.floor(i/SECTORS_PER_TRACK);
            const position = SectorPosition.make(Math.floor(track/sideCount), track % sideCount,
                1 + i % SECTORS_PER_TRACK);
            const data = this.sectors.get(position.key());
            if (data === undefined) {
                // Off the end of the disk, which is how a multi-volume member gets cut off.
                break;
            }
            data.set(archive.subarray(i*SECTOR_SIZE, (i + 1)*SECTOR_SIZE));
        }
    }
}
