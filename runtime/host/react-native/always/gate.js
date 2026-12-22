// The last place before a request leaves. It isn't a feature: nothing switches it off, and it doesn't trust that anything
// else works. What the user has switched on to protect something decides, in the saved settings (guards in build.mjs).
// lib/http.js does the work; here it gets Discord's functions, also when all of its features are left out.
import { always, find } from "../lib/http.js";
import { missing } from "../lib/note.js";

const PATH = "../discord_common/js/packages/http-utils/HTTPUtils.tsx";
export default cinder => ({
    // True once it has what it needs.
    module(exports, { path }) { return path === PATH && find(cinder, exports, path) === true && always(cinder, exports); },
    // Discord has started, and its functions aren't there or aren't as we know them. Then nothing can be held.
    failed() {
        cinder.report("no-gate");
        // Not those that hide what the account shows: that isn't a request.
        const on = cinder.protectors().filter(g => Object.keys(g.on).some(f => f === "message.send" || f.startsWith("http."))).map(g => g.name);
        if (on.length) missing(cinder, on);
    },
});
