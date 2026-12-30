import {PageTab} from "./PageTab";
import {Context} from "./Context";
import {ensureHardDiskTemplate} from "./DiskTemplates";
import {FloppyDisk, isHardDisk, Trs80File} from "trs80-base";
import {FLOPPY_DRIVE_COUNT, HARD_DRIVE_COUNT} from "trs80-emulator";

const SELECTED_CSS_CLASS = "mount-radio-button-selected";

/**
 * Create a button with a dot that can be enabled, like a radio button.
 */
export function makeRadioButton(label: string, clickCallback: (() => void)): HTMLButtonElement {
    const button = document.createElement("button");
    button.classList.add("text-button", "mount-radio-button");

    // Add dot.
    const icon = document.createElement("i");
    icon.classList.add("material-icons-round", "mount-radio-button-dot");
    icon.innerText = "circle";
    button.append(icon);

    // Add text.
    const labelNode = document.createElement("span");
    labelNode.classList.add("mount-radio-button-label");
    labelNode.innerText = label;
    button.append(labelNode);

    // Action.
    button.addEventListener("click", clickCallback);

    return button;
}

/**
 * Tab to allow mounting a floppy disk, or a hard disk, which has drives of its own.
 */
export class MountTab extends PageTab {
    private readonly context: Context;
    private readonly trs80File: Trs80File;
    private readonly unmountedButton: HTMLButtonElement;
    private readonly driveButtons: HTMLButtonElement[] = [];

    constructor(context: Context, trs80File: Trs80File) {
        super("Mount");

        this.context = context;
        this.trs80File = trs80File;

        this.element.classList.add("mount-tab");

        const contents = document.createElement("div");
        contents.classList.add("mount-contents");
        this.element.append(contents);

        const buttons = document.createElement("div");
        buttons.classList.add("mount-buttons");
        contents.append(buttons);

        this.unmountedButton = makeRadioButton("Unmounted", () => {
            this.mount(undefined);
        });
        buttons.append(this.unmountedButton);

        const labelPrefix = isHardDisk(this.trs80File) ? "Hard Drive " : "Drive ";
        for (let drive = 0; drive < this.getDriveCount(); drive++) {
            this.driveButtons.push(makeRadioButton(labelPrefix + drive, () => {
                this.mount(drive);
            }));
        }
        buttons.append(... this.driveButtons);

        this.updateButtons();
    }

    /**
     * Mount the file on the given drive, unmounting it first if necessary.
     */
    private mount(drive: number | undefined) {
        const mountedDrive = this.getMountDrive();
        if (mountedDrive !== drive) {
            if (mountedDrive !== undefined) {
                this.loadDrive(undefined, mountedDrive);
            }
            if (drive !== undefined) {
                this.loadDrive(this.trs80File, drive);
            }
        }

        this.updateButtons();
    }

    /**
     * Put a file in one of the drives of the kind that this tab's file goes in, or empty the drive.
     */
    private loadDrive(trs80File: Trs80File | undefined, drive: number): void {
        if (isHardDisk(this.trs80File)) {
            const hardDisk = trs80File !== undefined && isHardDisk(trs80File) ? trs80File : undefined;
            this.context.trs80.loadHardDisk(hardDisk, drive);
            if (hardDisk !== undefined) {
                // So that the next reset can boot it.
                ensureHardDiskTemplate(hardDisk)
                    .catch(error => console.error("Can't load the system disk for the hard disk", error));
            }
        } else {
            this.context.trs80.loadFloppyDisk(trs80File instanceof FloppyDisk ? trs80File : undefined, drive);
        }
    }

    /**
     * The number of drives of the kind that this tab's file goes in.
     */
    private getDriveCount(): number {
        return isHardDisk(this.trs80File) ? HARD_DRIVE_COUNT : FLOPPY_DRIVE_COUNT;
    }

    /**
     * Get the drive that this file is currently mounted on.
     */
    private getMountDrive(): number | undefined {
        const trs80 = this.context.trs80;
        for (let drive = 0; drive < this.getDriveCount(); drive++) {
            const mounted = isHardDisk(this.trs80File) ? trs80.getHardDisk(drive) : trs80.getFloppyDisk(drive);
            if (mounted === this.trs80File) {
                return drive;
            }
        }

        return undefined;
    }

    /**
     * Update the selected state of the radio buttons depending on how this file is mounted.
     */
    private updateButtons() {
        const mountedDrive = this.getMountDrive();

        this.unmountedButton.classList.toggle(SELECTED_CSS_CLASS, mountedDrive === undefined);
        for (let i = 0; i < this.driveButtons.length; i++) {
            this.driveButtons[i].classList.toggle(SELECTED_CSS_CLASS, i === mountedDrive);
        }
    }
}
