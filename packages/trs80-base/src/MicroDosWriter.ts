/**
 * Writing Percom MicroDOS disks (the Model I layout, with a directory in absolute sectors 20-29). See "Writing
 * Percom MicroDOS" in FLOPPY_FORMATS.md.
 *
 * MicroDOS's own file manager (FILEMGR, a BASIC program on every system disk) is the model: it keeps up to 50
 * entries in directory order, ends them with an entry named "%%%%%%%%%%", deletes an entry by moving the ones
 * after it up, and leaves the sectors themselves alone. It tracks no free space (the user types the first and
 * last sector of a new file), so the writer finds room between the files that the directory lists.
 */

import {concatByteArrays} from "teamten-ts-utils";
import {assertNever} from "z80-base";
import {BASIC_HEADER_BYTE} from "./Basic.js";
import {isPrintable} from "./DiskUtils.js";
import {type SectorPosition} from "./FloppyDisk.js";
import {
    decodeMicroDos,
    MICRODOS_DIR_END_NAME,
    MICRODOS_DIR_ENTRIES_PER_SECTOR,
    MICRODOS_DIR_ENTRY_SIZE,
    MICRODOS_DIR_FIRST_SECTOR,
    MICRODOS_DIR_SECTOR_COUNT,
    MICRODOS_DIR_SECTOR_COUNT_BYTE,
    MICRODOS_MAX_SECTOR_DATA,
    MICRODOS_NAME_LENGTH,
    MICRODOS_REMARK_LENGTH,
    MICRODOS_SECTOR_SIZE,
    MicroDos,
    MicroDosFileType,
    microDosFileTypeToLetter,
    MicroDosLayout,
    microDosSectorPosition,
    microDosSectorsPerTrack,
} from "./MicroDos.js";
import {findWritableSector, type SectorOverlay} from "./SectorOverlay.js";

// Entries the directory holds: ten sectors of five.
const DIR_ENTRY_CAPACITY = MICRODOS_DIR_SECTOR_COUNT*MICRODOS_DIR_ENTRIES_PER_SECTOR;

// Files the directory can list and still end with the "%%%%%%%%%%" entry. FILEMGR stops adding at 49 and then
// writes no end entry, which leaves the 50th slot as whatever it held; we always write the end entry.
export const MICRODOS_MAX_FILES = DIR_ENTRY_CAPACITY - 1;

// The sectors that every MicroDOS disk keeps for the DOS (0-19) and the directory (20-29), listed or not.
export const MICRODOS_RESERVED_SECTOR_COUNT = MICRODOS_DIR_FIRST_SECTOR + MICRODOS_DIR_SECTOR_COUNT;

/**
 * Why the writer refused.
 */
export enum MicroDosWriteErrorKind {
    // The name or remark isn't one that MicroDOS allows.
    BAD_NAME,
    // A file by that name is already on the disk.
    EXISTS,
    // No such file.
    NOT_FOUND,
    // No room for the file, or no free directory entry.
    FULL,
    // The disk can't be written as it is.
    READ_ONLY,
    // The change didn't read back as written.
    VERIFY,
}

/**
 * A refusal from {@link MicroDosWriter}. The message is suitable for showing to a user.
 */
export class MicroDosWriteError extends Error {
    public readonly kind: MicroDosWriteErrorKind;

    constructor(message: string, kind: MicroDosWriteErrorKind) {
        super(message);
        this.name = "MicroDosWriteError";
        this.kind = kind;
    }
}

/**
 * A directory entry as the writer keeps it.
 */
export interface MicroDosWriterEntry {
    readonly name: string;
    readonly firstSector: number;
    readonly lastSector: number;
    readonly type: MicroDosFileType;
    readonly remark: string;
}

/**
 * Why the name can't be a MicroDOS filename, or undefined if it can. FILEMGR takes up to ten characters of
 * anything; we also refuse what couldn't be typed back at its prompt (a leading or trailing space, a comma or
 * quote, lower case) and the end-of-directory name.
 */
export function microDosNameProblem(name: string): string | undefined {
    if (name.length === 0 || name.length > MICRODOS_NAME_LENGTH) {
        return `A MicroDOS filename has 1 to ${MICRODOS_NAME_LENGTH} characters, so "${name}" can't be one`;
    }
    if (!isPrintable(name) || name !== name.trim() || /[,"a-z]/.test(name)) {
        return `"${name}" can't be a MicroDOS filename: use upper case letters, digits and punctuation other ` +
            "than a comma or quote, with no space at either end";
    }
    if (name === MICRODOS_DIR_END_NAME) {
        return `"${name}" marks the end of a MicroDOS directory, so it can't be a filename`;
    }
    return undefined;
}

/**
 * A MicroDOS filename made from a host filename: the part before the extension, in upper case, without the
 * characters that a MicroDOS name can't have, cut to ten characters. Undefined if nothing is left.
 */
export function microDosNameFromHost(hostName: string): string | undefined {
    const base = hostName.replace(/^.*[\\/]/, "");
    const dot = base.lastIndexOf(".");
    const stem = dot > 0 ? base.substring(0, dot) : base;
    const name = stem.toUpperCase().replace(/[^\x21-\x7E]|[,"]/g, "").substring(0, MICRODOS_NAME_LENGTH);
    return name === "" || microDosNameProblem(name) !== undefined ? undefined : name;
}

/**
 * The sectors that a file's contents take, each 256 bytes: a count byte, then up to 255 bytes of data, then
 * zeros. A program's 0xFF BASIC header isn't stored. An empty file takes one sector with a count of 0, which
 * MicroDOS reads as holding nothing.
 */
export function microDosFileSectors(contents: Uint8Array, type: MicroDosFileType): Uint8Array[] {
    const stored = type === MicroDosFileType.PROGRAM && contents.length > 0 && contents[0] === BASIC_HEADER_BYTE ?
        contents.subarray(1) : contents;
    const sectors: Uint8Array[] = [];
    for (let offset = 0; offset < stored.length || sectors.length === 0; offset += MICRODOS_MAX_SECTOR_DATA) {
        const chunk = stored.subarray(offset, offset + MICRODOS_MAX_SECTOR_DATA);
        const sector = new Uint8Array(MICRODOS_SECTOR_SIZE);
        sector[0] = chunk.length;
        sector.set(chunk, 1);
        sectors.push(sector);
    }
    return sectors;
}

/**
 * The type that a host file's contents are stored as: a program if it's a tokenized BASIC file (it starts with
 * 0xFF), otherwise data.
 */
export function microDosTypeForContents(contents: Uint8Array): MicroDosFileType {
    return contents.length > 0 && contents[0] === BASIC_HEADER_BYTE ? MicroDosFileType.PROGRAM : MicroDosFileType.DATA;
}

/**
 * What the caller may choose when writing a file.
 */
export interface MicroDosWriteFileOptions {
    /** The file's type. The default is from the contents ({@link microDosTypeForContents}). */
    type?: MicroDosFileType | undefined;
    /** The remark, up to 30 characters. The default is the old file's when replacing, otherwise none. */
    remark?: string | undefined;
    /** Whether a file of the same name may be replaced. The default is no. */
    replace?: boolean | undefined;
}

/**
 * Changes a Model I MicroDOS disk through a {@link SectorOverlay}. Nothing reaches the disk until the caller
 * commits the overlay, which it should do only after {@link flush} has verified the result.
 */
export class MicroDosWriter {
    public readonly microDos: MicroDos;
    private readonly overlay: SectorOverlay;
    private readonly sectorCount: number;
    // The directory as it will be written, in order.
    private readonly entries: MicroDosWriterEntry[];
    // What each file written by this writer must read back as, by name.
    private readonly written = new Map<string, Uint8Array>();
    private changed = false;

    private constructor(overlay: SectorOverlay, microDos: MicroDos) {
        this.overlay = overlay;
        this.microDos = microDos;
        this.sectorCount = microDos.getSectorCount();
        this.entries = microDos.files.map(file => ({
            name: file.name,
            firstSector: file.firstSector,
            lastSector: file.lastSector,
            type: file.type,
            remark: file.remark,
        }));
    }

    /**
     * Open the MicroDOS disk on the overlay for writing.
     *
     * @throws MicroDosWriteError if it isn't a Model I MicroDOS disk with a directory, or its files overlap,
     * which writing would make worse.
     */
    public static open(overlay: SectorOverlay): MicroDosWriter {
        const microDos = decodeMicroDos(overlay);
        if (microDos === undefined) {
            throw new MicroDosWriteError("This isn't a MicroDOS disk with a directory", MicroDosWriteErrorKind.READ_ONLY);
        }
        if (microDos.layout !== MicroDosLayout.MODEL_I) {
            throw new MicroDosWriteError(microDosLayoutWriteProblem(microDos)!, MicroDosWriteErrorKind.READ_ONLY);
        }
        const overlap = findMicroDosOverlap(microDos.files);
        if (overlap !== undefined) {
            throw new MicroDosWriteError(overlap, MicroDosWriteErrorKind.READ_ONLY);
        }
        return new MicroDosWriter(overlay, microDos);
    }

    /**
     * The directory as it stands, in order.
     */
    public getEntries(): readonly MicroDosWriterEntry[] {
        return this.entries;
    }

    /**
     * The entry with this name, or undefined.
     */
    public find(name: string): MicroDosWriterEntry | undefined {
        return this.entries.find(entry => entry.name === name);
    }

    /**
     * Whether anything has been changed.
     */
    public hasChanges(): boolean {
        return this.changed;
    }

    /**
     * Write a file. A new one gets the next directory entry; a replaced one keeps its entry's place. Its sectors
     * are the first run of free ones that holds it, starting on a track if one does (Percom's own files all do),
     * where free means not in the DOS's or the directory's sectors and not in any file's, its own old ones
     * included when it replaces itself. Sectors that can't be written are passed over.
     *
     * @throws MicroDosWriteError if the name or remark isn't allowed, the file exists and options.replace isn't
     * set, the directory is full, or no run of free sectors is long enough.
     */
    public writeFile(name: string, contents: Uint8Array, options: MicroDosWriteFileOptions = {}): MicroDosWriterEntry {
        const nameProblem = microDosNameProblem(name);
        if (nameProblem !== undefined) {
            throw new MicroDosWriteError(nameProblem, MicroDosWriteErrorKind.BAD_NAME);
        }
        const index = this.entries.findIndex(entry => entry.name === name);
        if (index >= 0 && options.replace !== true) {
            throw new MicroDosWriteError(name + " is already on the disk", MicroDosWriteErrorKind.EXISTS);
        }
        if (index < 0 && this.entries.length >= MICRODOS_MAX_FILES) {
            throw new MicroDosWriteError(`The directory is full (${MICRODOS_MAX_FILES} files)`,
                MicroDosWriteErrorKind.FULL);
        }
        const remark = options.remark ?? (index >= 0 ? this.entries[index].remark : "");
        if (remark.length > MICRODOS_REMARK_LENGTH || !isPrintable(remark)) {
            throw new MicroDosWriteError(`A MicroDOS remark has up to ${MICRODOS_REMARK_LENGTH} printable characters`,
                MicroDosWriteErrorKind.BAD_NAME);
        }

        const type = options.type ?? microDosTypeForContents(contents);
        const sectors = microDosFileSectors(contents, type);
        const others = this.entries.filter((_entry, i) => i !== index);
        const firstSector = this.findFreeRun(sectors.length, others);
        if (firstSector === undefined) {
            throw new MicroDosWriteError(`There's no run of ${sectors.length} free sectors for ${name}`,
                MicroDosWriteErrorKind.FULL);
        }
        sectors.forEach((sector, i) =>
            this.writeSector(microDosSectorPosition(MicroDosLayout.MODEL_I, firstSector + i), sector));

        const entry: MicroDosWriterEntry = {
            name,
            firstSector,
            lastSector: firstSector + sectors.length - 1,
            type,
            remark,
        };
        if (index >= 0) {
            this.entries[index] = entry;
        } else {
            this.entries.push(entry);
        }
        this.written.set(name, readBackForm(contents, type));
        this.changed = true;
        return entry;
    }

    /**
     * Remove a file's directory entry, moving the ones after it up, as FILEMGR does. Its sectors aren't changed.
     *
     * @throws MicroDosWriteError if there's no such file, or it's the DOS or the directory.
     */
    public kill(name: string): void {
        const index = this.requireIndex(name);
        const entry = this.entries[index];
        if (entry.firstSector < MICRODOS_RESERVED_SECTOR_COUNT) {
            throw new MicroDosWriteError(name + " is part of MicroDOS, so it can't be removed",
                MicroDosWriteErrorKind.READ_ONLY);
        }
        this.entries.splice(index, 1);
        this.written.delete(name);
        this.changed = true;
    }

    /**
     * Rename a file.
     *
     * @throws MicroDosWriteError if there's no such file, the new name isn't allowed, or a file has it already.
     */
    public rename(name: string, newName: string): void {
        const index = this.requireIndex(name);
        const nameProblem = microDosNameProblem(newName);
        if (nameProblem !== undefined) {
            throw new MicroDosWriteError(nameProblem, MicroDosWriteErrorKind.BAD_NAME);
        }
        if (newName !== name && this.find(newName) !== undefined) {
            throw new MicroDosWriteError(newName + " is already on the disk", MicroDosWriteErrorKind.EXISTS);
        }
        this.entries[index] = {...this.entries[index], name: newName};
        const written = this.written.get(name);
        if (written !== undefined) {
            this.written.delete(name);
            this.written.set(newName, written);
        }
        this.changed = true;
    }

    /**
     * Write the directory, then check that the overlay decodes to exactly the directory and contents intended.
     *
     * @return the file system as it reads on the overlay.
     * @throws MicroDosWriteError if it doesn't read back as written.
     */
    public flush(): MicroDos {
        this.writeDirectory();

        const result = decodeMicroDos(this.overlay);
        if (result === undefined || result.layout !== MicroDosLayout.MODEL_I) {
            throw new MicroDosWriteError("After the change, the disk doesn't read as a MicroDOS disk",
                MicroDosWriteErrorKind.VERIFY);
        }
        if (result.files.length !== this.entries.length) {
            throw new MicroDosWriteError("After the change, the directory doesn't list the files intended",
                MicroDosWriteErrorKind.VERIFY);
        }
        result.files.forEach((file, i) => {
            const entry = this.entries[i];
            if (file.name !== entry.name || file.firstSector !== entry.firstSector ||
                file.lastSector !== entry.lastSector || file.type !== entry.type || file.remark !== entry.remark) {

                throw new MicroDosWriteError(`After the change, ${entry.name}'s directory entry doesn't read back`,
                    MicroDosWriteErrorKind.VERIFY);
            }
            const expected = this.written.get(file.name);
            if (expected !== undefined && !bytesEqual(result.readFile(file), expected)) {
                throw new MicroDosWriteError(`After the change, ${file.name} doesn't read back as written`,
                    MicroDosWriteErrorKind.VERIFY);
            }
        });
        // The files that weren't written must read as they did.
        for (const file of this.microDos.files) {
            if (this.written.has(file.name)) {
                continue;
            }
            const now = result.files.find(other => other.name === file.name);
            if (now !== undefined && !bytesEqual(result.readFile(now), this.microDos.readFile(file))) {
                throw new MicroDosWriteError(`After the change, ${file.name} doesn't read as it did`,
                    MicroDosWriteErrorKind.VERIFY);
            }
        }
        return result;
    }

    /**
     * The index of the named entry.
     *
     * @throws MicroDosWriteError if there's none.
     */
    private requireIndex(name: string): number {
        const index = this.entries.findIndex(entry => entry.name === name);
        if (index < 0) {
            throw new MicroDosWriteError(name + " isn't on the disk", MicroDosWriteErrorKind.NOT_FOUND);
        }
        return index;
    }

    /**
     * The first sector of a run of free sectors of the length that can all be written, preferring one that starts
     * on a track, or undefined if there's none.
     */
    private findFreeRun(length: number, entries: readonly MicroDosWriterEntry[]): number | undefined {
        const used = new Array<boolean>(this.sectorCount).fill(false);
        for (let sector = 0; sector < Math.min(MICRODOS_RESERVED_SECTOR_COUNT, this.sectorCount); sector++) {
            used[sector] = true;
        }
        for (const entry of entries) {
            for (let sector = entry.firstSector; sector <= entry.lastSector && sector < this.sectorCount; sector++) {
                used[sector] = true;
            }
        }
        const fits = (first: number): boolean => {
            if (first + length > this.sectorCount) {
                return false;
            }
            for (let sector = first; sector < first + length; sector++) {
                const position = microDosSectorPosition(MicroDosLayout.MODEL_I, sector);
                if (used[sector] ||
                    typeof findWritableSector(this.overlay, position, MICRODOS_SECTOR_SIZE) === "string") {

                    return false;
                }
            }
            return true;
        };
        // New files start on a track if they can, as every file on Percom's own disks does. The reserved sectors
        // end on a track boundary.
        const trackSpan = microDosSectorsPerTrack(MicroDosLayout.MODEL_I);
        for (let first = MICRODOS_RESERVED_SECTOR_COUNT; first < this.sectorCount; first += trackSpan) {
            if (fits(first)) {
                return first;
            }
        }
        for (let first = MICRODOS_RESERVED_SECTOR_COUNT; first < this.sectorCount; first++) {
            if (fits(first)) {
                return first;
            }
        }
        return undefined;
    }

    /**
     * Write a sector to the overlay.
     *
     * @throws MicroDosWriteError if the sector can't be written.
     */
    private writeSector(position: SectorPosition, data: Uint8Array): void {
        const existing = findWritableSector(this.overlay, position, data.length);
        if (typeof existing === "string") {
            throw new MicroDosWriteError(`Cylinder ${position.cylinderNumber}, side ${position.side}, sector ` +
                `${position.sectorNumber} can't be written: ${existing}`, MicroDosWriteErrorKind.READ_ONLY);
        }
        this.overlay.writeSector(position, data);
    }

    /**
     * Write the entries and the end entry into the directory sectors. As FILEMGR does, each sector keeps its
     * count byte (225) and every byte past the end entry's name as it was, so a slot past the end keeps its old
     * contents; only the slots up to the end entry change.
     */
    private writeDirectory(): void {
        const sectors: Uint8Array[] = [];
        for (let i = 0; i < MICRODOS_DIR_SECTOR_COUNT; i++) {
            const position = microDosSectorPosition(MicroDosLayout.MODEL_I, MICRODOS_DIR_FIRST_SECTOR + i);
            const sector = this.overlay.readSector(position);
            if (sector === undefined) {
                throw new MicroDosWriteError("A directory sector can't be read", MicroDosWriteErrorKind.READ_ONLY);
            }
            const data = new Uint8Array(MICRODOS_SECTOR_SIZE);
            data.set(sector.data.subarray(0, MICRODOS_SECTOR_SIZE));
            data[0] = MICRODOS_DIR_SECTOR_COUNT_BYTE;
            sectors.push(data);
        }
        const slot = (i: number): Uint8Array => {
            const offset = 1 + (i % MICRODOS_DIR_ENTRIES_PER_SECTOR)*MICRODOS_DIR_ENTRY_SIZE;
            return sectors[Math.floor(i/MICRODOS_DIR_ENTRIES_PER_SECTOR)].subarray(offset, offset + MICRODOS_DIR_ENTRY_SIZE);
        };
        this.entries.forEach((entry, i) => slot(i).set(encodeEntry(entry)));
        // The end entry: FILEMGR sets only its name.
        slot(this.entries.length).set(textBytes(MICRODOS_DIR_END_NAME, MICRODOS_NAME_LENGTH), 0);
        sectors.forEach((data, i) =>
            this.writeSector(microDosSectorPosition(MicroDosLayout.MODEL_I, MICRODOS_DIR_FIRST_SECTOR + i), data));
    }
}

/**
 * Why the disk's layout can't be written, or undefined if it can.
 */
export function microDosLayoutWriteProblem(microDos: MicroDos): string | undefined {
    switch (microDos.layout) {
        case MicroDosLayout.MODEL_I:
            return undefined;
        case MicroDosLayout.OS_80_III:
            return `Writing ${microDos.nameAndVersion} disks isn't supported: the file list is the DATA lines of ` +
                `${microDos.fileListProgram?.name ?? "the file manager"}, a BASIC program.`;
        default:
            assertNever(microDos.layout);
    }
}

/**
 * A description of the first two files whose sectors overlap, or undefined if none do.
 */
export function findMicroDosOverlap(files: readonly {name: string, firstSector: number, lastSector: number}[]):
    string | undefined {

    for (let i = 0; i < files.length; i++) {
        for (let j = i + 1; j < files.length; j++) {
            const a = files[i];
            const b = files[j];
            if (a.firstSector <= b.lastSector && b.firstSector <= a.lastSector) {
                return `${a.name} (sectors ${a.firstSector}-${a.lastSector}) and ${b.name} ` +
                    `(${b.firstSector}-${b.lastSector}) share sectors, so nothing will be written to the disk.`;
            }
        }
    }
    return undefined;
}

/**
 * What MicroDos.readFile() returns for a file written with these contents: a program always starts with the
 * BASIC header.
 */
function readBackForm(contents: Uint8Array, type: MicroDosFileType): Uint8Array {
    if (type === MicroDosFileType.PROGRAM && (contents.length === 0 || contents[0] !== BASIC_HEADER_BYTE)) {
        return concatByteArrays([new Uint8Array([BASIC_HEADER_BYTE]), contents]);
    }
    return contents;
}

/**
 * The text as Latin-1 bytes, padded with spaces to the length.
 */
function textBytes(text: string, length: number): Uint8Array {
    const bytes = new Uint8Array(length).fill(0x20);
    for (let i = 0; i < text.length && i < length; i++) {
        bytes[i] = text.charCodeAt(i);
    }
    return bytes;
}

/**
 * A directory entry's 45 bytes: the name padded with spaces, the first and last sector (little-endian), the
 * type letter, and the remark padded with spaces, as FILEMGR's LSET makes them.
 */
function encodeEntry(entry: MicroDosWriterEntry): Uint8Array {
    const bytes = new Uint8Array(MICRODOS_DIR_ENTRY_SIZE);
    bytes.set(textBytes(entry.name, MICRODOS_NAME_LENGTH), 0);
    bytes[10] = entry.firstSector & 0xFF;
    bytes[11] = entry.firstSector >> 8;
    bytes[12] = entry.lastSector & 0xFF;
    bytes[13] = entry.lastSector >> 8;
    bytes[14] = microDosFileTypeToLetter(entry.type).charCodeAt(0);
    bytes.set(textBytes(entry.remark, MICRODOS_REMARK_LENGTH), 15);
    return bytes;
}

/**
 * Whether the two arrays hold the same bytes.
 */
function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
    return a.length === b.length && a.every((value, i) => value === b[i]);
}
