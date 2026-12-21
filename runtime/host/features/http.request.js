// request(route, path, body, asked) -> {} | { body } | { cancel: true } | { pending: n }, as in message.send.js.
// asked: Discord's own path when http.url changed it. A request without a body can only be watched. See lib/http.js.
import { http, read } from "./lib/http.js";

// message.send has these already, before Discord makes a request of them. Twice would change a message twice.
const MESSAGES = new Set(["POST /channels/:id/messages", "PATCH /channels/:id/messages/:id"]);

export default http("req:", "httpRequest", host => ({
    request(route, path, body, asked, session) {
        const out = read(host.cinder("http", `req:${route}`, path, 0, body, asked));
        if (out.pending !== undefined) host.later(out.pending, session, read);
        return out;
    },
}), route => MESSAGES.has(route));
