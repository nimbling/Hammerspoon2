"use strict";
// Real test against Dropbox, inside the test folder only. Run in Hammerspoon with NimbleSync loaded:
//   require(".../NimbleSync.spoon2/test/live.js").start()   then read globalThis.nsLive
// Local changes are made with the shell; the "other computer" is played through the API.
const D = require("../dropbox.js");
const { key } = require("../paths.js");
const { scan, hashFiles } = require("../local.js");
const S = () => hs.spoons.NimbleSync;
const T = globalThis.nsLive = { passed: [], failed: [], running: null, done: false };
const TEMP = hs.fs.tempDirectory().replace(/\/$/, "") + "/nimble-sync-live";

// These tests delete everything in their folder, so they never run anywhere else
const TEST = { folder: `${hs.fs.homeDirectory().replace(/\/$/, "")}/Nimble Sync Test`, remote: "/Nimble Sync Test" };
const safe = () => { if (S().folder !== TEST.folder || S().remote !== TEST.remote || S().status().folder !== TEST.folder) throw new Error("Not in the test folder"); };
const ready = async () => { for (let i = 0; i < 120 && !(S().status().account && !S().status().busy); i++) await D.sleep(0.5); };
const sh = (script) => safe() ?? hs.task.runAsync("/bin/bash", ["-c", `set -e; cd "$ROOT"; ${script}`], { environment: { ROOT: S().folder, PATH: "/usr/bin:/bin", LC_ALL: "en_US.UTF-8" } });
const same = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}\n  got      ${JSON.stringify(a)}\n  expected ${JSON.stringify(b)}`); };
const ok = (value, what) => { if (!value) throw new Error(what); };

// The other computer
const there = (path) => `${S().remote}/${path}`;
const other = {
    async list() {
        const out = new Map();
        let page = await D.call("files/list_folder", { path: S().remote, recursive: true });
        for (;;) {
            for (const e of page.entries) { const p = e.path_display.slice(S().remote.length + 1); if (p) out.set(key(p), { path: p, dir: e[".tag"] === "folder", hash: e.content_hash ?? null, rev: e.rev, modified: e.client_modified }); }
            if (!page.has_more) return out;
            page = await D.call("files/list_folder/continue", { cursor: page.cursor });
        }
    },
    async write(path, text) {
        await hs.task.runAsync("/bin/mkdir", ["-p", TEMP]);
        const name = `f${Date.now()}${Math.floor(hs.timer.absoluteTime() % 1e6)}`;
        hs.fs.write(`${TEMP}/${name}`, text);
        const { hash } = (await hashFiles(TEMP, TEMP, [name])).get(name);
        const old = (await other.list()).get(key(path));
        return D.upload(there(path), `${TEMP}/${name}`, { rev: old?.rev ?? null, hash, size: hs.fs.attributes(`${TEMP}/${name}`).size, modified: 1600000000 });
    },
    mkdir: (path) => D.call("files/create_folder_v2", { path: there(path), autorename: false }),
    remove: (path) => D.call("files/delete_v2", { path: there(path) }),
    move: (from, to) => D.call("files/move_v2", { from_path: there(from), to_path: there(to), autorename: false }),
};
const read = async (path) => (await sh(`cat ${JSON.stringify(path).replace(/\$/g, "\\$")}`)).stdout;

async function settle() {
    await D.sleep(1.5); // the file watcher reports with a delay
    for (let i = 0; i < 40; i++) {
        const text = await S().sync({ retry: true });
        const s = S().status();
        if (!s.busy && /^(Up to date|Waiting for|\d+ problem)/.test(text) && !text.includes("done") && !s.pending) return text;
        await D.sleep(1);
    }
    throw new Error(`doesn't settle: ${JSON.stringify(S().status())}`);
}
// Both sides equal, seen fresh and independent of what the app believes
async function equal() {
    const { items } = await scan(S().folder, TEMP);
    const mine = items.map((i) => [key(i.path), i.path.split("/").pop().normalize("NFC"), i.dir, i.hash]).sort((a, b) => a[0] < b[0] ? -1 : 1);
    const theirs = [...await other.list()].map(([k, i]) => [k, i.path.split("/").pop().normalize("NFC"), i.dir, i.hash]).sort((a, b) => a[0] < b[0] ? -1 : 1);
    const a = mine.map((x) => x.join("|")), b = theirs.map((x) => x.join("|"));
    same([a.filter((x) => !b.includes(x)).slice(0, 8), b.filter((x) => !a.includes(x)).slice(0, 8)], [[], []], "the two sides differ, [only here], [only in Dropbox]");
    return new Map(theirs.map((x) => [x[0], x]));
}
// Changes on both sides happen while paused, so they meet in one sync
async function apart(work) { S().pause(true); while (S().status().busy) await D.sleep(0.3); await work(); await S().pause(false); await settle(); return equal(); }
const names = (map) => [...map.keys()];

const tests = {
    async "awkward names"() {
        const all = await apart(() => sh(`mkdir -p "map met spatie/diep/er"; echo 1 > "map met spatie/diep/er/a.txt"; echo 2 > "café.txt"; n=$(printf 'cafe\\xcc\\x81'); echo 3 > "map met spatie/$n 2.txt"
            echo 4 > "quote's \\"dubbel\\".txt"; echo 5 > '$HOME \`x\` #1 & %20.txt'; echo 6 > -streepje; echo 7 > "🌈 emoji.txt"; : > leeg.txt; echo 8 > "日本.txt"; mkdir "lege map"; echo x > .DS_Store`));
        ok(all.size === 13, `expected 13 items, got ${all.size}`);
    },
    async "edit on each side"() {
        await apart(async () => { await sh(`echo een > hier.txt; echo een > daar.txt`); });
        await apart(async () => { await sh(`echo twee > hier.txt`); await other.write("daar.txt", "drie\n"); });
        same([await read("hier.txt"), await read("daar.txt")], ["twee\n", "drie\n"], "contents");
        const stamp = hs.fs.attributes(`${S().folder}/daar.txt`).modificationDate;
        same(stamp, 1600000000, "modification date");
    },
    async "conflict keeps both"() {
        const all = await apart(async () => { await sh(`echo mac > hier.txt`); await other.write("hier.txt", "ander\n"); });
        const copy = names(all).filter((k) => k.startsWith("hier (") && k.endsWith(".txt"));
        same(copy.length, 1, "one copy");
        same([await read("hier.txt"), await read(all.get(copy[0])[1])], ["ander\n", "mac\n"], "contents");
    },
    async "deletions, and a change that wins"() {
        await apart(() => sh(`echo 1 > weg-hier; echo 2 > weg-daar; echo 3 > weg-hier-anders-daar; echo 4 > anders-hier-weg-daar`));
        const all = await apart(async () => {
            await sh(`rm weg-hier weg-hier-anders-daar; echo nieuw > anders-hier-weg-daar`);
            await other.remove("weg-daar"); await other.remove("anders-hier-weg-daar"); await other.write("weg-hier-anders-daar", "nieuw\n");
        });
        same(names(all).filter((k) => k.includes("weg")), ["anders-hier-weg-daar", "weg-hier-anders-daar"], "what is left");
    },
    async "folders renamed on each side"() {
        await apart(() => sh(`mkdir -p r1/sub r2/sub; echo a > r1/a; echo b > r1/sub/b; echo c > r2/c; echo d > r2/sub/d`));
        const before = (await other.list()).get("r1/a");
        const all = await apart(async () => { await sh(`mv r1 r1-nieuw; echo extra > r1-nieuw/extra`); await other.move("r2", "r2-nieuw"); });
        same(names(all).filter((k) => /^r\d/.test(k)), ["r1-nieuw", "r1-nieuw/a", "r1-nieuw/extra", "r1-nieuw/sub", "r1-nieuw/sub/b", "r2-nieuw", "r2-nieuw/c", "r2-nieuw/sub", "r2-nieuw/sub/d"], "folders");
        ok(before && S().status().recent.some((x) => x.includes("r1 renamed to r1-nieuw")), "should be a move, not an upload");
    },
    async "only capitals changed"() {
        await apart(() => sh(`mkdir Groot; echo 1 > Groot/Bestand; echo 2 > Ander; mkdir Verweg; echo 3 > Verweg/x`));
        const all = await apart(async () => { await sh(`mv Groot/Bestand Groot/t; mv Groot/t Groot/bestand; mv Groot t; mv t GROOT; echo 2b > Ander; mv Ander t; mv t ander`); await other.move("Verweg", "t-verweg"); await other.move("t-verweg", "verWEG"); });
        same(["groot", "groot/bestand", "ander", "verweg"].map((k) => all.get(k)?.[1]), ["GROOT", "bestand", "ander", "verWEG"], "capitals");
        same((await sh(`ls`)).stdout.split("\n").filter((n) => /^(groot|ander|verweg)$/i.test(n)).sort(), ["GROOT", "ander", "verWEG"], "capitals on disk");
    },
    async "file and folder swap"() {
        await apart(() => sh(`echo 1 > s1; echo 2 > s2; mkdir s3; echo 3 > s3/x`));
        const all = await apart(async () => { await sh(`rm s1; mkdir s1; echo n > s1/n; rm -r s3; echo f > s3`); await other.remove("s2"); await other.mkdir("s2"); await other.write("s2/m", "m\n"); });
        same(names(all).filter((k) => /^s\d/.test(k)), ["s1", "s1/n", "s2", "s2/m", "s3"], "swapped");
        same(all.get("s3")[2], false, "s3 is a file");
    },
    async "links and program files"() {
        const before = (await equal()).size;
        await sh(`echo doel > doel.txt; ln -s doel.txt koppeling; ln -s /tmp uitgang; echo 1 > programma; chmod 755 programma`);
        await settle();
        const all = await other.list();
        same([all.size - before, all.has("koppeling"), all.has("uitgang")], [2, false, false], "links stay here");
        await apart(() => other.write("programma", "2\n"));
        same(hs.fs.attributes(`${S().folder}/programma`).permissions & 0o777, 0o755, "still executable");
        await sh(`rm doel.txt; ln -s programma doel.txt`); // a file that became a link is not a deletion
        await settle();
        ok((await other.list()).has("doel.txt"), "Dropbox copy must stay");
        await sh(`rm doel.txt koppeling uitgang; echo doel > doel.txt`);
        await settle(); await equal();
    },
    async "someone else is faster"() {
        await apart(() => sh(`echo 1 > race-op; echo 1 > race-neer; echo 1 > race-weg`));
        const { upload, download } = D;
        const patched = require("../dropbox.js");
        let hits = 0;
        try {
            // Another computer saves just before our upload arrives
            await apart(async () => {
                await sh(`echo mijn > race-op`);
                patched.upload = async (path, ...rest) => { if (path.endsWith("/race-op") && !hits++) { patched.upload = upload; await other.write("race-op", "sneller\n"); } return upload(path, ...rest); };
            });
            same([hits > 0, await read("race-op")], [true, "sneller\n"], "Dropbox version wins the name");
            // Dropbox changes again, and so does this Mac, during our download
            hits = 0;
            await apart(async () => {
                await other.write("race-neer", "twee\n");
                patched.download = async (rev, out) => { const r = await download(rev, out); if (!hits++) { patched.download = download; await other.write("race-neer", "drie\n"); await sh(`echo lokaal > race-neer`); } return r; };
            });
        }
        finally { patched.upload = upload; patched.download = download; }
        const all = await equal(), texts = [];
        for (const k of names(all).filter((k) => k.startsWith("race-"))) texts.push(await read(all.get(k)[1]));
        for (const t of ["mijn\n", "sneller\n", "drie\n", "lokaal\n"]) ok(texts.includes(t), `lost: ${t}`);
    },
    async "saved again during our upload"() {
        const patched = require("../dropbox.js"), { upload } = patched;
        const latest = async (path, text, map) => { same(await read(path), text, `newest version of ${path}`); same(names(map).filter((k) => k.startsWith(path.split(".")[0])).length, 1, `no extra copies of ${path}`); };
        await apart(() => sh(`echo 1 > voor.txt; echo 1 > tijdens.txt; dd if=/dev/urandom of=film.bin bs=1m count=150 2>/dev/null`));
        const hit = new Set();
        try {
            // Between our look at the file and the upload, and while the upload is running
            patched.upload = async (path, file, info) => {
                const name = path.split("/").pop();
                if (hit.has(name)) return upload(path, file, info);
                hit.add(name);
                if (name === "voor.txt") { await sh(`echo 3 > voor.txt`); return upload(path, file, info); }
                const going = upload(path, file, info);
                await D.sleep(name === "film.bin" ? 3 : 0.1);
                await sh(name === "film.bin" ? `printf EINDE | dd of=film.bin bs=1 seek=100000000 conv=notrunc 2>/dev/null` : `echo 3 > ${name}`);
                return going;
            };
            await apart(() => sh(`echo 2 > voor.txt; echo 2 > tijdens.txt; printf BEGIN | dd of=film.bin bs=1 conv=notrunc 2>/dev/null`));
        }
        finally { patched.upload = upload; }
        const all = await equal();
        same([...hit].sort(), ["film.bin", "tijdens.txt", "voor.txt"], "all three were interrupted");
        await latest("voor.txt", "3\n", all); await latest("tijdens.txt", "3\n", all);
        same((await sh(`head -c 5 film.bin; tail -c +100000001 film.bin | head -c 5`)).stdout, "BEGINEINDE", "both edits are in the film");
        same(names(all).filter((k) => k.startsWith("film")), ["film.bin"], "no extra copies of the film");
    },
    async "many deletions wait for a yes"() {
        await apart(() => sh(`mkdir veel; for i in $(seq 1 120); do echo "$i" > "veel/$i"; done`));
        S().pause(true); await sh(`rm -r veel; echo door > ondertussen`); await S().pause(false);
        const text = await settle();
        same([text, (await other.list()).has("veel/7"), (await other.list()).has("ondertussen")], ["Waiting for your answer", true, true], "waits, but the rest goes on");
        await S().approve(); await settle();
        ok(!(await equal()).has("veel"), "gone after yes");
    },
    async "stopped halfway"() {
        S().pause(true);
        await sh(`mkdir half; for i in $(seq 1 30); do head -c 200000 /dev/urandom > "half/$i"; done`);
        S().pause(false);
        await D.sleep(4);
        S().stop(); await D.sleep(1); S().start();
        while (!S().status().account || S().status().busy) await D.sleep(0.5);
        await settle(); same(names(await equal()).filter((k) => k.startsWith("half/")).length, 30, "all there");
        ok(!names(await equal()).some((k) => k.startsWith("half") && k.includes("(")), "no false conflicts");
    },
    async "large file, both ways"() {
        await apart(() => sh(`dd if=/dev/urandom of=groot.bin bs=1m count=150 2>/dev/null`));
        await apart(() => other.move("groot.bin", "groot-2.bin"));
        // Comes back as a download: gone here without the app knowing it was ever here
        S().stop(); await sh(`rm groot-2.bin`);
        await hs.task.runAsync("/usr/bin/sqlite3", [`${hs.fs.homeDirectory().replace(/\/$/, "")}/Library/Application Support/NimbleSync/state-Nimble Sync Test.db`, "DELETE FROM base WHERE key = 'groot-2.bin'"]);
        S().start(); while (!S().status().account || S().status().busy) await D.sleep(0.5);
        await settle(); await equal();
        same(hs.fs.attributes(`${S().folder}/groot-2.bin`).size, 150 * 1024 * 1024, "size");
    },
    async "file that is still being written"() {
        const path = `${S().folder}/groeit.bin`;
        const writing = sh(`for i in $(seq 1 10); do head -c 3000000 /dev/urandom >> groeit.bin; sleep 0.7; done; touch -t 202001010000 groeit.bin`);
        await writing; await D.sleep(3); await settle(); await equal();
        const lines = S().status().recent.filter((x) => x.includes("groeit.bin"));
        same([lines.length, lines[0]?.includes("Uploaded"), hs.fs.attributes(path).size], [1, true, 30000000], `uploaded once: ${lines}`);
    },
    async "folder switched off, and on again"() {
        await apart(() => sh(`mkdir -p uit/sub blijft; echo 1 > uit/a; echo 2 > uit/sub/b; echo 3 > blijft/c`));
        const before = names(await other.list()).filter((k) => k.startsWith("uit"));
        const plan = await S().folders.preview({ off: ["uit"] });
        same([plan.off.map((f) => [f.path, f.files]), plan.blocked, plan.onlyHere], [[["uit", 2]], [], []], "preview");
        await S().folders.apply({ off: ["uit"], onlyHere: [] }); await settle();
        same([hs.fs.exists(`${S().folder}/uit`), hs.fs.exists(`${S().folder}/blijft/c`)], [false, true], "gone here");
        same(names(await other.list()).filter((k) => k.startsWith("uit")), before, "all still in Dropbox");
        // Changes there don't come back, not even after a restart that looks at everything
        await other.write("uit/nieuw", "x\n"); await other.write("uit/a", "anders\n");
        S().stop(); await D.sleep(1); S().start(); while (!S().status().account || S().status().busy) await D.sleep(0.5);
        await settle();
        same([hs.fs.exists(`${S().folder}/uit`), (await other.list()).has("uit/nieuw"), S().status().off], [false, true, ["uit"]], "stays off");
        await S().folders.apply({ off: [], onlyHere: [] }); await settle(); await equal();
        same([await read("uit/a"), await read("uit/sub/b")], ["anders\n", "2\n"], "back");
    },
    async "stopped between saving and Trash"() {
        // The most dangerous moment: the choice is saved, the folder is still here, and then it disappears
        const before = names(await other.list()).filter((k) => k.startsWith("uit"));
        const run = hs.task.runAsync;
        hs.task.runAsync = (program, ...rest) => program === "/usr/bin/trash" ? Promise.reject(new Error("test")) : run(program, ...rest);
        let message = "";
        try { await S().folders.apply({ off: ["uit"], onlyHere: [] }); } catch (e) { message = e.message; }
        finally { hs.task.runAsync = run; }
        ok(message.includes("Trash"), `should say so: ${message}`);
        await settle(); same(S().status().stranded, ["uit"], "says it still exists here");
        S().stop(); await D.sleep(0.5); await sh(`rm -r uit`); S().start(); while (!S().status().account || S().status().busy) await D.sleep(0.5);
        await settle(); same(names(await other.list()).filter((k) => k.startsWith("uit")), before, "all still in Dropbox");
        await S().folders.apply({ off: [], onlyHere: [] }); await settle(); await equal();
    },
    async "switched-off folder renamed in Dropbox"() {
        await apart(() => sh(`mkdir -p huis/geheim; echo 1 > huis/x; echo 2 > huis/geheim/y`));
        await S().folders.apply({ off: ["huis/geheim"], onlyHere: [] }); await settle();
        await other.move("huis", "villa"); await D.sleep(1); await settle();
        same([S().status().off, hs.fs.exists(`${S().folder}/villa/x`), hs.fs.exists(`${S().folder}/villa/geheim`), hs.fs.exists(`${S().folder}/huis`)], [["villa/geheim"], true, false, false], "still off under its new name");
        ok((await other.list()).has("villa/geheim/y"), "still in Dropbox");
        // Its parent deleted here: what is switched off must survive
        await sh(`rm -r villa`); await settle();
        ok((await other.list()).has("villa/geheim/y"), "survives deleting the folder around it");
        await S().folders.apply({ off: [], onlyHere: [] }); await settle(); await equal();
    },
    async "one folder inside a switched-off folder"() {
        await apart(() => sh(`mkdir -p groep/een groep/twee; echo 1 > groep/een/a; echo 2 > groep/twee/b; echo 3 > groep/los`));
        await S().folders.apply({ off: ["groep"], onlyHere: [] }); await settle();
        await S().folders.apply({ off: ["groep/twee"], onlyHere: [] }); await settle();
        same((await sh(`find groep -not -name .DS_Store | sort`)).stdout, "groep\ngroep/een\ngroep/een/a\ngroep/los\n", "only what was chosen");
        await S().folders.apply({ off: [], onlyHere: [] }); await settle(); await equal();
    },
    async "not safe in Dropbox, or only here"() {
        await sh(`echo "groep/een/*.tmp" > .mignore`); await settle();
        S().pause(true); while (S().status().busy) await D.sleep(0.3);
        await sh(`echo nieuw > groep/een/nog-niet; echo t > groep/een/x.tmp; ln -s a groep/een/link`); await D.sleep(2.5);
        let p = await S().folders.preview({ off: ["groep/een"] });
        same([p.blocked, [...p.onlyHere].sort()], [["groep/een/nog-niet"], ["groep/een/link", "groep/een/x.tmp"]], "preview while paused");
        let refused = ""; try { await S().folders.apply({ off: ["groep/een"], onlyHere: p.onlyHere }); } catch (e) { refused = e.message; }
        ok(refused.includes("nog-niet") && hs.fs.exists(`${S().folder}/groep/een/nog-niet`), "refuses, and leaves it alone");
        S().pause(false); await settle();
        refused = ""; try { await S().folders.apply({ off: ["groep/een"], onlyHere: [] }); } catch (e) { refused = e.message; }
        ok(refused.includes("only on this Mac"), "refuses what wasn't confirmed");
        await S().folders.apply({ off: ["groep/een"], onlyHere: p.onlyHere }); await settle();
        ok(!hs.fs.exists(`${S().folder}/groep/een`) && (await other.list()).has("groep/een/nog-niet"), "off after confirming");
        // Making a folder with that name must not sync, but must be mentioned
        await sh(`mkdir -p groep/een; echo lokaal > groep/een/a`); await S().sync({ full: true }); await settle();
        same([S().status().stranded, (await other.list()).get("groep/een/a").hash !== null], [["groep/een"], true], "mentioned");
        await sh(`rm -r groep/een; rm .mignore`); await S().folders.apply({ off: [], onlyHere: [] }); await settle(); await equal();
    },
    async "unticking with files that aren't uploaded"() {
        await sh(`mkdir -p los; echo 1 > los/klaar`); await settle();
        S().pause(true); while (S().status().busy) await D.sleep(0.3);
        await sh(`echo nieuw > los/nog-niet; echo anders > los/klaar`); await D.sleep(2.5);
        const p = await S().folders.preview({ off: ["los"] });
        same([...p.blocked].sort(), ["los/klaar", "los/nog-niet"], "not uploaded yet");
        await S().folders.apply({ off: ["los"], onlyHere: [...p.onlyHere, ...p.blocked] });
        S().pause(false); await settle();
        const all = await other.list();
        same([hs.fs.exists(`${S().folder}/los`), all.has("los/klaar"), all.has("los/nog-niet")], [false, true, false], "gone here, Dropbox as it was");
        await S().folders.apply({ off: [], onlyHere: [] }); await settle(); same(await read("los/klaar"), "1\n", "the uploaded version comes back"); await equal();
    },
    async "unticked, but kept on this Mac"() {
        const there = async (p) => (await other.list()).has(p), here = (p) => hs.fs.exists(`${S().folder}/${p}`), off = (paths, keep) => S().folders.apply({ off: paths, onlyHere: [], keep });
        await apart(() => sh(`mkdir -p blijf/in; for f in a b c in/x; do echo 1 > blijf/$f; done`));
        S().pause(true); while (S().status().busy) await D.sleep(0.3); await sh(`echo nieuw > blijf/nog-niet`); await D.sleep(2.5);
        await off(["blijf"], true); S().pause(false); await settle();
        same([here("blijf/nog-niet"), await there("blijf/nog-niet"), await there("blijf/a"), S().status().kept, S().status().stranded], [true, false, true, ["blijf"], []], "stays on both sides");
        // Nothing goes either way
        await sh(`echo hier > blijf/a; rm blijf/b`); await other.write("blijf/daar", "daar"); await other.remove("blijf/c"); await settle();
        same([await there("blijf/b"), here("blijf/c"), here("blijf/daar"), await read("blijf/a")], [true, true, false, "hier\n"], "nothing goes either way");
        // Renamed, then deleted on Dropbox: not uploaded again
        await other.move("blijf", "anders"); await D.sleep(1); await settle();
        same([here("blijf/a"), here("anders"), await there("blijf"), await there("anders/a"), [...S().status().off].sort(), S().status().kept], [true, false, false, true, ["anders", "blijf"], ["blijf"]], "renamed on Dropbox");
        await other.remove("anders"); await D.sleep(1); await settle();
        same([here("blijf/a"), await there("blijf"), S().status().off], [true, false, ["blijf"]], "deleted on Dropbox");
        same((await S().folders.folders({ path: "" })).filter((f) => f.path === "blijf").map((f) => f.kept), [true], "still in the list");
        await off([]); await settle(); await equal(); same([await there("blijf/nog-niet"), S().status().kept], [true, []], "on again: uploaded");
        // Different on both sides
        await off(["blijf"], true); await sh(`echo mijn > blijf/a`); await other.write("blijf/a", "hun"); await settle();
        await off([]); await settle(); await equal();
        same((await sh(`cat blijf/a*`)).stdout.replace(/\n/g, "").length, "mijnhun".length, "both versions");
        // Only a part on again: the rest stays kept
        await sh(`mkdir blijf/uit; echo 1 > blijf/uit/y`); await settle(); await off(["blijf"], true); await off(["blijf/uit"]); await sh(`echo 2 > blijf/uit/z; echo 2 > blijf/in/z`); await settle();
        same([S().status().kept, S().status().stranded, await there("blijf/in/z"), await there("blijf/uit/z"), here("blijf/uit/y")], [["blijf/uit"], [], true, false, true], "part on again");
        // Removed here yourself: stays on Dropbox
        await sh(`rm -r blijf/uit`); await settle(); await S().sync({ full: true });
        same([await there("blijf/uit/y"), S().status().kept, S().status().off], [true, [], ["blijf/uit"]], "removed here");
        await off([]); await settle(); await equal(); ok(here("blijf/uit/y"), "back");
        // The button in the window
        const { openPicker, closePicker, pickerWeb } = require("../picker.js"), js = (code) => new Promise((done) => pickerWeb().evalJSResult(code, (r) => done(r)));
        const row = `[...document.querySelectorAll(".row")].find((r) => r.dataset.path === "blijf")`;
        try {
            openPicker((what, args) => S().folders[what](args)); await D.sleep(2); await js(`${row}.querySelector("input").click(); document.getElementById("go").click()`);
            for (let i = 0; i < 40 && !await js(`return !document.getElementById("keep").hidden`); i++) await D.sleep(0.25);
            await js(`document.getElementById("keep").click()`); for (let i = 0; i < 40 && pickerWeb(); i++) await D.sleep(0.25);
            await settle(); same([!!pickerWeb(), here("blijf/a"), S().status().kept], [false, true, ["blijf"]], "button");
            openPicker((what, args) => S().folders[what](args)); await D.sleep(2);
            same(await js(`return ${row}.querySelector(".kept")?.textContent`), "Not synced, kept on this Mac", "says so in the list");
        }
        finally { closePicker(); }
        await off([]); await settle(); await equal();
    },
    async "another folder"() {
        const { unsuitable, useFolder } = S().setup, home = TEST.folder.slice(0, TEST.folder.lastIndexOf("/"));
        same(["/", "/Users", home, `${home}/Library/CloudStorage/Dropbox`, "/Applications", "/bestaat-niet"].map((p) => !!unsuitable(p)), [true, true, true, true, true, true], "refused");
        same(unsuitable(TEST.folder), null, "allowed");
        let refused = false; try { await useFolder(home); } catch { refused = true; } ok(refused && S().folder === TEST.folder, "home folder changes nothing");
        // Other folder, same Dropbox folder: starts over, and an empty folder deletes nothing
        await sh(`echo 1 > blijft-staan`); await settle();
        const dialogs = require("../dialog.js"), show = dialogs.show, asked = []; dialogs.show = (d) => new Promise((press) => { asked.push({ ...d, press }); });
        const second = `${TEMP}-tweede`;
        try {
            await hs.task.runAsync("/bin/rm", ["-rf", second]); hs.fs.mkdir(second);
            S().use(second, TEST.remote); await ready(); await D.sleep(3);
            same([S().status().state, asked[0]?.title], ["Paused", "Start syncing with Dropbox?"], "asks again");
            // No Maestral settings for this folder: no word about it
            const { openPicker, closePicker, pickerWeb } = require("../picker.js");
            openPicker((what, args) => S().folders[what](args)); await D.sleep(2);
            const button = await new Promise((done) => pickerWeb().evalJSResult(`return [getComputedStyle(document.getElementById("same")).display, document.getElementById("go").textContent].join()`, done)); closePicker();
            same([button, JSON.stringify(asked[0].text).includes("Maestral")], ["none,Start syncing", false], "nothing about Maestral");
            asked[0].press("Sync All"); await D.sleep(5); await ready();
            ok(hs.fs.exists(`${second}/blijft-staan`), "downloaded");
        }
        finally { S().use(TEST.folder, TEST.remote); await ready(); await D.sleep(2); asked.at(-1)?.press("Sync All"); await D.sleep(4); dialogs.show = show; await hs.task.runAsync("/bin/rm", ["-rf", second]); }
        await settle(); await equal(); ok((await other.list()).has("blijft-staan"), "still on Dropbox");
    },
    async "the folder window"() {
        const { openPicker, closePicker, pickerWeb } = require("../picker.js");
        const js = (code) => new Promise((done, failed) => pickerWeb().evalJSResult(code, (r, e) => e ? failed(new Error(e)) : done(r)));
        const until = async (code) => { for (let i = 0; i < 60; i++) { if (await js(`return !!(${code})`)) return; await D.sleep(0.25); } throw new Error(`window: never ${code}; note: ${await js("return document.getElementById('note').textContent")}`); };
        const tick = (path) => js(`[...document.querySelectorAll(".row")].find((r) => r.dataset.path === ${JSON.stringify(path)}).querySelector("input").click()`);
        const go = () => js(`document.getElementById("go").click()`);
        await apart(() => sh(`mkdir -p "venster/a & <b>" venster/c; echo 1 > "venster/a & <b>/x"; echo 2 > venster/c/y`));
        const show = async () => { openPicker((what, args) => S().folders[what](args)); await D.sleep(1); await until(`document.querySelector(".row")`); };
        try {
            await show();
            const order = async (id) => { await js(`document.getElementById("${id}").click()`); return (await js(`return [...document.querySelectorAll(".row")].map((r) => r.dataset.path).join("|")`)).split("|"); };
            const all = await S().folders.folders({ path: "" }), size = new Map(all.map((f) => [f.path, f.size])), names = all.map((f) => f.path);
            const largest = await order("bySize"), smallest = await order("bySize");
            ok(largest.length === names.length && largest.every((p, i) => !i || size.get(largest[i - 1]) >= size.get(p)), "largest first");
            ok(smallest.every((p, i) => !i || size.get(smallest[i - 1]) <= size.get(p)), "smallest first");
            same([await order("byName"), await order("byName"), await order("byName")], [names, [...names].reverse(), names], "by name");
            await js(`[...document.querySelectorAll(".row")].find((r) => r.dataset.path === "venster").querySelector(".open").click()`);
            await until(`[...document.querySelectorAll(".row")].some((r) => r.dataset.path === "venster/a & <b>")`);
            await tick("venster/a & <b>"); await go(); await until(`document.querySelector(".sure li")`);
            same(await js(`return document.querySelector(".sure li").textContent`), "venster/a & <b>1 file, 2 B", "confirmation");
            await go();
            for (let i = 0; i < 40 && pickerWeb(); i++) await D.sleep(0.25);
            ok(!pickerWeb(), "window closes when done");
            await settle();
            same([hs.fs.exists(`${S().folder}/venster/a & <b>`), (await other.list()).has("venster/a & <b>/x"), S().status().off], [false, true, ["venster/a & <b>"]], "switched off");
            await show(); await tick("venster"); same(await js(`return document.getElementById("go").textContent`), "Download", "button"); await go();
            for (let i = 0; i < 40 && pickerWeb(); i++) await D.sleep(0.25);
            await settle(); await equal(); same(S().status().off, [], "on again");
        }
        finally { closePicker(); }
    },
    async "extras after logging in"() {
        const windows = require("../windows.js"), command = `${TEST.folder.slice(0, TEST.folder.lastIndexOf("/"))}/.local/bin/nimble-sync`;
        const js = (code) => new Promise((done, failed) => windows.web("extras").evalJSResult(code, (r, e) => e ? failed(new Error(e)) : done(r)));
        await hs.task.runAsync("/bin/rm", ["-f", command]);
        const closed = S().setup.showExtras();
        for (let i = 0; i < 20 && !windows.web("extras"); i++) await D.sleep(0.25); await D.sleep(1);
        await js(`document.querySelector("#command button").click()`); await D.sleep(1);
        const seen = await js(`return document.getElementById("command").innerText`), there = hs.fs.isSymlink(command);
        windows.close("extras"); await closed;
        same([seen, there], ["Installed terminal command", true], "says so where the button was");
    },
    async "after sleep"() {
        await sh(`mkdir slaap; echo 0 > slaap/0`); await settle();
        S().deaf();
        await sh(`echo 1 > slaap/hier`); await other.write("slaap/daar", "2"); await D.sleep(6);
        const here = (p) => hs.fs.exists(`${S().folder}/${p}`), there = async (p) => (await other.list()).has(p);
        same([await there("slaap/hier"), here("slaap/daar")], [false, false], "asleep");
        await S().woke();
        same([await there("slaap/hier"), here("slaap/daar")], [true, true], "caught up");
        // And it listens again by itself, on both sides
        await sh(`echo 3 > slaap/later`); await other.write("slaap/ook", "4");
        for (let i = 0; i < 30 && !(here("slaap/ook") && await there("slaap/later")); i++) await D.sleep(1);
        same([await there("slaap/later"), here("slaap/ook")], [true, true], "listens again");
    },
    async "share link"() {
        await sh(`mkdir -p "deel & co"; echo 1 > "deel & co/é #1.txt"; ln -s /tmp deel-link`);
        const file = `${S().folder}/deel & co/é #1.txt`;
        const url = await S().linkFor(file); // waits for the upload by itself
        ok(url.startsWith("https://www.dropbox.com/"), url);
        same(await S().linkFor(file), url, "same link again");
        const { stdout } = await hs.task.runAsync("/usr/bin/curl", ["-sL", "-o", "/dev/null", "-w", "%{http_code}", url]);
        same(stdout, "200", "opens without login");
        ok((await S().linkFor(`${S().folder}/deel & co`)).startsWith("https://www.dropbox.com/"), "folder");
        for (const bad of ["/etc/hosts", S().folder, `${S().folder}/deel-link`, `${S().folder}/bestaat-niet`]) {
            let refused = false;
            try { await S().linkFor(bad); } catch { refused = true; }
            ok(refused, `no link for ${bad}`);
        }
        await sh(`rm -r "deel & co" deel-link; echo x > deel-klaar`); await settle(); await sh(`rm deel-klaar`); await settle();
    },
    async "first start"() {
        const { openPicker, closePicker, pickerWeb } = require("../picker.js");
        const folder = `${TEMP}-nieuw`, remote = there("nieuw"), dialogs = require("../dialog.js"), show = dialogs.show, read = hs.fs.read, asked = [];
        const db = `${hs.fs.homeDirectory().replace(/\/$/, "")}/Library/Application Support/NimbleSync/state-Nimble Sync Test-nieuw.db`;
        const clear = () => hs.task.runAsync("/bin/rm", ["-rf", folder, db, `${db}-wal`, `${db}-shm`]);
        const js = (code) => new Promise((done, failed) => pickerWeb().evalJSResult(code, (r, e) => e ? failed(new Error(e)) : done(r)));
        const seen = () => (hs.fs.list(folder) ?? []).filter((n) => n !== ".DS_Store").sort();
        await clear();
        for (const p of ["", "/a", "/B", "/B/x", "/c", "/c/Diep", "/It's"]) await D.call("files/create_folder_v2", { path: remote + p, autorename: false });
        await settle();
        try {
dialogs.show = (d) => new Promise((done) => { asked.push({ ...d, press: done }); });
            hs.fs.read = (p) => p.endsWith("/maestral.ini") ? `[sync]\npath = ${folder}\nexcluded_items = ['/b', '/b/x', '/c/diep', '/weg', "/it's"]\n` : read.call(hs.fs, p);
            S().use(folder, remote); await ready(); await D.sleep(3);
            same([S().status().state, seen(), asked.length, asked[0].buttons, asked[0].text.some((x) => x.soft?.includes("Maestral excluded 4 items"))], ["Paused", [], 1, ["Not now", "Select Folders…", "Sync All"], true], "nothing before a yes");
            same((await S().folders.folders({ path: "c" })).map((f) => f.path), ["c/Diep"], "one folder at a time");
            openPicker((what, args) => S().folders[what](args)); await D.sleep(3);
            const look = () => js(`return [document.getElementById("same").hidden, document.getElementById("same").textContent, document.getElementById("go").textContent, document.getElementById("note").textContent]`);
            same(await look(), [false, "Copy 4 Maestral Exclusions", "Start syncing", "Sync all to this Mac"], "window, nothing unticked by itself");
            await js(`document.getElementById("same").click()`); await D.sleep(1);
            same((await look())[3], "1 folder selected, 3 folders excluded", "only the highest folders count");
            await js(`document.getElementById("go").click()`);
            for (let i = 0; i < 40 && pickerWeb(); i++) await D.sleep(0.25);
            ok(!pickerWeb(), "window closes"); await D.sleep(4); await ready();
            same([seen(), hs.fs.list(`${folder}/c`), S().status().off, S().status().paused], [["a", "c"], [], ["B", "c/Diep", "It's"], false], "left out after a click");
            await D.call("files/move_v2", { from_path: `${remote}/B`, to_path: `${remote}/B2`, autorename: false }); await D.sleep(3); await S().sync(); await D.sleep(1);
            same([seen(), S().status().off], [["a", "c"], ["B2", "c/Diep", "It's"]], "still left out after a rename");
            // Without choosing, Maestral's list has no effect
            S().use(TEST.folder, TEST.remote); await ready(); await clear();
            S().use(folder, remote); await ready(); await D.sleep(2);
            asked[1].press("Sync All"); await D.sleep(5); await ready();
            same([seen(), S().status().off], [["B2", "It's", "a", "c"], []], "everything");
        }
        finally { closePicker(); dialogs.show = show; hs.fs.read = read; S().use(TEST.folder, TEST.remote); await ready(); await clear(); }
        await other.remove("nieuw"); await settle();
    },
    async "nothing outside the test folder"() {
        for (const [endpoint, args] of [["files/delete_v2", { path: "/Scripts" }], ["files/delete_v2", { path: S().remote }], ["files/delete_v2", { path: `${S().remote}/../Scripts` }],
            ["files/move_v2", { from_path: there("hier.txt"), to_path: "/hier.txt" }], ["files/create_folder_v2", { path: "/Nimble Sync Test 2" }], ["files/permanently_delete", { path: there("hier.txt") }]]) {
            let blocked = false;
            try { await D.call(endpoint, args); } catch (e) { blocked = e.message.startsWith("Blocked"); }
            ok(blocked, `not blocked: ${endpoint} ${JSON.stringify(args)}`);
        }
    },
    async "clean up"() {
        const wipe = async (script) => {
            S().pause(true); while (S().status().busy) await D.sleep(0.3);
            await sh(script); await S().pause(false); await settle();
            if (S().status().asking.length) { await S().approve(); await settle(); }
        };
        // An empty folder is refused on purpose, so the last file goes separately
        await wipe(`rm -rf ./* ./.[a-zA-Z]*; echo 1 > laatste`);
        await wipe(`rm laatste`);
        same([...await other.list()].length, 0, "empty");
    },
};

async function start(only) {
    Object.assign(T, { passed: [], failed: [], done: false, running: "start" });
    await hs.task.runAsync("/bin/mkdir", ["-p", TEMP]);
    let failed = false;
    const real = [S().folder, S().remote];
    S().use(TEST.folder, TEST.remote);
    await ready();
    try {
        safe();
        if (!only) await tests["clean up"](); // everything in the test folder may go
        for (const [name, test] of Object.entries(tests)) {
            if (only ? !only.includes(name) : failed && name !== "clean up") continue;
            T.running = name;
            const t0 = Date.now();
            try { await test(); T.passed.push(`${name} (${((Date.now() - t0) / 1000).toFixed(0)} s)`); }
            catch (e) { T.failed.push(`${name}: ${e.message ?? e}${e.stderr ? " " + e.stderr : ""}`); failed = true; }
        }
    }
    catch (e) { T.failed.push(`start: ${e.message ?? e}`); }
    finally {
        S().use(...real); // back to the real folder
        await ready();
        T.running = null;
        T.done = true;
    }
}
module.exports = { start: (only) => { if (T.running) return "still running";
    start(only); return "started"; } };
