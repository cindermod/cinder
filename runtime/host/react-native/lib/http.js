// Discord's requests to its API, for http.block, http.url, http.request, http.response and rest.
//
// All of them go through get, post, put, patch and del of HTTPUtils: get({ url, query, body, ... }) gives
// a promise for { status, body, text, ... }, which rejects with the same when Discord refuses. The sign-in is
// added further in, where Cinder never looks. Of a request only its address, query and body are read.
import { isOpen, mayAsk, mayHaveSecrets, routeOf, split } from "../../routes.mjs";

const PATH = "../discord_common/js/packages/http-utils/HTTPUtils.tsx";
const METHODS = { get: "GET", post: "POST", put: "PUT", patch: "PATCH", del: "DELETE" };
export const plain = {};   // "GET" -> Discord's own function, which plugins don't see
const parts = {};          // "block", "url", "request", "response" -> { cinder, wanted: Set }
let hooked = false, report = () => { };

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

// One of the four features.
export const part = name => cinder => {
    const wanted = new Set();
    parts[name] = { cinder, wanted };
    report = cinder.report;
    return {
        module(exports, { path }) {
            const found = find(cinder, exports, path);
            if (found === false) return;
            if (!found) return cinder.missing();
            if (!hooked) {
                hooked = true;
                for (const n of Object.keys(METHODS)) {
                    const hook = wrap(METHODS[n]);
                    cinder.replace(exports.HTTP, n, hook);
                    cinder.replace(exports, n, hook);
                }
            }
            cinder.ready();
        },
        on: {
            wanted(routes) {
                wanted.clear();
                for (const r of routes) wanted.add(r);
            },
        },
    };
};

const wants = (name, route) => !!parts[name] && parts[name].wanted.has(route);
const ask = (name, ...args) => parts[name].cinder.call(name, ...args);
const NEVER = () => new Promise(() => { });   // a request that was stopped: like a network that doesn't answer
// JSON data, and not a form, a file or text.
const isData = v => {
    if (!v || typeof v !== "object") return false;
    const proto = Object.getPrototypeOf(v);
    return Array.isArray(v) || !proto || !Object.getPrototypeOf(proto);
};
// Calls f with a value, or with what a promise gives.
const then = (v, f) => v && typeof v.then === "function" ? v.then(f) : f(v);
// Asks a part about a body: gives { cancel }, { body } or {}, or a promise for it. {} is also what a failure means.
// known: split's answer, if the caller has it already.
function askBody(name, data, args, known) {
    const seen = isData(data) ? known || split(data) : undefined;
    const out = ask(name, ...args(seen ? seen.text : "")) || {};
    const use = o => o && o.cancel ? o : seen && o && isData(o.body) && Array.isArray(o.body) === Array.isArray(data)
        ? { body: Array.isArray(data) ? o.body : Object.assign({}, o.body, seen.kept) } : {};
    return out.pending !== undefined ? parts[name].cinder.later(out.pending).then(use) : use(out);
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
    return function (options, ...rest) {
        let go;
        try { go = plan(method, original, options, rest); } catch (e) { report("http"); }
        return go ? go() : original.call(this, options, ...rest);
    };
}

// What to do instead of the original call, or undefined: nothing. Everything that can go wrong in here
// happens before the request is made, and then it is made as Discord meant it.
function plan(method, original, options, [callback, ...rest]) {
    const given = typeof options === "string" ? { url: options } : options;
    if (!given || typeof given.url !== "string") return undefined;
    const route = `${method} ${routeOf(given.url)}`;
    if (!["block", "url", "request", "response"].some(name => wants(name, route)) || !isOpen(route)) return undefined;

    const query = method === "GET" ? queryText(given.query) : "";
    const asked = query ? given.url + (given.url.includes("?") ? "&" : "?") + query : given.url;
    if (wants("block", route) && ask("block", route, asked) === true) { report("blocked"); return NEVER; }

    let send = given, path = asked, cut;
    if (method === "GET" && wants("url", route)) {
        const to = ask("url", route, asked);
        if (typeof to === "string" && mayAsk("GET", to)) {
            send = Object.assign({}, given, address(to));
            path = to;
            const from = +param(asked, "limit"), now = +param(to, "limit");
            if (from > 0 && now > from) cut = { limit: from, last: param(asked, "after") !== undefined };
        }
    }
    const changed = path === asked ? "" : asked;
    const sent = options => answered(route, path, changed, cut, options, callback, rest, original);
    if (!wants("request", route)) return () => sent(send);
    const out = askBody("request", send.body, text => [route, path, text, changed]);
    return () => then(out, o => o.cancel ? (report("blocked"), NEVER()) : sent(o.body ? Object.assign({}, send, { body: o.body }) : send));
}

// Makes the request, and changes its answer before Discord sees it.
function answered(route, path, asked, cut, options, callback, rest, original) {
    const wanted = wants("response", route);
    if (!wanted && !cut) return original(options, callback, ...rest);
    let result;   // Discord can ask for the answer twice, as a callback and as a promise
    const use = (r, o) => {
        let body = o.body || r.body;
        // A longer page than Discord asked for, as http.url wanted it, is cut back whatever the plugins did.
        if (cut && Array.isArray(body) && body.length > cut.limit) body = cut.last ? body.slice(-cut.limit) : body.slice(0, cut.limit);
        if (body !== r.body) { r.body = body; if (typeof r.text === "string") r.text = JSON.stringify(body); }
        return r;
    };
    const change = r => {
        if (!r || typeof r.status !== "number") return r;   // no answer: the network failed
        try {
            if (!result) {
                const data = wanted && isData(r.body) ? r.body : undefined;
                const known = data && typeof r.text === "string" && !mayHaveSecrets(r.text) ? { text: r.text, kept: {} } : undefined;
                result = wanted ? askBody("response", data, text => [route, path, r.status, text, asked], known) : {};
            }
            return then(result, o => use(r, o));
        } catch (e) { report("http"); return r; }
    };
    return original(options, callback && (r => { then(change(r), callback); }), ...rest)
        .then(change, e => then(change(e), x => { throw x; }));
}
