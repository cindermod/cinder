// The part of Cinder that runs in Discord's own JavaScript engine (Hermes), before Discord's bundle.
// Discord's Android and iOS apps have the same React Native client, so nothing here is for one system.
//
// It watches Discord's modules load and hands each to the files in this folder, one per feature:
//   export default cinder => ({
//       module(exports, info) {...}   every module, until the feature is ready. info: { path, id, deps, require }
//       on: { show(text, kind) {...} }  what features/<id>.js sends
//       late: true                    Discord loads the module only when it is used: never "missing"
//       several: true                 it has more than one place: module() goes on after ready()
//   })
// docs/host-contract.md has a complete example.
//
// Discord loads most modules only when they are first used. cinder.find(path) gives the exports of one
// that has loaded, cinder.library(test) those of a package, which has no path. cinder.load(path, like)
// loads one that nothing has used yet; see there.
//
// start(bridge, features, guards): bridge is what the native side provides.
//   connect(idsJSON) -> session      this engine is there, with these features
//   state(session, feature, state)
//   from(session, feature, name, argsJSON) -> JSON text or undefined   (waits for the runtime)
//   post(session, feature, name, argsJSON)                             (doesn't wait)
//   receive(fn)                      fn(feature, name, argsJSON) is called on this thread
//   note(feature)                    this feature changes Discord now; "" when it is done
//   report(word)                     for diagnostics: fixed words, never anything from Discord
//   failed(part, text)               a part of ours failed. Only its name may be saved or reach a system's log; the
//                                    text can hold anything
// always: parts that run whatever the runtime or the crash notes say, and that nobody can switch off (always/gate.js).
//   isOn(name)                       whether the user has this plugin on, in the saved settings. "Cinder": whether
//                                    plugins may change messages at all. Must not need the runtime
//   isOff(name)                      whether it is off all the same, because of a crash (docs/crash-notes.md)
//   decide(name, again)              what the user says to that: run it again, or switch it off
// guards: what protecting plugins protect, and what each needs (build.mjs)
export function start(bridge, features, guards = [], always = []) {
    const TIMEOUT = 5000;
    const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    // Discord's translation tables are proxies that have a function for every name you ask for, and
    // they load first. An object that also has this one is such a table, not what we look for.
    const own = (o, k) => !!o && (typeof o === "object" || typeof o === "function") && hasOwn(o, k) && !hasOwn(o, "cinder: no module has this");
    // Reading a getter could load a module early, so only plain values count.
    const value = (o, k) => {
        if (!own(o, k)) return undefined;
        const d = Object.getOwnPropertyDescriptor(o, k);
        return d && "value" in d ? d.value : undefined;
    };
    // Which feature is changing Discord right now, for the crash notes (docs/crash-notes.md). Only written
    // when one really touches something: most modules are only looked at.
    let looking = null, noted = false;
    const touch = () => { if (looking && !noted) { noted = true; tell("note", looking); } };
    const replace = (o, k, v) => {
        touch();
        Object.defineProperty(o, k, { value: v, enumerable: true, configurable: true, writable: true });
    };
    // Telling the native side something must never stop anything of Discord's.
    const tell = (what, ...args) => { try { return bridge[what](...args); } catch (e) { return undefined; } };

    // ---- finding and loading Discord's modules --------------------------------------------------
    const defined = [];          // [number, its dependencies' numbers] of every module, loaded or not
    const numbers = new Map();   // path -> number, for this start only: a new build has other numbers
    const loaded = new Map();    // path -> module
    const packages = [];         // the modules that have loaded and have no path: React and so on
    let metroRequire;
    const find = path => { const m = loaded.get(path); return m && m.exports; };
    // React and others are two modules: the code, and one that everybody uses and that only hands it on. The
    // second has the number that others depend on. It has loaded last.
    const packageWith = test => {
        const found = packages.find(p => { try { return p.module.exports && test(p.module.exports); } catch (e) { return false; } });
        return found && packages.filter(p => p.module.exports === found.module.exports).pop();
    };
    const library = test => { const p = packageWith(test); return p && p.module.exports; };
    // Loads a module Discord hasn't used yet, as Discord itself would. A module only says its path while it
    // loads, so it is found by what it depends on. like has one entry for each dependency: its path, a
    // test for a package, [path, i] for the i-th dependency of that module, or null for one that can be
    // anything. path can be a test too, to load a package. Only what matches all of those that have
    // loaded is tried, and only when few others match. Those are of the same kind, so use this for
    // components and icons, and otherwise only for what Discord would load at this moment itself.
    function load(path, like, few = 8) {
        const there = () => typeof path === "function" ? library(path) : find(path);
        if (there()) return there();
        touch();
        const dependency = (p, i) => { const d = defined.find(([id]) => id === numbers.get(p)); return d && d[1] ? d[1][i] : undefined; };
        const number = p => typeof p === "function" ? (packageWith(p) || {}).id : p === null ? undefined : Array.isArray(p) ? dependency(...p) : numbers.get(p);
        const want = like.map(number);
        if (!metroRequire || want.filter(n => n !== undefined).length < 3) return undefined;
        const known = new Set(numbers.values());
        const match = defined.filter(([id, deps]) => !known.has(id) && deps && deps.length === want.length && want.every((n, i) => n === undefined || n === deps[i]));
        if (match.length > few) return undefined;
        for (const [id] of match) {
            try { metroRequire(id); } catch (e) { tell("report", "load"); }
            if (there()) break;
        }
        return there();
    }

    // Loads what Discord hasn't used yet of the modules that depend on this one, the path of one with few users
    // that are all of the same kind (icons), until the one with this path has come.
    function loadUser(path, of, most) {
        const number = numbers.get(of), known = new Set(numbers.values());
        if (!metroRequire || number === undefined) return find(path);
        for (const [id, deps] of defined) {
            if (find(path)) break;
            if (!known.has(id) && deps && deps.length <= most && deps.includes(number)) { touch(); try { metroRequire(id); } catch (e) { tell("report", "load"); } }
        }
        return find(path);
    }

    const session = bridge.connect(JSON.stringify(Object.keys(features)));
    const running = new Map();     // id -> { feature, state }
    // The text of an error can hold what Discord has on screen. So only its kind and the places in the code are told, as
    // the line and column that the engine writes at the end of each step.
    const failed = (part, e, what = "") => {
        let kind = "Error", places = [];
        try { if (/^(Type|Reference|Range|Syntax|Internal)Error$/.test(e.name)) kind = e.name; } catch (_) { }
        try { places = e.stack.split("\n").map(l => /^\s+at .*:(\d{1,8}:\d{1,8})\)?$/.exec(l)).filter(Boolean).slice(0, 8).map(m => m[1]); } catch (_) { }
        tell("failed", part, [what, kind].concat(places).filter(Boolean).join(" "));
    };
    const waiting = new Map();     // pending id -> { feature, resolve, timer }
    const asked = new Map();       // number of a question -> { resolve, timer }
    let questions = 0;
    const searching = new Set();   // the features that still want to see modules
    let contents;                  // whether a plugin that is on reads messages (host/kernel.mjs)

    // Whether this part can't work here: left out after a crash, or not in this Discord. The system's features aren't known here.
    const lacks = id => (bridge.without || []).includes(id) || running.has(id) && running.get(id).state === "missing";
    // The user's own switches. What can't be read is as it was the last time, and else on: a plugin that protects
    // something must not go off because its switch can't be found.
    const switches = new Map();
    const userHas = name => {
        const now = tell("isOn", name);
        if (typeof now === "boolean") switches.set(name, now);
        return switches.has(name) ? switches.get(name) : true;
    };
    // The plugins that protect something on this route, or anywhere, and that the user has on: { name, what, files, names, messages, on }.
    // names: the names of files. files: that, and nothing else in a message. messages: something in messages, which nobody
    // changes while "Change my messages" is off. on: { feature: routes }.
    // Whether they run, and whether this client has what they need, is another question: see whyNot.
    const protectors = route => guards.filter(g => (route === undefined || Object.keys(g.on).some(f => g.on[f].includes(route)))
        && userHas(g.name) && (!g.messages || userHas("Cinder")));
    // Why a protector can't do its work: "off" after a crash, "part" when something it needs isn't there. undefined: nothing
    // speaks against it. That it really runs is for the runtime to say. A file in a message gets its name in lib/http.js
    // too, so what protects files can do without message.send.
    const whyNot = g => tell("isOff", g.name) === true ? "off" : [...g.needs, ...Object.keys(g.on).filter(f => !g.files || f !== "message.send")].some(lacks) ? "part" : undefined;

    function setState(id, state) {
        const f = running.get(id);
        if (!f || f.state === state) return;
        f.state = state;
        if (state === "yes" && !f.feature.several) searching.delete(id);
        tell("state", session, id, state);
    }

    // What always runs. It only finds Discord's modules, and has no word with the runtime.
    const shared = { own, value, replace, find, library, load, loadUser, protectors, whyNot, report: word => tell("report", word),
        isOn: userHas, decide: (name, again) => { tell("decide", name, again); },
        // A feature that should have been there by now, for example because something went out without it.
        overdue(id) { const f = running.get(id); if (f && f.state === "starting") setState(id, "missing"); } };
    let gates = always.map(make => make(Object.assign({}, shared)));

    for (const id of Object.keys(features)) {
        const cinder = {
            own, value, replace, find, library, load, loadUser,
            ready: () => setState(id, "yes"),
            missing: () => setState(id, "missing"),
            // Asks the runtime and waits. undefined when it fails.
            call(name, ...args) {
                try {
                    const out = bridge.from(session, id, name, JSON.stringify(args));
                    return out === undefined || out === null ? undefined : JSON.parse(out);
                } catch (e) { tell("report", "bridge"); return undefined; }
            },
            // Asks without holding up Discord: a promise for the answer. null when it failed, undefined when
            // none came within so many ms. Then it counts as never asked, whatever comes later.
            ask(ms, name, ...args) {
                return new Promise(resolve => {
                    const n = ++questions;
                    asked.set(n, { resolve, timer: setTimeout(() => { if (asked.delete(n)) resolve(undefined); }, ms) });
                    cinder.post(":ask", n, name, args);
                });
            },
            // Tells the runtime something. Use it for everything that needs no answer.
            post(name, ...args) { tell("post", session, id, name, JSON.stringify(args)); },
            // After an answer { pending }: a promise for the final answer. undefined when none came in time.
            // The first answer counts; later ones are dropped, here and in the runtime.
            later(pending) {
                return new Promise(resolve => {
                    const timer = setTimeout(() => {
                        if (!waiting.delete(pending)) return;
                        cinder.post("gaveUp", pending);
                        resolve(undefined);
                    }, TIMEOUT);
                    waiting.set(pending, { id, resolve, timer });
                });
            },
            report: word => tell("report", word),
            // Whether what is in messages may go to the runtime. undefined: it hasn't said yet (lib/message.js).
            contents: () => contents,
            // See above.
            protectors, whyNot, isOn: userHas, overdue: shared.overdue, decide: shared.decide,
        };
        try {
            running.set(id, { feature: features[id](cinder), state: "starting", errors: 0 });
            searching.add(id);
        } catch (e) { failed(id, e); }
    }

    bridge.receive((id, name, args) => {
        try {
            const list = JSON.parse(args);
            if (name === "answer") {
                const w = waiting.get(list[0]);
                if (!w || w.id !== id) return;
                waiting.delete(list[0]);
                clearTimeout(w.timer);
                w.resolve(list[1]);
                return;
            }
            if (name === ":asked") {
                const q = asked.get(list[0]);
                if (q) {
                    asked.delete(list[0]);
                    clearTimeout(q.timer);
                    q.resolve(list[1]);
                } else if (list[1] && list[1].pending !== undefined) tell("post", session, id, "gaveUp", JSON.stringify([list[1].pending]));
                return;
            }
            if (id === ":host") { if (name === "contents") contents = list[0] === true; return; }
            const f = running.get(id);
            const fn = f && f.feature.on && f.feature.on[name];
            if (fn) fn(...list);
        } catch (e) { failed(id, e, name); }
    });

    const known = tell("from", session, ":host", "contents", "[]");
    if (contents === undefined && typeof known === "string") contents = known === "true";

    // ---- Discord's modules ---------------------------------------------------------------------
    // Each says its source path while it loads: require(tracker).fileFinishedImporting("modules/...tsx").
    const loading = [];   // the paths of the modules loading now, innermost last
    function watchPaths(exports) {
        const finished = value(exports, "fileFinishedImporting");
        if (typeof finished !== "function") return;
        replace(exports, "fileFinishedImporting", function (path) {
            if (loading.length) loading[loading.length - 1] = path;
            return finished.apply(this, arguments);
        });
        watchPaths = () => { };
    }

    function inspect(exports, info) {
        if (!exports || typeof exports !== "object" && typeof exports !== "function") return;
        watchPaths(exports);
        gates = gates.filter(g => { try { return g.module(exports, info) !== true; } catch (e) { tell("report", "gate"); return true; } });
        for (const id of [...searching]) {
            const f = running.get(id);
            if (!f.feature.module) { setState(id, "yes"); continue; }
            // One odd module of Discord's says nothing about the others, so the feature goes on looking.
            looking = id;
            try { f.feature.module(exports, info); } catch (e) {
                if (++f.errors > 10) { setState(id, "missing"); searching.delete(id); }
                failed(id, e);
            } finally {
                looking = null;
                if (noted) { noted = false; tell("note", ""); }
            }
        }
    }

    // Discord's start gets through far more modules than this. Reaching it says that the engine and
    // this script got along, whatever was found so far (see HookWatch.h).
    const RUNNING = 200;
    // Long after everything a start needs has loaded. What isn't there by then isn't in this Discord.
    const SETTLED = 60000;
    let ran = 0;
    function count() {
        if (ran >= RUNNING || ++ran < RUNNING) return;
        tell("report", "running");
        setTimeout(() => { for (const g of gates) try { g.failed(); } catch (e) { tell("report", "gate"); } }, SETTLED);
        setTimeout(() => { for (const id of searching) if (running.get(id).state === "starting" && !running.get(id).feature.late) setState(id, "missing"); }, SETTLED);
    }

    function wrap(define) {
        return function (factory, id, dependencies) {
            defined.push([id, dependencies]);
            return define.call(this, function (g, require, importDefault, importAll, module, exports, deps) {
                loading.push(undefined);
                let path;
                try { factory.call(this, g, require, importDefault, importAll, module, exports, deps); } finally { path = loading.pop(); }
                count();
                metroRequire = require;
                if (path === undefined) packages.push({ id, module });
                else { loaded.set(path, module); numbers.set(path, id); }
                if (searching.size || gates.length) try { inspect(module.exports, { path, id, deps, require }); } catch (e) { failed("modules", e); }
            }, id, dependencies);
        };
    }

    // The bundle's module system assigns global.__d once; from then on it is a plain function again.
    Object.defineProperty(globalThis, "__d", {
        configurable: true,
        enumerable: true,
        get: () => undefined,
        set(define) { replace(globalThis, "__d", typeof define === "function" ? wrap(define) : define); }
    });
}
