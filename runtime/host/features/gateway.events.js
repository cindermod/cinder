// Copies of what Discord gets from its gateway, for the stores and the flux handlers of plugins.
//
// To the client:   wanted([types])      what to copy, whenever that changes. Until the first one comes, the
//                                       client copies every event gateway.json names, so that READY isn't lost.
//                  complete(id)         answer with server(id, frame)
// From the client: event(type, frame)   frame is the JSON text {"d": ...}, with only the fields gateway.json
//                                       names (gateway.mjs). In the order Discord got them, without waiting.
//                  opened(id)           the user has opened this server
//                  server(id, frame)    all of a server as Discord knows it now, with the same fields as a
//                                       GUILD_CREATE; null when Discord doesn't have it (yet)
//
// Discord's apps keep servers in a cache and tell the gateway so. Then a server comes with only what has
// changed (data_mode: "partial"): often no channels, roles or name. The rest is asked for here, one server at
// a time so that it holds up nothing, the one the user looks at first. Until then the stores don't know it:
// no channel, and no permission in it.
import { wanted } from "./lib/wanted.js";

const NEXT = 30, AGAIN = 500, TRIES = 60;   // ms until the next server, ms until the next try, and how many of those
const EMPTY = 6;                            // so many tries until a server is shown without channels: it may have none
const SELDOM = 10000, SELDOMEST = 300000;   // ms between the tries after that: twice as many each time, up to 5 minutes
const QUIET = 1000;                         // Discord may still be working on a change this recent
const HAS_SERVERS = new Set(["READY", "INITIAL_GUILD", "GUILD_CREATE"]);

export default host => {
    const types = wanted(host, plugin => Object.keys(plugin.flux ?? {}));
    const missing = new Map();   // the servers to ask for, in this order: id -> { tries, changed }
    let timer = 0, pause = SELDOM;
    const timers = () => globalThis.__cinder.timers;
    function next(ms) {
        timers().clearTimeout(timer);
        timer = missing.size ? timers().setTimeout(ask, ms) : 0;
    }
    function ask() {
        const [id] = missing.keys();
        if (id === undefined) return;
        host.send("complete", id);
        next(AGAIN);   // if no answer comes
    }
    function later(id, m) {
        missing.delete(id);
        if (m.shown || ++m.tries < TRIES) missing.set(id, m);
    }
    function look(type, frame) {
        if (HAS_SERVERS.has(type) && frame.includes('"partial"')) {
            const { d } = JSON.parse(frame), before = [...missing], first = type !== "READY";
            const ids = (type === "READY" ? d.guilds ?? [] : [d]).filter(g => g?.data_mode === "partial").map(g => g.id);
            // INITIAL_GUILD, the server on screen, can come before READY and is in there again.
            const again = ids.map(id => [id, { tries: 0, changed: 0 }]);
            missing.clear();
            for (const [id, m] of first ? [...again, ...before] : [...before, ...again]) if (!missing.has(id)) missing.set(id, m);
            pause = SELDOM;
            if (missing.size) next(NEXT);
        } else if (missing.size && /^(GUILD|CHANNEL|THREAD)_/.test(type)) {
            const { d } = JSON.parse(frame), m = missing.get(d?.guild_id ?? d?.id);
            if (m) m.changed = globalThis.__native.now();
        }
    }
    return {
        native: {
            fluxWant: type => types.add(type),
            fluxUnwant: type => types.remove(type),
            // The stores only read here, before Discord has the event. The same comes with event() anyway.
            gatewayWant: (type, watch) => watch === true,
            gatewayUnwant: (type, watch) => watch === true,
        },
        from: {
            event(type, frame) {
                host.cinder("flux", type, frame);
                look(type, frame);
            },
            opened(id) {
                const m = missing.get(id);
                if (!m) return;
                const others = [...missing].filter(([other]) => other !== id);
                missing.clear();
                missing.set(id, m);
                for (const [other, o] of others) missing.set(other, o);
                pause = SELDOM;
                next(NEXT);
            },
            server(id, frame) {
                const m = missing.get(id);
                if (!m) return;
                const empty = !!frame && frame.includes('"channels":[]') && m.tries < EMPTY;
                const none = !!frame && !empty && frame.includes('"channels":[]');
                if (none) {
                    // Nobody says whether Discord just hasn't loaded them, so it is asked again, seldom.
                    if (!m.shown) { m.shown = true; host.cinder("flux", "CINDER_SERVER", frame); }
                    later(id, m);
                    if ([...missing.values()].some(o => !o.shown)) return next(NEXT);
                    next(pause);
                    pause = Math.min(pause * 2, SELDOMEST);
                    return;
                }
                if (!frame || empty || globalThis.__native.now() - m.changed < QUIET) { later(id, m); return next(AGAIN); }
                missing.delete(id);
                host.cinder("flux", "CINDER_SERVER", frame);
                next(NEXT);
            },
        },
        connected: types.connected,
        disconnected() {
            missing.clear();
            types.disconnected();
        },
    };
};
