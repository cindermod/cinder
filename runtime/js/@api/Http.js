// Cinder extension (Vencord patches the REST client instead): see and change Discord API bodies.
// kind is "request" or "response"; route is "METHOD /path" with ids written as :id, e.g.
// "POST /channels/:id/messages". The handler gets the body (parsed JSON when it is JSON) and
// { method, path, route, status, askedPath }; return a new body to replace it, or nothing to leave it.
// kind "watch": the handler only looks at the response, as Discord gets it (after the "response" handlers).
// Discord doesn't wait for it: use it instead of "response" whenever nothing is changed. It runs before anything
// that comes later (a gateway event, a click) reaches a plugin.
// kind "block": the handler gets only { method, path, route } and returns true to stop the
// request before it is sent. A blocked request never completes (as if the network hung), so
// block only requests nothing waits on: typing indicators, telemetry, read receipts.
// kind "url" (not on macOS, GET requests only): the handler gets the request's URL, "/path?k=v"
// relative to the API root (the query as Phoenix built it), and { method, path, route }, before the
// request is sent. It returns a new "/path?query" to send instead (same method, same host), or
// nothing to leave it. Only an API path and URL characters are accepted (build the query with
// URLSearchParams); a refused URL is reported and skips only that handler. The new query replaces
// Phoenix's own query parameters (it is never added to the path). Later "request" and "response"
// handlers are still found by the original route, and see the new URL as their path (Phoenix's
// own as askedPath). A raised limit is cut back natively after the "response" handlers.
// Two refusals are native (core/http.cpp rewrite_url), after all handlers ran, and drop the whole
// result, path too (logged): a GET sent without a query cannot gain one, and where Phoenix's query
// could not be read (the URL shown has none) a result with a query is not sent.
// Plugins can also use the `httpRequest` / `httpResponse` / `httpWatch` / `httpBlock` / `httpUrl` fields of definePlugin.
const C = globalThis.__cinder;

const PREFIX = { response: "res:", block: "block:", url: "url:" };

export function addHttpInterceptor(kind, route, fn) {
    if (kind === "watch") return add(C.httpWatchers, PREFIX.response + route, fn, true);
    const prefix = kind === "request" ? "req:" : Object.hasOwn(PREFIX, kind) ? PREFIX[kind] : null;
    if (!prefix) throw new Error(`addHttpInterceptor: unknown kind ${JSON.stringify(kind)} (request, response, watch, block or url)`);
    return add(C.httpInterceptors, prefix + route, fn, false);
}

function add(map, key, fn, watch) {
    if (!map.has(key)) map.set(key, new Set());
    const set = map.get(key);
    // Counted natively, as gateway interceptors are (@api/Gateway): wanted while one is left.
    // The handler runs under the owner it was added under (js/cinder.js "owners").
    if (!set.has(fn)) { set.add(C.claim(fn)); globalThis.__native.gatewayWant(key, watch); }
    return () => { if (set.delete(fn)) globalThis.__native.gatewayUnwant?.(key, watch); };
}
