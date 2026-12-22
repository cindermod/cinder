// Copies of what Discord gets from its gateway. Plugins see only the fields that gateway.json names; Discord's
// own data isn't touched. Where they come from is in lib/gateway.js.
import list from "../gateway.json";
import { makeFilter } from "../gateway.mjs";
import { head } from "../message.mjs";
import { find, steps } from "./lib/gateway.js";
import { server } from "./lib/server.js";

export default cinder => {
    const pick = makeFilter(list);
    let wanted;   // undefined: the runtime hasn't said yet
    steps.copy = (data, type) => {
        if (type === "READY") ready();
        // READY always goes through the filter: that is where it learns which session is this device's.
        if (wanted && !wanted.has(type) && type !== "READY") return;
        let d = pick(type, data);
        if (d && list.events[type] === "message" && !cinder.contents()) d = head(d);
        if (d !== undefined) cinder.post("event", type, JSON.stringify({ d }));
    };
    // Discord's stores hold what they had in the cache until Discord has worked through READY.
    let handled = true, listening = false;
    function ready() {
        handled = false;
        const dispatcher = cinder.value(cinder.find("Dispatcher.tsx"), "default");
        const done = () => setTimeout(() => { handled = true; }, 0);
        if (dispatcher && typeof dispatcher.subscribe === "function") {
            if (!listening) {
                dispatcher.subscribe("CONNECTION_OPEN", done);
                dispatcher.subscribe("CHANNEL_SELECT", action => { if (action && typeof action.guildId === "string") cinder.post("opened", action.guildId); });
            }
            listening = true;
        } else setTimeout(done, 5000);
    }
    return {
        module(exports, { path }) {
            const found = find(cinder, exports, path);
            if (found === false) return;
            if (found) cinder.ready(); else cinder.missing();
        },
        on: {
            wanted(types) { wanted = new Set(types); },
            complete(id) {
                let d;
                try { d = handled ? pick("GUILD_CREATE", server(cinder, id)) : undefined; } catch (e) { cinder.report("server"); }
                cinder.post("server", id, d ? JSON.stringify({ d }) : null);
            },
        },
    };
};
