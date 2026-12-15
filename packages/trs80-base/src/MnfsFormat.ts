/**
 * MNFS's on-disk structures and block access: the constants, the checksums and hashes, the parsers for the
 * superblock, inode slots, and directory records, the block validators, and the block reader. They're shared by
 * Mnfs.ts (the reader), MnfsCheck.ts (the checker), MnfsWriter.ts (the writer), and MnfsCreate.ts.
 *
 * This file is internal to trs80-base: index.ts doesn't export it. The types here that are public are
 * re-exported by Mnfs.ts. See "MNFS" in FLOPPY_FORMATS.md.
 */

import {assertNever} from "z80-base";
import {DatePrecision} from "./DatePrecision.js";
import {Density, SectorPosition} from "./FloppyDisk.js";
import type {DiskVolume} from "./DiskVolume.js";
import {CRC_16_CCITT} from "./Crc16.js";
import {bytesToText} from "./DiskUtils.js";

// Bytes in a block (MNFS_SPEC.md section 1) and its log2, which the superblock must say.
export const BLOCK_SIZE = 256;
export const BLOCK_SIZE_LOG2 = 8;

// Sectors on a track, numbered from 0 (GEOMETRY.md section 2).
export const SECTORS_PER_TRACK = 18;

// The offset of a sealed block's CRC.
export const SEAL_OFFSET = 254;

// The magic numbers of the blocks (MNFS_SPEC.md sections 3, 5, 6.1, 7, 8, and 10).
export const SUPERBLOCK_MAGIC = "MNFS";
export const MKFS_MAGIC = "MKFS";
export const BITMAP_MAGIC = "BM";
export const OVERFLOW_MAGIC = "XB";
export const INTENT_MAGIC = "MNIR";
export const DIRECTORY_MAGIC = "DB";

// What the superblock must say for us to open the volume (MNFS_SPEC.md section 3).
export const SUPPORTED_MAJOR_VERSION = 1;
export const SUPPORTED_DRAFT_REVISION = 2;
export const DRAFT_INCOMPATIBLE_FEATURES = 0x80000000;

// The superblock's clusters per bitmap pair (MNFS_SPEC.md section 5).
export const CLUSTERS_PER_BITMAP_PAIR = 2016;
export const MAX_CLUSTERS = 65534;
export const MAX_CLUSTER_LOG2 = 7;

// "None" for a cluster number (MNFS_SPEC.md section 1).
export const NO_CLUSTER = 0xFFFF;

// The offset of inode 0 in the superblock, and the size of an inode (MNFS_SPEC.md section 6).
export const SUPERBLOCK_INODE_OFFSET = 128;
export const INODE_SIZE = 64;
export const INODES_PER_BLOCK = 4;
export const MAX_INLINE_EXTENTS = 6;
export const MAX_OVERFLOW_EXTENTS = 60;
export const MAX_INODES = 65535;

// Inode flag bits (MNFS_SPEC.md section 6).
export const INODE_FLAG_OVERFLOW = 1;
export const INODE_FLAG_MIRRORED = 2;

// Inode types (MNFS_SPEC.md section 6).
export const INODE_TYPE_FREE = 0;
export const INODE_TYPE_FILE = 1;
export const INODE_TYPE_DIRECTORY = 2;

// The inodes that every volume has (MNFS_SPEC.md section 6): 0 is the table, 1 the root directory, and 2 the
// bad-cluster file, which no directory has a record for. The first inode that can hold something the user made is 3.
export const ROOT_INODE = 1;
export const BAD_CLUSTER_INODE = 2;
export const FIRST_USER_INODE = 3;

// The longest overflow chain that we follow, to stop a chain that the checks above somehow don't stop.
export const MAX_OVERFLOW_BLOCKS = 100_000;

// Directory block layout (MNFS_SPEC.md section 8).
export const DIRECTORY_RECORDS_START = 6;
export const DIRECTORY_RECORD_HEADER_SIZE = 17;
export const MAX_NAME_LENGTH = 63;

// The bit of the superblock's flags that says the volume is bootable.
export const SUPERBLOCK_FLAG_BOOTABLE = 1;

// Time codes (MNFS_SPEC.md section 9).
export const TIME_UTC_LAST_CODE = 43199;
export const TIME_LOCAL_FIRST_CODE = 43200;
export const TIME_LOCAL_LAST_CODE = 44639;
export const TIME_YEAR_CODE = 0xFFFD;
export const TIME_MONTH_CODE = 0xFFFE;
export const TIME_DATE_CODE = 0xFFFF;
export const MILLISECONDS_PER_DAY = 86400_000;

/**
 * The CRC of the bytes, as MNFS uses it: CRC-16/CCITT-FALSE, which is the floppy CRC with an initial
 * value of FFFFh (MNFS_SPEC.md section 1).
 *
 * @param bytes the bytes.
 * @param start the first byte to include.
 * @param end the byte after the last one to include.
 */
export function mnfsCrc16(bytes: Uint8Array, start = 0, end = bytes.length): number {
    let crc = 0xFFFF;
    for (let i = start; i < end; i++) {
        crc = CRC_16_CCITT.update(crc, bytes[i]);
    }
    return crc;
}

/**
 * Whether the block is sealed: its last two bytes are the CRC of the rest, low byte first (MNFS_SPEC.md
 * section 1).
 */
export function isSealed(block: Uint8Array): boolean {
    return block.length === BLOCK_SIZE && mnfsCrc16(block, 0, SEAL_OFFSET) === readU16(block, SEAL_OFFSET);
}

/**
 * Read a little-endian 16-bit value.
 */
export function readU16(bytes: Uint8Array, offset: number): number {
    return bytes[offset] | (bytes[offset + 1] << 8);
}

/**
 * Read a little-endian 32-bit unsigned value.
 */
export function readU32(bytes: Uint8Array, offset: number): number {
    return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

/**
 * Whether the bytes start with the ASCII text.
 */
export function hasMagic(bytes: Uint8Array, magic: string): boolean {
    for (let i = 0; i < magic.length; i++) {
        if (bytes[i] !== magic.charCodeAt(i)) {
            return false;
        }
    }
    return true;
}

/**
 * Bytes as lower-case hexadecimal, in the order given.
 */
export function bytesToHex(bytes: Uint8Array): string {
    return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The hash of a name or alias text (MNFS_SPEC.md section 8.1): for each byte of the name with A-Z folded to
 * a-z, rotate the 8-bit value left by one, then XOR the byte; a result of 0 becomes 1.
 *
 * @param name the name, one character per byte.
 */
export function mnfsNameHash(name: string): number {
    let hash = 0;
    for (let i = 0; i < name.length; i++) {
        let c = name.charCodeAt(i) & 0xFF;
        if (c >= 0x41 && c <= 0x5A) {
            c += 0x20;
        }
        hash = (((hash << 1) | (hash >> 7)) & 0xFF) ^ c;
    }
    return hash === 0 ? 1 : hash;
}

/**
 * The text of an 11-byte alias, as in a record or an inode: the eight name characters without trailing
 * spaces, then, if there's an extension, a dot and the extension (MNFS_SPEC.md section 8).
 */
export function aliasToText(bytes: Uint8Array): string {
    return aliasStringToText(bytesToText(bytes.subarray(0, 11)));
}

/**
 * The text of an 11-byte alias given as a string with one character per byte, as {@link aliasToText} makes it from
 * bytes.
 */
export function aliasStringToText(alias: string): string {
    const name = alias.substring(0, 8).replace(/ +$/, "");
    const extension = alias.substring(8, 11).replace(/ +$/, "");
    return extension === "" ? name : name + "." + extension;
}

/**
 * Show bytes that aren't 20h-7Eh visibly, as "\xNN", for a label that a writer shouldn't have written.
 */
export function showBytes(bytes: Uint8Array): string {
    let text = "";
    for (const b of bytes) {
        text += b >= 0x20 && b <= 0x7E ? String.fromCharCode(b) : "\\x" + b.toString(16).toUpperCase().padStart(2, "0");
    }
    return text;
}

/**
 * What kind of value a time is (MNFS_SPEC.md section 9). The words from mnfsTimeKindToString() are the ones
 * that the package's expectation files use.
 */
export enum MnfsTimeKind {
    // All four bytes are zero.
    UNKNOWN,
    // A date and time in UTC, to two seconds.
    UTC,
    // A date and time in an unknown zone, to the minute.
    LOCAL,
    // A date only, zone unknown.
    DATE,
    // A month only, on its first day.
    MONTH,
    // A year only, on 1 January.
    YEAR,
    // A time code that the format leaves undefined.
    RESERVED,
    // A month-only value that's not on the 1st, which a reader should treat as unknown.
    INVALID_MONTH,
    // A year-only value that's not on 1 January, which a reader should treat as unknown.
    INVALID_YEAR,
}

/**
 * The words for a time kind, as the package's expectation files spell them: "utc", "invalid-month", and so on.
 */
export function mnfsTimeKindToString(kind: MnfsTimeKind): string {
    switch (kind) {
        case MnfsTimeKind.UNKNOWN:
            return "unknown";
        case MnfsTimeKind.UTC:
            return "utc";
        case MnfsTimeKind.LOCAL:
            return "local";
        case MnfsTimeKind.DATE:
            return "date";
        case MnfsTimeKind.MONTH:
            return "month";
        case MnfsTimeKind.YEAR:
            return "year";
        case MnfsTimeKind.RESERVED:
            return "reserved";
        case MnfsTimeKind.INVALID_MONTH:
            return "invalid-month";
        case MnfsTimeKind.INVALID_YEAR:
            return "invalid-year";
        default:
            assertNever(kind);
    }
}

/**
 * A four-byte MNFS time: a code (2 bytes) and a day count from 1970-01-01 (2 bytes), both little-endian
 * (MNFS_SPEC.md section 9).
 */
export class MnfsTime {
    // The four bytes as a little-endian 32-bit value: the code in the low half, the day in the high half.
    public readonly raw: number;
    public readonly kind: MnfsTimeKind;
    // The value in the package's formats ("2026-12-12T10:30:00Z", "1984-07-04T00:00", "1983-11-30", "1982-03", or
    // "1981"), or undefined for the kinds that have none.
    public readonly value: string | undefined;
    // Year, month (0 to 11), and day of the month of the stored day, in the proleptic Gregorian calendar.
    private readonly year: number;
    private readonly month: number;
    private readonly dayOfMonth: number;
    // Minutes since midnight (local) or seconds since midnight (UTC) for the kinds with a time, otherwise 0.
    private readonly secondOfDay: number;

    /**
     * @param raw the four bytes as a little-endian 32-bit value.
     */
    constructor(raw: number) {
        this.raw = raw >>> 0;
        const code = this.raw & 0xFFFF;
        const day = this.raw >>> 16;

        const date = new Date(day*MILLISECONDS_PER_DAY);
        this.year = date.getUTCFullYear();
        this.month = date.getUTCMonth();
        this.dayOfMonth = date.getUTCDate();
        let secondOfDay = 0;

        const yearText = this.year.toString().padStart(4, "0");
        const monthText = (this.month + 1).toString().padStart(2, "0");
        const dayText = this.dayOfMonth.toString().padStart(2, "0");
        const dateText = `${yearText}-${monthText}-${dayText}`;
        let kind: MnfsTimeKind;
        let value: string | undefined;
        if (this.raw === 0) {
            kind = MnfsTimeKind.UNKNOWN;
            value = undefined;
        } else if (code <= TIME_UTC_LAST_CODE) {
            kind = MnfsTimeKind.UTC;
            secondOfDay = code*2;
            const hours = Math.floor(secondOfDay/3600).toString().padStart(2, "0");
            const minutes = Math.floor(secondOfDay/60) % 60;
            const seconds = secondOfDay % 60;
            value = `${dateText}T${hours}:${minutes.toString().padStart(2, "0")}:` +
                `${seconds.toString().padStart(2, "0")}Z`;
        } else if (code >= TIME_LOCAL_FIRST_CODE && code <= TIME_LOCAL_LAST_CODE) {
            kind = MnfsTimeKind.LOCAL;
            secondOfDay = (code - TIME_LOCAL_FIRST_CODE)*60;
            const minuteOfDay = code - TIME_LOCAL_FIRST_CODE;
            value = `${dateText}T${Math.floor(minuteOfDay/60).toString().padStart(2, "0")}:` +
                `${(minuteOfDay % 60).toString().padStart(2, "0")}`;
        } else if (code === TIME_YEAR_CODE) {
            if (this.month === 0 && this.dayOfMonth === 1) {
                kind = MnfsTimeKind.YEAR;
                value = yearText;
            } else {
                kind = MnfsTimeKind.INVALID_YEAR;
                value = undefined;
            }
        } else if (code === TIME_MONTH_CODE) {
            if (this.dayOfMonth === 1) {
                kind = MnfsTimeKind.MONTH;
                value = `${yearText}-${monthText}`;
            } else {
                kind = MnfsTimeKind.INVALID_MONTH;
                value = undefined;
            }
        } else if (code === TIME_DATE_CODE) {
            kind = MnfsTimeKind.DATE;
            value = dateText;
        } else {
            kind = MnfsTimeKind.RESERVED;
            value = undefined;
        }

        this.kind = kind;
        this.value = value;
        this.secondOfDay = secondOfDay;
    }

    /**
     * The four bytes as they are on the disk, as eight lower-case hexadecimal digits.
     */
    public get rawHex(): string {
        return bytesToHex(new Uint8Array([this.raw & 0xFF, (this.raw >>> 8) & 0xFF,
            (this.raw >>> 16) & 0xFF, this.raw >>> 24]));
    }

    /**
     * The time as text for a display, in year-first order and as precise as the volume recorded it: "YYYY-MM-DD
     * HH:MM" for a UTC time (in UTC) or a local time, "YYYY-MM-DD" for a date, "YYYY-MM" for a month, "YYYY" for a
     * year, and an empty string for the kinds that have no usable value.
     */
    public toDisplayString(): string {
        const kind = this.kind;
        switch (kind) {
            case MnfsTimeKind.UTC:
            case MnfsTimeKind.LOCAL:
                // The value is "YYYY-MM-DDTHH:MM", plus ":SS" and "Z" for UTC. Drop the seconds.
                return (this.value ?? "").substring(0, 16).replace("T", " ");
            case MnfsTimeKind.DATE:
            case MnfsTimeKind.MONTH:
            case MnfsTimeKind.YEAR:
                return this.value ?? "";
            case MnfsTimeKind.UNKNOWN:
            case MnfsTimeKind.RESERVED:
            case MnfsTimeKind.INVALID_MONTH:
            case MnfsTimeKind.INVALID_YEAR:
                return "";
            default:
                assertNever(kind);
        }
    }

    /**
     * The time as a Date, or undefined if there's none. A UTC time is the instant that it names. The kinds
     * with no zone (local, date, month, and year) are given as local time in the host's zone, with the missing
     * parts at their start, since other file systems' dates are local too.
     */
    public toDate(): Date | undefined {
        switch (this.kind) {
            case MnfsTimeKind.UTC:
                return new Date(Date.UTC(this.year, this.month, this.dayOfMonth) + this.secondOfDay*1000);
            case MnfsTimeKind.LOCAL:
                return new Date(this.year, this.month, this.dayOfMonth, 0, 0, this.secondOfDay);
            case MnfsTimeKind.DATE:
            case MnfsTimeKind.MONTH:
            case MnfsTimeKind.YEAR:
                return new Date(this.year, this.month, this.dayOfMonth);
            case MnfsTimeKind.UNKNOWN:
            case MnfsTimeKind.RESERVED:
            case MnfsTimeKind.INVALID_MONTH:
            case MnfsTimeKind.INVALID_YEAR:
                return undefined;
            default:
                assertNever(this.kind);
        }
    }
}

/**
 * The attribute bits of an inode (MNFS_SPEC.md section 6). The values are the bits.
 */
export enum MnfsAttribute {
    READ_ONLY = 1,
    SYSTEM = 2,
    HIDDEN = 4,
    ARCHIVE = 8,
    EXECUTABLE = 16,
}

// Every attribute, in the order that the package's expectation files list them.
const MNFS_ATTRIBUTES = [
    MnfsAttribute.READ_ONLY,
    MnfsAttribute.SYSTEM,
    MnfsAttribute.HIDDEN,
    MnfsAttribute.ARCHIVE,
    MnfsAttribute.EXECUTABLE,
];

/**
 * The name of an attribute as the package's expectation files spell it: "read_only", "system", and so on.
 */
export function mnfsAttributeToString(attribute: MnfsAttribute): string {
    switch (attribute) {
        case MnfsAttribute.READ_ONLY:
            return "read_only";
        case MnfsAttribute.SYSTEM:
            return "system";
        case MnfsAttribute.HIDDEN:
            return "hidden";
        case MnfsAttribute.ARCHIVE:
            return "archive";
        case MnfsAttribute.EXECUTABLE:
            return "executable";
        default:
            assertNever(attribute);
    }
}

/**
 * The names of the attributes that are set in the bits, in the order read_only, system, hidden, archive,
 * and executable. Undefined bits are ignored.
 */
export function mnfsAttributesToStrings(attributes: number): string[] {
    return MNFS_ATTRIBUTES.filter(attribute => (attributes & attribute) !== 0).map(mnfsAttributeToString);
}

/**
 * A run of consecutive clusters, as in an inode (MNFS_SPEC.md section 6).
 */
export interface MnfsExtent {
    firstCluster: number;
    clusterCount: number;
}

/**
 * The fields of an inode slot (MNFS_SPEC.md section 6), except its extents past the six inline ones.
 */
export interface MnfsInode {
    // 0 free, 1 file, 2 directory; others undefined.
    type: number;
    attributes: number;
    generation: number;
    size: number;
    parent: number;
    // The text of the inode's copy of the alias.
    alias: string;
    // The stored logical record length byte. 0 means 256.
    lrl: number;
    flags: number;
    modified: MnfsTime;
    created: MnfsTime;
    // The inline extents.
    extents: MnfsExtent[];
    // The first cluster of the overflow chain, or 0xFFFF.
    overflowStart: number;
}

/**
 * What a slot of an inode block holds.
 */
export enum InodeSlotStatus {
    // All 64 bytes are zero: never used.
    ZERO,
    // The right CRC and at most six inline extents.
    VALID,
    // Anything else.
    INVALID,
}

/**
 * A slot of an inode block, as read.
 */
export interface InodeSlot {
    status: InodeSlotStatus;
    // Defined unless the status is INVALID. A zero slot has the fields of a free inode.
    inode: MnfsInode | undefined;
}

/**
 * Parse the 64-byte inode slot at the offset (MNFS_SPEC.md section 6).
 */
export function parseInodeSlot(bytes: Uint8Array, offset: number): InodeSlot {
    const slot = bytes.subarray(offset, offset + INODE_SIZE);
    const isZero = slot.every(b => b === 0);
    const crcIsRight = mnfsCrc16(slot, 0, INODE_SIZE - 2) === readU16(slot, INODE_SIZE - 2);
    const inlineExtentCount = slot[22];
    if (!isZero && (!crcIsRight || inlineExtentCount > MAX_INLINE_EXTENTS)) {
        return {status: InodeSlotStatus.INVALID, inode: undefined};
    }

    const extents: MnfsExtent[] = [];
    for (let i = 0; i < inlineExtentCount; i++) {
        extents.push({firstCluster: readU16(slot, 32 + i*4), clusterCount: readU16(slot, 34 + i*4)});
    }
    const inode: MnfsInode = {
        type: slot[0],
        attributes: slot[1],
        generation: readU16(slot, 2),
        size: readU32(slot, 4),
        parent: readU16(slot, 8),
        alias: aliasToText(slot.subarray(10, 21)),
        lrl: slot[21],
        flags: slot[23],
        modified: new MnfsTime(readU32(slot, 24)),
        created: new MnfsTime(readU32(slot, 28)),
        extents,
        overflowStart: readU16(slot, 56),
    };
    return {status: isZero ? InodeSlotStatus.ZERO : InodeSlotStatus.VALID, inode};
}

/**
 * Whether the block is a valid inode block: all four slots are valid (MNFS_SPEC.md section 4).
 */
export function isInodeBlockValid(block: Uint8Array): boolean {
    for (let i = 0; i < INODES_PER_BLOCK; i++) {
        if (parseInodeSlot(block, i*INODE_SIZE).status === InodeSlotStatus.INVALID) {
            return false;
        }
    }
    return true;
}

/**
 * The fields of a superblock (MNFS_SPEC.md section 3).
 */
export interface MnfsSuperblock {
    majorVersion: number;
    minorVersion: number;
    // log2 of the cluster size in blocks, k.
    clusterLog2: number;
    // The number of blocks on the volume, N.
    blocks: number;
    // The first block of the first cluster.
    dataStart: number;
    clusters: number;
    bootBlocks: number;
    bitmapStart: number;
    bitmapPairs: number;
    draftRevision: number;
    intentLsn: number;
    compatibleFeatures: number;
    readOnlyCompatibleFeatures: number;
    incompatibleFeatures: number;
    // The eight bytes of the volume ID, in disk order, as 16 hexadecimal digits.
    volumeId: string;
    // The label without its trailing spaces, with any byte outside 20h-7Eh shown as "\xNN".
    label: string;
    created: MnfsTime;
    // The hints, which may be wrong.
    freeClustersHint: number;
    inodesHint: number;
    rootInode: number;
    flags: number;
    // With the bootable flag, where the system image is.
    systemImageBlock: number;
    systemImageBlockCount: number;
    // Inode 0, which describes the inode table.
    tableInode: MnfsInode;
}

/**
 * Whether the superblock says that the volume is bootable.
 */
export function isMnfsBootable(superblock: MnfsSuperblock): boolean {
    return (superblock.flags & SUPERBLOCK_FLAG_BOOTABLE) !== 0;
}

/**
 * What parseSuperblock() decided about a block.
 */
export enum SuperblockStatus {
    // A valid superblock.
    VALID,
    // Sealed, with the magic, but of another revision of the format: the volume must be refused.
    REFUSED,
    // Anything else.
    INVALID,
}

/**
 * The result of parseSuperblock().
 */
export interface SuperblockParse {
    status: SuperblockStatus;
    // Defined when the status is VALID.
    superblock: MnfsSuperblock | undefined;
    // Why the block is refused or invalid, when we know.
    reason: string | undefined;
}

/**
 * Decide whether a block is a valid superblock (MNFS_SPEC.md sections 3 and 3.1).
 *
 * @param block the block.
 * @param deviceBlocks the device's real size in blocks, which N must equal.
 */
export function parseSuperblock(block: Uint8Array, deviceBlocks: number): SuperblockParse {
    const invalid = (reason: string | undefined): SuperblockParse =>
        ({status: SuperblockStatus.INVALID, superblock: undefined, reason});
    const refused = (reason: string): SuperblockParse =>
        ({status: SuperblockStatus.REFUSED, superblock: undefined, reason});

    if (!isSealed(block)) {
        return invalid("Not sealed");
    }
    if (!hasMagic(block, SUPERBLOCK_MAGIC)) {
        return invalid("No magic");
    }

    // A sealed superblock with the magic but another version of the format is refused, and the backup isn't tried.
    const majorVersion = block[4];
    if (majorVersion !== SUPPORTED_MAJOR_VERSION) {
        return refused(`Major version ${majorVersion}`);
    }
    if (block[6] !== BLOCK_SIZE_LOG2) {
        return refused(`Block size 2^${block[6]}`);
    }
    const draftRevision = readU16(block, 26);
    if (draftRevision !== SUPPORTED_DRAFT_REVISION) {
        return refused(`Draft revision ${draftRevision}`);
    }
    // Compare as a whole: testing only the draft bit would accept a volume that needs something we don't know.
    const incompatibleFeatures = readU32(block, 40);
    if (incompatibleFeatures !== DRAFT_INCOMPATIBLE_FEATURES) {
        return refused(`Incompatible features ${incompatibleFeatures.toString(16).toUpperCase().padStart(8, "0")}h`);
    }

    const clusterLog2 = block[7];
    const blocks = readU32(block, 8);
    const dataStart = readU32(block, 12);
    const clusters = readU16(block, 16);
    const bootBlocks = readU16(block, 18);
    const bitmapStart = readU32(block, 20);
    const bitmapPairs = readU16(block, 24);
    const intentLsn = readU32(block, 28);
    if (clusterLog2 > MAX_CLUSTER_LOG2) {
        return invalid(`Cluster size 2^${clusterLog2} blocks`);
    }
    if (blocks !== deviceBlocks) {
        return invalid(`${blocks} blocks on a device of ${deviceBlocks}`);
    }
    if (clusters < 1 || clusters > MAX_CLUSTERS) {
        return invalid(`${clusters} clusters`);
    }
    if (bitmapStart !== 1 + bootBlocks) {
        return invalid("Bitmap start doesn't follow the boot area");
    }
    if (bitmapPairs !== Math.ceil(clusters/CLUSTERS_PER_BITMAP_PAIR)) {
        return invalid("Wrong number of bitmap pairs");
    }
    if (intentLsn !== bitmapStart + 2*bitmapPairs) {
        return invalid("Intent block doesn't follow the bitmap");
    }
    if (dataStart % (1 << clusterLog2) !== 0 || dataStart < intentLsn + 2) {
        return invalid("Bad start of the clusters");
    }
    if (dataStart + clusters*(1 << clusterLog2) > blocks - 1) {
        return invalid("Clusters run into the backup superblock");
    }

    const tableSlot = parseInodeSlot(block, SUPERBLOCK_INODE_OFFSET);
    const tableInode = tableSlot.inode;
    if (tableSlot.status !== InodeSlotStatus.VALID || tableInode === undefined || tableInode.type !== INODE_TYPE_FILE ||
        (tableInode.flags & INODE_FLAG_MIRRORED) === 0) {

        return invalid("Inode 0 isn't a valid mirrored file");
    }

    let labelEnd = 68;
    while (labelEnd > 52 && block[labelEnd - 1] === 0x20) {
        labelEnd--;
    }
    const superblock: MnfsSuperblock = {
        majorVersion,
        minorVersion: block[5],
        clusterLog2,
        blocks,
        dataStart,
        clusters,
        bootBlocks,
        bitmapStart,
        bitmapPairs,
        draftRevision,
        intentLsn,
        compatibleFeatures: readU32(block, 32),
        readOnlyCompatibleFeatures: readU32(block, 36),
        incompatibleFeatures,
        volumeId: bytesToHex(block.subarray(44, 52)),
        label: showBytes(block.subarray(52, labelEnd)),
        created: new MnfsTime(readU32(block, 68)),
        freeClustersHint: readU16(block, 72),
        rootInode: readU16(block, 74),
        inodesHint: readU16(block, 76),
        flags: block[78],
        systemImageBlock: readU32(block, 80),
        systemImageBlockCount: readU16(block, 84),
        tableInode,
    };
    return {status: SuperblockStatus.VALID, superblock, reason: undefined};
}

/**
 * Whether the block is the marker of an unfinished format (MNFS_SPEC.md section 10).
 */
export function isMkfsMarker(block: Uint8Array): boolean {
    return isSealed(block) && hasMagic(block, MKFS_MAGIC) && block[4] === 1;
}

/**
 * Whether we could read a block.
 */
export enum MnfsBlockStatus {
    // The sector is there and its data is good.
    GOOD,
    // The sector is there, but its data CRC is wrong. Its data is in the block anyway.
    UNREADABLE,
    // There's no sector for the block, or no usable one (GEOMETRY.md sections 3 and 4).
    MISSING,
}

/**
 * The result of reading a block.
 */
export interface MnfsBlock {
    status: MnfsBlockStatus;
    // The data of a good or unreadable block, otherwise undefined.
    data: Uint8Array | undefined;
}

// A block that has no sector.
export const MISSING_BLOCK: MnfsBlock = {status: MnfsBlockStatus.MISSING, data: undefined};

/**
 * The blocks of a floppy or other volume, which are its sectors in order (GEOMETRY.md section 2).
 */
export class MnfsBlocks {
    public readonly disk: DiskVolume;
    // The number of blocks on the device: its cylinders times its sides times 18.
    public readonly blockCount: number;
    private readonly sideCount: number;
    private readonly cache = new Map<number, MnfsBlock>();

    /**
     * @param disk the floppy, or a SectorOverlay on one.
     */
    constructor(disk: DiskVolume) {
        const geometry = disk.getGeometry();
        this.disk = disk;
        this.sideCount = Math.max(1, geometry.sideCount);
        this.blockCount = geometry.cylinderCount*this.sideCount*SECTORS_PER_TRACK;
    }

    /**
     * The position of the sector that holds a block.
     */
    public position(lsn: number): SectorPosition {
        const blocksPerCylinder = SECTORS_PER_TRACK*this.sideCount;
        const remainder = lsn % blocksPerCylinder;
        return SectorPosition.make(Math.floor(lsn/blocksPerCylinder), Math.floor(remainder/SECTORS_PER_TRACK),
            remainder % SECTORS_PER_TRACK);
    }

    /**
     * Read a block. A sector counts only when it's double density, 256 bytes, has a good ID CRC, and its ID names
     * the position that we asked for (GEOMETRY.md section 3). A sector with a wrong data CRC, or with two good copies that differ, is unreadable.
     */
    public read(lsn: number): MnfsBlock {
        if (lsn < 0 || lsn >= this.blockCount) {
            return MISSING_BLOCK;
        }
        let block = this.cache.get(lsn);
        if (block === undefined) {
            block = this.readUncached(lsn);
            this.cache.set(lsn, block);
        }
        return block;
    }

    /**
     * Read a block from the disk, for read().
     */
    private readUncached(lsn: number): MnfsBlock {
        const position = this.position(lsn);
        const sector = this.disk.readSector(position);
        if (sector === undefined || sector.data.length !== BLOCK_SIZE || sector.density !== Density.DOUBLE ||
            !sector.hasValidIdCrc() || !sector.sectorPosition.equals(position)) {

            return MISSING_BLOCK;
        }
        // With two good copies that differ, a drive could return either, so the block can't be read (GEOMETRY.md
        // section 4).
        const copiesDisagree = this.disk.sectorCopiesDisagree?.(position) ?? false;
        const unreadable = sector.crcError || copiesDisagree;
        return {status: unreadable ? MnfsBlockStatus.UNREADABLE : MnfsBlockStatus.GOOD, data: sector.data};
    }

    /**
     * The good data of a block, or undefined if it's missing or unreadable.
     */
    public readGood(lsn: number): Uint8Array | undefined {
        const block = this.read(lsn);
        return block.status === MnfsBlockStatus.GOOD ? block.data : undefined;
    }

    /**
     * Read a mirrored pair (MNFS_SPEC.md section 4): copy A if it can be read and is valid, else copy B.
     *
     * @param lsnA the block of copy A.
     * @param lsnB the block of copy B.
     * @param isValid whether a block's data is valid for this kind of block.
     * @return the data, or undefined if neither copy is valid and the block is lost.
     */
    public readPair(lsnA: number, lsnB: number, isValid: (data: Uint8Array) => boolean): Uint8Array | undefined {
        const a = this.readGood(lsnA);
        if (a !== undefined && isValid(a)) {
            return a;
        }
        const b = this.readGood(lsnB);
        if (b !== undefined && isValid(b)) {
            return b;
        }
        return undefined;
    }
}

/**
 * One record of a directory block, as read (MNFS_SPEC.md section 8).
 */
export interface DirectoryRecord {
    inode: number;
    nameHash: number;
    alias: string;
    // The stored name, or the alias's text when the record stores none.
    name: string;
}

/**
 * Parse the records of a directory block, or return undefined if the block isn't well formed: every length is 0 or
 * at least 17, a record lies within bytes 6-253, the name length is below 64, and the record's length is 17 plus the
 * name length (MNFS_SPEC.md section 8). Records that aren't in use are left out.
 */
export function parseDirectoryRecords(block: Uint8Array): DirectoryRecord[] | undefined {
    const records: DirectoryRecord[] = [];
    let offset = DIRECTORY_RECORDS_START;
    while (offset < SEAL_OFFSET) {
        const length = block[offset];
        if (length === 0) {
            break;
        }
        if (length < DIRECTORY_RECORD_HEADER_SIZE || offset + length > SEAL_OFFSET) {
            return undefined;
        }
        const nameLength = block[offset + 16];
        if (nameLength > MAX_NAME_LENGTH || length !== DIRECTORY_RECORD_HEADER_SIZE + nameLength) {
            return undefined;
        }
        const inUse = block[offset + 1];
        if (inUse === 1) {
            const alias = aliasToText(block.subarray(offset + 5, offset + 16));
            const name = nameLength === 0 ? alias : bytesToText(block.subarray(offset + 17, offset + 17 + nameLength));
            records.push({inode: readU16(block, offset + 2), nameHash: block[offset + 4], alias, name});
        }
        offset += length;
    }
    return records;
}

/**
 * Whether the block is a valid directory block: sealed, with its magic, and well-formed records.
 */
export function isDirectoryBlockValid(block: Uint8Array): boolean {
    return isSealed(block) && hasMagic(block, DIRECTORY_MAGIC) && parseDirectoryRecords(block) !== undefined;
}

/**
 * Whether the block is a valid sealed block with the two-byte magic, for the bitmap pairs.
 */
export function isBitmapBlockValid(block: Uint8Array): boolean {
    return isSealed(block) && hasMagic(block, BITMAP_MAGIC);
}

/**
 * Whether the block is a valid overflow extent block: sealed, with its magic, and a possible extent count.
 */
export function isOverflowBlockValid(block: Uint8Array): boolean {
    return isSealed(block) && hasMagic(block, OVERFLOW_MAGIC) && block[6] <= MAX_OVERFLOW_EXTENTS;
}

/**
 * Whether the block is a valid intent block: sealed, with its magic.
 */
export function isIntentBlockValid(block: Uint8Array): boolean {
    return isSealed(block) && hasMagic(block, INTENT_MAGIC) && block[16] <= MAX_NAME_LENGTH;
}

/**
 * Write a little-endian 16-bit value.
 */
export function writeU16(bytes: Uint8Array, offset: number, value: number): void {
    bytes[offset] = value & 0xFF;
    bytes[offset + 1] = (value >>> 8) & 0xFF;
}

/**
 * Write a little-endian 32-bit value.
 */
export function writeU32(bytes: Uint8Array, offset: number, value: number): void {
    bytes[offset] = value & 0xFF;
    bytes[offset + 1] = (value >>> 8) & 0xFF;
    bytes[offset + 2] = (value >>> 16) & 0xFF;
    bytes[offset + 3] = (value >>> 24) & 0xFF;
}

/**
 * The bytes of a string of hexadecimal digits, as bytesToHex() makes them.
 */
export function hexToBytes(hex: string): Uint8Array {
    const bytes = new Uint8Array(hex.length >> 1);
    for (let i = 0; i < bytes.length; i++) {
        bytes[i] = parseInt(hex.substring(i*2, i*2 + 2), 16);
    }
    return bytes;
}

/**
 * Seal a block in place: store the CRC of bytes 0-253 at 254, low byte first (MNFS_SPEC.md section 1).
 *
 * @param block the 256-byte block.
 * @return the same block.
 */
export function sealBlock(block: Uint8Array): Uint8Array {
    writeU16(block, SEAL_OFFSET, mnfsCrc16(block, 0, SEAL_OFFSET));
    return block;
}

/**
 * A time for a Date, at the given precision (MNFS_SPEC.md section 9). A writer must not invent precision, so the
 * caller says how much of the Date is meaningful.
 *
 * MOMENT (the default) takes the Date as an exact instant and stores it in UTC: the second of the day divided by 2
 * and the day since 1970-01-01. The odd second is dropped. The one moment that can't be stored, 1970-01-01 00:00:00
 * or :01 UTC, comes out as unknown (all zeros). The other precisions use the Date's local fields: MINUTE is a local
 * time with no zone, DAY a date only, MONTH the first of the local month with the month-only code, and YEAR the first
 * of January with the year-only code.
 *
 * @throws RangeError if the Date is invalid, or before 1970 or after 2149-06-06.
 */
export function mnfsTimeFromDate(date: Date, precision: DatePrecision = DatePrecision.MOMENT): MnfsTime {
    const milliseconds = date.getTime();
    if (Number.isNaN(milliseconds)) {
        throw new RangeError("The date can't be stored as an MNFS time, which covers 1970 to 2149.");
    }

    let day: number;
    let code: number;
    switch (precision) {
        case DatePrecision.MOMENT: {
            day = Math.floor(milliseconds/MILLISECONDS_PER_DAY);
            const secondOfDay = Math.floor((milliseconds - day*MILLISECONDS_PER_DAY)/1000);
            code = secondOfDay >> 1;
            break;
        }
        case DatePrecision.MINUTE:
            day = localDayNumber(date.getFullYear(), date.getMonth(), date.getDate());
            code = TIME_LOCAL_FIRST_CODE + date.getHours()*60 + date.getMinutes();
            break;
        case DatePrecision.DAY:
            day = localDayNumber(date.getFullYear(), date.getMonth(), date.getDate());
            code = TIME_DATE_CODE;
            break;
        case DatePrecision.MONTH:
            day = localDayNumber(date.getFullYear(), date.getMonth(), 1);
            code = TIME_MONTH_CODE;
            break;
        case DatePrecision.YEAR:
            day = localDayNumber(date.getFullYear(), 0, 1);
            code = TIME_YEAR_CODE;
            break;
        default:
            assertNever(precision);
    }
    if (day < 0 || day > 0xFFFF) {
        throw new RangeError("The date can't be stored as an MNFS time, which covers 1970 to 2149.");
    }
    return new MnfsTime(day*0x10000 + code);
}

/**
 * The day count since 1970-01-01 of a calendar date, in the proleptic Gregorian calendar.
 */
function localDayNumber(year: number, month: number, dayOfMonth: number): number {
    const date = new Date(0);
    date.setUTCFullYear(year, month, dayOfMonth);
    return Math.floor(date.getTime()/MILLISECONDS_PER_DAY);
}

/**
 * The 11 bytes of an alias from its text, "NAME.EXT" or "NAME": eight name characters and three extension
 * characters, space padded (MNFS_SPEC.md section 8).
 *
 * @throws Error if the text doesn't split into a name of at most 8 characters and an extension of at most 3.
 */
export function aliasTextToBytes(text: string): Uint8Array {
    const dot = text.lastIndexOf(".");
    const name = dot < 0 ? text : text.substring(0, dot);
    const extension = dot < 0 ? "" : text.substring(dot + 1);
    if (name.length > 8 || extension.length > 3) {
        throw new Error(`"${text}" is not an alias.`);
    }
    const bytes = new Uint8Array(11).fill(0x20);
    for (let i = 0; i < name.length; i++) {
        bytes[i] = name.charCodeAt(i);
    }
    for (let i = 0; i < extension.length; i++) {
        bytes[8 + i] = extension.charCodeAt(i);
    }
    return bytes;
}

/**
 * Fold A-Z to a-z, and nothing else, as names are compared (MNFS_SPEC.md section 8.1).
 */
export function foldMnfsName(name: string): string {
    return name.replace(/[A-Z]/g, c => String.fromCharCode(c.charCodeAt(0) + 0x20));
}

/**
 * Why a name isn't one that the format allows (MNFS_SPEC.md section 8.1), as a clause such as "it is longer than 63
 * characters", or undefined if it is allowed: 1 to 63 bytes, each 20h-7Eh except "/", ":", "\", "*", "?", and a
 * double quote, no space first or last, and not only dots.
 */
export function mnfsNameProblem(name: string): string | undefined {
    if (name.length < 1) {
        return "it is empty";
    }
    if (name.length > MAX_NAME_LENGTH) {
        return `it is ${name.length} characters, and the longest allowed is ${MAX_NAME_LENGTH}`;
    }
    if (!/^[\x20-\x7E]*$/.test(name)) {
        return "it has a character that isn't printable ASCII";
    }
    const bad = /[/:\\*?"]/.exec(name);
    if (bad !== null) {
        return `it has the character ${bad[0]}, which a name can't have`;
    }
    if (name.startsWith(" ") || name.endsWith(" ")) {
        return "it starts or ends with a space";
    }
    if (/^\.+$/.test(name)) {
        return "it is only dots";
    }
    return undefined;
}

/**
 * Whether a name is one that the format allows. See mnfsNameProblem().
 */
export function isValidMnfsName(name: string): boolean {
    return mnfsNameProblem(name) === undefined;
}

/**
 * Whether an alias of 11 bytes (one character per byte) is one that the format allows (MNFS_SPEC.md section 8.2):
 * 1 to 8 characters and an extension of 0 to 3, from A-Z and 0-9, space padded, with a letter first.
 */
export function isValidMnfsAlias(alias: string): boolean {
    return alias.length === 11 && /^[A-Z][A-Z0-9]* *$/.test(alias.substring(0, 8)) &&
        /^[A-Z0-9]* *$/.test(alias.substring(8));
}

/**
 * Make the alias of a name by the rules of MNFS_SPEC.md section 8.2, as text ("NAME.EXT" or "NAME").
 *
 * @param name the object's name, which is valid.
 * @param isTaken whether another entry of the directory has this candidate alias text, or a name that equals it in
 * any case. The object's own old entry shouldn't count.
 */
export function makeMnfsAlias(name: string, isTaken: (aliasText: string) => boolean): string {
    // Split at the last dot, unless it's the first character.
    const dot = name.lastIndexOf(".");
    const rawBase = dot > 0 ? name.substring(0, dot) : name;
    const rawExtension = dot > 0 ? name.substring(dot + 1) : "";

    const clean = (text: string): string => text.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const extension = clean(rawExtension).substring(0, 3);
    let base = clean(rawBase);
    if (base === "") {
        base = "F";
    } else if (base[0] >= "0" && base[0] <= "9") {
        base = "F" + base;
    }
    base = base.substring(0, 8);

    const toText = (b: string): string => extension === "" ? b : b + "." + extension;
    let candidate = toText(base);
    for (let number = 1; isTaken(candidate); number++) {
        const digits = String(number);
        candidate = toText(base.substring(0, 8 - digits.length) + digits);
    }
    return candidate;
}

/**
 * Write the fields of an inode into a 64-byte slot, sealing it (MNFS_SPEC.md section 6). The bytes that the format
 * leaves undefined (58-61) are kept as the slot has them, so start from the old slot when rewriting one, and from
 * zeros for a new one. The extents past the inline ones are the caller's, in overflow blocks.
 *
 * @param inode the fields. Its inline extents number at most 6, and its alias is at most "NAME.EXT" text.
 * @param slot the slot to write into, in place.
 * @param offset where the slot starts.
 */
export function encodeInodeSlot(inode: MnfsInode, slot: Uint8Array, offset = 0): void {
    if (inode.extents.length > MAX_INLINE_EXTENTS) {
        throw new Error("An inode has at most 6 inline extents.");
    }
    const bytes = slot.subarray(offset, offset + INODE_SIZE);
    bytes[0] = inode.type;
    bytes[1] = inode.attributes;
    writeU16(bytes, 2, inode.generation);
    writeU32(bytes, 4, inode.size);
    writeU16(bytes, 8, inode.parent);
    bytes.set(aliasTextToBytes(inode.alias), 10);
    bytes[21] = inode.lrl;
    bytes[22] = inode.extents.length;
    bytes[23] = inode.flags;
    writeU32(bytes, 24, inode.modified.raw);
    writeU32(bytes, 28, inode.created.raw);
    bytes.fill(0, 32, 56);
    inode.extents.forEach((extent, i) => {
        writeU16(bytes, 32 + i*4, extent.firstCluster);
        writeU16(bytes, 34 + i*4, extent.clusterCount);
    });
    writeU16(bytes, 56, inode.overflowStart);
    writeU16(bytes, INODE_SIZE - 2, mnfsCrc16(bytes, 0, INODE_SIZE - 2));
}

/**
 * A freed inode slot (MNFS_SPEC.md section 6): type 0, its old generation, an alias of 11 spaces, FFFFh at offset
 * 56, the right CRC, and the rest zero.
 *
 * @param generation the generation that the slot had.
 */
export function encodeFreedInodeSlot(generation: number): Uint8Array {
    const slot = new Uint8Array(INODE_SIZE);
    writeU16(slot, 2, generation);
    slot.fill(0x20, 10, 21);
    writeU16(slot, 56, NO_CLUSTER);
    writeU16(slot, INODE_SIZE - 2, mnfsCrc16(slot, 0, INODE_SIZE - 2));
    return slot;
}

/**
 * Write every field of a superblock into a copy of a base block, and seal it (MNFS_SPEC.md section 3). Bytes that
 * the format leaves undefined are the base's, and zero without one. The label's bytes are written only when the
 * label is plain printable text, since otherwise it was shown with escapes and the base's bytes are the truth.
 *
 * @param superblock the fields.
 * @param base the block to start from, such as the superblock that was read, or undefined for zeros.
 * @return a new 256-byte block.
 */
export function encodeSuperblock(superblock: MnfsSuperblock, base: Uint8Array | undefined): Uint8Array {
    const block = base === undefined ? new Uint8Array(BLOCK_SIZE) : new Uint8Array(base);
    for (let i = 0; i < SUPERBLOCK_MAGIC.length; i++) {
        block[i] = SUPERBLOCK_MAGIC.charCodeAt(i);
    }
    block[4] = superblock.majorVersion;
    block[5] = superblock.minorVersion;
    block[6] = BLOCK_SIZE_LOG2;
    block[7] = superblock.clusterLog2;
    writeU32(block, 8, superblock.blocks);
    writeU32(block, 12, superblock.dataStart);
    writeU16(block, 16, superblock.clusters);
    writeU16(block, 18, superblock.bootBlocks);
    writeU32(block, 20, superblock.bootBlocks + 1);
    writeU16(block, 24, superblock.bitmapPairs);
    writeU16(block, 26, superblock.draftRevision);
    writeU32(block, 28, superblock.intentLsn);
    writeU32(block, 32, superblock.compatibleFeatures);
    writeU32(block, 36, superblock.readOnlyCompatibleFeatures);
    writeU32(block, 40, superblock.incompatibleFeatures);
    block.set(hexToBytes(superblock.volumeId), 44);
    if (/^[\x20-\x7E]*$/.test(superblock.label) && !superblock.label.includes("\\x")) {
        block.fill(0x20, 52, 68);
        for (let i = 0; i < superblock.label.length && i < 16; i++) {
            block[52 + i] = superblock.label.charCodeAt(i);
        }
    }
    writeU32(block, 68, superblock.created.raw);
    writeU16(block, 72, superblock.freeClustersHint);
    writeU16(block, 74, superblock.rootInode);
    writeU16(block, 76, superblock.inodesHint);
    block[78] = superblock.flags;
    writeU32(block, 80, superblock.systemImageBlock);
    writeU16(block, 84, superblock.systemImageBlockCount);
    encodeInodeSlot(superblock.tableInode, block, SUPERBLOCK_INODE_OFFSET);
    return sealBlock(block);
}

/**
 * One record of a directory block to write, which is all that a record has besides its hash (MNFS_SPEC.md
 * section 8).
 */
export interface DirectoryRecordFields {
    inode: number;
    // The name, which is the alias's text when no name need be stored.
    name: string;
    // The text of the alias.
    alias: string;
}

/**
 * The bytes that a record takes in a directory block: 17, and the name's length unless the name equals the alias's
 * text byte for byte, in which case no name is stored.
 */
export function directoryRecordSize(record: DirectoryRecordFields): number {
    return DIRECTORY_RECORD_HEADER_SIZE + (record.name === record.alias ? 0 : record.name.length);
}

/**
 * The bytes in a directory block that records can use.
 */
export const DIRECTORY_RECORDS_CAPACITY = SEAL_OFFSET - DIRECTORY_RECORDS_START;

/**
 * Make a sealed directory block (MNFS_SPEC.md section 8). The records are packed from the start.
 *
 * @param owner the directory's own inode.
 * @param records the records, which must fit in the block's 248 bytes.
 * @param undefinedBytes the two undefined bytes at offset 4, to keep, or undefined for zeros.
 */
export function encodeDirectoryBlock(owner: number, records: DirectoryRecordFields[],
                                     undefinedBytes: Uint8Array | undefined): Uint8Array {

    const block = new Uint8Array(BLOCK_SIZE);
    block[0] = DIRECTORY_MAGIC.charCodeAt(0);
    block[1] = DIRECTORY_MAGIC.charCodeAt(1);
    writeU16(block, 2, owner);
    if (undefinedBytes !== undefined) {
        block.set(undefinedBytes.subarray(0, 2), 4);
    }
    let offset = DIRECTORY_RECORDS_START;
    for (const record of records) {
        const length = directoryRecordSize(record);
        if (offset + length > SEAL_OFFSET) {
            throw new Error("The records don't fit in a directory block.");
        }
        const storedName = record.name === record.alias ? "" : record.name;
        block[offset] = length;
        block[offset + 1] = 1;
        writeU16(block, offset + 2, record.inode);
        block[offset + 4] = mnfsNameHash(record.name);
        block.set(aliasTextToBytes(record.alias), offset + 5);
        block[offset + 16] = storedName.length;
        for (let i = 0; i < storedName.length; i++) {
            block[offset + 17 + i] = storedName.charCodeAt(i);
        }
        offset += length;
    }
    return sealBlock(block);
}

/**
 * Make a sealed bitmap block (MNFS_SPEC.md section 5).
 *
 * @param allocated one byte per cluster of the volume, 1 for an allocated one.
 * @param pair which bitmap pair this is, from 0.
 */
export function encodeBitmapBlock(allocated: Uint8Array, pair: number): Uint8Array {
    const block = new Uint8Array(BLOCK_SIZE);
    block[0] = BITMAP_MAGIC.charCodeAt(0);
    block[1] = BITMAP_MAGIC.charCodeAt(1);
    const first = pair*CLUSTERS_PER_BITMAP_PAIR;
    const last = Math.min(allocated.length, first + CLUSTERS_PER_BITMAP_PAIR);
    for (let cluster = first; cluster < last; cluster++) {
        if (allocated[cluster] !== 0) {
            const index = cluster - first;
            block[2 + (index >> 3)] |= 1 << (index & 7);
        }
    }
    return sealBlock(block);
}

/**
 * Make a sealed overflow extent block (MNFS_SPEC.md section 6.1).
 *
 * @param owner the inode that owns the chain; 0 for the inode table.
 * @param generation the owner's generation.
 * @param place the place in the chain, from 0.
 * @param next the first cluster of the next overflow block, or NO_CLUSTER.
 * @param extents the extents in this block, at most 60.
 */
export function encodeOverflowBlock(owner: number, generation: number, place: number, next: number,
                                    extents: MnfsExtent[]): Uint8Array {

    if (extents.length > MAX_OVERFLOW_EXTENTS) {
        throw new Error("An overflow block has at most 60 extents.");
    }
    const block = new Uint8Array(BLOCK_SIZE);
    block[0] = OVERFLOW_MAGIC.charCodeAt(0);
    block[1] = OVERFLOW_MAGIC.charCodeAt(1);
    writeU16(block, 2, owner);
    writeU16(block, 4, generation);
    block[6] = extents.length;
    writeU16(block, 8, next);
    writeU16(block, 10, place);
    extents.forEach((extent, i) => {
        writeU16(block, 12 + i*4, extent.firstCluster);
        writeU16(block, 14 + i*4, extent.clusterCount);
    });
    return sealBlock(block);
}

/**
 * The intent block's fields (MNFS_SPEC.md section 7), as parseIntentBlock() reads them. The reader shows them but
 * doesn't use them.
 */
export interface MnfsIntent {
    sequence: number;
    // One of the values of MnfsOperation, or another that the format doesn't define.
    operation: number;
    inodeA: number;
    inodeB: number;
    inodeC: number;
    name: string;
    // The volume ID that the block names, as 16 hexadecimal digits in disk order.
    volumeId: string;
    // The state tag.
    tag: number;
    time: MnfsTime;
}

/**
 * Read the fields of an intent block, which is valid.
 */
export function parseIntentBlock(block: Uint8Array): MnfsIntent {
    return {
        sequence: readU32(block, 4),
        operation: block[8],
        inodeA: readU16(block, 10),
        inodeB: readU16(block, 12),
        inodeC: readU16(block, 14),
        name: bytesToText(block.subarray(17, 17 + block[16])),
        volumeId: bytesToHex(block.subarray(80, 88)),
        tag: readU16(block, 88),
        time: new MnfsTime(readU32(block, 90)),
    };
}

/**
 * Make a sealed intent block (MNFS_SPEC.md section 7). Its state tag is the CRC of bytes 4-93 made with the
 * previous tag in place of the new one.
 *
 * @param intent the fields. The tag in it is ignored: it's made from the previous tag.
 * @param previousTag the state tag of the block that this replaces, or 0 for a new volume.
 */
export function encodeIntentBlock(intent: MnfsIntent, previousTag: number): Uint8Array {
    const block = new Uint8Array(BLOCK_SIZE);
    for (let i = 0; i < INTENT_MAGIC.length; i++) {
        block[i] = INTENT_MAGIC.charCodeAt(i);
    }
    writeU32(block, 4, intent.sequence);
    block[8] = intent.operation;
    writeU16(block, 10, intent.inodeA);
    writeU16(block, 12, intent.inodeB);
    writeU16(block, 14, intent.inodeC);
    block[16] = intent.name.length;
    for (let i = 0; i < intent.name.length; i++) {
        block[17 + i] = intent.name.charCodeAt(i);
    }
    block.set(hexToBytes(intent.volumeId), 80);
    writeU16(block, 88, previousTag);
    writeU32(block, 90, intent.time.raw);
    writeU16(block, 88, mnfsCrc16(block, 4, 94));
    return sealBlock(block);
}
