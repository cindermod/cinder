// Node test: every built-in plugin, started and stopped one at a time in a fresh Cinder, must
// leave nothing behind that the JS side can see: Flux listeners, gateway and HTTP interceptors,
// intervals, keybinds (keyWant), and must not log an error (a start or stop that threw).
// Not seen from here: native hooks (native.cpp), context menu patches, UI slots.
// Run: node runtime/test/startstop_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { NATIVE_HELPERS, R, bootCinder, bundlePlugin } from "./harness.mjs";

const stored = new Map(), keys = new Map();
let enabled = null;   // the one plugin on
const C = bootCinder({
    now: () => 1000, pluginEnabled: name => name === enabled,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    nativeHelpers: plugin => JSON.stringify(NATIVE_HELPERS[plugin] ?? []),   // their calls return undefined
    keyWant: (vk, mods, on) => { const k = `${vk}:${mods}`; keys.set(k, (keys.get(k) ?? 0) + (on ? 1 : -1)); },
});

// Intervals still set (one-shot timers end by themselves).
const intervals = new Set();
const { setInterval: si, clearInterval: ci } = globalThis;
globalThis.setInterval = (...a) => { const id = si(...a); intervals.add(id); return id; };
globalThis.clearInterval = globalThis.clearTimeout = id => { intervals.delete(id); ci(id); };

const dirs = fs.readdirSync(path.join(R, "plugins")).sort()
    .map(d => ["index.tsx", "index.ts", "index.jsx", "index.js"].map(f => `${d}/${f}`).find(f => fs.existsSync(path.join(R, "plugins", f))))
    .filter(Boolean);
await bundlePlugin(dirs, { boot: true });

const size = m => [...m.values()].reduce((n, v) => n + (v?.size ?? v?.length ?? 1), 0);
const state = () => ({
    flux: size(C.fluxListeners), gateway: size(C.gatewayInterceptors), http: size(C.httpInterceptors),
    intervals: intervals.size, keybinds: [...keys.values()].filter(n => n !== 0).length,
});

let n = 0, bad = 0;
for (const p of C.plugins) {
    if (p.required) continue;   // always on
    n++;
    const before = JSON.stringify(state());
    enabled = p.name;
    C.syncOne(p.name);
    const on = p.started;
    enabled = null;
    C.syncOne(p.name);
    const after = JSON.stringify(state());
    const ok = on && !p.started && after === before;
    if (!ok) bad++;
    process.stdout.write(`${ok ? "PASS" : "FAIL"} ${p.name}${ok ? "" : `: ${!on ? "did not start" : p.started ? "did not stop" : `left ${after} (was ${before})`}`}\n`);
}
process.stdout.write(`\n${n - bad}/${n} passed\n`);
process.exit(bad ? 1 : 0);
