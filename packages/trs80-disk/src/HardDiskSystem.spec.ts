import fs from "fs";
import path from "path";
import {fileURLToPath} from "url";
import {findHardDiskPartitions, type Trsdos, TrsdosFormatDos} from "trs80-base";
import {beforeAll, describe, expect, it} from "vitest";
import {createHardDiskCommandLine} from "./DiskCommandLine.js";
import {
    createHardDisk, type CreateHardDiskRequest, type CreateHardDiskResult, formatHardDiskPartition,
} from "./DiskCreate.js";
import {DiskError} from "./DiskError.js";
import {addPartition, deletePartition} from "./DiskPartition.js";
import {DiskSession, DiskWritePurpose} from "./DiskSession.js";
import {findSystemDiskTemplate, getHardDiskSystem} from "./DiskTemplates.js";
import {hardDiskBootBlocker, planHardDiskBoot} from "./HardDiskBoot.js";
import {CONFIG_FILENAME, configureDrives, describeHardDiskDrives} from "./HardDiskSystem.js";
import {PrefetchedTemplateSource} from "./PrefetchedTemplates.js";

/** The folder with the engine's templates. */
const TEMPLATES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "../templates");

/**
 * Read one of the templates' JSON files.
 */
function readJson(name: string) {
    return JSON.parse(fs.readFileSync(path.join(TEMPLATES_DIR, name), "utf8"));
}

/** The boot sectors and hard disk drivers, and once {@link beforeAll} has run, the system disks. */
const TEMPLATES = new PrefetchedTemplateSource(readJson("data-disk-boot-sectors.json"), {},
    readJson("hard-disk-systems.json"));

/** Each DOS and model that a hard disk can boot. */
const SYSTEMS = [
    [TrsdosFormatDos.LDOS_5_3, 1],
    [TrsdosFormatDos.LDOS_5_3, 3],
    [TrsdosFormatDos.LSDOS_6_3, 4],
] as const;

/** The layout of the templates' CONFIG/SYS files, whose drives 4 to 7 the DOS's own driver set up as its partitions 1 to 4. */
const TEMPLATE_FIRST_DRIVE = 4;
const TEMPLATE_PARTITION_COUNT = 4;

/**
 * Make a hard disk that boots.
 */
function makeBootable(dos: TrsdosFormatDos, model: 1 | 3 | 4 | undefined, extra: Partial<CreateHardDiskRequest> = {}):
    {session: DiskSession, result: CreateHardDiskResult} {

    const session = DiskSession.fromBinary("hard.hdv", undefined, {templates: TEMPLATES});
    const result = createHardDisk(session, {dos, model, heads: undefined, cylinders: undefined, partitions: undefined,
        name: undefined, date: undefined, system: true, force: false, ...extra});
    return {session, result};
}

/**
 * The first partition's file system.
 */
function firstPartition(session: DiskSession): Trsdos {
    return findHardDiskPartitions(session.hardDisk)[0].trsdos;
}

/**
 * Read a file from the first partition.
 */
function readFile(session: DiskSession, name: string): Uint8Array {
    const trsdos = firstPartition(session);
    return trsdos.readFile(trsdos.getDirEntries(true).find(entry => entry.getFilename("/") === name)!);
}

/**
 * The rows of the drive table in a CONFIG/SYS, which is its only record of 80 bytes.
 */
function driveRows(config: Uint8Array): number[][] {
    for (let offset = 0; config[offset] !== 0x02; offset += 2 + (config[offset + 1] <= 2 ? 256 : 0) + config[offset + 1]) {
        if (config[offset] === 0x01 && config[offset + 1] === 82) {
            return Array.from({length: 8}, (_, i) => [...config.subarray(offset + 4 + i*10, offset + 14 + i*10)]);
        }
    }
    throw new Error("No drive table");
}

/**
 * The size of the disk that's in the driver in a CONFIG/SYS: the bytes after its name.
 */
function driverSize(config: Uint8Array): number[] {
    const offset = Buffer.from(config).indexOf(Buffer.from("\x03RSH", "latin1")) + 4;
    return [...config.subarray(offset, offset + 3)];
}

beforeAll(async () => {
    for (const [dos, model] of SYSTEMS) {
        await TEMPLATES.prefetchSystemDisk(findSystemDiskTemplate(dos, model).name,
            async name => new Uint8Array(fs.readFileSync(path.join(TEMPLATES_DIR, name + ".dmk.gz"))));
    }
});

describe.each(SYSTEMS)("a hard disk that boots DOS %s on model %s", (dos, model) => {
    it("has the same drives as the DOS's own driver set up for the same layout", () => {
        const template = getHardDiskSystem(TEMPLATES, findSystemDiskTemplate(dos, model)).config;
        const config = readFile(makeBootable(dos, model).session, CONFIG_FILENAME);
        const realRows = driveRows(template);
        const rows = driveRows(config);
        for (let i = 0; i < TEMPLATE_PARTITION_COUNT; i++) {
            const expected = realRows[TEMPLATE_FIRST_DRIVE + i];
            if (i === 0) {
                // A flag of drive 0's, not of the partition's.
                expected[4] |= realRows[0][4] & 0x80;
            }
            expect(rows[i], "Drive " + i).to.eql(expected);
        }
        expect(driverSize(config)).to.eql(driverSize(template));

        // Only the table changed.
        expect(config.length).to.equal(template.length);
        expect(config.filter((value, i) => value !== template[i]).length).to.be.lessThan(80);
    });

    it("has its floppies after its partitions", () => {
        const template = getHardDiskSystem(TEMPLATES, findSystemDiskTemplate(dos, model)).config;
        const {session, result} = makeBootable(dos, model, {cylinders: 306, heads: 4, partitions: 2});
        const config = readFile(session, CONFIG_FILENAME);
        const rows = driveRows(config);
        expect(driverSize(config)).to.eql([306 & 0xFF, 306 >> 8, 4]);
        expect(rows.map(row => (row[3] & 0x08) !== 0)).to.eql([true, true, false, false, false, false, false, false]);
        const floppyCount = result.systemInstall!.floppyCount;
        expect(floppyCount).to.equal(model === 4 ? 2 : 4);
        expect(rows.map(row => row[0])).to.eql([0, 1, 2, 3, 4, 5, 6, 7].map(i => i < 2 + floppyCount ? 0xC3 : 0xC9));
        expect(rows[3]).to.eql(driveRows(template)[1]);
        // The second partition starts where the first ends.
        expect(rows[1][5]).to.equal(153);
        expect(rows[1][6]).to.equal(152);
    });

    it("has the system files where the DOS looks for them", () => {
        const trsdos = firstPartition(makeBootable(dos, model).session);
        const slots = trsdos.getDirectory().slots.filter(({dirEntry}) => !dirEntry.isExtendedEntry());
        const names = slots.map(({dirEntry}) => dirEntry.getFilename("/"));
        // LDOS has no SYS13/SYS.
        for (let i = 0; i <= (model === 4 ? 13 : 12); i++) {
            expect(slots[names.indexOf("SYS" + i + "/SYS")].hitIndex, "SYS" + i).to.equal(i < 6 ? i + 2 : 0x20 + i - 6);
        }
        expect(names).to.include.members([CONFIG_FILENAME, "RSHARD" + (model === 1 ? 1 : model === 3 ? 5 : 6) + "/DCT",
            "BACKUP/CMD"]);
    });

    it("can be booted, and says so", () => {
        const {session, result} = makeBootable(dos, model);
        expect(hardDiskBootBlocker(session.hardDisk)).to.equal(undefined);
        const plan = planHardDiskBoot(session.hardDisk);
        expect(plan.choice).to.include({model, guessed: false});
        expect(plan.settings).not.to.equal(undefined);
        expect(plan.resident).not.to.equal(undefined);
        expect(result.systemInstall!.model).to.equal(model);
        expect(session.getPartitions().map(p => p.diskName)).to.eql(["HARDA", "HARDB", "HARDC", "HARDD", "HARDE"]);
    });

    it("leaves out all but the system files and the driver when it's minimal", () => {
        const {session, result} = makeBootable(dos, model, {minimal: true});
        const files = firstPartition(session).getDirEntries(true).filter(entry => !entry.isSystemFile());
        expect(files.map(entry => entry.getFilename("/"))).to.eql([result.systemInstall!.driverName]);
        expect(result.systemInstall!.leftOutNames).to.include("BACKUP/CMD");
    });
});

describe("createHardDisk with a system", () => {
    it("refuses what can't boot, and leaves the session's disk alone", () => {
        const {session} = makeBootable(TrsdosFormatDos.LDOS_5_3, 3);
        const before = session.hardDisk;
        const request = {dos: TrsdosFormatDos.LDOS_5_3, model: undefined, heads: undefined, cylinders: undefined,
            partitions: undefined, name: undefined, date: undefined, system: true, force: true};
        expect(() => createHardDisk(session, {...request, partitions: 7})).to.throw(DiskError, "at most 6 with --system");
        expect(() => createHardDisk(session, {...request, dos: undefined})).to.throw(DiskError, "needs a DOS");
        expect(session.hardDisk).to.equal(before);

        // Templates with no drivers.
        const noDrivers = new PrefetchedTemplateSource(readJson("data-disk-boot-sectors.json"));
        const other = DiskSession.fromBinary("hard.hdv", undefined, {templates: noDrivers});
        expect(() => createHardDisk(other, request)).to.throw(DiskError, "There's no hard disk driver for the LDOS 5.3.1");
        expect(other.hasDisk()).to.equal(false);
    });

    it("has room for six partitions", () => {
        const {session, result} = makeBootable(TrsdosFormatDos.LDOS_5_3, 3, {partitions: 6});
        expect(result.systemInstall!.floppyCount).to.equal(2);
        expect(driveRows(readFile(session, CONFIG_FILENAME)).every(row => row[0] === 0xC3)).to.equal(true);
    });

    it("has a command line", () => {
        const request = {dos: TrsdosFormatDos.LDOS_5_3, model: 1 as const, heads: undefined, cylinders: undefined,
            partitions: 6, name: undefined, date: undefined, system: true, minimal: true, force: false};
        expect(createHardDiskCommandLine(request)).to.equal("create ldos-5.3 --model 1 --system --minimal --partitions 6");
    });
});

describe("changing the partitions of a hard disk that boots", () => {
    /**
     * Make a hard disk that boots, and a list that gets the session's warnings.
     */
    function makeWithWarnings(dos: TrsdosFormatDos, model: 1 | 3 | 4, partitions: number, system = true):
        {session: DiskSession, warnings: string[]} {

        const warnings: string[] = [];
        const session = DiskSession.fromBinary("hard.hdv", undefined,
            {templates: TEMPLATES, warn: message => warnings.push(message)});
        createHardDisk(session, {dos, model, heads: 4, cylinders: 420, partitions, name: undefined, date: undefined,
            system, force: false});
        return {session, warnings};
    }

    /**
     * Add a partition of this many cylinders in the first free space.
     */
    function add(session: DiskSession, dos: TrsdosFormatDos, cylinders: number) {
        return addPartition(session, {dos, model: undefined, name: undefined, date: undefined, granulesPerCylinder: undefined,
            placement: {cylinders, heads: undefined, startCylinder: undefined, startHead: undefined}, force: false});
    }

    /**
     * Expect the CONFIG/SYS to be just what a new disk with these partitions would have.
     */
    function expectConfigMatches(session: DiskSession, dos: TrsdosFormatDos, model: 1 | 3 | 4): void {
        const template = getHardDiskSystem(TEMPLATES, findSystemDiskTemplate(dos, model)).config;
        const expected = configureDrives(template, 420, 4, findHardDiskPartitions(session.hardDisk).slice(0, 6)).config;
        expect(readFile(session, CONFIG_FILENAME)).to.eql(expected);
    }

    it.each(SYSTEMS)("updates our CONFIG/SYS for DOS %s on model %s", (dos, model) => {
        const {session, warnings} = makeWithWarnings(dos, model, 4);
        const original = readFile(session, CONFIG_FILENAME);

        // The ones after it move down a drive.
        const deleted = deletePartition(session, "2", false);
        expect(deleted.drives).to.contain("Drives 0 to 2 are its partitions");
        expectConfigMatches(session, dos, model);
        expect(driveRows(readFile(session, CONFIG_FILENAME))[1]).to.eql(driveRows(original)[2]);

        // Two smaller ones in its place.
        expect(add(session, dos, 50).drives).to.contain("Drives 0 to 3 are its partitions");
        expect(add(session, dos, 55).drives).to.contain("Drives 0 to 4 are its partitions");
        expectConfigMatches(session, dos, model);
        expect(session.selectedPartitionNumber).to.equal(3);

        // And back to how it was.
        deletePartition(session, "3", false);
        deletePartition(session, "2", false);
        add(session, dos, 105);
        expect(readFile(session, CONFIG_FILENAME)).to.eql(original);
        expect(warnings).to.eql([]);
        expect(hardDiskBootBlocker(session.hardDisk)).to.equal(undefined);
    });

    it("leaves partitions past the sixth without drives", () => {
        const {session} = makeWithWarnings(TrsdosFormatDos.LSDOS_6_3, 4, 6);
        // Make room at the end for two.
        deletePartition(session, "6", false);
        add(session, TrsdosFormatDos.LSDOS_6_3, 35);
        const original = readFile(session, CONFIG_FILENAME);
        const {number, drives} = add(session, TrsdosFormatDos.LSDOS_6_3, 35);
        expect(number).to.equal(7);
        expect(drives).to.contain("Drives 0 to 5 are its partitions");
        expect(drives).to.contain("The partitions after the first 6 have no drives");
        expect(readFile(session, CONFIG_FILENAME)).to.eql(original);
        // It's still ours.
        expect(deletePartition(session, "7", false).drives).to.contain("0 to 5");
    });

    it("leaves a CONFIG/SYS that isn't ours alone, and warns", () => {
        const {session, warnings} = makeWithWarnings(TrsdosFormatDos.LDOS_5_3, 3, 4);
        const changed = readFile(session, CONFIG_FILENAME);
        // Something other than the drive table, as if the user had saved other settings.
        changed[10] ^= 0x01;
        session.selectPartition("1");
        session.changeTrsdos(DiskWritePurpose.CHANGE, writer => {
            writer.replaceFile(writer.findFile(CONFIG_FILENAME)!, changed);
        });
        expect(deletePartition(session, "4", false).drives).to.equal(undefined);
        expect(readFile(session, CONFIG_FILENAME)).to.eql(changed);
        expect(warnings.length).to.equal(1);
        expect(warnings[0]).to.contain("The CONFIG/SYS on partition 1 still has the old partitions");
    });

    it("says nothing when there's nothing to update", () => {
        // Formatting a partition again doesn't move it.
        const {session, warnings} = makeWithWarnings(TrsdosFormatDos.LDOS_5_3, 3, 4);
        const original = readFile(session, CONFIG_FILENAME);
        session.selectPartition("3");
        const formatted = formatHardDiskPartition(session, {dos: TrsdosFormatDos.LDOS_5_3, model: undefined,
            name: undefined, date: undefined, force: false});
        expect(formatted.drives).to.equal(undefined);
        expect(readFile(session, CONFIG_FILENAME)).to.eql(original);

        // The file goes with its partition.
        expect(deletePartition(session, "1", true).drives).to.equal(undefined);
        expect(warnings).to.eql([]);

        const data = makeWithWarnings(TrsdosFormatDos.LDOS_5_3, 3, 4, false);
        expect(deletePartition(data.session, "2", false).drives).to.equal(undefined);
        expect(data.warnings).to.eql([]);
    });
});

describe("configureDrives", () => {
    it("refuses a file that isn't what we expect", () => {
        const {session} = makeBootable(TrsdosFormatDos.LDOS_5_3, 3);
        const decoded = findHardDiskPartitions(session.hardDisk);
        const config = readFile(session, CONFIG_FILENAME);
        expect(() => configureDrives(config, 840, 6, decoded)).not.to.throw();
        expect(() => configureDrives(new Uint8Array([0x02, 0x02, 0x00, 0x00]), 840, 6, decoded)).to.throw("drive table");
        expect(() => configureDrives(config.subarray(0, 100), 840, 6, decoded)).to.throw("drive table");

        // Another driver.
        const otherDriver = config.slice();
        otherDriver[Buffer.from(config).indexOf(Buffer.from("\x03RSH", "latin1")) + 1] = 0x58;
        expect(() => configureDrives(otherDriver, 840, 6, decoded)).to.throw("a hard disk driver that we don't know");
    });
});

describe("describeHardDiskDrives", () => {
    it("names the drives", () => {
        expect(describeHardDiskDrives(5, 3)).to.equal("Drives 0 to 4 are its partitions, and 5 to 7 are floppies.");
        expect(describeHardDiskDrives(2, 2)).to.equal("Drives 0 and 1 are its partitions, and 2 and 3 are floppies.");
        expect(describeHardDiskDrives(1, 1)).to.equal("Drive 0 is its partition, and 1 is a floppy.");
    });
});
