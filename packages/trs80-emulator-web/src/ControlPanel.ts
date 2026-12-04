
import {CSS_PREFIX} from "./Utils.js";
import {SettingsPanel} from "./SettingsPanel.js";
import {Mutable} from "trs80-emulator";
import {CAMERA_ICON, CHECK_ICON, ERASER_ICON, NOTEBOOK_PEN_ICON, POWER_ICON, PRINTER_ICON, SETTINGS_ICON,
    SKIP_BACK_ICON, VOLUME_2_ICON, VOLUME_X_ICON, X_ICON} from "./LucideIcons.js";

const gCssPrefix = CSS_PREFIX + "-control-panel";
const gScreenNodeCssClass = gCssPrefix + "-screen-node";
const gPanelCssClass = gCssPrefix + "-panel";
const gPanelForceShowClass = gPanelCssClass + "-show";
const gButtonCssClass = gCssPrefix + "-button";
const gButtonHiddenCssClass = gCssPrefix + "-button-hidden";
const gSettingsOpenCssClass = gCssPrefix + "-settings-open";
const gButtonActiveCssClass = gCssPrefix + "-button-active";

const GLOBAL_CSS = `
.${gPanelCssClass} {
    background-color: rgba(40, 40, 40, 0.8);
    position: absolute;
    right: 10px;
    top: 10px;
    border-radius: 5px;
    opacity: 0;
    transition: opacity .20s ease-in-out;
}

.${gScreenNodeCssClass} {
    /* Force the screen node to relative positioning. Hope that doesn't screw anything up. */
    position: relative;
}

.${gScreenNodeCssClass}:hover:not(.panels-disabled) .${gPanelCssClass},
.${gScreenNodeCssClass}:not(.panels-disabled) .${gPanelCssClass}.${gPanelForceShowClass} {
    opacity: 1;
}

.${gScreenNodeCssClass}.panels-disabled .${gPanelCssClass} {
    pointer-events: none;
}

/* Keep the control panel visible while the settings drawer is open, so the gear can close it. */
.${gScreenNodeCssClass}.${gSettingsOpenCssClass}:not(.panels-disabled) .${gPanelCssClass} {
    opacity: 1;
}

.${gButtonCssClass} {
    display: block;
    /* background-color: red; */
    margin: 15px;
    color: white;
    cursor: pointer;
    opacity: 0.5;
    transition: opacity .05s ease-in-out, transform 0.05s ease-in-out;

    /* For icons that stick out a bit: */
    overflow: visible;
}

.${gButtonCssClass}:hover {
    opacity: 1;
}

.${gButtonCssClass}:active {
    transform: scale(1.15);
}

.${gButtonCssClass}.${gButtonActiveCssClass} {
    opacity: 1;
    background-color: rgba(255, 255, 255, .25);
    border-radius: 6px;
}

.${gButtonCssClass}.${gButtonHiddenCssClass} {
    display: none;
}

`;

/**
 * Control panel that hovers in the screen for doing things like resetting the computer.
 */
export class ControlPanel {
    private readonly screenNode: HTMLElement;
    private readonly panelNode: HTMLElement;

    /**
     * @param screenNode the node from the Trs80Screen object's getNode() method.
     */
    constructor(screenNode: HTMLElement) {
        // Make global CSS if necessary.
        ControlPanel.configureStyle();

        this.screenNode = screenNode;
        screenNode.classList.add(gScreenNodeCssClass);

        this.panelNode = document.createElement("div");
        this.panelNode.classList.add(gPanelCssClass);
        screenNode.appendChild(this.panelNode);
    }

    /**
     * Shows the panel and briefly flashes the button, to get attention to itself.
     */
    public async flashButton(button: HTMLElement) {
        this.panelNode.classList.add(gPanelForceShowClass);
        const animation = button.animate([
            {
                scale: "100%",
                transformOrigin: "center",
            },
            {
                scale: "130%",
            },
            {
                scale: "100%",
            },
            {
                scale: "130%",
            },
            {
                scale: "100%",
            },
        ], {
            duration: 800,
            delay: 50,
            easing: "ease-in-out",
        });
        await animation.finished;
        this.panelNode.classList.remove(gPanelForceShowClass);
    }

    /**
     * Enable the panel. This is the default.
     */
    public enable(): void {
        this.screenNode.classList.remove("panels-disabled");
    }

    /**
     * Disable the panel. It won't be shown and can't be interacted with.
     */
    public disable(): void {
        this.screenNode.classList.add("panels-disabled");
    }

    /**
     * Generic function to add a button to the control panel.
     */
    private addButton(iconSvg: string, hoverText: string, callback?: () => void): HTMLElement {
        const icon = new DOMParser().parseFromString(iconSvg, "image/svg+xml").documentElement;
        icon.classList.add(gButtonCssClass);
        icon.setAttribute("width", "30");
        icon.setAttribute("height", "30");
        const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
        title.textContent = hoverText;
        icon.append(title);
        if (callback !== undefined) {
            icon.addEventListener("click", callback);
        }
        this.panelNode.append(icon);
        return icon;
    }

    /**
     * Add a reset button.
     */
    public addResetButton(callback: () => void): HTMLElement {
        return this.addButton(POWER_ICON, "Reboot the computer", callback);
    }

    /**
     * Add a screenshot button.
     */
    public addScreenshotButton(callback: () => void): HTMLElement {
        return this.addButton(CAMERA_ICON, "Take a screenshot", callback);
    }

    /**
     * Add a tape rewind button.
     */
    public addTapeRewindButton(callback: () => void): HTMLElement {
        return this.addButton(SKIP_BACK_ICON, "Rewind the cassette", callback);
    }

    /**
     * Add a button that toggles the settings drawer. The control panel stays visible and the button
     * looks active while the drawer is open.
     */
    public addSettingsButton(settingsPanel: SettingsPanel): HTMLElement {
        const button = this.addButton(SETTINGS_ICON, "Settings", () => settingsPanel.toggle());

        settingsPanel.addOnOpen(() => {
            this.screenNode.classList.add(gSettingsOpenCssClass);
            button.classList.add(gButtonActiveCssClass);
        });
        settingsPanel.addOnClose(() => {
            this.screenNode.classList.remove(gSettingsOpenCssClass);
            button.classList.remove(gButtonActiveCssClass);
        });

        return button;
    }

    /**
     * Add a button to edit the program.
     */
    public addEditorButton(callback: () => void): HTMLElement {
        return this.addButton(NOTEBOOK_PEN_ICON, "Edit the program (Ctrl-Enter)", callback);
    }

    /**
     * Add a button to see the printer output.
     */
    public addPrinterButton(callback: () => void): HTMLElement {
        return this.addButton(PRINTER_ICON, "Show printer", callback);
    }

    /**
     * Add button to toggle mute.
     */
    public addMuteButton(mutable: Mutable): void {
        const mutedButton = this.addButton(VOLUME_X_ICON, "Unmute");
        const unmutedButton = this.addButton(VOLUME_2_ICON, "Mute");

        const updateVisibility = () => {
            const isMuted = mutable.isMuted();
            mutedButton.classList.toggle(gButtonHiddenCssClass, !isMuted);
            unmutedButton.classList.toggle(gButtonHiddenCssClass, isMuted);
        };

        mutedButton.addEventListener("click", () => {
            mutable.unmute();
            updateVisibility();
        });
        unmutedButton.addEventListener("click", () => {
            mutable.mute();
            updateVisibility();
        });

        updateVisibility();
    }

    /**
     * Add a button to close.
     */
    public addCloseButton(callback: () => void): void {
        this.addButton(X_ICON, "Close", callback);
    }

    /**
     * Add a button to save.
     */
    public addSaveButton(callback: () => void): void {
        this.addButton(CHECK_ICON, "Save (Ctrl-Enter)", callback);
    }

    /**
     * Add a button to cancel.
     */
    public addCancelButton(callback: () => void): void {
        this.addButton(X_ICON, "Cancel", callback);
    }

    /**
     * Add a button with a trash symbol.
     */
    public addTrashButton(callback: () => void): void {
        this.addButton(ERASER_ICON, "Clear printout", callback);
    }

    /**
     * Make a global stylesheet for all TRS-80 emulators on this page.
     */
    private static configureStyle(): void {
        const styleId = gCssPrefix;
        if (document.getElementById(styleId) !== null) {
            // Already created.
            return;
        }

        const node = document.createElement("style");
        node.id = styleId;
        node.innerHTML = GLOBAL_CSS;
        document.head.appendChild(node);
    }
}
