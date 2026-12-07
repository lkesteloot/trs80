/**
 * Replacements for the node "path" module, so we can run these in the browser.
 */

const SLASH = 47;

// Replace the Node "path.dirname()" function.
export function dirname(path: string): string {
    if (path.length === 0) {
        return ".";
    }
    const hasRoot = path.charCodeAt(0) === SLASH;
    let end = -1;

    // Skip trailing slashes.
    let matchedSlash = true;
    for (let i = path.length - 1; i > 0; --i) {
        if (path.charCodeAt(i) === SLASH) {
            if (!matchedSlash) {
                end = i;
                break;
            }
        } else {
            matchedSlash = false;
        }
    }

    if (end === -1) {
        return hasRoot ? "/" : ".";
    }
    if (hasRoot && end === 1) {
        return "//";
    }
    return path.slice(0, end);
}

// Replace the Node "path.resolve()" function.
export function resolve(...paths: string[]): string {
    let resolvedPath = "";

    for (const path of paths) {
        if (path === "") {
            // Skip it.
        } else if (path.startsWith("/")) {
            // Absolute path starts over.
            resolvedPath = path;
        } else {
            if (resolvedPath !== "" && !resolvedPath.endsWith("/")) {
                resolvedPath += "/";
            }
            resolvedPath += path;
        }
    }

    return resolvedPath;
}

/**
 * Simplify a path, so that two spellings of the same file compare equal: drops "." components,
 * and resolves ".." against the component before it. A ".." that has nothing to go up to is kept
 * in a relative path and dropped in an absolute one.
 */
export function normalize(path: string): string {
    const isAbsolute = path.startsWith("/");
    const parts: string[] = [];
    for (const part of path.split("/")) {
        if (part === "" || part === ".") {
            // Skip it.
        } else if (part === "..") {
            if (parts.length > 0 && parts[parts.length - 1] !== "..") {
                parts.pop();
            } else if (!isAbsolute) {
                parts.push(part);
            }
        } else {
            parts.push(part);
        }
    }
    return (isAbsolute ? "/" : "") + parts.join("/");
}

// Replace the Node "path.basename()" function, without the suffix parameter.
export function basename(path: string): string {
    // Skip trailing slashes.
    while (path.length > 1 && path.endsWith("/")) {
        path = path.substring(0, path.length - 1);
    }
    return path.substring(path.lastIndexOf("/") + 1);
}

// Replace the Node "path.parse()" function, but only the "name" and "ext".
export function parse(path: string): { name: string, ext: string } {
    // Find filename.
    let i = path.lastIndexOf("/");
    if (i >= 0) {
        path = path.substring(i + 1);
    }

    // Find extension.
    i = path.lastIndexOf(".");
    if (i > 0) {
        return {
            name: path.substring(0, i),
            ext: path.substring(i),
        };
    } else {
        return {
            name: path,
            ext: "",
        };
    }
}
