"use strict";
// Decides what a sync should do. Pure: data in, list of actions out. It touches no files and no network.
//
// Three versions of every path are compared: this Mac, Dropbox, and the base (how it was when both last
// matched). Whatever differs from the base is a change. A change always beats a deletion, and two
// different changes keep both copies.
const { key, neverSynced } = require("./paths.js");

const NONE = { path: null, dir: false, hash: null, none: true };
const same = (a, b) => !a.none === !b.none && a.dir === b.dir && a.hash === b.hash;
const parentOf = (k) => k.slice(0, Math.max(0, k.lastIndexOf("/")));
const nameOf = (path) => path.slice(path.lastIndexOf("/") + 1);
// The part of a path below a folder. Counted in folders, not characters: accents can differ in length
const inside = (path, folder) => path.split("/").slice(folder.split("/").length).map((part) => "/" + part).join("");
const spelling = (path) => nameOf(path).normalize("NFC");

// How many deletions on one side may go ahead without asking
const LIMITS = { files: 100, share: 0.5, always: 10 };

// All keys below a folder, from a sorted list
function below(sorted, k) {
    const from = k + "/", out = [];
    let lo = 0, hi = sorted.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < from) lo = mid + 1; else hi = mid; }
    while (lo < sorted.length && sorted[lo].startsWith(from)) out.push(sorted[lo++]);
    return out;
}

// base, remote: Map of key -> { path, dir, size, hash, rev, symlink }
// local:        list of { path, dir, size, hash }
// links:        paths of symlinks on this Mac, which are never synced but do exist
// unfinished:   paths of files that are still being written. Left alone now, but not forgotten
// isIgnored:    (path, isDir) -> true for .mignore rules and folders switched off by the user
// copyName:     (path, n) -> name for the n-th try at a conflicted copy
// part:         only a part of everything was looked at, as scope() says. Then these are needed too:
//   baseFiles:  how many files the whole base has
//   isTaken:    (path) -> true if that name exists outside this part
function plan({ base, local, remote, links = [], unfinished = [], isIgnored = () => false, copyName, limits = LIMITS, part = false, baseFiles, isTaken = () => false }) {
    // A handful of files may really have been deleted; more than that is more likely a folder that isn't there
    if (!part && base.size > limits.always && !local.length) throw new Error("The local folder is empty or missing. Stopped, so nothing gets deleted from Dropbox");
    if (!part && base.size > limits.always && !remote.size) throw new Error("Dropbox looks empty. Stopped, so nothing gets deleted on this Mac");

    // ---- What takes part ----
    // "Held" paths exist but are left alone on both sides: links, ignored items, names that clash
    const L = new Map(), R = new Map(), held = new Set(), heldLocal = new Set(), heldRemote = new Set(), clashes = [];
    for (const item of local) {
        if (neverSynced(item.path)) continue;
        const k = key(item.path);
        if (isIgnored(item.path, item.dir)) { held.add(k); heldLocal.add(k); }
        else if (L.has(k)) { clashes.push([L.get(k).path, item.path]); held.add(k); heldLocal.add(k); }
        else L.set(k, item);
    }
    for (const path of links) { const k = key(path); held.add(k); heldLocal.add(k); }
    const waiting = new Set(unfinished.map(key));
    for (const k of waiting) { held.add(k); heldLocal.add(k); }
    for (const [k, item] of remote) {
        if (neverSynced(item.path)) continue;
        if (item.symlink || isIgnored(item.path, item.dir)) { held.add(k); heldRemote.add(k); }
        else R.set(k, item);
    }
    const heldMemo = new Map();
    const isHeld = (k) => {
        if (!k) return false;
        let v = heldMemo.get(k);
        if (v === undefined) heldMemo.set(k, v = held.has(k) || isHeld(parentOf(k)));
        return v;
    };
    for (const k of [...L.keys()]) if (isHeld(k)) { L.delete(k); heldLocal.add(k); }
    for (const k of [...R.keys()]) if (isHeld(k)) { R.delete(k); heldRemote.add(k); }

    const forget = [], adopt = [];
    const B = new Map();
    for (const [k, item] of base) {
        if (waiting.has(k)) continue;
        // Ignoring something must never delete it: only the memory of it goes
        if (isHeld(k) || neverSynced(item.path) || isIgnored(item.path, item.dir)) forget.push(k);
        else B.set(k, item);
    }

    const at = (map, k) => map.get(k) ?? NONE;
    const all = [...new Set([...L.keys(), ...R.keys(), ...B.keys()])].sort();
    const keys = { L: [...L.keys()].sort(), R: [...R.keys()].sort(), B: [...B.keys()].sort() };
    const heldSorted = { L: [...heldLocal].sort(), R: [...heldRemote].sort() };
    const taken = new Set([...all, ...held, ...heldLocal, ...heldRemote]);

    const actions = { rename: [], replace: [], mkdir: [], move: [], transfer: [], spelling: [], remove: [] };
    const done = new Set();
    let conflicts = 0;

    function freeName(path) {
        for (let n = 1; ; n++) {
            const name = copyName(path, n);
            if (!taken.has(key(name)) && !below(all, key(name)).length && !isTaken(name)) { taken.add(key(name)); return name; }
        }
    }
    const filesIn = (map, sorted, k) => at(map, k).dir ? below(sorted, k).filter((c) => !map.get(c).dir).length : 1;
    const create = (side, item) => {
        const away = side === "L" ? "upload" : "download";
        if (item.dir) actions.mkdir.push({ do: side === "L" ? "mkdirRemote" : "mkdirLocal", path: item.path });
        else actions.transfer.push({ do: away, path: item.path, hash: item.hash, size: item.size, replaces: null });
    };

    // ---- A file on one side, a folder on the other ----
    const unchanged = (map, sorted, k) => {
        if (!same(at(map, k), at(B, k))) return false;
        const now = below(sorted, k), then = below(keys.B, k);
        return now.length === then.length && now.every((c) => B.has(c) && same(map.get(c), B.get(c)));
    };
    for (const k of all) {
        const l = at(L, k), r = at(R, k);
        if (done.has(k) || l.none || r.none || l.dir === r.dir) continue;
        const within = { L: below(keys.L, k), R: below(keys.R, k) };
        for (const c of [k, ...within.L, ...within.R]) done.add(c);
        for (const c of below(keys.B, k)) if (!done.has(c)) { done.add(c); forget.push(c); }
        const tooMany = (n) => n > limits.files;
        if (unchanged(L, keys.L, k) && !below(heldSorted.L, k).length && !tooMany(within.L.length)) {
            actions.replace.push({ do: "trashLocal", path: l.path, dir: l.dir, files: filesIn(L, keys.L, k) });
            for (const c of [k, ...within.R]) create("R", R.get(c));
        }
        else if (unchanged(R, keys.R, k) && !below(heldSorted.R, k).length && !tooMany(within.R.length)) {
            actions.replace.push({ do: "deleteRemote", path: r.path, dir: r.dir, files: filesIn(R, keys.R, k), rev: r.rev });
            for (const c of [k, ...within.L]) create("L", L.get(c));
        }
        else {
            // Both changed: the local one gets a new name, then each side gets what it misses
            const to = freeName(l.path);
            conflicts++;
            actions.rename.push({ do: "renameLocal", from: l.path, to, dir: l.dir });
            for (const c of [k, ...within.L]) create("L", { ...L.get(c), path: to + inside(L.get(c).path, l.path) });
            for (const c of [k, ...within.R]) create("R", R.get(c));
        }
    }

    // ---- Everything else, deepest first, so a folder knows what stays inside it ----
    const verdict = new Map(); // key -> "upload" | "download" | "mkdirRemote" | "mkdirLocal" | "deleteRemote" | "trashLocal"
    const stays = new Set();   // folders that still hold something afterwards
    const keepParent = (k) => { for (let p = parentOf(k); p && !stays.has(p); p = parentOf(p)) stays.add(p); };
    for (const k of [...heldLocal, ...heldRemote]) keepParent(k);
    for (const k of done) if (!at(L, k).none || !at(R, k).none) keepParent(k);

    for (let i = all.length - 1; i >= 0; i--) {
        const k = all[i];
        if (done.has(k)) continue;
        const l = at(L, k), r = at(R, k), b = at(B, k);
        if (l.none && r.none) { forget.push(k); continue; }
        if (!l.none && !r.none) {
            keepParent(k);
            const equal = l.hash === r.hash, conflict = !equal && !same(r, b) && !same(l, b);
            if (spelling(l.path) !== spelling(r.path) && !conflict) {
                // A difference in capitals counts as a rename by whoever changed it; Dropbox wins a tie
                const mine = !b.none && spelling(b.path) === spelling(r.path);
                const [from, to] = mine ? [r.path, l.path] : [l.path, r.path];
                actions.spelling.push({ do: mine ? "moveRemote" : "moveLocal", from, to: from.slice(0, from.length - nameOf(from).length) + nameOf(to), dir: l.dir });
            }
            else if (equal && (!same(l, b) || spelling(b.path) !== spelling(r.path))) adopt.push(k);
            if (equal) continue;
            if (same(r, b)) verdict.set(k, "upload");
            else if (same(l, b)) verdict.set(k, "download");
            else {
                const to = freeName(l.path);
                conflicts++;
                actions.rename.push({ do: "renameLocal", from: l.path, to, dir: false });
                create("L", { ...l, path: to });
                create("R", r);
            }
            continue;
        }
        // On one side only
        const side = l.none ? "R" : "L", item = l.none ? r : l;
        const gone = same(item, b) && !(item.dir && stays.has(k));
        if (gone) verdict.set(k, side === "L" ? "trashLocal" : "deleteRemote");
        else {
            verdict.set(k, (item.dir ? "mkdir" : "") + (side === "L" ? (item.dir ? "Remote" : "upload") : (item.dir ? "Local" : "download")));
            keepParent(k);
        }
    }

    // ---- Renames and moves: a deletion and a new file with the same content ----
    const findMoves = (removeWord, createWord, mkdirWord, moveWord, gone, sortedGone, fresh, sortedFresh) => {
        const createdByHash = new Map();
        for (const [k, v] of verdict) {
            const item = fresh.get(k);
            if (v !== createWord || gone.has(k) || !item.size) continue;
            if (!createdByHash.has(item.hash)) createdByHash.set(item.hash, []);
            createdByHash.get(item.hash).push(k);
        }
        if (!createdByHash.size) return;
        const removed = [...verdict].filter(([, v]) => v === removeWord).map(([k]) => k).sort();
        // Whole folders first
        for (const a of removed) {
            if (verdict.get(a) !== removeWord || !gone.get(a).dir) continue;
            const content = below(sortedGone, a);
            const sample = content.find((c) => !gone.get(c).dir && gone.get(c).size);
            if (!sample) continue;
            const rel = sample.slice(a.length);
            for (const candidate of (createdByHash.get(gone.get(sample).hash) ?? []).slice(0, 50)) {
                if (!candidate.endsWith(rel)) continue;
                const b = candidate.slice(0, -rel.length);
                if (!b || verdict.get(b) !== mkdirWord || gone.has(b)) continue;
                const pairs = [a, ...content].map((c) => [c, b + c.slice(a.length)]);
                if (!pairs.every(([from, to]) => [createWord, mkdirWord].includes(verdict.get(to)) && !gone.has(to) && same(gone.get(from), at(fresh, to))
                    && (from === a || spelling(gone.get(from).path) === spelling(fresh.get(to).path)))) continue;
                actions.move.push({ do: moveWord, from: gone.get(a).path, to: fresh.get(b).path, dir: true });
                for (const [from, to] of pairs) { verdict.delete(from); verdict.delete(to); }
                break;
            }
        }
        for (const a of removed) {
            const item = gone.get(a);
            if (verdict.get(a) !== removeWord || item.dir || !item.size) continue;
            const options = (createdByHash.get(item.hash) ?? []).filter((k) => verdict.get(k) === createWord);
            const to = options.find((k) => nameOf(k) === nameOf(a)) ?? options[0];
            if (!to) continue;
            actions.move.push({ do: moveWord, from: item.path, to: fresh.get(to).path, dir: false });
            verdict.delete(a);
            verdict.delete(to);
        }
    };
    findMoves("deleteRemote", "upload", "mkdirRemote", "moveRemote", R, keys.R, L, keys.L);
    findMoves("trashLocal", "download", "mkdirLocal", "moveLocal", L, keys.L, R, keys.R);

    // ---- Verdicts to actions. A deleted folder is one action, not one per file ----
    const removals = { deleteRemote: 0, trashLocal: 0 };
    for (const [k, v] of verdict) {
        const l = at(L, k), r = at(R, k);
        if (v === "upload") actions.transfer.push({ do: v, path: r.none ? l.path : r.path, from: l.path, hash: l.hash, size: l.size, replaces: r.none ? null : r.rev ?? r.hash });
        else if (v === "download") actions.transfer.push({ do: v, path: l.none ? r.path : l.path, from: r.path, hash: r.hash, size: r.size, replaces: l.none ? null : l.hash });
        else if (v.startsWith("mkdir")) actions.mkdir.push({ do: v, path: (l.none ? r : l).path });
        else {
            const item = l.none ? r : l;
            if (!item.dir) removals[v]++;
            if (verdict.get(parentOf(k)) === v) continue;
            const [map, sorted] = v === "deleteRemote" ? [R, keys.R] : [L, keys.L];
            // Files moved out of the folder first are not deleted with it
            const files = item.dir ? below(sorted, k).filter((c) => !map.get(c).dir && verdict.get(c) === v).length : 1;
            actions.remove.push({ do: v, path: item.path, dir: item.dir, files, rev: item.dir ? null : item.rev });
        }
    }

    // ---- Too many deletions at once wait for a yes ----
    if (baseFiles === undefined) { baseFiles = 0; for (const item of B.values()) if (!item.dir) baseFiles++; }
    const ask = [];
    for (const side of Object.keys(removals)) {
        const n = removals[side];
        if (n > limits.files || (n > limits.always && n > limits.share * baseFiles)) {
            ask.push({ side, files: n, actions: actions.remove.filter((a) => a.do === side) });
            actions.remove = actions.remove.filter((a) => a.do !== side);
        }
    }

    const target = (a) => key(a.path ?? a.to);
    const byPath = (a, b) => (target(a) < target(b) ? -1 : 1); // puts a folder before what's inside it
    // A folder can arrive by being made or by being moved, so these two are ordered together
    const arrive = [...actions.mkdir, ...actions.move].sort(byPath);
    for (const list of ["transfer", "spelling", "remove", "replace"]) actions[list].sort(byPath);
    return {
        // Renames make room, replacements clear the way, folders come before what goes in them,
        // capital-only renames follow the upload they may belong to, and deletions come last
        actions: [...actions.rename, ...actions.replace, ...arrive, ...actions.transfer, ...actions.spelling, ...actions.remove],
        adopt, forget, ask, clashes, conflicts,
        stats: { local: L.size, remote: R.size, heldLocal: heldLocal.size, heldRemote: heldRemote.size },
    };
}

// ---- Looking at only a part ----
// Turns changed paths into the folders and files that must be looked at completely. A folder that isn't there on
// one of the sides can only be judged as a whole, so then the highest such folder is taken.
// isDir(path) -> [here, in Dropbox, in the base]: is it a folder there?
function scope(paths, isDir) {
    const everywhere = new Map();
    const roots = new Map();
    for (const path of paths) {
        const parts = path.split("/");
        let root = path;
        for (let n = 1; n < parts.length; n++) {
            const above = parts.slice(0, n).join("/"), k = key(above);
            if (!everywhere.has(k)) everywhere.set(k, isDir(above).every(Boolean));
            if (!everywhere.get(k)) { root = above; break; }
        }
        roots.set(key(root), root);
    }
    for (const k of [...roots.keys()]) for (let p = parentOf(k); p; p = parentOf(p)) if (roots.has(p)) { roots.delete(k); break; }
    // The folders above, the same on both sides, that the parts hang in
    const above = new Map();
    for (const root of roots.values()) for (let p = parentOf(root); p; p = parentOf(p)) above.set(key(p), p);
    return { roots: [...roots.values()], above: [...above.values()] };
}

module.exports = { plan, scope, LIMITS };
