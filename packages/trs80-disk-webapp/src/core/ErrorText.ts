/**
 * Reword an engine message for the page, which has no command line: a refusal that says the command line's
 * "--force" would override it is about a protected file (read-only or system), which the page's user clears by
 * changing the file's attributes. It matches on the "--force" phrase alone, so that small changes to the rest of the
 * engine's wording don't matter.
 *
 * @param message the engine's message.
 * @returns the message for the page.
 */
export function rewordForPage(message: string): string {
    return message
        .replace(/ without --force( \(which goes before the first command\))?/g,
            " until its Read-only or System attribute is cleared")
        .replace(/ unless you use --force\b/g, " until its Read-only or System attribute is cleared");
}
