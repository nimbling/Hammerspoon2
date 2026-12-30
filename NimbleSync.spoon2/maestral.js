"use strict";
// Which folders Maestral leaves out on this Mac, as a suggestion in the folder window. Only reads its settings. No Hammerspoon APIs, so Node can test it.

// text: Maestral's settings file. folder: the folder Nimble Sync will use. Gives paths without a leading slash
function leftOut(text, folder) {
    const sync = text.split(/^\[/m).find((part) => part.startsWith("sync]")) ?? "";
    const value = (name) => sync.match(new RegExp(`^${name} = (.*(?:\\n[ \\t].*)*)`, "m"))?.[1] ?? "";
    if (value("path").replace(/\/+$/, "") !== folder) return []; // set up for another folder
    // A Python list: ['/a', "/it's"]
    return [...value("excluded_items").matchAll(/'((?:[^'\\]|\\[^])*)'|"((?:[^"\\]|\\[^])*)"/g)]
        .map(([, one, two]) => (one ?? two).replace(/\\(x[0-9a-f]{2}|u[0-9a-f]{4}|U[0-9a-f]{8}|[^])/g, (_, c) => /^[xuU]./.test(c) ? String.fromCodePoint(parseInt(c.slice(1), 16)) : { n: "\n", t: "\t" }[c] ?? c))
        .map((p) => p.replace(/^\/+|\/+$/g, "")).filter(Boolean);
}
module.exports = { leftOut };
