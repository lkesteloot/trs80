import {assertNever} from "z80-base";
import {identifyTrsdosRuleSet, trsdosKillZeroesEntry} from "./TrsdosRuleSet.js";
import {TrsdosGranuleMap} from "./TrsdosGranuleMap.js";
import {type Trsdos, type TrsdosDirEntry, type TrsdosDeletedKind} from "./Trsdos.js";

/**
 * Whether a deleted file's data is still on the disk, judged from allocation alone: the GAT and
 * the extents of the live files and of the other deleted files. See "Deleting a file" in
 * FLOPPY_FORMATS.md for what this can and can't promise.
 */
export enum DeletedFileStatus {
    /**
     * Every data granule is free in the GAT and claimed by no other file.
     */
    RECOVERABLE,

    /**
     * No granule is overwritten or shared, but some are marked used in the GAT with no owner.
     */
    DOUBTFUL,

    /**
     * Some granule is also claimed by another deleted file, and none by a live file.
     */
    CONFLICT,

    /**
     * Some granules now belong to live files or are locked out.
     */
    PARTLY_OVERWRITTEN,

    /**
     * Every granule now belongs to a live file or is locked out.
     */
    OVERWRITTEN,
}

/**
 * Convert the enum to a string for the user, such as "partly overwritten".
 */
export function deletedFileStatusToString(status: DeletedFileStatus): string {
    switch (status) {
        case DeletedFileStatus.RECOVERABLE:
            return "recoverable";

        case DeletedFileStatus.DOUBTFUL:
            return "doubtful";

        case DeletedFileStatus.CONFLICT:
            return "conflict";

        case DeletedFileStatus.PARTLY_OVERWRITTEN:
            return "partly overwritten";

        case DeletedFileStatus.OVERWRITTEN:
            return "overwritten";

        default:
            assertNever(status);
    }
}

/**
 * The names that JSON output uses for {@link DeletedFileStatus}.
 */
export type DeletedFileStatusJsonName = "recoverable" | "doubtful" | "conflict" | "partlyOverwritten" | "overwritten";

/**
 * Convert the enum to the name that JSON output uses, such as "partlyOverwritten".
 */
export function deletedFileStatusToJsonName(status: DeletedFileStatus): DeletedFileStatusJsonName {
    switch (status) {
        case DeletedFileStatus.RECOVERABLE:
            return "recoverable";

        case DeletedFileStatus.DOUBTFUL:
            return "doubtful";

        case DeletedFileStatus.CONFLICT:
            return "conflict";

        case DeletedFileStatus.PARTLY_OVERWRITTEN:
            return "partlyOverwritten";

        case DeletedFileStatus.OVERWRITTEN:
            return "overwritten";

        default:
            assertNever(status);
    }
}

/**
 * A deleted file on a TRSDOS-family disk, with the verdict on whether its data is still there.
 */
export interface TrsdosDeletedFile {
    /**
     * The file's primary entry, linked to its extended entries.
     */
    dirEntry: TrsdosDirEntry;

    /**
     * How the entry was found.
     */
    kind: TrsdosDeletedKind;

    /**
     * The entry's position in the HIT (its DEC).
     */
    hitIndex: number;

    /**
     * Whether the entry's byte 0 was 00 on disk, so that the file's attributes are lost.
     */
    attributesUnknown: boolean;

    /**
     * Whether the file's data is still there.
     */
    status: DeletedFileStatus;

    /**
     * The primary entries of the live files that hold the file's granules, in directory order, with
     * no repeats.
     */
    overwrittenBy: TrsdosDirEntry[];

    /**
     * The primary entries of the other deleted files that claim the same granules.
     */
    conflictsWith: TrsdosDirEntry[];

    /**
     * Whether any of the file's granules (with no live owner) is locked out. Those count as overwritten,
     * since the DOS won't hand them out and an unkill program may refuse to restore onto them, but they name
     * no file in overwrittenBy.
     */
    lockedOut: boolean;

    /**
     * Whether the entry records extents but a size of 0, as an LDOS COPY leaves when it runs out of space, so
     * that the file's end is unknown. It doesn't change the status.
     */
    sizeUnknown: boolean;
}

/**
 * Whether "extract --deleted" takes a deleted file by default: whole, with no holes and a known end.
 * DOUBTFUL counts, because a GAT bit set with no owner writes nothing into the granule, and every known
 * cause of that state leaves the data alone.
 *
 * @param file the deleted file.
 * @param damaged whether reading the file reported damage (unreadable sectors or directory problems).
 */
export function isDeletedFileExtractable(file: TrsdosDeletedFile, damaged: boolean): boolean {
    if (damaged || file.sizeUnknown) {
        return false;
    }

    switch (file.status) {
        case DeletedFileStatus.RECOVERABLE:
        case DeletedFileStatus.DOUBTFUL:
            return true;

        case DeletedFileStatus.CONFLICT:
        case DeletedFileStatus.PARTLY_OVERWRITTEN:
        case DeletedFileStatus.OVERWRITTEN:
            return false;

        default:
            assertNever(file.status);
    }
}

/**
 * Find the deleted files of a TRSDOS-family disk and judge each one's chance of recovery from allocation
 * alone.
 *
 * @param trsdos the file system, floppy or hard disk partition.
 * @return the files in directory order, and a note explaining why there are none or why the search
 * couldn't run, when there's something to say.
 */
export function findTrsdosDeletedFiles(trsdos: Trsdos): {files: TrsdosDeletedFile[], note: string | undefined} {
    const slots = trsdos.getDeletedDirSlots();
    if (typeof slots === "string") {
        return {files: [], note: slots};
    }

    const map = TrsdosGranuleMap.make(trsdos);
    if (typeof map === "string") {
        return {files: [], note: "can't read the GAT: " + map};
    }

    // Which deleted files claim each granule.
    const deletedOwners = new Map<number, TrsdosDirEntry[]>();
    const granulesOfFile = new Map<TrsdosDirEntry, number[]>();
    for (const slot of slots) {
        const indexes = trsdos.getFileGranuleIndexes(slot.dirEntry);
        granulesOfFile.set(slot.dirEntry, indexes);
        for (const index of indexes) {
            let owners = deletedOwners.get(index);
            if (owners === undefined) {
                owners = [];
                deletedOwners.set(index, owners);
            }
            owners.push(slot.dirEntry);
        }
    }

    const files: TrsdosDeletedFile[] = [];
    for (const slot of slots) {
        const indexes = granulesOfFile.get(slot.dirEntry) ?? [];
        const overwrittenBy: TrsdosDirEntry[] = [];
        const conflictsWith: TrsdosDirEntry[] = [];
        let overwrittenCount = 0;
        let conflictCount = 0;
        let doubtfulCount = 0;
        let lockedOut = false;

        for (const index of indexes) {
            const granule = map.granules[index];
            const otherDeleted = (deletedOwners.get(index) ?? []).filter(entry => entry !== slot.dirEntry);
            if (granule.owners.length > 0) {
                overwrittenCount++;
                for (const owner of granule.owners) {
                    if (!overwrittenBy.includes(owner)) {
                        overwrittenBy.push(owner);
                    }
                }
            } else if (granule.lockedOut) {
                // Counts as overwritten, but names no file.
                overwrittenCount++;
                lockedOut = true;
            } else if (otherDeleted.length > 0) {
                conflictCount++;
                for (const other of otherDeleted) {
                    if (!conflictsWith.includes(other)) {
                        conflictsWith.push(other);
                    }
                }
            } else if (granule.gatUsed) {
                doubtfulCount++;
            }
        }

        let status: DeletedFileStatus;
        if (indexes.length > 0 && overwrittenCount === indexes.length) {
            status = DeletedFileStatus.OVERWRITTEN;
        } else if (overwrittenCount > 0) {
            status = DeletedFileStatus.PARTLY_OVERWRITTEN;
        } else if (conflictCount > 0) {
            status = DeletedFileStatus.CONFLICT;
        } else if (doubtfulCount > 0) {
            status = DeletedFileStatus.DOUBTFUL;
        } else {
            status = DeletedFileStatus.RECOVERABLE;
        }

        files.push({
            dirEntry: slot.dirEntry,
            kind: slot.kind,
            hitIndex: slot.hitIndex,
            attributesUnknown: slot.attributesUnknown,
            status,
            overwrittenBy,
            conflictsWith,
            lockedOut,
            sizeUnknown: slot.dirEntry.getSize() === 0 && slot.dirEntry.extents.length > 0,
        });
    }

    let note: string | undefined = undefined;
    if (files.length === 0) {
        const ruleSet = identifyTrsdosRuleSet(trsdos).ruleSet;
        const killZeroesEntry = ruleSet !== undefined && trsdosKillZeroesEntry(ruleSet);
        if (killZeroesEntry) {
            note = `${trsdos.nameAndVersion}'s KILL zeroes the directory entries of killed files, so none can be listed`;
        }
    }

    return {files, note};
}
