import {adjustColor, CSS_PREFIX, rgbToCss} from "./Utils.js";
import {BasicLevel, CGChip, Config, Configurable, DisplayType, InkColor, ModelType, Phosphor, PrinterModel, RamSize, getRamSizes} from "trs80-emulator";
import {assertNever} from "z80-base";
import {inkColorToRgb} from "./WebPrinter.js";

const gCssPrefix = CSS_PREFIX + "-settings-panel";
const gDrawerCssClass = gCssPrefix + "-drawer";
const gShownCssClass = gCssPrefix + "-shown";
const gClosingCssClass = gCssPrefix + "-closing";
const gLeftCssClass = gCssPrefix + "-left";
const gFlashCssClass = gCssPrefix + "-flash";
const gAcceptButtonColor = "#449944";

// The amber of the dot that marks a machine setting that changes when the user reboots.
const CHANGED_COLOR = "#e3a63c";

// Colors of the phosphor dots. These are the brightest entries of the color maps in p4.ts, green2.ts,
// and amber.ts, which is what a lit pixel looks like on screen.
const WHITE_PHOSPHOR_COLOR = "#ffffff";
const GREEN_PHOSPHOR_COLOR = "#8eff8e";
const AMBER_PHOSPHOR_COLOR = "#ffcc49";

const GLOBAL_CSS = `
.${gDrawerCssClass} {
    display: none;
    position: fixed;
    z-index: 2147483000;
    /* Override the user agent's styles for popovers. */
    margin: 0;
    border: 0;
    padding: 0;
    inset: 0 0 0 auto;
    width: 380px;
    height: 100%;
    max-height: none;
    box-sizing: border-box;
    overflow: hidden;

    flex-direction: column;
    background-color: #262626;
    color: #e6e6e6;
    font-family: system-ui, sans-serif;
    font-size: 14px;
    line-height: normal;
    box-shadow: -10px 0 30px rgba(0, 0, 0, .28);
    /* Where the drawer slides in from and out to. */
    --${gCssPrefix}-offscreen: translateX(100%);
}

.${gDrawerCssClass}.${gLeftCssClass} {
    inset: 0 auto 0 0;
    box-shadow: 10px 0 30px rgba(0, 0, 0, .28);
    --${gCssPrefix}-offscreen: translateX(-100%);
}

.${gDrawerCssClass}.${gShownCssClass} {
    display: flex;
    animation: ${gCssPrefix}-slide-in .15s ease-out;
}

/* Keep it on screen until the slide out is done. It can't be clicked meanwhile. */
.${gDrawerCssClass}.${gShownCssClass}.${gClosingCssClass} {
    animation: ${gCssPrefix}-slide-out .15s ease-in forwards;
    pointer-events: none;
}

@keyframes ${gCssPrefix}-slide-in {
    from { transform: var(--${gCssPrefix}-offscreen); }
}

@keyframes ${gCssPrefix}-slide-out {
    to { transform: var(--${gCssPrefix}-offscreen); }
}

/* Narrow windows get a bottom sheet instead of a side drawer. */
@media (max-width: 600px) {
    .${gDrawerCssClass},
    .${gDrawerCssClass}.${gLeftCssClass} {
        inset: auto 0 0 0;
        width: 100%;
        height: auto;
        max-height: 75vh;
        border-radius: 16px 16px 0 0;
        box-shadow: 0 -10px 30px rgba(0, 0, 0, .28);
        --${gCssPrefix}-offscreen: translateY(100%);
    }

    /* The decorative grabber bar. */
    .${gDrawerCssClass}::before {
        content: "";
        display: block;
        flex: none;
        width: 40px;
        height: 5px;
        margin: 8px auto 0 auto;
        border-radius: 3px;
        background-color: #555;
    }
}

@media (prefers-reduced-motion: reduce) {
    .${gDrawerCssClass}.${gShownCssClass},
    .${gDrawerCssClass}.${gShownCssClass}.${gClosingCssClass} {
        animation: none;
    }
}

.${gDrawerCssClass} [hidden] {
    display: none !important;
}

/* Undo what the host page's own button styles might set. The rules below set what we want, and
   each hover rule sets its own colors, since a page's hover rule (like my-trs-80's
   "button:hover:not(:disabled)") can outrank the drawer's plain rules. */
.${gDrawerCssClass} button {
    display: block;
    box-sizing: border-box;
    min-width: 0;
    min-height: 0;
    margin: 0;
    border-radius: 0;
    font: inherit;
    line-height: normal;
    letter-spacing: normal;
    text-transform: none;
    box-shadow: none;
    transition: none;
}

.${gDrawerCssClass} button:disabled {
    opacity: 1;
}

.${gDrawerCssClass} button:focus-visible {
    outline: 2px solid #6fa8ff;
    outline-offset: 2px;
}

.${gDrawerCssClass} .${gCssPrefix}-header {
    flex: none;
    box-sizing: border-box;
    height: 64px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 10px 0 24px;
    border-bottom: 1px solid #3a3a3a;
}

.${gDrawerCssClass} .${gCssPrefix}-title {
    margin: 0;
    font-size: 18px;
    font-weight: 600;
    color: #f2f2f2;
}

.${gDrawerCssClass} .${gCssPrefix}-close {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
    border-radius: 8px;
    background-color: transparent;
    color: #e0e0e0;
    cursor: pointer;
}

.${gDrawerCssClass} .${gCssPrefix}-close:hover:not(:disabled) {
    background-color: #383838;
    color: #e0e0e0;
}

.${gDrawerCssClass} .${gCssPrefix}-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 8px 24px 24px 24px;
}

.${gDrawerCssClass} .${gCssPrefix}-section {
    padding-top: 12px;
}

.${gDrawerCssClass} .${gCssPrefix}-section + .${gCssPrefix}-section {
    margin-top: 20px;
    padding-top: 20px;
    border-top: 1px solid #3a3a3a;
}

.${gDrawerCssClass} .${gCssPrefix}-section-title {
    margin: 0;
    font-size: 12px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: .1em;
    color: #b5b5b5;
}

.${gDrawerCssClass} .${gCssPrefix}-rows {
    display: flex;
    flex-direction: column;
    gap: 12px;
    margin-top: 16px;
}

.${gDrawerCssClass} .${gCssPrefix}-row {
    display: flex;
    align-items: center;
    gap: 12px;
}

.${gDrawerCssClass} .${gCssPrefix}-label {
    position: relative;
    flex: none;
    width: 92px;
    font-size: 14px;
    color: #d0d0d0;
}

.${gDrawerCssClass} .${gCssPrefix}-dot {
    display: inline-block;
    width: 7px;
    height: 7px;
    margin-left: 6px;
    border-radius: 50%;
    background-color: ${CHANGED_COLOR};
    vertical-align: middle;
}

/* Visible to screen readers only. */
.${gDrawerCssClass} .${gCssPrefix}-vh {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
}

/* The segmented controls. */
.${gDrawerCssClass} .${gCssPrefix}-seg {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    gap: 2px;
    padding: 3px;
    border-radius: 8px;
    background-color: #383838;
}

.${gDrawerCssClass} .${gCssPrefix}-seg button {
    flex: 1 1 0;
    min-width: 0;
    height: 38px;
    padding: 0 4px;
    border: 0;
    border-radius: 6px;
    background-color: transparent;
    color: #e0e0e0;
    font-size: 13px;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: pointer;
}

.${gDrawerCssClass} .${gCssPrefix}-seg button:hover:not(:disabled):not([aria-pressed=true]) {
    background-color: #4a4a4a;
    color: #e0e0e0;
}

.${gDrawerCssClass} .${gCssPrefix}-seg button:disabled {
    color: #707070;
    cursor: default;
}

.${gDrawerCssClass} .${gCssPrefix}-seg button[aria-pressed=true] {
    background-color: #ececec;
    color: #1a1a1a;
    box-shadow: 0 1px 2px rgba(0, 0, 0, .35);
}

.${gDrawerCssClass} .${gCssPrefix}-seg button[aria-pressed=true]:hover:not(:disabled) {
    background-color: #f8f8f8;
    color: #1a1a1a;
}

/* The phosphor buttons. */
.${gDrawerCssClass} .${gCssPrefix}-phosphors {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    gap: 8px;
}

.${gDrawerCssClass} .${gCssPrefix}-phosphors button {
    flex: 1 1 0;
    min-width: 0;
    height: 44px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 0 4px;
    border: 2px solid transparent;
    border-radius: 8px;
    background-color: #333;
    color: #e0e0e0;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
}

.${gDrawerCssClass} .${gCssPrefix}-phosphors button:hover:not(:disabled):not([aria-pressed=true]) {
    border-color: transparent;
    background-color: #3d3d3d;
    color: #e0e0e0;
}

.${gDrawerCssClass} .${gCssPrefix}-phosphors button[aria-pressed=true]:hover:not(:disabled) {
    border-color: #ececec;
    color: #e0e0e0;
}

.${gDrawerCssClass} .${gCssPrefix}-phosphors button:disabled {
    color: #707070;
    cursor: default;
}

.${gDrawerCssClass} .${gCssPrefix}-phosphors button[aria-pressed=true] {
    background-color: #444;
    border-color: #ececec;
}

.${gDrawerCssClass} .${gCssPrefix}-swatch {
    flex: none;
    width: 12px;
    height: 12px;
    border-radius: 50%;
}

/* The ink color buttons. */
.${gDrawerCssClass} .${gCssPrefix}-inks {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    gap: 4px;
}

.${gDrawerCssClass} .${gCssPrefix}-inks button {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
    border-radius: 8px;
    background-color: transparent;
    cursor: pointer;
}

.${gDrawerCssClass} .${gCssPrefix}-inks .${gCssPrefix}-circle {
    display: block;
    width: 28px;
    height: 28px;
    border-radius: 50%;
}

.${gDrawerCssClass} .${gCssPrefix}-inks button[aria-pressed=true] .${gCssPrefix}-circle {
    box-shadow: 0 0 0 2px #262626, 0 0 0 4px #ececec;
}

/* The on/off switches. The whole row is the button. */
.${gDrawerCssClass} .${gCssPrefix}-switch {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    width: 100%;
    min-height: 44px;
    padding: 0;
    border: 0;
    background-color: transparent;
    color: inherit;
    font-size: 14px;
    text-align: left;
    cursor: pointer;
}

.${gDrawerCssClass} .${gCssPrefix}-switch:hover:not(:disabled) {
    color: inherit;
}

.${gDrawerCssClass} .${gCssPrefix}-switch:disabled {
    opacity: .5;
    cursor: default;
}

.${gDrawerCssClass} .${gCssPrefix}-switch-label {
    display: inline;
    color: #e6e6e6;
}

.${gDrawerCssClass} .${gCssPrefix}-switch-hint {
    display: block;
    margin-top: 2px;
    font-size: 12px;
    color: #a0a0a0;
}

.${gDrawerCssClass} .${gCssPrefix}-track {
    flex: none;
    position: relative;
    width: 44px;
    height: 26px;
    border-radius: 13px;
    background-color: #555;
    transition: background-color .15s ease-in-out;
}

.${gDrawerCssClass} .${gCssPrefix}-knob {
    position: absolute;
    top: 3px;
    left: 3px;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background-color: #fff;
    transition: transform .15s ease-in-out;
}

.${gDrawerCssClass} .${gCssPrefix}-switch[aria-checked=true] .${gCssPrefix}-track {
    background-color: #4c8f4c;
}

.${gDrawerCssClass} .${gCssPrefix}-switch[aria-checked=true] .${gCssPrefix}-knob {
    transform: translateX(18px);
}

/* Briefly ring an option that changed on its own because of what the user clicked. */
.${gDrawerCssClass} .${gFlashCssClass} {
    animation: ${gFlashCssClass} 0.8s ease-out;
}

/* The dark gap keeps the ring apart from a selected button, which is light gray. */
@keyframes ${gFlashCssClass} {
    from { box-shadow: 0 0 0 2px #262626, 0 0 0 4px #ececec; }
    to { box-shadow: 0 0 0 2px transparent, 0 0 0 4px transparent; }
}

/* The Machine section's Revert and Reboot buttons. */
.${gDrawerCssClass} .${gCssPrefix}-actions {
    display: flex;
    gap: 10px;
    margin-top: 16px;
}

.${gDrawerCssClass} .${gCssPrefix}-actions button {
    flex: 1 1 0;
    height: 44px;
    border-radius: 8px;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
}

.${gDrawerCssClass} .${gCssPrefix}-actions button:disabled {
    cursor: default;
}

.${gDrawerCssClass} .${gCssPrefix}-revert {
    border: 1px solid #707070;
    background-color: transparent;
    color: #e6e6e6;
}

.${gDrawerCssClass} .${gCssPrefix}-revert:hover:not(:disabled) {
    border-color: #707070;
    background-color: #333;
    color: #e6e6e6;
}

.${gDrawerCssClass} .${gCssPrefix}-reboot {
    border: 1px solid #b4472f;
    background-color: #b4472f;
    color: #fff;
}

.${gDrawerCssClass} .${gCssPrefix}-reboot:hover:not(:disabled) {
    border-color: #9f3f2a;
    background-color: #9f3f2a;
    color: #fff;
}

.${gDrawerCssClass} .${gCssPrefix}-revert:disabled {
    border-color: #444;
    color: #666;
}

.${gDrawerCssClass} .${gCssPrefix}-reboot:disabled {
    border-color: #383838;
    background-color: #383838;
    color: #707070;
}
`;

// An inline stroke icon of an X.
const CLOSE_ICON = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="20" height="20" fill="none"
     stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
    <path d="M5 5L19 19M19 5L5 19"/>
</svg>
`;

/**
 * Which sections and options a settings panel shows, and where its drawer opens.
 */
export interface SettingsPanelOptions {
    /** Model, Basic, Characters, and RAM. These are staged until the user reboots. */
    machine?: boolean;
    /** Look, Phosphor, and the Show switches. These apply immediately. */
    display?: boolean;
    /** Printer model and ink. These apply immediately. */
    printer?: boolean;
    /** Whether the Display section offers "Show Bezel" (the app can draw a bezel). */
    bezel?: boolean;
    /** Which side of the window the drawer opens from. Defaults to the right. */
    side?: "left" | "right";
}

/**
 * An option in the settings screen, like a specific model or RAM amount.
 */
interface Option {
    label: string;
    value: any;
    /**
     * A CSS color to show on the option's button, for options (like a phosphor or an ink) that have one.
     */
    color?: string;
}

/**
 * How an option block is drawn.
 */
enum RowStyle {
    /** A segmented control with a text button for each option. */
    SEGMENTED,
    /** Separate buttons, each with a dot of the option's color. */
    PHOSPHOR,
    /** Round color swatches. */
    INK,
    /** An on/off switch. The block has one option, whose value is true. */
    SWITCH,
}

/**
 * A block of options that are mutually exclusive, like all the models.
 */
interface OptionBlock<T> {
    title: string;
    style: RowStyle;
    /**
     * Smaller text to show with the title (for switches).
     */
    hint?: string;
    /**
     * Whether the option should be checked, based on this config.
     */
    isChecked: (value: T, config: Config) => boolean;
    /**
     * Return a modified config, given that this option was selected by the user.
     */
    updateConfig: (value: T, config: Config) => Config;
    /**
     * Whether to show this option at all for this config. It's for options that can't apply
     * whatever else the user changes (like RAM sizes the model never had), which are hidden
     * rather than grayed out.
     */
    isAvailable?: (value: T, config: Config) => boolean;
    options: Option[];
}

/**
 * A group of option blocks under one heading.
 */
interface Section {
    title: string;
    /**
     * Whether choices apply to the machine at once, rather than being staged until the user reboots.
     */
    immediate: boolean;
    blocks: OptionBlock<any>[];
}

/**
 * An option that's currently displayed to the user.
 */
class DisplayedOption {
    public readonly button: HTMLButtonElement;
    public readonly block: DisplayedBlock;
    public readonly option: Option;

    constructor(button: HTMLButtonElement, block: DisplayedBlock, option: Option) {
        this.button = button;
        this.block = block;
        this.option = option;
    }
}

/**
 * An option block that's currently displayed to the user.
 */
class DisplayedBlock {
    public readonly block: OptionBlock<any>;
    public readonly immediate: boolean;
    /** The dot after the label that shows that the block's selection differs from the machine's. */
    public readonly changedDot: HTMLElement;
    /** Text for screen readers that goes with the dot. */
    public readonly changedText: HTMLElement;
    public readonly options: DisplayedOption[] = [];

    constructor(block: OptionBlock<any>, immediate: boolean, changedDot: HTMLElement, changedText: HTMLElement) {
        this.block = block;
        this.immediate = immediate;
        this.changedDot = changedDot;
        this.changedText = changedText;
    }
}

/**
 * Make a block of options that is a switch for a boolean setting.
 */
function makeSwitchBlock(title: string, hint: string | undefined, isChecked: (config: Config) => boolean,
                         updateConfig: (value: boolean, config: Config) => Config): OptionBlock<boolean> {

    return {
        title,
        style: RowStyle.SWITCH,
        ...(hint !== undefined ? {hint} : {}),
        isChecked: (value: boolean, config: Config) => value === isChecked(config),
        updateConfig,
        options: [
            {
                label: title,
                value: true,
            },
        ],
    };
}

/**
 * The options that need a reboot.
 */
const MACHINE_OPTION_BLOCKS: OptionBlock<any>[] = [
    {
        title: "Model",
        style: RowStyle.SEGMENTED,
        isChecked: (modelType: ModelType, config: Config) => modelType === config.modelType,
        updateConfig: (modelType: ModelType, config: Config) => {
            const builder = config.edit().withModelType(modelType);
            if (modelType !== ModelType.MODEL1) {
                // The Model III and 4 only had the lower case character generator. Set it so that
                // these models are always selectable, whatever the Model I was set to.
                // (withModelType() likewise moves the RAM to a size the new model had.)
                builder.withCGChip(CGChip.LOWER_CASE);
            }
            return builder.build();
        },
        options: [
            {
                label: "Model I",
                value: ModelType.MODEL1,
            },
            {
                label: "Model III",
                value: ModelType.MODEL3,
            },
            {
                label: "Model 4",
                value: ModelType.MODEL4,
            },
        ]
    },
    {
        title: "Basic",
        style: RowStyle.SEGMENTED,
        isChecked: (basicLevel: BasicLevel, config: Config) => basicLevel === config.basicLevel,
        updateConfig: (basicLevel: BasicLevel, config: Config) => config.edit().withBasicLevel(basicLevel).build(),
        options: [
            {
                label: "Level 1",
                value: BasicLevel.LEVEL1,
            },
            {
                label: "Level 2",
                value: BasicLevel.LEVEL2,
            },
            {
                label: "Compiled",
                value: BasicLevel.COMPILED,
            },
        ]
    },
    {
        title: "Characters",
        style: RowStyle.SEGMENTED,
        isChecked: (cgChip: CGChip, config: Config) => cgChip === config.cgChip,
        updateConfig: (cgChip: CGChip, config: Config) => config.edit().withCGChip(cgChip).build(),
        options: [
            {
                label: "Original",
                value: CGChip.ORIGINAL,
            },
            {
                label: "Lower Case",
                value: CGChip.LOWER_CASE,
            },
        ]
    },
    {
        title: "RAM",
        style: RowStyle.SEGMENTED,
        isChecked: (ramSize: RamSize, config: Config) => ramSize === config.ramSize,
        updateConfig: (ramSize: RamSize, config: Config) => config.edit().withRamSize(ramSize).build(),
        isAvailable: (ramSize: RamSize, config: Config) => getRamSizes(config.modelType).includes(ramSize),
        options: [
            {
                label: "4 kB",
                value: RamSize.RAM_4_KB,
            },
            {
                label: "16 kB",
                value: RamSize.RAM_16_KB,
            },
            {
                label: "32 kB",
                value: RamSize.RAM_32_KB,
            },
            {
                label: "48 kB",
                value: RamSize.RAM_48_KB,
            },
            {
                label: "64 kB",
                value: RamSize.RAM_64_KB,
            },
            {
                label: "128 kB",
                value: RamSize.RAM_128_KB,
            },
        ]
    },
];

/**
 * The display options that aren't switches.
 */
const DISPLAY_OPTION_BLOCKS: OptionBlock<any>[] = [
    {
        title: "Look",
        style: RowStyle.SEGMENTED,
        isChecked: (displayType: DisplayType, config: Config) => displayType === config.displayType,
        updateConfig: (displayType: DisplayType, config: Config) => config.edit().withDisplayType(displayType).build(),
        options: [
            {
                label: "Simple",
                value: DisplayType.SIMPLE,
            },
            {
                label: "Authentic",
                value: DisplayType.AUTHENTIC,
            },
        ]
    },
    {
        title: "Phosphor",
        style: RowStyle.PHOSPHOR,
        isChecked: (phosphor: Phosphor, config: Config) => phosphor === config.phosphor,
        updateConfig: (phosphor: Phosphor, config: Config) => config.edit().withPhosphor(phosphor).build(),
        options: [
            {
                label: "White",
                value: Phosphor.WHITE,
                color: WHITE_PHOSPHOR_COLOR,
            },
            {
                label: "Green",
                value: Phosphor.GREEN,
                color: GREEN_PHOSPHOR_COLOR,
            },
            {
                label: "Amber",
                value: Phosphor.AMBER,
                color: AMBER_PHOSPHOR_COLOR,
            },
        ]
    },
];

// The display switches. The bezel is only offered by apps that can draw one.
const BEZEL_OPTION_BLOCK = makeSwitchBlock("Show Bezel", undefined,
    config => config.bezel,
    (bezel, config) => config.edit().withBezel(bezel).build());
const GRID_OPTION_BLOCK = makeSwitchBlock("Show Design Grid", undefined,
    config => config.grid,
    (grid, config) => config.edit().withGrid(grid).build());
const REFLECTION_OPTION_BLOCK = makeSwitchBlock("Show Reflection", "Uses your camera. Authentic look only.",
    config => config.reflection,
    (reflection, config) => config.edit().withReflection(reflection).build());

/**
 * The printer options.
 */
const PRINTER_OPTION_BLOCKS: OptionBlock<any>[] = [
    {
        title: "Model",
        style: RowStyle.SEGMENTED,
        isChecked: (printerModel: PrinterModel, config: Config) => printerModel === config.printerModel,
        updateConfig: (printerModel: PrinterModel, config: Config) => config.edit().withPrinterModel(printerModel).build(),
        options: [
            {
                label: "Epson MX-80",
                value: PrinterModel.EPSON_MX_80,
            },
            {
                label: "FP-215",
                value: PrinterModel.FP_215,
            },
        ]
    },
    {
        title: "Ink",
        style: RowStyle.INK,
        isChecked: (inkColor: InkColor, config: Config) => inkColor === config.inkColor,
        updateConfig: (inkColor: InkColor, config: Config) => config.edit().withInkColor(inkColor).build(),
        options: [
            {
                label: "Black",
                value: InkColor.BLACK,
                color: rgbToCss(adjustColor(inkColorToRgb(InkColor.BLACK), 0.8)),
            },
            {
                label: "Red",
                value: InkColor.RED,
                color: rgbToCss(adjustColor(inkColorToRgb(InkColor.RED), 0.8)),
            },
            {
                label: "Blue",
                value: InkColor.BLUE,
                color: rgbToCss(adjustColor(inkColorToRgb(InkColor.BLUE), 0.8)),
            },
            {
                label: "Green",
                value: InkColor.GREEN,
                // Cheat and use the green from the OK button so that the two greens don't clash.
                color: gAcceptButtonColor,
            },
        ]
    },
];

/**
 * Make an element with an optional class name and text. The class name gets our prefix, so that
 * the host page's own styles (which often use names like "row" or "body") can't reach the drawer.
 */
function makeElement<K extends keyof HTMLElementTagNameMap>(tagName: K, className?: string,
                                                            text?: string): HTMLElementTagNameMap[K] {

    const node = document.createElement(tagName);
    if (className !== undefined) {
        node.className = gCssPrefix + "-" + className;
    }
    if (text !== undefined) {
        node.textContent = text;
    }
    return node;
}

// Counter to give each row label a unique ID.
let gNextLabelId = 1;

// The one drawer shared by all settings panels on the page, created when first needed.
let gDrawer: HTMLElement | undefined = undefined;

// The settings panel whose contents are in the drawer, if the drawer is open.
let gOwner: SettingsPanel | undefined = undefined;

// Counts closings, so that a drawer that's reopened while it slides out isn't then hidden.
let gCloseCount = 0;

/**
 * Get the shared drawer, making it on the first call.
 */
function getDrawer(): HTMLElement {
    if (gDrawer === undefined) {
        const drawer = document.createElement("aside");
        drawer.classList.add(gDrawerCssClass);
        drawer.setAttribute("popover", "manual");
        drawer.setAttribute("aria-label", "Settings");
        document.body.appendChild(drawer);
        gDrawer = drawer;

        // Close on Esc, when the focus is in the drawer. (Elsewhere it's the emulator's, which uses it
        // for Break.) We listen on the body instead of the document because some pages stop
        // propagation at the body.
        document.body.addEventListener("keydown", event => {
            const inDrawer = event.target instanceof Node && drawer.contains(event.target);
            if (gOwner !== undefined && inDrawer && event.key === "Escape" &&
                !event.metaKey && !event.shiftKey && !event.altKey && !event.ctrlKey) {

                event.preventDefault();
                // Keep page-level handlers (like a library panel that closes on Esc) from also seeing it.
                event.stopPropagation();
                gOwner.close();
            }
        });
    }

    return gDrawer;
}

/**
 * A controller for the settings drawer, which slides in from the side of the window. Only one
 * drawer exists per page, and it shows the settings of whichever panel opened it last.
 */
export class SettingsPanel {
    private onOpen: (() => void) | undefined;
    private onClose: (() => void) | undefined;
    private readonly configurable: Configurable;
    private readonly options: SettingsPanelOptions;
    private readonly displayedBlocks: DisplayedBlock[] = [];
    private staged: Config;
    private closeButton: HTMLButtonElement | undefined;
    private revertButton: HTMLButtonElement | undefined;
    private rebootButton: HTMLButtonElement | undefined;

    /**
     * @param configurable what to configure.
     * @param options which sections to show and where to open.
     */
    constructor(configurable: Configurable, options: SettingsPanelOptions) {
        this.configurable = configurable;
        this.options = options;
        this.staged = configurable.getConfig();

        // Make global CSS if necessary.
        SettingsPanel.configureStyle();
    }

    /**
     * Open the settings drawer with this panel's settings, closing whatever other panel owns it.
     */
    public open(): void {
        if (gOwner === this) {
            return;
        }

        if (gOwner !== undefined) {
            gOwner.close();
        }

        const drawer = getDrawer();
        this.staged = this.configurable.getConfig();
        this.buildContents(drawer);
        drawer.classList.toggle(gLeftCssClass, this.options.side === "left");

        // If it's still sliding out, keep it from being hidden when that's done, and slide it back in.
        gCloseCount += 1;
        drawer.classList.remove(gClosingCssClass);
        drawer.classList.add(gShownCssClass);
        // Old browsers don't have popovers. The CSS class is enough to show the drawer there.
        if (typeof drawer.showPopover === "function") {
            const alreadyShowing = drawer.matches(":popover-open");
            if (!alreadyShowing) {
                drawer.showPopover();
            }
        }
        gOwner = this;

        this.closeButton?.focus();

        if (this.onOpen !== undefined) {
            this.onOpen();
        }
    }

    /**
     * Close the settings drawer if this panel has it open. Changes that haven't been rebooted are discarded.
     * The panel counts as closed right away, while the drawer slides out.
     */
    public close(): void {
        if (gOwner !== this || gDrawer === undefined) {
            return;
        }

        const drawer = gDrawer;
        gOwner = undefined;
        SettingsPanel.slideOut(drawer);
        this.staged = this.configurable.getConfig();

        // Return focus to the page. (The IDE's emulator only takes keys when the body has focus.)
        const activeElement = document.activeElement;
        if (activeElement instanceof HTMLElement && drawer.contains(activeElement)) {
            activeElement.blur();
        }

        if (this.onClose !== undefined) {
            this.onClose();
        }
    }

    /**
     * Slide the drawer out, then hide it, unless it's reopened before the slide is done. With no
     * animation (the user prefers reduced motion), it's hidden right away.
     */
    private static slideOut(drawer: HTMLElement): void {
        gCloseCount += 1;
        const closeCount = gCloseCount;
        drawer.classList.add(gClosingCssClass);

        const hide = (): void => {
            if (closeCount !== gCloseCount) {
                // Reopened meanwhile, or already hidden.
                return;
            }
            gCloseCount += 1;
            drawer.classList.remove(gShownCssClass, gClosingCssClass);
            if (typeof drawer.hidePopover === "function") {
                drawer.hidePopover();
            }
        };

        // An animation is canceled (and its promise rejected) if the drawer is reopened mid-slide.
        const animations = drawer.getAnimations().map(animation => animation.finished);
        Promise.all(animations).then(hide, () => undefined);

        // Animations don't run while the page isn't drawn (as in a background tab), so don't count on it.
        window.setTimeout(hide, 500);
    }

    /**
     * Open the drawer if it's closed, and close it if this panel has it open.
     */
    public toggle(): void {
        if (this.isOpen()) {
            this.close();
        } else {
            this.open();
        }
    }

    /**
     * Whether this panel owns the open drawer.
     */
    public isOpen(): boolean {
        return gOwner === this;
    }

    /**
     * Whether the keyboard focus is in this panel's drawer, so that keys should go to the drawer
     * rather than to the emulator. The drawer isn't modal: clicking the page (like the emulator's
     * screen) moves the focus out of it, and the emulator gets keys again with the drawer still open.
     */
    public hasKeyboardFocus(): boolean {
        const activeElement = document.activeElement;
        return this.isOpen() && gDrawer !== undefined && activeElement !== null && gDrawer.contains(activeElement);
    }

    /**
     * Add a function to call after the panel opens. Is called after already-registered functions.
     */
    public addOnOpen(onOpen: () => void): void {
        const oldOnOpen = this.onOpen;
        this.onOpen = () => {
            oldOnOpen?.();
            onOpen();
        };
    }

    /**
     * Add a function to call after the panel closes. Is called after already-registered functions.
     */
    public addOnClose(onClose: () => void): void {
        const oldOnClose = this.onClose;
        this.onClose = () => {
            oldOnClose?.();
            onClose();
        };
    }

    /**
     * Get the sections that this panel shows.
     */
    private getSections(): Section[] {
        const sections: Section[] = [];

        if (this.options.machine === true) {
            sections.push({
                title: "Machine",
                immediate: false,
                blocks: MACHINE_OPTION_BLOCKS,
            });
        }

        if (this.options.display === true) {
            const blocks = [...DISPLAY_OPTION_BLOCKS];
            if (this.options.bezel === true) {
                blocks.push(BEZEL_OPTION_BLOCK);
            }
            blocks.push(GRID_OPTION_BLOCK, REFLECTION_OPTION_BLOCK);
            sections.push({
                title: "Display",
                immediate: true,
                blocks,
            });
        }

        if (this.options.printer === true) {
            sections.push({
                title: "Printer",
                immediate: true,
                blocks: PRINTER_OPTION_BLOCKS,
            });
        }

        return sections;
    }

    /**
     * Replace the contents of the drawer with this panel's header and sections.
     */
    private buildContents(drawer: HTMLElement): void {
        this.displayedBlocks.length = 0;

        const header = makeElement("header", "header");
        header.appendChild(makeElement("h2", "title", "Settings"));
        const closeButton = makeElement("button", "close");
        closeButton.type = "button";
        closeButton.setAttribute("aria-label", "Close settings");
        closeButton.innerHTML = CLOSE_ICON;
        closeButton.addEventListener("click", () => this.close());
        header.appendChild(closeButton);
        this.closeButton = closeButton;

        this.revertButton = undefined;
        this.rebootButton = undefined;
        const body = makeElement("div", "body");
        for (const section of this.getSections()) {
            body.appendChild(this.buildSection(section));
        }

        drawer.replaceChildren(header, body);
        this.refresh();
    }

    /**
     * Make the node for a section. A section whose changes wait for a reboot ends with
     * the Revert and Reboot buttons.
     */
    private buildSection(section: Section): HTMLElement {
        const node = makeElement("section", "section");
        node.appendChild(makeElement("h3", "section-title", section.title));

        const rows = makeElement("div", "rows");
        node.appendChild(rows);
        for (const block of section.blocks) {
            rows.appendChild(this.buildBlock(block, section.immediate));
        }

        if (!section.immediate) {
            node.appendChild(this.buildRebootButtons());
        }

        return node;
    }

    /**
     * Make the row for one block of options.
     */
    private buildBlock(block: OptionBlock<any>, immediate: boolean): HTMLElement {
        const changedDot = makeElement("span", "dot");
        changedDot.setAttribute("aria-hidden", "true");
        const changedText = makeElement("span", "vh", " (changed)");
        const displayedBlock = new DisplayedBlock(block, immediate, changedDot, changedText);
        this.displayedBlocks.push(displayedBlock);

        const style = block.style;
        switch (style) {
            case RowStyle.SWITCH: {
                const option = block.options[0];
                const button = makeElement("button", "switch");
                button.type = "button";
                button.setAttribute("role", "switch");

                const text = makeElement("span");
                text.appendChild(makeElement("span", "switch-label", block.title));
                text.appendChild(changedDot);
                text.appendChild(changedText);
                if (block.hint !== undefined) {
                    text.appendChild(makeElement("span", "switch-hint", block.hint));
                }
                const track = makeElement("span", "track");
                track.appendChild(makeElement("span", "knob"));
                button.append(text, track);

                this.addDisplayedOption(displayedBlock, button, option);
                return button;
            }

            case RowStyle.SEGMENTED:
            case RowStyle.PHOSPHOR:
            case RowStyle.INK: {
                const labelId = gCssPrefix + "-label-" + block.title.toLowerCase().replace(/\W+/g, "-") +
                    "-" + gNextLabelId++;
                const row = makeElement("div", "row");
                const label = makeElement("span", "label");
                label.id = labelId;
                label.appendChild(document.createTextNode(block.title));
                label.appendChild(changedDot);
                label.appendChild(changedText);
                row.appendChild(label);

                const group = makeElement("div", SettingsPanel.groupClassName(style));
                group.setAttribute("role", "group");
                group.setAttribute("aria-labelledby", labelId);
                row.appendChild(group);

                for (const option of block.options) {
                    const button = makeElement("button");
                    button.type = "button";
                    switch (style) {
                        case RowStyle.SEGMENTED:
                            button.textContent = option.label;
                            break;

                        case RowStyle.PHOSPHOR: {
                            const swatch = makeElement("span", "swatch");
                            if (option.color !== undefined) {
                                swatch.style.backgroundColor = option.color;
                            }
                            button.append(swatch, option.label);
                            break;
                        }

                        case RowStyle.INK: {
                            button.setAttribute("aria-label", option.label);
                            const circle = makeElement("span", "circle");
                            if (option.color !== undefined) {
                                circle.style.backgroundColor = option.color;
                            }
                            button.appendChild(circle);
                            break;
                        }

                        default:
                            assertNever(style);
                    }
                    group.appendChild(button);
                    this.addDisplayedOption(displayedBlock, button, option);
                }

                return row;
            }

            default:
                assertNever(style);
        }
    }

    /**
     * Get the CSS class for the container of the buttons of a block with the given style.
     */
    private static groupClassName(style: RowStyle): string {
        switch (style) {
            case RowStyle.SEGMENTED:
                return "seg";

            case RowStyle.PHOSPHOR:
                return "phosphors";

            case RowStyle.INK:
                return "inks";

            case RowStyle.SWITCH:
                return "switches";

            default:
                assertNever(style);
        }
    }

    /**
     * Register a button as showing an option, and listen for clicks on it.
     */
    private addDisplayedOption(displayedBlock: DisplayedBlock, button: HTMLButtonElement, option: Option): void {
        const displayedOption = new DisplayedOption(button, displayedBlock, option);
        displayedBlock.options.push(displayedOption);
        button.addEventListener("click", () => this.optionClicked(displayedOption));
    }

    /**
     * Make the Revert and Reboot buttons, which are disabled until a setting needs a reboot.
     */
    private buildRebootButtons(): HTMLElement {
        const buttons = makeElement("div", "actions");
        const revertButton = makeElement("button", "revert", "Revert");
        revertButton.type = "button";
        revertButton.addEventListener("click", () => {
            this.staged = this.configurable.getConfig();
            this.refresh();
            this.closeButton?.focus();
        });
        const rebootButton = makeElement("button", "reboot", "Reboot");
        rebootButton.type = "button";
        rebootButton.addEventListener("click", () => {
            this.configurable.setConfig(this.staged);
            // The user is probably done, and wants to see the machine boot.
            this.close();
        });
        buttons.append(revertButton, rebootButton);

        this.revertButton = revertButton;
        this.rebootButton = rebootButton;
        return buttons;
    }

    /**
     * Get the value that clicking the option would select, given the config. For a switch that's the
     * opposite of the current state.
     */
    private static valueToSelect(displayedOption: DisplayedOption, config: Config): any {
        const block = displayedOption.block.block;
        const style = block.style;
        switch (style) {
            case RowStyle.SEGMENTED:
            case RowStyle.PHOSPHOR:
            case RowStyle.INK:
                return displayedOption.option.value;

            case RowStyle.SWITCH:
                return !block.isChecked(true, config);

            default:
                assertNever(style);
        }
    }

    /**
     * Get the option that's selected in the block for the config, if any. (A switch that's off has none.)
     */
    private static selectedOption(displayedBlock: DisplayedBlock, config: Config): DisplayedOption | undefined {
        return displayedBlock.options.find(displayedOption =>
            displayedBlock.block.isChecked(displayedOption.option.value, config));
    }

    /**
     * Handle the user clicking an option. Its side effects on other settings (such as selecting the
     * Model III resetting the character generator) are applied by the block, and other blocks'
     * buttons are updated to match.
     */
    private optionClicked(clicked: DisplayedOption): void {
        const displayedBlock = clicked.block;
        const block = displayedBlock.block;
        const value = SettingsPanel.valueToSelect(clicked, this.staged);

        // Note which option is selected in each block, to see which blocks change on their own.
        const oldSelected = new Map<DisplayedBlock, DisplayedOption | undefined>();
        for (const otherBlock of this.displayedBlocks) {
            oldSelected.set(otherBlock, SettingsPanel.selectedOption(otherBlock, this.staged));
        }

        if (displayedBlock.immediate) {
            // Apply to the machine right away, and keep the staged config in step with it.
            this.configurable.setConfig(block.updateConfig(value, this.configurable.getConfig()));
        }
        this.staged = block.updateConfig(value, this.staged);

        this.refresh();

        // Flash the new choice in every other block that moved, so the user sees it.
        for (const otherBlock of this.displayedBlocks) {
            const newSelected = SettingsPanel.selectedOption(otherBlock, this.staged);
            if (otherBlock !== displayedBlock && newSelected !== undefined &&
                newSelected !== oldSelected.get(otherBlock)) {

                SettingsPanel.flash(newSelected.button);
            }
        }
    }

    /**
     * Briefly ring the button, restarting the animation if it's already running.
     */
    private static flash(button: HTMLElement): void {
        button.classList.remove(gFlashCssClass);
        // Force a reflow so that adding the class again restarts the animation.
        void button.offsetWidth;
        button.classList.add(gFlashCssClass);
        button.addEventListener("animationend", () => button.classList.remove(gFlashCssClass), {once: true});
    }

    /**
     * Update the buttons, change dots, and Revert and Reboot buttons from the staged config.
     */
    private refresh(): void {
        const liveConfig = this.configurable.getConfig();
        const staged = this.staged;

        for (const displayedBlock of this.displayedBlocks) {
            const block = displayedBlock.block;

            for (const displayedOption of displayedBlock.options) {
                const option = displayedOption.option;
                const button = displayedOption.button;

                const isAvailable = block.isAvailable;
                button.hidden = isAvailable !== undefined && !isAvailable(option.value, staged);

                const checked = block.isChecked(option.value, staged);
                const style = block.style;
                switch (style) {
                    case RowStyle.SEGMENTED:
                    case RowStyle.PHOSPHOR:
                    case RowStyle.INK:
                        button.setAttribute("aria-pressed", String(checked));
                        break;

                    case RowStyle.SWITCH:
                        button.setAttribute("aria-checked", String(checked));
                        break;

                    default:
                        assertNever(style);
                }

                const value = SettingsPanel.valueToSelect(displayedOption, staged);
                button.disabled = !block.updateConfig(value, staged).isValid();
            }

            const liveSelected = SettingsPanel.selectedOption(displayedBlock, liveConfig);
            const stagedSelected = SettingsPanel.selectedOption(displayedBlock, staged);
            const changed = liveSelected !== stagedSelected;
            displayedBlock.changedDot.hidden = !changed;
            displayedBlock.changedText.hidden = !changed;
        }

        const needsReboot = staged.needsReboot(liveConfig);
        if (this.revertButton !== undefined) {
            this.revertButton.disabled = !needsReboot;
        }
        if (this.rebootButton !== undefined) {
            this.rebootButton.disabled = !needsReboot;
        }
    }

    /**
     * Make a global stylesheet for all TRS-80 emulators on this page.
     */
    private static configureStyle(): void {
        const styleId = gCssPrefix;
        if (document.getElementById(styleId) !== null) {
            // Already created.
            return;
        }

        const node = document.createElement("style");
        node.id = styleId;
        node.innerHTML = GLOBAL_CSS;
        document.head.appendChild(node);
    }
}
