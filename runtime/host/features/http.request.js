// request(route, path, body, asked) -> {} | { body } | { cancel: { status, body } } | { pending: n }
// cancel is as in http.block.js. pending is as in message.send.js: the answer that comes later may take 5 seconds.
// asked: Discord's own path when http.url changed it. A request without a body can only be watched. See lib/http.js.
import { stopped } from "../routes.mjs";
import { guardBodies, UPLOAD } from "./lib/checks.js";
import { failed, http, read, seen } from "./lib/http.js";
import { kept, upload } from "./lib/names.js";

// message.send has these already, before Discord makes a request of them. Twice would change a message twice.
const MESSAGES = new Set(["POST /channels/:id/messages", "PATCH /channels/:id/messages/:id"]);

export default http("req:", "httpRequest", host => ({
    request(route, path, body, asked) {
        let files;
        if (route === UPLOAD && body) {
            // "Change my messages" is off: the message keeps its names, so the upload does too.
            const all = JSON.parse(body);
            if (globalThis.__native.settingGet("Cinder", "changeMessages") === "false") { kept(path, all); return {}; }
            files = upload(path, all);
            if (!files.body) return { saw: files.saw };   // the plugins named them in the message
            body = JSON.stringify(files.body);
        }
        const answer = text => {
            const out = read(text);
            if (out.cancel) return { cancel: stopped(route), ...failed() };
            return out.pending !== undefined ? out : seen(files ? { body: files.named(out.body) } : out);
        };
        guardBodies(host);
        const out = answer(host.cinder("http", `req:${route}`, path, 0, body, asked));
        if (out.pending !== undefined) host.later(out.pending, answer);
        return out;
    },
}), route => MESSAGES.has(route));
