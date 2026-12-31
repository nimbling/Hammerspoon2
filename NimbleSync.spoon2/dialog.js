"use strict";
// Questions in Nimble Sync's own style. Hammerspoon's dialogs have no main button.
const windows = require("./windows.js");
let count = 0;
// text: paragraphs; { soft: "…" } for one in grey. warn: one in orange. buttons: from left to right; the last one is the main one, "Cancel" and "Not now" answer Esc
// input: true for a text box. Gives the title of the button that was clicked, or null
const dialogs = {
    show: ({ title, text = [], warn = null, input = false, buttons }) => new Promise((done) => {
        const name = `dialog-${++count}`;
        windows.openWindow(name, { file: "dialog.html", w: 420, h: 200, fit: true, done: ["pressed"], closed: () => done(null), answer: (what, args) => {
            if (what === "content") return { title, text, warn, input, buttons };
            if (what === "pressed") return done(input ? { button: args.button, value: args.value } : args.button);
        } });
    }),
};
module.exports = dialogs;
