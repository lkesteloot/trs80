// Builds stand-alone trs80-tool executables with Node's single executable
// applications (SEA): https://nodejs.org/api/single-executable-applications.html
//
// Run after "npm run build" has bundled the tool into dist/trs80-tool.cjs ("npm run
// buildBinaries" does both). For each target, this downloads the official Node executable (checked
// against the release's SHA-256 sums and cached in binaries/cache), injects the bundle
// into a copy of it, and signs it if it's for macOS.
//
// Runs on macOS or Linux. Apple's codesign only exists on macOS, so elsewhere this
// needs rcodesign (https://github.com/indygreg/apple-platform-rs) on the path. CI
// builds on Linux, since GitHub often has no macOS runner available.

import {execFileSync} from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import postject from "postject";

// The Node version to embed. Bump this to pick up Node security fixes.
const NODE_VERSION = "v24.21.0";
const NODE_DIST_URL = `https://nodejs.org/dist/${NODE_VERSION}`;

const PACKAGE_DIR = path.dirname(fileURLToPath(import.meta.url));
const BINARIES_DIR = path.join(PACKAGE_DIR, "binaries");
const BUNDLE = path.join(PACKAGE_DIR, "dist", "trs80-tool.cjs");
const CACHE_DIR = path.join(BINARIES_DIR, "cache", NODE_VERSION);
const DIST_DIR = path.join(BINARIES_DIR, "trs80-tool");

// Node's name for each platform, and where its executable goes. The output
// paths are linked from site/index.html and uploaded by CI.
const TARGETS = [
    {platform: "linux-x64", output: "linux/trs80-tool"},
    {platform: "darwin-x64", output: "macos/trs80-tool"},
    {platform: "darwin-arm64", output: "macos-arm64/trs80-tool"},
    {platform: "win-x64", output: "windows/trs80-tool.exe"},
];

// String in the Node executable that tells it a SEA blob has been injected.
const SEA_FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";

async function fetchOk(url) {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`${url}: ${response.status} ${response.statusText}`);
    }
    return response;
}

/**
 * Fetch the map from filename to expected SHA-256 for the files in the Node release.
 */
async function fetchShaSums() {
    const text = await (await fetchOk(`${NODE_DIST_URL}/SHASUMS256.txt`)).text();
    return new Map(text.trim().split("\n").map(line => {
        const [sha, filename] = line.trim().split(/\s+/);
        return [filename, sha];
    }));
}

// Promise for the map, so that parallel downloads share one fetch.
let shaSums = undefined;

/**
 * Map from filename to expected SHA-256 for the files in the Node release, fetched the first time.
 */
function getShaSums() {
    shaSums ??= fetchShaSums();
    return shaSums;
}

/**
 * Path to the official Node executable for the platform, downloading it if necessary.
 */
async function getNodeExecutable(platform) {
    const isWindows = platform.startsWith("win");
    const baseName = `node-${NODE_VERSION}-${platform}`;
    const archiveName = baseName + (isWindows ? ".zip" : ".tar.xz");
    const memberName = isWindows ? `${baseName}/node.exe` : `${baseName}/bin/node`;
    const executable = path.join(CACHE_DIR, memberName);
    if (fs.existsSync(executable)) {
        return executable;
    }

    console.log(`Downloading ${archiveName}`);
    const archive = Buffer.from(await (await fetchOk(`${NODE_DIST_URL}/${archiveName}`)).arrayBuffer());
    const expectedSha = (await getShaSums()).get(archiveName);
    const actualSha = crypto.createHash("sha256").update(archive).digest("hex");
    if (actualSha !== expectedSha) {
        throw new Error(`${archiveName}: SHA-256 is ${actualSha}, expected ${expectedSha}`);
    }

    // Extract only the executable.
    fs.mkdirSync(CACHE_DIR, {recursive: true});
    const archivePath = path.join(CACHE_DIR, archiveName);
    fs.writeFileSync(archivePath, archive);
    if (isWindows) {
        execFileSync("unzip", ["-q", "-o", archivePath, memberName, "-d", CACHE_DIR]);
    } else {
        execFileSync("tar", ["-xJf", archivePath, "-C", CACHE_DIR, memberName]);
    }
    fs.rmSync(archivePath);

    return executable;
}

const hostPlatform = `${process.platform}-${process.arch}`;
const hostIsMac = process.platform === "darwin";

// Download the Node executables in parallel. The rest of the script finds them in the cache.
await Promise.all(TARGETS.map(({platform}) => getNodeExecutable(platform)));

// Generate the blob with the same Node version that we embed. Code cache and
// snapshots are platform-specific, so they must be off for one blob to work
// on every platform.
fs.mkdirSync(BINARIES_DIR, {recursive: true});
const configPath = path.join(BINARIES_DIR, "sea-config.json");
const blobPath = path.join(BINARIES_DIR, "sea-prep.blob");
fs.writeFileSync(configPath, JSON.stringify({
    main: BUNDLE,
    output: blobPath,
    disableExperimentalSEAWarning: true,
    useCodeCache: false,
    useSnapshot: false,
}, undefined, 2));
execFileSync(await getNodeExecutable(hostPlatform), ["--experimental-sea-config", configPath], {stdio: "inherit"});
const blob = fs.readFileSync(blobPath);

for (const {platform, output} of TARGETS) {
    const isMac = platform.startsWith("darwin");
    const executable = path.join(DIST_DIR, output);
    console.log(`Building ${path.relative(PACKAGE_DIR, executable)}`);

    fs.mkdirSync(path.dirname(executable), {recursive: true});
    fs.copyFileSync(await getNodeExecutable(platform), executable);
    fs.chmodSync(executable, 0o755);

    // Injecting invalidates Node's signature. For macOS, sign again afterward (Apple
    // Silicon won't run unsigned code; an ad-hoc signature is enough). Apple's codesign
    // needs the old signature removed first; rcodesign replaces it.
    // For Windows we'd need signtool, which only runs on Windows, so the executable
    // is left with an invalid signature, which Windows treats like an unsigned one.
    if (isMac && hostIsMac) {
        execFileSync("codesign", ["--remove-signature", executable]);
    }
    await postject.inject(executable, "NODE_SEA_BLOB", blob, {
        sentinelFuse: SEA_FUSE,
        ...(isMac ? {machoSegmentName: "NODE_SEA"} : {}),
    });
    if (isMac) {
        if (hostIsMac) {
            execFileSync("codesign", ["--sign", "-", executable]);
        } else {
            // Without a certificate, this makes an ad-hoc signature.
            execFileSync("rcodesign", ["sign", executable], {stdio: "inherit"});
        }
    }
}

// Smoke test the executable for this machine.
const hostTarget = TARGETS.find(target => target.platform === hostPlatform);
if (hostTarget !== undefined) {
    const executable = path.join(DIST_DIR, hostTarget.output);
    const version = execFileSync(executable, ["--version"], {encoding: "utf8"}).trim();
    console.log(`${path.relative(PACKAGE_DIR, executable)} --version: ${version}`);
}
