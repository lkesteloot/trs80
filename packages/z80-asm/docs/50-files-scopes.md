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
you had pasted them there. See [#INCLUDE](#hash-include) for the other spellings.

The included file defines symbols like any other lines do, so the usual use is
for constants and routines that several programs share:

```asm
#include "defs.asm"
    ld a,five           ; => 3E 05
```

The filename can be in quotes or not. Without quotes it runs to the next space,
tab, or comma, and it can have any characters, so `../lib/defs.asm` works.

```asm
#include defs.asm
    ld a,five           ; => 3E 05
```

Other assemblers' spellings work too, with or without quotes and without the `#`.
`include` and `read` are the same as `#include`. `*include`, `*get`, and `*inc` are too, but only
in the first column (so `*include defs.asm` includes a file).
`maclib name` includes `name.lib`, adding the `.lib` itself. A label
on the line is defined at the current address, as on any other line, and the
directive does nothing in a section skipped by `if`.

```asm
here:   include "defs.asm"
    read defs.asm
*get defs.asm
    ld hl,here          ; => 21 00 00
```

TRS-80 programs name files as `NAME/EXT`, and EDTASM's relatives add `/ASM`
to a name with no extension. If a file isn't found by the name as written, it's
looked for by that name's TRS-80 form: `NAME/EXT` becomes `NAME.EXT` (with one
slash and an extension of up to three letters), `.ASM` is added to a name with
no extension, a drive number such as `:1` is dropped, and the case of the name
doesn't matter. So `*GET DEFS/ASM` and `*GET DEFS:1` both include `defs.asm`:

```asm
*GET DEFS/ASM
*GET DEFS:1
    ld a,five           ; => 3E 05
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

#### Including a file once

`import "filename"` is like `#include`, except that it does nothing when the file
has already been brought in. That makes it safe for a file that every module needs,
no matter how many of them ask for it:

```asm
    import "twice.asm"
    import "twice.asm"
    import twice.asm
    jp after            ; => C3 05 00
after:
```

The `twice.asm` file has two `nop` instructions, and they're assembled only once,
so `after` is at 3 + 2 = 5. The second and third `import` lines do nothing, and aren't errors.

A file counts as brought in when anything has included it, with any spelling of
`include`, with `import`, or through `#include library`. Files are compared by their full paths, so two names for one
file, such as `inc/../defs.asm` and `defs.asm`, are the same file:

```asm
#include "defs.asm"
    import "inc/../defs.asm"
    ld a,five           ; => 3E 05
```

Only `import` checks. An `include` or `#include` of a file that has already been
imported includes it again.

#### Libraries

`#include library "directory"` includes only the files of a directory that the
program needs. It looks at the symbols that the program has used up to that
point but doesn't define, and for each one includes the file with that name.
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

A file is included when all of these hold:

- Its extension is `.s`, `.ass`, or `.asm`, in any case. Files with other
  extensions are ignored.
- Its name without the extension is the name of a symbol that the program has
  used above the directive and doesn't define. Like symbol names, file names
  are compared in any case.

A symbol that the program defines above the directive isn't looked up in the
library:

```asm
print:
    ret
    call print          ; => CD 00 00
    #include library "lib"
```

Names are compared without the extension, so two files with the same name and
different extensions are an error when the symbol is used, since either could be
the one that's meant. Files with other extensions aren't included, and the
case of the name and extension doesn't matter.

The files that the directive includes can use more of the library, and those
files are included too, after them. Here `dep.s` calls `helper`, so
`helper.asm` comes after it. (`dep.s` is 4 bytes and `helper.asm` is 1, so
`after` is at 6 + 4 + 1 = 11.)

```asm
    call dep            ; => CD 06 00
    jp after            ; => C3 0B 00
    #include library "lib"
after:
```

Symbols that the program uses after the directive aren't seen by it.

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
directive, as for `#include`. See [#INSERT](#hash-insert). `incbin "filename"` is the
same, and either spelling can leave out the quotes.

```asm file=data.bin
ABC
```

```asm
#insert "data.bin"      ; => 41 42 43
```

Here the file holds the three characters `ABC` and no newline, so those are
the three bytes.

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

This is especially handy for the label `loop`:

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

### Paths

Every path in `#include` and `#insert` (and their other spellings, such as `include`,
`import`, and `incbin`), and the directory in `#include library`, is relative to the directory of the file that has the
directive. It isn't relative to the main file or to the directory where the
assembler was run, so a file can include its neighbors by name, wherever it's
included from.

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

