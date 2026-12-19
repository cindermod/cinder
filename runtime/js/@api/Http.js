// Cinder extension (Vencord patches the REST client instead): see and change Discord API bodies.
// kind is "request" or "response"; route is "METHOD /path" with ids written as :id, e.g.
// "POST /channels/:id/messages". The handler gets the body (parsed JSON when it is JSON) and
// { method, path, route, status }; return a new body to replace it, or nothing to leave it.
// kind "query": the handler gets a GET's query ({ key: "value" }) and { method, path, route } before
// it is sent and returns values to change, as definePlugin's `httpQuery` (keys the request has).
// kind "block": the handler gets only { method, path, route } and returns true to stop the
// request before it is sent. A blocked request never completes (as if the network hung), so
// block only requests nothing waits on: typing indicators, telemetry, read receipts.
// Plugins can also use the `httpRequest` / `httpResponse` / `httpBlock` fields of definePlugin, and
// `httpQuery: { "GET /route"(query, info) {} }` to change values of a GET's query before it is sent
// (only keys it already has: return { key: "value" }).
const C = globalThis.__cinder;

export function addHttpInterceptor(kind, route, fn) {
    const prefix = { request: "req:", response: "res:", block: "block:", query: "query:" }[kind];
    if (!prefix) throw new Error(`addHttpInterceptor: unknown kind ${JSON.stringify(kind)} (request, response, block or query)`);
    const key = prefix + route;
    if (!C.httpInterceptors.has(key)) C.httpInterceptors.set(key, new Set());
    C.httpInterceptors.get(key).add(fn);
    globalThis.__native.gatewayWant(key);
    return () => C.httpInterceptors.get(key)?.delete(fn);
}
