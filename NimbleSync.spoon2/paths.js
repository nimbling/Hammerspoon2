"use strict";
// Path rules: how names are matched, and what is never synced. No Hammerspoon APIs, so Node can test it.

// Dropbox ignores case, and macOS can store é as one or two characters.
// Everything is looked up by this key; the original spelling is kept next to it.
const key = (path) => path.normalize("NFC").toLowerCase();

// Same list as Maestral (MIT, Sam Schott)
const NEVER = new Set(["desktop.ini", "Thumbs.db", "thumbs.db", ".DS_Store", ".ds_tore", ".Spotlight-V100",
    ".Trashes", ".fseventd", ".localized", ".TemporaryItems", "Icon\r", "icon\r",
    ".com.apple.timemachine.supported", ".dropbox", ".dropbox.attr", ".dropbox.cache", ".maestral.cache"]);
const NEVER_PATTERN = /^~\$|^\.~|^~.*\.tmp$/;

const neverSynced = (path) => path.split("/").some((name) => NEVER.has(name) || NEVER_PATTERN.test(name));

function globToRegExp(glob) {
    let out = "";
    for (let i = 0; i < glob.length; i++) {
        const c = glob[i];
        if (c === "\\" && i + 1 < glob.length) out += glob[++i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        else if (c === "*" && glob[i + 1] === "*") {
            i++;
            if (glob[i + 1] === "/") { i++; out += "(?:.*/)?"; }
            else out += ".*";
        }
        // Standing alone between slashes it needs at least one character: a/*/* doesn't match the folder a/b/
        else if (c === "*") out += (i === 0 || glob[i - 1] === "/") && (i + 1 === glob.length || glob[i + 1] === "/") ? "[^/]+" : "[^/]*";
        else if (c === "?") out += "[^/]";
        else if (c === "[" && glob.indexOf("]", i + 2) > 0) {
            const end = glob.indexOf("]", i + 2);
            out += "[" + glob.slice(i + 1, end).replace(/^!/, "^").replace(/\\/g, "\\\\") + "]";
            i = end;
        }
        else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
    return out;
}

// .mignore uses .gitignore syntax. Paths have no leading slash.
function parseIgnore(text) {
    const rules = [];
    for (const raw of text.split(/\r?\n/)) {
        let line = raw.replace(/(?<!\\)\s+$/, "");
        if (!line || line.startsWith("#")) continue;
        const negate = line.startsWith("!");
        if (negate) line = line.slice(1);
        const dirOnly = line.endsWith("/");
        if (dirOnly) line = line.slice(0, -1);
        const anchored = line.includes("/");
        if (line.startsWith("/")) line = line.slice(1);
        if (!line) continue;
        rules.push({ negate, re: new RegExp("^" + (anchored ? "" : "(?:.*/)?") + globToRegExp(line) + (dirOnly ? "/.*$" : "(?:/.*)?$"), "s") });
    }
    return (path, isDir) => {
        const test = isDir ? path + "/" : path;
        let ignored = false;
        for (const rule of rules) if (rule.re.test(test)) ignored = !rule.negate;
        return ignored;
    };
}

module.exports = { key, neverSynced, parseIgnore };
