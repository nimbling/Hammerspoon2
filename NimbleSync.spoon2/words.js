"use strict";
// How actions read in the menu, the log and the report.
const nameOf = (path) => path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

// What was done
function did(a) {
    const path = a.path + (a.dir ? "/" : "");
    switch (a.do) {
        case "upload": return `${a.replaces === null ? "Uploaded" : "Updated on Dropbox"}: ${path}`;
        case "download": return `${a.replaces === null ? "Downloaded" : "Updated on this Mac"}: ${path}`;
        case "mkdirRemote": return `Created folder on Dropbox: ${a.path}/`;
        case "mkdirLocal": return `Created folder on this Mac: ${a.path}/`;
        case "deleteRemote": return `Also deleted on Dropbox: ${path}`;
        case "trashLocal": return `Moved to Trash: ${path}`;
        case "renameLocal": return `Changed on both sides, kept both: ${a.from} renamed to ${nameOf(a.to)}`;
        default: { // moves
            if (folderOf(a.from) === folderOf(a.to)) return `${a.from} renamed to ${nameOf(a.to)}`;
            return `${a.from} moved to ${nameOf(a.from) === nameOf(a.to) ? (folderOf(a.to) || "the top folder") : a.to}`;
        }
    }
}

// What still has to be done, or didn't work: "Could not <this>"
function will(a) {
    const path = a.path + (a.dir ? "/" : "");
    switch (a.do) {
        case "upload": return `${a.replaces === null ? "upload" : "update on Dropbox"}: ${path}`;
        case "download": return `${a.replaces === null ? "download" : "update on this Mac"}: ${path}`;
        case "mkdirRemote": return `create folder on Dropbox: ${a.path}/`;
        case "mkdirLocal": return `create folder on this Mac: ${a.path}/`;
        case "deleteRemote": return `delete from Dropbox: ${path}${a.dir ? ` (${a.files} files)` : ""}`;
        case "trashLocal": return `move to Trash: ${path}${a.dir ? ` (${a.files} files)` : ""}`;
        case "renameLocal": return `keep both: rename ${a.from} to ${nameOf(a.to)}`;
        default: return folderOf(a.from) === folderOf(a.to) ? `rename ${a.from} to ${nameOf(a.to)}` : `move ${a.from} to ${a.to}`;
    }
}

module.exports = { did, will };
