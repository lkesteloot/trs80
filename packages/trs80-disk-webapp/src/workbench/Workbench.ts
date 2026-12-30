import {Mnfs, Trsdos, type TrsdosDiskInfoChanges} from "trs80-base";
import {
    type AddFilesResult, type AddPlanItem, DiskError, describeChanges, type AttributeRequest, type DiskSession,
    type FormatFloppyRequest, type FormatMnfsRequest, type RepairResult, type TrimRequest, type TrimResult,
} from "trs80-disk";
import {assertNever} from "z80-base";
import {
    type ActionResult, type AddActionOptions, addPlanned, attrib, choosePartition, format, formatMnfs, goToHistoryPosition, kill, makeFolders, moveItems, removeFolders, unkill,
    label as changeLabel, protect, redo, rename, repair, type RepairOptions, revert, trim, undo,
} from "../core/Actions.js";
import {
    downloadFile, downloadZip, extractToFolder, type ExtractOptions, type ExtractResult, zipNameForDisk,
} from "../core/Extracting.js";
import {type FileRow, filterRows, getFileRows, omitHiddenRows} from "../core/FileRows.js";
import {rewordForPage} from "../core/ErrorText.js";
import {expandFolderRows, folderPathOf, folderPrefix, listFolder, resolveFolder, rowsToMove} from "../core/Folders.js";
import {boot, describeBoot} from "../core/Booting.js";
import {describeRun, runProgram} from "../core/Running.js";
import {installUndoKeys} from "../core/Keys.js";
import {DiskStore} from "../core/DiskStore.js";
import {type OpenDisk, SaveKind} from "../core/OpenDisk.js";
import {
    describeNewHardDisk, getDroppedInputs, newDisk, newHardDisk, newMnfsDisk, openFiles, openFromHandles, type OpenInput, type OpenProgress, type OpenResult, pickFiles,
    supportsFilePicker, type UnopenedFile,
} from "../core/Opening.js";
import {installUnsavedChangesWarning, saveDisk, saveDiskAs} from "../core/Saving.js";
import {describeAdd} from "../core/Describe.js";
import {AddSheet} from "./AddSheet.js";
import {AttributesSheet} from "./AttributesSheet.js";
import {openCopySheet} from "./CopySheet.js";
import {DiskHeader} from "./DiskHeader.js";
import {getSpaceUse, needsPartitionChoice, type SpaceUse} from "../core/DiskFacts.js";
import {countOf, el, makeButton} from "../core/Dom.js";
import {FilesView, type FilesViewHost} from "./FilesView.js";
import {FormatSheet} from "./FormatSheet.js";
import {countProblems, HealthView} from "./HealthView.js";
import {HistoryView} from "./HistoryView.js";
import {InfoView} from "./InfoView.js";
import {Inspector} from "./Inspector.js";
import {MapView} from "./MapView.js";
import {Messages} from "./Messages.js";
import {NewDiskPanel, type NewDiskChoice} from "./NewDiskPanel.js";
import {PartitionPicker} from "./PartitionPicker.js";
import {renderPreviewPanel, describeRow} from "./PreviewPanel.js";
import {makeSampleDisk} from "../core/Samples.js";
import {openNewFolderSheet} from "./NewFolderSheet.js";
import {openSaveAsSheet} from "./SaveAsSheet.js";
import {confirmSheet} from "./Sheet.js";
import {TopBar} from "./TopBar.js";
import {TrimSheet} from "./TrimSheet.js";
import {DiskViewState, VIEW_KINDS, ViewKind, viewKindToString} from "./ViewState.js";

/**
 * The count of files and folders, in words, such as "3 files" or "2 files and 1 folder".
 *
 * @param fileCount how many files.
 * @param folderCount how many folders.
 */
function describeCounts(fileCount: number, folderCount: number): string {
    const fileText = countOf(fileCount, "file");
    return folderCount === 0 ? fileText : fileCount === 0 ? countOf(folderCount, "folder") :
        fileText + " and " + countOf(folderCount, "folder");
}

/**
 * The count of what rows hold, in words, such as "3 files" or "2 files and 1 folder".
 *
 * @param rows the rows.
 */
function describeRowCounts(rows: readonly FileRow[]): string {
    const folderCount = rows.filter(row => row.isFolder).length;
    return describeCounts(rows.length - folderCount, folderCount);
}

/**
 * The count of what extracted paths hold, in words, as describeRowCounts() does. A path that ends in "/" is a folder.
 *
 * @param paths the paths that were written.
 */
function describePathCounts(paths: readonly string[]): string {
    const folderCount = paths.filter(path => path.endsWith("/")).length;
    return describeCounts(paths.length - folderCount, folderCount);
}

/**
 * What an action that the page ran came to.
 */
type RunOutcome<T> = {ok: true, value: ActionResult<T>} | {ok: false, message: string};

/**
 * What the page remembers about a disk's history between changes, to tell an undo or redo (which the keyboard
 * and the buttons do) from a new change.
 */
interface HistoryMark {
    /** How many entries were applied. */
    position: number;
    /** How many entries there were in all. */
    length: number;
}

/**
 * What a repair did, for the strip: what it changed, what damage is left, and whether the disk can now be written.
 */
function describeRepair(result: RepairResult): string[] {
    const repaired = result.repaired;
    const lines = [...repaired.changes];
    if (repaired.remaining.length > 0) {
        lines.push(repaired.changes.length === 0 ? "Nothing could be repaired automatically." : "Not repaired:");
        for (const {finding, advice} of repaired.remaining) {
            lines.push(finding.message + " " + advice);
        }
    } else if (repaired.changes.length === 0) {
        lines.push("Nothing to repair.");
    }
    if (result.damagedBefore) {
        lines.push(result.readOnlyReasonAfter === undefined ? "The disk is now safe to write." :
            "The disk is still read-only: " + result.readOnlyReasonAfter);
    }
    return lines;
}

/**
 * What a trim did, for the strip.
 */
function describeTrim(result: TrimResult): string[] {
    return result.trimmed ? [...result.removed, "The image is now " + countOf(result.newSize, "byte") + " (was " +
        countOf(result.oldSize, "byte") + ")."] : ["The image had nothing to trim."];
}

/**
 * The workbench page: it owns the open disks, which one is on show, and each disk's view state, and it wires the
 * parts of the page (the top bar, the start screen, the header, the Files view, the inspector and the command
 * strip) to the disks. When a disk changes, it redraws what depends on it.
 */
export class Workbench implements FilesViewHost {
    private readonly store = new DiskStore();
    private readonly states = new Map<number, DiskViewState>();
    private readonly rowCache = new Map<number, Map<string, FileRow[]>>();
    private readonly spaceCache = new Map<number, {use: SpaceUse | undefined, colors: Map<string, string>}>();
    private readonly historyMarks = new Map<number, HistoryMark>();
    private currentId: number | undefined = undefined;
    private showingStart = true;
    private busy = 0;
    private openCount = 0;

    private readonly startElement = document.getElementById("start") as HTMLElement;
    private readonly workElement = document.getElementById("work") as HTMLElement;
    private readonly viewsElement = document.getElementById("views") as HTMLElement;
    private readonly paneElement = document.getElementById("pane") as HTMLElement;
    private readonly bodyElement = document.getElementById("body") as HTMLElement;
    private readonly openInput = document.getElementById("filePick") as HTMLInputElement;
    private readonly addInput = el("input");
    private readonly messages = new Messages(document.getElementById("strip") as HTMLElement);
    private readonly topBar: TopBar;
    private readonly header: DiskHeader;
    private readonly filesView: FilesView;
    private readonly inspector: Inspector;
    private readonly newDiskPanel: NewDiskPanel;
    private readonly partitionPicker: PartitionPicker;
    private readonly mapView: MapView;
    private readonly healthView: HealthView;
    private readonly historyView: HistoryView;
    private readonly infoView: InfoView;

    /**
     * Build the page's parts and start listening.
     */
    constructor() {
        this.topBar = new TopBar({
            selectDisk: disk => this.showDisk(disk),
            closeDisk: disk => void this.closeDisk(disk),
            showStart: () => this.showStart(),
            undo: () => this.undoCurrent(),
            redo: () => this.redoCurrent(),
        });
        this.header = new DiskHeader(document.getElementById("diskhead") as HTMLElement,
            document.getElementById("banner") as HTMLElement, {
                save: disk => void this.save(disk),
                saveAs: disk => this.saveAs(disk),
                setWriteProtect: (disk, writeProtected) => void this.setWriteProtect(disk, writeProtected),
                boot: disk => void this.bootDisk(disk),
            });
        this.filesView = new FilesView(this);
        this.inspector = new Inspector(document.getElementById("inspector") as HTMLElement, {
            getColor: (disk, fullName) => this.getColor(disk, fullName),
            openFullScreen: row => this.openFullScreen(row),
            runProgram: row => void this.runProgram(row),
            extract: rows => void this.extract(rows),
            countFiles: disk => this.countFiles(disk),
            showFile: name => this.showFile(name),
        });
        this.newDiskPanel = new NewDiskPanel(choice => void this.createDisk(choice));
        this.partitionPicker = new PartitionPicker(document.getElementById("partitions") as HTMLElement, {
            choose: (disk, number) => this.choosePartitionOf(disk, number),
        });
        this.mapView = new MapView({
            sectorPicked: () => this.renderCurrentInspector(),
            clearFocus: () => this.showMapFocus(undefined),
            showFile: name => this.showFile(name),
        });
        this.healthView = new HealthView({
            repair: options => this.repairCurrent(options),
            showOnMap: (title, granules) => this.showMapFocus({title, granules}),
        });
        this.historyView = new HistoryView({
            undo: () => this.undoCurrent(),
            redo: () => this.redoCurrent(),
            revert: () => void this.revertCurrent(),
            goTo: position => void this.goToHistory(position),
        });
        this.infoView = new InfoView({
            saveLabel: changes => this.saveLabel(changes),
            setWriteProtect: (disk, writeProtected) => void this.setWriteProtect(disk, writeProtected),
            format: () => this.openFormatSheet(),
            trim: () => this.openTrimSheet(),
            saveAs: () => {
                const disk = this.currentDisk();
                if (disk !== undefined) {
                    this.saveAs(disk);
                }
            },
            boot: () => {
                const disk = this.currentDisk();
                if (disk !== undefined) {
                    void this.bootDisk(disk);
                }
            },
        });

        this.addInput.type = "file";
        this.addInput.multiple = true;
        this.addInput.addEventListener("change", () => {
            const files = Array.from(this.addInput.files ?? []);
            this.addInput.value = "";
            this.addDroppedFiles(files);
        });
        this.openInput.addEventListener("change", () => {
            const inputs = Array.from(this.openInput.files ?? []).map(file => ({file}));
            this.openInput.value = "";
            void this.openInputs(inputs);
        });
        document.getElementById("openBtn")?.addEventListener("click", () => void this.chooseFiles());
        document.getElementById("sampleLink")?.addEventListener("click", event => {
            event.preventDefault();
            void this.trySample();
        });
        this.installDropHandling();

        this.store.onAdded(disk => this.onDiskAdded(disk));
        this.store.onRemoved(disk => this.onDiskRemoved(disk));
        this.store.onChanged(disk => this.onDiskChanged(disk));
        installUndoKeys(() => this.showingStart ? undefined : this.currentDisk());
        installUnsavedChangesWarning(this.store);
        this.renderAll();
    }

    // ------------------------------------------------------------------ Disks and what's on show.

    /**
     * The disk on show, or undefined if there's none.
     */
    private currentDisk(): OpenDisk | undefined {
        return this.currentId === undefined ? undefined : this.store.get(this.currentId);
    }

    /**
     * The view state of a disk.
     */
    private stateOf(disk: OpenDisk): DiskViewState {
        let state = this.states.get(disk.id);
        if (state === undefined) {
            state = new DiskViewState();
            this.states.set(disk.id, state);
        }
        return state;
    }

    /**
     * Show a disk, and leave the start screen.
     */
    private showDisk(disk: OpenDisk): void {
        this.currentId = disk.id;
        this.showingStart = false;
        this.renderAll();
    }

    /**
     * Show the start screen, where the user opens or makes a disk.
     */
    private showStart(): void {
        this.showingStart = true;
        this.renderAll();
    }

    /**
     * A disk was added to the store: remember its history, and show it.
     */
    private onDiskAdded(disk: OpenDisk): void {
        this.recordHistory(disk);
        this.showDisk(disk);
    }

    /**
     * A disk was closed: forget what we kept for it, and show another or the start screen.
     */
    private onDiskRemoved(disk: OpenDisk): void {
        this.states.delete(disk.id);
        this.rowCache.delete(disk.id);
        this.spaceCache.delete(disk.id);
        this.historyMarks.delete(disk.id);
        this.messages.forgetDisk(disk.id);
        if (this.currentId === disk.id) {
            const remaining = this.store.list();
            this.currentId = remaining.length > 0 ? remaining[remaining.length - 1].id : undefined;
            this.showingStart = this.currentId === undefined;
        }
        this.renderAll();
    }

    /**
     * A disk changed: drop what we computed from it, notice an undo or redo, and redraw.
     */
    private onDiskChanged(disk: OpenDisk): void {
        this.rowCache.delete(disk.id);
        this.spaceCache.delete(disk.id);
        this.noticeHistoryMove(disk);
        if (disk.id === this.currentId && !this.showingStart) {
            this.renderAll();
        } else {
            this.topBar.render(this.store.list(), this.showingStart ? undefined : this.currentDisk());
        }
    }

    /**
     * Close a disk, after asking if it has unsaved changes.
     */
    private async closeDisk(disk: OpenDisk): Promise<void> {
        if (disk.session.hasChanges()) {
            const confirmed = await confirmSheet("Close " + disk.name + "?",
                "It has unsaved changes, which will be lost.", "Close without saving", true);
            if (!confirmed) {
                return;
            }
        }
        this.store.remove(disk);
    }

    // ------------------------------------------------------------------ Drawing.

    /**
     * Redraw everything that depends on the current disk and on which screen shows.
     */
    private renderAll(): void {
        const disk = this.currentDisk();
        const showStart = this.showingStart || disk === undefined;
        this.startElement.hidden = !showStart;
        this.workElement.hidden = showStart;
        this.topBar.render(this.store.list(), showStart ? undefined : disk);
        this.messages.setDisk(showStart ? undefined : disk?.id, disk?.name ?? "");
        if (!showStart && disk !== undefined) {
            this.renderDisk(disk);
        }
    }

    /**
     * Whether a hard disk can't show its views yet: it has several partitions and none is chosen, or none that we
     * recognize. The CLI is as careful, and the picker is all that shows.
     */
    private isChoosingPartition(disk: OpenDisk): boolean {
        const session = disk.session;
        return needsPartitionChoice(session) || (session.isHardDisk() && session.getPartitions().length === 0);
    }

    /**
     * Draw the header, the partition picker, the view tabs, the main pane and the inspector for a disk.
     */
    private renderDisk(disk: OpenDisk): void {
        const state = this.stateOf(disk);
        this.header.render(disk, this.countFiles(disk).user);
        this.partitionPicker.render(disk);
        const choosing = this.isChoosingPartition(disk);
        this.viewsElement.hidden = choosing;
        this.bodyElement.hidden = choosing;
        if (choosing) {
            return;
        }

        this.renderViewTabs(disk, state);
        this.renderPane(disk, state);
        this.renderInspector(disk, state);
    }

    /**
     * Draw the row of view tabs. The Health tab has a badge with the number of problems.
     */
    private renderViewTabs(disk: OpenDisk, state: DiskViewState): void {
        this.viewsElement.replaceChildren(...VIEW_KINDS.map(kind => {
            const button = makeButton(viewKindToString(kind), () => {
                state.view = kind;
                this.renderDisk(disk);
            }, state.view === kind ? "active" : "");
            switch (kind) {
                case ViewKind.HEALTH: {
                    const problems = countProblems(disk.session);
                    if (problems !== undefined) {
                        button.append(el("span", "badge " + (problems > 0 ? "warn" : "ok"), problems > 0 ? String(problems) : "✓"));
                        button.title = problems === 0 ? "No problems found." : countOf(problems, "problem") + " found.";
                    }
                    break;
                }
                case ViewKind.FILES:
                case ViewKind.MAP:
                case ViewKind.HISTORY:
                case ViewKind.INFO:
                    break;
                default:
                    assertNever(kind);
            }
            return button;
        }));
    }

    /**
     * Draw the main pane: the view that the tab chooses.
     */
    private renderPane(disk: OpenDisk, state: DiskViewState): void {
        let view: {element: HTMLElement};
        switch (state.view) {
            case ViewKind.FILES:
                this.filesView.render(disk, state);
                view = this.filesView;
                break;
            case ViewKind.MAP:
                this.mapView.render(disk, state);
                view = this.mapView;
                break;
            case ViewKind.HEALTH:
                this.healthView.render(disk, state);
                view = this.healthView;
                break;
            case ViewKind.HISTORY:
                this.historyView.render(disk);
                view = this.historyView;
                break;
            case ViewKind.INFO:
                this.infoView.render(disk);
                view = this.infoView;
                break;
            default:
                assertNever(state.view);
        }
        if (view.element.parentElement !== this.paneElement || this.paneElement.children.length !== 1) {
            this.paneElement.replaceChildren(view.element);
        }
    }

    /**
     * Draw the inspector for the current selection.
     */
    private renderInspector(disk: OpenDisk, state: DiskViewState): void {
        this.inspector.render(disk, state, this.selectedRows(disk, state));
    }

    /**
     * Draw the inspector of the disk on show, for a view that changed what it should say.
     */
    private renderCurrentInspector(): void {
        const disk = this.currentDisk();
        if (disk !== undefined) {
            this.renderInspector(disk, this.stateOf(disk));
        }
    }

    /**
     * The selected rows of a disk, in table order, whichever view is showing.
     */
    private selectedRows(disk: OpenDisk, state: DiskViewState): FileRow[] {
        const allRows = this.getRows(disk, state.showSystem, state.showDeleted);
        // The Files view's own rule for which rows show, which is by folder on an MNFS disk.
        const rows = disk.session.fileSystem instanceof Mnfs ?
            listFolder(allRows, resolveFolder(this.getRows(disk, true), state.folder), state.filter, state.showHidden) :
            filterRows(omitHiddenRows(allRows, state.showHidden), state.filter);
        return rows.filter(row => state.selected.has(row.fullName));
    }

    /**
     * The folder that a disk's Files view is in, on an MNFS disk, as it is on the disk now ("" for the top level, and
     * on other disks).
     */
    private currentFolderOf(disk: OpenDisk, state: DiskViewState): string {
        return disk.session.fileSystem instanceof Mnfs ? resolveFolder(this.getRows(disk, true), state.folder) : "";
    }

    // ------------------------------------------------------------------ Facts about a disk, kept until it changes.

    /**
     * The rows of a disk's files, and all its folders if it has directories. Deleted files are scanned for only if
     * they're asked for.
     */
    public getRows(disk: OpenDisk, includeSystem: boolean, includeDeleted = false): FileRow[] {
        let byInclude = this.rowCache.get(disk.id);
        if (byInclude === undefined) {
            byInclude = new Map();
            this.rowCache.set(disk.id, byInclude);
        }

        const key = (includeSystem ? "s" : "") + (includeDeleted ? "d" : "");
        let rows = byInclude.get(key);
        if (rows === undefined) {
            rows = needsPartitionChoice(disk.session) ? [] :
                getFileRows(disk.session, includeSystem, includeDeleted, true);
            byInclude.set(key, rows);
        }
        return rows;
    }

    /**
     * How many user and system files a disk has.
     */
    private countFiles(disk: OpenDisk): {user: number, system: number} {
        // A folder isn't a file.
        const user = this.getRows(disk, false).filter(row => !row.isFolder).length;
        const all = this.getRows(disk, true).filter(row => !row.isFolder).length;
        return {user, system: Math.max(0, all - user)};
    }

    /**
     * A file's color, as the space bar and the map show it.
     */
    public getColor(disk: OpenDisk, fullName: string): string | undefined {
        let entry = this.spaceCache.get(disk.id);
        if (entry === undefined) {
            const use = getSpaceUse(disk.session);
            const colors = new Map<string, string>();
            for (const file of use?.files ?? []) {
                colors.set(file.name.toUpperCase(), file.color);
            }
            entry = {use, colors};
            this.spaceCache.set(disk.id, entry);
        }
        return entry.colors.get(fullName.toUpperCase());
    }

    // ------------------------------------------------------------------ Running actions.

    /**
     * Run an action on a disk and tell the user how it went. A DiskError is shown in the strip and in an alert and
     * changes nothing. Anything else is a bug: it goes to the console and the user is told that something went
     * wrong.
     *
     * @param disk the disk.
     * @param action does the change.
     * @param describe says what it did, in lines for the strip.
     */
    private async run<T>(disk: OpenDisk, action: () => Promise<ActionResult<T>> | ActionResult<T>,
                         describe: (result: T) => string[]): Promise<RunOutcome<T>> {

        this.busy++;
        try {
            const result = await action();
            this.messages.reportDone(disk.id, result.commandLine, describe(result.result));
            return {ok: true, value: result};
        } catch (e) {
            return {ok: false, message: this.reportFailure(disk, e)};
        } finally {
            this.busy--;
            this.recordHistory(disk);
        }
    }

    /**
     * Show an error to the user, and return the message that they were shown.
     */
    private reportFailure(disk: OpenDisk | undefined, e: unknown): string {
        let message: string;
        if (e instanceof DiskError) {
            // The page has no --force.
            message = rewordForPage(e.message);
        } else {
            console.error(e);
            message = "Something went wrong. The browser's console has the details.";
        }
        this.messages.reportError(disk?.id, message);
        return message;
    }

    /**
     * Remember where a disk's history stands.
     */
    private recordHistory(disk: OpenDisk): void {
        const history = disk.session.getHistory();
        this.historyMarks.set(disk.id, {position: history.position, length: history.entries.length});
    }

    /**
     * If a disk's history moved without our running an action, then it was an undo or redo from the keyboard or
     * the buttons: show it in the strip.
     */
    private noticeHistoryMove(disk: OpenDisk): void {
        const before = this.historyMarks.get(disk.id);
        const history = disk.session.getHistory();
        this.recordHistory(disk);
        if (this.busy > 0 || before === undefined || before.length !== history.entries.length) {
            return;
        }

        if (history.position < before.position) {
            const labels = history.entries.slice(history.position, before.position).reverse();
            this.messages.reportDone(disk.id, labels.map(() => "undo").join(" : "), labels.map(label => "Undid " + label));
        } else if (history.position > before.position) {
            const labels = history.entries.slice(before.position, history.position);
            this.messages.reportDone(disk.id, labels.map(() => "redo").join(" : "), labels.map(label => "Redid " + label));
        }
    }

    /**
     * Undo the current disk's latest change.
     */
    private undoCurrent(): void {
        const disk = this.currentDisk();
        if (disk !== undefined) {
            undo(disk.session);
        }
    }

    /**
     * Redo the current disk's latest undone change.
     */
    private redoCurrent(): void {
        const disk = this.currentDisk();
        if (disk !== undefined) {
            redo(disk.session);
        }
    }

    // ------------------------------------------------------------------ Opening and making disks.

    /**
     * Let the user choose disk images to open.
     */
    private async chooseFiles(): Promise<void> {
        if (!supportsFilePicker()) {
            this.openInput.click();
            return;
        }

        try {
            const handles = await pickFiles();
            if (handles.length > 0) {
                this.showOpenResult(await this.withOpenProgress(progress => openFromHandles(handles, progress)));
            }
        } catch (e) {
            this.reportFailure(undefined, e);
        }
    }

    /**
     * Open files that the user gave us.
     */
    private async openInputs(inputs: OpenInput[]): Promise<void> {
        try {
            this.showOpenResult(await this.withOpenProgress(progress => openFiles(inputs, progress)));
        } catch (e) {
            this.reportFailure(undefined, e);
        }
    }

    /**
     * Run the opening of files while a "Opening…" overlay shows, so that the user can see that work is happening.
     * The overlay is painted before the work starts, and its text follows the progress.
     *
     * @param open starts the opening, given the progress callback to pass on.
     */
    private async withOpenProgress(open: (progress: OpenProgress) => Promise<OpenResult>): Promise<OpenResult> {
        const text = el("div", "text", "Opening…");
        const overlay = el("div", "openprogress", el("div", "box", el("div", "spinner"), text));
        document.body.append(overlay);
        this.openCount++;
        try {
            // Let the browser paint the overlay before decoding blocks it.
            await new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
            return await open(message => {
                text.textContent = message;
            });
        } finally {
            this.openCount--;
            overlay.remove();
        }
    }

    /**
     * Show a file in the Files view with the file selected, from a link in the Map view or the sector panel. A
     * system or hidden file is hidden by default, so the switch that lists it is turned on, and the filter is
     * cleared if it would hide the file.
     *
     * @param name the file's name as the disk shows it, such as "DIRPROG/SYS".
     */
    private showFile(name: string): void {
        const disk = this.currentDisk();
        if (disk === undefined) {
            return;
        }

        const state = this.stateOf(disk);
        const wanted = name.toUpperCase();
        const row = this.getRows(disk, true).find(candidate => candidate.fullName.toUpperCase() === wanted ||
            candidate.hostName.toUpperCase() === wanted);
        if (row === undefined) {
            this.messages.toast("Can't find " + name + " in the Files view.");
            return;
        }

        if (row.isSystem) {
            state.showSystem = true;
        } else if (row.isHidden) {
            state.showHidden = true;
        }
        const navigable = disk.session.fileSystem instanceof Mnfs;
        if (navigable) {
            // Go to the folder that holds the file.
            state.folder = row.parentPath;
        }
        const stillShown = navigable ? listFolder([row], state.folder, state.filter, true).includes(row) :
            filterRows([row], state.filter).includes(row);
        if (!stillShown) {
            state.filter = "";
        }
        state.selected.clear();
        state.selected.add(row.fullName);
        state.anchor = row.fullName;
        state.view = ViewKind.FILES;
        this.renderDisk(disk);
    }

    /**
     * Put newly opened disks in the store, and say what became of the files that weren't disks.
     */
    private showOpenResult(result: OpenResult): void {
        for (const disk of result.disks) {
            this.selectFirstPartition(disk);
            this.store.add(disk);
        }
        // Before showing the disk, which throws if it has no partitions, as one that's cut short may not.
        if (result.warnings.length > 0) {
            this.messages.reportError(undefined,
                result.warnings.map(({disk, message}) => disk.name + ": " + message).join(" "));
        }
        if (result.disks.length > 0) {
            this.showDisk(result.disks[0]);
            this.messages.toast("Opened " + countOf(result.disks.length, "disk") + ".");
        }
        if (result.unopened.length > 0) {
            this.handleUnopened(result.disks.length > 0, result.unopened);
        }
    }

    /**
     * Choose the first partition of a hard disk with several, so that one is always chosen and the views have
     * something to show. The partition picker lets the user switch.
     */
    private selectFirstPartition(disk: OpenDisk): void {
        if (!needsPartitionChoice(disk.session)) {
            return;
        }
        try {
            choosePartition(disk.session, 1);
        } catch (e) {
            // The picker stays up, and the user can try the others.
            console.error(e);
        }
    }

    /**
     * Files that aren't disk images are offered for adding to the current disk, if no disk was opened with them
     * and the disk is writable. Otherwise the user is told why they weren't opened.
     */
    private handleUnopened(openedDisks: boolean, unopened: UnopenedFile[]): void {
        const disk = this.currentDisk();
        if (!openedDisks && disk !== undefined && !this.showingStart && disk.session.getReadOnlyReason() === undefined) {
            this.openAddSheet(disk, unopened.map(file => file.file), {
                title: "Add files to " + disk.name,
                subtitle: countOf(unopened.length, "file") + " " + (unopened.length === 1 ? "isn't a disk image" :
                    "aren't disk images") + ", so you can add " + (unopened.length === 1 ? "it" : "them") + " to " +
                    disk.name + ".",
                copyMode: false,
                folder: this.currentFolderOf(disk, this.stateOf(disk)),
            });
            return;
        }

        this.messages.reportError(undefined, unopened.map(file => "Can't open " + file.name + ": " + file.message).join(" "));
    }

    /**
     * Make a new disk from the New Disk panel and open it.
     */
    private async createDisk(choice: NewDiskChoice): Promise<void> {
        try {
            switch (choice.kind) {
                case "trsdos": {
                    const made = await newDisk(choice.request, choice.name);
                    this.store.add(made.disk);
                    const description = made.result.systemCopy === undefined ? "Made a blank data disk." :
                        "Made a copy of the " + made.result.systemCopy.description + ".";
                    this.messages.reportDone(made.disk.id, made.commandLine, [description]);
                    break;
                }
                case "hard": {
                    const made = await newHardDisk(choice.request, choice.name);
                    this.store.add(made.disk);
                    this.messages.reportDone(made.disk.id, made.commandLine, [describeNewHardDisk(made.result)]);
                    break;
                }
                case "mnfs": {
                    const made = newMnfsDisk(choice.request, choice.name);
                    this.store.add(made.disk);
                    this.messages.reportDone(made.disk.id, made.commandLine, ["Made a blank MNFS data disk."]);
                    break;
                }
                default:
                    assertNever(choice);
            }
        } catch (e) {
            this.reportFailure(undefined, e);
        }
    }

    /**
     * Make the sample disk and open it.
     */
    private async trySample(): Promise<void> {
        try {
            const disk = await makeSampleDisk();
            this.store.add(disk);
            this.messages.reportDone(disk.id, undefined, ["Made a sample disk with three BASIC programs."]);
        } catch (e) {
            this.reportFailure(undefined, e);
        }
    }

    /**
     * Let files be dropped anywhere on the page. Disk images open, and other files are offered for adding.
     */
    private installDropHandling(): void {
        const bigDrop = document.getElementById("bigDrop");
        const hasFiles = (event: DragEvent): boolean =>
            event.dataTransfer !== null && Array.from(event.dataTransfer.types).includes("Files");

        document.addEventListener("dragover", event => {
            if (hasFiles(event)) {
                // Without this, the browser would navigate to the file.
                event.preventDefault();
                bigDrop?.classList.add("over");
            }
        });
        document.addEventListener("dragleave", event => {
            if (event.relatedTarget === null) {
                bigDrop?.classList.remove("over");
            }
        });
        document.addEventListener("drop", event => {
            bigDrop?.classList.remove("over");
            if (!hasFiles(event) || event.dataTransfer === null) {
                return;
            }
            event.preventDefault();
            if (this.openCount > 0) {
                // Already opening something; the drop would pile up behind it.
                return;
            }
            // The drop's data is only good until this handler returns, so ask for everything now.
            void getDroppedInputs(event.dataTransfer).then(inputs => this.openInputs(inputs));
        });
    }

    // ------------------------------------------------------------------ Saving.

    /**
     * Save a disk, by writing back or downloading.
     */
    private async save(disk: OpenDisk): Promise<void> {
        try {
            const kind = disk.saveKind;
            const result = await saveDisk(disk);
            this.messages.toast((kind === SaveKind.DOWNLOAD ? "Downloaded " : "Saved ") + result.name + ".");
        } catch (e) {
            this.reportFailure(disk, e);
        }
    }

    /**
     * Ask for a format and save a copy of the disk in it.
     */
    private saveAs(disk: OpenDisk): void {
        openSaveAsSheet(disk, format => void this.saveAsFormat(disk, format));
    }

    /**
     * Save a copy of a disk in a format.
     */
    private async saveAsFormat(disk: OpenDisk, format: Parameters<typeof saveDiskAs>[1]): Promise<void> {
        try {
            const result = await saveDiskAs(disk, format);
            if (result !== undefined) {
                this.messages.toast((result.kind === SaveKind.DOWNLOAD ? "Downloaded " : "Saved ") + result.name + ".");
            }
        } catch (e) {
            this.reportFailure(disk, e);
        }
    }

    /**
     * Set or clear the image's write-protect flag.
     */
    private async setWriteProtect(disk: OpenDisk, writeProtected: boolean): Promise<void> {
        const outcome = await this.run(disk, () => protect(disk.session, writeProtected), changed =>
            [changed ? (writeProtected ? "Write-protected the image." : "Removed the image's write protection.") :
                "The image was already " + (writeProtected ? "write-protected." : "not write-protected.")]);
        if (!outcome.ok && disk.id === this.currentId) {
            // The switch moved, but nothing changed.
            this.renderDisk(disk);
        }
    }

    /**
     * Boot a disk in the emulator, with the other open floppies in drives 1 to 3 in tab order (and the other open
     * hard disks in the hard drives), and wait until the user closes it. The DOS's writes are one change in the history
     * of each disk that it writes to. Does nothing if something else is running, such as another boot that's loading.
     */
    private async bootDisk(disk: OpenDisk): Promise<void> {
        if (this.busy > 0) {
            return;
        }
        const others = this.store.list().filter(other => other !== disk);
        await this.run(disk, () => boot(disk, others), describeBoot);
    }

    /** @inheritDoc */
    public async runProgram(row: FileRow): Promise<void> {
        const disk = this.currentDisk();
        if (disk === undefined) {
            return;
        }

        // This isn't run(), since it equals no command and doesn't change the disk.
        this.busy++;
        try {
            const model = await runProgram(disk, row);
            this.messages.reportDone(disk.id, undefined, [describeRun(row, model)]);
        } catch (e) {
            this.reportFailure(disk, e);
        } finally {
            this.busy--;
        }
    }

    // ------------------------------------------------------------------ The other views' actions.

    /**
     * Light up some granules in the Map, or put the whole map back.
     *
     * @param focus the granules and why, or undefined for the whole map.
     */
    private showMapFocus(focus: {title: string, granules: Set<string>} | undefined): void {
        const disk = this.currentDisk();
        if (disk === undefined) {
            return;
        }

        const state = this.stateOf(disk);
        state.mapFocus = focus;
        if (focus !== undefined) {
            state.view = ViewKind.MAP;
        }
        this.renderDisk(disk);
    }

    /**
     * Choose the partition of a hard disk that the views show.
     */
    private choosePartitionOf(disk: OpenDisk, number: number): void {
        const state = this.stateOf(disk);
        state.selected.clear();
        state.anchor = undefined;
        state.pickedSector = undefined;
        state.mapFocus = undefined;
        void this.run(disk, () => choosePartition(disk.session, number), () => ["Chose partition " + number + "."]);
    }

    /**
     * Repair the current disk.
     *
     * @returns undefined if it worked, and otherwise the error, which the page has shown.
     */
    private async repairCurrent(options: RepairOptions): Promise<string | undefined> {
        const disk = this.currentDisk();
        if (disk === undefined) {
            return "There's no disk.";
        }

        const outcome = await this.run(disk, () => repair(disk.session, options), describeRepair);
        return outcome.ok ? undefined : outcome.message;
    }

    /**
     * Put the current disk back as it was when last saved.
     */
    private async revertCurrent(): Promise<void> {
        const disk = this.currentDisk();
        if (disk !== undefined) {
            await this.run(disk, () => revert(disk.session), reverted =>
                [reverted ? "Put the disk back as it was when last saved." : "The disk is as it was when last saved."]);
        }
    }

    /**
     * Go to a position in the current disk's history.
     *
     * @param position the number of entries to have applied.
     */
    private async goToHistory(position: number): Promise<void> {
        const disk = this.currentDisk();
        if (disk === undefined) {
            return;
        }

        const before = disk.session.getHistory().position;
        await this.run(disk, () => goToHistoryPosition(disk.session, position), result =>
            result.labels.map(entry => (position < before ? "Undid " : "Redid ") + entry));
    }

    /**
     * Change the current disk's label.
     *
     * @returns undefined if it worked, and otherwise the error, which the page has shown.
     */
    private async saveLabel(changes: TrsdosDiskInfoChanges): Promise<string | undefined> {
        const disk = this.currentDisk();
        if (disk === undefined) {
            return "There's no disk.";
        }

        const outcome = await this.run(disk, () => changeLabel(disk.session, changes), info => {
            const sentences: string[] = [];
            if (changes.name !== undefined) {
                sentences.push("Name is now " + info.name + ".");
            }
            if (changes.date !== undefined) {
                sentences.push("Date is now " + info.date + ".");
            }
            if (changes.masterPassword !== undefined) {
                sentences.push(changes.masterPassword.trim() === "" ? "Master password is now blank." :
                    "Master password is changed.");
            }
            if (changes.autoCommand !== undefined) {
                sentences.push(changes.autoCommand === "" ? "AUTO command is removed." : "AUTO command is now " +
                    changes.autoCommand + ".");
            }
            return [sentences.join(" ")];
        });
        return outcome.ok ? undefined : outcome.message;
    }

    /**
     * Show the sheet that formats the current disk.
     */
    private openFormatSheet(): void {
        const disk = this.currentDisk();
        if (disk !== undefined) {
            new FormatSheet({
                disk,
                perform: request => this.performFormat(disk, request),
                performMnfs: request => this.performFormatMnfs(disk, request),
            }).open();
        }
    }

    /**
     * Format a disk from the sheet.
     *
     * @returns undefined on success, and otherwise the error for the sheet to show.
     */
    private async performFormat(disk: OpenDisk, request: FormatFloppyRequest): Promise<string | undefined> {
        const outcome = await this.run(disk, () => format(disk.session, request), () =>
            ["Formatted the disk as a blank data disk."]);
        return outcome.ok ? undefined : outcome.message;
    }

    /**
     * Format a disk as an MNFS one from the sheet.
     *
     * @returns undefined on success, and otherwise the error for the sheet to show.
     */
    private async performFormatMnfs(disk: OpenDisk, request: FormatMnfsRequest): Promise<string | undefined> {
        const outcome = await this.run(disk, () => formatMnfs(disk.session, request), () =>
            ["Formatted the disk as a blank MNFS data disk."]);
        return outcome.ok ? undefined : outcome.message;
    }

    /**
     * Show the sheet that trims the current disk.
     */
    private openTrimSheet(): void {
        const disk = this.currentDisk();
        if (disk !== undefined) {
            new TrimSheet({disk, perform: request => this.performTrim(disk, request)}).open();
        }
    }

    /**
     * Trim a disk from the sheet.
     *
     * @returns undefined on success, and otherwise the error for the sheet to show.
     */
    private async performTrim(disk: OpenDisk, request: TrimRequest): Promise<string | undefined> {
        const outcome = await this.run(disk, () => trim(disk.session, request), describeTrim);
        return outcome.ok ? undefined : outcome.message;
    }

    // ------------------------------------------------------------------ FilesViewHost.

    /** @inheritDoc */
    public otherDiskCount(): number {
        return Math.max(0, this.store.list().length - 1);
    }

    /** @inheritDoc */
    public selectionChanged(): void {
        const disk = this.currentDisk();
        if (disk !== undefined) {
            this.renderInspector(disk, this.stateOf(disk));
        }
    }

    /** @inheritDoc */
    public chooseFilesToAdd(): void {
        this.addInput.click();
    }

    /** @inheritDoc */
    public addDroppedFiles(files: File[]): void {
        const disk = this.currentDisk();
        if (disk === undefined || files.length === 0) {
            return;
        }

        const reason = disk.session.getReadOnlyReason();
        if (reason !== undefined) {
            this.messages.reportError(disk.id, "Can't add files: " + reason);
            return;
        }
        this.openAddSheet(disk, files, {
            title: "Add files to " + disk.name,
            subtitle: "Here's what will happen to each file. This can be undone.",
            copyMode: false,
            folder: this.currentFolderOf(disk, this.stateOf(disk)),
        });
    }

    /**
     * Show the Add sheet for a disk.
     *
     * @param disk the disk to add to.
     * @param files the host files.
     * @param texts the sheet's words, and whether it's a copy from another disk.
     * @param afterAdd called with the result after a successful add.
     */
    private openAddSheet(disk: OpenDisk, files: File[],
                         texts: {title: string, subtitle: string, copyMode: boolean, folder?: string},
                         afterAdd?: (result: AddFilesResult) => void): void {

        const sheet = new AddSheet({
            disk,
            files,
            title: texts.title,
            subtitle: texts.subtitle,
            copyMode: texts.copyMode,
            folder: texts.folder ?? "",
            perform: (plan, options) => this.performAdd(disk, plan, options, afterAdd),
        });
        sheet.open();
    }

    /**
     * Do an add from the sheet.
     *
     * @returns undefined on success, and otherwise the error for the sheet to show.
     */
    private async performAdd(disk: OpenDisk, plan: AddPlanItem[], options: AddActionOptions,
                             afterAdd: ((result: AddFilesResult) => void) | undefined): Promise<string | undefined> {

        const outcome = await this.run(disk, () => addPlanned(disk.session, plan, options), describeAdd);
        if (!outcome.ok) {
            return outcome.message;
        }

        // Select what was added, and show it.
        const state = this.stateOf(disk);
        state.view = ViewKind.FILES;
        state.selected = new Set(outcome.value.result.files.map(file => file.name));
        state.anchor = undefined;
        state.renaming = undefined;
        if (disk.id === this.currentId && !this.showingStart) {
            this.renderDisk(disk);
        }
        afterAdd?.(outcome.value.result);
        return undefined;
    }

    /** @inheritDoc */
    public async extract(rows: FileRow[]): Promise<void> {
        const disk = this.currentDisk();
        if (disk === undefined || rows.length === 0) {
            return;
        }

        const state = this.stateOf(disk);
        const {options, expanded} = this.planExtract(disk, state, rows);
        try {
            let result: ExtractResult;
            let line: string;
            if (expanded.length === 1 && !expanded[0].isFolder) {
                result = downloadFile(expanded[0], options);
                line = "Downloaded " + result.written[0] + ".";
            } else {
                const zipName = zipNameForDisk(disk.name);
                result = await downloadZip(expanded, zipName, options);
                line = "Downloaded " + zipName + " with " + describeRowCounts(expanded) + ".";
            }
            this.messages.reportDone(disk.id, result.commandLine, [line]);
        } catch (e) {
            this.reportFailure(disk, e);
        }
    }

    /**
     * What extracting some selected rows needs: the naming options, and the rows to write, which on an MNFS disk
     * include what's below each selected folder. Names are whole paths, as trs80-tool's extract names them (see Extracting.ts).
     *
     * @param disk the disk.
     * @param state its view state.
     * @param rows the selected rows.
     */
    private planExtract(disk: OpenDisk, state: DiskViewState, rows: FileRow[]):
        {options: ExtractOptions, expanded: FileRow[]} {

        const options: ExtractOptions = {
            lowercase: state.extractLowercase,
            markDamaged: state.extractMarkDamaged,
            selected: rows,
        };
        return {options, expanded: this.rowsToExtract(disk, rows)};
    }

    /** @inheritDoc */
    public rowsToExtract(disk: OpenDisk, rows: FileRow[]): FileRow[] {
        // A folder brings what's in it, but not system files, which a wildcard never selects.
        return disk.session.fileSystem instanceof Mnfs ? expandFolderRows(this.getRows(disk, false), rows) : rows;
    }

    /** @inheritDoc */
    public canExtractToFolder(): boolean {
        return "showDirectoryPicker" in window;
    }

    /** @inheritDoc */
    public async extractToFolder(rows: FileRow[]): Promise<void> {
        const disk = this.currentDisk();
        if (disk === undefined || rows.length === 0) {
            return;
        }

        const state = this.stateOf(disk);
        const {options, expanded} = this.planExtract(disk, state, rows);
        try {
            const picker = (window as unknown as {
                showDirectoryPicker(options: {mode: "readwrite"}): Promise<FileSystemDirectoryHandle>,
            }).showDirectoryPicker;
            let folder: FileSystemDirectoryHandle;
            try {
                folder = await picker.call(window, {mode: "readwrite"});
            } catch (e: any) {
                if (e?.name === "AbortError") {
                    return;
                }
                throw e;
            }

            const result = await extractToFolder(folder, expanded, options);
            const lines = ["Wrote " + describePathCounts(result.written) + " to " + folder.name + "."];
            for (const skipped of result.skipped) {
                lines.push("Skipped " + skipped.path + ": " + skipped.reason + ".");
            }
            this.messages.reportDone(disk.id, result.commandLine, lines);
        } catch (e) {
            this.reportFailure(disk, e);
        }
    }

    /** @inheritDoc */
    public async rename(row: FileRow, newName: string): Promise<string | undefined> {
        const disk = this.currentDisk();
        if (disk === undefined) {
            return "There's no disk.";
        }

        const outcome = await this.run(disk, () => rename(disk.session, row.fullName, newName),
            result => ["Renamed " + result.oldName + " to " + result.newName + "."]);
        return outcome.ok ? undefined : outcome.message;
    }

    /** @inheritDoc */
    public attributes(rows: FileRow[]): void {
        const disk = this.currentDisk();
        const fileSystem = disk?.session.fileSystem;
        // An MNFS disk's sheet has no TRSDOS file system, and only a TRSDOS-family or MNFS disk has attributes here.
        const isMnfs = fileSystem instanceof Mnfs;
        if (disk === undefined || !(fileSystem instanceof Trsdos || isMnfs) || rows.some(row => row.isFolder)) {
            return;
        }

        const names = rows.map(row => row.fullName);
        const sheet = new AttributesSheet({
            rows,
            trsdos: fileSystem instanceof Trsdos ? fileSystem : undefined,
            apply: async (request: AttributeRequest) => {
                const outcome = await this.run(disk, () => attrib(disk.session, names, request), result =>
                    ["Changed " + result.files.join(", ") + ": " + describeChanges(result.changes, result.protectionNames) + "."]);
                return outcome.ok ? undefined : outcome.message;
            },
        });
        sheet.open();
    }

    /** @inheritDoc */
    public newFolder(): void {
        const disk = this.currentDisk();
        if (disk === undefined) {
            return;
        }

        const state = this.stateOf(disk);
        const folder = this.currentFolderOf(disk, state);
        openNewFolderSheet(disk.name, folder, name => {
            // The name is relative to the folder that the view is in.
            const path = folderPrefix(folder) + name.replace(/^\/+/, "");
            void this.run(disk, () => makeFolders(disk.session, [path]),
                made => made.map(name => "Made folder " + name + ".")).then(outcome => {
                    if (outcome.ok && outcome.value.result.length > 0) {
                        // Select the new folder, if it's showing.
                        state.selected = new Set([outcome.value.result[0] + "/"]);
                        state.anchor = undefined;
                        this.renderDisk(disk);
                    }
                });
        });
    }

    /** @inheritDoc */
    public move(rows: FileRow[], folder: string): void {
        const disk = this.currentDisk();
        const moving = rowsToMove(rows, folder);
        if (disk === undefined || moving.length === 0) {
            return;
        }

        void this.run(disk, () => moveItems(disk.session, moving.map(row => row.fullName), folder),
            moved => moved.map(item => "Moved " + item.oldName + " to " + item.newName + "."));
    }

    /** @inheritDoc */
    public remove(rows: FileRow[]): void {
        const disk = this.currentDisk();
        if (disk === undefined || rows.length === 0) {
            return;
        }

        if (rows.some(row => row.deleted !== undefined)) {
            // Deleted files are already gone; the buttons offer Undelete for them instead.
            this.messages.toast("Deleted files can't be deleted again.");
            return;
        }

        // It doesn't ask first, since undo brings the files back.
        void this.removeRows(disk, rows);
    }

    /**
     * Delete the files and remove the folders among some rows, which are empty or have only what's selected in them.
     * The files go first, as one undoable step, and
     * then the folders, as another, so that if the files can't be deleted the folders are left alone.
     *
     * @param disk the disk.
     * @param rows the live rows, files and folders.
     */
    private async removeRows(disk: OpenDisk, rows: FileRow[]): Promise<void> {
        const fileNames = rows.filter(row => !row.isFolder).map(row => row.fullName);
        // Deepest first, so that a folder is empty by the time it's removed.
        const folderNames = rows.filter(row => row.isFolder).map(row => row.fullName)
            .sort((a, b) => b.length - a.length);
        if (fileNames.length > 0) {
            const outcome = await this.run(disk, () => kill(disk.session, fileNames),
                removed => removed.map(name => "Removed " + name + "."));
            if (!outcome.ok) {
                return;
            }
        }
        if (folderNames.length > 0) {
            await this.run(disk, () => removeFolders(disk.session, folderNames),
                removed => removed.map(name => "Removed folder " + name + "."));
        }
    }

    /** @inheritDoc */
    public unkill(rows: FileRow[]): void {
        const disk = this.currentDisk();
        if (disk === undefined || rows.length === 0) {
            return;
        }

        const patterns: string[] = [];
        for (const row of rows) {
            if (row.deleted === undefined) {
                this.messages.toast("Live and deleted files can't be changed together.");
                return;
            }
            patterns.push(row.deleted.unkillPattern);
        }

        void this.run(disk, () => unkill(disk.session, patterns), result => [
            ... result.restored.map(name => "Restored " + name + "."),
            ... result.skipped.map(skipped => "Skipped " + skipped.name + ": " + skipped.reason + "."),
        ]).then(outcome => {
            if (outcome.ok) {
                // The restored files are live rows now, so the selection follows them.
                const state = this.stateOf(disk);
                state.selected = new Set(outcome.value.result.restored);
                state.anchor = outcome.value.result.restored[0];
                this.renderDisk(disk);
            }
        });
    }

    /** @inheritDoc */
    public copyTo(rows: FileRow[]): void {
        const source = this.currentDisk();
        if (source === undefined) {
            return;
        }

        const targets = this.store.list().filter(disk => disk !== source);
        openCopySheet(rows.length, targets, target => this.copyFiles(rows, source, target));
    }

    /**
     * Show the Add sheet on the target disk, for files read from the source.
     */
    private copyFiles(rows: FileRow[], source: OpenDisk, target: OpenDisk): void {
        const files = rows.map(row => new File([row.bytes as BlobPart], row.hostName.substring(row.hostName.lastIndexOf("/") + 1),
            {lastModified: row.date?.getTime() ?? 0}));
        this.openAddSheet(target, files, {
            title: "Copy " + countOf(rows.length, "file") + " to " + target.name,
            subtitle: "From " + source.name + ". Here's what will happen to each file. This can be undone.",
            copyMode: true,
        }, () => this.messages.toast("Copied " + countOf(rows.length, "file") + " to " + target.name + "."));
    }

    /** @inheritDoc */
    public openFullScreen(row: FileRow): void {
        const disk = this.currentDisk();
        if (disk === undefined) {
            return;
        }

        const state = this.stateOf(disk);
        const body = el("div", "fullscreen-body");
        const close = (): void => {
            document.removeEventListener("keydown", onKey, true);
            overlay.remove();
            this.renderInspector(disk, state);
        };
        const onKey = (event: KeyboardEvent): void => {
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                close();
            }
        };
        const overlay = el("div", "fullscreen",
            el("div", "fullscreen-head", el("h2", "mono", row.fullName), el("span", "sub", describeRow(row)),
                el("span", "grow"), makeButton("Close (Esc)", close)),
            body);
        overlay.setAttribute("role", "dialog");
        overlay.setAttribute("aria-label", "Preview of " + row.fullName);
        document.body.append(overlay);
        document.addEventListener("keydown", onKey, true);
        renderPreviewPanel(body, row, {state});
    }
}
