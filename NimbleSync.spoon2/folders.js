"use strict";
// Folders that are switched off on this Mac: they stay on Dropbox, and go to the Trash here or are kept as they are.
const { key } = require("./paths.js");
const Selection = require("./selection.js");
const { scan, isThere } = require("./local.js");
const dropbox = require("./dropbox.js");

// store: the database. root, prefix: the synced folder here and in Dropbox. rules: what .mignore says
function folderChoice({ store, root, prefix, stateDir, rules, log }) {
    let list = JSON.parse(store.get("off") ?? "[]"); // { path, id, kept }; the id finds a folder back after a rename. kept: left on this Mac on purpose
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
        // A kept folder still has its old name here. Without an entry for that, it would be uploaded as a new folder
        const stays = old.kept && key(old.path) !== key(path) ? [{ path: old.path, id: null, kept: true }] : [];
        save([...list.map((f) => f === old ? { ...old, path } : f), ...stays]);
    }
    // Call with a complete list only: what isn't in Dropbox any more needs no setting
    function tidy() {
        const left = list.filter((f) => f.kept || store.one(f.path)?.dir);
        if (left.length !== list.length) save(left);
    }
    // Call when a sync is done: a kept folder that you removed yourself is simply switched off, or gone on both sides
    function checkKept() {
        if (!list.some((f) => f.kept) || !isThere(root)) return;
        const gone = (f) => f.kept && !isThere(`${root}/${f.path}`);
        if (list.some(gone)) save(list.filter((f) => !gone(f) || store.one(f.path)?.dir).map((f) => gone(f) ? { path: f.path, id: f.id } : f));
    }
    const isKept = (path) => list.some((f) => f.kept && (key(path) === key(f.path) || key(path).startsWith(key(f.path) + "/")));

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
            if (isKept(path)) { p.on.push({ path, files: 0, size: 0 }); continue; } // it's here already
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

    // accepted: the items that aren't on Dropbox, or not in this version, and may go to the Trash anyway.
    // keep: leave the folders on this Mac, without syncing them. Gives the folders that are on again
    async function apply(paths, accepted = [], keep = false) {
        const next = Selection.make(paths), change = Selection.compare(off, next);
        for (const path of next.values()) if (!store.one(path)?.dir && !isKept(path)) throw new Error(`${path} is no longer a folder on Dropbox`);
        for (const path of keep ? [] : change.off) {
            const f = await inspect(path);
            const extra = [...f.onlyHere, ...f.notSafe].find((p) => !accepted.includes(p));
            if (extra) throw new Error(`${path} changed: ${extra} is only on this Mac`);
        }
        const known = new Map(list.map((f) => [key(f.path), f.id])), entries = [];
        for (const path of next.values()) {
            const id = known.has(key(path)) ? known.get(key(path)) : !store.one(path)?.dir ? null : (await dropbox.call("files/get_metadata", { path: `${prefix}/${path}` })).id;
            // What was inside a kept folder stays kept when only a part of that folder goes on again
            const kept = isOff(path) ? isKept(path) : keep && isThere(`${root}/${path}`);
            entries.push(kept ? { path, id, kept } : { path, id });
        }

        // The choice is saved before anything leaves this Mac. The other way round, a crash in between would look
        // like you deleted the folder, and it would be deleted from Dropbox too
        save(entries);
        for (const path of next.values()) store.forgetTree(path);
        const failed = [];
        for (const path of change.off) {
            const full = `${root}/${path}`;
            if (keep && isThere(full)) { log(`Stopped syncing, kept on this Mac: ${path}/`, path); continue; }
            if (isThere(full)) {
                await hs.task.runAsync("/usr/bin/trash", ["-s", full]).catch(() => {});
                if (isThere(full)) { failed.push(path); log(`ERROR Could not move to Trash: ${path}/`); continue; }
            }
            log(`Moved to Trash, stays on Dropbox: ${path}/`);
        }
        return { on: change.on, failed };
    }

    return { isOff, follow, tidy, checkKept, preview, apply,
        chosen: () => list.map((f) => f.path),
        // Exists here although it's off, for example because you made a folder with that name
        stranded: () => list.filter((f) => !f.kept).map((f) => f.path).filter((p) => isThere(`${root}/${p}`)),
        kept: () => list.filter((f) => f.kept).map((f) => f.path),
        // A kept folder that is no longer on Dropbox is listed too, or you couldn't switch it on again
        folders: (path) => {
            const kept = new Map(list.filter((f) => f.kept).map((f) => [key(f.path), f.path])), found = store.folders(path).map((f) => kept.delete(key(f.path)) ? { ...f, kept: true } : f);
            const inside = [...kept.values()].filter((p) => key(p.slice(0, Math.max(0, p.lastIndexOf("/")))) === key(path) && !store.one(p)?.dir);
            return [...found, ...inside.map((p) => ({ path: p, name: p.slice(p.lastIndexOf("/") + 1), files: null, size: null, more: false, kept: true }))];
        } };
}

module.exports = { folderChoice };
