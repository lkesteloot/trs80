import {describe, expect, it} from "vitest";
import {
    type DmkFloppyDisk, formatTrsdosDataDisk, TRSDOS_FORMAT_DOSES, trsdosFormatDosToString,
} from "trs80-base";
import {
    type BootModel, loadMontezumaSystemDisk, loadSystemDiskTemplate, SYSTEM_DISK_TEMPLATES,
} from "trs80-disk";
import {NODE_TEMPLATES} from "./disk/NodeTemplates.js";
import {floppyToInfoJson} from "./info.js";

/**
 * Make the JSON that "info --json" gives for a floppy, with no details.
 */
function infoOf(floppy: DmkFloppyDisk) {
    return floppyToInfoJson(floppy, false, undefined);
}

describe("info --json for TRSDOS-family data disks", () => {
    // TRSDOS 2.3, 1.3 and 6.2 name their model; an LDOS 5.3 disk says it only by its density, so that's a guess.
    const expected = new Map<string, {model: BootModel, guessed: boolean}>([
        ["TRSDOS 2.3", {model: 1, guessed: false}],
        ["TRSDOS 1.3", {model: 3, guessed: false}],
        ["LDOS 5.3", {model: 3, guessed: true}],
        ["TRSDOS 6.2", {model: 4, guessed: false}],
        ["LS-DOS 6.3", {model: 4, guessed: false}],
    ]);

    for (const dos of TRSDOS_FORMAT_DOSES) {
        const name = trsdosFormatDosToString(dos);
        it(`gives the family, versions, model and systemDisk false for a ${name} data disk`, () => {
            const floppy = formatTrsdosDataDisk({dos, cylinders: 40, sides: 1});
            if (typeof floppy === "string") {
                throw new Error(floppy);
            }
            const json = infoOf(floppy);
            const os = json.os!;
            expect(os).to.not.be.null;
            expect(os.family).to.be.a("string").and.not.equal("");
            expect(os.name.startsWith(os.family!)).to.equal(true);
            expect(os.versions).to.be.an("array");
            expect(os.systemDisk).to.equal(false);
            expect({model: json.model!.number, guessed: json.model!.guessed}).to.eql(expected.get(name));
        });
    }
});

describe("info --json for system disk templates", () => {
    const expected = new Map<string, {family: string, model: BootModel, guessed: boolean}>([
        ["trsdos-2.3-model1", {family: "TRSDOS", model: 1, guessed: false}],
        ["trsdos-1.3-model3", {family: "TRSDOS", model: 3, guessed: false}],
        ["ldos-5.3.1-model1", {family: "LDOS", model: 1, guessed: false}],
        ["ldos-5.3.1-model3", {family: "LDOS", model: 3, guessed: true}],
        ["trsdos-6.2.1-model4", {family: "TRSDOS", model: 4, guessed: false}],
        ["lsdos-6.3.1-model4", {family: "LS-DOS", model: 4, guessed: false}],
    ]);

    for (const template of SYSTEM_DISK_TEMPLATES) {
        it(`says that ${template.name} is a system disk for model ${template.model}`, () => {
            const json = infoOf(loadSystemDiskTemplate(NODE_TEMPLATES, template));
            const want = expected.get(template.name)!;
            expect(json.os).to.not.be.null;
            expect(json.os!.family).to.equal(want.family);
            expect(json.os!.versions).to.include(template.version);
            expect(json.os!.systemDisk).to.equal(true);
            expect(json.model!.number).to.equal(want.model);
            expect(json.model!.guessed).to.equal(want.guessed);
        });
    }

    it("gives no TRSDOS-family fields for the Montezuma CP/M system disk", () => {
        const json = infoOf(loadMontezumaSystemDisk(NODE_TEMPLATES));
        expect(json.os).to.not.be.null;
        expect(json.os!.family).to.be.undefined;
        expect(json.os!.versions).to.be.undefined;
        expect(json.os!.systemDisk).to.be.undefined;
        expect(json.model!.number).to.equal(4);
        expect(json.model!.guessed).to.equal(false);
    });
});
