"use strict";
// Nimble Sync: keeps a folder on this Mac and one in Dropbox the same.
// dropbox.js refuses to change anything outside the Dropbox folder named at the bottom.

// Spoonfeeder restarts a spoon by reading only init.js again, so make sure the other files are read again too
for (const file of Object.keys(require.cache))
    if (file.startsWith(__dirname + "/") && !file.endsWith("/init.js")) delete require.cache[file];

const { key, neverSynced, parseIgnore } = require("./paths.js");
const { plan, scope } = require("./plan.js");
const { openStore } = require("./store.js");
const dropbox = require("./dropbox.js");
const { scan, isThere } = require("./local.js");
const { did, will } = require("./words.js");
const { folderChoice } = require("./folders.js");
const { openPicker, closePicker } = require("./picker.js");
const { portrait, storage, plan: planName } = require("./account.js");
const { execute } = require("./execute.js");
const { linkMaker } = require("./links.js");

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
    const take = (p) => {
        store.apply(p);
        for (const e of p.entries) if (e[".tag"] === "folder") choice.follow((e.path_display ?? e.path_lower).slice(spoon.remote.length + 1), e.id);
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
    else { page = await rebuild(); everything = true; }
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
            if (known > 10 && !(hs.fs.list(spoon.folder) ?? []).some((n) => !neverSynced(n))) throw new Error("The local folder is empty or missing. Stopped, so nothing gets deleted from Dropbox");
            if (known > 10 && !store.count()) throw new Error("Dropbox looks empty. Stopped, so nothing gets deleted on this Mac");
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
const otherClient = () => Object.entries(OTHERS).find(([id]) => hs.application.matchingBundleID(id))?.[1] ?? null;

// Looks, acts, and looks again until nothing is left to do.
// retry: also try again what recently failed. full: look at everything. reread: and read every file again
async function sync({ retry: retryNow = false, full = false, reread = false } = {}) {
    if (!store || !account) return "Not logged in";
    if (store.get("paused") === "1") { setState("Paused"); return "Paused"; }
    if (full) everything = true;
    const other = otherClient();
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
        stuck = left && !total ? stuck + 1 : 0;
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

// Runs something that must not happen during a sync
async function alone(work) {
    const mine = run;
    if (!account) throw new Error("Not logged in to Dropbox");
    while (busy) { await dropbox.sleep(0.3); if (mine !== run) throw new Error("Nimble Sync was stopped"); }
    busy = true;
    try { return await work(mine); }
    finally { if (mine === run) { busy = false; if (again) soon(); } }
}
const folders = {
    chosen: async () => {
        // Before the first sync there is no list to choose from yet
        if (store.get("complete") !== "1") await alone((mine) => pull(mine)).finally(() => { if (store?.get("paused") === "1") setState("Paused"); });
        return choice.chosen();
    },
    folders: ({ path }) => choice.folders(path),
    preview: async ({ off }) => { await sync({ retry: true }); return alone(async (mine) => { loadIgnore(); await pull(mine); return choice.preview(off); }); },
    apply: async ({ off, onlyHere }) => {
        const { on, failed } = await alone(async (mine) => { loadIgnore(); await pull(mine); return choice.apply(off, onlyHere); });
        on.forEach(mark);
        sync();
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
        for (const path of paths) urls.push(await links.linkFor(path, (name) => { waited = true; toast(`${name} is still being uploaded. The link follows`); }));
        // You copied something else during a long upload: don't throw that away
        if (waited && hs.pasteboard.changeCount !== before) return hs.notify.show("Dropbox link is ready", "You copied something else meanwhile. Click to copy the link", () => { hs.pasteboard.writeString(urls.join("\n")); });
        hs.pasteboard.writeString(urls.join("\n"));
        toast(urls.length === 1 ? "Dropbox link copied" : `${urls.length} Dropbox links copied`);
    }
    catch (e) { log(`ERROR Link: ${errorText(e)}`); toast(errorText(e)); }
}

// ---- Login ----
function login() {
    hs.ui.dialog("Connect Nimble Sync to Dropbox")
        .informativeText("Your browser opens so you can approve access. The login is stored in your Keychain.")
        .buttons(["Log in", "Paste a code instead", "Cancel"])
        .onButton((i) => { if (i < 2) beginLogin(i === 0).catch((e) => fail("Login", e)); })
        .show();
}

async function beginLogin(useRedirect) {
    await dropbox.startLogin(useRedirect);
    setState("Waiting for approval in the browser");
    if (!useRedirect)
        hs.ui.textPrompt("Paste the code from Dropbox")
            .buttons(["Connect", "Cancel"])
            .onButton((i, code) => { if (i === 0 && code.trim()) completeLogin(code).catch((e) => fail("Login", e)); })
            .show();
}

async function completeLogin(code, state) {
    const scopes = await dropbox.finishLogin(code, state);
    log(`Logged in. Permissions: ${scopes.join(", ")}`);
    if (!scopes.includes("files.content.write")) toast("This login can't write. Turn on the write permissions in the Dropbox App Console");
    toast("Nimble Sync is connected to Dropbox");
    begin();
}

// Nothing is synced until you say so
async function welcome() {
    const { used } = await dropbox.call("users/get_space_usage");
    const { stdout } = await hs.task.runAsync("/bin/df", ["-k", spoon.folder]);
    const free = Number(stdout.trim().split("\n").pop().split(/\s+/)[3]) * 1024;
    const empty = !(hs.fs.list(spoon.folder) ?? []).some((n) => !neverSynced(n));
    const fits = !empty || used < free - 1024 ** 3;
    const gb = (n) => `${(n / 1024 ** 3).toFixed(1)} GB`;
    const choose = () => { openPicker((what, args) => folders[what](args)); };
    const does = fits ? [["Start syncing", () => { pause(false); }], ["Choose folders first", choose], ["Not now", () => {}]] : [["Choose folders", choose], ["Not now", () => {}]];
    hs.ui.dialog("Start syncing with Dropbox?")
        .informativeText(`${spoon.folder} and ${spoon.remote ? `Dropbox${spoon.remote}` : `your whole Dropbox (${gb(used)})`} will be kept the same. This Mac has ${gb(free)} free.\n\n`
            + (fits ? "" : "That is not enough for everything, so choose which folders you want here. ")
            + "Quit other apps that sync this folder first. When you're ready, choose Resume from the menu.")
        .buttons(does.map(([title]) => title))
        .onButton((i) => { does[i]?.[1](); })
        .show();
}

// Builds the Finder extension on this Mac, so macOS doesn't treat it as a download
const FINDER_APP = `${HOME}/Applications/Nimble Sync Finder.app`;
async function addToFinder() {
    try { await hs.task.runAsync("/usr/bin/xcode-select", ["-p"]); }
    catch {
        hs.task.runAsync("/usr/bin/xcode-select", ["--install"]).catch(() => {});
        return toast("This needs Apple's Command Line Tools. Install them, then choose this again");
    }
    toast("Building the Finder extension…");
    try { await hs.task.runAsync("/bin/bash", [`${__dirname}/finder/build.sh`], { environment: { HOME, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" } }); toast("Copy Dropbox Link is now in Finder's right-click menu"); }
    catch (e) { fail("Finder extension", new Error(e.stderr?.trim().split("\n").pop() || errorText(e))); toast("Could not build the Finder extension. See the activity log"); }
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
        const isNew = store.get("complete") !== "1" && !store.baseFiles() && store.get("welcomed") !== "1";
        if (isNew) { store.set("welcomed", "1"); store.set("paused", "1"); }
        if (!hs.fs.exists(spoon.folder) && !store.base().size) hs.fs.mkdir(spoon.folder);
        if (isNew) welcome().catch((e) => fail("First start", e));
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
        { title: "Choose folders…", disabled: !account, fn: () => { openPicker((what, args) => folders[what](args)); } },
        ...stranded.map((path) => ({ title: `Not synced: ${path} is unticked, but exists on this Mac`, fn: () => { reveal(path); } })),
        ...(hs.fs.exists(FINDER_APP) ? [] : [{ title: "Add Copy Dropbox Link to Finder…", fn: () => { addToFinder(); } }]),
        { title: paused ? "Resume" : "Pause", disabled: !account, fn: () => { pause(!paused); } },
        { title: lastCheck ? `Open report (${lastCheck.toLocaleTimeString()})` : "Open report", disabled: !hs.fs.exists(REPORT), fn: open(REPORT) },
        { title: "Open activity log", disabled: !hs.fs.exists(LOG), fn: open(LOG) },
        { title: "-" },
        account ? { title: "Log out", fn: () => { run++; busy = false; dropbox.logout(); account = null; setState("Logged out"); } }
            : { title: "Log in to Dropbox…", fn: login },
    ];
}

function pause(yes) {
    store.set("paused", yes ? "1" : "0");
    log(yes ? "Paused" : "Resumed");
    if (!yes) return sync({ retry: true });
    if (!busy) setState("Paused");
}

const askTitle = (a) => a.side === "deleteRemote" ? `Delete ${a.files} files from Dropbox?` : `Move ${a.files} files on this Mac to the Trash?`;
function ask(a) {
    const remote = a.side === "deleteRemote";
    hs.ui.dialog(askTitle(a))
        .informativeText(`They were deleted ${remote ? "on this Mac" : "on Dropbox"}:\n` + a.actions.slice(0, 8).map((x) => x.path).join("\n") + (a.actions.length > 8 ? "\n…" : ""))
        .buttons(["Not now", remote ? "Delete" : "Move to Trash"])
        .onButton((i) => { if (i === 1) { approved = { side: a.side, files: a.files }; sync({ retry: true }); } })
        .show();
}

function start() {
    if (store) return;
    hs.fs.mkdir(STATE);
    // Left behind if Hammerspoon quit during a scan
    for (const file of hs.fs.list(STATE) ?? []) if (file.startsWith("scan-") || file.startsWith("incoming-")) hs.fs.deletePath(`${STATE}/${file}`);
    dropbox.allowWrites(spoon.remote);
    store = openStore(`${STATE}/state${spoon.remote.replace(/\//g, "-")}.db`, spoon.remote);
    choice = folderChoice({ store, root: spoon.folder, prefix: spoon.remote, stateDir: STATE, rules: (path, isDir) => rules(path, isDir), log });
    const made = store;
    links = linkMaker({ store, root: spoon.folder, prefix: spoon.remote, isIgnored: ignored, trouble: (path) => problems.get(key(path))?.error,
        isPaused: () => made.get("paused") === "1", stopped: () => store !== made });
    hs.distributednotifications.on(FROM_FINDER, onFinder);
    menubar = hs.menubar.create(false, "NimbleSync");
    icon = HSImage.fromSymbol("arrow.triangle.2.circlepath");
    if (icon) icon.template = true;
    menubar.setMenu(menu);
    warned = null;
    showState();
    watchNetwork();
    hs.power.on("systemDidWake", onSystemWake);
    dropbox.onRedirect((params) => {
        if (params.error) return fail("Login", new Error(params.error_description ?? params.error));
        completeLogin(params.code ?? "", params.state).catch((e) => fail("Login", e));
    });
    hs.task.runAsync("/usr/sbin/scutil", ["--get", "ComputerName"]).then((r) => { macName = r.stdout.trim() || macName; }, () => {});
    dropbox.isLoggedIn().then((yes) => yes ? begin() : setState("Not logged in"), (e) => fail("Keychain", e));
}

function stop() {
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
    closePicker();
    menubar?.destroy();
    store?.close();
    store = choice = links = menubar = network = watcher = settle = retry = audit = account = null;
}

const spoon = {
    folder: `${HOME}/Dropbox`,
    remote: "", // all of Dropbox
    init: start,
    start, stop, login, sync, pause,
    shutdown: stop,
    status: () => ({ folder: spoon.folder, remote: spoon.remote, state: stateText(), offline: offline(), busy, pending: changed.size, account: account?.email ?? null, items: store?.count() ?? null, recent: recent.map((r) => r.text), space, photo: !!photo,
        problems: [...problems.values()], asking: asking.map((a) => ({ side: a.side, files: a.files })), off: choice?.chosen() ?? [], stranded }),
    // For tests: works on another pair of folders until Hammerspoon starts again
    use: (folder, remote) => { stop(); spoon.folder = folder; spoon.remote = remote; start(); },
    copyLinks,
    linkFor: (path) => links.linkFor(path), // for tests
    folders, // for tests and other scripts
    woke,
    // For tests: notices nothing, like during sleep
    deaf: () => { watcher?.stop(); listening++; },
    // For tests: answers yes to waiting deletions
    approve: () => { const a = asking[0]; if (a) approved = { side: a.side, files: a.files }; return sync({ retry: true }); },
};
module.exports = spoon;
