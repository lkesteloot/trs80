import {assertNever} from "z80-base";
import {getStockRom, isSameRom} from "./Roms.js";
import {BasicLevel, ModelType} from "./ModelType.js";

export {
    BasicLevel,
    basicLevelFromString,
    ModelType,
    modelTypeAsmConstants,
    modelTypeFromString,
    modelTypeFromNumber,
    modelTypeToNumber,
} from "./ModelType.js";

/**
 * The character generator chip we support.
 *
 * This is serialized. Do not modify existing values.
 */
export enum CGChip {
    ORIGINAL,
    LOWER_CASE,
}

/**
 * The amounts of RAM we support.
 *
 * This is serialized. Do not modify existing values.
 */
export enum RamSize {
    RAM_4_KB,
    RAM_16_KB,
    RAM_32_KB,
    RAM_48_KB,
    RAM_64_KB,
    RAM_128_KB,
}

/**
 * The amount of RAM, in KB.
 */
export function ramSizeToKb(ramSize: RamSize): number {
    switch (ramSize) {
        case RamSize.RAM_4_KB:
            return 4;
        case RamSize.RAM_16_KB:
            return 16;
        case RamSize.RAM_32_KB:
            return 32;
        case RamSize.RAM_48_KB:
            return 48;
        case RamSize.RAM_64_KB:
            return 64;
        case RamSize.RAM_128_KB:
            return 128;
        default:
            assertNever(ramSize);
    }
}

/**
 * The RAM to give a machine when the user hasn't picked an amount: 48 KB, the most that a
 * Model I or III takes, and 64 KB on the Model 4, as every disk Model 4 had. The Model 4's
 * DOSes need it, since they run in the memory maps that put RAM at the bottom of memory.
 * Compiled Basic is fine with these too (see {@link Config.isValid}).
 */
export function getDefaultRamSize(modelType: ModelType): RamSize {
    switch (modelType) {
        case ModelType.MODEL1:
        case ModelType.MODEL3:
            return RamSize.RAM_48_KB;

        case ModelType.MODEL4:
            return RamSize.RAM_64_KB;

        default:
            assertNever(modelType);
    }
}

/**
 * The RAM sizes that this model was sold with, which are the only ones that a config allows.
 */
export function getRamSizes(modelType: ModelType): RamSize[] {
    switch (modelType) {
        case ModelType.MODEL1:
            return [RamSize.RAM_4_KB, RamSize.RAM_16_KB, RamSize.RAM_32_KB, RamSize.RAM_48_KB];

        case ModelType.MODEL3:
            return [RamSize.RAM_16_KB, RamSize.RAM_32_KB, RamSize.RAM_48_KB];

        case ModelType.MODEL4:
            return [RamSize.RAM_64_KB, RamSize.RAM_128_KB];

        default:
            assertNever(modelType);
    }
}

/**
 * Display type.
 *
 * This is serialized. Do not modify existing values.
 */
export enum DisplayType {
    SIMPLE,
    AUTHENTIC,
}

/**
 * Phosphor color.
 */
export enum Phosphor {
    WHITE,
    GREEN,
    AMBER,
}

/**
 * Model of printer attached to the machine.
 *
 * This is serialized. Do not modify existing values.
 */
export enum PrinterModel {
    // Dot-matrix line printer.
    EPSON_MX_80,
    // Plotter.
    FP_215,
}

/**
 * Ink color for the printer.
 *
 * This is serialized. Do not modify existing values.
 */
export enum InkColor {
    // Plotter pen catalog number: 26-1343.
    BLACK,
    // Plotter pen catalog number: 26-1344.
    RED,
    // Plotter pen catalog number: 26-1345.
    BLUE,
    // Plotter pen catalog number: 26-1346.
    GREEN,
}

/**
 * A specific configuration of model, RAM, ROM, display, and peripherals.
 */
export class Config {
    public readonly modelType: ModelType;
    public readonly basicLevel: BasicLevel;
    public readonly cgChip: CGChip;
    public readonly ramSize: RamSize;
    public readonly displayType: DisplayType;
    public readonly phosphor: Phosphor;
    public readonly reflection: boolean;
    public readonly grid: boolean;
    public readonly bezel: boolean;
    public readonly rom: Uint8Array;
    public readonly printerModel: PrinterModel;
    public readonly inkColor: InkColor;

    constructor(modelType: ModelType, basicLevel: BasicLevel, cgChip: CGChip, ramSize: RamSize,
                displayType: DisplayType, phosphor: Phosphor, reflection: boolean,
                grid: boolean, bezel: boolean, rom: Uint8Array, printerModel: PrinterModel,
                inkColor: InkColor) {

        this.modelType = modelType;
        this.basicLevel = basicLevel;
        this.cgChip = cgChip;
        this.ramSize = ramSize;
        this.displayType = displayType;
        this.phosphor = phosphor;
        this.reflection = reflection;
        this.grid = grid;
        this.bezel = bezel;
        // We don't copy the ROM, assume the caller doesn't mutate it.
        this.rom = rom;
        this.printerModel = printerModel;
        this.inkColor = inkColor;
    }

    /**
     * Create a builder based on this object's values.
     */
    public edit(): ConfigBuilder {
        return new ConfigBuilder(this);
    }

    /**
     * Get a string for serializing the config. Does not include the custom ROM.
     */
    public serialize(): string {
        return JSON.stringify({
            modelType: this.modelType,
            basicLevel: this.basicLevel,
            cgChip: this.cgChip,
            ramSize: this.ramSize,
            displayType: this.displayType,
            phosphor: this.phosphor,
            reflection: this.reflection,
            grid: this.grid,
            bezel: this.bezel,
            printerModel: this.printerModel,
            inkColor: this.inkColor,
        });
    }

    /**
     * Create a Config from the serialized string created by {@link #serialize}.
     *
     * @param s the serialized string.
     * @param defaultConfig where to get values that weren't serialized.
     */
    public static deserialize(s: string, defaultConfig: Config = Config.makeDefault()): Config {
        const v = JSON.parse(s);
        const builder = defaultConfig.edit();
        if (v.modelType !== undefined) {
            builder.withModelType(v.modelType);
        }
        if (v.basicLevel !== undefined) {
            builder.withBasicLevel(v.basicLevel);
        }
        if (v.cgChip !== undefined) {
            builder.withCGChip(v.cgChip);
        }
        if (v.ramSize !== undefined) {
            builder.withRamSize(v.ramSize);
        }
        if (v.displayType !== undefined) {
            builder.withDisplayType(v.displayType);
        }
        if (v.phosphor !== undefined) {
            builder.withPhosphor(v.phosphor);
        }
        if (v.reflection !== undefined) {
            builder.withReflection(v.reflection);
        }
        if (v.grid !== undefined) {
            builder.withGrid(v.grid);
        }
        if (v.bezel !== undefined) {
            builder.withBezel(v.bezel);
        }
        if (v.printerModel !== undefined) {
            builder.withPrinterModel(v.printerModel);
        }
        if (v.inkColor !== undefined) {
            builder.withInkColor(v.inkColor);
        }

        // Configs saved before a model's RAM sizes were restricted (such as a Model 4 with 48 KB)
        // would be invalid, and callers throw away invalid configs, losing the display settings
        // with them. We apply the RAM size after the model type, so fix it up at the end. The same
        // goes for configs saved with the Model I's original character generator on a later model,
        // which switching models used to leave in place.
        builder.withValidRamSize();
        builder.withValidCGChip();

        return builder.build();
    }

    /**
     * Make a default configuration.
     */
    public static makeDefault(): Config {
        let modelType = ModelType.MODEL3;
        let basicLevel = BasicLevel.LEVEL2;

        return new Config(modelType,
            basicLevel,
            CGChip.LOWER_CASE,
            RamSize.RAM_48_KB,
            DisplayType.SIMPLE,
            Phosphor.WHITE,
            false,
            false,
            false,
            getStockRom(modelType, basicLevel),
            PrinterModel.EPSON_MX_80,
            InkColor.BLACK);
    }

    /**
     * Whether this particular config is valid.
     */
    public isValid(): boolean {
        // Only Model I had Level 1. (Well, there was a Model III with Level 1 but we don't support it.)
        if (this.modelType !== ModelType.MODEL1 && this.basicLevel === BasicLevel.LEVEL1) {
            return false;
        }

        // The compiled Basic ROM puts its stack at the top of 48K (0xFFFF) and its programs above
        // 32K, so it needs at least 48K. A 64K or 128K Model 4 in its Model III memory map shows
        // the CPU the same RAM at 0x4000-0xFFFF as a 48K Model III does.
        if (this.basicLevel === BasicLevel.COMPILED && this.getRamSize() < 48 * 1024) {
            return false;
        }

        // Only the RAM sizes that this model was sold with.
        if (!getRamSizes(this.modelType).includes(this.ramSize)) {
            return false;
        }

        // Model III/4 only had lower case.
        if (this.modelType !== ModelType.MODEL1 && this.cgChip === CGChip.ORIGINAL) {
            return false;
        }

        // Only the authentic display type can show reflections.
        if (this.reflection && this.displayType !== DisplayType.AUTHENTIC) {
            return false;
        }

        // Rest are okay.
        return true;
    }

    /**
     * Whether this new config needs to be rebooted, if the emulator currently is running the old config.
     */
    public needsReboot(oldConfig: Config): boolean {
        // Maybe here we could not reboot if only the CG chip changed. The software is able to detect the
        // difference (since bit 6 is synthetic in one case).
        return this.modelType !== oldConfig.modelType ||
            this.basicLevel !== oldConfig.basicLevel ||
            this.cgChip !== oldConfig.cgChip ||
            this.ramSize !== oldConfig.ramSize;
    }

    /**
     * Whether these two config objects have all the same values.
     */
    public equals(other: Config): boolean {
        return this.modelType === other.modelType &&
            this.basicLevel === other.basicLevel &&
            this.cgChip === other.cgChip &&
            this.ramSize === other.ramSize &&
            this.displayType === other.displayType &&
            this.phosphor === other.phosphor &&
            this.reflection === other.reflection &&
            this.grid === other.grid &&
            this.bezel === other.bezel &&
            this.printerModel === other.printerModel &&
            this.inkColor === other.inkColor &&
            // Put expensive test last.
            isSameRom(this.rom, other.rom);
    }

    /**
     * Return the RAM size in bytes.
     */
    public getRamSize(): number {
        return ramSizeToKb(this.ramSize)*1024;
    }
}

/**
 * Mutable class to build a Config object.
 */
export class ConfigBuilder {
    private modelType: ModelType;
    private basicLevel: BasicLevel;
    private cgChip: CGChip;
    private ramSize: RamSize;
    private displayType: DisplayType;
    private phosphor: Phosphor;
    private reflection: boolean;
    private grid: boolean;
    private bezel: boolean;
    private rom: Uint8Array;
    private printerModel: PrinterModel;
    private inkColor: InkColor;

    constructor(config: Config) {
        this.modelType = config.modelType;
        this.basicLevel = config.basicLevel;
        this.cgChip = config.cgChip;
        this.ramSize = config.ramSize;
        this.displayType = config.displayType;
        this.phosphor = config.phosphor;
        this.reflection = config.reflection;
        this.grid = config.grid;
        this.bezel = config.bezel;
        this.rom = config.rom;
        this.printerModel = config.printerModel;
        this.inkColor = config.inkColor;
    }

    /**
     * Make an immutable Config object using this object's values.
     */
    public build(): Config {
        return new Config(
            this.modelType,
            this.basicLevel,
            this.cgChip,
            this.ramSize,
            this.displayType,
            this.phosphor,
            this.reflection,
            this.grid,
            this.bezel,
            this.rom,
            this.printerModel,
            this.inkColor);
    }

    /**
     * Set the model type and its stock ROM. Also moves the RAM size to the model's default if the
     * current one isn't valid for the new model (see {@link withValidRamSize}), so that callers
     * that switch models don't end up with, say, a 48 KB Model 4. A size that both models share
     * (such as 32 KB going from Model III to Model I) is kept. Likewise switches to the lower case
     * character generator if the new model only had that one (see {@link withValidCGChip}).
     */
    public withModelType(modelType: ModelType): this {
        this.modelType = modelType;
        this.rom = getStockRom(this.modelType, this.basicLevel);
        this.withValidRamSize();
        this.withValidCGChip();
        return this;
    }

    /**
     * If the current model didn't have the original character generator (only the Model I did),
     * switch to the lower case one. Otherwise leave it alone.
     */
    public withValidCGChip(): this {
        if (this.modelType !== ModelType.MODEL1 && this.cgChip === CGChip.ORIGINAL) {
            this.cgChip = CGChip.LOWER_CASE;
        }
        return this;
    }

    /**
     * If the RAM size isn't one that the current model was sold with, set it to the model's
     * default. Otherwise leave it alone.
     */
    public withValidRamSize(): this {
        if (!getRamSizes(this.modelType).includes(this.ramSize)) {
            this.ramSize = getDefaultRamSize(this.modelType);
        }
        return this;
    }

    public withBasicLevel(basicLevel: BasicLevel): this {
        this.basicLevel = basicLevel;
        this.rom = getStockRom(this.modelType, this.basicLevel);
        return this;
    }

    public withCGChip(cgChip: CGChip): this {
        this.cgChip = cgChip;
        return this;
    }

    public withRamSize(ramSize: RamSize): this {
        this.ramSize = ramSize;
        return this;
    }

    public withDisplayType(displayType: DisplayType): this {
        this.displayType = displayType;
        return this;
    }

    public withPhosphor(phosphor: Phosphor): this {
        this.phosphor = phosphor;
        return this;
    }

    public withReflection(reflection: boolean): this {
        this.reflection = reflection;
        return this;
    }

    public withGrid(grid: boolean): this {
        this.grid = grid;
        return this;
    }

    public withBezel(bezel: boolean): this {
        this.bezel = bezel;
        return this;
    }

    /**
     * If specifying a custom ROM, call this after the model or BASIC level.
     */
    public withCustomRom(rom: Uint8Array | undefined): this {
        this.rom = rom === undefined ? getStockRom(this.modelType, this.basicLevel) : rom;
        return this;
    }

    public withPrinterModel(printerModel: PrinterModel): this {
        this.printerModel = printerModel;
        return this;
    }

    public withInkColor(inkColor: InkColor): this {
        this.inkColor = inkColor;
        return this;
    }
}

/**
 * Interface for objects that can be configured.
 */
export interface Configurable {
    getConfig(): Config;
    setConfig(config: Config): void;
}
