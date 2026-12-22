// Requests plugins make to Discord's API, through Discord's own functions (lib/http.js). See features/rest.js.
import { heads, MESSAGES } from "../message.mjs";
import { hide, mayAsk } from "../routes.mjs";
import { address, find, plain } from "./lib/http.js";

export default cinder => ({
    module(exports, { path }) {
        const found = find(cinder, exports, path);
        if (found) cinder.ready(); else if (found === undefined) cinder.missing();
    },
    on: {
        request(id, method, path, body) {
            // Only these four things leave here: the status, the answer's data and how long to wait. An error
            // of Discord's can hold the request with its headers, so nothing else of it is ever read.
            const done = r => {
                const status = r && typeof r.status === "number" ? r.status : 0;
                const all = status ? r.body : undefined, data = MESSAGES.test(path) && !cinder.contents() ? heads(all) : all;
                const text = data && typeof data === "object" ? hide(data) : typeof data === "string" ? data : "";
                cinder.post("done", id, status, text, status === 429 && (+r.retryAfter || +(data && data.retry_after)) || 0);
            };
            if (!mayAsk(method, path, body)) return done();
            Promise.resolve().then(() => plain[method](Object.assign(address(path), body ? { body: JSON.parse(body) } : {},
                { rejectWithError: false, failImmediatelyWhenRateLimited: true }))).then(done, done).catch(() => done());
        },
    },
});
