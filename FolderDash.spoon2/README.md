# FolderDash

Adds a side panel to macOS Open/Save dialogs, for [Hammerspoon 2](https://github.com/cmsj/Hammerspoon2).

- Favorites, recent folders and settings, right beside the dialog.
- Hover over a Finder window behind the dialog to highlight it, and click it to take the dialog to that folder.
- Navigates with a real drag-and-drop through a small Swift helper. Bar color, highlight color and excluded apps are configurable.

## Install

1. Copy `FolderDash.spoon2` into the `Spoons` folder of your Hammerspoon 2 config.
2. Build the helper (needs Apple's Command Line Tools: `xcode-select --install`):

   ```sh
   cd FolderDash.spoon2/native
   swiftc -O FolderDashDrag.swift -o FolderDashDrag
   ```

3. Load it in your `init.js`:

   ```js
   hs.spoons.load("FolderDash");
   ```

Hammerspoon 2 needs Accessibility permission.

## Use

- **♥** favorites, **◔** recents, **⚙︎** colors and excluded apps.
- Option-click **♥** or **◔** to edit that list as a text file, one folder per line.

Your lists and colors are stored in a `folderdash` folder in your Hammerspoon 2 config, not in the Spoon. Panel side and the number of recents are set near the bottom of `init.js`.
