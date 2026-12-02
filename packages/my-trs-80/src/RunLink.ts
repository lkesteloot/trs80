import JSZip from "jszip";
import {logEvent} from "firebase/analytics";
import {BasicLevel, ModelType, modelTypeFromString} from "trs80-emulator";
import {decodeTrs80File, isFloppy, Trs80File} from "trs80-base";
import {Context} from "./Context";
import {DialogBox} from "./DialogBox";
import {reportError} from "./Utils";

/** Extensions (upper case, with the dot) of files that might be programs. */
const RUNNABLE_EXTENSIONS = new Set([".CMD", ".CAS", ".BAS", ".DMK", ".DSK", ".JV1", ".JV3", ".HFE", ".IMD"]);

/**
 * A runnable file found in the fetched data.
 */
interface RunnableFile {
    /** Its path inside the zip, or the file's own name if it wasn't a zip. */
    path: string;
    /** The decoded file. */
    trs80File: Trs80File;
}

/**
 * Fetch the program at the URL, pick the runnable files out of it, and run one (asking the
 * visitor if there are several). Errors are reported to the visitor. Does not touch the page's
 * URL fragment or the running file.
 *
 * @param context the app's context.
 * @param url the address to fetch, used exactly as given.
 * @param modelArg the model from the link ("1", "3", or "4"), if any.
 * @param levelArg the Basic level from the link ("1" for level 1, anything else for level 2).
 */
export function runLink(context: Context, url: string, modelArg: string | undefined,
                        levelArg: string | undefined): void {

    const modelFromArg = modelArg === undefined ? undefined : modelTypeFromString(modelArg);
    const modelType = modelFromArg ?? context.trs80.getConfig().modelType;
    const basicLevel = levelArg === "1" ? BasicLevel.LEVEL1 : BasicLevel.LEVEL2;

    runLinkAsync(context, url, modelType, basicLevel).catch(error => {
        reportError("Couldn't run the program.", error);
    });
}

/**
 * Whether the string is an http: or https: URL.
 */
function isHttpUrl(url: string): boolean {
    try {
        const parsed = new URL(url);
        return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch (e) {
        return false;
    }
}

/**
 * Return the message to show for a failed HTTP response.
 */
function httpErrorMessage(response: Response): string {
    switch (response.status) {
        case 403:
            return "This link has expired. Search again and press Run.";

        case 404:
            return "This program is not available.";

        case 429: {
            const retryAfter = parseInt(response.headers.get("Retry-After") ?? "", 10);
            if (isNaN(retryAfter) || retryAfter < 0) {
                return "Too many requests. Try again later.";
            }
            const minutes = Math.max(1, Math.ceil(retryAfter / 60));
            return `Too many requests. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
        }

        case 503:
            return "Temporarily unavailable. Try again later.";

        default:
            return `Couldn't fetch the program (HTTP ${response.status}).`;
    }
}

/**
 * Fetch the URL, showing progress in a dialog box. Returns the bytes, or undefined after reporting
 * an error.
 */
async function fetchWithProgress(url: string): Promise<Uint8Array | undefined> {
    const content = document.createElement("div");
    content.innerText = "Loading…";
    const dialog = new DialogBox("Loading Program", content);

    try {
        let response: Response;
        try {
            response = await fetch(url);
        } catch (e) {
            console.error("Fetch failed", e);
            reportError("Couldn't fetch the program.", e);
            return undefined;
        }

        if (!response.ok) {
            reportError(httpErrorMessage(response), response.status);
            return undefined;
        }

        if (response.body === null) {
            return new Uint8Array(await response.arrayBuffer());
        }

        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let length = 0;
        try {
            while (true) {
                const result = await reader.read();
                if (result.done) {
                    break;
                }
                chunks.push(result.value);
                length += result.value.length;
                content.innerText = `Loaded ${Math.ceil(length / 1024)} KB`;
            }
        } catch (e) {
            reportError("Couldn't fetch the program.", e);
            return undefined;
        }

        const bytes = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.length;
        }
        return bytes;
    } finally {
        dialog.close();
    }
}

/**
 * Get the last segment of a path.
 */
function lastSegment(path: string): string {
    return path.substring(path.lastIndexOf("/") + 1);
}

/**
 * Get the upper-case extension (with the dot) of a path's last segment, or an empty string.
 */
function extensionOf(path: string): string {
    const name = lastSegment(path);
    const dot = name.lastIndexOf(".");
    return dot > 0 ? name.substring(dot).toUpperCase() : "";
}

/**
 * Whether the emulator can run this decoded file.
 */
function isRunnable(trs80File: Trs80File): boolean {
    if (trs80File.error !== undefined) {
        return false;
    }
    if (isFloppy(trs80File)) {
        return true;
    }

    switch (trs80File.className) {
        case "CmdProgram":
        case "Cassette":
        case "SystemProgram":
        case "BasicProgram":
        case "Level1Program":
            return true;

        default:
            return false;
    }
}

/**
 * Decode the file if its name says it might be a program and the emulator can run it.
 */
function decodeIfRunnable(path: string, binary: Uint8Array): RunnableFile | undefined {
    if (!RUNNABLE_EXTENSIONS.has(extensionOf(path))) {
        return undefined;
    }
    const trs80File = decodeTrs80File(binary, {filename: lastSegment(path)});
    return isRunnable(trs80File) ? {path, trs80File} : undefined;
}

/**
 * Do the work of {@link runLink}.
 */
async function runLinkAsync(context: Context, url: string, modelType: ModelType,
                            basicLevel: BasicLevel): Promise<void> {

    if (!isHttpUrl(url)) {
        reportError("This link isn't valid.", url);
        return;
    }

    const bytes = await fetchWithProgress(url);
    if (bytes === undefined) {
        return;
    }

    const runnableFiles: RunnableFile[] = [];
    let comment = "";
    const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4B && bytes[2] === 0x03 && bytes[3] === 0x04;
    if (isZip) {
        let zip: JSZip;
        try {
            zip = await JSZip.loadAsync(bytes);
        } catch (e) {
            reportError("The file isn't a valid zip file.", e);
            return;
        }
        // JSZip sets "comment" at runtime in loadAsync() but its typings omit it.
        comment = (zip as unknown as { comment?: string }).comment ?? "";

        for (const [path, entry] of Object.entries(zip.files)) {
            if (entry.dir || path.startsWith("__MACOSX/") || lastSegment(path).startsWith(".")) {
                continue;
            }
            if (!RUNNABLE_EXTENSIONS.has(extensionOf(path))) {
                continue;
            }
            const binary = await entry.async("uint8array");
            const runnable = decodeIfRunnable(path, binary);
            if (runnable !== undefined) {
                runnableFiles.push(runnable);
            }
        }
    } else {
        const pathname = new URL(url).pathname;
        const name = decodeURIComponentSafe(lastSegment(pathname));
        const runnable = decodeIfRunnable(name, bytes);
        if (runnable !== undefined) {
            runnableFiles.push(runnable);
        }
    }

    const host = new URL(url).hostname;
    const run = (runnable: RunnableFile): void => {
        context.runTrs80File(runnable.trs80File, modelType, basicLevel);
        context.panelManager.close();
        logEvent(context.analytics, "run_link", {
            "value": runnable.path,
            "host": host,
        });
    };

    if (runnableFiles.length === 0) {
        reportError("This file doesn't contain a program this emulator can run.", url);
    } else if (runnableFiles.length === 1) {
        run(runnableFiles[0]);
    } else {
        runnableFiles.sort((a, b) => a.path.localeCompare(b.path, undefined,
            {numeric: true, sensitivity: "base"}));
        showPicker(comment, runnableFiles, run);
    }
}

/**
 * Decode a URL component, returning it unchanged if it's malformed.
 */
function decodeURIComponentSafe(s: string): string {
    try {
        return decodeURIComponent(s);
    } catch (e) {
        return s;
    }
}

/**
 * Open a dialog box listing the runnable files. Clicking one closes the dialog and runs it.
 */
function showPicker(comment: string, runnableFiles: RunnableFile[], run: (runnable: RunnableFile) => void): void {
    // Title comes from the zip comment, e.g. "Name [h E W] for Model I (CMD) - Author (1981)|Download",
    // or "Name for Level 1 Model I (BAS) - ...".
    let title = comment;
    const modelMatch = / for (Level \d+ )?Model /.exec(title);
    if (modelMatch !== null) {
        title = title.substring(0, modelMatch.index);
    } else {
        const barIndex = title.indexOf("|");
        if (barIndex >= 0) {
            title = title.substring(0, barIndex);
        }
    }
    title = title.trim();
    if (title === "") {
        title = "Choose a Program";
    }

    const content = document.createElement("div");

    const intro = document.createElement("div");
    intro.classList.add("run-link-picker-intro");
    intro.innerText = `This file has ${runnableFiles.length} programs. Choose one to run.`;
    content.append(intro);

    const list = document.createElement("div");
    list.classList.add("run-link-picker-list");
    content.append(list);

    const dialog = new DialogBox(title, content, "run-link-picker");

    for (const runnable of runnableFiles) {
        const button = document.createElement("button");
        button.innerText = runnable.path;
        button.addEventListener("click", () => {
            dialog.close();
            run(runnable);
        });
        list.append(button);
    }
}
