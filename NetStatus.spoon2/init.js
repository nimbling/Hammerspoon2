"use strict";
// "Is There Net"-style status line: thin colored bar on top of the primary screen.
// green = online (fades), yellow = slow (fades), red = offline (stays).
const COLORS = {
    connected:    { red: 0.2, green: 0.8, blue: 0.2, alpha: 1 },
    slow:         { red: 1.0, green: 0.8, blue: 0.0, alpha: 1 },
    disconnected: { red: 1.0, green: 0.2, blue: 0.2, alpha: 1 },
};

let bar = null, fadeTimer = null, pingTimer = null, startTimer = null, lastStatus = null;

function frame() {
    const f = hs.screen.primary().fullFrame;
    return { x: f.x, y: f.y, w: f.w, h: spoon.lineHeight };
}

function setStatus(status) {
    if (!bar) return; // stopped while a ping was in flight
    if (status === lastStatus && status !== "disconnected") return;
    lastStatus = status;
    fadeTimer?.stop();
    fadeTimer = null;

    bar.setElementAttribute(0, "fillColor", COLORS[status]);
    bar.show();

    const fade = status === "connected" ? spoon.fadeConnected : status === "slow" ? spoon.fadeSlow : 0;
    if (fade > 0) fadeTimer = hs.timer.doAfter(fade, () => bar?.hide(0.5));
}

function check() {
    let rtt = null;
    hs.network.ping(spoon.ip, {
        count: 1,
        timeout: spoon.timeout,
        callback: (ping, event, info) => {
            if (event === "receivedPacket") rtt = info.rtt * 1000;
            else if (event === "didFail") setStatus("disconnected");
            else if (event === "didFinish") {
                if (rtt === null) setStatus("disconnected");
                else setStatus(rtt > spoon.slowThreshold ? "slow" : "connected");
            }
        },
    });
}

function onScreenChange() { bar?.setFrame(frame()); }

function start() {
    startTimer?.stop();
    startTimer = null;
    if (bar) return;
    lastStatus = null;
    bar = hs.canvas.create(frame())
        .level("screenSaver")
        .behavior("canJoinAllSpaces")
        .clickActivating(false)
        .ignoreMouseEvents(true)
        .appendElements([{ type: "rectangle", action: "fill", fillColor: COLORS.connected }]);
    hs.screen.on("change", onScreenChange);
    check();
    pingTimer = hs.timer.doEvery(spoon.interval, check);
}

function stop() {
    startTimer?.stop();
    if (bar) hs.screen.off("change", onScreenChange);
    pingTimer?.stop();
    fadeTimer?.stop();
    bar?.destroy();
    bar = pingTimer = fadeTimer = startTimer = null;
}

const spoon = module.exports = {
    // Settings; change them with the `config` option of hs.spoons.use().
    ip: "1.1.1.1",
    interval: 5,          // seconds between pings
    timeout: 1.0,         // seconds before a ping counts as lost
    slowThreshold: 300,   // ms
    lineHeight: 2,        // px
    fadeConnected: 5,     // seconds, 0 = never fade
    fadeSlow: 10,

    // Starts by itself, but only after hs.spoons.use() has applied its `config`.
    init() { if (!bar) startTimer ??= hs.timer.doAfter(0, start); },
    start, stop, check,
    status: () => lastStatus,
};
