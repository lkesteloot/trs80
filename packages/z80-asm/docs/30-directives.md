## Directives

The table below lists every directive. Each links to its section, which starts
with the forms it accepts.

<!-- generated: directive-summary -->

### Symbol definitions

<!-- TODO: A table with `equ`, `defl`, and `=` as rows, and as columns: whether the symbol can be used before it is defined, whether it can be redefined (and to a different value), and the error otherwise. A tested example for each cell. -->

### .TITLE

<!-- TODO: Synopsis (asm-untested block), then description. Operand is a string. -->

### ERROR

<!-- TODO: Synopsis, then what it does (forces an error), with an `=> error:` example. -->

### DEFB

<!-- TODO: Every alias (see PSEUDO_DEF_BYTES), syntax, mixing strings and numbers, `.asciz`'s terminator, `.text`, how `defm` differs. Examples with bytes. -->

### DEFW

<!-- TODO: Every alias, syntax, operands, edge cases. Examples with bytes. -->

### .LONG

<!-- TODO: 32-bit values and their byte order. Examples with bytes. -->

### EQU

<!-- TODO: Every alias (`.equ`, `defl`, `=`); see also "Symbol definitions" above. Note that `set` isn't supported because it is a Z80 instruction. -->

### ORG

<!-- TODO: Every alias (`.org`, `.loc`), and how `org` interacts with `$`. -->

### ALIGN

<!-- TODO: Fill bytes until the address is a multiple of the operand. Examples. -->

### DEFS

<!-- TODO: Every alias (see PSEUDO_FILL), the fill value. `dc` here is only a fill (`dc 3,5` gives `05 05 05`); zmac's `dc` also makes a string with the high bit set on its last character. Note that and link to the porting chapter. -->

### MACRO

<!-- TODO: Synopsis; details are in the Conditionals and macros chapter, so link to it. -->

### ENDM

<!-- TODO: Synopsis; link to the Conditionals and macros chapter. -->

### IF

<!-- TODO: Synopsis and the `cond` alias; details are in the Conditionals and macros chapter. -->

### ELSE

<!-- TODO: Synopsis; link to the Conditionals and macros chapter. -->

### ENDIF

<!-- TODO: Synopsis and the `endc` alias; link to the Conditionals and macros chapter. -->

### END

<!-- TODO: The optional entry address or label, and what happens without it. -->

### #TARGET

<!-- TODO: From zasm (say so). What is supported: "bin" or "rom"; what it changes, if anything. -->

### #CODE

<!-- TODO: From zasm (say so). Segment name, start address or `*`, length; what is and isn't used. -->

### #INCLUDE

<!-- TODO: Synopsis; details are in the Files and scopes chapter, so link to it. -->

### #LOCAL

<!-- TODO: Synopsis; link to the Files and scopes chapter. -->

### #ENDLOCAL

<!-- TODO: Synopsis; link to the Files and scopes chapter. -->

### #INSERT

<!-- TODO: Synopsis; link to the Files and scopes chapter. Note that `#endinsert` closes the filename-less form but has no entry in getAsmDirectiveDocs(). -->
