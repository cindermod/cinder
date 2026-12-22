// Discord's requests to its API, for http.block, http.url, http.request, http.response and rest.
//
// All of them go through get, post, put, patch and del of HTTPUtils: get({ url, query, body, ... }) gives
// a promise for { status, body, text, ... }, which rejects with the same when Discord refuses. The sign-in is
// added further in, where Cinder never looks. Of a request only its address, query and body are read.
import { arrives, isOpen, kindOf, mayAsk, mayHaveSecrets, routeOf, split, splitList, stopped } from "../../routes.mjs";
import { note, offer } from "./note.js";

const PATH = "../discord_common/js/packages/http-utils/HTTPUtils.tsx";
const METHODS = { get: "GET", post: "POST", put: "PUT", patch: "PATCH", del: "DELETE" };
export const plain = {};   // "GET" -> Discord's own function, which plugins don't see
const parts = {};          // "block", "url", "request", "response" -> { cinder, wanted: Set, watched: Set, told }
let hooked = false, report = () => { }, any;

// Finds HTTPUtils. false: this isn't it. undefined: it is, but not as we know it.
export function find(cinder, exports, path) {
    if (path !== PATH) return false;
    if (plain.GET) return true;
    const http = cinder.value(exports, "HTTP");
    const names = Object.keys(METHODS);
    if (!names.every(n => typeof cinder.value(http, n) === "function" && typeof cinder.value(exports, n) === "function")) return undefined;
    for (const n of names) plain[METHODS[n]] = http[n];
    return true;
}

function hook(cinder, exports) {
    if (hooked) return;
    hooked = true;
    for (const n of Object.keys(METHODS)) {
        const f = wrap(METHODS[n]);
        cinder.replace(exports.HTTP, n, f);
        cinder.replace(exports, n, f);
    }
}
// Requests that Cinder answers itself, whatever plugins are on: fn(method, options) gives { status, body } or
// undefined. For what exists on this device only (gateway.inject). false: Discord's requests weren't found.
let itself;
export function answerSome(cinder, fn) {
    const exports = cinder.find(PATH);
    if (!exports || !find(cinder, exports, PATH)) return false;
    hook(cinder, exports);
    itself = fn;
    return true;
}
// The last look at a request that nobody holds: fn(route, channel, body) says whether it may go. body: undefined when
// it can't be read.
let last;
export const checkLast = fn => { last = fn; };
function mayGo(method, options) {
    if (!last || !options || typeof options.url !== "string") return true;
    const route = `${method} ${routeOf(options.url)}`;
    return last(route, options.url.split("/")[2], isData(options.body) ? options.body : undefined) ? true : route;
}
function answered({ status, body }, callback) {
    const answer = { ok: status < 300, status, body, text: JSON.stringify(body), headers: {} };
    if (callback) callback(Object.assign({ hasErr: false }, answer));
    if (answer.ok) return Promise.resolve(answer);
    return Promise.reject(Object.assign(new Error("Stopped by a plugin"), answer));
}

// One of the four features.
export const part = name => cinder => {
    const me = parts[name] = { cinder, wanted: new Set(), watched: new Set(), told: false };
    report = cinder.report;
    any = cinder;
    return {
        module(exports, { path }) {
            const found = find(cinder, exports, path);
            if (found === false) return;
            if (!found) return cinder.missing();
            hook(cinder, exports);
            cinder.ready();
        },
        on: {
            // A third list says where a plugin protects something. Here the saved settings do: see guards.
            wanted(routes, watched) {
                me.told = true;
                me.wanted = new Set(routes);
                me.watched = new Set(watched || []);
            },
        },
    };
};

// How long a request is held for the plugins, before it is sent and again after its answer. A plugin that says it
// needs longer (pending) has 5 seconds. Discord itself never stands still for this.
const LIMIT = 1000;
const STARTING = 5000;   // the same while the runtime hasn't said anything yet: it may still be starting
// Until then only what a plugin protects waits.
const wants = (name, route) => !!parts[name] && (parts[name].told && parts[name].wanted.has(route) || !parts[name].told && guards(name, route) || !!crashed(name, route));
const watches = (name, route) => !!parts[name] && parts[name].watched.has(route);
// A plugin that is on protects something here, so nothing is sent without its answer. By the saved settings.
const guards = (name, route) => !!parts[name] && parts[name].cinder.guarded().includes(route);
// The same where that plugin is off after a crash: it can't answer, so nobody is asked.
const crashed = (name, route) => (name === "block" || name === "request") && parts[name] ? parts[name].cinder.crashed(route) : undefined;
// JSON data, and not a form, a file or text.
const isData = v => {
    if (!v || typeof v !== "object") return false;
    const proto = Object.getPrototypeOf(v);
    return Array.isArray(v) || !proto || !Object.getPrototypeOf(proto);
};
// One round of questions about a request. Once the time is up, no more is asked and every answer is undefined.
function round() {
    const limit = Object.keys(parts).every(name => parts[name].told) ? LIMIT : STARTING;
    let late = false, ring;
    const up = new Promise(r => { ring = r; });
    setTimeout(() => { late = true; ring(); }, limit);
    async function ask(name, ...args) {
        if (late) return undefined;
        const { cinder } = parts[name];
        let out = await Promise.race([cinder.ask(limit, name, ...args), up]);
        if (out && out.pending !== undefined) out = await cinder.later(out.pending);
        if (out === undefined) { late = true; report("http-late"); }
        return out || undefined;
    }
    return {
        ask,
        get late() { return late; },
        // About a body: gives { cancel }, { body } or {}.
        async askBody(name, data, args, seen) {
            const out = await ask(name, ...args(seen ? seen.text : ""));
            if (!out) return { none: true };
            if (out && out.cancel) return out;
            if (out.body === undefined) return {};
            // An answer that makes no sense is none: nobody knows what a plugin protected in it.
            const body = seen && isData(out.body) && Array.isArray(out.body) === Array.isArray(data) ? seen.back ? seen.back(out.body) : out.body : undefined;
            return body ? { body: Array.isArray(data) ? body : Object.assign({}, body, seen.kept) } : { none: true };
        },
    };
}

function queryText(query) {
    if (query === undefined || query === null) return "";
    if (typeof query === "string") return query.replace(/^\?/, "");
    // As superagent writes it: a list is the same name several times.
    const one = (k, v) => v === undefined || v === null ? [] : Array.isArray(v) ? [].concat(...v.map(x => one(k, x)))
        : typeof v === "object" ? [].concat(...Object.keys(v).map(x => one(`${k}[${x}]`, v[x]))) : [`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`];
    return [].concat(...Object.keys(query).map(k => one(k, query[k]))).join("&");
}
// { url, query }, apart as Discord's own requests have them: it queues requests of one url after a rate limit.
export function address(path) {
    const q = path.indexOf("?");
    return q < 0 ? { url: path, query: undefined } : { url: path.slice(0, q), query: path.slice(q + 1) };
}
const param = (path, name) => { const m = new RegExp(`[?&]${name}=([^&]*)`).exec(path); return m ? m[1] : undefined; };

function wrap(method) {
    const original = plain[method];
    return function (options, callback, ...rest) {
        let held, mine;
        if (itself) try { mine = itself(method, typeof options === "string" ? { url: options } : options); } catch (e) { report("http"); }
        if (mine) return answered(mine, callback);
        const go = mayGo(method, options);
        if (go !== true) { report(`held-${kindOf(go)}`); return answered(stopped(go), callback); }
        try { held = hold(method, options); } catch (e) { report("http"); }
        if (held && held.waits) return through(held, original, options, callback, rest);
        const result = original.call(this, options, callback, ...rest);
        if (held && watches("response", held.route)) {
            const tell = r => { if (r && typeof r.status === "number") try { parts.response.cinder.post("response", held.route, held.asked, r.status, textOf(r), ""); } catch (e) { report("http"); } };
            result.then(tell, tell);
        }
        return result;
    };
}
// The JSON text of an answer for the plugins, and what was taken out of it.
const seenIn = r => !isData(r.body) ? undefined : typeof r.text === "string" && !mayHaveSecrets(r.text) ? { text: r.text, kept: {} } : split(r.body);
const textOf = r => (seenIn(r) || { text: "" }).text;

// Whether this request is one for the plugins: { route, asked, waits }. Tells those that only watch.
function hold(method, options) {
    const given = typeof options === "string" ? { url: options } : options;
    if (!given || typeof given.url !== "string") return undefined;
    const route = `${method} ${routeOf(given.url)}`;
    const names = Object.keys(parts);
    const waits = names.some(name => wants(name, route));
    if (!waits && !names.some(name => watches(name, route)) || !isOpen(route)) return undefined;
    const query = method === "GET" ? queryText(given.query) : "";
    const asked = query ? given.url + (given.url.includes("?") ? "&" : "?") + query : given.url;
    if (watches("block", route)) parts.block.cinder.post("block", route, asked);
    if (watches("request", route)) parts.request.cinder.post("request", route, asked, (isData(given.body) && split(given.body) || { text: "" }).text, "");
    return { method, given, route, asked, waits };
}

// What the plugins made of a request before it is sent: { stop } or { send, path, cut }.
async function decide({ method, given, route, asked }) {
    const off = crashed("block", route) || crashed("request", route);
    if (off) return { stop: stopped(route), off };
    const now = round(), { ask, askBody } = now;
    // Nothing goes out without what a plugin protects in it. why, for diagnostics: no answer, or a body nobody can read.
    const held = why => { report(`${why}-${kindOf(route)}`); return { stop: stopped(route), note: true }; };
    if (wants("block", route)) {
        const stop = await ask("block", route, asked);
        if (stop && typeof stop.status === "number") return { stop };
        if (!stop && guards("block", route)) return held("unanswered");
    }
    let send = given, path = asked, cut;
    if (method === "GET" && wants("url", route)) {
        const to = await ask("url", route, asked);
        if (typeof to === "string" && mayAsk("GET", to)) {
            send = Object.assign({}, given, address(to));
            path = to;
            const from = +param(asked, "limit"), now = +param(to, "limit");
            if (from > 0 && now > from) cut = { limit: from, last: param(asked, "after") !== undefined };
        }
    }
    if (wants("request", route)) {
        const { body } = send, seen = isData(body) ? split(body) || splitList(body, "events") : undefined;
        // The plugins can't see what is in it, so none can protect it.
        if (body !== undefined && body !== null && !seen && guards("request", route)) return held("unread");
        const out = await askBody("request", body, text => [route, path, text, path === asked ? "" : asked], seen);
        if (out.cancel) return { stop: out.cancel };
        if (out.none && guards("request", route)) return held("unanswered");
        if (out.body) send = Object.assign({}, send, { body: out.body });
    }
    return { send, path, cut };
}

async function through(held, original, options, callback, rest) {
    const { route, asked } = held;
    let todo;
    try { todo = await decide(held); } catch (e) {
        report("http");
        todo = guards("block", route) || guards("request", route) ? { stop: stopped(route), note: true } : { send: held.given, path: asked };
    }
    if (todo.stop) {
        // Nobody has to know about a request that Discord makes by itself, such as the one for typing.
        if (!arrives(route)) { if (todo.off) offer(any, todo.off); else if (todo.note) note(any); }
        // Held: what the user did doesn't happen. Blocked: a plugin wants that, or nobody notices.
        report(`${(todo.off || todo.note) && !arrives(route) ? "held" : "blocked"}-${kindOf(route)}`);
        return answered(todo.stop, callback);
    }
    const { send, path, cut } = todo;
    const wanted = wants("response", route);
    // Changes an answer before Discord sees it. Discord can take it twice, as a callback and as a promise.
    let once;
    const change = async r => {
        if (!r || typeof r.status !== "number") return r;   // no answer: the network failed
        try {
            once = once || (wanted ? round().askBody("response", r.body, text => [route, path, r.status, text, path === asked ? "" : asked], seenIn(r)) : Promise.resolve({}));
            let body = (await once).body || r.body;
            // A longer page than Discord asked for, as http.url wanted it, is cut back whatever the plugins did.
            if (cut && Array.isArray(body) && body.length > cut.limit) body = cut.last ? body.slice(-cut.limit) : body.slice(0, cut.limit);
            if (body !== r.body) { r.body = body; if (typeof r.text === "string") r.text = JSON.stringify(body); }
        } catch (e) { report("http"); }
        return r;
    };
    if (!wanted && !cut) return original(send, callback, ...rest);
    try {
        return await change(await original(send, callback && (r => { change(r).then(callback); }), ...rest));
    } catch (e) { throw await change(e); }
}
