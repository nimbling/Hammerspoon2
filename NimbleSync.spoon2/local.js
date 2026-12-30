"use strict";
// Lists and hashes local files, in other processes so Hammerspoon stays responsive.
// A hash is kept with the file's size, times and inode; while those stay the same it isn't read again.
const { key, neverSynced } = require("./paths.js");
const rclone = () => ["/opt/homebrew/bin/rclone", "/usr/local/bin/rclone"].find((p) => hs.fs.exists(p)); // looked up each time: it may be installed later
const QUIET = 2; // seconds a file must be left alone before it counts as finished
let scans = 0;
const quote = (s) => `'${s.replace(/'/g, "'\\''")}'`;
const isThere = (full) => hs.fs.exists(full) || hs.fs.isSymlink(full);

// Hashes files by reading them. Gives a Map of path -> { hash, mtime }; a file that is gone by now is missing from it
async function hashFiles(root, stateDir, paths) {
    const program = rclone();
    if (!program) throw new Error("rclone is not installed: brew install rclone");
    const out = new Map();
    if (!paths.length) return out;
    const id = `${Date.now()}-${++scans}`; // these can overlap, so each has its own files
    const list = `${stateDir}/scan-${id}.txt`, json = `${stateDir}/scan-${id}.json`;
    try {
        hs.fs.write(list, paths.join("\n") + "\n");
        await hs.task.runAsync("/bin/sh", ["-c", `${quote(program)} lsjson -R --files-only --hash --hash-type dropbox --no-mimetype --skip-links --config /dev/null --files-from-raw ${quote(list)} ${quote(root)} > ${quote(json)}`]);
        for (const f of JSON.parse(hs.fs.read(json))) out.set(f.Path, { hash: f.Hashes?.dropbox ?? null, mtime: f.ModTime });
        return out;
    }
    finally { for (const file of [list, json]) if (hs.fs.exists(file)) hs.fs.deletePath(file); }
}

// The disk ignores capitals, so asking for "a" also finds "A". Looks up how the name is really written
function realNames(root, paths) {
    const folders = new Map(), found = new Map();
    for (const path of paths) {
        const cut = path.lastIndexOf("/"), folder = path.slice(0, Math.max(0, cut));
        if (!folders.has(folder)) folders.set(folder, new Map((hs.fs.list(folder ? `${root}/${folder}` : root) ?? []).map((n) => [key(n), n])));
        const name = folders.get(folder).get(key(path.slice(cut + 1)));
        if (name !== undefined) found.set(key(path), folder ? `${folder}/${name}` : name);
    }
    return [...found.values()];
}

// parts: the folders and files to look at, or null for everything
// cache: { get(path), put(list) } for hashes. skipHash(path, isDir): true for what is never synced anyway
// reread: don't trust the cache
async function scan(root, stateDir, { parts = null, cache = null, skipHash = () => false, reread = false } = {}) {
    if (!hs.fs.isDirectory(root)) throw new Error(`Folder not found: ${root}`);
    const items = [], links = [], unfinished = [], hidden = [];
    const targets = parts ? realNames(root, parts).map((p) => `${root}/${p}`) : [root];
    if (!targets.length) return { items, links, unfinished, hidden, read: 0 };

    const id = `${Date.now()}-${++scans}`, listing = `${stateDir}/scan-${id}.stat`, names = `${stateDir}/scan-${id}.names`;
    let text;
    try {
        hs.fs.write(names, targets.join("\0") + "\0");
        // Type and details come from one look at each item, so nothing can fall between two lists
        const { stdout, stderr } = await hs.task.runAsync("/bin/bash", ["-c", `set -o pipefail; /usr/bin/xargs -0 -J % /usr/bin/find % -print0 < ${quote(names)} | /usr/bin/xargs -0 /usr/bin/stat -f '%HT%t%i%t%z%t%Fm%t%Fc%t%N' > ${quote(listing)}; echo $?`],
            { environment: { PATH: "/usr/bin:/bin", LC_ALL: "C" } });
        // Something that vanished meanwhile is fine: it really is gone. Anything else leaves gaps that would read as deletions
        const errors = stderr.split("\n").filter((l) => l.trim() && !/No such file or directory$/.test(l));
        if (errors.length || (stdout.trim() !== "0" && !stderr.trim())) throw new Error(`Could not read everything in ${root}: ${errors[0] ?? "unknown error"}`);
        text = hs.fs.read(listing) ?? "";
    }
    finally { for (const file of [listing, names]) if (hs.fs.exists(file)) hs.fs.deletePath(file); }

    const now = Date.now() / 1000, toRead = [];
    for (const row of text.split(/\n(?=[A-Z][A-Za-z ]+\t\d+\t\d+\t)/)) { // a name can hold a line break itself
        const m = row.match(/^([A-Za-z ]+)\t(\d+)\t(\d+)\t([-\d.]+)\t([-\d.]+)\t([\s\S]*?)\n?$/);
        if (!m) { if (row.trim()) throw new Error(`Could not understand the file list: ${row.slice(0, 80)}`); continue; }
        const [, type, inode, size, mtime, ctime, full] = m;
        const path = full.slice(root.length + 1);
        if (!path || neverSynced(path)) continue;
        if (type === "Directory") items.push({ path, dir: true, size: null, hash: null });
        else if (type === "Symbolic Link") links.push(path);
        else if (type === "Regular File") {
            const item = { path, dir: false, size: Number(size), mtime, hash: null };
            if (skipHash(path, false)) { items.push(item); continue; }
            if (path.includes("\n")) { hidden.push(path); continue; } // can't be passed on safely
            const stamp = `${inode} ${size} ${mtime} ${ctime}`, known = reread ? null : cache?.get(path);
            if (known?.stamp === stamp) { item.hash = known.hash; items.push(item); }
            else if (now - Math.max(Number(mtime) <= now ? Number(mtime) : 0, Number(ctime)) < QUIET) unfinished.push(path);
            else toRead.push({ item, stamp });
        }
        else hidden.push(path); // sockets and such
    }
    const hashes = await hashFiles(root, stateDir, toRead.map((x) => x.item.path)), fresh = [];
    for (const { item, stamp } of toRead) {
        const seen = hashes.get(item.path);
        if (!seen?.hash) { if (isThere(`${root}/${item.path}`)) unfinished.push(item.path); continue; }
        item.hash = seen.hash;
        items.push(item);
        fresh.push({ path: item.path, stamp, hash: seen.hash });
    }
    cache?.put(fresh);
    // links: exist but are never synced. unfinished: being written, look again soon. hidden: can't be synced
    return { items, links, unfinished, hidden, read: toRead.length };
}

module.exports = { rclone, scan, hashFiles, isThere, QUIET };
