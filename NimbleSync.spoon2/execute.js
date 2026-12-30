"use strict";
// Carries out a plan. Each step first checks that things are still as the plan saw them; if not, it is
// skipped and the next round decides again. test/simulate.js describes what every step may rely on.
const { key } = require("./paths.js");
const dropbox = require("./dropbox.js");
const { scan, hashFiles, isThere } = require("./local.js");

const AT_ONCE = 4; // uploads and downloads running side by side
let counter = 0;

class Outdated extends Error {}
const isOutdated = (e) => e instanceof Outdated || e.outdated === true;
const nameOf = (path) => path.slice(path.lastIndexOf("/") + 1);
const run = (program, args) => hs.task.runAsync(program, args);

// root: local folder. prefix: Dropbox folder. local: Map of what the scan found. store: the database.
// refresh: fetches the latest from Dropbox. stopped: true once the user pauses or quits
async function execute(actions, { root, prefix, stateDir, store, local, refresh, stopped, onDone, onFail }) {
    const here = (path) => {
        if (!path || path.split("/").some((p) => !p || p === "." || p === "..")) throw new Error(`Not a safe path: ${path}`);
        // A link halfway could lead out of the folder
        for (let p = path; p.includes("/");) {
            p = p.slice(0, p.lastIndexOf("/"));
            if (hs.fs.isSymlink(`${root}/${p}`)) throw new Outdated(`${p} is a link now`);
        }
        return `${root}/${path}`;
    };
    const there = (path) => `${prefix}/${path}`;
    const occupied = isThere;

    // Throws unless this file or folder is exactly what the scan saw
    async function unchanged(path) {
        const full = here(path), k = key(path), expected = local.get(k);
        if (!expected || hs.fs.isSymlink(full) || !hs.fs.exists(full) || hs.fs.isDirectory(full) !== expected.dir) throw new Outdated(`${path} changed`);
        const { items, links, unfinished, hidden } = await scan(root, stateDir, { parts: [path], cache: store.hashes });
        const then = [...local.keys()].filter((c) => c === k || c.startsWith(k + "/"));
        if (links.length || unfinished.length || hidden.length || items.length !== then.length
            || !items.every((i) => { const e = local.get(key(i.path)); return e && e.dir === i.dir && e.hash === i.hash; })) throw new Outdated(`${path} changed`);
    }
    // Keeps the scan's list in step with what we do ourselves
    function relocate(from, to) {
        const a = key(from), b = to && key(to);
        for (const k of [...local.keys()]) {
            if (k !== a && !k.startsWith(a + "/")) continue;
            const item = local.get(k);
            local.delete(k);
            if (to) local.set(b + k.slice(a.length), item);
        }
    }
    // After a move: remembers what is equal on both sides. Anything else gets decided in the next round
    function agreeOn(path) {
        for (const row of store.tree(path)) {
            const mine = local.get(row.key);
            if (mine && mine.dir === row.dir && mine.hash === row.hash) store.agree(row);
        }
    }
    // Moves on this Mac. A change of capitals goes through another name: the disk sees both as the same
    function moveHere(from, to) {
        const a = here(from), b = here(to);
        if (key(from) !== key(to)) {
            if (occupied(b)) throw new Outdated(`${to} exists already`);
            if (!hs.fs.move(a, b)) throw new Error(`Could not move ${from}`);
            return;
        }
        const between = `${b}.nimble-sync-rename`;
        if (occupied(between) || !hs.fs.move(a, between)) throw new Error(`Could not rename ${from}`);
        if (!hs.fs.move(between, b)) { hs.fs.move(between, a); throw new Error(`Could not rename ${from}`); }
    }

    const steps = {
        async renameLocal(a) {
            await unchanged(a.from);
            moveHere(a.from, a.to);
            relocate(a.from, a.to);
            store.forgetTree(a.from);
        },
        async mkdirLocal(a) {
            const full = here(a.path);
            if (!hs.fs.isDirectory(full)) {
                if (occupied(full)) throw new Outdated(`${a.path} exists already`);
                if (!hs.fs.mkdir(full)) throw new Error(`Could not make the folder ${a.path}`);
            }
            local.set(key(a.path), { path: a.path, dir: true, hash: null });
            store.agree({ path: a.path, dir: true });
        },
        async moveLocal(a) {
            await unchanged(a.from);
            moveHere(a.from, a.to);
            relocate(a.from, a.to);
            if (key(a.from) !== key(a.to)) store.forgetTree(a.from);
            agreeOn(a.to);
        },
        async trashLocal(a) {
            await unchanged(a.path);
            const full = here(a.path);
            await run("/usr/bin/trash", ["-s", full]);
            if (occupied(full)) throw new Error(`Could not move ${a.path} to the Trash`);
            relocate(a.path, null);
            store.forgetTree(a.path);
        },
        async download(a) {
            const row = store.one(a.path), full = here(a.path);
            if (!row || row.hash !== a.hash) throw new Outdated(`${a.path} changed on Dropbox`);
            const name = `incoming-${Date.now()}-${++counter}`, temp = `${stateDir}/${name}`;
            try {
                await dropbox.download(row.rev, temp);
                if ((await hashFiles(stateDir, stateDir, [name])).get(name)?.hash !== a.hash) throw new Error(`${a.path} arrived damaged`);
                hs.fs.touch(temp, Date.now() / 1000, Date.parse(row.mtime) / 1000);
                // Last look at the old file, then swap in one step, so there is never half a file
                if (a.replaces === null) {
                    if (occupied(full)) throw new Outdated(`${a.path} exists already`);
                }
                else {
                    await unchanged(a.path);
                    hs.fs.setPermissions(temp, hs.fs.attributes(full).permissions);
                }
                await run("/bin/mv", [a.replaces === null ? "-n" : "-f", temp, full]);
                if (hs.fs.exists(temp)) throw new Outdated(`${a.path} exists already`);
            }
            finally { if (hs.fs.exists(temp)) hs.fs.deletePath(temp); }
            store.agree(row);
        },

        async mkdirRemote(a) {
            const { metadata } = await dropbox.call("files/create_folder_v2", { path: there(a.path), autorename: false });
            store.put([{ ".tag": "folder", ...metadata }]);
            store.agree({ path: a.path, dir: true });
        },
        async moveRemote(a) {
            await refresh();
            if (!store.untouched(a.from)) throw new Outdated(`${a.from} changed on Dropbox`);
            const move = (from, to) => dropbox.call("files/move_v2", { from_path: there(from), to_path: there(to), autorename: false });
            if (key(a.from) === key(a.to)) {
                // Dropbox doesn't officially support changing only capitals
                const between = `${a.to}.nimble-sync-rename`;
                await move(a.from, between);
                await move(between, a.to);
            }
            else await move(a.from, a.to);
            await refresh(); // everything inside got a new version number
            if (key(a.from) !== key(a.to)) store.forgetTree(a.from);
            agreeOn(a.to);
        },
        async deleteRemote(a) {
            // Deleted here, or replaced by something the scan saw. Anything else came back since
            if (occupied(here(a.path)) && !local.has(key(a.path))) throw new Outdated(`${a.path} is back`);
            // For a file Dropbox checks the version itself. For a folder it can't, so look once more
            if (a.dir) await refresh();
            const row = store.one(a.path);
            if (!row || !!row.dir !== !!a.dir || !store.untouched(a.path)) throw new Outdated(`${a.path} changed on Dropbox`);
            await dropbox.call("files/delete_v2", { path: there(a.path), ...(a.dir ? {} : { parent_rev: row.rev }) });
            store.put([{ ".tag": "deleted", path_display: there(a.path) }]);
            store.forgetTree(a.path);
        },
        async upload(a) {
            const source = a.from ?? a.path, full = here(source);
            if (hs.fs.isSymlink(full) || !hs.fs.isFile(full)) throw new Outdated(`${source} changed`);
            const now = hs.fs.attributes(full);
            if (now.size !== a.size) throw new Outdated(`${source} changed`);
            const entry = await dropbox.upload(there(a.path), full, { rev: a.replaces, hash: a.hash, size: a.size, modified: now.modificationDate });
            store.put([{ ".tag": "file", ...entry }]);
            store.agree({ path: a.path, dir: false, size: entry.size, hash: entry.content_hash, rev: entry.rev });
        },
    };

    let done = 0, outdated = 0, movesFailed = false;
    async function step(a) {
        if (stopped()) return;
        try {
            await steps[a.do](a);
            done++;
            onDone(a);
        }
        catch (e) {
            if (stopped()) return;
            if (a.from && a.to) movesFailed = true;
            if (isOutdated(e)) { outdated++; onFail(a, e, true); }
            else onFail(a, e, false);
        }
    }
    const isTransfer = (a) => a.do === "upload" || a.do === "download";
    const isRemoval = (a) => a.do === "deleteRemote" || a.do === "trashLocal";
    const firstTransfer = actions.findIndex(isTransfer);
    for (let i = 0; i < actions.length && !stopped();) {
        const a = actions[i];
        if (isTransfer(a)) {
            const group = [];
            while (i < actions.length && isTransfer(actions[i])) group.push(actions[i++]);
            await Promise.all(Array.from({ length: Math.min(AT_ONCE, group.length) }, async () => { while (group.length && !stopped()) await step(group.shift()); }));
            continue;
        }
        i++;
        // A folder that something should have been moved out of first stays for now
        if (isRemoval(a) && movesFailed && i > firstTransfer) { outdated++; onFail(a, new Outdated(`${a.path} waits for a move`), true); continue; }
        await step(a);
    }
    return { done, outdated };
}

module.exports = { execute };
