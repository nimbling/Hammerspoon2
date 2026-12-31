"use strict";
// What Dropbox looked like at the saved cursor. Local to this Mac, never inside the synced folder.
const { DatabaseSync } = require("node:sqlite");
const { key } = require("./paths.js");

// prefix: the Dropbox folder that is synced, such as "/Test", or "" for everything. Stored paths are inside it
function openStore(file, prefix = "") {
    const db = new DatabaseSync(file, { timeout: 2000 });
    db.exec(`PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE IF NOT EXISTS remote (key TEXT PRIMARY KEY, path TEXT NOT NULL, dir INTEGER NOT NULL,
            size INTEGER, hash TEXT, rev TEXT, mtime TEXT, symlink INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS base (key TEXT PRIMARY KEY, path TEXT NOT NULL, dir INTEGER NOT NULL,
            size INTEGER, hash TEXT, rev TEXT) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS hashes (path TEXT PRIMARY KEY, stamp TEXT NOT NULL, hash TEXT NOT NULL) WITHOUT ROWID;`);
    const q = {
        get: db.prepare("SELECT value FROM meta WHERE name = ?"),
        set: db.prepare("INSERT OR REPLACE INTO meta VALUES (?, ?)"),
        put: db.prepare("INSERT OR REPLACE INTO remote VALUES (?, ?, ?, ?, ?, ?, ?, ?)"),
        one: db.prepare("SELECT * FROM remote WHERE key = ?"),
        // "0" is the character after "/", so this range is everything inside the folder
        del: db.prepare("DELETE FROM remote WHERE key = ? OR (key >= ? AND key < ?)"),
        all: db.prepare("SELECT * FROM remote"),
        base: db.prepare("SELECT * FROM base"),
        // For the folder window. The first ? is the folder with a slash at the end, or nothing for the top
        inside: db.prepare(`SELECT path FROM remote WHERE key >= ?1 AND key < ?2 AND dir = 1 AND instr(substr(key, length(?1) + 1), '/') = 0`),
        total: db.prepare("SELECT count(*) AS files, coalesce(sum(size), 0) AS size FROM remote WHERE key >= ? AND key < ? AND dir = 0"),
        more: db.prepare("SELECT 1 FROM remote WHERE key >= ? AND key < ? AND dir = 1 LIMIT 1"),
        // Copied straight from the remote table: both sides are equal at this point
        baseTree: db.prepare("SELECT * FROM base WHERE key = ? OR (key >= ? AND key < ?)"),
        baseOne: db.prepare("SELECT * FROM base WHERE key = ?"),
        baseFiles: db.prepare("SELECT count(*) AS n FROM base WHERE dir = 0"),
        hash: db.prepare("SELECT stamp, hash FROM hashes WHERE path = ?"),
        putHash: db.prepare("INSERT OR REPLACE INTO hashes VALUES (?, ?, ?)"),
        tree: db.prepare("SELECT * FROM remote WHERE key = ? OR (key >= ? AND key < ?)"),
        moved: db.prepare(`SELECT count(*) AS n FROM remote r LEFT JOIN base b ON b.key = r.key
            WHERE (r.key = ? OR (r.key >= ? AND r.key < ?)) AND (b.key IS NULL OR b.dir <> r.dir OR b.hash IS NOT r.hash OR r.symlink)`),
        agree: db.prepare("INSERT OR REPLACE INTO base VALUES (?, ?, ?, ?, ?, ?)"),
        forgetTree: db.prepare("DELETE FROM base WHERE key = ? OR (key >= ? AND key < ?)"),
        adopt: db.prepare("INSERT OR REPLACE INTO base SELECT key, path, dir, size, hash, rev FROM remote WHERE key = ?"),
        forget: db.prepare("DELETE FROM base WHERE key = ?"),
        count: db.prepare("SELECT count(*) AS n FROM remote"),
    };
    const get = (name) => q.get.get(name)?.value ?? null;
    const set = (name, value) => q.set.run(name, value);

    function transaction(work) {
        db.exec("BEGIN");
        try { work(); db.exec("COMMIT"); }
        catch (e) { db.exec("ROLLBACK"); throw e; }
    }

    function putAll(entries) {
        for (const e of entries) {
            const path = (e.path_display ?? e.path_lower).slice(prefix.length + 1);
            const k = key(path);
            if (!k) { // the synced folder itself
                if (e[".tag"] === "deleted") db.exec("DELETE FROM remote");
                continue;
            }
            const dir = e[".tag"] === "folder";
            const old = q.one.get(k);
            if (e[".tag"] === "deleted" || (old && !!old.dir !== dir)) q.del.run(k, k + "/", k + "0");
            if (e[".tag"] !== "deleted")
                q.put.run(k, path, dir ? 1 : 0, e.size ?? null, e.content_hash ?? null, e.rev ?? null, e.client_modified ?? null, e.symlink_info ? 1 : 0);
        }
    }
    // Entries and the cursor that produced them are saved together, so a crash can't separate them
    const apply = (page) => transaction(() => { putAll(page.entries); set("cursor", page.cursor); });
    const span = (path) => { const k = key(path); return [k, k + "/", k + "0"]; };

    return {
        get, set, apply,
        // A fresh Dropbox list keeps the base; another account starts without one
        reset: (everything) => transaction(() => db.exec("DELETE FROM remote; DELETE FROM meta WHERE name IN ('cursor', 'complete');" + (everything ? "DELETE FROM base;" : ""))),
        // Another folder on this Mac: forget everything that was about the old one. The list from Dropbox stays
        startOver: () => transaction(() => db.exec("DELETE FROM base; DELETE FROM hashes; DELETE FROM meta WHERE name IN ('off', 'welcomed', 'started', 'paused', 'audit'); INSERT OR REPLACE INTO meta VALUES ('new', '1');")),
        base: () => new Map(q.base.all().map((r) => [r.key, { ...r, dir: !!r.dir }])),
        settle: (adopt, forget) => transaction(() => {
            for (const k of adopt) q.adopt.run(k);
            for (const k of forget) q.forget.run(k);
        }),
        // After an action of our own: what Dropbox answered, and what is now equal on both sides
        put: (entries) => transaction(() => putAll(entries)),
        // Remembers exactly this version, not whatever is in the list by now
        agree: (item) => q.agree.run(key(item.path), item.path, item.dir ? 1 : 0, item.size ?? null, item.hash ?? null, item.rev ?? null),
        // Is this file or folder in Dropbox still as it was when both sides last matched?
        untouched: (path) => q.moved.get(...span(path)).n === 0,
        tree: (path) => q.tree.all(...span(path)).map((r) => ({ ...r, dir: !!r.dir })),
        forgetTree: (path) => q.forgetTree.run(...span(path)),
        total: (path) => { const [, from, to] = span(path), t = q.total.get(from, to); return { files: t.files, size: t.size }; },
        folders: (path) => {
            const [, from, to] = path ? span(path) : ["", "", "\u{10FFFF}"];
            return q.inside.all(from, to).map((r) => {
                const [, a, b] = span(r.path), t = q.total.get(a, b);
                return { path: r.path, name: r.path.slice(r.path.lastIndexOf("/") + 1), files: t.files, size: t.size, more: !!q.more.get(a, b) };
            }).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
        },
        baseTree: (path) => q.baseTree.all(...span(path)).map((r) => ({ ...r, dir: !!r.dir })),
        baseOne: (path) => q.baseOne.get(key(path)) ?? null,
        baseFiles: () => q.baseFiles.get().n,
        hashes: {
            get: (path) => q.hash.get(path) ?? null,
            put: (list) => { if (list.length) transaction(() => { for (const h of list) q.putHash.run(h.path, h.stamp, h.hash); }); },
        },
        one: (path) => q.one.get(key(path)) ?? null,
        all: () => new Map(q.all.all().map((r) => [r.key, { ...r, dir: !!r.dir }])),
        count: () => q.count.get().n,
        close: () => db.close(),
    };
}

module.exports = { openStore };
