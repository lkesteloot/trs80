import {assertNever} from "z80-base";
import {DosFamily, type DosVersion} from "./DosName.js";
import {BYTES_PER_SECTOR} from "./FloppyDisk.js";
import {findWritableSector} from "./SectorOverlay.js";
import type {Trsdos} from "./Trsdos.js";
import {multidos4ReservedDecs, multidosReservedDecs} from "./TrsdosMultidos.js";
import {newdos80IsSystemDisk, newdos80IsVersion1} from "./TrsdosNewdos80.js";
import {TrsdosRuleSet} from "./TrsdosRuleSet.js";

/**
 * The number of directory sectors whose entries 0 and 1 hold system files in the 2.3 family.
 */
const SYSTEM_FILE_SECTOR_COUNT = 8;

/**
 * The number of entries at the start of each of those sectors that the system files use.
 */
const SYSTEM_FILE_ENTRIES_PER_SECTOR = 2;

/**
 * The number of directory sectors whose entry 0 holds a DOSPLUS IV system file (BOOT/SYS, DIR/SYS, and
 * SYS0-SYS13).
 */
const DOSPLUS_IV_SYSTEM_FILE_SECTOR_COUNT = 16;

/**
 * The GAT byte that holds TRSDOS 6's disk flags, and the flag that marks a data disk. See "GAT bytes
 * 0xCB-0xCD" in FLOPPY_FORMATS.md.
 */
const GAT_FLAGS_OFFSET = 0xCD;
const GAT_DATA_DISK_FLAG = 0x80;

/**
 * Whether a disk's GAT says it's a TRSDOS 6 data disk (bit 7 of byte 0xCD). A GAT that can't be read
 * counts as a system disk, which reserves more slots.
 */
function isTrsdos6DataDisk(trsdos: Trsdos): boolean {
    const gatSector = trsdos.disk.readSector(trsdos.getGatPosition());
    if (gatSector === undefined) {
        return false;
    }
    return ((gatSector.data[GAT_FLAGS_OFFSET] ?? 0) & GAT_DATA_DISK_FLAG) !== 0;
}

/**
 * The DECs of entries 0 and 1 of the first eight directory sectors: the 16 slots that the 2.3
 * family's system files occupy.
 */
function systemFileDecs(trsdos: Trsdos): number[] {
    const decs: number[] = [];
    for (let entryIndex = 0; entryIndex < SYSTEM_FILE_ENTRIES_PER_SECTOR; entryIndex++) {
        for (let sectorIndex = 0; sectorIndex < SYSTEM_FILE_SECTOR_COUNT; sectorIndex++) {
            decs.push(trsdos.dirEntryToHitNumber(sectorIndex, entryIndex));
        }
    }
    return decs;
}

/**
 * The DECs that DOSPLUS IV's system files occupy, or might: entry 0 of the first sixteen directory sectors
 * (BOOT/SYS at 0x00, DIR/SYS at 0x01, SYS0-SYS13 at 0x02-0x0F), and entry 1 of the first eight (SYS14-SYS16
 * at 0x20-0x22, and the five after them, which the LDOS line also keeps for system files). See "Writing
 * DOSPLUS IV" in FLOPPY_FORMATS.md.
 */
function dosplusIvSystemFileDecs(trsdos: Trsdos): number[] {
    const decs = systemFileDecs(trsdos);
    for (const {sectorIndex} of trsdos.getDirSectors()) {
        if (sectorIndex >= SYSTEM_FILE_SECTOR_COUNT && sectorIndex < DOSPLUS_IV_SYSTEM_FILE_SECTOR_COUNT) {
            decs.push(trsdos.dirEntryToHitNumber(sectorIndex, 0));
        }
    }
    return decs;
}

/**
 * The number of system files that DOSPLUS 3.5 has: BOOT/SYS, DIR/SYS and SYS0-SYS16. No DOSPLUS 3 release has more.
 */
const DOSPLUS_MAX_SYSTEM_FILE_COUNT = 19;

/**
 * The number of system files that a DOSPLUS 3 release has, with BOOT/SYS and DIR/SYS, or the most that any has if we
 * don't know the release. See "System files sit at fixed DECs" in FLOPPY_FORMATS.md.
 */
function dosplusSystemFileCount(version: DosVersion): number {
    const match = /^3\.(\d)/.exec(version.text);
    switch (match === null ? undefined : match[1]) {
        case "1":
        case "2":
            // SYS0-SYS8.
            return 11;
        case "3":
            // SYS0-SYS13.
            return 16;
        case "4":
            // SYS0-SYS15.
            return 18;
        default:
            return DOSPLUS_MAX_SYSTEM_FILE_COUNT;
    }
}

/**
 * The DECs that DOSPLUS 3's system files occupy, or might, on a system disk. DOSPLUS gives them the directory's first
 * slots in order (BOOT/SYS, DIR/SYS, SYS0, SYS1, ...), going through entry 0 of every directory sector before entry 1
 * of any. So where SYS6/SYS and later ones are depends on the number of directory sectors: 0x20 on for the eight of a
 * single-density floppy, 0x08 on for the sixteen of a double-density one or the 30 or 32 of a hard disk partition. If
 * the disk holds a later system file than its release has, the slots up to that one are included.
 */
function dosplusSystemFileDecs(trsdos: Trsdos): number[] {
    const versions = trsdos.dosName.family === DosFamily.DOSPLUS ? trsdos.dosName.versions : [];
    let count = versions.length === 0 ? DOSPLUS_MAX_SYSTEM_FILE_COUNT :
        Math.max(...versions.map(version => dosplusSystemFileCount(version)));
    for (const slot of trsdos.getDirectory().slots) {
        const match = /^SYS(\d{1,2}) *SYS$/.exec(slot.dirEntry.rawFilename);
        if (match !== null && !slot.dirEntry.isExtendedEntry()) {
            // After BOOT/SYS and DIR/SYS.
            count = Math.max(count, Math.min(parseInt(match[1], 10) + 3, DOSPLUS_MAX_SYSTEM_FILE_COUNT));
        }
    }

    const decs: number[] = [];
    const sectorIndexes = [...trsdos.getDirSectors()].map(({sectorIndex}) => sectorIndex);
    for (let entryIndex = 0; entryIndex < trsdos.dirEntriesPerSector; entryIndex++) {
        for (const sectorIndex of sectorIndexes) {
            decs.push(trsdos.dirEntryToHitNumber(sectorIndex, entryIndex));
        }
    }
    return decs.slice(0, count);
}

/**
 * Whether the disk is DOSPLUS 4.0's, the Model I and III hard disk release. It's written under DOSPLUS 3's
 * rules, but keeps SYS0-SYS13 in DECs 0x02-0x0F as DOSPLUS IV does, so it reserves DOSPLUS IV's slots. See
 * "Writing DOSPLUS 4.0" in FLOPPY_FORMATS.md.
 */
function isDosplus4(trsdos: Trsdos): boolean {
    const name = trsdos.dosName;
    return name.family === DosFamily.DOSPLUS && name.versions.some(version => version.major() === 4);
}

/**
 * The number of a system file SYSn's row in NEWDOS/80's system slots: the entry index its DEC has in the first eight
 * directory sectors (SYS0-SYS5 row 0 after BOOT/SYS and DIR/SYS, SYS6-SYS13 row 1, SYS14-SYS21 row 2, SYS22-SYS29
 * row 3), or undefined if the raw name isn't SYS0/SYS to SYS29/SYS.
 */
function newdos80SystemFileRow(rawFilename: string): number | undefined {
    const match = /^SYS(\d{1,2}) *SYS$/.exec(rawFilename);
    if (match === null) {
        return undefined;
    }
    const n = parseInt(match[1], 10);
    return n <= 29 ? Math.floor((n + 2) / SYSTEM_FILE_SECTOR_COUNT) : undefined;
}

/**
 * The DECs that the system files of a NEWDOS/80 system disk occupy, or might: entries 0 and 1 of the first eight
 * directory sectors (BOOT/SYS, DIR/SYS and SYS0-SYS13, which every version has), entry 2 (SYS14-SYS21) unless the
 * disk is version 1's, and entries 2 and 3 as far as the disk holds a system file of that row or a later one.
 * Version 1 has no SYS14-SYS21 and version 2 no SYS22-SYS29 (only NEWDOS/86, NEWDOS/90 and a few modified 2.0s have
 * those), and NEWDOS/80 puts user files in those slots like any other. A version 2 disk keeps entry 2 even without
 * SYS14-SYS21, since its loader would take a user file there as the overlay. A SYS file is counted by its name
 * wherever it is, since some modified 2.0s keep SYS22-SYS29 in other slots of row 3. See "System-file slots" in
 * "Writing NEWDOS/80" in FLOPPY_FORMATS.md.
 */
function newdos80SystemFileDecs(trsdos: Trsdos): number[] {
    // The last row of version 1's system files (SYS13) or version 2's (SYS21).
    let lastRow = newdos80IsVersion1(trsdos) ? 1 : 2;
    for (const slot of trsdos.getDirectory().slots) {
        if (slot.dirEntry.isExtendedEntry()) {
            continue;
        }
        const row = newdos80SystemFileRow(slot.dirEntry.rawFilename);
        if (row !== undefined && row > lastRow) {
            lastRow = row;
        }
    }
    const decs: number[] = [];
    for (let entryIndex = 0; entryIndex <= lastRow; entryIndex++) {
        for (let sectorIndex = 0; sectorIndex < SYSTEM_FILE_SECTOR_COUNT; sectorIndex++) {
            decs.push(trsdos.dirEntryToHitNumber(sectorIndex, entryIndex));
        }
    }
    return decs;
}

/**
 * The directory slots (DECs) that a rule set keeps for its system files, which a user file must
 * never take. See "System files sit at fixed DECs" in the HIT section of FLOPPY_FORMATS.md.
 *
 * - TRSDOS 2.x and LDOS 5: entries 0 and 1 of the first eight directory sectors (16).
 * - DOSPLUS 4.0, under DOSPLUS 3's rules: DOSPLUS IV's slots (see {@link isDosplus4}).
 * - DOSPLUS 3: on a system disk, as many of the directory's first slots as its release has system files (see
 *   {@link dosplusSystemFileDecs}), but only DECs 0 and 1 on a data disk (one with no SYS files,
 *   {@link Trsdos.isSystemDisk}), where DOSPLUS itself puts user files in the others.
 * - TRSDOS 6: those 16 on a system disk, but only DECs 0 and 1 (BOOT/SYS and DIR/SYS) on a data
 *   disk, which the GAT says with bit 7 of byte 0xCD.
 * - NEWDOS/80: DECs 0 and 1 on a data disk, and on a system disk the slots of the system files of the disk's
 *   version: entries 0 and 1 of the first eight directory sectors (BOOT/SYS, DIR/SYS and SYS0-SYS13), entry 2
 *   (SYS14-SYS21) unless it's version 1's, and entry 3 (SYS22-SYS29) only when the disk holds one of those
 *   (see {@link newdos80SystemFileDecs}).
 * - MultiDOS 1.x and 2.00: entries 0 and 1 of the first 16 directory sectors, and entries 6 and 7 of the
 *   last, on every disk (see {@link multidosReservedDecs}).
 * - TRSDOS 1.3: none, since its system files aren't in the directory (see "TRSDOS 1.3 system files").
 * - TRSDOS 2.7 and 2.8: none, since their system files aren't in the directory either (see "Which DOSes
 *   share a layout").
 */
export function reservedDecs(trsdos: Trsdos, ruleSet: TrsdosRuleSet): Set<number> {
    switch (ruleSet) {
        case TrsdosRuleSet.TRSDOS_2:
        case TrsdosRuleSet.TRSDOS_2_3B:
        case TrsdosRuleSet.LDOS_5:
            return new Set(systemFileDecs(trsdos));

        case TrsdosRuleSet.DOSPLUS:
            if (isDosplus4(trsdos)) {
                return new Set(dosplusIvSystemFileDecs(trsdos));
            }
            // DOSPLUS 3 gives a data disk's system file slots to user files. A disk without SYS files can't load
            // an overlay, so nothing can mistake such a file for one. See "System files sit at fixed DECs" in
            // FLOPPY_FORMATS.md.
            if (!trsdos.isSystemDisk()) {
                return new Set([0, 1]);
            }
            return new Set(dosplusSystemFileDecs(trsdos));

        case TrsdosRuleSet.TRSDOS_6: {
            const dataDisk = isTrsdos6DataDisk(trsdos);
            return dataDisk ? new Set([0, 1]) : new Set(systemFileDecs(trsdos));
        }

        case TrsdosRuleSet.NEWDOS_80:
            // NEWDOS/80 itself keeps only DECs 0 and 1 free of user files on a data disk. On a system disk
            // the slots of the system files that its version has stay reserved even when a SYS file is absent,
            // since the DOS's loader would take a user file in one of them as the module; the slots of system
            // files that its version doesn't have are ordinary slots, as NEWDOS/80 itself uses them.
            return newdos80IsSystemDisk(trsdos) ? new Set(newdos80SystemFileDecs(trsdos)) : new Set([0, 1]);

        case TrsdosRuleSet.MULTIDOS:
        case TrsdosRuleSet.MULTIDOS_2_10:
            // 2.10 keeps its system files where 2.00 does: entries 0 and 1 of the first sectors, and DIR/SYS and
            // SYSRES/SYS in entries 6 and 7 of the last.
            return new Set(multidosReservedDecs(trsdos));

        case TrsdosRuleSet.DOSPLUS_IV:
            return new Set(dosplusIvSystemFileDecs(trsdos));

        case TrsdosRuleSet.MULTIDOS_4:
            // The same, and a few more slots for the Basic overlays and hard disk residents of 4.01 on.
            return new Set(multidos4ReservedDecs(trsdos));

        case TrsdosRuleSet.TRSDOS_1_3:
        case TrsdosRuleSet.TRSDOS_2_7:
            return new Set();

        default:
            assertNever(ruleSet);
    }
}

/**
 * The slot (DEC) where a DOS looks for one of its system files, which it finds by its place in the directory and not
 * by its name, or undefined if any slot will do. This is for the rule sets of the DOSes that we make system disks of
 * from their files: TRSDOS 2.x, LDOS 5, and TRSDOS 6, whose SYS0/SYS to SYS13/SYS follow BOOT/SYS and DIR/SYS in the
 * slots that {@link systemFileDecs} gives. On a TRSDOS 6 data disk, which doesn't keep those slots free, it's undefined.
 *
 * @param trsdos the file system.
 * @param ruleSet the rules the disk is written under.
 * @param rawFilename the file's name as it is in the directory, such as "SYS6    SYS".
 */
export function systemFileSlot(trsdos: Trsdos, ruleSet: TrsdosRuleSet, rawFilename: string): number | undefined {
    const match = /^SYS(\d|1[0-3]) *SYS$/.exec(rawFilename);
    if (match === null) {
        return undefined;
    }

    switch (ruleSet) {
        case TrsdosRuleSet.TRSDOS_2:
        case TrsdosRuleSet.LDOS_5:
        case TrsdosRuleSet.TRSDOS_6: {
            // BOOT/SYS and DIR/SYS are first.
            const dec = systemFileDecs(trsdos)[parseInt(match[1], 10) + 2];
            return reservedDecs(trsdos, ruleSet).has(dec) ? dec : undefined;
        }

        case TrsdosRuleSet.TRSDOS_2_3B:
        case TrsdosRuleSet.TRSDOS_1_3:
        case TrsdosRuleSet.TRSDOS_2_7:
        case TrsdosRuleSet.DOSPLUS:
        case TrsdosRuleSet.DOSPLUS_IV:
        case TrsdosRuleSet.NEWDOS_80:
        case TrsdosRuleSet.MULTIDOS:
        case TrsdosRuleSet.MULTIDOS_2_10:
        case TrsdosRuleSet.MULTIDOS_4:
            return undefined;

        default:
            assertNever(ruleSet);
    }
}

/**
 * The bits of a file's name hash that pick the directory sector its primary entry goes in under NEWDOS/80's rules,
 * before they're taken modulo the number of entry sectors.
 */
const NEWDOS80_HASH_SECTOR_MASK = 0x1F;

/**
 * Whether a rule set's DOS puts a new file's primary entry in the directory sector that its name's hash picks,
 * rather than in the lowest free slot. Only NEWDOS/80 (1.0 and 2) is known to: its files sit in sector
 * ((hash & 0x1F) mod the number of entry sectors) far more often than chance, where the other DOSes' don't (see
 * "Writing NEWDOS/80" in FLOPPY_FORMATS.md).
 */
function placesFilesByHash(ruleSet: TrsdosRuleSet): boolean {
    switch (ruleSet) {
        case TrsdosRuleSet.NEWDOS_80:
            return true;

        case TrsdosRuleSet.TRSDOS_2:
        case TrsdosRuleSet.TRSDOS_2_3B:
        case TrsdosRuleSet.TRSDOS_1_3:
        case TrsdosRuleSet.LDOS_5:
        case TrsdosRuleSet.DOSPLUS_IV:
        case TrsdosRuleSet.TRSDOS_6:
        case TrsdosRuleSet.DOSPLUS:
        case TrsdosRuleSet.TRSDOS_2_7:
        case TrsdosRuleSet.MULTIDOS:
        case TrsdosRuleSet.MULTIDOS_2_10:
        case TrsdosRuleSet.MULTIDOS_4:
            return false;

        default:
            assertNever(ruleSet);
    }
}

/**
 * Choose directory slots for the entries of a new file: the lowest free DECs that aren't reserved.
 * (In the 2.3 family the lowest DEC is entry 2 of each directory sector in turn before entry 3 of
 * any, which is how the DOS's own search runs; in TRSDOS 1.3's dense HIT it's sector by sector.)
 *
 * A slot is free when its HIT byte is 0, in every one of these DOSes ("Deleting a file" in
 * FLOPPY_FORMATS.md). Only slots that exist are considered: entries in the directory's sectors
 * (as {@link Trsdos.getDirSectors} gives them, which excludes the 2.3 layout's sectors past
 * 32) whose DEC fits in the HIT, and that are in a sector that can be written ({@link findWritableSector}), since
 * saving an entry in any other would fail.
 *
 * @param trsdos the file system.
 * @param ruleSet the rules the disk is written under, which say what's reserved.
 * @param hit the HIT bytes to consult, which may include changes (deletions or earlier choices)
 * that aren't on the disk yet.
 * @param count the number of entries needed.
 * @param sameSector if true, all the entries must be in one directory sector: the lowest sector that
 * has {@link count} free slots, and the lowest free slots in it. This is for a file's primary entry
 * and its FXDEs on a hard disk partition, where LS-DOS's DIR fails if an FXDE is in another sector
 * ("Writing to partitions" in FLOPPY_FORMATS.md).
 * @param primaryHash the name hash of a new file whose primary entry is the first of these, or undefined. Under
 * NEWDOS/80's rules ({@link placesFilesByHash}) the primary entry then goes in the lowest free slot of the directory
 * sector that the hash picks, and the rest (its FXDEs) in the next free slots of that sector, as the DOS does. When
 * that sector is full they go in the lowest free slots elsewhere, as for the other DOSes: where the DOS goes next
 * isn't known. Ignored with sameSector.
 * @return the DECs in increasing order (apart from those in the sector that the hash picks, which come first), or a
 * message saying that the directory is full or, with sameSector, that no sector has room.
 */
export function chooseDirSlots(trsdos: Trsdos, ruleSet: TrsdosRuleSet, hit: Uint8Array,
                               count: number, sameSector: boolean = false,
                               primaryHash: number | undefined = undefined): number[] | string {

    const hitInfo = trsdos.getHitInfo();
    if (typeof hitInfo === "string") {
        return hitInfo;
    }
    const hitLength = Math.min(hit.length, hitInfo.hit.length);
    const reserved = reservedDecs(trsdos, ruleSet);

    const freeDecs: number[] = [];
    const freeDecsBySector: number[][] = [];
    for (const {sectorIndex, dirPosition} of trsdos.getDirSectors()) {
        const canBeWritten = typeof findWritableSector(trsdos.disk, dirPosition, BYTES_PER_SECTOR) !== "string";
        // A sector that can't be written still gets its (empty) list, since NEWDOS/80's hash counts every sector.
        const freeInSector: number[] = [];
        for (let entryIndex = 0; entryIndex < trsdos.dirEntriesPerSector; entryIndex++) {
            const dec = trsdos.dirEntryToHitNumber(sectorIndex, entryIndex);
            if (canBeWritten && dec < hitLength && hit[dec] === 0 && !reserved.has(dec)) {
                freeDecs.push(dec);
                freeInSector.push(dec);
            }
        }
        freeDecsBySector.push(freeInSector);
    }
    freeDecs.sort((a, b) => a - b);

    if (sameSector) {
        // The lowest sector (by its lowest free slot) with room for them all.
        const roomy = freeDecsBySector
            .filter(freeInSector => freeInSector.length >= count)
            .sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0));
        const chosen = roomy[0];
        if (chosen === undefined) {
            return `No directory sector has ${count} free entries for the file's primary and extended entries ` +
                `(the most in one is ${Math.max(0, ...freeDecsBySector.map(freeInSector => freeInSector.length))})`;
        }
        return chosen.sort((a, b) => a - b).slice(0, count);
    }

    if (freeDecs.length < count) {
        const entryWord = count === 1 ? "entry" : "entries";
        return `The directory is full: the file needs ${count} ${entryWord} and there are ${freeDecs.length} free`;
    }

    if (primaryHash !== undefined && placesFilesByHash(ruleSet)) {
        const hashSector = (primaryHash & NEWDOS80_HASH_SECTOR_MASK) % freeDecsBySector.length;
        const inHashSector = [...freeDecsBySector[hashSector] ?? []].sort((a, b) => a - b);
        if (inHashSector.length > 0) {
            return [...inHashSector, ...freeDecs.filter(dec => !inHashSector.includes(dec))].slice(0, count);
        }
    }
    return freeDecs.slice(0, count);
}
