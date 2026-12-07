## Output and errors

### Exporting

<!-- TODO: What the IDE does with the result: Export as `.cmd`, `.cas`, `.bin`, `.hex`, and `.wav`, and how the entry point and load address are chosen for each (read packages/trs80-ide/src and the writers it calls). One line per format, then specifics. `trs80-tool asm`'s options, briefly, linking to the tool's page. -->

### Format details

<!-- TODO: For each export format, what a TRS-80 user needs: for `.cas`, the file name written into the tape header (and how it is shortened) and whether a SYSTEM tape needs an entry address; for `.cmd`, where the entry address comes from and what happens without `end`. -->

### Timing

<!-- TODO: What View > Show Timing displays, how it handles instructions whose time depends on a branch, and whether it accounts for the Model 4's extra wait states at 4 MHz. Check the IDE and emulator code; don't guess. -->

### Error messages

<!-- TODO: Every message the assembler can produce (grep Asm.ts and AsmTokenizer.ts), grouped, each with its cause and fix. Report misleading ones (for example `ld a,%1010` says "no variant found for ld" when the real problem is the number). -->
