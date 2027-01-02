# TRS-80 floppy formats: verified notes

Findings from researching the specs and measuring them against the disks in
`~/mine/trs80-floppy-regress`. Everything here was checked against real disks or
quoted documentation; guesses are labeled as such.

## Sources

- Tim Mann's [disk image spec](https://www.tim-mann.org/trs80/dskspec.html) covers JV1 and JV3, not DMK.
- David Keil's emulator documentation covers DMK. Both of its mirrors were down
  when this was written; a copy is at `~/Downloads/dmk.html`.
- [Tim Mann's FAQ](https://www.tim-mann.org/trs80faq.html) for hardware and density questions.
- IMD is described in the documentation of Dave Dunfield's
  [ImageDisk](http://dunfield.classiccmp.org/img/index.htm); MAME's
  `src/lib/formats/imd_dsk.cpp` is a second reference.
- **The DOS manuals** are in `~/Dropbox/Personal/Books/TRS-80/disk/`, each with a
  searchable `.txt` sidecar; `~/Dropbox/Personal/Books/CLAUDE.md` explains how to
  search them, and warns that the OCR of old scans garbles hex. Page numbers below
  are PDF pages. The ones that describe on-disk structures:
  - *NEWDOS-80 Version 2.0 Manual* (`NEWDOS/`): lumps, PDRIVE and the directory
    (chapter 5, pages 96-101), and conversion from version 1 and compatibility
    with TRSDOS 2.3 and 1.3 (chapter 12, pages 187-195). Also
    [online](https://www.trs-80.com/sub-reference-newdos80-manual-2.htm).
  - *TRS-80 Hacker's Handbook for NEWDOS-80* (`NEWDOS/`): the PDRIVE parameter
    table (page 73), the directory, GAT and HIT sectors (74-76), and an appendix
    explaining lumps and PDRIVE (from 138). Printed page numbers run 8 behind.
  - *LDOS 5.1 User's Manual (retyped text)* (`LDOS/`), "Tech Info - Directory
    Records", pages 209-219: directory entries, the GAT, the HIT, and the
    granule table for every LDOS media type.
  - *The Programmer's Guide to TRSDOS Version 6* (`TRSDOS/`), chapter 5 (pages
    45-57): the GAT, HIT and directory entries for TRSDOS 6 and LS-DOS, in more
    detail than any other source. Chapter 4.2 (pages 30-35) is the Drive Control
    Table, and 8.10 (page 145) the boot track and system information sector. The
    *Model 4 and 4P Technical Reference Manual - Software* says the same more
    briefly (pages 3-4, 18-19).
  - *TRSDOS 2.3 Decoded and Other Mysteries* (`TRSDOS/`): Model I TRSDOS 2.3's
    directory structures (pages 24-27) and its boot sector, disassembled (210-213).
  - *TRS-80 Disk & Other Mysteries* (1979, `disk/`): directory dumps of TRSDOS
    2.2, NEWDOS 2.1 and VTOS 3.0, but the OCR is nearly unreadable.
  - *Model III TRSDOS Commented* (Soft Sector Marketing, 1982, `TRSDOS/`), Rick
    Papo's commented disassembly of TRSDOS 1.3B, is the only source on 1.3's
    structures: the boot sector's backup count, the directory entry, the HIT
    and its system overlay table, and the GAT (pages 8-10), then the whole DOS,
    bookmarked by overlay. What it says agrees with what we'd measured, except
    as noted below. (The *TRSDOS 1.3 Reference Guide* is commands only.)
  - *Mod III ROM Commented* (`TRS-80/`) has the Model III boot code, at 3455H.
  - *Machine Language Disk I-O & Other Mysteries* (1982, `disk/`) is about driving
    the floppy controller. For decoding it adds the 16-bit password hash, as
    the source of a password finder (pages 116-118, checked on the scan), the
    fact that TRSDOS and VTOS store their SYS0 boot messages negated (page 93),
    and the Model I and III track formats (pages 18-28, 96-97).
- Ira Goldklang's [Identifying a TRS-80 DOS from a Formatted
  Disk](https://www.trs-80.com/sub-reference-dos-identification.htm) (November 2026)
  gives, for each DOS's FORMAT, the boot sector's opening bytes and what it writes to the
  directory, worked out from fresh blanks made under about 70 DOS builds. See "Boot
  sector code by DOS" below for what held up on our disks.
- **Model II manuals** are in `~/Dropbox/Personal/Books/TRS-80/Model II/`, copied
  from Pete's Model II archive (`~/others/model2archive`, github.com/pski/model2archive):
  the *Model II Disk Operating System Reference Manual* (TRSDOS 2.0), the *Model II
  TRSDOS 1.1 Manual*, two editions of the *TRSDOS-II Reference Manual*, *DOSPLUS II
  and EDAS for the Model II*, and the Pickles & Trout, Lifeboat, Aton and Digital
  Research CP/M manuals. None gives the byte layout of a directory except DOSPLUS
  II's; what's below about Model II TRSDOS and TRSDOS-II was measured.
- **CP/M**: the Model I/III/4 CP/Ms have no manuals in the library. The directory entry and disk
  parameter block are as in Digital Research's *CP/M 2.2 Alteration Guide* and
  the cpmtools package. Montezuma Micro's parameters come from `PROBE.TXT` on
  each of mloewen's disks, a dump that the PROBE utility made of the DPB.
  Lifeboat's were measured on telanoc's system disk. Holmes Engineering's come
  from a `PROBE.TXT` that mloewen put next to the disk image.

## Which DOSes share a layout

**The TRSDOS 2.3 family** is nearly everything: TRSDOS 2.0-2.3, NEWDOS 2.1
(Clifford Ide's patches of TRSDOS 2.1), VTOS (Randy Cook, who also wrote Model I
TRSDOS), LDOS 5.x and its descendants TRSDOS 6 and LS-DOS 6.3, DOSPLUS, and
MULTIDOS. They use 32-byte directory entries with a GAT in the directory
cylinder's first sector and a HIT in its second. Tim Mann: LDOS formats are
"upward compatible from Model I TRSDOS, and identical to Model 4 TRSDOS".
Expect small undocumented differences between them.

**TRSDOS 1.3 (Model III)** is the incompatible one: 48-byte entries, five per
sector (measured: filenames at offsets 5, 53, 101, 149, 197), 16 directory
sectors, 3-sector granules, 6 granules per track, and "(c) 1980 Tandy" as filler
in the spare 16 bytes of each directory sector. Its sectors are numbered from 1.
On the directory cylinder (17), sector 1 is the GAT, sector 2 the HIT, and
sectors 3-18 the entries. An entry, from *Model III TRSDOS Commented* (page 8):

    0x00  bit 6 system, bit 5 limited backup, bit 4 in use, bit 3 invisible,
          bits 2-0 access level; an entry whose byte 0 is zero is free
    0x01  month
    0x02  year
    0x03  EOF byte offset in the last sector
    0x04  logical record length (0 = 256)
    0x05  name (8), then extension (3)
    0x10  update password hash, then access password hash
    0x14  EOF sector, 16 bits
    0x16  thirteen extents: cylinder, then granule (bits 7-5) and count (bits 4-0)

**Limited backup.** A file with bit 5 set can be backed up only as many times
as boot sector byte 0x22 says. BACKUP decrements the count, and when it reaches
zero deletes every such file; 0xFF means unlimited. In 1.3's boot sector the
byte follows the loader's `JP (HL)`, and it's 0xFF on 52 of the 97 1.3-layout
disks. TRSDOS 1.1's loader is one byte longer, so its 0x22 is that `JP (HL)`
(0xE9, on nine disks) and it has no count there; Ira says 1.1 keeps it in the
word at 0xFC-0xFD instead (unverified here: no 1.1 disk in the collection has
a file with the bit). 1.2's usually holds 0x00; and other publishers' disks
have their own boot code. Four disks have files with the bit: `SPELLING` on
Spelling Demons, whose count is 0xFF (so nothing is limited); VC/CMD on `TRSDOS
v1.2 ... [Set 3][Something is Wrong Here]` (count 2); three files on `Monty
Plays Monopoly ... [Set 5]` and BLANK1 on `Abacux X` (count 0, so the next
BACKUP drops them). See "Copy protection signs".

**NEWDOS/80** keeps the 2.3-family structures but allocates in *lumps*; see below.
MultiDOS uses either allocation depending on the disk, and several other sources
use NEWDOS/80-style lumps too, which is why the lump model treats all of these as one
layout with different parameters.

**Tandy's Model II lineage** — Model III TRSDOS 1.x, Model I TRSDOS 2.7DD/2.8,
and Model II TRSDOS — are related to each other and can't read each other's
disks. CP/M is a separate decoder (see "CP/M" below), and game disks with no
file system are out of scope.

**TRSDOS 2.7DD** (Model I, 1982) came with Radio Shack's Double-Density Disk Kit
(26-1143) and was its only double-density Model I TRSDOS; 2.8 replaced it later
in 1982, fixing a bug in single-drive copies from single to double density. It
wasn't a revision of 2.3 but a new system that, like Model III TRSDOS, came
partly from Model II TRSDOS, and it can't read double-density Model III disks
(trs-80.org, "Model I TRSDOS Versions" and "The Radio Shack Double-Density
Disk Kit"). Its disks are a hybrid, measured on two (`quentin/TRSDOS
v2.7DD ...`, and `simple/trsdos-2.7-ssmd.dmk`, of which
`difficult/TRSDOS27-Percom-Double-Dos.DSK` is a byte-identical copy despite its
name). From the 1.3 side: data tracks number their 18 sectors from 1; granules
are 3 sectors, six per track, so a lump is a cylinder; the GAT is in sector 1
of the directory cylinder (17) and its unused high bits are clear (bytes 0x3F);
the HIT lists entries in directory order (E2 F0 3C E8 for the first four); the
directory holds no BOOT/SYS or DIR/SYS (only a few files flagged system, such as
ULC and BASIC/CMD); and the disk says "TRSDOS version 2.7DD Thu May 20, 1982"
and "TANDY CORP.", the way 1.3 says "TRSDOS version 1.3". From the 2.3 side:
32-byte directory entries with the name at offset 5, and extents with the
cylinder byte first (`04 21`). Cylinder 0 is single density, sectors 0-9, with a
boot sector starting `FE`. The NEWDOS/80 Version 2.0 Manual
(ZAP 078, PDF page 235) reads these disks with `SPT=18`, `GPL=6`, `DDSL=17` and
interface flag M ("TRSDOS Model I 2.3B or higher, or Model III"), and says the
directory counts cylinder 0 from its first sector as though it were double
density, so BOOT owns the whole cylinder though only 10 sectors exist; NEWDOS/80
can read and copy these disks but not format them.

Decoded as `TrsdosVersion.V2_7`, from 23 disks in `ira/lk-341-set-1` (the
`TRSDOS v2.7DD ...`, `TRSDOS v2.7SD ...`, `TRSDOS v2.8DD ...`, `Author I ...` and
`Auk's Computer Filing System ...` images) plus the three above. What we measured
beyond the list above:

- The HIT is dense, the same as 1.3's: `hitIndex = sectorIndex *
  dirEntriesPerSector + entryIndex`. Every HIT byte equals its entry's name hash
  on all four disks checked entry by entry. It occupies the first 128 bytes of
  the sector (16 entry sectors of 8); the system file table starts at 0xD0 (see
  "TRSDOS 2.7 system files").
- The boot sector's byte 1 (after the `FE`) is the directory cylinder, 17, on all
  25 disks in the 2.7 layout, whose boot sectors all match one of the 2.7 entries
  in the boot sector table ("Boot sector code by DOS"). Since the system files are
  in the HIT's table, not the directory, an empty directory (killed down to nothing,
  or presumably a freshly formatted data disk, which we don't have) has no hashes to vouch
  for the layout; `evaluate()` then accepts it only if the GAT passes the strict
  check and the boot sector is a 2.7 one naming this cylinder (#67).
- The extent granule count is stored as is, not minus one as in the 2.3 family
  (`granuleCountBasis` 0, like 1.3): file sizes fit exactly that way.
- Dates are 1.3's: the low nibble of byte 1 is the month, byte 2 is the year minus
  1900, and there is no day. Read the 2.3 way, every day would come out as 10.
- File size uses the 1.3 rule: the EOF byte adds to the sector count. That's
  how the DOS itself reads files. Booted in our emulator, 2.8.0's `LIST
  FILER/V32` on `Auk's Computer Filing System` (count 1, EOF 98) shows two
  records, the second all 0xE5; under the 2.3 rule there would be one. Its DIR
  agrees: `telanoc/model1/M1_TD2.7DD_dir_pg1.gif` and `_pg2.gif` are photos of
  2.7DD's DIR of the HFE beside them, showing `TEST2/BAS` (count 57, EOF 151) as
  58 records and `PHONE/BLD` (count 0, EOF 22) as 1 record. But programs that
  keep their own file buffers wrote the 2.3 way, so through the DOS their
  files have a sector of junk at the end: every BASIC program on those two
  disks (Disk BASIC came from 2.3), including ASCII-saved ones like
  `FILER/V32`, which then no longer parse as BASIC; and `PRTVERF`, `STUDENT`,
  `TEACH` and `CHAIN/CMD` on `Author I`, `SCOPY/CMD` on Auk's, and
  `ST80III/CMD` on `TRSDOS v2.7DD`. Files written the DOS's way fit exactly:
  `MARQ/CMD` on the HFE, `AUTHOR/CMD` on `Author I` (both cut short under the
  2.3 rule), and `PHONE/BLD`, written by BUILD. We report what the DOS would
  read.
- Entries are 2.3's: 8 per sector, five extents of (cylinder, granule byte) pairs
  at bytes 22-29, 0xFF ending them, and bytes 30-31 the `FE nn` link to the next
  entry. There is no "(c) 1980 Tandy" filler, and no system files to count, so
  the 2.3 rule that fewer than two hash hits means no directory doesn't apply.
- 2.7SD is the single-density variant (the `TRSDOS v2.7SD` disk and the
  `Author I` disks): 10 sectors per track numbered from 1, granules of 2 sectors,
  five per track, and otherwise the same layout.
- The version banner is on cylinder 1, not on the single-density boot track:
  "TRSDOS version 2.7DD  Thu May 20, 1982", "TRSDOS version 2.7SD" or "TRSDOS
  version 2.8.0  Wed Dec 15, 1982". The decoder names the DOS from it.

## Boot sector prefixes

The first bytes are executable code whose operand holds the directory cylinder,
so the prefix identifies the layout. Across the collection as it stood at 104
disks (before the five NEWDOS/80 disks below were added):

| Prefix | Meaning | Disks |
|---|---|---|
| `FE xx` | 1.3 layout, directory cylinder in byte 1 | 12 |
| `00 FE xx` | 2.3 family, directory cylinder in byte 2 | 70 |
| `?? FE xx` | 2.3 family (`F3 FE` DOSPLUS, `76 FE` some LDOS) | 5 |
| `01 82`, `00 00` | MULTIDOS, directory cylinder still in byte 2 | 6 |

Mask the cylinder byte with 0x7F; DOSPLUS sets the high bit. The Model I ROM
boots cylinder 0 sector 0 in single density; the Model III ROM boots sector 1 in
double density, loading it at 4300H (*Mod III ROM Commented*, 34E3H; all ten 1.3
disks are double density from cylinder 0 on). That asymmetry is why dual-boot
disks put two boot sectors on cylinder 0, one of each density.

Dual-boot cylinders 0 come in two shapes. Some hold just those two sectors
(`ldosutil.dmk`, `sledge13.dmk`, see "Disks worth remembering"). Others hold the
single-density sector 0 and then sixteen double-density sectors numbered 1-17,
with sector 6 missing: `MultiDOS II … [Incomplete]`, `ira/zeus` (both MultiDOS II
from Cosmopolitan Electronics), and `Moon Rover` (an LDOS 5.1 data disk). On all
three, only sector 1 (the Model III boot) holds data. The other fifteen hold the
`6D B6` format fill, and the rest of the disk is single density. The interleave
differs on each disk (Zeus's runs 1, 13, 8, … 16, 11 and would put 6 last), but 6
is always the missing one. A seventeenth double-density sector doesn't fit:
the single-density sector takes about two double-density sectors' worth of
track. On Zeus, the last sector's data ends 6,108 bytes after the start of the
DMK track and the recording stops at 6,204, while each double-density sector
takes 338 bytes. A revolution is about 6,250. So the gap is no damage. Repairing it in an image would make the track
longer than one revolution, and writing that image to a real disk would run
past the index and overwrite the start of the track, which holds the Model I
boot sector.

Neither boot reads the double-density sectors past 1. Zeus's Model I boot
loads from cylinder 1 sector 1 on, and its Model III boot loads from cylinders
2 and 3 in single density. The DOS's boot file still claims all of cylinder 0
(MultiDOS II's `Resident/sys` has extent 0:0:8, cylinders 0-3), so a decoder
must take only the sectors in the DOS's own density from a mixed-density boot
track, plus the boot sector. The rest of the claimed granules were never
formatted in that density.

The manuals add:

- **TRSDOS 6 keeps the directory cylinder in byte 2 of both sector 0 and sector
  1**, so that either ROM finds it (*Programmer's Guide*, page 145). That holds on
  every TRSDOS 6 and LS-DOS system disk and blank disk we have; some data disks
  have 0xE5 filler in sector 1.
- **In TRSDOS 2.3, byte 0 is a flag that BACKUP sets**, and is 0x00 otherwise;
  bytes 0-2 are `00 FE nn`, which executes harmlessly as `NOP; CP nn` (*TRSDOS 2.3
  Decoded*, pages 211-212).
- The directory cylinder is how every DOS finds the directory. TRSDOS 6 also
  copies it into its drive table, and re-reads the boot sector when a directory
  read returns an ordinary data mark, which it takes to mean the disk was changed.

## Boot paths

The Model I's ROM boots by reading cylinder 0, sector 0 in single density into
4200h; the Model III's (and a Model 4's in Model III mode) reads cylinder 0,
sector 1 in double density into 4300h. A dual-boot disk carries both on one
mixed-density track, each a loader for its own machine (see "Boot sector
prefixes" above for how those tracks are laid out). `BootPaths.ts` finds the
two sectors and says what each holds; `info` shows it as "Boot sectors: Model
I: loader; Model III: loader", and `info --json` as `bootPaths`, with `models`
listing the models whose sector is a loader.

- **Each density on its own.** A sector 0 in double density isn't what a Model
  I's ROM reads, and a sector 1 in single density isn't what a Model III's reads,
  so `readSector()` is asked for the density and a copy in the other density is
  ignored.
- **Loader, message or fill.** A sector of one or two byte values is FORMAT's
  filler. A loader reads the disk itself, since the ROM loads only the one sector:
  on the Model I it addresses the memory-mapped controller (37E0h-37EFh, as a
  little-endian address in the code); on the Model III it uses the controller's
  ports (F0h-F4h) with OUT (n),A, IN A,(n) or LD C,n. A boot sector that uses a
  hard disk's ports (C0h-CFh) counts as a loader on either model, for the FreHD
  boot floppies. Anything else is a message: "NO SYSTEM" stubs, and the
  wrong-machine messages on the Model I side of Super Utility 4/4P and CopyCat
  ("This diskette is for the Model 4").
- **Measured on Ira's archive** (December 2026, 8,259 images of the Model I, III
  and 4 directories, cylinder 0 of every DMK and JV3): every image Ira names
  `[Dual Boot]` (562, after boot tests on both machines) has a loader in both
  sectors. Of the others, 38 have both sectors but a message on the Model I side
  (Super Utility 4/4P, CopyCat), one has two messages (MultiDOS 1.5SK), and seven
  have two loaders: HyperZap 3.2e, Calcs-III/Calcs-IV/Merge-III, Scarfman [Make
  CMD] (two images) and Fortress II, which Ira's boot tests found to fail on one
  machine (Disk Fault on the Model I for HyperZap 3.2e; no keyboard on the Model I
  for Fortress II; the Model III path for Calcs-III; Scarfman [Make CMD] boots
  on the Model I only).
- **So `models: [1, 3]` says what the bytes show, not that the disk runs on both.**
  The single `model` field is chosen from the DOS first. Where the DOS runs on
  either machine, a disk with a Model I sector and no Model III one is a Model I
  disk, whatever its data's density: a Model I double-density disk keeps track 0
  in single density for the ROM, so a Model III can't boot it. Next, a single-density
  disk whose Model III sector is a loader goes to a Model III, even if both sectors are:
  in our emulator all 30 of the suite's such disks get to their first screen on a Model III, and 28
  on a Model I.
  Only then does the data's density decide.
- **The same sector number in both densities.** SofTrends' dual-boot disks have two sectors 1 on
  track 0, a Model III one in double density and one in single density that the Model I's loader
  reads. So a Model I has to prefer the single-density copy until software selects double, since
  a doubler starts in single density. (With the other copy these disks reboot forever.) HyperZap
  3.2e then fails on the Model I with "Disk fault", as it did in Ira's tests above.
- **Two SuperMOVE disks can't boot on a Model I** as imaged (`l808709a.dmk` and `LOAD-80 Issue 042`,
  disk 1, December 2026). Their single-density sector 0 has a good CRC but is rotated by three bytes:
  its first three bytes (`00 FE 11`) are at its end, so every address in the code is three bytes off.
  Their Model III sectors are fine.
- **CP/M disks have a model only if they boot a TRS-80.** Any machine with the right BIOS reads a CP/M data disk, so
  those have none. A loader isn't enough to tell: Montezuma's FORMAT leaves one on data disks (29 of Ira's). It takes
  a loader that the ROM finds and a system on the reserved tracks (a banner, or Digital Research's copyright), and for
  CP/M Plus, whose reserved tracks have only a loader, the file `CPM3.SYS`. Then Montezuma Micro's CP/M and Digital
  Research's CP/M Plus are a Model 4's, though their loader is in the sector that a Model III reads, and Lifeboat's,
  FMG's, and TPM are a Model I's. Checked in our emulator on Ira's archive (December 2026): all 301 disks that this
  gives a Model 4 start on one and none starts on a Model III, all 26 that it gives a Model I start on that, and the
  10 CP/M Plus disks with the loader but no `CPM3.SYS` don't start. Omikron's and Speed Z80's system disks need those
  companies' boards and have no loader for the stock ROM, so they get none, and neither do the CP/M disks of the LNW,
  the Genie III, and Le Guepard. A Montezuma data disk's loader says "There is NO CP/M on this disk!" on a Model 4
  and shows a blank screen on a Model III, so `run` starts those on a Model 4, though `info` gives them no model.

## System disks and data disks

A TRSDOS-family disk is a system disk if its directory, system files included, has a file ending in `/SYS`
other than BOOT/SYS and DIR/SYS, because every DOS's FORMAT puts those two on data disks as well. RAPIDOS is
the exception: it keeps its system on the boot track and lists only BOOT/SYS, so a RAPIDOS disk is a system
disk unless its boot sector is the data-disk stub that RAPIDOS's FORMAT writes (the second prefix of each
RAPIDOS pair in "Boot sector code by DOS"). Over 896 TRSDOS-family images, the 75 that this rule calls data
disks all were: LDOS XTRA and HDOS utility disks, NEWDOS/86 and NEWDOS/90 help, manual, and utility disks,
VTOS 3.0 data disks, MultiDOS and Esoteric add-on disks, FreHD boot floppies, and TRSDOS 1.3 patch disks.
RAPIDOS's five system disks needed the boot sector exception.

## The HIT

The hash is 11 characters, the 8-character name and 3-character extension, both
space padded:

    hash = 0
    for each of 11 bytes: hash = rotateLeft8(byte XOR hash)
    if hash == 0: hash = 1

Position in the HIT gives the directory entry. Verified on real disks:

- **2.3 family and NEWDOS/80:** `hitIndex = (entryIndex << 5) | (dirSector - 2)`,
  where `dirSector` counts sectors from the start of the directory in the linear
  order of the lump model (side 0, then side 1), so the GAT is 0 and the HIT is 1.
  Five bits means 32 entry sectors at most; on a double-sided 18-sector directory
  the last two sectors of side 1 (directory sectors 34 and 35) can't be
  addressed, and LDOS leaves them empty.

  An older reading, `(entryIndex << 5) | (side << 4) | sectorIndexWithinSide`
  with 2 subtracted on side 0 only, gives the same index whenever the directory
  starts at sector 0 of an 18-sector track, which is why it worked for LDOS. It
  fails everywhere else: on the NEWDOS/80 disks it finds 316 of the 1,379 hashes the
  linear formula finds, because their directories start mid-track or on side 1.
- **1.3:** `hitIndex = sectorIndex * 5 + entryIndex`, dense, 80 bytes total.

Gotchas: one-byte hashes collide often, so check `HIT[expectedIndex]`, never
"is this hash anywhere". The same numbering, the *Directory Entry Code* (DEC), is
used by the bytes that link a primary entry to its extended entries. The LDOS
5.1 manual and the TRSDOS 6 guide both describe the HIT as eight rows of 32, one
row per entry within a sector and one column per directory sector, and give
the number of columns used as sectors per cylinder minus 2, at most 32.

**An entry whose HIT slot is 0 isn't a file**, even with its in-use bit set.
The DOS finds a file by its hash, so it can't reach that entry; it's left over
from an earlier directory, typically in a sector copied whole. `getDirEntries()`
drops these, and `evaluate()` ignores them: neither hit nor miss, and their extents
can be anything. TRSREAD and VDISK skip them too (Ira's report in
`ira/bad-crc`). Found on the RAPIDOS disks (`Dog Catcher`,
`Tournament Chess` and `willus/rapds13.dmk` share the same seven leftovers in
directory sector 10, three of them named like live files), on TRSDOS 2.3B (the
second SYS5/SYS), and on `Maxi Manager` (a garbage `81 NFMT/CBF` whose extents
reach lump 87, which made a two-sided reading win until it was ignored).

**A HIT can be rebuilt over leftover bytes.** On `Defense Command (1982)(Big Five
Software)[M1][Set 1]` the directory on cylinder 17 holds four real files in sector 2,
all hashes matching, but directory sectors 6, 7 and 9 are 0xE5 fill in their first
half and old data in their second (Z80 code, "Formatting track 34.", "MULTIDOS"
repeated). Every slot there whose in-use bit is set and FXDE bit clear has the hash of
its own 11 name bytes in the HIT, nine slots in all, so some tool rebuilt the HIT from
whatever the sectors held. (The disk name in the GAT is `BFLOADER`, dated 01/25/82.)
Five of those slots have unprintable names, and four read `OSMULTIDOSM` with extents
on cylinders 68-85 of a 35-cylinder disk. `evaluate()` used to count the five as
misses and charge the four one point per bad extent, 20 in all, so the real directory
scored −22. Now a garbage name that hashes to its HIT byte is neither hit nor miss (a
wrong candidate matches by chance only 1 in 256), and an entry with bad extents costs
one point however many it has, cancelling its hit. A file already charged for bad
extents isn't charged again as short. The directory then scores 3, and the four
`OSMULTID/OSM` entries are listed, since the DOS would see them too, with no data on
the disk. The tool Ira compared against (TRSREAD or VDISK) lists one of them, as an
empty file.

Counting per entry rather than per extent also fixed
`SmartNet ... [84-11-xx Drive 1]`, an 80-cylinder NEWDOS/80 file system imaged at 42
cylinders. Its full directory has 26 hits and 17 entries reaching past the image, with
19 bad extents between them, so a directory short enough to miss most of them (13 hits,
4 bad extents) used to win. Now the two tie at 9, and the full 6-granule directory
wins the tie because it's the size DIR/SYS gives, with 25 files instead of 12 (the new
ones' data isn't on the image). Leaving such entries out instead, as "past the end of the disk",
was tried and is wrong: RAPIDOS 2.0 numbers side 1 as cylinders 40-79 of a 40-cylinder
disk, so 27 real files on `RapidDOS v2.0 and Games [Set 2]` start past the last lump.
DOSPLUS IV's `BASIC/OV1` starts on cylinder 36 of an image that has only 35.

**A HIT can be wrong while the directory is fine.** On six TRSDOS 6 disks in
`peter/` (`Bobby Lee (100)`, `EBAY1024`, `EBAY1035`, the SuperScripsit master and
both `TRSDOS Hard Disk Initialization` sets) the HIT sector is a byte-for-byte
copy of a file sector, so no hash matches the valid entries on cylinder 20. On
`RemDisk 1` the whole HIT sector is shifted by one byte (`HIT[i + 1]` holds entry
`i`'s hash). When no candidate passes, `decodeTrsdos()` tries the 2.3-family
layouts again ignoring the HIT: every entry in use is a file, and one that
decodes counts as a hit. Since that's weak evidence, such a candidate also needs
DIR/SYS's extent to name its directory lump and a GAT that passes the strict
check, and the decoder logs a warning. All six TRSDOS 6 disks decode that way with
every file clean, as do four disks whose directories are damaged (`Torpedo
[Directory is Shot]`, the two `Elephant` disks with bad tracks in their names, and
`50VFRED.DMK`), most of whose files decode as programs (3 of 6 on `Torpedo`, 68 of
74 on `50VFRED`). Ignoring the HIT
also lists entries the DOS can't reach (see below), so it's only a fallback.

A HIT sector that can't be read at all (its ID or data mark is lost) is the same case: the GAT and
the entries can be fine without it. Ira found eight such disks among 12,870 raw reads of other people's old
disks, seven NEWDOS/80 v2 and one TRSDOS 2.x (issue #256). Those disks aren't in the suite.

**The GAT's disk name and date can be garbage while the HIT and directory are fine.** Five of the same
12,870 reads are like that: NEWDOS 2.1, DOSPLUS 3.x, LDOS 5.1.3, LDOS 5.3.1, and MultiDOS 2.10 (issue #257).
On some only the end of the sector is garbled, and on others the whole GAT sector holds something else.
`decodeTrsdos()` tries this last, and asks more of the rest: DIR/SYS must name the directory's lump, and
there must be at least four hash hits, and four for each miss or bad extent. Without DIR/SYS (TRSDOS 1.3 never
has it) it takes eight of each: three TRSDOS 1.3 disks among 13,061 raw reads have a GAT that's garbage and 28,
29, and 36 hits with no misses, and one MultiDOS disk without DIR/SYS has 40 hits and one miss. The disk is
read-only even if its CRCs are good, since a GAT that's partly garbage can't say which granules are free.

A GAT sector that can't be read at all is the same case, and the same rule decides. Two more of those reads have lost
it: a NEWDOS/80 disk with 37 hash hits and no misses, and a double-density disk of the 2.3 family with 20 and one.

**A name with a lower-case letter can't be reached through the DOS, so its HIT byte
doesn't matter.** Forty DOSPLUS 3.3 disks in Ira's archive carry one or two entries
that are labels, not files: attribute byte 0x57 (system, visible, no access), no
extents, EOF 0, in the last two slots of the last directory sector (DEC 0xC7 and
0xE7). The Instant Software disks (`Easy Calc`, `Kitchen Sink`, `Sparrow
Commander`, `SysDump`) have `Instant` (no extension) and `Software/Inc`, `Scriptr` has
`Instant/(c)` and `Software/Inc`, LOAD-80 issues 35 to 40 have `80micro/(c)` and
the anniversary issue 47B has `LOAD80/(c)`. `DIR (S)` lists them last, which is the
point. The HIT bytes are 0x07 and 0xA5 on all forty: the hashes of `Instant` and of
`Software` with no extension, so the names were edited in place on the master and
the HIT was left. The LOAD-80 disks still have 0x07 at HIT 0xC7 over an empty slot.

DOSPLUS 3.3 can't name any of them. `KILL 80micro/(c)` and `RENAME 80micro/(c) TO
X/Y` answer "Illegal file specification", `KILL 80MICRO/C` "Improper File Name",
and `KILL Instant:1` on `Easy Calc`, where the HIT byte *is* the hash of the stored
name, "File Not In Directory", as does `KILL INSTANT:1`: the DOS upper-cases what
is typed before it hashes it, so it looks for 0xFB and never for 0x07. Creating
and killing other files on the disk leaves the label and its HIT byte as they were.

So `checkHitByte()` reports a wrong HIT byte on a primary entry whose name has a
lower-case letter as a note (`HIT_MISMATCH_UNTYPEABLE`), not as damage, and the
repair leaves the byte alone, since it's what the publisher shipped. A wrong byte
under an upper-case name is still damage: the DOS can't open that file.

**An extended entry's (FXDE's) HIT byte is the hash of the name its file had when
the entry was made**, though the FXDE itself has no name. The DOS writes the name's
hash there with the entry, but its RENAME rewrites one HIT byte, the primary
entry's (TRSDOS 2.3 SYS6 at 601EH, TRSDOS 6.2 SYS2 at 22B8H, NEWDOS/80 2.0 SYS2 at
4D6DH, LDOS 5.3.1 SYS6 at 52B7H, DOSPLUS 3.5 SYS15 at 56B0H), and nothing looks a
file up by an FXDE's byte: open reads each entry whose HIT byte matches and skips
it when bit 7 of its first byte is set (TRSDOS 2.3 SYS2 at 4E77H). So a renamed
file's FXDEs keep the old name's hash until KILL zeroes them. Under TRSDOS 2.3 and
under LDOS 5.1.4, `RENAME KRIEGSPL:1 TO WARGAME` on SoftSide's November 1980 disk
changed HIT byte 0xE3 from 0xBC to 0xC4 and left the FXDE's (0x44) at 0xBC; TRSDOS
then loaded the program, and both DOSes' KILL zeroed both bytes. 28 of Ira's disks
have such a byte (30 FXDEs, against 324 that match), on TRSDOS 2.3, NEWDOS 2.1,
NEWDOS/80, LDOS 5.1, DOSPLUS 3.3 and 3.4 and TRSDOS 6.2: `Crush, Crumble & Chomp`
(`MONSTER`, 0x93), Infocom's `Cutthroats`, `Hollywood Hijinx` and `Planetfall` for
the Model 4, and `Grade Figurer`, whose `GRADES/OLD` has the hash of `GRADES`. So
`checkHitByte()` checks primary entries only, and the repair leaves an FXDE's byte
alone. (One that is zero never gets that far: the entry isn't read, and its file
is reported as damaged.) The writer's own rename gives the FXDEs the new hash.
`evaluate()` still scores an FXDE by the hash: it follows the FXDE's back links
(byte 1) to the primary entry and compares that entry's hash, so a renamed file's
FXDE counts as one miss. Comparing the FXDE's own
blank name counted each one as a miss, which lost half a directory on two disks
in `ira/no-extract`: `DiskMan` (LDOS 5.1.3, a 500 KB file `DIR` with seven
FXDEs, all with HIT 0x5C) and `SmartNet ... [86-04-29 Drive 1]` (NEWDOS/80). The
misses made a reading of only side 0 of the directory cylinder win, dropping five
files and one.

**System files sit at fixed DECs**, because the DOS loads its overlays by
position rather than by name. The reservations differ:

| DOS | Reserved DECs |
|---|---|
| TRSDOS 2.3 | 0x00-0x07 and 0x20-0x27: entries 0 and 1 of all eight sectors (*TRSDOS 2.3 Decoded*, page 26) |
| LDOS 5.1 | the same 16, on data disks too (LDOS manual, page 209) |
| TRSDOS 6, LS-DOS | the same 16 on system disks; only 0x00 and 0x01 on data disks (*Programmer's Guide*, page 53), as GAT byte 0xCD bit 7 says |
| NEWDOS/80 | only 0x00 and 0x01 are kept free; everything else is used when the system files are absent |
| DOSPLUS 3 | on system disks, as many of the directory's first slots as the release has system files (see below); only 0x00 and 0x01 on data disks (no SYS files), whose other slots it gives to user files |

DOSPLUS 3's row is measured, not documented: of 141 DOSPLUS 3 data disks in Ira's collection, 107 have a user
file in 0x02-0x07 or 0x20-0x27 (0x20 and 0x21 most of all), and Anitek's Le Script masters keep LESCRIPT/CMD
in 0x20. On 348 of 572 system disks it uses the slots of SYS files that aren't there (SYS6-SYS13 most of all),
but the writer keeps them all on a system disk, since the loader would take a user file in one as the overlay. The
same is seen on 17 of 72 TRSDOS 6 data disks whose GAT doesn't mark them as data disks and on 36 of 324 LDOS 5
data disks, against their manuals; neither is changed (see FLOPPY_TODO.md).

**DOSPLUS 3 fills the directory's first slots in order**, whatever its length: BOOT/SYS, DIR/SYS, SYS0, SYS1, and
so on, through entry 0 of every directory sector before entry 1 of any. So SYS6 is at 0x20 on a single-density
floppy (eight entry sectors), and at 0x08 on a double-density one (16) or a hard disk partition (30 or 32).
Measured on the suite's 120 or so system disks of 3.1 to 3.5 (December 2026), with no exception among the SYS files:

| Release | System files | Slots | Single density | Double density |
|---|---|---|---|---|
| 3.1, 3.2, 3.2.1 | SYS0-SYS8 | 11 | 0x00-0x07, 0x20-0x22 | 0x00-0x0A |
| 3.3 | SYS0-SYS13 | 16 | 0x00-0x07, 0x20-0x27 | 0x00-0x0F |
| 3.4, 4.0 | SYS0-SYS15 | 18 | 0x00-0x07, 0x20-0x27, 0x40-0x41 | 0x00-0x0F, 0x20-0x21 |
| 3.5 | SYS0-SYS16 | 19 | 0x00-0x07, 0x20-0x27, 0x40-0x42 | 0x00-0x0F, 0x20-0x22 |

DOSPLUS puts user files in the very next slot (FORMAT/CMD at 0x20 on double-density 3.3, BASIC/CMD at 0x22 on
3.4). The writer reserves the release's slots, or 19 if the disk doesn't say which release it is, and as far as
the last SYS file on the disk if that's more (`dosplusSystemFileDecs()`).

In the others BOOT/SYS is 0x00, DIR/SYS 0x01, SYS0-SYS5 0x02-0x07 and SYS6-SYS13
0x20-0x27. On a directory longer than eight sectors, entries 0 and 1 of the later
sectors hold ordinary files. NEWDOS/80 version 2 continues the pattern with
SYS14-SYS21 at 0x40-0x47 (measured on every NEWDOS/80 v2 system disk; version 1 stops
at SYS13), and `NEWDOS90.dmk` adds SYS22-SYS29 at 0x60-0x67.

**TRSDOS 2.x writes 44 (0x2C) into DIR/SYS's HIT slot** instead of its hash (196,
0xC4). All nine TRSDOS 2.x disks in the collection do this, so on those DIR/SYS
never hash-matches; `evaluate()` counts 0x2C as a hit, but only for a DIR/SYS
entry in DEC 0x01. BOOT/SYS matched on all 68 disks that have it. The NEWDOS/80
manual (page 98) calls 0x2C a bug of old Model I disks, which NEWDOS/80 reports as
"file not in directory" until it's patched to 0xC4, and the HIT dump in the
1979 *Disk & Other Mysteries* (page 45) has it too.
Percom DoubleDOS 4.2x keeps DIR/SYS in DEC 0x00 rather than 0x01, with the same
0x2C, and `evaluate()` counts it there too. It has to: a data disk fresh from DoubleDOS's
FORMAT (`DOUBLE FORMAT :1`) holds that one entry and nothing else, so without it the
directory has no hash hit and the disk is only found by the pass that ignores the HIT.

**Blank system names can be confirmed from their slot.** Four Meta Technologies data
disks in `ira/lk-341-set-2` (Mingle II, Rebuild, Shrink, Supersede) have the names of
their four system entries overwritten with 11 spaces, but the HIT keeps the hashes. A
one-byte hash can't recover a name, but it can confirm the name that the DEC table
above says belongs in that slot. That confirms BOOT/SYS (0xA2), DIR/SYS (0x2C, the old
wrong hash) and SYS2/SYS (0x2C at DEC 0x04). It doesn't confirm DEC 0x03, which holds
SYS1's code under HIT byte 0x27 (SYS1/SYS hashes to 0x2F), so something changed that
byte too. `evaluate()` counts a confirmed name as a hit and an unconfirmed blank name as
neither a hit nor a miss; `getDirEntries()` names unconfirmed ones `BLANK1`, `BLANK2`,
... so that extracting them doesn't collide (a blank name extracts as "_").

**Those four disks aren't VTOS, despite the VTOS data-disk filenames.** The BOOT/SYS
password hashes (7F60/B21F) are shared by TRSDOS 2.x, NEWDOS 2.x, NEWDOS/80 and VTOS,
but DIR/SYS's access hash separates them: 0xE5F9 on these four and on the TRSDOS
2.0-2.3, NEWDOS 2.1, NEWDOS/80 and DoubleDOS disks in the collection, and 0x4296 (blank)
on the VTOS 3.0 and 4.0 disks. (The exceptions, such as `trsdos-2.3-sssd.jv1` and some
NEWDOS/80 disks, have 0x4296 or 0x3412 on every system file, so they don't point at VTOS
either.) GAT byte 0xCB is 0x21 (VTOS writes 0x30 or 0x40), and the
DIR/SYS HIT byte is the old 0x2C (VTOS writes 0xC4). The two hidden files on cylinder 16
are NEWDOS 2.1's SYS1/SYS and SYS2/SYS: same sizes (1166 and 1076 bytes), differing in
13 and 6 bytes (patches). VTOS 3.0.1's SYS2 is 1135 bytes. So they were made under
NEWDOS 2.1 and are reported as "TRSDOS 2.x".

## TRSDOS 1.3 system files

TRSDOS 1.3 has no directory entries for its system files. The HIT sector holds
their extents instead: after the 80 hash bytes and 144 bytes that are normally
zero, sixteen two-byte
slots at 0xE0, granule byte first (bits 7-5 the granule within the cylinder, bits
4-0 the count) and then the cylinder. Slot *n* is SYS*n*, 0 through 14, and slot
15 is 0xFF 0xFF, a terminator; a missing file is 0xFF 0xFF too. *Model III
TRSDOS Commented* (page 9) describes the table the same way, calls the files
system overlays 0-14, and says number 15 is unused; SYS*n* is our name for
overlay *n*. Measured on the 80 disks that decode in the 1.3 layout:

- **The count is the number of granules,** not less one, as in 1.3's directory
  entries: on a system disk SYS0's five granules (0:0-0:4) end where SYS5 begins
  (0:5), and SYS5's three (0:5, 1:0, 1:1) end where SYS7 begins (1:2).
- **Tandy's table** (43 disks, TRSDOS 1.1 to 1.3, including two CP-500 DOS500
  disks): SYS0 0:0+5, SYS1 16:0+2, SYS2 16:2+2, SYS3 16:4+3, SYS4 16:5+1, SYS5
  0:5+3 (11:2+3 on three disks), SYS6 18:0+6, SYS7 1:2+6, SYS8 19:0+6, SYS9 20:0+5,
  SYS10 15:0+2, SYS11 20:5+4, SYS12 15:2+2, SYS13 15:4+2, SYS14 21:3+1. Two disks
  have a different table (SYS5 0:5+1, SYS7 1:0+5, SYS8 1:5+7, no SYS11, ...).
- **SYS0 starts with the boot sector.** Its extent covers cylinder 0 sector 1,
  the boot sector, and the resident DOS follows as a load module from sector 2.
  Data disks have no table, or only SYS0 as 0:0+1, the boot granule.
- **SYS1-SYS14 are load modules,** mostly loading at 0x4E00 (0x5200 for SYS6,
  SYS9 and SYS11), each ending in a transfer record inside its extent.
- **SYS3's count is wrong.** It says three granules (16:4, 16:5, 17:0), but the
  module ends in its third sector, 16:5 is SYS4, and 17:0 is the GAT on the
  directory cylinder. The DOS reads a module until its transfer record, so the
  count doesn't matter to it. `getDirEntries()` clips each extent where the next
  system file or the directory begins, which gives SYS3 one granule. (On the
  CP-500 disks SYS4 lives at 3:5, so SYS3 clips at the directory, to two granules,
  the second of them unused.)
- **The table can outlive the files.** A disk made from a system disk keeps the
  table after user files overwrite the system files' granules: on `Model 4
  Diagnostics` six of them share granules with directory files, and on
  `difficult/trsdisk1.dmk` (1.2) SYS0 and SYS7 are inside `TETRS4/CMD` and the rest
  hold the format's 0xE5 filler. `getDirEntries()` drops a system file that shares
  a granule with a directory file, since the HIT vouches for the directory entry;
  the filler ones are still listed. The GAT can't settle these: CP-500 disk 1's
  GAT marks every system granule free, though all fifteen modules are intact.
- **Damaged tables** are filtered by range: on `peter/01 - [BAD DISK] 3D Maze 3D
  Bowl` slots 8-14 hold cylinders up to 240, or no granules, and are skipped, as
  are slots that start in the directory.

## TRSDOS 2.7 system files

TRSDOS 2.7DD, 2.7SD and 2.8 have no directory entries for their system files
either, and keep a table like 1.3's in the HIT sector: after the 128 hash bytes,
24 two-byte slots at 0xD0 (`SYSOFF` in Tandy's `SYSLOAD.SRC`), slot *n* for
SYS*n*, 0 through 23, granule byte first and then the cylinder. Two things differ
from 1.3:

- **Bits 4-0 of the granule byte count sectors, not granules** (bits 7-5 are the
  first granule, as in 1.3), so a file can end partway through a granule, and no
  file is longer than 31 sectors. A file runs on from its first granule through
  that many sectors, into the next cylinder if need be: 2.8's SYS5 (`A8 01`) is 8
  sectors from cylinder 1 sector 16, ending at cylinder 2 sector 5. `getDirEntries()`
  makes each file that many sectors long.
- **A cylinder of 0xFF marks a slot with no file** (2.7SD's SYS18 is `FF FF`).

SYS0 is a load module that the boot sector reads; SYS1-SYS23 are raw sector
images, which `SYSLD` reads sector by sector to the overlay's ORG (0x4E00, 0x5000
or 0x5200). Measured on 17 disks (eleven 2.7DD, Tandy's and Percom's adapters;
five 2.8DD; one 2.7SD): on the 16 double-density disks every file read this way
is byte-identical to one read by a separate DMK reader that walks the sectors as
`SYSLD` does, and on three of them to the files a disassembly of the DOS was
built from. Every 2.7DD/2.8 file starts on cylinder 1 or later.

- **2.7SD keeps SYS0 on cylinder 0** (`2E 00`: granule 1, 14 sectors), whose
  sectors are numbered from 0 like any Model I boot track. Its boot sector loads
  SYS0 from track 0 sector 2 (`LD DE,0002H`), wrapping to sector 1 of the next
  track after sector 9. So `logicalToPhysical()` numbers 2.7's cylinder 0 from 0
  when the boot track starts at sector 0 and has as many sectors as the other
  tracks (2.7SD only; 2.7DD's single-density cylinder 0 is shorter, holds no file,
  and is mapped as before).
- **2.7SD's SYS9 count is wrong**, like 1.3's SYS3: its slot (`97 15`) says 23
  sectors, but SYS11 starts 16 sectors in. Clipping at the next system file, as for
  1.3, gives 16 sectors, which match 2.8DD's SYS9 in 4,066 of 4,096 bytes and end
  in the same E5 filler.
- The GAT marks these files' granules used. Without the table, `check` reported
  about 70 granules "used that no file claims" on every system disk, and `map`
  drew them as `u`; with it, only cylinder 0's boot granules are left.

## The TRSDOS 1.3 layout's DOSes

Several DOSes keep Model III TRSDOS's layout (boot sector, GAT 0xCB, and all), so
only their system files tell them apart. Each names itself in its resident (the
load module after the boot sector on cylinder 0, which the system file table may
not list) or in another system file (October 2026, checked against the boot
banners of `ira/all-dos`):

| Banner | Name |
|---|---|
| `TRS-80 Model III TRSDOS version 1.3`, `1.3.2`, `1.3I` | TRSDOS 1.3, 1.3.2, 1.3I |
| `TRS-80 Model III TRSDOS Fast Boot 40Track Version 1.3` | TRSDOS 1.3 |
| `TRS-80 Model III/4 TRSDOS version 01.04.00` (Frank Durda's) | TRSDOS 1.4 |
| `Super Charged TRS80 Model III operating System 1.5v` (GRL Software) | TRSDOS 1.5 |
| `SUPERDOS Ver 1.3`, beside a graphics logo and "by Sandy R. Bair" | SuperDOS 1.3 |
| `PROLOGICA  *  CP-500  *  DOS500 V1.3 Rev.2-D` (Brazil) | DOS500 1.3 |
| `XDOS Model 3 … Ver 1.3 compatible`, in SYS7 | XDOS |
| `Model III  Version 1.3 … 1984 Rapidynamic Software` | RAPIDOS 1.3 |

XDOS is the Software Factory's (Jim Kyle's) DOS for other publishers' self-booting disks, on `Magic Math Plus
(1984)` and `Bridge-80 (1984)` in Ira's archive, both from Recreational Mathemagical Software. It starts as "the
Brand X disk operating system" and its BASIC as "XDOS BASIC". Its boot track still says "version 1.3", which named
the disks TRSDOS 1.3, so its own text has to be looked for. "Ver 1.3 compatible" is the TRSDOS that it matches,
not a release of its own, so the name has no version. Against Tandy's 1.3 (the system files on `MenuGen (1983)`),
SYS3 (close and KILL) and SYS9 are the same byte for byte, and SYS2 (open and create), SYS12, SYS13, and SYS14
differ only where Tandy's have `(c) 1980 Tandy  ` in unused bytes and XDOS's have ` A BRAND X DISK `. So its disks
are written under TRSDOS 1.3's rules, KILL included, as they were when they were taken for 1.3's. The two disks'
system files are the same. There's no SYS11 (Ira, #298, December 2026). In the emulator, the XDOS on `Magic Math
Plus` ran a BASIC program and read a 4,100-byte text file that we added, and after it saved one file and killed
another, `check` found no problems. Its KILL zeroed the whole directory entry, as 1.3's does and ours did.

Banners can straddle a load record's header, which reading the resident as a
load module removes ("TRSDOS versi" header "on 1.3I"). Data disks have only the
boot track's "version 1.3" (see "Identifying the DOS").

Data disks without that text are named by FORMAT's bytes (Ira's bare disks,
#53). Tandy's boot sector holds the release in BCD at 0xFE, with 0x28 at 0xFF:
0x11, 0x12 and 0x14 name 1.1, 1.2 and 1.4 (0x14 only on system disks). 0x13 is
written by the FORMATs of 1.3, 1.3.2, 1.3I, 1.4 and GRL's 1.5, which the
directory then tells apart:

- **GRL's 1.5** writes `F2 92` at GAT 0xCE-0xCF and adds BOOT/SYS, the only 1.x
  FORMAT that does, with the passwords `87 55 EF 5C` (both GRL disks of ours
  that have BOOT/SYS have them).
- **1.4** writes 0xFF at HIT byte 0xC0 (no disk of ours has it).
- **1.3.2, 1.3I and 1.4** write `EF 5C` (the blank password under 1.3's hash) as
  the master password, which 1.1 also writes. 1.2 and 1.3 write `D3 8F`
  (PASSWORD), as on telanoc's 1.3 data disk and trs80gp's TRSDOS 1.3 system disk.
  `m3-trsdos-blank.dmk` has `EF 5C`, so it wasn't made by 1.3's FORMAT with
  its default password; which release made it isn't recorded.

Ira also takes HIT bytes 0-1 = `A2 C4` (BOOT/SYS and DIR/SYS in the first two
slots) as 1.5, but two 1983 Graphics-90 disks of ours have them with 1.3's
passwords on non-system BOOT/SYS and DIR/SYS entries, so we don't: a BOOT/SYS
entry without GRL's passwords leaves the disk "TRSDOS 1.x".

### Mixed-density disks on the TRSDOS 1.3 layout

Model I/III disks that carry a Model I part in single density and a Model III part on TRSDOS 1.3's layout keep
the Model III's directory and files on double-density cylinders, eighteen sectors, among more single-density
ones: Big Five's games (Defense Command, Stellar Escort, Weerd), Kim Watt's File Transfer System disks,
Orchestra-90 and a SuperScripsit set (40 double-density cylinders and 50 single-density ones). Most tracks being
single density, the layout was read with 2-sector granules, 5 to a cylinder, and every such disk failed the strict
GAT check (1.3's full double-density cylinder, 0x3F, has a sixth bit) and showed damage that isn't there: files
whose sector counts need 3 sectors per granule (Kim Watt's MCOPY/CMD, 22 sectors in 8 granules; SCRIPSIT/CMD,
45 in 15), and granules shared or claimed but free. `generateTrsdos13Candidates()` also tries TRSDOS 1.3's own
double-density track (6 granules of 3 sectors) on a mostly single-density disk, and the strict GAT check and the
directory choose; on these disks that reading passes, SCRIPSIT/CMD reads as a CMD program, and the false damage
goes. TRSDOS 1.3 (booted from SuperDOS 1.3 in the emulator) read back a file we added to the SuperScripsit set.

### Reading a blank RAPIDOS Model III disk

The Model III RAPIDOS's FORMAT (1.3, December 2026, run in the emulator from `RapidDOS v1.3
(1984)(Rapidynamic Software)[M3].dmk`) writes TRSDOS 1.3's GAT (cylinder 0 `01`, cylinder 17 `3F`,
master password `D3 8F` at 0xCE, name "RAPIDOS " and date "11/01/83" at 0xD0) and HIT, and the
data disk boot sector listed under "Boot sector code by DOS" (`FE 11 21 10 43 ... C3 0D 43`, then "Not a
System Disk"). Every other sector, the sixteen entry sectors included, is E5 to the end, with no
"(c) 1980 Tandy" filler. So the directory has neither the filler nor a hash to vouch for the 1.3
layout, and the disk read as no file system at all until it held a file; RAPIDOS itself shows it
with 233 granules free.

`evaluate()` lets the boot sector vouch instead, as it does for an empty TRSDOS 2.7 directory: when
the directory has no entries, the GAT passes the strict check, and the boot sector is RAPIDOS_3's and
names this directory cylinder in its byte 1. An empty directory whose boot sector names another cylinder is still
not taken.

Tandy's boot sector vouches too, but only if the directory still has the entry of a killed file. Tandy's FORMAT
writes the filler, but the last 16 bytes of every entry sector are zeros on six disks from one collection (raw reads,
December 2026) that have Tandy's boot sector and no file in use. Byte 0 of the entries is zero, and the names, dates, and
extents of 2 to 20 files are still there, so what killed them wasn't TRSDOS 1.3's KILL, which zeroes the whole entry.

## Tandy's protection track

Many Tandy originals for the Model III have a 41st track, cylinder 40, that
no manual in the library mentions. It's Tandy's copy protection, which limits
the number of backups, not a bad read. Measured on 17 disks in
`ira/odderrors-420/`, and an identical copy of one of them in `ira/no-extract/`:

- **Layout.** Eighteen double-density 256-byte sectors with every ID and data
  CRC good. The ID fields say cylinder 0x28 and number the sectors **0x81-0x92**,
  that is 1-18 with bit 7 set, in the same 3:1 interleave as the other tracks.
  TRSDOS's FORMAT and BACKUP stop at cylinder 39 and number sectors from 1, so
  neither can make or copy this track.
- **Contents.** Each sector is 0xE5 filler ending in the 16 bytes
  `(c) 1980 Tandy  `. Sectors 0x90-0x92 hold 0x300 bytes of Z80 code,
  byte-identical on every disk that has it. Its messages are XOR 0x55, and
  decoded they name it "TRS-80 Protection Utility Ver 1.1" and ask which file to
  protect and how many backups to allow.
- **Marks.** On protected disks every sector has the 0xF8 deleted mark, which
  TRSDOS 1.x writes on every sector outside the directory (see "Deleted
  address marks" under "Evidence that turned out to be reliable"). Two disks (a Radio
  Shack data disk, and a DOSPLUS disk) have the track with 0xFB marks and only
  the filler: that's TRSDOS 1.1's FORMAT output, not an unprotected protection
  track. Ira found that 1.1's FORMAT writes this track on every disk (a bare disk
  he made with 1.1): 18 sectors numbered 0x81-0x92 in 3:1 order, 0xFB marks,
  0xE5 filler with `(c) 1980 Tandy  ` at 0xF0, and no code, which only protected
  masters have. The Radio Shack data disk is from a TRSDOS 1.1 set. The DOSPLUS
  disk can't be 1.1 FORMAT output, since none of the DOSes on its set format
  cylinder 40, so the track is probably left from an earlier 1.1 format of the
  diskette (unverified). A 40-cylinder imager drops the track, so a disk
  without it may still have had it. Ira's other markers of a bare 1.1 disk:
  boot byte 0xFE = 0x11 and the opening `FE 11 3A D0 00 D3 F0` (1.2-1.5 have
  `3E D0 D3 F0`), and GAT 0xCE-0xCF = `EF 5C` (shared with 1.3.2, 1.3I and
  1.4; 1.2 and 1.3 write `D3 8F`).
- **The DOS loads it.** On nine of the disks, TRSDOS 1.1 and 1.2-era system
  disks, a system sector on cylinder 1 starts with `LD DE,2890h / LD BC,0300h`
  and reads the three code sectors, cylinder 0x28 from sector 0x90. TRSDOS 1.3
  disks have the track and the same code, but no such loader, so where 1.3 reads
  it is unknown.
- **Not only Tandy's.** The track is on Random House, Snapp, and Rhino Robots
  disks, the last from 1983. On the three Snapp disks, sectors 0x81-0x8F hold
  scrambled, non-filler data, probably part of the program, so the track
  can't be ignored. One Model I disk (`Profile v1.0 ... [M1]`, TRSDOS 2.3) is
  single density everywhere else but has this track in double density, which a
  stock Model I can't write, so the track was probably put there when the disk
  was duplicated rather than by the DOS.

The track is numbered apart from the rest of the disk, so
`FloppyDiskGeometry` puts it in a sector-number group of its own (129-146)
rather than merging it with the disk's (1-18), which used to report sectors
19-128 as missing. The `sectors` map shows it as a table of its own.

## Copy protection signs

`CopyProtection.ts` (`findProtectionSigns()`) reports the signs that a floppy
was copy protected. The rules are Ira Goldklang's, from his classification of
the trs-80.com archive (GitHub issue #50), whose register numbers the schemes
S-nnn; each sign lists the scheme numbers it has been seen with. A sign is
evidence, not proof, and protection in a program's own code or timing leaves
none, so a clean report proves nothing. Most selective first:

| Sign | Verdict | Notes |
|---|---|---|
| Cylinder 0 has IDs 124-127 (0x7C-0x7F) | DOS protected (VTOS 3.0, S-101) | VTOS 3.0's mini-sectors (see "VTOS 3.0's mini-sectors"). A single good sector 124 of 0xE5 is VTOS 4.0's FORMAT output, not protection |
| Cylinder 40 numbered 129-146 (see "Tandy's protection track") | code in 144-146: DOS protected (S-005); data in 129-143: protected (S-006); filler only: not protection | |
| TRSDOS 1.x limited-backup count set, and files with entry bit 5 | DOS protected (S-102) | Either alone is no protection |
| A track of 5 or more sectors, all numbered outside 0-18 | protected | |
| A full track (8 or more) with 1-3 sectors numbered outside 0-18 | protected | Cylinder 0 included |
| The same number twice in the same density, on 2 or more tracks | protected | One track alone is damage |
| Both densities on a track other than cylinder 0 | protected | No 179x DOS formatter writes it |
| An ID with a size code above 3 | protected | The 179x uses the low two bits |
| 30 or more 256-byte double-density IDs on a track | protected (S-031) | Hidden in other sectors' data |
| Single-density sectors with a bad CRC as IBM sectors and a good one at 16 times the ID's length byte | possible | See "Sectors for non-IBM reads" |
| IDs naming another cylinder on half or more of a track's sectors | possible | |
| Single-density 0xF9 marks | possible | Only the Model I's 1771 writes them; in MFM they're misreads |
| Single-density 0xFA marks outside cylinder 0 and the directory cylinder | possible | 0xFA is normal on 2.x-era directories and VTOS's cylinder 0 |
| The boot sector (2.3 family) or DIR/SYS puts the directory elsewhere | possible | A moved directory with a decoy, or a density variant |

"0-18" widens to the end of the disk's most common sector numbering where that
goes further, as on an 8" disk. What the sectors and data marks are comes from
the reader, so JV1's synthesized deleted marks (see "Deleted address marks")
never count, and only DMK and HFE record the raw size code (`SectorInfo.sizeCode`).

**What the collection showed** (October-November 2026, all 1,745 floppy images
in the regression suite; 98 flagged, none of them by an error, and 94 once the
limit below used the DOS's own disk size):

- Every VTOS 3.0 disk (25, including its data disks) has the mini-sectors, as
  do two others (`ORGADV1M.DMK`, and side 1 of `Small C v2.1 ... [Disk 2 of 4]`).
  Every VTOS 4.0 disk (10) has only the FORMAT sector.
- Renumbered sectors: one per disk, 255 on cylinder 39 of the three Cdex
  `TRSDOS Training Course` disks, 235 on cylinder 0 of all five `Talking
  Adventure I` sets, and one on cylinder 0 of `Purge Master` and `Tic-Toc-80`.
  Hidden sectors: only `Vivace! Compiler v3.0` (cylinders 37-39).
- Mixed density: the Big Five BFLOADER disks (cylinder 17), and Super Utility.
- The 13 Tandy-track disks with code, the two Snapp disks with overlays, and the
  two FORMAT-only tracks of "Tandy's protection track" are all found and told apart.
- Model II 8" disks broke two rules as first written: cylinder 0 is the IBM
  single-density format, 26 sectors numbered 1-26 (so "renumbered" is limited to
  a few odd numbers), and LS-DOS and DOSPLUS II format 30 256-byte sectors per
  track (so "hidden sectors" also needs 1.5 times the disk's usual count).
- **Leftovers and imaging artifacts make most of the false positives.** Past
  the file system there are tracks left from an earlier format (the side 1 of
  single-sided disks once formatted in an 80-track drive, whose IDs say
  cylinder 2*n*, as on `Teasers by Tobbs` and `SuperCop`), and reads past the
  end of the disk that repeat an earlier cylinder. So the mixed-density and
  other-cylinder signs count only tracks that a TRSDOS-family file system can
  allocate: its allocation sides, and its cylinders up to the disk's size by
  the DOS's own records (see "Tails past the disk's end"). The decoder's lump
  count can't be the limit, since it follows the image. Where the records prove
  no size, every cylinder of the image counts. Using the proven size dropped the
  signs on five disks, all on tracks past the end: `CLOAD Magazine Issue 58 [Set
  3]`, an LDOS disk of 35 cylinders whose cylinder 35 mixes densities (see
  "Leftovers from earlier formats"); `Xenos [Set 3]`'s re-read cylinder 42;
  `NEWDOS80 v2.052 [German][Set 2]`'s cylinder 42; `Creator and Reportor`'s
  cylinders 40-42 (its 24-39, inside the disk, still count); and cylinder 40 of
  `TRSDOS v6.02.01-AR [Original][Set 5]`, 18 sectors of 0x6C filler (DOSPLUS
  3.5's and IV's, below) whose IDs all name cylinder 42. Tails on disks whose
  size isn't proven (`RemDisk 1`'s 34-39, from a DOS we can't name), and
  80-track reads of 40-track disks (`Make-80 ... [Set 2]`), still count. The other-cylinder ones are reported only as possible.
- A dual-boot disk's boot sector belongs to the other DOS (`Moon Rover`'s says
  directory cylinder 0), so a boot byte of 0 doesn't count against the directory.
- `newdos80-SSSD-80T.dmk` and its double-sided twin are flagged for 18 0xFA
  sectors in the middle of EDTASM/CMD. Nothing marks them as protection; the
  sign is left as possible.

### VTOS 3.0's mini-sectors

VTOS 3.0's FORMAT and BACKUP (3.0, 3.0.0, and 3.0.1) write cylinder 0 with sectors 0-3 and 5-9 in the usual
places and, in sector 4's place, three or four single-density IDs numbered 124-127, 35 bytes apart (`9 0 5 1
6 2 7 3 8 124 125 126 127` on a disk fresh from FORMAT). Each ID gives length byte 1. Read as IBM 256-byte
sectors, which is how the 179x always reads and how a DMK keeps them, they overlap one another and all have
CRC errors. But the Model I's WD1771 reads a sector in its "non-IBM" form when a READ command's bit 3 is
clear: 16 times the length byte, here 16 bytes. Read that way, one of them has a good CRC and starts
"VTOS:3.0" on every disk but the data disks. On Ira's 25 disks: the masters have 124-126 with 126 good, the
system disks 124, 125, and 127 with 125 good, the duplicator disks all four with 127 good, the data disks all
four with none good, and two others 124, 126, and 127 with 124 good. A system disk's SYS0 reads 125 and 127
with command 0x80 as it starts, and reboots (RST 0 at 0x431A) unless they come out right.

Sector 4 is left unformatted, though BOOT/SYS's one granule (sectors 0-4) covers it, so its absence isn't
damage: reading leaves it out of BOOT/SYS's damage when the disk names VTOS 3.0 and cylinder 0 has IDs
124-127.

### Sectors for non-IBM reads

The Model I's WD1771 has a second way to read a sector: with bit 3 of the READ command clear, the ID's length byte
counts 16-byte units (so 0x01 is 16 bytes and 0x10 is 256) instead of giving a size code. The 179x has no such form, so
these sectors read with a CRC error on every other machine, and in every copy made with an ordinary read.
`SectorInfo.nonIbmSize` is that size where the data CRC is bad as the ID's size code reads it and good at 16 times the
length byte (only DMK images record enough to tell), and the disk has a sign of copy protection if it has any besides
VTOS 3.0's mini-sectors, which have a sign of their own.

Measured on all 8,820 DMKs of Ira's archive (December 2026, #248): 55 different images have such sectors, all of them
Model I disks.

- 21 are VTOS 3.0's (its masters, system, duplicator and working disks, and VTComm's), each with one good
  mini-sector.
- 17 have them on nearly every track, with length byte 0x10 and 256 bytes: Acorn's Basketball, Duel-N-Droids, Everest
  Explorer, Invaders from Space, Pigskin, and Pinball, and Hayden's Sargon II. A 179x takes 0x10 for a 128-byte sector.
- 10 have one, 3/78, with length byte 0x30 and 768 bytes: Fantastic Software's Alien Taxi, Desert Peril and Devil's
  Tower, Dubois and McNamara's demo disks and Jungle Boy, Melbourne House's Grand Prix 80, Martian Patrol, Space Attack
  and Wild West. Talking Adventure II has one at the same place, with length byte 0x40 and 1,024 bytes.
- Arranger v1.1 has 216, with length byte 0x15 and 336 bytes, on cylinders 8 to 34. Super Utility + v2.0a has 20, of
  48, 256, and 2,560 bytes. SFinks v4.0 has 29 of 16 bytes on cylinders 1 and 3, and Colossal Cave Adventure v1.0 one,
  33/125.
- Digital Talker and Talking Adventure I [Set 1] are described below.

All but Digital Talker and VTOS's are on disks that were known to be protected.

### Short sectors in free space

`Digital Talker (1981)(R Boice-Apparat)[M1][Original][Serial 1086]` (issue #248), a NEWDOS/80 1.0 data disk,
has four sectors with 16 bytes of data instead of 256: 24/9, 25/6, 26/7, and 31/5. Peter Phillips noticed
that they're good if read in the WD1771's non-IBM form. We first took them for places where the read of the
disk had slipped, but they were formatted that way:

- Their IDs are good and give length byte 1, like the disk's other 346 sectors. The data CRC is good at 16
  bytes, and at no other length up to 1,100.
- The next ID comes 16-18 bytes after the short sector's CRC, a gap like the other sectors', and the filler
  after the track's last sector is about 240 bytes (256 - 16) longer than on the other tracks. So no bytes
  were lost in the read.
- The unused tracks' other sectors are all 0xEC. The short ones start with another byte, 0xD9 on cylinders
  24 and 26 and 0xFF on 25 and 31, followed by fifteen 0xEC.

All four are in free space, on four different cylinders. That looks deliberate, perhaps to stop full-disk
backups (which would get CRC errors, where copying the files wouldn't), but nothing proves it. We found
nothing that checks for them: BOICE/CMD and BOICEAB/CMD don't refer to the controller's command register at
0x37EC, and BOICE/CMD's BASIC part has no disk commands (BOICEAB/CMD's wasn't listed). RSM2D/CMD, a monitor,
does refer to the register, but the read command found there is an ordinary 0x88.

Besides VTOS 3.0's, the suite has one other sector that's good only at 16 bytes: 12/2 of `Talking Adventure I
Forbidden Planet ... [Set 1]`. It's the last sector on its track, which lacks sector 7, and the disk's other
four sets have an ordinary track there. We don't know whether it's deliberate.

### Big Five's Read Track check

Big Five's 1980-81 loaders check that each of several tracks is as long as on the
original disk, by Read Track, which no sign above sees. Measured first on Attack
Force v3.0's HFE (GitHub issue #56; now in `ira/big-five-hfe/`), a single-sided Model I/III
dual-boot disk: FM sector 0 and MFM sector 1 on cylinder 0, five FM sectors of
512 on cylinders 1, 2 and 4-19, and the serial-number track, cylinder 3, with one
FM sector of 1,024 and one of 256.

- **The check.** Once the load reaches track 11, the Model I loader (at
  B200h-B380h in memory when the check ran) stores E4h (Read Track) in its own FDC
  command byte at B34Ah, which was Read Sector, and Read-Tracks cylinders 11 down to 4
  into ROM, so only the byte count in DE is kept. It compares the eight counts
  with eight words loaded from cylinder 3 sector 1 at offset ABh (to A4ABh):
  `SBC HL,DE`, negated if negative, then the high byte must be 0 and the low
  below 6. So each count must be within 5 bytes of its entry.
- **This disk's table** is 3120 3118 3117 3120 3119 3119 3119 3120, so a count
  passes on every track only from 3,115 to 3,122. The HFE's turns of those
  cylinders are 99,752-99,840 cells, or 3,117-3,120 FM bytes, and pass. 3,125
  (300 rpm exactly), 3,136 (a DMK of 0x1900) and 3,200 (0x1980) all fail.
- **On failure it destroys the disk.** It stores F4h (Write Track) in the
  command byte, patches its copy loop at B364h from `LD A,(BC) / LD (DE),A` to
  `LD A,(DE) / LD (BC),A`, and formats tracks 1 to 19 with ROM bytes. In our
  emulator that's 19 Write Tracks; in trs80gp the DMK's cylinders 1-19 lost their
  sectors on a Model I, and cylinders 1-16 were rewritten by frame 1,000 on a
  Model III. The Model III boot does the same Read Tracks (11 down to 4) and Write
  Tracks in our emulator; its loader wasn't traced.
- **What it takes to boot.** The check passes only on an image that records a turn
  within a few bytes of the original's: an HFE, or a DMK whose track length is
  that turn (see "DMK track length"). Booted in our emulator and in trs80gp, on a
  Model I and a Model III, the HFE and a DMK of 0x18DF (3,119 FM bytes) reach the
  game, and a DMK of 0x1980 fails.
- **The other Big Five disks** (another Attack Force v3.0, Galaxy Invasion v3.0,
  Super Nova v3.0 and three Robot Attack v1.0, HFEs from Ira for issue #56, in
  `ira/big-five-hfe/`) all carry the same check. The second Attack Force has the
  same loader and table as the first. The 1981 loaders, on the other five, run at
  4600h: the Model I copy (cylinders 1 and 2, sector 1, entry 466Dh) starts once
  the load reaches track 18 (12h) and Read-Tracks cylinders 13 down to 6, and the
  Model III copy (cylinders 3 and 6, sector 1, entry 4662h) starts at track 30
  (1Eh). The comparison is the same code with the same tolerance (`CP 06h`), and
  so is the Write Track over tracks 1-19. These disks have five FM 512-byte
  sectors per track and the serial-number track on cylinder 4, whose sector 1
  holds the table at offset ABh. Cylinder 5 is unformatted.
- **Each disk has its own table**, which is what the check is for. The 16-bit
  counts, and the window that a single length must fall in to pass all eight:

  | Disk | Table | Window | Turns (FM bytes) | DMK from HFE |
  |---|---|---|---|---|
  | Attack Force (both) | 3120 3118 3117 3120 3119 3119 3119 3120 | 3,115-3,122 | 3,117-3,121 | 3,119 |
  | Galaxy Invasion | 3113 3116 3112 3114 3114 3114 3113 3114 | 3,111-3,117 | 3,110-3,117 | 3,113 |
  | Robot Attack, serial 0922… | 3113 3113 3113 3112 3114 3112 3113 3112 | 3,109-3,117 | 3,112-3,116 | 3,113 |
  | Robot Attack, serial 1101… | 3105 3104 3101 3105 3106 3102 3105 3105 | 3,101-3,106 | 3,100-3,109 | 3,104 |

  The turns are every formatted track's but cylinder 0, whose turn can be
  longer (3,184 on the second Attack Force). They differ from disk to disk by
  more than the tolerance (3,101 to 3,122), so no fixed length passes them all. Each
  disk's tracks agree well enough that the median turn falls inside its window,
  though the 1101… Robot Attack's window is only six values wide and its DMK's
  count is two from the top.
- **Two disks have the check turned off**: a Robot Attack (serial 0211…) and
  Super Nova have `RET` (C9h) in place of the first byte of the check's entry
  in all four copies of the loader, and 0xE5 filler where the table would be. The
  rest of the check is intact. They never Read Track and boot from any image.
  Whether that was done at the factory or by someone copying them is unknown.
- **Booted** (November 2026), each disk's HFE and the DMK made from it, on a
  Model I and a Model III, in our emulator and in trs80gp: every one reaches the
  game's title or attract screen with no Write Track, and trs80gp leaves every
  image unchanged. The DMKs that the converter made before this fix (0x1900, so
  3,136 FM bytes) fail on Galaxy Invasion and the 1101… Robot Attack, the two
  tried: 19 Write Tracks in our emulator, and cylinders 1-18 rewritten by
  frame 1,200 in trs80gp, on both models. (trs80gp then hangs, so a run of
  more frames is killed before it saves the image.)

## Leftovers from earlier formats

Disks were often formatted more than once. When the later format covers fewer
cylinders than the earlier one, or a copier formats only the cylinders it
copies, the cylinders past it keep the old format and whatever was written on
it. They're outside the file system (past the GAT's cylinder count, or CP/M's
tracks), so their errors damage no file, but `sectors --bad` lists them. Most of
what was left in Ira's `sectors --bad` run (`ira/odderrors-420/`) is this.

**The filler names the formatter.** Measured on `telanoc/`, whose disks were
each formatted by their DOS on real hardware: DOSPLUS 3.5 and DOSPLUS IV fill
new sectors with 0x6C in both densities; LDOS 5.3, LS-DOS 6.3, and MultiDOS 1.7
with `6D B6` repeated in double density and 0xE5 in single density; TRSDOS 2.3
and CP/M 1.4 with 0xE5; and TRSDOS 1.3 with 0xE5 ending in `(c) 1980 Tandy  `,
like the protection track above. The blank LDOS, LS-DOS and TRSDOS 6 disks in
`simple/trs80gp/formatted/` have `6D B6` too. Other DOSPLUS versions differ:
the free cylinders of most DOSPLUS 3.1, 3.3 and 3.4 disks in the collection
hold 0x00 or 0xE5. DOSPLUS 3.5 numbers double-density sectors 0-17 in a 3:1
interleave, and DOSPLUS IV in 2:1.
An IBM PC-DOS 160K format is eight 512-byte sectors numbered 1-8, filled with
0xF6, 654 bytes from one ID to the next (an 80-byte gap 3).

The leftovers in `ira/odderrors-420/`:

- **`CLOAD Magazine Issue 58 [Set 3]`**, cylinders 35-39: LDOS 5.1 on 35
  single-density cylinders (GAT 0xCC is 0) over a 40-cylinder double-density
  disk of the *TRS-Link* magazine. Its sidecar in `ira/oddity2/` (the same image)
  describes it. The six errors on cylinder 35 are where the single-density
  sector 7 of cylinder 34 was written over the old track, ID and all.
- **`Dunjonquest Hellfire Warrior v2.1 [Original]`** (Sets 1 and 2), cylinders
  35-39: TRSDOS 2.3 on 35 single-density cylinders, over a PC-DOS 160K format
  (0xF6 filler, 80-byte gap 3). Its ten CRC errors per disk are dropped bits
  (0xF6 read as 0xF4, 0xE4, 0x76) and, on cylinder 37, bit slips that turn the
  filler into 0xED, 0xDB, and 0xB7: an old recording that nothing rewrote. The
  two images were read separately, but their cylinders 35-39 have the same
  layout, and their errors fall in nearly the same places: sector 8 of every
  cylinder, sector 3 of 35 and 36, sector 7 of 37, and sector 1 of 38.
- **`LOAD-80 Issue 023`**, cylinder 40: DOSPLUS 3.4 on 40 double-density
  cylinders (GAT 0xCC is 5). Cylinder 40 is single density with nine sectors,
  numbered 0 and 2-9: the usual 2:1 order with sector 1's slot gone and the rest
  spread evenly. They hold 0x00, three of them with a few bits set. Who wrote it
  is unknown.
- **`Data Base Management System (Condor)`** (CP/M, double-sided), cylinders
  40-41 on both sides, **`SuperScripsit v1.1.0 [M3][Set 3]`** (TRSDOS 1.3),
  cylinders 40-41, and **`Xenos [Set 3]`** (TRSDOS 1.3), cylinders 40-42:
  0x6C filler, sectors 0-17 in DOSPLUS 3.5's 3:1 interleave. So these were
  blanks formatted by DOSPLUS to 42 cylinders, and a 40-cylinder disk was then
  copied onto them. (Xenos's cylinder 42 is an imaging artifact; see the next
  section.)
- **`WordStar with MailMerge v3.0 [Disk 2 of 2]`** (CP/M), cylinder 40, and
  **`TASMON v2.12`**, cylinders 35-39: `6D B6` filler, sectors 0-17, an
  LDOS-family format. TASMON's disk has been through at least three formats:
  that one, a double-density 1-18 format (with deleted marks on most of its
  tracks) left on cylinders 3, 4, 6, and 28-34, and the single-density 10-sector
  tracks that hold TASMON now, with a lone sector 0 on cylinder 0. `info` says
  "Unknown DOS with 2 files".

The last two groups have complete tracks numbered 0-17 next to the disk's 1-18
tracks of the same density and sector size. `FloppyDiskGeometry` used to give
each track the union of its numbering and its neighbors', 0-18 here, so
`sectors` reported their sector 18 as missing: 15 reports on five disks, and
none anywhere else in the collection. Now a track joins a sector-number group
only if its numbering fits inside the group's (as a damaged track's does), so
these tracks get a group, and a table in the map, of their own.

## Tails past the disk's end

Many images have cylinders past the end of the disk: an imager that read a
fixed number of tracks, a drive that kept reading after its last cylinder, or
the leftovers above. `FloppyTail.ts` (`analyzeFloppyTail()`) decides which of
them provably aren't part of the disk, and `trim` drops only those. The rules
are Ira Goldklang's (GitHub issue #47), whose governing rule is to err on the
side of leaving an image alone, and never turn a good image into a bad one. A
tail cylinder can go only if all of these hold:

1. **The DOS's own records put it past the end** (`findDosDiskSize()`), and no
   file, directory, free granule or boot sector pointer is on it. The records:
   GAT byte 0xCC on the LDOS line, trusted as described in "GAT bytes
   0xCB-0xCD" and checked against the media block where there is one; 0xCC on
   DOSPLUS 3.x and 4.0; TC in slot 0 of a NEWDOS/80 system disk's PDRIVE table
   (`readPdriveTable()`, which looks on cylinder 1 when cylinder 0's sector 2
   is blank; plus the opposite-density cylinder 0 that TC doesn't count), checked
   against the decoded SPT, GPL and lump count; MultiDOS 1.x and 2.00's GAT
   bytes 0xCC and 0xCD, in whichever form agrees with the layout on no more
   cylinders than the image's (see "Writing MultiDOS"); and the fixed 35 cylinders of
   TRSDOS 2.x (or the GAT's, if it covers more, as on a ZAPped disk) and 40 of
   TRSDOS 1.x (whose GAT is zero past its end, so free bits there mean
   nothing). The GAT must not use a cylinder past that end. Every other DOS,
   CP/M, and a disk that names no DOS has no proven size, so nothing goes.
2. **Each track is a re-read or unformatted.** A re-read's readable IDs all
   name the same earlier cylinder, which is in the image on the same side with
   its own IDs, and every sector reads the same as that cylinder's (data, CRC
   state and data mark). Unformatted means no ID with a good CRC. A tail
   formatted like the disk's last cylinder stays even when it holds only
   filler (Ira's decision); one formatted another way stays for review, since
   an earlier format may have left data there; and one whose IDs name another
   cylinder without matching it (an 80-track read, say) stays too.
3. **It's part of an unbroken run to the end of the image.**
4. **No sign of copy protection** (see "Copy protection signs") on its tracks,
   counting Tandy's protection track even as TRSDOS 1.1's FORMAT writes it,
   and none on the disk that isn't about tracks (a directory mismatch, limited
   backups). IDs naming another cylinder don't count on a re-read. A tail of 7
   or more cylinders goes to a person instead.
5. **On a double-sided image, both sides qualify.**

`repair` uses the same screen for the whole disk (`findBlockingProtectionSigns()`):
any sign that counts as protection refuses it, except IDs naming another
cylinder when every track with them is a re-read past the proven end.

**What the collection showed** (November 2026, all 1,745 floppy images in the
regression suite):

- A plain `trim` used to change 119 of them and now changes 4: `XR-1 Control
  Software` (cylinder 41, unformatted, after a Tandy protection track that
  stays), `Xenos [Set 3]` (cylinder 42, a re-read of 40; 40-41 are another
  format and stay), `BFBDEM ... [Original]` (36-39, unformatted; 35 is
  formatted like the disk and stays), and `NEWDOS-80 v2.5 ... [DD][Set 3]`
  (cylinder 41, unformatted, past the 41 that its PDRIVE table on cylinder 1
  gives).
- 18 of the 119 lost cylinders that were inside the disk. The VS-100 and
  Talker disks (TRSDOS 2.x, 35 cylinders) went to 18, because their GAT marks
  18-34 used with no file owning them; three `LOAD-80` DOSPLUS 3.3 disks (0xCC
  says 35) went to 28 or 30; `Macro-Mon` (DOSPLUS 3.3) to 23; `SuperCop`
  (NEWDOS/80, PDRIVE TC=40) to 35; four Infocom NEWDOS/80 disks, whose
  PDRIVE tables give 41 cylinders, to 40; and two NEWDOS/80 disks whose
  tables are on cylinder 1 (`qb-games2-flippy-games1.dmk` and `Col 3 - 035`)
  to 40.
- Of the other 98, 35 keep their tail (24 because it's formatted like the
  disk; the rest for another format, IDs naming another cylinder, a tail of
  17 cylinders, or a protection track), and 63 have no proven size (20 name
  no DOS; 11 NEWDOS/80 disks have no PDRIVE table that we can read, or one
  that describes another layout; NEWDOS 2.1-3.0, MultiDOS, BFLOADER, DoubleDOS, UltraDOS and
  others record none that we know of).
- `TRSDOS v6.02.01-AR ... [Original][Set 5]` has a cylinder 40 whose IDs name
  cylinder 42 and whose data matches neither 38 nor 39, so it isn't a re-read
  by rule 2 and stays, though Ira's list counts it as one.
- 85 floppies have signs that refuse a repair. On 62 of them the disk was
  already read-only for other reasons; the other 23 (13 with the Tandy
  protection code, 3 with TRSDOS limited backups, and one or two each of
  Tandy overlays, renumbered sectors, hidden sectors, mixed density, FA marks,
  a directory mismatch and IDs naming another cylinder) were writable or
  repair-only, and a repair could have changed them. Which disks `check`
  calls writable is unchanged (705).

## Damage and imaging artifacts in Ira's sectors run

The rest of `ira/odderrors-420/`:

- **`NEWDOS-80 Patches for AJ v6.0a Mods`**: cylinder 39 is damaged. There's a
  signal all the way around, but it decodes only as bit-slipped `6D B6` filler
  (0xDB, 0xB6, 0x6D, 0x36), with five IDs in its first two-thirds, two of them
  followed by data with bad CRCs. Three of the missing sectors belong to
  `ZAPM3/JCL`.
- **`SuperScripsit v1.00.01 [M4][Set 03]`** (TRSDOS 6.2): cylinders 40-41 hold
  `6D B6`, formatted along with the rest. The GAT's 0xCC is 8 and its
  allocation table covers 43 cylinders, but the media block says 40 (0xFC is
  0x27), and the image has 42. Cylinder 41 is weak for about a third of a turn:
  six of the IDs there have bad CRCs, five of them with the cylinder byte read
  as 0x28 (bit 0 lost), and five have bad data CRCs. No file is there.
- **`Make-80 v1.2 [M1][Set 2][Disk 1 of 2]`**: a 35-cylinder single-density disk
  imaged in an 80-track drive that stepped once per track, so the image has 70
  tracks. Track 2*n* holds cylinder *n* (track 1 holds cylinder 1 too, and track
  3 one sector of it), and the odd tracks hold the noise between tracks. Four
  odd tracks near the hub pick up a few IDs of the cylinder before them, which
  make 40 of its 57 errors, and track 3 makes 9 more. `info` says "Unknown DOS
  with 1 file". The disk was once
  formatted with 80 cylinders, and some of that survives between the wider
  40-track tracks: track 9 is a whole single-density track whose IDs say
  cylinder 9, and track 8 ends with a sector of cylinder 8 where cylinder 4's
  sectors 2 and 6 should be. Six of the even tracks also end with a second
  copy of their first sector, cut off by the end of the track, which the reader
  used to take over the good one (see "An IDAM pointer can point past the end
  of its track").
- **`LOAD-80 Issue 023`**: cylinder 40's IDAM table, after its nine
  single-density pointers, has nine double-density ones copied from cylinder 39's
  table (offsets 0x0CB5 to 0x1765), which point into the single-density
  sectors. The imager didn't clear the table between tracks. Their ID CRCs fail,
  so the readers ignore them.
- **`Xenos [Set 3]`**: track 42 of its 43 is cylinder 40 again. Its IDs say
  cylinder 40, and it matches track 40 except for one byte before the first
  gap. `FloppyDiskGeometry` takes it as cylinder 42.

**Stale IDAM pointers.** `Modem-80 v3.0 [Set 1]` and `[Set 3]` and `Variable Finder` (Kim Watt's file
transfer disks) have, on 22 tracks each, eight double-density pointers (0x0E0B to 0x1765) after the ten
single-density ones, like `LOAD-80 Issue 023` above. None is at an 0xFE byte: they point into the data of the
real sectors. The reader still lists them (their ID CRCs fail, so nothing reads them), but the test for a data
field that runs into the next sector's ID (`sectorOverlappedByData`) doesn't count a pointer that isn't at an
ID address mark. Counting them made the directory track unwritable and took every free granule on those
tracks out of use.

## Imaging artifacts that look like damage

(A track that holds two good copies of a sector number, with valid CRCs and a data field that fits, is
different: the DMK reader keeps one copy for reading, but refuses to write that sector, since a drive may
return either copy. See "Duplicate sectors" in `FLOPPY_TODO.md`.)

Five more artifacts from Ira's DMK repair work (GitHub issue #48), besides the stale IDAM tables,
noise IDs, re-reads, 80-track stepping and pointers past the track end above. Each leaves a sector
missing or bad in the image, but says nothing about the disk, which reimaging may well read
cleanly. `findImagingArtifacts()` (`ImagingArtifacts.ts`) recognizes three of them, `sectors
--bad` and `disk check` label them, and `info --report` lists them (report version 8). They stay damage to the image: `check` still reports the files
they spoil, and whether a disk may be written doesn't change. The other two never show up as damage
in our readers. Positions below are logical bytes from the start of the track, counting a doubled
single-density byte once.

- **A read that began late.** cw2dmk before version 4.6.0 could start reading a track some way past
  the index (its ChangeLog for 4.6.0: missing data between the index hole and the start of the read,
  "occasionally dropping of entire sectors"). The track's first sector is then missing, and all the
  other IDs sit earlier than usual by the same amount. That shift is what tells it from damage: an
  ID that can't be read leaves the others where they were. Found on four tracks of three NEWDOS/80
  MFM 18 × 256 disks:

  | Disk | Track | First ID | Usual first ID | Missing |
  |------|-------|----------|----------------|---------|
  | `NEWDOS-90 (1990)(Warwick Sands)[M1][Original][Utilities Disk 2]` | 36 | 275 | 29 | 16 |
  | `newdos80/hustle_hscore_work_4-26-82` | 3 | 256 | 28 | 12 |
  | `NEWDOS-80 v2.0-Genie ...[80T][DS][DD]` | 14 side 1, 59 side 0 | 269, 265 | 10-13 | 11, 0 |

  The IDs are 330 apart, so on every one the missing ID would have been 55-74 bytes *before* the
  start of the read, and the track's last data byte is earlier by about the same amount (84 and 103
  bytes on the first two). Ira found the same on five NEWDOS-90 images, with first IDs at 244-285;
  only one NEWDOS-90 disk in the suite has it. The rule: exactly one of the track's usual sectors is
  missing, the IDs are evenly spaced (no gap over 1.5 spacings), and the first ID is at least half a
  spacing later than the median first ID of the disk's tracks of that density but less than one
  spacing into the track. Nothing else in the suite matches; the other late starts there (Defense
  Command, the VS-100 and Talker disks, Boss, BFBDEM) lose most of a track and are damage.
- **A read of exactly one revolution of tracks written longer.** The imager stopped after one turn,
  so every MFM track's bytes end at the same place and the rest of the track is 4E filler, and each
  track's physically last sector loses its last few dozen data bytes and its CRC, which reads `4E
  4E`. Ira's case is `Modem-80 v3.0 [Set 2]`, cut at about 6,145; the suite has only Sets 1 and 3,
  which don't show it. It has two others: `peter/Long and Loud! v2.11 ...[Original]` (40 tracks, cut
  at 6,124-6,137) and `peter/Col 2 - 010 - No Box - Dos+ Master [T27-1 T28-1]` (39 MFM tracks, cut at
  6,109-6,123; cylinder 0 is FM and whole). The rule: the last ID of a double-density track has a
  bad data CRC stored as `4E 4E`, and the filler starts inside its data; at least three tracks are cut
  that way within 64 bytes of their median; and no double-density track has a byte other than 4E
  more than 64 bytes past that median.
- **A converter's "00FF marker".** The stored data CRC is the CRC of the data as stored with its low
  byte inverted, which some converter writes for a sector that its source format marked bad. Then the
  CRC was made up and says nothing about how much of the data is wrong. On every one of the 11 suite
  disks with such a CRC, *every* bad data CRC is one (41 of the suite's 554 bad data CRCs), and by
  chance one would be once in 65,536. Their layouts are synthetic, as Ira says: MFM IDs 342 apart from
  47 (`Maxi CRAS ...[DP]` and `NEWDOS-80 v2.5 [DOUBLE DENSITY][Set 3]` have their bad sector at 389, the
  second slot), FM IDs 307 apart from 22 (`Super Utility + Copy Utility [Set 3]`, whose ten marked
  sectors are the decoy DIR/SYS cylinder 17 of its protection; see "Cylinders, sides, and
  allocation"). The others are PowerFILE Disks 1 and 3, `Model III Basic Course [Set 1][Disk 1 of 2]`,
  DupliCat v4.15, LOAD-80 Issue 023, `NEWDOS-80 v2.0 [M4P][Hacked for 4P][Set 1]`, and two of the
  `simple/` disks with deliberate CRC errors (`ldos-5.3.0-ssdd-crc-boot-sector`,
  `trsdos-6.2-ssdd-crc-weird-version`), whose origin isn't recorded. Ira's cases, Network 3 Disk 1
  and Nightwalker, aren't in the suite. No converter whose source we have writes it: cw2dmk, xtrs,
  sdltrs, samdisk, HxC and trs80gp don't, and ours inverts bit 0 (`pushCrc()` in `TrackStream.ts`),
  so its bad CRCs aren't mistaken for markers.
- **A garbled ID decoded from past the index** of a read longer than one revolution: a bad ID CRC, no
  data field, past about 3,125 FM bytes, and the same bytes on every track of the read. Ira's case is
  `GRAFPAC-80 [Set 1]`, `FE 02 DA 37 6F C5` on cylinders 2-4, which isn't in the suite; `French
  Teacher #1 ...[Set 2]` has it on all its tracks (cylinder 32 sector 11, cylinder 9 sector 66 and
  cylinder 13 sector 22, at 3,135-3,160 of 3,200). Our readers already ignore it, since an ID with a
  bad CRC is no part of a track's layout, can't replace a good copy of a sector, and isn't a
  protection sign, so `sectors --bad` and `check` never report it.
- **MFM sync bytes stored as 14, 15 or A9 instead of A1**, in the first of the three before an ID.
  The CRCs still use A1 × 3, which is what the controller saw, and our DMK reader always uses the
  constant (`initialCrc()`), so these sectors read cleanly. In the suite: three Cornsoft disks
  (`peter/Cornsoft-Brix-Development-newshell2-bath3` and `bath4`, `diffs/Cornsoft-Micro-SynthDev-newshell-bath6`).

The three rules fire on 16 of the suite's 1,749 floppies (4 late starts on 3, one-revolution reads on
2, converter markers on 11). `check` runs on 15 of them and finds damage on 9, which the artifacts
explain in whole or in part. Across the suite it calls 705 floppies writable and finds damage on 181,
before and after the labels, with no finding changed on any disk.

### Free space the image lacks

A lost sector in free space damages nothing, but a write there fails: the writer writes every sector
of a file's granules, and `SectorOverlay.writeSector()` refuses a sector with no ID, no data field, or
the wrong size (a CRC error in the data doesn't matter, since the write replaces it). A DMK sector whose ID
field has a CRC error can't be written either: the write leaves the ID alone, and a drive never finds such a
sector, so the new data would be lost to the real machine. Nor can a DMK sector be written if its data field
runs into another sector's ID, since writing all its bytes would destroy the next sector (issue #248). Such a
sector reads with a CRC error. Some were formatted short, for the WD1771's
non-IBM reads (see "Short sectors in free space" and "VTOS 3.0's mini-sectors"). A few disks have one that
isn't good at the non-IBM length either, such as `50VFRED` (68/1); there the read of the original disk may
have slipped and lost bytes partway through. An HFE can't have that problem, because its reader
ignores an ID inside a sector's data, so the second sector counts as missing. So the allocator skips any
free granule with such a sector (`findUnwritableGranuleSectors()`, the same test), and `check` notes
them (`free-but-missing`, a note, so writability doesn't change). A new file's directory entries skip such a
sector of the directory in the same way (`chooseDirSlots()`); one in the GAT or the HIT makes the disk read-only,
since every change writes them. The GAT keeps the granules free: the disk
itself may well have the sector, as with the late starts above, and the DOS would never use a granule
we marked used. `repair --mark-missing-used` marks them used anyway, for an image that will be used
as it is. `free`, `info` and `map` count them apart from the free space, with the granules past the
disk's end (below), using the same `findUnusableFreeGranules()`, so their free count is what the
allocator can use (apart from NEWDOS/80's existence table and PDRIVE lump count, which they still
count as free). The note counts only granules inside the disk's proven size (see "Tails past the
disk's end"), since TRSDOS 1.3's GAT is zero past its 40 cylinders, so an unformatted tail looks free.

Measured on the suite (November 2026): 34 disks have some, 11 of them writable, and writability is
unchanged on all 1,760 (823 writable before and after). The Genie disk in the table above lacks two
(its late-start sectors 14/1/11 and 59/0/0); a 40 KB add there used to fail at save time. The largest
writable one is `Macro-Mon (1981)(Jake Commander)[M3]`, a DOSPLUS 3.3 disk with 33 of its 68 free
granules on garbled cylinders; a 35-granule file now fits, and a 36-granule one is refused up front.

Under the overlay, every writable image format's `writeSector()` throws when it can't make a write: a
sector the image doesn't have, an ID with no data field, data of the wrong size, or a write-protected
image (`SectorWriteErrors.spec.ts`). DMK and JV3 used to log a warning and drop a write to a missing
sector, which let an overlay that committed to the wrong positions look as if it had worked; DMK also
padded or cut data of the wrong size, and DMK and JV1 wrote to an image mounted write-protected. The
emulator's controller checks write protection and finds the sector first, and turns an error into a
write fault.

### Free space past the disk's end

The allocator also never gives a file a granule with a sector past the disk's proven size
(`findTrsdosProvenCylinderCount()`, from `findDosDiskSize()`), under any rule set; where no size is
proven, every cylinder of the image counts. Only TRSDOS 1.3 needs it: its GAT is zero past its 40
cylinders, so a tail's granules look free, and when the tail has sectors the image-holds-it test above
doesn't stop them. Every other DOS's GAT marks cylinders past its end used, and `findDosDiskSize()`
refuses a size with free space past it, so no other suite disk has free granules outside its size.

Measured on the suite (November 2026): 20 TRSDOS 1.3 disks have cylinders past 40, and 18 of them
have a proven size (a corrupt one and a Model II IMD don't, since their GATs use cylinders past 40). On
15 the image lacks the tail's sectors, so the allocator already skipped it. On three it has sectors, and the disk is writable, so the writer could have used it:
`TRSDOS v1.3 (1981)(Tandy)[Rev 1981-07-01][80T]` (cylinders 40-79, 240 granules), `SuperScripsit
v1.1.0 ... [Set 3]` (40-41, 10 granules) and `Xenos ... [Set 3]` (40-42, 15 granules). `trim` keeps
all three tails as leftovers of an earlier format that may hold data, except Xenos's re-read 42. On
Xenos a 2 KB add went to cylinder 41, its smallest free run; on the other two a small file stayed
inside, but a large one would have run into the tail. Writability is unchanged on all 1,773 disks.

## TRSDOS 2.3B

Measured on `trsdos-2.3B-sssd.dmk`, which boots on an emulator and calls itself
2.3B. Nothing online documents the revision; the only outside trace is the
NEWDOS/80 PDRIVE flag `M`, "TRSDOS ModI 2.3B or higher or ModIII read", which
says other DOSes needed a special mode for its disks.

- **No BOOT/SYS or DIR/SYS directory entries.** The system files sit at DEC n
  for SYSn (0x00-0x06, with SYS8 wrapping to 0x20), which is standard 2.3's
  layout shifted two slots earlier: 2.3 puts BOOT/SYS at 0x00, DIR/SYS at 0x01
  and SYS0 at 0x02. Every entry's extent matches that file's extent on a normal
  2.3 disk, so the names are correct, and no entry points at the directory
  cylinder. The SYS7 slot holds a second SYS5 entry with an identical extent,
  but its HIT byte is 0, so it isn't listed (see the HIT).
- **The boot code doesn't use the directory.** 2.3's boot sector reads directory
  sector 4, entry 0 (SYS0's fixed slot), checks only the in-use bit, and follows
  the extent: `3A 02 42 57 1E 04` (`LD A,(4202h)`, `LD D,A`, `LD E,4`). 2.3B's
  reads SYS0's load records straight from cylinder 0 sector 5: `16 00 1E 05`.
  Only the first seven bytes of the two boot sectors agree, which makes that a
  clean fingerprint.
- **GAT byte 0xCB is 0**, so the name comes from the boot sector
  (`hasTrsdos23BBootSector()`). The GAT still marks the directory cylinder
  fully allocated, which is what actually protects it.
- **GAT byte 0xC0 is 24h**, Tandy's own 2.3B marker: TRSDOS 2.7 and 2.8's COPY
  and DIR (`SYS15.SRC`, `SYS21.SRC`, and `DISK.EQU` in Tandy's source) take 24h
  there on a single-density disk that isn't 2.7SD to mean 2.3B, and anything
  else to mean 2.3; 2.7 and 2.8's own FORMAT writes 27h. Ira's 2.3B image (RS
  26-0310) has `24`, then zeros through 0xCD, then `E0 42` at 0xCE-0xCF; five
  2.3 originals have 0xFF in 0xC0-0xCA. Not used by our decoder yet; a writer
  must leave it alone. (Ira, #58.)

So the DOS never needs BOOT/SYS or DIR/SYS entries: the directory is reached by
absolute position from the boot sector's byte 2, and those entries are
bookkeeping. The consequence for decoding is that a 2.3B system disk has hashes
only for its SYS and user files, and a 2.3B *data* disk has no directory entries
at all until a file is written, which leaves nothing for the HIT check to
confirm. Such a disk is read when the boot sector vouches instead: it's 2.3B's,
its byte 2 names the candidate's directory cylinder, and the GAT passes the
strict check (`isSparseTrsdos23BDirectory()`). The same rule reads a data disk
with only one file, which has a single hash hit where the floor is otherwise
two.

Measured on a data disk that 2.3B's FORMAT made on a 35-track blank, then the
same disk after 2.3B copied files to it and killed one (Ira, #58):

- **The boot sector** is the system disk's except byte 216 (`EB` where the
  system disk has `00`), so it carries the same `16 00 1E 05` and `00 FE 11`.
  Cylinder 0 sectors 1-9 are `E5` fill.
- **The GAT**: `FD` for cylinder 0 (the boot granule), `FC` for every other
  cylinder but the directory's `FF`, `00` past the last; the lockout table from
  0x60 is `FC`; 0xC0 is `24`, 0xCB-0xCD are `00`, 0xCE-0xCF are `E0 42`, and the
  name and date are "DATA" and the date FORMAT was given. The HIT is all zeros and so are the
  directory sectors.
- **Placement**: user files go in entries 2-7 of each directory sector, as on
  2.3, never in entries 0-1, which stay empty although 2.3B has no BOOT/SYS or
  DIR/SYS to put there. Byte 0 is `10`, bytes 1, 2, and 4 are `00`, both
  password hashes `96 42` (blank), no date. KILL zeroes the whole 32-byte entry
  and the HIT byte, and the slot is reused. The example, `SAMPLE/SRC` of 16,744
  bytes, written by 2.3B's COPY: `10 00 00 68 00 53 41 4D 50 4C 45 20 20 53 52
  43 96 42 96 42 41 00 00 2D FF FF FF FF FF FF FF FF`, where the extent `00 2D`
  is cylinder 0, granule offset 1, and 14 granules, in 2.3's granule count
  encoding.
- **The AUTO field** at GAT 0xE0 is `0D` followed by spaces (0x20) on a fresh
  data disk, not `FF` as on 2.3. Bytes 0xC0-0xCF are as above and stay as they
  are.
- **The sector count (bytes 20-21) counts only full sectors**, as on 1.3 and
  2.7, not as on 2.3. 2.3B's DIR lists `SAMPLE/SRC` (count `41`, EOF `68`) as 66
  records with EOF 104, and the file's only `1A` is at offset 16,743, so it's
  16,744 bytes; read with 2.3's rule it would be 16,488 and end mid-line. The
  same file on the RS 26-0310 system disk has the same count and EOF. So sizes
  on a 2.3B disk use `Trsdos.lastSectorIsCounted`.

### TRSDOS 2.3B on a 40-cylinder disk

2.3B's FORMAT writes 35 cylinders whatever the drive has. Measured in the emulator: TRSDOS v2.3b
(RS26-0310) in drive 0 on a Model I, a 40-cylinder single-density blank in drive 1, `FORMAT :1`
("VERIFYING TRACK 34, SECTOR 09"). Cylinders 35-39 kept the format they had before, and FORMAT left
both their GAT bytes and their lockout table bytes at 0x00, where every one of its own cylinders has
the high bits set (0xFC, the directory's 0xFF). So on a 40-cylinder image of such a disk, the bytes
past cylinder 34 aren't free space and aren't a different granule count: they're past the format.

Three disks in Ira Goldklang's archive are like that: `RSBasic Compiler v2.4 (1981)(Ryan McFarland
Corp)` [M1][Disk 1][Program], [M1][Disk 2][Runtime] and [M3][Set 1][Original]. On the first two
cylinders 35-39 are single-density tracks of `E5`; on the third they're 18-sector double-density
tracks from an earlier format, which still hold data. The other four RSBasic 2.4 sets, imaged at 35
cylinders, have the same GAT up to cylinder 34.

`TrsdosGatInfo.trsdos2FormatEnd()` finds that shape: more than 35 lumps, and every lump from 35 on
0x00 in both tables. The strict GAT check then stops at cylinder 35, and under TRSDOS 2.x's rules
`findDosDiskSize()` gives 35 cylinders and doesn't count the free granules past them, as for the 1.3
layout, so the writer never allocates there. With the disk in drive 1, 2.3B's DIR counts the same free
granules as `free` does, and none past cylinder 34. A disk ZAPped to more cylinders has the high bits
set on them and is sized by its GAT as before.

### Writing TRSDOS 2.3B

The write rule set is `TrsdosRuleSet.TRSDOS_2_3B` (CLI name `trsdos-2.3b`), on the
TRSDOS 2.3 layout. It follows 2.3's rules (no file dates, blank password hashes,
entries 2-7 of each directory sector, KILL zeroing the whole entry) with two
differences: the sector count leaves out a partial last sector, and the AUTO
field is padded with spaces. The writer takes the count's form from the decoded
disk (`trsdosCountsLastSector()`), so what it writes reads back at the same
size, and it leaves GAT bytes 0xC0-0xCF alone. Creating and formatting 2.3B
disks isn't supported yet, since we have no template for one.

### Writing TRSDOS 2.3A

TRSDOS 2.3A ("TRSDOS - DISK OPERATING SYSTEM - VER 2.3A", stored negated in SYS0 like 2.3's banner) is a revision
of Model I TRSDOS 2.3 found on Microsoft's and Tandy's Fortran-80 3.4 disks (RS 26-2200 and 26-2201). It is
written under TRSDOS 2.x's rules (`TrsdosRuleSet.TRSDOS_2`). Measured on Ira's nine 2.3A disks, all Fortran-80
system disks, and checked under TRSDOS 2.3A on a Model I (December 2026):

- **What changed from 2.3.** Compared with the system files of our TRSDOS 2.3 system disk, BOOT/SYS, FORMAT/CMD,
  BACKUP/CMD, SYS1 and SYS3 through SYS6 are byte-identical. SYS0 differs in five
  bytes: the "A" of the banner, and the same test in two places of the byte-write path (at 47FBh and 4869h, where a
  write that reaches the end of the file decides whether to move the EOF offset at FCB+8), `BIT 6,(IX+1)` / `JR NZ`
  becoming `BIT 7,(IX+1)` / `JR Z`. SYS2 differs in two bytes, a 16-bit constant that it compares a password hash
  with (61A2h in 2.3, 1547h in 2.3A). None of this touches the directory, the GAT or allocation.
- **Layout and entries.** TRSDOS 2.3's: 35 cylinders, single density, the directory on cylinder 17, GAT 0xCB `21`
  and 0xC0-0xCA `FF`, 2.3's boot sector (`3A 02 42 57 1E 04`, so not 2.3B's), BOOT/SYS at DEC 0x00, DIR/SYS at 0x01,
  SYS0-SYS5 in entry 0 of directory sectors 4-9 and SYS6 in entry 1 of sector 2. User files have bytes 1 and 2
  zero and blank passwords (`96 42 96 42`), and the sector count includes a partial last sector, as on 2.3.
- **Under the DOS.** A file the writer added to each of the nine disks was listed by `DIR :1` and read by LIST, and
  COPY to drive 0 gave a byte-identical file whose entry matched the writer's (`10 00 00 3B 00` with a count of 1
  for 59 bytes, `10 00 00 B8 00` with 12 for 3,000). FREE's granules matched our count before and after 2.3A's KILL,
  which zeroes the whole entry as 2.3's does. A file renamed and a file killed and added again by the writer were
  read the same way, and a name and AUTO command set with `label` were used at the next boot.

### Writing DoubleDOS

Percom DoubleDOS 4.2, 4.23 and 4.24 (Model I, double density) are written under TRSDOS 2.x's rules
(`TrsdosRuleSet.TRSDOS_2`); `ruleSetForVersion()` maps the family, whatever versions the name lists. Measured
on Ira's 14 disks and on data disks made by each release's own FORMAT (`DOUBLE FORMAT :1`), and checked by
booting DoubleDOS 4.2, 4.23 and 4.24 (December 2026):

- **Layout.** Cylinder 0 is single density with sectors 0-9; every other cylinder is double density with
  sectors 0-17. A lump is 10 sectors (two granules of 5), counted from cylinder 1 sector 0 and running across
  cylinder ends, so lump *n* starts at sector 10*n* of the data area. The directory is lump 17: cylinder 10,
  sectors 8-17, GAT first. GAT 0xCB is 0x21, 0xCC the lump count and 0xCD the cylinder count: `21 3D 23` on the
  35-cylinder disks (61 lumps), `21 46 28` on 40 and `21 88 4D` on the two formatted for 77 (one disk, a
  40-cylinder 4.2 data disk, has `21 05 42`). This is the one DOS whose lumps aren't cylinders and that
  isn't NEWDOS/80's or MultiDOS's, so `unsupportedLayoutMessage()` lets its family past the lump check; the
  writer's allocation already follows the decoded lump map.
- **Entries** are TRSDOS 2.x's: bytes 1 and 2 zero, no dates, blank passwords `96 42 96 42`, and a sector count
  that includes a partial last sector. The system files are DIR/SYS in DEC 0x00 (there is no BOOT/SYS entry),
  SYS0-SYS5 in entry 0 of directory sectors 2-7 and SYS6-SYS7 in entry 1 of sectors 0 and 1, all inside the slots
  TRSDOS 2.x's rules reserve. DoubleDOS's own COPY and BASIC SAVE put new files in entries 2-7 (15 of 15 in
  the tests).
- **KILL** under DoubleDOS clears byte 0 and the HIT byte and leaves the rest of the entry; the writer zeroes the
  whole entry, as TRSDOS 2.x does, and reuses a slot that DoubleDOS killed.
- **FORMAT** asks for a name, a date and the cylinder count (default 40). It leaves DIR/SYS as the only entry,
  every lump but the directory's free (120 granules on 35 cylinders), and fills the data sectors with `E5`
  (4.2 and 4.23) or `6D B6` (4.24).

## Cylinders, sides, and allocation

A cylinder is one head position, holding one track per side. The address mark
stores a cylinder number plus a side number, and both sides use the *same*
cylinder number, so an 80-track double-sided disk is 80 cylinders and 160
tracks. Everything TRSDOS calls a track number is really a cylinder.

On a double-sided disk:

- **Allocation sides are not media sides.** Which sides the DOS allocates is a
  property of how the disk was formatted, and it disagrees with the image in
  both directions:
  - *Double-sided media used single-sided.* The two Cornsoft disks and `DS023`
    are double-sided images whose GATs have 3 granules per byte; read
    single-sided, every file is clean, and read double-sided, files break.
    Side 1 is leftover from an earlier format.
  - *Double-sided allocation imaged single-sided.* Cornsoft-Brix `bath3` and
    `F05 - Monas Main Disk 2` have 6-granule GATs on one-sided images, so their
    side-1 data simply isn't in the file.

  So allocation sides must come from the DOS, never from `geometry.sideCount`.
  Two signals prove double-sided allocation without knowing which DOS wrote
  the disk. One is a GAT byte with a clear bit above the single-sided granules
  (`0xC0` free on double-sided double density, against `0xF8` single-sided).
  The other is an extent whose granule offset is at least the granules per
  track: read single-sided, every file that starts on side 1 has one. That
  fired on 11 of the 34 double-sided images, including `ldos-5.3.0-dsdd.dmk`,
  whose GAT is `0xFF` throughout and so carries no signal (21 such extents).
  LDOS's GAT byte 0xCD has bit 5 set on double-sided disks too, but only on
  that line. When neither signal fires, the two readings place every file the
  same way, except where a multi-granule extent crosses from side 0. There, on
  the Cornsoft disks, `DS023` and `willus/fractl5.dmk`, the single-sided
  reading is the clean one: text files are 62-100% printable against 31-81%,
  and code files are CMD programs. So the decoder assumes one side unless
  something proves two.

  On the LDOS line the GAT's own record settles it either way (see "GAT bytes
  0xCB-0xCD"): in the whole collection the decoder never reads an LDOS 5, TRSDOS 6 or
  LS-DOS disk as one side when the GAT's side bit says two, and on the 11 two-sided images
  it reads as one side the bit says one (`willus/fractl5.dmk` among them). So the write
  gate takes a one-side reading as proven when the DOS is of that line and the bit agrees
  (`gatProvesSides()` in `TrsdosWriteGate.ts`). Other DOSes' bit isn't reliable, so they
  stay unproven.

  For any DOS, the second side itself can settle it (`secondSideShowsOneSidedUse()`).
  A DOS that allocates both sides formats both sides of a cylinder alike in one pass,
  keeps one directory, and puts files on side 1, so a one-side reading is taken as
  proven when side 1 is laid out differently from side 0 on most cylinders (density,
  sector range or size), when side 1 has its own BOOT/SYS entry where side 0 has the
  directory's first entry (a flippy disk: two one-sided disks, the back written with
  the disk turned over, so its IDs carry side byte 0), or when every sector of side 1
  holds one format fill (one byte or one pair, as `6D B6`) although every lump's GAT
  byte has the bits set that a two-sided reading would give side 1's granules. In
  the archive run this settled all nine two-sided images that were refused for it:
  six flippies (Chextext v1.0 Level 0, four Small C v2.1 disks, VTOS v3.0.1 Set 6;
  each back side decodes on its own as a clean TRSDOS 2.x or NEWDOS/80 disk), two
  with single-density side 0 and double-density side 1 (a TRSDOS 2.3 data disk and a
  NEWDOS/80 1.0 disk), and a full DOSPLUS 3.3 disk whose side 1 is `6D B6` throughout.
  No other two-sided image of the 574 changes.

  Reading one side as NEWDOS/80-style lumps can mimic two: on the TRSDOS 6
  double-sided disks (the TRSLink issues), six 5-sector granules per lump on
  one side reach the same directory sectors as six 6-sector granules on two,
  and every extent fits. DIR/SYS gives it away, because its extent names the
  directory's lump (20) and that reading puts the directory in lump 12. So
  when a directory has DIR/SYS, a reading that puts the directory anywhere else
  is rejected. That also rejects the leftover side-1 directory on `Super Dos
  [IRA334]`, whose DIR/SYS points elsewhere, and the short NEWDOS/80-style
  directory that dodged the bad sector on `03 -Assignments [T40S01]`. TRSDOS
  1.3 and 2.3B directories have no DIR/SYS, so they get no help from it; boot
  byte 2 would cover them. The one exception is a disk whose boot byte 2 names
  the candidate's lump, since that, not DIR/SYS, is how the DOS finds its
  directory. `Super Utility + Copy Utility (19xx)(Kim Watt)[M1][Set 3]` has
  18 cylinders, its directory on cylinder 3 (boot sector `00 FE 03`, a GAT named
  `NEWDOS30`, BOOT/SYS, DIR/SYS and SYS0/SYS with all three hashes matching),
  and a DIR/SYS whose extent still says cylinder 17, where every sector is 0xFF
  with a data CRC error: copy protection that moved the directory and left a
  decoy where it used to be. The rule applies to the 2.3 family only: the two
  `Graphics-90` disks are in the 1.3 layout, made by some other tool, with a
  DIR/SYS whose extent says cylinder 0 though the directory (Tandy filler, 16
  and 20 hashes matching) is on 17.
  Comparing the directory sectors' interleave on the two sides doesn't help:
  it's the same on every double-sided disk in the collection, including those
  whose side 1 is left over from an earlier format.
- **Whether the directory uses side 1 depends on the DOS.** LDOS uses the whole
  cylinder: the GAT and HIT are in sectors 0 and 1 of side 0, and every sector of
  side 1 holds directory entries. DOSPLUS 3.4 (`dospls34.dmk`) keeps the
  directory on side 0 and allocates side 1 of that cylinder to files: SYS10,
  SYS11 and SYS12 live there. DIR/SYS's own extent says which, 3 granules on
  `dospls34` against 6 on all three double-sided LDOS disks. The deleted marks
  agree (18 and 0 against 18 and 18), but the HIT can't tell them apart:
  `ldos-5.3-dsdd-80-tracks.dmk` has a two-sided directory with no entries on
  side 1 yet. (The Cornsoft disks also show a 3-granule DIR/SYS, but only because
  they don't use side 1 at all; see above.)

  Because the hashes tie, the decoder's size comes from DIR/SYS: among candidates that
  tie on the score, the one whose directory granules are exactly the granules of DIR/SYS's
  extents sorts first (`Trsdos.dirSysConfirmsSize`), ahead of the old rule that a
  directory which doesn't fill its lump wins. That puts a blank two-sided LDOS 5.3,
  TRSDOS 6.2 or LS-DOS 6.3 disk (whether `formatTrsdosDataDisk()` made it or the DOS did)
  on the whole cylinder, and DOSPLUS on side 0. Across the whole collection this changed
  the directory size of 33 disks and nothing else: no allocation side, directory cylinder,
  file count or check result. 13 are LDOS-line disks (two-sided, so DIR/SYS says the whole
  cylinder), one is MultiDOS 1.71S, and 19 are NEWDOS/80-style (2 to 6 granules, where the
  smallest size had won the tie). On all 19 the new size equals the HIT's own, from byte 0x1F
  and its highest column in use, so the disk's two records of the directory's size agree
  with each other.
- A GAT byte covers a whole cylinder. Double-sided LDOS at 18 sectors per track
  has 6 granules per cylinder, 3 per side, so a free byte reads 0xC0.
  Single-sided 1.3 reads 0x3F.
- **1.3's GAT** (*Model III TRSDOS Commented*, pages 9-10): 0x00-0x5F
  allocation, one byte per cylinder; 0x60-0xBF a "track existence table", one
  byte per cylinder, not the 2.3 family's lockout bit map; 0xCE-0xCF the master
  password hash; 0xD0-0xDF the disk name and date; 0xE0-0xFF the AUTO command.
  The book says an existence byte is 0xFF when the cylinder doesn't exist or
  was locked out as flawed, otherwise zero, and BACKUP does treat 0xFF as a bad
  cylinder. But FORMAT doesn't mark missing cylinders: the table is all zero on
  88 of the 97 1.3-layout disks, including the bytes for cylinders 40-95. (The
  rest are dual-boot disks and one other, with 2.3-style values there.) No
  1.3 disk in the collection has a locked-out cylinder, but 29 in Ira Goldklang's
  archive do; see "TRSDOS 1.3's flawed cylinders" below.
- Granule offsets run across the cylinder: offsets 0-2 are side 0 and 3-5 side 1.
  Sector order is side 0, then side 1, then the next cylinder — verified by
  17 files whose extents cross the side boundary and still decode cleanly.

### BOOT/SYS overlaps SYS7/SYS on LDOS 5.3.1

LDOS 5.3's FORMAT writes a BOOT/SYS entry of 5 sectors in one granule and marks
only granule 0 of cylinder 0 used (FORMAT/CMD's template at 6524H and the code at
62A2H in trs-80.com's LDOS 5.3.1 disassembly), as on `simple/trs80gp/formatted/m1-ldos-blank.dmk`.
But on all ten LDOS 5.3.1 Model I distribution images in `ira/all-dos/`, BOOT/SYS's
entry says 7 sectors in two granules (extent byte `01`), and SYS7/SYS's second
extent is cylinder 0, granule 1, which holds its 51st and last sector (cylinder 0,
sector 5). The GAT marks both granules used. So BOOT/SYS was grown after SYS7
took that granule, or the other way round; which file's data sectors 5 and 6
hold isn't settled (sector 5 starts with text, sector 6 with Z80 code).
`checkTrsdos()` reports a granule that BOOT/SYS shares on the boot cylinder as a
note, not damage: a writer that never allocates a granule any file claims, and
never frees one that another file still claims, leaves both files as they are.

### DIR/SYS's extent

DIR/SYS's directory entry describes the directory as a file, but no DOS finds the
directory through it: the directory cylinder comes from the boot sector and the
drive's table. So formatters can get the entry wrong and the disk still works.
Two do, on Ira's archive:

- David Goben's FFORMAT (198 disks, Computer News 80's and his own, 1989 to 1998). Its boot
  sector is its own (see "Boot sector code by DOS"). On 66 of the disks the GAT's
  version byte (0xCB) and byte 0 of the system sector are both 0x01, not a DOS
  version, and DIR/SYS's extent is right (`14 02` on one side, `14 05` on two).
  On the other 132 the GAT has 0x61, 0x62 or 0x63, and on 131 of those DIR/SYS's
  extent is `14 03`: four granules on a cylinder that has three, with a sector
  count (0x12) that is the directory cylinder's 18. The fourth granule is cylinder
  21 granule 0, which the GAT has free or which belongs to a file.
- RAPIDOS 2.0 (Model 4). Its FORMAT has the two sizes the wrong way round:
  one-sided disks get `14 05` and a sector count of 0x24, a two-sided disk's
  directory, and its two-sided system disk gets `14 02` and 0x12. On the six
  one-sided disks, granules 0 to 2 of cylinder 21 are free in the GAT or hold a
  file (REVERSIL/EXE on the RAPIDOS 2.0 and Games disks, LAZYS/MDL and TSUNAMI/MDL on Mandelbrot
  Set Explorer).

LS-DOS 6.3.1 and RAPIDOS 2.0 both show those granules free in FREE and hand them
out: under LS-DOS 6.3.1, `CREATE BIG/DAT:1 (LRL=256,REC=440)` on an FFORMAT disk
takes cylinder 21 granule 0 with the rest. So a granule past the directory that
DIR/SYS's extent reaches is DIR/SYS's only if the GAT marks it used and no other
file has it. Otherwise the granule map leaves DIR/SYS out of its owners, and
`check` says so in a note.

LS-DOS 6.3.1 reads and writes the 0x01 disks like its own and leaves the 0x01
where it is, so they are written by TRSDOS 6's rules. Nothing on them says which
release FFORMAT ran under, so they are named "TRSDOS 6 or LS-DOS 6".

FFORMAT writes the same version in the GAT and the system sector (01 and 01, 62
and 62, 63 and 63 on all but two of the 198). So the LDOS line's rule that the
system sector's version wins (see "Boot sector code by DOS") doesn't carry over:
where an FFORMAT disk's two disagree, something rewrote one later, and nothing
says which. Such a disk is named for both, as `High Resolution Picture Collection
92` (0x61 in the GAT, 0x63 in the system sector) is "TRSDOS 6.1 or LS-DOS 6.3".

### TRSDOS 2.x and the lockout table

TRSDOS 2.x's KILL frees a file's granules in the GAT and its allocator takes any granule whose GAT bit is clear,
whatever the lockout table at 0x60 says. Tested in the emulator on `SoftSide Magazine Vol 3 No 03 Issue 12
[Original]`, a TRSDOS 2.2 system disk whose lockout table is 0xFC for cylinder 0 and 0xFF for the rest (Super Utility
had copied it; " SUPER  UTILITY " is in the GAT at 0xF0), so the table marks every cylinder that holds a file locked
out: `FREE` said 0 granules, `KILL KIDNAP` made it 11, and `COPY COVER TO X1` put X1 on cylinders 8 and 9, which the
table locks out. TRSDOS 2.3 (`TRSDOS v2.3 (1979)(Tandy)[RS26-0310][M1][40T][Set 2]` in drive 0, the SoftSide disk in
drive 1, December 2026) did the same: 0 granules, 11 after `KILL KIDNAP:1`, and `COPY COVER:1 TO X1:1` put X1 on
cylinders 8 and 9. With that disk in drive 0, TRSDOS 2.2 put a copy on cylinder 2 of `Property Management System v3.3`
in drive 1 (lockout table all 0xFF) and counted 37 granules free there. So under TRSDOS 2.x's rules a lockout bit
counts only where the GAT marks the granule used and no file holds it, which is how FORMAT leaves a flawed cylinder or
one past the disk's end: deleting a file frees its granules, and a granule the GAT calls free can be given out. On
`Property Management System v3.3` that makes 47 granules free, not TRSDOS 2.2's 37: its GAT calls cylinders 32-39
free, and TRSDOS 2.2 knows only 35 cylinders.

### TRSDOS 1.3's flawed cylinders

1.3's FORMAT (SYS7, routine FORM at 0x5CBD) tries each track four times and, if it still won't
verify, puts 0xFF in the flaw table at GAT offset 0x60 plus the cylinder and counts it in
"nn Flawed Tracks". It leaves the cylinder's allocation byte at 0x00. BACKUP copies the
destination's flaw table into the new GAT and (by its code at 0x54F0) refuses a source that uses a
cylinder the destination has flawed, but it leaves the allocation bytes as the source has them.
Measured in the emulator under TRSDOS 1.3 (Jul 1, 1981) with the flaw forced in memory after FORM: FORMAT and BACKUP
with RE-FORMAT both wrote 0x00 for the cylinder and 0xFF in the flaw table. FREE shows the cylinder
as "Flawed", but COPY allocates on it all the same: a 20-granule copy onto a disk with cylinder 3
flawed took granules 0-2 of cylinder 3.

Ira Goldklang's archive has 1,442 disks whose boot sector starts `FE 11` (1.3's layout); 29 have a
flawed cylinder. On 26 of them the allocation byte is 0x00, as FORMAT leaves it. On three (LOAD-80 82-03 Disk 2 of 2, LOAD-80
82-10 [BACKUP] Disk 1 of 2, Trivia Challenge Disk 1 of 2) every flawed cylinder is also 0xFF in
the allocation bytes, and no other byte is: cylinders 32, 33 and 37-39; 32; and 30, 31 and 33. No
file is on them. Neither FORMAT nor BACKUP writes that, so something else did, but it does what a
lockout should: the DOS sees all six granules used and stays off the track. With a copy of LOAD-80
82-10 in drive 1, TRSDOS 1.3's COPY filled the disk around cylinder 32 and left it 0xFF.

Those two high bits are set, so the strict GAT check used to fail these disks and call the layout a
guess. It now takes a 0xFF allocation byte on the 1.3 layout as a lockout when the flaw table has
0xFF for the same cylinder (`TrsdosGatInfo.hasValidHighBits()`). Any other high bit still fails it.

A file can be on such a cylinder all the same. Two disks that Ira read for other people have one (40
cylinders, with cylinder 35 and cylinder 39 locked out). Clearing only the file's bits when it's killed would
leave 0xC0 or 0xF0, which is neither a lockout nor what the DOS writes, and the kill was refused for it.
`TrsdosWriter.isFlawLockout()` keeps the byte at 0xFF: the file goes, and the cylinder stays locked out.

### An older copy of a TRSDOS 1.3 directory

A 1.3 disk can hold an older copy of its directory on another cylinder, GAT and HIT included, as one of Ira's
raw reads does on cylinder 18. The two score the same until a file is killed, and then the copy has more
hashes. The DOS finds its directory through the boot sector's byte 1 (after a 0xFE in byte 0), so
`findBestCandidate()` takes the one that it names.

`Super Utility + v2.2 (19xx)(Breeze QSD)[M3]` has a copy on cylinder 39 from before SUPER3/CMD was killed,
and we used to read that one. With the disk in drive 1, TRSDOS 1.3 (Jul 1, 1981) lists only SUPER1/CMD and
SUPER2/CMD with 135 granules free, which is what cylinder 17, the one that the boot sector names, says
(January 2027, in the emulator).

## GAT bytes 0xCB-0xCD

LDOS added three bytes to the end of the 2.3 GAT, and TRSDOS 6 and LS-DOS 6
(LDOS's successors) kept them:

    0xCB   DOS version, BCD (0x51 = 5.1)
    0xCC   cylinders minus 35
    0xCD   bits 0-2 granules per track minus 1, bit 5 double sided,
           bit 6 double density, bit 7 data disk (TRSDOS 6 and LS-DOS only)

TRSDOS 6.2 and LS-DOS also describe the disk's whole geometry at 0xF5-0xFF; see
"The media block" below.

Other DOSes write 0xCB but not, or not reliably, the other two. Checked on all
213 decoded 2.3-family disks against each disk's cylinders, media density,
granules per track and (where extents or the GAT prove it) allocation sides:

| DOS | 0xCB | 0xCC and 0xCD |
|---|---|---|
| LDOS 5.x, TRSDOS 6.x, LS-DOS 6.3, DOSPLUS IV | 0x50-0x53, 0x60-0x63 | all fields right on all 71 (see below) |
| TRSDOS 2.1-2.3 | 0x21, even on 2.3; 2.3B writes 0 | both 0 |
| VTOS 3.0 | 0x30 | both 0 |
| VTOS 4.0 | 0x40 | LDOS's form: 0xCC right on the 40- and 42-cylinder 4.0.2 disks, 0 on a 4.0.1 disk imaged with 40; 0xCD's granules right on all ten, bit 5 clear on all (none allocates two sides), bit 7 set on the 4.0.1 disks |
| DOSPLUS 3.x, 4.0 | version | 0xCC right; 0xCD usually 0, sometimes 0x01 or 0x20 |
| NEWDOS/80 | 0x80, 0x82; 0x21 from 1.0 with DoubleZap 1.10 in single density | usually 0; 0x3F and 0x23 on the eleven Infocom disks |
| MultiDOS 1.x | 0x10, 0x17, 0 | both 0x28 |
| MultiDOS 2.0 | 0x17, 0xFF | LDOS-style, but `Bright-412` puts granules per *cylinder* (6) in bits 0-2 |

Two of those 71 aren't Logical Systems DOSes at all: the two 0x60 disks,
`DOSPLSIV.dmk` and `DOSPLUS4.dmk`, are DOSPLUS IV (its SYS0 banner credits
Micro-Systems Software, 1983), which writes the TRSDOS 6 GAT format. So the
question for these fields isn't "is this LDOS" but "does this disk use the
LDOS/TRSDOS 6 GAT", and 0xCB doesn't answer even that alone.

On those 71 disks every field checks out against the disk itself: the version
is plausible (5.0, 5.1, 5.3; 6.0 from DOSPLUS IV; 6.1, 6.2, 6.3), the density bit matches the
media, the granules per track give the granule size that decodes every CMD and
SYS file, and the side bit matches the allocation sides on all 71 (each proven by
one-sided media, a clear GAT bit above the side-0 granules, or a side-1 extent).
0xCC is the cylinder count the DOS formatted, and matches the lockout table on
the 70 disks that have one (the 8-inch LS-DOS `l2-631a.dmk` has 0xFF from
0x60 on); it equals the image's formatted cylinders on 70, and on `ldos-5.0.3-sssd.dmk`
the image has five more, blank (0xE5) and locked out, so the DOS never used them.

Outside the LDOS line the granules field is right on 9 of 64 disks, and the side
bit misleads in both directions: Cornsoft-Brix `bath3` (DOSPLUS 4.0) allocates
both sides with 0xCD = 0, and the Infocom disks claim two sides on one-sided
media.

0xCB alone doesn't identify the DOS. `newdos30.dmk`, a NEWDOS 3.0 system disk,
has 0x53 and then zeros, under a boot sector we don't recognize (`00 FE 11 31 00
42 21 43 42 CD C9 01`). That isn't NEWDOS 3.0's FORMAT: on Ira's bare disk it
writes `21 00 00`, and his NEWDOS 3.0 and NEWDOS+ 3.0 system disks have 0x21 too,
except one with this same boot sector, which he says is correctly labelled and
leaves unexplained (see "Boot sector code by DOS"). `ORCH80.DMK` is a 1980 Orchestra-80 distribution disk on an
UltraDOS data disk: its boot track says "ULTRADOS formatted diskette", and its
GAT has the ASCII text "U41" (UltraDOS 4.1) in 0xCB-0xCD where TRSDOS 2.3 writes
21 00 00. Read as LDOS fields that's version 5.5, 87 cylinders and two sides, on
a one-sided 35-cylinder disk. (UltraDOS 4.2's system disk, `ultdos42.dmk`, also
writes "U", 0x55, at 0xCB, followed by 05 01; there was no LDOS 5.5.) So trust 0xCC and 0xCD only
when 0xCB is 0x50-0x63 **and** the byte agrees with the media: the density bit matches, the
granules per track times the granule size is the sectors per track, and 0xCC + 35
is at most the image's cylinders. Every disk that passes that test has a correct
side bit.

### What the LDOS 5.1 manual says about these bytes

- **0xCB** is "the operating system version used in formatting the disk", used
  "to determine whether or not the diskette contains all of the parameters
  needed for LDOS 5.1 operation". It's LDOS's own marker, not a convention other
  DOSes share.
- **0xCC** is excess-35 "so as to provide complete compatibility with alien
  systems not maintaining that byte": a zero means "35, or not maintained".
- **0xCD**: bit 6 double density, bit 5 two-sided, bits 2-0 granules per
  cylinder minus 1; bits 7, 4 and 3 reserved (in 5.1). "Cylinder" here means
  one side: the manual's granule table "assumes single sided media", and on
  every double-sided LDOS disk bits 2-0 hold 3 while the GAT bytes hold 6
  granules. MultiDOS 2.0's `Bright-412` is the one disk that stores 6.
- **The granule table** (single-sided):

      5" SD   10 sectors   5 per granule   2 granules   80 cylinders max
      5" DD   18           6               3            80
      8" SD   16           8               2            77
      8" DD   30          10               3            77
      5" hard 128         16               8           153
      8" hard 256         32               8           256

  So for every floppy the count is 2 in single density and 3 in double, which
  is the rule `generateTrsdos23Candidates()` uses.
- **0x60-0xBF**, the lockout table, exists for mirror-image backups; hard disks
  have none and extend the allocation table through 0xCA instead.
- **The directory** is on a single cylinder, at most 32 entry sectors (the HIT
  limit): 8 on 5" SD single-sided, 18 double-sided, 16 and 32 in DD.
- **REPAIR** converts alien disks, explicitly including Model I TRSDOS 2.3: it
  sets 0xCC and the granule byte, strips the high bit of the boot sector's
  directory-cylinder byte (DOSPLUS sets it), and **writes an LDOS boot sector**.
  So a disk's boot sector identifies whoever last formatted *or repaired* it.

### What the TRSDOS 6 manuals add

The *Programmer's Guide to TRSDOS Version 6* (pages 46-49) and the Model 4
technical reference (pages 18-19) describe the same GAT, with these additions:

- **0xCD bit 7 means a data disk** (1) or a system disk (0), which decides how
  many DECs are reserved (see the HIT). Bits 4 and 3 are "reserved for internal
  system use". Measured on the 34 TRSDOS 6 and LS-DOS disks: the bit agrees
  with the presence of SYS0/SYS on 21. Twelve of the others (the ten *TRSLink*
  magazine disks and `Bright-340` and `-361`) have the bit clear and no system
  files, and also 0xE5 filler in cylinder 0 sectors 1 and 2, so something other
  than TRSDOS 6's FORMAT made them. The last is DOSPLUS IV's `DOSPLUS4.dmk`
  (bit set on a system disk). **Under LDOS 5.x the bit means
  nothing**: LDOS 5.3 system disks write 0xCA (bits 7 and 3 set), and 5.1 says
  bit 7 is reserved.
- The granule table (figure 5-2, page 47) allows **96 cylinders** on 5" media
  (LDOS 5.1 said 80), the size of the allocation table.
- **The media block, 0xF5-0xFF** (TRSDOS 6.2 and LS-DOS 6.3). The guide says
  0xF4-0xFF holds 0x03, "LSI", then a copy of the last seven bytes of the Drive
  Control Table the disk was formatted with. On the disks, 0xF4 is 0x00 and the
  block starts at 0xF5; LS-DOS 6.3.1 writes "631" instead of "LSI". The DCT
  bytes (guide, pages 31-34) are:

      0xF9  flags 1: bit 6 double density, bit 5 8" drive, bits 1-0 step rate
      0xFA  flags 2: bit 6 double-density capable, bit 5 two-sided,
            bits 3-0 drive select
      0xFB  current cylinder (0)
      0xFC  highest cylinder number (cylinders - 1)
      0xFD  bits 4-0 sectors per track - 1 (bits 7-5 heads - 1, hard disks only)
      0xFE  bits 7-5 granules per track - 1, bits 4-0 sectors per granule - 1
      0xFF  directory cylinder

  **All 18 disks that have it describe themselves exactly**: density, sides
  (against the allocation sides), sectors per track, granules per track and
  granule size (against the decoded files), the directory cylinder, and the
  cylinder count (against 0xCC). That includes data disks and both 8" disks,
  but only one double-sided disk (`LOAD-80 Issue 85-03`). One disk added
  later disagrees: `SuperScripsit v1.00.01 [M4][Set 03]` (in
  `ira/odderrors-420/`) has 0xFC = 0x27 (40 cylinders) but 0xCC = 8 and an
  allocation table of 43 cylinders, on a 42-track image whose last two
  cylinders are formatted like the rest. It's the most
  complete self-description any disk in the collection carries, and FORMAT
  writes it on data disks too, unlike the system information sector below.
- **The system information sector** is cylinder 0 sector 2 (guide, page 145):
  0x00 the DOS version, 0xC0 the disk type (0xFF system, 0x00 data), 0x10-0x1F
  the pack name and date (really a release banner; see "The GAT's name, date and AUTO command"),
  0x20-0x6F the AUTO command, and 0x70-0xBF the drive
  table, eight 10-byte DCTs. Like NEWDOS/80's PDRIVE copy in the same sector, the
  table describes the *drives* of the machine that wrote it, and it's zeros on
  blank disks. Measured: the nine TRSDOS 6 and LS-DOS system disks have version
  0x61-0x63, type 0xFF, and a drive 0 DCT that matches the disk (a tenth,
  the 8" `l2-631a.dmk`, has a short sector there); the nine data
  disks made by FORMAT have the version, type 0x00 and zeros. The twelve disks
  above have 0xE5 filler, and the two DOSPLUS IV disks something else.

### Granules per track without the GAT header

The decoder needs nothing from 0xCB-0xCD. On all 138 TRSDOS-style disks with
files, the granule count is the density default: 2 granules of 5 sectors on
10-sector tracks (52 disks), 3 of 6 on 18-sector tracks (84), and 3 of 10 on
30-sector 8" tracks (2), exactly what `generateTrsdos23Candidates()` picks
without reading the GAT. When every granule count dividing the track (2-8) is
tried, the true one is uniquely best on all 138 by two checks that ignore the
header bytes: every file's extents cover its sector count, ideally tightly
(ceil(sectors / granule size) granules), and the strict GAT bitmap check, which
rejects counts that are too small but passes any count that is too large. (The
two apparent misses, Cornsoft-Brix `bath3` and `F05 - Monas`, were tested with
one side; with sides free, 3 x 2 wins.) Hash hits can't choose between granule
counts: a TRSDOS-style directory fills its cylinder whatever the granule size,
so every count scores the same. Blank disks stay ambiguous, which costs nothing.

The decoder uses both checks (October 2026). A file whose extents hold fewer
sectors than its size needs costs a point of score, which rejects granules
that are too small: `PowerFILE` read as NEWDOS/80-style 5-sector granules,
`GPL=3`, where the DOS used 6, and lost the end of four system files. Among
candidates still tied, fewer granules per lump sort first, which rejects
counts that are too large: `Dungeon Escape` (MultiDOS, 2 per track) read as
4 per two-track lump, with its directory at the same sector, and every file
came from the wrong track; and `m2-lsdos-blank.dmk` now reads as 3 granules
of 10 sectors, not 6 of 5.

**DOSPLUS II** (MicroPower's, for the Model II) is the exception: six granules of
5 sectors on the 30-sector tracks of an 8" double-density disk, where LS-DOS on the
same disks uses three of 10 (*DOSPLUS II and EDAS for the Model II*, PDF page 104).
Measured on the three DOSPLUS II disks in Pete's archive: free GAT bytes read 0xC0,
and DIR/SYS and SYS0/SYS are each 30 sectors in an extent of 6 granules. Read with
three granules, the 2.3 generator's only choice until October 2026, the decoder took
a two-sided reading (6 granules per lump) and every file past its first lump had
missing sectors. So for 30-sector tracks `generateTrsdos23Candidates()` also tries
six granules. It doesn't try every count that divides the track: with 4 granules of
9 sectors on two sides, a lump has 8 granules and no unused GAT bits, so the strict
check passes any GAT, and that reading beat the right one on four LDOS and MultiDOS
disks. GAT byte 0xCB is 0x10, as on MultiDOS 1.x, so only system disks are named,
from a system file's banner: "DosPLUS II - Series A.00", and on the A.01 update disks
"DP-II Series A.01 - Disk Operation System for Mods II, ..." (#237). Their GATs are named
"DOS+II-A" (A.00) and "DP-II-A" (A.01).

### The GAT's name, date and AUTO command

What `TrsdosWriter.setDiskInfo()` writes, from the manuals and from every 2.3-family
disk in the collection that decodes with a rule set we write (TRSDOS 2.x, LDOS 5,
TRSDOS 6 and LS-DOS 6, DOSPLUS 3):

- **The master password** is the 16-bit hash of the password (see "Password hashes") at
  0xCE, little endian. "PASSWORD" is 0x42E0 and a blank one 0x4296.
- **The name** is 8 characters at 0xD0, padded on the right with spaces. LDOS's manual
  (*LDOS & LS-DOS Reference Manual*, PDF pages 57-58 and the FORMAT section) says a name is
  up to eight characters and doesn't restrict them, and the disks agree: names have `:`,
  `-`, `.`, `*` and spaces ("DOS:3.50", "LDOS-5.0", "* Data *"). No LDOS 5, TRSDOS 6 or TRSDOS 2.x
  name has a lowercase letter; DOSPLUS names do ("DataDisk", "dos+35RS").
- **The date** is 8 characters of `MM/DD/YY` at 0xD8, with a two-digit year. LS-DOS 6.3's DATE
  command takes 80-99 for 1980-1999 and 00-11 for 2000-2011 (same manual, DATE). Disks hold
  "00/00/00" when no date was set, and TRSDOS 2.0 and 2.1 disks go back to "78".
- **The AUTO command before TRSDOS 6** is at 0xE0-0xFF, 32 bytes: the command, a 0x0D, then
  filler. LDOS 5.1's manual (PDF page 36, AUTO) allows 31 characters. Filler is spaces on LDOS and
  DOSPLUS (over 100 disks, including an empty command, which is 0x0D and 31 spaces) and 0xFF on
  freshly formatted TRSDOS 2.1-2.3 disks, whose empty command is 0x0D 0x0D 0xFF...; TRSDOS 2.3's own
  AUTO command copies 32 bytes of the command line (*TRSDOS 2.3 Decoded*, section 9.3), so a
  command written by that DOS has leftover bytes after the 0x0D. DOSPLUS 3.4 and later, and DOSPLUS IV,
  end the command with 0x0D like the others; three third-party disks have 0x03 instead (see "The
  GAT's AUTO command doesn't always end in 0x0D"), which looks like a program's own writing,
  not DOSPLUS's. There is no DOSPLUS 3 manual in the library to say. The media block at 0xF5 (see
  "What the TRSDOS 6 manuals add") would end the field early on a disk that has one; no LDOS 5 or
  DOSPLUS disk does.
- **The AUTO command on TRSDOS 6 and LS-DOS 6** isn't in the GAT: its 0xE0-0xF4 are zeros on all of
  them. It's in the system information sector, cylinder 0 sector 2, at 0x20-0x6F (80 bytes), as
  the *Programmer's Guide to TRSDOS Version 6* says (PDF page 145). The command ends in 0x0D, and
  nothing is cleared after it: an empty command on a disk that once had one is a 0x0D with the old
  text still behind it (`TRSDOS62Level-AN` 0x0D `CRIPSIT/CMD` 0x0D), while FORMAT's is a 0x0D and zeros.
  About twenty disks in the collection have a real command ("basic HARDGEN/BAS" on the hard disk
  initialization sets, "*DO START" on the training course). The
  sector's 0x10-0x1F aren't the disk's name and date, whatever the guide says ("same as in
  Granule Allocation Table"): they hold the DOS release's banner ("TRSDOS62Level-AN", "LS-DOS63Level-L ",
  "TRSDOS6101/24/84"), and match the GAT's name on 123 of 232 TRSDOS 6 and LS-DOS disks and its date on 17. Some
  disks have zeros there, and a disk with 0xE5 filler in the whole sector (a different formatter,
  the *TRSLink* magazine disks) has no usable sector at all. A sector is real if byte 0 is
  0x60-0x6F and byte 0xC0 is 0x00 or 0xFF; byte 0 isn't always the GAT's 0xCB (14 real ones differ by
  one release).
- **BOOT/SYS covers the system information sector**, since it owns the boot track, so changing the
  AUTO command changes what BOOT/SYS reads as. The writer's final check expects that.

## Identifying the DOS

Strongest first. Measured on all 274 images.

1. **The SYS0/SYS banner**, on system disks only. It names the DOS and exact
   version: `L D O S - The Logical Disk Operating System - Ver 5.1.4`,
   `TRSDOS 06.02.00 - Copyright 1984 Logical Systems Inc.`,
   `LS-DOS 06.03.00 - Copyright 1986 Logical Systems Inc.`,
   `NEWDOS80, APPARAT'S DISK OPERATING SYSTEM, VERSION 1.0` (and a banner that says
   `NEWDOS80 - Disk Operating System - Version 1.1`, which is still 1.0: Ira says on #27
   that there was no NEWDOS/80 1.1, only 1.0 with DoubleZap 1.1 installed; nothing else on
   those two disks names DoubleZap, whose 2.10 keeps Apparat's banner and adds its own line,
   so they're named "NEWDOS/80 v1.0"), Micro-Systems Software for DOSPLUS, `COPYRIGHT (c) 1979 BY
   TANDY CORPORATION` for TRSDOS 2.x, and `(C) 1981 BY LOBO DRIVES
   INTERNATIONAL` for the Lobo edition of LDOS. Some are unreadable (the
   "TRS-80 Format" disks' SYS0). **TRSDOS 2.x's version banner is stored
   negated** (each byte is 256 minus the character), as is VTOS's, according to
   *Machine Language Disk I-O*; negated, five images read `TRSDOS - DISK
   OPERATING SYSTEM - VER 2.3`. Search for the negated form too. (Single-density
   DMK images store each byte twice, so a plain byte search of the image file
   misses it there.) The banners showed that three disks named "trsdos-2.1"
   were 2.2 and 2.3, and they were renamed (October 2026; see "Disks worth
   remembering").
2. **The boot sector's code.** FORMAT writes the same boot sector to every disk,
   data disks included, so hashing it (with byte 2, the directory cylinder,
   masked) identifies the formatter. 274 disks have 120 distinct boot sectors.
   The big clusters are one DOS family each and mix system and data disks
   (17 TRSDOS 2.x disks; an LDOS 5.1/5.3 cluster of 9 system and 6 data disks;
   one per MultiDOS version and per NEWDOS/80 v1 variant). But one DOS has several
   (LDOS at least four, by version and density); some boot sectors belong to a
   formatting tool rather than a DOS (Super Utility+ 2.x's is on data disks whose GATs
   say 0x22, 0x34 and 0x50, see "Super Utility+"; another on both TRSDOS 6.2 data disks and the "TRS-80 Format"
   disks with GAT 0x82); and 78 are singletons. Rather than whole-sector hashes,
   we match the opening bytes against a table taken from Ira's page; see "Boot
   sector code by DOS" below.
3. **Boot messages** are mostly short and shared ("NO SYSTEM", "DISK ERROR").
   LDOS writes them in mixed case ("Disk error", "No system") on 31 of 39 disks,
   TRSDOS 2.x in capitals. A few are distinctive: "Cannot boot, DATA DISK!"
   (TRSDOS 6 and LS-DOS data disks), "NO MICRODOS" (Percom), "ULTRADOS formatted
   diskette", MultiDOS's banner and "(c) CEC." (Cosmopolitan Electronics).
4. **GAT byte 0xCB**, last; see "GAT bytes 0xCB-0xCD".

`Trsdos.dosName` follows that order, using the boot sector's code only where
"Boot sector code by DOS" below says it helps (November 2026). What it needed beyond the above:

- **Search every system file, not just SYS0, and join the load records first.**
  A banner can straddle a CMD record header, which splits it in the raw bytes
  ("DISK OPE" ... "RATING SYSTEM"). Bytes past the transfer address can be
  leftovers: `NEWDOSPL.dmk`'s SYS0 has a stale "NEWDOS+ DISK OPERATING SYSTEM -
  VER 2.2" there, while its loaded banner is "NEWDOS - VERSION 2.2". MultiDOS
  names its system files DOS0-DOS9/SYS, UltraDOS SYS00-SYSFF/SYS, and
  `trsdos3a.dmk`'s banner ("TRSDOS - DISK OPERATING SYSTEM - VER 3.0") is in
  SYS8.
- **Banners seen:** NEWDOS 2.1 and 3.0 ("NEWDOS - DISK OPERATING SYSTEM - VER
  3.0"; 3.0's also mentions TRSDOS 2.1, so try it first; the preliminary 3.0 says
  "NEWDOS 40 TRK OPERATING SYSTEM - VER 3.0", NEWDOS+ "NEWDOS+- DISK OPERATING
  SYSTEM - VER 2.1+", and a relocated 2.1 calls itself "TRS-80 - DISK OPERATING
  SYSTEM - VER 2.1" but keeps NEWDOS's second line, "THIS DOS (BOOT, SYS0-SYS6,
  FORMAT) ORIGINALLY COPYRIGHTED BY RANDOLPH COOK"); TRSDOS 2.x with Percom's
  Patch Paks says "TRSDOS + PERCOM PATCH PAK #4/40 VER 2.3", and the Japanese 2.3
  has three spaces before "VER" (both negated, like Tandy's); NEWDOS/80 v2 draws its
  name in graphics characters, leaving only "APPARAT, INC." and "VERSION 2.0"
  (also 2.5, 2.06, 2.74, "2.X" and "2/4") as text, which some zap levels shorten
  to "VER 2.1 Z38", "Vr2.0 Zap 82" or "V 2.0  Z 85" (or drop "APPARAT, INC.",
  leaving "VERSION 2.0" and then "Z=90 SD"), and the German edition writes "Apparat
  Inc." and "Vers. 2.052"; DOSPLUS IV says "DOSPLUS IV - Model 4 Disk Operating
  System - Version 1.00" in SYS0; Percom DoubleDOS says "DBLDOS - DISK
  OPERATING SYSTEM - VER 4.23"; VTOS 3.0.1, 4.0 and 4.0.1 are negated like
  TRSDOS 2.x; Cornsoft's DOSPLUS says "DOS PLUS 3.4a" (and writes 0x40 at
  0xCB); DOSPLUS 3.5 says "3.50". NEWDOS/86 and NEWDOS/90 (W. S. and D. S.
  Sands's extensions of NEWDOS/80 v2.0, 1984-1990) keep NEWDOS/80's banner and
  disk format and add "a NewDos86 SYSTEM disk" (or "NewDos90") in SYS6/SYS, so
  their system disks are named by that and their data disks are NEWDOS/80's.
  They also add SYS22-SYS29 and SYS5HELP/SYS.
- **A banner has to fit the layout.** `Manufacturing and Inventory Control`
  carries TRSDOS 2.3's SYS0 on a NEWDOS/80-formatted disk with `GPL=8` lumps,
  which TRSDOS 2.3 can't read. Lumps that aren't whole cylinders belong to
  NEWDOS/80, MultiDOS and Percom DoubleDOS (which also starts its data area at
  cylinder 1).
- **Boot-track evidence for data disks:** Model III TRSDOS writes "TRSDOS
  version 1.3" (or "version 1.2"); UltraDOS "ULTRADOS DISK OPERATING SYSTEM
  VERSION 4.2" or "ULTRADOS formatted diskette", with the version in ASCII at
  0xCB-0xCD on the latter ("U41"); RAPIDOS "RAPIDOS Ready" and "Version 1.3".
  Some fill pattern writes "MULTIDOS" over and over in unused sectors, and it's
  left on disks that other DOSes and loaders formatted later (two DOSPLUS 3.3
  `LOAD-80` disks, and a Big Five game disk), so runs of it aren't MultiDOS text.
  MultiDOS 1.4-1.7 boot sectors start with 3B FE, which identifies their data
  disks, whose GATs say 0x16 (MultiDOS 1.6) and which hold a mixed-case
  `NoDOS/Ind` file.
- **0xCB values that don't name a DOS:** Super Utility+ writes its own version
  there (0x21, 0x22, 0x31, 0x32; see "Super Utility+" below), not TRSDOS 2.2's
  or DOSPLUS 3.1's; 0x50 is on disks of Kim Watt's other programs (Power-Copy,
  Make-80, Multi-Disk Copy), with Super Utility+ 2.x's boot sector, not LDOS
  5.0's; 0x55 is UltraDOS's "U"; 0x40 is VTOS 4.0, DOSPLUS 3.4a or 3.4D, or the
  Model I and III DOSPLUS 4.0 (not DOSPLUS IV, whose FORMAT writes 0x60).
  These name a data disk "Unknown DOS", or by its formatter, rather than by a
  wrong DOS.

### Super Utility+

Kim Watt's Super Utility+ (Breeze/QSD) formats disks for whichever DOS it's
configured for, and writes on them a boot sector and a GAT of its own. Its GAT
template starts at 0xCB with Super Utility+'s version in BCD, then two zero bytes,
the hash of "PASSWORD" (0x42E0), a name and a date. Pete Carr's technical notes
on the program say the same of an earlier release, whose template has 0x21, "the
version number for SU+" ([sutech.txt](https://tim-mann.org/trs80/doc/sutech.txt)).
Measured on the three programs of `ira/lk-341-set-1/Super Utility + v2.2 …`,
extracted:

| Program | Banner | 0xCB | Name, date | Boot message |
|---|---|---|---|---|
| SUPER1/CMD | Ver. 2.2z Rev. 21, 1981 | 0x22 | `DataDisk`, `00/00/00` | `NOT A SYSTEM DISK. ` |
| SUPER2/CMD | Version 3.1a, March 16, 1983 | 0x31 | `* Data *`, `* Disk *` | `Not A System Disk:` |
| SUPER3/CMD | (none found) | 0x32 | `* Data *`, `* Disk *` | `Not A System Disk:` |

Each major version has one boot sector, the same in every release: 2.x's is `00
FE dd 21 14 42 7E 23 B7 28 05 CD 33 00 18 F6 CD 40 00 76 1C 1F 17` and its
message, and 3.x's is `00 FE dd CD 0B 00 11 13 00 19 7E 23 FE 00 28 05 CD 33 00
18 F5 CD 40 00 C7 1C 1F` and its message, where `dd` is the directory cylinder
(without DOSPLUS's high bit). Across the suite, every boot sector with either
message is exactly one of these, on 52 and 96 disks. Super Utility+ 3.x's 0xCC is
the cylinders minus 35 even below 35, wrapping to a byte (0xEA on 13 cylinders).

So a 2.3-layout disk with one of these boot sectors, whose 0xCB has the same major
version, is a data disk that Super Utility+ formatted, and it says nothing about
which DOS then used it; we name it "Super Utility+ 3.1 data disk" and the like,
which the write gate treats as an unknown DOS. When 0xCB has another major version,
a DOS rewrote the GAT later, and its 0xCB is the DOS's: two 2.x disks say 0x34 and
are DOSPLUS 3.4 disks (`peter/64 Elephant #2 …` holds Newscript under DOSPLUS, and
`lanhawk/Archive2a/ARCH098.DSK` has a DOSPLUS date). Kim Watt's own program disks
(Power-Copy III, Make-80, Multi-Disk Copy III) have the 2.x boot sector with 0x50,
which stays unknown. Super Utility+ also writes its boot sector on TRSDOS 1.3-layout
disks (about ten in `ira/lk-341-set-1`), where the GAT has no version byte.

The 158 disks of `lanhawk/Archive2a` are one owner's, mostly double-density
DOSPLUS data disks: 77 were formatted by Super Utility+ 3.1, 2 by 3.2 and 38 by
2.2, against 36 that name DOSPLUS 3.3-3.5 (and three more in `FLOPPY_TODO.md`). Their names and dates ("Disk  90",
"41-DD+") were rewritten later, the same way whichever program formatted them, so
they're no evidence. Its `Listing2a.csv`, from an unknown tool, agrees with our
decoding on every file's name and size, but leaves out hidden files, truncates
sizes to their first digits (12263 as 1226), and calls disks "DOSPLUS" or
"MULTIDOS" inconsistently, so its DOS column isn't evidence either.

#### Writing Super Utility+ data disks

A Super Utility+ data disk on the 2.3 layout is written under TRSDOS 2.x's rules (`TrsdosRuleSet.TRSDOS_2`) unless
`--dos` names another rule set; the name still says only "Super Utility+ 3.2 data disk", so no `--dos` is a DOS
mismatch. Super Utility+ formats for whichever DOS it's set up for, and the disk carries nothing that says which, but
every DOS on the 2.3 layout reads TRSDOS 2.x's entries: bytes 1 and 2 zero (no date), blank passwords, and the 16
system file slots left free, which on a data disk hold only BOOT/SYS and DIR/SYS. Measured on Ira's 66 such disks
(December 2026): of the 1,238 in-use entries on the 65 DMK images, all but one have blank passwords, and their bytes 1 and 2 are zero or a date in
the LDOS line's form, which LDOS 5, TRSDOS 6, DOSPLUS and TRSDOS 2.3 all read beside an undated entry. Of the 66, 53 are
written (12 are full, and `Command Reference v2.0`'s GAT is not a GAT), each with only the directory and the new
file's granule changed. Checked in trs80-tool's emulator, each time with the disk in drive 1: TRSDOS 2.3 (Model I) on a
2.2 single-density disk, TRSDOS 6 (Model 4) on a 3.2 double-density disk with its directory on cylinder 20, and
LDOS 5.3.1 (Model I) on a 3.2 single-density disk: each DOS lists and reads the added file, copies it byte for byte,
and reports the free space we count; TRSDOS 6's and LDOS's COPY write the new entry with the same bytes as the writer
(`10 00 00 43 00`). A BASIC program goes in with the Model III's tokens unless `--basic 4` says otherwise, which is
what a Model 4 disk wants.

#### Data disks with a message-only boot sector

Some FORMAT programs that no DOS here is named after leave a boot sector that only prints a message and stops,
reading nothing from the disk (`DATA_DISK_MESSAGE_STUB_SOURCES` in `Trsdos.ts`): Post Man's ("YOUR SYSTEM HAS JUST
RE-BOOTED WITH A POST MAN DATA DISK IN DRIVE ZERO", then waits for ENTER and jumps to 0000h), Kim Watt's ("NOT A
SYSTEM DISK.", then 0040h and HALT), and the Micro Adventure Language disks' ("Non-system disk. Press any key to
reboot."). Such a disk names no DOS, so it's written under TRSDOS 2.x's rules, as a Super Utility+ data disk is
(above), when it's on the 2.3 layout, isn't a system disk, no boot loader decides, and nothing else on cylinder 0 can
boot: cylinder 0 sector 1, which the Model III and 4 ROMs boot in double density only, has to be missing, single
density, or one byte over and over. That last test matters: Power-Copy III, Multi-Disk Copy III, Make-80 v1.2
(Model III), and Super Utility+ v2.2zIII Set 4 carry Kim Watt's stub in sector 0 and their own loader in sector 1,
and stay unwritable, as do Caterpillar, Galactic Patrol, Space Castle, and other games.

Measured on Ira's archive (December 2026): 15 disks qualify (Post Man v1.10 Data Disks 1-7 and v2.28 Data Disks 1,
3, and 5, Kim Watt Source Code Disk 7, Family Day Care Council of Michigan Set 1 Disk 3 and Set 2 Disk 2, and Micro
Adventure Language Runtime System and Sample Adventures), all single density, with undated entries and blank
passwords (9642h), as TRSDOS 2.x writes them. Every file kills singly, and a kill plus two new files reads back byte
for byte on each. Not checked under a DOS in the emulator.

### Boot sector code by DOS

Ira's page (see "Sources") lists, for each DOS's FORMAT, the opening bytes of the boot
sector it writes, and what it writes to the directory. Its rules came from fresh blanks.
In November 2026 we checked them against the 1,580 floppies in the regression suite, most
of them used disks and system disks. The prefixes, with the directory cylinder (byte 2
after `00 FE`, byte 1 after a leading `FE`) and MultiDOS's format flag (byte 0) masked as
`xx`. The count is how many of our disks match, and every match agrees with the DOS
named by the disk's banner or GAT unless noted:

| DOS | Prefix | Disks |
|---|---|---|
| TRSDOS 1.x | `FE xx 3E D0 D3 F0 21 02 00 22 EA 43` (1.1: `FE xx 3A D0 00 D3 F0`) | 110, 10 |
| TRSDOS 2.x, NEWDOS 2.1, 3.0, NEWDOS+ | `00 FE xx F3 31 FC 41 21 E2 42 CD 9A 42 3E 01 32 E1 37` | 113 |
| TRSDOS 2.3B | `00 FE xx F3 31 FC 41 CD C9 01 3E 01 32 E1 37 3A D8 42` | 3 |
| TRSDOS 2.7DD and 2.8, system disks | `FE xx 3E 81 32 EE 37` (Tandy's doubler); `FE xx 3E FF 32 EC 37` (Percom's) | 16, 3 |
| TRSDOS 2.7DD and 2.8, data disks | `FE xx F3 31 71 40 CD C9 01` | 0 |
| TRSDOS 2.7SD | `FE xx 31 FF 41 3E A0` | 6 |
| VTOS 3.0 | `00 FE xx F3 31 E0 41 21 E2 42 CD 9A 42 3E 01 32 E1 37` | 25 |
| LDOS 5 and VTOS 4.0, Model I SD | `00 FE xx F3 31 E0 41 FD 21 00 00` | 97 |
| LDOS 5, Model I DD | `00 FE xx F3 31 E0 41 FD 21 1C 42` | 6 |
| LDOS 5, Model III | `00 FE xx F3 3A 02 43 57 1E 04` | 82 |
| LDOS 5, Lobo MAX-80 | `00 1E 14 06 00` | 1 |
| TRSDOS 6.0.0 and 6.01.00, data disks ("No system") | `00 FE xx F3 21 0E 43` | 2 |
| TRSDOS 6.01.01 and 6.01.02, data disks | `00 FE xx F3`, twelve zeros, `11 87 FB` | 0 |
| TRSDOS 6.02.00, 6.02.01, LS-DOS 6.3.0, 6.3.1, data disks | `00 FE xx F3`, twelve zeros, `11 8D FB` | 15 |
| FFORMAT (David Goben, Computer News 80), data disks ("Cannot boot: DATA DISK!") | `00 FE xx 83 F3`, eleven zeros, `21 28 43 11 15 3E 01 17` | 198 |
| TRSDOS 6, LS-DOS, system disks | `00 FE xx F3 3E 86 D3 84 32 78 00` | 201 |
| DOSPLUS 3.1, 3.2, 3.4 | `00 FE xx F3 31 FC 41 CD C9 01 3E 01 32 E1 37 3A 02 42 57`; `F3 FE xx 31 FC 41 CD C9 01 3A 02 42 57`; `00 FE xx 06 0C 21 13 43 7E 23 CD 33 00` | 7, 2, 4 |
| DOSPLUS 3.5 and IV, data disks | `00 FE xx` and zeros | 35 |
| DOSPLUS IV, system disks | `00 FE xx 3E 86 D3 84 21 00 F8` | 22 |
| NEWDOS/80 1.0 | `00 FE xx 21 11 42 7E 23 CD 33 00` | 1 |
| NEWDOS/80 2.x, Model I | `00 FE xx F3 21 EC 37 36 xx 36 D0` | 107 |
| NEWDOS/80 2.x and 3.0, Model III | `00 FE xx F3 11 05 00 D9 31 E0 41 21 FF 51 CD 45 43` (3.0: `CD 47 43`) | 61, 1 |
| MultiDOS 1.5, 1.6 | `xx FE xx CD 0B 00 11 2E 00 19 7E 23 B7` | 4 |
| MultiDOS 1.7-2.10 | `xx FE xx 3A 03 00 FE 17 28 24 CD 0B 00 11 2F 00` | 2 |
| MultiDOS 4.01 on, Esoteric | `xx FE xx CD 0B 00 11 10 00 19 7E 23 CD 33 00 B7 20 F8` | 12 |
| MultiDOS II | `00 FE xx ED 56 3A 00 42 B7 20 6F` | 2 |
| DoubleDOS 4.2, 4.23, 4.24, system disks (no directory cylinder byte) | `36 FF 36 D0 31 FC 41 CD C9 01` | 14 |
| DoubleDOS, data disks ("NO SYSTEM") | `21 10 42 7E CD 33 00 23 FE 0D 20 F7 CD 40 00 76` | 0 |
| UltraDOS 4.1 | `00 FE xx F3 31 00 42 CD C9 01 01 00 4D` | 5 |
| UltraDOS 4.2, system and data disks | `00 FE xx F3 11 01 3C`; `00 FE xx F3 31 00 42 21 4A 42` | 4, 0 |
| RapidDOS 1.3, Model III, system and data disks | `FE xx AF 32 EB 43`; `FE xx 21 10 43 11 00 3C 01 11 00 ED B0 C3 0D 43` | 2, 0 |
| RapidDOS, Model 4, system and data disks | `00 FE xx 3E 82 D3 84` (sector 1); `00 FE xx 21 11 43 11 00 3C 01 11 00 ED B0 C3 0E 43` | 9, 2 |
| Percom MicroDOS | `FE 00 31 FC 41 CD C9 01 01 00 43 11 EC 37` | 17 |
| Percom OS-80 III (sector 1) | `FE 00 3E D0 D3 F0 3E C3 32 49 40 21 7C 43` | 5 |

The exceptions: the empty DOSPLUS boot sector is also on two Kim Watt Super Utility disks
(with 0x22 at 0xCB), and the NEWDOS/80 2.x prefixes are on two disks named TRSDOS 2.x and
two we can't name (0xCB 0x22 and 0x01). So the boot sector alone never names a DOS where
the GAT says otherwise; each rule below pairs it with the GAT, or applies it only where
the GAT has nothing to say.

The table in `Trsdos.ts` also has Ira's prefixes that no disk of ours matches: MultiDOS
1.0's Model I boot (`00 FE xx 32 20 40 0F C5 F5 7B AD 47`), the MultiDOS 1.0-1.4 stub
(`xx FE xx CD 0B 00 11 0E 00 19 CD 67 44`), UltraDOS 4.2 (`00 FE xx F3 31 00 42 21 4A
42`), and RapidDOS for the Model III (`FE xx 21 10 43 11 00 3C 01 11 00 ED B0 C3 0D 43`).
We have system disks of all four, but these are FORMAT's stubs, and a system disk carries
the DOS's real boot sector instead. The same goes for MultiDOS: no disk that a MultiDOS
banner names matches any of the stubs.

What the boot sector settles, and is now used for (the rest is still named by banner,
boot track text and GAT 0xCB, as above):

- **TRSDOS 1.x's version.** Tandy's boot sector has the version in BCD at 0xFE and 0x28
  at 0xFF: 0x11, 0x12, 0x13 and 0x14 on every disk whose version we know, including
  SuperDOS and DOS500 (which keep 1.3's). It names the data disks with no "version 1.x"
  text on the boot track, unless the directory has a BOOT/SYS entry: GRL's TRSDOS 1.5 also
  keeps 1.3's byte, but its FORMAT adds that entry (Ira), which 1.1-1.4 don't write.
- **MultiDOS 4.01 on and Esoteric**, whose data disks carry nothing else: named
  "MultiDOS or Esoteric", since their FORMATs write the same disk, or by DIR/SYS's
  passwords where they're a release's (see "MultiDOS, Z'DOS and Esoteric"). The 1.5-1.6
  stub with 0x15 or 0x16 at 0xCB is "MultiDOS 1.5" or "MultiDOS 1.6"; the 1.7-2.10 stub
  is "MultiDOS 2.10" with 0xFF, "MultiDOS 2.00" with 0x17 and a BOOT/SYS entry (which
  FORMAT adds from 2.00 on), and "MultiDOS 1.7, 1.7.1 or 1.71" with 0x17 and none. The other
  stubs name "MultiDOS".
- **NEWDOS/80 2.x data disks** are "NEWDOS/80 v2.0, v2.5 or v2.74", since 2.0, 2.5 and 2.74 write
  the same disk (Ira), and 3.0's Model III boot sector (`CD 47 43`) makes "NEWDOS/80 v3.0".
- **NEWDOS/80 2.x system disks without a banner.** The banner in SYS0/SYS is text that owners wrote over with
  their own (Infocom's `Infocom Game Disk`, names and addresses, `90 zaps 40p..`), often with no version left. The
  code around it is still the release's. At 0x4D00, after the A5, 2.0 looks for the top of memory (`ED 56 21 FF FF 7E
  2F 77 BE 2B 20 F9 2F 23 77 22`) and 2.5 sets it to 0xF8FF, below the code it keeps from 0xF900 up (`ED 56 21 45 FF
  06 B9 36 00 23 10 FB 21 FF F8 22`). Then comes the address, `A9 43` on the Model I and `C9 42` on the Model III. In
  Ira's archive that names 59 of the 73 system disks that had only the list of releases, all of them 2.0, and agrees
  with the banner on all 21 disks that say 2.5 and all 155 that say 2.0. The disks that say 2.052, 2.06, 2.1, 2.3,
  2.4, 2.52, 2.74, and 2.81 have 2.0's code too, so one of those whose banner is gone is named 2.0. The two 2.74s'
  SYS0/SYS differ from a 2.0's only in the 12 bytes at 0x5003-0x500E, in the banner. NEWDOS/80 1.0 has `31 FC 41` after
  the A5, and NEWDOS/86 and /90 store the address elsewhere, so none of those match. The 14 disks left have no SYS0/SYS
  (8), TRSDOS 2.3's (3), or a file-transfer program's (3). In the regression suite it names 20 disks, one of them 2.5
  (its SYS3, SYS8, SYS16, and SYS17 match only 2.5's too), and never disagrees with a banner's 2.0 or 2.5.
- **Boot loaders** (Big Five's BFLOADER, FreHD's boot floppy) aren't DOSes, and aren't in the table
  above: see "Boot loaders" below.
- **DOSPLUS 3.4 with 0x40 at 0xCB** (DOSPLUS 3.4a): its own boot sector. The empty
  DOSPLUS boot sector with 0x40 could be 3.4a or 4.0. With 0x60 the empty one or DOSPLUS
  IV's system boot sector makes DOSPLUS IV rather than TRSDOS 6.0.
- **NEWDOS 3.0 against LDOS 5.3**, both with 0x53 at 0xCB. LDOS has its own boot sector,
  and the disks with TRSDOS 2.x's are NEWDOS 3.0's. (Five `Forbidden Planet` disks with
  TRSDOS's boot sector, 0x53, and the same cylinder 0 sector 2 as the NEWDOS 3.0 system
  disks were being named LDOS 5.3.) That sector is SYS0 code, copied with the system, so it
  shows that NEWDOS 3.0's system is on them, not that its FORMAT wrote the 0x53: Ira's bare
  NEWDOS 3.0 disk has 0x21. What wrote 0x53 is unknown, there and on the other disks with
  TRSDOS 2.x's boot sector and 0x53 (`NEWDOS-3.dmk`, a Super Utility disk and a `lanhawk`
  disk). All eight have DIR/SYS's correct hash (0xC4) in HIT byte 1, which NEWDOS+ writes
  and TRSDOS doesn't. We keep naming them NEWDOS 3.0, after the system they carry.
- **TRSDOS 2.2 and 2.3 data disks** by boot byte 0x7D. Ira: TRSDOS 2.0, 2.1, NEWDOS 2.1,
  NEWDOS 3.0, NEWDOS+ 3.0 and NEWDOS+++ all write 0xE1 there; only the 2.2 and 2.3 FORMATs
  write 0xB6. 0xB6 is on four of our disks, all data disks with 0x21 at 0xCB, which are now
  "TRSDOS 2.2 or 2.3". 0xE1 isn't used, since every 2.2 and 2.3 system disk has it too (their
  boot sector is the system's, not FORMAT's), and so does any disk whose boot sector was
  copied from one, including the TRSDOS 2.3 data disks that our own formatter writes.
- **RapidDOS for the Model 4**, which writes TRSDOS 6's GAT, by its boot sector.
- **The LDOS line's system information sector** (cylinder 0 sector 2): byte 0 is the
  release. Wherever 0xCB is 0x50-0x53, byte 0 equals it, and the Kim Watt formatter that
  also writes 0x50 doesn't have it, so it tells LDOS 5.0 from that. It disagrees with
  0xCB on 19 of our disks with the LDOS line's boot sector, and on all 16 of those with
  a banner, byte 0 agrees with the banner and 0xCB doesn't: a 6.01.01 system disk with
  0x62 at 0xCB, 6.02.00 and 6.02.01 disks with 0x61, two 6.02 disks with 0x35, LS-DOS
  6.3.0 disks with 0x62, and LDOS 5.1.3 and 5.1.4 disks with 0x34 and 0x32. The three
  without a banner agree with the rest of the disk: two Western Digital driver disks
  (byte 0 0x61, 0xCB 0x62) have the 6.0.0 and 6.01.00 stub, which 6.2 never writes, and
  `Screens` (0x62 against 0x63) has 6.02's BOOT/SYS passwords. Ira found byte 0 right
  on all 160 of his LDOS 5 and LS-DOS 6 disks and 0xCB on 153. So byte 0 wins whenever
  the boot sector is the LDOS line's and byte 0 is a release (0x50-0x53, 0x60-0x63). That
  also names the three disks that 0xCB alone called DOSPLUS: LDOS 5.1.3's `LDOS XTRA`
  disk and a `LOAD-80` disk (LDOS 5.1), and Montezuma Micro's hard disk drivers (TRSDOS
  6.2). Where 0xCB is 0x32-0x34 on LDOS 5.1 disks, Ira puts it down to BACKUP copying the
  source disk's GAT; LDOS 5.1.3 masters have 0x34, and what first wrote it is unknown.
- **TRSDOS 6 data disks' release**, from the stub and the version: the 6.0.0 and 6.01.00
  stub with 0x60 or 0x61 is "TRSDOS 6.0.0" or "TRSDOS 6.1.0", the 6.01.01 stub with 0x61
  is "TRSDOS 6.1.1 or 6.1.2", and 6.02.00 and 6.02.01 write the same disk ("TRSDOS 6.2").
  A stub and version that disagree (the 6.0 stub with 0x62) give only the version.
- **LS-DOS 6.3's release**, from the media block and BOOT/SYS's update password, which
  change together: "631" and `F4 71` is 6.3.1, "LSI" and `F6 37` is 6.3.0 (see Ira's
  table below). Anything else is "LS-DOS 6.3". The trs80gp blanks and telanoc's disks,
  which telanoc says were made with 6.3.1, are 6.3.1.
- **LDOS's third digit** on disks with LDOS's boot sector and no banner, from BOOT/SYS's
  passwords: `20 C2 52 C3` is "LDOS 5.1.0 or 5.1.1"; `AE 01 F5 9C` is 5.1.4 if BOOT/SYS's
  unused extents are padded with 0xFF (byte 0x1A), otherwise "LDOS 5.1.2 or 5.1.3". With
  0x53, DIR/SYS's `AE 01 96 42` or BOOT/SYS's `5F 01` is 5.3.1, and anything else is
  "LDOS 5.3" (5.3.0's passwords are also on 5.3.1 disks). Checked against the banners of
  our system disks: byte 0x1A is 0xFF on 34 disks, all 5.1.4; 0x00 on 36 5.1.2 and
  5.1.3 disks and one 5.1.4 disk (probably formatted by 5.1.3); no 5.3.0 disk has
  5.3.1's passwords. Two LDOS 5.1.3 disks have `20 C2 52 C3`, which Ira also found: they
  were formatted by 5.1.0 or 5.1.1. So these name the formatter, and a banner, where
  there is one, still names the system. telanoc's LDOS data disks, which it says were
  made with 5.3.1, come out 5.3.1.
- **DOSPLUS from BOOT/SYS's passwords**, where 0xCB names nothing: `7E B2 82 2A` is
  "DOSPLUS 3.1 or 3.2" and `27 0B 82 2A` "DOSPLUS 3.2.1, 3.3 or 3.4" (Ira's FORMAT table
  below; on our disks they're only on DOSPLUS). That names three `lanhawk` disks with 0x50
  at 0xCB. These names are read-only (`DosName.fromPasswordsOnly`): something other than
  DOSPLUS may have written the GAT, so the DOSPLUS rules for writing aren't proven on them.
  The exception is a disk whose boot sector is DOSPLUS's too (`BootSectorDos.DOSPLUS_3`, in
  practice the "NO SYSTEM!" data disk stub, `06 0C 21 13 43` on the Model III and
  `06 0D 21 13 42` on the Model I, which DOSPLUS 3.3's Documenter Disk 3 also has): two
  things that only DOSPLUS's FORMAT writes agree, so the name is DOSPLUS's to write. On
  Ira's archive (December 2026) that's LOAD-80 Issue 029 (4 disks, 0xCB = 0xFF) and
  Micro-80 Magazine on Disk 1982-08 (0xCB = 0x22, Super Utility+'s version, with the
  Model III stub). Their entries are undated, with blank passwords; every file kills, and
  a kill plus two new files reads back byte for byte, with 0xCB left as it was.
- **DOSPLUS IV** also by BOOT/SYS's update password `DD 23` with 0x60, which TRSDOS 6
  never writes (DOSPLUS 3.5 writes it too).
- **G-DOS and H-DOS**, German NEWDOS/80 2.1b builds, rename BOOT/SYS to GDOS/SYS or
  HDOS/SYS and DIR/SYS to INHALT/SYS, and keep NEWDOS/80's banner. (Ira gives their boot
  sector's byte 2 as 0x18, but that's the directory cylinder, not a fingerprint: NEWDOS/80
  lets the directory go anywhere, and our NEWDOS/80 disks have it at 0x1F, 0x24, 0x28, 0x30
  and 0x3D too.) Ira names G-DOS as 2.1b and H-DOS as 2.3c, but our one G-DOS disk carries
  "G-DOS Version 2.1b" only in a sector outside its files, and GDOS/SYS says just "G-DOS",
  so the name has no version.
- **DOSPLUS's system and its FORMAT.** The boot sector and the banner name the system last
  put on the disk, and 0xCB names the FORMAT (Ira). Where they differ (a 3.4 system on a
  disk with 0x35 or 0x40, a 3.5 system with 0x34, on eleven disks of ours), the name is the
  system's, from the banner (or with 0x40, from 3.4's boot sector): it's what boots and
  what the disk's files were written under, and the GAT still holds the formatter. Data disks have no banner, and their
  boot sector is FORMAT's stub, so 0xCB names them, which agrees with it. We don't show
  both, since a single name is what `info` and the write rules use.
- **DoubleDOS** writes TRSDOS 2.x's 0x21, so where it has no banner its boot sector names
  it (Ira): the system boot sector is "DoubleDOS 4.2, 4.23 or 4.24", and FORMAT's stub,
  which ends "PERCOM DBLDOS FORMAT/BACKUP UTILITY VERSION 1.2x", is "4.2 or 4.23" with
  0x30 at byte 0x4F and "4.24" with 0x31 (4.2 and 4.23 make byte-identical data disks). Ira
  spells the first "4.20"; we use "4.2", as its banner does. All 14 of our DoubleDOS disks
  are named by their banners, which these agree with.
- **MultiDOS II**, Cosmopolitan's other DOS, by its boot sector (`00 FE xx ED 56 3A 00 42 B7
  20 6F`), as a family of its own with no version (Ira): its directory has mixed-case
  names ("Index", "Resident sys") and no BOOT/SYS or DIR/SYS. That names the MultiDOS II
  disk and Cosmopolitan's Zeus Editor Assembler, which were "MultiDOS".
- **DOSPLUS from 0x40 and its master password** where neither the banner nor the boot
  sector names a DOS: DOSPLUS's FORMAT writes `96 42` (no password) at GAT 0xCE-0xCF,
  where the others that write 0x40 write `E0 42` (Ira). It names "DOSPLUS" with no
  version, since 0x40 is 3.4a, 3.4D or the Model I and III's 4.0. No disk of ours needs it.
- **RAPIDOS** (Rapidynamic's RapidDOS) by its banner, then its boot sector (Ira). The
  Model III's, on the TRSDOS 1.3 layout, is 1.3. The Model 4's writes TRSDOS 6's GAT, with
  0x62 from 2.0's FORMAT and 0x60 from 1.3's and 1.5's, so its data disks are "RAPIDOS 2.0"
  or "RAPIDOS 1.3 or 1.5" (two 1985 Rapidynamic data disks of ours have 0x62). One 2.0
  system disk has 0x60: 2.0's system on a disk an earlier FORMAT made, which its banner
  names.
- **VTOS 3.0's data disks** (0x30) are "VTOS 3.0, 3.0.0 or 3.0.1", since those releases
  write the same boot sector and GAT (Ira). Our bare 3.0.0 and 3.0.1 data disks differ only
  in a few ASCII digits and the CRCs after them.
- **UltraDOS** by its banner, then its boot sector (4.1, or 4.2's system or data-disk
  one), then FORMAT's "U41" or "U42" at GAT 0xCB-0xCD (Ira). The boot sector comes before
  the GAT for the reason DOSPLUS's banner does (above): one of our disks has 4.2's system
  and banner on a 4.1 FORMAT's GAT.
- **TRSDOS 3.0** writes 0xFC at 0xCB (its system disks are already named by banner).

Ira's directory-only markers for a boot sector we don't recognize (#53) mostly repeat what
0xCB already says (0x5x LDOS, 0x6x TRSDOS 6, 0x80 and 0x82 NEWDOS/80, 0x20 and 0x21 TRSDOS
2.x), and none names any of our 27 "Unknown DOS" disks. We use UltraDOS's "U4x" and
DOSPLUS's 0x40 with `96 42` (above), but not MultiDOS's HIT bytes (`C4 94`, `94 C4`, `32
BA`), which are file-name hashes that other DOSes' disks can have too. "MULTIDOS" in the GAT
is already caught by the banner search, since DIR/SYS covers the GAT. The model from
MultiDOS stub C, and Ira's wording of results ("Formatted by ... ; system ...", "(bare data
disk)", "Model I, single density"), aren't in the names.

What didn't hold up on used disks:

- **The TRSDOS 6 data stubs.** We used to say they don't give the version, because the
  6.0 stub (`00 FE xx F3 21 0E 43`) is on data disks whose system sector says 6.1. That's
  expected: 6.01.00 writes 6.0.0's stub (Ira). They're used now, with the version.
- **Boot byte 0x7D as 2.0-2.1 against 2.2-2.3** (Ira's first rule): E1 is on every 2.x
  system disk, whatever its version, so only B6 is used (above).
- **HIT byte 1 = 0xC4** (Ira: a NEWDOS+ 2.2 or 3.0 FORMAT, since the others write the old
  wrong DIR/SYS hash, 0x2C). It's also on two TRSDOS 2.3 system disks (one an original
  Tandy master), a TRSDOS 2.1 disk, a NEWDOS 2.1 disk and four 0x21 data disks, so on used
  disks it means that something rewrote DIR/SYS's HIT byte, not which FORMAT ran. Not used.
- **Boot bytes 0xBB-0xBE = `E3 E3 E3 E3`** (Ira: NEWDOS+ 2.1) is on our one NEWDOS+ 2.1
  disk, which its banner names. Not needed.
- **The GAT copy in cylinder 0 sector 3** (LDOS, VTOS 4, TRSDOS 6) matches the GAT on
  none of our disks. It's a copy made at FORMAT time, and the GAT changes as soon as a
  file is written.
- **NEWDOS 3.0's GAT bytes** (Ira: 0xC0 = 0x23 or 0xC1 = 0xA5, from its FORMAT) are on
  the NEWDOS 3.0 system disks but not on the `Forbidden Planet` disks above, where 0xC0-0xCA
  are all 0xFF, and the preliminary 3.0 and NEWDOS+ 2.1 have 0x28 at 0xC0 (with 0xA5 at
  0xC1, so 0xC1 alone doesn't tell 3.0 from NEWDOS+ 2.1). Not used.
- **MultiDOS 4.01's stub's byte 0xFA** (Ira: 0x00 for 4.01 and 5.00, 0x22 for 5.10 on) is
  0x00 on the Esoteric 2.11 disks and 0x11 on the rest of our twelve, never 0x22. Not used.
- **MultiDOS 1.7's FORMAT year** (Ira: GAT 0xF4-0xF5 "84" for 1.7 and 1.7.0, "85" for 1.7.1
  and 1.71) is in the GAT's AUTO text, `MULTIDOS format.(c) '85 C. E. C.` (so at 0xF5-0xF6 by
  our count). telanoc's two 1.7 data disks say '85, but come from a set whose system disk
  is 1.7P, an edition Ira didn't measure. Not used.
- **GAT 0xCE-0xCF**, which Ira lists as a code per DOS (E0 42 for TRSDOS, 96 42 for
  DOSPLUS), is the master password hash (see "Password hashes"): "PASSWORD" and no
  password. It's FORMAT's default, which the user can change; two DOSPLUS 3.4 disks have
  E0 42. Not used.
- **TRSDOS 2.7DD's prefix** (`FE xx F3 31 71 40 CD C9 01 21 04 3E`) matches none of our 20
  2.7 disks, because it's the data-disk stub, and ours are all system disks (Ira, #53).
  Their system boot sectors name the release at bytes 0xF6-0xF8, `00 52 08` for 2.7DD and
  `01 21 58` for 2.8, which agrees with the banner on all 19 of ours that have them;
  2.7SD's is zeros there. The banner names these disks first; the boot sector names the
  ones without one, and the stub "TRSDOS 2.7 or 2.8". DOSPLUS 3.3's sector 1 (`06 0C 21 10 43 7E 23 CD 33 00`) matches 2
  of our 30 3.3 disks; 0x33 at 0xCB names them all.

The passwords of BOOT/SYS and DIR/SYS (directory bytes 0x10-0x13, the update password's
hash then the access password's) are another fingerprint Ira lists, since each FORMAT
gives them fixed passwords: BOOT/SYS's update password is `60 7F` on TRSDOS 2.x, NEWDOS
2.1 and 3.0, VTOS 3.0 and NEWDOS/80 2.x; `F6 37` on TRSDOS 6 and RapidDOS for the Model 4;
`AE 01` on LDOS 5.1 and 5.3; `27 0B` or `7E B2` on DOSPLUS 3.1-3.4; `DD 23` on DOSPLUS 3.5
and IV; `F4 71` on LS-DOS 6.3.1. They agree with the names we give. A disk can have them
cleared (`96 42 96 42`, as on the `Forbidden Planet` disks), so a match confirms and a
mismatch says nothing. They're used only where the banner and GAT leave a release open,
as above. On LDOS 5.3 and LS-DOS 6.3, bytes 0x12-0x13 can hold a time stamp instead (see
"Time stamps (LDOS 5.3 and LS-DOS 6.3)"), so only the exact FORMAT values count.

#### Data disks with TRSDOS 2.x's boot sector

TRSDOS 2.x's boot sector (`BootSectorDos.TRSDOS_2`), which on a disk without SYS0 prints NO SYSTEM, is written by
TRSDOS 2.0-2.3's FORMAT and by NEWDOS 2.1's and 3.0's (only 2.2's and 2.3's have 0xB6 at byte 0x7D, see "Boot sector
code by DOS"). Some data disks carry it but have a GAT that names no DOS. Ira's archive has five (December 2026): the
four Business Financial Package v2.2 data disks (Accounts Payable, Accounts Receivable, General Ledger, Payroll; the
last two 80 cylinders) and Family Day Care Council of Michigan Set 1 Disk 2. What they share:

- **GAT 0xCA-0xCD** is `53 55` ("SU") then the cylinders minus 35 and 01 (`05 01`, `2D 01`), or `00 00` on the
  Family Day Care disk, where TRSDOS 2.3 has 0xFF at 0xCA and 0x21 at 0xCB. The same `53 55 05 01` is on UltraDOS 4.2's
  system disk (`ultdos42.dmk`, see "Writing UltraDOS"), whose "U" this 0x55 may be, and the package's program disks are
  UltraDOS 4.2 disks (#184). But "SU" is also on two Post Man data disks (`Post Man … [Data Disk 1]` and
  `willus/K0-320.dmk`, cylinder 1, with Post Man's boot sector), and `53 53 05 01` on `lanhawk/Archive2a/ARCH111.DSK`,
  so some tool we haven't identified writes these four bytes, on disks of several vendors. They aren't LDOS's.
- **The directory** is from a TRSDOS 2.0 or 2.1 or NEWDOS FORMAT, not 2.3's: boot byte 0x7D is 0xE1, HIT byte 1 is
  DIR/SYS's correct hash 0xC4 (2.3 writes 0x2C), and BOOT/SYS and DIR/SYS have TRSDOS 2.x's fixed passwords (`60 7F
  1F B2`, `A7 1D F9 E5`). The other entries are TRSDOS 2.x's (no dates, blank passwords, the system slots free).

Every DOS that could have made or used them (TRSDOS 2.x, NEWDOS 2.1 and 3.0, NEWDOS+, UltraDOS) is written under
TRSDOS 2.x's rules, so like a Super Utility+ data disk (above) such a disk is too, when it's on the 2.3 layout, isn't a
system disk, names no DOS, and no boot loader decides (`Trsdos.hasTrsdos2DataDiskBootSector()`). Athletics Tracking
System Disk 3 has the same boot sector and 0x50 at 0xCB, but a user file named SYS5/SYS makes it a system disk, so it
stays unwritable.

#### What each FORMAT writes, from Ira's bare disks

Ira formatted 123 disks under the real DOSes in trs80gp, FORMAT only, so these are
ground truth for FORMAT, not for how a used disk got its bytes. The rules above use the
rows that our disks bear out.

The TRSDOS 6 line:

| Release | 0xCB-0xCD | Media block (0xF5 on) | BOOT/SYS | DIR/SYS |
|---|---|---|---|---|
| 6.0.0 | `60 05 C2` | none | `F6 37 F5 9C` | `F6 37 96 42` |
| 6.01.00, 6.01.02 | `61 05 C2` | none | `F6 37 F5 9C` | `F6 37 96 42` |
| 6.02.00, 6.02.01 | `62 05 C2` | `03 "LSI" 44 42 00 27 11 45 14` | `F6 37 F5 9C` | `F6 37 96 42` |
| LS-DOS 6.3.0 | `63 05 CA` | `03 "LSI" …` | `F6 37 00 00` | `F6 37 96 42` |
| LS-DOS 6.3.1 | `63 05 CA` | `03 "631" …` | `F4 71 00 00` | `F4 71 96 42` |

Cylinder 0 sector 2 byte 0 is the same release. On system disks the boot sector also
names it: byte 0x48 = 0x51 is 6.0.0, byte 0x8A = 0xEE 6.01.00, byte 0x38 = 0x7B 6.01.01 or
6.01.02, and MFM sector 0 byte 0xF1 is 0x08 on 6.02.00 and 0x0A on 6.02.01 (their data
disks are identical). We don't use these, since system disks have banners.

LDOS 5:

| FORMAT | 0xCB | BOOT/SYS | DIR/SYS | Other |
|---|---|---|---|---|
| LDOS 5.0.1 (Lobo) | 0x50 | `60 7F 1F B2` | `A7 1D 96 42` | VTOS's passwords |
| LDOS 5.1.1 | 0x51 | `20 C2 52 C3` | `72 E9 96 42` | |
| LDOS 5.1.3 | 0x51 | `AE 01 F5 9C` | `AE 01 96 42` | BOOT/SYS's unused extents 0x00 |
| LDOS 5.1.4 | 0x51 | `AE 01 F5 9C` | `AE 01 96 42` | BOOT/SYS's unused extents 0xFF |
| LDOS 5.3.0 | 0x53 | `AE 01 00 00` | `AE 01 00 00` | |
| LDOS 5.3.1 | 0x53 | `AE 01 00 00` | `AE 01 96 42` | |

5.1.2 wasn't measured bare; its masters go with 5.1.3 and 5.1.4. The `20 C2 52 C3` pair on
our 5.0 masters isn't 5.0.1's FORMAT's, so we don't use it to name 5.0 (0x50 is "LDOS 5.0").

DOSPLUS:

| | 3.1, 3.2 | 3.2.1-3.4 | 3.5 |
|---|---|---|---|
| BOOT/SYS | `7E B2 82 2A` | `27 0B 82 2A` | `DD 23 DD 23` |
| DIR/SYS | `7E B2 82 2A` | `27 0B 96 42` | `DD 23 96 42` |
| Never-written sectors | 0x00 | 3.3 0xE5, 3.4 0x00 | 0x6C |

DOSPLUS 3.4's FORMAT writes its own stub (`00 FE xx 06 0C 21 13 43 …`, "NO SYSTEM!"), 3.5's
and DOSPLUS IV's the empty one. DOSPLUS 3.4a and 3.4D write 0x40 at 0xCB, and DOSPLUS IV
`60 05 C2`, so the empty boot sector with 0x40 is 3.4a (never measured bare) or the Model
I and III's DOSPLUS 4.0 (not measured), and never DOSPLUS IV. DOSPLUS IV's marks: its system
boot sector, the empty one with 0x60, "DCT" at the start of cylinder 0 sector 2 (which
DOSPLUS 3.5 and DOSPLUS II also have, so it doesn't decide alone), BOOT/SYS `DD 23`, and
0x60 with `96 42` at 0xCE. 0x35 under DOSPLUS IV's system boot sector (one disk of ours) is
a disk that DOSPLUS 3.5 formatted and DOSPLUS IV's system was copied to. Ira found the
passwords kept on 60 of 65 used DOSPLUS disks, and 0xCE-0xCF on only 32.

MultiDOS's FORMATs (stubs as in the table at the top of this section):

| 0xCB | Versions |
|---|---|
| 0x50 | 1.0 and 1.2D (Model I) |
| 0x10 | 1.0 (Model III), 1.1, 1.2, 1.3, 1.4 |
| 0x15 | 1.5 |
| 0x16 | 1.6 |
| 0x17 | 1.7.0, 1.7.1, 1.71, 2.0.0, 2.00 |
| 0xFF | 2.10 on |

On system disks 0xCB isn't FORMAT's: Ira found it right on 35 of 71 used MultiDOS disks
(1.x system disks have 0x55 or 0x13 where FORMAT writes 0x50 or 0x10). Ira's other
MultiDOS rules, which no disk of ours exercises: the Model I 1.0 boot is 1.0 with an 0xFA
GAT data mark and 1.2D with 0xF8; on the 1.0-1.4 stub, 0x50 at 0xCB is 1.0 for the Model
I, and otherwise DIR/SYS's bytes 1-2 (a constant per FORMAT build) are `01 BA` for 1.0
(Model III), `03 AA` for 1.1-1.3 and `04 F2` for 1.4 or 1.5; and the 4.01 stub's FORMAT
gives DIR/SYS `A8 00 00 00`.

Releases whose data disks are byte-identical, so that no rule can tell them apart:

| DOS | Identical data disks | Told apart on system disks by |
|---|---|---|
| NEWDOS/80 | 2.0, 2.5, 2.74 | the system files |
| TRSDOS 6 | 6.02.00, 6.02.01 | MFM sector 0 byte 0xF1 |
| TRSDOS 2.7DD, 2.8DD | 2.7, 2.8 | boot bytes 0xF6-0xF8: `00 52 08` 2.7, `01 21 58` 2.8 |
| DOSPLUS | 3.4 and 3.5, Model I against Model III | nothing in the format |
| MultiDOS, Esoteric | 5.10, 6.20, Esoteric 2.12, Esoteric 3.20 | DIR/SYS's passwords |
| VTOS | 3.0, 3.0.0, 3.0.1; 4.0, 4.0.1, 4.0.2 | the system files (3.0.0 against 3.0.1; 4.0.x unmeasured) |

NEWDOS/80 1.0's FORMAT writes 0x80 (there was no 1.1; see "Identifying the DOS"), except on a system with
Circle J's DoubleZap 1.10 installed, where its single-density data disks get TRSDOS 2.x's 0x21. Ira made one in
trs80gp (#57) with `SINGLE,FORMAT,$1,...`; `SINGLE/CMD` only switches the drive to single density and runs the
system's own FORMAT, so every single-density disk formatted on such a system looks like it. Where SYS6 gets the
0x21 hasn't been traced. Everything else on it is version 1.0's: the 1.0 boot sector (`00 FE xx 21 11 42 7E 23 CD 33
00`, "NO SYSTEM"), HIT bytes `A2 C4` (TRSDOS 2.x and NEWDOS 2.1 write `A2 2C`), FF at GAT 0xF0-0xFF (TRSDOS 2.x
writes spaces), and EC fill. Every ID's side byte is 1 on that one-sided disk. So with 0x21 the 1.0 boot sector
names the disk NEWDOS/80 1.0, as DoubleDOS's does DoubleDOS. DoubleZap's double-density data disks (`DOUBLE FORMAT`)
write 0x80; their boot sector is DoubleDOS's FORMAT stub with `00 FE xx` in front and text at 4213h (`00 FE xx 21 13
42 7E CD 33 00 23 FE 0D 20 F7 CD 40 00 76`), cylinder 0 is FM and the rest MFM, lumps count from cylinder 1, and
BOOT/SYS and DIR/SYS have `56 78 12 34`, so that pair is FORMAT output there too. NEWDOS/80 3.0's FORMAT writes
Apparat's passwords `56 78 12 34` on BOOT/SYS and DIR/SYS, and 2.x's TRSDOS's `60 7F 1F B2`
and `A7 1D F9 E5`, so `56 78 12 34` on a 2.x disk came with the system. TRSDOS 3.0's FORMAT
writes 0xFC at 0xCB or `FF FF FF FF` as BOOT/SYS's passwords; TRSDOS 2.0's writes 0x20.

### Boot loaders

Some disks have a DOS's directory but a boot sector that starts something else. The DOS name says
which DOS laid out the disk; the boot loader (`Trsdos.bootLoader`, a `BootLoaderName`) says what
booting it does. They're two answers: a FreHD boot floppy made by TJBChris's FreHDDisk is "LDOS 5.3,
boots FreHD", and the DOS's own rules still decide how to write it. None of the loaders
is in `DosFamily` or `BootSectorDos`. Most disks have no loader, since the DOS boots itself.

The loader is found by its boot sector (cylinder 0 side 0, sector 0, or sector 1 for a disk that the
Model III ROM boots), and doesn't depend on what the GAT says.

- **FreHD's boot floppy** loads `FREHD.ROM` from the FreHD's SD card, which boots the hard disk. Its
  boot sector shows "Loading FREHD.ROM ..." and, if the FreHD doesn't answer, "FREHD.ROM not found."
  or (in FreHDDisk) "ERROR LOADING FREHD ROM". The handshake is `OUT (C5h),A`, `IN A,(C4h)`,
  `CP FEh` (`D3 C5 DB C4 FE FE`), which is in sector 0 of every FreHD floppy that we have, at
  different offsets, so we look for those six bytes anywhere in the sector. FreHDDisk's source
  (`src/core.asm`) reads `LD A,MODEL; OUT (197),A; IN A,(FREHD)`, so `3E nn` comes right before the
  handshake, and `nn` is the model that the loader tells the FreHD: 1, 3, 4, or 5 for the Model 4P.
  `BootLoaderName.model` holds it when `3E nn` is there. FreHD134's sector 0 has `3E 01` too; its
  sector 1, the Model III half, works the model out instead. FreHDDisk writes its loader onto a blank
  LDOS 5.3 disk (Model III, 4, and 4P) or a blank TRSDOS 2.3 disk (Model I), so those four keep their DOS
  names. The three FreHD134 disks (Ira; dated 10/18/22 or 09/13/23) list only BOOT/SYS and DIR/SYS,
  have 0xFF at GAT 0xCB, and have DIR/SYS passwords (`D7 2D`, `D5 52`) that no DOS of ours writes, so
  they're "Unknown DOS" that boots FreHD, and are written only under `--dos`. The older prefix
  `00 FE xx ED 56 CD C9 01 3E 01 D3 C5 DB C4` matched only FreHD134.
- **Big Five's BFLOADER** boots a game with no DOS (Ira: sector 0 seeks to cylinder 2, reads an
  address, and loads a /CMD-format module; on the dual-boot disks sector 1 is a Model III loader that
  reads one from cylinder 18 on). It's found by the boot sector's opening,
  `00 FE xx 31 FC 41 CD C9 01 F3 21 EC 37 36 D0 CD A5 42` (the directory cylinder is ignored). The
  disks' directories are in a layout that some DOS's FORMAT would write, so their DOS names come from the
  GAT, as for any disk ("TRSDOS 1.x" or "Unknown DOS"), but they aren't that DOS's to write: BFLOADER
  refuses to be written whatever the DOS says, and `--dos` is a forceable mismatch.

- **Kim Watt's transfer programs** (Breeze/QSD, 1981-82) are for publishers who shipped programs on
  disks that copy their files to the buyer's own DOS disk. There are three loaders, from the most to the
  least specific:
  - **SuperMOVE** (1982) is in ordinary system files (PMOVE1/SYS or SMOVE1/SYS for the Model I, PMOVE3/SYS
    or SMOVE3/SYS for the Model III). Its sign-on is `SuperMOVE - Mod I Transfer Utility` (or `Mod II`
    or `Mod III`), and its notes say "LDOS, DOSPLUS, MULTIDOS use COPY", which is why a banner search must not
    take those names for the disk's DOS (see "MultiDOS, Z'DOS and Esoteric"). (Ira, #177, December 2026.)
  - **The File Transfer Utility** (1981-82) is kept on the boot track and the cylinders after it, the Model
    I program on cylinder 1 and the Model III one (`File Transfer Utility III`) on cylinder 3. Its sign-on
    is `FILE TRANSFER UTILITY ... by Kim Watt`, split across sectors that aren't in the text's order,
    sometimes with control characters between "by" and the name or cut inside "Kim Wa|tt", so we look in
    each of cylinders 1 to 3 for "file transfer utility" and for "kim wa", in any case and with bit 7
    stripped, separately. (Modem-80 3.0 Sets 1 and 3 need the shorter name; Variable Finder, TASMON 2.12,
    and PowerDRAW 1.0 Set 1 are matched either way.) His LDOS edition keeps
    the program in XFER1/SYS and XFER3/SYS, signing on as `LDOS File Transfer Utility  **  by Kim Watt`,
    which #177's pattern first called SuperMOVE; we give it the File Transfer Utility's name. (Ira, #177.)
  - **Kim Watt's boot loader** is any of his four boot sectors, with no sign-on of either program.
    Their openings, ignoring byte 2 (the directory cylinder), are in `BootLoader.ts`; Ira's #179 lists
    them. The earliest, `00 FE xx 31 00 42 21 43 42 CD C9 01 01 FF 4D ...` with "SuperBOOT" in plain
    text, is also on about 40 Adventure International game disks whose GAT names TRSDOS 2.0, on
    Make-80 1.2 (which boots "MAKE-80 Version 1.2 by Kim Watt", not a transfer program), and on NEWDOS 3.0
    disks. So a boot sector alone gives no rules. (Ira, #179, gave all 24 of his disks the transfer
    rules from the boot sector alone; we leave the ones with no sign-on to `--dos`.)

  The File Transfer Utility's disks list only the programs they carry, with no BOOT/SYS or DIR/SYS, so the
  TRSDOS 2.3 layout's need for two hash hits failed on a disk with one program: Cribbage (19xx) and Faster 1.0
  Set 1 were read through the Model III directory that their dual-boot editions keep on cylinder 6 (TRSDOS 1.3
  layout, its files on cylinders 28 on, which the Model I GAT marks used), and killing one of two programs on
  Cribbage 2.5, TASMON 2.12 or Trakcess 1.4 was refused after the change. One hit is enough when Kim Watt's boot
  sector names the directory's lump in its byte 2, as DIR/SYS naming it is.

  That keeps the Model I directory in the running, but on the dual-boot editions it still lost to cylinder 6
  whenever a kill left it with fewer hits than the Model III directory has: the kill takes entries out of the
  Model I directory only, so the scores stopped tying, the disk read as TRSDOS 1.3 after the change, and the
  save was refused ("the disk's version reads as 1 instead of 0"). This hit 12 disks in the archive, every
  kill of any file on them (Cribbage 2.5, Modem-80 3.0 Sets 1-3, Pandemonium, Piano-85, four PowerDRAW 1.0
  images, TASMON 2.12, and Variable Finder when four of its five files go). So among candidates that aren't
  disqualified, one whose lump the boot sector names, and whose directory lists no DIR/SYS, sorts before the
  hash score. A DOS disk booted through his loader keeps its DIR/SYS and isn't affected: Tic-Toc-80's
  Utilities Disk, whose boot sector names cylinder 9 while DIR/SYS names 17, still reads through 17.

- **ZIPCOPY** is David Goben's 1991 disk copier, in ZIPCOPY/SYS. Its sign-on is `ZIPCOPY 3.0 - ... Disk File
  Transfer Utility` (the version is the first number, and the loader shows as "ZIPCOPY 3.0"), and its note
  says that any DOS "such as MULTIDOS, DOSPLUS, LDOS, and LS-DOS 6" that reads double-density LDOS-type disks
  can use the disk, which must not name the DOS (see MULTIDOS_WORD, under "MultiDOS, Z'DOS and Esoteric").
  The disks are 40-cylinder double-density LDOS-type data disks with the directory on cylinder 20, three
  granules of six sectors per cylinder, and `00 05 C2` at GAT 0xCB to 0xCD. Ira has 111, among them Computer
  News 80's Symphony-90 library. (Ira, #178, December 2026.) Symphony-90 Library Disk 001 is in the suite.

  The directory on these disks is LDOS 5's, on the TRSDOS 2.3 layout, so for an unknown DOS SuperMOVE, the
  File Transfer Utility, and ZIPCOPY give LDOS 5's rules. ZIPCOPY says the disk suits LDOS-type DOSes on the
  Model III too, and GAT 0xCB is 0, so LDOS 5's rules fit better than TRSDOS 6's. A recognized DOS keeps its own. Le Script 1.35, which boots
  SuperMOVE, is named "DOSPLUS 3.2" on the strength of 0x32 at GAT 0xCB alone: there's no banner, its boot
  sector is Kim Watt's, and its system files' passwords (`96 42 96 42`) and dates (bytes 1 and 2) are in a
  form that LDOS 5 and DOSPLUS share. That's weak evidence, since 0x32-0x34 on LDOS 5.1 disks is also put
  down to BACKUP copying the source disk's GAT, so the disk is written by DOSPLUS's rules and shown as
  booting SuperMOVE.

Rules. A recognized DOS decides the rules, whatever the loader says. An unknown DOS gets its
loader's: a loader can give a rule set (SuperMOVE, the File Transfer Utility, and ZIPCOPY give LDOS 5's), have no
opinion (FreHD and Kim Watt's boot loader, so the disk stays an unknown DOS and `--dos` works), or refuse
(BFLOADER, whatever the DOS). `ruleSetForDisk()` in
`TrsdosRuleSet.ts` is the one function that applies this.

### Programs outside files

Some self-booting disks have a DOS's GAT and directory but keep their program in no file, and the GAT marks it free. The
loader reads it from fixed sectors. Infocom's Model I originals (Enchanter, Infidel, Planetfall, Sorcerer) are like this,
and so are RSM-2D, ACCEL3, Sea Dragon and Super Utility 1.3. Their GATs name a DOS (TRSDOS 2.x on most), so they were
written like that DOS's data disks, and a new file went over the program.

`countSectorsOutsideFiles()` finds them: a boot sector that is no DOS's and that a ROM can start, no transfer program of
its own (SuperMOVE and the like keep theirs in files or on the boot track), nothing in the directory but BOOT/SYS and
DIR/SYS, and sectors in free granules that aren't filler. The write gate then wants `--force`. Of the 7,367
TRSDOS-family images in Ira's archive that were writable (December 2026), 30 fit. In our emulator all 30 start as
archived. After files were added, 29 of them fail, 18 of those from a single file of 12,000 bytes; Flight Simulator T80-FS1
Set 2 still reached its cockpit. The files matter to the test: 64 other disks with their own loader and data in free
granules list files, and none that took new files failed to start, since there the data is left from deleted files.

The same goes for a disk whose files were all killed: the data is theirs. An entry that a KILL left in the directory shows
that, so such a disk doesn't fit. TRSDOS 1.3's and 2.x's KILL zeroes the whole entry, so after one of those nothing on the
disk tells the two apart, and a later command wants `--force`; within one `disk` command the session remembers that the
disk had its program in files. In Ira's archive, 24 self-booting disks were writable until their files were killed
(22 keep the entries, 2 are TRSDOS 2.x). Of the 48 disks that had the reason, only Galactic Patrol has killed entries,
and it's still refused because it names no DOS.

### Booting as ground truth

The banner a system disk shows when it boots is the most direct evidence of its
DOS and version. In October 2026, every disk in `ira/all-dos` (1,000 images, Ira's
collection of DOS disks) was booted, Model I and III disks in trs80-tool's
emulator and Model 4 disks in trs80gp, and the screens are in the regression
suite's `boot-screens/`; `disks/ira/all-dos/README.md` there compares them with
the filenames and with our detection. The banners corrected 19 filenames, and the
`os` facts in the sidecars record what each disk should be named.

### MultiDOS, Z'DOS and Esoteric

V. B. Hester's MultiDOS (published by Cosmopolitan Electronics through 2.10 in
1987, and by Hester himself from 4.01 in 2005 through 6.20 in 2022), Cosmopolitan
Electronics's Z'DOS, and Hester's Esoteric for the Model 4 draw their names in graphics characters, with the rest
of the banner as text beside it. All three keep it in the resident system file:

| DOS | Resident file | Banner text | Version |
|---|---|---|---|
| MultiDOS 1.0, 1.1 (Model III) | `DOS/SYS` | `Model III, Version 1.1` | as shown |
| MultiDOS 1.2-1.6 | `DOS/SYS` | `TM` graphics `MODEL I,` graphics `VERSION` graphics `1.3D` | 1.3D, 1.6aS, 1.6c |
| MultiDOS 1.7-6.20 | `SYSRES/SYS` (1.7: also `RESIDENT/SYS`) | `tm  Model 4, Version 2.10` | 1.71S, 4.01, 6.20 |
| MultiDOS 1.6K | `DOSRES/SYS` | `Multidos 1.6K (C)1983 Cosmopolitan Electronics Corporation` | 1.6K |
| Z'DOS 1.0 | `DOS/SYS` | `Model III,` 0x80 `Version` 0x80 `1.00` (no "tm") | 1.00, 1.00D, 1.00S |
| Esoteric 2.11-3.20 | `ESORES/SYS` | `Version 3.20` (no model, no "tm") | as shown |

- **The version's letters are part of it.** D, S and P are the double, single and
  "pseudo" density editions (which the filenames also give), K appears on
  editions customized for other companies (Computer Shack's 1.5SK, Merlin's 1.6K,
  and the 1.3K and 1.5K on Computer Shack's and Sunburst's software disks), and a lower-case letter is a revision (1.3a, 1.6c, 1.6d). The banner is
  the only reliable version on a system disk: GAT byte 0xCB there isn't FORMAT's,
  and FORMAT's says 0x10, 0x17 or 0xFF for whole ranges of versions (Ira's table
  in "Boot sector code by DOS").
- **Data disks** are named from FORMAT's stub and 0xCB, as "Boot sector code by
  DOS" says, which gives a version or a list of them ("MultiDOS 1.6", "MultiDOS
  1.7, 1.7.1 or 1.71"). FORMAT also leaves AUTO text in the GAT (`MULTIDOS format.(c) '85
  C. E. C.`), which DIR/SYS covers, so the bare "MultiDOS" banner matches data
  disks too; the stub refines it.
- **DIR/SYS's passwords name the release** that copied its system to a disk, since
  each release writes its own (Ira). They're kept on few used disks (18 of Ira's 71),
  so a match confirms and a mismatch says nothing. Ira's table, of which our
  disks confirm the four marked, on the twelve with the 4.01 stub (the utility disks
  of the 4.01-6.20 and Esoteric sets), which are named by them:

  | DIR/SYS | Versions |
  |---|---|
  | `FF FF FF FF` | 1.0-1.3, 1.6 (Model III) |
  | `89 AB CD EF` | 1.4-1.6 (and 1.x bare disks) |
  | `9A BC DE F0` | 1.0, 1.2D (Model I bare disks) |
  | `52 44 96 42` | 1.7-2.0 |
  | `52 44 00 07`, `FF FF 00 07`, `FF FF 00 14` | 2.10 |
  | `B2 21 00 00` | 4.01, 5.11, Esoteric 2.11 |
  | `C4 B6 00 00` | 5.00 |
  | `D4 3E 90 00` | 5.10 |
  | `B1 01 00 00` | 5.11, Esoteric 2.12 (confirmed) |
  | `BE EB …` | Esoteric 2.12 |
  | `BD 18 …` | Esoteric 2.11 (confirmed) |
  | `D2 44 00 00` | 6.00, Esoteric 3.00 (confirmed) |
  | `D6 63 7B C0` | 6.20, Esoteric 3.20 (confirmed) |

- **"MULTIDOS" over and over** fills unused sectors on some disks that other DOSes and
  loaders formatted later (two DOSPLUS 3.3 `LOAD-80` disks, and `Defense Command`), so
  runs of it on the boot track don't make a disk MultiDOS.
- **Nor does a user file's text on the boot track.** LDOS and NEWDOS/80 give the boot track's free granules to
  files like any others, and a file's data there can name MultiDOS or its publisher: a PowerMail 1.10 data disk
  (LDOS 5.1) has a mailing list there with a dealer "Cosmopolitan Elec.", and two Alternate Source public domain
  disks (NEWDOS/80) have CLRDIR/CMD there saying "Model I/III MULTIDOS 1.x required." So the boot track's text
  counts only outside the sectors that user files own. System files stay in, since MultiDOS's own resident
  (SYSRES/SYS on the Model I double-density disks) is one (Ira, #182, December 2026). Nor do the granules that
  the GAT says are free: killing DATA/ML on that PowerMail disk leaves the mailing list in free granules of the
  boot track, and killing TRACK/DOC on Public Domain Disk 09 Set 2 leaves its "MULTIDOS is a Trademark of
  Cosmopolitan Electronics", and either disk then read as MultiDOS, so one kill made the next write impossible.
- **Nor does "MULTIDOS" in a list of DOSes, or glued to other text.** Programs shipped on disks that any DOS
  can read say so in their notes ("LDOS, DOSPLUS, MULTIDOS use COPY" in SuperMOVE; "such as MULTIDOS, DOSPLUS,
  LDOS, and LS-DOS 6" in ZIPCOPY), in their system files and on the boot track, and MultiDOS's fill can be left
  inside another DOS's DIR/SYS ("MULTIDOSMIN" on ten DOSPLUS-formatted NewScript 7.x disks). So "MULTIDOS" counts
  only as a word of its own, and not within 24 characters, in the same sentence, of LDOS, TRSDOS, LS-DOS,
  DOSPLUS, or NEWDOS. MultiDOS's own texts still match: "* - MULTIDOS - ** (c),(p) 1983 ** Cosmopolitan", and
  "MULTIDOS (c) 1981,1983 C.E.C.". Of Ira's 8,540 disks, 181 were named "MultiDOS" by such text; with the rule,
  170 are "Unknown DOS", ten DOSPLUS 3.4, and one TRSDOS 6.2 (Ira, #176, December 2026).
- **`DOS/SYS` isn't all loaded.** Before 1.7 it's a 75-byte CMD loader, then a
  transfer address, then the resident itself (about 7K), which the boot sector
  reads directly. So the banner is past the transfer address, where for other
  DOSes we ignore bytes as leftovers.
- **Hard disk editions** (`XSYSRES/SYS`, `XESORES/SYS`) say "5.11HD" or "3.20HD",
  and can be older than the floppy's resident: Esoteric 3.00's system disk has a
  3.00 `ESORES/SYS` and a 2.12HD `XESORES/SYS`. A floppy boots the one without HD.
- **Some residents aren't in any file.** The single-density Model I editions
  (1.4S, 1.5S, 1.5SK) and Z'DOS 1.00S keep theirs on the cylinder below the
  directory (the banner is on cylinder 16, sector 9), and the pseudo-density
  editions (1.2P-1.7P) and 1.6c on the boot track, where the banner is
  `Multidos` graphics `1.6C` graphics. Neither is covered by a directory entry.
- **MultiDOS 1.0-1.2 for the Model I keep their banner backwards** in the boot
  sector (`0.1 noisreV ,metsyS gnitarepO ksiD repuS ,soditluM`), which copies it
  to the screen from its end, writing each character and flipping its case if it
  reads back differently (a Model I without the lowercase modification). The
  banners: `Multidos, Super Disk Operating System, Version 1.0` (also on the disk
  labeled 1.1), `Multidos, Double-Density Disk Operating System, Version 1.2D`.

### Reading MultiDOS dates

Where an entry keeps its date depends on the release (see the table in "Writing MultiDOS 2.10 and later").
`Trsdos.dateForm` (a `TrsdosDateForm`) says which form a disk's entries use, and `decodeDirEntry()` reads them by
it. It comes from the same rule sets as the writer's (`ruleSetForDosName()`), so the reader and the writer agree:
`MULTIDOS_2_10` for a disk named MultiDOS 2.10, and `MULTIDOS_4` for one named MultiDOS 4.01 or later, Esoteric,
or "MultiDOS or Esoteric" (the data disks of their FORMATs). A MultiDOS with no version, 1.x and 2.00 keep the date
in bytes 1 and 2. Measured on Ira's disks (December 2026, #74 and #76) and checked by booting each DOS in
trs80-tool's emulator, running `DIR (A,I,S)`, and comparing every line's date, hour and minute with `dir --system
--json`: all 229 files of five 2.10 disks (Model I, III and 4) and all 351 files of seven disks of 4.01 (Model I
and III), 5.00, 5.10, 5.11, 6.20 and Esoteric 3.20 match.

#### MultiDOS 2.10: time stamps in bytes 18 and 19

2.10 keeps 2.00's date in bytes 1 and 2 and the update password in bytes 16 and 17, and puts a time stamp where
the access password was, in bytes 18 and 19, in LDOS 5.3's form (big endian: hour << 11 | minute << 5 | year -
1980). It has no access password. The decoder takes the hour and minute from the stamp and the year as 1980 plus
the stamp's bits 4 and 3 and byte 2's bits 2 to 0. This isn't `hasTimeStamps`, whose rules are LDOS's: there,
system files are left undated and a blank password hash means an old entry with no stamp, and neither is true here.

- All 229 entries on the five disks, the 102 system files included, have a stamp with a valid hour and minute,
  and its low three year bits always equal byte 2's. 135 of them are 00:00, which the DOS shows as `00:00` too.
- Seven files on the Model 4 double-sided disk have byte 2's year 1982 and the stamp's 1990, and 2.10's DIR shows
  them as 10/31/90, so the year's two high bits come from the stamp.
- 2.10's DIR uses the stamp whatever it holds: with bytes 18 and 19 patched to `96 42` on a file dated 10/25/87
  it shows `10/25/87 18:50`, with `2A 91` `10/25/03 05:20`, and with `FF FF` on HELP/CMD `09/07/11 31:63`. The
  decoder follows it, except that a stamp whose hour or minute is out of range gives no time and leaves the date as
  bytes 1 and 2 have it.

#### MultiDOS 4.01 and later: dates in bytes 16 to 19

From 4.01 (there was no 3.x), MultiDOS and Hester's Esoteric keep a file's one password hash in bytes 1 and 2 of its
entry and its date and time in bytes 16 to 19, each a big-endian word in MS-DOS's form: (year - 1980) << 9 | month << 5
| day, then hour << 11 | minute << 5 | seconds / 2. The decoder reads the access password from bytes 1 and 2, no
update password, and the date and time from bytes 16 to 19. Read as a 1.x entry, the blank hash `96 42` in bytes 1
and 2 was 06/08/1982 on every file, and `FF FF` (on most system files) 03/31/1988.

- On the 49 disks of 4.01 to 6.20 and Esoteric, all 1,670 user files and all 758 system files have a valid date and
  time there, the user files from 1980 to 2023.
- Bit 15 of the date word is set on 106 of the system files and 12 user files. It isn't part of the date: CLOSE/ASM
  in Hester's source for 5.10 and Esoteric 3.20 sets bit 7 of byte 16 to mark a MEGADISK/XMEMDISK file, and the
  dates only make sense without it (BOOT/SYS of a data disk that 4.01's FORMAT made on 12/04/25 has `DB 84`, which
  is 12/04/2025 with bit 15 cleared), so it's masked. The DOS's DIR drops it too.
- Zeros, or anything that isn't a date and time, is no date; the DOS shows `00/00/00 00:00:00` for them.
- HELP/CMD (`28 E4 80 00`) is `07/04/00 16:00:00`, T3/CMD (`00 21 00 00`) is `01/01/80 00:00:00`, and INSTALL/CMD
  on 4.01 to 6.00 is `02/02/91 18:50:04`: its bytes 16 to 19 are `96 42 96 42`, blank password hashes left by a
  conversion, which the DOS reads as a date with bit 15 dropped, as the decoder does.

### Writing MultiDOS

What the writer (`TrsdosRuleSet.MULTIDOS`, `--dos multidos`) does, and why. The manuals aren't in our library, so
the DOS's own rules here are Ira's reading of the MultiDOS manuals (1982, 1984, 2010) in issue #28, and the rest was
measured on the 162 disks of the collection that are named MultiDOS (November 2026).

- **Releases.** Only 1.x (every edition letter: D, S, P, K, a, c, d) and 2.00 are written under these rules. Their
  directory entries have the date in bytes 1 and 2 and the password hashes in bytes 16 to 19. The later ones don't,
  and have rule sets of their own (see "Writing MultiDOS 2.10 and later"):
  - **2.10**'s access password bytes (18-19) hold a big-endian time stamp in LDOS 5.3's form (hour, minute, year
    since 1980): `00 05`, `00 06`, `00 07` on most of its files (Ira: FIXDATE in 2.1x).
  - **4.01 on** keep the access password in bytes 1 and 2 (`96 42`, the blank hash, on nearly every user file) and
    the date and time in bytes 16 to 19 (Ira: FIXDATE in 3.xx, which moves the access password to the old date
    bytes).

  The decoder reads both forms (see "Reading MultiDOS dates").
  - A **MultiDOS with no version**, **MultiDOS II** (Cosmopolitan's other DOS) and the **"MultiDOS or Esoteric"**
    disks aren't written either.

  A file that a later release wrote can be on a 1.x disk and looks like a 1.x entry, so `attrib` sets neither
  passwords nor dates, and a file that replaces another keeps the old one's bytes 1, 2 and 16-19.
- **New entries.** On the 1.x and 2.00 disks, byte 1's high nibble is 0 on 1,389 of 1,412 user files (0x20 on 14,
  0x40 on 7, 0x80 on 2), so a new file gets the month alone there and the day and year since 1980 in byte 2, as in
  the LDOS line, or zeros for no date. The years are 1980 to 1987. Passwords are the blank hash `96 42`, as on 480
  of those files (685 have update hash `FF FF`).
- **KILL** clears only the in-use bit, and RESTOR sets it back; CDIR zeroes unused entries (Ira, 2010 manual). The
  writer clears bit 4 and the HIT byte and frees the granules, except the boot sector's (cylinder 0, granule 0):
  the directory has no BOOT/SYS, so killing the file that holds it (DOS/SYS on 1.x, SYSRES/SYS on 1.71 and 2.00)
  would otherwise let the next file overwrite the boot sector. The writer never gives that granule to a new file,
  on any DOS, even where the GAT says it's free.
- **Extended entries** aren't written: the 1.x and 2.00 disks have one between them (`90`, then zeros).
- **FORMAT's marker.** 1.x's FORMAT writes `NoDOS/Ind` (mixed case, attribute 0x5F, hash 0x94) where other DOSes put
  BOOT/SYS; six disks of ours have it, at DEC 1 after DIR/SYS at DEC 0, with passwords `01 23 45 67` or `FF FF FF FF`
  (Ira's bare 1.0 disks have `12 34 56 78`, at DEC 0 before DIR/SYS). It's FORMAT output, not a file, so the writer
  won't kill, rename, replace or change it.
- **System files' slots.** They aren't the 2.3 family's:
  - 1.0-1.6 (DOS/SYS, DIR/SYS, DOS0-DOS9/SYS, EDIT, RENUM, CREF and ERROR/SYS) take the first 16 slots in DEC
    order: entry 0 of directory sectors 0-15 on a 16-sector directory, or entries 0 then 1 of sectors 0-7 on an 8-sector
    one; PACK/SYS follows at DEC 0x20. DIR/SYS is at DEC 0 on the Model III releases and 1 on the Model I ones, after
    DOS/SYS.
  - 1.7 and 2.00 put Command/DOL, Allocate/DOL and the rest in entries 0 and 1 of sectors 0-11, and DIR/SYS and
    SYSRES/SYS (1.7: RESIDENT/SYS) in entries 6 and 7 of the **last** directory sector (DEC 0xCF and 0xEF on a
    16-sector directory, 0xC7 and 0xE7 on an 8-sector one). A 1.7 data disk has DIR/SYS at 0 and `NoDOS/Ind` at 1.

  Which release copied a system to a disk can't always be told, so the writer keeps entries 0 and 1 of the first 16
  directory sectors and entries 6 and 7 of the last free of new files on every disk.
- **GAT bytes 0xCC and 0xCD** come in two forms. 1.x writes the number of lumps and of physical cylinders (`28 28`,
  `23 23`), and so does every release on a "P" density disk (`46 28`: 70 lumps, 40 cylinders; `3D 23`; `8E 50`).
  From 2.0 they're LDOS's (`05 42`, `05 65`), except that one 2.0 disk (`Bright-412`) gives granules per cylinder
  rather than per track. Ira adds that MultiDOS's `CAT (X)` writes the counts form into NEWDOS/80 disks, whose
  writer doesn't read these bytes. The writer needs one form to agree with the decoded layout: in the counts form
  0xCC must be the lump count for 0xCD's cylinders, and in the LDOS form the density, sides and granules must match.
  The cylinders may be the image's or fewer, never more, except in the counts form on a "P" density disk, whose two
  bytes are two different numbers that agree with each other (`46 28` on a 35-cylinder image of `MultiDOS v1.3P`,
  whose DIR says `40/70 tracks`). A form that gives the image's wins, and two forms giving two different smaller
  sizes count as neither.
- **The lockout table gives 1.x's size.** MultiDOS 1.3a, 1.6 (Alphabit's "Lazydos") and 1.7's DIR take a disk's
  cylinders from the lockout table, not from 0xCC and 0xCD: one past the last byte at 0x60 that isn't `FF`. A copy of
  a 40-cylinder disk with 0xCC and 0xCD ZAPped to `77 99` still shows `40/40 tracks` (1.3a, 1.6) and `40 log 40 phy
  cyls` (1.7), and with the lockout bytes for cylinders 36-39 set to `FF` it shows 36 and 104 granules instead of 116,
  whatever 0xCC and 0xCD say; an `FF` in the middle of the table changes neither (December 2026). 1.x FORMAT
  itself writes the counts form (1.3a's and Lazydos's FORMAT both give `28 28` on 40 cylinders), but some disks
  carry other bytes: four Lazydos disks have `05 00`, the 1.3a system disk `28 45`. So on a one-sided 1.x or 2.00
  disk whose lumps are cylinders, when neither form agrees, the lockout table is the size, provided every byte up to
  its end has the bits past the lump's granules set as FORMAT writes them (`F8`, `FA`, `FC`). It may be more than the
  image has: eight disks imaged with fewer cylinders than they were formatted with (35 of 40 or 41, 40 of 41, 41 of
  42) show it, and their DIR counts the missing cylinders' granules as free. The writer never allocates past the
  image, and a file that runs past it is damage, as on `MultiDOS v1.7.1 [M4][Set 2]`, whose EDIT/BOL is missing 90
  sectors. A smaller size is the disk's size for `trim` too, and the writer then needs nothing on any cylinder past
  it to be part of the disk, by the tail analysis (see "Tails past the disk's end"): each track a re-read,
  unformatted, or formatted like the disk, and no file, free space, boot pointer, protection sign, IDs naming
  another cylinder or other format on it, and the tail not too long to call leftovers. A track formatted like the
  disk may hold data an earlier format left: the DOS can't see it, and since the GAT has no free space past that
  end, nothing is ever allocated there, so a write leaves it as it is. Of the three 1.7 disks imaged with 41
  cylinders (`28 28`), `MultiDOS v1.7.0 [M3][Set 4]`'s cylinder 40 is 18 sectors of `6D B6`, the filler of 1.7's
  free sectors on every Model III 1.7 disk, so it's written. MultiDOS 1.7's own DIR shows that written copy as
  `39 log 39 phy cyls`, with the free granules we count: 39 is the lockout table's count, whose byte for cylinder
  39 is `FF`. The two `MultiDOS v1.7D [M1][DD]` disks' cylinder 40 has its own IDs but holds an earlier format's
  data (an adventure game's room text in sectors 0-16, the MULTIDOS fill in 17). They were refused until December
  2026, when Ira asked why a cylinder the DOS can't see stopped the write: they're written now, and cylinder 40
  comes through every write byte for byte. (Their SYSRES/SYS used to read as missing 8 sectors, which aren't
  damage: see "The resident on a Model I double-density disk" below.) A tail cylinder with IDs naming another cylinder,
  or formatted another way, holds no data when every sector on it is one byte or two alternating (FORMAT's filler), so
  it doesn't keep the disk from being written either: `Esoteric DOS v2.11 Disk 2` (cylinders 40-42 of `6D B6`, 41's
  IDs saying 43 and 42's saying 40, an 80-track drive's overrun), `Super Directory v2.4` (40 and 41 of `6C 6C`, 41's
  IDs saying 69) and the `Color Computer Disk Transfer Utility v1.2` (a 35-cylinder single-density disk whose
  cylinders 35-39 are an earlier double-density format's 18 sectors of `6D B6`). Refused by the size checks, one of
  the 1.x and 2.00 disks: a 1.6 disk (`Boss`) whose `12 12` reads as 18 cylinders on a 40-cylinder image, with nothing
  in the GAT past cylinder 17, but a tail too long to call empty: cylinders 18-35 carry IDs for 0-17 and a second copy
  of the disk's data, and 36-39 are unformatted, which a person should look at before anything writes it. (Two 1.5K
  disks with `DD DD` and the 1.71 disk above are sized by their lockout tables but refused as damaged.)
- **The resident on a Model I double-density disk.** The boot track is single density, 10 sectors, but the resident
  file (SYSRES/SYS, or RESIDENT/SYS on some 1.7 disks) claims all three 6-sector granules of cylinder 0 and two of
  cylinder 1 (26 sectors on 2.10 and 5.x, 30 on 1.7D and 2.00), as if cylinder 0 had 18 sectors. Sectors 10-17 of
  cylinder 0 were never formatted, so they're left out of the file as they are of BOOT/SYS on other DOSes, and the
  file isn't counted as damaged. The DOS doesn't load its resident through this entry: 1.7D, 2.00 and 2.10 for the
  Model I boot from these disks in trs80-tool's emulator, and their DIR and FREE agree with ours (December 2026).
- **Lockout table.** 0x60-0xBF is LDOS's lockout table, by granule (FORMAT locks out flawed granules), except on
  "P" density disks and hard disks, which have none (FORMAT leaves 0xFF). The granule map already ignores it where
  lumps aren't cylinders, which covers "P" density.
- **Two sides.** MultiDOS makes disks with a volume on each side (`SI=2`) as well as one volume over both. None is in
  the collection: on all 19 two-sided MultiDOS images every sector of side 1 says side 1, and all but three allocate
  both sides. A volume on side 1 would have its own directory, and DIR/SYS can't be killed, so the writer refuses a
  two-sided image that allocates one side only when some sector of side 1 holds an entry in use for BOOT/SYS or
  DIR/SYS at the start of a slot (`MultiDOS 1.5K`'s `Teasers by Tobbs` has one on cylinder 19), and one whose side-1
  IDs say side 0, as a disk formatted as two single-sided volumes would. With no directory there, the sides check of
  the write gate decides. 2.10 and later write GAT bytes 0xCC and 0xCD in LDOS's form with the two-sided bit (0x65 on
  all 15 of their two-sided disks, 0xC2 on Lazy Writer 3.5's one-sided MultiDOS 2.10 disk, whose side 1 holds an
  LS-DOS disk's leftovers and no directory), so that form proves the sides. 1.x's counts form doesn't, so a one-sided
  1.x disk in a two-sided image is writable only when its second side shows that the DOS doesn't use it (see
  "Allocation sides are not media sides"). `Super Directory v2.5`, whose side 1 and cylinders 35-39 hold an earlier
  double-density format's data, stays refused, by its tail.
- **Repair** frees no unclaimed granule, since the single-density editions (1.4S, 1.5S, 1.5SK) keep their resident
  on the cylinder below the directory and the "P" editions on the boot track, outside any file.
- **The GAT's information.** Names are mixed case (`Multidos`), so `label` keeps the case. The AUTO field holds
  FORMAT's `MULTIDOS format.(c) '85 C. E. C.` until changed, and the commands on our disks start with a flag
  character (`#DIR`, `#BASIC RUN"LOGO"`, `!.CC/CMD`), so `label` won't change it. MultiDOS 1.6 keeps its retry count
  in GAT byte 0xC4, which the writer never touches.
- **Checked under the real DOS** (in trs80-tool's emulator) after add, kill, rename and attrib on copies: MultiDOS 1.7
  (Model III, double density), 1.7P (Model I, "P" density, a 16-granule file across track boundaries) and 1.0
  (Model I, single density). DIR lists the right files and free granules, COPY reads the added files into memory
  byte for byte, and new files that the DOS writes afterwards take the free space we left.
- **Not written:** create and format (Ira gives FORMAT's track layout in #28, but we have no MultiDOS boot sector to
  write), MultiDOS II, and a MultiDOS that names no release.

### Writing Z'DOS

Cosmopolitan Electronics's Z'DOS 1.00 (Model III), 1.00D and 1.00S (Model I, double and single density), all
1982, are written under MultiDOS 1.x's rules (`TrsdosRuleSet.MULTIDOS`). Measured on Ira's three Z'DOS system disks
and checked under Z'DOS 1.00 on a Model III and 1.00D and 1.00S on a Model I (December 2026):

- **It is MultiDOS 1.x.** The resident is DOS/SYS (on 1.00S the cylinder below the directory, as on MultiDOS's
  single-density editions), the boot sector of the Model III disk is MultiDOS 1.x's (`01 82 11 4D`), the system files
  are DOS/SYS, DIR/SYS (at DEC 0), DOS0-DOS9/SYS, EDIT, RENUM, CREF and ERROR/SYS in MultiDOS 1.x's slots (entry 0 of
  sectors 0-15 on the 16-sector directory, entries 0 and 1 of sectors 0-7 on the others), GAT bytes 0xCC and 0xCD are
  in the counts form (`28 28`, `23 23`), and the entries have the date in bytes 1 and 2 in MultiDOS's form (`0B 42`
  for 8 November 1982) and the password hashes in bytes 16 to 19. Z'DOS's FORMAT says "MULTIDOS Formatter Program -
  Model III - Version 3.0", and the data disk it makes is a MultiDOS 1.6 data disk (0xCB = 0x16, FORMAT's stub,
  `NoDOS/Ind`), which we already name and write as one.
- **What the DOS writes.** Its COPY keeps the source's date bytes and writes the rest of the entry as the writer does
  (`10 0C 5A B8 00` and 12 sectors for a 3,000-byte file dated 11 December 1982, which is also what the writer
  stores for `--date 1982-12-11`). Its KILL clears only the in-use bit. On the 16-sector directory it may put a user
  file in entry 1 of the first sector, which the writer keeps free.
- **Under the DOS.** A file added to each system disk is listed by DIR, read by LIST, and DIR's free granules (82,
  64, 31) are ours; on 1.00, COPY to a second name and KILL leave a disk whose free count still agrees. On a data disk
  from its FORMAT, the writer added three files (one dated), then added, killed and renamed a fourth; `DIR :1` listed
  them, LIST read the text, SUPERBASIC II ran a program tokenized for the Model III, and COPY to drive 0 gave a
  byte-identical file.

### Writing MultiDOS II

MultiDOS II (Vernon B. Hester, Cosmopolitan Electronics, 1983) is written under MultiDOS 1.x's rules
(`TrsdosRuleSet.MULTIDOS`); it has no releases to tell apart, so `ruleSetForFirstCandidate()` maps the family. It
is a DOS of its own (DIR, FREE, KILL, LIST, RENAME, APPEND, DUMP and the rest are in LIBRARY1/EXT and
LIBRARY2/EXT; there's no COPY) that boots on the Model I and the Model III. Measured on Ira's two disks, the MultiDOS
II distribution disk and Zeus Editor Assembler 1.0, and checked under MultiDOS II (December 2026):

- **Layout.** TRSDOS 2.3's from cylinder 1 on: single density, 10 sectors, 5 sectors per granule, the directory on
  cylinder 17. Cylinder 0 is a dual-boot track (see "Boot sector prefixes"). MultiDOS II takes the
  cylinder count from the lockout table, as 1.x does: DIR says "35/35 tracks" on the 40-cylinder Zeus image, whose
  lockout table has 35 `FC` bytes and whose 0xCB-0xCD are `10 00 00`; the distribution disk has 0xCB-0xCD
  `FF 24 FF` and 36 `FC` bytes. So these disks are sized by the lockout table (see `lockoutTableSize()`).
- **Entries.** System files have mixed-case names with no BOOT/SYS or DIR/SYS (Index, Resident sys, Allocate ovl,
  Command ovl, Opener ovl, Closer ovl, Doserror ovl, Library1 ext, Library2 ext), all in entry 0 of directory sectors
  2-9 and entry 1 of sector 2, and they keep a four-letter word in the password bytes ("File", "Nucl", "Gran" ...).
  User files have MultiDOS 1.x's date in bytes 1 and 2 and blank passwords (`96 42 96 42`), and the count includes a
  partial last sector. MultiDOS II's DUMP wrote `10 0C 5B 09 00` for a 9-byte file on 12/11/83, which is what the
  writer writes with `--date 1983-12-11`, and put new entries in the lowest free slot of directory sector 2, after
  the reserved entries 0 and 1. Its KILL clears byte 0 only.
- **Under the DOS.** On Zeus (Model I) the writer added a 59-byte text file and a 3,000-byte file; DIR (A) listed
  them with their dates, record counts and EOF bytes, LIST printed the text, FREE's 26 granules were our count, and
  after MultiDOS II's own KILL and RENAME our count (27) and `check` still agreed. On the distribution disk (Model
  III) DIR listed and LIST printed the added file, and FREE's 30 granules were our count.

### Writing MultiDOS 2.10 and later

MultiDOS 2.10 (`TrsdosRuleSet.MULTIDOS_2_10`, `--dos multidos-2.10`) and MultiDOS 4.01 to 6.20 with Esoteric
(`TrsdosRuleSet.MULTIDOS_4`, `--dos multidos-4`) are written by "Writing MultiDOS" in everything but bytes 1, 2 and
16 to 19 of a new file's entry. Measured on Ira's 54 disks of these releases (December 2026: 2.10 and 2.1.0 for the
Model I, III and 4; 4.01, 5.00, 5.10 for the Model I and III; 5.11, 6.00, 6.20 and Esoteric 3.20 for the Model 4) and 14
more of Esoteric 2.11, 2.12, 3.00 and 3.20, checked by booting 2.10, 4.01, 5.10, 6.20 and Esoteric 3.20 in trs80-tool's
emulator, and confirmed by Hester's source for MultiDOS 5.10 and Esoteric 3.20 (#72):

| Bytes | 1.x, 2.00 | 2.10 | 4.01 on, Esoteric |
|---|---|---|---|
| 1-2 | date | date | the password hash (`96 42` blank) |
| 16-17 | update password | update password | date, high byte first: year since 1980 << 9, month << 5, day |
| 18-19 | access password | time stamp, LDOS 5.3's form (hour, minute, year since 1980) | time, high byte first: hour << 11, minute << 5, seconds / 2 |

- **2.10.** All 229 entries on its 5 disks have a time stamp in bytes 18 and 19 whose year agrees with byte 2's,
  and its own SAVE writes `0C 27` and `96 42 7B E7` for 15:31 on 12/04/87, as does the writer. COPY keeps a file's
  bytes. A file with no date gets zeros in bytes 1, 2, 18 and 19, which 2.10's DIR shows as `00/00/00 00:00`.
  The years are 1980 to 2011.
- **4.01 on.** All 1,670 user files on the 49 disks have `96 42` in bytes 1 and 2 and a valid date and time in 16
  to 19, from 1980 to 2023. The DOS's own SAVE writes `96 42` and `5B 84 7C 81` for 15:36:02 on 12/04/25, and a
  password (COPY's `.PW`) goes in bytes 1 and 2. The Esoteric releases from 2.11 (2005) to 3.20 (2023) all write
  this form (704 user files on 14 disks). Bit 15 of the date word (bit 7 of byte 16) isn't part of the year: Hester's
  CLOSE builds byte 16 from the two-digit year since 1980 (shifted left one, with the month's top bit in bit 0) and
  keeps bit 7 from the old byte, and his memory disk drivers (MEGADISK, XMEMDISK) set it on the files they write.
  It's set on 106 of the 758 system files' dates (FORMAT gives BOOT/SYS `DB 84` on a day when SAVE gives a user
  file `5B 84`) and on 12 user files. The writer leaves it clear on a new file, so its years are 1980 to 2043, and
  `--overwrite` keeps bytes 16 to 19 as they were. KILL (CLOSE's `CKILL`) frees the granules, clears bit 4 of byte
  0 and zeroes the HIT byte, as the writer does. A file with no date gets zeros
  in 16 to 19 (DIR: `00/00/00 00:00:00`). The decoder reads the dates and times back (see "Reading MultiDOS
  dates").
- **Data disks.** 2.10's FORMAT writes the 1.7 stub with 0xFF at GAT 0xCB, which names the disk "MultiDOS 2.10".
  The FORMATs of 4.01, 5.10, 6.20 and Esoteric 3.20 write the same data disk (the 6.20 and Esoteric ones byte for
  byte; 4.01's differs at byte 0xFA of the boot sector, 0x00 where the others have 0x22), named "MultiDOS or
  Esoteric", and that name gets `MULTIDOS_4`. Both put BOOT/SYS at DEC 0 and DIR/SYS at DEC 1, with no NoDOS/Ind
  marker.
- **KILL** clears only bit 4 of byte 0 under both (0x18 became 0x08 under 2.10 and 4.01), as under 1.x.
- **System file slots.** 2.10 keeps its system files where 2.00 does. 4.01 on also have OPT/BOL and UTILA/BOL (4.01
  to 5.10) at DECs 0x43 and 0x44 or 0x64 and 0x65, and the hard disk resident XSYSRES/SYS or XESORES/SYS (5.11 on) at
  0x40, or 0x38 on the double-sided disks, so those slots are kept free of new files too (`multidos4ReservedDecs()`).
- **Everything else** is 2.00's: the GAT's LDOS-form 0xCC and 0xCD, mixed-case disk names, no AUTO command changes,
  no extended entries, and Model III Basic: SUPERBASIC on the Model 4 releases (11.08 on 6.20, 3.08 on Esoteric)
  runs programs tokenized for the Model III. Since any release's COPY can put its form of entry on any MultiDOS
  disk, attrib still sets no passwords or dates, and a replaced file keeps its bytes.
- **Checked under the DOS** on copies written with no `--dos` and no `--force` (kill, `add --binary` of 20 test
  files, an ASCII Basic program tokenized on the way in, a dated file, rename, attrib invisible), both on a system
  disk and on a data disk that the DOS's own FORMAT made: DIR lists the files with the right sizes, dates and
  attributes and the free granules that `free` gives; COPY reads every file back byte for byte; RUN and LIST of the
  tokenized program work; KILL and SAVE under the DOS leave a disk that `check` passes.
- **Model I double-density disks** of 2.10, 5.00 and 5.10 (7 of the 54) are written too: their SYSRES/SYS claims
  sectors that the single-density boot track doesn't have, which aren't damage (see "The resident on a Model I
  double-density disk" above, #73).

### MultiDOS system disks without a banner

A system disk's release usually comes from the banner in its resident (DOS/SYS, or SYSRES/SYS from 1.7). Killing
the system files leaves that text in free granules, and once a new file overwrites it the disk says only
"MultiDOS", which has no rule set. Ira's measurements (#69) give two things that survive a kill and name the
release group: the boot sector, and DIR/SYS's passwords (bytes 16 to 19 of its entry).

- **DIR/SYS's passwords:** `FF FF FF FF` on 1.0-1.3 (but `9A BC DE F0` on Computer Shack's 1.3CS, below),
  `89 AB CD EF` on Model I 1.4-1.6, `52 44 96 42` on 1.7 to
  2.00, `FF FF 00 07` on 2.10 (one 2.10 disk has `52 44 00 07`), and from 4.01 a value per release (4.01
  `B2 21 00 00`, 5.00 `C4 B6 00 00`, 5.10 `D4 3E 90 00`).
- **Model I boot sectors**, from byte 0, with byte 2 (the directory cylinder) ignored. From 1.3P to 1.6, bytes 0
  and 7 are the format type (00 single density, 07 double, 3B "P"), not the release.

  | Bytes from 0 | Releases |
  |---|---|
  | `01 xx xx 4D 32 20 40` | 1.0-1.2 (byte 1 varies by disk) |
  | `01 xx xx 4D 3A 00 42 3D 20` | 1.3 (C, D, S) |
  | `xx FE xx 3A 00 42 D6 xx 20` | 1.3P (passwords `FF FF FF FF`), 1.4D and 1.4P (`89 AB CD EF`) |
  | `00 FE xx 3A 00 42 B7 20` | 1.4S |
  | `xx FE xx ED 56 3A 00 42 FE xx 20 6E E5 FD E1 11 E2 42` | 1.5D, 1.5P, and Z'DOS 1.00D |
  | `00 FE xx ED 56 3A 01 42 FE FE 20 39 11 E3 42` | 1.5S, and Z'DOS 1.00S |
  | `00 FE xx ED 56 3A 00 42 B7 20 3A 11 DB 42` | 1.5SK |
  | `xx FE xx ED 56 3A 00 42 D6 xx 20 7B E5 FD E1 11 EA 42` | 1.6D, 1.6aD |
  | `xx FE xx ED 56 3A 00 42 D6 xx 20 76 E5 FD E1 11 E6 42` | 1.6P, 1.6aP |
  | `00 FE xx ED 56 3A 00 42 B7 20 74 E5 FD E1 11 E3 42` | 1.6S, 1.6aS, 1.6K |
  | `xx FE xx ED 56 E5 DD E1 11 00 50 43 48 CD 71 42 11 E9 42` | 1.7D, 1.7P, 1.71S |
  | `00 FE xx ED 56 E5 DD E1 11 00 4F 43 48 CD 72 42 11 EA 42` | 1.7S |
  | `00 FE xx ED 56 E5 DD E1 11 00 50 43 48 CD 74 42 11 E8 42` | 2.00, and 2.10, 4.01, 5.00 and 5.10 |

  MultiDOS II's `00 FE xx ED 56 3A 00 42 B7 20 6F` differs from 1.6S's at byte 0x0A. Ira tells 2.00 from 2.10 by a
  byte at 0x1D (`03` against `05`), but in our images it's `0E` on all of them, so the passwords decide.
- **Model III:** 1.0-1.6 start `01 82 11 4D`, as does Z'DOS 1.00, with `FF FF FF FF` passwords on both, so they
  can't be told apart. 1.7 to 2.10 carry `MULTIDOS!` from byte 3 (`00 FE xx 4D 55 4C 54 49 44 4F 53 21`), and 4.01
  on `MULTIDOS3`. Ira also has a 1.71, 2.00 and 2.10 boot sector starting `xx FE xx ED 56 3A 04 43 FE 56 C2 00 00`,
  which none of our images has.
- **The Model III 1.x resident's notice.** From 1.1 to 1.6d the Model III resident on the boot track carries
  `* - MULTIDOS - ** (c),(p) 1983 ** Cosmopolitan **  Electronics ** Corporation. *`, with a year from 1982 to 1984
  and no release. Across Ira's 8,540 disks it's only on MultiDOS 1.x for the Model III (49 disks with a versioned
  banner, all with the `01 82 11 4D` boot sector) and on nine program disks with no banner; 2.00 and later don't
  have it. Those nine have password hashes, not 2.10's time stamps, in bytes 16 to 19 of their entries. So the
  notice names "MultiDOS 1.x", which is enough for the rules, when nothing else gives the release (Ira, #180,
  December 2026).

- **LazyDos** is AlphaBit Communications's name for the MultiDOS 1.6 that its Lazy Writer and LazyComm disks boot. The
  Lazy Writer 3.5 manual (1985) calls it "a tiny version of MULTIDOS 1.6d", the same DOS with many commands left out.
  Its files keep MultiDOS's notices, so it used to be named "MultiDOS 1.x", but its prompt is `Lazydos ready`, in the
  resident on the cylinder below the directory. Four Model III disks have it, all with the floppy name `Lazy dos` and
  the date `09-09-82`: `Lazy Writer v3.4a [M3]` Sets 1 and 2 and `Lazycomm v2.2s [M3]` Sets 1 and 2. No text on them
  gives a release, so the name has none, and they're written under MultiDOS 1.x's rules as before. The Model I Lazy
  Writer 3.4 and 3.4a disks have MultiDOS 1.5SK under its own name (Ira, #298, December 2026). In the emulator, the
  LazyDos on `Lazycomm v2.2s` Set 1 listed and read the files that we added, and after it saved one file and killed
  another, `check` found no problems, and the killed file could still be restored, as after MultiDOS's KILL.

`Trsdos` uses these only when no banner or data-disk stub names the release, and only when the boot sector and the
passwords agree (`MULTIDOS_SYSTEM_BOOT_SECTORS` in `Trsdos.ts`). It names the group, such as "MultiDOS 1.6", which
is enough to pick the rules. Requiring both keeps out Z'DOS's Model I disks (1.5's boot sectors, `FF FF FF FF`
passwords) and 2.10 and later (2.00's boot sector, other passwords), and the Model III 1.x boot sector isn't used
at all. Of our images that have a banner, the 47 whose boot sector and passwords match a row all name the same
group by their banner.

Computer Shack's own edition of 1.3 for the Model I, whose banner says "VERSION 1.3CS", renames the system files:
CSN/SYS for DOS/SYS, CS0/SYS to CS6/SYS for DOS0 to DOS6, and FILES/SYS for DIR/SYS, at DEC 1 with the passwords
`9A BC DE F0` (the CS files have `FF FF FF FF`). Its boot sector is 1.3's. A program disk on it whose sector 1
holds the program's sign-on in place of the banner is named by those two, with FILES/SYS standing in when there's
no DIR/SYS (Ira, #183, December 2026).

Apparat's NEWDOS 2.1 and 3.0 and NEWDOS+ 2.1, built on TRSDOS 2.1, are written under TRSDOS 2.x's rules
(`TrsdosRuleSet.TRSDOS_2`). Ira measured 26 of his disks with them (19 named NEWDOS 2.1, 6 NEWDOS 3.0 and one
NEWDOS+ 2.1, all single density and single sided, 35 or 40 cylinders) against each thing those rules decide, and
then checked writes under the real DOS (issue #68, December 2026):

- **Entries.** All 580 in-use entries have bytes 1 and 2 zero (no file dates) and an LRL of 0. User files have the
  blank hash `96 42` for both passwords, or `81 30` / `96 42` on Apparat's EXEC-protected utilities, which is what
  the TRSDOS 2.x writer produces.
- **System files** are at DEC 0 (BOOT/SYS), 1 (DIR/SYS), 2-7 (SYS0-SYS5), 0x20 (SYS6) and 0x25-0x27
  (SYS11-SYS13), all inside the 16 slots that TRSDOS 2.x keeps, and no user file is in those slots.
- **Placement.** 16% of user files are in their hash's sector, against 12.5% by chance: the lowest free slot, as
  TRSDOS 2.x does.
- **KILL** leaves the name, passwords and extents of the 537 dead entries in place, with byte 0 = 0 and the HIT
  byte 0, as NEWDOS/80's does, so `unkill` can restore the files that NEWDOS killed. On a disk that names NEWDOS
  (`trsdosKillClearingForDisk()`), our kill does the same. The DOS's data disks name no DOS and read as TRSDOS 2.x
  by their GAT byte, so there it zeroes the entry as TRSDOS 2.x does, which NEWDOS's DIRCHECK accepts; the only
  cost is that `unkill` can't bring back a file that we killed.
- **Extended entries** are the LDOS form (`90`, the primary's DEC, zeros, and the name's hash in the HIT), but only
  two distinct files have them, so they aren't written, as on TRSDOS 2.x.
- **Under the DOS.** On copies of six disks (NEWDOS 2.1 on 35 and 40 cylinders, NEWDOS+ 2.1, NEWDOS 3.0, the
  preliminary "NEWDOS 40 TRK" 3.0, and a NEWDOS 3.0 disk with 0x53 at GAT byte 0xCB), trs80-tool killed files,
  added 20 test files and two BASIC programs, renamed one file and made one invisible. Booted under its own DOS,
  each disk's DIRCHECK found no error, FREE agreed with our count, a BASIC program read all 20 files through the
  DOS with the right checksums, and NEWDOS's own COPY and KILL then worked in the space we left.

NEWDOS+ 3.0 and NEWDOS+++ have the same banners as NEWDOS 3.0 and 2.1 ("NEWDOS - DISK OPERATING SYSTEM - VER
3.0" and "VER 2.1"), so they're named and written as those; nothing tells them apart, and the disks measured
included one of each (the NEWDOS+++ one was among those checked under the DOS).

NEWDOS+ 2.2 ("THIS IS 40 TRACK NEWDOS - VERSION 2.2", Breeze Computing's changes to Apparat's NEWDOS+) is named
NEWDOS 2.2 and written under the same rules. Its two disks, a full system disk and a partial one, measure the
same way: bytes 1 and 2 zero in all 40 in-use entries, `96 42` for both passwords on every user file but
FORMAT/CMD (update password `46 94`), system files at DEC 0 (BOOT/SYS), 1 (DIR/SYS), 2-7 (SYS0-SYS5), 0x20 (SYS6),
and 0x25-0x27 (SYS11-SYS13), and KILL clearing byte 0 and leaving the rest of the entry, as NEWDOS 2.1's does.
The system disk's FORMAT/CMD (Randolph Cook's 40-track formatter) is damaged: its load records stop at byte 1,727,
where text stands in place of the next record, and the DOS refuses it with "LOAD **** FORMAT ERROR". So no data
disk from the DOS's own FORMAT was available. On a copy of the system disk trs80-tool killed two files, added test
files, and renamed one, and on a copy of the partial disk it added eleven files (December 2026). Under NEWDOS+ 2.2
its DIR, FREE, LIST, COPY, KILL, and BASIC (RUN and SAVE) then worked, its DIRCHECK found no error, its free count
agreed with ours each time, and the files read back byte for byte.

None of these NEWDOS releases is created or formatted.

## The lump model

One model covers the TRSDOS family, NEWDOS/80 and MultiDOS. The DOS sees the
disk as a single **linear sequence of sectors**: side 0 of a cylinder, then side
1 (if the DOS allocates it), then the next cylinder, starting at the first
cylinder of the data area. A **lump** is `sectorsPerLump` consecutive sectors of
that sequence, made of granules, and maps to exactly **one GAT byte**. Extents and
the directory location are virtual positions, (lump, granule, sector within the
granule), and every family maps them to physical sectors the same way:

    linear   = lump * sectorsPerLump + granule * sectorsPerGranule + sector
    cylinder = firstDataCylinder + linear / (sectorsPerTrack * allocationSides)
    side     = (linear % (sectorsPerTrack * allocationSides)) / sectorsPerTrack
    sector   = firstSectorNumber + linear % sectorsPerTrack

The families differ only in the parameters:

| | Lump | Granule | Data area starts |
|---|---|---|---|
| TRSDOS family | one cylinder (both allocated sides) | 5 sectors single density, 6 double | cylinder 0, always: lump L *is* cylinder L |
| TRSDOS 1.3 | one cylinder | 2 sectors single density, 3 double | cylinder 0; sectors numbered from 1 |
| NEWDOS/80 | `GPL` granules (2-8) | 5 sectors | the first cylinder formatted at `SPT` |
| MultiDOS | either of the above, per disk | 5 or 6 sectors | as above |

The TRSDOS family is simply the case where a lump happens to be a cylinder. A
NEWDOS/80 lump is a run of sectors that crosses track and side boundaries freely;
it coincides with one track only when `GPL=2` on a 10-sector track, and only
then do successive lumps alternate sides.

**Verified against the whole collection (276 images).** Re-reading every file
in the 104 snapshots from its recorded extents through this mapping reproduced
2,284 of 2,300 files byte for byte. The other 16 decode cleanly under the model
where the old decoder produced errors (`dospls34.dmk`, `NEWDOS_80sssd_jv1.DSK`),
so they're old bugs it fixes. Decoding every image independently, with no
snapshots, covered 139 TRSDOS-family disks (2,028 of 2,072 load modules decode
cleanly; the rest are on disks whose names record bad tracks, or aren't load
modules under any reading), 12 TRSDOS 1.3 disks (114 of 115), and about 60
NEWDOS/80 disks covering `GPL` 2, 6 and 8, single- and double-sided, uniform and
mixed density. `GPL` 3, 4, 5 and 7 appear on no disk.

`Trsdos.logicalToPhysical()` implements this mapping (October 2026). Through the
real class, 2,294 of the 2,300 snapshot files read back identical; the other six
are on `dospls34.dmk`, whose snapshot was made reading it single-sided. The five
disks with the owner's PDRIVE settings decode to exactly those settings (`GPL`,
`DDSL`, and sides), including both `TI=CK` flippies and the 160-lump
double-sided disk, with every file clean.

What the decoder must **not** assume, because the collection breaks each one:

- **Allocation sides** come from the DOS, not the image; see the previous
  section.
- **Granule size and `GPL` aren't fixed by the DOS.** MultiDOS uses 6-sector
  granules with lump = cylinder on `MLTDOS4P.dmk` (uniform double density), but
  5-sector granules with `GPL=2` on its "pseudo density" disks, which have a
  single-density cylinder 0. Several disks whose GAT doesn't identify NEWDOS/80 (an
  Infocom loader disk, `BUSINESS`, `COMREF`) also use 5-sector granules on
  18-sector tracks, and only this model reads them. Treat (granule size, `GPL`) as candidate parameters for
  every family and let the score choose.
- **Where the data area starts.** For NEWDOS/80-style lumps it's the first cylinder
  formatted at `SPT`, which skips cylinder 0 when it's in the other density. On
  the double-sided `NEWDOS-80 v2.0 ... [German].dmk`, cylinder 0 is 5-sector
  single density on *both* sides, and only skipping the whole cylinder finds the
  GAT (36 of 36 hashes, `GPL=6`). TRSDOS-style lumps never skip anything, since
  an extent's lump byte is the physical cylinder number: on
  `trs80gp/l2-631a.dmk` (LS-DOS on an 8" disk with a single-density cylinder
  0), the GAT is on cylinder 38, which is boot byte 2, not 39.
- **The HIT index** must be linear within the directory; see the HIT section.
- **The extent count is the low 5 bits plus one** in every family that uses it,
  NEWDOS/80 included: with the +1, the extents cover the sector count of all 213
  files on the `GPL=2` NEWDOS/80 disks and all 15 on `52VFRED.DMK` (`GPL=8`); without
  it they cover 4 and 1. TRSDOS 1.3 alone stores the count itself.

## Directory entries (2.3 family)

Documented by *TRSDOS 2.3 Decoded* (page 27), the LDOS 5.1 manual (pages
210-213), the *Programmer's Guide to TRSDOS Version 6* (pages 54-57) and the
NEWDOS/80 manual (pages 99-101). They agree on the layout:

    0      attributes: bit 7 extended entry (FXDE), bit 6 system file,
           bit 4 in use, bit 3 invisible, bits 2-0 protection level
    1      flags, or in an FXDE the DEC of the entry it extends
    2      date (LDOS line only)
    3      EOF offset within the last sector
    4      logical record length, 0 meaning 256
    5-15   name and extension, space padded
    16-17  update (owner) password hash; 18-19 access (user) password hash,
           or on LDOS 5.3 and LS-DOS 6.3 the time (see "Time stamps (LDOS
           5.3 and LS-DOS 6.3)")
    20-21  sector count, LSB first ("ending record number")
    22-29  four extents: lump (cylinder), then bits 7-5 the granule within it
           and bits 4-0 the granule count minus 1
    30-31  0xFF, or 0xFE followed by the DEC of the next FXDE

Where they differ:

- **Byte 1.** LDOS and TRSDOS 6: bit 7 CREATEd (never shrinks), bit 6 modified
  since the last backup, bit 5 open (TRSDOS 6; reserved in LDOS 5.1), bit 4 date
  not set, bits 3-0 the month. NEWDOS/80: bit 7 no more space may be allocated,
  bit 6 no excess space released at close, bit 5 written since last cleared,
  bits 4-0 undefined. TRSDOS 2.3 calls the byte "overflow".
- **Byte 2.** LDOS line: bits 7-3 the day, bits 2-0 the year minus 1980. NEWDOS/80
  and TRSDOS 2.3: reserved, 0. So TRSDOS 2.3 and NEWDOS/80 have no file dates, and a
  month in byte 1 of a NEWDOS/80 entry is really flag bits. DOSPLUS 3.5 has dates and the
  DOSPLUS 3 releases before it don't (see "DOSPLUS file dates"). LDOS 5.3 and LS-DOS
  6.3 extend the year in bytes 18-19 (see "Time stamps (LDOS 5.3 and LS-DOS 6.3)").
- **DOSPLUS file dates.** Of the Model I and III releases only 3.5 dates its files. With the clock
  set to 6 May 1985, COPY under 3.3, 3.4, 3.4.1, 3.4a and 4.0 (and BASIC's SAVE under 3.3 and 3.4) left
  bytes 1 and 2 zero, and DIR has no date column there or in 3.1 and 3.2.1. (3.4.1 is a cut-down "kernel
  system" with no DATE command, so its clock was set in memory, at 0x421A-0x421C, where 3.4's DATE puts it.) The dated files on disks of
  those releases came from other DOSes. 3.5's COPY wrote `05 35`: the month with no other bits, and
  the LDOS line's byte 2. BASIC's SAVE also set bit 6 of byte 1 (`45 35`), and COPY cleared it on both
  the file it read and the one it wrote, so it's LDOS's "modified since the last backup". Every
  write dates the file anew, and with no date set it writes zeros, even over an old date. KILL and
  RENAME leave the date alone. DIR shows a file with no date as `00/00/80`. Measured by booting each
  (trs80gp, December 2026). The writer dates files as COPY does, but like the rest of its
  rules it keeps a replaced file's date unless it's given a new one.
- **A month of 0 is no date**, whatever byte 2 holds. A blank entry's year bits
  read as 1980 (1900 on TRSDOS 1.3), which is how over 8,000 files in the
  collection were once listed as dated 1980. About 50 entries have a month of 0
  with other bits in byte 2, such as day 31 (Infocom's DISKDUP/CMD) or years
  like 1904 and 1986 (SuperDOS and MultiDOS disks); none is a real date.
- **Byte 0 bit 5**: a partitioned data set in TRSDOS 6, reserved elsewhere.
- **Protection levels.** LDOS 5.1 and NEWDOS/80: 0 full, 1 kill, 2 rename, 3
  unused, 4 write, 5 read, 6 execute, 7 none. TRSDOS 6 renumbers the middle: 1
  remove, 3 write, 4 update. See "Protection level names" below.
- **Extents.** TRSDOS 2.3 counts bytes 22-31 as five "granule allocation pairs",
  the fifth being the link. NEWDOS/80 allows 0xFE or 0xFF in the first byte of any
  pair: 0xFF ends the list, 0xFE means the next byte is an FXDE's DEC. It limits
  lump numbers to 0-191, the most the GAT can hold. The NEWDOS/80 manual says
  outright that the count is the number of granules less one, which settles the
  handbook's contradiction (see "NEWDOS/80 lumps").
- **An FXDE** uses only bytes 0, 1 and 22-31 (bits 7 and 4 of byte 0 set). Measured
  over the 19 FXDEs on the LDOS 5 and DOSPLUS disks in the collection (all of whose
  HIT bytes decode), every one has byte 0 = 0x90 exactly (no protection, system or
  invisible bits), bytes 2-21 all zero (no copy of
  the primary's name, date, passwords or sector count), and a HIT byte equal to its
  primary's name hash. The chain runs primary, FXDE 1, FXDE 2, and so on, and
  **byte 1 is the DEC of the entry just before it in the chain**: the primary for the
  first FXDE, the previous FXDE for later ones (`ira/no-extract/DiskMan v0.04L
  (1983)(Kim Watt)[M3][with Kim Watt Library].dmk` has a seven-FXDE chain whose
  links 2 to 7 point at the FXDE before). Bytes 30-31 are `FE nn` to the next FXDE,
  or `FF FF` on the last. The slots aren't tied to the
  primary's: an FXDE is usually later in the DEC order but can be earlier, and can
  be in another directory sector. The four TRSDOS 2.x FXDEs that decode with a HIT
  (`peter/Crush Crumble & Chomp (1981)(Automated Simulations)[M1][Original].dmk`
  and its two siblings, and `peter/Athletics Tracking System (19xx)(A Tetley)[M1][Disk 1 of 3][Drive 0][Error in CREATE file].dmk`) agree on byte 0,
  bytes 2-21 and byte 1, but their HIT bytes (0x93 and 0x34) aren't the primary's
  hash (0x6a and 0x7b): they are what a RENAME leaves (see "The HIT"; 0x34 is the
  hash of `ATH`). (The one TRSDOS 6 FXDE, in
  `peter/Bobby Lee (100).dmk`, has the same bytes but no usable HIT.) `TrsdosWriter` writes the
  LDOS 5 and DOSPLUS form under LDOS 5, TRSDOS 6, DOSPLUS, TRSDOS 2.x, and TRSDOS 2.3B rules,
  with the primary's hash in every FXDE's HIT byte (a rename gives them the new hash).
  **Measured on a real TRSDOS 2.3** (trs80gp, Model I, `COPY` of a 12 KB file into a
  floppy whose free space was ten one-granule holes): it wrote a primary entry and
  two FXDEs, with the HIT byte of every one of the three equal to the primary's name
  hash, as on LDOS. The FXDEs have byte 0 = 0x90, byte 1 the DEC of the entry before
  them (the primary, then the first FXDE), zeros in bytes 2-21, `FE nn` to the next
  and `FF FF` on the last; the primary has `FE nn` in bytes 30-31 and its sector count
  is the file's. Our `extract` returns the file intact and `check` finds nothing wrong. So this
  TRSDOS 2.3 behaves like LDOS; the disks with other HIT bytes (0x93, 0x34) hold
  files that were renamed after they were written. TRSDOS 2.3 put its primary at DEC 0xE7
  and its FXDEs at 0x40 and 0x60 (entries 2 and 3 of the first directory sector), a
  choice we don't copy: our writer takes the lowest free slots.
  **Our FXDEs under the real DOSes** (our own emulator, through trs80-tool's MCP server, Model I,
  a file of nine extents that our writer put in a primary and two FXDEs): TRSDOS 2.3's
  DIR lists it once, its COPY reads it back intact, and its KILL leaves the disk
  byte for byte as our own kill does; after our rename, its COPY still reads it intact.
  TRSDOS 2.3B's COPY reads it intact too (it takes about 25 emulated seconds for 12 KB
  on one drive, slow enough to look hung), its KILL clears all three entries, and the
  FXDE that 2.3B's COPY wrote for the copy has the same form: byte 0 = 0x90, byte 1
  the primary's DEC, the primary's hash in the HIT, and `FF FF` on the last.
- **Bit 7 on a primary entry.** Four Sunburst disks for the Model III (`Thinking
  Skills`, `Teasers by Tobbs`, and both copies of `WhatsIt Corporation`) use a
  MultiDOS whose system files are dated 08/82 and 01/83 (`DOSRES/sys`, `INTERP/sys`,
  `OPEN/sys` and others, with a directory file named `Index`). Every entry on them has
  bit 7 set: 0xFF on the system files, 0xBE on BASIC/CMD, 0xB0 on the user files.
  They're primary entries all the same: each name hashes to its HIT byte, and byte 1
  holds a month with a plausible date in byte 2, where an FXDE has a DEC. Presumably
  the bit hides the files from DIR and COPY while the DOS still finds them through
  the HIT. `decodeDirEntry()` clears the bit when the entry's own non-blank name
  matches its HIT byte; no FXDE elsewhere in the collection matches that way.
- **Deleting a file** clears bit 4 of byte 0 and the HIT byte and frees the
  granules, leaving the rest of the entry intact, on LDOS, TRSDOS 6, DOSPLUS 3.5,
  NEWDOS/80 and MultiDOS. A HIT byte of 0 means a free slot in every one of these
  DOSes. Two DOSes differ in the rest of the entry:
  - **TRSDOS 2.2 and 2.3's KILL zeroes all 32 bytes.** Its SYS3/SYS frees each
    extent, then at 5005H-5020H zeroes the entry with `LD (HL),00H` and
    `LD BC,001FH / LDIR`, zeroes the HIT byte, and follows an FEh link to the next
    entry. Killing GETDISK/BAS on a TRSDOS 2.3 system disk changed exactly three
    sectors: the entry all 00, the HIT byte 0, and the file's GAT bits (Ira
    Goldklang, issue #29; his disk format reference, "Item 14"). TRSDOS 1.3 also
    zeroes its 48-byte entry.
  - **TRSDOS 2.7 and 2.8's KILL changes three bytes**: bit 4 of byte 0 (18h
    becomes 08h), the HIT byte, and the GAT bits, following FEh links. The rest of
    the entry and the file's sectors stay, which UNKILL needs: KILL then UNKILL
    gives back every sector as it was. UNKILL refuses if a live file has the name or
    any of the file's granules has been allocated since. ERASE does what KILL does
    and also zeroes the entry and fills each of the file's sectors with 240 E5s and
    `Copr. 1982 Tandy`, where FORMAT's filler ends `(c) 1982 Tandy  `. All this is
    from Tandy's 2.7/2.8 source (`SYS3.SRC` KILLF, `SYS23.SRC`), checked byte for
    byte on 2.8 disks (Ira Goldklang, issue #29).

  The writer's delete does what each DOS's KILL does, by its rule set.

  **What "recoverable" can and can't promise.** `dir --deleted` judges a killed file by
  allocation only: every granule of the file is free in the GAT and claimed by no other file, live or
  deleted. That can still be wrong. A granule that's free and unclaimed may have been written by a later
  file that was itself killed with its entry zeroed (TRSDOS 2.2 and 2.3, and TRSDOS 1.3), which leaves no
  entry to claim it. A GAT that disagrees with the directory is common on Model I disks (TRSDOS 2.1's CLOSE
  bug), which is why a file whose granules are marked used with no owner is "doubtful" rather than
  "recoverable". Clone-III's hidden entries look exactly like killed ones and show up as deleted files. TRSDOS
  2.1's KILL leaves byte 0 as 00, losing the attributes, but a plain visible file's killed entry (10h with
  bit 4 cleared) reads the same, so the two can't be told apart. The JSON's `attributesUnknown` is set for
  every entry whose byte 0 is 00, and the text listing doesn't mention it.

  A doubtful file is still extracted by default: setting a GAT bit writes nothing into the granule, and
  every known cause of a used granule with no owner leaves the data alone. A locked-out granule counts
  against the file, as one period UNKILL (Boggs's, for TRSDOS 6) refuses those too. An entry with extents
  but a size of 0 is what an LDOS COPY leaves when the disk fills up, so the file's end is unknown and it
  isn't extracted.

  **What the content checks look at.** A file whose allocation looks fine is read and checked
  (`checkDeletedFileContent()`), which is what lets `dir --deleted` call it recoverable and settle most
  conflicts. Each check can only say a file's data is *not* intact, or that it holds together:
  - *Fill.* A sector of TRSDOS 2.7/2.8's ERASE (240 E5h, then `Copr. 1982 Tandy`) or Tandy FORMAT's fill (240
    E5h, then `(c) 19..`) fails the file, wherever it is except the last sector, where TRSDOS sizes can include a
    sector that the program never wrote. A run of three or more sectors of a plain formatter's fill (E5h, 6Ch,
    or 6Dh B6h) fails it too. One such sector doesn't, since a data file can hold one. System files (`.SYS`) are
    left out, since they hold unwritten sectors by design.
  - *All zeros.* A file of only zeros was zeroed after it was deleted (Super Utility's Zero Unused Grans). One
    zero sector can be data, so it counts only when it's the whole file.
  - *CMD* (by the extension): the load blocks decode with no error and reach a transfer record. The decoder
    runs over every sector of the file, not only the bytes the size counts, because some DOSes' sizes are a byte
    or two short of the program. What follows the transfer record isn't judged, since programs end in a buffer's
    leftovers.
  - *Tokenized BASIC* (a first byte of FFh, with the extension BAS or none): each line is a link, a line number,
    tokens, and a 00, and the program ends with a link of 0, with no sector of zeros after it. A line ends where
    its link says or at its first 00, whichever lets the next line start sensibly, because the Model 4's BASIC
    keeps binary numbers (which may hold a 00) in its tokens and many live programs have a link that's off.
    A few lines out of order are tolerated for the same reason.
  - *Text* (TXT, JCL, LST, FOR): no whole sector but the last is under 60% plain text (no bit 7). The last sector
    isn't judged, since TRSDOS rounds a text file up to whole sectors and leaves the program's buffer in the rest.
    ASM, DOC, SRC, and BAS files that don't start with FFh are left out: EDTASM and M-ZAL source, WordStar and
    Scripsit documents, and Model 4 BASIC variants have their own binary structure.
  - Everything else has no structure to check, so its verdict rests on allocation alone (`evidence` is
    `allocation`, and the note says `probably recoverable`).

  The checks can't see a sector that holds another program's code with good structure, or Super Utility's backup
  that left stale memory in place of unreadable sectors with good CRCs, and they can't see damage after a
  CMD's transfer record or a BASIC program's end. Measured on the live files of the regression collection
  (44,000 files on 1,500 TRSDOS-family disks, with files repeated across the disks of a set), the checks
  wrongly fail 0.9% of CMD files, 1.7% of BASIC programs, 1.7% of text files, and 0.16% of the rest (fill and
  zeros in files with no structure: random-access files with unwritten records and sparse tables). Counting
  each distinct file once, the rates are 2.3%, 2.5%, 4%, and 0.5%. The false failures are real files with an odd
  structure: CMD-named files that aren't CMD, load modules with no transfer record, programs whose directory
  size or allocation is short of their real end, and BASIC programs that a tool patched. A file that fails is
  called partly overwritten, which is why `extract --deleted --include-partial` writes it.

  **Killed entries the DOS didn't make.** Tools of the period kill, restore and zero entries their own way,
  so the DOS on a disk doesn't decide what its directory holds (Ira Goldklang, issue #63, from reading the
  programs and Super Utility+ 3.1a's source):
  - Thomas Quindry's unKILL for TRSDOS 1.3 (BASIC Computing, December 1983) came with a patch to SYS3 that
    makes KILL clear bit 4 instead of zeroing the entry (`RES 4,(HL) / JR +8` over `LD (HL),00H / PUSH DE
    / LD D,H` at 4FAEH). So a 1.3 disk can hold killed entries with their names and extents.
  - Super Utility's Kill clears only bit 4 of an entry and its extended entries, on every DOS including
    TRSDOS 1.3 and 2.3, and its Recover sets the bit again without checking anything. Writing the directory
    back rebuilds the GAT and HIT from the live entries, which frees every used granule with no owner and
    can leave a recovered file cross-linked with another. Its Zero Unused Grans writes zeros into every
    sector of every free granule, so a killed file whose sectors are all zero is gone. Its Move Directory
    leaves the old directory on its old cylinder, which is why only the directory that the layout points at
    is scanned. It also writes directory sectors back with one data mark chosen by the DOS type, which can
    turn a Model I single-density directory's FA marks into F8.
  - Restorers leave GAT bits with no owner: Goben's unkill 4.2 writes FFh over a cylinder's whole GAT
    byte, Quindry's sets bits without checking them, and Bradley's RESTORE 1.03 wrote the GAT before the
    entries. Goben's 4.2 and 4.4 find an extended entry's sector with `AND 7` instead of `AND 1FH`, so
    disks they touched can have broken FE links. LSI's UNKILL 6.2.0 writes zeros over any directory
    sector it can't read. Every one of them hashes the name as the DOSes do and puts the primary's hash
    in each extended entry's HIT slot.
  - Several of these tools zero killed entries on any DOS (Super Utility's Purge and Repair menus, Goben's
    "Clear the Directory"), so finding no killed entries says only that the DOS's KILL is the likely cause.

### Protection level names

The low three bits of byte 0 hold a level, 0 to 7, that limits what a user can do without the
update password. The DOSes agree on the numbers and disagree on the names of 1, 3 and 4. A
higher number allows less:

    level   LDOS 5.1       TRSDOS 6 / LS-DOS 6   what the user may do
    0       FULL (ALL)     FULL                  everything
    1       KILL           REMOVE                everything except ATTRIB
    2       RENAME         RENAME                rename, write, read, execute
    3       reserved       WRITE                 write, read, execute
    4       WRITE          UPDATE                read, write without extending, execute
    5       READ           READ                  read, execute
    6       EXEC           EXEC                  execute only
    7       NO ACCESS      NO ACCESS (NONE)      nothing without the password

What the books say:

- **LDOS 5.1.** The directory-record description numbers them 0 FULL, 1 KILL, 2 RENAME,
  3 reserved for LDOS use, 4 WRITE, 5 READ, 6 EXEC, 7 NO ACCESS (retyped edition PDF page 210,
  scan PDF page 301). ATTRIB's table of levels (retyped PDF page 25, scan PDF pages 32-33)
  lists EXEC, READ, WRIT, NAME, KILL and ALL or FULL, with no UPDATE and no NONE.
- **TRSDOS 6.** The Model 4 Technical Reference's directory entry (software part, PDF page
  16) and FCB (PDF page 25) number them 0 FULL, 1 REMOVE, 2 RENAME, 3 WRITE, 4 UPDATE,
  5 READ, 6 EXECUTE, 7 NO ACCESS, and so does *The Programmer's Guide to TRSDOS Version 6*
  (PDF page 55).
- **The 1992 LDOS & LS-DOS Reference Manual** describes both in one ATTRIB table (PDF pages
  54-55): NONE, EXEC, READ, UPDATE, WRITE, RENAME, then "Kill" marked [V5] and "ReMove"
  marked [V6], then ALL and FULL. UPDATE allows writing without extending the file. Its DIR
  listing shows the level in two letters on LDOS 5 (NO, EX, RE, UP, WR, NA, KI, FU) and four on
  version 6 (PDF page 134). So **level 7 is NONE in the ATTRIB command**, though the technical
  references call it NO ACCESS; we show NO_ACCESS everywhere and accept both spellings.
- **NEWDOS/80 2.0.** ATTRIB's PROT= (manual PDF pages 17-18) names 0 FULL, 1 KILL, 2 RENAME
  (or NAME), 4 WRITE, 5 READ, 6 EXEC and 7 LOCK (no access except through the system's overlay
  loader), and says nothing of 3. So NEWDOS/80 follows LDOS 5's numbers.
- **TRSDOS 2.3.** *TRSDOS 2.3 Decoded* (PDF page 168, on ATTRIB's PROT=) says the assignable
  levels are KILL, RENAME, WRITE, READ and EXEC.

`TrsdosProtectionNames` has two sets: the LDOS one (every 2.3-layout DOS that isn't TRSDOS 6 or
LS-DOS 6) and TRSDOS 6's (also used for TRSDOS 1.3 and 2.7; see "Protection level names on TRSDOS
1.3 and 2.7" in `FLOPPY_TODO.md`). `Trsdos.protectionNames` picks the set from the DOS name. The
`attr` command accepts level 3 on LDOS-named disks by number or as UNUSED, though LDOS reserves it.

## Directory entries (TRSDOS 1.3)

Documented by *Model III TRSDOS Commented* (PDF page 8), and checked against its listings of INIT, CLOSE,
KILL and RENAME (PDF pages 66-68, 73-77 and 111). 48 bytes, five to a sector, in sectors 3-18 of the directory
cylinder (80 entries; the HIT's bytes 0-79 are their hashes, in the same order):

    0      bit 6 system, bit 5 limited backups, bit 4 in use, bit 3 invisible, bits 2-0 protection level
           (bit 7 unused: see "Bit 7 of the flag byte" below)
    1      month of creation (0 for none)
    2      year of creation minus 1900 (so 83 for 1983; there is no day)
    3      EOF: the offset of the end of the file in the sector after the full ones
    4      logical record length, 0 meaning 256
    5-15   name and extension, space padded
    16-17  update password hash; 18-19 access password hash (1.3's own hash, blank 0x5CEF; see "Password hashes")
    20-21  the number of full sectors (the DOS calls it the relative sector number of EOF)
    22-47  thirteen extents of two bytes: the cylinder, then bits 7-5 the granule within it and bits 4-0 the
           granule count itself (not less one, so at most 31); 0xFF 0xFF ends the list. There are no
           extended entries.

What the DOS does with it:

- **A new file** (INIT, PDF pages 66-68) takes the first free HIT byte, stores the name's hash there, and fills
  the entry: byte 0 is 0x10 (visible, user) with the protection level forced to 6 if the file was given a nonblank
  update password, otherwise level 0; the month and the year come from the system date; the EOF byte and the
  sector count are 0; the LRL comes from the OPEN; both password hashes follow the name; and all 26 extent bytes
  are 0xFF. It gets no granules until it is written.
- **The size** is the full sectors times 256 plus the EOF byte, and DIR shows the sector count plus one as the
  number of records when the EOF byte is not 0 (PDF pages 123-124). A file whose size is a multiple of 256 has an EOF
  byte of 0.
- **CLOSE** (PDF pages 73-75) can trim the file to the granules it needs when the FCB's bit 3 is set. It works
  out the granules as the sector count plus one, divided by 3 and rounded up, which by the listing keeps one
  granule too many when the size is a multiple of 768 (not measured). Files the DOS has written often hold more
  granules than their size needs, since it allocates as it writes and only trims on request; our writer
  allocates just the sectors the data fills.
- **KILL** (PDF pages 76-77) clears the HIT byte, gives the extents' granules back in the GAT, and then zeroes
  all 48 bytes of the entry (unlike the 2.3 family, which keeps the entry for UNKILL).
- **RENAME** (PDF pages 111-112) writes the new name in the entry and the new hash in the HIT, and nothing else.
- **AUTO** (PDF pages 103-104) copies the typed command, which ends with a 0x0D, followed by spaces up to 32
  bytes, to GAT offset 0xE0. At boot the DOS runs it unless its first byte is 0x0D (PDF page 51). FORMAT leaves
  zeros there.
- **The date** is the system date, entered at boot as MM/DD/YY; the DATE command rejects a year over 99, so the
  DOS never writes a year past 1999.

### Bit 7 of the flag byte

The 2.3 family marks an extended entry with bit 7 of byte 0. TRSDOS 1.3 has no extended entries, so an entry
with the bit set is a file, and we read it as one. 17 disks in Ira Goldklang's archive have such files: 13
Network 3 disks (RS26-2775; EDIR/CMD and DDIR/CMD with 0xF6, DIR/CMD, FREE/CMD and KILL/CMD with 0xF5, PB/ORG
with 0xFD), three Media Materials disks and Education Demo VS (PB/ORG only, 0xFD, or 0xF8 on that TRSDOS 1.1
disk). All of them have bits 6 and 5 set as well. PB/ORG's one extent is the six granules of the directory
cylinder, so reading it gives the GAT, the HIT and the directory.

Measured under TRSDOS 1.3 with Network 3 Operating System and NBASIC v2.0A in drive 1: `EDIR` and `FREE/CMD:1`
load and run from it, so the DOS opens these entries through the HIT like any other. `DIR :1` doesn't list
them, with (SYS), (INV) or both, though (SYS) lists BASIC/CMD, CONVERT/CMD and XFERSYS/CMD on the same disk;
which bit hides them wasn't traced. `LIST EDIR/CMD:1` gives error 25, as for any execute-only file. We never
set or clear the bit: an entry we don't change keeps its byte 0.

## Time stamps (LDOS 5.3 and LS-DOS 6.3)

LDOS 5.3 and LS-DOS 6.3 drop the access (user) password and keep the time of
day and a five-bit year in directory bytes 18-19. (The manual calls them "x.3",
which we avoid, since TRSDOS 1.3 and 2.3 are unrelated.) The *LDOS & LS-DOS
Reference Manual* (1992) describes the behavior but not the bits. COPY and
BACKUP from an older disk to a 5.3 or 6.3 disk remove the access password and
set the new date and time, COPY with a time of midnight (PDF pages 102 and 62).
DATECONV converts an older data disk and marks it as a 5.3 or 6.3 disk; run on
one that already is, it changes only the entries that still have the old blank
access password, which protects real time stamps (page 115). RESET with
DATE=OFF returns an entry to the old style and blanks the password (page 211).

The layout, measured: byte 18 is the high byte and byte 19 the low byte,

    bits 15-11  hour, 0-23
    bits 10-5   minute, 0-59
    bits 4-0    year minus 1980, so 1980-2011

and byte 2 keeps the day and the low three bits of the same year, so an older
DOS shows 1991 as 1983. The month stays in byte 1.

**Which disks.** GAT byte 0xCB is 0x53 or 0x63 on every disk that names itself
LDOS 5.3 or LS-DOS 6.3 (52 disks). It's also 0x53 on ten disks that carry NEWDOS
3.0's system (see "GAT bytes 0xCB-0xCD"), and NEWDOS keeps an access password in
bytes 18-19 (its own system files have `21 0E` there), so a disk whose DOS is named
NEWDOS or NEWDOS+ isn't read for time stamps (December 2026, issue #68). No other
DOS writes those values. The GAT byte is the only other signal we use, and it's needed:
on the other DOSes' disks, 11 of over 3,000 dated entries pass the checks below.
Four are on a TRSDOS 6.2 disk, midnight stamps on files presumably copied there
under LS-DOS 6.3, and seven are on MultiDOS disks, which put other things in
these bytes.

**Which entries.** On those disks `decodeDirEntry()` takes bytes 18-19 as a time
stamp when they aren't the blank hash 0x4296, byte 1 has a month (1-12), and the
fields check out: hour below 24, minute below 60, and the year's low three bits
equal to byte 2's. Of the 1,474 entries on the 52 disks, 1,205 pass (357 of them
system files), 169 have the blank hash (files not yet converted), 67 have no
month, and 33 fail. The NEWDOS 3.0 disks' 27 entries are all blank or have no
month. The years that pass run from 1980 to 1999; 689 of them are 1988 or later,
years byte 2 alone can't express (1983 becomes 1991, 1982 becomes 1990, and so
on), which is the evidence for the bit order. Many stamps are exactly 00:00, as
COPY sets them.

**The 33 that fail** keep their bytes as an access password and their date from
bytes 1-2. Most are system files that share one value per disk, on the same few
files (BOOT/SYS, SYS0, SYS3, SYS6, SYS7, and BACKUP/CMD, which isn't flagged as a
system file): 0x2673 on three Model III LDOS 5.3.1 system disks, 0x6BA3 on a
Model I one, 0x0A45 on a Model 4 LS-DOS 6.3.1 one. Read as times they're
plausible (14:25, 20:27, 08:40), but their years are one off from byte 2's, in
both directions. Whether they're passwords or stamps that a mastering tool
wrote isn't settled. Ten of the 33 aren't system files: the four BACKUP/CMDs,
two CONFIG/SYS, SYSTEM/JCL, FORMAT/CMD, and two files on `Ghosts of Blackwood
Manor` (a 2023 release) that are also one year off.

**System files get no date** on these disks, in `decodeDirEntry()`: most of the
failures are system files, so a stamp on one could be a coincidence, and nobody
needs their dates. Their bytes 18-19 stay as the access password.

## NEWDOS/86 and NEWDOS/90 file dates

NEWDOS/86 and NEWDOS/90 (W. S. and D. S. Sands's extensions of NEWDOS/80 version 2) keep a file date in bytes 1 and
2 of the directory entry, where NEWDOS/80 has only flags. `decodeDirEntry()` reads it (`TrsdosDateForm.NEWDOS_86`)
on disks named NEWDOS/86 or NEWDOS/90 by their SYS6/SYS banner. The form, as the NEWDOS/86 manual documents it
(chapter 1's DIR section and the NEWDATE/CMD section; the manual is on Ira's `NEWDOS-86 ... [Set 3][Manuals Disk 1]`
and `[Manuals Disk 2]`, as files MANUAL01-MANUAL35), and as measured in December 2026 (#145):

- **Byte 1, bits 0-4:** the day. Zero means the file has no date.
- **Byte 1, bit 5:** NEWDOS/80's "written since the flag was cleared" flag, which DIR shows as U. It isn't part of
  the date. Bits 6 and 7 stayed zero in every test.
- **Byte 2, low nibble:** the month. **High nibble:** the year less 1986, so the form covers 1986 to 2001.

DIR shows the dates only with its B option (`DIR 0,B`, in place of the attributes), which also filters by date
(`>mm/dd/yy`, `<mm/dd/yy`); COPY and PURGE take the same filters. `DIR 0,A` shows none. Checked in trs80-tool's
emulator: on NEWDOS/86's own disks, DIR B shows the same dates we decode (FCP/CMD `2F 27` 07/15/88, RAM/ILF `2C 2B`
11/12/88), and NEWDOS/90's shows its distribution files' `17 49` as 09/23/90.

Measured by setting DATE and copying a file under NEWDOS/86 (Model III, `[Set 3][System]` and the Working Disk):

- DATE takes only MM/DD/YY and checks nothing else: 13/45/86 and 02/30/88 are stored as typed, each field masked to
  its bits (day 45 becomes 13). So an entry can hold an impossible date.
- A year outside 1986-2001 wraps: `DATE 01/31/80` stores `3F A1` and `DATE 01/01/00` `21 A1`, which DIR B itself
  shows as 01/31/96 and 01/01/96. 12/31/99 stores `3F DC`, and 12/31/85 `3F FC` (2001).
- With the clock unset (00/00/00) a new entry gets `20 00` on the system disk and `00 00` on the Working Disk; the
  written flag was set on every new entry on the one and on none on the other, which seems to be the DOS's
  configuration, not the source file.
- NEWDOS/90 asks for the date at boot ("Please set correct date:", from SETDATE/CMD), offering August 10, 1994 on the
  `NEWDOS-90 v2.0 (19xx)(Apparat)[M3]` disk. Taking that default dates new files `2A 88` (08/10/94, written flag
  set) even while the DOS's own date line still shows 00/00/00.

**Dates in LDOS's form on these disks.** NEWDATE/CMD (NEWDOS/86's date utility, by the Sandses, public domain 1987)
lists and rewrites file dates, and converts them to and from LDOS 5.1/TRSDOS 6.2's form and TRSDOS 6.3's. A disk
that someone ran `NEWDATE dn,L` on holds LDOS-form dates under a NEWDOS/86 banner, which we'd read wrongly; nothing
in the entry says which form it's in.

Disks whose files were written by NEWDOS/86 but that carry no NEWDOS/86 SYS6/SYS (named NEWDOS/80 version 2) keep the
NEWDOS/80 reading, `BYTES_1_AND_2`, which turns these bytes into wrong dates. Writing dates in this form isn't
supported: the writer gives new files `20 00`, as NEWDOS/86 does with no date set (see "Writing NEWDOS/80").

## Password hashes

Passwords are stored as a 16-bit hash, LSB first: the master password in GAT
bytes 0xCE-0xCF, and each file's update and access passwords in directory bytes
16-19 (on LDOS 5.3 and LS-DOS 6.3 disks bytes 18-19 usually hold a time stamp
instead; see "Time stamps (LDOS 5.3 and LS-DOS 6.3)"). *Machine Language Disk I-O* (PDF page 118) gives the algorithm as Z80.
Restated, with the password padded with spaces to 8 bytes, and checked against
a direct transcription of the listing on 20,000 random passwords:

    hi = lo = 0xFF
    for each byte c, last to first:
        t  = lo ^ ((lo & 7) << 5)
        hi, lo = t ^ (t >> 4) ^ c, ((t << 4) & 0xFF) ^ (t >> 3) ^ hi
    hash = (hi << 8) | lo

It checks out: eight spaces hash to 0x4296, which a file entry holds when it
has no password (stored 96 42), and **"PASSWORD" hashes to 0x42E0, TRSDOS's default
master password**, which is what the GAT's E0 42 is. In the snapshots the
master password is "PASSWORD" on 70 of the 77 2.3-family disks, blank on three
(`dosplus3.dmk` and the two Cornsoft SynthDev disks), zero on `NEWDOS90.dmk`,
and something else on `dospl31a.dmk`, `ldos-5.0.3-sssd.dmk` and `ldos513.dmk`.
The 1.3 disks hold 0x8FD3 (nine disks) and 0x5CEF (the blank
`m3-trsdos-blank.dmk`), because **TRSDOS 1.3 hashes differently**: its encoder
(*Model III TRSDOS Commented*, PDF pages 71-72, at 5107H) subtracts where 2.3's
XORs. Restated, and checked against a transcription of the listing on 20,000
random passwords:

    hi = lo = 0xFF
    for each byte c, last to first:
        t  = lo ^ ((lo & 7) << 5)
        x  = ((t - ((c << 8) | hi)) * 4) & 0xFFFF
        hi, lo = t ^ (x >> 8) ^ c, (x & 0xFF) ^ (((x * 2) & 0xFFFF) >> 8) ^ hi
    hash = (hi << 8) | lo

"PASSWORD" hashes to 0x8FD3 and blank to 0x5CEF, so the 1.3 disks' master
passwords are the same defaults as the 2.3 family's.

**TRSDOS 2.7 and 2.8 hash differently again.** Their routine (49 bytes, on every
2.7DD, 2.7SD and 2.8 disk; Ira Goldklang's disk format reference, "Item 4", gives
where) is `21 FF FF 06 08 7B C6 07 5F 30 01 14 1A D5 57 5C 7D E6 07 0F 0F 0F AD 6F
26 00 ED 52 29 29 AC AA 57 7D 29 19 AC AB 5F EB D1 1B 10 E0 7C B5 C0 2C C9`, called
with DE pointing at the padded password. It's 1.3's with one more `ADD HL,DE`
before the low byte's XOR, and it turns a hash of 0 into 1. Restated, and checked
against that code run in our Z80 emulator on 20,000 random passwords:

    hi = lo = 0xFF
    for each byte c, last to first:
        t  = lo ^ ((lo & 7) << 5)
        x  = ((t - ((c << 8) | hi)) * 4) & 0xFFFF
        hi, lo = t ^ (x >> 8) ^ c, (x & 0xFF) ^ ((((x * 2) & 0xFFFF) + ((t ^ (x >> 8) ^ c) << 8 | hi)) & 0xFFFF) >> 8 ^ hi
    hash = (hi << 8) | lo, or 1 if that's 0

Blank hashes to 0x40CD and "PASSWORD" to 0xCC13, and the 24 2.7-layout disks in
the suite hold exactly those: `CD 40` in the entries of files with no password, and
`13 CC` at GAT 0xCE-0xCF. (BASIC/CMD's and ULC's update hash of 0000 is one that no
password gives.) Being 16 bits, a hash has thousands of short passwords that match,
so it can't be reversed to *the* password, only to *a* password.

## Tandy's relocatable CMD modules

TRSDOS 2.7DD/2.8 (Model I) and Model III TRSDOS 1.3I ship some drivers (ULC, ICSPRTDR) as relocatable
modules in CMD form. The file starts with a type 0x06 header chunk whose data is a flag byte (0x80 or
0x90), two zero bytes, and a 6-character name. The code is assembled from address 0x0000. Wherever an
instruction holds a two-byte address inside the module, those two bytes are left out of the load blocks
and stored in a chunk of their own: type 0x04, length 3, data `0F lo hi`. The next load block (type 0x01)
starts exactly two bytes after the previous one ended. The file ends with `02 02 00 00`. Concatenating
the load data and the `lo hi` pairs in file order gives the module as it is in memory at 0x0000.

Evidence: ULC on the TRSDOS 2.7DD and 2.8 system disks (15 relocated words, a 0x1E6-byte image) and
ICSPRTDR on Model III TRSDOS 1.3I (7 words, 0xDF bytes). In both, every relocated word points inside the
module, and the load addresses chain exactly. This isn't in any manual; it was worked out from the files
(first by the reporter of issue #66).

LDOS uses type 0x04 for "end of PDS member", with different contents, and other files have stray type 0x04
chunks, so neither a type 0x04 chunk nor the lack of one identifies a format alone. The meaning of 0x0F, and
of the header's flag byte, is unknown. Addresses outside the module stay in the load blocks: ULC calls the
ROM's delay routine with a plain `CD 60 00`. So shown at 0x0000, a module's own addresses and the ROM's would
be confused. `CmdProgram.getRelocatableImage()` reassembles a module and relocates it, and the disassembler
shows it at 0x8000 by default.

## File sizes

In the 2.3 family, `sectorCount` includes the partly-filled last sector and the
EOF byte is an offset within it, so the size is
`(sectorCount - 1) * 256 + lastSectorSize` when the EOF byte is non-zero. In
1.3, the EOF byte adds to the full sector count. Getting this wrong makes every
partial-sector file exactly one sector too large.

Both rules are documented. The TRSDOS 6 guide's example: a count of 3 with an
EOF byte of 62 is two full sectors and 62 bytes. The NEWDOS/80 manual (pages
100 and 187) calls the 2.3 rule the "old TRSDOS format", which NEWDOS/80 keeps in
the directory for compatibility although its FCBs use a plain byte offset, and
says Model III TRSDOS 1.3 switched its directory to the plain offset, which made
**TRSDOS 1.1 and 1.2 disks unreadable by 1.3** and vice versa.

So 1.1 and 1.2 have 1.3's layout but 2.3's size rule. Measured in December 2026 on Ira's
15 disks of 1.1 and 48 of 1.2, by finding where each BASIC and CMD program really ends: of
the programs whose size differs between the rules, 40 of 40 on 1.1 and 114 of 120 on 1.2 end
where the 2.3 rule says. Three on 1.2 fit 1.3's rule (`M` and `O` on `Dionysus Journeys [Set
2]`, `TEXTRITE` on `Kwikrite`), probably written by 1.3, and one, TALKING/CMD on the three
`Forbidden Planet` disks, fits neither. Another that fits 1.3's is `TETRS4/CMD` on
`trsdisk1.dmk` (1.2), a self-extracting archive whose end marker is at 1.3's size.

**A sector count of zero** with a non-zero EOF byte can't include the partial last sector, so
the byte is the whole size, whatever the DOS. It's 1.3's way to write a file shorter than a
sector, but it also turns up on 2.3-family disks: `HERZ50/BLD` on a 1.2 disk (40 bytes),
`KINETICS/DAT` (69) and `SCOM/BLD` (241) all end cleanly there.

**Programs that run past their EOF byte.** Many programs' EOF byte is short:
the directory's size ends before the transfer record, which sits further into
the same last sector. The DOS loader reads whole sectors and stops at the
transfer record, so the program loads and runs. NEWDOS 2.1's COPY copied
LISP/CMD whole, short EOF byte and all (other DOSes' COPY is unchecked). But anything that honors the size (our `extract`, a host
tool) gets a program with no transfer record, which fails to load if it's
copied back. `checkTrsdos()` reports such a file as a note
(`PROGRAM_PAST_EOF`), and `repair --fix-program-sizes` sets its size to reach
the transfer record.

It's common, and not damage: many factory DOS disks ship that way. Measured in
November 2026 on the 1,501 TRSDOS-family floppies in the suite, 153 files (82 of
them system files) pass the check (`analyzeProgramPastEof()`: no damage, a clean
CMD chain through the rest of the last sector ending in a transfer record past
the size, and an entry point inside a load block). By how far past:

    file           where                                       past
    MODELA/III     every LS-DOS 6.3.0 system disk, NEWDOS/86    11
    BACKUP/CMD     LDOS 5.1.1                                   24
    FORMAT/CMD     NEWDOS 2.1 and NEWDOS+++                      7
    SYS0-SYS2/SYS  NEWDOS 2.1 and NEWDOS+ 2.1                   varies
    SYS5/SYS       DOSPLUS 3.2.1, 3.3 and 3.3.1                 varies
    LISP/CMD       ira/aitlisp2 (all three sets)               108
    HEXBIN/CMD     lanhawk/Archive2a/ARCH057.DSK                83
    BRUN/CMD       lanhawk/Archive2a/ARCH128.DSK                38
    XFER/CMD, PLOAD/CMD, EDAS34/CMD, CATALOG/CMD, others          1

The many that are 1 byte past all end the same way: the size stops between the
transfer address's two bytes (`02 02 00` | `52`), as if whatever wrote them
took the EOF byte as the offset of the last byte rather than the count.

AITech LISP's `LISP/CMD` (61 sectors, EOF byte 8, so 15,368 bytes) is really
15,476 bytes. Its last load record is a 16-byte relocator at 0xAB00, which moves
0x7000-0xAAFF down to 0x5200 and jumps there, and its transfer record is at
byte 116 of the last sector. Booted from the NEWDOS 2.1 copy (Set 3) in our
emulator, it runs. Where its short EOF byte came from is unknown. The bytes
after the transfer record are stale, and hold an older copy of the relocator
record's first 18 bytes at offset 0xEE.

**A placeholder file on a short boot track.** SofTrends' dual-boot disks (AIDS-III,
AIDS Plus, AIDSPLUS-II and its add-ons, LabelAid, Calcs-III, 1982-1986; 25 images in
Ira's archive) are NEWDOS/80 disks whose boot track has sectors 0 to 4 only. The
second granule of cylinder 0, sectors 5 to 9, doesn't exist, and a file called FILLER
(768 bytes) or JUNK (512 or 768 bytes) owns it, so that the DOS never allocates it:
`map` shows `0  BOOT/SYS -|FILLER -|`. Every sector of that file is missing, and
`check` used to call it a damaged file, which made the disk read-only. A file whose
only damage is that all its sectors are missing, and all of them lie on the boot track
past the track's last sector, is the note `BOOT_TRACK_PLACEHOLDER`, not damage: it has
no data to lose. A file with any sector that reads, or a missing sector anywhere else,
is still damaged. Killing the placeholder frees a granule that `FREE_BUT_MISSING`
then keeps new files out of.

## NEWDOS/80 lumps

- A lump is 2-8 granules (the PDRIVE `GPL` parameter); a granule is 5 sectors by
  default (`SPG`), and at most 8. "In NEWDOS/80 we place the Directory at the
  start of a lump not a track."
- The **third byte of the first sector holds the directory's starting lump**,
  not a track number: "The starting lump number of the directory is always
  contained as a hexadecimal value in the 3rd byte of each diskette's 1st sector".
- An extent's first byte is a lump number (0-253, though the GAT limits it to
  191); in the second byte the top 3 bits are the granule offset within the lump
  and the low 5 bits are the count minus one. The handbook says those bits are
  the count itself, but its own worked example contradicts that (a 3-sector file
  shows 0 there and must own one granule), and so do 228 files on real NEWDOS/80
  disks; see the lump model. The NEWDOS/80 manual (page 100) agrees: the count
  less one.
- Directory size is `DDGA` granules (2-6), giving 8, 13, 18, 23 or 28 entry sectors.
- Geometry lives in the PDRIVE table, which describes *drives*, not diskettes, so
  a data disk doesn't describe itself. But a **system** disk carries the table at
  drive-relative sector 2, i.e. cylinder 0 sector 2, and that copy is readable
  (see below).
- **A double-density disk whose cylinder 0 isn't on the image.** A Model I double-density disk keeps
  cylinder 0 in single density and counts its lumps from cylinder 1 (the `K` flag). The decoder learns
  that from cylinder 0 being different, so when no sector of cylinder 0 on side 0 was read (a
  single-density track on a double-density disk is the one that most often fails), it used to count the
  lumps from cylinder 0, find nothing 18 sectors early, and report no directory. `generateNewdos80Candidates()`
  now tries both starts on such an image. Only one can line up, since a cylinder (18 or 36 sectors) is
  never a whole number of 5-sector granules. Among Ira's raw reads (December 2026) that reads five disks
  that weren't read before, with 219 files, and changes no other image of 13,061: of their 205 files
  that aren't empty, BOOT/SYS or DIR/SYS, 189 are byte for byte a file of the same name that was
  extracted from some other disk. Such a disk is never written
  (`newdos80LayoutProblem()`): the image isn't the whole disk.
- Model I NEWDOS/80 and TRSDOS disks are interchangeable only when the directory
  is 2 granules and the drive is 10 sectors/track, 2 granules/lump, 5
  sectors/granule. That is why some NEWDOS/80 disks in the collection decode with
  the TRSDOS reader and others don't.
- **`SPT` counts both sides of a cylinder.** The handbook is explicit: "In double
  sided drives the SPT changes to twice as many because tracks span sides. Then
  the track-lump nexus is broken." Its `TD` table gives the sectors per track for
  each drive type as 10 (SS SD), 20 (DS SD), 18 (SS DD) and 36 (DS DD). So a lump
  flows onto side 1 before advancing, and can be half a cylinder.
- **The GAT holds one byte per lump**, with one bit per granule starting at bit 0,
  so `GPL` bits are used: a free lump reads 0xFC when `GPL=2` and 0xF0 when
  `GPL=4`. The lockout table mirrors it at 0x60, one byte per lump again. When a
  disk has **more than 96 lumps the GAT runs past 0x60 and over the lockout
  table**, which the handbook states outright and which
  `newdos80-DSSD-80T.dmk` shows: 160 lumps, running through 0x9F. The DOS detects
  this by checking whether byte 0x60 is 0xFF. Trailing 0xFF bytes mean "beyond
  `TC`": cylinders the DOS will never allocate even though they're formatted.
- **`TC` isn't limited to real drives.** The manual gives no maximum, and the GAT
  allows 192 lumps, so on an emulator a single-sided, single-density disk can have
  190 cylinders with `GPL=2` (190 lumps, through GAT byte 0xBD). Ira's
  `ira/large_dmk` working disk is one: a data disk (BOOT/SYS and DIR/SYS, so its
  boot sector says `NO SYS`) whose directory is still at cylinder 17. A DMK's
  header holds the cylinder count in one byte, so readers shouldn't cap it below 255.

The arithmetic, all of it confirmed against the disks:

    sectorsPerGranule = SPG                  (5 by default, max 8)
    lumpSizeInSectors = SPG * GPL
    lumpCount         = TC * SPT / (SPG * GPL)
    directorySector   = SPG * GPL * DDSL     absolute, within the data area
    directorySectors  = SPG * DDGA

`NEWDOS90.dmk` is the worked example: boot byte 31, `GPL=2`, giving cylinder 17
sector 4, where the real GAT ("ND90.3") sits, with exactly 10 deleted-marked
sectors — the minimum 2-granule directory, starting mid-track, which a whole-track
scan would never find.

**Where sector 0 of the data area is.** On every disk whose cylinder 0 is in the
other density from the rest (the `TI=..K` case below), lump 0 starts at cylinder
1; on uniformly formatted disks it starts at cylinder 0. `NEWDOS1D.dmk` and
`newdos80-2.0-ssdd.dmk` are the controlled pair, identical PDRIVE settings with
directories one cylinder apart. The double-sided case is settled by the German
NEWDOS/80 disk, whose cylinder 0 is single density on both sides: the data area
skips the whole cylinder, not just its side-0 track. The handbook says the
directory starts at "Drive sector 170" without defining where drive sector 0 is
on a mixed-density disk, so this rule is ours, not theirs — but it now holds on
every mixed-density NEWDOS/80 disk in the collection.

## PDRIVE

From the handbook's parameter page:

| Field | Meaning |
|---|---|
| `TI` | Type of Interface: A standard Tandy, B Omikron (Mod I), C Percom doubler (Mod I), D Apparat (Mod III), E LNW (Mod I) |
| | plus special-condition letters: **H** head settle delay (8"), **I** sector 1 is the lowest sector on each track, **J** track 1 is the lowest track, **K** track 0 formatted in the opposite density to the rest, **L** two steps between tracks (40-track disk in an 80-track drive), **M** TRSDOS Model I 2.3B or higher, or Model III, read |
| `TD` | Type of Drive. 5": A SD/SS, C SD/DS, E DD/SS, G DD/DS. 8": B, D, F, H in the same order |
| `TC` | Number of tracks formatted on the disk |
| `SPT` | Sectors per track, counting both sides |
| `TSR` | Track step rate: 0=5ms, 1=10, 2=20, 3=40 |
| `GPL` | Granules per lump (2-8) |
| `DDSL` | Disk directory starting lump (used only by Format) |
| `DDGA` | Granules allocated to the directory (2-6) |

`TI=..K` is worth knowing: it *names* the mixed-density disks, the ones with a
single-density cylinder 0 and double density elsewhere. Both flippy disks in the
collection are `TI=CK`, a Percom doubler with an opposite-density track 0, and
they are exactly the disks whose lump numbering starts at cylinder 1.

**With `K`, `TC` doesn't count track 0.** The NEWDOS/80 manual's settings for
reading version 1 Percom double-density disks (page 189, checked on the scan) give `TC=34` for a
35-track drive, and 39, 76 and 79 for 40, 77 and 80 tracks. The flippies agree:
their lockout tables cover 77 and 70 lumps, which is `TC * 18 / 10` for `TC=43`
(the owner's setting) and `TC=39` (a 40-track format), counting only the
double-density tracks. `games1_flippy_games2.dmk`'s image holds only 41 of its 43.

**NEWDOS/80 version 1 disks** (GAT byte 0xCB = 0x80), from the same page: single
density single sided is `SPT=10, GPL=2`; single density double sided is
`SPT=20, GPL=4`, so a lump is a whole cylinder, as in TRSDOS; and version 1's
double-density double-sided disks can't be read by version 2 at all.

**A NEWDOS/80 system disk carries its PDRIVE table at cylinder 0, sector 2**, as
sixteen-byte slots, one per drive. The decoding below is Matthew Reed's TRSTool's
(issue #26), and `readPdriveTable()` in `Pdrive.ts` follows it. It reproduces all
six owner-recorded PDRIVE lines in the collection exactly, `TI` and `TSR`
included (the `pdrive` sidecars; see below):

    byte 0   DDSL                     byte 9   DDGA
    byte 1   lump count               byte 12  TSR, 0-3
    byte 3   TC                       byte 13  TI's interface letter: the lowest
    byte 4   SPT                               set bit of 0-4 is A-E
    byte 5   GPL                      byte 14  TI's flags: bit 0 I, bit 1 J, bit 2 K
    byte 8   DDSL again               byte 15  TD, 0-7 for A-H (bit 1 double sided,
                                               bit 2 double density, bit 0 8")

The lump count in byte 1 matches `TC * SPT / (SPG * GPL)` on every disk,
including the 160 of `newdos80-DSSD-80T.dmk`. Bytes 2, 6, 7 and 11 are still
unknown (byte 10 is version 3's SPG; see "Writing NEWDOS/80 3.0"), and so is bit 7
of byte 13, which two disks set (`0x81` and `0x84`, alongside A and C); no slot sets the H, L or M letters anywhere we can see.

- **The sanity check** before trusting a slot: the two copies of `DDSL` agree,
  `TC` is 1-96, `SPT` 1-72 and `GPL` 1-8. On the whole collection, only disks of
  the NEWDOS/80 line (NEWDOS/80, /86, /90 and G-DOS) pass it, but we read the
  table only on those anyway.
- **A blank sector 2** (its first five bytes 0xE5) means a disk whose cylinder 0
  is in the other density: the table is then in sector 2 of cylinder 1, the `K`
  flag is implied, and a `TD` of 0 there is shown as E, since that track is
  double density. The three flippy disks (`games1_flippy_games2.dmk`,
  `qb-games2-flippy-games1.dmk` and `quentin/games1`) are like this, and their
  cylinder 1 tables give exactly the owner's `TI=CK,TD=E,TC=43,...,TSR=0`.
- **A hard disk's slots set bit 6 of byte 13** (0x40): every slot of the three
  NEWDOS/80 hard disk images does, along with `SPT`=32 and `DDGA`=33 (see
  "NEWDOS/80 on hard disks", which reads them with `readPdriveHardDiskSlots()`). Four floppies in `disks/peter/` carry such a slot as slot 0,
  from a system whose drive 0 was a hard disk; it passes the sanity check but
  describes a partition, not the floppy (`TC`=5, `GPL`=8, `TSR`=6), so it's
  rejected and the line comes from the layout.
- **No table:** NEWDOS/80 version 1 disks (of the 27 we name v1, only two
  NEWDOS/86 2.0 utility disks, misnamed, have one) and most data disks. For
  these, and for disks whose table fails the check, `getPdriveSettings()` works
  the line out from the layout we decoded, which can't know the interface letter
  or `TSR`.
- **Against the layout:** of the 154 disks whose table is used, 126 agree on
  every field with the settings worked out from how we decoded them. The rest
  differ as the next paragraph expects: `TC` (18, the drive's tracks against the
  image's), `DDGA` (4), the FRED disks' `TD` (4), `73BFRED.DMK`'s `SPT`, and
  `DDSL` on two disks whose directory isn't where the drive's settings would
  have put it.

**The table is a strong hint, not ground truth.** It describes how the *drive*
was configured when the system disk was last written, and the disk in the image
can differ. Across the 28 images that carried one when this was first measured:

- `SPT` matches the media on 27. The exception is `73BFRED.DMK`, whose table says
  `SPT=18` (double density, single sided) while the disk is single density,
  double sided, i.e. `SPT=20`; its directory is found with `GPL=2` and 20.
- The `TD` bit field agrees with `SPT` on 23. The five that don't all come from
  the same source (the "FRED" disks): `TD=6`, which would be double density
  double sided, alongside `SPT=20` and single-density media.

So prefer the table's `GPL` and `DDSL` as the first candidates to try, trust
`SPT` over `TD`, and trust the media over both. The later slots describe the owner's
*other* drives, so slot 0 is the one that matters.

The owner's PDRIVE settings for five disks are recorded in the `pdrive` field of
their sidecar JSON files in the regression repo. They are the only disks whose
intended geometry is known independently of the media, so prefer them when
checking a NEWDOS/80 decoder.

## NEWDOS/80 on-disk structures

From the handbook's chapter 5 (printed pages 66-68), cross-checked against the
seven NEWDOS/80 disks the collection had when this was written. "All seven" below
means those seven; the later additions are covered in the lump model section.

### Directory entry (FPDE), 32 bytes

    0       file type and access level; bit 4 set means the slot is in use
    1       flags: bit 7 ASE, bit 6 ASC, bit 5 update
    2       unused by NEWDOS/80
    3       EOF offset in the final sector (last byte used)
    4       logical record length, 0 means 256
    5-12    file name, ASCII, blank filled on the right
    13-15   extension, same
    16-17   update password hash, 9642H when unused
    18-19   access password hash, same
    20-21   sector count, from 1, LSB then MSB
    22-23   first extent: lump number, then granule offset and count
    24-29   three more extents, 0xFF when unused
    30      0xFF, or 0xFE when an FXDE exists (bit 0 is the flag)
    31      DEC of the next FXDE: bits 0-4 the directory sector, bits 5-7 the entry

**File size** works differently from TRSDOS: when byte 3 is zero, the 24-bit
value (bytes 21, 20, 3) is the byte count; when it's non-zero, that value is the
byte count plus 256. Worth remembering given how much trouble the TRSDOS size
rule caused.

An FXDE holds 0x90 in byte 0 (bits 7 and 4 both set), the previous entry's DEC in
byte 1, nothing in bytes 2-21, and four more extents in bytes 22-31.

### GAT sector

Beyond the lump bytes described above:

    0xC0-0xCA  unused, except on hard drives
    0xCB       DOS and format identifier
    0xCC       tracks above 35, used by other DOSes but not NEWDOS/80
    0xCD       density, sides and granules per track in some DOSes; NEWDOS/80 writes 0
    0xCE-0xCF  master password hash, LSB first; E0 42 is 42E0H, the hash of
               "PASSWORD" (see "Password hashes")
    0xD0-0xD7  disk name
    0xD8-0xDF  date
    0xE0-0xFF  AUTO command, at most 31 bytes plus a 0x0D terminator

**Byte 0xCB is usually a BCD version number**, although the handbook calls it a
DOS identifier and lists TRSDOS 0x23, NEWDOS/80 0x82, LDOS 0x51 and DOSPLUS 0x34.
Those are just common versions: the collection has 0x21 (TRSDOS 2.1 to 2.3), 0x33-0x35
(DOSPLUS 3.3-3.5), 0x50-0x55 (LDOS 5.x) and 0x60-0x63 (TRSDOS 6, LS-DOS 6.3).
The exception is NEWDOS/80, which writes `0x8n`: **0x82 for version 2 and 0x80
for version 1** (the DoubleZap disks, `cord2003`, `NEWDOS1D.dmk`, and eleven
disks in all). Reading it as BCD is why our decoder used to report "version 8.2",
and keying NEWDOS/80 detection on 0x82 alone misses every v1 disk. MultiDOS's
pseudo-density disks write 0x00 or their own version (0x17), and TRSDOS 2.3B
writes 0, so a zero here means nothing.

**Do not read 0xCC or 0xCD on a NEWDOS/80 disk.** Both are zero on all seven (and on
most later additions; the Infocom game disks hold 0x3F and 0x23), so the
cylinder count our decoder derives as `0xCC + 35` comes out as 35 even for the
80-cylinder disks, and the flags byte claims single sided and single density for
everything. NEWDOS/80 keeps that information in PDRIVE, not in the GAT.

### HIT sector

The hash is the same one TRSDOS uses, a value from 1 to 255, and the byte's
position is the DEC: bits 0-4 the directory sector (0-27, not counting the GAT
and HIT sectors), bits 5-7 the entry within that sector. FXDEs get HIT entries
too, so a hash match may land on a continuation rather than a primary entry, and
the name still has to be compared (see "The HIT").

Two details worth having:

- A HIT byte of 0 means the slot is free, and bit 4 of the entry's first byte
  must then be 0 as well. Consistent checks, useful for scoring.
- **Byte 0x1F holds the number of directory sectors beyond 10.** The GAT page
  claims instead that NEWDOS/80 keeps "tracks above 35" there, which the disks
  disprove: it is 0 on all seven, including the 80-cylinder pair where the track
  reading would require 45. The NEWDOS/80 manual (page 98) confirms it: the
  extra entry sectors, 0, 5, 10, 15 or 20. Across all the NEWDOS/80 disks we see 0,
  5, 10 and 20 (the "FRED" disks).

  **The directory can be larger than its lump.** Its size (`DDGA`) doesn't depend
  on `GPL`, so with `GPL=2` a 15-sector directory runs into the next lump. The
  decoder used to cap the directory at one lump, which silently dropped every
  entry past it: on about 20 disks (the `NEWDOS-86` helpdisks and utility disks,
  `RACS`, `Medicare System`, `peter/034.dmk` and `049.dmk`), from one file to 40.
  `generateNewdos80Candidates()` now also tries the size the HIT asks for: byte
  0x1F, or enough sectors to reach the highest HIT column in use, if that's
  more. The second matters on `peter/TRS-80 Format [Set 1]`, whose 0x1F and
  deleted marks say 10 sectors but whose HIT lists two files, hashes matching, in
  entry sectors 8 and 9 (October 2026).

The handbook's remark that the HIT "uses every second line in the sector" checks
out on all seven disks: with 8 directory entry sectors only the low 3 bits of the
sector field vary, so hashes land in the first 8 bytes of each 32, which in a
16-byte dump means every even line.

**NEWDOS/80 reuses the system-file slots.** Unlike the rest of the 2.3 family it
"does not exclude the use of the fixed slots for SYS files by other files if the
SYS files are not on the disk", so a NEWDOS/80 decoder must not assume entries 0 and
1 of each sector are reserved.

### Writing DOSPLUS IV

DOSPLUS IV 1.0 (Micro Systems Software, 1983-85), the Model 4 DOSPLUS, has its own rule set
(`TrsdosRuleSet.DOSPLUS_IV`). It is LDOS 5's in everything but four things. Measured on Ira's 16 disks (every
release from 1983-07 to 1985-01; 35, 40 and 42 cylinders, one and two sides) and checked by booting DOSPLUS IV
itself (December 2026):

- **Entries and dates.** The directory is the LDOS layout on cylinder 20, GAT 0xCB = 0x60 (as TRSDOS 6.0 writes),
  and the entries carry LDOS's file dates in bytes 1 and 2: the distribution files have `01 2C` (January 5, 1984)
  and DIR shows them as "Updated 01/05/84". A file that DOSPLUS IV saves gets the same form with byte 1's bit 6
  set (`4C 25` for December 4, 1985), which is what the LDOS writer produces. A file written with no date (`50 00`) shows as `--/--/--`, as DOSPLUS IV's own dateless
  entries do.
- **System files** are at DEC 0x00 (BOOT/SYS), 0x01 (DIR/SYS), 0x02-0x0F (SYS0-SYS13, entry 0 of each of the
  first sixteen directory sectors) and 0x20-0x22 (SYS14-SYS16), on all 16 disks. LDOS keeps only entries 0 and 1
  of the first eight sectors, so the writer also keeps entry 0 of sectors 8-15 (`dosplusIvSystemFileDecs()`). It
  leaves entry 0 of any sector after those (on two-sided disks) free, since no system file was seen there.
- **Basic.** DOSPLUS IV's BASIC/CMD is TRSDOS 6's ("BASIC 01.00.00 for TRSDOS Version 6"), so programs are
  tokenized for Model 4 BASIC.
- **KILL** clears all of byte 0 and leaves the rest of the entry and a zero HIT byte, as on the three dead entries
  on Ira's disks and on one killed under the DOS. The writer does the same.
- **AUTO** stays in the GAT, as LDOS 5 keeps it (TRSDOS 6 moved it to cylinder 0), and the disk name keeps its
  case ("DOS:IVa"), as DOSPLUS 3's does.

DOSPLUS IV's FORMAT writes DOSPLUS 3.5's empty boot sector and no banner, so its data disks are named "DOSPLUS
IV" with no version. Since 1.0 was the only release, `ruleSetForDosName()` gives those the DOSPLUS IV rules too.

### Writing DOSPLUS 4.0

DOSPLUS 4.0 (Micro Systems Software), the hard disk release for the Model I and III, is written under DOSPLUS 3's
rules (`TrsdosRuleSet.DOSPLUS`). Measured on the one disk Ira has, its boot floppy ("DOSPLUS - HARD DISK
OPERATING SYSTEM - 4.0/a"), and checked by booting it on a Model III (December 2026, #146):

- **Layout.** 40 cylinders, one side, every track double density with sectors 0-17. The directory is the LDOS
  layout on cylinder 17, 6 sectors per granule, 3 granules per cylinder, GAT 0xCB-0xCD `40 05 00`.
- **Entries** have bytes 1 and 2 zero, so no dates; DOSPLUS's own COPY writes `10 00 00 <eof> 00`, as the writer
  does. Its KILL zeroes byte 0 and leaves the rest of the entry.
- **System files** are where they are on a double-density 3.4 disk: BOOT/SYS at DEC 0x00, DIR/SYS at 0x01, SYS0-SYS13
  at 0x02-0x0F (entry 0 of the first sixteen directory sectors), and SYS14-SYS15 at 0x20-0x21. On a disk named
  DOSPLUS 4.0 the writer reserves DOSPLUS IV's slots (`dosplusIvSystemFileDecs()`), which are those and a few more.
- Under the DOS, FREE agreed with our free count before and after its own COPY and KILL, and its BASIC ran a
  program the writer had tokenized. A COPY with no drive numbers on its names never returned in the emulator,
  presumably looking for the hard disk.

### Writing VTOS 4.0

VTOS 4.0, 4.0.1, and 4.0.2 (Randolph Cook, 1980), LDOS 5's predecessor, are written under LDOS 5's rules
(`TrsdosRuleSet.LDOS_5`). VTOS 3.0 isn't (see "Writing VTOS 3.0"). Measured on Ira's eight VTOS 4 disks and checked under VTOS 4.0 on a
Model I (December 2026):

- **Layout.** Single density, 10 sectors of 256 bytes, the directory on cylinder 17, 5 sectors per granule, GAT
  0xCB = 0x40, the disk's name and date at 0xD0 and 0xD8, the master password's hash at 0xCE, and the AUTO command
  at 0xE0 (the disks' "CHAIN = MAKE (BACKUP)"), all where LDOS 5 has them. FORMAT also writes the lone good sector
  124 on cylinder 0, which the copy-protection check reports as not protection.
- **Sides.** GAT bytes 0xCC and 0xCD are in the form LDOS inherited (see "GAT bytes 0xCB-0xCD"), so as on LDOS 5,
  0xCD's two-sided bit settles whether the DOS uses an image's second side. It's clear on every VTOS 4 disk, and
  none allocates two sides, so the bit is trusted by its form rather than by a two-sided disk. The one two-sided
  image, 4.0.2 Set 1, has a separate disk on side 1, with its own directory on cylinder 17.
- **Entries.** All 241 in-use entries have system files only in the 16 slots LDOS 5 keeps (DECs 0-7 and
  0x20-0x27; SYS6-SYS10 at 0x20-0x24) and no user file there. Bytes 1 and 2 are `00 00`, `10 00`, `50 00`, or
  an LDOS date (month in byte 1's low nibble, day and year in byte 2); VTOS's own COPY, with no date set, writes
  `50 00` as the writer does, and its `DIR (A)` shows a date the writer stored (`--date`) and marks files with bit
  6 of byte 1 set with "+". Its KILL clears byte 0 and leaves the rest, as the writer's does.
- **Under the DOS.** On a data disk from VTOS's own FORMAT, the writer added thirteen files (one dated), killed one,
  and renamed one; VTOS listed them with the right sizes, LIST read the text file, FREE agreed with our count
  before and after its own COPY and KILL, its PATCH fixed up a TRSDOS 2.3 BASIC/CMD that the writer had copied
  there, and that BASIC ran a program the writer had tokenized. Copies of the 4.0, 4.0.1, and 4.0.2 system disks
  with files added still booted and read them, and an AUTO command and disk name set with `label` were used at
  the next boot. VTOS rounds FREE's figure to whole K: 27 granules (33.75 K) show as "34 K".

### Writing VTOS 3.0

VTOS 3.0, 3.0.0, and 3.0.1 (Randolph Cook, 1979) are written under TRSDOS 2.x's rules (`TrsdosRuleSet.TRSDOS_2`).
Measured on Ira's 25 VTOS 3.0 disks and checked under VTOS 3.0.1, 3.0, and 3.0.0 on a Model I (December 2026):

- **Layout.** Single density, 10 sectors of 256 bytes, 35 cylinders, the directory on cylinder 17, 5 sectors per
  granule, GAT 0xCB = 0x30, the name and date at 0xD0 and 0xD8, the master password's hash at 0xCE, and the AUTO
  command at 0xE0. Cylinder 0 has no sector 4 (see "VTOS 3.0's mini-sectors"); BOOT/SYS's one granule covers it,
  and the writer never touches cylinder 0's first granule. A data disk's FORMAT also copies the GAT to cylinder 0
  sector 3 (with an 0xFA mark), which VTOS itself doesn't keep up to date.
- **Entries.** All 681 in-use entries have bytes 1 and 2 zero and no date anywhere. System files sit in DECs
  0-7 and 0x20-0x23 (SYS6-SYS9), and no user file is in any of TRSDOS 2.x's 16 reserved slots. VTOS's own COPY
  writes bytes 1 and 2 as zero, as the writer does.
- **Where they differ, harmlessly.** VTOS's KILL clears only bit 4 of byte 0 (and the HIT byte), where the writer
  zeroes the whole entry; VTOS finds a file by its HIT byte wherever it is. VTOS's FORMAT pads the AUTO field with
  spaces, the writer with 0xFF, after the terminating 0x0D. VTOS puts a new entry in the last directory sector
  first, not the lowest free slot, and it reads the writer's lowest-slot entries.
- **Under the DOS.** On a data disk from VTOS 3.0.1's own FORMAT, the writer added eleven files, killed one, and
  renamed one; `DIR (A)` listed them with the right sector counts, LIST read the text file, and FREE agreed with
  our count before and after VTOS's own COPY (four) and KILL (two), all copies byte-identical. TRSDOS 2.3's Disk
  BASIC 2.2, added by the writer, runs under VTOS 3.0 and ran a program the writer had tokenized, then saved
  one that we read back. Copies of the 3.0, 3.0.0, and 3.0.1 system disks with files added still booted and read
  them, and on the 3.0.1 disk an AUTO command and disk name set with `label` were used at the next boot. (The
  emulator boots VTOS 3.0's system disks only since it reads the WD1771's non-IBM sectors.)

### Writing TRSDOS 3.0

Tandy's Model I TRSDOS 3.0 (1981; "TRSDOS - DISK OPERATING SYSTEM VER 3.0", FORMAT "VER 3.0") is written under
TRSDOS 2.x's rules (`TrsdosRuleSet.TRSDOS_2`). Measured on Ira's four TRSDOS 3.0 system disks and checked under
TRSDOS 3.0 on a Model I (December 2026):

- **Layout.** TRSDOS 2.3's: single density, 10 sectors of 256 bytes, 35 cylinders, the directory on cylinder 17,
  5 sectors per granule, the name and date at GAT 0xD0 and 0xD8, the master password's hash at 0xCE and AUTO at
  0xE0. FORMAT fills the lockout table on through 0xCD with 0xFC, so 0xCB is 0xFC (see "Identifying the DOS"), and
  writes `FF FF FF FF` as BOOT/SYS's and DIR/SYS's passwords. A data disk has only those two entries.
- **Entries.** All 67 in-use entries have bytes 1 and 2 zero (no dates) apart from one FXDE, which holds its
  primary entry's DEC there as in TRSDOS 2.3; user files have blank passwords (`96 42 96 42`). System files
  (SYS0-SYS10) sit only in entries 0 and 1 of the first eight directory sectors. TRSDOS 3.0's own COPY writes a new
  entry byte for byte as the writer does (`10 00 00 43 00` for 67 bytes, `10 00 00 B8 00` with 12 sectors for
  3,000), and its KILL zeroes the whole entry. It puts a new entry in the last directory sector first.
- **Under the DOS.** On a data disk from TRSDOS 3.0's FORMAT, the writer added three files, then added, killed and
  renamed a fourth; `DIR :1` listed them with the right sizes, LIST read the text file, Disk BASIC ran a program the
  writer had tokenized, and COPY to and from drive 0 gave byte-identical files, after which DIR's free granules
  matched our count. A file added to each of the four system disks was listed and read, and the free granules
  agreed. A name and AUTO command set with `label` were used at the next boot. (A COPY from drive 1 to drive 1 is a
  one-drive copy that asks for disk swaps, so it isn't a test of anything here.)

### Writing UltraDOS

UltraDOS 4.1 and 4.2 (Level IV Products, 1980-81; 4.2 by Vernon Hester) are written under TRSDOS 2.x's rules
(`TrsdosRuleSet.TRSDOS_2`). Measured on Ira's twelve UltraDOS disks and checked under UltraDOS 4.1 and 4.2 on a
Model I (December 2026):

- **Layout.** Single density, 10 sectors of 256 bytes, 5 sectors per granule, TRSDOS 2.3's GAT and HIT. GAT
  0xCB-0xCD is "U41" or "U42" (ASCII) on disks FORMAT made, or 0x55 0x05 0x01 on some 4.2 disks; the name and
  date at 0xD0 and 0xD8, the master password's hash at 0xCE, and the AUTO command at 0xE0. 4.2's FORMAT ("Formatter
  Program - Version 1.3") asks for the track count (2 to 96) and puts the directory on any track from 1 up, which
  boot sector byte 2 names; a data disk has `SYSFF/SYS` (the boot sector's granule) at DEC 0 and DIR/SYS, and no
  BOOT/SYS.
- **Entries.** All 320 in-use entries have bytes 1 and 2 zero and blank passwords (`96 42 96 42`). System files
  sit only in entries 0 and 1 of the first eight directory sectors, TRSDOS 2.x's reserved slots, and no user file is
  in any of them on a system disk. UltraDOS's own COPY writes a new entry byte for byte as the writer does (`10 00
  00 43 00` for a 67-byte text file). On a data disk its COPY may use entry 1 of the first sector, which the writer
  keeps free; its KILL clears byte 0 and leaves the rest.
- **Under the DOS.** On a data disk from 4.2's FORMAT with the directory on cylinder 20, the writer added three
  files, then added, killed and renamed one; `DIR :1` listed them, LIST read the text file, Super BASIC 4.4 ran a
  program the writer had tokenized, and UltraDOS's COPY made a byte-identical copy, after which FREE agreed with our
  count. A file added to copies of the 4.1, 4.2 and 4.2 80-track system disks and of a Business Financial Package
  program disk was listed and read, under 4.2 copied from drive 1 to drive 0, and FREE agreed with our count each
  time. A name and AUTO command set with `label` were used at the next boot under 4.1 and 4.2. The writer pads the
  AUTO field with 0xFF after the 0x0D, UltraDOS with spaces.

### Writing RAPIDOS

RAPIDOS (Rapidynamic Software, 1984) needs no rule set of its own: the Model 4's 1.3, 1.5 and 2.0 are written under
TRSDOS 6's rules (`TrsdosRuleSet.TRSDOS_6`), and the Model III's 1.3 under TRSDOS 1.3's. Checked on Ira's five disks
by booting each release, writing to its disks and a disk its FORMAT made, and having the DOS list, read, copy, kill
and rename on the result (December 2026):

- **Model 4 directory.** The LDOS layout on cylinder 20, GAT 0xCB = 0x60 from 1.3's and 1.5's FORMAT and 0x62 from
  2.0's, and bit 7 of 0xCD set on every disk, system disks too. TRSDOS 6 reads that bit as a data disk and keeps only
  DECs 0 and 1 for BOOT/SYS and DIR/SYS, which fits: RAPIDOS has no other system files, and its own COPY puts new
  files from entry 1 or 2 of the first entry sector up, slots that LDOS 5 keeps for SYS files. 1.3's and 1.5's
  FORMAT put DIR/SYS in that first sector's entry 1 and leave the other entry sectors filled with E5 until a file
  needs one; 2.0's puts it at DEC 1, as LDOS does, and writes every sector.
- **Entries** are LDOS's with bytes 1 and 2 zero (RAPIDOS keeps no dates and shows none) and blank passwords
  (`96 42`). RAPIDOS reads the writer's `50 00`, and a dated entry, without complaint. 1.3's and 1.5's KILL clear
  the whole entry; 2.0's clears byte 0 and leaves the rest, as the writer's kill does.
- **AUTO** is in cylinder 0, sector 2, at offset 4 after `01 42 90 01`, ended by 0x0D. That is neither LDOS's place
  (GAT 0xE0) nor TRSDOS 6's (offset 0x20 of a sector whose byte 0 is 0x60-0x6F), so the writer refuses to change it
  ("no system information sector") rather than putting it where RAPIDOS doesn't look.
- **The Model III's 1.3** has TRSDOS 1.3's layout and entries (passwords `EF 5C`, no dates). Since a disk that says
  only "RAPIDOS 1.3" could be either machine's, `ruleSetForDosName()` goes by the layout. A blank disk from its
  FORMAT has no files and no Tandy filler, so its boot sector vouches for it (see "Reading a blank RAPIDOS Model
  III disk").

### Writing SuperDOS 1.3

Sandy R. Bair's SuperDOS 1.3 (1979-1982; MichTron sold it too) is Model III TRSDOS 1.3 with its own commands
added, and its disks are 1.3's: the 1.3 layout, GAT and HIT, 1.3's password hash (blank `EF 5C`, `PASSWORD`
`D3 8F`), and Tandy's system file table at HIT 0xE0, slot for slot (SYS0 0:0+5 through SYS14 21:3+1), on all
eleven SuperDOS disks in Ira Goldklang's archive. Measured under SuperDOS in the emulator (December 2026, booted
from `SuperDOS v1.3 (1979)(Sandy Bair)[M3][Set 3].dmk`, a copy of it in drive 1):

- **COPY** writes 1.3's entries byte for byte: byte 0 `10`, the month and the year in bytes 1 and 2, the EOF byte, LRL 0,
  both passwords `EF 5C`, the sector count, and 1.3's extents; the HIT byte is 1.3's hash. Files that we add with
  the same date are the same in every byte but the granules chosen (SuperDOS takes the first free granule, we take
  a run, as for every DOS). SuperDOS read back, with COPY, both files that we had added.
- **KILL** frees the granules in the GAT and clears the HIT byte as 1.3 does, but zeroes only byte 0 of the entry,
  keeping the name, dates, passwords and extents: the well-known zap to 1.3's KILL that lets a file be
  undeleted. 1.3's own KILL zeroes all 48 bytes (see "Directory entries (TRSDOS 1.3)"). Most killed entries on the
  SuperDOS disks are in this form.

So SuperDOS 1.3 is written under TRSDOS 1.3's rules, except that a kill zeroes byte 0 only
(`trsdosKillClearingForDisk()`), which leaves the entry for `unkill` as SuperDOS does.

### Writing DOS500 1.3

Prologica's DOS500 1.3 Rev. 2-D (1982-1983) for the Brazilian CP-500 is Model III TRSDOS 1.3 translated into
Portuguese ("DOS500 Ativo", "Tarefa Abandonada"). Compared with Tandy's 1.3 (`TRSDOS v1.3 (1980)(Tandy)[M3][RS26-0312]
[1981-07-01][Set 1][Original][Best Image]`), file by file, on `CP-500 DOS500 v1.3 Rev 2-D (19xx)(Prologica)[M3]
[Brazil][Disk 1 of 2]` (December 2026):

- **SYS2** (open and create, which builds a new entry) differs only in the copyright in the unused bytes at the end
  of its sectors (`PROLOGICA 1982` for `(c) 1980 Tandy`) and one byte at offset 0x169, the cylinder limit: `06 50`
  (80) where 1.3 has `06 28` (40). SYS14 has the same change at 0xBC. DOS500 drives 80-track disks too.
- **SYS3** (close, and KILL, which zeroes the entry; see Thomas Quindry's patch at 4FAEH above) is byte for byte
  Tandy's in its 768 bytes; DOS500's file is a granule longer.
- **SYS10, SYS12 and SYS13** differ only in the copyright bytes. SYS1, SYS4-SYS9 and SYS11 carry the translated
  messages and commands.
- **Entries** are 1.3's (byte 0 `10`, the month and year in bytes 1 and 2, blank passwords `EF 5C`), and the system
  files are in Tandy's slots (with SYS4 at 3:5, as noted under the system file table).

So DOS500 1.3 is written under TRSDOS 1.3's rules, KILL included. Not checked under DOS500 in the emulator. Of the
two DOS500 disks in Ira's archive, the second (`Disk 2 of 2`, a Zeus disk) stays refused: its GAT marks only the boot
granule and the directory used, though 23 files hold granules all over the disk.

### Writing NEWDOS/80

What the writer (`TrsdosRuleSet.NEWDOS_80`, `--dos newdos-80`) does, and the rules behind it. It covers
version 2 disks (GAT byte 0xCB = 0x82), and version 1.0 disks (0x80) in one layout (see "Version 1.0" below); 3.0
isn't written. Cites are to the NEWDOS/80 Version 2.0 manual, PDF pages 96-101, paraphrased.

NEWDOS/86 and NEWDOS/90 disks (named by the SYS6/SYS banner) are written under these rules too. Checked by booting NEWDOS/86
(Model III, December 2026): a system disk that trs80-tool had added nine files to boots, FREE and NEWDOS/80's
DIRCHECK agree with our free count and find nothing wrong, and NEWDOS/86's own COPY, KILL and BASIC SAVE on that
disk leave it clean. The one difference found is that NEWDOS/86 keeps a file date in bytes 1 and 2, where
NEWDOS/80 has none: the day in bits 0-4 of byte 1 (bit 5 is still the "written" flag), the month in the low nibble
of byte 2 and the year less 1986 in its high nibble (`27 1C` after `DATE 12/07/87`, `25 43` after `DATE 03/05/90`).
With its clock unset it writes `20 00`, which is what the writer writes, so new files carry no date (see "NEWDOS/86
and NEWDOS/90 file dates").
NEWDOS/90 (Model III and Model I main disks, checked the same way on the Model III) has the same date form
(its 1990 distribution files have `17 49`, September 23, 1990) and takes the writer's `20 00` entries as its own.

- **New entries.** Byte 1 is 0x20 and byte 2 is 0 on about 2,000 files from NEWDOS/80 version 2 disks. NEWDOS/80
  has no file dates: byte 1 holds flags (bit 7: the file may not be extended, bit 6: CLOSE may not free the excess
  granules, bit 5: written since the flag was last cleared) and byte 2 is reserved. A date given to `add` is
  ignored, and `attrib` refuses one. EOF and size follow the 2.3 family: the sector count includes a partial last
  sector.
- **KILL** clears only bit 4 of byte 0 and the HIT byte, and frees the granules; the rest of the entry stays (PDF
  page 98).
- **Extended entries.** 24 of the 25 FXDEs on NEWDOS/80 version 2 disks in the collection are byte 0 = 0x90, byte 1 =
  the previous DEC, bytes 2-21 zero, and a HIT byte equal to the primary's name hash. That is the form we write for
  LDOS, so the writer may use extended entries. Extent lump bytes go only to 191 (PDF page 100).
- **Granule existence table.** With 96 lumps or fewer, GAT bytes 0x60-0xBF are an existence table, byte 0x60+N for
  lump N: a 1 bit means that granule doesn't exist, must never be used, and has its allocation bit set too. FORMAT
  writes 0xFC per lump with two granules, and 0xFF past the formatted lumps, and never marks an existing granule
  non-existent. With more than 96 lumps the allocation table runs through 0xBF and there is no existence table; 192
  lumps is the most the GAT holds. A disk of 96 lumps or fewer whose GAT byte 0x60 is 0xFF has no existence table
  either: lump 0 always has a granule that exists, so a table never starts with 0xFF, and DIRCHECK assumes there is
  none (NEWDOS/80 Version 2.0 manual, PDF page 117). 35 disks in Ira's archive are like that (Infocom's NEWDOS/80
  releases, WordStar 3.00, PAC-80, Post Man): 33 have 0xFF in all of 0x60-0xBF, and two have it in the bytes of their
  own 70 lumps. On PAC-80, NEWDOS/80 v2.0's FREE counts the 94 granules that the allocation table has free, COPY takes
  12 of them, KILL gives one back, and DIRCHECK reports "0 LOCKED-OUT GRANULES"; none of it changes bytes 0x60-0xBF.
  `TrsdosGatInfo.lockOut` is cut at the cylinder count, which is short of the lump count here, so the writer reads the
  raw GAT. A disk whose existence table has a bit that the allocation table lacks isn't written. Lumps past the PDRIVE
  table's lump count are never allocated either.
- **Directory size.** HIT byte 0x1F is the number of entry sectors beyond 8 (0, 5, 10, 15 or 20), so the directory
  is `GAT + HIT + 8 + that` sectors, in granules of 5. The writer insists on the match, and then treats the size as
  proven even without DIR/SYS's extents.
- **PDRIVE agrees.** When a system disk has a PDRIVE table, its GPL, SPT, DDSL, K flag, and (in a version 3 table)
  SPG must equal the layout we decoded, the I and J flags must be clear, and its lump count must be on the same side
  of 96 as the disk's. TC and the lump count may differ otherwise: the table describes the drive, which differs from
  the image on 21 of about 150 disks. Where the table's SPT equals the layout's sectors per cylinder it also settles
  the number of sides. DDGA (or a version 3 table's DDSA) isn't checked: FORMAT uses it to make a new
  directory, and the HIT, checked above, says how big this one is. A data disk's sector 2 isn't checked at all: it
  holds whatever the disk it was formatted or copied from left there. On Ira's archive (December 2026) that opens
  the four Typitall v2.43 data disks (a table saying SPT=18 on single-density disks laid out with 10) and three
  system disks whose table says DDGA 3, 4, or 6 over a 2-granule directory that the HIT records (Newclock-80, Post
  Man v2.28E, and Bible Research Systems Word Processor Text 13); every file kills, and a kill plus two new files
  reads back byte for byte.
- **More than 96 lumps with no table.** Only system disks carry a PDRIVE table, so a big data disk (Ira's 190-lump
  `ira/large_dmk` working disk) has nothing but its GAT to say that bytes 0x60 and up are allocation and not an
  existence table, and the image could be a smaller disk imaged with extra cylinders. It's written only when the GAT
  itself rules that out: (1) the GAT ends where the image does, with a free granule in the image's last lump and 0xFF
  in every byte past it to 0xBF (a smaller disk's GAT shows its missing lumps as 0xFF, or its existence table runs
  on past them); (2) no lump count N of 96 or fewer reads the GAT as FORMAT writes one, with 0xFF in allocation bytes
  N to 0x5F and existence bytes 0x60+N to 0xBF and each lump's existence bits among its allocation bits (FORMAT
  writes exactly that for every disk of up to 96 lumps, and allocation keeps it so); and (3) every sector of every
  lump is on the image. `large_dmk` passes: lumps 24-189 are free (0xFC), and 0xBE-0xBF are 0xFF, which an existence
  table would only allow if lumps 94 and 95 were used. A really big disk whose last lump is full, or whose lumps 0-95
  happen to fit the existence pattern, is refused, which is safe. NEWDOS/80's DIRCHECK settles the same question from
  the drive's PDRIVE entry instead: it assumes no existence table when the drive has more than 96 lumps or GAT byte
  0x60 is 0xFF (NEWDOS/80 Version 2.0 manual, PDF page 117). On a copy of `large_dmk` written with files in lumps 97-124,
  NEWDOS/80 v2.0 (drive 1 set to `TC=190,SPT=10,GPL=2`) listed the right files and free granules with DIR, found
  nothing wrong with DIRCHECK, and LISTed the file past lump 96 to its end. Ira's own system disk for that drive
  (`ira/large_dmk/nd80190.dmk`, a double-density, double-sided Percom-doubler disk whose table is on cylinder 1)
  confirms the 190 lumps: its slots 1-3 are `TI=A,TD=A,TC=190,SPT=10,TSR=3,GPL=2,DDSL=17,DDGA=2` with 190 in the
  lump-count byte. Booted in trs80gp (`-m1 -ddp`; trs80-tool's emulator stopped at "NO SYS" on Percom-doubler NEWDOS/80
  disks then, but boots this one now) with the written copy in drive 1 and no PDRIVE command, it gave the same DIR
  (190 tracks, 130 free granules), DIRCHECK found nothing, and the LIST ran to the end.
- **System-file slots.** The DOS finds BOOT/SYS at DEC 0x00, DIR/SYS at 0x01, SYS0-SYS5 at 0x02-0x07, SYS6-SYS13 at
  0x20-0x27, SYS14-SYS21 at 0x40-0x47 and SYS22-SYS29 at 0x60-0x67. A data disk keeps only 0x00 and 0x01 free of user
  files, as NEWDOS/80 does (62 free entries on a two-granule directory). On a system disk (some SYS0-SYS29 entry is
  in its slot) the writer keeps the slots of the system files that the disk's version has, even where a SYS file is
  absent, since the loader would take a user file in a system slot as the module: 0x00-0x07 and 0x20-0x27 always,
  0x40-0x47 unless the disk is version 1's or holds any of SYS14-SYS29, and 0x60-0x67 when it holds any of
  SYS22-SYS29 (a SYS file counts by its name, wherever it is). Version 1 has no SYS14-SYS21 and version 2 no
  SYS22-SYS29, and NEWDOS/80 puts user files in those slots: of 328 NEWDOS/80 system disks in Ira's collection, 275
  have a user file in 0x60-0x67 and 301 have no SYS22-SYS29; 34 of the 43 version 1 system disks have one in
  0x40-0x47. Under NEWDOS/80 in the emulator, a COPY onto the v2.0 master (whose row 3 is empty) put files in 0x63
  and 0x67, and onto the v1.0 master in 0x43 and 0x47 (#204). The 27 that hold a SYS22-SYS29 are NEWDOS/86,
  NEWDOS/90 and modified 2.0s (the German 2.052 keeps SYS29 in 0x60, the LG 2.0G SYS23 and SYS24 in 0x65 and 0x61).
- **DIR/SYS's hash.** Old Model I disks have 0x2C in HIT byte 1 instead of the hash 0xC4; the writer leaves it alone.
- **The GAT's information.** The AUTO field after its 0x0D is 0xFF, as TRSDOS 2.x leaves it. The PDRIVE table is in
  cylinder 0, sector 2, which `label` never touches, and the boot sector holds no disk name.
- **Version 1.0's own writes** (Ira's `ira/newdos80-v1.0-writes`: one data disk freshly formatted, after saving three
  888-byte files, after killing one, and after renaming one). FORMAT writes the same GAT as version 2 apart from 0xCB
  = 0x80: 0xFD for the boot lump, 0xFF for the directory's, 0xFC elsewhere, the existence table 0xFC per lump and 0xFF
  past them, the password E0 42, the AUTO field 0x0D then 0xFF, and DIR/SYS's correct hash 0xC4 in HIT byte 1. A saved
  file's entry is byte 0 = 0x10, **byte 1 = 0 (version 2 writes 0x20)**, byte 2 = 0, the 2.3 family's size, blank
  passwords and 0xFF past its extent; files take the first free granule, including the boot lump's second. KILL
  changes exactly three bytes (byte 0 0x10 to 0x00, the HIT byte, the GAT bit), and RENAME exactly the name and the
  HIT byte, keeping the slot. Each new file went in directory sector (hash mod 8), entry 0, or the next free entry
  there: FILE1, FILE2 and FILE3 in DECs 0x05, 0x04 and 0x24. Version 2 places files the same way (1,120 of 2,544
  user entries on its disks sit in the sector their hash picks, and the rest overflow, as do 291 of 423 on version
  1 disks). Where the hash's sector is full the DOS's choice isn't simply the next sector: on the collection's
  disks the overflow lands one, two or five sectors on in about equal numbers, so matching it would take the DOS's
  code or a controlled test, not the disks we have.
- **Where a new file goes.** The writer follows the DOS's first choice: a new file's primary entry goes in the lowest
  free, unreserved entry of directory sector ((hash & 0x1F) mod the number of entry sectors). On 8-sector directories
  that's hash mod 8, which 67% of the 1,988 user files on NEWDOS/80 disks match; with 13, 18 and 28 entry sectors the
  same formula fits 32%, 31% and 23% of them (chance would be 8%, 6% and 4%), far better than hash mod the sector
  count (12%, 6%, 10%) or hash & 7 (22%, 28%, 14%), since bigger directories fill up and overflow more. When that
  sector is full, the writer takes the lowest free slot anywhere, as it does for the other DOSes: the DOS's own
  next choice isn't known, and the lowest free slot is the rule already tested, where "the next sector" would be
  as much a guess. Extended entries keep taking the lowest free slots: 13 of the 27 FXDEs on NEWDOS/80 disks are in
  their primary's hash sector, which doesn't show a rule. A replaced file keeps its slot. Since the DOS finds a file
  by its HIT byte, any free slot works; this is for matching the DOS's own disks. Starting from Ira's freshly
  formatted 1.0 disk, adding his three files now gives his SAVE 3 disk's directory, GAT and HIT byte for byte
  (FILE1, FILE2 and FILE3 in DECs 0x05, 0x04 and 0x24), and killing or renaming FILE1 gives his KILL and RENAME disks'.
  No other DOS places files this way: across the collection's 2.3-layout disks, LDOS, LS-DOS, TRSDOS, DOSPLUS,
  MultiDOS, Super Utility+ and the rest sit in the hash's sector 2-12% of the time, about chance, with NEWDOS 2.x
  (18%), VTOS (16%) and NEWDOS/90 (15%) a little above it.
- **Version 1.0.** It's the same rule set as version 2, since the two differ only in byte 1 of a new entry, which the
  writer takes from the disk: 0 when the DOS the disk names is 1.0 (or, for a disk that names none, when GAT byte
  0xCB is 0x80), 0x20 otherwise; 400 of the user files on version 1.0 disks have 0 there, and the rest carry other
  DOSes' dates. A disk that version 1.0 formatted (0xCB = 0x80, or 0x21 with version 1.0's boot sector, from a
  system with DoubleZap 1.10; see "What each FORMAT writes") is written only in the layout Ira's disks show:
  single density, one side, 10 sectors and two granules to a cylinder, and no PDRIVE table, or in Circle J's
  DoubleZap layout (see "Writing NEWDOS/80 1.0 with DoubleZap"). That refuses the other double-density version
  1.0 disks (third-party patches, and double-sided double density
  stores its sectors in an order that version 2 can't read, manual PDF page 189), single density on two sides
  (`SPT=20,GPL=4` by the same page; the one candidate, `peter/Super Dos [VDISK OK] [IRA334].dmk`, is really single
  sided double density with a leftover directory on side 1), and the two NEWDOS/86 utility disks named v1.0 (double
  density, with a PDRIVE table). Two extended entries on version 1.0 disks are in the form the writer uses.
  Starting from Ira's freshly formatted disk and adding his three files gives his SAVE 3 disk's GAT, HIT and
  directory exactly (see "Where a new file goes"), and killing or renaming FILE1 his KILL and RENAME disks'. The data
  sectors differ in two ways that
  don't matter to the DOS: the writer zeros the end of a file's last sector, where the DOS leaves whatever its
  buffer held, and writes zeros to the unused sectors of a file's last granule, which the DOS doesn't touch.
  Ira's data disks also have side 1 in the ID of every sector on side 0 (see "Sector IDs that name another side").
- **Another DOS's byte at 0xCB.** A NEWDOS/80 system disk needn't have 0x82 or 0x80 there. Of the NEWDOS/80
  system disks among Ira's raw reads of other people's disks (December 2026, 12,405 different images), 32 have
  another value: 0x50 (ten), 0x53 (eight), 0x20 (four), 0x55 (three), 0x81 (two), and 0x00, 0x21, 0x33, 0x34 and
  0xFF (one each). They come from 13 collections. The values read as other DOSes' version bytes (0x20 and 0x21 as
  TRSDOS 2.x's, 0x33 and 0x34 as DOSPLUS's or Super Utility+'s, 0x50 and 0x53 as LDOS's), but what wrote each isn't
  known: 21 of the disks also have the cylinder count (0x28 or 0x23) at 0xC0, which NEWDOS/80's FORMAT leaves
  0xFF, and a Model III pair named "ANDY-DOS" has 0x81. In the archive, Better Text (`betrtext.zip`) is one more,
  with 0x53. NEWDOS/80 doesn't go by the byte: it takes a disk's layout from PDRIVE, and its own files are on
  these disks with its own marks (on the version 2 ones, 357 of 426 user files have 0x20 in byte 1; the rest
  have 0, as files copied from a version 1.0 or TRSDOS disk do). So a disk is written under these rules
  whatever 0xCB says when it is a NEWDOS/80 system disk: its system files name NEWDOS/80 version 1.0 or 2, and
  one of them is in its slot (`isNewdos80SystemOnForeignFormat()`). The disk's system then says which version
  writes it (byte 1 of a new entry), and a version 1.0 one is held to version 1.0's layouts, as above. Every
  other check here still applies: 5-sector granules, the directory size in the HIT, the PDRIVE table, and the
  existence table. Of the 32, 27 become writable and five stay refused (four are damaged, and on one the
  existence table and the allocation table disagree); on each of the 27, a kill plus a new file reads back
  byte for byte with every other file unchanged. 19 of the 32 are single density, one side, two granules to a
  cylinder, where TRSDOS 2.x's, LDOS's and NEWDOS/80's GATs are laid out alike; the other 13 are double density
  with 10-sector lumps, a layout that no other DOS line but MultiDOS's "P" density has. 0xCB is left as it was. A
  disk that names no NEWDOS/80 (a data disk, or any disk written with `--dos newdos-80`) still needs the byte:
  nothing else says that its GAT is NEWDOS/80's.
- **Not written:** create and format (there's no NEWDOS/80 boot sector to write), version 1.0 disks in any other
  layout, and the other NEWDOSes. Version 3.0 is written; see "Writing NEWDOS/80 3.0".

### Writing NEWDOS/80 1.0 with DoubleZap

Circle J Software Ranch's DoubleZap added double density to NEWDOS/80 1.0. Its double-density disks (FORMAT writes
0x80 at GAT 0xCB, version 1.0's) are all in one layout, measured on the six in Ira Goldklang's archive (DoubleZap
1.10, two; 2.00; 2.10, three): cylinder 0 single density with sectors 0-9, every other track double density with 18
sectors, one side, and lumps of two 5-sector granules counted from cylinder 1, the directory in lump 17. A free
lump is 0xFC, lumps past the formatted ones 0xFF, and GAT 0xCC and 0xCD hold the lump and cylinder counts (0x3D and
0x23 for 35 cylinders, 0x46 and 0x28 for 40). No PDRIVE table.

Measured under DoubleZap 2.10 in the emulator (December 2026, booted from `NEWDOS-80 v1.0 with DoubleZap v2.10
[Set 1]`, the 2.00 disk in drive 1): KILL clears only the in-use bit and the HIT byte; COPY writes version 1.0's
entries (byte 1 zero, Apparat's blank passwords `96 42`) in the hash's directory sector. Killing a file and adding
three with our writer gives DoubleZap's directory, GAT and HIT byte for byte, now that the system-file slots are
those of the disk's version (#204). When the hash's sector is full,
DoubleZap took the first free entry of the next sector, wrapping from the last to the first (one case, X1/CMD, hash
0xDF), where we take the lowest free slot. DoubleZap read back the files we added to a disk of each version.
`isDoubleZapLayout()` lets the write gate accept this layout; the two NEWDOS/86 utility disks that also have 0x80
(double density from cylinder 0, a PDRIVE table) are still refused.

### Writing NEWDOS/80 3.0

NEWDOS/80 Version 3 (Apparat, 1982; "APPARAT, INC. VERSION 3.0 MODEL III" at boot) is written under NEWDOS/80's
rules (`TrsdosRuleSet.NEWDOS_80`). Measured on Ira's one 3.0 disk, the Model III system disk, which carries
Apparat's own notes on the changes (NDV3SPEC/PT1 and PT2), and checked under 3.0 on a Model III (December 2026):

- **What changed for disks.** PDRIVE gained SPG (sectors per granule; 5 for NEWDOS and Model I TRSDOS, 3 for
  Model III TRSDOS), and DDSA, the directory's size in sectors (10 to 33), replaced DDGA. A directory holds up to
  248 entries. KILL clears only bit 4 of an entry's byte 0, so that the new UNKILL can bring the file back.
- **The PDRIVE table.** Version 3 keeps DDSA in byte 9 of a slot, where version 2 keeps DDGA (2 to 6), and SPG in
  byte 10, which version 2 leaves zero: the system disk's slot 0 is `11 48 07 28 12 02 FE 01 11 0A 05 00 03 01 00
  04` (DDSA=10, SPG=5), its slot 4 has SPG=3, and a data disk from 3.0's FORMAT has DDSA=20. Of Ira's 639 disks of
  the NEWDOS/80 line, the only other slot with 1 to 8 in byte 10 is a damaged disk's 1, beside DDGA=6. So
  `readPdriveTable()` takes a slot as version 3's when byte 10 is 1 to 8 and byte 9 is 10 to 33, and the write gate then compares SPG and DDSA (the
  directory's granules times SPG) with the layout instead of DDGA. A directory that doesn't fill its last granule,
  or granules that aren't 5 sectors, are refused.
- **Entries** are version 2's: byte 1 `20` on user files, `E0` on system files, blank passwords on user files, a
  count that includes a partial last sector, and the 22 system files (SYS0-SYS21, with BOOT/SYS and DIR/SYS) in
  entries 0-2 of directory sectors 2-9, inside the slots NEWDOS/86 and /90 also fill. 3.0's COPY wrote
  `10 20 00 B8 00` with 12 records for a 3,000-byte file, as the writer does.
- **Under the DOS.** On the system disk, which has one granule left after the writer added two files, DIR listed
  the new file, LIST printed it and FREE's granules were ours. On a data disk from 3.0's FORMAT (40 cylinders, DDSA
  20) the writer added three files and killed and renamed one; `DIR 1,A` showed them with the right EOF and record
  counts, FREE's 135 granules were ours, and after 3.0's COPY and KILL our count (133) and `check` agreed and the
  copy was byte-identical. A name and AUTO command set with `label` were used at the next boot.

## Evidence that turned out to be reliable

For guessing a layout and directory location, strongest first:

1. **HIT hash matches.** A wrong layout or location matches roughly 1 in 256 by chance.
2. **The strict GAT check.** Every allocation byte's unused high bits must be
   set (2.3 family, NEWDOS/80) or clear (1.3), using the granules per GAT byte — that
   is, per lump, so 6 on a double-sided double-density TRSDOS-family disk, not
   the 3 per track. With that mask it passes at the true directory on all 86
   decoded disks and on none of 3,663 wrong-cylinder candidates, and it needs no
   directory entries, so it carries blank disks. Check every lump, lump 0
   included: the DOS marks cylinder 0 fully allocated, and byte 0 obeys the rule
   on all 108 disks checked (71 TRSDOS-family, 10 TRSDOS 1.3, 27 NEWDOS/80 system
   disks). Check exactly `lumpCount` bytes, which on NEWDOS/80 can be fewer or more
   than the cylinders. Caveats: a damaged GAT fails it
   (`Col 2 - 028 - No Box - Scripsit [T11-T12-T13 BAD].dmk` has one bad byte and
   44 of 51 hashes); some formatters leave the unused bits clear on 2.3-family
   disks (the two Planet Makruk disks, `willus/NEWDMIN.dmk`); and an all-0xFF
   sector passes the 2.3-family form, an all-zero sector the 1.3 form, so keep
   the printable name and date check alongside it.

   So `decodeTrsdos()` uses it as a preference, not a requirement (October
   2026): among candidates that aren't disqualified, one that passes beats one
   that doesn't, and score decides within each group. As a hard reject it lost
   9 of the 244 decoded disks; as a preference it loses none and changes six
   readings, five of them for the better, because it fixes the granules per
   lump, which hash hits can't: `41BFRED` and `49VFRED` (`GPL=8`; 10 more files
   found on the second), `Manufacturing and Inventory Control` (`GPL=8`, as its
   PDRIVE table says, every file now clean), `willus/ND80BIG.dmk` (`GPL=4`, as
   its PDRIVE table says) and `willus/rapds13.dmk` (31 clean files instead of
   24; seven of the 31 were later dropped as leftover entries, see the HIT). The sixth, `DS023.DMK`, changes reading without getting better or
   worse; neither reading decodes its CMD files. (Since the decoder tries both
   allocation sides, `DS023` reads single-sided with the directory on cylinder
   20, where DIR/SYS says it is. Four of its CMD files then start with their
   own names and dates in the header, but end mid-record at the size the
   directory gives, so the truncation is in the directory.)
3. **The boot sector's byte 2** (masked with 0x7F) names the directory cylinder
   on all 76 decoded Model I and 4 disks, and for NEWDOS/80 it's the starting lump.
   It's how the DOS itself finds the directory, and TRSDOS 2.3B kept it even
   after dropping DIR/SYS. `evaluate()` uses it to override DIR/SYS (see
   "Cylinders, sides, and allocation"), reading it when byte 1 is 0xFE.
   `compareTo()` uses it between readings with the same score that DIR/SYS doesn't tell apart. Three G-DOS
   disks (80 cylinders, two sides, `GPL=6`, `DDSL=48`) need it: their directory is at lump 48 of 6 granules
   of 5 sectors, counted from cylinder 1, which is also the start of cylinder 41, so a reading in 6-sector
   granules finds the same entries and hashes, but the wrong sectors of the files. The boot sector says 48.
   The step comes after DIR/SYS because the boot sectors of two copy-protected disks in Ira's archive name a
   second, identical directory. (Ira's measurements, issue #302; the G-DOS disks aren't in our suite.)
4. **Other GAT self-consistency:** it marks its own cylinder fully allocated (0xFF in
   the 2.3 family, 0x3F in 1.3) and the boot granule on cylinder 0; the name and
   date are printable; the master password is usually the default, "PASSWORD"
   (stored E0 42) in the 2.3 family and D3 8F under 1.3's hash (see "Password
   hashes").
5. **DIR/SYS's extent** gives the directory's size, 3 granules for a side-0-only
   directory and 6 for a whole double-sided cylinder.
6. **Deleted address marks.** 2.3-family directory sectors are all marked
   (10 of 10 single density, 18 of 18 double). JV1's mark is synthesized by
   our reader for track 17, so it is never evidence. The Model I controller
   could write 0xFA, which Model III hardware can't distinguish from 0xFB, so
   on a 2.3-family disk a missing mark means "no information".
   **TRSDOS 1.x marks the other way round:** everything the DOS writes gets
   0xF8 except the directory, which gets 0xFB. SYS0's write routine issues
   write command 0xA5 (bit 0 set, so 0xF8), and clears bit 0 only when the
   track is 17 (code at 4582H, and at 461DH `CP 11H`, commented "directory
   track?" in *Model III TRSDOS Commented*, page 27); FORMAT writes 0xFB
   everywhere. Measured on the 97 decodable 1.3-layout disks that record
   marks: the directory is all 0xFB on 86 (most of the rest are single-density
   dual-boot disks), and file sectors are all 0xF8 on 79 of the 94 with files,
   including TRSDOS 1.1's and 1.2's system files. Free sectors are mixed, being
   formatted blanks or freed files. Most exceptions are dual-boot disks, whose
   Model I side writes 0xFB; three (`trsdos-1.3-ssdd-2.dmk`, `-3`, and
   `difficult/trsdisk1.dmk`) have only 0xFB files, probably written by
   something other than TRSDOS. So on a 1.3 disk an 0xF8 means file data, not
   directory.
   NEWDOS/80 has a SYSTEM option (BN) choosing whether single-density directory
   sectors are written for Model I TRSDOS or for Model III NEWDOS/80, but not both
   (manual, page 189). TRSDOS 6 marks the whole directory cylinder with 0xF8
   and relies on it to notice a changed disk (*Programmer's Guide*, page 45).
7. **The "(c) 1980 Tandy" string:** on all sixteen directory sectors of every
   1.3 disk Tandy's TRSDOS wrote, and on 0 of 16 for everything else. Not every
   1.3-layout disk has it, though: about 40 in `ira/lk-341-set-1` have zeros
   (`Alcor C`, whose disk name is TRS80DSK 03/10/22, so written by a modern
   tool), spaces, or another notice: " A BRAND X DISK ", "(c) 1980 Pirates",
   "PROLOGICA 1982" (the Brazilian CP-500's DOS500), "DSORT! (c)85 PEB". So the
   string is sufficient but not necessary: without it, `evaluate()` takes the
   1.3 layout when it has at least one hash hit and at least twice as many hits
   as misses. The ratio keeps TRSDOS 2.7 disks out of the 1.3 layout, since their
   32-byte entries line up with a 48-byte reading once by chance (1 hit, 1 miss),
   while `Abacux X` (45 hits, 7 garbage slots) passes. (The 2.7 layout has no
   filler either, so it takes the same floor.)
8. **The conventional cylinder** (17 of 35, 20 of 40, 40 of 80).

A directory slot whose first byte has the in-use bit set but whose name isn't
printable is garbage, not a file: such slots carry sector counts in the tens of
thousands and extents pointing at cylinders up to 252 (`Abacux X`, `102A -
Foibles`, `MLTDOS4P`). Count them as misses rather than rejecting the whole
candidate: `Abacux X` has 45 good hashes and 8 garbage slots, while a wrong
candidate, such as reading file data on side 1 of `dospls34`'s directory
cylinder, still loses because it reads mostly garbage. (This note predates the
code: `evaluate()` rejected the candidate until October 2026, when following it
decoded RAPIDOS 2.0, NEWDOS-86, TRSDOS 6.2 and LOAD-80 disks in
`ira/lk-341-set-1`.) A garbage slot whose HIT byte is the hash of its raw name
bytes isn't a miss either: it means the HIT was rebuilt over leftovers (see "A
HIT can be rebuilt over leftover bytes").

**The GAT's AUTO command doesn't always end in 0x0D.** DOSPLUS 3.x ends it with
0x03 (`Micro-80 Bulletin Board System`, `VersaReceivables`, the `Electric
Pencil` disks), and `Le Script` leaves the field 0xFF. Rejecting the GAT for
those lost every candidate on those disks.

**Nor is it always printable, so it's no evidence at all.** It's what the user
typed, and that includes control characters: `1C 1F` (home, clear screen) on
`Sands of Mars` and `ST80-III`, and a line feed between two commands on `Super
Directory v2.1`. Since October 2026 `decodeGatInfo()` shows such bytes as "."
instead of rejecting the GAT. The name and date are still checked, with two
allowances: **the date may be all 0xFF** (unused filler, on `Creative Computing
Games Pack 1`), and **the name and date may hold graphics characters**
(0x80-0xBF), which NEWDOS/80 lets you type: "Tony", 0x80, "G/M" on `Green
Machine BBS`, "Data", 0x84, "isk" on two `NEWDOS-86` utility disks. Each of these
rejected a directory whose hashes all matched.

A blank 2.3-family disk usually offers at least one matching hash, but not
always two: TRSDOS 2.x's DIR/SYS hash is wrong (see the HIT, and accepting
that is what gives `m1-trsdos-blank.dmk` its second hit), MultiDOS and
UltraDOS have no BOOT/SYS entry, and TRSDOS 2.3B has neither. So require at
least one hit or, failing that, a
strict GAT pass, since a blank 2.3B data disk may offer no hashes at all. A blank
1.3 disk (`m3-trsdos-blank.dmk`) has no directory entries either, and is carried
by the Tandy string and the GAT instead. A GAT full of zeros is not an
empty disk, it's the wrong cylinder — that was the old bug on `NEWDOS90.dmk`.

## CP/M

Every CP/M has the same directory and allocation; only the disk parameter block
(DPB) differs, and it lives in the BIOS, not on the disk. So the decoder keeps a
table of known formats (`CPM_FORMATS` in `Cpm.ts`) and scores each candidate
layout by how consistent its directory is.

**Directory entries** are 32 bytes, filling the first blocks of the data area
(the blocks AL0/AL1 mark). Byte 0 is the user number, 0-15, or 0xE5 for unused.
CP/M 3 also uses 16-31 for passwords, 0x20 for the disk label, and 0x21 for date
stamps. Bytes 1-11 are the name and extension in 7-bit ASCII, padded with
spaces; the high bits of the extension are R/O, SYS (hidden from DIR), and
archived. Byte 12 (EX) holds the low 5 bits of the extent number and byte 14
(S2) the rest. Byte 15 (RC) is the number of 128-byte records in the entry's
last logical extent. Bytes 16-31 are 16 8-bit block numbers, or 8 16-bit
little-endian ones when the disk has more than 256 blocks.

**Extents**: a logical extent is 16K, and one entry holds EXM+1 of them. EXM is
the block size in K minus 1 with 8-bit pointers, or the block size in 2K minus
1 with 16-bit ones. A file's size is (extent number × 128 + RC) × 128 from its
last entry, so sizes are whole records, and text files end at the first Ctrl-Z
(0x1A). The blocks of every entry must hold exactly the records it claims:
ceil(((EX & EXM) × 128 + RC) / (block size / 128)). That rule rejects wrong
layouts reliably.

**Clipping text files**: `findCpmTextEnd()` in `Cpm.ts` clips a file at its first
Ctrl-Z only when all four hold. (1) The extension isn't a known binary one (COM,
REL, OVL, ...) and its second character isn't Q, Z, or Y (squeezed, crunched, and
LZH files). (2) There is a Ctrl-Z. (3) It's in the last record, or in the
second-to-last record with only Ctrl-Zs after it in that record: Digital Research's
`DUMP.ASM` fills a record with Ctrl-Zs, and the directory counts one more record
of stale data after it. An earlier Ctrl-Z means a damaged file (`PROBE.TXT` has a
repeated block whose good text comes after one; QuickTerm's `WHATS.NEW` starts
with junk), and those stay whole. We can't require all the bytes after the
Ctrl-Z to be Ctrl-Zs: `TRANS.HLP` has leftover text after its first. (4) At least
95% of the bytes before it are text (printable ASCII, tab, LF, FF, CR) once bit 7
is masked off. Real text files score 0.998-1.000, and WordStar's `.DOK` files
have bit 7 set on 11-17% of their bytes. Binaries such as `DUMP.COM` and Lifeboat's
`BOOT.COM` have a Ctrl-Z in their last record by chance (a random 128-byte record
contains 0x1A about 40% of the time), so the text test and the extension are what
keep them whole. `readFile()` and `getSize()` are clipped by default; `getRecordSize()`
and the sector map keep the whole records.

**Skew** usually can't be measured from the directory. On 256- or 512-byte
sectors, a sparse directory has all its entries in the first logical sector, so
any skew finds them, and it has to come from the format table. A 128-byte
sector holds only 4 entries, so a few files spread over several sectors and
show the skew (see Lifeboat).

**Montezuma Micro CP/M 2.2** (Model 4). mloewen's first 12 disks are one of each
format the system offers, and each one's `PROBE.TXT` has the DPB. All 12 follow
the same rules:

- 2K blocks, 128 directory entries (2 blocks), skew 2 on both 256- and 512-byte
  sectors (physical order 1, 3, 5, ..., 2, 4, 6, ...), sectors numbered from 1.
- System disks reserve 2 tracks (OFF = 2) and data disks none. Each side counts
  as a track: SPT is one side's sectors in records (36 for 18 × 256, 40 for
  10 × 512), and double-sided disks alternate sides track by track.
- DSM is the data area divided into 2K blocks, rounded down, minus 1. EXM is 1
  on 40-track disks and 0 on 80-track double-sided ones, whose DSM is over 255.

| File | Format | Sectors | Sides × tracks | OFF | DSM | EXM |
|---|---|---|---|---|---|---|
| FORMAT1 | Standard system | 18 × 256 | 1 × 40 | 2 | 84 | 1 |
| FORMAT2 | Standard data | 10 × 512 | 1 × 40 | 0 | 99 | 1 |
| FORMAT3 | Standard DS system | 18 × 256 | 2 × 40 | 2 | 174 | 1 |
| FORMAT4 | Standard DS data | 10 × 512 | 2 × 40 | 0 | 199 | 1 |
| FORMAT5 | 80T system | 18 × 256 | 1 × 80 | 2 | 174 | 1 |
| FORMAT6 | 80T data | 10 × 512 | 1 × 80 | 0 | 199 | 1 |
| FORMAT7 | 80T DS system | 18 × 256 | 2 × 80 | 2 | 354 | 0 |
| FORMAT8 | 80T DS data | 10 × 512 | 2 × 80 | 0 | 399 | 0 |
| FORMAT9 | Extended system | 10 × 512 | 1 × 40 | 2 | 94 | 1 |
| FORMAT10 | Extended DS system | 10 × 512 | 2 × 40 | 2 | 194 | 1 |
| FORMAT11 | Extended 80T system | 10 × 512 | 1 × 80 | 2 | 194 | 1 |
| FORMAT12 | Extended 80T DS system | 10 × 512 | 2 × 80 | 2 | 394 | 0 |

The decoder's parameters match all 12 DPBs, and the six utilities copied onto
every disk (`D`, `NULU`, `PIP`, `PROBE`, `SWEEP`, and `VDO.COM`) read
byte-identical from all 12. `PROBE.COM` takes two entries on the 80-track
double-sided formats. FORMAT5, 6, and 11 are single-sided disks in images
flagged double-sided (see "Image formats"). Ira's two DBTools disks
(`[DSDD40 Data]`) are in the Standard DS data format.

`PROBE.TXT` is damaged on the disk on 11 of the 12 (all but FORMAT1): its block
list repeats its first blocks, as in `34,35,34`, and block 34 holds the end of
the text, so the first 2K is gone. Whatever captured PROBE's output wrote it
that way; the DPB at its end survives.

mloewen's FORMAT13-16 are the formats of earlier Montezuma versions, all
18 × 256, 40 tracks, 2K blocks, and 128 entries, with the same six utilities
(byte-identical to the 12 above once read with the right layout) and the same
damaged `PROBE.TXT`. Their reserved tracks hold only a boot sector that says
there's no CP/M on the disk, so nothing on them names the version.

| File | Version | Sides | OFF | DSM | Skew |
|---|---|---|---|---|---|
| FORMAT13 | 1.26 and 1.30 | 1 | 2 | 84 | 4 |
| FORMAT14 | 1.26 and 1.30 | 2 | 2 | 174 | 4 |
| FORMAT15 | 1.32 | 2 | 2 | 174 | 2 |
| FORMAT16 | 1.42 and 1.44 | 2 | 4 | 170 | 2 |

- FORMAT15 is exactly the Standard DS system format (FORMAT3).
- FORMAT13 and 14 have the DPBs of FORMAT1 and 3, but skew 4 (physical order
  1, 5, 9, 13, 17, 3, 7, ...). PROBE doesn't print the translation table, so
  the skew was measured: only skew 4 reads the six utilities intact. With
  skew 2 the directory takes in data sectors and is rejected.
- FORMAT16 (342K) reserves 4 tracks, two cylinders. Read with one side and 2
  reserved tracks, its directory looks the same but the files are garbage,
  which is how it decoded before OFF 4 was a candidate.
- The two skews can tie: on a disk whose directory reads cleanly both ways,
  nothing in the directory tells them apart. The never-written records
  inside the files do, and if those tie too, the table's order picks skew 2.

**Side order.** Two-sided Montezuma disks alternate sides track by track, but the image doesn't say that the file
system uses both sides, or in which order. A directory in cylinder 2 of side 0 fits three layouts: one side with 2
reserved tracks, two sides with 4 (1.42 and 1.44), and two sides with 2 that fill side 0 first. All three read the same
entries, so the scores tie, and only the first track of data is the same: every longer file comes out scrambled
under the wrong one. Four disks (Ira, December 2026) read wrong that way until the tie was broken by
`countUnwrittenFileRecords()`, the all-0xE5 records inside the files:

| Disk | Layout | Unwritten records inside files, read as two sides with 4 reserved | Read right |
|---|---|---|---|
| `Montezuma ... BIOS v1.32 ... [Set 1][Disk 3]` (80 cylinders) | side 0 first | 810 | 0 |
| `Ark v0.4 ... [CPM]` (BIOS 1.42 in the system tracks) | one side | 243 | 0 |
| A raw read of someone else's disk (BIOS 2.22 in the system tracks) | one side | 85 | 0 |
| `Turbo Pascal v3.00A ... [CPM][Kaypro][Set 4]` | one side | 20 | 0 |

- On the 1.32 disk, the bytes on both sides of a sector boundary inside a file (664 places, leaving out filler) are all
  next to each other in a file on some other CP/M disk too. Read with 4 reserved tracks, 265 of 300 are. Its system
  tracks carry the DPB for it (SPT 36, DSM 354, OFF 2, 16-bit block numbers), so it's a two-sided file system, though no file reaches side 1 (the
  highest block is 126 of 355). How side 1 continues, outward or back inward, isn't known, so it isn't written.
- The other three have 40 cylinders, 8-bit block numbers, and no file past side 0. One side and side 0 first would put
  their files in the same sectors, and the decoder says one side. It tries side 0 first only on 80 cylinders.
- Side 1 of the Ark and Turbo Pascal disks is fully formatted, so that doesn't prove a two-sided file system. On a disk
  with old data there in place of the 0xE5 fill (Turbo Pascal's has it in 306 of 720 sectors), nothing in the files would break the tie, and the decoder would say
  two sides.

**Montezuma's physical layout and blank disks.** Measured on FORMAT1 to FORMAT16
(the rules that `findBlankCpmCandidates()` uses to recognize a disk with no files):

- FORMAT writes each track's sectors in plain order, 1 to N (the skew is the BIOS's,
  not the track's), and numbers them from 1 on both sides. In the DMK images one ID
  mark follows another every 342 bytes on 18 × 256 tracks and every 598 bytes on
  10 × 512 tracks (tracks 0, 1, and the last, on all 16 disks). The disks in
  double-sided images that are really single-sided (FORMAT5, 6, and 11) have no
  sectors at all on side 1.
- On a system format that hasn't been SYSGENed (FORMAT3, 5, 7, and 9 to 16), track 0 sector
  1 is a boot sector that starts with code and has "There is NO CP/M on this disk!"
  at byte 36, followed by more code, and the rest of the reserved tracks is 0xE5. The
  same bytes are on all of them, so it names no version. A SYSGENed disk (FORMAT1)
  has real boot code there and the BIOS banner further on. On a data format that
  sector is the start of the directory, so its slots' first bytes are all 0xE5 on a
  blank disk.
- A directory emptied by ERA keeps the rest of every entry, so track 0 sector 1 of a data
  disk with its files erased isn't all 0xE5: only each slot's first byte is. A test
  for "sector 1 is all 0xE5" would take an erased data disk for a system disk, so the
  rule is that every slot's first byte is 0xE5 (the sector looks like a directory), which
  a boot sector never does.
- With the files erased, 15 of the 16 disks read one way, since the leftover file data under
  the other skew's or the other reserved-track count's directory sectors isn't 0xE5.
  FORMAT16 reads three ways (2 or 4 reserved tracks, skew 2 or 4 with 2 sides),
  and a really blank disk ties the skews too, because nothing on a blank disk tells
  them apart. Without a banner these tie: the one-sided and two-sided standard system
  formats with their skew-4 versions, and the two-sided one with the 4-reserved-track
  version. A banner for a version other than 1.26 and 1.30 rules out skew 4. A banner
  for 1.42 or 1.44 rules out the standard two-sided system format.
  The collection's one-sided 1.42 and 1.44 disks read as the standard system
  format, so the banner doesn't rule that out for one side.
- **Two more tie-breakers for a disk with files** (`findCpmLayoutDoubts()`). FORMAT fills every sector with
  0xE5, so a record that a file never wrote is all 0xE5. Read with the wrong skew (or the wrong sides), a file
  takes in sectors it never wrote: on Monte's Toolkit (five images, 7 files each, no banner because the system
  tracks are FORMAT's) skew 2 finds no such record inside the files and skew 4 finds 12 to 25, and on Condor's
  Data Base Management System (two sides, 50 files) 0 against 142. The two skew-4 disks in the collection (BIOS
  1.30, and BD C Compiler with a 1.56 banner) go the other way: 0 with skew 4, 6 and 37 with skew 2. So a reading
  that finds more never-written records inside the files than the one in use isn't a doubt. A disk whose files
  really hold 0xE5 records can only lose that tie-breaker, never win it wrongly, since the reading in use is kept.
  The second: the system tracks hold the drive configuration (below), and with it each drive's DPB. A BIOS 2.32
  system disk configured for 40 two-sided cylinders carries SPT 36, BSH 4, EXM 1, DSM 174, DRM 127, AL0 C0,
  CKS 32, OFF 2 and no DSM 354 DPB; an 80-cylinder one carries DSM 354 (EXM 0). So a reading with the same
  reserved tracks whose DPB isn't on them, when the one in use's DPB is, isn't a doubt either. Janus-ADA v1.5.0
  Disk 1 (one 156-byte file, which reads the same at 40 and 80 cylinders) is settled that way. A data format
  has no system tracks, so a data disk whose files all fit in their first block (DBTools Disk 2 of 6: two
  files of 1,920 and 54 bytes) still ties 40 and 80 cylinders.
- The numbering from 1 doesn't tell Montezuma's disks from TRSDOS's: Model III
  TRSDOS also numbers from 1, and a blank one has a blank directory under a
  Montezuma system layout too. What separates them is the boot sector, so a system
  format counts as blank Montezuma only with its "There is NO CP/M" boot sector or
  a banner. (Data formats have no such evidence, so a blank 10 × 512 disk from
  another system with the same geometry reads as a blank "Standard data" disk when
  nothing else recognizes it.)

**Making Montezuma disks** (`makeCpmDisk()`, "create cpm" and "format cpm"). What a created
disk holds, from the same disks and a BIOS 2.32 system disk:

- The boot sector that FORMAT leaves on a system format is **256 bytes on the 18 × 256 formats and
  512 bytes on the 10 × 512 ones**, and the 512-byte one starts with the 256-byte one (the
  message is at byte 36 in both). All the unSYSGENed system formats of each size have the same bytes,
  whatever their sides and cylinders. A format of one size uses only its own size's sector, so the table
  of templates holds both.
- The system tracks of the BIOS 2.32 disk (22 files, one side, 40 cylinders, 18 × 256) are
  reserved tracks 0 and 1, which are cylinders 0 and 1 on one side. On a two-sided disk Montezuma's BIOS looks
  for reserved track 1 on cylinder 0 side 1 (reserved track t is on cylinder t >> 1, side t & 1), and on
  cylinder 1 side 0 on a one-sided one.
- **The system tracks hold the drive configuration.** Montezuma's BIOS takes each drive's sides and
  tracks, and each logical drive's format, from the configuration stored in its system tracks (set by
  Montezuma's CONFIG program), not from the disk. The 2.32 disk's system is configured for a 40-track
  one-sided drive 0, so on a two-sided or 80-track disk it reads and writes with the one-sided 40-track
  layout, in the wrong places and with the wrong capacity. So each of the four 18 × 256 BIOS 2.x layouts
  needs its own system tracks, and a system can only be copied to a disk of the same layout.
- **The boot sector (track 0 sector 1) has a two-sided flag**: offset 0xCE (0 one-sided, 1 two-sided) in the
  boot sector of 2.32 and some 2.2x versions, and offset 0xCF in older 2.2x boot sectors. Without it a
  two-sided disk doesn't boot. CONFIG sets it when it saves a two-sided drive 0.
- **The startup command.** The CCP command buffer's length byte (track 0 sector 3, offset 7) is the length of
  the command that CP/M runs at boot. The 2.32 disk's is 4 (`MDIR`), and a blank disk has no MDIR.COM, so it
  prints "MDIR?". Zero turns it off.
- **The shipped system tracks** were made by running Montezuma's own CONFIG (version 3.10) in an emulator, once
  per layout: drive 0 (and logical drives A: and C:) configured for the layout's sides and tracks, the startup
  command turned off, and the system saved. Each result was booted: STAT reports 170K (`mm-system`), 350K
  (`mm-ds-system`), 350K (`mm-80-system`), and 710K (`mm-80-ds-system`), and files that PIP wrote read back
  byte-identical with our reader, and the other way round. Only the reserved tracks of those disks are used
  (`templates/montezuma-cpm-2.32-system-tracks.json`; see the templates README). The unchanged 2.32 disk is
  still what `create cpm --system` copies, with its MDIR startup.
- Only the 18 × 256 formats of BIOS 2.x have system tracks of that shape. The extended (10 × 512)
  and the version 1.x formats get FORMAT's boot sector and `E5` in the rest of the reserved tracks, so
  that they read as a Montezuma system format with an empty directory (see the rules above). A created
  system format with a banner reads as exactly its layout. One with only the boot sector reads as the
  layouts that tie (the skew-4 ones, and the 4-reserved-track one), and reads as the first of them.

**Montezuma "Super Data"** (220K). Ira's three `CP-M Public Domain Disk C354`,
`C900` and `C901` disks (`ira/lk-410-to-do`, labeled "40T SS DD 220K M M Super
Data") are in a format not among the 12 above, worked out from the disks with
no DPB:

- Every track has five 1024-byte sectors (1-5) and one 512-byte sector (6), 44
  records, since six 1K sectors don't fit on a 5¼" double-density track
  (`CpmFormat.lastSectorSize`).
- No reserved tracks, 2K blocks, 128 entries, 8-bit pointers, EXM 1: 40 tracks
  of 5.5K make 110 blocks, the 220K of the label.
- Skew 2 over all six sectors, which puts the short one last: physical order 1,
  3, 5, 2, 4, 6. Measured from the files: every text file reads cleanly but one
  (below), and three squeezed files (`MEX.DQC`, `MEX.HQP`, `MXO-RS20.AQM`)
  unsqueeze with good checksums. `MDM740.AQM` unsqueezes to clean text from
  start to `END`, but its checksum is off by 0x72.
- Blocks aren't aligned to sectors: track 0's records 32-43 begin block 2, and
  block 3 starts halfway through track 1's first sector, so the BIOS addresses
  records, not sectors (see "Records, not sectors" below).
- `M7LIB.DOC` on C354 is damaged on the disk: its text stops mid-word at the end
  of its first block, and its last three records (sector 6 of track 22) hold the
  start of some other program. No sector on the disk continues the text, so
  it's not the layout.

**Memory Merchant's Shuffleboard CP/M 2.2** (Model III), measured on 70 disks that Ira read for other people
(December 2026, issue #261; not in the suite) and `Turbo Pascal System v2.00A ... [No Preset Terminal]` in
`ira/lk-410-to-do`. The system disks say `Shuffleboard`, `Model III 64K CP/M Vers 2.2 Rev 4.4` (or `4.5`), and
`1982,1983 Memory Merchant, Inc.` on side 1 of cylinder 0 (two sides) or on cylinder 1 (one side).

- 10 sectors of 512 bytes numbered from 1, interleaved physically, so no skew. 2 reserved tracks, 2K blocks, 40
  cylinders, and the sides alternate track by track.
- The boot sector holds the disk's parameter block at 0x184, on data disks (whose boot sector says `Not a SYSTEM
  Disk`) as well as system disks. All 71 have one of these two:

      one side    28 00 04 0F 01 5E 00 7F 00 C0 00 20 00 02 00   DSM 94,  DRM 127, 2 directory blocks
      two sides   28 00 04 0F 01 C2 00 BF 00 E0 00 30 00 02 00   DSM 194, DRM 191, 3 directory blocks

- Montezuma's extended layout has the same sectors, reserved tracks, and block size, but skew 2, and on two sides 128
  entries. Its first directory sector is the same one, so a directory of up to 16 entries reads the same either way,
  and a bigger one often scores the same too, while every file over 512 bytes comes out scrambled. So the format is
  tried only when its own parameter block is at 0x184 (`CpmFormat.bootSectorDpbOffset`), and then it wins over every
  other reading (`Cpm.isProven()`) and leaves no doubt about the layout. That also reads the image of side 0 alone of a
  two-sided disk (3 of the 70), whose directory runs onto side 1. Such an image isn't written.
- The Turbo Pascal disk is one-sided, with its data tracks in the order 1, 8, 5, 2, 9, 6, 3, 10, 7, 4. Its image has
  only 35 cylinders, but its block is the 40-cylinder one, so 13 of its 95 blocks aren't in the image, and the writer
  doesn't use them. With skew 1 all 19 files read and the text files are clean; with skew 2, 14 entries are bad.

**10 × 512 with no skew, vendor unknown**: Memory Merchant's one-sided layout, on disks whose boot sector doesn't have
the parameter block. Two that Ira has are Microbee disks, so the table's entry ("Unknown vendor") names nobody. It comes
after Montezuma's so it wins only when skew 2 fails.

`Hi-Tech Z-80 CP-M C Compiler V3.09 [Disk 0]` (`ira/lk-410-to-do`) is a
Montezuma 18 × 256 system disk whose 24 directory entries all have user byte
0xE5: every file was erased, so there's nothing to extract, and it stays
undecoded like a blank disk.

**Lifeboat CP/M 1.4** (Model I; telanoc's README adds "Small Systems
Software"). telanoc's system disk (`m1_cpm14_ss_sd_35.hfe`) is single-sided,
35 cylinders, all single density. Its 3 system tracks have 10 sectors of 256 bytes, numbered 0-9; the
rest have 18 sectors of 128 bytes, numbered 1-18. No DPB was available, so the
layout was worked out from the disk:

- 1K blocks and 64 directory entries (2 blocks), 3 reserved tracks, so 72
  blocks and 8-bit pointers. STAT.COM's 24 records take 3 blocks, which fixes
  the block size.
- Skew 4, wrapping to the next free sector as cpmtools does: physical order 1,
  5, 9, 13, 17, 3, 7, 11, 15, 2, 6, 10, 14, 18, 4, 8, 12, 16. The directory's
  four used sectors are physical 1, 5, 9, and 13, and STAT's first block
  (logical sector 16, its `JP` and the Digital Research copyright) is physical
  12.
- All 13 files read, matching `DIR` in trs80gp (`cpm_dir.gif`) in order. Most
  `.COM` files start with a jump to 43xxH-46xxH, which fits a TPA at 4200H (a
  guess: the Model I has ROM at 0, so CP/M can't load programs at 100H).

The blank data disk (`_data`) has an empty directory, so it stays undecoded
like any blank CP/M disk.

Two Lifeboat-layout disks are truncated images (see "Truncated images" below):

- `C Compiler (1983)(Software Toolworks)[CP-M]` (`ira/lk-410-to-do`) has all
  tracks 18 × 128, so it's a data disk (skew 4 reads `CLIBIO.C` cleanly). The
  DMK header says 43 tracks, but the file holds only 27, and four of the eight
  entries point at blocks past the end. Read as 40 tracks, `C.COM` is intact and
  the other files report their missing sectors.
- `ira/bad-disks/Omikron CP-M v2.2 ... [48K Memory][Set 1]` has 35 cylinders,
  but `SHOW.COM` and `H14DVR.COM` use blocks 72 and 73, past block 71, the last
  of a 35-track disk. A 35-track BIOS never allocates them, so the disk was
  written on 40 tracks, and the image stops at 35.

**LNW Research CP/M 2.2** (LNW80, R. M. Stiles's BIOS, "LNW-II ver 2.80" and
3.00; October 2026, from Ira's four disks, and December 2026, from 12 more that he read for other people):

- **DPBs.** The BIOS on every system disk carries its own: one side, SPT 36, BSH 4, EXM 1, DSM 82, DRM 63, AL0 80, OFF 3;
  two sides, SPT 72, DSM 170, DRM 63, OFF 2; and two sides of 80 cylinders, SPT 72, EXM 0, DSM 350, DRM 127, AL0 C0, OFF 2.
  On two sides the BIOS counts both as one track, so its 2 reserved tracks are our 4. The skew is still within a side, and
  the sides alternate. The 80-cylinder disks (three, with "Bios 3.1, by RM Stiles" and "for boosted LNW80 only" on
  the system tracks) are the only ones with 128 entries (`CpmFormat.wideDirEntryCount`).
- Until December 2026 two of the 80-cylinder disks read as Montezuma's with 16 bad entries, and their files were
  scrambled.
- Cylinder 0 is single density, 10 sectors of 256 bytes numbered 0-9. The rest
  is double density, 18 sectors of 256 bytes numbered 1-18, single-sided.
- 3 reserved tracks: the directory is cylinder 3, sectors 1, 6, 11, ... (skew 5).
- 2K blocks, 8-bit block pointers, and 64 directory entries (block 0). MOVCPM's
  76 records fill blocks 1-5, and `DUMP.ASM` reads as clean text across blocks.
- The sign-on is "CP/M ver 2.2", "Copyright (c), 1979 Digital Research",
  "LNW-II ver 2.80", "by R.M. Stiles"; the 3.0 disks say "ver 3.00". The 3.0
  disks boot to garbage in our emulator, which doesn't emulate the LNW80.

**Montezuma's 1.42 formats.** BIOS 1.42's CONFIGURE program (`CONFIG.COM`) sets each drive's cylinders, sides, and sector
size, and holds a table of 32 DPBs with their sector orders: 35, 40, 77, or 80 cylinders, one or two sides, and 1024-,
512-, 256-, or 128-byte sectors. All reserve 2 tracks a side (3 with 128-byte sectors). The 256- and 512-byte ones
have skew 2, as in the table above, and the 1024-byte ones have 5 sectors a track in the order 1, 4, 2, 5, 3 (skew 3),
2K blocks, and 128 entries: DSM 94, 189, 194, and 389 for 40 cylinders, 40 two-sided, 80, and 80 two-sided. Three 80-cylinder
two-sided disks (Ira, December 2026) are in the last one. The 128-byte formats and the other cylinder counts aren't in
`CPM_FORMATS`, since we have no disks of them.

**Other makers' disks.** TRS-80 CP/Ms could use other computers' disks, and people did. Montezuma's INTERCHG
program has the DPBs and sector orders of 26 makes in its code, and BIOS 2.32 comes with a text list of 107
(`DISK.FDF`): a name, the DPB's fields with the reserved tracks, then sectors a track, the sector size code, cylinders
and flags, and the sector order. LNW's `LNW.COM` and Memory Merchant's `OSBS.COM` and `OSBD.COM` have some of them too.
These are in `CPM_FORMATS` because Ira has disks of them (December 2026):

| Format | Sectors | Sides | Reserved | Blocks | Entries | Order | Disks |
|---|---|---|---|---|---|---|---|
| Osborne 1, single density | FM 10 × 256 | 1 | 3 | 2K | 64 | skew 2 | 6 |
| Osborne 1 and Executive, double density | MFM 5 × 1024 | 1 | 3 | 1K | 64 | plain | 4 |
| Xerox 820-1 | FM 18 × 128 | 1 | 3 | 1K | 32 | skew 5 | 1 |
| Zenith H89, single density | FM 10 × 256 | 1 | 3 | 1K | 64 | plain | 1 |
| Zenith H89 and H90, double density | MFM 16 × 256 | 1 | 2 | 1K | 128 | plain | 2 |
| TeleVideo 802 | MFM 18 × 256 | 2 | 4 | 2K | 64 | plain | 1 |

- **TeleVideo's EXM is 0** where 2K blocks and 8-bit block numbers would give 1, so an entry holds 16K in 8 blocks and
  the other 8 bytes of its list stay 0 (`CpmFormat.extentMask`). DBASEOVR.COM's 314 records take three entries.
- Three Osborne single-density disks read as Montezuma's before, whose entry allows 10 sectors and 256 bytes each but
  not together on any real disk. Its directory is a track earlier, so the entries looked right and the files weren't.
- Three of the Osborne disks have a system, with "Osborne Computer System" and "60K CP/M 2.2A" in the
  system tracks.
- `DISK.FDF`'s DSM for the Xerox (81) and the single-density Zenith (93) isn't what fits on 40 cylinders (82 and 91), so
  those two aren't presets.
- One more is a TRS-80's own: "47k CP/M version 2.2 - DD (CBIOS by Chuck Sites)", one side of 18 × 256 numbered from
  0, plain order, 3 reserved tracks, 2K blocks and 64 entries. Its DPB's DSM, 89, counts the reserved tracks as data, so
  it isn't a preset either.

How the orders were checked: in the right layout the bytes on both sides of a sector boundary inside a file are next to
each other in a file on some other CP/M disk (MBASIC, dBASE II, WordStar, the CP/M utilities) far more often
than in any other skew. On the disks with no such files, the text files read cleanly across boundaries.

**Holmes Engineering CP/M 2.2** (Model I with Holmes's VID-80 80-column board).
mloewen's `Holmes-Engineering-VID80/holmes-cpm.dmk` is single-sided, 40 tracks,
double density throughout, with 10 sectors of 512 bytes numbered 0-9. The
`PROBE.TXT` next to it gives the DPB:

- SPT 40 (one track of 128-byte records), 1K blocks (BSH 3), EXM 0, DSM 194
  (39 data tracks), 64 directory entries, and OFF 1.
- AL0 is F0, reserving 4 blocks, though 64 entries fill only 2. The system
  doesn't fit on track 0, so it spills into blocks 2 and 3 (track 1, sectors
  4-7: the end of the BDOS and the BIOS jump table), and AL0 keeps files out of them.
  No entry points at them, so the decoder needn't know.
- No skew: the directory is track 1, sectors 0-3, and DDT.COM's first block
  (block 4) is sectors 8 and 9. PROBE says there's a translation table, but
  the files read intact without one. Eleven binaries (ASM, D, DDT, DUMP, ED,
  LOAD, NULU, PIP, STAT, SWEEP, and XSUB) are byte-identical to the Montezuma
  disks' copies, including files that cross tracks. SUBMIT differs by a 2-byte
  patch, and SYSGEN is the machine's own.
- Track 0, sector 0 is blank (E5). Sector 1 is the boot loader, with the banner
  "HOLMES VID-80(tm) 62k CP/M vers 2.2", and the CCP and BDOS follow.
- `DUMP.ASM`'s last record is padded with zeros, not Ctrl-Z, so it keeps its
  whole records (4,224 bytes, of which the text is 4,164).

**Digital Research CP/M Plus** (Model 4, sold by Radio Shack as 26-2216;
labeled "v1.00.00" or "v3.0"). 41 disks in `ira/bad-disks`, all single-sided,
40 tracks (five images claim two sides but have nothing on side 1). Measured
from the disks, not from a DPB:

- Track 0 is double density, 18 sectors of 256 bytes numbered from 1: the
  boot track. Every other track has 8 sectors of 512 bytes, also numbered
  from 1. One reserved track, so the directory starts at track 1, sector 1.
- 1K blocks (SID.COM's entry has 0x40 records in blocks 2-9), one byte per
  block number, 156 blocks, and 64 directory entries (blocks 0 and 1).
- No skew: text files (CPM3.LIB, Z80.LIB, PORTS.LIB) read cleanly across every
  sector and block boundary.
- Digital Research serialized each copy. The same utility (PIP, DIR, SET, and
  ten others) on different disks differs only in 2-4 bytes at 0x7C-0x7F, and
  CPM3.SYS (16,128 bytes unbanked, 23,552 banked) in the same way at
  0x113-0x116, which also confirms the layout: any misplaced sector would
  differ in whole blocks.

**CP/M 3 labels and date stamps.** None of the Radio Shack disks has a CP/M 3
entry: they come from what a user does under CP/M Plus. Measured on disks made
under Radio Shack CP/M Plus 01.00.00 (banked BIOS) in our emulator, from a copy of
Disk 4 of 5, by INITDIR, SET, PIP, ERA and REN, and checked with DIR [FULL] and
SHOW [LABEL]:

- INITDIR rewrites the directory so that the last slot of every group of four
  (3, 7, ..., 63) is a date stamp entry: user 0x21, then three 10-byte fields,
  one for each of the group's other three slots, and a zero byte. A field is a
  create or access stamp (bytes 0-3), an update stamp (4-7), the file's password
  mode (8) and a zero. The files move to the other slots.
- `SET [NAME=TESTDISK]` makes the label, user 0x20, in the lowest free slot: the
  name in bytes 1-11, flags in byte 12 (0x80 passwords on, 0x40 access stamps,
  0x20 update stamps, 0x10 create stamps, 0x01 a label exists), the label's
  password key in 13, its password in 16-23, and when the label was made (24-27)
  and last changed (28-31). The flags turn stamping on (`SET [CREATE=ON,UPDATE=ON]`);
  INITDIR alone makes no label.
- A stamp is a day number in two bytes (1 January 1978 is day 1, so 30 June 1983
  is 0x07D7), then the hour and the minute in BCD.
- A file's stamps are in the field of its first directory entry (extent 0).
  DIR [FULL] shows them as Update and Create, or Update and Access.
- `dir` shows the update stamp, or else the create stamp, as the file's date, and
  `info --verbose` shows the label. The last access isn't the file's date. Files
  that the stamps don't cover have no date. Stamps are read only on a disk with a
  label: CP/M 3 stamps nothing without one, and another system uses the same
  entries differently. A Montezuma CP/M 2.30 disk of Z-System files
  (`rsds2233.dsk` in Matthew Reed's test set) has 0x21 entries in the same slots
  whose fields hold two-byte day numbers at other offsets (0x13D0 is November
  1991), and no label; read as CP/M 3's they would give dates such as 2114.
- Creating a file (PIP) writes the date stamp field of every new entry: the
  first entry (extent 0) gets the create (or access) and update stamps that the
  label turns on, and the others, and a first entry when stamping is off, get
  zeros, which clears what an erased file left there. A password entry made by
  SET doesn't touch its slot's field.
- ERA sets the user byte to 0xE5 as CP/M 2.2 does, erases the file's password
  entry, and clears the password mode in its field; the stamps stay. REN renames
  the password entry too. Opening a file with access stamps on writes its access
  stamp.
- A password entry: user 16 plus the file's user, the file's name, the mode in
  byte 12 (0x80 read, 0x40 write, 0x20 delete), in 13 the low byte of the sum of
  the eight space-padded password bytes, and in 16-23 the password XORed with
  that byte and reversed. Users 16 to 31 are passwords only on a disk with a
  label: elsewhere they can be another system's files.

The writer does the same (`CpmWriter`): new entries take the lowest free slots,
which INITDIR's entries never are, a new file's first entry gets the stamps that
the label turns on when the file has a date (`--date`, or the date of a file
copied from another disk) and zeros otherwise, and `kill` and `rename` treat the
password entry and the field as ERA and REN do. Replacing a file (`add
--overwrite`) keeps its password entry, and puts the entry's mode back in the new
first entry's field, as SET does; what CP/M does when PIP overwrites a protected
file hasn't been measured. It never makes or changes a
label, a password entry, or a stamp on a file it doesn't create. A directory
whose CP/M 3 entries aren't as CP/M 3 makes them (a date stamp entry outside the
last slot of a group of four, two labels, or users 16 to 31 or stamps without a
label) is refused. Checked under Radio Shack CP/M Plus 01.00.00 (banked BIOS, 128 KB) in our
emulator, on a disk with a label (passwords, create and update stamps on),
INITDIR's entries and a password-protected file: the tool removed that file and
another, renamed one, added ten (one of 40,000 bytes, four with `--date`); DIR
[FULL] showed the dates, SHOW gave the same free space, and PIP [V] copied
every file to another disk byte for byte. CP/M's own ERA, REN and PIP on that
disk, and then the tool's rename of a delete-protected file, an overwrite and an
add, gave the same; ERA then refused the renamed file without its password.

**Model II CP/M** (8" disks). Measured on the 30 CP/M images in Pete's Model II
archive (see "IMD"). Every vendor reserves two tracks (cylinder 0, FM 26 × 128,
and cylinder 1) and puts the directory at the start of cylinder 2. Three
layouts cover all but one disk:

- **Standard 8" single density** (IBM 3740): FM, 26 × 128 on every track, skew
  6, 1K blocks, 64 entries. The WordStar disk, the Corvus utility disks, the
  Pickles & Trout ACP disk and TriSoft's CP/M-68K distribution disks.
- **Lifeboat and Aton** ("extended density"): 8 sectors of 1024 bytes (Lifeboat
  manual, PDF page 18), 2K blocks, 128 entries, skew 3, as in cpmtools' `trs5`
  (Lifeboat) and `trse` (Aton) disk definitions. STAT.COM reads byte-identical
  from Aton 2.23I, Aton 2.25B and Lifeboat 2.25, and every text file on them is
  clean. The two vendors share the layout, so a disk's name says both.
- **Pickles & Trout and Digital Research's CP/M Plus**: 16 sectors of 512 bytes,
  2K blocks, 128 entries, no skew (the sectors are interleaved physically). The
  P&T manual gives 128 entries for single-sided double density and 192 for
  double-sided (PDF page 10), and the two reserved tracks (page 64); the CP/M
  Plus manual says its 512-byte format is P&T's (page 9). PIP.COM and STAT.COM
  are byte-identical on P&T 2.2mH and TriSoft's boot disk.

The double-sided formats' 192 entries are in the table (`doubleSidedDirEntryCount`
on the Lifeboat or Aton and the Pickles & Trout entries, used when the file
system has two sides): the P&T manual says so (PDF page 10), and Aton 2.25B's
`STAT DSK:` on a double-sided disk reports 192 entries, 1216K, and 2 reserved
tracks (608 blocks of 2K, DSM 607). The one double-sided disk we have uses only
38 entries, so reading with 128 never lost a file there, but a fuller disk
would have. CP/M Plus's 1024-byte format reserves four tracks (page 9) and isn't in the
table either, since no disk uses it. FMG CP/M 2.21 (26 × 256, interleave 1,
10, 19) doesn't decode.

**CP/M presets** (`CPM_VERIFIED_LAYOUTS`, the names that `--cpm-format` takes). A
layout is a preset, and so writable, only if its disk parameter block (DPB) was
verified on the real system, since a CP/M disk doesn't record its layout. Each preset
names the `CPM_FORMATS` entry that reads it, and its block size, directory size, and
DSM are checked against the decoder. Besides Montezuma's 15 above, these were added,
with the evidence for each:

- `mm-superdata` (Montezuma, 220K): a Montezuma BIOS 2.32 system disk carries this
  DPB (SPT 44, DSM 109, no reserved tracks). The double-sided Super Data format
  (DSM 219) is left out, because its side order hasn't been checked.
- `lb-system` (Lifeboat CP/M 1.4, Model I): CP/M 1.4 has no DPB on the disk, so the
  layout was measured from the disks (see "Lifeboat CP/M 1.4"), and Omikron's 1980
  BIOS for the same Model I disks carries the same DPB (SPT 18, BSH 3, DSM 71,
  DRM 63, OFF 3). Lifeboat's BIOS uses 35 cylinders even when the image has 40: files
  on 40-cylinder images stay within blocks 2-71. So the preset has 35 cylinders, and
  the Lifeboat format has `biosCylinderCount: 35`: an image with more cylinders is
  also read at 35, and that reading wins when it scores as well (every entry's blocks
  are below 72), so a 40-track image of a Lifeboat disk gets the preset and is
  written within the 35 cylinders. A disk with a file past block 71 keeps the image's
  size and stays read-only, since no DPB with more blocks has been checked. A
  truncated image (fewer than 35 cylinders) keeps its own size too, since its
  missing cylinders can't be written. On Ira's
  archive (December 2026) that opens 8 images: 40- and 43-cylinder Omikron and
  Lifeboat 1.4/1.41 disks and TPM 2.1, none with data in a file past cylinder 34; 3
  Omikron disks (NewTerm Set 1, WordStar 3.0 Working Copies 4 and 5) have files past
  it and stay read-only.
- `holmes-system` (Holmes Engineering CP/M 2.2): PROBE's DPB (see "Holmes Engineering
  CP/M 2.2"), which a Montezuma 2.32 system also carries (SPT 40, BSH 3, DSM 194,
  DRM 63, AL0 F0, OFF 1). Its AL0 reserves 4 blocks, so blocks 2 and 3 must never be
  allocated, which `Cpm.firstDataBlock` (the format's `reservedBlockCount`) does.
- `cpm3-system` (Radio Shack CP/M Plus, Model 4): the CP/M Plus loader on its
  system tracks carries the DPB (SPT 32, BSH 3, EXM 0, DSM 155, DRM 63, AL0 C0,
  OFF 1).
- `sb-system` and `sb-ds-system` (Memory Merchant's Shuffleboard CP/M 2.2, Model III): the DPB in the boot
  sector of every disk (see "Memory Merchant's Shuffleboard CP/M 2.2").
- The four `mm-1k-` ones (Montezuma): the table in BIOS 1.42's `CONFIG.COM` (see "Montezuma's 1.42 formats"). A disk
  was only available for `mm-1k-80-ds-system`. The table's 80-cylinder two-sided 18 × 256 format (DSM 350, OFF 4) isn't a
  preset: we have no disk of it, and a blank `mm-80-ds-system` disk would read as either.
- `lnw-system`, `lnw-ds-system`, and `lnw-80-ds-system` (LNW80): the DPB in the BIOS of disks in each layout (see "LNW
  Research CP/M 2.2").
- `osb-system`, `osb-dd-system`, `tv-ds-system`, and `zenith-dd-system`: Montezuma's list, and for the Osborne's
  single density and the Zenith also the DPB on the disks themselves (see "Other makers' disks").
- `lb-m2-system` (Lifeboat and Aton CP/M 2.2, Model II): Lifeboat 2.24A's `STAT DSK:`
  reports 600K, 128 entries, and 2 reserved tracks.
- `lb-m2-ds-system` (the same, double-sided): Aton 2.25B's `STAT DSK:` reports 1216K,
  192 entries, and 2 reserved tracks. Sides alternate track by track, as cpmtools'
  `trsf` definition says and the decoder assumes.

Four of them were checked in trs80gp, by booting the system with a disk that
trs80-tool had added a 3,421-byte text file to: Lifeboat 1.41 (`lb-system`, Model I),
Radio Shack CP/M Plus 1.00 (`cpm3-system`, Model 4), Lifeboat 2.24A (`lb-m2-system`),
and Aton 2.25B (`lb-m2-ds-system`, Model II). Each typed the file correctly, and
the copy that its PIP made read back byte for byte, so blocks and directory entries
mean the same to both sides. trs80gp doesn't emulate the Holmes board, and Super
Data would need a Montezuma system configured for it, so those two rest on their DPBs.
Super Data can't be created either: we haven't measured how FORMAT lays out its tracks.

Only Montezuma's presets can be created (`create cpm`, `format cpm`) and have their
blank disks recognized: a blank directory says nothing about the layout, and the
recognition rests on Montezuma's boot sector and banners.

**Records, not sectors.** The BIOS hands the BDOS 128-byte records, and
blocks are counted in records, so `Cpm` maps each record of a data track to a
sector and an offset in it (in skew order), rather than assuming that blocks
start on sectors. The sector map (`getFileSectorPositions()`) lists each sector
a file uses once, in order of first use: a sector can hold parts of two files on
Super Data disks, and a damaged block list can repeat blocks (`PROBE.TXT` on
mloewen's disks).

**Truncated images.** The image's cylinder count can be less than the disk's,
when the imager stopped early, and then the directory points at blocks past
the end. So each layout is also tried as a 35-, 40-, and 80-cylinder disk
(whichever are bigger than the image), with the sectors past the end reported
missing. When readings tie on score and missing sectors, the image's own size
wins.

**Formats are matched by sectors per track as well as sector size**
(`CpmFormat.sectorsPerTrack`). Montezuma's entry has 512-byte sectors and skew
2. On a P&T disk its directory reads the same as with no skew, since all the
entries are found either way, so the tie would go to Montezuma, the earlier
entry, and every file would come out scrambled. The track lengths keep each
format to its own disks.

**Lobo Systems (MAX-80).** Lobo's CP/M Plus BIOS source is on the set's disk 5
(`XFDC.MAC`, 12/23/83), and its DPBs give the layouts. The two we have disks of
are single-sided 5¼" 40-track: "DDSS 40" (`36,0,3,07,0,165,0,063,0,0C0H,0,16,0,3,0,1,1`),
18 sectors of 256 bytes, on Lobo's CP/M 2.2 system disk ("60K CP/M VERS 2.20",
"(c) LOBO SYSTEMS - [10-January-1983]"), and "40T SS512" (`40,0,3,07,0,184,0,063,0,0C0H,0,16,0,3,0,2,3`),
10 sectors of 512 bytes, on the six CP/M Plus disks. Both have three system
tracks, 1K blocks and 64 entries. Sectors are numbered from 0, and the DPHs have
no translation table, so there's no skew (also measured from the text files,
`CHARSET.ASM` and the BIOS sources). The BIOS divides the track by two for the
cylinder on double-sided drives, so two sides alternate track by track; those
layouts ("DDDS 40", "40T DS512" and the 80-track ones) have 2K blocks and 128
entries, and aren't in `CPM_FORMATS`, since we have no disks of them.

**Genie III (Lowe Electronics).** Measured from one 80-cylinder double-sided
disk: cylinder 0 has a single-density side 0 and nine 512-byte sectors on side 1,
and the rest have 18 sectors of 256 bytes, numbered 0-17 on side 0 and 18-35 on
side 1 (`CpmFormat.sideOneFirstSectorNumber`). Three system cylinders (six
tracks), the sides alternating, no skew, 4K blocks (`PIP.COM`, 58 records, has
two) and 128 entries. All 58 files read whole, the dBASE II `.CMD` and `.TXT`
files line by line, and the highest block in the directory is 172, the last of
173.

**HBN Computeur's CP/M 3 for the Genie ("Le Guepard")**. Only its single-sided
layout is in `CPM_FORMATS` ("Le Guepard").
Measured from the directories of twelve one-sided 80-cylinder DMK images (Ira,
December 2026); we have no DPB. All have a single-density track 0, then 18
sectors of 256 bytes numbered from 0, five system tracks, and no skew. The
block size and directory size split them in two, each confirmed by every
entry's block count against its extent and record count:

- **2K blocks and 64 entries** (the directory is block 0, and `CCP.COM` starts
  at block 1): six disks of CP/M programs (BASCOM, dBASE II, KBASIC,
  SuperCalc2, WordStar 3.00). One side holds 168 blocks, and the highest used
  is 135, so these are whole single-sided disks. Text files (`DEMO.BAS`, a
  WordStar word list) read cleanly across tracks. Probably the layout that
  `GUEP80SF.COM` ("simple face") sets up.
- **4K blocks and 128 entries**: HBN's CP/M 3.0 system disk, COBOL80/FORTRAN80,
  MBASIC, and three Multiplan disks. One side holds 84 blocks, and four of
  the six point past it (HBN's to 104, COBOL's to 90, and two
  Multiplans' to 98), so these images are side 0 of two-sided disks
  (`GUEP80DF.COM`, "double face"). Files below block 84 read cleanly from side
  0 alone, across tracks (Multiplan's `MPKEY.DOC` at block 64), so side 0 is
  filled first, not alternating track by track with side 1. How side 1
  continues (its numbering, and whether it runs outward or back inward) needs
  a complete two-sided image.

One Multiplan disk has three entries (`MP.HLP`, `MP.COD`, `INSTALL.LD`) whose
extent number is 0 although they hold more blocks than one 16K logical extent;
another copy of the same disk has them with extent numbers that match.

### Directory entries that CP/M makes and keeps

Three shapes of entry don't follow the rule that an entry's blocks hold exactly its records, or that a name
starts with a letter, yet CP/M made them and handles them as files. On 24 disks of the archive (Ira, December
2026) they were the only thing called damage:

- **A blank name**, extension `PRN`, `HEX`, `COM` or `AIN`, extent 0, no records, no blocks. The extensions
  are those of the output of ASM, LOAD and ALGOL-M, so most likely they were run without a file name and made
  their output file from the blank name in the default FCB. On 22 disks, among them 10 of the 11 CP/M Plus
  Disk 1 images. CP/M Plus's DIR lists `        PRN`; its CCP answers `ERA .PRN` with `.PRN?`, but
  `ERA ????????.PRN` erases it.
- **`$$$.SUB` with a record count lower than its blocks need.** The CCP runs the last record and lowers the
  record count each time, and nothing frees the blocks it no longer reaches. Montezuma CP/M (BIOS 2.32) found one
  with record count 0 and block ACh at boot and erased it (only the user byte changes).
- **An entry with no records and no blocks** beside the real entries of a file: what MAKE writes. Colossal Cave
  Adventure's `ADVT.DAT` has a second entry for extent 3 (EXM 1) with neither. Montezuma CP/M's DIR lists the file
  once, STAT counts five extents for it, and ERA erases all five entries.

The decoder accepts all three; the free-block count was already conservative about any listed block.

### Naming CP/M disks

The format (the DPB) names a vendor, but vendors share formats: FMG's and TPM's
Model I CP/M use Lifeboat's. System disks name themselves in the CP/M or BIOS
sign-on on the reserved tracks, as plain text even where it's shown in inverse
video (October 2026, checked against the boot banners of `ira/all-dos`):

| Banner | Name |
|---|---|
| `TRS-80 Model 4 60K System CP/M 2.2 v1.32` | Montezuma Micro CP/M BIOS 1.32 (BIOS 1.x) |
| `BIOS vers 2.22 (c) (p) 1984 Montezuma Micro/JBO`, or `BIOS rel. 2.32` | Montezuma Micro CP/M BIOS 2.22 (BIOS 2.x) |
| `48K TRS-80 CP/M  V 1.41  COPYRIGHT (C) 1979` CR `LIFEBOAT ASSOCIATES` | Lifeboat CP/M 1.41 |
| `FMG TRS-80 48K CP/M VERS 1.5` | FMG CP/M 1.5 |
| `TPM SYSTEM FOR TRS-80 - 00K V2.1 - 12/23/79` | TPM 2.1 |
| `LNW-II ver 3.00`, or `Bios 3.1, by RM Stiles` | LNW CP/M 3.00 or 3.1 |
| `Osborne Computer System` CR LF `60K CP/M 2.2A` | Osborne CP/M 2.2A |

Montezuma's CP/M is always 2.2, so its version is the BIOS's. Each system track
can hold several memory sizes' copies of the sign-on (16K, 32K, 48K, and "00K"
for MOVCPM's template); they agree on the version. Radio Shack's CP/M Plus only
gives its own release ("Radio Shack Version 01.00.00"), so it stays "Digital
Research CP/M". One Lifeboat 1.4 disk boots to a bare `48K CP/M VERS 1.4`, which
names no vendor.

## Percom MicroDOS

Percom's Model I MicroDOS (James Stutsman, 1979) shares nothing with the TRSDOS
layouts: no GAT, no HIT, no granules, and no extents. `MicroDos.ts` decodes the
Model I disks that have a directory. Ira's report on set 1
(`report-cantread.txt`) says VDISK extracts these disks.
Measured on the 21 Percom disks (tagged `percom`: 20 in `peter/`, and the
manual disk in `ira/lk-341-set-1`), and confirmed by the BASIC source of
Percom's file manager (FILEMGR), which is on the manual disk (`MicroDOS Disk
Operating System Systems Manual (1979)`) and is the code that maintains the
directory:

- **Sectors are numbered absolutely**, cylinder × 10 + sector, on single-sided,
  single-density disks of 10 sectors per track. The boot sector starts `FE 00
  31 FC`.
- **Every sector starts with a byte count.** Byte 0 is the number of data
  bytes that follow (1-255): 0xFF in a full sector, less in the last sector of
  a file. The bytes past the count are stale, and a count of 0 means the
  sector holds nothing. MicroDOS BASIC's GET and PUT read and write one sector
  as one string of up to 255 characters, and the count is its length. (The
  boot sector's first byte, 0xFE, is Z80 code that also reads as a count of
  254; nothing treats it as a count.)
- **The directory is absolute sectors 20-29** (cylinder 2), always. Each sector
  holds five 45-byte entries starting at byte 1. Byte 0 is 0xE1 (225, the
  length of the five entries); it's the count byte of the previous rule,
  because FILEMGR writes the sector from a 225-character string. The file
  manager writes all ten sectors, so the ones past the sentinel still start
  with 0xE1.
- **An entry** is a 10-character name padded with spaces, a 2-byte start
  sector and a 2-byte end sector (little-endian, absolute, inclusive), a type
  byte (`P` for a program, `D` for data), and a 30-character remark.
- **A name of `%%%%%%%%%%` ends the directory**, so there are at most 50
  files. FILEMGR's initialize command writes just the sentinel, and `Percom
  MicroDOS v1.21` has exactly that: an empty directory.
- **A file is one contiguous run of sectors**, and its contents are the data
  bytes of each sector in order. The DOS and the directory are
  listed as data files of their own: `MICRODOS` 0-19, `DIRECTORY` 20-29, then
  `MENU` 30-31, `PATCHER` 40-42, `FILEMGR` 50-72, `DISKTEST` 80-89,
  `UTILITIES` 100-125, `NOTEBOOK` 150-172 and `NOTEBOOKFL` 200-399 on most
  system disks. Files start on round numbers with gaps between them, so free
  space isn't tracked; the user picks the sectors when adding an entry. We treat
  an entry as a system file if it starts at sector 0 or 20.
- **Program (`P`) files are Level II BASIC in memory format**: the tokenized
  lines (next-line pointer, line number, tokens, 0) without the 0xFF byte that
  starts a TRSDOS BASIC file. We prepend 0xFF to get an ordinary BASIC file. All
  the program files on the 12 disks decode this way. One (TRANS80) is a BASIC
  loader with machine code appended after the program's end.
- **There are no dates, passwords, or attributes** beyond the type letter. The
  version strings the disks print disagree with each other, so we don't report
  a version.

Twelve of the 21 Percom disks have this directory: MicroDOS 1.00 through 2.20,
OS-80 1.5, and the manual disk. The rest don't have one:

- **Five Model I disks have the same boot sector but no MicroDOS directory**
  (no sentinel anywhere): Electric Crayon, Letter Generator, Paymaster, WORP-1,
  and `Percom MicroDOS v1.12 [Hacked by Ron McPeake]`. They use the same
  sector format (byte 0 counts the data bytes). The first four hold turnkey
  programs at fixed sectors with no names anywhere, so there's nothing to
  decode as files. The hacked 1.12 has a directory of its own in absolute
  sectors 20-21 (count 0xDD): 45-byte entries of a name, the first and last
  sector as decimal text (`22 32 `), the type letter and a 28-character
  remark, ended by blanks. It lists only DIRECTORY (22-32) and UTILITIES
  (33-59), numbers that don't match where the directory is, so it's left
  alone.
- **Four Model III disks** (OS-80 III 1.0 and two of 2.02, MicroDOS 2.10) are
  double density with 18 sectors per track, and their boot sector starts `00
  00 6D B6`. They use the same byte-count sector format, but only sector 1 of
  cylinder 0 is meaningful (the others are `6D B6` filler). Empty sectors have
  a count of 13 and the text `HELLO SAILOR!`. They have no directory sectors:
  their BASIC addresses files by absolute sector (`LOAD 10055`, `GET A$,10020`),
  and the file manager keeps the file list in its own DATA lines (see "Percom
  OS/80 III" below), which is how they're decoded now.
- **Two versions.** The resident on cylinder 0 (sector 2) names the DOS:
  `PERCOM MICRODOS VERSION 1.12` CR `COPYRIGHT (C) 1979 PERCOM DATA COMPANY`.
  System disks then run a menu, which is what they boot to, and it names the
  system disk: `PERCOM MICRODOS SYSTEM DISK VERSION 1.21`. The two differ: the
  1.21 and 1.22 system disks run MicroDOS 1.12, and the "1.15" disks with menu
  2.15 run 2.15 (October 2026). We name the DOS's.
- **OS-80 III's version** is on cylinder 1, side 0, sector 0, after the count byte
  (`FF`) and four `JP`s: `Percom OS/80 III Version 2.10` CR `Copyright`. The boot
  track has no text. It says 2.02 on both "v2.02" disks and 2.10 on the "v1.0" disk
  and on "MicroDOS v2.10"; the boot screens' "SYSTEM DISK VERSION 1.00" is the
  menu's, printed from a BASIC variable. We name the DOS's: "Percom OS/80 III 2.10".
- **Disks with no readable directory** (the four Model I turnkey disks, the hacked
  1.12 disk, and an OS/80 III disk without its file manager) are named by `BootTrackDos.ts` from
  their boot sectors alone, and have no files. MicroDOS's boot sector is cylinder 0
  sector 0 and starts `FE 00 31 FC 41 CD C9 01 01 00 43 11 EC 37` (single density,
  10 sectors); OS-80 III's is cylinder 0 sector **1** and starts `FE 00 3E D0 D3 F0
  3E C3 32 49 40 21 7C 43` (double density, 18 sectors). The MicroDOS name comes from
  the resident's banner when the boot track has one (the hacked disk, Electric
  Crayon, and Letter Generator do; Paymaster and WORP-1 don't). A disk with a
  MicroDOS directory still decodes as `MicroDos`, because that decoder runs first.
  MicroDOS is a Model I DOS and OS-80 III a Model III one, which `chooseBootModel()`
  uses.

### Percom OS/80 III

OS/80 III is MicroDOS carried to the Model III: its resident calls itself
MICRODOS, every sector starts with the same byte count, programs are Level II
BASIC in memory format, files are contiguous runs of absolute sectors, and the
system files sit where the Model I system disks put theirs (MENU 30, PATCH 40,
FILMGR 50, DISKTEST 80, UTILITY 100, NOTEDATA 200, TRANS80 650). Measured on the
four Model III disks (Ira, December 2026). Two things differ:

- **Cylinder 0 is outside the numbering.** It holds only the boot sector (sector
  1) and filler, so absolute sector n is cylinder 1 + n div 18, sector n mod 18.
  Checked against the contents: 22-28 is the system backup program ("PERCOM OS/80
  III SYSTEM DISK BACKUP UTILITY"), 30-32 the menu (32's count is 0x0F), 80-89 the
  disk test, 160-187 the TRSDOS III track-limit patch.
- **The file list is the file manager's DATA lines.** There are no directory
  sectors. FILMGR (50-70) holds one DATA line per file, from line 30010 by 10, with
  the same five fields as a Model I directory entry, ended by `DATA *`:

      30010 DATA "OS/80 III",0,21,S,"OS/80 III OPERATING SYSTEM"
      30020 DATA "MENU",30,32,P,"SYSTEM MENU PROGRAM"
      30030 DATA "FILMGR",50,70,P,"DISK FILE MANAGER PROGRAM"
      ...
      30110 DATA "TRANS80",650,672,P,"40 TRACK DISKETTE BY 80 TRACK DRIVE TRANSLATOR"
      39999 DATA *

  The type letters are `P`, `D` and, for the DOS itself, `S`. Remarks can be
  longer than the Model I's 30 characters. `decodeMicroDos()` finds the list by
  looking, sector by sector, for a DATA line naming a program whose sectors
  include that sector (the file manager lists itself), then reads that program
  whole and takes every DATA line of that form. Stale copies of the lines in other
  sectors (the file manager's leftovers past its last sector, and in NOTEDATA)
  aren't read, because only the program's own bytes are.

Writing isn't supported: a new file would mean adding a DATA line to a BASIC
program, so the write gate refuses the layout.

### Writing Percom MicroDOS

The Model I layout is written by `MicroDosWriter.ts`, following MicroDOS's own
file manager (FILEMGR, whose BASIC source is on every system disk):

- **Adding** puts the entry where the `%%%%%%%%%%` entry was and the end entry in
  the next slot. FILEMGR sets only the end entry's name, so the rest of that slot
  keeps what it held; the writer does the same. FILEMGR stops at 49 files and then
  writes no end entry; the writer stops at 49 too, and always writes the end entry.
- **Deleting** moves the later entries up, as FILEMGR does, and leaves the sectors
  alone.
- **Free space** isn't recorded: FILEMGR asks for the first and last sector. The
  writer takes the first run of free sectors that holds the file, starting on a
  track when one does (every file on Percom's disks starts on a track), where free
  means outside 0-29 (the DOS and the directory, listed or not) and outside every
  file the directory lists. It passes over sectors that can't be written, such as
  one whose ID has a bad CRC. A disk whose files share sectors isn't written.
- **Sectors** are a count byte, up to 255 data bytes, and zeros. A program is
  stored without its 0xFF header; an empty file is one sector with a count of 0.
- **Names** are up to ten characters, upper case, with no comma or quote and no
  space at either end, so that FILEMGR's prompts can name them. Remarks are up to
  30 characters, kept when a file is replaced. There are no dates or attributes.

Measured on Ira's 12 Model I MicroDOS disks with a directory (1.00 to 2.20, and
the manual disk): with the largest file removed (none on the empty 1.21) and two
files of 384 and 7,936 bytes added, every other file extracts byte for byte as
before and the two read back as written.

## Model II TRSDOS

Tandy's TRSDOS for the Model II, versions 1.1, 1.2 and 2.0 (2.0a, 2.0b), decoded
by `ModelIITrsdos.ts`. It isn't the Model I/III TRSDOS, though Model III TRSDOS 1.3
and Model I 2.7DD descend from it (see "Which DOSes share a layout"), so the
decoder calls it "Model II TRSDOS 1.x" or "2.0". The 2.0 manual (*Model II Disk
Operating System Reference Manual*) gives the geometry and the fields of a
directory record but no byte layout; the rest was measured on the 137 disks in
Pete's archive that hold it, all of which decode.

- **Geometry:** 77 cylinders, one side. Cylinder 0 is FM, 26 × 128; the rest are
  MFM, 26 × 256, sectors 1-26 (2.0 interleaves them physically). A granule is 5
  sectors, 5 per cylinder; sector 26 is never used (manual, PDF page 174).
- **The directory** is 5 granules (sectors 1-25) on cylinder 44 unless FORMAT's
  `DIR=` put it elsewhere, with an alternate copy on cylinder 52, or the directory
  plus 8 (PDF pages 120-121). Three SCRIPSIT disks have it on cylinder 1. Cylinder 0
  sector 2 says where: byte 0 is the directory cylinder, byte 1 the layout (1 or 2,
  below), bytes 2-9 "TRSDOS  ", and byte 10 a BCD version (0x20 on 2.0, 0x12 on
  1.2, 0 on 1.1), which isn't reliable: six 2.0-layout disks say 0x12.
- **Two directory layouts.** 1.x keeps the GAT in sector 1 (a byte per cylinder at
  0x00 with the unused high bits set, so 0xE0 is free; a 77-byte table at 0x4D;
  the directory cylinder at 0x9A, then 0x01), the HIT in sector 2, and entries from
  sector 3. 2.0 puts the HIT at 0x00-0x5F of sector 1 and the GAT at 0x60 plus the
  cylinder (low 5 bits the granules, 0x40 the directory cylinder, 0x20 the
  alternate, 0x80 locked out), the directory cylinder at 0xAD, then 0x02, and
  entries from sector 2: 96 of them. The manual (PDF page 2) says 1.x and 2.0
  can't read each other's disks. Four disks have a 1.x-style ID sector over a 2.0
  directory, converted ones, so the decoder picks the layout by content.
- **The HIT** uses the Model I hash ("The HIT"), dense: entry sector times 4 plus
  the entry. 0 marks a free slot. Every in-use entry on every disk matches.
- **Entries** are 64 bytes, four per sector:

      0      attributes: bit 7 system file, bit 5 program; other bits are the
             "user attribute byte" of the manual's RAMDIR record (PDF page 226),
             set by applications (0x02, 0x10, 0x40, ...)
      3      EOF: offset of the first byte of the last record
      4      LRL, 0 meaning 256
      5-15   name and extension
      16-19  update and access password hashes, the 2.3 family's (0x4296 blank)
      20-21  ERN: the relative sector holding the last record
      22-53  sixteen extents: a cylinder, then bits 7-5 the granule and bits 4-0
             the count minus 1; 0xFF ends them. No extended entries.
      54-56  created: year - 1900, month, day
      57     protection level, 0-7 (6 or 7 on system programs)
      58-60  updated, the same way

- **File size** is ERN × 256 + EOF + LRL, which follows from the manual's
  definition of EOF. Checked by content: text files end exactly at their last
  carriage return, every fixed-record file is a whole number of records, 1,123
  load modules end inside the file (one more, `TO2` on `DIAGNOST.IMD`, runs 36 bytes
  past the end, on the disk's last granule), and `BASIC` on 2.0a (ERN 69) owns exactly the
  14 granules that 70 sectors need. An empty file has ERN 0xFFFF, EOF 0xFF and no
  extents.
- **Versions** can't be told apart beyond the layout: the ID sector (cylinder 0
  sector 1, the disk name and the master password hash, "PASSWORD" being E0 42 as
  in the 2.3 family) is the same on 2.0, 2.0a and 2.0b.

## TRSDOS-II

TRSDOS-II 4.1-4.4, for the Model II, 12, 16 and 6000, decoded by `TrsdosII.ts`
(hard disks: see "TRSDOS-II hard disks").
It shares nothing on disk with Model II TRSDOS. The *TRSDOS-II Reference Manual*
gives commands and the RAM directory record but no byte layouts; this was
measured on the 35 TRSDOS-II disks in Pete's archive (31 single-sided, 4
double-sided), all of which decode, with every file read to exactly its size.

- **Geometry:** cylinder 0 side 0 is FM 26 × 128; everything else is MFM 16 × 512,
  sectors 1-16. **The allocation unit is a 256-byte half sector** (a granule
  here), 32 per track: granule g is in track g / 32, sector (g % 32) / 2 + 1, half
  g % 2. Tracks run side 0, side 1, then the next cylinder, and on double-sided
  disks cylinder 0 side 1 holds data. Granules below 32 are cylinder 0 side 0.
- **Parameter block:** cylinder 0 sector 3, 128 bytes, big-endian. 0x00 disk name,
  0x08 master password hash (little-endian; E0 42 is "PASSWORD", FORMAT's default,
  manual PDF page 75), 0x13 and 0x17 the root directory and its backup, 0x1B and
  0x1F the allocation bitmap and its backup, 0x23 the number of granules (3
  bytes), 0x26 the device type (0x15 floppy, 0x10 double-sided floppy, 0x05 hard
  disk), 0x30 a version byte (0x41-0x43, which doesn't follow the DOS version), and
  0x31 the directory type, 3. Sides come from the granule count, not the device
  type: three double-sided disks say 0x15.
- **Files** are found by number: a file number (3 bytes) is the granule holding its
  block table, 64 four-byte runs of a count and a start granule (3 bytes),
  ended by a zero.
- **Directories:** the root lists only SYSTEM/DIR and USER001/DIR, each with a
  backup block table at 0x33 of its root entry. The backups (of the root, the
  subdirectories and the parameter block's files) are often stale, so they're
  used only when the primary can't be read.
- **Entries** are 64 bytes:

      0x00   flags: 0x80 system, 0x40 Z80 program, 0x20 data (including 68000
             programs), 0x04 variable-length records; 0 a free slot
      0x02   name and extension, "NAME/EXT", 23 bytes; byte 0x19 is "*" on 4.4
      0x1A   created: minutes since January 1 (3 bytes) and year - 1900
      0x1E   modified, the same way
      0x26   privilege (16 bits): the low 3 bits the protection level (manual,
             PDF page 51)
      0x28   EOF (32 bits): offset of the first byte of the last record;
             0xFFFFFFFF for an empty file
      0x2C   LRL (16 bits); in a variable-record file, the last record's length
      0x2F   block table granule
      0x3C   update and access password hashes (little-endian, 0x4296 none)

- **File size** is EOF + LRL, as in Model II TRSDOS. Variable-length records start
  with a length byte that counts itself, and walking them from 0 lands exactly on
  EOF on all 19 such files. Files are often over-allocated, with stale data after
  the end.
- **Programs** (flag 0x40) are ordinary CMD load modules: all 911 decode.
- **System files** are the ones in SYSTEM/DIR, which is what FILES/DIR "SYS" shows
  (PDF page 72). The 0x80 flag isn't set on all of them.
- **Version:** system disks through 4.3 say it on cylinder 0 sector 1 ("TRSDOS disk
  operating system version 4.2."); 4.4 disks don't, but SYSTEM/SYS says
  "TRSDOS-II ver. 04.04.00". Four data disks have neither.

## Xenix tar disks

Many of Tandy's Xenix distribution floppies (Model 16 and 6000) hold a plain tar
archive rather than a file system, decoded by `XenixTar.ts`. Measured on Pete's
archive (October 2026): 71 of its 156 Xenix images decoded this way, 5,043 members,
each matching Python's `tarfile` field for field. Four of those turned out to be file
system disks with a stale header (see "Stale headers" below). Most of the rest hold a
Xenix file system (see "Xenix file systems").

- **Layout:** cylinder 0 side 0 is FM 26 × 128 filler; the data tracks are MFM 16 ×
  512. The archive starts at linear track 1 (cylinder × sides + side), so at
  cylinder 1 on single-sided disks and at cylinder 0 side 1 on the four
  double-sided ones, and runs through the sectors in ID order.
- **Old tar headers:** only regular files and hard links, no directories, no ustar.
  Numbers are octal, space-padded, ended by a space or NUL, and the size field can
  have stale digits after its NUL (`132000\0` then `1654 `), which `bsdtar`
  rejects and GNU tar accepts. Archives end with a zero block (one ends at 0xE5
  filler). None is cut off by the end of the disk, though the decoder would
  report such a member's missing sectors as damage.
- **Files split across disks (extents).** Every disk of a set is a complete
  archive of its own: no member runs off the end of a disk, and no tar disk
  starts in the middle of a member. A file that doesn't fit is instead split
  into *extents*, each stored as a member with the same name on consecutive
  disks. Four files do this in Pete's archive: `bin/awk` across TRS-XENIX
  1.3.0's `XNX130D3` and `XNX130D4`, and `vtrek`, `adventure` and `nethack`
  across the seven-disk `Xenix_Games` set (whose README says the archive spans
  all the disks). Other headers leave these bytes zero:
  - Bytes 257-260 hold the extent number from 1, and 261-264 the extent count
    (only "1" and "2" seen, NUL-terminated, so decimal or octal can't be told).
    Bytes 265-276 hold the whole file's size in octal, NUL-terminated: `vtrek`'s
    extents are 46,080 and 15,070 bytes, and the field is `167336`, which is
    61,150. The size field is the extent's own size.
  - These are the bytes where ustar puts its magic, so these headers aren't
    mistaken for ustar.
  - Every first extent fills its disk up to block 1,214 of the 1,216 in the
    stream, leaving two blocks for the zero blocks that end the archive. That
    holds on `GAMES3`, too, which has 78 cylinders (1,232 blocks), so `tar` was
    told the volume size rather than finding the end of the disk.
  - No other header field marks the split, and an archive that holds only a
    later extent (`XNX130D4`) looks like any other archive.
  - `XenixTar.ts` reads the fields into `XenixTarFile.extent`. `trs80-tool
    extract` writes a first part with a warning, and appends each later part
    to the file that the earlier parts made in the output directory, so
    extracting the disks in order into one directory rebuilds the file.
- **Half-imaged disks:** the 3.2.0 `AlternateSet` folder's `XNX320D2` and
  `XNX320D3` look like continuation disks, since each starts in the middle of a
  member, but they aren't. They're the double-sided D2 and D3 read single-sided:
  track *n* of each holds cylinder *n* side 0 of the double-sided disk, so every
  other track of the archive is missing.
- **Tar after a file system:** `XNX320FM` (in both 3.2.0 folders) has a Xenix
  file system whose superblock gives 1,256 blocks, followed by a 26-member tar
  archive (games, such as `usr/games/wof` and its rules) starting at stream block
  1,500 and ending in a zero block at 2,302 (#231). See "Xenix file systems" for
  how it's found. No other file system disk has a tar header past its end.
- **Stale headers:** eight Xenix file system disks have a valid tar header at
  cylinder 1 sector 1 followed by file system data. One header followed by junk
  isn't an archive, so they're rejected. Four more (`X1DEVD1` in both 1.2.0
  folders, `XUG310`, and `XNX312UG`) have a stale header whose data ends just
  before a zero block, which the tar decoder took for a one-member archive (#230).
  So `decodeFloppyFileSystem()` tries the file system first.
- **Names** are Unix paths, so a file's name contains "/", which the `FloppyDirEntry`
  interface takes to separate directories. `extract` and the web app's ZIP export
  recreate them.

## Xenix file systems

The other Model 16 and 6000 Xenix floppies hold a Xenix file system, decoded by `XenixFs.ts`
(#230), as do Xenix hard disks (#232, see "Xenix hard disks"): TRS-XENIX 1.x and XENIX 3.x boot, file system, and update disks, and most of Tandy's
Xenix applications. Measured on Pete's archive: 88 images hold one, with 1,965 regular files, none
damaged. It's the Seventh Edition (V7) Unix file system, big-endian (68000), in the same block
stream as the tar disks.

- **Blocks:** block 0 is the boot block (which can hold a stale tar header), block 1 the
  superblock, then the inode list up to `s_isize`, then data. Blocks are 512 bytes.
- **Superblock:** `s_isize` (u16) at 0, `s_fsize` (u32) at 2, and `s_time` (u32, when the
  superblock was last written) at 414, which gives plausible dates on every disk: 1983 to 1990 on
  most, and up to 2020 on a few that were evidently mounted read-write when they were imaged.
  Disks made by XENIX 3.1 and later have XENIX 3's magic number `0x2B5544` (u32) at 0x1F0 and the
  block size code 1 (512 bytes) at 0x1F4; those made by TRS-XENIX 1.x and XENIX 3.0 (`XNX300D1`)
  have zeros there. (#230 says no disk has the magic; 37 of the 88 do, big-endian at 0x1F0.)
- **`s_fsize` can exceed the disk:** 1,224 on one-sided 77-cylinder disks, whose stream holds
  1,216 blocks. The extra blocks are never used.
- **Inodes** are 64 bytes from block 2, inode 1 first: mode, nlink, uid, and gid (u16), size
  (u32) at 8, 13 three-byte block addresses at 12 (10 direct, then single, double, and triple
  indirect), and the access, modification, and change times (u32) at 52, 56, and 60. Indirect
  blocks hold 128 u32 addresses. Address 0 is a hole, which reads as zeros.
- **Directories** are 16-byte entries: the inode (u16) and a 14-byte name padded with NULs. The
  root is inode 2, and its first two entries are `.` and `..`, both inode 2. With no magic number
  on the older disks, that's what tells a file system from other data, along with a superblock
  whose inode list ends before `s_fsize`.
- **Sides:** `XDEV321`, `XDEV322`, and `XNX320FM` are two-sided file systems. The `AlternateSet`
  folder's `XNX320D1` and `XNX320UP` were imaged two-sided, but their file systems are one-sided
  and side 1 is blank formatting (15 sectors a track), so read two-sided their block 1 is filler.
  The decoder tries the image's sides, then one.
- **What's listed:** regular files, by path. A second name for a file (a hard link, such as
  `bin/l` for `bin/ls` on the 1.x boot disks) has the first as its link target. Devices, FIFOs,
  and the like (the boot disks' `/dev`) are counted but not listed.
- **A tar archive after the file system:** `XenixFs` looks for one from block `s_fsize` to the
  end of the stream, starting at the first block that begins a valid archive, and lists its
  members after the file system's files (#231). Only `XNX320FM` has one (see "Xenix tar disks").
  Elsewhere the blocks past `s_fsize` are formatting filler or leftovers, such as the hundreds of
  stale blocks on the 3.x boot and file system disks, none with a tar header.
- **How it was verified:** every text file over 5 KB, which needs the single indirect block (up to
  56 KB), is plain ASCII throughout. Files over 70,656 bytes need the double indirect block, and 37
  of them are tar archives (such as `soft.tar` on `XDEV321`, 934,400 bytes, and the Unify 3.2
  upgrade's `release` files), which Python's `tarfile` reads to the end, members and all, as it
  does the three smaller ones. Every file count matches the one in #230, from an independent
  parser.
- **Contents:** the accounting disks' `.cob` files are RM/COBOL object programs, not sources.
  Programs are x.out executables (magic `0206`).

## MNFS

MNFS is the native file system of MyDOS/80, a Model III and 4 operating system by Jim
McCusker (issue #170). It's specified by his developer package, MIT licensed, at
https://github.com/jmccusker/mnfs (package 0.9.0, format MNFS 1.0 draft revision 2): that
package's `MNFS_SPEC.md` has every byte, and `CHECKLIST.md` is the one-page job. Our copy of its
test images, expectation files, and operations is `testdata/mnfs/` (see its README), and `Mnfs.ts` reads
volumes. This section is what's needed to follow the code; it isn't the specification.

- **Blocks** are 256 bytes, numbered by LSN. A floppy's block *n* is the sector at cylinder
  *n* div (18 × sides), side (*n* mod (18 × sides)) div 18, sector number *n* mod 18, so sectors are
  numbered 0 to 17 and fill a cylinder's sides in turn. Every track is double density, cylinder 0
  too. A block has a sector only if the track has one whose ID has a good CRC and names this
  cylinder, side, and sector number, with a data mark after it. Otherwise the block is *missing*; a
  sector with a wrong data CRC is *unreadable*. Our DMK reader ignores the ID's cylinder and side
  (it finds sectors by where they are on the disk), so `MnfsBlocks` in `MnfsFormat.ts` checks them
  itself, as the package's `damaged/free-sectors-odd` image needs. That image's block 164 also has
  two sectors with different data, which the package reads as unreadable, and so does
  `MnfsBlocks.readUncached`, since the disk says that the copies disagree.
- **Sealed blocks** end with the CRC of their first 254 bytes, low byte first. The CRC is the
  floppy's CRC-16 (polynomial 1021h) with an initial value of FFFFh.
- **The superblock** is block 0, with a backup in the last block (*N* − 1, where *N* is the
  device's size). It starts with "MNFS", and a valid one has major version 1, block size 256, draft
  revision 2, incompatible features of exactly 80000000h (the DRAFT bit), a block count equal to the
  device's, a consistent layout (boot area, bitmap, intent block, clusters), and inode 0, the inode
  table's, in its offset 128. Unknown compatible bits are ignored; unknown read-only-compatible bits
  mean the volume must not be written.
- **Detection:** a valid block 0 is the volume. A block 0 that is sealed, has the magic, but another
  version, block size, revision, or incompatible bits refuses the volume, and the backup isn't tried.
  Any other failure tries the backup. If block 0 reads, isn't all zeros, and starts with neither
  "MNFS" nor "MKFS" (the marker of an unfinished format), the disk may belong to another system now,
  and a backup in the last block may be what an older volume left. `decodeFloppyFileSystem()` therefore
  tests block 0 first, before any other format, and uses such a backup only if nothing else matched. Byte 2 of
  an MNFS block 0 is 46h, which is the directory's cylinder on some other systems, so the order
  matters.
- **Clusters** are 2^*k* blocks, numbered from `data_start`. The bitmap, the intent block, the
  inode table, directories, and overflow blocks are all in mirrored pairs of blocks: read copy A if
  it's valid, else copy B. Bitmap, intent, overflow, and directory blocks are valid when sealed
  with their magic ("BM", "MNIR", "XB", "DB"), and a directory block's records must be well formed. An
  inode block has no CRC of its own: it's valid when each of its four 64-byte inode slots is, which
  is all zero or the right CRC and at most six extents. A mirrored file's logical block *j* is its
  physical blocks 2*j* and 2*j* + 1.
- **Inodes** are in the table, four to a block, with inode 1 the root directory. Each has a type
  (free, file, or directory), attributes (read-only, system, hidden, archive, executable), a
  generation, an exact size in bytes, a parent, a copy of the alias, a logical record length byte, two
  times, and six inline extents (first cluster and cluster count). More extents are in a chain of
  overflow blocks that starts at inode offset 56, with FFFFh for none. Each overflow block names
  its owning inode, that inode's generation, and its place in the chain, and the reader refuses a
  chain that breaks one of these (which also stops loops).
- **Directories** are mirrored files of blocks holding records: an inode number, a name hash, an
  8.3 alias, and a name of 0 to 63 bytes. A name length of 0 means that the name is the alias's text.
  A record's *hash* is a rotate-and-XOR over the folded name. Names are compared without case. An alias
  isn't another name for its entry, though section 8.1 of the package's (0.9.0) `MNFS_SPEC.md` says that it is: its
  author withdrew that in issue #244, since `CHAPTER10.TXT` has the alias `CHAPTER1.TXT`, so deleting
  `CHAPTER1.TXT` deleted the wrong file. There
  is no "." or "..", and no file type: the format stores no type, only attributes.
- **Times** are four bytes: a code and a day count from 1970-01-01. Codes 0 to 43199 are UTC (the
  second of the day halved), 43200 to 44639 are local with the minute of the day, and
  FFFDh, FFFEh, and FFFFh are a year, a month, or a date only. All zeros is unknown. `MnfsTime`
  keeps the raw value and says which kind it is.
- **What the reader does with damage:** an entry whose inode is free, undefined, or lost is not
  an entry (it's on `Mnfs.problems`). An entry whose extents are outside the volume, don't cover its
  size, or have a broken overflow chain is kept, with `errors`, and reads as damaged. A directory with
  a lost block is kept with the entries of its other blocks. A directory that reaches an ancestor
  isn't entered again. Directories are read as mirrored whatever their inode's flag says. The
  intent block is displayed only.
- **The check** (`MnfsCheck.ts`) applies the nine rules of `WRITER_RULES.md` section 1 and the
  extra rules of `EXPECTATIONS.md` ("check"), and reads both copies of every pair, which a reader
  doesn't: both superblocks, the bitmap, the intent block, every block of the inode table, every
  directory block, and every overflow block. Each problem has a kind (the package's words, such as
  `dangling`, `leak`, or `mirror`). The verdict is `clean` with none, `damaged` when any kind needs a
  person's judgement (bad times, extents outside the volume, shared clusters, sizes past the extents,
  duplicate aliases, a wrong boot pointer, and the rules that RC5's FSCK doesn't look at), and otherwise
  `repairable`. A broken overflow chain is one `torn`, and what it led to is then `leak`. An inode with
  an extent outside the volume gets no `size`. A lost bitmap pair reads as free, so what's owned in it is
  `unallocated`. The warnings (a stale rename in the intent block, a label with bytes outside 20h-7Eh,
  and free clusters with a block that has no sector or can't be read) never change the verdict, and a
  lost bitmap says nothing about free clusters. It deliberately ignores the hints, undefined fields, the
  intent block's state tag, and the files' data. Directories are checked as mirrored whatever the flag
  says, and a directory without the flag is a `flags` problem, which the reader doesn't mind.
- **The writer** (`MnfsWriter.ts`) is a whole-image writer in the package's sense (`WRITER_RULES.md`
  sections 1 to 3 and 6 to 8): it reads the whole volume's metadata into a model, changes the model, and
  writes the changed blocks to a `SectorOverlay` only in `flush()`, so the order of writes doesn't matter.
  `flush()` then decodes the overlay again, requires `checkMnfs()` to say `clean`, and compares the tree
  (paths, types, sizes, attributes, aliases, inodes, times) and every file's contents, new, replaced, and
  untouched, with what it meant. It also requires that every block it didn't mean to write is as it was. Any
  difference throws `MnfsWriteError`, and the caller discards the overlay. A file that the change leaves
  alone must read back with the same bytes and the same unreadable sectors (missing, or a data CRC error) as
  before, not with none: the check doesn't read data, so a clean volume can hold a damaged file, and that file
  is no worse afterwards (`WRITER_RULES.md` section 8, step 7). `MnfsWriter.alreadyDamagedFiles` names such
  files after a flush, and the glue says so. Saving a file under a temporary
  name, opening it again, and giving it its name (steps 3 to 6 of `WRITER_RULES.md` section 8) is the caller's job. It refuses to
  start unless the check says `clean`, and refuses a volume with an unknown read-only-compatible bit, a
  volume known only by a backup superblock (stale or not), and a write-protected disk. It refuses to move,
  replace, or delete the file that the bootable flag names. Its choices are: a file goes in as few extents
  as possible (the smallest free run that holds it all, else the longest runs first, with the overflow
  chain's pairs taken first when the data would use up every pair), and a replaced file's old clusters are
  free for the new contents; a cluster with a block that has no sector, or none that can be written, is
  never used, and a free block with a bad data CRC is, which makes it good; the lowest free inode, with the
  table growing by a quarter (at least one pair of blocks) when there is none; a record in the first
  directory block with room, and the directory growing by one cluster (two when clusters are single blocks)
  when there is none; times are what the caller gives, and unknown (zero) when it gives none; the
  superblocks are rewritten, with both hints right, only when the inode table grows; and each flush that
  changed anything writes one new intent block (operation 0, the next sequence number, the chained state
  tag, and the time of the save). Section 7 of `MNFS_SPEC.md` says that two copies of a volume that were changed
  separately always differ in that block, but its state tag covers only the block's own fields, so two copies saved
  within the same 2 seconds have identical ones (issue #245). No name may equal another entry's alias, so a new name
  that does gives the other entry a new alias, in its record and its inode, rather than being refused as
  `WRITER_RULES.md` section 2 says (issue #244). A rename remakes the alias (`MNFS_SPEC.md` section 8.2) and may move the
  record to another directory block when the new name doesn't fit, which RC5 refuses. The block encoders
  are in `MnfsFormat.ts` beside their parsers. The package's `operations.json` and `sources/` are in
  `testdata/mnfs/`, and the writer's tests replay all 17 operations. Our DMK reader keeps one copy of a
  sector number that a track has twice, so `DmkFloppyDisk.sectorWriteProblem` refuses to write such a
  sector, and the writer never allocates a cluster with such a block (see "Duplicate sectors" in
  `FLOPPY_TODO.md`).

## UCSD Pascal

FMG Corporation's UCSD Pascal II.0 for the Model I (1979) keeps a volume of the
UCSD Pascal (the operating system that UCSD Pascal runs on) on a TRS-80 floppy, decoded by `UcsdPascal.ts`. Measured on the three FMG disks in
`UCSDPascal/` in the regression suite: `TRS-80` (the system disk), `UTILS1` and
`XUTIL`.

- **Disk:** 35 cylinders, one side, single density, 10 sectors of 256 bytes
  numbered 0-9. Cylinder 0 is a TRS-80 boot track and isn't part of the volume;
  its sector 1 loads `SYSTEM.TRS-80` by name. The volume starts at cylinder 1.
- **Blocks** are 512 bytes, two sectors. Numbering the volume's sectors from 0 at
  cylinder 1, block *b* is sectors 2*b* and 2*b* + 1. Sector *s* is on volume
  track *t* = floor(*s*/10) (cylinder *t* + 1) as logical sector *L* = *s* mod 10.
- **Interleave and skew:** within a track the logical sectors are in physical order
  0, 2, 4, 6, 8, 1, 3, 5, 7, 9 (an interleave of 2, which is `makeSkewTable(10, 2)`
  in `Cpm.ts`), and each track after the first is rotated by a further 6:
  physical sector = (order[*L*] + 6*t*) mod 10. For example, block 0 is cylinder 1
  sectors 0 and 2; block 2 is sectors 8 and 1; block 3 is 3 and 5; block 4 is 7 and
  9; block 5 is cylinder 2 sectors 6 and 8; block 6 is cylinder 2 sectors 0 and 2.
  This is the same scheme as UCSD's standard 8" layout (interleave 2, track skew 6,
  starting at track 1), adapted to 10 sectors per track.
- **Directory:** blocks 2-5, little-endian words, 26-byte entries. Entry 0 is the
  volume header: first block (0), next block (6, the block after the directory; 10 with a second copy),
  file kind (0), the volume name as a Pascal string (length byte 1-7, then 7
  bytes), `eovBlock` (the volume's block count), the number of files (0-77), the
  load time, the last boot date, and 4 unused bytes. `eovBlock` is 170 on all three
  disks, which is 34 tracks, so the volume is cylinders 1-34.
- **A file entry** is its first block, the block after its last (exclusive), a
  kind word (the low 4 bits are the kind; the rest is status and filler), the
  name as a Pascal string (length 1-15, then 15 bytes), `lastByte` (bytes used in
  the last block, 1-512), and the date word: month in bits 0-3, day in bits 4-8,
  years since 1900 in bits 9-15. A month or day of 0 means no date.
- **Kinds:** 0 untyped, 1 bad blocks, 2 code, 3 text, 4 info, 5 data, 6 graf, 7
  foto, 8 secure directory.
- **Files are contiguous** and sorted by first block, and don't overlap. A file's
  size is (next block - first block - 1)*512 + `lastByte`. Names include their
  dots (`SYSTEM.PASCAL`, `READ.ME.TEXT`). The p-System has no system attribute, and
  the `SYSTEM.` naming convention also covers the user's work file, so we don't
  hide any file.
- **Text files** (kind 3, named `.TEXT`) start with a 2-block (1,024-byte) editor
  header, then 1,024-byte pages. Each line ends in CR (0x0D), and a page is padded
  with NULs after its last whole line, so a line never crosses a page. A DLE
  (0x10) followed by the byte 32 + *n* stands for *n* spaces; the editor writes
  one at the start of every line for its indentation, with 32 (no spaces) when
  there is none, and a line's literal spaces after that are kept.
  `ucsdPascalTextToHost()` turns this into host text. In `READ.ME.TEXT` the header is
  all zeros except for a leading 0x01, and the text begins "FMG/UCSD PASCAL USER:".
- **Unwritten directory sectors** hold the 0xE5 fill, so the decoder reads only
  the sectors that `(files + 1)*26` bytes need. `XUTIL`'s nine files take two
  sectors.
- **How it was verified:** on all three disks every block a file owns has data
  and every free block is untouched 0xE5 fill. `READ.ME.TEXT` (text, 11 Jun 1979,
  blocks 127 up to 131; the text itself starts at block 129 with "FMG/UCSD PASCAL
  USER:") reads continuously across a track boundary only with the skew of 6.

### PFS:File and PFS:Report

Software Publishing Corporation's PFS:File and PFS:Report for the Model III (1983, Tandy 26-1518 and 26-1517) are
UCSD Pascal programs, and each comes on a volume named `PFS` that boots straight into the program. Measured on seven
disks in Ira's archive (six of PFS:File with the same files, and one of PFS:Report):

- **Disk:** 39 cylinders, one side, double density (cylinder 39 was never formatted). Cylinder 0 has 18 sectors of 256
  bytes and holds the loader, which finds `SYSTEM.INTERP` in the directory by name. The volume starts at cylinder 1,
  with 10 sectors of 512 bytes numbered 1-10, so a block is one sector. `eovBlock` is 390, which is 39 tracks, one more
  than the volume has, so the decoder checks the files against the disk as well as against `eovBlock`.
- **Interleave and skew:** the logical sectors of volume track 0 are sectors 1, 6, 2, 7, 3, 8, 4, 9, 5, 10 (an
  interleave of 5), and each track after the first is rotated by a further 5: 6, 1, 7, 2, 8, 3, 9, 4, 10, 5.
- **Directory:** as above, but the header's next block is 10, because the volume keeps the p-System's second copy of the
  directory in blocks 6-9. The copies agree on all seven. The five files are `SYSTEM.PASCAL`, `SYSTEM.MISCINFO`,
  `SYSTEM.IOTABLE`, `SYSTEM.INTERP`, and `SYSTEM.STARTUP`, which is the program. Entries past the
  file count are left from files since removed.
- **How it was verified:** a code file's segment ends with its segment number and its count of procedures, and each
  p-code procedure's attribute table starts with its own number. On PFS:File, 168 procedures in 11 segments of
  `SYSTEM.PASCAL` and `SYSTEM.STARTUP` have theirs where they should. With other interleaves and skews, at most 45 do.
  PFS's own code agrees: booted in our emulator, its loader and then the p-System read the directory, all of
  `SYSTEM.INTERP` and `SYSTEM.STARTUP`, and most of `SYSTEM.PASCAL`, each segment's blocks in this order.
- **The disk must be write-protected** (Ira, #286), or PFS never gets to its main menu. As it starts, it writes to block
  379 (cylinder 38, sector 5), the last sector that's formatted, which isn't in any file and holds data that isn't
  filler. If the write works, it then reads one block forever, printing question marks: 379 on PFS:File, and 279
  (cylinder 28, sector 5) on PFS:Report. If it fails, PFS carries on to the menu. Any failure will do: one copy of
  PFS:File, with the same files, has nothing formatted after cylinder 36, so the seek fails and it starts even when
  writable. Seen by logging the disk controller's commands in our emulator; we haven't read the code. It's probably a
  copy check, which a copy on an ordinary writable disk would fail.
- **Data disks** made by PFS have the same tracks but no directory (`SORTWORK` in PFS:Report's box), so they aren't read.

### How the p-System changes a disk

We don't write these disks (see "Decided against" in `FLOPPY_TODO.md`), but these are the rules that a writer
would have to follow. Ira read them from the p-code of `SYSTEM.PASCAL` (segment `PASCALSY`; December 2026, #289).
The procedure numbers, in parentheses, are the same on FMG's Model I disks and on
Software Publishing's PFS:File and PFS:Report for the Model III (#286). We checked what the directories show (the
second copy, the order, the kinds, and the leftover entries) on sample disks of both, but not the p-code.

- **Dates of 2000 or later delete the file.** When the system reads a directory (42), it removes every entry whose
  year is 100 or more, and writes the directory back. A year of 100 marks a file that's still open (47 sets it). It
  also removes an entry whose name's length isn't 1-15, whose blocks run backward, or whose `lastByte` isn't 1-512.
- **Second directory:** if the header's next block is 10 and not 6, as on the PFS disks, the volume keeps a second copy
  of the directory in blocks 6-9, and files start at block 10. The system writes both (31): (files + 1)*26 bytes at
  block 2, then the same at block 6. It leaves the rest of the four blocks alone.
- **Free space** has no map: it's whatever no entry has, up to `eovBlock`. That can be past the end of the disk: the PFS
  disks say 390 blocks and have 380.
- **Adding a file** (47, 35) keeps the entries in block order, 77 at most. A file whose size is known goes in the first
  gap that holds it.
- **Deleting a file** (34) moves the later entries up, and sets the name's length to 0 in the slot left over at the end.
  Slots past the file count can hold anything, such as a file that was never closed (PFS:Report has one, with a year
  of 100).
- **Kinds** come from the last five characters of the name (33): `.TEXT` and `.BACK` are text, `.CODE`, `.INFO`,
  `.GRAF`, and `.FOTO` are their own kinds, and the rest are data. The system won't run a file that isn't code, and its own
  programs (`SYSTEM.FILER` and others) are code with no suffix, so the name alone isn't enough to put one back.
  Renaming a file doesn't change its kind.
- **Text files** that a program makes get a header of 1,024 zeros (5).
- **Names** are in upper case with no spaces. The Filer's manual rules out `$`, `:`, `=`, `?`, and the comma, and the
  system takes `[` as the start of a size and a leading `*` as the boot volume (33).

## MMSFORTH

Miller Microcomputer Services' MMSFORTH (1979 to 1985) has no directory and no files. A disk is a row of 1,024-byte
Forth blocks, used by number. `MmsForth.ts` shows each block in use as a file. Measured on 50 disks from Ira's
archive (45 Model I, 5 Model III; versions 1.5 to 2.0), and in agreement with the *MMSFORTH Users Manual* v2.0,
section 2.1:

- **Sectors:** Model I, 10 single-density sectors of 256 bytes, 0 to 9. Model III, 18 double-density, 1 to 18. One
  side, no skew.
- **Blocks:** counting sectors from the start of the disk, 0 and 1 are the boot section, and block *k* is 2 + 4*k* to
  5 + 4*k*, on both models. That's 87 blocks on 35 Model I tracks, 99 on 40, and 179 on a 40-track Model III
  disk. The numbers are right: the menu in block 40 of a 2.0 system disk says that UTILITIES is in 64, and it is.
- **Drives:** MMSFORTH numbers the blocks of all its drives in one row, so on a Model III drive 1's block 0 is 179. We
  number each disk's from 0.
- **Source blocks** are 16 lines of 64 characters, with no line ends. The first line is a comment that says what the
  block is.
- **Formatted sectors** are 208 bytes of 0xE5, then ` MMSFORTH (c) 1981 Miller Microcomputer Services` (or 1984). A
  block of four of them is free. A data disk has this in its boot section too, so it's how we recognize one.
- **System disks** start `C3 7C 42 00 43 00 01 nn` (Model I) or `C3 B4 43 00 44 00 02 nn` (Model III): a jump, the
  address and sector to load from, and the number of sectors to load, which is the compiled system at the
  start of the disk. The banner, `MMSFORTH SYSTEM`, then the version, is in the first two sectors.
- **In our emulator** a 2.0 system disk for each model boots to its menu, and `42 LIST` on the Model I shows the block
  that we call `BLOCK042.FTH`. The Model III one's FORMAT and COPIES make a data disk that reads correctly, with the
  FORMAT fill in its boot section like the Model I's (Ira, #283). We have no Model III data disk from a real drive.

Not read: the 2.4 and Expert-2 disks of 1985, which have a single-density cylinder 0, then five 1,024-byte
double-density sectors a track. On the one we have, block *k* is sector 1 + *k* mod 5 of cylinder 1 + *k*/5.

## Image formats

**JV1** is fixed by definition: 256-byte sectors, 10 per track numbered 0-9, one
side, single density, up to 254 tracks, track count = size / 2560. The decoder
rejects longer files, whose length can be a multiple of 2,560 by chance: headerless
hard disk images of 1,024 × 5 × 17 × 512 bytes are, and read as JV1 they had
17,408 "tracks" and sometimes a DOS (#234). All sectors
on track 17 carry the 0xFA mark. The `00 FE` magic used to detect it assumes a
Model I TRSDOS-style *boot* disk, so data disks and other DOSes' boot code are
rejected.

**JV3**: 2,901 three-byte headers plus a write-protect byte (8,704 bytes), then
the data. Free entries are `FF FF` and **still own a data block**, so offsets
must account for them. A second block follows "if and only if the file is long
enough to contain it", starting immediately after the first block's data;
double-sided disks nearly always fit in one block. Size codes differ between
used (0=256, 1=128, 2=1024, 3=512) and free (0=512, 1=1024, 2=128, 3=256)
entries. Keil's emulator supports up to 96 tracks, which is why a
cylinder < 100 plausibility bound fits.

**The JV3 decoder rejects non-JV3 files reliably**, because each of the 2,901
headers must be free or name a plausible sector (cylinder < 100, sector < 40),
and no two may name the same one. Run on 31,498 files of 8,704 bytes or more
(every image in the regression suite, plus system binaries, libraries and
fonts), it accepted only real JV3 images: the `.jv3` files, two sdltrs `.dsk`
files, and eight in `ira/lk-341-set-1` (and their copies in `ira/bad-disks`)
that are JV3 despite a `.dmk` name, such as `Pro-MC Library` and `TRSDOS v6.02
... [Patched]`. So `decodeTrs80File()` tries JV3 when a `.dmk` file doesn't
decode as DMK, as `.dsk` already did.

**A `.dsk` tries JV3 before JV1**, because JV1 has no header and accepts any
multiple of 2,560 bytes, which a JV3 file can be by coincidence: 8,704 + 22 × 18
× 256 = 110,080 = 43 × 2,560 (`ira/tamer`, a one-sided 22-cylinder double-density
JV3, which JV1-first read as 43 single-density cylinders). The reverse doesn't
happen: of the 19 suite files JV1 accepts by length, only that one also parses as
JV3. A JV1 boot sector's `00 FE` reads as an entry for sector 254, which fails
the plausibility test at the first header.

**One bad header is enough to reject a real JV3, and that's deliberate.**
`ira/alcor/Alcor C v2.00 ... [Disk 4 of 4].dsk` (also in `alcorcv2.zip`,
byte-identical) has 400 good single-density entries and one phantom, #347:
cylinder 174, sector 200, flags `09` (bad CRC, size code 1 = 128 bytes). It's
imager noise from the gap before cylinder 34's sector 6, and its block holds
cylinder 34 sector 6's real ID (`FE 22 00 06 01 81 53`) followed by text left
from the disk's earlier use. The converter stored 256 bytes for it despite the
128-byte size code, so the file is 128 bytes longer than its headers account
for. Taking the block as 256 bytes puts every later sector on its data (the
real sector 6 follows as its own entry, all `E5`); taking it as 128, as
trs80gp does, shifts cylinders 34-39 by half a sector, and our reader would
then also see the leftover 128 bytes as a truncated second block. Accepting it
would take two rules fitted to one image, and the first would weaken the
all-headers test above, so the reader rejects it. The suite keeps it, plus a
`[Repaired]` copy with #347 and its block removed: a NEWDOS/80 data disk with
7 files, whose cylinders 29-39 are free in the GAT and all `E5`.

**DMK** stores raw track bytes. The 16-byte header is write-protect, track
count, little-endian track length, flags. Flag bit 4 is single-sided, bit 6 is
single-density size, bit 7 is ignore-density. **Bits 6 or 7 mean single-density
bytes are stored once; otherwise every single-density byte is doubled**, with
CRCs computed over the un-doubled bytes. Track length includes the 128-byte
header (0x1900 is the usual double-density value, 0x0CC0 single density; the
spec's max is 0x2940, but see below). Each track has 64 IDAM pointers, LSB/MSB, bit 15 for double density,
bit 14 undefined, offsets masked with 0x3FFF and including the header, in
ascending order and zero-terminated. Verified across the 84 DMK files present at
the time (the five NEWDOS/80 additions were checked the same way and agree): no
entries after a terminator, none out of order, and every file's doubling matches
its flags (checked by recomputing IDAM CRCs at both strides). Sector size codes
are 128, 256, 512, 1024.

**DMK files can hold a cylinder that the header doesn't count.** gw2dmk can
read one cylinder past the last and store it without counting it: the file is
one or two tracks longer than the header says. Ira counts nine such images in
his archive; for four of them the DOS proves the disk ends before that cylinder.
Emulators go by the header, so they don't see it. The reader loads such a
cylinder only when the file holds every track that the header counts, and then
takes each side whose whole track is in the file and is clearly real data:
sectors, every ID good and naming that cylinder, and every data CRC good. The
first side that fails ends it, so a re-read of the last cylinder (whose IDs name
that one) or noise is left out. Those tracks are never written, since emulators
wouldn't see the change (`sectorWriteProblem()`), so free granules there count
as missing; `trim` can keep the cylinder, and then counts it in the header.
Two disks of ours gained a cylinder this way (December 2026, #49): SmartNet's
84-11 Drive 1 got back cylinder 42 side 0 of its NEWDOS/80 files, and a Small C
disk (2 of 4) got a blank formatted cylinder 35.

**DMK files can have a 24-byte header.** cw2dmk declared the header's last field as an `unsigned long`, so built for a
64-bit computer it wrote 24 bytes instead of 16: the usual 12, four of padding, and the zero field in 8. All
of the tracks then start 8 bytes late. Quentin Barnes fixed it in January 2020 (commit d78b191 in his cw2dmk, first in
version 4.6.0). The file is 8 bytes longer than its header says, bytes 16 to 23 are zero, and with a 16-byte header no
pointer reaches an ID address mark, so it used to have no sectors. `decodeDmkFloppyDisk()` drops the 8 bytes from a file
like that, so saving a change writes an ordinary DMK. Ira has 28 such images, reads of one collection made in
December 2019 and January 2020.

**Track lengths can exceed the spec's 0x2940.** Eric Smith's dmklib (and its
`rfloppy` imager) stores an 8" double-density track as 0x2900 bytes plus the
header, so 0x2980, and sizes other tracks as `rate × 7500 / rpm` plus the header,
about 0x3154 for a 3½" high-density disk. The reader accepts up to 0x4000, all
that the pointers' 14-bit offsets can reach. None of the collection's 691 DMK
images (October 2026) is over 0x2940.

**DMK track length.** A DMK has one track length for every track, and an
emulator's Read Track returns the bytes after the table: half as many in single
density, where they're doubled. trs80gp's WD17xx (`wd17xx_f.cpp`, the
`op_ReadTrack` states) reads from one index pulse to the next, and its DMK track
(`fd_image_dmktrack.cpp`) wraps at the track length, so that's its count; Big
Five's check above passes there on a DMK of 0x18DF and fails on one of 0x1980.
Our emulator does the same since November 2026 (for HFE, the track's own cells).
xtrs doesn't: it gives a fixed 6,250 bytes (`TRKSIZE_DD`) whatever the length.
So copy protection that checks Read Track counts boots from a DMK only if its
track length is the disk's real turn, and only if every checked track has about
the same turn. Nothing needs the length to be a multiple of 16: David Keil's
description lists 0x0CC0, 0x14E0, 0x1900 and 0x2940 but asks for no rounding;
our reader and trs80gp take any length, xtrs any from 16 to 0x4000; and MAME's `dmk_dsk.cpp` takes
0x80-0x3FFF (not 0x4000, which our reader allows). On a single-density disk the
round-up alone could add 7 bytes to every Read Track. A DMK reader doesn't
continue a field across the end of the track, so a sector whose data crosses
the index needs a track longer than a turn.

**Size codes use only their low two bits**, as on the WD179x, so a code above 3
means `128 << (code & 3)`, which is also what the emulator's FDC does. (The
FD1771's non-IBM mode instead reads 16 × N bytes, but of the Model I DOSes only
VTOS 3.0 is known to use it.) No ID with a good CRC in the collection has a code above 3.

**Double-density CRCs cover A1 A1 A1, whatever the image stores before the
mark.** The controller finds an MFM address mark by its sync bytes, so they're
always 0xA1 to it, but some imagers caught the first one partway and stored
0x14, 0x15, or 0xA9 instead. Of the 655,822 double-density ID and data fields in
the collection's DMK images, 12 have a CRC that fails over the stored bytes and
passes over three 0xA1s: in `peter/Cornsoft-Brix-Development-newshell2-bath3`
and `bath4`, `diffs/Cornsoft-Micro-SynthDev-newshell-bath6`, and
`peter/Col 2 - 038 - No Box - 25 [T1-4 T2-1]`. None goes the other way, so the
reader uses constant 0xA1s for double density. (No real IDAM is within three
bytes of its track's start, where the stored sync bytes would be at the end of
the track instead.) The data mark search accepts any 0xF8-0xFB byte, not only
one after an 0xA1; in the collection that never picks a byte before the real
mark, and the 57 marks it finds with no 0xA1 before them are all on bad ID
fields that aren't really there (`MultiDOS II`, `Modem-80 v3.0`,
`Variable Finder`, described below).

**An IDAM pointer can point past the end of its track.** On
`ira/no-extract/TRSDOS v2.1 ... [Set 6].dmk`, track 17's last pointer is 4 bytes
before the end, a partial re-read of sector 0. Its ID field runs into track 18's
header, whose bytes decode as cylinder 17, sector 4, with no data mark, and
replaced the real sector 4 (a directory sector holding SYS0/SYS). The reader
drops pointers whose 7-byte ID field doesn't fit in the track. A real FDC would
have found the real sector anyway, since it searches again when no data mark
follows an ID. Of the 182 duplicate IDs in the collection at the time, none
other had a later copy that is worse than an earlier one; see the next note for
disks added since. Since then `Make-80 v1.2 [M1][Set 2][Disk 1 of 2]` (in
`ira/lk-410-crazy-errors/`) has six: tracks that end with a re-read of their
first sector, whose ID fits in the track but whose data mark doesn't, so the
later copy, with no data, replaced the good one. They're the only ones in the
collection. So a copy with no data field no longer replaces one that has one
(see the rule at the end of the next note).

**A data field can run past the end of its track too.** The reader treats a
data field whose data and CRC don't fit in the track as missing, just as it
drops ID fields that don't fit; otherwise its bytes, and its CRC, would come from
the next track's header. In October 2026 that was 62 data fields in 7 images, all
belonging to junk IDs (cylinder bytes that don't match the track): most on
`Make-80` above, the rest on `Macro-Mon`, `VS-100 Driver Disk [Set 3]`,
`MultiDOS II`, `High Resolution Driver Disk [Disk 1 of 2]`, and two of the stale
pointers in the next note. No decoded file changed.

**An IDAM pointer can be stale.** On `ira/basic-course/`, normal tracks hold 18
double-density sectors whose IDs are 342 bytes apart, starting at offset 175. A
few tracks hold only 17 or 16, spread out evenly (362 or 384 bytes apart), so
whatever wrote them laid out only the sectors it had: cylinder 37 of
`Model III Basic Course [Disk 1 of 2]` lacks sector 13, cylinder 39 of
`[Disk 2 of 2]` lacks 1 and 16, and cylinder 32 of `Monty Plays Monopoly`
lacks 5. Each of these tracks still has 18 pointers. The extra ones are the
18-sector layout's last slots (175 + 16 × 342 = 5647 and 175 + 17 × 342 = 5989),
which the writer didn't clear as the DMK spec requires, and on `Disk 2` they
come after the real pointers, out of order. At those offsets there's no ID mark
and no sync, only gap filler (`4E`, read as cylinder, side, and sector 78, with
a size code meaning 512 bytes) or sector data (`E5`). They have bad ID CRCs, so
the geometry ignores them, but they're kept as IDs. The sectors around them are
intact, with good CRCs. Yet Super Utility, run on these images, reports CRC errors
in exactly the sectors that hold a stale pointer (sector 18 on the first and
third disks, 15 and 18 on the second), so some software trusts the pointers. A
pointer whose byte isn't 0xFE is a sign of one.

**An IDAM pointer can point at data.** On `French Teacher #1 ... [Set 2].dmk`,
every track ends, after sector 9's gap, with about 50 bytes of what looks like
the formatter's own Z80 code (the same bytes on every track), and the imager
recorded each 0xFE byte in it as an IDAM: sectors 11, 66, and sometimes 22, all
with bad ID CRCs and no data mark. A real FD1771 wouldn't see them, since a data
0xFE lacks the address mark's missing clock bits. Counted as sectors, they made
the track span 67 and nothing decoded. Its 350 real sectors match Set 1's except
for the GAT's date (11/30/79 against 04/05/83). `Variable Finder` and
`Modem-80 v3.0` (Sets 1 and 3) are worse: after each track's ten single-density
pointers come eight double-density ones, back at lower offsets (so pointers
aren't always in ascending order), every 342 bytes, with bad CRCs, no data mark,
and sector numbers such as 0, 229, and 255. Those made the span 256, and the
ones claiming sector 0 replaced the real sector 0 of their track, which hid the
directory on cylinder 5. So two rules: `TrackGeometry` takes a track's sector
range, density, and size only from IDs whose CRC is good; and in both the DMK
reader's and the geometry's sector maps, a later duplicate doesn't replace an
earlier one whose ID CRC is good unless its own is too, nor (since `Make-80`,
above) an equally good one that has a data field when it has none. The bad IDs
stay in the geometry's sector list. These rules also let `MultiDOS II ... [Incomplete].dmk`
decode.

**A track whose IDs are all bad is unformatted.** Imagers also find 0xFE bytes
in the noise of tracks that were never formatted. `BFBDEM Basic Faster and
Better Demonstration` has 36 formatted cylinders in a 40-cylinder image, and
cylinders 36 to 39 hold 2 to 8 such IDs each. `Special Disk Formatter (Breeze
Computing)` formats only cylinders 0 to 4, and 17 of cylinders 5 to 34 hold
one to three. Every one of them has a bad ID CRC, a cylinder byte that doesn't
match its track, and almost never a data mark after it. Their sector numbers
(0 to 254) gave those tracks spans of up to 255, and gave the Breeze disk a
modal span of 1. So a track with no good ID gets no `TrackGeometry`, as if it
were blank, though its IDs stay in the sector list. A boot track like that
means the disk has no geometry and isn't decoded.

Some DMK files are **one track short** of what the header promises. Five in the
collection (`LD4-631.DSK`, the trs80gp sample, which is a DMK despite its
extension; `willus/ND80M3V3.dmk`; and `mloewen/FORMAT5`, `6`, and `11`) are
single-sided disks in images flagged double-sided. Every side-1 track is present
but unformatted, except the last one, which is missing. The reader loads the
whole tracks that are there and treats the rest as unformatted, without a
warning, since it's harmless.

**SCP** is raw flux. There are no SCP images in the collection, so that reader is
entirely untested.

**HFE** (HxC Floppy Emulator, also written by Gotek drives running HxC or
FlashFloppy) stores each track as its raw cell stream, one bit per half-cell,
already clocked. All 31 images in the collection (`telanoc/model{1,3,4}`) are
version 1 (`HXCPICFE`, format revision 0); v3 (`HXCHFEV3`) isn't supported. The
512-byte header is followed by a track list at `trackListOffset * 512` (u16 at
offset 18, in 512-byte blocks) of 4-byte entries: track data offset (u16, in
blocks) and track length (u16, bytes, both sides together). The sides are
interleaved in 512-byte blocks, 256 bytes of side 0 and then 256 of side 1, and
each side gets `floor(length/2)` bytes. Bits are stored least significant first.
Track lengths differ from track to track (24,932-25,006 on one image), so use
each track's own.

**Every image is clocked at 250 kbit/s, so one HFE bit is one MFM half-cell, even
on single-density disks.** A double-density byte is 16 cells, alternating clock
and data; the sync byte 0xA1 with its missing clock is the raw pattern 0x4489.
A single-density byte is 32 cells, four per data bit (clock, 0, data, 0), and an
address mark is a byte whose clock is 0xC7 instead of 0xFF. Since the cells are
already clocked, marks are found by pattern at every bit offset, which decides
the density per sector, not per track. That reads the single-density boot track
followed by double-density data tracks (Model I doublers) with no special case.
Treat each side's stream as circular: a sector whose data runs past the end
continues from the start.

**The header lies about everything but the layout.** The encoding field says
MFM on every single-density disk, and one image says FM at 249 kbps and 0 RPM.
Four single-sided images say 2 sides with side 1 blank, and several say 41 tracks
with the last one empty. So the geometry comes from the decoded sectors, not
the header. With that, all 31 images decode with every ID and data CRC valid.

**MFM data can contain a false FM address mark.** The bytes F5 7E followed by a
byte of 0x80 or more produce exactly the raw cells of an FM ID mark, and this
happens for real on 4 tracks of 2 images, producing fake sectors with bad CRCs.
Once a sector is accepted, the reader ignores every mark that starts before the
end of its data CRC. It must not instead drop sectors with bad CRCs, because
copy-protected disks have them on purpose.

**HxC MFM** is HxC's other cell stream format (#235), read by `HxcMfmFloppyDisk.ts`
using the HFE reader's sector finder. Its one image, Pete's Model II archive's
`Software/Other/LS-DOS/HANS02.IMD`, was named `.IMD`, so both HxC formats are now
recognized by signature whatever the file's name. The 19-byte header is all
little-endian: `HXCMFM\0`, the track count (u16), the side count (u8), the RPM (u16,
0 on that image), the bit rate (u16, 250), the interface mode (u8), and the offset of
the track list (u32). Each 11-byte entry is track (u16), side (u8), length (u32),
and file offset (u32). A track is one side's cells, contiguous, **most significant
bit first**.

**HxC MFM can store FM at FM's own rate,** two cells a bit (clock, data), not HFE's
four. On `HANS02` every track is single density at 10,419 or 10,420 bytes a turn,
which at 360 RPM is 500,000 cells a second, the cell rate of 8-inch FM. In HFE's
layout that's 20,838 bytes, so read as HFE cells nothing at all is found. The
reader tries each track as is and with every cell followed by a zero (HFE's
layout), and keeps whichever finds more sectors, so it needn't trust the bit rate.
On `HANS02` that finds 27 × 128 sectors (0-26) on cylinder 0 and 16 × 256 on the
rest, all single density, with every CRC good: LS-DOS 6.3.1. We don't write the
format: the disk is always write-protected, and `convert` makes DMK, HFE, or IMD
from it.

**IMD** (Dave Dunfield's ImageDisk) stores sectors, like JV3, but per track. It's
the usual format for Model II and other 8" disks, because it records each track's
data rate. After an ASCII header (`IMD 1.18: dd/mm/yyyy hh:mm:ss\r\n`, then a
free-form comment) and a 0x1A byte, the tracks follow until the end of the file.
Each track has five header bytes:

- **Mode:** 0-2 is FM and 3-5 is MFM, at 500, 300 and 250 kbit/s.
- **Physical cylinder.**
- **Head:** the physical side is bit 0. Bit 7 means a cylinder map follows, and
  bit 6 a head map.
- **Sector count.**
- **Size code:** the size is 128 << n. 0xFF means a table of 16-bit sizes follows,
  which MAME supports but no image in the collection uses.

Then come the sector numbering map (the ID-field sector numbers in physical order,
so interleave survives), the optional cylinder and head maps (ID-field values that
differ from the physical position), and one record per sector. A record's type
byte decides what follows:

- **0:** no data (the ID was found, the data wasn't).
- **Odd (1, 3, 5, 7):** the full data follows.
- **Even (2, 4, 6, 8):** one fill byte follows.
- **Deleted data mark:** 3, 4, 7 and 8.
- **Data error:** 5 to 8.

There are no gaps, CRC bytes, or exact data marks, so an F9 or FA mark is lost:
it's deleted or not. The reader leaves type-0 sectors out of the geometry, and,
like the HFE reader, describes sectors by their physical position but returns
them with their ID-field position.

**Measured on the 368 IMD images in Pete's Model II archive** (13 copied into
`model2/`):

- **Versions:** the headers run from 1.08 to 1.18, and some were written by
  converters (`IMD DMK ...`, `IMD TD 1.5 ...`, the HxC software, and keirf's
  Disk-Utilities).
- **Model II layouts:** cylinder 0 is FM, 26 × 128, numbered 1-26 (the IBM 3740
  format). The data cylinders are MFM:
  - 26 × 256 for TRSDOS 1.x and 2.0.
  - 16 × 512 for TRSDOS-II 4.x and Xenix (most of the archive).
  - 8 × 1024 for Lifeboat and Aton CP/M.
  - 30 × 256 numbered from 0, after a 27 × 128 FM cylinder 0 also numbered from
    0, for LS-DOS 6 and DOSPLUS II.
- **Other layouts:** some CP/M disks are FM 26 × 128 throughout. A few Model
  I/III/4 disks are 5¼" at 250 kbit/s.
- **Map use:** one image (`model2/CPMPLUS4.IMD`) uses a cylinder map, and none
  uses a head map.
- **Missing signature:** 11 images don't start with `IMD`, because someone
  replaced the signature line with a comment. Find the 0x1A; don't check the
  signature.
- **HxC empty tracks:** the HxC software writes empty tracks (0 sectors, on
  side 1 of single-sided disks) with mode 0x81 or 0x82, so the mode is only
  checked on tracks that have sectors.
- **Damaged files:**
  - `model2/TD2BLANK.IMD` and one other image end with a stray 0x0A, probably from a
    text-mode transfer.
  - Two AXX-2037 diagnostics images (`model2/AXX-2037-051286-WORK.IMD`) have 77
    good tracks followed by appended junk.
  - The reader keeps every complete sector before the first invalid header or
    record, and logs a warning for the rest. It doesn't set the file's error,
    because an error stops the disk from being opened at all.
- **Not IMD:** one `.IMD` is really an HxC `HXCMFM` file.

## Sector IDs that name another side

A sector's ID field names its cylinder, side and number, and the side needn't be the side it's on. Ira's NEWDOS/80
1.0 data disks have side 1 in every sector of side 0 (his system disk has 0), and so do several single-sided disks
in the collection (an LDOS 5.1.4 disk, ST80-III, BFBDEM); a double-sided one (SuperCop) has it wrong on half its
sectors. Readers look sectors up by where they are, and so must writers: `SectorOverlay` used to commit a change to
the position in the changed sector's ID, so on these disks a write went to a sector that doesn't exist (and was
lost while the command reported success) or to the other side. It commits by the position written now (November
2026).

## Writing the image formats

How `FloppyConvert.ts` writes the five formats (DMK, JV1, JV3, HFE, IMD), and what each leaves out.
Writers produce an image, decode it with the format's reader, and `compareFloppies()` compares the
two disks sector by sector, so everything below is what a reader can read back.

- **Time slots.** DMK and HFE tracks use one unit of time, a double-density byte (16 HFE cells, one
  DMK byte). A single-density byte takes two, which is why DMK doubles them and HFE gives them 32
  cells. `TrackStream` holds a track as bytes with a density and a flag for the special clock bits
  (the three 0xA1 sync bytes before a double-density mark, and a single-density mark), so DMK to
  HFE and back is a change of encoding, and a track with both densities lines up in both. A turn of
  a 5¼-inch track is 6,250 slots (100,000 cells, 12,500 bytes a side), and of an 8-inch track 10,416.
- **Raw formats keep their bytes.** DMK to HFE and HFE to DMK keep the track's bytes (gaps,
  filler, copy-protection), and the HFE round trip of a FORMAT-made DMK comes back byte for byte up
  to the end of the HFE's turn, with the track length 6,378 (the turn and the table).
  Only the bytes' special clock flags have to be rebuilt, from the IDAM table (DMK) or the marks found
  in the cells (HFE).
- **Sector formats get synthesized tracks.** JV1, JV3 and IMD have no gaps, so a DMK or HFE made
  from them is laid out as a FORMAT would: the matching DOS's gaps when the track is exactly that
  DOS's (TRSDOS 2.3's 10 sectors, LDOS's 18 in double density, TRSDOS 1.3's 18 from 1), otherwise
  trs80gp's generic layout (40 FF, then 6 00, ID, 11 FF, 6 00, data, 10 FF in single density; 60 4E,
  then 12 00, 3 A1, ID, 22 4E, 12 00, 3 A1, data, 24 4E in double). If the track doesn't fit in a
  turn, the gaps shrink to a minimum, and then the last sectors are left out. Sectors keep the
  order they have in the source; a JV1 has none, so TRSDOS 2.3's interleave is used.
- **HFE header** (matching the real-hardware images in `telanoc/`): revision 0, encoding 0 (MFM,
  even for single density), bit rate 250 kbit/s, 300 rpm, interface mode 7 (generic Shugart DD),
  byte 0x11 and the rest of the header 0xFF, track list at block 1, write allowed 0xFF, single step
  0xFF, no alternate track 0 encoding. Each track is 25,000 bytes (the two sides interleaved, 49 blocks),
  and track *n* is at block 2 + 49*n. A side with no data is filled with 0xAA. The 8-inch values (500 kbit/s,
  360 rpm, 41,664 bytes a track) are our choice and no real image has checked them.
- **The missing clock of a sync byte.** An 0xA1 sync is an ordinary MFM byte but for its sixth clock
  cell, the third zero's, which is left out (cell 10 of its 16, giving 0x4489).
- **Imager tracks are longer than a turn.** DMK tracks from real-drive imagers are 0x1980 (6,400
  slots) or more, and a sector near the end can run past the turn. In a real HFE it continues at the
  start of the track, so the converter moves that part there (and a DMK made from an HFE with such a
  sector has a longer track to hold it). Everything else past the turn is gap or a repeat of the start
  and is dropped.
- **Pointers that aren't IDs.** An IDAM pointer can aim at a byte that isn't 0xFE, or at a 0xFE inside
  a data field (the "stale" and "points at data" cases above). Giving those marks would change the data they
  sit in, so the converter marks only IDs with a good CRC, or in double density two sync bytes in front.
  An ID written inside the previous sector's data field (copy protection) keeps its marks, but our HFE
  reader ignores marks inside a data field (it has to, because MFM data can look like an FM mark), so
  that sector is reported as missing though its cells are there.
- **What each writer can't hold**, and what the report calls it:

  | Format | Can't hold | Reported as |
  |---|---|---|
  | DMK | nothing, but IDs inside data fields and junk pointers need the marks above | |
  | HFE | an ID with no data mark after it (the reader finds sectors by their data marks) | sector missing |
  | JV3 | duplicate sector numbers; a track other than the ID's; sectors without data; bad ID CRCs; sector numbers above 39 and cylinders above 99 (our reader rejects the file otherwise) | sector missing, ID field cylinder or side, ID CRC |
  | IMD | two densities on one track (the less common is dropped); bad ID CRCs; which deleted mark (0xF8, 0xFA, or 0xF9); sector sizes above 8,192 | sector missing, exact data address mark, ID CRC |
  | JV1 | anything but single-sided, single density, 10 × 256 numbered 0-9; marks (other than the 0xFA it makes up for cylinder 17); CRC errors; the order of the sectors. A missing sector is 0xE5 | sector missing, deleted mark, data CRC error, sectors added |

  DMK and HFE keep a CRC error by writing a wrong CRC, and JV3 and IMD with a flag (one, for the data).
  Mixed density per track (single density on cylinder 0, double after it) survives in DMK, HFE, JV3 and
  IMD, whose mode byte is per track.
- **IMD mode bytes.** Five-and-a-quarter-inch disks use 250 kbit/s (modes 2 and 5, as in the two such
  images in the collection) and 8-inch use 500 (modes 0 and 3, as every Model II image does). The
  header is `IMD 1.18: dd/mm/yyyy hh:mm:ss`, a CR LF, and a comment line, then 0x1A.
- **Sizes.** The disk size is taken from the source when it says (DMK track length, IMD mode,
  HFE bit rate), else the 5¼-inch size unless some track doesn't fit in it. A DMK made from sectors
  (JV1, JV3, IMD, SCP) has tracks of 0x1900 (5¼ inch) or 0x2940 (8 inch) bytes, longer if a track needs
  it, rounded up to 16.
- **A DMK made from an HFE gets the HFE's turn.** Its track length is the median turn of the HFE's
  tracks (in slots) plus the table, not rounded, so that Read Track on the DMK returns about what the
  real disk does (see "DMK track length" and "Big Five's Read Track check"). The median, not the
  longest, because an imager can record one track longer than the rest: Attack Force's cylinder 0 is
  6,400 slots and the others 6,234-6,242. The length is longer only if a track's sectors need it (a
  sector that crosses the index); past the last sector there's only gap, and that's what's cut. Before
  this, the length was the longest track rounded up to 16, never below 0x1900. Of the suite's 32 HFEs
  (November 2026), 27 now get 6,378 (turns of 6,250), three 6,382, one 6,351 and one 6,400 (its turns
  are 6,272, as if it had been made from a DMK of 0x1900), against 6,400 for all of them before; every
  one still converts with nothing lost, and regress is unchanged.
- **Two reader rules came out of it.** The HFE reader read a size code above 3 as 256 bytes and now takes
  the low two bits as DMK does (there are none in the 32 HFE images), and it picks among sectors with the
  same number by `laterSectorReplaces()` as the geometry and the DMK reader do (it took the first; there
  are none in the suite). Without that, a dual-boot disk, which has the same sector numbers in both
  densities on one track, read as another file system after converting to HFE.
- **SCP** is read as sectors only: its flux isn't turned back into track bytes. There are no SCP images
  to test with.

**Results on the collection** (October 2026; 1,584 floppy images; every image was converted to each other
format, read back, compared, and converted back; "lossless" means no loss kind in the report):

| From → to | Images | Refused | Lossless | Lossless back | Losses in the others |
|---|---|---|---|---|---|
| DMK → HFE | 1,506 | 0 | 1,428 | 1,428 | bad-ID-CRC junk (37), missing sectors (45): IDs with no data mark and IDs inside data fields |
| DMK → JV3 | 1,506 | 0 | 1,367 | 1,367 | IDs that say another side (36), junk (39), missing (91): duplicates, no data, sector numbers over 39 |
| DMK → IMD | 1,506 | 0 | 1,157 | 1,156 | data mark 0xFA (320), junk (39), missing (26, mostly dual-boot tracks with both densities) |
| DMK → JV1 | 1,506 | 869 | 200 | 200 | missing, marks, IDs, densities |
| HFE → DMK, JV3 | 32 | 0 | 32 | 32 | |
| HFE → IMD | 32 | 0 | 29 | 29 | data mark 0xFA (3) |
| IMD → DMK | 23 | 0 | 23 | 23 | |
| IMD → HFE | 23 | 0 | 22 | 22 | one with a sector that HFE can't hold |
| IMD → JV3 | 23 | 0 | 21 | 21 | a cylinder map (1 image), sectors JV3 can't hold (2) |
| JV1 → DMK, JV3, HFE | 9 | 0 | 9 | 9 | |
| JV1 → IMD | 9 | 0 | 0 | 9 | the 0xFA directory mark, in all |
| JV3 → DMK, HFE | 14 | 0 | 14 | 14 | |
| JV3 → IMD | 14 | 0 | 11 | 11 | data mark 0xFA (3) |

Every converted image decoded as its new format, and the files of every disk with a file system
were identical afterward, except where the report said sectors were lost or added (JV1 fills a
cylinder that the source never formatted with 0xE5, where the file systems read a missing sector as
zeros). The comparison of files is part of the report, and also stops a conversion unless
`--force` is given.

## Track layouts by DOS

What each DOS's FORMAT writes, as `TrackLayout.ts` reproduces it. Measured on the
blank disks in `simple/trs80gp/formatted/` (made by trs80gp's emulated DOSes: the
DMKs `m1-ldos`, `m3-ldos`, `m3-trsdos`, `m4-lsdos`, `m4-trsdos`, all one-sided) and
on the real-hardware HFE images in `telanoc/`, which add two-sided disks. Only
one-sided blanks exist for the Model III and 4 DOSes, so every two-sided fact comes
from the HFEs. Sector size is 256 (size code 1) everywhere, and the fresh-sector data
address mark is 0xFB. No layout writes an index address mark. All lengths are bytes.

| Layout | Density | Sectors | Interleave (cylinder 0) | Filler | Lead gap | ID sync | Gap 2 | Data sync | Gap 3 | ID to ID |
|---|---|---|---|---|---|---|---|---|---|---|
| TRSDOS 2.3, Model I | FM | 10, from 0 | 0 5 1 6 2 7 3 8 4 9 | `E5` | 14 FF | 6 | 12 FF | 6 | 12 FF | 302 |
| LDOS 5.3 / LS-DOS 6.3 | FM | 10, from 0 | 0 5 1 6 2 7 3 8 4 9 | `E5` | 14 FF | 6 | 12 FF | 6 | 14 FF | 304 |
| LDOS 5.3, Models I and III | MFM | 18, from 0 | 3:1: 0 6 12 1 7 13 2 8 14 3 9 15 4 10 16 5 11 17 | `6D B6` | 32 4E | 12 | 22 4E | 12 | 24 4E | 342 |
| LS-DOS 6.3 / TRSDOS 6.2, Model 4 | MFM | 18, from 0 | 2:1: 0 9 1 10 2 11 3 12 4 13 5 14 6 15 7 16 8 17 | `6D B6` | 32 4E | 12 | 22 4E | 12 | 24 4E | 342 |
| TRSDOS 1.3, Model III | MFM | 18, from 1 | 1 4 7 10 13 16 2 5 8 11 14 17 3 6 9 12 15 18 | `E5` ending in `(c) 1980 Tandy  ` | 64 4E | 8 | 22 4E | 12 | 24 4E | 338 |
| Montezuma Micro CP/M 2.2, 18 × 256 | MFM | 18, from 1 | plain order: 1 2 3 ... 18 | `E5` | 32 4E | 12 | 22 4E | 12 | 24 4E | 342 |
| Montezuma Micro CP/M 2.2, 10 × 512 | MFM | 10, from 1 | plain order: 1 2 3 ... 10 | `E5` | 32 4E | 12 | 22 4E | 12 | 24 4E | 598 |

The MFM sync (three A1 before every mark) follows the ID sync and data sync zeros;
"ID to ID" counts it. After the last sector the track is gap bytes to the end.

- **Interleave generator.** One rule gives every order above: sector k (counting from
  the first) goes in position k × step, or the next free position. The steps are 2
  (TRSDOS 2.3, LDOS and LS-DOS single density, LS-DOS double density), 3 (LDOS double
  density) and 6 (TRSDOS 1.3).
- **Skew.** TRSDOS 2.3 and TRSDOS 1.3 start every track at their first listed sector.
  LDOS and LS-DOS rotate the start of each cylinder along the interleave: on a
  one-sided disk by 7 positions per cylinder in single density, 13 in LDOS double
  density, and 10 in LS-DOS double density (matching the `S5TBL`, `D5TBL` skews in
  FLOPPY_WRITING.md's reading of the LS-DOS source). On a **two-sided** disk it is one
  more per cylinder (8, 14, 11), and side 1 starts one position after side 0 of the
  same cylinder. Checked on all tracks of two-sided LDOS single density (Model I), LDOS
  double density (Models I and III) and LS-DOS (Model 4), where the generator matches
  every track. So the Model I's LDOS 3:1 double-density order and skew of 13 (read
  from FORMAT's code) are confirmed, and Model I and III LDOS double density are the
  same layout.
- **Lead gap.** The trs80gp DMKs are one byte shorter (13 FF, 31 4E, 63 4E) than the
  HFEs and the LS-DOS FORMAT table (14, 32, 64): the first byte after the index is
  lost in those images. The layouts use the longer values; everything else (the gaps
  between sectors, so every ID-to-ID distance) matches the blanks exactly.
- **What isn't format.** Boot and system sectors, the directory (data address mark
  0xF8, filler 0x00 on LDOS), and a sector the DOS has rewritten (its sync before the
  data mark is often one zero short) all differ from a fresh format. TRSDOS 2.3's HFE
  is a system disk, so its filler is read only from the sectors no file uses.
- **Variants that don't match.** `telanoc/model4/m4_ld63_ds_dd_{40,80}_blank` (LS-DOS
  6.3, real hardware) has the same order and skew as above but an IBM-style track: 80
  4E, 12 00, three C2, an index mark FC, 50 4E, then the sectors with a 12-byte 4E gap
  3 (330 bytes ID to ID, first A1 158 bytes from the start). trs80gp's LS-DOS blank
  and FORMAT's table have the 342 layout, which the code uses. Two other system disks
  were not made by a plain FORMAT: `m3_ld53_ss_dd_40_system` is LDOS 3:1 with the start
  moving back 3 positions each cylinder, and `m4_ld63_ss_dd_40_system` is the LDOS 3:1
  order on every cylinder after the first, starting at the same sector.
- **Montezuma's tracks** (the last two rows) were measured on FORMAT's own output, tracks 0, 6, and 39 on
  both sides of the one- and two-sided disks, 40 cylinders, both sector sizes: the same gaps in both
  shapes, sectors in plain order on every track with no skew from one cylinder or side to the next, side
  1's ID fields numbered side 1 and the cylinder of their track, and the same sector size code on both
  sides. Fresh data is `E5`, with no tail. The real tracks end a byte differently from ours (one more zero
  where our padding of gap bytes ends); nothing reads that.
- **Unmeasured.** TRSDOS 2.3's lead gap (14 FF then six zeros before the first ID,
  from the HFE), and everything about two-sided TRSDOS 1.3 and 2.3 disks. The Model I
  LDOS system disk's cylinder 0 is single density on a double-density disk.

## Blank data disks by DOS

What a DOS's FORMAT puts on a new data disk, after the tracks (see "Track layouts by DOS"), as
`formatTrsdosDataDisk()` in `TrsdosFormat.ts` writes it. Measured on the formatted blanks in
`simple/trs80gp/formatted/` (one-sided: LDOS 5.3 on the Models I and III, LS-DOS 6.3, TRSDOS 6.2,
TRSDOS 1.3), on a TRSDOS 2.3 data disk, and for two sides, 80 cylinders and both densities on the
real-hardware LDOS 5.3 and LS-DOS 6.3 images in `telanoc/`. For the LDOS line, FORMAT's source
(`format1.asm`, `format2.asm`) agrees with the disks. Every sector of the five blanks (data and
data address mark) is reproduced exactly; the hardware images agree on every structure sector
except the drive-select bits in the media block (see below).

**What the DOSes share (the 2.3 family: TRSDOS 2.3, LDOS 5.3, TRSDOS 6.2, LS-DOS 6.3).**

- **The directory cylinder** is the middle one, cylinders divided by two (17, 20, 40), searching
  outward past locked-out cylinders. TRSDOS 2.3 and 1.3 always use 17. The whole cylinder, both
  sides, is the directory: GAT, HIT, then entry sectors, every one with the directory's data
  address mark (0xF8 on the LDOS line, 0xFA on TRSDOS 2.3, in single density).
- **The GAT** (directory sector 0). Bytes 0x00-0xCA are 0xFF; then each existing cylinder gets the
  free byte, `0xFF << granules per cylinder`, truncated to 8 bits (0xFC, 0xF8, 0xF0 or 0xC0 for 2, 3, 4
  or 6 granules). The lockout table at 0x60 gets a copy of that, before anything is marked used.
  Then granule 0 of cylinder 0 is marked used (the boot granule) and the directory cylinder is set
  to 0xFF. Cylinders past the end stay 0xFF in both tables. The master password hash is at 0xCE, the
  disk name (8 characters, space padded) at 0xD0 and the date as `MM/DD/YY` at 0xD8; FORMAT's
  defaults are "DATADISK" and "PASSWORD".
- **0xCB-0xCD**: 0x21, 0, 0 on TRSDOS 2.3; 0x53 on LDOS 5.3, 0x62 on TRSDOS 6.2, 0x63 on LS-DOS 6.3,
  then cylinders minus 35, then 0x80 (data disk) plus 0x40 (double density), 0x20 (two sides),
  0x08 (new date style: LDOS 5.3 and LS-DOS 6.3 set it, TRSDOS 6.2 doesn't) and granules per side
  minus one.
- **0xE0, the AUTO command**: an empty one (0x0D, then spaces) on TRSDOS 2.3 and LDOS 5.3; zeros on
  TRSDOS 6.2 and LS-DOS 6.3.
- **The media block** (TRSDOS 6.2 and LS-DOS 6.3) at 0xF5: 0x03, then "LSI" (TRSDOS 6.2) or "631"
  (LS-DOS 6.3.1), then the drive control table's last seven bytes: flags 1 (0x44 double density,
  0x04 single), flags 2 (0x40, plus 0x20 for two sides, plus the drive FORMAT ran in: 0x02 on trs80gp's
  blanks and 0x01 on the hardware ones; we write 0x02), current cylinder 0, highest cylinder,
  sectors per track minus one, granules per side minus one over sectors per granule minus one
  (0x45, or 0x24 in single density), and the directory cylinder. LDOS 5.3 has no media block.
- **The HIT** (sector 1): 0xA2 for BOOT/SYS, then 0xC4 for DIR/SYS (0x2C on TRSDOS 2.3), zeros.
- **BOOT/SYS and DIR/SYS** in the first entry of directory sectors 2 and 3: attributes 0x5E and
  0x5D (system, invisible, in use, protection level 6 and 5), five sectors for BOOT/SYS (one extent,
  cylinder 0 granule 0, one granule) and for DIR/SYS the number of sectors in the cylinder, at most
  34, one extent covering every granule of the directory cylinder. Bytes 16-19 (the two password
  hashes) and the unused extents differ by DOS:

  | | BOOT/SYS bytes 16-19 | tail | DIR/SYS bytes 16-19 | tail |
  |---|---|---|---|---|
  | TRSDOS 2.3 | `60 7F 1F B2` | `FF FF` and zeros | `A7 1D F9 E5` | `FF FF` and zeros |
  | LDOS 5.3 | `AE 01 00 00` | eight `FF` | `AE 01 96 42` | eight `FF` |
  | TRSDOS 6.2 | `F6 37 F5 9C` | eight `FF` | `F6 37 96 42` | `FF FF` and zeros |
  | LS-DOS 6.3 | `F4 71 00 00` | eight `FF` | `F4 71 96 42` | `FF FF` and zeros |

  The rest of the directory is zeros. DIR/SYS's size stops at 34 sectors because the HIT can't
  address more (a two-sided 18-sector cylinder has 36), yet FORMAT writes the last two sectors too.
- **The LDOS line also writes** a system information sector in cylinder 0 sector 2 (the release
  number at byte 0; TRSDOS 6.2 and LS-DOS 6.3 add an empty AUTO, 0x0D, at 0x20) and a copy of the GAT
  in cylinder 0 sector 3, made after the directory cylinder is marked used. TRSDOS 2.3 leaves
  cylinder 0 sectors 1-9 as the format filler.
- **Boot sectors.** The data-disk boot sector goes in cylinder 0 sector 0, and on the LDOS line also
  sector 1 (the same code on the Model III and 4; two different sectors on the Model I, where the
  first loads the second). Byte 2 holds the directory cylinder (0x00, 0xFE, cylinder). They are
  the only DOS-specific code on the disk and how most tools identify the formatter, which is why
  `formatTrsdosDataDisk()` takes them from the caller; it patches byte 2 and nothing else (the
  boot step rate, for one, stays as in the source disk).
- **A Model I LDOS disk in double density** (Ira's, from LDOS 5.3.1's FORMAT under the FDUBL doubler
  driver, December 2026) is double density on every cylinder, cylinder 0 included: 18 sectors, the same
  layout as the Model III's. The single-density cylinder 0 (10 sectors) that some Model I
  double-density LDOS disks have is SOLE's, which makes a system disk bootable by the Model I's ROM; a
  data disk doesn't get one. Our Model III double-density disk with the same name, date and size matched
  it in all 720 sectors but the two boot sectors, which are the Model I's: the single-density Model I
  pair except byte 2 and the boot step rate (sector 0 byte 0xBC, the seek command, 0x1B rather than
  0x18; sector 1 byte 0x10, the rate ORed into the drive's DCT, 0x03 rather than 0x00). Ira answered
  FORMAT's step-rate question with Enter, so 0x1B and 0x03 are its default there; the single-density
  blank's rate came from however trs80gp's disk was made.

**TRSDOS 1.3** writes much less. The boot sector is cylinder 0 sector 1 (byte 0 0xFE, byte 1 the
directory cylinder, 17) and sector 2 holds "Not a SYSTEM Disk", both with data address mark 0xF8;
cylinder 0's other sectors are the format filler. The directory cylinder is 17, with its sectors
numbered from 1: the GAT in sector 1 is a byte per cylinder with a bit per used granule, six
granules (so unused bits are clear), 0x01 for cylinder 0 and 0x3F for cylinder 17, zeros everywhere
else, including the existence table at 0x60 and the part past the last cylinder; the master password
at 0xCE (1.3's own hash: "PASSWORD" 0x8FD3, none 0x5CEF), name and date at 0xD0 and 0xD8, and zeros
for the AUTO command. The HIT in sector 2 is zeros except the sixteen system file slots at 0xE0, all
0xFF (none). Sectors 3-18 are sixteen empty sectors of 48-byte entries that end with the format's
"(c) 1980 Tandy" filler. All use the normal data address mark. A data disk has no BOOT/SYS or
DIR/SYS entries.

**Not measured**: two-sided or 80-cylinder TRSDOS 2.3 and 1.3 (neither DOS formats them), single
density on the Model 4 (the hardware LS-DOS image is the only evidence), and two-sided or 80-cylinder
double-density LDOS disks for the Model I (only the one-sided 40-cylinder one above).

## Hard disk images

Hard disks are `HardDisk` objects, not `FloppyDisk`s: a flat array of 256-byte
sectors addressed by (cylinder, head, sector), with none of a floppy's recording
details. Each partition is a `HardDiskPartition`, which implements `DiskVolume`
(the part of a floppy that the TRSDOS decoder uses), so the same `Trsdos` class
reads floppies and partitions. LDOS 5, LS-DOS 6, DOSPLUS 3, NEWDOS/80, and MultiDOS partitions
are read and written.
Everything below was measured on the images in `disks/hard/`, and agrees with *The
Programmer's Guide to TRSDOS Version 6* (`TRSDOS/`), the drive control table (DCT)
in section 4.2, PDF pages 32-35.

**Why not a subclass of `FloppyDisk`:**
- A `FloppyDisk` models a floppy's recording: density, CRCs, data marks, sector
  sizes, mixed geometry and `formatTrack()`, with a `SectorInfo` for every
  sector, which would be 262,144 meaningless objects for a 64 MB disk.
- The emulator's floppy controller accepts any `FloppyDisk`, and a hard disk
  belongs on a different controller (the WD1010, below).
- A hard disk isn't one file system but several partitions, whose layout lives
  in the driver's configuration, so the unit a decoder reads is a partition.

The decoders only use a small part of a floppy, so that part is the `DiskVolume`
interface, and only `Trsdos` uses it so far. Every reference we looked at made
the same split: Matthew Reed's tools (`~/others/matthew-reed-tools`) have
`THardImage` beside `TFloppyImage`, and trsfs and trs80gp have `hd_image*.cpp`
beside `fd_image*.cpp`.

**References for hard disks:**
- Matthew Reed's HDV1 spec, <https://www.trs-80.com/sub-tips-file-formats.htm#HDV1>.
- George Phillips' xfile (<https://48k.ca/xfile.html>, public, with source): its
  `hd_image_*.cpp` read HDV1, HDV2, DREM and `.emu` images. They're the same files
  as trsfs's (`~/others/trsfs`, Peter Phillips' private reader) and close to
  trs80gp's `lib/` (`~/others/trs80gp`).
- Matthew Reed's tools (`~/others/matthew-reed-tools`): `DiskImage/hdv1.cpp`,
  `hdv2.cpp`, and `FileSystem/LDOS.cpp`, whose partition walk and hard disk GAT
  handling were the model for ours; also `NEWDOS80.cpp`, which reads NEWDOS/80
  hard disks.
- FreHD's source (GPL, <http://www.vecoven.com/trs80/trs80.html>, release 2.14 and
  github.com/fvecoven/FreHDv1): the PIC firmware's `trs_hard.c` (opening an image,
  the header, sector addressing), `trs_extra.c` (its extra commands) and the Z80
  boot ROM's `frehd.inc` (ports, and the auto-boot DOS codes).
- Tandy and LSI's LS-DOS 6.3 hard disk drivers and formatter, in Pete's Model II
  archive (github.com/pski/model2archive, `Other/I_III_4/MAD Soft/LS-DOS 6.3.x
  Source Code/LS-DOS-6.3.0-tree/trshard/`): `trshd6.asm`, `hdwd6a.asm`,
  `hdform6.asm` and others. They show the WD1010 ports and how the DCT's head
  offset and DBLBIT are used.

### The HDV file

The format of xtrs, FreHD and sdltrs. Matthew Reed designed it for his emulator;
his spec is at <https://www.trs-80.com/sub-tips-file-formats.htm#HDV1>. George
Phillips' xfile (<https://48k.ca/xfile.html>) is a public reader for HDV1, HDV2,
DREM and `.emu` images.

- **Layout:** a 256-byte header, then 256-byte sectors in cylinder order, head by
  head within a cylinder: byte offset = 256 + ((cylinder × heads + head) × 32 +
  sector) × 256. Every disk has 32 sectors per track, numbered from 0.
- **Header:** bytes 0-1 are `56 CB`. Byte 2 is the version, `0x10` (xtrs, FreHD) or
  `0x11` (David Keil's emulator, which Reed's spec doesn't mention); we accept
  those two. Byte 4 is 1 (header blocks) and byte 6 is the media type, 0 for a
  hard disk. Bit 7 of byte 7 is write protect. Bit 0 of byte 8 means auto-boot,
  and then byte 11 says which DOS. Reed's spec defines 0-3, and FreHD's boot ROM
  (`frehd.inc` in the FreHD source, <http://www.vecoven.com/trs80/trs80.html>)
  defines all six: 0 = LS-DOS 6.3.1, 1 = Model III LDOS 5.3.1, 2 = CP/M,
  3 = Model III NEWDOS/80 2.5, 4 = Model I LDOS 5.3.1, 5 = Model I NEWDOS/80 2.5.
  Byte 11 matches that table on every sample (`m1-ldos531-keil.hdv` has 4, Model
  I LDOS, and `m1-newdos80v25.hdv` has 5) except `m1-dosplus35-keil.hdv`, a Model
  I DOSPLUS 3.5 image, which has 6, a value FreHD 2.14 doesn't define. Byte 29 is the sectors
  per cylinder, 0 meaning 256. Byte 26, if not zero, is the heads; otherwise the
  heads are the sectors per cylinder ÷ 32. Byte 26 is 0 in every sample.
- **Where the images deviate from the spec:**
  - Byte 5 must be 4 according to the spec, but FreHD's firmware writes 1 when it
    creates an image, so we don't check it.
  - The cylinder count (bytes 27-28) is wrong in most images: one says 203
    cylinders and holds 840. Only the file length is trustworthy, so cylinders =
    ceil((length - 256) / (heads × 32 × 256)).
  - A file can end partway through a cylinder (`m4-lsdos631.hdv` stops after head
    3 of its last cylinder, and its four partitions use only heads 0-3), so
    sectors past the end of the file don't exist.
  - **Files that are missing their end.** The header's count is never too high in our samples (when it's
    wrong, it's too low), so one that's higher than the file's means that the end is missing.
    `describeShortHardDisk()` warns about that. When the header doesn't settle it, it looks for an LDOS-family
    boot sector, outside the partitions that we found, whose GAT gives more cylinders than are left in the
    file, or whose directory is past the end. No sample sets it off.
  - The checksum (byte 3) matches the spec's formula in no sample. We ignore it.
  - Unused sectors hold filler (`E5`, `FF`, `6DB6` or `00`), so a sector's mere
    existence is no evidence of anything.
- **F48:** bit 1 of byte 8 marks the 8-inch FreHD's extension for the Model II
  (xfile documents it): bits 3-2 give the sector size and byte 29 becomes sectors
  per head. `F48HardDisk.ts` reads the ones that hold Xenix or TRSDOS-II (see "F48
  hard disks"); `HdvHardDisk` rejects the rest.

### Partitions

A partition is a block of whole cylinders and whole heads: a cylinder offset, a
head offset, a cylinder count and a head count. The samples split either by head
(each partition one head across every cylinder: `m1-ldos531-keil.hdv`,
`m3-ldos531.hdv`, `m4-lsdos631.hdv`) or by cylinder (every head, over a run of
cylinders: `hxchard-lsdos6-6part.hdv`, `m4-lsdos631-st251.hdv`,
`hxchard-ldos5-6part.hdv`).

LDOS sees a partition as a floppy with one side and long tracks: logical cylinder
*c* has `heads × 32` sectors, and logical sector *s* of it is physical sector
*s* % 32 of head (head offset + ⌊*s* / 32⌋) of cylinder (cylinder offset + *c*).
The lump model (see "The lump model") then applies unchanged: one allocation
side, a lump is a cylinder, `granulesPerLump` is the granules per cylinder,
`sectorsPerGranule` is `heads × 32` ÷ that, and `firstDataCylinder` is 0.

- **Boot sector:** logical (0, 0), the partition's first sector. It starts
  `00 FE`, and byte 2 is the directory cylinder, relative to the partition, as on
  floppies. Every partition of every LDOS and LS-DOS sample has this. DOSPLUS's
  system partition starts `F3 FE`, as DOSPLUS floppies do (see "Boot sector
  prefixes"), so we accept any first byte and mask byte 2 with 0x7F.
- **Directory:** the GAT is sector 0 of the directory cylinder and the HIT is
  sector 1, then up to 32 entry sectors; a cylinder with fewer sectors has fewer.
  They run across heads, so with 6 heads, entry sectors 30 and 31 are on head 1.
- **Trap:** sector 3 of each partition's cylinder 0 holds a copy of its GAT (a
  stale one on some disks), followed by filler where the HIT should be. Only
  accept a GAT at sector 0 of the cylinder that the boot sector points to.
  FORMAT writes that copy once, when it builds the GAT ("Write copy of GAT into
  0/3" in Tandy's `hdfmt2.asm`, `trshard/` in the LS-DOS 6.3 source, the same
  routine as the floppy FORMAT's). We found no other code in that source tree
  that reads or writes it, so it's a snapshot of the freshly formatted GAT, and
  nothing keeps it current. Our writer leaves it alone, as LDOS does.
- **GAT fields:** the allocation table is one byte per cylinder from byte 0x00,
  for up to 203 cylinders, and there is no lockout table at 0x60. The cylinder
  count is `GAT[0xCC] + 35`, the granules per cylinder `(GAT[0xCD] & 7) + 1`, and
  bit 7 of 0xCD marks a data (non-system) partition. The version at 0xCB is 0x53
  (LDOS 5.3) or 0x63 (LS-DOS 6.3) in the samples; `hxchard-ldos5-6part.hdv` says
  0x63 too.
- **Media data block:** `GAT[0xF5]` is 3, followed by three letters naming the
  driver, then `GAT[0xF9..0xFF]`, which are bytes 3-9 of the DCT:
  - 0xF9 FLAG1. Its low 2 bits are bits 8-9 of the partition's starting cylinder.
    Bits 3-2 were set on every sample, meaning unknown.
  - 0xFA FLAG2. Bits 3-0 are the starting head, for partitions split by head
    (guide, page 33). Bit 5 is DBLBIT (below). Bit 4 was set on every sample, and
    the guide's meaning (an "alien" controller) doesn't obviously fit.
  - 0xFB CURCYL, which the guide leaves to the hard disk driver. With the `RSH`
    driver it is the low 8 bits of the starting cylinder.
  - 0xFC MAXCYL, the cylinder count minus 1 (page 33).
  - 0xFD: bits 7-5 are heads minus 1, bits 4-0 sectors per track minus 1 (always
    31) (page 34).
  - 0xFE: bits 7-5 are granules per cylinder minus 1, bits 4-0 sectors per granule
    minus 1.
  - 0xFF DIRCYL, equal to the boot sector's byte 2 on every sample.

  Every sample but one has the letters `RSH`. The others seen:
  - `DCT`, on `hxchard-ldos5-6part.hdv`: CURCYL is 0 even for the partition at
    cylinder 170, and FLAG2's low bits count the partitions (0 to 5), though each
    starts at head 0.
  - `LSI`, from Tandy's `TRSFORM6` under TRSDOS 6.2.1 with the `TRSHD6` driver
    (formatted in our emulator, December 2026; no disk in the suite has it). A
    one-head, 203-cylinder partition on head 2 got `03 4C 53 49 0C 12 07 CA 1F 2F 65`.
    CURCYL is 7, which isn't the starting cylinder, 0. FLAG2 has the right head. The
    formatter's source (`hdfmt2.asm`) copies the DCT's bytes as they are.

  In both, the fields that don't depend on the driver are right: MAXCYL, 0xFD,
  0xFE, and DIRCYL. So with `RSH` we trust the whole block, and the partition must
  start where it says. With other letters we take only the number of heads from it,
  if those fields agree with 0xCC, 0xCD, and the boot sector; the position is where
  we found the boot sector.
- **Head count without a media data block** (or with one that disagrees). The
  formatter's source calls it the "6.2 Media Data Block", so older ones presumably wrote
  none, but we have no such disk of LDOS or TRSDOS 6. What follows is from that source
  and from wiping the blocks of the real disks. We try every number of heads *h* that
  decodes, and keep those that the disk allows:
  - A partition can't reach a later head where another one starts on any of its
    cylinders (a boot sector that leads to a GAT and a BOOT/SYS entry).
  - A granule has at most 32 sectors (five bits in the DCT), so *h* is at most the
    granules per cylinder.
  - DIR/SYS's sector count is the smaller of 32*h* and 34: 32 means one head, and 34
    more than one. All the LDOS and LS-DOS samples agree.
  - Files must fit in their granules. It takes two that don't to rule a size out, since
    one could be a damaged entry. BOOT/SYS doesn't count: it's five sectors in one
    granule, even of four sectors.

  If one number is left, it's certain. Otherwise we take the largest, and the write
  gate refuses the partition. With their blocks wiped, the 34 LDOS and LS-DOS partitions
  in the suite never get a wrong number that's called certain: 25 are certain and right,
  and 9 are uncertain (the 6 of `hxchard-ldos5-6part.hdv`, and 3 of
  `m4-lsdos631-st251.hdv` with few or no files), all multi-head partitions.
- **Without the block, the GAT's version decides.** It must be one of the LDOS
  and TRSDOS 6 versions (0x50-0x53 and 0x60-0x63, as in "GAT bytes 0xCB-0xCD"),
  whose 0xCD gives the granules, or DOSPLUS 3's (0x31-0x35, below). A GAT with any
  other version doesn't count.
- **DOSPLUS 3.5** (`m1-dosplus35-keil.hdv`, a Model I disk) uses the LDOS
  layout: six partitions by cylinder, at 0, 170, ..., 850, each with all 8 heads,
  170 cylinders (`GAT[0xCC] + 35`) and its directory on cylinder 85. Its GAT has
  version 0x35 and no media data block, and **leaves 0xCD at 0**, so it doesn't
  give the granules per cylinder or the heads. Measured by booting it in trs80gp through
  FreHD (December 2026), reading its drive table with its `SHOWDCT/CMD`, and formatting
  partitions of 1 to 7 heads with its `WDFMT1/CMD` (the disk's own have 8):
  - **A cylinder always has 8 granules,** whatever the number of heads, so a granule
    is 4 sectors per head: 4, 8, 12, 16, 20, 24, 28 or 32 sectors. (With 8 heads
    that's a track, which is what we used to take for the rule.)
  - **BOOT/SYS is exactly one granule long,** so its sector count (entry bytes 20-21)
    records the granule size, and so the number of heads. That's how we find the heads
    of a partition that doesn't have all of the disk's.
  - **The directory is 34 sectors** (32 with one head, whose cylinder has no more), and
    DIR/SYS claims only the granules that those need: 8, 5, 3, 3, 2, 2, 2, 2 for 1 to
    8 heads. The rest of the directory cylinder is free, and DOSPLUS puts files there.
  - WDFMT1 takes 35 to 200 cylinders and puts the directory in the middle. GAT bytes past
    the last cylinder, up to 0xCA, are 0xFF.
  - We apply this to DOSPLUS 3.1-3.5 (0x31-0x35), though only 3.5 has been seen on a hard
    disk. The first two partitions of the sample are both named VOL-1.
- **DBLBIT:** bit 5 of FLAG2, and of GAT byte 0xCD, means each logical cylinder is
  two physical cylinders, for drives of 204 to 406 cylinders (guide, pages 33-34).
  No sample sets it. We skip such partitions.

### Writing to partitions

What `TrsdosWriter` does on an LDOS 5, LS-DOS 6 or DOSPLUS 3 partition (through a
`SectorOverlay` over the `HardDiskPartition`, so a change is all or nothing):

- It writes only the file's granules, the GAT bytes for the partition's own
  cylinders (byte *c* for cylinder *c*, never past 0xCA), the HIT, directory
  entry sectors, and for `label` the name, date, password and AUTO fields. GAT
  bytes 0xCB-0xFF (version, cylinder count, granules, media data block) and the
  stale copy in sector 3 of cylinder 0 are never touched.
- There is no lockout table at 0x60 to read or write; those bytes are the
  allocation of cylinders 96 and up.
- A partition with more than 203 cylinders isn't written, since its GAT has no
  byte for the rest (the cylinder count 0xCC allows up to 290).
- A DOSPLUS 3 partition is written only if its BOOT/SYS is as long as the granule that
  the partition was read with, since nothing else on it records the granule size. Its
  system files take the first 19 DECs in order: BOOT/SYS 0x00, DIR/SYS 0x01, and
  SYS0-SYS16 0x02-0x12, all entry 0 of their sectors. So on a system partition the
  writer reserves 0x00-0x12, and not 0x20-0x27, where DOSPLUS keeps files of its own
  (BRUN/FIX at 0x25). On a data partition only 0x00 and 0x01 are reserved.
- **DOSPLUS partitions, checked under DOSPLUS 3.5** (trs80gp with FreHD, December 2026). On
  partitions of 1, 4 and 8 heads, after the writer adds files, DIRCHECK finds no errors, DIR's free
  space agrees with ours, and COPY of an added 100,000-byte file is byte for byte the same. On
  8 heads, DIRCHECK is also clean after it removes and renames files, LIST shows an added text
  file, and BASIC loads and runs an added program.
  The same file in 13 extents (a primary entry and three FXDEs) lists in DIR, copies
  the same, and is removed by KILL with its granules and slots freed. DOSPLUS's own COPY
  into fragmented space writes the same FXDEs as ours, in the primary's directory sector.
- **DOSPLUS 3.5 dates its files** in bytes 1 and 2, as LDOS does but with no other bits set
  in byte 1 (COPY on 26 December 2026 wrote `0C D6`, and DIR showed `12/26/86`), and its
  KILL clears only the in-use bit. The writer does the same (see "DOSPLUS file dates").
- An HDV's write-protect flag (header byte 7, bit 7) blocks the write, and
  `--force` can override it; the saved image keeps its flag.
- Extents work as on floppies: the granule offset is 3 bits and the count less
  one is 5 bits, so a run of up to 32 granules is one extent, and offsets go to
  7 on a partition with 8 granules per cylinder. The allocator starts from the
  lowest free granule in the best-fitting run, so a partition's boot cylinder
  can get files if its GAT shows free granules there.
- The writer writes every sector of the granules that it allocates, padding the
  last with zeros.
- **On a partition, a file's FXDEs go in the same directory sector as its
  primary entry.** Measured on a copy of a Model 4 LS-DOS 6.3.1 image booted in
  trs80gp through FreHD: a partition with files of up to four extents lists
  normally, but with a 132,096-byte file, which needs five extents (a run is at
  most 32 granules) and so an FXDE, LS-DOS still reaches its prompt (the boot
  works) but `DIR` never prints anything. What was found, and what wasn't:
  - Our FXDE isn't at fault. Making LS-DOS write the FXDEs itself (`COPY` of a
    file into free space in holes, which gives a three-FXDE chain) writes the
    same bytes as ours (byte 0 = 0x90, byte 1 the previous entry's DEC, zeros in
    2-21, extents at 22-29, `FE nn` or `FF FF` at 30-31, the HIT byte the
    primary's hash), and `DIR` hangs on that too.
  - It depends on where the FXDE is. With the FXDE in the same directory sector as
    its primary, `DIR` lists the file (extents shown as 5, 129 KB; 10, 320 KB for a
    three-entry chain), and `COPY` of it is byte-identical. With the FXDE in a
    different sector, earlier or later, `DIR` hangs (once it dropped into LS-DOS's
    debug register display), even when the FXDE's own HIT byte is 0 so that the
    HIT scan never visits it, so it's the walk along the chain that fails; an FXDE
    that no primary links to, in another sector, is harmless.
  - Everything else works with an FXDE in another sector: `COPY` reads the file
    correctly (byte for byte, checked), `FREE` and booting are fine.
  - The driver isn't the cause. The image's `AUTO` is `vhdutl (get` and its
    `SYSTEM/JCL` is `vhdutl (mnt,addr=1,vhd="lsdos",halt)`; the hard disk
    driver is Tandy's, loaded from `CONFIG/SYS` (the same code as `RSHARD6/DCT`;
    drive 0's DCT vector is `JP 0FF4H`), talking through ports 0xC1 and 0xC8-0xCF
    to trs80gp's WD1010 emulation. Its read routine returns error 6 when the
    cylinder equals the DCT's directory cylinder, as `hdwd6a.asm` does. Checked
    by a small program run under LS-DOS on that partition: `@RDSEC` (SVC 49) of a
    directory sector returns A = 6 with HL = the buffer and IY intact, `@RDSEC` of
    a data cylinder and `@RDSSC` of the directory return 0.
  - The LS-DOS 6.3 source's `DIR` (`lbdirb.asm`, from "ALL15") reads an FXDE's
    sector with that `@RDSEC` and expects the 6, and its code works on floppies
    (see below). We didn't find why it fails on this partition, and don't know
    whether a real machine hangs too. No image in the regression collection has an
    LS-DOS hard disk FXDE to compare. LS-DOS's own search for an FXDE's slot
    starts at the primary's directory sector (its chains put the first FXDE in the
    primary's sector, and later ones in the following sectors).
  So `TrsdosWriter` puts a partition file's primary entry and FXDEs together
  in the lowest directory sector that has room for all of them (eight entries
  per sector, less the reserved ones), and refuses the file, saying the directory
  is too fragmented, when no sector has room. Files on floppies are
  unchanged: the lowest free slots, wherever they are. Such a file keeps
  `DIR` working in LS-DOS, though a file that LS-DOS writes itself, with its FXDEs in
  other sectors, still hangs `DIR` on this setup.
- **FXDEs on floppies, under real DOSes** (trs80gp 2.5.8, with a floppy filled
  with one-granule files and every other one killed, so that a 12 KB text file
  took eight or ten extents): our LS-DOS 6.3.1 and LDOS 5.3.1 FXDEs (primary at DEC
  0x08, its FXDE at DEC 0x0A, so in another directory sector) list in `DIR` (extents 8), `COPY` to
  another disk byte for byte, and are removed by `REMOVE` (LS-DOS) or `KILL`
  (LDOS), after which `check` finds nothing wrong and the granules are free.
  TRSDOS 2.3 was run on the Model I with a file it wrote itself (see "An FXDE").

### Formatting partitions

What `formatLdosPartition()` (`HardDiskFormat.ts`) writes for an empty data partition, and the HDV header that
`makeBlankHdvHardDisk()` writes. The partition's bytes were measured on freshly formatted data partitions of real
LDOS 5.3 (Model I `m1-ldos531-keil.hdv` and Model III `m3-ldos531.hdv`) and LS-DOS 6.3 (`m4-lsdos631.hdv`) hard
disks, all 1-head partitions of 203 cylinders, and the media data blocks of the 6-head, 140-cylinder partitions of
`m4-lsdos631-st251.hdv`. Re-creating those three partitions in place and comparing sector by sector gives
identical boot sectors, system information sector, HIT, and BOOT/SYS and DIR/SYS entries, and identical GATs
except where noted under "Differences" below.

Let *c* be the partition's cylinders, *h* its heads, *g* its granules per cylinder, *s* its sectors per granule
(*g* × *s* = 32*h*), *d* = ⌊*c* / 2⌋ the directory cylinder, and *n* = min(32*h*, 34) the directory's sectors.
Sector numbers are the partition's logical ones, counted across all its heads.

- **Every sector of the partition is first set to zeros**, so that no stale boot sector or GAT is left inside it:
  `findLdosPartitions()` scans every head of every cylinder, so a deleted partition must not leave one behind.
- **Cylinder 0, sectors 0 and 1:** the boot sectors, with byte 2 (the directory cylinder) set to *d*.
- **Cylinder 0, sector 2:** the system information sector. Byte 0 is the GAT version (0x53 or 0x63); LS-DOS 6.3 also
  has the 8-character disk name at 0x10. The rest is zeros (no 0x0D at 0x20, unlike LS-DOS floppies).
- **Cylinder 0, sector 3:** a copy of the GAT, byte for byte. It goes stale when the GAT changes.
- **Cylinder *d*, sector 0, the GAT:**
  - Bytes 0 to *c* − 1: `(0xFF << g) & 0xFF` (every granule free, the bits for granules that don't exist set);
    byte 0 also has 0x01 (BOOT/SYS's granule); byte *d* is 0xFF; bytes *c* to 0xCA are 0xFF.
  - 0xCB the version: 0x53 (LDOS 5.3) or 0x63 (LS-DOS 6.3).
  - 0xCC *c* − 35. 0xCD `0x80 | 0x08 | (g − 1)`: a data partition, the new date style, the granules.
  - 0xCE-0xCF the master password's hash, low byte first. The default "PASSWORD" is 0x42E0, so `E0 42`.
  - 0xD0-0xD7 the name, space padded; 0xD8-0xDF the date, "MM/DD/YY"; 0xE0-0xF4 zeros.
  - 0xF5 the media data block: `03 52 53 48` ("RSH"), then FLAG1 `0x0C | ((startCylinder >> 8) & 3)`,
    FLAG2 `0x10 | startHead`, CURCYL `startCylinder & 0xFF`, MAXCYL *c* − 1, `((h − 1) << 5) | 31`,
    `((g − 1) << 5) | (s − 1)`, and *d*. For example, a 1-head, 203-cylinder partition at head 2 has
    `03 52 53 48 0C 12 00 CA 1F E3 65`, and a 6-head, 140-cylinder one at cylinder 560 has
    `03 52 53 48 0E 10 30 8B BF BF 46`.
- **Cylinder *d*, sector 1, the HIT:** `A2 C4`, the rest zeros.
- **Cylinder *d*, sector 2:** BOOT/SYS's entry, in the first 32 bytes: attributes 0x5E, name `BOOT    SYS` at 5,
  bytes 16-19 the hashes (LDOS 5.3 `AE 01 00 00`, LS-DOS 6.3 `F6 37 00 00`), 20-21 the size in sectors (5), 22
  cylinder 0, 23 the granule byte 0, and 24-31 0xFF. The rest of the sector is zeros.
- **Cylinder *d*, sector 3:** DIR/SYS's entry: attributes 0x5D, `DIR     SYS`, the same hashes, the size *n*
  sectors, cylinder *d*, granule byte *g* − 1 (offset 0, the whole cylinder), 24-31 0xFF.
- The other directory sectors, and the rest of the partition, are zeros. The real formatters leave filler there
  (`6DB6`, `4E`, `E5`), so a re-created partition differs from the original in those sectors only.

The BOOT/SYS and DIR/SYS hashes here differ from the floppy formatter's (`family23Params()` in `TrsdosFormat.ts`),
including DIR/SYS having the same two zero bytes as BOOT/SYS where the floppy has `96 42`.

**Granules.** The rule that fits every hard disk we measured: *s* is the smallest power of two that is at least
4 × *h*, at most 32, and *g* = 32*h* / *s*. So 1 head has 8 granules of 4 sectors, 2 heads 8 of 8, 3 heads 6 of 16,
4 heads 8 of 16, 5 heads 5 of 32, 6 heads 6 of 32, 7 heads 7 of 32, and 8 heads 8 of 32. Tandy's installer uses a
different rule, 2 × *h* granules of 16 sectors for up to 4 heads, so `granulesPerCylinder` can be given to match it.
A partition needs 35 to 203 cylinders (one allocation byte per cylinder, 0x00-0xCA, and 0xCC holds *c* − 35),
1 to 8 heads, a starting cylinder of at most 1023 (10 bits of the media data block), and *g* from 1 to 8 with
*s* at most 32.

**Differences found when re-creating the three partitions**, which we kept out of the formatter:
- The three 1-head, 203-cylinder partitions have **GAT byte 1 = 0xFF** (cylinder 1 fully allocated, though its
  sectors hold nothing), in all four empty ones we have (`m1-ldos531-keil.hdv` heads 1-7, `m3-ldos531.hdv` head 3,
  `m4-lsdos631.hdv` heads 2-3). The 6-head and 8-head partitions that were left empty (HARDE and HARDF of `m4-lsdos631-st251.hdv`, and HARDB-HARDF of `hxchard-ldos5-6part.hdv`) have
  byte 1 free, so it isn't a rule of every partition. It's the formatter's build: the LS-DOS 6.3 hard disk
  formatter's source (`hdfmt2.asm` in `trshard/`) has a conditional that, in Tandy's build, marks cylinder 1 used
  "for diagnostics" (Radio Shack's drive diagnostics wrote there), and in LSI's own build marks cylinder 77, the
  alternate cylinder, instead. So the 1-head partitions came from Tandy's build and the others from another.
  An emulated disk has no diagnostics to protect, so our formatter leaves cylinder 1 free.
- The date in the originals' GATs isn't a date: the Model I partition has the literal text `MM/DD/YY` and the LS-DOS
  one `00/00/00`. The Model III one has a real date. We always write a real date.
- The copy of the GAT in sector 3 of cylinder 0 has an older name and date in the LS-DOS partition (`DATA2`), as
  "Trap" under "Partitions" says it can.

**The HDV header** that `makeBlankHdvHardDisk()` writes (see "The HDV file"): bytes 0-1 `56 CB`; 2 `0x10`; 3 the
checksum (the sum of bytes 0-31 except byte 3, low 8 bits, exclusive-ored with 0x4C, as the spec says, though no
sample's matches, and we don't check it on reading); 4 `1`; 5 `4`; 6 `0`; 7 `0`; 8 `0` (no auto-boot); 10 `0` (no
assigned creator code); 11 `0`; 12-14 month, day, year − 1900; 26 the heads; 27 bits 8-9 of the cylinders; 28 the low 8
bits of the cylinders; 29 the sectors per cylinder (heads × 32, 0 for 256); 30 `8`; 31 `1` (what FreHD and xtrs write);
the rest zero. FreHD's firmware reads the cylinder count from the header, though only to report it (in its drive
information, which VHDUTL shows); its sector reads don't check against it. We write it right anyway. The count is
10 bits, so **the most is 1023 cylinders**: 1024 would be stored as 0, which trs80gp's notes say means 256.

### Partitions found

| Image | Cylinders × heads | Partitions |
|---|---|---|
| `m4-lsdos631-st251.hdv`, `hxchard-lsdos6-6part.hdv` | 840 × 6 | Six by cylinder at 0, 140, ..., 700: 140 cylinders, 6 granules of 32 sectors, directory on cylinder 70, HARDA-HARDF, LS-DOS 6.3 |
| `hxchard-ldos5-6part.hdv` | 1028 × 8 | Six by cylinder at 0, 170, ..., 850: 170 cylinders, 8 granules of 32 sectors, directory on cylinder 85, HARDA-HARDF, `DCT` media block |
| `m1-ldos531-keil.hdv` | 1024 × 8 | Eight by head, 203 cylinders each, 8 granules of 4 sectors, directory on cylinder 101, M1LDVOL1-8, LDOS 5.3 (version 0x11 header) |
| `m3-ldos531.hdv` | 203 × 4 | Four by head, otherwise the same: LDM3HDA-D |
| `m4-lsdos631.hdv` | 203 × 8 | Four by head (heads 0-3; the file ends after head 3 of cylinder 202): M4LSDOSA-D, LS-DOS 6.3 |
| `m1-dosplus35-keil.hdv` | 1024 × 8 | Six by cylinder at 0, 170, ..., 850: 170 cylinders, 8 granules of 32 sectors, directory on cylinder 85, VOL-1, VOL-1, VOL-2 to VOL-5, DOSPLUS 3.5 |
| `m1-newdos80v25.hdv` | 1024 × 8 | Six by head (heads 0-5), from the PDRIVE table: head 0 has 128 cylinders and 5-sector granules (NEWDOS80, NEWDOS/80 2.5), heads 1-5 have 1024 cylinders and 22-sector granules (NOTNAMED). See "NEWDOS/80 on hard disks" |
| `m3-newdos80v25.hdv` | 1024 × 8 | The same layout: NDM3HD-0 to NDM3HD-5 |
| `m3-newdos80v25-st251.hdv` | 840 × 6 | Six by head, 840 cylinders and 18-sector granules each, directory on lump 80: HARDA-HARDF |
| `m4-mmcpm22.hdv` | | Not read yet; see "Montezuma CP/M on hard disks" |

On these 4-sector granules, BOOT/SYS's directory entry says 5 sectors but its one
extent holds one granule (4 sectors), so its file is a sector short (the usual
"fewer sectors than the size says" anomaly).

### NEWDOS/80 on hard disks

`findNewdos80Partitions()` (in `Newdos80HardDisk.ts`) reads these, and
`decodeNewdos80HardDiskPartition()` decodes each partition. Measured on the
three NEWDOS/80 2.5 disks first in the suite, and earlier on four more from the same
FreHD CD (`FreHDCD.zip`: `M1 Floppy Boot images/Newdos80-25/hard4-0`,
`M1 Quinnterface images/newdos25`, `M3 Diskless Auto Boot images/newdos3D` and
`FreHD_Self_Boot_Start_Files.zip`'s `newdos3D`), where the rule below put a GAT
(version 0x82, a date, and a HIT starting `A2 C4`) exactly where predicted for
all 39 partitions on the seven. The first three are in the suite now (November
2026); the fourth isn't, since that zip isn't on the CD. The NEWDOS/80
manual doesn't cover hard disks, but NEWDOS/80 2.5 itself, booted from
`m3-newdos80v25.hdv` in trs80gp (below), confirms the reading.

- **On the FreHD disks partitions are by head:** each is one head, from cylinder 0, and every
  head's cylinder 0 sector 0 is a boot sector (`00 FE`, then the directory lump).
  Sectors run along the head: logical sector *n* is sector *n* % 32 of cylinder
  ⌊*n* / 32⌋ on that head. That's a `HardDiskPartition` of one head.
- **In general a partition is a run of sectors over some heads.** `newdos80hd.hdv` (306 × 4, in `flhdm1nd.zip` in
  Ira Goldklang's archive) has four that follow one another over all four heads, 9,792 sectors each, so the second
  starts on head 2 of cylinder 76. Each has a boot sector, a GAT (`HD04` to `HD07`), a HIT and a directory exactly
  where that puts them. They're `HardDiskPartition.makeSectorRun()`s. NEWDOS/80 2.5's driver (`SYS0/SYS`) does the
  arithmetic at FDB0H: the sector divided by `SPT` is a track and a sector, and the track divided by the
  number of heads is a cylinder and a head, to which it adds the first head. NEWDOS/80 2.5, booted in our emulator from
  the floppy that comes with the disk, lists and reads files that we added to its first, second, and fourth partitions
  (`DIR 5`, `LIST HELLO/TXT:5`). A second disk, `newdos25.hdv` in Matthew
  Reed's archive (an HDV version 2 file, 153 × 8, unwrapped to version 1), has one partition over heads 0-3.
- **The PDRIVE table** (cylinder 0, head 0, sector 2, as on floppies; see
  "PDRIVE") has a slot for each partition, recognizable by bit 6 of byte 13 and
  `SPT` = 32. NEWDOS/80's `PDRIVE` command shows such a slot as
  `HDS=(0,128,0,1,32,0,0,4096,5,8,4,33)`, which matches the bytes like this:
  - bytes 14-15 (little-endian) are the cylinders (128 for the 8-head disks'
    head 0, 1024 for their other heads, 840 on the ST251 disk), the second
    field; byte 11 is the cylinders ÷ 8 on every slot;
  - byte 6 has the first field, the number of the hard drive, in bits 7-6, the third, the first head, in bits 5-3
    (0x00, 0x08, ... 0x28; 0x38 for head 7), and the fourth, the number of heads, less one, in bits 2-0. We skip
    another drive's slots;
  - byte 4 is `SPT`, 32;
  - bytes 10-11 (little-endian) are the eighth field, the sectors in the partition: the cylinders × 32 on the FreHD
    disks, which is why byte 11 is the cylinders ÷ 8;
  - the seventh field is the partition's first sector, counted over its heads. It isn't in the slot, but in a table
    of three bytes per slot at 0xB2 of the same sector (`SYS0/SYS` computes 42B2H + 3 × slot at FD2AH). `PDRIVE`
    refuses a slot whose first sector plus sectors is more than heads × cylinders × `SPT` (FACBH). The file
    `EXTPDAPP/DAT` that comes with NEWDOS/80 2.5 has an example with both: `HDS=(0,306,0,2,32,0,720,720,5,2,17,10)`;
  - **byte 3 is the sectors per granule**, not the track count it is on
    floppies, the ninth field: 18 on the ST251 disk, 5 for head 0 and 22 for the
    other heads on the 8-head disks;
  - byte 5 is `GPL`, 8 on every disk, and byte 0 `DDSL` (byte 8 again);
  - byte 9 is 33 on every slot, the last field, which is the directory's size
    in sectors (see below);
  - byte 1 is the lump count, ⌈sectors ÷ (sectors per granule × `GPL`)⌉, with a
    partial last lump: 187 on the full heads, 103 on the 8-head disks' head 0.
  - Byte 2 is 0x1C on every slot, and byte 7 is 0. Byte 12 is 0 except on `newdos25.hdv`, where it's 6. The sixth
    field is 0 on every sample.
- **The directory lump comes from each partition's own boot sector,** not from
  the table: on `M1 Floppy Boot images/Newdos80-25/hard4-0`, the table says 80
  for every head but heads 1-5 were formatted with 35. A lump is `GPL` × byte 3
  sectors, so lumps don't line up with tracks (lump 35 of 144-sector lumps
  starts at sector 16 of a track), which the lump model already handles.
- **The GAT holds every lump the table counts,** one byte each from 0x00 (187
  bytes, to 0xBA, so there's no lockout table at 0x60), then 0xFF to 0xCA,
  version 0x82 in 0xCB, and the name and date where floppies have them. The
  partial last lump's missing granules are marked used: lump 186 is 0xFE (one
  granule of 22 sectors, of the 32 left) on the 1024-cylinder heads and 0xE0
  (five of 18) on the ST251 heads, and lump 102 of the 8-head disks' head 0 is
  0xF8. We count those granules as past the end (`Trsdos.granuleCount`), so
  they're neither free nor "used but unclaimed".
- **The directory is 33 sectors** on every partition: HIT byte 0x1F is 23 (10
  more than a floppy's largest, and not a multiple of 5), so the GAT, the HIT and
  31 entry sectors. That isn't a whole number of granules: it's 7 granules of 5
  sectors on the 8-head disks' head 0, and 2 of 22 or 18 elsewhere, which
  DIR/SYS's one extent covers exactly, and DIR/SYS's size is 33 sectors. Only
  the 33 are read as entries (`Trsdos.dirSectorCount`). NEWDOS/80's `FREE` agrees:
  246 free directory entries on an empty head, 31 × 8 less BOOT/SYS and DIR/SYS.
- A slot can name a head that was never formatted: on `m1-newdos80v25.hdv`,
  slot 8 names head 7, whose first sectors are 0xFF filler and which has no GAT.
  Such slots are skipped.
- **Formatted heads that no slot names:** heads 6 and 7 of
  `m3-newdos80v25.hdv`, and head 6 of `m1-newdos80v25.hdv`, have a boot sector
  and a directory like the other heads (22-sector granules), but the table's
  slots 6 and 7 are floppy drives, so NEWDOS/80 as configured can't reach them.
  They hold only BOOT/SYS and DIR/SYS (named `NDM3HD-6`, `NDM3HD-7` and
  `NOTNAMED`). We don't read them, since only the table gives the granule size.
- The rest of head 0, past its 128 cylinders, is filler (0x4E on the Model I
  disk, 0 on the Model III one).
- The DOS is named from the boot sector (`00 FE xx F3 21 EC 37 36 xx 36 D0`, so
  "NEWDOS/80 v2.0, v2.5 or v2.74") on the data heads, and from the system files
  (v2.5) on head 0.
- **Checked in trs80gp:** `m3-newdos80v25.hdv` and `m1-newdos80v25.hdv` auto-boot
  with trs80gp's FreHD emulation (`trs80gp -m3 -batch -turbo -frehd -frehd_patch
  -frehd_menu -h0 x.hdv -id 600 -i "\r" -id 1500 -i "FREE\r" -id 900 -it -ix`,
  or `-m1`, run on a copy, since it writes the disk; the `-i "\r"` boots from the
  FreHD menu, and the screen lands in `trs80-text-0.bin`). The boot runs `PDRIVE,0`. `FREE` gives 469 (744 on the Model I
  disk), 1482 and 1486 free granules on drives 0, 1 and 2-5, and 138 (212), 242
  and 246 free directory entries, exactly what we find, and `DIR 1,A` gives
  EOFs that match the sizes we extract. The ST251 disk is a floppy-boot image,
  checked in our own emulator instead (next).
- **Used from a boot floppy** in our emulator (December 2026). A stock NEWDOS/80
  2.5 floppy for the Model I or III needs no driver, only slots that match the
  hard disk, set with NEWDOS/80's own command, for example
  `PDRIVE,0,4,HDS=(0,840,0,1,32,0,0,26880,18,8,80,33)`, with `,A` after the last
  one to put them into effect. The first field is the hard drive's number (a
  second drive works as 1). "Emulating a hard disk" says what was checked.
- **`DDSL` has to be right in the slot.** NEWDOS/80 looks for the directory where
  the slot says, not where the partition's boot sector does. On
  `m1-newdos80v25-floppyboot.hdv`, whose own table says 80 for heads that were
  formatted with 35, a slot with 80 makes `DIR` say "DIRECTORY READ ERROR" and
  `COPY` to it loop forever, on the Model I and III; with 35 both work.
- Files on these partitions can be changed (below), but the disk session refuses to add, delete or
  format the partitions themselves (`DiskSession.checkPartitionsCanChange()`).

#### Writing NEWDOS/80 hard disks

The partitions are written under the rules in "Writing NEWDOS/80", with these differences
(`newdos80PartitionProblem()` in `TrsdosNewdos80.ts` has the checks):

- **The sizes come from the PDRIVE slot,** so more than 96 lumps needs no other proof, and the granule needn't be
  5 sectors. The checks look for anything on the partition that disagrees with the slot: the GAT must be version 2's
  and be 0xFF from the slot's lump count to 0xBF, with the partial last lump's missing granules marked used, and HIT
  byte 0x1F must be a size that NEWDOS/80 makes (23 here).
- **Each partition has the slot it was formatted with,** as slot 0 of its own sector 2 (on the first that's the disk's table).
  Its SPG, GPL, lump count, cylinders, sectors, and first sector must equal the disk's table's. Its DDSL needn't: only the boot sector has the
  directory's real lump. On all 36 partitions of the six images those four agree, and DDSL differs on five. Were a
  slot changed after the head was formatted, granules would be looked for in the wrong place.
- **No granule past the end** of the partial last lump is ever allocated or freed, and only the 31 entry sectors that
  exist are used, so an empty data head has room for 246 files.
- **Placing entries:** NEWDOS/80 puts a new file's primary entry in the directory sector that its hash picks, and its
  FXDEs in the next free slots of the same sector (seen on COPYs of files with 10 and 12 extents). The writer does the
  same, on floppies too, and spills into the lowest free slots elsewhere when the sector is full. NEWDOS/80 reads
  those as well, so LS-DOS's rule that they must share a sector ("Writing to partitions") isn't applied.

Checked in December 2026 on copies of the six images: on each of the 36 partitions, adding 24 files, deleting half,
adding a fragmented file, renaming, and hiding changed only the directory and the granules that were free, every file read
back, and deleting it all gave back the original GAT. Then under NEWDOS/80 2.5 in trs80gp, on the Model I and
Model III 8-head disks:

- `FREE` gives our counts of free granules and entries on every drive, `DIR 1,A` our EOFs, and `LIST` our text file.
- The Model I disk's `DIRCHECK` finds nothing wrong on heads 0, 1, and 2, nor on head 1 after NEWDOS/80's own COPY and KILL.
  The Model III disk has a different `DIRCHECK/CMD`, which reports many errors on the untouched image, even on
  an empty head, since it takes the GAT's bytes past 96 lumps for a table. It's no use on a hard disk.
- With the Model III disk's head 1 (22-sector granules) and the ST251 disk's head 1 (18-sector) copied onto the Model I
  disk, slot included, and each partition filled so that a file needed 10 to 12 extents, `DIRCHECK` finds nothing
  wrong, NEWDOS/80 copies those files byte for byte, kills them, and copies them back into the same holes, and our
  check then finds nothing wrong either.

### MultiDOS on hard disks

`findMultidosPartitions()` (in `MultidosHardDisk.ts`) reads these, through
`decodeTrsdosHardDiskPartition()`. Measured on thirteen 840 × 6 HDVs from Ira
Goldklang's archive: the FreHD images that come with MultiDOS 5.10 (Model I and
Model III) and 6.20 (Model 4), and V. B. Hester's 2023 source disk for MultiDOS
5.10 and Esoteric 3.20. Between them they have 65 MultiDOS and Esoteric
partitions (and three LS-DOS ones), all read, and the 2,319 files that
`extract --system` gives are identical (name and contents) to what an independent
reader written from the bytes below extracts.

- **The layout is LDOS's:** partitions are by cylinder over every head, a lump
  is a cylinder, the GAT is sector 0 of the directory cylinder and the HIT
  sector 1, and a HIT byte's five low bits pick one of 32 entry sectors.
  0xCC is the cylinders less 35 and bits 2-0 of 0xCD the granules per
  cylinder less one. The samples have 140 cylinders of 6 granules (32
  sectors), directory on 70; 168 cylinders of 8 granules (24 sectors),
  directory on 167; and 204 cylinders of 8 granules, directory on 203.
- **What the LDOS finder misses:**
  - The boot sector starts `00 00` on most partitions: 6.20's and Esoteric's
    system partitions and the data partitions, which are otherwise all zero
    but byte 2, the directory cylinder. It starts `00 FE` on 5.10's system
    partitions and on data partitions that carry FORMAT's "Not a SYSTEM
    diskette" stub (which the decoder names "MultiDOS or Esoteric").
  - Byte 2 uses all eight bits: 167 and 203 on the larger partitions, which
    the LDOS finder's 0x7F mask would turn into 39 and 75.
  - GAT byte 0xCB is no version. It's 0xFF on a partition of up to 203
    cylinders, and on a 204-cylinder partition it's cylinder 203's allocation
    byte (0x03 there: DIR/SYS's two granules of the directory cylinder).
- **The directory isn't the whole cylinder:** DIR/SYS has one extent of two
  granules on every partition (`4601`, `A701`, `CB01`), which holds the GAT,
  the HIT and the 32 entry sectors, and the GAT marks only those two used. On
  the 6-granule system partitions, Command/DOL, Allocate/DOL, Open/DOL (or
  Debug/DOL) and Close/DOL sit in the directory cylinder's other four
  granules. So `granulesPerDir` is the granules that 34 sectors need, and the
  rest of the cylinder is free or a file's.
- **The DOS's name:** system partitions name their release from their system
  files, as floppies do (MultiDOS 5.10, MultiDOS 6.20, Esoteric 3.20). Data
  partitions have nothing that names a DOS, so a partition this finder finds is
  named "MultiDOS or Esoteric" when the decoder can't tell
  (`Trsdos.multidosPartition`), like a floppy data disk of those releases,
  and a candidate that names another DOS isn't taken.
- **Mixed disks:** one sample (`MULTI05A.HDV`) has three LS-DOS 6.3 partitions,
  found by the LDOS finder as before, then a MultiDOS 6.20 system partition and
  two data partitions. Before this, the 420 cylinders that MultiDOS uses there
  were listed as free space.
- **Dates:** entries are in the MultiDOS 4.01-and-later form (see "Reading
  MultiDOS dates"). System partitions get it from the release they name, and
  data partitions, which name none, from `multidosPartition`: the releases
  with hard disks (5.10 on) and Esoteric all use it. GAT byte 0xCB is ignored
  for `hasTimeStamps`, since it can be an allocation byte here.
- **Writing:** see "Writing MultiDOS's partitions". The disk session refuses to
  add, delete or format partitions on a disk that has any
  (`DiskSession.checkPartitionsCanChange()`).

### Writing MultiDOS's partitions

Files are written under `TrsdosRuleSet.MULTIDOS_4`, the rules of MultiDOS 4.01
and later, which every release with hard disks follows, and only under those
(`multidosPartitionLayoutProblem()`). The rest is "Writing to partitions" and
"Writing MultiDOS 2.10 and later". What's different here comes from V. B.
Hester's source (`md51srcd.zip` in Ira's archive):

- ALLOCATE/ASM takes the number of cylinders of a hard disk from GAT byte 0xCC
  plus 35 (at VWPG0), and looks for free granules in the GAT's bytes from
  cylinder 0 up to that number (at LOKF2), so byte 0xCB is cylinder 203's. A
  partition can have 204 cylinders, and one with more isn't written.
- MRHARD/ASM, which formats partitions, sets the GAT's bytes past the last
  cylinder to 0xFF, up to 0xCB. The writer leaves them alone.
- An extent is at most 32 granules, with the first granule in bits 7-5 and the
  count less one in bits 4-0, as in LDOS.
- System files take the slots that they take on floppies: on the 20 system
  partitions, BOOT/SYS and DIR/SYS at DECs 0x00 and 0x01, the DOLs and BOLs in
  entries 0 and 1 of the first sectors, DIR/SYS and SYSRES/SYS (or ESORES/SYS) in
  entries 6 and 7 of the last, and XSYSRES/SYS (or XESORES/SYS) at 0x0E or
  0x66. `multidos4ReservedDecs()` has all of them.

Checked on copies of all 65 partitions: after adding files of 1 to 90,000
bytes, `check` finds no problems, the files read back the same, no byte
outside the partition changes, nor any of the GAT's from 0xCC on; and after
deleting them the GAT and the HIT are what they were.

Also checked in MultiDOS 5.10 itself, booted in trs80gp from the FreHD images
with 204-cylinder partitions (December 2026):

- Model III (`MULTI02H.HDV`): on drives 1 and 2, it copied files of 70,000 and
  9,000 bytes to and from partitions that we'd written, byte for byte, and
  killed one of our files. `check` found no problems afterwards.
- Model I (`MULTI01H.HDV`): the copies were right on drive 2, and it listed a
  text file of ours on drive 0. KILL wasn't tried.
- On drive 1 of that Model I image, it reads and writes files one cylinder too
  low, though it finds the directory. It does so on the image as it came too:
  a file copied to the partition's cylinder 0 went to cylinder 255 of it, which
  is in the next partition. Drive 2, and the Model III image's drive 1, are
  right, so the layout above is. The cause isn't known: the image's
  drive setup, MultiDOS, or trs80gp.

### Xenix hard disks

Tandy's Xenix hard disks (Model 16 and 6000) are a separate class, `XenixHardDisk`
(#232), since they have 512-byte sectors and no partitions of the kind above. It and
`TrsdosIIHardDisk` share `RawHardDisk`, which reads a dump, an F48 image, or an EMU image (see "F48
hard disks" and "EMU hard disks") and finds the interleave. Measured
on the 11 DREM images in Pete's Model II archive (`Software/Xenix/*/HD_Images/`):
TRS-XENIX 1.3.5, XENIX 3.0 to 3.3, and the 3.2 development system, 1,024 cylinders of
5 or 8 heads and 17 sectors, each file exactly that size, with no container header.

- **Sector 0, the physical volume header:** `.pvh`, then big-endian u16s: 0x0010
  (unknown), cylinders, heads, sectors a track, sector size (512), and 0x0200 (unknown).
  The rest of the sector is zero. That's what the decoder recognizes, whatever the
  file's name (they're `.DSK`, which used to send them to the JV1 reader, #234).
- **Offset 0x400 (sector 2), the bad track table:** `.bad`, then a u16 (0x18 on
  1.3.5, 0x60 on the rest), then zeros up to 0x5A0 on every image, so presumably no
  bad tracks are recorded. Not read. At 0x5A0 is a version line, such as "Copyright
  1987 Tandy Corp. 3(42) 3-Mar-87" (1(10) 2-Jan-85 on 1.3.5), at 0x600 a build date,
  and from sector 8 the boot loader ("Tandy 68000/XENIX Boot").
- **The root file system starts on the third track,** sector 34, with its superblock
  in sector 35, in the same V7 layout as the floppies' (see "Xenix file systems").
  Nothing on the disk points there. Past `s_fsize` the rest of the disk (3,689 to
  3,757 sectors on 3.x, 2,465 on 1.3.5) holds no other file system; it's presumably
  swap.
- **Interleave:** the images keep each track's sectors in ID order (see "TRSDOS-II hard
  disks"), and two of them read 2:1 (`DRMX135` and `X30070M`): logical sector *n* of a
  track is the one with ID (2*n* mod 17) + 1. That's TRS-XENIX 1.3.5's and XENIX 3.0's own
  mapping, not the drive's format: the F48 image of 1.3.5, which keeps sectors by ID too,
  needs the same 2:1, and 148 of its 156 files are byte for byte `DRMX135`'s (the rest are
  logs, accounts, terminal settings, and `cu`). The DREM `Interleave=` setting is the
  drive's own, which a dump doesn't show (`X32070M` says 7 and reads 1:1). The decoder
  tries each interleave, 1:1 first, until the file system's superblock and root directory
  read; exactly one works on each image. With 2:1, 42 files of `DRMX135` (19 of them longer
  than two tracks) are byte for byte those of the 1.3.5 boot floppy `XNX135D1`, and 41
  of `X30070M` those of `XNX300D1`; what differs is the kernel and files in `/etc`.
- **What they hold:** 169 to 1,379 files each, with no damaged file; text files are
  plain ASCII, and the tar archives in them read to the end with Python's `tarfile`.
  The nine 1:1 images match the file counts in #232 from an independent parser.
  `DRMX320D` has junk entries in `/tmp/temp` (names with `/`, a directory listed
  twice), reported as problems.
- **Positions:** a file's sectors are given as cylinder, head (as the side), and
  logical sector from 0.

### TRSDOS-II hard disks

`TrsdosIIHardDisk` (#233) reads TRSDOS-II 4.2 and 4.4 hard disks, raw dumps like the
Xenix ones. Measured on the three DREM images in Pete's archive (`Software/Tandy/26-4912
.../04.02.05/` and `04.02.06/`, `260-4902 .../1985-07-31/`, each `HD_Images/DREM/512x8_*.dsk`),
for a 512-cylinder, 8-head drive with 17 sectors of 512 bytes a track. trsfs's TRSDOS-II
driver reads hard disks the same way.

- **The file is longer than the drive:** 47,185,920 bytes, against 35,651,584 for
  512 × 8 × 17 × 512. What follows the drive's sectors is zeros. Sectors are stored
  track by track, cylinder then head, in ID order, and read 1:1 on all three; the
  decoder tries each interleave. The DREM `.cfg`'s `Interleave=7` is the drive's own:
  the EMU images of the same disks show the IDs passing the head 7:1 (1, 6, 11, 16,
  4, ...), so the DREM keeps sectors by ID, not by position.
- **Sector 1 (the first; TRSDOS-II numbers them from 1):** `00 00 00 00 00 00 02 00 00
  08 00 00 00 00 00 80`, then zeros: big-endian cylinders at 6 and heads at 8. The
  meaning of the 0x80 at 15 isn't known. The sectors a track aren't recorded.
- **Sector 2, the parameter block,** in the floppies' layout (see "TRSDOS-II") with
  device type 0x05. The decoder recognizes these images by it and by the file system,
  since there's no signature.
- **Sector 3 on, the boot loader,** with "64K Memory", "BOOT ERROR", and the names of
  SYSRES/SYS and SYSTEM/SYS; no version banner, so the version comes from SYSTEM/SYS.
- **Granules:** 34 a track (two per sector), counted through the heads of each cylinder,
  then the next cylinder. Granules below 68 are the first two tracks and hold no files.
- **The granule count at 0x23 is too small on 4.2:** 8,192 on both 4.2 images, though
  4.2.6's files go up to granule 19,204; 4.4 says 139,264, which is 512 × 8 × 34. So the
  decoder takes the count from the geometry. trsfs notes the same.
- **What they hold:** SYSTEM/DIR and an empty USER001/DIR on all three: 23 system files
  on 4.2, 36 on 4.4, no user files. 19 files of 4.2.6, including BASIC (70 granules, over
  two tracks), are byte for byte those of the 4.2 system floppy (`26-4912.IMD`); the 4
  that differ are BACKUP, FORMAT, SYSRES/SYS, and SYSTEM/SYS. All 32 programs on 4.4 are
  whole load modules. The other names in the first megabytes of 4.4 (MAIL/DAT,
  CHAR/SEQ) are text in HELP and TERMINAL.
- **The 4.2.5 image is blank from sector 9,280 on,** where 4.2.6 has the block tables
  and data of BASIC and 19 other programs. Their entries are there, with the same
  granules, so they're reported as damaged: "block table is blank". The EMU image of
  the same disk (see "EMU hard disks") has all 23 files: 20 are byte for byte 4.2.6's,
  and the 3 that differ are FORMAT, SYSRES/SYS, and SYSTEM/SYS, as between 4.2.6 and
  the floppy. Pete has since replaced the DREM image in his archive with a decode of it.
- **Dates** have the year byte 24 (1924, as TRSDOS-II counts), presumably set up in 2024.

### F48 hard disks

`F48HardDisk.ts` reads Xenix and TRSDOS-II hard disks in the 8-inch FreHD's variant of
HDV (see "The HDV file"), as xfile does. Measured on six images in Pete's archive, all
made in trs80gp: `HD_Images/F48/hard4-0` for TRSDOS-II 4.2.5 and 4.4 (800 × 8, a separate
install from the DREM images), and `HD_Images/FreHD48/.../hard4-0` for TRS-XENIX 1.3.5,
XENIX 3.2 (two), and 3.3 (1,024 × 8).

- **Header:** HDV 1.0's (`56 CB 10`, byte 4 = 1, byte 5 = 4), with byte 8 = 0x0A: bit 1
  marks F48, and bits 3-2 are 2, for 512-byte sectors (128 << *n*). Byte 26 is the heads,
  bytes 27-28 the cylinders (high 3 bits, then the low byte), and byte 29 the sectors per
  track, 17, rather than per cylinder. All three are right on all six. The Xenix images
  also have "F48vhd " at 0x20, and byte 3 is 0xCE on them and 0 on the TRSDOS-II ones.
- **Sectors:** after the header, track by track, cylinder then head. Within a track, the
  sector with ID *n* is in slot *n* mod 17, so slot 0 holds sector 17 (xfile reads them
  that way too). Both systems number sectors from 1. Each file is exactly 256 + *C* × *H*
  × 17 × 512 bytes.
- **Interleave:** the slots follow the IDs, so the drive's interleave doesn't show; only
  TRS-XENIX 1.3.5's own 2:1 does (see "Xenix hard disks").
- **What they hold:** 4.2.5's 23 files are byte for byte those of its EMU image, and 4.4's
  36 those of its DREM image. The Xenix images have 156, 271 (both 3.2), and 1,224 files.

### EMU hard disks

`EmuHardDisk.ts` reads Xenix and TRSDOS-II hard disks imaged by David Gesswein's MFM
emulator, following xfile's reader. Measured on seven images in Pete's archive: three of
TRSDOS-II (`HD_Images/DG/*.emu`, 512 × 8) and four of XENIX 3.2
(`HD_Images/MFMReader/*.emu.gz`, 1,024 × 8); and on Peter Phillips' TRSDOS-II
`TM603-12MB-TRSDOS-II.emu`, a 230 × 6 drive whose first sector says 203 cylinders, so
TRSDOS-II was formatted short of the drive. Its 23 files are byte for byte 4.2.6's.

- **Header:** `EE 4D 46 4D 0D 0A 1A 00`, then the version as bytes of minor (9), major
  (10), and file type (11): 2.2, type 2, an emulator image (xfile requires those). Then
  little-endian u32s: the header's length at 12 (92 or 93, with the command line), the
  bytes a track at 16 (20,836), a track header's length at 20 (12), the cylinders at 24,
  the heads at 28, the bit rate at 32 (10,000,000), and the command line's length at 36,
  then the command line, such as `--heads 8 --cylinders 512  --rate 10000000`.
- **Tracks** start at the header's length, cylinder then head: `78 56 34 12`, the
  cylinder, and the head (u32s), then the MFM cells, as little-endian 32-bit words read
  from bit 31 down. 4.2.5's file is 12 bytes longer than its tracks, which fits the end
  marker xfile writes.
- **Sectors** are a WD1010's. The ID field is the A1 sync (cells `4489`), a mark that
  holds the cylinder's high bits (FE, FF, FC, and FD for 0, 256, 512, and 768 up; xfile
  also takes the WD2010's F6, F7, F4, and F5 for 1,024 up), the cylinder's low byte, a
  size-and-head byte (bits 6-5: 256, 512, 1,024, or 128 bytes; bits 2-0: the head), the
  sector ID, and a CRC. The data field is A1, F8, the data, and a CRC. Both CRCs are
  CRC-16-CCITT from 0xFFFF, over the A1 too. IDs run 1 to 17 on every track read.
- **Order:** the TRSDOS-II drives were formatted 7:1 (IDs 1, 6, 11, 16, 4, ...). The
  reader keeps sectors by ID, and takes a sector only if both CRCs are good and its ID
  names the track's cylinder and head.
- **What they hold:** 4.2.6's and 4.4's files are byte for byte those of their DREM
  images, and 4.2.5's has the files its DREM image lost (see "TRSDOS-II hard disks"). Pete
  decoded 4.2.5's on his own and found every ID and data CRC good. The XENIX 3.2 images
  hold 271, 1,209, and 1,214 files; `1024x8_Xenix32_Formatted_Only` has no file system.

### Montezuma CP/M on hard disks (not read yet)

Measured on `m4-mmcpm22.hdv` and three more images from the FreHD CD
(`M4 Floppy Boot images/MM CPM 2.2/hard4-0` and `hard4-1`, and
`M4 Diskless Auto Boot images/cpm`), all 306 cylinders × 6 heads (ST225-like):

- **The BIOS in the system cylinders holds the Disk Parameter Blocks.** The hard
  disk's is SPT=64 (128-byte records, so a track of 32 256-byte sectors),
  BSH=6 (8 KB blocks), EXM=3, DSM=915, DRM=511 (512 entries, two blocks,
  AL0 = 0xC0), CKS=0 and OFF=2; the BIOS also has a floppy DPB (SPT=36). Block
  numbers in the directory are 16-bit.
- **Two logical drives of 3 heads each,** which together fill the disk: 2 + 916
  × 8 KB / 8 KB per track = 918 tracks = 306 × 3. Drive A is heads 0-2 and drive
  B heads 3-5.
- **A drive's CP/M track *t* is cylinder *t* % 306 of head (first head + ⌊*t* /
  306⌋):** tracks run down a head, one cylinder at a time, then move to the next
  head. That puts drive A's directory (track 2) at cylinder 2, head 0, where it
  is on all three system images, and drive B's at cylinder 2, head 3, where
  there's a nearly empty directory. `hard4-1`, a data drive without a BIOS, has
  directories at both places, each holding only `BADTRACKTBL` (user 15), which
  Montezuma's formatter writes.
- Sector 7 of cylinder 1, head 0 has a copy of some directory entries
  (`HDRS5M/COM` and so on) that don't fit this layout. It isn't the directory.
- Unknown: whether other Montezuma configurations (`HDRS5M` versus `HDRS15M`,
  other drives) split heads differently. Reading the DPBs from the BIOS, rather
  than assuming 3 heads, would cover that.

### Emulating a hard disk

trs80-emulator's `HardDiskController.ts` is the Tandy-compatible controller,
which a DOS uses through its hard disk driver. How we boot from a hard disk is in
"Booting a hard disk" below. FreHD's extra interface isn't done; `FLOPPY_TODO.md`
tracks it. The facts are from FreHD's source, Tandy's LS-DOS drivers and trs80gp's
`mx_hdc.cpp`, `wd1010.cpp` and `frehd.cpp` (see "Hard disk images" above for
where they are).

- **Ports.** The Tandy-compatible controller is a WD1010 behind these ports, the
  same on the Model I, III and 4 (FreHD's `frehd.inc` and LS-DOS's drivers agree):
  - 0xC0: write protect (read); 0xC1: control (bit 4 resets, bit 3 enables the
    device, bit 2 enables wait states);
  - 0xC8: data, through a 256-byte sector buffer (the WD1100-21's, in trs80gp);
  - 0xC9: error (read) or write precompensation (write); 0xCA: sector count;
    0xCB: sector number; 0xCC and 0xCD: cylinder low and high; 0xCE: SDH (size,
    drive in bits 3-4, head in bits 0-2); 0xCF: status (read) or command (write).
  - Commands: restore (`0001rrrr`), seek (`0111rrrr`), read sector
    (`0010d000`), write sector (`00110000`), format track (`01010000`).
  - On the Model III and 4 these ports are on the external I/O bus, which trs80gp
    only connects when the EXTIO bit (bit 4) of port 0xEC is set. We do the same.
  - Model II, 12, 16 and 6000 controllers also have a CTC at 0xC4-0xC7, which
    collides with FreHD's ports. trs80gp also has a Corvus interface (0xDE-0xDF
    on the Model II), which we can ignore.
- **Sector addressing** is (cylinder, head, sector) straight into the image, as
  in `HdvHardDisk.readSector()`. FreHD computes heads as sectors per cylinder ÷ 32
  when the header's byte 26 is 0, exactly as we do (`trs_hard.c`,
  `open_drive()`).
- **A timing trap trs80gp found:** the controller must drop DRQ when a READ's
  buffer has been emptied, or NEWDOS/80 2.5 can't use the drive (trs80gp release
  notes).
- **Booting.** A stock ROM can't boot a hard disk:
  - The "Floppy Boot" images boot from a floppy with the hard disk driver (FreHD's
    `RSHARD`/`TRSHD`-style DCTs), which then uses the hard disk. Boot floppies for
    the Model I, III and 4 are in github.com/TJBChris/FreHDDisk
    (`disk_images/*.dmk`).
  - The "Auto Boot" images need FreHD's own boot path: a patched ROM (Ian
    Mavric's auto-boot EPROMs, documented on the FreHD CD) loads a boot block
    from FreHD through its extra ports, which reads byte 11 of the image's header
    to pick the DOS. trs80gp emulates this, and can load a custom boot block.
- **FreHD's extra interface,** at 0xC2-0xC5, sharing the status at 0xCF:
  - 0xC2 data, 0xC3 size, 0xC4 command (write) or ROM read (read), 0xC5
    error (read) or ROM write (write);
  - commands (`trs_extra.h`): version, get and set time, open, read, write,
    close and seek a file on the SD card, open and read a directory, mount a
    drive, drive info, the boot loader, image, and read an image's header.
  - FreHD's `IMPORT2`, `EXPORT2` and `VHDUTL` use these to move files between the
    SD card and the TRS-80. On power-up FreHD mounts `hard4-0` to `hard4-3`.
  - About 1,300 lines of C++ in trs80gp. Not needed to use a hard disk from a
    boot floppy.
- **What FreHD's boot path would need from us.** Its loader uses the extra ports
  only to load `FREHD.ROM` from the SD card, read the image's header, and get the
  time. After that it reads the DOS with ordinary WD1010 reads, having patched the
  DOS's floppy reads to do the same. The patches (`sw/z80/frehd_rom/` in the FreHD
  source) are for particular versions: LDOS 5.3.1 on the Model I and III, LS-DOS
  6.3.1, and NEWDOS/80 2.5 on the Model I and III. The code is GPL, so ours would
  have to be written afresh.
- **Checked with real drivers** (December 2026), each booted from a floppy,
  listing a partition and copying a file to it that then read back the same with
  trs80-tool: `RSHARD6` under LS-DOS 6.3.1 (Model 4), `RSHARD5` under LDOS 5.3.1
  (Model III), `RSHARD1` under LDOS 5.3.1 (Model I), and Tandy's `TRSHD6` under
  TRSDOS 6.2.1, whose `TRSFORM6` also formatted a partition. LDOS and LS-DOS read
  and write the partitions that `HardDiskFormat.ts` makes. With the write protect
  switch on, LDOS's `COPY` says "Full or write protected disk".
- **Checked with NEWDOS/80 2.5 and DOSPLUS 3.5** (December 2026), booted from floppies in
  our emulator. No fault was found in the controller.
  - NEWDOS/80, on the Model I and III: `FREE` and `DIR` agree with what we read, on the
    ST251 disks and the 8-head ones (469, 1482, and 1486 free granules on the Model III
    8-head disk, as in trs80gp). `COPY` between partitions, `FORMAT` of a whole
    840-cylinder head and `COPY` onto it, and `HDFMTAPP/CMD` (which uses the controller's
    format command) all work. On the Model III, so do a 200,000-byte `COPY` each way,
    Basic writing and reading a file, and copying between two hard drives. The Model III
    floppy also lists and copies on a Model 4.
  - DOSPLUS, on the Model I: `WD1/DVR` from `m1-dosplus35-keil.hdv`, copied to a DOSPLUS
    3.5 floppy, is attached with `ASSIGN :4 WD1/DVR`, and `CONFIG :5 (CO=170)` gives a
    second drive its partition's first cylinder. `CAT`, `FREE`, 200,000-byte `COPY`s,
    Basic, and formatting with `WDFMT1/CMD` work, and `DIRCHECK` finds no errors.
  - The copies read back the same with trs80-tool, whose `check` finds nothing wrong with
    any partition written.
- **Checked with Montezuma CP/M 2.2** (December 2026): the boot floppy of Set 1 works with
  `m4-mmcpm22.hdv`.
- **Using a newly created hard disk.** `create --system` makes one that boots, with its
  driver set up ("CONFIG/SYS" below). For one made without it, note that none of our system
  floppies has a hard disk driver. With one copied to the boot floppy, in LDOS or LS-DOS: `SYSTEM (DRIVE=n,DRIVER="name")` for
  each partition, answering the driver's questions with the partition's drive, heads, and
  cylinders; `FORMAT`, unless our `create` made the partition; and then `SYSTEM (SYSGEN)` in
  LDOS, or `SYSGEN` in LS-DOS, to save it in a `CONFIG/SYS`. The driver is `RSHARD1/DCT` or
  `RSHARD5/DCT` for LDOS on a Model I or III, and `RSHARD6/DCT` for LS-DOS. LS-DOS's
  `EHARD/DCT` is for another controller, and doesn't work here.
- **DOSPLUS doesn't notice the write protect switch.** `WD1/DVR` never reads port 0xC0. It
  relies on its own flag (`CONFIG`'s `WP`) and the controller's error bit, and the
  controller reports no error when the switch suppresses a write (trs80gp agrees). So with
  a protected disk `KILL` seems to work, but changes nothing. NEWDOS/80 says "DIRECTORY
  WRITE ERROR".
- **The controller's format command leaves the sectors' contents alone** in our emulator,
  so `HDFMTAPP/CMD` completes and verifies without erasing anything. A DOS's own format
  then writes the sectors that it needs.
- **The driver must match the partition's granule size,** which it doesn't check.
  `TRSHD6` gives a one-head partition 2 granules of 16 sectors per cylinder, and
  `RSHARD6` 8 of 4. With the wrong one `DIR` still lists the files, with an
  impossible amount of free space, but a file it writes lands in the wrong place.
- **`RSHARD5` crashes on some wrong answers** to its setup questions, with or
  without a hard disk, by pushing on the stack until it wraps. It isn't our
  controller.

### Booting a hard disk

We boot LDOS 5.3 and LS-DOS 6.3 hard disks the way their owners did, from a
floppy that loads the hard disk driver, but we make the floppy ourselves, in
memory, from the hard disk (`HardDiskBoot.ts` in trs80-disk). Neither the ROM nor
the DOS is patched, so FreHD's boot path (above) isn't needed.

- **What's on the floppy.** It starts as our system disk for the same DOS and
  model, with only the system files. From the hard disk's first partition it gets:
  - `CONFIG/SYS`, which SYSGEN wrote. It holds the installed drivers, with the hard
    disk's, and the drive tables that make the hard disk drive 0;
  - `SYS0/SYS`, so that the resident DOS is the one `CONFIG/SYS` was saved from;
  - cylinder 0, head 0, sector 2, the DOS's settings. Byte 1 says whether to load
    `CONFIG/SYS` at boot: 0x00 to load it, 0xC9 (a `RET`) not to. LS-DOS's name,
    date, and AUTO command are in this sector too. A partition that we formatted has
    only the version (and LS-DOS's name) here, and booting with that sticks at the date
    question, so then the floppy keeps its own;
  - for LDOS, the end of the GAT from 0xD0: the name, date, and AUTO command, which
    it reads from the floppy.
- **When it's in the drive.** It's inserted, write-protected, when the ROM looks for
  a disk in an empty floppy drive 0 and hard drive 0 has a disk. It's ejected at the
  first command to the hard disk controller (a write to 0xCF): by then `CONFIG/SYS`
  is in memory and the DOS reads everything else from the hard disk. Both DOSes
  carry on with drive 0 empty, and a `BOOT` or a reset inserts a new one, made from
  the hard disk as it is then. The switch from floppy to hard disk is the drive
  table's: the DOS loads the one in `CONFIG/SYS` in a buffer, and copies it over its
  own after it has read the rest of the file, so nothing is read from the floppy
  after that (the first command to the controller came about 0.25 seconds later). If
  the DOS asks for the date and time, it does so before it loads `CONFIG/SYS`, so the
  floppy is still in then.
- **When it stays.** If that drive table doesn't have a hard disk as drive 0, the DOS
  goes on reading its `SYS` files from the floppy, so we leave it in until the next
  boot, still write-protected. No image that we have is like this; it was checked by
  swapping the rows of `m1-ldos531-keil`, `m3-ldos531`, and `m4-lsdos631-st251`,
  which failed to boot when the floppy was ejected.
- **Which model.** LS-DOS needs a Model 4. LDOS's boot sector says whether it's for
  the Model I or III, and a Model 4 also boots the Model III's. If it's a loader for
  neither, we guess a Model III and let the user choose.
- **Which partition.** `CONFIG/SYS` holds the drive table, so it alone decides which
  partitions the DOS uses and what their drive numbers are. The disk has nothing like
  a master partition table, so it can hold several separate sets of partitions, each
  booted from a floppy of its own. We boot from the first partition, or in trs80-tool
  from the one in `--partition` (`run` and `disk boot`).
- **What can't be booted this way:** a disk whose first partition (or the one asked for) has no
  `CONFIG/SYS` (`hxchard-ldos5-6part.hdv`) or whose settings say not to load it, and
  other DOSes.
- **Checked** (December 2026) with `m1-ldos531-keil`, `m3-ldos531` (also on a Model
  4), `m4-lsdos631`, `m4-lsdos631-st251`, and `hxchard-lsdos6-6part`: each reached
  its prompt with drive 0 empty, and copied a file to a partition (not tried on the
  Model 4 for `m3-ldos531`) that read back the same with trs80-tool. An AUTO command set with the DOS ran
  at the next boot on the first two (the second on a Model III) and `m4-lsdos631`.

### CONFIG/SYS

`disk create --system` makes an LDOS 5.3 or LS-DOS 6.3 hard disk that boots
(`HardDiskSystem.ts` in trs80-disk). It rewrites the drive table in a `CONFIG/SYS` that the
DOS saved, which the templates hold for each DOS and model, and never one from a user's
disk. Measured (December 2026) on files that LDOS 5.3.1 (Models I and III) and LS-DOS 6.3.1
saved with MISOSYS's `RSHARD1`, `RSHARD5`, and `RSHARD6` drivers:

- **The file** is a snapshot of memory in the format of a CMD file: records of type 0x01, each a
  length that counts the two bytes of the load address (0 to 2 mean 256 to 258), the address, and
  the bytes; and a record of type 0x02 at the end. The DOS loads it at boot.
- **The drive table** is the only record of 80 bytes: 8 drives of 10 bytes. Each has 0xC3 (a
  `JP`) if the drive is enabled or 0xC9 (a `RET`) if not, the driver's address, and seven bytes
  that describe the drive. For a hard disk partition those seven are the same as GAT bytes 0xF9
  to 0xFF, which the driver writes when it formats, and which our format writes too. Bit 3 of the
  first of them is set for a hard disk and clear for a floppy. LS-DOS sets bit 7 of the second for
  whichever drive is 0, so it goes with the number and not the disk.
- **The driver** is in the file where the hard disks' rows say. It starts with a `JR`, and at an
  offset of 4 it has its name with the length first (0x03, `RSH`). The whole disk's cylinders (two
  bytes) and heads follow. Nothing else that we found in it depends on
  the partitions.
- **What we write:** the partitions as drives 0 and up, then the template's floppies, and the
  rest disabled. A template without one table, a hard disk's row, or that driver is an error.
- **System files** have to be in their own directory entries: SYS0/SYS to SYS5/SYS in 0x02 to
  0x07, and SYS6/SYS to SYS13/SYS in 0x20 to 0x27. The DOS finds them by those and not by name, and with
  them elsewhere it starts, but says "Error 07H" for a command. `TrsdosWriter` puts them there.
- **When partitions change,** a `CONFIG/SYS` with the old layout would have the DOS use, and write to, the wrong
  places. So `partition --add` and `--delete` (`changePartitions()`) rewrite it, if it's just what we'd have made
  for the partitions as they were. Any other, such as one that the DOS has saved since, is left alone, with a warning.
- **Checked:** for 840 cylinders and 6 heads in partitions of 168 cylinders, the rows and the
  size are the same as the real drivers' on all three models. These booted, and copied a file
  to the last partition that read back the same: LS-DOS with 5 partitions of that, and with 1,023
  cylinders and 8 heads in 6; LDOS on the Model III with 1,023 cylinders and 8 heads in 6; and on
  the Model I with 306 cylinders and 4 heads in 2.

## Disks worth remembering

As of October 14, 2026 the collection is 665 images: 598 DMK, 32 HFE, 13 DSK,
13 IMD, 5 JV1, 4 JV3, all with sidecars and snapshots. `model2/` holds the IMD
images, a sample of Pete's Model II archive (see its `README.md`). Of its
Model II disks all decode, though `RACM2DEV.IMD` has an empty directory. The biggest part is `peter/` (152): Ira's set
of disks that trsread and trstools couldn't read but VDISK could (see its
`README.md`). Thirteen byte-identical copies were removed when it was added,
and their names kept as aliases. `telanoc/` holds all 31 HFE images, made by
Discord user telanoc with each DOS on a Model I, III, or 4; the file names say
the DOS, sides, density, and cylinders, and the `README.md` says which boot.
`quentin/` holds disks from Quentin Barnes;
its first, `DISK-take3.dmk`, has 128-byte sectors (a CP/M-style layout, not a
TRS-80 DOS) and made 3.0.0 throw, because the GAT sector was shorter than the
lump count. `Moon Rover ... [Dual Boot].dmk` boots on both the Model I and III:
cylinder 0 has a single-density sector 0, which the Model I ROM boots, followed
by double-density sectors 1-17, of which the Model III ROM boots sector 1; the
other cylinders are single density, 10 sectors. Its file system is an empty
LDOS 5.1 data disk (directory on cylinder 20), and the game lives in raw
sectors the GAT doesn't mark as used.

**`willus/`** holds 25 disks picked from willus.com's archive of TRS-80
software (`~/Dropbox/Personal/willus.com/trs80`, about 15,500 DMK files). Most
of that archive is useless here: willus copied each program, even ones listed
as original disk images, onto a 40-track TRSDOS 1.3 disk for his emulator, and
those are all identical in layout. Only the roughly 900 images that aren't
256,016 bytes are originals, and 873 of them aren't in this collection. The
picks are DOS versions we lacked (DOSPLUS 3.2.1, VTOS 4.0 and 4.0.1, TRSDOS 2.0
and 6.0.0, Percom DoubleDOS 4.23, MultiDOS 1.5, RAPIDOS, two DOSPLUS IV, two TRSDOS
2.3B system disks, an 80-cylinder double-sided NEWDOS/80 disk) and disks that
exercise gaps in `FLOPPY_TODO.md`. Each sidecar's notes say why it's there.
The rest of the archive's originals are worth rescanning when a gap needs more
evidence: there are, for example, about 100 double-sided LS-DOS data disks.

**DOSPLUS 3.2 existed** (trs-80.org: Micro-Systems released 3.1 through 3.4 in
1980-1982). `willus/dsp1321a.dmk` is 3.2.1 for the Model I, with 0xCB = 0x32
and DOSPLUS's `F3 FE` boot sector. The 0x32 disks in `peter/` (five that decode) are not
DOSPLUS: they share another boot sector, which says "Not A System Disk:", from
Super Utility+ 3.2 (see "Super Utility+"). Super Utility+ 3.1 writes 0x31 (`ira/tamer`, 1983,
with LDOS-style 32-byte entries and a HIT), and its 0xCC is the cylinders minus
35 even below 35, wrapping to a byte: 0xEA there for 13 cylinders, which the
lockout table confirms. The image has 22 cylinders; 13-21 hold only the
double-density format fill, 6D B6 repeated.

**Filenames came from wherever the images were found, and some were wrong.**
These were renamed in October 2026, from evidence on the disks; each sidecar's
`aliases` keeps the old name:

| Old name | New name | Evidence |
|---|---|---|
| `StarTrek-Trsdos-8.2.dsk` | `StarTrek-NEWDOS80.dsk` | GAT byte 0xCB is 0x82, NEWDOS/80 v2; "8.2" was our old misreading |
| `simple/DOSPLS2B.dmk` (and `C`, `D`) | `simple/ldos-5.1-dosplus2-source-b.dmk` (`-c`, `-d`) | LDOS 5.1.3 data disks (GAT name "LDOSDISK", LDOS boot sector) holding DOSPLUS II's assembly source |
| `simple/trsdos-2.1-sssd-1.dmk` | `simple/trsdos-2.2-sssd.dmk` | SYS0 banner (negated) says VER 2.2 |
| `simple/trsdos-2.1-sssd-2.dmk` | `simple/trsdos-2.3-sssd-2.dmk` | SYS0 banner says VER 2.3 |
| `simple/trsdos-2.1-sssd-1.jv1` | `simple/trsdos-2.3-sssd.jv1` | SYS0 banner says VER 2.3 |
| `peter/055 - DosPlus IV Master.dmk` (and `055v`) | `peter/055 - Orchestra-90 [Labeled DosPlus IV Master].dmk` (and `055v`) | only BOOT/SYS, DIR/SYS and ORCH90/CMD; the boot sector is Orchestra-90's. A third copy was already named `[Really Only ORCH-90]` |

So a filename is a hint, not evidence. Before relying on one, check the
SYS0 banner, the boot track and the GAT.

- `NEWDOS-80 v2.0 Build 02.03.87 (-)(Apparat)[h Horst Weikamp][German].dmk`: the
  only double-sided, mixed-density NEWDOS/80 disk. Cylinder 0 is 5-sector single
  density on both sides; `GPL=6`; the data area starts at cylinder 1, skipping
  both sides.
- `49VFRED.DMK`, `52VFRED.DMK`, `41BFRED.DMK` and the rest of the "FRED" disks:
  the only `GPL=8` NEWDOS/80 disks (`52VFRED` has 15 of 15 hashes, `49VFRED` 74 of
  74). Their PDRIVE `TD` byte disagrees with their `SPT`, and `52VFRED`'s GAT
  isn't a granule bitmap at all — it reads `0x25` in every used lump — though
  every file reads cleanly. `73BFRED.DMK` has a PDRIVE `SPT` that doesn't match
  its media.
- `dospls34.dmk`: DOSPLUS allocating side 1, with the directory on side 0 only
  and SYS10-12 on side 1 of the directory cylinder. `willus/PRODUCER.dmk`
  (DOSPLUS 3.4) and Cornsoft-Brix `bath4` (DOSPLUS 4.0) do the same.
- The Cornsoft disks and `DS023.DMK`: double-sided images used single-sided.
  `Cornsoft-Brix-Development-newshell2-bath3.dmk` and `F05 - Monas Main Disk 2.dmk`
  are the reverse, double-sided allocations imaged with one side.
- MultiDOS's "pseudo density" disks (`MultiDOS v1.4` through `v1.7P`): NEWDOS/80-style
  5-sector granules with `GPL=2` and the data area from cylinder 1, unlike
  `MLTDOS4P.dmk`, which uses TRSDOS-style lumps.
- `newdos80-DSSD-80T.dmk`: the first double-sided NEWDOS/80 disk, and the one that
  settled how `SPT` and lumps work across sides. 80 cylinders, single density, 10
  sectors on each of two tracks per cylinder, directory on cylinder 8 side 1. Its
  twin `newdos80-SSSD-80T.dmk` holds the same content single-sided, and their
  deleted-marked file occupies the same absolute sectors on both, which confirms
  the side-0-then-side-1 order a second way.
- `qb-games2-flippy-games1.dmk` and `games1_flippy_games2.dmk`: the two sides of
  one flippy disk, read separately. Each is its own single-sided disk with its own
  directory, so they are not aliases. Both are double density with a
  single-density 10-sector cylinder 0, and both have their directory mid-track at
  cylinder 10 sectors 8-17. The first also has an incomplete cylinder 37 (17
  sectors) and two cylinders left over from an earlier format.
- `irwin-newdos80-v2.0.dmk`: PDRIVE says `TC=35` but the image holds 40 formatted
  cylinders, and the GAT agrees with PDRIVE, marking everything past cylinder 34
  unavailable. A formatted cylinder is not necessarily one the DOS will use.
- `SuperUtility-1su.dmk`: copy protection with 182 duplicate sector numbers per
  track (same number in both densities) and garbage side bytes in its IDAMs
  (32, 64, 72, ...). A sector map keyed by position keeps only the last of each.
  The Model I's FD1771 ignores the side byte when reading (*Machine Language
  Disk I-O*, page 22), so a Model I disk can put anything there.
- `NEWDOS90.dmk`: the NEWDOS/80 lump case described above. NEWDOS/90 is an
  update of NEWDOS/86, itself built on NEWDOS/80 v2, so the on-disk rules are
  NEWDOS/80's. Its GAT byte 0xCB is 0x82, NEWDOS/80 v2's, and its SYS6/SYS
  banner names it NEWDOS/90 (see "Identifying the DOS").
- `trsdos-2.3B-sssd.dmk` (renamed from `trsdos-2.3-sssd.dmk`): the only TRSDOS
  2.3B disk, with no BOOT/SYS or DIR/SYS entries and a boot sector that loads
  SYS0 without the directory. See the TRSDOS 2.3B section.
- `LD4-631.DSK`: a DMK header claiming 40 tracks but holding 79 tracks' worth of
  data, so it's a truncated double-sided image that the DMK reader rejects.
- `trsdos13-corrupt-side-2.dmk`: valid side 0, garbage side 1 including 400
  sectors claiming 1024-byte size codes.
- The dual-boot disks (`Cosmic_Fighter…`, `sledge13.dmk`) and `ldosutil.dmk`:
  cylinder 0 holds exactly two sectors, single-density sector 0 and
  double-density sector 1, and nothing else. `ldosutil` and `sledge13` are
  otherwise ordinary single-density Model I disks. Others put sixteen
  double-density sectors there; see "Boot sector prefixes".
- Mixed-density disks (8 of them, all single-sided) have a single-density
  cylinder 0 and double-density elsewhere: the Model I doubler convention.
- Five DMK files set flag bit 6; none set bit 7.
- `ira/bad-crc/`: disks where our files' CRCs differed from TRSREAD's and
  VDISK's. Six were our bugs (above, and the HIT). In two the other tools are
  wrong. `AIDS Plus-II` is a double-sided DOSPLUS allocation (6 granules per
  cylinder in the GAT) imaged single-sided, so every granule on side 1 is
  missing; VDISK substitutes the next cylinder's side 0, which holds other
  files, and TRSREAD is inconsistent. On the two `High Resolution` disks,
  SYS13/SYS links to an extended entry (DEC 0x67) that is all zeros though the
  HIT still holds SYS13's hash there; both tools read the zeros as an extent
  (lump 0, granule 0) and append two sectors of the boot track.
- `ira/no-extract/`: 42 disks that TRSREAD and VDISK extracted files from and
  an older trs80-tool didn't. 2.9.1 found no OS on 13, threw on one, and found
  the wrong layout on many more; by 3.2.0 all decoded, and the FXDE hash and DMK pointer fixes
  above recovered the rest. What's left can't be read by any tool:
  `Network 3 ... v2.1.4 [Incomplete]` has noise on tracks 8 and 9;
  `SmartNet ... [84-11-xx Drive 1]` is an 80-cylinder file system imaged at 42
  cylinders, so four files run off the end; and the hacked MultiDOS's DOS/SYS
  claims 36 sectors from a 10-sector boot track, so it's read short (the
  BOOT/SYS rule now covers DOS/SYS, MultiDOS's boot file). The NEWDOS-86 and
  NEWDOS-90 system disks are named by their banners; their utility disks have
  no system files and stay NEWDOS/80 v2.0.
- `ira/DMK-Images-From-v342/`: Ira's comparison of TRSREAD, trs80-tool 3.4.2 and
  VDISK over 7,684 images: the 48 that only we couldn't read, the 6 no tool could,
  and the 2 where only our CRC differed. All 56 are byte-identical to disks already
  in the suite. Our `response.txt` there says which we now read and why the rest are
  left. Two notes from it: on `PageIt v2.0`, BASIC wrote its program the 2.3 way
  (count 42, EOF 32, ending at byte 10,528), so under the 1.3 size rule the
  directory claims a sector its extents don't hold; we read the 42 sectors there
  are, and TRSREAD and VDISK add 32 bytes of the sector after the extent. And
  `Super Utility + Copy Utility [Set 3]` keeps its directory on cylinder 3, as
  boot byte 2 says, while DIR/SYS's extent points at cylinder 17, every sector of
  which has a CRC error: copy protection, left undecoded.
- `Newclock-80 [Set 1]` and `AITech LISP v2.0 [Set 1]` (in `ira/lk-341-set-1`,
  tagged `no-boot-track`): DMK images whose track 0 has no IDAMs. Its bytes
  aren't a decodable track either: on Newclock the 1 bits are mostly 3 or 9
  apart, which fits neither FM nor MFM. The other tracks are fine. Newclock
  Set 1's tracks 1-34 hold the same sector data as `ira/newclokd`'s Set 2,
  except for the disk name and date in the GAT, so Set 2 shows what's missing:
  BOOT/SYS, and TIMESET's first granule (cylinder 0 sectors 5-9). AITech is
  LDOS 5.3 and loses BOOT/SYS and SYS0/SYS, while its 17 user files are clean.
  Both decode since October 2026, when the readers stopped requiring a boot
  track for files whose extension names the format.
- `ira/Montezuma-1.42`, `ira/Montezuma-2.32`, and `ira/QuickTerm`: Montezuma
  CP/M disks where TRSREAD's files differed from ours, and ours are right on
  all three. TRSREAD cuts files with text extensions (`.DOC`, `.ASM`, `.BUG`,
  `.NEW`) at the first Ctrl-Z and leaves the rest whole records; on 1.42 every
  difference was that cut, CRC for CRC. We now clip text files too (see
  "Clipping text files"), by content as well as extension, so our 1.42 files
  match TRSREAD's. 2.32 is a single-sided file system
  (2 reserved tracks, 85 blocks) in a double-sided image, and TRSREAD reads it
  double-sided, so all its files are scrambled. QuickTerm (342K format, OFF 4)
  matches except `WHATS.NEW`, which is damaged on the disk: its 30 records
  start with 244 bytes of junk (a Ctrl-Z run at byte 162) and stop mid-word,
  and the rest of block 32 is 0xE5. TRSREAD's cut leaves only the junk. 2.32
  also has a live entry with a blank name and extension `PRN` and no records
  (ASM run without a filename makes ` .PRN` and ` .HEX`); we count it as a bad
  entry and skip it, and TRSREAD lists it as `.PRN`.
