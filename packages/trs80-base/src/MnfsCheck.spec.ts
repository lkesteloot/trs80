import {describe, expect, it} from "vitest";
import {loadFixtures} from "./MnfsTestFixtures.js";
import {decodeMnfs} from "./Mnfs.js";
import {
    checkMnfs, mnfsFindingCounts, MnfsProblemKind, mnfsProblemKindNeedsJudgement, mnfsProblemKindToString,
    MnfsVerdict, mnfsVerdictOf, mnfsVerdictToString, mnfsWarningKindToString,
} from "./MnfsCheck.js";

// Every kind of problem, for the tests of the verdict.
const ALL_KINDS = Object.values(MnfsProblemKind).filter((kind): kind is MnfsProblemKind => typeof kind === "number");

describe("MNFS verdicts", () => {
    it("is clean with no problems", () => {
        expect(mnfsVerdictOf([])).to.eql(MnfsVerdict.CLEAN);
    });

    it("is repairable with only problems that don't need judgement", () => {
        expect(mnfsVerdictOf([MnfsProblemKind.DANGLING])).to.eql(MnfsVerdict.REPAIRABLE);
        expect(mnfsVerdictOf([MnfsProblemKind.TORN, MnfsProblemKind.LEAK, MnfsProblemKind.MIRROR]))
            .to.eql(MnfsVerdict.REPAIRABLE);
    });

    it("is damaged with any problem that needs judgement", () => {
        expect(mnfsVerdictOf([MnfsProblemKind.SIZE])).to.eql(MnfsVerdict.DAMAGED);
        expect(mnfsVerdictOf([MnfsProblemKind.LEAK, MnfsProblemKind.DOUBLE, MnfsProblemKind.TORN]))
            .to.eql(MnfsVerdict.DAMAGED);
    });

    it("says which kinds need judgement, as EXPECTATIONS.md does", () => {
        const judgement = ALL_KINDS.filter(mnfsProblemKindNeedsJudgement).map(mnfsProblemKindToString).sort();
        expect(judgement).to.eql(["alias", "badalias", "badname", "bits", "boot", "clash", "dir", "dirsize", "double",
            "extent", "flags", "hash", "owner", "range", "root", "size", "table", "time", "type"]);
    });

    it("spells verdicts and kinds as the package does", () => {
        expect([MnfsVerdict.CLEAN, MnfsVerdict.REPAIRABLE, MnfsVerdict.DAMAGED, MnfsVerdict.NOT_CHECKED]
            .map(mnfsVerdictToString)).to.eql(["clean", "repairable", "damaged", "not-checked"]);
        expect(new Set(ALL_KINDS.map(mnfsProblemKindToString)).size).to.eql(ALL_KINDS.length);
    });
});

const fixtures = loadFixtures();

// Images whose check we know to differ from the expectation, and why. The test is expected to fail, so that it
// reports when the gap is closed.
const KNOWN_GAPS = new Map<string, string>([
    // The package's reader calls a sector number that appears twice on a track unreadable when the copies differ.
    // Our DMK reader keeps one copy, so we see a good block and miss the "unreadable-free" warning. See "Duplicate
    // sectors" in FLOPPY_TODO.md.
    ["damaged/free-sectors-odd", "duplicate sectors"],
]);

describe("MNFS check", () => {
    for (const fixture of fixtures) {
        const check = fixture.expectation.check;
        if (check === null || check === undefined) {
            continue;
        }

        const test = KNOWN_GAPS.has(fixture.name) ? it.fails : it;
        test("checks " + fixture.name, () => {
            const mnfs = decodeMnfs(fixture.disk);
            if (!fixture.expectation.identify.is_mnfs) {
                // There's no volume to check.
                expect(mnfs).to.eql(undefined);
                expect(check.verdict).to.eql("not-checked");
                return;
            }
            expect(mnfs).not.to.eql(undefined);

            const result = checkMnfs(mnfs!);
            expect(mnfsVerdictToString(result.verdict)).to.eql(check.verdict);

            // The counts aren't compared, since a finding can stand for several problems that the package counts
            // one by one.
            const kinds = [...mnfsFindingCounts(result).keys()].map(mnfsProblemKindToString).sort();
            expect(kinds).to.eql(Object.keys(check.problems).sort());

            const warnings = result.warnings.map(warning => mnfsWarningKindToString(warning.kind)).sort();
            expect(warnings).to.eql([...check.warnings].sort());

            // Every finding says something, and only findings that stand for a problem are there.
            for (const finding of result.findings) {
                expect(finding.message.length).toBeGreaterThan(0);
                expect(finding.count).toBeGreaterThanOrEqual(1);
            }
        });
    }

    it("doesn't change the disk", () => {
        const fixture = fixtures.find(fixture => fixture.name === "damaged/dangling-entry")!;
        const mnfs = decodeMnfs(fixture.disk)!;
        const before = JSON.stringify(mnfs.entries.map(entry => entry.path));
        checkMnfs(mnfs);
        expect(JSON.stringify(mnfs.entries.map(entry => entry.path))).to.eql(before);
    });

    it("describes a record that names a free inode with its path", () => {
        const fixture = fixtures.find(fixture => fixture.name === "damaged/dangling-entry")!;
        const result = checkMnfs(decodeMnfs(fixture.disk)!);
        expect(result.verdict).to.eql(MnfsVerdict.REPAIRABLE);
        expect(result.findings.length).to.eql(1);
        expect(result.findings[0].kind).to.eql(MnfsProblemKind.DANGLING);
        expect(result.findings[0].message).to.match(/^The entry \/.*GONE.*names inode \d+, which is free\.$/);
        expect(result.findings[0].paths.length).to.eql(1);
    });
});
