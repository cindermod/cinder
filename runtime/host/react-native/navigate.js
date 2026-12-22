// Channels and messages through Discord's router, as its own links do; profiles as their sheet.
import { go } from "./lib/go.js";

const ROUTER = "modules/routing/router_utils.tsx";
const SELECTED = "stores/SelectedChannelStore.tsx";

export default cinder => {
    let wanted = false, watching = false, last;
    // Which channel is open, now and after each change.
    function watch() {
        const store = cinder.value(cinder.find(SELECTED), "default");
        if (!wanted || watching || !store) return;
        watching = true;
        const tell = () => {
            const id = store.getChannelId();
            if (id === last) return;
            last = id;
            cinder.post("selected", typeof id === "string" ? id : null);
        };
        store.addChangeListener(tell);
        tell();
    }
    return {
        several: true,
        module(exports, { path }) {
            if (path === ROUTER && typeof cinder.value(exports, "transitionTo") === "function") cinder.ready();
            if (path === SELECTED) watch();
        },
        on: {
            go(path) {
                if (!go(cinder, path)) cinder.post("failed", path);
            },
            watch() { wanted = true; watch(); },
        },
    };
};
