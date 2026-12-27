import {ProgramAnnotation} from "./ProgramAnnotation.js";

/**
 * Base class for decoded TRS-80 files.
 */
export abstract class AbstractTrs80File {
    /**
     * Field to identify which subclass we are at runtime.
     */
    public abstract readonly className: string;

    /**
     * The current binary, which is the same as the one passed to the constructor unless a
     * subclass replaces it with setBinary().
     */
    private currentBinary: Uint8Array;

    /**
     * Error encountered while decoding, if any.
     */
    public readonly error: string | undefined;

    /**
     * List of annotations from the decoding step.
     */
    public readonly annotations: ProgramAnnotation[];

    protected constructor(binary: Uint8Array, error: string | undefined, annotations: ProgramAnnotation[]) {
        this.currentBinary = binary;
        this.error = error;
        this.annotations = annotations;
    }

    /**
     * The binary representing just this one file.
     */
    public get binary(): Uint8Array {
        return this.currentBinary;
    }

    /**
     * How many bytes of the binary the file takes, going by the end that its own format marks, so that
     * whatever follows it (such as the next file on a cassette) can be told from it. Undefined if the format
     * doesn't mark its end, as this version assumes, or if the end is missing because the file was cut short.
     */
    public getMarkedLength(): number | undefined {
        return undefined;
    }

    /**
     * What may be wrong with the file even though it decoded, as a clause such as "bad checksum in 1 of 3 blocks",
     * or undefined if nothing is, as this version assumes. Unlike an {@link error}, it's no reason to refuse the file.
     */
    public getWarning(): string | undefined {
        return undefined;
    }

    /**
     * The name that a cassette would have the file under, as stored in the file itself, without its padding.
     * Undefined if it has none, or if this kind of file never does, as this version assumes.
     */
    public getTapeName(): string | undefined {
        return undefined;
    }

    /**
     * Make a different array the file's binary, for a subclass that edits itself in a way that
     * changes the binary's length.
     */
    protected setBinary(binary: Uint8Array): void {
        this.currentBinary = binary;
    }

    /**
     * Brief description (e.g., "Basic program").
     */
    public abstract getDescription(): string;
}
