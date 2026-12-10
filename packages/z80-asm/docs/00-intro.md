## Introduction

This is the reference manual for the command-line [`trs80-tool
asm`](https://www.my-trs-80.com/tool/#asm) Z80 assembler and the one
built into the [TRS-80 IDE](https://www.my-trs-80.com/ide/).

The assembler aims to accept the union of the syntaxes of past Z80
assemblers. For example, it accepts both `org` and `.org`, and a label
with or without a colon. That makes it easier to port old code, but it also
means that some syntaxes conflict, and this manual says which reading wins in
each case. Most of the [zmac syntax variants](#the-zmac-syntax-variants) are
accepted, and [Porting old code](#porting-old-code) lists what to change when
you move source from another assembler.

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
