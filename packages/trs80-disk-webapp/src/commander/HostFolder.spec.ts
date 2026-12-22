import {makeBlankHdvHardDisk} from "trs80-base";
import {describe, expect, it} from "vitest";
import {looksLikeDiskImage} from "./HostFolder.js";
import {archiveItems, ItemKind, yourFilesItems} from "./Items.js";

/**
 * A file that holds a small, blank HDV hard disk image.
 *
 * @param name the file's name.
 */
function hardDiskFile(name: string): File {
    const hardDisk = makeBlankHdvHardDisk({heads: 1, cylinders: 40, date: new Date(2026, 11, 22)});
    return new File([hardDisk.binary as BlobPart], name);
}

describe("looksLikeDiskImage", () => {
    it("goes by the extension if there is one, ignoring case", async () => {
        expect(await looksLikeDiskImage("disk.DMK", new File(["x"], "disk.DMK"))).to.equal(true);
        expect(await looksLikeDiskImage("disk.dmk.gz", new File(["x"], "disk.dmk.gz"))).to.equal(true);
        expect(await looksLikeDiskImage("notes.txt", new File(["x"], "notes.txt"))).to.equal(false);
    });

    it("recognizes a hard disk image with no extension by its header", async () => {
        expect(await looksLikeDiskImage("hard4-0", hardDiskFile("hard4-0"))).to.equal(true);
    });

    it("ignores dots in the folders of a ZIP's path", async () => {
        expect(await looksLikeDiskImage("FreHD v1.0/hard4-0", hardDiskFile("hard4-0"))).to.equal(true);
    });

    it("takes other files with no extension as ordinary files", async () => {
        expect(await looksLikeDiskImage("README", new File(["Read me."], "README"))).to.equal(false);
        expect(await looksLikeDiskImage("EMPTY", new File([], "EMPTY"))).to.equal(false);
    });

    it("takes a file that can't be read as an ordinary file", async () => {
        const file = {slice: () => ({arrayBuffer: () => Promise.reject(new Error("gone"))})} as unknown as File;
        expect(await looksLikeDiskImage("hard4-0", file)).to.equal(false);
    });
});

describe("host file items", () => {
    it("marks the disk images in Your files and in a ZIP", async () => {
        const files = new Map([["LDOS531", hardDiskFile("LDOS531")], ["README", new File(["Read me."], "README")]]);
        for (const items of [await yourFilesItems(files), await archiveItems(files)]) {
            const marks = items.flatMap(item => item.kind === ItemKind.HOST_FILE ? [[item.name, item.isDiskImage]] : []);
            expect(marks).to.eql([["LDOS531", true], ["README", false]]);
        }
    });
});
