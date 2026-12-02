import {EditorView} from "@codemirror/view";
import {ChangeSpec} from "@codemirror/state";
import {TRS80_MODEL_3_BLINK_PERIOD_MS,
    TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_CHARS, TRS80_MODEL_1_AND_3_SCREEN_HEIGHT_IN_BLOCKS, TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_BLOCKS, TRS80_MODEL_1_AND_3_SCREEN_SIZE} from 'trs80-base';
import {RunningState, ScreenMode, Trs80, Trs80ScreenState} from 'trs80-emulator';
import {CanvasScreen, FULL_SCREEN_SELECTION, OverlayOptions, ScreenMouseEvent, ScreenMousePosition, Selection} from 'trs80-emulator-web';
import {toHexByte} from 'z80-base';
import {AssemblyResults} from "./AssemblyResults.js";
import saveIcon from "./icons/save.js";
import cancelIcon from "./icons/cancel.js";
import undoIcon from "./icons/undo.js";
import redoIcon from "./icons/redo.js";
import clearIcon from "./icons/clear.js";
import invertIcon from "./icons/invert.js";
import drawIcon from "./icons/draw.js";
import eraseIcon from "./icons/erase.js";
import pixelGridIcon from "./icons/pixel_grid.js";
import charGridIcon from "./icons/char_grid.js";
import highlightGridIcon from "./icons/highlight_grid.js";
import pencilIcon from "./icons/pencil.js";
import lineIcon from "./icons/line.js";
import rectangleIcon from "./icons/rectangle.js";
import ellipseIcon from "./icons/ellipse.js";
import bucketIcon from "./icons/bucket.js";
import textIcon from "./icons/text.js";
import selectIcon from "./icons/select.js";
import cutIcon from "./icons/cut.js";
import copyIcon from "./icons/copy.js";
import pasteIcon from "./icons/paste.js";
import flipHorizontalIcon from "./icons/flip_horizontal.js";
import flipVerticalIcon from "./icons/flip_vertical.js";

const PREFIX = "screen-editor";
const MAX_UNDO = 1000; // About 1k each.

// Sync this with CSS:
const NORMAL_ICON_COLOR = "#93a1a1";
const SELECTED_ICON_COLOR = "#fdf6e3";

enum Mode {
    DRAW, ERASE,
}

enum Tool {
    PENCIL, LINE, RECTANGLE, ELLIPSE, BUCKET, TEXT, SELECT,
}

enum Subtool {
    NORMAL, MOVE_SELECTION,
}

/**
 * The contents of the clipboard.
 */
class Clipboard {
    public readonly width: number;
    public readonly height: number;
    public readonly blocks: boolean[];

    constructor(width: number, height: number, blocks: boolean[]) {
        this.width = width;
        this.height = height;
        this.blocks = blocks;
    }
}

/**
 * Whether the byte value is considered printable ASCII.
 */
function isPrintableAscii(b: number): boolean {
    return b >= 32 && b < 127;
}

/**
 * Everything restored with undo.
 */
class UndoInfo {
    public readonly raster: Uint8Array;
    // For text mode only.
    public readonly cursorPosition: number | undefined;
    public readonly byteCount: number;

    constructor(raster: Uint8Array, cursorPosition: number | undefined, byteCount: number) {
        this.raster = raster.slice();
        this.cursorPosition = cursorPosition;
        this.byteCount = byteCount;
    }
}

let gPrefixCounter = 1;

/**
 * Parse a 32x16 text string into an icon. Each pixel must take up two characters.
 * Use "*" to be "on". The off pixels will be transparent.
 */
function parseIcon(icon: string, color: string): HTMLImageElement {
    const lines = icon.split("\n").filter(line => line.length > 0);

    const height = lines.length;
    if (height !== 16) {
        throw new Error(`icons must have 16 lines, has ${height}: ${icon}`);
    }
    const width = lines[0].length / 2;
    if (width !== 16) {
        throw new Error("icons must have 16 columns: " + icon);
    }

    // Create the icon canvas.
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d") as CanvasRenderingContext2D

    // High-res canvas.
    const canvas2 = document.createElement("canvas");
    canvas2.width = width*2;
    canvas2.height = height*2;
    const ctx2 = canvas2.getContext("2d") as CanvasRenderingContext2D

    // Draw the pixels.
    ctx.fillStyle = color;
    ctx2.fillStyle = color;
    for (let y = 0; y < height; y++) {
        const line = lines[y];
        if (line.length !== width*2) {
            throw new Error("icons must have 32 columns: " + icon);
        }
        for (let x = 0; x < width; x++) {
            if (line[x*2] !== line[x*2 + 1]) {
                throw new Error("icon has inconsistent pixel: " + icon);
            }

            if (line[x*2] === "*") {
                ctx.fillRect(x, y, 1, 1);
                ctx2.fillRect(x*2, y*2, 2, 2);
            }
        }
    }

    // Convert to an <img>
    const img = document.createElement("img");
    img.width = width;
    img.height = height;
    img.src = canvas.toDataURL("image/png");
    img.srcset = canvas2.toDataURL("image/png") + " 2x";
    return img;
}

/**
 * Set the label or icon of a button.
 */
function setButtonLabel(element: HTMLElement, label: string, icon: string | undefined): void {
    if (icon !== undefined) {
        // CSS only shows one of these:
        let img = parseIcon(icon, NORMAL_ICON_COLOR);
        img.classList.add(PREFIX + "-normal-icon");
        img.alt = label;
        img.title = label;
        element.append(img);

        img = parseIcon(icon, SELECTED_ICON_COLOR);
        img.classList.add(PREFIX + "-selected-icon");
        img.alt = label;
        img.title = label;
        element.append(img);
    } else {
        element.innerText = label;
    }
}

/**
 * Make a group of action buttons.
 */
function makeButtons(parent: HTMLDivElement,
                     buttons: {
                         label: string,
                         icon?: string,
                         onClick: () => void
                     }[]): void {

    const container = document.createElement("div");
    container.classList.add(PREFIX + "-button-group");
    parent.append(container);

    for (const { label, icon, onClick } of buttons) {
        const button = document.createElement("label");
        setButtonLabel(button, label, icon);
        button.addEventListener("click", () => onClick());
        container.append(button);
    }
}
/**
 * Make a group of buttons, only one of which can be selected at once.
 */
function makeRadioButtons(parent: HTMLDivElement,
                          buttons: { label: string, icon?: string, value: number }[],
                          defaultValue: number,
                          onChange: (newValue: number) => void): void {

    const prefix = PREFIX + "-radio-" + gPrefixCounter++;

    const container = document.createElement("div");
    container.classList.add(PREFIX + "-button-group");
    parent.append(container);

    for (const { label, value, icon } of buttons) {
        const id = prefix + "-" + value;
        const radio = document.createElement("input");

        radio.id = id;
        radio.type = "radio";
        radio.name = prefix;
        radio.value = value.toString();
        radio.checked = value == defaultValue;
        radio.addEventListener("change", function () {
            onChange(value);
        });

        const radioLabel = document.createElement("label");
        radioLabel.htmlFor = id;
        setButtonLabel(radioLabel, label, icon);
        container.append(radio, radioLabel);
    }
}

/**
 * Make a group of buttons, any of which can be checked.
 */
function makeCheckboxButtons(parent: HTMLDivElement,
                             buttons: {
                                 label: string,
                                 icon?: string,
                                 checked: boolean,
                                 onChange: (newValue: boolean) => void
                             }[]): void {

    const prefix = PREFIX + "-checkbox-" + gPrefixCounter++;

    const container = document.createElement("div");
    container.classList.add(PREFIX + "-button-group");
    parent.append(container);

    let value = 0;
    for (const { label, icon, checked, onChange } of buttons) {
        const id = prefix + "-" + value++;
        const checkbox = document.createElement("input");

        checkbox.id = id;
        checkbox.type = "checkbox";
        checkbox.checked = checked;
        checkbox.addEventListener("change", function () {
            onChange(this.checked);
        });

        const radioLabel = document.createElement("label");
        radioLabel.htmlFor = id;
        setButtonLabel(radioLabel, label, icon);
        container.append(checkbox, radioLabel);
    }
}

/**
 * Lets the user edit the screen with a paintbrush. Instantiate one of these
 * for each click of the Edit button.
 */
export class ScreenEditor {
    private readonly view: EditorView;
    private readonly screen: CanvasScreen;
    private readonly trs80: Trs80;
    private readonly onClose: () => void;
    private readonly mouseUnsubscribe: () => void;
    // The screen as the program left it, to put back when the editor closes.
    private readonly savedScreenState: Trs80ScreenState;
    private readonly raster = new Uint8Array(TRS80_MODEL_1_AND_3_SCREEN_SIZE);
    private readonly rasterBackup = new Uint8Array(TRS80_MODEL_1_AND_3_SCREEN_SIZE);
    private readonly undoStack: UndoInfo[] = [];
    private readonly redoStack: UndoInfo[] = [];
    private readonly extraBytes: number[];
    private readonly begin: number;
    private readonly controlPanelDiv1: HTMLDivElement;
    private readonly controlPanelDiv2: HTMLDivElement;
    private readonly statusPanelDiv: HTMLDivElement;
    private readonly onKeyDown = (event: KeyboardEvent) => this.handleKeyDown(event);
    // Map from (0-based) offset to list of labels we found for that offset.
    private readonly labels = new Map<number,string[]>();
    private end: number;
    private byteCount: number;
    private byteCountBackup: number = 0;
    private mouseDownPosition: ScreenMousePosition | undefined = undefined;
    private previousPosition: ScreenMousePosition | undefined = undefined;
    private mode: Mode = Mode.DRAW;
    private tool: Tool = Tool.PENCIL;
    private subtool: Subtool = Subtool.NORMAL;
    private overlayOptions: OverlayOptions = {
        showSelection: true,
    };
    private blinkHandle: number | undefined = undefined;
    private antsHandle: number | undefined = undefined;
    private blockStatus = "";
    private clipboard: Clipboard | undefined = undefined;
    private selMoving = false;
    private selMoveDx = 0;
    private selMoveDy = 0;
    private selMoveWidth = 0;
    private selMoveHeight = 0;
    private pasting = false;

    constructor(view: EditorView, assemblyResults: AssemblyResults,
                screenshotIndex: number, trs80: Trs80, screen: CanvasScreen, onClose: () => void) {

        this.view = view;
        this.screen = screen;
        this.trs80 = trs80;
        this.onClose = onClose;
        this.mouseUnsubscribe = screen.mouseActivity.subscribe(e => this.handleMouse(e));

        trs80.setRunningState(RunningState.STOPPED);

        // We paint on the screen, which holds the program's video memory, so keep what's there
        // to put back when we close. Then show plain 64x16 from the start of video memory,
        // which is what our raster is, whatever mode the program left the screen in.
        this.savedScreenState = screen.save();
        screen.setScreenMode(ScreenMode.TEXT_64_BY_16);
        screen.setExpandedCharacters(false);
        screen.setInverseVideo(false);
        screen.resetDisplayStart();

        this.controlPanelDiv1 = document.createElement("div");
        this.controlPanelDiv1.classList.add(PREFIX + "-control-panel1");
        screen.getNode().append(this.controlPanelDiv1);

        this.controlPanelDiv2 = document.createElement("div");
        this.controlPanelDiv2.classList.add(PREFIX + "-control-panel2");
        screen.getNode().append(this.controlPanelDiv2);

        makeButtons(this.controlPanelDiv1, [
            { label: "Save", icon: saveIcon, onClick: () => this.close(true) },
            { label: "Cancel", icon: cancelIcon, onClick: () => this.close(false) },
        ]);

        makeButtons(this.controlPanelDiv1, [
            { label: "Cut", icon: cutIcon, onClick: () => this.cut() },
            { label: "Copy", icon: copyIcon, onClick: () => this.copy() },
            { label: "Paste", icon: pasteIcon, onClick: () => this.paste() },
        ]);

        makeButtons(this.controlPanelDiv1, [
            { label: "Undo", icon: undoIcon, onClick: () => this.undo() },
            { label: "Redo", icon: redoIcon, onClick: () => this.redo() },
        ]);

        makeButtons(this.controlPanelDiv1, [
            { label: "Clear", icon: clearIcon, onClick: () => this.clear() },
            { label: "Invert", icon: invertIcon, onClick: () => this.invert() },
            { label: "Flip Horizontally", icon: flipHorizontalIcon, onClick: () => this.flipHorizontally() },
            { label: "Flip Vertically", icon: flipVerticalIcon, onClick: () => this.flipVertically() },
        ]);

        makeRadioButtons(this.controlPanelDiv2, [
            { label: "Draw", icon: drawIcon, value: Mode.DRAW },
            { label: "Erase", icon: eraseIcon, value: Mode.ERASE },
        ], Mode.DRAW, mode => this.mode = mode);

        makeCheckboxButtons(this.controlPanelDiv2, [
            { label: "Pixel Grid", icon: pixelGridIcon, checked: false, onChange: value => {
                    this.overlayOptions.showBlockGrid = value;
                    this.screen.setOverlayOptions(this.overlayOptions);
                }},
            { label: "Char Grid", icon: charGridIcon, checked: false, onChange: value => {
                    this.overlayOptions.showCharGrid = value;
                    this.screen.setOverlayOptions(this.overlayOptions);
                }},
            { label: "Highlight Row/Col", icon: highlightGridIcon, checked: false, onChange: value => {
                    this.overlayOptions.showHighlight = value;
                    this.screen.setOverlayOptions(this.overlayOptions);
                }},
        ]);

        makeRadioButtons(this.controlPanelDiv2, [
            { label: "Pencil", icon: pencilIcon, value: Tool.PENCIL },
            { label: "Line", icon: lineIcon, value: Tool.LINE },
            { label: "Rectangle", icon: rectangleIcon, value: Tool.RECTANGLE },
            { label: "Ellipse", icon: ellipseIcon, value: Tool.ELLIPSE },
            { label: "Bucket", icon: bucketIcon, value: Tool.BUCKET },
            { label: "Text", icon: textIcon, value: Tool.TEXT },
            { label: "Select", icon: selectIcon, value: Tool.SELECT },
        ], Tool.PENCIL, tool => this.setTool(tool));

        this.statusPanelDiv = document.createElement("div");
        this.statusPanelDiv.classList.add(PREFIX + "-status-panel");
        screen.getNode().append(this.statusPanelDiv);

        // Fill with blanks.
        this.raster.fill(0x80);

        const s = assemblyResults.screenshotSections[screenshotIndex];
        this.byteCount = s.byteCount; // Don't round up here, leave what user has.
        this.extraBytes = [];
        if (s.firstDataLineNumber !== undefined && s.lastDataLineNumber !== undefined) {
            let i = 0;
            for (let lineNumber = s.firstDataLineNumber; lineNumber <= s.lastDataLineNumber; lineNumber++) {
                const line = assemblyResults.sourceFile.assembledLines[lineNumber - 1];

                // Keep track of labels we find.
                if (line.symbolsDefined.length > 0) {
                    const existingLabels = this.labels.get(i) ?? [];
                    const newLabels = line.symbolsDefined.map(appearance => appearance.symbol.name);
                    this.labels.set(i, [... existingLabels, ... newLabels]);
                }

                // Add bytes to our raster, and remember extra bytes.
                const binary = line.rolledUpBinary;
                const length = Math.min(binary.length, this.raster.length - i);
                for (let j = 0; j < length; j++) {
                    this.raster[i++] = binary[j];
                }
                if (length < binary.length) {
                    this.extraBytes = binary.slice(length);
                    break;
                }
            }
            this.begin = view.state.doc.line(s.firstDataLineNumber).from;
            this.end = view.state.doc.line(s.lastDataLineNumber).to;
        } else {
            // No data lines at all, insert after comment line.
            this.begin = view.state.doc.line(s.beginCommentLineNumber).to + 1;
            this.end = this.begin;
        }

        window.addEventListener("keydown", this.onKeyDown);

        this.startAntsTimer();

        this.screen.setOverlayOptions(this.overlayOptions);
        this.rasterToScreen();

        this.updateSubtool();
        this.updateCursor();
    }

    /**
     * Cancel editing, as if the Cancel button was pressed.
     */
    public cancel(): void {
        this.close(false);
    }

    /**
     * Close the editor, optionally saving the screen back to the code.
     */
    private close(save: boolean): void {
        this.exitPasting();
        this.screen.restore(this.savedScreenState);
        if (save) {
            this.rasterToCode();
        }
        this.overlayOptions = {}
        this.screen.setOverlayOptions(this.overlayOptions);
        this.trs80.setRunningState(RunningState.STARTED);
        this.mouseUnsubscribe();
        this.controlPanelDiv1.remove();
        this.controlPanelDiv2.remove();
        this.statusPanelDiv.remove();
        this.stopBlinkTimer();
        this.stopAntsTimer();
        window.removeEventListener("keydown", this.onKeyDown);
        this.onClose();
    }

    /**
     * Set the current drawing tool.
     */
    private setTool(tool: Tool): void {
        this.exitPasting();

        this.tool = tool;

        if (this.tool === Tool.TEXT) {
            this.startBlinkTimer();
        } else {
            this.stopBlinkTimer();
        }

        this.screen.setOverlayOptions(this.overlayOptions);

        this.updateStatus();
        this.updateSubtool();
        this.updateCursor();
    }

    /**
     * Starts a cursor blink timer.
     */
    private startBlinkTimer(): void {
        this.stopBlinkTimer();
        this.overlayOptions.showCursor = true;
        this.screen.setOverlayOptions(this.overlayOptions);
        this.blinkHandle = window.setInterval(() => {
            this.overlayOptions.showCursor = !this.overlayOptions.showCursor;
            this.screen.setOverlayOptions(this.overlayOptions);
        }, TRS80_MODEL_3_BLINK_PERIOD_MS);
    }

    /**
     * Stops any ongoing blink timer.
     */
    private stopBlinkTimer(): void {
        if (this.blinkHandle !== undefined) {
            window.clearInterval(this.blinkHandle);
            this.blinkHandle = undefined;
        }
        this.overlayOptions.showCursor = false;
        this.screen.setOverlayOptions(this.overlayOptions);
    }

    /**
     * Starts a marching ants timer.
     */
    private startAntsTimer(): void {
        this.stopAntsTimer();
        this.antsHandle = window.requestAnimationFrame(() => {
            this.overlayOptions.selectionAntsOffset = (this.overlayOptions.selectionAntsOffset ?? 0) - 0.1;
            this.screen.setOverlayOptions(this.overlayOptions);
            this.startAntsTimer();
        });
    }

    /**
     * Stops any ongoing marching ants timer.
     */
    private stopAntsTimer(): void {
        if (this.antsHandle !== undefined) {
            window.cancelAnimationFrame(this.antsHandle);
            this.antsHandle = undefined;
        }
    }

    /**
     * Call this just before making a mutating change that needs to be undoable.
     */
    private prepareForMutation(): void {
        this.exitPasting();

        // Add current state to undo stack.
        this.undoStack.push(this.makeUndoInfo());

        // Make sure undo stack doesn't get too large. We push one for each character typed.
        const cut = Math.max(this.undoStack.length - MAX_UNDO, 0);
        if (cut > 0) {
            this.undoStack.splice(0, cut);
        }

        // Wipe out redo stack.
        this.redoStack.splice(0, this.redoStack.length);
    }

    /**
     * Cut the screen or selection to the clipboard.
     */
    private cut(): void {
        this.copy();
        this.clear();
    }

    /**
     * Copy the screen or selection to the clipboard.
     */
    private copy(): void {
        this.exitPasting();
        const sel = this.getSelectionOrScreen();
        const blocks: boolean[] = [];

        for (let y = sel.y1; y < sel.y2; y++) {
            for (let x = sel.x1; x < sel.x2; x++) {
                blocks.push(this.getBlock(x, y));
            }
        }

        // Copy to system clipboard as an image.
        const canvas = this.screen.makeSelectionCanvas(sel);
        canvas.toBlob((blob: Blob | null) => {
            if (blob !== null) {
                const reportError = (e: unknown) => console.log("Can't copy selection to system clipboard", e);
                try {
                    navigator.clipboard.write([
                        new ClipboardItem({
                            "image/png": blob
                        })
                    ]).catch(reportError); // For example, permission denied.
                } catch (e: unknown) {
                    // Firefox doesn't support ClipboardItem.
                    reportError(e);
                }
            }
        });

        this.clipboard = new Clipboard(sel.width, sel.height, blocks);
    }

    /**
     * Copy the screen or selection to the clipboard.
     */
    private paste(): void {
        this.exitPasting();
        this.pasting = true;
        this.rasterBackup.set(this.raster);
        this.byteCountBackup = this.byteCount;
        this.updatePaste(false);
    }

    /**
     * Exit paste mode and restore everything.
     */
    private exitPasting(): void {
        if (this.pasting) {
            this.raster.set(this.rasterBackup);
            this.rasterToScreen();
            this.byteCount = this.byteCountBackup;
            this.pasting = false;
        }
    }

    /**
     * Paste the clipboard.
     */
    private updatePaste(transparent: boolean): void {
        this.raster.set(this.rasterBackup);
        const x1 = this.overlayOptions.highlightBlockColumn ?? 0;
        const y1 = this.overlayOptions.highlightBlockRow ?? 0;
        const cb = this.clipboard;
        if (cb !== undefined) {
            let i = 0;
            for (let y = 0; y < cb.height; y++) {
                for (let x = 0; x < cb.width; x++) {
                    if (cb.blocks[i]) {
                        this.setBlock(x1 + x, y1 + y, true, FULL_SCREEN_SELECTION);
                    } else if (!transparent) {
                        this.setBlock(x1 + x, y1 + y, false, FULL_SCREEN_SELECTION);
                    }
                    i++;
                }
            }

            this.rasterToScreen();
            this.byteCount = this.byteCountBackup;
        }
    }

    /**
     * Undo the most recent change.
     */
    private undo(): void {
        this.exitPasting();
        const undoInfo = this.undoStack.pop() as UndoInfo;
        if (undoInfo !== undefined) {
            this.redoStack.push(this.makeUndoInfo());
            this.restoreUndoInfo(undoInfo);
        }
    }

    /**
     * Redo the most recent undo.
     */
    private redo(): void {
        this.exitPasting();
        const undoInfo = this.redoStack.pop() as UndoInfo;
        if (undoInfo !== undefined) {
            this.undoStack.push(this.makeUndoInfo());
            this.restoreUndoInfo(undoInfo);
        }
    }

    /**
     * Make a fresh undo info from the current state.
     */
    private makeUndoInfo(): UndoInfo {
        return new UndoInfo(this.raster, this.overlayOptions.cursorPosition, this.byteCount);
    }

    /**
     * Restore state from undo info.
     */
    private restoreUndoInfo(undoInfo: UndoInfo): void {
        this.raster.set(undoInfo.raster);
        this.rasterToScreen();

        if (undoInfo.cursorPosition !== undefined) {
            this.setCursorPosition(undoInfo.cursorPosition);
        }

        this.byteCount = undoInfo.byteCount;
    }

    /**
     * Get the block selection, if available.
     */
    private getSelection(): Selection | undefined {
        let sel = this.overlayOptions.selection;
        return sel === undefined || sel.isEmpty() ? undefined : sel;
    }

    /**
     * Get the selection, or if the selection is not set, return the whole screen.
     */
    private getSelectionOrScreen(): Selection {
        const selection = this.getSelection();
        if (selection === undefined) {
            return FULL_SCREEN_SELECTION;
        }

        return selection;
    }

    /**
     * Clear the screen or selection to black.
     */
    private clear(): void {
        this.prepareForMutation();
        const sel = this.getSelection();
        if (sel !== undefined) {
            for (let y = sel.y1; y < sel.y2; y++) {
                for (let x = sel.x1; x < sel.x2; x++) {
                    this.setBlock(x, y, false, sel);
                }
            }
        } else {
            this.raster.fill(0x80, 0, this.byteCount);
        }
        this.rasterToScreen();
    }

    /**
     * Invert the screen.
     */
    private invert(): void {
        this.prepareForMutation();
        const sel = this.getSelection();
        if (sel !== undefined) {
            for (let y = sel.y1; y < sel.y2; y++) {
                for (let x = sel.x1; x < sel.x2; x++) {
                    this.setBlock(x, y, !this.getBlock(x, y), sel);
                }
            }
        } else {
            for (let i = 0; i < this.byteCount; i++) {
                const ch = this.raster[i];
                if (ch >= 128 && ch < 192) {
                    this.raster[i] = ch ^ 0x3F;
                }
            }
        }
        this.rasterToScreen();
    }

    /**
     * Flip selection or screen horizontally.
     */
    private flipHorizontally(): void {
        this.prepareForMutation();
        const sel = this.getSelectionOrScreen();
        const width = Math.floor(sel.width / 2);
        for (let y = sel.y1; y < sel.y2; y++) {
            for (let x = 0; x < width; x++) {
                const x1 = sel.x1 + x;
                const x2 = sel.x2 - 1 - x;
                const p1 = this.getBlock(x1, y);
                const p2 = this.getBlock(x2, y);
                this.setBlock(x1, y, p2, sel);
                this.setBlock(x2, y, p1, sel);
            }
        }
    }

    /**
     * Flip selection or screen vertically.
     */
    private flipVertically(): void {
        this.prepareForMutation();
        const sel = this.getSelectionOrScreen();
        const height = Math.floor(sel.height / 2);
        for (let x = sel.x1; x < sel.x2; x++) {
            for (let y = 0; y < height; y++) {
                const y1 = sel.y1 + y;
                const y2 = sel.y2 - 1 - y;
                const p1 = this.getBlock(x, y1);
                const p2 = this.getBlock(x, y2);
                this.setBlock(x, y1, p2, sel);
                this.setBlock(x, y2, p1, sel);
            }
        }
    }

    /**
     * Write our raster array back to the source code.
     */
    private rasterToCode() {
        const lines = [];
        const raster = Array.from(this.raster.subarray(0, this.byteCount));
        // TODO guess the indent (length and spaces/tabs).
        const indent = 8;
        // Find long consecutive lengths of the same byte.
        const startOfRun = new Set<number>();
        for (let i = 0; i < raster.length;) {
            let length = 1;
            while (i + length < raster.length && raster[i + length] === raster[i]) {
                length++;
            }
            if (length > 8) {
                startOfRun.add(i);
            }
            i += length;
        }
        // Write out raster.
        for (let i = 0; i < raster.length;) {
            const begin = i++;
            const labels = this.labels.get(begin);
            let text = "";
            if (labels !== undefined && labels.length > 0) {
                // Extra labels on a line by themselves.
                for (let j = 0; j < labels.length - 1; j++) {
                    lines.push(labels[j]);
                }
                // Final label on same line.
                text = labels[labels.length - 1];
            }
            // Indent.
            text = text.padEnd(indent, " ");
            // Figure out if this is ASCII or binary.
            if (isPrintableAscii(raster[begin])) {
                // ASCII.
                while (i < raster.length && isPrintableAscii(raster[i]) && (i - begin) % 64 !== 0 && !this.labels.has(i)) {
                    i++;
                }
                const asmString = raster
                    .slice(begin, i)
                    .map(b => String.fromCodePoint(b))
                    .join("")
                    .replace(/'/g, "''");
                text += ".text '" + asmString + "'";
            } else {
                // Binary. First look for sequences of the same character.
                while (i < raster.length && !isPrintableAscii(raster[i]) && raster[i] === raster[begin] && !this.labels.has(i)) {
                    i++;
                }
                if (i - begin > 5) {
                    // Long enough to use the repeating pseudo-op.
                    text += ".ds " + (i - begin) + ",0x" + toHexByte(raster[begin]);
                } else {
                    // Too short to bother, just write out the bytes.
                    while (i < raster.length && !isPrintableAscii(raster[i]) && (i - begin) % 8 !== 0 &&
                        !this.labels.has(i) && !startOfRun.has(i)) {

                        i++;
                    }
                    text += ".byte " + raster.slice(begin, i).map(b => "0x" + toHexByte(b)).join(",");
                }
            }
            if (begin % 64 == 0) {
                text += ` ; Line ${begin / 64}`;
            }
            lines.push(text);
        }
        if (this.extraBytes.length > 0) {
            const bytesStrings = this.extraBytes.map(b => "0x" + toHexByte(b));
            let text = `        .byte ${bytesStrings.join(",")} ; Extra data`;
            lines.push(text);
        }
        const code = lines.join("\n");

        // Update doc.
        let change: ChangeSpec;
        const docLength = this.view.state.doc.length;
        if (this.begin > docLength) {
            // We're at the very end of the doc, must insert another newline.
            change = {
                from: docLength,
                to: docLength,
                insert: "\n" + code,
            };
        } else {
            change = {
                from: this.begin,
                to: this.end,
                insert: code,
            };
        }
        this.view.dispatch({changes: change});

        // Update end.
        this.end = this.begin + code.length;
    }

    /**
     * Write our raster array to the TRS-80 screen.
     */
    private rasterToScreen() {
        for (let i = 0; i < TRS80_MODEL_1_AND_3_SCREEN_SIZE; i++) {
            this.screen.writeChar(i, this.raster[i]);
        }
    }

    /**
     * Handle a mouse event and update both our raster array and the TRS-80 screen.
     */
    private handleMouse(e: ScreenMouseEvent) {
        let position = e.position;
        const statusText: string[] = [`(${position.blockX}, ${position.blockY})`];

        this.overlayOptions.highlightBlockColumn = position.blockX;
        this.overlayOptions.highlightBlockRow = position.blockY;
        this.screen.setOverlayOptions(this.overlayOptions);
        const sel = this.getSelectionOrScreen();

        if (e.type === "mousedown") {
            if (this.pasting) {
                // Must set up for undo here, since user might abort pasting.
                this.exitPasting();
                this.prepareForMutation();
                this.updatePaste(e.shiftKey);
                return;
            }
            switch (this.tool) {
                case Tool.PENCIL:
                    this.prepareForMutation();
                    this.mouseDownPosition = position;
                    this.previousPosition = position;
                    break;
                case Tool.LINE:
                case Tool.RECTANGLE:
                case Tool.ELLIPSE:
                    this.prepareForMutation();
                    this.mouseDownPosition = position;
                    this.previousPosition = undefined;
                    this.rasterBackup.set(this.raster);
                    this.byteCountBackup = this.byteCount;
                    break;
                case Tool.BUCKET:
                    this.prepareForMutation();
                    this.floodFill(position, this.mode == Mode.DRAW, sel);
                    break;
                case Tool.TEXT:
                    this.setCursorPosition(position.offset);
                    break;
                case Tool.SELECT:
                    if (this.subtool === Subtool.MOVE_SELECTION) {
                        this.selMoving = true;
                        this.selMoveDx = position.blockX - sel.x1;
                        this.selMoveDy = position.blockY - sel.y1;
                        this.selMoveWidth = sel.width;
                        this.selMoveHeight = sel.height;
                    } else {
                        this.selMoving = false;
                        this.overlayOptions.selection = new Selection(position.blockX, position.blockY, 0, 0);
                        this.mouseDownPosition = position;
                    }
                    break;
            }
        }
        if (e.type === "mouseup") {
            this.mouseDownPosition = undefined;
            this.previousPosition = undefined;
            this.selMoving = false;
        }
        const value = this.mode === Mode.DRAW;
        switch (this.tool) {
            case Tool.PENCIL:
                if (this.previousPosition != undefined) {
                    this.drawLine(this.previousPosition, position, value, sel);
                    this.previousPosition = position;
                }
                break;
            case Tool.LINE:
                if (this.mouseDownPosition != undefined) {
                    this.raster.set(this.rasterBackup);
                    this.rasterToScreen();
                    this.byteCount = this.byteCountBackup;
                    if (e.shiftKey) {
                        let x = position.blockX;
                        let y = position.blockY;
                        let dx = x - this.mouseDownPosition.blockX;
                        let dy = y - this.mouseDownPosition.blockY;

                        // Double dy because blocks are twice as tall as they are wide.
                        // This angle is visual, and is from -180 to 180.
                        const a = Math.atan2(dy*2, dx)*180/Math.PI;

                        // We allow both block 45 degrees and visual 45 degrees. Since
                        // our computed angle is visual, the block 45 degrees will be
                        // at 63 degrees.
                        if (Math.abs(a) < 27 || Math.abs(a) > 180 - 27) {
                            // Snap to horizontal.
                            dy = 0;
                        } else if (Math.abs(a) > 76 && Math.abs(a) < 180 - 76) { // Between 63 and 90
                            // Snap to vertical.
                            dx = 0;
                        } else if (Math.abs(a) < 54 || Math.abs(a) > 180 - 54) { // Between 45 and 63
                            // Visual 45 degrees.
                            if (Math.abs(dx) < Math.abs(dy*2)) {
                                // X is shorter, clamp Y.
                                dy = Math.sign(dy)*Math.round(Math.abs(dx/2));
                            }
                            // X must always be an odd distance away horizontally.
                            dx = Math.sign(dx)*Math.abs(dy*2 + Math.sign(dy));
                        } else {
                            // Block 45 degrees.
                            if (Math.abs(dx) < Math.abs(dy*2)) {
                                // X is shorter, clamp Y.
                                dy = Math.sign(dy)*Math.abs(dx);
                            } else {
                                // Y is shorter, clamp X.
                                dx = Math.sign(dx)*Math.abs(dy);
                            }
                        }
                        x = this.mouseDownPosition.blockX + dx;
                        y = this.mouseDownPosition.blockY + dy;
                        position = new ScreenMousePosition(x, y, TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_CHARS);
                    }
                    statusText.push(this.drawLine(this.mouseDownPosition, position, value, sel));
                }
                break;
            case Tool.RECTANGLE:
                if (this.mouseDownPosition != undefined) {
                    this.raster.set(this.rasterBackup);
                    this.rasterToScreen();
                    this.byteCount = this.byteCountBackup;
                    if (e.shiftKey) {
                        let x = position.blockX;
                        let y = position.blockY;
                        let dx = x - this.mouseDownPosition.blockX;
                        let dy = y - this.mouseDownPosition.blockY;

                        // Snap to visual square.
                        if (Math.abs(dx) < Math.abs(dy*2)) {
                            // X is shorter, clamp Y.
                            dy = Math.sign(dy)*Math.round(Math.abs(dx/2));
                        }
                        // X must always be an odd distance away horizontally.
                        dx = Math.sign(dx)*Math.abs(dy*2 + Math.sign(dy));

                        x = this.mouseDownPosition.blockX + dx;
                        y = this.mouseDownPosition.blockY + dy;
                        position = new ScreenMousePosition(x, y, TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_CHARS);
                    }
                    statusText.push(this.drawRectangle(this.mouseDownPosition, position, value, sel));
                }
                break;
            case Tool.ELLIPSE:
                if (this.mouseDownPosition != undefined) {
                    this.raster.set(this.rasterBackup);
                    this.rasterToScreen();
                    this.byteCount = this.byteCountBackup;

                    if (e.shiftKey) {
                        let x = position.blockX;
                        let y = position.blockY;
                        let dx = x - this.mouseDownPosition.blockX;
                        let dy = y - this.mouseDownPosition.blockY;

                        // Snap to square.
                        if (Math.abs(dx) < Math.abs(dy*2)) {
                            // X is shorter, clamp Y.
                            dy = Math.sign(dy)*Math.round(Math.abs(dx/2));
                        }
                        // X must always be an odd distance away horizontally.
                        dx = Math.sign(dx)*Math.abs(dy*2 + Math.sign(dy));

                        x = this.mouseDownPosition.blockX + dx;
                        y = this.mouseDownPosition.blockY + dy;
                        position = new ScreenMousePosition(x, y, TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_CHARS);
                    }

                    const dx = Math.abs(position.blockX - this.mouseDownPosition.blockX);
                    const dy = Math.abs(position.blockY - this.mouseDownPosition.blockY);
                    statusText.push(this.drawEllipse(this.mouseDownPosition, dx, dy, value, sel));
                }
                break;
            case Tool.BUCKET:
            case Tool.TEXT:
                break;
            case Tool.SELECT:
                if (this.mouseDownPosition !== undefined) {
                    // Only update selection when moving, so that a normal click clears the selection.
                    if (e.type === "mousemove") {
                        const x1 = this.mouseDownPosition.blockX;
                        const y1 = this.mouseDownPosition.blockY;
                        const x2 = position.blockX;
                        const y2 = position.blockY;
                        const width = Math.abs(x1 - x2) + 1;
                        const height = Math.abs(y1 - y2) + 1;
                        this.overlayOptions.selection = new Selection(
                            Math.min(x1, x2), Math.min(y1, y2), width, height);
                        statusText.push(`${width}×${height}`);
                    }
                } else if (this.selMoving) {
                    let x1 = position.blockX - this.selMoveDx;
                    let y1 = position.blockY - this.selMoveDy;
                    let x2 = x1 + this.selMoveWidth; // Exclusive
                    let y2 = y1 + this.selMoveHeight;
                    x1 = Math.max(x1, 0);
                    y1 = Math.max(y1, 0);
                    x2 = Math.min(x2, TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_BLOCKS);
                    y2 = Math.min(y2, TRS80_MODEL_1_AND_3_SCREEN_HEIGHT_IN_BLOCKS);
                    this.overlayOptions.selection = new Selection(x1, y1, x2 - x1, y2 - y1);
                    statusText.push(`${sel.width}×${sel.height}`);
                }
                this.screen.setOverlayOptions(this.overlayOptions);
                break;
        }

        if (this.pasting) {
            this.updatePaste(e.shiftKey);
        }

        this.blockStatus = statusText.filter(s => s.length > 0).join(", ");
        this.updateStatus();
        this.updateSubtool();
        this.updateCursor();
    }

    /**
     * Update the subtool based on the cursor position.
     */
    private updateSubtool(): void {
        this.subtool = Subtool.NORMAL;

        const sel = this.getSelection();
        const x = this.overlayOptions.highlightBlockColumn ?? 0;
        const y = this.overlayOptions.highlightBlockRow ?? 0;
        if (this.tool === Tool.SELECT && sel !== undefined && sel.contains(x, y)) {
            this.subtool = Subtool.MOVE_SELECTION;
        }
    }

    /**
     * Update the cursor based on tool and subtool.
     */
    private updateCursor(): void {
        let cursor = "default";

        if (this.subtool === Subtool.MOVE_SELECTION) {
            cursor = "move";
        }

        this.screen.getNode().style.cursor = cursor;
    }

    /**
     * Handle key down events from anywhere in the window.
     */
    private handleKeyDown(event: KeyboardEvent): void {
        // Hotkeys.
        if (event.metaKey || event.ctrlKey) {
            switch (event.key) {
                case "x":
                    this.cut();
                    event.preventDefault();
                    break;
                case "c":
                    this.copy();
                    event.preventDefault();
                    break;
                case "v":
                    this.paste();
                    event.preventDefault();
                    break;
            }
            return;
        }

        if ((event.key === "Esc" || event.key === "Escape") && this.pasting) {
            this.exitPasting();
            event.preventDefault();
            return;
        }

        // Text mode.
        if (this.tool === Tool.TEXT) {
            event.preventDefault();

            const key = event.key;

            // Reset position.
            let pos = this.overlayOptions.cursorPosition;
            if (pos === undefined || pos < 0 || pos >= TRS80_MODEL_1_AND_3_SCREEN_SIZE) {
                pos = 0;
            }

            // I don't know if there's a good way to tell an insertable key from a key like Enter.
            if (key.length === 1) {
                let code = key.codePointAt(0) as number;
                if (isPrintableAscii(code)) {
                    // ASCII character.
                    this.prepareForMutation();
                    this.raster[pos] = code;
                    this.rasterToScreen();
                    this.extendByteCount(pos);
                    this.setCursorPosition((pos + 1) % TRS80_MODEL_1_AND_3_SCREEN_SIZE);
                }
            } else switch (key) {
                case "Enter":
                    this.setCursorPosition(((pos & 0xFFC0) + 64) % TRS80_MODEL_1_AND_3_SCREEN_SIZE);
                    break;
                case "Tab":
                    if (event.shiftKey) {
                        this.setCursorPosition(((pos + TRS80_MODEL_1_AND_3_SCREEN_SIZE - 1) & 0xFFF8) % TRS80_MODEL_1_AND_3_SCREEN_SIZE);
                    } else {
                        this.setCursorPosition(((pos & 0xFFF8) + 8) % TRS80_MODEL_1_AND_3_SCREEN_SIZE);
                    }
                    break;
                case "Backspace":
                    this.prepareForMutation();
                    pos = (pos + TRS80_MODEL_1_AND_3_SCREEN_SIZE - 1) % TRS80_MODEL_1_AND_3_SCREEN_SIZE;
                    this.raster[pos] = 0x80;
                    this.rasterToScreen();
                    this.setCursorPosition(pos);
                    break;
                case "ArrowLeft":
                    this.setCursorPosition((pos + TRS80_MODEL_1_AND_3_SCREEN_SIZE - 1) % TRS80_MODEL_1_AND_3_SCREEN_SIZE);
                    break;
                case "ArrowRight":
                    this.setCursorPosition((pos + 1) % TRS80_MODEL_1_AND_3_SCREEN_SIZE);
                    break;
                case "ArrowUp":
                    this.setCursorPosition((pos + TRS80_MODEL_1_AND_3_SCREEN_SIZE - TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_CHARS) % TRS80_MODEL_1_AND_3_SCREEN_SIZE);
                    break;
                case "ArrowDown":
                    this.setCursorPosition((pos + TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_CHARS) % TRS80_MODEL_1_AND_3_SCREEN_SIZE);
                    break;
                default:
                    // Something else, ignore.
                    break;
            }
        }
    }

    /**
     * Extend what we consider to be the size of the screen being edited.
     * @param pos position that we just modified.
     */
    private extendByteCount(pos: number): void {
        // Round up to the end of the line.
        this.byteCount = Math.max(this.byteCount, (pos + 64) & 0xFFC0);
    }

    /**
     * Draw a line from p1 to p2 of the specified value.
     * @return text to show in the status bar.
     */
    private drawLine(p1: ScreenMousePosition, p2: ScreenMousePosition, value: boolean, sel: Selection): string {
        let dx = p2.blockX - p1.blockX;
        let dy = p2.blockY - p1.blockY;

        if (Math.abs(dx) >= Math.abs(dy)) {
            // More across than vertical.

            // Order left-to-right.
            if (p1.blockX > p2.blockX) {
                [p1, p2] = [p2, p1];
                dx = -dx;
                dy = -dy;
            }

            const slope = dy/dx;

            let y = p1.blockY;
            for (let x = p1.blockX; x <= p2.blockX; x++) {
                this.setBlock(x, Math.round(y), value, sel);
                y += slope;
            }
        } else {
            // More vertical than across.

            // Order top-to-bottom.
            if (p1.blockY > p2.blockY) {
                [p1, p2] = [p2, p1];
                dx = -dx;
                dy = -dy;
            }

            const slope = dx/dy;

            let x = p1.blockX;
            for (let y = p1.blockY; y <= p2.blockY; y++) {
                this.setBlock(Math.round(x), y, value, sel);
                x += slope;
            }
        }

        return `${dx + 1}×${dy + 1}`;
    }

    /**
     * Draw a (hollow) rectangle from p1 to p2.
     * @return text to show in the status bar.
     */
    private drawRectangle(p1: ScreenMousePosition, p2: ScreenMousePosition, value: boolean, sel: Selection): string {
        const x1 = Math.min(p1.blockX, p2.blockX);
        const y1 = Math.min(p1.blockY, p2.blockY);
        const x2 = Math.max(p1.blockX, p2.blockX);
        const y2 = Math.max(p1.blockY, p2.blockY);

        for (let x = x1; x <= x2; x++) {
            this.setBlock(x, y1, value, sel);
            this.setBlock(x, y2, value, sel);
        }
        for (let y = y1; y <= y2; y++) {
            this.setBlock(x1, y, value, sel);
            this.setBlock(x2, y, value, sel);
        }

        return `${x2 - x1 + 1}×${y2 - y1 + 1}`;
    }

    /**
     * Draw an ellipse centered at c with the specified radii.
     * @return text to show in the status bar.
     */
    private drawEllipse(c: ScreenMousePosition, rx: number, ry: number, value: boolean, sel: Selection): string {
        const cx = c.blockX;
        const cy = c.blockY;

        // Draw a 4-way symmetric point.
        const plot = (x: number, y: number) => {
            this.setBlock(cx + x, cy + y, value, sel);
            this.setBlock(cx - x, cy + y, value, sel);
            this.setBlock(cx + x, cy - y, value, sel);
            this.setBlock(cx - x, cy - y, value, sel);
        };

        // Use the midpoint ellipse drawing algorithm.
        let x = 0;
        let y = ry;

        // Region 1.
        let d1 = ry*ry - rx*rx*ry + rx*rx/4;
        let dx = 2*ry*ry*x;
        let dy = 2*rx*rx*y;
        while (dx < dy) {
            plot(x, y);

            if (d1 < 0) {
                x++;
                dx = dx + 2*ry*ry;
                d1 = d1 + dx + ry*ry;
            } else {
                x++;
                y--;
                dx = dx + 2*ry*ry;
                dy = dy - 2*rx*rx;
                d1 = d1 + dx - dy + ry*ry;
            }
        }

        // Region 2.
        let d2 = ry*ry*((x + 0.5)*(x + 0.5)) + rx*rx*((y - 1) * (y - 1)) - rx*rx*ry*ry;
        while (y >= 0) {
            plot(x, y);

            if (d2 > 0) {
                y--;
                dy = dy - 2*rx*rx;
                d2 = d2 + rx*rx - dy;
            } else {
                y--;
                x++;
                dx = dx + 2 * ry*ry;
                dy = dy - 2 * rx*rx;
                d2 = d2 + dx - dy + rx*rx;
            }
        }

        return `${rx*2 + 1}×${ry*2 + 1}`;
    }

    /**
     * Turn the specified block on or off.
     */
    private setBlock(x: number, y: number, value: boolean, sel: Selection): void {
        if (x >= 0 && y >= 0 && x < TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_BLOCKS && y < TRS80_MODEL_1_AND_3_SCREEN_HEIGHT_IN_BLOCKS) {
            this.setPosition(new ScreenMousePosition(x, y, TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_CHARS), value, sel);
        }
    }

    /**
     * Turn the specified position on or off.
     */
    private setPosition(position: ScreenMousePosition, value: boolean, sel: Selection): void {
        if (position.blockX < sel.x1 || position.blockY < sel.y1 ||
            position.blockX >= sel.x2 || position.blockY >= sel.y2) {

            return;
        }
        let ch = this.raster[position.offset];
        if (ch < 128 || ch >= 192) {
            // Convert to graphics.
            ch = 128;
        }
        if (value) {
            ch |= position.mask;
        } else {
            ch &= ~position.mask;
        }
        this.raster[position.offset] = ch;
        this.screen.writeChar(position.address, ch);
        this.extendByteCount(position.offset);
    }

    /**
     * Flood fill from the given position with the given value.
     */
    private floodFill(position: ScreenMousePosition, value: boolean, sel: Selection): void {
        const blocks: ScreenMousePosition[] = [position];

        while (blocks.length > 0) {
            position = blocks.pop() as ScreenMousePosition;

            const blockValue = this.getPosition(position);
            if (blockValue !== value) {
                this.setPosition(position, value, sel);

                const x = position.blockX;
                const y = position.blockY;
                if (x > sel.x1) blocks.push(new ScreenMousePosition(x - 1, y, TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_CHARS));
                if (x < sel.x2 - 1) blocks.push(new ScreenMousePosition(x + 1, y, TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_CHARS));
                if (y > sel.y1) blocks.push(new ScreenMousePosition(x, y - 1, TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_CHARS));
                if (y < sel.y2 - 1) blocks.push(new ScreenMousePosition(x, y + 1, TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_CHARS));
            }
        }
    }

    /**
     * Get the specified block value.
     */
    private getBlock(x: number, y: number): boolean {
        if (x >= 0 && y >= 0 && x < TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_BLOCKS && y < TRS80_MODEL_1_AND_3_SCREEN_HEIGHT_IN_BLOCKS) {
            return this.getPosition(new ScreenMousePosition(x, y, TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_CHARS));
        } else {
            return false;
        }
    }

    /**
     * Get the block value at the given position.
     */
    private getPosition(position: ScreenMousePosition): boolean {
        const ch = this.raster[position.offset];
        if (ch < 128 || ch >= 192) {
            return false;
        } else {
            return (ch & position.mask) !== 0;
        }
    }

    /**
     * Set the cursor position to the given location.
     * @param position
     * @private
     */
    private setCursorPosition(position: number): void {
        this.overlayOptions.cursorPosition = position;
        this.updateStatus();
        if (this.tool === Tool.TEXT) {
            this.startBlinkTimer();
        }
    }

    /**
     * Update the status bar based on the current state.
     */
    private updateStatus(): void {
        const parts = [this.blockStatus];

        if (this.tool === Tool.TEXT) {
            const cursor = this.overlayOptions.cursorPosition ?? 0;
            parts.push(`cursor at ${cursor}, column ${cursor % 64}, row ${Math.floor(cursor / 64)}`);
        }

        this.statusPanelDiv.innerText = parts.join(", ");
    }
}
