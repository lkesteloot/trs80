import {BasicDialect, type BasicProgram, type CmdProgram, type FloppyDisk, TrsdosFormatDos} from "trs80-base";
import {createFloppy, type CreateFloppyRequest} from "./DiskCreate.js";
import {changeDiskInfo, addFiles, planAdd, type AddOptions} from "./DiskFileOperations.js";
import {DiskSession} from "./DiskSession.js";
import type {DiskTemplateSource} from "./DiskTemplates.js";

/**
 * The two disks that run a TRSDOS 6 program: boot the first in drive 0, with the second in drive 1.
 */
export interface AutoRunDisks {
    /** LS-DOS 6.3.1's system disk, for drive 0, whose AUTO command runs the program. */
    systemDisk: FloppyDisk;
    /** A data disk with the program on it, for drive 1. */
    programDisk: FloppyDisk;
    /** The AUTO command, such as "ZORK/CMD:1" or "BASIC HELLO/BAS:1". */
    autoCommand: string;
}

/**
 * The name that a program gets on its disk, without the "/CMD" or "/BAS": the host name without its extension,
 * uppercased, with only letters and digits, cut to eight characters. A name that comes out empty or
 * doesn't start with a letter becomes "PROGRAM".
 *
 * @param name a host file name such as "zork1.cmd" or "Zork I.CMD", or undefined if it isn't known.
 */
export function autoRunFileName(name: string | undefined): string {
    if (name === undefined) {
        return "PROGRAM";
    }
    const dot = name.lastIndexOf(".");
    const base = dot > 0 ? name.substring(0, dot) : name;
    const cleaned = base.toUpperCase().replace(/[^A-Z0-9]/g, "").substring(0, 8);
    return /^[A-Z]/.test(cleaned) ? cleaned : "PROGRAM";
}

/**
 * Make an empty session and create a floppy in it for the LS-DOS 6.3 Model 4.
 *
 * @param templates where the system disk template comes from.
 * @param system whether to copy the system disk (true) or make a blank data disk (false).
 * @throws DiskError if the system disk template isn't in the source.
 */
function makeLsdosSession(templates: DiskTemplateSource, system: boolean): DiskSession {
    const session = DiskSession.fromBinary(system ? "system.dmk" : "program.dmk", undefined, {templates});
    const request: CreateFloppyRequest = {
        format: {
            dos: TrsdosFormatDos.LSDOS_6_3,
            cylinders: undefined,
            sides: undefined,
            density: undefined,
            model: 4,
            name: undefined,
            date: undefined,
        },
        system,
        minimal: false,
        force: false,
    };
    createFloppy(session, request);
    return session;
}

/**
 * Make the disks that run a Model 4 program, CMD or BASIC. TRSDOS 6 programs need the DOS loaded, so we boot
 * LS-DOS 6.3.1 from a copy of its system disk whose AUTO command (which the DOS runs at the end of the
 * boot, as if typed) runs the program, with the DOS's own BASIC/CMD if it's a BASIC one. The system disk has almost no room, so the program goes on a
 * second, blank LS-DOS data disk for drive 1. When the program exits, the DOS is at "LS-DOS Ready".
 *
 * @param templates where the LS-DOS system disk template comes from.
 * @param program the program to run. A BASIC one must be tokenized for the Model 4.
 * @param name the host file's name, such as "zork1.cmd", which the program's name on the disk comes from
 * (see {@link autoRunFileName}), or undefined if it isn't known.
 * @throws DiskError if the source has no LS-DOS 6.3.1 system disk, or a disk can't be written.
 */
export function makeAutoRunDisks(templates: DiskTemplateSource, program: CmdProgram | BasicProgram,
                                 name: string | undefined): AutoRunDisks {

    const isBasic = program.className === "BasicProgram";
    const dosName = autoRunFileName(name) + (isBasic ? "/BAS" : "/CMD");
    const autoCommand = (isBasic ? "BASIC " : "") + dosName + ":1";

    const systemSession = makeLsdosSession(templates, true);
    changeDiskInfo(systemSession, {autoCommand});

    const programSession = makeLsdosSession(templates, false);
    const options: AddOptions = {
        ascii: false, binary: true, text: false, basic: BasicDialect.MODEL_4, system: false, invisible: false,
        overwrite: false, as: dosName,
    };
    const plan = planAdd(programSession, [{label: dosName, name: dosName.toLowerCase().replace("/", "."), bytes: program.binary}], options);
    addFiles(programSession, plan, options);

    return {
        systemDisk: systemSession.floppy,
        programDisk: programSession.floppy,
        autoCommand,
    };
}
