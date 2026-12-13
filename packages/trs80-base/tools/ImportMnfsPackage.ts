// Copies the test images and expectations of Jim McCusker's MNFS developer package into
// testdata/mnfs/, gzipped, along with the package's license and a README. The package is MIT licensed,
// and the author asked us to commit what we need (https://github.com/lkesteloot/trs80/issues/170).
//
// Also copied: sources/ (the files that operations.json copies onto the images) and operations.json itself,
// which the writer's tests replay.
//
// Not copied: mydos80-notice/ (a different license) and reference/.
//
// Run with "npx tsx packages/trs80-base/tools/ImportMnfsPackage.ts <path to the package's clone>".

import fs from "fs";
import path from "path";
import {execFileSync} from "child_process";
import {fileURLToPath} from "url";
import {gzipBytes} from "../src/Gzip.js";

const OUTPUT_DIR = fileURLToPath(new URL("../testdata/mnfs", import.meta.url));

/**
 * Gzip a file into the output directory, creating directories as needed.
 *
 * @param sourcePath the file to read.
 * @param outputPath the path to write, without the ".gz" that this adds.
 */
function copyGzipped(sourcePath: string, outputPath: string): void {
    fs.mkdirSync(path.dirname(outputPath), {recursive: true});
    fs.writeFileSync(outputPath + ".gz", gzipBytes(fs.readFileSync(sourcePath)));
}

/**
 * Copy every file in each group directory of the package that has the given extension.
 *
 * @param packageDir the package's clone.
 * @param subdirectory "fixtures" or "expectations".
 * @param extension the extension of the files to copy, with its dot.
 * @return the number of files copied.
 */
function copyGroups(packageDir: string, subdirectory: string, extension: string): number {
    let count = 0;
    const sourceRoot = path.join(packageDir, subdirectory);
    for (const group of fs.readdirSync(sourceRoot).sort()) {
        const groupDir = path.join(sourceRoot, group);
        if (!fs.statSync(groupDir).isDirectory()) {
            continue;
        }
        for (const name of fs.readdirSync(groupDir).sort()) {
            if (name.endsWith(extension)) {
                copyGzipped(path.join(groupDir, name), path.join(OUTPUT_DIR, subdirectory, group, name));
                count++;
            }
        }
    }
    return count;
}

/**
 * Copy every file of the package's sources/ directory, which holds the files that its operations copy onto
 * the images.
 *
 * @param packageDir the package's clone.
 * @return the number of files copied.
 */
function copySources(packageDir: string): number {
    let count = 0;
    const sourceDir = path.join(packageDir, "sources");
    for (const name of fs.readdirSync(sourceDir).sort()) {
        if (fs.statSync(path.join(sourceDir, name)).isFile()) {
            copyGzipped(path.join(sourceDir, name), path.join(OUTPUT_DIR, "sources", name));
            count++;
        }
    }
    return count;
}

/**
 * Find the package's version in the table at the top of its START_HERE.md.
 *
 * @param packageDir the package's clone.
 */
function readPackageVersion(packageDir: string): string {
    const text = fs.readFileSync(path.join(packageDir, "START_HERE.md"), "utf8");
    const match = /\|\s*This package\s*\|\s*version\s+([0-9.]+)/.exec(text);
    if (match === null) {
        throw new Error("Can't find the package version in START_HERE.md");
    }
    return match[1];
}

/**
 * The README for the output directory.
 *
 * @param version the package's version.
 * @param commit the git commit of the clone.
 */
function makeReadme(version: string, commit: string): string {
    return `# MNFS test images

MNFS is the native file system of MyDOS/80, a TRS-80 Model III and 4 operating system by Jim McCusker. These
are the test images and expectations of his MNFS developer package, which we use to test \`Mnfs.ts\` in trs80-base.

- Source: https://github.com/jmccusker/mnfs, package version ${version}, git commit ${commit}.
- \`fixtures/<group>/<name>.dmk.gz\` are the package's \`fixtures/<group>/<name>.dmk\`, gzipped and otherwise
  unchanged.
- \`expectations/<group>/<name>.json.gz\` are the package's \`expectations/<group>/<name>.json\`, gzipped and
  otherwise unchanged. They say what each image holds.
- \`sources/<name>.gz\` are the package's \`sources/<name>\`, gzipped and otherwise unchanged: the files that
  the operations copy onto the images (\`/FD0/SRC/\` in the commands).
- \`operations.json.gz\` is the package's \`operations.json\`, gzipped and otherwise unchanged: the 17
  operations, with the images before and after each, and the blocks that MyDOS/80 wrote.
- \`LICENSE\` is the package's license (MIT, Copyright (c) 2026 Jim McCusker), which covers these files.

To regenerate them, from the repo root:

    npx tsx packages/trs80-base/tools/ImportMnfsPackage.ts <path to a clone of the package>
`;
}

/**
 * Copy the package.
 */
function main(): void {
    if (process.argv.length !== 3) {
        console.error("Usage: ImportMnfsPackage.ts <path to the MNFS package>");
        process.exit(1);
    }
    const packageDir = process.argv[2];

    // Don't delete anything unless this looks like the package.
    const looksLikePackage = fs.existsSync(path.join(packageDir, "START_HERE.md")) &&
        fs.existsSync(path.join(packageDir, "fixtures"));
    if (!looksLikePackage) {
        console.error(`"${packageDir}" isn't the MNFS package: it has no START_HERE.md and fixtures/ directory.`);
        process.exit(1);
    }

    fs.rmSync(OUTPUT_DIR, {recursive: true, force: true});
    fs.mkdirSync(OUTPUT_DIR, {recursive: true});

    const imageCount = copyGroups(packageDir, "fixtures", ".dmk");
    const expectationCount = copyGroups(packageDir, "expectations", ".json");
    const sourceCount = copySources(packageDir);
    copyGzipped(path.join(packageDir, "operations.json"), path.join(OUTPUT_DIR, "operations.json"));
    fs.copyFileSync(path.join(packageDir, "LICENSE"), path.join(OUTPUT_DIR, "LICENSE"));
    const commit = execFileSync("git", ["-C", packageDir, "rev-parse", "HEAD"]).toString().trim();
    fs.writeFileSync(path.join(OUTPUT_DIR, "README.md"), makeReadme(readPackageVersion(packageDir), commit));

    console.log(`Copied ${imageCount} images, ${expectationCount} expectations, ${sourceCount} source files, and operations.json.`);
}

main();
