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
// After that many tries a server sleeps: it isn't asked for any more until the user opens it.
const EMPTY = 6;                            // so many tries until a server is shown without channels: it may have none
const SELDOM = 10000, SELDOMEST = 300000;   // ms between the tries after that: twice as many each time, up to 5 minutes
const QUIET = 1000;                         // Discord may still be working on a change this recent
const HAS_SERVERS = new Set(["READY", "INITIAL_GUILD", "GUILD_CREATE"]);

export default host => {
    const types = wanted(host, plugin => Object.keys(plugin.flux ?? {}));
    // The servers to ask for, in this order: id -> { tries, changed, asleep, shown }. shown: it is there, without
    // channels, and is asked for seldom.
    const missing = new Map();
    let timer = 0, pause = SELDOM, asked;   // asked: the one an answer is awaited for
    const timers = () => globalThis.__cinder.timers;
    const awake = () => [...missing].filter(([, m]) => !m.asleep);
    function next(ms) {
        timers().clearTimeout(timer);
        timer = awake().length ? timers().setTimeout(ask, ms) : 0;
    }
    function ask() {
        const silent = asked !== undefined && missing.get(asked);
        if (silent) later(asked, silent);   // it didn't answer: the others get their turn
        asked = undefined;
        const [first] = awake();
        if (!first) return;
        asked = first[0];
        host.send("complete", asked);
        if (first[1].shown) rest(); else next(AGAIN);
    }
    // To the end of the queue.
    function later(id, m) {
        missing.delete(id);
        missing.set(id, m);
        if (!m.shown && ++m.tries >= TRIES) m.asleep = true;
    }
    function rest() {
        if (awake().some(([, m]) => !m.shown)) return next(NEXT);
        next(pause);
        pause = Math.min(pause * 2, SELDOMEST);
    }
    function look(type, frame) {
        if (HAS_SERVERS.has(type) && frame.includes('"partial"')) {
            const { d } = JSON.parse(frame), before = [...missing], first = type !== "READY";
            const ids = (type === "READY" ? d.guilds ?? [] : [d]).filter(g => g?.data_mode === "partial").map(g => g.id);
            // INITIAL_GUILD, the server on screen, can come before READY and is in there again.
            // Its place in the queue stays, everything else starts over: the stores have forgotten it.
            const again = ids.map(id => [id, { tries: 0, changed: missing.get(id)?.changed ?? 0 }]);
            for (const [id, m] of again) if (missing.has(id)) before[before.findIndex(b => b[0] === id)] = [id, m];
            missing.clear();
            asked = undefined;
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
                Object.assign(m, { tries: 0, asleep: false });
                const others = [...missing].filter(([other]) => other !== id);
                missing.clear();
                missing.set(id, m);
                for (const [other, o] of others) missing.set(other, o);
                pause = SELDOM;
                asked = undefined;
                next(NEXT);
            },
            server(id, frame) {
                const m = missing.get(id);
                if (!m) return;
                if (asked === id) asked = undefined;
                const empty = !!frame && frame.includes('"channels":[]') && m.tries < EMPTY;
                const none = !!frame && !empty && frame.includes('"channels":[]');
                if (none) {
                    // Nobody says whether Discord just hasn't loaded them, so it is asked again, seldom.
                    if (!m.shown) { m.shown = true; host.cinder("flux", "CINDER_SERVER", frame); }
                    later(id, m);
                    return rest();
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
            asked = undefined;
            types.disconnected();
        },
    };
};
