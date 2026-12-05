import {HARD_DISK_SECTORS_PER_TRACK} from "./HardDisk.js";
import {ldosTestSector, makeBlankTestHdv, rawFilename, writeDirEntry, writePadded} from "./LdosTestHardDisk.js";
import {hashForFilename} from "./Trsdos.js";

// Test helpers that build MultiDOS hard disk images, for the tests here and in the packages that use this one.

/**
 * The number of heads and cylinders of the test disks.
 */
export const MULTIDOS_TEST_HEAD_COUNT = 2;
export const MULTIDOS_TEST_CYLINDER_COUNT = 310;

/**
 * The directory sectors MultiDOS uses on a hard disk partition: the GAT, the HIT and 32 entry sectors.
 */
const DIR_SECTOR_COUNT = 34;

/**
 * A partition of a test disk, which spans every head.
 */
export interface MultidosTestPartition {
    /** The first cylinder. */
    cylinderOffset: number;
    /** The number of cylinders, 35 to 204. */
    cylinderCount: number;
    /** The granules in each cylinder, a divisor of 64. */
    granulesPerCylinder: number;
    /** The directory's cylinder, relative to the partition. */
    dirCylinder: number;
    /** The boot sector's second byte: 0xFE on some system partitions, 0x00 on the rest. */
    bootByte1: number;
    /** The disk name in the GAT. */
    name: string;
    /** User files, each with the granule its data starts at, counted from the start of the partition. */
    files: {name: string, contents: Uint8Array, firstGranule: number}[];
}

/**
 * The bytes of sector n of cylinder c of the partition, counted across its heads.
 */
export function multidosTestSector(binary: Uint8Array, partition: MultidosTestPartition,
                                   cylinder: number, sector: number): Uint8Array {

    return ldosTestSector(binary, MULTIDOS_TEST_HEAD_COUNT, {cylinderOffset: partition.cylinderOffset, headOffset: 0},
        cylinder, sector);
}

/**
 * Make an HDV laid out as MultiDOS lays out a hard disk: on each partition a boot sector that's all zero but
 * byte 1 and the directory cylinder, a GAT with one byte per cylinder (running into 0xCB on a 204-cylinder
 * partition), its cylinders less 35 in 0xCC and its granules per cylinder less one in 0xCD, a HIT, and a
 * directory of the granules that 34 sectors need, with BOOT/SYS, DIR/SYS and the files. Dates and passwords are
 * MultiDOS 4.01's: the password hash in bytes 1-2, the date and time in 16-19. See "MultiDOS on hard disks"
 * in FLOPPY_FORMATS.md.
 */
export function makeMultidosTestHardDiskBinary(partitions: MultidosTestPartition[]): Uint8Array {
    const binary = makeBlankTestHdv(MULTIDOS_TEST_CYLINDER_COUNT, MULTIDOS_TEST_HEAD_COUNT);
    const sectorsPerCylinder = MULTIDOS_TEST_HEAD_COUNT*HARD_DISK_SECTORS_PER_TRACK;

    for (const spec of partitions) {
        const gpc = spec.granulesPerCylinder;
        const spg = sectorsPerCylinder / gpc;
        const dirGranules = Math.ceil(DIR_SECTOR_COUNT / spg);
        const sector = (n: number) => multidosTestSector(binary, spec, Math.floor(n / sectorsPerCylinder),
            n % sectorsPerCylinder);
        const dirStart = spec.dirCylinder*sectorsPerCylinder;

        const boot = sector(0);
        boot.fill(0);
        boot[1] = spec.bootByte1;
        boot[2] = spec.dirCylinder;

        const gat = sector(dirStart);
        gat.fill(0xFF);
        gat.fill(0, 0, spec.cylinderCount);
        const filler = 0xFF & ~((1 << gpc) - 1);
        for (let cylinder = 0; cylinder < spec.cylinderCount; cylinder++) {
            gat[cylinder] = filler;
        }
        const useGranule = (granule: number) => {
            gat[Math.floor(granule / gpc)] |= 1 << (granule % gpc);
        };
        useGranule(0);
        for (let i = 0; i < dirGranules; i++) {
            useGranule(spec.dirCylinder*gpc + i);
        }
        gat[0xCC] = spec.cylinderCount - 35;
        gat[0xCD] = 0x80 | (gpc - 1);
        gat.set([0xE0, 0x42], 0xCE);
        writePadded(gat, 0xD0, spec.name, 8);
        writePadded(gat, 0xD8, "07/07/22", 8);
        gat.fill(0x20, 0xE0);
        gat[0xE0] = 0x0D;

        const hit = sector(dirStart + 1);
        hit.fill(0);
        for (let i = 2; i < DIR_SECTOR_COUNT; i++) {
            sector(dirStart + i).fill(0);
        }

        const setEntry = (dec: number, flags: number, name: string, sectorCount: number, lastSectorSize: number,
                          extents: [number, number][]) => {

            const filename = rawFilename(name);
            const entrySector = sector(dirStart + 2 + (dec & 0x1F));
            writeDirEntry(entrySector, dec >> 5, flags, filename, sectorCount, lastSectorSize, extents);
            // MultiDOS 4.01 on: the password hash in bytes 1-2 and the date and time in 16-19 (7 July 2022).
            const entry = entrySector.subarray((dec >> 5)*32);
            entry.set([0x96, 0x42], 1);
            entry.set([0x54, 0xE7, 0x00, 0x00], 16);
            hit[dec] = hashForFilename(filename);
        };
        setEntry(0x00, 0x5E, "BOOT/SYS", 2, 0, [[0, 0x00]]);
        setEntry(0x01, 0x5D, "DIR/SYS", DIR_SECTOR_COUNT, 0, [[spec.dirCylinder, dirGranules - 1]]);

        spec.files.forEach((file, index) => {
            const fileSectorCount = Math.ceil(file.contents.length / 256);
            const fileGranules = Math.ceil(fileSectorCount / spg);
            setEntry(0x02 + index, 0x10, file.name, fileSectorCount, file.contents.length % 256,
                [[Math.floor(file.firstGranule / gpc), ((file.firstGranule % gpc) << 5) | (fileGranules - 1)]]);
            for (let i = 0; i < fileGranules; i++) {
                useGranule(file.firstGranule + i);
            }
            for (let i = 0; i < fileSectorCount; i++) {
                const target = sector(file.firstGranule*spg + i);
                target.fill(0);
                target.set(file.contents.subarray(i*256, (i + 1)*256));
            }
        });
    }

    return binary;
}

/**
 * Bytes for a test file that differ from sector to sector, so that a sector read from the wrong place shows.
 */
export function makeMultidosTestContents(length: number): Uint8Array {
    return Uint8Array.from({length}, (_, i) => (i*11 + Math.floor(i / 256)) & 0xFF);
}

/**
 * The partitions of the usual test disk, as on the MultiDOS FreHD images: one of 100 cylinders with 4
 * granules per cylinder, its directory in the middle and a file in its directory cylinder past the directory
 * (where MultiDOS puts four of its system files), and one of 204 cylinders with 8 granules per cylinder and its
 * directory on its last cylinder (203, past 127), whose GAT runs into byte 0xCB. Six cylinders are left over.
 */
export function makeDefaultMultidosTestPartitions(): MultidosTestPartition[] {
    return [
        {cylinderOffset: 0, cylinderCount: 100, granulesPerCylinder: 4, dirCylinder: 50, bootByte1: 0xFE,
            name: "MULTIDOS", files: [
                {name: "HELLO/TXT", contents: new TextEncoder().encode("HELLO FROM MULTIDOS"), firstGranule: 50*4 + 3},
            ]},
        {cylinderOffset: 100, cylinderCount: 204, granulesPerCylinder: 8, dirCylinder: 203, bootByte1: 0x00,
            name: "* DATA *", files: [
                {name: "BIG/DAT", contents: makeMultidosTestContents(30*256 + 17), firstGranule: 12*8 + 6},
            ]},
    ];
}
