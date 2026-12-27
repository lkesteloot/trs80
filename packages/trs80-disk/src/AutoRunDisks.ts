import {BasicDialect, type BasicProgram, type CmdProgram, type FloppyDisk, TrsdosFormatDos} from "trs80-base";
import {createFloppy, type CreateFloppyRequest} from "./DiskCreate.js";
import {changeDiskInfo, addFiles, planAdd, type AddOptions} from "./DiskFileOperations.js";
import {diskFormatBasic} from "./DiskImport.js";
import {DiskSession} from "./DiskSession.js";
import type {DiskTemplateSource} from "./DiskTemplates.js";

/**
 * The two disks that run a program under a DOS: boot the first in drive 0, with the second in drive 1.
 */
export interface AutoRunDisks {
    /** The DOS's system disk, for drive 0, whose AUTO command runs the program. */
    systemDisk: FloppyDisk;
    /** A data disk with the program on it, for drive 1. */
    programDisk: FloppyDisk;
    /** The DOS's name, "LS-DOS" or "LDOS", for the user. */
    dosName: string;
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
 * Make an empty session and create a floppy in it.
 *
 * @param templates where the system disk template comes from.
 * @param dos the DOS to format it for.
 * @param model the model to format it for.
 * @param system whether to copy the system disk (true) or make a blank data disk (false).
 * @throws DiskError if the system disk template isn't in the source.
 */
function makeFloppySession(templates: DiskTemplateSource, dos: TrsdosFormatDos, model: 1 | 3 | 4,
                           system: boolean): DiskSession {

    const session = DiskSession.fromBinary(system ? "system.dmk" : "program.dmk", undefined, {templates});
    const request: CreateFloppyRequest = {
        format: {
            dos,
            cylinders: undefined,
            sides: undefined,
            density: undefined,
            model,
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
 * What {@link makeDisks} puts on the disks.
 */
interface AutoRunSetup {
    /** The DOS to boot. */
    dos: TrsdosFormatDos;
    /** The DOS's name, for the user. */
    dosName: string;
    /** The model that the DOS's disk is for. */
    model: 1 | 3 | 4;
    /** The program's name on its disk, such as "ZORK/CMD". */
    programName: string;
    /** The program's bytes. */
    bytes: Uint8Array;
    /** Which BASIC the program is tokenized for, if it's a BASIC one. */
    basic: BasicDialect;
    /** The command that runs the program. */
    autoCommand: string;
}

/**
 * Make a copy of a DOS's system disk whose AUTO command (which the DOS runs at the end of the boot, as if typed)
 * runs a program, and a blank data disk with the program on it for drive 1, since a system disk has almost no room.
 *
 * @throws DiskError if the source doesn't have the system disk, or a disk can't be written.
 */
function makeDisks(templates: DiskTemplateSource, setup: AutoRunSetup): AutoRunDisks {
    const {dos, dosName, model, programName, bytes, basic, autoCommand} = setup;

    const systemSession = makeFloppySession(templates, dos, model, true);
    changeDiskInfo(systemSession, {autoCommand});

    const programSession = makeFloppySession(templates, dos, model, false);
    const options: AddOptions = {
        ascii: false, binary: true, text: false, basic, system: false, invisible: false, overwrite: false,
        as: programName,
    };
    const plan = planAdd(programSession,
        [{label: programName, name: programName.toLowerCase().replace("/", "."), bytes}], options);
    addFiles(programSession, plan, options);

    return {
        systemDisk: systemSession.floppy,
        programDisk: programSession.floppy,
        dosName,
        autoCommand,
    };
}

/**
 * Make the disks that run a Model 4 program, CMD or BASIC. TRSDOS 6 programs need the DOS loaded, so we boot
 * LS-DOS 6.3.1, whose AUTO command runs the program, with the DOS's own BASIC/CMD if it's a BASIC one. When a CMD
 * program exits, the DOS is at "LS-DOS Ready".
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
    const programName = autoRunFileName(name) + (isBasic ? "/BAS" : "/CMD");
    return makeDisks(templates, {
        dos: TrsdosFormatDos.LSDOS_6_3,
        dosName: "LS-DOS",
        model: 4,
        programName,
        bytes: program.binary,
        basic: BasicDialect.MODEL_4,
        autoCommand: (isBasic ? "BASIC " : "") + programName + ":1",
    });
}

/**
 * Make the disks that run a Model I or III BASIC program that needs Disk BASIC (see usesDiskBasic()), by booting
 * LDOS 5.3.1, whose AUTO command starts its BASIC with the program.
 *
 * @param templates where the LDOS system disk template comes from.
 * @param program the program to run, tokenized for the Model III.
 * @param name the host file's name, such as "hello.bas", as for {@link makeAutoRunDisks}.
 * @param model the machine that will boot it. A Model 4 boots the Model III's disk, as a Model III.
 * @throws DiskError if the source has no LDOS 5.3.1 system disk for the model, or a disk can't be written.
 */
export function makeDiskBasicAutoRunDisks(templates: DiskTemplateSource, program: BasicProgram,
                                          name: string | undefined, model: 1 | 3 | 4): AutoRunDisks {

    const programName = autoRunFileName(name) + "/BAS";
    return makeDisks(templates, {
        dos: TrsdosFormatDos.LDOS_5_3,
        dosName: "LDOS",
        model: model === 1 ? 1 : 3,
        programName,
        // With the header that Disk BASIC saves, even if the program came from a cassette.
        bytes: diskFormatBasic(program.binary),
        basic: BasicDialect.MODEL_III,
        autoCommand: "BASIC RUN\"" + programName + ":1\"",
    });
}
