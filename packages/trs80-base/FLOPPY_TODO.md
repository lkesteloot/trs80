# Floppy decoding: known gaps

What we know (mostly from `FLOPPY_FORMATS.md`) that the code doesn't do yet. Each item names its
evidence disks, all in `~/mine/trs80-floppy-regress/disks`. When the code catches up, delete the
item outright; git history keeps what was done. Choices not to do something are at the end, under
"Decided against".

## Decoding the layout

- **One side unless proven otherwise.** The 2.3 and NEWDOS/80 generators try both allocation
  sides, and `compareTo()` breaks ties toward one side (see "Allocation sides are not media sides"
  in `FLOPPY_FORMATS.md`), so a double-sided disk with nothing on side 1 can read as single-sided,
  and the writer would never use side 1. The write gate trusts GAT byte 0xCD bit 5 on the LDOS line
  (`gatProvesSides()`); the other DOSes' 0xCD isn't reliable (DOSPLUS, MultiDOS, NEWDOS/80, RAPIDOS,
  VTOS, TRSDOS 2.x), so 12 two-sided images stay `SIDES_UNPROVEN`. The media block (next item)
  would be a second opinion for TRSDOS 6 and LS-DOS.
- **Read the GAT's media block** (0xF5-0xFF, "\x03LSI" or "\x03631" then seven Drive Control
  Table bytes; see "What the TRSDOS 6 manuals add"). It gives density, sides, sectors and granules
  per track, granule size, cylinders and the directory cylinder, and was right on all 18 disks that
  have it and on 124 of 135 of willus's. Today it's read only to name LS-DOS 6.3 releases. Use it
  as the first candidate's parameters, or as a score bonus, like PDRIVE.
- **Directory size is tried, not read.** Among tied candidates, the one whose directory is exactly
  DIR/SYS's extent wins (`dirSysConfirmsSize`). A disk without DIR/SYS, or whose DIR/SYS disagrees
  with the HIT, still falls back to "ties go to the smaller one", and the HIT's byte 0x1F isn't firm
  either (`peter/TRS-80 Format [Set 1]` lists files past it).
- **(Granule size, `GPL`) as candidate parameters for every family.** MultiDOS uses TRSDOS-style
  lumps on `MLTDOS4P.dmk` but `GPL=2` with 5-sector granules on its pseudo-density disks; several
  non-NEWDOS/80 disks (`BUSINESS`, `COMREF`, an Infocom loader) need 5-sector granules too.
- **The PDRIVE table as a decoding hint.** `readPdriveTable()` is used for naming, sizing and
  writing, but not to pick candidates: try its `GPL` and `DDSL` first, trusting the media over its
  `SPT`, and its `SPT` over its `TD`.
- **The lump count follows the image, not the file system.** `lumpCount` comes from the image's
  cylinder count, so an 80-cylinder image of a 40-cylinder disk decodes with 80 lumps. The writer
  and `trim` use the proven size (`findTrsdosDiskSize()`), but the decoder doesn't.
- **The lockout table** is read from GAT 0x60 for `cylinderCount` bytes on every family. NEWDOS/80
  has none, and past 96 lumps that range is GAT (`newdos80-DSSD-80T.dmk`).
- **The hit floor** may still reject a blank UltraDOS data disk (no BOOT/SYS, and we don't know
  whether it has DIR/SYS). None in the suite.
- **Boot byte 2 as evidence.** It names the directory cylinder (or NEWDOS/80's starting lump) on
  all 76 decoded Model I/4 disks, but candidates use it only to accept a DIR/SYS that points
  elsewhere. A score bonus would help 1.3 and 2.3B directories, which have no DIR/SYS.
- **Garbage directory slots reject whole candidates.** An in-use slot with an unprintable name
  makes `decodeDirEntry()` fail and the candidate score −1. Count it as a miss instead: `Abacux X
  ... [M3][Original].dmk` (45 good hashes, 8 garbage slots), `willus/l808212a.dmk`,
  `willus/wdhddr12.dmk`, and five LOAD-80 disks in willus's archive. `getDirEntries()` also drops
  such entries silently.
- **Disks read without their HIT** (see "A HIT can be wrong while the directory is fine"): six
  TRSDOS 6 disks whose HIT is a copy of a file sector, `RemDisk 1` (HIT shifted by a byte), and four
  damaged directories. Ignoring the HIT lists entries the DOS can't reach. Trust the HIT bytes that
  match, or detect the one-byte shift.
- **Stray sector IDs inflate `TrackGeometry`'s range** (copy protection's 124-126 on a 0-9 track).
  `sectors` uses `getExpectedSectorRange()`, but `cylinder0Differs` and the BOOT/SYS filter still
  see the raw range. No disk in the suite is hurt, and using the core range made `ORGADV1M.DMK` and
  the `super-utility` disks worse (October 2026), so leave it until a disk needs it.
- **Images made by stepping an 80-track drive once per track** of a 40-track disk: `Make-80 v1.2
  [M1][Set 2][Disk 1 of 2]` has cylinder *n* on track 2*n* and noise between. A reader could notice
  IDs that say half their track number and read only those tracks.
- **A `.dmk` that's really JV1.** A `.dmk` name tries DMK, then JV3, but not JV1:
  `willus/ld1-531.dmk` stays undecoded.
- **TRSDOS 1.3 disks that fail the strict GAT check.** 11 disks in Ira's collection: the Micro
  Clinic and Floppy Doctor disks (a GAT in 2.3 form for 2 granules), Inventory and Sales Analysis
  (NEWDOS 2.1, damaged), and REMassem (stray bits). Kim Watt's File Transfer System disks are refused
  for `SYS0/SYS is damaged`, since their system-file table puts SYS0 on the single-density boot
  track; that's how they're made, and whether to write them is open.

## Files and directory entries

- **Programs that run past their EOF byte.** `check` notes them and `repair
  --fix-program-sizes` fixes them (see "Programs that run past their EOF byte"). Left:
  - The entry-point test skips programs that transfer to a DOS or ROM address, such as
    `PASLIB/V22` on `ira/lk-410-crazy-errors/Small C v2.1 ... [Disk 2 of 4].dmk` (0x402D, 14 bytes
    past its size). Allowing known DOS entry points would catch it.
  - About 25 programs read as truncated even with the rest of their last sector (`DRAGON/CMD` on
    `peter/F05 - Monas Main Disk 2.dmk`, the Post Man files on `ira/lk-341-set-1`, `FASTER/CMD`).
    Something else is going on.
  - `repair` can't run on disks whose DOS is unknown.
- **Which size rule a TRSDOS 1.x disk's files use, when the disk doesn't say its release.** We read
  those with 1.3's rule, but some of their files were written with 1.1's and 1.2's, and come out 256
  bytes too long. One disk can have both: on `APL Plus 80 System v3.5 ... [Disk 1 of 2]`, 17 CMD files
  end where the 1.2 rule says and 9 where 1.3's does, and `Lazy Writer v1.8d` and `Creator and Reporter
  v3.11` are mixed too. So it would take a per-file test (where the program ends), not a per-disk one.
  The reverse happens on 1.2 disks, where a file that 1.3 wrote loses its last 256 bytes
  (`TETRS4/CMD` on `trsdisk1.dmk`). See "File sizes" in `FLOPPY_FORMATS.md`.
- **Intact files whose extents are shorter than their size.** About 30 files, which `readFile()`
  clips; that's why file damage doesn't check this.
  - TRSDOS 1.x, one sector short: BASIC programs that decode cleanly (`PageIt v2.0 ...[M3].dmk`,
    the `Network 3 Student` disks). On 1.1 and 1.2 it was the size rule, now fixed.
  - Copy-protected originals: STELLAR/CMD (104 of 116 sectors on all three `Stellar Escort` sets),
    DEFENSE/CMD, WEERD/CMD.
  - System files: DIR/SYS on `telanoc/model1/m1_ld53_ds_dd_40_system.hfe` (12 of 18), SYSRES/SYS on
    the MultiDOS 1.7P disks (10 of 20).
  - Sizes in the tens of thousands of sectors: EDIT/BOL on `MLTDOS4P.dmk`, BACKUP/CMD on
    `MULTIDOS.dmk`. Probably a MultiDOS size field we read wrong.
- **Files with no extension arrive on the host without one.** `extract`, the web app's ZIP export,
  and its Import button use the DOS's name as is (`MAZE` on TRSDOS, `MENU` on MicroDOS). Files
  written to the host could get an extension from their contents, as `getTrs80FileExtension()`
  does for cassettes.
- **TRSDOS 1.3 system files** (see "TRSDOS 1.3 system files"):
  - SYS0/SYS starts with the boot sector, since slot 0's extent covers it.
  - A system file's size is its whole extent; ending each module at its transfer record would drop
    the slack (SYS3's second granule on the CP-500 disks).
  - Slots that hold only format filler are listed (13 on `difficult/trsdisk1.dmk`). The GAT can't
    rule them out (`CP-500 DOS500 ... [Disk 1 of 2]` marks every system granule free); checking
    that the first sector starts a load module could.
- **Zero-length files read as BASIC programs** (`TESTDAT4` on `NEWDOS1D.dmk`), from
  `decodeTrs80File()`'s sniffing.
- **File dates on the wrong DOSes.** Bytes 1-2 are read as a date on every 2.3-family disk
  (`TrsdosDateForm.BYTES_1_AND_2`), but NEWDOS/80 keeps flags in byte 1 and zero in byte 2, and
  TRSDOS 2.3 has no dates.
- **The "date not set" bit.** `hasDate()` goes by the month alone. The LDOS line also has bit 4 of
  byte 1 (see "Directory entries (2.3 family)"), which the writer sets but the decoder doesn't read.
  Check whether any disk sets it with a month from 1 to 12.
- **LDOS 5.3 and LS-DOS 6.3 time stamps that fail the checks.** On a few system disks the same
  files share one value in bytes 18-19 that reads as a time with the year one off from byte 2's
  (0x2673 on `simple/trs80gp/LD3-531.DSK` and both `telanoc/model3/m3_ld53_*_system.hfe`, 0x6BA3 on
  `telanoc/model1/m1_ld53_ds_sd_40_sys-no-sole.hfe`, 0x0A45 on
  `telanoc/model4/m4_ld63_ss_dd_40_system.hfe`), so they're kept as passwords. Running `DIR (A)`
  on one in an emulator would show whether the DOS prints a time.
- **Protection level names on TRSDOS 1.3 and 2.7** are TRSDOS 6's (1 remove, 3 write, 4 update),
  inferred from Model II TRSDOS, not from a manual; the TRSDOS 1.3 Reference Guide (PDF page 5)
  lists LDOS 5.1's names without numbers. Check against *Model III TRSDOS Commented* (near 475C)
  or a disk with files at each level. NEWDOS/80 calls 7 LOCK, which we show as NO_ACCESS.
- **System-file slots on LDOS 5 and TRSDOS 6 data disks.** The writer keeps DECs 0x02-0x07 and
  0x20-0x27 free there, as the LDOS manual says (page 209), yet 36 of 324 LDOS 5 and 17 of 72 TRSDOS
  6 data disks in Ira's collection have user files in them (`Le Script v2.0 [M3][Set 1][Disk 2 of
  2]`). Running the DOS's own COPY onto a data disk would show whether it uses them.

## Naming the DOS

- **What `dosName` can't tell yet** (see "Identifying the DOS" and "Boot sector code by DOS"):
  - Which NEWDOS/80 v2 release wrote a data disk, or a system disk whose SYS0/SYS isn't NEWDOS/80's: they're
    named "v2.0, v2.5 or v2.74". Where there are other system files, Ira suggests matching their CRC-32s against
    each release's File Manifest (2.0 and 2.5 differ in SYS0, SYS3, SYS16, SYS17, SYS21, and the utilities).
  - What wrote GAT byte 0x53 on TRSDOS 2.x-boot-sector disks (named "NEWDOS 3.0", though NEWDOS
    3.0's FORMAT writes 0x21).
  - Kim Watt's 0x50 disks and the Planet Makruk disks ("Unknown DOS").
  - DOSPLUS II data disks (0xCB is 0x10, as on MultiDOS 1.x, and no banner); a boot sector hash
    table would name them.
  - Left from #53, with reasons in "Boot sector code by DOS": G-DOS's and H-DOS's versions,
    NEWDOS/80 2.1b by the directory cylinder, HIT 0-1 `A2 C4` as TRSDOS 1.5, and MultiDOS by HIT
    bytes.
- **Boot loaders not recognized yet** (`Trsdos.bootLoader`; see "Boot loaders"): Electric
  Pencil's (`00 FE 11 F3 CD C9 01 31 FC 42`, 5 "Unknown DOS" disks), Moon Rover `[Dual Boot]` (LDOS
  5.1 with a MultiDOS-like boot sector), and `willus/K0-320.dmk`.
- **The boot model from FreHD's loader.** Its model byte (1, 3, 4, or 5) could choose the model in
  `chooseBootModel()`. `BootModel` has no 4P.
- **Boot-screen models that aren't facts yet.** 31 `[M4]`/`[M4P]` disks of Model III-mode DOSes
  (TRSDOS 1.3 with MODELA/III, MultiDOS's Model 4 releases, NEWDOS/80 2.0, LDOS 5.3.1) were
  booted in trs80gp as a 4 or 4P and get a Model III, which may be right. 65 CP/M disks
  (Montezuma, Lifeboat, LNW, FMG, TPM) get no model from `info`, so there's nothing to check.
- **Percom disks with no directory** are named but list no files: the hacked MicroDOS 1.12's
  directory (another format, two entries whose sector numbers are unclear), the four Model I
  turnkey disks (programs at fixed sectors), and the Model III disks (addressed by sector from
  BASIC). The last two could only be shown as raw sector ranges.

## Unresolved disks

None of these blocks anything; each disk's sidecar says more.

- `lanhawk/Archive2a/ARCH067.DSK`, `ARCH146.DSK`, `ARCH158.DSK`: named "DOSPLUS 3.2.1, 3.3 or
  3.4" from BOOT/SYS's passwords, with 0xCB rewritten to 0x50, so not written. Their boot sector
  matches eight DOSPLUS 3.3 disks byte for byte, so probably 3.3. Ira's fill test would settle it
  (3.3 fills never-written sectors with 0xE5, 3.4 with 0x00).
- `ira/lk-341-set-1/Defense Command ... [M13][Dual Boot]` (both), `... [M1][Original]`, the three
  `Stellar Escort` disks, and `Weerd`: decoded with the TRSDOS 1.3 layout, one file each, but Ira
  says `Defense Command` has a 2.3-layout directory on cylinder 17 (BOOTER/SYS, DEFENSE/CMD,
  HISCORES/DEF), as `Defense Command [Set 1]` decodes. Find out why the 1.3 layout wins.
- `peter/52VFRED.DMK`: its GAT reads 0x25 in every used lump, which isn't a granule bitmap, so no
  candidate passes the strict check and it falls back to the best score.

## Writing

- **NEWDOS/80** (see "Writing NEWDOS/80"):
  - Version 1.0 in layouts other than single density one side and DoubleZap's double density
    (other patches; double-sided double density has another sector order).
  - The DOS's directory slot when the hash's sector is full: we match its first choice, then take
    the lowest free slot, but the DOS goes one, two or five sectors on (under DoubleZap 2.10, the
    next sector's first free entry, wrapping; #209). A test disk would settle it: on a fresh
    8-sector data disk, save nine or more small files whose names hash to one sector, then a few
    that hash to the next ones, imaging after each save. A big file would show where FXDEs go.
  - Version 3.0's own Model III boot sector.
  - Disks of more than 96 lumps with no PDRIVE table whose GAT doesn't prove its size (see "More
    than 96 lumps with no table"). None in the collection.
  - `create` and `format`: we have no NEWDOS/80 boot sector.
  - G-DOS and H-DOS; and NEWDOS/86 and NEWDOS/90 file dates (`add --date` is ignored and `attrib`
    refuses one; the form is in "NEWDOS/86 and NEWDOS/90 file dates").
  - VTOS (16%) and NEWDOS/90 (15%) put files in their hash's sector a little more often than
    chance; worth a look.
- **NEWDOS 2.1 and 3.0** (written under TRSDOS 2.x's rules): KILL on data disks zeros the entry as
  TRSDOS 2.x does, since the disks don't name NEWDOS, though NEWDOS leaves it for an undelete. NEWDOS
  2.1 also allocates one granule at a time where TRSDOS 2.1 and 2.2 take at least two. No `create`
  or `format`.
- **TRSDOS 2.7's extended entries.** None of the 24 2.7-layout disks has a file with more than one
  extent, so the writer refuses a file that needs an FXDE and won't rename or repair one. A disk
  made by the DOS with a fragmented big file would settle it.
- **MultiDOS** (see "Writing MultiDOS" and "Writing MultiDOS 2.10 and later"):
  - Disks with a volume on each side (`SI=2`): none in the collection, so the second volume isn't
    read either.
  - GATs whose 0xCC and 0xCD fit neither form, on two-sided disks and 2.10 and later (one-sided
    1.x and 2.00 are sized by the lockout table, #181). `Boss` (GAT says 18 of 40 cylinders, with a
    long tail) isn't written. The three Sunburst 1.5K disks are repair-only (#191); nobody has booted
    one to see whether 1.5K keeps its GAT that way.
  - Taking the size from the lockout table first, as 1.x's DIR does, would change disks we already
    write (`MultiDOS v1.7.0 [M3][Set 4]`, 40 cylinders to 39; #181).
  - A disk with no version (`Bright-412`, 2.0 by its label only).
  - `create` and `format`: #28 gives 1.0's FORMAT track layout, but we have no MultiDOS boot sector.
- **TRSDOS 2.3B `create` and `format`.** Writing works, but `getSessionFormatDos()` has no 2.3B
  template. Its data-disk boot sector differs from the system disk's only in byte 216, so the
  template would come from a bare data disk through `ExtractTemplates.ts`.
- **Our TRSDOS 2.3 data disks have the system disk's boot sector** (0xE1 at 0x7D, where 2.3's
  FORMAT writes 0xB6), so they decode as "TRSDOS 2.x" rather than "TRSDOS 2.2 or 2.3". Taking the
  template from a FORMAT-made disk would fix it, if its boot code works on disks we write.
- **Unkill and byte 1's "open for update" bit.** Ira suggests LDOS and TRSDOS 6's UNKILL clear bit
  5; `restoreFile()` leaves byte 1 alone, which keeps the KILL-then-UNKILL round trip exact. Find
  out what the DOSes do first.
- **`unkillRefusal` and `--dos`.** `dir --deleted --json` says "the disk's DOS isn't recognized"
  for a disk that `unkill --dos NAME` would write.

## New formats

- **Xenix and TRSDOS-II hard disks in the web apps:** the disk web app and my-trs-80 don't open
  them (in any of the DSK, F48, and EMU formats), since they aren't partitioned like the other hard disks. Only trs80-tool reads them, and
  `disk` refuses them.
- **Xenix tar extents** (files split across disks; see "Xenix tar disks"): `dir`, `info`, and the
  web app don't show that a file is only a part, and the ZIP export writes each part as the whole
  file. `extract` can't check where a middle part of three or more belongs. The suite has no disk
  with extents (`GAMES1.IMD` and `GAMES2.IMD`, or `XNX130D3.IMD` and `XNX130D4.IMD`, would cover
  it), and `info --json` doesn't report them.
- **OASIS** (`OASIS55A.IMD`) and **RM/COS** (`RMCOS243.IMD`), one disk each.
- **Model II details.** TRSDOS-II's flag bit 0x08, its second flag byte, privilege bits 3-4, and
  its allocation bitmap; Model II TRSDOS's bytes 1-2 and 61-63. Model II disks are read-only.
- **More CP/M formats.** Each is mostly a new `CPM_FORMATS` entry checked against real disks.
  - Omikron CP/M on the Model I (needs the Mapper board). No disks; ask the Discord.
  - Lifeboat's parameters come from one system disk, not a DPB; check other Lifeboat disks.
  - Montezuma 1.26 and 1.30 use skew 4, which ties with skew 2 when the directory reads both ways;
    the never-written records inside the files break the tie, and if they don't, we pick 2, and the files may be
    garbage.
  - 288K and 352K Montezuma disks in archive listings match no table entry.
  - How a two-sided Montezuma disk that fills side 0 first (`CpmFormat.sideZeroFirst`) continues on side 1. The one we
    have, a BIOS 1.32 80-cylinder disk, has no file that far. Montezuma's own list of disk formats (`DISK.FDF`, with BIOS
    2.32) has a different last byte for 1.26, 1.30, and 1.32's two-sided layouts (194) than for 1.42's (192), which may be
    the side order. See "Side order" in `FLOPPY_FORMATS.md`.
  - Read the BIOS's DPBs (and Montezuma's and Lifeboat's skew tables) from the reserved tracks
    instead of scoring. CP/M 1.4 has no DPB.
  - Banners not read yet: Omikron, Speed Z80, and the CP/M Plus loader.
  - CP/M 3: making or changing a label, passwords, stamps of existing files (`attrib --date`), and
    stamps on a file added without a date.
  - Montezuma's `DISK.FDF` lists 107 makers' formats (see "Other makers' disks"). Only those with disks are in. Its
    last field's low bits seem to say how the sides are ordered and numbered, and haven't been worked out.
  - Model II CP/M Plus's 1024-byte format with four reserved tracks; FMG CP/M 2.21 (26 × 256,
    interleave 1, 10, 19; `FMG221.IMD`).
  - Lobo MAX-80's double-sided, 80-track, and 8" layouts, which would need a block size per side
    count in `CpmFormat`. No disks.
  - Le Guepard's two-sided layout (4K blocks, 128 entries): we have only side 0 of six disks
    (`ira/issue-175`), which stay undecoded, and need a complete image.
  - Deleted entries (user 0xE5) for `--deleted` and unkill; `checkDeletedFileContent()` could take
    their sectors as they are.
- **MMSFORTH.** The 1985 layout, with a single-density cylinder 0 and then five 1,024-byte double-density sectors a
  track, isn't read (see `FLOPPY_FORMATS.md`). Its boot sector doesn't name MMSFORTH, so something else would have to
  identify it. MMSFORTH disks can't be written.
- **UCSD Pascal.** Only FMG's and Software Publishing's mappings are known; other vendors' won't decode until added
  to `UCSD_PASCAL_FORMATS`. The editor's text header fields aren't decoded, and `dir` shows the
  on-disk size, not the converted one.

## Image formats and conversion

- **SCP is untested** (no SCP images in the suite). It reads only one revolution
  (`DEFAULT_REV_NUMBER`); try each and keep the first good copy of each sector. When none passes,
  the CRC could guide reassigning ambiguous transitions. `guessDensity()` picks one density per
  track, so mixed-density tracks lose sectors; turning flux into a cell stream would let it reuse
  the HFE mark finder. `convert` treats SCP as sectors, losing gaps and flux detail.
- **HFE version 3** (`HXCHFEV3`) is rejected; it's documented only in the HxC source. We write
  only v1, with the alternate track 0 encoding fields 0xFF.
- **IMD and HFE images are read-only** when mounted. The IMD 0xFF per-sector size table is
  exercised only by unit tests.
- **8-inch HFE** (500 kbit/s, 360 rpm) is written but unchecked against a real image.
- **IDs the HFE reader drops** (no data mark, or inside another sector's data): the cells are
  kept, but `decodeSide()` drops them, so `compareFloppies()` calls them missing, and the
  protection report can't see them.
- **JV3 sector numbers above 39.** The reader opens them since #202, but `convert` leaves them out
  (`chooseJv3Sectors()` still requires `isPlausible()`).
- **`MISSING_SECTOR` doesn't say why** the target format couldn't hold the sector (duplicate,
  number too high, no data).
- **DMK track lengths.** DMK to HFE always makes turns of 6,250 slots, so a Read Track check like
  Big Five's fails on an HFE made from a DMK that held the right length. A DMK's length could be
  trusted when it's close to a turn and not a usual imager value. A disk whose checked tracks
  differ more than its check allows can't be held as a DMK that boots; the converter could at
  least say so. DMK tracks of 0x4000 are allowed here but not by MAME.
- **`sectors --bad` doesn't say when a sector is outside the file system**, as most of what
  `ira/odderrors-420/` reports is (past GAT byte 0xCC + 35, or CP/M's tracks). "Missing" also
  covers both a sector with no ID and an ID with no data mark.

## Copy protection, imaging artifacts, and trim

- **Copy protection signs not done** (see "Copy protection signs"):
  - Hidden directory entries (a name with the in-use bit clear, as Clone-III uses), which every
    KILL leaves too; it needs a way to tell the two apart.
  - Extents holding fewer sectors than the size (Stellar Escort, Weerd) or more (S-002 Music
    Magic's BOOT/SYS), without flagging damaged disks.
  - Directory mismatch where lumps aren't cylinders (NEWDOS/80-style), and outside the 2.3 family.
  - TRSDOS 1.1's backup count, which no disk in the collection lets us check.
  - Sectors good only at the WD1771's non-IBM length, other than VTOS 3.0's (see "Short sectors in
    free space"): Digital Talker (issue #248), and `Talking Adventure I ... [Set 1]`'s 12/2.
- **Signs that are too eager:** leftovers past the end of a disk whose size isn't proven count as
  data tracks; re-read tails and 80-track reads are listed as IDs naming another cylinder (trim and
  repair discount re-reads past a proven end, but the report and `check` don't); FA marks inside
  files (`newdos80-SSSD-80T.dmk`'s EDTASM/CMD) are flagged as possible.
- **Imaging artifacts** (`ImagingArtifacts.ts`): HFE and SCP get only the converter-marker rule; a
  late start that lost two or more sectors isn't recognized, nor is the lost sector's data tail
  before the first ID used; Ira's case disks (`Modem-80 v3.0 [Set 2]`, Network 3 Disk 1,
  Nightwalker, `GRAFPAC-80 [Set 1]`, four NEWDOS-90 images) aren't in the suite.
- **`free` counts NEWDOS/80's never-allocated granules** (non-existent per the GAT's existence
  table, or past the PDRIVE lump count), which the writer never uses. `free` would have to take the
  rule set from the write gate. 24 suite disks have some, mostly read-only; `G Texte v0.1 ... [Set
  2]` is the one writable one (1 granule).
- **More sources for the disk's size** (for `trim` and the writer). None yet for DOSPLUS IV,
  NEWDOS/80's derivatives and data disks without a PDRIVE table, TRSDOS 2.7, DoubleDOS, VTOS
  (4.0's 0xCB isn't an LDOS version, so `ldosDiskSize()` doesn't trust its 0xCC), UltraDOS, or CP/M.
  Each needs its own evidence.
- **TRSDOS 2.x disks ZAPped to 40 cylinders** are recognized only when the GAT covers the extra
  cylinders; otherwise the tail is kept, which is safe.
- **Ira's other hands-off checks for repair:** filename tags containing "Protect", a JV3 named
  `.dmk`, and odd image header bytes.

## Emulating floppy copy protection

- **Read Track synthesizes the track** from the sectors with standard gaps, even from DMK and HFE,
  which keep the real bytes; a protection that looks at gaps or dropped IDs sees something else.
- **WRITE ignores the WD1771's non-IBM bit** (bit 3 clear): it always writes the sector's whole IBM
  size, where the chip would write 16 times the length byte. READ handles it.
- **Write Track ends after 3,125 or 6,250 bytes**, not after the image's turn.
- **Nothing in the suite exercises Read Track** but Super Utility (`SuperUtility-1su.dmk`) and a
  SoftSide issue (which doesn't boot either way); both behave the same with either length. A
  program that checks later, or after a key, wasn't reached.

## Hard disks

- **Booting other hard disks.** LDOS 5.3 and LS-DOS 6.3 boot if their first partition has a
  `CONFIG/SYS` ("Booting a hard disk" in `FLOPPY_FORMATS.md`). Not done: those without one (below),
  and NEWDOS/80, DOSPLUS, MultiDOS, TRSDOS 6.2, and CP/M, which have to be booted from a floppy of the user's.
- **Booting another partition in the web apps** and the MCP server. Only trs80-tool's `run` and
  `disk boot` have `--partition`; the others always boot from the first.
- **Short images.** We take the number of cylinders from the file's length alone. Files that end before
  their last partition does (cut short, or made by a program that only writes what's used, as sdltrs's
  and xtrs's `mkdisk` do, down to a file with only a header) lose every partition that runs past the
  end. We only warn (`describeShortHardDisk()`), and not about NEWDOS/80 or MultiDOS partitions unless the
  header gives it away. To read them, use the larger of the header's and the file's counts, read the
  missing sectors as zeros, and grow the file on a write (undo and saving included).
- **Making a `CONFIG/SYS` for a hard disk that has none**, such as `hxchard-ldos5-6part.hdv`, the way
  `create --system` does. Not tried. The partitions' GATs say which driver formatted them only by their
  granule size, and the disk needs its DOS's own files too.
- **Choosing a hard disk's size in the web apps.** The New Disk panel and commander's dialog make only the
  default one, 39 MB in 5 partitions, and only one that boots.
- **Hard disks in my-trs-80** were built and turned off again (December 2026), because its files can't be
  over 1 MB, and are stored uncompressed, while real images are 6 to 67 MB. It needs another place to
  keep them, such as local files. Also to solve: which model to run on; saying why a disk won't boot;
  hard disks staying connected after something else is run; finding which drive has a file
  (`MountTab` compares objects, and decoding again makes a new one); the DOS's writes, which are lost
  on a reload; and run links, which refuse `.HDV`.
- **Hard disks in the IDE** aren't there either.
- **A hard drive light.** The emulator shows floppy drives' activity (`onMotorOn`), but not the hard
  drives'.
- **Write-protecting the other disks of a boot** in the disk web apps. Only the booted one has a switch.
- **MCP gaps:** no way to eject a disk.
- **A read of 0x37EC from ROM Basic** (a `PEEK`), or by the host through `readMemory()`, puts in the floppy
  that boots the hard disk, if drive 0 is empty. It should only happen while the ROM is booting.
- **A stale partition on a later head** can make a wrong number of heads look certain: a partition can't
  reach a head where another one starts, and we can't tell that the other is left over from an older
  layout. No sample.
- **FreHD's extra interface** (ports 0xC2-0xC5) isn't emulated: the clock, and `IMPORT2`, `EXPORT2`,
  and `VHDUTL`, which move files to and from the host. FreHD's own boot floppies need it too.
- **Several undo steps for a boot.** In the disk web app a boot is a single step on each disk, however
  much the DOS did. It could be a step for each burst of writes.
- **Writing partitions** works for LDOS 5, LS-DOS 6, DOSPLUS 3, NEWDOS/80, and MultiDOS. Not done:
  partitions over 203 cylinders, other than MultiDOS's. NEWDOS/80, DOSPLUS, and MultiDOS partitions
  can't be added or formatted.
- **Formatted partitions** are only checked with one partition of 4 heads, which LDOS 5.3.1 and
  LS-DOS 6.3.1 list and write to in our emulator. FreHD's driver hasn't been tried. TRSDOS 6.2
  partitions aren't made.
- **Why LS-DOS's `DIR` hangs on an FXDE in another directory sector** of a partition. The writer
  keeps a file's FXDEs in its primary's sector and refuses a file for which no sector has room (one
  that needs more than 8 entries, about 29 extents). LS-DOS's own such FXDEs hang `DIR` too on
  trs80gp with FreHD. Find whether a real machine hangs (then `repair` could move them and `check`
  warn) or it's trs80gp (then drop the refusal), by tracing `DIR`'s `ALL15` read or trying a real
  FreHD.
- **Montezuma CP/M** (`m4-mmcpm22.hdv`) decodes with no partitions. Its layout is in "Montezuma
  CP/M on hard disks": two drives of 3 heads, tracks running down one head before the next. Needs
  a partition view with that track order, and the DPBs from the BIOS. Add the other three
  Montezuma images from `FreHDCD.zip` to the suite first.
- **NEWDOS/80 partitions** that don't start at cylinder 0 or span heads (`HDS=`'s first and fourth
  fields), and formatted heads that no slot names (heads 6 and 7 of `m3-newdos80v25.hdv`, empty).
  The fourth image in "NEWDOS/80 on hard disks", `newdos3D` from `FreHD_Self_Boot_Start_Files.zip`,
  isn't in the suite.
- **MultiDOS hard disk samples** aren't in the suite (only Ira's two 5.10 FreHD images are).
- **DBLBIT** partitions (bit 5 of FLAG2 or GAT byte 0xCD) are skipped with a warning; no sample.
- **LDOS and TRSDOS 6 partitions without a media data block** are read-only when nothing on the disk
  settles their number of heads, and are then read with the most that could fit, which can be too
  tall. How full the files' last granules are could suggest a better number. No sample: Tandy's
  `TRSFORM6` does write a block (see "Media data block" in `FLOPPY_FORMATS.md`).
- **Formatting DOSPLUS 3 partitions** isn't done. "Partitions" in `FLOPPY_FORMATS.md` has what its
  FORMAT writes; the boot sector and its filler (0x4E) haven't been compared closely.
- **Unconfirmed:** media data block FLAG1 bits 3-2 and FLAG2 bit 4 (set on every sample); what the
  `DCT` driver's block in `hxchard-ldos5-6part.hdv` means in the starting cylinder and head.
- **F48 and EMU images of other systems** are rejected: we read only Xenix and TRSDOS-II
  in them (see "F48 hard disks" and "EMU hard disks"), and HDV's other DOSes have 256-byte
  sectors.
- **EMU images from OMTI controllers:** the regression suite's `emu/tuc/` images (Discord user
  tuc's) record `--format OMTI_20L` with 37 or 38 sectors a track on 6 heads, and aren't decoded.
  Their ID fields aren't the WD1010's; dgesswein's `mfm` source (`~/others/mfm`) describes the
  format. Find out what DOS they hold first.
- **Other formats:** Reed's HDV version 2, and DREM's `.cfg` (Xenix and TRSDOS-II `.dsk`
  files are read without it). xfile's and trsfs's readers are references.

## Deleted files

`dir --deleted`, `extract --deleted`, `unkill`, and the disk web app handle TRSDOS-family floppies
and partitions (#63). Left:

- **More content checks:** ASM (EDTASM and M-ZAL), DOC (WordStar and Scripsit), SRC, and Model 4
  BASIC that doesn't start with FFh, whose token forms the BASIC check could read. False-failure
  rates on live files are in "What the content checks look at".
- **Model II TRSDOS** isn't scanned. (CP/M is under "More CP/M formats".)
- **Duplicate deleted entries:** many conflicts are two deleted entries with the same extents, or
  the same file's entry twice; entries that agree past byte 0 could be listed once.
- **MultiDOS primaries with bit 7 set.** Some MultiDOS disks set the extended-entry bit on every
  entry, which `decodeDirEntry()` resolves with the HIT byte, but a killed entry has none, so the
  scan skips them.

## MNFS

`Mnfs.ts`, `MnfsCheck.ts`, `MnfsWriter.ts`, and `MnfsCreate.ts` cover stages 1 to 5 of the package
(see "MNFS"), and trs80-tool and the disk web app use them. Left:

- **Repair** (stage 6, optional). The 26 `expectations/damaged/` files whose verdict is
  `repairable` (20) or `damaged` (6) have `repair` sections to test against. It would go in `disk
  repair`, which tells MNFS users it can't yet. RC5's `FSCK -R` truncates good files, so it's no
  model.
- **The check:** a problem only in the other copy of a mirrored pair shows as the pair's `mirror`
  and nothing more; it doesn't read files' data; it gives no advice on a `damaged` volume.
- **Duplicate sectors:** the package's writer writes every good copy; ours refuses such sectors.
- **Smaller gaps:** bootable volumes (needs MyDOS/80's own files, which aren't ours); changing the
  archive and executable bits; `import` keeping the source's directory tree; changing the label;
  the Commander's Attributes dialog (TRSDOS-only); JV3 images (the package only tried DMK).
- **The 42-cylinder leniency** in the package's GEOMETRY.md section 1: we require *N* to equal the
  image's size. Add it if such images turn up.
- **Hard disks:** the package defines no hard disk volumes.
- **The intent block's sequence number** goes up by 1, so two copies of a disk that are changed differently within
  the same 2 seconds still get identical intent blocks (issue #245). The package's author is considering a random
  step instead, but wants to check it against wraparound and recovery first. Wait for the revised package.
- **The draft.** We accept only revision 2. Watch #170 and new editions of the package, and update
  `testdata/mnfs/` with `tools/ImportMnfsPackage.ts`.

## Code cleanups

- **Rename `TrsdosVersion`**, which picks among the three on-disk layouts (2.3 family, Model III
  TRSDOS 1.x, TRSDOS 2.7DD/2.8), not versions: something like `TrsdosLayout` (not `DosFamily`), with
  members named after the layouts, `Trsdos.version` to match, and `trsdosVersionToString()`, which
  still says "Model I" and "Model III". The `Trsdos` class covers every family and may want a
  broader name too.
- **The report's field names** predate lumps: `dirTrack` holds the directory lump and
  `granulesPerTrack` granules per lump. Rename them (`dirLump`, `granulesPerLump`) with a one-time
  snapshot migration, or document them. Decide what `dirTrack` means for NEWDOS/80 first.
- **`hitNumberToDirEntry()`'s comment** describes TRSDOS 2.3's fixed system slots; 2.3B puts SYS0
  there, and the reservations differ by DOS (see the table in "The HIT").
- **`TODO`s in `Trsdos.ts`:** the disabled extent-cylinder check in `decodeExtents()` (now done by
  `evaluate()`; delete it); `decodeDirEntry()` repeats `isActive()`; `logicalToPhysical()`'s debug
  parameter; `getDirEntries()`'s commented-out logging and its silent drop of undecodable entries;
  `findFile()` decodes the whole directory per lookup.

## Regression suite housekeeping

- The five `newdos80/` disks with PDRIVE sidecars decode to exactly their settings with every
  file clean, so they're ready for facts.
- `migrate-geometry.mjs` has done its job and can be deleted.
- Naming rules from Ira's bytes that no suite disk exercises (see "What each FORMAT writes, from
  Ira's bare disks"): MultiDOS 1.0's Model I boot sector, the 1.0-1.4 and 4.01 stubs, MultiDOS DIR/SYS
  passwords, the TRSDOS 6.01.01 stub, DOSPLUS's fill byte by version, HIT byte 1 = 0xC4 with 0x21,
  TRSDOS 1.4's 0xFF at HIT 0xC0, GRL 1.5's master password, the 2.7 and 2.8 data-disk stub,
  UltraDOS 4.2's data-disk boot sector, DoubleDOS's FORMAT stub, RAPIDOS's Model III stub and 0x60,
  and DOSPLUS from 0x40 with `96 42`. Add disks when they turn up; ask in a new issue (#175 is
  closed).

## Verifying structural changes

Snapshots record what the decoder produced, not what's right, so judge a layout change by internal
consistency, using only `readSector()`: locate the directory from the boot byte, decode the entries
directly, and count hash hits, the strict GAT check, CMD/SYS/BAS files that decode cleanly with
`decodeTrs80File()`, no two files claiming one sector, and every extent's granules marked in the GAT
(skipping slots with unprintable names). For a mapping change, also re-read every snapshot file
from its recorded `extents` and compare SHA-256s. When the lump model replaced the old decoder, this
matched 2,294 of 2,300 files, the six others all on `dospls34.dmk`.

## Where things stand

December 14, 2026 (5.10.0): 1,907 of the suite's 1,940 disks decode, 52,903 of 53,266 files
clean, no fact failures. Of the 33 that don't, most are right not to: the seven Big Five HFEs and
other self-booting protected disks, Le Guepard's half-imaged two-sided disks, blank or fully erased
CP/M disks, Xenix, non-TRS-80 disks, and the Montezuma hard disk. `willus/ld1-531.dmk` is the
JV1-named-`.dmk` item above. `node regress.ts list` shows each disk's notes.

## Decided against

Revisit one when someone asks for it, or when its reason no longer holds.

- **Other DOSes' rule sets** (December 2026, #30, #58): nothing writes DOSPLUS II, G-DOS,
  H-DOS, Model II TRSDOS, or TRSDOS-II until someone asks. Every
  2.x-family DOS finds system files by slot, not name, and needs a system file's space in its first
  extent, with SYS0 at cylinder 0 sector 5.
- **Writing UCSD Pascal disks** (December 2026, #289): Ira's patch adds, imports, kills, and renames files, but it's
  about 1,000 lines for 13 known disks, and we don't know of anyone who needs to change one. If someone does, start
  from that patch, which isn't attached to the issue (Ira sent it separately). The rules are in "How the p-System
  changes a disk" in `FLOPPY_FORMATS.md`.
- **MultiDOS `attrib` passwords and dates** (November 2026): refused until we can tell which
  release wrote each entry, since a later release's entry keeps them in each other's bytes.
- **MultiDOS extended entries and AUTO** (November 2026): refused until a disk or the manual shows
  what MultiDOS writes.
- **Trim and repair have no override** for disks with protection signs (November 2026, #47): a sign
  may be the protection itself. If needed, it gets its own option, not `--force`.
- **The re-read on cylinder 40 of `TRSDOS v6.02.01-AR ... [Original][Set 5]`** (IDs say 42) isn't
  one, despite Ira's list: its data matches no neighbor and its 0x6C filler is DOSPLUS's (#47).
- **DOSes with no size source keep their tails** (November 2026), the safe side.
- **No sector recovery for imaging artifacts.** Ira's rule is to leave the image alone; reimaging is
  the fix.
- **`convert` makes floppy images only from floppy images.** Putting files on a new disk is the
  `disk` command's job.
