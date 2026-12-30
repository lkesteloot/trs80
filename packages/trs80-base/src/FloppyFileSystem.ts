import {FloppyDisk, SectorPosition} from "./FloppyDisk.js";
import type {DatePrecision} from "./DatePrecision.js";
import type {BootLoaderName} from "./BootLoader.js";
import type {DiskVolume} from "./DiskVolume.js";
import type {FloppyFileContents} from "./FileDamage.js";
import {decodeTrsdos, Trsdos} from "./Trsdos.js";
import {Cpm, type CpmLayout, decodeCpm, decodeCpmWithLayout} from "./Cpm.js";
import {BootTrackDos, decodeBootTrackDos} from "./BootTrackDos.js";
import {decodeBlankCpm} from "./CpmWriteGate.js";
import {decodeMicroDos, MicroDos} from "./MicroDos.js";
import {decodeModelIITrsdos, ModelIITrsdos} from "./ModelIITrsdos.js";
import {decodeTrsdosII, TrsdosII} from "./TrsdosII.js";
import {decodeUcsdPascal, UcsdPascal} from "./UcsdPascal.js";
import {decodeMmsForth, MmsForth} from "./MmsForth.js";
import {decodeXenixTar, XenixTar} from "./XenixTar.js";
import {decodeXenixFs, XenixFs} from "./XenixFs.js";
import {decodeMnfs, Mnfs} from "./Mnfs.js";

/**
 * A file on a floppy, whatever the operating system.
 */
export interface FloppyDirEntry {
    /**
     * The filename, with the given separator between the name and the extension
     * ("." for the host, "/" for TRSDOS). There's no separator if there's no extension.
     * On file systems with directories (Xenix tar and file system, MNFS), the name is a path whose directories
     * are separated by "/", as in "usr/bin/vi", whatever the extension separator.
     */
    getFilename(extensionSeparator: string): string;

    /**
     * The size of the file in bytes.
     */
    getSize(): number;

    /**
     * The file's date, or undefined if the operating system doesn't record one.
     */
    getDate(): Date | undefined;

    /**
     * How much of getDate() the operating system recorded. Only meaningful when getDate() is defined.
     */
    getDatePrecision(): DatePrecision;

    /**
     * Whether this is part of the operating system rather than a user file.
     */
    isSystemFile(): boolean;

    /**
     * Whether the operating system leaves this file out of directory listings.
     */
    isHidden(): boolean;
}

/**
 * The file system on a floppy, whatever the operating system. The directory entries
 * passed in must come from this file system's getDirEntries().
 */
export interface FloppyFileSystem<T extends FloppyDirEntry = FloppyDirEntry> {
    readonly disk: DiskVolume;

    /**
     * Name and version of the operating system, such as "LDOS 5.3.1".
     */
    readonly nameAndVersion: string;

    /**
     * The program that the boot sector starts, when it isn't the operating system's own (see
     * {@link BootLoader}), or undefined. Only {@link Trsdos} sets it so far.
     */
    readonly bootLoader?: BootLoaderName | undefined;

    /**
     * Every file on the disk, optionally leaving out the operating system's own.
     */
    getDirEntries(includeSystemFiles: boolean): T[];

    /**
     * The position of every sector of the file, in order.
     */
    getFileSectorPositions(dirEntry: T): SectorPosition[];

    /**
     * The contents of the file. Sectors that can't be read are zero-filled. This doesn't
     * report any damage to the file; use readFileWithDamage() for that.
     */
    readFile(dirEntry: T): Uint8Array;

    /**
     * The contents of the file, as with readFile(), along with a description of what was
     * wrong with it: sectors that couldn't be read or had CRC errors, and problems with its
     * directory entries.
     */
    readFileWithDamage(dirEntry: T): FloppyFileContents;
}

/**
 * One of the floppy file systems that decodeFloppyFileSystem() recognizes.
 */
export type KnownFloppyFileSystem = Trsdos | Cpm | MicroDos | ModelIITrsdos | TrsdosII | UcsdPascal | MmsForth |
    XenixTar | XenixFs | Mnfs | BootTrackDos;

/**
 * What a caller of decodeFloppyFileSystem() can tell it about the disk.
 */
export interface FloppyFileSystemOptions {
    /**
     * The CP/M layout that the user named (see makeCpmLayout()). The disk is then read as CP/M with this layout and
     * nothing else, even if it would decode as something else without it.
     */
    cpmLayout?: CpmLayout | undefined;
}

/**
 * Decode whichever file system the floppy has, or return undefined if we don't recognize one.
 *
 * @param disk the floppy.
 * @param cpmWholeRecords if true, CP/M files keep their whole 128-byte records instead of
 * ending text files at their first Ctrl-Z. See decodeCpm(). TRSDOS files aren't affected.
 * @param options what the caller knows about the disk. With a CP/M layout the result is always CP/M.
 */
export function decodeFloppyFileSystem(disk: FloppyDisk, cpmWholeRecords = false,
                                       options: FloppyFileSystemOptions = {}): KnownFloppyFileSystem | undefined {

    // The user named the layout, so detection has no say. This works for a disk with an empty directory too.
    if (options.cpmLayout !== undefined) {
        return decodeCpmWithLayout(disk, {...options.cpmLayout, geometry: disk.getGeometry()}, cpmWholeRecords);
    }

    // MNFS first of all, because block 0 is strong evidence: its magic and CRC are 48 bits, and rules about the size and
    // layout follow, so another system's disk won't pass by accident. An MNFS disk has ordinary data where the
    // other systems keep their tables, so testing it after them is the less safe order (MNFS's
    // background/DETECTION.md). A disk that only has an MNFS backup superblock in its last block, which an older
    // volume may have left, is tried near the end, when nothing else matched.
    //
    // Then the Model II's TRSDOS-II and TRSDOS: their structures are at known places and their
    // decoders are strict, while the TRSDOS decoder searches the whole disk and can find a
    // directory-like sector on their disks. Then TRSDOS, because CP/M disks don't fool its
    // decoder, but its disks could conceivably have something that looks like a CP/M directory.
    // The Xenix file system, Xenix tar, MicroDOS, and UCSD Pascal next: their data is at a fixed place, so we
    // rely on their decoders being strict. The Xenix file system before tar, because a file system disk can have a
    // stale tar header in its boot block, which the tar decoder takes for a one-member archive when a zero block
    // follows its data. A tar disk doesn't pass for a file system, whose root directory must start with "." and
    // "..", both inode 2. Then MMSFORTH, which has no directory, and goes by its name in the boot section. Then the
    // stale MNFS backup. Then a disk that we know only from its boot track, which has no files. A CP/M disk with a
    // blank directory goes after all of them. Its only evidence is that nothing else fits (a blank directory is just
    // 0xE5, which every operating system's formatted disk has), so it must never win over a decoder that found
    // something.
    return decodeMnfs(disk) ??
        decodeTrsdosII(disk) ??
        decodeModelIITrsdos(disk) ??
        decodeTrsdos(disk) ??
        decodeCpm(disk, cpmWholeRecords) ??
        decodeXenixFs(disk) ??
        decodeXenixTar(disk) ??
        decodeMicroDos(disk) ??
        decodeUcsdPascal(disk) ??
        decodeMmsForth(disk) ??
        decodeMnfs(disk, true) ??
        decodeBootTrackDos(disk) ??
        decodeBlankCpm(disk, cpmWholeRecords);
}
