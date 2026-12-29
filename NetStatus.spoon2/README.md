# NetStatus

A thin connection status line across the top of the primary screen, for [Hammerspoon 2](https://github.com/cmsj/Hammerspoon2).

- Pings 1.1.1.1 every 5 seconds.
- Green is online, yellow is slow (over 300 ms), red is offline.
- Green and yellow fade out; red stays until the connection returns.

## Install

Add this to your Hammerspoon 2 `init.js`:

```js
hs.spoons.use("NetStatus", { source: "nimbling/Hammerspoon2" });
```

It starts by itself.

## Settings

Pass these with `config`, for example `config: { interval: 10 }`:

- `ip`: address to ping, `"1.1.1.1"` by default.
- `interval`: seconds between pings (5).
- `timeout`: seconds before a ping counts as lost (1).
- `slowThreshold`: milliseconds before the line turns yellow (300).
- `lineHeight`: height of the line in points (2).
- `fadeConnected`, `fadeSlow`: seconds before the green and yellow lines fade (5 and 10); 0 keeps them.
