import {assertNever, hi, lo, toHex, toHexByte, toHexWord, word} from "z80-base";
import {Hal, Z80, Z80State} from "z80-emulator";
import {CassettePlayer} from "./CassettePlayer.js";
import {
    Keyboard,
    TRS80_MODEL_1_AND_3_KEYBOARD_BEGIN,
    TRS80_MODEL_1_AND_3_KEYBOARD_END,
    TRS80_MODEL_4_KEYBOARD_BEGIN,
    TRS80_MODEL_4_KEYBOARD_END
} from "./Keyboard.js";
import {ScreenMode, Trs80Screen, Trs80ScreenState} from "./Trs80Screen.js";
import {Config, Configurable, ModelType} from "./Config.js";
import {modelTypeToNumber} from "./ModelType.js";
import {
    BASIC_HEADER_BYTE,
    BasicProgram,
    CmdProgram,
    decodeBasicProgram,
    ElementType,
    FloppyDisk,
    HardDisk,
    isFloppy,
    isHardDisk,
    isModel4CmdProgram,
    Level1Program,
    Level1Type,
    SystemProgram,
    TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_CHARS,
    TRS80_MODEL_1_AND_3_SCREEN_BEGIN,
    TRS80_MODEL_1_AND_3_SCREEN_END,
    TRS80_MODEL_1_AND_3_SCREEN_SIZE,
    TRS80_MODEL_4_SCREEN_BEGIN,
    Trs80File
} from "trs80-base";
import {TRS80_EMULATOR_LOGGER} from "z80-logger";
import {FdcChip, FdcState, FLOPPY_DRIVE_COUNT, FloppyDiskController} from "./FloppyDiskController.js";
import {
    HARD_DISK_COMMAND_PORT,
    HARD_DISK_FIRST_PORT,
    HARD_DRIVE_COUNT,
    HARD_DISK_LAST_PORT,
    HardDiskController,
    HardDiskControllerState,
} from "./HardDiskController.js";
import {Machine} from "./Machine.js";
import {EventScheduler} from "./EventScheduler.js";
import {SoundPlayer} from "./SoundPlayer.js";
import {SignalDispatcher, SimpleEventDispatcher} from "strongly-typed-events";
import {ConsolePrinter, Printer} from "./Printer.js";
import {getStockRamImage, isSameRom} from "./Roms.js";

// IRQs
const M1_TIMER_IRQ_MASK = 0x80;
// Floppy controller INTRQ, which the Model I's expansion interface routes to the interrupt latch.
const M1_DISK_IRQ_MASK = 0x40;
const M3_CASSETTE_RISE_IRQ_MASK = 0x01;
const M3_CASSETTE_FALL_IRQ_MASK = 0x02;
const M3_TIMER_IRQ_MASK = 0x04;
const M3_IO_BUS_IRQ_MASK = 0x08;
const M3_UART_SED_IRQ_MASK = 0x10;
const M3_UART_RECEIVE_IRQ_MASK = 0x20;
const M3_UART_ERROR_IRQ_MASK = 0x40;
const CASSETTE_IRQ_MASKS = M3_CASSETTE_RISE_IRQ_MASK | M3_CASSETTE_FALL_IRQ_MASK;

// Where Level 1 Basic keeps the address just past the end of the program text.
const LEVEL1_PROGRAM_END_ADDRESS = 0x406C;

// NMIs
const RESET_NMI_MASK = 0x20;
const DISK_MOTOR_OFF_NMI_MASK = 0x40;
const DISK_INTRQ_NMI_MASK = 0x80;

// Timer.
const M1_TIMER_HZ = 40;
const M3_TIMER_HZ = 30;
// The Model 4's timer comes from vertical sync, every frame in fast mode and every other frame
// in slow mode (HW85 page 13).
const M4_SLOW_TIMER_HZ = 30;
const M4_FAST_TIMER_HZ = 60;

const RAM_START = 16*1024;

// CPU clock speeds.
const M1_CLOCK_HZ = 1_774_080;
const M3_CLOCK_HZ = 2_027_520;
// The Model 4's fast speed. Its time is always counted in this clock, and in slow mode the CPU
// takes two of these per t-state (see updateCpuSpeed()).
const M4_CLOCK_HZ = 4_055_040;

// Port 0xEC at power-on and reset. On the Model 4, bit 6 clear means slow mode (2 MHz).
const POWER_ON_MODE_IMAGE = 0x80;
// Port 0xEC bit for the Model 4's fast mode (4 MHz).
const FAST_MODE_MASK = 0x40;
// Port 0xEC bit that connects the external I/O bus, where the hard disk controller is, on the Model III and 4.
const EXTERNAL_BUS_MASK = 0x10;

const INITIAL_CLOCKS_PER_TICK = 2000;

/**
 * Printer status: Printer selected, ready, with paper, not busy.
 */
const PRINTER_STATUS = 0x30;

/**
 * Makes the disks that run a Model 4 CMD program: a bootable system disk for drive 0, whose AUTO command
 * runs the program from the disk for drive 1.
 */
export type AutoRunDiskMaker = (program: CmdProgram) => {systemDisk: FloppyDisk, programDisk: FloppyDisk};

/**
 * Makes the floppy that starts the DOS on a hard disk, for the model given (1, 3, or 4), or returns undefined if
 * the hard disk can't be booted on that model. It must be a new floppy each time, since the hard disk may have changed.
 * The floppy is ejected when the DOS first uses the hard disk, unless it "stays", for a DOS that goes on using it.
 */
export type HardDiskBootDiskMaker = (hardDisk: HardDisk, model: 1 | 3 | 4) =>
    {floppy: FloppyDisk, stays: boolean} | undefined;

/**
 * How the CPU sees memory and various peripherals (printer, keyboard, and screen).
 * The values match the low two bits of port 0x84 on the Model 4.
 */
export enum MemoryMap {
    /**
     * Model III mode. ROM at 0x0000–0x37FF (write-protected), printer at 0x37xx,
     * keyboard at 0x3800–0x3BFF, and 1 KB of video RAM at 0x3C00. Bit 7 of port 0x84
     * picks which 1 KB page. RAM from 0x4000 up. We also use this for Model 1.
     */
    MODEL_III = 0,

    /**
     * Same as MODEL_III, but RAM at 0x0000–0x37FF instead of ROM, and no printer
     * mapping at 0x37xx.
     */
    MODEL_III_NO_ROM = 1,

    /**
     * RAM from 0x0000 to 0xF3FF. Keyboard at 0xF400–0xF7FF, and both video pages
     * at 0xF800–0xFFFF. With port 0x84's bit 7 = 0, page 1 is at 0xF800 and
     * page 0 at 0xFC00; bit 7 = 1 swaps them.
     */
    MODEL_4 = 2,

    /**
     * All 64 KB is RAM. No keyboard or video in the address space.
     */
    ALL_RAM = 3,
}

// Whether the emulator is going or not.
export enum RunningState {
    // Not running at all.
    STOPPED,

    // Running normally.
    STARTED,

    // Single-stepping through code, or at breakpoint.
    PAUSED,
}

/**
 * Converts the two-bit cassette port to an audio value. These values are from "More TRS-80 Assembly
 * Language Programming", page 222, with the last value taken from "The B00K" volume 2 (page 5-2).
 */
const CASSETTE_BITS_TO_AUDIO_VALUE = [0, 1, -1, -1];

const CASSETTE_THRESHOLD = 5000/32768.0;

// State of the cassette hardware. We don't support writing.
enum CassetteState {
    CLOSE, READ, FAIL,
}

// Value of wave in audio: negative, neutral (around zero), or positive.
enum CassetteValue {
    NEGATIVE, NEUTRAL, POSITIVE,
}

/**
 * The floppy disk controller chip that the model has.
 */
function getFdcChip(modelType: ModelType): FdcChip {
    switch (modelType) {
        case ModelType.MODEL1:
            return FdcChip.WD1771;

        case ModelType.MODEL3:
        case ModelType.MODEL4:
            return FdcChip.WD1791;

        default:
            assertNever(modelType);
    }
}

/**
 * Complete state of the machine.
 */
export class Trs80State {
    constructor(public readonly config: Config,
                public readonly z80State: Z80State,
                public readonly ram: Uint8Array,
                public readonly printerState: any,
                public readonly fdcState: FdcState,
                public readonly hardDiskBootDisk: FloppyDisk | undefined,
                public readonly hardDiskBootDiskStays: boolean,
                public readonly hardDiskBootDone: boolean,
                public readonly hardDiskBootAllowed: boolean,
                public readonly hardDiskControllerState: HardDiskControllerState,
                public readonly screenState: Trs80ScreenState,
                public readonly modeImage: number,
                public readonly model4Config: number,
                public readonly irqMask: number,
                public readonly irqLatch: number,
                public readonly nmiMask: number,
                public readonly nmiLatch: number,
                public readonly nmiSeen: boolean) {

        // Nothing.
    }
}

// Work in both browser and node.
const myRequestAnimationFrame = typeof window == "object" ? window.requestAnimationFrame : setTimeout;
const myCancelAnimationFrame = typeof window == "object" ? window.cancelAnimationFrame : clearTimeout;
// Tried to do the right thing here, but can't seem to get compile-time safety.
type RequestAnimationFrameType = any;

// Info about changed config.
interface ConfigChange {
    oldConfig: Config;
    newConfig: Config;
    rebooted: boolean;
    newRom: boolean;
}

/**
 * HAL for the TRS-80 Model III.
 */
export class Trs80 implements Hal, Machine, Configurable {
    private config: Config;
    private model4Config = 0;
    // The Model 4's 128 KB banking (port 0x84 bits 4 to 6). While it's on, CPU addresses from
    // bankedHalfStart for 32 KB go to RAM index address + bankOffset, in the second 64 KB.
    // A bankOffset of 0 means banking is off.
    private bankedHalfStart = 0;
    private bankOffset = 0;
    private timerHz = M3_TIMER_HZ;
    public clockHz = M3_CLOCK_HZ;
    public tStateCount = 0;
    private readonly screen: Trs80Screen;
    private readonly fdc = new FloppyDiskController(this);
    private readonly hardDiskController = new HardDiskController();

    // Makes the disks that run a Model 4 CMD program, or undefined if the app didn't give us one.
    private autoRunDiskMaker: AutoRunDiskMaker | undefined = undefined;

    // Makes the floppy that boots a hard disk, or undefined if the app didn't give us one.
    private hardDiskBootDiskMaker: HardDiskBootDiskMaker | undefined = undefined;
    // The floppy that's booting the hard disk, from when the ROM looks for a disk to when the DOS uses the hard disk,
    // or to the next boot if it stays.
    private hardDiskBootDisk: FloppyDisk | undefined = undefined;
    // Whether the DOS goes on using that floppy after it has started.
    private hardDiskBootDiskStays = false;
    // Whether the DOS has started, with that floppy still there.
    private hardDiskBootDone = false;
    // What the user put in floppy drive 0 while that floppy is in it, to go in when it's ejected.
    private heldFloppyDisk: FloppyDisk | undefined = undefined;
    // Whether the ROM may boot the hard disk. Off while we're using the ROM to start a program.
    private hardDiskBootAllowed = true;
    private readonly cassettePlayer: CassettePlayer;
    /** This represents RAM chips. The index is into all the RAM we have and doesn't necessarily equal
     * the address the CPU uses. */
    private ram = new Uint8Array(0);
    private readonly keyboard: Keyboard;
    private printer: Printer = new ConsolePrinter();
    private modeImage = POWER_ON_MODE_IMAGE;
    // Which IRQs should be handled.
    private irqMask = 0;
    // Which IRQs have been requested by the hardware.
    private irqLatch = 0;
    // Which NMIs should be handled.
    private nmiMask = 0;
    // Which NMIs have been requested by the hardware.
    private nmiLatch = 0;
    // Whether we've seen this NMI and handled it.
    private nmiSeen = false;
    private previousTimerClock = 0;
    public readonly z80 = new Z80(this);
    private clocksPerTick = INITIAL_CLOCKS_PER_TICK;
    // Time of last tick.
    private prevTime = 0;
    // Handle for requested animation frame.
    private tickHandle: RequestAnimationFrameType | undefined;
    public runningState: RunningState = RunningState.STOPPED;
    public readonly onRunningState = new SimpleEventDispatcher<RunningState>();
    public readonly onConfig = new SimpleEventDispatcher<ConfigChange>();
    // Internal state of the cassette controller.
    // Whether the motor is running.
    private cassetteMotorOn = false;
    // State machine.
    private cassetteState = CassetteState.CLOSE;
    // Internal register state.
    private cassetteValue = CassetteValue.NEUTRAL;
    private cassetteLastNonZeroValue = CassetteValue.NEUTRAL;
    private cassetteFlipFlop = false;
    // When we turned on the motor (started reading the file) and how many samples
    // we've read since then.
    private cassetteMotorOnClock = 0;
    // Scheduled event that kicks off the cassette after the motor starts, if any.
    private kickOffCassetteHandle: number | undefined = undefined;
    private cassetteSamplesRead = 0;
    private cassetteRiseInterruptCount = 0;
    private cassetteFallInterruptCount = 0;
    private orchestraLeftValue = 0;
    public readonly soundPlayer: SoundPlayer;
    public readonly eventScheduler = new EventScheduler();
    public readonly onPreStep = new SignalDispatcher();
    public readonly onPostStep = new SignalDispatcher();
    // Must be exactly 65536 entries, values 0 or 1:
    private breakpoints: Uint8Array | undefined = undefined;
    // One-shot breakpoint, resets when hit:
    private oneShotBreakpoint: number | undefined = undefined;
    // So that we can "continue" past a breakpoint.
    private ignoreInitialInstructionBreakpoint = false;
    private speedMultiplier = 1;
    private readonly warnOnceSet = new Set<string>();

    constructor(config: Config, screen: Trs80Screen, keyboard: Keyboard, cassette: CassettePlayer, soundPlayer: SoundPlayer) {
        this.screen = screen;
        this.keyboard = keyboard;
        this.cassettePlayer = cassette;
        this.soundPlayer = soundPlayer;
        this.config = config;
        this.screen.setConfig(this.config);
        this.updateFromConfig();
        this.tStateCount = 0;
        this.fdc.onActiveDrive.subscribe(activeDrive => this.soundPlayer.setFloppyMotorOn(activeDrive !== undefined));
        this.fdc.onTrackMove.subscribe(moveCount => this.soundPlayer.trackMoved(moveCount));
    }

    /**
     * Get the current emulator's configuration.
     */
    public getConfig(): Config {
        return this.config;
    }

    /**
     * Sets a new configuration and reboots into it if necessary.
     */
    public setConfig(config: Config): void {
        const oldConfig = this.config;
        const needsReboot = config.needsReboot(oldConfig);
        const hasNewRom = !isSameRom(config.rom, oldConfig.rom);
        this.config = config;

        this.screen.setConfig(this.config);

        if (needsReboot) {
            this.updateFromConfig();
            this.reset();
        }

        // Inform listeners.
        this.onConfig.dispatch({
            oldConfig,
            newConfig: config,
            rebooted: needsReboot,
            newRom: hasNewRom,
        });
    }

    /**
     * Set the printer, and return the old printer. The {@link save()} and {@link restore()}
     * methods should only be used with the same printer class. The default printer
     * is {@link ConsolePrinter}.
     */
    public setPrinter(printer: Printer): Printer {
        const oldPrinter = this.printer;
        this.printer = printer;
        return oldPrinter;
    }

    /**
     * Update our settings based on the config. Wipes memory.
     */
    private updateFromConfig(): void {
        this.ram = new Uint8Array(this.config.getRamSize());

        // Some ROMs (compiled Basic) expect data in RAM at boot, starting at RAM_START.
        const ramImage = getStockRamImage(this.config.modelType, this.config.basicLevel);
        if (ramImage !== undefined) {
            const ramIndex = this.getRamIndex(RAM_START) ?? 0;
            this.ram.set(ramImage.subarray(0, this.ram.length - ramIndex), ramIndex);
        }

        this.fdc.setChip(getFdcChip(this.config.modelType));
        this.keyboard.setModelType(this.config.modelType);

        switch (this.config.modelType) {
            case ModelType.MODEL1:
                this.clockHz = M1_CLOCK_HZ;
                break;
            case ModelType.MODEL3:
                this.clockHz = M3_CLOCK_HZ;
                break;
            case ModelType.MODEL4:
                this.clockHz = M4_CLOCK_HZ;
                break;
            default:
                assertNever(this.config.modelType);
        }
        this.updateCpuSpeed();
    }

    /**
     * Set the CPU's speed and the timer's rate from the model and port 0xEC. The Model 4 runs at
     * 2 or 4 MHz, by port 0xEC bit 6, and its timer at 30 or 60 Hz to match. {@link clockHz}
     * stays at the fast speed, and in slow mode each t-state counts as two of its clocks, so
     * {@link tStateCount} is a steady clock for everything that times by it (the timer, the disk,
     * the cassette, sound, and scheduled events), as on the real machine, where only the CPU
     * changes speed.
     */
    private updateCpuSpeed(): void {
        switch (this.config.modelType) {
            case ModelType.MODEL1:
                this.z80.tStateMultiplier = 1;
                this.timerHz = M1_TIMER_HZ;
                break;
            case ModelType.MODEL3:
                this.z80.tStateMultiplier = 1;
                this.timerHz = M3_TIMER_HZ;
                break;
            case ModelType.MODEL4: {
                const fast = (this.modeImage & FAST_MODE_MASK) !== 0;
                this.z80.tStateMultiplier = fast ? 1 : 2;
                this.timerHz = fast ? M4_FAST_TIMER_HZ : M4_SLOW_TIMER_HZ;
                break;
            }
            default:
                assertNever(this.config.modelType);
        }
    }

    /**
     * Save the complete state of the machine, other than the disks in its drives, for use in {@link #restore()}.
     */
    public save(): Trs80State {
        return new Trs80State(
            this.config,  // Immutable, safe to pass in.
            this.z80.save(),
            new Uint8Array(this.ram),
            this.printer.save(),
            this.fdc.save(),
            this.hardDiskBootDisk,
            this.hardDiskBootDiskStays,
            this.hardDiskBootDone,
            this.hardDiskBootAllowed,
            this.hardDiskController.save(),
            this.screen.save(),
            this.modeImage,
            this.model4Config,
            this.irqMask,
            this.irqLatch,
            this.nmiMask,
            this.nmiLatch,
            this.nmiSeen);
    }

    /**
     * Restore the complete state of the machine, saved by {@link #save()}.
     */
    public restore(state: Trs80State): void {
        this.config = state.config;
        this.screen.setConfig(this.config);
        this.updateFromConfig();
        this.reset();
        this.z80.restore(state.z80State);
        this.ram.set(state.ram);
        this.printer.restore(state.printerState);
        this.hardDiskBootAllowed = state.hardDiskBootAllowed;
        if (state.hardDiskBootDisk !== undefined) {
            // The reset ejected it. The user's floppy, if there's one, waits again.
            this.heldFloppyDisk = this.fdc.getFloppyDisk(0);
            this.hardDiskBootDisk = state.hardDiskBootDisk;
            this.hardDiskBootDiskStays = state.hardDiskBootDiskStays;
            this.hardDiskBootDone = state.hardDiskBootDone;
            this.fdc.loadFloppyDisk(state.hardDiskBootDisk, 0);
        }
        this.fdc.restore(state.fdcState);
        this.hardDiskController.restore(state.hardDiskControllerState);
        this.screen.restore(state.screenState);
        // Restore the interrupt and port state, which reset() cleared.
        this.modeImage = state.modeImage;
        this.updateCpuSpeed();
        // Not through setModel4Config(), since the screen's state already has the modes that
        // port 0x84 sets.
        this.model4Config = state.model4Config;
        this.updateRamBanking();
        this.irqMask = state.irqMask;
        this.irqLatch = state.irqLatch;
        this.nmiMask = state.nmiMask;
        this.nmiLatch = state.nmiLatch;
        this.nmiSeen = state.nmiSeen;
    }

    /**
     * Get the current state of the FDC.
     */
    public getFdcState(): FdcState {
        return this.fdc.save();
    }

    /**
     * Send this warning message to the console once. This is to avoid a program repeatedly doing something
     * that results in a warning (such as reading from an unmapped memory address) and crashing the browser.
     */
    private warnOnce(message: string): void {
        if (!this.warnOnceSet.has(message)) {
            this.warnOnceSet.add(message);
            TRS80_EMULATOR_LOGGER.warn(message);
        }
    }

    /**
     * Get the max number of drives in this machine. This isn't the number of drives actually
     * hooked up, it's the max that this machine could handle.
     */
    public getMaxDrives(): number {
        return FLOPPY_DRIVE_COUNT;
    }

    /**
     * Event dispatcher for floppy drive activity, indicating which drive (0-based) has its motor on, if any.
     */
    get onMotorOn(): SimpleEventDispatcher<number | undefined> {
        return this.fdc.onActiveDrive;
    }

    /**
     * Reset the state of the Z80 and hardware.
     */
    public reset(): void {
        this.setIrqMask(0);
        this.setNmiMask(0);
        this.resetCassette();
        this.keyboard.clearKeyboard();
        this.setTimerInterrupt(false);
        this.eventScheduler.cancelAll();
        // If it's still there, the boot was interrupted, or it was one that stays. The ROM will ask for another.
        this.ejectHardDiskBootDisk();
        this.hardDiskBootAllowed = true;
        this.fdc.reset();
        this.hardDiskController.reset();
        if (this.config.modelType === ModelType.MODEL1) {
            // The controller's INTRQ doesn't survive its reset.
            this.irqLatch &= ~M1_DISK_IRQ_MASK;
        }
        this.setModel4Config(0);
        this.modeImage = POWER_ON_MODE_IMAGE;
        this.updateCpuSpeed();
        this.z80.reset();
    }

    /**
     * Reset the machine to start a program that isn't on a disk, so that the ROM doesn't boot the hard disk instead.
     */
    private resetForProgram(): void {
        this.reset();
        this.hardDiskBootAllowed = false;
    }

    /**
     * Press the machine's reset button. On a Model I that only raises a non-maskable interrupt: the
     * ROM's handler at 0x0066 reboots from disk if the expansion interface shows a controller,
     * and otherwise warm-starts Basic with memory intact. The Model III and 4 have a real reset
     * line, which is the same as {@link reset()}. Use {@link reset()} for a power-on reset.
     */
    public pressResetButton(): void {
        switch (this.config.modelType) {
            case ModelType.MODEL1:
                this.hardDiskBootAllowed = true;
                // The button also resets the double-density adapter, so that the ROM can read the boot sector.
                this.fdc.resetAdapter();
                // The NMI is taken (and the button released) in the next step().
                this.resetButtonInterrupt(true);
                break;

            case ModelType.MODEL3:
            case ModelType.MODEL4:
                this.reset();
                break;

            default:
                assertNever(this.config.modelType);
        }
    }

    /**
     * Set the config byte for the Model 4. Affects memory map and display.
     */
    private setModel4Config(model4Config: number): void {
        this.model4Config = model4Config;

        const eighty = (model4Config & 0x04) !== 0;
        this.screen.setScreenMode(eighty ? ScreenMode.TEXT_80_BY_24 : ScreenMode.TEXT_64_BY_16);

        const inverseVideo = (model4Config & 0x08) !== 0;
        this.screen.setInverseVideo(inverseVideo);

        this.updateRamBanking();
    }

    /**
     * Work out the Model 4's 128 KB banking from port 0x84's bits 4 to 6. With bit 5 set and
     * 128 KB installed, the 32 KB bank of the second 64 KB that bit 4 chooses (0 = lower,
     * 1 = upper) replaces the RAM in the half of the address space that bit 6 chooses (1 =
     * 0x0000-0x7FFF, 0 = 0x8000-0xFFFF). The ROM, keyboard, and video that the memory map puts
     * there still come first. With 64 KB the bits do nothing.
     */
    private updateRamBanking(): void {
        const upperBank = (this.model4Config & 0x10) !== 0;
        const ramBanking = (this.model4Config & 0x20) !== 0;
        const lowHalf = (this.model4Config & 0x40) !== 0;

        if (ramBanking && this.ram.length > 64*1024) {
            this.bankedHalfStart = lowHalf ? 0x0000 : 0x8000;
            const bankStart = upperBank ? 0x18000 : 0x10000;
            this.bankOffset = bankStart - this.bankedHalfStart;
        } else {
            this.bankedHalfStart = 0;
            this.bankOffset = 0;
        }
    }

    /**
     * Whether this address is the printer. The Model I's expansion interface decodes four
     * addresses (0x37E8 to 0x37EB). The Model III only has the first two (despite these being
     * in the ROM there).
     */
    private isPrinterAddress(address: number): boolean {
        const lastAddress = this.config.modelType === ModelType.MODEL1 ? 0x37EB : 0x37E9;
        return address >= 0x37E8 && address <= lastAddress;
    }

    /**
     * Jump the Z80 emulator to the specified address.
     */
    public jumpTo(address: number): void {
        this.z80.regs.pc = address;
    }

    /**
     * Set the stack pointer to the specified address.
     */
    private setStackPointer(address: number): void {
        this.z80.regs.sp = address;
    }

    /**
     * Set how fast the CPU should go relative to real wall-clock speed. The default value is 1.
     */
    public setSpeedMultiplier(speedMultiplier: number) {
        this.speedMultiplier = speedMultiplier;
    }

    /**
     * Start the executable at the given address. This sets up some
     * state and jumps to the address.
     */
    private startExecutable(address: number): void {
        // Disable the cursor.
        this.writeMemory(0x4022, 0);

        // Disable interrupts.
        this.z80.regs.iff1 = 0;
        this.z80.regs.iff2 = 0;

        this.jumpTo(address);
    }

    /**
     * Start the CPU and intercept browser keys.
     *
     * @return the old running state.
     */
    public setRunningState(runningState: RunningState): RunningState {
        const oldRunningState = this.runningState;

        this.runningState = runningState;
        switch (runningState) {
            // These two are the same from our perspective, but clients care about the difference.
            case RunningState.STOPPED:
            case RunningState.PAUSED:
                if (oldRunningState === RunningState.STARTED) {
                    this.keyboard.emulatorStarted = false;
                    this.cancelTickTimeout();
                }
                break;

            case RunningState.STARTED:
                if (oldRunningState !== RunningState.STARTED) {
                    this.keyboard.emulatorStarted = true;
                    this.scheduleNextTick();
                }
                break;
        }

        if (runningState !== oldRunningState) {
            this.onRunningState.dispatch(runningState);
        }

        return oldRunningState;
    }

    /**
     * Set all breakpoints. The array must have 65536 entries, each 0 or 1.
     * Use undefined for no breakpoints.
     */
    public setBreakpoints(breakpoints: Uint8Array | undefined): void {
        this.breakpoints = breakpoints;
    }

    /**
     * Set a one-shot breakpoint, which is automatically reset to undefined when hit.
     */
    public setOneShotBreakpoint(oneShotBreakpoint: number | undefined): void {
        this.oneShotBreakpoint = oneShotBreakpoint;
    }

    /**
     * Whether to ignore any breakpoint on the first instruction executed, in "start" mode (not
     * single stepping). This is reset after the first instruction.
     */
    public setIgnoreInitialInstructionBreakpoint(ignoreInitialInstructionBreakpoint: boolean): void {
        this.ignoreInitialInstructionBreakpoint = ignoreInitialInstructionBreakpoint;
    }

    /**
     * Set the mask for IRQ (regular) interrupts.
     */
    public setIrqMask(irqMask: number): void {
        this.irqMask = irqMask;
    }

    /**
     * Set the mask for non-maskable interrupts. (Yes.)
     */
    public setNmiMask(nmiMask: number): void {
        // Reset is always allowed:
        this.nmiMask = nmiMask | RESET_NMI_MASK;
        this.updateNmiSeen();
    }

    /**
     * Read the IRQ latch. The Model I's expansion interface (at 0x37E0) returns the latch
     * as-is and acknowledges the timer interrupt. The Model III and 4 (port E0) return it
     * inverted and acknowledge nothing.
     */
    private interruptLatchRead(): number {
        if (this.config.modelType === ModelType.MODEL1) {
            const irqLatch = this.irqLatch;
            this.setTimerInterrupt(false);
            return irqLatch;
        } else {
            return ~this.irqLatch & 0xFF;
        }
    }

    /**
     * Take one Z80 step and update the state of the hardware.
     */
    public step(): void {
        this.onPreStep.dispatch();

        this.z80.step();

        // On a Model I the CPU's halt line is wired to the same NMI as the reset button, so
        // executing HALT goes back to the ROM instead of stopping.
        if (this.config.modelType === ModelType.MODEL1) {
            const halted = this.z80.regs.halted !== 0;
            if (halted) {
                this.pressResetButton();
            }
        }

        // Handle non-maskable interrupts.
        if ((this.nmiLatch & this.nmiMask) !== 0 && !this.nmiSeen) {
            this.z80.nonMaskableInterrupt();
            this.nmiSeen = true;

            // Simulate the reset button being released.
            this.resetButtonInterrupt(false);
        }

        // Handle interrupts. The Model I has no IRQ mask: the expansion interface's latch
        // (timer and floppy controller) drives the INT line directly.
        const irqMask = this.config.modelType === ModelType.MODEL1 ?
            M1_TIMER_IRQ_MASK | M1_DISK_IRQ_MASK : this.irqMask;
        if ((this.irqLatch & irqMask) !== 0) {
            this.z80.maskableInterrupt();
        }

        // Set off a timer interrupt.
        // Rounded to keep the clocks integers. (The periods divide exactly today.)
        const timerPeriod = Math.round(this.clockHz / this.timerHz);
        if (this.tStateCount > this.previousTimerClock + timerPeriod) {
            this.handleTimer();
            // Advance by exactly one period so that the ticks don't drift.
            this.previousTimerClock += timerPeriod;
        }

        // Update cassette state.
        this.updateCassette();

        // Dispatch scheduled events.
        this.eventScheduler.dispatch(this.tStateCount);

        this.onPostStep.dispatch();
    }

    public contendMemory(address: number): void {
        // Ignore.
    }

    public contendPort(address: number): void {
        // Ignore.
    }

    public readMemory(address: number): number {
        switch (this.getMemoryMap()) {
            case MemoryMap.MODEL_III: {
                // Inside the ROM for Model III, must come first.
                if (this.isPrinterAddress(address)) {
                    return PRINTER_STATUS;
                }

                if (address < this.config.rom.length) {
                    return this.config.rom[address];
                }

                // Memory-mapped I/O.
                if (this.config.modelType === ModelType.MODEL1) {
                    switch (address) {
                        case 0x37E0:
                        case 0x37E1:
                        case 0x37E2:
                        case 0x37E3:
                            // Expansion interface interrupt latch.
                            return this.interruptLatchRead();

                        case 0x37EC:
                            return this.readFloppyStatus();

                        case 0x37ED:
                            return this.fdc.readTrack();

                        case 0x37EE:
                            return this.fdc.readSector();

                        case 0x37EF:
                            return this.fdc.readData();
                    }
                }

                if (address >= TRS80_MODEL_1_AND_3_KEYBOARD_BEGIN && address < TRS80_MODEL_1_AND_3_KEYBOARD_END) {
                    return this.keyboard.readKeyboard(address - TRS80_MODEL_1_AND_3_KEYBOARD_BEGIN, this.tStateCount);
                }

                if (address >= TRS80_MODEL_1_AND_3_SCREEN_BEGIN && address < TRS80_MODEL_1_AND_3_SCREEN_END) {
                    return this.screen.readChar(this.getModel3VideoIndex(address));
                }

                const ramIndex = this.getRamIndex(address);
                return ramIndex === undefined ? 0xFF : this.ram[ramIndex];
            }

            case MemoryMap.MODEL_III_NO_ROM: {
                if (address >= TRS80_MODEL_1_AND_3_KEYBOARD_BEGIN && address < TRS80_MODEL_1_AND_3_KEYBOARD_END) {
                    return this.keyboard.readKeyboard(address - TRS80_MODEL_1_AND_3_KEYBOARD_BEGIN, this.tStateCount);
                }

                if (address >= TRS80_MODEL_1_AND_3_SCREEN_BEGIN && address < TRS80_MODEL_1_AND_3_SCREEN_END) {
                    return this.screen.readChar(this.getModel3VideoIndex(address));
                }

                const ramIndex = this.getRamIndex(address);
                return ramIndex === undefined ? 0xFF : this.ram[ramIndex];
            }

            case MemoryMap.MODEL_4: {
                if (address < TRS80_MODEL_4_KEYBOARD_BEGIN) {
                    // RAM.
                    const ramIndex = this.getRamIndex(address);
                    return ramIndex === undefined ? 0xFF : this.ram[ramIndex];
                }

                if (address < TRS80_MODEL_4_KEYBOARD_END) {
                    return this.keyboard.readKeyboard(address - TRS80_MODEL_4_KEYBOARD_BEGIN, this.tStateCount);
                }

                return this.screen.readChar(this.getModel4VideoIndex(address));
            }

            case MemoryMap.ALL_RAM: {
                const ramIndex = this.getRamIndex(address);
                return ramIndex === undefined ? 0xFF : this.ram[ramIndex];
            }
        }
    }

    public readPort(address: number): number {
        const port = address & 0xFF;
        let value = 0xFF; // Default value for missing ports.

        if (this.isHardDiskPort(port)) {
            return this.hardDiskController.readPort(port);
        }

        switch (port) {
            case 0x00:
                // Joystick.
                value = 0xFF;
                break;

            case 0xE0:
                if (this.config.modelType !== ModelType.MODEL1) {
                    // IRQ latch read.
                    value = this.interruptLatchRead();
                }
                break;

            case 0xE4:
                if (this.config.modelType !== ModelType.MODEL1) {
                    // NMI latch read.
                    value = ~this.nmiLatch & 0xFF;
                }
                break;

            case 0xE8:
            case 0xE9:
            case 0xEA:
            case 0xEB:
                // Serial port, ignore.
                break;

            case 0xEC:
            case 0xED:
            case 0xEE:
            case 0xEF:
                if (this.config.modelType !== ModelType.MODEL1) {
                    // Acknowledge timer.
                    this.setTimerInterrupt(false);
                    value = 0xFF;
                }
                break;

            // The Model I's floppy controller and printer are memory mapped, so on a Model I
            // these ports (0xF0 to 0xFB) are unconnected and read as 0xFF.
            case 0xF0:
                if (this.config.modelType !== ModelType.MODEL1) {
                    value = this.readFloppyStatus();
                }
                break;

            case 0xF1:
                if (this.config.modelType !== ModelType.MODEL1) {
                    value = this.fdc.readTrack();
                }
                break;

            case 0xF2:
                if (this.config.modelType !== ModelType.MODEL1) {
                    value = this.fdc.readSector();
                }
                break;

            case 0xF3:
                if (this.config.modelType !== ModelType.MODEL1) {
                    value = this.fdc.readData();
                }
                break;

            case 0xF8:
            case 0xF9:
            case 0xFA:
            case 0xFB:
                if (this.config.modelType !== ModelType.MODEL1) {
                    value = PRINTER_STATUS;
                }
                break;

            case 0xFF:
                // Cassette and various flags.
                if (this.config.modelType === ModelType.MODEL1) {
                    value = 0x3F;
                    if (!this.screen.isExpandedCharacters()) {
                        value |= 0x40;
                    }
                } else {
                    value = this.modeImage & 0x7E;
                    if (this.config.modelType === ModelType.MODEL3) {
                        // No speed latch on Model III.
                        value |= 0x40;
                    }
                }
                value |= this.getCassetteByte();
                break;

            default:
                // Not sure what a good default value is, but other emulators use 0xFF.
                this.warnOnce("Reading from unknown port 0x" + toHex(lo(address), 2));
                value = 0xFF;
                break;
        }

        // console.log("Reading 0x" + toHex(value, 2) + " from port 0x" + toHex(lo(address), 2));
        return value;
    }

    /**
     * Whether the CPU is running code in the ROM.
     */
    private isRunningRom(): boolean {
        return this.getMemoryMap() === MemoryMap.MODEL_III && this.z80.regs.pc < this.config.rom.length;
    }

    /**
     * Read the floppy controller's status register. The ROM does this to see whether there's a disk to boot, so if
     * there's no floppy but there's a hard disk, this is when to put in the floppy that boots it.
     */
    private readFloppyStatus(): number {
        const fromRom = this.isRunningRom();
        if (fromRom) {
            if (this.hardDiskBootDone) {
                // The machine is booting again, and the hard disk may have changed since we made this one.
                this.ejectHardDiskBootDisk();
            }
            if (this.getFloppyDisk(0) === undefined) {
                this.insertHardDiskBootDisk();
            }
        }
        return this.fdc.readStatus(fromRom);
    }

    /**
     * Put the floppy that boots hard drive 0 in floppy drive 0, if we can make one. It's write-protected, since
     * it's thrown away when the DOS has started, or at the next boot.
     */
    private insertHardDiskBootDisk(): void {
        const hardDisk = this.getHardDisk(0);
        if (hardDisk === undefined || this.hardDiskBootDiskMaker === undefined || !this.hardDiskBootAllowed) {
            return;
        }

        const bootDisk = this.hardDiskBootDiskMaker(hardDisk, modelTypeToNumber(this.config.modelType));
        if (bootDisk !== undefined) {
            bootDisk.floppy.setMountedWriteProtected(true);
            this.hardDiskBootDisk = bootDisk.floppy;
            this.hardDiskBootDiskStays = bootDisk.stays;
            this.fdc.loadFloppyDisk(bootDisk.floppy, 0);
        }
    }

    /**
     * The DOS is using the hard disk, so it has loaded its driver. It's done with the floppy that booted it, unless
     * that's one that stays. Even then, a floppy that the user asked for meanwhile takes its place.
     */
    private finishHardDiskBoot(): void {
        if (this.hardDiskBootDiskStays && this.heldFloppyDisk === undefined) {
            this.hardDiskBootDone = this.hardDiskBootDisk !== undefined;
        } else {
            this.ejectHardDiskBootDisk();
        }
    }

    /**
     * Take the floppy that boots the hard disk out of its drive, if it's there, and put in the one that the user
     * asked for meanwhile, if any.
     */
    private ejectHardDiskBootDisk(): void {
        if (this.hardDiskBootDisk !== undefined) {
            this.fdc.loadFloppyDisk(this.heldFloppyDisk, 0);
            this.forgetHardDiskBootDisk();
        }
    }

    /**
     * Forget the floppy that boots the hard disk, which isn't in its drive any more.
     */
    private forgetHardDiskBootDisk(): void {
        this.hardDiskBootDisk = undefined;
        this.hardDiskBootDiskStays = false;
        this.hardDiskBootDone = false;
        this.heldFloppyDisk = undefined;
    }

    /**
     * Whether a port belongs to the hard disk controller. If no hard disk is loaded then the machine
     * doesn't have one, and on a Model III or 4 it's only connected while the external bus is.
     */
    private isHardDiskPort(port: number): boolean {
        if (port < HARD_DISK_FIRST_PORT || port > HARD_DISK_LAST_PORT || !this.hardDiskController.isConnected()) {
            return false;
        }

        return this.config.modelType === ModelType.MODEL1 || (this.modeImage & EXTERNAL_BUS_MASK) !== 0;
    }

    public writePort(address: number, value: number): void {
        const port = address & 0xFF;

        if (this.isHardDiskPort(port)) {
            if (port === HARD_DISK_COMMAND_PORT) {
                this.finishHardDiskBoot();
            }
            this.hardDiskController.writePort(port, value);
            return;
        }

        switch (port) {
            case 0x84: // Model 4 memory map and options register.
            case 0x85:
            case 0x86:
            case 0x87:
            {
                if (this.config.modelType === ModelType.MODEL4) {
                    this.setModel4Config(value);
                }
                break;
            }

            case 0x88: // Model 4 CRTC address register.
            case 0x8A:
            {
                if (this.config.modelType === ModelType.MODEL4) {
                    this.screen.setCrtcAddress(value);
                }
                break;
            }

            case 0x89: // Model 4 CRTC value.
            case 0x8B: {
                if (this.config.modelType === ModelType.MODEL4) {
                    this.screen.setCrtcRegister(value);
                }
                break;
            }

            case 0x90: // Model 4 sound.
            case 0x91:
            case 0x92:
            case 0x93:
            {
                // Bit 0 drives the speaker. It shares the sound player with the cassette output,
                // and whichever was written last is heard; programs don't use both at once.
                if (this.config.modelType === ModelType.MODEL4) {
                    const audioValue = (value & 0x01) !== 0 ? 1 : -1;
                    this.soundPlayer.setAudioValue(audioValue, audioValue, this.tStateCount, this.clockHz);
                }
                break;
            }

            case 0xB5: // ORCHESTRA-85
            case 0x75: // ORCHESTRA-90
            {
                // ORCHESTRA hardware. The values are -128 to 127, so flip the MSB to convert to 0 to 255.
                const leftValue = ((this.orchestraLeftValue ^ 0x80) - 128) / 128;
                const rightValue = ((value ^ 0x80) - 128) / 128;
                this.soundPlayer.setAudioValue(leftValue, rightValue, this.tStateCount, this.clockHz);
                break;
            }

            case 0xB9: // ORCHESTRA-85
            case 0x79: // ORCHESTRA-90
                // ORCHESTRA hardware.
                // Keep this for later right value.
                this.orchestraLeftValue = value;
                break;

            case 0xE0:
                if (this.config.modelType !== ModelType.MODEL1) {
                    // Set interrupt mask.
                    this.setIrqMask(value);
                }
                break;

            case 0xE4:
            case 0xE5:
            case 0xE6:
            case 0xE7:
                if (this.config.modelType !== ModelType.MODEL1) {
                    // Set NMI state.
                    this.setNmiMask(value);
                }
                break;

            case 0xE8:
            case 0xE9:
            case 0xEA:
            case 0xEB:
                // Serial port, ignore.
                break;

            case 0xEC:
            case 0xED:
            case 0xEE:
            case 0xEF:
                if (this.config.modelType !== ModelType.MODEL1) {
                    // Various controls.
                    this.modeImage = value;
                    this.updateCpuSpeed();
                    this.setCassetteMotor((value & 0x02) !== 0);
                    this.screen.setExpandedCharacters((value & 0x04) !== 0);
                    this.screen.setAlternateCharacters((value & 0x08) === 0);
                }
                break;

            // The Model I's floppy controller and printer are memory mapped, so on a Model I
            // writes to these ports (0xF0 to 0xFB) go nowhere.
            case 0xF0:
                if (this.config.modelType !== ModelType.MODEL1) {
                    this.fdc.writeCommand(value);
                }
                break;

            case 0xF1:
                if (this.config.modelType !== ModelType.MODEL1) {
                    this.fdc.writeTrack(value);
                }
                break;

            case 0xF2:
                if (this.config.modelType !== ModelType.MODEL1) {
                    this.fdc.writeSector(value);
                }
                break;

            case 0xF3:
                if (this.config.modelType !== ModelType.MODEL1) {
                    this.fdc.writeData(value);
                }
                break;

            case 0xF4:
            case 0xF5:
            case 0xF6:
            case 0xF7:
                if (this.config.modelType !== ModelType.MODEL1) {
                    this.fdc.writeSelect(value);
                }
                break;

            case 0xF8:
            case 0xF9:
            case 0xFA:
            case 0xFB:
                if (this.config.modelType !== ModelType.MODEL1) {
                    // Printer write.
                    this.printer.printChar(value);
                }
                break;

            case 0xFC:
            case 0xFD:
            case 0xFE:
                // The Model I decodes only port 0xFF, so these go nowhere there.
                if (this.config.modelType !== ModelType.MODEL1) {
                    this.writeCassettePort(value);
                }
                break;

            case 0xFF:
                if (this.config.modelType === ModelType.MODEL1) {
                    this.setCassetteMotor((value & 0x04) !== 0);
                    this.screen.setExpandedCharacters((value & 0x08) !== 0);
                }
                this.writeCassettePort(value);
                break;

            default:
                this.warnOnce("Writing 0x" + toHex(value, 2) + " to unknown port 0x" + toHex(port, 2));
                return;
        }
        // console.log("Wrote 0x" + toHex(value, 2) + " to port 0x" + toHex(port, 2));
    }

    /**
     * Handle a write to the cassette output port (0xFF, and on the Model III and 4 also 0xFC to 0xFE).
     * On the Model III and 4 a value with bit 5 set goes to the Micro Labs graphics card, an add-on.
     * The Model I has no such card, so every value goes to the cassette output.
     */
    private writeCassettePort(value: number): void {
        if (this.config.modelType !== ModelType.MODEL1 && (value & 0x20) !== 0) {
            // Model III Micro Labs graphics card.
            console.log("Sending 0x" + toHex(value, 2) + " to Micro Labs graphics card");
        } else {
            // Do cassette emulation.
            this.putCassetteByte(value & 0x03);
        }
    }

    public writeMemory(address: number, value: number): void {
        switch (this.getMemoryMap()) {
            case MemoryMap.MODEL_III: {
                // Inside the ROM for Model III, must come first.
                if (this.isPrinterAddress(address)) {
                    this.printer.printChar(value);
                    return;
                }

                if (address < this.config.rom.length) {
                    // Probably a bug.
                    this.warnOnce("Writing to ROM location 0x" + toHexWord(address) + ": " + toHexByte(value));
                    return;
                }

                // Memory-mapped I/O.
                if (this.config.modelType === ModelType.MODEL1) {
                    switch (address) {
                        case 0x37E0:
                        case 0x37E1:
                        case 0x37E2:
                        case 0x37E3:
                            this.fdc.writeModel1Select(value);
                            return;

                        case 0x37E4:
                        case 0x37E5:
                        case 0x37E6:
                        case 0x37E7:
                            // Expansion interface cassette select (which of two cassette decks).
                            // We only have one deck, so there's nothing to select.
                            return;

                        case 0x37EC:
                            this.fdc.writeCommand(value);
                            return;

                        case 0x37ED:
                            this.fdc.writeTrack(value);
                            return;

                        case 0x37EE:
                            this.fdc.writeSector(value);
                            return;

                        case 0x37EF:
                            this.fdc.writeData(value);
                            return;
                    }
                }

                if (address >= TRS80_MODEL_1_AND_3_KEYBOARD_BEGIN && address < TRS80_MODEL_1_AND_3_KEYBOARD_END) {
                    this.warnOnce("Writing to keyboard location 0x" + toHexWord(address) + ": " + toHexByte(value));
                    return;
                }

                if (address >= TRS80_MODEL_1_AND_3_SCREEN_BEGIN && address < TRS80_MODEL_1_AND_3_SCREEN_END) {
                    this.screen.writeChar(this.getModel3VideoIndex(address), value);
                    return;
                }

                const ramIndex = this.getRamIndex(address);
                if (ramIndex !== undefined) {
                    this.ram[ramIndex] = value;
                }
                return;
            }

            case MemoryMap.MODEL_III_NO_ROM: {
                if (address >= TRS80_MODEL_1_AND_3_KEYBOARD_BEGIN && address < TRS80_MODEL_1_AND_3_KEYBOARD_END) {
                    this.warnOnce("Writing to keyboard location 0x" + toHexWord(address) + ": " + toHexByte(value));
                    return;
                }

                if (address >= TRS80_MODEL_1_AND_3_SCREEN_BEGIN && address < TRS80_MODEL_1_AND_3_SCREEN_END) {
                    this.screen.writeChar(this.getModel3VideoIndex(address), value);
                    return;
                }

                const ramIndex = this.getRamIndex(address);
                if (ramIndex !== undefined) {
                    this.ram[ramIndex] = value;
                }
                return;
            }

            case MemoryMap.MODEL_4: {
                if (address < TRS80_MODEL_4_KEYBOARD_BEGIN) {
                    // RAM.
                    const ramIndex = this.getRamIndex(address);
                    if (ramIndex !== undefined) {
                        this.ram[ramIndex] = value;
                    }
                } else if (address < TRS80_MODEL_4_KEYBOARD_END) {
                    this.warnOnce("Writing to keyboard location 0x" + toHexWord(address) + ": " + toHexByte(value));
                } else {
                    this.screen.writeChar(this.getModel4VideoIndex(address), value);
                }

                break;
            }

            case MemoryMap.ALL_RAM: {
                const ramIndex = this.getRamIndex(address);
                if (ramIndex !== undefined) {
                    this.ram[ramIndex] = value;
                }
                break;
            }
        }
    }

    /**
     * Where a CPU address that the memory map gives to RAM is in our RAM array, or undefined
     * if no RAM is installed there. This is a physical address, the same in every memory map.
     * 48 KB or less is installed from RAM_START up, where the Model I and III have it. A Model 4
     * with 64 KB or more has RAM at every address, the low 14 KB hidden behind the ROM in the
     * Model III map. With 128 KB, port 0x84 can bank part of the second 64 KB in (see
     * {@link updateRamBanking}).
     */
    private getRamIndex(address: number): number | undefined {
        if (this.bankOffset !== 0 && address >= this.bankedHalfStart && address < this.bankedHalfStart + 0x8000) {
            return address + this.bankOffset;
        }
        const ramIndex = this.ram.length + RAM_START > 64*1024 ? address : address - RAM_START;
        return ramIndex >= 0 && ramIndex < this.ram.length ? ramIndex : undefined;
    }

    /**
     * The current Model 4 memory map. Works for Models 1 and 3 too (always returns MODEL_III).
     */
    public getMemoryMap(): MemoryMap {
        return this.model4Config & 0x03;
    }

    /**
     * Where a CPU address is in video memory (an index for {@link Trs80Screen.readChar}) in the
     * given memory map, with the video page that port 0x84 currently selects. Returns undefined
     * if the address isn't video memory in that map.
     */
    public getVideoIndex(address: number, memoryMap: MemoryMap): number | undefined {
        switch (memoryMap) {
            case MemoryMap.MODEL_III:
            case MemoryMap.MODEL_III_NO_ROM:
                return address >= TRS80_MODEL_1_AND_3_SCREEN_BEGIN && address < TRS80_MODEL_1_AND_3_SCREEN_END
                    ? this.getModel3VideoIndex(address)
                    : undefined;

            case MemoryMap.MODEL_4:
                return address >= TRS80_MODEL_4_SCREEN_BEGIN && address < 64*1024
                    ? this.getModel4VideoIndex(address)
                    : undefined;

            case MemoryMap.ALL_RAM:
                return undefined;

            default:
                assertNever(memoryMap);
        }
    }

    /**
     * Where an address in the Model III memory map's 1 KB of video memory is in video memory.
     * Port 0x84's bit 7 picks the page, which only the Model 4 can change from 0.
     */
    private getModel3VideoIndex(address: number): number {
        return address - TRS80_MODEL_1_AND_3_SCREEN_BEGIN + this.getVideoBank() * 1024;
    }

    /**
     * Where an address in the Model 4 memory map's 2 KB of video memory is in video memory.
     * Port 0x84's bit 7 swaps the two pages (see {@link MemoryMap.MODEL_4}).
     */
    private getModel4VideoIndex(address: number): number {
        return (address - TRS80_MODEL_4_SCREEN_BEGIN) ^ ((this.getVideoBank() ^ 1) << 10);
    }

    /**
     * Which video bank is mapped to CPU memory.
     */
    private getVideoBank(): 0 | 1 {
        return (this.model4Config & 0x80) === 0 ? 0 : 1;
    }

    /**
     * Write a block of data to memory.
     *
     * @return the address just past the block.
     */
    public writeMemoryBlock(address: number, values: Uint8Array, startIndex: number = 0, length?: number): number {
        length = length ?? values.length;

        for (let i = 0; i < length; i++) {
            this.writeMemory(address++, values[startIndex + i]);
        }

        return address;
    }

    /**
     * Get a copy of the current memory, as seen by the CPU. Includes the screen (if mapped)
     * but not memory-mapped I/O, such as floppy registers or keyboard.
     */
    public getMemory(): Uint8Array {
        const memory = new Uint8Array(64*1024);

        switch (this.getMemoryMap()) {
            case MemoryMap.MODEL_III: {
                memory.set(this.config.rom);

                // Only applies to the Model 4, but only it can change this value from 0.
                const begin = this.getVideoBank() * 1024;
                this.screen.readChars(memory, TRS80_MODEL_1_AND_3_SCREEN_BEGIN, begin, TRS80_MODEL_1_AND_3_SCREEN_SIZE);

                this.copyRam(memory, RAM_START);
                break;
            }

            case MemoryMap.MODEL_III_NO_ROM: {
                this.copyRam(memory, 0);

                // Only applies to the Model 4, but only it can change this value from 0.
                const begin = this.getVideoBank() * 1024;
                this.screen.readChars(memory, TRS80_MODEL_1_AND_3_SCREEN_BEGIN, begin, TRS80_MODEL_1_AND_3_SCREEN_SIZE);
                break;
            }

            case MemoryMap.MODEL_4: {
                this.copyRam(memory, 0);

                if (this.getVideoBank() === 0) {
                    this.screen.readChars(memory, TRS80_MODEL_4_SCREEN_BEGIN, 1024, 1024);
                    this.screen.readChars(memory, TRS80_MODEL_4_SCREEN_BEGIN + 1024, 0, 1024);
                } else {
                    this.screen.readChars(memory, TRS80_MODEL_4_SCREEN_BEGIN, 0, 2048);
                }

                break;
            }

            case MemoryMap.ALL_RAM:
                this.copyRam(memory, 0);
                break;
        }

        return memory;
    }

    /**
     * Copy the RAM that's installed from the begin address to the top of memory into the
     * CPU's view of memory.
     */
    private copyRam(memory: Uint8Array, begin: number): void {
        for (let address = begin; address < memory.length; address++) {
            const ramIndex = this.getRamIndex(address);
            if (ramIndex !== undefined) {
                memory[address] = this.ram[ramIndex];
            }
        }
    }

    /**
     * Reset cassette edge interrupts.
     */
    public cassetteClearInterrupt(): void {
        this.irqLatch &= ~CASSETTE_IRQ_MASKS;
    }

    /**
     * Check whether the software has enabled these interrupts.
     */
    public cassetteInterruptsEnabled(): boolean {
        return (this.irqMask & CASSETTE_IRQ_MASKS) !== 0;
    }

    // Reset whether we've seen this NMI interrupt if the mask and latch no longer overlap.
    private updateNmiSeen(): void {
        if ((this.nmiLatch & this.nmiMask) === 0) {
            this.nmiSeen = false;
        }
    }

    /**
     * Run a certain number of CPU instructions and schedule another tick.
     */
    private tick(): void {
        const startTStateCount = this.tStateCount;
        while (this.tStateCount < startTStateCount + this.clocksPerTick && this.runningState === RunningState.STARTED) {
            // Check breakpoints.
            if (!this.ignoreInitialInstructionBreakpoint) {
                if (this.breakpoints !== undefined && this.breakpoints[this.z80.regs.pc] !== 0) {
                    this.setRunningState(RunningState.PAUSED);
                    break;
                }
                if (this.z80.regs.pc === this.oneShotBreakpoint) {
                    this.oneShotBreakpoint = undefined;
                    this.setRunningState(RunningState.PAUSED);
                    break;
                }
            }

            this.step();
            this.ignoreInitialInstructionBreakpoint = false;
        }
        // We might have stopped in the step() routine (e.g., with scheduled event).
        if (this.runningState === RunningState.STARTED) {
            this.scheduleNextTick();
        }
    }

    /**
     * Figure out how many CPU cycles we should optimally run,
     * then schedule it to be run later.
     */
    private scheduleNextTick(): void {
        if (this.cassetteMotorOn || (this.keyboard.keyQueue.length > 10 && this.speedMultiplier >= 1)) {
            // Go fast if we're accessing the cassette or pasting. Disable paste detection if
            // we're running slowly, the paste buffer can fill up.
            this.clocksPerTick = Math.round(this.clockHz / 10);
        } else {
            const now = Date.now();
            // Estimate how long since the last tick, but keep it reasonable.
            const elapsedMs = Math.max(Math.min(now - this.prevTime, 100), 1);
            // We spent this much time last time, so execute this many clocks this time.
            this.clocksPerTick = Math.round(this.clockHz * this.speedMultiplier * elapsedMs / 1000);
            this.prevTime = now;

            // console.log("clocksPerTick", this.clocksPerTick, "elapsed", elapsedMs);
        }

        this.cancelTickTimeout();
        this.tickHandle = myRequestAnimationFrame(() => {
            this.tickHandle = undefined;
            this.tick();
        });
    }

    /**
     * Stop the requested animation frame.
     */
    private cancelTickTimeout(): void {
        if (this.tickHandle !== undefined) {
            myCancelAnimationFrame(this.tickHandle);
            this.tickHandle = undefined;
        }
    }

    // Set or reset the timer interrupt.
    private setTimerInterrupt(state: boolean): void {
        if (this.config.modelType === ModelType.MODEL1) {
            if (state) {
                this.irqLatch |= M1_TIMER_IRQ_MASK;
            } else {
                this.irqLatch &= ~M1_TIMER_IRQ_MASK;
            }
        } else {
            if (state) {
                this.irqLatch |= M3_TIMER_IRQ_MASK;
            } else {
                this.irqLatch &= ~M3_TIMER_IRQ_MASK;
            }
        }
    }

    // What to do when the hardware timer goes off.
    private handleTimer(): void {
        this.setTimerInterrupt(true);
    }

    // Set the state of the reset button interrupt.
    private resetButtonInterrupt(state: boolean): void {
        if (state) {
            this.nmiLatch |= RESET_NMI_MASK;
        } else {
            this.nmiLatch &= ~RESET_NMI_MASK;
        }
        this.updateNmiSeen();
    }

    // Set the state of the disk motor off interrupt.
    public diskMotorOffInterrupt(state: boolean): void {
        if (state) {
            this.nmiLatch |= DISK_MOTOR_OFF_NMI_MASK;
        } else {
            this.nmiLatch &= ~DISK_MOTOR_OFF_NMI_MASK;
        }
        this.updateNmiSeen();
    }

    // Set the state of the disk interrupt.
    public diskIntrqInterrupt(state: boolean): void {
        if (this.config.modelType === ModelType.MODEL1) {
            // The Model I's expansion interface puts INTRQ in bit 6 of the interrupt latch (read at
            // 0x37E0) and raises INT while it's set. It follows the controller's INTRQ line, so
            // nothing acknowledges it except the controller dropping INTRQ.
            if (state) {
                this.irqLatch |= M1_DISK_IRQ_MASK;
            } else {
                this.irqLatch &= ~M1_DISK_IRQ_MASK;
            }
        } else {
            if (state) {
                this.nmiLatch |= DISK_INTRQ_NMI_MASK;
            } else {
                this.nmiLatch &= ~DISK_INTRQ_NMI_MASK;
            }
            this.updateNmiSeen();
        }
    }

    // Set the state of the disk interrupt.
    public diskDrqInterrupt(state: boolean): void {
        // No effect.
    }

    // Reset the controller to a known state.
    private resetCassette() {
        this.setCassetteState(CassetteState.CLOSE);
    }

    // Get a byte from the I/O port.
    private getCassetteByte(): number {
        // If the motor's running, and we're reading a byte, then get into read mode.
        if (this.cassetteMotorOn) {
            this.setCassetteState(CassetteState.READ);
        }

        // Clear any interrupt that may have triggered this read.
        this.cassetteClearInterrupt();

        // Cassette owns bits 0 and 7.
        let b = 0;
        if (this.cassetteFlipFlop) {
            b |= 0x80;
        }
        if (this.config.modelType !== ModelType.MODEL1 && this.cassetteLastNonZeroValue === CassetteValue.POSITIVE) {
            b |= 0x01;
        }
        return b;
    }

    // Write to the cassette port. We don't support writing tapes, but this is used
    // for 500-baud reading to trigger the next analysis of the tape.
    private putCassetteByte(b: number) {
        if (this.cassetteMotorOn) {
            if (this.cassetteState === CassetteState.READ) {
                this.updateCassette();
                this.cassetteFlipFlop = false;
            }
        } else {
            const audioValue = CASSETTE_BITS_TO_AUDIO_VALUE[b];
            this.soundPlayer.setAudioValue(audioValue, audioValue, this.tStateCount, this.clockHz);
        }
    }

    // Kick off the reading process when doing 1500-baud reads.
    private kickOffCassette() {
        if (this.cassetteMotorOn &&
                    this.cassetteState === CassetteState.CLOSE &&
                    this.cassetteInterruptsEnabled()) {

            // Kick off the process.
            this.cassetteRiseInterrupt();
            this.cassetteFallInterrupt();
        }
    }

    // Turn the motor on or off.
    private setCassetteMotor(cassetteMotorOn: boolean) {
        if (cassetteMotorOn !== this.cassetteMotorOn) {
            if (cassetteMotorOn) {
                this.cassetteFlipFlop = false;
                this.cassetteLastNonZeroValue = CassetteValue.NEUTRAL;

                // Waits a second before kicking off the cassette.
                if (this.config.modelType !== ModelType.MODEL1) {
                    this.kickOffCassetteHandle = this.eventScheduler.add(undefined,
                        this.tStateCount + this.clockHz, () => this.kickOffCassette());
                }
            } else {
                this.setCassetteState(CassetteState.CLOSE);
                if (this.kickOffCassetteHandle !== undefined) {
                    this.eventScheduler.cancel(this.kickOffCassetteHandle);
                    this.kickOffCassetteHandle = undefined;
                }
            }
            this.cassetteMotorOn = cassetteMotorOn;

            if (cassetteMotorOn) {
                this.cassettePlayer.onMotorStart();
            } else {
                this.cassettePlayer.onMotorStop();
            }
        }
    }

    // Read some of the cassette to see if we should be triggering a rise/fall interrupt.
    private updateCassette() {
        if (this.cassetteMotorOn && this.setCassetteState(CassetteState.READ) >= 0) {
            // See how many samples we should have read by now.
            const samplesToRead = Math.round((this.tStateCount - this.cassetteMotorOnClock) *
                this.cassettePlayer.samplesPerSecond / this.clockHz);

            // Catch up.
            while (this.cassetteSamplesRead < samplesToRead) {
                const sample = this.cassettePlayer.readSample();
                this.cassetteSamplesRead++;

                // Convert to state, where neutral is some noisy in-between state.
                let cassetteValue = CassetteValue.NEUTRAL;
                if (sample > CASSETTE_THRESHOLD) {
                    cassetteValue = CassetteValue.POSITIVE;
                } else if (sample < -CASSETTE_THRESHOLD) {
                    cassetteValue = CassetteValue.NEGATIVE;
                }

                // See if we've changed value.
                if (cassetteValue !== this.cassetteValue) {
                    if (cassetteValue === CassetteValue.POSITIVE) {
                        // Positive edge.
                        this.cassetteFlipFlop = true;
                        this.cassetteRiseInterrupt();
                    } else if (cassetteValue === CassetteValue.NEGATIVE) {
                        // Negative edge.
                        this.cassetteFlipFlop = true;
                        this.cassetteFallInterrupt();
                    }

                    this.cassetteValue = cassetteValue;
                    if (cassetteValue !== CassetteValue.NEUTRAL) {
                        this.cassetteLastNonZeroValue = cassetteValue;
                    }
                }
            }
        }
    }

    // Returns 0 if the state was changed, 1 if it wasn't, and -1 on error.
    private setCassetteState(newState: CassetteState): number {
        const oldCassetteState = this.cassetteState;

        // See if we're changing anything.
        if (oldCassetteState === newState) {
            return 1;
        }

        // Once in error, everything will fail until we close.
        if (oldCassetteState === CassetteState.FAIL && newState !== CassetteState.CLOSE) {
            return -1;
        }

        // Change things based on new state.
        switch (newState) {
            case CassetteState.READ:
                this.openCassetteFile();
                break;
        }

        // Update state.
        this.cassetteState = newState;

        return 0;
    }

    // Open file, get metadata, and get read to read the tape.
    private openCassetteFile(): void {
        // TODO open/rewind cassette?

        // Reset the clock.
        this.cassetteMotorOnClock = this.tStateCount;
        this.cassetteSamplesRead = 0;
    }

    // Saw a positive edge on cassette.
    private cassetteRiseInterrupt(): void {
        this.cassetteRiseInterruptCount++;
        this.irqLatch = (this.irqLatch & ~M3_CASSETTE_RISE_IRQ_MASK) |
            (this.irqMask & M3_CASSETTE_RISE_IRQ_MASK);
    }

    // Saw a negative edge on cassette.
    private cassetteFallInterrupt(): void {
        this.cassetteFallInterruptCount++;
        this.irqLatch = (this.irqLatch & ~M3_CASSETTE_FALL_IRQ_MASK) |
            (this.irqMask & M3_CASSETTE_FALL_IRQ_MASK);
    }

    /**
     * Clear screen and home cursor.
     */
    private cls(): void {
        this.screen.cls();
        this.positionCursor(0, 0);
    }

    /**
     * Move the cursor (where the ROM's write routine will write to next) to the
     * given location.
     *
     * @param col 0-based text column.
     * @param row 0-based text row.
     */
    private positionCursor(col: number, row: number): void {
        const address = TRS80_MODEL_1_AND_3_SCREEN_BEGIN + row*TRS80_MODEL_1_AND_3_SCREEN_WIDTH_IN_CHARS + col;

        // This works on Model III, not sure if it works on Model I or in wide mode. After a reset the
        // Model 4 is in the Model III's memory map with a Model III-style ROM, which keeps its cursor
        // pointer at the same place. RAM at 0x4020 is in the same place in every memory map.
        this.writeMemory(0x4020, lo(address));
        this.writeMemory(0x4021, hi(address));
    }

    /**
     * Run a TRS-80 program. The exact behavior depends on the type of program. A hard disk needs a maker of boot disks
     * (see {@link setHardDiskBootDiskMaker}).
     */
    public runTrs80File(trs80File: Trs80File): void {
        this.ejectAllFloppyDisks();

        if (isFloppy(trs80File)) {
            this.runFloppyDisk(trs80File);
        } else if (isHardDisk(trs80File)) {
            this.loadHardDisk(trs80File, 0);
            this.reset();
        } else {
            switch (trs80File.className) {
                case "CmdProgram":
                    this.runCmdProgram(trs80File);
                    break;
                case "Cassette":
                    // Run the first file. Assume there's always at least one.
                    this.runTrs80File(trs80File.files[0].file);
                    break;
                case "SystemProgram":
                    this.runSystemProgram(trs80File);
                    break;
                case "BasicProgram":
                    this.runBasicProgram(trs80File);
                    break;
                case "Level1Program":
                    this.runLevel1Program(trs80File);
                    break;
                default:
                    console.error("Don't know how to run", trs80File);
                    break;
            }
        }
    }

    /**
     * Load a CMD program into memory and run it.
     */
    public runCmdProgram(cmdProgram: CmdProgram): void {
        if (this.config.modelType === ModelType.MODEL4 && isModel4CmdProgram(cmdProgram)) {
            this.runModel4CmdProgram(cmdProgram);
            return;
        }

        this.resetForProgram();
        this.eventScheduler.add(undefined, this.tStateCount + this.clockHz*0.1, () => {
            this.cls();

            for (const chunk of cmdProgram.chunks) {
                if (chunk.className === "CmdLoadBlockChunk") {
                    this.writeMemoryBlock(chunk.address, chunk.loadData);
                } else if (chunk.className === "CmdTransferAddressChunk") {
                    // Play it safe.
                    this.setStackPointer(0x0000);

                    this.startExecutable(chunk.address);

                    // Don't load any more after this. I assume on a real machine the jump
                    // happens immediately and CMD parsing ends.
                    break;
                }
            }
        });
    }

    /**
     * Run a TRSDOS 6 program on a Model 4. It needs the DOS loaded, so instead of loading it into memory
     * we boot a DOS disk whose AUTO command runs it, from a disk in drive 1. The disks come from the
     * maker that the app set with {@link setAutoRunDiskMaker}.
     *
     * @throws Error if the app didn't set a maker.
     */
    private runModel4CmdProgram(cmdProgram: CmdProgram): void {
        const maker = this.autoRunDiskMaker;
        if (maker === undefined) {
            throw new Error("Model 4 programs run from an LS-DOS disk, which this app can't make");
        }
        const {systemDisk, programDisk} = maker(cmdProgram);
        this.loadFloppyDisk(systemDisk, 0);
        this.loadFloppyDisk(programDisk, 1);
        this.reset();
    }

    /**
     * Set the function that makes the disks to run a Model 4 CMD program from. The emulator can't make
     * them itself without depending on the disk code, so the app that has it passes it in.
     *
     * @param maker the function, or undefined for none, which makes running a Model 4 program fail.
     */
    public setAutoRunDiskMaker(maker: AutoRunDiskMaker | undefined): void {
        this.autoRunDiskMaker = maker;
    }

    /**
     * Set the function that makes the floppies that boot hard disks. With it, whenever the ROM looks for a disk to
     * boot (at power-on, after a reset, or for the DOS's own BOOT command) and there's a hard disk in hard drive 0 but
     * no floppy in drive 0, the machine boots from the hard disk. The floppy is there only while the DOS starts,
     * unless the function says that it stays. The emulator can't make it itself without depending on the disk code, so
     * the app that has it passes it in.
     *
     * @param maker the function, or undefined for none, which leaves the ROM without a disk.
     */
    public setHardDiskBootDiskMaker(maker: HardDiskBootDiskMaker | undefined): void {
        this.hardDiskBootDiskMaker = maker;
    }

    /**
     * Load a system program into memory and run it.
     */
    public runSystemProgram(systemProgram: SystemProgram): void {
        this.resetForProgram();
        this.eventScheduler.add(undefined, this.tStateCount + this.clockHz*0.1, () => {
            this.cls();

            for (const chunk of systemProgram.chunks) {
                this.writeMemoryBlock(chunk.loadAddress, chunk.data);
            }

            // Do what the SYSTEM command does.
            this.setStackPointer(0x4288);

            // Handle programs that don't define an entry point address.
            let entryPointAddress = systemProgram.entryPointAddress;
            if (entryPointAddress === 0) {
                const guessAddress = systemProgram.guessEntryAddress();
                if (guessAddress !== undefined) {
                    entryPointAddress = guessAddress;
                }
            }
            this.startExecutable(entryPointAddress);
        });
    }

    /**
     * Load a Level 1 program into memory and run it: Basic programs with RUN, machine
     * language ones by jumping to them.
     */
    public runLevel1Program(level1Program: Level1Program): void {
        const level1Type = level1Program.guessLevel1Type();
        switch (level1Type) {
            case Level1Type.BASIC:
                this.runLevel1BasicProgram(level1Program);
                break;

            case Level1Type.SYSTEM:
            case Level1Type.UNKNOWN:
                this.runLevel1SystemProgram(level1Program);
                break;

            default:
                assertNever(level1Type);
        }
    }

    /**
     * Load a Level 1 Basic program into memory the way CLOAD does, then type RUN.
     */
    private runLevel1BasicProgram(level1Program: Level1Program): void {
        this.resetForProgram();

        // Level 1 asks no startup questions, so just wait for its prompt. Clear the screen first,
        // or the prompt from before the reset would count, and the ROM's startup would then
        // erase the program.
        this.cls();
        this.whenScreenShows("READY", 10, () => {
            this.writeMemoryBlock(level1Program.startAddress, level1Program.getData());

            // CLOAD (0x0EE9 in the ROM) stores the tape's end address, which is exclusive,
            // as the end of the program text.
            this.writeMemory(LEVEL1_PROGRAM_END_ADDRESS, lo(level1Program.endAddress));
            this.writeMemory(LEVEL1_PROGRAM_END_ADDRESS + 1, hi(level1Program.endAddress));

            this.keyboard.simulateKeyboardText("RUN\n");
        });
    }

    /**
     * Load a Level 1 machine language program into memory and jump to it, as SYSTEM does.
     */
    private runLevel1SystemProgram(level1Program: Level1Program): void {
        this.resetForProgram();
        this.eventScheduler.add(undefined, this.tStateCount + this.clockHz*0.1, () => {
            this.cls();

            this.writeMemoryBlock(level1Program.startAddress, level1Program.getData());

            // Do what the SYSTEM command does.
            this.setStackPointer(0x4288);

            // Handle programs that don't define an entry point address.
            const entryPointAddress = level1Program.entryPointAddress ?? (level1Program.startAddress + 4);
            this.startExecutable(entryPointAddress);
        });
    }

    /**
     * Load a Basic program into memory and run it.
     */
    public runBasicProgram(basicProgram: BasicProgram): void {
        this.resetForProgram();

        // Wait for Cass? (Model III and 4 only) and Memory Size?
        this.eventScheduler.add(undefined, this.tStateCount + this.clockHz*0.1, () => {
            // Press Enter for each question. The Model I doesn't ask Cass?. Enter for Memory
            // Size? means the ROM tests memory, which takes a couple of seconds. On the Model III
            // and 4, "0" would skip the test, but the ROM only takes it with 48 KB installed.
            const startupAnswers = this.config.modelType === ModelType.MODEL1 ? "\n" : "\n\n";
            this.keyboard.simulateKeyboardText(startupAnswers);

            this.whenScreenShows("READY", 10, () => {
                this.loadBasicProgram(basicProgram);
                this.keyboard.simulateKeyboardText("RUN\n");
            });
        });
    }

    /**
     * Whether the screen shows this text anywhere, ignoring line breaks.
     */
    private screenShows(text: string): boolean {
        return this.screen.asString().includes(text);
    }

    /**
     * Call the callback once the screen shows this text, checking every 50 ms of emulated time.
     * Gives up with an error after maxSeconds of emulated time. A reset cancels the wait.
     */
    private whenScreenShows(text: string, maxSeconds: number, callback: () => void): void {
        const deadline = this.tStateCount + maxSeconds*this.clockHz;
        const check = () => {
            const shown = this.screenShows(text);
            if (shown) {
                callback();
            } else if (this.tStateCount >= deadline) {
                console.error(`Gave up waiting for "${text}" on the screen`);
            } else {
                this.eventScheduler.add(undefined, this.tStateCount + Math.round(this.clockHz*0.05), check);
            }
        };
        check();
    }

    /**
     * Get the address of the first line of the Basic program, or a string explaining the error.
     */
    private getBasicAddress(): number | string {
        const addr = word(this.readMemory(0x40A5), this.readMemory(0x40A4));
        if (addr < 0x4200) {
            return `Basic load address is uninitialized (0x${toHexWord(addr)})`;
        }

        return addr;
    }

    /**
     * Load a Basic program into memory, replacing the one that's there. Does not run it.
     */
    public loadBasicProgram(basicProgram: BasicProgram): void {
        // Find address to load to.
        const addrOrError = this.getBasicAddress();
        if (typeof(addrOrError) === "string") {
            console.error(addrOrError);
            return;
        }
        let addr = addrOrError;

        // Terminate current line (if any) and set up the new one.
        let lineStart: number | undefined;
        const newLine = () => {
            if (lineStart !== undefined) {
                // End-of-line marker.
                this.writeMemory(addr++, 0);

                // Update previous line's next-line pointer.
                this.writeMemory(lineStart, lo(addr));
                this.writeMemory(lineStart + 1, hi(addr));
            }

            // Remember address of next-line pointer.
            lineStart = addr;

            // Next-line pointer.
            this.writeMemory(addr++, 0);
            this.writeMemory(addr++, 0);
        };

        // Write elements to memory.
        for (const e of basicProgram.elements) {
            if (e.offset !== undefined) {
                if (e.elementType === ElementType.LINE_NUMBER) {
                    newLine();
                }

                // Write element.
                addr = this.writeMemoryBlock(addr, basicProgram.binary, e.offset, e.length);
            }
        }

        newLine();

        // End of Basic program pointer.
        this.writeMemory(0x40F9, lo(addr));
        this.writeMemory(0x40FA, hi(addr));

        // Start of array variables pointer.
        this.writeMemory(0x40FB, lo(addr));
        this.writeMemory(0x40FC, hi(addr));

        // Start of free memory pointer.
        this.writeMemory(0x40FD, lo(addr));
        this.writeMemory(0x40FE, hi(addr));
    }

    /**
     * Remove floppy disks from all drives.
     */
    public ejectAllFloppyDisks(): void {
        for (let i = 0; i < FLOPPY_DRIVE_COUNT; i++) {
            this.loadFloppyDisk(undefined, i);
        }
    }

    /**
     * Load the floppy disk into the specified drive. While drive 0 has the floppy that's booting a hard disk, a floppy
     * for that drive waits until the DOS has started, since the DOS needs the other one until then. After that it
     * replaces the other one, even if that's one that stays.
     *
     * @param floppyDisk the floppy, or undefined to unmount.
     * @param driveNumber the drive number, 0-based.
     */
    public loadFloppyDisk(floppyDisk: FloppyDisk | undefined, driveNumber: number): void {
        if (driveNumber === 0 && this.hardDiskBootDisk !== undefined && !this.hardDiskBootDone) {
            this.heldFloppyDisk = floppyDisk;
        } else {
            if (driveNumber === 0) {
                this.forgetHardDiskBootDisk();
            }
            this.fdc.loadFloppyDisk(floppyDisk, driveNumber);
        }
    }

    /**
     * Get the floppy mounted on this (0-based) drive number, or undefined if no floppy is mounted on that drive.
     * If drive 0 has the floppy that's booting a hard disk, this is that one, or the one that's waiting for the
     * drive (see {@link loadFloppyDisk}).
     */
    public getFloppyDisk(driveNumber: number): FloppyDisk | undefined {
        return (driveNumber === 0 ? this.heldFloppyDisk : undefined) ?? this.fdc.getFloppyDisk(driveNumber);
    }

    /**
     * Disconnect the hard disks from all hard drives.
     */
    public ejectAllHardDisks(): void {
        for (let i = 0; i < HARD_DRIVE_COUNT; i++) {
            this.loadHardDisk(undefined, i);
        }
    }

    /**
     * Connect a hard disk to the specified hard drive. The stock ROMs can't boot from one, so it's used from
     * a DOS that was booted from a floppy and that has a hard disk driver, unless we can make a floppy to boot it
     * (see {@link setHardDiskBootDiskMaker}).
     *
     * @param hardDisk the hard disk, or undefined to disconnect it.
     * @param driveNumber the hard drive number, 0-based, up to HARD_DRIVE_COUNT - 1. These are separate from
     * the floppy drives.
     * @param writeProtected whether the drive's write protect switch is on, so that writes do nothing.
     */
    public loadHardDisk(hardDisk: HardDisk | undefined, driveNumber: number, writeProtected: boolean = false): void {
        if (driveNumber === 0 && hardDisk !== this.getHardDisk(0)) {
            // It was for the previous disk.
            this.ejectHardDiskBootDisk();
        }
        this.hardDiskController.loadHardDisk(hardDisk, driveNumber, writeProtected);
    }

    /**
     * Get the hard disk connected to this (0-based) hard drive number, or undefined if there's none.
     */
    public getHardDisk(driveNumber: number): HardDisk | undefined {
        return this.hardDiskController.getHardDisk(driveNumber);
    }

    /**
     * Load a floppy and reboot into it.
     */
    private runFloppyDisk(floppyDisk: FloppyDisk): void {
        // Mount floppy.
        this.loadFloppyDisk(floppyDisk, 0);

        // Reboot.
        this.reset();
    }

    /**
     * Pulls the Basic program currently in memory, or returns a string with an error.
     */
    public getBasicProgramFromMemory(): BasicProgram | string {
        const addrOrError = this.getBasicAddress();
        if (typeof(addrOrError) === "string") {
            return addrOrError;
        }
        let addr = addrOrError as number;

        // Walk through the program lines to find the end.
        const beginAddr = addr;
        while (true) {
            // Find end address.
            const nextLine = word(this.readMemory(addr + 1), this.readMemory(addr));
            if (nextLine === 0) {
                break;
            }
            if (nextLine < addr) {
                // Error, went backward.
                return `Next address 0x${toHexWord(nextLine)} is less than current address 0x${toHexWord(addr)}`;
            }
            addr = nextLine;
        }
        const endAddr = addr + 2;

        // Put together the binary of just the program.
        const binary = new Uint8Array(endAddr - beginAddr + 1);
        binary[0] = BASIC_HEADER_BYTE;
        for (let address = beginAddr; address < endAddr; address++) {
            binary[address - beginAddr + 1] = this.readMemory(address);
        }

        // Decode the program.
        const basic = decodeBasicProgram(binary);
        if (basic === undefined) {
            return "Basic couldn't be decoded";
        }

        return basic;
    }
}
