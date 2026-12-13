import {describe, expect, it} from "vitest";
import {rewordForPage} from "./ErrorText.js";

describe("rewordForPage", () => {
    it("replaces the command line's --force with what the page offers", () => {
        expect(rewordForPage("DOCS/A.TXT can't be deleted without --force (it's read-only)."))
            .to.equal("DOCS/A.TXT can't be deleted until its Read-only or System attribute is cleared (it's read-only).");
    });

    it("drops the note about where the run-wide --force goes", () => {
        expect(rewordForPage("\"A.TXT\" is read-only or a system file, so it can't be deleted without --force " +
            "(which goes before the first command)."))
            .to.equal("\"A.TXT\" is read-only or a system file, so it can't be deleted until its Read-only or System " +
                "attribute is cleared.");
    });

    it("leaves other messages alone", () => {
        expect(rewordForPage("No room.")).to.equal("No room.");
    });
});
