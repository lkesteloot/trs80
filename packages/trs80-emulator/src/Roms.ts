import {assertNever} from "z80-base";
import {BasicLevel, ModelType} from "./ModelType.js";
import {model1Level1Rom} from "./Model1Level1Rom.js";
import {model1Level2Rom} from "./Model1Level2Rom.js";
import {model3Rom} from "./Model3Rom.js";
import {
    model1CompiledRam,
    model1CompiledRom,
    model3CompiledRam,
    model3CompiledRom,
    model4CompiledRam,
    model4CompiledRom,
} from "./CompiledRoms.js";
import {model4Rom} from "./Model4Rom.js";

// Convert these from strings to byte arrays on demand.
let gModel1Level1Rom: Uint8Array | undefined = undefined;
let gModel1Level2Rom: Uint8Array | undefined = undefined;
let gModel1CompiledRom: Uint8Array | undefined = undefined;
let gModel3Rom: Uint8Array | undefined = undefined;
let gModel3CompiledRom: Uint8Array | undefined = undefined;
let gModel4Rom: Uint8Array | undefined = undefined;
let gModel4CompiledRom: Uint8Array | undefined = undefined;
let gModel1CompiledRam: Uint8Array | undefined = undefined;
let gModel3CompiledRam: Uint8Array | undefined = undefined;
let gModel4CompiledRam: Uint8Array | undefined = undefined;

/**
 * Convert a ROM from a string to a byte array. Pads the ROM with nuls if
 * the string is too short.
 */
function convertRom(romString: string, length: number): Uint8Array {
    if (romString.length > length) {
        // These are done at compile-time, should never happen.
        throw new Error(`ROM is too large: ${romString.length} > ${length}`);
    }

    const rom = new Uint8Array(length);

    for (let i = 0; i < romString.length; i++) {
        rom[i] = romString.charCodeAt(i);
    }

    return rom;
}

/**
 * Convert a string of raw bytes to a byte array.
 */
function stringToBytes(s: string): Uint8Array {
    const bytes = new Uint8Array(s.length);

    for (let i = 0; i < s.length; i++) {
        bytes[i] = s.charCodeAt(i);
    }

    return bytes;
}

/**
 * Return the stock ROM for the specified configuration.
 */
export function getStockRom(modelType: ModelType, basicLevel: BasicLevel): Uint8Array {
    switch (modelType) {
        case ModelType.MODEL1:
            switch (basicLevel) {
                case BasicLevel.LEVEL1:
                    if (gModel1Level1Rom === undefined) {
                        gModel1Level1Rom = convertRom(model1Level1Rom, 4*1024);
                    }
                    return gModel1Level1Rom;

                case BasicLevel.LEVEL2:
                default:
                    if (gModel1Level2Rom === undefined) {
                        gModel1Level2Rom = convertRom(model1Level2Rom, 12*1024);
                    }
                    return gModel1Level2Rom;

                case BasicLevel.COMPILED:
                    if (gModel1CompiledRom === undefined) {
                        gModel1CompiledRom = convertRom(model1CompiledRom, 12*1024);
                    }
                    return gModel1CompiledRom;
            }

        case ModelType.MODEL3:
        default:
            switch (basicLevel) {
                case BasicLevel.LEVEL2:
                default:
                    if (gModel3Rom === undefined) {
                        gModel3Rom = convertRom(model3Rom, 14*1024);
                    }
                    return gModel3Rom;

                case BasicLevel.COMPILED:
                    if (gModel3CompiledRom === undefined) {
                        gModel3CompiledRom = convertRom(model3CompiledRom, 14*1024);
                    }
                    return gModel3CompiledRom;
            }

        case ModelType.MODEL4:
            switch (basicLevel) {
                case BasicLevel.LEVEL2:
                default:
                    if (gModel4Rom === undefined) {
                        gModel4Rom = convertRom(model4Rom, 14*1024);
                    }
                    return gModel4Rom;

                case BasicLevel.COMPILED:
                    if (gModel4CompiledRom === undefined) {
                        gModel4CompiledRom = convertRom(model4CompiledRom, 14*1024);
                    }
                    return gModel4CompiledRom;
            }
    }
}

/**
 * Return what the stock ROM for the specified configuration expects in RAM at boot, starting
 * at address 0x4000, or undefined if it expects nothing. Only the compiled Basic ROM has this:
 * its variables and sample programs.
 */
export function getStockRamImage(modelType: ModelType, basicLevel: BasicLevel): Uint8Array | undefined {
    if (basicLevel !== BasicLevel.COMPILED) {
        return undefined;
    }

    switch (modelType) {
        case ModelType.MODEL1:
            if (gModel1CompiledRam === undefined) {
                gModel1CompiledRam = stringToBytes(model1CompiledRam);
            }
            return gModel1CompiledRam;

        case ModelType.MODEL3:
            if (gModel3CompiledRam === undefined) {
                gModel3CompiledRam = stringToBytes(model3CompiledRam);
            }
            return gModel3CompiledRam;

        case ModelType.MODEL4:
            if (gModel4CompiledRam === undefined) {
                gModel4CompiledRam = stringToBytes(model4CompiledRam);
            }
            return gModel4CompiledRam;

        default:
            assertNever(modelType);
    }
}

/**
 * Whether these ROMs have the same content.
 */
export function isSameRom(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) {
        return false;
    }

    const length = a.length;
    for (let i = 0; i < length; i++) {
        if (a[i] !== b[i]) {
            return false;
        }
    }

    return true;
}
