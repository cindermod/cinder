// Vencord's RestAPI over Phoenix's own REST client (core/rest.cpp): requests carry Phoenix's
// headers and go through its rate limiting; Cinder adds no login of its own to them and doesn't look at Phoenix's.
//   RestAPI.get({ url: "/users/@me", query: { with_counts: true } }) -> { ok, status, body, text }
// A FormData body (or a Blob, or Discord's `attachments: [{ name, file, filename }]` option, with
// `body` then sent as payload_json) goes out as multipart/form-data, as Discord's client sends
// sticker uploads; anything else is JSON.
// Like Discord's client it rejects when the request fails. An API error (4xx/5xx with a Discord
// error) rejects with { ok: false, status, body: { code, message } }; a network failure or rate
// limit rejects with status 0.
// While Cinder isn't sure which account it would be for (two are connected, one signs in or just left), only GET is sent (cinder/accounts.js). Anything else rejects with twoAccounts: true, and
// Cinder says so once per plugin; `refused` in the options: what it says instead.
// Looking somebody up by id (GET /users/:id, /users/:id/profile) goes through a brake: cinder/lookups.js.
import { tellRefused } from "cinder/accounts";
import { isLookup, lookup } from "cinder/lookups";

const C = globalThis.__cinder;
const N = globalThis.__native;
const TWO_ACCOUNTS = "not sure yet which account this is";   // (kRestHeld in core/rest.h)
const pending = new Map();
let seq = 0;
// The address in an error's message, which often ends in the log: people share that, so without ids and the query.
// A part stays if it is a word of the route, and never right after one that names somebody's thing (as in core/log_clean.h).
const NAMES = new Set(["invites", "templates", "gift-codes", "reactions", "vanity-url"]);
const routeOf = url => url.split("?")[0].split("/").map((part, i, all) => !part || /^@?[a-z_-]+$/.test(part) && !NAMES.has(all[i - 1]) ? part : ":id").join("/");
// Why a request failed, in Cinder's own words (core/rest.cpp, host/features/rest.js). Anything else may come from the
// system, which likes to repeat the address.
const REASONS = new Set(["request faulted", "request failed", "timed out", "unreadable response", "Discord restarted",
    "files can't be sent on phones yet", "plugins can't ask for this on phones", TWO_ACCOUNTS]);
const why = (status, error) => REASONS.has(error) ? error : status ? `HTTP ${status}` : "no answer";

globalThis.__cinderRestDone = (id, status, body, error) => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    const st = Number(status) || 0;
    let parsed = body;
    try { parsed = body ? JSON.parse(body) : undefined; } catch { }
    if (error || !st) {
        const twoAccounts = !st && error === TWO_ACCOUNTS;
        if (twoAccounts) tellRefused(p.owner, p.refused);
        return p.reject(Object.assign(new Error(`${p.method} ${routeOf(p.url)}: ${why(st, error)}`), { ok: false, status: st, body: parsed, text: body, ...(twoAccounts && { twoAccounts }) }));
    }
    p.resolve({ ok: true, status: st, body: parsed, text: body, headers: {} });
};

// The multipart form for a request, or undefined for a JSON one.
function formOf(opts) {
    if (opts.body instanceof FormData) return opts.body;
    if (opts.body instanceof Blob) {
        const f = new FormData();
        f.append("file", opts.body);
        return f;
    }
    if (!Array.isArray(opts.attachments) || !opts.attachments.length) return undefined;
    // Discord's HTTP util: each { name, file, filename } is a file field, opts.fields are text
    // fields, and a body rides along as payload_json.
    const f = new FormData();
    for (const a of opts.attachments) f.append(a.name, a.file, a.filename);
    for (const x of opts.fields ?? []) f.append(x.name, x.value);
    if (opts.body !== undefined) f.append("payload_json", typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body));
    return f;
}

function send(method, opts) {
    if (typeof opts === "string") opts = { url: opts };
    let url = String(opts.url ?? "");
    if (/^https?:/i.test(url)) url = url.replace(/^https?:\/\/[^/]+\/api(\/v\d+)?/i, "");
    if (opts.query) {
        const q = Object.entries(opts.query).filter(([, v]) => v != null)
            .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");
        if (q) url += (url.includes("?") ? "&" : "?") + q;
    }
    let body = opts.body === undefined ? "" : typeof opts.body === "string" ? opts.body : undefined, contentType;
    const form = formOf(opts);
    if (form) ({ bytes: body, contentType } = globalThis.__cinderEncodeForm(form));
    else body ??= JSON.stringify(opts.body);
    const owner = C.currentOwner(), go = () => request(method, url, body, contentType, owner, opts.refused);
    return isLookup(method, url) ? lookup(url, go) : go();
}

function request(method, url, body, contentType, owner, refused) {
    return new Promise((resolve, reject) => {
        const id = String(++seq);
        pending.set(id, { resolve, reject, method, url, owner, refused });
        if (!N.rest(id, method, url, body, contentType)) {
            pending.delete(id);
            reject(new Error(`${method} ${routeOf(url)}: not supported`));
        }
    });
}

export const RestAPI = {
    get: o => send("GET", o),
    post: o => send("POST", o),
    put: o => send("PUT", o),
    patch: o => send("PATCH", o),
    del: o => send("DELETE", o),
    delete: o => send("DELETE", o),
};
