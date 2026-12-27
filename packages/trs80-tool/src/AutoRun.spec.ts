import {
    BasicDialect, type BasicProgram, CmdLoadBlockChunk, type CmdProgram, CmdTransferAddressChunk, decodeBasicProgram,
    decodeCmdProgram, encodeCmdProgram, parseBasicText,
} from "trs80-base";
import {CassettePlayer, Config, Keyboard, ModelType, SilentSoundPlayer, Trs80, Trs80Screen} from "trs80-emulator";
import {makeAutoRunDisks} from "trs80-disk";
import {describe, expect, it} from "vitest";
import {NODE_TEMPLATES} from "./disk/NodeTemplates.js";

// End-to-end test of running a Model 4 program: the emulator boots LS-DOS from the disks that
// trs80-disk makes, and the DOS's AUTO command runs the program.

// Where the program loads, which is where TRSDOS 6 programs go.
const PROGRAM_ADDRESS = 0x3000;

/**
 * The program's bytes. It prints a string with @DSPLY (SVC 10, which prints the 0x0D-terminated string
 * at HL) and exits with @EXIT (SVC 22, with HL = 0), so the DOS goes back to "LS-DOS Ready".
 */
function makeProgramBytes(): number[] {
    const message = Array.from("HELLO FROM AUTO", c => c.charCodeAt(0));
    return [
        0x21, 0x0C, 0x30,   // ld hl,msg (0x300C)
        0x3E, 0x0A,         // ld a,10 (@DSPLY)
        0xEF,               // rst 28h
        0x21, 0x00, 0x00,   // ld hl,0
        0x3E, 0x16,         // ld a,22 (@EXIT)
        0xEF,               // rst 28h
        ...message,         // msg: db "HELLO FROM AUTO"
        0x0D,               // db 0Dh
    ];
}

/**
 * Boot a Model 4 from the disks that run a program, and wait up to 20 emulated seconds for the screen to show one
 * text and then, at that time or later, another.
 *
 * @returns whether it showed both.
 */
function runAndWait(program: CmdProgram | BasicProgram, name: string, first: string, second: string): boolean {
    const config = Config.makeDefault().edit().withModelType(ModelType.MODEL4).build();
    const screen = new Trs80Screen();
    const trs80 = new Trs80(config, screen, new Keyboard(), new CassettePlayer(), new SilentSoundPlayer());
    if (program.className === "CmdProgram") {
        trs80.reset();
        trs80.setAutoRunDiskMaker(p => makeAutoRunDisks(NODE_TEMPLATES, p, name));
        trs80.runTrs80File(program);
    } else {
        const {systemDisk, programDisk} = makeAutoRunDisks(NODE_TEMPLATES, program, name);
        trs80.loadFloppyDisk(systemDisk, 0);
        trs80.loadFloppyDisk(programDisk, 1);
        trs80.reset();
    }

    const end = trs80.tStateCount + trs80.clockHz*20;
    let sawFirst = false;
    while (trs80.tStateCount < end) {
        // Check the screen every millisecond or so of emulated time.
        const checkEnd = trs80.tStateCount + trs80.clockHz/1000;
        while (trs80.tStateCount < checkEnd) {
            trs80.step();
        }
        const text = screen.asString();
        sawFirst ||= text.includes(first);
        if (sawFirst && text.includes(second)) {
            return true;
        }
    }
    return false;
}

describe("running a Model 4 program", () => {
    it("boots LS-DOS and runs a CMD program from its AUTO command", () => {
        const binary = encodeCmdProgram([
            CmdLoadBlockChunk.fromData(PROGRAM_ADDRESS, new Uint8Array(makeProgramBytes())),
            CmdTransferAddressChunk.fromEntryPointAddress(PROGRAM_ADDRESS),
        ]);
        expect(runAndWait(decodeCmdProgram(binary)!, "hello.cmd", "HELLO FROM AUTO", "LS-DOS Ready")).to.equal(true);
    });

    it("boots LS-DOS and runs a BASIC program with the DOS's BASIC", () => {
        // WHILE is only in the Model 4's BASIC.
        const text = "10 I=0\n20 WHILE I<3\n30 I=I+1\n40 WEND\n50 PRINT \"COUNTED TO\";I\n";
        const binary = parseBasicText(text, BasicDialect.MODEL_4) as Uint8Array;
        const program = decodeBasicProgram(binary, BasicDialect.MODEL_4)!;
        // BASIC's prompt comes after the program ends.
        expect(runAndWait(program, "count.bas", "COUNTED TO 3", "Ready")).to.equal(true);
    });
});
