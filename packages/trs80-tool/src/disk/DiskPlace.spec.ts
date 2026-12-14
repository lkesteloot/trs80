import fs from "fs";
import os from "os";
import path from "path";
import {decodeCmdProgram, makeTrsdos23TestDisk, SectorPosition, type TestFile} from "trs80-base";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {ToolError} from "../utils.js";
import {disk} from "./disk.js";
import type {DiskRunJson, PlaceResultJson} from "./DiskJson.js";
import {openDiskSession} from "./DiskFiles.js";
import {flattenLoadBlocks, parsePlacePosition} from "./DiskPlace.js";

/** A file on cylinder 20, which the place command mustn't write over. */
const GAME: TestFile = {name: "GAME/CMD", extents: [{lump: 20, granuleOffset: 0, granuleCount: 2}], size: 2000};

/**
 * Make the bytes of a CMD file.
 *
 * @param blocks the load blocks, each at most 253 bytes.
 * @param entry the transfer address.
 */
function makeCmd(blocks: {address: number, data: number[]}[], entry: number): Uint8Array {
    const bytes: number[] = [];
    for (const block of blocks) {
        bytes.push(0x01, block.data.length + 2, block.address & 0xFF, block.address >> 8, ...block.data);
    }
    bytes.push(0x02, 0x02, entry & 0xFF, entry >> 8);
    return new Uint8Array(bytes);
}

describe("disk place", () => {
    let dir = "";
    let image = "";

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-place-"));
        image = path.join(dir, "test.jv1");
        fs.writeFileSync(image, makeTrsdos23TestDisk([GAME]).binary);
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    /**
     * Write a host file in the temporary directory and return its pathname.
     */
    function makeHostFile(name: string, contents: Uint8Array | number[]): string {
        const pathname = path.join(dir, name);
        fs.writeFileSync(pathname, new Uint8Array(contents));
        return pathname;
    }

    /**
     * Run the "disk" command on the image with these words after it, and return what it printed.
     */
    async function runDisk(...words: string[]): Promise<string[]> {
        const spy = vi.spyOn(console, "log").mockImplementation(() => {});
        try {
            await disk([image, ...words]);
            return spy.mock.calls.map(args => args.join(" "));
        } finally {
            spy.mockRestore();
        }
    }

    /**
     * Run the "disk" command and return the error it fails with, failing the test if it doesn't.
     */
    async function runDiskExpectingError(...words: string[]): Promise<ToolError> {
        let error: unknown = undefined;
        try {
            await runDisk(...words);
        } catch (e) {
            error = e;
        }
        expect(error).to.be.instanceOf(ToolError);
        return error as ToolError;
    }

    /**
     * The bytes of a sector of the saved image.
     */
    function readSector(cylinder: number, side: number, sector: number): number[] {
        const data = openDiskSession(image).floppy.readSector(SectorPosition.make(cylinder, side, sector));
        return Array.from(data?.data ?? []);
    }

    it("flattens a CMD file's load blocks, filling the gap with zeros", async () => {
        const cmd = makeHostFile("loader.cmd", makeCmd([
            {address: 0x4200, data: [0xAA, 0xBB, 0xCC]},
            {address: 0x4205, data: [0xDD, 0xEE]},
        ], 0x4200));

        const lines = await runDisk("place", cmd, "--at", "0/0");

        expect(lines[0]).to.equal("Placed 7 bytes from " + cmd + " (4200h-4206h) on cylinder 0, sector 0.");
        expect(readSector(0, 0, 0).slice(0, 9)).to.eql([0xAA, 0xBB, 0xCC, 0, 0, 0xDD, 0xEE, 0, 0]);
    });

    it("lets a later overlapping block win", () => {
        const flat = flattenLoadBlocks([
            {address: 0x4200, data: new Uint8Array([1, 2, 3, 4])},
            {address: 0x4202, data: new Uint8Array([9])},
        ]);
        expect(flat?.startAddress).to.equal(0x4200);
        expect(flat?.endAddress).to.equal(0x4203);
        expect(Array.from(flat?.bytes ?? [])).to.eql([1, 2, 9, 4]);
        expect(flattenLoadBlocks([{address: 0x4200, data: new Uint8Array(0)}])).to.equal(undefined);
    });

    it("places a CMD file with no load blocks as an error", async () => {
        const cmd = makeHostFile("empty.cmd", [0x02, 0x02, 0x00, 0x42]);
        const error = await runDiskExpectingError("place", cmd, "--at", "0/0");
        expect(error.message).to.contain("no load blocks");
    });

    it("refuses a .cmd file that isn't a CMD file", async () => {
        const cmd = makeHostFile("bad.cmd", [0x77, 0x77, 0x77]);
        const error = await runDiskExpectingError("place", cmd, "--at", "0/0");
        expect(error.message).to.contain("CMD");
    });

    it("flattens a 3BN file", async () => {
        const cmd = decodeCmdProgram(makeCmd([{address: 0x5000, data: [1, 2, 3]}], 0x5000));
        const system = makeHostFile("loader.3bn", cmd?.toSystemProgram("LOADER").binary ?? []);
        const lines = await runDisk("place", system, "--at", "0/0");
        expect(lines[0]).to.contain("(5000h-5002h)");
        expect(readSector(0, 0, 0).slice(0, 4)).to.eql([1, 2, 3, 0]);
    });

    it("writes any other file as it is, across sectors", async () => {
        const bytes = Array.from({length: 600}, (_, i) => (i % 250) + 1);
        const raw = makeHostFile("boot.bin", bytes);

        const lines = await runDisk("place", raw, "--at", "0/0");

        expect(lines[0]).to.equal("Placed 600 bytes from " + raw + " on cylinder 0, sectors 0-2.");
        expect(readSector(0, 0, 0)).to.eql(bytes.slice(0, 256));
        expect(readSector(0, 0, 2)).to.eql([...bytes.slice(512), ...new Array(256 - 88).fill(0)]);
    });

    it("takes both position forms", async () => {
        const raw = makeHostFile("a.bin", [7, 8, 9]);
        await runDisk("--force", "place", raw, "--at", "2/3");
        expect(readSector(2, 0, 3).slice(0, 3)).to.eql([7, 8, 9]);
        await runDisk("--force", "place", raw, "--at", "3/0/4");
        expect(readSector(3, 0, 4).slice(0, 3)).to.eql([7, 8, 9]);
        expect(parsePlacePosition("5/1/2").key()).to.equal(SectorPosition.make(5, 1, 2).key());
        expect(parsePlacePosition("5/2").key()).to.equal(SectorPosition.make(5, 0, 2).key());
    });

    it("refuses sectors that aren't free to use unless forced", async () => {
        const raw = makeHostFile("a.bin", [7, 8, 9]);
        const free = await runDiskExpectingError("place", raw, "--at", "2/3");
        expect(free.message).to.contain("Cylinder 2, sector 3 is free");
        const file = await runDiskExpectingError("place", raw, "--at", "20/1");
        expect(file.message).to.contain("belongs to GAME/CMD");
        expect(readSector(2, 0, 3)[0]).not.to.equal(7);
    });

    it("fails for bad positions, and for a missing --at", async () => {
        const raw = makeHostFile("a.bin", [7, 8, 9]);
        for (const bad of ["abc", "1/2/3/4", "0", "1/x", "-1/0", "0/0/"]) {
            const error = await runDiskExpectingError("place", raw, "--at", bad);
            expect(error.message, bad).to.contain("Invalid --at");
        }
        const noSector = await runDiskExpectingError("place", raw, "--at", "0/10");
        expect(noSector.message).to.contain("no sector 10");
        const missing = await runDiskExpectingError("place", raw);
        expect(missing.message).to.contain("--at");
    });

    it("fails with no file, two files, or a file that isn't there", async () => {
        const raw = makeHostFile("a.bin", [7, 8, 9]);
        await runDiskExpectingError("place", "--at", "0/0");
        await runDiskExpectingError("place", raw, raw, "--at", "0/0");
        const missing = await runDiskExpectingError("place", path.join(dir, "nope.bin"), "--at", "0/0");
        expect(missing.message).to.contain("no such file");
        const empty = await runDiskExpectingError("place", makeHostFile("empty.bin", []), "--at", "0/0");
        expect(empty.message).to.contain("empty");
    });

    it("gives JSON with the sectors and addresses", async () => {
        const cmd = makeHostFile("loader.cmd", makeCmd([{address: 0x4200, data: Array.from({length: 130}, () => 1)},
            {address: 0x4282, data: Array.from({length: 130}, () => 2)}], 0x4200));
        const lines = await runDisk("--json", "place", cmd, "--at", "0/0");
        const run = JSON.parse(lines.join("\n")) as DiskRunJson;
        expect(run.commands[0].name).to.equal("place");
        expect(run.commands[0].result as PlaceResultJson).to.eql({
            host: cmd,
            bytes: 260,
            sectors: [{cylinder: 0, side: 0, sector: 0}, {cylinder: 0, side: 0, sector: 1}],
            startAddress: 0x4200,
            endAddress: 0x4303,
            warnings: [],
        });
    });
});
