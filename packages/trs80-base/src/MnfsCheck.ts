/**
 * Checking an MNFS volume: decide whether it's clean, can be repaired without guessing, or is damaged, and which
 * kinds of problem it has. The rules are those of WRITER_RULES.md section 1 in the package at
 * https://github.com/jmccusker/mnfs, and the kinds, verdicts, and counting rules are those of its
 * EXPECTATIONS.md ("check"). A writer needs this: it must refuse a volume that isn't clean, and check its own
 * output. See "MNFS" in FLOPPY_FORMATS.md.
 *
 * The check looks at both copies of everything that's stored twice, not only at the copy that a reader takes. It
 * changes nothing.
 */

import {assertNever} from "z80-base";
import {bytesToText} from "./DiskUtils.js";
import {
    isBitmapBlockValid, isDirectoryBlockValid, isInodeBlockValid, isIntentBlockValid, isOverflowBlockValid,
    isMnfsBootable, MnfsBlocks, MnfsBlockStatus, type MnfsExtent, type MnfsInode, InodeSlotStatus,
    SuperblockStatus, MnfsTime, MnfsTimeKind, bytesToHex, mnfsNameHash, readU16, readU32, parseInodeSlot,
    parseSuperblock, BLOCK_SIZE, CLUSTERS_PER_BITMAP_PAIR, DIRECTORY_RECORDS_START, INODE_FLAG_MIRRORED,
    INODE_SIZE, INODES_PER_BLOCK, MAX_INODES, MAX_OVERFLOW_BLOCKS, NO_CLUSTER, SEAL_OFFSET,
} from "./MnfsFormat.js";
import {Mnfs, MnfsSuperblockUsed} from "./Mnfs.js";

// The bits of an inode's flags (MNFS_SPEC.md section 6).
const INODE_FLAG_OVERFLOW = 1;

// Inode types (MNFS_SPEC.md section 6).
const TYPE_FREE = 0;
const TYPE_FILE = 1;
const TYPE_DIRECTORY = 2;

// The first inode that holds a file or directory the user made (inodes 0, 1, and 2 are the table, the root, and the
// bad-cluster file).
const FIRST_USER_INODE = 3;

// Offsets in the intent block (MNFS_SPEC.md section 7).
const INTENT_OPERATION_OFFSET = 8;
const INTENT_INODE_A_OFFSET = 10;
const INTENT_VOLUME_ID_OFFSET = 80;
const INTENT_TIME_OFFSET = 90;
const INTENT_OPERATION_RENAME = 4;

// Offsets in a superblock (MNFS_SPEC.md section 3).
const SUPERBLOCK_LABEL_OFFSET = 52;
const SUPERBLOCK_LABEL_LENGTH = 16;
const SUPERBLOCK_CREATED_OFFSET = 68;
const SUPERBLOCK_INODE_OFFSET = 128;
const INODE_ALIAS_OFFSET = 10;
const INODE_ALIAS_LENGTH = 11;

// Offsets in a directory record (MNFS_SPEC.md section 8).
const RECORD_IN_USE_OFFSET = 1;
const RECORD_INODE_OFFSET = 2;
const RECORD_HASH_OFFSET = 4;
const RECORD_ALIAS_OFFSET = 5;
const RECORD_NAME_LENGTH_OFFSET = 16;
const RECORD_NAME_OFFSET = 17;
const RECORD_IN_USE = 1;
const DIRECTORY_OWNER_OFFSET = 2;

// The most blocks that we'll list for one file, so that nonsense extents can't make us build a huge list.
const MAX_LISTED_BLOCKS = 1 << 20;

// How many ranges of clusters to show in a message.
const MAX_RANGES_SHOWN = 5;

/**
 * What a check decided about a volume (EXPECTATIONS.md, "check").
 */
export enum MnfsVerdict {
    // No problem.
    CLEAN,
    // Damaged, but it can be repaired without guessing.
    REPAIRABLE,
    // At least one problem needs a person's judgement.
    DAMAGED,
    // There's no volume that a check can work on. checkMnfs() never says this, since it needs a volume; it's for
    // callers that have none.
    NOT_CHECKED,
}

/**
 * The words for a verdict, as the package's expectation files spell them: "clean", "repairable", "damaged", and
 * "not-checked".
 */
export function mnfsVerdictToString(verdict: MnfsVerdict): string {
    switch (verdict) {
        case MnfsVerdict.CLEAN:
            return "clean";
        case MnfsVerdict.REPAIRABLE:
            return "repairable";
        case MnfsVerdict.DAMAGED:
            return "damaged";
        case MnfsVerdict.NOT_CHECKED:
            return "not-checked";
        default:
            assertNever(verdict);
    }
}

/**
 * The kinds of problem that a check finds (EXPECTATIONS.md, "check"). The first group is what MyDOS/80 RC5's FSCK
 * reports, and the second is the rules of the format that it doesn't look at.
 */
export enum MnfsProblemKind {
    // One superblock is invalid, or the two differ.
    SUPERBLOCK,
    // A block with no valid copy (for an inode block, each of its inodes).
    TORN,
    // A pair whose copies differ, or with one bad copy.
    MIRROR,
    // The intent block has another volume's ID.
    IDENT,
    // An undefined or invalid time.
    TIME,
    // A cluster outside the volume.
    RANGE,
    // A cluster owned twice.
    DOUBLE,
    // A size larger than the extents.
    SIZE,
    // A directory reached twice.
    CYCLE,
    // No usable root directory.
    DIR,
    // A record that names a free inode.
    DANGLING,
    // Two equal aliases in one directory.
    ALIAS,
    // An object with no name.
    ORPHAN,
    // An object with two names.
    NAMES,
    // An object with a back-pointer that isn't its record.
    BACKPTR,
    // The bootable flag is set and the pointer names no file.
    BOOT,
    // A cluster allocated but not owned.
    LEAK,
    // A cluster owned but not allocated.
    UNALLOCATED,

    // The rules that RC5's FSCK doesn't look at:

    // The inode table's size isn't its blocks times 256, or slot 0 of its first block isn't zero.
    TABLE,
    // A directory's size is less than its blocks times 256.
    DIRSIZE,
    // A directory without the mirrored flag, or the overflow flag and offset 56 disagree.
    FLAGS,
    // An inode of an undefined type.
    TYPE,
    // An extent of 0 clusters, or an odd number of blocks in an extent of a mirrored file.
    EXTENT,
    // A directory block that names another directory.
    OWNER,
    // A record whose name hash is wrong.
    HASH,
    // A name that the format doesn't allow.
    BADNAME,
    // An alias that the format doesn't allow.
    BADALIAS,
    // A record whose name equals an earlier record's name or alias text, or whose alias text equals an earlier name.
    CLASH,
    // The root's parent isn't 1.
    ROOT,
    // A bitmap bit set after the last cluster.
    BITS,
}

/**
 * The word for a kind of problem, as the package's expectation files spell it.
 */
export function mnfsProblemKindToString(kind: MnfsProblemKind): string {
    switch (kind) {
        case MnfsProblemKind.SUPERBLOCK:
            return "superblock";
        case MnfsProblemKind.TORN:
            return "torn";
        case MnfsProblemKind.MIRROR:
            return "mirror";
        case MnfsProblemKind.IDENT:
            return "ident";
        case MnfsProblemKind.TIME:
            return "time";
        case MnfsProblemKind.RANGE:
            return "range";
        case MnfsProblemKind.DOUBLE:
            return "double";
        case MnfsProblemKind.SIZE:
            return "size";
        case MnfsProblemKind.CYCLE:
            return "cycle";
        case MnfsProblemKind.DIR:
            return "dir";
        case MnfsProblemKind.DANGLING:
            return "dangling";
        case MnfsProblemKind.ALIAS:
            return "alias";
        case MnfsProblemKind.ORPHAN:
            return "orphan";
        case MnfsProblemKind.NAMES:
            return "names";
        case MnfsProblemKind.BACKPTR:
            return "backptr";
        case MnfsProblemKind.BOOT:
            return "boot";
        case MnfsProblemKind.LEAK:
            return "leak";
        case MnfsProblemKind.UNALLOCATED:
            return "unallocated";
        case MnfsProblemKind.TABLE:
            return "table";
        case MnfsProblemKind.DIRSIZE:
            return "dirsize";
        case MnfsProblemKind.FLAGS:
            return "flags";
        case MnfsProblemKind.TYPE:
            return "type";
        case MnfsProblemKind.EXTENT:
            return "extent";
        case MnfsProblemKind.OWNER:
            return "owner";
        case MnfsProblemKind.HASH:
            return "hash";
        case MnfsProblemKind.BADNAME:
            return "badname";
        case MnfsProblemKind.BADALIAS:
            return "badalias";
        case MnfsProblemKind.CLASH:
            return "clash";
        case MnfsProblemKind.ROOT:
            return "root";
        case MnfsProblemKind.BITS:
            return "bits";
        default:
            assertNever(kind);
    }
}

/**
 * Whether a kind of problem needs a person's judgement, so that a volume with it is damaged rather than repairable
 * (EXPECTATIONS.md, "check"): the bad times, extents out of range, shared clusters, sizes past the extents,
 * directories with no root, duplicate aliases, and a wrong boot pointer, and every rule that RC5 doesn't check.
 */
export function mnfsProblemKindNeedsJudgement(kind: MnfsProblemKind): boolean {
    switch (kind) {
        case MnfsProblemKind.TIME:
        case MnfsProblemKind.RANGE:
        case MnfsProblemKind.DOUBLE:
        case MnfsProblemKind.SIZE:
        case MnfsProblemKind.DIR:
        case MnfsProblemKind.ALIAS:
        case MnfsProblemKind.BOOT:
        case MnfsProblemKind.TABLE:
        case MnfsProblemKind.DIRSIZE:
        case MnfsProblemKind.FLAGS:
        case MnfsProblemKind.TYPE:
        case MnfsProblemKind.EXTENT:
        case MnfsProblemKind.OWNER:
        case MnfsProblemKind.HASH:
        case MnfsProblemKind.BADNAME:
        case MnfsProblemKind.BADALIAS:
        case MnfsProblemKind.CLASH:
        case MnfsProblemKind.ROOT:
        case MnfsProblemKind.BITS:
            return true;
        case MnfsProblemKind.SUPERBLOCK:
        case MnfsProblemKind.TORN:
        case MnfsProblemKind.MIRROR:
        case MnfsProblemKind.IDENT:
        case MnfsProblemKind.CYCLE:
        case MnfsProblemKind.DANGLING:
        case MnfsProblemKind.ORPHAN:
        case MnfsProblemKind.NAMES:
        case MnfsProblemKind.BACKPTR:
        case MnfsProblemKind.LEAK:
        case MnfsProblemKind.UNALLOCATED:
            return false;
        default:
            assertNever(kind);
    }
}

/**
 * The verdict for a volume with these kinds of problem: clean with none, damaged if any needs a person's
 * judgement, and otherwise repairable.
 */
export function mnfsVerdictOf(kinds: Iterable<MnfsProblemKind>): MnfsVerdict {
    let verdict = MnfsVerdict.CLEAN;
    for (const kind of kinds) {
        if (mnfsProblemKindNeedsJudgement(kind)) {
            return MnfsVerdict.DAMAGED;
        }
        verdict = MnfsVerdict.REPAIRABLE;
    }
    return verdict;
}

/**
 * What a check says that's no damage but should be known (EXPECTATIONS.md, "check").
 */
export enum MnfsWarningKind {
    // The intent block names a rename of something that's gone (WRITER_RULES.md section 2).
    STALE_RENAME,
    // The label has bytes other than 20h-7Eh.
    LABEL,
    // At least one block of a free cluster has no sector, so it can't be written.
    MISSING_FREE,
    // At least one block of a free cluster has a sector that can't be read.
    UNREADABLE_FREE,
}

/**
 * The word for a kind of warning, as the package's expectation files spell it.
 */
export function mnfsWarningKindToString(kind: MnfsWarningKind): string {
    switch (kind) {
        case MnfsWarningKind.STALE_RENAME:
            return "stale-rename";
        case MnfsWarningKind.LABEL:
            return "label";
        case MnfsWarningKind.MISSING_FREE:
            return "missing-free";
        case MnfsWarningKind.UNREADABLE_FREE:
            return "unreadable-free";
        default:
            assertNever(kind);
    }
}

/**
 * One problem that a check found, or a group of the same problem for which one message says it all.
 */
export interface MnfsFinding {
    kind: MnfsProblemKind;
    // A complete sentence that a user can read.
    message: string;
    // The files or directories involved, when known, without the leading "/" (as MnfsEntry.getFilename() has
    // them). Often empty.
    paths: string[];
    // How many problems of the kind this stands for: 1, except for clusters that are allocated but not owned, or
    // owned but not allocated, which are reported as a group.
    count: number;
}

/**
 * Something that's no damage but should be known.
 */
export interface MnfsWarning {
    kind: MnfsWarningKind;
    // A complete sentence that a user can read.
    message: string;
}

/**
 * What checkMnfs() found.
 */
export interface MnfsCheckResult {
    verdict: MnfsVerdict;
    findings: MnfsFinding[];
    warnings: MnfsWarning[];
}

/**
 * How many problems there are of each kind, adding up the counts of the findings. Kinds with none aren't in the
 * map.
 */
export function mnfsFindingCounts(result: MnfsCheckResult): Map<MnfsProblemKind, number> {
    const counts = new Map<MnfsProblemKind, number>();
    for (const finding of result.findings) {
        counts.set(finding.kind, (counts.get(finding.kind) ?? 0) + finding.count);
    }
    return counts;
}

/**
 * How well two copies of a mirrored pair agree.
 */
enum PairState {
    // Both copies are valid and identical.
    GOOD,
    // Exactly one copy is valid.
    ONE_BAD,
    // Both copies are valid and they differ.
    DIFFER,
    // Neither copy is valid: the block is lost.
    LOST,
}

/**
 * The result of reading both copies of a pair.
 */
interface PairRead {
    state: PairState;
    // The copy that a reader takes (A if it's valid, else B), or undefined if the pair is lost.
    data: Uint8Array | undefined;
    // For ONE_BAD, which copy is bad: "A" or "B".
    badCopy: string | undefined;
}

/**
 * The extents of an inode with its overflow chain followed.
 */
interface ChainInfo {
    // The inline extents, then the chain's. A broken chain leaves only the inline ones.
    extents: MnfsExtent[];
    // The first cluster of each overflow pair, in chain order. Empty when the chain is broken.
    overflowClusters: number[];
    // Why the chain is broken, or undefined.
    broken: string | undefined;
    // The overflow pairs that aren't GOOD, by first cluster. Empty when the chain is broken.
    pairIssues: {cluster: number, pair: PairRead}[];
}

/**
 * A live inode (not free) with what the check needs from it.
 */
interface InodeInfo {
    number: number;
    inode: MnfsInode;
    // The 11 bytes of the alias, as one character per byte.
    alias: string;
    chain: ChainInfo;
}

/**
 * A directory record that names an inode, for finding an object's names.
 */
interface NameRecord {
    // The directory's inode.
    directory: number;
    // The record's alias, one character per byte.
    alias: string;
    // The full path, starting with "/".
    path: string;
}

/**
 * Fold A-Z to a-z, and nothing else, as names are compared (MNFS_SPEC.md section 8.1).
 */
function foldName(name: string): string {
    return name.replace(/[A-Z]/g, c => String.fromCharCode(c.charCodeAt(0) + 0x20));
}

/**
 * Whether a name is one that the format allows (MNFS_SPEC.md section 8.1): 1 to 63 bytes, each 20h-7Eh except
 * "/", ":", "\", "*", "?", and a double quote, no space first or last, and not only dots.
 */
function isValidName(name: string): boolean {
    if (name.length < 1 || name.length > 63) {
        return false;
    }
    if (!/^[\x20-\x7E]*$/.test(name) || /[/:\\*?"]/.test(name)) {
        return false;
    }
    if (name.startsWith(" ") || name.endsWith(" ")) {
        return false;
    }
    return !/^\.+$/.test(name);
}

/**
 * Whether an alias of 11 bytes (one character per byte) is one that the format allows (MNFS_SPEC.md section 8.2):
 * 1 to 8 characters and an extension of 0 to 3, from A-Z and 0-9, space padded, with a letter first.
 */
function isValidAlias(alias: string): boolean {
    return alias.length === INODE_ALIAS_LENGTH && /^[A-Z][A-Z0-9]* *$/.test(alias.substring(0, 8)) &&
        /^[A-Z0-9]* *$/.test(alias.substring(8));
}

/**
 * The text of an 11-byte alias given as a string with one character per byte: the name without its trailing spaces,
 * then, if there's an extension, a dot and the extension (MNFS_SPEC.md section 8).
 */
function aliasToText(alias: string): string {
    const name = alias.substring(0, 8).replace(/ +$/, "");
    const extension = alias.substring(8).replace(/ +$/, "");
    return extension === "" ? name : name + "." + extension;
}

/**
 * Whether a label has only bytes that the format allows, 20h-7Eh (MNFS_SPEC.md section 3).
 */
function isValidLabel(label: Uint8Array): boolean {
    return label.every(b => b >= 0x20 && b <= 0x7E);
}

/**
 * Show a list of clusters (in ascending order) as ranges, such as "12-15, 40, 90-91", with at most a few ranges and
 * the number of the others.
 */
function formatClusters(clusters: number[]): string {
    const ranges: string[] = [];
    let i = 0;
    while (i < clusters.length) {
        let j = i;
        while (j + 1 < clusters.length && clusters[j + 1] === clusters[j] + 1) {
            j++;
        }
        ranges.push(j === i ? String(clusters[i]) : `${clusters[i]}-${clusters[j]}`);
        i = j + 1;
    }
    if (ranges.length <= MAX_RANGES_SHOWN) {
        return ranges.join(", ");
    }
    return ranges.slice(0, MAX_RANGES_SHOWN).join(", ") + `, and ${ranges.length - MAX_RANGES_SHOWN} more ranges`;
}

/**
 * A word with a count, such as "1 cluster" or "3 clusters".
 */
function plural(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * One run of a check of one volume. Use checkMnfs().
 */
class MnfsChecker {
    private readonly mnfs: Mnfs;
    private readonly blocks: MnfsBlocks;
    private readonly clusterSize: number;
    private readonly findings: MnfsFinding[] = [];
    private readonly warnings: MnfsWarning[] = [];
    // The live inodes, including inode 0, the table.
    private readonly infos = new Map<number, InodeInfo>();
    // The inodes whose blocks have no valid copy.
    private readonly lostInodes = new Set<number>();
    // The number of inodes in the table (the smaller of what its size and its blocks give).
    private inodeCount = 0;
    // The path, starting with "/", of every inode that a directory record names, as the first one found.
    private readonly paths = new Map<number, string>();
    // The records that name each inode, in the directories that the walk entered.
    private readonly names = new Map<number, NameRecord[]>();
    // The inode that owns each cluster.
    private readonly owners = new Map<number, number>();
    // The bitmap pairs, a lost one as zeros.
    private readonly bitmap: Uint8Array[] = [];
    private bitmapLost = false;
    // The intent block, or undefined if it's lost.
    private intent: Uint8Array | undefined;

    /**
     * @param mnfs the volume.
     */
    constructor(mnfs: Mnfs) {
        this.mnfs = mnfs;
        this.blocks = mnfs.blocks;
        this.clusterSize = 1 << mnfs.superblock.clusterLog2;
    }

    /**
     * Do the whole check.
     */
    public run(): MnfsCheckResult {
        this.checkSuperblocks();
        this.checkIntent();
        this.checkBitmapPairs();
        this.loadInodes();
        this.walkDirectories();
        this.checkInodes();
        this.checkNames();
        this.checkBoot();
        this.checkAllocation();
        this.makeWarnings();

        const verdict = mnfsVerdictOf(this.findings.map(finding => finding.kind));
        return {verdict, findings: this.findings, warnings: this.warnings};
    }

    /**
     * Add a finding.
     *
     * @param kind the kind of problem.
     * @param message a complete sentence.
     * @param paths the paths involved, which may start with "/" (it's taken off).
     * @param count how many problems this stands for.
     */
    private report(kind: MnfsProblemKind, message: string, paths: string[] = [], count = 1): void {
        const cleanPaths = paths.map(path => path.replace(/^\//, "")).filter(path => path !== "");
        this.findings.push({kind, message, paths: cleanPaths, count});
    }

    /**
     * Add a warning.
     */
    private warn(kind: MnfsWarningKind, message: string): void {
        this.warnings.push({kind, message});
    }

    /**
     * The first block of a cluster.
     */
    private clusterLsn(cluster: number): number {
        return this.mnfs.superblock.dataStart + cluster*this.clusterSize;
    }

    /**
     * The number of the cluster that a block is in, or undefined if it's not in a cluster.
     */
    private lsnCluster(lsn: number): number | undefined {
        const superblock = this.mnfs.superblock;
        const cluster = Math.floor((lsn - superblock.dataStart)/this.clusterSize);
        return cluster >= 0 && cluster < superblock.clusters ? cluster : undefined;
    }

    /**
     * A way to say which inode: its path if a directory names it, and always its number.
     */
    private describe(inode: number): string {
        if (inode === 0) {
            return "the inode table";
        }
        const path = this.paths.get(inode);
        if (path !== undefined) {
            return `${path} (inode ${inode})`;
        }
        if (inode === this.mnfs.superblock.rootInode) {
            return `the root directory (inode ${inode})`;
        }
        return `inode ${inode}`;
    }

    /**
     * The path of an inode if a directory names it, as a list of zero or one for a finding's paths.
     */
    private pathOf(inode: number): string[] {
        const path = this.paths.get(inode);
        return path === undefined ? [] : [path];
    }

    /**
     * Read both copies of a pair and say how well they agree.
     *
     * @param lsnA the block of copy A.
     * @param lsnB the block of copy B.
     * @param isValid whether a block's data is valid for this kind of block.
     */
    private readPair(lsnA: number, lsnB: number, isValid: (data: Uint8Array) => boolean): PairRead {
        const a = this.blocks.readGood(lsnA);
        const b = this.blocks.readGood(lsnB);
        const aValid = a !== undefined && isValid(a);
        const bValid = b !== undefined && isValid(b);
        if (aValid && bValid) {
            const same = a.every((byte, i) => byte === b[i]);
            return {state: same ? PairState.GOOD : PairState.DIFFER, data: a, badCopy: undefined};
        } else if (aValid) {
            return {state: PairState.ONE_BAD, data: a, badCopy: "B"};
        } else if (bValid) {
            return {state: PairState.ONE_BAD, data: b, badCopy: "A"};
        } else {
            return {state: PairState.LOST, data: undefined, badCopy: undefined};
        }
    }

    /**
     * Report what's wrong with a pair, if anything: a lost block is torn, and copies that differ or a bad copy is a
     * mirror problem.
     *
     * @param pair the pair.
     * @param lsnA the block of copy A.
     * @param lsnB the block of copy B.
     * @param what what the pair is, such as "The intent block", which starts the sentence.
     * @param paths the paths involved.
     */
    private reportPair(pair: PairRead, lsnA: number, lsnB: number, what: string, paths: string[] = []): void {
        switch (pair.state) {
            case PairState.GOOD:
                break;
            case PairState.ONE_BAD: {
                const badLsn = pair.badCopy === "A" ? lsnA : lsnB;
                this.report(MnfsProblemKind.MIRROR,
                    `${what} has a bad copy: copy ${pair.badCopy} (block ${badLsn}) is damaged or missing.`, paths);
                break;
            }
            case PairState.DIFFER:
                this.report(MnfsProblemKind.MIRROR,
                    `${what} has two valid copies (blocks ${lsnA} and ${lsnB}) that differ.`, paths);
                break;
            case PairState.LOST:
                this.report(MnfsProblemKind.TORN,
                    `${what} is lost: neither copy (blocks ${lsnA} and ${lsnB}) is valid.`, paths);
                break;
            default:
                assertNever(pair.state);
        }
    }

    /**
     * Report a time that the format leaves undefined or that is invalid.
     *
     * @param raw the four bytes as a little-endian value.
     * @param what whose time it is, such as "The superblock's creation time", which starts the sentence.
     * @param paths the paths involved.
     */
    private checkTime(raw: number, what: string, paths: string[] = []): void {
        const time = new MnfsTime(raw);
        switch (time.kind) {
            case MnfsTimeKind.RESERVED:
            case MnfsTimeKind.INVALID_MONTH:
            case MnfsTimeKind.INVALID_YEAR:
                this.report(MnfsProblemKind.TIME, `${what} is ${time.rawHex}, which isn't a valid time.`, paths);
                break;
            case MnfsTimeKind.UNKNOWN:
            case MnfsTimeKind.UTC:
            case MnfsTimeKind.LOCAL:
            case MnfsTimeKind.DATE:
            case MnfsTimeKind.MONTH:
            case MnfsTimeKind.YEAR:
                break;
            default:
                assertNever(time.kind);
        }
    }

    /**
     * Both superblocks must be valid and byte for byte identical (WRITER_RULES.md section 1, point 1).
     */
    private checkSuperblocks(): void {
        const blockCount = this.blocks.blockCount;
        const lastLsn = blockCount - 1;
        const first = this.blocks.readGood(0);
        const last = blockCount >= 2 ? this.blocks.readGood(lastLsn) : undefined;
        const firstValid = first !== undefined &&
            parseSuperblock(first, blockCount).status === SuperblockStatus.VALID;
        const lastValid = last !== undefined &&
            parseSuperblock(last, blockCount).status === SuperblockStatus.VALID;

        if (first !== undefined && last !== undefined && firstValid && lastValid) {
            if (!first.every((byte, i) => byte === last[i])) {
                this.report(MnfsProblemKind.SUPERBLOCK, `The two superblocks (blocks 0 and ${lastLsn}) are both ` +
                    `valid, but they differ.`);
            }
        } else if (firstValid) {
            this.report(MnfsProblemKind.SUPERBLOCK, `The backup superblock (block ${lastLsn}) is damaged or ` +
                `missing, but the primary is valid.`);
        } else if (lastValid) {
            this.report(MnfsProblemKind.SUPERBLOCK, `The primary superblock (block 0) is damaged or missing. The ` +
                `volume was read from the backup (block ${lastLsn}).`);
        } else {
            this.report(MnfsProblemKind.SUPERBLOCK, `Neither superblock (blocks 0 and ${lastLsn}) is valid.`);
        }

        // The superblock that we read from, for the time and the label.
        const usedLsn = this.mnfs.superblockUsed === MnfsSuperblockUsed.PRIMARY ? 0 : lastLsn;
        const used = this.blocks.readGood(usedLsn);
        if (used !== undefined) {
            this.checkTime(readU32(used, SUPERBLOCK_CREATED_OFFSET), "The time that the volume was made");
        }
    }

    /**
     * The intent block pair must be valid and identical, and name this volume (WRITER_RULES.md section 1,
     * point 2).
     */
    private checkIntent(): void {
        const lsn = this.mnfs.superblock.intentLsn;
        const pair = this.readPair(lsn, lsn + 1, isIntentBlockValid);
        this.reportPair(pair, lsn, lsn + 1, "The intent block");
        this.intent = pair.data;
        if (pair.data !== undefined) {
            const volumeId = bytesToHex(pair.data.subarray(INTENT_VOLUME_ID_OFFSET, INTENT_VOLUME_ID_OFFSET + 8));
            if (volumeId !== this.mnfs.superblock.volumeId) {
                this.report(MnfsProblemKind.IDENT, `The intent block names the volume ${volumeId}, but this volume ` +
                    `is ${this.mnfs.superblock.volumeId}.`);
            }
            this.checkTime(readU32(pair.data, INTENT_TIME_OFFSET), "The time in the intent block");
        }
    }

    /**
     * Every bitmap pair must be valid and identical, and no bit after the last cluster may be set.
     */
    private checkBitmapPairs(): void {
        const superblock = this.mnfs.superblock;
        let bitsPastEnd = false;
        for (let i = 0; i < superblock.bitmapPairs; i++) {
            const lsn = superblock.bitmapStart + 2*i;
            const pair = this.readPair(lsn, lsn + 1, isBitmapBlockValid);
            this.reportPair(pair, lsn, lsn + 1, `Bitmap block ${i}`);
            if (pair.data === undefined) {
                this.bitmapLost = true;
                this.bitmap.push(new Uint8Array(BLOCK_SIZE));
                continue;
            }
            this.bitmap.push(pair.data);

            const firstCluster = i*CLUSTERS_PER_BITMAP_PAIR;
            for (let cluster = Math.max(superblock.clusters, firstCluster);
                 cluster < firstCluster + CLUSTERS_PER_BITMAP_PAIR; cluster++) {

                if (this.isAllocated(cluster)) {
                    bitsPastEnd = true;
                    break;
                }
            }
        }
        if (bitsPastEnd) {
            this.report(MnfsProblemKind.BITS, `The bitmap has bits set for clusters after the volume's last ` +
                `cluster (${superblock.clusters - 1}).`);
        }
    }

    /**
     * Whether the bitmap says that a cluster is allocated. A cluster of a lost bitmap block is free.
     */
    private isAllocated(cluster: number): boolean {
        const pair = Math.floor(cluster/CLUSTERS_PER_BITMAP_PAIR);
        if (pair >= this.bitmap.length) {
            return false;
        }
        const index = cluster - pair*CLUSTERS_PER_BITMAP_PAIR;
        return (this.bitmap[pair][2 + (index >> 3)] & (1 << (index & 7))) !== 0;
    }

    /**
     * Follow an inode's overflow chain (MNFS_SPEC.md section 6.1), looking at both copies of each block. A chain
     * that breaks a rule is one problem, and what it led to doesn't count as owned.
     *
     * @param inode the inode.
     * @param number the inode's number, which the overflow blocks must name as their owner.
     */
    private followChain(inode: MnfsInode, number: number): ChainInfo {
        const superblock = this.mnfs.superblock;
        const extents = [...inode.extents];
        const overflowClusters: number[] = [];
        const pairIssues: {cluster: number, pair: PairRead}[] = [];

        const broken = (reason: string): ChainInfo =>
            ({extents: [...inode.extents], overflowClusters: [], broken: reason, pairIssues: []});

        let next = inode.overflowStart;
        let place = 0;
        while (next !== NO_CLUSTER) {
            // The first two blocks of the cluster: with one-block clusters, the cluster and the one after it.
            const lsnA = this.clusterLsn(next);
            if (next >= superblock.clusters ||
                lsnA + 1 >= superblock.dataStart + superblock.clusters*this.clusterSize) {

                return broken(`an overflow block is outside the volume (cluster ${next})`);
            }
            if (place >= MAX_OVERFLOW_BLOCKS) {
                return broken("the chain is too long");
            }
            const pair = this.readPair(lsnA, lsnA + 1, isOverflowBlockValid);
            const block = pair.data;
            if (block === undefined) {
                return broken(`an overflow block (cluster ${next}) is lost`);
            }
            if (readU16(block, 2) !== number) {
                return broken(`the overflow block in cluster ${next} belongs to inode ${readU16(block, 2)}`);
            }
            if (readU16(block, 4) !== inode.generation) {
                return broken(`the overflow block in cluster ${next} has another generation than the inode`);
            }
            if (readU16(block, 10) !== place) {
                return broken(`the overflow block in cluster ${next} says it's number ` +
                    `${readU16(block, 10)} in the chain, but it's number ${place}`);
            }

            const count = block[6];
            for (let i = 0; i < count; i++) {
                extents.push({firstCluster: readU16(block, 12 + i*4), clusterCount: readU16(block, 14 + i*4)});
            }
            overflowClusters.push(next);
            if (pair.state !== PairState.GOOD) {
                pairIssues.push({cluster: next, pair});
            }
            next = readU16(block, 8);
            place++;
        }
        return {extents, overflowClusters, broken: undefined, pairIssues};
    }

    /**
     * The blocks of a list of extents, in order, with undefined for the blocks of an extent that isn't inside the
     * volume. Nothing when the extents add up to more clusters than the volume has, which no file can have.
     */
    private extentBlocks(extents: MnfsExtent[]): (number | undefined)[] {
        const clusters = this.mnfs.superblock.clusters;
        if (extents.reduce((sum, extent) => sum + extent.clusterCount, 0) > clusters) {
            return [];
        }
        const lsns: (number | undefined)[] = [];
        for (const extent of extents) {
            const inside = extent.firstCluster + extent.clusterCount <= clusters;
            const first = this.clusterLsn(extent.firstCluster);
            const count = extent.clusterCount*this.clusterSize;
            for (let i = 0; i < count && lsns.length < MAX_LISTED_BLOCKS; i++) {
                lsns.push(inside ? first + i : undefined);
            }
        }
        return lsns;
    }

    /**
     * Read the inode table: both copies of every block, and every live inode.
     */
    private loadInodes(): void {
        const superblock = this.mnfs.superblock;
        const tableInode = superblock.tableInode;
        const tableChain = this.followChain(tableInode, 0);
        const tableAlias = this.tableAlias();
        this.infos.set(0, {number: 0, inode: tableInode, alias: tableAlias, chain: tableChain});

        // The blocks that we can use, which stop at an extent outside the volume.
        const tableBlocks: number[] = [];
        for (const lsn of this.extentBlocks(tableChain.extents)) {
            if (lsn === undefined) {
                break;
            }
            tableBlocks.push(lsn);
        }
        const sizeInodes = Math.floor(tableInode.size/(INODE_SIZE*2));
        const blocksInodes = Math.floor(tableBlocks.length/2)*INODES_PER_BLOCK;
        this.inodeCount = Math.min(sizeInodes, blocksInodes, MAX_INODES);

        for (let j = 0; j*INODES_PER_BLOCK < this.inodeCount; j++) {
            const lsnA = tableBlocks[2*j];
            const lsnB = tableBlocks[2*j + 1];
            const pair = this.readPair(lsnA, lsnB, isInodeBlockValid);
            const firstInode = j*INODES_PER_BLOCK;
            const lastInode = Math.min(firstInode + INODES_PER_BLOCK, this.inodeCount) - 1;
            if (pair.state === PairState.LOST) {
                // Each inode of the block is lost.
                for (let n = Math.max(firstInode, 1); n <= lastInode; n++) {
                    this.lostInodes.add(n);
                    this.report(MnfsProblemKind.TORN, `Inode ${n} is lost: neither copy of the block that holds it ` +
                        `(blocks ${lsnA} and ${lsnB}) is valid.`);
                }
                continue;
            }
            this.reportPair(pair, lsnA, lsnB, `Block ${j} of the inode table`);

            const data = pair.data!;
            for (let n = firstInode; n <= lastInode; n++) {
                const offset = (n - firstInode)*INODE_SIZE;
                if (n === 0) {
                    // Slot 0 of the first block is unused and zero.
                    if (data.subarray(0, INODE_SIZE).some(b => b !== 0)) {
                        this.report(MnfsProblemKind.TABLE, "Slot 0 of the inode table's first block isn't zero.");
                    }
                    continue;
                }
                const slot = parseInodeSlot(data, offset);
                const inode = slot.inode;
                if (slot.status === InodeSlotStatus.INVALID || inode === undefined || inode.type === TYPE_FREE) {
                    continue;
                }
                this.infos.set(n, {
                    number: n,
                    inode,
                    alias: bytesToText(data.subarray(offset + INODE_ALIAS_OFFSET,
                        offset + INODE_ALIAS_OFFSET + INODE_ALIAS_LENGTH)),
                    chain: this.followChain(inode, n),
                });
            }
        }
    }

    /**
     * The alias of inode 0, from the superblock that we read from.
     */
    private tableAlias(): string {
        const lastLsn = this.blocks.blockCount - 1;
        const usedLsn = this.mnfs.superblockUsed === MnfsSuperblockUsed.PRIMARY ? 0 : lastLsn;
        const used = this.blocks.readGood(usedLsn);
        if (used === undefined) {
            return "";
        }
        const start = SUPERBLOCK_INODE_OFFSET + INODE_ALIAS_OFFSET;
        return bytesToText(used.subarray(start, start + INODE_ALIAS_LENGTH));
    }

    /**
     * Walk the directory tree from the root, checking every directory block and every record, and learning the
     * paths of the objects. A directory that's reached again isn't entered again.
     */
    private walkDirectories(): void {
        const rootNumber = this.mnfs.superblock.rootInode;
        const seen = new Set<number>();
        const todo: {number: number, path: string}[] = [{number: rootNumber, path: ""}];
        while (todo.length > 0) {
            const {number, path} = todo.pop()!;
            if (seen.has(number)) {
                this.report(MnfsProblemKind.CYCLE, `The directory ${path === "" ? "/" : path} is named more than ` +
                    `once, or from inside itself.`, [path]);
                continue;
            }
            seen.add(number);

            const info = number >= 1 ? this.infos.get(number) : undefined;
            if (info === undefined || info.inode.type !== TYPE_DIRECTORY) {
                this.report(MnfsProblemKind.DIR, `There's no usable root directory: inode ${number} is not a ` +
                    `directory.`);
                continue;
            }
            this.walkDirectory(info, path, todo);
        }
    }

    /**
     * Check one directory: both copies of each of its blocks, and its records.
     *
     * @param info the directory's inode.
     * @param directoryPath the directory's path, or "" for the root.
     * @param todo where to add the subdirectories that the records name.
     */
    private walkDirectory(info: InodeInfo, directoryPath: string, todo: {number: number, path: string}[]): void {
        const where = directoryPath === "" ? "the root directory" : `the directory ${directoryPath}`;
        const paths = directoryPath === "" ? [] : [directoryPath];
        const lsns = this.extentBlocks(info.chain.extents);

        // What the records so far have, to find equal names and aliases.
        const aliases = new Map<string, string>();
        const foldedNames = new Map<string, string>();
        const foldedAliasTexts = new Map<string, string>();

        for (let j = 0; 2*j + 1 < lsns.length; j++) {
            const lsnA = lsns[2*j];
            const lsnB = lsns[2*j + 1];
            if (lsnA === undefined || lsnB === undefined) {
                // An extent outside the volume, which is a problem of its own.
                continue;
            }
            const pair = this.readPair(lsnA, lsnB, isDirectoryBlockValid);
            this.reportPair(pair, lsnA, lsnB, `Block ${j} of ${where}`, paths);
            const block = pair.data;
            if (block === undefined) {
                continue;
            }

            const owner = readU16(block, DIRECTORY_OWNER_OFFSET);
            if (owner !== info.number) {
                this.report(MnfsProblemKind.OWNER, `Block ${j} of ${where} says that it belongs to inode ${owner}, ` +
                    `not to inode ${info.number}.`, paths);
            }

            let offset = DIRECTORY_RECORDS_START;
            while (offset < SEAL_OFFSET && block[offset] !== 0) {
                const length = block[offset];
                if (block[offset + RECORD_IN_USE_OFFSET] === RECORD_IN_USE) {
                    this.checkRecord(info, directoryPath, block, offset, todo, aliases, foldedNames,
                        foldedAliasTexts);
                }
                offset += length;
            }
        }
    }

    /**
     * Check one record of a directory block.
     *
     * @param directory the directory's inode.
     * @param directoryPath the directory's path, or "" for the root.
     * @param block the block that the record is in, which is valid.
     * @param offset the offset of the record in the block.
     * @param todo where to add the subdirectory that the record names.
     * @param aliases the records so far in this directory, by alias, with their paths.
     * @param foldedNames the same by folded name.
     * @param foldedAliasTexts the same by folded alias text.
     */
    private checkRecord(directory: InodeInfo, directoryPath: string, block: Uint8Array, offset: number,
                        todo: {number: number, path: string}[], aliases: Map<string, string>,
                        foldedNames: Map<string, string>, foldedAliasTexts: Map<string, string>): void {

        const inodeNumber = readU16(block, offset + RECORD_INODE_OFFSET);
        const aliasBytes = block.subarray(offset + RECORD_ALIAS_OFFSET, offset + RECORD_ALIAS_OFFSET +
            INODE_ALIAS_LENGTH);
        const alias = bytesToText(aliasBytes);
        const aliasText = aliasToText(alias);
        const nameLength = block[offset + RECORD_NAME_LENGTH_OFFSET];
        const name = nameLength === 0 ? aliasText : bytesToText(block.subarray(offset + RECORD_NAME_OFFSET,
            offset + RECORD_NAME_OFFSET + nameLength));
        const path = directoryPath + "/" + name;

        // The record must name a live inode.
        const target = inodeNumber >= 1 ? this.infos.get(inodeNumber) : undefined;
        if (target === undefined) {
            let reason: string;
            if (inodeNumber < 1 || inodeNumber >= this.inodeCount) {
                reason = "which is outside the inode table";
            } else if (this.lostInodes.has(inodeNumber)) {
                reason = "which is lost";
            } else {
                reason = "which is free";
            }
            this.report(MnfsProblemKind.DANGLING, `The entry ${path} names inode ${inodeNumber}, ${reason}.`, [path]);
            return;
        }

        if (!this.paths.has(inodeNumber)) {
            this.paths.set(inodeNumber, path);
        }
        const records = this.names.get(inodeNumber) ?? [];
        records.push({directory: directory.number, alias, path});
        this.names.set(inodeNumber, records);

        const earlierWithAlias = aliases.get(alias);
        if (earlierWithAlias !== undefined) {
            this.report(MnfsProblemKind.ALIAS, `The entries ${earlierWithAlias} and ${path} have the same alias, ` +
                `${aliasText}.`, [earlierWithAlias, path]);
        }
        aliases.set(alias, path);

        const hash = block[offset + RECORD_HASH_OFFSET];
        const expectedHash = mnfsNameHash(name);
        if (hash !== expectedHash) {
            this.report(MnfsProblemKind.HASH, `The entry ${path} has the name hash ` +
                `${hash.toString(16).toUpperCase().padStart(2, "0")}h, but its name hashes to ` +
                `${expectedHash.toString(16).toUpperCase().padStart(2, "0")}h.`, [path]);
        }
        if (!isValidName(name)) {
            this.report(MnfsProblemKind.BADNAME, `The entry ${path} has a name that the format doesn't allow.`, [path]);
        }
        if (!isValidAlias(alias)) {
            this.report(MnfsProblemKind.BADALIAS, `The entry ${path} has the alias "${aliasText}", which the ` +
                `format doesn't allow.`, [path]);
        }

        // The name must differ from the earlier names and alias texts, in any case, and the alias text from the
        // earlier names.
        const foldedName = foldName(name);
        const foldedAliasText = foldName(aliasText);
        const clashesWith = foldedNames.get(foldedName) ?? foldedAliasTexts.get(foldedName) ??
            foldedNames.get(foldedAliasText);
        if (clashesWith !== undefined) {
            this.report(MnfsProblemKind.CLASH, `The entry ${path} has a name or alias that equals the name or ` +
                `alias of ${clashesWith}, apart from case.`, [clashesWith, path]);
        }
        foldedNames.set(foldedName, path);
        foldedAliasTexts.set(foldedAliasText, path);

        if (target.inode.type === TYPE_DIRECTORY) {
            todo.push({number: inodeNumber, path});
        }
    }

    /**
     * Check every live inode: its type, flags, times, extents, and size, and who owns which cluster (WRITER_RULES.md
     * section 1, points 3, 7, and 8).
     */
    private checkInodes(): void {
        const superblock = this.mnfs.superblock;
        const numbers = [...this.infos.keys()].sort((a, b) => a - b);
        for (const number of numbers) {
            const info = this.infos.get(number)!;
            const inode = info.inode;
            const what = this.describe(number);
            const paths = this.pathOf(number);
            const isTable = number === 0;

            if (!isTable && inode.type !== TYPE_FILE && inode.type !== TYPE_DIRECTORY) {
                this.report(MnfsProblemKind.TYPE, `${what} has the type ${inode.type}, which the format leaves ` +
                    `undefined.`, paths);
            }

            // The flags: a directory is mirrored, and the overflow flag goes with offset 56.
            const flagProblems: string[] = [];
            if (inode.type === TYPE_DIRECTORY && (inode.flags & INODE_FLAG_MIRRORED) === 0) {
                flagProblems.push("a directory without the mirrored flag");
            }
            const hasChainFlag = (inode.flags & INODE_FLAG_OVERFLOW) !== 0;
            const hasChain = inode.overflowStart !== NO_CLUSTER;
            if (hasChainFlag !== hasChain) {
                flagProblems.push(hasChain ? "an overflow chain without the overflow flag" :
                    "the overflow flag without an overflow chain");
            }
            if (flagProblems.length > 0) {
                this.report(MnfsProblemKind.FLAGS, `${what} has inconsistent flags: ${flagProblems.join(", and ")}.`,
                    paths);
            }

            this.checkTime(inode.modified.raw, `The modified time of ${what}`, paths);
            this.checkTime(inode.created.raw, `The created time of ${what}`, paths);

            // The extents.
            const mirrored = isTable || inode.type === TYPE_DIRECTORY || (inode.flags & INODE_FLAG_MIRRORED) !== 0;
            let outsideVolume = false;
            let space = 0;
            for (const extent of info.chain.extents) {
                space += extent.clusterCount*this.clusterSize*BLOCK_SIZE;
                if (extent.clusterCount === 0) {
                    this.report(MnfsProblemKind.EXTENT, `${what} has an extent of no clusters, at cluster ` +
                        `${extent.firstCluster}.`, paths);
                } else if (mirrored && (extent.clusterCount*this.clusterSize) % 2 !== 0) {
                    this.report(MnfsProblemKind.EXTENT, `${what} is stored twice, but has an extent with an odd ` +
                        `number of blocks (${extent.clusterCount*this.clusterSize}, at cluster ` +
                        `${extent.firstCluster}).`, paths);
                }
                if (extent.firstCluster + extent.clusterCount > superblock.clusters) {
                    outsideVolume = true;
                    this.report(MnfsProblemKind.RANGE, `${what} has an extent of ${plural(extent.clusterCount,
                        "cluster")} at cluster ${extent.firstCluster}, but the volume has only ` +
                        `${superblock.clusters} clusters.`, paths);
                }
                const end = Math.min(extent.firstCluster + extent.clusterCount, superblock.clusters);
                for (let cluster = extent.firstCluster; cluster < end; cluster++) {
                    this.own(cluster, number);
                }
            }
            for (const first of info.chain.overflowClusters) {
                // An overflow pair is one cluster, or two consecutive clusters with one-block clusters.
                const count = superblock.clusterLog2 === 0 ? 2 : 1;
                for (let cluster = first; cluster < first + count; cluster++) {
                    this.own(cluster, number);
                }
            }

            // The overflow chain.
            if (info.chain.broken !== undefined) {
                this.report(MnfsProblemKind.TORN, `The overflow chain of ${what} is broken: ` +
                    `${info.chain.broken}.`, paths);
            }
            for (const issue of info.chain.pairIssues) {
                const lsnA = this.clusterLsn(issue.cluster);
                this.reportPair(issue.pair, lsnA, lsnA + 1, `An overflow block of ${what} (cluster ${issue.cluster})`,
                    paths);
            }

            // The size. An inode with an extent outside the volume, or a broken chain, gets no size problem.
            if (info.chain.broken === undefined) {
                if (isTable) {
                    if (inode.size !== space) {
                        this.report(MnfsProblemKind.TABLE, `The inode table's size is ${inode.size} bytes, but its ` +
                            `blocks hold ${space}.`);
                    }
                } else if (!outsideVolume) {
                    if (inode.size > space) {
                        this.report(MnfsProblemKind.SIZE, `${what} has a size of ${inode.size} bytes, but its ` +
                            `extents hold only ${space}.`, paths);
                    } else if (inode.type === TYPE_DIRECTORY && inode.size < space) {
                        this.report(MnfsProblemKind.DIRSIZE, `${what} has a size of ${inode.size} bytes, but its ` +
                            `blocks hold ${space}.`, paths);
                    }
                }
            }
        }

        // The root's parent is the root.
        const root = this.infos.get(superblock.rootInode);
        if (root !== undefined && root.inode.type === TYPE_DIRECTORY && root.inode.parent !== 1) {
            this.report(MnfsProblemKind.ROOT, `The root directory's parent is inode ${root.inode.parent}, not 1.`);
        }
    }

    /**
     * Say that an inode owns a cluster, and report if another inode already does.
     */
    private own(cluster: number, inode: number): void {
        const earlier = this.owners.get(cluster);
        if (earlier === undefined) {
            this.owners.set(cluster, inode);
            return;
        }
        this.report(MnfsProblemKind.DOUBLE, `Cluster ${cluster} is owned by both ${this.describe(earlier)} and ` +
            `${this.describe(inode)}.`, [...this.pathOf(earlier), ...this.pathOf(inode)]);
    }

    /**
     * Every live inode from 3 up must be named by exactly one record, in the directory that its parent names, with
     * its alias (WRITER_RULES.md section 1, point 5).
     */
    private checkNames(): void {
        const numbers = [...this.infos.keys()].filter(n => n >= FIRST_USER_INODE).sort((a, b) => a - b);
        for (const number of numbers) {
            const info = this.infos.get(number)!;
            const records = this.names.get(number) ?? [];
            if (records.length === 0) {
                this.report(MnfsProblemKind.ORPHAN, `Inode ${number} (alias ${aliasToText(info.alias)}) is in use, but no directory has an entry for it.`);
            } else if (records.length > 1) {
                this.report(MnfsProblemKind.NAMES, `${this.describe(number)} has ${records.length} names: ` +
                    `${records.map(record => record.path).join(", ")}.`, records.map(record => record.path));
            } else if (records[0].directory !== info.inode.parent || records[0].alias !== info.alias) {
                this.report(MnfsProblemKind.BACKPTR, `${this.describe(number)} says that its parent is inode ` +
                    `${info.inode.parent} and its alias is ${aliasToText(info.alias)}, ` +
                    `which isn't what its entry in inode ${records[0].directory} says.`, [records[0].path]);
            }
        }
    }

    /**
     * With the bootable flag, the superblock's pointer must name one file of exactly one extent (WRITER_RULES.md
     * section 1, point 9).
     */
    private checkBoot(): void {
        const superblock = this.mnfs.superblock;
        if (!isMnfsBootable(superblock)) {
            return;
        }
        let found = false;
        for (const [number, info] of this.infos) {
            if (number >= 1 && info.inode.type === TYPE_FILE && info.chain.extents.length === 1 &&
                this.clusterLsn(info.chain.extents[0].firstCluster) === superblock.systemImageBlock &&
                Math.ceil(info.inode.size/BLOCK_SIZE) === superblock.systemImageBlockCount) {

                found = true;
                break;
            }
        }
        if (!found) {
            this.report(MnfsProblemKind.BOOT, `The volume is bootable, but no file of exactly one extent starts at ` +
                `block ${superblock.systemImageBlock} and has ${plural(superblock.systemImageBlockCount, "block")}.`);
        }
    }

    /**
     * The bitmap must say that a cluster is allocated exactly when something owns it (WRITER_RULES.md section 1,
     * point 4). A lost bitmap block reads as free.
     */
    private checkAllocation(): void {
        const leaked: number[] = [];
        const unallocated: number[] = [];
        for (let cluster = 0; cluster < this.mnfs.superblock.clusters; cluster++) {
            const allocated = this.isAllocated(cluster);
            const owned = this.owners.has(cluster);
            if (allocated && !owned) {
                leaked.push(cluster);
            } else if (!allocated && owned) {
                unallocated.push(cluster);
            }
        }
        if (leaked.length > 0) {
            this.report(MnfsProblemKind.LEAK, `${plural(leaked.length, "cluster")} (${formatClusters(leaked)}) ` +
                `${leaked.length === 1 ? "is" : "are"} allocated in the bitmap, but nothing owns ` +
                `${leaked.length === 1 ? "it" : "them"}.`, [], leaked.length);
        }
        if (unallocated.length > 0) {
            this.report(MnfsProblemKind.UNALLOCATED, `${plural(unallocated.length, "cluster")} ` +
                `(${formatClusters(unallocated)}) ${unallocated.length === 1 ? "is" : "are"} in use, but the bitmap ` +
                `says ${unallocated.length === 1 ? "it's" : "they're"} free.`, [], unallocated.length);
        }
    }

    /**
     * Make the warnings: what's no damage but should be known.
     */
    private makeWarnings(): void {
        const superblock = this.mnfs.superblock;

        // The label, from the superblock that we read from.
        const lastLsn = this.blocks.blockCount - 1;
        const usedLsn = this.mnfs.superblockUsed === MnfsSuperblockUsed.PRIMARY ? 0 : lastLsn;
        const used = this.blocks.readGood(usedLsn);
        if (used !== undefined &&
            !isValidLabel(used.subarray(SUPERBLOCK_LABEL_OFFSET, SUPERBLOCK_LABEL_OFFSET + SUPERBLOCK_LABEL_LENGTH))) {

            this.warn(MnfsWarningKind.LABEL, "The label has bytes other than 20h-7Eh.");
        }

        // A rename in the intent block of something that's gone.
        const intent = this.intent;
        if (intent !== undefined && intent[INTENT_OPERATION_OFFSET] === INTENT_OPERATION_RENAME) {
            const inodeA = readU16(intent, INTENT_INODE_A_OFFSET);
            const inodeB = readU16(intent, INTENT_INODE_A_OFFSET + 2);
            const inodeC = readU16(intent, INTENT_INODE_A_OFFSET + 4);
            const a = this.infos.get(inodeA);
            const b = this.infos.get(inodeB);
            const c = this.infos.get(inodeC);
            const isLive = inodeA >= 1 && a !== undefined;
            const directoriesLive = inodeB >= 1 && b !== undefined && b.inode.type === TYPE_DIRECTORY &&
                inodeC >= 1 && c !== undefined && c.inode.type === TYPE_DIRECTORY;
            if (!isLive || !directoriesLive) {
                const where = inodeB === inodeC ? `in inode ${inodeB}` : `from inode ${inodeB} to inode ${inodeC}`;
                this.warn(MnfsWarningKind.STALE_RENAME, `The intent block names a rename of inode ${inodeA} ` +
                    `${where}, but one of the inodes is free or isn't a directory.`);
            }
        }

        // Free clusters that can't be written or read. A lost bitmap says nothing about what's free.
        if (this.bitmapLost) {
            return;
        }
        const missing: number[] = [];
        const unreadable: number[] = [];
        for (let cluster = 0; cluster < superblock.clusters; cluster++) {
            if (this.isAllocated(cluster)) {
                continue;
            }
            let clusterMissing = false;
            let clusterUnreadable = false;
            const first = this.clusterLsn(cluster);
            for (let i = 0; i < this.clusterSize; i++) {
                const status = this.blocks.read(first + i).status;
                switch (status) {
                    case MnfsBlockStatus.GOOD:
                        break;
                    case MnfsBlockStatus.UNREADABLE:
                        clusterUnreadable = true;
                        break;
                    case MnfsBlockStatus.MISSING:
                        clusterMissing = true;
                        break;
                    default:
                        assertNever(status);
                }
            }
            if (clusterMissing) {
                missing.push(cluster);
            }
            if (clusterUnreadable) {
                unreadable.push(cluster);
            }
        }
        if (missing.length > 0) {
            this.warn(MnfsWarningKind.MISSING_FREE, `${plural(missing.length, "free cluster")} ` +
                `(${formatClusters(missing)}) ${missing.length === 1 ? "has" : "have"} a block with no sector, ` +
                `so ${missing.length === 1 ? "it" : "they"} can't be written.`);
        }
        if (unreadable.length > 0) {
            this.warn(MnfsWarningKind.UNREADABLE_FREE, `${plural(unreadable.length, "free cluster")} ` +
                `(${formatClusters(unreadable)}) ${unreadable.length === 1 ? "has" : "have"} a block whose sector ` +
                `can't be read.`);
        }
    }
}

/**
 * Check an MNFS volume against WRITER_RULES.md section 1, looking at both copies of everything that's stored twice.
 * This reads the disk and changes nothing.
 *
 * @param mnfs the volume.
 * @return the verdict, with a finding for each problem and a warning for each thing that's no damage but should
 * be known. An image with no volume has nothing to check; callers say MnfsVerdict.NOT_CHECKED for it.
 */
export function checkMnfs(mnfs: Mnfs): MnfsCheckResult {
    return new MnfsChecker(mnfs).run();
}
