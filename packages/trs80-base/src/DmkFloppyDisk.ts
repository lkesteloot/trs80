/**
 * Handles DMK floppy disk images.
 *
 * https://retrocomputing.stackexchange.com/questions/15282/understanding-the-dmk-disk-image-file-format-used-by-trs-80-emulators
 * http://www.classiccmp.org/cpmarchives/trs80/mirrors/trs-80.com/early/www.trs-80.com/trs80-dm.htm
 * http://www.classiccmp.org/cpmarchives/trs80/mirrors/www.discover-net.net/~dmkeil/trs80/trstech.htm
 */

import {concatByteArrays} from "teamten-ts-utils";
import {hi, lo, toHexByte, toHexWord, word} from "z80-base";
import {CRC_16_CCITT} from "./Crc16.js";
import {
    CrcInfo,
    Density,
    FloppyDisk,
    FloppyDecodeOptions,
    FloppyDiskGeometry,
    FloppyWrite,
    FormattedTrack,
    laterSectorReplaces,
    SectorCrc,
    SectorData,
    SectorInfo,
    SectorPosition,
    TrackPosition,
} from "./FloppyDisk.js";
import {ProgramAnnotation} from "./ProgramAnnotation.js";
import {
    CRC_PRESET,
    FM_GAP,
    ID_ADDRESS_MARK,
    isDataAddressMark,
    isDeletedDataAddressMark,
    MFM_GAP,
    MFM_SYNC,
    MFM_SYNC_COUNT,
} from "./TrackBytes.js";
import {TRS80_FLOPPY_LOGGER} from "z80-logger";

export const FILE_HEADER_SIZE = 16;
export const TRACK_HEADER_SIZE = 128;
/**
 * The most cylinders a DMK can have, which is all that the header's one-byte count can say. NEWDOS/80
 * can use far more than 80 (see "NEWDOS/80 lumps" in FLOPPY_FORMATS.md).
 */
export const DMK_MAX_CYLINDERS = 255;
// The spec says 0x2940, but other writers go past it for 8" and high-density disks (see
// FLOPPY_FORMATS.md). The real limit is what the IDAM pointers' 14-bit offsets can reach.
const MAX_TRACK_LENGTH = 0x4000;

// Header flags.
export const FLAG_SINGLE_SIDED = 0x10;
const FLAG_SINGLE_DENSITY = 0x40;
const FLAG_IGNORE_DENSITY = 0x80;

// Bits of a track header's pointer to an ID address mark.
const POINTER_DOUBLE_DENSITY = 0x8000;
const POINTER_OFFSET_MASK = 0x3FFF;

// The WD1771's non-IBM reads (READ commands with bit 3 clear) take 16 bytes for each one in the ID's length byte.
const NON_IBM_SIZE_UNIT = 16;

/**
 * Info about a sector offset from a track header.
 */
interface SectorOffset {
    // Offset from track header.
    offset: number;

    // Sector density.
    density: Density;
}

/**
 * Get the sector offset and density info from a track header.
 *
 * @param binary the whole floppy.
 * @param trackHeader index into binary of track header.
 * @param sectorIndex index of sector (0-based).
 */
function getSectorInfo(binary: Uint8Array, trackHeader: number, sectorIndex: number): SectorOffset | undefined {
    const index = trackHeader + sectorIndex*2;
    const sectorOffset = word(binary[index + 1], binary[index]);
    if (sectorOffset === 0) {
        return undefined;
    }

    const doubleDensity = (sectorOffset & POINTER_DOUBLE_DENSITY) !== 0;
    return {
        // Bit 14 is undefined, so mask it too.
        offset: sectorOffset & POINTER_OFFSET_MASK,
        density: doubleDensity ? Density.DOUBLE : Density.SINGLE,
    };
}

/**
 * Represents a single sector on a DMK floppy.
 */
class DmkSector {
    /**
     * Track this sector is in.
     */
    public readonly track: DmkTrack;
    /**
     * Whether this sector is stored in double-density format.
     */
    public readonly density: Density;
    /**
     * Use a byte stride of 1 even in single density mode.
     */
    public readonly alwaysUseStride1: boolean;
    /**
     * Offset of IDAM (0xFE byte) into the track, including the track header.
     */
    public readonly offset: number;
    /**
     * Index into the sector of the start of the user data, or undefined if there's no DAM.
     */
    public readonly dataIndex: number | undefined;
    /**
     * How the sector identifies itself in its IDAM.
     */
    public readonly logicalSectorPosition: SectorPosition;
    /**
     * Where the sector is physically on the disk.
     */
    public readonly physicalSectorPosition: SectorPosition;
    /**
     * The CRC computed from the ID field, once computeIdamCrc() has computed it. Nothing changes
     * a sector's ID field, since formatTrack() makes new sectors.
     */
    private idamCrc: number | undefined = undefined;
    /**
     * The CRC computed from the data field, once computeDataCrc() has computed it, or undefined.
     * Decoding a disk reads each sector many times, and computing this was most of the time.
     * Cleared by dataChanged().
     */
    private dataCrc: number | undefined = undefined;

    /**
     * What computeNonIbmSize() returned, or undefined if it hasn't been called. Cleared by dataChanged().
     */
    private nonIbmSize: number | undefined = undefined;

    constructor(track: DmkTrack, density: Density, alwaysUseStride1: boolean, offset: number) {
        this.track = track;
        this.density = density;
        this.alwaysUseStride1 = alwaysUseStride1;
        this.offset = offset;
        this.dataIndex = this.findDataIndex();
        this.logicalSectorPosition = SectorPosition.make(this.getCylinderNumber(), this.getSide(), this.getSectorNumber());
        this.physicalSectorPosition = new SectorPosition(this.track.trackPosition, this.getSectorNumber());
    }

    /**
     * Get the cylinder number for this sector. This is 0-based.
     */
    public getCylinderNumber(): number {
        return this.getByte(1);
    }

    /**
     * Get the side for this sector.
     */
    public getSide(): number {
        return this.getByte(2);
    }

    /**
     * Get the sector number for this sector.
     */
    public getSectorNumber(): number {
        return this.getByte(3);
    }

    /**
     * Get the sector size in bytes. Does not include the byte stride. Like the WD179x, uses only
     * the low two bits of the size code, so 128, 256, 512, or 1024.
     */
    public getSectorSize(): number {
        return 128 << (this.getByte(4) & 0x03);
    }

    /**
     * The number of repeated bytes. If 1, then every byte on the original disk appears once in this
     * sector. If 2, then every byte in the original disk appears twice in a row.
     */
    public getByteStride(): number {
        return this.density === Density.DOUBLE || this.alwaysUseStride1 ? 1 : 2;
    }

    /**
     * Whether the sector has data. Some sectors are missing a DAM.
     */
    public hasData(): boolean {
        return this.dataIndex !== undefined;
    }

    /**
     * Get the data bytes of this sector, if available.
     */
    public getData(): Uint8Array | undefined {
        if (this.dataIndex === undefined) {
            return undefined;
        }

        const byteStride = this.getByteStride();
        const length = this.getSectorSize();

        // Begin and end in actual bytes.
        const begin = this.track.offset + this.offset + this.dataIndex*byteStride;
        const end = begin + length*byteStride;

        let bytes: Uint8Array;
        if (byteStride === 1) {
            // This is a view into the original array.
            bytes = this.track.floppyDisk.binary.subarray(begin, end);
        } else {
            // Pick out the bytes.
            bytes = new Uint8Array(length);
            for (let i = 0; i < length; i++) {
                bytes[i] = this.track.floppyDisk.binary[begin + i * byteStride];
            }
        }

        return bytes;
    }

    /**
     * Get the CRC for the IDAM.
     */
    public getIdamCrc(): number {
        // Big endian.
        return word(this.getByte(5), this.getByte(6));
    }

    /**
     * Compute the CRC for the IDAM.
     */
    public computeIdamCrc(): number {
        if (this.idamCrc !== undefined) {
            return this.idamCrc;
        }

        let crc = this.initialCrc();

        for (let i = 0; i < 5; i++) {
            crc = CRC_16_CCITT.update(crc, this.getByte(i));
        }

        this.idamCrc = crc;
        return crc;
    }

    /**
     * Whether the track's pointer to this sector is at an ID address mark. Some imagers leave the end of an
     * earlier, longer table of pointers after the track's own, and those point into the data of the real
     * sectors (see "Stale IDAM pointers" in FLOPPY_FORMATS.md). There's no sector there to protect.
     */
    public isAtIdAddressMark(): boolean {
        return this.getByte(0) === ID_ADDRESS_MARK;
    }

    /**
     * Whether the CRC written after the ID field matches the one computed from it.
     */
    public hasValidIdCrc(): boolean {
        return this.getIdamCrc() === this.computeIdamCrc();
    }

    /**
     * Get the CRC for the data bytes, or undefined if the sector has no data.
     */
    public getDataCrc(): number | undefined {
        if (this.dataIndex === undefined) {
            return undefined;
        }

        // Big endian.
        const index = this.dataIndex + this.getSectorSize();
        return word(this.getByte(index), this.getByte(index + 1));
    }

    /**
     * Compute the CRC for the data bytes, or undefined if the sector has no data.
     */
    public computeDataCrc(): number | undefined {
        if (this.dataIndex === undefined) {
            return undefined;
        }
        if (this.dataCrc !== undefined) {
            return this.dataCrc;
        }

        let crc = this.initialCrc();

        // Include the DAM. Read the bytes directly rather than through getByte(), since every
        // sector read computes this, and decoding a disk reads its sectors many times.
        const binary = this.track.floppyDisk.binary;
        const byteStride = this.getByteStride();
        const begin = this.track.offset + this.offset + (this.dataIndex - 1)*byteStride;
        const end = this.track.offset + this.offset + (this.dataIndex + this.getSectorSize())*byteStride;
        for (let i = begin; i < end; i += byteStride) {
            crc = CRC_16_CCITT.update(crc, binary[i]);
        }

        this.dataCrc = crc;
        return crc;
    }

    /**
     * The size at which the data CRC is good when the sector is read in the WD1771's non-IBM form, or undefined if the
     * sector is good as it is, or not good at that size either. Only single density has the form.
     */
    public getNonIbmSize(): number | undefined {
        if (this.dataIndex === undefined || this.density !== Density.SINGLE ||
            this.getDataCrc() === this.computeDataCrc()) {

            return undefined;
        }
        if (this.nonIbmSize === undefined) {
            this.nonIbmSize = this.computeNonIbmSize(this.dataIndex);
        }
        return this.nonIbmSize === 0 ? undefined : this.nonIbmSize;
    }

    /**
     * Compute what {@link getNonIbmSize} returns, or zero if there's no good CRC at the non-IBM size.
     */
    private computeNonIbmSize(dataIndex: number): number {
        const size = this.getByte(4)*NON_IBM_SIZE_UNIT;
        // The DAM, the data, and the CRC have to fit on the track.
        const end = this.offset + (dataIndex + size + 2)*this.getByteStride();
        if (size === 0 || end > this.track.floppyDisk.trackLength) {
            return 0;
        }
        let crc = this.initialCrc();
        for (let i = dataIndex - 1; i < dataIndex + size; i++) {
            crc = CRC_16_CCITT.update(crc, this.getByte(i));
        }
        return crc === word(this.getByte(dataIndex + size), this.getByte(dataIndex + size + 1)) ? size : 0;
    }

    /**
     * Forget what we computed from the data field, because it was written.
     */
    public dataChanged(): void {
        this.dataCrc = undefined;
        this.nonIbmSize = undefined;
    }

    /**
     * The CRC before an address mark. For double density that includes the sync bytes before the
     * mark, which are always 0xA1 to the controller, since it finds the mark by them. Imagers
     * sometimes store a different first byte, so use the constant rather than the image's bytes.
     */
    private initialCrc(): number {
        let crc = CRC_PRESET;

        if (this.density === Density.DOUBLE) {
            for (let i = 0; i < MFM_SYNC_COUNT; i++) {
                crc = CRC_16_CCITT.update(crc, MFM_SYNC);
            }
        }

        return crc;
    }

    /**
     * Get the Data Access Mark, or undefined if we never found it.
     */
    public getDam(): number | undefined {
        if (this.dataIndex === undefined) {
            return undefined;
        }

        const dam = this.getByte(this.dataIndex - 1);
        if (!isDataAddressMark(dam)) {
            // This is a pretty serious error, since the way that we determine dataIndex
            // is by looking for a byte in this range.
            TRS80_FLOPPY_LOGGER.warn(`Invalid DAM (0x${toHexByte(dam)})`);
        }

        return dam;
    }

    /**
     * Whether the sector data should be considered invalid. In TRSDOS this is used to mark
     * directory sectors.
     */
    public isDeleted(): boolean {
        const dam = this.getDam();

        return dam === undefined ? false : isDeletedDataAddressMark(dam);
    }

    /**
     * Return the equivalent SectorInfo object using IDAM cylinder and side information.
     */
    public toLogicalSectorInfo(): SectorInfo {
        const sectorInfo = new SectorInfo(this.logicalSectorPosition, this.density, this.getSectorSize());
        this.fillOutSectorInfo(sectorInfo);
        return sectorInfo;
    }

    /**
     * Return the equivalent SectorInfo object using physical cylinder and side information.
     */
    public toPhysicalSectorInfo(): SectorInfo {
        const sectorInfo = new SectorInfo(this.physicalSectorPosition, this.density, this.getSectorSize());
        this.fillOutSectorInfo(sectorInfo);
        return sectorInfo;
    }

    /**
     * Return the equivalent SectorData object using IDAM cylinder and side information, or undefined if it has no data.
     */
    public toSectorData(): SectorData | undefined {
        // Pull out the actual data.
        const data = this.getData();
        if (data === undefined) {
            return undefined;
        }

        const sectorData = new SectorData(data, this.logicalSectorPosition, this.density);
        this.fillOutSectorInfo(sectorData);
        return sectorData;
    }

    /**
     * Complete the SectorInfo object with what we know about the sector.
     */
    private fillOutSectorInfo(sectorInfo: SectorInfo): void {
        sectorInfo.crc = new SectorCrc(
            new CrcInfo(this.getIdamCrc(), this.computeIdamCrc()),
            new CrcInfo(this.getDataCrc() ?? 0, this.computeDataCrc() ?? 0));
        sectorInfo.crcError = !sectorInfo.crc.valid();
        sectorInfo.deleted = this.isDeleted();
        sectorInfo.dataAddressMark = this.getDam();
        sectorInfo.hasDataField = this.hasData();
        sectorInfo.sizeCode = this.getByte(4);
        sectorInfo.nonIbmSize = this.getNonIbmSize();
    }

    /**
     * Get a byte from the sector data.
     *
     * @param index index into the sector, relative to the IDAM 0xFE byte. Can be negative.
     */
    private getByte(index: number): number {
        return this.track.floppyDisk.binary[this.track.offset + this.offset + index*this.getByteStride()];
    }

    /**
     * Look for the byte that indicates the start of data (0xF8 to 0xFB). Various
     * floppy disk documentation specify an exact number here, but I've seen a variety
     * of values, so just search. Returns undefined if it can't be found, or if the data
     * field (with its CRC) runs past the end of the track, where its bytes would come
     * from the next track's header.
     */
    private findDataIndex(): number | undefined {
        const byteStride = this.getByteStride();
        const trackLength = this.track.floppyDisk.trackLength;

        for (let i = 7; i < 55; i++) {
            const inTrack = this.offset + i*byteStride < trackLength;
            if (!inTrack) {
                break;
            }
            const byte = this.getByte(i);
            if (isDataAddressMark(byte)) {
                // Maybe also check that the previous three bytes are 0xA1, except they're not on
                // some single-density sectors I've seen.
                const dataIndex = i + 1;
                const dataFieldFits = this.offset + (dataIndex + this.getSectorSize() + 2)*byteStride <= trackLength;
                return dataFieldFits ? dataIndex : undefined;
            }
        }

        // Don't log this, it's noisy for copy-protected disks, gets displayed before anything else
        // (which is confusing/misleading), and the data is available later anyway.
        // TRS80_FLOPPY_LOGGER.warn(`DMK: Can't find byte at start of DAM (track ${this.track.trackNumber}, sector ${this.getSectorNumber()}, offset 0x${toHexWord(this.offset)})`);

        return undefined;
    }
}

/**
 * Represents a single track on a DMK floppy.
 */
class DmkTrack {
    /**
     * Disk the track is in.
     */
    public readonly floppyDisk: DmkFloppyDisk;
    public readonly trackPosition: TrackPosition;
    /**
     * Offset of the track (start of its header) in the binary.
     */
    public readonly offset: number;
    /**
     * Sectors in this track.
     */
    public readonly sectors: DmkSector[] = [];
    /**
     * Whether the header's track count includes this track. One it doesn't is in the file after the
     * counted ones, where some imagers leave the cylinder past the last; see {@link readUncountedTracks}.
     * Emulators don't read it, so it's never written.
     */
    public readonly countedByHeader: boolean;

    constructor(floppyDisk: DmkFloppyDisk, trackPosition: TrackPosition, offset: number, countedByHeader: boolean) {
        this.floppyDisk = floppyDisk;
        this.trackPosition = trackPosition;
        this.offset = offset;
        this.countedByHeader = countedByHeader;
    }
}

/**
 * Lay out a formatted track the way a DMK file stores it: the table of pointers to each ID address
 * mark, then the track's bytes (single-density ones doubled unless told not to), then gap bytes to
 * the end of the track. Both formatTrack() and the image builder use it.
 *
 * @param formattedTrack the track to store.
 * @param trackLength the DMK track length, which includes the pointer table.
 * @param alwaysUseStride1 whether the image's header says not to double single-density bytes.
 * @return the whole track's bytes, and how many pointers fit in the table. Pointers to ID fields
 * that don't fit in the track are dropped, the way the end of a real track is lost.
 */
export function makeDmkTrackBlob(formattedTrack: FormattedTrack, trackLength: number,
                                 alwaysUseStride1: boolean): {trackBytes: Uint8Array, pointerCount: number} {

    const byteStride = formattedTrack.doubleDensity || alwaysUseStride1 ? 1 : 2;
    const trackBytes = new Uint8Array(trackLength);

    // The pointers.
    let pointerCount = 0;
    for (const idamIndex of formattedTrack.idamIndices) {
        const offset = TRACK_HEADER_SIZE + idamIndex*byteStride;
        // The ID field is the mark and six more bytes.
        if (pointerCount === TRACK_HEADER_SIZE/2 || offset + 7*byteStride > trackLength) {
            break;
        }
        const pointer = offset | (formattedTrack.doubleDensity ? POINTER_DOUBLE_DENSITY : 0);
        trackBytes[pointerCount*2] = lo(pointer);
        trackBytes[pointerCount*2 + 1] = hi(pointer);
        pointerCount++;
    }

    // The bytes, then gap bytes to the end of the track.
    const gapByte = formattedTrack.doubleDensity ? MFM_GAP : FM_GAP;
    for (let i = TRACK_HEADER_SIZE; i < trackLength; i++) {
        const index = Math.floor((i - TRACK_HEADER_SIZE)/byteStride);
        trackBytes[i] = index < formattedTrack.bytes.length ? formattedTrack.bytes[index] : gapByte;
    }

    return {trackBytes, pointerCount};
}

/**
 * Handles the DMK floppy disk file format, developed by David M. Keil.
 *
 * http://www.classiccmp.org/cpmarchives/trs80/mirrors/trs-80.com/early/www.trs-80.com/trs80-dm.htm
 * http://www.classiccmp.org/cpmarchives/trs80/mirrors/www.discover-net.net/~dmkeil/trs80/trstech.htm
 */
export class DmkFloppyDisk extends FloppyDisk {
    public readonly className = "DmkFloppyDisk";
    /**
     * Whether the image's header says the disk is write-protected. A tool that has been told to
     * write anyway (trs80-tool's --force) clears this in memory; the header byte in the binary stays.
     */
    public writeProtected: boolean;
    public readonly trackCount: number;
    public readonly trackLength: number;
    public readonly flags: number;
    public readonly tracks: DmkTrack[] = [];
    // Set by computeGeometry(), which the decoder calls.
    private geometry: FloppyDiskGeometry | undefined = undefined;
    // Map from physical sector string to its sector.
    private readonly sectorMap = new Map<string,DmkSector>();
    // Physical sector keys that have two or more good copies on their track (see
    // computeDuplicateSectors()), mapped to whether the copies' data differ.
    private readonly duplicateSectors = new Map<string,boolean>();

    constructor(binary: Uint8Array, error: string | undefined, annotations: ProgramAnnotation[],
                writeProtected: boolean, trackCount: number, trackLength: number, flags: number) {

        super(binary, error, annotations);
        this.writeProtected = writeProtected;
        this.trackCount = trackCount;
        this.trackLength = trackLength;
        this.flags = flags;
    }

    /**
     * Call this after having finished updating the track array.
     */
    public computeSectorMap(): void {
        this.sectorMap.clear();

        // A later sector with the same position replaces an earlier one unless it's worse (see
        // laterSectorReplaces()). Some imagers record noise as IDs, with any sector number, and
        // some tracks end with a re-read of the first sector, whose data runs off the end.
        for (const track of this.tracks) {
            for (const sector of track.sectors) {
                const key = sector.physicalSectorPosition.key();
                const existing = this.sectorMap.get(key);
                const replace = existing === undefined || laterSectorReplaces(existing, sector);
                if (replace) {
                    this.sectorMap.set(key, sector);
                }
            }
        }

        this.computeDuplicateSectors();
    }

    /**
     * Find the positions that have two or more good copies, and whether their data differ. A good
     * copy is complete (its data field fits on the track), has a valid ID CRC, and has a valid data
     * CRC. A re-read of a track's first sector whose data runs off the end, or noise IDs, are
     * not good copies. A drive may return any good copy, so writing only one is unsafe.
     */
    private computeDuplicateSectors(): void {
        this.duplicateSectors.clear();

        const goodCopies = new Map<string,Uint8Array[]>();
        for (const track of this.tracks) {
            for (const sector of track.sectors) {
                const isGood = sector.dataIndex !== undefined && sector.hasValidIdCrc() &&
                    sector.getDataCrc() === sector.computeDataCrc();
                const data = isGood ? sector.getData() : undefined;
                if (data !== undefined) {
                    const key = sector.physicalSectorPosition.key();
                    const copies = goodCopies.get(key);
                    if (copies === undefined) {
                        goodCopies.set(key, [data]);
                    } else {
                        copies.push(data);
                    }
                }
            }
        }

        for (const [key, copies] of goodCopies) {
            if (copies.length >= 2) {
                const first = copies[0];
                const differ = copies.some(copy => copy.length !== first.length ||
                    copy.some((byte, i) => byte !== first[i]));
                this.duplicateSectors.set(key, differ);
            }
        }
    }

    /**
     * Whether the sector's track has two or more good copies of it whose data differ, so that a
     * reader can't know which one it gets.
     */
    public sectorCopiesDisagree(sectorPosition: SectorPosition): boolean {
        return this.duplicateSectors.get(sectorPosition.key()) === true;
    }

    public getDescription(): string {
        return "Floppy disk (DMK)";
    }

    /**
     * Compute the geometry from the tracks. Call this after having finished updating the track array.
     *
     * @return whether successful, which it isn't if no track has sectors. (A disk with no sectors on
     * cylinder 0 side 0 still succeeds; the decoder checks for that.)
     */
    public computeGeometry(): boolean {
        const cylinderCount = Math.max(-1, ... this.tracks.map(
            track => track.trackPosition.cylinderNumber)) + 1;
        const sideCount = Math.max(-1, ... this.tracks.map(
            track => track.trackPosition.side)) + 1;

        const sectorInfos = this.tracks.flatMap(track =>
            track.sectors.map(sector => sector.toPhysicalSectorInfo()));

        this.geometry = FloppyDiskGeometry.make(cylinderCount, sideCount, sectorInfos);

        return this.geometry !== undefined;
    }

    /**
     * The length of a turn, which this version takes from the header's track length (less the table of
     * ID pointers), the same for every track. With the single-density flag each byte is a single-density
     * byte, so the turn is twice as long in double-density bytes. With the flag that says to ignore density,
     * a byte could be either, so the length isn't known.
     */
    public override getTurnLength(_trackPosition: TrackPosition): number | undefined {
        if ((this.flags & FLAG_IGNORE_DENSITY) !== 0) {
            return undefined;
        }
        const bytes = this.trackLength - TRACK_HEADER_SIZE;
        return (this.flags & FLAG_SINGLE_DENSITY) !== 0 ? bytes*2 : bytes;
    }

    public getGeometry(): FloppyDiskGeometry {
        if (this.geometry === undefined) {
            // The decoder rejects disks whose geometry can't be computed.
            throw new Error("DMK geometry was not computed");
        }

        return this.geometry;
    }

    /**
     * Read the sector at a physical position, or return undefined if there isn't one or it has
     * no data field. The returned sector's position is what its ID field says. With a density, a track
     * that has the sector in both densities gives the copy in that one.
     */
    public readSector(sectorPosition: SectorPosition, density?: Density): SectorData | undefined {
        TRS80_FLOPPY_LOGGER.trace(`DMK: Reading sector ${sectorPosition.key()}`);

        // Note that the sector's side might not match the track side. This happens on
        // MultiDOS floppies when it stores a different file system on each side.
        // The back side will have sectors with Side = 0. This method should treat the
        // "sectorPosition.side" parameter like the physical side, not the side the sector thinks it's on.
        let sector = this.sectorMap.get(sectorPosition.key());
        if (sector !== undefined && density !== undefined && sector.density !== density) {
            sector = this.findSectorInDensity(sectorPosition, density) ?? sector;
        }
        if (sector === undefined) {
            // Don't log this, it's noisy for copy-protected disks, gets displayed before anything else
            // (which is confusing/misleading), and the data is available later anyway.
            // TRS80_FLOPPY_LOGGER.warn(`DMK: Sector ${sectorPosition.toString()} is missing`);

            return undefined;
        }

        const sectorData = sector.toSectorData();
        if (sectorData === undefined) {
            // Don't log this either. The file systems report it as damage to the files that use the sector.
            return undefined;
        }

        return sectorData;
    }

    /**
     * The best copy of a sector among those in one density on its track, chosen as computeSectorMap()
     * chooses among all of them, or undefined if the track has none in that density.
     */
    private findSectorInDensity(sectorPosition: SectorPosition, density: Density): DmkSector | undefined {
        const key = sectorPosition.key();
        let best: DmkSector | undefined = undefined;
        for (const track of this.tracks) {
            for (const sector of track.sectors) {
                const matches = sector.density === density && sector.physicalSectorPosition.key() === key;
                if (matches && (best === undefined || laterSectorReplaces(best, sector))) {
                    best = sector;
                }
            }
        }
        return best;
    }

    /**
     * Whether readSector() would return the sector. Unlike the base class, also checks that the
     * sector has a data field.
     */
    public override hasSectorData(sectorPosition: SectorPosition): boolean {
        return this.sectorMap.get(sectorPosition.key())?.dataIndex !== undefined;
    }

    /**
     * The sector whose ID field starts inside the bytes that writing this sector's data field would fill (its
     * data address mark, data, and CRC), or undefined if there's none. The sector is shorter than its ID says, either
     * because it was formatted that way, for the WD1771's non-IBM reads, or because the read of the original disk
     * slipped (see "Free space the image lacks" in FLOPPY_FORMATS.md). It still "reads", as a CRC error, but
     * writing it would destroy the next sector.
     */
    private sectorOverlappedByData(sector: DmkSector): DmkSector | undefined {
        if (sector.dataIndex === undefined) {
            return undefined;
        }
        const byteStride = sector.getByteStride();
        const begin = sector.offset + (sector.dataIndex - 1)*byteStride;
        const end = begin + (1 + sector.getSectorSize() + 2)*byteStride;
        return sector.track.sectors.find(other =>
            other !== sector && other.offset >= begin && other.offset < end && other.isAtIdAddressMark());
    }

    /**
     * Why a sector that reads can't be written: the track has two good copies of it, its ID field's CRC is wrong,
     * its data field runs into another sector's ID, or it's on a track that the header doesn't count, which
     * emulators don't read, so a file written there would be lost to them. Undefined for every other sector.
     */
    public sectorWriteProblem(sectorPosition: SectorPosition): string | undefined {
        const sector = this.sectorMap.get(sectorPosition.key());
        if (sector === undefined) {
            return undefined;
        }
        if (this.duplicateSectors.has(sectorPosition.key())) {
            return `the track has more than one sector numbered ${sectorPosition.sectorNumber}, ` +
                "and writing one would leave the other";
        }
        // Writing replaces the data field and its CRC, never the ID field. A drive doesn't find a sector whose ID has
        // a bad CRC, so what's written there could never be read on the real machine.
        if (!sector.hasValidIdCrc()) {
            return "its ID field has a CRC error, which writing doesn't repair, so a drive would never find it";
        }
        const overlapped = this.sectorOverlappedByData(sector);
        if (overlapped !== undefined) {
            return `its data runs into sector ${overlapped.getSectorNumber()}, so writing it would destroy that sector`;
        }
        if (sector.track.countedByHeader) {
            return undefined;
        }
        return `it's on cylinder ${sector.track.trackPosition.cylinderNumber}, past the ${this.trackCount} ` +
            "that the DMK header counts, which emulators don't read";
    }

    /**
     * Write the data field of the sector at a physical position: its data address mark, data,
     * and a new CRC. The sector's ID field and size don't change.
     *
     * @throws if the disk is write-protected, has no such sector, the sector has no data field (an ID
     * with no data after it, which we have no room to add one to), writing it would lose data
     * ({@link sectorWriteProblem}), or the data is the wrong size.
     */
    public writeSector(sectorPosition: SectorPosition, data: SectorData): void {
        TRS80_FLOPPY_LOGGER.trace(`DMK: Writing sector ${sectorPosition.key()}`);

        if (this.isWriteProtected()) {
            throw new Error("tried to write sector to DMK but it's write protected");
        }
        const sector = this.sectorMap.get(sectorPosition.key());
        if (sector === undefined) {
            throw new Error(`DMK has no sector ${sectorPosition.key()} to write`);
        }
        if (sector.dataIndex === undefined) {
            throw new Error(`DMK sector ${sectorPosition.key()} has no data field to write`);
        }
        const writeProblem = this.sectorWriteProblem(sectorPosition);
        if (writeProblem !== undefined) {
            throw new Error(`can't write DMK sector ${sectorPosition.key()}: ${writeProblem}`);
        }
        const length = sector.getSectorSize();
        if (data.data.length !== length) {
            throw new Error(`size mismatch when writing sector (${length} vs. ${data.data.length})`);
        }

        const byteStride = sector.getByteStride();
        const dam = data.getDataAddressMark();

        // Lay out the bytes: the DAM, the data, and the CRC (two bytes).
        const bytes = new Uint8Array((1 + length + 2)*byteStride);

        // Compute the new CRC.
        let crc = CRC_PRESET;

        // For double density, include the preceding sync bytes.
        if (sector.density === Density.DOUBLE) {
            for (let i = 0; i < MFM_SYNC_COUNT; i++) {
                crc = CRC_16_CCITT.update(crc, MFM_SYNC);
            }
        }

        // Write "byte" the correct number of stride times at
        // virtual (stride-less) index "index" of the "bytes" array.
        const writeData = (index: number, byte: number): void => {
            for (let i = 0; i < byteStride; i++) {
                bytes[index*byteStride + i] = byte;
            }
        };

        // Write the DAM.
        writeData(0, dam);
        crc = CRC_16_CCITT.update(crc, dam);

        // Write the data bytes.
        for (let i = 0; i < length; i++) {
            const byte = data.data[i] ?? 0;
            writeData(1 + i, byte);
            crc = CRC_16_CCITT.update(crc, byte);
        }

        // Write CRC big endian.
        writeData(1 + length, hi(crc));
        writeData(1 + length + 1, lo(crc));

        const begin = sector.track.offset + sector.offset + (sector.dataIndex - 1)*byteStride;
        this.write(new FloppyWrite(bytes, begin));
        sector.dataChanged();

        // Keep the geometry's copy in sync. The sector's layout didn't change, so the rest
        // of the geometry is still right.
        const geometrySectorInfo = this.getGeometry().sectorMap.get(sectorPosition.key());
        if (geometrySectorInfo !== undefined) {
            const newSectorInfo = sector.toPhysicalSectorInfo();
            geometrySectorInfo.deleted = newSectorInfo.deleted;
            geometrySectorInfo.dataAddressMark = newSectorInfo.dataAddressMark;
            geometrySectorInfo.crcError = newSectorInfo.crcError;
            geometrySectorInfo.crc = newSectorInfo.crc;
            geometrySectorInfo.nonIbmSize = newSectorInfo.nonIbmSize;
        }
    }

    /**
     * Format a track by replacing its bytes and its table of ID address marks, the way the
     * format was designed to be written. Works for any layout that fits in the track.
     *
     * @return whether successful, which it isn't if the disk lacks the track, the header doesn't count it, or
     * the disk is write-protected.
     */
    public formatTrack(formattedTrack: FormattedTrack): boolean {
        if (this.isWriteProtected()) {
            return false;
        }

        // The file has a fixed set of tracks; we can't add any, and we don't write the ones that the
        // header doesn't count.
        const track = this.tracks.find(track => track.trackPosition.equals(formattedTrack.trackPosition));
        if (track === undefined || !track.countedByHeader) {
            return false;
        }

        // DMK stores the track's bytes as written, with single-density bytes doubled unless the
        // header says not to, and a header of pointers to each ID address mark.
        const alwaysUseStride1 = (this.flags & (FLAG_SINGLE_DENSITY | FLAG_IGNORE_DENSITY)) !== 0;
        const {trackBytes, pointerCount} = makeDmkTrackBlob(formattedTrack, this.trackLength, alwaysUseStride1);

        this.write(new FloppyWrite(trackBytes, track.offset));

        // Find the new sectors.
        track.sectors.length = 0;
        for (let sectorIndex = 0; sectorIndex < pointerCount; sectorIndex++) {
            const sectorInfo = getSectorInfo(this.binary, track.offset, sectorIndex);
            if (sectorInfo !== undefined) {
                track.sectors.push(new DmkSector(track, sectorInfo.density, alwaysUseStride1, sectorInfo.offset));
            }
        }
        this.computeSectorMap();

        // If the new layout has no sectors at all, keep the old geometry rather than have none.
        const oldGeometry = this.geometry;
        const geometryValid = this.computeGeometry();
        if (!geometryValid) {
            this.geometry = oldGeometry;
        }

        return true;
    }

    public override clearImageWriteProtected(): void {
        this.writeProtected = false;
    }

    public isWriteProtected(): boolean {
        // Our file's state or the mounted state.
        return this.writeProtected || this.mountedWriteProtected;
    }
}

/**
 * Read a track's table of pointers to its ID address marks, and make its sectors.
 *
 * @param floppyDisk the disk, whose binary holds the track.
 * @param trackPosition where the track is on the disk.
 * @param trackOffset where the track (its table of pointers) starts in the binary.
 * @param countedByHeader whether the header's track count includes this track.
 * @param alwaysUseStride1 whether the image's header says not to double single-density bytes.
 */
function readDmkTrack(floppyDisk: DmkFloppyDisk, trackPosition: TrackPosition, trackOffset: number,
                      countedByHeader: boolean, alwaysUseStride1: boolean): DmkTrack {

    const binary = floppyDisk.binary;
    const trackLength = floppyDisk.trackLength;
    const track = new DmkTrack(floppyDisk, trackPosition, trackOffset, countedByHeader);

    // Read the track header. The term "IDAM" in the comment below refers to the "ID access mark",
    // where "ID" is referring to the sector ID, the few bytes just before the sector data.

    // [DMK] Each side of each track has a 128 (80H) byte header which contains an offset pointer
    // to each IDAM in the track. This allows a maximum of 64 sector IDAMs/track. This is more than
    // twice what an 8 inch disk would require and 3.5 times that of a normal TRS-80 5 inch DD disk.
    // This should more than enough for any protected disk also.
    //
    // [DMK] These IDAM pointers MUST adhere to the following rules:
    //
    // * Each pointer is a 2 byte offset to the FEh byte of the IDAM. In double byte single density
    //   the pointer is to the first FEh.
    // * The offset includes the 128 byte header. For example, an IDAM 10h bytes into the track would
    //   have a pointer of 90h, 10h+80h=90h.
    // * The IDAM offsets MUST be in ascending order with no unused or bad pointers.
    // * If all the entries are not used the header is terminated with a 0000h entry. Unused entries
    //   must also be zero filled.
    // * Any IDAMs overwritten during a sector write command should have their entry removed from the
    //   header and all other pointer entries shifted to fill in.
    // * The IDAM pointers are created during the track write command (format). A completed track write
    //   MUST remove all previous IDAM pointers. A partial track write (aborted with the forced interrupt
    //   command) MUST have its previous pointers that were not overwritten added to the new IDAM pointers.
    // * The pointer bytes are stored in reverse order (LSB/MSB).
    //
    // [DMK] Each IDAM pointer has two flags. Bit 15 is set if the sector is double density. Bit 14 is
    // currently undefined. These bits must be masked to get the actual sector offset. For example,
    // an offset to an IDAM at byte 90h would be 0090h if single density and 8090h if double density.

    for (let sectorIndex = 0; sectorIndex < TRACK_HEADER_SIZE/2; sectorIndex++) {
        const sectorInfo = getSectorInfo(binary, trackOffset, sectorIndex);
        if (sectorInfo !== undefined) {
            // Skip a pointer whose ID field (the mark and six more bytes) runs past the end of
            // the track. Its bytes would come from the next track's header, and can decode as
            // a real sector's ID and then hide that sector.
            const byteStride = sectorInfo.density === Density.DOUBLE || alwaysUseStride1 ? 1 : 2;
            const idFieldFits = sectorInfo.offset + 7*byteStride <= trackLength;
            if (idFieldFits) {
                track.sectors.push(new DmkSector(track, sectorInfo.density, alwaysUseStride1, sectorInfo.offset));
            }
        }
    }
    return track;
}

/**
 * Read the tracks of the cylinder after the last one that the header counts, where some imagers
 * store a cylinder that they read but didn't count (see "DMK files can hold a cylinder that the
 * header doesn't count" in FLOPPY_FORMATS.md). Each side
 * is taken only if the file holds all of its bytes and it's clearly real data: it has sectors,
 * and every one has a good ID naming that cylinder and a data field with a good CRC. Anything
 * less could be a re-read of the last cylinder or noise, so the first side that fails ends the
 * search. The tracks taken are added to the disk, marked as not counted by the header.
 *
 * @param floppyDisk the disk, with every track that the header counts already read.
 * @param sideCount the sides per cylinder, by the header.
 * @param alwaysUseStride1 whether the image's header says not to double single-density bytes.
 * @param annotations the list to add the tracks' annotations to.
 */
function readUncountedTracks(floppyDisk: DmkFloppyDisk, sideCount: number, alwaysUseStride1: boolean,
                             annotations: ProgramAnnotation[]): void {

    const cylinder = floppyDisk.trackCount;
    if (cylinder >= DMK_MAX_CYLINDERS) {
        return;
    }
    const trackLength = floppyDisk.trackLength;
    for (let side = 0; side < sideCount; side++) {
        const trackOffset = FILE_HEADER_SIZE + (cylinder*sideCount + side)*trackLength;
        const wholeTrackInFile = trackOffset + trackLength <= floppyDisk.binary.length;
        if (!wholeTrackInFile) {
            return;
        }
        const track = readDmkTrack(floppyDisk, new TrackPosition(cylinder, side), trackOffset, false,
            alwaysUseStride1);
        const isRealData = track.sectors.length > 0 && track.sectors.every(sector =>
            sector.getCylinderNumber() === cylinder && sector.hasValidIdCrc() &&
            sector.dataIndex !== undefined && sector.getDataCrc() === sector.computeDataCrc());
        if (!isRealData) {
            return;
        }
        annotateDmkTrack(track, annotations);
        floppyDisk.tracks.push(track);
    }
}

/**
 * Add a track's annotations: its table of pointers, and each sector's ID and data fields.
 *
 * @param track the track, with its sectors.
 * @param annotations the list to add them to.
 */
function annotateDmkTrack(track: DmkTrack, annotations: ProgramAnnotation[]): void {
    const trackOffset = track.offset;
    annotations.push(new ProgramAnnotation(`Track ${track.trackPosition.cylinderNumber} header`,
        trackOffset, trackOffset + TRACK_HEADER_SIZE));

    for (const sector of track.sectors) {
        let i = trackOffset + sector.offset;
        const byteStride = sector.getByteStride();

        annotations.push(new ProgramAnnotation("Sector ID access mark (" +
            (sector.density === Density.DOUBLE ? "double" : "single") + " density)",
            i, i + byteStride));
        i += byteStride;

        annotations.push(new ProgramAnnotation("Cylinder " + sector.getCylinderNumber(),
            i, i + byteStride));
        i += byteStride;

        annotations.push(new ProgramAnnotation("Side " + sector.getSide(),
            i, i + byteStride));
        i += byteStride;

        annotations.push(new ProgramAnnotation("Sector " + sector.getSectorNumber(),
            i, i + byteStride));
        i += byteStride;

        const sectorLength = sector.getSectorSize();
        annotations.push(new ProgramAnnotation("Length " + sectorLength, i, i + byteStride));
        i += byteStride;

        const actualIdamCrc = sector.getIdamCrc();
        const expectedIdamCrc = sector.computeIdamCrc();
        let idamCrcLabel = "IDAM CRC";
        if (actualIdamCrc === expectedIdamCrc) {
            idamCrcLabel += " (valid)";
        } else {
            idamCrcLabel += ` (got 0x${toHexWord(actualIdamCrc)}, expected 0x${toHexWord(expectedIdamCrc)})`;
        }
        annotations.push(new ProgramAnnotation(idamCrcLabel, i, i + 2*byteStride));
        i += 2*byteStride;

        if (sector.dataIndex !== undefined) {
            // Skip the padding between the ID and the data.
            i = trackOffset + sector.offset + (sector.dataIndex - 1) * byteStride;

            annotations.push(new ProgramAnnotation("Data access mark" + (sector.isDeleted() ? " (deleted)" : ""),
                i, i + byteStride));
            i += byteStride;

            annotations.push(new ProgramAnnotation("Sector data", i, i + sectorLength * byteStride));
            i += sectorLength * byteStride;

            const actualDataCrc = sector.getDataCrc();
            const expectedDataCrc = sector.computeDataCrc();
            if (actualDataCrc !== undefined && expectedDataCrc !== undefined) {
                let dataCrcLabel = "Data CRC";
                if (actualDataCrc === expectedDataCrc) {
                    dataCrcLabel += " (valid)";
                } else {
                    dataCrcLabel += ` (got 0x${toHexWord(actualDataCrc)}, expected 0x${toHexWord(expectedDataCrc)})`;
                }
                annotations.push(new ProgramAnnotation(dataCrcLabel, i, i + 2 * byteStride));
                i += 2 * byteStride;
            }
        }
    }
}

/**
 * The length of the header that cw2dmk wrote before version 4.6.0 when it was built for a 64-bit computer: the
 * compiler made the header's last field 8 bytes long, and aligned it on 8 bytes, so 8 bytes too many come before
 * the first track. They're all zero. See "DMK files can have a 24-byte header" in FLOPPY_FORMATS.md.
 */
const LONG_FILE_HEADER_SIZE = 24;

/**
 * Decode a DMK floppy disk file.
 *
 * A file with a 24-byte header (see {@link LONG_FILE_HEADER_SIZE}) is decoded without the 8 extra bytes, so the
 * disk's binary is an ordinary DMK file, and so is what's saved if the disk is changed.
 *
 * @param options how strict to be; see FloppyDecodeOptions.
 */
export function decodeDmkFloppyDisk(binary: Uint8Array, options: FloppyDecodeOptions): DmkFloppyDisk | undefined {
    return decodeDmkWithStandardHeader(binary, options) ?? decodeDmkWithLongHeader(binary, options);
}

/**
 * Decode a DMK file with a 24-byte header, or return undefined if this isn't one. Only for a file that doesn't decode
 * with the standard header, which one with a long header never does: every pointer then misses its ID address mark by
 * 8 bytes, so there are no sectors.
 */
function decodeDmkWithLongHeader(binary: Uint8Array, options: FloppyDecodeOptions): DmkFloppyDisk | undefined {
    const extraBytes = binary.subarray(FILE_HEADER_SIZE, LONG_FILE_HEADER_SIZE);
    if (binary.length <= LONG_FILE_HEADER_SIZE || extraBytes.some(b => b !== 0)) {
        return undefined;
    }

    const standardBinary = concatByteArrays([
        binary.subarray(0, FILE_HEADER_SIZE),
        binary.subarray(LONG_FILE_HEADER_SIZE),
    ]);
    const floppyDisk = decodeDmkWithStandardHeader(standardBinary, options);

    // The pointers have only 14 bits, so on another file one can land on an 0xFE by chance, but not on a whole ID.
    const hasValidId = floppyDisk?.tracks.some(track => track.sectors.some(sector => sector.hasValidIdCrc()));
    if (floppyDisk === undefined || !hasValidId) {
        return undefined;
    }
    TRS80_FLOPPY_LOGGER.warn("The DMK file has a 24-byte header, as old 64-bit versions of cw2dmk wrote, " +
        "so it was read without the 8 extra bytes");
    return floppyDisk;
}

/**
 * Decode a DMK file whose header is the standard 16 bytes. See {@link decodeDmkFloppyDisk}.
 */
function decodeDmkWithStandardHeader(binary: Uint8Array, options: FloppyDecodeOptions): DmkFloppyDisk | undefined {
    const error: string | undefined = undefined;
    const annotations: ProgramAnnotation[] = [];

    if (binary.length < FILE_HEADER_SIZE) {
        TRS80_FLOPPY_LOGGER.trace("DMK: File too short (" + binary.length + " < " + FILE_HEADER_SIZE + ")");
        return undefined;
    }

    // Decode the header. Comments marked [DMK] are from David Keil's original documentation.

    // [DMK] If this byte is set to FFH the disk is `write protected', 00H allows writing.
    const writeProtected = binary[0] === 0xFF;
    if (binary[0] !== 0x00 && binary[0] !== 0xFF) {
        TRS80_FLOPPY_LOGGER.trace("DMK: First byte not 0x00 or 0xFF (0x" + toHexByte(binary[0]) + ")");
        return undefined;
    }
    annotations.push(new ProgramAnnotation(writeProtected ? "Write protected" : "Writable",
        0, 1));

    // [DMK] Number of tracks on virtual disk. Since tracks start at 0 this value will be one greater
    // than the highest track written to the disk. So a disk with 40 tracks will have a value
    // of 40 (28H) in this field after formatting while the highest track written would be 39.
    // This field is updated after a track is formatted if the track formatted is greater than
    // or equal to the current number of tracks. Re-formatting a disk with fewer tracks will
    // NOT reduce the number of tracks on the virtual disk. Once a virtual disk has allocated
    // space for a track it will NEVER release it. Formatting a virtual disk with 80 tracks
    // then re-formatting it with 40 tracks would waste space just like formatting only 40
    // tracks on an 80 track drive. The emulator and TRS-80 operating system don't care.
    // To re-format a virtual disk with fewer tracks use the /I option at start-up to
    // delete and re-create the virtual disk first, then re-format to save space.
    //
    // [DMK] Note: This field should NEVER be modified. Changing this number will cause TRS-80
    // operating system disk errors. (Like reading an 80 track disk in a 40 track drive)
    //
    // Any count is possible (up to DMK_MAX_CYLINDERS). The file must still hold at least one track,
    // which is checked below.
    const trackCount = binary[1];
    annotations.push(new ProgramAnnotation(trackCount + " tracks", 1, 2));

    // [DMK] This is the track length for the virtual disk. By default the value is 1900H, 80H bytes
    // more than the actual track length, this gives a track length of 6272 bytes. A real double
    // density track length is approx. 6250 bytes. This is the default value when a virtual disk is created.
    // Values for other disk and format types are 0CC0H for single density 5.25" floppies,
    // 14E0H for single density 8" floppies and 2940H for double density 8" floppies. The max value is 2940H.
    // For normal formatting of disks the values of 1900H and 2940H for 5.25" and 8" are used.
    // The emulator will write two bytes and read every second byte when in single density to maintain
    // proper sector spacing, allowing mixed density disks. Setting the track length must be done before
    // a virtual disk is formatted or the disk will have to be re-formatted and since the space for the
    // disk has already been allocated no space will be saved.
    //
    // [DMK] WARNING: Bytes are entered in reverse order (ex. 2940H would be entered, byte 2=40, byte 3=29).
    //
    // [DMK] Note: No modification of the track length is necessary, doing so only saves space and is not
    // necessary to normal operation. The values for all normal 5.25" and 8" disks are set when the
    // virtual disk is created. DON'T modify the track length unless you understand these instructions completely.
    // Nothing in the PC world can be messed up by improper modification but any other virtual disk mounted
    // in the emulator with an improperly modified disk could have their data scrambled.
    const trackLength = word(binary[3], binary[2]);
    if (trackLength > MAX_TRACK_LENGTH) {
        TRS80_FLOPPY_LOGGER.trace("DMK: Track length too long (" + trackLength + " > " + MAX_TRACK_LENGTH + ")");
        return undefined;
    }
    // Each track starts with its table of IDAM pointers. This also rejects all-zero files,
    // which would otherwise pass every header check as a disk with no tracks.
    if (trackLength < TRACK_HEADER_SIZE) {
        TRS80_FLOPPY_LOGGER.trace("DMK: Track length too short (" + trackLength + " < " + TRACK_HEADER_SIZE + ")");
        return undefined;
    }
    annotations.push(new ProgramAnnotation(trackLength + " bytes per track", 2, 4));

    // [DMK] Virtual disk option flags.
    //
    // [DMK] Bit 4 of this byte, if set, means this is a single sided ONLY disk. This bit is set if the
    // user selects single sided during disk creation and should not require modification. This flag is
    // used only to save PC hard disk space and is never required.
    //
    // [DMK] Bit 6 of this byte, if set, means this disk is to be single density size and the emulator
    // will access one byte instead of two when doing I/O in single density. Double density can still
    // be written to a single density disk but with half the track length only 10 256 byte sectors can be
    // written in either density. Mixed density is also possible but sector timing may be off so protected
    // disks may not work, a maximum of 10 256 byte sectors of mixed density can be written to a
    // single density disk. A program like "Spook House" which has a mixed density track 0 with 1 SD sector
    // and 1 DD sector and the rest of the disk consisting of 10 SD sectors/track will work with this flag set
    // and save half the PC hard disk space. The protected disk "Super Utility + 3.0" however has 6 SD and 6 DD
    // sectors/track for a total of 12 256 byte sectors/track. This disk cannot be single density.
    // This bit is set if the user selects single density during disk creation and should
    // not require modification. This flag is used only to save PC hard disk space and is never required.
    //
    // [DMK] Bit 7 of this byte, if set, means density is to be ignored when accessing this disk. The disk MUST
    // be formatted in double density but the emulator will then read and write the sectors in either density.
    // The emulator will access one byte instead of two when doing I/O in single density.
    // This flag was an early way to support mixed density disks it is no longer needed for this purpose.
    // It is now used for compatibility with old virtual disks created without the double byte now used when in
    // single density. This bit can be set manually in a hex editor to access old virtual disks written
    // in single density.
    const flags = binary[4];
    const flagParts: string[] = [];
    const singleSided = (flags & FLAG_SINGLE_SIDED) !== 0;
    if (singleSided) {
        flagParts.push("SS");
    }
    const singleDensity = (flags & FLAG_SINGLE_DENSITY) !== 0;
    if (singleDensity) {
        flagParts.push("SD");
    }
    const ignoreDensity = (flags & FLAG_IGNORE_DENSITY) !== 0;
    if (ignoreDensity) {
        flagParts.push("ignore density");
    }
    // Either bit means that bytes are never doubled.
    const alwaysUseStride1 = singleDensity || ignoreDensity;
    annotations.push(new ProgramAnnotation("Flags: [" + flagParts.join(",") + "]", 4, 5));

    // Some writers leave off trailing tracks, such as the unformatted back of a single-sided
    // disk in a double-sided image. Read the whole tracks that are there, and treat the
    // rest as unformatted.
    const sideCount = singleSided ? 1 : 2;
    const expectedTrackCount = sideCount*trackCount;
    const presentTrackCount = Math.min(expectedTrackCount,
        Math.floor((binary.length - FILE_HEADER_SIZE)/trackLength));
    if (presentTrackCount === 0) {
        TRS80_FLOPPY_LOGGER.trace(`DMK: File too short for one track (${binary.length} < ${FILE_HEADER_SIZE} + ${trackLength})`);
        return undefined;
    }

    // Check that these are zero.
    for (let i = 5; i < 12; i++) {
        if (binary[i] !== 0x00) {
            TRS80_FLOPPY_LOGGER.trace("DMK: Reserved byte " + i + " is not zero (0x" + toHexByte(binary[i]) + ")");
            return undefined;
        }
    }
    annotations.push(new ProgramAnnotation("Reserved", 5, 12));

    // [DMK] Must be zero if virtual disk is in emulator's native format.
    //
    // [DMK] Must be 12345678h if virtual disk is a REAL disk specification file used to access
    // REAL TRS-80 floppies in compatible PC drives.
    if (binary[12] + binary[13] + binary[14] + binary[15] !== 0x00) {
        TRS80_FLOPPY_LOGGER.trace("DMK: Bytes 12 through 15 are not zero");
        return undefined;
    }
    annotations.push(new ProgramAnnotation("Virtual disk", 12, 16));

    const floppyDisk = new DmkFloppyDisk(binary, error, annotations,
        writeProtected, trackCount, trackLength, flags);

    // Read the tracks.
    let binaryOffset = FILE_HEADER_SIZE;
    for (let cylinder = 0; cylinder < trackCount; cylinder++) {
        for (let side = 0; side < sideCount; side++) {
            if (floppyDisk.tracks.length === presentTrackCount) {
                break;
            }
            const track = readDmkTrack(floppyDisk, new TrackPosition(cylinder, side), binaryOffset, true,
                alwaysUseStride1);
            annotateDmkTrack(track, annotations);
            floppyDisk.tracks.push(track);
            binaryOffset += trackLength;
        }
    }
    if (presentTrackCount === expectedTrackCount) {
        readUncountedTracks(floppyDisk, sideCount, alwaysUseStride1, annotations);
    }

    floppyDisk.computeSectorMap();
    const geometryValid = floppyDisk.computeGeometry();
    if (!geometryValid) {
        TRS80_FLOPPY_LOGGER.trace("DMK: No sectors");
        return undefined;
    }
    if (options.requireBootTrack && floppyDisk.getGeometry().bootTrack === undefined) {
        TRS80_FLOPPY_LOGGER.trace("DMK: No sectors on cylinder 0 side 0");
        return undefined;
    }

    return floppyDisk;
}

/**
 * Why a file named as a DMK that {@link decodeDmkFloppyDisk} rejects has no disk in it, if its header is a DMK's: it
 * was cut off before the first track ended, or none of its tracks has a sector, as a read of a blank disk leaves it.
 * Undefined if the header isn't a DMK's, so that the file is something else.
 */
export function explainEmptyDmk(binary: Uint8Array): string | undefined {
    if (binary.length < FILE_HEADER_SIZE) {
        return undefined;
    }
    const writeProtect = binary[0];
    const trackCount = binary[1];
    const trackLength = word(binary[3], binary[2]);
    const isHeader = (writeProtect === 0x00 || writeProtect === 0xFF) &&
        trackCount > 0 && trackCount <= DMK_MAX_CYLINDERS &&
        trackLength >= TRACK_HEADER_SIZE && trackLength <= MAX_TRACK_LENGTH &&
        binary.subarray(5, FILE_HEADER_SIZE).every(b => b === 0);
    if (!isHeader) {
        return undefined;
    }

    if (binary.length < FILE_HEADER_SIZE + trackLength) {
        return "the DMK file ends before its first track does";
    }
    return "the DMK file has no sectors, so the disk was blank or nothing on it could be read";
}
