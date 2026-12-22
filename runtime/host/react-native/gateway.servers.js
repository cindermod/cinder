// Discord's stores have whole servers from its own cache. gateway.events reads them; this says that they are there.
import { NEEDED } from "./lib/server.js";

export default cinder => {
    const missing = new Set(NEEDED);
    return {
        module(exports, { path }) {
            if (missing.delete(path) && !missing.size) cinder.ready();
        },
    };
};
