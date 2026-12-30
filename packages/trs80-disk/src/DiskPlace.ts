import {bootSectorDirLump, SectorPosition, Trsdos, type FloppyDisk, type TrackGeometry} from "trs80-base";
import {assertNever} from "z80-base";
import {DiskError, DiskErrorKind} from "./DiskError.js";
import {buildDiskMap, isBootOrDirFile, type MapCell, MapCellKind} from "./DiskMap.js";
import type {DiskSession} from "./DiskSession.js";
import {pluralizeWithCount} from "./Plural.js";

// The operation behind the "place" command: write bytes to raw sectors, starting at a given position, without
// touching the file system's own records (the GAT and the directory).

/**
 * The most refusals (or forced warnings) to list in a message before saying "and N more".
 */
const MAX_PROBLEMS_LISTED = 8;

/**
 * What placing bytes on the disk did.
 */
export interface PlaceResult {
    /** The sectors that were written, in the order they were filled. */
    sectors: SectorPosition[];
    /** The number of bytes placed, not counting the zeros that pad the last sector. */
    byteCount: number;
    /**
     * Things the user should know: sectors that were written over although the file system uses them (only
     * with --force), a boot sector that no longer finds the directory, and a file system that reads
     * differently afterward.
     */
    warnings: string[];
}

/**
 * A sector to write, and how much it holds.
 */
interface PlaceTarget {
    /** Where the sector is. */
    position: SectorPosition;
    /** The number of bytes the sector holds. */
    size: number;
}

/**
 * A run of consecutive sectors on one track, for messages.
 */
interface SectorRun {
    /** The track's cylinder. */
    cylinder: number;
    /** The track's side. */
    side: number;
    /** The number of the first sector of the run. */
    first: number;
    /** The number of the last sector of the run, at least first. */
    last: number;
}

/**
 * Group sectors into runs of consecutive sector numbers on one track.
 *
 * @param positions the sectors, in the order they're used.
 */
function groupSectorRuns(positions: SectorPosition[]): SectorRun[] {
    const runs: SectorRun[] = [];
    for (const position of positions) {
        const last = runs.length === 0 ? undefined : runs[runs.length - 1];
        if (last !== undefined && last.cylinder === position.cylinderNumber && last.side === position.side &&
            last.last + 1 === position.sectorNumber) {

            last.last = position.sectorNumber;
        } else {
            runs.push({
                cylinder: position.cylinderNumber,
                side: position.side,
                first: position.sectorNumber,
                last: position.sectorNumber,
            });
        }
    }
    return runs;
}

/**
 * The text for a run of sectors, such as "cylinder 5, sectors 0-3" (or "cylinder 5 side 1, sector 2").
 *
 * @param run the run.
 * @param showSide whether to name the side even if it's 0.
 */
function sectorRunToString(run: SectorRun, showSide: boolean): string {
    const side = showSide || run.side > 0 ? " side " + run.side : "";
    const sectors = run.first === run.last ? "sector " + run.first : "sectors " + run.first + "-" + run.last;
    return "cylinder " + run.cylinder + side + ", " + sectors;
}

/**
 * Join phrases into a list in the Oxford style: "A", "A and B", "A, B, and C".
 */
export function joinPhrases(phrases: readonly string[]): string {
    if (phrases.length <= 2) {
        return phrases.join(" and ");
    }
    return phrases.slice(0, -1).join(", ") + ", and " + phrases[phrases.length - 1];
}

/**
 * Describe where some sectors are, such as "cylinder 0, sectors 0-3" or, for sectors that span tracks,
 * "cylinder 0, sectors 0-9 and cylinder 1, sectors 0-1". Runs on one track are joined, and the rest are listed.
 *
 * @param positions the sectors, in the order they're used.
 * @param showSide whether to name the side even if it's 0, which is wanted when the image has two sides.
 */
export function describeSectorRuns(positions: SectorPosition[], showSide: boolean): string {
    return joinPhrases(groupSectorRuns(positions).map(run => sectorRunToString(run, showSide)));
}

/**
 * What stands in the way of writing to a granule, with the same text for sectors that share an owner.
 */
interface Blocker {
    /** Tells apart blockers that read differently, so that a run of sectors with one cause is described once. */
    key: string;
    /** The rest of the sentence after the sectors when there's one sector: "is free". */
    singular: string;
    /** The rest of the sentence after the sectors when there are more: "are free". */
    plural: string;
}

/**
 * The names of the files that own a cell, system files left out, as a list for a message.
 */
function ownerNames(cell: MapCell): string {
    const names = cell.owners.filter(owner => !isBootOrDirFile(owner)).map(owner => owner.getFilename("/"));
    return names.length === 0 ? "another file" : joinPhrases(names);
}

/**
 * Whether the DOS would be hurt by writing over a granule, and why. The boot sector's granule (or BOOT/SYS's)
 * and a granule that the GAT calls used but that no file claims, which is space the DOS reserved, are fine.
 *
 * @param cell the granule's cell in the disk map.
 * @return what's in the way, or undefined if the granule may be written.
 */
function findBlocker(cell: MapCell): Blocker | undefined {
    switch (cell.kind) {
        case MapCellKind.BOOT:
        case MapCellKind.UNCLAIMED:
            return undefined;
        case MapCellKind.FREE:
            return {
                key: "free",
                singular: "is free, so the DOS would later put a file there",
                plural: "are free, so the DOS would later put a file there",
            };
        case MapCellKind.NOT_ON_IMAGE:
            return {
                key: "not on image",
                singular: "is in a granule that's free in the GAT but not fully on the image",
                plural: "are in a granule that's free in the GAT but not fully on the image",
            };
        case MapCellKind.PAST_END:
            return {
                key: "past end",
                singular: "is in a granule that's free in the GAT but past the disk's end",
                plural: "are in a granule that's free in the GAT but past the disk's end",
            };
        case MapCellKind.FILE:
        case MapCellKind.OTHER_FILE: {
            const names = ownerNames(cell);
            return {key: "file " + names, singular: "belongs to " + names, plural: "belong to " + names};
        }
        case MapCellKind.DIRECTORY:
            return {key: "directory", singular: "is the directory", plural: "are the directory"};
        case MapCellKind.LOCKED_OUT:
            return {key: "locked out", singular: "is locked out", plural: "are locked out"};
        case MapCellKind.SHARED: {
            const names = ownerNames(cell);
            return {
                key: "shared " + names,
                singular: "is claimed by two or more files (" + names + ")",
                plural: "are claimed by two or more files (" + names + ")",
            };
        }
        case MapCellKind.CLAIMED_BUT_FREE: {
            const names = ownerNames(cell);
            return {
                key: "claimed but free " + names,
                singular: "belongs to " + names + ", but the GAT says it's free",
                plural: "belong to " + names + ", but the GAT says they're free",
            };
        }
        default:
            assertNever(cell.kind);
    }
}

/**
 * Describe what's in the way of writing to the targets of a TRSDOS-family disk.
 *
 * @param session the session, whose file system is TRSDOS-family.
 * @param targets the sectors to be written.
 * @return the problems as sentences without a final period, one for each run of consecutive sectors with the
 * same cause, or an empty list if all of them may be written, or a string if the disk's map can't be made.
 */
function findTrsdosProblems(session: DiskSession, targets: PlaceTarget[], showSide: boolean): string[] | string {
    let cells: MapCell[];
    try {
        cells = buildDiskMap(session, []).cells;
    } catch (e) {
        return e instanceof Error ? e.message : String(e);
    }

    const cellBySector = new Map<string, MapCell>();
    for (const cell of cells) {
        for (const sector of cell.sectors) {
            cellBySector.set(sector.key(), cell);
        }
    }

    // Walk the targets, starting a new run whenever the cause or the track changes or a sector is skipped.
    const problems: string[] = [];
    let blocker: Blocker | undefined = undefined;
    let run: SectorPosition[] = [];
    const finishRun = (): void => {
        if (blocker !== undefined && run.length > 0) {
            const verb = run.length === 1 ? blocker.singular : blocker.plural;
            problems.push(describeSectorRuns(run, showSide).replace(/^c/, "C") + " " + verb);
        }
        run = [];
    };
    for (const target of targets) {
        const cell = cellBySector.get(target.position.key());
        const targetBlocker = cell === undefined ? undefined : findBlocker(cell);
        const previous = run.length === 0 ? undefined : run[run.length - 1];
        const continues = previous !== undefined && targetBlocker !== undefined && blocker !== undefined &&
            targetBlocker.key === blocker.key &&
            previous.cylinderNumber === target.position.cylinderNumber && previous.side === target.position.side &&
            previous.sectorNumber + 1 === target.position.sectorNumber;
        if (!continues) {
            finishRun();
            blocker = targetBlocker;
        }
        if (targetBlocker !== undefined) {
            run.push(target.position);
        }
    }
    finishRun();
    return problems;
}

/**
 * Join some sentences, leaving out the rest of a long list.
 *
 * @param sentences the sentences, without final periods.
 */
function sentencesToString(sentences: string[]): string {
    const shown = sentences.slice(0, MAX_PROBLEMS_LISTED).map(sentence => sentence + ".");
    if (sentences.length > MAX_PROBLEMS_LISTED) {
        shown.push("And " + (sentences.length - MAX_PROBLEMS_LISTED).toLocaleString() + " more.");
    }
    return shown.join(" ");
}

/**
 * Find the sectors that the bytes go to: from the start, one sector at a time, in the order the DOS uses
 * (ascending sector numbers on the track, then the same cylinder's other side if the image has one, then the
 * next cylinder).
 *
 * @param floppy the image.
 * @param start the first sector.
 * @param byteCount the number of bytes to place.
 * @throws DiskError if the start isn't a sector of the image, or the bytes run past the end of the disk or into
 * a sector that the image doesn't have.
 */
function findTargets(floppy: FloppyDisk, start: SectorPosition, byteCount: number): PlaceTarget[] {
    const geometry = floppy.getGeometry();
    const showSide = geometry.sideCount > 1;
    const targets: PlaceTarget[] = [];

    let position = start;
    let remaining = byteCount;
    let first = true;
    while (remaining > 0) {
        const track: TrackGeometry | undefined = geometry.trackMap.get(position.trackPosition.key());
        const trackText = "cylinder " + position.cylinderNumber +
            (showSide || position.side > 0 ? " side " + position.side : "");
        if (track === undefined || !track.sectorNumbers.includes(position.sectorNumber)) {
            const sectorText = first ? "There's no sector " + position.sectorNumber + " on " + trackText + ". " +
                (track === undefined ? "The track isn't on the image." :
                    "The track's sectors are numbered " + track.sectorNumbers[0] + " to " +
                    track.sectorNumbers[track.sectorNumbers.length - 1] + ".") :
                "The data runs onto " + trackText + ", sector " + position.sectorNumber +
                    ", which isn't on the image, after " + describeSectorRuns(targets.map(t => t.position), showSide) + ".";
            throw new DiskError(sectorText);
        }
        const sector = floppy.hasSectorData(position) ? floppy.readSector(position) : undefined;
        if (sector === undefined || sector.data.length === 0) {
            throw new DiskError("Can't write " + sectorRunToString(
                {cylinder: position.cylinderNumber, side: position.side, first: position.sectorNumber,
                    last: position.sectorNumber}, showSide) + ": it has no data field.");
        }
        targets.push({position, size: sector.data.length});
        remaining -= sector.data.length;
        first = false;
        if (remaining <= 0) {
            break;
        }

        // Find the next sector in the DOS's order.
        const next = track.sectorNumbers.find(n => n > position.sectorNumber);
        if (next !== undefined) {
            position = track.sectorPosition(next);
            continue;
        }
        let side = position.side + 1;
        let cylinder = position.cylinderNumber;
        if (side >= geometry.sideCount) {
            side = 0;
            cylinder += 1;
        }
        if (cylinder >= geometry.cylinderCount) {
            throw new DiskError("The data doesn't fit: it runs off the end of the disk, which has " +
                pluralizeWithCount(geometry.cylinderCount, "cylinder") + ", after " +
                describeSectorRuns(targets.map(t => t.position), showSide) + ".");
        }
        const nextTrack = geometry.trackMap.get(SectorPosition.make(cylinder, side, 0).trackPosition.key());
        if (nextTrack === undefined) {
            throw new DiskError("The data runs onto cylinder " + cylinder + (showSide ? " side " + side : "") +
                ", which isn't on the image, after " + describeSectorRuns(targets.map(t => t.position), showSide) + ".");
        }
        position = nextTrack.sectorPosition(nextTrack.sectorNumbers[0]);
    }
    return targets;
}

/**
 * Write bytes to raw sectors of the session's floppy, from a given sector on, without touching the file system's
 * records. Each sector takes as many bytes as it holds, in the order the DOS fills a disk (see
 * {@link findTargets}), and the last is padded with zeros. On a TRSDOS-family disk only the sectors of the boot
 * granule (or BOOT/SYS's), granules that the GAT says are used but no file claims, and sectors that no granule
 * covers may be written, unless the session is forced, in which case each other sector is warned about. A disk with
 * a CP/M, MNFS, or other file system is refused unless forced, and one with no file system takes the bytes
 * anywhere. The write counts as a change to the disk, and the file system is decoded again afterward.
 *
 * @param session the open disk, which must be a floppy.
 * @param bytes the bytes to place, at least one.
 * @param start the first sector to write, which must be on the image.
 * @return what was written, and warnings for the user.
 * @throws DiskError if there are no bytes, the sectors can't be found or written, the image is write-protected
 * or the disk's file system is in the way and the session isn't forced.
 */
export function placeBytes(session: DiskSession, bytes: Uint8Array, start: SectorPosition): PlaceResult {
    if (bytes.length === 0) {
        throw new DiskError("There are no bytes to place.");
    }

    const floppy = session.floppy;
    const geometry = floppy.getGeometry();
    const showSide = geometry.sideCount > 1;
    const targets = findTargets(floppy, start, bytes.length);
    const targetsText = describeSectorRuns(targets.map(target => target.position), showSide);
    const force = session.forced;
    const warnings: string[] = [];

    // Decide whether the file system allows the write.
    const before = session.fileSystem;
    if (before instanceof Trsdos) {
        const problems = findTrsdosProblems(session, targets, showSide);
        if (typeof problems === "string") {
            if (!force) {
                throw new DiskError("Can't tell what the DOS uses " + targetsText + " for: " + problems +
                    " Use --force to write anyway.");
            }
            warnings.push("Can't tell what the DOS uses " + targetsText + " for (" + problems.replace(/\.$/, "") +
                "), so writing anyway.");
        } else if (problems.length > 0) {
            if (!force) {
                throw new DiskError("Can't place the data there. " + sentencesToString(problems) +
                    " Use --force to write anyway.");
            }
            for (const problem of problems.slice(0, MAX_PROBLEMS_LISTED)) {
                warnings.push("Writing anyway (--force): " + problem + ".");
            }
            if (problems.length > MAX_PROBLEMS_LISTED) {
                warnings.push("And " + (problems.length - MAX_PROBLEMS_LISTED).toLocaleString() + " more like it.");
            }
        }
    } else if (before !== undefined) {
        if (!force) {
            throw new DiskError("Can't tell what the DOS uses " + targetsText + " for on a " + before.nameAndVersion +
                " disk. Use --force to write anyway.");
        }
        warnings.push("Writing anyway (--force): can't tell what the " + before.nameAndVersion + " file system uses " +
            targetsText + " for.");
    }

    // Cut the bytes into sectors.
    const sectorData: Uint8Array[] = [];
    let offset = 0;
    for (const target of targets) {
        const data = new Uint8Array(target.size);
        data.set(bytes.subarray(offset, offset + target.size));
        sectorData.push(data);
        offset += target.size;
    }

    // The DOS finds its directory from the boot sector, which the write may be replacing.
    const bootTrack = geometry.bootTrack;
    if (before instanceof Trsdos && bootTrack !== undefined) {
        const bootPosition = bootTrack.firstSectorPosition();
        const index = targets.findIndex(target => target.position.equals(bootPosition));
        const oldBoot = floppy.readSector(bootPosition);
        if (index >= 0 && oldBoot !== undefined) {
            const hadDirectory = bootSectorDirLump(oldBoot.data) === before.dirLumpNumber;
            const hasDirectory = bootSectorDirLump(sectorData[index]) === before.dirLumpNumber;
            if (hadDirectory && !hasDirectory) {
                warnings.push("The new boot sector doesn't point to the directory, which is on " + before.lumpTerm +
                    " " + before.dirLumpNumber + ". The DOS won't find its directory unless byte 1 of the boot " +
                    "sector stays 0xFE and byte 2 holds the directory's " + before.lumpTerm + ".");
            }
        }
    }

    session.changeSectors(overlay => {
        targets.forEach((target, i) => {
            overlay.writeSector(target.position, sectorData[i]);
        });
    });

    // Say if the disk reads differently now. The DOS's name and release are often inferred from the boot sector,
    // which a new boot loader replaces, so only a change of layout counts: another kind of file system, another
    // TRSDOS layout, or the directory somewhere else.
    const after = session.fileSystem;
    if (before !== undefined) {
        if (after === undefined) {
            warnings.push("The disk's file system (" + before.nameAndVersion + ") isn't recognized anymore.");
        } else {
            let sameLayout: boolean;
            if (before instanceof Trsdos && after instanceof Trsdos) {
                sameLayout = before.version === after.version && before.dirLumpNumber === after.dirLumpNumber;
            } else {
                sameLayout = before.constructor === after.constructor;
            }
            if (!sameLayout) {
                const directoryText = after instanceof Trsdos ?
                    ", with its directory on " + after.lumpTerm + " " + after.dirLumpNumber : "";
                warnings.push("The disk used to read as " + before.nameAndVersion + " and now reads as " +
                    after.nameAndVersion + directoryText + ".");
            }
        }
    }

    return {sectors: targets.map(target => target.position), byteCount: bytes.length, warnings};
}
