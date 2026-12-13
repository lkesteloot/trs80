import {
    Density, type DmkFloppyDisk, makeMnfsFloppy, Mnfs, MNFS_DEFAULT_LABEL, MnfsCreateError, mnfsLabelProblem,
    mnfsTimeFromDate, newMnfsVolumeId,
} from "trs80-base";
import {countFilesToErase, requireDmkPathname} from "./DiskCreate.js";
import {DiskError} from "./DiskError.js";
import {DiskSession} from "./DiskSession.js";
import {pluralizeWithCount} from "./Plural.js";

// The operations behind "create mnfs" and "format mnfs": making new, empty MNFS volumes, MyDOS/80's native file
// system, on floppies. They're kept apart from DiskCreate.ts's TRSDOS-family operations, since an MNFS disk has none
// of what those assume (no GAT, no granules, no boot sector, no disk name of 8 characters). The volume itself is
// made by trs80-base's MnfsCreate.ts.

/**
 * The cylinders that an MNFS floppy has: the only count that MyDOS/80 mounts (the MNFS package's GEOMETRY.md
 * section 1).
 */
export const MNFS_FLOPPY_CYLINDERS = 40;

/**
 * The cluster sizes that MNFS allows, in bytes: 256 to 32,768, a power of two.
 */
export const MNFS_CLUSTER_SIZES = [256, 512, 1024, 2048, 4096, 8192, 16384, 32768];

/**
 * What the user chose for the MNFS disk to make, with what they left out undefined.
 */
export interface MnfsDiskRequest {
    /** The number of sides, 1 or 2 (--sides). */
    sides: number | undefined;
    /** The number of cylinders (--cylinders), which can only be 40. */
    cylinders: number | undefined;
    /** The density (--density), which can only be double. */
    density: Density | undefined;
    /** The volume's label (--name): up to 16 characters of printable ASCII, lower case and spaces included. */
    label: string | undefined;
    /**
     * The date of the volume (--date), a calendar day that's taken as that day in UTC (as "add" takes it on an MNFS
     * disk), or undefined for the current time in UTC.
     */
    date: Date | undefined;
    /** The cluster size in bytes (--cluster-size), one of {@link MNFS_CLUSTER_SIZES}. */
    clusterSize: number | undefined;
    /** The volume's 8-byte ID, or undefined for a random one. This is only for tests that need the disk to repeat. */
    volumeId?: Uint8Array | undefined;
    /** The current time, or undefined to ask the clock. This is only for tests. */
    now?: Date | undefined;
}

/**
 * What the user asked "create mnfs" to make.
 */
export interface CreateMnfsRequest extends MnfsDiskRequest {
    /** Whether to replace a disk that the session already has, in memory (--force). */
    force: boolean;
}

/**
 * What the user asked "format mnfs" to do.
 */
export interface FormatMnfsRequest extends MnfsDiskRequest {
    /** Whether to erase a disk that has files, or whose files we can't count (--force). */
    force: boolean;
}

/**
 * What createMnfsFloppy() and formatMnfsFloppy() made.
 */
export interface MnfsDiskResult {
    /** Whether the session had a disk, which the new one replaced in memory. */
    replaced: boolean;
    /** The volume's label. */
    label: string;
    /** The cluster size in bytes. */
    clusterSize: number;
    /** The number of sides. */
    sides: number;
}

/**
 * Whether the session's disk is a floppy with an MNFS volume on it, so that "format" with no DOS can mean to make
 * one again.
 */
export function sessionDiskIsMnfs(session: DiskSession): boolean {
    return session.hasDisk() && !session.isHardDisk() && session.fileSystem instanceof Mnfs;
}

/**
 * Check what the user chose that doesn't depend on the disk, and turn it into what makeMnfsFloppy() needs.
 *
 * @param request what the user chose.
 * @param defaultSides the sides to make if the user didn't say.
 * @param defaultLabel the label to make if the user didn't say.
 * @param defaultClusterSize the cluster size to make if the user didn't say.
 * @return the choices, with defaults filled in.
 * @throws DiskError if an option has a value that MNFS disks can't have, including a label that doesn't fit.
 */
function checkChoices(request: MnfsDiskRequest, defaultSides: number, defaultLabel: string,
                      defaultClusterSize: number): {sides: 1 | 2, label: string, clusterLog2: number, clusterSize: number} {

    if (request.density !== undefined && request.density !== Density.DOUBLE) {
        throw new DiskError("MNFS disks are double density, so --density can only be double");
    }
    if (request.cylinders !== undefined && request.cylinders !== MNFS_FLOPPY_CYLINDERS) {
        throw new DiskError("MNFS disks have " + MNFS_FLOPPY_CYLINDERS + " cylinders, which is all that MyDOS/80 " +
            "mounts, so --cylinders can only be " + MNFS_FLOPPY_CYLINDERS);
    }

    const sides = request.sides ?? defaultSides;
    if (sides !== 1 && sides !== 2) {
        throw new DiskError("MNFS disks have 1 or 2 sides, so --sides can only be 1 or 2");
    }

    const clusterSize = request.clusterSize ?? defaultClusterSize;
    const clusterLog2 = MNFS_CLUSTER_SIZES.indexOf(clusterSize);
    if (clusterLog2 < 0) {
        throw new DiskError("--cluster-size must be one of " + MNFS_CLUSTER_SIZES.join(", ") + " (a power of two " +
            "from 256 to 32768), not " + clusterSize);
    }

    const label = request.label ?? defaultLabel;
    const labelProblem = mnfsLabelProblem(label);
    if (labelProblem !== undefined) {
        throw new DiskError("Invalid --name \"" + label + "\" for an MNFS disk: " + labelProblem);
    }

    return {sides, label, clusterLog2, clusterSize};
}

/**
 * Make the disk for a request.
 *
 * @param request what the user chose.
 * @param choices the choices checked by {@link checkChoices}.
 * @return the new disk.
 * @throws DiskError if the volume can't be made, such as a bad label or too large a cluster size for the disk.
 */
function makeMnfsDisk(request: MnfsDiskRequest, choices: {sides: 1 | 2, label: string, clusterLog2: number}): DmkFloppyDisk {
    const date = request.date === undefined ? (request.now ?? new Date()) :
        new Date(Date.UTC(request.date.getFullYear(), request.date.getMonth(), request.date.getDate()));
    try {
        return makeMnfsFloppy({
            sides: choices.sides,
            clusterLog2: choices.clusterLog2,
            label: choices.label,
            volumeId: request.volumeId ?? newMnfsVolumeId(),
            time: mnfsTimeFromDate(date),
        });
    } catch (e) {
        if (e instanceof MnfsCreateError) {
            throw new DiskError(e.message);
        }
        if (e instanceof RangeError) {
            // The date is outside what MNFS can store.
            throw new DiskError(e.message);
        }
        throw e;
    }
}

/**
 * Do "create mnfs": make a new, empty MNFS volume on a blank floppy of 40 cylinders and 1 side (or 2 with --sides),
 * with the label, cluster size, and time that the request names. The disk goes in the session as if it had been
 * opened, with changes pending. This only works when the session has no disk, or with force, which replaces the
 * session's disk in memory. The image is a DMK one, so a file name for another kind is refused. If anything fails,
 * the session's disk is unchanged.
 *
 * @param session the session.
 * @param request what to make.
 * @throws DiskError if the request doesn't make a disk, or there's a disk already and no force.
 */
export function createMnfsFloppy(session: DiskSession, request: CreateMnfsRequest): MnfsDiskResult {
    requireDmkPathname(session, "create makes DMK images; name the file .dmk");
    if (session.hasDisk() && !request.force) {
        throw new DiskError(session.name + " already has a disk; use --force to replace it with a new blank one");
    }

    const choices = checkChoices(request, 1, MNFS_DEFAULT_LABEL, MNFS_CLUSTER_SIZES[0]);
    const floppy = makeMnfsDisk(request, choices);

    const replaced = session.hasDisk();
    session.setFloppy(floppy);
    return {replaced, label: choices.label, clusterSize: choices.clusterSize, sides: choices.sides};
}

/**
 * Do "format mnfs": replace the disk in memory with a new, empty MNFS volume. The sides default to the disk's own. If
 * the disk already holds an MNFS volume, its label and cluster size are the defaults too, as a format keeps the
 * shape of the disk; otherwise the label is the usual default and the clusters are 256 bytes. The result is a DMK
 * image, so a file name for another kind is refused. If the disk has files (or directories) then force is required.
 *
 * @param session the session, whose disk is a floppy.
 * @param request what to make.
 * @throws DiskError if the disk has files and there's no force, or the request doesn't make a disk.
 */
export function formatMnfsFloppy(session: DiskSession, request: FormatMnfsRequest): MnfsDiskResult {
    requireDmkPathname(session, "format makes the image a DMK image; give -o NEW.dmk to save to a .dmk file instead");

    const fileCount = countFilesToErase(session);
    if (!request.force) {
        if (fileCount === undefined) {
            throw new DiskError("The disk has no file system that we recognize, so we can't say what format " +
                "would erase; use --force to format it anyway");
        }
        if (fileCount > 0) {
            throw new DiskError("format would erase " + pluralizeWithCount(fileCount, "file") +
                " from the disk; use --force to go ahead");
        }
    }

    const fileSystem = session.fileSystem;
    // The label that the volume has, unless it's shown with escapes because it has bytes that a label can't.
    const oldLabel = fileSystem instanceof Mnfs ? fileSystem.superblock.label : MNFS_DEFAULT_LABEL;
    const labelWasEscaped = oldLabel.includes("\\x");
    const ownLabel = !labelWasEscaped && mnfsLabelProblem(oldLabel) === undefined ? oldLabel : MNFS_DEFAULT_LABEL;
    const ownClusterSize = fileSystem instanceof Mnfs ? 256 << fileSystem.superblock.clusterLog2 : MNFS_CLUSTER_SIZES[0];
    const choices = checkChoices(request, session.floppy.getGeometry().sideCount, ownLabel, ownClusterSize);
    const floppy = makeMnfsDisk(request, choices);

    session.setFloppy(floppy);
    return {replaced: true, label: choices.label, clusterSize: choices.clusterSize, sides: choices.sides};
}
