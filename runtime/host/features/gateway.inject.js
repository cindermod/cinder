// Showing something on this device only: a message that isn't there for anyone else, or a change to one that is.
// FluxDispatcher.dispatch hands the event over here. Nothing of it is sent.
//
// To the client:   show({ id, channel_id, content, author })          a message that only you can see
//                  update({ id, channel_id, changes: { ... } })       fields of changes.json for a message on screen
import { allowed, differences, listed } from "../changes.mjs";

export default host => {
    const told = new Set();
    const text = v => typeof v === "string" ? v : "";
    return {
        native: {
            inject(frame) {
                const { t, d } = JSON.parse(frame);
                if (!listed("inject", t)) {
                    if (!told.has(t)) { told.add(t); host.log("info", `plugins can't make up ${t} on phones`); }
                    return false;
                }
                if (!d?.id || !d.channel_id || !host.mayUse()) return false;
                const { id, channel_id } = d;
                if (t === "MESSAGE_CREATE") return host.send("show", { id, channel_id, ...allowed("inject", t, d), content: text(d.content) });
                // Plugins hand over the whole message. What is as Discord has it stays out of it.
                const changes = differences("inject", t, globalThis.__phone?.load("cinder/stores").MessageStore.getRawMessage(channel_id, id), d);
                return Object.keys(changes).length ? host.send("update", { id, channel_id, changes }) : true;
            },
        },
    };
};
