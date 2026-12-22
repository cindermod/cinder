// Discord's requests to its API, for http.block, http.url, http.request, http.response and rest.
//
// All of them go through get, post, put, patch and del of HTTPUtils: get({ url, query, body, ... }) gives
// a promise for { status, body, text, ... }, which rejects with the same when Discord refuses. The sign-in is
// added further in, where Cinder never looks. Of a request only its address, query and body are read.
import { arrives, isOpen, kindOf, mayAsk, mayHaveSecrets, pathOf, routeOf, split, splitList, stopped } from "../../routes.mjs";
import { anyRenamed, hiddenNames, isStorage, settle, takeFiles, uploaded } from "./filenames.js";
import { question } from "./note.js";

const PATH = "../discord_common/js/packages/http-utils/HTTPUtils.tsx";
const SEND = "POST /channels/:id/messages", EDIT = "PATCH /channels/:id/messages/:id", UPLOAD = "POST /channels/:id/attachments";
const METHODS = { get: "GET", post: "POST", put: "PUT", patch: "PATCH", del: "DELETE" };
export const plain = {};   // "GET" -> Discord's own function, which plugins don't see
const parts = {};          // "block", "url", "request", "response" -> { cinder, wanted: Set, watched: Set, told }
const watched = {};        // the same names -> the function that Discord's code gets, with everything below
let hooked = false, report = () => { };
// What gate.js runs with: it is there whatever features are. protectors(route), whyNot(plugin): see kernel.js.
let any = { protectors: () => [], whyNot: () => undefined, overdue() { } };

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
        const f = watched[METHODS[n]] = wrap(METHODS[n]);
        cinder.replace(exports.HTTP, n, f);
        cinder.replace(exports, n, f);
    }
}
// For gate.js: Discord's functions are watched, also when all four features are left out.
export function always(cinder, exports) {
    any = cinder;
    report = cinder.report;
    hook(cinder, exports);
    return true;
}
// A request that a plugin makes itself (rest). One with files goes the same way as Discord's own: what the user has
// switched on to protect names counts for every file that leaves, whoever sends it. Others stay among themselves.
export function own(method, options) {
    const route = `${method} ${routeOf(pathOf(options.url))}`;
    let files = route === UPLOAD;
    const guarded = any.protectors(UPLOAD).some(g => g.names);
    if (!files && (guarded || anyRenamed())) try { const s = settle(options, { edit: route === EDIT, given: !guarded }); files = s.unknown || s.files > 0; } catch (e) { files = true; }
    return (files && watched[method] || plain[method])(options);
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
function answered({ status, body }, callback) {
    const answer = { ok: status < 300, status, body, text: JSON.stringify(body), headers: {} };
    if (callback) callback(Object.assign({ hasErr: false }, answer));
    if (answer.ok) return Promise.resolve(answer);
    return Promise.reject(Object.assign(new Error("Stopped by a plugin"), answer));
}

// One of the four features.
export const part = name => cinder => {
    const me = parts[name] = { cinder, wanted: new Set(), watched: new Set(), runs: new Set(), told: false, wait: new Set() };
    return {
        module(exports, { path }) {
            const found = find(cinder, exports, path);
            if (found === false) return;
            if (!found) return cinder.missing();
            hook(cinder, exports);
            cinder.ready();
        },
        on: {
            // Where a plugin protects something, the saved settings say (protectors in kernel.js). The third list says
            // that this plugin really runs, and nothing else: one that is on and not in it gives no answer.
            wanted(routes, watched, runs) {
                me.told = true;
                me.wanted = new Set(routes);
                me.watched = new Set(watched || []);
                me.runs = new Set(runs || []);
                for (const f of [...me.wait]) f();
            },
        },
    };
};

// How long a request is held for the plugins, before it is sent and again after its answer. A plugin that says it
// needs longer (pending) has 5 seconds. Discord itself never stands still for this.
const LIMIT = 1000;
const STARTING = 5000;   // the same while the runtime hasn't said anything yet: it may still be starting
const wants = (name, route) => !!parts[name] && (parts[name].wanted.has(route) || guards(name, route));
const watches = (name, route) => !!parts[name] && parts[name].watched.has(route);
// A plugin that is on protects something here, so nothing is sent without its answer. By the saved settings.
const guards = (name, route) => any.protectors(route).some(g => (g.on[`http.${name}`] || []).includes(route));
// Whether the plugin that protects this route runs. It may be starting: switched on just now, or with the app.
function runs(name, route) {
    const me = parts[name];
    if (!me) return Promise.resolve(false);
    if (me.runs.has(route)) return Promise.resolve(true);
    return new Promise(resolve => {
        const end = yes => { me.wait.delete(look); clearTimeout(timer); resolve(yes); };
        const look = () => { if (me.runs.has(route)) end(true); };
        const timer = setTimeout(() => end(false), me.told ? LIMIT : STARTING);
        me.wait.add(look);
    });
}
// For message.send: whether what protects files runs, so a message can stay in the box before anything is uploaded. true or
// false at once, or a promise while it may still be starting.
export const filesRun = () => !!parts.request && (parts.request.runs.has(UPLOAD) || runs("request", UPLOAD));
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
            const saw = out.saw || [];
            if (out.body === undefined) return { saw };
            // An answer that makes no sense is none: nobody knows what a plugin protected in it.
            const body = seen && isData(out.body) && Array.isArray(out.body) === Array.isArray(data) ? seen.back ? seen.back(out.body) : out.body : undefined;
            return body ? { saw, body: Array.isArray(data) ? body : Object.assign({}, body, seen.kept) } : { none: true };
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
        const url = typeof options === "string" ? options : options && options.url, path = url === undefined || url === null ? undefined : pathOf(String(url));
        if (itself) try { mine = itself(method, Object.assign({}, typeof options === "string" ? undefined : options, { url: path })); } catch (e) { report("http"); }
        if (mine) return answered(mine, callback);
        // Now, while it is certain whose request this is.
        let message;
        if (path !== undefined && options.body && `${method} ${routeOf(path)}` === UPLOAD) try { message = takeFiles(options.body, path.split("/")[2]); } catch (e) { report("files"); }
        try { held = hold(method, options, path); } catch (e) {
            report("http");
            // Nobody has looked at it. Where a plugin protects something it waits all the same, and through() finds out.
            const route = `${method} ${routeOf(path)}`;
            if (any.protectors(route).length) held = { method, given: typeof options === "string" ? { url: options } : options, route, asked: path, waits: true };
        }
        if (held) held.message = message;
        if (held && held.waits) return through(held, original, options, callback, rest);
        // Nobody holds it. The files in it have to be right all the same.
        const last = method === "GET" ? undefined : lastLook(method, options, path);
        if (last && last.stop && !last.ask) return answered(last.stop, callback);
        if (last && last.ask) return last.ask().then(yes => yes ? original.call(this, options, callback, ...rest) : answered(last.stop, callback));
        const result = original.call(this, last ? last.send : options, callback, ...rest);
        if (held && watches("response", held.route)) {
            const tell = r => { if (r && typeof r.status === "number") try { parts.response.cinder.post("response", held.route, held.asked, r.status, textOf(r), ""); } catch (e) { report("http"); } };
            result.then(tell, tell);
        }
        return result;
    };
}
// Right before a request leaves: every file in it has the name under which it was uploaded, whatever way it goes
// (a message, a forum post, a command). undefined: there is nothing to say about it.
let asks = 0;
// hidden: for a request for places, the names that the plugins have replaced in it.
function lastLook(method, options, path, hidden) {
    if (path === undefined || !options || typeof options === "string") return undefined;
    const guard = any.protectors(UPLOAD).find(g => g.names);
    if (!guard && !anyRenamed() || isStorage(String(options.url))) return undefined;
    const route = `${method} ${routeOf(path)}`, { body } = options;
    let out;
    // Switched off since: nothing waits any more, and what is uploaded already keeps its name, whoever sends it.
    if (!guard) {
        if (route === UPLOAD) return undefined;
        try { out = settle(options, { edit: route === EDIT, given: true }); } catch (e) { report("files"); return undefined; }
        if (out.body === body) return undefined;
        report("name-set");
        return { send: Object.assign({}, options, { body: out.body }) };
    }
    // What asks for places was held by hold(), and through() remembers it. Here nothing else in it may be a name.
    try { out = settle(options, { edit: route === EDIT, asks: route === UPLOAD, hidden }); } catch (e) { report("files"); out = { unknown: true }; }
    if (out.unknown) {
        // What Discord reports by itself is no message of the user's, so there is nothing to ask. It stays here, and
        // Discord hears that it arrived.
        if (arrives(route)) { report(`blocked-${kindOf(route)}`); return { stop: stopped(route) }; }
        report(`held-${kindOf(route)}`);
        if (route === SEND) any.overdue("message.send");
        return { stop: stopped(route), ask: () => question(any, guard, "unknown", `${++asks}`).then(a => { if (a === "anyway") report(`anyway-${kindOf(route)}`); return a === "anyway"; }) };
    }
    if (out.body === body) return undefined;
    report("name-set");
    return { send: Object.assign({}, options, { body: out.body }) };
}
// The JSON text of an answer for the plugins, and what was taken out of it.
const seenIn = r => !isData(r.body) ? undefined : typeof r.text === "string" && !mayHaveSecrets(r.text) ? { text: r.text, kept: {} } : split(r.body);
const textOf = r => (seenIn(r) || { text: "" }).text;

// Whether this request is one for the plugins: { route, asked, waits }. Tells those that only watch.
function hold(method, options, address) {
    const given = typeof options === "string" ? { url: options } : options;
    if (!given || address === undefined) return undefined;
    const route = `${method} ${routeOf(address)}`;
    const names = Object.keys(parts), protectors = any.protectors(route);
    const waits = protectors.length > 0 || names.some(name => wants(name, route));
    if (!waits && !names.some(name => watches(name, route)) || !isOpen(route)) return undefined;
    const query = method === "GET" ? queryText(given.query) : "";
    const asked = query ? address + (address.includes("?") ? "&" : "?") + query : address;
    if (watches("block", route)) parts.block.cinder.post("block", route, asked);
    if (watches("request", route)) parts.request.cinder.post("request", route, asked, (isData(given.body) && split(given.body) || { text: "" }).text, "");
    return { method, given, route, asked, waits };
}

// What the plugins made of a request before it is sent: { stop } or { send, path, cut }.
async function decide({ method, given, route, asked }) {
    // As the user has it now: something may have been switched while this waited.
    const protectors = any.protectors(route);
    for (const guard of protectors) {
        let why = any.whyNot(guard);
        for (const name of ["block", "request"]) if (!why && (guard.on[`http.${name}`] || []).includes(route) && !await runs(name, route)) why = any.whyNot(guard) || "idle";
        // Switched off while it was waited for: then nothing is protected any more.
        if (why && any.protectors(route).some(g => g.name === guard.name)) { report(`${why}-${kindOf(route)}`); return { stop: stopped(route), guard, why }; }
    }
    const now = round(), { ask, askBody } = now;
    // Nothing goes out without what a plugin protects in it. why: "silent" when there was no answer, "unread" when nobody
    // can read the body, "idle" when there was one, but not from that plugin.
    const guard = protectors[0], held = why => { report(`${why}-${kindOf(route)}`); return { stop: stopped(route), guard, why: why === "unread" ? "idle" : why }; };
    const missed = (name, out) => protectors.some(g => (g.on[`http.${name}`] || []).includes(route) && !(out.saw || []).includes(g.name));
    if (wants("block", route)) {
        const stop = await ask("block", route, asked);
        if (stop && typeof stop.status === "number") return { stop };
        if (guards("block", route) && (!stop || missed("block", stop))) return held(stop ? "idle" : "silent");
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
        if (out.cancel) return out.failed && guards("request", route) ? held("failed") : { stop: out.cancel };
        if (guards("request", route) && (out.none || missed("request", out))) return held(out.none ? "silent" : "idle");
        if (out.body) send = Object.assign({}, send, { body: out.body });
    }
    return { send, path, cut };
}

async function through(held, original, options, callback, rest) {
    const { method, route, asked } = held;
    const channel = asked.split("/")[2];
    // Each request that asks for places has a question of its own, unless its files are known to be of the same message.
    // Those of a message that the user has answered about have its pass.
    const { message } = held, place = `${route} ${channel} ${message ? `message ${message.number}` : ++asks}`;
    let todo;
    for (;;) {
        // The user has said that this message goes out as it is, and its files with it.
        if (message && message.allowed) { todo = { send: held.given, path: asked }; break; }
        try { todo = await decide(held); } catch (e) {
            report("http");
            const guard = any.protectors(route)[0];
            todo = guard ? { stop: stopped(route), guard, why: "silent" } : { send: held.given, path: asked };
        }
        // Nobody has to know about a request that Discord makes by itself, such as the one for typing.
        if (!todo.guard || arrives(route)) break;
        report(`held-${kindOf(route)}`);
        const answer = await question(any, todo.guard, todo.why, place);
        if (answer === "no") break;
        if (answer === "anyway" && message) message.allowed = true;
        if (answer === "anyway") { report(`anyway-${kindOf(route)}`); todo = { send: held.given, path: asked }; break; }
    }
    if (todo.stop) {
        // Blocked: a plugin wants that, or nobody notices. What the user did and what is held is counted above.
        if (!todo.guard || arrives(route)) report(`blocked-${kindOf(route)}`);
        return answered(todo.stop, callback);
    }
    const { path, cut } = todo;
    let { send } = todo;
    if (route === UPLOAD) {
        // The names as the plugins made them, or left them. Remembered as soon as Discord says where the files go.
        const { body } = send, given = original;
        original = (options, back, ...more) => {
            const keep = r => { try { uploaded(body, r && r.body, message, held.given.body); } catch (e) { report("files"); } return r; };
            return given(options, back && (r => { keep(r); back(r); }), ...more).then(keep);
        };
    }
    const last = method === "GET" ? undefined : lastLook(method, send, path.split("?")[0], route === UPLOAD ? hiddenNames(held.given.body, send.body) : undefined);
    if (last && last.stop && !(last.ask && await last.ask())) return answered(last.stop, callback);
    if (last && last.send) send = last.send;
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
