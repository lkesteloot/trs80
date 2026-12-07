## Instructions

This chapter covers how the assembler reads Z80 instructions: the operand
syntax it accepts, the undocumented instructions it knows, the alternate
spellings and shorthands it adds to the Zilog syntax, and a table of every
instruction. The tables are generated from the same data the assembler uses
(the z80-inst package), so they list exactly what assembles.

Mnemonics, register names, and condition names are not case sensitive (see
[Case sensitivity](#case-sensitivity)).

```asm
    ld a,(hl)       ; => 7E
    LD A,(HL)       ; => 7E
    Ld A,Ixh        ; => DD 7C
```

### Operand syntax

#### Operand names in the tables

The instruction table writes operands that the assembler reads as expressions
with these names:

- `nn` is an 8-bit value, as in `ld a,nn`, from -128 to 255 (see
  [Arithmetic](#arithmetic)).
- `nnnn` is a 16-bit value, stored low byte first, from -32768 to 65535.
- `dd` is the displacement of an index register, as in `(ix+dd)`.
- `offset` is the target address of a relative jump (`jr` and `djnz`), not the
  displacement. The assembler computes the displacement.

```asm
    ld a,255        ; => 3E FF
    ld a,300        ; => error: 300 doesn't fit in a byte
    ld hl,0ffffh    ; => 21 FF FF
    ld hl,12345h    ; => error: 74565 doesn't fit in a word
    jr $            ; => 18 FE
```

#### Parentheses and indirection

Parentheses around an operand mean "the memory at this address". Without them,
the operand is a value.

```asm
    ld a,5          ; => 3E 05
    ld a,(5)        ; => 3A 05 00
    ld hl,5         ; => 21 05 00
    ld hl,(5)       ; => 2A 05 00
```

An operand is indirect when the whole operand is in parentheses: it starts with
`(` and ends at the matching `)`. So `ld a,(1+2)` loads from address 3. When
the operand goes on after the matching `)`, as in `ld a,(2+3)*4`, the
parentheses only group part of an expression, and the operand is a value, if
the instruction takes one there. To use such an expression as an address, wrap
the whole of it in another pair of parentheses.

```asm
    ld a,(1+2)      ; => 3A 03 00
    ld a,(2+3)*4    ; => 3E 14
    ld a,(1)+(2)    ; => 3E 03
    ld a,((2+3)*4)  ; => 3A 14 00
    ld hl,(4000h)+1 ; => 21 01 40
    cp (1+2)*3      ; => FE 09
    jp (5)+1        ; => C3 06 00
```

An instruction that has no form taking a value there still needs a memory
reference, so an operand that goes on after its `)` is an error. The same is
true of an index register: `(ix+1)` is `ix` with a displacement, and an
expression after it is an error.

```asm
    ld (5)+1,a      ; => error
    ld a,(ix+1)*2   ; => error
```

Directives such as `db` and `dw` aren't instructions, so they don't have this
problem. See [Parentheses](#parentheses) for grouping in expressions.

Square brackets aren't parentheses: they only group, and never make a memory
reference. See [Parentheses](#parentheses).

```asm
    ld a,[5]        ; => 3E 05
    ld a,([5])      ; => 3A 05 00
```

#### Optional A on arithmetic

For the eight-bit arithmetic and logic instructions, the `a,` destination is
optional. `add b` and `add a,b` assemble to the same byte, and likewise for
`adc`, `sub`, `sbc`, `and`, `xor`, `or`, and `cp`. The sixteen-bit forms keep
their destination: `add hl,bc` has no short form.

```asm
    add a,b         ; => 80
    add b           ; => 80
    add a,5         ; => C6 05
    add 5           ; => C6 05
    sub b           ; => 90
    sub a,b         ; => 90
    cp a,5          ; => FE 05
    adc (hl)        ; => 8E
    sbc 5           ; => DE 05
    add hl,bc       ; => 09
    add a           ; => 87
    sub a           ; => 97
    add a,hl        ; => error
    sbc hl          ; => error
```

#### Register-indirect jumps

`jp (hl)` jumps to the address in HL, despite the parentheses. The assembler
also accepts it without them, as `jp hl`. The same goes for `jp (ix)` and
`jp (iy)`.

```asm
    jp (hl)         ; => E9
    jp hl           ; => E9
    jp (ix)         ; => DD E9
    jp ix           ; => DD E9
    jp (iy)         ; => FD E9
    jp iy           ; => FD E9
    jp (bc)         ; => error
    jp (ix+5)       ; => error
```

#### Exchange instructions

`ex` accepts its two operands in either order, for `ex de,hl`, `ex (sp),hl`,
`ex (sp),ix`, `ex (sp),iy`, and `ex af,af'`. The shadow register is written
`af'`; plain `af,af` isn't an instruction. `ex de,(sp)` and `ex bc,hl` don't
exist.

```asm
    ex de,hl        ; => EB
    ex hl,de        ; => EB
    ex (sp),hl      ; => E3
    ex hl,(sp)      ; => E3
    ex (sp),ix      ; => DD E3
    ex ix,(sp)      ; => DD E3
    ex (sp),iy      ; => FD E3
    ex iy,(sp)      ; => FD E3
    ex af,af'       ; => 08
    ex af',af       ; => 08
    ex af , af'     ; => 08
    ex af,af        ; => error
    ex de,(sp)      ; => error
```

#### Input and output

`in a,(n)` and `out (n),a` take a port number as an expression. The
parentheses are optional. The register forms use `(c)`, which can also be
written `(bc)`, since BC holds the port address.

```asm
    in a,(5)        ; => DB 05
    in a,5          ; => DB 05
    out (5),a       ; => D3 05
    out 5,a         ; => D3 05
    in a,(c)        ; => ED 78
    in a,(bc)       ; => ED 78
    in b,(c)        ; => ED 40
    in b,(bc)       ; => ED 40
    out (c),a       ; => ED 79
    out (bc),a      ; => ED 79
    out (c),b       ; => ED 41
    out (bc),b      ; => ED 41
    in c,(c)        ; => ED 48
    in c,(bc)       ; => ED 48
    out (c),c       ; => ED 49
    out (bc),c      ; => ED 49
    in a,c          ; => error
    in bc,(c)       ; => error
```

#### Condition names

`jp`, `call`, and `ret` accept the conditions `nz`, `z`, `nc`, `c`, `po`,
`pe`, `p`, and `m`. The assembler also accepts `nv` for `po` and `v` for `pe`.
`jr` accepts only `nz`, `z`, `nc`, and `c`, as on the Z80.

```asm
    jp nz,1234h     ; => C2 34 12
    jp po,1234h     ; => E2 34 12
    jp nv,1234h     ; => E2 34 12
    jp pe,1234h     ; => EA 34 12
    jp v,1234h      ; => EA 34 12
    jp p,1234h      ; => F2 34 12
    jp m,1234h      ; => FA 34 12
    call c,1234h    ; => DC 34 12
    call nv,1234h   ; => E4 34 12
    ret po          ; => E0
    ret nv          ; => E0
    ret v           ; => E8
    ret m           ; => F8
    jr c,$          ; => 38 FE
    jr po,$         ; => error
    jr p,$          ; => error
```

#### Index register offsets

The instructions that use `(ix+dd)` or `(iy+dd)` take an expression for the
displacement. It must start with `+` or `-`, and spaces around the sign are
allowed.

```asm
    ld a,(ix+5)     ; => DD 7E 05
    ld a,(ix-5)     ; => DD 7E FB
    ld a,(iy+5)     ; => FD 7E 05
    ld a,(ix + 5)   ; => DD 7E 05
    ld a,(ix - 5)   ; => DD 7E FB
```

You can leave the offset out. `(ix)` is the same as `(ix+0)`.

```asm
    ld a,(ix)       ; => DD 7E 00
    ld a,(ix+0)     ; => DD 7E 00
    ld (iy),5       ; => FD 36 00 05
    inc (ix)        ; => DD 34 00
```

The offset can be any expression that follows the sign, including symbols and
parenthesized sums.

```asm
off equ 3
    ld a,(ix+off)   ; => DD 7E 03
    ld a,(ix-off)   ; => DD 7E FD
    ld a,(ix+1+2)   ; => DD 7E 03
    ld a,(ix+2*3)   ; => DD 7E 06
    ld a,(ix-(2*3)) ; => DD 7E FA
    ld a,(ix+(off)) ; => DD 7E 03
```

Without a leading sign, an expression is an error, and so is a sign with
nothing after it. The index register must come first.

```asm
    ld a,(ix 5)     ; => error: invalid expression for +dd offset
    ld a,(ix*2)     ; => error
    ld a,(ix+)      ; => error
    ld a,(5+ix)     ; => error
```

The processor reads the offset as a signed byte, so it must be from -128 to
+127. Unlike other byte values, an offset can't be written as an unsigned byte:
`(ix+255)` is an error, not `(ix-1)`.

```asm
    ld a,(ix+127)   ; => DD 7E 7F
    ld a,(ix-128)   ; => DD 7E 80
    ld a,(ix+128)   ; => error: index offset 128 is out of range (-128 to 127)
    ld a,(ix-129)   ; => error: index offset -129 is out of range (-128 to 127)
    ld a,(ix+255)   ; => error: index offset 255 is out of range
```

#### Relative jump range

`jr` and `djnz` take the address of the target, not a displacement. The
displacement is computed from the end of the instruction, and it must be
between -128 and +127. With `jr` at address `$`, the target can be as low as
`$-126` and as high as `$+129`. A target outside that range is an error that
says by how many bytes it's too far, as in `destination is too far by 1
byte(s) for relative jump`. The check is made in the last pass, once all the
addresses are known, and the line gets a zero offset.

```asm
    org 1000h
    jr $            ; => 18 FE
    jr $+2          ; => 18 00
    jr $+129        ; => 18 7F
    jr $+130        ; => error: too far by 1 byte
    jr $-126        ; => 18 80
    jr $-127        ; => error: too far by 1 byte
    jr $-128        ; => error: too far by 2 bytes
```

The conditional forms and `djnz` have the same limits. The error for `jr`
suggests `jp`, with `; use jp` at the end. `djnz` has no absolute form, so
you have to restructure the loop.

```asm
    org 1000h
    jr nz,$+129     ; => 20 7F
    jr nz,$+130     ; => error: use jp
    jr c,$-126      ; => 38 80
    jr nc,$-127     ; => error
    djnz $+129      ; => 10 7F
    djnz $+130      ; => error: too far
    djnz $-126      ; => 10 80
    djnz $-127      ; => error: too far
```

Labels work the same way, whether they're before or after the jump.

```asm
    org 1000h
back nop
    defs 125
    jr back     ; => 18 80
    jr back     ; => error: too far by 2 bytes
    jr fwd      ; => 18 02
    jr fwd      ; => 18 00
fwd nop
```

#### RST operands

The `rst` instruction's operand is the address it calls: 0, 8, 10h, 18h, 20h,
28h, 30h, or 38h. Any expression with one of those values works, in any base.

For older source, the assembler also takes the hexadecimal digits without a
suffix, as the instruction table writes them: `rst 38` is the same as
`rst 38h`. No valid `rst` has the decimal values 10, 18, 20, 28, 30, or 38, so
the two readings never conflict. `rst 0` and `rst 8` mean the same either way.

Like zmac, the assembler also takes the restart number, 1 to 7, for the
addresses 8 to 38h: `rst 1` is `rst 8`, and `rst 7` is `rst 38h`. These don't
conflict either, since every address is a multiple of 8.

```asm
    rst 0           ; => C7
    rst 8           ; => CF
    rst 10h         ; => D7
    rst 18h         ; => DF
    rst 20h         ; => E7
    rst 28h         ; => EF
    rst 30h         ; => F7
    rst 38h         ; => FF
    rst 0x38        ; => FF
    rst 56          ; => FF
    rst 5+3         ; => CF
    rst 38          ; => FF
    rst 10          ; => D7
    rst 1           ; => CF
    rst 7           ; => FF
    rst 9           ; => error: 9 is not a valid value for rst
    rst 39h         ; => error: 57 is not a valid value for rst
```

#### Operands that allow only some values

The operand of `im`, `bit`, `res`, and `set` has to be one of the values that
the instruction allows: 0, 1, or 2 for `im`, and 0 to 7 for a bit number. The
same is true of the target of `rst` (above) and the `0` of `out (c),0`. The
assembler works out the expression first and then checks it. The error
message shows the value in decimal, then the values that are allowed (except
for `rst`, which has too many to list).

```asm
    im 1            ; => ED 56
    im 1+1          ; => ED 5E
    im 3            ; => error: 3 is not a valid value for im; it must be 0, 1, or 2
    bit 2+1,a       ; => CB 5F
    bit 7,a         ; => CB 7F
    bit 8,a         ; => error: 8 is not a valid value for bit; it must be 0 to 7
    out (c),0       ; => ED 71
    out (c),1       ; => error: 1 is not a valid value for out; it must be 0
```

#### The zmac syntax variants

The zmac manual lists the variant syntaxes that zmac accepts in addition to the
official Zilog syntax (https://48k.ca/zmac.html#zsyn). This is how each one
fares in this assembler.

| zmac variant | Works | Example |
| --- | --- | --- |
| `add a,r` = `add r` (and `adc`, `sub`, `sbc`, `and`, `xor`, `or`, `cp`) | Yes | `add b` |
| `jp (hl)` = `jp hl` (and `ix`, `iy`) | Yes | `jp hl` |
| `ex de,hl` = `ex hl,de` | Yes | `ex hl,de` |
| `ex (sp),hl` = `ex hl,(sp)` (and `ix`, `iy`) | Yes | `ex hl,(sp)` |
| `in a,(n)` = `in a,n` | Yes | `in a,5` |
| `out (n),a` = `out n,a` | Yes | `out 5,a` |
| `in r,(c)` = `in r,(bc)` | Yes | `in b,(bc)` |
| `out (c),r` = `out (bc),r` | Yes | `out (bc),b` |
| `rst 8` = `rst 1`, up to `rst 56` = `rst 7` | Yes | `rst 1` |

```asm
    add b           ; => 80
    jp hl           ; => E9
    ex hl,de        ; => EB
    ex hl,(sp)      ; => E3
    in a,5          ; => DB 05
    out 5,a         ; => D3 05
    in b,(bc)       ; => ED 40
    out (bc),b      ; => ED 41
    rst 1           ; => CF
    rst 7           ; => FF
```

### Undocumented instructions

The Z80 executes a number of instructions that Zilog never documented. The
assembler accepts the ones below, and the instruction table marks them
"Undocumented". Their flag effects and timing come from the same data as the
documented instructions.

#### The index register halves

The index registers IX and IY can each be used as two 8-bit registers: `ixh`
and `ixl` for the high and low halves of IX, and `iyh` and `iyl` for IY. They
act like `h` and `l` for `ld`, for the arithmetic and logic instructions, and
for `inc` and `dec`. The instructions assemble to the `h` and `l` forms with a
`DD` or `FD` prefix.

```asm
    ld a,ixh        ; => DD 7C
    ld a,ixl        ; => DD 7D
    ld ixh,b        ; => DD 60
    ld ixl,5        ; => DD 2E 05
    ld iyh,a        ; => FD 67
    ld iyl,c        ; => FD 69
    inc ixh         ; => DD 24
    dec iyl         ; => FD 2D
    inc ixl         ; => DD 2C
```

The arithmetic and logic instructions take them like any 8-bit register, with
or without the `a,` destination.

```asm
    add a,ixh       ; => DD 84
    add ixl         ; => DD 85
    adc iyh         ; => FD 8C
    sub iyl         ; => FD 95
    sbc a,iyl       ; => FD 9D
    and ixh         ; => DD A4
    xor ixl         ; => DD AD
    or iyh          ; => FD B4
    cp iyl          ; => FD BD
```

A half can be loaded from another half of the same register, or from `a`,
`b`, `c`, `d`, `e`, or a value. `ld` can't mix a half with `h` or `l`, with
the other index register, or with an indexed operand, because those opcodes
mean something else.

```asm
    ld ixh,ixl      ; => DD 65
    ld iyl,iyh      ; => FD 6C
    ld ixh,ixh      ; => DD 64
    ld ixh,iyh      ; => error
    ld ixh,h        ; => error
    ld h,ixh        ; => error
    ld ixh,(ix+1)   ; => error
```

zmac's names for the halves also work: `hx` and `xh` for `ixh`, `lx` and
`xl` for `ixl`, `hy` and `yh` for `iyh`, and `ly` and `yl` for `iyl`. Like the
register names, they can't be used as symbols. Other assemblers' names, such
as `ixu`, aren't accepted.

```asm
    ld a,hx         ; => DD 7C
    ld a,xh         ; => DD 7C
    ld hy,ly        ; => FD 65
    ld a,ixu        ; => error
```

#### Shift left logical (SLL)

`sll` is a shift left that sets bit 0, which the documented `sla` doesn't do.
It's opcode `CB 30` through `CB 37`. zmac's spelling, `sl1`, also works, in
every form of `sll`. Another name that some assemblers use, `sls`, isn't
accepted.

```asm
    sll b           ; => CB 30
    sll (hl)        ; => CB 36
    sll a           ; => CB 37
    sla b           ; => CB 20
    sll (ix+3)      ; => DD CB 03 36
    sll (iy-2)      ; => FD CB FE 36
    sl1 b           ; => CB 30
    sl1 (ix+3)      ; => DD CB 03 36
    sls b           ; => error
```

#### IN F,(C) and OUT (C),0

Opcode `ED 70` reads a port at the address in BC and sets the flags, but
discards the byte. The assembler spells it `in (c)` or `in (bc)`, and zmac's
`in f,(c)` or `in f,(bc)`. The `f` doesn't mean the byte goes into F; only the
flags change.

Opcode `ED 71` writes a port, with a constant instead of a register. The
assembler spells it `out (c),0` or `out (bc),0`.
No other constant is accepted, and neither is `out (c),f`.

```asm
    in (c)          ; => ED 70
    in (bc)         ; => ED 70
    in f,(c)        ; => ED 70
    in f,(bc)       ; => ED 70
    out (c),0       ; => ED 71
    out (bc),0      ; => ED 71
    out (c),1       ; => error
    out (c),f       ; => error
```

#### Index operations that also store in a register

The rotate, shift, `res`, and `set` instructions on `(ix+dd)` and `(iy+dd)`
have undocumented forms that also copy the result into a register. Write the
register as a second operand. The register can be `b`, `c`, `d`, `e`, `h`,
`l`, or `a`. The instruction without it is the documented one, and it is the
form with `(hl)` in the register field.

```asm
    rlc (ix+5)      ; => DD CB 05 06
    rlc (ix+5),b    ; => DD CB 05 00
    rlc (ix+5),a    ; => DD CB 05 07
    rrc (ix+1),e    ; => DD CB 01 0B
    rrc (ix+1),h    ; => DD CB 01 0C
    rrc (ix+1),l    ; => DD CB 01 0D
    rl (iy-2),c     ; => FD CB FE 11
    rr (ix),d       ; => DD CB 00 1A
    sla (iy+1),b    ; => FD CB 01 20
    sra (iy+1),b    ; => FD CB 01 28
    sll (iy+1),a    ; => FD CB 01 37
    srl (iy+1),b    ; => FD CB 01 38
```

`res` and `set` take the bit number first.

```asm
    set 3,(iy+2)    ; => FD CB 02 DE
    set 3,(iy+2),a  ; => FD CB 02 DF
    res 0,(ix+2),b  ; => DD CB 02 80
```

The register can't be `(hl)`. `bit` has no such form in the assembler, since
the instruction ignores the register field and only tests the bit.

```asm
    rrc (ix+1),(hl)     ; => error
    set 3,(ix+2),(hl)   ; => error
    bit 7,(ix+2)        ; => DD CB 02 7E
    bit 7,(ix+2),b      ; => error
```

#### Mirrors of NEG, RETN, and IM

Several unused `ED` opcodes behave exactly like documented ones: seven more
opcodes act as `neg`, six more as `retn`, three more as `im 0`, and one each as
`im 1` and `im 2`. The z80-inst data lists them as undocumented variants of the
documented instruction, and the assembler skips them when it chooses what to
emit. You get the standard opcode every time, and there is no mnemonic to ask
for a mirror.

```asm
    neg             ; => ED 44
    retn            ; => ED 45
    reti            ; => ED 4D
    im 0            ; => ED 46
    im 1            ; => ED 56
    im 2            ; => ED 5E
    im 3            ; => error
```

To emit a mirror, write its bytes yourself.

```asm
    defb 0edh,4ch   ; => ED 4C
    defb 0edh,55h   ; => ED 55
```

#### PFIX

```asm-untested
pfix
pfiy
```

Emits a single prefix byte: `DD` for `pfix` and `FD` for `pfiy`, as in zmac. The
prefix is the first byte of an instruction that uses `ix` or `iy`, so these let
you write the prefix separately from the opcode that follows. They take no
operands.

```asm
    pfix                ; => DD
    pfiy                ; => FD
    pfix                ; => DD
    ld a,b              ; => 78
    pfix 1              ; => error
```

### Accepted spellings

These spellings assemble to the same bytes as the Zilog form beside them. The
instruction table lists only the Zilog form; its Notes column says
"Also" and names the spellings. Most of them are the ones described in the
operand syntax section above: the optional `a,` on arithmetic, `jp hl`, the
reversed `ex` operands, the parentheses-free `in` and `out`, `(bc)` for `(c)`,
and `nv` and `v` for `po` and `pe`.

The table shows `dd` where an index register offset goes. The offset is
optional for every `(ix+dd)` and `(iy+dd)` instruction (see [Index register
offsets](#index-register-offsets)), which the table can't show, because the
data doesn't list it.

```asm
    ld a,(iy)       ; => FD 7E 00
    ld a,(iy+0)     ; => FD 7E 00
    add a,(ix)      ; => DD 86 00
    bit 0,(ix)      ; => DD CB 00 46
    set 1,(iy)      ; => FD CB 00 CE
```

<!-- generated: accepted-spellings -->

### Assembler shorthands

These are 16-bit register moves that the Z80 doesn't have. The assembler
accepts them and writes the several instructions that do the same thing. The
"Same as" column shows the instructions, written with 0 for any operand. The
instruction table marks them "Assembler shorthand".

The pointer forms `ld bc,(hl)` and `ld (hl),bc` read and write the low byte at
the address in HL, and the high byte at the next address. They change HL while
they work, but they restore it at the end. The register-to-register forms don't
change the flags. They exist only for the register pairs in the table: for
example, `ld bc,de` and `ld de,(hl)` aren't accepted.

```asm
    ld bc,hl        ; => 44 4D
    ld bc,(hl)      ; => 4E 23 46 2B
    ld de,bc        ; => 50 59
    ld de,hl        ; => 54 5D
    ld hl,bc        ; => 60 69
    ld hl,de        ; => 62 6B
    ld (hl),bc      ; => 71 23 70 2B
    ld (hl),de      ; => 73 23 72 2B
    ld bc,de        ; => error
    ld de,(hl)      ; => error
    ld hl,(hl)      ; => error
    ld ix,hl        ; => error
```

<!-- generated: shorthands -->

### Instruction table

There is one table for each mnemonic, in the order the assembler lists them. The
columns are these.

- **Instruction** is the Zilog form, with the operand names described in
  "Operand names in the tables" above. Hover over it for a one-line description.
- **Bytes** is the encoding in hexadecimal, with `nn`, `nnnn`, `dd`, and
  `offset` marking where an operand's bytes go.
- **T-states** is the number of clock cycles. A branch that takes different
  times shows two numbers, with the branch taken first and not taken second:
  `jr nz,offset` is 12/7, `djnz offset` is 13/8, `call nz,nnnn` is 17/10, and
  `ret nz` is 11/5. For the repeating block instructions such as `ldir`, the
  first number is for a repeat and the second is for the last iteration. The
  IDE's timing column lists the two numbers in the other order (see
  [Timing](#timing)).
- **Flags** shows what the instruction does to each flag.
- **Notes** says "Undocumented" for the instructions in the undocumented
  instructions section, "Assembler shorthand" for the shorthands, and
  "Also" followed by any accepted spellings.

The flags string has six characters, one per flag, always in this order: C
(carry), N (subtract), P/V (parity or overflow), H (half carry), Z (zero), and
S (sign). This is the order of the data's source, not the bit order of the F
register. The undocumented flag bits 3 and 5 of F aren't listed. The characters
mean this.

| Character | Meaning |
| --- | --- |
| `-` | The flag isn't changed. |
| `+` | The flag is set or cleared according to the result. |
| `0` | The flag is cleared. |
| `1` | The flag is set. |
| `V` | P/V is set on signed overflow. |
| `P` | P/V is set when the result has even parity. |
| `*` | An exception that the instruction's description explains. |
| (space) | The flag's value after the instruction is undefined. |

Some examples. `add a,b` is `+0V+++`: carry, zero, sign, and half carry follow
the result, N is cleared, and P/V is overflow. `and b` is `00P1++`: carry and N
are cleared, P/V is parity, and H is set. `ld a,b` is `------`, so no flags
change. `bit 0,b` is `-0 1+ `: C is unchanged, N is cleared, H is set, Z holds
the result of the test, and P/V and S are undefined. `ld a,i` is `-0*0++`,
where the `*` is because P/V gets a copy of the interrupt flip-flop, not an
overflow or parity.

<!-- generated: instructions -->
