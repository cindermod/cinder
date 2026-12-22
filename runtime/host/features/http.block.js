// block(route, path) -> {}, or { status, body }: the request must not be sent, and Discord's code gets this
// as the answer (stopped in routes.mjs). That is final. See lib/http.js.
import { stopped } from "../routes.mjs";
import { http, seen } from "./lib/http.js";

export default http("block:", "httpBlock", host => ({
    // saw: the protecting plugins that let it through (cinder.js). Without its name there, one that is on wasn't asked.
    block: (route, path) => host.cinder("http", `block:${route}`, path, 0, "") === "BLOCK" ? stopped(route) : seen({}),
}));
