// Node test: CustomIdle (partial). With the timeout at 0, Phoenix's automatic idle (status "idle"
// with afk/since) goes out as online; a status the user picked is never changed; other timeouts
// leave Phoenix's idle alone. Run: node runtime/test/customidle_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-customidle-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export { default as Plugin } from ${JSON.stringify(path.join(R, "plugins/customIdle/index.ts"))};`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({ entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error" });

const stored = new Map();
globalThis.__native = new Proxy({
    now: () => 1000, pluginEnabled: () => true, log: () => { },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const { Plugin } = await import(pathToFileURL(bundle).href);
C.sync();

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};
const activities = [{ type: 0, name: "Game" }];
// What goes out for an op 3 Phoenix sends: [status, since, afk], or "same" when unchanged.
const op3 = (status, since = 0, afk = false) => {
    const r = C.intercept("send:3", JSON.stringify({ op: 3, d: { status, since, activities, afk } }));
    if (!r) return "same";
    const d = JSON.parse(r).d;
    return [d.status, d.since, d.afk, d.activities.length];
};
const identify = (status, since = 0, afk = false) => {
    const r = C.intercept("send:2", JSON.stringify({ op: 2, d: { token: "x", presence: { status, since, activities, afk } } }));
    return r ? JSON.parse(r).d.presence.status : "same";
};
const AWAY = 1765000000000;

check("default timeout (10): Phoenix's idle left alone", [identify("online"), op3("idle", AWAY, true)], ["same", "same"]);
Plugin.settings.store.idleTimeout = 0;
check("timeout 0: online, then Phoenix goes idle by itself: sent as online (activities kept)", [identify("online"), op3("idle", AWAY, true)], ["same", ["online", 0, false, 1]]);
check("timeout 0: since alone marks it automatic too", op3("idle", AWAY, false), ["online", 0, false, 1]);
check("timeout 0: afk alone too", op3("idle", 0, true), ["online", 0, false, 1]);
check("coming back: online goes out unchanged", op3("online"), "same");
check("a picked idle is never changed", [op3("idle"), op3("idle", AWAY, true)], ["same", "same"]);
check("picked do not disturb: Phoenix's idle then is left alone", [op3("dnd"), op3("idle", AWAY, true)], ["same", "same"]);
check("picked invisible: left alone", [op3("invisible"), op3("idle", AWAY, true)], ["same", "same"]);
check("back to online: auto-idle rewritten again", [op3("online"), op3("idle", AWAY, true)], ["same", ["online", 0, false, 1]]);
check("IDENTIFY while away (reconnect): sent as online", identify("idle", AWAY, true), "online");
check("IDENTIFY with a picked idle: left", [identify("idle"), op3("idle", AWAY, true)], ["same", "same"]);
Plugin.settings.store.idleTimeout = 5;
check("another timeout: Phoenix's idle left (not on Cinder)", [op3("online"), op3("idle", AWAY, true)], ["same", "same"]);
check("getIdleTimeout as Vencord's", [Plugin.getIdleTimeout(), (Plugin.settings.store.idleTimeout = 0, Plugin.getIdleTimeout())], [300000, null]);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
