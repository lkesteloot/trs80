import type {DiskVolume, VolumeGeometry} from "./DiskVolume.js";
import type {SectorData, SectorPosition} from "./FloppyDisk.js";

/**
 * A read-only view of a disk that remembers what it reads, for searches that read the same few
 * sectors thousands of times, such as {@link decodeTrsdos} trying every layout. A sector is read
 * from the disk once, and later reads return the same object, so callers must not change it.
 * The view doesn't see changes made to the disk after it reads a sector, so use it only for the
 * length of the search.
 */
export class CachedDiskVolume implements DiskVolume {
    /**
     * The disk underneath.
     */
    private readonly disk: DiskVolume;

    /**
     * What readSector() returned for each position, by {@link positionKey}. Missing sectors are
     * stored as undefined, so that they aren't asked for again either.
     */
    private readonly sectors = new Map<number, SectorData | undefined>();

    /**
     * What hasSectorData() returned for each position, by {@link positionKey}.
     */
    private readonly hasData = new Map<number, boolean>();

    /**
     * The boot track's text, once asked for.
     */
    private bootTrackText: string | undefined = undefined;

    /**
     * @param disk the disk to read.
     */
    constructor(disk: DiskVolume) {
        this.disk = disk;
    }

    /**
     * The disk's geometry, which the disk already keeps.
     */
    public getGeometry(): VolumeGeometry {
        return this.disk.getGeometry();
    }

    /**
     * Read a sector, from the disk the first time and from the cache after that.
     */
    public readSector(sectorPosition: SectorPosition): SectorData | undefined {
        const key = positionKey(sectorPosition);
        let sectorData = this.sectors.get(key);
        if (sectorData === undefined && !this.sectors.has(key)) {
            sectorData = this.disk.readSector(sectorPosition);
            this.sectors.set(key, sectorData);
        }
        return sectorData;
    }

    /**
     * Whether the disk has the sector's data, asking the disk only the first time.
     */
    public hasSectorData(sectorPosition: SectorPosition): boolean {
        const key = positionKey(sectorPosition);
        let hasData = this.hasData.get(key);
        if (hasData === undefined) {
            hasData = this.disk.hasSectorData(sectorPosition);
            this.hasData.set(key, hasData);
        }
        return hasData;
    }

    /**
     * Why the sector can't be written, from the disk each time, since it's rarely asked.
     */
    public sectorWriteProblem(sectorPosition: SectorPosition): string | undefined {
        return this.disk.sectorWriteProblem?.(sectorPosition);
    }

    /**
     * Whether the sector's copies disagree, from the disk each time, since it's rarely asked.
     */
    public sectorCopiesDisagree(sectorPosition: SectorPosition): boolean {
        return this.disk.sectorCopiesDisagree?.(sectorPosition) ?? false;
    }

    /**
     * The boot track's text, asking the disk only the first time.
     */
    public getBootTrackText(): string {
        this.bootTrackText ??= this.disk.getBootTrackText();
        return this.bootTrackText;
    }
}

/**
 * A number that identifies a sector position, as a cheaper map key than SectorPosition.key()'s
 * string, which took much of a search's time. Sides and sector numbers are each stored in a byte
 * of the ID field, so they fit in their 8 and 16 bits.
 */
function positionKey(sectorPosition: SectorPosition): number {
    const trackPosition = sectorPosition.trackPosition;
    return (trackPosition.cylinderNumber*256 + trackPosition.side)*65536 + sectorPosition.sectorNumber;
}
