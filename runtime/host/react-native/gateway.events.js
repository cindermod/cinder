// Copies of what Discord's gateway sends. The socket decodes a dispatch and gives it to
// receiveDispatch(data, type, ...) of its GatewaySocketDispatcher, which queues it for Discord's stores.
// Plugins get a copy with only the fields that gateway.json names; Discord's own data isn't touched.
import list from "../gateway.json";
import { makeFilter } from "../gateway.mjs";
import { server } from "./lib/server.js";

export default cinder => {
    const pick = makeFilter(list);
    let wanted;   // undefined: the runtime hasn't said yet
    function copy(type, data) {
        // READY always goes through the filter: that is where it learns which session is this device's.
        if (wanted && !wanted.has(type) && type !== "READY") return;
        const d = pick(type, data);
        if (d !== undefined) cinder.post("event", type, JSON.stringify({ d }));
    }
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
            if (path !== "modules/gateway/GatewaySocketDispatcher.tsx") return;
            const dispatcher = cinder.value(cinder.value(exports, "default"), "prototype");
            const receive = cinder.value(dispatcher, "receiveDispatch");
            if (typeof receive !== "function") return cinder.missing();
            cinder.replace(dispatcher, "receiveDispatch", function (data, type) {
                try { if (type === "READY") ready(); copy(type, data); } catch (e) { cinder.report("event"); }
                return receive.apply(this, arguments);
            });
            cinder.ready();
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
