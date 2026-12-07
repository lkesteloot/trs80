;--- Compiled BASIC.
	;
	; Replacement ROM for the TRS-80 Model I and III.
	; (c) Lawrence Kesteloot 2026
	;
	; This ROM provides a normal Basic environment, but compiles
	; the program instead of interpreting it.
	;
	; Conventions:
	;
	; While compiling, DE points to the source tokenized Basic and
	; HL points to the compiled binary buffer. While compiling an
	; expression, IY points to top of the operator stack.
	;
	; In the compiled program, expression results are put on the stack.
	; All registers are scratch and must be saved if calling a function
	; that trashes them. All run-time variables are signed words.
	;
	; The source code is store tokenized, with each line following this
	; format:
	;
	; - 2 bytes: Address of next line, or null.
	; - 2 bytes: Line number.
	; - 2 bytes: Before the line is compiled, linked list of forward GOTO
	;   locations to fill in; after line is compiled, address of compiled code.
	; - Tokens.
	; - 1 byte: Nul.
	;
	; The last source line points to a null line composed of six zero bytes.
	;

;--- Constants.
SCREEN_WIDTH equ 64
SCREEN_HEIGHT equ 16
SCREEN_BEGIN equ 0x3C00
SCREEN_SIZE equ SCREEN_WIDTH*SCREEN_HEIGHT
SCREEN_END equ SCREEN_BEGIN+SCREEN_SIZE
	if __MODEL__ == __MODEL_1__
CURSOR_CHAR equ 95
	else
CURSOR_CHAR equ 128+16+32
	endif
CLEAR_CHAR equ 32
BS equ 8
TAB equ 9
NL equ 10
BREAK equ 27
INPUT_BUFFER_SIZE equ 128		; Including nul.
PROGRAM_SIZE equ 1024*10		; Tokenized code.
BINARY_SIZE equ 1024*10			; Compiled code.
KEYBOARD_BEGIN equ 0x3800
CURSOR_HALF_PERIOD equ 7
CURSOR_DISABLED equ 0xFF
MAX_VAR_STORAGE equ 2048
MAX_OP_STACK_SIZE equ 16
MAX_FORS equ 8

;--- Z80 opcodes.
I_LD_BC_IMM equ 0x01
I_ADD_HL_BC equ 0x09
I_LD_DE_IMM equ 0x11
I_LD_DE_A equ 0x12
I_INC_DE equ 0x13
I_RLA equ 0x17
I_ADD_HL_DE equ 0x19
I_LD_A_DE equ 0x1A
I_DEC_DE equ 0x1B
I_JR_NZ equ 0x20
I_LD_HL_IMM equ 0x21
I_INC_HL equ 0x23
I_JR_Z equ 0x28
I_ADD_HL_HL equ 0x29
I_DEC_HL equ 0x2B
I_CPL equ 0x2F
I_SCF equ 0x37
I_LD_A_ADDR equ 0x3A
I_DEC_A equ 0x3D
I_LD_A_IMM equ 0x3E
I_CCF equ 0x3F
I_LD_B_D equ 0x42
I_LD_B_E equ 0x43
I_LD_B_A equ 0x47
I_LD_C_E equ 0x4B
I_LD_D_H equ 0x54
I_LD_D_HL equ 0x56
I_LD_D_A equ 0x57
I_LD_E_L equ 0x5D
I_LD_E_HL equ 0x5E
I_LD_E_A equ 0x5F
I_LD_H_D equ 0x62
I_LD_H_A equ 0x67
I_LD_L_E equ 0x6B
I_LD_L_A equ 0x6F
I_LD_HL_D equ 0x72
I_LD_HL_E equ 0x73
I_LD_A_D equ 0x7A
I_LD_A_E equ 0x7B
I_SUB_A_D equ 0x92
I_SUB_A_E equ 0x93
I_SBC_A_A equ 0x9F
I_AND_A_H equ 0xA4
I_AND_A_L equ 0xA5
I_XOR_A_A equ 0xAF
I_OR_A_E equ 0xB3
I_OR_A_H equ 0xB4
I_OR_A_L equ 0xB5
I_OR_A_A equ 0xB7
I_POP_BC equ 0xC1
I_JP equ 0xC3
I_PUSH_BC equ 0xC5
I_RET equ 0xC9
I_JP_Z equ 0xCA
I_SLA_H_1 equ 0xCB
I_SLA_H_2 equ 0x24
I_CALL equ 0xCD
I_POP_DE equ 0xD1
I_JP_NC equ 0xD2
I_PUSH_DE equ 0xD5
I_POP_HL equ 0xE1
I_PUSH_HL equ 0xE5
I_AND_A_IMM equ 0xE6
I_SBC_HL_DE_1 equ 0xED
I_SBC_HL_DE_2 equ 0x52
I_JP_P equ 0xF2

;--- Basic tokens.
T_END equ 0x80
T_FIRST_STMT equ T_END 			; First statement.
T_FOR equ 0x81
T_RESET equ 0x82
T_SET equ 0x83
T_CLS equ 0x84
T_CMD equ 0x85
T_RANDOM equ 0x86
T_NEXT equ 0x87
T_DATA equ 0x88
T_INPUT equ 0x89
T_DIM equ 0x8A
T_READ equ 0x8B
T_LET equ 0x8C
T_GOTO equ 0x8D
T_RUN equ 0x8E
T_IF equ 0x8F
T_RESTORE equ 0x90
T_GOSUB equ 0x91
T_RETURN equ 0x92
T_REM equ 0x93
T_STOP equ 0x94
T_ELSE equ 0x95
T_TRON equ 0x96
T_TROFF equ 0x97
T_DEFSTR equ 0x98
T_DEFINT equ 0x99
T_DEFSNG equ 0x9A
T_DEFDBL equ 0x9B
T_LINE equ 0x9C
T_EDIT equ 0x9D
T_ERROR equ 0x9E
T_RESUME equ 0x9F
T_OUT equ 0xA0
T_ON equ 0xA1
T_OPEN equ 0xA2
T_FIELD equ 0xA3
T_GET equ 0xA4
T_PUT equ 0xA5
T_CLOSE equ 0xA6
T_LOAD equ 0xA7
T_MERGE equ 0xA8
T_NAME equ 0xA9
T_KILL equ 0xAA
T_LSET equ 0xAB
T_RSET equ 0xAC
T_SAVE equ 0xAD
T_SYSTEM equ 0xAE
T_LPRINT equ 0xAF
T_DEF equ 0xB0
T_POKE equ 0xB1
T_PRINT equ 0xB2
T_CONT equ 0xB3
T_LIST equ 0xB4
T_LLIST equ 0xB5
T_DELETE equ 0xB6
T_AUTO equ 0xB7
T_CLEAR equ 0xB8
T_CLOAD equ 0xB9
T_CSAVE equ 0xBA
T_NEW equ 0xBB
T_LAST_STMT equ T_NEW 			; Below are connectors, operators, functions
T_TAB_PAREN equ 0xBC
T_TO equ 0xBD
T_FN equ 0xBE
T_USING equ 0xBF
T_VARPTR equ 0xC0
T_USR equ 0xC1
T_ERL equ 0xC2
T_ERR equ 0xC3
T_STRING_STR equ 0xC4
T_INSTR equ 0xC5
T_POINT equ 0xC6
T_TIME_STR equ 0xC7
T_MEM equ 0xC8
T_INKEY_STR equ 0xC9
T_THEN equ 0xCA
T_NOT equ 0xCB
T_STEP equ 0xCC
T_OP_ADD equ 0xCD
T_OP_SUB equ 0xCE
T_OP_MUL equ 0xCF
T_OP_DIV equ 0xD0
T_OP_BRACKET equ 0xD1
T_AND equ 0xD2
T_OR equ 0xD3
T_OP_GT equ 0xD4
T_OP_EQU equ 0xD5
T_OP_LT equ 0xD6
T_SGN equ 0xD7
T_INT equ 0xD8
T_ABS equ 0xD9
T_FRE equ 0xDA
T_INP equ 0xDB
T_POS equ 0xDC
T_SQR equ 0xDD
T_RND equ 0xDE
T_LOG equ 0xDF
T_EXP equ 0xE0
T_COS equ 0xE1
T_SIN equ 0xE2
T_TAN equ 0xE3
T_ATN equ 0xE4
T_PEEK equ 0xE5
T_CVI equ 0xE6
T_CVS equ 0xE7
T_CVD equ 0xE8
T_EOF equ 0xE9
T_LOC equ 0xEA
T_LOF equ 0xEB
T_MKI_STR equ 0xEC
T_MKS_STR equ 0xED
T_MKD_STR equ 0xEE
T_CINT equ 0xEF
T_CSNG equ 0xF0
T_CDBL equ 0xF1
T_FIX equ 0xF2
T_LEN equ 0xF3
T_STR_STR equ 0xF4
T_VAL equ 0xF5
T_ASC equ 0xF6
T_CHR_STR equ 0xF7
T_LEFT_STR equ 0xF8
T_RIGHT_STR equ 0xF9
T_MID_STR equ 0xFA

;--- Operators
; These encode both the operator (high nibble) and the precedence
; (low nibble). Lower precedence has a lower low nibble value. For example,
; OP_ADD (0x99) and OP_SUB (0xA9) have the same precedence (9). All
; of these are left-associative.
;
; See page 120 of the "TRS-80 Model III Operation and BASIC Language
; Reference Manual".
OP_OR equ 0x00
OP_AND equ 0x11
OP_NOT equ 0x22
OP_LTE equ 0x33
OP_GTE equ 0x43
OP_EQ equ 0x53
OP_NEQ equ 0x63
OP_LT equ 0x73
OP_GT equ 0x83
OP_ADD equ 0x99
OP_SUB equ 0xA9
OP_MUL equ 0xBB
OP_DIV equ 0xCB
OP_NEG equ 0xDD
OP_NO_OP equ 0xFC			; Never on the stack.
OP_CLOSE_PARENS equ 0xFD		; Never on the stack.
OP_OPEN_PARENS equ 0xFE			; Ignore precedence.
OP_INVALID equ 0xFF			; For errors and sentinel.

;--- Macros.
; Macro to add a byte to the compiled binary.
	macro m_add value
	ld (hl),\value
	inc hl
	endm

; Add a word constant to the compiled binary in little endian order.
	macro m_add_word value
	m_add lo(\value)
	m_add hi(\value)
	endm

; Macro to negate a 16-bit value. Pass the high and low registers.
	macro m_neg_16 high, low
	xor a,a
	sub a,\low
	ld \low,a
	sbc a,a
	sub a,\high
	ld \high,a
	endm

;--- Start of the program.
	.org 0x0000
	di
	jp soft_boot

	.org 0x0008
	ret

	.org 0x0010
	ret

	.org 0x0018
	ret

	.org 0x0020
	ret

	.org 0x0028
	ret

	.org 0x0030
	ret

	; Maskable interrupt routine.
	.org 0x0038
	call handle_maskable_interrupt
	; ei must be here, not in routine.
	ei
	reti

	; Non-maskable interrupt routine.
	.org 0x0066
	; TODO the Model III reset button goes here, should reset the ROM.
	retn

soft_boot:
	; Configure stack. Assume 48 kB of RAM.
	ld sp,0x0000

	; Clear BSS.
	ld hl,bss_start
	ld de,bss_start+1
	ld bc,bss_end-bss_start-1
	ld (hl),0
	ldir

	; Configure cursor.
	ld hl,SCREEN_BEGIN
	ld (cursor),hl
	ld hl,cursor_counter
	ld (hl),CURSOR_DISABLED

	; Configure the random number generator.
	ld a,1				; Any non-zero number is fine.
	ld (rnd_seed),a

	; Configure and enable interrupts.
	im 1 				; rst 38 on maskable interrupt.
	; The Model I has no interrupt mask register. Its 40 Hz timer
	; interrupts whenever interrupts are enabled.
	if __MODEL__ != __MODEL_1__
	ld a,0x04
	out (0xE0),a 			; Enable timer interrupt.
	endif
	ei

	; Set up program area.
	call new

	; Clear the screen; home cursor.
	call cls

	; Write boot message.
	ld hl,boot_message
	call write_text

ready_prompt_loop:
	call clear_current_line
	ld hl,ready_prompt
	call write_text

prompt_loop:
	call clear_current_line
	ld hl,line_prompt
	call write_text

	xor a,a
	ld (running),a			; Not running.

	ld (ready_prompt_sp),sp		; Save stack for unwinding.

	ld hl,input_buffer
	ld b,INPUT_BUFFER_SIZE
	call read_text
	ld a,(KEYBOARD_BEGIN+0x80)	; See if Shift-Enter was pressed.
	and a,0x03			; Either shift.
	ld (debug_output),a		; Save whether to print debugging output.
	ld bc,hl			; Put destination buffer in BC (same as source).
	push hl				; We want to remember the buffer location.
	call tokenize			; Tokenize in-place.
	pop hl
	if 0
	call detokenize			; For debugging the tokenize/detokenize routine.
	ld a,NL
	call write_char
	endif
	ld de,hl			; Address of tokenized line.
	call skip_whitespace
	or a,a				; See if we got an empty line, or BREAK.
	jp z,prompt_loop
	call is_digit			; See if it's a line number.
	jp nc,has_line_number		; Process a line number, not immediate mode.
	ld hl,for_pointer		; Clear the FOR stack.
	ld (hl),lo(fors-4)		; It's pre-incremented.
	inc hl
	ld (hl),hi(fors-4)
	ld a,0xFF			; Line number we're compiling (FFFF for command line).
	ld (compile_line_number),a
	ld (compile_line_number+1),a
	ld hl,binary			; Compile to "binary" buffer.
	call compile_line		; Compile the command line.
        m_add I_RET
	ld a,(debug_output)
	or a,a
	ld de,binary
	jp nz,print_binary
	ld a,1
	ld (running),a			; Running.
	call binary
; Jump here from END token or from any error condition.
end:
	ld sp,(ready_prompt_sp)
	jr ready_prompt_loop

; The entered line (DE) has a line number. Add it to our program.
has_line_number:
#local
	call read_numeric_literal	; BC has line number.
	call delete_line		; Delete the line with that line number.
	push de
	call skip_whitespace		; See if the code is all whitespace.
	pop de
	or a,a
	jr z,end_has_line_number	; It is, nothing left to do.
	ld a,(de)			; Skip at most one space.
	cp a,' '
	jr nz,not_space
	inc de
not_space:
	call insert_line		; Insert the line into the program.
end_has_line_number:
	ld sp,(ready_prompt_sp)
	jp prompt_loop
#endlocal

; Show a runtime error message and return to the Ready prompt.
runtime_error:
	ld hl,runtime_error_msg
	call write_text
	jp end

; Print the contents of the binary. It starts at DE and ends at HL.
print_binary:
	push hl				; End of buffer.
	ld hl,size_of_binary_msg	; Info message about size of binary.
	call write_text
	pop hl
	push hl				; End of buffer.
	or a,a				; Clear carry.
	sbc hl,de			; HL = size of binary.
	call write_unsigned_decimal_word
	ld a,NL
	call write_char
	pop hl
	ex de,hl			; HL=begin, DE=end.
	if 0				; Don't print binary, not interesting.
	push hl				; Start of buffer.
print_binary_loop:
	ld a,(hl)
	call write_hex_byte
	ld a,' '
	call write_char
	inc hl
	; Loop if HL != DE.
	ld a,h
	cp a,d
	jp nz,print_binary_loop
	ld a,l
	cp a,e
	jp nz,print_binary_loop
	; End of debug print.
	ld a,NL
	call write_char
	; Now disassemble.
	pop hl
	endif
	ld b,SCREEN_HEIGHT-2		; Show this many lines at a time. (Already did one.)
disasm_loop:
	ld a,h				; If HL = DE, we're done.
	cp a,d
	jr nz,do_disasm
	ld a,l
	cp a,e
	jp z,ready_prompt_loop
do_disasm:
	call write_hex_word		; Write address (HL).
	ld a,' '
	call write_char
	ld a,' '
	call write_char
	push de				; Save end of buffer.
	ld de,disasm_buffer		; Where to disassemble into.
	push bc				; Save line counter.
	call z80dis			; Disassemble one instructions.
	pop bc
	push hl				; Save binary pointer.
	push bc				; Line counter.
	ld hl,disasm_buffer		; Write assembly.
	call write_text
	ld a,NL
	call write_char
	pop bc				; Check if we've written a full screen.
	dec b
	jp nz,not_pausing
	call pause			; Z flag for whether to stop.
	ld b,SCREEN_HEIGHT-1		; Show this many lines at a time.
not_pausing:
	pop hl				; Restore binary pointer.
	pop de				; Restore end of buffer.
	jp z,ready_prompt_loop		; Stop if user asked to in pause.
	jp disasm_loop

; Jump here on a parse/compile error. DE should point to the
; location in the tokenized program where the error occurred.
compile_error:
	; TODO handle DE being at the end of the buffer (pointing to nul).
	ld hl,syntax_error_msg_part1
	call write_text
	ld a,(de)
	call detokenize_char
	ld hl,syntax_error_msg_part2
	call write_text
	jp write_compile_line_number
else_without_if:
	ld hl,else_without_if_msg
	call write_text
	jp write_compile_line_number	
internal_error:
	ld hl,internal_error_msg
	call write_text
	jp write_compile_line_number
break_pressed:
	ld hl,break_msg
	call write_text
	jp end
write_compile_line_number:
	ld ix,compile_line_number	; Line number we're compiling.
	ld a,(ix)			; See if it's 0xFFFF (meaning none).
	and a,(ix+1)
	cp a,0xFF
	jr z,no_compile_line_number
	ld hl,at_line_msg		; Write message.
	call write_text
	ld l,(ix)
	ld h,(ix+1)
	call write_unsigned_decimal_word
no_compile_line_number:
	ld a,NL
	call write_char
	jp end

; Clear the screen and reset the cursor to the top-left corner.
cls:
#local
	push hl
	push de
	push bc
	
	ld hl,SCREEN_BEGIN
	ld (cursor),hl
	ld (hl),CLEAR_CHAR
	ld de,SCREEN_BEGIN+1
	ld bc,SCREEN_SIZE-1

	ldir

	pop bc
	pop de
	pop hl
	
	ret
#endlocal

; Erase the program in memory.
new:
#local
	push hl
	ld hl,program
	xor a,a
	ld (hl),a			; Next pointer.
	inc hl
	ld (hl),a
	inc hl
	ld (hl),a			; Line number.
	inc hl
	ld (hl),a
	inc hl
	ld (hl),a			; Compile pointer.
	inc hl
	ld (hl),a
	inc hl
	call fix_program_pointers	; Set program_end.
	pop hl
	ret
#endlocal

; Detokenize and write the contents of the program.
list:
#local
	push hl
	ld hl,program
	ld b,SCREEN_HEIGHT-1		; Show this many lines at a time.
loop:
	ld e,(hl)			; Grab address of next line.
	inc hl
	ld d,(hl)
	inc hl
	ld a,e				; See if it's null.
	or a,d
	jp z,done			; Null next pointer means no line here.
	push bc				; Line counter.
	ld c,(hl)			; Grab line number.
	inc hl
	ld b,(hl)
	inc hl
	inc hl				; Skip compile pointer.
	inc hl
	push hl
	ld hl,bc
	call clear_current_line
	call write_unsigned_decimal_word; Write the line number (HL).
	pop hl
	ld a,' '
	call write_char
	call detokenize			; Write the line.
	ld a,NL
	call write_char
	pop bc				; Check if we've written a full screen.
	dec b
	jp nz,not_pausing
	call pause
	jr z,done
	ld b,SCREEN_HEIGHT-1		; Show this many lines at a time.
not_pausing:
	ld hl,de
	jp loop
done:
	pop hl
	ret
#endlocal

; Delete the line with line number BC.
delete_line:
#local
	push hl
	push bc
	push de
	call find_line_number		; Pointer into HL.
	jr nc,done			; Line not found, do nothing (no error message).
	ld e,(hl)			; Grab address of next line.
	inc hl
	ld d,(hl)
	dec hl
	ex de,hl			; Copy from next line to current line.
	ld bc,(program_end)		; BC = program_end - HL
	ld a,c
	sub a,l
	ld c,a
	ld a,b
	sbc a,h
	ld b,a
	ldir				; Delete the line.
	call fix_program_pointers	; Fix up all internal pointers.
done:
	pop de
	pop bc
	pop hl
	ret
#endlocal

; Insert the nul-terminated tokenized code at DE into the program at line
; number BC. This line must not already exist.
insert_line:
#local
	push hl
	push bc				; Save line number.
	call find_line_number		; HL = line after BC.
	jp c,internal_error		; Shouldn't already be there.
	push hl				; Push next line address.
	push de				; Save tokenized buffer address.
	push hl				; Temporarily save HL.
	ld hl,de
	call strlen			; Get length of tokenized buffer into BC.
	pop hl
	push bc				; Save length for later.
	push bc				; Twice.

	; Make room for new line.
	; Given:
	;   - NEXT: The line after the line number. We know our
	;     line number doesn't exist, so the line after is 
	;     fine, and could be null line.
	;   - program_end: One past the program.
	;   - LEN: The length of the new line, not including nul or header.
	; We compute:
	;   - BC = program_end - NEXT (number bytes to copy).
	ld de,(program_end)		; One past end of program.
	ex de,hl			; HL = program_end, DE = next line.
	or a,a				; Clear carry.
	sbc hl,de			; HL = number of bytes to copy.
	ld bc,hl			; BC = number of bytes to copy.
	;   - HL = program_end - 1 (source of copy).
	ld hl,(program_end)
	dec hl				; HL = last byte to copy from.
	;   - DE = program_end - 1 + LEN + 1 + 6 (destination of copy).
	pop de				; Restore line length (pushed as BC).
	push hl				; Stash source address.
	add hl,de			; Plus line length.
	ld de,7				; Line header + nul.
	add hl,de
	ld de,hl			; Destination into DE.
	pop hl				; Restore source address.
	lddr				; Copy to make space for line.
	; Copy tokenized buffer.
	pop ix				; Tokenized line length.
	pop de				; Tokenized buffer address.
	pop hl				; Next line address.
	pop bc				; Line number.
	m_add_word 1			; Write next line address (anything non-zero).
	m_add c				; Line number.
	m_add b
	m_add_word 0			; Compile address.
	push ix
	pop bc				; Line length.
	inc bc				; Include nul in copy.
	ex de,hl			; Swap source and destination.
	ldir				; Copy tokenized buffer and nul.
	call fix_program_pointers
	pop hl
	ret
#endlocal

; Go through the program at "program" and set the next-line pointers at the
; beginning of each line. They must all already be non-null, except for
; the final line, which must be null (and will remain so).
fix_program_pointers:
#local
	push hl
	push de
	ld hl,program
loop:
	ld de,hl			; DE will walk to the next line.
	inc de				; Skip pointer.
	inc de
	inc de				; Skip line number.
	inc de
	inc de				; Skip compile pointer.
	inc de
	ld a,(hl)			; See if it's the last (null) line.
	inc hl
	or a,(hl)
	jr z,done			; We're done.
	dec hl				; HL points to a non-null valid line.
find_nul:				; Find the nul end-of-line byte.
	ld a,(de)
	or a,a
	inc de
	jp nz,find_nul
	ld (hl),e			; Write pointer to next line.
	inc hl
	ld (hl),d
	ld hl,de
	jr loop
done:
	ld (program_end),de		; Store end-of-program pointer.
	pop de
	pop hl
	ret
#endlocal

; Find the line with the line number BC, returning it in HL and setting carry.
; If not found, carry is reset and HL points to the next line.
find_line_number:
#local
	push de
	ld hl,program
loop:
	push hl				; Push address of this line.
	ld e,(hl)			; Grab address of next line (DE).
	inc hl
	ld d,(hl)
	inc hl
	ld a,e				; See if it's null.
	or a,d
	jp z,not_found			; Null next pointer means no line here.
	push de				; Push next pointer.
	ld a,(hl)			; Grab line number into HL.
	inc hl
	ld h,(hl)
	ld l,a
	sbc hl,bc			; Carry is zero from OR above.
	jr z,found			; Line numbers match.
	pop hl				; Pop next pointer (pushed as DE).
	jr nc,not_found			; HL >= BC, we've passed it.
	pop de				; Discard "this line" pointer (pushed as HL).
	jp loop
found:
	pop hl				; Discard "next line" pointer (pushed as DE).
	scf				; Indicate that the line was found.
not_found:				; If we jump directly here, carry is reset.
	pop hl				; Restore "this line" pointer.
	pop de
	ret
#endlocal

; Compile the stored program. Trashes every register, caller should save.
compile_program:
#local
	ld ix,variables			; Clear variables.
	ld (ix),0
	call clear_compile_pointers	; Reset forward GOTO linked lists.
	ld ix,program
	ld hl,binary + 30		; TODO
loop:
	ld c,(ix)			; Grab address of next line.
	inc ix
	ld b,(ix)
	inc ix
	ld a,b				; See if it's null.
	or a,c
	jp z,done			; Null next pointer means no line here.
	push bc				; Push address of next line.
	ld a,(ix)			; Line number we're compiling.
	ld (compile_line_number),a
	inc ix
	ld a,(ix)
	ld (compile_line_number+1),a
	inc ix
	push ix				; Address of compile pointer.
	; We want to write the compile address here, but the existing pointer is
	; the head of a linked list of forward GOTOs to also fill in. So follow
	; the linked list and fill them all in with HL (the compile pointer).
	call write_hl_to_ix_linked_list
	pop ix				; Address of compiler pointer.
	inc ix				; Skip compile pointer.
	inc ix	
	ld e,ixl			; Compile wants source in DE.
	ld d,ixh
	call compile_line		; Writes to HL.
	pop ix				; Pop address of next line (was pushed as BC).
	jp loop
done:
	; Clean up the stack and return to the ready prompt.
	m_add I_JP
	m_add_word end
	ld a,0xFF			; Line number we're compiling (none).
	ld (compile_line_number),a
	ld (compile_line_number+1),a
	ret
#endlocal

; Write the value of HL to every entry in the linked list pointed to by IX,
; including in the null slot. Destroys DE and IX.
write_hl_to_ix_linked_list:
#local
loop:
	ld e,(ix)			; DE = (IX), read next pointer.
	ld d,(ix+1)
	ld (ix),l			; Write compile address.
	ld (ix+1),h
	push de				; IX = DE, follow next pointer.
	pop ix
	ld a,e				; Check if DE is null.
	or a,d
	jr nz,loop			; Loop if not end of linked list.
	ret
#endlocal

; Compile the stored program and run it.
run:
#local
	push hl
	push bc
	push de
	push ix
	call compile_program
	call binary + 30 ; TODO
	pop ix
	pop de
	pop bc
	pop hl
	ret
#endlocal

; Compile the stored program and display the assembly listing.
llist:
#local
	push hl
	push bc
	push de
	push ix
	call compile_program
	ld de,binary + 30 ; TODO
	jp print_binary
	pop ix
	pop de
	pop bc
	pop hl
	ret
#endlocal

; Clears the compile/goto pointers in the program. Destroys HL and DE.
clear_compile_pointers:
#local
	ld hl,program
loop:
	ld e,(hl)			; Grab address of next line.
	inc hl
	ld d,(hl)
	inc hl
	ld a,e				; See if it's null.
	or a,d
	ret z				; Null next pointer means no line here.
	inc hl				; Skip line number.
	inc hl
	xor a,a
	ld (hl),a			; Null out compile pointer.
	inc hl
	ld (hl),a
	ld hl,de			; Pointer to next line.
	jp loop
#endlocal
	
; Enable debug mode.
tron:
#local
	ld a,1
	ld (tron_flag),a
	ret
#endlocal

; Disable debug mode.
troff:
#local
	xor a
	ld (tron_flag),a
	ret
#endlocal

; Tokenize the string at HL to BC (which can equal HL), nul-terminating the result.
; Leaves HL and BC on the nuls. HL can also be newline-terminated.
tokenize:
#local
loop:
	ld a,(hl)
	or a,a				; See if we're done with string.
	jp z,done
	cp a,NL
	jp z,done
	cp a,' '
	jr z,not_token_or_alpha		; It's a space, just add it.
	call is_digit
	jr nc,not_token_or_alpha	; It's a digit, just add it.
not_digit:
	; See if HL starts with any token in the token list, case-insensitively.
	call find_token			; Token in A, or 0.
	or a,a
	jp z,not_token
	ld (bc),a			; Write token in-place.
	inc bc				; HL has been advanced by find_token.
	cp a,T_REM			; See if it was a REM token.
	jr z,comment_loop		; If so skip rest of line.
	jp loop

not_token:
	; TODO check for comment.
	ld a,(hl)
	call to_upper
not_token_or_alpha:
	ld (bc),a
	inc hl
	inc bc
	cp a,'"'			; See if it's a string.
	jp z,string_loop
	cp a,"'"			; See if it's a comment.
	jp z,comment_loop
	jp loop
string_loop:
	; It's a string, copy to end of string or line (no embedded quotes).
	ld a,(hl)
	or a,a
	jp z,done			; End of line.
	cp a,NL
	jp z,done			; Newline.
	ld (bc),a
	inc hl
	inc bc
	cp a,'"'			; Check end of string.
	jp nz,string_loop
	jp loop
comment_loop:
	ld a,(hl)
	or a,a
	jp z,done			; End of line.
	cp a,NL
	jp z,done			; Newline.
	ld (bc),a
	inc hl
	inc bc
	jr comment_loop

done:
	xor a,a				; Nul-terminate BC.
	ld (bc),a
	ret	
#endlocal

; If HL points to a string that starts with any token string (case-insensitively),
; return that token's value in A and advance HL to the end of the token string.
; Otherwise return 0 in A.
find_token:
#local
	push bc
	push hl
	push de

	ld bc,tokens			; Pointer into tokens.
	ld e,0x80			; Token counter.
token_loop:
	; Test one token.
	push hl				; Save start of input string.
	ld a,(bc)			; Load first token char.
	and a,0x7F			; Strip high bit.
cmp_loop:
	ld d,a				; Save token char.
	ld a,(hl)			; Load input char.
	call to_upper			; Convert to upper case.
	cp a,d				; See if we have a match.
	jr nz,skip_loop			; Not this token.
	inc bc				; This char matched, bump pointers.
	inc hl
	ld a,(bc)			; Load next token char.
	or a,a
	jp p,cmp_loop			; Not end of token, keep comparing.
	; We found a match!
	ld a,e				; Token counter.
	pop bc				; This was HL but we want to keep our HL.
	pop de
	pop bc				; This was HL but we want to keep our HL.
	pop bc
	ret

skip_loop:
	; No match, skip rest of token.
	inc bc
	ld a,(bc)
	or a,a
	jp p,skip_loop
	pop hl				; Restore input pointer.
	and a,0x7F			; Drop high bit.
	jr z,end_of_tokens		; It's zero, end of tokens.
	ld a,e				; Bump token counter.
	inc a
	ld e,a
	jp token_loop

end_of_tokens:
	ld a,0				; "Not found"

	pop de
	pop hl
	pop bc
	ret
#endlocal

; Write the detokenized version of the string at HL.
detokenize:
#local
	push hl
	push bc
loop:
	ld a,(hl)			; Fetch token or character.
	or a,a				; See what we got.
	jp z,done			; Nul indicates end of string.
	call detokenize_char
	inc hl
	jp loop
done:
	pop bc
	pop hl
	ret
#endlocal

; Write the detokenized version of the character in A.
; Destroys BC.
detokenize_char:
#local
	or a,a				; See what we got.
	jp p,plain_char			; High bit not set, it's a regular character.
	ld bc,tokens			; BC will walk through token list.
	and a,0x7F			; The 0-based index of token.
token_loop:
	jp z,found_token		; A has reached zero, we found it.
	push af
token_skip:
	inc bc				; Skip over the bad token.
	ld a,(bc)
	or a,a
	jp p,token_skip 		; Until we find a char with high bit set.
	; TODO handle going past last token
	pop af
	dec a				; Decrement token index.
	jp token_loop

found_token:
	ld a,(bc)			; Read the token.
print_token_loop:
	and a,0x7F			; Clear high bit.
	call write_char
	inc bc
	ld a,(bc)
	or a,a
	jp p,print_token_loop		; Until we reach start of next token.
	ret

plain_char:
	call write_char			; Write plain char.
	ret
#endlocal

; Convert A to upper case.
to_upper:
#local
	cp a,'a'
	ret c
	cp a,'z'+1
	ret nc
	and a,0xDF			; Convert to lower case (remove 0x20 bit).
	ret
#endlocal

; Clear carry if A is a digit (0-9).
is_digit:
	cp a,'0'
	ret c
	cp a,'9'+1
	ccf
	ret

; Skip the whitespace at DE, leaving the next found character in A.
skip_whitespace:
	ld a,(de)
	inc de
	cp a,' '
	jr z,skip_whitespace
	cp a,TAB
	jr z,skip_whitespace
	dec de
	ret

; Compute the length of the nul-terminated string at HL into BC.
strlen:
#local
	push hl
	xor a,a				; We're looking for nul.
	ld b,a				; Clear BC.
	ld c,a
	cpir				; Look for nul.
	ld hl,0xFFFF			; Start with -1, BC is incremented on nul.
	or a,a				; Clear carry.
	sbc hl,bc			; Negate BC.
	ld bc,hl
	pop hl
	ret
#endlocal

; Parses a variable name at DE.
;
; If DE points to a non-array variable name (such as "XY"):
;
;     BC has the variable name (X in B, Y or nul in C).
;     DE is advanced past the name.
;     C flag is clear.
;     Z flag is clear.
;
; If DE points to an array variable name (such as "XY("):
;
;     BC has the variable name with B's high bit set
;	(X|0x80 in B, Y or nul in C).
;     DE is advanced past the open parenthesis.
;     C flag is clear.
;     Z flag is set.
;
; Otherwise:
;
;     DE is advanced past initial whitespace.
;     BC is untouched.
;     A has the next character.
;     C flag is set.
;     Z flag is unspecified.
;
parse_variable_name:
#local
	call skip_whitespace
	cp a,'A'			; Check if valid first letter (A-Z).
	ret c
	cp a,'Z'+1
	jp c,is_variable
	ccf				; Carry means no variable.
	ret
is_variable:
	ld b,a				; Put the variable name in BC.
	ld c,0
	inc de				; Skip the first letter.
	ld a,(de)
	cp a,'0'			; Check if valid second letter (A-Z, 0-9).
	jr c,one_letter
	cp a,'Z'+1
	jr nc,one_letter
	cp a,'9'+1
	jr c,two_letter
	cp a,'A'
	jr c,one_letter
two_letter:
	inc de				; Skip the second letter.
	ld c,a
one_letter:
	call skip_whitespace
	cp a,'('
	scf
	ccf
	ret nz				; Not array, clear Z and C flags.
	inc de				; Skip parenthesis.
	ld a,b				; Set high bit of B to indicate array.
	or a,0x80
	ld b,a
	xor a,a				; Clear C and set Z to indicate array.
	ret
#endlocal

; Compile the nul-terminated tokenized code at DE to a binary buffer at HL.
; Restores DE but keeps HL just past the last byte that was written.
compile_line:
#local
	push de
	push bc
	; Prepare state.
	xor a,a
	ld ix,eol_ptr			; Clear our eol_ptr linked list.
	ld (ix),a
	ld (ix+1),a
	ld ix,else_ptr			; Clear our else_ptr linked list.
	ld (ix),a
	ld (ix+1),a

start_of_statement:
	call parse_variable_name	; See if it's an assignment.
	jr nc,found_variable		; Found a variable name.
	or a,a				; Test token.
	jp m,compile_token		; High bit is set, it's a token.
	; Fallthrough, assume empty statement.

end_of_statement:			; Process stuff after statement.
	call skip_whitespace
	or a,a
	jp z,eol			; Nul byte is end of the buffer.
	cp a,"'"			; Check if comment.
	jp z,compile_rem		; Skip it.
	cp a,':'			; Statement separator.
	call expect_and_skip
	jp start_of_statement

found_variable:
	jp z,found_array_variable
	call find_variable		; Address is in BC.
	push bc				; Save address of variable.
	ld a,T_OP_EQU
	call expect_and_skip
	call compile_expression		; Evaluate RHS, result on stack.
	pop bc				; Restore address of variable.
	call add_pop_de
	m_add I_LD_HL_IMM		; Variable address in HL.
	m_add c
	m_add b
	m_add I_LD_HL_E			; Write DE to variable.
	m_add I_INC_HL
	m_add I_LD_HL_D
	jp end_of_statement
found_array_variable:
	call find_variable		; Address is in BC. TODO should fail if not defined.
	push bc				; Base address of array.
	call compile_expression		; Array index on stack.
	ld a,')'
	call expect_and_skip
	call add_pop_hl			; Get index into HL.
	m_add I_ADD_HL_HL		; Double HL, two bytes per array entry.
	pop bc				; Base address.
	m_add I_LD_BC_IMM		; Load base address.
	m_add c
	m_add b
	m_add I_ADD_HL_BC		; Add offset to base address.
	m_add I_PUSH_HL			; Element address.
	ld a,T_OP_EQU
	call expect_and_skip
	call compile_expression		; Evaluate RHS, result on stack.
	call add_pop_de			; Value.
	m_add I_POP_HL			; Element address.
	m_add I_LD_HL_E			; Write DE to variable.
	m_add I_INC_HL
	m_add I_LD_HL_D
	jp end_of_statement

back_up_and_error:
	dec de				; Back up to bad byte.
	jp compile_error

; Do end-of-line processing.
eol:
	call fill_else_ptr		; Insert virtual ELSE.
	jr nz,eol			; Until they're all done.
	push de
	ld ix,eol_ptr			; Fill eol_ptr (ELSE) linked list.
	call write_hl_to_ix_linked_list
	pop de
	jp done

compile_token:
	inc de				; Skip token.
	cp a,T_LAST_STMT+1		; Just past the end of statements.
	jp nc,back_up_and_error		; Not a statement.
	sub a,T_FIRST_STMT		; 0-based index.
	rlca				; Double A, two bytes per entry.
	ld c,a				; BC = offset
	ld b,0
	push hl
	ld hl,compile_command_dispatch	; Look up dispatch in table.
	add hl,bc
	ld c,(hl)			; Get address in table.
	inc hl
	ld b,(hl)
	pop hl
	ld a,b				; See if it's zero.
	or a,c
	jp z,back_up_and_error		; Unimplemented statement.
	ld a,b				; See if we should compile a CALL to that address.
	or a,a
	jp m,compile_call		; High bit means to just compile a CALL.
	push bc				; Jump to BC by pushing and returning.
	ret				; ... since we want to keep HL intact.

        ; Compile a call to AC.
compile_call:
	and a,0x7F			; Clear high bit of address.
	m_add I_CALL			; Compile a CALL to it.
	m_add c
	m_add a
	; TODO Check if overrunning compile buffer.
	jp end_of_statement

; Compile the SET statement.
compile_set:
	ld a,1				; Specify that we want to set.
	push af
compile_set_internal:
	ld a,'('			; Skip open parenthesis.
	call expect_and_skip
	call compile_expression		; Read X coordinate onto the stack.
	ld a,','			; Skip comma.
	call expect_and_skip
	call compile_expression		; Read Y coordinate onto the stack.
	call add_pop_de			; Restore Y.
	m_add I_LD_C_E		        ; Y to C.
	m_add I_POP_DE		        ; Restore X.
	m_add I_LD_B_E		        ; X to B.
	ld a,')'			; Skip close parenthesis.
	call expect_and_skip
	pop af				; Whether to set or reset.
	m_add I_LD_A_IMM
	m_add a
	m_add I_CALL
	m_add_word set_pixel
	jp end_of_statement

; Compile the RESET statement.
compile_reset:
	ld a,0				; Specify that we want to reset.
	push af
	jr compile_set_internal

; Compile the FOR statement.
compile_for:
	call parse_variable_name	; Variable address in BC.
	jp c,compile_error		; Didn't find a variable name.
	call find_variable		; Address is in BC.
	push bc				; Save address.
	ld a,T_OP_EQU
	call expect_and_skip		; Skip equal sign.
	call compile_expression		; Start value is on the stack.
	pop bc				; Restore variable address.
	call add_pop_de			; Start value.
	m_add I_LD_HL_IMM		; Variable address in HL.
	m_add c
	m_add b
	m_add I_LD_HL_E			; Write DE to variable.
	m_add I_INC_HL
	m_add I_LD_HL_D
	ld a,T_TO
	push bc				; Variable address.
	call expect_and_skip
	call compile_expression		; End value is on the stack.
	ld bc,(for_pointer)
	inc bc				; Pre-increment to the next entry.
	inc bc
	inc bc
	inc bc
	ld (for_pointer),bc
	call add_pop_de			; End value.
	m_add I_LD_HL_IMM		; Address of end value.
	m_add c
	m_add b
	m_add I_LD_HL_E			; Store end value.
	m_add I_INC_HL
	m_add I_LD_HL_D
	m_add I_INC_HL
	pop bc				; Variable address.
	push hl				; Compile pointer.
	ld hl,(for_pointer)
	ld (hl),c			; Save BC, address of variable.
	inc hl
	ld (hl),b
	inc hl
	pop bc				; Pop compile address (pushed as HL).
	ld (hl),c			; Save BC, address of top of loop.
	inc hl
	ld (hl),b
	ld hl,bc			; Restore compile pointer to HL.
	jp end_of_statement

; Compile the NEXT statement.
compile_next:
	call parse_variable_name	; Skip optional variable name.
	; TODO check if the same variable.
	; TODO check if NEXT without FOR.
	push de				; Source pointer.
	push hl				; Compile pointer, must be top of stack.
	ld hl,(for_pointer)
	ld de,hl			; Save in DE.
	ld c,(hl)			; Address of variable in BC.
	inc hl
	ld b,(hl)
	inc hl

	ex (sp),hl
	m_add I_LD_HL_IMM		; Variable address in HL.
	m_add c
	m_add b
	m_add I_LD_E_HL			; Variable value in DE.
	m_add I_INC_HL
	m_add I_LD_D_HL
	m_add I_INC_DE			; Increment loop variable.
	m_add I_LD_HL_D			; Save new value.
	m_add I_DEC_HL
	m_add I_LD_HL_E
	ex (sp),hl

	ld c,(hl)			; Address of top of loop in BC.
	inc hl
	ld b,(hl)
	inc hl
	
	ex (sp),hl
	m_add I_LD_A_ADDR		; End value into HL.
	m_add e
	m_add d
	m_add I_LD_L_A
	inc de
	m_add I_LD_A_ADDR
	m_add e
	m_add d
	m_add I_LD_H_A
	m_add I_OR_A_A			; Clear carry.
	m_add I_SBC_HL_DE_1
	m_add I_SBC_HL_DE_2
	m_add I_JP_P			; Jump if I (DE) <= END (HL).
	m_add c				; Top of loop.
	m_add b
	ex (sp),hl

	ld hl,(for_pointer)		; Pop FOR stack.
	dec hl
	dec hl
	dec hl
	dec hl
	ld (for_pointer),hl

	pop hl
	pop de
	jp end_of_statement

; Compile the DIM statement.
compile_dim:
#local
	push hl
	call parse_variable_name	; Name in BC.
	jp c,compile_error		; No variable name.
	jp nz,compile_error		; Non-array variable name.
	push bc				; Variable name.
	call skip_whitespace
	cp a,'0'			; Make sure we have a number.
	jp c,compile_error
	cp a,'9'+1
	jp nc,compile_error
	call read_numeric_literal	; Count into BC.
	inc bc				; Indices 0-N are allowed, so must add one.
	ld hl,bc			; Count into HL.
	add hl,hl			; Size into HL.
	ld a,')'
	call expect_and_skip
	pop bc				; Name in BC.
	push de				; Source pointer.
	push hl				; Size.
	ld hl,variables
loop:
	ld a,(hl)			; Check the first letter.
	or a,a
	jr z,not_found			; Nul if end of list.
	inc hl				; Skip first letter.
	cp a,b
	jr nz,not_match
	ld a,(hl)			; Check the second letter.
	cp a,c
	jp z,already_defined		; Variable already defined.
not_match:
	inc hl				; Skip second letter.
	ld e,(hl)			; Read data size into DE.
	inc hl
	ld d,(hl)
	inc hl
	add hl,de			; Skip data.
	jp loop
not_found:
	; TODO check out of variable space.
	ld (hl),b			; Write name.
	inc hl
	ld (hl),c
	inc hl
	pop bc				; Size
	ld (hl),c			; Size (Count*2).
	inc hl
	ld (hl),b
	inc hl
	ld (hl),0			; Initialize value to zero.
	ld de,hl
	inc de
	ldir				; BC is one too high, to nul out next var name.
	pop de
	pop hl
	jp end_of_statement
already_defined:
	ld hl,array_already_defined_msg
	call write_text
	jp write_compile_line_number	; TODO misleading message
#endlocal

; Compile the address part of a GOTO or GOSUB statement. The
; JP or CALL must already have been added.
compile_goto_gosub:
#local
	; TODO can't call this from immediate mode, program isn't compiled.
	; maybe have a global flag for whether the compile is valid, set after
	; compile and reset after any code modification. Or this could trigger
	; a compilation first.
	call skip_whitespace
	call is_digit			; Verify that we have a number.
	jp c,compile_error
	call read_numeric_literal	; BC has the line number.
	push hl				; Save write pointer.
	call find_line_number		; HL has address of line.
	jp nc,line_not_found		; Line number not found.
	inc hl				; Skip next pointer.
	inc hl
	inc hl				; Skip line number.
	inc hl
	ld c,(hl)			; Compile address or head of linked list into BC.
	inc hl
	ld b,(hl)
	dec hl
	ex (sp),hl			; HL=write pointer, top of stack=list head.
	m_add c				; This could be the head of linked list too.
	m_add b
	ex (sp),hl			; HL=list head, top of stack=write pointer.
	push hl				; Head.
	or a,a				; Clear carry
	sbc hl,de			; Compare to token pointer.
	pop hl				; Restore head.
	jp c,backward_goto		; HL (target) < DE (source), skip forward goto stuff.
	; here HL points to head, BC is scratch, DE points to token, stack
	; has place to write JP address.
	pop bc				; Write pointer
	dec bc				; Back up to address in JP.
	dec bc
	ld (hl),c			; Write GOTO address to head of linked list.
	inc hl
	ld (hl),b
	ld hl,bc			; Write pointer.
	inc hl				; Skip address of JP.
	inc hl
	jp end_of_statement
backward_goto:
	pop hl				; We've written the pointer.
	jp end_of_statement
line_not_found:
	ld hl,line_number_error_msg_part1
	call write_text
	ld hl,bc
	call write_unsigned_decimal_word
	ld hl,line_number_error_msg_part2
	call write_text
	jp write_compile_line_number
#endlocal

; Compile the GOTO statement.
compile_goto:
	m_add I_JP			; Jump to line.
	jp compile_goto_gosub

; Compile the GOSUB statement.
compile_gosub:
	m_add I_CALL			; Call routine.
	jp compile_goto_gosub

; Compile the RETURN statement.
compile_return:
	m_add I_RET
	jp end_of_statement

; Compile the REM statement.
compile_rem:
	ld a,(de)			; Skip rest of line.
	or a,a
	jp z,end_of_statement
	inc de
	jr compile_rem

; Compile the IF statement.
compile_if:
	call compile_expression		; Conditional onto the stack.
	call skip_whitespace
	cp a,T_THEN			; Skip optional THEN.
	jp nz,not_then
	inc de
not_then:
	call add_pop_de
	m_add I_LD_A_D			; See if conditional is zero.
	m_add I_OR_A_E
	m_add I_JP_Z			; Skip rest of line (or to ELSE) if false.
	ld ix,else_ptr			; Save compile location in else_ptr.
	ld c,(ix)
	ld b,(ix+1)
	ld (ix),l
	ld (ix+1),h
	m_add c				; To be filled in later, see "eol".
	m_add b
	jp start_of_statement		; Compile conditional statement.

compile_else:
	m_add I_JP			; Skip rest of line when we reach ELSE.
	ld ix,eol_ptr			; Insert compile location in eol_ptr list.
	ld c,(ix)			; Save head of linked list.
	ld b,(ix+1)
	ld (ix),l			; Insert our current location.
	ld (ix+1),h
	m_add c                         ; To be filled in later, see "eol".
	m_add b
	call fill_else_ptr		; Fill JP from IF to here.
	jp z,else_without_if		; Show error message.
	jp start_of_statement

; Check if the else_ptr points to something, and fill it if necessary
; with the contents of HL (binary pointer), updating the linked list
; and clearing Z. If the linked list is empty, sets Z. Destroys IX.
fill_else_ptr:	
#local
	push de
	ld ix,else_ptr			; See where else_ptr points to (DE).
	ld e,(ix)			; DE = *else_ptr
	ld d,(ix+1)
	ld a,e				; See if we saved an address there (DE == 0).
	or a,d
	jr z,null_else_ptr
	ld a,(de)			; Save current value back to else_ptr.
	ld (ix),a			; *else_ptr = *DE
	inc de
	ld a,(de)
	ld (ix+1),a
	ld a,h				; Write our compile buffer address there (HL).
	ld (de),a			; *DE = HL
	dec de
	ld a,l
	ld (de),a
	xor a				; Clear Z flag.
	inc a
null_else_ptr:
	pop de
	ret
#endlocal

; Compile the LOAD statement, which we use to load demo code.
compile_load:
	call compile_expression		; Program number on the stack.
	call add_pop_de			; Program number.
	m_add I_CALL
	m_add_word load_sample
	jp end_of_statement

; Compile the POKE statement.
compile_poke:
	call compile_expression		; Address onto the stack.
	ld a,','
	call expect_and_skip
	call compile_expression		; Value onto the stack.
	call add_pop_de			; Value.
	m_add I_LD_A_E
	m_add I_POP_DE			; Address.
	m_add I_LD_DE_A
	jp end_of_statement

; Compile the PRINT statement.
compile_print:
	call compile_expression		; Onto the stack.
	call add_pop_hl			; Move to HL for write_signed_decimal_word.
	m_add I_CALL
	m_add_word write_signed_decimal_word
	m_add I_LD_A_IMM
	m_add NL
	m_add I_CALL
	m_add_word write_char
	jp end_of_statement

done:
	pop bc
	pop de
	ret

; Skip whitespace at DE, expect the character in A, and skip it.
expect_and_skip:
	push bc
	ld b,a
	call skip_whitespace
	ld a,(de)
	cp a,b
	jp nz,compile_error
	inc de
	pop bc
	ret

; Parse the expression at DE into the binary buffer at HL. The compiled
; code leaves the result on the runtime stack.
compile_expression:
#local
	; This function is called recursively, so we must save global state.
	ld a,(expect_unary)		; Save expect_unary.
	push af
	push iy				; Save op stack pointer.
	ld iy,-MAX_OP_STACK_SIZE	; Space for op stack.
	add iy,sp
	ld sp,iy
	ld (iy),OP_INVALID		; Sentinel value.
	ld a,1				; Expect unary initially.
expr_loop:
	; At the top of this loop, A must contain whether we expect a unary operator (0 or 1).
	ld (expect_unary),a		; Whether to expect unary.
	call skip_whitespace
	call is_digit			; See if it's a number.
	jr c,not_number
	call compile_numeric_literal
	ld a,0				; Expect binary operator after operand.
	jp expr_loop
not_number:
	cp a,T_OP_ADD
	jr z,push_op_add_or_pos
	cp a,T_OP_SUB
	jr z,push_op_sub_or_neg
	cp a,T_OP_MUL
	jr z,push_op_mul
	cp a,T_OP_DIV
	jr z,push_op_div
	cp a,T_OP_LT
	jr z,push_op_lt_or_neq
	cp a,T_OP_GT
	jr z,push_op_gt
	cp a,T_OP_EQU
	jr z,push_op_equ
	cp a,T_AND
	jr z,push_op_and
	cp a,T_OR
	jr z,push_op_or
	cp a,T_NOT
	jr z,push_op_not
	cp a,'('
	jr z,push_open_parens
	cp a,')'
	jr z,push_close_parens
	jp not_an_op
push_op_add_or_pos:
	ld a,(expect_unary)
	or a,a
	ld a,OP_NO_OP
	jr nz,process_op
	ld a,OP_ADD
	jr process_op
push_op_sub_or_neg:
	ld a,(expect_unary)
	or a,a
	ld a,OP_NEG
	jr nz,process_op
	ld a,OP_SUB
	jr process_op
push_op_mul:
	ld a,OP_MUL
	jr process_op
push_op_div:
	ld a,OP_DIV
	jr process_op
push_op_lt_or_neq:
	push de				; Save position
	inc de				; Skip <.
	call skip_whitespace		; See if it's <> not equal.
	cp a,T_OP_GT
	jr z,push_op_neq
	pop de				; Go back to <.
	ld a,OP_LT
	jr process_op
push_op_neq:
	inc sp				; Dump saved position.
	inc sp
	ld a,OP_NEQ
	jr process_op
push_op_gt:
	ld a,OP_GT
	jr process_op
push_op_equ:
	ld a,OP_EQ
	jr process_op
push_op_and:
	ld a,OP_AND
	jr process_op
push_op_or:
	ld a,OP_OR
	jr process_op
push_op_not:
	ld a,OP_NOT
	jr process_op
push_open_parens:
	call error_if_not_expecting_unary
	ld a,OP_OPEN_PARENS
	jr process_op
push_close_parens:
#local
pop_loop:				; Pop ops until matching open parenthesis.
	ld a,(iy)			; Load operator at top of stack.
	cp a,OP_INVALID			; See if there's no matching open parens.
	jp z,end_compile_expression	; Assume end of function call, end expression.
	push af				; Save operator.
	call pop_operator_stack		; Compile op at top of stack.
	pop af				; Restore operator.
	cp a,OP_OPEN_PARENS		; See if it was the matching parenthesis.
	jr nz,pop_loop			; If not, keep going.
	ld a,OP_CLOSE_PARENS
	jr process_op
#endlocal
process_op:
	; We have our operator in A. Check that it's valid here. If we're expecting
	; unary, then the operator must be unary, so reject expressions like "*5".
	ld b,a				; Save op.
	ld a,(expect_unary)		; See if we're expecting unary.
	or a,a
	ld a,b				; Restore op.
	jp z,unary_check_passed		; Not expecting unary.
	cp a,OP_NO_OP
	jp z,unary_check_passed		; Probably +5, that's unary.
	cp a,OP_NEG
	jp z,unary_check_passed		; -5, that's unary.
	cp a,OP_NOT
	jp z,unary_check_passed		; NOT, that's unary.
	cp a,OP_OPEN_PARENS
	jp nz,compile_error		; Got binary operator when expected unary.
unary_check_passed:
	; See if we should push this particular operator.
	cp a,OP_CLOSE_PARENS		; These are not on the op stack.
	jr z,skip_pushing_op
	cp a,OP_NO_OP
	jr z,skip_pushing_op
	call push_operator_stack	; Push this operator on the stack.
skip_pushing_op:
	inc de				; Advance source pointer.
	cp a,OP_CLOSE_PARENS		; Update "expect_unary".
	ld a,1				; Expect unary operator after operators or close parens.
	jp nz,not_close_parens
	ld a,0				; Expect binary operator after close parens.
not_close_parens:
	jp expr_loop
not_an_op:
	cp a,T_RND
	jr z,compile_rnd
	cp a,T_PEEK
	jp z,compile_peek
	jp not_function
compile_rnd:
	call error_if_not_expecting_unary
	inc de
	ld a,'('
	call expect_and_skip
	call skip_whitespace
	cp a,')'
	jp z,no_rnd_expression		; Immediate close parenthesis, no range parameter.

	; If the range is a literal power of two, mask instead of dividing.
	; That's 36 cycles instead of about 1200. Only works for a literal,
	; since otherwise we don't know the range until run time.
	push de				; Save position, we may have to re-parse.
	call is_digit
	jr c,not_masked			; Doesn't even start with a digit.
	call read_numeric_literal	; Range into BC.
	call skip_whitespace
	cp a,')'
	jr nz,not_masked		; More than just a literal, so give up.
	ld a,b				; Zero is not a power of two.
	or a,c
	jr z,not_masked
	dec bc				; BC = mask = range - 1.
	push bc				; Save the mask.
mask_loop:
	; A power of two minus one is all ones, so shift ones out the bottom
	; until nothing is left. Any zero bit means it wasn't a power of two.
	ld a,b
	or a,c
	jr z,use_mask			; Ran out of bits and they were all ones.
	ld a,c				; Check the bottom bit.
	and a,1
	jr z,drop_mask			; Found a zero bit, so give up.
	srl b
	rr c
	jr mask_loop
drop_mask:
	pop bc				; Discard the mask.
not_masked:
	pop de				; Back up and parse it as an expression.
	jr rnd_expression
use_mask:
	pop bc				; Restore the mask.
	inc sp				; Discard the saved source position.
	inc sp
	inc de				; Skip the close parenthesis.
	m_add I_CALL			; Generate random number in DE.
	m_add_word rnd
	m_add I_LD_A_E			; DE &= mask, which is rnd % range.
	m_add I_AND_A_IMM
	m_add c
	m_add I_LD_E_A
	m_add I_LD_A_D
	m_add I_AND_A_IMM
	m_add b
	m_add I_LD_D_A
	m_add I_INC_DE			; Result is 1 to N.
	m_add I_PUSH_DE			; Push result.
	ld a,0				; Expect binary operator after operand.
	jp expr_loop

rnd_expression:
	call compile_expression		; Onto the stack.
	ld a,')'
	call expect_and_skip
	m_add I_CALL			; Generate random number in DE.
	m_add_word rnd
	m_add I_LD_B_D		        ; Random number in BC.
	m_add I_LD_C_E
	m_add I_POP_DE		        ; Restore range.
	m_add I_PUSH_HL			; Save HL. TODO is this necessary?
	m_add I_CALL			; Compute rnd (BC) % range (DE) into HL.
	m_add_word bc_div_de
	m_add I_LD_D_H		        ; Result into DE.
	m_add I_LD_E_L
	m_add I_INC_DE		        ; Result is 1 to N.
	m_add I_POP_HL			; Restore HL.
	m_add I_PUSH_DE			; Push result.
	ld a,0				; Expect binary operator after operand.
	jp expr_loop
no_rnd_expression:
	call expect_and_skip		; Skip ')'.
	m_add I_CALL			; Generate random number in DE.
	m_add_word rnd
	m_add I_PUSH_DE			; Push result.
	ld a,0				; Expect binary operator after operand.
	jp expr_loop
compile_peek:
	call error_if_not_expecting_unary
	inc de
	ld a,'('
	call expect_and_skip
	call compile_expression		; Onto the stack.
	ld a,')'
	call expect_and_skip
	call add_pop_de
	m_add I_LD_A_DE
	m_add I_LD_E_A
	m_add I_XOR_A_A
	m_add I_LD_D_A
	m_add I_PUSH_DE
	ld a,0				; Expect binary operator after operand.
	jp expr_loop
not_function:
	call parse_variable_name	; See if it's a variable.
	jp c,end_of_expression		; Nope.
	call error_if_not_expecting_unary
	jp z,found_array_variable	; See if it's an array dereference.
	call find_variable		; Address is in BC.
	m_add I_LD_A_ADDR		; Variable value in DE.
	m_add c
	m_add b
	m_add I_LD_E_A
	inc bc
	m_add I_LD_A_ADDR
	m_add c
	m_add b
	m_add I_LD_D_A
	m_add I_PUSH_DE			; Push result.
	ld a,0				; Expect binary operator after operand.
	jp expr_loop
found_array_variable:
	call find_variable		; Address is in BC. TODO should fail if not defined.
	push bc				; Base address of array.
	call compile_expression		; Array index on stack.
	ld a,')'
	call expect_and_skip
	call add_pop_hl			; Get index into HL.
	m_add I_ADD_HL_HL		; Double HL, two bytes per array entry.
	pop bc				; Base address.
	m_add I_LD_BC_IMM		; Load base address.
	m_add c
	m_add b
	m_add I_ADD_HL_BC		; Add offset to base address.
	m_add I_LD_E_HL			; Dereference to get value.
	m_add I_INC_HL
	m_add I_LD_D_HL
	m_add I_PUSH_DE			; Push result.
	ld a,0				; Expect binary operator after operand.
	jp expr_loop

end_of_expression:
pop_loop:
	ld a,(iy)			; Get the operator.
	cp a,OP_INVALID			; Sentinel value.
	jr z,end_compile_expression
	cp a,OP_OPEN_PARENS
	jp z,compile_error		; Extra open parenthesis.
	call pop_operator_stack
	jr pop_loop
end_compile_expression:
	; See if we had a valid expression.
	ld a,(expect_unary)		; Expect unary implies we're expecting an operand.
	or a,a
	jp nz,compile_error
	; Restore global state from recursive call.
	ld iy,MAX_OP_STACK_SIZE		; Space for op stack.
	add iy,sp
	ld sp,iy
	pop iy				; Restore op stack pointer.
	pop af
	ld (expect_unary),a		; Restore expect_unary.
	ret
#endlocal

; Push the operator in A onto the operator stack. Follow the Shunting-yard
; algorithm so that higher-precedence operators are performed
; first. Leaves the operator in A.
;
; https://en.wikipedia.org/wiki/Shunting-yard_algorithm
; http://wcipeg.com/wiki/Shunting_yard_algorithm
push_operator_stack:
#local
	; Before we can push an operator, we may have to pop some.
	push af				; Save op we're pushing.
	; Don't pop if we're adding unary or open parens.
	cp a,OP_NO_OP
	jp z,done_popping
	cp a,OP_NEG
	jp z,done_popping
	cp a,OP_NOT
	jp z,done_popping
	cp a,OP_OPEN_PARENS
	jr z,done_popping		; Don't pop if we're pushing open parenthesis.
	and a,0x0F			; Grab precedence of op we're pushing.
	ld b,a				; Save precedence in B.
pop_loop:
	ld a,(iy)			; Load operator at top of stack.
	cp a,OP_INVALID
	jr z,done_popping		; Nothing on stack to pop.
	cp a,OP_OPEN_PARENS
	jr z,done_popping		; Don't pop open parens.
	ld c,a				; Save operator at top of stack.
	and a,0x0F			; Get precedence of top of stack.
	cp a,b				; See if it's lower precedence.
	jr c,done_popping		; Top of stack is lower, don't pop.
	ld a,c				; Restore operator at top of stack.
	call pop_operator_stack		; Compile op at top of stack.
	jr pop_loop
done_popping:
	pop af				; Restore operator we're pushing.
	; TODO check op stack overflow, maybe use sentinel.
	inc iy				; Pre-increment.
	ld (iy),a			; Push operator.
	ret
#endlocal

; Pop one operator off the op stack and compile it. The operator
; must already be in A.
pop_operator_stack:
#local
	; TODO perhaps move the calls to add_pop_de here.
	dec iy				; Pointer is post-decremented.
	cp a,OP_ADD
	jr z,compile_op_add
	cp a,OP_SUB
	jr z,compile_op_sub
	cp a,OP_MUL
	jr z,compile_op_mul
	cp a,OP_DIV
	jr z,compile_op_div
	cp a,OP_NEG
	jr z,compile_op_neg
	cp a,OP_LT
	jp z,compile_op_lt
	cp a,OP_GT
	jp z,compile_op_gt
	cp a,OP_EQ
	jp z,compile_op_eq
	cp a,OP_NEQ
	jp z,compile_op_neq
	cp a,OP_AND
	jp z,compile_op_and
	cp a,OP_OR
	jp z,compile_op_or
	cp a,OP_NOT
	jp z,compile_op_not
	cp a,OP_OPEN_PARENS
	jp z,compile_open_parens
	jp internal_error
compile_op_add:
	call add_pop_de			; Second operand.
	call add_pop_hl			; First operand.
	m_add I_ADD_HL_DE
	m_add I_PUSH_HL
	ret
compile_op_sub:
	call add_pop_de			; Second operand.
	call add_pop_hl			; First operand.
	m_add I_OR_A_A			; Clear carry.
	m_add I_SBC_HL_DE_1
	m_add I_SBC_HL_DE_2
	m_add I_PUSH_HL
	ret
compile_op_mul:
	call add_pop_de			; Second operand.
	m_add I_POP_BC			; First operand.
	m_add I_CALL
	m_add_word bc_mul_de		; DEHL = BC * DE.
	m_add I_PUSH_HL
	ret
compile_op_div:
	call add_pop_de			; Second operand.
	m_add I_POP_BC			; First operand.
	m_add I_CALL
	m_add_word bc_div_de_signed	; BC = BC / DE.
	m_add I_PUSH_BC
	ret
compile_op_neg:
	call add_pop_de			; Operand.
	m_add I_XOR_A_A			; Negate DE: First clear A.
	m_add I_SUB_A_E
	m_add I_LD_E_A			; E = -E, carry iff E != 0.
	m_add I_SBC_A_A			; A = orig E == 0 ? 0 : -1.
	m_add I_SUB_A_D
	m_add I_LD_D_A			; D = -D with borrow from E.
	m_add I_PUSH_DE
	ret
compile_op_lt:
	call add_pop_de			; Second operand.
	call add_pop_hl			; First operand.
	m_add I_XOR_A_A			; Clear A and carry.
	m_add I_SBC_HL_DE_1		; If (HL < DE) sign = 1 else sign = 0.
	m_add I_SBC_HL_DE_2
	m_add I_SLA_H_1			; Move sign of HL to carry.
	m_add I_SLA_H_2			; If (HL < DE) carry = 1 else carry = 0.
	m_add I_CCF			; If (HL < DE) carry = 0 else carry = 1.
	m_add I_RLA			; If (HL < DE) A = 0x00 else A = 0x01.
	m_add I_DEC_A			; If (HL < DE) A = 0xFF else A = 0x00.
	m_add I_LD_E_A			; If (HL < DE) DE = 0xFFFF else DE = 0x0000.
	m_add I_LD_D_A
	m_add I_PUSH_DE
	ret
compile_op_gt: ; Same as compile_op_lt, just switching operands.
	call add_pop_hl			; Second operand.
	call add_pop_de			; First operand.
	m_add I_XOR_A_A			; Clear A and carry.
	m_add I_SBC_HL_DE_1		; If (HL < DE) sign = 1 else sign = 0.
	m_add I_SBC_HL_DE_2
	m_add I_SLA_H_1			; Move sign of HL to carry.
	m_add I_SLA_H_2			; If (HL < DE) carry = 1 else carry = 0.
	m_add I_CCF			; If (HL < DE) carry = 0 else carry = 1.
	m_add I_RLA			; If (HL < DE) A = 0x00 else A = 0x01.
	m_add I_DEC_A			; If (HL < DE) A = 0xFF else A = 0x00.
	m_add I_LD_E_A			; If (HL < DE) DE = 0xFFFF else DE = 0x0000.
	m_add I_LD_D_A
	m_add I_PUSH_DE
	ret
compile_op_eq:
	call add_pop_hl			; Second operand.
	call add_pop_de			; First operand.
	m_add I_XOR_A_A			; Clear A and carry.
	m_add I_SBC_HL_DE_1		; If (HL == DE) z = 1 else z = 0.
	m_add I_SBC_HL_DE_2
	m_add I_JR_NZ			; Skip dec if they're different.
	m_add 1				; Dec is one byte.
	m_add I_DEC_A			; If (HL = DE) A = 0xFF else A = 0x00.
	m_add I_LD_E_A			; If (HL = DE) DE = 0xFFFF else DE = 0x0000.
	m_add I_LD_D_A
	m_add I_PUSH_DE
	ret
compile_op_neq:
	call add_pop_hl			; Second operand.
	call add_pop_de			; First operand.
	m_add I_XOR_A_A			; Clear A and carry.
	m_add I_SBC_HL_DE_1		; If (HL == DE) z = 1 else z = 0.
	m_add I_SBC_HL_DE_2
	m_add I_JR_Z			; Skip dec if they're the same.
	m_add 1				; Dec is one byte.
	m_add I_DEC_A			; If (HL <> DE) A = 0xFF else A = 0x00.
	m_add I_LD_E_A			; If (HL <> DE) DE = 0xFFFF else DE = 0x0000.
	m_add I_LD_D_A
	m_add I_PUSH_DE
	ret
compile_op_and:
	call add_pop_de			; Second operand.
	call add_pop_hl			; First operand.
	m_add I_LD_A_E			; Bit-wise AND.
	m_add I_AND_A_L
	m_add I_LD_E_A
	m_add I_LD_A_D
	m_add I_AND_A_H
	m_add I_LD_D_A
	m_add I_PUSH_DE
	ret
compile_op_or:
	call add_pop_de			; Second operand.
	call add_pop_hl			; First operand.
	m_add I_LD_A_E			; Bit-wise OR.
	m_add I_OR_A_L
	m_add I_LD_E_A
	m_add I_LD_A_D
	m_add I_OR_A_H
	m_add I_LD_D_A
	m_add I_PUSH_DE
	ret
compile_op_not:
	call add_pop_de			; Operand.
	m_add I_LD_A_E			; Bitwise inversion.
	m_add I_CPL
	m_add I_LD_E_A
	m_add I_LD_A_D
	m_add I_CPL
	m_add I_LD_D_A
	m_add I_PUSH_DE
	ret
compile_open_parens:
	ret				; No-op.
#endlocal

; Parse the numeric literal at DE into the binary buffer at HL.
; The compiled code puts the number on the stack.
compile_numeric_literal:
#local
	call error_if_not_expecting_unary
	push bc
	call read_numeric_literal	; Into BC.
	m_add I_LD_DE_IMM
	m_add c
	m_add b
	m_add I_PUSH_DE
	pop bc
	ret
#endlocal

; Add a I_POP_DE instruction, unless the previous instruction was I_PUSH_DE,
; in which case that instruction is removed. Destroys A.
add_pop_de:
#local
	dec hl
	ld a,(hl)
	cp a,I_PUSH_DE			; See if previous instruction was I_PUSH_DE.
	ret z				; If so, remove it (leave HL one less).
	inc hl				; Restore HL.
	ld (hl),I_POP_DE		; And actually add the pop.
	inc hl
	ret
#endlocal

; Add a "pop hl" instruction, unless the previous instruction was "push hl",
; in which case that instruction is removed. Destroys A.
;
; Note that this is dangerous, the previous byte might map to a "push hl" but
; actually be a data byte of a longer instruction. This is unlikely
; the way that this is used.
add_pop_hl:
#local
	dec hl
	ld a,(hl)
	cp a,I_PUSH_HL			; See if previous instruction was "push hl".
	ret z				; If so, remove it (leave HL one less).
	cp a,I_PUSH_DE			; See if previous instruction was "push de".
	jr z,was_push_de
	inc hl				; Restore HL.
	ld (hl),I_POP_HL		; And actually add the pop.
	inc hl
	ret
was_push_de:
	ld (hl),I_LD_H_D		; Replace push/pop with a copy.
	inc hl
	ld (hl),I_LD_L_E
	inc hl
	ret
#endlocal

; Load the code sample with 1-based number E.
load_sample:
#local
	ld hl,sample_program_list	; Start of table.
	ld b,e
table_loop:
	ld a,(hl)			; See if pointer is null.
	inc hl
	or a,(hl)
	inc hl
	jp z,runtime_error		; End of table.
	djnz table_loop
	call new			; Only new if there was no error.
	dec hl				; Dereference HL = (HL).
	ld a,(hl)
	dec hl
	ld l,(hl)
	ld h,a
line_loop:
	ld a,(hl)			; See if line is empty.
	or a,a
	ret z				; Done with program text.
	ld bc,input_buffer		; Tokenize to input buffer.
	call tokenize			; Tokenize HL to BC.
	inc hl				; Skip past nul or newline.
	ld de,input_buffer		; Address of tokenized line.
	call read_numeric_literal	; BC has line number.
	call delete_line		; Delete the line with that line number.
	inc de				; Skip exactly one space.
	call insert_line		; Insert the line into the program.
	jr line_loop
#endlocal

; Tokens from 0x80 to 0xBB are commands. These are the routines to call
; to compile each token. If the address has the high bit set (0x8000),
; end a CALL to that address is compiled.
compile_command_dispatch:
	dw end | 0x8000 ; END (0x80)
	dw compile_for ; FOR (0x81)
	dw compile_reset ; RESET (0x82)
	dw compile_set ; SET (0x83)
	dw cls | 0x8000 ; CLS (0x84)
	dw 0 ; CMD (0x85)
	dw 0 ; RANDOM (0x86)
	dw compile_next ; NEXT (0x87)
	dw 0 ; DATA (0x88)
	dw 0 ; INPUT (0x89)
	dw compile_dim ; DIM (0x8A)
	dw 0 ; READ (0x8B)
	dw 0 ; LET (0x8C)
	dw compile_goto ; GOTO (0x8D)
	dw run | 0x8000 ; RUN (0x8E)
	dw compile_if ; IF (0x8F)
	dw 0 ; RESTORE (0x90)
	dw compile_gosub ; GOSUB (0x91)
	dw compile_return ; RETURN (0x92)
	dw compile_rem ; REM (0x93)
	dw 0 ; STOP (0x94)
	dw compile_else ; ELSE (0x95)
	dw tron | 0x8000 ; TRON (0x96)
	dw troff | 0x8000 ; TROFF (0x97)
	dw 0 ; DEFSTR (0x98)
	dw 0 ; DEFINT (0x99)
	dw 0 ; DEFSNG (0x9A)
	dw 0 ; DEFDBL (0x9B)
	dw 0 ; LINE (0x9C)
	dw 0 ; EDIT (0x9D)
	dw 0 ; ERROR (0x9E)
	dw 0 ; RESUME (0x9F)
	dw 0 ; OUT (0xA0)
	dw 0 ; ON (0xA1)
	dw 0 ; OPEN (0xA2)
	dw 0 ; FIELD (0xA3)
	dw 0 ; GET (0xA4)
	dw 0 ; PUT (0xA5)
	dw 0 ; CLOSE (0xA6)
	dw compile_load ; LOAD (0xA7)
	dw 0 ; MERGE (0xA8)
	dw 0 ; NAME (0xA9)
	dw 0 ; KILL (0xAA)
	dw 0 ; LSET (0xAB)
	dw 0 ; RSET (0xAC)
	dw 0 ; SAVE (0xAD)
	dw 0 ; SYSTEM (0xAE)
	dw 0 ; LPRINT (0xAF)
	dw 0 ; DEF (0xB0)
	dw compile_poke ; POKE (0xB1)
	dw compile_print ; PRINT (0xB2)
	dw 0 ; CONT (0xB3)
	dw list | 0x8000 ; LIST (0xB4)
	dw llist | 0x8000 ; LLIST (0xB5)
	dw 0 ; DELETE (0xB6)
	dw 0 ; AUTO (0xB7)
	dw 0 ; CLEAR (0xB8)
	dw 0 ; CLOAD (0xB9)
	dw 0 ; CSAVE (0xBA)
	dw new | 0x8000 ; NEW (0xBB)
	
#endlocal				; End compile_line local block.

; Throws a compile error if we're not currently expecting a unary, in
; which case we also shouldn't be expecting things like numbereric literals,
; variables, and open parentheses.
error_if_not_expecting_unary:
#local
	push af
	ld a,(expect_unary)
	cp a,0
	jp z,compile_error
	pop af
	ret
#endlocal

; Given the name of the variable in BC (B is the first letter, C is the
; optional second letter, or nul), get the address of that variable's value
; in BC.
find_variable:
#local
	push hl
	push de
	ld hl,variables
loop:
	ld a,(hl)			; Check the first letter.
	or a,a
	jr z,not_found			; Nul if end of list.
	inc hl				; Skip first letter.
	cp a,b
	jr nz,not_match
	ld a,(hl)			; Check the second letter.
	cp a,c
	jr z,found
not_match:
	inc hl				; Skip second letter.
	ld e,(hl)			; Read data size into DE.
	inc hl
	ld d,(hl)
	inc hl
	add hl,de			; Skip data.
	jp loop
found:
	inc hl				; Skip second letter.
	inc hl				; Skip size.
	inc hl
	jr done
not_found:
	; TODO check out of variable space.
	ld (hl),b			; Write name.
	inc hl
	ld (hl),c
	inc hl
	ld (hl),2			; Size (2 bytes for integer).
	inc hl
	ld (hl),0
	inc hl
	ld (hl),0			; Initialize value to zero.
	inc hl
	ld (hl),0
	inc hl
	ld (hl),0			; Nul out next variable name.
	dec hl				; Go back to value.
	dec hl
done:
	ld bc,hl			; Found it, return address in BC.
	pop de
	pop hl
	ret
#endlocal
	
; Parse the decimal literal at DE (which must be pointing at a digit) and
; return it in BC, advancing DE.
read_numeric_literal:
#local
	ld bc,0
loop:
	ld a,(de)
	call is_digit
	ret c				; We're done if it's not a digit.
	push hl
	ld hl,bc			; BC *= 10
	add hl,hl
	add hl,hl
	add hl,bc
	add hl,hl
	ld bc,hl
	pop hl
	sub a,'0'
	add a,c				; BC += A
	ld c,a
	ld a,0
	adc a,b
	ld b,a
	inc de
	jp loop
#endlocal

; Clear the line that the cursor is on. Does not move the cursor.
clear_current_line:
#local
	push de
	push hl
	push bc

	ld de,(cursor)			; Memory location of cursor.
	ld a,e				; Find start of line.
	and a,~(SCREEN_WIDTH-1)
	ld e,a
	ld hl,de			; Source of ldir.
	inc de				; Destination of ldir.
	ld bc,SCREEN_WIDTH-1		; Number of bytes to copy.
	ld (hl),CLEAR_CHAR		; Fill byte.
	ldir

	pop bc
	pop hl
	pop de
	ret
#endlocal

; Write the nul-terminated string at HL
; to the cursor position. Leaves HL
; one past the nul.
write_text:
#local
	push de
	ld de,(cursor)			; Where we're writing to.

loop:
	ld a,(hl)
	inc hl
	or a
	jp z,end_loop

	cp a,NL
	jp z,newline

	cp a,TAB
	jp z,expand_tab

	ld (de),a
	inc de
check_end_of_screen:
	ld a,d				; Check end of screen.
	cp a,0x40
	jp nz,loop			; Not at end of screen, loop.
	call scroll_up
	ld de,SCREEN_END-SCREEN_WIDTH
	jp loop

expand_tab:
	ld a,' '
	ld (de),a
	inc de
	ld a,e				; Check tab boundary.
	and a,0x07
	jr nz,expand_tab		; Expand more of this tab.
	jr check_end_of_screen
	
newline:
	; See if we're on the last line and should scroll.
	ld a,d
	cp a,0x3F			; Last (256-byte) block of screen.
	jp nz,actual_newline
	ld a,e
	cp a,0xC0			; Fourth line of last block.
	jp c,actual_newline
	; We're on the last line. Scroll up.
	call scroll_up
	jp go_to_start_of_line

actual_newline:
	; Add SCREEN_WIDTH to DE.
	ld a,e
	add a,SCREEN_WIDTH
	ld e,a
	ld a,d
	adc 0
	ld d,a
go_to_start_of_line:
	ld a,e
	and a,~(SCREEN_WIDTH-1)
	ld e,a
	jp loop	

end_loop:
	ld (cursor),de
	pop de
	ret
#endlocal

; Write character in A to the screen.
write_char:
#local
	push hl
	ld hl,write_char_buffer
	ld (hl),a
	call write_text
	pop hl
	ret
#endlocal

; Write in hex the word in HL, just four upper-case characters.
write_hex_word:
#local
	ld a,h
	call write_hex_byte
	ld a,l
	call write_hex_byte
	ret
#endlocal

; Write in hex the byte in A, just two upper-case characters.
write_hex_byte:
#local
	push af
	rrca
	rrca
	rrca
	rrca
	call write_hex_nibble
	pop af
	call write_hex_nibble
	ret
#endlocal

; Write in hex the nibble in the low four bits of A, just one upper-case character.
write_hex_nibble:
#local
	and a,0x0F
	add a,'0'
	cp a,'0'+10
	jr c,less_than_ten
	add a,'A'-'0'-10
less_than_ten:
	call write_char
	ret
#endlocal

; Write in decimal the unsigned word in HL.
write_unsigned_decimal_word:
#local
	push iy
	push hl
	push bc
	push de
	ld b,0				; Whether we've printed anything yet.
	ld iy, pow10			; Tables for powers of ten.
digit_loop:
	ld a,'0'			; Digit to print.
	ld d,(iy+1)			; Load power of ten.
	ld e,(iy+0)
	or a,a				; Clear carry.
count_loop:
	sbc hl,de			; Subtract the power of ten.
	jr c,went_negative		; Ooops went too far.
	inc a				; It fit, increase the count.
	jr count_loop
went_negative:
	add hl,de			; Undo last subtraction, went too far.
	; Here we omit leading zeros:
	cp a,'0'			; Write any non-zero digit.
	jr nz,write_the_digit
	ld c,a				; Save A.
	ld a,b				; See if we've written any digit yet.
	or a,a
	ld a,c				; Restore A.
	jr nz,write_the_digit
	ld a,e				; See if we're on the last digit.
	cp a,1
	ld a,c				; Restore A.
	jr nz,skip_the_digit
write_the_digit:
	call write_char
	ld b,1				; Record that we've written any digit.
skip_the_digit:
	inc iy				; Next power of ten.
	inc iy
	ld a,e
	cp a,1				; See if that was the last one.
	jp nz,digit_loop
	pop de
	pop bc
	pop hl
	pop iy
	ret
#endlocal

; Write in decimal the signed word in HL. Destroys HL.
; TODO perhaps accept DE since that's what will be on the
; stack after an expression.
write_signed_decimal_word:
#local
	bit 7,h
	jp z,write_unsigned_decimal_word
	xor a,a				; Negate HL: First clear A.
	sub a,l
	ld l,a				; L = -L, carry iff L != 0.
	sbc a,a				; A = orig L == 0 ? 0 : -1.
	sub a,h
	ld h,a				; H = -H with borrow from L.
	ld a,'-'
	call write_char
	jp write_unsigned_decimal_word
#endlocal

; Scroll the screen up one line and write a blank line at the bottom.
scroll_up:
#local
	push hl
	push bc
	push de
	; Scroll screen up.
	ld hl,SCREEN_BEGIN+SCREEN_WIDTH
	ld de,SCREEN_BEGIN
	ld bc,SCREEN_SIZE-SCREEN_WIDTH
	ldir
	; Blank out bottom line.
	ld hl,SCREEN_END-SCREEN_WIDTH
	ld de,SCREEN_END-SCREEN_WIDTH+1
	ld bc,SCREEN_WIDTH-1
	ld (hl),CLEAR_CHAR
	ldir
	pop de
	pop bc
	pop hl
	ret
#endlocal

; Pause until a key is pressed. Shows a ":" prompt. Upon return Z is set
; if the user wants to stop the process, reset otherwise.
pause:
#local
	ld a,':'
	call write_char
	call enable_cursor
loop:
	call poll_keyboard
	or a,a
	jr z,loop
	push af				; Pressed character.
	call disable_cursor
	call backspace			; Clear the colon.
	pop af
	cp a,BREAK			; See if user wants to stop.
	ret z
	cp a,'q'
	ret
#endlocal

; Backspaces over the last character. Does not check that we're not at the
; beginning of the screen.
backspace:
	push hl
	ld hl,(cursor)
	dec hl
	ld a,' '
	ld (hl),a
	ld (cursor),hl
	pop hl
	ret

; Read a line of text from the keyboard and put
; it in the B-length buffer pointed to by HL.
; The line will be nul-terminated. At most B-1
; characters will be read from the keyboard, leaving
; one space for the nul.
read_text:
#local
	push bc
	push de
	push hl				; Push HL last.

	; Number of chars written so far. Must not exceed b-1.
	ld c,0

loop:
	call enable_cursor
	call poll_keyboard
	or a
	jp z,loop
	call disable_cursor

	cp a,NL
	jp z,done

	cp a,BREAK
	jp z,handle_break

	cp a,BS
	jp nz,regular_char

	; Backspace.
	ld a,c				; Character count.
	or a
	jp z,loop 			; Empty string, nothing to backspace over.

	dec hl				; Back up and erase character.
	dec c
	call backspace
	jp loop

regular_char:
	; See if we're run out of space.
	push de				; We need D for temporary.
	ld d,a				; Save A.
	ld a,c				; Compare C + 1 to B.
	inc a
	cp a,b
	ld a,d				; Restore A.
	pop de
	jp z,loop			; They're equal, we're out of space.

	; Write the character.
	m_add a
	inc c
	call write_char
	jp loop

handle_break:
	; Blank out buffer.
	pop hl
	push hl
	ld a,NL

done:
	; Write newline.
	call write_char

	; Write terminating nul.
	ld (hl),0

	pop hl
	pop de
	pop bc
	ret
#endlocal

; Returns in A the ASCII value of the key currently
; being pressed, or 0 if no key is pressed.
; If multiple keys are being pressed, the one most
; recently pressed is returned.
poll_keyboard:
#local
	push hl
	push bc
	push de

	; We need to keep track of which keys are currently being held down, so
	; that we know when a new key is pressed. We keep track of this in the
	; keyboard_buffer array, which parallels the keyboard matrix.
	ld bc,KEYBOARD_BEGIN+0x01	; Pointer to the keyboard matrix.
	ld hl,keyboard_buffer		; Pointer into the keyboard buffer.
	ld d,0				; The row we're on.
byte_loop:
	ld a,(bc)			; Load byte from keyboard matrix.
	ld e,a				; Save it.
	xor a,(hl)			; See what's changed since last time.
	ld (hl),e			; Save new value.
	and a,e				; See what's pressed since last time.
	jr nz,found_key			; If anything has been pressed, handle it.
	inc d				; Next row.
	inc hl
	rlc c
	jp p,byte_loop			; If bit 8 isn't set, then there's more to do.
	xor a,a				; Done checking all rows, no key was pressed.
	jp done

found_key:
	; Here we might want a debounce check.
	; Skipping that now since we're in the
	; emulator.

	; We now need to find the character index.
	; Multiply d by 8 (8 bits per byte).
	sla d
	sla d
	sla d
	; And right-shift the bit until it falls off.
bit_loop:
	rra
	jr c,end_bit_loop
	inc d
	jr bit_loop

end_bit_loop:
	; See if shift key is pressed.
	ld hl,keyboard_matrix_unshifted
	ld a,(KEYBOARD_BEGIN+0x80)
	or a,a
	ld a,d
	jp z,shift_not_pressed
	add a,56
	
shift_not_pressed:
	; Look up key in HL array by A index.
	add a,l         ; a = a+l
	ld l,a          ; l = a+l
	adc a,h         ; a = a+l+h+carry
	sub l           ; a = h+carry
	ld h,a          ; h = h+carry
	ld a,(hl)

done:
	pop de
	pop bc
	pop hl
	ret
#endlocal

; Enable the cursor.
enable_cursor:
#local
	push hl
	push af
	di
	; See if the cursor is already enabled.
	ld hl,cursor_counter
	ld a,(hl)
	cp a,CURSOR_DISABLED
	jp nz,done
	; Reset the counter.
	ld (hl),0
	; Immediately show the cursor.
	ld hl,(cursor)
	ld (hl),CURSOR_CHAR
done:
	ei
	pop af
	pop hl
	ret
#endlocal

; Disable the cursor.
disable_cursor:
#local
	push hl
	push af
	di
	; See if the cursor is already disabled.
	ld hl,cursor_counter
	ld a,(hl)
	cp a,CURSOR_DISABLED
	jp z,done
	; Disable the cursor blink.
	ld (hl),CURSOR_DISABLED
	; Immediately hide the cursor.
	ld hl,(cursor)
	ld (hl),CLEAR_CHAR
done:
	ei
	pop af
	pop hl
	ret
#endlocal

; Blink the cursor if it's enabled. Call this only
; with interrupts already disabled. Does not
; re-enable them.
blink_cursor:
#local
	push hl
	push af
	; See if the cursor is enabled.
	ld hl,cursor_counter
	ld a,(hl)
	cp a,CURSOR_DISABLED
	jp z,done
	; Increment counter.
	inc a
	cp a,CURSOR_HALF_PERIOD
	jp nz,skip
	; We've reached the half period, turn it off.
	ld hl,(cursor)
	ld (hl),CLEAR_CHAR
	jp done
skip:
	cp a,CURSOR_HALF_PERIOD*2
	jp nz,done
	; We've reached the full period, turn it on.
	ld a,0
	ld hl,(cursor)
	ld (hl),CURSOR_CHAR
done:
	ld (cursor_counter),a
	pop af
	pop hl
	ret	
#endlocal

handle_maskable_interrupt:
#local
	push af
	call blink_cursor
	if __MODEL__ == __MODEL_1__
	ld a,(0x37E0)			; Reset timer latch.
	else
	in a,(0xEC)			; Reset timer latch.
	endif
	ld a,(running)			; See if we're running a binary.
	or a,a
	jr z,skip_break_check
	call poll_keyboard		; Check if BREAK is pressed.
	cp a,BREAK
	jp z,break_pressed		; Stop program.
skip_break_check:
	pop af
	ret
#endlocal

; Generate a random 16-bit number, returning it in DE.
rnd:
#local
	; 16-bit xorshift pseudorandom number generator by John Metcalf.
	; de ^= de << 7
	; de ^= de >> 9
	; de ^= de << 8
	; From https://wikiti.brandonw.net/index.php?title=Z80_Routines:Math:Random
	ld de,(rnd_seed)

	ld a,d
	rra
	ld a,e
	rra
	xor d
	ld d,a
	ld a,e
	rra
	ld a,d
	rra
	xor e
	ld e,a
	xor d
	ld d,a

	ld (rnd_seed),de
	ret
#endlocal

; Set or reset the pixel at X location B (0-127) and Y location C (0-47).
; Use A=0 for reset, A!=0 for set. Destroys BC.
set_pixel:
#local
	push de
	push af				; Set or reset in A.

	ld a,b				; Make sure X is within bounds.
	cp a,128
	jp nc,runtime_error
	ld a,c				; Make sure Y is within bounds.
	cp a,48
	jp nc,runtime_error

	; First, we have to compute D=Y/3 and C=Y%3. The obvious way is
	; repeated subtraction of 3, but that's 9.6 times slower at the
	; bottom of the screen than at the top (385 cycles vs 40), which is
	; the same mistake the original ROM makes. Use a table instead, so
	; that every SET costs the same 91 cycles wherever it lands.
	push hl
	ld hl,divmod3_table
	ld d,0
	ld e,c				; Y (0 to 47).
	add hl,de
	ld a,(hl)			; Packed as (Y/3)*4 + Y%3.
	pop hl
	ld d,a
	and a,3
	ld c,a				; C = Y%3
	srl d
	srl d				; D = Y/3

	; Next we want to compute the index location on the screen
	; and put that in DE. The computation is (Y/3)*64 + X/2.
	; We've already computed Y/3. The approach here is to start
	; with Y/3 in the high byte of DE and X*2 in the low byte.
	; This is equal to (Y/3)*256 + X*2, which is four times too high.
	; Do two 16-bit right shifts to get the correct value, and leave
	; the carry to hold the original least significant bit of X.
	ld e,b				; Original X value.
	sla e				; DE = (Y/3)*256 + X*2
	srl d				; DE >>= 1
	rr e				; DE = (Y/3)*128 + X
	srl d				; DE >>= 1
	rr e				; DE = (Y/3)*64 + X/2

	; DE now has the index into the screen location, and
	; carry has the least significant bit of the X location.
	; We now calculate the bit number (0-5) for the pixel within
	; the byte, and raise 2 to that power to get the bit pattern.
	ld a,c				; Y%3
	adc a,a				; Y%3 + X%2
	inc a				; djnz loops can't have zero iterations.
	ld b,a				; Load djnz counter.
	xor a,a				; Start with zero.
	scf				; And load the carry from the right.
power2:
	adc a,a				; First iteration becomes 1, then doubles.
	djnz power2

	; Now A is one of 1, 2, 4, 8, 16, or 32.
	ld c,a				; Stash it in C.

	; Fix up the address so it points to memory.
	ld a,d				; High byte of index.
	or a,hi(SCREEN_BEGIN)		; Position it on the screen.
	ld d,a

	; See what's there already.
	ld a,(de)
	or a,a
	; Copy the bug in the original ROM that doesn't check >= 192.
	jp m,byte_okay
	ld a,0x80
byte_okay:
	ld b,a				; Save current byte.
	pop af				; Whether set or reset.
	or a,a
	ld a,c				; Bit to set.
	jp z,resetting
	or a,b				; OR with original byte.
	jp done
resetting:
	cpl				; Invert bit to get mask.
	and a,b				; AND with original byte.
done:
	ld (de),a			; And write it back to memory.
	pop de
	ret
#endlocal

; Y (0 to 47) to (Y/3)*4 + Y%3, so that set_pixel can divide by 3
; in constant time. See the comment in set_pixel.
divmod3_table:
	db 0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14
	db 16, 17, 18, 20, 21, 22, 24, 25, 26, 28, 29, 30
	db 32, 33, 34, 36, 37, 38, 40, 41, 42, 44, 45, 46
	db 48, 49, 50, 52, 53, 54, 56, 57, 58, 60, 61, 62

; Divides BC by DE, putting quotient in AC and remainder in HL.
;
; This is a normal long division algorithm, where for each bit we
; see if the divisor can be subtracted, and if it can, we do so
; and record a 1 in the quotient. Whatever's left is the remainder.
;
; Algorithm:
; HL = 0                Remainder.
; AC = BC               Divisor.
; For 16 iterations:
;     HL <- AC <- 1     Shift 1 in because it's easy here.
;     If HL >= DE:
;         HL -= DE
;         AC -= 1	Remove the 1 we shifted in earlier.
bc_div_de:
#local
	ld hl,0				; Clear remainder.
	ld a,b				; Put dividend in AC.
	ld b,16				; Number of iterations (16 bits to process).
loop:
	sll c				; Carry << AC << 1 (might fix 1 below).
	rla
	adc hl,hl			; Stream dividend into HL.
	sbc hl,de			; Subtract divisor, there's never a borrow.
	jr nc,continue			; See if we went below zero.
	add hl,de			; We did, put it back.
	dec c				; And remove the +1 we added at the top.
continue:
	djnz loop
	ret
#endlocal

; Signed BC = BC / DE
bc_div_de_signed:
#local
	ld a,b				; See if result should be negative.
	xor a,d
	push af				; Put M/P flag on stack.
	xor a,d				; Just check BC now.
	jp p,bc_positive
	m_neg_16 b, c			; Negate BC.
bc_positive:
	bit 7,d				; Just check DE now.
	jr z,de_positive
	m_neg_16 d, e			; Negate DE.
de_positive:
	call bc_div_de			; Result in AC.
	ld b,a				; Result in BC.
	pop af				; See if we need to negate it.
	ret p
	m_neg_16 b, c			; Negate BC.
	ret
#endlocal

; 16-bit signed or unsigned multiply. HL = BC*DE
bc_mul_de:
#local
	ld hl,0				; Clear result.
	ld a,b				; AC = BC.
	ld b,16				; 16 iterations of the loop.
loop:
	add hl,hl			; HL <<= 1.
	sla c				; AC <<= 1.
	rla				; Shift out MSB of AC.
	jr nc,skip			; If MSB was 1...
	add hl,de			; HL += DE.
skip:
	djnz loop
	ret
#endlocal

boot_message:
	db "TRS-80 Basic Compiler", NL
	db "(c) '26 Lawrence Kesteloot", NL, 0
ready_prompt:
	db "Ready", NL, 0
line_prompt:
	db ">", 0
syntax_error_msg_part1:
	db "Syntax error at '", 0
syntax_error_msg_part2:
	db "'", 0
line_number_error_msg_part1:
	db "Line ", 0
line_number_error_msg_part2:
	db " not found", 0
array_already_defined_msg:
	db "Array already defined", 0
runtime_error_msg:
	db "Runtime error", NL, 0
else_without_if_msg:
	db "ELSE without IF", 0
internal_error_msg: ; TODO remove if we need to save space.
	db "Internal compiler error", 0
at_line_msg:
	db " at line ", 0
break_msg:
	db "Break", NL, 0
size_of_binary_msg:
	db "Size of binary: ", 0
keyboard_matrix_unshifted:
	db "@abcdefghijklmnopqrstuvwxyz     0123456789:;,-./", NL, 0, BREAK, 0, 0, 8, 9, 32
keyboard_matrix_shifted:
	db "`ABCDEFGHIJKLMNOPQRSTUVWXYZ     _!", 34, "#$%&'()*+<=>?", NL, 0, BREAK, 0, 0, 8, 9, 32
tokens:
	; This list was generated by make_token_list.py.
	db 'E'|0x80,"ND" ; END (0x80)
	db 'F'|0x80,"OR" ; FOR (0x81)
	db 'R'|0x80,"ESET" ; RESET (0x82)
	db 'S'|0x80,"ET" ; SET (0x83)
	db 'C'|0x80,"LS" ; CLS (0x84)
	db 'C'|0x80,"MD" ; CMD (0x85)
	db 'R'|0x80,"ANDOM" ; RANDOM (0x86)
	db 'N'|0x80,"EXT" ; NEXT (0x87)
	db 'D'|0x80,"ATA" ; DATA (0x88)
	db 'I'|0x80,"NPUT" ; INPUT (0x89)
	db 'D'|0x80,"IM" ; DIM (0x8A)
	db 'R'|0x80,"EAD" ; READ (0x8B)
	db 'L'|0x80,"ET" ; LET (0x8C)
	db 'G'|0x80,"OTO" ; GOTO (0x8D)
	db 'R'|0x80,"UN" ; RUN (0x8E)
	db 'I'|0x80,"F" ; IF (0x8F)
	db 'R'|0x80,"ESTORE" ; RESTORE (0x90)
	db 'G'|0x80,"OSUB" ; GOSUB (0x91)
	db 'R'|0x80,"ETURN" ; RETURN (0x92)
	db 'R'|0x80,"EM" ; REM (0x93)
	db 'S'|0x80,"TOP" ; STOP (0x94)
	db 'E'|0x80,"LSE" ; ELSE (0x95)
	db 'T'|0x80,"RON" ; TRON (0x96)
	db 'T'|0x80,"ROFF" ; TROFF (0x97)
	db 'D'|0x80,"EFSTR" ; DEFSTR (0x98)
	db 'D'|0x80,"EFINT" ; DEFINT (0x99)
	db 'D'|0x80,"EFSNG" ; DEFSNG (0x9A)
	db 'D'|0x80,"EFDBL" ; DEFDBL (0x9B)
	db 'L'|0x80,"INE" ; LINE (0x9C)
	db 'E'|0x80,"DIT" ; EDIT (0x9D)
	db 'E'|0x80,"RROR" ; ERROR (0x9E)
	db 'R'|0x80,"ESUME" ; RESUME (0x9F)
	db 'O'|0x80,"UT" ; OUT (0xA0)
	db 'O'|0x80,"N" ; ON (0xA1)
	db 'O'|0x80,"PEN" ; OPEN (0xA2)
	db 'F'|0x80,"IELD" ; FIELD (0xA3)
	db 'G'|0x80,"ET" ; GET (0xA4)
	db 'P'|0x80,"UT" ; PUT (0xA5)
	db 'C'|0x80,"LOSE" ; CLOSE (0xA6)
	db 'L'|0x80,"OAD" ; LOAD (0xA7)
	db 'M'|0x80,"ERGE" ; MERGE (0xA8)
	db 'N'|0x80,"AME" ; NAME (0xA9)
	db 'K'|0x80,"ILL" ; KILL (0xAA)
	db 'L'|0x80,"SET" ; LSET (0xAB)
	db 'R'|0x80,"SET" ; RSET (0xAC)
	db 'S'|0x80,"AVE" ; SAVE (0xAD)
	db 'S'|0x80,"YSTEM" ; SYSTEM (0xAE)
	db 'L'|0x80,"PRINT" ; LPRINT (0xAF)
	db 'D'|0x80,"EF" ; DEF (0xB0)
	db 'P'|0x80,"OKE" ; POKE (0xB1)
	db 'P'|0x80,"RINT" ; PRINT (0xB2)
	db 'C'|0x80,"ONT" ; CONT (0xB3)
	db 'L'|0x80,"IST" ; LIST (0xB4)
	db 'L'|0x80,"LIST" ; LLIST (0xB5)
	db 'D'|0x80,"ELETE" ; DELETE (0xB6)
	db 'A'|0x80,"UTO" ; AUTO (0xB7)
	db 'C'|0x80,"LEAR" ; CLEAR (0xB8)
	db 'C'|0x80,"LOAD" ; CLOAD (0xB9)
	db 'C'|0x80,"SAVE" ; CSAVE (0xBA)
	db 'N'|0x80,"EW" ; NEW (0xBB)
	db 'T'|0x80,"AB(" ; TAB( (0xBC)
	db 'T'|0x80,"O" ; TO (0xBD)
	db 'F'|0x80,"N" ; FN (0xBE)
	db 'U'|0x80,"SING" ; USING (0xBF)
	db 'V'|0x80,"ARPTR" ; VARPTR (0xC0)
	db 'U'|0x80,"SR" ; USR (0xC1)
	db 'E'|0x80,"RL" ; ERL (0xC2)
	db 'E'|0x80,"RR" ; ERR (0xC3)
	db 'S'|0x80,"TRING$" ; STRING$ (0xC4)
	db 'I'|0x80,"NSTR" ; INSTR (0xC5)
	db 'P'|0x80,"OINT" ; POINT (0xC6)
	db 'T'|0x80,"IME$" ; TIME$ (0xC7)
	db 'M'|0x80,"EM" ; MEM (0xC8)
	db 'I'|0x80,"NKEY$" ; INKEY$ (0xC9)
	db 'T'|0x80,"HEN" ; THEN (0xCA)
	db 'N'|0x80,"OT" ; NOT (0xCB)
	db 'S'|0x80,"TEP" ; STEP (0xCC)
	db '+'|0x80,"" ; + (0xCD)
	db '-'|0x80,"" ; - (0xCE)
	db '*'|0x80,"" ; * (0xCF)
	db '/'|0x80,"" ; / (0xD0)
	db '['|0x80,"" ; [ (0xD1)
	db 'A'|0x80,"ND" ; AND (0xD2)
	db 'O'|0x80,"R" ; OR (0xD3)
	db '>'|0x80,"" ; > (0xD4)
	db '='|0x80,"" ; = (0xD5)
	db '<'|0x80,"" ; < (0xD6)
	db 'S'|0x80,"GN" ; SGN (0xD7)
	db 'I'|0x80,"NT" ; INT (0xD8)
	db 'A'|0x80,"BS" ; ABS (0xD9)
	db 'F'|0x80,"RE" ; FRE (0xDA)
	db 'I'|0x80,"NP" ; INP (0xDB)
	db 'P'|0x80,"OS" ; POS (0xDC)
	db 'S'|0x80,"QR" ; SQR (0xDD)
	db 'R'|0x80,"ND" ; RND (0xDE)
	db 'L'|0x80,"OG" ; LOG (0xDF)
	db 'E'|0x80,"XP" ; EXP (0xE0)
	db 'C'|0x80,"OS" ; COS (0xE1)
	db 'S'|0x80,"IN" ; SIN (0xE2)
	db 'T'|0x80,"AN" ; TAN (0xE3)
	db 'A'|0x80,"TN" ; ATN (0xE4)
	db 'P'|0x80,"EEK" ; PEEK (0xE5)
	db 'C'|0x80,"VI" ; CVI (0xE6)
	db 'C'|0x80,"VS" ; CVS (0xE7)
	db 'C'|0x80,"VD" ; CVD (0xE8)
	db 'E'|0x80,"OF" ; EOF (0xE9)
	db 'L'|0x80,"OC" ; LOC (0xEA)
	db 'L'|0x80,"OF" ; LOF (0xEB)
	db 'M'|0x80,"KI$" ; MKI$ (0xEC)
	db 'M'|0x80,"KS$" ; MKS$ (0xED)
	db 'M'|0x80,"KD$" ; MKD$ (0xEE)
	db 'C'|0x80,"INT" ; CINT (0xEF)
	db 'C'|0x80,"SNG" ; CSNG (0xF0)
	db 'C'|0x80,"DBL" ; CDBL (0xF1)
	db 'F'|0x80,"IX" ; FIX (0xF2)
	db 'L'|0x80,"EN" ; LEN (0xF3)
	db 'S'|0x80,"TR$" ; STR$ (0xF4)
	db 'V'|0x80,"AL" ; VAL (0xF5)
	db 'A'|0x80,"SC" ; ASC (0xF6)
	db 'C'|0x80,"HR$" ; CHR$ (0xF7)
	db 'L'|0x80,"EFT$" ; LEFT$ (0xF8)
	db 'R'|0x80,"IGHT$" ; RIGHT$ (0xF9)
	db 'M'|0x80,"ID$" ; MID$ (0xFA)
	db 0x80 ; End of token list.

; Powers of 10 for write_decimal_word.
pow10:  dw 10000, 1000, 100, 10, 1
	
;--- Data in RAM.
	.org 0x4000
bss_start:

; Cursor blink counter. Equal to CURSOR_DISABLED if the cursor is disabled.
cursor_counter: ds 1

; Memory address of cursor on the screen.
cursor: ds 2

; Buffer for input of a line of text.
input_buffer: 
	ds INPUT_BUFFER_SIZE

; Short buffer for write_char.
write_char_buffer:
	ds 2

; Keyboard buffer to remember what's pressed.
keyboard_buffer:
	ds 7

; Non-zero if we should print debugging output.
debug_output:
	ds 1

; Whether TRON has been enabled.
tron_flag:
	ds 1

; Location of the stack just before we show the ready prompt,
; to unwind it all on error or end of program.
ready_prompt_sp:
	ds 2

; The number of the line being compiled (for error messages), or 0xFFFF if
; compiling the command line.
compile_line_number:
	ds 2

; Seed for the random number generator. Must not be zero.
rnd_seed:
	ds 2

; Whether to expect a unary operator next (0 or 1).
expect_unary:
	ds 1

; Linked list of pointers from IF statements to ELSE statements. The head is
; for the most recent (nested) IF statement's jump pointer.
else_ptr:
	ds 2

; Linked list of pointers from ELSE to the end of the line. This list is
; extended with each ELSE and filled in with pointers to EOL when it's reached.
eol_ptr:
	ds 2

; Pointer just past the end of the very last (null) line of the program.
program_end:
	ds 2

; Variables. Each variable is:
;     The name of the variable (one char, then a second optional char or nul).
;     Size in bytes, as a word (only what's left, e.g., 2 for an int).
;     The data (two bytes for int, count*2 for array).
; If the first byte of the name is zero, this and all following entries are unused.
variables:
	ds MAX_VAR_STORAGE

; FOR loops. At compile time, each nested loop has the address of the variable
; and the address of the top of the loop. At runtime, each nested loop has the
; end value and the step.
fors:
	ds MAX_FORS*4

; Pointer to the current entry in the "fors" array.
for_pointer:
	ds 2
	
; Whether running a binary right now (0 or 1).
running:
	ds 1

; Where the program is compiled to.
binary:
	ds BINARY_SIZE

; Mark where our variables end.
bss_end:

program:
	ds PROGRAM_SIZE

;--- Sample programs.
sample_program_list:
	dw sample_program_1
	dw sample_program_2
	dw sample_program_3
	dw sample_program_4
	dw sample_program_5
	dw sample_program_6
	dw 0

; Random pixels on the screen.
sample_program_1:
#insert
10 CLS
20 SET(RND(128) - 1, RND(48) - 1)
30 GOTO 20
#endinsert
	db 0

; Fill screen with characters (IF/GOTO).
sample_program_2:
#insert
10 I=15360
20 POKE I,191
30 I=I+1
40 IF I<16384 THEN GOTO 20
#endinsert
	db 0

; Fill screen with characters (FOR loop).
sample_program_3:
#insert
10 FOR I=15360 TO 16383
20 POKE I,191
30 NEXT I
#endinsert
	db 0

; Fill screen with pixels (nested FOR loops).
sample_program_4:
#insert
10 FOR Y=0 TO 47
20   FOR X=0 TO 127
30     SET(X,Y)
40   NEXT X
50 NEXT Y
#endinsert
	db 0

; Mandelbrot set.
sample_program_5:
#insert
5 CLS
10 C1 = 64
11 CA = 8
12 CB = 8
13 AB = CA*CB
20 C4 = 4*C1
30 XR = 128
40 YR = 48
50 MC = 14
60 RN = -2*C1
70 RX = 2*C1
80 IN = -3*C1/2
90 IX = 3*C1/2
100 RD = (RX - RN)/(XR - 1)
110 ID = (IX - IN)/(YR - 1)
120 I = IN
130 FOR Y = 0 TO YR - 1
140     R = RN
150     FOR X = 0 TO XR - 1
160         ZR = 0
170         ZI = 0
180         CT = 0
190         R2 = 0
200         I2 = 0
220             TR = R2 - I2 + R
230             TI = ZR*2*ZI/AB + I
240             ZR = TR
250             ZI = TI
260             R2 = ZR*ZR/AB
270             I2 = ZI*ZI/AB
280             CT = CT + 1
290         IF CT < MC AND R2 + I2 < C4 THEN GOTO 220
300         IF CT AND 1 THEN SET(X,Y)
310         R = R + RD
320     NEXT X
340     I = I + ID
350 NEXT Y
360 GOTO 360
#endinsert
	db 0

;--- Game.
sample_program_6:
#insert
10 ' ---- Initialize ----
20 CLS
30 SX = 30			' X position of ship in chars.
40 DIM BX(50)			' X position of bullets in pixels (0..BN-1).
50 DIM BY(50)			' Y position of bullets in pixels (0..BN-1).
60 BN = 0			' Number of bullets.
70 T = 0			' Time.
80 DIM AX(5)			' X position of alien in chars (0..AN-1).
90 DIM AY(5)			' Y position of alien in rows (0..AN-1).
95 DIM AS(5)			' Alien state: 0 = alive, else explosion countdown.
96 DIM AR(5)			' Top pixel row of alien, recomputed each frame.
97 DIM AC(5)			' Left pixel column of alien, recomputed each frame.
98 DIM AM(5)			' Screen address of alien's row, 15360 + AY*64.
100 AN = 0			' Number of aliens.
500 AN = 1
510 AX(0) = 29
520 AY(0) = 0
525 AM(0) = 15360
530 AS(0) = 0
1000 ' ---- Draw ship ----
1005 M = 16320 + SX
1010 POKE M,128
1020 POKE M+1,184
1030 POKE M-63,128
1040 POKE M+2,191
1050 POKE M-62,160
1060 POKE M+3,189
1070 POKE M-61,128
1080 POKE M+4,144
1090 POKE M+5,128
1200 ' ---- Draw aliens and explosions ----
1202 YB = -3			' Top pixel row of the lowest alien, -3 if none.
1205 IF AN = 0 THEN GOTO 1400
1210 FOR I = 0 TO AN - 1
1220 M = AM(I) + AX(I)
1222 AR(I) = AY(I) + AY(I) + AY(I)	' Top pixel row, for collisions.
1224 AC(I) = AX(I) + AX(I)		' Left pixel column, for collisions.
1226 IF AR(I) > YB THEN YB = AR(I)
1228 IF AS(I) <> 0 THEN GOTO 1320
1230 POKE M,128
1240 POKE M+1,141'156
1250 POKE M+2,183
1260 POKE M+3,191
1270 POKE M+4,187
1280 POKE M+5,142'172
1290 POKE M+6,128
1300 GOTO 1390
1320 ' Exploding: bright core, then debris. AS counts down in the alien loop.
1325 IF AS(I) < 4 THEN GOTO 1360
1330 POKE M,128
1332 POKE M+1,140
1334 POKE M+2,191
1336 POKE M+3,191
1338 POKE M+4,191
1340 POKE M+5,140
1342 POKE M+6,128
1350 GOTO 1390
1360 POKE M,140
1362 POKE M+1,131
1364 POKE M+2,176
1366 POKE M+3,128
1368 POKE M+4,176
1370 POKE M+5,131
1372 POKE M+6,140
1390 NEXT I
1400 ' Done drawing aliens.
2000 ' ---- Draw and move bullets ----
2003 I = BN - 1
2005 IF I < 0 THEN GOTO 2300    ' TODO replace with backward FOR
2010 X = BX(I)
2020 Y = BY(I)
2030 RESET(X,Y)
2050 Y = Y - 2			' Two pixels a frame: half as many alive at once.
2060 IF Y < 0 THEN GOTO 2200
2061 IF Y > YB + 2 THEN GOTO 2070	' Below every alien, can't hit anything.
2062 GOSUB 7000			' Sets H if this bullet hit an alien.
2064 IF H <> 0 THEN GOTO 2200	' Hit: retire the bullet, don't redraw it.
2070 SET(X,Y)
2080 BY(I) = Y
2090 GOTO 2230
2200 BX(I) = BX(BN - 1)
2210 BY(I) = BY(BN - 1)
2220 BN = BN - 1
2230 I = I - 1
2240 GOTO 2005
2300 ' ---- Move aliens and age explosions ----
2302 I = AN - 1
2305 IF I < 0 THEN GOTO 2500
2310 IF AS(I) = 0 THEN GOTO 2350
2312 ' Exploding: count down, then erase and remove.
2315 AS(I) = AS(I) - 1
2320 IF AS(I) <> 0 THEN GOTO 2480
2325 M = AM(I) + AX(I)
2330 POKE M,128
2331 POKE M+1,128
2332 POKE M+2,128
2333 POKE M+3,128
2334 POKE M+4,128
2335 POKE M+5,128
2336 POKE M+6,128
2340 AX(I) = AX(AN - 1)
2341 AY(I) = AY(AN - 1)
2342 AM(I) = AM(AN - 1)
2343 AS(I) = AS(AN - 1)
2344 AN = AN - 1
2345 GOTO 2480
2350 ' Alive: move sideways, and sometimes down.
2352 IF T < 2 THEN GOTO 2480
2360 M = RND(32) - 1			' Was RND() AND 31; this also runs interpreted.
2362 X = AX(I)
2363 W = X			' Remember where it was drawn, we erase there.
2364 IF M = 0 THEN X = X - 1
2366 IF M = 1 THEN X = X + 1
2368 IF X < 0 THEN X = 0
2370 IF X > 57 THEN X = 57
2372 AX(I) = X
2374 IF (RND(8) - 1) <> 0 THEN GOTO 2480	' 1 in 8 chance of moving down.
2376 M = AM(I) + W		' Erase where it was drawn, not where it drifted to.
2378 POKE M+1,128
2380 POKE M+2,128
2382 POKE M+3,128
2384 POKE M+4,128
2386 POKE M+5,128
2387 IF AY(I) < 14 THEN GOTO 2392
2388 AS(I) = 6			' Reached the bottom. TODO should cost a life.
2390 GOTO 2480
2392 AY(I) = AY(I) + 1
2394 AM(I) = AM(I) + 64		' Moved down one row.
2480 I = I - 1
2490 GOTO 2305
2500 ' Done with aliens.
3000 ' ---- Update time ----
3010 T = T + 1
3020 IF T = 3 THEN T = 0
3030 'POKE 15360+T,peek(15360+T)+1
4000 ' ---- Spawn an alien ----
4010 IF AN > 5 THEN GOTO 4090		' Array is full.
4020 IF (RND(64) - 1) <> 0 THEN GOTO 4090
4030 AX(AN) = RND(56) - 1
4040 AY(AN) = 0
4045 AM(AN) = 15360
4050 AS(AN) = 0
4060 AN = AN + 1
4090 ' Done spawning.
5000 ' ---- Keyboard input ----
5005 K = PEEK(14400)
5010 IF K AND 32 THEN SX = SX - 1:IF SX < 0 THEN SX = 0
5020 IF K AND 64 THEN SX = SX + 1:IF SX > 58 THEN SX = 58
5050 IF (K AND 128) AND T = 0 THEN GOSUB 6000
5990 GOTO 1000
6000 ' ---- Shoot ----
6005 IF BN > 11 THEN RETURN		' Cap bullets. Lower this if it bogs down.
6010 BX(BN) = SX*2 + 5
6020 BY(BN) = 43
6030 BN = BN + 1
6040 RETURN
7000 ' ---- Did the bullet at (X,Y) hit an alien? Sets H. ----
7010 H = 0
7020 IF AN = 0 THEN GOTO 7130
7030 FOR J = 0 TO AN - 1
7040 IF Y < AR(J) THEN GOTO 7120	' Cheapest rejection first.
7050 IF Y > AR(J) + 2 THEN GOTO 7120
7060 IF AS(J) <> 0 THEN GOTO 7120	' Already exploding.
7070 IF X < AC(J) + 2 THEN GOTO 7120	' Body is chars AX+1 through AX+5,
7080 IF X > AC(J) + 11 THEN GOTO 7120	' so pixels 2*AX+2 through 2*AX+11.
7110 AS(J) = 6				' Blow it up. Higher = longer explosion.
7115 H = 1
7120 NEXT J
7130 RETURN
#endinsert
	db 0

	; Screenshot
        .byte 0x80,0xA0 ; Line 0
        .ds 62,0x80
        .byte 0xB8,0xBF,0xBD,0x90,0x80,0x80,0x9C,0xB7 ; Line 1
        .byte 0xBF,0xBB,0xAC,0x80,0x8D,0x80,0x8E
        .ds 49,0x80
	; End screenshot
	
; Scratch space for the disassembler.
disasm_buffer:
	ds 16

;--- Disassembler.
; Below is Matt Boytim's disassembler, for debugging the output of the compiler.
; I've replace rst with call. HL points to the binary on entry and just past the
; instruction on exit. Disassembly goes to a 16-byte buffer pointed to by DE.
; https://github.com/gp48k/z80-dis-tiny/tree/main/src/matt-1/-best-
z80dis:
#local
        xor     a
        ld      iyl,a           ;IYL=isixiy
        call    ld_a_hl
        sub     b               ;b=$40
        jp      c,grp_00
        sub     b
        jr      c,grp_40
        sub     b
        jp      c,grp_80
        jr      grp_c0

rst10:
rrca3
        rrca
        rrca
        rrca
        and     7
        bit     2,a
        ret

rst18:
jrtbl8  ld      b,a
        and     7
jrtbl   ex      (sp),hl
        ld      c,a
        ld      a,b
        jr      jt8z

rst20:
ld_a_hl
        ld      a,(hl)
        inc     hl
        ld      bc,$4080
        ret

osiz    dec     a
        push    bc

rst28:
out_str_ind
        pop     bc
out_str_ind_p1
        or      a
        jr      z,ots0_p1
        push    af
osi0    ld      a,(bc)
        inc     bc
        rlca
        jr      nc,osi0
        inc     a ;cp      ('_'-32+64)*2+1 ; done if list terminator
        jr      z,ots2
        pop     af
        jr      osiz

rst38:
out_str
out_str_arg
        ld      iyh,a           ;IYH=otsarg
ots0    pop     bc
ots0_p1 ld      a,(bc)
        inc     bc
        push    bc
        push    af
        and     $3f
        add     a,32
        ld      (de),a
        inc     de
        sub     a,'3'
        cp      '?'-'3'+1
        call    c,replace
        pop     af
        add     a,a
        jp      p,ots1
        ld      a,' '
        ld      (de),a
        inc     de
ots1    jr      nc,ots0
ots2    pop     bc
ld_de_0 xor     a
        ld      (de),a
        ret

grp_40
        cp      $76-$40-$40
        jr      nz,isld
ishalt
        call    out_str
        defb    'H'-32,'A'-32,'L'-32,'T'-32+128
; move isld down so jr's will reach
;isld
;        call    out_str_arg
;        defb    'L'-32,'D'-32+64,'='-32,','-32,'3'-32+128

grp_c0
        call    jrtbl8
        defb    gc00-$
        defb    gc01-$
        defb    gc02-$
        defb    gc03-$
        defb    gc04-$
        defb    gc05-$
        defb    gc06-$
        defb    gc07r-$

; gc07 is too far for the table's byte offsets, so relay to it.
gc07r   jp      gc07

gc05
        call    rrca3
        rra
        jr      nc,gc05y
gc05x
        call    jrtbl8          ;instead of jrtbl so a is passed
        defb    gc050-$
        defb    gc051-$
        defb    grp_ed-$
        defb    gc053-$

gc053   dec     a               ;FD
gc051   jp      z80dis+1        ;DD

gc050
iscall
        call    out_str
        defb    'C'-32,'A'-32,'L'-32,'L'-32+64,'5'-32+128

;gc052
;        jr      grp_ed          ;ED


; move gc05y down so jr's will reach
;gc05y
;ispush
;        call    out_str_arg
;        defb    'P'-32,'U'-32,'S'-32,'H'-32+64,'8'-32+128

; tucked jrtbl8 tail in here so jr's will reach
jt8z    ld      b,0
        add     hl,bc
        ld      c,(hl)
        add     hl,bc
        ex      (sp),hl
        ret

gc06                            ;c is clr
grp_80                          ;c is set
        push    af              ;save c
        call    isalux
        defb    'A'-32,'D'-32,'D'-32+64,'A'-32,','-32+128
        defb    'A'-32,'D'-32,'C'-32+64,'A'-32,','-32+128
        defb    'S'-32,'U'-32,'B'-32+64+128
        defb    'S'-32,'B'-32,'C'-32+64,'A'-32,','-32+128
        defb    'A'-32,'N'-32,'D'-32+64+128
        defb    'X'-32,'O'-32,'R'-32+64+128
        defb    'O'-32,'R'-32+64+128
        defb    'C'-32,'P'-32+64+128

; tucked gc05y in here so jr's will reach
gc05y
ispush
        call    out_str_arg
        defb    'P'-32,'U'-32,'S'-32,'H'-32+64,'8'-32+128

; tucked isld in here so jr'swill reach
isld
        call    out_str_arg
        defb    'L'-32,'D'-32+64,'='-32,','-32,'3'-32+128

gc00
isretc
        call    out_str_arg
        defb    'R'-32,'E'-32,'T'-32+64,';'-32+128

gc01
        call    rrca3
        rra
        jr      c,gc010
ispop
        call    out_str_arg
        defb    'P'-32,'O'-32,'P'-32+64,'8'-32+128

gc010   call    out_str_ind
        defb    'R'-32,'E'-32,'T'-32+128
        defb    'E'-32,'X'-32,'X'-32+128
        defb    'J'-32,'P'-32+64,'('-32,'6'-32,')'-32+128
        defb    'L'-32,'D'-32+64,'S'-32,'P'-32,','-32,'6'-32+128

gc02
isjpc
        call    out_str_arg
        defb    'J'-32,'P'-32+64,';'-32,','-32,'5'-32+128

gc03
        call    rrca3
        dec     a
        jr      nz,not_cb
grp_cb                          ;CB
        cp      a,iyl           ;IYL=isixiy, a=0
        call    ld_a_hl
        jr      z,grp_cbx
        call    ld_a_hl
        push    hl
        dec     hl
        dec     hl
        call    grp_cbx
        pop     hl
        ret

grp_cbx
        sub     b ;$40
        push    af              ;save a and c
        jr      c,grp_cb00
grp_cbc0
grp_cb80
grp_cb40
        rlca
        rlca
        and     3               ;a=0,1,2 not 3
        call    bit_res_set
        pop     af
        call    out_str_arg
        defb    '<'-32,','-32,'3'-32+128

bit_res_set
        call    out_str_ind
        defb    'B'-32,'I'-32,'T'-32+64+128
        defb    'R'-32,'E'-32,'S'-32+64+128
        defb    'S'-32,'E'-32,'T'-32+64+128

grp_cb00                        ;c is set in af on stack
        call    iscbalux
        defb    'R'-32,'L'-32,'C'-32+64+128
        defb    'R'-32,'R'-32,'C'-32+64+128
        defb    'R'-32,'L'-32+64+128
        defb    'R'-32,'R'-32+64+128
        defb    'S'-32,'L'-32,'A'-32+64+128
        defb    'S'-32,'R'-32,'A'-32+64+128
        defb    128
        defb    'S'-32,'R'-32,'L'-32+64+128

not_cb
        inc     a
        call    out_str_ind
        defb    'J'-32,'P'-32+64,'5'-32+128
        defb    128
        defb    'O'-32,'U'-32,'T'-32+64,'('-32,'4'-32,')'-32,','-32,'A'-32+128
        defb    'I'-32,'N'-32+64,'A'-32,','-32,'('-32,'4'-32,')'-32+128
        defb    'E'-32,'X'-32+64,'('-32,'S'-32,'P'-32,')'-32,','-32,'6'-32+128
        defb    'E'-32,'X'-32+64,'D'-32,'E'-32,','-32,'H'-32,'L'-32+128
        defb    'D'-32,'I'-32+128
        defb    'E'-32,'I'-32+128

gc04
iscallc
        call    out_str_arg
        defb    'C'-32,'A'-32,'L'-32,'L'-32+64,';'-32,','-32,'5'-32+128

;gc06
;isalun
;        jr      grp_80

gc07
isrst
        and     $38
        call    out_str_arg
        defb    'R'-32,'S'-32,'T'-32+64,':'-32+128

grp_ed
        call    ld_a_hl
;        add     $40
        cp      c ;$40+$40=$80
;        jp      c,ld_de_0       ;grp_ed00, grp_edc0
;        cp     $80+$40
        jr      c,grp_ed40
grp_ed80
;        xor     $a0+$40         ;10x..y.. xit if x=0 or y=1
        and     $1f             ;only needed if not only grp_ed80 case!
        ld      c,a
;        and     $24             ;bound to valid range 0-15
;        jp      nz,ld_de_0      ;xit80
;        ld      a,c
        and     $03
        add     a,c
        rrca
        call    out_str_ind
        defb    'L'-32,'D'-32,'I'-32+128     
        defb    'C'-32,'P'-32,'I'-32+128     
        defb    'I'-32,'N'-32,'I'-32+128     
        defb    'O'-32,'U'-32,'T'-32,'I'-32+128     
        defb    'L'-32,'D'-32,'D'-32+128     
        defb    'C'-32,'P'-32,'D'-32+128     
        defb    'I'-32,'N'-32,'D'-32+128     
        defb    'O'-32,'U'-32,'T'-32,'D'-32+128     
        defb    'L'-32,'D'-32,'I'-32,'R'-32+128     
        defb    'C'-32,'P'-32,'I'-32,'R'-32+128     
        defb    'I'-32,'N'-32,'I'-32,'R'-32+128     
        defb    'O'-32,'T'-32,'I'-32,'R'-32+128
        defb    'L'-32,'D'-32,'D'-32,'R'-32+128     
        defb    'C'-32,'P'-32,'D'-32,'R'-32+128     
        defb    'I'-32,'N'-32,'D'-32,'R'-32+128
        defb    'O'-32,'T'-32,'D'-32,'R'-32+128
; terminator only needed if index is not bounded above!     
        defb    '_'-32+64+128 ; list terminator

grp_ed40
        call    jrtbl8
        defb    ged400-$
        defb    ged401-$
        defb    ged402-$
        defb    ged403-$
        defb    ged404-$
        defb    ged405-$
        defb    ged406-$
        defb    ged407-$
ged400
isinpc
        call    out_str_arg
        defb    'I'-32,'N'-32+64,'='-32,','-32,'('-32,'C'-32,')'-32+128

ged401
isoutc
        call    out_str_arg
        defb    'O'-32,'U'-32,'T'-32+64,'('-32,'C'-32,')'-32,','-32,'='-32+128

ged402
        call    rrca3
        rra
        jr      c,isadcw
issbcw
        call    out_str_arg
        defb    'S'-32,'B'-32,'C'-32+64,'6'-32,','-32,'7'-32+128
isadcw
        call    out_str_arg
        defb    'A'-32,'D'-32,'C'-32+64,'6'-32,','-32,'7'-32+128

ged403
        call    rrca3
        rra
        jr      c,isldrpatnn
isldatnnrp
        call    out_str_arg
        defb    'L'-32,'D'-32+64,'('-32,'5'-32,')'-32,','-32,'7'-32+128
isldrpatnn
        call    out_str_arg
        defb    'L'-32,'D'-32+64,'7'-32,','-32,'('-32,'5'-32,')'-32+128

ged404
        and     $38
;        jr      nz,xited
isneg
        call    out_str_ind
        defb    'N'-32,'E'-32,'G'-32+128
        defb    '_'-32+64+128 ; list terminator

ged405
        call    rrca3
        call    out_str_ind
        defb    'R'-32,'E'-32,'T'-32,'N'-32+128
        defb    'R'-32,'E'-32,'T'-32,'I'-32+128
        defb    '_'-32+64+128 ; list terminator

ged406
        call    rrca3
        call    out_str_ind
        defb    'I'-32,'M'-32+64,'0'-32+128
        defb    128
        defb    'I'-32,'M'-32+64,'1'-32+128
        defb    'I'-32,'M'-32+64,'2'-32+128
        defb    '_'-32+64+128 ; list terminator

ged407
        call    rrca3
        call    out_str_ind
        defb    'L'-32,'D'-32+64,'I'-32,','-32,'A'-32+128
        defb    'L'-32,'D'-32+64,'R'-32,','-32,'A'-32+128
        defb    'L'-32,'D'-32+64,'A'-32,','-32,'I'-32+128
        defb    'L'-32,'D'-32+64,'A'-32,','-32,'R'-32+128
        defb    'R'-32,'R'-32,'D'-32+128
        defb    'R'-32,'L'-32,'D'-32+128
        defb    '_'-32+64+128 ; list terminator

grp_00
        call    jrtbl8
        defb    g000-$
        defb    g001-$
        defb    g002-$
        defb    g003-$
        defb    g004-$
        defb    g005-$
        defb    g006-$
        defb    g007-$

g000
        call    rrca3
        jr      nz,g0004        ;go if bit2=1
        call    out_str_ind
        defb    'N'-32,'O'-32,'P'-32+128
        defb    'E'-32,'X'-32+64,'A'-32,'F'-32,','-32,'A'-32,'F'-32,''''-32+128
        defb    'D'-32,'J'-32,'N'-32,'Z'-32+64,'9'-32+128
        defb    'J'-32,'R'-32+64,'9'-32+128

g0004
isjrc
        and     3
        call    out_str_arg
        defb    'J'-32,'R'-32+64,'?'-32,','-32,'9'-32+128

g001
        call    rrca3
        rra
        jr      c,isaddw
isldw
        call    out_str_arg
        defb    'L'-32,'D'-32+64,'7'-32,','-32,'5'-32+128
isaddw
        call    out_str_arg
        defb    'A'-32,'D'-32,'D'-32+64,'6'-32,','-32,'7'-32+128

g002
        call    rrca3
        jr      nz,g0022        ;go if bit2=1
        rrca
        jr      c,g0021
        call    out_str_arg
        defb    'L'-32,'D'-32+64,'('-32,'7'-32,')'-32,','-32,'A'-32+128
g0021   call    out_str_arg
        defb    'L'-32,'D'-32+64,'A'-32,','-32,'('-32,'7'-32,')'-32+128
g0022   and     3
        call    out_str_ind
        defb    'L'-32,'D'-32+64,'('-32,'5'-32,')'-32,','-32,'6'-32+128
        defb    'L'-32,'D'-32+64,'6'-32,','-32,'('-32,'5'-32,')'-32+128
        defb    'L'-32,'D'-32+64,'('-32,'5'-32,')'-32,','-32,'A'-32+128
        defb    'L'-32,'D'-32+64,'A'-32,','-32,'('-32,'5'-32,')'-32+128

g003
isincdecw
        call    rrca3
        rra
        jr      c,isdecw
isincw
        call    out_str_arg
        defb    'I'-32,'N'-32,'C'-32+64,'7'-32+128
isdecw
        call    out_str_arg
        defb    'D'-32,'E'-32,'C'-32+64,'7'-32+128

g004
isinc
        call    out_str_arg
        defb    'I'-32,'N'-32,'C'-32+64,'='-32+128

g005
isdec
        call    out_str_arg
        defb    'D'-32,'E'-32,'C'-32+64,'='-32+128

g006
isldn
        call    out_str_arg
        defb    'L'-32,'D'-32+64,'='-32,','-32,'4'-32+128

g007
        call    rrca3
        call    out_str_ind
        defb    'R'-32,'L'-32,'C'-32,'A'-32+128
        defb    'R'-32,'R'-32,'C'-32,'A'-32+128
        defb    'R'-32,'L'-32,'A'-32+128
        defb    'R'-32,'R'-32,'A'-32+128
        defb    'D'-32,'A'-32,'A'-32+128
        defb    'C'-32,'P'-32,'L'-32+128
        defb    'S'-32,'C'-32,'F'-32+128
        defb    'C'-32,'C'-32,'F'-32+128

;===============================

replace dec     de
        ld      b,iyh           ;IYH=otsarg
        call    jrtbl
        defb    out_reg-$       ; '3'
        defb    hexb_at_hl-$    ; '4'
        defb    hexw_at_hl-$    ; '5'
        defb    out_hlixiy-$    ; '6'
        defb    out_rp0-$       ; '7'
        defb    out_rp-$        ; '8'
        defb    hexrel_at_hl-$  ; '9'
        defb    hex_a-$         ; ':'
        defb    out_cond_hi-$   ; ';'
        defb    out_bit-$       ; '<'
        defb    out_reg_hi-$    ; '='
        defb    hexofs_at_hl-$  ; '>'
        defb    out_cond-$      ; '?'

out_cond_hi
        call    rrca3
out_cond
        call    out_str_ind
        defb    'N'-32,'Z'-32+128
        defb    'Z'-32+128
        defb    'N'-32,'C'-32+128
        defb    'C'-32+128
        defb    'N'-32,'V'-32+128
        defb    'V'-32+128
        defb    'P'-32+128
        defb    'M'-32+128

out_rp
        inc     a
rp0     inc     a
        and     3
        jr      nz,nothlixiy
out_hlixiy
        ld      a,iyl           ;IYL=isixiy
        call    out_str_ind
        defb    'H'-32,'L'-32+128
        defb    'I'-32,'X'-32+128
        defb    'I'-32,'Y'-32+128

out_rp0
        inc     a
        and     3
        jr      nz,rp0
nothlixiy
        call    out_str_ind
        defb    'S'-32,'P'-32+128
        defb    'A'-32,'F'-32+128
        defb    'B'-32,'C'-32+128
        defb    'D'-32,'E'-32+128

iscbalux
isalux
        call    rrca3
        pop     bc
        call    out_str_ind_p1
        pop     af
        jr      c,out_reg
hexb_at_hl
        call    ld_a_hl
hex_a
        ld      b,a
hex_b
        ld      a,'$'
        ld      (de),a
        inc     de
hb0     ld      a,b
        rrca
        rrca
        rrca
        rrca
        call    hb1
        ld      a,b
hb1     and     $0f
        cp      10
        sbc     a,$69
        daa
        ld      (de),a
        inc     de
;        jp      ld_de_0
        xor     a
        ld      (de),a
        ret

hexofs_at_hl
        call    ld_a_hl
        cp      c ;$80
        ld      c,'+'
        jr      c,ofsplus
        neg
        ld      c,'-'
ofsplus
        ld      b,a
        ld      a,c
        ld      (de),a
        inc     de
        jr      hex_b

hexrel_at_hl
        call    ld_a_hl
        ld      c,a
        rlca
        sbc     a,a
        ld      b,a
        push    hl
        add     hl,bc
        ex      (sp),hl
        pop     bc
        jr      hex_bc

hexw_at_hl
        ld      c,(hl)
        inc     hl
        ld      b,(hl)
        inc     hl
hex_bc
        call    hex_b
        ld      b,c
        jr      hb0

out_bit
        call    rrca3
        jr      hb1

out_reg_hi
        call    rrca3
out_reg
        inc     a
        and     7
        cp      7
        jr      nz,nothl
        add     a,iyl
nothl   call    out_str_ind
        defb    'A'-32+128,'B'-32+128,'C'-32+128,'D'-32+128,'E'-32+128,'H'-32+128,'L'-32+128
        defb    '('-32,'H'-32,'L'-32,')'-32+128
        defb    '('-32,'I'-32,'X'-32,'>'-32,')'-32+128
        defb    '('-32,'I'-32,'Y'-32,'>'-32,')'-32+128
#endlocal ; End disassembler, see z80dis

;--- End of program
	end 0x0000
