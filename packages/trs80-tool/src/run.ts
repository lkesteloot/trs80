import fs from "fs";
import path from "path";
import util from "util";
import {colors} from "./colors.js";
import {
    BasicLevel, Config, FLOPPY_DRIVE_COUNT, getDefaultRamSize, Keyboard,
    LinePrinter, ModelType, modelTypeFromNumber, modelTypeToNumber, RunningState, SilentSoundPlayer, Trs80, Trs80Screen,
    ScreenMode, model1ScreenCodeToModel3, VIDEO_MEMORY_SIZE,
} from "trs80-emulator";
import {bootModelToString, makeAutoRunDisks, makeHardDiskBootFloppyFor} from "trs80-disk";
import {NODE_TEMPLATES} from "./disk/NodeTemplates.js";
import {findCursorVideoIndex} from "./cursor.js";
import {warnIfShortHardDisk} from "./InputFile.js";
import {canRunFile, planDrives, planRun} from "./RunModel.js";
import {findHardDiskPartitions, FloppyDisk, type HdvHardDisk, isFloppy, isGzipName, isHardDisk, Trs80File } from "trs80-base";
import { AudioFileCassettePlayer } from "trs80-cassette-player";
import { AudioFile } from "trs80-cassette";
import { readTrs80File, ToolError, wrapText, writeOutputFile } from "./utils.js";
import {LogLevel, TRS80_FLOPPY_LOGGER, MAIN_SINK, makeBatchingSink } from "z80-logger";

// Size of the largest screen we draw, for the cache of what's drawn.
const MAX_SCREEN_SIZE = 80*24;

// Indent of the continuation lines of a wrapped log message.
const LOG_WRAP_INDENT = 4;

/**
 * Class to update a VT-100 screen.
 */
class Vt100Control {
    // Cursor position, 1-based, relative to where it was when we started the program.
    private row: number = 1;
    private col: number = 1;
    private savedRow: number = 1;
    private savedCol: number = 1;

    /**
     * Save the current position, and think of it as being at the specified location.
     */
    public saveCursorPositionAs(row: number, col: number): void {
        process.stdout.write("\x1b7");
        this.savedRow = row;
        this.savedCol = col;
    }

    /**
     * Restore the position to where it was when {@link saveCursorPositionAs} was called.
     */
    public restoreCursorPosition(): void {
        process.stdout.write("\x1b8");
        this.row = this.savedRow;
        this.col = this.savedCol;
    }

    /**
     * Move cursor to specified location.
     *
     * @param row 1-based line number.
     * @param col 1-base column number.
     */
    public moveTo(row: number, col: number): void {
        if (row < this.row) {
            process.stdout.write("\x1b[" + (this.row - row) + "A");
        } else if (row > this.row) {
            process.stdout.write("\x1b[" + (row - this.row) + "B");
        }

        if (col < this.col) {
            process.stdout.write("\x1b[" + (this.col - col) + "D");
        } else if (col > this.col) {
            process.stdout.write("\x1b[" + (col - this.col) + "C");
        }

        this.row = row;
        this.col = col;
    }

    /**
     * Inform us that the cursor has moved forward count character.
     */
    public advancedCol(count: number = 1): void {
        this.col += count;
    }

    /**
     * Inform us that the cursor has moved down count rows and reset back to the left column.
     */
    public advancedRow(count: number = 1): void {
        this.row += count;
        this.col = 1;
    }

    /**
     * Clear the display from the cursor to the end of the line. Does not move the cursor.
     */
    public clearToEndOfLine(): void {
        process.stdout.write("\x1B[K");
    }
}

/**
 * Screen implementation for an ANSI TTY.
 */
class TtyScreen extends Trs80Screen {
    // The machine we draw, for finding its cursor, or undefined before it's made.
    private readonly getTrs80: () => Trs80 | undefined;
    // The size, in characters, that the frame and the cache of what's drawn are for.
    private drawnWidth = 64;
    private drawnHeight = 16;
    // Cache of what we've drawn already.
    private readonly drawnScreen = new Uint8Array(MAX_SCREEN_SIZE);
    private readonly vt100Control = new Vt100Control();
    private readonly logMessages: { level: LogLevel, message: string }[] = [];
    // The console's methods before captureConsole() replaced them, for exit() to restore.
    private readonly savedConsole = {
        log: console.log,
        info: console.info,
        debug: console.debug,
        warn: console.warn,
        error: console.error,
    };
    public readonly printer = new class extends LinePrinter {
        constructor(private ttyScreen: TtyScreen) {
            super();
        }

        printLine(line: string): void {
            this.ttyScreen.logSink(LogLevel.INFO, "Printer: " + line);
        }
    }(this);
    private lastCursorIndex: number | undefined = undefined;
    private lastUnderscoreIndex = 0;
    private drive: number | undefined = undefined;
    // The timer that keeps the cursor up to date, for exit() to stop.
    private readonly cursorTimer: ReturnType<typeof setInterval>;
    // Redraws on a terminal resize. Kept so that exit() can stop listening.
    private readonly resizeListener = () => this.redraw();
    // False after exit(), when nothing more should be drawn.
    private active = true;

    constructor(getTrs80: () => Trs80 | undefined, config: Config) {
        super();
        this.getTrs80 = getTrs80;
        this.config = config;
        this.drawFrame();
        this.vt100Control.saveCursorPositionAs(this.height + 3, 1);
        this.captureConsole();

        // Update cursor periodically. Have to do this on a timer since the memory location
        // can be updated anytime.
        this.cursorTimer = setInterval(() => this.checkCursorPosition(false), 10);

        // Resizing the window might require redrawing the log.
        process.stdout.on("resize", this.resizeListener);
    }

    /**
     * Width of what the screen shows, in characters, which depends on the screen mode and
     * whether characters are expanded.
     */
    private get width(): number {
        return this.getVisibleDimensions().width;
    }

    /**
     * Height of what the screen shows, in characters.
     */
    private get height(): number {
        return this.getVisibleDimensions().height;
    }

    /**
     * Whether the frame we drew is a different size from what the screen shows now.
     */
    private get sizeChanged(): boolean {
        return this.width !== this.drawnWidth || this.height !== this.drawnHeight;
    }

    /**
     * Move the cursor below the screen and give the console back, so that whatever's printed
     * after this goes below the screen. Also stops the timer and the listener that keep the screen up to
     * date, so that nothing more is drawn: the screen can't be used after this.
     */
    public exit(): void {
        // The machine stops with whatever drive it last used still lit; the screen left behind shows none.
        this.showDrive(undefined);
        this.active = false;
        clearInterval(this.cursorTimer);
        process.stdout.off("resize", this.resizeListener);
        this.vt100Control.moveTo(this.height + 3, 1);
        Object.assign(console, this.savedConsole);
    }

    /**
     * Send console output to the log beside the screen. Written to the terminal, it would
     * draw over the screen and throw off our idea of where the cursor is. Undone by {@link exit}.
     */
    private captureConsole(): void {
        const sink = makeBatchingSink(this.logSink.bind(this));
        const makeMethod = (level: LogLevel) => (...args: unknown[]) => sink(level, util.format(...args));
        console.log = console.info = console.debug = makeMethod(LogLevel.INFO);
        console.warn = console.error = makeMethod(LogLevel.WARN);
    }

    /**
     * Draw the frame around the screen.
     */
    private drawFrame(): void {
        // Draw frame.
        const color = colors.frame;
        process.stdout.write(color("+" + "-".repeat(this.width) + "+\n"));
        for (let row = 0; row < this.height; row++) {
            process.stdout.write(color("|" + " ".repeat(this.width) + "|\n"));
        }
        process.stdout.write(color("+" + "-".repeat(this.width) + "+\n"));
        // Clear line below the screen, in case it got garbled.
        this.vt100Control.clearToEndOfLine();
        this.vt100Control.advancedRow(this.height + 2);
    }

    /**
     * Also draw the character if it's visible.
     */
    writeChar(address: number, value: number): void {
        super.writeChar(address, value);
        this.updateScreenIfActive();
    }

    /**
     * Also redraw, since the start address moves what's shown.
     */
    protected setDisplayOffset(offset: number): void {
        super.setDisplayOffset(offset);
        this.updateScreenIfActive();
    }

    /**
     * Also redraw, since the mode changes the size of the screen.
     */
    setScreenMode(screenMode: ScreenMode): void {
        super.setScreenMode(screenMode);
        this.updateScreenIfActive();
    }

    /**
     * Also redraw, since expanded characters halve the width of the screen.
     */
    setExpandedCharacters(expanded: boolean): void {
        super.setExpandedCharacters(expanded);
        this.updateScreenIfActive();
    }

    /**
     * Also redraw, since the same character codes now look different.
     */
    setInverseVideo(inverseVideo: boolean): void {
        const changed = inverseVideo !== this.getInverseVideo();
        super.setInverseVideo(inverseVideo);
        if (changed && this.active) {
            this.updateScreen(true);
        }
    }

    /**
     * Redraw what's changed, unless we've exited and nothing more should be drawn.
     */
    private updateScreenIfActive(): void {
        if (this.active) {
            this.updateScreen(false);
        }
    }

    /**
     * Add a message to the log beside the screen. A message with several lines becomes several
     * messages, and other control characters become spaces, since writing them would move the
     * cursor. Messages that arrive after {@link exit} (from a logger that was still batching) are dropped.
     */
    public logSink(level: LogLevel, message: string): void {
        if (!this.active) {
            return;
        }
        for (const line of message.split(/\r?\n/)) {
            this.logMessages.push({level, message: line.replace(/[\x00-\x1F\x7F]/g, " ")});
        }
        while (this.logMessages.length > this.height + 2) {
            this.logMessages.shift();
        }
        this.redrawLogMessages();
    }

    // Drive is on (0-3) or all off (undefined).
    public showDrive(drive: number | undefined): void {
        if (drive !== this.drive) {
            this.drive = drive;
            this.redrawDrive();
        }
    }

    /**
     * Redraw any characters that have changed since the old screen.
     */
    private updateScreen(force: boolean): void {
        if (this.sizeChanged) {
            // The size changed, so the frame and everything in it has to be redrawn.
            this.redraw();
            return;
        }

        const width = this.width;
        const visibleChars = this.getVisibleChars();
        let row = 1;
        let col = 1;

        for (let i = 0; i < visibleChars.length; i++) {
            // Draw a space at the current cursor.
            let value = i === this.lastCursorIndex ? 32 : visibleChars[i];
            if (this.config.modelType === ModelType.MODEL1) {
                // Level 2 used the letters from values 0 to 31. (With the original character
                // generator the machine's video RAM reads back with bit 6 computed, so it never
                // holds those values and this does nothing.)
                value = model1ScreenCodeToModel3(value);
            }

            if (force || value !== this.drawnScreen[i]) {
                // Keep track of where we saw our last underscore, for Level 1 support.
                if (value === 95) {
                    this.lastUnderscoreIndex = i;
                }

                // In inverse video mode, the high bit inverts the character instead of
                // selecting graphics.
                const inverse = this.getInverseVideo() && value >= 128;
                const ch = inverse
                    ? colors.inverse(TtyScreen.trs80ToTerminal(value - 128))
                    : TtyScreen.trs80ToTerminal(value);

                // Draw at location.
                this.vt100Control.moveTo(row + 1, col + 1);
                process.stdout.write(ch);
                this.vt100Control.advancedCol();

                this.drawnScreen[i] = value;
            }

            col += 1;
            if (col === width + 1) {
                col = 1;
                row += 1;
            }
        }
    }

    private redrawDrive(): void {
        for (let drive = 0; drive < FLOPPY_DRIVE_COUNT; drive++) {
            const ch = drive === this.drive ? "\u2022" : "|";
            const color = drive === this.drive ? colors.frameActive : colors.frame;
            this.vt100Control.moveTo(this.height - drive + 1, this.width + 2);
            process.stdout.write(color(ch));
            this.vt100Control.advancedCol();
        }
    }

    /**
     * Redraw from memory.
     */
    public redraw(): void {
        const sizeChanged = this.sizeChanged;
        this.drawnWidth = this.width;
        this.drawnHeight = this.height;
        this.vt100Control.restoreCursorPosition();
        this.vt100Control.moveTo(1, 1);
        if (sizeChanged) {
            // Erase the old, differently-sized frame.
            process.stdout.write("\x1B[J");
        }
        this.drawFrame();
        if (sizeChanged) {
            // The cursor is now below the new frame.
            this.vt100Control.saveCursorPositionAs(this.height + 3, 1);
        }
        this.updateScreen(true);
        this.redrawLogMessages();
        this.redrawDrive();
    }

    /**
     * Check RAM for the cursor position and update it.
     *
     * @param forceUpdate force the position update even if it hasn't changed in simulation.
     */
    private checkCursorPosition(forceUpdate: boolean): void {
        // Figure out where the cursor is on the screen.
        let cursorIndex: number;
        if (this.config.basicLevel === BasicLevel.LEVEL1) {
            // We don't know where the cursor position is stored in Level 1. Guess based on the last
            // underscore we saw.
            cursorIndex = this.lastUnderscoreIndex;
        } else {
            const trs80 = this.getTrs80();
            const videoIndex = trs80 === undefined ? undefined : findCursorVideoIndex(trs80);
            if (videoIndex === undefined) {
                return;
            }
            // The screen starts at the CRTC's start address.
            const displayedIndex = (videoIndex - this.displayOffset + VIDEO_MEMORY_SIZE) % VIDEO_MEMORY_SIZE;
            cursorIndex = this.displayedIndexToVisibleIndex(displayedIndex);
        }

        // Ignore bad values.
        const width = this.width;
        if (cursorIndex < 0 || cursorIndex >= width*this.height) {
            return;
        }

        this.lastCursorIndex = cursorIndex;
        this.updateScreen(false);

        // 1-based.
        const row = Math.floor(cursorIndex / width) + 1;
        const col = cursorIndex % width + 1;

        // Adjust for frame.
        this.vt100Control.moveTo(row + 1, col + 1);
    }

    /**
     * Redraw the log messages to the right of the screen, wrapping long ones, and
     * showing as many of the newest lines as fit.
     */
    public redrawLogMessages(): void {
        const terminalColumns = process.stdout.columns ?? 80;
        const messageColumn = this.width + 2;
        const maxMessageLength = Math.max(terminalColumns - messageColumn - 1, 0);

        // Wrap each message, leaving room for the space that separates it from the frame.
        const lines: { level: LogLevel, text: string }[] = [];
        for (const logEvent of this.logMessages) {
            for (const text of wrapText(logEvent.message, maxMessageLength - 1, LOG_WRAP_INDENT)) {
                lines.push({level: logEvent.level, text});
            }
        }
        const visibleLines = lines.slice(-(this.height + 2));

        for (let i = 0; i < this.height + 2; i++) {
            let message = "";

            if (i < visibleLines.length) {
                const line = visibleLines[i];
                message = (" " + line.text).slice(0, maxMessageLength).padEnd(maxMessageLength, " ");

                switch (line.level) {
                    case LogLevel.TRACE:
                        process.stdout.write("\x1B[90m"); // Gray.
                        break;

                    case LogLevel.WARN:
                        process.stdout.write("\x1B[33m"); // Yellow.
                        break;

                    case LogLevel.INFO:
                        // Draw normally.
                        break;
                }
            }

            this.vt100Control.moveTo(i + 1, messageColumn + 1);
            process.stdout.write(message);
            // Reset style.
            process.stdout.write("\x1B[0m");
            this.vt100Control.clearToEndOfLine();
            this.vt100Control.advancedCol(message.length);
        }
    }

    /**
     * Convert a TRS-80 character (0 to 255) to what we write to the terminal for it: itself if
     * it's ASCII, braille if it's graphics, and a muted question mark for anything else.
     */
    private static trs80ToTerminal(value: number): string {
        if (value >= 128 && value <= 191) {
            return TtyScreen.trs80ToBraille(value);
        }
        return value < 32 || value >= 127
            ? colors.muted("?")
            : String.fromCodePoint(value);
    }

    /**
     * Convert a TRS-80 graphics character to a braille character with
     * the same pattern. Thanks to George Phillips for this idea!
     */
    private static trs80ToBraille(ch: number): string {
        // Remap to 0-63.
        ch -= 128;

        // Remap bits.
        const ul = (ch >> 0) & 0x01;
        const ur = (ch >> 1) & 0x01;
        const cl = (ch >> 2) & 0x01;
        const cr = (ch >> 3) & 0x01;
        const ll = (ch >> 4) & 0x01;
        const lr = (ch >> 5) & 0x01;
        ch = (ul << 0) | (cl << 1) | (ll << 2) | (ur << 3) | (cr << 4) | (lr << 5);

        // Convert to braille.
        return String.fromCodePoint(0x2800 + ch);
    }
}

/**
 * Press and release a key that came from the terminal. A terminal sends characters, not key presses and
 * releases, so each one is a press and a release, and each waits until the machine reads the key's row.
 * Otherwise a DOS that scans the keyboard only on its timer interrupt can miss the release between two
 * presses of the same key, and a doubled letter ("LL") comes out single.
 *
 * @param keyboard the machine's keyboard.
 * @param keyName the key, as {@link Keyboard.keyEvent} takes it.
 */
export function pressTerminalKey(keyboard: Keyboard, keyName: string): void {
    keyboard.keyEvent(keyName, true, true);
    keyboard.keyEvent(keyName, false, true);
}

/**
 * Keyboard implementation for a TTY. Puts the TTY into raw mode, until {@link dispose} is called.
 */
class TtyKeyboard extends Keyboard {
    private readonly screen: TtyScreen;
    // What to do when the user presses Ctrl-C.
    private readonly onCtrlC: () => void;
    // Whether the terminal was in raw mode before we took it over, for dispose() to restore.
    private readonly wasRaw: boolean;
    // The listener on stdin, kept so that dispose() can remove it.
    private readonly dataListener = (buffer: Buffer) => this.processBuffer(buffer);

    /**
     * @param screen the screen to redraw on Ctrl-L.
     * @param onCtrlC called when the user presses Ctrl-C. The keyboard does nothing else about it, and
     * ignores the rest of the keys that arrived with it.
     */
    constructor(screen: TtyScreen, onCtrlC: () => void) {
        super();
        this.screen = screen;
        this.onCtrlC = onCtrlC;

        this.wasRaw = process.stdin.isRaw;
        process.stdin.setRawMode(true);
        process.stdin.on("data", this.dataListener);
        // Reading stdin may have been paused by whoever had it before us (such as a closed readline).
        process.stdin.resume();
    }

    /**
     * Give the terminal back: stop reading keys, leave raw mode if we put it there, and let stdin pause so that
     * the next reader starts fresh.
     */
    public dispose(): void {
        process.stdin.off("data", this.dataListener);
        process.stdin.setRawMode(this.wasRaw);
        process.stdin.pause();
    }

    /**
     * Process all keys in a buffer.
     */
    private processBuffer(buffer: Buffer): void {
        for (let i = 0; i < buffer.length; i++) {
            const key = buffer[i];

            let keyName: string | undefined = undefined;

            switch (key) {
                case 0x03:
                    // Ctrl-C. Whatever it does may end this keyboard, so the keys after it are dropped.
                    this.onCtrlC();
                    return;

                case 0x0C:
                    // Ctrl-L.
                    this.screen.redraw();
                    break;

                case 0x08:
                case 0x7F:
                    keyName = "Backspace";
                    break;

                case 0x0A:
                case 0x0D:
                    keyName = "Enter";
                    break;

                case 0x1B:
                    // Escape.
                    if (i + 2 < buffer.length && buffer[i + 1] === 0x5B) {
                        // Arrow keys.
                        switch (buffer[i + 2]) {
                            case 0x41:
                                keyName = "ArrowUp";
                                break;

                            case 0x42:
                                keyName = "ArrowDown";
                                break;

                            case 0x43:
                                keyName = "ArrowRight";
                                break;

                            case 0x44:
                                keyName = "ArrowLeft";
                                break;
                        }
                        i += 2;
                    } else {
                        keyName = "Escape";
                    }
                    break;

                default:
                    keyName = String.fromCodePoint(key);
                    break;
            }

            if (keyName !== undefined) {
                pressTerminalKey(this, keyName);
            }
        }
    }
}

/**
 * Printer implementation that writes to a file.
 */
class FilePrinter extends LinePrinter {
    private readonly file: fs.WriteStream;

    constructor(pathname: string, onError: (msg: string) => void) {
        super();

        this.file = fs.createWriteStream(pathname, {
            flags: "a", // Append to any existing file.
        });
        this.file.on("error", (err) => {
            this.file.end();
            onError("Can't write to \"" + pathname + "\" (" + err.message + ")");
        });
    }

    override printLine(line: string): void {
        this.file.write(line + "\n");
    }
}

/**
 * Whether the file can be written by the current process.
 */
function fileIsWritable(pathname: string): boolean {
    try {
        fs.accessSync(pathname, fs.constants.W_OK);
        return true;
    } catch (e) {
        return false;
    }
}

/**
 * Prepare a floppy for mounting. Unless it's writable, it's write-protected, so the DOS
 * refuses to write to it. If it's writable, its changes are saved back to its file.
 * A floppy whose file is read-only, or whose image is write-protected, stays write-protected
 * even if the user asked for writable floppies, and we warn them.
 *
 * @param floppy the floppy read from the file.
 * @param pathname the file the floppy was read from.
 * @param writable whether the user asked for floppies to be writable.
 */
function setUpFloppy(floppy: FloppyDisk, pathname: string, writable: boolean): void {
    if (!writable) {
        floppy.setMountedWriteProtected(true);
        return;
    }

    const name = path.basename(pathname);
    if (!fileIsWritable(pathname)) {
        floppy.setMountedWriteProtected(true);
        TRS80_FLOPPY_LOGGER.warn(name + ": file is read-only");
        return;
    }

    // Now it's write-protected only by the image's own flag, or by a format we can't write.
    floppy.setMountedWriteProtected(false);
    if (floppy.isWriteProtected()) {
        TRS80_FLOPPY_LOGGER.warn(name + ": image is write-protected");
        return;
    }

    // A gzipped image can't be patched at an offset, so write the whole image, compressed again.
    const compressed = isGzipName(pathname);
    floppy.onWrite.subscribe(floppyWrite => {
        if (compressed) {
            writeOutputFile(pathname, floppy.binary);
            return;
        }

        patchFile(pathname, floppyWrite.data, floppyWrite.offset);
    });
}

/**
 * Prepare a hard disk for mounting, as {@link setUpFloppy} does a floppy: unless it's writable, it must be
 * mounted write-protected, and if it is, its changes are saved back to its file. A gzipped hard disk can't be
 * writable, since each write would have to compress the whole image again, which is too slow at tens of
 * megabytes.
 *
 * @param hardDisk the hard disk read from the file.
 * @param pathname the file the hard disk was read from.
 * @param writable whether the user asked for disks to be writable.
 * @returns whether to mount it write-protected.
 */
function setUpHardDisk(hardDisk: HdvHardDisk, pathname: string, writable: boolean): boolean {
    const name = path.basename(pathname);
    warnIfShortHardDisk(hardDisk, findHardDiskPartitions(hardDisk), name);
    if (!writable) {
        return true;
    }

    if (!fileIsWritable(pathname)) {
        TRS80_FLOPPY_LOGGER.warn(name + ": file is read-only");
        return true;
    }
    if (isGzipName(pathname)) {
        TRS80_FLOPPY_LOGGER.warn(name + ": compressed hard disks are write-protected");
        return true;
    }
    if (hardDisk.isWriteProtected()) {
        TRS80_FLOPPY_LOGGER.warn(name + ": image is write-protected");
        return true;
    }

    hardDisk.onWrite.subscribe(write => patchFile(pathname, write.data, write.offset));
    return false;
}

/**
 * Overwrite part of an existing file.
 *
 * @param pathname the file to change.
 * @param data the bytes to write.
 * @param offset where in the file to write them.
 */
function patchFile(pathname: string, data: Uint8Array, offset: number): void {
    const fd = fs.openSync(pathname, "r+");
    fs.writeSync(fd, data, 0, data.length, offset);
    fs.closeSync(fd);
}

/**
 * Let a machine boot from its hard disk when it has no floppy in drive 0.
 *
 * @param trs80 the machine.
 * @param partitionNumber the number of the partition to boot from, from 1.
 */
export function setUpHardDiskBoot(trs80: Trs80, partitionNumber = 1): void {
    trs80.setHardDiskBootDiskMaker((hardDisk, model) =>
        makeHardDiskBootFloppyFor(NODE_TEMPLATES, hardDisk, model, partitionNumber));
}

/**
 * Read the program that the "run" command was given.
 *
 * @param filename the program's file.
 * @throws ToolError if the file can't be read, or isn't something that the emulator can run.
 */
function readProgram(filename: string): Trs80File {
    const program = readTrs80File(filename);
    if (typeof program === "string") {
        throw new ToolError(program);
    }
    if (program instanceof AudioFile) {
        // TODO I don't see why not.
        throw new ToolError("Can't run WAV files directly");
    }
    if (!canRunFile(program)) {
        throw new ToolError("Can't run " + filename + ", since it isn't a program, a floppy, or an HDV hard disk");
    }
    return program;
}

/**
 * Read a file that the "run" command was asked to mount.
 *
 * @throws ToolError if the file can't be read.
 */
function readMountedFile(filename: string): Trs80File | AudioFile {
    const file = readTrs80File(filename);
    if (typeof file === "string") {
        throw new ToolError(file);
    }
    return file;
}

/**
 * Make the machine configuration for the "run" command.
 *
 * @throws ToolError if there's no such machine.
 */
function makeRunConfig(modelType: ModelType, basicLevel: BasicLevel): Config {
    if (basicLevel === BasicLevel.LEVEL1 && modelType !== ModelType.MODEL1) {
        throw new ToolError("Can only run Level 1 Basic with Model I");
    }
    const config = Config.makeDefault()
        .edit()
        .withModelType(modelType)
        .withBasicLevel(basicLevel)
        .withRamSize(getDefaultRamSize(modelType))
        .build();
    if (!config.isValid()) {
        // Kinda generic!
        throw new ToolError("Invalid model and Basic level configuration");
    }
    return config;
}

/**
 * Handle the "run" command.
 *
 * @param programFilename optional file to run
 * @param mountedFilenames optional cassette, floppy, or hard disk files to mount
 * @param writable make floppies and hard disks writable and save their changes to their files,
 * rather than write-protecting them.
 * @param requestedModelType the model, or undefined to go by the disk that will boot, or if there's none, a Model III.
 * @param basicLevel the Basic level.
 * @param partition the number (from 1) or name of the partition to boot a hard disk from, or undefined for the first.
 * @param printerPathname file to write printer output to, or undefined to write to the console.
 */
export function run(programFilename: string | undefined,
                    mountedFilenames: string[],
                    writable: boolean,
                    requestedModelType: ModelType | undefined,
                    basicLevel: BasicLevel,
                    partition: string | undefined,
                    printerPathname: string | undefined) {

    // All this is before the screen starts, which would cover up an error.
    if (!process.stdin.isTTY) {
        throw new ToolError("run needs a terminal");
    }
    const program = programFilename === undefined ? undefined : readProgram(programFilename);
    const mountedFiles = mountedFilenames.map(filename => ({filename, file: readMountedFile(filename)}));

    if (basicLevel === BasicLevel.LEVEL1 && [program, ...mountedFiles.map(({file}) => file)].some(file =>
        file !== undefined && "className" in file && (isFloppy(file) || isHardDisk(file)))) {

        throw new ToolError("Level 1 Basic can't use disks");
    }

    const {choice, partitionNumber, note} = planRun(program, mountedFiles.map(({file}) => file),
        requestedModelType === undefined ? undefined : modelTypeToNumber(requestedModelType), partition);
    const modelType = requestedModelType ??
        (choice === undefined ? ModelType.MODEL3 : modelTypeFromNumber(choice.model));
    const config = makeRunConfig(modelType, basicLevel);
    const firstDrives = planDrives(program, mountedFiles, modelTypeToNumber(modelType));
    if (note !== undefined) {
        console.log(note);
    }
    if (choice !== undefined) {
        console.log("Booting on a " + bootModelToString(choice.model) + " (" + choice.reason + ").");
    }

    const screen = new TtyScreen(getTrs80, config);
    const keyboard = new TtyKeyboard(screen, () => {
        screen.exit();
        process.exit();
    });
    MAIN_SINK.delegatedSinks.shift();
    MAIN_SINK.delegatedSinks.unshift(makeBatchingSink(screen.logSink.bind(screen)));

    const cassette = new AudioFileCassettePlayer();
    const soundPlayer = new SilentSoundPlayer();
    const trs80 = new Trs80(config, screen, keyboard, cassette, soundPlayer);
    // A Model 4 program runs from an LS-DOS disk that we make, named after the program's file.
    const programName = programFilename === undefined ? undefined : path.basename(programFilename);
    trs80.setAutoRunDiskMaker(program => makeAutoRunDisks(NODE_TEMPLATES, program, programName));
    setUpHardDiskBoot(trs80, partitionNumber);
    if (printerPathname !== undefined) {
        trs80.setPrinter(new FilePrinter(printerPathname, msg => {
            screen.exit();
            console.log(msg);
            process.exit();
        }));
    } else {
        trs80.setPrinter(screen.printer);
    }
    trs80.onMotorOn.subscribe(drive => screen.showDrive(drive));
    trs80.reset();
    trs80.setRunningState(RunningState.STARTED);

    /**
     * The trs80 and (tty) screen variables are mutually dependent on each other, so break
     * that with this function, which is hoisted above the TtyScreen() constructor call but can
     * access the trs80 variable. The screen only calls it from a timer, after trs80 is set.
     */
    function getTrs80(): Trs80 {
        return trs80;
    }

    // Run the program if specified.
    if (program !== undefined && programFilename !== undefined) {
        if (isHardDisk(program)) {
            // The machine has just been reset, so it boots this.
            trs80.loadHardDisk(program, 0, setUpHardDisk(program, programFilename, writable));
        } else {
            if (isFloppy(program)) {
                setUpFloppy(program, programFilename, writable);
            }
            trs80.runTrs80File(program);
        }
    }

    // Mount floppies, hard disks, or cassettes. planDrives() has checked that they're all one of those, and fit.
    let driveNumber = firstDrives.floppy;
    let hardDriveNumber = firstDrives.hard;
    for (const {filename: mountedFilename, file: program} of mountedFiles) {
        if (program instanceof AudioFile) {
            cassette.setAudioFile(program, 0);
        } else if (isFloppy(program)) {
            setUpFloppy(program, mountedFilename, writable);
            trs80.loadFloppyDisk(program, driveNumber++);
        } else if (isHardDisk(program)) {
            const writeProtected = setUpHardDisk(program, mountedFilename, writable);
            trs80.loadHardDisk(program, hardDriveNumber++, writeProtected);
        } else if (program.className === "Cassette") {
            cassette.setCasFile(program, 0);
        }
    }
}

/**
 * Run a TRS-80 in the terminal, drawn the way the "run" command draws it, until the user presses
 * Ctrl-C. Unlike "run", Ctrl-C doesn't end the process: the machine stops, the terminal is given back
 * as it was found (raw mode off, stdin no longer read, the console and the log sinks restored, the
 * timers stopped), and the returned promise resolves, with the final screen left in the terminal and the
 * cursor below it. The caller must not be reading stdin while this runs.
 *
 * @param config the machine configuration.
 * @param setUp mounts disks on the new machine. The machine is reset after this returns, so that a
 * mounted floppy or hard disk boots, and then started.
 * @returns a promise that resolves after the user presses Ctrl-C and the terminal is back, or rejects
 * (also after the terminal is back) if setUp throws.
 */
export function runInTerminal(config: Config, setUp: (trs80: Trs80) => void): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        const savedSinks = MAIN_SINK.delegatedSinks.slice();
        let trs80: Trs80 | undefined = undefined;
        let stopped = false;
        let unsubscribeMotor: (() => void) | undefined = undefined;

        const screen = new TtyScreen(() => trs80, config);
        const keyboard = new TtyKeyboard(screen, () => stop());
        MAIN_SINK.delegatedSinks.shift();
        MAIN_SINK.delegatedSinks.unshift(makeBatchingSink(screen.logSink.bind(screen)));

        /**
         * Stop the machine and give the terminal back, once.
         */
        function stop(error?: unknown): void {
            if (stopped) {
                return;
            }
            stopped = true;

            trs80?.setRunningState(RunningState.STOPPED);
            unsubscribeMotor?.();
            keyboard.dispose();
            screen.exit();
            MAIN_SINK.delegatedSinks.splice(0, MAIN_SINK.delegatedSinks.length, ...savedSinks);

            if (error === undefined) {
                resolve();
            } else {
                reject(error);
            }
        }

        try {
            const machine = new Trs80(config, screen, keyboard, new AudioFileCassettePlayer(),
                new SilentSoundPlayer());
            trs80 = machine;
            setUpHardDiskBoot(machine);
            machine.setAutoRunDiskMaker(program => makeAutoRunDisks(NODE_TEMPLATES, program, undefined));
            machine.setPrinter(screen.printer);
            unsubscribeMotor = machine.onMotorOn.subscribe(drive => screen.showDrive(drive));
            setUp(machine);
            machine.reset();
            machine.setRunningState(RunningState.STARTED);
        } catch (e) {
            stop(e);
        }
    });
}
