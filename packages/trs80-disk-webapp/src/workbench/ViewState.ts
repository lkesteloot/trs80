import type {BasicDialect, SectorPosition} from "trs80-base";
import type {RepairOptions} from "../core/Actions.js";
import {assertNever} from "z80-base";
import type {PreviewTab} from "./PreviewPanel.js";

/**
 * The views of a disk, which the tabs under the header switch between.
 */
export enum ViewKind {
    FILES,
    MAP,
    HEALTH,
    HISTORY,
    INFO,
}

/**
 * Every view, in the order of the tabs.
 */
export const VIEW_KINDS: readonly ViewKind[] = [
    ViewKind.FILES, ViewKind.MAP, ViewKind.HEALTH, ViewKind.HISTORY, ViewKind.INFO,
];

/**
 * The name of a view, for its tab.
 */
export function viewKindToString(kind: ViewKind): string {
    switch (kind) {
        case ViewKind.FILES:
            return "Files";
        case ViewKind.MAP:
            return "Map";
        case ViewKind.HEALTH:
            return "Health";
        case ViewKind.HISTORY:
            return "History";
        case ViewKind.INFO:
            return "Disk info";
        default:
            assertNever(kind);
    }
}

/**
 * A sector that the user picked in the Map view, as the sector's ID gives its position.
 */
export interface PickedSector {
    /** The cylinder. */
    cylinder: number;
    /** The side. */
    side: number;
    /** The sector number. */
    sector: number;
    /** What the map said about the sector when it was picked, such as "granule 1 of cylinder 5, HELLO/BAS", or "". */
    note: string;
    /**
     * The sectors of the cell that was clicked, in order, which the inspector can step through: only the
     * picked one, except in a hard disk partition's map, whose cells are whole granules.
     */
    cellSectors: readonly SectorPosition[];
}

/**
 * Granules that the Map view lights because the user asked to see them from the Health view.
 */
export interface MapFocus {
    /** What the granules are about, in a phrase for the chip that says why only they are lit. */
    title: string;
    /** The granules, each as "lump:granule". */
    granules: Set<string>;
}

/**
 * What the page remembers about how one open disk is shown: the view, the selection, the filter, and the like.
 * It's kept by the disk's ID, so it survives switching tabs.
 */
export class DiskViewState {
    /** The view on show. */
    public view = ViewKind.FILES;
    /** The selected files, by their names as the disk shows them (such as "HELLO/BAS"). */
    public selected = new Set<string>();
    /** The file that shift-click extends the selection from, or undefined. */
    public anchor: string | undefined = undefined;
    /** Whether system files are listed. */
    public showSystem = false;
    /** Whether hidden (invisible) files are listed. */
    public showHidden = false;
    /** Whether the disk's deleted files are listed too (TRSDOS-family disks only). */
    public showDeleted = false;
    /**
     * The folder that the Files view is in, on an MNFS disk: its path with no "/" at either end, such as
     * "DOCS/LETTERS", or "" for the top level. It's "" on other disks. It's made valid again (see resolveFolder())
     * whenever the view draws, since the folder can be undone away.
     */
    public folder = "";
    /** The wildcard filter, or "" for none. */
    public filter = "";
    /** The file being renamed in place, by its name as the disk shows it, or undefined. */
    public renaming: string | undefined = undefined;
    /** The preview tab chosen for the file on show, or undefined for the file's default. */
    public previewTab: PreviewTab | undefined = undefined;
    /** The BASIC chosen to read listings as, or undefined for what the file says. */
    public basicDialect: BasicDialect | undefined = undefined;
    /** Whether to name extracted files in lower case. */
    public extractLowercase = false;
    /** Whether to mark damaged files in extracted names. */
    public extractMarkDamaged = false;
    /** The sector picked in the Map view, or undefined. */
    public pickedSector: PickedSector | undefined = undefined;
    /** The granules that the Map view lights for a finding, or undefined for none. */
    public mapFocus: MapFocus | undefined = undefined;
    /** The extra repairs that the Health view has switched on. */
    public repairOptions: RepairOptions = {freeUnclaimed: false, fixProgramSizes: false, markMissingUsed: false};
}
