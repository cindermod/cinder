// Node test: AutoDNDWhilePlaying. While the presence Phoenix sends (op 3, and IDENTIFY's) has a
// "Playing" activity, its status goes out as the chosen one (Do Not Disturb by default); without one
// it goes out as sent; invisible is never changed.
// Run: node runtime/test/autodndwhileplaying_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-autodndwhileplaying-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export { default as Plugin } from ${JSON.stringify(path.join(R, "plugins/autoDndWhilePlaying/index.ts"))};`);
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
const GAME = { type: 0, name: "Minecraft", application_id: "356875570916753438" };
const MUSIC = { type: 2, name: "Spotify" };
const CUSTOM = { type: 4, name: "Custom Status", state: "hi" };
// What goes out for an op 3 Phoenix sends: [status, since, afk, activity count], or "same" when unchanged.
const op3 = (status, activities, since = 0, afk = false) => {
    const r = C.intercept("send:3", JSON.stringify({ op: 3, d: { status, since, activities, afk } }));
    if (!r) return "same";
    const d = JSON.parse(r).d;
    return [d.status, d.since, d.afk, d.activities.length];
};
const identify = (status, activities) => {
    const r = C.intercept("send:2", JSON.stringify({ op: 2, d: { token: "x", presence: { status, since: 0, activities, afk: false } } }));
    return r ? JSON.parse(r).d.presence.status : "same";
};

check("default: Do Not Disturb", Plugin.settings.store.statusToSet, "dnd");
check("online, a game starts: sent as dnd (activities kept)", op3("online", [CUSTOM, GAME]), ["dnd", 0, false, 2]);
check("the game stops: online goes out as sent", op3("online", [CUSTOM]), "same");
check("idle while playing: dnd", op3("idle", [GAME]), ["dnd", 0, false, 1]);
check("Phoenix's auto-idle while playing: dnd, not away", op3("idle", [GAME], 1765000000000, true), ["dnd", 0, false, 1]);
check("already dnd: unchanged", op3("dnd", [GAME]), "same");
check("invisible: never changed", op3("invisible", [GAME]), "same");
check("listening, watching or a custom status is not a game", [op3("online", [MUSIC]), op3("online", [CUSTOM]), op3("online", [])], ["same", "same", "same"]);
check("IDENTIFY with a game (reconnect while playing): dnd", identify("online", [GAME]), "dnd");
check("IDENTIFY without one: unchanged", identify("online", []), "same");
Plugin.settings.store.statusToSet = "idle";
check("status to set: idle", op3("online", [GAME]), ["idle", 0, false, 1]);
Plugin.settings.store.statusToSet = "invisible";
check("status to set: invisible", op3("dnd", [GAME]), ["invisible", 0, false, 1]);
Plugin.settings.store.statusToSet = "online";
check("status to set: online (a picked dnd goes out online while playing)", op3("dnd", [GAME]), ["online", 0, false, 1]);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
