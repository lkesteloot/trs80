import {textLengthWithoutPadding} from "trs80-base";
import {escapeHtml, newPreviewBody, newPreviewElement, spanHtml} from "./PreviewHtml.js";

/**
 * The HTML for the text of a file. CR, CRLF and LF each end a line, whatever mix the file has (so the text
 * comes out with the browser's line endings). A control character is shown as its Unicode "control picture"
 * (such as the symbol for ESC), and a byte of 0x80 or more as a dot, both muted, so that nothing is invisible.
 * One character per byte, since the TRS-80 isn't Unicode.
 *
 * @param binary the bytes of the file, without its host-text conversion.
 * @return HTML for a "pre" element.
 */
export function textHtml(binary: Uint8Array): string {
    const end = textLengthWithoutPadding(binary);
    const parts: string[] = [];
    let plain = "";

    // Add the plain text so far, as one piece.
    const flush = () => {
        if (plain !== "") {
            parts.push(escapeHtml(plain));
            plain = "";
        }
    };

    for (let i = 0; i < end; i++) {
        const c = binary[i];
        if (c === 0x0D) {
            plain += "\n";
            if (i + 1 < end && binary[i + 1] === 0x0A) {
                i++;
            }
        } else if (c === 0x0A) {
            plain += "\n";
        } else if (c === 0x09 || (c >= 0x20 && c < 0x7F)) {
            plain += String.fromCharCode(c);
        } else {
            flush();
            // Control characters get their picture (U+2400 + c, with U+2421 for DEL); the rest are dots.
            const picture = c < 0x20 ? String.fromCharCode(0x2400 + c) : c === 0x7F ? "␡" : ".";
            parts.push(spanHtml(picture, "preview-text-unprintable"));
        }
    }
    flush();

    return parts.join("");
}

/**
 * Render a text file.
 *
 * @param binary the bytes of the file, or its host text if the file system has its own.
 * @return the preview element.
 */
export function renderTextPreview(binary: Uint8Array): HTMLElement {
    const element = newPreviewElement("preview-text");
    element.append(newPreviewBody(textHtml(binary)));
    return element;
}
