"use strict";
// Which folders are switched off. A folder that is off takes everything in it along.
// Used by the app, by the folder window and by the tests, so it needs nothing else.
const Selection = (() => {
    const key = (path) => path.normalize("NFC").toLowerCase();
    const parents = (path) => { const parts = path.split("/"); return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/")); };

    // off: Map of key -> path. Only the highest folder counts: what is inside it is off anyway
    function make(paths) {
        const all = new Map(paths.map((p) => [key(p), p]));
        return new Map([...all].filter(([k]) => !parents(k).some((p) => all.has(p))));
    }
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

    // How many folders are on and off, counting only the highest ones. A folder that is partly on isn't counted
    // itself, only what is in it. Gives null while childrenOf doesn't know a folder yet, after calling unknown(path)
    function count(off, childrenOf, unknown = () => {}) {
        const n = { on: 0, off: 0 };
        let complete = true;
        const walk = (path) => {
            const inside = childrenOf(path);
            if (!inside) { complete = false; return unknown(path); }
            for (const child of inside) {
                const s = status(off, child);
                if (s === "some") walk(child); else n[s]++;
            }
        };
        walk("");
        return complete ? n : null;
    }
    const words = (n) => { const f = (c) => `${c.toLocaleString()} ${c === 1 ? "folder" : "folders"}`; return `${f(n.on)} selected, ${f(n.off)} excluded`; };

    // What changes on this Mac when going from one choice to another
    function compare(before, after) {
        return { off: [...after.values()].filter((p) => !isOff(before, p)), on: [...before.values()].filter((p) => !isOff(after, p)) };
    }
    return { key, make, isOff, status, set, compare, count, words };
})();
if (typeof module !== "undefined") module.exports = Selection;
