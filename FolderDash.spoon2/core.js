"use strict";

function attr(el, name) {
    try { return el ? el.attributeValue(name) : null; } catch (_) { return null; }
}
function children(el) { return attr(el, "AXChildren") || []; }
function frame(el) {
    for (let depth = 0; el && depth < 4; depth++, el = attr(el, "AXParent")) {
        const f = attr(el, "AXFrame");
        if (f && Number.isFinite(f.x) && f.w > 0 && f.h > 0) return {x:f.x,y:f.y,w:f.w,h:f.h};
    }
    return null;
}
function inside(p, r) { return !!(p && r && p.x >= r.x && p.x <= r.x+r.w && p.y >= r.y && p.y <= r.y+r.h); }
function walk(el, predicate, maxDepth = 15) {
    let visited = 0;
    function visit(node, depth) {
        if (!node || depth > maxDepth || ++visited > 5000) return null;
        if (predicate(node)) return node;
        // File rows can number in the thousands; navigation controls live outside them.
        if (["AXOutline","AXTable","AXBrowser","AXList","AXRow","AXCell","AXWebArea"].includes(attr(node,"AXRole"))) return null;
        for (const child of children(node)) { const hit = visit(child, depth+1); if (hit) return hit; }
        return null;
    }
    return visit(el, 0);
}
function decodePath(value) {
    if (typeof value !== "string" || !value) return null;
    let result = value;
    if (/^file:\/\//i.test(value)) {
        result = value.replace(/^file:\/\/(localhost)?/i, "");
        if (!result.startsWith("/")) return null;
        try { result = decodeURIComponent(result); } catch (_) { return null; }
    }
    if (!result.startsWith("/") && !result.startsWith("~/")) return null;
    return result === "/" ? result : result.replace(/\/+$/, "");
}
function dialogPath(el) {
    const control = walk(el, node => attr(node,"AXRole") === "AXPathControl");
    return decodePath(attr(control,"AXDocument")) || decodePath(attr(el,"AXDocument"));
}
function hasBrowser(el) { return children(el).some(child => attr(child,"AXRole") === "AXSplitGroup"); }
// A split group alone is not enough: Safari browser windows have one, and some report AXDialog.
function isFilePanel(el) {
    return hasBrowser(el) && !!walk(el, node => attr(node,"AXRole") === "AXPathControl" ||
        (attr(node,"AXRole") === "AXButton" && (attr(node,"AXTitle") || attr(node,"AXDescription")) === "Cancel"));
}
function findDialog(app) {
    if (!app || app.kind !== "standard") return null;
    const axApp = app.axElement();
    for (const win of children(axApp)) {
        if (attr(win,"AXRole") !== "AXWindow") continue;
        const subrole = attr(win,"AXSubrole"), id = attr(win,"AXIdentifier");
        if (["AXSheet","AXDialog"].includes(subrole) && isFilePanel(win)) return win;
        if (subrole === "AXStandardWindow" && ["open-panel","save-panel"].includes(id) && hasBrowser(win)) return win;
        for (const sheet of children(win)) {
            if ((attr(sheet,"AXRole") === "AXSheet" || ["AXSheet","AXDialog"].includes(attr(sheet,"AXSubrole"))) && isFilePanel(sheet)) return sheet;
        }
        const labels = children(win).filter(el => attr(el,"AXRole") === "AXButton")
            .map(el => attr(el,"AXDescription") || attr(el,"AXTitle"));
        if (labels.includes("Cancel") && labels.some(x => ["Open","Save","Export","Choose"].includes(x)) &&
            hasBrowser(win) && walk(win, el => attr(el,"AXRole") === "AXPathControl")) return win;
    }
    return null;
}
function sameElement(a,b) {
    try { return !!(a && b && a.isEqualToElement(b)); } catch (_) { return a === b; }
}
function parts(path) {
    const p = path.split("/").filter(Boolean);
    return {leaf:p.at(-1) || path, secondary:p.length > 1 ? "…/"+p.slice(-2).join("/") : path};
}
function screenFor(hs, rect) {
    const center = {x:rect.x+rect.w/2,y:rect.y+rect.h/2};
    return hs.screen.all().find(s => inside(center,s.fullFrame)) || hs.screen.main() || hs.screen.primary();
}
// AX/events/screens and (since Hammerspoon 2 rc.1) canvas windows are all top-down screen coordinates,
// so no flip is needed. Older builds used bottom-up AppKit coordinates for canvas windows.
function canvasRect(hs, rect) {
    return {x:rect.x,y:rect.y,w:rect.w,h:rect.h};
}
function createCanvas(hs, rect, level) {
    const canvas = hs.canvas.create(canvasRect(hs,rect));
    canvas.levelValue(level);
    canvas.clickActivating(false);
    canvas.behaviorList(["canJoinAllSpaces","fullScreenAuxiliary"]);
    return {
        native:canvas, rect:{...rect},
        move(next) { this.rect={...next}; canvas.setFrame(canvasRect(hs,next)); },
        show() { canvas.show(0); }, hide() { canvas.hide(0); }, destroy() {canvas.destroy(0);},
    };
}
function createRuntime(hs, report) {
    let active = true;
    const timers = new Set(), taps = new Set(), listeners = new Set();
    function after(seconds, fn) {
        if (!active) return null;
        let timer;
        timer = hs.timer.doAfter(seconds, () => {
            timers.delete(timer);
            if (active) { try {fn();} catch (error) {report(error);} }
        });
        timers.add(timer);
        return timer;
    }
    function cancel(timer) { if(timer) {timer.stop();timers.delete(timer);} }
    function watch(el, name, fn) {
        if (!active || !el) return () => {};
        try {
            hs.ax.on(el,name,fn);
            const remove = () => { try {hs.ax.off(el,name,fn);} catch (_) {} listeners.delete(remove); };
            listeners.add(remove);
            return remove;
        } catch (_) {return () => {};}
    }
    function tap(types, fn, listenOnly) {
        const t = hs.eventtap.addWatcher(types,fn,listenOnly);
        if (!t) throw new Error("Cannot create FolderDash input watcher");
        t.start();
        if (!t.isEnabled()) {hs.eventtap.removeWatcher(t);throw new Error("FolderDash needs Accessibility permission");}
        taps.add(t);
        return t;
    }
    function removeTap(t) { if(t && taps.has(t)) {hs.eventtap.removeWatcher(t);taps.delete(t);} }
    return {after,cancel,watch,tap,removeTap,
        status:() => ({timers:timers.size,taps:taps.size,axListeners:listeners.size}),
        stop() {active=false;for(const t of timers)t.stop();timers.clear();for(const t of [...taps])removeTap(t);for(const off of [...listeners])off();},
    };
}
module.exports = {attr,children,frame,inside,walk,decodePath,dialogPath,hasBrowser,findDialog,sameElement,parts,screenFor,canvasRect,createCanvas,createRuntime};
