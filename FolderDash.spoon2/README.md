# FolderDash
![FolderDash Screenshot](../FolderDash%20Screenshot.png?raw=true "FolderDash Screenshot")

Adds a side panel to macOS Open/Save dialogs, for [Hammerspoon 2](https://github.com/cmsj/Hammerspoon2).

- Favorites, recent folders and settings, right beside the dialog.
- Hover over a Finder window behind the dialog to highlight it, and click it to take the dialog to that folder.
- Navigates with a real drag-and-drop through a small Swift helper. Bar color, highlight color and excluded apps are configurable.

## Install

Add this to your Hammerspoon 2 `init.js`:

```js
hs.spoons.use("FolderDash", { source: "nimbling/Hammerspoon2" });
```

The first time, it compiles its small Swift helper on your Mac. That needs Apple's Command Line Tools (`xcode-select --install`). Hammerspoon 2 also needs Accessibility permission.

## Use

- **♥** favorites, **◔** recents, **⚙︎** colors and excluded apps.
- Option-click **♥** or **◔** to edit that list as a text file, one folder per line.

Your lists and colors are stored in a `folderdash` folder in your Hammerspoon 2 config, not in the Spoon.

## Settings

Pass these with `config`, for example `config: { panelSide: "left" }`:

- `panelSide`: `"right"` (default) or `"left"` of the dialog.
- `maxRecents`: how many recent folders to keep, 20 by default.
