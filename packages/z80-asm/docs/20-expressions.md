## Expressions

An expression is a combination of numbers, character constants, symbols, the
special symbol `$`, and operators. You can write one anywhere an instruction
or directive wants a value, as in `ld a,count*2+1` or `dw start+offset`. The
assembler works out the value while assembling, so an expression has no cost
at run time.

### Numbers

Numbers in decimal need no marking. For other bases, the assembler accepts
C-style prefixes, assembler-style prefixes, and assembler-style suffixes:

| Base        | Prefix | Suffix | Example                          |
|-------------|--------|--------|----------------------------------|
| Decimal     | none   | `d`    | `100`, `100d`                    |
| Hexadecimal | `0x`, `$` | `h` | `0x3c00`, `$3c00`, `3c00h`       |
| Octal       | `0o`   | `o`, `q` | `0o17`, `17o`, `17q`           |
| Binary      | `0b`   | `b`    | `0b1010`, `1010b`                |

Letters in numbers can be upper or lower case.

```asm
        ld hl,0x3C00    ; => 21 00 3C
        ld hl,$3C00     ; => 21 00 3C
        ld hl,3C00h     ; => 21 00 3C
        ld a,0b10001010 ; => 3E 8A
        ld a,10001010b  ; => 3E 8A
        ld a,0o17       ; => 3E 0F
        ld a,17o        ; => 3E 0F
        ld a,17q        ; => 3E 0F
        ld a,100        ; => 3E 64
        ld a,100d       ; => 3E 64
```

A number written with a suffix must start with a decimal digit, so a
hexadecimal number that starts with a letter needs a leading zero: `0ffh`,
not `ffh`. Without the zero, `ffh` is a symbol.

```asm
        ld a,0ffh       ; => 3E FF
        ld a,0FFH       ; => 3E FF
        ld a,0XFF       ; => 3E FF
        ld a,$ff        ; => 3E FF
```

The assembler decides the base before it reads the digits. It looks at the
digits and the letter that follows them:

* If the digits are all hexadecimal digits and `h` follows, it's hexadecimal.
* Otherwise, if the digits are all octal digits and `o` or `q` follows, it's octal.
* Otherwise, if the digits are all `0` and `1` and `b` follows (and a
  hexadecimal digit doesn't come after the `b`), it's binary.
* Otherwise, a leading `0x`, `0o`, or `0b` picks the base.
* Otherwise it's decimal.

The first rule wins, which is how `0b1h` is read as hexadecimal 0B1 and not
as the binary number `0b1` followed by an `h`. Here are the cases that look
alike:

```asm
        ld a,0bh        ; Hexadecimal 0B => 3E 0B
        ld a,1bh        ; Hexadecimal 1B => 3E 1B
        ld a,1b         ; Binary 1 => 3E 01
        ld a,101b       ; Binary 5 => 3E 05
        ld a,0b101      ; Binary 5 => 3E 05
        ld hl,0b101h    ; Hexadecimal 0B101 => 21 01 B1
        ld a,0b1h       ; Hexadecimal 0B1 => 3E B1
```

The suffix `d` marks a decimal number, but `0dh` is the hexadecimal number
0D:

```asm
        ld a,12d        ; Decimal 12 => 3E 0C
        ld a,0d         ; Decimal 0 => 3E 00
        ld a,0dh        ; Hexadecimal 0D => 3E 0D
        ld a,12o        ; Octal 12, which is 10 => 3E 0A
        ld a,010        ; Leading zeros don't mean octal => 3E 0A
```

A symbol never starts with a digit, so these rules don't affect symbols. A
name like `ch` or `abh` is a symbol, because it starts with a letter. See
[Names that look like numbers](#names-that-look-like-numbers).

A digit that doesn't belong to the base is an error, as is a prefix with no
digits, or a suffix that doesn't match the digits. The message in these cases
is a generic syntax error, not one that mentions the number:

```asm
        ld a,102b       ; 2 isn't a binary digit => error
        ld a,0b102      ; => error
        ld a,18o        ; 8 isn't an octal digit => error
        ld a,18q        ; => error
        ld a,0x         ; No digits => error
        ld a,0x1g       ; => error
        ld a,0a         ; Hexadecimal digit without the h => error
```

The formats not on the list aren't supported: a `%` prefix for binary (see
[% as modulo, not binary](#as-modulo-not-binary)), exponents such as `1e3`, and
underscores or other separators in digits.

```asm
        ld a,%1010      ; => error
        ld a,1e3        ; => error
        ld a,1_000      ; => error
```

There is no limit on the number of digits, but the value has to fit where it's
stored. See [Arithmetic](#arithmetic).

```asm
        ld hl,0000001234h   ; => 21 34 12
        ld hl,12345678h     ; => error: 305419896 doesn't fit in a word
```

### Characters and strings

A string is text in single or double quotes. The two kinds of quotes are the
same, so use whichever lets you avoid doubling. To put the quote character
itself in the string, double it:

```asm
        db 'abc'                ; => 61 62 63
        db "abc"                ; => 61 62 63
        db 'it''s'              ; => 69 74 27 73
        db "say ""hi"""         ; => 73 61 79 20 22 68 69 22
        db "it's"               ; => 69 74 27 73
        db ''''                 ; => 27
```

There are no escape sequences. A backslash is an ordinary character, so
`"\n"` is two characters, a backslash and an `n`:

```asm
        db "a\nb"               ; => 61 5C 6E 62
        db "a\"                 ; => 61 5C
```

A string with one character is also a number, the character's code, and can
be used in an expression anywhere a number can:

```asm
        ld a,'A'                ; => 3E 41
        ld a,"A"                ; => 3E 41
        ld a,'A'+1              ; => 3E 42
        cp 'z'-'a'              ; => FE 19
        ld a,' '                ; => 3E 20
        ld a,''''               ; => 3E 27
        ld a,'"'                ; => 3E 22
```

A two-character constant is a 16-bit number, as in zmac, with the first
character in the low byte. So `'AB'` is `4241h`, and a word stores its
characters in the order they're written:

```asm
        dw 'AB'                 ; => 41 42
        ld hl,'AB'              ; => 21 41 42
        dw 'A'+'B'*256          ; The same value => 41 42
        ld a,'AB'               ; => error: 16961 doesn't fit in a byte
```

A longer string is not a number. It can be only an argument of a
byte-defining directive such as `db`, which stores one byte for each
character, and it can't be part of an expression there. In `db`, a
two-character string is a string, too:

```asm
        db "abc",0              ; => 61 62 63 00
        db "ab"                 ; => 61 62
        db "ab"+1               ; => error
        dw "abc"                ; => error: invalid character constant
```

An empty string stores nothing in `db`, and is an error as a value:

```asm
        db ""                   ; => nothing
        db "",1                 ; => 01
        dw ''                   ; => error: invalid character constant
```

A string that has no closing quote is an error:

```asm
        db "abc                 ; => error
```

A character's value is its Unicode code unit, so characters up to 255 are their
Latin-1 codes. Strings aren't converted to UTF-8 or to the TRS-80's character
set. A character above 255 doesn't fit in a byte, whether it's alone or in a
longer string:

```asm
        db "é"                  ; => E9
        db "€"                  ; => error: 8364 doesn't fit in a byte
        db "5 €"                ; => error: 8364 doesn't fit in a byte
```

### Special symbols

The dollar sign `$` stands for the address of the current line, the address
where the line's first byte goes. It is not the address of the byte being
stored, so every `$` on a line has the same value:

```asm
        org 1234h
        dw $                    ; => 34 12
        dw $,$                  ; => 36 12 36 12
        db 1,2,low $            ; => 01 02 3A
```

It can be used with other operators, and it's usually used for relative
addresses and for the size of something just defined:

```asm
        org 100h
        jr $                    ; Jump to itself => 18 FE
        jr $+2                  ; Jump over this instruction => 18 00
start:  db 1,2,3
size    equ $-start             ; => nothing
        db size                 ; => 03
here    equ $                   ; => nothing
        dw here                 ; => 08 01
```

A `$` followed immediately by a hexadecimal digit is the start of a hex
number instead, so `$ab` is 171 and `$+3` is the address plus three. You can
have both in one expression: `$+$1` is the address plus 1.

```asm
        org 100h
        ld hl,$+3       ; => 21 03 01
        ld hl,$ab       ; => 21 AB 00
        ld hl,$-1       ; => 21 05 01
        ld hl,$ - 1     ; => 21 08 01
        ld hl,$+$1      ; => 21 0D 01
```

As in zmac, a `$` followed directly by letters, digits, or `_` is read as one
word. It's a hex number if the rest is hex digits, and otherwise an error,
since names can't contain a `$`. This matters when the `$` is followed by an
operator word, such as `and` or `or`. Put a space after the `$`:

```asm
        org 1234h
        ld hl,$ and 0ffh        ; => 21 34 00
        ld hl,$ or 1            ; => 21 37 12
        ld hl,$and 0ffh         ; => error: "$and" isn't a hex number; for the address, put a space after the $
        ld hl,$or 1             ; => error: "$or" isn't a hex number
```

`__line__` is the number of the current line in its file, counting from 1, as
editors do. In a macro's body, it's the line of the call. It works anywhere a
value does:

```asm
        nop
        dw __line__             ; => 02 00
        ld a,__line__+10        ; => 3E 0D
```

There are no other special symbols in expressions. The predefined names
`__date__`, `__time__`, and `__file__` are strings, and work only as arguments
of byte-defining directives. See [Predefined strings](#predefined-strings).

### Mnemonics as values

A Z80 mnemonic in an expression stands for its opcode, as in zmac. Self-modifying
code uses this to store an instruction, such as a `ret` that it writes over the
start of a routine to turn it off. An instruction with no operands has its bytes
as the value, low byte first, so `dw ldir` stores the same two bytes as `ldir`:

```asm
        dw ldir                 ; => ED B0
        ld a,ret                ; => 3E C9
        db nop                  ; => 00
        ld (hl),ret             ; => 36 C9
```

A mnemonic that takes operands has the value of one of its forms, usually the
one whose operand bits are zero: `ld` is 40h (`ld b,b`), `inc` is 04h
(`inc b`), `push` is C5h (`push bc`), and `bit` is CB 40h (`bit 0,b`). The
exceptions are `ex`, which is `ex de,hl`; `jp`, `jr`, and `call`, which are
the unconditional forms; and `in` and `out`, which are the forms with a port
number. These are zmac's values, so that code written for it gives the same
bytes:

```asm
        db ld,inc,push          ; => 40 04 C5
        dw bit                  ; => CB 40
        db ex,jp,jr,call        ; => EB C3 18 CD
        db in,out               ; => DB D3
        ld a,xor|7              ; => 3E AF
```

A mnemonic is a value only where it isn't a symbol, so a label or constant with
the same name wins. Mnemonics are reserved words in zmac, so this only matters
for code written here. `and`, `or`, and `xor` are also operators, so they can be
a value only where an operator can't go, as at the start of an expression:

```asm
ldir    equ 5
        db ldir                 ; => 05
        db and,or,xor           ; => A0 B0 A8
```

A mnemonic's value can be more than one byte, so it may not fit where a byte goes:

```asm
        ld a,ldir               ; => error: 45293 doesn't fit in a byte
```

### Operators

This table lists every operator, with the highest precedence first. Operators
in the same row have the same precedence and are evaluated from left to
right, except that the prefix operators in the first row apply right to left,
and `?:` is right to left too. Where a row has more than one spelling, they
all mean the same thing. The word forms (`and`, `shl`, and so on) are not
case-sensitive and need whitespace around them.

| Precedence | Operators                          | Meaning                               |
|------------|------------------------------------|---------------------------------------|
| 1 (highest)| `+` `-` `~` `!` `low` `lo` `high` `hi` | Prefix: plus, negate, bitwise not, logical not, low byte, high byte |
| 2          | `*` `/` `%` `mod`                  | Multiply, divide, remainder           |
| 3          | `+` `-`                            | Add, subtract                         |
| 4          | `<<` `>>` `shl` `shr`              | Shift left, shift right               |
| 5          | `<` `<=` `>` `>=` `lt` `le` `gt` `ge` | Comparisons                        |
| 6          | `==` `=` `!=` `<>` `eq` `ne`       | Equal, not equal                      |
| 7          | `&` `and`                          | Bitwise and                           |
| 8          | `^` `xor`                          | Bitwise exclusive or                  |
| 9          | `\|` `or`                          | Bitwise or                            |
| 10         | `&&`                               | Logical and                           |
| 11         | `\|\|`                             | Logical or                            |
| 12 (lowest)| `? :`                              | Conditional: `cond ? then : else`     |

The precedence is the same as in C and in zmac. It differs from many other
assemblers in one way: the comparisons bind more tightly than `&`, `^`, and
`|`, so `3 & 1 == 1` is `3 & (1 == 1)`, not `(3 & 1) == 1`. Use parentheses
when you aren't sure.

Each of these examples relies on one rule of the table. The results are
chosen so that a wrong precedence would give a different answer:

```asm
        db 2+3*4                ; Multiply before add => 0E
        db 20-2*3               ; => 0E
        db 7 mod 4*2            ; Same level, left to right: (7 mod 4)*2 => 06
        db 1+2<<1               ; Add before shift: (1+2)<<1 => 06
        db 1<<2+1               ; => 08
        db 1<2==1               ; Comparison before equality => 01
        db 5>3==1               ; => 01
        db 3&1==1               ; Equality before &: 3&(1==1) => 01
        db 6&3|8                ; & before | => 0A
        db 5^3&1                ; & before ^: 5^(3&1) => 04
        db 1^1|4                ; ^ before | => 04
        db 1|2^3                ; => 01
        db 1||0&&0              ; && before || => 01
        db 0||0&&1              ; => 00
        db 0?2:0?4:5            ; ?: is right to left => 05
        db 1+1?10:20            ; Everything binds tighter than ?: => 0A
```

Subtraction, division, and the shifts are left associative:

```asm
        db 100-50-25            ; (100-50)-25 => 19
        db 100/5/2              ; (100/5)/2 => 0A
        db 64>>1>>1             ; => 10
        db 2<<1<<1              ; => 08
        db 1<2<3                ; (1<2)<3 => 01
        db 3>2>1                ; (3>2)>1 => 00
```

#### Unary operators

The prefix operators bind tighter than any binary operator, and they can be
stacked:

```asm
        db -5+10                ; (-5)+10 => 05
        db -2*3                 ; => FA
        db ~0                   ; => FF
        db not 0                ; => FF
        db !5                   ; => 00
        db !0                   ; => 01
        db !!5                  ; => 01
        db - -1                 ; => 01
        db --5                  ; => 05
        db 2--3                 ; 2 - (-3) => 05
        db 5+-3                 ; => 02
        db +5                   ; => 05
        db ~-1                  ; => 00
```

The word `not` is another spelling of `~`, as in zmac, with the same precedence.
It inverts every bit, so it isn't the logical negation that `!` is. Because it's
a word, `not` can't also be the name of a symbol.

```asm
        db not -1               ; => 00
        db not 5 and 7          ; (not 5) and 7 => 02
        db not not 5            ; => 05
```

#### Truth values

The comparison operators, `!`, `&&`, and `||` give 1 for true and 0 for false. Anywhere a
condition is tested (`!`, `&&`, `||`, `?:`, and the `if` directive), any
value other than 0 counts as true, whatever its sign or size.

```asm
        db 2==2                 ; => 01
        db 2==3                 ; => 00
        db 2!=3                 ; => 01
        db 2<>3                 ; => 01
        db 2 eq 2               ; => 01
        db 2 ne 2               ; => 00
        db 2<3                  ; => 01
        db 2 lt 3               ; => 01
        db 2<=2                 ; => 01
        db 2 le 1               ; => 00
        db 3>2                  ; => 01
        db 3 gt 2               ; => 01
        db 2>=3                 ; => 00
        db 2 ge 2               ; => 01
        db 'a'>'A'              ; => 01
```

The equals sign works as a comparison here, so `=` and `==` are the same. The
logical operators work as in C: `&&` is 1 if both sides aren't 0, and `||` is
1 if either side isn't 0. Unlike C, and like zmac, both sides are always
evaluated, so an error on the right side is reported even when the left side
already decides the answer:

```asm
        db 1&&2                 ; => 01
        db 3&&0                 ; => 00
        db 0&&5                 ; => 00
        db 0||5                 ; => 01
        db 2||5                 ; => 01
        db 0||0                 ; => 00
        db -1&&-1               ; => 01
        db 0&&nowhere           ; => error: unknown identifier "nowhere"
```

The conditional `a ? b : c` is `b` if `a` isn't 0, else `c`:

```asm
        db 1?10:20              ; => 0A
        db 0?10:20              ; => 14
        db 1 ? 10 : 20          ; => 0A
        db 1<2?3:4              ; => 03
```

A `?` without its `:` is an error:

```asm
        db 1?10                 ; => error: ternary expression is missing colon
```

#### Bitwise and shift operators

```asm
        db 5&3                  ; => 01
        db 5 and 3              ; => 01
        db 5|3                  ; => 07
        db 5 or 3               ; => 07
        db 5^3                  ; => 06
        db 5 xor 3              ; => 06
        db 1<<3                 ; => 08
        db 1 shl 3              ; => 08
        db 16>>2                ; => 04
        db 16 shr 2             ; => 04
        db ~5                   ; => FA
        db 1 SHL 3              ; => 08
```

The word `not` is a spelling of `~`. There is no word form of `!`. See [Unary
operators](#unary-operators).

```asm
        db not 5                ; => FA
```

#### Division

The division operator `/` discards the fraction, rounding toward zero. The
remainder operator `%` (or `mod`) takes the sign of the left side. Division
and remainder by zero are errors.

```asm
        db 7/2                  ; => 03
        db -7/2                 ; => FD
        db 7%4                  ; => 03
        db 7 mod 4              ; => 03
        db -7%3                 ; => FF
        db 7/0                  ; => error: division by zero
        db 7%0                  ; => error: division by zero
```

#### Functions

The prefix words `low` and `high` (or `lo` and `hi`) give the low and high
byte of a 16-bit value: the value's bits 0 to 7 and bits 8 to 15. They are
prefix operators, so the parentheses are optional, and they bind tighter than
any binary operator:

```asm
        db low(1234h)           ; => 34
        db high(1234h)          ; => 12
        db lo 1234h             ; => 34
        db hi 1234h             ; => 12
        db high 1234h+1         ; (high 1234h)+1 => 13
        db high(1234h+1)        ; => 12
        db high 12345678h       ; Bits 8 to 15 only => 56
        db low -1               ; => FF
        db LOW(1234h)           ; => 34
```

There are no other functions. A word like `low` with no operand after it is
an error:

```asm
        db low                  ; => error
```

#### Parentheses

Round brackets group, and can be nested:

```asm
        db (1+2)*3              ; => 09
        db 2*(3+(4-1))          ; => 0C
```

Square brackets group too, as in zmac, and can be mixed with round ones:

```asm
        db [1+2]*3              ; => 09
        db [2*(3+[4-1])]        ; => 0C
        db (1+2                 ; => error: missing close parenthesis
        db [1+2                 ; => error: missing close bracket
```

In an instruction operand, parentheses around the whole operand mean something
else: they make the operand a memory reference. See [Parentheses and
indirection](#parentheses-and-indirection). Square brackets never do. They only
group, so the operand is always a value:

```asm
        ld a,(1+2)              ; Memory at address 3 => 3A 03 00
        ld a,[1+2]              ; The value 3 => 3E 03
```

Directives such as `db` and `dw` don't have memory references.

### Arithmetic

Expression values are signed numbers with more than 16 bits. The results of
`+`, `-`, `*`, `/`, and `%` can be as big as a 53-bit integer. The bitwise
and shift operators (`&`, `|`, `^`, `~`, `<<`, and `>>`) work on 32-bit
signed values, so bits above bit 31 are lost and the result can be negative.
The right shift copies the sign bit:

```asm
        .long 65535*65535       ; 0FFFE0001h => 01 00 FE FF
        db -8>>1                ; Arithmetic shift, -4 => FC
        db -1>>7                ; => FF
        dw 1<<15                ; => 00 80
        dw 1<<16                ; => error: 65536 doesn't fit in a word
```

A shift by 32 or more moves every bit out. A negative shift count is an
error:

```asm
        dw 1<<32                ; => 00 00
        dw 1<<33                ; => 00 00
        db -1>>40               ; The sign bit is copied => FF
        db 1<<-1                ; => error: shift count -1 is negative
```

The value of the whole expression has to fit where it's stored. A byte takes
-128 to 255, and a word -32768 to 65535, so both a signed and an unsigned value
work. A negative number is stored in two's complement. A value outside the range
is an error, though the line still gets its bytes, the low bits of the value:

```asm
        db 255                  ; => FF
        db -1                   ; => FF
        db -128                 ; => 80
        db 256                  ; => error: 256 doesn't fit in a byte (-128 to 255)
        db -129                 ; => error: -129 doesn't fit in a byte (-128 to 255)
        dw 65535                ; => FF FF
        dw -32768               ; => 00 80
        dw 65536                ; => error: 65536 doesn't fit in a word (-32768 to 65535)
        dw -32769               ; => error: -32769 doesn't fit in a word (-32768 to 65535)
        ld a,300                ; => error: 300 doesn't fit in a byte
        ld hl,65537             ; => error: 65537 doesn't fit in a word
        jp -1                   ; => C3 FF FF
        out (300),a             ; => error: 300 doesn't fit in a byte
        ld (ix+5),300           ; => error: 300 doesn't fit in a byte
```

A `.long` takes -2147483648 to 4294967295, an index offset -128 to 127 (see
[Index register offsets](#index-register-offsets)), and an `org` address 0 to
65535. A relative jump has its own check (see [Relative jump
range](#relative-jump-range)), and so do operands that allow only some values,
such as `im` and `bit` (see [Operands that allow only some
values](#operands-that-allow-only-some-values)).

To store part of a larger value, say which part, with `low`, `high`, or `&`:

```asm
        db low 1234h            ; => 34
        db 1234h & 0ffh         ; => 34
```

### Forward references

A symbol can be used before the line that defines it. The assembler makes
several passes. In the first, it finds where each label is and what each
constant is worth. In the next, it generates the bytes, now knowing every
symbol. So instruction operands and data directives can use symbols defined
anywhere later in the file, and a constant can be defined in terms of another
one defined even later:

```asm
        ld hl,table             ; => 21 08 00
        jp table                ; => C3 08 00
        db limit                ; => 07
total   equ limit+1             ; => nothing
        db total                ; => 08
table:  nop
limit   equ 7
```

A symbol that is never defined is an error, on every line that uses it:

```asm
        ld a,nothing            ; => error: unknown identifier
        db 5+nothing            ; => error: unknown identifier
```

In the first pass, a symbol that isn't defined yet has the value 0. That
doesn't matter for an operand, since the next pass fixes it. It does matter
for the directives that decide how much space something takes or where the
next line goes:

* `org`, whose value is the address of the following lines.
* `ds` (`defs`, `.block`, and others), whose value is a byte count.
* `align`, whose value is the boundary.

When one of these uses a symbol defined below it, the first pass puts the labels
after it at the wrong addresses, so the assembler makes more passes, until no
symbol's value changes. That takes care of it. Here `cnt` is 0 in the first
pass, so `target` is at 3, but in the next pass `ds` reserves 3 bytes, and
`target` moves to 6. The pass after that assembles the `jp` with 6:

```asm
        ds cnt
        jp target               ; => C3 06 00
target: nop
cnt     equ 3
```

The same goes for `align`:

```asm
        nop
        align boundary          ; => 00 00 00 00 00 00 00
here:   jp here                 ; => C3 08 00
boundary equ 8
```

If the values never settle, as when a `ds` depends on the address of a label
after it, the assembler gives up after 10 passes, with an error on the
definition of each symbol that was still changing:

```asm
        ds 2-t
t:      nop                     ; => error: t's value doesn't settle between passes
```

An `if` is different, because the first pass decides which lines are in the
program: it expands the macros and includes in the branch it takes. So an `if`
has to have the same value in every pass, and a condition that uses a symbol
defined below it is an error unless the symbol's value is 0. See [Forward
references in conditions](#forward-references-in-conditions).

A variable (`defl` or `=`) that's defined more than once has the latest value at
each point, and can't be used before its first definition if the value changes.
See [Redefining a symbol](#redefining-a-symbol). A label after an `end` directive isn't defined for the `end`
operand either. See [END](#end).
