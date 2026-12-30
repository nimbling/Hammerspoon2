"use strict";
// Trial run: what would the first sync of a folder with all of Dropbox do? Only reads. Nothing here can write to
// Dropbox or to the folder; the only files it makes are its own database and report.
const { key, parseIgnore } = require("./paths.js");
const { plan } = require("./plan.js");
const { openStore } = require("./store.js");
const { scan, isThere } = require("./local.js");
const { will } = require("./words.js");
const Selection = require("./selection.js");
const dropbox = require("./dropbox.js");
const STATE = `${hs.fs.homeDirectory().replace(/\/$/, "")}/Library/Application Support/NimbleSync`;

async function pull(store) {
    const cursor = store.get("cursor");
    let page = cursor ? await dropbox.call("files/list_folder/continue", { cursor })
        : await dropbox.call("files/list_folder", { path: "", recursive: true, include_deleted: false, limit: 2000 });
    for (;;) {
        store.apply(page);
        if (!page.has_more) return;
        page = await dropbox.call("files/list_folder/continue", { cursor: page.cursor });
    }
}

// off: folders that aren't on this Mac and should stay that way
async function trial({ root, off = [] }) {
    const T = globalThis.nsTrial = { state: "Reading Dropbox", done: false };
    const store = openStore(`${STATE}/trial.db`);
    try {
        const file = `${root}/.mignore`, rules = parseIgnore(hs.fs.exists(file) ? hs.fs.read(file) ?? "" : ""), choice = Selection.make(off);
        const isIgnored = (path, isDir) => rules(path, isDir) || Selection.isOff(choice, path);
        await pull(store);
        T.state = "Reading this Mac";
        const found = await scan(root, STATE, { cache: store.hashes, skipHash: isIgnored });
        await pull(store); // what changed meanwhile
        T.state = "Deciding";
        const remote = store.all();
        // Empty base: the first sync knows nothing about earlier ones, so it can't take anything for a deletion
        const r = plan({ base: new Map(), remote, local: found.items, links: [...found.links, ...found.hidden], unfinished: found.unfinished, isIgnored,
            copyName: (path, n) => `${path} (conflicted copy${n > 1 ? " " + n : ""})`, isTaken: (path) => !!store.one(path) || isThere(`${root}/${path}`) });
        const kinds = {};
        const actions = [...r.actions, ...r.ask.flatMap((a) => a.actions)];
        for (const a of actions) kinds[a.do] = (kinds[a.do] ?? 0) + 1;
        const bytes = (what) => actions.filter((a) => a.do === what).reduce((sum, a) => sum + ((what === "upload" ? found.items.find((i) => i.path === a.path) : remote.get(key(a.path)))?.size ?? 0), 0);
        const list = (title, lines) => lines.length ? `\n${title}: ${lines.length}\n${lines.map((l) => `  ${l}\n`).join("")}` : "";
        hs.fs.write(`${STATE}/trial.txt`, `Trial run, ${new Date().toLocaleString()}. Nothing was changed.\n${root}  <->  Dropbox\n\nOn this Mac: ${found.items.length} items. On Dropbox: ${remote.size}. Already the same: ${r.adopt.length}\n`
            + list("Would do", actions.map(will)) + list("Names that Dropbox can't tell apart, left alone", r.clashes.map(([a, b]) => `${a}  <->  ${b}`))
            + list("Links on this Mac, left alone", found.links) + list("Can't be synced", found.hidden) + list("Still being written", found.unfinished));
        Object.assign(T, { state: "Done", here: found.items.length, dropbox: remote.size, same: r.adopt.length, kinds, upload: bytes("upload"), download: bytes("download"),
            deletions: r.ask.length, clashes: r.clashes.length, links: found.links.length, hidden: found.hidden.length, unfinished: found.unfinished.length, stats: r.stats });
    }
    catch (e) { T.state = `Failed: ${e.message ?? e}`; }
    finally { store.close(); T.done = true; }
    return T;
}

module.exports = { trial };
