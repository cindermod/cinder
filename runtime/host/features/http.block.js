// block(route, path) -> null, or { status, body }: the request must not be sent, and Discord's code gets this
// as the answer (stopped in routes.mjs). That is final. See lib/http.js.
import { stopped } from "../routes.mjs";
import { http } from "./lib/http.js";

export default http("block:", "httpBlock", host => ({
    block: (route, path) => host.cinder("http", `block:${route}`, path, 0, "") === "BLOCK" ? stopped(route) : null,
}));
