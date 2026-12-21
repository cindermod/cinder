// Requests a plugin makes to Discord's API. Discord's own function sends them and adds the sign-in, which
// Cinder never sees. The runtime's half decides what may be asked, and waits when Discord says so.
//
// To the client:   request(id, method, path, body)      path with its query; body is JSON text or "". The client
//                                                        checks mayAsk (routes.mjs) again, and never repeats a request.
// From the client: done(id, status, body, retryAfter)   status 0: no answer. body: the JSON text of the answer without
//                                                        sign-in data, never a header. retryAfter: seconds, after a 429.
import { cleanRoute, MAKE, mayAsk } from "../routes.mjs";

const LONGEST = 60;   // seconds a request waits for a rate limit; after that the plugin gets the 429

export default host => {
    const jobs = new Map();    // id -> { method, path, body, limit, again }
    const until = new Map();   // "GET /channels/1/messages", or "" for everything -> when Discord takes the next one
    const told = new Set();
    const now = () => globalThis.__native.now();
    const finish = (id, ...answer) => { if (jobs.delete(id)) host.cinder("restDone", id, ...answer); };

    // A rule of its own (MAKE in routes.mjs) lets a plugin delete only the user's own messages.
    function mine(method, path) {
        if (!MAKE[cleanRoute(method, path)]?.own) return true;
        const [, , channel, , message] = path.split("?")[0].split("/");
        const { MessageStore, UserStore } = globalThis.__phone.load("cinder/stores");
        const author = MessageStore.getMessage(channel, message)?.author?.id;
        return !!author && author === UserStore.getCurrentUser()?.id;
    }
    function start(id) {
        const job = jobs.get(id);
        if (!job) return;
        const wait = Math.max(until.get(job.limit) ?? 0, until.get("") ?? 0) - now();
        if (wait > LONGEST * 1000) finish(id, 429, JSON.stringify({ message: "rate limited", retry_after: wait / 1000 }), "HTTP 429");
        else if (wait > 0) globalThis.__cinder.timers.setTimeout(start, wait, id);
        else if (!host.send("request", id, job.method, job.path, job.body)) finish(id, 0, "", "Discord isn't there");
    }
    return {
        native: {
            // type is only there for files, which would have to be bytes and not text.
            rest(id, method, path, body = "", type = "") {
                const why = typeof body !== "string" || type ? "files can't be sent on phones yet"
                    : !mayAsk(method, path, body) || !mine(method, path) ? "plugins can't ask for this on phones" : "";
                if (why) {
                    const who = globalThis.__cinder.currentOwner?.() ?? "Cinder";
                    if (!told.has(who + why)) { told.add(who + why); host.log("info", `${who}: ${why}`); }
                    host.cinder("restDone", id, 0, "", why);
                    return true;
                }
                if (host.state() !== "yes") return host.send("request");   // says why, once
                jobs.set(id, { method, path, body, limit: `${method} ${path.split("?")[0]}`, again: false });
                start(id);
                return true;
            },
        },
        from: {
            done(id, status, body, retryAfter) {
                const job = jobs.get(id);
                if (!job) return;
                if (status === 429) {
                    let everything = false;
                    try { everything = JSON.parse(body).global === true; } catch { }
                    const seconds = retryAfter > 0 ? retryAfter : 5;
                    until.set(everything ? "" : job.limit, now() + seconds * 1000);
                    // Only what reads is asked again, and once. What changes something never is.
                    if (job.method === "GET" && !job.again) { job.again = true; return start(id); }
                }
                finish(id, status, body, status >= 200 && status < 300 ? "" : status ? `HTTP ${status}` : "no answer");
            },
        },
        // That client can't answer any more.
        disconnected() {
            for (const id of [...jobs.keys()]) finish(id, 0, "", "Discord restarted");
        },
    };
};
