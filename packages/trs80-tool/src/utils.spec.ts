import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it} from "vitest";
import {
    combineExitCodes, expandInputPattern, expandInputPatterns, expandHostPattern, fileNameMatchesPattern, hostFileError,
    isWindowsDeviceName, renamedDeviceNames, renamedForbiddenNames, safeOutputPath, ToolError, ToolErrorKind, toolErrorExitCode, ToolExitCode, wordsAfterSubcommand, wrapMessage, wrapText, writeFileAtomically,
} from "./utils.js";

describe("fileNameMatchesPattern", () => {
    /**
     * Whether a name on a disk without directories matches the pattern.
     */
    function flat(filename: string, pattern: string): boolean {
        return fileNameMatchesPattern(filename, false, pattern);
    }

    /**
     * Whether a path on a disk with directories matches the pattern.
     */
    function nested(filename: string, pattern: string): boolean {
        return fileNameMatchesPattern(filename, true, pattern);
    }

    it("matches a literal name", () => {
        expect(flat("HELLO.BAS", "HELLO.BAS")).to.be.true;
        expect(flat("HELLO.BAS", "HELLO.BA")).to.be.false;
        expect(flat("HELLO.BAS", "ELLO.BAS")).to.be.false;
    });

    it("ignores case", () => {
        expect(flat("HELLO.BAS", "hello.bas")).to.be.true;
        expect(flat("hello.bas", "HELLO.BAS")).to.be.true;
        expect(flat("HELLO.BAS", "*.bas")).to.be.true;
    });

    it("matches any run of characters with *", () => {
        expect(flat("HELLO.BAS", "*.BAS")).to.be.true;
        expect(flat("HELLO.BAS", "H*")).to.be.true;
        expect(flat("HELLO.BAS", "*")).to.be.true;
        expect(flat("HELLO.BAS", "HELLO*.BAS")).to.be.true;
        expect(flat("HELLO.BAS", "*.CMD")).to.be.false;
    });

    it("matches a name without an extension with *.* and *., as TRSDOS, CP/M and Windows do", () => {
        expect(flat("HELLO", "*.*")).to.be.true;
        expect(flat("HELLO.BAS", "*.*")).to.be.true;
        expect(flat("HELLO", "*.")).to.be.true;
        expect(flat("HELLO.BAS", "*.")).to.be.false;
        expect(flat("HELLO", "*/")).to.be.true;
        expect(flat("HELLO", "HELLO.*")).to.be.true;
        expect(flat("HELLO", "HELLO.")).to.be.true;
        expect(flat("HELLO", "*.B*")).to.be.false;
        expect(flat("HELLO", "?????.")).to.be.true;
        expect(nested("HARDA/README", "*.*")).to.be.true;
        expect(nested("HARDA/README", "HARDA/*.")).to.be.true;
        expect(nested("HARDA/README.TXT", "HARDA/*.")).to.be.false;
    });

    it("matches one character with ?", () => {
        expect(flat("HELLO.BAS", "HELL?.BAS")).to.be.true;
        expect(flat("HELLO.BAS", "?????.???")).to.be.true;
        expect(flat("HELLO.BAS", "HELLO?.BAS")).to.be.false;
        expect(flat("HELLO.BAS", "????.BAS")).to.be.false;
    });

    it("treats regular expression characters literally", () => {
        expect(flat("HELLOXBAS", "HELLO.BAS")).to.be.false;
        expect(flat("A+B", "A+B")).to.be.true;
        expect(flat("AAB", "A+B")).to.be.false;
        expect(flat("(X)", "(X)")).to.be.true;
        expect(flat("X", "(X)")).to.be.false;
        expect(flat("$A^", "$A^")).to.be.true;
        expect(flat("A|B", "A|B")).to.be.true;
        expect(flat("A", "A|B")).to.be.false;
        expect(flat("A\\B", "A\\B")).to.be.true;
        expect(flat("A-B", "A-B")).to.be.true;
    });

    it("treats brackets and braces literally", () => {
        expect(flat("[A].BAS", "[A].BAS")).to.be.true;
        expect(flat("A.BAS", "[A].BAS")).to.be.false;
        expect(flat("{A,B}", "{A,B}")).to.be.true;
        expect(flat("A", "{A,B}")).to.be.false;
    });

    it("treats a / as a . on a disk without directories", () => {
        expect(flat("HELLO.BAS", "HELLO/BAS")).to.be.true;
        expect(flat("HELLO.BAS", "hello/*")).to.be.true;
        expect(flat("HELLO.BAS", "*/BAS")).to.be.true;
    });

    it("matches a pattern without / against the last part of a path", () => {
        expect(nested("HARDA/BASIC.CMD", "*.CMD")).to.be.true;
        expect(nested("HARDA/BASIC.CMD", "BASIC.CMD")).to.be.true;
        expect(nested("usr/lib/x/BASIC.CMD", "basic.*")).to.be.true;
        expect(nested("HARDA/BASIC.CMD", "HARDA*")).to.be.false;
        expect(nested("BASIC.CMD", "*.CMD")).to.be.true;
    });

    it("matches a pattern with / against the whole path", () => {
        expect(nested("HARDA/BASIC.CMD", "HARDA/*.CMD")).to.be.true;
        expect(nested("HARDA/BASIC.CMD", "harda/basic.cmd")).to.be.true;
        expect(nested("HARDA/BASIC.CMD", "HARDB/*.CMD")).to.be.false;
        expect(nested("HARDA/BASIC.CMD", "ARDA/*.CMD")).to.be.false;
        expect(nested("HARDA/BASIC.CMD", "*/BASIC.CMD")).to.be.true;
    });

    it("doesn't let * or ? cross a /", () => {
        expect(nested("usr/lib/FOO", "usr/*")).to.be.false;
        expect(nested("usr/lib/FOO", "usr/*/FOO")).to.be.true;
        expect(nested("usr/FOO", "usr?FOO")).to.be.false;
    });

    it("lets ** cross a /", () => {
        expect(nested("usr/lib/FOO", "usr/**")).to.be.true;
        expect(nested("usr/FOO", "usr/**")).to.be.true;
        expect(nested("usr/lib/x/FOO.C", "**/*.C")).to.be.true;
        expect(nested("usr/lib/x/FOO.C", "usr/**/FOO.C")).to.be.true;
        expect(nested("usr/lib/x/FOO.C", "bin/**")).to.be.false;
    });
});

describe("expandInputPatterns", () => {
    let dir = "";

    beforeAll(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-test-"));
        for (const name of ["b.dmk", "a.dmk", "c.dsk", "Zork [a].dsk", "sub/d.dmk"]) {
            const pathname = path.join(dir, name);
            fs.mkdirSync(path.dirname(pathname), { recursive: true });
            fs.writeFileSync(pathname, "");
        }
        // A directory whose name matches a pattern, which must not be returned.
        fs.mkdirSync(path.join(dir, "e.dmk"));
    });

    afterAll(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    /**
     * Make an absolute path in the test directory, with "/" separators so that it's a valid pattern.
     */
    function p(name: string): string {
        return path.join(dir, name).replace(/\\/g, "/");
    }

    /**
     * Expand the patterns and return the results relative to the test directory.
     */
    function expand(...names: string[]): string[] {
        return expandInputPatterns(names.map(p)).map(file => path.relative(dir, file).replace(/\\/g, "/"));
    }

    it("expands a pattern to the sorted regular files it matches", () => {
        expect(expand("*.dmk")).to.eql(["a.dmk", "b.dmk"]);
        expect(expand("?.d*")).to.eql(["a.dmk", "b.dmk", "c.dsk"]);
        expect(expand("**/*.dmk")).to.eql(["a.dmk", "b.dmk", "sub/d.dmk"]);
    });

    it("keeps the order of the arguments", () => {
        expect(expand("c.dsk", "*.dmk")).to.eql(["c.dsk", "a.dmk", "b.dmk"]);
    });

    it("uses an existing file's name as it is, even with wildcards", () => {
        expect(expand("Zork [a].dsk")).to.eql(["Zork [a].dsk"]);
    });

    it("passes through a missing file without wildcards, brackets and all", () => {
        expect(expand("missing.dmk")).to.eql(["missing.dmk"]);
        expect(expand("Zork [b].dsk")).to.eql(["Zork [b].dsk"]);
    });

    it("follows the DOS rules, not the Unix ones", () => {
        expect(expand("Zork*[a]*")).to.eql(["Zork [a].dsk"]);
        expect(expand("*.DMK")).to.eql(["a.dmk", "b.dmk"]);
    });

    it("throws if a pattern matches nothing", () => {
        expect(() => expand("*.zzz")).to.throw(ToolError, "No files match");
    });

    it("requires exactly one match for a single file", () => {
        expect(path.relative(dir, expandInputPattern(p("c.*")))).to.equal("c.dsk");
        expect(() => expandInputPattern(p("*.dmk"))).to.throw(ToolError, "matches 2 files");
    });
});

describe("expandHostPattern", () => {
    let dir = "";

    beforeAll(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-test-"));
        for (const name of ["README", "Game.BAS", "b.dmk", "Zork (1980)(Infocom)[a].dsk", "Zork (1980)(Infocom)a.dsk",
            "Utility {v3}.dmk", "sub/d.dmk", "sub/NOTES", "sub/deeper/e.dmk", ".hidden.dmk", ".git/f.dmk"]) {
            const pathname = path.join(dir, name);
            fs.mkdirSync(path.dirname(pathname), { recursive: true });
            fs.writeFileSync(pathname, "");
        }
        // A symbolic link back up the tree, which "**" mustn't follow forever. Windows may not allow one.
        try {
            fs.symlinkSync(dir, path.join(dir, "sub", "loop"), "dir");
        } catch {
            // Skip it.
        }
    });

    afterAll(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    /**
     * Expand a pattern in the test directory and return the files it matches, relative to the directory, sorted.
     */
    function expand(pattern: string): string[] {
        return expandHostPattern(dir.replace(/\\/g, "/") + "/" + pattern)
            .filter(match => fs.statSync(match).isFile())
            .map(match => path.relative(dir, match).replace(/\\/g, "/"))
            .sort();
    }

    it("matches every file with *.*, with or without an extension", () => {
        expect(expand("*.*")).to.eql(["Game.BAS", "README", "Utility {v3}.dmk", "Zork (1980)(Infocom)[a].dsk",
            "Zork (1980)(Infocom)a.dsk", "b.dmk"]);
        expect(expand("*")).to.eql(expand("*.*"));
    });

    it("matches only the files without an extension with *.", () => {
        expect(expand("*.")).to.eql(["README"]);
        expect(expand("sub/*.")).to.eql(["sub/NOTES"]);
    });

    it("ignores case", () => {
        expect(expand("*.bas")).to.eql(["Game.BAS"]);
        expect(expand("*.DMK")).to.eql(["Utility {v3}.dmk", "b.dmk"]);
    });

    it("treats brackets and braces as ordinary characters", () => {
        expect(expand("Zork*[a].dsk")).to.eql(["Zork (1980)(Infocom)[a].dsk"]);
        expect(expand("*[a]*")).to.eql(["Zork (1980)(Infocom)[a].dsk"]);
        expect(expand("*{v3}.*")).to.eql(["Utility {v3}.dmk"]);
    });

    it("matches one character with ?", () => {
        expect(expand("?.dmk")).to.eql(["b.dmk"]);
    });

    it("matches wildcards in a directory, and any number of directories with **", () => {
        expect(expand("s*/*.dmk")).to.eql(["sub/d.dmk"]);
        expect(expand("**/*.dmk")).to.eql(["Utility {v3}.dmk", "b.dmk", "sub/d.dmk", "sub/deeper/e.dmk"]);
    });

    it("matches nothing in a directory that doesn't exist", () => {
        expect(expand("missing/*.*")).to.eql([]);
        expect(expand("missing/**")).to.eql([]);
    });

    it("matches a hidden name only with a pattern that starts with a dot", () => {
        expect(expand("*.dmk")).to.not.include(".hidden.dmk");
        expect(expand(".*.dmk")).to.eql([".hidden.dmk"]);
        expect(expand("**/*.dmk")).to.not.include(".git/f.dmk");
        expect(expand(".git/*.dmk")).to.eql([".git/f.dmk"]);
    });

    it("lists every file under a directory with a final **, without following symbolic links", () => {
        expect(expand("sub/**")).to.eql(["sub/NOTES", "sub/d.dmk", "sub/deeper/e.dmk"]);
    });
});

describe("isWindowsDeviceName", () => {
    it("matches the device names with any extension, in any case", () => {
        for (const name of ["AUX", "aux", "AUX.DOC", "CON.CHN", "COM1.BAS", "LPT9", "NUL", "PRN.TXT", "AUX .DOC"]) {
            expect(isWindowsDeviceName(name), name).to.equal(true);
        }
    });

    it("doesn't match names that only start like one", () => {
        for (const name of ["AUXI", "AUX1.DOC", "COM0", "COM10", "LPT", "CONFIG.SYS", "XAUX", ".AUX"]) {
            expect(isWindowsDeviceName(name), name).to.equal(false);
        }
    });
});

describe("safeOutputPath", () => {
    it("renames a device name on Windows, before its extension", () => {
        expect(safeOutputPath("AUX", false, true)).to.eql(["AUX [RENAMED]"]);
        expect(safeOutputPath("AUX.DOC", false, true)).to.eql(["AUX [RENAMED].DOC"]);
        expect(safeOutputPath("com1.bas", false, true)).to.eql(["com1 [RENAMED].bas"]);
        expect(safeOutputPath("usr/con/notes", true, true)).to.eql(["usr", "con [RENAMED]", "notes"]);
        expect(renamedDeviceNames("usr/con/AUX.DOC", true, true)).to.eql(["con", "AUX.DOC"]);
    });

    it("replaces the characters Windows doesn't allow, on Windows", () => {
        expect(safeOutputPath("LM>APP.CMD", false, true)).to.eql(["LM_APP.CMD"]);
        expect(safeOutputPath("A<B|C?D*E\"F.TXT", false, true)).to.eql(["A_B_C_D_E_F.TXT"]);
        expect(safeOutputPath("BELL\x07.BAS", false, true)).to.eql(["BELL_.BAS"]);
        expect(safeOutputPath("usr/a>b/c", true, true)).to.eql(["usr", "a_b", "c"]);
        expect(safeOutputPath("@G 0.CMD", false, true)).to.eql(["@G 0.CMD"]);
        expect(renamedForbiddenNames("usr/a>b/c?", true, true)).to.eql(["a>b", "c?"]);
        expect(safeOutputPath("LM>APP.CMD", false, false)).to.eql(["LM>APP.CMD"]);
        expect(renamedForbiddenNames("LM>APP.CMD", false, false)).to.eql([]);
    });

    it("keeps device names elsewhere, and other names everywhere", () => {
        expect(safeOutputPath("AUX.DOC", false, false)).to.eql(["AUX.DOC"]);
        expect(renamedDeviceNames("AUX.DOC", false, false)).to.eql([]);
        expect(safeOutputPath("HELLO.BAS", false, true)).to.eql(["HELLO.BAS"]);
        expect(renamedDeviceNames("HELLO.BAS", false, true)).to.eql([]);
    });
});

describe("wordsAfterSubcommand", () => {
    const withValues = ["--color", "--trace", "--log-file"];

    /**
     * Find the words after "disk" with the usual program options.
     */
    function after(...argv: string[]): string[] | undefined {
        return wordsAfterSubcommand(argv, "disk", withValues);
    }

    it("returns the words after the subcommand unchanged", () => {
        expect(after("disk", "d.dmk", "dir")).to.eql(["d.dmk", "dir"]);
        expect(after("disk", "d.dmk", "rm", "--", "--color")).to.eql(["d.dmk", "rm", "--", "--color"]);
        expect(after("disk", "d.dmk", "--help", "--no-pager")).to.eql(["d.dmk", "--help", "--no-pager"]);
        expect(after("disk")).to.eql([]);
    });

    it("skips program options before the subcommand", () => {
        expect(after("--color", "off", "disk", "d.dmk", "dir")).to.eql(["d.dmk", "dir"]);
        expect(after("--color=16", "--no-pager", "disk", "x")).to.eql(["x"]);
        expect(after("--trace", "disk", "--log-file", "a.log", "disk", "d.dmk")).to.eql(["d.dmk"]);
    });

    it("only recognizes the first word that isn't an option", () => {
        expect(after("dir", "disk")).to.equal(undefined);
        expect(after("--color", "disk")).to.equal(undefined);
        expect(after("--no-pager", "disk", "disk")).to.eql(["disk"]);
    });

    it("returns undefined without a subcommand", () => {
        expect(after()).to.equal(undefined);
        expect(after("--no-pager")).to.equal(undefined);
    });
});

describe("writeFileAtomically", () => {
    let dir = "";

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "trs80-tool-atomic-"));
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it("writes the content of a new file", () => {
        const pathname = path.join(dir, "new.bin");
        writeFileAtomically(pathname, new Uint8Array([1, 2, 3]));
        expect(Array.from(fs.readFileSync(pathname))).to.eql([1, 2, 3]);
        expect(fs.readdirSync(dir)).to.eql(["new.bin"]);
    });

    it("replaces an existing file, keeping its mode", () => {
        const pathname = path.join(dir, "old.bin");
        fs.writeFileSync(pathname, "old content that is longer");
        fs.chmodSync(pathname, 0o640);
        writeFileAtomically(pathname, new Uint8Array([9, 8]));
        expect(Array.from(fs.readFileSync(pathname))).to.eql([9, 8]);
        // Windows doesn't have these permission bits.
        if (process.platform !== "win32") {
            expect(fs.statSync(pathname).mode & 0o777).to.equal(0o640);
        }
        expect(fs.readdirSync(dir)).to.eql(["old.bin"]);
    });

    it("leaves no temporary file and keeps the target when the rename fails", () => {
        // A directory can't be replaced by a file.
        const pathname = path.join(dir, "target");
        fs.mkdirSync(pathname);
        fs.writeFileSync(path.join(pathname, "inside"), "x");
        expect(() => writeFileAtomically(pathname, new Uint8Array([1]))).to.throw();
        expect(fs.readdirSync(dir)).to.eql(["target"]);
        expect(fs.readFileSync(path.join(pathname, "inside"), "utf8")).to.equal("x");
    });

    it("fails without leaving anything when the directory doesn't exist", () => {
        const pathname = path.join(dir, "missing", "file.bin");
        expect(() => writeFileAtomically(pathname, new Uint8Array([1]))).to.throw();
        expect(fs.readdirSync(dir)).to.eql([]);
    });
});

describe("wrapText", () => {
    it("leaves short text alone", () => {
        expect(wrapText("hello there", 20, 2)).to.eql(["hello there"]);
    });

    it("breaks at spaces and indents the continuation lines", () => {
        expect(wrapText("one two three four", 10, 2)).to.eql(["one two", "  three", "  four"]);
    });

    it("breaks after hyphens unless told not to", () => {
        expect(wrapText("a well-known-name here", 12, 0)).to.eql(["a well-", "known-name", "here"]);
        expect(wrapText("a well-known-name here", 12, 0, false)).to.eql(["a", "well-known-n", "ame here"]);
        expect(wrapText("see /a/very/long/path/name here", 12, 2, false, false))
            .to.eql(["see", "  /a/very/long/path/name", "  here"]);
        expect(wrapText("/a/very/long/path/name", 12, 2, false, false)).to.eql(["/a/very/long/path/name"]);
    });
});

describe("wrapMessage", () => {
    it("wraps each line at its own width, keeping its indent for the lines it wraps into", () => {
        const message = "The DOSes are some of these, as listed below:\n" +
            "  trsdos-1.3  TRSDOS 1.3, which is for the Model III and no other model";
        expect(wrapMessage(message, 40)).to.eql(
            "The DOSes are some of these, as listed\n" +
            "below:\n" +
            "  trsdos-1.3  TRSDOS 1.3, which is for\n" +
            "              the Model III and no other\n" +
            "              model");
    });

    it("keeps the indent of a plain indented line", () => {
        expect(wrapMessage("  one two three four five", 14)).to.eql("  one two\n  three four\n  five");
    });

    it("leaves lines that fit, and blank lines", () => {
        expect(wrapMessage("short\n\nalso short", 40)).to.eql("short\n\nalso short");
    });

    it("leaves the rows of a table alone, however wide", () => {
        const table = "  mm-ext-80-ds-system  Extended 80T DS system   2  80  10 × 512  790K";
        expect(wrapMessage("Choices:\n" + table, 40)).to.eql("Choices:\n" + table);
    });

    it("wraps by the terminal's width by default, 80 when it's not a terminal", () => {
        const long = "word ".repeat(30).trim();
        for (const line of wrapMessage(long).split("\n")) {
            expect(line.length).to.be.at.most(80);
        }
    });
});

describe("exit codes", () => {
    it("exits with the code of the error's kind, and 1 for others", () => {
        expect(toolErrorExitCode(new ToolError("x"))).to.equal(1);
        expect(toolErrorExitCode(new ToolError("x", ToolErrorKind.NOT_FOUND))).to.equal(3);
        expect(toolErrorExitCode(new ToolError("x", ToolErrorKind.READ_ONLY))).to.equal(4);
        expect(toolErrorExitCode(new ToolError("x", ToolErrorKind.WRITE_PROTECTED))).to.equal(5);
        expect(toolErrorExitCode(new ToolError("x", ToolErrorKind.DAMAGED))).to.equal(6);
        expect(toolErrorExitCode(new ToolError("x", ToolErrorKind.DISK_FULL))).to.equal(7);
    });

    it("combines failures to their common code, or 1", () => {
        expect(combineExitCodes([ToolExitCode.NOT_FOUND, ToolExitCode.NOT_FOUND])).to.equal(3);
        expect(combineExitCodes([ToolExitCode.NOT_FOUND, ToolExitCode.DISK_FULL])).to.equal(1);
    });

    it("calls a host file that isn't there not found", () => {
        let thrown: unknown;
        try {
            fs.readFileSync(path.join(os.tmpdir(), "trs80-tool-no-such-file-" + process.pid));
        } catch (e) {
            thrown = e;
        }
        const error = hostFileError("Can't open it", thrown);
        expect(error.kind).to.equal(ToolErrorKind.NOT_FOUND);
        expect(error.message).to.match(/^Can't open it: ENOENT/);
        expect(hostFileError("Can't open it", new Error("other")).kind).to.equal(ToolErrorKind.GENERAL);
    });
});
