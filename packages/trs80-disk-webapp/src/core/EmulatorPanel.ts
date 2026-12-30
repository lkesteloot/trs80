import {FloppyDisk, type HardDisk, type Trs80File} from "trs80-base";
import {type AutoRunDisks, type BootModel, type BootModelChoice, makeHardDiskBootFloppyFor} from "trs80-disk";
import {BasicLevel, CassettePlayer, Config, DisplayType, getDefaultRamSize, modelTypeFromNumber, modelTypeToNumber, RunningState, Trs80} from "trs80-emulator";
import {
    Bezel, CanvasScreen, ControlPanel, DriveIndicators, FlipCard, loadTrs80Config, saveTrs80Config,
    SettingsPanel, WebKeyboard, WebSoundPlayer,
} from "trs80-emulator-web";
import {modelName} from "./Booting.js";
import {el, makeButton, makeCheckbox} from "./Dom.js";
import {TEMPLATES} from "./Templates.js";
import "./emulator.css";

// The emulator's panel, which slides over the page while a disk is booted or a program is run. This module pulls in
// the emulator and its ROMs, so Booting.ts and Running.ts load it only when they need it. The machine is set up as
// my-trs-80's is: a photo of the computer around the screen, and the settings on the screen's hover buttons, kept in
// local storage.

/** The local storage key of the emulator's settings, which both pages share. */
const CONFIG_KEY = "trs80-disk-emulator-config";

/**
 * What the panel boots.
 */
export interface EmulatorRequest {
    /** The booted disk's name, for the panel's title. */
    name: string;
    /**
     * The disk to boot, which goes in drive 0, or in hard drive 0 if it's a hard disk. {@link TEMPLATES} must already
     * have the system disk of a hard disk's DOS.
     */
    booted: FloppyDisk | HardDisk;
    /** The floppies to mount in drives 1 and up. At most three. The DOS can write to them. */
    otherFloppies: FloppyDisk[];
    /** The names of those floppies, in drive order. */
    otherFloppyNames: string[];
    /** The hard disks to connect, from the first hard drive that's free. The DOS can write to them. */
    otherHardDisks: HardDisk[];
    /** The names of those hard disks, in drive order. */
    otherHardDiskNames: string[];
    /** The model that the disk's DOS is for, and why. The machine starts as this model. */
    choice: BootModelChoice;
    /** Whether a model can boot the disk, as far as we know. If not, the machine starts in Basic. */
    canBootOn(model: BootModel): boolean;
    /**
     * Called when the machine starts, and again whenever the user changes the model or write-protects the disk.
     *
     * @param model the model now running.
     * @param writeProtected whether the booted disk is now write-protected (by the panel's switch, or by its image).
     */
    onSettings(model: BootModel, writeProtected: boolean): void;
}

/**
 * The program that the panel runs.
 */
export interface ProgramRequest {
    /** The program's file name, for the panel's title. */
    name: string;
    /** The model that the machine starts as, and why. */
    choice: BootModelChoice;
    /** The program, which is put into memory and started, with no disks in the drives. */
    program: Trs80File;
    /** For each model that needs a DOS to run the program, the disks that run it there instead. */
    disks: ReadonlyMap<BootModel, AutoRunDisks>;
    /** What to say about a machine with no DOS, on the models that have no disks above. */
    noDosNote: string;
    /** Called when the user changes the model. */
    onModel(model: BootModel): void;
}

/**
 * The emulated machine, with its screen and keyboard. A page makes one, the first time it needs it, and keeps
 * it: the keyboard listens on the page for good, so a second machine would get the keys too.
 */
class Machine {
    /** Holds the photo of the computer and the screen, which fit themselves to its size. */
    public readonly node: HTMLElement;
    /** The machine. */
    public readonly trs80: Trs80;
    /** Whether the panel is open, which is when the keyboard sends keys to the machine. */
    public isOpen = false;
    /** Reboots the machine into what the panel is running. The panel sets it, and the screen's reset button calls it. */
    public restart: () => void = () => this.reboot();

    /**
     * Make the machine, stopped, with the settings that the user last chose.
     */
    constructor() {
        this.node = el("div", "emu-screen");
        const config = loadTrs80Config(CONFIG_KEY, Config.makeDefault().edit()
            .withBezel(true)
            .withDisplayType(DisplayType.AUTHENTIC)
            .build());
        const screen = new CanvasScreen(768);
        const keyboard = new WebKeyboard();
        const soundPlayer = new WebSoundPlayer();
        this.trs80 = new Trs80(config, screen, keyboard, new CassettePlayer(), soundPlayer);
        this.trs80.setHardDiskBootDiskMaker((hardDisk, model) => makeHardDiskBootFloppyFor(TEMPLATES, hardDisk, model));
        keyboard.configureKeyboard();
        this.trs80.onConfig.subscribe(change => saveTrs80Config(change.newConfig, CONFIG_KEY));

        const flipCard = new FlipCard(screen);
        flipCard.setFront(screen);
        const bezel = new Bezel(this.node, screen, flipCard, this.trs80);
        this.node.append(bezel.node);

        // The hover buttons on the screen. The settings drawer holds the model.
        const settingsPanel = new SettingsPanel(this.trs80, {machine: true, display: true, bezel: true});
        const controlPanel = new ControlPanel(screen.getNode());
        controlPanel.addResetButton(() => this.restart());
        controlPanel.addSettingsButton(settingsPanel);
        controlPanel.addMuteButton(soundPlayer);
        keyboard.addInterceptKeys(() => this.isOpen && !settingsPanel.hasKeyboardFocus());

        // The bezel lights the drive's LED where its photo shows the drives, and the screen's indicators otherwise.
        const driveIndicators = new DriveIndicators(screen.getNode(), this.trs80.getMaxDrives());
        let activeDrive: number | undefined = undefined;
        const updateDriveIndicators = (): void => {
            const shownByBezel = bezel.setActiveDrive(activeDrive);
            driveIndicators.setActiveDrive(shownByBezel ? undefined : activeDrive);
        };
        this.trs80.onMotorOn.subscribe(drive => {
            activeDrive = drive;
            updateDriveIndicators();
        });
        // The bezel and the model can change while a drive is on.
        this.trs80.onConfig.subscribe(updateDriveIndicators);
    }

    /**
     * The model that the machine is now.
     */
    public getModel(): BootModel {
        return modelTypeToNumber(this.trs80.getConfig().modelType);
    }

    /**
     * Switch to a model and Level II Basic, keeping the user's other settings. Restart it after.
     */
    public setModel(model: BootModel): void {
        const config = this.trs80.getConfig().edit()
            .withModelType(modelTypeFromNumber(model))
            .withBasicLevel(BasicLevel.LEVEL2)
            .withRamSize(getDefaultRamSize(modelTypeFromNumber(model)))
            .build();
        if (!config.isValid()) {
            throw new Error("Can't make a Model " + modelName(model) + " to run on");
        }
        this.trs80.setConfig(config);
    }

    /**
     * Press reset and run.
     */
    public reboot(): void {
        this.trs80.reset();
        this.trs80.setRunningState(RunningState.STARTED);
    }
}

/** The page's machine, made when it's first needed. */
let machine: Machine | undefined = undefined;

/**
 * Blur whatever has focus, so that the keys go to the machine and not to a control of the panel (a focused
 * button would also be pressed by Space or Enter).
 */
function blurFocus(): void {
    if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
    }
}

/**
 * What's in the panel, which depends on whether it boots a disk or runs a program.
 */
interface PanelContents {
    /** What is running, for the title. */
    name: string;
    /** The model to start as. */
    model: BootModel;
    /** The controls to put next to the Close button. */
    controls: HTMLElement[];
    /** The Close button's tooltip. */
    closeTitle: string;
    /** The lines under the title, for the model that the machine is. */
    getNotes(model: BootModel): string[];
    /** Start the machine from a reset, on the model that it is. */
    start(theMachine: Machine): void;
    /** Called when the user has changed the model. */
    onModel(model: BootModel): void;
}

/**
 * Open the emulator's panel over the page, start the machine, and wait until the user closes the panel. While it's
 * open, the keys go to the machine, not to the page. When it closes, the machine is stopped and the disks are
 * taken out.
 *
 * @param contents what to show and run.
 * @returns a promise that resolves when the panel has closed.
 */
function openPanel(contents: PanelContents): Promise<void> {
    machine ??= new Machine();
    const theMachine = machine;
    const trs80 = theMachine.trs80;
    let model = contents.model;

    const title = el("h2", "");
    const notes = el("div", "emu-notes");
    const showModel = (): void => {
        title.textContent = contents.name + " on a Model " + modelName(model);
        notes.replaceChildren(...contents.getNotes(model).map(note => el("span", "", note)));
    };

    // Keys typed for the machine mustn't also reach the page's own shortcuts, which listen on the document. The
    // keyboard listens on the body, before this, and this stops them there.
    const stopKey = (event: Event): void => event.stopPropagation();
    const overlay = el("div", "emu");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-label", "TRS-80 emulator");

    trs80.ejectAllFloppyDisks();
    trs80.ejectAllHardDisks();
    theMachine.setModel(model);

    // The user changes the model with the screen's hardware settings. That and some other settings reboot the machine,
    // which loses what was running, so start it again.
    const unsubscribeConfig = trs80.onConfig.subscribe(change => {
        const newModel = theMachine.getModel();
        if (newModel !== model) {
            model = newModel;
            showModel();
            contents.onModel(model);
        }
        if (change.rebooted) {
            contents.start(theMachine);
        }
    });

    return new Promise<void>(resolve => {
        const close = (): void => {
            unsubscribeConfig();
            trs80.setRunningState(RunningState.STOPPED);
            // A program that's still waiting for the ROM to start must not run later.
            trs80.reset();
            trs80.ejectAllFloppyDisks();
            trs80.ejectAllHardDisks();
            theMachine.isOpen = false;
            document.body.removeEventListener("keydown", stopKey);
            document.body.removeEventListener("keyup", stopKey);
            document.body.removeEventListener("paste", stopKey);
            overlay.remove();
            resolve();
        };
        const closeButton = makeButton("Close", close, "primary");
        closeButton.title = contents.closeTitle;

        showModel();
        overlay.append(
            el("div", "emu-head", title, el("span", "grow"), ...contents.controls, closeButton),
            notes,
            theMachine.node);
        document.body.append(overlay);
        document.body.addEventListener("keydown", stopKey);
        document.body.addEventListener("keyup", stopKey);
        document.body.addEventListener("paste", stopKey);
        blurFocus();

        theMachine.isOpen = true;
        theMachine.restart = () => contents.start(theMachine);
        theMachine.restart();
    });
}

/**
 * The name of a disk in one of the other drives, saying so if the DOS can't write to it, because its image is marked
 * write-protected or its format can't be written.
 */
function describeOtherDisk(name: string, disk: FloppyDisk | HardDisk): string {
    return name + (disk.isWriteProtected() ? " (write-protected)" : "");
}

/**
 * Open the emulator's panel over the page, boot the disk, and wait until the user closes the panel.
 *
 * @param request what to boot.
 * @returns a promise that resolves when the panel has closed.
 */
export function runEmulator(request: EmulatorRequest): Promise<void> {
    const booted = request.booted;
    const firstHardDrive = booted instanceof FloppyDisk ? 0 : 1;

    // Whether the image itself is write-protected, or can't be written, which the switch can't change.
    if (booted instanceof FloppyDisk) {
        booted.setMountedWriteProtected(false);
    }
    const imageWriteProtected = booted.isWriteProtected();

    let model = request.choice.model;
    let writeProtected = imageWriteProtected;
    const tellSettings = (): void => request.onSettings(model, writeProtected);

    const protect = makeCheckbox("Write-protected", writeProtected, checked => {
        writeProtected = checked;
        if (booted instanceof FloppyDisk) {
            booted.setMountedWriteProtected(checked);
        } else {
            // A hard disk's switch is on its drive.
            machine?.trs80.loadHardDisk(booted, 0, checked);
        }
        tellSettings();
        blurFocus();
    });
    protect.input.disabled = imageWriteProtected;
    protect.element.title = imageWriteProtected ? "The image is marked write-protected, or its format can't be written." :
        "Mount the disk write-protected, so that the DOS can't write to it.";

    const notes = ["The DOS's writes go to the disk on this page; closing shows them, as one change that Undo takes back."];
    if (request.otherFloppyNames.length > 0) {
        // A DOS that's booted from a hard disk may number the floppy drives after the hard disk's partitions.
        const [label, prefix] = booted instanceof FloppyDisk ? ["Other drives: ", ":"] : ["Floppy drives: ", ""];
        notes.push(label + request.otherFloppyNames.map((name, index) =>
            prefix + (index + 1) + " " + describeOtherDisk(name, request.otherFloppies[index])).join(", ") + ".");
    }
    if (request.otherHardDiskNames.length > 0) {
        notes.push("Hard drives, for a DOS that has a driver: " +
            request.otherHardDiskNames.map((name, index) =>
                (firstHardDrive + index) + " " + describeOtherDisk(name, request.otherHardDisks[index])).join(", ") + ".");
    }
    const canWriteToOther = [...request.otherFloppies, ...request.otherHardDisks].some(disk => !disk.isWriteProtected());
    if (canWriteToOther) {
        notes.push("The DOS can write to the other drives too, which each disk's own Undo takes back.");
    }

    tellSettings();
    return openPanel({
        name: request.name,
        model,
        controls: [protect.element],
        closeTitle: "Stop the machine and go back to the disk.",
        getNotes: model => [
            ...(request.canBootOn(model) ? [] :
                ["This hard disk's DOS doesn't run on a Model " + modelName(model) + ", so the machine starts in Basic."]),
            request.choice.reason + ".",
            ...notes,
        ],
        start: theMachine => {
            const trs80 = theMachine.trs80;
            if (booted instanceof FloppyDisk) {
                trs80.loadFloppyDisk(booted, 0);
            } else {
                trs80.loadHardDisk(booted, 0, writeProtected);
            }
            request.otherFloppies.forEach((disk, index) => trs80.loadFloppyDisk(disk, 1 + index));
            request.otherHardDisks.forEach((disk, index) => trs80.loadHardDisk(disk, firstHardDrive + index, false));
            theMachine.reboot();
        },
        onModel: newModel => {
            model = newModel;
            tellSettings();
        },
    });
}

/**
 * Open the emulator's panel over the page, run a program, and wait until the user closes the panel. The reset button
 * and a change of the hardware start the program again, since without a disk to boot there's nothing else to go to.
 *
 * @param request the program to run.
 * @returns a promise that resolves when the panel has closed.
 */
export function runProgramInEmulator(request: ProgramRequest): Promise<void> {
    return openPanel({
        name: request.name,
        model: request.choice.model,
        controls: [],
        closeTitle: "Stop the program and go back to the disk.",
        getNotes: model => {
            const disks = request.disks.get(model);
            return [
                ...(model === request.choice.model ? [request.choice.reason + "."] : []),
                disks === undefined ? request.noDosNote :
                    "It runs from a copy on an " + disks.dosName +
                    " disk, so it can't use the other files on this page's disk.",
            ];
        },
        start: theMachine => {
            const trs80 = theMachine.trs80;
            const disks = request.disks.get(theMachine.getModel());
            if (disks === undefined) {
                // This ejects the disks.
                trs80.runTrs80File(request.program);
            } else {
                trs80.loadFloppyDisk(disks.systemDisk, 0);
                trs80.loadFloppyDisk(disks.programDisk, 1);
                trs80.reset();
            }
            trs80.setRunningState(RunningState.STARTED);
        },
        onModel: model => request.onModel(model),
    });
}
