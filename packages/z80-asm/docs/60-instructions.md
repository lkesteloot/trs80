## Instructions

### Operand syntax

<!-- TODO: The operand variants accepted: the zmac list (link to https://48k.ca/zmac.html#zsyn), which are and aren't supported (`RST` forms), `add a,b` versus `add b`, `jp (hl)`, `ex af,af'`, index offsets (`(ix+5)`, `(ix-5)`, `(ix)`), and so on. -->

### Undocumented instructions

<!-- TODO: The `ixh`/`ixl`/`iyh`/`iyl` forms, `sll`/`sl1`, `in f,(c)` and `in (c)`, `out (c),0`, the DDCB/FDCB forms with a register target, and the ED mirrors (z80-inst adds NEG, RETN, and IM mirrors; say which the assembler emits). Tested examples for each family. -->

### Accepted spellings

<!-- TODO: Short intro: these spellings assemble to the same bytes as the Zilog form. Then add by hand the spellings the table can't show because they aren't in z80-inst, such as `(ix)` for `(ix+0)` (which works) and zmac's `rst 1` for `rst 8` (which doesn't). -->

<!-- generated: accepted-spellings -->

### Assembler shorthands

<!-- TODO: Short intro: these have no single Z80 instruction and assemble to several. The "Same as" column uses 0 for any operand. -->

<!-- generated: shorthands -->

### Instruction table

<!-- TODO: Short intro: columns, and how to read T-states ("with/without" a taken branch) and the flags string. -->

<!-- generated: instructions -->
