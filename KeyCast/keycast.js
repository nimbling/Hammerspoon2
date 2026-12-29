"use strict";
// Ctrl + Cmd + Shift + P toggles an on-screen display of every key you press.
const SHORT = 1.2;  // seconds, plain keys
const LONG = 2.5;   // seconds, keys pressed with a modifier
const MAX_SHOWN = 5; // oldest popup goes first, so fast typing can't fill the screen

const SYMBOLS = {
    return: "⏎", delete: "⌫", escape: "⎋", space: "SPC",
    up: "↑", down: "↓", left: "←", right: "→",
};
const SPECIAL = /^(f\d+|pad.*|return|tab|space|delete|escape|help|home|end|pageup|pagedown|forwarddelete|left|right|up|down)$/;

// Unshifted -> shifted character. Only needed for combinations such as Cmd-Shift-5, because
// macOS doesn't report the shifted character there. Matches the Dutch and U.S. layouts.
const PLAIN   = "1234567890-=[]\\;',./`§";
const SHIFTED = "!@#$%^&*()_+{}|:\"<>?~±";

let tap = null;
let shown = [];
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
    // Ctrl, Cmd and Option change or hide the character, so use the bare key for those.
    const combo = has("ctrl") || has("cmd") || has("alt");
    let key = special[keyCode];
    const bare = typed[keyCode] && (has("shift") ? shifted(typed[keyCode]) : typed[keyCode]);
    // Accent keys can report no character at all, so those fall back to the bare key too.
    if (!key) key = (combo ? bare : characters) || bare || characters || `key ${keyCode}`;
    return (has("ctrl") ? "C-" : "") + (has("cmd") ? "⌘-" : "")
        + (has("shift") ? "⇧-" : "") + (has("alt") ? "⌥-" : "")
        + key;
}

function showKey(event) {
    const modified = ["ctrl", "cmd", "shift", "alt"].some(mod => event.flags.includes(mod));
    shown.push(hs.ui.alert(`  ${label(event)} `).duration(modified ? LONG : SHORT).show());
    if (shown.length > MAX_SHOWN) shown.shift().close();
    return hs.eventtap.emit;
}

function hide() {
    if (tap) hs.eventtap.removeWatcher(tap);
    tap = null;
    shown = [];
}

function show() {
    if (tap) return true;
    readLayout();
    // Listen-only: keys always reach the app you are typing in.
    tap = hs.eventtap.addWatcher([hs.eventtap.eventTypes.keyDown], showKey, true);
    tap?.start();
    if (tap?.isEnabled()) return true;
    hide();
    toast("Keycast needs Accessibility permission", 4);
    return false;
}

const hotkey = hs.hotkey.bind(["ctrl", "cmd", "shift"], "p", () => {
    if (tap) {
        hide();
        toast("Disabling Keypress Show Mode", 2.5);
    } else if (show()) {
        toast("Enabling Keypress Show Mode", 2.5);
    }
});

module.exports = {
    show, hide, label,
    isActive: () => !!tap,
    stop() { hide(); hotkey?.destroy(); },
};
