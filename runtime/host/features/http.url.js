// url(route, path) -> a new path for a GET request, or null: leave it. See lib/http.js.
// When a handler raised "limit", the client cuts the answer back to what Discord asked for.
import { http } from "./lib/http.js";

export default http("url:", "httpUrl", host => ({
    url: (route, path) => host.cinder("http", `url:${route}`, path, 0, "") || null,
}));
