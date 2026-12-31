"use strict";
// Shared by all pages
const $ = (id) => document.getElementById(id);
const waiting = new Map();
let calls = 0;
// Asks the app something, with anything in args but id and what; the app answers by calling reply()
const ask = (what, args = {}) => new Promise((done, failed) => { const id = ++calls; waiting.set(id, { done, failed }); webkit.messageHandlers.app.postMessage({ ...args, id, what }); });
function reply(id, answer, error) { const w = waiting.get(id); waiting.delete(id); if (error) w?.failed(new Error(error)); else w?.done(answer); }
const el = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };
// *word* becomes italic
const words = (text) => text.split(/(\*[^*\n]+\*)/).map((t) => /^\*[^*]+\*$/.test(t) ? el("em", { textContent: t.slice(1, -1) }) : t);
const fit = () => ask("height", { h: Math.ceil(document.body.firstElementChild.getBoundingClientRect().height) });
