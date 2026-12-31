"use strict";
// Does init.js fall back to the previous version when this one is incomplete? Runs in Node with a stand-in for hs.fs
const fs = require("fs"), os = require("os"), path = require("path"), assert = require("assert");
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ns-"))), dir = path.join(home, "Spoon"), before = globalThis.hs, error = console.error;
fs.mkdirSync(dir); fs.mkdirSync(path.join(home, "Library/Application Support/NimbleSync"), { recursive: true });
fs.copyFileSync(path.join(__dirname, "../init.js"), path.join(dir, "init.js"));
globalThis.hs = { fs: { homeDirectory: () => home, list: (p) => fs.readdirSync(p), read: (p) => fs.readFileSync(p, "utf8"), exists: (p) => fs.existsSync(p), mkdir: (p) => { fs.mkdirSync(p); return true; },
    write: (p, t) => { fs.writeFileSync(p, t); return true; }, deletePath: (p) => { fs.rmSync(p, { recursive: true }); return true; }, move: (a, b) => { fs.renameSync(a, b); return true; } } };
const put = (name, text) => fs.writeFileSync(path.join(dir, name), text);
const version = (n, start = "") => `const part = require("./part.js"); module.exports = { n: ${n}, part, start() { ${start} }, stop() {} };`;
const load = () => { delete require.cache[path.join(dir, "init.js")]; return require(path.join(dir, "init.js")); };
try {
    console.error = () => {};
    put("main.js", version(1));
    assert.throws(load, /part/, "nothing to fall back to");
    put("part.js", "module.exports = 1");
    let s = load();
    assert.deepStrictEqual([s.n, s.at, s.fellBack], [1, dir, undefined]);
    put("main.js", version(2, "throw new Error('broken')"));
    assert.throws(load, /broken/, "not kept before it has synced");
    put("main.js", version(1)); s = load(); s.works();
    put("main.js", version(2).replace("part.js", "new.js"));
    s = load();
    assert.deepStrictEqual([s.n, s.part, s.at], [1, 1, dir], "a missing file"); assert.match(s.fellBack, /new\.js/); assert.ok(!s.works);
    put("new.js", "module.exports = 2"); s = load();
    assert.deepStrictEqual([s.n, s.part, s.fellBack], [2, 2, undefined], "complete again"); s.works();
    put("main.js", version(3, "throw new Error('broken')")); s = load();
    assert.deepStrictEqual([s.n, s.fellBack], [2, "broken"], "doesn't start");
    put("main.js", "half a fi("); assert.strictEqual(load().n, 2, "half a file");
}
finally { console.error = error; globalThis.hs = before; fs.rmSync(home, { recursive: true }); }
console.log("loader: ok");
