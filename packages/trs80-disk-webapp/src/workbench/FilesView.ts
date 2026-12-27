import {Mnfs, MnfsEntry, TrsdosProtectionLevel} from "trs80-base";
import {
    fileKindToString, type FileRow, filterRows, hasDeletedFileSupport, omitHiddenRows, splitHostName,
} from "../core/FileRows.js";
import {
    folderLeftFull, folderParts, folderPathOf, folderPrefix, listFolder, moveProblem, parentFolder, relativeName,
    resolveFolder,
} from "../core/Folders.js";
import type {OpenDisk} from "../core/OpenDisk.js";
import {countOf, el, formatNumber, makeButton, makeCheckbox, makeSwitch} from "../core/Dom.js";
import {runBlocker} from "../core/Running.js";
import {canDragFilesOut, putFilesOnDrag, zipNameForDisk} from "../core/Extracting.js";
import {lightFiles, ownerKey} from "./Highlight.js";
import type {DiskViewState} from "./ViewState.js";

/**
 * What the Files view asks of the page when the user does something that needs more than the view itself.
 */
export interface FilesViewHost {
    /** The rows of the disk, with system files and deleted files if asked. */
    getRows(disk: OpenDisk, includeSystem: boolean, includeDeleted?: boolean): FileRow[];
    /**
     * The rows that extracting or dragging out some selected rows writes: on an MNFS disk, each selected folder is
     * followed by what's in it, but not system files. On other disks, the rows themselves.
     */
    rowsToExtract(disk: OpenDisk, rows: FileRow[]): FileRow[];
    /** The color of a file's swatch, or undefined for none. */
    getColor(disk: OpenDisk, fullName: string): string | undefined;
    /** How many other disks are open, which decides whether "Copy To…" is available. */
    otherDiskCount(): number;
    /** The selection changed: the inspector should redraw. */
    selectionChanged(): void;
    /** Open the file's preview full screen. */
    openFullScreen(row: FileRow): void;
    /** Run a program in the emulator, without booting the disk. */
    runProgram(row: FileRow): void;
    /** Choose host files to add. */
    chooseFilesToAdd(): void;
    /** Add these host files, which were dropped on the list. */
    addDroppedFiles(files: File[]): void;
    /** Download the files, or a ZIP of several. */
    extract(rows: FileRow[]): void;
    /** Write the files into a folder that the user picks (Chromium only). */
    extractToFolder(rows: FileRow[]): void;
    /** Whether the browser can write into a chosen folder. */
    canExtractToFolder(): boolean;
    /**
     * Rename a file.
     *
     * @returns undefined if it worked, and otherwise the error, which the page has shown.
     */
    rename(row: FileRow, newName: string): Promise<string | undefined>;
    /** Show the attributes sheet for the files. */
    attributes(rows: FileRow[]): void;
    /** Ask for a name and make a folder, on a disk that has folders. */
    newFolder(): void;
    /** Delete the files, and remove the empty folders. */
    remove(rows: FileRow[]): void;
    /** Restore the deleted files, which are all deleted rows. */
    unkill(rows: FileRow[]): void;
    /** Show the sheet that copies the files to another disk. */
    copyTo(rows: FileRow[]): void;
    /** Move files and folders of an MNFS disk into a folder ("" for the top level), as one change. */
    move(rows: FileRow[], folder: string): void;
}

/**
 * The type of drag data that marks a drag of rows within the page, which is for moving them into a folder.
 * The rows themselves are kept by the view, since the browser doesn't let a drop target read data until the drop.
 */
const ROW_DRAG_TYPE = "application/x-trs80-disk-rows";

/**
 * How long a click on the name of the only selected file waits before it starts a rename, so that a double
 * click can open the preview instead.
 */
const RENAME_CLICK_DELAY_MS = 450;

/**
 * One button of the action bar, with the span around it that carries its tooltip when it's disabled.
 */
interface ActionButton {
    button: HTMLButtonElement;
    wrapper: HTMLElement;
}

/**
 * The Files view: the action bar, the filter, the table of files with its selection, inline rename, and
 * dropping host files to add them. It draws itself once and then updates in place, so that typing in the filter
 * isn't interrupted by a redraw. The page calls {@link render} when the disk changes.
 */
export class FilesView {
    /** The view's root element, which the page puts in its main pane. */
    public readonly element = el("div", "filesview");

    private readonly host: FilesViewHost;
    private disk: OpenDisk | undefined = undefined;
    private state: DiskViewState | undefined = undefined;
    private visibleRows: FileRow[] = [];
    /** Whether the ".." row is the one that the keyboard is on, which is not a selection. */
    private upSelected = false;
    /** The rows being dragged within the page, or undefined if there's no such drag. */
    private dragRows: FileRow[] | undefined = undefined;

    private readonly buttons = new Map<string, ActionButton>();
    private readonly filterInput = el("input");
    private readonly systemSwitch: {element: HTMLLabelElement, input: HTMLInputElement};
    private readonly hiddenSwitch: {element: HTMLLabelElement, input: HTMLInputElement};
    private readonly deletedSwitch: {element: HTMLLabelElement, input: HTMLInputElement};
    private readonly lowercaseBox: {element: HTMLLabelElement, input: HTMLInputElement};
    private readonly markDamagedBox: {element: HTMLLabelElement, input: HTMLInputElement};
    private readonly pathBar = el("div", "pathbar");
    private readonly hint = el("div", "hint");
    private readonly tableWrap = el("div", "tablewrap");
    private readonly tbody = el("tbody");
    /** Whether the table is being redrawn, so that a box that's removed doesn't cancel the rename. */
    private redrawing = false;
    private renameTimer: ReturnType<typeof setTimeout> | undefined = undefined;
    /** The row that the keyboard moved to last, which shift-arrow extends from the anchor to. */
    private cursor: string | undefined = undefined;

    /**
     * Build the view's parts.
     *
     * @param host the page.
     */
    constructor(host: FilesViewHost) {
        this.host = host;

        const bar = el("div", "actionbar");
        const add = (id: string, label: string, onClick: () => void, className = ""): void => {
            const button = makeButton(label, onClick, className);
            const wrapper = el("span", "", button);
            this.buttons.set(id, {button, wrapper});
            bar.append(wrapper);
        };
        const separator = (): void => {
            bar.append(el("span", "sep"));
        };
        add("add", "＋ Add Files", () => host.chooseFilesToAdd(), "primary");
        add("extract", "Extract", () => this.withSelection(rows => host.extract(rows)));
        if (host.canExtractToFolder()) {
            add("folder", "Extract to Folder…", () => this.withSelection(rows => host.extractToFolder(rows)));
        }
        add("view", "View", () => this.withSelection(rows => this.openRow(rows[0])));
        add("run", "Run", () => this.withSelection(rows => host.runProgram(rows[0])));
        separator();
        add("rename", "Rename", () => this.withSelection(rows => this.startRename(rows[0])));
        add("attributes", "Attributes", () => this.withSelection(rows => host.attributes(rows)));
        add("newfolder", "New Folder…", () => host.newFolder());
        add("delete", "Delete", () => this.withSelection(rows => this.deleteOrUndelete(rows)), "danger");
        separator();
        add("copy", "Copy To…", () => this.withSelection(rows => host.copyTo(rows)));
        bar.append(el("span", "grow"));

        this.filterInput.type = "search";
        this.filterInput.placeholder = "Filter: *.BAS";
        this.filterInput.setAttribute("aria-label", "Filter files by name");
        this.filterInput.addEventListener("input", () => {
            if (this.state !== undefined) {
                this.state.filter = this.filterInput.value;
                this.renderTable();
                this.host.selectionChanged();
            }
        });
        this.systemSwitch = makeSwitch("Show system files", false, checked => {
            if (this.state !== undefined && this.disk !== undefined) {
                this.state.showSystem = checked;
                this.render(this.disk, this.state);
                this.host.selectionChanged();
            }
        }, "Also list system files");
        this.hiddenSwitch = makeSwitch("Show hidden files", false, checked => {
            if (this.state !== undefined && this.disk !== undefined) {
                this.state.showHidden = checked;
                this.render(this.disk, this.state);
                this.host.selectionChanged();
            }
        }, "Also list files with the invisible attribute");
        this.deletedSwitch = makeSwitch("Show deleted files", false, checked => {
            if (this.state !== undefined && this.disk !== undefined) {
                this.state.showDeleted = checked;
                this.render(this.disk, this.state);
                this.host.selectionChanged();
            }
        }, "Also list deleted files, with whether their data is still there");
        bar.append(this.filterInput, this.systemSwitch.element, this.hiddenSwitch.element, this.deletedSwitch.element);

        const table = el("table", "files", el("thead", "", el("tr", "",
            el("th", "", "Name"), el("th", "", "Ext"), el("th", "num", "Size"), el("th", "", "Date"),
            el("th", "", "Attributes"), el("th", "", "Kind"))), this.tbody);
        this.tableWrap.append(table);
        this.tableWrap.tabIndex = 0;
        this.tableWrap.addEventListener("keydown", event => this.onKeyDown(event));
        this.tableWrap.addEventListener("dragover", event => this.onDragOver(event));
        this.tableWrap.addEventListener("dragleave", () => this.element.classList.remove("dropping"));
        this.tableWrap.addEventListener("drop", event => this.onDrop(event));

        this.lowercaseBox = makeCheckbox("lowercase names", false, checked => {
            if (this.state !== undefined) {
                this.state.extractLowercase = checked;
            }
        });
        this.markDamagedBox = makeCheckbox("mark damaged files", false, checked => {
            if (this.state !== undefined) {
                this.state.extractMarkDamaged = checked;
            }
        });
        const extractOptions = el("div", "hint extractopts", "When extracting: ", this.lowercaseBox.element, " ",
            this.markDamagedBox.element);
        this.element.append(bar, this.pathBar, this.tableWrap, this.hint, extractOptions);
    }

    /**
     * Open a row: a file's preview full screen, or a folder, which the view goes into.
     */
    private openRow(row: FileRow): void {
        if (row.isFolder) {
            this.goToFolder(folderPathOf(row));
        } else {
            this.host.openFullScreen(row);
        }
    }

    /**
     * Whether the disk is an MNFS one, whose folders can be opened and moved into.
     */
    private isNavigable(): boolean {
        return this.disk?.session.fileSystem instanceof Mnfs;
    }

    /**
     * Go into a folder. The selection and the filter are cleared, since they're about the folder that was left.
     *
     * @param folder the folder's path, or "" for the top level.
     */
    private goToFolder(folder: string): void {
        const state = this.state;
        if (state === undefined) {
            return;
        }

        this.cancelRenameTimer();
        state.folder = folder;
        state.selected.clear();
        state.anchor = undefined;
        state.renaming = undefined;
        state.filter = "";
        this.filterInput.value = "";
        this.cursor = undefined;
        this.upSelected = false;
        this.renderTable();
        this.host.selectionChanged();
        this.tableWrap.focus();
    }

    /**
     * Go up to the folder that holds the current one, if it isn't the top level.
     */
    private goUp(): void {
        const state = this.state;
        if (state !== undefined && state.folder !== "") {
            this.goToFolder(parentFolder(state.folder));
        }
    }

    /**
     * Run a function on the selected rows, if there are any.
     */
    private withSelection(run: (rows: FileRow[]) => void): void {
        const rows = this.selectedRows();
        if (rows.length > 0) {
            run(rows);
        }
    }

    /**
     * The selected rows that are showing, in table order.
     */
    public selectedRows(): FileRow[] {
        const state = this.state;
        if (state === undefined) {
            return [];
        }
        return this.visibleRows.filter(row => state.selected.has(row.fullName));
    }

    /**
     * Show a disk's files. Call it when the disk or its view state changes. The selection is cut down to the
     * files that are showing.
     *
     * @param disk the disk.
     * @param state its view state.
     */
    public render(disk: OpenDisk, state: DiskViewState): void {
        if (this.disk !== disk) {
            this.cancelRenameTimer();
            // These belong to the view, not to a disk.
            this.upSelected = false;
            this.cursor = undefined;
        }
        this.disk = disk;
        this.state = state;
        this.filterInput.value = state.filter;
        this.systemSwitch.input.checked = state.showSystem;
        this.hiddenSwitch.input.checked = state.showHidden;
        this.deletedSwitch.input.checked = state.showDeleted;
        // The switch is offered only where deleted files can be found.
        this.deletedSwitch.element.style.display = hasDeletedFileSupport(disk.session) ? "" : "none";
        this.lowercaseBox.input.checked = state.extractLowercase;
        this.markDamagedBox.input.checked = state.extractMarkDamaged;
        this.renderTable();
    }

    /**
     * Redraw the table and the buttons from the disk's rows and the filter.
     */
    private renderTable(): void {
        const disk = this.disk;
        const state = this.state;
        if (disk === undefined || state === undefined) {
            return;
        }

        const hadFocus = this.tableWrap.contains(document.activeElement) && document.activeElement !== this.tableWrap &&
            !(document.activeElement instanceof HTMLInputElement);
        const allRows = this.host.getRows(disk, state.showSystem, state.showDeleted);
        const navigable = this.isNavigable();
        if (navigable) {
            // The folder may be gone (after an undo, say), in which case the nearest one that's left shows.
            state.folder = resolveFolder(this.host.getRows(disk, true), state.folder);
            this.visibleRows = listFolder(allRows, state.folder, state.filter, state.showHidden);
        } else {
            this.visibleRows = filterRows(omitHiddenRows(allRows, state.showHidden), state.filter);
        }
        this.renderPathBar(navigable);
        this.hint.textContent = (canDragFilesOut() ? "Drag files to and from your computer." :
            "Drop files from your computer here to add them.") +
            (navigable ? " Drag rows onto a folder to move them." : "");

        // Keep only the selected files that are still showing.
        const names = new Set(this.visibleRows.map(row => row.fullName));
        for (const name of [...state.selected]) {
            if (!names.has(name)) {
                state.selected.delete(name);
            }
        }
        if (state.anchor !== undefined && !names.has(state.anchor)) {
            state.anchor = undefined;
        }
        if (state.renaming !== undefined && !names.has(state.renaming)) {
            state.renaming = undefined;
        }

        // The ".." row goes first, in every folder but the top one.
        const upRows = navigable && state.folder !== "" ? [this.makeUpRow(state)] : [];
        if (upRows.length === 0) {
            this.upSelected = false;
        }

        this.redrawing = true;
        lightFiles(undefined);
        if (this.visibleRows.length === 0) {
            const message = state.filter === "" ? "No files." : "No files match.";
            this.tbody.replaceChildren(...upRows,
                el("tr", "", Object.assign(el("td", "kind empty", message), {colSpan: 6})));
        } else {
            this.tbody.replaceChildren(...upRows, ...this.visibleRows.map(row => this.makeRow(disk, state, row)));
        }
        this.redrawing = false;
        this.updateButtons();
        if (hadFocus) {
            this.tableWrap.focus();
        }
        if (state.renaming !== undefined) {
            const input = this.tbody.querySelector("input.rename") as HTMLInputElement | null;
            input?.focus();
            input?.select();
        }
    }

    /**
     * Make one row of the table.
     */
    private makeRow(disk: OpenDisk, state: DiskViewState, row: FileRow): HTMLElement {
        const renaming = state.renaming === row.fullName;
        const nameCell = el("td", "name");
        if (row.deleted !== undefined) {
            // A deleted file owns no space, so its swatch is the free space's color, which keeps the names aligned.
            nameCell.append(el("span", "swatch free"));
        } else {
            const color = this.host.getColor(disk, row.fullName);
            if (color !== undefined) {
                const swatch = el("span", "swatch");
                swatch.style.background = color;
                nameCell.append(swatch);
            }
        }
        // On an MNFS disk a row shows its name relative to the folder, which is just the last part unless a filter
        // is finding files below it. Elsewhere a row shows its whole name.
        const navigable = this.isNavigable();
        const shown = navigable ? (row.isFolder ? {name: relativeName(row, state.folder), extension: ""} :
            splitHostName(relativeName(row, state.folder))) : row;
        if (renaming) {
            nameCell.append(this.makeRenameInput(row));
        } else {
            nameCell.append(shown.name);
        }

        const pills = el("td");
        // An entry whose first byte was zeroed has lost its attributes, so a deleted one isn't believed.
        const attributes = row.deleted?.file.attributesUnknown === true ? undefined : row.attributes;
        if (row.deleted !== undefined) {
            pills.append(this.pill("DEL", row.deleted.extractable ? "" : "bad", row.deleted.description));
        }
        if (row.isSystem) {
            pills.append(this.pill("SYS", "", "System file"));
        }
        if (row.isHidden) {
            pills.append(this.pill("INV", "", "Invisible"));
        }
        if (attributes !== undefined && attributes.protectionLevel !== TrsdosProtectionLevel.FULL) {
            pills.append(this.pill(attributes.protection, "prot", "Protection level"));
        }
        if (attributes?.hasPasswords === true) {
            pills.append(this.pill("PW", "", "Has a password"));
        }
        if (row.damage !== undefined) {
            pills.append(this.pill("BAD", "bad", row.damage.toString()));
        }

        const tr = el("tr", (state.selected.has(row.fullName) ? "sel" : "") + (row.isHidden || row.deleted !== undefined ? " dim" : ""),
            nameCell, el("td", "mono", renaming ? "" : shown.extension),
            el("td", "num", row.isFolder ? (row.folderContents === undefined ? "" :
                row.folderContents.items === 0 ? "Empty" : countOf(row.folderContents.items, "item")) :
                formatNumber(row.size)),
            el("td", "", row.dateText), pills, el("td", "kind", fileKindToString(row.kind)));
        tr.dataset.name = row.fullName;
        tr.dataset.fo = ownerKey(row.fullName);
        // Dragging the row out of the page saves the file (or the selected files, as a ZIP) where it's dropped.
        tr.draggable = !renaming;
        tr.addEventListener("dragstart", event => this.onRowDragStart(event, row));
        // Light up the file's part of the space bar.
        tr.addEventListener("mouseenter", () => lightFiles([row.fullName]));
        tr.addEventListener("mouseleave", () => lightFiles(undefined));
        tr.addEventListener("click", event => this.onRowClick(event, row, nameCell));
        tr.addEventListener("dblclick", () => {
            this.cancelRenameTimer();
            this.openRow(row);
        });
        tr.addEventListener("dragend", () => this.endRowDrag());
        if (row.isFolder && navigable) {
            this.makeDropTarget(tr, () => folderPathOf(row));
        }
        return tr;
    }

    /**
     * Make the ".." row, which goes up a folder when it's opened and takes rows dropped on it.
     */
    private makeUpRow(state: DiskViewState): HTMLElement {
        const tr = el("tr", "uprow" + (this.upSelected ? " sel" : ""),
            el("td", "name", ".."), el("td"), el("td"), el("td"), el("td"), el("td", "kind", "Up one folder"));
        tr.dataset.up = "1";
        tr.addEventListener("click", () => {
            state.selected.clear();
            state.anchor = undefined;
            this.cursor = undefined;
            this.upSelected = true;
            this.selectionUpdated();
            this.tableWrap.focus();
        });
        tr.addEventListener("dblclick", () => this.goUp());
        this.makeDropTarget(tr, () => parentFolder(state.folder));
        return tr;
    }

    /**
     * Let rows that are dragged within the page be dropped on an element, which moves them into a folder. The element
     * is lit while the rows can go there.
     *
     * @param target the element: a row or a part of the path bar.
     * @param getFolder gives the folder it stands for ("" for the top level), when the drag is over it.
     */
    private makeDropTarget(target: HTMLElement, getFolder: () => string): void {
        target.addEventListener("dragover", event => {
            const rows = this.draggedRowsFor(event, getFolder());
            if (rows !== undefined) {
                event.preventDefault();
                event.stopPropagation();
                event.dataTransfer!.dropEffect = "move";
                target.classList.add("droptarget");
            }
        });
        target.addEventListener("dragleave", event => {
            if (!(event.relatedTarget instanceof Node) || !target.contains(event.relatedTarget)) {
                target.classList.remove("droptarget");
            }
        });
        target.addEventListener("drop", event => {
            target.classList.remove("droptarget");
            const folder = getFolder();
            const rows = this.draggedRowsFor(event, folder);
            if (rows !== undefined) {
                event.preventDefault();
                event.stopPropagation();
                this.dragRows = undefined;
                this.host.move(rows, folder);
            }
        });
    }

    /**
     * The rows of an in-page drag that can be dropped into a folder, or undefined if this isn't such a drag, the
     * disk can't be changed, or the rows can't go there (see moveProblem()).
     *
     * @param event the drag event.
     * @param folder the folder that they would go into.
     */
    private draggedRowsFor(event: DragEvent, folder: string): FileRow[] | undefined {
        const rows = this.dragRows;
        if (rows === undefined || !this.isRowDrag(event) || !this.canChange() || moveProblem(rows, folder) !== undefined) {
            return undefined;
        }
        return rows;
    }

    /**
     * Whether a drag is of this view's own rows.
     */
    private isRowDrag(event: DragEvent): boolean {
        return event.dataTransfer !== null && Array.from(event.dataTransfer.types).includes(ROW_DRAG_TYPE);
    }

    /**
     * A drag of rows is over, whether it was dropped or not: forget the rows and put out the lit drop targets.
     */
    private endRowDrag(): void {
        this.dragRows = undefined;
        for (const lit of Array.from(this.element.querySelectorAll(".droptarget"))) {
            lit.classList.remove("droptarget");
        }
    }

    /**
     * Draw the bar that shows the current folder as parts that can be clicked to go there, and that take rows
     * dropped on them. It's hidden when the disk has no folders to open.
     *
     * @param navigable whether the disk has folders to open.
     */
    private renderPathBar(navigable: boolean): void {
        const state = this.state;
        this.pathBar.hidden = !navigable || state === undefined;
        if (!navigable || state === undefined) {
            return;
        }

        const parts: HTMLElement[] = [];
        const addPart = (label: string, folder: string, title: string): void => {
            const current = folder === state.folder;
            const part = el("button", "part" + (current ? " current" : ""), label);
            part.type = "button";
            part.title = title;
            part.addEventListener("click", () => {
                if (!current) {
                    this.goToFolder(folder);
                }
            });
            this.makeDropTarget(part, () => folder);
            parts.push(part);
        };
        addPart("/", "", "Top level");
        let path = "";
        folderParts(state.folder).forEach((name, index) => {
            if (index > 0) {
                parts.push(el("span", "sep", "/"));
            }
            path = folderPrefix(path) + name;
            addPart(name, path, path);
        });
        this.pathBar.replaceChildren(...parts);
    }

    /**
     * A file's row starts being dragged: the selected files if it's one of them, and otherwise just it, go with the
     * drag, so that dropping it on the desktop or in a folder saves them, as extracting would (one file as itself,
     * several as a ZIP). That works in Chromium only. On an MNFS disk the same drag moves the rows into a folder of
     * the page when it's dropped on one, and a selected folder brings what's in it.
     */
    private onRowDragStart(event: DragEvent, row: FileRow): void {
        const disk = this.disk;
        const state = this.state;
        if (disk === undefined || state === undefined || event.dataTransfer === null) {
            event.preventDefault();
            return;
        }
        this.cancelRenameTimer();

        const rows = state.selected.has(row.fullName) ? this.selectedRows() : [row];
        const navigable = this.isNavigable();
        if (rows.some(candidate => candidate.deleted?.extractable === false)) {
            // A deleted file whose data isn't all there isn't written out.
            event.preventDefault();
            return;
        }

        // A selected folder stands for what's in it, which the drag saves.
        const toSave = this.host.rowsToExtract(disk, rows);
        const canSave = toSave.some(candidate => !candidate.isFolder);
        const canMove = navigable && this.canChange();
        if (!canSave && !canMove) {
            // An empty folder alone has nothing to save.
            event.preventDefault();
            return;
        }

        if (canSave) {
            putFilesOnDrag(event.dataTransfer, toSave, zipNameForDisk(disk.name), {
                lowercase: state.extractLowercase, markDamaged: state.extractMarkDamaged,
            });
        }
        if (canMove) {
            // The rows stay with the view; the drag data only marks the drag as ours.
            event.dataTransfer.setData(ROW_DRAG_TYPE, "rows");
            this.dragRows = rows;
        }
        event.dataTransfer.effectAllowed = canMove ? (canSave ? "copyMove" : "move") : "copy";
        if (rows.length > 1) {
            // The browser would show only the row under the mouse, so show a label that says how many.
            const label = el("div", "dragimage", countOf(rows.length, rows.some(candidate => candidate.isFolder) ?
                "item" : "file"));
            document.body.append(label);
            event.dataTransfer.setDragImage(label, 0, 0);
            setTimeout(() => label.remove(), 0);
        }
    }

    /**
     * Delete the rows, or undelete them if they're all deleted files. (The buttons refuse a mix.)
     */
    private deleteOrUndelete(rows: FileRow[]): void {
        if (rows.every(row => row.deleted !== undefined)) {
            this.host.unkill(rows);
        } else {
            this.host.remove(rows);
        }
    }

    /**
     * Make a pill for the attributes column.
     */
    private pill(text: string, className: string, title: string): HTMLElement {
        const pill = el("span", "pill " + className, text);
        pill.title = title;
        return pill;
    }

    /**
     * Make the box that renames a file in place.
     */
    private makeRenameInput(row: FileRow): HTMLInputElement {
        const input = el("input", "rename");
        // On an MNFS disk the box holds the last part of the name, which is renamed in the folder that holds it.
        input.value = this.isNavigable() ? folderPathOf(row).substring(row.parentPath === "" ? 0 : row.parentPath.length + 1) :
            row.fullName;
        // An MNFS name is a path with names up to 63 characters, so it has no short limit.
        input.maxLength = row.entry instanceof MnfsEntry ? 1000 : 12;
        input.spellcheck = false;
        input.addEventListener("click", event => event.stopPropagation());
        input.addEventListener("dblclick", event => event.stopPropagation());
        input.addEventListener("keydown", event => {
            event.stopPropagation();
            if (event.key === "Enter") {
                event.preventDefault();
                void this.commitRename(row, input.value);
            } else if (event.key === "Escape") {
                event.preventDefault();
                this.cancelRename();
            }
        });
        // Redrawing the table removes the box, which blurs it, and that mustn't cancel the rename.
        input.addEventListener("blur", () => {
            if (!this.redrawing) {
                this.cancelRename();
            }
        });
        return input;
    }

    /**
     * Start renaming a file in place.
     */
    private startRename(row: FileRow): void {
        if (this.state === undefined) {
            return;
        }
        this.cancelRenameTimer();
        this.state.renaming = row.fullName;
        this.renderTable();
    }

    /**
     * Stop renaming without changing anything.
     */
    private cancelRename(): void {
        if (this.state?.renaming === undefined) {
            return;
        }
        this.state.renaming = undefined;
        this.renderTable();
        this.tableWrap.focus();
    }

    /**
     * Rename a file to what the user typed. The box stays open if it fails, so they can fix the name.
     */
    private async commitRename(row: FileRow, newName: string): Promise<void> {
        // A folder's name ends in "/", which the box may have lost or kept. Either names the same folder. On an MNFS
        // disk the box holds the name within the folder that holds the row.
        const typed = this.isNavigable() ? folderPrefix(row.parentPath) + newName.trim() : newName.trim();
        const trimmed = row.isFolder ? typed.replace(/\/+$/, "") + "/" : typed;
        if (trimmed === "/" || newName.trim() === "" || trimmed.toUpperCase() === row.fullName.toUpperCase()) {
            this.cancelRename();
            return;
        }

        const state = this.state as DiskViewState;
        state.renaming = undefined;
        const error = await this.host.rename(row, trimmed);
        if (error !== undefined) {
            state.renaming = row.fullName;
            this.renderTable();
        } else {
            // The file has its new name, so the selection follows it.
            const newRow = this.host.getRows(this.disk as OpenDisk, state.showSystem, state.showDeleted)
                .find(candidate => candidate.fullName.toUpperCase() === trimmed.toUpperCase());
            state.selected.clear();
            state.anchor = undefined;
            if (newRow !== undefined) {
                state.selected.add(newRow.fullName);
                state.anchor = newRow.fullName;
            }
            this.renderTable();
            this.host.selectionChanged();
            this.tableWrap.focus();
        }
    }

    /**
     * Forget a click that was waiting to start a rename.
     */
    private cancelRenameTimer(): void {
        if (this.renameTimer !== undefined) {
            clearTimeout(this.renameTimer);
            this.renameTimer = undefined;
        }
    }

    /**
     * Handle a click on a row: select it, or extend the selection with Shift or Cmd/Ctrl. A click on the name of
     * the one selected file starts a rename, if the disk is writable.
     */
    private onRowClick(event: MouseEvent, row: FileRow, nameCell: HTMLElement): void {
        const state = this.state;
        if (state === undefined || state.renaming !== undefined) {
            return;
        }

        this.cancelRenameTimer();
        this.cursor = row.fullName;
        this.upSelected = false;
        const wasOnlySelection = state.selected.size === 1 && state.selected.has(row.fullName);
        const index = this.visibleRows.indexOf(row);
        if (event.shiftKey && state.anchor !== undefined) {
            const anchorIndex = this.visibleRows.findIndex(candidate => candidate.fullName === state.anchor);
            this.selectRange(anchorIndex < 0 ? index : anchorIndex, index);
        } else if (event.metaKey || event.ctrlKey) {
            if (state.selected.has(row.fullName)) {
                state.selected.delete(row.fullName);
            } else {
                state.selected.add(row.fullName);
            }
            state.anchor = row.fullName;
        } else {
            state.selected.clear();
            state.selected.add(row.fullName);
            state.anchor = row.fullName;
        }
        this.selectionUpdated();
        this.tableWrap.focus();

        const plainClickOnName = !event.shiftKey && !event.metaKey && !event.ctrlKey && wasOnlySelection &&
            nameCell.contains(event.target as Node);
        if (plainClickOnName && this.renameEnabled()) {
            this.renameTimer = setTimeout(() => this.startRename(row), RENAME_CLICK_DELAY_MS);
        }
    }

    /**
     * Select the rows from one index to another, inclusive, in either order.
     */
    private selectRange(from: number, to: number): void {
        const state = this.state as DiskViewState;
        state.selected.clear();
        for (let i = Math.min(from, to); i <= Math.max(from, to); i++) {
            state.selected.add(this.visibleRows[i].fullName);
        }
    }

    /**
     * Whether renaming is possible right now.
     */
    private renameEnabled(): boolean {
        const rows = this.selectedRows();
        return this.disk !== undefined && this.disk.session.getReadOnlyReason() === undefined &&
            rows.length === 1 && rows[0].deleted === undefined;
    }

    /**
     * Show the selection in the rows and the buttons, and tell the page.
     */
    private selectionUpdated(): void {
        const state = this.state as DiskViewState;
        for (const tr of Array.from(this.tbody.children) as HTMLElement[]) {
            tr.classList.toggle("sel", tr.dataset.up !== undefined ? this.upSelected :
                tr.dataset.name !== undefined && state.selected.has(tr.dataset.name));
        }
        this.updateButtons();
        this.host.selectionChanged();
    }

    /**
     * Move the selection with the arrow keys, and handle Enter, Delete and F2.
     */
    private onKeyDown(event: KeyboardEvent): void {
        const state = this.state;
        if (state === undefined || state.renaming !== undefined || event.target !== this.tableWrap) {
            return;
        }

        const rows = this.visibleRows;
        const navigable = this.isNavigable();
        // Alt-Up, or Command-Up as in the Finder, goes up a folder. Backspace deletes, as on every disk, since it's
        // the key labeled Delete on a Mac.
        if (navigable && event.key === "ArrowUp" && (event.altKey || event.metaKey)) {
            event.preventDefault();
            this.goUp();
            return;
        }
        switch (event.key) {
            case "ArrowDown":
            case "ArrowUp": {
                if (rows.length === 0 && !(navigable && state.folder !== "")) {
                    return;
                }
                event.preventDefault();
                const delta = event.key === "ArrowDown" ? 1 : -1;
                const hasUpRow = navigable && state.folder !== "";
                const cursorIndex = this.upSelected ? -1 : this.cursorIndex(delta);
                if (hasUpRow && !event.shiftKey && (this.upSelected ? delta < 0 : delta < 0 && cursorIndex === 0)) {
                    // The ".." row is above the first row. The keyboard rests on it without selecting it.
                    state.selected.clear();
                    state.anchor = undefined;
                    this.cursor = undefined;
                    this.upSelected = true;
                    this.selectionUpdated();
                    this.tbody.querySelector("tr[data-up]")?.scrollIntoView({block: "nearest"});
                    break;
                }
                if (rows.length === 0) {
                    break;
                }
                this.upSelected = false;
                const next = Math.max(0, Math.min(rows.length - 1,
                    cursorIndex < 0 ? (delta > 0 ? 0 : rows.length - 1) : cursorIndex + delta));
                if (event.shiftKey && state.anchor !== undefined) {
                    const anchorIndex = rows.findIndex(row => row.fullName === state.anchor);
                    this.selectRange(anchorIndex < 0 ? next : anchorIndex, next);
                } else {
                    state.selected.clear();
                    state.selected.add(rows[next].fullName);
                    state.anchor = rows[next].fullName;
                }
                this.cursor = rows[next].fullName;
                this.selectionUpdated();
                this.tbody.querySelector(`tr[data-name="${CSS.escape(rows[next].fullName)}"]`)
                    ?.scrollIntoView({block: "nearest"});
                break;
            }

            case "Enter":
                if (this.upSelected) {
                    event.preventDefault();
                    this.goUp();
                } else if (this.selectedRows().length === 1) {
                    event.preventDefault();
                    this.openRow(this.selectedRows()[0]);
                }
                break;

            case "Delete":
            case "Backspace":
                if (this.selectedRows().length > 0 && this.canChange()) {
                    event.preventDefault();
                    // The Delete button's rules decide, so that a refused selection does nothing.
                    const entry = this.buttons.get("delete");
                    if (entry !== undefined && !entry.button.disabled) {
                        this.deleteOrUndelete(this.selectedRows());
                    }
                }
                break;

            case "F2":
                if (this.renameEnabled()) {
                    event.preventDefault();
                    this.startRename(this.selectedRows()[0]);
                }
                break;

            case "a":
            case "A":
                if (event.metaKey || event.ctrlKey) {
                    event.preventDefault();
                    state.selected = new Set(rows.map(row => row.fullName));
                    this.upSelected = false;
                    this.selectionUpdated();
                }
                break;

            default:
                break;
        }
    }

    /**
     * The index of the row that the arrow keys move from: the keyboard cursor if it's still showing, and
     * otherwise the last selected row (moving down) or the first (moving up), or -1 if nothing is selected.
     */
    private cursorIndex(delta: number): number {
        const cursor = this.visibleRows.findIndex(row => row.fullName === this.cursor);
        if (cursor >= 0) {
            return cursor;
        }

        const selected = this.selectedRows();
        if (selected.length === 0) {
            return -1;
        }
        return this.visibleRows.indexOf(delta > 0 ? selected[selected.length - 1] : selected[0]);
    }

    /**
     * Whether the disk can be changed.
     */
    private canChange(): boolean {
        return this.disk !== undefined && this.disk.session.getReadOnlyReason() === undefined;
    }

    /**
     * Whether a drag carries files from the computer.
     */
    private dragHasFiles(event: DragEvent): boolean {
        return event.dataTransfer !== null && Array.from(event.dataTransfer.types).includes("Files");
    }

    /**
     * Allow files to be dropped on the list, and show that they can be.
     */
    private onDragOver(event: DragEvent): void {
        if (!this.dragHasFiles(event)) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        this.element.classList.add("dropping");
    }

    /**
     * Add the files that were dropped on the list.
     */
    private onDrop(event: DragEvent): void {
        this.element.classList.remove("dropping");
        if (!this.dragHasFiles(event) || event.dataTransfer === null) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        const files = Array.from(event.dataTransfer.files);
        if (files.length > 0) {
            this.host.addDroppedFiles(files);
        }
    }

    /**
     * Enable each button as the selection and the disk allow, with a tooltip that says why when it isn't.
     */
    private updateButtons(): void {
        const disk = this.disk;
        if (disk === undefined) {
            return;
        }

        const rows = this.selectedRows();
        const count = rows.length;
        const readOnlyReason = disk.session.getReadOnlyReason();
        const needsFile = "Select a file.";
        const needsOne = "Select one file.";
        const otherDisks = this.host.otherDiskCount();
        // Only an MNFS disk has a write gate of its own kind, and the getter doesn't throw on a hard disk.
        const isMnfs = disk.session.getMnfsWriteGate() !== undefined;
        // An MNFS file has attributes, though not the TRSDOS kind that a row's attributes holds.
        const attributesOk = count > 0 && rows.every(row => !row.isFolder && (row.attributes !== undefined || isMnfs));

        // Folders (MNFS): they can be renamed, and removed when empty or when what's in them is selected too, but
        // have no bytes and no attributes. A folder that holds something is extracted with what's in it.
        const folderCount = rows.filter(row => row.isFolder).length;
        const isEmptyFolder = (row: FileRow): boolean => row.isFolder && (row.folderContents?.items ?? 0) === 0;
        const onlyFolders = count > 0 && rows.every(isEmptyFolder);
        const needsFiles = "A folder with nothing in it has nothing to extract. Select files too.";
        // A folder with something in it can be deleted if all that's in it is selected too.
        const fullFolder = folderCount > 0 ? folderLeftFull(this.host.getRows(disk, true), rows) : undefined;

        // What a selection that includes deleted files changes. For live rows none of this applies.
        const deletedRows = rows.filter(row => row.deleted !== undefined);
        const allDeleted = count > 0 && deletedRows.length === count;
        const unextractable = deletedRows.find(row => row.deleted?.extractable === false);
        const extractOk = unextractable === undefined ? undefined :
            "Can't extract " + unextractable.fullName + ". " + unextractable.deleted?.description;
        const refused = deletedRows.find(row => row.deleted?.unkillRefusal !== undefined);
        let deleteReason: string | undefined;
        if (deletedRows.length > 0 && !allDeleted) {
            deleteReason = "Select either live files or deleted files, not both.";
        } else if (allDeleted) {
            deleteReason = refused === undefined ? undefined :
                "Can't undelete " + refused.name + (refused.extension === "" ? "" : "/" + refused.extension) +
                ": " + refused.deleted?.unkillRefusal + ".";
        } else if (fullFolder !== undefined) {
            deleteReason = folderPathOf(fullFolder) + " isn't empty. Select what's in it too, or delete that first.";
        } else {
            deleteReason = count > 0 ? undefined : needsFile;
        }
        const deleteEntry = this.buttons.get("delete");
        if (deleteEntry !== undefined) {
            deleteEntry.button.textContent = allDeleted ? "Undelete" : "Delete";
            deleteEntry.button.classList.toggle("danger", !allDeleted);
        }

        const reasons: [string, string | undefined][] = [
            ["add", readOnlyReason],
            // With files, a folder is extracted too, as a folder with nothing in it if it has nothing.
            ["extract", count === 0 ? needsFile : onlyFolders ? needsFiles : extractOk],
            ["folder", count === 0 ? needsFile : onlyFolders ? needsFiles : extractOk],
            ["view", count !== 1 ? needsOne : folderCount > 0 ? "A folder has nothing to view." : undefined],
            ["run", count !== 1 ? "Select one program." : runBlocker(rows[0])],
            ["rename", readOnlyReason ?? (count !== 1 ? needsOne : deletedRows.length > 0 ?
                "A deleted file can't be renamed. Undelete it first." : undefined)],
            ["attributes", readOnlyReason ?? (count === 0 ? needsFile : deletedRows.length > 0 ?
                "A deleted file's attributes can't be changed. Undelete it first." : folderCount > 0 ?
                "A folder has no attributes to change. Select only files." : attributesOk ? undefined :
                "This disk's files have no attributes to change.")],
            ["newfolder", readOnlyReason],
            ["delete", readOnlyReason ?? deleteReason],
            ["copy", count === 0 ? needsFile : deletedRows.length > 0 ?
                "Deleted files can't be copied. Undelete them first." :
                folderCount > 0 ? "A folder can't be copied. Select only files." :
                otherDisks > 0 ? undefined : "Open or make another disk to copy to."],
        ];
        for (const [id, reason] of reasons) {
            const entry = this.buttons.get(id);
            if (entry !== undefined) {
                entry.button.disabled = reason !== undefined;
                entry.wrapper.title = reason ?? "";
            }
        }
        // Only an MNFS disk has folders to make.
        const newFolderEntry = this.buttons.get("newfolder");
        if (newFolderEntry !== undefined) {
            newFolderEntry.wrapper.hidden = !isMnfs;
        }
    }
}
