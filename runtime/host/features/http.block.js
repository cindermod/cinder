// block(route, path) -> true: the request must not be sent. That is final. See lib/http.js.
import { http } from "./lib/http.js";

export default http("block:", "httpBlock", host => ({
    block: (route, path) => host.cinder("http", `block:${route}`, path, 0, "") === "BLOCK",
}));
