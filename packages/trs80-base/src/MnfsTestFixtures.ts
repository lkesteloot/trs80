/**
 * Loading the images and expectation files of the MNFS developer package (testdata/mnfs/), for the tests.
 */

import fs from "fs";
import path from "path";
import {fileURLToPath} from "url";
import {decodeDmkFloppyDisk} from "./DmkFloppyDisk.js";
import {FloppyDisk} from "./FloppyDisk.js";
import {gunzipBytes} from "./Gzip.js";

const TESTDATA_DIR = fileURLToPath(new URL("../testdata/mnfs", import.meta.url));

/**
 * One image of the package, with what its expectation file says.
 */
export interface Fixture {
    // "group/name", such as "populated/tree-720".
    name: string;
    disk: FloppyDisk;
    // The parsed expectation file, which the package documents in EXPECTATIONS.md.
    expectation: any;
}

/**
 * Read a gzipped file of the testdata.
 */
function readGzipped(relativePath: string): Uint8Array {
    return gunzipBytes(fs.readFileSync(path.join(TESTDATA_DIR, relativePath)));
}

/**
 * Load every image of the package with its expectation file.
 */
export function loadFixtures(): Fixture[] {
    const fixtures: Fixture[] = [];
    const fixturesDir = path.join(TESTDATA_DIR, "fixtures");
    for (const group of fs.readdirSync(fixturesDir).sort()) {
        for (const filename of fs.readdirSync(path.join(fixturesDir, group)).sort()) {
            const name = group + "/" + filename.replace(/\.dmk\.gz$/, "");
            const disk = decodeDmkFloppyDisk(readGzipped(`fixtures/${group}/${filename}`), {requireBootTrack: false});
            if (disk === undefined) {
                throw new Error("Can't decode " + name);
            }
            const expectation = JSON.parse(new TextDecoder().decode(readGzipped(`expectations/${name}.json.gz`)));
            fixtures.push({name, disk, expectation});
        }
    }
    return fixtures;
}
