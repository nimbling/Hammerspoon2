"use strict";
// Share links for files and folders in the synced folder.
const { key, neverSynced } = require("./paths.js");
const { isThere } = require("./local.js");
const dropbox = require("./dropbox.js");
const WAIT = 1800; // seconds to wait for a file that is still being uploaded

const isPublic = (link) => link.link_permissions?.resolved_visibility?.[".tag"] === "public";

// root, prefix: the synced folder here and in Dropbox. isIgnored(path, isDir). trouble(path): why it can't be uploaded, if so
// isPaused(), stopped(): state of the app
function linkMaker({ store, root, prefix, isIgnored, trouble, isPaused, stopped }) {
    async function existing(path) {
        const { links } = await dropbox.call("sharing/list_shared_links", { path, direct_only: true });
        return (links.find(isPublic) ?? links[0])?.url ?? null;
    }

    // full: a path on this Mac. waiting(name) is called once if the file isn't on Dropbox yet
    async function linkFor(full, waiting = () => {}) {
        const name = full.slice(full.lastIndexOf("/") + 1);
        if (full === root) throw new Error("Choose something inside the Dropbox folder");
        if (!full.startsWith(root + "/")) throw new Error(`${name} is not in the Dropbox folder`);
        const path = full.slice(root.length + 1), isDir = hs.fs.isDirectory(full);
        if (neverSynced(path) || hs.fs.isSymlink(full) || isIgnored(path, isDir)) throw new Error(`${name} was not synced yet, so no link is available.`);
        for (let seconds = 0; !store.one(path); seconds++) {
            if (!isThere(full)) throw new Error(`${name} is gone`);
            if (isPaused()) throw new Error(`${name} is not on Dropbox yet, and syncing is paused`);
            const error = trouble(path);
            if (error) throw new Error(`${name} could not be uploaded: ${error}`);
            if (seconds === WAIT) throw new Error(`${name} is still not on Dropbox`);
            if (seconds === 1) waiting(name);
            await dropbox.sleep(1);
            if (stopped()) throw new Error("Nimble Sync was stopped");
        }
        const there = `${prefix}/${store.one(path).path}`;
        const old = await existing(there);
        if (old) return old;
        try { return (await dropbox.call("sharing/create_shared_link_with_settings", { path: there })).url; }
        catch (e) {
            // Made elsewhere in the meantime
            const url = e.summary?.startsWith("shared_link_already_exists") ? await existing(there) : null;
            if (!url) throw e;
            return url;
        }
    }
    return { linkFor };
}

module.exports = { linkMaker };
