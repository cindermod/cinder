// The runtime's half of http.block, http.url, http.request and http.response, for both of Discord's clients.
//
// To the client:   wanted([routes], [watched], [guarded])   whenever that changes. "POST /channels/:id/typing". A request
//                  on one of the first list waits for the answers, for LIMIT ms in all before it is sent and
//                  again after its answer. Then it goes on unchanged and is counted ("http-late"). One on the
//                  second list is only told, and waits for nothing. Any other isn't looked at. On one of the
//                  third list a plugin protects something, for example the names of files: without an answer
//                  in time it isn't sent at all, and Discord's code gets what a stopped request gets (routes.mjs).
// From the client: see each file. path is "/channels/1/messages?limit=50", without the address of the API;
//                  body is the JSON text without sign-in data (hide in routes.mjs), "" if it has none.
// The client asks in this order, and only for routes that are open (routes.mjs): block, url, request, response.
import { isOpen } from "../../routes.mjs";
import { wanted } from "./wanted.js";

// What __cinder.http answers: "" (unchanged), "CANCEL", {"pending": n}, or the new body. Anything else is no answer,
// so it throws: the client then holds what a plugin protects.
export function read(text) {
    if (text === "") return {};
    if (typeof text !== "string") throw new Error("no answer");
    if (text === "CANCEL") return { cancel: true };
    const value = JSON.parse(text);
    if (!value || typeof value !== "object") throw new Error("no answer");
    return typeof value?.pending === "number" && Object.keys(value).length === 1 ? { pending: value.pending } : { body: value };
}

// An answer, with the protecting plugins that have seen the request to the end: { ..., saw: [names] }. An answer alone
// doesn't prove that: "unchanged" is also what comes when nobody was asked.
export const seen = answer => { const saw = globalThis.__cinder?.saw?.() ?? []; return saw.length ? { ...answer, saw } : answer; };
// The protecting plugin that failed, when that is why something must not be sent: { failed: name }.
export const failed = () => { const name = globalThis.__cinder?.failed?.(); return name ? { failed: name } : {}; };

// prefix: how __cinder.http and gatewayWant name it. field: where plugins declare it.
export const http = (prefix, field, from, closed = () => false) => host => {
    const told = new Set();
    const open = route => {
        if (isOpen(route)) return !closed(route);
        if (!told.has(route)) { told.add(route); host.log("info", `${route} isn't open to plugins on phones`); }
        return false;
    };
    const routes = wanted(host, plugin => Object.keys(plugin[field] ?? {}).filter(open));
    const counted = what => key => {
        if (!key.startsWith(prefix)) return false;
        const route = key.slice(prefix.length);
        // Added outside of any plugin's code: Cinder's stores, which only read.
        return !open(route) || routes[what](route, !globalThis.__cinder?.currentOwner?.());
    };
    return {
        native: { gatewayWant: counted("add"), gatewayUnwant: counted("remove") },
        from: from(host),
        connected: routes.connected,
        disconnected: routes.disconnected,
    };
};
