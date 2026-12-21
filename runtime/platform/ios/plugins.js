import "../../plugins/textReplace/index.tsx";
import "../../plugins/sendTimestamps/index.tsx";

const C = globalThis.__cinder;
globalThis.CinderMobile = {
    configure(prefs) {
        const requested = globalThis.__native.configure(prefs);
        C.sync();
        const active = C.plugins.filter(p => p.started).map(p => p.name);
        if (requested.some(name => !active.includes(name))) throw Error("Plugin failed to start");
        return active;
    },
    transform(input, channelId = "") {
        const msg = {content:input};
        for (const p of C.plugins) {
            if (p.started && p.onBeforeMessageSend)
                C.runAs(p.name, p.onBeforeMessageSend, p, channelId, msg, {}, {});
        }
        return msg.content;
    }
};
