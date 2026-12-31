"use strict";
// Nimble Sync: keeps a folder on this Mac and one in Dropbox the same.
// dropbox.js refuses to change anything outside the Dropbox folder named at the bottom.

// Started by init.js, which falls back to the previous version if this one is incomplete.

const { key, neverSynced, parseIgnore } = require("./paths.js");
const { plan, scope } = require("./plan.js");
const { openStore } = require("./store.js");
const dropbox = require("./dropbox.js");
const { scan, isThere, rclone } = require("./local.js");
const { did, will } = require("./words.js");
const { folderChoice } = require("./folders.js");
const { leftOut } = require("./maestral.js");
const Selection = require("./selection.js");
const { openPicker } = require("./picker.js");
const windows = require("./windows.js");
const dialogs = require("./dialog.js");
const { portrait, storage, plan: planName } = require("./account.js");
const { execute } = require("./execute.js");
const { linkMaker } = require("./links.js");
const { commandLine } = require("./cli.js");

const HOME = hs.fs.homeDirectory().replace(/\/$/, "");
const STATE = `${HOME}/Library/Application Support/NimbleSync`; // per Mac, never synced
const LOG = `${STATE}/activity.log`, REPORT = `${STATE}/report.txt`;
const SETTLE = 2; // seconds without new events before local changes are looked at
const MANY = 2000; // with more changed places than this, looking at everything is quicker
const AUDIT_EVERY = 23 * 3600; // seconds between checks that read every file again
const ROUNDS = 5; // how often one sync looks again when things change along the way

let store = null, menubar = null, watcher = null, settle = null;
let run = 0;            // goes up on stop, so loops from an earlier start end themselves
let busy = false;       // one full check at a time
let state = "Starting"; // shown in the menu
let account = null, lastCheck = null;
let listening = 0;       // goes up when a new loop starts to wait for Dropbox, so the older one ends itself
let network = null;         // tells when this Mac gets or loses a network
let noNetwork = false, noDropbox = false; // either one puts a warning in the menu bar
let icon = null, warned = null;
let photo = null, space = null, spaceAt = 0; // for the top of the menu
let recent = [];
let macName = "this Mac"; // used in the names of conflicted copies
let changed = new Map();    // key -> path: places to look at in the next round, on either side
let everything = true;      // look at everything instead: at the start, and when changes may have been missed
let audit = null;           // timer for the daily check
let ignoreText = null;
let stuck = 0;              // syncs in a row that got nothing done although there was something to do
let unfinished = 0;         // files that were still being written at the last look
let again = false;          // something happened during a sync
let retry = null;           // timer for the next try of what failed
let approved = null;        // { side, files }: deletions the user said yes to
let asking = [];            // deletions that wait for a yes
const problems = new Map(); // key -> { path, what, error, tries, next }
let rules = () => false;    // what .mignore says
let choice = null;          // folders that are switched off on this Mac
let links = null;           // makes share links
let stranded = [];          // switched off, but there is something with that name here
const ignored = (path, isDir) => rules(path, isDir) || !!choice?.isOff(path);

// ---- Small helpers ----
const errorText = (e) => e?.message ?? String(e);
const toast = (text) => { hs.ui.alert(text).duration(3).show(); };
// path: what the line is about, so clicking it can show the file
function log(text, path) {
    const now = new Date();
    const local = new Date(now - now.getTimezoneOffset() * 60000).toISOString();
    const line = `${local.slice(0, 10)} ${local.slice(11, 19)}  ${text}`;
    hs.fs.append(LOG, line + "\n");
    recent.unshift({ text: line.slice(11), path });
    recent = recent.slice(0, 12);
}
const offline = () => noNetwork || noDropbox;
const stateText = () => noNetwork ? "No internet connection" : noDropbox ? "Can't reach Dropbox" : state;
function setState(text) {
    state = text;
    showState();
    refreshSetup();
}
function showState() {
    if (!menubar) return;
    menubar.setTooltip(`Nimble Sync: ${stateText()}`);
    if (warned === offline()) return;
    warned = offline();
    menubar.setIcon(warned ? null : icon);
    menubar.title = warned ? "⚠️" : "";
}
// A network can be there without internet behind it, so failing calls to Dropbox count too
function watchNetwork() {
    dropbox.onReach((yes) => { noDropbox = !yes; showState(); });
    network = hs.network.reachabilityInternet();
    network.setCallback((_n, flags) => {
        const before = noNetwork;
        noNetwork = flags === 0;
        if (before !== noNetwork) log(noNetwork ? "No internet connection" : "Internet connection is back");
        showState();
        // Don't wait for the next planned try
        if (before && !noNetwork) hs.timer.doAfter(2, () => { onWake("Back online"); });
    }).start();
}
function fail(what, e) {
    setState(`${what}: ${errorText(e)}`);
    log(`ERROR ${what}: ${errorText(e)}`);
}
function loadIgnore() {
    const file = `${spoon.folder}/.mignore`, text = hs.fs.exists(file) ? hs.fs.read(file) ?? "" : "";
    if (text === ignoreText) return;
    if (ignoreText !== null) everything = true;
    ignoreText = text;
    rules = parseIgnore(text);
}
const mark = (path) => { if (path && !choice?.isOff(path)) changed.set(key(path), path); };
const markAction = (a) => { mark(a.path); mark(a.from); mark(a.to); };

// ---- Dropbox side ----
async function rebuild() {
    store.reset();
    log("Reading the full file list from Dropbox");
    const page = await dropbox.call("files/list_folder", { path: spoon.remote, recursive: true, include_deleted: false, limit: 2000 });
    store?.apply(page);
    return page;
}

// Brings the stored list up to date, marks what changed and returns how much that was.
// Picks up where it stopped if interrupted
async function pull(mine) {
    const first = store.get("complete") !== "1";
    let count = 0, page = null;
    const follow = (p) => { for (const e of p.entries) if (e[".tag"] === "folder") choice.follow((e.path_display ?? e.path_lower).slice(spoon.remote.length + 1), e.id); };
    const take = (p) => {
        store.apply(p);
        follow(p);
        if (first) { everything = true; return; }
        for (const e of p.entries) mark((e.path_display ?? e.path_lower).slice(spoon.remote.length + 1));
        count += p.entries.length;
    };
    try {
        const cursor = store.get("cursor");
        if (cursor) page = await dropbox.call("files/list_folder/continue", { cursor });
    }
    catch (e) {
        if (!e.summary?.startsWith("reset")) throw e;
        log("Dropbox asked for a fresh list");
    }
    if (mine !== run) return 0;
    if (page) take(page);
    else { page = await rebuild(); if (mine !== run) return 0; follow(page); everything = true; }
    while (page.has_more) {
        if (mine !== run) return 0;
        page = await dropbox.call("files/list_folder/continue", { cursor: page.cursor });
        if (mine !== run) return 0;
        take(page);
        if (first) setState(`Reading Dropbox: ${store.count()} items`);
    }
    store.set("complete", "1");
    choice.tidy();
    return count;
}

async function watchRemote(mine) {
    const turn = ++listening, mineStill = () => mine === run && turn === listening;
    let failures = 0;
    while (mineStill()) {
        // Paused, or no list yet: waiting for changes would give an answer at once, over and over
        const cursor = store.get("cursor");
        if (!cursor || store.get("paused") === "1") { await dropbox.sleep(5); continue; }
        try {
            const news = await dropbox.waitForChange(cursor);
            if (!mineStill()) return;
            if (news) {
                if (busy) { again = true; await dropbox.sleep(5); }
                else await sync();
            }
            if (failures) { log("Connection to Dropbox is back"); sync(); }
            failures = 0;
        }
        catch (e) {
            if (!mineStill()) return;
            if (++failures === 1) fail("Watching Dropbox", e);
            await dropbox.sleep(Math.min(5 * 2 ** failures, 60));
        }
    }
}

// After sleep the open connection to Dropbox may be dead without either side knowing, and file events may be missing
async function woke(why = "Woke from sleep") {
    if (!store) return;
    if (!account) { if (await dropbox.isLoggedIn()) begin(); return; }
    const mine = run;
    listening++;
    watchLocal();
    let text;
    // A sync that was cut off by sleep may still be finishing
    while ((text = await sync({ retry: true, full: true })) === "Already syncing") { await dropbox.sleep(1); if (mine !== run) return; }
    if (mine !== run) return;
    log(`${why}: ${text}`);
    watchRemote(mine);
    return text;
}
let waking = false; // after sleep the network usually comes back too; once is enough
function onWake(why) {
    if (waking) return;
    waking = true;
    woke(why).catch((e) => fail("Catching up", e)).finally(() => { waking = false; });
}
const onSystemWake = () => onWake("Woke from sleep");

// ---- This Mac's side ----
function watchLocal() {
    watcher?.stop();
    watcher = hs.fs.createPathWatcher(spoon.folder).setCallback(onLocalEvents).start();
}
function onLocalEvents(paths, flags) {
    const root = spoon.folder + "/";
    let any = false;
    paths.forEach((full, i) => {
        const f = flags[i] ?? [];
        if (f.some((x) => ["mustScanSubDirs", "userDropped", "kernelDropped", "rootChanged"].includes(x))) { everything = any = true; return; }
        if (!full.startsWith(root)) return;
        const path = full.slice(root.length).replace(/\/$/, "");
        if (!path || neverSynced(path) || ignored(path, f.includes("itemIsDir"))) return;
        mark(path);
        any = true;
    });
    if (any) soon();
}
function soon() {
    settle?.stop();
    settle = hs.timer.doAfter(Math.min(SETTLE * 2 ** Math.min(stuck, 8), 300), () => { sync(); });
}

// ---- Deciding ----
// "note.txt" becomes "note (Mac mini's conflicted copy 2026-12-30-14.54.23).txt". No colons: Finder shows those as "/"
function copyName(path, n) {
    const start = path.lastIndexOf("/") + 1, dot = path.lastIndexOf(".");
    const cut = dot > start ? dot : path.length;
    const now = new Date();
    const two = (list) => list.map((x) => String(x).padStart(2, "0"));
    const when = two([now.getFullYear(), now.getMonth() + 1, now.getDate()]).join("-") + "-" + two([now.getHours(), now.getMinutes(), now.getSeconds()]).join(".");
    const mac = macName.replace(/[\/:]/g, "-");
    return `${path.slice(0, cut)} (${mac}'s conflicted copy ${when}${n > 1 ? " " + n : ""})${path.slice(cut)}`;
}

// Looks at what changed on both sides, or at everything, and decides. Only what already matches is remembered here.
// Gives null if there was nothing to look at
async function look(mine, reread) {
    loadIgnore();
    const t0 = Date.now();
    await pull(mine);
    if (mine !== run) return null;
    // Problems and open questions are looked at every time, so they disappear once they're solved
    for (const p of problems.values()) mark(p.path);
    for (const a of asking) a.actions.forEach(markAction);
    unfinished = 0;
    const places = changed, all = everything || places.size > MANY;
    if (!all && !places.size) return null;
    changed = new Map();
    everything = false;
    try {
        const t1 = Date.now();
        const options = { cache: store.hashes, skipHash: ignored, reread };
        const isDir = (path) => { const full = `${spoon.folder}/${path}`; return [hs.fs.isDirectory(full), !!store.one(path)?.dir, !!store.baseOne(path)?.dir]; };
        const part = all ? null : scope(places.values(), isDir);
        const found = await scan(spoon.folder, STATE, { ...options, parts: part?.roots ?? null });
        if (mine !== run) return null;
        const t2 = Date.now();
        const news = await pull(mine); // what changed in Dropbox during the scan
        if (mine !== run) return null;
        // For a part, news from Dropbox can change what the part should have been. Start over with the news included
        if (part && news) { for (const p of places.values()) mark(p); return { again: true }; }
        const t3 = Date.now();

        const known = store.baseFiles();
        let base, remote, local = found.items;
        if (part) {
            base = new Map(), remote = new Map();
            for (const path of part.above) {
                const row = store.one(path);
                base.set(row.key, { ...row, dir: true });
                remote.set(row.key, { ...row, dir: true });
                local.push({ path: row.path, dir: true, size: null, hash: null });
            }
            for (const root of part.roots) {
                for (const row of store.baseTree(root)) base.set(row.key, row);
                for (const row of store.tree(root)) remote.set(row.key, row);
            }
            // plan() checks this itself when it sees everything
            if (known > 10 && !(hs.fs.list(spoon.folder) ?? []).some((n) => !neverSynced(n))) throw new Error("The local folder is empty or missing. Stopped for safety.");
            if (known > 10 && !store.count()) throw new Error("Dropbox looks empty. Stopped for safety.");
        }
        else base = store.base(), remote = store.all();
        const result = plan({ base, remote, local, links: [...found.links, ...found.hidden], unfinished: found.unfinished, isIgnored: ignored, copyName,
            part: !!part, baseFiles: known, isTaken: (path) => !!store.one(path) || isThere(`${spoon.folder}/${path}`) });
        store.settle(result.adopt, result.forget);
        unfinished = found.unfinished.length;
        if (unfinished) { found.unfinished.forEach(mark); again = true; }
        lastCheck = new Date();
        const seen = all ? "everything" : `${part.roots.length} changed ${part.roots.length === 1 ? "place" : "places"}`;
        if (all || result.actions.length || result.ask.length)
            hs.fs.write(REPORT, describe(result, seen, [t1 - t0, t2 - t1, Date.now() - t3], found.read));
        return { result, local: new Map(local.map((i) => [key(i.path), i])) };
    }
    catch (e) {
        for (const p of places.values()) mark(p);
        if (all) everything = true;
        throw e;
    }
}

const OTHERS = { "com.getdropbox.dropbox": "Dropbox", "com.samschott.maestral": "Maestral" };
async function otherClient() {
    const app = Object.entries(OTHERS).find(([id]) => hs.application.matchingBundleID(id))?.[1];
    if (app) return app;
    // Started from a terminal, Maestral has no window or bundle
    return hs.task.runAsync("/usr/bin/pgrep", ["-f", "^[^ ]*(aestral|ython)[^ ]* .*(--frozen-daemon|start_maestral_daemon)"]).then(({ stdout }) => stdout.trim() ? "Maestral" : null, () => null);
}

// Looks, acts, and looks again until nothing is left to do.
// retry: also try again what recently failed. full: look at everything. reread: and read every file again
async function sync({ retry: retryNow = false, full = false, reread = false } = {}) {
    if (!store || !account) return "Not logged in";
    if (store.get("paused") === "1") { setState("Paused"); return "Paused"; }
    if (full) everything = true;
    const start = run, other = await otherClient();
    if (start !== run) return "Stopped";
    if (other) {
        if (!state.startsWith("Stopped")) { log(`Stopped, because ${other} is running`); hs.notify.show("Nimble Sync stopped", `${other} is running. Quit it first: two apps syncing the same folder damage each other's work`); }
        setState(`Stopped: quit ${other} first`);
        planRetry(30);
        return state;
    }
    if (busy) { again = true; return "Already syncing"; }
    const mine = run;
    busy = true;
    try {
        let left = 0, total = 0;
        for (let round = 1; round <= ROUNDS; round++) {
            again = false;
            const seen = await look(mine, reread && round === 1);
            if (mine !== run) return "Stopped";
            if (!seen) { left = 0; break; }
            if (seen.again) { left = 1; continue; }
            const { result, local } = seen;
            asking = result.ask;
            const yes = result.ask.filter((a) => approved && a.side === approved.side && a.files <= approved.files);
            approved = null;
            asking = asking.filter((a) => !yes.includes(a));
            let actions = [...result.actions, ...yes.flatMap((a) => a.actions)];
            const names = new Set(actions.map((a) => key(a.path ?? a.from)));
            for (const k of [...problems.keys()]) if (!names.has(k)) problems.delete(k);
            const waiting = (a) => { const p = problems.get(key(a.path ?? a.from)); return p && !(retryNow && round === 1) && p.next > Date.now(); };
            actions = actions.filter((a) => !waiting(a));
            left = actions.length;
            if (!left) break;
            actions.forEach(markAction); // the next round checks that it worked
            setState(`Syncing ${left} ${left === 1 ? "item" : "items"}`);
            const { done, outdated } = await execute(actions, {
                root: spoon.folder, prefix: spoon.remote, stateDir: STATE, store, local,
                refresh: () => pull(mine),
                stopped: () => mine !== run || store?.get("paused") === "1",
                onDone: (a) => { log(did(a), a.to ?? a.path); problems.delete(key(a.path ?? a.from)); },
                onFail: (a, e, outdated) => outdated ? log(`Looking again: ${errorText(e)}`) : trouble(a, e),
            });
            if (mine !== run) return "Stopped";
            total += done;
            left = outdated;
            if (!done && !outdated) break;
        }
        if (left) again = true; // still moving; try again shortly
        spoon.works?.();
        stuck = left && !total ? stuck + 1 : 0;
        choice.checkKept();
        stranded = choice.stranded();
        const text = store.get("paused") === "1" ? "Paused" : problems.size ? `${problems.size} ${problems.size === 1 ? "problem" : "problems"}`
            : asking.length ? "Waiting for your answer"
            : unfinished ? `Waiting until ${unfinished === 1 ? "a file is" : unfinished + " files are"} finished` : "Up to date";
        setState(text);
        if (total || !space) showSpace(mine);
        return total ? `${text}, ${total} done` : text;
    }
    catch (e) {
        if (mine !== run) return "Stopped";
        fail("Sync failed", e);
        planRetry(60);
        return `Sync failed: ${errorText(e)}`;
    }
    finally {
        if (mine === run) {
            busy = false; // otherwise stop() did, and a newer sync may be running
            if (again) soon();
        }
    }
}

// Is this folder or file the same here and in Dropbox, right now? path: inside the synced folder, or "" for everything
function compare(path) {
    return alone(async (mine) => {
        loadIgnore();
        await pull(mine);
        if (path && ignored(path, hs.fs.isDirectory(`${spoon.folder}/${path}`))) throw new Error(`${path} is not synced: it is left out`);
        const found = await scan(spoon.folder, STATE, { parts: path ? [path] : null, cache: store.hashes, skipHash: ignored });
        const mineAre = new Map(found.items.map((i) => [key(i.path), i])), waiting = [], left = new Set([...found.links, ...found.hidden].map(key));
        const say = (p, why) => { waiting.push({ path: p, why }); };
        let files = 0;
        for (const [k, i] of mineAre) {
            if (ignored(i.path, i.dir)) continue;
            const row = store.one(i.path);
            if (!row) say(i.path, "not on Dropbox yet");
            else if (!!row.dir !== i.dir || (row.hash ?? null) !== i.hash) say(i.path, "different on Dropbox");
            else if (!i.dir) files++;
        }
        for (const row of path ? store.tree(path) : store.all().values())
            if (!mineAre.has(row.key) && !left.has(row.key) && !row.symlink && !ignored(row.path, !!row.dir) && !neverSynced(row.path)) say(row.path, "not on this Mac yet");
        for (const p of found.unfinished) say(p, "still being written");
        if (path && !mineAre.size && !waiting.length) throw new Error(`${path} is not synced: it is left out, or a link`);
        const under = key(path) + "/";
        return { path, files, waiting, same: !waiting.length, problems: [...problems.values()].filter((p) => !path || key(p.path) === key(path) || key(p.path).startsWith(under)) };
    });
}
const cli = commandLine({ status: () => spoon.status(), sync: (o) => sync(o), pause: (yes) => pause(yes), linkFor: (p) => { if (!links) throw new Error("Not logged in to Dropbox"); return links.linkFor(p); }, compare, other: otherClient, logFile: LOG,
    inside: (full) => {
        if (full === spoon.folder) return "";
        if (!full.startsWith(spoon.folder + "/")) throw new Error(`${full} is not in ${spoon.folder}`);
        return full.slice(spoon.folder.length + 1);
    } });

// Runs something that must not happen during a sync
async function alone(work) {
    const mine = run;
    if (!account) throw new Error("Not logged in to Dropbox");
    while (busy) { await dropbox.sleep(0.3); if (mine !== run) throw new Error("Nimble Sync was stopped"); }
    busy = true;
    try { return await work(mine); }
    finally { if (mine === run) { busy = false; if (again) soon(); } }
}
const isFirst = () => !!store && store.get("welcomed") === "1" && store.get("started") !== "1" && !store.baseFiles();
const isEmpty = () => !(hs.fs.list(spoon.folder) ?? []).some((n) => !neverSynced(n));
const MAESTRAL = `${HOME}/Library/Application Support/maestral/maestral.ini`;
const fromMaestral = () => hs.fs.exists(MAESTRAL) ? [...Selection.make(leftOut(hs.fs.read(MAESTRAL) ?? "", spoon.folder)).values()] : [];
async function freeSpace() {
    const { stdout } = await hs.task.runAsync("/bin/df", ["-k", spoon.folder]);
    return Number(stdout.trim().split("\n").pop().split(/\s+/)[3]) * 1024;
}
// The complete list, which the first sync needs. For choosing folders, the list of one folder at a time is enough
const firstList = () => alone((mine) => pull(mine)).finally(() => { if (store?.get("paused") === "1") setState("Paused"); });
const folders = {
    chosen: () => choice.chosen(),
    // first: nothing was ever synced. maestral: what it leaves out here, for a button. It's never used without a click
    start: () => ({ first: isFirst(), maestral: isFirst() ? fromMaestral() : [] }),
    // The folders among these that exist on Dropbox, with their real names
    real: ({ paths }) => paths.map((p) => store.one(p)).filter((r) => r?.dir).map((r) => r.path),
    progress: () => ({ reading: store.get("complete") !== "1", items: store.count() }),
    // Waits for the complete list. Gives false if it was there already
    whole: async () => {
        if (store.get("complete") === "1") return false;
        await firstList();
        return true;
    },
    // Without the complete list: straight from Dropbox, without sizes
    async folders({ path }) {
        if (store.get("complete") === "1") return choice.folders(path);
        const found = [];
        let page = await dropbox.call("files/list_folder", { path: spoon.remote + (path && `/${path}`), recursive: false, limit: 2000 });
        for (;;) {
            for (const e of page.entries) if (e[".tag"] === "folder") found.push({ path: e.path_display.slice(spoon.remote.length + 1), name: e.name, files: null, size: null, more: true });
            if (!page.has_more) break;
            page = await dropbox.call("files/list_folder/continue", { cursor: page.cursor });
        }
        return found.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
    },
    preview: async ({ off }) => { await sync({ retry: true }); return alone(async (mine) => { loadIgnore(); await pull(mine); 
        const p = await choice.preview(off);
        // The first time everything else is downloaded too, unless files are here already
        if (isFirst() && isEmpty()) {
            const out = Selection.make(off), free = await freeSpace();
            let need = 0;
            for (const row of store.all().values()) if (!row.dir && !Selection.isOff(out, row.path) && !ignored(row.path, false)) need += row.size ?? 0;
            if (need > free - 1024 ** 3) p.noRoom = { need, free };
        }
        return p;
    }); },
    apply: async ({ off, onlyHere, keep }) => {
        // Another app would take a folder that leaves this Mac for a deletion, and delete it from Dropbox
        const other = await otherClient();
        if (other) throw new Error(`Quit ${other} first. It would delete these folders from Dropbox`);
        const { on, failed } = await alone(async (mine) => { loadIgnore(); await pull(mine); return choice.apply(off, onlyHere, keep); });
        on.forEach(mark);
        if (isFirst()) pause(false); else sync(); // choosing folders was the first step of starting
        if (failed.length) throw new Error(`Could not move to the Trash: ${failed.join(", ")}`);
        return true;
    },
};

// Storage changes with every upload, but asking every few minutes is enough
function showSpace(mine) {
    if (Date.now() - spaceAt < 300000) return;
    spaceAt = Date.now();
    storage().then((text) => { if (mine === run) space = text; }, () => { spaceAt = 0; });
}

// Something Dropbox or the disk refuses stays visible until it works
function trouble(a, e) {
    const path = a.path ?? a.from, k = key(path), old = problems.get(k), tries = (old?.tries ?? 0) + 1;
    const wait = Math.min(60 * 2 ** (tries - 1), 3600);
    problems.set(k, { path, what: will(a), error: errorText(e), tries, next: Date.now() + wait * 1000 });
    log(`ERROR Could not ${will(a)}: ${errorText(e)}`);
    if (!old) hs.notify.show("Nimble Sync", `Could not ${will(a)}`);
    planRetry(wait);
}
function planRetry(seconds) {
    retry?.stop();
    retry = hs.timer.doAfter(seconds + 1, () => { sync(); });
}

function describe(r, seen, [remoteMs, localMs, planMs], read) {
    const list = (title, items, show = (a) => `  ${will(a)}\n`) => items.length
        ? `\n${title}: ${items.length}\n` + items.slice(0, 500).map(show).join("") + (items.length > 500 ? `  ... and ${items.length - 500} more\n` : "") : "";
    return `Nimble Sync, ${new Date().toLocaleString()}
${spoon.folder}  <->  Dropbox${spoon.remote}

Looked at ${seen}: ${r.stats.local} items here, ${r.stats.remote} in Dropbox. Files read: ${read}
Left alone (ignored items and links): ${r.stats.heldLocal} here, ${r.stats.heldRemote} in Dropbox
Time: Dropbox ${(remoteMs / 1000).toFixed(1)} s, local scan ${(localMs / 1000).toFixed(1)} s, deciding ${(planMs / 1000).toFixed(1)} s
${r.actions.length || r.ask.length ? "" : "\nEverything matches.\n"}`
        + r.ask.map((a) => list(`WAITS FOR YOUR ANSWER, because this deletes ${a.files} files`, a.actions)).join("")
        + list("To do", r.actions)
        + list("Names that Dropbox can't tell apart, left alone", r.clashes, ([a, b]) => `  ${a}  <->  ${b}\n`);
}

// ---- Share links ----
const FROM_FINDER = "com.nimbling.nimble-sync.copy-link"; // sent by finder/FinderMenu.swift, with the paths as JSON
function onFinder(text) {
    let paths = null;
    try { paths = JSON.parse(text); } catch { /* not ours */ }
    if (Array.isArray(paths) && paths.length && paths.every((p) => typeof p === "string")) copyLinks(paths);
}
// One link per line
async function copyLinks(paths) {
    if (!links || !account) return toast("Nimble Sync is not logged in to Dropbox");
    try {
        const before = hs.pasteboard.changeCount;
        let waited = false;
        const urls = [];
        for (const path of paths) urls.push(await links.linkFor(path, (name) => { waited = true; toast(`${name} is still being uploaded.\nLink will be copied when ready.`); }));
        // You copied something else during a long upload: don't throw that away
        if (waited && hs.pasteboard.changeCount !== before) return hs.notify.show("Your Dropbox link is ready", "Click to copy the link", () => { hs.pasteboard.writeString(urls.join("\n")); });
        hs.pasteboard.writeString(urls.join("\n"));
        toast(urls.length === 1 ? "Dropbox link copied" : `${urls.length} Dropbox links copied`);
    }
    catch (e) { log(`ERROR Link: ${errorText(e)}`); toast(errorText(e)); }
}

// ---- Login ----
async function login() {
    if (!spoon.folder) return openSetup();
    if (!rclone()) {
        const answer = await dialogs.show({ title: 'Nimble Sync needs "rclone" to sync.', text: ["Run this in Terminal, then log in:", "brew install rclone"], buttons: ["Cancel", "Copy command"] });
        if (answer === "Copy command") hs.pasteboard.writeString("brew install rclone");
        return;
    }
    const answer = await dialogs.show({ title: "Connect Nimble Sync to Dropbox", text: ["Approve access in your browser.\nThe login is stored in your Keychain."], buttons: ["Paste a code instead", "Cancel", "Log In"] });
    if (answer === "Log In" || answer === "Paste a code instead") beginLogin(answer === "Log In").catch((e) => fail("Login", e));
}

async function beginLogin(useRedirect) {
    await dropbox.startLogin(useRedirect);
    setState("Waiting for approval in the browser");
    if (useRedirect) return;
    const answer = await dialogs.show({ title: "Paste the code from Dropbox", input: true, buttons: ["Cancel", "Connect"] });
    if (answer?.button === "Connect" && answer.value.trim()) await completeLogin(answer.value);
}

async function completeLogin(code, state) {
    const scopes = await dropbox.finishLogin(code, state);
    log(`Logged in. Permissions: ${scopes.join(", ")}`);
    if (!scopes.includes("files.content.write")) toast("This developer ID does not have write permissions.\nTurn it on in the Dropbox App Console");
    toast("Nimble Sync is connected to Dropbox");
    loggedOut = false;
    showMenuOrSetup();
    extrasDone = showExtras().catch((e) => log(`ERROR Extras: ${errorText(e)}`));
    begin();
}

// Nothing is synced until you say so
async function welcome() {
    const { used } = await dropbox.call("users/get_space_usage"), free = await freeSpace();
    const fits = !isEmpty() || used < free - 1024 ** 3;
    const gb = (n) => `${(n / 1024 ** 3).toFixed(1)} GB`;
    const old = fromMaestral().length, empty = isEmpty();
    const answer = await dialogs.show({
        title: "Start syncing with Dropbox?",
        text: [`Your Dropbox is ${gb(used)}.\nYou have ${gb(free)} of free space.`,
            ...(empty ? [] : [`${short(spoon.folder)} already has files. Files that are not on Dropbox yet will be uploaded.`]),
            ...(old ? [{ soft: `Maestral excluded ${old} ${old === 1 ? "item" : "items"}. You can copy these exclusions in "Select Folders".` }] : []),
            "Make sure to quit other apps that sync this folder before you start."],
        warn: fits ? null : "You do not have enough space, select some folders to exclude.",
        buttons: ["Not now", "Select Folders…", ...(fits ? ["Sync All"] : [])],
    });
    if (answer === "Select Folders…") selectFolders();
    if (answer === "Sync All") pause(false);
}
const selectFolders = () => { openPicker((what, args) => folders[what](args)); };
const short = (path) => path.startsWith(HOME + "/") ? "~" + path.slice(HOME.length) : path;

// Builds the Finder extension on this Mac, so macOS doesn't treat it as a download
const FINDER_APP = `${HOME}/Applications/Nimble Sync Finder.app`;
const FINDER_ID = "com.nimbling.nimble-sync.finder.menu";
let finder = null; // none, building, off, asleep (turned on, but Finder hasn't loaded it) or on
async function checkFinder() {
    if (finder === "building") return finder;
    if (!hs.fs.exists(FINDER_APP)) return finder = "none";
    const out = (program, ...args) => hs.task.runAsync(program, args).then((r) => r.stdout.trim(), () => "");
    if (!(await out("/usr/bin/pluginkit", "-m", "-i", FINDER_ID)).startsWith("+")) return finder = "off";
    return finder = await out("/usr/bin/pgrep", "-f", "FinderMenu.appex/Contents/MacOS/") ? "on" : "asleep";
}
// Gives nothing when it worked, or { text, button }. quiet: the caller shows that
async function addToFinder({ quiet = false } = {}) {
    const say = (text, button) => { if (!quiet) toast(text); return { text, button }; };
    if (finder === "building") return { text: "Adding it. This can take a minute" };
    try { await hs.task.runAsync("/usr/bin/xcode-select", ["-p"]); }
    catch {
        hs.task.runAsync("/usr/bin/xcode-select", ["--install"]).catch(() => {});
        return say("This needs Apple's Command Line Tools. Install them, then click again");
    }
    finder = "building";
    refreshSetup();
    if (!quiet) toast("Adding Copy Dropbox Link to Finder. This can take a minute.");
    let problem = null;
    try { await hs.task.runAsync("/bin/bash", [`${spoon.at ?? __dirname}/finder/build.sh`, spoon.folder], { environment: { HOME, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" } }); }
    catch (e) { problem = e.stderr?.trim().split("\n").slice(-3).join(" ") || errorText(e); }
    finder = null;
    for (let i = 0; i < 10 && await checkFinder() !== "on"; i++) await dropbox.sleep(1);
    refreshSetup();
    log(problem ? `ERROR Finder extension: ${problem}` : `Finder extension: ${finder}`);
    if (finder === "on" && !problem) { if (!quiet) toast('"Copy Dropbox Link" was installed.'); return null; }
    if (finder === "asleep") {
        if (quiet) return { text: "Finder hasn't loaded it yet", button: "Restart Finder" };
        const answer = await dialogs.show({ title: "Restart Finder?", text: ["Copy Dropbox Link is installed, but Finder hasn't loaded it yet. Restarting Finder closes no files. Your Finder windows come back."], buttons: ["Later", "Restart Finder"] });
        if (answer === "Restart Finder") await restartFinder();
        return null;
    }
    if (finder === "off") {
        hs.task.runAsync("/usr/bin/open", ["x-apple.systempreferences:com.apple.LoginItems-Settings.extension"]).catch(() => {});
        return say("Turn on Nimble Sync in the list of Finder extensions");
    }
    return say("Could not add Copy Dropbox Link. See the activity log to see why");
}
async function restartFinder() {
    await hs.task.runAsync("/usr/bin/killall", ["Finder"]).catch(() => {});
    for (let i = 0; i < 15 && await checkFinder() !== "on"; i++) await dropbox.sleep(1);
    log(`Finder extension after restarting Finder: ${finder}`);
}

// Makes the command nimble-sync available in Terminal
const COMMAND = `${HOME}/.local/bin/nimble-sync`;
async function addCommand({ quiet = false } = {}) {
    try {
        await hs.task.runAsync("/bin/mkdir", ["-p", `${HOME}/.local/bin`]);
        await hs.task.runAsync("/bin/ln", ["-sfn", `${spoon.at ?? __dirname}/bin/nimble-sync`, COMMAND]);
        if (!quiet) toast("nimble-sync is ready in ~/.local/bin");
        return null;
    }
    catch (e) { fail("Installing the command", e); return { text: errorText(e) }; }
}

// ---- Start and stop ----
async function begin() {
    const mine = ++run;
    try {
        account = await dropbox.call("users/get_current_account");
        if (mine !== run) return;
        portrait(account).then((image) => { if (mine === run) photo = image; }, (e) => log(`No profile photo: ${errorText(e)}`));
        // A list from another account would make every file look deleted
        if (store.get("account") !== account.account_id) { store.reset(true); store.set("account", account.account_id); }
        // The Dropbox app keeps its files elsewhere and leaves a link here
        if (hs.fs.isSymlink(spoon.folder)) { setState(`Stopped: ${spoon.folder} is a link, probably from the Dropbox app`); return; }
        const isNew = (store.get("complete") !== "1" || store.get("new") === "1") && !store.baseFiles() && store.get("welcomed") !== "1";
        if (isNew) {
            store.set("welcomed", "1");
            store.set("new", "0");
            store.set("paused", "1");
        }
        if (!hs.fs.exists(spoon.folder) && !store.base().size) hs.fs.mkdir(spoon.folder);
        if (isNew) {
            Promise.resolve(extrasDone).then(() => { if (mine === run) return welcome(); }).catch((e) => fail("First start", e));
            firstList().catch((e) => { if (mine === run) fail("Reading Dropbox", e); }); // only reads, and saves waiting later
        }
        watchLocal();
        everything = true; // anything may have changed while this wasn't running
        await sync();
        if (mine !== run) return;
        watchRemote(mine);
        audit?.stop();
        audit = hs.timer.doEvery(1800, () => {
            // Reads every file again once a day, while nobody is using the Mac
            if (Date.now() / 1000 - Number(store.get("audit") ?? 0) < AUDIT_EVERY || (hs.hostinfo.idleTime() ?? 0) < 600) return;
            store.set("audit", String(Math.round(Date.now() / 1000)));
            sync({ full: true, reread: true }).then((text) => log(`Daily check: ${text}`));
        });
    }
    catch (e) {
        if (mine !== run) return;
        fail("Start", e);
        // No connection yet, for example. A refused login won't get better by itself
        if (e.status === 400 || e.status === 401) return;
        retry?.stop();
        retry = hs.timer.doAfter(60, () => { if (mine === run) begin(); });
    }
}

function reveal(path) {
    const full = path && `${spoon.folder}/${path}`;
    hs.task.runAsync("/usr/bin/open", full && isThere(full) ? ["-R", full] : [spoon.folder]).catch((e) => toast(errorText(e)));
}

function menu() {
    const paused = store?.get("paused") === "1";
    const open = (path) => () => { hs.task.runAsync("/usr/bin/open", ["-t", path]).catch((e) => toast(errorText(e))); };
    return [
        { title: `Nimble Sync${spoon.remote ? ` (${spoon.remote.slice(1)})` : ""}: ${stateText()}`, disabled: true },
        { title: "Open Dropbox folder", fn: () => { reveal(); } },
        { title: "-" },
        ...(account ? [
            { title: account.name.display_name, icon: photo ?? undefined, tooltip: "Open dropbox.com", fn: () => { hs.urlevent.openURL("https://www.dropbox.com/home" + encodeURI(spoon.remote)); } },
            { title: `${account.email}, ${planName(account)}`, disabled: true },
            ...(space ? [{ title: space, disabled: true }] : []),
            { title: "-" }] : []),
        ...recent.slice(0, 8).map(({ text, path }) => ({ title: text.length > 80 ? text.slice(0, 38) + "…" + text.slice(-40) : text, tooltip: path ? "Show in Finder" : undefined, fn: () => { reveal(path); } })),
        { title: "-" },
        ...asking.map((a) => ({ title: `${askTitle(a)}…`, fn: () => ask(a) })),
        ...(problems.size ? [{ title: `Problems (${problems.size})`, menu: [...problems.values()].slice(0, 30).map((p) => ({ title: `Could not ${p.what}`, tooltip: p.error, disabled: true })) }] : []),
        { title: "Sync now", disabled: busy || !account || paused, fn: () => { sync({ retry: true, full: true }).then(toast); } },
        { title: "Select Folders…", disabled: !account, fn: selectFolders },
        ...stranded.map((path) => ({ title: `Not synced: ${path} is unticked, but exists on this Mac`, fn: () => { reveal(path); } })),
        isFirst() ? { title: "Start syncing…", disabled: !account, fn: () => { welcome().catch((e) => fail("First start", e)); } } : { title: paused ? "Resume" : "Pause", disabled: !account, fn: () => { pause(!paused); } },
        { title: lastCheck ? `Open report (${lastCheck.toLocaleTimeString()})` : "Open report", disabled: !hs.fs.exists(REPORT), fn: open(REPORT) },
        { title: "Open activity log", disabled: !hs.fs.exists(LOG), fn: open(LOG) },
        { title: "-" },
        { title: "Settings…", fn: openSettings },
    ];
}

function pause(yes) {
    if (!yes) store.set("started", "1");
    store.set("paused", yes ? "1" : "0");
    log(yes ? "Paused" : "Resumed");
    if (!yes) return sync({ retry: true });
    if (!busy) setState("Paused");
}

const askTitle = (a) => a.side === "deleteRemote" ? `Delete ${a.files} files from Dropbox?` : `Move ${a.files} files to the Trash on this Mac?`;
async function ask(a) {
    const remote = a.side === "deleteRemote", yes = remote ? "Delete" : "Move to Trash";
    const answer = await dialogs.show({ title: askTitle(a), buttons: ["Not now", yes],
        text: [`These files were deleted ${remote ? "on this Mac" : "on Dropbox"}:`, a.actions.slice(0, 8).map((x) => x.path.replace(/\*/g, "\u2217")).join("\n") + (a.actions.length > 8 ? "\n…" : "")] });
    if (answer === yes) { approved = { side: a.side, files: a.files }; sync({ retry: true }); }
}

// ---- This Mac's settings, and the window for the first start ----
const SETTINGS = `${STATE}/settings.json`; // { folder, seen }
function settings(change) {
    let now = {};
    try { now = JSON.parse(hs.fs.read(SETTINGS) ?? "{}") ?? {}; } catch { /* none yet */ }
    // Before version 0.13 the folder was always ~/Dropbox
    if (!now.folder && hs.fs.exists(`${STATE}/state.db`)) now.folder = `${HOME}/Dropbox`;
    if (change) hs.fs.write(SETTINGS, JSON.stringify(now = { ...now, ...change }));
    return now;
}
// The optional things that aren't there yet, right after logging in. Later they are in Settings
let extrasDone = null; // promise until that window is closed
async function showExtras() {
    await checkFinder();
    const missing = [...(finder === "on" || finder === "building" ? [] : ["finder"]), ...(isThere(COMMAND) ? [] : ["command"])];
    if (!missing.length) return;
    await new Promise((closed) => windows.openWindow("extras", { file: "extras.html", w: 440, h: 230, fit: true, closed, answer: async (what, { which }) => {
        if (what === "start") return missing;
        if (which === "command") return addCommand({ quiet: true });
        if (finder !== "asleep") return addToFinder({ quiet: true });
        await restartFinder();
        return finder === "on" ? null : { text: "Finder hasn't loaded it yet", button: "Restart Finder" };
    } }));
}

let loggedOut = false; // true once it's certain that there is no login
const setupState = () => ({ state: spoon.folder ? stateText() : "Not logged in", folder: spoon.folder ? short(spoon.folder) : null });
function refreshSetup() {
    windows.tell("setup", `refresh(${JSON.stringify(setupState())})`);
    if (windows.web("settings")) windows.tell("settings", `refresh(${JSON.stringify(settingsState())})`);
}
// "65 folders selected, 23 folders excluded", or null when nothing is excluded
function selectionText() {
    const off = Selection.make(choice?.chosen() ?? []);
    return off.size ? Selection.words(Selection.count(off, (p) => choice.folders(p).map((f) => f.path))) : null;
}
const settingsState = () => ({ folder: spoon.folder ? short(spoon.folder) : "", selection: selectionText(), finder, command: isThere(COMMAND), account: account?.email ?? null });
function openSettings() {
    checkFinder().then(refreshSetup);
    windows.openWindow("settings", { file: "settings.html", w: 460, h: 420, fit: true, answer: async (what, { on }) => {
        if (what === "start") return settingsState();
        if (what === "pick") return selectFolder();
        if (what === "folders") return selectFolders();
        if (what === "logout") return logout();
        if (what === "finderFix") { const work = finder === "asleep" ? restartFinder() : addToFinder(); refreshSetup(); await work; }
        if (what === "finder") { const work = on ? addToFinder() : removeFromFinder(); refreshSetup(); await work; }
        if (what === "command") await (on ? addCommand() : hs.task.runAsync("/bin/rm", ["-f", COMMAND]));
        refreshSetup();
    } });
}
function logout() {
    run++;
    busy = false;
    dropbox.logout();
    account = null;
    loggedOut = true;
    windows.close("settings");
    setState("Logged out");
    showMenuOrSetup();
    openSetup();
}
async function removeFromFinder() {
    await hs.task.runAsync("/usr/bin/pluginkit", ["-r", `${FINDER_APP}/Contents/PlugIns/FinderMenu.appex`]).catch(() => {});
    await hs.task.runAsync("/usr/bin/trash", ["-s", FINDER_APP]);
    await checkFinder();
}
function openSetup() {
    settings({ seen: true });
    windows.openWindow("setup", { file: "setup.html", w: 420, h: 190, fit: true, answer: async (what) => {
        if (what === "start") return setupState();
        if (what === "pick") return selectFolder();
        if (what === "login") return login();
    } });
}
// macOS's own window, because Hammerspoon's has no New Folder button
async function selectFolder() {
    const from = spoon.folder ?? (hs.fs.isDirectory(`${HOME}/Dropbox`) ? `${HOME}/Dropbox` : HOME);
    const script = 'on run {from}\nactivate\nreturn POSIX path of (choose folder with prompt "Select or create your Dropbox folder" default location (POSIX file from))\nend run';
    let path;
    try { path = (await hs.task.runAsync("/usr/bin/osascript", ["-e", script, from])).stdout.replace(/\n$/, ""); }
    catch { return; } // cancelled
    await useFolder(path).catch((e) => toast(errorText(e)));
}
// Everything in this folder goes to Dropbox, so a slip here must not upload a whole disk
function unsuitable(path) {
    if (!hs.fs.isDirectory(path)) return "That is not a folder";
    if (path === "/" || (HOME + "/").startsWith(path + "/")) return "Select a folder inside your home folder, not the home folder itself";
    if (/^\/(System|Library|Applications|Users|private|bin|sbin|usr|etc|var|opt)(\/|$)/.test(path) && !path.startsWith(HOME + "/")) return "That folder belongs to macOS. Select another one";
    if (path.startsWith(`${HOME}/Library/`)) return "That folder is managed by macOS or another cloud app. Select another one";
    return null;
}
async function useFolder(picked) {
    // File events come with the real path
    const path = (await hs.task.runAsync("/bin/realpath", [picked])).stdout.replace(/\n$/, "");
    const no = unsuitable(path);
    if (no) throw new Error(no);
    if (path === spoon.folder) return;
    if (store?.baseFiles()) {
        const answer = await dialogs.show({ title: "Sync another folder?", text: [`${short(path)} will be synced from now on.`, `${short(spoon.folder)} stays as it is, but is not synced anymore.`], buttons: ["Cancel", "Sync this folder"] });
        if (answer !== "Sync this folder") return;
    }
    settings({ folder: path });
    stop({ keepWindows: true });
    spoon.folder = path;
    start();
    refreshSetup();
    // Finder shows the menu item only in the folder it was built for
    if (hs.fs.exists(FINDER_APP)) addToFinder();
}
// Clicking the icon opens the menu, or the first-start window as long as there is no folder or login
function showMenuOrSetup() {
    if (!menubar) return;
    const setup = !spoon.folder || loggedOut;
    menubar.setMenu(setup ? null : menu);
    menubar.setClickCallback(setup ? openSetup : null);
    if (!setup) windows.close("setup");
    else if (!settings().seen) openSetup();
}

function start() {
    if (menubar) return;
    hs.fs.mkdir(STATE);
    if (!spoon.folder && settings().folder) spoon.folder = settings({ folder: settings().folder }).folder;
    if ((hs.fs.attributes(LOG)?.size ?? 0) > 5e6) hs.fs.write(LOG, hs.fs.read(LOG).slice(-1e6).replace(/^[^\n]*\n/, ""));
    // Left behind if Hammerspoon quit during a scan
    for (const file of hs.fs.list(STATE) ?? []) if (file.startsWith("scan-") || file.startsWith("incoming-")) hs.fs.deletePath(`${STATE}/${file}`);
    hs.distributednotifications.on(FROM_FINDER, onFinder);
    checkFinder();
    menubar = hs.menubar.create(false, "NimbleSync");
    icon = HSImage.fromSymbol("arrow.triangle.2.circlepath");
    if (icon) icon.template = true;
    warned = null;
    showState();
    if (!spoon.folder) { setState("Not logged in"); return showMenuOrSetup(); }
    dropbox.allowWrites(spoon.remote);
    store = openStore(`${STATE}/state${spoon.remote.replace(/\//g, "-")}.db`, spoon.remote);
    // Another folder than last time: what was agreed there says nothing about this one
    const was = store.get("folder") ?? (spoon.remote ? spoon.folder : `${HOME}/Dropbox`);
    if (was !== spoon.folder) store.startOver();
    store.set("folder", spoon.folder);
    choice = folderChoice({ store, root: spoon.folder, prefix: spoon.remote, stateDir: STATE, rules: (path, isDir) => rules(path, isDir), log });
    const made = store;
    links = linkMaker({ store, root: spoon.folder, prefix: spoon.remote, isIgnored: ignored, trouble: (path) => problems.get(key(path))?.error,
        isPaused: () => made.get("paused") === "1", stopped: () => store !== made });
    watchNetwork();
    hs.power.on("systemDidWake", onSystemWake);
    dropbox.onRedirect((params) => {
        if (params.error) return fail("Login", new Error(params.error_description ?? params.error));
        completeLogin(params.code ?? "", params.state).catch((e) => fail("Login", e));
    });
    hs.task.runAsync("/usr/sbin/scutil", ["--get", "ComputerName"]).then((r) => { macName = r.stdout.trim() || macName; }, () => {});
    dropbox.isLoggedIn().then((yes) => { loggedOut = !yes; showMenuOrSetup(); if (yes) begin(); else setState("Not logged in"); }, (e) => fail("Keychain", e));
}

function stop({ keepWindows = false } = {}) {
    run++;
    hs.power.off("systemDidWake", onSystemWake);
    hs.distributednotifications.off(FROM_FINDER, onFinder);
    busy = false;
    settle?.stop();
    retry?.stop();
    audit?.stop();
    watcher?.stop();
    network?.stop();
    dropbox.onReach(null);
    noNetwork = noDropbox = waking = false;
    dropbox.allowWrites(null);
    dropbox.onRedirect(null);
    problems.clear();
    asking = [];
    photo = space = null;
    spaceAt = 0;
    changed = new Map();
    everything = true;
    ignoreText = null;
    stranded = [];
    if (!keepWindows) windows.closeAll();
    menubar?.destroy();
    store?.close();
    store = choice = links = menubar = network = watcher = settle = retry = audit = account = null;
}

const spoon = {
    folder: null, // the one you selected, from settings.json
    remote: "", // all of Dropbox
    at: null, works: null, // set by init.js: the Spoon's own folder, and what to call after a sync that worked
    init: start,
    start, stop, login, sync, pause,
    shutdown: stop,
    status: () => ({ folder: spoon.folder, remote: spoon.remote, state: stateText(), paused: store?.get("paused") === "1", offline: offline(), busy, pending: changed.size, account: account?.email ?? null, items: store?.count() ?? null, recent: recent.map((r) => r.text), space, photo: !!photo,
        problems: [...problems.values()], asking: asking.map((a) => ({ side: a.side, files: a.files })), off: choice?.chosen() ?? [], kept: choice?.kept() ?? [], stranded }),
    // For tests: works on another pair of folders until Hammerspoon starts again
    use: (folder, remote) => { stop(); spoon.folder = folder; spoon.remote = remote; start(); },
    copyLinks, addToFinder, checkFinder, openSetup, openSettings,
    setup: { state: setupState, useFolder, unsuitable, showExtras }, // for tests
    command: cli.command, answer: cli.answer, // for bin/nimble-sync
    linkFor: (path) => links.linkFor(path), // for tests
    folders, // for tests and other scripts
    woke,
    // For tests: notices nothing, like during sleep
    deaf: () => { watcher?.stop(); listening++; },
    // For tests: answers yes to waiting deletions
    approve: () => { const a = asking[0]; if (a) approved = { side: a.side, files: a.files }; return sync({ retry: true }); },
};
module.exports = spoon;
