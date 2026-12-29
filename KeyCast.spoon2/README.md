# KeyCast

Shows what you type on screen, for demos and screen recordings, for [Hammerspoon 2](https://github.com/Hammerspoon/Hammerspoon2).

- **⌃⇧⌘P** switches it on and off.
- Letters join into words in one popup that grows as you type; shortcuts show as `⌘-⇧-%`.
- Popups are real macOS glass (a plain blur before macOS 26).
- Only listens, so your keystrokes still reach the app you are typing in.

**It shows whatever you type, so switch it off before entering anything private.**

## Install

1. Copy `KeyCast.spoon2` into the `Spoons` folder of your Hammerspoon 2 config.
2. Build the helper that draws the popups (needs Apple's Command Line Tools: `xcode-select --install`):

   ```sh
   cd KeyCast.spoon2/native
   swiftc -O KeyCastGlass.swift -o KeyCastGlass
   ```

3. Load it in your `init.js`:

   ```js
   hs.spoons.load("KeyCast");
   ```

Hammerspoon 2 needs Accessibility permission. The helper never reads the keyboard; it only draws the text it is given, and only runs while KeyCast is on.

## Settings

Display times and the number of popups are at the top of `init.js`. Font size and darkness are at the top of `native/KeyCastGlass.swift`; rebuild after changing them. In ⌘ and ⌃ combinations, shifted symbols match the U.S. and Dutch keyboard layouts.
