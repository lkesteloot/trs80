import {breakdwn} from "./breakdwn";
import {scarfman} from "./scarfman";
import {createMenubar, getMenuEntryById, isMenuCommand, isMenuParent, Menu, MenuCommand, MenuParent} from "./Menubar";
import {Emulator} from "./Emulator";
import {Editor} from "./Editor";
import {wolf} from "./wolf";
import {fileOpen, fileSave} from "browser-fs-access"
import {binaryAsCasFile, casAsAudio, DEFAULT_SAMPLE_RATE, writeWavFile} from "trs80-cassette";
import {CassetteEncoding, CassetteSpeed, decodeTrs80File, isFloppy} from "trs80-base";
import {RunningState} from "trs80-emulator";
import {BUILD_DATE, BUILD_GIT_HASH} from "./build";
import {Settings} from "./Settings";
import {SCREEN_SIZES} from "./ScreenSize";
import {downloadBlob} from "trs80-emulator-web";
import {isSiteTool, SITE_APPS, SITE_HOME_PATH, SITE_NAME} from "trs80-site";

// File System Access API permission methods (WICG, not yet in TS DOM lib).
declare global {
    interface FileSystemHandle {
        queryPermission?(descriptor: {mode: "read" | "readwrite"}): Promise<"granted" | "denied" | "prompt">;
    }
}

// ID so that the user agent can have a different default or current directory for each.
const ASSEMBLY_LANGUAGE_FILES_DIR_ID = "asm_files";
const FLOPPY_FILES_DIR_ID = "floppy_files";

// File extensions for various file types.
const ASSEMBLY_LANGUAGE_EXTENSIONS = [".asm", ".s", ".z"];
const FLOPPY_FILES_EXTENSIONS = [".jv1", ".jv3", ".dmk", ".dsk", ".hfe", ".mfm", ".imd", ".gz"];

const minimalTemplate = `
        ; Where to load the program in memory.
        .org 5200h

main
        ; Disable interrupts.
        di

        ; Set up the stack. This will wrap around to FFFFh.
        ld sp,0

        ; Put your code here.
        ld hl,3C00h             ; Screen memory
        ld (hl),191             ; Graphics block

        ; Infinite loop.
        jr $

        ; Where to start the program.
        end main
`;

const screenshotExample = `
        ; Where to load the program in memory.
        .org 5200h

main
        ; Disable interrupts.
        di

        ; Set up the stack. This will wrap around to FFFFh.
        ld sp,0

        ; Copy the splash screen to the screen.
        ld hl,splash            ; Source of splash screen
        ld de,3C00h             ; Screen memory

draw
        ld a,(hl)               ; Load next byte of splash screen
        or a                    ; See if it's zero
        jr z,enddraw            ; If it is, we're done
        ld (de),a               ; Draw it to the screen
        inc de                  ; Next screen location
        inc hl                  ; Next splash screen location
        jr draw                 ; Handle the next byte
enddraw

        ; Infinite loop.
        jr $

        ; Click the "EDIT" button below to start
        ; the screenshot editor for this section
        ; of the program.
        ; Screenshot
splash
        .byte "Screenshot will go here..."
        ; End screenshot
        .byte 0

        ; Where to start the program.
        end main
`;

const spaceInvaders = `        .org 0x9000
        di
        ; Set up stack.
        ld hl,0
        ld sp,hl

top:
        ld hl,15360
        ld b,100
        
loop:
        ; Draw alien.
        push hl
        ld (hl),0x80
        inc hl
        ld (hl),0x89
        inc hl
        ld (hl),0xB7
        inc hl
        ld (hl),0x9D
        inc hl
        ld (hl),0x81
        inc hl

        pop hl
        inc hl

        ; Delay loop.
        push bc
        ld bc,1500
wait:
        dec bc
        ld a,b
        or a,c
        jr nz,wait
        pop bc

        djnz loop

        jp top
`;

/**
 * Make a function that, when run, takes the user to the link.
 */
function makeLink(link: string): () => void {
    return () => {
        const a = document.createElement("a");
        a.href = link;
        a.target = "_blank";
        a.click();
    };
}

// Available templates.
interface Template {
    label: string;
    filename: string;
    code: string;
    debugOnly: boolean;
}
const TEMPLATES: Template[] = [
    { label: "Minimal", filename: "minimal", code: minimalTemplate, debugOnly: false },
    { label: "Screenshot", filename: "screenshot", code: screenshotExample, debugOnly: false },
    { label: "Wolfenstein 3D", filename: "wolfenstein", code: wolf, debugOnly: false },
    { label: "Space Invaders", filename: "space", code: spaceInvaders, debugOnly: true },
    { label: "Breakdown", filename: "breakdwn", code: breakdwn, debugOnly: true },
    { label: "Scarfman", filename: "scarfman", code: scarfman, debugOnly: true },
];

// Get the code we should display initially.
export function getDefaultExample(): string {
    return minimalTemplate;
}

// Return the filename with the extension stripped (including the period).
function stripExtension(name: string): string {
    const i = name.lastIndexOf(".");
    if (i >= 0) {
        name = name.substring(0, i);
    }

    return name;
}

// Show the About dialog box.
function showAboutDialogBox() {
    const dialog = document.createElement("dialog");
    document.body.append(dialog);
    dialog.classList.add("about-dialog");

    const title = document.createElement("div");
    title.textContent = "TRS-80 IDE";
    title.classList.add("about-dialog-title");

    const byline = document.createElement("div");
    byline.textContent = "Lawrence Kesteloot";
    byline.classList.add("about-dialog-byline");

    const version = document.createElement("div");
    version.textContent = "Version " + BUILD_GIT_HASH.substring(0, 7);
    version.classList.add("about-dialog-version");

    const date = document.createElement("div");
    const buildDate = new Date(BUILD_DATE*1000);
    date.textContent = buildDate.toLocaleDateString("en-US",
        {year: "numeric", month: "long", day: "numeric"});
    date.classList.add("about-dialog-date");

    const closeButton = document.createElement("button");
    closeButton.textContent = "OK";
    closeButton.classList.add("about-dialog-close-button");
    closeButton.addEventListener("click", () => dialog.close());

    dialog.append(title, byline, version, date, closeButton);
    dialog.addEventListener("close", () => dialog.remove());
    dialog.showModal();
}

/**
 * Make the leftmost menu, "my-trs-80 / IDE", which goes to the site's home page or to the other
 * apps on the site. The IDE's own entry is checked and does nothing.
 */
function makeSiteMenu(): MenuParent {
    const menu: Menu = [
        {
            text: SITE_NAME + " Home",
            action: () => {
                window.location.href = SITE_HOME_PATH;
            },
        },
        {
            separator: true,
        },
    ];

    for (const app of SITE_APPS) {
        if (isSiteTool(app)) {
            menu.push({
                separator: true,
            });
        }

        const isCurrent = app.id === "ide";
        menu.push({
            text: app.name,
            checked: isCurrent,
            action: () => {
                if (!isCurrent) {
                    window.location.href = app.path;
                }
            },
        });
    }

    return {
        text: SITE_NAME + " / IDE",
        menu,
    };
}

// Everything related to the menus and the top-level UI.
export class UserInterface {
    private readonly settings: Settings;
    private autoSaveInFlight = false;

    public constructor(settings: Settings, emulator: Emulator, editor: Editor) {
        this.settings = settings;
        window.addEventListener("blur", () => this.runAutoSave(editor));

        // Pull-down menu.
        const menu: Menu = [
            makeSiteMenu(),
            {
                text: "File",
                menu: [
                    {
                        text: "New",
                        // Can't override Cmd-N in browsers.
                        // hotkey: "Cmd-N",
                        action: async () => {
                            await this.newFile(editor);
                        },
                    },
                    {
                        id: "template-list",
                        text: "New From Template",
                        menu: [],
                    },
                    {
                        text: "Open...",
                        hotkey: "Cmd-O",
                        action: async () => {
                            await this.openFile(editor);
                        },
                    },
                    {
                        text: "Save",
                        hotkey: "Cmd-S",
                        action: async () => {
                            await this.saveFile(editor, false);
                        },
                    },
                    {
                        text: "Save As...",
                        action: async () => {
                            await this.saveFile(editor, true);
                        },
                    },
                    {
                        separator: true,
                    },
                    {
                        text: "Auto-Save",
                        checked: settings.autoSave,
                        action: (menuCommand: MenuCommand) => {
                            const enabled = !(menuCommand.checked ?? false);
                            editor.setAutoSave(enabled);
                            menuCommand.setChecked?.(enabled);
                        },
                    },
                    {
                        separator: true,
                    },
                    {
                        text: "Export",
                        menu: [
                            {
                                text: "Diskette Program (.cmd)",
                                action: async () => {
                                    if (!await this.checkCanExport(editor)) {
                                        return;
                                    }
                                    const binary = editor.makeCmdFile();
                                    if (binary !== undefined) {
                                        this.exportFile(binary, editor.getName(), "cmd");
                                    }
                                },
                            },
                            {
                                text: "Cassette Program (.cas)",
                                action: async () => {
                                    if (!await this.checkCanExport(editor)) {
                                        return;
                                    }
                                    let binary = editor.makeSystemFile();
                                    if (binary !== undefined) {
                                        // Convert to CAS.
                                        binary = binaryAsCasFile(binary, CassetteSpeed.LOW);
                                        this.exportFile(binary, editor.getName(), "cas");
                                    }
                                },
                            },
                            {
                                text: "Raw Binary (.bin)",
                                action: async () => {
                                    if (!await this.checkCanExport(editor)) {
                                        return;
                                    }
                                    const binary = editor.makeRawBinaryFile();
                                    this.exportFile(binary, editor.getName(), "bin");
                                },
                            },
                            {
                                text: "Intel HEX (.hex)",
                                action: async () => {
                                    if (!await this.checkCanExport(editor)) {
                                        return;
                                    }
                                    const binary = editor.makeIntelHexFile();
                                    this.exportFile(binary, editor.getName(), "hex");
                                },
                            },
                            {
                                text: "Cassette Audio (.wav, low speed)",
                                action: async () => {
                                    await this.exportWav(editor, CassetteSpeed.LOW);
                                },
                            },
                            {
                                text: "Cassette Audio (.wav, high speed)",
                                action: async () => {
                                    await this.exportWav(editor, CassetteSpeed.HIGH);
                                },
                            },
                        ],
                    },
                    {
                        text: "Play Cassette Audio",
                        menu: [
                            {
                                text: "Low Speed",
                                action: async () => {
                                    await this.playWav(editor, CassetteSpeed.LOW);
                                },
                            },
                            {
                                text: "High Speed",
                                action: async () => {
                                    await this.playWav(editor, CassetteSpeed.HIGH);
                                },
                            },
                        ],
                    },
                ],
            },
            {
                text: "Edit",
                menu: [
                    {
                        text: "Undo",
                        hotkey: "Cmd-Z",
                        action: () => editor.undo(),
                    },
                    {
                        text: "Redo",
                        hotkey: "Cmd-Y",
                        macHotkey: "Shift-Cmd-Z",
                        action: () => editor.redo(),
                    },
                    {
                        separator: true,
                    },
                    {
                        text: "Find...",
                        hotkey: "Cmd-F",
                        action: () => editor.openSearchPanel(),
                    },
                    {
                        text: "Find Next",
                        hotkey: "F3",
                        macHotkey: "Cmd-G",
                        action: () => editor.findNext(),
                    },
                    {
                        text: "Find Previous",
                        hotkey: "Shift-F3",
                        macHotkey: "Shift-Cmd-G",
                        action: () => editor.findPrevious(),
                    },
                    {
                        text: "Select Next Occurrence",
                        hotkey: "Cmd-D",
                        action: () => editor.selectNextOccurrence(),
                    },
                    {
                        separator: true,
                    },
                    {
                        text: "Select All",
                        hotkey: "Cmd-A",
                        action: () => editor.selectAll(),
                    },
                ],
            },
            {
                text: "View",
                menu: [
                    // Disable presentation mode, it's really only for demos.
                    /*
                    {
                        text: "Presentation Mode",
                        action: (menuCommand: MenuCommand) => {
                            // Toggle current mode.
                            const presentationMode = !(menuCommand.checked ?? false);
                            editor.setPresentationMode(presentationMode);
                            document.body.classList.toggle("presentation-mode", presentationMode);
                            document.body.classList.toggle("work-mode", !presentationMode);
                            menuCommand.setChecked?.(presentationMode);
                        },
                    },
                    {
                        separator: true,
                    },*/
                    {
                        text: "Show Line Numbers",
                        checked: settings.showLineNumbers,
                        action: (menuCommand: MenuCommand) => {
                            const show = !(menuCommand.checked ?? false);
                            editor.setShowLineNumbers(show);
                            menuCommand.setChecked?.(show);
                        },
                    },
                    {
                        text: "Show Addresses",
                        checked: settings.showAddresses,
                        action: (menuCommand: MenuCommand) => {
                            const show = !(menuCommand.checked ?? false);
                            editor.setShowAddresses(show);
                            menuCommand.setChecked?.(show);
                        },
                    },
                    {
                        text: "Show Bytecode",
                        checked: settings.showBytecode,
                        action: (menuCommand: MenuCommand) => {
                            const show = !(menuCommand.checked ?? false);
                            editor.setShowBytecode(show);
                            menuCommand.setChecked?.(show);
                        },
                    },
                    {
                        text: "Show Timing",
                        checked: settings.showTiming,
                        action: (menuCommand: MenuCommand) => {
                            const show = !(menuCommand.checked ?? false);
                            editor.setShowTiming(show);
                            menuCommand.setChecked?.(show);
                        },
                    },
                    {
                        separator: true,
                    },
                    {
                        text: "Show Statistics",
                        checked: settings.showStatistics,
                        action: (menuCommand: MenuCommand) => {
                            const show = !(menuCommand.checked ?? false);
                            editor.setShowStatistics(show);
                            menuCommand.setChecked?.(show);
                        },
                    },
                    {
                        separator: true,
                    },
                    {
                        id: "screen-size",
                        text: "Screen Size",
                        menu: [],
                    },
                ],
            },
            {
                text: "Navigate",
                menu: [
                    {
                        text: "Back",
                        action: () => editor.back(),
                        hotkey: "Cmd-[",
                    },
                    {
                        text: "Forward",
                        action: () => editor.forward(),
                        hotkey: "Cmd-]",
                    },
                    {
                        separator: true,
                    },
                    {
                        text: "Declaration or Usage",
                        action: () => editor.jumpToDefinition(false, true),
                        hotkey: "Cmd-B",
                    },
                    {
                        text: "Next Declaration or Usage",
                        action: () => editor.jumpToDefinition(true, true),
                        hotkey: "Shift-Cmd-B",
                    },
                    {
                        separator: true,
                    },
                    {
                        text: "Next Error",
                        action: () => editor.nextError(),
                        hotkey: "F2",
                    },
                    {
                        text: "Previous Error",
                        action: () => editor.prevError(),
                        hotkey: "Shift-F2",
                    },
                ],
            },
            {
                text: "Code",
                menu: [
                    {
                        text: "Toggle Comment",
                        hotkey: "Cmd-/",
                        action: () => editor.toggleCommentAndMoveDown(),
                    },
                    {
                        text: "Move Line Up",
                        hotkey: "Alt-ArrowUp",
                        action: () => editor.moveLineUp(),
                    },
                    {
                        text: "Move Line Down",
                        hotkey: "Alt-ArrowDown",
                        action: () => editor.moveLineDown(),
                    },
                    {
                        separator: true,
                    },
                    {
                        text: "Folding",
                        menu: [
                            {
                                text: "Expand All",
                                action: () => editor.unfoldAll(),
                            },
                            {
                                text: "Collapse All",
                                action: () => editor.foldAll(),
                            },
                            {
                                separator: true,
                            },
                            {
                                text: "Toggle Folding",
                                action: () => editor.toggleFolding(),
                            },
                            {
                                separator: true,
                            },
                            {
                                text: "Folding Help",
                                action: makeLink("https://lkesteloot.github.io/trs80/ide/#folding"),
                            },
                        ],
                    },
                    {
                        separator: true,
                    },
                    {
                        text: "Auto-complete on Tab",
                        checked: settings.autocompleteOnTab,
                        action: (menuCommand: MenuCommand) => {
                            const enabled = !(menuCommand.checked ?? false);
                            editor.setAutocompleteOnTab(enabled);
                            menuCommand.setChecked?.(enabled);
                        },
                    },
                ],
            },
            {
                text: "Run",
                menu: [
                    {
                        text: "Run",
                        action: () => {
                            const assemblyResults = editor.getAssemblyResults();
                            emulator.runProgram(assemblyResults);
                        },
                        hotkey: "Cmd-R",
                    },
                    {
                        text: "Auto-run",
                        checked: editor.autoRun,
                        action: (menuCommand: MenuCommand) => {
                            const autoRun = !menuCommand.checked;
                            menuCommand.setChecked?.(autoRun);
                            editor.autoRun = autoRun;
                        },
                    },
                    {
                        text: "Stop",
                        action: () => {
                            emulator.trs80.setRunningState(RunningState.STOPPED);
                        },
                    },
                ],
            },
            {
                text: "Debug",
                menu: [
                    {
                        text: "Toggle Breakpoint",
                        hotkey: "F9",
                        action: () => editor.toggleBreakpointAtCurrentLine(),
                    },
                    {
                        text: "Clear All Breakpoints",
                        action: () => editor.clearAllBreakpoints(),
                    },
                    {
                        separator: true,
                    },
                    {
                        text: "Break",
                        action: () => emulator.breakProgram(),
                    },
                    {
                        text: "Step Into",
                        hotkey: "F11",
                        macHotkey: "Cmd-Shift-S",
                        action: () => emulator.step(),
                    },
                    {
                        text: "Step Over",
                        hotkey: "F10",
                        macHotkey: "Cmd-Shift-O",
                        action: () => emulator.stepOver(),
                    },
                    {
                        text: "Continue",
                        hotkey: "F5",
                        macHotkey: "Cmd-Shift-C",
                        action: () => emulator.continue(),
                    },
                    {
                        text: "Run to Line",
                        hotkey: "Meta-Shift-L",
                        action: () => {
                            const address = editor.getCurrentLineAddress();
                            if (address !== undefined) {
                                emulator.trs80.setOneShotBreakpoint(address);
                                emulator.continue();
                            }
                        },
                    },
                    {
                        separator: true,
                    },
                    {
                        text: "Inspectors",
                        menu: [
                            {
                                text: "Z80 CPU",
                                checked: settings.z80Inspector,
                                action: (menuCommand: MenuCommand) => {
                                    const enabled = !menuCommand.checked;
                                    menuCommand.setChecked?.(enabled);
                                    emulator.showZ80Inspector(enabled);
                                },
                            },
                            {
                                text: "Memory",
                                isChecked: () => emulator.isMemoryInspectorShowing(),
                                action: () => emulator.showMemoryInspector(!emulator.isMemoryInspectorShowing()),
                            },
                            {
                                text: "Stack",
                                checked: settings.stackInspector,
                                action: (menuCommand: MenuCommand) => {
                                    const enabled = !menuCommand.checked;
                                    menuCommand.setChecked?.(enabled);
                                    emulator.showStackInspector(enabled);
                                },
                            },
                            {
                                text: "Floppy Disk Controller",
                                checked: settings.fdcInspector,
                                action: (menuCommand: MenuCommand) => {
                                    const enabled = !menuCommand.checked;
                                    menuCommand.setChecked?.(enabled);
                                    emulator.showFdcInspector(enabled);
                                },
                            },
                        ],
                    },
                    {
                        id: "cpu-speed",
                        text: "CPU Speed",
                        menu: [],
                    },
                ],
            },
            {
                text: "Mount",
                menu: [
                    {
                        text: "Insert Floppy...",
                        action: async () => {
                            await this.mountFloppy(emulator);
                        },
                    },
                    {
                        text: "Eject Floppy",
                        action: () => {
                            emulator.trs80.loadFloppyDisk(undefined, 0);
                        },
                    },
                ],
            },
            {
                text: "Help",
                menu: [
                    {
                        text: "About TRS-80 IDE",
                        action: () => {
                            showAboutDialogBox();
                        },
                    },
                    {
                        separator: true,
                    },
                    {
                        text: "IDE Documentation",
                        action: makeLink("https://lkesteloot.github.io/trs80/ide/"),
                    },
                    {
                        text: "Assembler Documentation",
                        action: makeLink("https://lkesteloot.github.io/trs80/assembler/"),
                    },
                    {
                        text: "Emulator Documentation",
                        action: makeLink("https://lkesteloot.github.io/trs80/emulator/"),
                    },
                    {
                        separator: true,
                    },
                    {
                        text: "Z80 Instruction Summary",
                        action: makeLink("https://clrhome.org/table/"),
                    },
                    {
                        text: "Z80 16-bit Shifts",
                        action: makeLink("https://www.chilliant.com/z80shift.html"),
                    },
                    {
                        text: "Z80 Flags and Shifts",
                        action: makeLink("https://lkesteloot.github.io/trs80/z80/"),
                    },
                    {
                        separator: true,
                    },
                    {
                        text: "GitHub",
                        action: makeLink("https://github.com/lkesteloot/trs80/tree/master/packages/trs80-ide"),
                    },
                    {
                        text: "Report Bug",
                        action: makeLink("https://github.com/lkesteloot/trs80/issues"),
                    },
                    {
                        text: "Feedback",
                        action: makeLink("mailto:lk@teamten.com"),
                    },
                ],
            },
        ];

        const body = document.body;
        body.classList.add("dark-mode", "work-mode");

        const content = document.createElement("div");
        content.classList.add("content");
        body.append(content);

        const leftPane = document.createElement("div");
        leftPane.classList.add("left-pane");
        const newFromExamplesMenu = getMenuEntryById(menu, "template-list");
        if (isMenuParent(newFromExamplesMenu)) {
            const debugging = window.location.hostname === "localhost";
            for (const template of TEMPLATES) {
                if (!template.debugOnly || debugging) {
                    newFromExamplesMenu.menu.push({
                        text: template.label,
                        action: async () => {
                            const proceed = await this.promptIfFileModified(editor);
                            if (proceed) {
                                editor.setCode(template.code, template.filename);
                            }
                        },
                    });
                }
            }
        }
        const cpuSpeedMenu = getMenuEntryById(menu, "cpu-speed");
        if (isMenuParent(cpuSpeedMenu)) {
            const menu = cpuSpeedMenu.menu;
            const SPEEDS = [1, 10, 100, 1000];
            let currentSpeed = 100;
            const updateChecked = () => {
                for (let i = 0; i < menu.length; i++) {
                    const menuEntry = menu[i];
                    if (isMenuCommand(menuEntry)) {
                        menuEntry.setChecked?.(SPEEDS[i] === currentSpeed);
                    }
                }
            };
            for (const speed of SPEEDS) {
                menu.push({
                    text: speed + "%",
                    action: () => {
                        currentSpeed = speed;
                        emulator.trs80.setSpeedMultiplier(speed/100);
                        updateChecked();
                    },
                    checked: speed === currentSpeed,
                });
            }
        }
        const screenSizeMenu = getMenuEntryById(menu, "screen-size");
        if (isMenuParent(screenSizeMenu)) {
            const menu = screenSizeMenu.menu;
            let currentSize = settings.screenSize;
            const updateChecked = () => {
                for (let i = 0; i < menu.length; i++) {
                    const menuEntry = menu[i];
                    if (isMenuCommand(menuEntry)) {
                        menuEntry.setChecked?.(SCREEN_SIZES[i].label === currentSize);
                    }
                }
            };
            for (const size of SCREEN_SIZES) {
                menu.push({
                    text: size.text,
                    action: () => {
                        currentSize = size.label;
                        emulator.setScreenSize(size);
                        updateChecked();
                    },
                    checked: size.label === currentSize,
                });
            }
        }
        const menubar = createMenubar(menu);
        const toolbar = document.createElement("div");
        toolbar.classList.add("toolbar");
        // Toolbar is currently empty.
        const editorContainer = document.createElement("div");
        editorContainer.classList.add("editor-container");
        const editorDiv = document.createElement("div");
        editorDiv.classList.add("editor");
        editorDiv.append(editor.getNode(), editor.pillNotice);
        editorContainer.append(editorDiv);
        leftPane.append(menubar, /*toolbar,*/ editorContainer);

        const rightPane = document.createElement("div");
        rightPane.classList.add("right-pane");
        const z80Inspector = emulator.createZ80Inspector();
        const memoryInspector = emulator.createMemoryInspector();
        const stackInspector = emulator.createStackInspector();
        const fdcInspector = emulator.createFdcInspector();
        rightPane.append(emulator.getNode(), z80Inspector, memoryInspector, stackInspector, fdcInspector);

        content.append(leftPane, rightPane);
    }

    /**
     * If the user has modified the file, prompt to save it. Returns
     * true if the file was not modified, if the file was saved, or if
     * the user decided to abandon the changes. Returns false if the user
     * canceled the operation (the file was saved but they don't want
     * to proceed with the new operation).
     */
    private async promptIfFileModified(editor: Editor): Promise<boolean> {
        if (editor.fileHasBeenModified()) {
            return new Promise(resolve => {
                // Ask user if they want to save the file.
                const dialog = document.createElement("dialog");
                dialog.classList.add("modal-dialog");
                const promptNode = document.createElement("div");
                promptNode.classList.add("dialog-prompt");
                promptNode.textContent = "The file has been modified. Would you like to save it?";

                const buttonRow = document.createElement("form");
                buttonRow.classList.add("dialog-button-row");
                buttonRow.method = "dialog";

                const dontSaveButton = document.createElement("button");
                dontSaveButton.classList.add("dialog-dont-save-button");
                dontSaveButton.textContent = "Don’t Save";
                dontSaveButton.value = "dont-save";

                const spacer = document.createElement("div");
                spacer.classList.add("dialog-spacer");

                const saveButton = document.createElement("button");
                saveButton.classList.add("dialog-save-button");
                saveButton.textContent = "Save";
                saveButton.value = "save";

                const cancelButton = document.createElement("button");
                cancelButton.classList.add("dialog-cancel-button");
                cancelButton.textContent = "Cancel";
                cancelButton.value = "cancel";

                buttonRow.append(dontSaveButton, spacer, saveButton, cancelButton);
                dialog.append(promptNode, buttonRow);
                document.body.append(dialog);
                dialog.showModal();
                saveButton.focus();

                dialog.addEventListener("close", () => {
                    dialog.remove();

                    const action = dialog.returnValue;
                    if (action === "save") {
                        // Save.
                        this.saveFile(editor, false)
                            .then(saved => {
                                // Continue if we saved.
                                resolve(saved);
                            });
                    } else if (action === "dont-save") {
                        // Don't save.
                        resolve(true);
                    } else {
                        // Cancel or ESC was pressed.
                        resolve(false);
                    }
                });
            });
        } else {
            return true;
        }
    }

    /**
     * Create a new source file.
     */
    private async newFile(editor: Editor) {
        const proceed = await this.promptIfFileModified(editor);
        if (proceed) {
            editor.setCode("");
        }
    }

    /**
     * Prompt the user to open a new asm file.
     */
    private async openFile(editor: Editor) {
        const proceed = await this.promptIfFileModified(editor);
        if (proceed) {
            let blob;

            try {
                blob = await fileOpen({
                    description: "Assembly Language files",
                    extensions: ASSEMBLY_LANGUAGE_EXTENSIONS,
                    id: ASSEMBLY_LANGUAGE_FILES_DIR_ID,
                });
            } catch (e: any) {
                // Pressed Cancel.
                return;
            }

            const text = await blob.text();
            const name = stripExtension(blob.name);
            editor.setCode(text, name, blob.handle);
        }
    }

    /**
     * Prompt the user to save the current asm file.
     *
     * @param editor editor that has the file to save.
     * @param saveAs whether to always show the filename prompt.
     *
     * @return whether the file was saved.
     */
    private async saveFile(editor: Editor, saveAs: boolean): Promise<boolean> {
        const name = editor.getName();
        const fileName = name + ".asm";
        const text = editor.getCode();
        const blob = new Blob([text], {
            type: "text/plain",
        });
        const handle = saveAs ? null : editor.getFileHandle();
        let newHandle;

        try {
            newHandle = await fileSave(blob, {
                id: ASSEMBLY_LANGUAGE_FILES_DIR_ID,
                fileName: fileName,
                extensions: ASSEMBLY_LANGUAGE_EXTENSIONS,
            }, handle);
        } catch (e: any) {
            // Pressed Cancel.
            return false;
        }

        if (newHandle === null) {
            return false;
        } else {
            editor.setName(stripExtension(newHandle.name));
            editor.setHandle(newHandle);
            editor.fileWasSaved(text);
            return true;
        }
    }

    /**
     * Auto-save to the existing file handle, but only if the user has already
     * granted write permission so we never trigger a permission prompt.
     */
    private async runAutoSave(editor: Editor): Promise<void> {
        // Drop overlapping invocations: another runAutoSave is already
        // looping below and will pick up any new edits before it exits.
        if (this.autoSaveInFlight) {
            return;
        }
        // Reserve the slot before any await, so a blur that fires during
        // the queryPermission round-trip can't slip past the guard above.
        this.autoSaveInFlight = true;
        try {
            while (true) {
                // Re-check on every iteration so a mid-save toggle-off,
                // permission revocation, or settings change is honored.
                if (!this.settings.autoSave) break;
                const handle = editor.getFileHandle();
                // No handle means the user hasn't done a manual Save yet
                // this session; auto-save can't pick a destination silently.
                if (handle === undefined || typeof handle.queryPermission !== "function") break;
                // queryPermission only inspects state — it never prompts.
                // requestPermission would prompt, which is exactly what we're avoiding.
                if (await handle.queryPermission({mode: "readwrite"}) !== "granted") break;
                // Nothing new to write; we're caught up. Done.
                if (!editor.fileHasBeenModified()) break;
                // Saves the buffer at the moment saveFile() captures it. If
                // the user keeps typing during the await, fileHasBeenModified()
                // will be true again next iteration and we'll save once more.
                await this.saveFile(editor, false);
            }
        } finally {
            this.autoSaveInFlight = false;
        }
    }

    /**
     * Trigger download of a WAV file at the specified speed.
     */
    private async exportWav(editor: Editor, speed: CassetteSpeed): Promise<void> {
        if (!await this.checkCanExport(editor)) {
            return;
        }
        let binary = editor.makeSystemFile();
        if (binary !== undefined) {
            // Convert to CAS.
            binary = binaryAsCasFile(binary, speed);

            // Convert to WAV.
            const audio = casAsAudio(binary, speed, DEFAULT_SAMPLE_RATE);
            binary = writeWavFile(audio, DEFAULT_SAMPLE_RATE);

            this.exportFile(binary, editor.getName(), "wav");
        }
    }

    /**
     * Whether the editor's program can be made into a file. If it can't, because it has errors or
     * no bytes, tells the user why and returns false.
     */
    private async checkCanExport(editor: Editor): Promise<boolean> {
        const results = editor.getAssemblyResults();
        const errorCount = results.errorLines.length;
        let message: string | undefined;
        if (errorCount > 0) {
            message = "Can't export: the program has " + errorCount + (errorCount === 1 ? " error." : " errors.");
        } else if (!results.asm.assembledLines.some(line => line.binary.length > 0)) {
            message = "Can't export: the program has no code.";
        }
        if (message !== undefined) {
            await this.showDialogBox(message);
            return false;
        }
        return true;
    }

    /**
     * Convert an array of bytes to a blob with the right type for the extension.
     *
     * @param contents the data to encode.
     * @param extension the file extension, not including the period.
     */
    private arrayToBlob(contents: Uint8Array, extension: string): Blob {
        let type: string;
        switch (extension.toLowerCase()) {
            case "wav":
                type = "audio/wav";
                break;

            case "hex":
                type = "text/plain";
                break;

            default:
                type = "application/octet-stream";
                break;
        }

        // Have to create a new Uint8Array because "contents" might have the wrong underlying buffer type.
        return new Blob([new Uint8Array(contents)], {type});
    }

    /**
     * Trigger a download for the file.
     *
     * @param contents the contents of the file to download.
     * @param name name of the program (no extension).
     * @param extension the file extension, not including the period.
     */
    private exportFile(contents: Uint8Array, name: string, extension: string) {
        downloadBlob(this.arrayToBlob(contents, extension), name + "." + extension.toLowerCase());
    }

    /**
     * Show dialog box for playing the WAV file at the specified speed.
     */
    private async playWav(editor: Editor, speed: CassetteSpeed): Promise<void> {
        if (!await this.checkCanExport(editor)) {
            return;
        }
        let binary = editor.makeSystemFile();
        if (binary === undefined) {
            return;
        }

        // Convert to CAS.
        binary = binaryAsCasFile(binary, speed);

        // Convert to WAV.
        const audio = casAsAudio(binary, speed, DEFAULT_SAMPLE_RATE);
        binary = writeWavFile(audio, DEFAULT_SAMPLE_RATE);

        // Dialog box contents.
        const cass = speed.encoding === CassetteEncoding.FM ? "L" : "H";
        const nameLetter = (editor.getName()[0] ?? "A").toUpperCase();
        const src = window.URL.createObjectURL(this.arrayToBlob(binary, "wav"));

        // Get the DOM nodes.
        const dialogBox = document.querySelector(".audio-playback-dialog-box") as HTMLDialogElement;
        const closeButton = document.querySelector(".audio-playback-close") as HTMLElement;
        const audioNode = document.querySelector(".audio-playback-player") as HTMLAudioElement;
        const cassNode = document.querySelector(".audio-playback-cass") as HTMLElement;
        const nameLetterNode = document.querySelector(".audio-playback-name-letter") as HTMLElement;
        if (dialogBox === null || closeButton === null || audioNode === null || cassNode === null || nameLetterNode === null) {
            return;
        }

        // Configure events once.
        if (dialogBox.dataset.configured !== "true") {
            dialogBox.dataset.configured = "true";
            dialogBox.addEventListener("close", () => audioNode.pause());
            closeButton.addEventListener("click", () => dialogBox.close());
        }

        cassNode.textContent = cass;
        nameLetterNode.textContent = nameLetter;
        audioNode.src = src;
        audioNode.volume = 0.5;

        dialogBox.showModal();
    }

    /**
     * Prompt the user to open a floppy, and mount it.
     */
    private async mountFloppy(emulator: Emulator) {
        let blob;

        try {
            blob = await fileOpen({
                description: "Floppy disk files",
                extensions: FLOPPY_FILES_EXTENSIONS,
                id: FLOPPY_FILES_DIR_ID,
            });
        } catch (e: any) {
            // Pressed Cancel.
            return;
        }

        const text = new Uint8Array(await blob.arrayBuffer());
        const floppy = decodeTrs80File(text, { filename: blob.name });
        if (isFloppy(floppy)) {
            emulator.trs80.loadFloppyDisk(floppy, 0);
        } else {
            await this.showDialogBox("Uploaded file is not a floppy.");
        }
    }

    /**
     * Show generic dialog box with a message and OK button.
     */
    private async showDialogBox(message: string): Promise<void> {
        return new Promise(resolve => {
            // Ask user if they want to save the file.
            const dialog = document.createElement("dialog");
            dialog.classList.add("modal-dialog");
            const promptNode = document.createElement("div");
            promptNode.classList.add("dialog-prompt");
            promptNode.textContent = message;

            const buttonRow = document.createElement("form");
            buttonRow.classList.add("dialog-button-row");
            buttonRow.method = "dialog";

            const spacer = document.createElement("div");
            spacer.classList.add("dialog-spacer");

            const okButton = document.createElement("button");
            okButton.classList.add("dialog-ok-button");
            okButton.textContent = "OK";
            okButton.value = "ok";

            buttonRow.append(spacer, okButton);
            dialog.append(promptNode, buttonRow);
            document.body.append(dialog);
            dialog.showModal();
            okButton.focus();

            dialog.addEventListener("close", () => {
                dialog.remove();
                resolve();
            });
        });
    }
}
