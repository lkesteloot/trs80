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

A line can also be only a comment, or empty. Whitespace-only lines are the
same as empty ones.

```asm
; A full-line comment => nothing
    ; An indented one => nothing

   
        nop             ; => 00
```

Two colons after a label, as in `name::`, make it a global symbol rather than
one local to a `#local` block. See [Files and scopes](#files-and-scopes).

```asm
name::  nop             ; => 00
```

The `equ` and `defl` directives, and `=` (which is the same as `defl`), take
the label as the name to define. They accept the label with or without a
colon, and produce no bytes:

```asm
count   equ 5           ; => nothing
limit:  equ 6           ; => nothing
index   = 7             ; => nothing
        ld a,count      ; => 3E 05
```

A label that is indented isn't a label. The assembler sees an unknown
mnemonic and says so:

```asm
    indented: nop       ; => error: unindent
```

A mnemonic in the first column isn't a mnemonic either: it's a label, which
is a problem only if you meant it to be an instruction. A line holding just
`nop` or `halt` in the first column defines a label with that name and
produces no bytes, with no error. If operands follow, you get an error:

```asm
nop                     ; A label named nop, not an instruction => nothing
    ld a,5              ; => 3E 05
ld a,5                  ; => error
```

Lines that begin with `#`, optionally after whitespace, are directives such
as `#include` and `#local`. See [Directives](#directives).

#### Mnemonics as labels

Any instruction or directive name can be a label. Only the names of
registers and flags are refused (see [Symbols](#symbols)). A label with such
a name is used like any other:

```asm
ld:     nop             ; => 00
org:    nop             ; => 00
        jp ld           ; => C3 00 00
```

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

A symbol name is made of letters, digits, and underscores (`_`), and can't
start with a digit. It can also start with a period, as in `.loop`, but a
period elsewhere is not allowed. There is no limit on the length. Other
characters, such as `$`, `@`, and `-`, are not allowed.

```asm
_start:         nop     ; => 00
.loop:          nop     ; => 00
name_2:         nop     ; => 00
long_name_abcdefghijklmnopqrstuvwxyz_abcdefghijklmnopqrstuvwxyz_abcdefghijklmnopqrstuvwxyz: nop ; => 00
```

```asm
9lives:         nop     ; Starts with a digit => error
my-label:       nop     ; Hyphen => error
price$:         nop     ; Dollar sign => error
a.b:            nop     ; Period in the middle => error
```

#### Reserved names

The names of the registers and flags can't be symbols: `a`, `b`, `c`, `d`,
`e`, `f`, `h`, `l`, `i`, `r`, `ixh`, `ixl`, `iyh`, `iyl`, `af`, `bc`, `de`,
`hl`, `sp`, `ix`, `iy`, and `af'` for the registers, and `z`, `nz`, `c`,
`nc`, `po`, `pe`, `p`, `m`, `v`, and `nv` for the flags. Note that `v` and
`nv` are aliases for `pe` and `po`. The error you get is only "syntax
error":

```asm
hl:     nop             ; => error
m:      nop             ; => error
v:      nop             ; => error
```

Names that merely start like a register are fine:

```asm
hlx:    nop             ; => 00
m2:     nop             ; => 00
```

The four function words `low`, `lo`, `high`, and `hi` (see
[Operators](#operators)) can be defined as labels but can't be used in an
expression, since the expression parser reads them as the function:

```asm
hi:     nop             ; Defining it works => 00
        ld hl,hi        ; Using it doesn't => error
```

The other operator words, such as `and`, `or`, and `mod`, are operators only
after a complete operand, so they can be used as symbols:

```asm
mod:    nop             ; => 00
        ld hl,mod       ; => 21 00 00
```

The names `__date__`, `__time__`, `__file__`, and `__line__` are special
only as an argument to a byte-defining directive such as `db`, where they
stand for a string. See [Directives](#directives). `__line__` is the
zero-based line number, as text.

```asm
        db __line__     ; => 30
        db __file__     ; => 65 78 61 6D 70 6C 65 2E 61 73 6D
```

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

See [Number formats](#number-formats) and [Numbers](#numbers) for the rules
on suffixes.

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
whitespace, and either separates the parts of a line. A tab counts as one
column, however wide your editor shows it, so a label must start at the
very first character, not at the first tab stop. No other character counts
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
number. Otherwise it's the address of the current line. So `$+3` is the
address plus three, and `$ab` is 171:

```asm
        org 100h
        ld hl,$+3       ; => 21 03 01
        ld hl,$ab       ; => 21 AB 00
        ld hl,$-1       ; => 21 05 01
        ld hl,$ - 1     ; => 21 08 01
```

The digit has to be right after the `$`. This matters when `$` is followed
by an operator word that starts with a hex digit, such as `and`, since `$a`
is read as a number. Put a space after the `$`:

```asm
        org 1234h
        ld hl,$ and 0ffh        ; => 21 34 00
        ld hl,$and 0ffh         ; => error
```

You can have both in one expression: `$+$1` is the address plus 1.

```asm
        org 100h
        ld hl,$+$1      ; => 21 01 01
```

#### % as modulo, not binary

The percent sign is the modulo operator, the same as `mod`. It is not a
prefix for binary numbers, so `%1010` is an error. Use `0b1010` or `1010b`.

```asm
        ld a,10%3       ; => 3E 01
        ld a,10 mod 3   ; => 3E 01
        ld a,%1010      ; => error
        ld a,0b1010     ; => 3E 0A
```

#### The apostrophe

An apostrophe can end `af'` or start a character constant. The tokenizer
handles `af'` first, so the apostrophe after `af` always belongs to it.
Anywhere else, an apostrophe (or a double quote) starts a string or a
character constant. See [Characters and strings](#characters-and-strings).

```asm
        ex af,af'       ; => 08
        ld a,'a'        ; => 3E 61
```

#### A period before a name

A name that starts with a period can be a label (`.loop`) or a directive
(`.org`, `.db`). The first column decides: in the first column it's a
label, and indented it's a directive:

```asm
.loop:  nop             ; => 00
        .org 100h       ; => nothing
.org 100h               ; A label named .org, then junk => error
```

#### An equals sign as comparison or assignment

After a label, `=` is the same as `defl` and assigns a value. Inside an
expression, it tests for equality, the same as `==` and `eq`:

```asm
flag    = 5             ; => nothing
        ld a,flag = 5   ; => 3E 01
        ld a,flag == 5  ; => 3E 01
        ld a,flag eq 4  ; => 3E 00
```

#### Parentheses and memory references

In an instruction operand, a `(` at the start of the operand always begins
a memory reference, never a parenthesized subexpression, which makes
`ld a,(1+2)*3` an error. See [Operators](#operators) for the workaround.

#### Operator words as symbols

The words `and`, `or`, `xor`, `mod`, `shl`, `shr`, `eq`, `ne`, `lt`, `le`,
`gt`, and `ge` are operators when they come after a complete operand, and
symbols when they come where an operand is expected. The words `low`, `lo`,
`high`, and `hi` are always operators. See [Symbols](#symbols).

#### Number-like names

`0ch` is a number and `ch` is a symbol; `$fcb` is a number. See
[Names that look like numbers](#names-that-look-like-numbers) and
[Numbers](#numbers).
