## Output and errors

### Exporting

The IDE assembles your program as you type. The File > Export menu turns the
result into a file, and Run loads it straight into the emulator. Each export
item downloads a file named after your program, plus the extension.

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
The `--edtasm` flag assembles in [EDTASM mode](#edtasm-mode).

The source file can be text, with any computer's line endings, including the
TRS-80's carriage return, or a file that EDTASM saved, with a line number at
the start of each line. The tool skips the line numbers, and assembles such a
file in EDTASM mode automatically. It does the same for a file with EDTASM's
header (the byte `D3h` and a name) but no line numbers, as EDAS can save it, and
for a file saved by Zeus, whose lines hold
their mnemonics and registers as one-byte codes: the tool reads it as the text
those codes stand for. Zeus evaluates expressions left to right as EDTASM does,
but its `IF` ... `ENIF`, `GET`, and `#` (exclusive or) aren't supported. A text
file saved on a TRS-80 ends at
its first `1Ah` byte, so the tool stops there and ignores the bytes after it,
which are left over from an older version of the file. If the file isn't valid
UTF-8, as when a string holds the TRS-80's graphics characters (`80h` to `FFh`),
each byte is one character, with that code.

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

The listing ends with a symbol table, sorted by name, with each value in hex and
decimal:

```text
Symbols:

DEBUG  = 0001      1  unused
msg      5208  21000
start    5200  20992
vdchar   0033     51  predefined
WIDTH  = 0040     64
```

An `=` marks a constant or variable, as opposed to a label. A variable has its
last value. The notes are `unused`, for a symbol that nothing refers to,
`predefined`, for one that the assembler defines, listed only if the program
uses it, and `undefined`. Symbols that `nolist` hides are in the table, but those
in a [local scope](#local-scopes) aren't, unless they're made global with `::`.

For what the IDE does when the source has no entry address, see [Entry address and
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
one in the source, which isn't always the lowest address.

#### CMD files

A `.cmd` file is a sequence of blocks, each with a type byte and a length. The
IDE writes these kinds, in this order:

1. A header block with the program name, in upper case. The name isn't
   shortened or padded.
2. In [EDTASM mode](#edtasm-mode), one copyright block for each [`com`](#com)
   line, with its text, one byte per character. Text over 255 characters is
   cut.
3. One load block for each run of consecutive bytes, sorted by load address.
   A block holds at most 256 bytes of code, so a longer run is split.
4. A transfer block with the entry address.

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
