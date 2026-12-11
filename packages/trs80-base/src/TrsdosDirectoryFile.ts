import {AbstractTrs80File} from "./Trs80File.js";
import {ProgramAnnotation} from "./ProgramAnnotation.js";
import {BYTES_PER_SECTOR} from "./FloppyDisk.js";
import {DIR_SYS_RAW_FILENAME, isDirSysHitHash, rawFilenameToFilename} from "./Trsdos.js";

// The GAT is the directory's first sector and the HIT its second. The entries follow.
const GAT_SECTOR = 0;
const HIT_SECTOR = 1;
const FIRST_ENTRY_SECTOR = 2;
const ENTRY_SIZE = 32;
const ENTRIES_PER_SECTOR = BYTES_PER_SECTOR/ENTRY_SIZE;
// The HIT has a byte for 32 sectors of entries at most.
const MAX_ENTRY_SECTORS = 32;

// Byte 0 of an entry: the entry is in use, and it's an extension of another entry.
const ENTRY_IN_USE = 0x10;
const ENTRY_IS_EXTENDED = 0x80;
// Where an entry keeps its name, eight characters and three, padded with spaces.
const ENTRY_NAME_OFFSET = 5;
const ENTRY_NAME_LENGTH = 11;

/**
 * The directory of a disk in the TRSDOS 2.3 layout (TRSDOS 2.x and 6, LDOS, NEWDOS/80, DOSPLUS,
 * MultiDOS and the rest), as the file that the DOS lists it as: DIR/SYS. Its bytes are the GAT,
 * the HIT, and the sectors of directory entries.
 */
export class TrsdosDirectoryFile extends AbstractTrs80File {
    public readonly className = "TrsdosDirectoryFile";
    /**
     * How many of the directory's entries are in use, extensions of other entries included.
     */
    public readonly entryCount: number;

    /**
     * @param binary the file's bytes: the GAT, the HIT, and the entry sectors.
     * @param annotations what each part of the bytes is, for hex dumps.
     * @param entryCount how many entries are in use, extensions included.
     */
    constructor(binary: Uint8Array, annotations: ProgramAnnotation[], entryCount: number) {
        super(binary, undefined, annotations);
        this.entryCount = entryCount;
    }

    /**
     * Calls it a directory file, as the DOS lists it, rather than a sector or a whole track.
     */
    public getDescription(): string {
        return "Directory file";
    }
}

/**
 * The raw name in the entry at the given offset.
 */
function rawFilenameAt(binary: Uint8Array, offset: number): string {
    let name = "";
    for (let i = 0; i < ENTRY_NAME_LENGTH; i++) {
        name += String.fromCharCode(binary[offset + ENTRY_NAME_OFFSET + i]);
    }
    return name;
}

/**
 * Decode a file as the directory of a TRSDOS 2.3 layout disk. A directory has nothing like a magic
 * number, but it does describe itself: one of its entries is in use, is named DIR/SYS, and has
 * the hash of that name in its byte of the HIT. No other file passes that by accident. Like
 * decodeBootSector(), this should only be called with files that have a .SYS extension.
 */
export function decodeTrsdosDirectoryFile(binary: Uint8Array): TrsdosDirectoryFile | undefined {
    // Only whole sectors are entries. DIR/SYS's entry sometimes gives it a size that isn't a
    // whole number of sectors, so a partial last sector is ignored, not refused.
    const sectorCount = Math.floor(binary.length/BYTES_PER_SECTOR);
    if (sectorCount <= FIRST_ENTRY_SECTOR) {
        return undefined;
    }

    const entrySectorCount = Math.min(sectorCount - FIRST_ENTRY_SECTOR, MAX_ENTRY_SECTORS);
    const entryAnnotations: ProgramAnnotation[] = [];
    let foundItself = false;
    let entryCount = 0;

    for (let sector = 0; sector < entrySectorCount; sector++) {
        for (let entry = 0; entry < ENTRIES_PER_SECTOR; entry++) {
            const offset = (FIRST_ENTRY_SECTOR + sector)*BYTES_PER_SECTOR + entry*ENTRY_SIZE;
            const flags = binary[offset];
            if ((flags & ENTRY_IN_USE) === 0) {
                continue;
            }

            entryCount += 1;
            if ((flags & ENTRY_IS_EXTENDED) !== 0) {
                entryAnnotations.push(new ProgramAnnotation("Extension of another entry", offset, offset + ENTRY_SIZE));
                continue;
            }

            const rawFilename = rawFilenameAt(binary, offset);
            entryAnnotations.push(new ProgramAnnotation("Entry for " + rawFilenameToFilename(rawFilename, "/"), offset, offset + ENTRY_SIZE));

            // The entry's byte in the HIT is at its directory entry code: the entry's number in
            // its sector in the top three bits, the sector in the rest.
            const hitHash = binary[HIT_SECTOR*BYTES_PER_SECTOR + ((entry << 5) | sector)];
            if (rawFilename === DIR_SYS_RAW_FILENAME && isDirSysHitHash(hitHash)) {
                foundItself = true;
            }
        }
    }

    if (!foundItself) {
        return undefined;
    }

    const annotations = [
        new ProgramAnnotation("Granule allocation table (GAT)", GAT_SECTOR*BYTES_PER_SECTOR, (GAT_SECTOR + 1)*BYTES_PER_SECTOR),
        new ProgramAnnotation("Hash index table (HIT)", HIT_SECTOR*BYTES_PER_SECTOR, (HIT_SECTOR + 1)*BYTES_PER_SECTOR),
        ... entryAnnotations,
    ];

    return new TrsdosDirectoryFile(binary, annotations, entryCount);
}
