# Model 4 support

What it would take to run the Model 4 fully, the way it was sold: its own
operating systems (TRSDOS 6, LS-DOS 6.3, DOSPLUS IV, CP/M), not only the
Model III software it's compatible with. Hardware add-ons (hi-res graphics,
hard disk, HyperMEM and other memory expansions, the XLR8er, Orchestra boards)
are out of scope.

Sources, cited by PDF page (not printed page), all in the user's Books folder:

- **HW85**: *Model 4 and 4P Technical Reference Manual - Hardware (1985)*,
  `TRS-80/`. Covers the original Model 4, the gate-array Model 4, the 4P and
  the gate-array 4P.
- **HW83**: *Model 4 Technical Reference Manual (1983)*, `TRS-80/`. The
  original Model 4 only; its Part 2 is TRSDOS 6.
- **SW85**: *Model 4 and 4P Technical Reference Manual - Software (1985)*,
  `TRS-80/disk/TRSDOS/`.
- **PG**: *The Programmer's Guide to TRSDOS Version 6 (1984)*,
  `TRS-80/disk/TRSDOS/`.

Statements marked "trs80gp" describe what that emulator does; treat them as
strong evidence but not proof. Facts from the web are marked as such.

## Where we are

`ModelType.MODEL4` boots TRSDOS 6 and LS-DOS 6 to their prompts, in 80×24:

- The ROM is the standard (original, non-gate-array) Model 4 ROM, 14 KB,
  CRC32 `1a92d54d`. It differs from the Model III ROM mostly in
  `0x30FD`-`0x3145`, `0x338E`-`0x34F1` and `0x3739`-`0x37E8`; among other
  things it programs the CRTC at boot (an `OUT (C),B` / `OUT (0x89),A` loop
  near `0x340C`).
- The CPU runs at 2 or 4 MHz, by port `0xEC` bit 6, starting at 2 MHz after
  a reset, and the timer at 30 or 60 Hz to match (sections 5 and 6).
- Port `0x84` is decoded: the four memory maps, 80×24, inverse video, and the
  video page. The banking bits (4-6) are read but ignored. See section 1.
- A Model 4 gets 64 KB by default (`getDefaultRamSize()`); `RAM_64_KB` and
  `RAM_128_KB` exist, but nothing banks the second 64 KB.
- Video RAM is 2 KB, and the CRTC ports `0x88`-`0x8B` are decoded: the start
  address (R12 and R13) moves what's displayed, and the other registers are
  stored but ignored. The web canvas, trs80-tool's `run`, and the MCP `screen`
  tool show 80×24; the MCP `screenshot` and recording tools don't yet.
- Port `0x90` (sound) isn't decoded; writes only log "unknown port".
- The keyboard has no CTRL, CAPS, F1, F2 or F3.

Tested with trs80-tool's `run` and the MCP server:

- **Model III mode works.** `telanoc/model3/m3_ld53_ss_dd_40_system.hfe`
  (LDOS 5.3.1) boots to `LDOS Ready` (2026-10-13).
- **Model 4 mode works.** `simple/trsdos-6.2-ssdd-crc-weird-version.dmk`
  (TRSDOS 6.2.0) boots to `TRSDOS Ready`, and `simple/ls-dos-6.3-ssdd.dmk`
  (LS-DOS 6.3) to its date prompt (2026-11-29). LS-DOS's boot sector loads at
  `0x4300` and immediately does `OUT (0x84),0x86` (map 2, 80 columns, video
  page 1), then clears `0xF800`-`0xFF7F` and loads the rest of the loader from
  `0x0200`, so RAM must stay at the same addresses across the switch. `run`
  puts the terminal's cursor where the DOS's is (section 13).
- **Speed switching works.** LS-DOS 6.3.1 (`simple/ls-dos-6.3.1-ssdd.jv3`)
  switches to fast as it boots, `SYSTEM (SLOW)` and `SYSTEM (FAST)` change
  the speed, and `TIME` advances 122 seconds over 122 emulated seconds in
  both. LDOS 5.3.1 boots and takes typing at 2 MHz (2026-12-02, with a
  script that drives the emulator from source).
- **In the browser too.** A new LS-DOS 6.3.1 system disk from the disk app
  (`/disk`) boots in its emulator panel, in 80×24 (2026-12-01).
- Not tried yet: DOSPLUS IV, which also writes `0x86`, and Montezuma CP/M
  2.32, which writes `0x82`, `0x03` and `0x02` (maps 2 and 3).

The work is on the `model-4` branch (checked out at `~/mine/trs80/model-4`),
not merged into master and not pushed. As of 2026-12-02 it builds, all tests
pass, and my-trs-80, the IDE, and the cassette and disk apps load; it's
waiting for a hand test there before merging. The plan below says what's
left before it ships.

## What's left to ship the Model 4

"Ship" means offering the original Model 4 (not the 4P or 4D) in my-trs-80's
settings and in trs80-tool, with Model 4 and Model III software both running
the way they would on the real machine. As of 2026-12-02, in order. Each item
has a plan: the work, where it goes, the decisions it needs, and how to check
it. Files are in `packages/trs80-emulator/src/` unless they say otherwise.

**Must have:**

1. **CPU speed** (section 5). **Done** (2026-12-02). Port `0xEC` bit 6
   switches between 2 and 4 MHz, and a reset returns to 2 MHz. Time is
   counted in fast-clock units, as trs80gp does: `clockHz` stays 4.05504 MHz,
   and in slow mode `Z80.tStateMultiplier` is 2, so each t-state counts as
   two clocks (`Trs80.updateCpuSpeed()`). `Model4Speed.spec.ts` tests it.
   Left: try a Model III cassette game on a Model 4 in my-trs-80.

2. **Timer rate** (section 6). **Done** (2026-12-02), with the speed: 30 Hz
   in slow mode and 60 Hz in fast mode.

3. **Running programs on a Model 4** (section 13). **Done** (2026-12-02).

   - **Model III programs on a Model 4** run as on a Model III:
     `positionCursor()` no longer throws, since after a reset the Model 4 is
     in map 0 with the cursor pointer at `0x4020`, which is at the same place
     in RAM in every map.
   - **Model 4 `/CMD` programs** run from a booted LS-DOS 6.3.1, started by
     the DOS's own AUTO command. `isModel4CmdProgram()` (in `Trs80.ts`) tells
     them apart by a load block below `0x3C00`, where a Model III has its
     ROM. On a Model 4, `runCmdProgram()` calls the app's `AutoRunDiskMaker`
     (`setAutoRunDiskMaker()`), mounts the two disks it makes in drives 0 and
     1, and resets. The emulator doesn't depend on trs80-disk; trs80-tool's
     `run` and MCP `load_program`, and my-trs-80, pass
     `makeAutoRunDisks()` (trs80-disk's `AutoRunDisks.ts`). It copies the
     system disk template with its AUTO command set to `NAME/CMD:1`, and adds
     the program to a blank LS-DOS data disk, since the system disk has only
     1.5K free. my-trs-80 fetches the template (`DiskTemplates.ts`) only when
     it's about to run a Model 4 program, and RetroStore's Run button now
     switches to the app's model first.
   - Why AUTO works: TRSDOS 6 and LS-DOS keep the AUTO command in the system
     information sector (cylinder 0, sector 2, `0x20`-`0x6F`, up to 74
     characters; PG PDF page 145; `FLOPPY_FORMATS.md`, "The GAT's name, date
     and AUTO command"), and SYS0 runs it at the end of the boot, as if
     typed. The same sector's `0xC2` and `0xC3` turn off the date and time
     prompts (`0xFF` = don't ask), and both Model 4 templates have them off.
     The DOS's date stays unset. The AUTO command names the extension and
     drive, since a bare `DIR` runs the DOS's library command even if the
     disk has a `DIR/CMD`.
   - Tested: `AutoRun.spec.ts` in trs80-tool boots a tiny program that
     prints with `@DSPLY` and exits with `@EXIT`; it prints at 1.4 emulated
     seconds and leaves `LS-DOS Ready`. In my-trs-80, the same program and a
     Model III one both run from a `#!url=` link on a Model 4. Left: a real
     Model 4 program from RetroStore (their only Model 4 kind is `MODEL_4P`).
   - Not needed to ship: running Model 4 `/BAS` files (TRSDOS 6 Basic's
     format, which we probably can't decode yet; section 13).
   - When this ships, the `load_program` description change goes in
     `trs80-tool/site/index.html`'s "mcp" section and change log (item 10).

4. **Keyboard extras** (section 4). CTRL, CAPS, F1, F2, and F3 in row 7, and
   the browser's Control key mapped to CTRL. TRSDOS 6 and its programs use
   them.

   Plan:

   - `Keyboard.ts`: add right Shift (row 7, bit 1), CTRL (bit 2), CAPS (bit 3),
     F1, F2, and F3 (bits 4-6) to `keyMap`, as `"Control"`, `"CapsLock"`,
     `"F1"`, `"F2"`, and `"F3"`, the browser's `event.key` names. The keyboard
     already knows the model (`setModelType()`); only press these on the
     Model 4, since the Model III's ROM never reads them. Stop
     `keyEvent()` from ignoring `"Control"` on the Model 4.
   - Right Shift has no `event.key` of its own (both Shifts are `"Shift"`).
     Leave it unmapped unless a program needs it; the 4P's boot ROM uses it,
     which isn't in scope.
   - `trs80-emulator-web/src/WebKeyboard.ts`: `keyDownEvent()` returns early
     on `event.ctrlKey` so that browser shortcuts work. **Decide** how to let
     Control through on a Model 4: always on a Mac (where the shortcuts use
     Command), and on Windows and Linux either always (losing Ctrl-C, Ctrl-V,
     Ctrl-T, Ctrl-W, and Ctrl-R while the emulator has focus) or never, with a
     different key standing in for CTRL. Suggested: let Control through when
     the emulator has focus on every platform, since TRSDOS 6 needs it, and
     keep Command (and Ctrl-Shift, which `CanvasScreen.ts` already uses for
     its own shortcuts) for the browser.

     Our own Ctrl shortcuts that this would take (checked 2026-12-02):
     - my-trs-80: Ctrl-L toggles the library from anywhere (`PanelManager.ts`).
       Ctrl-Backspace (pop a panel) and Ctrl-Enter (save in a file's info
       tab) only act while the library is open, when the emulator doesn't
       take keys, so they're unaffected.
     - The canvas: Ctrl-Shift with a key or the mouse is demo mode
       (`CanvasScreen.ts`), unaffected if Ctrl-Shift stays the browser's.
     - The IDE: its menu shortcuts are written `Cmd-…` and become Ctrl on
       Windows and Linux (`Menubar.ts`): Ctrl-O, S, Z, Y, F, D, A, [, ], B, /,
       and R. The IDE doesn't run Model 4 programs (see "Can wait"), but its
       machine can be set to a Model 4.
     - The disk app: its emulator panel stops every key from reaching the
       page behind it (`EmulatorPanel.ts`), so Ctrl-Z (undo) and the
       commander's shortcuts are already out of the way.

     trs80gp on Windows maps Ctrl straight to the Model 4's CTRL key. None of
     its menu accelerators use plain Ctrl: they're Alt (Alt-F5 reset,
     Alt-Enter full screen, Alt-0 to 9 macros), Ctrl-Alt (Ctrl-Alt-C and V
     copy and paste, Ctrl-Alt-R run, Ctrl-Alt-L load, Ctrl-Alt-F5 warm
     restart), Shift-Insert, or Ctrl-Insert. On the Model III it turns Ctrl
     into Shift-Down Arrow, the Model III's control key by LDOS's convention,
     and CapsLock into Shift-0. We could do the same on the Model III.

     **Decide:** suggested, on a Model 4 with the emulator taking keys, Ctrl
     with a letter goes to the machine on every platform, Ctrl-L included,
     and Ctrl-Shift stays ours. my-trs-80 keeps the library on Ctrl-L for the
     other models and also offers it on a key that doesn't collide (Ctrl-Alt-L,
     as trs80gp's load, or the library button). The IDE keeps its Ctrl menu
     shortcuts on Windows and Linux, since it doesn't run Model 4 software.
   - CapsLock in a browser: a Mac sends `keydown` when the light turns on and
     `keyup` when it turns off, rather than one per press. Turn every
     CapsLock event into a short press and release, so that each press of the
     key toggles the DOS's caps lock once.
   - The MCP `key` tool calls `keyEvent()`, so once `"Control"` is in the
     map, a control character is `key Control pressed`, then `type` the
     letter, then `key Control released`. Mention this in the `key` tool's
     description; no new tool is needed.
   - Check: a test in `Keyboard.spec.ts` that each new key sets the right bit
     in row 7 on a Model 4 and nothing on a Model III. In LS-DOS 6.3.1, F1 and
     F2 should do what SW85 pages 211-212 say, CAPS should toggle case, and
     Ctrl-letter should produce the control code (a `KEY` echo program, or
     Basic's `INKEY$`).

5. **Sound** (section 8). Port `0x90` to the `SoundPlayer`. Model 4 Basic's
   `SOUND` and many games use it.

   Plan: in `Trs80.ts`'s port write switch, add `case 0x90` to `0x93` for the
   Model 4 only (the Model III has nothing there), and call
   `this.soundPlayer.setAudioValue(v, v, this.tStateCount, this.clockHz)`
   with `v` 1 or -1 from bit 0, as `putCassetteByte()` does for the cassette
   output. The speaker and the cassette output then mix by whichever wrote
   last, which matches having one audio stream; if a program uses both at
   once, keep the last value of each and sum them. The bit is output only,
   so `save()`/`restore()` don't need it. Check: in TRSDOS 6 Basic, `SOUND
   1,10` beeps in my-trs-80. There's no audio in trs80-tool, so a unit test
   with a recording `SoundPlayer` checks that the writes reach it.

6. **128 KB** (sections 1 and 2). Today it allocates memory that nothing can
   reach.

   Plan: implement the banking; it's small. In `setModel4Config()` the three
   bits are already decoded. Turn them into one number, a bank offset: with
   bit 5 set and 128 KB of RAM, addresses in the half chosen by bit 6 (1 =
   `0x0000`-`0x7FFF`, 0 = `0x8000`-`0xFFFF`) go to the second 64 KB, at its
   lower or upper 32 KB by bit 4. Store the half and the offset in fields, and
   apply them in `getRamIndex()`, which every RAM access already goes
   through, so the hot path gains one comparison. The memory map's ROM,
   keyboard, and video still take precedence over the banked RAM, as they're
   checked before `getRamIndex()`; check trs80gp for the one unclear case,
   bit 6 set in map 0 or 1, where the ROM and video overlap the lower half.
   `model4Config` and the full RAM are already saved. Check: a unit test in
   `Model4Memory.spec.ts` that writes through each bank and reads it back
   through the others, and that 64 KB ignores the bits. Then in LS-DOS 6.3.1
   on 128 KB, `MEMORY` should list banks 1 and 2 as free, and installing the
   `MEMDISK` driver as a drive (`SYSTEM (DRIVE=4,DRIVER="MEMDISK")`) should
   give a working RAM disk.

   The alternative is to remove 128 kB from `getRamSizes()` for now, which is
   a one-line change, but then saved configs with 128 KB move to 64 KB.
   (Lawrence does not want to remove the 128 kB option, some software we
   want to run might need it.)

7. **A test pass on real disks.** Boot each Model 4 system disk in the suite
   (the table below), then `DIR`, run Basic and a few programs, format a
   disk, and switch speeds. Also check Model III software on a Model 4 (LDOS
   5.3.1, a cassette game), and that the Model I and III haven't changed.

   Plan: `~/mine/trs80-floppy-regress/boot.ts` already boots disks through
   trs80-tool's MCP server and saves the screen each settles on in
   `boot-screens/`, but sends Model 4 disks to trs80gp, since our emulator
   couldn't boot them when it was written. Add a `--model4 ours` option (or
   make it the default once this ships) that boots them through the MCP
   server like the others, with `model: 4`, and compare the screens with the
   ones trs80gp produced. The settle check works as is, since the MCP
   `screen` tool returns 80×24. For the rest of the pass, write a checklist
   in this file and go through it once by hand in my-trs-80, recording what
   works: the disks above with `DIR`, `FREE`, `BASIC` and `PRINT 2+2`,
   `FORMAT` of a blank disk in drive 1, `BACKUP`, `SYSTEM (SLOW)`/`(FAST)`,
   and a game or two from the TRSLink disks. The Model I and III are covered
   by the existing tests and the boot screens they already have, which
   should come out unchanged.

   (Lawrence notes: Can we run our CP/M disks?)

**Should have:**

8. **MCP screenshots and recordings in 80×24** (section 3): `HeadlessScreen`
   in `mcp.ts` only draws 64×16.

   Plan: `frameChars()` returns undefined in 80×24, and `renderFrame()`
   hard-codes 64×16 and 512×384 frames (`SCREEN_WIDTH`, `GRID_WIDTH`,
   `FRAME_WIDTH`, and friends). Draw what the canvas draws instead:
   `computeScreenGeometry()` in `trs80-emulator-web/src/CanvasScreen.ts`
   gives the raster (640×480 on the Model 4) and the character size for each
   mode, and it has nothing web-specific, so move it to `trs80-emulator`
   (next to `getScreenModeDimensions()`) and use it in both places. Then
   `renderFrame()` takes the geometry and draws each character's font rows
   (doubled, 24 or 20 dots tall) and columns (stretched to 10 dots in the
   Model 4's 64×16), centered in the raster. A recording keeps one frame
   size, so fix it at `record_start` from the model's raster, and draw every
   mode into it, as the canvas does. Check: `screenshot` of LS-DOS's prompt
   and of the ROM's `Cass?`, compared with the canvas by eye, and a short
   recording that switches modes.

9. **40×24 and 32×16** (section 3): decoded but never looked at.

   Plan: the canvas's shader handles expanded characters generically (every
   other memory location, each glyph doubled), so 40×24 likely works there.
   The text readers don't: `asString()`, the MCP `screen` tool's `lines()`,
   the terminal screen (`TtyScreen`), and the screenshots all read every
   character, so in either expanded mode they show the odd columns too. That
   bug is as old as 32×16 on the Model I and III. Fix it once in
   `getDisplayedChars()`'s callers by having the screen report its displayed
   width (half in expanded mode) and pick the even columns. Check: in Model
   4 Basic, `PRINT CHR$(23)` switches to 40×24 (SW85 page 202 lists the
   display codes); compare the canvas with trs80gp's, and check the MCP
   `screen` text. A unit test can cover the readers.

10. **Docs:** say what the Model 4 does. Plan: in `trs80-tool/src/mcp.ts`, the
    server's instructions (the control key from item 4; the 4 MHz t-states
    from item 1 are done) and the `boot` tool's description; in
    `trs80-tool/site/index.html`, the "mcp" section if tools changed, and a
    change log entry made with `/changelog` (which also bumps the version);
    in `docs/` (the Pages site linked from the IDE's Help menu) and the
    README, wherever they list the models. Check: read them through once
    after items 1-9.

**Can wait:**

- The bezel: the Model 4's case differs from the Model III's.
- Video and opcode wait states (sections 3 and 5): timing only.
- RS-232 (section 12), and the 3-second motor timeout (section 7).
- The IDE's screen editor stays 64×16; the IDE doesn't run Model 4 programs.

## Model 4 disks in the regression suite

`~/mine/trs80-floppy-regress` has plenty. Bootable system disks (they have
`SYS0/SYS`, or a CP/M system track):

| OS | Disks |
|---|---|
| TRSDOS 6.0.0 | `willus/td60000b.dmk` |
| TRSDOS 6.1.1 | `peter/Cobol v1.06.00C ... [Set 4].dmk`, `[Set 5].dmk` (system disks with COBOL) |
| TRSDOS 6.2.0 | `simple/trsdos-6.2-ssdd-crc-weird-version.dmk`; `ira/bad-crc/High Resolution ...` (two, with CRC errors) |
| TRSDOS 6.2.1 | `simple/trs80gp/TRS621.DSK` (trs80gp's built-in disk) |
| LS-DOS 6.3.0 | `simple/ls-dos-6.3-ssdd.dmk`, `ldos603l.dmk`, `ldos630l.dmk`, `ldos63h.dmk`, `ldos63j.dmk` |
| LS-DOS 6.3 | `willus/dwfontu8.dmk` (80 cylinders) |
| LS-DOS 6.3.1 | `simple/ls-dos-6.3.1-ssdd.jv3`, `simple/trs80gp/LD4-631.DSK` (double-sided), `telanoc/model4/m4_ld63_ss_dd_40_system.hfe` |
| DOSPLUS IV | `simple/DOSPLSIV.dmk`, `simple/DOSPLUS4.dmk`, `willus/dp4bare.dmk`, `willus/dp4v185a.dmk`, `telanoc/model4/m4_dp4a_ss_dd_40_system1.hfe`, `..._system2.hfe`, `m4_dp4a_ds_dd_80_system.hfe` (80 cylinders, double-sided) |
| Montezuma Micro CP/M 2.2 | `ira/Montezuma-1.42/...` (60K, BIOS 1.42), `ira/Montezuma-2.32/...` (64K, BIOS 2.32) |

There are also many Model 4 data disks (the TRSLink magazine issues and other
TRSDOS 6.2 and LS-DOS 6.3 disks in `peter/`, blank disks in
`simple/trs80gp/formatted/` and `telanoc/model4/`, Montezuma CP/M data disks
in `mloewen/` and `ira/`). The floppy decoders already handle all of these
operating systems; the work is in the emulator.

Not in the suite, and worth finding: CP/M Plus (CP/M 3) for the Model 4, which
banks the lower 32 KB; the 4P's `MODELA/III` ROM image file; the 4D's DeskMate
disks; and anything that hits the edge cases below (inverse video, 40×24,
hardware scrolling, the sound port).

`l2-631a.dmk` (LS-DOS 6.3.1, 77 cylinders) and `m2-lsdos-blank.dmk` are for
the Model II, and the Holmes VID80 CP/M disk and NEWDOS/86 are Model III
software, so none of them count.

## The models

All are Z80A machines that run Model III software in "Model III mode" and
their own software in "Model 4 mode". The modes are only a choice of memory
map (port `0x84`), made by software.

| Model | Catalog | Date | Notes |
|---|---|---|---|
| Model 4 | 26-1067 (16K, cassette only), 26-1068 (64K, one drive), 26-1069 (64K, two drives, RS-232) | April 1983 | PAL logic. 14 KB ROM with BASIC. Separate floppy controller board (FD1793) and RS-232 board. White screen, arrow keys split on both sides of the keyboard. |
| Gate-array Model 4 | 26-1069A | late 1984 | Gate arrays; the floppy controller (WD1773) and RS-232 are on the main board. Green screen, clustered arrow keys, no opcode wait states. Probably the later ROM revision (see below). |
| Model 4P | 26-1080 | September 1983 | Luggable, 9" screen, two internal single-sided drives, FD1793 with an FDC 9216 data separator. **No BASIC ROM**: a 4 KB boot ROM that loads a Model III ROM image from disk (`MODELA/III`) when needed. No cassette. Only two drive selects. Internal modem slot (26-1084). Discontinued by early 1985 (web). |
| Gate-array 4P | 26-1080A | later | As the 4P, with WD1773. |
| Model 4D | 26-1070 | late 1985 | Gate-array desktop with two double-sided 40-track drives (360 KB each, web), 64 KB (128 KB kit 26-1122), green screen, backspace key, bundled DeskMate ("D" for DeskMate, per trs-80.org). Shipped with TRSDOS 6.2.1, later LS-DOS 6.3. Sold until about 1990. |
| Student Station | 26-1059 | ~1984 | Diskless node for Radio Shack's classroom networks (web), with its own ROM. Out of scope without the network hardware. |

There was also a Model III to Model 4 upgrade kit ($799, web), which turns a
Model III into an original Model 4.

Sources: HW85 pages 7, 24, 59 and the chip table on page 152; Wikipedia's
"TRS-80 Model 4"; trs-80.org's Model 4 and 4D pages; trs80gp's model options
(`-m4a`, `-m4b`, `-m4c`, `-m4ga`, `-m4p`, `-m4d`, `-m4ss`).

For our purposes these collapse into three machines, plus variants:

1. **Model 4** (original): the baseline. trs80gp distinguishes three board
   revisions by wait states (below).
2. **Gate-array Model 4 and 4D**: WD1773, no opcode wait states, maybe the
   later ROM, different character generator (4D). The 4D's double-sided drives
   are just drives.
3. **Model 4P** (and its gate-array version): boot ROM instead of BASIC ROM,
   port `0x9C`, no cassette, two drives, different character generator.

The gate-array Model 4 is the original design built from fewer chips: three
custom gate arrays (timing, address, video), plus one in the floppy circuit,
replace the TTL logic and the MMI PALs (HW85 page 152). The port map, the
memory maps, the video modes, the keyboard, the interrupts and the drive select
latch are all the same, so software can't tell the two apart except by timing.
An emulator can see only these differences: the opcode wait states (section 5),
how video RAM access waits for the CRTC (section 3), the WD1773 (section 7),
the built-in sound (section 8), and possibly the ROM (section 11).

Decided: the 4P and 4D become `ModelType.MODEL4P` and `MODEL4D`, five models
in all, as trs80gp has. The gate array isn't a choice: software can only tell
it apart by timing, and our timing already matches it. `ModelType` is
serialized (my-trs-80's database stores it as a number), so append the values.
Screenshots store the model as a string, so they'd write "4P" and "4D", which
`modelTypeFromString()` would need to accept.

## Checklist

Roughly in the order they'll be needed. **[boot]** marks what TRSDOS 6 and
LS-DOS need to reach their prompt.

### 1. Memory map (port 0x84, OPREG) [boot]

Write-only. Bits (HW85 page 10; 4P version page 86):

| Bit | Name | Meaning |
|---|---|---|
| 0-1 | SEL0, SEL1 | Memory map 0-3 |
| 2 | 80/64 | 1 = 80×24 (or 40×24 with port `0xEC` bit 2), 0 = 64×16 (or 32×16) |
| 3 | INVERSE | 1 = bit 7 of a character means inverse video, not graphics |
| 4 | SRCPAGE | Which 32 KB half of the second 64 KB to map in (0 = lower, 1 = upper) |
| 5 | ENPAGE | Enable the bank mapping |
| 6 | DESPAGE | Where it goes: 1 = replaces `0x0000`-`0x7FFF`, 0 = replaces `0x8000`-`0xFFFF`. HW83 calls it "fix upper memory". |
| 7 | PAGE | Which 1 KB of the 2 KB video RAM the CPU sees at `0x3C00` |

The four maps (HW85 pages 10-11, and Table 2-1 on page 31):

| Map | `0000-37FF` | `3800-3BFF` | `3C00-3FFF` | `4000-F3FF` | `F400-F7FF` | `F800-FFFF` |
|---|---|---|---|---|---|---|
| 0, Model III | ROM (except printer status at `37E8`-`37E9`) | keyboard | video (1 KB page) | RAM | RAM | RAM |
| 1 | RAM | keyboard | video (1 KB page) | RAM | RAM | RAM |
| 2 | RAM | RAM | RAM | RAM | keyboard | video (all 2 KB) |
| 3 | RAM | RAM | RAM | RAM | RAM | RAM |

- Reset selects map 0. A 16 KB machine only has map 0.
- The RAM under the ROM in map 1 is the same physical RAM that maps 2 and 3
  show there.
- The printer status at `0x37E8` is only in map 0 (trs80gp; HW85 page 10 says
  the decode is "in Model III mode").
- In map 2, trs80gp shows the 2 KB of video RAM split by the PAGE bit: with
  PAGE = 0, the 1 KB that map 0 shows as page 1 is at `0xF800` and page 0 is
  at `0xFC00`; PAGE = 1 swaps them. That's the reverse of what you'd guess,
  but we do the same, and LS-DOS 6.3 and TRSDOS 6.2, which boot with
  PAGE = 1, display correctly.
- Writes to the keyboard range do nothing.
- Banking (bits 4-6) only matters with 128 KB; with 64 KB, ignore it. On the
  original Model 4 a 128 KB upgrade needed an extra PAL (HW85 page 10;
  Wikipedia says the gate array doesn't). In map 2 the banked upper half
  covers `0x8000`-`0xF3FF`, with the keyboard and video still on top
  (trs80gp).
- TRSDOS 6 names the upper 32 KB of the first 64 KB "bank 0" and the two
  halves of the second 64 KB "banks 1 and 2", always swapped into
  `0x8000`-`0xFFFF` through the `@BANK` SVC (SW85 page 38). CP/M (Montezuma's
  and CP/M 3) bank differently, so test both kinds.
- TRSDOS 6 keeps images of port `0xEC` and port `0x84` in its flag table at
  `IY+12` (MODOUT) and `IY+14` (OPREG$) (SW85 page 85; PG). The boot sector
  also stores it at `0x0078`.

**Done**, except banking. `readMemory()` and `writeMemory()` switch on the
map (`MemoryMap`, from `getMemoryMap()`). ROM, RAM, and video RAM are separate:
the ROM is in the config, video RAM is the screen's (`Trs80Screen`, 2 KB), and
`getRamIndex()` places a CPU address in the RAM array. With 48 KB or less the
array starts at `0x4000`; with more it starts at `0x0000`, so a 64 KB machine
has RAM under the ROM. An address stays at the same place in RAM in every map,
which LS-DOS needs (`Model4Memory.spec.ts`). `getVideoIndex()` places a CPU
address in video RAM for a given map, and trs80-tool's cursor tracking uses
it. `getMemory()`, and so the debugger views and the MCP `read_memory` and
`search_memory` tools, show the CPU's current view; nothing yet reads physical
RAM that the current map hides.

### 2. RAM size [boot]

The Model 4 came with 16 KB (diskless, 4116 chips), 64 KB, or 128 KB (HW85
page 11). Model 4 mode needs 64 KB. **Done**: `getRamSizes()` lists the sizes
each model allows, which are the ones it was sold with (Model I 4, 16, 32, and
48 KB; Model III 16, 32, and 48 KB; Model 4 64 and 128 KB, leaving out the
diskless 16 KB machine), and `Config.isValid()` enforces them.
`getDefaultRamSize()` gives a Model 4 64 KB and the others 48 KB, and
`ConfigBuilder.withModelType()` moves the RAM to that default when the old
size doesn't fit the new model, so a program that switches the model (as
my-trs-80 does when it runs a Model 4 program) never gets a 48 KB Model 4.
`Config.deserialize()` does the same for configs saved in the browser before
this rule. Compiled Basic needs at least 48 KB, so it runs on a 64 KB Model 4
in the Model III memory map, which shows the CPU the same RAM. Left to do:

- With 128 KB the upper 64 KB is allocated but unreachable, until banking.
- trs80gp fills Model 4 RAM at power-on with a pattern that depends on
  address bit 0; ours is all zeros, which is fine unless software depends on
  it.

### 3. Video [boot]

- **Video RAM is 2 KB**, not 1 KB (HW85 page 11). In 64×16, the CPU sees one
  1 KB page at `0x3C00` chosen by port `0x84` bit 7.
- **The CRTC is an MC6835** (a mask-programmed 6845) at ports `0x88`-`0x8B`:
  even ports (`0x88`, `0x8A`) select a register, odd ports (`0x89`, `0x8B`)
  write it (HW85 pages 9, 86). The 64×16 and 80×24 timings are built in and
  selected by port `0x84` bit 2. Software only uses the start address (R12,
  R13), for hardware scrolling and to choose which 1 KB page is displayed in
  64×16 (HW85 page 11). The display page and the CPU's page (port `0x84` bit
  7) are independent. The start address wraps within the 2 KB. Both the Model
  4 ROM and the 4P boot ROM program the CRTC, so it must at least accept the
  writes. **Done**, and 2 KB video RAM too: the start address (R12/R13) is
  decoded on ports `0x88`-`0x8B` for the Model 4 only (the Model I and III
  ignore them). The canvas, the text readers (`asString()`, the MCP `screen`
  tool, the terminal screen), the screenshots, and `save()`/`restore()` all go
  through it, and `Model4Video.spec.ts` tests it. R0-R11, R14, and R15 are
  stored but have no effect, which matches the hardware: the MC6835 is
  mask-programmed with the timings.
  - LS-DOS 6.3.1's boot code writes all 16 registers: R0-R11 to 80×24 timing
    values (which the mask-programmed chip ignores), and R12-R15 to 0 (web).
  - The only software we know that uses the start address is a tip on the
    trs-80.com Model 4 Tips & Tricks page: in Model III mode, `OUT 136,12 :
    OUT 137,4` shows page 2 in 64×16, and `OUT 137,0` shows page 1 (web).
  - trs80gp latches the start address once per frame, at the top of the
    visible area. We apply it immediately, which only cycle-exact software
    could tell apart.
- **Four text modes**: 64×16, 32×16, 80×24, 40×24, from port `0x84` bit 2 and
  port `0xEC` bit 2 (HW85 page 59). The 80×24 mode uses a different dot clock
  (12.672 MHz instead of 10.1376 MHz) and character cells 10 scan lines tall
  instead of 12 (trs80gp). In 80×24, trs80gp draws the 2×3 graphics blocks as
  4, 4 and 2 scan lines, cutting off the bottom; check against a photo.
  **80×24 is done** (`ScreenMode.TEXT_80_BY_24`), and the canvas keeps the
  same size in every mode. Expanded characters (port `0xEC` bit 2) are decoded
  in both modes, but 40×24 hasn't been checked.
- **Inverse video** (port `0x84` bit 3): characters `0x80`-`0xFF` show
  `0x00`-`0x7F` inverted instead of graphics. TRSDOS 6's display codes
  `0x10` and `0x11` control it (SW85 page 202). **Done.**
- **Alternate character set** (port `0xEC` bit 3) works as on the Model III,
  which we already do. The 4P's table of how it combines with bit 7 is on
  HW85 page 87.
- **Character generator**: the original Model 4 uses the Model III's. trs80gp
  uses a different one for the 4P and 4D (and offers the other as an
  alternate on each), so expect some glyphs, probably in `0x00`-`0x1F` and
  `0xC0`-`0xFF`, to differ. We need a dump of the 4P/4D character ROM. In
  Model 4 mode, `0x00`-`0x1F` are special characters shown with a `0x00` prefix
  (SW85 page 202).
- **Screen interface**: **mostly done.** `Trs80Screen.writeChar(index, value)`
  takes an index into the 2 KB video RAM, and the screen hears about mode
  changes (columns and rows, expanded, alternate, inverse, start address).
  `getDisplayedChars()` returns what's on the screen in display order, and
  the readers below go through it.
  - Done: the canvas (`CanvasScreen.ts`),
    trs80-tool's `run` (`TtyScreen` redraws when the mode changes), the MCP
    `screen` tool, `asString()` and so `screenShows()`, and screenshots.
    Screenshots are a JSON object with the model, the modes that aren't at
    their defaults, and the displayed characters, so they don't record the
    start address; the old `0:` format is still read.
  - Left: the MCP `screenshot` and recording tools draw only 64×16
    (`HeadlessScreen` in `mcp.ts`, with fixed 512×384 frames).
    The IDE's `ScreenEditor.ts` assumes 64×16 at `0x3C00`.
- **Video wait states**: when the CPU touches video RAM during active display,
  the hardware holds it in WAIT so the screen doesn't show "hash" (HW85
  page 7). Port `0xEC` bit 5 enables this. It only affects timing. The two
  desktop boards do it differently: the original holds the CPU only during the
  visible part of the display (HW85 page 7), while the gate array makes every
  video RAM access wait until it lines up with the CRTC's clock (HW85
  page 31). Only a cycle-exact emulator would notice.
- **Video timing**: 264 lines per frame and 60 Hz, with 256 fast-mode clocks
  per line in both modes (trs80gp). 50 Hz export machines exist; skip them.

### 4. Keyboard [boot]

- In map 2 the keyboard is at `0xF400`-`0xF7FF` instead of
  `0x3800`-`0x3BFF`. **Done**, in the memory map: `Keyboard.readKeyboard()`
  takes the offset into the range.
- The Model 4 has 70 keys. Row 7 (address bit 7, `0x3880`) holds, from bit 0:
  left Shift, right Shift, CTRL, CAPS, F1, F2, F3 (this matches trs80gp, and
  the 4P boot ROM's key codes `0x82`-`0x88` on HW85 page 73 are in the same
  order). Add these to `keyMap`; today the browser's Control key is ignored.
  The numeric keypad shares the main keys' matrix positions.
- TRSDOS 6's keyboard driver maps keys to codes (SW85 pages 211-212), including
  CAPS lock, and CTRL with letters. `simulateKeyboardText()` and the MCP `type`
  tool will want a way to send control characters.
- The keyboard's hold times are in clocks, which on the Model 4 are 4 MHz
  clocks in either speed, so keys are held half as long in emulated time as
  on the Model III. LS-DOS 6.3.1 (both speeds) and LDOS 5.3.1 (2 MHz) take
  typed text fine.
- The gate-array Model 4 and 4D move the arrow keys into a cluster, and the 4D
  adds a backspace key. That's layout only (the soft keyboard and bezel), not
  the matrix, as far as we know.

### 5. CPU speed (port 0xEC bit 6) [boot]

- The Model 4 runs at 2.02752 MHz (slow) or 4.05504 MHz (fast), both from a
  20.2752 MHz crystal (HW85 page 7). Port `0xEC` bit 6 picks, and port `0xFF`
  bit 6 reads it back (HW85 pages 10, 83-84).
- The ROM never sets bit 6, so the machine boots and runs Model III software
  at 2 MHz unless the software switches. TRSDOS 6 runs fast by default and
  has `SYSTEM (SLOW)` and `SYSTEM (FAST)` (SW85 page 191).
- **Done.** `clockHz` is assumed constant all over: `EventScheduler` times,
  the FDC's delays and the disk's rotation, cassette sampling, sound
  (`setAudioValue(..., clockHz)`), the timer period, `scheduleNextTick()`, and
  the MCP tools' "seconds". So, as in trs80gp, time is counted in fast-clock
  units, and in slow mode the CPU is charged two per t-state
  (`Z80.tStateMultiplier`, set by `Trs80.updateCpuSpeed()`): `tStateCount`
  stays a steady clock and only the CPU's rate changes. On a Model 4 the
  t-state counts that the MCP tools and the debugger show are 4 MHz clocks,
  so in slow mode an instruction counts twice its book timing; the MCP
  server's instructions say so. A reset sets port `0xEC`'s image back to its
  power-on value, but not the screen's expanded and alternate character
  modes, which the ROM sets as it boots.
- **Wait states on the original boards**: trs80gp's options `-m4a` (2 wait
  states per instruction), `-m4b` (1) and `-m4c` (none) model board revisions
  that stretch the opcode fetch (and on the first revision the refresh cycle
  too) in fast mode. Wikipedia says the original Model 4's effective speed is
  about 3.5 MHz and the gate array runs a true 4 MHz. HW85 agrees: on the
  original board, PAL U3 stretches the 4 MHz clock during M1 cycles (page 7),
  while the gate array divides the 20.2752 MHz crystal by 5 for a clean clock
  with a 50% duty cycle (page 24). The 2 MHz mode isn't stretched on either
  board. We add no wait states, so our timing matches the gate array. This
  matters for timing loops, music and demos, not for booting.

### 6. Real-time clock interrupt [boot]

The RTC interrupt comes from vertical sync: 30 Hz in slow mode, 60 Hz in fast
mode (HW85 page 13). In trs80gp it fires once per frame in fast mode, every
other frame in slow mode. **Done**, in `updateCpuSpeed()` with the speed. The rest of the interrupt hardware (`0xE0` mask and status, `0xE4`
NMI, reading `0xEC` to acknowledge) is the Model III's (HW85 pages 20-21).

### 7. Floppy controller [boot]

- Same ports and drive select latch as the Model III: `0xF0`-`0xF3` for the
  controller, `0xF4` for drive select (bits 0-3 drive, 4 side, 5 precomp,
  6 wait, 7 MFM), NMI on INTRQ and motor timeout through `0xE4` (HW85
  pages 21, 50-51). We already do this.
- **Chips**: FD1793 on the original Model 4 (on a separate board; HW83
  covers two board revisions) and on the 4P (with an FDC 9216 data
  separator); WD1773 on the gate-array Model 4, 4D and gate-array 4P (HW85
  page 152). The 1773 claims full software compatibility with the 1793 (HW85
  page 261); its ready line doubles as the precompensation enable, and its
  step rates and settle time are its own. Wikipedia says it tolerates a larger
  gap between the index hole and the first sector, which matters for copy
  protection at most. A `FdcChip.WD1773` that behaves like the 1791 is likely
  enough.
- The motor-on one-shot lasts about 3 seconds (HW85 page 50);
  `MOTOR_TIME_AFTER_SELECT` is 2.
- The 4P only has drive selects 0 and 1 (HW85 page 83).
- The 4D has double-sided 40-track drives. TRSDOS 6 and LS-DOS handle
  double-sided disks, so nothing special, but use `LD4-631.DSK` and the
  double-sided DOSPLUS IV disk to test them.
- HW85 page 20 names bit 6 of the NMI mask "ENDRQ" (DRQ generates an NMI),
  while page 51 (gate array) and the Model III say motor timeout. We do the
  latter, as does trs80gp.

### 8. Sound (port 0x90)

One bit: an `OUT` to `0x90`-`0x93` latches bit 0, which drives a piezo
speaker (HW85 page 14). It was an option on the original Model 4 (standard on
the disk models) and built in later. TRSDOS 6 BASIC's `SOUND` and many games
use it (HW85 page 85 for the 4P). Feed it to `SoundPlayer` like the cassette
output. On the 4P, which has no cassette, port `0xFF` bit 0 also drives the
speaker while port `0xEC` bit 1 (cassette motor) is off (HW85 pages 83-84).

### 9. Cassette

The desktop Model 4 has the Model III's cassette circuits (500 and 1500 baud,
HW85 page 13), which we have. The 4P has none: reading port `0xFF` gives 0 in
bit 7 (HW85 page 83). The 4D has no cassette-only configuration (web), but we
don't know that it lacks the port.

### 10. Model 4P boot ROM (port 0x9C)

- 4 KB boot ROM, mapped at `0x0000`-`0x0FFF` at reset. Port `0x9C` bit 0
  maps it in (1) or out (0), and only in maps 0 and 1; maps 2 and 3 hide it
  (HW85 pages 62, 71). Page 62 says to map it out by writing `0x9C` with bit
  0 *set*, but page 71's restart example writes 1 to map it *in*, and
  trs80gp agrees with page 71.
- In map 0, `0x0000`-`0x37FF` is RAM that's read-only (it holds the Model III
  ROM image); map 1 makes it writable. Writes while the boot ROM is mapped
  in go to the RAM underneath (trs80gp).
- The boot ROM checks the boot sector to decide whether to load the Model III
  ROM image from the file `MODELx/III` on drive 0: a sector that isn't 256
  bytes, or that contains `CD xx 00` (a call into the low ROM area), means
  Model III. It jumps to `0x4300` for Model 4 software, or `0x3015` in the ROM
  image for Model III software. F1/F2/F3 force hard disk, floppy, or Model III
  mode; right Shift boots from RS-232; `P` and `N` change how the ROM image is
  handled (HW85 pages 65-70). It leaves info at `0x4055`-`0x405C` (boot type,
  sector size, function key, disk type) and has RST vectors through `0x4000`
  in RAM (HW85 pages 72-73).
- The 4P has no BASIC, so `runBasicProgram()`, `load_basic` and `boot`'s
  prompt answering don't apply unless a ROM image is loaded.
- We'd need a dump of the boot ROM to bundle.

### 11. ROM revisions

trs80gp offers two 14 KB Model 4 ROMs: the usual one (ours) and a later one it
calls "international", the default for its gate-array model. We'd need a dump
of the later one, and to compare the two before deciding whether the
gate-array and 4D configs need it.

### 12. RS-232

A TR1865 UART with a BR1943 baud-rate generator at `0xE8`-`0xEB` (HW85
pages 9, 84): optional on the single-drive Model 4, standard on the others.
Today every read returns `0xFF`. TRSDOS 6 doesn't need it to boot, but it
loads `COM/DVR` on request, and its interrupts share `0xE0` (bits 4-6). A
"no carrier, nothing received" stub is enough unless we want serial I/O.

### 13. Running programs and files

- `runCmdProgram()` resets and writes the CMD into memory under the ROM. Model
  4 programs load at `0x3000` or above and call the DOS through `RST 28H`
  SVCs (SW85 page 199), so they can't run without a booted DOS. Item 3 of
  "What's left" runs them from a system disk whose AUTO command starts them.
- `runBasicProgram()`, `loadBasicProgram()` and `getBasicProgramFromMemory()`
  use the Level II ROM's pointers (`0x40A4`, `0x40F9`); they only work in
  Model III mode. TRSDOS 6's `BASIC/CMD` is a different interpreter, and we
  believe it tokenizes programs differently from Level II, so
  `decodeBasicProgram()` probably can't read Model 4 `/BAS` files. Check with
  a disk from the suite.
- trs80-tool's `run` puts the terminal's cursor on the emulated one
  (`cursor.ts`). In map 0 it reads the ROM's pointer at `0x4020`, as on the
  Model III. In maps 2 and 3 it follows TRSDOS 6's `*DO` device: the DCB at
  `0x0210` points to the `$DO` driver, whose data holds the cursor address
  (PG pages 13, 14, and 25). PG doesn't say where the DCBs are; `0x0210` is
  where TRSDOS 6.2 and LS-DOS 6.3 put `*DO`, after `*KI` at `0x0208`. With a
  filter on `*DO`, another DOS, or map 1, there's no cursor. PG asks programs
  to use the `@VDCTL` SVC instead, which we can't call from outside.
- `xray.ts` and other ModelType switches in trs80-tool and the web apps need
  checking once the variants exist; with `assertNever()` the compiler will
  find most of them.

### 14. User interface

- The settings panel's RAM row shows only the selected model's sizes, and a
  row that changes because of a click elsewhere (the RAM, or the character
  generator) briefly rings its new choice. **Done.**
- Config: the 4P and 4D as models, in `SettingsPanel.ts`,
  my-trs-80's `FileInfoTab.ts` and `RetroStoreTab.ts` (RetroStore's only Model
  4 kind is `MODEL_4P`), and the MCP `boot` tool. Add them only once they
  behave differently from the Model 4.
- Bezel: the 4P and the green-screen gate-array and 4D look different.
- The MCP server's instructions and the tool site's "mcp" section and change
  log (`site/index.html`) need updating as tools change.

### 15. Saving state

`Trs80State` has the RAM at whatever size it is, so 64 and 128 KB are saved,
and the port `0xEC` image. The screen's saved state has the 2 KB video RAM,
the modes, and the CRTC address and registers. It has the port `0x84` value
too (`model4Config`), for the memory map and video page. Add `0x9C`, the CPU
speed, and the sound bit as those arrive. Nothing serializes a `Trs80State`
today (the IDE keeps one in memory), so new fields need no compatibility code.

## After the Model 4

Once the Model 4 ships (see "What's left to ship the Model 4"):

1. The 4P: boot ROM, port `0x9C`, the `MODELA/III` path, no cassette, two
   drives, its character generator. It becomes `ModelType.MODEL4P`.
2. The 4D: its character generator, and the later ROM if it differs in ways
   that matter. It becomes `ModelType.MODEL4D`.
3. The original board's wait states, for timing accuracy.

Tests can't use the regression suite's disk images (they're private). For
each step, add a Vitest check that doesn't need a disk (port `0x84` mapping,
banking, speed switching, the RTC rate, the screen modes), and boot the
suite's system disks by hand or through the MCP server. A "boots to its
prompt" mode in `regress.ts` would catch regressions across all of them.
