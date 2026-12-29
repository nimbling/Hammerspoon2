"use strict";
// Ctrl + Cmd + Shift + P toggles an on-screen display of every key you press.
// Letters and digits typed in a row share one popup, so words stay together.
const SHORT = 1.2;  // seconds, single keys
const LONG = 2.5;   // seconds, words (after the last letter) and keys pressed with a modifier
const MAX_SHOWN = 5; // oldest popup goes first, so fast typing can't fill the screen

const MAX_LETTERS = 40; // longer words show only their end
const buildHelper = require("./build-helper.js");
const HELPER = __dirname + "/native/KeyCastGlass"; // draws the popups; font and shade are set in its source

const SYMBOLS = {
    return: "⏎", delete: "⌫", escape: "⎋", space: "SPACE",
    up: "↑", down: "↓", left: "←", right: "→",
};
const SPECIAL = /^(f\d+|pad.*|return|tab|space|delete|escape|help|home|end|pageup|pagedown|forwarddelete|left|right|up|down)$/;

// Unshifted -> shifted character. Only needed for combinations such as Cmd-Shift-5, because
// macOS doesn't report the shifted character there. Matches the Dutch and U.S. layouts.
const PLAIN   = "1234567890-=[]\\;',./`§";
const SHIFTED = "!@#$%^&*()_+{}|:\"<>?~±";

let tap = null;
let helper = null;  // running only while the display is on
let rows = [];      // { id, text, timer } per popup on screen, oldest first
let nextId = 0;
let word = null;    // { row, text } while a word is being typed
let inText = false; // true right after a letter, digit or punctuation mark
let special = {};   // key code -> name of a key that types no character
let typed = {};     // key code -> character, without modifiers

const toast = (text, seconds) => { hs.ui.alert(text).duration(seconds).show(); };

// Rebuilt each time the display is switched on, so it follows the keyboard layout.
function readLayout() {
    special = {};
    typed = {};
    for (const [name, code] of Object.entries(hs.keycodes.map)) {
        if (name.length > 1 && SPECIAL.test(name)) special[code] = SYMBOLS[name] ?? name;
        else if (name.length === 1) typed[code] = name;
    }
}

function shifted(char) {
    const i = PLAIN.indexOf(char);
    return i < 0 ? char.toUpperCase() : SHIFTED[i];
}

function label({ keyCode, flags, characters }) {
    const has = (mod) => flags.includes(mod);
    // Shift alone isn't shown when the character already says it, as in ":".
    // Ctrl, Cmd and Option change or hide the character, so use the bare key for those.
    const combo = has("ctrl") || has("cmd") || has("alt");
    let key = special[keyCode];
    const bare = typed[keyCode] && (has("shift") ? shifted(typed[keyCode]) : typed[keyCode]);
    // Accent keys can report no character at all, so those fall back to the bare key too.
    if (!key) key = (combo ? bare : characters) || bare || characters || `key ${keyCode}`;
    return (has("ctrl") ? "C-" : "") + (has("cmd") ? "⌘-" : "")
        + (has("shift") && (combo || special[keyCode]) ? "⇧-" : "") + (has("alt") ? "⌥-" : "")
        + key;
}

// ---- Popups ----
// The newest popup sits at the center of the screen; older ones stack above it.
function render() {
    if (!helper?.isRunning) return;
    const f = (hs.screen.main() ?? hs.screen.primary()).frame;
    helper.sendInput(JSON.stringify({
        x: f.x + f.w / 2,
        y: f.y + f.h / 2,
        rows: rows.map(({ id, text }) => ({ id, text })),
    }) + "\n");
}

function dropRow(row) {
    row.timer?.stop();
    rows = rows.filter(other => other !== row);
    if (word?.row === row) word = null;
}

function removeRow(row) {
    dropRow(row);
    render();
}

function setText(row, text, seconds) {
    row.text = text;
    row.timer?.stop();
    row.timer = hs.timer.doAfter(seconds, () => removeRow(row));
    render();
}

function addRow(text, seconds) {
    const row = { id: ++nextId, text, timer: null };
    rows.push(row);
    if (rows.length > MAX_SHOWN) dropRow(rows[0]);
    setText(row, text, seconds);
    return row;
}

function setWord(text) {
    const visible = text.length > MAX_LETTERS ? "…" + text.slice(-MAX_LETTERS) : text;
    if (word) setText(word.row, visible, LONG);
    else word = { row: addRow(visible, LONG) };
    word.text = text;
}

// ---- Keys ----
function showKey(event) {
    const afterText = inText;
    inText = false;
    if (event.code === hs.eventtap.eventTypes.leftMouseDown) {
        word = null; // the cursor may have moved, so the next letter starts a new word
        return hs.eventtap.emit;
    }
    const has = (mod) => event.flags.includes(mod);
    const combo = has("ctrl") || has("cmd") || has("alt");
    const name = special[event.keyCode];
    if (!combo && !name) {
        inText = true;
        const char = event.characters ?? "";
        // An apostrophe only counts inside a word, as in "don't".
        if (/^[\p{L}\p{N}\p{M}]+$/u.test(char) || (word && /^['’]$/.test(char))) {
            setWord((word?.text ?? "") + char);
            return hs.eventtap.emit;
        }
    }
    if (!combo && !has("shift")) {
        if (word && name === SYMBOLS.delete) {
            inText = true;
            const rest = word.text.slice(0, -1);
            if (rest) setWord(rest);
            else removeRow(word.row);
            return hs.eventtap.emit;
        }
        if (afterText && name === SYMBOLS.space) { // an ordinary space between words isn't shown
            word = null;
            return hs.eventtap.emit;
        }
    }
    word = null;
    addRow(label(event), combo || (has("shift") && name) ? LONG : SHORT);
    return hs.eventtap.emit;
}

function startHelper() {
    const task = hs.task.create(HELPER, [], () => {
        if (helper !== task) return; // switched off on purpose
        hide();
        toast("KeyCast's helper stopped", 4);
    }, null, null);
    helper = task;
    task?.start();
    return !!task?.isRunning;
}

function hide() {
    if (tap) hs.eventtap.removeWatcher(tap);
    tap = null;
    inText = false;
    rows.forEach(dropRow);
    const task = helper;
    helper = null;
    task?.terminate();
}

function show() {
    if (tap) return true;
    if (!hs.fs.exists(HELPER) || !startHelper()) {
        hide();
        toast("KeyCast's helper could not start", 5);
        return false;
    }
    readLayout();
    // Listen-only: keys always reach the app you are typing in.
    const { keyDown, leftMouseDown } = hs.eventtap.eventTypes;
    tap = hs.eventtap.addWatcher([keyDown, leftMouseDown], showKey, true);
    tap?.start();
    if (tap?.isEnabled()) return true;
    hide();
    toast("KeyCast needs Accessibility permission", 4);
    return false;
}

let building = false;

async function toggle() {
    if (building) return;
    if (!hs.fs.exists(HELPER)) {
        building = true;
        toast("Building KeyCast's helper, one time only…", 4);
        try {
            await buildHelper(HELPER + ".swift", HELPER);
        } catch (error) {
            toast(`KeyCast: ${error.message}`, 10);
            return;
        } finally {
            building = false;
        }
    }
    if (tap) {
        hide();
        toast("Disabling Keypress Show Mode", 2.5);
    } else if (show()) {
        toast("Enabling Keypress Show Mode", 2.5);
    }
}

let hotkey = null;

module.exports = {
    // Called by hs.spoons.load(), possibly more than once.
    init() { hotkey ??= hs.hotkey.bind(["ctrl", "cmd", "shift"], "p", toggle); },
    show, hide, toggle, label, showKey,
    isActive: () => !!tap,
    texts: () => rows.map(row => row.text),
    stop() { hide(); hotkey?.destroy(); hotkey = null; },
};
