import {el, makeButton} from "../core/Dom.js";
import {Sheet} from "./Sheet.js";

/**
 * Show the sheet that asks for the name of a new folder on an MNFS disk.
 *
 * @param diskName the disk's name, for the title.
 * @param folder the folder that the new one is made in, such as "DOCS", or "" for the top level.
 * @param onChoose called with the name that the user typed, after the sheet closes. It's relative to the folder, and
 * may be a path, so "A/B" needs A to exist in the folder already.
 */
export function openNewFolderSheet(diskName: string, folder: string, onChoose: (name: string) => void): void {
    const input = el("input");
    input.type = "text";
    input.placeholder = "LETTERS";
    input.spellcheck = false;
    input.setAttribute("aria-label", "Folder name");
    const createButton = makeButton("Create", () => create(), "primary");
    createButton.disabled = true;
    const sheet: Sheet = new Sheet({
        title: folder === "" ? "New folder on " + diskName : "New folder in " + folder,
        subtitle: "Use a / to make it inside another folder, which has to exist.",
        content: el("div", "", input),
        buttons: [makeButton("Cancel", () => sheet.close()), createButton],
    });

    /**
     * Close the sheet and report the name, if there is one.
     */
    const create = (): void => {
        const path = input.value.trim();
        if (path !== "") {
            sheet.close();
            onChoose(path);
        }
    };

    input.addEventListener("input", () => {
        createButton.disabled = input.value.trim() === "";
    });
    input.addEventListener("keydown", event => {
        if (event.key === "Enter") {
            event.preventDefault();
            create();
        }
    });
    sheet.open();
    input.focus();
}
