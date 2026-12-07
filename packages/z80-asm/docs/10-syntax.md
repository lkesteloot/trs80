## Source lines

### Line structure

<!-- TODO: Label, mnemonic, operands, comment. Which column a label must start in, when the colon is optional, and which mnemonics are allowed as labels. Check Asm.ts line parsing. Tested examples for each form. -->

### Comments

<!-- TODO: The `;` comment and any other comment forms AsmTokenizer.ts accepts. -->

### Case sensitivity

<!-- TODO: Whether mnemonics, registers, symbols, and directives are case-sensitive. One example per kind. -->

### Symbols

<!-- TODO: Allowed characters (including `.` and others), maximum length (or "no limit"), reserved names. Names that look like numbers (`CH`, `ABH`, `$FCB`, `0FFH`): which way each is read, with examples. The tokenizer once read `CHKX` as the hex number `CH`; there is a test for it. -->

### Alternate registers

<!-- TODO: The `'` in `af'`, and whether a trailing `'` works elsewhere (zmac ignores it on any identifier, so `ld a,(hl')` assembles; check ours). -->

### Line length, tabs, and blank lines

<!-- TODO: Line length limit (or "no limit"), how tabs count, blank lines. -->

### Where syntaxes collide

<!-- TODO: The assembler takes the union of several syntaxes and some conflict. Explain each conflict and which reading wins: `$` as hex prefix versus current address, `%` as modulo versus binary prefix (binary is off, SUPPORT_PERCENT_BINARY), `'` in `af'` versus character constants, number-like names, and anything else you find. There are no modes, so the rules must be clear. -->
