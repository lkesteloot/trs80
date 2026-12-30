import {
    decodeBasicProgram, decodeHdvHardDisk, decodeTrs80File, FloppyDisk, HARD_DISK_SECTOR_SIZE, HDV_HEADER_SIZE, HdvHardDisk,
} from "trs80-base";
import {describe, expect, it} from "vitest";
import {CassettePlayer} from "./CassettePlayer.js";
import {Config, ModelType} from "./Config.js";
import {Keyboard} from "./Keyboard.js";
import {SilentSoundPlayer} from "./SoundPlayer.js";
import {Trs80} from "./Trs80.js";
import {Trs80Screen} from "./Trs80Screen.js";

/** Where the boot sector's program puts the floppy controller's status. */
const STATUS_ADDRESS = 0x5000;

/** Where the test puts a non-zero byte to have the boot sector's program use the hard disk. */
const GO_ADDRESS = 0x5001;

/**
 * A Model I boot sector that waits to be told to use the hard disk, and then keeps reading the floppy
 * controller's status.
 */
const BOOT_SECTOR = [
    0xF3,               // 4200 di
    0x3A, 0x01, 0x50,   // 4201 ld a,(GO_ADDRESS)
    0xB7,               // 4204 or a
    0x28, 0xFA,         // 4205 jr z,4201h
    0x3E, 0x10,         // 4207 ld a,10h (restore)
    0xD3, 0xCF,         // 4209 out (0CFh),a
    0x3A, 0xEC, 0x37,   // 420B ld a,(37ECh)
    0x32, 0x00, 0x50,   // 420E ld (STATUS_ADDRESS),a
    0x18, 0xF8,         // 4211 jr 420Bh
];

/**
 * Make a Model I floppy with the boot sector above.
 */
function makeBootFloppy(): FloppyDisk {
    const binary = new Uint8Array(35*10*256);
    binary.set(BOOT_SECTOR);
    return decodeTrs80File(binary, {filename: "boot.jv1"}) as FloppyDisk;
}

/**
 * Make an empty hard disk.
 */
function makeHardDisk(): HdvHardDisk {
    const binary = new Uint8Array(HDV_HEADER_SIZE + 10*32*HARD_DISK_SECTOR_SIZE);
    binary.set([0x56, 0xCB, 0x10, 0, 1, 4]);
    binary[28] = 10;
    binary[29] = 32;
    return decodeHdvHardDisk(binary)!;
}

/**
 * A Model I with a hard disk, and the boot floppies that were made for it.
 */
class Setup {
    public readonly trs80: Trs80;
    public readonly hardDisk = makeHardDisk();
    public readonly bootFloppies: FloppyDisk[] = [];

    /**
     * @param stays whether the boot floppies stay when the DOS has started.
     */
    constructor(stays = false) {
        const config = Config.makeDefault().edit().withModelType(ModelType.MODEL1).build();
        this.trs80 = new Trs80(config, new Trs80Screen(), new Keyboard(), new CassettePlayer(), new SilentSoundPlayer());
        this.trs80.setHardDiskBootDiskMaker((hardDisk, model) => {
            expect(hardDisk).to.equal(this.hardDisk);
            expect(model).to.equal(1);
            const floppy = makeBootFloppy();
            this.bootFloppies.push(floppy);
            return {floppy, stays};
        });
    }

    /**
     * Run for some emulated seconds.
     */
    public run(seconds: number): void {
        const end = this.trs80.tStateCount + seconds*this.trs80.clockHz;
        while (this.trs80.tStateCount < end) {
            this.trs80.step();
        }
    }

    /**
     * Have the boot sector's program use the hard disk, and clear the byte again so that it waits after the next boot.
     */
    public useHardDisk(): void {
        this.trs80.writeMemory(GO_ADDRESS, 1);
        this.run(0.1);
        this.trs80.writeMemory(GO_ADDRESS, 0);
    }

    /**
     * Whether the boot sector's program is running.
     */
    public isBooted(): boolean {
        const pc = this.trs80.z80.regs.pc;
        return pc >= 0x4200 && pc < 0x4200 + BOOT_SECTOR.length;
    }
}

describe("booting a hard disk", () => {
    it("inserts a floppy for the ROM, and ejects it when the hard disk is used", () => {
        const setup = new Setup();
        const trs80 = setup.trs80;
        trs80.runTrs80File(setup.hardDisk);
        expect(trs80.getHardDisk(0)).to.equal(setup.hardDisk);
        expect(setup.bootFloppies).to.have.length(0);
        setup.run(4);
        expect(setup.isBooted()).to.equal(true);
        expect(setup.bootFloppies).to.have.length(1);
        expect(trs80.getFloppyDisk(0)).to.equal(setup.bootFloppies[0]);
        expect(setup.bootFloppies[0].isWriteProtected()).to.equal(true);

        setup.useHardDisk();
        expect(trs80.getFloppyDisk(0)).to.equal(undefined);
        // The DOS sees an empty drive, not a missing controller, which would look busy forever.
        expect(trs80.readMemory(STATUS_ADDRESS) & 0x01).to.equal(0);
        expect(setup.bootFloppies).to.have.length(1);
    });

    it("makes another floppy after a reset", () => {
        const setup = new Setup();
        setup.trs80.runTrs80File(setup.hardDisk);
        setup.run(4);
        // Before the first one is ejected.
        setup.trs80.reset();
        expect(setup.trs80.getFloppyDisk(0)).to.equal(undefined);
        setup.run(4);
        expect(setup.bootFloppies).to.have.length(2);
        setup.useHardDisk();
        // After it.
        setup.trs80.pressResetButton();
        setup.run(4);
        expect(setup.bootFloppies).to.have.length(3);
        expect(setup.isBooted()).to.equal(true);
    });

    it("boots a floppy in drive 0 instead, and leaves it there", () => {
        const setup = new Setup();
        setup.trs80.loadHardDisk(setup.hardDisk, 0);
        const floppy = makeBootFloppy();
        setup.trs80.loadFloppyDisk(floppy, 0);
        setup.trs80.reset();
        setup.run(4);
        setup.useHardDisk();
        expect(setup.bootFloppies).to.have.length(0);
        expect(setup.trs80.getFloppyDisk(0)).to.equal(floppy);
    });

    it("holds a floppy that the user inserts while booting until the DOS has started", () => {
        const setup = new Setup();
        const trs80 = setup.trs80;
        trs80.runTrs80File(setup.hardDisk);
        setup.run(4);
        const floppy = makeBootFloppy();
        let readCount = 0;
        const originalRead = floppy.readSector.bind(floppy);
        floppy.readSector = (...args) => {
            readCount += 1;
            return originalRead(...args);
        };
        trs80.loadFloppyDisk(floppy, 0);
        expect(trs80.getFloppyDisk(0)).to.equal(floppy);
        setup.run(1);
        expect(readCount).to.equal(0);
        setup.useHardDisk();
        expect(trs80.getFloppyDisk(0)).to.equal(floppy);
    });

    it("saves and restores in the middle of booting", () => {
        const setup = new Setup();
        const trs80 = setup.trs80;
        trs80.runTrs80File(setup.hardDisk);
        setup.run(4);
        const state = trs80.save();
        setup.useHardDisk();
        expect(trs80.getFloppyDisk(0)).to.equal(undefined);
        trs80.restore(state);
        expect(trs80.getFloppyDisk(0)).to.equal(setup.bootFloppies[0]);
        setup.useHardDisk();
        expect(trs80.getFloppyDisk(0)).to.equal(undefined);
    });

    it("leaves a floppy that stays, until the next boot", () => {
        const setup = new Setup(true);
        const trs80 = setup.trs80;
        trs80.runTrs80File(setup.hardDisk);
        setup.run(4);
        setup.useHardDisk();
        setup.run(1);
        expect(trs80.getFloppyDisk(0)).to.equal(setup.bootFloppies[0]);
        const state = trs80.save();
        // On a Model I this doesn't reset the machine, but has the ROM boot it.
        trs80.pressResetButton();
        setup.run(4);
        expect(setup.bootFloppies).to.have.length(2);
        expect(trs80.getFloppyDisk(0)).to.equal(setup.bootFloppies[1]);
        expect(setup.isBooted()).to.equal(true);
        setup.useHardDisk();
        trs80.reset();
        setup.run(4);
        expect(setup.bootFloppies).to.have.length(3);
        trs80.restore(state);
        expect(trs80.getFloppyDisk(0)).to.equal(setup.bootFloppies[0]);
        trs80.pressResetButton();
        setup.run(4);
        expect(setup.bootFloppies).to.have.length(4);
    });

    it("replaces a floppy that stays with the user's, once the DOS has started", () => {
        for (const insertWhileBooting of [false, true]) {
            const setup = new Setup(true);
            const trs80 = setup.trs80;
            const floppy = makeBootFloppy();
            trs80.runTrs80File(setup.hardDisk);
            setup.run(4);
            if (insertWhileBooting) {
                trs80.loadFloppyDisk(floppy, 0);
            }
            setup.useHardDisk();
            if (!insertWhileBooting) {
                trs80.loadFloppyDisk(floppy, 0);
            }
            expect(trs80.getFloppyDisk(0)).to.equal(floppy);
            // It boots from now on, and ejecting it lets the hard disk boot again.
            trs80.reset();
            setup.run(4);
            expect(setup.bootFloppies).to.have.length(1);
            trs80.loadFloppyDisk(undefined, 0);
            trs80.reset();
            setup.run(4);
            expect(setup.bootFloppies).to.have.length(2);
        }
    });

    it("goes to Basic if there's no floppy for the hard disk", () => {
        const setup = new Setup();
        setup.trs80.setHardDiskBootDiskMaker(() => undefined);
        setup.trs80.runTrs80File(setup.hardDisk);
        setup.run(4);
        expect(setup.trs80.getFloppyDisk(0)).to.equal(undefined);
        expect(setup.isBooted()).to.equal(false);
    });

    it("doesn't boot the hard disk when running a program", () => {
        const setup = new Setup();
        setup.trs80.loadHardDisk(setup.hardDisk, 0);
        setup.trs80.runTrs80File(decodeBasicProgram(new Uint8Array([0xFF, 0, 0]))!);
        setup.run(4);
        expect(setup.bootFloppies).to.have.length(0);
    });
});
