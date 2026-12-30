"use strict";
const assert = require("node:assert");
const { key } = require("../paths.js");
const { World, changes, verify, inside, parent } = require("./simulate.js");

// "a/b=1" is a file with content 1, "a/" a folder, "a/l@" a link. Parent folders are added
function tree(text) {
    const map = new Map();
    const add = (path, item) => { const p = parent(path); if (p && !map.has(key(p))) add(p, { dir: true, hash: null }); map.set(key(path), { path, ...item }); };
    for (const part of text.split(",").map((s) => s.trim()).filter(Boolean)) {
        const [path, hash] = part.split("=");
        if (hash !== undefined) add(path, { dir: false, hash, size: hash === "0" ? 0 : 10, rev: "r" + hash });
        else if (path.endsWith("@")) add(path.slice(0, -1), { dir: false, hash: null, link: true });
        else add(path.replace(/\/$/, ""), { dir: true, hash: null });
    }
    return map;
}
const show = (a) => a.from && a.to ? `${a.do} ${a.from} > ${a.to}` : `${a.do} ${a.path}`;

function check(name, base, local, remote, expected, options) {
    const w = new World(tree(local), tree(remote), tree(base)), before = w.clone();
    const result = w.plan(options);
    try {
        // Order is checked by carrying it out: the simulator refuses a step that comes too early
        assert.deepEqual(result.actions.map(show).sort(), [...expected].sort());
        if (!options) verify(before, w.run(result));
    }
    catch (e) { e.message = `${name}: ${e.message}`; throw e; }
    return result;
}

// Names follow Maestral's integration tests where they cover the same case
check("nothing changed", "a=1, d/", "a=1, d/", "a=1, d/", []);
check("first sync, equal content", "", "a=1, d/b=2", "a=1, d/b=2", []);
check("first sync, different content", "", "a=1", "a=2", ["renameLocal a > a (copy 1)", "upload a (copy 1)", "download a"]);
check("file created here", "", "d/a=1", "", ["mkdirRemote d", "upload d/a"]);
check("file created there", "", "", "d/a=1", ["mkdirLocal d", "download d/a"]);
check("changed here", "a=1", "a=2", "a=1", ["upload a"]);
check("changed there", "a=1", "a=1", "a=2", ["download a"]);
check("changed on both, equally", "a=1", "a=2", "a=2", []);
check("file conflict", "a.txt=1", "a.txt=2", "a.txt=3", ["renameLocal a.txt > a (copy 1).txt", "upload a (copy 1).txt", "download a.txt"]);
check("conflict name already taken", "a=1, a (copy 1)=9", "a=2, a (copy 1)=9", "a=3, a (copy 1)=9", ["renameLocal a > a (copy 2)", "upload a (copy 2)", "download a"]);
check("deleted here", "a=1, b=2", "b=2", "a=1, b=2", ["deleteRemote a"]);
check("deleted there", "a=1, b=2", "a=1, b=2", "b=2", ["trashLocal a"]);
check("deleted on both", "a=1, b=2", "b=2", "b=2", []);
check("deleted here, changed there", "a=1, b=2", "b=2", "a=3, b=2", ["download a"]);
check("changed here, deleted there", "a=1, b=2", "a=3, b=2", "b=2", ["upload a"]);

check("folder deleted here", "d/a=1, d/e/b=2, x=3", "x=3", "d/a=1, d/e/b=2, x=3", ["deleteRemote d"]);
check("folder deleted there, new file here", "d/a=1, d/e/b=2, x=3", "d/a=1, d/e/b=2, d/n=4, x=3", "x=3", ["mkdirRemote d", "upload d/n", "trashLocal d/a", "trashLocal d/e"]);
check("folder deleted here, file changed there", "d/a=1, d/b=2, x=3", "x=3", "d/a=1, d/b=5, x=3", ["mkdirLocal d", "download d/b", "deleteRemote d/a"]);
check("empty folder deleted", "d/, x=1", "x=1", "d/, x=1", ["deleteRemote d"]);

check("file moved here", "a=1, d/", "d/a=1", "a=1, d/", ["moveRemote a > d/a"]);
check("file moved there", "a=1, d/", "a=1, d/", "d/b=1", ["moveLocal a > d/b"]);
check("folder renamed here", "d/a=1, d/e/b=2, d/z/", "n/a=1, n/e/b=2, n/z/", "d/a=1, d/e/b=2, d/z/", ["moveRemote d > n"]);
check("folder renamed there, plus a new file", "d/a=1, d/b=2", "d/a=1, d/b=2", "n/a=1, n/b=2, n/c=3", ["moveLocal d > n", "download n/c"]);
check("folder renamed here, file changed there", "d/a=1, d/b=2", "n/a=1, n/b=2", "d/a=1, d/b=5", ["mkdirLocal d", "mkdirRemote n", "moveRemote d/a > n/a", "upload n/b", "download d/b"]);
check("empty files are not matched as moves", "a=0, x=1", "b=0, x=1", "a=0, x=1", ["upload b", "deleteRemote a"]);
check("moved into a new folder", "a=1, x=2", "n/m/a=1, x=2", "a=1, x=2", ["mkdirRemote n", "mkdirRemote n/m", "moveRemote a > n/m/a"]);

check("case change here", "d/Aa=1", "d/aA=1", "d/Aa=1", ["moveRemote d/Aa > d/aA"]);
check("case change there", "D/a=1", "D/a=1", "d/a=1", ["moveLocal D > d"]);
check("same accent, stored differently", "caf\u00e9=1", "cafe\u0301=1", "caf\u00e9=1", []);
check("same accent, changed here", "caf\u00e9=1", "cafe\u0301=2", "caf\u00e9=1", ["upload caf\u00e9"]);

check("file replaced by folder there", "a=1, x=2", "a=1, x=2", "a/b=3, x=2", ["trashLocal a", "mkdirLocal a", "download a/b"]);
check("file replaced by folder there, changed here", "a=1", "a=5", "a/b=3", ["renameLocal a > a (copy 1)", "mkdirLocal a", "upload a (copy 1)", "download a/b"]);
check("folder replaced by file there", "a/b=1, x=2", "a/b=1, x=2", "a=3, x=2", ["trashLocal a", "download a"]);
check("folder replaced by file there, changed here", "a/b=1", "a/b=1, a/c=4", "a=3", ["renameLocal a > a (copy 1)", "mkdirRemote a (copy 1)", "upload a (copy 1)/b", "upload a (copy 1)/c", "download a"]);
check("folder replaced by file here", "a/b=1, x=2", "a=3, x=2", "a/b=1, x=2", ["deleteRemote a", "upload a"]);
check("folder replaced by file here, changed there", "a/b=1", "a=3", "a/b=5", ["renameLocal a > a (copy 1)", "mkdirLocal a", "upload a (copy 1)", "download a/b"]);

// Left alone
check("newly ignored is not deleted", "ign/a=1, x=1", "ign/a=1, x=1", "ign/a=1, x=1", []);
check("ignored, deleted here", "ign=1, x=1", "x=1", "ign=1, x=1", []);
check("folder deleted there holds an ignored file here", "d/a=1, x=1", "d/a=1, d/ign=7, x=1", "x=1", ["mkdirRemote d", "trashLocal d/a"]);
check("file became a link here", "a=1, x=1", "a@, x=1", "a=1, x=1", []);
check("folder became a link here", "d/a=1, x=1", "d@, x=1", "d/a=1, x=1", []);
check("folder with a link here, deleted there", "d/a=1, x=1", "d/a=1, d/l@, x=1", "x=1", ["mkdirRemote d", "trashLocal d/a"]);
check("link in Dropbox", "x=1", "x=1", "x=1, l@", []);

// Safety stops
const many = (n) => Array.from({ length: n }, (_, i) => `d/f${i}=${i + 1}`).join(", ");
assert.throws(() => check("folder missing", many(20), "", many(20), [], { limits: undefined }), /missing/);
assert.throws(() => check("Dropbox empty", many(20), many(20), "", [], { limits: undefined }), /empty/);
check("last file deleted", "a=1", "", "a=1", ["deleteRemote a"], { limits: undefined });
let r = check("mass deletion waits, the rest goes on", many(150) + ", x=1", "x=2", many(150) + ", x=1", ["upload x"], { limits: undefined });
assert.deepEqual([r.ask.length, r.ask[0].side, r.ask[0].files, r.ask[0].actions.length], [1, "deleteRemote", 150, 1]);
r = check("small folder emptied is fine", "a=1, b=2, c=3", "a=1", "a=1, b=2, c=3", ["deleteRemote b", "deleteRemote c"], { limits: undefined });
r = check("large folder renamed doesn't ask", many(150) + ", x=1", many(150).replace(/d\//g, "e/") + ", x=1", many(150) + ", x=1", ["moveRemote d > e"], { limits: undefined });
assert.equal(r.ask.length, 0);
r = new World(new Map([["a\u0301", { path: "\u00e1", dir: false, hash: "1", size: 1 }], ["other", { path: "a\u0301", dir: false, hash: "2", size: 1 }]]), tree("x=1"), tree("")).plan();
assert.equal(r.clashes.length, 1);
console.log("plan: all cases passed");

// ---- Random histories ----
function random(seed) { return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const NAMES = ["a", "b", "B", "c.txt", "\u00e9", "e\u0301", "d", "D", "ign", "f"];

function mutate(map, rand, isLocal, fresh) {
    const pick = (list) => list[Math.floor(rand() * list.length)];
    const dirs = ["", ...[...map.values()].filter((i) => i.dir).map((i) => i.path)];
    const items = [...map.values()];
    const under = (path) => [...map.keys()].filter((k) => k === key(path) || k.startsWith(key(path) + "/"));
    const remove = (path) => { for (const k of under(path)) map.delete(k); };
    const newPath = () => { const d = pick(dirs); return (d ? d + "/" : "") + pick(NAMES); };
    const file = (path) => ({ path, dir: false, ...(rand() < 0.1 ? { hash: "0", size: 0 } : { hash: rand() < 0.2 && items.some((i) => i.size) ? pick(items.filter((i) => i.size)).hash : fresh(), size: 5 }), rev: "r" + Math.floor(rand() * 1e9) });
    const what = rand();
    if (what < 0.3 || !items.length) { const p = newPath(); if (!map.has(key(p))) map.set(key(p), file(p)); }
    else if (what < 0.45) { const i = pick(items); if (!i.dir && !i.link) map.set(key(i.path), file(i.path)); }
    else if (what < 0.6) remove(pick(items).path);
    else if (what < 0.7) { const p = newPath(); if (!map.has(key(p))) map.set(key(p), { path: p, dir: true, hash: null }); }
    else if (what < 0.9) {
        const i = pick(items), to = newPath(), k = key(i.path);
        if (key(to).startsWith(k + "/") || (map.has(key(to)) && key(to) !== k)) return;
        const moved = under(i.path).map((c) => map.get(c));
        remove(i.path);
        for (const m of moved) { const p = to + inside(m.path, i.path); map.set(key(p), { ...m, path: p }); }
    }
    else if (what < 0.96) { const i = pick(items), dir = !i.dir; remove(i.path); map.set(key(i.path), dir ? { path: i.path, dir: true, hash: null } : file(i.path)); }
    else { const i = pick(items); remove(i.path); map.set(key(i.path), { path: i.path, dir: false, hash: null, link: true }); }
}

const rounds = Number(process.argv[2] ?? 20000);
const used = {};
let parts = 0;
for (let seed = 1; seed <= rounds; seed++) {
    const rand = random(seed);
    let n = 0;
    const fresh = () => `h${++n}`;
    const start = new Map();
    for (let i = 0; i < rand() * 14; i++) mutate(start, rand, true, fresh);
    const clone = () => new Map([...start].map(([k, v]) => [k, { ...v }]));
    let w = new World(clone(), clone(), rand() < 0.1 ? new Map() : new Map([...start].filter(([k, i]) => !i.link && !k.split("/").includes("ign"))));
    // Links at the start can't hold remembered items
    let before, synced = null;
    try {
        for (let sync = 0; sync < 3; sync++) {
            for (let i = 0; i < rand() * 6; i++) mutate(w.L, rand, true, fresh);
            for (let i = 0; i < rand() * 6; i++) mutate(w.R, rand, false, fresh);
            if (w.B.size && (!w.L.size || !w.R.size || ![...w.L.values()].some((i) => !i.link))) break;
            before = w.clone();
            // After the first full sync, look only at what changed since
            const part = synced && rand() < 0.8;
            const result = part ? w.planPart(changes(synced, w)) : w.plan();
            parts += part;
            for (const a of result.actions) used[a.do] = (used[a.do] ?? 0) + 1;
            verify(before, w.run(result));
            synced = w.clone();
        }
    }
    catch (e) {
        const list = (m) => [...m.values()].map((i) => i.path + (i.link ? "@" : i.dir ? "/" : "=" + i.hash)).sort().join(", ");
        console.log(`seed ${seed}: ${e.message}\n base   ${list(before.B)}\n local  ${list(before.L)}\n remote ${list(before.R)}`);
        console.log(before.plan().actions.map(show).join("\n"));
        process.exit(1);
    }
}
console.log(`plan: ${rounds} random histories passed, ${parts} syncs looked only at what changed`, used);
