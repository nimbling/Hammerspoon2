"use strict";
// Nimble Sync can update itself: its own files may be in the folder it syncs. They arrive one by one, and
// Spoonfeeder reloads as soon as one does, so this version may be incomplete. Then the last version that
// synced properly runs instead, and downloads the rest. Keep this file small and on its own: no other files needed.
const STATE = `${hs.fs.homeDirectory().replace(/\/$/, "")}/Library/Application Support/NimbleSync`;
const PREVIOUS = `${STATE}/previous`;

function load(folder) {
    // Spoonfeeder restarts a Spoon by reading only init.js again, so make sure the other files are read again too
    for (const file of Object.keys(require.cache))
        if (file.startsWith(folder + "/") && file !== __filename) delete require.cache[file];
    const spoon = require(`${folder}/main.js`);
    spoon.at = __dirname;
    try { spoon.start(); }
    catch (e) { try { spoon.stop(); } catch { } throw e; }
    return spoon;
}
// The files as they are now, to keep once this version has shown that it can sync
function remember() {
    const files = hs.fs.list(__dirname).filter((f) => /\.(js|html|css)$/.test(f)).map((f) => [f, hs.fs.read(`${__dirname}/${f}`)]);
    return () => {
        const fresh = `${PREVIOUS}-new`;
        if (hs.fs.exists(fresh)) hs.fs.deletePath(fresh);
        hs.fs.mkdir(fresh);
        for (const [name, text] of files) if (!hs.fs.write(`${fresh}/${name}`, text)) return;
        if (hs.fs.exists(PREVIOUS)) hs.fs.deletePath(PREVIOUS);
        hs.fs.move(fresh, PREVIOUS);
    };
}

let spoon;
try {
    spoon = load(__dirname);
    const keep = remember();
    spoon.works = () => { spoon.works = null; keep(); };
}
catch (e) {
    if (!hs.fs.exists(`${PREVIOUS}/main.js`)) throw e;
    const why = e?.message ?? String(e);
    console.error(`Nimble Sync: this version is incomplete or doesn't start, so the previous one runs. ${why}`);
    spoon = load(PREVIOUS);
    spoon.fellBack = why;
}
module.exports = spoon;
