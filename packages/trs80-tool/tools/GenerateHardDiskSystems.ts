// Makes ../trs80-disk/templates/hard-disk-systems.json: for each DOS that can boot from a hard disk, the hard disk
// driver and the CONFIG/SYS that loads it. It runs the DOS's own system disk in the emulator, installs the driver for
// the partitions that "disk create" makes by default, and has the DOS save its configuration (SYSGEN). trs80-disk's
// HardDiskSystem.ts rewrites the drive table in the CONFIG/SYS for each new disk.
//
// This is only needed when a driver or a system disk changes. Run with
// "npx tsx tools/GenerateHardDiskSystems.ts [HARD_DISK_DIR]" from packages/trs80-tool. The directory has the hard disk
// images that the drivers come from; see templates/README.md.

import fs from "fs";
import os from "os";
import path from "path";
import zlib from "zlib";
import {fileURLToPath} from "url";
import {
    decodeFloppyFileSystem, decodeTrs80File, findHardDiskPartitions, FloppyDisk, HdvHardDisk, Trsdos, TrsdosFormatDos,
} from "trs80-base";
import {
    type BootModel, createFloppy, createHardDisk, DiskSession, DiskWritePurpose, type HardDiskSystemJson,
} from "trs80-disk";
import {
    BasicLevel, CassettePlayer, Config, getDefaultRamSize, Keyboard, modelTypeFromNumber, SilentSoundPlayer, Trs80,
    Trs80Screen,
} from "trs80-emulator";
import {NODE_TEMPLATES} from "../src/disk/NodeTemplates.js";

const DEFAULT_HARD_DISK_DIR = path.join(os.homedir(), "mine/trs80-floppy-regress/disks/hard");
const OUTPUT_PATH = fileURLToPath(new URL("../../trs80-disk/templates/hard-disk-systems.json", import.meta.url));

const CONFIG_FILENAME = "CONFIG/SYS";

/**
 * The first drive that the hard disk's partitions are installed as. The floppies are before it.
 */
const FIRST_HARD_DRIVE = 4;

/**
 * How long to wait for the DOS to boot, and to do a command, in seconds of its own time.
 */
const BOOT_SECONDS = 15;
const COMMAND_SECONDS = 8;

/**
 * A DOS to make the files for.
 */
interface SystemSource {
    /** The name of the system disk template, which is the key in the output. */
    name: string;
    /** The DOS. */
    dos: TrsdosFormatDos;
    /** The model to run it on. */
    model: BootModel;
    /** The hard disk image that has the driver. */
    imageFilename: string;
    /** The driver's name on it. */
    driver: string;
    /** The command that saves the configuration. */
    sysgen: string;
}

const SOURCES: readonly SystemSource[] = [
    {
        name: "ldos-5.3.1-model1",
        dos: TrsdosFormatDos.LDOS_5_3,
        model: 1,
        imageFilename: "m1-ldos531-keil.hdv.gz",
        driver: "RSHARD1/DCT",
        sysgen: "SYSTEM (SYSGEN)",
    },
    {
        name: "ldos-5.3.1-model3",
        dos: TrsdosFormatDos.LDOS_5_3,
        model: 3,
        imageFilename: "m3-ldos531.hdv.gz",
        driver: "RSHARD5/DCT",
        sysgen: "SYSTEM (SYSGEN)",
    },
    {
        name: "lsdos-6.3.1-model4",
        dos: TrsdosFormatDos.LSDOS_6_3,
        model: 4,
        imageFilename: "hxchard-lsdos6-6part.hdv.gz",
        driver: "RSHARD6/DCT",
        sysgen: "SYSGEN",
    },
];

/**
 * Read a file from a TRSDOS-family file system.
 *
 * @throws Error if it isn't there.
 */
function readFile(trsdos: Trsdos, name: string): Uint8Array {
    const dirEntry = trsdos.getDirEntries(true).find(entry => entry.getFilename("/") === name);
    if (dirEntry === undefined) {
        throw new Error("There's no " + name);
    }
    return trsdos.readFile(dirEntry);
}

/**
 * Read the driver from the first partition of a hard disk image.
 */
function readDriver(source: SystemSource, hardDiskDir: string): Uint8Array {
    const binary = zlib.gunzipSync(fs.readFileSync(path.join(hardDiskDir, source.imageFilename)));
    const hardDisk = decodeTrs80File(new Uint8Array(binary), {filename: "driver.hdv"});
    if (!(hardDisk instanceof HdvHardDisk)) {
        throw new Error(source.imageFilename + " isn't a hard disk");
    }
    return readFile(findHardDiskPartitions(hardDisk)[0].trsdos, source.driver);
}

/**
 * Make the floppy to run: the DOS's system disk, with only its system files and the driver, and no CONFIG/SYS, so that
 * nothing but the driver ends up in the new one.
 */
function makeFloppy(source: SystemSource, driver: Uint8Array): FloppyDisk {
    const session = DiskSession.fromBinary("boot.dmk", undefined, {templates: NODE_TEMPLATES});
    createFloppy(session, {
        format: {
            dos: source.dos,
            model: source.model,
            cylinders: undefined,
            sides: undefined,
            density: undefined,
            name: undefined,
            date: undefined,
        },
        system: true,
        minimal: true,
        force: false,
    });
    session.changeTrsdos(DiskWritePurpose.CHANGE, writer => {
        const config = writer.findFile(CONFIG_FILENAME);
        if (config !== undefined) {
            writer.deleteFile(config);
        }
        const [name, extension] = source.driver.split("/");
        writer.addFile({name, extension}, driver);
    });
    return session.floppy;
}

/**
 * Run the DOS, install the driver, and save the configuration.
 *
 * @return the CONFIG/SYS file.
 */
function makeConfig(source: SystemSource, driver: Uint8Array): Uint8Array {
    const session = DiskSession.fromBinary("new.hdv", undefined, {templates: NODE_TEMPLATES});
    const {heads, cylinders, partitionCount} = createHardDisk(session, {
        dos: source.dos,
        heads: undefined,
        cylinders: undefined,
        partitions: undefined,
        model: source.model,
        name: undefined,
        date: undefined,
        system: false,
        force: false,
    });
    const partitionCylinders = Math.floor(cylinders/partitionCount);

    const modelType = modelTypeFromNumber(source.model);
    const config = Config.makeDefault()
        .edit()
        .withModelType(modelType)
        .withBasicLevel(BasicLevel.LEVEL2)
        .withRamSize(getDefaultRamSize(modelType))
        .build();
    const screen = new Trs80Screen();
    const keyboard = new Keyboard();
    const trs80 = new Trs80(config, screen, keyboard, new CassettePlayer(), new SilentSoundPlayer());
    const floppy = makeFloppy(source, driver);
    trs80.loadFloppyDisk(floppy, 0);
    trs80.loadHardDisk(session.hardDisk, 0);
    trs80.reset();
    const run = (seconds: number) => {
        const end = trs80.tStateCount + seconds*trs80.clockHz;
        while (trs80.tStateCount < end) {
            trs80.step();
        }
    };
    const type = (line: string) => {
        keyboard.simulateKeyboardText(line + "\n");
        run(COMMAND_SECONDS);
    };

    run(BOOT_SECONDS);
    for (let drive = FIRST_HARD_DRIVE; drive < 8; drive++) {
        type("SYSTEM (DRIVE=" + drive + ",DRIVER=\"" + source.driver.replace("/DCT", "") + "\")");
        type("1");
        if (drive === FIRST_HARD_DRIVE) {
            // The step rate, and then the shape of the whole disk, which it asks only once.
            type("");
            type(String(cylinders));
            type(String(heads));
        }
        type(String(heads));
        type(String(partitionCylinders));
    }
    type(source.sysgen);

    const fileSystem = decodeFloppyFileSystem(floppy);
    if (!(fileSystem instanceof Trsdos)) {
        throw new Error("Can't read the floppy that " + source.name + " wrote");
    }
    try {
        return readFile(fileSystem, CONFIG_FILENAME);
    } catch (e) {
        throw new Error(source.name + " didn't save its configuration. Its screen:\n" + screen.asString());
    }
}

/**
 * Make the files for every DOS and write them out.
 */
function main(): void {
    const hardDiskDir = process.argv[2] ?? DEFAULT_HARD_DISK_DIR;
    const systems: { [name: string]: HardDiskSystemJson } = {};
    for (const source of SOURCES) {
        const driver = readDriver(source, hardDiskDir);
        const config = makeConfig(source, driver);
        systems[source.name] = {
            driverName: source.driver,
            driver: Buffer.from(driver).toString("hex"),
            config: Buffer.from(config).toString("hex"),
        };
        console.log(source.name + ": " + source.driver + " is " + driver.length + " bytes and " + CONFIG_FILENAME +
            " " + config.length);
    }
    fs.writeFileSync(OUTPUT_PATH, JSON.stringify(systems, undefined, 4) + "\n");
    console.log("Wrote " + OUTPUT_PATH);
}

main();
