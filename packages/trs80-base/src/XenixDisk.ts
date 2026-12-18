/**
 * The block stream of a TRS-80 Model 16 and 6000 Xenix floppy, which both its tar archives (XenixTar.ts) and its
 * file systems (XenixFs.ts) are laid out in. See "Xenix tar disks" in FLOPPY_FORMATS.md. A {@link XenixLayout}
 * says where a file system's blocks are, on a floppy or on a hard disk (XenixHardDisk.ts).
 *
 * Track 0 (cylinder 0 side 0) is the boot track, in FM, which Xenix doesn't use for data. The stream starts on the
 * next track and runs to the end of the disk, through each track's sixteen 512-byte sectors in sector number
 * order. Tracks count linearly as cylinder*sides + side, so on a two-sided disk the stream starts on cylinder 0
 * side 1.
 */

import type {DiskVolume} from "./DiskVolume.js";
import {Density, FloppyDisk, SectorPosition} from "./FloppyDisk.js";

/**
 * Bytes in each sector, and so in each block of the stream.
 */
export const XENIX_BLOCK_SIZE = 512;

// Sectors on each data track, numbered from 1.
const SECTORS_PER_TRACK = 16;

// Number of the first sector of a track.
const FIRST_SECTOR_NUMBER = 1;

// The first track of the stream, counting linearly as cylinder*sides + side.
const FIRST_DATA_TRACK = 1;

/**
 * Whether the disk's data tracks are Xenix's: sixteen double-density 512-byte sectors numbered from 1.
 */
export function hasXenixGeometry(disk: FloppyDisk): boolean {
    const geometry = disk.getGeometry();
    return geometry.modalDataSectorSpan === SECTORS_PER_TRACK && geometry.modalDataSectorSize === XENIX_BLOCK_SIZE &&
        geometry.modalDataDensity === Density.DOUBLE && geometry.firstSectorNumber === FIRST_SECTOR_NUMBER;
}

/**
 * The position of a block of the stream.
 *
 * @param blockIndex index of the block within the stream, from 0.
 * @param sideCount the number of sides that the stream spans: 1 or 2.
 */
export function xenixBlockPosition(blockIndex: number, sideCount: number): SectorPosition {
    const track = FIRST_DATA_TRACK + Math.floor(blockIndex/SECTORS_PER_TRACK);
    const sectorNumber = FIRST_SECTOR_NUMBER + blockIndex % SECTORS_PER_TRACK;
    return SectorPosition.make(Math.floor(track/sideCount), track % sideCount, sectorNumber);
}

/**
 * The number of blocks in the stream when it spans the given number of sides.
 */
export function xenixBlockCount(disk: FloppyDisk, sideCount: number): number {
    const trackCount = disk.getGeometry().cylinderCount*sideCount;
    return Math.max(0, trackCount - FIRST_DATA_TRACK)*SECTORS_PER_TRACK;
}

/**
 * Read a block of the stream, or return undefined if it's past the end of the stream, or its sector is missing
 * or the wrong size.
 *
 * @param disk the floppy.
 * @param blockIndex index of the block within the stream, from 0.
 * @param sideCount the number of sides that the stream spans: 1 or 2.
 */
export function readXenixBlock(disk: FloppyDisk, blockIndex: number, sideCount: number): Uint8Array | undefined {
    if (blockIndex < 0 || blockIndex >= xenixBlockCount(disk, sideCount)) {
        return undefined;
    }
    const sector = disk.readSector(xenixBlockPosition(blockIndex, sideCount));
    return sector === undefined || sector.data.length !== XENIX_BLOCK_SIZE ? undefined : sector.data;
}

/**
 * Where a Xenix file system's blocks are on the volume that holds it.
 */
export interface XenixLayout {
    /**
     * The floppy or hard disk that holds the blocks.
     */
    readonly volume: DiskVolume;

    /**
     * The number of blocks that the volume holds from the file system's block 0.
     */
    readonly blockCount: number;

    /**
     * The sides of a floppy that the blocks span, or undefined on a hard disk.
     */
    readonly sideCount: number | undefined;

    /**
     * The position on the volume of a block of the file system.
     *
     * @param blockIndex the block's number in the file system, from 0.
     */
    blockPosition(blockIndex: number): SectorPosition;
}

/**
 * A floppy's block stream, spanning one side or two.
 */
export class XenixFloppyLayout implements XenixLayout {
    public readonly volume: FloppyDisk;
    public readonly blockCount: number;
    public readonly sideCount: number;

    /**
     * @param disk the floppy.
     * @param sideCount the sides that the stream spans: 1 or 2.
     */
    constructor(disk: FloppyDisk, sideCount: number) {
        this.volume = disk;
        this.sideCount = sideCount;
        this.blockCount = xenixBlockCount(disk, sideCount);
    }

    /**
     * The block's position in the stream, from xenixBlockPosition().
     */
    public blockPosition(blockIndex: number): SectorPosition {
        return xenixBlockPosition(blockIndex, this.sideCount);
    }
}

/**
 * Read a block of a file system, or return undefined if it's past the end of the volume, or its sector is missing
 * or the wrong size.
 */
export function readXenixLayoutBlock(layout: XenixLayout, blockIndex: number): Uint8Array | undefined {
    if (blockIndex < 0 || blockIndex >= layout.blockCount) {
        return undefined;
    }
    const sector = layout.volume.readSector(layout.blockPosition(blockIndex));
    return sector === undefined || sector.data.length !== XENIX_BLOCK_SIZE ? undefined : sector.data;
}
