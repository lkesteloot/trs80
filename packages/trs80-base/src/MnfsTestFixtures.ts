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

/**
 * Load one image of the package, as a new disk that the caller may change.
 *
 * @param name "group/name", such as "populated/tree-720".
 */
export function loadImage(name: string): FloppyDisk {
    const disk = decodeDmkFloppyDisk(readGzipped(`fixtures/${name}.dmk.gz`), {requireBootTrack: false});
    if (disk === undefined) {
        throw new Error("Can't decode " + name);
    }
    return disk;
}

/**
 * Load a file of the package's sources/ directory, which the operations copy onto the images.
 *
 * @param name the file's name, such as "S20000.DAT".
 */
export function loadSource(name: string): Uint8Array {
    return readGzipped(`sources/${name}.gz`);
}

/**
 * One operation of the package's operations.json: what was done to one image to make the next.
 */
export interface OperationStep {
    // The operation's number, from 1.
    step: number;
    // A word for the operation, such as "mkdir" or "replace-larger".
    name: string;
    // The image before and after, as "fixtures/operations/step-NN.dmk".
    before: string;
    after: string;
    // What was typed. The first few set the date and mode; the last one is the operation.
    commands: string[];
}

/**
 * Load the package's operations.json, as far as the tests use it.
 */
export function loadOperations(): OperationStep[] {
    return JSON.parse(new TextDecoder().decode(readGzipped("operations.json.gz"))).operations;
}
