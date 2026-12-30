# TRS-80

This monorepo is a set of TRS-80-related libraries, tools, and web apps written
in TypeScript. The subprojects are:

* [z80-base](packages/z80-base): Utility functions and data structures for dealing with Z80 code.
* [z80-inst](packages/z80-inst): Database of Z80 instructions, their parameters, and other metadata.
* [z80-emulator](packages/z80-emulator): Z80 emulator.
* [z80-test](packages/z80-test): Tests for Z80 emulators. Any Z80 emulator can be plugged in here, in case you want to test your own emulator.
* [z80-disasm](packages/z80-disasm): Z80 disassembler.
* [z80-asm](packages/z80-asm): Z80 assembler.
* [z80-logger](packages/z80-logger): Logging functions for the other Z80 and TRS-80 libraries and tools.
* [trs80-asm](packages/trs80-asm): Small library to help z80-asm and trs80-base work together.
* [trs80-base](packages/trs80-base): Classes for reading and writing a variety of TRS-80 file formats.
* [trs80-disk](packages/trs80-disk): Opening, changing, undoing and saving disk images, as trs80-tool's `disk` command does, in Node or a browser.
* [trs80-emulator](packages/trs80-emulator): TRS-80 hardware emulator. Can emulate a Model I, Model III, and Model 4, read-only cassette, floppy disk, and hard disk.
* [trs80-emulator-web](packages/trs80-emulator-web): Classes for embedding the emulator in a web page.
* [trs80-cassette](packages/trs80-cassette): Library for reading and writing cassette WAV files. Does a good job with cassettes that have been partially damaged and can't be read by other converter tools.
* [trs80-cassette-player](packages/trs80-cassette-player): Tiny library for letting the TRS-80 emulator mount WAV and CAS files.
* [trs80-site](packages/trs80-site): The list of apps on www.my-trs-80.com and the app switcher that each of them shows.
* [trs80-landing-webapp](packages/trs80-landing-webapp): The landing page of www.my-trs-80.com, which links to the other apps.
* [trs80-cassette-webapp](packages/trs80-cassette-webapp): Web utility for reading cassette WAV files and converting them to CAS files.
* [trs80-disk-webapp](packages/trs80-disk-webapp): Web apps for working on TRS-80 disk images: the Disk workbench and Disk Commander.
* [my-trs-80](packages/my-trs-80): Web app for hosting a virtual TRS-80 and its library of cassettes and floppy disks.
* [trs80-tool](packages/trs80-tool): Command-line tool for manipulating TRS-80 files.
* [trs80-ide](packages/trs80-ide): Web app for developing assembly language TRS-80 programs.
* [forth](apps/forth): Interpreter for the Forth programming language.
* [wolf](apps/wolf): A demo inspired by Wolfenstein 3D.

# Build

This has been tested with `node` version 24 and `npm` version 11. You can
get the latest version from [the node.js website](https://nodejs.org/).

To install dependencies (do this once per clone or pull):

```sh
npm ci
```

To build everything (this also type-checks all packages):

```sh
npm run build
```

To only type-check:

```sh
npm run typecheck
```

To run the tests:

```sh
npm test
```

If you're getting build errors, try getting a fresh clone, or clean
up your local installations with:

```sh
rm -rf node_modules packages/*/node_modules
npm ci
npm run clean
```

# License

Copyright &copy; Lawrence Kesteloot, [MIT license](LICENSE).

The photos of the computers in [trs80-emulator-web](packages/trs80-emulator-web/src/bezels) are from
[GPC](https://github.com/FastDogJo/GPC), copyright &copy; Joe Costolnick,
[MIT license](https://github.com/FastDogJo/GPC/blob/main/LICENSE).

The icons in [trs80-emulator-web](packages/trs80-emulator-web/src/LucideIcons.ts) are from
[Lucide](https://lucide.dev), copyright &copy; Lucide Icons and Contributors,
[ISC license](https://github.com/lucide-icons/lucide/blob/main/LICENSE). Some are derived from
[Feather](https://github.com/feathericons/feather), copyright &copy; Cole Bemis, MIT license.

