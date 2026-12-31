"use strict";
// Nimble Sync's own windows. Each is a web page that asks the app things with ask(), see page.js.
const { sleep } = require("./dropbox.js");
const open = new Map(); // name -> { window, web, answer }

function close(name) {
    const w = open.get(name);
    open.delete(name);
    w?.window.destroy();
}
// file: the page. answer(what, args): gives or promises the answer to a question from the page
// fit: the page says how high it is. done: questions that close the window once answered
function openWindow(name, { file, w = 520, h = 620, fit = false, resize = false, done = [], closed = () => {}, answer }) {
    const app = hs.application.matchingBundleID(hs.appinfo.bundleIdentifier);
    const old = open.get(name);
    if (old) { old.window.show(); app?.activate(); return; }
    const read = (f) => hs.fs.read(`${__dirname}/${f}`);
    const page = read(file).replace("/*STYLE*/", () => read("page.css")).replace("/*PAGE*/", () => read("page.js")).replace("/*SELECTION*/", () => read("selection.js"));
    const web = hs.ui.webview(), mine = { web, window: null };
    const screen = (hs.screen.main() ?? hs.screen.primary()).frame;
    web.onMessage("app", ({ id, what, ...args }) => {
        (async () => {
            const here = () => open.get(name) === mine;
            const say = (value, error) => { if (here()) web.execJS(`reply(${Number(id)}, ${JSON.stringify(value ?? null)}, ${JSON.stringify(error ?? null)})`); };
            try {
                if (what === "close") { await sleep(0); return close(name); }
                if (what === "height") {
                    if (fit && here()) { const f = mine.window.getFrame(); mine.window.setFrame({ x: f.x, y: f.y, w: f.w, h: Math.min(args.h + 32, screen.h - 80) }); }
                    return say(true);
                }
                say(await answer(what, args));
                if (done.includes(what) && here()) close(name);
            }
            catch (e) { say(null, e.message ?? String(e)); }
        })();
        return true;
    }).loadHTML(page);
    const high = Math.min(h, screen.h - 80);
    mine.window = hs.ui.window({ x: screen.x + (screen.w - w) / 2, y: screen.y + (screen.h - high) / 3, w, h: high })
        .windowTitle("Nimble Sync").titled(true).closable(true).allowResize(resize).allowKeyboardFocus(true)
        .webview(web).frame({ w: "100%", h: "100%" })
        .onDestroy(() => { if (open.get(name) === mine) open.delete(name); closed(); });
    open.set(name, mine);
    mine.window.show();
    app?.activate();
}
module.exports = { openWindow, close, closeAll: () => { for (const name of [...open.keys()]) close(name); }, web: (name) => open.get(name)?.web ?? null,
    // Runs something in a page, if it's open
    tell: (name, code) => { open.get(name)?.web.execJS(code); } };
