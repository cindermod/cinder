// request(route, path, body, asked) -> {} | { body } | { cancel: { status, body } } | { pending: n }
// cancel is as in http.block.js. pending is as in message.send.js: the answer that comes later may take 5 seconds.
// asked: Discord's own path when http.url changed it. A request without a body can only be watched. See lib/http.js.
import { stopped } from "../routes.mjs";
import { http, read } from "./lib/http.js";

// message.send has these already, before Discord makes a request of them. Twice would change a message twice.
const MESSAGES = new Set(["POST /channels/:id/messages", "PATCH /channels/:id/messages/:id"]);

export default http("req:", "httpRequest", host => ({
    request(route, path, body, asked, session) {
        const answer = text => { const out = read(text); return out.cancel ? { cancel: stopped(route) } : out; };
        const out = answer(host.cinder("http", `req:${route}`, path, 0, body, asked));
        if (out.pending !== undefined) host.later(out.pending, session, answer);
        return out;
    },
}), route => MESSAGES.has(route));
