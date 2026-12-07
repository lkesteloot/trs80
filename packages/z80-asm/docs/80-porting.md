## Porting old code

This assembler aims to accept the union of what past Z80 assemblers took, but
it isn't a clone of any of them. Code written for another assembler often
assembles here after a few changes, and sometimes it assembles without an
error and produces different bytes. This chapter lists, for four common
source assemblers, what works as is, what to change, and what isn't supported
at all, and then gives a checklist for the changes that apply to every port.

The chapter's tables use three answers:

* **Works as is**: the same text gives the same bytes here.
* **Change to ...**: there is an equivalent, spelled differently.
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
complete reference. EDTASM has only a handful of directives, and most of them
work here unchanged.

| EDTASM feature | What to do here |
| --- | --- |
| Line numbers at the start of each source line (listings show five digits) | Change: delete them. See [Line numbers](#line-numbers). |
| Labels start in column 1, no colon; mnemonics don't start in column 1 | Works as is. The colon is optional here. See [Line structure](#line-structure). |
| Labels of one to six characters, not register or flag names | Works as is. Longer labels are allowed here, and register and flag names are still reserved. See [Symbols](#symbols). |
| `;` starts a comment | Works as is. |
| Hex with an `H` suffix, and a leading `0` before a digit `A` to `F` | Works as is. Without the `0`, the word is a symbol. See [Numbers](#numbers). |
| Decimal with no suffix or `D`, octal with `O` | Works as is. |
| `'A'` for a character code | Works as is. See [Characters and strings](#characters-and-strings). |
| `ORG` | Works as is. |
| `END` with an optional entry address | Works as is, if the label is defined above the `end`. See [END](#end). |
| `DEFB`, `DEFW` | Works as is. |
| `DEFM 'text'` | Works as is. It produces the characters and nothing else. |
| `DEFS n` | Works as is. No bytes are written for it. See [DEFS](#defs). |
| `EQU` (a label can be defined once) | Works as is, and a second definition isn't reported. See [EQU](#equ). |
| `DEFL` (a label can be redefined) | Works as is. |
| `$`, the current address | Works as is. |
| `+`, `-`, and `&` in expressions | Works as is. |
| `<` in expressions, which Barden says shifts | Change to `shl` or `shr`. Here `<` is "less than". |
| Assembling with the `A` command and its `/NO`, `/WE`, and `/LP` switches, with the object file written to cassette | Not needed: the IDE assembles as you type. Use File > Export > Cassette Program (.cas) or Diskette Program (.cmd). See [Exporting](#exporting). |
| Source kept in one file in memory | Works as is: the IDE also assembles one file. |

The entries that work as is, in one program, followed by the ones that don't.
A hexadecimal number needs its leading `0` here too, since there's no symbol
named `ffh`. The `<` operator is a comparison: if your source has `1<3` and it
meant "shift 1 left 3 times", the line assembles without an error but loads 1,
not 8. The EDTASM book doesn't say how EDTASM orders its operators, so
parenthesize any expression that mixes several and compare the bytes (see
[Operators](#operators)).

```asm
        org 5200h
start   ld a,'A'        ; => 3E 41
        ld hl,0a000h    ; => 21 00 A0
        ld a,17o        ; => 3E 0F
        ld a,100d       ; => 3E 64
        db 'A'+80h      ; => C1
        defm 'Hi'       ; => 48 69
        defw 1234h      ; => 34 12
        defb 1,2        ; => 01 02
        defs 3          ; => nothing
        ld a,0ffh&0fh   ; => 3E 0F
        ld hl,$+3       ; => 21 18 52
        ld a,ffh        ; Needs the leading 0 => error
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
| Label followed by a colon (the book says most labels have one, but not an `EQU`) | Works as is. |
| `DEFB`, `DEFW`, `DEFS`, `DEFM`, and their `DB`, `DW`, and `DS` short forms | Works as is. |
| `DC` | Change to `db`. The book gives `DC` as a spelling of `DEFM`. Here `dc` is `defs`, and `dc "abc"` is an error. See [`dc` isn't a string directive](#dc-isn-t-a-string-directive). |
| `EQU` and `DEFL` | Works as is. |
| `SET` | Change to `defl` or `=`. `set` is a Z80 instruction here. |
| `ORG` | Works as is. |
| `END` with an entry address | Works as is, if the label is above it. See [END](#end). |
| `IF`, `ELSE`, `ENDIF` | Works as is. See [Conditionals](#conditionals). |
| `MACRO` and `ENDM`, with dummy parameters | Change: put a tag before each use of a parameter in the body, `\name`, or `&name` when the macro's name is the label. A bare name isn't replaced. See [Parameters and tags](#parameters-and-tags). |
| `LOCAL` | Change: declare the labels as `?name` parameters, after the first ordinary one. See [Labels in macros](#labels-in-macros). |
| `EXITM`, `NUL` | Not supported. Structure the macro with `if`, `else`, and `endif`. |
| `REPT`, `IRP` | Not supported. Write the lines out, or call a macro several times. |
| `TITLE` | Change to `.title`, which does nothing. Or delete the line. See [.TITLE](#.title). |
| `SUBTTL`, `PAGE`, `.COMMENT`, and the listing and cross-reference controls | Not supported. Delete the lines, and use `;` for comments. |
| `ENTRY`, `EXT` | Not supported: this assembler makes one program and has no linker. Delete them and put the code in one file (see [The IDE has only one file](#the-ide-has-only-one-file)). |
| `ASEG`, `CSEG`, `DSEG` | Not supported. Delete them and use `org`. |
| Relocatable object modules, and the loader's `-P`, `-N`, and `-E` commands | Not supported. The output is at the addresses you give with `org`, and the entry address is the operand of `end`. |

The directives that work as is, then the ones that change or aren't
supported. To combine several modules, `#include` them into one program in the
order of the load commands, with `trs80-tool` (the IDE can't include files).

```asm
disk    equ 1
        org 5200h
start:  db 1,2          ; => 01 02
        dw 1234h        ; => 34 12
        ds 2,0          ; => 00 00
        defm "Hi"       ; => 48 69
        if disk
        ld a,1          ; => 3E 01
        else
        ld a,2          ; => nothing
        endif
        dc 2,0          ; Reserves, doesn't define text => 00 00
        dc "abc"        ; => error
        db "abc"        ; => 61 62 63
k       set 5           ; => error
k       defl 5          ; => nothing
k       = 6             ; => nothing
        ld a,k          ; => 3E 06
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
the manual's own sections. It lists zmac's directives and syntax, and the
options that change zmac's behavior (`--mras`, `--dri`, `--zmac`) are mentioned
where they matter.

#### Syntax and numbers

| zmac feature | What to do here |
| --- | --- |
| A leading `.` is optional on every pseudo-op | Not supported for most. Only the dotted forms in the [directive table](#directives) exist. `.if`, `.else`, `.endif`, `.end`, `.defb`, `.defw`, and `.defs` are errors: drop the dot. |
| Upper or lower case | Works as is. |
| `;` comments | Works as is. |
| Hex with `h`, `$`, or `0x`; binary with `b`; octal with `o`; decimal with `d` | Works as is. See [Numbers](#numbers). |
| Octal with a `q` suffix | Change to `o`. |
| Two-character strings, `'LH'` (the value is H times 256 plus L) | Not supported. Write `'L'+'H'*256`. |
| Mnemonics as values, as in `mvi a,xra` or `dw ldir` | Not supported. Write the opcode value. |
| A colon after labels is optional | Works as is. |
| Labels can be indented | Change: labels must start in column 1, and mnemonics must be indented. See [Line structure](#line-structure). |
| Label characters: letters, digits, `$`, `.`, `?`, `@`, and `_`, up to 40 of them | Change: only letters, digits, and `_` are allowed, and a `.` only at the start. There is no length limit. See [Symbols](#symbols). |
| `label::` makes a label public | Works as is. It only has a meaning inside a `#local` block here. See [Global symbols inside a scope](#global-symbols-inside-a-scope). |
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
a.b:    nop             ; => error
        ld a,17q        ; => error
        ld a,17o        ; => 3E 0F
        ld hl,'LH'      ; => error
        ld hl,'L'+'H'*256 ; => 21 4C 48
        dw ldir         ; => error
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
| `defb`, `db`, `defm`, `dm` | Works as is. |
| `text`, `ascii`, `byte` for `defb` | Change to `.text`, `.ascii`, or `.byte`, or to `db`. |
| `defw`, `dw` | Works as is. |
| `word` | Change to `.word` or `dw`. |
| `def3` and `d3` (three bytes) | Not supported. Write `dw` for the low 16 bits, then `db` for the top byte. |
| `defd` and `dword` (32 bits) | Change to `.long`. |
| `defs`, `ds` (zmac fills with zeros) | Works for the name. Here no bytes are written unless you give a fill: write `ds n,0`. See [DEFS](#defs). |
| `block`, `rmem` | Change to `.block` or `ds`. |
| `dc 'str'` (high bit set on the last character) | Not supported. Write `db "ab","c"+80h`. See [`dc` isn't a string directive](#dc-isn-t-a-string-directive). |
| `dc count,value` | Works as is. |
| `bytes` | Change to `dc` or `ds`. |
| `incbin "file"` | Change to `#insert "file"`. See [Inserting binary files](#inserting-binary-files). |
| `equ` | Works as is. Redefinition isn't an error here, even with a different value. See [EQU](#equ). |
| `defl` and `=` | Works as is. |
| `set` and `aset` for `defl` | Change to `defl` or `=`. |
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
        ds 2            ; No bytes written => nothing
        ds 2,0          ; Bytes written => 00 00
        .block 1,5      ; => 05
        block 1         ; => error
        rmem 1          ; => error
        dc 2,5          ; Same as zmac's dc count,value => 05 05
        bytes 1,5       ; => error
        dc "ab"         ; => error
        db "ab","c"+80h ; => 61 62 E3
        incbin "data.bin"       ; => error
#insert "data.bin"              ; => 41 42 43
```

```asm
k       aset 5          ; => error
k       set 5           ; => error
k       defl 5          ; => nothing
k       = k+1           ; => nothing
        ld a,k          ; => 3E 06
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
| `org` | Works as is. |
| `phase` and `dephase` | Not supported. There is no way to assemble code for an address other than the one where it's stored. |
| `aseg`, `cseg`, `dseg`, `common` | Not supported. Delete them. |
| `end` with an entry address | Works as is, if the label is above the `end`. See [END](#end). |
| `if`, `else`, `endif`, `cond`, `endc` | Works as is. See [Conditionals](#conditionals). |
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
| Local labels in a macro, written with `?` | Works, with a difference: declare them as `?name` parameters after an ordinary parameter. See [Labels in macros](#labels-in-macros). |
| `local` (the M80 form) | Change to `?name` parameters. |
| `#` before a macro parameter (MRAS) | Works as is: `#` is one of the allowed tags. |
| `<...>` to group an argument that has commas | Works as is. See [Calling a macro](#calling-a-macro). |
| `exitm`, `nul`, `rept`, `irp`, `irpc` | Not supported. |
| C-style precedence, so `2+2*3` is 8 | Works as is. See [Operators](#operators). |
| `!`, `~`, `not`, and unary `-` and `+` | Works for all but `not`: write `~`. See [Unary operators](#unary-operators). |
| `*`, `/`, `%`, `mod`, `+`, `-` | Works as is. |
| `<<`, `>>`, `shl`, `shr` | Works as is. |
| `<`, `>`, `<=`, `>=`, `lt`, `gt`, `le`, `ge` | Works as is. |
| `==`, `=`, `!=`, `<>`, `eq`, `ne` | Works as is. |
| `&`, `^`, `\|`, `and`, `xor`, `or` | Works as is. |
| `&&`, `\|\|`, `?:` | Works, but `&&` and `\|\|` don't give exactly 0 or 1. See [Truth values](#truth-values). |
| `low`, `high` | Works as is, and `lo` and `hi` are accepted too. |
| `[` and `]` for grouping | Change to `(` and `)`. |
| MRAS dot operators, such as `.and.` | Change to `and`. |
| MRAS evaluation (strictly left to right, `!` for or, `<` for shift, truth as -1) | Not supported. Expressions here follow the table in [Operators](#operators). |

```asm
        macro put value
        ld a,\value
        endm
        put 5           ; => 3E 05
        macro put2 #value
        ld a,#value
        endm
        put2 6          ; => 3E 06
        macro put3 value
        ld a,value
        endm
        put3 7          ; => error
        macro bytes list
        db \list
        endm
        bytes <1,2>     ; => 01 02
        macro join a, b
        db \a\b
        endm
        join 1,2        ; => 0C
        irpc c,abc      ; => error
        ld a,t(0)       ; => error
        ld a,tilo(0)    ; => error
        ld a,ocf(0)     ; => error
        ld a,2+2*3      ; => 3E 08
        ld a,~0         ; => 3E FF
        ld a,not 0      ; => error
        ld a,10 mod 3   ; => 3E 01
        ld a,1 shl 3    ; => 3E 08
        ld a,3 le 4     ; => 3E 01
        ld a,5 <> 4     ; => 3E 01
        ld a,6 and 3    ; => 3E 02
        ld a,6 xor 3    ; => 3E 05
        ld a,6 or 3     ; => 3E 07
        ld a,hi 1234h   ; => 3E 12
        ld a,[1+2]      ; => error
        ld a,1 .and. 3  ; => error
        ld a,1==1       ; => 3E 01
        ld a,1&&2       ; Not reduced to 1 => 3E 02
```

#### Undocumented instructions and syntax variants

| zmac feature | What to do here |
| --- | --- |
| `sl1 r` | Change to `sll r`. See [Shift left logical (SLL)](#shift-left-logical-sll). |
| `in (c)` and `out (c),0` | Works as is. |
| `in f,(c)` | Change to `in (c)`. |
| `bit`, `set`, `res`, and shifts on `(ix+d)` with a register copy | Works as is. |
| `ixh`, `ixl`, `iyh`, `iyl` | Works as is. |
| `xh`, `xl`, `yh`, `yl`, `hx`, `lx`, `hy`, `ly` | Change to `ixh`, `ixl`, `iyh`, and `iyl`. See [The index register halves](#the-index-register-halves). |
| `pfix` and `pfiy` | Change to `db 0ddh` and `db 0fdh`. |
| `add b` for `add a,b`, and likewise `adc`, `sub`, `sbc`, `and`, `xor`, `or`, and `cp` | Works as is. |
| `jp hl`, `jp ix`, `jp iy` | Works as is. |
| `ex hl,de` and `ex hl,(sp)` | Works as is. |
| `in a,n` and `out n,a` | Works as is. |
| `in r,(bc)` and `out (bc),r` | Works, except when `r` is `c`: write `in c,(c)` and `out (c),c`. |
| `rst 1` through `rst 7` | Not supported. Write `rst 8` through `rst 56` in decimal. See [The RST operand](#the-rst-operand). |
| `rst 38h` and the other hex operands | Not supported. See [The RST operand](#the-rst-operand). |

```asm
        sl1 b           ; => error
        sll b           ; => CB 30
        in (c)          ; => ED 70
        in f,(c)        ; => error
        out (c),0       ; => ED 71
        res 0,(ix+1),b  ; => DD CB 01 80
        ld a,ixh        ; => DD 7C
        ld a,hx         ; => error
        ld a,xh         ; => error
        pfix            ; => error
        db 0ddh         ; => DD
        add b           ; => 80
        jp hl           ; => E9
        ex hl,de        ; => EB
        in b,(bc)       ; => ED 40
        in c,(bc)       ; => error
        out (bc),c      ; => error
        in c,(c)        ; => ED 48
        out (c),c       ; => ED 49
```

The [zmac syntax variants](#the-zmac-syntax-variants) table in the chapter on
instructions has the rest.

### zasm

zasm is Günter Woigk's assembler, which is where this assembler's `#target`,
`#code`, `#local`, `#include`, and `#insert` come from. Its documentation is at
https://k1.spdns.de/Develop/Projects/zasm/Documentation/. Only part of each
directive was borrowed: `#target` is parsed and has no effect, and `#code`
works like `org`.

| zasm feature | What to do here |
| --- | --- |
| `#target bin` and `#target rom` | Works as is. The directive is checked and then ignored. See [#TARGET](#hash-target). |
| `#target ram`, `sna`, `z80`, `tap`, and other targets | Not supported. Use `bin` or delete the line. The output format is chosen at export time. |
| `#code name,start,size` | Works only partly. The start address acts as `org`, and the size and name are ignored. zasm puts every segment directly after the previous one, whatever its start address, so check the layout with several segments. See [#CODE](#hash-code). |
| `#code` flags and `SPACE=` | Not supported: an error. |
| The labels zasm defines for each segment (`name_end`, `name_size`) | Not supported. Define them yourself with `equ`. |
| `#data`, `#end`, `#test` | Not supported. |
| `#if`, `#elif`, `#else`, `#endif` | Change to `if`, `else`, and `endif`. There is no `elif`: nest an `if` inside the `else`. |
| `#define`, `#assert`, `#charset`, `#compress`, `#cpath`, `#cflags` | Not supported. |
| `#include "file"` | Works as is. In the IDE, there are no other files to include. See [#INCLUDE](#hash-include) and [Paths](#paths). |
| `#include library` | Works as is, with trs80-tool only. See [Libraries](#libraries). |
| `include "file"` and `*include "file"` (without the `#`) | Change to `#include "file"`. |
| `#insert "file"` | Works as is. |
| `incbin "file"` | Change to `#insert "file"`. |
| `#local`, `#endlocal` | Works as is. See [Local scopes](#local-scopes). |
| `.local`, `.endlocal` | Change to `#local` and `#endlocal`. |
| `org`, `.org`, `.loc` | Works as is. |
| `defb`, `db`, `.db`, `.byte`, `defw`, `dw`, `.dw`, `.word`, `.long`, `defm`, `dm`, `.dm`, `.text`, `.ascii`, `.asciz`, `defs`, `ds`, `.ds`, `.block`, `.blkb`, `data`, `align`, `.align`, `equ`, `defl`, `=` | Works as is. |
| `set` | Change to `defl` or `=`. |
| `macro`, `.macro`, `endm`, `.endm` | The spellings work. See [Macros](#macros) for how parameters are written here. |
| `if`, `endif`, `end`, `.end` | `if`, `endif`, and `end` work as is. Change `.end` to `end`. |
| `rept`, `.rept`, `dup`, `.dup`, `edup`, `.edup` | Not supported. |
| `.phase` and `.dephase` | Not supported. |
| `.area`, `.globl` | Not supported. |
| `.z80`, `.z180`, `.8080` | Not supported. |
| `{...}` text replacement | Not supported. |
| `%1010` for binary | Change to `0b1010` or `1010b`. See [Numbers](#numbers). |
| `&1234` for hex | Change to `$1234`, `0x1234`, or `1234h`. |
| `"abc"+80h`, an operator on the last character of a string | Not supported. Write `"ab","c"+80h`. |
| Shift and bitwise operators that bind more tightly than `*` and `+`, so `2*3&1` is 2 | Change: add parentheses. Here `*` binds first, so that line is 0. See [Operators](#operators). |
| `hi()`, `lo()` | Works as is (`high` and `low` too). |
| `min()`, `max()`, `sin()`, `cos()`, `opcode()`, `defined()`, `required()`, `target()`, `segment()` | Not supported. Use `?:` for `min` and `max`. |
| `$` for the current address | Works as is. |
| `.` for the current address (old sources), and `$$` | Not supported. Write `$`. |
| Predefined labels `_z80_`, `_z180_`, and `_8080_` | Not supported. |
| `__date__`, `__time__`, `__file__`, `__line__` | Works as is, in `db` and its spellings. See [Predefined strings](#predefined-strings). |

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
#local
t       equ 4           ; => nothing
        ld a,t          ; => 3E 04
#endlocal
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
        db hi(1234h)    ; => 12
        db lo(1234h)    ; => 34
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
not. This is the reverse of assemblers where indentation doesn't matter, and a
bare `nop` or `halt` in the first column is silently lost, as a label. Search
the ported source for mnemonics and directives in the first column, and indent
them. See [Line structure](#line-structure).

#### The RST operand

`rst` takes its operand as a decimal number, 0, 8, 10, 18, 20, 28, 30, or 38,
read as if the digits were hexadecimal. That's the opposite of how most code
writes it, so rewrite each `rst 28h` as `rst 28`, and `rst 10h` as `rst 10`.
See [RST operands](#rst-operands).

#### DEFM, DC, and strings

`defm`, `dm`, `.text`, and `.ascii` are `db` here. They don't set the high bit
of the last character, and they don't add a terminator, so if the original
relied on that, add it yourself. `dc` is a fill (`ds`), not a string. See
[DEFB](#defb) and [`dc` isn't a string directive](#dc-isn-t-a-string-directive).

```asm
        db "hi",0       ; A terminator => 68 69 00
        db "h","i"+80h  ; A high bit => 68 E9
        defm "hi"+80h   ; => error
        dc "hi"         ; => error
```

Strings have no escape sequences, and a character above 255 is cut down to its
low eight bits without an error, so non-ASCII text from a modern editor changes
silently. See [Characters and strings](#characters-and-strings).

#### END and entry addresses

The entry address is the operand of `end`, and the label has to be defined
above the `end`. With no operand, it's the first byte that the source
produces, which isn't always the lowest address. If the original got its load
address from a loader command (the Disk Assembler's loader has a `-P` command
for it) or its entry address from anywhere but `end`, put them in the source as
`org` and `end label`. See [END](#end) and [Entry address and load
address](#entry-address-and-load-address).

#### Forward references in ORG, DS, and IF

The assembler gives no error when `org`, `ds`, `align`, or `if` uses a symbol
that's defined below it, but labels then get the wrong addresses. Move every
`equ` that these directives use to the top of the file. See [Forward
references](#forward-references) and [Forward references in
conditions](#forward-references-in-conditions).

#### Duplicate labels

A label that's defined twice isn't reported, and neither is redefining an `equ`
with another value, so a typo that duplicates a name passes silently. The
original assembler would have flagged these. See [Redefining a
symbol](#redefining-a-symbol).

#### Values aren't range checked

A value too big for a byte or a word is cut down without an error, and negative
values wrap. An out-of-range value in the original is a mistake that only the port
shows, since the original assembler would have rejected it. See
[Arithmetic](#arithmetic) and [Values that aren't
checked](#values-that-aren-t-checked).

#### Expression rules

A few expression rules differ from other assemblers, and they change a result
without an error:

* An instruction operand that starts with `(` is a memory reference, so
  `ld a,(2+3)*4` is an error. Write `ld a,4*(2+3)`. See [Parentheses and
  indirection](#parentheses-and-indirection).
* The comparison operators bind tighter than `&`, `^`, and `|`, as in C. See
  [Operators](#operators).
* `&&` and `||` give one of their operands, not 0 or 1. See [Truth
  values](#truth-values).
* A shift count is taken modulo 32. See [Arithmetic](#arithmetic).
* A `$` followed by a hex digit is a number, so write `$ and`, not `$and`. See
  [Special symbols](#special-symbols).
* A trailing apostrophe on an identifier isn't ignored. See [Alternate
  registers](#alternate-registers).

#### Conditionals, macros, and directives

* A second `else` in one `if` turns the lines back on, with no error. See [Else
  branches](#else-branches).
* An indented `#endinsert` is part of the text, so the insert doesn't end. Start
  it in the first column. See [Inserting text](#inserting-text).
* A macro named like an instruction replaces the instruction, and a macro that
  calls itself by that name doesn't stop: it runs until the assembler is out of
  memory, which in the IDE hangs the tab. Use a different name. See [Defining a
  macro](#defining-a-macro).
* Names of registers and flags can't be macro names or labels, so a one-letter
  macro named `a`, `b`, or `m` can't be called. See [Reserved
  names](#reserved-names).
* A macro's `\` tag can't be written explicitly: `macro foo \x` is an error, and
  a bare `macro foo x` has the `\` tag already. See [Parameters and
  tags](#parameters-and-tags).

```asm
        macro a x
        nop
        endm
        a 1             ; => error
```

#### Misleading messages

The messages are not always about the real problem. A bad number in an `ld`
gives "no variant found for ld", and a bad number in a `dw` gives "syntax
error". When a ported line fails and you can't see why, look at the numbers
and quotes on the line first. One bad `if` or `macro` line also causes more
errors on the lines after it. See [Error messages](#error-messages).

```asm
        ld a,18o        ; => error: no variant found for ld
        dw 18o          ; => error: syntax error
```

#### The IDE has only one file

The IDE assembles the program in its editor, and has no other files. A ported
project that is made of several files has to be joined into one source, or
assembled with `trs80-tool`. Include files from another assembler may also use
`include` without the `#`, or `maclib`, `read`, or `import`, none of which are
accepted here. See [Paths](#paths).

#### Exporting a program with errors

The IDE lets you export while the source has errors, and the file has whatever
bytes were produced, but `trs80-tool asm` refuses to write a file when the
source has any error, so use it for a final check. See
[Exporting](#exporting) and [Error messages](#error-messages).

#### Comparing the bytes

A ported program that assembles may still differ from the original, because of
the rules above. After you port it, compare its bytes with the original's.

The `.bin` export, File > Export > Raw Binary, is memory from address 0 up to
your last byte, so a program at `org 5200h` has 5200h (20992) zero bytes in
front of its code. See [BIN files](#bin-files). To compare it with the
original program's bytes, skip those bytes. With the original's code saved as a
raw file, `cmp` can skip them in the first file:

```text
cmp -i 20992:0 program.bin original.bin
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
* **Two-character constants** (zmac), such as `'AB'`. See [Syntax and
  numbers](#syntax-and-numbers).

The rest are spelling, which the assembler rejects with an error so you can't
miss it, or listing control, which doesn't change the output: [symbol
tests](#location-input-control-and-listing), [other
CPUs](#location-input-control-and-listing), [zasm's source-level
features](#zasm), [expression functions](#zasm), [assignment
shorthand](#data-and-symbols), [undocumented-instruction
spellings](#undocumented-instructions-and-syntax-variants), and `rst 1`
through `rst 7`.
