import * as fs from "node:fs";
import {readWavFile, Tape} from "trs80-cassette";
import {describe, expect, it} from "vitest";
import {runTest, TestFile} from "./Test.js";

/**
 * Make a Vitest test of each test in the file, and in the files it includes. These are the tests that the page's
 * "Run Tests" button runs, which also shows their waveforms.
 *
 * @param url the "file:" URL of the JSON file.
 */
function addTests(url: string): void {
    const testFile = new TestFile(url, JSON.parse(fs.readFileSync(new URL(url), "utf-8")));

    if (testFile.tests.length > 0) {
        describe(testFile.name ?? url, () => {
            for (const test of testFile.tests) {
                // Some tests have the same name, so add the filename.
                it(`${test.name} (${test.wavUrl})`, () => {
                    const wavFile = readWavFile(new Uint8Array(fs.readFileSync(new URL(test.wavUrl, url))));
                    const result = runTest(test, new Tape(test.wavUrl, wavFile));
                    // Compare the bits first, since they say more than "pass" does.
                    expect(result.wrongBits?.actual).to.equal(result.wrongBits?.expected);
                    expect(result.pass, result.explanations.join("\n")).to.equal(true);
                });
            }
        });
    }

    for (const include of testFile.includes) {
        addTests(new URL(include, url).href);
    }
}

addTests(new URL("../public/tests/tests.json", import.meta.url).href);
