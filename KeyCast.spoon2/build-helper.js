"use strict";
// Hammerspoon installs only the source of the native helper, so it is compiled once, on this Mac.
let building = null;

// Resolves once `output` exists. Rejects with a readable message if it can't be built.
module.exports = function buildHelper(source, output) {
    if (hs.fs.exists(output)) return Promise.resolve();
    building ??= build(source, output).finally(() => { building = null; });
    return building;
};

async function run(executable, args) {
    try {
        const result = await hs.task.runAsync(executable, args);
        return { ok: result.exitCode === 0, detail: result.stderr };
    } catch (error) {
        return { ok: false, detail: error?.stderr || error?.message || String(error) };
    }
}

async function build(source, output) {
    const tools = await run("/usr/bin/xcode-select", ["-p"]);
    if (!tools.ok) throw new Error("Apple's Command Line Tools are needed. Run this in Terminal, then reload Hammerspoon: xcode-select --install");
    // Compiled elsewhere and moved into place when done, so a half-written helper is never used.
    const script = 'd=$(mktemp -d) && xcrun swiftc -O "$1" -o "$d/helper" && mv "$d/helper" "$2"; s=$?; rm -rf "$d"; exit $s';
    const compiled = await run("/bin/sh", ["-c", script, "sh", source, output]);
    if (!compiled.ok || !hs.fs.exists(output)) {
        console.error(`Building ${source} failed:\n${compiled.detail}`);
        throw new Error("The native helper could not be built; see the Hammerspoon console");
    }
}
