import {assertNever} from "z80-base";
import {checkDeletedFileContent, type ContentCheck, ContentCheckResult} from "./DeletedFileContent.js";
import {FileDamage, type FloppyFileContents} from "./FileDamage.js";
import {type SectorPosition} from "./FloppyDisk.js";
import {identifyTrsdosRuleSet, trsdosKillZeroesEntry} from "./TrsdosRuleSet.js";
import {TrsdosGranuleMap} from "./TrsdosGranuleMap.js";
import {type Trsdos, type TrsdosDirEntry, type TrsdosDeletedDirSlot, type TrsdosDeletedKind} from "./Trsdos.js";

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
 * What a deleted file's verdict rests on.
 */
export enum DeletedFileEvidence {
    /**
     * Only allocation: the GAT and the extents of other files. The file's bytes had no structure to check.
     */
    ALLOCATION,

    /**
     * The file's bytes were checked as well, and they decided the verdict (see {@link checkDeletedFileContent}).
     */
    CONTENT,
}

/**
 * Convert the enum to a string for the user, such as "content".
 */
export function deletedFileEvidenceToString(evidence: DeletedFileEvidence): string {
    switch (evidence) {
        case DeletedFileEvidence.ALLOCATION:
            return "allocation";

        case DeletedFileEvidence.CONTENT:
            return "content";

        default:
            assertNever(evidence);
    }
}

/**
 * The names that JSON output uses for {@link DeletedFileEvidence}.
 */
export type DeletedFileEvidenceJsonName = "allocation" | "content";

/**
 * Convert the enum to the name that JSON output uses, such as "content".
 */
export function deletedFileEvidenceToJsonName(evidence: DeletedFileEvidence): DeletedFileEvidenceJsonName {
    switch (evidence) {
        case DeletedFileEvidence.ALLOCATION:
            return "allocation";

        case DeletedFileEvidence.CONTENT:
            return "content";

        default:
            assertNever(evidence);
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

    /**
     * What the status rests on: allocation alone, or the file's bytes too.
     */
    evidence: DeletedFileEvidence;

    /**
     * What the content check said, such as "CMD checked" or "sector 7 holds FORMAT's fill", or a note
     * about a file that shares granules with another, such as "LABELS.BAS holds the shared granules".
     * Undefined if the check didn't run or found nothing to say.
     */
    contentNote: string | undefined;

    /**
     * What "extract" writes for the file: its bytes as read, with each sector in
     * {@link overwrittenSectors} filled with zeros (another file's bytes would be worse), and the damage
     * that reading found plus those sectors.
     */
    contents: FloppyFileContents;

    /**
     * The sectors of the file that a live file now owns, that are locked out, or that the content check
     * found to hold fill, in file order. Sectors in granules that only other deleted files claim aren't here,
     * since their data may be the file's own.
     */
    overwrittenSectors: SectorPosition[];
}

/**
 * Whether "extract --deleted" takes a deleted file by default: whole, with no holes and a known end.
 * DOUBTFUL counts, because a GAT bit set with no owner writes nothing into the granule, and every known
 * cause of that state leaves the data alone.
 *
 * @param file the deleted file.
 * @param damaged whether reading the file reported damage (unreadable sectors or directory problems), not
 * counting sectors found to be overwritten.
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
 * What the allocation map says about one deleted file, before its bytes are looked at.
 */
interface AllocationVerdict {
    slot: TrsdosDeletedDirSlot;
    status: DeletedFileStatus;
    overwrittenBy: TrsdosDirEntry[];
    conflictsWith: TrsdosDirEntry[];
    lockedOut: boolean;
    sizeUnknown: boolean;

    /**
     * For each of the file's granules, in order, whether a live file owns it or it's locked out.
     */
    granuleOverwritten: boolean[];
}

/**
 * Judge each deleted file's data from allocation alone.
 *
 * @param slots the deleted files' directory slots.
 * @param trsdos the file system.
 * @param map the allocation map.
 */
function judgeByAllocation(slots: TrsdosDeletedDirSlot[], trsdos: Trsdos, map: TrsdosGranuleMap): AllocationVerdict[] {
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

    const verdicts: AllocationVerdict[] = [];
    for (const slot of slots) {
        const indexes = granulesOfFile.get(slot.dirEntry) ?? [];
        const overwrittenBy: TrsdosDirEntry[] = [];
        const conflictsWith: TrsdosDirEntry[] = [];
        const granuleOverwritten: boolean[] = [];
        let overwrittenCount = 0;
        let conflictCount = 0;
        let doubtfulCount = 0;
        let lockedOut = false;

        for (const index of indexes) {
            const granule = map.granules[index];
            const otherDeleted = (deletedOwners.get(index) ?? []).filter(entry => entry !== slot.dirEntry);
            if (granule.owners.length > 0) {
                overwrittenCount++;
                granuleOverwritten.push(true);
                for (const owner of granule.owners) {
                    if (!overwrittenBy.includes(owner)) {
                        overwrittenBy.push(owner);
                    }
                }
            } else if (granule.lockedOut) {
                // Counts as overwritten, but names no file.
                overwrittenCount++;
                granuleOverwritten.push(true);
                lockedOut = true;
            } else {
                granuleOverwritten.push(false);
                if (otherDeleted.length > 0) {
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

        verdicts.push({
            slot,
            status,
            overwrittenBy,
            conflictsWith,
            lockedOut,
            sizeUnknown: slot.dirEntry.getSize() === 0 && slot.dirEntry.extents.length > 0,
            granuleOverwritten,
        });
    }

    return verdicts;
}

/**
 * What reading and checking one deleted file found.
 */
interface ContentVerdict {
    /**
     * The file as read, with no overwritten sectors recorded yet.
     */
    read: FloppyFileContents;

    /**
     * The positions of the file's sectors, in order.
     */
    positions: SectorPosition[];

    /**
     * The size of each of the file's sectors, in bytes, as they were concatenated into the file's bytes.
     */
    sectorSizes: number[];

    /**
     * The check, or undefined if it didn't run.
     */
    check: ContentCheck | undefined;
}

/**
 * Read a deleted file, and check its bytes unless that would mislead: for a file whose allocation already
 * says it's overwritten, whose size is unknown, or whose reading was damaged (a zero-filled missing sector
 * would fail the check for the wrong reason).
 */
function readAndCheck(trsdos: Trsdos, verdict: AllocationVerdict): ContentVerdict {
    const dirEntry = verdict.slot.dirEntry;
    const read = trsdos.readFileWithDamage(dirEntry);
    const positions = trsdos.getFileSectorPositions(dirEntry);
    const modalSectorSize = trsdos.geometry.modalDataSectorSize;

    const sectors: Uint8Array[] = [];
    for (const position of positions) {
        sectors.push(trsdos.disk.readSector(position)?.data ?? new Uint8Array(modalSectorSize));
    }
    const sectorSizes = sectors.map(sector => sector.length);

    let check: ContentCheck | undefined = undefined;
    let skip: boolean;
    switch (verdict.status) {
        case DeletedFileStatus.PARTLY_OVERWRITTEN:
        case DeletedFileStatus.OVERWRITTEN:
            skip = true;
            break;

        case DeletedFileStatus.RECOVERABLE:
        case DeletedFileStatus.DOUBTFUL:
        case DeletedFileStatus.CONFLICT:
            skip = false;
            break;

        default:
            assertNever(verdict.status);
    }
    if (!skip && !verdict.sizeUnknown && !read.damage.hasReadProblems()) {
        check = checkDeletedFileContent(sectors, dirEntry.getSize(), dirEntry.getFilename("."));
    }

    return {read, positions, sectorSizes, check};
}

/**
 * Find the deleted files of a TRSDOS-family disk and judge each one's chance of recovery from allocation
 * and, where the file has structure, from its bytes.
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

    const allocation = judgeByAllocation(slots, trsdos, map);
    const contentVerdicts = allocation.map(verdict => readAndCheck(trsdos, verdict));

    // The result of each file's check, for a conflicting file to find out about its partners.
    const checkResults = new Map<TrsdosDirEntry, ContentCheckResult>();
    for (let i = 0; i < allocation.length; i++) {
        checkResults.set(allocation[i].slot.dirEntry, contentVerdicts[i].check?.result ?? ContentCheckResult.NONE);
    }

    const files: TrsdosDeletedFile[] = [];
    for (let i = 0; i < allocation.length; i++) {
        const verdict = allocation[i];
        const {read, positions, sectorSizes, check} = contentVerdicts[i];
        const checkResult = check?.result ?? ContentCheckResult.NONE;
        const fillSectorIndexes = check?.fillSectorIndexes ?? [];

        // Decide the status and what it rests on.
        let status = verdict.status;
        let evidence = DeletedFileEvidence.ALLOCATION;
        let contentNote: string | undefined = undefined;
        const everySectorIsFill = positions.length > 0 && fillSectorIndexes.length === positions.length;
        const failedStatus = everySectorIsFill ? DeletedFileStatus.OVERWRITTEN : DeletedFileStatus.PARTLY_OVERWRITTEN;
        switch (verdict.status) {
            case DeletedFileStatus.RECOVERABLE:
            case DeletedFileStatus.DOUBTFUL:
                switch (checkResult) {
                    case ContentCheckResult.PASS:
                        status = DeletedFileStatus.RECOVERABLE;
                        evidence = DeletedFileEvidence.CONTENT;
                        contentNote = check?.note;
                        break;

                    case ContentCheckResult.FAIL:
                        status = failedStatus;
                        evidence = DeletedFileEvidence.CONTENT;
                        contentNote = check?.note;
                        break;

                    case ContentCheckResult.NONE:
                        break;

                    default:
                        assertNever(checkResult);
                }
                break;

            case DeletedFileStatus.CONFLICT: {
                const passingPartner = verdict.conflictsWith.find(partner =>
                    checkResults.get(partner) === ContentCheckResult.PASS);
                switch (checkResult) {
                    case ContentCheckResult.PASS:
                        // Its data holds together through the shared granules, so they hold its data.
                        if (passingPartner === undefined) {
                            status = DeletedFileStatus.RECOVERABLE;
                            evidence = DeletedFileEvidence.CONTENT;
                            contentNote = check?.note;
                        }
                        break;

                    case ContentCheckResult.FAIL:
                        status = failedStatus;
                        evidence = DeletedFileEvidence.CONTENT;
                        contentNote = check?.note;
                        break;

                    case ContentCheckResult.NONE:
                        if (passingPartner !== undefined) {
                            status = DeletedFileStatus.PARTLY_OVERWRITTEN;
                            evidence = DeletedFileEvidence.CONTENT;
                            contentNote = passingPartner.getFilename(".") + " holds the shared granules";
                        }
                        break;

                    default:
                        assertNever(checkResult);
                }
                break;
            }

            case DeletedFileStatus.PARTLY_OVERWRITTEN:
            case DeletedFileStatus.OVERWRITTEN:
                break;

            default:
                assertNever(verdict.status);
        }

        // The sectors that are no longer the file's: those in granules that a live file owns or that are locked
        // out, and the fill that the check found.
        const overwrittenIndexes = new Set<number>(fillSectorIndexes);
        const sectorsPerGranule = trsdos.sectorsPerGranule;
        for (let sectorIndex = 0; sectorIndex < positions.length; sectorIndex++) {
            if (verdict.granuleOverwritten[Math.floor(sectorIndex/sectorsPerGranule)] === true) {
                overwrittenIndexes.add(sectorIndex);
            }
        }
        const overwrittenSectors: SectorPosition[] = [];
        const contents = makeContents(read, positions, sectorSizes, overwrittenIndexes, overwrittenSectors);

        files.push({
            dirEntry: verdict.slot.dirEntry,
            kind: verdict.slot.kind,
            hitIndex: verdict.slot.hitIndex,
            attributesUnknown: verdict.slot.attributesUnknown,
            status,
            overwrittenBy: verdict.overwrittenBy,
            conflictsWith: verdict.conflictsWith,
            lockedOut: verdict.lockedOut,
            sizeUnknown: verdict.sizeUnknown,
            evidence,
            contentNote,
            contents,
            overwrittenSectors,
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

/**
 * Make what "extract" writes for a deleted file: the bytes as read with the overwritten sectors zero-filled,
 * and the damage that reading found with those sectors added.
 *
 * @param read the file as read.
 * @param positions the positions of the file's sectors, in order.
 * @param sectorSizes the size of each sector.
 * @param overwrittenIndexes the indexes (into positions) of the overwritten sectors.
 * @param overwrittenSectors where to put the overwritten sectors' positions, in file order.
 */
function makeContents(read: FloppyFileContents, positions: SectorPosition[], sectorSizes: number[],
                      overwrittenIndexes: Set<number>, overwrittenSectors: SectorPosition[]): FloppyFileContents {

    if (overwrittenIndexes.size === 0) {
        return read;
    }

    // Copy, since the bytes read may be a view of something else.
    const binary = new Uint8Array(read.binary);
    const damage = new FileDamage();
    damage.missingSectors.push(... read.damage.missingSectors);
    damage.crcErrorSectors.push(... read.damage.crcErrorSectors);
    damage.directoryErrors.push(... read.damage.directoryErrors);

    let start = 0;
    for (let i = 0; i < positions.length; i++) {
        const end = start + sectorSizes[i];
        if (overwrittenIndexes.has(i)) {
            binary.fill(0, start, Math.min(end, binary.length));
            overwrittenSectors.push(positions[i]);
            damage.overwrittenSectors.push(positions[i]);
        }
        start = end;
    }

    return {binary, damage};
}
