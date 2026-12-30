import {describe, expect, it} from "vitest";
import {CPM_FORMATS, type CpmLayout, decodeCpmWithLayout, Cpm, decodeCpm} from "./Cpm.js";
import {makeCpmTestDisk, type CpmTestDiskOptions, type CpmTestFile} from "./CpmTestDisk.js";
import {
    CPM_VERIFIED_LAYOUTS,
    type CpmVerifiedLayout,
    CpmWriteBlockerKind,
    describeCpmWithPreset,
    evaluateCpmWriteGate,
    findCpmLayoutsForGeometry,
    findCpmVerifiedLayout,
    findCpmVerifiedLayoutById,
    formatCpmPresetTable,
    isMontezumaPreset,
    makeCpmLayout,
} from "./CpmWriteGate.js";
import {CpmWriter} from "./CpmWriter.js";
import {decodeDmkFloppyDisk} from "./DmkFloppyDisk.js";
import {Density, SectorPosition} from "./FloppyDisk.js";
import {decodeFloppyFileSystem} from "./FloppyFileSystem.js";
import {SectorOverlay} from "./SectorOverlay.js";
import {decodeTrsdos} from "./Trsdos.js";

// A banner that names a BIOS that didn't use skew 4, so that detection has no skew doubt.
const BANNER = "Model 4 64K System CP/M 2.2 v2.32";

/**
 * Several files of different sizes, which fit on every layout.
 */
function makeFiles(): CpmTestFile[] {
    return [
        {name: "A.TXT", contents: new TextEncoder().encode("Hello, world.\r\n".repeat(70))},
        {name: "B.BIN", contents: Uint8Array.from({length: 3000}, (_, i) => (i*7 + 2) & 0xFF)},
        {name: "D.DAT", contents: Uint8Array.from({length: 5000}, (_, i) => (i*31 + 3 + (i >> 7)*5) & 0xFF)},
    ];
}

/**
 * The options for a layout's test disk that give a system format Montezuma's banner, which only Montezuma's presets
 * support.
 *
 * @param layout the layout.
 * @param always whether to give the banner to a data format too.
 */
function bannerOptions(layout: CpmVerifiedLayout, always = false): CpmTestDiskOptions {
    if (!isMontezumaPreset(layout)) {
        return {};
    }
    return {banner: layout.reservedTracks > 0 || always ? BANNER : ""};
}

describe("CP/M presets", () => {
    it("have a unique id each, in the form that --cpm-format takes", () => {
        const ids = CPM_VERIFIED_LAYOUTS.map(layout => layout.id);
        expect(new Set(ids).size).to.equal(ids.length);
        expect(ids).to.have.length(34);
        for (const id of ids) {
            expect(id).to.match(/^(mm|lb|holmes|cpm3|sb|lnw|osb|tv|zenith)-[a-z0-9.-]+$/);
        }
    });

    it("are found by id, in any case", () => {
        expect(findCpmVerifiedLayoutById("mm-system")?.name).to.equal("Standard system");
        expect(findCpmVerifiedLayoutById("MM-DS-Data")?.name).to.equal("Standard DS data");
        expect(findCpmVerifiedLayoutById("  mm-1.42-ds-system ")?.reservedTracks).to.equal(4);
        expect(findCpmVerifiedLayoutById("mm-nothing")).to.equal(undefined);
    });

    it("make a table with a header, a heading for each system, and a row for each", () => {
        const lines = formatCpmPresetTable();
        expect(lines[0]).to.match(/^ {2}Name +Format +Sides +Cylinders +Sectors +Capacity$/);

        // The headings, in the order of the table, each followed by its rows and then a blank line.
        const systems = Array.from(new Set(CPM_VERIFIED_LAYOUTS.map(layout => layout.system)));
        expect(systems).to.have.length(10);
        expect(lines.filter(line => line !== "" && !line.startsWith(" "))).to.eql(systems);
        expect(lines.filter(line => line === "")).to.have.length(systems.length);
        expect(lines).to.have.length(1 + systems.length*2 + CPM_VERIFIED_LAYOUTS.length);
        expect(lines[1]).to.equal("");
        expect(lines[2]).to.equal("Montezuma Micro CP/M 2.2 (Model 4)");
        expect(lines[3]).to.match(/^ {2}mm-system +Standard system +1 +40 +18 × 256 +170K$/);
        expect(lines[4]).to.match(/^ {2}mm-data +Standard data +1 +40 +10 × 512 +200K$/);

        // Every id is in one row, under its own system, and the columns line up.
        for (const layout of CPM_VERIFIED_LAYOUTS) {
            const matches = lines.filter(line => line.startsWith(`  ${layout.id} `));
            expect(matches, layout.id).to.have.length(1);
            expect(lines.lastIndexOf(layout.system), layout.id).to.be.lessThan(lines.indexOf(matches[0]));
        }
        const sidesColumn = lines[0].indexOf("Sides") + "Sides".length;
        for (const line of lines.filter(line => line.startsWith("  "))) {
            expect(line[sidesColumn - 1], line).to.match(/\d|s/);
        }
        expect(lines.filter(line => line.includes("lb-m2-ds-system"))[0]).to.match(
            /^ {2}lb-m2-ds-system +Lifeboat 2\.24A, Aton DS +2 +77 +8 × 1024 +1216K$/);
        expect(lines.filter(line => line.includes("lb-system"))[0]).to.match(
            /^ {2}lb-system +35-track system +1 +35 +18 × 128 +72K$/);
    });

    describe("makeCpmLayout", () => {
        for (const layout of CPM_VERIFIED_LAYOUTS) {
            it(`reads a ${layout.id} disk as ${layout.id}, with its files`, () => {
                const files = makeFiles();
                const disk = makeCpmTestDisk(layout, files, bannerOptions(layout));
                const cpmLayout = makeCpmLayout(layout, disk.getGeometry());
                expect(typeof cpmLayout).to.not.equal("string");
                if (typeof cpmLayout === "string") {
                    return;
                }

                const cpm = decodeCpmWithLayout(disk, cpmLayout, false);
                expect(findCpmVerifiedLayout(cpm)?.id).to.equal(layout.id);
                const entries = cpm.getDirEntries(true);
                expect(entries.map(entry => entry.getFilename("."))).to.eql(files.map(file => file.name));
                for (const [i, entry] of entries.entries()) {
                    expect(cpm.readFile(entry).subarray(0, files[i].contents.length)).to.eql(files[i].contents);
                }
            });
        }

        it("gives the same layout as detection where detection is sure", () => {
            for (const layout of CPM_VERIFIED_LAYOUTS) {
                const disk = makeCpmTestDisk(layout, makeFiles(), bannerOptions(layout, true));
                const detected = decodeCpm(disk, false);
                expect(detected).to.not.equal(undefined);
                if (detected === undefined || findCpmVerifiedLayout(detected)?.id !== layout.id) {
                    // Some layouts read equally well as others, so detection may choose another.
                    continue;
                }
                const named = makeCpmLayout(layout, disk.getGeometry());
                expect(typeof named).to.not.equal("string");
                if (typeof named !== "string") {
                    expect(decodeCpmWithLayout(disk, named, false).sameLayout(detected)).to.equal(true);
                }
            }
        });

        it("says why an image can't hold the layout", () => {
            const standard = findCpmVerifiedLayoutById("mm-system")!;
            const data = findCpmVerifiedLayoutById("mm-data")!;
            const doubleSided = findCpmVerifiedLayoutById("mm-ds-system")!;
            const disk = makeCpmTestDisk(standard, makeFiles(), {banner: BANNER});

            expect(makeCpmLayout(data, disk.getGeometry())).to.equal("the image's sectors are 256 bytes, not 512");
            expect(makeCpmLayout(doubleSided, disk.getGeometry())).to.equal("the image has only one side");

            const dataDisk = makeCpmTestDisk(data, makeFiles());
            const extended = findCpmVerifiedLayoutById("mm-ext-system")!;
            expect(typeof makeCpmLayout(extended, dataDisk.getGeometry())).to.equal("object");
            expect(makeCpmLayout(standard, dataDisk.getGeometry())).to.equal("the image's sectors are 512 bytes, not 256");
        });

        it("reads an image with more cylinders than the layout, using only the layout's", () => {
            const layout = findCpmVerifiedLayoutById("mm-system")!;
            const disk = makeCpmTestDisk(layout, makeFiles(), {banner: BANNER, cylinderCount: 41});
            const cpmLayout = makeCpmLayout(layout, disk.getGeometry());
            if (typeof cpmLayout === "string") {
                throw new Error(cpmLayout);
            }
            const cpm = decodeCpmWithLayout(disk, cpmLayout, false);
            expect(cpm.cylinderCount).to.equal(40);
            expect(findCpmVerifiedLayout(cpm)?.id).to.equal("mm-system");
            expect(cpm.getDirEntries(true)).to.have.length(3);
        });

        it("lists the presets that an image can hold", () => {
            const layout = findCpmVerifiedLayoutById("mm-data")!;
            const disk = makeCpmTestDisk(layout, makeFiles());
            expect(findCpmLayoutsForGeometry(disk.getGeometry()).map(preset => preset.id)).to.eql(
                ["mm-data", "mm-80-data", "mm-ext-system", "mm-ext-80-system", "sb-system"]);
        });

        it("refuses a layout whose sectors are numbered from another number", () => {
            const disk = makeCpmTestDisk(findCpmVerifiedLayoutById("mm-data")!, makeFiles());
            expect(makeCpmLayout(findCpmVerifiedLayoutById("holmes-system")!, disk.getGeometry()))
                .to.equal("the image's sectors are numbered from 1, not 0");
        });
    });

    describe("decodeFloppyFileSystem with a named layout", () => {
        it("reads a disk with an empty directory that detection doesn't recognize", () => {
            // A system format whose first sector looks like a directory isn't a blank Montezuma disk.
            const layout = findCpmVerifiedLayoutById("mm-system")!;
            const disk = makeCpmTestDisk(layout, [], {noBootSector: true});
            expect(decodeFloppyFileSystem(disk)).to.equal(undefined);

            const cpmLayout = makeCpmLayout(layout, disk.getGeometry());
            if (typeof cpmLayout === "string") {
                throw new Error(cpmLayout);
            }
            const cpm = decodeFloppyFileSystem(disk, false, {cpmLayout});
            expect(cpm).to.be.instanceOf(Cpm);
            expect(findCpmVerifiedLayout(cpm as Cpm)?.id).to.equal("mm-system");
        });

        it("reads a disk with the named layout even when detection finds something else", () => {
            // A two-sided disk named as one-sided reads as that, though detection says two sides.
            const doubleSided = findCpmVerifiedLayoutById("mm-ds-data")!;
            const disk = makeCpmTestDisk(doubleSided, makeFiles());
            expect((decodeFloppyFileSystem(disk) as Cpm).allocationSides).to.equal(2);

            const oneSide = findCpmVerifiedLayoutById("mm-data")!;
            const cpmLayout = makeCpmLayout(oneSide, disk.getGeometry());
            if (typeof cpmLayout === "string") {
                throw new Error(cpmLayout);
            }
            const cpm = decodeFloppyFileSystem(disk, false, {cpmLayout}) as Cpm;
            expect(cpm.allocationSides).to.equal(1);
            expect(decodeTrsdos(disk)).to.equal(undefined);
        });
    });

    describe("in the write gate's messages", () => {
        it("suggests the presets that an unsupported layout's image can hold", () => {
            const layout = findCpmVerifiedLayoutById("mm-system")!;
            const disk = makeCpmTestDisk(layout, makeFiles(), {banner: BANNER, cylinderCount: 35});
            const cpm = decodeCpm(disk, true)!;
            const gate = evaluateCpmWriteGate(cpm);
            const blocker = gate.blockers.find(b => b.kind === CpmWriteBlockerKind.UNSUPPORTED_LAYOUT)!;
            expect(blocker.message).to.contain("--cpm-format");
            expect(blocker.message).to.contain("mm-system");
            expect(blocker.message).to.not.contain("mm-data");
        });

        it("names the preset of each reading in a doubt, and the one in use", () => {
            const layout = findCpmVerifiedLayoutById("mm-system")!;
            // No banner, a short first file, and no 0xE5 fill for the files to take in, so skew 2 and skew 4 read
            // equally well.
            const files: CpmTestFile[] = [
                {name: "HELLO.TXT", contents: new TextEncoder().encode("Hello, world.\r\n")},
                {name: "DATA.BIN", contents: Uint8Array.from({length: 5000}, (_, i) => (i*7) & 0xFF)},
            ];
            const cpm = decodeCpm(makeCpmTestDisk(layout, files, {dataFill: 0}), true)!;
            const gate = evaluateCpmWriteGate(cpm);
            const blocker = gate.blockers.find(b => b.kind === CpmWriteBlockerKind.LAYOUT_DOUBT)!;
            expect(blocker.message).to.contain("skew 4 (mm-1.26-system)");
            expect(blocker.message).to.contain("The reading in use is mm-system; --cpm-format settles it.");
        });
    });

    it("describes a disk with its preset, when it has one", () => {
        const layout = findCpmVerifiedLayoutById("mm-system")!;
        const cpm = decodeCpm(makeCpmTestDisk(layout, makeFiles(), {banner: BANNER}), false)!;
        expect(describeCpmWithPreset(cpm)).to.equal("Montezuma Micro CP/M BIOS 2.32, Standard system (mm-system)");
    });
});

describe("other makers' disks", () => {
    /**
     * A layout that isn't a preset, for making a disk that we read and don't write.
     */
    const readOnlyLayout = (formatName: string, skew: number, density: Density, sectorSize: number, sectorsPerTrack: number,
                            reservedTracks: number, dsm: number, blockSize: number, dirEntries: number): CpmVerifiedLayout =>
        ({id: "test", name: "Test", formatName, system: "Test", density, skew, sectorSize, sectorsPerTrack, sides: 1,
            cylinders: 40, reservedTracks, dsm, blockSize, dirEntries});

    for (const layout of [
        readOnlyLayout("Xerox", 5, Density.SINGLE, 128, 18, 3, 82, 1024, 32),
        readOnlyLayout("Zenith", 1, Density.SINGLE, 256, 10, 3, 91, 1024, 64),
        readOnlyLayout("Chuck Sites", 1, Density.DOUBLE, 256, 18, 3, 82, 2048, 64),
    ]) {
        it(`reads a ${layout.formatName} disk, ${layout.sectorsPerTrack} × ${layout.sectorSize}, and doesn't write it`, () => {
            const files = makeFiles();
            const cpm = decodeCpm(makeCpmTestDisk(layout, files), true)!;
            expect(cpm.nameAndVersion).to.equal(`${layout.formatName} CP/M`);
            expect(cpm.blockCount - 1).to.equal(layout.dsm);
            for (const [i, entry] of cpm.getDirEntries(true).entries()) {
                expect(entry.getFilename(".")).to.equal(files[i].name);
                expect(cpm.readFile(entry).subarray(0, files[i].contents.length)).to.eql(files[i].contents);
            }
            expect(evaluateCpmWriteGate(cpm).blockers.map(blocker => blocker.kind))
                .to.eql([CpmWriteBlockerKind.UNSUPPORTED_LAYOUT]);
        });
    }

    it("have the parameter blocks that are on real disks", () => {
        for (const [id, dpb] of [
            // From the BIOS on LNW's one-sided system disks, the boot sector of the Zenith disks, Osborne's own system
            // disks, and Montezuma's DISK.FDF.
            ["lnw-system", [0x24, 0, 4, 0x0F, 1, 0x52, 0, 0x3F, 0, 0x80, 0, 0x10, 0, 3, 0]],
            ["zenith-dd-system", [0x20, 0, 3, 7, 0, 0x97, 0, 0x7F, 0, 0xF0, 0, 0x20, 0, 2, 0]],
            ["osb-system", [0x14, 0, 4, 0x0F, 1, 0x2D, 0, 0x3F, 0, 0x80, 0, 0x10, 0, 3, 0]],
            ["osb-dd-system", [0x28, 0, 3, 7, 0, 0xB8, 0, 0x3F, 0, 0xC0, 0, 0x10, 0, 3, 0]],
            ["tv-ds-system", [0x24, 0, 4, 0x0F, 0, 0xAA, 0, 0x3F, 0, 0x80, 0, 0x10, 0, 4, 0]],
            // From Montezuma BIOS 1.42's CONFIG.COM.
            ["mm-1k-80-ds-system", [0x28, 0, 4, 0x0F, 0, 0x85, 1, 0x7F, 0, 0xC0, 0, 0x20, 0, 4, 0]],
        ] as const) {
            const cpm = decodeCpm(makeCpmTestDisk(findCpmVerifiedLayoutById(id)!, makeFiles()), true)!;
            expect(Array.from(cpm.getDpbBytes()), id).to.eql(dpb);
        }
    });

    it("are writable when every file is one block, if the BIOS always uses 40 cylinders", () => {
        // Such files read the same with the 16-bit block numbers of an 80-cylinder disk, which these systems don't have.
        const smallFiles: CpmTestFile[] = Array.from({length: 5}, (_, i) =>
            ({name: `F${i}.BIN`, contents: new Uint8Array(900).fill(i + 1)}));
        for (const id of ["osb-system", "osb-dd-system", "tv-ds-system", "zenith-dd-system"]) {
            const cpm = decodeCpm(makeCpmTestDisk(findCpmVerifiedLayoutById(id)!, smallFiles), true)!;
            expect(findCpmVerifiedLayout(cpm)?.id).to.equal(id);
            expect(evaluateCpmWriteGate(cpm).blockers, id).to.eql([]);
        }
    });

    it("put 16K in each of a TeleVideo disk's directory entries, though its blocks are 2K", () => {
        const layout = findCpmVerifiedLayoutById("tv-ds-system")!;
        const contents = Uint8Array.from({length: 40000}, (_, i) => (i*31 + (i >> 7)*5) & 0xFF);
        const cpm = decodeCpm(makeCpmTestDisk(layout, [{name: "BIG.DAT", contents}]), true)!;
        const [file] = cpm.getDirEntries(true);
        expect(file.extents.map(extent => [extent.extentNumber, extent.blocks.length])).to.eql([[0, 8], [1, 8], [2, 4]]);
        expect(cpm.readFile(file).subarray(0, contents.length)).to.eql(contents);
    });

    it("has 128 directory entries on LNW's 80-cylinder two-sided disks, and 64 on the others", () => {
        const dirEntryCounts = ["lnw-system", "lnw-ds-system", "lnw-80-ds-system"].map(id =>
            decodeCpm(makeCpmTestDisk(findCpmVerifiedLayoutById(id)!, makeFiles()), true)!.dirEntryCount);
        expect(dirEntryCounts).to.eql([64, 64, 128]);
    });
});

describe("Lifeboat disks imaged on a 40-track drive", () => {
    const lb = findCpmVerifiedLayoutById("lb-system")!;
    const file = (name: string, size: number): CpmTestFile => ({name, contents: new Uint8Array(size).fill(0x41)});

    it("reads them at Lifeboat's 35 cylinders, so lb-system writes them", () => {
        const disk = makeCpmTestDisk(lb, [file("SMALL.TXT", 3000)], {cylinderCount: 40});
        const cpm = decodeCpm(disk)!;
        expect(cpm.cylinderCount).to.equal(35);
        expect(findCpmVerifiedLayout(cpm)?.id).to.equal("lb-system");
    });

    it("keeps the image's size when a file is past the 35th cylinder", () => {
        // 76 blocks after the directory's 2 run past block 71, the last one Lifeboat's BIOS has.
        const disk = makeCpmTestDisk(lb, [file("BIG.DAT", 76*1024)], {cylinderCount: 40});
        const cpm = decodeCpm(disk)!;
        expect(cpm.cylinderCount).to.equal(40);
        expect(findCpmVerifiedLayout(cpm)).to.be.undefined;
    });

    it("keeps a truncated image's own size, since its missing cylinders can't be written", () => {
        const disk = makeCpmTestDisk(lb, [file("SMALL.TXT", 3000)], {cylinderCount: 27});
        const cpm = decodeCpm(disk)!;
        expect(cpm.cylinderCount).to.equal(27);
    });

    it("reads a truncated image of a 40-cylinder disk, which other systems made in the same format", () => {
        // The last file is past Lifeboat's 35 cylinders, and the image is cut off before it.
        const files = [file("BIG.DAT", 70*1024), file("LAST.DAT", 8*1024)];
        const whole = makeCpmTestDisk(lb, files, {cylinderCount: 40});
        const binary = whole.binary.slice(0, 16 + 36*(whole.binary.length - 16)/40);
        binary[1] = 36;
        const cpm = decodeCpm(decodeDmkFloppyDisk(binary, {requireBootTrack: true})!)!;
        expect(cpm.geometry.cylinderCount).to.equal(36);
        expect(cpm.cylinderCount).to.equal(40);
        expect(cpm.getDirEntries(true).map(entry => entry.getFilename("."))).to.eql(["BIG.DAT", "LAST.DAT"]);
    });
});

describe("CP/M disks that don't alternate sides", () => {
    // Bigger than the tracks that every reading of the disk agrees on.
    const files: CpmTestFile[] = [
        {name: "A.TXT", contents: new TextEncoder().encode("Hello, world.\r\n".repeat(400))},
        {name: "B.BIN", contents: Uint8Array.from({length: 30000}, (_, i) => (i*31 + 3 + (i >> 7)*5) & 0xFF)},
    ];

    /**
     * Expect the disk to read back the files.
     */
    const expectFiles = (cpm: Cpm): void => {
        const entries = cpm.getDirEntries(true);
        expect(entries.map(entry => entry.getFilename("."))).to.eql(files.map(file => file.name));
        for (const [i, entry] of entries.entries()) {
            expect(cpm.readFile(entry).subarray(0, files[i].contents.length)).to.eql(files[i].contents);
        }
    };

    it("reads a one-sided file system on a two-sided disk, whose entries fit 4 reserved tracks too", () => {
        const layout = findCpmVerifiedLayoutById("mm-system")!;
        const disk = makeCpmTestDisk(layout, files, {imageSideCount: 2, banner: BANNER});
        const twoSided = decodeCpmWithLayout(disk, makeCpmLayout(findCpmVerifiedLayoutById("mm-1.42-ds-system")!,
            disk.getGeometry()) as CpmLayout, true);
        const cpm = decodeCpm(disk, true)!;
        expect(twoSided.evaluation).to.eql(cpm.evaluation);
        expect(twoSided.countUnwrittenFileRecords()).to.be.greaterThan(0);
        expect(cpm.countUnwrittenFileRecords()).to.equal(0);

        expect(cpm.allocationSides).to.equal(1);
        expect(findCpmVerifiedLayout(cpm)?.id).to.equal("mm-system");
        expectFiles(cpm);
        expect(evaluateCpmWriteGate(cpm).blockers).to.eql([]);
    });

    it("writes a one-sided file system on a two-sided disk when every file is one block", () => {
        // One-block files read the same with 8-bit and 16-bit block numbers, so a layout for 80 cylinders mustn't be
        // tried on this 40-cylinder image and cast doubt on the right one.
        const smallFiles: CpmTestFile[] = Array.from({length: 5}, (_, i) =>
            ({name: `F${i}.BIN`, contents: new Uint8Array(2000).fill(i + 1)}));
        const disk = makeCpmTestDisk(findCpmVerifiedLayoutById("mm-system")!, smallFiles,
            {imageSideCount: 2, banner: BANNER});
        const cpm = decodeCpm(disk, true)!;
        expect(findCpmVerifiedLayout(cpm)?.id).to.equal("mm-system");
        expect(evaluateCpmWriteGate(cpm).blockers).to.eql([]);
    });

    it("reads an 80-cylinder two-sided disk that fills side 0 first, and doesn't write it", () => {
        // Make it from a blank two-sided disk, with the writer under the layout.
        const disk = makeCpmTestDisk(findCpmVerifiedLayoutById("mm-80-ds-system")!, [], {banner: BANNER});
        const format = CPM_FORMATS.find(format => format.sideZeroFirst === true)!;
        const layout: CpmLayout = {geometry: disk.getGeometry(), format, allocationSides: 2, reservedTrackCount: 2, cylinderCount: 80};
        const overlay = new SectorOverlay(disk);
        const writer = new CpmWriter(overlay, decodeCpmWithLayout(overlay, layout, true));
        for (const file of files) {
            const [name, extension] = file.name.split(".");
            writer.addFile({name, extension}, file.contents);
        }
        writer.flush();
        overlay.commit();

        const cpm = decodeCpm(disk, true)!;
        expect(cpm.format).to.equal(format);
        expect(cpm.blockCount - 1).to.equal(354);
        expect(cpm.getFileSectorPositions(cpm.getDirEntries(true)[1]).every(position => position.side === 0)).to.equal(true);
        expectFiles(cpm);
        expect(findCpmVerifiedLayout(cpm)).to.equal(undefined);
        expect(evaluateCpmWriteGate(cpm).blockers.map(blocker => blocker.kind))
            .to.eql([CpmWriteBlockerKind.UNSUPPORTED_LAYOUT]);
        // Every preset would scramble it, so the message mustn't suggest one.
        expect(evaluateCpmWriteGate(cpm).blockers[0].message).to.contain("side 0 first").and.not.contain("this image fits");

        // Track 79 is side 0's last, and track 80 is on side 1.
        const recordsPerTrack = 18*2;
        expect(cpm.getRecordLocation(77*recordsPerTrack).position.key()).to.equal(SectorPosition.make(79, 0, 1).key());
        expect(cpm.getRecordLocation(78*recordsPerTrack).position.side).to.equal(1);
    });
});
