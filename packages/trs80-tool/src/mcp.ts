/**
 * MCP (Model Context Protocol) server, speaking JSON-RPC 2.0 over stdio.
 *
 * This lets an AI assistant drive a TRS-80 headlessly: boot a ROM, type at it,
 * run it for an exact number of clock cycles, and inspect memory, registers and
 * the screen. The machine persists between calls, so a session is a REPL rather
 * than a batch job.
 *
 * It also runs the "dir", "info", "sectors" and "disk" commands on disk images in
 * this process, returning the JSON that their --json prints, so that programs such
 * as GUIs don't pay a Node start for each command. Only "disk_write" changes files.
 *
 * We speak the protocol directly instead of pulling in the MCP SDK, because it's
 * only a handful of methods and this tool ships as a standalone binary.
 *
 * IMPORTANT: stdout is the protocol channel. Nothing else may write to it, so we
 * redirect console output to stderr below.
 *
 * When you add, remove, or change a tool, update the user documentation to match:
 * the "mcp" section of site/index.html says in a few words what the assistant can do
 * (it doesn't list the tools), and the change log at the bottom of that page should
 * mention the change.
 *
 * Adding a tool: add an entry to TOOLS with a description written for the model that
 * will call it, a JSON schema for its arguments, and a run() that returns text (or a
 * promise for it, since requests are handled one at a time, in order). Keep
 * the output compact -- it all lands in the caller's context window -- and cap
 * anything that could get large. Report failures by throwing; they come back as an
 * isError result the model can read and react to. Test by piping JSON-RPC into
 * "node bin/trs80-tool.js mcp", update the site as above, and keep a pull request
 * to one tool.
 */

import fs from "fs";
import os from "os";
import path from "path";
import zlib from "zlib";
import {spawnSync} from "child_process";
import {
    BasicLevel, CassettePlayer, Config, getDefaultRamSize, getRamSizes, Keyboard, ModelType, modelTypeToNumber, RamSize, ramSizeToKb,
    SilentSoundPlayer, Trs80, Trs80Screen,
    model1ScreenCodeToModel3,
} from "trs80-emulator";
import {
    type CpmVerifiedLayout, decodeBasicProgram, decodeTrs80File, describeShortHardDisk, findHardDiskPartitions, type HardDisk, isFloppy, isHardDisk, parseBasicText, type Trs80File,
} from "trs80-base";
import {
    type BootModel, checkHardDiskBootModel, DiskError, makeAutoRunDisks, makeHardDiskBootFloppy, planHardDiskBoot,
    resolveCpmFormat,
} from "trs80-disk";
import {setUpHardDiskBoot} from "./run.js";
import {canRunFile} from "./RunModel.js";
import {NODE_TEMPLATES} from "./disk/NodeTemplates.js";
import {Disasm} from "z80-disasm";
import {setColorLevel} from "./colors.js";
import {dirJsonInfiles} from "./dir.js";
import {FrameRenderer, type ScreenSnapshot} from "./frame.js";
import {diskJsonRun} from "./disk/disk.js";
import {infoJsonInfiles} from "./info.js";
import {type InfileJson, infilesExitCode} from "./json.js";
import {sectorsJsonInfiles} from "./sectors.js";
import {expandInputPattern, expandInputPatterns, ToolExitCode} from "./utils.js";

const MAX_READ = 1024;
const PROTOCOL_VERSION = "2024-11-05";

const DEFAULT_FPS = 30;
const DEFAULT_SCALE = 2;
// At 30 fps that's two minutes, and up to about 2 KB per frame of memory.
const MAX_FRAMES = 3600;

// Given to the model once, when the session starts. Informational on purpose: it's
// read by agents that rightly distrust imperative text arriving from a tool.
const SERVER_INSTRUCTIONS = [
    "Drives a TRS-80 emulator headlessly. The machine persists between calls, so work",
    "interactively: boot, look at the screen, act, look again. Times are in t-states",
    "(Z80 clock cycles), which are exact and reproducible. On a Model 4 they're cycles of",
    "its 4 MHz fast clock in either speed: it starts at 2 MHz, where each instruction",
    "counts twice its usual t-states, until software sets bit 6 of port 0xEC.",
    "",
    "A Model 4's ROM runs in Model III mode. Its own software (TRSDOS 6, LS-DOS, CP/M)",
    "boots from a disk: mount_disk, then reset, or load_program for a program file. Its",
    "CTRL, CAPS, F1, F2, and F3 keys are the \"key\" tool's Control, CapsLock, F1, F2, and F3.",
    "",
    "Things that trip people up: the keyboard only takes about 15 characters per emulated",
    "second (\"type\" waits for that), so on the stock ROM use load_basic, which puts a",
    "listing straight into memory. (boot answers the stock ROM's startup questions itself:",
    "Memory Size?, and Cass? too on the Model III and 4, which are the only ones that ask it.)",
    "For exact timing, use run_until_memory and let the",
    "program's own writes be the clock; run_until_screen only checks every ~2,000",
    "instructions.",
    "",
    "The dir, info, sectors and disk tools read disk images on the host, and return the",
    "JSON that the command-line tool's --json prints. They never change files; disk_write",
    "is the one that saves changes to an image. The emulated machine never changes the",
    "files it mounts either; save_disk writes what it did to a drive's disk to a new file.",
    "",
    "This server is open source: " +
        "https://github.com/lkesteloot/trs80/blob/master/packages/trs80-tool/src/mcp.ts",
    "If a tool you need is missing, mention it to your user; they may want to contribute",
    "one. Each tool is a small, self-contained entry in the TOOLS table, and the comment",
    "at the top of the file says what a good addition looks like.",
].join("\n");

/**
 * Screen that keeps what was written in the base class's video memory, so we can read back
 * what's displayed as text.
 */
class HeadlessScreen extends Trs80Screen {
    getForegroundColor(): string {
        return "white";
    }

    getBackgroundColor(): string {
        return "black";
    }

    /**
     * The characters the screen shows, as {@link getVisibleChars} gives them (so in expanded mode
     * only every other one), converted on a Model I to the Model III codes that look the
     * same, because the Model I's Level II ROM stores capitals as 0x00 to 0x1F, which {@link lines()}
     * would show as blanks.
     */
    private visibleChars(): Uint8Array {
        return this.toModel3Codes(this.getVisibleChars());
    }

    /**
     * On a Model I, return a copy of these screen codes converted to the Model III codes that
     * look the same; on other models, return them as they are.
     */
    private toModel3Codes(chars: Uint8Array): Uint8Array {
        if (this.config.modelType === ModelType.MODEL1) {
            return chars.map(model1ScreenCodeToModel3);
        }
        return chars;
    }

    /**
     * Everything {@link FrameRenderer} needs to draw the screen as it is now, as a copy. The characters
     * are the raw displayed ones, since the fonts draw each model's own codes.
     */
    snapshot(): ScreenSnapshot {
        return {
            chars: this.getDisplayedChars(),
            screenMode: this.getScreenMode(),
            expanded: this.isExpandedCharacters(),
            alternate: this.isAlternateCharacters(),
            inverse: this.getInverseVideo(),
        };
    }

    /**
     * The screen as lines of text, 64x16 or 80x24 depending on the screen mode, or 32x16 or
     * 40x24 with expanded characters. Graphics characters (128-191) become "#", since they've no
     * text equivalent, and trailing blanks are trimmed.
     */
    lines(): string[] {
        const {width, height} = this.getVisibleDimensions();
        const chars = this.visibleChars();
        const lines: string[] = [];
        for (let row = 0; row < height; row++) {
            let line = "";
            for (let col = 0; col < width; col++) {
                const ch = chars[row*width + col];
                line += ch >= 32 && ch < 128 ? String.fromCharCode(ch) : ch >= 128 ? "#" : " ";
            }
            lines.push(line.replace(/\s+$/, ""));
        }
        return lines;
    }
}


//--- Rendering the screen to pixels.

/**
 * Hand raw RGB24 frames of width by height dots to ffmpeg. Scaling happens here rather than in FrameRenderer
 * so that the pipe stays small, and it's nearest-neighbor so the pixels stay square
 * and sharp -- a smooth upscale makes H.264 ring badly on this kind of image.
 */
function runFfmpeg(rawInput: string | Uint8Array, width: number, height: number, outPathname: string,
                   fps: number, scale: number, pngFrame: boolean): void {

    const args = [
        "-y",
        "-f", "rawvideo",
        "-pixel_format", "rgb24",
        "-video_size", `${width}x${height}`,
        "-framerate", String(fps),
        "-i", typeof rawInput === "string" ? rawInput : "-",
        "-vf", `scale=${width*scale}:${height*scale}:flags=neighbor`,
    ];
    if (pngFrame) {
        args.push("-frames:v", "1");
    } else {
        args.push(
            "-c:v", "libx264",
            "-preset", "slow",
            "-crf", "20",
            "-pix_fmt", "yuv420p",
            "-movflags", "+faststart",
            "-an");
    }
    args.push(outPathname);

    const result = spawnSync("ffmpeg", args, {
        input: typeof rawInput === "string" ? undefined : Buffer.from(rawInput),
        maxBuffer: 64*1024*1024,
    });
    if (result.error !== undefined) {
        throw new Error(`Can't run ffmpeg (${result.error.message}). Install it with "brew install ffmpeg".`);
    }
    if (result.status !== 0) {
        const stderr = (result.stderr ?? "").toString().trim().split("\n").slice(-5).join("\n");
        throw new Error(`ffmpeg failed (status ${result.status}):\n${stderr}`);
    }
}

/**
 * Collects screen snapshots at a fixed interval of *emulated* time, so playback is
 * real time no matter how long we take to compute it. Frames are kept as screen snapshots
 * and only rasterized at the end, which keeps a long recording cheap.
 */
class Recorder {
    private readonly frames: ScreenSnapshot[] = [];
    private nextFrameTState: number;
    public truncated = false;

    constructor(private readonly renderer: FrameRenderer, public readonly pathname: string,
                public readonly fps: number,
                public readonly scale: number, public readonly startTState: number,
                private readonly tStatesPerFrame: number) {

        this.nextFrameTState = startTState;
    }

    get frameCount(): number {
        return this.frames.length;
    }

    /**
     * Called after every instruction. Emits as many frames as the elapsed time calls
     * for, so a single long-running tool call still produces a smooth video. getSnapshot is a
     * function so that we only copy the screen when a frame is due, not after every instruction.
     */
    capture(tStateCount: number, getSnapshot: () => ScreenSnapshot): void {
        while (tStateCount >= this.nextFrameTState) {
            if (this.frames.length >= MAX_FRAMES) {
                this.truncated = true;
                return;
            }
            this.frames.push(getSnapshot());
            this.nextFrameTState += this.tStatesPerFrame;
        }
    }

    /**
     * Rasterize everything through a temporary file and encode it. The raw frames are
     * far too big to hold in memory (up to about 1 MB each), but they compress to very
     * little, since this kind of screen barely changes from frame to frame.
     */
    encode(): void {
        if (this.frames.length === 0) {
            throw new Error("Nothing was recorded. Run the machine between record_start and record_stop.");
        }

        const rawPathname = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "trs80-video-")), "frames.rgb");
        try {
            const frame = new Uint8Array(this.renderer.width*this.renderer.height*3);
            const fd = fs.openSync(rawPathname, "w");
            try {
                for (const snapshot of this.frames) {
                    this.renderer.render(snapshot, frame);
                    fs.writeSync(fd, frame);
                }
            } finally {
                fs.closeSync(fd);
            }
            runFfmpeg(rawPathname, this.renderer.width, this.renderer.height, this.pathname, this.fps, this.scale,
                false);
        } finally {
            fs.rmSync(path.dirname(rawPathname), {recursive: true, force: true});
        }
    }
}

/**
 * A running machine, kept alive between tool calls.
 */
class Machine {
    public readonly trs80: Trs80;
    public readonly screen = new HeadlessScreen();
    // Rasterizes the screen for screenshots and recordings.
    public readonly renderer: FrameRenderer;
    public readonly keyboard = new Keyboard();
    // In the stock Level II ROM, "rst 08" is followed by an inline byte: the
    // character the syntax checker expects next in the Basic text.
    public readonly rst8IsSyntaxCheck: boolean;
    // Set by record_start. Every tool that runs the machine goes through step(),
    // so recording picks up whatever the caller does next.
    public recorder: Recorder | undefined = undefined;

    /**
     * Make a machine of this model, Basic level, and RAM size, with the stock ROM or the one in
     * this .cmd file. It isn't run.
     */
    constructor(cmdPathname: string | undefined, modelType: ModelType, basicLevel: BasicLevel, ramSize: RamSize) {
        // A .cmd that replaces the ROM has blocks below the end of the ROM (the ROM itself)
        // and above (data the ROM expects to find in RAM). The emulator write-protects the
        // ROM, so the low blocks have to go in as a custom ROM image and the rest gets
        // poked into RAM once we've booted.
        const configBuilder = Config.makeDefault().edit()
            .withModelType(modelType)
            .withBasicLevel(basicLevel)
            .withRamSize(ramSize);
        // The stock ROM's size is the model's ROM size.
        const romSize = configBuilder.build().rom.length;
        let customRom: Uint8Array | undefined = undefined;
        const ramBlocks: {address: number, data: Uint8Array}[] = [];
        if (cmdPathname !== undefined) {
            const file = decodeTrs80File(new Uint8Array(fs.readFileSync(cmdPathname)),
                {filename: cmdPathname});
            const chunks = (file as any).chunks ?? [];
            const rom = new Uint8Array(romSize);
            let sawRom = false;
            for (const chunk of chunks) {
                if (chunk.className !== "CmdLoadBlockChunk") {
                    continue;
                }
                if (chunk.address < romSize) {
                    if (chunk.address + chunk.loadData.length > romSize) {
                        throw new Error(`${cmdPathname} has a block at 0x${chunk.address.toString(16)} ` +
                            `of ${chunk.loadData.length} bytes that crosses the end of the ` +
                            `${romSize} byte ROM (0x${romSize.toString(16)})`);
                    }
                    rom.set(chunk.loadData, chunk.address);
                    sawRom = true;
                } else {
                    ramBlocks.push({address: chunk.address, data: chunk.loadData});
                }
            }
            if (!sawRom) {
                throw new Error(`${cmdPathname} has no data below 0x${romSize.toString(16)}, ` +
                    `so it's not a replacement ROM`);
            }
            customRom = rom;
        }

        const config = configBuilder.withCustomRom(customRom).build();
        this.renderer = new FrameRenderer(config.modelType, config.cgChip);
        this.rst8IsSyntaxCheck = customRom === undefined && basicLevel === BasicLevel.LEVEL2;
        this.trs80 = new Trs80(config, this.screen, this.keyboard,
            new CassettePlayer(), new SilentSoundPlayer());
        setUpHardDiskBoot(this.trs80);
        this.trs80.reset();
        for (const block of ramBlocks) {
            for (let i = 0; i < block.data.length; i++) {
                this.trs80.writeMemory(block.address + i, block.data[i]);
            }
        }
    }

    get clockHz(): number {
        return this.trs80.clockHz;
    }

    get tStateCount(): number {
        return this.trs80.tStateCount;
    }

    /**
     * One instruction. Everything in this file steps the machine through here so that
     * a recording in progress sees every frame.
     */
    step(): void {
        this.trs80.step();
        this.recorder?.capture(this.trs80.tStateCount, () => this.screen.snapshot());
    }

    /**
     * Step until we've burned "cycles" t-states. Returns how many we actually used.
     */
    runCycles(cycles: number): number {
        const start = this.trs80.tStateCount;
        while (this.trs80.tStateCount - start < cycles) {
            this.step();
        }
        return this.trs80.tStateCount - start;
    }

    /**
     * Run until the ROM has taken every queued key, or maxCycles pass. The keyboard
     * holds each key event until the machine reads its row, and for a while after,
     * so this is the only reliable way to know typing is finished. Returns whether
     * the queue emptied.
     */
    drainKeyboard(maxCycles: number): boolean {
        const limit = this.trs80.tStateCount + maxCycles;
        while (this.keyboard.keyQueue.length > 0 && this.trs80.tStateCount < limit) {
            this.step();
        }
        return this.keyboard.keyQueue.length === 0;
    }

    /**
     * Run until the text appears on screen, checking every few thousand instructions.
     * Returns whether it appeared within maxCycles.
     */
    runUntilScreen(text: string, maxCycles: number, checkEvery = 2000): boolean {
        const limit = this.trs80.tStateCount + maxCycles;
        while (this.trs80.tStateCount < limit) {
            for (let i = 0; i < checkEvery; i++) {
                this.step();
            }
            if (this.screen.lines().join("\n").includes(text)) {
                return true;
            }
        }
        return false;
    }

    registers(): Record<string, number> {
        const r = (this.trs80 as any).z80.regs;
        return {
            pc: r.pc, sp: r.sp, af: r.af, bc: r.bc, de: r.de, hl: r.hl, ix: r.ix, iy: r.iy,
            tStateCount: this.trs80.tStateCount,
        };
    }
}

//--- Tools.

const hex = (n: number, digits = 4) => "0x" + n.toString(16).toUpperCase().padStart(digits, "0");

let machine: Machine | undefined = undefined;

function needMachine(): Machine {
    if (machine === undefined) {
        throw new Error("No machine running. Call \"boot\" first.");
    }
    return machine;
}

/**
 * What a tool's run() returns: text, or text with whether it describes a failure. The second is for the tools
 * that return a JSON document, which describes a failure in its own fields and so isn't thrown.
 */
type ToolOutput = string | {text: string, isError: boolean};

/**
 * The hints that a client may use to decide, for instance, whether to ask before calling a tool (from the
 * 2025-03-26 version of the protocol; older clients ignore them).
 */
interface ToolAnnotations {
    /** Whether the tool changes nothing outside the server. */
    readOnlyHint: boolean;
    /** Whether a tool that changes things may destroy what's there, such as by overwriting a file. */
    destructiveHint?: boolean;
    /** Whether the tool talks to the world outside the host (the network). */
    openWorldHint: boolean;
}

interface Tool {
    description: string;
    inputSchema: any;
    annotations?: ToolAnnotations;
    run: (args: any) => ToolOutput | Promise<ToolOutput>;
}

const TOOLS: Record<string, Tool> = {
    boot: {
        description: "Boot (or reboot) a TRS-80. Give a .cmd file that replaces the ROM to run a " +
            "custom ROM, or omit it for the stock Basic ROM. Resets any existing machine.",
        inputSchema: {
            type: "object",
            properties: {
                cmd: {type: "string", description: "Path to a .cmd file holding a replacement ROM"},
                model: {type: "integer", enum: [1, 3, 4], description: "Model, defaults to 3"},
                level: {type: "integer", enum: [1, 2], description: "Basic level, defaults to 2"},
                ram: {type: "integer", enum: [4, 16, 32, 48, 64, 128], description: "RAM in KB, among " +
                    "the sizes the model was sold with: 4, 16, 32, or 48 on a Model I, 16, 32, or 48 on a " +
                    "Model III, and 64 or 128 on a Model 4. Defaults to 48, or 64 on a Model 4. Model 4 " +
                    "software that banks memory, like Montezuma CP/M's M: drive, needs 128."},
                answerPrompts: {type: "boolean", description: "On the stock Level II ROM, answer the " +
                    "Memory Size? question (and Cass?, which only the Model III and 4 ask) and run until READY. Defaults to true. Ignored " +
                    "for a replacement ROM, which is left un-run."},
            },
        },
        run: args => {
            const modelType = args.model === 1 ? ModelType.MODEL1 :
                args.model === 4 ? ModelType.MODEL4 : ModelType.MODEL3;
            const basicLevel = args.level === 1 ? BasicLevel.LEVEL1 : BasicLevel.LEVEL2;
            const ramSizes = getRamSizes(modelType);
            const ramSize = args.ram === undefined ? getDefaultRamSize(modelType) :
                ramSizes.find(ramSize => ramSizeToKb(ramSize) === args.ram);
            if (ramSize === undefined) {
                const kbs = ramSizes.map(ramSize => ramSizeToKb(ramSize).toString());
                const last = kbs.pop();
                const choices = kbs.length === 0 ? last : kbs.length === 1 ? `${kbs[0]} or ${last}` :
                    `${kbs.join(", ")}, or ${last}`;
                throw new Error(`A model ${args.model ?? 3} takes ${choices} KB of RAM.`);
            }
            const m = machine = new Machine(args.cmd, modelType, basicLevel, ramSize);
            const booted = `Booted model ${args.model ?? 3}, level ${args.level ?? 2}, ` +
                `${ramSizeToKb(ramSize)} KB, ` +
                `${m.clockHz} Hz` + (args.cmd ? `, ROM from ${args.cmd}` : ", stock ROM") + ".";
            if (!m.rst8IsSyntaxCheck || args.answerPrompts === false) {
                return booted + `\nNothing has run yet; call "run" to let it boot.`;
            }
            // Same as Trs80.runBasicProgram(): give it a moment to ask its questions, then press
            // Enter for each. The Model I doesn't ask Cass?. Enter for Memory Size? makes the ROM
            // test memory, which takes a couple of seconds. (On the Model III and 4, "0" would
            // skip the test, but the ROM only takes it with 48 KB installed.)
            const questions = modelType === ModelType.MODEL1 ? "Memory Size?" : "Cass? and Memory Size?";
            const answers = modelType === ModelType.MODEL1 ? "\n" : "\n\n";
            m.runCycles(Math.round(0.1*m.clockHz));
            m.keyboard.simulateKeyboardText(answers);
            m.drainKeyboard(Math.round(10*m.clockHz));
            if (!m.runUntilScreen("READY", Math.round(5*m.clockHz))) {
                return booted + ` Answered ${questions} but never saw READY. Screen:\n` +
                    m.screen.lines().filter(l => l.trim() !== "").join("\n");
            }
            return booted + ` Answered ${questions}; at READY after ` +
                `${m.tStateCount.toLocaleString()} t-states.`;
        },
    },

    run: {
        description: "Run the machine for a given number of clock cycles (t-states) or emulated " +
            "seconds. This is the clock: t-states are exact and reproducible.",
        inputSchema: {
            type: "object",
            properties: {
                cycles: {type: "integer", description: "T-states to run"},
                seconds: {type: "number", description: "Emulated seconds to run (cycles = seconds*clockHz)"},
            },
        },
        run: args => {
            const m = needMachine();
            const cycles = args.cycles ?? Math.round((args.seconds ?? 1)*m.clockHz);
            const before = m.tStateCount;
            const used = m.runCycles(cycles);
            return `Ran ${used.toLocaleString()} t-states (${(used/m.clockHz).toFixed(3)}s emulated).\n` +
                `tStateCount ${before.toLocaleString()} -> ${m.tStateCount.toLocaleString()}`;
        },
    },

    step: {
        description: "Single-step the CPU, returning the registers afterwards. For close inspection.",
        inputSchema: {
            type: "object",
            properties: {count: {type: "integer", description: "Instructions to step, defaults to 1"}},
        },
        run: args => {
            const m = needMachine();
            const count = args.count ?? 1;
            for (let i = 0; i < count; i++) {
                m.step();
            }
            const r = m.registers();
            return `Stepped ${count}.\n` + Object.entries(r)
                .map(([k, v]) => k === "tStateCount" ? `${k}=${v.toLocaleString()}` : `${k}=${hex(v)}`)
                .join(" ");
        },
    },

    run_until_pc: {
        description: "Run until the program counter reaches an address, or until maxCycles is spent. " +
            "A breakpoint. Reports whether it was hit and how many cycles it took to get there.",
        inputSchema: {
            type: "object",
            properties: {
                address: {type: "integer", description: "Address to stop at"},
                maxCycles: {type: "integer", description: "Give up after this many t-states"},
            },
            required: ["address", "maxCycles"],
        },
        run: args => {
            const m = needMachine();
            const start = m.tStateCount;
            const limit = start + args.maxCycles;
            const regs = (m.trs80 as any).z80.regs;
            let hit = false;
            while (m.tStateCount < limit) {
                m.step();
                if (regs.pc === args.address) {
                    hit = true;
                    break;
                }
            }
            const used = m.tStateCount - start;
            return hit
                ? `Reached ${hex(args.address)} after ${used.toLocaleString()} t-states.`
                : `Did NOT reach ${hex(args.address)} within ${args.maxCycles.toLocaleString()} t-states.`;
        },
    },

    screen: {
        description: "The screen as text: 16 lines of 64 characters, or on a Model 4 also 24 lines " +
            "of 80. Wide characters (32 or 40 to a line) show once each. Graphics characters show as '#'.",
        inputSchema: {type: "object", properties: {}},
        run: () => {
            const lines = needMachine().screen.lines();
            const last = lines.reduce((acc, l, i) => l.trim() !== "" ? i : acc, 0);
            return lines.slice(0, last + 1).map((l, i) => String(i).padStart(2) + "|" + l).join("\n");
        },
    },

    read_memory: {
        description: `Read memory as hex. Length is capped at ${MAX_READ} bytes.`,
        inputSchema: {
            type: "object",
            properties: {
                address: {type: "integer"},
                length: {type: "integer", description: `Bytes to read, max ${MAX_READ}`},
            },
            required: ["address", "length"],
        },
        run: args => {
            const m = needMachine();
            const length = Math.min(args.length, MAX_READ);
            const out: string[] = [];
            for (let row = 0; row < length; row += 16) {
                const bytes: string[] = [];
                for (let i = row; i < Math.min(row + 16, length); i++) {
                    bytes.push(m.trs80.readMemory(args.address + i).toString(16).toUpperCase().padStart(2, "0"));
                }
                out.push(hex(args.address + row) + ": " + bytes.join(" "));
            }
            return out.join("\n") + (args.length > MAX_READ ? `\n(truncated to ${MAX_READ} bytes)` : "");
        },
    },

    write_memory: {
        description: "Write bytes to RAM. Writes below the ROM end are ignored by the machine.",
        inputSchema: {
            type: "object",
            properties: {
                address: {type: "integer"},
                bytes: {type: "array", items: {type: "integer"}},
            },
            required: ["address", "bytes"],
        },
        run: args => {
            const m = needMachine();
            for (let i = 0; i < args.bytes.length; i++) {
                m.trs80.writeMemory(args.address + i, args.bytes[i] & 0xFF);
            }
            return `Wrote ${args.bytes.length} bytes at ${hex(args.address)}.`;
        },
    },

    registers: {
        description: "The Z80 registers and the current t-state count.",
        inputSchema: {type: "object", properties: {}},
        run: () => {
            const r = needMachine().registers();
            return Object.entries(r)
                .map(([k, v]) => k === "tStateCount" ? `${k}=${v.toLocaleString()}` : `${k}=${hex(v)}`)
                .join(" ");
        },
    },

    profile_pc: {
        description: "Run for some cycles and report where the program counter spent its time, " +
            "as a histogram of the hottest addresses. Use this to find out which loop is costing you.",
        inputSchema: {
            type: "object",
            properties: {
                cycles: {type: "integer", description: "T-states to profile over"},
                top: {type: "integer", description: "How many hot addresses to report, defaults to 20"},
                low: {type: "integer", description: "Only count addresses at or above this"},
                high: {type: "integer", description: "Only count addresses at or below this"},
            },
            required: ["cycles"],
        },
        run: args => {
            const m = needMachine();
            const regs = (m.trs80 as any).z80.regs;
            const low = args.low ?? 0;
            const high = args.high ?? 0xFFFF;
            const counts = new Map<number, number>();
            const start = m.tStateCount;
            let samples = 0;
            while (m.tStateCount - start < args.cycles) {
                const pc = regs.pc;
                if (pc >= low && pc <= high) {
                    counts.set(pc, (counts.get(pc) ?? 0) + 1);
                    samples++;
                }
                m.step();
            }
            const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, args.top ?? 20);
            const lines = sorted.map(([pc, n]) =>
                `  ${hex(pc)}  ${String(n).padStart(9)}  ${(100*n/samples).toFixed(1)}%`);
            return `Profiled ${(m.tStateCount - start).toLocaleString()} t-states, ` +
                `${samples.toLocaleString()} instructions in range.\n` +
                `  addr        count  share\n` + lines.join("\n");
        },
    },
};

TOOLS["type"] = {
    description: "Type text at the keyboard, as if a person did. Runs the machine until the ROM " +
        "or DOS has taken every keystroke (about 15 characters per emulated second), then " +
        "a short settle so it can act on the last one. Each key waits until the machine next " +
        "scans the keyboard, so keys typed while a DOS is busy aren't lost. Use \\n for Enter.",
    inputSchema: {
        type: "object",
        properties: {
            text: {type: "string", description: "Text to type. A newline (or the two characters \\n) means Enter."},
            settleSeconds: {type: "number", description: "Emulated seconds to run after the last key is taken, defaults to 0.1"},
            maxSeconds: {type: "number", description: "Give up if the keys aren't all taken within this many emulated seconds, defaults to 60"},
        },
        required: ["text"],
    },
    run: args => {
        const m = needMachine();
        // Accept both a real newline and a literal backslash-n, since it's easy
        // to send either and typing "\\n" at Basic is never what anyone wants.
        const text = args.text.replace(/\\n/g, "\n").replace(/\\t/g, "\t");
        m.keyboard.simulateKeyboardText(text);

        // The keyboard holds each key event until the machine reads its row, and for
        // a while after, so any fixed settle time is a guess. Guess too short and the
        // leftover keys leak into whatever you do next. Instead run until the queue
        // is empty.
        const start = m.tStateCount;
        m.drainKeyboard(Math.round((args.maxSeconds ?? 60)*m.clockHz));
        const typing = m.tStateCount - start;
        if (m.keyboard.keyQueue.length > 0) {
            // Don't leave stale keys behind to corrupt the next step.
            const left = m.keyboard.keyQueue.length;
            m.keyboard.keyQueue.length = 0;
            m.keyboard.clearKeyboard();
            throw new Error(`Only some of the text was taken after ${typing.toLocaleString()} t-states; ` +
                `${left} key events were still queued and have been discarded. Is the ROM reading ` +
                `the keyboard? (A running program that doesn't poll it won't take keys.)`);
        }
        const settle = m.runCycles(Math.round((args.settleSeconds ?? 0.1)*m.clockHz));
        return `Typed ${JSON.stringify(text)}. All keys taken after ${typing.toLocaleString()} t-states ` +
            `(${(typing/m.clockHz).toFixed(2)}s), then settled ${settle.toLocaleString()} more.`;
    },
};

//--- JSON-RPC 2.0 over stdio.

/**
 * The successful reply to a request.
 */
function reply(id: any, result: any): object {
    return {jsonrpc: "2.0", id, result};
}

/**
 * The error reply to a request, for protocol errors (a tool's failure is a successful reply).
 */
function replyError(id: any, code: number, message: string): object {
    return {jsonrpc: "2.0", id, error: {code, message}};
}

/**
 * Handle one JSON-RPC request or notification.
 *
 * @returns a promise for the reply to send, or for undefined if there's none (for a notification).
 */
export async function handleRequest(request: any): Promise<object | undefined> {
    // Valid JSON can still be something other than a request, such as null or a number.
    if (typeof request !== "object" || request === null || Array.isArray(request)) {
        return replyError(null, -32600, "Invalid Request: not a JSON object");
    }
    const {id, method, params} = request;

    switch (method) {
        case "initialize":
            return reply(id, {
                // Echo the client's version back when they ask for one, for compatibility.
                protocolVersion: params?.protocolVersion ?? PROTOCOL_VERSION,
                capabilities: {tools: {}},
                serverInfo: {name: "trs80-tool", version: "1.0.0"},
                instructions: SERVER_INSTRUCTIONS,
            });

        case "notifications/initialized":
        case "notifications/cancelled":
            // Notifications have no id and take no reply.
            return undefined;

        case "ping":
            return reply(id, {});

        case "tools/list":
            return reply(id, {
                tools: Object.entries(TOOLS).map(([name, tool]) => ({
                    name,
                    description: tool.description,
                    inputSchema: tool.inputSchema,
                    ...(tool.annotations === undefined ? {} : {annotations: tool.annotations}),
                })),
            });

        case "tools/call": {
            const tool = TOOLS[params?.name];
            if (tool === undefined) {
                return replyError(id, -32602, "Unknown tool: " + params?.name);
            }
            try {
                const output = await tool.run(params.arguments ?? {});
                return typeof output === "string"
                    ? reply(id, {content: [{type: "text", text: output}]})
                    : reply(id, {
                        content: [{type: "text", text: output.text}],
                        ...(output.isError ? {isError: true} : {}),
                    });
            } catch (e) {
                // Report tool failures in the result, not as protocol errors, so the
                // assistant sees what went wrong and can try something else.
                // A DiskError's details (such as a list of choices) help the assistant try again.
                const message = e instanceof DiskError ? e.fullText() : e instanceof Error ? e.message : String(e);
                return reply(id, {
                    content: [{type: "text", text: "Error: " + message}],
                    isError: true,
                });
            }
        }

        default:
            return id !== undefined ? replyError(id, -32601, "Method not found: " + method) : undefined;
    }
}

/**
 * Handle one line of input, a request, and send the reply, if any.
 *
 * @param write where to send the reply.
 */
async function handleLine(line: string, write: (message: object) => void): Promise<void> {
    let request: any;
    try {
        request = JSON.parse(line);
    } catch (e) {
        write(replyError(null, -32700, "Parse error"));
        return;
    }
    try {
        const response = await handleRequest(request);
        if (response !== undefined) {
            write(response);
        }
    } catch (e) {
        const id = request?.id;
        if (id !== undefined) {
            write(replyError(id, -32603, e instanceof Error ? e.message : String(e)));
        }
    }
}

/**
 * The lines of input waiting to be handled. Each one is handled after the one before it has finished, so
 * that the replies come in the order of the requests and two tools never run at once.
 */
export class LineQueue {
    /** Settles when the last line pushed has been handled. It never rejects, so the queue can't stall. */
    private last: Promise<void> = Promise.resolve();

    /**
     * @param write where to send the replies.
     */
    constructor(private readonly write: (message: object) => void) {
    }

    /**
     * Handle a line once the lines before it have been. A line whose handling fails, even in a way that
     * {@link handleLine} doesn't expect, is reported on standard error, and the lines after it are still handled.
     */
    public push(line: string): void {
        this.last = this.last
            .then(() => handleLine(line, this.write))
            .catch(e => console.error("Failed to handle a request: " + (e instanceof Error ? e.message : String(e))));
    }

    /**
     * A promise that settles once every line pushed so far has been handled.
     */
    public idle(): Promise<void> {
        return this.last;
    }
}

/**
 * Write a message to the protocol channel, one per line.
 */
function send(message: object): void {
    process.stdout.write(JSON.stringify(message) + "\n");
}

/**
 * Run the MCP server, reading requests from stdin until it closes. Requests are handled one at a time, in
 * the order they arrive, so that the replies come in the same order and two tools never run at once.
 */
export function mcp(): void {
    // stdout belongs to the protocol. The emulator logs things like ROM-write
    // warnings, and any of that on stdout would corrupt the stream.
    console.log = (...args: any[]) => process.stderr.write(args.join(" ") + "\n");
    console.info = console.log;
    console.warn = console.log;
    console.error = console.log;
    // The disk tools' text goes into JSON, which mustn't have escape codes.
    setColorLevel("off");

    const queue = new LineQueue(send);
    let buffer = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", chunk => {
        buffer += chunk;
        for (;;) {
            const newline = buffer.indexOf("\n");
            if (newline < 0) {
                break;
            }
            const line = buffer.substring(0, newline).trim();
            buffer = buffer.substring(newline + 1);
            if (line === "") {
                continue;
            }
            queue.push(line);
        }
    });
    // Finish the requests already read before exiting.
    process.stdin.on("end", () => {
        queue.idle().then(() => process.exit(0));
    });
}

TOOLS["run_until_screen"] = {
    description: "Run until some text appears on the screen, then report how many t-states it " +
        "took. The screen is only checked every checkEvery instructions (default 2,000, roughly " +
        "10,000-20,000 t-states), so the time can be that much late: fine for runs of millions of " +
        "t-states, too coarse for short ones. For exact timing use run_until_memory.",
    inputSchema: {
        type: "object",
        properties: {
            text: {type: "string", description: "Text to wait for, anywhere on screen"},
            maxCycles: {type: "integer", description: "Give up after this many t-states"},
            checkEvery: {type: "integer", description: "Instructions between screen checks, defaults to 2000"},
        },
        required: ["text", "maxCycles"],
    },
    run: args => {
        const m = needMachine();
        const start = m.tStateCount;
        const limit = start + args.maxCycles;
        // Checking the screen after every instruction would dominate the run time,
        // so only look every so often. The screen doesn't change that fast.
        const CHECK_EVERY = Math.max(1, args.checkEvery ?? 2000);
        let found = false;
        while (m.tStateCount < limit) {
            for (let i = 0; i < CHECK_EVERY; i++) {
                m.step();
            }
            if (m.screen.lines().join("\n").includes(args.text)) {
                found = true;
                break;
            }
        }
        const used = m.tStateCount - start;
        return found
            ? `Found ${JSON.stringify(args.text)} after ${used.toLocaleString()} t-states ` +
              `(${(used/m.clockHz).toFixed(3)}s emulated).`
            : `Did NOT see ${JSON.stringify(args.text)} within ${args.maxCycles.toLocaleString()} t-states.`;
    },
};

TOOLS["disassemble"] = {
    description: "Disassemble instructions straight out of the machine's memory, following the " +
        "bytes as the CPU would. Works on ROM as well as RAM. On the stock Level II ROM, " +
        "\"rst 08\" is followed by an inline byte (the character the Basic syntax checker " +
        "expects), and this shows it as such rather than decoding it as an instruction.",
    inputSchema: {
        type: "object",
        properties: {
            address: {type: "integer", description: "Address to start at"},
            count: {type: "integer", description: "How many instructions, defaults to 16, max 200"},
            rst8Inline: {type: "boolean", description: "Treat the byte after \"rst 08\" as inline data. " +
                "Defaults to true on the stock Level II ROM and false otherwise."},
        },
        required: ["address"],
    },
    run: args => {
        const m = needMachine();
        const count = Math.min(args.count ?? 16, 200);
        const rst8Inline = args.rst8Inline ?? m.rst8IsSyntaxCheck;
        const disasm = new Disasm();
        const lines: string[] = [];
        let address = args.address;
        for (let i = 0; i < count; i++) {
            const instruction = disasm.disassembleTrace(address, a => m.trs80.readMemory(a));
            if (instruction === undefined) {
                break;
            }
            if (rst8Inline && instruction.bin.length === 1 && instruction.bin[0] === 0xCF) {
                const expected = m.trs80.readMemory(address + 1);
                const shown = expected >= 32 && expected < 127 ? `'${String.fromCharCode(expected)}'` : hex(expected, 2);
                lines.push(`${hex(address)}  ${("CF " + hex(expected, 2).substring(2)).padEnd(12)}  ` +
                    `rst 08  ; syntax check, expects ${shown}`);
                address += 2;
                continue;
            }
            lines.push(`${hex(address)}  ${instruction.binText().padEnd(12)}  ${instruction.toText(false)}`);
            address += instruction.bin.length;
        }
        return lines.join("\n");
    },
};

TOOLS["search_memory"] = {
    description: "Find a byte sequence in memory. Useful for locating a known code idiom in ROM " +
        "when you don't have a symbol for it.",
    inputSchema: {
        type: "object",
        properties: {
            bytes: {type: "array", items: {type: "integer"}, description: "Byte sequence to find"},
            start: {type: "integer", description: "First address to search, defaults to 0"},
            end: {type: "integer", description: "Last address to search, defaults to 0xFFFF"},
        },
        required: ["bytes"],
    },
    run: args => {
        const m = needMachine();
        const start = args.start ?? 0;
        const end = Math.min(args.end ?? 0xFFFF, 0xFFFF);
        const pattern: number[] = args.bytes.map((b: number) => b & 0xFF);
        const hits: number[] = [];
        for (let address = start; address + pattern.length - 1 <= end; address++) {
            let match = true;
            for (let i = 0; i < pattern.length; i++) {
                if (m.trs80.readMemory(address + i) !== pattern[i]) {
                    match = false;
                    break;
                }
            }
            if (match) {
                hits.push(address);
                if (hits.length >= 50) {
                    break;
                }
            }
        }
        return hits.length === 0
            ? "Not found."
            : `${hits.length} match${hits.length === 1 ? "" : "es"}: ` + hits.map(a => hex(a)).join(", ");
    },
};

TOOLS["key"] = {
    description: "Press or release a single key, and leave it that way. Use this when a program " +
        "cares that a key is held down, like a game reading the keyboard every frame. Key names " +
        "are browser style: \"a\", \" \", \"Enter\", \"ArrowLeft\", \"Shift\". On a Model 4, " +
        "\"Control\", \"CapsLock\", \"F1\", \"F2\", and \"F3\" press the Model 4's own keys. For a " +
        "control character, \"key\" Control pressed, \"type\" the letter, then \"key\" Control released.",
    inputSchema: {
        type: "object",
        properties: {
            key: {type: "string", description: "Key name, browser style"},
            pressed: {type: "boolean", description: "True to press, false to release"},
        },
        required: ["key", "pressed"],
    },
    run: args => {
        const m = needMachine();
        m.keyboard.keyEvent(args.key, args.pressed);
        return `${args.pressed ? "Pressed" : "Released"} ${JSON.stringify(args.key)}. ` +
            `It stays that way until you change it; call "run" to let the machine see it.`;
    },
};

TOOLS["load_program"] = {
    description: "Load and start a program file (.cmd, .cas, .bas and so on) on the running " +
        "machine, the way \"trs80-tool run <program>\" does. For a program that replaces the ROM, " +
        "use \"boot\" instead. On a Model 4, a TRSDOS 6 program (one that loads below 0x3C00) is " +
        "run by booting LS-DOS 6.3.1 with the program on a disk in drive 1. A disk image, floppy or hard " +
        "disk, is mounted and booted.",
    inputSchema: {
        type: "object",
        properties: {path: {type: "string", description: "Path to the program file"}},
        required: ["path"],
    },
    run: args => {
        const m = needMachine();
        const file = decodeTrs80File(new Uint8Array(fs.readFileSync(args.path)), {filename: args.path});
        if ((file as any).error !== undefined) {
            throw new Error(`Can't read ${args.path}: ${(file as any).error}`);
        }
        if (!canRunFile(file as any)) {
            throw new Error(`Can't run ${args.path}: it's a ${(file as any).className}, not a program, a floppy, or an HDV hard disk`);
        }
        if (isHardDisk(file as any)) {
            // These throw if it can't be booted.
            const plan = planHardDiskBoot(file as any);
            const model = modelTypeToNumber(m.trs80.getConfig().modelType);
            checkHardDiskBootModel(plan, model);
            makeHardDiskBootFloppy(NODE_TEMPLATES, plan, model);
        }
        const programName = path.basename(args.path);
        m.trs80.setAutoRunDiskMaker(program => makeAutoRunDisks(NODE_TEMPLATES, program, programName));
        m.trs80.runTrs80File(file as any);
        return `Loaded and started ${args.path} (${(file as any).className}).` + shortHardDiskNote(file as any);
    },
};

// Where call_routine's pushed return address points. The routine returning here is
// how we know it's done; that instruction never actually runs.
const RETURN_SENTINEL = 0xFFFF;
const ALL_REGISTERS = ["af", "bc", "de", "hl", "afPrime", "bcPrime", "dePrime", "hlPrime",
    "ix", "iy", "sp", "pc", "memptr", "i", "r", "iff1", "iff2", "im", "halted"];

TOOLS["call_routine"] = {
    description: "Call a machine-language routine the way a program would: set registers, push a " +
        "return address, jump in, and run until it returns. Reports exactly how many t-states the " +
        "routine took, including its final RET but not the caller's 17-cycle CALL. Interrupts are " +
        "held off during the call so they don't pollute the count. Afterwards every CPU register is " +
        "put back, so the machine carries on where it was; memory changes (pixels drawn, " +
        "variables written) are kept.",
    inputSchema: {
        type: "object",
        properties: {
            address: {type: "integer", description: "Address of the routine"},
            a: {type: "integer", description: "Value for A"},
            bc: {type: "integer"}, de: {type: "integer"}, hl: {type: "integer"},
            ix: {type: "integer"}, iy: {type: "integer"},
            push: {type: "array", items: {type: "integer"},
                description: "16-bit words to push after the return address, in order, so the last " +
                    "ends up on top. For entering a routine partway through, where it expects things " +
                    "already on the stack."},
            maxCycles: {type: "integer", description: "Give up after this many t-states, defaults to 10,000,000"},
            interrupts: {type: "boolean", description: "Leave interrupts enabled during the call, defaults to false"},
        },
        required: ["address"],
    },
    run: args => {
        const m = needMachine();
        const regs = (m.trs80 as any).z80.regs;
        const saved: Record<string, number> = {};
        for (const name of ALL_REGISTERS) {
            saved[name] = regs[name];
        }
        try {
            if (args.a !== undefined) {
                regs.af = ((args.a & 0xFF) << 8) | (regs.af & 0xFF);
            }
            for (const name of ["bc", "de", "hl", "ix", "iy"]) {
                if (args[name] !== undefined) {
                    regs[name] = args[name] & 0xFFFF;
                }
            }
            if (!args.interrupts) {
                regs.iff1 = 0;
                regs.iff2 = 0;
            }
            regs.halted = 0;

            const push = (word: number) => {
                regs.sp = (regs.sp - 2) & 0xFFFF;
                m.trs80.writeMemory(regs.sp, word & 0xFF);
                m.trs80.writeMemory((regs.sp + 1) & 0xFFFF, (word >> 8) & 0xFF);
            };
            // Once the routine has popped everything and returned, SP is back here.
            // Checking SP as well as PC means a stray jump to the sentinel doesn't count.
            const returnSp = regs.sp;
            push(RETURN_SENTINEL);
            for (const word of args.push ?? []) {
                push(word);
            }
            regs.pc = args.address;

            const start = m.tStateCount;
            const limit = start + (args.maxCycles ?? 10_000_000);
            let returned = false;
            while (m.tStateCount < limit) {
                m.step();
                if (regs.pc === RETURN_SENTINEL && regs.sp === returnSp) {
                    returned = true;
                    break;
                }
            }
            const used = m.tStateCount - start;
            const state = ["af", "bc", "de", "hl", "ix", "iy"].map(r => `${r}=${hex(regs[r])}`).join(" ");
            return returned
                ? `Returned after ${used.toLocaleString()} t-states.\nRegisters at return: ${state}`
                : `Did NOT return within ${used.toLocaleString()} t-states. PC was ${hex(regs.pc)}, ` +
                  `SP ${hex(regs.sp)}.\nRegisters: ${state}`;
        } finally {
            for (const name of ALL_REGISTERS) {
                regs[name] = saved[name];
            }
        }
    },
};

TOOLS["run_until_memory"] = {
    description: "Run until a memory byte holds a given value, checking after every instruction, and " +
        "report exactly how many t-states that took. Exact to the instruction, unlike " +
        "run_until_screen. Good for timing a program by its own work: wait for the first and last " +
        "bytes of a screen fill to be written, or have the program POKE a flag when it's done.",
    inputSchema: {
        type: "object",
        properties: {
            address: {type: "integer", description: "Address to watch"},
            value: {type: "integer", description: "Value to wait for"},
            mask: {type: "integer", description: "Only compare these bits, defaults to 0xFF"},
            maxCycles: {type: "integer", description: "Give up after this many t-states"},
        },
        required: ["address", "value", "maxCycles"],
    },
    run: args => {
        const m = needMachine();
        if (args.address >= 0x3800 && args.address < 0x3C00) {
            // Reading the keyboard matrix feeds queued keys to the machine, so watching
            // it would change what we're watching.
            throw new Error("Can't watch the keyboard matrix (0x3800-0x3BFF); reading it consumes keys.");
        }
        const mask = (args.mask ?? 0xFF) & 0xFF;
        const value = args.value & mask;
        const matches = () => (m.trs80.readMemory(args.address) & mask) === value;
        if (matches()) {
            return `${hex(args.address)} already holds ${hex(value, 2)}; ran nothing.`;
        }
        const start = m.tStateCount;
        const limit = start + args.maxCycles;
        let found = false;
        while (m.tStateCount < limit) {
            m.step();
            if (matches()) {
                found = true;
                break;
            }
        }
        const used = m.tStateCount - start;
        return found
            ? `${hex(args.address)} became ${hex(value, 2)} after ${used.toLocaleString()} t-states ` +
              `(${(used/m.clockHz).toFixed(4)}s emulated).`
            : `${hex(args.address)} did NOT become ${hex(value, 2)} within ${args.maxCycles.toLocaleString()} ` +
              `t-states; it holds ${hex(m.trs80.readMemory(args.address), 2)}.`;
    },
};

TOOLS["load_basic"] = {
    description: "Put a Basic listing straight into memory on the stock ROM, the way loading it " +
        "from tape would, instead of typing it. Much faster than \"type\", which manages about " +
        "20 characters a second. Replaces any program already there and doesn't run it. The " +
        "machine must be at READY. Stock Level II ROM only; with a replacement ROM, type the " +
        "program instead.",
    inputSchema: {
        type: "object",
        properties: {
            text: {type: "string", description: "The listing, one numbered line per line"},
        },
        required: ["text"],
    },
    run: args => {
        const m = needMachine();
        if (!m.rst8IsSyntaxCheck) {
            throw new Error("load_basic only works with the stock Level II ROM, whose program format " +
                "it writes. With a replacement ROM, use \"type\".");
        }
        // Basic keeps the address of its first program line here once it's set up memory.
        const start = m.trs80.readMemory(0x40A4) | (m.trs80.readMemory(0x40A5) << 8);
        if (start < 0x4200) {
            throw new Error("Basic hasn't set up memory yet. Boot and let it reach READY first.");
        }
        const text = args.text.replace(/\\n/g, "\n");
        const binary = parseBasicText(text);
        if (typeof binary === "string") {
            throw new Error("Couldn't parse the listing: " + binary);
        }
        const program = decodeBasicProgram(binary);
        if (program === undefined) {
            throw new Error("Parsed the listing but couldn't decode the result.");
        }
        m.trs80.loadBasicProgram(program);
        const lines = text.split("\n").filter((l: string) => l.trim() !== "").length;
        return `Loaded ${lines} line${lines === 1 ? "" : "s"} at ${hex(start)}. Type RUN to run it ` +
            `(for exact timing, type RUN without the Enter and press Enter with "key").`;
    },
};

TOOLS["record_start"] = {
    description: "Start recording video. Frames are taken at a fixed interval of emulated " +
        "time, so the result plays back in real time and shows honestly how fast a program " +
        "is. Everything that runs the machine after this is recorded, so type RUN without " +
        "the Enter first, start recording, then press Enter with \"key\". Call record_stop " +
        "to write the file.",
    inputSchema: {
        type: "object",
        properties: {
            path: {type: "string", description: "Where to write the .mp4"},
            fps: {type: "integer", description: "Frames per second, defaults to 30"},
            scale: {type: "integer",
                description: "Whole-number pixel scale, defaults to 2"},
        },
        required: ["path"],
    },
    run: args => {
        const m = needMachine();
        if (m.recorder !== undefined) {
            throw new Error(`Already recording to ${m.recorder.pathname}. Call record_stop first.`);
        }
        const fps = args.fps ?? DEFAULT_FPS;
        const scale = args.scale ?? DEFAULT_SCALE;
        if (fps < 1 || fps > 60) {
            throw new Error("fps must be between 1 and 60");
        }
        if (scale < 1 || scale > 8) {
            throw new Error("scale must be between 1 and 8");
        }
        const tStatesPerFrame = Math.round(m.clockHz/fps);
        m.recorder = new Recorder(m.renderer, args.path, fps, scale, m.tStateCount, tStatesPerFrame);
        return `Recording to ${args.path} at ${fps} fps, ` +
            `${m.renderer.width*scale}x${m.renderer.height*scale}, ` +
            `one frame every ${tStatesPerFrame.toLocaleString()} t-states. ` +
            `Run the machine, then call record_stop.`;
    },
};

TOOLS["record_stop"] = {
    description: "Stop recording and encode the video with ffmpeg. Reports how long the " +
        "clip is, which is emulated time, not how long the recording took.",
    inputSchema: {
        type: "object",
        properties: {},
    },
    run: () => {
        const m = needMachine();
        const recorder = m.recorder;
        if (recorder === undefined) {
            throw new Error("Not recording. Call record_start first.");
        }
        m.recorder = undefined;
        recorder.encode();

        const seconds = recorder.frameCount/recorder.fps;
        const bytes = fs.statSync(recorder.pathname).size;
        return `Wrote ${recorder.pathname}: ${recorder.frameCount} frames, ` +
            `${seconds.toFixed(1)}s at ${recorder.fps} fps, ` +
            `${(bytes/1024).toFixed(0)} KB.` +
            (recorder.truncated ? ` Stopped early at the ${MAX_FRAMES} frame limit.` : "");
    },
};

TOOLS["screenshot"] = {
    description: "Write the current screen to a PNG, in the same colors as the video.",
    inputSchema: {
        type: "object",
        properties: {
            path: {type: "string", description: "Where to write the .png"},
            scale: {type: "integer",
                description: "Whole-number pixel scale, defaults to 2"},
        },
        required: ["path"],
    },
    run: args => {
        const m = needMachine();
        const scale = args.scale ?? DEFAULT_SCALE;
        if (scale < 1 || scale > 8) {
            throw new Error("scale must be between 1 and 8");
        }
        const frame = new Uint8Array(m.renderer.width*m.renderer.height*3);
        m.renderer.render(m.screen.snapshot(), frame);
        runFfmpeg(frame, m.renderer.width, m.renderer.height, args.path, 1, scale, true);
        const bytes = fs.statSync(args.path).size;
        return `Wrote ${args.path}: ${m.renderer.width*scale}x${m.renderer.height*scale}, ` +
            `${(bytes/1024).toFixed(0)} KB.`;
    },
};

/**
 * A sentence to add to a result if the file is a hard disk image that looks cut short, or else an empty string.
 */
function shortHardDiskNote(file: Trs80File): string {
    const warning = isHardDisk(file) ? describeShortHardDisk(file, findHardDiskPartitions(file)) : undefined;
    return warning === undefined ? "" : " " + warning;
}

/**
 * Why a hard disk can't be booted on a model, or undefined if it can.
 */
function getHardDiskBlocker(hardDisk: HardDisk, model: BootModel): string | undefined {
    try {
        checkHardDiskBootModel(planHardDiskBoot(hardDisk), model);
        return undefined;
    } catch (e) {
        if (e instanceof DiskError) {
            return e.message;
        }
        throw e;
    }
}

TOOLS["mount_disk"] = {
    description: "Mount a floppy disk image (.dsk, .dmk, .jv1, .jv3, .hfe, .mfm, .imd, optionally gzipped as .gz) in a drive, without " +
        "rebooting. Use this when a program needs more than one disk, for instance a DOS in " +
        "drive 0 and an application in drive 1: mount them all, then call \"reset\" to boot " +
        "from drive 0. For the single-disk case, \"load_program\" mounts and boots in one step. " +
        "Also mounts an HDV hard disk image, in one of four hard drives with their own numbers. With no floppy in " +
        "drive 0, the machine boots from hard drive 0 if its first partition has LDOS 5.3 or LS-DOS 6.3 with a " +
        "CONFIG/SYS (its saved hard disk driver). Otherwise boot a floppy whose DOS has a driver for Radio " +
        "Shack's hard disk controller.",
    inputSchema: {
        type: "object",
        properties: {
            path: {type: "string", description: "Path to the disk image"},
            drive: {type: "integer", description: "Drive number (floppy or hard, depending on the image), defaults to 0"},
        },
        required: ["path"],
    },
    run: args => {
        const m = needMachine();
        const drive = args.drive ?? 0;
        const file = decodeTrs80File(new Uint8Array(fs.readFileSync(args.path)), {filename: args.path});
        if ((file as any).error !== undefined) {
            throw new Error(`Can't read ${args.path}: ${(file as any).error}`);
        }
        if (isHardDisk(file as any)) {
            m.trs80.loadHardDisk(file as any, drive);
            const blocker = getHardDiskBlocker(file as any, modelTypeToNumber(m.trs80.getConfig().modelType));
            return `Mounted ${args.path} (${(file as any).className}) in hard drive ${drive}. ` +
                (blocker !== undefined ? `${blocker} It can be used from a DOS booted from a floppy, with a hard disk driver.` :
                    drive !== 0 ? "Only the one in hard drive 0 can boot." :
                        `Call "reset" to boot from it, with no floppy in drive 0.`) + shortHardDiskNote(file as any);
        }
        if (!isFloppy(file as any)) {
            throw new Error(`${args.path} is a ${(file as any).className}, not a floppy disk or an HDV hard disk`);
        }
        m.trs80.loadFloppyDisk(file as any, drive);
        return `Mounted ${args.path} (${(file as any).className}) in drive ${drive}. ` +
            `Call "reset" to boot from drive 0.`;
    },
};

TOOLS["save_disk"] = {
    description: "Save the floppy (or hard disk) in a drive to an image file, with whatever the emulated machine has written " +
        "to it since it was mounted. The emulator never changes the file it mounted, so this is how to keep " +
        "what a DOS did, for instance to look at it with the \"dir\", \"info\" or \"sectors\" tools. The image " +
        "is saved in the format it was mounted in (gzipped if the path ends in .gz), so give the path that " +
        "format's extension. It won't replace an existing file unless \"overwrite\" is true.",
    inputSchema: {
        type: "object",
        properties: {
            path: {type: "string", description: "Path to write the image to"},
            drive: {type: "integer", description: "Drive number, defaults to 0"},
            hard: {type: "boolean", description: "Whether it's a hard drive's number, not a floppy drive's, " +
                "defaults to false"},
            overwrite: {type: "boolean", description: "Replace the file if it exists, defaults to false"},
        },
        required: ["path"],
    },
    run: args => {
        const m = needMachine();
        const drive = args.drive ?? 0;
        const driveName = (args.hard === true ? "hard drive " : "drive ") + drive;
        const disk = args.hard === true ? m.trs80.getHardDisk(drive) : m.trs80.getFloppyDisk(drive);
        if (disk === undefined) {
            throw new Error(`No disk is mounted in ${driveName}`);
        }
        const exists = fs.existsSync(args.path);
        if (exists && args.overwrite !== true) {
            throw new Error(`${args.path} exists; pass "overwrite": true to replace it`);
        }
        const gzipped = args.path.toLowerCase().endsWith(".gz");
        const bytes = gzipped ? zlib.gzipSync(disk.binary) : disk.binary;
        fs.writeFileSync(args.path, bytes);
        return `Saved ${driveName} (${disk.className}) to ${args.path}, ${bytes.length} bytes.`;
    },
};

TOOLS["reset"] = {
    description: "Reset the machine, as if you'd pressed the reset button. Keeps whatever " +
        "disks are mounted, so this is how you boot from a disk you mounted with mount_disk. " +
        "With no floppy in drive 0, a hard disk in hard drive 0 boots, if it can (mount_disk says). " +
        "On a Model I the button only raises a non-maskable interrupt, which boots if " +
        "there's a disk drive and otherwise returns to Basic with memory intact.",
    inputSchema: {
        type: "object",
        properties: {},
    },
    run: () => {
        const m = needMachine();
        m.trs80.pressResetButton();
        return `Reset. Run the machine to let it boot.`;
    },
};

//--- Disk image tools.
//
// These run the command-line tool's commands in this process, so that a program (such as a GUI) that
// makes many calls doesn't pay a Node start for each. They return the same JSON that the commands' --json
// prints, documented in json.ts and disk/DiskJson.ts, but on one line. A document that describes a failure
// (an input that can't be read, a disk command that fails) comes back with isError, but is still the whole
// document, whose errorCode fields say what the command line's exit status would be.
//
// Only disk_write changes anything on the host. It's a separate tool, rather than an argument of "disk",
// because clients ask permission per tool, so that a user can allow reading without allowing writing.

// The hints for the tools that change nothing.
const READ_ONLY_TOOL: ToolAnnotations = {readOnlyHint: true, openWorldHint: false};

// What the tools say about paths.
const PATH_NOTE = "Paths are on the host, relative to the server's working directory unless absolute, and may " +
    "have wildcards.";

/**
 * A required argument that must be a non-empty array of strings.
 *
 * @throws Error if it isn't.
 */
function stringArrayArg(args: any, name: string): string[] {
    const value = args[name];
    if (!Array.isArray(value) || value.length === 0 || !value.every(item => typeof item === "string")) {
        throw new Error(name + " must be a non-empty array of strings");
    }
    return value;
}

/**
 * An optional argument that must be a boolean, false if missing.
 *
 * @throws Error if it's there and isn't a boolean.
 */
function booleanArg(args: any, name: string): boolean {
    const value = args[name] ?? false;
    if (typeof value !== "boolean") {
        throw new Error(name + " must be true or false");
    }
    return value;
}

/**
 * An optional argument that names a CP/M format (--cpm-format), as the layout it means.
 *
 * @throws Error if it's there and isn't a string, or isn't the name of a format (listing them).
 */
function cpmFormatArg(args: any): CpmVerifiedLayout | undefined {
    const value = args["cpmFormat"];
    if (value === undefined) {
        return undefined;
    }
    if (typeof value !== "string") {
        throw new Error("cpmFormat must be a string");
    }
    return resolveCpmFormat(value);
}

// The description of the cpmFormat argument of the tools that read disks.
const CPM_FORMAT_DESCRIPTION = "Read CP/M floppies with this CP/M layout, such as \"mm-system\" or " +
    "\"mm-ds-data\", whatever they would be detected as. Needed to write to a disk that's in doubt, and to read " +
    "or save one with an empty directory that isn't recognized as blank. An unknown name's error lists them all.";

/**
 * The output for a JSON document, compact since it all goes into the caller's context, which is a failure
 * if the command line would have exited with an error.
 */
function jsonOutput(document: unknown, exitCode: ToolExitCode): ToolOutput {
    return {text: JSON.stringify(document), isError: exitCode !== ToolExitCode.SUCCESS};
}

/**
 * The output for the "infiles" document of "dir", "info" and "sectors".
 */
function infilesOutput(infiles: InfileJson[]): ToolOutput {
    return jsonOutput({infiles}, infilesExitCode(infiles));
}

/**
 * Do a "disk" tool call.
 *
 * @param readOnly whether the run must change nothing (see {@link diskJsonRun}).
 */
async function runDiskTool(args: any, readOnly: boolean): Promise<ToolOutput> {
    if (typeof args.image !== "string") {
        throw new Error("image must be a string");
    }
    // Check the name here, so that the error is the one that lists the formats.
    const cpmFormat = cpmFormatArg(args);
    const words = stringArrayArg(args, "words");
    const {json, exitCode} = await diskJsonRun(expandInputPattern(args.image),
        cpmFormat === undefined ? words : ["--cpm-format", cpmFormat.id, ...words], readOnly);
    return jsonOutput(json, exitCode);
}

// The arguments of "disk" and "disk_write".
const DISK_TOOL_SCHEMA = {
    type: "object",
    properties: {
        image: {type: "string", description: "The disk image (floppy or HDV hard disk)"},
        words: {
            type: "array",
            items: {type: "string"},
            description: "The words after the image on the command line: global options such as " +
                "--partition, then commands separated by lone \":\" words, e.g. " +
                "[\"info\", \":\", \"dir\", \"--system\"]",
        },
        cpmFormat: {type: "string", description: CPM_FORMAT_DESCRIPTION},
    },
    required: ["image", "words"],
};

TOOLS["dir"] = {
    description: "List the files in disk images (or CAS files, WAV files, and archives), as \"trs80-tool dir --json\" " +
        "prints it: {infiles: [{infile, os, files: [...], warnings}]}. " + PATH_NOTE,
    inputSchema: {
        type: "object",
        properties: {
            images: {type: "array", items: {type: "string"}, description: "The files to list"},
            system: {type: "boolean", description: "Include system files, defaults to false"},
            cpmRecords: {type: "boolean",
                description: "Keep CP/M files' whole 128-byte records, defaults to false"},
            cpmFormat: {type: "string", description: CPM_FORMAT_DESCRIPTION},
            deleted: {type: "boolean",
                description: "Also list deleted files, each with a \"deleted\" field saying whether its data " +
                    "is still there and whether extract --deleted would write it (extractable), whether that " +
                    "rests on the file's contents or on allocation alone (evidence), why disk's " +
                    "unkill would refuse it (unkillRefusal, missing if it would restore it), and a " +
                    "\"deletedFiles\" field on each image saying whether its deleted files can be listed; " +
                    "defaults to false"},
        },
        required: ["images"],
    },
    annotations: READ_ONLY_TOOL,
    run: args => infilesOutput(dirJsonInfiles(expandInputPatterns(stringArrayArg(args, "images")),
        booleanArg(args, "system"), booleanArg(args, "cpmRecords"), cpmFormatArg(args), booleanArg(args, "deleted"))),
};

TOOLS["info"] = {
    description: "Describe files (disk images, cassettes, programs), as \"trs80-tool info --json\" prints " +
        "it: {infiles: [{infile, size, sha256, contentType, description, floppy | hardDisk | cassette | archive, " +
        "warnings}]}. " + PATH_NOTE,
    inputSchema: {
        type: "object",
        properties: {
            images: {type: "array", items: {type: "string"}, description: "The files to describe"},
            verbose: {type: "boolean",
                description: "Add the geometry and the file system's details, defaults to false"},
            cpmFormat: {type: "string", description: CPM_FORMAT_DESCRIPTION},
        },
        required: ["images"],
    },
    annotations: READ_ONLY_TOOL,
    run: args => infilesOutput(infoJsonInfiles(expandInputPatterns(stringArrayArg(args, "images")),
        booleanArg(args, "verbose"), cpmFormatArg(args))),
};

TOOLS["sectors"] = {
    description: "List the sectors of floppy images, as \"trs80-tool sectors --json\" prints it: " +
        "{infiles: [{infile, sectors: [...], imagingArtifacts: [...], warnings}]}, each sector with its " +
        "position, density, CRC status and the files that use it, and the bad ones that an imaging " +
        "artifact explains (a read that began late or stopped after one revolution, or a converter's CRC " +
        "marker) with its imagingArtifact. That's thousands of entries for a whole disk, so consider " +
        "bad. " + PATH_NOTE,
    inputSchema: {
        type: "object",
        properties: {
            images: {type: "array", items: {type: "string"}, description: "The floppy images"},
            bad: {type: "boolean",
                description: "Only the bad sectors, and only the images that have some, defaults to false"},
            contents: {type: "boolean",
                description: "Include each sector's bytes in base64, which makes the output larger than " +
                    "the image, defaults to false"},
            protection: {type: "boolean",
                description: "Also list each image's signs of copy protection (\"protection\": [{kind, verdict, " +
                    "schemes, scheme, message, tracks, sectors}]), defaults to false"},
        },
        required: ["images"],
    },
    annotations: READ_ONLY_TOOL,
    run: args => infilesOutput(sectorsJsonInfiles(expandInputPatterns(stringArrayArg(args, "images")),
        booleanArg(args, "contents"), booleanArg(args, "bad"), booleanArg(args, "protection"))),
};

TOOLS["disk"] = {
    description: "Run disk commands on one disk image without changing anything, as \"trs80-tool disk " +
        "IMAGE --dry-run --json WORDS...\" would, and return its JSON: {image, commands: [{command, name, " +
        "messages, warnings, result | error}], saved, wouldHaveChanged, warnings}. Commands chain with \":\" " +
        "and may change the disk in memory (add, import, kill, mkdir, attrib, ...): wouldHaveChanged then says whether " +
        "disk_write would change the image. \"extract\", which writes host files, is refused. Try " +
        "[\"help\"] for the commands. " + PATH_NOTE,
    inputSchema: DISK_TOOL_SCHEMA,
    annotations: READ_ONLY_TOOL,
    run: args => runDiskTool(args, true),
};

TOOLS["disk_write"] = {
    description: "Run disk commands on one disk image and save the changes, as \"trs80-tool disk IMAGE " +
        "--json WORDS...\" does, and return the same JSON as the \"disk\" tool (\"saved\" is the path " +
        "written). Changes are saved once, at the end, and only if every command worked. This can " +
        "overwrite the image (or the --output file) and, with \"extract\", host files. Use \"disk\" first " +
        "to see what would happen. " + PATH_NOTE,
    inputSchema: DISK_TOOL_SCHEMA,
    annotations: {readOnlyHint: false, destructiveHint: true, openWorldHint: false},
    run: args => runDiskTool(args, false),
};
