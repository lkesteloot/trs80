import {describe, expect, it} from "vitest";
import {decodeHdvHardDisk, HARD_DISK_SECTOR_SIZE, HDV_HEADER_SIZE, HdvHardDisk} from "trs80-base";
import {CassettePlayer} from "./CassettePlayer.js";
import {Config, ModelType} from "./Config.js";
import {HardDiskController} from "./HardDiskController.js";
import {Keyboard} from "./Keyboard.js";
import {SilentSoundPlayer} from "./SoundPlayer.js";
import {Trs80} from "./Trs80.js";
import {Trs80Screen} from "./Trs80Screen.js";

// Ports.
const WRITE_PROTECT = 0xC0;
const CONTROL = 0xC1;
const DATA = 0xC8;
const ERROR = 0xC9;
const SECTOR_COUNT = 0xCA;
const SECTOR_NUMBER = 0xCB;
const CYLINDER_LOW = 0xCC;
const CYLINDER_HIGH = 0xCD;
const SIZE_DRIVE_HEAD = 0xCE;
const STATUS = 0xCF;
const COMMAND = 0xCF;

// Commands.
const RESTORE = 0x10;
const READ = 0x20;
const READ_MULTIPLE = 0x24;
const WRITE = 0x30;
const FORMAT = 0x50;
const SEEK = 0x70;

// Status and error values.
const IDLE = 0x50;
const IDLE_DRQ = 0x58;
const FAILED = 0x51;
const NOT_FOUND = 0x10;
const ABORTED = 0x04;

// The size bits of the size/drive/head register for 512 bytes.
const SIZE_512 = 0x20;

// The test disk's layout.
const CYLINDERS = 300;
const HEADS = 2;
const SECTORS = 32;

/**
 * The byte that fills a sector of the test disk.
 */
function sectorFill(cylinder: number, head: number, sector: number): number {
    return (cylinder*7 + head*61 + sector*3 + 1) & 0xFF;
}

/**
 * Make a hard disk with over 256 cylinders, whose sectors are each filled with sectorFill().
 *
 * @param writeProtected whether the image's own flag is set.
 */
function makeHardDisk(writeProtected = false): HdvHardDisk {
    const binary = new Uint8Array(HDV_HEADER_SIZE + CYLINDERS*HEADS*SECTORS*HARD_DISK_SECTOR_SIZE);
    binary.set([0x56, 0xCB, 0x10, 0, 1, 4, 0, writeProtected ? 0x80 : 0]);
    binary[29] = HEADS*SECTORS;
    let offset = HDV_HEADER_SIZE;
    for (let cylinder = 0; cylinder < CYLINDERS; cylinder++) {
        for (let head = 0; head < HEADS; head++) {
            for (let sector = 0; sector < SECTORS; sector++) {
                binary.fill(sectorFill(cylinder, head, sector), offset, offset + HARD_DISK_SECTOR_SIZE);
                offset += HARD_DISK_SECTOR_SIZE;
            }
        }
    }
    const hardDisk = decodeHdvHardDisk(binary);
    if (hardDisk === undefined) {
        throw new Error("Can't decode the test hard disk");
    }
    return hardDisk;
}

/**
 * Make a controller with a disk in one drive.
 */
function makeController(hardDisk = makeHardDisk(), drive = 0, writeProtected = false): HardDiskController {
    const controller = new HardDiskController();
    controller.loadHardDisk(hardDisk, drive, writeProtected);
    return controller;
}

/**
 * Set the registers that say which sector to transfer, as a driver does.
 */
function setPosition(controller: HardDiskController, cylinder: number, head: number, sector: number,
                     drive = 0): void {
    controller.writePort(SIZE_DRIVE_HEAD, (drive << 3) | head);
    controller.writePort(SECTOR_NUMBER, sector);
    controller.writePort(CYLINDER_LOW, cylinder & 0xFF);
    controller.writePort(CYLINDER_HIGH, cylinder >> 8);
}

/**
 * Read a block of bytes from the data port, as INIR does.
 */
function readBlock(controller: HardDiskController): number[] {
    return Array.from({length: HARD_DISK_SECTOR_SIZE}, () => controller.readPort(DATA));
}

/**
 * Write a block of the same byte to the data port, as OTIR does.
 */
function writeBlock(controller: HardDiskController, value: number, length = HARD_DISK_SECTOR_SIZE): void {
    for (let i = 0; i < length; i++) {
        controller.writePort(DATA, value);
    }
}

describe("HardDiskController", () => {
    it("reads the sector that the registers say", () => {
        const controller = makeController();
        for (const [cylinder, head, sector] of [[0, 0, 0], [5, 1, 31], [299, 1, 17]]) {
            setPosition(controller, cylinder, head, sector);
            controller.writePort(COMMAND, READ);
            expect(controller.readPort(STATUS)).to.equal(IDLE_DRQ);
            const expected = sectorFill(cylinder, head, sector);
            expect(readBlock(controller).every(value => value === expected)).to.equal(true);
        }
    });

    it("drops DRQ when the sector has been read", () => {
        const controller = makeController();
        setPosition(controller, 0, 0, 0);
        controller.writePort(COMMAND, READ);
        for (let i = 0; i < HARD_DISK_SECTOR_SIZE - 1; i++) {
            controller.readPort(DATA);
        }
        expect(controller.readPort(STATUS)).to.equal(IDLE_DRQ);
        controller.readPort(DATA);
        expect(controller.readPort(STATUS)).to.equal(IDLE);
    });

    it("reads sector 0 for the number just past the last sector, and no higher", () => {
        const controller = makeController();
        setPosition(controller, 3, 0, SECTORS);
        controller.writePort(COMMAND, READ);
        expect(controller.readPort(DATA)).to.equal(sectorFill(3, 0, 0));

        setPosition(controller, 3, 0, SECTORS + 1);
        controller.writePort(COMMAND, READ);
        expect(controller.readPort(STATUS)).to.equal(FAILED);
    });

    it("writes a sector once it has all of its bytes, and ignores any more", () => {
        const hardDisk = makeHardDisk();
        const controller = makeController(hardDisk);
        let writeCount = 0;
        hardDisk.onWrite.subscribe(() => writeCount++);

        setPosition(controller, 7, 1, 9);
        controller.writePort(COMMAND, WRITE);
        expect(controller.readPort(STATUS)).to.equal(IDLE_DRQ);
        writeBlock(controller, 0xAA, HARD_DISK_SECTOR_SIZE - 1);
        expect(writeCount).to.equal(0);
        writeBlock(controller, 0xAA, 10);
        expect(writeCount).to.equal(1);
        expect(controller.readPort(STATUS)).to.equal(IDLE);

        expect(hardDisk.readSector(7, 1, 9)!.every(value => value === 0xAA)).to.equal(true);
        expect(hardDisk.readSector(7, 1, 10)![0]).to.equal(sectorFill(7, 1, 10));
    });

    it("fails a write if the sector size changes in the middle of it", () => {
        const hardDisk = makeHardDisk();
        const controller = makeController(hardDisk);
        setPosition(controller, 1, 0, 2);
        controller.writePort(COMMAND, WRITE);
        writeBlock(controller, 0x77, HARD_DISK_SECTOR_SIZE - 1);
        controller.writePort(SIZE_DRIVE_HEAD, SIZE_512);
        writeBlock(controller, 0x77, 1);
        expect(controller.readPort(STATUS)).to.equal(FAILED);
        expect(controller.readPort(ERROR)).to.equal(NOT_FOUND);
        expect(hardDisk.readSector(1, 0, 2)![0]).to.equal(sectorFill(1, 0, 2));
    });

    it("silently doesn't write to a protected disk, but says that it's protected", () => {
        const byImage = makeHardDisk(true);
        const bySwitch = makeHardDisk();
        const writable = makeHardDisk();
        const controller = new HardDiskController();
        controller.loadHardDisk(byImage, 0, false);
        controller.loadHardDisk(bySwitch, 1, true);
        controller.loadHardDisk(writable, 3, false);
        // The top bit is drive 0.
        expect(controller.readPort(WRITE_PROTECT) & 0xF0).to.equal(0xC0);

        for (const [drive, hardDisk] of [[0, byImage], [1, bySwitch]] as const) {
            setPosition(controller, 0, 0, 0, drive);
            controller.writePort(COMMAND, WRITE);
            writeBlock(controller, 0xAA);
            expect(controller.readPort(STATUS)).to.equal(IDLE);
            expect(hardDisk.readSector(0, 0, 0)![0]).to.equal(sectorFill(0, 0, 0));
        }
    });

    it("can't find sectors that aren't on the disk", () => {
        const controller = makeController();
        for (const [cylinder, head] of [[CYLINDERS, 0], [0, HEADS]]) {
            setPosition(controller, cylinder, head, 0);
            controller.writePort(COMMAND, READ);
            expect(controller.readPort(STATUS)).to.equal(FAILED);
            expect(controller.readPort(ERROR)).to.equal(NOT_FOUND);

            controller.writePort(COMMAND, WRITE);
            writeBlock(controller, 0xAA);
            expect(controller.readPort(STATUS)).to.equal(FAILED);
            expect(controller.readPort(ERROR)).to.equal(NOT_FOUND);
        }

        // Nor sectors of another size.
        setPosition(controller, 0, 0, 0);
        controller.writePort(SIZE_DRIVE_HEAD, SIZE_512);
        controller.writePort(COMMAND, READ);
        expect(controller.readPort(ERROR)).to.equal(NOT_FOUND);
    });

    it("fails commands to a drive with no disk, and clears the error with the next command", () => {
        const controller = makeController();
        controller.writePort(SIZE_DRIVE_HEAD, 2 << 3);
        controller.writePort(COMMAND, RESTORE);
        expect(controller.readPort(STATUS)).to.equal(FAILED);
        expect(controller.readPort(ERROR)).to.equal(ABORTED);

        controller.writePort(SIZE_DRIVE_HEAD, 0);
        controller.writePort(COMMAND, SEEK);
        expect(controller.readPort(STATUS)).to.equal(IDLE);
        expect(controller.readPort(ERROR)).to.equal(0);
    });

    it("selects among drives", () => {
        const other = makeHardDisk();
        other.writeSector(0, 0, 0, new Uint8Array(HARD_DISK_SECTOR_SIZE).fill(0x99));
        const controller = makeController();
        controller.loadHardDisk(other, 2, false);
        setPosition(controller, 0, 0, 0, 2);
        controller.writePort(COMMAND, READ);
        expect(controller.readPort(DATA)).to.equal(0x99);
    });

    it("refuses multiple-sector transfers", () => {
        const controller = makeController();
        setPosition(controller, 0, 0, 0);
        controller.writePort(COMMAND, READ_MULTIPLE);
        expect(controller.readPort(STATUS)).to.equal(FAILED);
        expect(controller.readPort(ERROR)).to.equal(ABORTED);
    });

    it("formats once it has the sector table, ignoring the rest of the buffer", () => {
        const hardDisk = makeHardDisk();
        const controller = makeController(hardDisk);
        setPosition(controller, 0, 0, 0);
        controller.writePort(SECTOR_COUNT, SECTORS);
        controller.writePort(COMMAND, FORMAT);
        writeBlock(controller, 0, 2*SECTORS - 1);
        expect(controller.readPort(STATUS)).to.equal(IDLE_DRQ);
        writeBlock(controller, 0, HARD_DISK_SECTOR_SIZE - (2*SECTORS - 1));
        expect(controller.readPort(STATUS)).to.equal(IDLE);
        // The rest of the buffer didn't go anywhere.
        expect(hardDisk.readSector(0, 0, 0)![0]).to.equal(sectorFill(0, 0, 0));
    });

    it("requests an interrupt when a command ends, until the status is read", () => {
        const controller = makeController();
        controller.writePort(COMMAND, RESTORE);
        expect(controller.readPort(WRITE_PROTECT)).to.equal(0x01);
        controller.readPort(STATUS);
        expect(controller.readPort(WRITE_PROTECT)).to.equal(0x00);
    });

    it("clears its registers on a software reset, and keeps its disks", () => {
        const controller = makeController();
        setPosition(controller, 299, 1, 5);
        controller.writePort(COMMAND, READ);
        controller.writePort(CONTROL, 0x10);
        controller.writePort(CONTROL, 0x0C);
        expect(controller.readPort(CONTROL)).to.equal(0x0C);
        expect(controller.readPort(STATUS)).to.equal(IDLE);
        expect(controller.readPort(CYLINDER_HIGH)).to.equal(0);
        expect(controller.isConnected()).to.equal(true);
    });

    it("saves and restores in the middle of a sector", () => {
        const controller = makeController();
        setPosition(controller, 1, 0, 0);
        controller.writePort(COMMAND, WRITE);
        writeBlock(controller, 0x11, 100);
        const state = controller.save();
        writeBlock(controller, 0x22, 156);

        controller.restore(state);
        writeBlock(controller, 0x33, 155);
        expect(controller.readPort(STATUS)).to.equal(IDLE_DRQ);
        writeBlock(controller, 0x33, 1);
        const sector = controller.getHardDisk(0)!.readSector(1, 0, 0)!;
        expect([sector[0], sector[99], sector[100], sector[255]]).to.eql([0x11, 0x11, 0x33, 0x33]);
    });
});

describe("the hard disk in a machine", () => {
    /**
     * Make a headless machine.
     */
    function makeMachine(modelType: ModelType): Trs80 {
        const config = Config.makeDefault().edit().withModelType(modelType).build();
        return new Trs80(config, new Trs80Screen(), new Keyboard(), new CassettePlayer(), new SilentSoundPlayer());
    }

    it("is there only when a disk is loaded", () => {
        const trs80 = makeMachine(ModelType.MODEL1);
        expect(trs80.readPort(STATUS)).to.equal(0xFF);
        const hardDisk = makeHardDisk();
        trs80.loadHardDisk(hardDisk, 1);
        expect(trs80.getHardDisk(0)).to.equal(undefined);
        expect(trs80.getHardDisk(1)).to.equal(hardDisk);
        expect(trs80.readPort(STATUS)).to.equal(IDLE);
        // A DOS that's using it would wait forever if nothing answered.
        trs80.loadHardDisk(undefined, 1);
        expect(trs80.readPort(STATUS)).to.equal(IDLE);
        trs80.reset();
        expect(trs80.readPort(STATUS)).to.equal(0xFF);
        expect(() => trs80.loadHardDisk(hardDisk, 4)).to.throw("Invalid hard drive number");
    });

    it.each([ModelType.MODEL3, ModelType.MODEL4])("is on the external bus of model type %s", modelType => {
        const trs80 = makeMachine(modelType);
        trs80.loadHardDisk(makeHardDisk(), 0);
        expect(trs80.readPort(STATUS)).to.equal(0xFF);
        trs80.writePort(0xEC, 0x10);
        expect(trs80.readPort(STATUS)).to.equal(IDLE);
    });

    it("is part of the saved state", () => {
        const trs80 = makeMachine(ModelType.MODEL1);
        trs80.loadHardDisk(makeHardDisk(), 0);
        trs80.writePort(SECTOR_NUMBER, 5);
        const state = trs80.save();
        trs80.reset();
        expect(trs80.readPort(SECTOR_NUMBER)).to.equal(0);
        trs80.restore(state);
        expect(trs80.readPort(SECTOR_NUMBER)).to.equal(5);
    });
});
