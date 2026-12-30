/**
 * Hard disk controller for the TRS-80 Model I, III, and 4: a Western Digital WD1010 (or the earlier
 * WD1000 board, which has the same commands) behind Radio Shack's interface, on ports 0xC0 to 0xCF.
 *
 * See "Emulating a hard disk" in trs80-base's FLOPPY_FORMATS.md, and xtrs's trs_hard.c.
 */

import {HardDisk} from "trs80-base";
import {TRS80_EMULATOR_LOGGER} from "z80-logger";
import {hi, lo, toHexByte, word} from "z80-base";

/** Number of hard drives that the controller can select. */
export const HARD_DRIVE_COUNT = 4;

/** The first and last ports of the interface. */
export const HARD_DISK_FIRST_PORT = 0xC0;
export const HARD_DISK_LAST_PORT = 0xCF;

/** The port that starts a command, when written. */
export const HARD_DISK_COMMAND_PORT = 0xCF;

// Radio Shack's own ports. 0xC2 to 0xC7 are unconnected on these models.
const PORT_WRITE_PROTECT = 0xC0;
const PORT_CONTROL = 0xC1;

// The WD1010's registers.
const PORT_DATA = 0xC8;
const PORT_ERROR = 0xC9; // Write precompensation, when written.
const PORT_SECTOR_COUNT = 0xCA;
const PORT_SECTOR_NUMBER = 0xCB;
const PORT_CYLINDER_LOW = 0xCC;
const PORT_CYLINDER_HIGH = 0xCD;
const PORT_SIZE_DRIVE_HEAD = 0xCE;
const PORT_STATUS = HARD_DISK_COMMAND_PORT; // Command, when written.

// Write protect port: bit 7 is drive 0's write protect switch, down to bit 4 for drive 3's.
const WRITE_PROTECT_DRIVE_0 = 0x80;
const WRITE_PROTECT_ANY = 0x02;
const WRITE_PROTECT_INTRQ = 0x01;

// Control port.
const CONTROL_SOFTWARE_RESET = 0x10;

// Status register. We carry out commands immediately, so it's never busy (0x80).
const STATUS_READY = 0x40;
const STATUS_SEEK_COMPLETE = 0x10;
const STATUS_DRQ = 0x08;
const STATUS_ERROR = 0x01;
const STATUS_IDLE = STATUS_READY | STATUS_SEEK_COMPLETE;

// Error register.
const ERROR_ID_NOT_FOUND = 0x10;
const ERROR_ABORTED = 0x04;

// Commands. The low bits are the step rate or options.
const COMMAND_MASK = 0xF0;
const COMMAND_RESTORE = 0x10;
const COMMAND_READ = 0x20;
const COMMAND_WRITE = 0x30;
const COMMAND_SCAN_ID = 0x40;
const COMMAND_FORMAT = 0x50;
const COMMAND_SEEK = 0x70;

// Option of the read and write commands, to transfer as many sectors as the sector count register says.
const MULTIPLE_SECTORS_MASK = 0x04;

// The sector sizes that bits 5 and 6 of the size/drive/head register choose.
const SECTOR_SIZES = [256, 512, 1024, 128] as const;

/**
 * Snapshot of the hard disk controller's state, for save() and restore(). It doesn't include the disks.
 */
export class HardDiskControllerState {
    constructor(
        // Registers.
        public readonly control: number,
        public readonly status: number,
        public readonly error: number,
        public readonly sectorCount: number,
        public readonly sectorNumber: number,
        public readonly cylinder: number,
        public readonly sizeDriveHead: number,
        // Internal state.
        public readonly currentCommand: number,
        public readonly interruptRequest: boolean,
        public readonly buffer: Uint8Array,
        public readonly bufferIndex: number) {
    }
}

/**
 * A hard drive, which may have no disk image.
 */
class HardDrive {
    public hardDisk: HardDisk | undefined = undefined;
    // The write protect switch on the drive's front panel, which is separate from the image's own flag.
    public writeProtectSwitch = false;

    /**
     * Whether writes to the disk do nothing, because of the switch or of the image itself.
     */
    public isWriteProtected(): boolean {
        return this.hardDisk !== undefined && (this.writeProtectSwitch || this.hardDisk.isWriteProtected());
    }
}

/**
 * The hard disk controller. Commands finish as soon as they're written, or, for the ones that take data,
 * as soon as the last byte is. Software can't tell, since all it can do is wait for the busy bit to clear,
 * and it means that there's never anything pending that a snapshot would have to save.
 */
export class HardDiskController {
    private readonly drives: HardDrive[] = [];
    // Whether any drive has had a disk since the reset, so that the DOS may know that we exist.
    private connected = false;

    // Registers.
    private control = 0;
    private status = STATUS_IDLE;
    private error = 0;
    private sectorCount = 0;
    private sectorNumber = 0;
    private cylinder = 0;
    private sizeDriveHead = 0;

    // Internal state.
    private currentCommand = COMMAND_RESTORE;
    private interruptRequest = false;
    // The data being transferred to or from the computer, and how much of it has been.
    private buffer: Uint8Array = new Uint8Array(0);
    private bufferIndex = 0;

    // Warnings already given, so that a program repeating something doesn't flood the log.
    private readonly warnOnceSet = new Set<string>();

    constructor() {
        for (let i = 0; i < HARD_DRIVE_COUNT; i++) {
            this.drives.push(new HardDrive());
        }
    }

    /**
     * Put a hard disk in the specified drive.
     *
     * @param hardDisk the disk, or undefined to disconnect the drive.
     * @param driveNumber the drive number, 0 to 3.
     * @param writeProtected whether the drive's write protect switch is on. The disk can also be
     * write-protected by its image.
     */
    public loadHardDisk(hardDisk: HardDisk | undefined, driveNumber: number, writeProtected: boolean): void {
        const drive = this.drives[driveNumber];
        if (drive === undefined) {
            throw new Error("Invalid hard drive number " + driveNumber);
        }

        drive.hardDisk = hardDisk;
        drive.writeProtectSwitch = writeProtected;
        this.connected ||= hardDisk !== undefined;
    }

    /**
     * Get the hard disk in this (0-based) drive, or undefined if there's none.
     */
    public getHardDisk(driveNumber: number): HardDisk | undefined {
        return this.drives[driveNumber]?.hardDisk;
    }

    /**
     * Whether the computer has a hard disk controller: we say it does when any drive has a disk. Without
     * one, nothing answers the ports, which looks like a controller that's always busy. So if the last disk is
     * removed we stay until the next reset, since a DOS that's using us would wait forever.
     */
    public isConnected(): boolean {
        return this.connected;
    }

    /**
     * Abandon any command in progress and clear the registers, as when the machine is reset. The drives keep
     * their disks.
     */
    public reset(): void {
        this.connected = this.drives.some(drive => drive.hardDisk !== undefined);
        this.clearRegisters();
    }

    /**
     * Abandon any command in progress and clear the registers.
     */
    private clearRegisters(): void {
        this.control = 0;
        this.status = STATUS_IDLE;
        this.error = 0;
        this.sectorCount = 0;
        this.sectorNumber = 0;
        this.cylinder = 0;
        this.sizeDriveHead = 0;
        this.currentCommand = COMMAND_RESTORE;
        this.interruptRequest = false;
        this.setBuffer(new Uint8Array(0));
    }

    /**
     * Save internal state for restoring with {@link #restore}.
     */
    public save(): HardDiskControllerState {
        return new HardDiskControllerState(this.control, this.status, this.error, this.sectorCount,
            this.sectorNumber, this.cylinder, this.sizeDriveHead, this.currentCommand, this.interruptRequest,
            new Uint8Array(this.buffer), this.bufferIndex);
    }

    /**
     * Restore internal state saved with {@link #save}.
     */
    public restore(state: HardDiskControllerState): void {
        this.control = state.control;
        this.status = state.status;
        this.error = state.error;
        this.sectorCount = state.sectorCount;
        this.sectorNumber = state.sectorNumber;
        this.cylinder = state.cylinder;
        this.sizeDriveHead = state.sizeDriveHead;
        this.currentCommand = state.currentCommand;
        this.interruptRequest = state.interruptRequest;
        this.buffer = new Uint8Array(state.buffer);
        this.bufferIndex = state.bufferIndex;
    }

    /**
     * Read from one of the interface's ports.
     *
     * @param port the port, HARD_DISK_FIRST_PORT to HARD_DISK_LAST_PORT.
     */
    public readPort(port: number): number {
        switch (port) {
            case PORT_WRITE_PROTECT:
                return this.readWriteProtect();

            case PORT_CONTROL:
                return this.control;

            case PORT_DATA:
                return this.readData();

            case PORT_ERROR:
                return this.error;

            case PORT_SECTOR_COUNT:
                return this.sectorCount;

            case PORT_SECTOR_NUMBER:
                return this.sectorNumber;

            case PORT_CYLINDER_LOW:
                return lo(this.cylinder);

            case PORT_CYLINDER_HIGH:
                return hi(this.cylinder);

            case PORT_SIZE_DRIVE_HEAD:
                return this.sizeDriveHead;

            case PORT_STATUS:
                // Reading the status acknowledges the interrupt.
                this.interruptRequest = false;
                return this.status;

            default:
                return 0xFF;
        }
    }

    /**
     * Write to one of the interface's ports.
     *
     * @param port the port, HARD_DISK_FIRST_PORT to HARD_DISK_LAST_PORT.
     * @param value the byte to write.
     */
    public writePort(port: number, value: number): void {
        switch (port) {
            case PORT_CONTROL:
                if ((value & CONTROL_SOFTWARE_RESET) !== 0) {
                    this.clearRegisters();
                }
                this.control = value;
                break;

            case PORT_DATA:
                this.writeData(value);
                break;

            case PORT_SECTOR_COUNT:
                this.sectorCount = value;
                break;

            case PORT_SECTOR_NUMBER:
                this.sectorNumber = value;
                break;

            case PORT_CYLINDER_LOW:
                this.cylinder = word(hi(this.cylinder), value);
                break;

            case PORT_CYLINDER_HIGH:
                this.cylinder = word(value, lo(this.cylinder));
                break;

            case PORT_SIZE_DRIVE_HEAD:
                this.sizeDriveHead = value;
                break;

            case PORT_STATUS:
                this.writeCommand(value);
                break;

            default:
                // The write precompensation (0xC9) only matters to a real disk, and nothing else is
                // connected.
                break;
        }
    }

    /**
     * Read the write protect port, which has the drives' write protect switches and the interrupt
     * request. This is how software knows not to write: the controller doesn't report it as an error.
     */
    private readWriteProtect(): number {
        let value = this.interruptRequest ? WRITE_PROTECT_INTRQ : 0;

        for (let i = 0; i < this.drives.length; i++) {
            if (this.drives[i].isWriteProtected()) {
                value |= (WRITE_PROTECT_DRIVE_0 >> i) | WRITE_PROTECT_ANY;
            }
        }

        return value;
    }

    /**
     * Read the next byte of the sector buffer. Once it has all been read, DRQ goes off (which
     * NEWDOS/80 2.5 depends on) and there's nothing more to read.
     */
    private readData(): number {
        const transferring = (this.currentCommand & COMMAND_MASK) === COMMAND_READ &&
            (this.status & STATUS_DRQ) !== 0;
        if (!transferring) {
            return 0xFF;
        }

        const value = this.buffer[this.bufferIndex];
        this.bufferIndex++;
        if (this.bufferIndex >= this.buffer.length) {
            this.status &= ~STATUS_DRQ;
        }
        return value;
    }

    /**
     * Write the next byte of the sector buffer. The last one that the command needs carries it out, and
     * any after that are ignored. (Formatters send a whole 256-byte buffer for the shorter table that the
     * format command needs.)
     */
    private writeData(value: number): void {
        if ((this.status & STATUS_DRQ) === 0) {
            return;
        }

        const command = this.currentCommand & COMMAND_MASK;
        if (command !== COMMAND_WRITE && command !== COMMAND_FORMAT) {
            return;
        }

        this.buffer[this.bufferIndex] = value;
        this.bufferIndex++;
        if (this.bufferIndex >= this.buffer.length) {
            if (command === COMMAND_WRITE) {
                this.finishWrite();
            } else {
                // The buffer is the track's sector numbers and which are bad. The image already has all
                // of its sectors, in order, so there's nothing to do. Their contents stay.
                this.finishCommand();
            }
        }
    }

    /**
     * Start a command, and finish it too unless it has data to transfer.
     */
    private writeCommand(value: number): void {
        if (TRS80_EMULATOR_LOGGER.isTraceEnabled()) {
            TRS80_EMULATOR_LOGGER.trace(`HDC: writeCommand(${toHexByte(value)}) drive ${this.driveNumber()} ` +
                `cylinder ${this.cylinder} head ${this.head()} sector ${this.sectorNumber}`);
        }

        this.currentCommand = value;
        this.error = 0;
        this.interruptRequest = false;
        this.setBuffer(new Uint8Array(0));

        const hardDisk = this.currentHardDisk();
        if (hardDisk === undefined) {
            // The drive isn't ready.
            this.failCommand(ERROR_ABORTED);
            return;
        }

        switch (value & COMMAND_MASK) {
            case COMMAND_RESTORE:
                this.cylinder = 0;
                this.finishCommand();
                break;

            case COMMAND_SEEK:
            case COMMAND_SCAN_ID:
                this.finishCommand();
                break;

            case COMMAND_READ: {
                if (this.isMultipleSectors()) {
                    this.refuseMultipleSectors();
                    break;
                }
                const sector = this.readCurrentSector(hardDisk);
                if (sector !== undefined) {
                    // Copy it, since the disk may give us a view of the image.
                    this.setBuffer(new Uint8Array(sector));
                    this.finishCommand();
                    this.status |= STATUS_DRQ;
                }
                break;
            }

            case COMMAND_WRITE:
                if (this.isMultipleSectors()) {
                    this.refuseMultipleSectors();
                    break;
                }
                // Like a real controller, find the sector only once we have the data.
                this.setBuffer(new Uint8Array(this.sectorSize()));
                this.status = STATUS_IDLE | STATUS_DRQ;
                break;

            case COMMAND_FORMAT:
                // Two bytes for each sector. A count of 0 means 256.
                this.setBuffer(new Uint8Array(2*(this.sectorCount === 0 ? 256 : this.sectorCount)));
                this.status = STATUS_IDLE | STATUS_DRQ;
                break;

            default:
                this.warnOnce("HDC: unknown command 0x" + toHexByte(value));
                this.failCommand(ERROR_ABORTED);
                break;
        }
    }

    /**
     * Whether the current read or write command is for several sectors, which we don't support.
     */
    private isMultipleSectors(): boolean {
        return (this.currentCommand & MULTIPLE_SECTORS_MASK) !== 0;
    }

    /**
     * Fail a command for several sectors.
     */
    private refuseMultipleSectors(): void {
        this.warnOnce("HDC: multiple-sector transfers aren't supported");
        this.failCommand(ERROR_ABORTED);
    }

    /**
     * The sector number that the registers say. Sectors are numbered from 0, but some software numbers
     * them from 1, so the number just past the last one is sector 0.
     */
    private currentSectorNumber(hardDisk: HardDisk): number {
        return this.sectorNumber === hardDisk.getGeometry().sectorsPerTrack ? 0 : this.sectorNumber;
    }

    /**
     * Read the sector that the registers say. If it doesn't exist, the command fails.
     *
     * @return the sector, or undefined if it doesn't exist.
     */
    private readCurrentSector(hardDisk: HardDisk): Uint8Array | undefined {
        const sector = hardDisk.readSector(this.cylinder, this.head(), this.currentSectorNumber(hardDisk));
        if (sector === undefined || sector.length !== this.sectorSize()) {
            this.failCommand(ERROR_ID_NOT_FOUND);
            return undefined;
        }

        return sector;
    }

    /**
     * Write the full sector buffer to the disk, finishing a write command. Writing to a write-protected
     * drive does nothing, and isn't an error, since the switch only cuts off the drive's write signal.
     */
    private finishWrite(): void {
        const drive = this.drives[this.driveNumber()];
        const hardDisk = drive.hardDisk;
        if (hardDisk === undefined) {
            // The disk was removed after the command started.
            this.failCommand(ERROR_ABORTED);
            return;
        }

        // Check that the sector exists.
        const oldSector = this.readCurrentSector(hardDisk);
        if (oldSector === undefined) {
            return;
        }
        if (oldSector.length !== this.buffer.length) {
            // The program changed the size register after starting the command.
            this.failCommand(ERROR_ID_NOT_FOUND);
            return;
        }

        if (!drive.isWriteProtected()) {
            hardDisk.writeSector(this.cylinder, this.head(), this.currentSectorNumber(hardDisk), this.buffer);
        }
        this.finishCommand();
    }

    /**
     * End the current command successfully.
     */
    private finishCommand(): void {
        this.status = STATUS_IDLE;
        this.interruptRequest = true;
    }

    /**
     * End the current command with an error.
     *
     * @param error the bits for the error register.
     */
    private failCommand(error: number): void {
        this.status = STATUS_IDLE | STATUS_ERROR;
        this.error = error;
        this.interruptRequest = true;
    }

    /**
     * Replace the sector buffer, with none of it transferred yet.
     */
    private setBuffer(buffer: Uint8Array): void {
        this.buffer = buffer;
        this.bufferIndex = 0;
    }

    /**
     * The drive that the size/drive/head register selects.
     */
    private driveNumber(): number {
        return (this.sizeDriveHead >> 3) & 0x03;
    }

    /**
     * The head that the size/drive/head register selects.
     */
    private head(): number {
        return this.sizeDriveHead & 0x07;
    }

    /**
     * The sector size that the size/drive/head register selects, in bytes.
     */
    private sectorSize(): number {
        return SECTOR_SIZES[(this.sizeDriveHead >> 5) & 0x03];
    }

    /**
     * The disk in the selected drive, or undefined if there's none.
     */
    private currentHardDisk(): HardDisk | undefined {
        return this.drives[this.driveNumber()].hardDisk;
    }

    /**
     * Log a warning, but only the first time that it's given.
     */
    private warnOnce(message: string): void {
        if (!this.warnOnceSet.has(message)) {
            this.warnOnceSet.add(message);
            TRS80_EMULATOR_LOGGER.warn(message);
        }
    }
}
