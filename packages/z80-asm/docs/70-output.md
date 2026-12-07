## Output and errors

### Exporting

The IDE assembles your program as you type. The File > Export menu turns the
result into a file, and Run loads it straight into the emulator. Each export
item downloads a file named after your program, plus the extension. The
Export menu, and File > Play Cassette Audio, refuse with a message when the
program has an error or produced no bytes.

| Menu item | File | Contents |
|-----------|------|----------|
| File > Export > Diskette Program (.cmd) | `.cmd` | A TRSDOS-style load module: your name, the code in blocks, and the entry address. |
| File > Export > Cassette Program (.cas) | `.cas` | A SYSTEM tape at 500 baud (the "low speed"), as a CAS tape image. |
| File > Export > Raw Binary (.bin) | `.bin` | The memory image from your first byte to your last, with nuls in the gaps. |
| File > Export > Intel HEX (.hex) | `.hex` | Intel HEX text: data records and an end-of-file record. |
| File > Export > Cassette Audio (.wav, low speed) | `.wav` | The 500-baud SYSTEM tape as audio. |
| File > Export > Cassette Audio (.wav, high speed) | `.wav` | The 1500-baud SYSTEM tape as audio. |

The next section, [Format details](#format-details), explains each one: where
the load address and the entry address come from, what name goes in the header,
and what happens to gaps.

A program's load address is not something you set outside the source: it is
whatever `org` says (address 0 until the first `org`), and every byte goes to
the address the assembler gave it. The entry address is the operand of `end`.
See [Entry address and load address](#entry-address-and-load-address) for what
happens without one.

#### Running in the IDE

Run > Run (Cmd-R) doesn't build a file. It writes the assembled bytes into the
emulated machine's memory and jumps to the entry address. Before it does, it
puts the machine back into the state it had the first time you ran a program,
so every run starts from the same machine, with interrupts disabled and a
blank screen.

The entry address is chosen the same way as for the files (see [Entry address
and load address](#entry-address-and-load-address)), and Run does nothing if
there isn't one. If any of your bytes land below the size of the machine's ROM,
the IDE builds a custom ROM from them, which is how you develop ROM code.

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

The `list` and `nolist` directives control the listing: it leaves out every line
after a `nolist` until the next `list`, and the two directives' own lines are
shown. A line with an error is always shown, with its error. This keeps an
included library out of the listing:

```asm-untested
    ld hl,msg
    nolist
#include "library.asm"
    list
    ret
```

With that source, the listing looks like this, with no lines of `library.asm`:

```text
5200: 21 08 52          ld hl,msg
                        nolist
                        list
5203: C9                ret
```

Unlike the IDE, the tool refuses to write a file when the source has any error.
For what it does when the source has no entry address, see [Entry address and
load address](#entry-address-and-load-address). See the [trs80-tool
page](https://www.my-trs-80.com/trs80-tool/#asm) for the rest.

### Format details

#### Entry address and load address

Every file records the address of each block of bytes, so your `org`
directives are the load addresses. The entry address, which the `.cmd`, `.cas`,
and `.wav` files store and `.bin` and `.hex` don't, comes from the operand of
`end` (see [END](#end) for what that operand can be):

```asm
        org 5200h
start:  ld a,1              ; => 3E 01
        ret                 ; => C9
        end start
```

Without `end`, or with an `end` that has no operand, the entry address is the
address of the first line in the listing that produced bytes. That is the first
one in the source, which isn't always the lowest address. A program that
doesn't care where it starts doesn't need an `end`.

```asm
        org 100h
        nop                 ; => 00
        org 50h
        nop                 ; => 00
```

Here the entry address is 100h. If no line produced any bytes, there's no entry
address. The IDE's exports then refuse with a message, and Run does nothing.
`trs80-tool asm` warns when there's no `end`, and stops with "No entry point
specified" when nothing assembled.

#### CMD files

A `.cmd` file is a sequence of blocks, each with a type byte and a length. The
IDE writes three kinds, in this order:

1. A header block with the program name, in upper case. The name isn't
   shortened or padded.
2. One load block for each run of consecutive bytes, sorted by load address.
   A block holds at most 256 bytes of code, so a longer run is split.
3. A transfer block with the entry address.

A run is broken wherever your code leaves a gap (see [Gaps and several
blocks](#gaps-and-several-blocks)).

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

A `.bin` file is memory, starting at the lowest address your program puts a
byte at and ending at the last byte it produces. Every gap in the middle is
filled with zero bytes. A program at `org 5200h` yields a file whose first byte
is the one at 5200h. The file records neither that address nor an entry
address, so whatever loads it has to know where it goes. If the program
produced no bytes, the file is empty.

This is what zmac's `.cim` files hold. It's what you want for a ROM image, a
CP/M program (which loads at 100h), or a program you load into an emulator or
monitor at a given address. A gap at the start doesn't count: a ROM that begins
with a `defs` without a fill value starts at its first real byte, so give the
`defs` a fill value to keep it.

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
27  +12/7
43  +21/16
47  +4
```

The rules, from the way the IDE computes them:

- The number after the plus sign is the instruction's T-states. When the time
  depends on a condition, two numbers are shown, separated by a slash: first
  the time when the branch is taken (or the instruction repeats), then the
  time when it isn't (or the repeat has ended). This is the order of the
  instruction table's T-states column. So `jr nz` is `12/7`, and `ldir` is
  `21/16`, the first number being each pass through the loop except the last.
- The running total always adds the second number, the one without the
  branch. It doesn't follow jumps.
- The total restarts at zero on any line that defines a symbol, such as a
  label, since the IDE assumes the label starts a loop. The line that defines
  the label is counted in the new total.
- Lines without an instruction, such as `db`, comments, and blank lines, show
  nothing and don't change the total, unless they define a symbol.
- A macro call or an `#include` line counts everything it expands to. Its
  number after the plus sign is the sum of those instructions' times, the
  first with every branch taken and the second with none. A label inside the
  macro or the included file doesn't restart the total.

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
usually zeros where the bad value was, so neither the IDE's exports nor the tool
will write a file when there's an error. Run in the IDE still runs the bytes
it has.

An error inside a macro expansion shows on the line that called the macro, as
well as on the expanded line (see [Errors in macros](#errors-in-macros)). An
error in an included file shows on the `#include` line too, after the file's
name and line number (see [Including files](#including-files)).

This section is a catalog: each entry has the message, what causes it, and a
link to the section that explains it. Messages with a value in them are shown
with a placeholder, such as `X` for a name. The groups are syntax, symbols and
expressions, directives, macros and conditionals, and files and scopes.

#### Syntax errors

`unknown mnemonic "X"`
: The first word on the line, which isn't in the first column, isn't an
  instruction, a directive, or a macro. If the word is followed by a colon, the
  message adds `(if it's a label, unindent it)`. See [Line
  structure](#line-structure).

`"X" in the first column is a label; indent it, or add a colon to keep it a label`
: An instruction or directive starts in the first column, where it would be a
  label. It's allowed when a colon or another instruction, directive, or macro
  call follows it. See [Line structure](#line-structure).

`invalid operands for X: OPERANDS`, `X takes no operands`, `missing operands for X`
: The operands of mnemonic `X` don't match any form of it. `OPERANDS` is the
  operands as written. See the table for `X` in the [instruction
  table](#instruction-table). `%1010` isn't a binary number here (see
  [Numbers](#numbers)), so `ld a,%1010` is an instruction with an operand it
  doesn't take.

```asm
        ld ixh,h            ; => error: invalid operands for ld: ixh,h
        ld a,%1010          ; => error: invalid operands for ld: a,%1010
        nop 5               ; => error: nop takes no operands
        push                ; => error: missing operands for push
        ld a,(1             ; => error: missing close parenthesis
        ld a,"abc"          ; => error: invalid character constant
```

`invalid number`, `found H at end of non-hex number: TEXT`, `"$X" isn't a hex number; for the address, put a space after the $`, `invalid character "C"`, `string is missing end quote`
: Part of the line can't be read at all: a number with a prefix and no digits,
  a suffix that doesn't match the digits (also `O`, `B`, and `D`), a `$` word
  that isn't a hex number, a character that isn't part of the syntax, or a
  string with no closing quote. This
  message replaces whatever the rest of the line would have reported. See
  [Numbers](#numbers) and [Characters and strings](#characters-and-strings).

```asm
        ld a,18o            ; => error: found O at end of non-octal number: 18o
        dw 19b              ; => error: found B at end of non-binary number: 19b
        dw 0xg              ; => error: invalid number
        db 5 @              ; => error: invalid character "@"
        db "abc             ; => error: string is missing end quote
```

`N is not a valid value for X`
: An operand that allows only certain values has another one, such as the
  interrupt mode of `im`, the bit number of `bit`, `res`, and `set`, the `0` of
  `out (c),0`, and the target of `rst`. The message shows the value in decimal,
  then the allowed values, except for `rst`.
  See [Operands that allow only some
  values](#operands-that-allow-only-some-values) and [RST
  operands](#rst-operands).

`syntax error ("TEXT")`
: The assembler found `TEXT` where it didn't expect it, such as extra text after
  a complete operand. See [Numbers](#numbers).

```asm
        dw 1 2              ; => error: syntax error ("2")
        db ,1               ; => error: syntax error (",")
        dw 12zz             ; => error: syntax error ("zz")
```

`syntax error at end of line`
: An expression or an operand is missing at the end of the line.

```asm
        dw 2+               ; => error: syntax error at end of line
        org                 ; => error: syntax error at end of line
```

`invalid character constant`
: A quoted string with no characters, or more than two, where a single value
  is needed.
  See [Characters and strings](#characters-and-strings).

`invalid expression for +dd offset`
: The offset in `(ix...)` or `(iy...)` isn't empty and doesn't start with `+` or
  `-`. See [Index register offsets](#index-register-offsets).

#### Symbol and expression errors

`unknown identifier "X"`
: A name is used but never defined, or is defined only below an `end`, or inside
  a `#local` block you've left. See [Forward references](#forward-references),
  [END](#end), and [Local scopes](#local-scopes).

`X's value doesn't settle between passes`
: The assembler made 10 passes and the symbol's value still changed, as when a
  `ds` depends on the address of a label after it. See [Forward
  references](#forward-references).

`"X" is a register, so it can't be a label`, `"X" is a flag, so it can't be a label`
: A register or flag name, such as `hl` or `m`, in the first column, where a
  label would be. See [Reserved names](#reserved-names).

`label "X" not yet defined here`
: A symbol has more than one definition with different values, and you used it
  above the first one. See [Redefining a symbol](#redefining-a-symbol).

`X is already defined with a different value`
: A label or an `equ` constant is defined again with another value. Only a
  variable, defined with `defl` or `=`, can change value. A label in a macro
  that's called twice is defined twice. See [Redefining a
  symbol](#redefining-a-symbol) and [Labels in macros](#labels-in-macros).

`missing close parenthesis`
: An opening parenthesis in an expression has no match. See
  [Parentheses](#parentheses).

`ternary expression is missing colon`
: A `?` without its `:`. See [Truth values](#truth-values).

`destination is too far by N byte(s) for relative jump`
: A `jr` or `djnz` target is out of range, by `N` bytes. For `jr` the message
  continues with `; use jp`. See [Relative jump range](#relative-jump-range).

`N doesn't fit in a byte (-128 to 255)`, `N doesn't fit in a word (-32768 to 65535)`, `N doesn't fit in a long (-2147483648 to 4294967295)`
: A value is too big or too small for where it's stored. The line still gets
  the low bits of the value. See [Arithmetic](#arithmetic).

`index offset N is out of range (-128 to 127)`
: The offset in `(ix+d)` or `(iy+d)` doesn't fit in a signed byte. See [Index
  register offsets](#index-register-offsets).

`address N is out of range (0 to 65535)`
: An `org` address is negative or above 64K. See [ORG](#org).

`division by zero`
: The right side of `/`, `%`, or `mod` is 0. See [Division](#division).

`shift count N is negative`
: The right side of `<<`, `>>`, `shl`, or `shr` is below zero. See
  [Arithmetic](#arithmetic).

#### Directive errors

`must have label for constant`
: `equ` needs a symbol to define, in the first column. See [EQU](#equ).

`alignment value expected`
: The operand of `align` is zero or negative. See [ALIGN](#align).

`length cannot be negative`
: The operand of `defs` is below zero. See [DEFS](#defs).

`X takes a length, not a string (use db for text)`, `dc takes one string, or a length and a value`
: The first operand of `defs` or one of its spellings is a string of two or
  more characters. `dc` takes a string only when it's alone on the line. See
  [DEFS](#defs) and [`dc` with a string](#dc-with-a-string).

`dc needs at least one character`
: The string of `dc` is empty. See [`dc` with a string](#dc-with-a-string).

`error`
: The [ERROR](#error) directive reports the rest of the line as the message,
  or `error directive` if there's nothing after it.

`must specify target`, `unknown target X`, `target "X" must not be in quotes`, `segment name expected`
: A [#TARGET](#hash-target) with no operand, with a target other than `bin` or
  `rom`, or with a target in quotes, and a [#CODE](#hash-code) with no segment
  name.

#### Macro and conditional errors

`else without if`, `endif without if`, `missing endif for if`, `second else for the same if`
: An `else` or `endif` with no open `if`, an `if` that's never closed (the
  error is on the `if` line), and an `if` with two `else` lines. See [Else
  branches](#else-branches).

`if condition changed after the first pass; define its symbols above the if`
: The condition uses a symbol that's defined below the `if`, with a value other
  than 0. See [Forward references in
  conditions](#forward-references-in-conditions).

`endm outside of macro definition`
: An `endm` with no open macro definition. After a macro definition that has an
  error, its body is assembled as ordinary lines and its `endm` reports this
  too (see [Cascading errors](#cascading-errors)). See [Defining a
  macro](#defining-a-macro).

`must specify name of macro`, `macro "X" already defined`, `"X" is an instruction, so it can't be a macro name`, `"X" is a directive, so it can't be a macro name`, `"X" is a register, so it can't be a macro name`, `"X" is a flag, so it can't be a macro name`, `macro has no endm`, `macros can't be defined inside macros`
: A `macro` with no name, a macro name defined twice (macro names ignore case),
  a macro named after an instruction, a directive, a register, or a flag, a
  definition that runs to the end of the file, and a `macro` line inside
  another macro's body. See [Defining a macro](#defining-a-macro), [Calling a
  macro](#calling-a-macro), and [Reserved names](#reserved-names).

`Inconsistent tags in macro: A and B`, `expected macro parameter name`
: The parameters of a macro use different tag characters, or an item in the
  parameter list isn't a name. See [Parameters and tags](#parameters-and-tags).

`macro calls nested more than 100 deep`, `macros expanded to more than 200000 lines`
: A macro that calls itself, directly or through other macros, with no
  condition to stop it. See [Errors in macros](#errors-in-macros).

`macro missing "P" argument`, `macro got too many arguments (N instead of M)`
: A macro call has fewer or more arguments than the macro has parameters. `P` is
  the first parameter with no value.

`missing macro argument after comma`, `Missing > after < in macro argument`, `string is missing end quote`
: A macro call ends in a comma, an argument that starts with `<` has no closing
  `>`, or a quoted argument has no closing quote. See [Calling a
  macro](#calling-a-macro).

#### File and scope errors

`missing included filename`, `cannot read file PATH`
: An `#include` with no file, or with one that doesn't exist or can't be read.
  `PATH` is the name resolved against the including file's folder. See
  [Including files](#including-files).

`PATH includes itself`, `includes nested more than 64 deep`
: An `#include` of a file that's already being included, directly or through
  other files, and includes nested too deeply. See [Including
  files](#including-files).

`unknown identifier X`
: In `#include X`, the word after `#include` isn't `library` and isn't a
  string.

`missing library directory`, `can't read directory "PATH"`
: An `#include library` with no folder, or with one that can't be read. See
  [Libraries](#libraries).

`must specify pathname of file to insert`, `file "PATH" not found`
: An `#insert` whose operand isn't a string, or whose file doesn't exist. See
  [Inserting binary files](#inserting-binary-files).

`must specify directive after #`, `unknown directive #X`
: A line starting with `#` that has no name, or a name that isn't one of the `#`
  directives in the [directive table](#directives).

```asm
#                           ; => error: must specify directive after #
```

`#endlocal without #local`, `#endinsert without #insert`
: A closing directive with nothing to close. See [Unbalanced
  scopes](#unbalanced-scopes) and [Inserting text](#inserting-text).

`missing #endlocal`, `missing #endinsert`
: A `#local` or an inline `#insert` is still open at the end of the program. The
  message is on the line that opened it.

#### Cascading errors

One mistake usually gives one error. An `if` whose condition has an error is
still opened, as false, so its `else` and `endif` don't give errors of their
own:

```asm
        if nope             ; => error: unknown identifier "nope"
        db 1                ; => nothing
        else
        db 2                ; => 02
        endif
```

A macro definition whose first line has an error still has its body read up to
`endm`, so the body isn't assembled as code. The macro isn't defined, though, so
each call to it gives `unknown mnemonic`. See [Errors in
macros](#errors-in-macros).

#### Internal errors

A few messages report a situation that shouldn't occur, such as
`Identifier X was not defined in pass 1`, `did not find arg`, or `multiple
expressions for arg`. They point to a problem inside the assembler, not in your program.
