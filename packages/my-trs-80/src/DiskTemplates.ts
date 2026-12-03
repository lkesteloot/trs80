import {PrefetchedTemplateSource} from "trs80-disk";
import bootSectors from "trs80-disk/templates/data-disk-boot-sectors.json";
import lsdos4Url from "trs80-disk/templates/lsdos-6.3.1-model4.dmk.gz?url";

/**
 * The name of the system disk that runs Model 4 programs: LS-DOS 6.3.1, whose file in trs80-disk's templates/
 * is this name plus ".dmk.gz".
 */
const MODEL4_TEMPLATE_NAME = "lsdos-6.3.1-model4";

/**
 * The app's one template source, for making the disks that run Model 4 programs. The boot sectors are in it
 * already. The system disk is put in by {@link ensureModel4Template}, before a program needs it.
 */
export const TEMPLATES = new PrefetchedTemplateSource(bootSectors);

/**
 * Fetch the gzipped LS-DOS system disk from where the build put it. The browser may have unzipped it on the
 * way in (vite's dev server sends .gz files with "Content-Encoding: gzip"), which PrefetchedTemplateSource
 * allows for.
 *
 * @param name the template's name.
 * @throws Error if the fetch fails.
 */
async function fetchGzipped(name: string): Promise<Uint8Array> {
    const response = await fetch(lsdos4Url);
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
