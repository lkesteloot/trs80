import {DiskError, planHardDiskBoot, PrefetchedTemplateSource} from "trs80-disk";
import type {HardDisk} from "trs80-base";
import bootSectors from "trs80-disk/templates/data-disk-boot-sectors.json";
import ldos1Url from "trs80-disk/templates/ldos-5.3.1-model1.dmk.gz?url";
import ldos3Url from "trs80-disk/templates/ldos-5.3.1-model3.dmk.gz?url";
import lsdos4Url from "trs80-disk/templates/lsdos-6.3.1-model4.dmk.gz?url";

/**
 * The name of the system disk that runs Model 4 programs: LS-DOS 6.3.1, whose file in trs80-disk's templates/
 * is this name plus ".dmk.gz".
 */
const MODEL4_TEMPLATE_NAME = "lsdos-6.3.1-model4";

/**
 * Where to fetch each gzipped system disk, by template name.
 */
const SYSTEM_DISK_URLS: Readonly<Record<string, string>> = {
    "ldos-5.3.1-model1": ldos1Url,
    "ldos-5.3.1-model3": ldos3Url,
    [MODEL4_TEMPLATE_NAME]: lsdos4Url,
};

/**
 * The app's one template source, for making the disks that run Model 4 programs and boot hard disks. The boot
 * sectors are in it already. The system disks are put in by {@link ensureModel4Template} and
 * {@link ensureHardDiskTemplate}, before they're needed.
 */
export const TEMPLATES = new PrefetchedTemplateSource(bootSectors);

/**
 * Fetch a gzipped system disk from where the build put it. The browser may have unzipped it on the
 * way in (vite's dev server sends .gz files with "Content-Encoding: gzip"), which PrefetchedTemplateSource
 * allows for.
 *
 * @param name the template's name.
 * @throws Error if the name is unknown or the fetch fails.
 */
async function fetchGzipped(name: string): Promise<Uint8Array> {
    const url = SYSTEM_DISK_URLS[name];
    if (url === undefined) {
        throw new Error("There's no system disk named " + name);
    }

    const response = await fetch(url);
    if (!response.ok) {
        throw new Error("Can't load the system disk " + name + ": " + response.status + " " + response.statusText);
    }
    return new Uint8Array(await response.arrayBuffer());
}

/**
 * Make sure that the LS-DOS system disk has been fetched into {@link TEMPLATES}. Does nothing if it has been.
 *
 * @throws Error if the disk can't be loaded.
 */
export async function ensureModel4Template(): Promise<void> {
    await TEMPLATES.prefetchSystemDisk(MODEL4_TEMPLATE_NAME, fetchGzipped);
}

/**
 * Make sure that the system disk that boots a hard disk has been fetched into {@link TEMPLATES}. Does nothing if it
 * has been, or if the hard disk can't be booted.
 *
 * @throws Error if the disk can't be loaded.
 */
export async function ensureHardDiskTemplate(hardDisk: HardDisk): Promise<void> {
    let name: string;
    try {
        name = planHardDiskBoot(hardDisk).template.name;
    } catch (e) {
        if (e instanceof DiskError) {
            return;
        }
        throw e;
    }
    await TEMPLATES.prefetchSystemDisk(name, fetchGzipped);
}
