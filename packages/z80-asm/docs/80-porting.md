## Porting old code

This assembler aims to accept the union of what past Z80 assemblers took, but
it isn't a clone of any of them. Code written for another assembler often
assembles here after a few changes, and sometimes it assembles without an
error and produces different bytes. This chapter lists, for four common
source assemblers, what to change and what isn't supported at all, and then
gives a checklist for the changes that apply to every port. A feature that a
table doesn't list works the same here, as far as that assembler's
documentation says.

The chapter's tables use three answers:

* **Change to ...**: there is an equivalent, spelled differently.
* **Assembles differently**: the same text assembles without an error, but
  doesn't give the same bytes. These are the ones to look for first.
* **Not supported**: there's no equivalent, and the entry says how to work
  around it if there's a way.

Every claim about this assembler has an example (in this chapter or another
one) that the manual's test assembles. Claims about the other assemblers come
from their documentation, and are only as complete as it is. If a program
assembles here, compare its bytes with the original's before trusting it. [Comparing the bytes](#comparing-the-bytes) says
how.

### EDTASM

EDTASM is Radio Shack's Editor/Assembler for the Model I and III, a cassette
program that keeps the whole source in memory. The facts below are from
Barden's book on it ("More TRS-80 Assembly-Language Programming") and the
Level II ROM manual, which describe the Editor/Assembler itself but are not a
complete reference. EDTASM has only a handful of directives (`ORG`, `END`,
`EQU`, `DEFL`, `DEFB`, `DEFW`, `DEFM`, and `DEFS`), and they all work here
unchanged.

| EDTASM feature | What to do here |
| --- | --- |
| Line numbers at the start of each source line (listings show five digits) | Change: delete them. See [Line numbers](#line-numbers). |
| `<` in expressions, which Barden says shifts | Assembles differently: here `<` is "less than". Change to `shl` or `shr`. |
| Assembling with the `A` command and its `/NO`, `/WE`, and `/LP` switches, with the object file written to cassette | Not needed: the IDE assembles as you type. Use File > Export > Cassette Program (.cas) or Diskette Program (.cmd). See [Exporting](#exporting). |

If your source has `1<3` and it meant "shift 1 left 3 times", the line
assembles without an error but loads 1, not 8. The EDTASM book doesn't say how EDTASM orders its operators, so
parenthesize any expression that mixes several and compare the bytes (see
[Operators](#operators)).

```asm
        ld a,1<3        ; The comparison => 3E 01
        ld a,1 shl 3    ; The shift => 3E 08
```

Disk-based EDTASM (the Disk Assembler, with macros) has more directives. See
the next section.

### M80

This section covers the macro assembler that Barden's book calls the Disk
Assembler: it has relocatable modules, a loader named L80, macros, and
conditional assembly, and it reads source files named `/MAC`. The TRS-80
disk-format book calls such files Microsoft's MACRO-80 files, which is the name
M80 comes from. Barden's book lists the directives but not their exact rules,
and the M80 reference manual itself wasn't available, so a directive that
the book doesn't mention is not listed here, even if M80 has it.

| M80 feature | What to do here |
| --- | --- |
| `DC` with a string | Assembles differently if the original's `DC` is a spelling of `DEFM`, as the book gives it. Here, as in M80 and zmac, it sets the high bit of the string's last character. If the original's strings don't have that bit set, change to `db`. See [`dc` with a string](#dc-with-a-string). |
| `MACRO` and `ENDM`, with dummy parameters | Change: put a tag before each use of a parameter in the body, `\name`, or `&name` when the macro's name is the label. A bare name isn't replaced. See [Parameters and tags](#parameters-and-tags). |
| `LOCAL` | Change: declare the labels as `?name` parameters, after the first ordinary one. See [Labels in macros](#labels-in-macros). |
| `EXITM`, `NUL` | Not supported. Structure the macro with `if`, `else`, and `endif`. |
| `REPT`, `IRP` | Not supported. Write the lines out, or call a macro several times. |
| `TITLE` | Change to `.title`, which does nothing. Or delete the line. See [.TITLE](#.title). |
| `SUBTTL`, `PAGE`, `.COMMENT`, and the listing and cross-reference controls | Not supported. Delete the lines, and use `;` for comments. |
| `ENTRY`, `EXT` | Not supported: this assembler makes one program and has no linker. Delete them and put the code in one file (see [The IDE has only one file](#the-ide-has-only-one-file)). |
| `ASEG`, `CSEG`, `DSEG` | Not supported. Delete them and use `org`. |
| Relocatable object modules, and the loader's `-P`, `-N`, and `-E` commands | Not supported. The output is at the addresses you give with `org`, and the entry address is the operand of `end`. |

To combine several modules, `#include` them into one program in the
order of the load commands, with `trs80-tool` (the IDE can't include files).

```asm
        dc "abc"        ; High bit on the last character => 61 62 E3
        db "abc"        ; => 61 62 63
plain   macro char
        ld a,char
        endm
        plain 5         ; A bare name isn't replaced => error
tagged  macro char
        ld a,&char
        endm
        tagged 5        ; => 3E 05
        local top       ; => error
        macro wait #count, ?top
        ld b,#count
?top:
        djnz ?top
        endm
        wait 5          ; => 06 05 10 FE
        wait 6          ; => 06 06 10 FE
        exitm           ; => error
        rept 3          ; => error
        irp x,<1,2>     ; => error
        if nul 1        ; => error
        endif
        title "x"       ; => error
        .title "x"      ; => nothing
        subttl "x"      ; => error
        page            ; => error
        .comment !      ; => error
        entry start     ; => error
        ext print       ; => error
        aseg            ; => error
        cseg            ; => error
        dseg            ; => error
```

### zmac

zmac is George Phillips' assembler, and the source of most modern Z80 code for
the TRS-80. Its manual is at https://48k.ca/zmac.html. The table follows
the manual's own sections. It lists the zmac directives and syntax that
differ here, and the options that change zmac's behavior (`--mras`, `--dri`, `--zmac`) are mentioned
where they matter.

#### Syntax and numbers

| zmac feature | What to do here |
| --- | --- |
| A leading `.` is optional on every pseudo-op | Not supported for most. Only the dotted forms in the [directive table](#directives) exist. `.if`, `.else`, `.endif`, `.end`, `.defb`, `.defw`, and `.defs` are errors: drop the dot. |
| Octal with a `q` suffix | Change to `o`. |
| 8080 mnemonics as values, as in `mvi a,xra` | Change to the Z80 mnemonic, `xor`. Z80 mnemonics have zmac's values. See [Mnemonics as values](#mnemonics-as-values). |
| Labels can be indented | Change: labels must start in column 1, and mnemonics must be indented. See [Line structure](#line-structure). |
| Label characters: letters, digits, `$`, `.`, `?`, `@`, and `_`, up to 40 of them | Change: only letters, digits, `_`, and `.` are allowed. There is no length limit. See [Symbols](#symbols). |
| A name such as `$FCB` is a hex constant unless defined as a label | Not supported: it's always a number. |
| A trailing `'` on an identifier is ignored (as in `(hl')`) | Not supported. Remove the apostrophe. See [Alternate registers](#alternate-registers). |
| `*` in the first column starts a comment (`--dri`) | Change to `;`. |
| `$` ignored inside names (`--zmac` and `--dri`) | Not supported. Remove the `$`. |
| Labels starting with `.` are temporary (`--zmac`), and with `_` are file-local | Not supported. They are ordinary labels, visible everywhere in the file. |

```asm
.loop:  nop             ; => 00
        jr .loop        ; => 18 FD
    indented: nop       ; => error
a?b:    nop             ; => error
a@b:    nop             ; => error
a$b:    nop             ; => error
a.b:    nop             ; => 00
        ld a,17q        ; => error
        ld a,17o        ; => 3E 0F
        db xra          ; => error
        ld a,(hl')      ; => error
* a comment             ; => error
        .if 1           ; => error
        .else           ; => error
        .endif          ; => error
        .defb 1         ; => error
        .defw 1         ; => error
        .defs 1         ; => error
        .end            ; => error
```

#### Data and symbols

| zmac feature | What to do here |
| --- | --- |
| `text`, `ascii`, `byte` for `defb` | Change to `.text`, `.ascii`, or `.byte`, or to `db`. |
| `word` | Change to `.word` or `dw`. |
| `def3` and `d3` (three bytes) | Not supported. Write `dw` for the low 16 bits, then `db` for the top byte. |
| `defd` and `dword` (32 bits) | Change to `.long`. |
| `block`, `rmem` | Change to `.block` or `ds`. |
| `bytes` | Change to `dc` or `ds`. |
| `incbin "file"` | Change to `#insert "file"`. See [Inserting binary files](#inserting-binary-files). |
| `x += 1` and the other `op=` forms | Change to `x = x + 1`. |
| `x++` and `x--` | Change to `x = x + 1` and `x = x - 1`. |
| `min` and `max` directives | Change to the conditional operator: `x equ a<b?a:b`. |
| A register alias, `name equ hl` | Not supported. Register names can't be used as symbols. See [Reserved names](#reserved-names). |
| `*mod` (module names) | Not supported. |
| `extern`, `ext`, `extrn`, `public`, `global`, `entry` (only meaningful for `.rel` output) | Not supported. Delete them. |

```asm file=data.bin
ABC
```

```asm
        .text "a"       ; => 61
        .ascii "a"      ; => 61
        .byte 1         ; => 01
        .word 1         ; => 01 00
        text "a"        ; => error
        ascii "a"       ; => error
        byte 1          ; => error
        word 1          ; => error
        def3 1          ; => error
        d3 1            ; => error
        dw 1234h        ; The low 16 bits of a three-byte value => 34 12
        db 0            ; The top byte => 00
        defd 1          ; => error
        dword 1         ; => error
        .long 1         ; => 01 00 00 00
        .block 1,5      ; => 05
        block 1         ; => error
        rmem 1          ; => error
        dc 1,5          ; => 05
        bytes 1,5       ; => error
        incbin "data.bin"       ; => error
#insert "data.bin"              ; => 41 42 43
```

```asm
n       defl 1
n       += 1            ; => error
n       ++              ; => error
        min foo,1,2     ; => error
lo2     equ 3<5?3:5     ; => nothing
        ld a,lo2        ; => 3E 03
alias   equ hl          ; => error
        extern foo      ; => error
        public foo      ; => error
        global foo      ; => error
        entry foo       ; => error
```

#### Location, input control, and listing

| zmac feature | What to do here |
| --- | --- |
| `phase` and `dephase` | Not supported. There is no way to assemble code for an address other than the one where it's stored. |
| `aseg`, `cseg`, `dseg`, `common` | Not supported. Delete them. |
| `ifdef`, `ifndef` | Not supported. Define the symbol to 0 or 1, and test it with `if` (an undefined symbol is an error, so you can't ask whether one is defined). |
| `ifeq`, `ifne`, `iflt`, `ifgt` | Not supported. Write the comparison in an `if`, as in `if a == b`. |
| `include "file"` (also `read`, `*include`, `*get`; the quotes are optional) | Change to `#include "file"`, with the quotes. In the IDE there are no other files to include. See [#INCLUDE](#hash-include) and [Paths](#paths). |
| `import` (include once) | Not supported. |
| `maclib` | Not supported. Use `#include`. |
| `comment X` (ignore text up to the next X) | Not supported. Use `;` on each line, or a skipped `if 0` block. |
| `assert expr` | Not supported. Use `if`, `error`, and `endif`. See [ERROR](#error). |
| `sett`, `tstate`, `setocf` | Not supported. |
| `8080`, `z80`, `z180` | Not supported. The assembler takes only Z80 mnemonics, so 8080 source needs translating. |
| `jperror`, `jrpromote` | Not supported. A `jr` that is out of range is an error: change it to `jp`. See [Relative jump range](#relative-jump-range). |
| `pragma`, `name`, `rsym`, `wsym` | Not supported. Delete them. |
| `title` | Change to `.title`, or delete it. |
| `eject`, `nolist`, `elist`, `flist`, `glist`, `mlist`, `list`, `space` | Not supported. Delete them. |

The `if` and `error` combination does the job of `assert`. It stops the
assembly when the condition fails, and shows the message on the `error` line.

```asm file=defs.asm
five equ 5
```

```asm
        phase 8000h     ; => error
        dephase         ; => error
        common /x/      ; => error
        ifdef foo       ; => error
        ifndef foo      ; => error
        ifeq 1          ; => error
        ifne 1          ; => error
        iflt 1          ; => error
        ifgt 1          ; => error
        import "x"      ; => error
        maclib x        ; => error
        comment !       ; => error
        assert 1        ; => error
        sett 0          ; => error
        tstate 0        ; => error
        setocf 0        ; => error
        8080            ; => error
        z80             ; => error
        z180            ; => error
        jperror 1       ; => error
        jrpromote 1     ; => error
        pragma x        ; => error
        name x          ; => error
        title "x"       ; => error
        eject           ; => error
        nolist          ; => error
        list            ; => error
        space 1         ; => error
size    equ 300
        if size > 255
        error size does not fit in a byte       ; => error: size does not fit
        endif
        include "defs.asm"      ; => error
        read "defs.asm"         ; => error
#include "defs.asm"
        ld a,five               ; => 3E 05
```

#### Cycle counting, macros, and expressions

| zmac feature | What to do here |
| --- | --- |
| `t()`, `tilo()`, `tihi()`, `ocf()` timing functions | Not supported. The IDE's Show Timing view shows the timing of each instruction. See [Timing](#timing). |
| `macro` and `endm`, with parameters named in the body | Change: put a tag before each use of a parameter (`\name`, or `&name` when the macro's name is the label). See [Parameters and tags](#parameters-and-tags). |
| Local labels in a macro, written with `?` | Change: declare them as `?name` parameters after an ordinary parameter. See [Labels in macros](#labels-in-macros). |
| `local` (the M80 form) | Change to `?name` parameters. |
| `exitm`, `nul`, `rept`, `irp`, `irpc` | Not supported. |
| `not` | Change to `~`. See [Unary operators](#unary-operators). |
| `[` and `]` for grouping | Change to `(` and `)`. |
| MRAS dot operators, such as `.and.` | Change to `and`. |
| MRAS evaluation (strictly left to right, `!` for or, `<` for shift, truth as -1) | Not supported. Expressions here follow the table in [Operators](#operators). |

```asm
        macro put value
        ld a,\value
        endm
        put 5           ; => 3E 05
        macro put3 value
        ld a,value
        endm
        put3 7          ; => error
        irpc c,abc      ; => error
        ld a,t(0)       ; => error
        ld a,tilo(0)    ; => error
        ld a,ocf(0)     ; => error
        ld a,~0         ; => 3E FF
        ld a,not 0      ; => error
        ld a,[1+2]      ; => error
        db (1+2)        ; => 03
        ld a,1 .and. 3  ; => error
        ld a,1 and 3    ; => 3E 01
```

#### Undocumented instructions and syntax variants

zmac's spellings of the undocumented instructions, such as `sl1` and `hx`, and
its short forms, such as `add b` and `jp hl`, work here. The [zmac syntax
variants](#the-zmac-syntax-variants) table in the chapter on instructions
lists them. The one exception:

| zmac feature | What to do here |
| --- | --- |
| `pfix` and `pfiy` | Change to `db 0ddh` and `db 0fdh`. |

```asm
        pfix            ; => error
        db 0ddh         ; => DD
```

### zasm

zasm is Günter Woigk's assembler, which is where this assembler's `#target`,
`#code`, `#local`, `#include`, and `#insert` come from. Its documentation is at
https://k1.spdns.de/Develop/Projects/zasm/Documentation/. Only part of each
directive was borrowed: `#target` only chooses the default fill of `align`,
and `#code` works like `org`.

| zasm feature | What to do here |
| --- | --- |
| `#target bin` and `#target rom` | Accepted, but they only choose the default fill of `align`, which is FFh for `rom`. The output format is chosen at export time. See [#TARGET](#hash-target). |
| `#target ram`, `sna`, `z80`, `tap`, and other targets | Not supported. Use `bin` or delete the line. The output format is chosen at export time. |
| `#code name,start,size` | Assembles differently with more than one segment: zasm puts every segment directly after the previous one, whatever its start address, and here the start address acts as `org`. The size and name are ignored. See [#CODE](#hash-code). |
| `#code` flags and `SPACE=` | Not supported: an error. |
| The labels zasm defines for each segment (`name_end`, `name_size`) | Not supported. Define them yourself with `equ`. |
| `#data`, `#end`, `#test` | Not supported. |
| `#if`, `#elif`, `#else`, `#endif` | Change to `if`, `else`, and `endif`. There is no `elif`: nest an `if` inside the `else`. |
| `#define`, `#assert`, `#charset`, `#compress`, `#cpath`, `#cflags` | Not supported. |
| `include "file"` and `*include "file"` (without the `#`) | Change to `#include "file"`. |
| `incbin "file"` | Change to `#insert "file"`. |
| `.local`, `.endlocal` | Change to `#local` and `#endlocal`. |
| `defs`, `ds`, `.ds`, `.block`, `.blkb` without a fill value | Assembles differently: zasm writes zeros (FFh for `#target rom`). Here no bytes are written, and the addresses are skipped, as in zmac. Add the fill value, as in `ds n,0`. See [DEFS](#defs). |
| A macro parameter used without a tag | Change: here each use of a parameter needs a tag. See [Parameters and tags](#parameters-and-tags). |
| `.end` | Change to `end`. |
| `rept`, `.rept`, `dup`, `.dup`, `edup`, `.edup` | Not supported. |
| `.phase` and `.dephase` | Not supported. |
| `.area`, `.globl` | Not supported. |
| `.z80`, `.z180`, `.8080` | Not supported. |
| `{...}` text replacement | Not supported. |
| `%1010` for binary | Change to `0b1010` or `1010b`. See [Numbers](#numbers). |
| `&1234` for hex | Change to `$1234`, `0x1234`, or `1234h`. |
| `"abc"+80h`, an operator on the last character of a string | Not supported. Write `"ab","c"+80h`. |
| Shift and bitwise operators that bind more tightly than `*` and `+`, so `2*3&1` is 2 | Assembles differently: add parentheses. Here `*` binds first, so that line is 0. See [Operators](#operators). |
| `min()`, `max()`, `sin()`, `cos()`, `opcode()`, `defined()`, `required()`, `target()`, `segment()` | Not supported. Use `?:` for `min` and `max`. |
| `.` for the current address (old sources), and `$$` | Not supported. Write `$`. |
| Predefined labels `_z80_`, `_z180_`, and `_8080_` | Not supported. |

Segments in zasm are placed one after the other. Here `#code` sets the
address, so the segments overlap or leave a gap if the starts aren't
contiguous.

```asm
#target bin             ; => nothing
#target rom             ; => nothing
#target ram             ; => error
#target z80             ; => error
#code CODE,100h         ; => nothing
        jp $            ; => C3 00 01
#code MORE,100h,10h,FLAG=1      ; => error
#code NEXT,200h         ; => nothing
        ld hl,NEXT_end  ; => error
        ld hl,NEXT_size ; => error
```

```asm
#data DATA,0,10         ; => error
#end                    ; => error
#test                   ; => error
#if 1                   ; => error
#elif 1                 ; => error
#define x 1             ; => error
#assert 1               ; => error
#charset ascii          ; => error
#compress               ; => error
#cpath x                ; => error
#cflags x               ; => error
        if 1
        nop             ; => 00
        else
        nop             ; => nothing
        endif
        .local          ; => error
        .endlocal       ; => error
        *include "defs.asm"     ; => error
        .rept 2         ; => error
        dup 2           ; => error
        edup            ; => error
        .area x         ; => error
        .globl x        ; => error
        .phase 100h     ; => error
        .z80            ; => error
        .8080           ; => error
        ld hl,{x}       ; => error
        ld a,%1010      ; => error
        ld a,0b1010     ; => 3E 0A
        ld a,&12        ; => error
        ld a,$12        ; => 3E 12
        db "abc"+80h    ; => error
        db "ab","c"+80h ; => 61 62 E3
        db 2*3&1        ; Not 2 as in zasm => 00
        db 1+2<<1       ; Not 4 as in zasm => 06
        db min(1,2)     ; => error
        db max(1,2)     ; => error
        db defined(x)   ; => error
        db sin(1)       ; => error
        jr .            ; => error
        dw $$           ; => error
        db _z80_        ; => error
        jr $            ; => 18 FE
```

### Porting checklist

These are the checks that apply to every port, in rough order of how often
they bite. Each one is short, and links to the section that explains it.

#### Line numbers

Listings from EDTASM and the Disk Assembler have a line number at the start of
each line (and source files saved by those editors have them in front of each
line). Remove them before pasting the source, along with any address and byte
columns. A number in front of a line makes the line an error, since it's taken
for a label and a label can't start with a digit.

```asm
00100 start ld a,5      ; => error
00110         ld a,5    ; => error
start   ld a,5          ; Without the number => 3E 05
```

#### Columns

A label must start in the first column, and an instruction or directive must
not. This is the reverse of assemblers where indentation doesn't matter. A
mnemonic or directive in the first column is an error, unless a colon follows
it, so the assembler finds these lines for you; indent them. See [Line
structure](#line-structure).

#### DEFM, DC, and strings

`defm`, `dm`, `.text`, and `.ascii` are `db` here. They don't set the high bit
of the last character, and they don't add a terminator, so if the original
relied on that, add it yourself. `dc` with one string does set the high bit of
its last character. See [DEFB](#defb) and [`dc` with a string](#dc-with-a-string).

```asm
        db "hi",0       ; A terminator => 68 69 00
        db "h","i"+80h  ; A high bit => 68 E9
        dc "hi"         ; The same => 68 E9
        defm "hi"+80h   ; => error
```

Strings have no escape sequences, and a character above 255, such as non-ASCII
text from a modern editor, is an error. See [Characters and
strings](#characters-and-strings).

#### END and entry addresses

The entry address is the operand of `end`, and the label has to be defined
above the `end`. With no operand, it's the first byte that the source
produces, which isn't always the lowest address. If the original got its load
address from a loader command (the Disk Assembler's loader has a `-P` command
for it) or its entry address from anywhere but `end`, put them in the source as
`org` and `end label`. See [END](#end) and [Entry address and load
address](#entry-address-and-load-address).

#### Forward references in IF

An `if` whose condition uses a symbol defined below it is an error, unless the
symbol's value is 0. Move the `equ` lines that an `if` tests to the top of the
file. See [Forward references in
conditions](#forward-references-in-conditions). `org`, `ds`, and `align` can
use a later symbol. See [Forward references](#forward-references).

#### Unsigned index offsets

Some assemblers accept an index offset written as an unsigned byte, such as
`(ix+0ffh)` for `(ix-1)`. Here that's an error, since the offset has to be from
-128 to 127. Write the negative offset. See [Index register
offsets](#index-register-offsets).

#### Expression rules

A few expression rules differ from other assemblers, and they change a result
without an error:

* The comparison operators bind tighter than `&`, `^`, and `|`, as in C and
  zmac, but unlike many other assemblers. See [Operators](#operators).
* A `$` followed directly by a word is one word, as in zmac, so write `$ and`,
  not `$and`. See [Special symbols](#special-symbols).
* A trailing apostrophe on an identifier isn't ignored. See [Alternate
  registers](#alternate-registers).

#### Conditionals, macros, and directives

* Some assemblers let a macro replace an instruction by taking its name. Here
  a macro named like an instruction or a directive is an error: give it a
  different name, and call it where the instruction was. See [Calling a
  macro](#calling-a-macro).
* Names of registers and flags can't be macro names or labels, so a one-letter
  macro named `a`, `b`, or `m` is an error. Neither can zmac's names for the
  halves of the index registers, such as `hx` and `xl`. See [Reserved
  names](#reserved-names).

```asm
        macro a x       ; => error: "a" is a register, so it can't be a macro name
        nop
        endm
```

#### Misleading messages

A number in another assembler's syntax may read as something else here, such as `%1010`, which isn't binary, so the message is
about the operands and not the number. See [Error messages](#error-messages)
and [Numbers](#numbers).

```asm
        ld a,%1010      ; => error: invalid operands for ld: a,%1010
        ld a,18o        ; => error: found O at end of non-octal number: 18o
```

#### The IDE has only one file

The IDE assembles the program in its editor, and has no other files. A ported
project that is made of several files has to be joined into one source, or
assembled with `trs80-tool`. Include files from another assembler may also use
`include` without the `#`, or `maclib`, `read`, or `import`, none of which are
accepted here. See [Paths](#paths).

#### Comparing the bytes

A ported program that assembles may still differ from the original, because of
the rules above. After you port it, compare its bytes with the original's.

The `.bin` export, File > Export > Raw Binary, is memory from your first byte
to your last. See [BIN files](#bin-files). With the original's code saved as a
raw file from the same address, `cmp` compares the two:

```text
cmp program.bin original.bin
```

`cmp` prints the offset of the first byte that differs, and notes if one file
ends early. If the original is a `.cmd` file, assemble to `.cmd` as well (with
`trs80-tool asm program.asm program.cmd`) and compare the two files: both hold
the load addresses, so the program's block layout is checked too. The name in
the header comes from the source file's name, so expect it to differ if the
names differ.

For a finer comparison, assemble with `--listing`, which writes each line's
address and bytes, and compare that with the original assembler's listing
line by line. If the program has several blocks, the `.hex` export is another
way to see them, since it records the addresses.

### Features that aren't supported

These features have no equivalent here. Each is in the tables above, with a
workaround if there is one. The ones that change what a program does are the
hard ones:

* **Relocatable output and linking** (M80, zmac): `ENTRY`, `EXT`, `extern`,
  `public`, the segment directives, and the loader. Turn the source into one
  absolute program. See [M80](#m80).
* **`phase` and `dephase`** (zmac, zasm): code assembled for one address and
  stored at another, as in a boot sector or an overlay. See [Location, input
  control, and listing](#location-input-control-and-listing).
* **Repeat blocks** (M80, zmac, zasm): `rept`, `irp`, `irpc`, `dup`, and
  `edup`. See [Cycle counting, macros, and
  expressions](#cycle-counting-macros-and-expressions).

The rest are spelling, which the assembler rejects with an error so you can't
miss it, or listing control, which doesn't change the output: [symbol
tests](#location-input-control-and-listing), [other
CPUs](#location-input-control-and-listing), [zasm's source-level
features](#zasm), [expression functions](#zasm), [assignment
shorthand](#data-and-symbols), and [undocumented-instruction
spellings](#undocumented-instructions-and-syntax-variants).
