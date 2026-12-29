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
Barden's book on it ("More TRS-80 Assembly-Language Programming"), the Level
II ROM manual, and running the disk version of Radio Shack's Series I
Editor/Assembler 1.0 to compare its bytes with these. EDTASM has only a
handful of directives (`ORG`, `END`, `EQU`, `DEFL`, `DEFB`, `DEFW`, `DEFM`,
and `DEFS`), and they all work here unchanged.

`trs80-tool asm` reads a source file that EDTASM saved, with its line
numbers, and assembles it in [EDTASM mode](#edtasm-mode), which takes care of
most of this table. The IDE doesn't have EDTASM mode.

| EDTASM feature | What to do here |
| --- | --- |
| Line numbers at the start of each source line (listings show five digits) | Change: delete them, or assemble the file that EDTASM saved with `trs80-tool asm`, which skips them. See [Line numbers](#line-numbers). |
| `<` in expressions, which shifts | Assembles differently, except in EDTASM mode: here `<` is "less than". Change to `shl` or `shr`. |
| Expressions evaluated strictly left to right | Assembles differently, except in EDTASM mode: here operators have [precedence](#operators). Add parentheses. |
| `*GET NAME/EXT` and `*LIST ON` or `OFF`, in the first column | Works as it is: `*GET` finds `NAME.EXT`, or `NAME.ASM` for a name with no extension. See [Including files](#including-files). |
| Names with `@` or `$`, such as `@KEY` and `KFLAG$` | Works as it is. See [Symbols](#symbols). |
| Assembling with the `A` command and its `/NO`, `/WE`, and `/LP` switches, with the object file written to cassette | Not needed: the IDE assembles as you type. Use File > Export > Cassette Program (.cas) or Diskette Program (.cmd). See [Exporting](#exporting). |

Without EDTASM mode, if your source has `1<3` and it meant "shift 1 left 3
times", the line assembles without an error but loads 1, not 8. In the same
way, EDTASM reads `2+3*4` as 20, and this assembler as 14.

```asm
        ld a,1<3        ; The comparison => 3E 01
        ld a,1 shl 3    ; The shift => 3E 08
        ld a,2+3*4      ; Precedence => 3E 0E
        ld a,(2+3)*4    ; EDTASM's order => 3E 14
```

#### EDTASM mode

`trs80-tool asm --edtasm` reads the source as EDTASM read it, and as its
relatives EDAS and MRAS, Misosys's assemblers for the TRS-80, did. It's
on without the option for a file that EDTASM or Zeus saved. Several of its rules give different bytes from
the same text without it:

* Expressions are evaluated strictly left to right, so `2+3*4` is 20. The
  exceptions are the word operators `and`, `or`, and `xor`, `=`, `&&`, `||`,
  and `?:`, which keep their usual lower precedence, and `~` and `not`, which
  apply to everything after them up to one of those.
* `<` shifts left, or right if the count is negative, as in `TABLE<-8`.
* `!` is a bitwise or.
* MRAS's operators, `.AND.`, `.OR.`, `.XOR.`, `.NOT.`, `.MOD.`, `.SHL.`,
  `.SHR.`, `.EQ.`, `.NE.`, `.LT.`, `.LE.`, `.GT.`, `.GE.`, `.LOW.`, and
  `.HIGH.`, are operators even with no spaces around them, as in `A.OR.B`.
* A comparison or logical operator gives -1 for true, not 1.
* A name can have a `?` after the first character, as in `FD?C`. With spaces
  around it, `?` is still the [conditional operator](#operators).
* `$BEEF` is a name, not a hex number, since EDTASM writes hex as `0BEEFH`. A
  lone `$` is still the current address.
* An index offset from 128 to 255 is the signed byte it's written as, so
  `(IX+0C0H)` is `(IX-64)`.
* `hi` and `lo` are names, not operators. `high` and `low` are still operators.
* `list` takes `on` or `off`.
* After each `*MOD`, a `?` in a name stands for a letter: `A` after the first,
  then `B`, and so on, so that each module can have its own `LOOP?`.
* An `end` in an included file ends only that file.
* A value that doesn't fit in a byte or a word is cut to its low bits, without
  an error, as EDTASM did: `DEFB 300` is `2C`. A long, three-byte value, or index
  offset that doesn't fit is still an error.
* A macro call can leave out the last arguments, and `%%` in the body is the
  number of arguments given (see [Calling a macro](#calling-a-macro)).
* `com` puts a copyright notice into the `.cmd` file (see [COM](#com)).

```asm edtasm
        db 2+3*4        ; Left to right => 14
        db 1<3          ; Shift left => 08
        dw 1234h<-8     ; Shift right => 12 00
        db 5!2          ; Bitwise or => 07
        db 6.AND.3      ; => 02
        dw 1=1          ; True is -1 => FF FF
        db ~1+1         ; Not of 1+1 => FD
FD?C    equ 0E4H        ; => nothing
        in a,(FD?C)     ; => DB E4
        db 1 ? 2 : 3    ; => 02
$BEEF   equ 5           ; => nothing
        ld hl,$BEEF     ; A name, not hex => 21 05 00
        ld a,(ix+0C0H)  ; => DD 7E C0
hi      equ 1000h       ; => nothing
        ld hl,hi+1      ; A name => 21 01 10
        list off        ; => nothing
        list on         ; => nothing
*MOD                    ; => nothing
LOOP?   djnz LOOP?      ; LOOPA => 10 FE
```

EDTASM mode doesn't have relocatable output.

Microsoft's Editor/Assembler Plus (EDTASM-PLUS) isn't supported. It orders
its operators neither left to right nor like this assembler. From highest
to lowest:

1. `<`
2. `*`, `/`, `.MOD.`, and `.DIV.`
3. `&` and `.AND.`
4. `.OR.`
5. `+` and `-`
6. `.EQU.` and `.NEQ.`

So `3+4&1` is 3 there, but 1 here in either mode. Its source files look like
EDTASM's, so `trs80-tool asm` assembles them in EDTASM mode. Add parentheses
to any expression that mixes operators, and compare the bytes.

Disk-based EDTASM (the Disk Assembler, with macros) has more directives. See
the next section.

### M80

M80 is Microsoft's MACRO-80, a macro assembler for CP/M and the TRS-80 that
Barden's book calls the Disk Assembler. It has relocatable modules, a loader
named L80, macros, and conditional assembly, and it reads source files named
`/MAC` (or `.MAC`). The facts below are from its manual, and from running the
CP/M version of M80 3.4 to compare its bytes with these.

#### M80 expressions

M80 gives some expressions a different value, usually without an error in either
assembler, so look for these first:

| M80 feature | What to do here |
| --- | --- |
| Comparisons that give -1 (`0FFFFH`) for true | Assembles differently: true is 1 here. `if` works the same, but not arithmetic on the result, as in `(x eq y) and 5`. Negate the comparison: `-(x eq y) and 5`. See [Truth values](#truth-values). |
| `SHL` and `SHR` with the precedence of `*` | Assembles differently: here `+` and `-` bind tighter than the shifts. Add parentheses. See [Operators](#operators). |
| `NOT` with a lower precedence than the comparisons | Assembles differently: here it binds tighter than any binary operator. Change `not a eq b` to `!(a eq b)`. Change `not (a eq b)` too, since `not` inverts bits and true is 1, so `not (1 eq 1)` is -2, which counts as true. |
| `OR` and `XOR` with the same precedence | Assembles differently: here `xor` binds tighter. Add parentheses. |
| `EQ` and `NE` with the same precedence as `LT`, `LE`, `GT`, and `GE` | Assembles differently: here the last four bind tighter. Add parentheses. |
| A two-character constant, with the first character in the high byte | Assembles differently in `dw` and in instructions such as `ld hl,'AB'`: here the first character is in the low byte. Swap the characters. See [Characters and strings](#characters-and-strings). |
| 16-bit arithmetic, with signed division and unsigned comparisons | Assembles differently: numbers here have more than 16 bits, so `0ffffh/2` is `7FFFh`, not 0, and `-1 lt 1` is true. See [Arithmetic](#arithmetic). |
| `X'1F'` for hex | Change to `1fh`. |
| `.RADIX` | Not supported. Add a suffix to each number, such as `h`. See [Numbers](#numbers). |
| `TYPE`, `NUL` | Not supported. |

```asm
        dw 2 eq 2       ; Not FF FF as in M80 => 01 00
        db (2 eq 2) and 6       ; Not 6 as in M80 => 00
        db -(2 eq 2) and 6      ; => 06
        db 1+2 shl 1    ; Not 5 as in M80 => 06
        db 1+(2 shl 1)  ; => 05
        db not 1 eq 2   ; Not FF as in M80 => 00
        db !(1 eq 2)    ; => 01
        db not (1 eq 1) ; Not 0 as in M80 => FE
        db !(1 eq 1)    ; => 00
        db 1 or 1 xor 1 ; Not 0 as in M80 => 01
        db (1 or 1) xor 1       ; => 00
        db 3 eq 2 lt 1  ; Not FF as in M80 => 00
        ld hl,'AB'      ; Not 21 42 41 as in M80 => 21 41 42
        ld hl,'BA'      ; => 21 42 41
        dw 0ffffh/2     ; Not 0 as in M80 => FF 7F
        dw -1 lt 1      ; Not 0 as in M80 => 01 00
        db X'1F'        ; => error
        .radix 16       ; => error
        db type 1       ; => error
        if nul 1        ; => error
        endif
```

#### M80 statements and directives

| M80 feature | What to do here |
| --- | --- |
| Labels can be indented | Change: labels must start in column 1. See [Line structure](#line-structure). |
| Only the first six characters of a name count | Change: here the whole name counts, so a program that spells a name two ways after the sixth character gets an error for an unknown identifier. |
| `?` in a name | Not supported. Rename it. |
| An expression alone on a line, which is a `DB` | Change: put `db` in front. |
| `INCLUDE`, `$INCLUDE`, and `MACLIB` | Change to `include` with the file's extension, which is `.mac` in M80 if it's left out. See [Including files](#including-files). |
| `IFT` | Change to `if`. |
| `IFE`, `IFF` | Change to `if !(...)`. |
| `IF1`, `IF2` (true on that pass) | Not supported. Delete the `if1` or `if2` and its `endif`. If they only hold a `.printx` message, delete that too. |
| `IFB`, `IFNB`, `IFIDN`, `IFDIF` | Not supported. |
| `.PHASE` and `.DEPHASE` | Not supported. There is no way to assemble code for an address other than the one where it's stored. |
| `ENTRY`, `PUBLIC`, `GLOBAL`, `EXT`, `EXTRN`, `EXTERNAL`, `NAME##`, `.REQUEST` | Not supported: this assembler makes one program and has no linker. Delete them (`NAME##` becomes `NAME`) and put the code in one file (see [The IDE has only one file](#the-ide-has-only-one-file)). `NAME::` works, as a plain label. |
| `ASEG`, `CSEG`, `DSEG`, `COMMON` | Not supported. Delete them and use `org`. |
| Relocatable object modules, and the loader's `-P`, `-N`, and `-E` commands (`/P`, `/N`, and `/E` on CP/M) | Not supported. The output is at the addresses you give with `org`, and the entry address is the operand of `end`. |
| `.8080`, and 8080 mnemonics | Not supported. Translate the source to Z80 mnemonics. |
| `.Z80` | Not supported. Delete it. |
| `.COMMENT`, `.PRINTX` | Not supported. Delete them, and use `;` for comments. |
| `.XLIST`, `.LALL`, `.SALL`, `.XALL`, `.SFCOND`, `.LFCOND`, `.TFCOND`, `.CREF`, `.XCREF`, `$TITLE` | Not supported. They only affect listings, so delete them. |

To combine several modules, `#include` them into one program in the
order of the load commands, with `trs80-tool` (the IDE can't include files).

```asm
  here: nop             ; => error
counter1: nop           ; => 00
        jp counter2     ; => error: unknown identifier "counter2"
a?b:    nop             ; => error
        5               ; => error
        $include x      ; => error
        ift 1           ; => error
        ife 0           ; => error
        iff 0           ; => error
        if !(0)
        nop             ; => 00
        endif
        if1             ; => error
        if2             ; => error
        ifb <>          ; => error
        ifnb <x>        ; => error
        ifidn <x>,<x>   ; => error
        ifdif <x>,<y>   ; => error
        .phase 100h     ; => error
        .dephase        ; => error
        entry start     ; => error
        public start    ; => error
        global start    ; => error
        ext print       ; => error
        extrn print     ; => error
        external print  ; => error
        call print##    ; => error
        .request lib    ; => error
start:: nop             ; => 00
        aseg            ; => error
        cseg            ; => error
        dseg            ; => error
        common /x/      ; => error
        .8080           ; => error
        .z80            ; => error
        .comment !      ; => error
        .printx !hi!    ; => error
        .xlist          ; => error
        .lall           ; => error
        .sall           ; => error
        .xall           ; => error
        .sfcond         ; => error
        .lfcond         ; => error
        .tfcond         ; => error
        .cref           ; => error
        .xcref          ; => error
$title('x')             ; => error
```

#### M80 macros

| M80 feature | What to do here |
| --- | --- |
| `MACRO` and `ENDM`, with dummy parameters | Change: put a tag before each use of a parameter in the body, `\name`, or `&name` when the macro's name is the label. A bare name isn't replaced. See [Parameters and tags](#parameters-and-tags). |
| A call with fewer or more arguments than parameters | Change: here the numbers must match. Write `<>` for each missing argument, and delete the extra ones. See [Calling a macro](#calling-a-macro). |
| `%` before an argument, to pass its value, and `!` before a character, to pass it as it is | Not supported. |
| `LOCAL` | Change: declare the labels as `?name` parameters, after the first ordinary one. See [Labels in macros](#labels-in-macros). |
| `EXITM` | Not supported. Structure the macro with `if`, `else`, and `endif`. |
| `REPT`, `IRP`, `IRPC` | Not supported. Write the lines out, or call a macro several times. |

```asm
plain   macro char
        ld a,char
        endm
        plain 5         ; A bare name isn't replaced => error
tagged  macro char
        ld a,&char
        endm
        tagged 5        ; => 3E 05
        tagged          ; => error
        tagged 5,6      ; => error
        tagged %5       ; => error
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
        irpc x,12       ; => error
```

### zmac

zmac is George Phillips' assembler, and the source of most modern Z80 code for
the TRS-80. Its manual is at https://48k.ca/zmac.html. The tables follow
the manual's own sections, and list the zmac directives and syntax that
differ here, as zmac accepts them when run without options.

zmac's spellings of the undocumented instructions, such as `sl1` and `hx`, and
its short forms, such as `add b` and `jp hl`, are listed in the [zmac syntax
variants](#the-zmac-syntax-variants) table in the chapter on instructions.

#### Syntax and numbers

| zmac feature | What to do here |
| --- | --- |
| 8080 mnemonics as values, as in `mvi a,xra` | Change to the Z80 mnemonic, `xor`. Z80 mnemonics have zmac's values. See [Mnemonics as values](#mnemonics-as-values). |
| Labels can be indented | Change: labels must start in column 1, and mnemonics must be indented. See [Line structure](#line-structure). |
| Label characters: letters, digits, `$`, `.`, `?`, `@`, and `_`, up to 40 of them | Change: `?` isn't allowed, except in [EDTASM mode](#edtasm-mode), and a name can start with `$` only if the rest isn't a hex number. There is no length limit. See [Symbols](#symbols). |
| A name such as `$FCB` is a hex constant unless defined as a label | Not supported: it's always a number, except in EDTASM mode, where it's always a name. |
| A trailing `'` on an identifier is ignored (as in `(hl')`) | Not supported. Remove the apostrophe. See [Alternate registers](#alternate-registers). |

```asm
    indented: nop       ; => error
a?b:    nop             ; => error
a@b:    nop             ; => 00
a$b:    nop             ; => 00
a.b:    nop             ; => 00
        db xra          ; => error
        ld a,(hl')      ; => error
```

#### Data and symbols

| zmac feature | What to do here |
| --- | --- |
| A register alias, `name equ hl` | Not supported. Register names can't be used as symbols. See [Reserved names](#reserved-names). |
| `extern`, `ext`, `extrn`, `public`, `global`, `entry` (only meaningful for `.rel` output) | Not supported. Delete them. |

```asm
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
| `comment X` (ignore text up to the next X) | Not supported. Use `;` on each line, or a skipped `if 0` block. |
| `sett`, `tstate`, `setocf` | Not supported. |
| `8080`, `z80`, `z180` | Not supported. The assembler takes only Z80 mnemonics, so 8080 source needs translating. |
| `jperror`, `jrpromote` | Not supported. A `jr` that is out of range is an error: change it to `jp`. See [Relative jump range](#relative-jump-range). |
| `rsym` (read the symbols of another program) | Not supported. `#include` the other program's `equ` lines instead. |

```asm
        phase 8000h     ; => error
        dephase         ; => error
        common /x/      ; => error
        comment !       ; => error
        sett 0          ; => error
        tstate 0        ; => error
        setocf 0        ; => error
        8080            ; => error
        z80             ; => error
        z180            ; => error
        jperror 1       ; => error
        jrpromote 1     ; => error
        rsym x.sym      ; => error: rsym isn't supported
```

#### Cycle counting, macros, and expressions

| zmac feature | What to do here |
| --- | --- |
| `t()`, `tilo()`, `tihi()`, `ocf()` timing functions | Not supported. The IDE's Show Timing view shows the timing of each instruction. See [Timing](#timing). |
| `macro` and `endm`, with parameters named in the body | Change: put a tag before each use of a parameter (`\name`, or `&name` when the macro's name is the label). See [Parameters and tags](#parameters-and-tags). |
| Local labels in a macro, written with `?` | Change: declare them as `?name` parameters after an ordinary parameter. See [Labels in macros](#labels-in-macros). |
| `local` (the M80 form) | Change to `?name` parameters. |
| `exitm`, `nul`, `rept`, `irp`, `irpc` | Not supported. |
| MRAS dot operators, such as `.and.` | Change to `and`, or use [EDTASM mode](#edtasm-mode). |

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
        ld a,1 .and. 3  ; => error
        ld a,1 and 3    ; => 3E 01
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
| `.local`, `.endlocal` | Change to `#local` and `#endlocal`. |
| `defs`, `ds`, `.ds`, `.block`, `.blkb` without a fill value | Assembles differently: zasm writes zeros (FFh for `#target rom`). Here no bytes are written, and the addresses are skipped. Add the fill value, as in `ds n,0`. See [DEFS](#defs). |
| A macro parameter used without a tag | Change: here each use of a parameter needs a tag. See [Parameters and tags](#parameters-and-tags). |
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
columns. (`trs80-tool asm` skips the line numbers in a file that EDTASM saved.) A number in front of a line makes the line an error, since it's taken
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
-128 to 127, except in [EDTASM mode](#edtasm-mode). Write the negative offset. See [Index register
offsets](#index-register-offsets).

#### Expression rules

A few expression rules differ from other assemblers, and they change a result
without an error:

* The comparison operators bind tighter than `&`, `^`, and `|`, as in C,
  but unlike many other assemblers. See [Operators](#operators).
* A `$` followed directly by a word is one word, so write `$ and`,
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
about the operands and not the number. See [Numbers](#numbers).

```asm
        ld a,%1010      ; => error: invalid operands for ld: a,%1010
        ld a,18o        ; => error: found O at end of non-octal number: 18o
```

#### The IDE has only one file

The IDE assembles the program in its editor, and has no other files. A ported
project that is made of several files has to be joined into one source, or
assembled with `trs80-tool`. See [Paths](#paths).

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
* **`phase` and `dephase`** (M80, zmac, zasm): code assembled for one address and
  stored at another, as in a boot sector or an overlay. See [Location, input
  control, and listing](#location-input-control-and-listing).
* **Repeat blocks** (M80, zmac, zasm): `rept`, `irp`, `irpc`, `dup`, and
  `edup`. See [Cycle counting, macros, and
  expressions](#cycle-counting-macros-and-expressions).

The rest are spelling or small features, which the assembler rejects with an
error so you can't miss it: [other CPUs](#location-input-control-and-listing), [zasm's source-level
features](#zasm), and [expression functions](#zasm).
