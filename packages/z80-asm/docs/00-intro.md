## Introduction

This is the reference manual for the Z80 assembler built into the TRS-80 IDE.
The same assembler runs in the command-line `trs80-tool asm` command, so
everything here applies to both.

The assembler aims to accept the union of the syntaxes that past Z80
assemblers used. For example, it accepts both `org` and `.org`, and a label
with or without a colon. That makes it easier to port old code, but it also
means that some syntaxes conflict, and this manual says which reading wins in
each case.

### How to read this manual

Every code example here is assembled by an automated test, so the examples
are known to work. Where an example shows the bytes that a line produces, the
comment on that line ends with `=>` and the bytes in hex. A line that is
expected to fail has `=> error` in its comment.

```asm
    ld a,5          ; Load a number into A => 3E 05
    nop             ; => 00
    ld a,           ; A missing operand => error
```

The tables of directives and instructions are generated from the assembler's
own data, so they can't go out of date.

### Contents

<!-- toc -->

### Number formats

Numbers in decimal need no marking. For other bases, the assembler accepts
C-style prefixes, assembler-style prefixes, and assembler-style suffixes.

Binary has the C-style prefix `0b` and the suffix `b`:

```asm
    ld a,0b10001010 ; => 3E 8A
    ld a,10001010b  ; => 3E 8A
```

Octal has the prefix `0o` and the suffix `o`:

```asm
    ld a,0o17       ; => 3E 0F
    ld a,17o        ; => 3E 0F
```

Hexadecimal has the C-style prefix `0x`, the assembler-style prefix `$`, and
the suffix `h`:

```asm
    ld hl,0x3C00    ; => 21 00 3C
    ld hl,$3C00     ; => 21 00 3C
    ld hl,3C00h     ; => 21 00 3C
```

Decimal numbers can have a `d` suffix:

```asm
    ld a,100        ; => 3E 64
    ld a,100d       ; => 3E 64
```

The `%` prefix for binary, as in `%10001010`, is not supported:

```asm
    ld a,%10001010  ; => error
```

### Instruction variants

The assembler handles the mnemonic variants
[described in the zmac docs](https://48k.ca/zmac.html#zsyn), except for the
`RST` ones. See the chapter on instructions for details.
