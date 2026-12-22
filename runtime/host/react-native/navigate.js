// Channels and messages through Discord's router, as its own links do; profiles as their sheet.
import { go } from "./lib/go.js";

const ROUTER = "modules/routing/router_utils.tsx";
const SELECTED = "stores/SelectedChannelStore.tsx";

export default cinder => {
    let wanted = false, store, last;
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
            go(path) { go(cinder, path); },
            watch() { wanted = true; last = undefined; watch(); },
        },
    };
};
