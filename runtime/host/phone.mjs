// Starts the runtime on a phone, from what build.mjs makes. The native side sets globalThis.__link
// (kernel.mjs says what is in it, and here also source(name): a module's text) and calls
//   const phone = start(info)       info: build.mjs
//   phone.sync()                    after a setting changed: starts and stops plugins
//   phone.stop()                    stops them all, before a reset starts the runtime again
//   phone.status()                  for the settings: { TextReplace: { state, missing, without, started, notes } }
// Tests do the same (test/phone.mjs), so what runs on a phone is what is tested.
import { choose } from "./features/lib/choose.js";
import { quietly, said } from "./said.mjs";

// An error that reaches the native side goes into the phone's log with its text (said.mjs).
export const start = info => quietly({ begin }).begin(info);
function begin({ boot, plugins, choices = {} }) {
    const link = globalThis.__link;
    const run = code => (0, eval)(code);
    const loaded = new Map();
    function load(name) {
        if (loaded.has(name)) return loaded.get(name).exports;
        const source = link.source(name);
        if (!source) throw new Error(`Cinder has no module '${name}'`);
        const module = { exports: {} };
        loaded.set(name, module);   // before it runs: modules may import each other
        run(`${source}\n//# sourceURL=${name}.js`)(load, module.exports, module);
        return module.exports;
    }
    run(link.source("host"));
    const N = globalThis.__native, host = globalThis.__host;
    const byName = new Map(plugins.map(p => [p.name, p]));

    // What a plugin can't have here: missing, what it doesn't work without; without, what it only loses.
    // A feature that is still being looked for counts as there.
    // In a test build, a feature that is only tried is there for the plugins it is tried with.
    const untried = (p, id) => !!link.trial?.[id] && !link.trial[id].includes(p.name);
    function status(p, states) {
        const lacks = id => states[id] !== "yes" && states[id] !== "starting" || untried(p, id);
        // A list in needs: one of those is enough (needs.mjs).
        const missing = p.needs.filter(n => [n].flat().every(lacks)).flat(), without = [...p.needs.flat(), ...p.also].filter(id => lacks(id) && !missing.includes(id));
        return { state: p.leftOut ? "never" : missing.length ? "no" : "yes", missing, without };
    }
    const states = () => JSON.parse(host.info()).features;
    let saved = N.pluginEnabled;
    let allowed = new Set();
    // Required ones are asked for by cinder.js itself, without this.
    N.pluginEnabled = (name, byDefault) => allowed.has(name) && !!saved(name, byDefault);

    run(link.source("cinder"));
    const C = globalThis.__cinder;
    // Before a plugin that reads messages starts, and after the last one is off (docs/host-contract.md, "Message contents").
    const contents = () => { const on = C.contentsWanted(); host.contents(on); C.contentsChanged?.(on); };
    C.pluginHooks.add({ start: contents, stop: contents });
    // Whose code runs now, in memory that survives a crash (docs/crash-notes.md): one number, written directly.
    const trail = link.trail, LANE = 8, STEP = 1;
    const numbers = new Map();
    const numberOf = name => {
        if (!numbers.has(name)) numbers.set(name, new TextEncoder().encode(name).reduce((h, b) => Math.imul(h ^ b, 16777619), 2166136261) >>> 0);
        return numbers.get(name);
    };
    const note = name => { trail[LANE] = name ? numberOf(name) : 0; trail[LANE + 2] = name ? STEP : 0; };
    if (trail) C.noteOwner = note;
    if (link.engine) C.laterFrom = link.engine * 1e6;   // how often the runtime was thrown away before this one
    // What the settings say and what runs come from the same answer, for every plugin in the list.
    C.host.decidedBy(name => byName.has(name) ? allowed.has(name) : undefined);
    for (const name of boot) load(name);

    let syncing = false;
    function sync() {
        if (syncing) return;   // a plugin that starts can change what there is
        syncing = true;
        try {
            const now = states();
            allowed = new Set(plugins.filter(p => status(p, now).state === "yes").map(p => p.name));
            // A plugin's file runs when it is first switched on.
            for (const p of plugins) {
                if (loaded.has(`plugin:${p.folder}`) || !N.pluginEnabled(p.name, p.enabledByDefault)) continue;
                if (trail) note(p.name);
                try { load(`plugin:${p.folder}`); } catch (e) { link.log("error", `plugin ${p.name} did not load: ${said(e)}`, p.name); } finally { if (trail) note(null); }
            }
            // One that is always on runs without asking. Only a crash can switch it off.
            for (const p of plugins) if (p.required) for (const q of C.plugins) if (q.name === p.name) q.required = !!saved(p.name, true);
            C.sync();
        } finally { syncing = false; }
    }
    // Set before anyone else can: the settings and the plugins follow every change.
    const read = C.hostChanged;
    C.hostChanged = () => { read(); sync(); link.changed?.(); };
    sync();

    Object.assign(C, quietly({ tick: C.tick }));
    return Object.assign(globalThis.__phone = quietly({
        sync,
        // Before the native side throws this engine away (a reset): no plugin runs any more.
        stop() { saved = () => false; sync(); },
        status() {
            const now = states();
            // A plugin that wanted Discord to decide something, while one before it in the list wants it otherwise.
            const { overruled } = choose(C.plugins, choices, (p, f) => C.runAs(p.name, f, p));
            // note: what is different here (plugins.json).
            const notes = ({ name, note }) => [...(note ? [note] : []), ...overruled.filter(o => o.plugin === name).map(o => `${o.by} decides here: ${choices[o.choice].name}`), ...host.notes(name)];
            return JSON.stringify(Object.fromEntries([...byName].map(([name, p]) => [name, { ...status(p, now), started: !!C.plugins.find(x => x.name === name)?.started, notes: notes(p) }])));
        },
    }), { load, host, C });
}
