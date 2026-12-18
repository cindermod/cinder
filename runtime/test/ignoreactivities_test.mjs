// Node test: IgnoreActivities on the presence Phoenix sends (IDENTIFY and op 3), through the real
// cinder.js, against Vencord's isActivityNotIgnored rules. Run: node runtime/test/ignoreactivities_test.mjs
// (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-ignoreactivities-"));
const entry = path.join(tmp, "entry.js");
const file = fs.readdirSync(path.join(R, "plugins/ignoreActivities")).find(f => f.startsWith("index."));
fs.writeFileSync(entry, `export { default as Plugin } from ${JSON.stringify(path.join(R, "plugins/ignoreActivities", file))};\n`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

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
const set = (k, v) => { Plugin.settings.store[k] = v; };
const names = acts => acts.map(a => a.name);
const presence = activities => {
    const r = C.intercept("send:3", JSON.stringify({ op: 3, d: { status: "online", since: 0, afk: false, activities } }));
    return names(r ? JSON.parse(r).d.activities : activities);
};
const identify = activities => {
    const r = C.intercept("send:2", JSON.stringify({ op: 2, d: { token: "x", presence: { status: "online", activities } } }));
    return names(r ? JSON.parse(r).d.presence.activities : activities);
};

const game = { type: 0, name: "Some Game", application_id: "111" };
const other = { type: 0, name: "Other Game", application_id: "222" };
const exeGame = { type: 0, name: "Unverified Game" };
const spotify = { type: 2, name: "Spotify" };
const status = { type: 4, name: "Custom Status", state: "hi" };
const all = [game, other, exeGame, spotify, status];

check("nothing ignored", presence(all), names(all));
set("ignorePlaying", true);
check("ignorePlaying", presence(all), ["Spotify", "Custom Status"]);
set("idsList", "222");
check("whitelist keeps a listed id of an ignored type", presence(all), ["Other Game", "Spotify", "Custom Status"]);
set("listMode", 1);
set("ignorePlaying", false);
check("blacklist hides a listed id", presence(all), ["Some Game", "Unverified Game", "Spotify", "Custom Status"]);
set("listMode", 0);
set("idsList", "");

// Vencord's per-activity toggles, from a Vencord import
set("ignoredActivities", [{ id: "111", name: "Some Game", type: 0 }, { id: "C:\\Games\\unverified.exe", name: "Unverified Game", type: 0 }]);
check("ignoredActivities: by application id and by exe (name)", presence(all), ["Other Game", "Spotify", "Custom Status"]);
set("idsList", "111");
check("ignoredActivities: the whitelist wins", presence(all), ["Some Game", "Other Game", "Spotify", "Custom Status"]);
set("idsList", "");
check("ignoredActivities: an app entry doesn't hide a same-named game without an id",
    presence([{ type: 0, name: "Other Game" }, { type: 0, name: "Some Game" }]), ["Other Game", "Some Game"]);
check("IDENTIFY's presence filtered too", identify(all), ["Other Game", "Spotify", "Custom Status"]);
set("ignoredActivities", []);
check("IDENTIFY: nothing ignored, unchanged", C.intercept("send:2", JSON.stringify({ op: 2, d: { presence: { activities: all } } })) || "", "");

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
