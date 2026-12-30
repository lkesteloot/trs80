import {Analytics, logEvent} from "firebase/analytics";
import {BasicLevel, ModelType, Trs80} from "trs80-emulator";
import {makeAutoRunDisks, makeHardDiskBootFloppyFor} from "trs80-disk";
import {ensureHardDiskTemplate, ensureModel4Template, TEMPLATES} from "./DiskTemplates";
import {PanelManager} from "./PanelManager";
import {Library, LibraryModifyEvent, LibraryRemoveEvent} from "./Library";
import {File} from "./File";
import {Cassette, decodeTrs80File, isHardDisk, isModel4CmdProgram, Trs80File} from "trs80-base";
import {User} from "./User";
import {SimpleEventDispatcher} from "strongly-typed-events";
import {Database} from "./Database";
import {FilePanel} from "./FilePanel";
import { AudioFileCassettePlayer } from "trs80-cassette-player";

// Exclamation marks are not allowed in DOM IDs, so this guarantees that it won't jump anywhere.
const FRAGMENT_PREFIX = "#!";

/**
 * Context of the whole app, with its global variables.
 */
export class Context {
    public readonly analytics: Analytics;
    public readonly library: Library;
    public readonly trs80: Trs80;
    public readonly cassettePlayer: AudioFileCassettePlayer;
    public readonly db: Database;
    public readonly panelManager: PanelManager;

    // The host name of the file being run, which a Model 4 program's name on its disk comes from. Set
    // before each run, since the disk maker only gets the program.
    private runningFilename: string | undefined = undefined;
    private _runningFile: File | undefined = undefined;
    private _user: User | undefined = undefined;
    private userResolved = false;
    public readonly onUser = new SimpleEventDispatcher<User | undefined>();
    public readonly onRunningFile = new SimpleEventDispatcher<File | undefined>();
    // Dispatched when we initially figure out if we're signed in or not.
    public readonly onUserResolved = new SimpleEventDispatcher<void>();

    constructor(analytics: Analytics, library: Library, trs80: Trs80,
                cassettePlayer: AudioFileCassettePlayer,
                db: Database, panelManager: PanelManager) {

        this.analytics = analytics;
        this.library = library;
        this.trs80 = trs80;
        this.cassettePlayer = cassettePlayer;
        this.db = db;
        this.panelManager = panelManager;

        // Model 4 programs run from an LS-DOS disk, which we make.
        this.trs80.setAutoRunDiskMaker(program => makeAutoRunDisks(TEMPLATES, program, this.runningFilename));

        // Hard disks boot from a floppy with their DOS, which we make.
        this.trs80.setHardDiskBootDiskMaker((hardDisk, model) => makeHardDiskBootFloppyFor(TEMPLATES, hardDisk, model));

        // Listen for changes to the file we're running.
        this.library.onEvent.subscribe(event => {
            if (this._runningFile !== undefined) {
                if (event instanceof LibraryModifyEvent && event.oldFile.id === this._runningFile.id) {
                    this.runningFile = event.newFile;
                }
                if (event instanceof LibraryRemoveEvent && event.oldFile.id === this._runningFile.id) {
                    this.runningFile = undefined;
                }
            }
        });
    }

    /**
     * Run a program.
     */
    public runProgram(file: File, trs80File?: Trs80File): void {
        if (trs80File === undefined) {
            trs80File = decodeTrs80File(file.binary, { filename: file.filename });
        }

        if (trs80File.error !== undefined) {
            // TODO
            console.error("Error in TRS-80 file: " + trs80File.error);
        } else {
            this.runningFile = file;

            // See if we're running a different user's program.
            const isGuest = file.uid !== this.user?.uid;

            logEvent(this.analytics, "run_program", {
                "value": file.filename,
                "guest": isGuest,
            });

            this.runTrs80File(trs80File, file.modelType, file.basicLevel, file.filename);
        }
    }

    /**
     * Configure the emulator with the given model and Basic level, then run the file. Cassettes
     * are mounted in the player (skipped to the second file) and their first file is run. Unlike
     * {@link runProgram}, this doesn't set the running file, so it doesn't change the URL fragment.
     *
     * @param trs80File the file to run.
     * @param modelType the model to run it on.
     * @param basicLevel the Basic level to run it with.
     * @param filename the file's host name, if known, which a Model 4 program's name on its disk comes from.
     */
    public runTrs80File(trs80File: Trs80File, modelType: ModelType, basicLevel: BasicLevel,
                        filename?: string | undefined): void {

        // Configure the emulator.
        this.trs80.setConfig(this.trs80.getConfig().edit()
            .withModelType(modelType)
            .withBasicLevel(basicLevel)
            .build());

        this.runLoadedFile(trs80File, filename);
    }

    /**
     * Run the file on the emulator as it's configured now. Cassettes are mounted in the player (skipped to
     * the second file) and their first file is run. A Model 4 program needs the LS-DOS system disk, and a
     * hard disk needs its DOS's, which is fetched first if we don't have it yet.
     *
     * @param trs80File the file to run.
     * @param filename the file's host name, if known, which a Model 4 program's name on its disk comes from.
     */
    public runLoadedFile(trs80File: Trs80File, filename?: string | undefined): void {
        this.runningFilename = filename;

        let toRun = trs80File;
        if (trs80File.className === "Cassette") {
            // Mount the cassette, skip to the second file, if any, in case it's a data
            // file that the first file (program) will need.
            this.cassettePlayer.setCasFile(trs80File, 1);

            // Run the first file.
            toRun = trs80File.files[0].file;
        }

        const needsTemplate = this.trs80.getConfig().modelType === ModelType.MODEL4 &&
            toRun.className === "CmdProgram" && isModel4CmdProgram(toRun);
        if (needsTemplate) {
            ensureModel4Template()
                .then(() => this.trs80.runTrs80File(toRun))
                .catch(error => console.error("Can't run the Model 4 program", error));
        } else if (isHardDisk(toRun)) {
            ensureHardDiskTemplate(toRun)
                .then(() => this.trs80.runTrs80File(toRun))
                .catch(error => console.error("Can't boot the hard disk", error));
        } else {
            this.trs80.runTrs80File(toRun);
        }
    }

    /**
     * Mount a cassette in the player.
     */
    public mountCassette(file: File, cassette: Cassette): void {
        this.runningFile = file;
        this.cassettePlayer.setCasFile(cassette, 0);
    }

    /**
     * Open a file panel on the given file.
     */
    public openFilePanel(file: File): void {
        const filePanel = new FilePanel(this, file);
        this.panelManager.pushPanel(filePanel);
    }

    /**
     * Get the currently-running file, if any.
     */
    get runningFile(): File | undefined {
        return this._runningFile;
    }

    /**
     * Set the currently-running file, if any.
     */
    set runningFile(file: File | undefined) {
        this._runningFile = file;
        this.onRunningFile.dispatch(file);
    }

    /**
     * Set the currently signed-in user.
     */
    set user(user: User | undefined) {
        this._user = user;
        this.onUser.dispatch(user);
        if (!this.userResolved) {
            this.userResolved = true;
            this.onUserResolved.dispatch();
        }
    }

    /**
     * Get the currently signed-in user.
     */
    get user(): User | undefined {
        return this._user;
    }

    /**
     * Return the URL fragment for this context, including the leading hash.
     */
    public getFragment(): string {
        const parts: string[] = [];

        if (this._runningFile !== undefined) {
            parts.push("runFile=" + this._runningFile.id);
        }

        const fragment = parts.join(",");

        return fragment === "" ? "" : FRAGMENT_PREFIX + fragment;
    }

    /**
     * Returns a map of variables in the fragment. Every value array will have at least one element.
     * Values are URL-decoded; a value that can't be decoded is logged and skipped.
     */
    public static parseFragment(fragment: string): Map<string,string[]> {
        const args = new Map<string,string[]>();

        if (fragment.startsWith(FRAGMENT_PREFIX)) {
            fragment = fragment.substring(FRAGMENT_PREFIX.length);

            const parts = fragment.split(",");
            for (const part of parts) {
                const subparts = part.split("=");
                if (subparts.length !== 2) {
                    console.error(`Fragment part "${part}" is malformed.`);
                } else {
                    const key = subparts[0];
                    let value: string;
                    try {
                        value = decodeURIComponent(subparts[1]);
                    } catch (e) {
                        console.error(`Fragment part "${part}" has a malformed value.`);
                        continue;
                    }
                    let values = args.get(key);
                    if (values === undefined) {
                        values = [];
                        args.set(key, values);
                    }
                    values.push(value);
                }
            }
        }

        return args;
    }
}
