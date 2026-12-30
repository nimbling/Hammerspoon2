# Nimble Sync from the command line

For scripts and agents that need to know whether files are on Dropbox.

```sh
nimble-sync wait "$PROJECT" --timeout 300 || exit 1   # go on only when everything in the folder is on Dropbox
```

## Install

Nimble Sync has to be running, with `hs.ipc.start()` in your Hammerspoon config. Then choose **Install nimble-sync command** from the menu, or do the same by hand:

```sh
mkdir -p ~/.local/bin
ln -s "<config>/Spoons/NimbleSync.spoon2/bin/nimble-sync" ~/.local/bin/nimble-sync
```

`<config>` is your Hammerspoon config folder: type `hs.appinfo.configDir` in its console. Scripts started by an app or a hook often don't have `~/.local/bin` in their `PATH`. Use the full path `"$HOME/.local/bin/nimble-sync"` there.

## Commands

| Command | What it does |
|---|---|
| `nimble-sync status` | Is syncing healthy? |
| `nimble-sync status <path>` | Is this folder or file the same here and on Dropbox, right now? |
| `nimble-sync wait [path] [--timeout s]` | Waits until it is the same. Default: 120 seconds. Without a path: everything |
| `nimble-sync log [path] [-n lines]` | Recent activity. Default: 20 lines |
| `nimble-sync link <path>` | Prints a share link. **Anyone with the link can open it** |
| `nimble-sync sync` | Looks at everything now |
| `nimble-sync pause`, `nimble-sync resume` | Stops and starts syncing |

`--json` works with `status` and `wait`.

## Exit codes

| Code | Meaning | What a script should do |
|---|---|---|
| 0 | Fine | Go on |
| 1 | Needs attention: a file can't be synced, deletions wait for an answer, no connection, or the path isn't synced | Stop and show the output |
| 2 | Not syncing: paused, not logged in, not running, or another sync app is running | Stop and show the output |
| 3 | Not finished yet | Wait longer |
| 64 | Wrong command, or no such file | Fix the script |

Errors go to stderr, so `url=$(nimble-sync link file.zip)` only ever holds a link.

## Good to know

- **"The same" compares contents**, not dates: every file here against the list from Dropbox, fetched at that moment.
- **It can't see other computers.** If another Mac hasn't uploaded its work yet, this Mac doesn't know. Run `nimble-sync wait` on the Mac you're leaving, before you close it.
- **What is left out isn't checked:** files in `.mignore`, links, and folders you unticked.
- **A file that keeps changing never finishes.** Close logs and build output first, or wait for a smaller folder.
- **Don't read the log to find out if it's done.** It says what happened, not what is still to come. The log is for people: `~/Library/Application Support/NimbleSync/activity.log`.
- **Never start Maestral or the Dropbox app to check something.** Nimble Sync stops while either is running.
- Pausing to keep a build quiet? Always resume, also when the script fails: `trap 'nimble-sync resume' EXIT`

## Coming from Maestral

| Maestral | Nimble Sync |
|---|---|
| `maestral status` | `nimble-sync status` (the `Status` and `Sync errors` lines look the same) |
| `maestral filestatus <path>` | `nimble-sync status <path>` |
| `maestral activity`, `maestral history` | `nimble-sync log` |
| `maestral sharelink create <path>` | `nimble-sync link <path>` |
| `maestral pause`, `maestral resume` | `nimble-sync pause`, `nimble-sync resume` |
| `maestral start`, `maestral stop` | Not needed: it runs inside Hammerspoon |
| `maestral excluded` | **Choose folders…** in the menu |
