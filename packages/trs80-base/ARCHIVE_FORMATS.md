# Archive files

Files that hold other files, usually compressed. Each format that we read is described at the top of
the file that decodes it: `ArcArchive.ts`, `AchArchive.ts`, `LbrArchive.ts`, `LzhArchive.ts`, and
`CpmCompressedFile.ts`.

## Formats that we don't read

Programs for the TRS-80 handle these, but we have no file in any of them, so there's nothing to test
a decoder with. If one turns up, this is how to recognize it.

| Format | How to recognize it | TRS-80 programs |
|---|---|---|
| ZOO | `ZOO ` and a version as text, and DCh A7h C4h FDh at 14h | DEZOO (VanHouten) |
| StuffIt | `SIT!`, and `rLau` at 0Ah | UNSIT4 (Uechi, Huelsmann) |
| PackIt | `PMag` or `PMa4` | UNPIT4 (Huelsmann) |
| Unix pack | 1Fh 1Eh | PACK and UNPACK (Andrew) |
| OS-9 AR | `.AR` extension; header unknown | DEAR (VanHouten) |
| TI-99/4A ARK | header unknown | UNARK (Phillips) |
| LUX | `.LUX` extension | LUNIX (Kodde) |
| DIRECT | a `.DIR` file and a `.DAT` file | DIRECT (Andrew) |

- **StuffIt and PackIt** files can have a 128-byte MacBinary header in front.
- **Unix pack** is 1Fh 1Eh, the original size (4 bytes, big endian), the number of levels, the number
  of codes at each level, and the bytes in order of the size of their codes. This and PackIt's layout
  come from C source that Ira has.
- **LUX** has a 64-byte header, 64-byte directory records, and files in 128-byte blocks that aren't
  compressed, according to LUNIX's own remarks.
- **PMA** (PMarc, from CP/M) is the exception, with one known file: `MEFILES.PMA` on an FTL Modula-2
  disk of Ira's, which uses the `-pm2-` method. One file wasn't worth a decoder.

## Methods that we don't read

We list these files, but can't extract them. We have plenty of each to test with. What's missing is a
source that we can use.

- **Crushed** (method 10 in an ARC archive, from PAK): 43 of the files in issue #305's archives. The
  only source that we know of is The Unarchiver's, which is LGPL. deark (MIT) recognizes these but
  doesn't decode them either, and says that ARC itself used 10 for something else, "trimmed".
- **Crunched** (`.?Z?`, from CP/M): issue #296.

## Sources

- The table and the layouts are from GitHub issue #309, by Ira Goldklang, who searched their TRS-80
  software for programs that handle archives. We haven't checked them against the programs.
- **No samples on our disks either** (January 2027): none of the 59,947 files on the floppy
  regression suite's disks has any of the marks above, or is a PMA archive. One has the
  extension of an AR file, but it's a 10-byte data file.
