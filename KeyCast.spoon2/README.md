# KeyCast

Shows what you type on screen, for demos and screen recordings, for [Hammerspoon 2](https://github.com/Hammerspoon/Hammerspoon2).

- **⌃⇧⌘P** switches it on and off.
- Letters join into words in one popup that grows as you type; shortcuts show as `⌘-⇧-%`.
- Popups are real macOS glass (a plain blur before macOS 26).
- Only listens, so your keystrokes still reach the app you are typing in.

**It shows whatever you type, so switch it off before entering anything private.**

## Install

Add this to your Hammerspoon 2 `init.js`:

```js
hs.spoons.use("KeyCast", { source: "nimbling/Hammerspoon2" });
```

The first time you switch it on, it compiles the small Swift helper that draws the popups. That needs Apple's Command Line Tools (`xcode-select --install`). Hammerspoon 2 also needs Accessibility permission.

The helper never reads the keyboard: it only draws the text it is given, and only runs while KeyCast is on.

## Settings

Display times and the number of popups are at the top of `init.js`. Font size and darkness are at the top of `native/KeyCastGlass.swift`; delete `native/KeyCastGlass` after changing them and it is rebuilt. In ⌘ and ⌃ combinations, shifted symbols match the U.S. and Dutch keyboard layouts.
