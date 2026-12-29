# KeyCast

Shows every key you press on screen, for demos and screen recordings, for [Hammerspoon 2](https://github.com/cmsj/Hammerspoon2).

- **⌃⇧⌘P** switches it on and off.
- Shows modifiers and the resulting character, such as `⇧-%` or `⌘-⇧-A`.
- Only listens, so your keystrokes still reach the app you are typing in.

**It shows whatever you type, so switch it off before entering anything private.**

## Install

Copy `keycast.js` into your Hammerspoon 2 config folder and add this to `init.js`:

```js
require("./keycast.js");
```

Hammerspoon 2 needs Accessibility permission. Display times are at the top of the file. In ⌘ and ⌃ combinations, shifted symbols match the U.S. and Dutch keyboard layouts.
