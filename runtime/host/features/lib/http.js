// The runtime's half of http.block, http.url, http.request and http.response, for both of Discord's clients.
//
// To the client:   wanted([routes])   "POST /channels/:id/typing": only these are asked about, whenever that changes
// From the client: see each file. path is "/channels/1/messages?limit=50", without the address of the API;
//                  body is the JSON text without sign-in data (hide in routes.mjs), "" if it has none.
// The client asks in this order, and only for routes that are open (routes.mjs): block, url, request, response.
import { isOpen } from "../../routes.mjs";
import { wanted } from "./wanted.js";

// What __cinder.http answers: "" (unchanged), "CANCEL", {"pending": n}, or the new body.
export function read(text) {
    if (!text) return {};
    if (text === "CANCEL") return { cancel: true };
    const value = JSON.parse(text);
    return typeof value?.pending === "number" && Object.keys(value).length === 1 ? { pending: value.pending } : { body: value };
}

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
        return !open(route) || routes[what](route);
    };
    return {
        native: { gatewayWant: counted("add"), gatewayUnwant: counted("remove") },
        from: from(host),
        connected: routes.connected,
        disconnected: routes.disconnected,
    };
};
