"use strict";

// "Is There Net"-style status line: thin colored bar on top of the primary screen.
// green = online (fades), yellow = slow (fades), red = offline (stays).
function createNetStatus(hs, config = {}) {
    const cfg = Object.assign({
        ip: "1.1.1.1",
        interval: 5,          // seconds between pings
        timeout: 1.0,         // seconds before a ping counts as lost
        slowThreshold: 300,   // ms
        lineHeight: 2,        // px
        fadeConnected: 5,     // seconds, 0 = never fade
        fadeSlow: 10,
    }, config);

    const colors = {
        connected:    { red: 0.2, green: 0.8, blue: 0.2, alpha: 1 },
        slow:         { red: 1.0, green: 0.8, blue: 0.0, alpha: 1 },
        disconnected: { red: 1.0, green: 0.2, blue: 0.2, alpha: 1 },
    };

    let bar = null, fadeTimer = null, pingTimer = null, lastStatus = null, stopped = false;

    function frame() {
        const f = hs.screen.primary().fullFrame;
        return { x: f.x, y: f.y, w: f.w, h: cfg.lineHeight };
    }

    function setStatus(status) {
        if (stopped) return;
        if (status === lastStatus && status !== "disconnected") return;
        lastStatus = status;
        if (fadeTimer) { fadeTimer.stop(); fadeTimer = null; }

        bar.setElementAttribute(0, "fillColor", colors[status]);
        bar.show();

        const fade = status === "connected" ? cfg.fadeConnected : status === "slow" ? cfg.fadeSlow : 0;
        if (fade > 0) fadeTimer = hs.timer.doAfter(fade, () => bar.hide(0.5));
    }

    function check() {
        let rtt = null;
        hs.network.ping(cfg.ip, {
            count: 1,
            timeout: cfg.timeout,
            callback: (ping, event, info) => {
                if (event === "receivedPacket") rtt = info.rtt * 1000;
                else if (event === "didFail") setStatus("disconnected");
                else if (event === "didFinish") {
                    if (rtt === null) setStatus("disconnected");
                    else setStatus(rtt > cfg.slowThreshold ? "slow" : "connected");
                }
            },
        });
    }

    function onScreenChange() { bar.setFrame(frame()); }

    function stop() {
        stopped = true; // a ping may still be in flight
        hs.screen.off("change", onScreenChange);
        if (pingTimer) pingTimer.stop();
        if (fadeTimer) fadeTimer.stop();
        if (bar) bar.destroy();
        pingTimer = fadeTimer = bar = null;
    }

    function start() {
        bar = hs.canvas.create(frame())
            .level("screenSaver")
            .behavior("canJoinAllSpaces")
            .clickActivating(false)
            .ignoreMouseEvents(true)
            .appendElements([{ type: "rectangle", action: "fill", fillColor: colors.connected }]);
        hs.screen.on("change", onScreenChange);
        check();
        pingTimer = hs.timer.doEvery(cfg.interval, check);
    }

    return { start, stop, check, status: () => lastStatus };
}

module.exports = createNetStatus(hs);
module.exports.start();
