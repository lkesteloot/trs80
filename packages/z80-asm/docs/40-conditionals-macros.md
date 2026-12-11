## Conditionals and macros

### Conditionals

`if` assembles the lines after it only when its expression is true. The
expression is true when its value isn't zero. The spelling `cond` means the same
as `if`, and `endc` the same as `endif`. The words are case-insensitive. See
[IF](#if), [ELSE](#else), and [ENDIF](#endif) for the short forms.

```asm
    if 1
    ld a,1              ; => 3E 01
    endif
    if 0
    ld a,2              ; => nothing
    endif
    cond 1
    ld a,3              ; => 3E 03
    endc
```

#### What counts as true

A condition is true when its value isn't zero (see [Truth
values](#truth-values)). That includes negative values, values larger than 16
bits, and character constants. Comparisons give 1 or 0, so they can be used
directly:

```asm
    if -1
    db 1                ; => 01
    endif
    if 2
    db 2                ; => 02
    endif
    if 65536
    db 3                ; => 03
    endif
    if "a"
    db 4                ; => 04
    endif
    if 5 > 3
    db 5                ; => 05
    endif
    if 2 == 3
    db 6                ; => nothing
    endif
    if 1 && 0
    db 7                ; => nothing
    endif
```

The expression can use any symbol that has a value by then. A symbol that is
defined as 0, including a label at address 0, is false:

```asm
debug equ 0
verbose equ 1
    if debug
    db 1                ; => nothing
    endif
    if verbose
    db 2                ; => 02
    endif
```

There is no `elif`. Nest an `if` in an `else` instead.

#### Else branches

`else` switches the sense of the innermost open `if`, so that the lines after it
are assembled only if the `if` was false:

```asm
    if 0
    db 1                ; => nothing
    else
    db 2                ; => 02
    endif
```

There is no `elif`. Nest an `if` in an `else` instead.

#### Nesting

Conditionals nest. A nested `if` inside a skipped section is skipped whatever
its expression says, and its `else` can't turn the lines back on:

```asm
    if 1
    if 0
    db 1                ; => nothing
    else
    db 2                ; => 02
    endif
    else
    if 1
    db 3                ; => nothing
    else
    db 4                ; => nothing
    endif
    endif
```

#### Testing whether a symbol is defined

`ifdef name` assembles the lines after it only if `name` is already defined
above it. `ifndef name` is the opposite. The name is a symbol, a label, a
macro, or a predefined symbol. The
operand is exactly one name, and the value of the symbol doesn't matter, so a
symbol defined as 0 counts as defined. `else` and `endif` work as for `if`.

```asm
debug equ 0
    ifdef debug
    db 1                ; => 01
    endif
    ifndef release
    db 2                ; => 02
    endif
```

Only a definition above the line counts, in the current scope or an enclosing
`#local`, never one in a sibling scope. A symbol that's defined below the
`ifdef` reads as not defined, even
though the symbol exists by the end of the assembly:

```asm
    ifdef later
    db 1                ; => nothing
    else
    db 2                ; => 02
    endif
later equ 5
    ifdef later
    db 3                ; => 03
    endif
```

A definition in a section that a false `if` skips doesn't count, since the line
isn't assembled. Asking about a name doesn't count as using it, so `ifdef`
doesn't make [`#include library`](#hash-include) bring in a file for it.

A macro that's defined above counts as defined:

```asm
    macro twice
    endm
    ifdef twice
    db 1                ; => 01
    endif
    ifdef later_macro
    db 2                ; => nothing
    endif
    macro later_macro
    endm
```

#### Comparing two values

`ifeq a,b`, `ifne a,b`, `iflt a,b`, and `ifgt a,b` assemble the lines after
them if `a` equals, doesn't equal, is less than, or is greater than `b`. They
are the same as `if a == b`, `if a != b`, `if a < b`, and `if a > b`, and compare
signed values. They open a conditional that needs an `endif`, can have an
`else`, and follow the same rules for forward references as `if`.

```asm
    ifeq 2+2,4
    db 1                ; => 01
    endif
    ifne 2,2
    db 2                ; => nothing
    endif
    iflt -1,1
    db 3                ; => 03
    else
    db 4                ; => nothing
    endif
    ifgt -1,1
    db 5                ; => nothing
    endif
```

#### Assertions

`assert expression` is an error if the expression is 0. It assembles to no
bytes, and the message is `assertion failed: ` followed by the expression as
written. A forward reference is fine: the check is made once the symbols have
their final values.

```asm
    assert 1            ; => nothing
    assert size == 300  ; => nothing
size equ 300
    assert 2-2          ; => error: assertion failed: 2-2
```

An `assert` in a skipped section isn't checked:

```asm
    if 0
    assert 0            ; => nothing
    endif
```

#### Skipped lines

Lines in a skipped section aren't assembled, so they can contain errors, such as
unknown mnemonics and undefined symbols.

#### Labels on conditional lines

A label on the same line as `if`, `else`, or `endif` is the address of that
line. It belongs to the code around the `if`, not to either branch, so it's
defined whichever branch is taken, unless the whole `if` is in a skipped
section:

```asm
here: if 0
    db 1                ; => nothing
there: else
    db 2                ; => 02
done: endif
    dw here,there,done  ; => 00 00 00 00 01 00
```

#### Forward references in conditions

The assembler reads an `if` in the first pass, when a symbol defined later in
the file still has the value 0 (see [Forward references](#forward-references)).
The first pass also expands the macros and includes in the branch it takes, so
the later passes must take the same branch. If a later pass gets a different
value for the condition, that's an error, and the assembler keeps the first
pass's branch:

```asm
    if later            ; => error: if condition changed after the first pass
    nop                 ; => nothing
    endif
later equ 1
```

Define the symbols that a condition tests above the condition, as in the earlier
examples.

### Macros

A macro is a named piece of source text that you can use like an instruction.
Defining it saves the lines of its body. Using it, with arguments, puts a copy
of the body in the program, with the arguments substituted for the parameter
names, and assembles that. The directives are [MACRO](#macro) and
[ENDM](#endm).

```asm
    macro twice value
    db \value
    db \value
    endm
    twice 7             ; => 07 07
    twice 8             ; => 08 08
```

#### Defining a macro

The name of the macro is the label on the `macro` line, or, if there's no label,
the first operand. The spelling `.macro` is also accepted, and `.endm` for
`endm`. These four forms are equivalent:

```asm
    macro first
    nop
    endm

second macro
    nop
    endm

third: macro
    nop
    .endm

    .macro fourth
    nop
    ENDM

    first               ; => 00
    second              ; => 00
    third               ; => 00
    fourth              ; => 00
```

Names are case-insensitive, both when you define and when you call:

```asm
    macro MixedCase
    nop
    endm
    mixedcase           ; => 00
    MIXEDCASE           ; => 00
```

The body is everything between the `macro` line and its `endm`, taken as plain
text. It isn't checked until the macro is called, so it can contain errors and
refer to symbols that aren't defined yet.

A macro can't have the name of an instruction or of a directive, can't be
defined inside another one, and must be defined before the line that calls it.

A macro can call other macros, as long as they're defined before the call to the
outer one.

```asm
    macro inner
    nop
    endm

    macro outer
    inner
    inner
    endm

    outer               ; => 00 00
```

A macro that calls itself can end the
recursion with an `if` on one of its arguments, because the `if` is evaluated
after each expansion. This example counts down. Note that the argument is pasted as
text, so `3-1` is what the next call sees as its argument, not `2`:

```asm
    macro countdown n
    db \n
    if \n > 0
    countdown \n-1
    endif
    endm

    countdown 3         ; => 03 02 01 00
```

#### Parameters and tags

After the name, a macro can list parameters, separated by commas. In the body, a
parameter name is replaced by the matching argument wherever it appears after a
tag character. The tag is `\` when the name comes after `macro`, and `&` when
the name is the label:

```asm
    macro load_both first, second
    ld a,\first
    ld b,\second
    endm

load_both2 macro first, second
    ld a,&first
    ld b,&second
    endm

    load_both 1,2       ; => 3E 01 06 02
    load_both2 3,4      ; => 3E 03 06 04
```

You can pick another tag by putting it before the first parameter's name. The
tag must be one of these characters:

```text
!  #  $  %  &  .  :  ?  @  \  ^  _  |  ~
```

The character `?` has a special meaning (see [Labels in
macros](#labels-in-macros)). You can write any of the others directly before the
parameter name, except `_`, which has to be separated from the name with a
space (`macro m _ x`), because otherwise `_x` is read as one name. These
examples show each tag. Each is a different macro, so each has its own name:

```asm
    macro tag_bang !x
    ld a,!x
    endm
    macro tag_hash #x
    ld a,#x
    endm
    macro tag_dollar $x
    ld a,$x
    endm
    macro tag_percent %x
    ld a,%x
    endm
    macro tag_amp &x
    ld a,&x
    endm
    macro tag_colon :x
    ld a,:x
    endm
    macro tag_caret ^x
    ld a,^x
    endm
    macro tag_bar |x
    ld a,|x
    endm
    macro tag_tilde ~x
    ld a,~x
    endm
    macro tag_underscore _ x
    ld a,_x
    endm
    macro tag_dot .x
    ld a,.x
    endm
    macro tag_at @x
    ld a,@x
    endm
    macro tag_bs \x
    ld a,\x
    endm
    tag_bang 1          ; => 3E 01
    tag_hash 2          ; => 3E 02
    tag_dollar 3        ; => 3E 03
    tag_percent 4       ; => 3E 04
    tag_amp 5           ; => 3E 05
    tag_colon 6         ; => 3E 06
    tag_caret 7         ; => 3E 07
    tag_bar 8           ; => 3E 08
    tag_tilde 9         ; => 3E 09
    tag_underscore 10   ; => 3E 0A
    tag_dot 11          ; => 3E 0B
    tag_at 12           ; => 3E 0C
    tag_bs 13           ; => 3E 0D
```

Only the first ordinary parameter (not a `?` label parameter, described in
[Labels in macros](#labels-in-macros)) can choose the tag. The other parameters
use it, with or without the tag character repeated. A different tag on a later parameter is an
error.

The substitution looks at the body line by line for the tag character followed by
a parameter name, and replaces it with the argument text. It's a text
substitution, so it happens everywhere on the line: in strings and in comments
too. The name is read as far as it goes (letters, digits, underscores, and periods),
so you can't put more letters right after a parameter name to build a longer
name.
If what follows the tag isn't the name of a parameter, the tag and the text are
left alone:

```asm
    macro show p
    db "\p"             ; also in strings and comments: \p
    db \p
    endm

    show 65             ; => 36 35 41
```

You can paste two arguments next to each other, because each tag starts a new
name:

```asm
    macro pair a, b
    db \a\b             ; db 12
    endm
    pair 1,2            ; => 0C
```

One use of this is to build a label name from an argument, since
the substituted line is read like any other, and a label name can start a line
too:

```asm
    macro make_label name
\name:
    nop
    endm

    make_label spot
    jp spot             ; => C3 00 00
```

Parameter names are case-insensitive, like other names.

#### Calling a macro

The call is the macro's name where an instruction would be, followed by
arguments separated by commas.
Each argument runs to the next comma or to a `;`, with spaces trimmed from both
ends. Other than that the argument isn't looked at, so it can be anything that
makes sense where it's pasted:

```asm
    macro put value
    ld a,\value
    endm
    put 3 + 4           ; => 3E 07
    put 2 * (1 + 2)     ; => 3E 06
```

Two things protect a comma. A quoted string is one argument whatever's in it, and
it's pasted with its quotes. And an argument in `<` and `>` is one argument too,
and is pasted without the angle brackets:

```asm
    macro emit list
    db \list
    endm
    emit "a,b"          ; => 61 2C 62
    emit "a;b"          ; => 61 3B 62
    emit <1,2>          ; => 01 02
    emit 'x'            ; => 78
```

The text in angle brackets can't contain a `>`, so you can't write a
comparison in one.

An argument can be empty, with `<>` or just by leaving it out between commas. It
counts as an argument, and the macro text is pasted with nothing in its place.

In [EDTASM mode](#edtasm-mode), as in MRAS, a call can also leave out the last
arguments, which are then empty, and `%%` in the macro's body is the number of
arguments that the call gave. A macro like this one pushes as many registers
as it's given. Too many arguments is still an error.

```asm edtasm
rpush   macro   #p1,#p2,#p3
        push    #p1
        ifgt    %%,1
        push    #p2
        endif
        ifgt    %%,2
        push    #p3
        endif
        endm
        rpush   bc              ; => C5
        rpush   bc,de           ; => C5 D5
        rpush   bc,de,hl        ; => C5 D5 E5
        rpush   bc,de,hl,af     ; => error: macro got too many arguments (4 instead of 3)
```

#### Labels in macros

If you call a macro twice, a label in its body is defined twice, at two
different addresses. That's an error on the second call, as it would be for any
label (see [Redefining a symbol](#redefining-a-symbol)):

```asm
    macro spin
again:
    jr again
    endm

    spin                ; => 18 FE
    spin                ; => error: again is already defined with a different value
```

To avoid this, give the macro its own unique labels. A parameter with a `?` in
front of its name isn't an argument. Each time the macro is expanded, every use
of `?name` in the body is replaced with a new, unique label, and the same one
within the expansion. These parameters don't count towards the number of
arguments, and they can come anywhere in the list:

```asm
    macro wait #count, ?top
    ld b,#count
?top:
    djnz ?top
    endm

    wait 5              ; => 06 05 10 FE
    wait 9              ; => 06 09 10 FE
```

The macro can have more than one. The first ordinary
parameter still chooses the tag:

```asm
    macro both #n, ?a, ?b
    jp ?b
?a: nop
?b: ld a,#n
    endm

    both 1              ; => C3 04 00 00 3E 01

    macro first_is_label ?top, #n
?top:
    djnz ?top
    db #n
    endm

    first_is_label 7    ; => 10 FE 07
```

The generated labels are named `tmp1`, `tmp2`, and so on, counting from the start
of the assembly. They're ordinary labels, so avoid defining your own labels with
those names.

#### Errors in macros

A macro's body is assembled when it's called, so errors in it show up then. The
error is on the line of the body that has it, and the call line shows the first
error from the expansion, so that you can find it from the source:

```asm
    macro badload v
    ld a,\v
    ld b,
    endm
    badload 1           ; => error: invalid operands for ld: b,
```

