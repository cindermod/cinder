// Copies of what Discord gets from its gateway, for the stores and the flux handlers of plugins.
//
// To the client:   wanted([types])      what to copy, whenever that changes. Until the first one comes, the
//                                       client copies every event gateway.json names, so that READY isn't lost.
// From the client: event(type, frame)   frame is the JSON text {"d": ...}, with only the fields gateway.json
//                                       names (gateway.mjs). In the order Discord got them, without waiting.
import { wanted } from "./lib/wanted.js";

export default host => {
    const types = wanted(host, plugin => Object.keys(plugin.flux ?? {}));
    return {
        native: {
            fluxWant: type => types.add(type),
            fluxUnwant: type => types.remove(type),
            // The stores only read here, before Discord has the event. The same comes with event() anyway.
            gatewayWant: (type, watch) => watch === true,
            gatewayUnwant: (type, watch) => watch === true,
        },
        from: {
            event(type, frame) { host.cinder("flux", type, frame); },
        },
        connected: types.connected,
        disconnected: types.disconnected,
    };
};
