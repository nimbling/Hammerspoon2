"use strict";
// Which folders are switched off. A folder that is off takes everything in it along.
// Used by the app, by the folder window and by the tests, so it needs nothing else.
const Selection = (() => {
    const key = (path) => path.normalize("NFC").toLowerCase();
    const parents = (path) => { const parts = path.split("/"); return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/")); };

    // off: Map of key -> path
    const make = (paths) => new Map(paths.map((p) => [key(p), p]));
    const isOff = (off, path) => off.size > 0 && (off.has(key(path)) || parents(path).some((p) => off.has(key(p))));
    const below = (off, path) => [...off.keys()].filter((k) => k.startsWith(key(path) + "/"));
    // "on", "off", or "some" when a folder inside it is off
    const status = (off, path) => isOff(off, path) ? "off" : below(off, path).length ? "some" : "on";

    // childrenOf(path): the folders directly inside; "" is the top
    function set(off, path, on, childrenOf) {
        const next = new Map(off);
        for (const k of below(off, path)) next.delete(k);
        if (!on) { if (!isOff(off, path)) next.set(key(path), path); return next; }
        next.delete(key(path));
        const above = parents(path).find((p) => off.has(key(p)));
        if (above) {
            // The folder around it was off. That one goes on, and everything beside the way to this folder stays off
            next.delete(key(above));
            const way = [...parents(path).filter((p) => key(p) === key(above) || key(p).startsWith(key(above) + "/")), path];
            for (let i = 0; i + 1 < way.length; i++)
                for (const child of childrenOf(way[i])) if (key(child) !== key(way[i + 1])) next.set(key(child), child);
        }
        return next;
    }

    // What changes on this Mac when going from one choice to another
    function compare(before, after) {
        return { off: [...after.values()].filter((p) => !isOff(before, p)), on: [...before.values()].filter((p) => !isOff(after, p)) };
    }
    return { key, make, isOff, status, set, compare };
})();
if (typeof module !== "undefined") module.exports = Selection;
