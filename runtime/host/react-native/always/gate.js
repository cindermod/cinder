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
        const on = cinder.protectors().map(g => g.name);
        if (on.length) missing(cinder, on);
    },
});
