"use strict";
// Folders that are switched off on this Mac: they stay in Dropbox but not here.
const { key } = require("./paths.js");
const Selection = require("./selection.js");
const { scan, isThere } = require("./local.js");
const dropbox = require("./dropbox.js");

// store: the database. root, prefix: the synced folder here and in Dropbox. rules: what .mignore says
function folderChoice({ store, root, prefix, stateDir, rules, log }) {
    let list = JSON.parse(store.get("off") ?? "[]"); // { path, id }; the id finds a folder back after a rename
    let off = Selection.make(list.map((f) => f.path));
    function save(next) {
        store.set("off", JSON.stringify(next));
        list = next;
        off = Selection.make(next.map((f) => f.path));
    }
    const isOff = (path) => Selection.isOff(off, path);

    // Dropbox reports a renamed folder as a new one with the same id
    function follow(path, id) {
        const old = list.find((f) => f.id && f.id === id);
        if (!old || old.path === path) return;
        log(`${old.path} was renamed to ${path}, still on Dropbox only`);
        save(list.map((f) => f === old ? { path, id } : f));
    }
    // Call with a complete list only: what isn't in Dropbox any more needs no setting
    function tidy() {
        const left = list.filter((f) => store.one(f.path)?.dir);
        if (left.length !== list.length) save(left);
    }

    // What is in this folder on this Mac, and is all of it safely in Dropbox?
    async function inspect(path) {
        const out = { path, here: isThere(`${root}/${path}`), files: 0, size: 0, onlyHere: [], notSafe: [] };
        if (!out.here) return out;
        const skip = (p, isDir) => rules(p, isDir) || isOff(p);
        const found = await scan(root, stateDir, { parts: [path], cache: store.hashes, skipHash: skip });
        out.notSafe.push(...found.unfinished);
        out.onlyHere.push(...found.links, ...found.hidden);
        for (const item of found.items) {
            if (!item.dir) { out.files++; out.size += item.size; }
            const row = store.one(item.path);
            if (skip(item.path, item.dir)) { if (!item.dir) out.onlyHere.push(item.path); }
            else if (!row || !!row.dir !== item.dir || row.hash !== item.hash) out.notSafe.push(item.path);
        }
        return out;
    }

    // What would happen if exactly these folders were off
    async function preview(paths) {
        const next = Selection.make(paths), change = Selection.compare(off, next);
        const p = { off: [], on: [], onlyHere: [], blocked: [], noRoom: null };
        for (const path of change.off) {
            const f = await inspect(path);
            p.off.push({ path, here: f.here, files: f.files, size: f.size });
            p.onlyHere.push(...f.onlyHere);
            p.blocked.push(...f.notSafe);
        }
        for (const path of change.on) {
            const all = store.total(path);
            for (const other of next.values()) if (key(other).startsWith(key(path) + "/")) { const t = store.total(other); all.files -= t.files; all.size -= t.size; }
            p.on.push({ path, ...all });
        }
        const need = p.on.reduce((sum, f) => sum + f.size, 0);
        if (need) {
            const { stdout } = await hs.task.runAsync("/bin/df", ["-k", root]);
            const free = Number(stdout.trim().split("\n").pop().split(/\s+/)[3]) * 1024;
            if (free && need > free - 1024 ** 3) p.noRoom = { need, free };
        }
        return p;
    }

    // accepted: the items that aren't in Dropbox and may go to the Trash anyway. Gives the folders to download
    async function apply(paths, accepted = []) {
        const next = Selection.make(paths), change = Selection.compare(off, next);
        for (const path of next.values()) if (!store.one(path)?.dir) throw new Error(`${path} is no longer a folder on Dropbox`);
        for (const path of change.off) {
            const f = await inspect(path);
            if (f.notSafe.length) throw new Error(`Not everything in ${path} is on Dropbox yet: ${f.notSafe[0]}`);
            const extra = f.onlyHere.find((p) => !accepted.includes(p));
            if (extra) throw new Error(`${path} changed: ${extra} is only on this Mac`);
        }
        const known = new Map(list.map((f) => [key(f.path), f.id])), entries = [];
        for (const path of next.values()) entries.push({ path, id: known.get(key(path)) ?? (await dropbox.call("files/get_metadata", { path: `${prefix}/${path}` })).id });

        // The choice is saved before anything leaves this Mac. The other way round, a crash in between would look
        // like you deleted the folder, and it would be deleted from Dropbox too
        save(entries);
        for (const path of next.values()) store.forgetTree(path);
        const failed = [];
        for (const path of change.off) {
            const full = `${root}/${path}`;
            if (isThere(full)) {
                await hs.task.runAsync("/usr/bin/trash", ["-s", full]).catch(() => {});
                if (isThere(full)) { failed.push(path); log(`ERROR Could not move to Trash: ${path}/`); continue; }
            }
            log(`Moved to Trash, stays on Dropbox: ${path}/`);
        }
        return { on: change.on, failed };
    }

    return { isOff, follow, tidy, preview, apply,
        chosen: () => list.map((f) => f.path),
        // Exists here although it's off, for example because you made a folder with that name
        stranded: () => list.map((f) => f.path).filter((p) => isThere(`${root}/${p}`)),
        folders: (path) => store.folders(path) };
}

module.exports = { folderChoice };
