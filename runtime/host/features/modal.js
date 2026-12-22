// modalOpen(key), modalClose(key). What is in the window comes as the slot "modal:<key>": the
// description that cinder/ui.js makes (describe). Taps and typing go back with the ids in it.
import { readable } from "./lib/text.js";

export default host => {
    const trees = new Map();   // key -> tree, as JSON text
    const open = new Set();
    const closed = key => { if (open.delete(key)) host.cinder("modalClosed", key); };
    const tree = key => readable(JSON.parse(trees.get(key) || "null"));
    return {
        slot(name, json) {
            if (!name.startsWith("modal:")) return false;
            const key = name.slice(6);
            if (json) trees.set(key, json); else trees.delete(key);
            if (json && open.has(key)) host.send("tree", key, tree(key));
            return true;
        },
        native: {
            modalOpen(key) {
                key = String(key);
                if (!host.send("open", key, tree(key))) return false;
                open.add(key);
                return true;
            },
            // It is over when the client has closed it: "closed" below, as with a swipe.
            modalClose: key => open.has(String(key)) && host.send("close", String(key)),
        },
        from: {
            closed,
            tapped(id) { host.cinder("uiClick", String(id), "0"); },
            held(id) { host.cinder("uiClick", String(id), "2"); },
            typed(id, text) { host.cinder("uiInput", id, text); },
        },
        disconnected() { for (const key of [...open]) closed(key); },
    };
};
