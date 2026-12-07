## Output and errors

### Exporting

The IDE assembles your program as you type. The File > Export menu turns the
result into a file, and Run loads it straight into the emulator. Each export
item downloads a file named after your program, plus the extension.

| Menu item | File | Contents |
|-----------|------|----------|
| File > Export > Diskette Program (.cmd) | `.cmd` | A TRSDOS-style load module: your name, the code in blocks, and the entry address. |
| File > Export > Cassette Program (.cas) | `.cas` | A SYSTEM tape at 500 baud (the "low speed"), as a CAS tape image. |
| File > Export > Raw Binary (.bin) | `.bin` | The memory image from address 0 up to your last byte, with nuls in the gaps. |
| File > Export > Intel HEX (.hex) | `.hex` | Intel HEX text: data records and an end-of-file record. |
| File > Export > Cassette Audio (.wav, low speed) | `.wav` | The 500-baud SYSTEM tape as audio. |
| File > Export > Cassette Audio (.wav, high speed) | `.wav` | The 1500-baud SYSTEM tape as audio. |

The next section, "Format details", explains each one: where the load address
and the entry address come from, what name goes in the header, and what
happens to gaps.

A program's load address is not something you set outside the source: it is
whatever `org` says (address 0 until the first `org`), and every byte goes to
the address the assembler gave it. The entry address is the operand of `end`.
See "Entry point and load address" below for what happens without one.

#### Running in the IDE

Run > Run (Cmd-R) doesn't build a file. It writes the assembled bytes into the
emulated machine's memory and jumps to the entry address. Before it does, it
puts the machine back into the state it had the first time you ran a program,
so every run starts from the same machine, with interrupts disabled and a
blank screen.

The entry address is chosen the same way as for the files. If nothing
assembled and there is no `end`, there is no entry address and Run does
nothing. If any of your bytes land below the size of the machine's ROM, the IDE
builds a custom ROM from them, which is how you develop ROM code.

#### Assembling with trs80-tool

The command-line tool assembles the same source and picks the format from the
extension of the output file:

```text
trs80-tool asm program.asm program.cmd
trs80-tool asm --baud 1500 program.asm program.cas
trs80-tool asm --listing program.lst program.asm program.cmd
```

The extensions are `.cmd`, `.cas`, `.wav`, `.bin`, `.hex`, and `.3bn`, which is
the SYSTEM program without the cassette framing. A trailing `.gz` compresses
the output. The name written into a `.cmd` header or a tape is the name of the
source file without its extension.

`--baud` chooses the speed of `.cas` and `.wav` files (250, 500, or 1500, with
500 the default). `--listing` also writes a listing with each line's address
and bytes. `--model` (1, 3, or 4) chooses the machine whose ROM labels and
`__MODEL__` constants the program sees; it doesn't change the output formats.

Unlike the IDE, the tool refuses to write a file when the source has any error.
If there is no `end`, it warns and uses the address of the first byte. If
nothing assembled, it stops with "No entry point specified". See the
[trs80-tool page](https://www.my-trs-80.com/trs80-tool/#asm) for the rest.

### Format details

#### Entry point and load address

Every file records the address of each block of bytes, so your `org`
directives are the load addresses. The entry address, which the `.cmd`, `.cas`,
and `.wav` files store and `.bin` and `.hex` don't, comes from `end`:

```asm
        org 5200h
start:  ld a,1              ; => 3E 01
        ret                 ; => C9
        end start
```

The operand is an expression, and every symbol in it must already be defined
above the `end` line. The assembler ignores every line after `end`, so it
doesn't even see a label defined below it, and the `end` line reports the
error:

```asm
        org 5200h
        nop                 ; => 00
        end go              ; => error: unknown identifier "go"
go:     ret                 ; => C9
```

After a successful `end`, the rest of the file is skipped: no bytes, and no
errors, even for text that isn't an instruction:

```asm
        org 5200h
        ret                 ; => C9
        end
        this is not code    ; => nothing
        ld a,               ; => nothing
```

Without `end`, or with an `end` that has no operand, the entry address is the
address of the first line in the listing that produced bytes. That is the first
one in the source, which isn't always the lowest address:

```asm
        org 100h
        nop                 ; => 00
        org 50h
        nop                 ; => 00
```

Here the entry address is 100h. If no line produced any bytes, there's no entry
address. The IDE then does nothing for `.cmd`, `.cas`, and `.wav` exports,
without a message. `.bin` and `.hex` need no entry address.

#### CMD files

A `.cmd` file is a sequence of blocks, each with a type byte and a length. The
IDE writes three kinds, in this order:

1. A header block with the program name, in upper case. The name isn't
   shortened or padded.
2. One load block for each run of consecutive bytes, sorted by load address.
   A block holds at most 256 bytes of code, so a longer run is split.
3. A transfer block with the entry address.

A run is broken wherever your code leaves a gap, because a gap puts the next
byte at an address that isn't the next one. Both `org` to a different address
and `defs` without a fill value make a gap (see "Gaps and several blocks").

#### CAS and WAV files

The `.cas` and `.wav` exports are the same SYSTEM tape. The data is:

1. A `0x55` byte.
2. The program name: upper case, cut to the first six characters, and padded
   with spaces to six. A program called `MyProgram` becomes `MYPROG`.
3. A data record for each run of up to 256 bytes, each with its load address
   and a checksum. As on `.cmd`, a gap in your code starts a new record.
4. A final record, `0x78`, with the entry address.

So a SYSTEM tape always has an entry address, and the tape is only usable with
one: the `/` that you type after loading jumps to it. The IDE's own
instructions for playing a tape are to boot Basic, answer `L` (or `H` for the
high-speed file) to the "Cass?" question, run `SYSTEM`, type the first letter
of the program name, press Enter, start the audio, and type `/` when it
stops.

The `.cas` file wraps those bytes in the tape's lead-in. At 500 baud that is
255 zero bytes and an `0xA5` sync byte. At 1500 baud it is 256 `0x55` bytes and
a `0x7F` sync byte, and every byte then gets a zero start bit in front of it,
so the file has an extra bit for every eight. The `.wav` file is the audio of
that, at 22,050 samples per second. The Export menu's `.cas` is always the
500-baud one.

#### BIN files

A `.bin` file is memory, starting at address 0 and ending at the last byte your
program produces. Everything before your first byte, and every gap in the
middle, is filled with zero bytes. A program that starts at `org 5200h` yields
a file with 5200h zero bytes first. If the program produced no bytes, the file
is empty. The file has no entry address.

#### HEX files

A `.hex` file is Intel HEX text: one data record for each run of up to 16
bytes, then an end-of-file record. Addresses are 16 bits, and each line ends in
a newline. There's no start-address record, so `end` has no effect on it.

#### Gaps and several blocks

Bytes that follow one another directly form one block, however many source
lines they came from. A new block starts when the next byte isn't at the next
address. These lines make three blocks, at 4000h (four bytes), at 4010h (one
byte), and at 4015h (one byte):

```asm
        org 4000h
        db 1,2,3            ; => 01 02 03
        db 4                ; => 04
        org 4010h
        db 5                ; => 05
        defs 4              ; => nothing
        db 6                ; => 06
```

A `defs` with a fill value produces the bytes, so no gap appears and the data
stays in one block:

```asm
        org 4010h
        db 5                ; => 05
        defs 4,0            ; => 00 00 00 00
        db 6                ; => 06
```

In `.bin`, a gap becomes nul bytes, so a `defs` with a fill value of zero and
one without give the same `.bin` and different `.cmd`, `.cas`, and `.hex`
files. Bytes that an `#insert` brings in are part of the program like any
others, at the address where the `#insert` stands.

### Timing

View > Show Timing adds a column to the left of each line of your source. It
doesn't run the program: it adds up the instruction times from the instruction
table, which this manual lists in the T-states column.

Each instruction line shows its running total, then a plus sign and the
instruction's own time:

```asm
loop:   ld a,(hl)
        inc hl
        cp 0
        jr nz,loop
        ldir
        halt
```

The column for this program reads:

```text
7   +7
13  +6
20  +7
27  +7/12
43  +16/21
47  +4
```

The rules, from the way the IDE computes them:

- The number after the plus sign is the instruction's T-states. When the time
  depends on a condition, two numbers are shown, separated by a slash: first
  the time when the branch isn't taken (or the repeat has ended), then the
  time when it is taken (or the instruction repeats). So `jr nz` is `7/12`,
  and `ldir` is `16/21`, the second number being each pass through the loop
  except the last.
- The running total always adds the first number, the one without the branch.
  It doesn't follow jumps.
- The total restarts at zero on any line that defines a symbol, such as a
  label, since the IDE assumes the label starts a loop. The line that defines
  the label is counted in the new total.
- Lines without an instruction, such as `db`, comments, and blank lines, show
  nothing and don't change the total, unless they define a symbol.
- Only the lines of the file you are editing are counted. An instruction that
  comes from an `#include`d file or from a macro expansion isn't shown or added
  in.

The numbers are the documented T-states of the Z80, whatever the machine. To
get time, divide by the clock: the emulator uses about 1.77 MHz for a
Model I, 2.03 MHz for a Model III, and 2.03 or 4.05 MHz for a Model 4, which
runs at 2 MHz until the program sets bit 6 of port `0xEC`.

The column doesn't account for the Model 4's extra wait states at 4 MHz. The
emulator doesn't either: its Z80 charges a fixed number of T-states for each
memory read, write, and port access, and it adds nothing for the Model 4 beyond
doubling the counts at 2 MHz so that its clock stays steady. If your hardware
inserts wait states, real code takes longer than the column says.

### Error messages

When a line has an error, the IDE marks it and shows the message, and the tool
prints the line followed by `error: ` and the message. The assembler keeps
going after an error, so one mistake can produce several messages: fix the
first one and assemble again. A line with an error can still contribute bytes,
usually zeros where the bad value was. The IDE exports whatever it has even when
there are errors, so check that there are none before you export. The tool
refuses to write a file.

An error inside a macro expansion shows on the line that called the macro, as
well as on the expanded line:

```asm
put macro r
 ld r,nothere
 endm
 put a              ; => error: no variant found for ld
```

Messages with a value in them are shown here with a placeholder, such as `X`
for a name. The groups below are syntax, symbols and expressions, directives,
macros and conditionals, and files and scopes.

#### Syntax errors

`unknown mnemonic "X"`
: The first word on the line, which isn't in the first column, isn't an
  instruction, a directive, or a macro. Fix the spelling. If the word is
  followed by a colon, the message adds `(if it's a label, unindent it)`: a
  label must start in the first column.

```asm
        zork                ; => error: unknown mnemonic "zork"
        loop: nop           ; => error: if it's a label, unindent it
loop2:  nop                 ; => 00
```

`no variant found for X`
: The operands of mnemonic `X` don't match any form of it. Check the operand
  against the table for `X` in the instruction reference. The same message
  appears when an operand can't be read at all, so `ld a,%1010`, which fails
  because `%` isn't a binary prefix (use `0b1010` or `1010b`), reports "no
  variant" and not the real problem. It also appears for an unreadable string
  operand such as `"ab"` in `ld a,"ab"`.

```asm
        ld a,%1010          ; => error: no variant found for ld
        ld a,0b1010         ; => 3E 0A
        nop 5               ; => error: no variant found for nop
        push                ; => error: no variant found for push
        ld a,"ab"           ; => error: no variant found for ld
```

`N is not a valid value for X`
: The operand has a form that only allows certain values, such as the
  interrupt mode of `im`, the target of `rst`, the bit number of `bit`, `res`,
  and `set`, and the `0` of `out (c),0`. Use one of the allowed values. The
  message shows the value in decimal. The target of `rst` is written as one of
  `0`, `8`, `10`, `18`, `20`, `28`, `30`, and `38`, where the digits stand for
  the hex address (so `rst 38` is `rst 38h`), and a `h` suffix or a decimal
  value like `rst 56` is refused.

```asm
        im 3                ; => error: 3 is not a valid value for im
        im 1                ; => ED 56
        rst 5               ; => error: 5 is not a valid value for rst
        rst 38              ; => FF
        rst 38h             ; => error: 56 is not a valid value for rst
        bit 8,a             ; => error: 8 is not a valid value for bit
        bit 7,a             ; => CB 7F
        out (c),1           ; => error: 1 is not a valid value for out
        out (c),0           ; => ED 71
```

`syntax error ("TEXT")`
: The assembler found `TEXT` where it didn't expect it: extra text after a
  complete operand, a number with a bad digit or suffix, or an unterminated
  string (the text then includes the quote and everything after it).

```asm
        dw 1 2              ; => error: syntax error ("2")
        db ,1               ; => error: syntax error (",")
        dw 12zz             ; => error: syntax error ("zz")
        db "abc             ; => error: syntax error
```

`syntax error at end of line`
: An expression or an operand is missing at the end of the line, as in `dw 2+`,
  or `org` with no address.

```asm
        dw 2+               ; => error: syntax error at end of line
        org                 ; => error: syntax error at end of line
```

`invalid character constant`
: A quoted string with more than one character where a single value is needed.
  Only one-character constants are supported. A string of several characters
  is fine in `db`, which takes the characters one by one.

```asm
        dw "ab"             ; => error: invalid character constant
        db "ab"             ; => 61 62
```

`invalid expression for +dd offset`
: The offset in `(ix...)` or `(iy...)` isn't empty and doesn't start with `+`
  or `-`.

```asm
        ld a,(ix 1)         ; => error: invalid expression for +dd offset
        ld a,(ix+1)         ; => DD 7E 01
        ld a,(ix)           ; => DD 7E 00
```

#### Symbol and expression errors

`unknown identifier "X"`
: A name is used but never defined anywhere, or is defined only below an `end`,
  or inside a `#local` block you've left. Define it, or fix the spelling.

```asm
        ld a,nope           ; => error: unknown identifier "nope"
```

`label "X" not yet defined here`
: A symbol has more than one definition with different values, and you used it
  above the first one. A symbol with a single definition may be used before it
  (forward reference), and so may one defined several times with the same
  value.

```asm
        ld a,x              ; => error: label "x" not yet defined here
x:      nop                 ; => 00
x:      nop                 ; => 00
```

`missing close parenthesis`
: An opening parenthesis in an expression has no match.

```asm
        dw (1+2             ; => error: missing close parenthesis
```

`ternary expression is missing colon`
: A `?` without its `:`.

```asm
        dw 1 ? 2            ; => error: ternary expression is missing colon
        dw 1 ? 2 : 3        ; => 02 00
```

`destination is too far by N byte(s) for relative jump`
: A `jr` or `djnz` target is outside the range -128 to +127 bytes from the end
  of the instruction. `N` is how far past the limit it is. For `jr` the message
  continues with `; use jp`: change to `jp` (or `jp cc` for a conditional jump).
  `djnz` has no absolute form, so you have to restructure the loop. The check
  happens in the second pass, and the line gets a zero offset.

```asm
        jr far              ; => error: too far by 73 bytes for relative jump; use jp
        defs 200
far:    nop                 ; => 00
near:   nop                 ; => 00
        defs 200
        djnz near           ; => error: too far by 75 bytes for relative jump
        jr $                ; => 18 FE
```

#### Values that aren't checked

These produce no error, which can hide mistakes. A value that is too big for
a byte keeps its low eight bits, and one that is too big for a word keeps its
low sixteen. Negative numbers wrap the same way. The only range check is on
relative jumps, above. Division and modulo by zero give zero.

```asm
        ld a,300            ; => 3E 2C
        ld a,-129           ; => 3E 7F
        db 256              ; => 00
        dw 70000            ; => 70 11
        ld (ix+200),1       ; => DD 36 C8 01
        dw 1/0              ; => 00 00
```

Defining the same label twice with `:` isn't an error either: every use after
the second definition sees the second value.

#### Directive errors

`must have label for constant`
: `equ` needs a symbol to define, in the first column.

`alignment value expected`
: The operand of `align` is zero or negative.

`length cannot be negative`
: The operand of `defs` is below zero.

`changing entry point from 0xXXXX to 0xYYYY`
: The operand of `end` gave a different value on the second pass than on the
  first. This happens when the address depends on a symbol that has no value
  yet in the first pass, such as one used in an `if` above and defined below
  it. Define the symbols the `if` tests above the `if`.

`error`
: The `error` directive reports the rest of the line as the message. It is
  for stopping an assembly on purpose, usually inside an `if`.

```asm
        equ 5               ; => error: must have label for constant
        align 0             ; => error: alignment value expected
        defs -1             ; => error: length cannot be negative
        error oops          ; => error: oops
```

```asm
        if flag
        nop                 ; => 00
        endif
start:  nop                 ; => 00
flag    equ 1
        end start           ; => error: changing entry point from 0x0000 to 0x0001
```

`must specify target`, `unknown target X`, `segment name expected`
: A `#target` with no operand or with a target other than `bin` or `rom`, and a
  `#code` with no segment name.

```asm
#target                     ; => error: must specify target
#target tape                ; => error: unknown target tape
#code                       ; => error: segment name expected
```

#### Macro and conditional errors

`else without if`, `endif without if`
: An `else` or `endif` with no open `if`.

`missing endif for if`
: An `if` is never closed. The error is on the `if` line.

`endm outside of macro definition`
: An `endm` with no open macro definition. After a macro definition that has
  an error, its body is assembled as ordinary lines and its `endm` reports
  this too (see "Cascading errors").

```asm
        else                ; => error: else without if
        endif               ; => error: endif without if
        endm                ; => error: endm outside of macro definition
```

```asm
        if 1                ; => error: missing endif for if
        nop                 ; => 00
```

`must specify name of macro`
: A `macro` with no name, whether before or after it.

`macro "X" already defined`
: A macro name is defined twice. Macro names ignore case, and macro bodies are
  skipped, so the second body's lines then assemble as ordinary lines, ending
  with the error for `endm`.

`Inconsistent tags in macro: A and B`
: The parameters of a macro use different tag characters (such as `%a,&b`). All
  parameters of a macro share one tag.

`expected macro parameter name`
: A parameter list has an item that isn't a name, or a comma with nothing after
  it.

`macro has no endm`
: The end of the file comes before the `endm`. The error is on the `macro`
  line.

```asm
        macro               ; => error: must specify name of macro
twice   macro
        nop
        endm
twice   macro               ; => error: macro "twice" already defined
        nop                 ; => 00
        endm                ; => error: endm outside of macro definition
mixed   macro %a,&b         ; => error: Inconsistent tags in macro: % and &
        nop                 ; => 00
        endm                ; => error: endm outside of macro definition
bad     macro 5             ; => error: expected macro parameter name
        nop                 ; => 00
        endm                ; => error: endm outside of macro definition
nomore  macro               ; => error: macro has no endm
```

`macro missing "P" argument`
: A macro call has fewer arguments than the macro has parameters. `P` is the
  first parameter with no value.

`macro got too many arguments (N instead of M)`
: A macro call has more arguments than parameters.

`missing macro argument after comma`
: A macro call ends in a comma.

`Missing > after < in macro argument`
: An argument that starts with `<` has no closing `>`.

`string is missing end quote`
: A quoted macro argument has no closing quote.

```asm
two     macro a,b
        db &a,&b
        endm
        two 1               ; => error: macro missing "b" argument
        two 1,2,3           ; => error: macro got too many arguments (3 instead of 2)
        two 1,              ; => error: missing macro argument after comma
        two "ab             ; => error: string is missing end quote
        two 1,2             ; => 01 02
```

The `Missing >` message isn't in that example because the example convention
puts `=>` in a comment, and a `<` argument is closed by the first `>` anywhere
on the line, even in a comment, so a tested example can't show it.

#### File and scope errors

`missing included filename`
: An `#include` with no file.

`cannot read file PATH`
: An `#include` of a file that doesn't exist or can't be read. `PATH` is the
  name resolved against the including file's folder.

`unknown identifier X`
: In `#include X`, the word after `#include` isn't `library` and isn't a
  string. (Without quotes around it.)

`missing library directory`, `can't read directory "PATH"`
: An `#include library` with no folder, or with one that can't be read.

`must specify pathname of file to insert`, `file "PATH" not found`
: An `#insert` whose operand isn't a string, or whose file doesn't exist. With
  no operand, `#insert` starts an inline block that ends with `#endinsert`.

`must specify directive after #`, `unknown directive #X`
: A line starting with `#` that has no name, or a name that isn't one of
  `#include`, `#insert`, `#endinsert`, `#local`, `#endlocal`, `#target`, or
  `#code`.

`#endlocal without #local`, `#endinsert without #insert`
: A closing directive with nothing to close.

`missing #endlocal`, `missing #endinsert`
: A `#local` or an inline `#insert` is still open at the end of the program. The
  message is on the last line of the program, not on the line that opened the
  block.

```asm
#include                    ; => error: missing included filename
#include "nothere.asm"      ; => error: cannot read file
#include nothere            ; => error: unknown identifier nothere
#include library            ; => error: missing library directory
#include library "nodir"    ; => error: can't read directory
#insert "nothere.bin"       ; => error: not found
#insert 5                   ; => error: must specify pathname of file to insert
#                           ; => error: must specify directive after #
#foo                        ; => error: unknown directive #foo
#endlocal                   ; => error: #endlocal without #local
#endinsert                  ; => error: #endinsert without #insert
```

```asm
#local
        nop                 ; => error: missing #endlocal
```

```asm
#insert
text                        ; => error: missing #endinsert
```

#### Cascading errors

An error in an `if` line's condition leaves the `if` unopened, so the matching
`endif` reports `endif without if` as well. Fix the first error and the second
goes away:

```asm
        if nope             ; => error: unknown identifier "nope"
        endif               ; => error: endif without if
```

A macro definition with an error is not defined, so calls to it give
`unknown mnemonic`, and its body and `endm` produce the errors shown above.

#### Internal errors

A few messages report a situation that shouldn't occur, such as
`Identifier X was not defined in pass 1`, `did not find arg`, or `multiple
expressions for arg`. They mean a bug in the assembler, not in your program.
