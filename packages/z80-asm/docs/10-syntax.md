## Source lines

### Line structure

A source line has up to four parts, all optional:

```asm-untested
label:  mnemonic  operands  ; comment
```

<!-- Not assembled: a syntax synopsis, not a real line. -->

The label must start in the first column of the line. The mnemonic (an
instruction or a directive name) must not: indent it with at least one space
or tab. This is how the assembler tells the two apart, since a label and a
mnemonic are both identifiers.

```asm
start:  nop             ; Label, mnemonic => 00
        nop             ; No label => 00
start2  nop             ; The colon is optional => 00
start3 : nop            ; Space before the colon is fine => 00
```

A label can be alone on its line. It then names the address of whatever
comes next:

```asm
        org 100h
here:
        ld hl,here      ; => 21 00 01
```

Two colons after a label, as in `name::`, make it a global symbol rather than
one local to a `#local` block. See [Files and scopes](#files-and-scopes).

```asm
name::  nop             ; => 00
```

The `equ`, `defl`, and `=` directives use the label as the name to define,
instead of an address. See [EQU](#equ).

A label that is indented isn't a label. The assembler sees an unknown
mnemonic and says so:

```asm
    indented: nop       ; => error: unindent
```

A mnemonic or directive in the first column would be a label, which is
almost always a mistake made by pasting code without its indentation, so
it's an error, unless a colon follows it or an instruction, directive, or macro
call does:

```asm
nop                     ; => error: "nop" in the first column is a label
ld a,5                  ; => error: indent it
    ld a,5              ; => 3E 05
halt:                   ; A label named halt => nothing
data db 1               ; A label named data => 01
ld:     nop             ; => 00
org:    nop             ; => 00
        jp ld           ; => C3 03 00
```

Only the names of registers and flags are refused (see [Symbols](#symbols)).

Lines that begin with `#`, optionally after whitespace, are directives such
as `#include` and `#local`. See [Directives](#directives).

### Comments

A comment starts with a semicolon and runs to the end of the line. It can
follow an instruction or be on a line of its own. Another semicolon inside
a comment means nothing.

```asm
        ld a,5          ; Load A => 3E 05
        ld a,5          ; One ; two ; three => 3E 05
        ld a,5;no space => 3E 05
```

A semicolon inside a string or a character constant is part of it, not a
comment:

```asm
        ld a,';'        ; => 3E 3B
        db "a;b"        ; => 61 3B 62
```

The semicolon is the only comment syntax. The assembler doesn't take `//`,
`/* */`, `#`, or a `*` in the first column:

```asm
        ld a,5 // no    ; => error
        ld a,5 # no     ; => error
        ld a,5 /* no */ ; => error
* no                    ; => error
```

### Case sensitivity

Mnemonics, directives, registers, flags, and operator words (such as `and`
and `shl`) are not case-sensitive. Use any mix of upper and lower case:

```asm
        LD A,(HL)       ; => 7E
        Ld a,(Hl)       ; => 7E
        JP NZ,done      ; => C2 06 00
        DB 1 SHL 3      ; => 08
done:   NOP             ; => 00
```

Hex digits and the base letters in numbers aren't case-sensitive either:
`0FFh`, `0ffH`, `0XFF`, and `0xff` are all the same number.

Symbols (labels and constants) are not case-sensitive. `Label`, `LABEL`, and
`label` are one symbol:

```asm
        org 100h
Label:  nop             ; => 00
        ld hl,LABEL     ; => 21 00 01
        ld hl,label     ; => 21 00 01
```

The text of strings and character constants is case-sensitive, since it
stands for character codes:

```asm
        db 'A','a'      ; => 41 61
```

### Symbols

A symbol name is made of letters, digits, underscores (`_`), periods (`.`),
and at signs (`@`), as in `.loop`, `screen.width`, or `@KEY`. It can't start
with a digit, even after a leading period. It can have a dollar sign (`$`)
after the first character, as in `KFLAG$`, and start with one if the rest
isn't a hex number, as in `$HIMEM` (see [Special symbols](#special-symbols)).
TRS-80 programs often use these names for the routines of the ROM and DOS.
There is no limit on the length. Other characters, such as `?` and `-`, are
not allowed, except for `?` in [EDTASM mode](#edtasm-mode).

```asm
_start:         nop     ; => 00
.loop:          nop     ; => 00
name_2:         nop     ; => 00
a.b:            nop     ; => 00
screen.width:   nop     ; => 00
@key:           nop     ; => 00
price$:         nop     ; => 00
$himem:         nop     ; => 00
long_name_abcdefghijklmnopqrstuvwxyz_abcdefghijklmnopqrstuvwxyz_abcdefghijklmnopqrstuvwxyz: nop ; => 00
```

```asm
9lives:         nop     ; Starts with a digit => error
my-label:       nop     ; Hyphen => error
a?b:            nop     ; Question mark => error
.5x:            nop     ; Digit after the period => error
```

#### Reserved names

The names of the registers and flags can't be symbols: `a`, `b`, `c`, `d`,
`e`, `f`, `h`, `l`, `i`, `r`, `ixh`, `ixl`, `iyh`, `iyl`, `af`, `bc`, `de`,
`hl`, `sp`, `ix`, `iy`, and `af'` for the registers, and `z`, `nz`, `c`,
`nc`, `po`, `pe`, `p`, `m`, `v`, and `nv` for the flags.
zmac's names for the halves of the index
registers, `xh`, `hx`, `xl`, `lx`, `yh`, `hy`, `yl`, and `ly`, are reserved
too. Such a name can't be a label, a constant, or a macro name, in upper or
lower case:

```asm
hl:     nop             ; => error: "hl" is a register, so it can't be a label
M:      nop             ; => error: "M" is a flag, so it can't be a label
v       equ 5           ; => error: "v" is a flag, so it can't be a label
        macro b         ; => error: "b" is a register, so it can't be a macro name
        endm
```

Names that merely start like a register are fine:

```asm
hlx:    nop             ; => 00
m2:     nop             ; => 00
```

The four function words `low`, `lo`, `high`, and `hi` (see
[Operators](#operators)) can be defined as labels, but in an expression they're
the function whenever something follows them, so such a label can only be used
alone:

```asm
hi:     nop             ; Defining it works => 00
        ld hl,hi        ; So does using it alone => 21 00 00
        ld hl,hi+1      ; This is the function, of +1 => 21 00 00
```

The other operator words, such as `and`, `or`, and `mod`, are operators only
after a complete operand, so they can be used as symbols:

```asm
mod:    nop             ; => 00
        ld hl,mod       ; => 21 00 00
```

The names `__date__`, `__time__`, and `__file__` are special only as an
argument to a byte-defining directive such as `db`, where they stand for a
string. See [Predefined strings](#predefined-strings). `__line__` is the
current line number, anywhere a value goes. See [Special
symbols](#special-symbols).

#### Names that look like numbers

A word that starts with a digit is a number, never a symbol. A word that
starts with a letter, an underscore, or a period is a symbol, never a
number. So the hexadecimal-looking `ch`, `abh`, `fcb`, and `chkx` are
symbols, while `0ch`, `0abh`, and `0fcbh` are numbers:

```asm
        org 100h
ch:     nop
abh:    nop
fcb:    nop
chkx:   nop
        ld hl,ch        ; The symbol => 21 00 01
        ld hl,0ch       ; The number => 21 0C 00
        ld hl,abh       ; => 21 01 01
        ld hl,0abh      ; => 21 AB 00
        ld hl,chkx      ; Not read as the number "ch" followed by "kx" => 21 03 01
```

A `$` followed by a hexadecimal digit is a hexadecimal number, so `$fcb` is
the number 0FCB, and there's no way to name a symbol starting with `$`:

```asm
        ld hl,$fcb      ; => 21 CB 0F
```

See [Numbers](#numbers) for the rules on prefixes and suffixes.

### Alternate registers

The alternate register set is written with a trailing apostrophe on `af`.
It's one token, so there can't be a space before the apostrophe:

```asm
        ex af,af'       ; => 08
        EX AF,AF'       ; => 08
        ex af,af '      ; => error
```

The apostrophe is accepted only after `af`. It is not ignored on other
identifiers (zmac ignores it, so that `ld a,(hl')` assembles there). Here it
is an error:

```asm
        ld a,(hl')      ; => error
        ld a,b'         ; => error
```

### Line length, tabs, and blank lines

There's no limit on the length of a line. A tab and a space are both
whitespace, and either separates the parts of a line. No other character counts
as whitespace, so a stray control character (a form feed, for example) is a
syntax error.

```asm
tab1:	nop	; Tabs separate the parts => 00
	ld	a,5	; => 3E 05
        ld   a,   5  ; Spaces around the comma don't matter => 3E 05
        ld a,5 ; A very long comment: this line is over 130 characters, which the assembler accepts since it has no limit on line length => 3E 05
```

Blank lines, and lines with only whitespace, are ignored.

### Where syntaxes collide

The assembler accepts the union of several syntaxes, with no modes to
switch between them, so a few spellings mean two things. This section lists
each one and which reading wins.

#### $ as a prefix or the current address

A `$` followed immediately by a hexadecimal digit starts a hexadecimal
number, as in `$ab`. Otherwise it's the address of the current line. See
[Special symbols](#special-symbols), which also covers operator words after a
`$`, such as `$ and 0ffh`.

#### % as modulo, not binary

The percent sign is the modulo operator, the same as `mod`. It's not a prefix
for binary numbers, so `%1010` is an error: write `0b1010` or `1010b`. See
[Division](#division) and [Numbers](#numbers).

#### The apostrophe

An apostrophe can end `af'` or start a character constant. The one after `af`
always belongs to the register. Anywhere else, it starts a character constant
or a string. See [Alternate registers](#alternate-registers) and [Characters
and strings](#characters-and-strings).

#### A period before a name

A name that starts with a period can be a label (`.loop`) or a directive
(`.org`, `.db`). The first column decides: in the first column it's a
label, and indented it's a directive:

```asm
.loop:  nop             ; => 00
        .org 100h       ; => nothing
.org 100h               ; => error: in the first column
```

#### An equals sign as comparison or assignment

After a label, `=` is the same as `defl` and assigns a value (see
[EQU](#equ)). Inside an expression, it tests for equality, the same as `==`
and `eq` (see [Truth values](#truth-values)):

```asm
flag    = 5             ; => nothing
        ld a,flag = 5   ; => 3E 01
        ld a,flag == 5  ; => 3E 01
        ld a,flag eq 4  ; => 3E 00
```

#### Parentheses and memory references

In an instruction operand, parentheses around the whole operand make it a
memory reference. If the operand goes on after the matching `)`, as in
`(2+3)*4`, the parentheses only group. See [Parentheses and
indirection](#parentheses-and-indirection).

#### Operator words as symbols

The words `and`, `or`, `xor`, `mod`, `shl`, `shr`, `eq`, `ne`, `lt`, `le`,
`gt`, and `ge` are operators when they come after a complete operand, and
symbols when they come where an operand is expected. The words `low`, `lo`,
`high`, and `hi` are always operators. See [Reserved names](#reserved-names).

#### Number-like names

`0ch` is a number and `ch` is a symbol; `$fcb` is a number. See [Names that
look like numbers](#names-that-look-like-numbers).
