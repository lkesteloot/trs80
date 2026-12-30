import {assertNever} from "z80-base";

// The model and Basic level, apart from the rest of Config, so that the ROM generator
// (tools/GenerateCompiledRoms.ts) can use them without importing Roms.ts, which imports the
// file that it generates.

/**
 * The TRS-80 models we support.
 *
 * This is serialized. Do not modify existing values.
 */
export enum ModelType {
    MODEL1,
    MODEL3,
    MODEL4,
}

/**
 * Convert a model name to an enum, or undefined if invalid.
 */
export function modelTypeFromString(modelName: string): ModelType | undefined {
    switch (modelName.toUpperCase()) {
        case "1":
        case "I":
            return ModelType.MODEL1;

        case "3":
        case "III":
            return ModelType.MODEL3;

        case "4":
            return ModelType.MODEL4;

        default:
            return undefined;
    }
}

/**
 * Convert a model type to its number (1, 3, or 4).
 */
export function modelTypeToNumber(modelType: ModelType): 1 | 3 | 4 {
    switch (modelType) {
        case ModelType.MODEL1:
            return 1;

        case ModelType.MODEL3:
            return 3;

        case ModelType.MODEL4:
            return 4;

        default:
            assertNever(modelType);
    }
}

/**
 * Convert a model number (1, 3, or 4) to its type.
 */
export function modelTypeFromNumber(model: 1 | 3 | 4): ModelType {
    switch (model) {
        case 1:
            return ModelType.MODEL1;

        case 3:
            return ModelType.MODEL3;

        case 4:
            return ModelType.MODEL4;

        default:
            assertNever(model);
    }
}

/**
 * The constants the assembler predefines so that source can test the target model, e.g.,
 * "if __MODEL__ == __MODEL_1__". There is one constant per model (__MODEL_1__, __MODEL_3__,
 * __MODEL_4__), each set to that model's number, plus __MODEL__ set to the number of the given
 * model.
 */
export function modelTypeAsmConstants(modelType: ModelType): {name: string, value: number}[] {
    return [
        {name: "__MODEL_1__", value: modelTypeToNumber(ModelType.MODEL1)},
        {name: "__MODEL_3__", value: modelTypeToNumber(ModelType.MODEL3)},
        {name: "__MODEL_4__", value: modelTypeToNumber(ModelType.MODEL4)},
        {name: "__MODEL__", value: modelTypeToNumber(modelType)},
    ];
}

/**
 * The levels of Basic.
 *
 * This is serialized. Do not modify existing values.
 */
export enum BasicLevel {
    LEVEL1,
    LEVEL2,
    COMPILED,
}

/**
 * Convert a Basic level string to an enum.
 */
export function basicLevelFromString(basicLevelName: string): BasicLevel | undefined {
    switch (basicLevelName) {
        case "1":
            return BasicLevel.LEVEL1;

        case "2":
            return BasicLevel.LEVEL2;

        case "C":
            return BasicLevel.COMPILED;

        default:
            return undefined;
    }
}
