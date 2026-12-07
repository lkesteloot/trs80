## Expressions

An expression is a combination of numbers, character constants, symbols, the
special symbol `$`, and operators. You can write one anywhere an instruction
or directive wants a value, as in `ld a,count*2+1` or `dw start+offset`. The
assembler works out the value while assembling, so an expression has no cost
at run time.

### Numbers

The assembler reads these forms, all of which are described in
[Number formats](#number-formats):

| Base        | Prefix | Suffix | Example                          |
|-------------|--------|--------|----------------------------------|
| Decimal     | none   | `d`    | `100`, `100d`                    |
| Hexadecimal | `0x`, `$` | `h` | `0x3c00`, `$3c00`, `3c00h`       |
| Octal       | `0o`   | `o`    | `0o17`, `17o`                    |
| Binary      | `0b`   | `b`    | `0b1010`, `1010b`                |

Letters in numbers can be upper or lower case.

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
* Otherwise, if the digits are all octal digits and `o` follows, it's octal.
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
        ld a,0x         ; No digits => error
        ld a,0x1g       ; => error
        ld a,0a         ; Hexadecimal digit without the h => error
```

The formats not on the list aren't supported: a `%` prefix for binary (see
[% as modulo, not binary](#as-modulo-not-binary)), the `q` suffix for octal,
exponents such as `1e3`, and underscores or other separators in digits.

```asm
        ld a,%1010      ; => error
        ld a,17q        ; => error
        ld a,1e3        ; => error
        ld a,1_000      ; => error
```

There is no limit on the number of digits, but only the low 16 bits are used
where a word is stored and only the low 8 where a byte is. See
[Arithmetic](#arithmetic).

```asm
        ld hl,12345678h ; => 21 78 56
        ld a,12345678h  ; => 3E 78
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

A longer string is not a number. It can be only an argument of a
byte-defining directive such as `db`, which stores one byte for each
character, and it can't be part of an expression there:

```asm
        db "abc",0              ; => 61 62 63 00
        db "ab"+1               ; => error
        dw "ab"                 ; => error
        ld a,"ab"               ; => error
```

Two-character constants, which some assemblers read as a 16-bit number, are
not supported. The error from a directive says what's wrong:

```asm
        dw 'AB'                 ; => error: invalid character constant
        dw 'A'*256+'B'          ; This works instead => 42 41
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

A character's value is its Unicode code unit. Where it's stored in a byte,
only the low 8 bits are kept, so characters up to 255 are their Latin-1
codes, and others are cut off. Strings aren't converted to UTF-8 or to the
TRS-80's character set.

```asm
        db "é"                  ; => E9
        db "€"                  ; => AC
```

### Special symbols

The dollar sign `$` stands for the address of the current line, the address
where the line's first byte goes. It is not the address of the byte being
stored, so every `$` on a line has the same value:

```asm
        org 1234h
        dw $                    ; => 34 12
        dw $,$                  ; => 36 12 36 12
        db 1,2,$                ; => 01 02 3A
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
number instead. See [$ as a prefix or the current address](#as-a-prefix-or-the-current-address).

There are no other special symbols in expressions. The predefined names
`__date__`, `__time__`, `__file__`, and `__line__` work only as arguments of
byte-defining directives. See [Reserved names](#reserved-names).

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

The precedence is the same as in C, with one difference from many assemblers:
the comparisons bind more tightly than `&`, `^`, and `|`, so `3 & 1 == 1` is
`3 & (1 == 1)`, not `(3 & 1) == 1`. Use parentheses when you aren't sure.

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

#### Truth values

The comparison operators and `!` give 1 for true and 0 for false. Anywhere a
condition is tested (`!`, `&&`, `||`, `?:`, and the `if` directive), any
value other than 0 counts as true.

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
logical operators `&&` and `||` don't reduce their result to 0 or 1. For
`&&`, the result is 0 if the left side is 0, and otherwise the value of the
right side. For `||`, it's the left side if that isn't 0, and otherwise the
right side. Both sides are always evaluated.

```asm
        db 1&&2                 ; => 02
        db 3&&0                 ; => 00
        db 0&&5                 ; => 00
        db 0||5                 ; => 05
        db 2||5                 ; => 02
        db 0||0                 ; => 00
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
        db 1?10                 ; => error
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

There is no word form of `~` or `!`; `not` is not an operator.

```asm
        db not 1                ; => error
```

#### Division

The division operator `/` discards the fraction, rounding toward zero. The
remainder operator `%` (or `mod`) takes the sign of the left side. Division
and remainder by zero don't give an error: the result is 0.

```asm
        db 7/2                  ; => 03
        db -7/2                 ; => FD
        db 7%4                  ; => 03
        db 7 mod 4              ; => 03
        db -7%3                 ; => FF
        db 7/0                  ; => 00
        db 7%0                  ; => 00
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

Square brackets aren't supported:

```asm
        db [1+2]*3              ; => error
```

There is one catch. In an instruction that has a memory form, an operand
that starts with `(` is read as a memory reference, and it must end with the
matching `)`. So `ld a,(1+2)` loads from address 3, and `ld a,(1+2)*3` is an
error, not a multiplication. To get around it, put something in front of the
parenthesis, or reorder the terms:

```asm
        ld a,(1+2)              ; Memory reference => 3A 03 00
        ld a,((1+2)*3)          ; Also a memory reference => 3A 09 00
        ld a,(1+2)*3            ; => error
        ld a,3*(1+2)            ; => 3E 09
        ld a,+(1+2)*3           ; => 3E 09
        ld a,0+(1+2)*3          ; => 3E 09
        ld a,(ix+1)*2           ; => error
```

The same rule applies to the index registers: `(ix+1)` is `ix` with a
displacement, and an expression that follows the closing parenthesis is an
error, as above. Directives such as `db` and `dw` aren't instructions, so
they don't have this problem.

### Arithmetic

Expression values are signed numbers with more than 16 bits. The results of
`+`, `-`, `*`, `/`, and `%` can be as big as a 53-bit integer. The bitwise
and shift operators (`&`, `|`, `^`, `~`, `<<`, and `>>`) work on 32-bit
signed values, so bits above bit 31 are lost and the result can be negative.
The right shift copies the sign bit:

```asm
        dw 65535*65535          ; Low 16 bits of 0FFFE0001h => 01 00
        db -8>>1                ; Arithmetic shift, -4 => FC
        db -1>>7                ; => FF
        dw 1<<15                ; => 00 80
        dw 1<<16                ; => 00 00
```

Only the low bits of the shift count are used (the count is taken modulo 32),
so shifting by 32 doesn't shift at all:

```asm
        dw 1<<32                ; => 01 00
        dw 1<<33                ; => 02 00
```

The value of the whole expression is cut down to fit where it's stored. A
byte keeps the low 8 bits, a word the low 16, and neither gives an error when
the value is bigger or negative. A negative number is stored in two's
complement:

```asm
        db 255+1                ; => 00
        db 256                  ; => 00
        db 300                  ; => 2C
        db -1                   ; => FF
        db -128                 ; => 80
        db -129                 ; => 7F
        dw 65536                ; => 00 00
        dw -1                   ; => FF FF
        ld a,300                ; => 3E 2C
        ld hl,65537             ; => 21 01 00
        jp -1                   ; => C3 FF FF
        out (300),a             ; => D3 2C
        ld (ix+5),300           ; => DD 36 05 2C
        ld a,(ix+200)           ; => DD 7E C8
        ld a,(ix-129)           ; => DD 7E 7F
```

An index displacement must start with `+` or `-` (or be absent, as in
`(ix)`):

```asm
        ld a,(ix)               ; => DD 7E 00
        ld a,(ix+1+2)           ; => DD 7E 03
        ld a,(ix-1)             ; => DD 7E FF
        ld a,(ix 5)             ; => error
```

The relative jumps, `jr` and `djnz`, take the address of the target, not the
offset. The assembler subtracts the address after the instruction. The offset
must be from -128 to 127, and if it's out of range, you get an error that
says by how many bytes it missed. For `jr`, the message also suggests `jp`.
The check is made in the second pass, once all the addresses are known.

```asm
        org 100h
        jr $+2                  ; Offset 0 => 18 00
        jr $+129                ; Offset 127, the farthest forward => 18 7F
        jr $-126                ; Offset -128, the farthest back => 18 80
        jr $+130                ; => error: too far by 1 byte
        jr $-127                ; => error: too far by 1 byte
        jr nz,$+300             ; => error: use jp
        djnz $+300              ; => error: too far
```

The operand of `im`, `bit`, `res`, and `set` has to be one of the values
the instruction allows. The expression is worked out first, and then checked:

```asm
        im 1                    ; => ED 56
        im 1+1                  ; => ED 5E
        im 3                    ; => error: not a valid value
        bit 2+1,a               ; => CB 5F
        bit 8,a                 ; => error: not a valid value
```

### Forward references

A symbol can be used before the line that defines it. The assembler makes two
passes. In the first, it finds where each label is and what each constant is
worth. In the second, it generates the bytes, now knowing every symbol. So
instruction operands and data directives can use symbols defined anywhere
later in the file, and a constant can be defined in terms of another one
defined even later:

```asm
        ld hl,table             ; => 21 08 00
        jp table                ; => C3 08 00
        db limit                ; => 07
total   equ limit+1             ; => nothing
        db total                ; => 08
table:  nop
limit   equ 7
```

A symbol that is never defined is an error in the second pass, on every line
that uses it:

```asm
        ld a,nothing            ; => error: unknown identifier
        db 5+nothing            ; => error: unknown identifier
```

In the first pass, a symbol that isn't defined yet has the value 0. That
doesn't matter for an operand, since the second pass fixes it. It does matter
for the directives that decide how much space something takes or where the
next line goes, because the first pass has to get those right. These read
their value in the first pass:

* `org`, whose value is the address of the following lines.
* `ds` (`defs`, `.block`, and others), whose value is a byte count.
* `align`, whose value is the boundary.
* `if` (and `cond`), whose value picks which lines are assembled.

Define the symbols you give to those directives before the directive. Using
a later definition gives a wrong value in the first pass, which can move
every address after it, and any reference to a label made before that point
keeps the first pass's address. `align` with a value that isn't defined yet is
an error:

```asm
        align boundary          ; => error
boundary equ 16
```

When the symbol is defined first, there's no problem:

```asm
count   equ 3
        ds count                ; => nothing
        ds count,0ffh           ; => FF FF FF
        align 8                 ; => nothing
```

A symbol that's assigned more than once with `defl` or `=` has the latest
value at each point. It can't be used before its first definition:

```asm
val     defl 1                  ; => nothing
        db val                  ; => 01
val     defl 2                  ; => nothing
        db val                  ; => 02
        db val+1                ; => 03
val     = val+1                 ; => nothing
        db val                  ; => 03
        db early                ; => error: not yet defined
early   defl 5                  ; => nothing
early   defl 6                  ; => nothing
```

The assembler ignores every line after an `end` directive, so the entry
address of `end` can't be a label that is defined after it:

```asm
        nop                     ; => 00
        end start               ; => error: unknown identifier
start:  nop
```
