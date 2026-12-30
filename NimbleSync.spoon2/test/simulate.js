"use strict";
// A pretend Mac and a pretend Dropbox. Carries out a plan the way the real thing would, but refuses anything unsafe.
const assert = require("node:assert");
const { key } = require("../paths.js");
const { plan, scope } = require("../plan.js");

const isIgnored = (path) => path.split("/").includes("ign");
const copyName = (path, n) => {
    const slash = path.lastIndexOf("/") + 1, dot = path.lastIndexOf(".");
    const cut = dot > slash ? dot : path.length;
    return `${path.slice(0, cut)} (copy ${n})${path.slice(cut)}`;
};
const parent = (path) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const inside = (path, folder) => path.split("/").slice(folder.split("/").length).map((part) => "/" + part).join("");
const last = (path) => path.slice(path.lastIndexOf("/") + 1).normalize("NFC");
const NO_LIMIT = { files: Infinity, share: 1, always: Infinity };

class World {
    // L, R, B: Map of key -> { path, dir, hash, size, rev, link }
    constructor(L, R, B) { this.L = L; this.R = R; this.B = B; }
    clone() { const c = (m) => new Map([...m].map(([k, v]) => [k, { ...v }])); return new World(c(this.L), c(this.R), c(this.B)); }
    plan(options = {}) {
        const local = [...this.L.values()];
        return plan({ base: this.B, local: local.filter((i) => !i.link), links: local.filter((i) => i.link).map((i) => i.path),
            remote: new Map([...this.R].map(([k, i]) => [k, { ...i, symlink: i.link }])), isIgnored, copyName, limits: NO_LIMIT, ...options });
    }
    // The same, but looking only at what changed, as the app does for live changes
    planPart(paths) {
        const { roots, above } = scope(paths, (p) => [this.L, this.R, this.B].map((m) => { const i = m.get(key(p)); return !!i?.dir && !i.link; }));
        const cut = (map) => {
            const out = new Map();
            for (const p of above) if (map.has(key(p))) out.set(key(p), { ...this.R.get(key(p)) });
            for (const r of roots) for (const k of this.tree(map, key(r))) out.set(k, map.get(k));
            return out;
        };
        const local = [...cut(this.L).values()];
        return plan({ base: cut(this.B), local: local.filter((i) => !i.link), links: local.filter((i) => i.link).map((i) => i.path),
            remote: new Map([...cut(this.R)].map(([k, i]) => [k, { ...i, symlink: i.link }])), isIgnored, copyName, limits: NO_LIMIT, part: true,
            baseFiles: this.B.size, isTaken: (p) => this.L.has(key(p)) || this.R.has(key(p)) });
    }
    tree(map, k) { return [...map.keys()].filter((c) => c === k || c.startsWith(k + "/")); }
    needParent(map, path) { const p = parent(path); if (p) assert(map.get(key(p))?.dir, `no folder for ${path}`); }
    remember(k) {
        const l = this.L.get(k), r = this.R.get(k);
        if (l && r && !l.link && !r.link && !isIgnored(r.path) && l.dir === r.dir && l.hash === r.hash) this.B.set(k, { ...r });
    }
    remove(map, path) {
        const k = key(path);
        assert(map.has(k), `nothing to delete at ${path}`);
        for (const c of this.tree(map, k)) {
            const item = map.get(c), b = this.B.get(c);
            assert(!item.link && !isIgnored(item.path), `would delete held item ${item.path}`);
            assert(b && b.dir === item.dir && b.hash === item.hash, `would delete unsynced ${item.path}`);
            map.delete(c);
        }
        for (const c of this.tree(this.B, k)) this.B.delete(c);
    }
    move(map, from, to) {
        const a = key(from), b = key(to);
        assert(map.has(a), `nothing to move at ${from}`);
        this.needParent(map, to);
        if (a !== b) assert(!map.has(b), `move would overwrite ${to}`);
        const items = this.tree(map, a).map((c) => [c, map.get(c)]);
        for (const [c] of items) { map.delete(c); if (a !== b) this.B.delete(c); }
        for (const [c, item] of items) map.set(b + c.slice(a.length), { ...item, path: to + inside(item.path, from) });
        for (const [c] of items) this.remember(b + c.slice(a.length));
    }
    run(result) {
        const { L, R, B } = this;
        for (const a of result.actions) {
            if (a.do === "renameLocal") {
                assert(!L.has(key(a.to)) && !R.has(key(a.to)), `name taken: ${a.to}`);
                this.move(L, a.from, a.to);
            }
            else if (a.do === "trashLocal") this.remove(L, a.path);
            else if (a.do === "deleteRemote") this.remove(R, a.path);
            else if (a.do === "moveLocal") this.move(L, a.from, a.to);
            else if (a.do === "moveRemote") this.move(R, a.from, a.to);
            else if (a.do === "mkdirLocal" || a.do === "mkdirRemote") {
                const map = a.do === "mkdirLocal" ? L : R;
                this.needParent(map, a.path);
                assert(!map.has(key(a.path)), `folder exists: ${a.path}`);
                map.set(key(a.path), { path: a.path, dir: true, hash: null });
                this.remember(key(a.path));
            }
            else if (a.do === "upload" || a.do === "download") {
                const [src, dst] = a.do === "upload" ? [L, R] : [R, L], k = key(a.path);
                assert.equal(src.get(k)?.hash, a.hash, `source changed: ${a.path}`);
                this.needParent(dst, a.path);
                const old = dst.get(k);
                if (a.replaces === null) assert(!old, `${a.do} would overwrite ${a.path}`);
                else {
                    assert.equal(a.do === "upload" ? old.rev ?? old.hash : old.hash, a.replaces);
                    const b = B.get(k);
                    assert(b && b.hash === old.hash, `${a.do} would lose a change in ${a.path}`);
                }
                dst.set(k, { path: old?.path ?? a.path, dir: false, hash: a.hash, size: a.size, rev: a.do === "upload" ? undefined : old?.rev });
                this.remember(k);
            }
            else assert.fail(`unknown action ${a.do}`);
        }
        for (const k of result.adopt) { const l = L.get(k), r = R.get(k); assert(l && r && l.hash === r.hash && l.dir === r.dir); this.remember(k); }
        for (const k of result.forget) B.delete(k);
        return this;
    }
}

// Everything that must be true after a sync, given how things were before it
function verify(before, after) {
    const held = (map, k) => { for (let p = k; p; p = parent(p)) { const i = map.get(p); if (i && (i.link || isIgnored(i.path))) return true; } return false; };
    const seen = (w, map) => new Map([...map].filter(([k]) => !held(w.L, k) && !held(w.R, k)));
    const l = seen(after, after.L), r = seen(after, after.R);
    assert.deepEqual([...l.keys()].sort(), [...r.keys()].sort(), "the two sides differ");
    for (const [k, i] of l) {
        assert(i.dir === r.get(k).dir && i.hash === r.get(k).hash, `different content at ${k}`);
        assert.equal(last(i.path), last(r.get(k).path), `different spelling at ${k}`);
        assert(after.B.has(k), `not remembered: ${k}`);
    }
    for (const k of after.B.keys()) assert(l.has(k), `remembers something gone: ${k}`);
    // Every new or changed file survives on both sides
    for (const side of ["L", "R"]) {
        for (const [k, i] of seen(before, before[side])) {
            const b = before.B.get(k);
            if (i.dir || (b && !b.dir && b.hash === i.hash)) continue;
            assert([...after.L.values()].some((x) => x.hash === i.hash) && [...after.R.values()].some((x) => x.hash === i.hash), `lost ${i.path}`);
        }
        const heldBefore = [...before[side]].filter(([, i]) => i.link || isIgnored(i.path)).length;
        assert.equal([...after[side]].filter(([, i]) => i.link || isIgnored(i.path)).length, heldBefore, "a held item was touched");
    }
    const again = after.plan();
    assert.deepEqual([again.actions, again.adopt, again.forget], [[], [], []], "a second sync still wants something");
}

// What a file watcher would report: the highest path of everything that came, went or changed
function changes(before, after) {
    const out = new Map();
    for (const side of ["L", "R"]) {
        const a = before[side], b = after[side];
        const differs = (k) => { const x = a.get(k), y = b.get(k); return !x || !y || x.path !== y.path || x.dir !== y.dir || x.hash !== y.hash || !x.link !== !y.link || x.rev !== y.rev; };
        for (const k of new Set([...a.keys(), ...b.keys()])) {
            if (!differs(k)) continue;
            const p = parent(k);
            if (p && ((a.has(k) && !b.has(k) && !b.has(p)) || (b.has(k) && !a.has(k) && !a.has(p)))) continue; // came or went with its folder
            out.set(k, (b.get(k) ?? a.get(k)).path);
        }
    }
    return [...out.values()];
}

module.exports = { World, changes, verify, inside, isIgnored, copyName, parent, NO_LIMIT };
