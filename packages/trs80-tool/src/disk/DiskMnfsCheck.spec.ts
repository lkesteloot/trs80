import {fileURLToPath} from "url";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {setColorLevel} from "../colors.js";
import {disk} from "./disk.js";
import type {CheckResultJson, DiskCommandJson, DiskRunJson} from "./DiskJson.js";

/**
 * The pathname of one of the MNFS package's images, in the testdata of trs80-base.
 *
 * @param name the image's group and name, such as "populated/tree-720".
 */
function fixture(name: string): string {
    return fileURLToPath(new URL(`../../../trs80-base/testdata/mnfs/fixtures/${name}.dmk.gz`, import.meta.url));
}

describe("disk check on an MNFS volume", () => {
    beforeEach(() => {
        setColorLevel("off");
        process.exitCode = undefined;
    });

    afterEach(() => {
        process.exitCode = undefined;
    });

    /**
     * Run the "disk" command on an image with these words after it, and return what it printed.
     */
    async function runDisk(image: string, ...words: string[]): Promise<string[]> {
        const spy = vi.spyOn(console, "log").mockImplementation(() => {});
        try {
            await disk([fixture(image), ...words]);
            return spy.mock.calls.map(args => args.join(" "));
        } finally {
            spy.mockRestore();
        }
    }

    /**
     * Run "disk --json check" on an image and return the check's result.
     */
    async function runJson(image: string): Promise<CheckResultJson> {
        const lines = await runDisk(image, "--json", "check");
        expect(lines.length).to.equal(1);
        const run = JSON.parse(lines[0]) as DiskRunJson;
        const command = run.commands[0] as DiskCommandJson & {result: CheckResultJson};
        expect(command.name).to.equal("check");
        expect(command.error).to.equal(undefined);
        return command.result;
    }

    it("says that a clean volume is clean", async () => {
        const lines = await runDisk("populated/tree-720", "check");
        expect(lines[0]).to.equal("Verdict: clean.");
        // A clean MNFS volume can be written, so there's no reason to say it can't.
        expect(lines.filter(line => line.startsWith("Read-only: "))).to.have.length(0);
        expect(lines.some(line => line.includes("Damage:"))).to.equal(false);

        const result = await runJson("populated/tree-720");
        expect(result.verdict).to.equal("clean");
        expect(result.findings).to.eql([]);
        expect(result.writable).to.equal(true);
        expect(result.readOnlyReason).to.equal(undefined);
    });

    it("says that a dangling entry is repairable, and names it", async () => {
        const lines = await runDisk("damaged/dangling-entry", "check");
        expect(lines[0]).to.equal("Verdict: repairable (the damage can be repaired without guessing, but repairing " +
            "MNFS isn't supported yet).");
        expect(lines[1]).to.equal("Damage:");
        expect(lines[2]).to.match(/^ {2}The entry \/EMPTYDIR\/GONE\.TXT names inode \d+, which is free\.$/);

        const result = await runJson("damaged/dangling-entry");
        expect(result.verdict).to.equal("repairable");
        expect(result.findings.length).to.equal(1);
        expect(result.findings[0].kind).to.equal("mnfs-dangling");
        expect(result.findings[0].severity).to.equal("damage");
        expect(result.findings[0].files).to.eql(["EMPTYDIR/GONE.TXT"]);
        expect(result.findings[0].granules).to.eql([]);
    });

    it("says that a broken overflow chain is repairable, with the clusters it leaked", async () => {
        const result = await runJson("damaged/chain-loop");
        expect(result.verdict).to.equal("repairable");
        expect(result.findings.map(finding => finding.kind)).to.eql(["mnfs-torn", "mnfs-leak"]);
    });

    it("says that a size past the extents is damaged", async () => {
        const lines = await runDisk("damaged/size-past-extents", "check");
        expect(lines[0]).to.equal("Verdict: damaged (some problems need a person's judgement).");
        expect((await runJson("damaged/size-past-extents")).verdict).to.equal("damaged");
    });

    it("reports a warning as a note, and calls the volume clean", async () => {
        const lines = await runDisk("damaged/rename-intent-left-behind", "check");
        expect(lines[0]).to.equal("Verdict: clean.");
        expect(lines[1]).to.equal("Notes:");

        const result = await runJson("damaged/rename-intent-left-behind");
        expect(result.verdict).to.equal("clean");
        expect(result.findings.length).to.equal(1);
        expect(result.findings[0].kind).to.equal("mnfs-warning-stale-rename");
        expect(result.findings[0].severity).to.equal("note");
    });
});
