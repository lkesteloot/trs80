import {describe, expect, it} from "vitest";
import {decodeTrsdos, type Trsdos, TrsdosVersion} from "./Trsdos.js";
import {
    identifyTrsdosRuleSet,
    parseTrsdosRuleSet,
    ruleSetForDisk,
    ruleSetForDosName,
    TRSDOS_RULE_SETS,
    TrsdosKillClearing,
    trsdosKillClearingForDisk,
    trsdosKillZeroesEntry,
    TrsdosRuleSet,
    trsdosRuleSetCliName,
    trsdosRuleSetLayout,
    trsdosRuleSetToString,
} from "./TrsdosRuleSet.js";
import {makeTrsdos23TestDisk} from "./TrsdosTestDisk.js";
import {BootLoader, makeBootLoaderName} from "./BootLoader.js";
import {DosFamily, type DosName, dosNameToString, makeDosName, UNKNOWN_DOS_NAME} from "./DosName.js";

/**
 * A TRSDOS release's name, for short.
 */
function trsdos(version: string): DosName {
    return makeDosName(DosFamily.TRSDOS, version);
}

/**
 * Give a decoded disk another DOS name, to test what's decided from the name.
 */
function withDosName(trsdos: Trsdos, dosName: DosName): Trsdos {
    Object.defineProperty(trsdos, "dosName", {value: dosName});
    return trsdos;
}

/**
 * Names of DOSes on the 2.3 layout, and the rule set each follows (undefined for none).
 */
const LAYOUT_2_3_NAMES: [DosName, TrsdosRuleSet | undefined][] = [
    [makeDosName(DosFamily.TRSDOS, "2.0"), TrsdosRuleSet.TRSDOS_2],
    [makeDosName(DosFamily.TRSDOS, "2.1"), TrsdosRuleSet.TRSDOS_2],
    [makeDosName(DosFamily.TRSDOS, "2.1C"), TrsdosRuleSet.TRSDOS_2],
    [makeDosName(DosFamily.TRSDOS, "2.2"), TrsdosRuleSet.TRSDOS_2],
    [makeDosName(DosFamily.TRSDOS, "2.3"), TrsdosRuleSet.TRSDOS_2],
    [makeDosName(DosFamily.TRSDOS, "2.3A"), TrsdosRuleSet.TRSDOS_2],
    [makeDosName(DosFamily.TRSDOS, "2.x"), TrsdosRuleSet.TRSDOS_2],
    [makeDosName(DosFamily.TRSDOS, "2.2", "2.3"), TrsdosRuleSet.TRSDOS_2],
    [makeDosName(DosFamily.TRSDOS, "2.3B"), TrsdosRuleSet.TRSDOS_2_3B],
    [makeDosName(DosFamily.TRSDOS, "3.0"), TrsdosRuleSet.TRSDOS_2],
    [makeDosName(DosFamily.TRSDOS, "3.1"), undefined],
    [makeDosName(DosFamily.LDOS, "5.0.0"), TrsdosRuleSet.LDOS_5],
    [makeDosName(DosFamily.LDOS, "5.1.4"), TrsdosRuleSet.LDOS_5],
    [makeDosName(DosFamily.LDOS, "5.3.1"), TrsdosRuleSet.LDOS_5],
    [makeDosName(DosFamily.LDOS, "5.1"), TrsdosRuleSet.LDOS_5],
    [makeDosName(DosFamily.LDOS, "5.3"), TrsdosRuleSet.LDOS_5],
    [makeDosName(DosFamily.LDOS, "5.1.0", "5.1.1"), TrsdosRuleSet.LDOS_5],
    [makeDosName(DosFamily.LS_DOS, "6.2.0"), TrsdosRuleSet.TRSDOS_6],
    [makeDosName(DosFamily.LS_DOS, "6.3"), TrsdosRuleSet.TRSDOS_6],
    [makeDosName(DosFamily.LS_DOS, "6.3.0"), TrsdosRuleSet.TRSDOS_6],
    [makeDosName(DosFamily.LS_DOS, "6.3.1"), TrsdosRuleSet.TRSDOS_6],
    [makeDosName(DosFamily.TRSDOS, "6.0.0"), TrsdosRuleSet.TRSDOS_6],
    [makeDosName(DosFamily.TRSDOS, "6.0"), TrsdosRuleSet.TRSDOS_6],
    [makeDosName(DosFamily.TRSDOS, "6.2.1"), TrsdosRuleSet.TRSDOS_6],
    [makeDosName(DosFamily.TRSDOS, "6.2"), TrsdosRuleSet.TRSDOS_6],
    [makeDosName(DosFamily.TRSDOS, "6.1.1", "6.1.2"), TrsdosRuleSet.TRSDOS_6],
    [makeDosName(DosFamily.DOSPLUS, "3.1"), TrsdosRuleSet.DOSPLUS],
    [makeDosName(DosFamily.DOSPLUS, "3.2.1"), TrsdosRuleSet.DOSPLUS],
    [makeDosName(DosFamily.DOSPLUS, "3.4a"), TrsdosRuleSet.DOSPLUS],
    [makeDosName(DosFamily.DOSPLUS, "3.5"), TrsdosRuleSet.DOSPLUS],
    [makeDosName(DosFamily.DOSPLUS, "3.3"), TrsdosRuleSet.DOSPLUS],
    [{...makeDosName(DosFamily.DOSPLUS, "3.2.1", "3.3", "3.4"), fromPasswordsOnly: true}, undefined],
    [{...makeDosName(DosFamily.DOSPLUS, "3.1", "3.2"), fromPasswordsOnly: true}, undefined],
    [makeDosName(DosFamily.DOSPLUS, "4.0"), TrsdosRuleSet.DOSPLUS],
    [makeDosName(DosFamily.DOSPLUS_II, "A.00"), undefined],
    [makeDosName(DosFamily.DOSPLUS_IV, "1.0"), TrsdosRuleSet.DOSPLUS_IV],
    // Its FORMAT's data disks name no version, and 1.0 is the only one.
    [makeDosName(DosFamily.DOSPLUS_IV), TrsdosRuleSet.DOSPLUS_IV],
    [makeDosName(DosFamily.DOSPLUS), undefined],
    [makeDosName(DosFamily.NEWDOS_80, "2.0"), TrsdosRuleSet.NEWDOS_80],
    // NEWDOS/86 and NEWDOS/90, whose banners have no version.
    [makeDosName(DosFamily.NEWDOS_86), TrsdosRuleSet.NEWDOS_80],
    [makeDosName(DosFamily.NEWDOS_90), TrsdosRuleSet.NEWDOS_80],
    [makeDosName(DosFamily.NEWDOS_80, "2.0", "2.5", "2.74"), TrsdosRuleSet.NEWDOS_80],
    [makeDosName(DosFamily.NEWDOS_80, "2.X"), TrsdosRuleSet.NEWDOS_80],
    // 1.0 has rules, which the write gate allows in one layout only; there was no 1.1.
    [makeDosName(DosFamily.NEWDOS_80, "1.0"), TrsdosRuleSet.NEWDOS_80],
    [makeDosName(DosFamily.NEWDOS_80, "1.1"), undefined],
    [makeDosName(DosFamily.NEWDOS_80, "3.0"), TrsdosRuleSet.NEWDOS_80],
    [makeDosName(DosFamily.NEWDOS_80, "3.1"), undefined],
    // NEWDOS 2.1 and 3.0, NEWDOS+ 2.1, and NEWDOS+ 2.2 (which calls itself "NEWDOS - VERSION 2.2") follow
    // TRSDOS 2.x's rules.
    [makeDosName(DosFamily.NEWDOS, "2.1"), TrsdosRuleSet.TRSDOS_2],
    [makeDosName(DosFamily.NEWDOS, "3.0"), TrsdosRuleSet.TRSDOS_2],
    [makeDosName(DosFamily.NEWDOS_PLUS, "2.1"), TrsdosRuleSet.TRSDOS_2],
    [makeDosName(DosFamily.NEWDOS, "2.2"), TrsdosRuleSet.TRSDOS_2],
    [makeDosName(DosFamily.NEWDOS), undefined],
    [makeDosName(DosFamily.MULTIDOS, "1.6"), TrsdosRuleSet.MULTIDOS],
    [makeDosName(DosFamily.MULTIDOS, "1.0"), TrsdosRuleSet.MULTIDOS],
    [makeDosName(DosFamily.MULTIDOS, "1.6aP"), TrsdosRuleSet.MULTIDOS],
    [makeDosName(DosFamily.MULTIDOS, "1.7", "1.7.1", "1.71"), TrsdosRuleSet.MULTIDOS],
    [makeDosName(DosFamily.MULTIDOS, "2.00"), TrsdosRuleSet.MULTIDOS],
    [makeDosName(DosFamily.MULTIDOS, "2.10"), TrsdosRuleSet.MULTIDOS_2_10],
    [makeDosName(DosFamily.MULTIDOS, "2.1.0"), TrsdosRuleSet.MULTIDOS_2_10],
    [makeDosName(DosFamily.MULTIDOS, "4.01"), TrsdosRuleSet.MULTIDOS_4],
    [makeDosName(DosFamily.MULTIDOS, "5.10"), TrsdosRuleSet.MULTIDOS_4],
    [makeDosName(DosFamily.MULTIDOS, "6.20"), TrsdosRuleSet.MULTIDOS_4],
    [makeDosName(DosFamily.ESOTERIC, "3.20"), TrsdosRuleSet.MULTIDOS_4],
    [{...makeDosName(DosFamily.MULTIDOS, "6.20"), or: makeDosName(DosFamily.ESOTERIC, "3.20")}, TrsdosRuleSet.MULTIDOS_4],
    // What the FORMATs of MultiDOS 4.01 to 6.20 and of Esoteric all write.
    [{...makeDosName(DosFamily.MULTIDOS), or: makeDosName(DosFamily.ESOTERIC)}, TrsdosRuleSet.MULTIDOS_4],
    [makeDosName(DosFamily.ESOTERIC), TrsdosRuleSet.MULTIDOS_4],
    // A MultiDOS of no known release could be any of the three.
    [makeDosName(DosFamily.MULTIDOS), undefined],
    [{...makeDosName(DosFamily.MULTIDOS, "2.00"), or: makeDosName(DosFamily.MULTIDOS, "2.10")}, undefined],
    // Percom DoubleDOS: its banners, its system boot sector and its FORMAT's two stubs.
    [makeDosName(DosFamily.DOUBLEDOS, "4.2"), TrsdosRuleSet.TRSDOS_2],
    [makeDosName(DosFamily.DOUBLEDOS, "4.23"), TrsdosRuleSet.TRSDOS_2],
    [makeDosName(DosFamily.DOUBLEDOS, "4.24"), TrsdosRuleSet.TRSDOS_2],
    [makeDosName(DosFamily.DOUBLEDOS, "4.2", "4.23", "4.24"), TrsdosRuleSet.TRSDOS_2],
    [makeDosName(DosFamily.DOUBLEDOS, "4.2", "4.23"), TrsdosRuleSet.TRSDOS_2],
    // MultiDOS II, which has no releases, under MultiDOS 1.x's rules.
    [makeDosName(DosFamily.MULTIDOS_II), TrsdosRuleSet.MULTIDOS],
    // Z'DOS, MultiDOS 1.x under another name.
    [makeDosName(DosFamily.Z_DOS, "1.00"), TrsdosRuleSet.MULTIDOS],
    [makeDosName(DosFamily.Z_DOS, "1.00D"), TrsdosRuleSet.MULTIDOS],
    [makeDosName(DosFamily.Z_DOS, "1.00S"), TrsdosRuleSet.MULTIDOS],
    [makeDosName(DosFamily.Z_DOS), undefined],
    // LazyDos, MultiDOS 1.6 under another name, which gives no release.
    [makeDosName(DosFamily.LAZYDOS), TrsdosRuleSet.MULTIDOS],
    // XDOS is on the TRSDOS 1.3 layout.
    [makeDosName(DosFamily.XDOS), undefined],
    // VTOS 4.0 and its point releases, LDOS 5's predecessor; VTOS 3.0 and its data disks, TRSDOS 2.x's rules.
    [makeDosName(DosFamily.VTOS, "4.0"), TrsdosRuleSet.LDOS_5],
    [makeDosName(DosFamily.VTOS, "4.0.1"), TrsdosRuleSet.LDOS_5],
    [makeDosName(DosFamily.VTOS, "4.0.2"), TrsdosRuleSet.LDOS_5],
    [makeDosName(DosFamily.VTOS, "3.0"), TrsdosRuleSet.TRSDOS_2],
    [makeDosName(DosFamily.VTOS, "3.0.1"), TrsdosRuleSet.TRSDOS_2],
    [makeDosName(DosFamily.VTOS, "3.0", "3.0.0", "3.0.1"), TrsdosRuleSet.TRSDOS_2],
    // UltraDOS 4.1 and 4.2, system and data disks, TRSDOS 2.x's rules.
    [makeDosName(DosFamily.ULTRADOS, "4.1"), TrsdosRuleSet.TRSDOS_2],
    [makeDosName(DosFamily.ULTRADOS, "4.2"), TrsdosRuleSet.TRSDOS_2],
    [makeDosName(DosFamily.ULTRADOS), undefined],
    // The Model 4's RAPIDOS; its FORMAT's data disks are "1.3 or 1.5".
    [makeDosName(DosFamily.RAPIDOS, "1.3"), TrsdosRuleSet.TRSDOS_6],
    [makeDosName(DosFamily.RAPIDOS, "1.5"), TrsdosRuleSet.TRSDOS_6],
    [makeDosName(DosFamily.RAPIDOS, "1.3", "1.5"), TrsdosRuleSet.TRSDOS_6],
    [makeDosName(DosFamily.RAPIDOS, "2.0"), TrsdosRuleSet.TRSDOS_6],
    [makeDosName(DosFamily.RAPIDOS), undefined],
    [makeDosName(DosFamily.SUPER_UTILITY_PLUS, "3.1"), undefined],
    [makeDosName(DosFamily.UNKNOWN), undefined],
];

/**
 * Names of DOSes on the TRSDOS 1.3 layout, and the rule set each follows.
 */
const LAYOUT_1_3_NAMES: [DosName, TrsdosRuleSet | undefined][] = [
    [makeDosName(DosFamily.TRSDOS, "1.1"), TrsdosRuleSet.TRSDOS_1_3],
    [makeDosName(DosFamily.TRSDOS, "1.3"), TrsdosRuleSet.TRSDOS_1_3],
    [makeDosName(DosFamily.TRSDOS, "1.3.2"), TrsdosRuleSet.TRSDOS_1_3],
    [makeDosName(DosFamily.TRSDOS, "1.3I"), TrsdosRuleSet.TRSDOS_1_3],
    [makeDosName(DosFamily.TRSDOS, "1.4"), TrsdosRuleSet.TRSDOS_1_3],
    [makeDosName(DosFamily.TRSDOS, "1.5"), TrsdosRuleSet.TRSDOS_1_3],
    [makeDosName(DosFamily.TRSDOS, "1.x"), TrsdosRuleSet.TRSDOS_1_3],
    [makeDosName(DosFamily.SUPERDOS, "1.3"), TrsdosRuleSet.TRSDOS_1_3],
    [makeDosName(DosFamily.SUPERDOS, "1.2"), undefined],
    [makeDosName(DosFamily.DOS500, "1.3"), TrsdosRuleSet.TRSDOS_1_3],
    [makeDosName(DosFamily.DOS500, "1.2"), undefined],
    [makeDosName(DosFamily.XDOS), TrsdosRuleSet.TRSDOS_1_3],
    [makeDosName(DosFamily.LAZYDOS), undefined],
    [makeDosName(DosFamily.RAPIDOS, "1.3"), TrsdosRuleSet.TRSDOS_1_3],
    // Only the Model 4 had 1.5.
    [makeDosName(DosFamily.RAPIDOS, "1.5"), undefined],
    [makeDosName(DosFamily.UNKNOWN), undefined],
];

describe("ruleSetForDosName", () => {
    it("maps the names on the 2.3 layout", () => {
        for (const [name, expected] of LAYOUT_2_3_NAMES) {
            expect(ruleSetForDosName(name, TrsdosVersion.V2_3), dosNameToString(name)).to.equal(expected);
        }
    });

    it("maps the names on the 1.3 layout", () => {
        for (const [name, expected] of LAYOUT_1_3_NAMES) {
            expect(ruleSetForDosName(name, TrsdosVersion.V1_3), dosNameToString(name)).to.equal(expected);
        }
    });

    it("maps TRSDOS 2.7 and 2.8 on the 2.7 layout, and nothing else", () => {
        for (const version of ["2.7DD", "2.7SD", "2.8.0", "2.8", "2.7"]) {
            expect(ruleSetForDosName(trsdos(version), TrsdosVersion.V2_7), version).to.equal(TrsdosRuleSet.TRSDOS_2_7);
        }
        for (const name of [trsdos("2.77D"), trsdos("2.3"), trsdos("2.x"), makeDosName(DosFamily.LDOS, "5.3")]) {
            expect(ruleSetForDosName(name, TrsdosVersion.V2_7), dosNameToString(name)).to.be.undefined;
        }
    });

    it("maps NEWDOS/80 version 2 on the 2.3 layout only", () => {
        const v2 = makeDosName(DosFamily.NEWDOS_80, "2.X");
        expect(ruleSetForDosName(v2, TrsdosVersion.V2_3)).to.equal(TrsdosRuleSet.NEWDOS_80);
        expect(ruleSetForDosName(v2, TrsdosVersion.V1_3)).to.be.undefined;
    });

    it("rejects a name whose layout doesn't fit its rule set", () => {
        expect(ruleSetForDosName(makeDosName(DosFamily.LDOS, "5.1.4"), TrsdosVersion.V1_3)).to.be.undefined;
        expect(ruleSetForDosName(trsdos("2.3"), TrsdosVersion.V1_3)).to.be.undefined;
        expect(ruleSetForDosName(trsdos("1.3"), TrsdosVersion.V2_3)).to.be.undefined;
        expect(ruleSetForDosName(trsdos("6.2.0"), TrsdosVersion.V2_7)).to.be.undefined;
        expect(ruleSetForDosName(trsdos("2.8.0"), TrsdosVersion.V2_3)).to.be.undefined;
        expect(ruleSetForDosName(trsdos("2.7DD"), TrsdosVersion.V1_3)).to.be.undefined;
    });

    it("needs every release in a list to have the same rule set", () => {
        expect(ruleSetForDosName(makeDosName(DosFamily.TRSDOS, "2.3", "2.3B"), TrsdosVersion.V2_3)).to.be.undefined;
        expect(ruleSetForDosName(makeDosName(DosFamily.TRSDOS, "2.3", "6.2"), TrsdosVersion.V2_3)).to.be.undefined;
    });

    it("goes by the passwords flag, not by how many releases there are", () => {
        const dosplus = makeDosName(DosFamily.DOSPLUS, "3.2.1", "3.3", "3.4");
        expect(ruleSetForDosName(dosplus, TrsdosVersion.V2_3)).to.equal(TrsdosRuleSet.DOSPLUS);
        expect(ruleSetForDosName({...dosplus, fromPasswordsOnly: true}, TrsdosVersion.V2_3)).to.be.undefined;
        const single = {...makeDosName(DosFamily.DOSPLUS, "3.3"), fromPasswordsOnly: true};
        expect(ruleSetForDosName(single, TrsdosVersion.V2_3)).to.be.undefined;
    });

    it("gives a name with another candidate family a rule set only if both have the same one", () => {
        // Two families with different rule sets: neither one's rules are safe.
        const ldosOrTrsdos = {...makeDosName(DosFamily.LDOS, "5.3.1"), or: trsdos("2.3")};
        expect(ruleSetForDosName(ldosOrTrsdos, TrsdosVersion.V2_3)).to.be.undefined;
        // One with rules and one without.
        const ldosOrDosplusII = {...makeDosName(DosFamily.LDOS, "5.3.1"), or: makeDosName(DosFamily.DOSPLUS_II, "2.0")};
        expect(ruleSetForDosName(ldosOrDosplusII, TrsdosVersion.V2_3)).to.be.undefined;
        const dosplusIIOrLdos = {...makeDosName(DosFamily.DOSPLUS_II, "2.0"), or: makeDosName(DosFamily.LDOS, "5.3.1")};
        expect(ruleSetForDosName(dosplusIIOrLdos, TrsdosVersion.V2_3)).to.be.undefined;
        // MultiDOS II and MultiDOS 1.x have the same rules.
        const multidosIIOrMultidos1 = {...makeDosName(DosFamily.MULTIDOS_II), or: makeDosName(DosFamily.MULTIDOS, "1.6")};
        expect(ruleSetForDosName(multidosIIOrMultidos1, TrsdosVersion.V2_3)).to.equal(TrsdosRuleSet.MULTIDOS);
        // Two with different rules.
        const vtos3OrVtos4 = {...makeDosName(DosFamily.VTOS, "3.0"), or: makeDosName(DosFamily.VTOS, "4.0")};
        expect(ruleSetForDosName(vtos3OrVtos4, TrsdosVersion.V2_3)).to.be.undefined;
        const multiDosOrLdos5 = {...makeDosName(DosFamily.MULTIDOS, "5.11"), or: makeDosName(DosFamily.LDOS, "5.3.1")};
        expect(ruleSetForDosName(multiDosOrLdos5, TrsdosVersion.V2_3)).to.be.undefined;
        // Two names for the same rules.
        const ldosOrVtos4 = {...makeDosName(DosFamily.LDOS, "5.3.1"), or: makeDosName(DosFamily.VTOS, "4.0")};
        expect(ruleSetForDosName(ldosOrVtos4, TrsdosVersion.V2_3)).to.equal(TrsdosRuleSet.LDOS_5);
        const trsdosOrLsdos = {...trsdos("6.2"), or: makeDosName(DosFamily.LS_DOS, "6.3.1")};
        expect(ruleSetForDosName(trsdosOrLsdos, TrsdosVersion.V2_3)).to.equal(TrsdosRuleSet.TRSDOS_6);
        // As the decoder names these: the same rules (MultiDOS 4.01 and later's).
        const multiDosOrEsoteric = {...makeDosName(DosFamily.MULTIDOS, "5.11"), or: makeDosName(DosFamily.ESOTERIC, "2.12")};
        expect(ruleSetForDosName(multiDosOrEsoteric, TrsdosVersion.V2_3)).to.equal(TrsdosRuleSet.MULTIDOS_4);
    });
});

describe("trsdosKillClearingForDisk", () => {
    it("clears only byte 0 on SuperDOS 1.3, whose KILL keeps the entry", () => {
        expect(trsdosKillClearingForDisk(TrsdosRuleSet.TRSDOS_1_3, makeDosName(DosFamily.SUPERDOS, "1.3")))
            .to.equal(TrsdosKillClearing.BYTE_0);
        expect(trsdosKillZeroesEntry(TrsdosRuleSet.TRSDOS_1_3, makeDosName(DosFamily.SUPERDOS, "1.3"))).to.equal(false);
    });
    it("clears only byte 0 on NEWDOS 2.1, whose KILL keeps the entry", () => {
        expect(trsdosKillClearingForDisk(TrsdosRuleSet.TRSDOS_2, makeDosName(DosFamily.NEWDOS, "2.1")))
            .to.equal(TrsdosKillClearing.BYTE_0);
        expect(trsdosKillClearingForDisk(TrsdosRuleSet.TRSDOS_2, makeDosName(DosFamily.TRSDOS, "2.3")))
            .to.equal(TrsdosKillClearing.WHOLE_ENTRY);
    });
    it("keeps the rule set's clearing for TRSDOS 1.3 itself", () => {
        expect(trsdosKillClearingForDisk(TrsdosRuleSet.TRSDOS_1_3, makeDosName(DosFamily.TRSDOS, "1.3")))
            .to.equal(TrsdosKillClearing.WHOLE_ENTRY);
        expect(trsdosKillClearingForDisk(TrsdosRuleSet.TRSDOS_1_3, undefined)).to.equal(TrsdosKillClearing.WHOLE_ENTRY);
        expect(trsdosKillZeroesEntry(TrsdosRuleSet.TRSDOS_1_3)).to.equal(true);
    });
});

describe("identifyTrsdosRuleSet", () => {
    it("recognizes a TRSDOS 2.x data disk", () => {
        const trsdos = decodeTrsdos(makeTrsdos23TestDisk([]))!;
        expect(trsdos.nameAndVersion).to.equal("TRSDOS 2.x");
        expect(identifyTrsdosRuleSet(trsdos)).to.eql({ruleSet: TrsdosRuleSet.TRSDOS_2, recognized: true});
    });

    it("doesn't recognize a disk of an unknown DOS", () => {
        const trsdos = decodeTrsdos(makeTrsdos23TestDisk([]))!;
        expect(identifyTrsdosRuleSet(withDosName(trsdos, UNKNOWN_DOS_NAME))).to.eql({ruleSet: undefined, recognized: false});
    });

    it("doesn't recognize a disk named only by the utility that formatted it", () => {
        const trsdos = decodeTrsdos(makeTrsdos23TestDisk([]))!;
        expect(identifyTrsdosRuleSet(withDosName(trsdos, makeDosName(DosFamily.SUPER_UTILITY_PLUS, "3.1")))).to.eql({ruleSet: undefined, recognized: false});
    });

    it("recognizes a DOS that we have no rules for", () => {
        const trsdos = decodeTrsdos(makeTrsdos23TestDisk([]))!;
        expect(identifyTrsdosRuleSet(withDosName(trsdos, makeDosName(DosFamily.DOSPLUS_II, "2.0")))).to.eql({ruleSet: undefined, recognized: true});
    });
});

describe("rule set names", () => {
    it("lists every rule set once, in enum order", () => {
        const values = Object.values(TrsdosRuleSet).filter(value => typeof value === "number");
        expect([...TRSDOS_RULE_SETS]).to.eql(values);
    });

    it("round-trips the CLI names, in any case", () => {
        for (const ruleSet of TRSDOS_RULE_SETS) {
            const cliName = trsdosRuleSetCliName(ruleSet);
            expect(parseTrsdosRuleSet(cliName)).to.equal(ruleSet);
            expect(parseTrsdosRuleSet(cliName.toUpperCase())).to.equal(ruleSet);
        }
    });

    it("has different CLI names and display names", () => {
        expect(new Set(TRSDOS_RULE_SETS.map(trsdosRuleSetCliName)).size).to.equal(TRSDOS_RULE_SETS.length);
        expect(new Set(TRSDOS_RULE_SETS.map(trsdosRuleSetToString)).size).to.equal(TRSDOS_RULE_SETS.length);
        expect(trsdosRuleSetToString(TrsdosRuleSet.TRSDOS_2)).to.equal("TRSDOS 2.x");
        expect(trsdosRuleSetCliName(TrsdosRuleSet.TRSDOS_1_3)).to.equal("trsdos-1.3");
    });

    it("accepts the aliases for TRSDOS 6 and TRSDOS 2.8", () => {
        expect(parseTrsdosRuleSet("ldos-6")).to.equal(TrsdosRuleSet.TRSDOS_6);
        expect(parseTrsdosRuleSet("LS-DOS-6")).to.equal(TrsdosRuleSet.TRSDOS_6);
        expect(parseTrsdosRuleSet("trsdos-2.7")).to.equal(TrsdosRuleSet.TRSDOS_2_7);
        expect(parseTrsdosRuleSet("TRSDOS-2.8")).to.equal(TrsdosRuleSet.TRSDOS_2_7);
    });

    it("accepts the NEWDOS/80 names", () => {
        expect(parseTrsdosRuleSet("newdos-80")).to.equal(TrsdosRuleSet.NEWDOS_80);
        expect(parseTrsdosRuleSet("NEWDOS/80")).to.equal(TrsdosRuleSet.NEWDOS_80);
        expect(parseTrsdosRuleSet("newdos80")).to.equal(TrsdosRuleSet.NEWDOS_80);
    });

    it("accepts the DOSPLUS IV names", () => {
        expect(parseTrsdosRuleSet("dosplus-iv")).to.equal(TrsdosRuleSet.DOSPLUS_IV);
        expect(parseTrsdosRuleSet("DOSPLUS-4")).to.equal(TrsdosRuleSet.DOSPLUS_IV);
        expect(parseTrsdosRuleSet("dosplus4")).to.equal(TrsdosRuleSet.DOSPLUS_IV);
        expect(parseTrsdosRuleSet("dosplus")).to.equal(TrsdosRuleSet.DOSPLUS);
    });

    it("accepts the MultiDOS names", () => {
        expect(parseTrsdosRuleSet("multidos")).to.equal(TrsdosRuleSet.MULTIDOS);
        expect(parseTrsdosRuleSet("multidos-2.10")).to.equal(TrsdosRuleSet.MULTIDOS_2_10);
        expect(parseTrsdosRuleSet("MultiDOS-2.1")).to.equal(TrsdosRuleSet.MULTIDOS_2_10);
        expect(parseTrsdosRuleSet("multidos-4")).to.equal(TrsdosRuleSet.MULTIDOS_4);
        expect(parseTrsdosRuleSet("esoteric")).to.equal(TrsdosRuleSet.MULTIDOS_4);
    });

    it("rejects other names", () => {
        expect(parseTrsdosRuleSet("")).to.be.undefined;
        expect(parseTrsdosRuleSet("trsdos")).to.be.undefined;
    });
});

describe("trsdosRuleSetLayout", () => {
    it("gives TRSDOS 1.3 and 2.7 their own layouts and the rest the 2.3 layout", () => {
        for (const ruleSet of TRSDOS_RULE_SETS) {
            const expected = ruleSet === TrsdosRuleSet.TRSDOS_1_3 ? TrsdosVersion.V1_3 :
                ruleSet === TrsdosRuleSet.TRSDOS_2_7 ? TrsdosVersion.V2_7 : TrsdosVersion.V2_3;
            expect(trsdosRuleSetLayout(ruleSet)).to.equal(expected);
        }
    });
});

describe("ruleSetForDisk", () => {
    const frehd = makeBootLoaderName(BootLoader.FREHD);
    const bfloader = makeBootLoaderName(BootLoader.BFLOADER);

    it("gives a recognized DOS its own rules, whatever a loader without rules says", () => {
        const ldos = makeDosName(DosFamily.LDOS, "5.3");
        expect(ruleSetForDisk(ldos, frehd, TrsdosVersion.V2_3)).to.equal(TrsdosRuleSet.LDOS_5);
        expect(ruleSetForDisk(ldos, undefined, TrsdosVersion.V2_3)).to.equal(TrsdosRuleSet.LDOS_5);
    });

    it("gives an unknown DOS that boots SuperMOVE or File Transfer LDOS 5's rules, and Kim Watt's boot loader none", () => {
        for (const loader of [BootLoader.SUPERMOVE, BootLoader.KIM_WATT_FILE_TRANSFER, BootLoader.ZIPCOPY]) {
            expect(ruleSetForDisk(UNKNOWN_DOS_NAME, makeBootLoaderName(loader), TrsdosVersion.V2_3))
                .to.equal(TrsdosRuleSet.LDOS_5);
        }
        expect(ruleSetForDisk(UNKNOWN_DOS_NAME, makeBootLoaderName(BootLoader.KIM_WATT_BOOT), TrsdosVersion.V2_3))
            .to.be.undefined;
    });

    it("keeps a recognized DOS's rules under SuperMOVE", () => {
        expect(ruleSetForDisk(makeDosName(DosFamily.DOSPLUS, "3.2"), makeBootLoaderName(BootLoader.SUPERMOVE),
            TrsdosVersion.V2_3)).to.equal(TrsdosRuleSet.DOSPLUS);
    });

    it("gives a disk no rules when its loader refuses, even if the DOS is recognized", () => {
        expect(ruleSetForDisk(makeDosName(DosFamily.LDOS, "5.3"), bfloader, TrsdosVersion.V2_3)).to.be.undefined;
        expect(ruleSetForDisk(makeDosName(DosFamily.TRSDOS, "1.3"), bfloader, TrsdosVersion.V1_3)).to.be.undefined;
    });

    it("gives an unknown DOS no rules under FreHD's loader, which has no opinion", () => {
        expect(ruleSetForDisk(UNKNOWN_DOS_NAME, frehd, TrsdosVersion.V2_3)).to.be.undefined;
    });

    it("gives an unknown DOS no rules under Big Five's loader, which refuses", () => {
        expect(ruleSetForDisk(UNKNOWN_DOS_NAME, bfloader, TrsdosVersion.V2_3)).to.be.undefined;
    });
});

describe("identifyTrsdosRuleSet with a boot loader", () => {
    /**
     * Decode a test disk and give it this DOS name and loader.
     */
    function identify(dosName: DosName, bootLoader: ReturnType<typeof makeBootLoaderName> | undefined) {
        const disk = decodeTrsdos(makeTrsdos23TestDisk([]))!;
        Object.defineProperty(disk, "dosName", {value: dosName});
        Object.defineProperty(disk, "bootLoader", {value: bootLoader});
        return identifyTrsdosRuleSet(disk);
    }

    it("leaves an unknown DOS that boots FreHD unrecognized, so --dos works", () => {
        expect(identify(UNKNOWN_DOS_NAME, makeBootLoaderName(BootLoader.FREHD)))
            .to.eql({ruleSet: undefined, recognized: false});
    });

    it("counts an unknown DOS that boots BFLOADER as recognized but without rules", () => {
        expect(identify(UNKNOWN_DOS_NAME, makeBootLoaderName(BootLoader.BFLOADER)))
            .to.eql({ruleSet: undefined, recognized: true});
    });

    it("uses a recognized DOS's rules under FreHD's loader", () => {
        expect(identify(makeDosName(DosFamily.LDOS, "5.3"), makeBootLoaderName(BootLoader.FREHD)))
            .to.eql({ruleSet: TrsdosRuleSet.LDOS_5, recognized: true});
    });
});
