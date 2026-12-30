import {FloppyDisk, type HardDisk} from "trs80-base";
import {
    bootCommandLine, type BootModel, type BootModelChoice, canModelBootHardDisk, chooseBootModel, DiskError,
    getHardDiskBootTemplate, hardDiskBootBlocker, joinPhrases, makeHardDiskBootFloppy, planHardDiskBoot, pluralizeWithCount,
} from "trs80-disk";
import {assertNever} from "z80-base";
import type {ActionResult} from "./Actions.js";
import type {OpenDisk} from "./OpenDisk.js";
import {ensureSystemDisk, TEMPLATES} from "./Templates.js";

// Booting a disk in the emulator, as trs80-tool's "boot" does: the disk goes in drive 0 of a machine whose model
// is chosen as chooseBootModel() chooses it (or in hard drive 0, if it's a hard disk), the DOS writes to the disk in memory, and the whole run is one
// change in the history. The emulator and its ROMs are big, so they're loaded only when a disk is booted.

/** How many floppy drives the emulator has. Drive 0 is for booting, and the others hold other open floppies. */
const DRIVE_COUNT = 4;

/** How many hard drives the emulator has, which are numbered separately and hold the open hard disks. */
const HARD_DRIVE_COUNT = 4;

/**
 * What a boot came to.
 */
export interface BootResult {
    /** The model that the machine was when the panel was closed. */
    model: BootModel;
    /** How many times the DOS wrote to the booted disk. */
    writeCount: number;
    /** The names of the disks in drives 1 to 3, in drive order. */
    otherDrives: string[];
    /** The number of the first hard drive below: 1 if the booted disk was in hard drive 0, and otherwise 0. */
    firstHardDrive: number;
    /** The names of the other hard disks, from that hard drive. */
    hardDrives: string[];
    /** The names of the disks that the DOS changed, other than the booted one: floppies, then hard disks. */
    changedOthers: string[];
}

/**
 * Why a disk can't be booted, or undefined if it can. Any floppy can, since it may have a loader that we don't know.
 *
 * @param disk the disk.
 */
export function bootBlocker(disk: OpenDisk): string | undefined {
    const session = disk.session;
    if (!session.hasDisk()) {
        return "There's no disk to boot.";
    }
    if (session.isHardDisk()) {
        return hardDiskBootBlocker(session.hardDisk, session.getPartitions());
    }
    return undefined;
}

/**
 * The floppies to put in drives 1 to 3: the other open disks that are floppies, in the order given, leaving
 * out the booted one.
 *
 * @param disk the disk to boot.
 * @param others the page's other open disks, in the order that they should go in the drives.
 */
function otherFloppies(disk: OpenDisk, others: readonly OpenDisk[]): {disk: OpenDisk, floppy: FloppyDisk}[] {
    const drives: {disk: OpenDisk, floppy: FloppyDisk}[] = [];
    for (const other of others) {
        if (drives.length >= DRIVE_COUNT - 1) {
            break;
        }
        if (other !== disk && other.session.hasDisk() && !other.session.isHardDisk()) {
            drives.push({disk: other, floppy: other.session.floppy});
        }
    }
    return drives;
}

/**
 * The number of the first hard drive that the booted disk isn't in.
 */
function firstOtherHardDrive(disk: OpenDisk): number {
    return disk.session.isHardDisk() ? 1 : 0;
}

/**
 * The hard disks to put in the hard drives: the other open disks that are hard disks, in the order given, leaving
 * out the booted one.
 *
 * @param disk the disk to boot.
 * @param others the page's other open disks, in the order that they should go in the drives.
 */
function otherHardDisks(disk: OpenDisk, others: readonly OpenDisk[]): {disk: OpenDisk, hardDisk: HardDisk}[] {
    return others
        .filter(other => other !== disk && other.session.hasDisk() && other.session.isHardDisk())
        .slice(0, HARD_DRIVE_COUNT - firstOtherHardDrive(disk))
        .map(other => ({disk: other, hardDisk: other.session.hardDisk}));
}

/** The models that there are. */
const MODELS: readonly BootModel[] = [1, 3, 4];

/**
 * Load the emulator, and the system disks that it needs to boot a disk.
 *
 * @param disk the disk to boot.
 * @throws DiskError if they can't be loaded.
 */
async function loadEmulator(disk: OpenDisk): Promise<typeof import("./EmulatorPanel.js")> {
    // The emulator makes the floppy that boots a hard disk, and can't wait for the page to fetch these then.
    const templateNames = new Set<string>();
    if (disk.session.isHardDisk()) {
        const plan = planHardDiskBoot(disk.session.hardDisk, disk.session.getPartitions());
        for (const model of MODELS.filter(model => canModelBootHardDisk(plan, model))) {
            templateNames.add(getHardDiskBootTemplate(plan, model).name);
        }
    }

    try {
        const [panel] = await Promise.all([import("./EmulatorPanel.js"),
            ...[...templateNames].map(name => ensureSystemDisk(name))]);
        return panel;
    } catch (e) {
        console.error("Can't load the emulator", e);
        throw new DiskError("Can't load the emulator. Check your connection, and try again.");
    }
}

/**
 * Run something that may write to several disks, as one change in the history of each disk that it writes to.
 *
 * @param disks the disks.
 * @param label the history entry's label, which is made once it's done.
 * @param run what to run.
 */
async function runUndoableOnAll(disks: readonly OpenDisk[], label: string | (() => string),
                                run: () => Promise<void>): Promise<void> {
    if (disks.length === 0) {
        await run();
        return;
    }
    const [first, ...rest] = disks;
    await first.session.runUndoable(label, () => runUndoableOnAll(rest, label, run));
}

/**
 * Boot a disk in the emulator, in a panel over the page, and wait until the user closes the panel. The DOS's
 * writes go to the disk in memory. Then the file system is read again, and the run is one change in the history
 * (if the DOS wrote anything), labeled with the "boot" command line that it equals. Other open floppies go in
 * drives 1 to 3, and other open hard disks go in the hard drives, for a DOS that has a driver for them. It can write
 * to those too, which is a change in each one's own history.
 *
 * @param disk the disk to boot.
 * @param others the page's other open disks, in the order that they should go in the drives. The booted disk is
 * left out.
 * @throws DiskError if the disk can't be booted, or the emulator can't be loaded.
 */
export async function boot(disk: OpenDisk, others: readonly OpenDisk[]): Promise<ActionResult<BootResult>> {
    const blocker = bootBlocker(disk);
    if (blocker !== undefined) {
        throw new DiskError(blocker);
    }
    const {runEmulator} = await loadEmulator(disk);

    // Don't wait for anything between here and runUndoable(). While we waited above, the user could have used Undo,
    // which gives a session new disk objects, so get them only now.
    const blockerNow = bootBlocker(disk);
    if (blockerNow !== undefined) {
        throw new DiskError(blockerNow);
    }
    const session = disk.session;
    const booted = session.isHardDisk() ? session.hardDisk : session.floppy;
    let choice: BootModelChoice;
    let canBootOn = (_model: BootModel): boolean => true;
    if (booted instanceof FloppyDisk) {
        choice = chooseBootModel(session.fileSystem, booted);
    } else {
        const plan = planHardDiskBoot(booted, session.getPartitions());
        choice = plan.choice;
        canBootOn = model => canModelBootHardDisk(plan, model);
        // The emulator makes this again when it boots, when there's no good way to report a problem.
        makeHardDiskBootFloppy(TEMPLATES, plan);
    }
    const drives = otherFloppies(disk, others);
    const hardDrives = otherHardDisks(disk, others);
    const otherDisks = [...drives, ...hardDrives].map(drive => drive.disk);

    // What the panel was set to, for the label, which is made once the panel is closed. The write-protected
    // option is on the label only if the disk was write-protected the whole time.
    let model = choice.model;
    let alwaysWriteProtected = true;
    const label = (): string => bootCommandLine(model === choice.model ? undefined : model, alwaysWriteProtected);

    let writeCount = 0;
    const noteWrite = (): void => {
        writeCount++;
    };
    // The two kinds of disk have dispatchers of different types.
    const unsubscribe = booted instanceof FloppyDisk ? booted.onWrite.subscribe(noteWrite) :
        booted.onWrite.subscribe(noteWrite);
    const changedDisks = new Set<OpenDisk>();
    const unsubscribeOthers = [
        ...drives.map(drive => drive.floppy.onWrite.subscribe(() => changedDisks.add(drive.disk))),
        ...hardDrives.map(drive => drive.hardDisk.onWrite.subscribe(() => changedDisks.add(drive.disk))),
    ];
    await session.runUndoable(label, () => runUndoableOnAll(otherDisks, "boot of " + disk.name, async () => {
        try {
            await runEmulator({
                name: disk.name,
                booted,
                otherFloppies: drives.map(drive => drive.floppy),
                otherFloppyNames: drives.map(drive => drive.disk.name),
                otherHardDisks: hardDrives.map(drive => drive.hardDisk),
                otherHardDiskNames: hardDrives.map(drive => drive.disk.name),
                choice,
                canBootOn,
                onSettings: (newModel, writeProtected) => {
                    model = newModel;
                    alwaysWriteProtected &&= writeProtected;
                },
            });
        } finally {
            unsubscribe();
            unsubscribeOthers.forEach(unsubscribeOther => unsubscribeOther());
            if (booted instanceof FloppyDisk) {
                booted.setMountedWriteProtected(false);
            }
            // The DOS may have changed anything, even the layout of a track.
            session.refreshFileSystem();
            for (const changedDisk of changedDisks) {
                changedDisk.session.refreshFileSystem();
            }
        }
    }));

    return {
        commandLine: label(),
        result: {model, writeCount, otherDrives: drives.map(drive => drive.disk.name),
            firstHardDrive: firstOtherHardDrive(disk), hardDrives: hardDrives.map(drive => drive.disk.name),
            changedOthers: otherDisks.filter(other => changedDisks.has(other)).map(other => other.name)},
    };
}

/**
 * What a boot did, in lines for a page to show.
 *
 * @param result what {@link boot} returned.
 */
export function describeBoot(result: BootResult): string[] {
    const lines = ["Booted on a Model " + modelName(result.model) + "."];
    const otherCount = result.otherDrives.length;
    if (otherCount > 0) {
        lines.push((otherCount === 1 ? "Drive 1" : "Drives 1 to " + otherCount) + " held " +
            joinPhrases(result.otherDrives) + ".");
    }
    const hardCount = result.hardDrives.length;
    if (hardCount > 0) {
        const first = result.firstHardDrive;
        lines.push((hardCount === 1 ? "Hard drive " + first :
            "Hard drives " + first + " to " + (first + hardCount - 1)) + " held " +
            joinPhrases(result.hardDrives) + ".");
    }
    lines.push(result.writeCount === 0 ?
        "The DOS didn't change the " + (result.changedOthers.length === 0 ? "" : "booted ") + "disk." :
        "The DOS changed the disk (" + pluralizeWithCount(result.writeCount, "write") + "), which Undo takes back.");
    if (result.changedOthers.length > 0) {
        lines.push("The DOS changed " + joinPhrases(result.changedOthers) + ", which Undo on " +
            (result.changedOthers.length === 1 ? "that disk" : "each of those disks") + " takes back.");
    }
    return lines;
}

/**
 * The name of a model, as Tandy wrote it: I, III, or 4.
 *
 * @param model the model.
 */
export function modelName(model: BootModel): string {
    switch (model) {
        case 1:
            return "I";
        case 3:
            return "III";
        case 4:
            return "4";
        default:
            assertNever(model);
    }
}
