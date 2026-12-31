"use strict";
const assert = require("node:assert");
const S = require("../selection.js");
const tree = { "": ["A", "B", "Caf\u00e9"], A: ["A/x", "A/y", "A/z"], "A/x": ["A/x/1", "A/x/2"], B: [] };
const kids = (p) => tree[p] ?? [];
const list = (off) => [...off.values()].sort();
let off = S.make([]);
off = S.set(off, "A", false, kids);
assert.deepEqual([S.status(off, "A"), S.status(off, "A/x/1"), S.status(off, "B")], ["off", "off", "on"]);
// One folder deep inside a folder that is off
off = S.set(off, "A/x/1", true, kids);
assert.deepEqual(list(off), ["A/x/2", "A/y", "A/z"]);
assert.deepEqual([S.status(off, "A"), S.status(off, "A/x"), S.status(off, "A/x/1"), S.status(off, "A/y")], ["some", "some", "on", "off"]);
assert.deepEqual(list(S.set(off, "A", true, kids)), []);        // on again, completely
assert.deepEqual(list(S.set(off, "A", false, kids)), ["A"]);    // off swallows what was off inside it
assert.deepEqual(list(S.set(S.make(["A"]), "A/x", false, kids)), ["A"]); // already off
assert(S.isOff(S.make(["cafe\u0301"]), "Caf\u00e9/foto.jpg") && !S.isOff(S.make(["A"]), "AB/x"));
assert.deepEqual(S.compare(S.make(["A"]), off), { off: [], on: ["A"] });
assert.deepEqual(S.compare(S.make(["A/y"]), S.make(["A"])), { off: ["A"], on: [] });
assert.deepEqual(S.compare(S.make(["A"]), S.make(["A", "B"])), { off: ["B"], on: [] });
// Only the highest folders count
assert.deepEqual(list(S.make(["A/x/1", "A", "a/X", "AB"])), ["A", "AB"]);
assert.deepEqual(S.count(S.make(["A/y", "A/z"]), kids), { on: 3, off: 2 }); // A/x, B and Caf\u00e9; A itself is partly on
assert.deepEqual(S.count(S.make(["A", "A/x/1"]), kids), { on: 2, off: 1 });
const ask = [];
assert.equal(S.count(S.make(["A/y"]), (p) => p ? null : tree[""], (p) => ask.push(p)), null);
assert.deepEqual(ask, ["A"]);
assert.equal(S.words({ on: 65, off: 1 }), "65 folders selected, 1 folder excluded");
console.log("selection: all cases passed");
