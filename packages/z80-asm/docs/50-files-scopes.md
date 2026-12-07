## Files and scopes

The examples in this chapter use these files:

```asm file=defs.asm
five equ 5
```

```asm file=twice.asm
    nop
    nop
```

```asm file=inner.asm
    db 1
```

```asm file=inc/inner.asm
    db 2
```

```asm file=inc/outer.asm
    #include "inner.asm"
    db 3
```

### Including files

`#include "filename"` assembles the lines of another file at that point, as if
you had pasted them there. See [#INCLUDE](#hash-include) for the short form.

The included file defines symbols like any other lines do, so the usual use is
for constants and routines that several programs share:

```asm
#include "defs.asm"
    ld a,five           ; => 3E 05
```

The `#include` line itself produces no bytes. The bytes come from the lines of
the included file, which the assembler lists after it. You can see their size in
the address of the next label:

```asm
    jp after            ; => C3 05 00
#include "twice.asm"
after:
```

Here `twice.asm` has two `nop` instructions, so `after` is at 3 + 2 = 5.

An error on a line of the included file is reported on that line of the included
file. It isn't copied to the `#include` line, which looks fine:

```asm file=bad.asm
    ld a,
```

```asm
#include "bad.asm"      ; => nothing
```

The filename must be in quotes, and the file must exist. Anything after the
filename is an error, but the file is included anyway:

```asm
#include "missing.asm"      ; => error: cannot read file ./missing.asm
#include nothing           ; => error: unknown identifier nothing
#include                    ; => error: missing included filename
#include "defs.asm" junk    ; => error: syntax error
```

An included file can include other files. The path in an `#include` is relative
to the directory of the file that has it, so a file in `inc/` that says
`#include "inner.asm"` gets `inc/inner.asm`, not the `inner.asm` next to the main
file (see [Paths](#paths)). Here `inc/outer.asm` includes its neighbor, then has
`db 3`, so the bytes are 02 03:

```asm
    jp after            ; => C3 05 00
#include "inc/outer.asm"
after:
```

The same file can be included more than once. The lines are assembled again each
time, so a label in it is defined again, which is only valid when the value
doesn't change (as for a constant):

```asm
#include "defs.asm"
#include "defs.asm"
    ld a,five           ; => 3E 05
```

A file can't include itself, directly or through other files, since that would
never end. Includes can nest at most 64 deep.

```asm
#include "example.asm"  ; => error: ./example.asm includes itself
```

#### Libraries

`#include library "directory"` includes only the files of a directory that the
program needs. It looks at the symbols that the program has used up to that
point but hasn't defined, and for each one includes the file with that name.
So you can keep a directory of routines, call them freely, and only the ones you
call are assembled.

These files are the library for the examples:

```asm file=lib/print.asm
print:
    ld a,1
    ret
```

```asm file=lib/clear.asm
clear:
    xor a
    ret
```

```asm file=lib/unused.asm
unused:
    ld a,2
    ret
```

```asm file=lib/both.asm
both:
    nop
    ret
```

```asm file=lib/both.s
both_s:
    ret
```

```asm file=lib/dep.s
dep:
    call helper
    ret
```

```asm file=lib/helper.asm
helper:
    ret
```

```asm file=lib/early.asm
early:
    nop
```

```asm file=lib/notes.txt
notes:
    ret
```

```asm file=lib/Capital.asm
capital:
    ret
```

```asm file=lib/shout.ASM
shout:
    ret
```

The directive goes after the code that uses the symbols, typically at the end of
the file. The library files are assembled where the directive is, so `print` here
is at address 4, right after the `ret`:

```asm
    call print          ; => CD 04 00
    ret                 ; => C9
    #include library "lib"
```

Only `print` is included, not `clear` or `unused`. Calling a second routine
includes that one too:

```asm
    call print          ; => CD 07 00
    call clear          ; => CD 0A 00
    ret                 ; => C9
    #include library "lib"
```

The library files are included in the order that the directory lists them, so the
address of each one depends on that order. (Here the directory lists `print.asm`
before `clear.asm`, so `print` is at 7, after the two calls and the `ret`, and
`clear`, at 10, follows `print`'s three bytes.) `trs80-tool` gets the order from
the operating system's directory listing.

A file is included when all of these hold:

- Its extension is `.s`, `.ass`, or `.asm`, in lower case. Files with other
  extensions are ignored.
- Its name without the extension is the name of a symbol that the program has
  used but not defined before the directive. Symbol names are converted to
  lower case, but file names aren't, so a library file's name has to be in lower
  case to match.

A symbol that the program defines above the directive isn't looked up in the
library:

```asm
print:
    ret
    call print          ; => CD 00 00
    #include library "lib"
```

Names are compared without the extension, so two files with the same name and
different extensions both get included when the symbol is used:

```asm
    call both           ; => CD 04 00
    ret                 ; => C9
    #include library "lib"
```

Here `both.asm` and `both.s` are both included, though the program uses only
`both`. Files with the wrong extension, or in the wrong case, aren't:

```asm
    call notes          ; => error: unknown identifier
    call Capital        ; => error: unknown identifier
    call shout          ; => error: unknown identifier
    #include library "lib"
```

The directive adds files once, at the point where it appears. It doesn't look at
the files it includes, so a library file that needs another library file doesn't
get it. Here `dep.s` is included, but its `call helper` finds nothing, so the
error is on that line in `dep.s`:

```asm
    call dep            ; => CD 03 00
    #include library "lib"
```

A second `#include library` line after the first does include it, because by then
the first has brought in the `call helper`, whose symbol isn't defined yet. (Here
`dep.s` is 4 bytes and `helper.asm` is 1, so `after` is at 6 + 4 + 1 = 11.)

```asm
    call dep            ; => CD 06 00
    jp after            ; => C3 0B 00
    #include library "lib"
    #include library "lib"
after:
```

Symbols that the program uses after the directive aren't seen by it. A directory
that can't be read is an error, and so is a missing directory name:

```asm
    #include library "lib"
    call print          ; => error: unknown identifier
    #include library "nowhere" ; => error: can't read directory
    #include library           ; => error: missing library directory
```

A symbol that's used before the directive but defined after it is still included
from the library, because it isn't defined yet when the directive is processed.
Then it's defined twice, by the library file and below the directive:

```asm
    call early          ; => error: not yet defined here
    #include library "lib"
early:                  ; => error: early is already defined with a different value
    ret
```

The directory is relative to the directory of the file that has the
`#include`, as for a regular include. In an included file, that's the included
file's own directory. Here `inc/uses_deep.asm` finds `inc/libs`:

```asm file=inc/libs/deep.asm
deep:
    ret
```

```asm file=inc/uses_deep.asm
    call deep
    #include library "libs"
```

```asm
    #include "inc/uses_deep.asm"
    jp after            ; => C3 07 00
after:
```

Here `jp` is 3 bytes, `inc/uses_deep.asm` has a `call` (3 bytes), and `deep` is a
`ret` (1 byte), so `after` is at 7.

### Inserting binary files

`#insert "filename"` puts the bytes of a file into the output at that point,
without assembling them. The path is relative to the file that has the
directive, as for `#include`. See [#INSERT](#hash-insert).

```asm file=data.bin
ABC
```

```asm
#insert "data.bin"      ; => 41 42 43
```

Here the file holds the three characters `ABC` and no newline, so those are
the three bytes. The bytes take up space like any other, so labels after the
directive are moved forward:

```asm
start:
#insert "data.bin"
    db $-start          ; => 03
```

A file that can't be read is an error. So is a filename with a missing end quote,
though the message for that one is `must specify pathname of file to insert`:

```asm
#insert "missing.bin"   ; => error: not found
#insert "data.bin       ; => error: must specify pathname
```

#### Inserting text

With no filename, `#insert` starts a section of text that ends at `#endinsert`.
The lines between them aren't assembled. Each one becomes one byte per character,
followed by a newline (0x0A). The two marker lines produce no bytes:

```asm
#insert
Hi
  ld a,1 ; not code
#endinsert
    db 1                ; => 01
```

To see what a section produces, look at its size. This one is `abc` (3 bytes), a
newline, `de` (2), a newline, and an empty line, which is just its newline, so
3 + 1 + 2 + 1 + 1 = 8 bytes:

```asm
start:
#insert
abc
de

#endinsert
    db $-start          ; => 08
```

The `#insert` line can be indented, but `#endinsert` must start in the first
column, because that's the only place the assembler looks for it. An indented one
is inserted as text, and the section continues. Here the text is `x` and its
newline (2), the indented line of 14 characters and its newline (15), and `y` and
its newline (2), which is 19, or 0x13, bytes:

```asm
start:
#insert
x
    #endinsert
y
#endinsert
    db $-start          ; => 13
```

The marker can have a comment after it. A `#endinsert` with no `#insert` is an
error, and so is a section that's never closed, which is reported on the last
line of the file:

```asm
#endinsert              ; => error: #endinsert without #insert
#insert
text                    ; => error: missing #endinsert
```

The text in the section can be anything, including lines that look like
directives, since it isn't looked at. In particular a `#include` in it isn't done:

```asm
start:
#insert
    #include "defs.asm"
#endinsert
    db $-start          ; => 18
```

(That's the 23 characters of the `#include` line and its newline.)

The IDE uses the section's boundaries to show its contents as plain data instead
of source, and to turn off auto-complete inside it. The assembled lines in the
section have `insideInsert` set, and the two marker lines don't.

Each character becomes a value equal to its character code. A character with a
code above 255, such as the euro sign, isn't truncated to a byte, so keep the text
to ASCII.

### Local scopes

A symbol is global unless it's in a local scope, which starts at `#local` and
ends at the matching `#endlocal`. Labels and constants defined between them can
be used only there. Use local scopes in a routine, or in a file you include,
to keep its names from clashing with the program's. See [#LOCAL](#hash-local) and
[#ENDLOCAL](#hash-endlocal).

```asm
#local
temp equ 4              ; => nothing
    ld a,temp           ; => 3E 04
#endlocal
    ld a,temp           ; => error: unknown identifier
```

The same name can be defined in separate scopes, each time with its own value:

```asm
#local
count equ 1
    ld a,count          ; => 3E 01
#endlocal
#local
count equ 2
    ld a,count          ; => 3E 02
#endlocal
```

This also works for labels:

```asm
#local
loop: nop
    jp loop             ; => C3 00 00
#endlocal
#local
loop: nop
    jp loop             ; => C3 04 00
#endlocal
```

#### Seeing out of a scope

A scope can use global symbols, whether they're defined before it or after it:

```asm
base:   nop
#local
    jp base             ; => C3 00 00
    jp later            ; => C3 07 00
#endlocal
later:  nop
```

A local symbol with the same name as a global one hides it inside the scope. Code
outside the scope sees the global:

```asm
point:  nop
#local
point:  nop
    jp point            ; => C3 01 00
#endlocal
    jp point            ; => C3 00 00
```

Scopes nest, and an inner scope can use the symbols of the outer ones, but not the
other way around:

```asm
#local
outer: nop
#local
inner: nop
    jp outer            ; => C3 00 00
    jp inner            ; => C3 01 00
#endlocal
    jp outer            ; => C3 00 00
    jp inner            ; => error: unknown identifier
#endlocal
```

#### Global symbols inside a scope

A label with two colons is global even if it's defined inside a scope. This is how a
routine can export its main label and keep its other labels private:

```asm
#local
entry:: nop
inside: nop
#endlocal
    jp entry            ; => C3 00 00
    jp inside           ; => error: unknown identifier
```

The same works for a constant:

```asm
#local
limit:: equ 5
#endlocal
    ld a,limit          ; => 3E 05
```

Macros aren't scoped. A macro defined in a scope can be called
after it:

```asm
#local
    macro one
    db 1
    endm
#endlocal
    one                 ; => 01
```

#### Unbalanced scopes

An `#endlocal` with no `#local` is an error. So is a `#local` that's never closed,
which is reported on the last line:

```asm
#endlocal               ; => error: #endlocal without #local
#local
    nop                 ; => error: missing #endlocal
```

### Paths

Every path in `#include` and `#insert`, and the directory in
`#include library`, is relative to the directory of the file that has the
directive. It isn't relative to the main file or to the directory where the
assembler was run, so a file can include its neighbors by name, wherever it's
included from.

The assembler works out the full name by putting the directive's path after the
directory of the current file, with `/` as the separator. A path that starts with
`/` is used as is, and starts over. The assembler doesn't simplify `..` or `.`; it passes
the result to the host's file system. That means the host decides what a
path like `../common/defs.asm` or an absolute path means.

Here's how the two programs that use this assembler provide the files:

- **`trs80-tool asm`** reads the files from disk. The main file is the path you
  give on the command line, relative to the directory where you run the tool.
  Includes are relative to the file that has them, so a program that you
  assemble as `src/game.asm` that says `#include "sprites/x.asm"` reads
  `src/sprites/x.asm`. A library directory is read with the ordinary directory
  listing, in whatever order the operating system returns it.
- **The IDE** assembles the one program in its editor, as a file it calls
  `current.asm`, and has no other files. It answers every request for a file or
  a directory with "not found", so `#include "file"`, `#insert "file"`, and
  `#include library "dir"` always give an error there. The filename-less
  `#insert`, which needs no file, works. To share code between programs, use
  `trs80-tool`.

When the main file has no directory, as in the examples in this manual, the
assembler treats its directory as `.`, so a relative path comes out as `./name`.
You'll see that in messages like `cannot read file ./missing.asm`.
