# Nimble Sync

Keeps a folder on your Mac in sync with your Dropbox, from the menu bar, for [Hammerspoon 2](https://github.com/Hammerspoon/Hammerspoon2). Made to replace [Maestral](https://github.com/samschott/maestral), which is no longer maintained.

> **This is new.** It syncs real files in both directions. It has many tests, but few people have used it. Have a backup, and look at the [trial run](#trial-run) first.

- Changes go up within seconds, and come down as soon as Dropbox reports them
- Choose which folders are on this Mac
- Both copies are kept when a file changed on both sides
- Files deleted on Dropbox go to the Trash here
- **Copy Dropbox Link** in Finder's right-click menu
- A warning in the menu bar when Dropbox can't be reached

It doesn't have online-only files, badges in Finder, or support for more than one account. Not made by or connected to Dropbox.

## Needs

- macOS 26 or later, and Hammerspoon 2.0.1 or later
- rclone, for reading and comparing local files: `brew install rclone`

## Install

1. Quit other apps that sync the same folder, such as Dropbox or Maestral. Nimble Sync stops while one of them is running.
2. Add this to your Hammerspoon config:

   ```js
   hs.spoons.use("NimbleSync", { source: "nimbling/Hammerspoon2" })
   ```

3. A small window opens. Select or create your Dropbox folder, then log in. If you close it, click the menu bar icon.
4. Select the folders to sync, or choose **Sync All**. Nothing is synced before that.

If your Dropbox folder already has your files, they are compared, not downloaded again. If you used Maestral, the folder window has a button to copy its exclusions. Everything in the folder you select goes to Dropbox, so select your Dropbox folder or an empty one.

The login is kept in your Keychain. The file list, log and report are in `~/Library/Application Support/NimbleSync`. Nothing is sent anywhere but to Dropbox.

## Settings

**Settings…** in the menu has the Dropbox folder, the folders to sync, **Copy Dropbox Link** in Finder, the `nimble-sync` command and your account. If you select another Dropbox folder, the old one stays as it is, but isn't synced anymore.

## Remove

Turn off the Finder item and the command in **Settings…**, choose **Log out** there, and take Nimble Sync out of your Hammerspoon config. Your files stay. To remove its own data too, delete `~/Library/Application Support/NimbleSync`. If your Hammerspoon config is in Dropbox, don't delete the Spoon while another Mac uses it.

## Leaving files out

Files matching `.mignore` in the Dropbox folder (same syntax as `.gitignore`) are left out. Links are never synced.

## How it decides

Each path is compared in three versions: this Mac, Dropbox, and how it was when both last matched.

- Changed on one side: the change goes to the other side.
- Changed on both sides: both copies are kept.
- Deleted on one side, changed on the other: the change wins.
- Ignored items and links are never uploaded, downloaded or deleted.
- More than 100 deletions at once wait for a yes.
- A missing or empty folder stops everything.
- A file that is still being written waits until it has been quiet for 2 seconds.

After the first look only changed places are looked at. Once a day, while the Mac isn't used, every file is read again.

## Folders on this Mac

**Select Folders…** in the menu shows a tree, sorted by name or size. An unticked folder stays on Dropbox. You choose what happens to it on this Mac: **Move to Trash** or **Keep on This Mac**.

- Anything in it that isn't on Dropbox is listed first: files that haven't uploaded yet, ignored items and links. You decide whether they go to the Trash too.
- The choice is saved before anything moves, so a stop halfway can't delete the folder from Dropbox.
- A folder that is renamed on Dropbox stays switched off.
- A kept folder is not synced in either direction, so it has no backup on Dropbox. If you tick it again, both copies are combined: a file that differs is kept twice, and what was deleted on one side comes back.
- If you rename or move a kept folder on this Mac, it is a new folder to Nimble Sync, and is uploaded.

## Share links

Right-click a file or folder in Finder, then **Copy Dropbox Link**. Anyone with the link can open it. An existing link is used again. If the file is still being uploaded, the link follows when it's done.

The menu item comes from a small Finder extension. Turn it on in **Settings…**. It is built on your own Mac from the source in `finder/`, so macOS doesn't show a warning about a downloaded app. That needs Apple's Command Line Tools, which are offered if you don't have them.

## Command line

`bin/nimble-sync` tells scripts whether syncing is healthy, waits until a folder is on Dropbox, and makes links. See [COMMAND-LINE.md](COMMAND-LINE.md).

## Trial run

`trial.js` shows what the first sync of another folder would do. It only reads:

```js
require(hs.appinfo.configDir + "/Spoons/NimbleSync.spoon2/trial.js").trial({ root: "/Users/me/Dropbox", off: ["Not on this Mac"] })
```

The result is in `trial.txt`, next to the log.

## Files

| File | Job |
|---|---|
| `init.js` | Starts `main.js`, or the previous version if this one is incomplete |
| `main.js` | Menu, watchers, full check |
| `dropbox.js` | Login and API calls; writes only inside the synced folder |
| `local.js` | Lists local files, and hashes only what changed |
| `folders.js` | Which folders are switched off, and switching them |
| `windows.js`, `page.js`, `page.css` | What all windows share |
| `picker.js`, `picker.html` | The window for picking folders |
| `dialog.js`, `dialog.html` | Questions |
| `setup.html`, `extras.html`, `settings.html` | The first-start windows and Settings |
| `selection.js` | Which boxes are ticked. A pure function, also used in the window |
| `cli.js`, `bin/nimble-sync` | The command line |
| `links.js` | Share links |
| `finder/` | The Finder extension, and the script that builds it |
| `trial.js` | Trial run that changes nothing |
| `maestral.js` | Reads which folders Maestral left out |
| `account.js` | Photo, plan and storage for the menu |
| `words.js` | How actions read in the menu and log |
| `execute.js` | Carries out the plan, checking each file again first |
| `store.js` | Saved list of what is on Dropbox |
| `plan.js` | Decides what to do. A pure function: no files, no network |
| `paths.js` | Name matching and ignore rules |

Tests: `node test/run.js`, or `node test/plan.js 600000` for more random histories. `test/live.js` tests against the real Dropbox. It switches to `~/Nimble Sync Test` first, **deletes everything in there**, and switches back at the end: `require(".../test/live.js").start()` in Hammerspoon, then read `nsLive`.
