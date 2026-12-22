// A phone for tests, without a phone: the real cinder.js, shims, plugin files, runtime/host/features
// and runtime/host/react-native, as runtime/host/build.mjs ships them. Like on a phone, the runtime
// and Discord run in two JavaScript worlds that only exchange text.
//
//   const phone = await startPhone({
//       plugins: ["textReplace"],               the plugin folders to build and switch on
//       settings: { TextReplace: { ... } },     their saved settings
//       system: { clipboard: { copy(text) {} } }   what the system side does. Can return a value.
//       discord: { "path/to/File.tsx": () => ({ ...exports }) }   Discord's modules, in load order.
//   })                                          (path: its deps: [f, ["path", ...]], and a third entry "lazy" for one
//                                               that loads when it is first required; "npm:react" has no path)
//   phone.trail          the crash notes the runtime writes; phone.notes, the features that said they change Discord
//   bridge: { from() { throw ... } } replaces parts of the native bridge, to break them.
//
//   phone.C              __cinder         phone.shim("@webpack/common")   a shim's exports
//   phone.discord.r(path)   Discord's module, after Cinder has seen it
//   phone.state("toast") what hostInfo says
//   phone.status("TextReplace")   what the settings say: { state, missing, without, started }
//   phone.settle()       runs everything that is waiting between the two worlds
//   phone.about          the plugin or feature each line of phone.log is about, which is all that a phone's
//                        system log gets
//   phone.log            what Cinder logged; phone.reports and phone.outcomes, the fixed words of
//                        Discord's side and of the runtime's
//
// A client that isn't React Native (Phoenix), or none of Discord's code: client: ["toast"] gives a
// client with these features. phone.sent has what it got, phone.client.from(feature, name, ...args) asks
// the runtime, phone.client.state(feature, "yes").
//
// reads: true           a plugin that reads messages is on (docs/host-contract.md, "Message contents")
//        "sending"      and it wants to see what is sent and edited
// built                 what an earlier runtime(plugins) made, for a test that starts many phones
// patch: { cinder: text => text }   a module of the runtime, changed: to look inside
// crashed: ["NoTrack"]   names of plugins that are on, but off after a crash
// known: ["noTrack"]     plugin folders that the app has, so Discord's side knows them, but that the runtime never sees
import vm from "node:vm";
import { start } from "../host/phone.mjs";
import { reactNative, runtime } from "../host/build.mjs";

export async function startPhone({ plugins = [], settings = {}, system = {}, reads, built, patch = {}, discord, client, without, trial, bridge, crashed = [], known = [] } = {}) {
    const { modules, info: whole } = built ?? await runtime([...new Set([...plugins, ...known])]), app = whole.plugins;
    const info = { ...whole, plugins: app.filter(p => plugins.includes(p.folder)) };
    system = { "settings.pages": {}, "settings.component": { set() { } }, ...system };   // every phone has these
    const saved = new Map(Object.entries(settings).flatMap(([p, o]) => Object.entries(o).map(([k, v]) => [`${p}.${k}`, JSON.stringify(v)])));
    const on = new Set(plugins.map(f => info.plugins.find(p => p.folder === f).name));
    const off = new Set(crashed);   // by name: on for the user, but off after a crash
    const trail = new Uint32Array(1024), notes = [];   // docs/crash-notes.md
    const log = [], about = [], outcomes = [], reports = [], failed = [], sent = [];
    const receivers = new Map();   // session -> fn(feature, name, args)
    let queue = [], gen = 1, now = 1000, sessions = 0;
    globalThis.__link = {
            info: { platform: "test", arch: "none" }, trial,
            source: name => patch[name] ? patch[name](modules[name]) : modules[name],
            system: Object.keys(system),
            send(session, feature, name, args) {
                if (session === 0) {
                    const out = system[feature][name](...JSON.parse(args));
                    return out === undefined ? undefined : JSON.stringify(out);
                }
                queue.push(() => receivers.get(session)?.(feature, name, args));
            },
            log: (level, text, who) => { log.push(`${level} ${text}`); about.push(who); },
            report: word => outcomes.push(word),
            trail,
            native: {
                now: () => now, log: (level, text, who) => { log.push(`${level} ${text}`); about.push(who); },
                settingsGen: () => gen, settingGet: (p, k) => saved.get(`${p}.${k}`),
                settingSet: (p, k, v) => { saved.set(`${p}.${k}`, v); gen++; return true; },
                pluginEnabled: name => on.has(name) && !off.has(name), wake() { },
                dataLoad: () => saved.get("data"), dataSave: text => { saved.set("data", text); return true; },
            },
    };
    const phone = start(info);
    // reads: true, a plugin that is on reads messages, so what is in them comes. changed(): a test has put a plugin
    // into C.plugins by hand, where nobody notices.
    const changed = () => { phone.host.contents(phone.C.contentsWanted()); phone.C.contentsChanged(phone.C.contentsWanted()); phone.C.sendingChanged?.(); };
    if (reads) { phone.C.definePlugin({ name: "Reader", description: "", authors: [], required: true, readsMessages: true, ...(reads === "sending" ? { onBeforeMessageSend() { }, onBeforeMessageEdit() { } } : {}) }); phone.C.syncOne("Reader"); }

    const out = {
        changed, C: phone.C, host: phone.host, shim: phone.load, trail, notes, log, about, outcomes, reports, failed, sent, saved, info,
        state: id => JSON.parse(phone.host.info()).features[id],
        setPlugin(name, wanted) { on[wanted ? "add" : "delete"](name); gen++; phone.sync(); },
        status: name => JSON.parse(phone.status())[name],
        async settle() {
            for (let i = 0; i < 20; i++) {
                const work = queue;
                queue = [];
                for (const f of work) f();
                await new Promise(r => setImmediate(r));
                if (!queue.length) return;
            }
        },
        tick(ms) { now += ms; phone.C.tick(); },
        startClient: ids => {
            const session = ++sessions;
            phone.host.connect("test", ids, session);
            receivers.set(session, (feature, name, args) => feature !== ":host" && sent.push([feature, name, ...JSON.parse(args)]));
            return {
                session,
                state: (id, state) => phone.host.state(session, id, state),
                from(id, name, ...args) {
                    const r = phone.host.from(session, id, name, JSON.stringify(args));
                    return r === undefined ? undefined : JSON.parse(r);
                },
            };
        },
        startDiscord,
    };

    // Discord's engine: a world of its own, with a small copy of Metro, its module system.
    const script = discord && new vm.Script(await reactNative(app), { filename: "cinder-react-native.js" });
    function startDiscord(files) {
        const timers = new Map();   // only those still to come
        let last = 0;
        const clear = n => { timers.delete(n); }, later = again => (f, ms) => { timers.set(++last, { f, ms, again }); return last; };
        // The global object itself. Around an ordinary one, Node 26 writes what was assigned over what the setter of
        // __d has put there.
        const ctx = Object.assign(vm.createContext(vm.constants.DONT_CONTEXTIFY), { setTimeout: later(false), clearTimeout: clear, setInterval: later(true), clearInterval: clear });
        let session;
        ctx.__cinderHost = {
            without,
            connect(ids) { phone.host.connect("react-native", JSON.parse(ids), session = ++sessions); return session; },
            state: (...a) => phone.host.state(...a),
            from: (...a) => phone.host.from(...a),
            // Nobody waits for it, so an error in the runtime ends in its log, as on a phone.
            post: (...a) => { queue.push(() => { try { phone.host.from(...a); } catch (e) { log.push(`error ${a[1]} ${a[2]}: ${e.message}`); } }); },
            receive: fn => receivers.set(session, fn),
            report: word => reports.push(word),
            note: id => notes.push(id),
            isOn: name => name === "Cinder" ? saved.get("Cinder.changeMessages") !== "false" : on.has(name),
            isOff: name => off.has(name),
            decide(name, again) { off.delete(name); out.setPlugin(name, again); },
            failed: (part, text) => { failed.push(part); log.push(`error [${part}]${text}`); about.push(part); },
            ...bridge,
        };
        script.runInContext(ctx);
        ctx.files = Object.entries({ "utils/ImportTracker.tsx": () => { const s = new Set(); return { clear() { }, size: () => s.size, fileFinishedImporting: p => { s.add(p); } }; }, ...files })
            .map(([path, f]) => [path, ...(Array.isArray(f) ? f : [f, []])]);
        vm.runInContext(`
            const modules = new Map();
            globalThis.__d = function (factory, id, deps) { modules.set(id, { factory, deps }); };
            globalThis.__r = function (id) {
                const m = modules.get(id);
                if (!m) throw Error("no module " + id);
                if (!m.module) {
                    m.module = { exports: {} };
                    m.factory(globalThis, __r, x => __r(x).default, __r, m.module, m.module.exports, m.deps);
                }
                return m.module.exports;
            };
            for (const [path, make, deps] of files) __d((g, require, a, b, module, exports, d) => {
                const made = make(require);
                if (path !== "utils/ImportTracker.tsx" && !path.startsWith("npm:")) require("utils/ImportTracker.tsx").fileFinishedImporting(path);
                if (path.startsWith("npm:")) module.exports = made;
                else if (made && typeof made === "object") Object.defineProperties(exports, Object.getOwnPropertyDescriptors(made)); else module.exports = made;
            }, path, deps);
            for (const [path, , , lazy] of files) if (!lazy) __r(path);
        `, ctx);
        // fire(ms): the timers up to this long have run out.
        return { r: ctx.__r, session, ctx, timers, fire: ms => { for (const [n, t] of [...timers]) if (t.ms <= ms && timers.has(n)) { if (!t.again) timers.delete(n); t.f(); } } };
    }
    if (client) out.client = out.startClient(client);
    if (discord) out.discord = startDiscord(discord);
    await out.settle();
    return out;
}
