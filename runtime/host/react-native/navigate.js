// Channels and messages through Discord's router, as its own links do; profiles as their sheet.
import { can, go } from "./lib/go.js";
import { openPage } from "./lib/page.js";

const ROUTER = "modules/routing/router_utils.tsx";
const SELECTED = "stores/SelectedChannelStore.tsx";

export default cinder => {
    let wanted = false, store, last;
    let asked;   // the number of the last request
    // Which channel is open, now and after each change. null: none, or Discord hasn't loaded that part yet.
    function tell() {
        const id = store && store.getChannelId(), now = typeof id === "string" ? id : null;
        if (now === last) return;
        last = now;
        cinder.post("selected", now);
    }
    function watch() {
        if (!wanted) return;
        if (!store && (store = cinder.value(cinder.find(SELECTED), "default"))) store.addChangeListener(tell);
        tell();
    }
    return {
        several: true,
        module(exports, { path }) {
            if (path === ROUTER && typeof cinder.value(exports, "transitionTo") === "function") cinder.ready();
            if (path === SELECTED) watch();
        },
        on: {
            go(path, n) {
                asked = n;
                if (!go(cinder, path)) cinder.post("failed", n, !can(cinder, path));
            },
            // Not when another request has come since: that one is on screen.
            page(path, n) { if (n === asked) openPage(cinder, `https://discord.com${path}`); },
            watch() { wanted = true; last = undefined; watch(); },
        },
    };
};
