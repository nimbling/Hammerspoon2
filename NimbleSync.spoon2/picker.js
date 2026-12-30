"use strict";
// The window for choosing folders. The page is picker.html; this passes its questions on.
const { sleep } = require("./dropbox.js");
let current = null; // { window, web }

function close() {
    const c = current;
    current = null;
    c?.window.destroy();
}

// answer(what, args): gives or promises the answer to a question from the page
function openPicker(answer) {
    const app = hs.application.matchingBundleID(hs.appinfo.bundleIdentifier);
    if (current) { current.window.show(); app?.activate(); return; }
    const page = hs.fs.read(`${__dirname}/picker.html`).replace("/*SELECTION*/", () => hs.fs.read(`${__dirname}/selection.js`));
    const web = hs.ui.webview();
    const mine = { web, window: null };
    web.onMessage("picker", ({ id, what, ...args }) => {
        (async () => {
            const say = (value, error) => { if (current === mine) web.execJS(`reply(${Number(id)}, ${JSON.stringify(value ?? null)}, ${JSON.stringify(error ?? null)})`); };
            try {
                if (what === "close") { await sleep(0); return close(); }
                say(await answer(what, args));
                if (what === "apply") close();
            }
            catch (e) { say(null, e.message ?? String(e)); }
        })();
        return true;
    }).loadHTML(page);
    const f = (hs.screen.main() ?? hs.screen.primary()).frame, w = 520, h = Math.min(620, f.h - 80);
    mine.window = hs.ui.window({ x: f.x + (f.w - w) / 2, y: f.y + (f.h - h) / 3, w, h })
        .windowTitle("Nimble Sync").titled(true).closable(true).allowResize(true).allowKeyboardFocus(true)
        .webview(web).frame({ w: "100%", h: "100%" })
        .onDestroy(() => { if (current === mine) current = null; });
    current = mine;
    mine.window.show();
    app?.activate();
}

module.exports = { openPicker, closePicker: close, pickerWeb: () => current?.web ?? null };
