/**
 * Classes for reading MMSFORTH diskettes (Miller Microcomputer Services, 1979 to 1985) for the Models I
 * and III.
 *
 * An MMSFORTH disk has no directory and no files. It's a row of 1,024-byte Forth blocks, read and written by
 * number. A block of source text is a screen of 16 lines of 64 characters, with no line ends, whose first line is
 * by convention a comment that says what the block is. We show each block that's in use as a file.
 *
 * Sectors are counted across the whole disk, in the order of their numbers on each track (no skew). The first two
 * are the boot section, and block k is the four from 2 + 4k. The *MMSFORTH Users Manual* v2.0 (section 2.1)
 * gives 87 blocks for a 35-track Model I disk, 99 for a 40-track one, and 179 for a Model III disk, and
 * the disks agree: the menus on the system disks name the blocks that their programs are in.
 */

import {concatByteArrays} from "teamten-ts-utils";
import {FileDamage, type FloppyFileContents} from "./FileDamage.js";
import {Density, FloppyDisk, SectorPosition, TrackPosition} from "./FloppyDisk.js";
import type {FloppyDirEntry, FloppyFileSystem} from "./FloppyFileSystem.js";
import {bytesToText, isPrintable} from "./DiskUtils.js";
import {DatePrecision} from "./DatePrecision.js";
import {RawBinaryFile} from "./RawBinaryFile.js";
import {TextFile} from "./TextFile.js";

// Bytes in a Forth block.
const BLOCK_SIZE = 1024;

// Bytes in a sector.
const SECTOR_SIZE = 256;

const SECTORS_PER_BLOCK = BLOCK_SIZE/SECTOR_SIZE;

// Sectors before block 0.
const BOOT_SECTOR_COUNT = 2;

// Characters in a line of a block of source text.
const LINE_LENGTH = 64;

// What FORMAT writes to every sector: this many bytes of FILL_BYTE, then a copyright notice.
const FILL_LENGTH = 208;
const FILL_BYTE = 0xE5;

// The notice on a formatted sector, without its year (1981 or 1984). Some sectors have it in upper case.
const FORMAT_STAMP = "MMSFORTH (C) 19";

// The start of the banner on a system disk, which runs across the boot section's two sectors.
const SYSTEM_BANNER = "MMSFORTH SYSTEM";

/**
 * Which model's disk it is, which decides how the sectors are arranged.
 */
export interface MmsForthLayout {
    readonly model: 1 | 3;
    readonly density: Density;
    readonly sectorsPerTrack: number;
    // Number of the first sector on each track.
    readonly firstSectorNumber: number;
    // How a system disk's boot sector starts: a jump, then the address and the sector to load from. The byte after
    // these is the number of sectors to load.
    readonly bootPrefix: readonly number[];
}

const LAYOUTS: readonly MmsForthLayout[] = [
    {
        model: 1,
        density: Density.SINGLE,
        sectorsPerTrack: 10,
        firstSectorNumber: 0,
        bootPrefix: [0xC3, 0x7C, 0x42, 0x00, 0x43, 0x00, 0x01],
    },
    {
        model: 3,
        density: Density.DOUBLE,
        sectorsPerTrack: 18,
        firstSectorNumber: 1,
        bootPrefix: [0xC3, 0xB4, 0x43, 0x00, 0x44, 0x00, 0x02],
    },
];

/**
 * Position of a sector, counted from the start of the disk.
 */
function sectorPosition(layout: MmsForthLayout, sector: number): SectorPosition {
    return SectorPosition.make(Math.floor(sector/layout.sectorsPerTrack), 0,
        layout.firstSectorNumber + sector % layout.sectorsPerTrack);
}

/**
 * Whether the sector is as FORMAT left it.
 */
function isFormattedSector(data: Uint8Array): boolean {
    return data.subarray(0, FILL_LENGTH).every(b => b === FILL_BYTE);
}

/**
 * Whether the block holds nothing: every sector is as FORMAT left it, or every byte is the same (people cleared
 * blocks to spaces or zeros).
 */
function isEmptyBlock(data: Uint8Array): boolean {
    if (data.every(b => b === data[0])) {
        return true;
    }
    for (let i = 0; i < data.length; i += SECTOR_SIZE) {
        if (!isFormattedSector(data.subarray(i, i + SECTOR_SIZE))) {
            return false;
        }
    }
    return true;
}

/**
 * A block that's in use, shown as a file.
 */
export class MmsForthBlock implements FloppyDirEntry {
    public readonly blockNumber: number;
    // The first line of a source block, which says what it is, or an empty string for a block that isn't text.
    public readonly title: string;
    private readonly text: boolean;
    private readonly system: boolean;

    /**
     * @param blockNumber the number that Forth uses for the block when the disk is in drive 0.
     * @param title the first line of a source block, trimmed.
     * @param text whether the block is source text.
     * @param system whether the block is part of the compiled system that the boot sector loads.
     */
    constructor(blockNumber: number, title: string, text: boolean, system: boolean) {
        this.blockNumber = blockNumber;
        this.title = title;
        this.text = text;
        this.system = system;
    }

    /**
     * A name that we make up from the block's number, such as "BLOCK040.FTH", since blocks have no names.
     */
    public getFilename(extensionSeparator: string): string {
        return "BLOCK" + this.blockNumber.toString().padStart(3, "0") + extensionSeparator + (this.text ? "FTH" : "BIN");
    }

    public getSize(): number {
        return BLOCK_SIZE;
    }

    /**
     * Blocks have no dates.
     */
    public getDate(): Date | undefined {
        return undefined;
    }

    public getDatePrecision(): DatePrecision {
        return DatePrecision.DAY;
    }

    /**
     * Whether this is source text, whose bytes mmsForthTextToHost() can convert.
     */
    public isText(): boolean {
        return this.text;
    }

    /**
     * The block's contents as a file. Use this instead of decodeTrs80File(), which goes by the contents, and can take
     * source text whose lines start with numbers for a BASIC program, or compiled code for a CMD program.
     *
     * @param binary the block's bytes.
     */
    public toTrs80File(binary: Uint8Array): TextFile | RawBinaryFile {
        return this.text ? new TextFile(binary) : new RawBinaryFile(binary);
    }

    /**
     * Whether this is part of the compiled system.
     */
    public isSystemFile(): boolean {
        return this.system;
    }

    public isHidden(): boolean {
        return false;
    }
}

/**
 * An MMSFORTH disk.
 */
export class MmsForth implements FloppyFileSystem<MmsForthBlock> {
    public readonly disk: FloppyDisk;
    public readonly layout: MmsForthLayout;
    public readonly nameAndVersion: string;
    // The version in the banner, such as "2.0", or undefined for a data disk.
    public readonly systemVersion: string | undefined;
    // Number of blocks on the disk, whether or not they're in use.
    public readonly blockCount: number;
    // The blocks in use.
    public readonly blocks: MmsForthBlock[];

    /**
     * @param disk the floppy.
     * @param layout how the sectors are arranged.
     * @param version the version of a system disk.
     * @param blockCount number of blocks on the disk.
     * @param systemBlockCount number of blocks at the start that the boot sector loads.
     */
    constructor(disk: FloppyDisk, layout: MmsForthLayout, version: string | undefined, blockCount: number,
                systemBlockCount: number) {

        this.disk = disk;
        this.layout = layout;
        this.systemVersion = version;
        this.nameAndVersion = version === undefined ? "MMSFORTH" : "MMSFORTH " + version;
        this.blockCount = blockCount;
        this.blocks = [];
        for (let blockNumber = 0; blockNumber < blockCount; blockNumber++) {
            const {binary, damage} = this.readBlock(blockNumber);
            // List a damaged block even if what's left of it looks empty, so that the damage shows.
            if (!damage.isDamaged() && isEmptyBlock(binary)) {
                continue;
            }
            const contents = bytesToText(binary);
            const text = isPrintable(contents);
            this.blocks.push(new MmsForthBlock(blockNumber, text ? contents.substring(0, LINE_LENGTH).trim() : "",
                text, blockNumber < systemBlockCount));
        }
    }

    /**
     * Every block in use, in order.
     */
    public getDirEntries(includeSystemFiles: boolean): MmsForthBlock[] {
        return this.blocks.filter(block => includeSystemFiles || !block.isSystemFile());
    }

    /**
     * The block's four sectors.
     */
    public getFileSectorPositions(block: MmsForthBlock): SectorPosition[] {
        return this.blockSectorPositions(block.blockNumber);
    }

    /**
     * The block's 1,024 bytes. A sector that can't be read counts as zeros.
     */
    public readFile(block: MmsForthBlock): Uint8Array {
        return this.readFileWithDamage(block).binary;
    }

    /**
     * The contents of the block, as with readFile(), and the sectors that were missing or had CRC errors.
     */
    public readFileWithDamage(block: MmsForthBlock): FloppyFileContents {
        return this.readBlock(block.blockNumber);
    }

    /**
     * The four sectors of a block, in order.
     */
    private blockSectorPositions(blockNumber: number): SectorPosition[] {
        const firstSector = BOOT_SECTOR_COUNT + blockNumber*SECTORS_PER_BLOCK;
        const positions: SectorPosition[] = [];
        for (let i = 0; i < SECTORS_PER_BLOCK; i++) {
            positions.push(sectorPosition(this.layout, firstSector + i));
        }
        return positions;
    }

    /**
     * Read a block by its number.
     */
    private readBlock(blockNumber: number): FloppyFileContents {
        const damage = new FileDamage();
        const parts: Uint8Array[] = [];
        for (const position of this.blockSectorPositions(blockNumber)) {
            const sector = this.disk.readSector(position, this.layout.density);
            if (sector === undefined || sector.data.length !== SECTOR_SIZE) {
                damage.missingSectors.push(position);
                parts.push(new Uint8Array(SECTOR_SIZE));
            } else {
                if (sector.crcError) {
                    damage.crcErrorSectors.push(position);
                }
                parts.push(sector.data);
            }
        }
        return {binary: concatByteArrays(parts), damage};
    }
}

/**
 * Convert a block of source text to plain host text: its lines of 64 characters, each without its trailing spaces and
 * ending in a newline. Empty lines are kept, so that a line's number is still its place in the block.
 */
export function mmsForthTextToHost(data: Uint8Array): Uint8Array {
    const out: number[] = [];
    for (let i = 0; i < data.length; i += LINE_LENGTH) {
        let end = Math.min(i + LINE_LENGTH, data.length);
        while (end > i && data[end - 1] === 0x20) {
            end--;
        }
        out.push(... data.subarray(i, end), 0x0A);
    }
    return new Uint8Array(out);
}

/**
 * Decode an MMSFORTH disk, or return undefined if it isn't one. MMSFORTH has no directory to check, so this goes by its
 * name in the boot section: in the banner of a system disk, whose boot code must match too, or in what FORMAT
 * writes to every sector, which is all that a data disk has there.
 */
export function decodeMmsForth(disk: FloppyDisk): MmsForth | undefined {
    const geometry = disk.getGeometry();
    const layout = LAYOUTS.find(layout => layout.density === geometry.modalDataDensity &&
        layout.sectorsPerTrack === geometry.modalDataSectorSpan && geometry.modalDataSectorSize === SECTOR_SIZE);
    if (layout === undefined) {
        return undefined;
    }

    // The Model III's banner starts in its second sector and the Model I's crosses into it. Each is followed by the version.
    const parts: Uint8Array[] = [];
    for (let i = 0; i < BOOT_SECTOR_COUNT; i++) {
        const sector = disk.readSector(sectorPosition(layout, i), layout.density);
        if (sector === undefined || sector.data.length !== SECTOR_SIZE) {
            return undefined;
        }
        parts.push(sector.data);
    }
    const boot = concatByteArrays(parts);

    let version: string | undefined = undefined;
    let systemBlockCount = 0;
    if (layout.bootPrefix.every((b, i) => boot[i] === b)) {
        const text = bytesToText(boot);
        const banner = text.indexOf(SYSTEM_BANNER);
        if (banner === -1) {
            return undefined;
        }
        version = /V(\d\.\d+)/.exec(text.substring(banner))?.[1];
        // The boot sector loads from the second sector on. A block that it loads only part of is still the system's.
        const loadedSectorCount = boot[layout.bootPrefix.length];
        systemBlockCount = Math.ceil((loadedSectorCount + 1 - BOOT_SECTOR_COUNT)/SECTORS_PER_BLOCK);
    } else {
        const stamp = bytesToText(boot.subarray(FILL_LENGTH, SECTOR_SIZE)).toUpperCase();
        if (!isFormattedSector(boot) || !stamp.includes(FORMAT_STAMP)) {
            return undefined;
        }
    }

    // Stop at the first cylinder in the other density, which was left by an earlier format. A cylinder where nothing
    // could be read still counts, since its blocks have numbers.
    let cylinderCount = 0;
    while (cylinderCount < geometry.cylinderCount) {
        const track = geometry.trackMap.get(new TrackPosition(cylinderCount, 0).key());
        if (track !== undefined && track.modalDensity !== layout.density) {
            break;
        }
        cylinderCount++;
    }
    const blockCount = Math.floor((cylinderCount*layout.sectorsPerTrack - BOOT_SECTOR_COUNT)/SECTORS_PER_BLOCK);

    return new MmsForth(disk, layout, version, blockCount, systemBlockCount);
}
