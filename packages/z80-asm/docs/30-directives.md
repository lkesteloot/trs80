## Directives

The table below lists every directive. Each links to its section, which starts
with the forms it accepts.

<!-- generated: directive-summary -->

A directive is a pseudo-instruction: it tells the assembler what to do rather
than becoming a Z80 instruction. Directive names are case-insensitive, and
most can be written with or without a leading dot (the aliases are listed in
each section). The directives that start with `#` can be indented or start in
the first column.

In the synopses, square brackets mark an optional part, and `...` means that
the previous operand can repeat, separated by commas.

### Symbol definitions

<!-- The data behind this table is probed with the examples below. -->

```asm-untested
label equ expression
label defl expression
label = expression
```

`equ`, `defl`, and `=` are three spellings of one directive. They give the
label on the line the value of the expression, instead of the current address.
The label is required, and the directive is described in more detail under
[`EQU`](#equ).

You may be used to assemblers where `equ` defines a constant that can be
defined only once, and `defl` (or `set`) defines a variable that can change.
This assembler doesn't make that distinction. The table shows how the three
behave, and they behave identically.

| Directive | Used before its definition | Redefined, same value | Redefined, different value |
|-----------|----------------------------|-----------------------|----------------------------|
| `equ`     | Yes                        | Yes                   | Yes, no error              |
| `defl`    | Yes                        | Yes                   | Yes, no error              |
| `=`       | Yes                        | Yes                   | Yes, no error              |

Each row of the table is backed by examples. First, using the symbol before its
definition:

```asm
    ld a,k1             ; => 3E 05
k1  equ 5
    ld a,k2             ; => 3E 05
k2  defl 5
    ld a,k3             ; => 3E 05
k3  = 5
```

A redefinition to the same value is fine:

```asm
k1  equ 5               ; => nothing
k1  equ 5               ; => nothing
k2  defl 5              ; => nothing
k2  defl 5              ; => nothing
k3  = 5                 ; => nothing
k3  = 5                 ; => nothing
    ld a,k1             ; => 3E 05
    ld a,k2             ; => 3E 05
    ld a,k3             ; => 3E 05
```

A redefinition to a different value is also fine, and each use sees the most
recent definition above it:

```asm
k1  equ 5               ; => nothing
    ld a,k1             ; => 3E 05
k1  equ 6               ; => nothing
    ld a,k1             ; => 3E 06
k2  defl 5              ; => nothing
    ld a,k2             ; => 3E 05
k2  defl 6              ; => nothing
    ld a,k2             ; => 3E 06
k3  = 5                 ; => nothing
    ld a,k3             ; => 3E 05
k3  = 6                 ; => nothing
    ld a,k3             ; => 3E 06
```

The three directives can be mixed on one symbol:

```asm
k   equ 1               ; => nothing
k   defl 2              ; => nothing
k   = 3                 ; => nothing
    ld a,k              ; => 3E 03
```

A redefinition may refer to the symbol's previous value:

```asm
n   = 1
n   = n+1
    ld a,n              ; => 3E 02
```

The exception to all of this is a use that comes before a definition when the
symbol later changes value. The assembler can't know which value the early use
should see, so it reports an error on the early use:

```asm
    ld a,k1             ; => error: not yet defined here
k1  equ 5
k1  equ 6
    ld a,k2             ; => error: not yet defined here
k2  defl 5
k2  defl 6
    ld a,k3             ; => error: not yet defined here
k3  = 5
k3  = 6
```

An early use is fine again if the value never changes, as shown at the top of
this section. The error is the same for all three directives, and it also
applies to a symbol that is defined by a label and then again by `equ`, as
shown under [`EQU`](#equ).

Because the assembler doesn't distinguish them, a program that depends on `equ`
being a constant is not checked for that. A second `equ` on the same symbol is
not reported.

The `set` spelling, which other assemblers use as a synonym for `defl`, is not
supported here, because `set` is a Z80 instruction:

```asm
k   set 5               ; => error
```

### .TITLE

```asm-untested
.title "string"
```

Sets the title of the program. The operand is a string, in double or single
quotes. The assembler reads and discards the title, so it has no effect on
the output.

```asm
    .title "My program"     ; => nothing
    .title 'Another one'    ; => nothing
    nop                     ; => 00
```

The operand must be a string:

```asm
    .title Unquoted         ; => error
```

The directive is spelled only with the leading dot.

### ERROR

```asm-untested
error text
```

Forces an assembly error on this line. The message is the rest of the line,
taken literally: it isn't parsed as a string or an expression, and a trailing
comment is part of the message. Use it with a conditional, to stop an assembly
that is configured wrongly.

```asm
    error Out of room       ; => error: Out of room
```

The directive does nothing if the line is in a skipped conditional block:

```asm
debug equ 0
    if debug
    error Debug is on       ; => nothing
    endif
    if debug = 0
    error Debug is off      ; => error: Debug is off
    endif
```

An `error` with no text after it still marks the line as an error, but the
message is empty, so some tools show nothing:

```asm
    error               ; => error
```

### DEFB

```asm-untested
defb value[, value ...]
defb "text"[, value ...]
```

Defines bytes. Each operand is either an expression, which becomes one byte,
or a string, which becomes one byte per character. You can mix them on one
line, separated by commas.

The directive has many spellings, all of which behave the same except where
noted below: `defb`, `db`, `.db`, `.byte`, `defm`, `dm`, `.dm`, `.text`,
`.ascii`, and `.asciz`.

```asm
    defb 1,2,3          ; => 01 02 03
    db 1                ; => 01
    .db 2               ; => 02
    .byte 3             ; => 03
```

An expression is truncated to its low eight bits, without an error. A
negative number wraps around:

```asm
    db 255              ; => FF
    db 256              ; => 00
    db 300              ; => 2C
    db -1               ; => FF
    db 1+2              ; => 03
```

Operands can refer to symbols defined later:

```asm
    db later, later+1   ; => 05 06
later equ 5
```

A string is in double or single quotes. Either quote character can appear
inside a string of the other kind, and a doubled quote character inside a
string stands for one of them. There are no backslash escapes, so `\n` is two
characters:

```asm
    db "abc"            ; => 61 62 63
    db 'abc'            ; => 61 62 63
    db "say 'hi'"       ; => 73 61 79 20 27 68 69 27
    db 'say "hi"'       ; => 73 61 79 20 22 68 69 22
    db "say ""hi"""     ; => 73 61 79 20 22 68 69 22
    db 'it''s'          ; => 69 74 27 73
    db "\n"             ; => 5C 6E
```

An empty string produces no bytes:

```asm
    db ""               ; => nothing
```

Strings and numbers mix freely, in any order:

```asm
    db "ab",0,'c',13    ; => 61 62 00 63 0D
    db 13,10,"Hello"    ; => 0D 0A 48 65 6C 6C 6F
```

A string of exactly one character is treated as a character constant, so it
can be part of an expression. A longer string can't be:

```asm
    db "a"+1            ; => 62
    db 'a'+1            ; => 62
    db "ab"+1           ; => error
```

Characters are stored as their character codes, taken to be the low eight bits.
A character above 255 is silently truncated, not rejected:

```asm
    db "é"              ; => E9
    db "€"              ; => AC
```

A string that is missing its end quote is an error, and so is a trailing
comma or a missing operand:

```asm
    db "abc             ; => error
    db 1,               ; => error
    db                  ; => error
```

#### Predefined strings

In `defb` and its aliases (and nowhere else), four names stand for strings:
`__date__` is the assembly date as `YYYY-MM-DD`, `__time__` is the time as
`HH:MM:SS`, `__file__` is the pathname of the current source file, and
`__line__` is the line number of the line, written as decimal digits. The line
number counts from 0, so the first line of a file is `0`.

```asm
    db __file__         ; => 65 78 61 6D 70 6C 65 2E 61 73 6D
    db __line__         ; => 31
    db __line__,0       ; => 32 00
```

The first example is the file name `example.asm`, which is the name this
manual's examples are assembled under. The date and time are not shown, since
they change.

#### Terminating zero with `.asciz`

`.asciz` is `defb` followed by a zero byte, once, after all of its operands.
It's a C-style string:

```asm
    .asciz "hi"         ; => 68 69 00
    .asciz "a","b"      ; => 61 62 00
    .asciz 1,2          ; => 01 02 00
```

It still needs at least one operand:

```asm
    .asciz              ; => error
```

#### `.text`, `.ascii`, `defm`, and `dm`

`.text`, `.ascii`, `defm`, `dm`, and `.dm` are spelled as if for text, but
they behave exactly like `defb`. They don't set the high bit on the last
character (as some assemblers' `defm` does), they don't add a terminator, and
they accept numbers as well as strings.

```asm
    defm "hi"           ; => 68 69
    dm "hi"             ; => 68 69
    .dm "hi"            ; => 68 69
    .text "hi"          ; => 68 69
    .ascii "hi"         ; => 68 69
    defm "hi",13        ; => 68 69 0D
```

If you're porting code that relied on a terminator or a high bit, add them
yourself. See [Porting old code](#porting-old-code).

### DEFW

```asm-untested
defw value[, value ...]
```

Defines 16-bit words, each stored low byte first. The spellings are `defw`,
`dw`, `.dw`, and `.word`.

```asm
    defw 1234h          ; => 34 12
    dw 1,2              ; => 01 00 02 00
    .dw 3               ; => 03 00
    .word 4             ; => 04 00
```

A value is truncated to 16 bits, without an error, and a negative number is
stored in two's complement:

```asm
    defw 70000          ; => 70 11
    defw -1             ; => FF FF
```

Operands can be labels, including ones defined later, which makes the
directive good for address tables:

```asm
table:
    dw first, second    ; => 04 00 05 00
first:
    nop
second:
    nop
```

A single-character string is its character code, in a word. A longer string
isn't allowed, and there are no strings with more than one character in
`defw`:

```asm
    dw "a"              ; => 61 00
    dw "ab"             ; => error
```

At least one operand is required:

```asm
    dw                  ; => error
```

### .LONG

```asm-untested
.long value[, value ...]
```

Defines 32-bit values, each stored low byte first. There's only the one
spelling.

```asm
    .long 1                 ; => 01 00 00 00
    .long 12345678h         ; => 78 56 34 12
    .long 1,2               ; => 01 00 00 00 02 00 00 00
    .long -1                ; => FF FF FF FF
```

A string isn't accepted, even a short one other than a single character:

```asm
    .long "abcd"            ; => error
```

### EQU

```asm-untested
label equ expression
label .equ expression
label defl expression
label = expression
```

Gives `label` the value of `expression`. The directive produces no bytes. The
spellings are `equ`, `.equ`, `defl`, and `=`. The label is required, and
without one the line is an error:

```asm
five equ 5              ; => nothing
    equ 5               ; => error: must have label
```

The label may end in a colon, with no difference:

```asm
five: equ 5             ; => nothing
    ld a,five           ; => 3E 05
```

The `=` form can be written with or without spaces around it:

```asm
val = 7
    ld a,val            ; => 3E 07
```

The expression can use `$`, the current address:

```asm
    org 100h
here equ $+1            ; => nothing
    ld hl,here          ; => 21 01 01
```

A symbol can be defined in terms of a later one:

```asm
first  equ second+1     ; => nothing
second equ 3            ; => nothing
    ld a,first          ; => 3E 04
```

An address label can be redefined with `equ`, with no error as long as it's not
used before its definition:

```asm
there: nop              ; => 00
there equ 4             ; => nothing
    ld a,there          ; => 3E 04
```

The table in [Symbol definitions](#symbol-definitions) has the rules about
redefinition. `set` is not an alias for this directive.

### ORG

```asm-untested
org address
```

Sets the address of the next byte. The spellings are `org`, `.org`, and
`.loc`. The directive doesn't produce any bytes, and the address can go
forward or backward.

```asm
    org 100h
first: nop              ; => 00
    .org 200h
second: jp second       ; => C3 00 02
    .loc 300h
third: jp third         ; => C3 00 03
```

The address can be any expression. In an expression `$` is the address of the
current instruction, so `org $+n` skips `n` bytes without filling them, and
`org $` does nothing:

```asm
    org 100h
    jr $                ; => 18 FE
    org $+2
    jr $                ; => 18 FE
    org $
    jr $                ; => 18 FE
```

Going backward is allowed, and the assembler doesn't complain if the code
overlaps:

```asm
    org 100h
    jp $                ; => C3 00 01
    org 100h
    jp $                ; => C3 00 01
```

An address is required:

```asm
    org                 ; => error
```

The output chapter says how gaps and the origin appear in the final binary.
See [Format details](#format-details).

### ALIGN

```asm-untested
align boundary[, fill]
```

Advances the address to the next multiple of `boundary`. If the address is
already a multiple, nothing happens. The spellings are `align` and `.align`.

Without a fill value, the skipped bytes aren't written: the address just moves
(like `org`). With a fill value, each skipped byte is written with it, and
the fill is truncated to eight bits.

```asm
    org 100h
    nop                 ; => 00
    align 4             ; => nothing
a1: nop                 ; => 00
    align 4,0ffh        ; => FF FF FF
    align 4,0ffh        ; => nothing
    align 1,0ffh        ; => nothing
```

A line that's already aligned produces no bytes, filled or not.

The two forms leave the program counter in the same place, but only the second
one writes bytes. With org 101h, the next boundary is 110h, 15 bytes away:

```asm
    org 101h
    align 16            ; => nothing
    org 101h
    align 16,0          ; => 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00
```

The boundary doesn't have to be a power of two:

```asm
    org 7
    align 3,0aah        ; => AA AA
```

A boundary of zero or less is an error:

```asm
    align 0             ; => error: alignment value expected
    align -1            ; => error: alignment value expected
```

### DEFS

```asm-untested
defs count[, value]
```

Reserves `count` bytes. The spellings are `defs`, `ds`, `.ds`, `.block`,
`.blkb`, `data`, and `dc`.

With a value, each byte is written with that value, truncated to eight bits.
Without one, no bytes are written, and the address advances by `count`:

```asm
    defs 3,7            ; => 07 07 07
    ds 2,1              ; => 01 01
    .ds 1,2             ; => 02
    .block 1,3          ; => 03
    .blkb 2,4           ; => 04 04
    data 1,5            ; => 05
    defs 3              ; => nothing
    defs 0              ; => nothing
    defs 0,9            ; => nothing
```

The value is truncated:

```asm
    defs 2,300          ; => 2C 2C
    defs 1,-1           ; => FF
    defs 1,'a'          ; => 61
```

The count can refer to a symbol defined later:

```asm
    defs room,1         ; => 01 01 01
room equ 3
```

A count that's negative is an error, as is a missing count or value:

```asm
    defs -1             ; => error: length cannot be negative
    defs                ; => error
    defs 2,             ; => error
```

The difference between writing the fill and not writing it matters when the
bytes are later written out as a binary. See [Format details](#format-details). In the next
example, the first array starts at 0x100, so the second is at 0x110 either
way, but only the filled one has bytes in the output:

```asm
    org 100h
buf1: defs 16
buf2: defs 16,0
after:
    dw after            ; => 20 01
```

#### `dc` isn't a string directive

`dc` here is another spelling of `defs`. It reserves `count` bytes of the fill
value, so `dc 3,5` gives `05 05 05`. In some other assemblers (zmac, for
example), `dc "abc"` defines the string with the high bit of its last
character set. That form isn't supported:

```asm
    dc 3,5              ; => 05 05 05
    dc "abc"            ; => error
```

See [Porting old code](#porting-old-code) for how to convert it.

### MACRO

```asm-untested
name macro [parameter[, parameter ...]]
    macro name [parameter[, parameter ...]]
    ...
    endm
```

Starts a macro definition, which continues to the matching `endm`. The spelling
`.macro` is also accepted. The macro's name is the label on the line, or, with
no label, the first operand. Calling the macro by name expands its body.

```asm
    macro twice value
    db value            ; => nothing
    endm
```

The `macro` section of the chapter [Conditionals and macros](#macros) has
parameters, tags, labels, and everything else.

### ENDM

```asm-untested
endm
```

Ends a macro definition. The spelling `.endm` is also accepted. An `endm` with
no `macro` is an error:

```asm
    endm                ; => error: endm outside of macro definition
```

See [Macros](#macros) for the details.

### IF

```asm-untested
if expression
cond expression
```

Assembles the lines up to the next `else` or `endif` only if the expression is
non-zero. The spelling `cond` is the same directive.

```asm
debug equ 1
    if debug
    ld a,1              ; => 3E 01
    endif
    cond 0
    ld a,2              ; => nothing
    endc
```

See [Conditionals](#conditionals) for nesting, forward references, and what
happens to lines in the skipped part.

### ELSE

```asm-untested
else
```

Switches between the two halves of an `if`. An `else` without an `if` is an
error:

```asm
    if 0
    ld a,1              ; => nothing
    else
    ld a,2              ; => 3E 02
    endif
    else                ; => error: else without if
```

See [Conditionals](#conditionals).

### ENDIF

```asm-untested
endif
endc
```

Ends an `if`. `endc` is the same directive. An `endif` without an `if` is an
error:

```asm
    endif               ; => error: endif without if
```

See [Conditionals](#conditionals).

### END

```asm-untested
end [entry]
```

Stops the assembly. All the lines after it, even ones that wouldn't assemble,
are ignored. The optional operand is an expression (usually a label) that gives
the program's entry address, which is where the IDE and `trs80-tool` start
running it.

```asm
    org 100h
    nop                 ; => 00
start:
    nop                 ; => 00
    end start
    this is ignored (
    nop                 ; => nothing
```

Without an operand, the assembler uses the address of the first line that
produces any bytes as the entry address. A program that doesn't care where it
starts doesn't need `end` at all:

```asm
    org 100h
    nop                 ; => 00
    end
    nop                 ; => nothing
```

The operand can be a number as well as a label. Because the lines after `end`
aren't read, a label that's defined after it is unknown, and the `end` is an
error:

```asm
    end 1234h           ; => nothing
```

```asm
    end later           ; => error: unknown identifier
later:
```

A bad operand is also an error:

```asm
    end 1+              ; => error
```

Only the first `end` counts, since the lines after it, including a second
`end`, are ignored:

```asm
    end 1
    end 2               ; => nothing
```

### #TARGET

```asm-untested
#target bin
#target rom
```

Borrowed from the zasm assembler, where it chooses the type of output file.
Here the directive is accepted and checked, but it has no effect on the
assembly or the output: the assembler records the choice and nothing reads it
afterward. The name is `bin` or `rom`, in any case, written as a bare word.

```asm
#target bin             ; => nothing
#target rom             ; => nothing
    #target BIN         ; => nothing
    nop                 ; => 00
```

The error cases:

```asm
    #target             ; => error: must specify target
    #target foo         ; => error: unknown target foo
    #target "bin"       ; => error: must specify target
```

Other zasm targets, such as `z80`, `sna`, or `tap`, aren't accepted.

```asm
    #target z80         ; => error: unknown target z80
```

### #CODE

```asm-untested
#code name[, start[, length]]
#code name, *[, length]
```

Borrowed from zasm, where it starts a named segment of the program. Here, only
the start address has an effect. The assembler doesn't keep segments apart:
everything goes into the one program in the order that it appears.

The `name` is required. With no start address, or with `*`, the address
stays where it is. With a start address (an expression), the directive acts
like `org`. The length, if given, is evaluated and then ignored, as is the
name.

```asm
#code CODE,100h         ; => nothing
    jp $                ; => C3 00 01
#code DATA,*            ; => nothing
    jp $                ; => C3 03 01
#code OTHER,200h,10h    ; => nothing
    jp $                ; => C3 00 02
#code MORE              ; => nothing
    jp $                ; => C3 03 02
```

A segment name is required, and a trailing comma is an error:

```asm
#code                   ; => error: segment name expected
#code X,                ; => error
```

Because the length isn't enforced, code that is longer than the length given
still assembles:

```asm
#code TINY,100h,1       ; => nothing
    ld hl,0             ; => 21 00 00
    ld de,0             ; => 11 00 00
```

Other zasm segment features, like `#data`, `#end`, and `#code` flags, aren't
supported.

```asm
    #data DATA,0,10     ; => error: unknown directive #data
```

### #INCLUDE

```asm-untested
#include "filename"
#include library "directory"
```

Assembles the lines of another file at this point, as if they were pasted
here. The `library` form includes the files of a directory that define symbols
the program uses but hasn't defined.

```asm file=constants.asm
fiver equ 5
```

```asm
#include "constants.asm"
    ld a,fiver          ; => 3E 05
```

The path is relative to the file that has the `#include`. A missing file is an
error:

```asm
#include "nowhere.asm"  ; => error: cannot read file
```

See [Including files](#including-files) for libraries, nesting, and paths.

### #LOCAL

```asm-untested
#local
```

Starts a local scope. Symbols defined in it are visible only until the
matching `#endlocal`, so the names can be reused elsewhere.

```asm
#local
temp equ 4              ; => nothing
    ld a,temp           ; => 3E 04
#endlocal
```

See [Local scopes](#local-scopes).

### #ENDLOCAL

```asm-untested
#endlocal
```

Ends the innermost `#local` scope. Without one, it is an error:

```asm
#endlocal               ; => error: #endlocal without #local
```

See [Local scopes](#local-scopes).

### #INSERT

```asm-untested
#insert "filename"
#insert
text lines
#endinsert
```

Puts the bytes of a file directly into the output, without assembling them. The
path is relative to the file that has the `#insert`.

```asm file=data.bin
ABC
```

```asm
#insert "data.bin"      ; => 41 42 43
```

A missing file is an error:

```asm
#insert "missing.bin"   ; => error: not found
```

With no filename, the lines that follow are inserted as text, one line at a
time with a newline (0x0A) after each, until a line that starts with
`#endinsert`. The lines aren't assembled. Here the `db` after it
gives the size of the text, 3 + 1 + 2 + 1:

```asm
start:
#insert
abc
de
#endinsert
    db $-start          ; => 07
```

See [Inserting binary files](#inserting-binary-files).

### #ENDINSERT

```asm-untested
#endinsert
```

Ends the filename-less form of `#insert`. This directive has no entry in the
assembler's list of directives (which the IDE uses for auto-complete), so it
isn't in the table at the top of this chapter. It must start in the first
column: an indented `#endinsert` is taken as more text to insert, and the
insert section then never ends, which is an error at the end of the file. A
`#endinsert` with no `#insert` is also an error:

```asm
#endinsert              ; => error: #endinsert without #insert
```
