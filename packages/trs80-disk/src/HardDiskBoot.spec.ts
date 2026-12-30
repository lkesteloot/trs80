import fs from "fs";
import path from "path";
import {fileURLToPath} from "url";
import zlib from "zlib";
import {SectorPosition, Trsdos, TrsdosFormatDos, type TrsdosGatInfo} from "trs80-base";
import {beforeAll, describe, expect, it} from "vitest";
import {createHardDisk} from "./DiskCreate.js";
import {DiskError} from "./DiskError.js";
import {DiskSession, DiskWritePurpose} from "./DiskSession.js";
import {
    canModelBootHardDisk, getHardDiskBootTemplate, hardDiskBootBlocker, makeHardDiskBootFloppy, makeHardDiskBootFloppyFor, planHardDiskBoot,
} from "./HardDiskBoot.js";
import {PrefetchedTemplateSource} from "./PrefetchedTemplates.js";

/** The folder with the engine's templates. */
const TEMPLATES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "../templates");

/** The boot sectors, and once {@link beforeAll} has run, the system disks. */
const TEMPLATES = new PrefetchedTemplateSource(
    JSON.parse(fs.readFileSync(path.join(TEMPLATES_DIR, "data-disk-boot-sectors.json"), "utf8")));

/** Larger than the free space on some of the system disks. */
const CONFIG = new Uint8Array(9000).map((_, i) => i & 0xFF);

/**
 * Set the byte that says whether the DOS loads its CONFIG/SYS: 0x00 if it does, and 0xC9 if not.
 */
function setConfigFlag(session: DiskSession, value: number): void {
    const settings = new Uint8Array(session.hardDisk.readSector(0, 0, 2)!);
    settings[1] = value;
    session.hardDisk.writeSector(0, 0, 2, settings);
}

/**
 * Make a CONFIG/SYS with only a drive table, whose first drive is a floppy or a hard disk.
 */
function makeDriveTableConfig(isHardDisk: boolean): Uint8Array {
    const table = new Uint8Array(80);
    table.set([0xC3, 0x00, 0xFD, isHardDisk ? 0x0C : 0x44]);
    // A record to load at 0x4300, and one that ends the file.
    return new Uint8Array([0x01, 82, 0x00, 0x43, ...table, 0x02, 0x02, 0x00, 0x00]);
}

/**
 * Make a hard disk with one partition.
 *
 * @param dos the partition's DOS.
 * @param model the model whose boot sectors it gets.
 * @param files the system files to put on it, by name.
 */
function makeHardSession(dos: TrsdosFormatDos | undefined, model: 1 | 3 | 4 | undefined,
                         files: Record<string, Uint8Array> = {}): DiskSession {

    const session = DiskSession.fromBinary("hard.hdv", undefined, {templates: TEMPLATES});
    createHardDisk(session, {dos, heads: 2, cylinders: 200, partitions: dos === undefined ? undefined : 1, model,
        name: undefined, date: undefined, force: false});
    if (dos !== undefined) {
        session.changeTrsdos(DiskWritePurpose.CHANGE, writer => {
            for (const [filename, contents] of Object.entries(files)) {
                const [name, extension] = filename.split("/");
                writer.addFile({name, extension}, contents, {system: true});
            }
        });
        setConfigFlag(session, 0x00);
    }
    return session;
}

/**
 * Read a file from a boot floppy.
 */
function readFile(session: DiskSession, name: string): Uint8Array {
    const trsdos = session.fileSystem as Trsdos;
    return trsdos.readFile(trsdos.getDirEntries(true).find(entry => entry.getFilename("/") === name)!);
}

beforeAll(async () => {
    for (const name of ["ldos-5.3.1-model1", "ldos-5.3.1-model3", "lsdos-6.3.1-model4"]) {
        await TEMPLATES.prefetchSystemDisk(name,
            async name => new Uint8Array(fs.readFileSync(path.join(TEMPLATES_DIR, name + ".dmk.gz"))));
    }
});

describe("planHardDiskBoot", () => {
    it.each([
        [TrsdosFormatDos.LDOS_5_3, 1, 1, "ldos-5.3.1-model1"],
        [TrsdosFormatDos.LDOS_5_3, 3, 3, "ldos-5.3.1-model3"],
        [TrsdosFormatDos.LSDOS_6_3, undefined, 4, "lsdos-6.3.1-model4"],
    ] as const)("finds the model and system disk of DOS %s for model %s", (dos, formatModel, model, templateName) => {
        const plan = planHardDiskBoot(makeHardSession(dos, formatModel, {"CONFIG/SYS": CONFIG}).hardDisk);
        expect(plan.choice.model).to.equal(model);
        expect(plan.choice.guessed).to.equal(false);
        expect(plan.template.name).to.equal(templateName);
        expect(plan.config).to.eql(CONFIG);
        expect(plan.resident).to.equal(undefined);
        expect([1, 3, 4].filter(m => canModelBootHardDisk(plan, m as 1 | 3 | 4))).to.eql(model === 3 ? [3, 4] : [model]);
    });

    it("says why a hard disk can't be booted", () => {
        const noConfig = makeHardSession(TrsdosFormatDos.LDOS_5_3, 3).hardDisk;
        expect(() => planHardDiskBoot(noConfig)).to.throw(DiskError, "no CONFIG/SYS");
        expect(hardDiskBootBlocker(noConfig)).to.contain("no CONFIG/SYS");
        expect(hardDiskBootBlocker(makeHardSession(undefined, undefined).hardDisk)).to.contain("no partitions");
        const session = makeHardSession(TrsdosFormatDos.LDOS_5_3, 3, {"CONFIG/SYS": CONFIG});
        expect(hardDiskBootBlocker(session.hardDisk)).to.equal(undefined);
        expect(hardDiskBootBlocker(session.hardDisk, session.getPartitions())).to.equal(undefined);
        setConfigFlag(session, 0xC9);
        expect(hardDiskBootBlocker(session.hardDisk)).to.contain("set not to load");
        const emptyConfig = makeHardSession(TrsdosFormatDos.LDOS_5_3, 3, {"CONFIG/SYS": new Uint8Array(0)});
        expect(hardDiskBootBlocker(emptyConfig.hardDisk)).to.contain("is empty");
    });

    it("leaves the floppy in if the hard disk isn't drive 0", () => {
        for (const [config, stays] of [
            [makeDriveTableConfig(true), false],
            [makeDriveTableConfig(false), true],
            // No drive table.
            [CONFIG, false],
        ] as const) {
            const {hardDisk} = makeHardSession(TrsdosFormatDos.LDOS_5_3, 3, {"CONFIG/SYS": config});
            expect(planHardDiskBoot(hardDisk).floppyStays).to.equal(stays);
            expect(makeHardDiskBootFloppyFor(TEMPLATES, hardDisk, 3)?.stays).to.equal(stays);
        }
    });

    it("only guesses the model of a boot sector that's for neither", () => {
        const {hardDisk} = makeHardSession(TrsdosFormatDos.LDOS_5_3, 3, {"CONFIG/SYS": CONFIG});
        const bootSector = new Uint8Array(256);
        // What finds the partition, and then a loop.
        bootSector.set(hardDisk.readSector(0, 0, 0)!.subarray(0, 3));
        bootSector.set([0x18, 0xFE], 3);
        hardDisk.writeSector(0, 0, 0, bootSector);
        const plan = planHardDiskBoot(hardDisk);
        expect(plan.choice.model).to.equal(3);
        expect(plan.choice.guessed).to.equal(true);
        expect(([1, 3, 4] as const).map(model => getHardDiskBootTemplate(plan, model).name)).to.eql(
            ["ldos-5.3.1-model1", "ldos-5.3.1-model3", "ldos-5.3.1-model3"]);
        for (const model of [1, 3, 4] as const) {
            expect(makeHardDiskBootFloppyFor(TEMPLATES, hardDisk, model), "Model " + model).not.to.equal(undefined);
        }
    });
});

describe("makeHardDiskBootFloppy", () => {
    it.each([[TrsdosFormatDos.LDOS_5_3, 1], [TrsdosFormatDos.LDOS_5_3, 3], [TrsdosFormatDos.LSDOS_6_3, 4]] as const)(
        "copies the hard disk's files and settings for DOS %s on model %s", (dos, model) => {

            const resident = new Uint8Array(5000).fill(0x5A);
            const session = makeHardSession(dos, model, {"CONFIG/SYS": CONFIG, "SYS0/SYS": resident});
            const settings = new Uint8Array(256).map((_, i) => i === 1 ? 0 : 255 - i);
            session.hardDisk.writeSector(0, 0, 2, settings);
            const partition = session.getPartitions()[0].partition;
            const gatPosition = (session.fileSystem as Trsdos).getGatPosition();
            const gat = partition.readSector(gatPosition)!;
            gat.data.set(new TextEncoder().encode("MYDISK  12/29/86DIR :1\r"), 0xD0);
            partition.writeSector(gatPosition, gat);

            const floppy = makeHardDiskBootFloppy(TEMPLATES, planHardDiskBoot(session.hardDisk));
            const floppySession = DiskSession.fromBinary("boot.dmk", floppy.binary, {templates: TEMPLATES});
            expect(readFile(floppySession, "CONFIG/SYS")).to.eql(CONFIG);
            expect(readFile(floppySession, "SYS0/SYS")).to.eql(resident);
            expect(floppy.readSector(SectorPosition.make(0, 0, 2))!.data).to.eql(settings);
            if (dos === TrsdosFormatDos.LDOS_5_3) {
                const gatInfo = (floppySession.fileSystem as Trsdos).getGatInfo() as TrsdosGatInfo;
                expect(gatInfo.name).to.equal("MYDISK");
                expect(gatInfo.autoCommand).to.equal("DIR :1");
            }
        });

    it.each([[TrsdosFormatDos.LDOS_5_3, 3], [TrsdosFormatDos.LSDOS_6_3, 4]] as const)(
        "keeps the system disk's settings for DOS %s if the hard disk's were never filled in", (dos, model) => {
            // As our formatter leaves it.
            const session = makeHardSession(dos, model, {"CONFIG/SYS": CONFIG});
            const plan = planHardDiskBoot(session.hardDisk);
            expect(plan.settings).to.equal(undefined);
            const settings = makeHardDiskBootFloppy(TEMPLATES, plan).readSector(SectorPosition.make(0, 0, 2))!.data;
            expect(settings[1]).to.equal(0);
            expect(settings.filter(value => value !== 0).length).to.be.greaterThan(20);
        });

    it("makes none for the wrong model or a missing system disk", () => {
        const hardDisk = makeHardSession(TrsdosFormatDos.LDOS_5_3, 1, {"CONFIG/SYS": CONFIG}).hardDisk;
        expect(makeHardDiskBootFloppyFor(TEMPLATES, hardDisk, 1)).not.to.equal(undefined);
        expect(makeHardDiskBootFloppyFor(TEMPLATES, hardDisk, 3)).to.equal(undefined);
        expect(makeHardDiskBootFloppyFor(new PrefetchedTemplateSource({}), hardDisk, 1)).to.equal(undefined);
    });
});
