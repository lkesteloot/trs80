import {withCommas} from "teamten-ts-utils";
import {assertNever} from "z80-base";
import {describeBootPaths, findBootPaths} from "./BootPaths.js";
import {densityToString, FloppyDisk, TrackGeometry} from "./FloppyDisk.js";
import type {FloppyFileSystem} from "./FloppyFileSystem.js";
import {Trsdos} from "./Trsdos.js";
import {pdriveSettingsSourceToString, pdriveSettingsToString} from "./Pdrive.js";
import {Cpm} from "./Cpm.js";
import {MicroDos} from "./MicroDos.js";
import {UcsdPascal} from "./UcsdPascal.js";
import {MmsForth} from "./MmsForth.js";
import {ModelIITrsdos, modelIITrsdosLayoutToString} from "./ModelIITrsdos.js";
import {TrsdosII} from "./TrsdosII.js";
import {XenixTar} from "./XenixTar.js";
import {XenixFs} from "./XenixFs.js";
import type {XenixHardDisk} from "./XenixHardDisk.js";
import type {TrsdosIIHardDisk} from "./TrsdosIIHardDisk.js";
import {isMnfsBootable, Mnfs, MnfsEntryType, MnfsSuperblockUsed, mnfsSuperblockUsedToString} from "./Mnfs.js";

/**
 * One fact about a floppy, such as its geometry or where its directory is, for showing to the user.
 */
export interface FloppyDetail {
    /** What the fact is, such as "Sectors per granule". */
    label: string;
    /** The fact itself, such as "5". */
    value: string;
}

/**
 * Return the count followed by the singular or plural noun, such as "1 side" or "40 cylinders".
 */
function pluralizeWithCount(count: number, singular: string): string {
    return withCommas(count) + " " + (count === 1 ? singular : singular + "s");
}

/**
 * Describe one track's sectors, such as "Sectors 0 to 9, single density, 256 bytes per sector".
 */
function trackGeometryToString(trackGeometry: TrackGeometry): string {
    return [`Sectors ${trackGeometry.firstSectorNumber} to ${trackGeometry.lastSectorNumber}`,
        `${densityToString(trackGeometry.modalDensity)} density`,
        `${trackGeometry.modalSectorSize} bytes per sector`].join(", ");
}

/**
 * The facts that a Xenix file system records about itself, on a floppy or a hard disk.
 */
export function getXenixFsDetails(xenix: XenixFs): FloppyDetail[] {
    const details: FloppyDetail[] = [];
    const add = (label: string, value: string): void => {
        details.push({label, value});
    };

    const superblock = xenix.superblock;
    if (xenix.sideCount !== undefined) {
        add("Sides used", xenix.sideCount.toString());
    }
    add("Blocks", withCommas(superblock.fsize));
    add("Inodes", withCommas(xenix.getInodeCount()));
    add("Last written", new Date(superblock.time*1000).toISOString().slice(0, 16).replace("T", " ") + " UTC");
    add("XENIX 3 magic number", superblock.hasMagic ? "Yes" : "No");
    add("Files", withCommas(xenix.files.length));
    add("Directories", withCommas(xenix.directoryCount));
    add("Devices and other entries skipped", withCommas(xenix.skippedCount));
    const archive = xenix.trailingArchive;
    if (archive !== undefined) {
        add("Tar archive after the file system", `${pluralizeWithCount(archive.files.length, "file")} from block ` +
            withCommas(archive.firstBlock));
    }
    if (xenix.problems.length > 0) {
        add("Problems", xenix.problems.join("; "));
    }

    return details;
}

/**
 * The facts that a TRSDOS-II file system records about itself, on a floppy or a hard disk.
 */
function getTrsdosIIDetails(trsdosII: TrsdosII, isHardDisk: boolean): FloppyDetail[] {
    const details: FloppyDetail[] = [];
    const add = (label: string, value: string): void => {
        if (value !== "") {
            details.push({label, value});
        }
    };

    add(isHardDisk ? "Disk name" : "Floppy name", trsdosII.diskName);
    add("Version", trsdosII.nameAndVersion.replace(/^TRSDOS-II ?/, ""));
    if (!isHardDisk) {
        add("Sides used", trsdosII.sideCount.toString());
    }
    add("Granules", withCommas(trsdosII.granuleCount));
    add("Subdirectories", trsdosII.subdirectories.join(", "));
    return details;
}

/**
 * The facts about a raw hard disk (Xenix or TRSDOS-II), for "info --verbose": its sectors, how it was interleaved,
 * where a Xenix root file system is, and the file system's own facts.
 */
export function getRawHardDiskDetails(disk: XenixHardDisk | TrsdosIIHardDisk): FloppyDetail[] {
    const details: FloppyDetail[] = [
        {label: "Sectors per track", value: disk.getGeometry().sectorsPerTrack.toString()},
        {label: "Interleave", value: disk.interleave === 1 ? "None" : disk.interleave + ":1"},
    ];
    switch (disk.className) {
        case "XenixHardDisk": {
            const fileSystem = disk.fileSystem;
            if (fileSystem === undefined) {
                details.push({label: "Root file system", value: "Not found"});
            } else {
                details.push({label: "Root file system", value: "From block " + withCommas(disk.fileSystemBlock)});
                details.push(...getXenixFsDetails(fileSystem));
            }
            break;
        }
        case "TrsdosIIHardDisk":
            if (disk.fileSystem !== undefined) {
                details.push(...getTrsdosIIDetails(disk.fileSystem, true));
            }
            break;
        default:
            assertNever(disk);
    }
    return details;
}

/**
 * Return the details of a floppy that a curious user might want to know beyond its file list: the
 * layout of its tracks, then whatever the file system records about itself and where it keeps things.
 * Empty facts, such as a blank disk name, are left out.
 *
 * @param floppy the floppy image.
 * @param fileSystem the floppy's file system, or undefined if none was recognized.
 */
export function getFloppyDetails(floppy: FloppyDisk, fileSystem: FloppyFileSystem | undefined): FloppyDetail[] {
    const details: FloppyDetail[] = [];
    const add = (label: string, value: string): void => {
        if (value !== "") {
            details.push({label, value});
        }
    };

    const geometry = floppy.getGeometry();
    const bootTrack = geometry.bootTrack;
    const otherTracksInfo = [`${geometry.modalDataSectorSpan} sectors`,
        `${densityToString(geometry.modalDataDensity)} density`,
        `${geometry.modalDataSectorSize} bytes per sector`].join(", ");
    add("Geometry", `${pluralizeWithCount(geometry.cylinderCount, "cylinder")}, ` +
        `${pluralizeWithCount(geometry.sideCount, "side")}`);
    if (bootTrack === undefined) {
        add("Boot track", "Unreadable");
        add("Most tracks", otherTracksInfo);
    } else if (geometry.homogeneous) {
        add("Every track", trackGeometryToString(bootTrack));
    } else {
        add("Boot track", trackGeometryToString(bootTrack));
        add("Most other tracks", otherTracksInfo);
    }
    add("Boot sectors", describeBootPaths(findBootPaths(floppy)) ?? "");

    if (fileSystem instanceof Trsdos) {
        const trsdos = fileSystem;
        const gatInfo = trsdos.getGatInfo();
        if (typeof gatInfo === "string") {
            add("Error", gatInfo);
        } else {
            add("Floppy name", gatInfo.name);
            add("Floppy date", gatInfo.date);
            add("Auto command", gatInfo.autoCommand);
            if (trsdos.allocationSides < geometry.sideCount) {
                add("Sides used", `${trsdos.allocationSides} of ${geometry.sideCount}`);
            }
            add(`Directory ${trsdos.lumpTerm}`, trsdos.dirLumpNumber.toString());
            add("Sectors per granule", trsdos.sectorsPerGranule.toString());
            add(`Granules per ${trsdos.lumpTerm}`, trsdos.granulesPerLump.toString());
        }
        const pdriveSettings = trsdos.getPdriveSettings();
        if (pdriveSettings !== undefined) {
            add("PDRIVE", `${pdriveSettingsToString(pdriveSettings)} (${pdriveSettingsSourceToString(pdriveSettings)})`);
        }
    } else if (fileSystem instanceof Cpm) {
        const cpm = fileSystem;
        if (cpm.allocationSides < geometry.sideCount) {
            add("Sides used", `${cpm.allocationSides} of ${geometry.sideCount}`);
        }
        if (cpm.cylinderCount !== geometry.cylinderCount) {
            add("Cylinders", `${cpm.cylinderCount} (the image has ${geometry.cylinderCount})`);
        }
        add("Reserved tracks", cpm.reservedTrackCount.toString());
        add("Sector skew", cpm.format.skew.toString());
        add("Block size", `${cpm.format.blockSize} bytes`);
        add("Blocks", withCommas(cpm.blockCount));
        add("Directory entries", cpm.dirEntryCount.toString());
        const label = cpm.label;
        if (label !== undefined) {
            add("Label", label.getFullName());
            const stamps = [
                label.createStamps ? "create" : undefined,
                label.accessStamps ? "access" : undefined,
                label.updateStamps ? "update" : undefined,
            ].filter(stamp => stamp !== undefined);
            add("Label stamps", stamps.length === 0 ? "none" : stamps.join(", "));
            add("Passwords", label.passwordsEnabled ? "on" : "off");
        }
        if (cpm.label !== undefined || cpm.hasDateStamps) {
            add("Date stamp entries", cpm.hasDateStamps ? "yes" : "no");
        }
    } else if (fileSystem instanceof MicroDos) {
        const fileList = fileSystem.fileListProgram;
        add("Directory", fileList === undefined ? "Sectors 20-29" :
            `DATA lines of ${fileList.name} (sectors ${fileList.firstSector}-${fileList.lastSector})`);
    } else if (fileSystem instanceof UcsdPascal) {
        const ucsdPascal = fileSystem;
        add("Volume name", ucsdPascal.volumeName);
        add("First track", ucsdPascal.format.firstTrack.toString());
        add("Interleave", ucsdPascal.format.interleave.toString());
        add("Track skew", ucsdPascal.format.trackSkew.toString());
        add("Blocks", withCommas(ucsdPascal.blockCount));
    } else if (fileSystem instanceof MmsForth) {
        add("Disk type", fileSystem.systemVersion === undefined ? "Data" : "System");
        add("Blocks", withCommas(fileSystem.blockCount));
        add("Blocks in use", withCommas(fileSystem.blocks.length));
    } else if (fileSystem instanceof ModelIITrsdos) {
        const modelIITrsdos = fileSystem;
        add("Floppy name", modelIITrsdos.diskName ?? "");
        add("Layout", modelIITrsdosLayoutToString(modelIITrsdos.layout));
        add("Directory cylinder", modelIITrsdos.dirCylinder.toString());
        if (modelIITrsdos.rejectedEntryCount > 0) {
            add("Unusable directory entries", modelIITrsdos.rejectedEntryCount.toString());
        }
    } else if (fileSystem instanceof TrsdosII) {
        details.push(...getTrsdosIIDetails(fileSystem, false));
    } else if (fileSystem instanceof XenixTar) {
        const xenixTar = fileSystem;
        add("Files", xenixTar.files.length.toString());
        add("Archive members skipped", xenixTar.skippedMemberCount.toString());
    } else if (fileSystem instanceof XenixFs) {
        details.push(...getXenixFsDetails(fileSystem));
    } else if (fileSystem instanceof Mnfs) {
        const mnfs = fileSystem;
        const superblock = mnfs.superblock;
        add("Label", superblock.label);
        add("Volume ID", superblock.volumeId);
        add("Version", `${superblock.majorVersion}.${superblock.minorVersion}, draft revision ` +
            superblock.draftRevision);
        add("Blocks", withCommas(superblock.blocks));
        add("Cluster size", pluralizeWithCount(1 << superblock.clusterLog2, "block"));
        add("Files", mnfs.entries.filter(entry => entry.type === MnfsEntryType.FILE).length.toString());
        add("Directories", mnfs.entries.filter(entry => entry.type === MnfsEntryType.DIRECTORY).length.toString());
        if (isMnfsBootable(superblock)) {
            add("Bootable", "Yes");
        }
        if (mnfs.readOnly) {
            add("Read only", "Yes");
        }
        switch (mnfs.superblockUsed) {
            case MnfsSuperblockUsed.PRIMARY:
                break;
            case MnfsSuperblockUsed.BACKUP: {
                const reason = mnfs.staleBackup ? "block 0 holds another system's data" : "the primary is damaged";
                add("Superblock used", `${mnfsSuperblockUsedToString(mnfs.superblockUsed)} (${reason})`);
                break;
            }
            default:
                assertNever(mnfs.superblockUsed);
        }
    }

    return details;
}
