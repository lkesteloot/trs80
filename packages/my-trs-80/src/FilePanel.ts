
import {File} from "./File";
import {Context} from "./Context";
import {BasicProgram, Cassette, CmdProgram, Cpm, decodeFloppyFileSystem, decodeTrs80File, FloppyDisk, MicroDos,
    ModelIITrsdos, SystemProgram, Trsdos, TrsdosII, MmsForth, UcsdPascal, XenixTar, XenixFs, Mnfs} from "trs80-base";
import {HexdumpTab} from "./HexdumpTab";
import {FileInfoTab} from "./FileInfoTab";
import {IFilePanel} from "./IFilePanel";
import {TrsdosTab} from "./TrsdosTab";
import {CpmTab} from "./CpmTab";
import {MicroDosTab} from "./MicroDosTab";
import {FloppyFileSystemTab} from "./FloppyFileSystemTab";
import {BasicTab} from "./BasicTab";
import {CmdTab} from "./CmdTab";
import {DisassemblyTab} from "./DisassemblyTab";
import {SystemProgramTab} from "./SystemProgramTab";
import {TabbedPanel} from "./TabbedPanel";
import {DuplicatesTab} from "./DuplicatesTab";
import { MountTab } from "./MountTab";

/**
 * Head of linked list of displayed file panels.
 */
let gFilePanelHead: IFilePanel | undefined = undefined;

/**
 * Panel to explore a file.
 */
export class FilePanel extends TabbedPanel implements IFilePanel {
    public file: File;
    public nextFilePanel: IFilePanel | undefined;

    constructor(context: Context, file: File) {
        super(context, file.name, "file-panel", true);

        this.file = file;
        this.nextFilePanel = gFilePanelHead;
        gFilePanelHead = this;

        let trs80File = decodeTrs80File(file.binary, { filename: file.filename, disassemble: true });

        this.pageTabs.addTab(new FileInfoTab(this, trs80File));
        this.pageTabs.addTab(new HexdumpTab(this.context, trs80File));

        // Refer to the file in the cassette if possible.
        if (trs80File.className === "Cassette" && trs80File.files.length === 1) {
            // Here we could open a tab for each file on the cassette.
            trs80File = trs80File.files[0].file;
        }

        switch (trs80File.className) {
            case "Jv1FloppyDisk":
            case "Jv3FloppyDisk":
            case "DmkFloppyDisk":
            case "HfeFloppyDisk":
            case "HxcMfmFloppyDisk":
            case "ImdFloppyDisk":
                const fileSystem = decodeFloppyFileSystem(trs80File);
                if (fileSystem instanceof Trsdos) {
                    this.pageTabs.addTab(new TrsdosTab(this, trs80File, fileSystem));
                } else if (fileSystem instanceof Cpm) {
                    this.pageTabs.addTab(new CpmTab(this, trs80File, fileSystem));
                } else if (fileSystem instanceof MicroDos) {
                    this.pageTabs.addTab(new MicroDosTab(this, trs80File, fileSystem));
                } else if (fileSystem instanceof ModelIITrsdos) {
                    this.pageTabs.addTab(new FloppyFileSystemTab("Model II TRSDOS", this, trs80File, fileSystem,
                        "trsdos2"));
                } else if (fileSystem instanceof TrsdosII) {
                    this.pageTabs.addTab(new FloppyFileSystemTab("TRSDOS-II", this, trs80File, fileSystem,
                        "trsdos-ii"));
                } else if (fileSystem instanceof UcsdPascal) {
                    this.pageTabs.addTab(new FloppyFileSystemTab("UCSD Pascal", this, trs80File, fileSystem,
                        "ucsd-pascal"));
                } else if (fileSystem instanceof MmsForth) {
                    this.pageTabs.addTab(new FloppyFileSystemTab("MMSFORTH", this, trs80File, fileSystem,
                        "mmsforth"));
                } else if (fileSystem instanceof XenixTar || fileSystem instanceof XenixFs) {
                    this.pageTabs.addTab(new FloppyFileSystemTab("Xenix", this, trs80File, fileSystem, "xenix"));
                } else if (fileSystem instanceof Mnfs) {
                    this.pageTabs.addTab(new FloppyFileSystemTab("MNFS", this, trs80File, fileSystem, "mnfs"));
                }
                this.pageTabs.addTab(new MountTab(this.context, trs80File));
                break;

            case "BasicProgram":
                this.pageTabs.addTab(new BasicTab(trs80File));
                break;

            case "CmdProgram":
                this.pageTabs.addTab(new CmdTab(trs80File));
                this.pageTabs.addTab(new DisassemblyTab(trs80File));
                break;

            case "SystemProgram":
                this.pageTabs.addTab(new SystemProgramTab(trs80File));
                this.pageTabs.addTab(new DisassemblyTab(trs80File));
                break;
        }

        if (context.library.isDuplicate(file)) {
            this.pageTabs.addTab(new DuplicatesTab(this));
        }
    }

    onPanelDestroy(): void {
        gFilePanelHead = this.nextFilePanel;
        super.onPanelDestroy();
    }

    setHeaderText(header: string): void {
        if (header === "") {
            // If we completely blank out the span, the H1 shrinks, so keep it constant height with a space.
            this.headerTextNode.innerHTML = "&nbsp;";
        } else {
            this.headerTextNode.innerText = header;
        }
    }
}
