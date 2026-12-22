// Discord's stores have whole servers from its own cache. gateway.events reads them (lib/server.js); this says
// whether they still have what it calls. Without one of the functions there would be servers without
// permissions, so then nothing is said to be there.
import { NEEDED } from "./lib/server.js";

export default cinder => {
    const left = new Map(NEEDED);
    return {
        module(exports, { path }) {
            if (!left.has(path)) return;
            const store = cinder.value(exports, "default");
            // It stays in the list, so the others can't make it complete.
            if (!store || typeof store[left.get(path)] !== "function") return cinder.missing();
            left.delete(path);
            if (!left.size) cinder.ready();
        },
    };
};
