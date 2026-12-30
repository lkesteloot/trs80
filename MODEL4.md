# Model 4 support

What it would take to run the Model 4 fully, the way it was sold: its own
operating systems (TRSDOS 6, LS-DOS 6.3, DOSPLUS IV, CP/M), not only the
Model III software it's compatible with. The hard disk has been done since, for
every model. Other hardware add-ons (hi-res graphics, HyperMEM and other memory expansions, the XLR8er, Orchestra boards)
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

The original Model 4 runs, on the `model-4` branch (checked out at
`~/mine/trs80/model-4`), not merged into master and not pushed. TRSDOS 6,
LS-DOS 6.3, Montezuma CP/M 2.2, and CP/M Plus boot, and Model III software
runs in Model III mode. The memory maps, 128 KB banking, the 80×24, 64×16,
40×24, and 32×16 screens, inverse video, the CRTC start address, the 2 and
4 MHz speeds with their 30 and 60 Hz timers, the speaker, and the Model 4's
keys all work, in the web apps, trs80-tool's `run`, and the MCP server. A
Model 4 program (a TRSDOS 6 `/CMD`) runs by booting LS-DOS 6.3.1 with it on a
disk in drive 1. Of the 358 Model 4 disks in the regression suite, every one
with a trs80gp boot screen to compare with boots to the same screen, or
differs for a known reason.

Left before merging: a hand test in my-trs-80 and the other web apps, and a
game or two from the TRSLink disks, which needs someone at the keyboard.

## Known gaps

- **High-loading Model 4 programs.** `isModel4CmdProgram()` takes a `/CMD` for
  a Model 4 program only if it loads below `0x3C00`. TRSLink issue 46's
  `JINGLE/CMD` and `HALLS/CMD` load at `0xED00`, so a run link to one stops
  at `Cass?`; from an LS-DOS disk they play fine.
- **Model 4 `/BAS` files.** TRSDOS 6's `BASIC/CMD` is a different interpreter
  from Level II, and we believe it tokenizes differently, so
  `decodeBasicProgram()` probably can't read its files. `runBasicProgram()`,
  `loadBasicProgram()`, and `getBasicProgramFromMemory()` use the Level II
  ROM's pointers, so they only work in Model III mode. Check with a disk from
  the suite.
- **Hidden RAM.** `getMemory()`, and so the debugger views and the MCP
  `read_memory` and `search_memory` tools, show the CPU's current view;
  nothing reads RAM that the current map or bank hides.
- **The cursor in `run`** follows TRSDOS 6's `*DO` device, through the DCB at
  `0x0210`, where TRSDOS 6.2 and LS-DOS 6.3 put it (PG doesn't say). With a
  filter on `*DO`, another DOS, or memory map 1, there's no cursor.
- **The 4P's letters may be one line down.** The Model 4 draws letters from
  the top of the cell (the Model III's glyphs, 8 rows, in 12-line cells in
  64×16 and 10-line ones in 80×24), so an inverse letter touches the top of
  its block. trs80gp draws every Model 4 variant that way, the 4P included
  (seen in its display with `PRINT CHR$(16);"TTTTTT"` under TRSDOS 6, and in
  its source). HW85 says otherwise for the 4P: a 74LS283 adder subtracts one
  from the CRTC's row address for text, not graphics, unless a jumper
  (E14-E15 to E15-E16) turns it off (PDF pages 89 and 135). On the gate-array
  Model 4 the same adder is off unless jumper JP11 is moved to JP12 (PDF page
  39), and the original Model 4's section doesn't mention one. xtrs's CG7 is
  the shifted look: the Model III's glyphs one row lower. When the 4P comes,
  check a photo of a real one before choosing.
- **80×24 graphics blocks.** The cell is 10 scan lines, and both we and
  trs80gp draw the 2×3 blocks as 4, 4, and 2 lines, cutting off the bottom;
  check against a photo.
- **CP/M Plus dates.** Radio Shack's CP/M Plus BIOS 01.00.00 reads back some
  dates wrong: 06/30/83 is right, but 01/15/84 comes back as 01/16/84 and
  12/02/86 as 03/21/86. Probably the BIOS's; not checked on real hardware.
- **Keys.** Right Shift (row 7, bit 1) is unmapped, since the browser can't
  tell the two Shifts apart by `event.key`. trs80gp maps Ctrl to Shift-Down
  Arrow on the Model III (LDOS's control key there) and CapsLock to Shift-0;
  we could do the same.
- **The IDE** assumes 64×16 at `0x3C00` (`ScreenEditor.ts`) and doesn't run
  Model 4 programs.
- **Power-on RAM.** trs80gp fills Model 4 RAM with a pattern that depends on
  address bit 0; ours is all zeros, which matters only to software that
  depends on it.

## Can wait

### Wait states

Timing only; only cycle-exact software would notice.

- **Opcode wait states on the original board.** trs80gp's `-m4a` (2 wait
  states per instruction), `-m4b` (1), and `-m4c` (none) model board
  revisions that stretch the opcode fetch (and on the first revision the
  refresh cycle too) in fast mode. On the original board, PAL U3 stretches the
  4 MHz clock during M1 cycles (HW85 page 7), while the gate array divides the
  20.2752 MHz crystal by 5 for a clean clock (page 24); Wikipedia puts the
  original's effective speed at about 3.5 MHz. The 2 MHz mode isn't
  stretched. We add none, which matches the gate array and `-m4c`.
- **Video wait states.** When the CPU touches video RAM during active
  display, the hardware holds it in WAIT so the screen doesn't show "hash"
  (HW85 page 7); port `0xEC` bit 5 enables this. The original board holds the
  CPU only during the visible part of the display (page 7), while the gate
  array makes every video RAM access wait until it lines up with the CRTC's
  clock (page 31).
- trs80gp latches the CRTC start address once per frame, at the top of the
  visible area; we apply it immediately.

### Floppy controller

**Chips**: FD1793 on the original Model 4 (on a separate board; HW83
covers two board revisions) and on the 4P (with an FDC 9216 data
separator); WD1773 on the gate-array Model 4, 4D and gate-array 4P (HW85
page 152). The 1773 claims full software compatibility with the 1793 (HW85
page 261); its ready line doubles as the precompensation enable, and its
step rates and settle time are its own. Wikipedia says it tolerates a larger
gap between the index hole and the first sector, which matters for copy
protection at most. A `FdcChip.WD1773` that behaves like the 1791 is likely
enough.

The motor-on one-shot lasts about 3 seconds (HW85 page 50);
`MOTOR_TIME_AFTER_SELECT` is 2.

### RS-232

A TR1865 UART with a BR1943 baud-rate generator at `0xE8`-`0xEB` (HW85
pages 9, 84): optional on the single-drive Model 4, standard on the others.
Today every read returns `0xFF`. TRSDOS 6 doesn't need it to boot, but it
loads `COM/DVR` on request, and its interrupts share `0xE0` (bits 4-6). A
"no carrier, nothing received" stub is enough unless we want serial I/O.

Also skipped: the 50 Hz export machines.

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
| CP/M Plus (Radio Shack 01.00.00) | `ira/bad-disks/CP-M Plus ...[Disk 2 of 5].dmk` (banked BIOS, 128 KB), `...[Unbanked BIOS].dmk` (64 KB) |

There are also many Model 4 data disks (the TRSLink magazine issues and other
TRSDOS 6.2 and LS-DOS 6.3 disks in `peter/`, blank disks in
`simple/trs80gp/formatted/` and `telanoc/model4/`, Montezuma CP/M data disks
in `mloewen/` and `ira/`). The floppy decoders handle all of these operating
systems.

Not in the suite, and worth finding: the 4P's `MODELA/III` ROM image file,
and the 4D's DeskMate disks.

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
   revisions by wait states (see "Wait states").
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
An emulator can see only these differences: the opcode wait states, how video
RAM access waits for the CRTC, and the WD1773 (all under "Can wait"), the
built-in sound, and possibly the ROM ("ROM revisions").

Decided: the 4P and 4D become `ModelType.MODEL4P` and `MODEL4D`, five models
in all, as trs80gp has. The gate array isn't a choice: software can only tell
it apart by timing, and our timing already matches it. `ModelType` is
serialized (my-trs-80's database stores it as a number), so append the values.
Screenshots store the model as a string, so they'd write "4P" and "4D", which
`modelTypeFromString()` would need to accept.

## After the Model 4

1. **The 4P**, as `ModelType.MODEL4P`: the boot ROM and port `0x9C` (below),
   the `MODELA/III` path, no cassette, two drives, and its character
   generator.
   - No cassette: reading port `0xFF` gives 0 in bit 7 (HW85 page 83).
     Instead, port `0xFF` bit 0 drives the speaker while port `0xEC` bit 1
     (cassette motor) is off (HW85 pages 83-84).
   - Only drive selects 0 and 1 (HW85 page 83).
   - Save port `0x9C` in `Trs80State`.
   - RetroStore's only Model 4 kind is `MODEL_4P`, so its tab would offer
     these programs on the 4P.
2. **The 4D**, as `ModelType.MODEL4D`: its character generator, and the later
   ROM if it differs in ways that matter. Its double-sided 40-track drives are
   just drives; test with `LD4-631.DSK` and the double-sided DOSPLUS IV disk.
3. **The original board's wait states**, for timing accuracy.

Both need a model in `SettingsPanel.ts`, my-trs-80's `FileInfoTab.ts` and
`RetroStoreTab.ts`, and the MCP `boot` tool, and their own bezels (the 4P,
and the green-screen gate-array machines). trs80gp uses a different character
generator for the 4P and 4D (and offers the other as an alternate on each),
so expect some glyphs, probably in `0x00`-`0x1F` and `0xC0`-`0xFF`, to
differ; we need a dump of that character ROM. The 4P's table of how the
alternate character set combines with bit 7 is on HW85 page 87.

### The 4P's boot ROM (port 0x9C)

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

### ROM revisions

trs80gp offers two 14 KB Model 4 ROMs: the usual one (ours) and a later one it
calls "international", the default for its gate-array model. We'd need a dump
of the later one, and to compare the two before deciding whether the
gate-array and 4D configs need it.

## Testing

Tests can't use the regression suite's disk images (they're private). For
each step, add a Vitest check that doesn't need a disk, and boot the suite's
system disks by hand or through the MCP server. A "boots to its prompt" mode
in `regress.ts` would catch regressions across all of them.
