import {type FileRow, filterRows, omitHiddenRows} from "./FileRows.js";

// Moving around the folders of an MNFS disk. A folder is named by its path with no "/" at either end, such as
// "DOCS/LETTERS", and "" is the top level. These are pure functions of the rows (see getFileRows() with its folders
// on), so that the pages can share them and they can be tested.

/**
 * The text that every path inside a folder starts with.
 *
 * @param folder the folder's path, or "" for the top level.
 * @returns the folder's path with a "/" after it, or "" for the top level.
 */
export function folderPrefix(folder: string): string {
    return folder === "" ? "" : folder + "/";
}

/**
 * The folder that holds a folder.
 *
 * @param folder the folder's path, or "" for the top level.
 * @returns its parent's path, which is "" for a folder at the top level and for the top level itself.
 */
export function parentFolder(folder: string): string {
    return folder.substring(0, Math.max(0, folder.lastIndexOf("/")));
}

/**
 * The parts of a folder's path, outermost first.
 *
 * @param folder the folder's path, or "" for the top level.
 * @returns the names, such as ["DOCS", "LETTERS"], or none for the top level.
 */
export function folderParts(folder: string): string[] {
    return folder === "" ? [] : folder.split("/");
}

/**
 * Whether one path starts with another, ignoring case, as MNFS names do.
 *
 * @param text the path.
 * @param prefix the start to look for.
 */
function startsWithIgnoreCase(text: string, prefix: string): boolean {
    return text.substring(0, prefix.length).toLowerCase() === prefix.toLowerCase();
}

/**
 * The path of a folder row, without its trailing "/".
 *
 * @param row a folder row.
 */
export function folderPathOf(row: FileRow): string {
    return row.fullName.replace(/\/+$/, "");
}

/**
 * Find the folder to show when the one that was showing may be gone (after an undo, a rename, or a format): the
 * folder itself if it's on the disk, and otherwise its nearest ancestor that is. The result is spelled as the disk
 * spells it, so a folder that was renamed to a different case is still found.
 *
 * @param everyRow all the disk's rows, system and hidden ones too, with its folders.
 * @param folder the folder that was showing.
 * @returns the folder's path, which is "" if none of it is left.
 */
export function resolveFolder(everyRow: readonly FileRow[], folder: string): string {
    let resolved = "";
    for (const part of folderParts(folder)) {
        const wanted = (folderPrefix(resolved) + part).toLowerCase();
        const found = everyRow.find(row => row.isFolder && folderPathOf(row).toLowerCase() === wanted);
        if (found === undefined) {
            break;
        }
        resolved = folderPathOf(found);
    }
    return resolved;
}

/**
 * A row's name relative to a folder that holds it, directly or not: "A.TXT" for DOCS/A.TXT in DOCS, and
 * "LETTERS/A.BAS" for DOCS/LETTERS/A.BAS. A folder's name keeps its trailing "/".
 *
 * @param row the row.
 * @param folder the folder's path, or "" for the top level.
 * @returns the name, or the row's whole name if the folder doesn't hold it.
 */
export function relativeName(row: FileRow, folder: string): string {
    const prefix = folderPrefix(folder);
    return startsWithIgnoreCase(row.fullName, prefix) ? row.fullName.substring(prefix.length) : row.fullName;
}

/**
 * The rows to list for an MNFS disk's current folder. With no filter, they're what the folder holds directly: its
 * folders (all of them, empty or not) and then its files, each in the disk's order. With a filter, they're the
 * folders and files anywhere below it whose names match, with the names taken relative to the folder (so "*.BAS"
 * finds LETTERS/A.BAS, and a name without a "/" matches the last part), again with the folders first.
 *
 * @param rows the rows to choose from, with the system and deleted files that the page is showing, and the folders.
 * @param folder the current folder's path, or "" for the top level.
 * @param filter the filter text, or "" for none.
 * @param showHidden whether hidden rows are wanted.
 */
export function listFolder(rows: readonly FileRow[], folder: string, filter: string, showHidden: boolean): FileRow[] {
    const prefix = folderPrefix(folder);
    const below = omitHiddenRows(rows as FileRow[], showHidden)
        .filter(row => row.fullName.length > prefix.length && startsWithIgnoreCase(row.fullName, prefix));

    const hasFilter = filter.trim() !== "";
    const chosen = hasFilter ? filterRows(below, filter, folder) :
        below.filter(row => row.parentPath.toLowerCase() === folder.toLowerCase());

    // The sort is stable, so each kind keeps the disk's order.
    return [...chosen.filter(row => row.isFolder), ...chosen.filter(row => !row.isFolder)];
}

/**
 * Add what's below each selected folder to the selected rows, so that a folder stands for everything in it, as
 * extracting and dragging out take it.
 *
 * @param candidates the rows that a folder brings: the live files and folders of the disk. A folder's contents are the
 * rows whose names start with its name.
 * @param selected the selected rows.
 * @returns the selected rows, each followed by what's below it if it's a folder, with no row twice.
 */
export function expandFolderRows(candidates: readonly FileRow[], selected: readonly FileRow[]): FileRow[] {
    const result: FileRow[] = [];
    const seen = new Set<string>();
    const add = (row: FileRow): void => {
        if (!seen.has(row.fullName)) {
            seen.add(row.fullName);
            result.push(row);
        }
    };

    for (const row of selected) {
        add(row);
        if (row.isFolder) {
            for (const candidate of candidates) {
                if (candidate.fullName.length > row.fullName.length && candidate.fullName.startsWith(row.fullName)) {
                    add(candidate);
                }
            }
        }
    }
    return result;
}

/**
 * Drop the rows that are inside another of the rows that's a folder, since the folder takes them along.
 *
 * @param rows the rows.
 * @returns the rows that aren't below any folder among them, in their order.
 */
export function withoutNestedRows(rows: readonly FileRow[]): FileRow[] {
    const folders = rows.filter(row => row.isFolder).map(row => folderPathOf(row) + "/");
    return rows.filter(row => !folders.some(folder => row.fullName.length > folder.length &&
        startsWithIgnoreCase(row.fullName, folder)));
}

/**
 * Why rows can't be moved into a folder, or undefined if they can.
 *
 * @param rows the rows to move.
 * @param target the folder to move them into, or "" for the top level.
 */
export function moveProblem(rows: readonly FileRow[], target: string): string | undefined {
    rows = withoutNestedRows(rows);
    for (const row of rows) {
        if (!row.isFolder) {
            continue;
        }
        const path = folderPathOf(row);
        if (target.toLowerCase() === path.toLowerCase() || startsWithIgnoreCase(target, path + "/")) {
            return "A folder can't be moved into itself.";
        }
    }
    if (rows.every(row => row.parentPath.toLowerCase() === target.toLowerCase())) {
        return "It's already in that folder.";
    }
    return undefined;
}

/**
 * The rows that moving into a folder changes: those that aren't in it already. A row that's inside a folder that's
 * also being moved isn't listed, since it goes along with the folder.
 *
 * @param rows the rows to move.
 * @param target the folder to move them into, or "" for the top level.
 */
export function rowsToMove(rows: readonly FileRow[], target: string): FileRow[] {
    return withoutNestedRows(rows).filter(row => row.parentPath.toLowerCase() !== target.toLowerCase());
}

/**
 * Whether deleting some rows would leave a folder among them with something in it, which can't be removed.
 *
 * @param candidates every live row of the disk, system and hidden ones too, with its folders.
 * @param selected the rows to delete.
 * @returns the first selected folder that has something in it that isn't also selected, or undefined if there's none.
 */
export function folderLeftFull(candidates: readonly FileRow[], selected: readonly FileRow[]): FileRow | undefined {
    const names = new Set(selected.map(row => row.fullName.toLowerCase()));
    return selected.find(row => row.isFolder && candidates.some(candidate =>
        candidate.fullName.length > row.fullName.length && startsWithIgnoreCase(candidate.fullName, row.fullName) &&
        !names.has(candidate.fullName.toLowerCase())));
}
