/**
 * Classes for reading CP/M diskettes. See "CP/M" in FLOPPY_FORMATS.md.
 *
 * Every CP/M lays out its directory and allocation the same way, but the disk rarely records
 * the parameters (sector skew, reserved tracks, block size, directory size). They're in the
 * BIOS's disk parameter block, so we keep a table of known formats, try each one, and keep
 * the one whose directory makes the most sense.
 */

import {FileDamage, type FloppyFileContents} from "./FileDamage.js";
import type {DiskVolume} from "./DiskVolume.js";
import {type FloppyDisk, FloppyDiskGeometry, SectorPosition} from "./FloppyDisk.js";
import type {FloppyDirEntry, FloppyFileSystem} from "./FloppyFileSystem.js";
import {bytesToText, type DosBanner, findDosBanner, isTextByte, makeSkewTable} from "./DiskUtils.js";
import {DatePrecision} from "./DatePrecision.js";

// Size of a directory entry.
const DIR_ENTRY_SIZE = 32;

// User byte of an unused directory entry.
const UNUSED_USER = 0xE5;

// Highest user number of a file.
const MAX_FILE_USER = 15;

// Highest user byte that we accept without counting it as a file: CP/M 3 uses 16-31 for
// passwords, 0x20 for the disk label, and 0x21 for date stamps.
const MAX_OTHER_USER = 0x21;

// CP/M 3's user bytes for the directory label and for a date stamp entry (SFCB). See "CP/M 3 labels and date
// stamps" in FLOPPY_FORMATS.md.
const LABEL_USER = 0x20;
const STAMPS_USER = 0x21;

// The label's flags in its byte 12.
const LABEL_PASSWORDS = 0x80;
const LABEL_ACCESS_STAMPS = 0x40;
const LABEL_UPDATE_STAMPS = 0x20;
const LABEL_CREATE_STAMPS = 0x10;

// Bytes in each of the three fields of a date stamp entry, and where the first one starts.
const STAMP_FIELD_SIZE = 10;
const STAMP_FIELD_OFFSET = 1;

// CP/M's unit of file size.
const RECORD_SIZE = 128;

// Records in a logical extent, the unit of the extent number.
const RECORDS_PER_EXTENT = 128;

// The usual sizes of drives, in cylinders. An image that holds fewer cylinders than the disk had
// (it's truncated) is tried as each of these that's bigger than it, since the directory may
// point at blocks that the image doesn't hold.
const NOMINAL_CYLINDER_COUNTS = [35, 40, 80];

/**
 * Characters that can't be in a filename, besides control characters, space, and DEL.
 */
export const BAD_FILENAME_CHARACTERS = "<>.,;:=?*[]";

// Ctrl-Z, which ends a CP/M text file.
const CTRL_Z = 0x1A;

// Extensions (upper case) of files that are binary, so we don't look for a Ctrl-Z in
// them. Programs, relocatable code, overlays, libraries, archives, databases, and indexes.
const BINARY_EXTENSIONS = new Set([
    "COM", "REL", "OVL", "OVR", "INT", "LBR", "ARC", "ARK", "DBF", "NDX", "CRL", "SPR", "PRL",
    "RSX", "IRL", "BIN",
]);

// Fraction of the bytes before the Ctrl-Z that must be text characters for us to clip there.
const MIN_TEXT_FRACTION = 0.95;

/**
 * Banners that system disks carry on their reserved tracks, each turned into a name and
 * version. They win over the format's vendor, since vendors share formats. See "Naming CP/M
 * disks" in FLOPPY_FORMATS.md.
 */
const CPM_BANNERS: readonly DosBanner[] = [
    // Montezuma Micro's BIOS 1.x and 2.x for the Model 4, whose CP/M is always 2.2. Version 2.x
    // shows its banner in inverse video, but stores it as plain text.
    {pattern: /Model 4 \d+K System CP\/M 2\.2 v(\d\.\d+)/, name: m => `Montezuma Micro CP/M BIOS ${m[1]}`},
    {pattern: /BIOS (?:vers|rel\.) (\d\.\d+) \(c\) \(p\) \d{4} Montezuma/, name: m => `Montezuma Micro CP/M BIOS ${m[1]}`},
    {pattern: /CP\/M +V (\d\.\d+) +COPYRIGHT \(C\) 1979[\s\S]LIFEBOAT ASSOCIATES/, name: m => `Lifeboat CP/M ${m[1]}`},
    {pattern: /FMG TRS-80 \d+K CP\/M VERS (\d\.\d+)/, name: m => `FMG CP/M ${m[1]}`},
    {pattern: /TPM SYSTEM FOR TRS-80 - \d+K V(\d\.\d+)/, name: m => `TPM ${m[1]}`},
    // LNW's CP/M is 2.2, so its version is the BIOS's.
    {pattern: /LNW-II ver (\d\.\d+)/, name: m => `LNW CP/M ${m[1]}`},
    // A user's revision of the same BIOS, for 80-cylinder disks.
    {pattern: /Bios (\d\.\d+), by RM Stiles/, name: m => `LNW CP/M ${m[1]}`},
    // The Osborne 1's CP/M is 2.2, and the letter is Osborne's own revision.
    {pattern: /Osborne Computer System[\s\S]{0,40}?K CP\/M (\d\.\d+[A-Z]?)/, name: m => `Osborne CP/M ${m[1]}`},
    // Lobo Systems' CP/M 2.2 for the MAX-80 ("60K CP/M VERS 2.20", with the size patched in).
    {pattern: /K CP\/M VERS (\d\.\d+)\r\n\(c\) LOBO SYSTEMS/, name: m => `Lobo CP/M ${m[1]}`},
    // Memory Merchant's Shuffleboard for the Model III. Its CP/M is 2.2, so the version is its own revision.
    {pattern: /Model III \d+K CP\/M Vers 2\.2 Rev (\d\.\d+)/, name: m => `Memory Merchant CP/M ${m[1]}`},
];

/**
 * How one BIOS lays out its disks. This is the part of the disk parameter block (DPB) that
 * the disk can't tell us. The rest (sectors per track, disk size) comes from the geometry.
 */
export interface CpmFormat {
    // Who made the BIOS, such as "Montezuma Micro" or "Lifeboat".
    readonly name: string;
    // Physical sector sizes this format uses.
    readonly sectorSizes: readonly number[];
    // Sectors per data track this format uses. Formats that share a sector size can
    // read the same directory with different skews, so this keeps each to its own disks.
    readonly sectorsPerTrack: readonly number[];
    // Number of the first sector on each track.
    readonly firstSectorNumber: number;
    // Distance between consecutive logical sectors on a track, as in cpmtools' "skew".
    readonly skew: number;
    // Possible numbers of reserved (system) tracks before the directory. Each side
    // of a double-sided disk is a track.
    readonly reservedTrackCounts: readonly number[];
    // Allocation block size in bytes.
    readonly blockSize: number;
    // Number of directory entries, which fill the first blocks.
    readonly dirEntryCount: number;
    // The number of directory entries when the file system uses both sides, if that's different from
    // dirEntryCount.
    readonly doubleSidedDirEntryCount?: number;
    // The number of directory entries when the file system has more than 256 blocks (so its block numbers are 16
    // bits), if that's different from dirEntryCount, as on LNW's 80-cylinder two-sided disks.
    readonly wideDirEntryCount?: number;
    // The DPB's EXM, when it isn't the one that the block size and the size of the block numbers give. TeleVideo's
    // is 0 with 2K blocks and 8-bit block numbers, so an entry holds 16K and only half of its block list is used.
    readonly extentMask?: number;
    // The size of the last physical sector on each data track (the highest-numbered one), when
    // it's shorter than the others, as on Montezuma's "Super Data" format. Absent means all
    // sectors are the same size (the geometry's modal size).
    readonly lastSectorSize?: number;
    // The number of blocks that the directory's allocation bitmap (the DPB's AL0 and AL1) reserves,
    // when that's more than the directory fills. Absent means the directory's blocks.
    readonly reservedBlockCount?: number;
    // The number of the first sector on side 1, when it isn't firstSectorNumber, as on the Genie III's
    // disks, whose side 1 continues side 0's numbering (sectors 18 to 35 after 0 to 17).
    readonly sideOneFirstSectorNumber?: number;
    // The sides that the format's file system uses, when it has only the one layout. The format is then tried only with
    // that many, and only on an image that has them. Absent means that both are tried on every image.
    readonly allocationSides?: 1 | 2;
    // Whether a two-sided disk fills all of side 0 before side 1, as one of Montezuma's BIOS 1.32 does. Absent means
    // that the sides alternate track by track.
    readonly sideZeroFirst?: boolean;
    // The cylinders that an image must have for the format to be tried on it, and then it's tried with only that many.
    // Without this, a format with 16-bit block numbers is also tried on smaller images, as though they were cut short,
    // and there it can't be told from one with 8-bit block numbers if every file is a single block. Absent means any.
    readonly imageCylinderCount?: number;
    // The cylinders that the BIOS uses whatever the drive has, when it's fixed, as Lifeboat's 35 on the Model I.
    // An image with more cylinders (imaged on a 40-track drive) is also tried with this many, and when that reads
    // every entry as well, it wins over the image's own size. Absent means the drive's size.
    readonly biosCylinderCount?: number;
    // The most cylinders that any disk in the format has. An image with fewer isn't tried as a truncated image of a
    // bigger disk than this. It's not implied by biosCylinderCount, since other systems can share the format, as
    // Omikron's 40-cylinder disks do Lifeboat's. Absent means that there's no limit.
    readonly maxCylinderCount?: number;
    // Where in the boot sector (track 0's first sector) the format's own FORMAT leaves the disk's parameter block.
    // The format is then tried only on a disk whose block is there and gives that very layout, and it wins over
    // every guess (see Cpm.provenByBootSector). Absent means that the disk doesn't say.
    readonly bootSectorDpbOffset?: number;
}

/**
 * The formats we know. To add one, get its DPB (from the BIOS, a manual, or a program such as
 * PROBE run on the real system), check it against real disks, and record it in
 * FLOPPY_FORMATS.md.
 */
export const CPM_FORMATS: readonly CpmFormat[] = [
    // Montezuma Micro CP/M 2.2 for the Model 4, verified against the DPB that PROBE printed
    // for each of its 12 formats. Double-sided disks alternate sides track by track. System
    // disks have 2 reserved tracks and data disks none. The 342K format of versions 1.42
    // and 1.44 reserves 4 tracks.
    {
        name: "Montezuma Micro",
        sectorSizes: [256, 512],
        sectorsPerTrack: [18, 10],
        firstSectorNumber: 1,
        skew: 2,
        reservedTrackCounts: [0, 2, 4],
        blockSize: 2048,
        dirEntryCount: 128,
    },
    // An 80-cylinder two-sided disk of Montezuma Micro version 1.32, with 2 reserved tracks like the first entry's, but
    // filling side 0 first. The directory is where the 4 reserved tracks of versions 1.42 and 1.44 put it, so only the
    // files' contents tell them apart. See "Side order" in FLOPPY_FORMATS.md.
    {
        name: "Montezuma Micro",
        sectorSizes: [256],
        sectorsPerTrack: [18],
        firstSectorNumber: 1,
        skew: 2,
        reservedTrackCounts: [2],
        blockSize: 2048,
        dirEntryCount: 128,
        allocationSides: 2,
        sideZeroFirst: true,
        imageCylinderCount: 80,
    },
    // The format of Montezuma Micro versions 1.26 and 1.30, the same as the 170K and 350K
    // formats above but with skew 4, which was measured from the files. After the entry
    // above, because nothing else tells them apart when the directory reads either way.
    {
        name: "Montezuma Micro",
        sectorSizes: [256],
        sectorsPerTrack: [18],
        firstSectorNumber: 1,
        skew: 4,
        reservedTrackCounts: [2],
        blockSize: 2048,
        dirEntryCount: 128,
    },
    // Memory Merchant's CP/M 2.2 for its Shuffleboard in the Model III: 10 × 512, interleaved physically, so no
    // skew. Its FORMAT writes the disk parameter block into the boot sector, of data disks too, so the disk says that
    // it's this and not Montezuma's extended layout, which can read the same directory. Double-sided disks have 192
    // entries. See FLOPPY_FORMATS.md.
    {
        name: "Memory Merchant",
        sectorSizes: [512],
        sectorsPerTrack: [10],
        firstSectorNumber: 1,
        skew: 1,
        reservedTrackCounts: [2],
        blockSize: 2048,
        dirEntryCount: 128,
        doubleSidedDirEntryCount: 192,
        // Every disk's parameter block is a 40-cylinder one, whatever the image has.
        biosCylinderCount: 40,
        bootSectorDpbOffset: 0x184,
    },
    // The single-sided layout above, on disks whose boot sector doesn't have the parameter block, so the vendor is
    // unknown (see FLOPPY_FORMATS.md). After Montezuma's entry, so it wins only when skew 2 reads bad entries.
    {
        name: "Unknown vendor",
        sectorSizes: [512],
        sectorsPerTrack: [10],
        firstSectorNumber: 1,
        skew: 1,
        reservedTrackCounts: [2],
        blockSize: 2048,
        dirEntryCount: 128,
    },
    // The 1024-byte sectors of Montezuma's BIOS 1.42, which its CONFIGURE program offers for every drive (see
    // "Montezuma's 1.42 formats" in FLOPPY_FORMATS.md). Two-sided disks reserve 4 tracks. The one-sided 40-cylinder
    // layout is the Morrow Micro Decision's too.
    {
        name: "Montezuma Micro",
        sectorSizes: [1024],
        sectorsPerTrack: [5],
        firstSectorNumber: 1,
        skew: 3,
        reservedTrackCounts: [2, 4],
        blockSize: 2048,
        dirEntryCount: 128,
    },
    // Lifeboat CP/M 1.4 for the Model I, measured on telanoc's system disk. Single density,
    // 18 sectors of 128 bytes after 3 system tracks of 10 sectors of 256 bytes.
    {
        name: "Lifeboat",
        sectorSizes: [128],
        sectorsPerTrack: [18],
        firstSectorNumber: 1,
        skew: 4,
        reservedTrackCounts: [3],
        blockSize: 1024,
        dirEntryCount: 64,
        biosCylinderCount: 35,
    },
    // Holmes Engineering CP/M 2.2 for the Model I with the VID-80 board, verified against
    // the DPB that PROBE printed. Double density, 10 sectors of 512 bytes numbered from 0,
    // and no skew (measured from the files). AL0 reserves 4 blocks, twice what the directory
    // needs, because the system spills from track 0 into blocks 2 and 3.
    {
        name: "Holmes Engineering",
        sectorSizes: [512],
        sectorsPerTrack: [10],
        firstSectorNumber: 0,
        skew: 1,
        reservedTrackCounts: [1],
        blockSize: 1024,
        dirEntryCount: 64,
        // AL0 is F0. See "Holmes Engineering CP/M 2.2" in FLOPPY_FORMATS.md.
        reservedBlockCount: 4,
    },
    // LNW Research's CP/M 2.2 for the LNW80 (R. M. Stiles's BIOS, "LNW-II ver 2.80"), measured
    // from the disks, whose BIOS carries the DPB (see FLOPPY_FORMATS.md). Cylinder 0 is single density; the other
    // system tracks and the data tracks have 18 sectors of 256 bytes. There are 3 system tracks on one side and 2
    // cylinders (4 tracks) on two.
    {
        name: "LNW Research",
        sectorSizes: [256],
        sectorsPerTrack: [18],
        firstSectorNumber: 1,
        skew: 5,
        reservedTrackCounts: [3, 4],
        blockSize: 2048,
        dirEntryCount: 64,
        wideDirEntryCount: 128,
    },
    // Digital Research's CP/M Plus for the Model 4, sold by Radio Shack, measured from the
    // disks (see FLOPPY_FORMATS.md). Like Holmes, but with sectors numbered from 1. One system
    // track of 18 sectors of 256 bytes, then 8 sectors of 512 bytes with no skew.
    {
        name: "Digital Research",
        sectorSizes: [512],
        sectorsPerTrack: [8],
        firstSectorNumber: 1,
        skew: 1,
        reservedTrackCounts: [1],
        blockSize: 1024,
        dirEntryCount: 64,
    },
    // The standard 8" single-density format (IBM 3740): 26 sectors of 128 bytes on every
    // track, two system tracks, and skew 6, as on most 8" CP/M disks, the Model II's included.
    {
        name: "Standard 8-inch",
        sectorSizes: [128],
        sectorsPerTrack: [26],
        firstSectorNumber: 1,
        skew: 6,
        reservedTrackCounts: [2],
        blockSize: 1024,
        dirEntryCount: 64,
    },
    // Lifeboat and Aton CP/M for the Model II ("extended density"): 8 sectors of 1024 bytes
    // after the single-density cylinder 0, which with cylinder 1 makes two system tracks.
    // Single-sided disks have 128 entries, and double-sided ones 192.
    {
        name: "Lifeboat or Aton",
        sectorSizes: [1024],
        sectorsPerTrack: [8],
        firstSectorNumber: 1,
        skew: 3,
        reservedTrackCounts: [2],
        blockSize: 2048,
        dirEntryCount: 128,
        doubleSidedDirEntryCount: 192,
    },
    // Pickles & Trout CP/M and Digital Research's CP/M Plus for the Model II: 16 sectors of
    // 512 bytes, interleaved physically, so no skew. Single-sided disks have 128 entries, and
    // double-sided ones 192.
    {
        name: "Pickles & Trout",
        sectorSizes: [512],
        sectorsPerTrack: [16],
        firstSectorNumber: 1,
        skew: 1,
        reservedTrackCounts: [2],
        blockSize: 2048,
        dirEntryCount: 128,
        doubleSidedDirEntryCount: 192,
    },
    // Lobo Systems' CP/M 2.2 and CP/M Plus for the MAX-80, 5¼" single-sided 40-track disks, from the
    // DPBs in Lobo's CP/M Plus BIOS source (XFDC.MAC, "DDSS 40" and "40T SS512"; see FLOPPY_FORMATS.md):
    // 18 sectors of 256 bytes or 10 of 512, numbered from 0 and interleaved physically, three system
    // tracks, 1K blocks and 64 entries. The BIOS's other 5¼" layouts (two sides, 80 tracks) have 2K
    // blocks and 128 entries, and aren't here yet (see FLOPPY_TODO.md).
    {
        name: "Lobo Systems",
        sectorSizes: [256, 512],
        sectorsPerTrack: [18, 10],
        firstSectorNumber: 0,
        skew: 1,
        reservedTrackCounts: [3],
        blockSize: 1024,
        dirEntryCount: 64,
    },
    // CP/M 2.2 for the Genie III (Lowe Electronics), 80 cylinders on two sides, measured (see
    // FLOPPY_FORMATS.md): 18 sectors of 256 bytes numbered from 0 on side 0 and from 18 on side 1, no skew, the sides
    // alternating track by track, three system cylinders (six tracks), 4K blocks and 128 entries.
    {
        name: "Genie III",
        sectorSizes: [256],
        sectorsPerTrack: [18],
        firstSectorNumber: 0,
        sideOneFirstSectorNumber: 18,
        skew: 1,
        reservedTrackCounts: [6],
        blockSize: 4096,
        dirEntryCount: 128,
    },
    // HBN Computeur's CP/M 3 for the Genie ("Le Guepard"), single-sided 80-track disks, measured from
    // their directories (see FLOPPY_FORMATS.md): a single-density track 0, then 18 sectors of 256 bytes
    // numbered from 0, no skew, five system tracks, 2K blocks and 64 entries. Its two-sided layout has 4K
    // blocks and 128 entries, and isn't here, since we don't know how side 1 continues (see FLOPPY_TODO.md).
    {
        name: "Le Guepard",
        sectorSizes: [256],
        sectorsPerTrack: [18],
        firstSectorNumber: 0,
        skew: 1,
        reservedTrackCounts: [5],
        blockSize: 2048,
        dirEntryCount: 64,
    },
    // Montezuma Micro's "Super Data" format for 5¼" double density, measured from the disks
    // (see FLOPPY_FORMATS.md): five sectors of 1024 bytes and one of 512 on every track, since
    // six 1K sectors don't fit, for 5.5K a track. No reserved tracks, so 40 tracks make 220K.
    // Blocks don't start on sector boundaries.
    {
        name: "Montezuma Micro",
        sectorSizes: [1024],
        sectorsPerTrack: [6],
        lastSectorSize: 512,
        firstSectorNumber: 1,
        skew: 2,
        reservedTrackCounts: [0],
        blockSize: 2048,
        dirEntryCount: 128,
    },
    // Other makers' disks that TRS-80 CP/Ms could use. Montezuma has a list of their DPBs and sector orders (DISK.FDF, and
    // the table in INTERCHG.COM), and LNW's and Memory Merchant's programs have some of them too. See "Other makers'
    // disks" in FLOPPY_FORMATS.md. The Osborne 1's single density:
    {
        name: "Osborne",
        sectorSizes: [256],
        sectorsPerTrack: [10],
        firstSectorNumber: 1,
        skew: 2,
        reservedTrackCounts: [3],
        blockSize: 2048,
        dirEntryCount: 64,
        allocationSides: 1,
        biosCylinderCount: 40,
        maxCylinderCount: 40,
    },
    // The Osborne 1's and Executive's double density.
    {
        name: "Osborne",
        sectorSizes: [1024],
        sectorsPerTrack: [5],
        firstSectorNumber: 1,
        skew: 1,
        reservedTrackCounts: [3],
        blockSize: 1024,
        dirEntryCount: 64,
        allocationSides: 1,
        biosCylinderCount: 40,
        maxCylinderCount: 40,
    },
    // Xerox 820-I, single density.
    {
        name: "Xerox",
        sectorSizes: [128],
        sectorsPerTrack: [18],
        firstSectorNumber: 1,
        skew: 5,
        reservedTrackCounts: [3],
        blockSize: 1024,
        dirEntryCount: 32,
        allocationSides: 1,
    },
    // Zenith (Heath) H89, single density.
    {
        name: "Zenith",
        sectorSizes: [256],
        sectorsPerTrack: [10],
        firstSectorNumber: 1,
        skew: 1,
        reservedTrackCounts: [3],
        blockSize: 1024,
        dirEntryCount: 64,
        allocationSides: 1,
    },
    // TeleVideo 802, two sides.
    {
        name: "TeleVideo",
        sectorSizes: [256],
        sectorsPerTrack: [18],
        firstSectorNumber: 1,
        skew: 1,
        reservedTrackCounts: [4],
        blockSize: 2048,
        dirEntryCount: 64,
        extentMask: 0,
        allocationSides: 2,
        biosCylinderCount: 40,
        maxCylinderCount: 40,
    },
    // Zenith H89 and H90, double density. The disks' boot sector has the DPB too.
    {
        name: "Zenith",
        sectorSizes: [256],
        sectorsPerTrack: [16],
        firstSectorNumber: 1,
        skew: 1,
        reservedTrackCounts: [2],
        blockSize: 1024,
        dirEntryCount: 128,
        allocationSides: 1,
        biosCylinderCount: 40,
        maxCylinderCount: 40,
    },
    // Chuck Sites's CBIOS for the TRS-80 ("47k CP/M version 2.2 - DD"), one disk, whose BIOS has the DPB.
    {
        name: "Chuck Sites",
        sectorSizes: [256],
        sectorsPerTrack: [18],
        firstSectorNumber: 0,
        skew: 1,
        reservedTrackCounts: [3],
        blockSize: 2048,
        dirEntryCount: 64,
        allocationSides: 1,
    },
];

/**
 * Decode a name or extension field: 7-bit ASCII (the high bits are attributes), padded with spaces.
 */
function decodeFilenameField(bytes: Uint8Array): string {
    return String.fromCharCode(... Array.from(bytes, b => b & 0x7F)).trimEnd();
}

/**
 * CP/M records sizes only in whole 128-byte records, and a text file ends at its first
 * Ctrl-Z (0x1A), with the rest of the last record as padding: more Ctrl-Zs, or whatever was
 * left in the program's buffer. This finds that end, returning the length to clip the file
 * to, or undefined if the file should keep its whole records.
 *
 * The extension and contents are both consulted, because clipping a binary file at a Ctrl-Z
 * that happens to be in its data would corrupt it. We clip only if all of these hold:
 *
 * 1. The extension isn't a known binary one (see BINARY_EXTENSIONS), and its second
 *    character isn't Q, Z, or Y, which mark squeezed, crunched, and LZH-compressed files
 *    (.DQC, .AZM, .PYT, .ZY).
 * 2. There's a Ctrl-Z. Let z be the index of the first one.
 * 3. The Ctrl-Z is near the end: in the last record, or in the second-to-last record with
 *    only Ctrl-Zs from there to the end of that record. The latter is Digital Research's own
 *    DUMP.ASM, whose Ctrl-Zs fill a record and whose directory counts one more record of stale
 *    data after it. A Ctrl-Z any earlier means a damaged file (one has a repeated block whose
 *    good text comes after an early Ctrl-Z), so we leave those whole. We can't require all
 *    the bytes after z to be Ctrl-Zs: TRANS.HLP has leftover text after its first one.
 * 4. At least 95% of the bytes before z are text (ignoring bit 7). In the regression collection
 *    real text files score 0.998 to 1.000, and WordStar's .DOK files, with bit 7 set on 11%
 *    to 17% of their bytes, pass once it's ignored. Binaries such as DUMP.COM and Lifeboat's
 *    BOOT.COM have a Ctrl-Z in their last record by chance (a random 128-byte record contains
 *    0x1A about 40% of the time), so this test is what keeps them whole. An empty prefix
 *    counts as text, so a file of only Ctrl-Zs clips to zero.
 *
 * @param data the file's whole records, so its length is a multiple of 128.
 * @param extension the file's extension, without the dot.
 * @returns the length to clip to (the index of the first Ctrl-Z), or undefined to keep the
 * whole records.
 */
export function findCpmTextEnd(data: Uint8Array, extension: string): number | undefined {
    // Binary extensions.
    const upperExtension = extension.toUpperCase();
    const isCompressed = upperExtension.length >= 2 && "QZY".includes(upperExtension.charAt(1));
    if (BINARY_EXTENSIONS.has(upperExtension) || isCompressed) {
        return undefined;
    }

    // Find the first Ctrl-Z.
    const z = data.indexOf(CTRL_Z);
    if (z === -1) {
        return undefined;
    }

    // It must be near the end.
    const inLastRecord = z >= data.length - RECORD_SIZE;
    let inPaddedPenultimateRecord = false;
    if (!inLastRecord && z >= data.length - 2*RECORD_SIZE) {
        // The rest of the record must be Ctrl-Zs.
        const recordEnd = data.length - RECORD_SIZE;
        inPaddedPenultimateRecord = data.subarray(z, recordEnd).every(byte => byte === CTRL_Z);
    }
    if (!inLastRecord && !inPaddedPenultimateRecord) {
        return undefined;
    }

    // What's before it must look like text.
    let textCount = 0;
    for (let i = 0; i < z; i++) {
        if (isTextByte(data[i])) {
            textCount += 1;
        }
    }
    if (z > 0 && textCount < z*MIN_TEXT_FRACTION) {
        return undefined;
    }

    return z;
}

/**
 * One directory entry, which holds up to 16K or 32K (or more) of a file: one or more
 * logical extents of 16K each.
 */
export class CpmExtent {
    public readonly user: number;
    public readonly name: string;
    public readonly extension: string;
    public readonly readOnly: boolean;
    public readonly system: boolean;
    public readonly archived: boolean;
    // Logical extent number of this entry's last 16K (from EX and S2).
    public readonly extentNumber: number;
    // Records used in this entry's last logical extent.
    public readonly recordCount: number;
    // Allocation blocks, without the zeros of unused pointers.
    public readonly blocks: number[];
    // The directory slot (from 0) that holds this entry, or -1 if it isn't in a directory.
    public readonly slot: number;

    constructor(user: number, name: string, extension: string, readOnly: boolean, system: boolean,
                archived: boolean, extentNumber: number, recordCount: number, blocks: number[], slot: number) {

        this.user = user;
        this.name = name;
        this.extension = extension;
        this.readOnly = readOnly;
        this.system = system;
        this.archived = archived;
        this.extentNumber = extentNumber;
        this.recordCount = recordCount;
        this.blocks = blocks;
        this.slot = slot;
    }
}

/**
 * Decode one of CP/M 3's date stamps: a day number (1 January 1978 is day 1) in two bytes, then the hour and the
 * minute in BCD. See "CP/M 3 labels and date stamps" in FLOPPY_FORMATS.md.
 *
 * @param bytes the stamp's four bytes.
 * @returns the date in local time, or undefined if the stamp is blank (day 0) or not a time.
 */
export function decodeCpm3Stamp(bytes: Uint8Array): Date | undefined {
    const day = bytes[0] | (bytes[1] << 8);
    const hour = decodeBcd(bytes[2]);
    const minute = decodeBcd(bytes[3]);
    if (day === 0 || hour === undefined || minute === undefined || hour > 23 || minute > 59) {
        return undefined;
    }
    return new Date(1978, 0, day, hour, minute);
}

/**
 * Encode a date as one of CP/M 3's date stamps (see decodeCpm3Stamp()), to the minute.
 *
 * @param date the date, in local time.
 * @returns the four bytes, or undefined if the date is before 1978 or too late for the day number.
 */
export function encodeCpm3Stamp(date: Date): Uint8Array | undefined {
    const days = Math.round((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - Date.UTC(1978, 0, 1))/
        (24*60*60*1000));
    const day = days + 1;
    if (day < 1 || day > 0xFFFF) {
        return undefined;
    }
    const bcd = (value: number): number => (Math.floor(value/10) << 4) | (value % 10);
    return new Uint8Array([day & 0xFF, day >> 8, bcd(date.getHours()), bcd(date.getMinutes())]);
}

/**
 * The 10-byte field of a date stamp entry that belongs to a directory slot: the entry in the last slot of the
 * slot's group of four, if it's a date stamp entry (user 0x21). Its bytes 0-3 are the create or access stamp,
 * 4-7 the update stamp, and 8 the password mode.
 *
 * @param directory the directory's bytes, slot after slot.
 * @param slot a slot that isn't itself the last of its group.
 * @returns a view into the directory, or undefined if the group has no date stamp entry.
 */
export function getCpm3StampField(directory: Uint8Array, slot: number): Uint8Array | undefined {
    const stampsSlot = slot | 3;
    if (slot === stampsSlot || (stampsSlot + 1)*DIR_ENTRY_SIZE > directory.length ||
        directory[stampsSlot*DIR_ENTRY_SIZE] !== STAMPS_USER) {
        return undefined;
    }
    const start = stampsSlot*DIR_ENTRY_SIZE + STAMP_FIELD_OFFSET + (slot & 3)*STAMP_FIELD_SIZE;
    return directory.subarray(start, start + STAMP_FIELD_SIZE);
}

/**
 * Decode a BCD byte, returning undefined if a digit is more than 9.
 */
function decodeBcd(value: number): number | undefined {
    const high = value >> 4;
    const low = value & 0x0F;
    return high > 9 || low > 9 ? undefined : high*10 + low;
}

/**
 * A CP/M 3 directory label (user 0x20): the disk's name, which date stamps the BDOS records, and whether it
 * enforces passwords. See "CP/M 3 labels and date stamps" in FLOPPY_FORMATS.md.
 */
export class CpmLabel {
    // The name and extension, without their padding, such as "TESTDISK" and "".
    public readonly name: string;
    public readonly extension: string;
    // Byte 12: the flags.
    public readonly flags: number;
    // When the label was made and last changed (bytes 24-27 and 28-31), if stamped.
    public readonly created: Date | undefined;
    public readonly updated: Date | undefined;
    // The directory slot (from 0) that holds the label.
    public readonly slot: number;

    constructor(bytes: Uint8Array, slot: number) {
        this.name = decodeFilenameField(bytes.subarray(1, 9));
        this.extension = decodeFilenameField(bytes.subarray(9, 12));
        this.flags = bytes[12];
        this.created = decodeCpm3Stamp(bytes.subarray(24, 28));
        this.updated = decodeCpm3Stamp(bytes.subarray(28, 32));
        this.slot = slot;
    }

    /** Whether CP/M checks files' passwords. */
    public get passwordsEnabled(): boolean {
        return (this.flags & LABEL_PASSWORDS) !== 0;
    }

    /** Whether the BDOS stamps files with the time they were last opened (instead of created). */
    public get accessStamps(): boolean {
        return (this.flags & LABEL_ACCESS_STAMPS) !== 0;
    }

    /** Whether the BDOS stamps files with the time they were created. */
    public get createStamps(): boolean {
        return (this.flags & LABEL_CREATE_STAMPS) !== 0;
    }

    /** Whether the BDOS stamps files with the time they were last written. */
    public get updateStamps(): boolean {
        return (this.flags & LABEL_UPDATE_STAMPS) !== 0;
    }

    /** The name with its extension, such as "TESTDISK" or "WORK.1". */
    public getFullName(): string {
        return this.extension === "" ? this.name : this.name + "." + this.extension;
    }
}

/**
 * What a date stamp entry records for a file, in the field of its first directory entry.
 */
export interface CpmFileStamps {
    // Bytes 0-3: when the file was created, or last opened if the label asks for access stamps instead.
    createOrAccess: Date | undefined;
    // Whether createOrAccess is the last access, as the label says.
    isAccess: boolean;
    // Bytes 4-7: when the file was last written.
    update: Date | undefined;
    // Byte 8: the file's password mode, a copy of its password entry's (0x80 read, 0x40 write, 0x20 delete).
    passwordMode: number;
}

/**
 * Whether an entry whose blocks don't match its record count is one that CP/M itself makes and keeps:
 *
 * - An entry with no records and no blocks. That's what MAKE writes before the first record goes in, and it
 *   stays that way if nothing is written. It owns nothing.
 * - SUBMIT's $$$.SUB with more blocks than its records need. The CCP runs the file's last record and lowers
 *   the record count by one each time, and nothing frees the blocks that it no longer reaches; they stay
 *   allocated until the file is erased. The blocks can't be more than the entry could hold up to its
 *   extent.
 *
 * @param name the entry's file name, without trailing spaces.
 * @param extension the entry's extension, without trailing spaces.
 * @param recordCount the record count of the entry's last logical extent.
 * @param blockCount how many blocks the entry lists.
 * @param expectedBlockCount how many blocks its records need.
 * @param maxBlockCount how many blocks the entry could hold up to its extent number.
 */
function isCpmMadeShape(name: string, extension: string, recordCount: number, blockCount: number,
                        expectedBlockCount: number, maxBlockCount: number): boolean {

    if (recordCount === 0 && blockCount === 0) {
        return true;
    }
    return name === "$$$" && extension === "SUB" && blockCount > expectedBlockCount && blockCount <= maxBlockCount;
}

/**
 * The size in bytes, a whole number of 128-byte records, that a file's extents record.
 * The extents must be in order of extent number.
 */
function computeRecordSize(extents: CpmExtent[]): number {
    const last = extents[extents.length - 1];
    return (last.extentNumber*RECORDS_PER_EXTENT + last.recordCount)*RECORD_SIZE;
}

/**
 * A file, made of one or more directory entries.
 */
export class CpmFile implements FloppyDirEntry {
    public readonly user: number;
    public readonly name: string;
    public readonly extension: string;
    // In order of extent number.
    public readonly extents: CpmExtent[];
    // Size in bytes of the text before the first Ctrl-Z, or undefined if we keep whole records.
    private readonly textSize: number | undefined;
    // CP/M 3's date stamps for the file, or undefined if the directory has no date stamp entries.
    public readonly stamps: CpmFileStamps | undefined;

    /**
     * @param extents the file's directory entries, in order of extent number.
     * @param textSize where to clip the file (see findCpmTextEnd()), or undefined to keep whole records.
     * @param stamps what the date stamp entry records for the file's first entry, if the directory has them.
     */
    constructor(extents: CpmExtent[], textSize: number | undefined, stamps?: CpmFileStamps | undefined) {
        const first = extents[0];
        this.user = first.user;
        this.name = first.name;
        this.extension = first.extension;
        this.extents = extents;
        this.textSize = textSize;
        this.stamps = stamps;
    }

    public getFilename(extensionSeparator: string): string {
        return this.extension === "" ? this.name : this.name + extensionSeparator + this.extension;
    }

    /**
     * The size in bytes that the directory records, which is a whole number of 128-byte
     * records. Text files end with a Ctrl-Z (0x1A) in the last record, so this is more than
     * their size as reported by getSize(), but it's how much of the disk the file owns.
     */
    public getRecordSize(): number {
        return computeRecordSize(this.extents);
    }

    /**
     * The size in bytes. For a file that looks like text this ends at the first Ctrl-Z (see
     * findCpmTextEnd()), and otherwise it's the whole records, as in getRecordSize().
     */
    public getSize(): number {
        return this.textSize ?? this.getRecordSize();
    }

    /**
     * When the file was last written, or else created, from CP/M 3's date stamps. CP/M 2.2 records no dates,
     * and neither does CP/M 3 on a disk without date stamp entries (INITDIR makes them) or a label that turns
     * them on.
     */
    public getDate(): Date | undefined {
        const stamps = this.stamps;
        if (stamps === undefined) {
            return undefined;
        }
        return stamps.update ?? (stamps.isAccess ? undefined : stamps.createOrAccess);
    }

    /**
     * CP/M 3's date stamps are local wall-clock times to the minute.
     */
    public getDatePrecision(): DatePrecision {
        return DatePrecision.MINUTE;
    }

    /**
     * When the file was created, from CP/M 3's date stamps, if they record it.
     */
    public getCreateDate(): Date | undefined {
        return this.stamps === undefined || this.stamps.isAccess ? undefined : this.stamps.createOrAccess;
    }

    /**
     * When the file was last opened, from CP/M 3's date stamps, if they record it.
     */
    public getAccessDate(): Date | undefined {
        return this.stamps !== undefined && this.stamps.isAccess ? this.stamps.createOrAccess : undefined;
    }

    /**
     * When the file was last written, from CP/M 3's date stamps, if they record it.
     */
    public getUpdateDate(): Date | undefined {
        return this.stamps?.update;
    }

    /**
     * Whether the file has the SYS attribute.
     */
    public isSystemFile(): boolean {
        return this.extents[0].system;
    }

    /**
     * Whether the file has the SYS attribute, which hides it from DIR.
     */
    public isHidden(): boolean {
        return this.isSystemFile();
    }

    /**
     * Whether the file has the R/O attribute.
     */
    public isReadOnly(): boolean {
        return this.extents[0].readOnly;
    }

    /**
     * The attributes, such as "R/O SYS", or an empty string if there are none.
     */
    public getAttributesString(): string {
        const first = this.extents[0];
        const parts: string[] = [];
        if (first.readOnly) {
            parts.push("R/O");
        }
        if (first.system) {
            parts.push("SYS");
        }
        if (first.archived) {
            parts.push("ARC");
        }
        return parts.join(" ");
    }

    /**
     * All the file's allocation blocks, in order.
     */
    public getBlocks(): number[] {
        return this.extents.flatMap(extent => extent.blocks);
    }
}

/**
 * How well a candidate layout explains the disk.
 */
export interface CpmEvaluation {
    // Directory entries that are consistent files.
    goodEntryCount: number;
    // Directory entries that can't be files under this layout.
    badEntryCount: number;
    // Blocks claimed more than once.
    duplicateBlockCount: number;
    // File sectors that aren't on the disk.
    missingSectorCount: number;
    // Higher is better; negative means "not this layout".
    score: number;
}

/**
 * Where a 128-byte record of a data track is: the number of its sector and its byte offset
 * within the sector.
 */
interface CpmRecordLocation {
    sectorNumber: number;
    offset: number;
}

/**
 * Which layout a CP/M disk was read with, without the file system that the layout gave. A session keeps this to
 * decode the disk the same way again after a change, an undo, or a redo, without searching.
 */
export interface CpmLayout {
    // The geometry of the whole disk.
    readonly geometry: FloppyDiskGeometry;
    readonly format: CpmFormat;
    readonly allocationSides: number;
    readonly reservedTrackCount: number;
    readonly cylinderCount: number;
}

/**
 * A CP/M diskette, as one candidate layout.
 */
export class Cpm implements FloppyFileSystem<CpmFile> {
    // What the file system lives on: a floppy, or an overlay laid over one.
    public readonly disk: DiskVolume;
    public readonly geometry: FloppyDiskGeometry;
    public readonly format: CpmFormat;
    // Sides the file system uses, which may be fewer than the image has.
    public readonly allocationSides: number;
    public readonly reservedTrackCount: number;
    // Cylinders the file system assumes the disk has, which may be more than the image holds
    // if the image is truncated. Sectors past the end of the image read as missing.
    public readonly cylinderCount: number;
    public readonly sectorsPerTrack: number;
    // Size of the physical sectors, which for formats with a shorter last sector is the size of the others.
    public readonly sectorSize: number;
    // Number of 128-byte records on each data track.
    public readonly recordsPerTrack: number;
    // Number of 128-byte records in an allocation block.
    public readonly recordsPerBlock: number;
    // Physical sector index (from 0) of each logical sector on a track.
    public readonly skewTable: number[];
    // Where each record on a data track is, in logical order.
    private readonly recordLocations: CpmRecordLocation[];
    // Total blocks, including the directory's (DSM + 1).
    public readonly blockCount: number;
    // Whether directory entries hold 16-bit block numbers (8 of them) instead of 8-bit (16).
    public readonly wideBlockPointers: boolean;
    // Mask of the extent number bits that count logical extents within one entry (EXM).
    public readonly extentMask: number;
    // The number of directory entries: the format's for the sides that the file system uses and the size of its
    // block numbers.
    public readonly dirEntryCount: number;
    public readonly dirBlockCount: number;
    // The first block that files can use: the format's reserved blocks, or else the directory's.
    public readonly firstDataBlock: number;
    public readonly nameAndVersion: string;
    // Files, from all users, in directory order.
    private readonly files: CpmFile[];
    // CP/M 3's directory label, or undefined if the disk has none.
    public readonly label: CpmLabel | undefined;
    // Whether the directory has CP/M 3 date stamp entries (INITDIR's), one in every fourth slot. Files' stamps are
    // read only if there's a label too.
    public readonly hasDateStamps: boolean;
    public readonly evaluation: CpmEvaluation;
    // Whether the boot sector has this very layout's parameter block, where the format's FORMAT leaves it.
    public readonly provenByBootSector: boolean;
    // What countUnwrittenFileRecords() found, once it has looked.
    private unwrittenFileRecordCount: number | undefined;
    // Whether files keep their whole 128-byte records, instead of ending text files at their Ctrl-Z.
    public readonly wholeRecords: boolean;

    /**
     * @param disk what the file system lives on.
     * @param geometry the geometry of the whole disk, which an overlay doesn't have of its own and
     * which writes never change.
     * @param cylinderCount the cylinders to assume the disk has, which is the geometry's unless the
     * image is truncated.
     */
    constructor(disk: DiskVolume, geometry: FloppyDiskGeometry, format: CpmFormat, allocationSides: number,
                reservedTrackCount: number, cylinderCount: number, wholeRecords: boolean) {

        this.disk = disk;
        this.wholeRecords = wholeRecords;
        this.geometry = geometry;
        this.format = format;
        this.allocationSides = allocationSides;
        this.reservedTrackCount = reservedTrackCount;
        this.cylinderCount = cylinderCount;
        this.sectorsPerTrack = this.geometry.modalDataSectorSpan;
        this.sectorSize = this.geometry.modalDataSectorSize;
        this.skewTable = makeSkewTable(this.sectorsPerTrack, format.skew);

        // The sectors of a track in logical order, and from them where each record is. Blocks
        // needn't start on sector boundaries, so the BIOS addresses records.
        this.recordLocations = [];
        for (let logical = 0; logical < this.sectorsPerTrack; logical++) {
            const physical = this.skewTable[logical];
            const isLast = physical === this.sectorsPerTrack - 1;
            const size = isLast && format.lastSectorSize !== undefined ? format.lastSectorSize : this.sectorSize;
            const sectorNumber = format.firstSectorNumber + physical;
            for (let offset = 0; offset + RECORD_SIZE <= size; offset += RECORD_SIZE) {
                this.recordLocations.push({sectorNumber, offset});
            }
        }
        this.recordsPerTrack = this.recordLocations.length;
        this.recordsPerBlock = format.blockSize/RECORD_SIZE;

        const dataTrackCount = cylinderCount*allocationSides - reservedTrackCount;
        this.blockCount = Math.floor(dataTrackCount*this.recordsPerTrack*RECORD_SIZE/format.blockSize);
        this.wideBlockPointers = this.blockCount > 256;
        this.extentMask = format.extentMask ?? format.blockSize/(this.wideBlockPointers ? 2048 : 1024) - 1;
        this.dirEntryCount = (this.wideBlockPointers ? format.wideDirEntryCount : undefined) ??
            (allocationSides === 2 ? format.doubleSidedDirEntryCount : undefined) ??
            format.dirEntryCount;
        this.dirBlockCount = Math.ceil(this.dirEntryCount*DIR_ENTRY_SIZE/format.blockSize);
        this.firstDataBlock = format.reservedBlockCount ?? this.dirBlockCount;
        this.nameAndVersion = this.findBanner() ?? format.name + " CP/M";
        this.provenByBootSector = this.hasBootSectorDpb();

        const {files, evaluation, label, hasDateStamps} = this.readDirectory();
        this.files = files;
        this.evaluation = evaluation;
        this.label = label;
        this.hasDateStamps = hasDateStamps;
    }

    /**
     * Search the reserved tracks for a banner in CPM_BANNERS, returning the name and version it
     * gives, or undefined if there isn't one.
     */
    private findBanner(): string | undefined {
        return findDosBanner(CPM_BANNERS, [bytesToText(this.readReservedTracks())]);
    }

    /**
     * Whether the reserved tracks hold a CP/M system, so that the disk can boot: a banner in CPM_BANNERS, or the
     * copyright that Digital Research put in every CCP and CP/M 3 loader. A data disk has filler there, or no reserved
     * tracks, though its boot sector may still hold the loader that FORMAT wrote.
     */
    public hasSystem(): boolean {
        const text = bytesToText(this.readReservedTracks());
        return findDosBanner(CPM_BANNERS, [text]) !== undefined || /digital research/i.test(text);
    }

    /**
     * Whether the boot sector has this layout's disk parameter block at the format's bootSectorDpbOffset.
     */
    private hasBootSectorDpb(): boolean {
        const offset = this.format.bootSectorDpbOffset;
        if (offset === undefined) {
            return false;
        }
        const sector = this.disk.readSector(SectorPosition.make(0, 0, this.format.firstSectorNumber));
        return sector !== undefined && !sector.crcError &&
            this.getDpbBytes().every((byte, i) => sector.data[offset + i] === byte);
    }

    /**
     * This file system's layout, as a small object that doesn't keep the disk or the files alive.
     */
    public getLayout(): CpmLayout {
        return {
            geometry: this.geometry,
            format: this.format,
            allocationSides: this.allocationSides,
            reservedTrackCount: this.reservedTrackCount,
            cylinderCount: this.cylinderCount,
        };
    }

    /**
     * The bytes of the reserved tracks' cylinders, on every side of the image, in cylinder, side, and sector order.
     * Missing sectors are skipped.
     */
    public readReservedTracks(): Uint8Array {
        const reservedCylinderCount = this.format.sideZeroFirst === true ? this.reservedTrackCount :
            Math.ceil(this.reservedTrackCount/this.allocationSides);
        const positions = this.geometry.sectorInfos
            .map(sectorInfo => sectorInfo.sectorPosition)
            .filter(position => position.trackPosition.cylinderNumber < reservedCylinderCount)
            .sort((a, b) => a.trackPosition.cylinderNumber - b.trackPosition.cylinderNumber ||
                a.trackPosition.side - b.trackPosition.side || a.sectorNumber - b.sectorNumber);
        const parts: Uint8Array[] = [];
        for (const position of positions) {
            const data = this.disk.readSector(position)?.data;
            if (data !== undefined) {
                parts.push(data);
            }
        }
        const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
        let offset = 0;
        for (const part of parts) {
            result.set(part, offset);
            offset += part.length;
        }
        return result;
    }

    /**
     * The 15-byte disk parameter block (SPT, BSH, BLM, EXM, DSM, DRM, AL0, AL1, CKS, OFF) that a BIOS would
     * carry for this layout, with the checksum vector of a removable disk.
     */
    public getDpbBytes(): Uint8Array {
        const allocation = (0xFFFF << (16 - this.firstDataBlock)) & 0xFFFF;
        const dsm = this.blockCount - 1;
        const drm = this.dirEntryCount - 1;
        const cks = this.dirEntryCount/4;
        return new Uint8Array([
            this.recordsPerTrack & 0xFF, this.recordsPerTrack >> 8,
            Math.log2(this.recordsPerBlock), this.recordsPerBlock - 1, this.extentMask,
            dsm & 0xFF, dsm >> 8,
            drm & 0xFF, drm >> 8,
            allocation >> 8, allocation & 0xFF,
            cks & 0xFF, cks >> 8,
            this.reservedTrackCount & 0xFF, this.reservedTrackCount >> 8,
        ]);
    }

    /**
     * The number of 128-byte records inside files (up to each file's record count) that are all 0xE5, the fill
     * that FORMAT leaves in a sector that was never written. Read with the wrong skew, a file takes in sectors
     * that it never wrote, so this is high for a wrong reading and usually 0 for the right one. Records on
     * missing sectors don't count.
     */
    public countUnwrittenFileRecords(): number {
        if (this.unwrittenFileRecordCount !== undefined) {
            return this.unwrittenFileRecordCount;
        }
        let count = 0;
        for (const file of this.files) {
            const data = this.readRecords(this.fileRecords(file.getBlocks(), file.getRecordSize()), undefined);
            for (let offset = 0; offset < data.length; offset += RECORD_SIZE) {
                if (data.subarray(offset, offset + RECORD_SIZE).every(byte => byte === 0xE5)) {
                    count += 1;
                }
            }
        }
        this.unwrittenFileRecordCount = count;
        return count;
    }

    /**
     * Whether another decoding has the same layout as this one: the same format (the same object, not
     * just an equal one), sides, reserved tracks, and cylinder count.
     */
    public sameLayout(other: Cpm): boolean {
        return this.format === other.format &&
            this.allocationSides === other.allocationSides &&
            this.reservedTrackCount === other.reservedTrackCount &&
            this.cylinderCount === other.cylinderCount;
    }

    /**
     * Short description of this layout, for debugging.
     */
    public summary(): string {
        const sideOrder = this.format.sideZeroFirst === true ? ", side 0 first" : "";
        return `${this.format.name}, ${this.allocationSides} side(s)${sideOrder}, ` +
            `${this.reservedTrackCount} reserved track(s)`;
    }

    /**
     * Whether the disk itself says that it has this layout, and has files. The score doesn't matter then: the image of
     * one side of a two-sided disk lacks part of the directory, whose missing slots count as bad entries.
     */
    public isProven(): boolean {
        return this.provenByBootSector && this.evaluation.goodEntryCount > 0;
    }

    /**
     * Compare two candidate layouts, with the best one first when sorting.
     */
    public compareTo(other: Cpm): number {
        const a = this.evaluation;
        const b = other.evaluation;
        // A disk that carries its own parameter block doesn't leave anything to guess.
        const aIsProven = this.isProven();
        const bIsProven = other.isProven();
        if (aIsProven !== bIsProven) {
            return aIsProven ? -1 : 1;
        }
        if (a.score !== b.score) {
            return b.score - a.score;
        }
        // On a double-sided image of a single-sided disk, using side 1 loses sectors.
        if (a.missingSectorCount !== b.missingSectorCount) {
            return a.missingSectorCount - b.missingSectorCount;
        }
        // Two readings can agree on the whole directory and still put the files in different sectors, when they differ
        // in the skew or in the order of the sides. The wrong one takes in sectors that nothing ever wrote.
        const unwrittenDifference = this.countUnwrittenFileRecords() - other.countUnwrittenFileRecords();
        if (unwrittenDifference !== 0) {
            return unwrittenDifference;
        }
        // An 80-cylinder disk whose files are all one block on side 0 reads the same as one-sided and as side 0 first,
        // and one-sided is the likelier.
        const aIsSideZeroFirst = this.format.sideZeroFirst === true;
        const bIsSideZeroFirst = other.format.sideZeroFirst === true;
        if (aIsSideZeroFirst !== bIsSideZeroFirst) {
            return aIsSideZeroFirst ? 1 : -1;
        }
        // A BIOS that always uses the same number of cylinders (Lifeboat's 35) wrote a disk of that size, even if it
        // was imaged on a bigger drive, so when that reading is as good, believe it. A truncated image is left to the
        // rule below: its missing cylinders can't be written.
        const aIsBiosSize = this.cylinderCount === this.format.biosCylinderCount &&
            this.cylinderCount < this.geometry.cylinderCount;
        const bIsBiosSize = other.cylinderCount === other.format.biosCylinderCount &&
            other.cylinderCount < other.geometry.cylinderCount;
        if (this.format === other.format && aIsBiosSize !== bIsBiosSize) {
            return aIsBiosSize ? -1 : 1;
        }
        // A truncated image can be read as any bigger drive size, and the readings often
        // agree on every file. Believe the image's own size when they do.
        const aIsImageSize = this.cylinderCount === this.geometry.cylinderCount;
        const bIsImageSize = other.cylinderCount === other.geometry.cylinderCount;
        if (aIsImageSize !== bIsImageSize) {
            return aIsImageSize ? -1 : 1;
        }
        // Small double-sided disks read the same directory either way, and their files
        // may all fit within blocks that both readings find. Unlike TRSDOS, CP/M has no
        // allocation map to tell us, so believe the image.
        return Math.abs(this.allocationSides - this.geometry.sideCount) -
            Math.abs(other.allocationSides - other.geometry.sideCount);
    }

    /**
     * Where a record of the data area is, which starts after the reserved tracks and is counted
     * in 128-byte records.
     */
    public getRecordLocation(record: number): {position: SectorPosition, offset: number} {
        const track = this.reservedTrackCount + Math.floor(record/this.recordsPerTrack);
        const location = this.recordLocations[record % this.recordsPerTrack];
        const sideZeroFirst = this.format.sideZeroFirst === true;
        const side = sideZeroFirst ? Math.floor(track/this.cylinderCount) : track % this.allocationSides;
        const cylinder = sideZeroFirst ? track % this.cylinderCount : Math.floor(track/this.allocationSides);
        const sideOneOffset = side === 1 && this.format.sideOneFirstSectorNumber !== undefined ?
            this.format.sideOneFirstSectorNumber - this.format.firstSectorNumber : 0;
        const position = SectorPosition.make(cylinder, side, location.sectorNumber + sideOneOffset);
        return {position, offset: location.offset};
    }

    /**
     * The records of an allocation block, as indices into the data area.
     */
    public getBlockRecords(block: number): number[] {
        const records: number[] = [];
        for (let i = 0; i < this.recordsPerBlock; i++) {
            records.push(block*this.recordsPerBlock + i);
        }
        return records;
    }

    /**
     * The first recordSize bytes' worth of records of the blocks, which may stop partway
     * through the last block.
     */
    private fileRecords(blocks: number[], recordSize: number): number[] {
        return blocks
            .flatMap(block => this.getBlockRecords(block))
            .slice(0, Math.ceil(recordSize/RECORD_SIZE));
    }

    /**
     * Read records, zero-filling those whose sectors can't be read. Each sector is read once.
     *
     * @param records the records to read, as indices into the data area.
     * @param damage where to record sectors that are missing or have CRC errors (once each, in
     * the order they're first needed), or undefined to ignore them.
     */
    private readRecords(records: number[], damage: FileDamage | undefined): Uint8Array {
        const result = new Uint8Array(records.length*RECORD_SIZE);
        // Data of each sector read, or undefined if it's missing.
        const sectors = new Map<string, Uint8Array | undefined>();
        for (let i = 0; i < records.length; i++) {
            const {position, offset} = this.getRecordLocation(records[i]);
            const key = position.key();
            if (!sectors.has(key)) {
                const sector = this.disk.readSector(position);
                if (sector === undefined) {
                    damage?.missingSectors.push(position);
                    sectors.set(key, undefined);
                } else {
                    if (sector.crcError) {
                        damage?.crcErrorSectors.push(position);
                    }
                    sectors.set(key, sector.data);
                }
            }
            const data = sectors.get(key);
            if (data !== undefined) {
                result.set(data.subarray(offset, offset + RECORD_SIZE), i*RECORD_SIZE);
            }
        }
        return result;
    }

    /**
     * Decode a directory entry, returning undefined if it's not a file (unused, or a CP/M 3
     * label, date stamp, or password), and a string if it can't be valid under this layout.
     *
     * @param bytes the entry's 32 bytes.
     * @param slot the entry's directory slot, which the extent records.
     */
    private decodeDirEntry(bytes: Uint8Array, slot: number): CpmExtent | undefined | string {
        const user = bytes[0];
        if (user === UNUSED_USER || (user > MAX_FILE_USER && user <= MAX_OTHER_USER)) {
            return undefined;
        }
        if (user > MAX_FILE_USER) {
            return `bad user number ${user}`;
        }

        // Name and extension.
        for (let i = 1; i < 12; i++) {
            const ch = bytes[i] & 0x7F;
            if (ch < 0x20 || ch === 0x7F || BAD_FILENAME_CHARACTERS.includes(String.fromCharCode(ch))) {
                return `bad filename character 0x${ch.toString(16)}`;
            }
        }
        const name = decodeFilenameField(bytes.subarray(1, 9));
        const extension = decodeFilenameField(bytes.subarray(9, 12));
        // A program run without a file name (most likely ASM or LOAD, by the extensions found) makes its
        // output file from a blank name, so a blank name is a file CP/M made, as long as it's the empty file
        // that the program left: extent 0, no records and no blocks. CP/M Plus's DIR lists it and
        // "ERA ????????.PRN" erases it.
        const blankEmptyFile = name === "" && extension !== "" && bytes[12] === 0 && bytes[14] === 0 &&
            bytes[15] === 0 && bytes.subarray(16, DIR_ENTRY_SIZE).every(b => b === 0);
        if ((name === "" && !blankEmptyFile) || name.startsWith(" ")) {
            return "bad filename";
        }

        // Extent number, low 5 bits in EX and the rest in S2.
        const ex = bytes[12];
        const s2 = bytes[14];
        const recordCount = bytes[15];
        if (ex > 0x1F || s2 > 0x3F) {
            return "bad extent number";
        }
        if (recordCount > RECORDS_PER_EXTENT) {
            return "bad record count";
        }
        const extentNumber = (s2 << 5) | ex;

        // Allocation blocks. Pointers are filled from the front.
        const blocks: number[] = [];
        const pointerSize = this.wideBlockPointers ? 2 : 1;
        let sawEnd = false;
        for (let i = 16; i < DIR_ENTRY_SIZE; i += pointerSize) {
            const block = this.wideBlockPointers ? bytes[i] | (bytes[i + 1] << 8) : bytes[i];
            if (block === 0) {
                sawEnd = true;
            } else if (sawEnd) {
                return "gap in block list";
            } else if (block < this.firstDataBlock || block >= this.blockCount) {
                return `block ${block} out of range`;
            } else {
                blocks.push(block);
            }
        }

        // The blocks must hold exactly the records that the entry says it has: all of
        // its earlier logical extents, and recordCount of its last.
        const recordsInEntry = (extentNumber & this.extentMask)*RECORDS_PER_EXTENT + recordCount;
        const expectedBlockCount = Math.ceil(recordsInEntry*RECORD_SIZE/this.format.blockSize);
        const maxBlockCount = Math.ceil(((extentNumber & this.extentMask) + 1)*RECORDS_PER_EXTENT*RECORD_SIZE/
            this.format.blockSize);
        const cpmMadeShape = isCpmMadeShape(name, extension, recordCount, blocks.length, expectedBlockCount,
            maxBlockCount);
        if (blocks.length !== expectedBlockCount && !cpmMadeShape) {
            return `has ${blocks.length} blocks for ${recordsInEntry} records`;
        }

        // Attributes are in the high bits of the extension.
        const readOnly = (bytes[9] & 0x80) !== 0;
        const system = (bytes[10] & 0x80) !== 0;
        const archived = (bytes[11] & 0x80) !== 0;

        return new CpmExtent(user, name, extension, readOnly, system, archived,
            extentNumber, recordCount, blocks, slot);
    }

    /**
     * Where to clip a file with these extents (in order) to end its text, or undefined to
     * keep its whole records. This reads the file without recording damage, because it runs for
     * every candidate layout and most of them are wrong.
     */
    private findFileTextEnd(extents: CpmExtent[]): number | undefined {
        if (this.wholeRecords) {
            return undefined;
        }
        const recordSize = computeRecordSize(extents);
        const blocks = extents.flatMap(extent => extent.blocks);
        const data = this.readRecords(this.fileRecords(blocks, recordSize), undefined);
        return findCpmTextEnd(data.subarray(0, recordSize), extents[0].extension);
    }

    /**
     * The records that hold the directory, which fills the first blocks.
     */
    private getDirRecords(): number[] {
        const dirRecords: number[] = [];
        for (let block = 0; block < this.dirBlockCount; block++) {
            dirRecords.push(... this.getBlockRecords(block));
        }
        return dirRecords;
    }

    /**
     * The raw bytes of the directory, dirEntryCount*32 of them, in slot order. Sectors that can't be
     * read give zeros, and no damage is recorded.
     */
    public readDirectoryBytes(): Uint8Array {
        return this.readRecords(this.getDirRecords(), undefined).subarray(0, this.dirEntryCount*DIR_ENTRY_SIZE);
    }

    /**
     * Where a directory slot's 32 bytes are: its sector, and the offset of its first byte in the
     * sector. A slot never straddles two sectors, since sectors are whole numbers of 128-byte records.
     *
     * @param slot the slot number, 0 to dirEntryCount - 1.
     */
    public getDirSlotLocation(slot: number): {position: SectorPosition, offset: number} {
        if (!Number.isInteger(slot) || slot < 0 || slot >= this.dirEntryCount) {
            throw new Error(`Directory slot ${slot} out of range`);
        }
        const byteOffset = slot*DIR_ENTRY_SIZE;
        const {position, offset} = this.getRecordLocation(Math.floor(byteOffset/RECORD_SIZE));
        return {position, offset: offset + byteOffset % RECORD_SIZE};
    }

    /**
     * Whether every sector that holds the directory is present and has no CRC error.
     */
    public dirSectorsReadable(): boolean {
        const recordCount = Math.ceil(this.dirEntryCount*DIR_ENTRY_SIZE/RECORD_SIZE);
        const checked = new Set<string>();
        for (let record = 0; record < recordCount; record++) {
            const {position} = this.getRecordLocation(record);
            const key = position.key();
            if (!checked.has(key)) {
                checked.add(key);
                const sector = this.disk.readSector(position);
                if (sector === undefined || sector.crcError) {
                    return false;
                }
            }
        }
        return true;
    }

    /**
     * Whether files written to the disk get dates: the directory has CP/M 3 date stamp entries, and the label turns
     * on create, access, or update stamps.
     */
    public get recordsDates(): boolean {
        const label = this.label;
        return this.hasDateStamps && label !== undefined &&
            (label.createStamps || label.accessStamps || label.updateStamps);
    }

    /**
     * Whether the directory is blank: every sector that holds it is readable, and every slot's user byte is
     * 0xE5 (unused). That's how FORMAT leaves a disk, and how it looks after every file is erased, which keeps
     * the rest of each slot's old entry. See "Montezuma Micro CP/M 2.2" in FLOPPY_FORMATS.md.
     */
    public isDirectoryBlank(): boolean {
        const readable = this.dirSectorsReadable();
        if (!readable) {
            return false;
        }
        const dir = this.readDirectoryBytes();
        for (let i = 0; i < this.dirEntryCount; i++) {
            if (dir[i*DIR_ENTRY_SIZE] !== UNUSED_USER) {
                return false;
            }
        }
        return true;
    }

    /**
     * Read the directory, group its entries into files, and evaluate how well this layout fits.
     */
    private readDirectory(): { files: CpmFile[], evaluation: CpmEvaluation, label: CpmLabel | undefined,
        hasDateStamps: boolean } {

        const dir = this.readDirectoryBytes();

        // CP/M 3's label, which says what the date stamps mean.
        let label: CpmLabel | undefined;
        let hasDateStamps = false;
        for (let i = 0; i < this.dirEntryCount; i++) {
            const user = dir[i*DIR_ENTRY_SIZE];
            if (user === LABEL_USER && label === undefined) {
                label = new CpmLabel(dir.subarray(i*DIR_ENTRY_SIZE, (i + 1)*DIR_ENTRY_SIZE), i);
            } else if (user === STAMPS_USER && i % 4 === 3) {
                hasDateStamps = true;
            }
        }

        let goodEntryCount = 0;
        let badEntryCount = 0;
        const extentsByFile = new Map<string, CpmExtent[]>();
        for (let i = 0; i < this.dirEntryCount; i++) {
            const extent = this.decodeDirEntry(dir.subarray(i*DIR_ENTRY_SIZE, (i + 1)*DIR_ENTRY_SIZE), i);
            if (typeof extent === "string") {
                badEntryCount += 1;
            } else if (extent !== undefined) {
                goodEntryCount += 1;
                // Users have separate name spaces.
                const key = `${extent.user}:${extent.name}.${extent.extension}`;
                let extents = extentsByFile.get(key);
                if (extents === undefined) {
                    extents = [];
                    extentsByFile.set(key, extents);
                }
                extents.push(extent);
            }
        }

        const files = Array.from(extentsByFile.values(), extents => {
            // An empty entry (see isCpmMadeShape()) beside a full one of the same extent number goes first, so
            // that the file's size comes from the full one.
            extents.sort((a, b) => a.extentNumber - b.extentNumber || a.blocks.length - b.blocks.length ||
                a.recordCount - b.recordCount);
            // CP/M 3 stamps only on a disk with a label, which says what the fields hold. Other systems' stamps
            // (Z-System's on a CP/M 2.2 disk) use the same entries for other fields.
            const field = label === undefined ? undefined : getCpm3StampField(dir, extents[0].slot);
            const stamps: CpmFileStamps | undefined = field === undefined ? undefined : {
                createOrAccess: decodeCpm3Stamp(field.subarray(0, 4)),
                isAccess: label?.accessStamps ?? false,
                update: decodeCpm3Stamp(field.subarray(4, 8)),
                passwordMode: field[8],
            };
            return new CpmFile(extents, this.findFileTextEnd(extents), stamps);
        });

        // Look for blocks claimed more than once, and file sectors that aren't on the disk.
        const usedBlocks = new Set<number>();
        let duplicateBlockCount = 0;
        let missingSectorCount = 0;
        for (const file of files) {
            for (const block of file.getBlocks()) {
                if (usedBlocks.has(block)) {
                    duplicateBlockCount += 1;
                }
                usedBlocks.add(block);
            }
            for (const position of this.getFileSectorPositions(file)) {
                if (!this.disk.hasSectorData(position)) {
                    missingSectorCount += 1;
                }
            }
        }

        // A blank directory doesn't count: freshly formatted disks of other operating
        // systems are filled with 0xE5 too.
        const score = goodEntryCount === 0 ? -1 : goodEntryCount - 2*badEntryCount - duplicateBlockCount;

        return {
            files,
            evaluation: {goodEntryCount, badEntryCount, duplicateBlockCount, missingSectorCount, score},
            label,
            hasDateStamps,
        };
    }

    public getDirEntries(includeSystemFiles: boolean): CpmFile[] {
        return this.files.filter(file => includeSystemFiles || !file.isSystemFile());
    }

    /**
     * Positions of the sectors that hold the file's whole records, which may stop partway
     * through its last block, in order of first use and without repeats. Blocks needn't
     * start on sector boundaries, so a sector can hold parts of several files, or of
     * several of one file's blocks. This doesn't depend on whether text files are clipped.
     */
    public getFileSectorPositions(file: CpmFile): SectorPosition[] {
        const positions: SectorPosition[] = [];
        const seen = new Set<string>();
        for (const record of this.fileRecords(file.getBlocks(), file.getRecordSize())) {
            const {position} = this.getRecordLocation(record);
            const key = position.key();
            if (!seen.has(key)) {
                seen.add(key);
                positions.push(position);
            }
        }
        return positions;
    }

    /**
     * The contents of the file, clipped at its Ctrl-Z if it looks like text, unless this
     * layout was decoded with whole records.
     */
    public readFile(file: CpmFile): Uint8Array {
        return this.readFileWithDamage(file).binary;
    }

    /**
     * The contents of the file, as with readFile(), and the sectors that were missing or had CRC errors.
     *
     * @param wholeRecords keep the file's whole records, however this layout was decoded.
     */
    public readFileWithDamage(file: CpmFile, wholeRecords = false): FloppyFileContents {
        const damage = new FileDamage();
        const records = this.fileRecords(file.getBlocks(), file.getRecordSize());
        const size = wholeRecords ? file.getRecordSize() : file.getSize();
        const binary = this.readRecords(records, damage).subarray(0, size);
        return {binary, damage};
    }
}

/**
 * The numbers of cylinders to try a format with, on an image that has the given number.
 */
function cylinderCountsToTry(format: CpmFormat, imageCylinderCount: number): number[] {
    if (format.imageCylinderCount !== undefined) {
        return format.imageCylinderCount === imageCylinderCount ? [imageCylinderCount] : [];
    }

    // The image's own size, then each bigger drive size, in case the image is truncated. Trying a size that the format
    // doesn't come in would cast doubt on the right one, since the two can read the same directory when every file is
    // a single block.
    const maxCylinderCount = format.maxCylinderCount ?? Infinity;
    const cylinderCounts = [imageCylinderCount,
        ... NOMINAL_CYLINDER_COUNTS.filter(count => count > imageCylinderCount && count <= maxCylinderCount)];

    // A BIOS with a fixed size may have written a disk that was imaged on a bigger drive.
    const biosCylinderCount = format.biosCylinderCount;
    if (biosCylinderCount !== undefined && biosCylinderCount < imageCylinderCount) {
        cylinderCounts.push(biosCylinderCount);
    }
    return cylinderCounts;
}

/**
 * Generate every layout to try on this disk. See decodeCpm() for wholeRecords.
 */
function generateCpmCandidates(disk: DiskVolume, geometry: FloppyDiskGeometry, wholeRecords: boolean): Cpm[] {
    const candidates: Cpm[] = [];

    for (const format of CPM_FORMATS) {
        if (!format.sectorSizes.includes(geometry.modalDataSectorSize) ||
            !format.sectorsPerTrack.includes(geometry.modalDataSectorSpan)) {
            continue;
        }

        // As with TRSDOS, the file system's sides are the DOS's, not the image's, so try
        // both: a double-sided disk may have been imaged single-sided. Read with two
        // sides, its side-1 sectors are reported missing instead of read from the wrong
        // cylinder.
        const cylinderCounts = cylinderCountsToTry(format, geometry.cylinderCount);
        const allocationSideCounts = format.allocationSides === undefined ? [1, 2] :
            format.allocationSides <= geometry.sideCount ? [format.allocationSides] : [];
        for (const allocationSides of allocationSideCounts) {
            for (const reservedTrackCount of format.reservedTrackCounts) {
                for (const cylinderCount of cylinderCounts) {
                    const candidate = new Cpm(disk, geometry, format, allocationSides, reservedTrackCount,
                        cylinderCount, wholeRecords);
                    if (format.bootSectorDpbOffset === undefined || candidate.provenByBootSector) {
                        candidates.push(candidate);
                    }
                }
            }
        }
    }

    return candidates;
}

/**
 * Every layout that we try on the disk, best first, whether or not it reads as a CP/M disk at all.
 * See decodeCpm() for wholeRecords.
 *
 * @param disk the floppy, or an overlay over one.
 * @param geometry the geometry of the whole disk.
 */
export function rankCpmCandidates(disk: DiskVolume, geometry: FloppyDiskGeometry, wholeRecords: boolean): Cpm[] {
    const candidates = generateCpmCandidates(disk, geometry, wholeRecords);
    candidates.sort((a, b) => a.compareTo(b));
    return candidates;
}

/**
 * Decode a CP/M diskette, or return undefined if it doesn't look like one in a format we know.
 *
 * @param disk the floppy.
 * @param wholeRecords if true, every file keeps its whole 128-byte records. By default files that
 * look like text end at their first Ctrl-Z, in their size and in what readFile() returns
 * (see findCpmTextEnd()).
 */
export function decodeCpm(disk: FloppyDisk, wholeRecords = false): Cpm | undefined {
    const candidates = rankCpmCandidates(disk, disk.getGeometry(), wholeRecords);
    if (candidates.length === 0) {
        return undefined;
    }
    const best = candidates[0];
    return best.evaluation.score > 0 || best.isProven() ? best : undefined;
}

/**
 * Decode a disk with the layout of an earlier decoding, without searching, so that a changed
 * disk is read the way it was before even if it would now rank differently. Unlike decodeCpm() this
 * gives a file system even when the directory is empty.
 *
 * @param disk the floppy, or an overlay over one, whose geometry is the same as like's.
 * @param like the layout to use: a file system's (a Cpm is one), or one that it gave from getLayout().
 * @param wholeRecords see decodeCpm().
 */
export function decodeCpmWithLayout(disk: DiskVolume, like: CpmLayout, wholeRecords: boolean): Cpm {
    return new Cpm(disk, like.geometry, like.format, like.allocationSides, like.reservedTrackCount,
        like.cylinderCount, wholeRecords);
}
