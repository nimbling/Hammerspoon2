"use strict";
// Login and API calls. Writing is off until allowWrites() names a folder ("" is all of Dropbox), and then works only inside that folder.
const { key } = require("./paths.js");
const APP_KEY = "6vnr7w3k1kldn4m"; // identifies the app, not a secret
const REDIRECT = "hammerspoon2://nimble-sync-auth";
const EVENT = "nimble-sync-auth";
const SERVICE = "NimbleSync", ACCOUNT = "dropbox-refresh-token";
const MB = 1024 * 1024;
const PART = 64 * MB; // larger files go up in parts of this size
const READ_ONLY = new Set(["files/list_folder", "files/list_folder/continue", "users/get_current_account", "users/get_space_usage", "files/get_metadata", "sharing/list_shared_links"]);
// Which paths a writing call touches, so they can be checked
const WRITES = {
    "files/create_folder_v2": (a) => [a.path],
    "files/move_v2": (a) => [a.from_path, a.to_path],
    "files/delete_v2": (a) => [a.path],
    "files/upload": (a) => [a.path],
    "sharing/create_shared_link_with_settings": (a) => [a.path],
    "files/upload_session/finish": (a) => [a.commit.path],
};

let writeRoot = null;
let access = null; // { token, expires }
let refreshing = null;

const sleep = (seconds) => new Promise((done) => hs.timer.doAfter(seconds, done));
const base64url = (bytes) => hs.hashing.base64Encode(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const form = (values) => Object.entries(values).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
// HTTP headers can only hold plain characters
const headerJSON = (value) => JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));

class DropboxError extends Error {
    constructor(message, status, summary) { super(message); this.status = status; this.summary = summary ?? ""; }
    // Dropbox refused because something is no longer as we thought. Looking again solves it
    get outdated() { return this.status === 409 && /conflict|not_found|content_hash_mismatch/.test(this.summary); }
}

// ---- What may be written ----
function allowWrites(folder) {
    if (folder !== null && folder !== "" && !/^\/[^/]+(\/[^/]+)*$/.test(folder)) throw new Error(`Not a Dropbox folder: ${folder}`);
    writeRoot = folder;
}
function mayWrite(endpoint, args) {
    const paths = WRITES[endpoint]?.(args);
    if (!paths) throw new Error(`Blocked: ${endpoint} is not on the list of allowed calls`);
    for (const path of paths) {
        const inside = writeRoot !== null && key(path).startsWith(key(writeRoot) + "/") && !path.slice(1).split("/").some((p) => !p || p === "." || p === "..");
        if (!inside) throw new Error(`Blocked: ${endpoint} outside the synced folder: ${path}`);
    }
}

// ---- Is Dropbox within reach? ----
// Two failed attempts in a row count as no; any answer, even a refusal, counts as yes
let misses = 0, onReach = null;
async function reaching(request) {
    try { const answer = await request; misses = 0; onReach?.(true); return answer; }
    catch (e) { if (++misses >= 2) onReach?.(false); throw e; }
}

// ---- Login ----
async function tokenRequest(values) {
    const res = await reaching(hs.http.post("https://api.dropboxapi.com/oauth2/token", form({ client_id: APP_KEY, ...values }),
        { "Content-Type": "application/x-www-form-urlencoded" }));
    let body = {};
    try { body = JSON.parse(res.body); } catch { /* reported below */ }
    if (res.status !== 200) throw new DropboxError(`Dropbox login failed: ${body.error_description ?? body.error ?? "HTTP " + res.status}`, res.status, body.error);
    access = { token: body.access_token, expires: Date.now() + (body.expires_in - 300) * 1000 };
    return body;
}

const isLoggedIn = async () => !!(await hs.keychain.get(SERVICE, ACCOUNT));

async function accessToken() {
    if (access && Date.now() < access.expires) return access.token;
    // Calls that arrive together share one refresh
    refreshing ??= (async () => {
        const refresh = await hs.keychain.get(SERVICE, ACCOUNT);
        if (!refresh) throw new DropboxError("Not logged in to Dropbox", 401);
        await tokenRequest({ grant_type: "refresh_token", refresh_token: refresh });
    })().finally(() => { refreshing = null; });
    await refreshing;
    return access.token;
}

// PKCE: a one-time secret made here proves that whoever redeems the code also started the login
let pending = null;
async function startLogin(useRedirect) {
    const { stdout } = await hs.task.runAsync("/usr/bin/openssl", ["rand", "-hex", "48"]);
    const random = stdout.trim();
    if (random.length !== 96) throw new Error("Could not create a login secret");
    pending = { verifier: random.slice(0, 64), state: random.slice(64), useRedirect };
    const query = { client_id: APP_KEY, response_type: "code", token_access_type: "offline", code_challenge_method: "S256",
        code_challenge: base64url(hs.hashing.digest("SHA256", pending.verifier)), state: pending.state };
    if (useRedirect) query.redirect_uri = REDIRECT;
    hs.urlevent.openURL("https://www.dropbox.com/oauth2/authorize?" + form(query));
}

async function finishLogin(code, state) {
    const login = pending;
    if (!login) throw new Error("No login in progress");
    if (login.useRedirect && state !== login.state) throw new Error("Login response doesn't match this request");
    pending = null;
    const values = { grant_type: "authorization_code", code: code.trim(), code_verifier: login.verifier };
    if (login.useRedirect) values.redirect_uri = REDIRECT;
    const body = await tokenRequest(values);
    if (!body.refresh_token) throw new Error("Dropbox sent no refresh token");
    hs.keychain.set(SERVICE, ACCOUNT, body.refresh_token, { label: "Nimble Sync: Dropbox login" });
    return (body.scope ?? "").split(" ");
}

function onRedirect(callback) {
    hs.urlevent.bind(EVENT, callback && ((_name, params) => callback(params)));
}

function logout() {
    access = null;
    return hs.keychain.remove(SERVICE, ACCOUNT);
}

// ---- Requests ----
// send(token) does one attempt from scratch and gives { status, body, retryAfter, id }. Nothing is reused between attempts
async function withRetries(endpoint, send) {
    for (let attempt = 1; ; attempt++) {
        let res = null, failure;
        try { res = await send(await accessToken()); }
        catch (e) {
            if (e instanceof DropboxError) throw e;
            failure = e.stderr?.trim() || e.message;
        }
        if (res?.status === 200) return res.body;
        if (res) {
            let summary = res.body.slice(0, 300);
            try { summary = JSON.parse(res.body).error_summary ?? summary; } catch { /* not JSON */ }
            failure = `HTTP ${res.status} ${summary} (request ${res.id ?? "unknown"})`;
            if (res.status === 401 && summary.startsWith("expired_access_token")) access = null;
            else if (res.status !== 429 && res.status < 500) throw new DropboxError(`${endpoint}: ${failure}`, res.status, summary);
        }
        if (attempt === 6) throw new DropboxError(`${endpoint}: ${failure}, after ${attempt} tries`, res?.status ?? 0);
        await sleep(res?.retryAfter || Math.min(2 ** attempt, 30));
    }
}

async function call(endpoint, args) {
    if (!READ_ONLY.has(endpoint)) mayWrite(endpoint, args);
    return JSON.parse(await withRetries(endpoint, async (token) => {
        const res = await reaching(hs.http.post(`https://api.dropboxapi.com/2/${endpoint}`, args === undefined ? "null" : JSON.stringify(args),
            { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }));
        const header = (name) => Object.entries(res.headers ?? {}).find(([k]) => k.toLowerCase() === name)?.[1];
        return { status: res.status, body: res.body, retryAfter: Number(header("retry-after")) || 0, id: header("x-dropbox-request-id") };
    }));
}

// File contents go through curl, straight from and to disk. The token is passed out of sight of other programs
const CURL = `/usr/bin/curl -sS --connect-timeout 20 --speed-limit 1 --speed-time 60 -X POST \
-K <(printf 'header = "Authorization: Bearer %s"\\n' "$NS_TOKEN") -H "Dropbox-API-Arg: $NS_ARG" -H "Content-Type: application/octet-stream" \
-w '\\n%{http_code} %header{retry-after};%header{x-dropbox-request-id}' "$NS_URL"`;
async function content(endpoint, args, { file, skip, count, out } = {}) {
    if (endpoint in WRITES) mayWrite(endpoint, args);
    else if (!["files/download", "files/upload_session/start", "files/upload_session/append_v2"].includes(endpoint)) throw new Error(`Blocked: ${endpoint}`);
    let script = CURL;
    if (out) script += ` -o "$NS_OUT"`;
    else if (!file) script += ` --data-binary ''`;
    else if (skip === undefined) script += ` --data-binary "@$NS_FILE"`;
    else script = `/bin/dd if="$NS_FILE" bs=${MB} skip=${skip / MB} count=${count / MB} 2>/dev/null | ${CURL} --data-binary @-`;
    return withRetries(endpoint, async (token) => {
        const { stdout } = await hs.task.runAsync("/bin/bash", ["-c", script], { environment: { PATH: "/usr/bin:/bin", LC_ALL: "en_US.UTF-8",
            NS_TOKEN: token, NS_ARG: headerJSON(args), NS_URL: `https://content.dropboxapi.com/2/${endpoint}`, NS_FILE: file ?? "", NS_OUT: out ?? "" } });
        const cut = stdout.lastIndexOf("\n"), [, status, retry, id] = stdout.slice(cut + 1).match(/^(\d+) (.*?);(.*)$/);
        const ok = status === "200";
        return { status: Number(status), body: out ? (ok ? "" : hs.fs.read(out) ?? "") : stdout.slice(0, cut), retryAfter: Number(retry) || 0, id };
    });
}

// rev: the version this replaces, or null for a new file. Dropbox refuses if that isn't what is there now,
// or if what arrives doesn't match the hash
async function upload(path, file, { rev, hash, size, modified }) {
    const commit = { path, mode: rev ? { ".tag": "update", update: rev } : { ".tag": "add" }, autorename: false, mute: true,
        client_modified: new Date(modified * 1000).toISOString().slice(0, 19) + "Z" };
    if (size <= PART) return JSON.parse(await content("files/upload", { ...commit, content_hash: hash }, { file }));
    mayWrite("files/upload", commit);
    const before = hs.fs.attributes(file);
    const { session_id } = JSON.parse(await content("files/upload_session/start", { close: false }, { file, skip: 0, count: PART }));
    for (let offset = PART; offset < size; offset += PART)
        await content("files/upload_session/append_v2", { cursor: { session_id, offset }, close: false }, { file, skip: offset, count: PART });
    const after = hs.fs.attributes(file);
    if (after?.size !== size || after.modificationDate !== before.modificationDate) throw new DropboxError(`${path} changed during the upload`, 409, "content_hash_mismatch");
    const done = JSON.parse(await content("files/upload_session/finish", { cursor: { session_id, offset: size }, commit }));
    if (done.content_hash !== hash) throw new DropboxError(`${path} arrived damaged`, 0);
    return done;
}

const download = (rev, out) => content("files/download", { path: `rev:${rev}` }, { out });

// Waits up to about two minutes. Needs no login: the cursor is enough. curl, because Dropbox
// can hold the line for longer than hs.http waits
async function waitForChange(cursor) {
    const { stdout } = await reaching(hs.task.runAsync("/usr/bin/curl", ["-sS", "--max-time", "150", "-H", "Content-Type: application/json",
        "-d", JSON.stringify({ cursor, timeout: 30 }), "https://notify.dropboxapi.com/2/files/list_folder/longpoll"]));
    const body = JSON.parse(stdout);
    if (body.error_summary) throw new DropboxError(`longpoll: ${body.error_summary}`, 409, body.error_summary);
    if (body.backoff) await sleep(body.backoff);
    return body.changes;
}

module.exports = { onReach: (callback) => { misses = 0; onReach = callback; }, call, upload, download, waitForChange, allowWrites, startLogin, finishLogin, onRedirect, isLoggedIn, logout, sleep, DropboxError };
