import {describe, expect, it} from "vitest";
import {loadImage} from "./MnfsTestFixtures.js";
import {SectorPosition} from "./FloppyDisk.js";
import {DatePrecision} from "./DatePrecision.js";
import {
    aliasTextToBytes, BLOCK_SIZE, directoryRecordSize, DIRECTORY_RECORDS_CAPACITY, encodeBitmapBlock,
    encodeDirectoryBlock, encodeFreedInodeSlot, encodeInodeSlot, encodeIntentBlock, encodeOverflowBlock,
    encodeSuperblock, InodeSlotStatus, isBitmapBlockValid, isDirectoryBlockValid, isIntentBlockValid,
    isOverflowBlockValid, isSealed, makeMnfsAlias, mnfsCrc16, mnfsNameProblem,
    MnfsTime, MnfsTimeKind, mnfsTimeFromDate, NO_CLUSTER, parseDirectoryRecords, parseInodeSlot, parseIntentBlock,
    parseSuperblock, readU16, sealBlock, SuperblockStatus, type MnfsInode, type MnfsExtent,
} from "./MnfsFormat.js";

/**
 * Read a block of an image of the package, as the bytes.
 */
function readBlock(name: string, lsn: number): Uint8Array {
    const disk = loadImage(name);
    return disk.readSector(SectorPosition.make(Math.floor(lsn/18), 0, lsn % 18))!.data;
}

describe("MNFS encoders", () => {
    it("seals a block so that it is sealed", () => {
        const block = new Uint8Array(BLOCK_SIZE);
        block[5] = 77;
        expect(isSealed(block)).to.eql(false);
        sealBlock(block);
        expect(isSealed(block)).to.eql(true);
        expect(readU16(block, 254)).to.eql(mnfsCrc16(block, 0, 254));
    });

    it("parses what it encodes for an inode slot", () => {
        const inode: MnfsInode = {
            type: 1, attributes: 9, generation: 513, size: 123456, parent: 7, alias: "HELLO.TXT", lrl: 5, flags: 1,
            modified: new MnfsTime(0x513F49D4), created: new MnfsTime(0), extents: [
                {firstCluster: 3, clusterCount: 4}, {firstCluster: 100, clusterCount: 1},
            ], overflowStart: 77,
        };
        const bytes = new Uint8Array(192);
        bytes.fill(0xAA, 58, 62);
        bytes.fill(0xAA, 64 + 58, 64 + 62);
        encodeInodeSlot(inode, bytes, 64);
        const parsed = parseInodeSlot(bytes, 64);
        expect(parsed.status).to.eql(InodeSlotStatus.VALID);
        expect(parsed.inode).to.eql(inode);
        // The undefined bytes are kept, and the slots next to it are untouched.
        expect([...bytes.subarray(64 + 58, 64 + 62)]).to.eql([0xAA, 0xAA, 0xAA, 0xAA]);
        expect([...bytes.subarray(58, 62)]).to.eql([0xAA, 0xAA, 0xAA, 0xAA]);
    });

    it("writes a freed slot as MNFS_SPEC.md section 6 says", () => {
        const slot = encodeFreedInodeSlot(41);
        const parsed = parseInodeSlot(slot, 0);
        expect(parsed.status).to.eql(InodeSlotStatus.VALID);
        expect(parsed.inode!.type).to.eql(0);
        expect(parsed.inode!.generation).to.eql(41);
        expect(parsed.inode!.alias).to.eql("");
        expect(parsed.inode!.overflowStart).to.eql(NO_CLUSTER);
        expect([...slot.subarray(10, 21)]).to.eql(new Array(11).fill(0x20));
        expect(slot.subarray(4, 10).every(b => b === 0)).to.eql(true);
        expect(slot.subarray(21, 56).every(b => b === 0)).to.eql(true);
    });

    it("parses what it encodes for a directory block", () => {
        const records = [
            {inode: 3, name: "README.TXT", alias: "README.TXT"},
            {inode: 4, name: "The longest name MNFS allows is sixty-three characters long.txt", alias: "THELONGE.TXT"},
            {inode: 9, name: "readme", alias: "README"},
        ];
        expect(directoryRecordSize(records[0])).to.eql(17);
        expect(directoryRecordSize(records[2])).to.eql(17 + 6);
        const block = encodeDirectoryBlock(12, records, new Uint8Array([1, 2]));
        expect(isDirectoryBlockValid(block)).to.eql(true);
        expect(readU16(block, 2)).to.eql(12);
        expect([...block.subarray(4, 6)]).to.eql([1, 2]);
        expect(parseDirectoryRecords(block)!.map(r => ({inode: r.inode, name: r.name, alias: r.alias})))
            .to.eql(records);
        expect(() => encodeDirectoryBlock(12, new Array(20).fill(records[1]), undefined)).toThrow();
        expect(DIRECTORY_RECORDS_CAPACITY).to.eql(248);
    });

    it("parses what it encodes for a bitmap block", () => {
        const allocated = new Uint8Array(3000);
        allocated[0] = allocated[7] = allocated[8] = allocated[2015] = allocated[2016] = allocated[2999] = 1;
        const first = encodeBitmapBlock(allocated, 0);
        const second = encodeBitmapBlock(allocated, 1);
        expect(isBitmapBlockValid(first)).to.eql(true);
        expect(isBitmapBlockValid(second)).to.eql(true);
        expect(first[2]).to.eql(0x81);
        expect(first[3]).to.eql(0x01);
        expect(first[2 + 251]).to.eql(0x80);
        expect(second[2]).to.eql(0x01);
        // The bit of the last cluster, and nothing after it.
        expect(second[2 + (2999 - 2016 >> 3)]).to.eql(1 << (2999 - 2016 & 7));
        // The bitmap of empty/empty-720.dmk has its first 12 clusters allocated.
        const empty = new Uint8Array(714).fill(0, 0, 714);
        empty.fill(1, 0, 12);
        expect(encodeBitmapBlock(empty, 0)).to.eql(readBlock("empty/empty-720", 1));
    });

    it("parses what it encodes for an overflow block", () => {
        const extents: MnfsExtent[] = [];
        for (let i = 0; i < 60; i++) {
            extents.push({firstCluster: i*3, clusterCount: i + 1});
        }
        const block = encodeOverflowBlock(15, 2, 3, 99, extents);
        expect(isOverflowBlockValid(block)).to.eql(true);
        expect(readU16(block, 2)).to.eql(15);
        expect(readU16(block, 4)).to.eql(2);
        expect(block[6]).to.eql(60);
        expect(readU16(block, 8)).to.eql(99);
        expect(readU16(block, 10)).to.eql(3);
        for (let i = 0; i < 60; i++) {
            expect(readU16(block, 12 + i*4)).to.eql(extents[i].firstCluster);
            expect(readU16(block, 14 + i*4)).to.eql(extents[i].clusterCount);
        }
        expect(() => encodeOverflowBlock(15, 2, 3, 99, new Array(61).fill(extents[0]))).toThrow();
    });

    it("parses what it encodes for an intent block, with the chain of tags", () => {
        const intent = {
            sequence: 0xFFFFFFFF, operation: 4, inodeA: 3, inodeB: 1, inodeC: 5, name: "new name",
            volumeId: "0012edd8edd87024", tag: 0, time: new MnfsTime(0x513F49D4),
        };
        const block = encodeIntentBlock(intent, 0x1234);
        expect(isIntentBlockValid(block)).to.eql(true);
        const parsed = parseIntentBlock(block);
        expect({...parsed, tag: 0}).to.eql(intent);
        // The tag is the CRC of bytes 4-93 made with the previous tag.
        const state = block.slice(4, 94);
        state[84] = 0x34;
        state[85] = 0x12;
        expect(parsed.tag).to.eql(mnfsCrc16(state));
    });

    it("makes the intent block of empty/empty-720.dmk, and the next one from the package's operations", () => {
        // Sequence 1, operation 0, a new volume's tag made from 0.
        const old = parseIntentBlock(readBlock("empty/empty-720", 3));
        const rebuilt = encodeIntentBlock({...old, tag: 0}, 0);
        expect(rebuilt.subarray(0, 96)).to.eql(readBlock("empty/empty-720", 3).subarray(0, 96));

        // MKDIR in the package's first operation: the tag is made from the old tag.
        const before = parseIntentBlock(readBlock("operations/step-00", 3));
        const after = parseIntentBlock(readBlock("operations/step-01", 3));
        expect(after.sequence).to.eql(before.sequence + 1);
        const remade = encodeIntentBlock(after, before.tag);
        expect(parseIntentBlock(remade).tag).to.eql(after.tag);
    });

    it("parses what it encodes for a superblock", () => {
        const block = readBlock("empty/empty-720", 0);
        const parsed = parseSuperblock(block, 720);
        expect(parsed.status).to.eql(SuperblockStatus.VALID);
        const superblock = parsed.superblock!;
        expect(encodeSuperblock(superblock, block)).to.eql(block);
        const changed = encodeSuperblock({...superblock, freeClustersHint: 5, inodesHint: 9}, block);
        const reparsed = parseSuperblock(changed, 720).superblock!;
        expect(reparsed.freeClustersHint).to.eql(5);
        expect(reparsed.inodesHint).to.eql(9);
        expect({...reparsed, freeClustersHint: superblock.freeClustersHint, inodesHint: superblock.inodesHint})
            .to.eql(superblock);
        // Without a base, the label and everything else still parse.
        expect(parseSuperblock(encodeSuperblock(superblock, undefined), 720).superblock).to.eql(superblock);
    });

    it("makes times from Dates", () => {
        expect(mnfsTimeFromDate(new Date("2026-12-12T10:30:00Z")).raw).to.eql(0x513F49D4);
        expect(mnfsTimeFromDate(new Date("2000-02-29T23:59:58Z")).value).to.eql("2000-02-29T23:59:58Z");
        expect(mnfsTimeFromDate(new Date("2000-02-29T23:59:59Z")).value).to.eql("2000-02-29T23:59:58Z");
        expect(() => mnfsTimeFromDate(new Date("1969-12-31T23:59:59Z"))).toThrow();
        expect(() => mnfsTimeFromDate(new Date("2150-01-01T00:00:00Z"))).toThrow();
        expect(() => mnfsTimeFromDate(new Date(NaN))).toThrow();
    });

    it("makes times from Dates at each precision", () => {
        // Built from local fields, so these hold in any time zone, including Berlin where local midnight is the
        // evening before in UTC.
        const day = new Date(1983, 4, 1);
        expect(mnfsTimeFromDate(day, DatePrecision.DAY).value).to.eql("1983-05-01");
        expect(mnfsTimeFromDate(day, DatePrecision.DAY).kind).to.eql(MnfsTimeKind.DATE);
        expect(mnfsTimeFromDate(new Date(1983, 4, 17), DatePrecision.MONTH).value).to.eql("1983-05");
        expect(mnfsTimeFromDate(new Date(1983, 4, 17), DatePrecision.MONTH).kind).to.eql(MnfsTimeKind.MONTH);
        expect(mnfsTimeFromDate(new Date(1983, 4, 17), DatePrecision.YEAR).value).to.eql("1983");
        expect(mnfsTimeFromDate(new Date(1983, 4, 17), DatePrecision.YEAR).kind).to.eql(MnfsTimeKind.YEAR);
        expect(mnfsTimeFromDate(new Date(1984, 6, 4, 13, 45, 30), DatePrecision.MINUTE).value)
            .to.eql("1984-07-04T13:45");
        expect(mnfsTimeFromDate(new Date(1984, 6, 4, 23, 59), DatePrecision.MINUTE).kind)
            .to.eql(MnfsTimeKind.LOCAL);
        // MOMENT is the default.
        const moment = new Date("2026-12-12T10:30:00Z");
        expect(mnfsTimeFromDate(moment, DatePrecision.MOMENT).raw).to.eql(mnfsTimeFromDate(moment).raw);
        // Round trips through toDate(), which gives local fields back.
        for (const precision of [DatePrecision.MINUTE, DatePrecision.DAY]) {
            const date = new Date(1999, 11, 31, 23, 58);
            const back = mnfsTimeFromDate(date, precision).toDate()!;
            expect([back.getFullYear(), back.getMonth(), back.getDate()]).to.eql([1999, 11, 31]);
            expect(back.getHours()).to.eql(precision === DatePrecision.MINUTE ? 23 : 0);
        }
        const monthBack = mnfsTimeFromDate(new Date(1999, 11, 31), DatePrecision.MONTH).toDate()!;
        expect([monthBack.getFullYear(), monthBack.getMonth(), monthBack.getDate()]).to.eql([1999, 11, 1]);
        const yearBack = mnfsTimeFromDate(new Date(1999, 11, 31), DatePrecision.YEAR).toDate()!;
        expect([yearBack.getFullYear(), yearBack.getMonth(), yearBack.getDate()]).to.eql([1999, 0, 1]);
        // Range errors.
        expect(() => mnfsTimeFromDate(new Date(1969, 11, 31), DatePrecision.DAY)).toThrow();
        expect(() => mnfsTimeFromDate(new Date(2150, 0, 1), DatePrecision.YEAR)).toThrow();
        expect(() => mnfsTimeFromDate(new Date(NaN), DatePrecision.DAY)).toThrow();
    });

    it("turns alias text into bytes and back", () => {
        expect(new TextDecoder().decode(aliasTextToBytes("LONGEXTE.BAC"))).to.eql("LONGEXTEBAC");
        expect(new TextDecoder().decode(aliasTextToBytes("F"))).to.eql("F          ");
        expect(new TextDecoder().decode(aliasTextToBytes("ABC.D"))).to.eql("ABC     D  ");
        expect(() => aliasTextToBytes("TOOLONGNAME.TXT")).toThrow();
    });

    it("judges names by MNFS_SPEC.md section 8.1", () => {
        expect(mnfsNameProblem("fine name.txt")).to.eql(undefined);
        expect(mnfsNameProblem("a".repeat(63))).to.eql(undefined);
        expect(mnfsNameProblem("a".repeat(64))).not.to.eql(undefined);
        expect(mnfsNameProblem("")).not.to.eql(undefined);
        for (const bad of ["a/b", "a:b", "a\\b", "a*b", "a?b", "a\"b", " a", "a ", "..", ".", "café", "a\tb"]) {
            expect(mnfsNameProblem(bad), bad).not.to.eql(undefined);
        }
        expect(mnfsNameProblem("...a")).to.eql(undefined);
    });

    it("makes aliases by MNFS_SPEC.md section 8.2", () => {
        const none = () => false;
        expect(makeMnfsAlias("readme.txt", none)).to.eql("README.TXT");
        expect(makeMnfsAlias(".profile", none)).to.eql("PROFILE");
        expect(makeMnfsAlias("ends.", none)).to.eql("ENDS");
        expect(makeMnfsAlias("a.b.c.txt", none)).to.eql("ABC.TXT");
        expect(makeMnfsAlias("3D-model.data", none)).to.eql("F3DMODEL.DAT");
        expect(makeMnfsAlias("---", none)).to.eql("F");
        const taken = new Set(["F", "F1", "F2"]);
        expect(makeMnfsAlias("---", candidate => taken.has(candidate))).to.eql("F3");
    });
});
