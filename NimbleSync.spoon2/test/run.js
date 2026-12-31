"use strict";
const assert = require("node:assert");
const { key, neverSynced, parseIgnore } = require("../paths.js");

// Names
assert.equal(key("Caf\u00e9/HueMe.jsx"), key("cafe\u0301/hueme.jsx"));
assert(neverSynced("a/.DS_Store") && neverSynced("x/~ai-12_.tmp") && neverSynced("Chair/.~X.lock") && !neverSynced("a/b.txt"));

// Ignore rules
let ig = parseIgnore("Scripts/Fake 3D/test/logs/\n/Home/AGENTS.md\nnode_modules\n*.log\n!keep.log\n# note\nfoo/**/bar\n/a [1]/x\\ \n");
const yes = (p, d) => assert(ig(p, d), "should ignore " + p), no = (p, d) => assert(!ig(p, d), "should keep " + p);
yes("Scripts/Fake 3D/test/logs", true); yes("Scripts/Fake 3D/test/logs/a.txt"); no("Scripts/Fake 3D/test/logs2/a.txt");
no("Scripts/Fake 3D/test/logs", false); no("x/Scripts/Fake 3D/test/logs/a");
yes("Home/AGENTS.md"); no("Other/AGENTS.md"); no("Home/AGENTS.md2"); no("Home/AGENTSxmd");
yes("a/node_modules", true); yes("node_modules/x/y.js"); no("my_node_modules/x");
yes("a/b.log"); no("a/keep.log"); yes("foo/bar"); yes("foo/a/b/bar/c"); no("xfoo/bar");
assert(!parseIgnore("")("anything", false));
ig = parseIgnore("/p/*/*\n!/p/*/memory/\n");
no("p/a", true); yes("p/a/x.jsonl"); yes("p/a/s", true); yes("p/a/s/y"); no("p/a/memory", true); no("p/a/memory/n.md"); yes("p/a/s/memory/n.md");

console.log("paths: all cases passed");

require("./words.js");
require("./selection.js");
require("./maestral.js");
require("./plan.js");
require("./loader.js");
