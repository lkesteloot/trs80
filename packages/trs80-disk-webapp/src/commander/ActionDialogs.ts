import {
    BasicDialect, decodeTrs80File, TRSDOS_FORMAT_DOSES, Trsdos, type TrsdosDiskInfo, type TrsdosDiskInfoChanges, type TrsdosProtectionLevel,
    trsdosFormatDosToString, trsdosProtectionLevels, trsdosProtectionLevelToString, TrsdosFormatDos,
} from "trs80-base";
import {
    type AddFilesResult, type AddPlanItem, type AttributeRequest, createCommandLine, type CreateFloppyRequest,
    createHardDiskCommandLine, type CreateHardDiskRequest, createMnfsCommandLine, type CreateMnfsRequest, DiskError, describeChanges, findSystemDiskTemplate, formatCommandLine,
    getWriteProtect, loadSystemDiskTemplate, MNFS_CLUSTER_SIZES, readDiskInfo,
} from "trs80-disk";
import {
    type ActionResult, type AddActionOptions, addPlanned, attrib, label as changeLabel, planAddFiles, protect, rename,
} from "../core/Actions.js";
import {describeAdd} from "../core/Describe.js";
import {countOf, el, formatNumber} from "../core/Dom.js";
import {
    clusterSizeToString, completeNewDiskName, getDosOptions, hasSystemDisk, MNFS_DOS_NAME, MNFS_OFFERED_CLUSTER_SIZES,
    MNFS_SUMMARY, NEW_HARD_DISK_NOTE, NEW_HARD_DISK_SHAPE, NewDiskKind, suggestNewDiskName,
} from "../core/DosOptions.js";
import {type ExtractOptions} from "../core/Extracting.js";
import type {FileRow} from "../core/FileRows.js";
import {gatDateToInputValue, getLabelLimits, inputValueToDate} from "../core/LabelLimits.js";
import type {OpenDisk} from "../core/OpenDisk.js";
import {describeNewHardDisk, newDisk, newHardDisk, newMnfsDisk} from "../core/Opening.js";
import {ensureSystemDisk, hasHardDiskSystem, newDiskSummary, TEMPLATES} from "../core/Templates.js";
import {type DialogLayer, formRow, makeCheck, makeRadio, makeText} from "./Dialogs.js";

// The dialogs of the commander's actions. Each one gathers the choices and then hands the action to the page,
// which runs it through the core's actions and reports it in the message area.

/**
 * What an action that the page ran came to: its value, or the message of the error that was reported.
 */
export type RunOutcome<T> = {ok: true, value: T} | {ok: false, message: string};

/**
 * The message that a dialog button returns for an outcome: nothing if it worked, and otherwise the error.
 *
 * @param outcome what the action came to.
 */
function errorOf<T>(outcome: RunOutcome<T>): string | undefined {
    return outcome.ok ? undefined : outcome.message;
}

/**
 * What the dialogs ask of the page.
 */
export interface ActionHost {
    /** The layer that dialogs open in. */
    readonly dialogs: DialogLayer;
    /**
     * Run an action on a disk and report it in the message area.
     *
     * @param disk the disk.
     * @param action does the change.
     * @param describe says what it did, in lines for the message area.
     * @returns the engine's result, or the error's message, which has been reported.
     */
    run<T>(disk: OpenDisk, action: () => ActionResult<T> | Promise<ActionResult<T>>,
           describe: (result: T) => string[]): Promise<RunOutcome<T>>;
}

/**
 * Words for the heading of a dialog about some files.
 *
 * @param names the files' names.
 */
function namesText(names: readonly string[]): string {
    return names.length === 1 ? names[0] : countOf(names.length, "file");
}

/**
 * How to show the "what happens" column of the add plan.
 *
 * @param item the plan item.
 * @param overwrite whether replacing is on.
 * @returns the text and the CSS class that colors it.
 */
function describePlanItem(item: AddPlanItem, overwrite: boolean): {text: string, className: string} {
    if (item.problem !== undefined) {
        return {text: item.problem, className: "bad"};
    }

    // This is a preview, so it's worded as what adding will do.
    const parts = [...item.plannedConversionMessages];
    if (item.existingName !== undefined) {
        if (overwrite) {
            return {text: [...parts, "replaces the " + item.existingName + " that's on the disk"].join("; "), className: "rep"};
        }
        return {text: "already on the disk: tick Replace to overwrite it", className: "bad"};
    }
    return {text: parts.length === 0 ? "copies it as it is" : parts.join("; "), className: ""};
}

/**
 * Whether a file could be BASIC, so that the choice of BASIC matters: a ".bas" or ".cas" file (which the engine
 * converts by its name), or any file that decodes as a BASIC program.
 *
 * @param name the file's name.
 * @param bytes the file's contents.
 */
function couldBeBasic(name: string, bytes: Uint8Array): boolean {
    const lower = name.toLowerCase();
    return lower.endsWith(".bas") || lower.endsWith(".cas") ||
        decodeTrs80File(bytes, {filename: name}).className === "BasicProgram";
}

/**
 * How the add plan converts files: as the engine decides, or not at all for BASIC text, or not at all.
 */
type Conversion = "auto" | "ascii" | "raw";

/**
 * What the Add dialog needs to start.
 */
export interface AddDialogOptions {
    /** The disk to add to. */
    disk: OpenDisk;
    /** The host files, in order. */
    files: File[];
    /** The dialog's title. */
    title: string;
    /** A sentence at the top, saying where the files come from. */
    subtitle: string;
    /**
     * Whether the files come from another disk, in which case they're copied exactly, with their dates, unless
     * the two disks' BASICs differ.
     */
    copyMode: boolean;
    /**
     * The BASIC of the disk that the files come from, when they come from one. When it isn't this disk's, the
     * files are converted (Auto) by default, so that BASIC programs are tokenized again for this disk's BASIC.
     */
    sourceBasic?: BasicDialect | undefined;
    /** Called after the files have been added. */
    afterAdd: (result: AddFilesResult) => void;
}

/**
 * Show the plan for adding files to a disk, as the workbench's Add sheet does: what each file becomes, with
 * switches that change the plan as you press them. Nothing changes until Add.
 *
 * @param host the page.
 * @param options what to add.
 */
export function openAddPlanDialog(host: ActionHost, options: AddDialogOptions): void {
    const {disk, files, copyMode, sourceBasic} = options;
    const otherBasic = sourceBasic !== undefined && sourceBasic !== disk.session.getBasicDialect();
    let conversion: Conversion = copyMode && !otherBasic ? "raw" : "auto";
    let overwrite = false;
    let useFileDates = copyMode && files.every(file => file.lastModified > 0);
    let basic: BasicDialect | undefined = undefined;
    let asName = "";
    let plan: AddPlanItem[] = [];
    let planSequence = 0;
    let planError: string | undefined = undefined;

    const tableBody = el("tbody");
    const table = el("table", "plan", el("thead", "", el("tr", "", el("th", "", "From"), el("th", "r", "Bytes"),
        el("th", "", "On the disk"), el("th", "", "What happens"))), tableBody);
    const nameInput = makeText("", 14, text => {
        asName = text;
        void replan();
    });
    const nameRow = el("div", "grid", ...formRow("Name on the disk", nameInput));
    nameRow.hidden = files.length !== 1;

    const conversionChoices = (["auto", "ascii", "raw"] as Conversion[]).map(choice => makeRadio("conversion",
        choice === "auto" ? "Auto" : choice === "ascii" ? "ASCII (--ascii)" : "Raw (--raw)", choice === conversion,
        () => {
            conversion = choice;
            void replan();
        }).element);
    const conversionRow = el("div", "grid", ...formRow("Convert", el("div", "", ...conversionChoices)));
    const overwriteCheck = makeCheck("Replace files that are already on the disk (--overwrite)", overwrite, checked => {
        overwrite = checked;
        void replan();
    });
    const datesCheck = makeCheck("Use the files' dates (--date)", useFileDates, checked => {
        useFileDates = checked;
        void replan();
    });
    const basicSelect = el("select");
    basicSelect.hidden = true;
    for (const [value, text] of [["", "BASIC: the disk's"], ["3", "Model I/III BASIC"], ["4", "Model 4 BASIC"]]) {
        const option = el("option", "", text);
        option.value = value;
        basicSelect.append(option);
    }
    basicSelect.addEventListener("change", () => {
        basic = basicSelect.value === "3" ? BasicDialect.MODEL_III : basicSelect.value === "4" ? BasicDialect.MODEL_4 : undefined;
        void replan();
    });

    const handle = host.dialogs.open({
        title: options.title,
        body: [el("p", "wrap", options.subtitle), table, nameRow, conversionRow,
            overwriteCheck.element, datesCheck.element, basicSelect],
        buttons: [{
            label: "Add",
            action: async () => {
                const problem = addProblem();
                if (problem !== undefined) {
                    return problem;
                }
                const outcome = await host.run(disk, () => addPlanned(disk.session, plan, makeOptions()), describeAdd);
                if (outcome.ok) {
                    options.afterAdd(outcome.value);
                }
                return errorOf(outcome);
            },
        }],
    });

    /**
     * The options for the engine, from the switches.
     */
    function makeOptions(): AddActionOptions {
        return {
            as: files.length === 1 && asName.trim() !== "" ? asName.trim() : undefined,
            ascii: conversion === "ascii", raw: conversion === "raw", text: false, basic, sourceBasic,
            system: false, invisible: false, overwrite, date: undefined, useFileDates,
        };
    }

    /**
     * Why the plan can't be added now, or undefined if it can.
     */
    function addProblem(): string | undefined {
        if (planError !== undefined) {
            return planError;
        }
        if (plan.length === 0) {
            return "There's nothing to add.";
        }
        const bad = plan.find(item => item.problem !== undefined);
        if (bad !== undefined) {
            return bad.source.label + ": " + bad.problem;
        }
        const existing = plan.find(item => item.existingName !== undefined);
        if (existing !== undefined && !overwrite) {
            return existing.existingName + " is already on the disk. Tick Replace to overwrite it.";
        }
        return undefined;
    }

    /**
     * Plan again after a switch changes, and show the answer. A plan that a newer one overtakes is dropped.
     */
    async function replan(): Promise<void> {
        const sequence = ++planSequence;
        let newPlan: AddPlanItem[] = [];
        let error: string | undefined = undefined;
        try {
            newPlan = await planAddFiles(disk.session, files, makeOptions());
        } catch (e) {
            if (e instanceof DiskError) {
                error = e.message;
            } else {
                throw e;
            }
        }
        if (sequence !== planSequence) {
            return;
        }
        plan = newPlan;
        planError = error;
        // The choice of BASIC only matters if a file could be BASIC.
        basicSelect.hidden = !plan.some(item => couldBeBasic(item.source.name, item.source.bytes));
        tableBody.replaceChildren(...plan.map(item => {
            const what = describePlanItem(item, overwrite);
            return el("tr", "", el("td", "", item.source.label), el("td", "r", formatNumber(item.source.bytes.length)),
                el("td", "", item.name === "" ? "(no name)" : item.name), el("td", what.className, what.text));
        }));
        const problem = addProblem();
        handle.setStatus(problem ?? "", problem !== undefined);
        handle.setButtonEnabled(0, problem === undefined);
    }

    void replan();
}

/**
 * Ask how to extract files, then do it.
 *
 * @param host the page.
 * @param rows the files.
 * @param destination where they go, in words, such as "the folder music".
 * @param extract does the extraction with the chosen options. It returns undefined if it worked, and otherwise a
 * message for the dialog.
 */
export function openExtractDialog(host: ActionHost, rows: readonly FileRow[], destination: string,
                                  extract: (options: ExtractOptions) => Promise<string | undefined>): void {

    let lowercase = true;
    let markDamaged = false;
    const names = rows.map(row => row.fullName);
    host.dialogs.open({
        title: "Extract " + namesText(names) + " to " + destination,
        body: [
            el("p", "wrap", names.join("  ")),
            makeCheck("Lowercase names (--lowercase)", lowercase, checked => lowercase = checked).element,
            makeCheck("Mark damaged files (--mark-damaged)", markDamaged, checked => markDamaged = checked).element,
        ],
        buttons: [{label: "Extract", action: () => extract({lowercase, markDamaged})}],
    });
}

/**
 * A checkbox that can show "mixed" when the files differ, and only reports a change if the user touches it.
 */
class TriStateCheck {
    /** The label element. */
    public readonly element: HTMLLabelElement;
    private readonly input: HTMLInputElement;
    private readonly original: boolean | undefined;
    private touched = false;

    /**
     * @param label the text beside the checkbox.
     * @param values the value for each file.
     */
    constructor(label: string, values: boolean[]) {
        const same = values.every(value => value === values[0]);
        this.original = same ? values[0] : undefined;
        const check = makeCheck(label + (same ? "" : " (mixed)"), this.original === true, () => this.touched = true);
        this.input = check.input;
        this.input.indeterminate = !same;
        this.element = check.element;
    }

    /**
     * The value to set, or undefined to leave the files alone.
     */
    public get change(): boolean | undefined {
        return !this.touched || this.input.checked === this.original ? undefined : this.input.checked;
    }
}

/**
 * Show the dialog that changes the attributes of files on a TRSDOS-family disk: invisible, system and the
 * protection level, with the DOS's names for the levels. (Passwords and dates are in the workbench.)
 *
 * @param host the page.
 * @param disk the disk.
 * @param rows the files, which have attributes.
 */
export function openAttribDialog(host: ActionHost, disk: OpenDisk, rows: readonly FileRow[]): void {
    const trsdos = disk.session.fileSystem;
    if (!(trsdos instanceof Trsdos)) {
        host.dialogs.alert("Attributes", ["This file system has no attributes that can be changed."]);
        return;
    }

    const attributes = rows.map(row => row.attributes!);
    const invisible = new TriStateCheck("Invisible (--invisible, --visible)", attributes.map(a => a.invisible));
    const system = new TriStateCheck("System file (--system, --no-system)", attributes.map(a => a.system));

    const names = trsdos.protectionNames;
    const levels = new Set(attributes.map(a => a.protectionLevel));
    const original: TrsdosProtectionLevel | undefined = levels.size === 1 ? [...levels][0] : undefined;
    const protection = el("select");
    if (original === undefined) {
        const mixed = el("option", "", "(mixed: leave alone)");
        mixed.value = "";
        protection.append(mixed);
    }
    for (const level of trsdosProtectionLevels(names)) {
        const option = el("option", "", trsdosProtectionLevelToString(level, names) + " (" + level + ")");
        option.value = String(level);
        option.selected = level === original;
        protection.append(option);
    }

    const fileNames = rows.map(row => row.fullName);
    host.dialogs.open({
        title: "Attributes of " + namesText(fileNames),
        body: [invisible.element, system.element, el("div", "grid", ...formRow("Protection (--protect)", protection)),
            el("p", "muted", "Passwords and dates are in the workbench.")],
        buttons: [{
            label: "Apply",
            action: () => {
                const request: AttributeRequest = {};
                if (invisible.change !== undefined) {
                    request.invisible = invisible.change;
                }
                if (system.change !== undefined) {
                    request.system = system.change;
                }
                if (protection.value !== "" && Number(protection.value) !== original) {
                    request.protect = trsdosProtectionLevelToString(Number(protection.value) as TrsdosProtectionLevel, names);
                }
                if (Object.keys(request).length === 0) {
                    return Promise.resolve("Nothing changed.");
                }
                return host.run(disk, () => attrib(disk.session, fileNames, request), result =>
                    ["Changed " + result.files.join(", ") + ": " + describeChanges(result.changes, result.protectionNames) + "."])
                    .then(errorOf);
            },
        }],
    });
}

/**
 * Show the dialog that changes a disk's label: its name, date, AUTO command and master password, and the image's
 * write-protect flag.
 *
 * @param host the page.
 * @param disk the disk.
 */
export function openLabelDialog(host: ActionHost, disk: OpenDisk): void {
    const session = disk.session;
    const trsdos = session.fileSystem;
    const ruleSet = session.getWriteGate()?.ruleSet;
    if (!(trsdos instanceof Trsdos) || ruleSet === undefined) {
        host.dialogs.alert("Label", ["This file system has no label that can be changed."]);
        return;
    }

    let info: TrsdosDiskInfo;
    try {
        info = readDiskInfo(session);
    } catch (e) {
        if (e instanceof DiskError) {
            host.dialogs.alert("Label", [e.message]);
            return;
        }
        throw e;
    }

    const limits = getLabelLimits(trsdos, ruleSet, info);
    const nameInput = makeText(info.name, 10);
    nameInput.maxLength = limits.nameLength;
    nameInput.addEventListener("input", () => {
        if (limits.upperCaseName) {
            nameInput.value = nameInput.value.toUpperCase();
        }
    });
    const originalDate = gatDateToInputValue(info.date, ruleSet);
    const dateInput = el("input");
    dateInput.type = "date";
    dateInput.value = originalDate;
    dateInput.min = limits.firstYear + "-01-01";
    dateInput.max = limits.lastYear + "-12-31";
    const autoInput = makeText(info.autoCommand ?? "", 34);
    if (limits.autoLength !== undefined) {
        autoInput.maxLength = limits.autoLength;
    } else {
        autoInput.disabled = true;
        autoInput.placeholder = "this disk has no AUTO command that we can change";
    }
    const passwordInput = makeText("", 10);
    passwordInput.maxLength = limits.passwordLength;
    passwordInput.disabled = true;
    passwordInput.placeholder = "blank";
    passwordInput.addEventListener("input", () => {
        passwordInput.value = passwordInput.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
    });
    const changePassword = makeCheck("change it", false, checked => {
        passwordInput.disabled = !checked;
        if (checked) {
            passwordInput.focus();
        }
    });
    const protectFlag = getWriteProtect(session);
    const protectCheck = makeCheck("Write-protected (the image's flag)", protectFlag === true, () => undefined);
    protectCheck.input.disabled = typeof protectFlag === "string";
    if (typeof protectFlag === "string") {
        protectCheck.element.title = protectFlag;
    }

    host.dialogs.open({
        title: "Label " + disk.name,
        body: [
            el("div", "grid",
                ...formRow("Name", nameInput),
                ...formRow("Date", dateInput),
                ...formRow("AUTO command", autoInput),
                ...formRow("Master password", el("span", "", passwordInput, " ", changePassword.element)),
            ),
            protectCheck.element,
        ],
        buttons: [{
            label: "Apply",
            action: async () => {
                const changes: TrsdosDiskInfoChanges = {};
                const name = nameInput.value.trim();
                if (name === "") {
                    return "A disk name can't be empty.";
                }
                if (name !== info.name) {
                    changes.name = name;
                }
                if (dateInput.value !== originalDate) {
                    const date = inputValueToDate(dateInput.value);
                    if (date === undefined) {
                        return "The date isn't a date.";
                    }
                    changes.date = date;
                }
                if (limits.autoLength !== undefined && autoInput.value.trim() !== (info.autoCommand ?? "")) {
                    changes.autoCommand = autoInput.value.trim();
                }
                if (changePassword.input.checked) {
                    changes.masterPassword = passwordInput.value;
                }
                const protectChanged = typeof protectFlag === "boolean" && protectCheck.input.checked !== protectFlag;
                if (Object.keys(changes).length === 0 && !protectChanged) {
                    return "Nothing changed.";
                }

                if (Object.keys(changes).length > 0) {
                    const outcome = await host.run(disk, () => changeLabel(session, changes), result => {
                        const sentences: string[] = [];
                        if (changes.name !== undefined) {
                            sentences.push("Name is now " + result.name + ".");
                        }
                        if (changes.date !== undefined) {
                            sentences.push("Date is now " + result.date + ".");
                        }
                        if (changes.masterPassword !== undefined) {
                            sentences.push(changes.masterPassword === "" ? "Master password is now blank." :
                                "Master password is changed.");
                        }
                        if (changes.autoCommand !== undefined) {
                            sentences.push(changes.autoCommand === "" ? "AUTO command is removed." :
                                "AUTO command is now " + changes.autoCommand + ".");
                        }
                        return [sentences.join(" ")];
                    });
                    if (!outcome.ok) {
                        return outcome.message;
                    }
                }
                if (protectChanged) {
                    return host.run(disk, () => protect(session, protectCheck.input.checked), changed =>
                        [changed ? "The image is now " + (protectCheck.input.checked ? "" : "not ") + "write-protected." :
                            "The flag was already that way."]).then(errorOf);
                }
                return undefined;
            },
        }],
    });
}

/**
 * Ask for a new name for a file, then rename it.
 *
 * @param host the page.
 * @param disk the disk.
 * @param row the file.
 * @param afterRename called with the new name after a successful rename.
 */
export function openRenameDialog(host: ActionHost, disk: OpenDisk, row: FileRow, afterRename: (newName: string) => void): void {
    const input = makeText(row.fullName, 16);
    host.dialogs.open({
        title: "Rename " + row.fullName,
        body: [el("div", "grid", ...formRow("New name", input))],
        buttons: [{
            label: "Rename",
            action: async () => {
                const newName = input.value.trim();
                if (newName === "") {
                    return "Type the new name.";
                }
                const outcome = await host.run(disk, () => rename(disk.session, row.fullName, newName),
                    result => ["Renamed " + result.oldName + " to " + result.newName + "."]);
                if (outcome.ok) {
                    afterRename(newName);
                }
                return errorOf(outcome);
            },
        }],
    });
}

/**
 * Ask for a pattern, to mark or unmark files by.
 *
 * @param host the page.
 * @param adding whether this marks (true) or unmarks (false).
 * @param apply does it with the pattern.
 */
export function openPatternDialog(host: ActionHost, adding: boolean, apply: (pattern: string) => string | undefined): void {
    const input = makeText("*", 24);
    host.dialogs.open({
        title: adding ? "Mark files" : "Unmark files",
        body: [el("div", "grid", ...formRow("Pattern", input)),
            el("p", "muted", "* matches any run of characters, ? one character. Several patterns can be separated by spaces.")],
        buttons: [{label: adding ? "Mark" : "Unmark", action: () => apply(input.value)}],
    });
}

/**
 * The shape of a system disk template.
 */
interface SystemShape {
    /** The cylinder count. */
    cylinders: number;
    /** The side count. */
    sides: number;
}

/**
 * The shapes of the system disk templates found so far, by template name. A template is fetched and decoded once,
 * the first time its shape is wanted.
 */
const systemShapes = new Map<string, SystemShape>();

/**
 * A disk that {@link openNewDiskDialog} made, whichever kind of disk it was.
 */
export interface NewDiskMade {
    /** The new disk, not yet shown anywhere. Its changes are unsaved. */
    disk: OpenDisk;
    /** The command line that the choices equal. */
    commandLine: string;
    /** What was made, in a sentence for the message area, such as "Made a blank data disk.". */
    description: string;
}

/**
 * Ask what kind of disk to make, then make it. The choices are the TRSDOS-family DOSes and MNFS (MyDOS/80's file
 * system), which makes a data disk only, with a label and a cluster size.
 *
 * @param host the page.
 * @param where where the disk will be saved from, such as "In the folder music", for the dialog's first line.
 * @param created called with the new disk.
 */
export function openNewDiskDialog(host: ActionHost, where: string, created: (made: NewDiskMade) => void): void {
    let dos: TrsdosFormatDos = TrsdosFormatDos.LDOS_5_3;
    // Whether the MNFS choice is chosen, in which case the DOS isn't used.
    let mnfs = false;
    let mnfsSides = 1;
    let mnfsClusterSize = MNFS_CLUSTER_SIZES[0];
    let mnfsLabel = "";
    let kind = NewDiskKind.DATA;
    let cylinders = getDosOptions(dos).initialCylinders;
    let sides = 1;
    let model: 1 | 3 = getDosOptions(dos).defaultModel;
    let name = "new.dmk";
    let nameEdited = false;

    const doseBox = el("div");
    const shapeBox = el("div", "grid");
    const nameInput = makeText(name, 22, text => {
        name = text;
        nameEdited = true;
        refresh();
    });
    const commandLine = el("p", "muted");
    const shapeNote = el("p", "muted");
    let closed = false;

    /**
     * The shape of the system disk that would be copied (for LDOS, the one for the chosen model), or undefined if
     * it hasn't been loaded yet, in which case it's loaded in the background and the dialog is redrawn when it's
     * ready.
     */
    function getSystemShape(): SystemShape | undefined {
        const template = findSystemDiskTemplate(dos, model);
        const known = systemShapes.get(template.name);
        if (known !== undefined) {
            return known;
        }

        ensureSystemDisk(template.name)
            .then(() => {
                const geometry = loadSystemDiskTemplate(TEMPLATES, template).getGeometry();
                systemShapes.set(template.name, {cylinders: geometry.cylinderCount, sides: geometry.sideCount});
                if (!closed) {
                    refresh();
                }
            })
            .catch(e => console.error("Can't load the system disk " + template.name + ":", e));
        return undefined;
    }

    /**
     * The "create" request that the choices equal. Choices that equal the DOS's defaults are left undefined, so that
     * the command line stays short.
     */
    function makeRequest(): CreateFloppyRequest {
        const options = getDosOptions(dos);
        const useShape = kind === NewDiskKind.DATA;
        return {
            format: {
                dos,
                cylinders: useShape && cylinders !== options.defaultCylinders ? cylinders : undefined,
                sides: useShape && sides !== 1 ? sides : undefined,
                density: undefined,
                model: options.models.length > 0 && model !== options.defaultModel ? model : undefined,
                name: undefined,
                date: undefined,
            },
            system: kind === NewDiskKind.SYSTEM,
            minimal: false,
            force: false,
        };
    }

    /**
     * The "create" request for a hard disk that the choices equal.
     */
    function makeHardDiskRequest(): CreateHardDiskRequest {
        const options = getDosOptions(dos);
        return {
            dos,
            heads: undefined,
            cylinders: undefined,
            partitions: undefined,
            model: options.models.length > 0 && model !== options.defaultModel ? model : undefined,
            name: undefined,
            date: undefined,
            system: true,
            force: false,
        };
    }

    /**
     * The "create mnfs" request that the choices equal. Choices that equal the defaults are left undefined, so that
     * the command line stays short.
     */
    function makeMnfsRequest(): CreateMnfsRequest {
        return {
            sides: mnfsSides !== 1 ? mnfsSides : undefined,
            cylinders: undefined,
            density: undefined,
            label: mnfsLabel === "" ? undefined : mnfsLabel,
            date: undefined,
            clusterSize: mnfsClusterSize !== MNFS_CLUSTER_SIZES[0] ? mnfsClusterSize : undefined,
            force: false,
        };
    }

    /**
     * Show the command that the choices equal, in the form that the message area shows commands.
     */
    function updateCommandLine(): void {
        const createLine = mnfs ? createMnfsCommandLine(makeMnfsRequest()) :
            kind === NewDiskKind.HARD_DISK ? createHardDiskCommandLine(makeHardDiskRequest()) :
            createCommandLine(makeRequest());
        commandLine.textContent = "Same as: " +
            formatCommandLine(["trs80-tool", "disk", diskName() === "" ? suggestNewDiskName(kind, dos) : diskName()]) +
            " " + createLine;
    }

    /**
     * The label's field, which stays the same element so that typing in it keeps the focus.
     */
    const labelInput = makeText("", 18, text => {
        mnfsLabel = text;
        updateCommandLine();
    });
    labelInput.maxLength = 16;
    labelInput.placeholder = "MNFS";

    /**
     * The file name, with the extension added if the user left it off.
     */
    function diskName(): string {
        return completeNewDiskName(name, kind);
    }

    /**
     * Build a select element of numbers or models.
     */
    function makeSelect<T extends number>(values: readonly T[], current: T, text: (value: T) => string, disabled: boolean,
                                          onChoose: (value: T) => void): HTMLSelectElement {
        const select = el("select");
        for (const value of values) {
            const option = el("option", "", text(value));
            option.value = String(value);
            option.selected = value === current;
            select.append(option);
        }
        select.disabled = disabled;
        select.addEventListener("change", () => onChoose(Number(select.value) as T));
        return select;
    }

    /**
     * Redraw the choices that depend on the DOS, and the command line.
     */
    function refresh(): void {
        const options = getDosOptions(dos);
        const canSystem = hasSystemDisk(dos);
        const canHardDisk = hasHardDiskSystem(dos);
        if ((kind === NewDiskKind.SYSTEM && !canSystem) || (kind === NewDiskKind.HARD_DISK && !canHardDisk)) {
            kind = NewDiskKind.DATA;
        }

        // The names in a column, two spaces past the longest, which is MNFS's.
        const nameWidth = MNFS_DOS_NAME.length + 2;
        doseBox.replaceChildren(...TRSDOS_FORMAT_DOSES.map(candidate => {
            const radio = makeRadio("dos", trsdosFormatDosToString(candidate).padEnd(nameWidth) + newDiskSummary(candidate),
                !mnfs && candidate === dos, () => {
                    mnfs = false;
                    dos = candidate;
                    const candidateOptions = getDosOptions(candidate);
                    cylinders = candidateOptions.initialCylinders;
                    sides = candidateOptions.sides[0];
                    model = candidateOptions.defaultModel;
                    refresh();
                });
            return radio.element;
        }), makeRadio("dos", MNFS_DOS_NAME.padEnd(nameWidth) + MNFS_SUMMARY, mnfs, () => {
            mnfs = true;
            kind = NewDiskKind.DATA;
            refresh();
        }).element);

        if (mnfs) {
            // MyDOS/80's disk is a data disk of 40 cylinders and 1 or 2 sides, with a label and a cluster size.
            const kindMnfs = makeRadio("kind", "Data disk (empty)", true, () => undefined);
            const clusterSizes = MNFS_OFFERED_CLUSTER_SIZES;
            kindBox.replaceChildren(kindMnfs.element);
            shapeBox.replaceChildren(
                ...formRow("Cylinders", makeSelect([40], 40, String, true, () => undefined)),
                ...formRow("Sides", makeSelect([1, 2], mnfsSides, String, false, value => {
                    mnfsSides = value;
                    refresh();
                })),
                ...formRow("Label", labelInput),
                ...formRow("Cluster size", makeSelect(clusterSizes, mnfsClusterSize, clusterSizeToString, false, value => {
                    mnfsClusterSize = value;
                    refresh();
                })));
            shapeNote.hidden = true;
            if (!nameEdited) {
                name = "new.dmk";
                nameInput.value = name;
            }
            updateCommandLine();
            return;
        }

        const kindData = makeRadio("kind", "Data disk (empty)", kind === NewDiskKind.DATA, () => {
            kind = NewDiskKind.DATA;
            refresh();
        });
        const kindSystem = makeRadio("kind", "System disk (bootable, with the DOS's files)", kind === NewDiskKind.SYSTEM, () => {
            kind = NewDiskKind.SYSTEM;
            refresh();
        });
        kindSystem.input.disabled = !canSystem;
        if (!canSystem) {
            kindSystem.element.title = "There's no system disk for this DOS";
        }
        const kindHardDisk = makeRadio("kind", "Hard disk (bootable, with the DOS's files)",
            kind === NewDiskKind.HARD_DISK, () => {
                kind = NewDiskKind.HARD_DISK;
                refresh();
            });
        kindHardDisk.input.disabled = !canHardDisk;
        if (!canHardDisk) {
            kindHardDisk.element.title = "Hard disks are only for LDOS 5.3 and LS-DOS 6.3";
        }

        // Only a data disk's shape is a choice: show the shape that another kind has, disabled, and keep the user's
        // choices for when they go back to a data disk. A hard disk's heads count as its sides.
        const shapeFixed = kind !== NewDiskKind.DATA;
        const fixedShape = kind === NewDiskKind.SYSTEM ? getSystemShape() :
            {cylinders: NEW_HARD_DISK_SHAPE.cylinders, sides: NEW_HARD_DISK_SHAPE.heads};
        const shapeRows: Node[] = shapeFixed ? [
            ...formRow("Cylinders", makeSelect([0], 0, () => fixedShape === undefined ? "…" : String(fixedShape.cylinders),
                true, () => undefined)),
            ...formRow("Sides", makeSelect([0], 0, () => fixedShape === undefined ? "…" : String(fixedShape.sides),
                true, () => undefined)),
        ] : [
            ...formRow("Cylinders", makeSelect(options.cylinders, cylinders, String, false, value => {
                cylinders = value;
                refresh();
            })),
            ...formRow("Sides", makeSelect(options.sides, sides, String, false, value => {
                sides = value;
                refresh();
            })),
        ];
        if (options.models.length > 0) {
            shapeRows.push(...formRow("Model", makeSelect(options.models, model, value => value === 1 ? "Model I" : "Model III",
                false, value => {
                    model = value as 1 | 3;
                    refresh();
                })));
        }
        shapeBox.replaceChildren(...shapeRows);
        shapeNote.hidden = !shapeFixed;
        shapeNote.textContent = kind === NewDiskKind.HARD_DISK ? NEW_HARD_DISK_NOTE :
            "A system disk has the shape of the DOS's own disk.";
        kindBox.replaceChildren(kindData.element, kindSystem.element, kindHardDisk.element);

        if (!nameEdited) {
            name = suggestNewDiskName(kind, dos);
            nameInput.value = name;
        }
        updateCommandLine();
    }

    const kindBox = el("div");
    host.dialogs.open({
        title: "New disk",
        body: [el("p", "", where + ", a new disk image:"), doseBox, el("p", ""), kindBox, shapeBox, shapeNote,
            el("div", "grid", ...formRow("File name", nameInput)), commandLine],
        buttons: [{
            label: "Create",
            action: async () => {
                const fileName = diskName();
                if (fileName === "") {
                    return "Type a file name.";
                }
                try {
                    if (mnfs) {
                        const made = newMnfsDisk(makeMnfsRequest(), fileName);
                        created({disk: made.disk, commandLine: made.commandLine, description: "Made a blank MNFS data disk."});
                    } else if (kind === NewDiskKind.HARD_DISK) {
                        const made = await newHardDisk(makeHardDiskRequest(), fileName);
                        created({
                            disk: made.disk,
                            commandLine: made.commandLine,
                            description: describeNewHardDisk(made.result),
                        });
                    } else {
                        const made = await newDisk(makeRequest(), fileName);
                        created({
                            disk: made.disk,
                            commandLine: made.commandLine,
                            description: made.result.systemCopy === undefined ? "Made a blank data disk." :
                                "Made a copy of the " + made.result.systemCopy.description + ".",
                        });
                    }
                } catch (e) {
                    if (e instanceof DiskError) {
                        return e.message;
                    }
                    throw e;
                }
                return undefined;
            },
        }],
        onClosed: () => closed = true,
    });
    refresh();
}
