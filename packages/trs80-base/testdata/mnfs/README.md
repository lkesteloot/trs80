# MNFS test images

MNFS is the native file system of MyDOS/80, a TRS-80 Model III and 4 operating system by Jim McCusker. These
are the test images and expectations of his MNFS developer package, which we use to test `Mnfs.ts` in trs80-base.

- Source: https://github.com/jmccusker/mnfs, package version 0.9.0, git commit 673e8781453a8bc613c4437dcaf13f9150de85f1.
- `fixtures/<group>/<name>.dmk.gz` are the package's `fixtures/<group>/<name>.dmk`, gzipped and otherwise
  unchanged.
- `expectations/<group>/<name>.json.gz` are the package's `expectations/<group>/<name>.json`, gzipped and
  otherwise unchanged. They say what each image holds.
- `sources/<name>.gz` are the package's `sources/<name>`, gzipped and otherwise unchanged: the files that
  the operations copy onto the images (`/FD0/SRC/` in the commands).
- `operations.json.gz` is the package's `operations.json`, gzipped and otherwise unchanged: the 17
  operations, with the images before and after each, and the blocks that MyDOS/80 wrote.
- `LICENSE` is the package's license (MIT, Copyright (c) 2026 Jim McCusker), which covers these files.

To regenerate them, from the repo root:

    npx tsx packages/trs80-base/tools/ImportMnfsPackage.ts <path to a clone of the package>
