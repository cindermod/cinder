// What plugins want Discord to decide differently: the field "choices" of definePlugin, for example
// { "gifs.tap": () => "insert" }. contract.json lists every name with the values it can have.
//   To the client:  set({ "gifs.tap": "insert", ... })   all that are chosen now, as plain values. A name that
//                                                        isn't there: Discord decides, as always.
// The functions run here, when a plugin starts or stops or one of its options changes. The client keeps the
// values, so Discord's code reads one where it decides, and never waits.
import { choices } from "../contract.json";
import { choose } from "./lib/choose.js";

export default host => {
    let sent = "{}";
    const told = new Set();
    function tell() {
        const C = globalThis.__cinder;
        const { values, wrong } = choose(C?.plugins ?? [], choices, (p, f) => C.runAs(p.name, f, p));
        for (const { plugin, text } of wrong) if (!told.has(plugin + text)) { told.add(plugin + text); host.log("error", `${plugin}: ${text}`); }
        const now = JSON.stringify(values);
        if (now !== sent && host.send("set", values)) sent = now;
    }
    return { connected: tell, again: tell, disconnected() { sent = "{}"; } };
};
