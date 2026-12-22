// The part of a phone host that is the same for every client and system. It runs in the runtime's own
// JavaScript engine, before cinder.js, and builds globalThis.__native from the files in features/.
// docs/host-contract.md says how to add one.
//
//   plugins <-> cinder.js <-> __native <-> features/<id>.js <-> link <-> the system, or a client of Discord's
//
// createHost(link, features, contract): link is what the native side provides.
//   info       { platform, arch }
//   native     functions that go into __native as they are (the feature "core")
//   system     ids of the features the native side implements itself, whatever client runs
//   send(session, feature, name, args)   to the system (session 0) or to a client. args is JSON text.
//              Returns JSON text, or nothing. Only the system may answer with a value.
//   log(level, text, who)   who: the plugin or the feature it is about. Only that may reach a system's log.
//   report(word)
//   trial      only in a test build: { "gateway.inject": ["PreviewMessage"] }, what is tried and with which plugins
//
// The native side calls the returned object (globalThis.__host):
//   connect(client, ids, session)        a client of Discord's started ("react-native", "phoenix") that has
//                                        these features. session: any number above 0 not used before.
//                                        One of the same name that was running is over.
//   disconnect(session)
//   state(session, feature, state)       "starting", "yes" or "missing"
//   from(session, feature, name, args)   a client or the system calls the runtime. JSON text both ways.
//   info()                               for __native.hostInfo
//   contents(on)                         phone.mjs: whether a plugin that is on reads messages
import { quietly, said } from "./said.mjs";

export function createHost(link, features, contract) {
    const STATES = new Set(["starting", "yes", "missing"]);
    // What a function answers when it can't work. The others answer false.
    const NOTHING = { draftText: "", themeTokens: "", iconMarker: "", imageMarker: "", nativeHelpers: "[]", channelListRows: 0,
        themePluginColors: -1, updateInfo: undefined, decodeImage: null, settingGet: undefined };
    // The shims have their own way without these, and look whether they are there.
    const ABSENT = new Set(["notifLogAdd", "notifLogGet", "dataKeepBad"]);
    // One function for several features. Each that has it is asked, until one says that the call was for it.
    const SHARED = new Set(["gatewayWant", "gatewayUnwant"]);

    // A plugin's own hook ("hook.linkTrust") is a feature like any other, without functions.
    const all = [...contract.features, ...Object.keys(contract.hooks).map(id => ({ id: `hook.${id}`, functions: [] }))];
    const known = new Set(all.map(f => f.id));
    const system = new Set(link.system);
    const sessions = new Map();   // session -> { client, states: Map(feature -> state) }
    let asking = 0;               // see host.asking
    let active = 0;               // the client that started last is the one on screen
    const cinder = (entry, ...args) => globalThis.__cinder?.[entry]?.(...args);
    // Whether a plugin that is on reads messages (definePlugin({ readsMessages })). A client asks for it when it
    // starts, from(session, ":host", "contents", "[]"), and gets ":host" contents(on) at each change. Until it knows,
    // and while it is false, nothing of what is in a message may leave Discord: only its head (message.mjs).
    let contents = false;

    // ---- states -------------------------------------------------------------------------------
    function stateOf(id) {
        if (id === "core" || system.has(id) || modules.get(id)?.alone) return "yes";
        if (modules.get(id)?.onlySystem) return "no";   // no client will ever bring it
        if (modules.get(id)?.as) return stateOf(modules.get(id).as);   // there whenever that one is
        const client = sessions.get(active);
        // Before a client has started, nobody knows. A client says what it has when it connects.
        return client ? client.states.get(id) ?? "no" : modules.has(id) ? "starting" : "no";
    }
    const modules = new Map();     // id -> what features/<id>.js made
    const connected = new Set();   // features whose connected() ran last
    let announced = "";
    // Runs after every change. A feature that begins to work gets connected() once, one that stops
    // disconnected() once, whatever the reason: the client went away, reloaded or was replaced.
    function changed(restarted) {
        for (const [id, m] of modules) {
            const on = stateOf(id) === "yes";
            if (connected.has(id) && (!on || (restarted && !system.has(id)))) { connected.delete(id); run(id, "disconnected", m.disconnected); }
            if (on && !connected.has(id)) { connected.add(id); run(id, "connected", m.connected); }
        }
        const now = info();
        if (now !== announced) { announced = now; run("host", "hostChanged", () => cinder("hostChanged")); }
    }
    function run(id, what, fn) {
        try { return fn?.(); } catch (e) { link.log("error", `[host] ${id} ${what}: ${said(e)}`, id); }
    }
    function info() {
        const states = {};
        for (const { id } of all) states[id] = stateOf(id);
        return JSON.stringify({ contract: 1, ...link.info, client: sessions.get(active)?.client ?? null, features: states });
    }

    function over(session) {
        sessions.delete(session);
        for (const [n, w] of waiting) if (w.session === session) waiting.delete(n);
    }

    // ---- features -----------------------------------------------------------------------------
    const told = new Set();
    function unavailable(id) {
        const who = globalThis.__cinder?.currentOwner?.() ?? "Cinder";
        if (told.has(who + id)) return;
        told.add(who + id);
        link.log("info", `[host] ${who} used ${id}: ${stateOf(id)} here`, who);
    }
    for (const [id, make] of Object.entries(features)) {
        if (!known.has(id)) throw new Error(`host: ${id} is not in contract.json`);
        modules.set(id, make({
            // Tells the system or the client to do something. False when nobody can. The system may
            // answer with a value; a client works on another thread, so from there it is only true.
            send(name, ...args) {
                if (stateOf(id) !== "yes") { unavailable(id); return false; }
                const out = link.send(system.has(id) ? 0 : active, id, name, JSON.stringify(args));
                return system.has(id) && typeof out === "string" ? JSON.parse(out) : out !== false;
            },
            // The same, but always to the client: for a feature the system has too, where the client does a
            // part better. False when this client can't.
            sendClient(name, ...args) {
                if (sessions.get(active)?.states.get(id) !== "yes") return false;
                return link.send(active, id, name, JSON.stringify(args)) !== false;
            },
            // Which client is asking, while one of the from functions runs. 0: the system.
            get asking() { return asking; },
            // Inside a from function, when the runtime answered {"pending": n}: once httpDone(n, text) comes,
            // the client that asked gets answer(n, convert(text)). Once. Not when that client is over or has
            // stopped waiting.
            later(n, convert) { waiting.set(n, { id, session: asking, convert }); },
            // Gives an element tree to the feature that has its place.
            slot(name, tree) {
                for (const m of modules.values()) if (m.slot?.(name, tree)) return true;
                return false;
            },
            // Every feature that shows something of plugins asks them again (features/redraw.js).
            again() { for (const [id, m] of modules) if (m.again && stateOf(id) === "yes") run(id, "again", m.again); },
            cinder,
            get contents() { return contents; },
            // A fixed word for diagnostics. Never anything from Discord.
            report: word => link.report?.(word),
            state: () => stateOf(id),
            // In a test build that tries this feature: whether the plugin whose code runs is the one it is for.
            mayUse: () => !link.trial?.[id] || link.trial[id].includes(globalThis.__cinder?.currentOwner?.()),
            log: (level, text) => link.log(level, `[host] ${id}: ${text}`, id),
            // What a line may say about an error: its kind, never its text. That can be somebody's message.
            why: e => said(e).split("\n")[0],
        }));
    }
    const waiting = new Map();   // see later()
    function answer(n, text) {
        const w = waiting.get(n);
        if (!waiting.delete(n) || !sessions.has(w.session)) return false;
        link.send(w.session, w.id, "answer", JSON.stringify([n, w.convert(text)]));
        return true;
    }
    for (const [id, m] of modules) if (m.from?.gaveUp) throw new Error(`host: ${id} can't have from.gaveUp`);
    function from(session, id, name, args) {
        if (session !== 0 && !sessions.has(session)) return;   // a client that is over
        if (id === ":host" && name === "contents") return JSON.stringify(contents);
        // The client's time ran out, and it has gone on without the answer.
        if (name === "gaveUp") { waiting.delete(JSON.parse(args)[0]); return; }
        // The same without waiting: the answer goes back as :asked(n, answer), null when it failed.
        if (name === ":ask") {
            const [n, what, list] = JSON.parse(args);
            let out;
            try { out = from(session, id, what, JSON.stringify(list)); } finally { link.send(session, id, ":asked", `[${n},${out ?? "null"}]`); }
            return;
        }
        const fn = modules.get(id)?.from?.[name];
        if (!fn) { link.log("error", `[host] ${id} has no ${name}`, id); return; }
        const before = asking;
        asking = session;
        try {
            const out = fn(...JSON.parse(args));
            return out === undefined ? undefined : JSON.stringify(out);
        } finally { asking = before; }
    }
    const native = {};
    // phone: functions that only hosts of phones have. The desktop core does the same in another way.
    for (const f of contract.features) for (const name of [...f.functions, ...f.phone ?? []]) {
        const nobody = () => { unavailable(f.id); return name in NOTHING ? NOTHING[name] : false; };
        if (SHARED.has(name)) {
            const fns = [...modules.values()].map(m => m.native?.[name]).filter(Boolean);
            native[name] = (...args) => fns.some(fn => fn(...args)) || nobody();
            continue;
        }
        const fn = f.id === "core" ? link.native[name] : modules.get(f.id)?.native?.[name];
        if (fn) native[name] = fn;
        else if (!ABSENT.has(name)) native[name] = nobody;
    }
    // What a plugin's own native code offers it on desktop, for the ones that a feature does here: helpers in
    // features/, by plugin (speech.js).
    // Also while Discord hasn't loaded that part yet: a plugin asks for them once, when its file runs.
    const helpersOf = plugin => Object.assign({}, ...[...modules].filter(([id, m]) => m.helpers?.[plugin] && ["yes", "starting"].includes(stateOf(id))).map(([, m]) => m.helpers[plugin]));
    native.nativeHelpers = plugin => JSON.stringify(Object.keys(helpersOf(plugin)));
    native.nativeCall = (plugin, name, args) => {
        const fns = helpersOf(plugin);
        return Object.hasOwn(fns, name) ? JSON.stringify(fns[name](...JSON.parse(args))) : undefined;
    };
    native.hostInfo = info;
    native.httpDone = answer;
    globalThis.__native = native;

    return globalThis.__host = quietly({
        connect(client, ids, session) {
            for (const [s, c] of sessions) if (c.client === client) over(s);
            active = session;
            sessions.set(session, { client, states: new Map(ids.map(id => [id, "starting"])) });
            changed(true);
        },
        disconnect(session) {
            if (!sessions.has(session)) return;
            over(session);
            const was = active;
            active = [...sessions.keys()].pop() ?? 0;
            changed(was !== active);
        },
        state(session, id, state) {
            const c = sessions.get(session);
            if (!c || !STATES.has(state) || !c.states.has(id) || c.states.get(id) === state) return;
            c.states.set(id, state);
            changed(false);
        },
        from,
        info,
        contents(on) {
            if (on === contents) return;
            contents = on;
            for (const s of sessions.keys()) link.send(s, ":host", "contents", `[${on}]`);
        },
        // What the features have to say on the page of a plugin right now.
        notes: name => [...modules].flatMap(([id, m]) => run(id, "notes", () => m.notes?.(name)) ?? []),
        // The features that do here what this plugin's C++ does on desktop. For the build (needs.mjs).
        insteadOfCpp: plugin => [...modules].filter(([, m]) => m.helpers?.[plugin]).map(([id]) => id),
    });
}
