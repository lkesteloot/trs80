import {Config, DisplayType, RunningState, Trs80} from "trs80-emulator";
import {
    BasicEditor,
    Bezel,
    CanvasScreen,
    ControlPanel,
    DriveIndicators,
    flashNode,
    FlipCard,
    loadTrs80Config,
    PanelType,
    saveTrs80Config,
    SettingsPanel,
    WebKeyboard,
    WebPrinter,
    WebProgressBar,
    WebSoundPlayer
} from "trs80-emulator-web";
import {initializeApp} from "firebase/app";
import {getAnalytics} from "firebase/analytics";
import {getAuth, GoogleAuthProvider, signInWithPopup} from "firebase/auth";
import {makeGoogleSignInButton, makeIcon, makeIconButton, makeTextButton, reportError} from "./Utils";
import {PanelManager} from "./PanelManager";
import {LibraryPanel} from "./LibraryPanel";
import {Context} from "./Context";
import {runLink} from "./RunLink";
import {Library} from "./Library";
import {File, FileBuilder} from "./File";
import {DialogBox} from "./DialogBox";
import {AuthUser} from "./User";
import {Database} from "./Database";
import {isRegisterSetField, toHexWord} from "z80-base";
import {AudioFileCassettePlayer} from "trs80-cassette-player";
import {BUILD_DATE, BUILD_GIT_HASH} from "./build.js";
import {disasmForTrs80} from "trs80-base";
import {createSiteSwitcher} from "trs80-site";
import {getFirestore} from "firebase/firestore/lite";

const LOCAL_STORAGE_CONFIG_KEY = "my-trs-80-config";

function createNavbar(openLibrary: () => void, signIn: () => void, signOut: () => void): HTMLElement {
    const body = document.querySelector("body") as HTMLElement;

    const navbar = document.createElement("div");
    navbar.classList.add("navbar");

    navbar.append(createSiteSwitcher("library"));

    // The shortcut is Alt-L, which a Mac's keyboard calls Option-L.
    const isMac = navigator.platform.startsWith("Mac");
    const libraryButton = makeIconButton(makeIcon("folder_open"),
        "Open library (" + (isMac ? "Option-L" : "Alt-L") + ")", openLibrary);
    libraryButton.classList.add("library-button");
    navbar.append(libraryButton);

    const themeButton = makeIconButton(makeIcon("brightness_medium"), "Toggle theme", () => {
        body.classList.toggle("light-mode");
        body.classList.toggle("dark-mode");
    });
    themeButton.classList.add("theme-button");
    navbar.append(themeButton);

    const signInButton = makeTextButton("Sign In", "person", "sign-in-button", signIn);
    const signOutButton = makeTextButton("Sign Out", "person", "sign-out-button", signOut);
    navbar.append(signInButton, signOutButton);

    return navbar;
}

const FLAG_STRING = "CNP3H5ZS"; // From LSB to MSB.
/**
 * Convert an 8-bit flag byte to a debug string.
 * TODO: Move this to z80-base.
 */
function makeFlagString(f: number): string {
    let flagString = "";

    for (let i = 0; i < 8; i++) {
        flagString += (f & 0x01) !== 0 ? FLAG_STRING[i] : "-";
        f >>= 1;
    }

    return flagString;
}

export function main() {
    console.log("Build hash: " + BUILD_GIT_HASH);
    console.log("Build date: " + new Date(BUILD_DATE*1000));

    const args = Context.parseFragment(window.location.hash);
    const runFileId = args.get("runFile")?.[0];
    const userId = args.get("user")?.[0];
    const runLinkUrl = args.get("url")?.[0];
    const runLinkModel = args.get("model")?.[0];
    const runLinkLevel = args.get("level")?.[0];

    const body = document.querySelector("body") as HTMLElement;
    body.classList.add("signed-out");

    // Configuration for Firebase.
    const firebaseApp = initializeApp({
        apiKey: "AIzaSyAfGZY9BaDUmy4qNtg11JHd_kLd1JmgdBI",
        authDomain: "my-trs-80.firebaseapp.com",
        projectId: "my-trs-80",
        storageBucket: "my-trs-80.appspot.com",
        messagingSenderId: "438103442091",
        appId: "1:438103442091:web:0fe42c43917ba1add52dee"
    });
    const firebaseAnalytics = getAnalytics(firebaseApp);

    const firebaseAuth = getAuth();

    const signInDiv = document.createElement("div");
    const signInInstructions = document.createElement("div");
    signInInstructions.classList.add("sign-in-instructions");
    signInInstructions.innerText = "Sign in to My TRS-80 to have a persistent place to store your files.";
    const signInError = document.createElement("div");
    signInError.classList.add("sign-in-error");
    const googleSignInButton = makeGoogleSignInButton(() => {
        signInError.innerText = "";
        // On success, the user gets passed to onAuthStateChanged() below.
        signInWithPopup(firebaseAuth, new GoogleAuthProvider()).catch(error => {
            // Closing the popup, or clicking again while it's open, isn't worth reporting.
            if (error.code !== "auth/popup-closed-by-user" && error.code !== "auth/cancelled-popup-request") {
                console.error(error);
                signInError.innerText = error.code === "auth/popup-blocked"
                    ? "Your browser blocked the sign-in window."
                    : "Sign-in failed. Please try again.";
            }
        });
    });
    signInDiv.append(signInInstructions, googleSignInButton, signInError);
    let signInDialog: DialogBox | undefined = undefined;

    const db = new Database(getFirestore(firebaseApp));

    firebaseAuth.onAuthStateChanged(firebaseUser => {
        if (firebaseUser !== null) {
            //console.log(firebaseUser);

            const authUser = AuthUser.fromFirebaseUser(firebaseUser);

            // The user may sign out (or in as someone else) while we're loading the account.
            const isStillSignedIn = () => firebaseAuth.currentUser?.uid === firebaseUser.uid;

            db.userFromAuthUser(authUser)
                .then(user => {
                    if (isStillSignedIn()) {
                        context.user = user;
                    }
                })
                .catch(error => {
                    reportError("Couldn't load your account. Try signing in again.", error);
                    if (isStillSignedIn()) {
                        // Mark the user as resolved (as signed out) so that a pending runFile still runs.
                        context.user = undefined;
                    }
                });

            if (signInDialog !== undefined) {
                signInDialog.close();
                signInDialog = undefined;
            }
        } else {
            // No user signed in; clear any error from an earlier attempt.
            signInError.innerText = "";

            context.user = undefined;
        }
    });

    const panelManager = new PanelManager();
    const library = new Library();

    const navbar = createNavbar(
        () => panelManager.open(),
        () => {
            if (signInDialog !== undefined) {
                signInDialog.close();
            }
            signInDialog = new DialogBox("Sign In", signInDiv, "sign-in-dialog-box");
        },
        () => firebaseAuth.signOut());
    const screenDiv = document.createElement("div");
    screenDiv.classList.add("main-computer-screen");

    const config = loadTrs80Config(LOCAL_STORAGE_CONFIG_KEY, Config.makeDefault().edit()
        .withBezel(true)
        .withDisplayType(DisplayType.AUTHENTIC)
        .build());
    const screen = new CanvasScreen(768);
    const keyboard = new WebKeyboard();
    const cassettePlayer = new AudioFileCassettePlayer();
    const soundPlayer = new WebSoundPlayer();
    const progressBar = new WebProgressBar(screen.getNode());
    cassettePlayer.setProgressBar(progressBar);
    const trs80 = new Trs80(config, screen, keyboard, cassettePlayer, soundPlayer);
    keyboard.configureKeyboard();

    // Save the TRS-80 config when it changes.
    trs80.onConfig.subscribe(configChange =>
        saveTrs80Config(configChange.newConfig, LOCAL_STORAGE_CONFIG_KEY));

    const basicEditor = new BasicEditor(trs80, screen);
    const webPrinter = new WebPrinter(trs80, screen);
    trs80.setPrinter(webPrinter);

    const flipCard = new FlipCard(screen);
    flipCard.setFront(screen);
    const bezel = new Bezel(screenDiv, screen, flipCard, trs80);
    screenDiv.append(bezel.node);

    const reboot = () => {
        trs80.reset();
        trs80.setRunningState(RunningState.STARTED);
    };

    const hardwareSettingsPanel = new SettingsPanel(screen.getNode(), trs80, PanelType.HARDWARE);
    const viewPanel = new SettingsPanel(screen.getNode(), trs80, PanelType.VIEW, {bezel: true});
    const controlPanel = new ControlPanel(screen.getNode());
    controlPanel.addResetButton(reboot);
    controlPanel.addTapeRewindButton(() => {
        cassettePlayer.rewind();
    });
    controlPanel.addSettingsButton(hardwareSettingsPanel);
    controlPanel.addSettingsButton(viewPanel);
    controlPanel.addMuteButton(soundPlayer);

    // Disable keyboard when a settings panel is open.
    keyboard.addInterceptKeys(() =>
        !hardwareSettingsPanel.isOpen() &&
        !viewPanel.isOpen() &&
        !webPrinter.isSettingsPanelOpen());

    const driveIndicators = new DriveIndicators(screen.getNode(), trs80.getMaxDrives());
    let activeDrive: number | undefined = undefined;
    const updateDriveIndicators = () => {
        // Prefer the LEDs on the drives in the bezel.
        const shownByBezel = bezel.setActiveDrive(activeDrive);
        driveIndicators.setActiveDrive(shownByBezel ? undefined : activeDrive);
    };
    trs80.onMotorOn.subscribe(drive => {
        activeDrive = drive;
        updateDriveIndicators();
    });
    // The bezel and model can change while a drive is on.
    trs80.onConfig.subscribe(updateDriveIndicators);

    body.append(navbar);
    body.append(screenDiv);

    let createdLibraryPanel = false;
    let oldRunningState = RunningState.STOPPED;
    panelManager.onOpenClose.subscribe(isOpen => {
        if (isOpen && !createdLibraryPanel) {
            panelManager.pushPanel(new LibraryPanel(context));
            createdLibraryPanel = true;
        }

        if (isOpen) {
            oldRunningState = trs80.setRunningState(RunningState.STOPPED);
        } else {
            trs80.setRunningState(oldRunningState);
        }
    });

    reboot();

    const context = new Context(firebaseAnalytics, library, trs80, cassettePlayer, db, panelManager);

    // A Run link (#!url=...) runs a program fetched from elsewhere.
    if (runLinkUrl !== undefined && runFileId === undefined) {
        runLink(context, runLinkUrl, runLinkModel, runLinkLevel);
    }

    const screenshotButton = controlPanel.addScreenshotButton(() => {
        if (context.runningFile !== undefined) {
            let file = context.runningFile;
            const screenshot = screen.getScreenshot();
            flashNode(screen.getNode());
            const screenshots = [...file.screenshots, screenshot]; // Don't modify original array.
            file = file.builder()
                .withScreenshots(screenshots)
                .withModifiedAt(new Date())
                .build();
            context.db.updateFile(context.runningFile, file)
                .then(() => context.library.modifyFile(file))
                .catch(error => {
                    reportError("Couldn't save the screenshot.", error);
                });
        }
    });
    // Start hidden, since the user isn't signed in until later.
    screenshotButton.classList.add("hidden");

    controlPanel.addEditorButton(() => {
        flipCard.setBack(basicEditor);
        basicEditor.startEdit();
    });
    const printerButton = controlPanel.addPrinterButton(() => {
        flipCard.setBack(webPrinter);
        webPrinter.show();
    });
    webPrinter.setActivityCallback(() => controlPanel.flashButton(printerButton));

    let logging = false;
    const logs: string[] = [];
    const MAX_LOGS = 16*1024;
    const disasm = disasmForTrs80();
    const readMemory = (address: number): number => trs80.readMemory(address);
    let stepPc = 0;
    trs80.onPreStep.subscribe(() => {
        stepPc = trs80.z80.regs.pc;
    });
    trs80.onPostStep.subscribe(() => {
        if (logging) {
            const instruction = disasm.disassembleTrace(stepPc, readMemory);
            const values: string[] = [];
            for (const arg of instruction.args) {
                for (const reg of arg.split(/[^a-zA-Z']+/)) {
                    const regExpanded = reg.replace("'", "Prime");
                    if (isRegisterSetField(regExpanded)) {
                        const value = trs80.z80.regs.getValue(regExpanded);
                        values.push(reg + "=" + toHexWord(value));
                    }
                }
            }
            const line = toHexWord(stepPc) + "  " +
                instruction.binText().padEnd(11) + "  " +
                instruction.toText(false).padEnd(20) + "  " +
                makeFlagString(trs80.z80.regs.f) + "  " +
                values.join(", ");
            logs.push(line.trimEnd());
            if (logs.length > MAX_LOGS) {
                logs.splice(0, logs.length - MAX_LOGS);
            }
        }
    });

    /*
    controlPanel.addResetButton(() => {
        if (logging) {
            const dump = logs.join("\n");
            const blob = new Blob([dump], {type: "text/plain"});
            const a = document.createElement("a");
            a.href = window.URL.createObjectURL(blob);
            a.download = "trace.lst";
            a.click();

            logging = false;
        } else {
            logs.splice(0, logs.length);
            logging = true;
        }
    });
    */

    /**
     * Update whether the user can take a screenshot of the running program.
     */
    function updateScreenshotButtonVisibility() {
        const canSaveScreenshot = context.runningFile !== undefined &&
            context.user !== undefined &&
            context.runningFile.uid === context.user.uid;
        screenshotButton.classList.toggle("hidden", !canSaveScreenshot);
    }

    context.onRunningFile.subscribe(() => {
        window.location.hash = context.getFragment();
        updateScreenshotButtonVisibility();
    });

    context.onUser.subscribe(user => {
        body.classList.toggle("signed-in", user !== undefined);
        body.classList.toggle("signed-out", user === undefined);
        updateScreenshotButtonVisibility();

        library.removeAll();
        if (user !== undefined) {
            // Fetch all files. Only admins can see another user's unshared files.
            const libraryUid = userId ?? user.uid;
            const sharedOnly = libraryUid !== user.uid && !user.admin;
            context.db.getAllFiles(libraryUid, sharedOnly)
                .then((querySnapshot) => {
                    // Sort files before adding them to the library so that they show up in the UI in order
                    // and the screenshots get loaded with the visible ones first.
                    const files: File[] = [];
                    for (const doc of querySnapshot.docs) {
                        const file = FileBuilder.fromDoc(doc).build();
                        // Deleted files are private, but the security rules can't filter them
                        // out of the query, so do it here.
                        if (!sharedOnly || !file.isDeleted) {
                            files.push(file);
                        }
                    }
                    files.sort(File.compare);
                    for (const file of files) {
                        library.addFile(file);

                        // Update hash if necessary.
                        if (file.binary.length !== 0 && file.isOldHash()) {
                            // This updates the hash.
                            const newFile = file.builder().withBinary(file.binary).build();
                            console.log("Hash for " + file.name + " has been recomputed");
                            context.db.updateFile(file, newFile)
                                .then(() => {
                                    library.modifyFile(newFile);
                                })
                                .catch(error => {
                                    // Not worth bothering the user; it'll be tried again next time.
                                    console.error("Couldn't update the hash for " + file.name, error);
                                });
                        }
                    }
                    // We should now be in sync with the cloud database.
                    library.setInSync(true);
                })
                .catch(error => {
                    reportError("Couldn't load your files.", error);
                });
        }
    });

    // See if we should run an app right away.
    context.onUserResolved.subscribe(async () => {
        // We're signed in, or not, and can now read the database.
        if (runFileId !== undefined) {
            try {
                context.runProgram(await db.getFile(runFileId));
            } catch (error) {
                reportError("Couldn't load the program to run.", error);
            }
        }
    });
}
