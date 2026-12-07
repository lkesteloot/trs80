## Directives

The table below lists every directive. Each links to its section, which starts
with the forms it accepts.

<!-- generated: directive-summary -->

A directive is a pseudo-instruction: it tells the assembler what to do rather
than becoming a Z80 instruction. Directive names are case-insensitive. Each
section lists a directive's spellings, and any of them can also be written
with a leading dot, as in zmac, so `.defb` is `defb` and `.if` is `if`. A few,
such as `.long` and `.asciz`, are spelled only with the dot. The directives
that start with `#` can be indented or start in the first column.

```asm
    .defb 1             ; => 01
    .defw 1             ; => 01 00
    .if 1
    .defm "a"           ; => 61
    .endif
```

In the synopses, square brackets mark an optional part, and `...` means that
the previous operand can repeat, separated by commas.

### TITLE

```asm-untested
title [text]
subttl [text]
```

Sets the title (or, for `subttl`, the subtitle) of each page of a printed
listing. This assembler does nothing with it, since its listing has no pages:
the directive is accepted because zmac and M80 programs have it. The text is
the rest of the line, read as it is, so it can be in double or single quotes
or have no quotes at all, and it can be empty. Both can also be written with a
leading dot.

```asm
    title "My program"      ; => nothing
    .title 'Another one'    ; => nothing
    title Unquoted text     ; => nothing
    subttl "Part two"       ; => nothing
    title                   ; => nothing
    nop                     ; => 00
```

### ERROR

```asm-untested
error text
```

Forces an assembly error on this line. The message is the rest of the line,
taken literally: it isn't parsed as a string or an expression, and a trailing
comment is part of the message. Use it with a conditional, to stop an assembly
that is configured wrongly. When the only goal is to check that a condition is
true, [`assert`](#assert) is simpler.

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

An `error` with nothing after it, not even a comment, has the message `error
directive`:

<!-- Untested: the example can't have a comment, which is where the expected result goes. -->
```asm-untested
    error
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
noted below: `defb`, `db`, `.db`, `byte`, `.byte`, `defm`, `dm`, `.dm`,
`text`, `.text`, `ascii`, `.ascii`, and `.asciz`.

```asm
    defb 1,2,3          ; => 01 02 03
    db 1                ; => 01
    .db 2               ; => 02
    byte 3              ; => 03
    .byte 4             ; => 04
```

An expression has to fit in a byte, -128 to 255 (see
[Arithmetic](#arithmetic)). A string is written as described in [Characters and
strings](#characters-and-strings): there are no escape sequences, and a
one-character string is a number. Strings and numbers mix freely, in any
order:

```asm
    db 1+2              ; => 03
    db "abc"            ; => 61 62 63
    db "ab",0,'c',13    ; => 61 62 00 63 0D
    db 13,10,"Hello"    ; => 0D 0A 48 65 6C 6C 6F
```

A trailing comma or a missing operand is an error:

```asm
    db 1,               ; => error
    db                  ; => error
```

#### Predefined strings

In `defb` and its aliases (and nowhere else), three names stand for strings:
`__date__` is the assembly date as `YYYY-MM-DD`, `__time__` is the time as
`HH:MM:SS`, and `__file__` is the pathname of the current source file.
`__line__` is different: it's the line number as a value, counting from 1, so
in `db` it's one byte (see [Special symbols](#special-symbols)).

```asm
    db __file__         ; => 65 78 61 6D 70 6C 65 2E 61 73 6D
    db __line__         ; => 02
    db __line__,0       ; => 03 00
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

#### `text`, `ascii`, `defm`, and `dm`

`text`, `ascii`, `defm`, and `dm`, with or without a dot, are spelled as if for text, but
they behave exactly like `defb`. They don't set the high bit on the last
character (as some assemblers' `defm` does), they don't add a terminator, and
they accept numbers as well as strings.

```asm
    defm "hi"           ; => 68 69
    dm "hi"             ; => 68 69
    .dm "hi"            ; => 68 69
    text "hi"           ; => 68 69
    .text "hi"          ; => 68 69
    ascii "hi"          ; => 68 69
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
`dw`, `.dw`, `word`, and `.word`.

```asm
    defw 1234h          ; => 34 12
    dw 1,2              ; => 01 00 02 00
    .dw 3               ; => 03 00
    word 4              ; => 04 00
    .word 5             ; => 05 00
```

A value is truncated to 16 bits, without an error (see
[Arithmetic](#arithmetic)).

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

A single-character string is its character code, in a word. A
two-character string is both codes, with the first in the low byte, so the
characters are stored in order (see [Characters and
strings](#characters-and-strings)). A longer string isn't allowed:

```asm
    dw "a"              ; => 61 00
    dw "ab"             ; => 61 62
    dw "abc"            ; => error
```

At least one operand is required:

```asm
    dw                  ; => error
```

### .LONG

```asm-untested
.long value[, value ...]
```

Defines 32-bit values, each stored low byte first. The spellings are `.long`,
and zmac's `defd` and `dword`.

```asm
    .long 1                 ; => 01 00 00 00
    defd 2                  ; => 02 00 00 00
    dword 3                 ; => 03 00 00 00
    .long 12345678h         ; => 78 56 34 12
    .long 1,2               ; => 01 00 00 00 02 00 00 00
    .long -1                ; => FF FF FF FF
```

A string isn't accepted, even a short one other than a single character:

```asm
    .long "abcd"            ; => error
```

### DEF3

```asm-untested
def3 value[, value ...]
```

Defines 24-bit values, each stored low byte first, as in zmac. The spellings
are `def3` and `d3`. A value has to fit in three bytes, -8388608 to 16777215.

```asm
    def3 123456h            ; => 56 34 12
    d3 1,2                  ; => 01 00 00 02 00 00
    def3 -1                 ; => FF FF FF
    def3 1000000h           ; => error: 16777216 doesn't fit in three bytes
```

### EQU

```asm-untested
label equ expression
label .equ expression
label defl expression
label aset expression
label set expression
label = expression
```

Gives `label` the value of `expression` instead of the current address. The
directive produces no bytes. The spellings are `equ`, `.equ`, `defl`, `aset`,
`set`, and `=`, and they differ only in whether the symbol can be redefined
(see [Redefining a symbol](#redefining-a-symbol)). The label is required, and without one the line
is an error:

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
index=8
    ld a,index          ; => 3E 08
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

#### Redefining a symbol

`equ` and `.equ` define a constant, which can be defined again only with the
same value. `defl`, `aset`, `set`, and `=` define a variable, which can be given
a new value.
A label is a constant too, whose value is its address.

| Directive | Used before its definition | Redefined, same value | Redefined, different value |
|-----------|----------------------------|-----------------------|----------------------------|
| `equ`     | Yes                        | Yes                   | No, an error               |
| `defl`, `aset`, `set` | Yes            | Yes                   | Yes                        |
| `=`       | Yes                        | Yes                   | Yes                        |
| A label   | Yes                        | Yes                   | No, an error               |

Each row of the table is backed by examples. First, using the symbol before its
definition:

```asm
    ld a,k1             ; => 3E 05
k1  equ 5
    ld a,k2             ; => 3E 05
k2  defl 5
    ld a,k3             ; => 3E 05
k3  = 5
    jp k4               ; => C3 09 00
k4: nop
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
k4:
k4: nop                 ; => 00
```

A variable can be redefined to a different value, and each use sees the most
recent definition above it. A constant or label can't:

```asm
k1  equ 5               ; => nothing
k1  equ 6               ; => error: k1 is already defined with a different value
k2  defl 5              ; => nothing
    ld a,k2             ; => 3E 05
k2  defl 6              ; => nothing
    ld a,k2             ; => 3E 06
k3  = 5                 ; => nothing
    ld a,k3             ; => 3E 05
k3  = 6                 ; => nothing
    ld a,k3             ; => 3E 06
k4: nop                 ; => 00
k4: nop                 ; => error: k4 is already defined with a different value
```

`defl` and `=` can be mixed on one variable, but a constant or label can't be
changed with them, and a variable can't be changed with `equ` or a label:

```asm
k   defl 1              ; => nothing
k   = 2                 ; => nothing
    ld a,k              ; => 3E 02
con equ 1               ; => nothing
con defl 2              ; => error: con is already defined with a different value
var defl 1              ; => nothing
var equ 2               ; => error: var is already defined with a different value
```

A redefinition may refer to the symbol's previous value:

```asm
n   = 1
n   = n+1
    ld a,n              ; => 3E 02
```

The exception to all of this is a use that comes before the first definition of
a variable that later changes value. The assembler can't know which value the
early use should see, so it reports an error on the early use:

```asm
    ld a,k2             ; => error: not yet defined here
k2  defl 5
k2  defl 6
    ld a,k3             ; => error: not yet defined here
k3  = 5
k3  = 6
```

An early use is fine again if the value never changes, as shown at the top of
this section.

The symbols that the IDE and `trs80-tool` define before assembling, the ROM
labels and the `__MODEL__` constants (see [Assembling with
trs80-tool](#assembling-with-trs80-tool)), aren't part of the program, so the
program can define its own symbol with one of their names.

A label in a macro body is defined again by every call. See [Labels in
macros](#labels-in-macros).

`set` is also the Z80 instruction that sets a bit, but the two are told apart
by their operands, as zmac does. The directive has a label and one expression.
The instruction always has a comma, between the bit number and the register,
and a label before it is an ordinary label:

```asm
k   set 5               ; => nothing
k   set k+1             ; => nothing
    ld a,k              ; => 3E 06
    set 3,a             ; => CB DF
here set 3,a            ; A label, then the instruction => CB DF
```

#### Assignment shorthand

As in zmac, a variable can be changed in place with an operator and `=`:

```asm-untested
label += expression
label++
label--
```

The operators are `+=`, `-=`, `*=`, `/=`, `%=`, `&=`, `|=`, `^=`, `&&=`, `||=`,
`<<=`, and `>>=`. `label op= expression` is the same as
`label defl label op (expression)`, with the expression in parentheses, so
`n *= 2+3` multiplies by 5. `label++` is `label += 1`, and `label--` is
`label -= 1`. The operator and its `=` must be written together, but there can be
spaces before the operator, and around the expression.

```asm
n   = 1
n   += 4                ; 1+4
    db n                ; => 05
n   *= 2+3              ; 5*(2+3)
    db n                ; => 19
n   <<= 1
    db n                ; => 32
n   ++
n++
    db n                ; => 34
n   --
    db n                ; => 33
n   %=7
    db n                ; => 02
```

Everything that goes for `defl` applies: the symbol becomes a variable, and it
is an error to change a constant (a symbol defined with `equ`, or a label), or to
use a symbol that has no earlier value. See [Redefining a
symbol](#redefining-a-symbol). A label is required:

```asm
n   equ 5               ; => nothing
n   += 1                ; => error: n is already defined with a different value
    += 1                ; => error: must have label
total += 1              ; Never given a value => error: doesn't settle
```

### MIN

```asm-untested
label min expression, expression
label max expression, expression
```

Sets `label` to the smaller (`min`) or larger (`max`) of the two expressions, as
in zmac. Like `defl`, it defines a variable, so it can be used again to give the
label a new value. The values are compared as signed numbers, so -1 is less than
1. The directive produces no bytes, and the label is required.

```asm
lo1 min 3,5             ; => nothing
hi1 max 3,5             ; => nothing
    db lo1,hi1          ; => 03 05
neg min -1,1            ; => nothing
    db neg              ; => FF
top max 2,9             ; => nothing
top max top,4           ; The larger so far => nothing
    db top              ; => 09
    min 1,2             ; => error: must have label for min
    max 1,2             ; => error: must have label for max
bad min 1               ; => error: min needs two values
```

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

An address is required, and it must be from 0 to 65535:

```asm
    org                 ; => error
    org -1              ; => error: address -1 is out of range (0 to 65535)
    org 10000h          ; => error: address 65536 is out of range (0 to 65535)
```

The address can use a symbol defined below the `org` (see [Forward
references](#forward-references)). For how gaps
and the origin appear in the exported file, see [Gaps and several
blocks](#gaps-and-several-blocks).

### ALIGN

```asm-untested
align boundary[, fill]
```

Advances the address to the next multiple of `boundary`. If the address is
already a multiple, nothing happens. The spellings are `align` and `.align`.

Each skipped byte is written with the fill value, truncated to eight bits.
Without a fill value, `align` fills with zeros, or with FFh (what an erased
EPROM holds) after [`#target rom`](#hash-target), as zasm does. This differs
from [DEFS](#defs), which writes no bytes without a fill value, as in zmac.

```asm
    org 100h
    nop                 ; => 00
    align 4             ; => 00 00 00
a1: nop                 ; => 00
    align 4,0ffh        ; => FF FF FF
    align 4,0ffh        ; => nothing
    align 1,0ffh        ; => nothing
```

A line that's already aligned produces no bytes, filled or not.

With `#target rom`, the default fill is FFh. With org 101h, the next boundary
is 110h, 15 bytes away:

```asm
#target rom
    org 101h
    align 16            ; => FF FF FF FF FF FF FF FF FF FF FF FF FF FF FF
    align 16            ; => nothing
    org 101h
    align 16,0          ; => 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00
```

To skip addresses without writing bytes, use `org` or `defs` instead:

```asm
    org 101h
    defs (16-$%16)%16   ; => nothing
```

The boundary can use a symbol defined below the `align` (see [Forward
references](#forward-references)). It doesn't have to be a power of two:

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
dc "string"
```

Reserves `count` bytes. The spellings are `defs`, `ds`, `.ds`, `block`,
`.block`, `.blkb`, `rmem`, `data`, `dc`, and `bytes`. `dc` (and `bytes`, zmac's
spelling of it) with one string instead stores the string (see [`dc` with a
string](#dc-with-a-string)).

With a value, each byte is written with that value, truncated to eight bits.
Without one, no bytes are written, and the address advances by `count`:

```asm
    defs 3,7            ; => 07 07 07
    ds 2,1              ; => 01 01
    .ds 1,2             ; => 02
    block 1,3           ; => 03
    .block 1,3          ; => 03
    rmem 1,3            ; => 03
    .blkb 2,4           ; => 04 04
    data 1,5            ; => 05
    defs 3              ; => nothing
    defs 0              ; => nothing
    defs 0,9            ; => nothing
```

The value has to fit in a byte, -128 to 255:

```asm
    defs 1,-1           ; => FF
    defs 1,'a'          ; => 61
    defs 2,300          ; => error: 300 doesn't fit in a byte
```

The count can use a symbol defined below the `defs` (see [Forward
references](#forward-references)).

A count that's negative is an error, as is a missing count or value:

```asm
    defs -1             ; => error: length cannot be negative
    defs                ; => error
    defs 2,             ; => error
```

A string of two or more characters is an error as a count, rather than a
16-bit length:

```asm
    ds "ab"             ; => error: ds takes a length, not a string (use db for text)
    db "ab"             ; => 61 62
```

The difference between writing the fill and not writing it matters when the
bytes are later exported (see [Gaps and several blocks](#gaps-and-several-blocks)).
In the next example, the first array starts at 0x100, so the second is at
0x110 either way, but only the filled one has bytes in the output:

```asm
    org 100h
buf1: defs 16
buf2: defs 16,0
after:
    dw after            ; => 20 01
```

#### `dc` with a string

`dc` with one string, alone on the line, stores the string with the high bit
of its last character set, as in zmac and M80. It's a common way to end a
string in TRS-80 code, since the string needs no terminator. With numbers,
`dc` is a fill like `defs`:

```asm
    dc "abc"            ; => 61 62 E3
    dc 'A'              ; => C1
    dc 3,5              ; => 05 05 05
    bytes "abc"         ; => 61 62 E3
```

It takes only one string, which can't be empty:

```asm
    dc "ab","cd"        ; => error: dc takes one string, or a length and a value
    dc ""               ; => error: dc needs at least one character
```

To set the high bit of a different character, such as the first one, use `db`
with `|80h` on that character:

```asm
    db 'E'|80h,"ND"     ; => C5 4E 44
```

### MACRO

```asm-untested
name macro [parameter[, parameter ...]]
    macro name [parameter[, parameter ...]]
    ...
    endm
```

Starts a macro definition, which continues to the matching `endm`. The spelling
`.macro` is also accepted. The macro's name is the label on the line or, with no
label, the first operand. See [Macros](#macros) for parameters, tags, labels,
and everything else.

### ENDM

```asm-untested
endm
```

Ends a macro definition. The spelling `.endm` is also accepted. See
[Macros](#macros).

### IF

```asm-untested
if expression
cond expression
```

Assembles the lines up to the next `else` or `endif` only if the expression
isn't zero. The spelling `cond` is the same directive. See
[Conditionals](#conditionals) for nesting, forward references, and what happens
to lines in the skipped part.

### IFDEF

```asm-untested
ifdef name
ifndef name
```

Assembles the lines up to the next `else` or `endif` only if `name` is defined
above this line (`ifdef`), or isn't (`ifndef`). A symbol defined below counts as
not defined. See [Testing whether a symbol is
defined](#testing-whether-a-symbol-is-defined).

### IFEQ

```asm-untested
ifeq a,b
ifne a,b
iflt a,b
ifgt a,b
```

Assembles the lines up to the next `else` or `endif` only if `a` equals, doesn't
equal, is less than, or is greater than `b`. See [Comparing two
values](#comparing-two-values).

### ELSE

```asm-untested
else
```

Switches between the two halves of an `if`. See [Else branches](#else-branches).

### ENDIF

```asm-untested
endif
endc
```

Ends an `if`. `endc` is the same directive. See [Conditionals](#conditionals).

### ASSERT

```asm-untested
assert expression
```

Makes it an error if the expression is 0. See [Assertions](#assertions).

### END

```asm-untested
end [entry]
```

Stops the assembly. All the lines after it, even ones that wouldn't assemble,
are ignored. The optional operand is an expression (usually a label) that gives
the program's entry address. See [Entry address and load
address](#entry-address-and-load-address) for how the IDE and `trs80-tool` use
it, and what happens without one.

```asm
    org 100h
    nop                 ; => 00
start:
    nop                 ; => 00
    end start
    this is ignored (
    nop                 ; => nothing
```

With no operand, the lines after the `end` are ignored too:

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

### LIST

```asm-untested
list [expression]
nolist
```

Turns the [listing](#assembling-with-trs80-tool) on or off, which is useful for
keeping a long library out of it. After `nolist`, the listing leaves out
every line until a `list`. The `list` and `nolist` lines themselves are
listed, so a reader can see where the listing stops and starts, and a line with
an error is listed even when the listing is off. The setting carries into
included files and macro expansions, and each assembly starts with the listing
on.

As in zmac, `list` can have an expression: a positive value turns the listing
on, a negative value turns it off, and 0 leaves it as it was. Without one,
`list` turns it on. (In zmac, `nolist` has no effect on the listing; here it
turns it off.) The directives do nothing on a line that a false `if` skips.
They don't change the bytes.

```asm
    list                    ; => nothing
    nolist                  ; => nothing
    nop                     ; => 00
    list 1                  ; => nothing
    list -1                 ; => nothing
    list 0                  ; => nothing
    .nolist                 ; => nothing
    nolist 1                ; => error
```

### PAGE

```asm-untested
page [operands]
eject [operands]
space [count]
```

Page layout for a printed listing: `page` and `eject` start a new page, and
`space` leaves blank lines. This assembler's listing has no pages, so they do
nothing. They are accepted because zmac and M80 programs have them, and
whatever follows them on the line is ignored.

```asm
    page                    ; => nothing
    eject                   ; => nothing
    space                   ; => nothing
    space 3                 ; => nothing
    nop                     ; => 00
```

### ELIST

```asm-untested
elist [operands]
flist [operands]
glist [operands]
mlist [operands]
```

zmac's options for which lines a printed listing shows: `elist` whether a line
with an error is shown even when the listing is off, `flist` whether the lines
in a skipped `if` are shown, `glist` whether the bytes of a line past the first
row are shown, and `mlist` whether the lines that a macro expands to are shown.
This assembler's listing doesn't have those options (it shows all of those
lines and bytes, except the ones that `nolist` hides), so they do nothing. They are
accepted because zmac programs have them, and whatever follows them on the line
is ignored.

```asm
    elist                   ; => nothing
    flist 1                 ; => nothing
    glist -1                ; => nothing
    mlist 0                 ; => nothing
    nop                     ; => 00
```

### PRAGMA

```asm-untested
pragma text
name text
wsym filename
```

Directives for zmac's other output files, which this assembler doesn't write.
`pragma` passes text to zmac's debugging files, `name` sets the module name in
its relocatable output, and `wsym` writes its symbol table to a file. They do
nothing here, and are accepted so that zmac programs assemble. The rest of the
line is ignored, and can be quoted, in parentheses, or anything else.

zmac's `rsym`, which reads such a symbol file, isn't supported, since every
symbol it provided would then be undefined. It is an error, with a message that
says so; `#include` the other program's `equ` lines instead.

```asm
    pragma bds anything     ; => nothing
    name 'program'          ; => nothing
    name ('program')        ; => nothing
    wsym program.sym        ; => nothing
    rsym program.sym        ; => error: rsym isn't supported
    nop                     ; => 00
```

### #TARGET

```asm-untested
#target bin
#target rom
```

Borrowed from the zasm assembler, where it chooses the type of output file.
Here its only effect is on [ALIGN](#align) without a fill value, which fills
with FFh after `#target rom` and with zeros otherwise, as zasm does. It doesn't
change the output file, and it applies to the lines after it. The name is
`bin` or `rom`, in any case, written as a bare word.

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
    #target "bin"       ; => error: target "bin" must not be in quotes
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
#include filename
include "filename"
read "filename"
*include filename
*get filename
maclib name
#include library "directory"
```

Assembles the lines of another file at this point, as if they were pasted
here. The quotes are optional. `include`, `read`, `*include`, and `*get` (the last
two only in the first column) are other spellings, and `maclib name` includes
`name.lib`. The `library` form includes the files of a directory that define symbols
the program has used but hasn't defined. The path is relative to the file that
has the directive. See [Including files](#including-files) for libraries and
nesting, and [Paths](#paths).

### IMPORT

```asm-untested
import "filename"
import filename
```

Like `#include`, but does nothing if the file has already been brought in, by any
kind of include (or if it's the file being assembled). See
[Including a file once](#including-a-file-once).

### #LOCAL

```asm-untested
#local
```

Starts a local scope. Symbols defined in it are visible only until the matching
`#endlocal`. See [Local scopes](#local-scopes).

### #ENDLOCAL

```asm-untested
#endlocal
```

Ends the innermost `#local` scope. See [Local scopes](#local-scopes).

### #INSERT

```asm-untested
#insert "filename"
#insert filename
incbin "filename"
#insert
text lines
#endinsert
```

Puts the bytes of a file directly into the output, without assembling them. The
quotes are optional, and `incbin` is another spelling. With
no filename, the lines up to `#endinsert` are inserted as text instead. See
[Inserting binary files](#inserting-binary-files).

### #ENDINSERT

```asm-untested
#endinsert
```

Ends the filename-less form of `#insert`. Like the other `#` directives, it can
be indented.
This directive has no entry in the assembler's list of directives (which the IDE
uses for auto-complete), so it isn't in the table at the top of this chapter.
See [Inserting text](#inserting-text).
