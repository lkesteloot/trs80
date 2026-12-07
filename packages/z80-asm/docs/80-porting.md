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
assembles here, compare its bytes with the original's before trusting it. The
last section of the checklist says how.

### EDTASM

EDTASM is Radio Shack's Editor/Assembler for the Model I and III, a cassette
program that keeps the whole source in memory. The facts below are from
Barden's book on it ("More TRS-80 Assembly-Language Programming") and the
Level II ROM manual, which describe the Editor/Assembler itself but are not a
complete reference. EDTASM has only a handful of directives, and most of them
work here unchanged.

| EDTASM feature | What to do here |
| --- | --- |
| Line numbers at the start of each source line (listings show five digits) | Change: delete them. |
| Labels start in column 1, no colon; mnemonics don't start in column 1 | Works as is. The colon is optional here. |
| Labels of one to six characters, not register or flag names | Works as is. Longer labels are allowed here, and register and flag names are still reserved. |
| `;` starts a comment | Works as is. |
| Hex with an `H` suffix, and a leading `0` before a digit `A` to `F` | Works as is. Without the `0`, the word is a symbol. |
| Decimal with no suffix or `D`, octal with `O` | Works as is. |
| `'A'` for a character code | Works as is. |
| `ORG` | Works as is. |
| `END` with an optional entry address | Works as is, if the label is defined above the `end`. |
| `DEFB`, `DEFW` | Works as is. |
| `DEFM 'text'` | Works as is. It produces the characters and nothing else. |
| `DEFS n` | Works as is. No bytes are written for it. |
| `EQU` (a label can be defined once) | Works as is, and a second definition isn't reported. |
| `DEFL` (a label can be redefined) | Works as is. |
| `$`, the current address | Works as is. |
| `+`, `-`, and `&` in expressions | Works as is. |
| `<` in expressions, which Barden says shifts | Change to `shl` or `shr`. Here `<` is "less than". |
| Assembling with the `A` command and its `/NO`, `/WE`, and `/LP` switches, with the object file written to cassette | Not needed: the IDE assembles as you type. Use File > Export > Cassette Program (.cas) or Diskette Program (.cmd). |
| Source kept in one file in memory | Works as is: the IDE also assembles one file. |

Examples of the entries that work as is, in one program:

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
        end start
```

A hexadecimal number needs its leading `0` here too, since otherwise it's a
symbol, and there's no symbol named `ffh`:

```asm
        ld a,ffh        ; => error
```

A line number in front of a line isn't ignored. It is taken for a label, and
a label can't start with a digit:

```asm
00100 start ld a,5      ; => error
```

The `<` operator is a comparison here. If you have `1<3` in your source and it
meant "shift 1 left 3 times", the line assembles without an error but loads
1, not 8:

```asm
        ld a,1<3        ; The comparison => 3E 01
        ld a,1 shl 3    ; The shift => 3E 08
```

See [Operators](#operators) for the full list and the precedence. The
EDTASM book doesn't say how EDTASM orders its operators, so parenthesize
any expression that mixes several and compare the bytes.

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
| `DC` | Change to `db`. The book gives `DC` as a spelling of `DEFM`. Here `dc` is `defs`, and `dc "abc"` is an error. |
| `EQU` and `DEFL` | Works as is. |
| `SET` | Change to `defl` or `=`. |
| `ORG` | Works as is. |
| `END` with an entry address | Works as is, if the label is above it. |
| `IF`, `ELSE`, `ENDIF` | Works as is. |
| `MACRO` and `ENDM`, with dummy parameters | Change: put a tag before each use of a parameter in the body, `\name`, or `&name` when the macro's name is the label. |
| `LOCAL` | Change: declare the labels as `?name` parameters. |
| `EXITM`, `NUL` | Not supported. Structure the macro with `if`, `else`, and `endif`. |
| `REPT`, `IRP` | Not supported. Write the lines out, or call a macro several times. |
| `TITLE` | Change to `.title`, which does nothing. Or delete the line. |
| `SUBTTL`, `PAGE`, `.COMMENT`, and the listing and cross-reference controls | Not supported. Delete the lines, and use `;` for comments. |
| `ENTRY`, `EXT` | Not supported: this assembler makes one program and has no linker. Delete them and put the code in the one file, with `#include` (see below). |
| `ASEG`, `CSEG`, `DSEG` | Not supported. Delete them and use `org`. |
| Relocatable object modules, and the loader's `-P`, `-N`, and `-E` commands | Not supported. The output is at the addresses you give with `org`, and the entry point is the operand of `end`. |

The directives that work as is:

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
        end start
```

`dc` is a fill here, so the string form doesn't work. Write it with `db`:

```asm
        dc 2,0          ; Reserves, doesn't define text => 00 00
        dc "abc"        ; => error
        db "abc"        ; => 61 62 63
```

`set` is a Z80 instruction, so the assembler can't also take it as a
directive. Use `defl` or `=`:

```asm
k       set 5           ; => error
k       defl 5          ; => nothing
k       = 6             ; => nothing
        ld a,k          ; => 3E 06
```

A macro's parameters are replaced only where they have a tag in front. A bare
name in the body isn't touched, and when the macro is called, the line
refers to an undefined symbol:

```asm
plain   macro char
        ld a,char
        endm
        plain 5         ; => error
tagged  macro char
        ld a,&char
        endm
        tagged 5        ; => 3E 05
```

M80's `LOCAL` makes labels in a macro unique to each expansion. Here, declare
them as `?name` parameters after the first ordinary one. See [Labels in
macros](#labels-in-macros).

```asm
        local top       ; => error
        macro wait #count, ?top
        ld b,#count
?top:
        djnz ?top
        endm
        wait 5          ; => 06 05 10 FE
        wait 6          ; => 06 06 10 FE
```

The macro operators and repeat blocks aren't supported:

```asm
        exitm           ; => error
        rept 3          ; => error
        irp x,<1,2>     ; => error
        if nul 1        ; => error
```

The listing, module, and segment directives aren't either. `.title` is
accepted and does nothing, so it can stand in for `title`:

```asm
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

To combine several modules in the IDE, you can't use `#include` (see the
[IDE's single-file limit](#porting-checklist)). With `trs80-tool`, `#include`
the module files into one program in the order of the load commands.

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
| Hex with `h`, `$`, or `0x`; binary with `b`; octal with `o`; decimal with `d` | Works as is. |
| Octal with a `q` suffix | Change to `o`. |
| Two-character strings, `'LH'` (the value is H times 256 plus L) | Not supported. Write `'L'+'H'*256`. |
| Mnemonics as values, as in `mvi a,xra` or `dw ldir` | Not supported. Write the opcode value. |
| A colon after labels is optional | Works as is. |
| Labels can be indented | Change: labels must start in column 1, and mnemonics must be indented. |
| Label characters: letters, digits, `$`, `.`, `?`, `@`, and `_`, up to 40 of them | Change: only letters, digits, and `_` are allowed, and a `.` only at the start. There is no length limit. |
| `label::` makes a label public | Works as is. It only has a meaning inside a `#local` block here. |
| A name such as `$FCB` is a hex constant unless defined as a label | Not supported: it's always a number. |
| A trailing `'` on an identifier is ignored (as in `(hl')`) | Not supported. Remove the apostrophe. |
| `*` in the first column starts a comment (`--dri`) | Change to `;`. |
| `$` ignored inside names (`--zmac` and `--dri`) | Not supported. Remove the `$`. |
| Labels starting with `.` are temporary (`--zmac`), and with `_` are file-local | Not supported. They are ordinary labels. |

Examples. A label indented, and characters that aren't allowed in a label:

```asm
        org 100h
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
```

The dotted forms that exist here are the ones listed in [Directives](#directives).
The other dots aren't accepted:

```asm
        .if 1           ; => error
        .else           ; => error
        .endif          ; => error
        .defb 1         ; => error
        .defw 1         ; => error
        .defs 1         ; => error
        .end            ; => error
```

Labels with a leading `.` are ordinary labels here, visible everywhere in the
file, not temporary ones:

```asm
.loop:  nop             ; => 00
        jr .loop        ; => 18 FD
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
| `defs`, `ds` (zmac fills with zeros) | Works for the name. Here no bytes are written unless you give a fill: write `ds n,0`. |
| `block`, `rmem` | Change to `.block` or `ds`. |
| `dc 'str'` (high bit set on the last character) | Not supported. Write `db "ab","c"+80h`. |
| `dc count,value` | Works as is. |
| `bytes` | Change to `dc` or `ds`. |
| `incbin "file"` | Change to `#insert "file"`. |
| `equ` | Works as is. Redefinition isn't an error here, even with a different value. |
| `defl` and `=` | Works as is. |
| `set` and `aset` for `defl` | Change to `defl` or `=`. |
| `x += 1` and the other `op=` forms | Change to `x = x + 1`. |
| `x++` and `x--` | Change to `x = x + 1` and `x = x - 1`. |
| `min` and `max` directives | Change to the conditional operator: `x equ a<b?a:b`. |
| A register alias, `name equ hl` | Not supported. Register names can't be used as symbols. |
| `*mod` (module names) | Not supported. |
| `extern`, `ext`, `extrn`, `public`, `global`, `entry` (only meaningful for `.rel` output) | Not supported. Delete them. |

Three-byte and 32-bit data, and the name changes:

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
```

Reserving space, in all its zmac spellings:

```asm
        ds 2            ; No bytes written => nothing
        ds 2,0          ; Bytes written => 00 00
        .block 1,5      ; => 05
        block 1         ; => error
        rmem 1          ; => error
        dc 2,5          ; Same as zmac's dc count,value => 05 05
        bytes 1,5       ; => error
        dc "ab"         ; => error
        db "ab","c"+80h ; => 61 62 E3
```

The `#insert` directive does the work of `incbin`:

```asm file=data.bin
ABC
```

```asm
        incbin "data.bin"       ; => error
#insert "data.bin"              ; => 41 42 43
```

Symbols and the compound assignments:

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
| `end` with an entry address | Works as is, if the label is above the `end`. |
| `if`, `else`, `endif`, `cond`, `endc` | Works as is. |
| `ifdef`, `ifndef` | Not supported. Define the symbol to 0 or 1, and test it with `if`. |
| `ifeq`, `ifne`, `iflt`, `ifgt` | Not supported. Write the comparison in an `if`, as in `if a == b`. |
| `include "file"` (also `read`, `*include`, `*get`; the quotes are optional) | Change to `#include "file"`, with the quotes. In the IDE there are no other files to include. |
| `import` (include once) | Not supported. |
| `maclib` | Not supported. Use `#include`. |
| `comment X` (ignore text up to the next X) | Not supported. Use `;` on each line, or a skipped `if 0` block. |
| `assert expr` | Not supported. Use `if`, `error`, and `endif`. |
| `sett`, `tstate`, `setocf` | Not supported. |
| `8080`, `z80`, `z180` | Not supported. The assembler takes only Z80 mnemonics, so 8080 source needs translating. |
| `jperror`, `jrpromote` | Not supported. A `jr` that is out of range is an error: change it to `jp`. |
| `pragma`, `name`, `rsym`, `wsym` | Not supported. Delete them. |
| `title` | Change to `.title`, or delete it. |
| `eject`, `nolist`, `elist`, `flist`, `glist`, `mlist`, `list`, `space` | Not supported. Delete them. |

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
```

The `if` and `error` combination does the job of `assert`. This stops the
assembly when the condition fails, and it shows the message on the `error`
line:

```asm
size    equ 300
        if size > 255
        error size does not fit in a byte       ; => error: size does not fit
        endif
```

zmac's `ifdef` tests whether a symbol is defined. Here you can't ask, because
an undefined symbol is an error. Define the flag with a value instead, and
test its value:

```asm
debug   equ 0
        if debug
        ld a,1          ; => nothing
        endif
        if !debug
        ld a,2          ; => 3E 02
        endif
```

`include` takes the quotes and a leading `#` here. See [#INCLUDE](#hash-include)
for the rules and [Paths](#paths) for how the IDE handles it:

```asm file=defs.asm
five equ 5
```

```asm
        include "defs.asm"      ; => error
        read "defs.asm"         ; => error
#include "defs.asm"
        ld a,five               ; => 3E 05
```

#### Cycle counting, macros, and expressions

| zmac feature | What to do here |
| --- | --- |
| `t()`, `tilo()`, `tihi()`, `ocf()` timing functions | Not supported. The IDE's Show Timing view shows the timing of each instruction. See [Timing](#timing). |
| `macro` and `endm`, with parameters named in the body | Change: put a tag before each use of a parameter (`\name`, or `&name` when the macro's name is the label). |
| Local labels in a macro, written with `?` | Works, with a difference: declare them as `?name` parameters after an ordinary parameter. |
| `local` (the M80 form) | Change to `?name` parameters. |
| `#` before a macro parameter (MRAS) | Works as is: `#` is one of the allowed tags. |
| `<...>` to group an argument that has commas | Works as is. |
| `exitm`, `nul`, `rept`, `irp`, `irpc` | Not supported. |
| C-style precedence, so `2+2*3` is 8 | Works as is. |
| `!`, `~`, `not`, and unary `-` and `+` | Works for all but `not`: write `~`. |
| `*`, `/`, `%`, `mod`, `+`, `-` | Works as is. |
| `<<`, `>>`, `shl`, `shr` | Works as is. |
| `<`, `>`, `<=`, `>=`, `lt`, `gt`, `le`, `ge` | Works as is. |
| `==`, `=`, `!=`, `<>`, `eq`, `ne` | Works as is. |
| `&`, `^`, `\|`, `and`, `xor`, `or` | Works as is. |
| `&&`, `\|\|`, `?:` | Works, but `&&` and `\|\|` don't give exactly 0 or 1 (see below). |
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
```

```asm
        macro bytes list
        db \list
        endm
        bytes <1,2>     ; => 01 02
        macro join a, b
        db \a\b
        endm
        join 1,2        ; => 0C
        irpc c,abc      ; => error
        sett 0          ; => error
        ld a,t(0)       ; => error
        ld a,tilo(0)    ; => error
        ld a,ocf(0)     ; => error
```

```asm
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

In zmac, `!` is a logical not, `~` a bitwise one, and the unary `-` negates.
See [Unary operators](#unary-operators).

#### Undocumented instructions and syntax variants

| zmac feature | What to do here |
| --- | --- |
| `sl1 r` | Change to `sll r`. |
| `in (c)` and `out (c),0` | Works as is. |
| `in f,(c)` | Change to `in (c)`. |
| `bit`, `set`, `res`, and shifts on `(ix+d)` with a register copy | Works as is. |
| `ixh`, `ixl`, `iyh`, `iyl` | Works as is. |
| `xh`, `xl`, `yh`, `yl`, `hx`, `lx`, `hy`, `ly` | Change to `ixh`, `ixl`, `iyh`, and `iyl`. |
| `pfix` and `pfiy` | Change to `db 0ddh` and `db 0fdh`. |
| `add b` for `add a,b`, and likewise `adc`, `sub`, `sbc`, `and`, `xor`, `or`, and `cp` | Works as is. |
| `jp hl`, `jp ix`, `jp iy` | Works as is. |
| `ex hl,de` and `ex hl,(sp)` | Works as is. |
| `in a,n` and `out n,a` | Works as is. |
| `in r,(bc)` and `out (bc),r` | Works, except when `r` is `c`: write `in c,(c)` and `out (c),c`. |
| `rst 1` through `rst 7` | Not supported. Write `rst 8` through `rst 56` in decimal, as described in the checklist. |
| `rst 38h` and the other hex operands | Not supported. See the checklist. |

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
| `#target bin` and `#target rom` | Works as is. The directive is checked and then ignored. |
| `#target ram`, `sna`, `z80`, `tap`, and other targets | Not supported. Use `bin` or delete the line. The output format is chosen at export time. |
| `#code name,start,size` | Works only partly. The start address acts as `org`, and the size and name are ignored. zasm puts every segment directly after the previous one, whatever its start address, so check the layout with several segments. |
| `#code` flags and `SPACE=` | Not supported: an error. |
| The labels zasm defines for each segment (`name_end`, `name_size`) | Not supported. Define them yourself with `equ`. |
| `#data`, `#end`, `#test` | Not supported. |
| `#if`, `#elif`, `#else`, `#endif` | Change to `if`, `else`, and `endif`. There is no `elif`: nest an `if` inside the `else`. |
| `#define`, `#assert`, `#charset`, `#compress`, `#cpath`, `#cflags` | Not supported. |
| `#include "file"` | Works as is. In the IDE, there are no other files to include. |
| `#include library` | Works as is, with trs80-tool only. |
| `include "file"` and `*include "file"` (without the `#`) | Change to `#include "file"`. |
| `#insert "file"` | Works as is. |
| `incbin "file"` | Change to `#insert "file"`. |
| `#local`, `#endlocal` | Works as is. |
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
| `%1010` for binary | Change to `0b1010` or `1010b`. |
| `&1234` for hex | Change to `$1234`, `0x1234`, or `1234h`. |
| `"abc"+80h`, an operator on the last character of a string | Not supported. Write `"ab","c"+80h`. |
| Shift and bitwise operators that bind more tightly than `*` and `+`, so `2*3&1` is 2 | Change: add parentheses. Here `*` binds first, so that line is 0. |
| `hi()`, `lo()` | Works as is (`high` and `low` too). |
| `min()`, `max()`, `sin()`, `cos()`, `opcode()`, `defined()`, `required()`, `target()`, `segment()` | Not supported. Use `?:` for `min` and `max`. |
| `$` for the current address | Works as is. |
| `.` for the current address (old sources), and `$$` | Not supported. Write `$`. |
| Predefined labels `_z80_`, `_z180_`, and `_8080_` | Not supported. |
| `__date__`, `__time__`, `__file__`, `__line__` | Works as is, in `db` and its spellings. See [Predefined strings](#predefined-strings). |

```asm
#target bin             ; => nothing
#target rom             ; => nothing
#target ram             ; => error
#target z80             ; => error
```

```asm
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
```

```asm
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
```

```asm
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

Segments in zasm are placed one after the other. Here `#code` sets the
address, so the segments overlap or leave a gap if the starts aren't
contiguous. See [#CODE](#hash-code).

### Porting checklist

These are the checks that apply to every port, in rough order of how often
they bite. Where the behavior is surprising, the text says what happens now,
and the examples show it.

#### Line numbers

Listings from EDTASM and the Disk Assembler have a line number at the start of
each line (and source files saved by those editors have them in front of each
line). Remove them before pasting the source. A number in front of a line makes
the line an error; a stripped listing might also have address and byte columns
you need to remove.

```asm
00100 start ld a,5      ; => error
00110         ld a,5    ; => error
```

#### Columns

A label must start in the first column, and an instruction or directive must
not. This is the reverse of assemblers where indentation doesn't matter. See
[Line structure](#line-structure).

A mnemonic in the first column is a label. That line, such as a bare `ret`,
produces no bytes and no error. If it has operands, you get an error, but a
bare `nop` or `halt` in the first column is silently lost. A directive that
starts with a dot is a label too, when it's in the first column.

```asm
nop                     ; A label, not an instruction => nothing
ret                     ; => nothing
ld a,5                  ; => error
.org 100h               ; => error
```

Search the ported source for mnemonics and directives in the first column,
and indent them.

#### The RST operand

`rst` takes its operand as a decimal number, 0, 8, 10, 18, 20, 28, 30, or 38,
and reads those digits as if they were hexadecimal. That is the opposite of
how most code writes it. `rst 38h`, `rst 0x38`, `rst 56`, and `rst 28h` are all
errors, while `rst 38` assembles to the instruction that calls address 38h,
and `rst 10` to the one that calls address 10h:

```asm
        rst 38          ; => FF
        rst 10          ; => D7
        rst 38h         ; => error
        rst 56          ; => error
        rst 28h         ; => error
        rst 1           ; => error
```

Search a port for `rst` and rewrite each operand: `rst 28h` becomes `rst 28`.
See [RST operands](#rst-operands). The same is true of any code that has hex
values such as `rst 10h` or `rst 18h`: they must be written `rst 10` and `rst
18`.

#### DEFM, DC, and strings

`defm`, `dm`, `.text`, and `.ascii` are `db` here. They don't set the high bit
of the last character, and they don't add a terminator. If the original relied
on that, add it. A single-character string is a number, so you can add to it:

```asm
        defm "hi"       ; => 68 69
        db "hi",0       ; A terminator => 68 69 00
        db "h","i"+80h  ; A high bit => 68 E9
        defm "hi"+80h   ; => error
        dc "hi"         ; => error
```

`dc` is a fill (`ds`), not a string. See [`dc` isn't a string
directive](#dc-isn-t-a-string-directive). There are no escape sequences in
strings (so `"\n"` is two characters), and a doubled quote stands for one. See
[Characters and strings](#characters-and-strings).

A character above 255, such as `"€"`, is cut down to its low eight bits
without an error, so non-ASCII text from a modern editor changes silently:

```asm
        db "€"          ; => AC
```

#### END and entry points

The entry point of a program is the operand of `end`, and the label has to be
defined above the `end`, since the assembler stops reading at `end`. A program
that has `end start` at the bottom and `start` defined below it, which is
unusual, doesn't assemble. With no `end` operand, the entry point is the first
byte that the source produces, which isn't always the lowest address. See
[Entry point and load address](#entry-point-and-load-address).

```asm
        end start       ; => error
start:  nop
```

```asm
        org 100h
        nop             ; => 00
        org 50h
        nop             ; => 00
        end
```

The entry point is 100h there, not 50h. If the original got its
load address from a loader command (the Disk Assembler's loader has a `-P`
command for it) or its entry point from anywhere but `end`, put them in the
source as `org` and `end label`.

#### Forward references in ORG, DS, and IF

The assembler makes two passes, and in the first an undefined symbol is 0.
Operands that are filled in during the second pass are fine. But `org`, `ds`,
`align`, and `if` act in the first pass, so a symbol that they use must be
defined above them. If it isn't, the assembler gives no error, and labels get
the wrong addresses: here `target` is at 6, but the `jp` was assembled in the
first pass with its address of 3.

```asm
        ds cnt
        jp target       ; => C3 03 00
target: nop
cnt     equ 3
```

The `jp` should say `C3 06 00`. Move the `equ` above the `ds`, and the
output is right:

```asm
cnt     equ 3
        ds cnt
        jp target       ; => C3 06 00
target: nop
```

The same goes for `org` with a later symbol, and for an `if` on a later
symbol. See [Forward references](#forward-references) and [Forward references
in conditions](#forward-references-in-conditions). Move every `equ` that these
directives use to the top of the file.

#### Duplicate labels

A label that's defined twice isn't reported. The last definition wins for
the uses after it, and a use before both is an error. Redefining an `equ`
with another value isn't reported either, so a typo that duplicates a name
passes silently. In a port, the original assembler would have flagged these.

```asm
dup     nop             ; => 00
dup     nop             ; => 00
foo     equ 1           ; => nothing
foo     equ 2           ; => nothing
        ld a,foo        ; => 3E 02
```

#### Values aren't range checked

A value too big for a byte or a word is cut down without an error, and negative
values wrap. The assembler doesn't check an index offset either. Only the
relative jumps are checked. Another assembler would have rejected these lines,
so an out-of-range value in the original is a bug that only the port shows.
See [Values that aren't checked](#values-that-aren-t-checked).

```asm
        ld a,300        ; => 3E 2C
        db 256          ; => 00
        dw 70000        ; => 70 11
        ld a,(ix+128)   ; => DD 7E 80
        org -1
```

#### Expression rules

A few expression rules differ from other assemblers, and they change a result
without an error:

* An instruction operand that starts with `(` is a memory reference, so
  `ld a,(2+3)*4` is an error. Write `ld a,4*(2+3)`.
* The comparison operators bind tighter than `&`, `^`, and `|`, as in C:
  `3 & 1 == 1` means `3 & (1 == 1)`.
* `&&` and `||` give one of their operands, not 0 or 1.
* A shift count is taken modulo 32.
* A `$` followed by a hex digit is a number: `$and` can't be written, but
  `$ and` can.
* A trailing apostrophe on an identifier isn't ignored.

```asm
        ld a,(2+3)*4    ; => error
        ld a,4*(2+3)    ; => 3E 14
        db 3&1==1       ; => 01
        db 1<<32        ; => 01
        db 2||5         ; => 02
        ld hl,$and 0ffh ; => error
```

See [Operators](#operators) and [Parentheses](#parentheses).

#### Conditionals, macros, and directives

* A second `else` in one `if` turns the lines back on, with no error.
* An indented `#endinsert` is part of the text, so the insert doesn't end.
  Start it in the first column.
* A macro that calls itself by its own name (for example, one named `inc`
  that expands to `inc bc`) doesn't stop: it runs until the assembler is out
  of memory, which in the IDE hangs the tab. A macro named like an
  instruction replaces the instruction, so use a different name.
* Names of registers and flags can't be macro names or labels. In particular,
  a one-letter macro named `a`, `b`, or `m` can't be called.
* A macro's `\` tag can't be written explicitly: `macro foo \x` is an error,
  and a bare `macro foo x` has the `\` tag already.

```asm
        if 1
        nop             ; => 00
        else
        nop             ; => nothing
        else
        nop             ; => 00
        endif
        macro m
        nop
        endm
        macro a x
        nop
        endm
        a 1             ; => error
        macro foo \x    ; => error
        endm            ; => error
```

See [Else branches](#else-branches), [#ENDINSERT](#hash-endinsert), and [Defining
a macro](#defining-a-macro), which also says what a macro that calls itself
does.

#### Misleading messages

The messages are not always about the real problem. A `%` binary number or an
`18o` octal number in an `ld` gives "no variant found for ld", and a bad number
in a `dw` gives "syntax error". When a ported line fails and you can't see why,
look at the numbers and quotes on the line first.

```asm
        ld a,%1010      ; => error: no variant found for ld
        ld a,18o        ; => error: no variant found for ld
        dw 18o          ; => error: syntax error
```
 One bad `if` or
`macro` line causes more errors on the lines after it. See [Error
messages](#error-messages).

#### The IDE has only one file

The IDE assembles the program in its editor, and has no other files. A plain
`#include "file"` includes the program in itself over and over, and never
finishes, so a ported project that is made of several files has to be joined
into one source (or assembled with `trs80-tool`). `#insert "file"` and
`#include library` fail there too. See [Paths](#paths).

Include files that come from another assembler may also use `include` without
the `#`, or `maclib`, `read`, or `import`, none of which are accepted here.

#### Exporting a program with errors

The IDE lets you export while the source has errors, and the file has whatever
bytes were produced. A `.cmd`, `.cas`, or `.wav` export does nothing at all,
with no message, when nothing assembled and there's no `end`. `trs80-tool asm`
refuses to write a file when the source has any error, so use it for a final
check. See [Exporting](#exporting).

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

This section collects what's not supported at all, from all four assemblers,
so that you can tell what a port has to give up. Each one is in the tables above
with its workaround, if there is one. Where the later items are rare in
TRS-80 source, the list says so.

Features with no equivalent:

* **Relocatable output and linking** (M80, zmac): `ENTRY`, `EXT`, `extern`,
  `public`, `aseg`, `cseg`, `dseg`, `common`, `*mod`, and the loader. Source
  that depends on them must be turned into one absolute program.
* **`phase` and `dephase`** (zmac, zasm): code that's assembled for one address
  and stored at another. This is the most likely of these to come up in code for
  a boot sector or an overlay.
* **Repeat blocks** (M80, zmac, zasm): `rept`, `irp`, `irpc`, `dup`, and
  `edup`. These come up in code that builds tables.
* **Macro operators** (M80, zmac): `exitm`, `nul`, `local`, and the string
  and escape operators.
* **Symbol tests** (zmac, zasm): `ifdef`, `ifndef`, `defined()`, `required()`,
  and `import`.
* **Timing** (zmac): `sett`, `setocf`, and the `t()`, `tilo()`, `tihi()`, and
  `ocf()` functions.
* **Other CPUs** (zmac, zasm): `8080`, `z180`, and `.8080` source, and the Z180
  instructions.
* **Source-level features of zasm**: `#data`, `#test`, `#define`, `#assert`,
  `#charset`, `#if` and its siblings, text replacement with `{...}`, and the
  target types other than a plain binary.
* **Numeric and string forms**: two-character constants (`'AB'`), mnemonics as
  values (`dw ldir`), `dc` with a string, `def3`, `defd`, `%` binary, `&` hex,
  `q` octal, and operators on strings.
* **Expression functions**: `min`, `max`, `sin`, `cos`, `opcode`, `target`,
  `segment`, and the timing functions.
* **Assignment shorthand** (zmac): `+=` and the like, `++`, `--`, `min` and
  `max` as directives, and register aliases through `equ`.
* **Assembler listing and control directives** (all four): `subttl`, `page`,
  `eject`, `list`, `nolist`, `comment`, `pragma`, `name`, `rsym`, and `wsym`.
  They only affect listings, so deleting them doesn't change the output.
* **`incbin`, `import`, `maclib`, and `include` without a `#`**: change
  `incbin` to `#insert`, and `include` to `#include`.
* **Undocumented-instruction spellings**: `sl1`, `in f,(c)`, `hx` and the
  other index half names, and `pfix`.
* **`rst 1` through `rst 7`**, and `rst` with a hexadecimal operand.

Of these, the ones that change what a program does are `phase`, the repeat
blocks, relocatable output, and two-character constants. The rest are either
spelling (which the assembler rejects with an error, so you can't miss it) or
listing control.
