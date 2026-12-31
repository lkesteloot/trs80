/**
 * The compression that ARC's "squeezed" method and CP/M's SQ share: run-length packing, then Huffman coding.
 */

/**
 * What a file was before it was compressed.
 */
export interface DecompressedContents {
    /** The original bytes, or, if they're not valid, what we could make of them. */
    readonly binary: Uint8Array;
    /** Whether they match the size or checksum that was stored with the compressed file. */
    readonly isValid: boolean;
}

/**
 * The byte that marks a run, and is followed by its length. A length of 0 means the byte itself.
 */
const RUN_MARK = 0x90;

/**
 * The size of a node of the Huffman tree: its two children, 16 bits each.
 */
const NODE_SIZE = 4;

/**
 * The code for the end of the data, after the ones for the 256 bytes.
 */
const END_CODE = 256;

/**
 * Undo run-length packing: 90h n makes the byte before it a run of n, and 90h 00h is a 90h.
 */
export function unpackRuns(packed: Uint8Array): Uint8Array {
    const unpacked: number[] = [];
    // A 90h that stands for itself can't be the start of a run.
    let runByte = 0;
    for (let i = 0; i < packed.length; i++) {
        if (packed[i] !== RUN_MARK) {
            runByte = packed[i];
            unpacked.push(runByte);
        } else if (i + 1 < packed.length) {
            i++;
            const runLength = packed[i];
            if (runLength === 0) {
                unpacked.push(RUN_MARK);
            } else {
                // The first byte of the run is already there.
                for (let j = 1; j < runLength; j++) {
                    unpacked.push(runByte);
                }
            }
        }
    }
    return Uint8Array.from(unpacked);
}

/**
 * Undo Huffman coding. The data is the number of nodes (16 bits), the nodes, and the codes, low bit first. A node is
 * the numbers of its children for a 0 and for a 1, where a negative number is -1 minus the value of a leaf.
 *
 * @return the decoded bytes, as far as they could be decoded.
 */
function decodeHuffman(coded: Uint8Array): Uint8Array {
    const decoded: number[] = [];
    const view = new DataView(coded.buffer, coded.byteOffset, coded.byteLength);
    const nodeCount = coded.length < 2 ? 0 : view.getUint16(0, true);
    const nodesOffset = 2;
    const codesOffset = nodesOffset + nodeCount*NODE_SIZE;

    // A file of no bytes has no nodes, and no codes either.
    if (nodeCount > 0) {
        let node = 0;
        for (let bitOffset = codesOffset*8; bitOffset < coded.length*8; bitOffset++) {
            const bit = (coded[bitOffset >> 3] >> (bitOffset & 7)) & 1;
            node = view.getInt16(nodesOffset + node*NODE_SIZE + bit*2, true);
            if (node >= nodeCount) {
                // The tree is damaged.
                break;
            }
            if (node < 0) {
                const value = -1 - node;
                if (value >= END_CODE) {
                    break;
                }
                decoded.push(value);
                node = 0;
            }
        }
    }

    return Uint8Array.from(decoded);
}

/**
 * Undo squeezing. If the data is damaged, this is what could be read of it.
 */
export function unsqueeze(squeezed: Uint8Array): Uint8Array {
    return unpackRuns(decodeHuffman(squeezed));
}
