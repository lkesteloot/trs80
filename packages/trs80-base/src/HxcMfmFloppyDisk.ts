/**
 * HxC MFM floppy images, HxC Floppy Emulator's other cell stream format (HFE is the usual one, see
 * HfeFloppyDisk.ts). The header and a track list come first, and each track is one side's cell stream,
 * most significant bit first, at an offset of its own. Unlike HFE, which always stores a cell for each
 * half of an MFM cell, so that an FM bit takes four, a track can be at FM's own rate, two cells a bit. We
 * try each track both ways, as is and with each cell doubled into HFE's layout, and keep whichever finds
 * more sectors, so we don't depend on the header's bit rate. We read these images but don't write them.
 *
 * Layout (all little-endian): "HXCMFM\0", the track count (16 bits), the side count (8), the RPM (16), the
 * bit rate in kbit/s (16), the interface mode (8), and the offset of the track list (32). Each entry of the
 * track list is 11 bytes: the track (16), the side (8), the length in bytes (32), and the offset (32).
 *
 * The format is HxC2001's (libhxcfe's mfm_loader); see FLOPPY_FORMATS.md.
 */

import {
    FloppyDecodeOptions,
    FloppyDisk,
    FloppyDiskGeometry,
    SectorData,
    SectorPosition,
    TrackPosition,
} from "./FloppyDisk.js";
import {
    CellStream,
    cellStreamSectorData,
    decodeCellStream,
    findCellStreamSector,
    HfeSector,
    makeCellStreamGeometry,
    MFM_CELLS_PER_BYTE,
} from "./HfeFloppyDisk.js";
import {ProgramAnnotation} from "./ProgramAnnotation.js";
import {matchesAscii} from "./DiskUtils.js";

// Print extra debug stuff.
const DEBUG = false;

// The first seven bytes of the file.
export const HXC_MFM_MAGIC = "HXCMFM\0";

// The size of the header, and where its fields are.
const HEADER_SIZE = 19;
const TRACK_COUNT_OFFSET = 7;
const SIDE_COUNT_OFFSET = 9;
const RPM_OFFSET = 10;
const BIT_RATE_OFFSET = 12;
const INTERFACE_MODE_OFFSET = 14;
const TRACK_LIST_OFFSET = 15;

// The size of an entry in the track list.
const TRACK_ENTRY_SIZE = 11;

/**
 * One side of one track that has sectors.
 */
class HxcMfmTrack {
    public readonly trackPosition: TrackPosition;
    // In the order they are on the disk.
    public readonly sectors: HfeSector[];
    // The number of cells in the stream that the sectors were found in, in HFE's layout.
    public readonly cellCount: number;

    constructor(trackPosition: TrackPosition, sectors: HfeSector[], cellCount: number) {
        this.trackPosition = trackPosition;
        this.sectors = sectors;
        this.cellCount = cellCount;
    }
}

/**
 * Entire HxC MFM floppy. It's read-only.
 */
export class HxcMfmFloppyDisk extends FloppyDisk {
    readonly className = "HxcMfmFloppyDisk";
    // Only the tracks that have sectors.
    public readonly tracks: HxcMfmTrack[];
    private readonly tracksByPosition = new Map<string,HxcMfmTrack>();
    // Set by computeGeometry(), which the decoder calls.
    private geometry: FloppyDiskGeometry | undefined = undefined;

    constructor(binary: Uint8Array, annotations: ProgramAnnotation[], tracks: HxcMfmTrack[]) {
        super(binary, undefined, annotations);
        this.tracks = tracks;
        for (const track of tracks) {
            this.tracksByPosition.set(track.trackPosition.key(), track);
        }
    }

    getDescription(): string {
        return "Floppy disk (HxC MFM)";
    }

    /**
     * Compute the geometry from the decoded sectors, as for HFE: the header's counts include blank tracks.
     *
     * @return whether successful, which it isn't if no track has sectors.
     */
    public computeGeometry(): boolean {
        this.geometry = makeCellStreamGeometry(this.tracks);
        return this.geometry !== undefined;
    }

    getGeometry(): FloppyDiskGeometry {
        if (this.geometry === undefined) {
            // The decoder rejects disks whose geometry can't be computed.
            throw new Error("HxC MFM geometry was not computed");
        }

        return this.geometry;
    }

    /**
     * Always write-protected, since we can't write this format.
     */
    public override isWriteProtected(): boolean {
        return true;
    }

    /**
     * The length of a turn in double-density bytes, from the length of the track's stream in HFE's layout, as
     * for HFE. A track with no sectors isn't kept, so its length isn't known.
     */
    public override getTurnLength(trackPosition: TrackPosition): number | undefined {
        const track = this.tracksByPosition.get(trackPosition.key());
        return track === undefined ? undefined : Math.floor(track.cellCount/MFM_CELLS_PER_BYTE);
    }

    readSector(sectorPosition: SectorPosition): SectorData | undefined {
        const track = this.tracksByPosition.get(sectorPosition.trackPosition.key());
        const sector = track === undefined ? undefined :
            findCellStreamSector(track.sectors, sectorPosition.sectorNumber);
        return sector === undefined ? undefined : cellStreamSectorData(sector);
    }
}

/**
 * Turn a track's bytes, most significant bit first, into a cell stream in HFE's order, least significant bit
 * first.
 *
 * @param doubled whether to follow each cell with a zero, which turns cells at FM's own rate into HFE's layout.
 */
function makeCellStream(bytes: Uint8Array, doubled: boolean): CellStream {
    const factor = doubled ? 2 : 1;
    const stream = new Uint8Array(bytes.length*factor);
    for (let i = 0; i < bytes.length*8; i++) {
        const cell = (bytes[i >> 3] >> (7 - (i & 7))) & 1;
        const index = i*factor;
        stream[index >> 3] |= cell << (index & 7);
    }
    return new CellStream(stream);
}

/**
 * Add the annotations for the file header and the track list.
 */
function annotateHeader(annotations: ProgramAnnotation[], view: DataView, entryCount: number,
                        trackListBegin: number): void {

    annotations.push(new ProgramAnnotation("Signature", 0, TRACK_COUNT_OFFSET));
    annotations.push(new ProgramAnnotation(view.getUint16(TRACK_COUNT_OFFSET, true) + " tracks",
        TRACK_COUNT_OFFSET, SIDE_COUNT_OFFSET));
    annotations.push(new ProgramAnnotation(view.getUint8(SIDE_COUNT_OFFSET) + " sides",
        SIDE_COUNT_OFFSET, RPM_OFFSET));
    annotations.push(new ProgramAnnotation("RPM: " + view.getUint16(RPM_OFFSET, true), RPM_OFFSET, BIT_RATE_OFFSET));
    annotations.push(new ProgramAnnotation("Bit rate: " + view.getUint16(BIT_RATE_OFFSET, true) + " kbps",
        BIT_RATE_OFFSET, INTERFACE_MODE_OFFSET));
    annotations.push(new ProgramAnnotation("Interface mode " + view.getUint8(INTERFACE_MODE_OFFSET),
        INTERFACE_MODE_OFFSET, TRACK_LIST_OFFSET));
    annotations.push(new ProgramAnnotation("Track list at " + trackListBegin, TRACK_LIST_OFFSET, HEADER_SIZE));

    for (let i = 0; i < entryCount; i++) {
        const begin = trackListBegin + i*TRACK_ENTRY_SIZE;
        const track = view.getUint16(begin, true);
        const side = view.getUint8(begin + 2);
        const length = view.getUint32(begin + 3, true);
        const offset = view.getUint32(begin + 7, true);
        annotations.push(new ProgramAnnotation(`Track ${track} side ${side}: ${length} bytes at ${offset}`,
            begin, begin + TRACK_ENTRY_SIZE));
    }
}

/**
 * Decode an HxC MFM file.
 *
 * @param options how strict to be; see FloppyDecodeOptions.
 */
export function decodeHxcMfmFloppyDisk(binary: Uint8Array, options: FloppyDecodeOptions):
    HxcMfmFloppyDisk | undefined {

    if (binary.length < HEADER_SIZE || !matchesAscii(binary, 0, HXC_MFM_MAGIC)) {
        if (DEBUG) console.log("HxC MFM: missing file magic number");
        return undefined;
    }

    const view = new DataView(binary.buffer, binary.byteOffset, binary.byteLength);
    const trackCount = view.getUint16(TRACK_COUNT_OFFSET, true);
    const sideCount = view.getUint8(SIDE_COUNT_OFFSET);
    if (sideCount < 1 || sideCount > 2) {
        if (DEBUG) console.log("HxC MFM: bad side count " + sideCount);
        return undefined;
    }
    const entryCount = trackCount*sideCount;
    const trackListBegin = view.getUint32(TRACK_LIST_OFFSET, true);
    if (trackListBegin + entryCount*TRACK_ENTRY_SIZE > binary.length) {
        if (DEBUG) console.log("HxC MFM: track list runs off the end of the file");
        return undefined;
    }

    const annotations: ProgramAnnotation[] = [];
    annotateHeader(annotations, view, entryCount, trackListBegin);

    const tracks: HxcMfmTrack[] = [];
    for (let i = 0; i < entryCount; i++) {
        const entry = trackListBegin + i*TRACK_ENTRY_SIZE;
        const trackNumber = view.getUint16(entry, true);
        const side = view.getUint8(entry + 2);
        const length = view.getUint32(entry + 3, true);
        const offset = view.getUint32(entry + 7, true);
        if (side >= sideCount || offset + length > binary.length) {
            if (DEBUG) console.log(`HxC MFM: bad track list entry ${i}`);
            continue;
        }

        // Keep whichever reading of the cells finds more sectors.
        const bytes = binary.subarray(offset, offset + length);
        let best: HxcMfmTrack | undefined = undefined;
        for (const doubled of [false, true]) {
            const stream = makeCellStream(bytes, doubled);
            const sectors = decodeCellStream(stream);
            if (sectors.length > (best?.sectors.length ?? 0)) {
                best = new HxcMfmTrack(new TrackPosition(trackNumber, side), sectors, stream.length);
            }
        }
        if (best !== undefined) {
            tracks.push(best);
        }
    }

    const floppyDisk = new HxcMfmFloppyDisk(binary, annotations, tracks);
    const geometryValid = floppyDisk.computeGeometry();
    if (!geometryValid) {
        if (DEBUG) console.log("HxC MFM: No sectors");
        return undefined;
    }
    if (options.requireBootTrack && floppyDisk.getGeometry().bootTrack === undefined) {
        if (DEBUG) console.log("HxC MFM: No sectors on cylinder 0 side 0");
        return undefined;
    }

    return floppyDisk;
}
