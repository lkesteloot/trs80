/**
 * Classes for detecting and reading MNFS volumes, the native file system of MyDOS/80 (a TRS-80 Model III
 * and 4 operating system by Jim McCusker). See "MNFS" in FLOPPY_FORMATS.md.
 *
 * The format is specified by Jim McCusker's developer package, https://github.com/jmccusker/mnfs (version 0.9.0
 * is the one this was written from; its format is MNFS 1.0, draft revision 2). Comments here cite the package's
 * documents by name and section, such as "MNFS_SPEC.md section 6". This reads volumes only. It doesn't check
 * them for validity beyond what's needed to read, and it doesn't write them.
 */

import {assertNever} from "z80-base";
import {concatByteArrays} from "teamten-ts-utils";
import {FileDamage, type FloppyFileContents} from "./FileDamage.js";
import {Density, FloppyDisk, SectorPosition} from "./FloppyDisk.js";
import type {FloppyDirEntry, FloppyFileSystem} from "./FloppyFileSystem.js";
import {CRC_16_CCITT} from "./Crc16.js";
import {bytesToText} from "./DiskUtils.js";

// Bytes in a block (MNFS_SPEC.md section 1) and its log2, which the superblock must say.
const BLOCK_SIZE = 256;
const BLOCK_SIZE_LOG2 = 8;

// Sectors on a track, numbered from 0 (GEOMETRY.md section 2).
const SECTORS_PER_TRACK = 18;

// The offset of a sealed block's CRC.
const SEAL_OFFSET = 254;

// The magic numbers of the blocks (MNFS_SPEC.md sections 3, 5, 6.1, 7, 8, and 10).
const SUPERBLOCK_MAGIC = "MNFS";
const MKFS_MAGIC = "MKFS";
const BITMAP_MAGIC = "BM";
const OVERFLOW_MAGIC = "XB";
const INTENT_MAGIC = "MNIR";
const DIRECTORY_MAGIC = "DB";

// What the superblock must say for us to open the volume (MNFS_SPEC.md section 3).
const SUPPORTED_MAJOR_VERSION = 1;
const SUPPORTED_DRAFT_REVISION = 2;
const DRAFT_INCOMPATIBLE_FEATURES = 0x80000000;

// The superblock's clusters per bitmap pair (MNFS_SPEC.md section 5).
const CLUSTERS_PER_BITMAP_PAIR = 2016;
const MAX_CLUSTERS = 65534;
const MAX_CLUSTER_LOG2 = 7;

// "None" for a cluster number (MNFS_SPEC.md section 1).
const NO_CLUSTER = 0xFFFF;

// The offset of inode 0 in the superblock, and the size of an inode (MNFS_SPEC.md section 6).
const SUPERBLOCK_INODE_OFFSET = 128;
const INODE_SIZE = 64;
const INODES_PER_BLOCK = 4;
const MAX_INLINE_EXTENTS = 6;
const MAX_OVERFLOW_EXTENTS = 60;
const MAX_INODES = 65535;

// Inode flag bits (MNFS_SPEC.md section 6).
const INODE_FLAG_MIRRORED = 2;

// The longest overflow chain that we follow, to stop a chain that the checks above somehow don't stop.
const MAX_OVERFLOW_BLOCKS = 100_000;

// Directory block layout (MNFS_SPEC.md section 8).
const DIRECTORY_RECORDS_START = 6;
const DIRECTORY_RECORD_HEADER_SIZE = 17;
const MAX_NAME_LENGTH = 63;

// The bit of the superblock's flags that says the volume is bootable.
const SUPERBLOCK_FLAG_BOOTABLE = 1;

// Time codes (MNFS_SPEC.md section 9).
const TIME_UTC_LAST_CODE = 43199;
const TIME_LOCAL_FIRST_CODE = 43200;
const TIME_LOCAL_LAST_CODE = 44639;
const TIME_YEAR_CODE = 0xFFFD;
const TIME_MONTH_CODE = 0xFFFE;
const TIME_DATE_CODE = 0xFFFF;
const MILLISECONDS_PER_DAY = 86400_000;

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
function isSealed(block: Uint8Array): boolean {
    return block.length === BLOCK_SIZE && mnfsCrc16(block, 0, SEAL_OFFSET) === readU16(block, SEAL_OFFSET);
}

/**
 * Read a little-endian 16-bit value.
 */
function readU16(bytes: Uint8Array, offset: number): number {
    return bytes[offset] | (bytes[offset + 1] << 8);
}

/**
 * Read a little-endian 32-bit unsigned value.
 */
function readU32(bytes: Uint8Array, offset: number): number {
    return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

/**
 * Whether the bytes start with the ASCII text.
 */
function hasMagic(bytes: Uint8Array, magic: string): boolean {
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
function bytesToHex(bytes: Uint8Array): string {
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
function aliasToText(bytes: Uint8Array): string {
    const name = bytesToText(bytes.subarray(0, 8)).replace(/ +$/, "");
    const extension = bytesToText(bytes.subarray(8, 11)).replace(/ +$/, "");
    return extension === "" ? name : name + "." + extension;
}

/**
 * Show bytes that aren't 20h-7Eh visibly, as "\xNN", for a label that a writer shouldn't have written.
 */
function showBytes(bytes: Uint8Array): string {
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
 * Whether an entry is a file or a directory.
 */
export enum MnfsEntryType {
    FILE,
    DIRECTORY,
}

/**
 * The words for an entry type, as the package's expectation files spell them.
 */
export function mnfsEntryTypeToString(type: MnfsEntryType): string {
    switch (type) {
        case MnfsEntryType.FILE:
            return "file";
        case MnfsEntryType.DIRECTORY:
            return "directory";
        default:
            assertNever(type);
    }
}

/**
 * The operations that the intent block can name (MNFS_SPEC.md section 7).
 */
export enum MnfsOperation {
    NONE = 0,
    CREATE_FILE = 1,
    WRITE_FILE = 2,
    DELETE_FILE = 3,
    RENAME = 4,
    MAKE_DIRECTORY = 5,
    DELETE_DIRECTORY = 6,
    GROW_INODE_TABLE = 7,
}

/**
 * A description of an operation number from an intent block, which can be one that the format doesn't define.
 */
export function mnfsOperationToString(operation: number): string {
    switch (operation) {
        case MnfsOperation.NONE:
            return "None";
        case MnfsOperation.CREATE_FILE:
            return "Create file";
        case MnfsOperation.WRITE_FILE:
            return "Write file";
        case MnfsOperation.DELETE_FILE:
            return "Delete file";
        case MnfsOperation.RENAME:
            return "Rename or move";
        case MnfsOperation.MAKE_DIRECTORY:
            return "Make directory";
        case MnfsOperation.DELETE_DIRECTORY:
            return "Delete directory";
        case MnfsOperation.GROW_INODE_TABLE:
            return "Grow inode table";
        default:
            return `Unknown (${operation})`;
    }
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
enum InodeSlotStatus {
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
interface InodeSlot {
    status: InodeSlotStatus;
    // Defined unless the status is INVALID. A zero slot has the fields of a free inode.
    inode: MnfsInode | undefined;
}

/**
 * Parse the 64-byte inode slot at the offset (MNFS_SPEC.md section 6).
 */
function parseInodeSlot(bytes: Uint8Array, offset: number): InodeSlot {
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
function isInodeBlockValid(block: Uint8Array): boolean {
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
enum SuperblockStatus {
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
interface SuperblockParse {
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
function parseSuperblock(block: Uint8Array, deviceBlocks: number): SuperblockParse {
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
    if (tableSlot.status !== InodeSlotStatus.VALID || tableInode === undefined || tableInode.type !== 1 ||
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
function isMkfsMarker(block: Uint8Array): boolean {
    return isSealed(block) && hasMagic(block, MKFS_MAGIC) && block[4] === 1;
}

/**
 * Whether we could read a block.
 */
enum MnfsBlockStatus {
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
interface MnfsBlock {
    status: MnfsBlockStatus;
    // The data of a good or unreadable block, otherwise undefined.
    data: Uint8Array | undefined;
}

// A block that has no sector.
const MISSING_BLOCK: MnfsBlock = {status: MnfsBlockStatus.MISSING, data: undefined};

/**
 * The blocks of a floppy, which are its sectors in order (GEOMETRY.md section 2).
 */
class MnfsBlocks {
    public readonly disk: FloppyDisk;
    // The number of blocks on the device: its cylinders times its sides times 18.
    public readonly blockCount: number;
    private readonly sideCount: number;
    private readonly cache = new Map<number, MnfsBlock>();

    /**
     * @param disk the floppy.
     */
    constructor(disk: FloppyDisk) {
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
     * the position that we asked for (GEOMETRY.md section 3). A sector with a wrong data CRC is unreadable.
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
        return {status: sector.crcError ? MnfsBlockStatus.UNREADABLE : MnfsBlockStatus.GOOD, data: sector.data};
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
 * What identifyMnfs() found.
 */
export enum MnfsIdentifyKind {
    // Not an MNFS volume.
    NONE,
    // A valid primary superblock in block 0.
    PRIMARY,
    // Block 0 is no valid superblock, but the backup in the last block is.
    BACKUP,
    // A sealed superblock with the magic, but another version, block size, draft revision, or incompatible
    // features. The volume must be refused, and the backup isn't tried (MNFS_SPEC.md section 3.1).
    REFUSED,
    // No valid superblock, but the marker of an unfinished format (MNFS_SPEC.md section 10).
    UNFINISHED,
    // The disk has data in block 0 that isn't MNFS's, and a valid backup superblock in its last block. The
    // backup may be what an older volume left, so it should be used only when the user asks, or when no other
    // format fits (background/DETECTION.md).
    FOREIGN_BACKUP,
}

/**
 * A description of what identifyMnfs() found.
 */
export function mnfsIdentifyKindToString(kind: MnfsIdentifyKind): string {
    switch (kind) {
        case MnfsIdentifyKind.NONE:
            return "Not MNFS";
        case MnfsIdentifyKind.PRIMARY:
            return "MNFS, primary superblock";
        case MnfsIdentifyKind.BACKUP:
            return "MNFS, backup superblock";
        case MnfsIdentifyKind.REFUSED:
            return "MNFS of another revision";
        case MnfsIdentifyKind.UNFINISHED:
            return "MNFS format unfinished";
        case MnfsIdentifyKind.FOREIGN_BACKUP:
            return "Backup superblock only, on a disk of another system";
        default:
            assertNever(kind);
    }
}

/**
 * The result of identifyMnfs().
 */
export interface MnfsIdentification {
    kind: MnfsIdentifyKind;
    // The superblock that was found: for PRIMARY, BACKUP, and FOREIGN_BACKUP.
    superblock: MnfsSuperblock | undefined;
    // For REFUSED, what the volume has that we don't accept.
    reason: string | undefined;
}

/**
 * Decide whether the floppy holds an MNFS volume, by the rules of MNFS_SPEC.md section 3.1 and
 * background/DETECTION.md. This reads block 0 and, if that isn't a valid superblock, the last block.
 */
export function identifyMnfs(disk: FloppyDisk): MnfsIdentification {
    return identifyWithBlocks(new MnfsBlocks(disk));
}

/**
 * Do identifyMnfs() with blocks that the caller has made.
 */
function identifyWithBlocks(blocks: MnfsBlocks): MnfsIdentification {
    const found = (kind: MnfsIdentifyKind, superblock: MnfsSuperblock | undefined,
                   reason: string | undefined): MnfsIdentification => ({kind, superblock, reason});
    const blockCount = blocks.blockCount;

    // Block 0 first. A valid one is the volume. A sealed one of another revision refuses it.
    const first = blocks.read(0);
    const firstData = first.status === MnfsBlockStatus.GOOD ? first.data : undefined;
    if (firstData !== undefined) {
        const parse = parseSuperblock(firstData, blockCount);
        switch (parse.status) {
            case SuperblockStatus.VALID:
                return found(MnfsIdentifyKind.PRIMARY, parse.superblock, undefined);
            case SuperblockStatus.REFUSED:
                return found(MnfsIdentifyKind.REFUSED, undefined, parse.reason);
            case SuperblockStatus.INVALID:
                break;
            default:
                assertNever(parse.status);
        }
    }

    // The backup in the last block, with N from the device's size.
    const lastData = blockCount >= 2 ? blocks.readGood(blockCount - 1) : undefined;
    const lastParse = lastData === undefined ? undefined : parseSuperblock(lastData, blockCount);

    // Block 0 holds something that's neither MNFS nor an unfinished format: the disk may belong to another system now.
    const firstIsForeign = firstData !== undefined && !firstData.every(b => b === 0) &&
        !hasMagic(firstData, SUPERBLOCK_MAGIC) && !hasMagic(firstData, MKFS_MAGIC);
    if (firstIsForeign) {
        if (lastParse?.status === SuperblockStatus.VALID) {
            return found(MnfsIdentifyKind.FOREIGN_BACKUP, lastParse.superblock, undefined);
        }
        return found(MnfsIdentifyKind.NONE, undefined, undefined);
    }

    if (lastParse?.status === SuperblockStatus.VALID) {
        return found(MnfsIdentifyKind.BACKUP, lastParse.superblock, undefined);
    }
    if (lastParse?.status === SuperblockStatus.REFUSED) {
        return found(MnfsIdentifyKind.REFUSED, undefined, lastParse.reason);
    }
    if ((firstData !== undefined && isMkfsMarker(firstData)) || (lastData !== undefined && isMkfsMarker(lastData))) {
        return found(MnfsIdentifyKind.UNFINISHED, undefined, undefined);
    }
    return found(MnfsIdentifyKind.NONE, undefined, undefined);
}

/**
 * Which superblock a volume was opened from.
 */
export enum MnfsSuperblockUsed {
    PRIMARY,
    BACKUP,
}

/**
 * The words for which superblock was used, as the package's expectation files spell them.
 */
export function mnfsSuperblockUsedToString(used: MnfsSuperblockUsed): string {
    switch (used) {
        case MnfsSuperblockUsed.PRIMARY:
            return "primary";
        case MnfsSuperblockUsed.BACKUP:
            return "backup";
        default:
            assertNever(used);
    }
}

/**
 * The intent block, which names the last operation that changed the volume (MNFS_SPEC.md section 7). We show it
 * but don't use it.
 */
export interface MnfsIntent {
    sequence: number;
    // See mnfsOperationToString().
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
 * Something wrong with an entry or with what a directory names, found while reading the volume.
 */
export interface MnfsProblem {
    // The path of the entry, "/" for the root directory, or "inode N" when there's no path.
    path: string;
    // Why, as a short phrase.
    reason: string;
}

/**
 * The fields of an MnfsEntry.
 */
export interface MnfsEntryFields {
    path: string;
    name: string;
    alias: string;
    type: MnfsEntryType;
    attributes: number;
    lrl: number;
    modified: MnfsTime;
    created: MnfsTime;
    inode: number;
    generation: number;
    parent: number;
    size: number;
    extents: MnfsExtent[];
    overflowChain: number[];
    nameHashIsRight: boolean;
}

/**
 * A file or directory of an MNFS volume.
 */
export class MnfsEntry implements FloppyDirEntry {
    // The full path, starting with "/", such as "/DOCS/LEVEL2/S20000.DAT".
    public readonly path: string;
    // The last part of the path: the stored name, or the alias's text when none is stored.
    public readonly name: string;
    // The text of the alias in the directory record, such as "S20000.DAT".
    public readonly alias: string;
    public readonly type: MnfsEntryType;
    // The attribute bits (see MnfsAttribute).
    public readonly attributes: number;
    // The stored logical record length byte, which is 0 for 256.
    public readonly lrl: number;
    public readonly modified: MnfsTime;
    public readonly created: MnfsTime;
    // The inode number, and its generation.
    public readonly inode: number;
    public readonly generation: number;
    // The inode's parent field.
    public readonly parent: number;
    // The exact size in bytes, from the inode.
    public readonly size: number;
    // Every extent, the inline ones and then the ones in the overflow chain.
    public readonly extents: MnfsExtent[];
    // The first cluster of each overflow block that we read, in chain order.
    public readonly overflowChain: number[];
    // Whether the record's name hash is the right one for its name (MNFS_SPEC.md section 8.1).
    public readonly nameHashIsRight: boolean;
    // What's wrong with the entry's structure or, for a directory, its blocks, as short phrases. A file with
    // any of these can't be read completely.
    public readonly errors: string[] = [];

    /**
     * @param fields the fields.
     */
    constructor(fields: MnfsEntryFields) {
        this.path = fields.path;
        this.name = fields.name;
        this.alias = fields.alias;
        this.type = fields.type;
        this.attributes = fields.attributes;
        this.lrl = fields.lrl;
        this.modified = fields.modified;
        this.created = fields.created;
        this.inode = fields.inode;
        this.generation = fields.generation;
        this.parent = fields.parent;
        this.size = fields.size;
        this.extents = fields.extents;
        this.overflowChain = fields.overflowChain;
        this.nameHashIsRight = fields.nameHashIsRight;
    }

    /**
     * The path without its leading "/", such as "DOCS/LEVEL2/S20000.DAT". As the FloppyDirEntry interface says,
     * directories are separated by "/" and the extension separator is ignored: the name is as stored.
     */
    public getFilename(extensionSeparator: string): string {
        return this.path.substring(1);
    }

    /**
     * The size in bytes, which is exact.
     */
    public getSize(): number {
        return this.size;
    }

    /**
     * The modified time, or undefined if it's unknown or has no usable value. See MnfsTime.toDate().
     */
    public getDate(): Date | undefined {
        return this.modified.toDate();
    }

    /**
     * Whether the system attribute is set.
     */
    public isSystemFile(): boolean {
        return (this.attributes & MnfsAttribute.SYSTEM) !== 0;
    }

    /**
     * Whether the hidden attribute is set.
     */
    public isHidden(): boolean {
        return (this.attributes & MnfsAttribute.HIDDEN) !== 0;
    }

    /**
     * The logical record length that traditional programs see: the stored byte, with 0 meaning 256.
     */
    public getLogicalRecordLength(): number {
        return this.lrl === 0 ? 256 : this.lrl;
    }

    /**
     * The names of the attributes that are set. See mnfsAttributesToStrings().
     */
    public getAttributeNames(): string[] {
        return mnfsAttributesToStrings(this.attributes);
    }
}

/**
 * One record of a directory block, as read (MNFS_SPEC.md section 8).
 */
interface DirectoryRecord {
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
function parseDirectoryRecords(block: Uint8Array): DirectoryRecord[] | undefined {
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
function isDirectoryBlockValid(block: Uint8Array): boolean {
    return isSealed(block) && hasMagic(block, DIRECTORY_MAGIC) && parseDirectoryRecords(block) !== undefined;
}

/**
 * Whether the block is a valid sealed block with the two-byte magic, for the bitmap pairs.
 */
function isBitmapBlockValid(block: Uint8Array): boolean {
    return isSealed(block) && hasMagic(block, BITMAP_MAGIC);
}

/**
 * Whether the block is a valid overflow extent block: sealed, with its magic, and a possible extent count.
 */
function isOverflowBlockValid(block: Uint8Array): boolean {
    return isSealed(block) && hasMagic(block, OVERFLOW_MAGIC) && block[6] <= MAX_OVERFLOW_EXTENTS;
}

/**
 * Whether the block is a valid intent block: sealed, with its magic.
 */
function isIntentBlockValid(block: Uint8Array): boolean {
    return isSealed(block) && hasMagic(block, INTENT_MAGIC) && block[16] <= MAX_NAME_LENGTH;
}

/**
 * The result of reading an inode.
 */
enum InodeReadStatus {
    // A file or a directory.
    OK,
    // A free inode.
    FREE,
    // An inode of a type that the format leaves undefined.
    UNDEFINED_TYPE,
    // Neither copy of the inode's block is valid.
    UNREADABLE,
    // The number is outside the inode table.
    OUT_OF_RANGE,
}

/**
 * The result of readInode().
 */
interface InodeRead {
    status: InodeReadStatus;
    // Defined for OK, FREE, and UNDEFINED_TYPE.
    inode: MnfsInode | undefined;
}

/**
 * The extents of an inode with its overflow chain followed, as collectExtents() found them.
 */
interface CollectedExtents {
    extents: MnfsExtent[];
    overflowChain: number[];
    // What went wrong with the chain, as short phrases.
    errors: string[];
}

/**
 * An MNFS volume. Its entries are read when it's made, and the contents of files when they're asked for.
 */
export class Mnfs implements FloppyFileSystem<MnfsEntry> {
    public readonly disk: FloppyDisk;
    public readonly nameAndVersion: string;
    public readonly superblock: MnfsSuperblock;
    // Which superblock we used.
    public readonly superblockUsed: MnfsSuperblockUsed;
    // Whether we opened the backup superblock of a disk whose block 0 holds another system's data. See
    // MnfsIdentifyKind.FOREIGN_BACKUP.
    public readonly staleBackup: boolean;
    // Whether the volume has a feature that we don't know and that allows reading but not writing.
    public readonly readOnly: boolean;
    // The intent block, or undefined if neither copy is valid. It's for display; reading ignores it.
    public readonly intent: MnfsIntent | undefined;
    // The number of inodes in the table, according to the table's size and blocks.
    public readonly inodeCount: number;
    // The number of free clusters according to the bitmap, or undefined if a bitmap block is lost.
    public readonly freeClusters: number | undefined;
    // The files and directories, parents first.
    public readonly entries: MnfsEntry[] = [];
    // What's wrong with the entries, and the records that we couldn't make an entry from.
    public readonly problems: MnfsProblem[] = [];
    private readonly blocks: MnfsBlocks;
    // The physical blocks of the inode table, in order.
    private tableLsns: number[] = [];

    /**
     * Read the volume. Use decodeMnfs() or identifyMnfs() to find out whether there's one.
     *
     * @param disk the floppy.
     * @param superblock the valid superblock to use.
     * @param superblockUsed which superblock it is.
     * @param staleBackup whether it's the backup of a disk whose block 0 holds another system's data.
     */
    constructor(disk: FloppyDisk, superblock: MnfsSuperblock, superblockUsed: MnfsSuperblockUsed,
                staleBackup: boolean) {

        this.disk = disk;
        this.blocks = new MnfsBlocks(disk);
        this.superblock = superblock;
        this.superblockUsed = superblockUsed;
        this.staleBackup = staleBackup;
        this.nameAndVersion = `MNFS ${superblock.majorVersion}.${superblock.minorVersion} ` +
            `draft ${superblock.draftRevision}`;
        // An unknown read-only-compatible feature allows reading. An unknown compatible one is ignored.
        this.readOnly = superblock.readOnlyCompatibleFeatures !== 0;

        this.intent = this.readIntent();
        this.freeClusters = this.countFreeClusters();

        const table = this.collectExtents(superblock.tableInode, 0);
        this.tableLsns = this.extentLsns(table.extents, MAX_INODES/INODES_PER_BLOCK*2).lsns;
        const sizeInodes = Math.floor(superblock.tableInode.size/(INODE_SIZE*2));
        const blocksInodes = Math.floor(this.tableLsns.length/2)*INODES_PER_BLOCK;
        this.inodeCount = Math.min(sizeInodes, blocksInodes, MAX_INODES);
        for (const error of table.errors) {
            this.problems.push({path: "inode 0", reason: error});
        }

        this.readTree();
    }

    /**
     * The files, not the directories, optionally leaving out the ones with the system attribute.
     */
    public getDirEntries(includeSystemFiles: boolean): MnfsEntry[] {
        return this.entries.filter(entry => entry.type === MnfsEntryType.FILE &&
            (includeSystemFiles || !entry.isSystemFile()));
    }

    /**
     * The positions of the sectors that hold the entry's data, in order, one for each block that its extents
     * give for its size. This is fewer than its size needs if its extents don't cover it.
     */
    public getFileSectorPositions(entry: MnfsEntry): SectorPosition[] {
        return this.entryLsns(entry).map(lsn => this.blocks.position(lsn));
    }

    /**
     * The entry's bytes. Blocks that can't be read are zero-filled.
     */
    public readFile(entry: MnfsEntry): Uint8Array {
        return this.readFileWithDamage(entry).binary;
    }

    /**
     * The entry's bytes as with readFile(), and what was wrong: blocks with no sector, blocks with a data CRC
     * error, and the entry's structural errors (in directoryErrors). A file whose extents don't cover its size
     * is zero-filled to its size.
     */
    public readFileWithDamage(entry: MnfsEntry): FloppyFileContents {
        const damage = new FileDamage();
        damage.directoryErrors.push(...entry.errors);

        const parts: Uint8Array[] = [];
        const lsns = this.entryLsns(entry);
        for (const lsn of lsns) {
            const block = this.blocks.read(lsn);
            switch (block.status) {
                case MnfsBlockStatus.GOOD:
                    parts.push(block.data!);
                    break;
                case MnfsBlockStatus.UNREADABLE:
                    damage.crcErrorSectors.push(this.blocks.position(lsn));
                    parts.push(block.data!);
                    break;
                case MnfsBlockStatus.MISSING:
                    damage.missingSectors.push(this.blocks.position(lsn));
                    parts.push(new Uint8Array(BLOCK_SIZE));
                    break;
                default:
                    assertNever(block.status);
            }
        }

        // Zero-fill a file that's longer than its extents, but not to more than the device could hold.
        const wantedSize = Math.min(entry.size, this.blocks.blockCount*BLOCK_SIZE);
        const haveSize = lsns.length*BLOCK_SIZE;
        if (haveSize < wantedSize) {
            parts.push(new Uint8Array(wantedSize - haveSize));
        }
        return {binary: concatByteArrays(parts).subarray(0, entry.size), damage};
    }

    /**
     * Read the intent block pair, or return undefined if neither copy is valid.
     */
    private readIntent(): MnfsIntent | undefined {
        const lsn = this.superblock.intentLsn;
        const block = this.blocks.readPair(lsn, lsn + 1, isIntentBlockValid);
        if (block === undefined) {
            return undefined;
        }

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
     * Count the clusters that the bitmap says are free, or return undefined if any bitmap pair is lost
     * (MNFS_SPEC.md section 5).
     */
    private countFreeClusters(): number | undefined {
        const superblock = this.superblock;
        let free = 0;
        for (let pair = 0; pair < superblock.bitmapPairs; pair++) {
            const lsn = superblock.bitmapStart + 2*pair;
            const block = this.blocks.readPair(lsn, lsn + 1, isBitmapBlockValid);
            if (block === undefined) {
                return undefined;
            }
            const firstCluster = pair*CLUSTERS_PER_BITMAP_PAIR;
            const lastCluster = Math.min(superblock.clusters, firstCluster + CLUSTERS_PER_BITMAP_PAIR);
            for (let cluster = firstCluster; cluster < lastCluster; cluster++) {
                const index = cluster - firstCluster;
                if ((block[2 + (index >> 3)] & (1 << (index & 7))) === 0) {
                    free++;
                }
            }
        }
        return free;
    }

    /**
     * The extents of an inode: its inline ones, then those in its overflow chain. A chain that breaks a rule
     * (MNFS_SPEC.md section 6.1) ends where it breaks, and says so in the errors.
     *
     * @param inode the inode.
     * @param inodeNumber the inode's number, which the overflow blocks must name as their owner.
     */
    private collectExtents(inode: MnfsInode, inodeNumber: number): CollectedExtents {
        const superblock = this.superblock;
        const extents = [...inode.extents];
        const overflowChain: number[] = [];
        const errors: string[] = [];

        let next = inode.overflowStart;
        let place = 0;
        while (next !== NO_CLUSTER) {
            // The first two blocks of the cluster: with one-block clusters, the cluster and the one after it.
            const lsnA = superblock.dataStart + next*(1 << superblock.clusterLog2);
            if (next >= superblock.clusters || lsnA + 1 >= superblock.dataStart + superblock.clusters*
                (1 << superblock.clusterLog2)) {

                errors.push("overflow block outside the volume");
                break;
            }
            if (place >= MAX_OVERFLOW_BLOCKS) {
                errors.push("overflow chain too long");
                break;
            }
            const block = this.blocks.readPair(lsnA, lsnA + 1, isOverflowBlockValid);
            if (block === undefined) {
                errors.push("overflow block lost");
                break;
            }
            if (readU16(block, 2) !== inodeNumber) {
                errors.push("overflow block belongs to another inode");
                break;
            }
            if (readU16(block, 4) !== inode.generation) {
                errors.push("overflow block has another generation");
                break;
            }
            if (readU16(block, 10) !== place) {
                errors.push("overflow block is out of place in its chain");
                break;
            }

            const count = block[6];
            for (let i = 0; i < count; i++) {
                extents.push({firstCluster: readU16(block, 12 + i*4), clusterCount: readU16(block, 14 + i*4)});
            }
            overflowChain.push(next);
            next = readU16(block, 8);
            place++;
        }

        return {extents, overflowChain, errors};
    }

    /**
     * The blocks of the extents, in order, as many as asked for. Extents of no clusters add nothing. An extent
     * that isn't inside the volume ends the list, since nothing after it can be trusted.
     *
     * @param extents the extents.
     * @param maxBlocks the most blocks to return.
     * @return the blocks, and whether an extent outside the volume cut the list short.
     */
    private extentLsns(extents: MnfsExtent[], maxBlocks: number): {lsns: number[], cutShort: boolean} {
        const superblock = this.superblock;
        const clusterSize = 1 << superblock.clusterLog2;
        const lsns: number[] = [];
        for (const extent of extents) {
            if (extent.firstCluster + extent.clusterCount > superblock.clusters) {
                return {lsns, cutShort: true};
            }
            const first = superblock.dataStart + extent.firstCluster*clusterSize;
            const count = extent.clusterCount*clusterSize;
            for (let i = 0; i < count && lsns.length < maxBlocks; i++) {
                lsns.push(first + i);
            }
            if (lsns.length >= maxBlocks) {
                break;
            }
        }
        return {lsns, cutShort: false};
    }

    /**
     * The blocks that hold an entry's data, as many as its size needs and its extents give.
     */
    private entryLsns(entry: MnfsEntry): number[] {
        return this.extentLsns(entry.extents, Math.ceil(entry.size/BLOCK_SIZE)).lsns;
    }

    /**
     * Read inode n: slot n mod 4 of logical block n div 4 of the inode table, which is the table's physical blocks
     * 2j and 2j + 1 (MNFS_SPEC.md section 6).
     */
    private readInode(n: number): InodeRead {
        if (n < 1 || n >= this.inodeCount) {
            return {status: InodeReadStatus.OUT_OF_RANGE, inode: undefined};
        }
        const logicalBlock = Math.floor(n/INODES_PER_BLOCK);
        const block = this.blocks.readPair(this.tableLsns[2*logicalBlock], this.tableLsns[2*logicalBlock + 1],
            isInodeBlockValid);
        if (block === undefined) {
            return {status: InodeReadStatus.UNREADABLE, inode: undefined};
        }

        const inode = parseInodeSlot(block, (n % INODES_PER_BLOCK)*INODE_SIZE).inode;
        if (inode === undefined) {
            return {status: InodeReadStatus.UNREADABLE, inode: undefined};
        }
        switch (inode.type) {
            case 0:
                return {status: InodeReadStatus.FREE, inode};
            case 1:
            case 2:
                return {status: InodeReadStatus.OK, inode};
            default:
                return {status: InodeReadStatus.UNDEFINED_TYPE, inode};
        }
    }

    /**
     * Read the directory tree from the root, parents before their children. A directory that's reached again
     * isn't entered again, so a loop ends.
     */
    private readTree(): void {
        const root = this.readInode(this.superblock.rootInode);
        if (root.status !== InodeReadStatus.OK || root.inode === undefined || root.inode.type !== 2) {
            this.problems.push({path: "/", reason: "the root directory's inode isn't a directory"});
            return;
        }

        // The directories to read, each with the index of the next record to look at.
        interface Frame {
            path: string;
            records: DirectoryRecord[];
            index: number;
        }
        const visitedDirectories = new Set<number>([this.superblock.rootInode]);
        const rootErrors: string[] = [];
        const rootCollected = this.collectExtents(root.inode, this.superblock.rootInode);
        rootErrors.push(...rootCollected.errors);
        const stack: Frame[] = [{
            path: "",
            records: this.readDirectoryRecords(root.inode, rootCollected.extents, rootErrors),
            index: 0,
        }];
        for (const error of rootErrors) {
            this.problems.push({path: "/", reason: error});
        }

        while (stack.length > 0) {
            const frame = stack[stack.length - 1];
            if (frame.index >= frame.records.length) {
                stack.pop();
                continue;
            }
            const record = frame.records[frame.index++];
            const path = frame.path + "/" + record.name;

            const read = this.readInode(record.inode);
            if (read.inode === undefined || read.status !== InodeReadStatus.OK) {
                this.problems.push({path, reason: this.describeBadRecord(record, read.status)});
                continue;
            }
            const inode = read.inode;

            const isDirectory = inode.type === 2;
            const collected = this.collectExtents(inode, record.inode);
            const entry = new MnfsEntry({
                path,
                name: record.name,
                alias: record.alias,
                type: isDirectory ? MnfsEntryType.DIRECTORY : MnfsEntryType.FILE,
                attributes: inode.attributes,
                lrl: inode.lrl,
                modified: inode.modified,
                created: inode.created,
                inode: record.inode,
                generation: inode.generation,
                parent: inode.parent,
                size: inode.size,
                extents: collected.extents,
                overflowChain: collected.overflowChain,
                nameHashIsRight: record.nameHash === mnfsNameHash(record.name),
            });
            this.entries.push(entry);
            entry.errors.push(...collected.errors);

            // The extents must be in the volume and cover the size.
            const coverage = this.extentLsns(entry.extents, Number.MAX_SAFE_INTEGER);
            if (coverage.cutShort) {
                entry.errors.push("extent outside the volume");
            }
            if (coverage.lsns.length*BLOCK_SIZE < entry.size) {
                entry.errors.push("size is larger than its extents");
            }

            if (isDirectory) {
                if (visitedDirectories.has(record.inode)) {
                    this.problems.push({path, reason: "directory reached twice, by a second name or from inside itself"});
                } else {
                    visitedDirectories.add(record.inode);
                    stack.push({
                        path,
                        records: this.readDirectoryRecords(inode, collected.extents, entry.errors),
                        index: 0,
                    });
                }
            }
            for (const error of entry.errors) {
                this.problems.push({path, reason: error});
            }
        }
    }

    /**
     * Why a record can't make an entry, as a short phrase.
     */
    private describeBadRecord(record: DirectoryRecord, status: InodeReadStatus): string {
        switch (status) {
            case InodeReadStatus.OK:
                return "inode not read";
            case InodeReadStatus.FREE:
                return "the entry names a free inode";
            case InodeReadStatus.UNDEFINED_TYPE:
                return "the entry names an inode of an undefined type";
            case InodeReadStatus.UNREADABLE:
                return "the entry's inode block can't be read";
            case InodeReadStatus.OUT_OF_RANGE:
                return `the entry names inode ${record.inode}, which is outside the table`;
            default:
                assertNever(status);
        }
    }

    /**
     * Read all the records of a directory. A directory is always a mirrored file, whatever its inode's flag
     * says: logical block j is the physical blocks 2j and 2j + 1. A logical block with no valid copy is lost,
     * and what it named is left out.
     *
     * @param inode the directory's inode.
     * @param extents the directory's extents, with its overflow chain.
     * @param errors where to add what's wrong.
     */
    private readDirectoryRecords(inode: MnfsInode, extents: MnfsExtent[], errors: string[]): DirectoryRecord[] {
        const lsns = this.extentLsns(extents, Math.ceil(inode.size/BLOCK_SIZE)).lsns;
        const records: DirectoryRecord[] = [];
        for (let j = 0; j + 1 < lsns.length; j += 2) {
            const block = this.blocks.readPair(lsns[j], lsns[j + 1], isDirectoryBlockValid);
            if (block === undefined) {
                errors.push(`directory block ${j/2} lost`);
                continue;
            }
            records.push(...parseDirectoryRecords(block)!);
        }
        return records;
    }
}

/**
 * Decode the MNFS volume on the floppy, or return undefined if there isn't one that we open.
 *
 * @param disk the floppy.
 * @param useForeignBackup whether to open a volume that only a backup superblock in the last block shows, when
 * block 0 holds another system's data. Such a disk is probably not MNFS anymore (background/DETECTION.md), so
 * the default is no.
 */
export function decodeMnfs(disk: FloppyDisk, useForeignBackup = false): Mnfs | undefined {
    const identification = identifyMnfs(disk);
    const superblock = identification.superblock;
    switch (identification.kind) {
        case MnfsIdentifyKind.PRIMARY:
            return superblock === undefined ? undefined : new Mnfs(disk, superblock, MnfsSuperblockUsed.PRIMARY, false);
        case MnfsIdentifyKind.BACKUP:
            return superblock === undefined ? undefined : new Mnfs(disk, superblock, MnfsSuperblockUsed.BACKUP, false);
        case MnfsIdentifyKind.FOREIGN_BACKUP:
            return superblock === undefined || !useForeignBackup ? undefined :
                new Mnfs(disk, superblock, MnfsSuperblockUsed.BACKUP, true);
        case MnfsIdentifyKind.NONE:
        case MnfsIdentifyKind.REFUSED:
        case MnfsIdentifyKind.UNFINISHED:
            return undefined;
        default:
            assertNever(identification.kind);
    }
}
