import {BasicLevel, Config, getDefaultRamSize, modelTypeFromNumber} from "trs80-emulator";
import {densityToString, type FloppyDisk, type HardDisk} from "trs80-base";
import {
    type BootModel, type BootModelChoice, bootModelToString, checkHardDiskBootModel, chooseBootModel, type DiskSession,
    makeHardDiskBootFloppy, planHardDiskBoot,
} from "trs80-disk";
import {runInTerminal, setUpHardDiskBoot} from "../run.js";
import {pluralizeWithCount, ToolError} from "../utils.js";
import type {DiskCommand} from "./DiskCommands.js";

/**
 * What "boot" needs from the world outside the disk, which a test can replace.
 */
export interface BootEnvironment {
    /**
     * Whether there's a terminal to draw the machine on and read keys from: standard input and
     * standard output are both terminals.
     */
    isTerminal(): boolean;

    /**
     * Run a machine with the floppy in drive 0 until the user stops it.
     *
     * @param config the machine to run.
     * @param floppy the floppy to boot from, which the machine writes to in place if it isn't write-protected.
     * @returns a promise that resolves when the user has stopped the machine and the terminal is back.
     */
    runMachine(config: Config, floppy: FloppyDisk): Promise<void>;

    /**
     * Run a machine with the hard disk in hard drive 0, and no floppies, until the user stops it.
     *
     * @param config the machine to run.
     * @param hardDisk the hard disk to boot from, which the machine writes to in place.
     * @param partitionNumber the number of the partition to boot from, from 1.
     * @param writeProtected whether to mount it write-protected, so that the machine doesn't.
     * @returns a promise that resolves when the user has stopped the machine and the terminal is back.
     */
    runHardDiskMachine(config: Config, hardDisk: HardDisk, partitionNumber: number, writeProtected: boolean): Promise<void>;
}

/**
 * The real environment: the terminal that the tool is running in. (A test may replace its functions.)
 */
export const bootEnvironment: BootEnvironment = {
    /**
     * Whether stdin and stdout are terminals.
     */
    isTerminal(): boolean {
        return process.stdin.isTTY === true && process.stdout.isTTY === true;
    },

    /**
     * Run the machine in the terminal until the user presses Ctrl-C.
     */
    runMachine(config, floppy) {
        return runInTerminal(config, trs80 => trs80.loadFloppyDisk(floppy, 0));
    },

    /**
     * Run the machine in the terminal until the user presses Ctrl-C.
     */
    runHardDiskMachine(config, hardDisk, partitionNumber, writeProtected) {
        return runInTerminal(config, trs80 => {
            setUpHardDiskBoot(trs80, partitionNumber);
            trs80.loadHardDisk(hardDisk, 0, writeProtected);
        });
    },
};

/**
 * Choose the model to boot the session's disk on.
 *
 * @param session the session.
 * @param model the model that the user asked for, or undefined to go by the disk.
 * @param partitionNumber the number of the partition to boot a hard disk from, from 1.
 * @throws ToolError if it's a hard disk that can't be booted, or not on that model.
 */
function chooseModel(session: DiskSession, model: BootModel | undefined,
                     partitionNumber: number): BootModelChoice {
    const askedFor: BootModelChoice | undefined = model === undefined ? undefined :
        { model, reason: "--model says so", guessed: false };
    if (session.isHardDisk()) {
        const plan = planHardDiskBoot(session.hardDisk, session.getPartitions(), partitionNumber);
        const choice = askedFor ?? plan.choice;
        checkHardDiskBootModel(plan, choice.model);
        // The emulator makes the floppy that boots it later, when there's no good way to report a problem.
        makeHardDiskBootFloppy(session.templates, plan, choice.model);
        return choice;
    }
    return askedFor ?? chooseBootModel(session.fileSystem, session.floppy);
}

/**
 * The "boot" command: run the disk in the emulator.
 */
export const BOOT_COMMAND: DiskCommand = {
    spec: {
        name: "boot",
        aliases: ["run"],
        args: "",
        summary: "boot the disk in the emulator, in the terminal; Ctrl-C returns to the disk shell",
        options: [
            {
                name: "--model",
                valueName: "1|3|4",
                description: "the TRS-80 to boot on (default: the one the disk's DOS is for)",
            },
            {
                name: "--partition",
                valueName: "N|NAME",
                description: "boot a hard disk from this partition, by number or disk name (default: 1)",
            },
            {
                name: "--write-protected",
                valueName: undefined,
                description: "mount the disk write-protected, so that the DOS can't write to it",
            },
        ],
        extraHelp: [
            "The default model: 1 for TRSDOS 2.x, 3 for TRSDOS 1.3, and 4 for TRSDOS 6 and LS-DOS 6. Other disks " +
            "get a 1 if only a Model I can boot them (as on a Model I double-density disk, whose track 0 is single " +
            "density) or if they're single density, and otherwise a 3.",
            "A hard disk boots if its first partition (or the one in \"boot --partition\") has LDOS 5.3 or LS-DOS 6.3 with a CONFIG/SYS, which holds the " +
            "DOS's hard disk driver. (SYSTEM (SYSGEN) in LDOS, or SYSGEN in LS-DOS, makes one.)",
            "The DOS can write to the disk, but only in memory: it's one change that \"undo\" takes back, and " +
            "\"save\" or \"quit\" saves. A disk whose image is marked write-protected stays so.",
        ],
    },

    endsSession: false,

    /**
     * Boot the session's disk, as it is in memory, in a machine drawn in the terminal, and wait until the
     * user presses Ctrl-C. Then the disk is decoded again, since the DOS may have changed anything, and the
     * writes are reported. The whole run is one step of the undo history.
     *
     * @throws ToolError if there's no terminal, an option is bad, or the machine can't be made.
     */
    async run(session, command, globalOptions, out) {
        const modelText = command.options.getString("--model");
        if (modelText !== undefined && modelText !== "1" && modelText !== "3" && modelText !== "4") {
            throw new ToolError("Invalid --model \"" + modelText + "\": use 1, 3, or 4");
        }
        const writeProtected = command.options.has("--write-protected");

        if (out.json) {
            throw new ToolError("boot needs a terminal, so it can't be used with --json");
        }
        if (!bootEnvironment.isTerminal()) {
            throw new ToolError("boot needs a terminal");
        }

        const partitionText = command.options.getString("--partition");
        const partitionNumber = partitionText === undefined ? 1 : session.findPartitionNumber(partitionText);
        const selectedNumber = session.selectedPartitionNumber;
        if (partitionText === undefined && selectedNumber !== undefined && selectedNumber !== 1) {
            out.line("Using partition 1. For the selected one, use \"boot --partition " + selectedNumber + "\".");
        }
        const choice = chooseModel(session, modelText === undefined ? undefined : Number(modelText) as BootModel,
            partitionNumber);
        const config = Config.makeDefault().edit()
            .withModelType(modelTypeFromNumber(choice.model))
            .withBasicLevel(BasicLevel.LEVEL2)
            .withRamSize(getDefaultRamSize(modelTypeFromNumber(choice.model)))
            .build();
        if (!config.isValid()) {
            throw new ToolError("Can't make a " + bootModelToString(choice.model) + " to boot on");
        }

        // The disk's own write-protect flag (or a format that can't be written) wins over our wanting to
        // write, so check what the mount came to.
        const floppy = session.isHardDisk() ? undefined : session.floppy;
        floppy?.setMountedWriteProtected(writeProtected);
        const mountedWriteProtected = floppy === undefined ?
            writeProtected || session.hardDisk.isWriteProtected() : floppy.isWriteProtected();

        const shellTerminal = session.shellTerminal;
        // Short lines, since the reason can be long.
        out.line("Booting on a " + bootModelToString(choice.model) + " (" + choice.reason + ").");
        out.line("The disk is " +
            (floppy === undefined ? "" : densityToString(floppy.getGeometry().modalDataDensity) + " density and ") +
            (mountedWriteProtected ? "write-protected" : "writable") + ".");
        if (mountedWriteProtected && !writeProtected) {
            out.line("The image is marked write-protected, or its format can't be written.");
        }
        out.line(shellTerminal === undefined ? "Ctrl-C stops it." : "Ctrl-C returns to the disk shell.");

        let writeCount = 0;
        const noteWrite = (): void => {
            writeCount++;
        };
        const unsubscribe = floppy === undefined ? session.hardDisk.onWrite.subscribe(noteWrite) :
            floppy.onWrite.subscribe(noteWrite);
        shellTerminal?.release();
        try {
            if (floppy === undefined) {
                await bootEnvironment.runHardDiskMachine(config, session.hardDisk, partitionNumber, mountedWriteProtected);
            } else {
                await bootEnvironment.runMachine(config, floppy);
            }
        } finally {
            unsubscribe();
            floppy?.setMountedWriteProtected(false);
            shellTerminal?.reacquire();
            // The DOS may have changed anything, even the layout of a track.
            session.refreshFileSystem();
        }

        out.line(shellTerminal === undefined ? "The emulator stopped." : "Back in the shell.");
        if (writeCount > 0) {
            out.line("The disk was changed (" + pluralizeWithCount(writeCount, "write") +
                "); \"undo\" takes it back.");
        }
    },
};
