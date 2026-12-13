import {Mnfs, TRSDOS_FORMAT_DOSES, type TrsdosFormatDos, trsdosFormatDosToString} from "trs80-base";
import {
    countFilesToErase, DiskError, formatFloppyCommandLine, type FormatFloppyRequest, formatMnfsCommandLine,
    type FormatMnfsRequest, getSessionFormatDos, MNFS_CLUSTER_SIZES, saveNameCanHoldDmk, sessionDiskIsMnfs,
} from "trs80-disk";
import {formatDryRun, formatMnfsDryRun} from "../core/Actions.js";
import type {OpenDisk} from "../core/OpenDisk.js";
import {
    clusterSizeToString, getDosOptions, MNFS_DOS_NAME, MNFS_OFFERED_CLUSTER_SIZES, MNFS_SUMMARY,
} from "../core/DosOptions.js";
import {countOf, el, makeButton, makeSegments} from "../core/Dom.js";
import {Sheet} from "./Sheet.js";

/**
 * What the Format sheet needs.
 */
export interface FormatSheetOptions {
    /** The disk to format, which must be a floppy. */
    disk: OpenDisk;
    /**
     * Do the format.
     *
     * @param request what to make.
     * @returns undefined on success, and otherwise the error for the sheet to show.
     */
    perform(request: FormatFloppyRequest): Promise<string | undefined>;
    /**
     * Do the format as an MNFS disk (MyDOS/80's file system).
     *
     * @param request what to make.
     * @returns undefined on success, and otherwise the error for the sheet to show.
     */
    performMnfs(request: FormatMnfsRequest): Promise<string | undefined>;
}

/**
 * The model choices of a DOS that has them: keep the disk's own density, or choose a model, which decides it.
 */
type ModelChoice = 1 | 3 | undefined;

/**
 * The "Format" sheet: the same choices of DOS (or MNFS) and shape as New Disk, the number of files that would be
 * lost, and the command line that the choices equal. On an MNFS disk it starts with MNFS chosen, as "format" with no
 * DOS makes an MNFS disk again, with the disk's own sides, label, and cluster size. Every change tries the format on a copy of the disk, so that the engine's
 * refusal (such as a disk that isn't saved as a DMK image) shows here, with the Format button off, before the user
 * commits.
 */
export class FormatSheet {
    private readonly options: FormatSheetOptions;
    private readonly sheet: Sheet;
    private readonly body = el("div", "formatbody");
    private readonly formatButton: HTMLButtonElement;
    private readonly nameInput = el("input", "mono");
    private readonly commandElement = el("code", "");
    private readonly fileCount: number | undefined;
    private readonly currentCylinders: number;
    private readonly currentSides: number;

    private dos: TrsdosFormatDos;
    private cylinders: number;
    private sides: number;
    private model: ModelChoice = undefined;
    /** Whether the MNFS card is chosen, in which case the DOS above isn't used. */
    private mnfs: boolean;
    /** Whether the disk is an MNFS one, whose own label and cluster size are what a format keeps. */
    private readonly diskIsMnfs: boolean;
    /** The cluster size that a format makes unless told otherwise: the disk's own if it's MNFS, else the smallest. */
    private readonly defaultClusterSize: number;
    private clusterSize: number;
    private readonly clusterSizes: number[];

    /**
     * Build the sheet. It isn't shown until {@link open} is called.
     *
     * @param options what it needs.
     */
    constructor(options: FormatSheetOptions) {
        this.options = options;
        const session = options.disk.session;
        const geometry = session.floppy.getGeometry();
        this.currentCylinders = geometry.cylinderCount;
        this.currentSides = geometry.sideCount;
        this.fileCount = countFilesToErase(session);
        this.dos = getSessionFormatDos(session) ?? TRSDOS_FORMAT_DOSES[0];
        this.cylinders = this.currentCylinders;
        this.sides = this.currentSides;
        this.resetShape();

        // An MNFS disk keeps its shape, as "format" with no DOS does.
        const fileSystem = session.fileSystem;
        this.diskIsMnfs = sessionDiskIsMnfs(session);
        this.mnfs = this.diskIsMnfs;
        this.defaultClusterSize = fileSystem instanceof Mnfs ? 256 << fileSystem.superblock.clusterLog2 :
            MNFS_CLUSTER_SIZES[0];
        this.clusterSize = this.defaultClusterSize;
        this.clusterSizes = [...MNFS_OFFERED_CLUSTER_SIZES];
        if (!this.clusterSizes.includes(this.defaultClusterSize)) {
            this.clusterSizes.push(this.defaultClusterSize);
            this.clusterSizes.sort((a, b) => a - b);
        }
        if (this.mnfs) {
            this.resetMnfsShape();
        }

        this.nameInput.maxLength = 8;
        this.nameInput.placeholder = "default";
        this.nameInput.style.width = "130px";
        this.nameInput.spellcheck = false;
        this.nameInput.addEventListener("input", () => this.update());

        this.formatButton = makeButton("Format", () => void this.perform(), "primary danger-fill");
        this.sheet = new Sheet({
            title: "Format " + options.disk.name,
            subtitle: "This replaces the disk with a blank data disk, as New Disk makes one. This can be undone.",
            content: this.body,
            buttons: [makeButton("Cancel", () => this.sheet.close()), this.formatButton],
        });
        this.draw();
    }

    /**
     * Show the sheet.
     */
    public open(): void {
        this.sheet.open();
    }

    /**
     * Set the shape to the disk's own where the DOS offers it, and to the DOS's default where it doesn't.
     */
    private resetShape(): void {
        const dosOptions = getDosOptions(this.dos);
        this.cylinders = dosOptions.cylinders.includes(this.currentCylinders) ? this.currentCylinders : dosOptions.initialCylinders;
        this.sides = dosOptions.sides.includes(this.currentSides) ? this.currentSides : dosOptions.sides[0];
        this.model = undefined;
    }

    /**
     * Set the MNFS choices to the disk's own where MNFS offers them: its sides if it has 1 or 2, and its cluster size.
     */
    private resetMnfsShape(): void {
        this.sides = this.currentSides === 2 ? 2 : 1;
        this.clusterSize = this.defaultClusterSize;
    }

    /**
     * Choose the MNFS card, or the DOS's own.
     */
    private chooseMnfs(): void {
        this.mnfs = true;
        this.resetMnfsShape();
        this.nameInput.value = "";
        this.draw();
    }

    /**
     * The "format mnfs" request that the choices equal. A choice that the disk already has is left out, so that the
     * command line stays short and the format keeps what the disk has.
     */
    private makeMnfsRequest(): FormatMnfsRequest {
        const label = this.nameInput.value;
        return {
            sides: this.sides === this.currentSides ? undefined : this.sides,
            cylinders: undefined,
            density: undefined,
            label: label === "" ? undefined : label,
            date: undefined,
            clusterSize: this.clusterSize === this.defaultClusterSize ? undefined : this.clusterSize,
            force: true,
        };
    }

    /**
     * The request that the choices equal. A choice that the disk already has is left out, so that the command line
     * stays short.
     */
    private makeRequest(): FormatFloppyRequest {
        const name = this.nameInput.value.trim();
        return {
            format: {
                dos: this.dos,
                cylinders: this.cylinders === this.currentCylinders ? undefined : this.cylinders,
                sides: this.sides === this.currentSides ? undefined : this.sides,
                density: undefined,
                model: this.model,
                name: name === "" ? undefined : name,
                date: undefined,
            },
            force: true,
        };
    }

    /**
     * Draw the choices.
     */
    private draw(): void {
        this.nameInput.maxLength = this.mnfs ? 16 : 8;
        this.nameInput.placeholder = this.mnfs && this.diskIsMnfs ? "keep the disk's" : "default";
        const dosOptions = getDosOptions(this.dos);

        const warning = el("p", "formatwarning");
        if (this.fileCount === undefined) {
            warning.textContent = "The disk has no file system that we recognize, so we can't say what would be lost. " +
                "Everything on it will be erased.";
        } else if (this.fileCount === 0) {
            warning.textContent = "The disk has no files, so nothing will be lost.";
        } else {
            warning.textContent = countOf(this.fileCount, "file") + " will be erased.";
            warning.style.color = "var(--danger)";
            warning.style.fontWeight = "600";
        }

        const cards = el("div", "dosgrid");
        for (const dos of TRSDOS_FORMAT_DOSES) {
            const card = el("button", "doscard" + (!this.mnfs && dos === this.dos ? " on" : ""),
                el("b", "", trsdosFormatDosToString(dos)), el("span", "", getDosOptions(dos).summary));
            card.type = "button";
            card.addEventListener("click", () => {
                this.mnfs = false;
                this.dos = dos;
                this.resetShape();
                this.nameInput.value = "";
                this.draw();
            });
            cards.append(card);
        }
        const mnfsCard = el("button", "doscard" + (this.mnfs ? " on" : ""), el("b", "", MNFS_DOS_NAME),
            el("span", "", MNFS_SUMMARY));
        mnfsCard.type = "button";
        mnfsCard.addEventListener("click", () => this.chooseMnfs());
        cards.append(mnfsCard);

        if (this.mnfs) {
            // MyDOS/80 mounts only 40 cylinders, and the disk is always double density.
            const cylinders = makeSegments([40], 40, String, () => undefined);
            for (const button of Array.from(cylinders.children) as HTMLButtonElement[]) {
                button.disabled = true;
            }
            cylinders.title = "MyDOS/80 mounts only disks of 40 cylinders";
            const mnfsForm = el("div", "form",
                el("label", "", "Cylinders"), cylinders,
                el("label", "", "Sides"), makeSegments([1, 2], this.sides, String, value => {
                    this.sides = value;
                    this.draw();
                }),
                el("label", "", "Label"), el("div", "", this.nameInput),
                el("label", "", "Cluster size"), makeSegments(this.clusterSizes, this.clusterSize, clusterSizeToString,
                    value => {
                        this.clusterSize = value;
                        this.draw();
                    }));
            const mnfsCommand = el("p", "hint", "The command line: ", this.commandElement);
            this.body.replaceChildren(warning, el("h4", "", "DOS"), cards, el("div", "newopts", mnfsForm), mnfsCommand);
            this.update();
            return;
        }

        const form = el("div", "form",
            el("label", "", "Cylinders"), makeSegments(dosOptions.cylinders, this.cylinders, String, value => {
                this.cylinders = value;
                this.draw();
            }),
            el("label", "", "Sides"), makeSegments(dosOptions.sides, this.sides, String, value => {
                this.sides = value;
                this.draw();
            }));
        if (dosOptions.models.length > 0) {
            const models: ModelChoice[] = [undefined, ...dosOptions.models];
            form.append(el("label", "", "Density"), makeSegments(models, this.model, value =>
                value === undefined ? "Keep the disk's" : (value === 1 ? "Single" : "Double"), value => {
                this.model = value;
                this.draw();
            }));
        }
        form.append(el("label", "", "Disk name"), el("div", "", this.nameInput));

        const command = el("p", "hint", "The command line: ", this.commandElement);
        this.body.replaceChildren(warning, el("h4", "", "DOS"), cards, el("div", "newopts", form), command);
        this.update();
    }

    /**
     * Show the command line, and try the format on a copy of the disk to see whether it would be accepted.
     */
    private update(): void {
        const mnfsRequest = this.mnfs ? this.makeMnfsRequest() : undefined;
        const request = this.makeRequest();
        this.commandElement.textContent = mnfsRequest !== undefined ? formatMnfsCommandLine(mnfsRequest) :
            formatFloppyCommandLine(request);
        // The engine's refusal of a disk that isn't saved as a DMK image gives the command line's way out (-o), which
        // a page doesn't have, so say the page's way.
        const canHoldDmk = saveNameCanHoldDmk(this.options.disk.session);
        if (!canHoldDmk) {
            this.sheet.setStatus("Format makes a DMK image, but this disk isn't a .dmk file. Use Save As… to save a " +
                "DMK copy, then open that and format it.", true);
            this.formatButton.disabled = true;
            return;
        }
        try {
            if (mnfsRequest !== undefined) {
                formatMnfsDryRun(this.options.disk.session, mnfsRequest);
            } else {
                formatDryRun(this.options.disk.session, request);
            }
            this.sheet.setStatus("", false);
            this.formatButton.disabled = false;
        } catch (e) {
            if (!(e instanceof DiskError)) {
                throw e;
            }
            this.sheet.setStatus(e.message, true);
            this.formatButton.disabled = true;
        }
    }

    /**
     * Do the format, and close the sheet if it worked.
     */
    private async perform(): Promise<void> {
        const error = this.mnfs ? await this.options.performMnfs(this.makeMnfsRequest()) :
            await this.options.perform(this.makeRequest());
        if (error === undefined) {
            this.sheet.close();
        } else {
            this.sheet.setStatus(error, true);
        }
    }
}
