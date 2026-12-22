// Showing a message on this device only, that isn't there for anyone else. A change to one that is there: message.look.js.
// FluxDispatcher.dispatch hands the event over here. Nothing of it is sent.
//
// To the client:   show({ id, channel_id, content, author })          a message that only you can see
import { allowed, listed } from "../changes.mjs";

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
                return host.send("show", { id, channel_id, ...allowed("inject", t, d), content: text(d.content) });
            },
        },
    };
};
