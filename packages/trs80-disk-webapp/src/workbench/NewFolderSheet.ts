import {el, makeButton} from "../core/Dom.js";
import {Sheet} from "./Sheet.js";

/**
 * Show the sheet that asks for the name of a new folder on an MNFS disk.
 *
 * @param diskName the disk's name, for the title.
 * @param onChoose called with the path that the user typed, after the sheet closes. The folder is made inside the
 * folder that the path names, so "DOCS/LETTERS" needs DOCS to exist.
 */
export function openNewFolderSheet(diskName: string, onChoose: (path: string) => void): void {
    const input = el("input");
    input.type = "text";
    input.placeholder = "DOCS/LETTERS";
    input.spellcheck = false;
    input.setAttribute("aria-label", "Folder path");
    const createButton = makeButton("Create", () => create(), "primary");
    createButton.disabled = true;
    const sheet: Sheet = new Sheet({
        title: "New folder on " + diskName,
        subtitle: "Use a / to make it inside another folder, which has to exist.",
        content: el("div", "", input),
        buttons: [makeButton("Cancel", () => sheet.close()), createButton],
    });

    /**
     * Close the sheet and report the path, if there is one.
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
