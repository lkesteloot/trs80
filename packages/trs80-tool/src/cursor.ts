import {MemoryMap, Trs80} from "trs80-emulator";
import {assertNever, word} from "z80-base";

// Finding where the ROM or DOS has put the cursor, which it keeps in RAM.

// Where the Model I and III ROMs (and the Model 4's, which is the Model III's) keep the
// cursor's address.
const ROM_CURSOR_ADDRESS = 0x4020;

// TRSDOS 6 and LS-DOS 6 keep their device control blocks (DCBs) in low memory, 8 bytes
// each. The manuals don't say where, but TRSDOS 6.2 and LS-DOS 6.3 both have *KI's at
// 0x0208 and *DO's after it.
const TRSDOS6_DO_DCB_ADDRESS = 0x0210;

/**
 * Find the cursor's address that TRSDOS 6 or LS-DOS 6 keeps, through the *DO device's DCB
 * and the driver it points to. Returns undefined if they don't look like that DOS's, for
 * example with another DOS, or with a filter attached to *DO, whose module the DCB would
 * then point to instead.
 *
 * The layouts are in The Programmer's Guide to TRSDOS Version 6: the DCB on PDF page 13,
 * the module header on page 14, and the video driver's data area on page 25. The guide asks
 * programs to get the cursor through the @VDCTL SVC instead, which we can't call from here.
 */
function findTrsdos6CursorAddress(trs80: Trs80): number | undefined {
    const readMemory = (address: number) => trs80.readMemory(address);

    // The DCB's name is in bytes 6 and 7, and the address of its driver in bytes 1 and 2.
    const dcb = TRSDOS6_DO_DCB_ADDRESS;
    if (readMemory(dcb + 6) !== 0x44 || readMemory(dcb + 7) !== 0x4F) {
        // Not "DO".
        return undefined;
    }
    const driver = word(readMemory(dcb + 2), readMemory(dcb + 1));

    // The module header is a JR around it, a word, the name's length and the name, a word
    // pointing back to the DCB, and a spare word. Then comes the module's data.
    const nameLength = readMemory(driver + 4);
    const name = Array.from({length: nameLength}, (_, i) => String.fromCharCode(readMemory(driver + 5 + i))).join("");
    if (readMemory(driver) !== 0x18 || name !== "$DO") {
        return undefined;
    }
    const data = driver + 5 + nameLength + 4;

    // Bytes 1 and 2 of the video driver's data are the cursor's address.
    return word(readMemory(data + 2), readMemory(data + 1));
}

/**
 * Find where the ROM or DOS has the cursor, as an index into video memory, or undefined if we
 * can't tell. In the Model III memory map that's the ROM's cursor, which Model III DOSes keep
 * using. In the Model 4 maps, it's TRSDOS 6's or LS-DOS 6's, which point into the Model 4 map's video memory.
 */
export function findCursorVideoIndex(trs80: Trs80): number | undefined {
    const memoryMap = trs80.getMemoryMap();
    switch (memoryMap) {
        case MemoryMap.MODEL_III: {
            const address = word(trs80.readMemory(ROM_CURSOR_ADDRESS + 1), trs80.readMemory(ROM_CURSOR_ADDRESS));
            return trs80.getVideoIndex(address, memoryMap);
        }

        case MemoryMap.MODEL_III_NO_ROM:
            // There's no ROM, so its cursor means nothing.
            return undefined;

        case MemoryMap.MODEL_4:
        case MemoryMap.ALL_RAM: {
            const address = findTrsdos6CursorAddress(trs80);
            return address === undefined ? undefined : trs80.getVideoIndex(address, MemoryMap.MODEL_4);
        }

        default:
            assertNever(memoryMap);
    }
}
