// Changing a gateway event before Discord handles it: the gateway fields of plugins, and addGatewayInterceptor.
//
// To the client:   wanted([types])       which events to ask about. Discord gets no other one later than usual.
// From the client: change(type, frame)   frame is the JSON text {"d": ...}, with only the fields gateway.json
//                                        names. The answer: {} (nothing changed), { drop: true }, or { changes },
//                                        with the fields of changes.json that are different.
// The client holds the event, and everything after it, until the answer is there. After LIMIT ms (its half)
// Discord gets the original. gateway.events passes on what Discord got, so the stores agree with Discord.
import { differences, listed, mayDrop } from "../changes.mjs";
import { wanted } from "./lib/wanted.js";

export default host => {
    const told = new Set();
    // An event that isn't in changes.json always stays as Discord sent it.
    function open(type) {
        if (listed("rewrite", type)) return true;
        if (!told.has(type)) { told.add(type); host.log("info", `plugins can't change ${type} on phones`); }
        return false;
    }
    const types = wanted(host, plugin => Object.keys(plugin.gateway ?? {}).filter(open));
    // "res:GET /..." and "send:3" aren't events. What only reads was for gateway.events, which is asked first.
    const counted = what => type => !type.includes(":") && (!open(type) || types[what](type));
    return {
        native: { gatewayWant: counted("add"), gatewayUnwant: counted("remove") },
        from: {
            change(type, frame) {
                const out = listed("rewrite", type) ? host.cinder("intercept", type, frame) : "";
                if (!out) return {};
                if (out === "DROP") return mayDrop(type) ? { drop: true } : {};
                const changes = differences("rewrite", type, JSON.parse(frame).d, JSON.parse(out).d ?? {});
                return Object.keys(changes).length ? { changes } : {};
            },
        },
        connected: types.connected,
        disconnected: types.disconnected,
    };
};
