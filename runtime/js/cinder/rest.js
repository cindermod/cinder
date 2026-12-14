// Vencord's RestAPI over Phoenix's own REST client (core/rest.cpp): requests carry Phoenix's
// headers and go through its rate limiting; no token is ever read by Cinder.
//   RestAPI.get({ url: "/users/@me", query: { with_counts: true } }) -> { ok, status, body, text }
// Like Discord's client it rejects when the request fails. An API error (4xx/5xx with a Discord
// error) rejects with { ok: false, status, body: { code, message } }; a network failure or rate
// limit rejects with status 0.
const N = globalThis.__native;
const pending = new Map();
let seq = 0;

globalThis.__cinderRestDone = (id, status, body, error) => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    const st = Number(status) || 0;
    let parsed = body;
    try { parsed = body ? JSON.parse(body) : undefined; } catch { }
    if (error || !st)
        return p.reject(Object.assign(new Error(`${p.method} ${p.url}: ${error || "failed"}`), { ok: false, status: st, body: parsed, text: body }));
    p.resolve({ ok: true, status: st, body: parsed, text: body, headers: {} });
};

function send(method, opts) {
    if (typeof opts === "string") opts = { url: opts };
    let url = String(opts.url ?? "");
    if (/^https?:/i.test(url)) url = url.replace(/^https?:\/\/[^/]+\/api(\/v\d+)?/i, "");
    if (opts.query) {
        const q = Object.entries(opts.query).filter(([, v]) => v != null)
            .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");
        if (q) url += (url.includes("?") ? "&" : "?") + q;
    }
    const body = opts.body === undefined ? "" : typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
    return new Promise((resolve, reject) => {
        const id = String(++seq);
        pending.set(id, { resolve, reject, method, url });
        if (!N.rest(id, method, url, body)) {
            pending.delete(id);
            reject(new Error(`${method} ${url}: not supported`));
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
