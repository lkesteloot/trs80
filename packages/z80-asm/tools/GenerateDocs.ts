// Writes the assembler reference manual, docs/assembler/index.html, from the Markdown chapters
// in packages/z80-asm/docs/.
//
// Run with "npm run generateDocs -w packages/z80-asm".

import * as fs from "fs";
import * as path from "path";
import {buildAssemblerDocsHtml, DOCS_HTML_PATH, readDocChapters} from "./AssemblerDocs.js";

/**
 * Generate the page and write it.
 */
function main() {
    const html = buildAssemblerDocsHtml(readDocChapters());
    fs.mkdirSync(path.dirname(DOCS_HTML_PATH), {recursive: true});
    fs.writeFileSync(DOCS_HTML_PATH, html);
    console.log("Wrote " + DOCS_HTML_PATH + " (" + html.length + " bytes)");
}

main();
