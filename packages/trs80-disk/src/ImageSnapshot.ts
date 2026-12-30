/**
 * The size of the blocks that snapshots share, in bytes. A command changes a few scattered sectors, so smaller
 * blocks waste less memory, but each snapshot has a reference to every block.
 */
const BLOCK_SIZE = 16*1024;

/**
 * Whether two arrays have the same bytes.
 */
function areBytesEqual(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) {
        return false;
    }

    // Compare whole words where the arrays allow it, which is several times faster. It matters for a hard disk.
    let i = 0;
    if (a.byteOffset % 4 === 0 && b.byteOffset % 4 === 0) {
        const wordCount = Math.floor(a.length/4);
        const aWords = new Uint32Array(a.buffer, a.byteOffset, wordCount);
        const bWords = new Uint32Array(b.buffer, b.byteOffset, wordCount);
        for (let word = 0; word < wordCount; word++) {
            if (aWords[word] !== bWords[word]) {
                return false;
            }
        }
        i = wordCount*4;
    }
    for (; i < a.length; i++) {
        if (a[i] !== b[i]) {
            return false;
        }
    }

    return true;
}

/**
 * An unchanging copy of a disk image's bytes, for undoing changes. Snapshots of the same image share the blocks
 * that are the same in both, so a history of small changes to a big image takes little more memory than one copy.
 */
export class ImageSnapshot {
    /** The size of the image, in bytes. */
    public readonly length: number;
    /**
     * How many bytes this snapshot added to the memory that the one before it takes, or 0 if there was none before it
     * (so that the first copy of the image isn't counted).
     */
    public readonly addedByteCount: number;
    /** The image's bytes, in order. Every block but the last is BLOCK_SIZE long. They must never be changed. */
    private readonly blocks: readonly Uint8Array[];

    /**
     * Use {@link capture} instead.
     */
    private constructor(length: number, addedByteCount: number, blocks: readonly Uint8Array[]) {
        this.length = length;
        this.addedByteCount = addedByteCount;
        this.blocks = blocks;
    }

    /**
     * Take a snapshot of an image. This compares the image with the previous snapshot to find the blocks that
     * changed, so nothing needs to keep track of writes.
     *
     * @param bytes the image, which can be changed afterward without affecting the snapshot.
     * @param previous the snapshot to share blocks with, if any. It should be the image's latest one, since that's
     * the one with the most blocks in common.
     * @return the snapshot, which is the previous one itself if nothing changed.
     */
    public static capture(bytes: Uint8Array, previous: ImageSnapshot | undefined): ImageSnapshot {
        const blocks: Uint8Array[] = [];
        let newByteCount = 0;
        for (let offset = 0; offset < bytes.length; offset += BLOCK_SIZE) {
            const current = bytes.subarray(offset, offset + BLOCK_SIZE);
            const old = previous?.blocks[blocks.length];
            if (old !== undefined && areBytesEqual(current, old)) {
                blocks.push(old);
            } else {
                // Not current.slice(): it can be a Node Buffer, whose slice() shares memory with the original.
                blocks.push(new Uint8Array(current));
                newByteCount += current.length;
            }
        }

        if (previous !== undefined && newByteCount === 0 && previous.length === bytes.length) {
            return previous;
        }
        return new ImageSnapshot(bytes.length, previous === undefined ? 0 : newByteCount, blocks);
    }

    /**
     * Make a new copy of the image's bytes, which the caller owns.
     */
    public toBytes(): Uint8Array {
        const bytes = new Uint8Array(this.length);
        let offset = 0;
        for (const block of this.blocks) {
            bytes.set(block, offset);
            offset += block.length;
        }

        return bytes;
    }
}
