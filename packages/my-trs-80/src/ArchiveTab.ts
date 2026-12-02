import {logEvent} from "firebase/analytics";
import {clearElement} from "teamten-ts-utils";
import {assertNever} from "z80-base";
import {BasicLevel, ModelType, modelTypeFromString} from "trs80-emulator";
import {Context} from "./Context";
import {DialogBox} from "./DialogBox";
import {PageTab} from "./PageTab";
import {runFromUrl} from "./RunLink";
import {makeIcon, makeIconButton, makeTextButton} from "./Utils";

/** Address of the search service. */
const SEARCH_URL = "https://www.trs-80.com/search-run-search.php";

/** Key in localStorage for the saved form values. */
const LOCAL_STORAGE_KEY = "archiveSearch";

/** Most rows the server returns for one request. */
const MAX_ROWS = 200;

/** The values of the Model menu. */
type ModelChoice = "any" | "level1" | "level2" | "model3";

/** All the Model menu's values, in menu order. */
const MODEL_CHOICES: ModelChoice[] = ["any", "level1", "level2", "model3"];

/** The values of the Type menu. */
type TypeChoice = "any" | "basic" | "program" | "cassette" | "disk";

/** All the Type menu's values, in menu order. */
const TYPE_CHOICES: TypeChoice[] = ["any", "basic", "program", "cassette", "disk"];

/**
 * Return the label to show in the Model menu.
 */
function modelChoiceToString(choice: ModelChoice): string {
    switch (choice) {
        case "any":
            return "Any Model";
        case "level1":
            return "Model I (Level 1)";
        case "level2":
            return "Model I (Level 2)";
        case "model3":
            return "Model III";
        default:
            assertNever(choice);
    }
}

/**
 * Return the label to show in the Type menu.
 */
function typeChoiceToString(choice: TypeChoice): string {
    switch (choice) {
        case "any":
            return "Any Type";
        case "basic":
            return "Basic";
        case "program":
            return "Program";
        case "cassette":
            return "Cassette";
        case "disk":
            return "Disk";
        default:
            assertNever(choice);
    }
}

/**
 * Return the model codes that the Model menu's choice searches for. An empty list means all.
 */
function modelChoiceToCodes(choice: ModelChoice): string[] {
    switch (choice) {
        case "any":
            return [];
        case "level1":
            return ["0"];
        case "level2":
            return ["1", "13", "134"];
        case "model3":
            return ["3", "13", "34", "134"];
        default:
            assertNever(choice);
    }
}

/**
 * Return the file type values that the Type menu's choice searches for. An empty list means all.
 */
function typeChoiceToFileTypes(choice: TypeChoice): string[] {
    switch (choice) {
        case "any":
            return [];
        case "basic":
            return ["BAS"];
        case "program":
            // Matches CMD, CMA, and CMS.
            return ["CM"];
        case "cassette":
            return ["CAS", "WAS"];
        case "disk":
            return ["DMK", "DSK", "HFE"];
        default:
            assertNever(choice);
    }
}

/**
 * The values in the search form.
 */
interface SearchForm {
    title: string;
    author: string;
    year: string;
    model: ModelChoice;
    type: TypeChoice;
}

/**
 * One row of the search answer. Any of the nullable fields can be missing.
 */
interface SearchRow {
    description: string;
    modelLabel: string | null;
    runModel: string | null;
    level1: boolean;
    fileType: string | null;
    author: string | null;
    year: string | null;
    sizeKB: number | null;
    fileCount: number | null;
    run: string;
    screenshot: string | null;
    ad: string | null;
    media: string | null;
    manual: string | null;
    review: string | null;
}

/**
 * The answer to one search request.
 */
interface SearchAnswer {
    total: number;
    truncated: boolean;
    results: SearchRow[];
}

/**
 * An error that already has the message to show the visitor.
 */
class SearchError extends Error {
}

/**
 * Build the requests for a search. The server's model parameter matches exactly one code and its
 * file type parameter is a substring match on one value, so a menu choice that stands for several
 * codes or values takes one request per combination. This is the only place that knows that; if the
 * server later accepts lists, change just this function.
 */
function buildSearchQueries(form: SearchForm): URLSearchParams[] {
    const models = modelChoiceToCodes(form.model);
    const fileTypes = typeChoiceToFileTypes(form.type);

    const queries: URLSearchParams[] = [];
    // An empty list means no restriction, which is one request without the parameter.
    for (const model of models.length === 0 ? [undefined] : models) {
        for (const fileType of fileTypes.length === 0 ? [undefined] : fileTypes) {
            const query = new URLSearchParams();
            if (form.title !== "") {
                query.set("InpDesc", form.title);
            }
            if (form.author !== "") {
                query.set("InpAuthor", form.author);
            }
            if (form.year !== "") {
                query.set("InpYear", form.year);
            }
            if (model !== undefined) {
                query.set("InpModel", model);
            }
            if (fileType !== undefined) {
                query.set("InpFileType", fileType);
            }
            query.set("InpSort", "Description");
            queries.push(query);
        }
    }

    return queries;
}

/**
 * Return the message for a non-OK response.
 */
function searchErrorMessage(response: Response): string {
    switch (response.status) {
        case 429: {
            const retryAfter = parseInt(response.headers.get("Retry-After") ?? "", 10);
            if (isNaN(retryAfter) || retryAfter < 0) {
                return "Too many searches. Try again later.";
            }
            const minutes = Math.max(1, Math.ceil(retryAfter / 60));
            return `Too many searches. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
        }

        case 503:
            return "Temporarily unavailable. Try again later.";

        default:
            return `The search isn't working right now (HTTP ${response.status}).`;
    }
}

/**
 * Do one search request. Throws a SearchError with a visitor-ready message on failure.
 */
async function fetchSearch(query: URLSearchParams): Promise<SearchAnswer> {
    const url = SEARCH_URL + "?" + query.toString();

    let response: Response;
    try {
        response = await fetch(url);
    } catch (e) {
        console.error("Search failed", e);
        throw new SearchError("Couldn't reach the search. Check your connection and try again.");
    }

    if (!response.ok) {
        console.error("Search failed with HTTP status", response.status);
        throw new SearchError(searchErrorMessage(response));
    }

    try {
        const answer = await response.json() as SearchAnswer;
        if (typeof answer.total !== "number" || !Array.isArray(answer.results)) {
            throw new Error("Unexpected answer");
        }
        return answer;
    } catch (e) {
        console.error("Bad search answer", e);
        throw new SearchError("Couldn't reach the search. Check your connection and try again.");
    }
}

/**
 * Compare rows by description, in the order the server uses.
 */
function compareRows(a: SearchRow, b: SearchRow): number {
    return a.description.localeCompare(b.description, undefined, {numeric: true, sensitivity: "base"});
}

/**
 * Return a human-readable name for a file type code.
 */
function fileTypeToString(fileType: string): string {
    switch (fileType) {
        case "BAS":
            return "Basic";
        case "CMD":
            return "CMD";
        case "CMA":
        case "CMS":
            return "CMD + Source";
        case "CAS":
            return "Cassette";
        case "WAS":
            return "Cassette + Audio";
        default:
            // DMK, DSK, HFE, and anything else show as they are.
            return fileType;
    }
}

/**
 * Format a size given in units of 1,000 bytes.
 */
function formatSize(sizeKB: number): string {
    if (sizeKB < 1000) {
        return Math.round(sizeKB).toLocaleString() + " KB";
    } else {
        return (sizeKB / 1000).toFixed(1) + " MB";
    }
}

/**
 * Return the one-line details of a row, like "Model I · CMD · 55 Files · 205 KB".
 */
function formatDetails(row: SearchRow): string {
    const parts: string[] = [];

    if (row.level1) {
        parts.push("Model I (Level 1)");
    } else if (row.modelLabel !== null && row.modelLabel !== "") {
        parts.push("Model " + row.modelLabel);
    }
    if (row.fileType !== null && row.fileType !== "") {
        parts.push(fileTypeToString(row.fileType));
    }
    if (row.fileCount !== null) {
        parts.push(row.fileCount === 1 ? "1 File" : row.fileCount.toLocaleString() + " Files");
    }
    if (row.sizeKB !== null) {
        parts.push(formatSize(row.sizeKB));
    }

    return parts.join(" · ");
}

/**
 * Whether the string is a Model menu value.
 */
function isModelChoice(value: unknown): value is ModelChoice {
    return MODEL_CHOICES.includes(value as ModelChoice);
}

/**
 * Whether the string is a Type menu value.
 */
function isTypeChoice(value: unknown): value is TypeChoice {
    return TYPE_CHOICES.includes(value as TypeChoice);
}

/**
 * The tab for searching a large archive of software and running the results.
 */
export class ArchiveTab extends PageTab {
    private readonly context: Context;
    private readonly titleInput: HTMLInputElement;
    private readonly authorInput: HTMLInputElement;
    private readonly yearInput: HTMLInputElement;
    private readonly modelSelect: HTMLSelectElement;
    private readonly typeSelect: HTMLSelectElement;
    private readonly searchButton: HTMLButtonElement;
    private readonly statusDiv: HTMLElement;
    private readonly resultsDiv: HTMLElement;
    private searching = false;

    constructor(context: Context) {
        super("Software Archive");

        this.context = context;

        this.element.classList.add("archive-tab");

        const form = document.createElement("form");
        form.classList.add("archive-form");
        form.addEventListener("submit", e => {
            e.preventDefault();
            this.submit();
        });
        this.element.append(form);

        this.titleInput = this.makeTextInput(form, "Title", "Title", "title", 30);
        this.authorInput = this.makeTextInput(form, "Author", "Author or Publisher", "author", 20);
        this.yearInput = this.makeTextInput(form, "Year", "Year", "year", 4);
        this.yearInput.inputMode = "numeric";

        this.modelSelect = this.makeSelect(form, "Model", "model", MODEL_CHOICES, modelChoiceToString);
        this.typeSelect = this.makeSelect(form, "Type", "type", TYPE_CHOICES, typeChoiceToString);

        this.searchButton = makeTextButton("Search", "search", "archive-search-button", undefined);
        this.searchButton.type = "submit";
        form.append(this.searchButton);

        this.statusDiv = document.createElement("div");
        this.statusDiv.classList.add("archive-status");
        this.element.append(this.statusDiv);
        this.setStatus("Search thousands of classic programs by title, author, year, model, or type.");

        this.resultsDiv = document.createElement("div");
        this.resultsDiv.classList.add("archive-results");
        this.element.append(this.resultsDiv);

        this.restoreForm();
    }

    public onFirstShow(): void {
        this.titleInput.focus();
    }

    /**
     * Make a labeled text input in the form.
     */
    private makeTextInput(form: HTMLElement, label: string, placeholder: string, cssClass: string,
                          maxLength: number): HTMLInputElement {

        const input = document.createElement("input");
        input.type = "text";
        input.maxLength = maxLength;
        input.placeholder = placeholder;
        input.setAttribute("aria-label", label);
        input.autocomplete = "off";
        input.classList.add("archive-" + cssClass);
        form.append(input);
        return input;
    }

    /**
     * Make a labeled menu in the form.
     */
    private makeSelect<T extends string>(form: HTMLElement, label: string, cssClass: string, choices: T[],
                                         toString: (choice: T) => string): HTMLSelectElement {

        const select = document.createElement("select");
        select.setAttribute("aria-label", label);
        select.classList.add("archive-" + cssClass);
        for (const choice of choices) {
            const option = document.createElement("option");
            option.value = choice;
            option.innerText = toString(choice);
            select.append(option);
        }
        form.append(select);
        return select;
    }

    /**
     * Show a message in the status line.
     */
    private setStatus(message: string): void {
        this.statusDiv.innerText = message;
    }

    /**
     * Read the form's current values.
     */
    private readForm(): SearchForm {
        const model = this.modelSelect.value;
        const type = this.typeSelect.value;
        return {
            title: this.titleInput.value.trim(),
            author: this.authorInput.value.trim(),
            year: this.yearInput.value.trim(),
            model: isModelChoice(model) ? model : "any",
            type: isTypeChoice(type) ? type : "any",
        };
    }

    /**
     * Save the form's values in local storage, ignoring failures.
     */
    private saveForm(form: SearchForm): void {
        try {
            localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(form));
        } catch (e) {
            // Ignore.
        }
    }

    /**
     * Put the saved values back in the form, without searching. Ignores failures and unknown values.
     */
    private restoreForm(): void {
        try {
            const json = localStorage.getItem(LOCAL_STORAGE_KEY);
            if (json === null) {
                return;
            }
            const saved = JSON.parse(json) as Partial<Record<keyof SearchForm, unknown>> | null;
            if (typeof saved !== "object" || saved === null) {
                return;
            }
            if (typeof saved.title === "string") {
                this.titleInput.value = saved.title.substring(0, 30);
            }
            if (typeof saved.author === "string") {
                this.authorInput.value = saved.author.substring(0, 20);
            }
            if (typeof saved.year === "string") {
                this.yearInput.value = saved.year.substring(0, 4);
            }
            if (isModelChoice(saved.model)) {
                this.modelSelect.value = saved.model;
            }
            if (isTypeChoice(saved.type)) {
                this.typeSelect.value = saved.type;
            }
        } catch (e) {
            // Ignore.
        }
    }

    /**
     * Validate the form and start a search.
     */
    private submit(): void {
        if (this.searching) {
            return;
        }

        const form = this.readForm();
        if (form.year !== "" && !/^\d{4}$/.test(form.year)) {
            this.setStatus("The year must be four digits, like 1981.");
            return;
        }
        if (form.title === "" && form.author === "" && form.year === "" && form.model === "any" &&
            form.type === "any") {

            this.setStatus("Enter a title, author, or year, or choose a model or type.");
            return;
        }

        this.saveForm(form);
        logEvent(this.context.analytics, "archive_search");

        this.searching = true;
        this.searchButton.disabled = true;
        this.setStatus("Searching…");

        this.search(form)
            .catch(error => {
                console.error("Search failed", error);
                this.setStatus(error instanceof SearchError ? error.message :
                    "Couldn't reach the search. Check your connection and try again.");
            })
            .finally(() => {
                this.searching = false;
                this.searchButton.disabled = false;
            });
    }

    /**
     * Run all the requests for the form, merge the answers, and show them.
     */
    private async search(form: SearchForm): Promise<void> {
        const answers = await Promise.all(buildSearchQueries(form).map(fetchSearch));

        let total = 0;
        let rows: SearchRow[] = [];
        for (const answer of answers) {
            total += answer.total;
            rows.push(...answer.results);
        }
        if (answers.length > 1) {
            rows.sort(compareRows);
        }
        rows = rows.slice(0, MAX_ROWS);

        if (rows.length === 0) {
            this.setStatus("No matches.");
        } else if (total > rows.length) {
            this.setStatus(`Showing the first ${rows.length.toLocaleString()} of ${total.toLocaleString()} ` +
                `results. Narrow your search.`);
        } else {
            this.setStatus(rows.length === 1 ? "1 result" : rows.length.toLocaleString() + " results");
        }

        this.showResults(rows, form.model);
    }

    /**
     * Replace the grid's contents with tiles for the rows.
     *
     * @param rows the rows to show.
     * @param model the Model menu's value in the search that produced the rows.
     */
    private showResults(rows: SearchRow[], model: ModelChoice): void {
        clearElement(this.resultsDiv);
        for (const row of rows) {
            this.resultsDiv.append(this.createTile(row, model));
        }
        this.resultsDiv.scrollTop = 0;
    }

    /**
     * Create a tile for a row.
     */
    private createTile(row: SearchRow, model: ModelChoice): HTMLElement {
        const tile = document.createElement("div");
        tile.classList.add("archive-tile");

        if (row.screenshot !== null) {
            const img = document.createElement("img");
            img.classList.add("screenshot");
            img.loading = "lazy";
            img.alt = "";
            img.src = row.screenshot;
            tile.append(img);
        } else {
            const placeholder = document.createElement("div");
            placeholder.classList.add("screenshot");
            tile.append(placeholder);
        }

        const nameDiv = document.createElement("div");
        nameDiv.classList.add("name");
        nameDiv.innerText = row.description;
        if (row.year !== null && row.year !== "") {
            const yearSpan = document.createElement("span");
            yearSpan.classList.add("release-year");
            yearSpan.innerText = " (" + row.year + ")";
            nameDiv.append(yearSpan);
        }
        tile.append(nameDiv);

        if (row.author !== null && row.author !== "" && row.author.toLowerCase() !== "author unknown") {
            const authorDiv = document.createElement("div");
            authorDiv.classList.add("author");
            authorDiv.innerText = row.author;
            tile.append(authorDiv);
        }

        const details = formatDetails(row);
        if (details !== "") {
            const detailsDiv = document.createElement("div");
            detailsDiv.classList.add("details");
            detailsDiv.innerText = details;
            tile.append(detailsDiv);
        }

        const buttonDiv = document.createElement("div");
        buttonDiv.classList.add("button-set");
        tile.append(buttonDiv);

        buttonDiv.append(makeIconButton(makeIcon("play_arrow"), "Run", () => this.runRow(row, model)));

        if (row.ad !== null) {
            buttonDiv.append(this.makeImageLink("Ad", row.description, row.ad));
        }
        if (row.media !== null) {
            buttonDiv.append(this.makeImageLink("Photo", row.description, row.media));
        }
        if (row.manual !== null) {
            // No "noreferrer": the server checks the referrer.
            buttonDiv.append(this.makeExternalLink("Manual", row.manual));
        }
        if (row.review !== null) {
            buttonDiv.append(this.makeExternalLink("Review", row.review));
        }

        return tile;
    }

    /**
     * Make a link that opens an image in a dialog box.
     */
    private makeImageLink(label: string, title: string, src: string): HTMLElement {
        const link = document.createElement("a");
        link.href = "#";
        link.innerText = label;
        link.addEventListener("click", e => {
            e.preventDefault();
            const img = document.createElement("img");
            img.alt = "";
            img.src = src;
            new DialogBox(title, img, "archive-image");
        });
        return link;
    }

    /**
     * Make a link that opens in a new tab.
     */
    private makeExternalLink(label: string, href: string): HTMLElement {
        const link = document.createElement("a");
        link.href = href;
        link.target = "_blank";
        link.rel = "noopener";
        link.innerText = label;
        return link;
    }

    /**
     * Run a row's program.
     *
     * @param row the row to run.
     * @param model the Model menu's value in the search that produced the row.
     */
    private runRow(row: SearchRow, model: ModelChoice): void {
        let modelType: ModelType;
        switch (model) {
            case "level2":
                modelType = ModelType.MODEL1;
                break;
            case "model3":
                modelType = ModelType.MODEL3;
                break;
            case "any":
            case "level1":
                modelType = (row.runModel === null ? undefined : modelTypeFromString(row.runModel)) ??
                    ModelType.MODEL1;
                break;
            default:
                assertNever(model);
        }
        const basicLevel = row.level1 ? BasicLevel.LEVEL1 : BasicLevel.LEVEL2;

        runFromUrl(this.context, row.run, modelType, basicLevel, {
            approximateSize: row.sizeKB === null ? undefined : row.sizeKB * 1000,
            eventName: "archive_run",
        });
    }
}
