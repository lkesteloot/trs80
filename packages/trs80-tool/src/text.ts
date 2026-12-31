import fs from "fs";
import {BASIC_HEADER_BYTE, BASIC_TAPE_HEADER_BYTE, decodeTrs80File} from "trs80-base";
import {type LineEnding, lineEndingToString, textForHost} from "./hostText.js";
import {loadUncompressedFile, ToolError, writeOutputFile} from "./utils.js";

/**
 * Why a file that isn't plain text can't have its line endings converted. If "convert" can turn it into text,
 * says so.
 *
 * @param filename the name of the file.
 * @param binary the bytes of the file.
 */
function notTextMessage(filename: string, binary: Uint8Array): string {
    const trs80File = decodeTrs80File(binary, {filename});
    // The decoder tokenizes a Basic listing, so the class alone doesn't say that the file is tokenized.
    const isTokenizedBasic = trs80File.className === "BasicProgram" &&
        (binary[0] === BASIC_HEADER_BYTE || binary[0] === BASIC_TAPE_HEADER_BYTE);
    if (isTokenizedBasic || trs80File.className === "EdtasmFile" || trs80File.className === "ZeusFile" ||
        trs80File.className === "ScripsitFile") {

        return filename + " isn't plain text (" + trs80File.getDescription() +
            "); use \"trs80-tool convert\" to turn it into a .TXT file";
    }
    return filename + " doesn't look like text";
}

/**
 * Handle the "text" command: copy a text file, converting its line endings. The input's can be CR, LF, CRLF,
 * or a mix. The output can be the same file as the input.
 *
 * @param inFilename the text file to read.
 * @param outFilename the file to write.
 * @param lineEnding the line ending to write.
 * @throws ToolError if the input can't be read or isn't plain text, or the output is a directory.
 */
export function text(inFilename: string, outFilename: string, lineEnding: LineEnding): void {
    const outStat = fs.statSync(outFilename, { throwIfNoEntry: false });
    if (outStat !== undefined && outStat.isDirectory()) {
        throw new ToolError("\"" + outFilename + "\" is a directory");
    }

    const binary = loadUncompressedFile(inFilename);
    if (typeof binary === "string") {
        throw new ToolError(binary);
    }

    const converted = textForHost(binary, lineEnding);
    if (converted === undefined) {
        throw new ToolError(notTextMessage(inFilename, binary));
    }

    writeOutputFile(outFilename, converted);
    console.log("Wrote " + outFilename + ": text with " + lineEndingToString(lineEnding) + " line endings");
}
