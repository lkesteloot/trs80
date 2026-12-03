import {describe, expect, it} from "vitest";
import {checkDeletedFileContent, ContentCheckResult, contentCheckResultToString} from "./DeletedFileContent.js";

const SECTOR_SIZE = 256;

/**
 * Bytes that are never a whole sector of one byte and have no zeros, so that they pass for data.
 */
function dataBytes(size: number, seed = 1): Uint8Array {
    return new Uint8Array(size).map((_, i) => 1 + ((i*7 + seed*31 + (i >> 4)) % 250));
}

/**
 * Cut some bytes into sectors, padding the last one with data bytes.
 */
function toSectors(bytes: Uint8Array): Uint8Array[] {
    const sectors: Uint8Array[] = [];
    for (let start = 0; start < bytes.length; start += SECTOR_SIZE) {
        const sector = dataBytes(SECTOR_SIZE, 99);
        sector.set(bytes.subarray(start, start + SECTOR_SIZE));
        sectors.push(sector);
    }
    return sectors;
}

/**
 * Check some bytes as a file of that size, cut into sectors.
 */
function check(bytes: Uint8Array, filename: string) {
    return checkDeletedFileContent(toSectors(bytes), bytes.length, filename);
}

/**
 * A sector of TRSDOS 2.7's ERASE fill.
 */
function eraseSector(): Uint8Array {
    const sector = new Uint8Array(SECTOR_SIZE).fill(0xE5);
    sector.set(Array.from("Copr. 1982 Tandy", c => c.charCodeAt(0)), 240);
    return sector;
}

/**
 * A sector of Tandy FORMAT's fill.
 */
function formatSector(): Uint8Array {
    const sector = new Uint8Array(SECTOR_SIZE).fill(0xE5);
    sector.set(Array.from("(c) 1982 Tandy  ", c => c.charCodeAt(0)), 240);
    return sector;
}

/**
 * Make a CMD program: load blocks of 200 bytes each, holding the given size at 0x5000, then a transfer address.
 */
function makeCmd(size: number): Uint8Array {
    const data = dataBytes(size);
    const bytes: number[] = [];
    for (let start = 0; start < size; start += 200) {
        const block = data.subarray(start, start + 200);
        const address = 0x5000 + start;
        bytes.push(0x01, block.length + 2, address & 0xFF, address >> 8, ... block);
    }
    bytes.push(0x02, 0x02, 0x00, 0x50);
    return new Uint8Array(bytes);
}

/**
 * Make a tokenized BASIC program, as it's saved on a disk: FFh, then lines, then a link of 0.
 *
 * @param lineNumbers the number of each line, in file order.
 * @param breakLink the index of a line whose link to make wrong, or undefined.
 */
function makeBasic(lineNumbers: number[], breakLink?: number): Uint8Array {
    const base = 0x42E9;
    const bytes: number[] = [0xFF];
    lineNumbers.forEach((lineNumber, i) => {
        const text = Array.from("PRINT \"LINE " + lineNumber + "\"", c => c.charCodeAt(0));
        const length = 4 + text.length + 1;
        const nextAddress = base + bytes.length - 1 + length + (i === breakLink ? 3 : 0);
        bytes.push(nextAddress & 0xFF, nextAddress >> 8, lineNumber & 0xFF, lineNumber >> 8, ... text, 0);
    });
    bytes.push(0, 0);
    return new Uint8Array(bytes);
}

describe("checkDeletedFileContent", () => {
    describe("fill", () => {
        it("fails a file with a sector of ERASE's fill, saying which", () => {
            const sectors = toSectors(dataBytes(4*SECTOR_SIZE));
            sectors[1] = eraseSector();
            const result = checkDeletedFileContent(sectors, 4*SECTOR_SIZE, "FILE.DAT");
            expect(result.result).to.eql(ContentCheckResult.FAIL);
            expect(result.note).to.eql("sector 2 holds ERASE's fill");
            expect(result.fillSectorIndexes).to.eql([1]);
        });

        it("fails a file with a sector of FORMAT's fill", () => {
            const sectors = toSectors(dataBytes(4*SECTOR_SIZE));
            sectors[2] = formatSector();
            const result = checkDeletedFileContent(sectors, 4*SECTOR_SIZE, "FILE.DAT");
            expect(result.result).to.eql(ContentCheckResult.FAIL);
            expect(result.note).to.eql("sector 3 holds FORMAT's fill");
            expect(result.fillSectorIndexes).to.eql([2]);
        });

        it("ignores FORMAT's fill in a file's last sector, which the size may count without the file writing it", () => {
            const sectors = toSectors(dataBytes(4*SECTOR_SIZE));
            sectors[3] = formatSector();
            expect(checkDeletedFileContent(sectors, 4*SECTOR_SIZE, "FILE.DAT").result).to.eql(ContentCheckResult.NONE);
        });

        it("fails a run of sectors of E5h, but not one, which a file can hold as data", () => {
            const run = toSectors(dataBytes(5*SECTOR_SIZE));
            for (const i of [1, 2, 3]) {
                run[i] = new Uint8Array(SECTOR_SIZE).fill(0xE5);
            }
            const runResult = checkDeletedFileContent(run, 5*SECTOR_SIZE, "FILE.DAT");
            expect(runResult.result).to.eql(ContentCheckResult.FAIL);
            expect(runResult.fillSectorIndexes).to.eql([1, 2, 3]);
            expect(runResult.note).to.eql("sector 2 holds a formatter's fill");

            const single = toSectors(dataBytes(5*SECTOR_SIZE));
            single[1] = new Uint8Array(SECTOR_SIZE).fill(0xE5);
            expect(checkDeletedFileContent(single, 5*SECTOR_SIZE, "FILE.DAT").result).to.eql(ContentCheckResult.NONE);
        });

        it("doesn't count one zero sector in a data file", () => {
            const sectors = toSectors(dataBytes(4*SECTOR_SIZE));
            sectors[1] = new Uint8Array(SECTOR_SIZE);
            const result = checkDeletedFileContent(sectors, 4*SECTOR_SIZE, "FILE.DAT");
            expect(result.result).to.eql(ContentCheckResult.NONE);
            expect(result.note).to.be.undefined;
        });

        it("leaves system files alone", () => {
            const sectors = toSectors(dataBytes(4*SECTOR_SIZE));
            sectors[1] = eraseSector();
            expect(checkDeletedFileContent(sectors, 4*SECTOR_SIZE, "SYS6.SYS").result).to.eql(ContentCheckResult.NONE);
        });
    });

    it("fails a file of all zeros, with every sector as fill", () => {
        const result = checkDeletedFileContent([new Uint8Array(SECTOR_SIZE), new Uint8Array(SECTOR_SIZE)], 400,
            "FILE.DAT");
        expect(result.result).to.eql(ContentCheckResult.FAIL);
        expect(result.note).to.contain("all zeros");
        expect(result.fillSectorIndexes).to.eql([0, 1]);
    });

    describe("CMD", () => {
        it("passes a whole program", () => {
            const result = check(makeCmd(1000), "PROG.CMD");
            expect(result.result).to.eql(ContentCheckResult.PASS);
            expect(result.note).to.eql("CMD checked");
        });

        it("passes a program with junk after its transfer record", () => {
            const cmd = makeCmd(300);
            const longer = new Uint8Array(cmd.length + 600);
            longer.set(cmd);
            longer.set(dataBytes(600, 5), cmd.length);
            expect(check(longer, "PROG.CMD").result).to.eql(ContentCheckResult.PASS);
        });

        it("fails a program cut short", () => {
            const cmd = makeCmd(1000);
            const midChunk = check(cmd.subarray(0, 600), "PROG.CMD");
            expect(midChunk.result).to.eql(ContentCheckResult.FAIL);
            expect(midChunk.note).to.be.a("string");

            // Cut at the end of a chunk, so that the decoder finds nothing wrong except the missing transfer record.
            const atChunkEnd = check(cmd.subarray(0, 4*204), "PROG.CMD");
            expect(atChunkEnd.result).to.eql(ContentCheckResult.FAIL);
            expect(atChunkEnd.note).to.eql("CMD has no transfer record");
        });

        it("fails a program whose middle was overwritten", () => {
            const cmd = makeCmd(1000);
            cmd.fill(0xF5, 256, 512);
            expect(check(cmd, "PROG.CMD").result).to.eql(ContentCheckResult.FAIL);
        });

        it("fails bytes that aren't CMD under a CMD extension", () => {
            const result = check(new Uint8Array(600).fill(0x41), "PROG.CMD");
            expect(result.result).to.eql(ContentCheckResult.FAIL);
            expect(result.note).to.contain("isn't a CMD program");
        });

        it("doesn't take other extensions for CMD, whatever their bytes", () => {
            expect(check(makeCmd(1000).subarray(0, 600), "PROG.OVL").result).to.eql(ContentCheckResult.NONE);
        });
    });

    describe("BASIC", () => {
        const lineNumbers = Array.from({length: 30}, (_, i) => 10 + i*10);

        it("passes a whole program", () => {
            const result = check(makeBasic(lineNumbers), "GAME.BAS");
            expect(result.result).to.eql(ContentCheckResult.PASS);
            expect(result.note).to.eql("BASIC checked");
        });

        it("passes a program with no extension", () => {
            expect(check(makeBasic(lineNumbers), "GAME").result).to.eql(ContentCheckResult.PASS);
        });

        it("passes a program a few bytes longer than its size says", () => {
            const bytes = makeBasic(lineNumbers);
            const result = checkDeletedFileContent(toSectors(bytes), bytes.length - 2, "GAME.BAS");
            expect(result.result).to.eql(ContentCheckResult.PASS);
        });

        it("tolerates one link that's wrong, as live programs have", () => {
            expect(check(makeBasic(lineNumbers, 12), "GAME.BAS").result).to.eql(ContentCheckResult.PASS);
        });

        it("fails a program whose later part was overwritten", () => {
            const bytes = makeBasic(lineNumbers);
            // Replace the last third with bytes that aren't lines, with no 00 in them.
            const junkStart = Math.floor(bytes.length*2/3);
            bytes.set(dataBytes(bytes.length - junkStart, 7), junkStart);
            const result = check(bytes, "GAME.BAS");
            expect(result.result).to.eql(ContentCheckResult.FAIL);
            expect(result.note).to.contain("BASIC breaks");
        });

        it("fails a program with line numbers out of order", () => {
            const shuffled = lineNumbers.map((n, i) => (i % 3 === 0 ? 1000 - n : n));
            const result = check(makeBasic(shuffled), "GAME.BAS");
            expect(result.result).to.eql(ContentCheckResult.FAIL);
        });

        it("fails a program that ends, with a whole sector of zeros after it", () => {
            const bytes = makeBasic(lineNumbers.slice(0, 10));
            const padded = new Uint8Array(bytes.length + 3*SECTOR_SIZE);
            padded.set(bytes);
            const result = checkDeletedFileContent(toSectors(padded.subarray(0, bytes.length)).concat(
                [new Uint8Array(SECTOR_SIZE), new Uint8Array(SECTOR_SIZE)]), padded.length, "GAME.BAS");
            expect(result.result).to.eql(ContentCheckResult.FAIL);
            expect(result.note).to.contain("is zeros");
        });

        it("fails a program that runs into data with no end", () => {
            const bytes = makeBasic(lineNumbers);
            const result = check(bytes.subarray(0, bytes.length - 2 - 40), "GAME.BAS");
            expect(result.result).to.eql(ContentCheckResult.FAIL);
        });
    });

    describe("text", () => {
        /**
         * Text of some sectors' worth.
         */
        function makeText(size: number): Uint8Array {
            return new Uint8Array(size).map((_, i) => i % 40 === 39 ? 0x0D : 0x61 + (i % 26));
        }

        it("passes a text file", () => {
            const result = check(makeText(5*SECTOR_SIZE), "NOTES.TXT");
            expect(result.result).to.eql(ContentCheckResult.PASS);
            expect(result.note).to.eql("text checked");
        });

        it("fails a file whose last sector but one is binary, though the whole file is mostly text", () => {
            const bytes = makeText(40*SECTOR_SIZE);
            bytes.set(dataBytes(SECTOR_SIZE).map(b => b | 0x80), 38*SECTOR_SIZE);
            const result = check(bytes, "NOTES.TXT");
            expect(result.result).to.eql(ContentCheckResult.FAIL);
            expect(result.note).to.eql("text breaks in sector 39");
        });

        it("doesn't judge the last sector, which holds whatever followed the text", () => {
            const bytes = makeText(5*SECTOR_SIZE);
            bytes.set(dataBytes(SECTOR_SIZE).map(b => b | 0x80), 4*SECTOR_SIZE);
            expect(check(bytes, "NOTES.TXT").result).to.eql(ContentCheckResult.PASS);
        });

        it("has nothing to judge in a file of one sector", () => {
            expect(check(makeText(200), "NOTES.TXT").result).to.eql(ContentCheckResult.NONE);
        });
    });

    it("has no structure to check in a data file", () => {
        const result = check(dataBytes(3*SECTOR_SIZE), "TABLE.DAT");
        expect(result.result).to.eql(ContentCheckResult.NONE);
        expect(result.note).to.be.undefined;
        expect(result.fillSectorIndexes).to.eql([]);
    });

    it("has nothing to check in an empty file", () => {
        expect(checkDeletedFileContent([], 0, "EMPTY.CMD").result).to.eql(ContentCheckResult.NONE);
    });

    it("names its results", () => {
        expect(contentCheckResultToString(ContentCheckResult.PASS)).to.eql("pass");
        expect(contentCheckResultToString(ContentCheckResult.FAIL)).to.eql("fail");
        expect(contentCheckResultToString(ContentCheckResult.NONE)).to.eql("none");
    });
});
