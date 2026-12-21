// response(route, path, status, body, asked) -> {} | { body } | { pending: n }
// Also for an answer that refuses the request (status 403). See lib/http.js and http.request.js.
import { http, read } from "./lib/http.js";

// Discord has its answer already, so there is nothing to cancel.
const answer = text => { const out = read(text); return out.cancel ? {} : out; };

export default http("res:", "httpResponse", host => ({
    response(route, path, status, body, asked, session) {
        const out = answer(host.cinder("http", `res:${route}`, path, status, body, asked));
        if (out.pending !== undefined) host.later(out.pending, session, answer);
        return out;
    },
}));
