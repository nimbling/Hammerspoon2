# NetStatus

A thin connection status line across the top of the primary screen, for [Hammerspoon 2](https://github.com/cmsj/Hammerspoon2).

- Pings 1.1.1.1 every 5 seconds.
- Green is online, yellow is slow (over 300 ms), red is offline.
- Green and yellow fade out; red stays until the connection returns.

## Install

Copy `netstatus.js` into your Hammerspoon 2 config folder and add this to `init.js`:

```js
require("./netstatus.js");
```

It starts by itself. The address, interval, threshold, line height and fade times are at the top of the file.
