import fs from "fs";
import os from "os";
import path from "path";
import {
    BootSectorDos, BootTrackDos, CmdLoadBlockChunk, CmdTransferAddressChunk, Cpm, Density, DosFamily, type DosName, dosNameToString, encodeCmdProgram, type FloppyDisk, type HardDisk, type KnownFloppyFileSystem, makeDosName,
    MicroDos, MicroDosLayout, SectorData, SectorPosition, Trsdos, TrsdosFormatDos, TrsdosVersion, UcsdPascal,
    UNKNOWN_DOS_NAME,
} from "trs80-base";
import {
    BasicLevel, CassettePlayer, Config, getScreenModeDimensions, Keyboard, ModelType, model1ScreenCodeToModel3, SilentSoundPlayer, Trs80, Trs80Screen,
} from "trs80-emulator";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {pressTerminalKey, setUpHardDiskBoot} from "../run.js";
import {ToolError} from "../utils.js";
import {BOOT_COMMAND, type BootEnvironment, bootEnvironment} from "./DiskBoot.js";
import {disk} from "./disk.js";
import {DiskOptionValues} from "./DiskCommandParser.js";
import {
    type BootModel, bootModelToString, chooseBootModel, chooseInfoBootModel, chooseProgramModel, DiskSession, type DiskShellTerminal, DiskWritePurpose,
    findSystemDiskTemplate,
    isModelIIDos, loadSystemDiskTemplate,
} from "trs80-disk";
import {NODE_TEMPLATES} from "./NodeTemplates.js";
import {runDiskLine} from "./DiskShell.js";
import {openDiskSession, saveAndReport, sessionInputFiles} from "./DiskFiles.js";

/**
 * A screen that lets a test read back the displayed text.
 */
class TextScreen extends Trs80Screen {
    /**
     * The screen as one string, a line per row, with graphics characters as "#". The characters
     * are the displayed ones, as Model III codes (the Model I's are different for capitals).
     */
    text(): string {
        const {width, height} = getScreenModeDimensions(this.getScreenMode());
        const chars = this.getDisplayedChars();
        const lines: string[] = [];
        for (let row = 0; row < height; row++) {
            let line = "";
            for (let col = 0; col < width; col++) {
                let ch = chars[row*width + col];
                if (this.config.modelType === ModelType.MODEL1) {
                    ch = model1ScreenCodeToModel3(ch);
                }
                line += ch >= 32 && ch < 128 ? String.fromCharCode(ch) : ch >= 128 ? "#" : " ";
            }
            lines.push(line.trimEnd());
        }
        return lines.join("\n");
    }
}

/**
 * A machine that a test drives by stepping it, instead of letting the timers run it.
 */
class TestMachine {
    public readonly trs80: Trs80;
    public readonly screen = new TextScreen();
    public readonly keyboard = new Keyboard();

    /**
     * Make the machine and boot the floppy in drive 0, or if there's none, the hard disk in hard drive 0.
     */
    constructor(public readonly config: Config, floppy: FloppyDisk | undefined, hardDisk?: HardDisk) {
        this.trs80 = new Trs80(config, this.screen, this.keyboard, new CassettePlayer(), new SilentSoundPlayer());
        setUpHardDiskBoot(this.trs80);
        this.trs80.loadFloppyDisk(floppy, 0);
        this.trs80.loadHardDisk(hardDisk, 0);
        this.trs80.reset();
    }

    /**
     * Run for this many t-states.
     */
    runCycles(cycles: number): void {
        const limit = this.trs80.tStateCount + cycles;
        while (this.trs80.tStateCount < limit) {
            this.trs80.step();
        }
    }

    /**
     * Run until the text is on the screen, up to the given number of emulated seconds.
     *
     * @returns whether it appeared.
     */
    runUntilScreen(text: string, seconds: number): boolean {
        const limit = this.trs80.tStateCount + seconds*this.trs80.clockHz;
        while (this.trs80.tStateCount < limit) {
            for (let i = 0; i < 2000; i++) {
                this.trs80.step();
            }
            if (this.screen.text().includes(text)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Type each character of the text as the terminal's keyboard sends it, and run until the machine has
     * taken all of it.
     */
    typeAtTerminal(text: string): void {
        for (const ch of text) {
            pressTerminalKey(this.keyboard, ch === "\n" ? "Enter" : ch);
        }
        this.runUntilKeysTaken();
    }

    /**
     * Run until the keyboard's queue is empty, up to 30 emulated seconds.
     */
    runUntilKeysTaken(): void {
        const limit = this.trs80.tStateCount + 30*this.trs80.clockHz;
        while (this.keyboard.keyQueue.length > 0 && this.trs80.tStateCount < limit) {
            this.trs80.step();
        }
    }

    /**
     * Type the text and run until the machine has taken all of it.
     */
    type(text: string): void {
        this.keyboard.simulateKeyboardText(text);
        const limit = this.trs80.tStateCount + 30*this.trs80.clockHz;
        while (this.keyboard.keyQueue.length > 0 && this.trs80.tStateCount < limit) {
            this.trs80.step();
        }
    }
}

/**
 * Write different bytes to a sector, as a DOS writing to the disk would, so the floppy dispatches a write.
 */
function overwriteSector(floppy: FloppyDisk, cylinder: number, side: number, sectorNumber: number): void {
    const sectorPosition = SectorPosition.make(cylinder, side, sectorNumber);
    const sector = floppy.readSector(sectorPosition)!;
    floppy.writeSector(sectorPosition, new SectorData(new Uint8Array(sector.data.length).fill(0x55), sectorPosition,
        sector.density));
}

/**
 * Wait for the DOS of a TRSDOS 2.3 system disk to be ready and have it kill a file, which it does by writing
 * to the disk, the way a user would.
 */
function killTest1(machine: TestMachine): void {
    expect(machine.runUntilScreen("DOS READY", 20), machine.screen.text()).to.equal(true);
    machine.type("KILL TEST1/CMD\n");
    expect(machine.runUntilScreen("DOS READY\n", 5)).to.equal(true);
    machine.runCycles(machine.trs80.clockHz);
}

describe("chooseBootModel", () => {
    /**
     * Make a fake TRSDOS-family file system with this DOS and layout, for the DOSes that we have no disk image
     * of.
     */
    function fakeTrsdos(dosName: DosName, version: TrsdosVersion, bootSectorDos?: BootSectorDos): Trsdos {
        return Object.assign(Object.create(Trsdos.prototype), {
            dosName,
            version,
            getBootSectorDos: () => bootSectorDos,
        }) as Trsdos;
    }

    /**
     * Choose the model for a fake TRSDOS-family file system (see fakeTrsdos()) on a fake floppy with this density
     * and no boot sectors.
     */
    function choose(dosName: DosName, version: TrsdosVersion, density: Density, bootSectorDos?: BootSectorDos) {
        const floppy = {
            getGeometry: () => ({ modalDataDensity: density }),
            readSector: () => undefined,
        } as unknown as FloppyDisk;
        return chooseBootModel(fakeTrsdos(dosName, version, bootSectorDos), floppy);
    }

    it("picks the Model I for TRSDOS 2.x on any density", () => {
        expect(choose(makeDosName(DosFamily.TRSDOS, "2.3"), TrsdosVersion.V2_3, Density.SINGLE).model).to.equal(1);
        expect(choose(makeDosName(DosFamily.TRSDOS, "2.x"), TrsdosVersion.V2_3, Density.DOUBLE).model).to.equal(1);
        expect(choose(makeDosName(DosFamily.TRSDOS, "2.7DD"), TrsdosVersion.V2_7, Density.DOUBLE).model).to.equal(1);
    });

    it("picks a hard disk's model for its programs by its DOS alone", () => {
        const model4 = chooseProgramModel(fakeTrsdos(makeDosName(DosFamily.LS_DOS, "6.3"), TrsdosVersion.V2_3), undefined);
        expect(model4.model).to.equal(4);
        expect(model4.guessed).to.equal(false);
        const either = chooseProgramModel(fakeTrsdos(makeDosName(DosFamily.DOSPLUS, "3.5"), TrsdosVersion.V2_3), undefined);
        expect(either.model).to.equal(3);
        expect(either.guessed).to.equal(true);
    });

    it("picks the DOS's own model for a Percom disk", () => {
        const floppy = { getGeometry: () => ({ modalDataDensity: Density.SINGLE }) } as unknown as FloppyDisk;
        const bootTrackDos = Object.assign(Object.create(BootTrackDos.prototype),
            { nameAndVersion: "Percom OS/80 III 2.10", model: 3 }) as BootTrackDos;
        const bootTrackChoice = chooseBootModel(bootTrackDos, floppy);
        expect(bootTrackChoice.model).to.equal(3);
        expect(bootTrackChoice.guessed).to.equal(false);
        expect(bootTrackChoice.reason).to.equal("Percom OS/80 III 2.10 is a Model III DOS");

        const microDos = Object.assign(Object.create(MicroDos.prototype),
            { nameAndVersion: "Percom MicroDOS 1.15", layout: MicroDosLayout.MODEL_I }) as MicroDos;
        const microDosChoice = chooseBootModel(microDos, floppy);
        expect(microDosChoice.model).to.equal(1);
        expect(microDosChoice.guessed).to.equal(false);
        expect(microDosChoice.reason).to.equal("Percom MicroDOS 1.15 is a Model I DOS");

        // OS/80 III is read as a MicroDOS disk in its own layout, and it's the Model III port.
        const os80III = Object.assign(Object.create(MicroDos.prototype),
            { nameAndVersion: "Percom OS/80 III 2.10", layout: MicroDosLayout.OS_80_III }) as MicroDos;
        const os80IIIChoice = chooseBootModel(os80III, floppy);
        expect(os80IIIChoice.model).to.equal(3);
        expect(os80IIIChoice.guessed).to.equal(false);
        expect(os80IIIChoice.reason).to.equal("Percom OS/80 III 2.10 is a Model III DOS");
    });

    /**
     * Make a fake floppy whose only boot sector is a loader. The Model I's addresses the controller at 37ECh, and the
     * Model III's and 4's use its ports.
     */
    function floppyWithLoader(forModelI: boolean): FloppyDisk {
        const density = forModelI ? Density.SINGLE : Density.DOUBLE;
        const data = new Uint8Array(256).map((_, i) => i);
        data.set(forModelI ? [0x21, 0xEC, 0x37, 0x36, 0x03] : [0x3E, 0x81, 0xD3, 0xF4, 0xDB, 0xF0]);
        return {
            getGeometry: () => ({ modalDataDensity: density }),
            readSector: (position: SectorPosition, wanted?: Density) =>
                position.sectorNumber === (forModelI ? 0 : 1) && (wanted ?? density) === density ?
                    { data, density, crcError: false } : undefined,
        } as unknown as FloppyDisk;
    }

    /**
     * Make a fake CP/M disk in the named format, with or without a system on its reserved tracks, and with one file.
     */
    function fakeCpm(name: string, hasSystem: boolean, filename = "CPM3.SYS"): Cpm {
        return Object.assign(Object.create(Cpm.prototype), {
            nameAndVersion: name + " CP/M", format: { name }, hasSystem: () => hasSystem,
            getDirEntries: () => [{ getFilename: () => filename }] }) as Cpm;
    }

    it("picks the model that a CP/M disk boots, and shows none for one that doesn't boot", () => {

        for (const [name, forModelI, model] of [["Montezuma Micro", false, 4], ["Digital Research", false, 4],
            ["Lifeboat", true, 1]] as const) {

            const floppy = floppyWithLoader(forModelI);
            const choice = chooseBootModel(fakeCpm(name, true), floppy);
            expect(choice.model, name).to.equal(model);
            expect(choice.guessed, name).to.equal(false);
            expect(chooseInfoBootModel(fakeCpm(name, true), floppy)?.model, name).to.equal(model);
            // A data disk, though its FORMAT left a loader.
            expect(chooseInfoBootModel(fakeCpm(name, false), floppy), name).to.be.undefined;
        }

        // CP/M Plus's loader without the system that it loads.
        expect(chooseInfoBootModel(fakeCpm("Digital Research", true, "BOOT.ASM"), floppyWithLoader(false))).to.be.undefined;
        // A system disk whose loader isn't one that the ROM finds, and one of another machine.
        expect(chooseInfoBootModel(fakeCpm("Montezuma Micro", true), floppyWithLoader(true))).to.be.undefined;
        expect(chooseInfoBootModel(fakeCpm("LNW Research", true), floppyWithLoader(true))).to.be.undefined;
    });

    it("guesses a Model 4 for a Montezuma Micro data disk with a loader, which says there that it has no CP/M", () => {
        const choice = chooseBootModel(fakeCpm("Montezuma Micro", false), floppyWithLoader(false));
        expect(choice.model).to.equal(4);
        expect(choice.guessed).to.equal(true);
        expect(chooseInfoBootModel(fakeCpm("Montezuma Micro", false), floppyWithLoader(false))).to.be.undefined;
        // Without a loader for the Model 4, it goes by its boot sectors.
        expect(chooseBootModel(fakeCpm("Montezuma Micro", false), floppyWithLoader(true)).model).to.equal(1);
    });

    it("shows the model that a UCSD Pascal system disk boots, and none for the other disks", () => {
        const fakePascal = (filename: string) => Object.assign(Object.create(UcsdPascal.prototype),
            { nameAndVersion: "UCSD Pascal", getDirEntries: () => [{ name: filename }] }) as UcsdPascal;
        expect(chooseInfoBootModel(fakePascal("SYSTEM.PASCAL"), floppyWithLoader(false))?.model).to.equal(3);
        expect(chooseInfoBootModel(fakePascal("SYSTEM.PASCAL"), floppyWithLoader(true))?.model).to.equal(1);
        expect(chooseInfoBootModel(fakePascal("SYSTEM.EDITOR"), floppyWithLoader(true))).to.be.undefined;
    });

    it("picks the Model III for TRSDOS 1.3", () => {
        const choice = choose(makeDosName(DosFamily.TRSDOS, "1.3"), TrsdosVersion.V1_3, Density.DOUBLE);
        expect(choice.model).to.equal(3);
        expect(choice.reason).to.contain("TRSDOS 1.3");
    });

    it("picks the Model 4 for TRSDOS 6, LS-DOS 6 and DOSPLUS IV", () => {
        expect(choose(makeDosName(DosFamily.TRSDOS, "6.2"), TrsdosVersion.V2_3, Density.DOUBLE).model).to.equal(4);
        expect(choose(makeDosName(DosFamily.LS_DOS, "6.3"), TrsdosVersion.V2_3, Density.DOUBLE).model).to.equal(4);
        expect(choose(makeDosName(DosFamily.DOSPLUS_IV), TrsdosVersion.V2_3, Density.DOUBLE).model).to.equal(4);
    });

    it("picks by density for the other DOSes", () => {
        const names = [makeDosName(DosFamily.LDOS, "5.3"), makeDosName(DosFamily.DOSPLUS, "3.4"),
            makeDosName(DosFamily.NEWDOS_80, "2.0"), makeDosName(DosFamily.VTOS, "3.0"), UNKNOWN_DOS_NAME];
        for (const name of names) {
            const text = dosNameToString(name);
            expect(choose(name, TrsdosVersion.V2_3, Density.SINGLE).model, text + " single").to.equal(1);
            expect(choose(name, TrsdosVersion.V2_3, Density.DOUBLE).model, text + " double").to.equal(3);
        }
    });

    it("says the model isn't a guess when the DOS settles it", () => {
        expect(choose(makeDosName(DosFamily.TRSDOS, "2.3"), TrsdosVersion.V2_3, Density.SINGLE).guessed).to.equal(false);
        expect(choose(makeDosName(DosFamily.TRSDOS, "2.7DD"), TrsdosVersion.V2_7, Density.DOUBLE).guessed).to.equal(false);
        expect(choose(makeDosName(DosFamily.TRSDOS, "1.3"), TrsdosVersion.V1_3, Density.DOUBLE).guessed).to.equal(false);
        expect(choose(makeDosName(DosFamily.TRSDOS, "6.2"), TrsdosVersion.V2_3, Density.DOUBLE).guessed).to.equal(false);
        expect(choose(makeDosName(DosFamily.DOSPLUS_IV), TrsdosVersion.V2_3, Density.DOUBLE).guessed).to.equal(false);
    });

    it("says the model is a guess when only the density decides it", () => {
        const name = makeDosName(DosFamily.LDOS, "5.3");
        expect(choose(name, TrsdosVersion.V2_3, Density.SINGLE).guessed).to.equal(true);
        expect(choose(name, TrsdosVersion.V2_3, Density.DOUBLE).guessed).to.equal(true);
    });

    it("falls back to the Model III for DOSPLUS II, a Model II DOS, and says why", () => {
        const name = makeDosName(DosFamily.DOSPLUS_II, "A.01");
        expect(isModelIIDos(name)).to.equal(true);
        expect(isModelIIDos(makeDosName(DosFamily.DOSPLUS, "3.4"))).to.equal(false);
        for (const density of [Density.SINGLE, Density.DOUBLE]) {
            const choice = choose(name, TrsdosVersion.V2_3, density);
            expect(choice.model).to.equal(3);
            expect(choice.guessed).to.equal(true);
            expect(choice.reason).to.contain("is a Model II DOS, which can't be emulated");
        }
    });

    it("picks the Model 4 for Esoteric", () => {
        const choice = choose(makeDosName(DosFamily.ESOTERIC, "3.20"), TrsdosVersion.V2_3, Density.SINGLE);
        expect(choice.model).to.equal(4);
        expect(choice.guessed).to.equal(false);
    });

    it("picks the model that a RAPIDOS boot sector names", () => {
        const rapidos = makeDosName(DosFamily.RAPIDOS, "1.3");
        const cases: [BootSectorDos, number][] = [
            [BootSectorDos.RAPIDOS_3, 3], [BootSectorDos.RAPIDOS_3_STUB, 3],
            [BootSectorDos.RAPIDOS_4, 4], [BootSectorDos.RAPIDOS_4_STUB, 4],
        ];
        for (const [bootSectorDos, model] of cases) {
            const choice = choose(rapidos, TrsdosVersion.V2_3, Density.SINGLE, bootSectorDos);
            expect(choice.model, BootSectorDos[bootSectorDos]).to.equal(model);
            expect(choice.guessed, BootSectorDos[bootSectorDos]).to.equal(false);
        }
    });

    /**
     * A fake floppy whose cylinder 0 holds the boot sectors given: a Model I loader in sector 0 in single
     * density, and a Model III loader or message in sector 1 in double density.
     */
    function bootFloppy(modelILoader: boolean, modelIII: "loader" | "message" | "none",
                        density: Density = Density.SINGLE): FloppyDisk {
        const sectors = new Map<number, SectorData>();
        if (modelILoader) {
            // LD HL,37ECh: the Model I's controller.
            const data = new Uint8Array(256);
            data.set([0x00, 0xFE, 0x11, 0x21, 0xEC, 0x37, 0x36, 0x88]);
            sectors.set(0, new SectorData(data, SectorPosition.make(0, 0, 0), Density.SINGLE));
        }
        if (modelIII !== "none") {
            const data = new Uint8Array(256);
            // OUT (F4h),A and IN A,(F0h), or text.
            data.set(modelIII === "loader" ? [0xF3, 0x3E, 0x81, 0xD3, 0xF4, 0xDB, 0xF0] :
                Array.from("NOT A SYSTEM DISK", c => c.charCodeAt(0)));
            sectors.set(1, new SectorData(data, SectorPosition.make(0, 0, 1), Density.DOUBLE));
        }
        return {
            getGeometry: () => ({ modalDataDensity: density }),
            readSector: (position: SectorPosition) => position.trackPosition.cylinderNumber === 0 &&
                position.trackPosition.side === 0 ? sectors.get(position.sectorNumber) : undefined,
        } as unknown as FloppyDisk;
    }

    it("picks the Model III when there is no TRSDOS-family file system and no boot sector settles it", () => {
        const floppy = bootFloppy(false, "none", Density.DOUBLE);
        expect(chooseBootModel(undefined, floppy).model).to.equal(3);
        expect(chooseBootModel(undefined, floppy).guessed).to.equal(true);
        const cpm = { nameAndVersion: "Montezuma CP/M" } as unknown as KnownFloppyFileSystem;
        expect(chooseBootModel(cpm, floppy).model).to.equal(3);
    });

    it("picks the Model I for a single-density disk without a DOS or a loader", () => {
        // A Model III's ROM can't boot single density; such disks are Model I data disks (MMSForth and the like).
        for (const modelIII of ["none", "message"] as const) {
            const choice = chooseBootModel(undefined, bootFloppy(false, modelIII));
            expect(choice.model, modelIII).to.equal(1);
            expect(choice.guessed, modelIII).to.equal(true);
            expect(choice.reason, modelIII).to.equal("No DOS was recognized on the disk, it has no loader for " +
                "either model, and it's single density, which a Model III can't boot");
        }
    });

    it("picks the Model I for a disk without a DOS whose only loader is the Model I's", () => {
        for (const modelIII of ["none", "message"] as const) {
            const choice = chooseBootModel(undefined, bootFloppy(true, modelIII));
            expect(choice.model, modelIII).to.equal(1);
            expect(choice.guessed, modelIII).to.equal(false);
            expect(choice.reason, modelIII).to.equal(
                "No DOS was recognized on the disk, and only its Model I boot sector is a loader");
        }
        const cpm = { nameAndVersion: "Lifeboat CP/M 1.4" } as unknown as KnownFloppyFileSystem;
        expect(chooseBootModel(cpm, bootFloppy(true, "none")).model).to.equal(1);
    });

    it("picks the Model I for a double-density disk of another DOS with only a Model I boot sector", () => {
        // A Model I double-density disk, such as DOSPLUS 3.4D's: a single-density track 0 that a Model III's
        // ROM can't boot.
        const dosplus = fakeTrsdos(makeDosName(DosFamily.DOSPLUS, "3.4"), TrsdosVersion.V2_3);
        const choice = chooseBootModel(dosplus, bootFloppy(true, "none", Density.DOUBLE));
        expect(choice.model).to.equal(1);
        expect(choice.guessed).to.equal(false);
        expect(choice.reason).to.equal("DOSPLUS 3.4 has a boot sector for the Model I and none for the Model III");

        // With a boot sector for each, the density still decides.
        const dualBoot = chooseBootModel(dosplus, bootFloppy(true, "loader", Density.DOUBLE));
        expect(dualBoot.model).to.equal(3);
        expect(dualBoot.guessed).to.equal(true);
    });

    it("picks the Model III for a single-density disk of another DOS with only a Model III loader", () => {
        // A self-booting Model III game: single-density data and a double-density boot
        // sector. A Model I's ROM finds nothing on it that it can boot.
        const unknown = fakeTrsdos(makeDosName(DosFamily.UNKNOWN), TrsdosVersion.V2_3);
        const choice = chooseBootModel(unknown, bootFloppy(false, "loader"));
        expect(choice.model).to.equal(3);
        expect(choice.guessed).to.equal(true);
        expect(choice.reason).to.contain("only its Model III boot sector is a loader");

        // With a loader for each it's the same.
        const dualBoot = chooseBootModel(unknown, bootFloppy(true, "loader"));
        expect(dualBoot.model).to.equal(3);
        expect(dualBoot.guessed).to.equal(true);
        expect(dualBoot.reason).to.contain("a loader for each model");

        // A Model III sector that only prints a message doesn't make it a Model III disk.
        expect(chooseBootModel(unknown, bootFloppy(false, "message")).model).to.equal(1);
    });

    it("still guesses the Model III when its boot sector is a loader", () => {
        // A Model III loader may be a Model 4 program's, and a dual-boot disk may run on only one machine.
        const onlyModelIII = chooseBootModel(undefined, bootFloppy(false, "loader"));
        expect(onlyModelIII.model).to.equal(3);
        expect(onlyModelIII.guessed).to.equal(true);
        expect(onlyModelIII.reason).to.contain("only its Model III boot sector is a loader");
        const dualBoot = chooseBootModel(undefined, bootFloppy(true, "loader"));
        expect(dualBoot.model).to.equal(3);
        expect(dualBoot.guessed).to.equal(true);
        expect(dualBoot.reason).to.contain("a loader for each model");
    });
});

describe("boot", () => {
    let dir = "";
    let imagePathname = "";

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-boot-"));
        imagePathname = path.join(dir, "test.dmk");
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
        vi.restoreAllMocks();
    });

    /**
     * Run the "disk" command on the image with these words after it, and return what it printed.
     */
    async function runDisk(...words: string[]): Promise<string[]> {
        const spy = vi.spyOn(console, "log").mockImplementation(() => {});
        try {
            await disk([imagePathname, ...words]);
            return spy.mock.calls.map(args => args.join(" "));
        } finally {
            spy.mockRestore();
        }
    }

    /**
     * Run one line of the shell on the session and return what it printed.
     */
    async function run(session: DiskSession, line: string): Promise<string[]> {
        const spy = vi.spyOn(console, "log").mockImplementation(() => {});
        try {
            await runDiskLine(session, line, new DiskOptionValues());
            return spy.mock.calls.map(args => args.join(" "));
        } finally {
            spy.mockRestore();
        }
    }

    /**
     * Pretend that there is a terminal, and replace the machine with a function that is given the config and
     * the floppy it would have run.
     */
    function fakeTerminal(runMachine: BootEnvironment["runMachine"]): void {
        vi.spyOn(bootEnvironment, "isTerminal").mockReturnValue(true);
        vi.spyOn(bootEnvironment, "runMachine").mockImplementation(runMachine);
    }

    /**
     * Make a session on a new disk of this kind, made by the "create" command (with whatever options).
     */
    async function makeSession(...createWords: string[]): Promise<DiskSession> {
        await runDisk("create", ...createWords);
        return openDiskSession(imagePathname);
    }

    /**
     * The names of the files on the session's disk, without system files, in directory order.
     */
    function fileNames(session: DiskSession): string[] {
        return sessionInputFiles(session, false).map(f => f.filename);
    }

    /**
     * The model of a config, as 1, 3, or 4.
     */
    function modelNumber(config: Config): number {
        return config.modelType === ModelType.MODEL1 ? 1 : config.modelType === ModelType.MODEL3 ? 3 : 4;
    }

    it("refuses without a terminal", async () => {
        const session = await makeSession("trsdos-2.3");
        vi.spyOn(bootEnvironment, "isTerminal").mockReturnValue(false);
        const runMachine = vi.spyOn(bootEnvironment, "runMachine");
        await expect(run(session, "boot")).rejects.toThrow("boot needs a terminal");
        expect(runMachine).not.toHaveBeenCalled();
    });

    it("refuses a bad model, and a disk that doesn't exist", async () => {
        const session = await makeSession("trsdos-2.3");
        fakeTerminal(async () => {});
        await expect(run(session, "boot --model 2")).rejects.toThrow("Invalid --model");
        await expect(runDisk("boot")).resolves.toBeDefined();

        fs.rmSync(imagePathname);
        await expect(runDisk("boot")).rejects.toThrow("doesn't exist");
    });

    /**
     * Make a session on a new hard disk whose CONFIG/SYS is a program.
     *
     * @param program the program, or undefined for no CONFIG/SYS.
     * @param dos the DOS.
     * @param model the model that the DOS is for.
     * @param partitionNumber the partition to put it on, which is the last one, and is left selected.
     */
    async function makeHardSession(program: Uint8Array | undefined, dos: TrsdosFormatDos,
                                   model: 1 | 3 | 4, partitionNumber = 1): Promise<DiskSession> {

        const createWords = [dos === TrsdosFormatDos.LDOS_5_3 ? "ldos-5.3" : "lsdos-6.3", "--model", String(model)];
        imagePathname = path.join(dir, "test.hdv");
        const session = await makeSession(...createWords, "--heads", "2", "--cylinders", "100",
            "--partitions", String(partitionNumber));
        session.selectPartition(String(partitionNumber));
        if (program !== undefined) {
            session.changeTrsdos(DiskWritePurpose.CHANGE, writer => {
                writer.addFile({name: "CONFIG", extension: "SYS"}, program, {system: true});
            });
            // The DOS's settings, whose second byte says that there's a CONFIG/SYS.
            const systemDisk = loadSystemDiskTemplate(NODE_TEMPLATES, findSystemDiskTemplate(dos, model));
            const settings = new Uint8Array(systemDisk.readSector(SectorPosition.make(0, 0, 2))!.data);
            settings[1] = 0x00;
            const partition = session.getSelectedPartition().partition;
            session.hardDisk.writeSector(partition.cylinderOffset, partition.headOffset, 2, settings);
        }
        return session;
    }

    it("boots a hard disk's DOS, which loads its CONFIG/SYS", async () => {
        // In place of a driver, it leaves a mark in memory.
        const markAddress = 0x9000;
        const mark = [0x12, 0x34, 0x56, 0x78];
        const program = encodeCmdProgram([
            CmdLoadBlockChunk.fromData(markAddress, new Uint8Array(mark)),
            CmdTransferAddressChunk.fromEntryPointAddress(markAddress),
        ]);
        const cases: [TrsdosFormatDos, 1 | 3 | 4][] = [
            [TrsdosFormatDos.LDOS_5_3, 1], [TrsdosFormatDos.LDOS_5_3, 3], [TrsdosFormatDos.LSDOS_6_3, 4],
        ];
        for (const [dos, model] of cases) {
            const session = await makeHardSession(program, dos, model);
            let bytes: number[] = [];
            vi.spyOn(bootEnvironment, "isTerminal").mockReturnValue(true);
            vi.spyOn(bootEnvironment, "runHardDiskMachine").mockImplementation(async (config, hardDisk) => {
                expect(modelNumber(config)).to.equal(model);
                expect(hardDisk).to.equal(session.hardDisk);
                const machine = new TestMachine(config, undefined, hardDisk);
                // Some ask for the date, and then maybe the time, first.
                const askedForDate = machine.runUntilScreen("Date", 6);
                if (askedForDate) {
                    machine.type("12/29/86\n");
                    machine.runCycles(2*machine.trs80.clockHz);
                    machine.type("\n");
                }
                machine.runCycles(4*machine.trs80.clockHz);
                bytes = mark.map((_, i) => machine.trs80.readMemory(markAddress + i));
            });
            const lines = await run(session, "boot");
            expect(bytes, "Model " + model).to.eql(mark);
            expect(lines[0]).to.contain("Booting on a " + bootModelToString(model));
            vi.restoreAllMocks();
            fs.rmSync(imagePathname, {force: true});
        }
    });

    it.each([
        ["ldos-5.3", 1, "RSHARD1/DCT", "LDOS Ready", 2],
        ["ldos-5.3", 3, "RSHARD5/DCT", "LDOS Ready", 6],
        ["lsdos-6.3", 4, "RSHARD6/DCT", "LS-DOS Ready", 3],
    ] as const)("boots a hard disk that create --system made for %s on model %d", async (dos, model, file, prompt, partitions) => {
        imagePathname = path.join(dir, "test.hdv");
        const session = await makeSession(dos, "--model", String(model), "--system", "--cylinders", "306", "--heads", "4",
            "--partitions", String(partitions));
        // The last partition in a smaller size, which its CONFIG/SYS follows.
        await run(session, "partition --delete " + partitions);
        const added = await run(session, "partition --add " + dos + " --cylinders 40");
        expect(added.join("\n")).to.contain("Updated CONFIG/SYS to match, so the disk still boots. Drive");
        expect(added.join("\n")).not.to.contain("Configure the hard disk driver");
        vi.spyOn(bootEnvironment, "isTerminal").mockReturnValue(true);
        let screenText = "";
        vi.spyOn(bootEnvironment, "runHardDiskMachine").mockImplementation(async (config, hardDisk) => {
            const machine = new TestMachine(config, undefined, hardDisk);
            expect(machine.runUntilScreen(prompt, 20), machine.screen.text()).to.equal(true);
            // From the first partition to the last one.
            machine.type("COPY " + file + ":0 COPY/DCT:" + (partitions - 1) + "\n");
            machine.runCycles(6*machine.trs80.clockHz);
            screenText = machine.screen.text();
        });
        await run(session, "boot");
        const readFile = (partition: number, name: string) => {
            session.selectPartition(String(partition));
            const trsdos = session.fileSystem as Trsdos;
            const entry = trsdos.getDirEntries(true).find(entry => entry.getFilename("/") === name);
            return entry === undefined ? undefined : trsdos.readFile(entry);
        };
        const copy = readFile(partitions, "COPY/DCT");
        expect(copy, screenText).not.to.equal(undefined);
        expect(copy).to.eql(readFile(1, file));
    });

    /**
     * Change a CONFIG/SYS to make its first floppy drive 0, and move the hard disk's drives before it up by one.
     */
    function putFloppyFirst(config: Uint8Array): Uint8Array {
        const newConfig = config.slice();
        for (let offset = 0; config[offset] !== 0x02;) {
            const length = config[offset + 1] + (config[offset + 1] <= 2 ? 256 : 0);
            // The drive table is the only record with 80 bytes: 8 drives of 10 bytes each.
            if (config[offset] === 0x01 && length === 82) {
                const rows = Array.from({length: 8}, (_, i) => config.slice(offset + 4 + i*10, offset + 14 + i*10));
                // The bit that's set for a hard disk.
                const floppyIndex = rows.findIndex(row => (row[3] & 0x08) === 0);
                rows.unshift(...rows.splice(floppyIndex, 1));
                // A flag of drive 0's, wherever it is.
                rows[0][4] |= rows[1][4] & 0x80;
                rows[1][4] &= 0x7F;
                rows.forEach((row, i) => newConfig.set(row, offset + 4 + i*10));
                return newConfig;
            }
            offset += 2 + length;
        }
        throw new Error("No drive table");
    }

    it.each([
        ["ldos-5.3", 1, "RSHARD1/DCT", "LDOS Ready"],
        ["ldos-5.3", 3, "RSHARD5/DCT", "LDOS Ready"],
        ["lsdos-6.3", 4, "RSHARD6/DCT", "LS-DOS Ready"],
    ] as const)("keeps the boot floppy if %s on model %d uses it as drive 0", async (dos, model, file, prompt) => {
        imagePathname = path.join(dir, "test.hdv");
        const session = await makeSession(dos, "--model", String(model), "--system", "--cylinders", "306", "--heads", "4",
            "--partitions", "2");
        session.selectPartition("1");
        const findFile = (name: string) =>
            (session.fileSystem as Trsdos).getDirEntries(true).find(entry => entry.getFilename("/") === name);
        const config = (session.fileSystem as Trsdos).readFile(findFile("CONFIG/SYS")!);
        session.changeTrsdos(DiskWritePurpose.CHANGE, writer =>
            writer.replaceFile(writer.findFile("CONFIG/SYS")!, putFloppyFirst(config)));
        vi.spyOn(bootEnvironment, "isTerminal").mockReturnValue(true);
        let screenText = "";
        vi.spyOn(bootEnvironment, "runHardDiskMachine").mockImplementation(async (config, hardDisk) => {
            const machine = new TestMachine(config, undefined, hardDisk);
            expect(machine.runUntilScreen(prompt, 20), machine.screen.text()).to.equal(true);
            // LS-DOS misses a key typed as soon as its prompt shows.
            machine.runCycles(machine.trs80.clockHz);
            // The partitions are drives 1 and 2 now.
            machine.type("COPY " + file + ":1 COPY/DCT:2\n");
            machine.runCycles(6*machine.trs80.clockHz);
            screenText = machine.screen.text();
            expect(machine.trs80.getFloppyDisk(0)).not.to.equal(undefined);
        });
        await run(session, "boot");
        session.selectPartition("2");
        expect(findFile("COPY/DCT"), screenText).not.to.equal(undefined);
    });

    it("mounts a hard disk writable or not, and undo takes back what the DOS wrote", async () => {
        const session = await makeHardSession(new Uint8Array(10), TrsdosFormatDos.LDOS_5_3, 3);
        const protections: boolean[] = [];
        vi.spyOn(bootEnvironment, "isTerminal").mockReturnValue(true);
        vi.spyOn(bootEnvironment, "runHardDiskMachine").mockImplementation(async (_config, hardDisk, _partitionNumber, writeProtected) => {
            protections.push(writeProtected);
            if (!writeProtected) {
                hardDisk.writeSector(50, 1, 3, new Uint8Array(256).fill(0xA5));
            }
        });
        await run(session, "boot --write-protected");
        const lines = await run(session, "boot");
        expect(protections).to.eql([true, false]);
        expect(lines.at(-1)).to.contain("changed");
        expect(session.hardDisk.readSector(50, 1, 3)![0]).to.equal(0xA5);
        await run(session, "undo");
        expect(session.hardDisk.readSector(50, 1, 3)![0]).not.to.equal(0xA5);
    });

    it("boots a hard disk from the partition that --partition names", async () => {
        const session = await makeHardSession(new Uint8Array(10), TrsdosFormatDos.LSDOS_6_3, 4, 2);
        const partitionNumbers: number[] = [];
        vi.spyOn(bootEnvironment, "isTerminal").mockReturnValue(true);
        vi.spyOn(bootEnvironment, "runHardDiskMachine").mockImplementation(async (_config, _hardDisk, partitionNumber) => {
            partitionNumbers.push(partitionNumber);
        });
        const name = session.selectedPartitionName!;
        for (const wanted of ["2", name]) {
            expect((await run(session, "boot --partition " + wanted))[0]).to.contain("Booting on a Model 4");
        }
        expect(partitionNumbers).to.eql([2, 2]);
        // The selected partition isn't the one to boot.
        await expect(run(session, "boot")).rejects.toThrow("its first partition has no CONFIG/SYS");
        await expect(run(session, "boot --partition 1")).rejects.toThrow("its first partition has no CONFIG/SYS");
        await expect(run(session, "boot --partition 3")).rejects.toThrow("There is no partition 3");
    });

    it("says when it isn't booting the selected partition", async () => {
        const session = await makeHardSession(new Uint8Array(10), TrsdosFormatDos.LSDOS_6_3, 4);
        vi.spyOn(bootEnvironment, "isTerminal").mockReturnValue(true);
        vi.spyOn(bootEnvironment, "runHardDiskMachine").mockResolvedValue();
        const note = "Using partition 1. For the selected one, use \"boot --partition 2\".";
        expect(await run(session, "boot")).not.to.include(note);
        vi.spyOn(session, "selectedPartitionNumber", "get").mockReturnValue(2);
        expect(await run(session, "boot")).to.include(note);
        expect(await run(session, "boot --partition 1")).not.to.include(note);
    });

    it("says why it can't boot a hard disk", async () => {
        vi.spyOn(bootEnvironment, "isTerminal").mockReturnValue(true);
        const noConfig = await makeHardSession(undefined, TrsdosFormatDos.LDOS_5_3, 3);
        await expect(run(noConfig, "boot")).rejects.toThrow("no CONFIG/SYS");
        fs.rmSync(imagePathname, {force: true});
        const model4 = await makeHardSession(new Uint8Array(10), TrsdosFormatDos.LSDOS_6_3, 4);
        await expect(run(model4, "boot --model 3")).rejects.toThrow("on a Model III: LS-DOS 6.3 is a Model 4 DOS");
    });

    it("has a --model option, a write-protected option and the alias run", () => {
        expect(BOOT_COMMAND.spec.aliases).to.eql(["run"]);
        expect(BOOT_COMMAND.spec.options.map(o => o.name)).to.eql(["--model", "--partition", "--write-protected"]);
    });

    it("picks the model from the DOS of each system disk, and says why", async () => {
        const cases: { createWords: string[], model: BootModel, density: Density }[] = [
            { createWords: ["trsdos-2.3", "--system"], model: 1, density: Density.SINGLE },
            { createWords: ["trsdos-1.3", "--system"], model: 3, density: Density.DOUBLE },
            { createWords: ["ldos-5.3", "--system", "--model", "1"], model: 1, density: Density.SINGLE },
            { createWords: ["ldos-5.3", "--system"], model: 3, density: Density.DOUBLE },
            { createWords: ["trsdos-6.2", "--system"], model: 4, density: Density.DOUBLE },
            { createWords: ["lsdos-6.3", "--system"], model: 4, density: Density.DOUBLE },
        ];
        for (const { createWords, model, density } of cases) {
            fs.rmSync(imagePathname, { force: true });
            const session = await makeSession(...createWords);
            expect(session.floppy.getGeometry().modalDataDensity, createWords.join(" ")).to.equal(density);

            let ranModel = 0;
            fakeTerminal(async config => { ranModel = modelNumber(config); });
            const lines = await run(session, "boot");
            expect(ranModel, createWords.join(" ")).to.equal(model);
            expect(lines[0], createWords.join(" ")).to.contain("Booting on a " + bootModelToString(model));
            vi.restoreAllMocks();
        }
    });

    it("lets --model override the DOS", async () => {
        const session = await makeSession("trsdos-2.3");
        let ranModel = 0;
        fakeTerminal(async config => { ranModel = modelNumber(config); });
        const lines = await run(session, "boot --model 4");
        expect(ranModel).to.equal(4);
        expect(lines[0]).to.contain("--model");
    });

    it("mounts the session's disk, not the file, and a change to it isn't in the file", async () => {
        const session = await makeSession("trsdos-2.3");
        saveAndReport(session, false);
        const fileBefore = fs.readFileSync(imagePathname);
        let mounted: FloppyDisk | undefined = undefined;
        fakeTerminal(async (_config, floppy) => {
            mounted = floppy;
            overwriteSector(floppy, 2, 0, 3);
        });
        await run(session, "boot");
        expect(mounted).to.equal(session.floppy);
        expect(session.hasChanges()).to.equal(true);
        expect(Buffer.from(fs.readFileSync(imagePathname)).equals(Buffer.from(fileBefore))).to.equal(true);
    });

    it("marks the session changed when the DOS writes, and undo takes the whole session back", async () => {
        const session = await makeSession("trsdos-2.3", "--system");
        saveAndReport(session, false);
        expect(session.hasChanges()).to.equal(false);
        const before = new Uint8Array(session.floppy.binary);

        fakeTerminal(async (config, floppy) => {
            const machine = new TestMachine(config, floppy);
            killTest1(machine);
        });
        const lines = await run(session, "boot");
        expect(lines.some(line => /^The disk was changed \(\d+ writes?\); "undo" takes it back\.$/.test(line)),
            lines.join("\n")).to.equal(true);
        expect(lines).to.contain("The emulator stopped.");

        expect(session.hasChanges()).to.equal(true);
        expect(fileNames(session)).to.not.contain("TEST1.CMD");
        expect(new Uint8Array(session.floppy.binary)).to.not.eql(before);

        const undoLines = await run(session, "undo");
        expect(undoLines).to.eql(["Undid \"boot\"."]);
        expect(session.hasChanges()).to.equal(false);
        expect(fileNames(session)).to.contain("TEST1.CMD");
        expect(new Uint8Array(session.floppy.binary)).to.eql(before);

        await run(session, "redo");
        expect(fileNames(session)).to.not.contain("TEST1.CMD");
    }, 60_000);

    it("decodes the file system again after the DOS wrote", async () => {
        const session = await makeSession("trsdos-2.3", "--system");
        const fileSystemBefore = session.fileSystem;
        fakeTerminal(async (_config, floppy) => {
            // Any write will do; the session must decode again whatever happened.
            overwriteSector(floppy, 3, 0, 0);
        });
        await run(session, "boot");
        expect(session.fileSystem).to.not.equal(fileSystemBefore);
        expect(session.fileSystem).to.not.equal(undefined);
    });

    it("leaves the session unchanged when the DOS doesn't write", async () => {
        const session = await makeSession("trsdos-2.3", "--system");
        saveAndReport(session, false);
        fakeTerminal(async () => {});
        const lines = await run(session, "boot");
        expect(lines.join("\n")).to.not.contain("was changed");
        expect(session.hasChanges()).to.equal(false);
        // Nothing to undo: no step was recorded for a boot that changed nothing.
        expect(await run(session, "undo")).to.eql(["Nothing to undo."]);
    });

    it("mounts write-protected with --write-protected, so that the DOS can't write", async () => {
        const session = await makeSession("trsdos-2.3", "--system");
        saveAndReport(session, false);
        let protectedWhenRun: boolean | undefined = undefined;
        fakeTerminal(async (_config, floppy) => {
            protectedWhenRun = floppy.isWriteProtected();
            // The emulator's controller checks before it writes, so a write-protected disk isn't written.
            if (!floppy.isWriteProtected()) {
                overwriteSector(floppy, 3, 0, 0);
            }
        });
        const lines = await run(session, "boot --write-protected");
        expect(protectedWhenRun).to.equal(true);
        expect(lines[1]).to.contain("write-protected");
        expect(lines.join("\n")).not.to.contain("marked write-protected");
        expect(session.hasChanges()).to.equal(false);

        // The mount doesn't outlast the boot: the session's own commands can write again.
        expect(session.floppy.isWriteProtected()).to.equal(false);
    });

    it("stays write-protected when the image says so, and says why", async () => {
        await runDisk("create", "trsdos-2.3", "--system");
        // The first byte of a DMK file is its write-protect flag.
        const binary = fs.readFileSync(imagePathname);
        binary[0] = 0xFF;
        fs.writeFileSync(imagePathname, binary);
        const session = openDiskSession(imagePathname);

        let protectedWhenRun: boolean | undefined = undefined;
        fakeTerminal(async (_config, floppy) => {
            protectedWhenRun = floppy.isWriteProtected();
        });
        const lines = await run(session, "boot");
        expect(protectedWhenRun).to.equal(true);
        expect(lines[2]).to.contain("marked write-protected");
    });

    it("is writable by default", async () => {
        const session = await makeSession("trsdos-2.3", "--system");
        let protectedWhenRun: boolean | undefined = undefined;
        fakeTerminal(async (_config, floppy) => {
            protectedWhenRun = floppy.isWriteProtected();
        });
        const lines = await run(session, "boot");
        expect(protectedWhenRun).to.equal(false);
        expect(lines[1]).to.contain("writable");
    });

    it("says in short lines what Ctrl-C does, depending on whether the disk shell is running", async () => {
        const session = await makeSession("trsdos-2.3", "--system");
        fakeTerminal(async () => {});
        const outside = await run(session, "boot");
        expect(outside.slice(0, 3)).to.eql([
            outside[0],
            "The disk is single density and writable.",
            "Ctrl-C stops it.",
        ]);
        expect(outside[0]).to.match(/^Booting on a Model I \(TRSDOS 2\.\S* is a Model I DOS\)\.$/);

        const events: string[] = [];
        session.shellTerminal = { release: () => events.push("release"), reacquire: () => events.push("reacquire") };
        const inShell = await run(session, "boot");
        expect(inShell[2]).to.equal("Ctrl-C returns to the disk shell.");
        for (const line of [...outside, ...inShell]) {
            expect(line.length).to.be.lessThan(90);
        }
    });

    it("hands the shell's terminal back and forth around the machine, even when it fails", async () => {
        const session = await makeSession("trsdos-2.3");
        const events: string[] = [];
        const shellTerminal: DiskShellTerminal = {
            release: () => events.push("release"),
            reacquire: () => events.push("reacquire"),
        };
        session.shellTerminal = shellTerminal;
        fakeTerminal(async () => { events.push("machine"); });
        const lines = await run(session, "boot");
        expect(events).to.eql(["release", "machine", "reacquire"]);
        expect(lines).to.contain("Back in the shell.");

        events.length = 0;
        vi.restoreAllMocks();
        fakeTerminal(async () => { throw new ToolError("no machine"); });
        await expect(run(session, "boot")).rejects.toThrow("no machine");
        expect(events).to.eql(["release", "reacquire"]);
    });

    it("works in a chain, and the next command sees the disk the DOS left", async () => {
        await runDisk("create", "trsdos-2.3", "--system");
        fakeTerminal(async (config, floppy) => {
            const machine = new TestMachine(config, floppy);
            killTest1(machine);
        });
        const lines = await runDisk("boot", ":", "dir");
        expect(lines.some(line => line.includes("The emulator stopped."))).to.equal(true);
        expect(lines.join("\n")).to.not.match(/TEST1/);
        expect(lines.join("\n")).to.match(/TEST2/);
        // The chain saved the change.
        expect(sessionInputFiles(openDiskSession(imagePathname), false).map(f => f.filename)).to.not.contain("TEST1.CMD");
    }, 60_000);

    it("doesn't drop doubled letters typed at the terminal on a Model I", async () => {
        const session = await makeSession("trsdos-2.3", "--system");
        const config = Config.makeDefault().edit()
            .withModelType(ModelType.MODEL1)
            .withBasicLevel(BasicLevel.LEVEL2)
            .build();
        const machine = new TestMachine(config, session.floppy);
        expect(machine.runUntilScreen("DOS READY", 20), machine.screen.text()).to.equal(true);
        machine.typeAtTerminal("LLLLOOOO");
        machine.runCycles(machine.trs80.clockHz/2);
        expect(machine.screen.text()).to.contain("LLLLOOOO");
    }, 60_000);
});
