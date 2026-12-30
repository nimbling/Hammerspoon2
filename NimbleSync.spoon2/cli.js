"use strict";
// Answers questions from bin/nimble-sync. hs2 can't wait for a promise, so a question gets an id, and the answer is fetched later.
const FINE = 0, ATTENTION = 1, NOT_SYNCING = 2, NOT_FINISHED = 3;
const { sleep } = require("./dropbox.js");

// app: { status(), sync(), compare(path), other(), pause(yes), linkFor(full), inside(full), logFile }
function commandLine(app) {
    const answers = new Map(); // id -> null while busy, or the answer
    const notSyncing = () => {
        const s = app.status();
        if (!s.account) return "Not logged in to Dropbox";
        return s.paused || s.state.startsWith("Stopped") ? s.state : null;
    };
    const list = (items) => items.slice(0, 10).map((i) => `  ${i.path}: ${i.why}`).join("\n") + (items.length > 10 ? `\n  and ${items.length - 10} more` : "");
    const nameOf = (path) => path || "the whole folder";

    // The labels are the same as Maestral's, so scripts that read those keep working
    function report(c) {
        const s = app.status(), off = notSyncing();
        const errors = c ? c.problems : s.problems;
        const code = off ? NOT_SYNCING : errors.length || s.asking.length || s.offline ? ATTENTION : c && !c.same ? NOT_FINISHED : FINE;
        const lines = [`Status       ${s.state}`, `Sync errors  ${errors.length}`];
        if (c) lines.push(`Path         ${nameOf(c.path)}`, `Same         ${c.same ? "yes" : `no, ${c.waiting.length} to go`} (${c.files} files)`);
        if (errors.length) lines.push("", ...errors.slice(0, 10).map((p) => `  Could not ${p.what}: ${p.error}`));
        if (s.asking.length) lines.push("", "  Deletions are waiting for your answer in the menu");
        if (c?.waiting.length) lines.push("", list(c.waiting));
        return { code, lines, data: { code, state: s.state, errors: errors.map(({ path, what, error }) => ({ path, what, error })), waitingForAnswer: s.asking.length > 0, offline: s.offline,
            ...(c ? { path: c.path, same: c.same, files: c.files, waiting: c.waiting.slice(0, 100), waitingCount: c.waiting.length } : {}) } };
    }
    const show = (r, json, text = r.lines.join("\n")) => [r.code, json ? JSON.stringify(r.data) : text];

    const commands = {
        async status({ path, json }) {
            if (await app.other()) await app.sync(); // stops, and says why
            return show(report(path && !notSyncing() ? await app.compare(app.inside(path)) : null), json);
        },
        async wait({ path, timeout, json }) {
            const until = Date.now() + timeout * 1000, inside = path ? app.inside(path) : "";
            for (;;) {
                const off = notSyncing();
                if (off) return show(report(null), json, off);
                await app.sync();
                const r = report(await app.compare(inside));
                if (r.code === FINE) return show(r, json, `Same on Dropbox: ${nameOf(inside)} (${r.data.files} files)`);
                // Without a connection it can still come good before the time is up
                if (r.code === ATTENTION && !r.data.offline) return show(r, json);
                if (Date.now() >= until) return show(r, json, `Not finished after ${timeout} seconds\n${r.lines.join("\n")}`);
                await sleep(1);
            }
        },
        async log({ path, lines }) {
            const inside = path ? app.inside(path) : "";
            const all = (hs.fs.read(app.logFile) ?? "").trimEnd().split("\n");
            return [FINE, all.filter((l) => l.includes(inside)).slice(-lines).join("\n")];
        },
        async link({ path }) { return [FINE, await app.linkFor(path)]; },
        async sync() {
            const text = await app.sync({ retry: true, full: true }), r = report(null);
            return [r.code, text];
        },
        async pause() { app.pause(true); return [FINE, "Paused"]; },
        async resume() { await app.pause(false); const r = report(null); return [r.code, r.data.state]; },
    };

    function command(id, what, args) {
        answers.set(id, null);
        const done = ([code, text]) => { answers.set(id, `${code}\n${text}`); hs.timer.doAfter(60, () => { answers.delete(id); }); };
        (async () => commands[what](args))().then(done, (e) => done([ATTENTION, e.message ?? String(e)]));
    }
    function answer(id) {
        if (!answers.has(id)) return "unknown";
        return answers.get(id) ?? "busy";
    }
    return { command, answer };
}

module.exports = { commandLine };
