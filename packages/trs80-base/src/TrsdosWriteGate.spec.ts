import {describe, expect, it} from "vitest";
import {decodeDmkFloppyDisk, DmkFloppyDisk} from "./DmkFloppyDisk.js";
import {Density, FloppyDisk, type FloppyDiskGeometry, SectorData, SectorPosition} from "./FloppyDisk.js";
import {type Jv1FloppyDisk} from "./Jv1FloppyDisk.js";
import {decodeTrsdos, isDataDiskMessageStub, Trsdos, TrsdosVersion} from "./Trsdos.js";
import {TrsdosFindingKind} from "./TrsdosCheck.js";
import {formatTrsdosDataDisk, TrsdosFormatDos} from "./TrsdosFormat.js";
import {TrsdosRuleSet} from "./TrsdosRuleSet.js";
import {BootLoader, type BootLoaderName, makeBootLoaderName} from "./BootLoader.js";
import {DosFamily, type DosName, makeDosName, UNKNOWN_DOS_NAME} from "./DosName.js";
import {makeTrsdos23TestDisk, type TestDiskOptions, type TestFile} from "./TrsdosTestDisk.js";
import {
    countSectorsOutsideFiles,
    directorySizesTried,
    dirSysCoversDirectory,
    evaluateDosRules,
    evaluateTrsdosWriteGate,
    gatProvesSides,
    secondSideShowsOneSidedUse,
    sidesAreUnproven,
    TrsdosWriteAccess,
    trsdosWriteAccessForBlockerKinds,
    trsdosWriteAccessToString,
    type TrsdosWriteBlocker,
    TrsdosWriteBlockerKind,
    trsdosWriteBlockerKindAccess,
    trsdosWriteBlockerKindToString,
    imageCantHoldDirectoryMessage,
    unsupportedLayoutMessage,
    writeProtectionMessage,
} from "./TrsdosWriteGate.js";

/**
 * A floppy that wraps another and can't be written, like the image formats that are read-only.
 */
class ReadOnlyTestDisk extends FloppyDisk {
    public readonly className = "ReadOnlyTestDisk";
    private readonly inner: Jv1FloppyDisk;

    constructor(inner: Jv1FloppyDisk) {
        super(inner.binary, undefined, []);
        this.inner = inner;
    }

    /**
     * The name that the gate pulls the format out of.
     */
    public getDescription(): string {
        return "Floppy disk (TST)";
    }

    /**
     * The wrapped disk's geometry.
     */
    public getGeometry(): FloppyDiskGeometry {
        return this.inner.getGeometry();
    }

    /**
     * Read from the wrapped disk.
     */
    public readSector(sectorPosition: SectorPosition): SectorData | undefined {
        return this.inner.readSector(sectorPosition);
    }
}

/**
 * Make a test disk and decode it as TRSDOS, failing the test if it doesn't decode.
 */
function decode(files: TestFile[] = [], options: TestDiskOptions = {}): Trsdos {
    const trsdos = decodeTrsdos(makeTrsdos23TestDisk(files, options));
    if (trsdos === undefined) {
        throw new Error("Test disk didn't decode as TRSDOS");
    }
    return trsdos;
}

/**
 * The kinds of the blockers, in order.
 */
function kinds(blockers: TrsdosWriteBlocker[]): TrsdosWriteBlockerKind[] {
    return blockers.map(blocker => blocker.kind);
}

/**
 * Make the decoded disk claim to be from another DOS, since the test disk can't carry a banner.
 */
function withName(trsdos: Trsdos, dosName: DosName): Trsdos {
    Object.defineProperty(trsdos, "dosName", {value: dosName});
    return trsdos;
}

/**
 * Make the decoded disk claim to boot this loader, since the test disk's boot sector is blank.
 */
function withLoader(trsdos: Trsdos, bootLoader: BootLoaderName): Trsdos {
    Object.defineProperty(trsdos, "bootLoader", {value: bootLoader});
    return trsdos;
}

/**
 * Make another interpretation of the same disk, for exercising the gate on layouts the decoder
 * wouldn't pick for the test disk.
 */
function reinterpret(trsdos: Trsdos, version: TrsdosVersion, granulesPerLump: number, granulesPerDir: number): Trsdos {
    return new Trsdos(trsdos.disk, trsdos.geometry, version, trsdos.allocationSides, granulesPerLump,
        trsdos.sectorsPerGranule, trsdos.dirLumpNumber, granulesPerDir, 0);
}

describe("evaluateTrsdosWriteGate", () => {
    it("lets a clean single-sided disk be written", () => {
        const gate = evaluateTrsdosWriteGate(decode([
            {name: "HELLO/BAS", extents: [{lump: 3, granuleOffset: 0, granuleCount: 2}], size: 1000},
            {name: "WORLD/TXT", extents: [{lump: 5, granuleOffset: 0, granuleCount: 1}, {lump: 8, granuleOffset: 1, granuleCount: 1}]},
        ]));

        expect(gate.blockers).to.eql([]);
        expect(gate.access).to.equal(TrsdosWriteAccess.WRITABLE);
        expect(gate.check.findings).to.eql([]);
    });

    it("lets a disk be written whose BOOT/SYS shares a granule of the boot cylinder", () => {
        const gate = evaluateTrsdosWriteGate(decode([
            {name: "SYS7/SYS", system: true, extents: [{lump: 0, granuleOffset: 0, granuleCount: 1}]},
        ]));

        expect(gate.access).to.equal(TrsdosWriteAccess.WRITABLE);
    });

    it("lets an empty disk be written", () => {
        expect(evaluateTrsdosWriteGate(decode()).access).to.equal(TrsdosWriteAccess.WRITABLE);
    });

    it("allows only repairs on a damaged file system", () => {
        const gate = evaluateTrsdosWriteGate(decode([
            {name: "HELLO/CMD", extents: [{lump: 5, granuleOffset: 0, granuleCount: 2}]},
            {name: "GAME/BAS", extents: [{lump: 5, granuleOffset: 0, granuleCount: 3}]},
        ]));

        expect(gate.access).to.equal(TrsdosWriteAccess.REPAIR_ONLY);
        expect(kinds(gate.blockers)).to.eql([TrsdosWriteBlockerKind.DAMAGE]);
        expect(gate.blockers[0].forceable).to.equal(true);
        // The shared granules are one finding, but the HIT bytes aren't wrong and nothing else is.
        expect(gate.blockers[0].message).to.contain("(1 problem)");
        expect(gate.check.findings.length).to.equal(1);
    });

    it("counts every damage finding in the one blocker", () => {
        const gate = evaluateTrsdosWriteGate(decode([
            {name: "HELLO/CMD", extents: [{lump: 5, granuleOffset: 0, granuleCount: 2}]},
            {name: "GAME/BAS", extents: [{lump: 5, granuleOffset: 0, granuleCount: 3}]},
            {name: "BAD/DAT", extents: [{lump: 9, granuleOffset: 0, granuleCount: 1}], hitByte: 0x55},
        ]));

        expect(gate.access).to.equal(TrsdosWriteAccess.REPAIR_ONLY);
        expect(kinds(gate.blockers)).to.eql([TrsdosWriteBlockerKind.DAMAGE]);
        expect(gate.check.findings.map(finding => finding.kind)).to.include(TrsdosFindingKind.HIT_MISMATCH);
        expect(gate.blockers[0].message).to.contain("(2 problems)");
    });

    it("makes a disk read-only, one blocker per finding, when its layout is in doubt", () => {
        // Clear the unused bits of the GAT byte for cylinder 3, which the DOS always sets.
        const disk = makeTrsdos23TestDisk([{name: "HELLO/BAS", extents: [{lump: 3, granuleOffset: 0, granuleCount: 1}]}]);
        const gatPosition = SectorPosition.make(17, 0, 0);
        const gatSector = disk.readSector(gatPosition)!;
        const data = new Uint8Array(gatSector.data);
        data[3] = 0x01;
        disk.writeSector(gatPosition, new SectorData(data, gatPosition, Density.SINGLE));
        const trsdos = decodeTrsdos(disk)!;

        const gate = evaluateTrsdosWriteGate(trsdos);

        expect(gate.access).to.equal(TrsdosWriteAccess.READ_ONLY);
        const layoutBlockers = gate.blockers.filter(blocker => blocker.kind === TrsdosWriteBlockerKind.LAYOUT_DOUBT);
        const layoutFindings = gate.check.findings.filter(finding => finding.kind === TrsdosFindingKind.GAT_NOT_STRICT);
        expect(layoutFindings.length).to.equal(1);
        expect(layoutBlockers.map(blocker => blocker.message)).to.eql(layoutFindings.map(finding => finding.message));
        expect(layoutBlockers[0].forceable).to.equal(true);
    });

    it("makes a write-protected disk read-only", () => {
        const disk = makeTrsdos23TestDisk([]);
        disk.setMountedWriteProtected(true);

        const gate = evaluateTrsdosWriteGate(decodeTrsdos(disk)!);

        expect(gate.access).to.equal(TrsdosWriteAccess.READ_ONLY);
        expect(kinds(gate.blockers)).to.eql([TrsdosWriteBlockerKind.WRITE_PROTECTED]);
        expect(gate.blockers[0].message).to.equal("The image is mounted write-protected.");
    });

    it("lists the blockers in the order of the enum", () => {
        // Write-protected and damaged: the write protection comes first.
        const disk = makeTrsdos23TestDisk([
            {name: "HELLO/CMD", extents: [{lump: 5, granuleOffset: 0, granuleCount: 2}]},
            {name: "GAME/BAS", extents: [{lump: 5, granuleOffset: 0, granuleCount: 3}]},
        ]);
        disk.setMountedWriteProtected(true);

        const gate = evaluateTrsdosWriteGate(decodeTrsdos(disk)!);

        expect(kinds(gate.blockers)).to.eql([TrsdosWriteBlockerKind.WRITE_PROTECTED, TrsdosWriteBlockerKind.DAMAGE]);
        expect(gate.access).to.equal(TrsdosWriteAccess.READ_ONLY);
    });

    it("can't be forced on a layout we can't write", () => {
        const trsdos = decode();
        // Four granules per lump on two-granule cylinders means lumps that aren't cylinders.
        const lumpy = reinterpret(trsdos, TrsdosVersion.V2_3, 4, 4);
        expect(lumpy.lumpsAreCylinders).to.equal(false);

        const gate = evaluateTrsdosWriteGate(lumpy);

        expect(gate.access).to.equal(TrsdosWriteAccess.READ_ONLY);
        const unsupported = gate.blockers.find(blocker => blocker.kind === TrsdosWriteBlockerKind.UNSUPPORTED_LAYOUT);
        expect(unsupported).not.to.be.undefined;
        expect(unsupported!.forceable).to.equal(false);
        // The sides and directory size don't matter for a layout we can't write.
        expect(kinds(gate.blockers)).not.to.include(TrsdosWriteBlockerKind.DIRECTORY_SIZE_UNPROVEN);
    });
});

describe("the gate's DOS rules", () => {
    it("takes the rule set from the disk's name", () => {
        const gate = evaluateTrsdosWriteGate(decode());
        expect(decode().nameAndVersion).to.equal("TRSDOS 2.x");
        expect(gate.ruleSet).to.equal(TrsdosRuleSet.TRSDOS_2);
        expect(gate.access).to.equal(TrsdosWriteAccess.WRITABLE);
    });

    it("lets the user's rule set agree with the disk", () => {
        const gate = evaluateTrsdosWriteGate(decode(), TrsdosRuleSet.TRSDOS_2);
        expect(gate.blockers).to.eql([]);
        expect(gate.ruleSet).to.equal(TrsdosRuleSet.TRSDOS_2);
    });

    it("lets the user name the rules of a disk that doesn't say", () => {
        const unknown = withName(decode(), UNKNOWN_DOS_NAME);
        const gate = evaluateTrsdosWriteGate(unknown, TrsdosRuleSet.LDOS_5);
        expect(gate.blockers).to.eql([]);
        expect(gate.ruleSet).to.equal(TrsdosRuleSet.LDOS_5);
        expect(gate.access).to.equal(TrsdosWriteAccess.WRITABLE);
    });

    it("blocks a disk that doesn't say which DOS wrote it", () => {
        const gate = evaluateTrsdosWriteGate(withName(decode(), UNKNOWN_DOS_NAME));
        expect(gate.access).to.equal(TrsdosWriteAccess.READ_ONLY);
        expect(kinds(gate.blockers)).to.eql([TrsdosWriteBlockerKind.UNKNOWN_DOS]);
        expect(gate.blockers[0].forceable).to.equal(false);
        expect(gate.blockers[0].message).to.contain("--dos");
        expect(gate.ruleSet).to.be.undefined;
    });

    it("writes a Super Utility+ data disk by TRSDOS 2.x's rules, and by any other that --dos names", () => {
        const name = makeDosName(DosFamily.SUPER_UTILITY_PLUS, "3.1");
        const unnamed = evaluateTrsdosWriteGate(withName(decode(), name));
        expect(unnamed.blockers).to.eql([]);
        expect(unnamed.ruleSet).to.equal(TrsdosRuleSet.TRSDOS_2);
        const named = evaluateTrsdosWriteGate(withName(decode(), name), TrsdosRuleSet.DOSPLUS);
        expect(named.blockers).to.eql([]);
        expect(named.ruleSet).to.equal(TrsdosRuleSet.DOSPLUS);
    });

    it("treats an unknown DOS that boots FreHD like one that doesn't say", () => {
        const frehd = makeBootLoaderName(BootLoader.FREHD);
        const blocked = evaluateTrsdosWriteGate(withLoader(withName(decode(), UNKNOWN_DOS_NAME), frehd));
        expect(kinds(blocked.blockers)).to.eql([TrsdosWriteBlockerKind.UNKNOWN_DOS]);
        const named = evaluateTrsdosWriteGate(withLoader(withName(decode(), UNKNOWN_DOS_NAME), frehd),
            TrsdosRuleSet.LDOS_5);
        expect(named.blockers).to.eql([]);
        expect(named.ruleSet).to.equal(TrsdosRuleSet.LDOS_5);
    });

    it("follows a recognized DOS's rules whatever FreHD's loader says", () => {
        const frehd = makeBootLoaderName(BootLoader.FREHD);
        const gate = evaluateTrsdosWriteGate(withLoader(withName(decode(), makeDosName(DosFamily.LDOS, "5.3")), frehd));
        expect(gate.blockers).to.eql([]);
        expect(gate.ruleSet).to.equal(TrsdosRuleSet.LDOS_5);
    });

    it("writes an unknown DOS that boots SuperMOVE, the File Transfer Utility, or ZIPCOPY under LDOS 5's rules", () => {
        for (const loader of [BootLoader.SUPERMOVE, BootLoader.KIM_WATT_FILE_TRANSFER, BootLoader.ZIPCOPY]) {
            const gate = evaluateTrsdosWriteGate(withLoader(withName(decode(), UNKNOWN_DOS_NAME),
                makeBootLoaderName(loader)));
            expect(gate.blockers).to.eql([]);
            expect(gate.ruleSet).to.equal(TrsdosRuleSet.LDOS_5);
        }
    });

    it("keeps an unknown DOS that boots only Kim Watt's boot loader unwritable without --dos", () => {
        const kimWatt = makeBootLoaderName(BootLoader.KIM_WATT_BOOT);
        const blocked = evaluateTrsdosWriteGate(withLoader(withName(decode(), UNKNOWN_DOS_NAME), kimWatt));
        expect(kinds(blocked.blockers)).to.eql([TrsdosWriteBlockerKind.UNKNOWN_DOS]);
        const named = evaluateTrsdosWriteGate(withLoader(withName(decode(), UNKNOWN_DOS_NAME), kimWatt),
            TrsdosRuleSet.LDOS_5);
        expect(named.blockers).to.eql([]);
    });

    it("follows a recognized DOS's rules whatever SuperMOVE's loader says", () => {
        const gate = evaluateTrsdosWriteGate(withLoader(withName(decode(), makeDosName(DosFamily.TRSDOS, "2.3")),
            makeBootLoaderName(BootLoader.SUPERMOVE)));
        expect(gate.ruleSet).to.equal(TrsdosRuleSet.TRSDOS_2);
    });

    it("blocks --dos against the rules of a disk that boots SuperMOVE", () => {
        const gate = evaluateTrsdosWriteGate(withLoader(withName(decode(), UNKNOWN_DOS_NAME),
            makeBootLoaderName(BootLoader.SUPERMOVE)), TrsdosRuleSet.TRSDOS_2);
        expect(kinds(gate.blockers)).to.eql([TrsdosWriteBlockerKind.DOS_MISMATCH]);
        expect(gate.blockers[0].message).to.equal("The disk boots SuperMOVE, not --dos trsdos-2.");
    });

    it("refuses a disk that boots Big Five's loader, and lets --dos be forced", () => {
        const bf = makeBootLoaderName(BootLoader.BFLOADER);
        const refused = evaluateTrsdosWriteGate(withLoader(withName(decode(), UNKNOWN_DOS_NAME), bf));
        expect(kinds(refused.blockers)).to.eql([TrsdosWriteBlockerKind.UNSUPPORTED_DOS]);
        expect(refused.blockers[0].forceable).to.equal(false);
        expect(refused.blockers[0].message).to.equal("Writing disks that boot Big Five BFLOADER isn't supported.");
        expect(refused.ruleSet).to.be.undefined;

        const named = evaluateTrsdosWriteGate(withLoader(withName(decode(), UNKNOWN_DOS_NAME), bf),
            TrsdosRuleSet.LDOS_5);
        expect(kinds(named.blockers)).to.eql([TrsdosWriteBlockerKind.DOS_MISMATCH]);
        expect(named.blockers[0].forceable).to.equal(true);
        expect(named.blockers[0].message).to.equal("The disk boots Big Five BFLOADER, not --dos ldos-5.");
    });

    it("refuses a disk that boots Big Five's loader even if its GAT names a DOS", () => {
        const bf = makeBootLoaderName(BootLoader.BFLOADER);
        const gate = evaluateTrsdosWriteGate(withLoader(withName(decode(), makeDosName(DosFamily.TRSDOS, "2.3")), bf));
        expect(kinds(gate.blockers)).to.eql([TrsdosWriteBlockerKind.UNSUPPORTED_DOS]);
        expect(gate.blockers[0].message).to.equal("Writing disks that boot Big Five BFLOADER isn't supported.");
    });

    it("blocks a DOS that we have no rules for", () => {
        const gate = evaluateTrsdosWriteGate(withName(decode(), makeDosName(DosFamily.DOSPLUS_II, "2.0")));
        expect(gate.access).to.equal(TrsdosWriteAccess.READ_ONLY);
        expect(kinds(gate.blockers)).to.eql([TrsdosWriteBlockerKind.UNSUPPORTED_DOS]);
        expect(gate.blockers[0].forceable).to.equal(false);
        expect(gate.blockers[0].message).to.equal("Writing DOSPLUS II 2.0 disks isn't supported yet.");
    });

    it("blocks a rule set that differs from the disk's DOS, and lets it be forced", () => {
        const gate = evaluateTrsdosWriteGate(withName(decode(), makeDosName(DosFamily.LDOS, "5.1.4")), TrsdosRuleSet.TRSDOS_2);
        expect(gate.access).to.equal(TrsdosWriteAccess.READ_ONLY);
        expect(kinds(gate.blockers)).to.eql([TrsdosWriteBlockerKind.DOS_MISMATCH]);
        expect(gate.blockers[0].forceable).to.equal(true);
        expect(gate.blockers[0].message).to.equal("The disk says it's LDOS 5.1.4, not --dos trsdos-2.");
        expect(gate.ruleSet).to.equal(TrsdosRuleSet.TRSDOS_2);
    });

    it("blocks a rule set that differs from an unsupported DOS", () => {
        const gate = evaluateTrsdosWriteGate(withName(decode(), makeDosName(DosFamily.DOSPLUS_IV, "1.0")), TrsdosRuleSet.DOSPLUS);
        expect(kinds(gate.blockers)).to.eql([TrsdosWriteBlockerKind.DOS_MISMATCH]);
    });

    it("blocks a rule set whose layout isn't the disk's, and can't be forced", () => {
        const gate = evaluateTrsdosWriteGate(decode(), TrsdosRuleSet.TRSDOS_1_3);
        expect(gate.access).to.equal(TrsdosWriteAccess.READ_ONLY);
        expect(kinds(gate.blockers)).to.eql([TrsdosWriteBlockerKind.RULE_SET_LAYOUT_MISMATCH]);
        expect(gate.blockers[0].forceable).to.equal(false);
        expect(gate.blockers[0].message).to.equal(
            "--dos trsdos-1.3 doesn't fit this disk's TRSDOS 2.3-style layout.");
    });

    it("skips the DOS rules for a layout we can't write", () => {
        const lumpy = reinterpret(decode(), TrsdosVersion.V2_3, 4, 4);
        const gate = evaluateTrsdosWriteGate(withName(lumpy, UNKNOWN_DOS_NAME));
        expect(kinds(gate.blockers)).not.to.include(TrsdosWriteBlockerKind.UNKNOWN_DOS);
        expect(kinds(gate.blockers)).to.include(TrsdosWriteBlockerKind.UNSUPPORTED_LAYOUT);
    });

    it("puts the DOS blockers after the layout and before the rest", () => {
        const disk = makeTrsdos23TestDisk([]);
        disk.setMountedWriteProtected(true);
        const gate = evaluateTrsdosWriteGate(withName(decodeTrsdos(disk)!, UNKNOWN_DOS_NAME));
        expect(kinds(gate.blockers)).to.eql([TrsdosWriteBlockerKind.UNKNOWN_DOS, TrsdosWriteBlockerKind.WRITE_PROTECTED]);
    });

    it("decides from the name and layout alone in evaluateDosRules", () => {
        const verdict = evaluateDosRules(makeDosName(DosFamily.LS_DOS, "6.3"), undefined, TrsdosVersion.V2_3, undefined);
        expect(verdict.ruleSet).to.equal(TrsdosRuleSet.TRSDOS_6);
        expect(verdict.blockers).to.eql([]);

        const named = evaluateDosRules(makeDosName(DosFamily.LS_DOS, "6.3"), undefined, TrsdosVersion.V2_3, TrsdosRuleSet.TRSDOS_6);
        expect(named.blockers).to.eql([]);

        // The layout mismatch is reported alone, not also as a DOS mismatch.
        const wrongLayout = evaluateDosRules(makeDosName(DosFamily.TRSDOS, "1.3"), undefined, TrsdosVersion.V1_3, TrsdosRuleSet.LDOS_5);
        expect(wrongLayout.blockers.map(blocker => blocker.kind)).to.eql([TrsdosWriteBlockerKind.RULE_SET_LAYOUT_MISMATCH]);
    });

    it("writes a Super Utility+ data disk by TRSDOS 2.x's rules unless --dos says otherwise", () => {
        const suPlus = makeDosName(DosFamily.SUPER_UTILITY_PLUS, "3.2");
        const verdict = evaluateDosRules(suPlus, undefined, TrsdosVersion.V2_3, undefined);
        expect(verdict.ruleSet).to.equal(TrsdosRuleSet.TRSDOS_2);
        expect(verdict.blockers).to.eql([]);

        // --dos picks another rule set without a DOS mismatch, since the disk names no DOS.
        const named = evaluateDosRules(suPlus, undefined, TrsdosVersion.V2_3, TrsdosRuleSet.TRSDOS_6);
        expect(named.ruleSet).to.equal(TrsdosRuleSet.TRSDOS_6);
        expect(named.blockers).to.eql([]);

        // Not on another layout, and not when it's only one of the candidates.
        const otherLayout = evaluateDosRules(suPlus, undefined, TrsdosVersion.V1_3, undefined);
        expect(otherLayout.blockers.map(blocker => blocker.kind)).to.eql([TrsdosWriteBlockerKind.UNKNOWN_DOS]);
        const candidate = evaluateDosRules({...UNKNOWN_DOS_NAME, or: suPlus}, undefined, TrsdosVersion.V2_3, undefined);
        expect(candidate.ruleSet).to.be.undefined;

        // A boot loader that refuses writes still decides.
        const bfloader = evaluateDosRules(suPlus, makeBootLoaderName(BootLoader.BFLOADER), TrsdosVersion.V2_3, undefined);
        expect(bfloader.blockers.map(blocker => blocker.kind)).to.eql([TrsdosWriteBlockerKind.UNSUPPORTED_DOS]);
    });
});

describe("message-only data disk boot sectors", () => {
    it("writes a data disk by TRSDOS 2.x's rules when its boot sector only prints a message", () => {
        const verdict = evaluateDosRules(UNKNOWN_DOS_NAME, undefined, TrsdosVersion.V2_3, undefined, true);
        expect(verdict.ruleSet).to.equal(TrsdosRuleSet.TRSDOS_2);
        expect(verdict.blockers).to.eql([]);

        // Without the stub, or on another layout, or as one of several candidates, it's still unknown.
        const noStub = evaluateDosRules(UNKNOWN_DOS_NAME, undefined, TrsdosVersion.V2_3, undefined, false);
        expect(noStub.blockers.map(blocker => blocker.kind)).to.eql([TrsdosWriteBlockerKind.UNKNOWN_DOS]);
        const otherLayout = evaluateDosRules(UNKNOWN_DOS_NAME, undefined, TrsdosVersion.V1_3, undefined, true);
        expect(otherLayout.blockers.map(blocker => blocker.kind)).to.eql([TrsdosWriteBlockerKind.UNKNOWN_DOS]);
        const candidate = evaluateDosRules({...UNKNOWN_DOS_NAME, or: makeDosName(DosFamily.LDOS, "5.1")}, undefined,
            TrsdosVersion.V2_3, undefined, true);
        expect(candidate.ruleSet).to.be.undefined;

        // A boot loader that refuses writes still decides.
        const bfloader = evaluateDosRules(UNKNOWN_DOS_NAME, makeBootLoaderName(BootLoader.BFLOADER), TrsdosVersion.V2_3,
            undefined, true);
        expect(bfloader.blockers.map(blocker => blocker.kind)).to.eql([TrsdosWriteBlockerKind.UNSUPPORTED_DOS]);
    });

    it("recognizes the three stubs, whatever the directory cylinder", () => {
        const sector = (hex: string) => {
            const data = new Uint8Array(256);
            hex.split(" ").forEach((b, i) => data[i] = parseInt(b, 16));
            return data;
        };
        expect(isDataDiskMessageStub(sector(
            "00 FE 01 F3 21 1F 42 7E 23 FE 03 CA 14 42 CD 33 00 C3 07 42 21 40 38 CB 46 CA 14 42 C3 00 00"))).to.be.true;
        expect(isDataDiskMessageStub(sector("00 FE 11 21 14 42 7E 23 B7 28 05 CD 33 00 18 F6 CD 40 00 76"))).to.be.true;
        expect(isDataDiskMessageStub(sector("00 FE 14 21 14 42 7E 23 CD 33 00 B7 20 F8 CD 49 00 C3 00 00"))).to.be.true;
        // TRSDOS 2.3's system boot sector isn't one.
        expect(isDataDiskMessageStub(sector("00 FE 11 F3 31 FC 41 21 E2 42 CD 9A 42 3E 01 32 E1 37"))).to.be.false;
    });
});

describe("data disks with TRSDOS 2.x's boot sector", () => {
    it("writes a data disk by TRSDOS 2.x's rules when it names no DOS but has TRSDOS 2.x's boot sector", () => {
        const verdict = evaluateDosRules(UNKNOWN_DOS_NAME, undefined, TrsdosVersion.V2_3, undefined, false, true);
        expect(verdict.ruleSet).to.equal(TrsdosRuleSet.TRSDOS_2);
        expect(verdict.blockers).to.eql([]);

        // Without that boot sector, or on another layout, or as one of several candidates, it's still unknown.
        const noBoot = evaluateDosRules(UNKNOWN_DOS_NAME, undefined, TrsdosVersion.V2_3, undefined, false, false);
        expect(noBoot.blockers.map(blocker => blocker.kind)).to.eql([TrsdosWriteBlockerKind.UNKNOWN_DOS]);
        const otherLayout = evaluateDosRules(UNKNOWN_DOS_NAME, undefined, TrsdosVersion.V1_3, undefined, false, true);
        expect(otherLayout.blockers.map(blocker => blocker.kind)).to.eql([TrsdosWriteBlockerKind.UNKNOWN_DOS]);
        const candidate = evaluateDosRules({...UNKNOWN_DOS_NAME, or: makeDosName(DosFamily.LDOS, "5.1")}, undefined,
            TrsdosVersion.V2_3, undefined, false, true);
        expect(candidate.ruleSet).to.be.undefined;

        // A boot loader that refuses writes still decides.
        const bfloader = evaluateDosRules(UNKNOWN_DOS_NAME, makeBootLoaderName(BootLoader.BFLOADER), TrsdosVersion.V2_3,
            undefined, false, true);
        expect(bfloader.blockers.map(blocker => blocker.kind)).to.eql([TrsdosWriteBlockerKind.UNSUPPORTED_DOS]);
    });
});

describe("unsupportedLayoutMessage", () => {
    it("accepts the 2.3 family", () => {
        expect(unsupportedLayoutMessage(decode(), TrsdosRuleSet.TRSDOS_2)).to.be.undefined;
    });

    it("accepts the TRSDOS 2.7 layout", () => {
        const trsdos = reinterpret(decode(), TrsdosVersion.V2_7, 2, 2);
        expect(unsupportedLayoutMessage(trsdos, TrsdosRuleSet.TRSDOS_2_7)).to.be.undefined;
    });

    it("rejects lumps that aren't cylinders", () => {
        const trsdos = reinterpret(decode(), TrsdosVersion.V2_3, 4, 4);
        expect(unsupportedLayoutMessage(trsdos, TrsdosRuleSet.TRSDOS_2)).to.contain("lumps");
        expect(unsupportedLayoutMessage(trsdos, undefined)).to.contain("lumps");
    });

    it("accepts DoubleDOS's lumps, which aren't cylinders", () => {
        // DoubleDOS counts 10-sector lumps across 18-sector cylinders, and is written under TRSDOS 2.x's rules.
        const trsdos = withName(reinterpret(decode(), TrsdosVersion.V2_3, 4, 4), makeDosName(DosFamily.DOUBLEDOS, "4.24"));
        expect(trsdos.lumpsAreCylinders).to.equal(false);
        expect(unsupportedLayoutMessage(trsdos, TrsdosRuleSet.TRSDOS_2)).to.be.undefined;
    });

    it("leaves a NEWDOS/80 disk to the NEWDOS/80 checks", () => {
        // This disk's GAT isn't NEWDOS/80's, so it's refused, but not for its lumps.
        const trsdos = reinterpret(decode(), TrsdosVersion.V2_3, 4, 4);
        expect(unsupportedLayoutMessage(trsdos, TrsdosRuleSet.NEWDOS_80)).to.contain("version 1.0 or 2");
    });

    it("rejects a volume that is neither a floppy nor a hard disk partition", () => {
        const trsdos = decode();
        const volume = {
            getGeometry: () => trsdos.geometry,
            readSector: (position: SectorPosition) => trsdos.disk.readSector(position),
            hasSectorData: (position: SectorPosition) => trsdos.disk.hasSectorData(position),
            getBootTrackText: () => trsdos.disk.getBootTrackText(),
        };
        const partition = new Trsdos(volume, trsdos.geometry, TrsdosVersion.V2_3, 1, 2, 5, 17, 2, 0);
        expect(unsupportedLayoutMessage(partition, undefined)).to.contain("kind of disk");
    });
});

describe("writeProtectionMessage", () => {
    it("says nothing about a writable JV1 image", () => {
        expect(writeProtectionMessage(makeTrsdos23TestDisk([]))).to.be.undefined;
    });

    it("says when the disk was mounted write-protected", () => {
        const disk = makeTrsdos23TestDisk([]);
        disk.setMountedWriteProtected(true);
        expect(writeProtectionMessage(disk)).to.equal("The image is mounted write-protected.");
    });

    it("says when a DMK image's write-protect flag is set", () => {
        const protectedDisk = new DmkFloppyDisk(new Uint8Array(16), undefined, [], true, 0, 0, 0);
        expect(writeProtectionMessage(protectedDisk)).to.equal("The image's write-protect flag is set.");

        const writableDisk = new DmkFloppyDisk(new Uint8Array(16), undefined, [], false, 0, 0, 0);
        expect(writeProtectionMessage(writableDisk)).to.be.undefined;
    });

    it("names a format that can't be written", () => {
        const disk = new ReadOnlyTestDisk(makeTrsdos23TestDisk([]));
        expect(writeProtectionMessage(disk)).to.equal("Writing TST images isn't supported yet.");
    });

    it("blocks a read-only format in the gate", () => {
        const disk = new ReadOnlyTestDisk(makeTrsdos23TestDisk([]));
        const gate = evaluateTrsdosWriteGate(decodeTrsdos(disk)!);
        expect(gate.access).to.equal(TrsdosWriteAccess.READ_ONLY);
        expect(kinds(gate.blockers)).to.eql([TrsdosWriteBlockerKind.WRITE_PROTECTED]);
    });
});

describe("sidesAreUnproven", () => {
    it("is true only for one allocation side on a two-sided 2.3-family image", () => {
        expect(sidesAreUnproven(TrsdosVersion.V2_3, 1, 2)).to.equal(true);
        expect(sidesAreUnproven(TrsdosVersion.V2_3, 1, 1)).to.equal(false);
        expect(sidesAreUnproven(TrsdosVersion.V2_3, 2, 2)).to.equal(false);
    });

    it("is false for the older DOSes, which only have one side", () => {
        expect(sidesAreUnproven(TrsdosVersion.V1_3, 1, 2)).to.equal(false);
        expect(sidesAreUnproven(TrsdosVersion.V2_7, 1, 2)).to.equal(false);
    });
});

describe("gatProvesSides", () => {
    /**
     * Format a two-sided LDOS 5.3 data disk and decode it.
     */
    function decodeTwoSidedLdos(): Trsdos {
        const disk = formatTrsdosDataDisk({dos: TrsdosFormatDos.LDOS_5_3, cylinders: 35, sides: 2, density: Density.DOUBLE});
        if (typeof disk === "string") {
            throw new Error(disk);
        }
        const trsdos = decodeTrsdos(disk);
        if (trsdos === undefined) {
            throw new Error("Disk didn't decode as TRSDOS");
        }
        return trsdos;
    }

    it("is true when an LDOS-line GAT says the sides that the decoder used", () => {
        const trsdos = decodeTwoSidedLdos();
        expect(trsdos.allocationSides).to.equal(2);
        expect(gatProvesSides(trsdos)).to.equal(true);
    });

    it("is false when the decoder used other sides than the GAT says", () => {
        const trsdos = decodeTwoSidedLdos();
        const oneSide = new Trsdos(trsdos.disk, trsdos.geometry, TrsdosVersion.V2_3, 1, 3, trsdos.sectorsPerGranule,
            trsdos.dirLumpNumber, 3, 0);
        expect(gatProvesSides(oneSide)).to.equal(false);
    });

    it("is false for a DOS whose GAT bit isn't reliable", () => {
        expect(gatProvesSides(withName(decodeTwoSidedLdos(), makeDosName(DosFamily.DOSPLUS, "3.4")))).to.equal(false);
        expect(gatProvesSides(withName(decodeTwoSidedLdos(), makeDosName(DosFamily.TRSDOS, "2.x")))).to.equal(false);
    });

    it("is false when the disk doesn't name its DOS", () => {
        expect(gatProvesSides(withName(decodeTwoSidedLdos(), UNKNOWN_DOS_NAME))).to.equal(false);
    });
});

describe("directorySizesTried", () => {
    it("has one size for a single-sided single-density disk", () => {
        expect(directorySizesTried(TrsdosVersion.V2_3, 1, 2, 5, false)).to.eql([2]);
        // Even when cylinder 0 differs, which only removes the NEWDOS/80 twin.
        expect(directorySizesTried(TrsdosVersion.V2_3, 1, 2, 5, true)).to.eql([2]);
    });

    it("has one size for TRSDOS 1.3 and for single-sided double density", () => {
        expect(directorySizesTried(TrsdosVersion.V1_3, 1, 5, 2, false)).to.eql([5]);
        // Six-sector granules, three per cylinder: no NEWDOS/80 layout matches.
        expect(directorySizesTried(TrsdosVersion.V2_3, 1, 3, 6, false)).to.eql([3]);
    });

    it("has a side and a cylinder on two sides", () => {
        // Double-density 6-sector granules, so no NEWDOS/80 layout matches.
        expect(directorySizesTried(TrsdosVersion.V2_3, 2, 6, 6, false)).to.eql([3, 6]);
    });

    it("has every size NEWDOS/80 tries when 5-sector granules fill the cylinder", () => {
        expect(directorySizesTried(TrsdosVersion.V2_3, 2, 4, 5, false)).to.eql([2, 3, 4]);
        expect(directorySizesTried(TrsdosVersion.V2_3, 2, 4, 5, true)).to.eql([2, 4]);
    });
});

describe("dirSysCoversDirectory", () => {
    it("is what picks a whole-cylinder directory on a two-sided LDOS disk", () => {
        const disk = formatTrsdosDataDisk({dos: TrsdosFormatDos.LSDOS_6_3, cylinders: 35, sides: 2, density: Density.DOUBLE});
        if (typeof disk === "string") {
            throw new Error(disk);
        }
        // Its side-0 directory has the same hashes, so only DIR/SYS's six granules tell them apart.
        const trsdos = decodeTrsdos(disk)!;
        expect(trsdos.granulesPerDir).to.equal(6);
        expect(dirSysCoversDirectory(trsdos)).to.equal(true);
        const sideZero = new Trsdos(trsdos.disk, trsdos.geometry, TrsdosVersion.V2_3, 2, 6, trsdos.sectorsPerGranule,
            trsdos.dirLumpNumber, 3, 0);
        expect(dirSysCoversDirectory(sideZero)).to.equal(false);
        expect(sideZero.compareTo(trsdos)).to.be.greaterThan(0);
    });

    it("is true when DIR/SYS holds exactly the directory's granules", () => {
        expect(dirSysCoversDirectory(decode())).to.equal(true);
    });

    it("is false when the directory is a different size from DIR/SYS", () => {
        const trsdos = decode();
        expect(dirSysCoversDirectory(reinterpret(trsdos, TrsdosVersion.V2_3, 2, 1))).to.equal(false);
    });

    it("is false when DIR/SYS isn't where the directory is", () => {
        const trsdos = decode();
        const elsewhere = new Trsdos(trsdos.disk, trsdos.geometry, TrsdosVersion.V2_3, 1, 2, 5, 18, 2, 0);
        expect(dirSysCoversDirectory(elsewhere)).to.equal(false);
    });
});

describe("write access", () => {
    it("maps every kind of blocker to an access level", () => {
        const expected = new Map<TrsdosWriteBlockerKind, TrsdosWriteAccess>([
            [TrsdosWriteBlockerKind.UNSUPPORTED_LAYOUT, TrsdosWriteAccess.READ_ONLY],
            [TrsdosWriteBlockerKind.UNKNOWN_DOS, TrsdosWriteAccess.READ_ONLY],
            [TrsdosWriteBlockerKind.UNSUPPORTED_DOS, TrsdosWriteAccess.READ_ONLY],
            [TrsdosWriteBlockerKind.DOS_MISMATCH, TrsdosWriteAccess.READ_ONLY],
            [TrsdosWriteBlockerKind.RULE_SET_LAYOUT_MISMATCH, TrsdosWriteAccess.READ_ONLY],
            [TrsdosWriteBlockerKind.WRITE_PROTECTED, TrsdosWriteAccess.READ_ONLY],
            [TrsdosWriteBlockerKind.IMAGE_CANT_HOLD_DIRECTORY, TrsdosWriteAccess.READ_ONLY],
            [TrsdosWriteBlockerKind.LAYOUT_DOUBT, TrsdosWriteAccess.READ_ONLY],
            [TrsdosWriteBlockerKind.SIDES_UNPROVEN, TrsdosWriteAccess.READ_ONLY],
            [TrsdosWriteBlockerKind.DIRECTORY_SIZE_UNPROVEN, TrsdosWriteAccess.READ_ONLY],
            [TrsdosWriteBlockerKind.PROGRAM_OUTSIDE_FILES, TrsdosWriteAccess.READ_ONLY],
            [TrsdosWriteBlockerKind.DAMAGE, TrsdosWriteAccess.REPAIR_ONLY],
        ]);

        const names = new Set<string>();
        for (const value of Object.values(TrsdosWriteBlockerKind)) {
            if (typeof value === "number") {
                expect(trsdosWriteBlockerKindAccess(value)).to.equal(expected.get(value));
                names.add(trsdosWriteBlockerKindToString(value));
            }
        }
        expect(names.size).to.equal(expected.size);
    });

    it("takes the most restrictive access of the blockers", () => {
        const {DAMAGE, LAYOUT_DOUBT, SIDES_UNPROVEN} = TrsdosWriteBlockerKind;
        expect(trsdosWriteAccessForBlockerKinds([])).to.equal(TrsdosWriteAccess.WRITABLE);
        expect(trsdosWriteAccessForBlockerKinds([DAMAGE])).to.equal(TrsdosWriteAccess.REPAIR_ONLY);
        expect(trsdosWriteAccessForBlockerKinds([SIDES_UNPROVEN])).to.equal(TrsdosWriteAccess.READ_ONLY);
        expect(trsdosWriteAccessForBlockerKinds([DAMAGE, LAYOUT_DOUBT])).to.equal(TrsdosWriteAccess.READ_ONLY);
        expect(trsdosWriteAccessForBlockerKinds([LAYOUT_DOUBT, DAMAGE])).to.equal(TrsdosWriteAccess.READ_ONLY);
    });

    it("names the access levels", () => {
        expect(trsdosWriteAccessToString(TrsdosWriteAccess.WRITABLE)).to.equal("writable");
        expect(trsdosWriteAccessToString(TrsdosWriteAccess.REPAIR_ONLY)).to.equal("repair-only");
        expect(trsdosWriteAccessToString(TrsdosWriteAccess.READ_ONLY)).to.equal("read-only");
    });
});

describe("imageCantHoldDirectoryMessage", () => {
    it("accepts a JV1 image whose directory is on cylinder 17", () => {
        expect(imageCantHoldDirectoryMessage(decode())).to.equal(undefined);
    });

    it("refuses a JV1 image whose directory is elsewhere", () => {
        const trsdos = decode();
        const elsewhere = new Trsdos(trsdos.disk, trsdos.geometry, TrsdosVersion.V2_3, 1, 2, 5, 20, 2, 0);
        expect(imageCantHoldDirectoryMessage(elsewhere)).to.contain("cylinder 20");
    });

    it("refuses an image whose GAT or HIT sector can't be written, but not over an entry sector", () => {
        /**
         * A disk where writing one of the directory's sectors would lose data.
         */
        const withProblemAt = (sectorNumber: number): Trsdos => {
            const trsdos = decode();
            Object.defineProperty(trsdos.disk, "sectorWriteProblem", {
                value: (position: SectorPosition) => position.cylinderNumber === trsdos.dirLumpNumber &&
                    position.sectorNumber === sectorNumber ? "it would destroy another" : undefined,
            });
            return trsdos;
        };

        expect(imageCantHoldDirectoryMessage(withProblemAt(0))).to.equal(
            "The GAT (cylinder 17, side 0, sector 0) can't be written: it would destroy another.");
        expect(imageCantHoldDirectoryMessage(withProblemAt(1))).to.contain("The HIT (cylinder 17, side 0, sector 1)");
        expect(imageCantHoldDirectoryMessage(withProblemAt(2))).to.equal(undefined);

        const gate = evaluateTrsdosWriteGate(withProblemAt(0));
        expect(kinds(gate.blockers)).to.eql([TrsdosWriteBlockerKind.IMAGE_CANT_HOLD_DIRECTORY]);
        expect(gate.access).to.equal(TrsdosWriteAccess.READ_ONLY);
    });
});

describe("secondSideShowsOneSidedUse", () => {
    /**
     * A one-sided TRSDOS 2.3 data disk, as DMK bytes.
     */
    function oneSidedBytes(name: string): Uint8Array {
        const disk = formatTrsdosDataDisk({dos: TrsdosFormatDos.TRSDOS_2_3, cylinders: 35, sides: 1,
            density: Density.SINGLE, name});
        if (typeof disk === "string") {
            throw new Error(disk);
        }
        return disk.binary;
    }

    /**
     * A two-sided DMK whose side 0 is the first image and side 1 the second, as a flippy disk is
     * imaged in a two-sided drive.
     */
    function twoSided(side0: Uint8Array, side1: Uint8Array): DmkFloppyDisk {
        const trackCount = side0[1];
        const trackLength = side0[2] | (side0[3] << 8);
        const binary = new Uint8Array(16 + trackCount*2*trackLength);
        binary.set(side0.subarray(0, 16));
        binary[4] = side0[4] & ~0x10;
        for (let track = 0; track < trackCount; track++) {
            const from = 16 + track*trackLength;
            binary.set(side0.subarray(from, from + trackLength), 16 + (track*2)*trackLength);
            binary.set(side1.subarray(from, from + trackLength), 16 + (track*2 + 1)*trackLength);
        }
        const disk = decodeDmkFloppyDisk(binary, {requireBootTrack: true});
        if (disk === undefined) {
            throw new Error("Didn't decode the two-sided DMK");
        }
        return disk;
    }

    /**
     * Fill every sector on side 1 with the result of the function.
     */
    function fillSideOne(disk: DmkFloppyDisk, makeData: (cylinder: number, sector: number) => Uint8Array): void {
        for (let cylinder = 0; cylinder < 35; cylinder++) {
            for (let sector = 0; sector < 10; sector++) {
                const position = SectorPosition.make(cylinder, 1, sector);
                disk.writeSector(position, new SectorData(makeData(cylinder, sector), position, Density.SINGLE));
            }
        }
    }

    /**
     * Decode the disk, which must read with one allocation side on a two-sided image.
     */
    function decodeOneSided(disk: DmkFloppyDisk): Trsdos {
        const trsdos = decodeTrsdos(disk);
        if (trsdos === undefined) {
            throw new Error("Disk didn't decode as TRSDOS");
        }
        expect(trsdos.allocationSides).to.equal(1);
        expect(trsdos.geometry.sideCount).to.equal(2);
        return trsdos;
    }

    /**
     * Whether the gate refuses the disk because its sides are unproven.
     */
    function sidesBlocked(trsdos: Trsdos): boolean {
        return evaluateTrsdosWriteGate(trsdos).blockers
            .some(blocker => blocker.kind === TrsdosWriteBlockerKind.SIDES_UNPROVEN);
    }

    it("is true for a flippy disk, whose side 1 has its own directory", () => {
        const trsdos = decodeOneSided(twoSided(oneSidedBytes("FRONT"), oneSidedBytes("BACK")));
        expect(secondSideShowsOneSidedUse(trsdos)).to.equal(true);
        expect(sidesBlocked(trsdos)).to.equal(false);
    });

    it("is true when side 1 holds only a fill and the GAT has its granules in use", () => {
        const disk = twoSided(oneSidedBytes("FRONT"), oneSidedBytes("BACK"));
        fillSideOne(disk, () => new Uint8Array(256).fill(0xE5));
        const trsdos = decodeOneSided(disk);
        expect(secondSideShowsOneSidedUse(trsdos)).to.equal(true);
        expect(sidesBlocked(trsdos)).to.equal(false);
    });

    it("is false when side 1 holds data that shows nothing", () => {
        const disk = twoSided(oneSidedBytes("FRONT"), oneSidedBytes("BACK"));
        fillSideOne(disk, (cylinder, sector) => Uint8Array.from({length: 256},
            (_, i) => (i*7 + cylinder*13 + sector*29) & 0xFF));
        const trsdos = decodeOneSided(disk);
        expect(secondSideShowsOneSidedUse(trsdos)).to.equal(false);
        expect(sidesBlocked(trsdos)).to.equal(true);
    });
});

describe("countSectorsOutsideFiles", () => {
    // Starts the Model I's disk controller (LD HL,37ECh; LD (HL),03h), which no DOS's boot sector does at this offset.
    const LOADER = Uint8Array.of(0x21, 0xEC, 0x37, 0x36, 0x03);

    /**
     * Make a test disk, put something other than filler in two sectors of cylinder 5, and decode it.
     */
    function decodeWithData(files: TestFile[], options: TestDiskOptions): Trsdos {
        const disk = makeTrsdos23TestDisk(files, options);
        for (let i = 0; i < 2*256; i++) {
            disk.binary[(5*10 + 2)*256 + i] = i % 251;
        }
        const trsdos = decodeTrsdos(disk);
        if (trsdos === undefined) {
            throw new Error("Test disk didn't decode as TRSDOS");
        }
        return trsdos;
    }

    /**
     * The kinds of blockers that the gate gives.
     */
    function gateKinds(trsdos: Trsdos): TrsdosWriteBlockerKind[] {
        return evaluateTrsdosWriteGate(trsdos).blockers.map(blocker => blocker.kind);
    }

    it("blocks a self-booting disk whose program is in no file", () => {
        const gate = evaluateTrsdosWriteGate(decodeWithData([], {bootCode: LOADER}));
        const blocker = gate.blockers.find(b => b.kind === TrsdosWriteBlockerKind.PROGRAM_OUTSIDE_FILES);
        expect(blocker?.forceable).to.equal(true);
        expect(blocker?.message).to.contain("2 sectors of the space that the directory calls free hold data");
        expect(gate.access).to.equal(TrsdosWriteAccess.READ_ONLY);
    });

    it("leaves alone a disk with files, whose free space can hold deleted ones", () => {
        const files = [{name: "GAME/CMD", extents: [{lump: 1, granuleOffset: 0, granuleCount: 1}]}];
        expect(gateKinds(decodeWithData(files, {bootCode: LOADER})))
            .not.to.include(TrsdosWriteBlockerKind.PROGRAM_OUTSIDE_FILES);
    });

    it("leaves alone a disk with the entry of a killed file", () => {
        const disk = makeTrsdos23TestDisk([], {bootCode: LOADER});
        for (let i = 0; i < 2*256; i++) {
            disk.binary[(5*10 + 2)*256 + i] = i % 251;
        }
        expect(gateKinds(decodeTrsdos(disk)!)).to.include(TrsdosWriteBlockerKind.PROGRAM_OUTSIDE_FILES);

        // A plain file's entry as LDOS's KILL leaves it: byte 0 loses bit 4, and the HIT byte stays 0.
        const entry = new Uint8Array(32).fill(0xFF);
        entry.set([0x00, 0x00, 0x00, 0x00, 0x01]);
        entry.set(new TextEncoder().encode("GAME    CMD"), 5);
        entry.set([0x96, 0x42, 0x96, 0x42, 0x05, 0x00, 0x05, 0x00], 16);
        disk.binary.set(entry, (17*10 + 4)*256 + 3*32);
        const trsdos = decodeTrsdos(disk)!;
        expect(trsdos.getDeletedDirSlots()).to.have.length(1);
        expect(gateKinds(trsdos)).not.to.include(TrsdosWriteBlockerKind.PROGRAM_OUTSIDE_FILES);
    });

    it("leaves alone a disk that the caller says keeps its program in files", () => {
        const gate = evaluateTrsdosWriteGate(decodeWithData([], {bootCode: LOADER}), undefined, true);
        expect(gate.blockers.map(blocker => blocker.kind)).not.to.include(TrsdosWriteBlockerKind.PROGRAM_OUTSIDE_FILES);
    });

    it("leaves alone a disk that doesn't boot, and one whose free space is filler", () => {
        expect(gateKinds(decodeWithData([], {}))).not.to.include(TrsdosWriteBlockerKind.PROGRAM_OUTSIDE_FILES);
        expect(gateKinds(decode([], {bootCode: LOADER}))).not.to.include(TrsdosWriteBlockerKind.PROGRAM_OUTSIDE_FILES);
    });

    it("counts nothing without a granule map", () => {
        expect(countSectorsOutsideFiles(decodeWithData([], {bootCode: LOADER}), undefined)).to.equal(0);
    });
});
