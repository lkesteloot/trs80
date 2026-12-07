## Porting old code

### Source assemblers

<!-- TODO: A table per source assembler (EDTASM and EDTASM+, zmac, Microsoft M80/MACRO-80, zasm, others if worth it) of their directives and syntax: works as is, needs this change, or isn't supported. The zmac table must cover everything in zmac's manual (https://48k.ca/zmac.html). Known to be missing here, to check and extend: `rept`, `irp`, `irpc`, `exitm`, `local`, `ifdef`/`ifndef`, `ifeq`/`ifne`/`iflt`/`ifgt`, `phase`/`dephase`, `incbin`, `import`, `assert`, `comment X`, `set` and `aset` as `defl` aliases, `op=` and `++`/`--` on symbols, `min`/`max`, register aliases through `equ`, `def3`/`defd`, `dc` strings, two-character constants, mnemonics as values (`dw ldir`), `label::`, `rst 1` through `rst 7`, the `t()`/`tilo()`/`tihi()`/`ocf()` timing functions, and MRAS's dot operators (`.and.`). -->

### Porting checklist

<!-- TODO: A checklist for porting a listing: line numbers, column rules, `DEFM` quirks, `END` entry points, and so on. -->

### Check the bytes

<!-- TODO: After porting, compare the bytes with the original program's (Export > Raw Binary, then a byte comparison), since a program that assembles can still assemble differently. -->
