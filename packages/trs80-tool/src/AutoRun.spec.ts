import {
    CmdLoadBlockChunk, CmdTransferAddressChunk, decodeCmdProgram, encodeCmdProgram,
} from "trs80-base";
import {CassettePlayer, Config, Keyboard, ModelType, SilentSoundPlayer, Trs80, Trs80Screen} from "trs80-emulator";
import {makeAutoRunDisks} from "trs80-disk";
import {describe, expect, it} from "vitest";
import {NODE_TEMPLATES} from "./disk/NodeTemplates.js";

// End-to-end test of running a Model 4 CMD program: the emulator boots LS-DOS from the disks that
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

describe("running a Model 4 CMD program", () => {
    it("boots LS-DOS and runs the program from its AUTO command", () => {
        const binary = encodeCmdProgram([
            CmdLoadBlockChunk.fromData(PROGRAM_ADDRESS, new Uint8Array(makeProgramBytes())),
            CmdTransferAddressChunk.fromEntryPointAddress(PROGRAM_ADDRESS),
        ]);
        const program = decodeCmdProgram(binary)!;

        const config = Config.makeDefault().edit().withModelType(ModelType.MODEL4).build();
        const screen = new Trs80Screen();
        const trs80 = new Trs80(config, screen, new Keyboard(), new CassettePlayer(), new SilentSoundPlayer());
        trs80.reset();
        trs80.setAutoRunDiskMaker(p => makeAutoRunDisks(NODE_TEMPLATES, p, "hello.cmd"));
        trs80.runTrs80File(program);

        const start = trs80.tStateCount;
        const end = start + trs80.clockHz*20;
        let helloSeconds: number | undefined = undefined;
        let readySeconds: number | undefined = undefined;
        while (trs80.tStateCount < end && readySeconds === undefined) {
            // Check the screen every millisecond or so of emulated time.
            const checkEnd = trs80.tStateCount + trs80.clockHz/1000;
            while (trs80.tStateCount < checkEnd) {
                trs80.step();
            }
            const text = screen.asString();
            if (helloSeconds === undefined) {
                if (text.includes("HELLO FROM AUTO")) {
                    helloSeconds = (trs80.tStateCount - start)/trs80.clockHz;
                }
            } else if (text.includes("LS-DOS Ready")) {
                readySeconds = (trs80.tStateCount - start)/trs80.clockHz;
            }
        }

        expect(helloSeconds).to.not.equal(undefined);
        expect(readySeconds).to.not.equal(undefined);
    });
});
