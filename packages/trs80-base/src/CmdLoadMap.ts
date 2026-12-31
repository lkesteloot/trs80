import {
    CMD_YANKED_LOAD_BLOCK, CmdLoadBlockChunk, type CmdProgram, CmdTransferAddressChunk,
} from "./CmdProgram.js";

/**
 * The number of addresses that the Z80 has.
 */
const ADDRESS_SPACE_SIZE = 0x10000;

/**
 * A stretch of memory that a CMD program loads.
 */
export interface CmdLoadRange {
    readonly address: number;
    /** The number of bytes, at least 1. The range never goes past 0xFFFF. */
    readonly length: number;
}

/**
 * What a CMD program loads and where, without its bytes.
 */
export interface CmdLoadMap {
    /** The address that the program starts at, or undefined if the file doesn't give one. */
    readonly entryPointAddress: number | undefined;
    /**
     * The memory that the program loads, in the order of the file. Records that follow one another both in the file and
     * in memory are one range. Ranges can overlap, since a later record can load over an earlier one.
     */
    readonly loadRanges: readonly CmdLoadRange[];
    /** The number of records that load something. Yanked ones don't. */
    readonly loadRecordCount: number;
    /** The number of bytes in those records, counting memory that's loaded twice both times. */
    readonly loadedByteCount: number;
    /** The number of records of each type in the file, by type, in the order that the types first appear. */
    readonly recordCounts: ReadonlyMap<number, number>;
    /**
     * Where the program ends in the file: just past the entry point's address, since that's where the DOSes stop
     * reading, whatever length its record gives, or past the last record if there's no entry point.
     */
    readonly endOffset: number;
}

/**
 * The parts of a load record that are in the Z80's address space. One that goes past 0xFFFF goes on at 0x0000, as the
 * DOSes' loaders would.
 */
function splitAtTopOfMemory({address, length}: CmdLoadRange): CmdLoadRange[] {
    const lengthToTop = ADDRESS_SPACE_SIZE - address;
    return length <= lengthToTop ? [{address, length}] :
        [{address, length: lengthToTop}, {address: 0, length: length - lengthToTop}];
}

/**
 * Work out what a CMD program loads. For a file with an error, this is what comes before it.
 */
export function getCmdLoadMap(program: CmdProgram): CmdLoadMap {
    const loadRanges: CmdLoadRange[] = [];
    const recordCounts = new Map<number, number>();
    let entryPointAddress: number | undefined = undefined;
    let loadRecordCount = 0;
    let loadedByteCount = 0;
    let endOffset = 0;

    for (const chunk of program.chunks) {
        recordCounts.set(chunk.type, (recordCounts.get(chunk.type) ?? 0) + 1);

        // Skip the type and length.
        const dataOffset = chunk.offset + 2;
        endOffset = dataOffset + chunk.rawData.length;

        if (chunk instanceof CmdTransferAddressChunk) {
            // A file can be cut short in the middle of the address.
            if (chunk.rawData.length >= 2) {
                entryPointAddress = chunk.address;
                endOffset = dataOffset + 2;
            }
        } else if (chunk instanceof CmdLoadBlockChunk && chunk.type !== CMD_YANKED_LOAD_BLOCK) {
            loadRecordCount += 1;
            loadedByteCount += chunk.loadData.length;
            // A file can be cut short before the record's first byte.
            if (chunk.loadData.length > 0) {
                for (const range of splitAtTopOfMemory({address: chunk.address, length: chunk.loadData.length})) {
                    const previous = loadRanges.at(-1);
                    if (previous !== undefined && previous.address + previous.length === range.address) {
                        loadRanges[loadRanges.length - 1] = {
                            address: previous.address,
                            length: previous.length + range.length,
                        };
                    } else {
                        loadRanges.push(range);
                    }
                }
            }
        }
    }

    return {entryPointAddress, loadRanges, loadRecordCount, loadedByteCount, recordCounts, endOffset};
}
