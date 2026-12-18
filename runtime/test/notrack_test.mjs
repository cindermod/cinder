// Node test: NoTrack's analytics batches (POST /science). Badge tracking off: the request is blocked
// (Vencord stubs its analytics store, nothing is sent). On (the default): only badge events go out.
// Run: node runtime/test/notrack_test.mjs
// (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-notrack-"));
const entry = path.join(tmp, "entry.js");
const file = fs.readdirSync(path.join(R, "plugins/noTrack")).find(f => f.startsWith("index."));
fs.writeFileSync(entry, `export { default as Plugin } from ${JSON.stringify(path.join(R, "plugins/noTrack", file))};\n`);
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
const set = (k, v) => stored.set(`NoTrack.${k}`, JSON.stringify(v));
const blocked = () => C.http("block:POST /science", "/science", 0, "");
const science = events => { const r = C.http("req:POST /science", "/science", 0, JSON.stringify({ token: "t", events })); return r ? JSON.parse(r).events : "unchanged"; };
const game = { type: "launch_game", properties: {} };
const stream = { type: "video_stream_started", properties: { context: "stream", participant_type: "streamer" } };
const view = { type: "channel_opened", properties: {} };
const watcher = { type: "video_stream_started", properties: { context: "stream", participant_type: "receiver" } };

check("block hook registered", C.describe().includes("block:POST /science"), true);
check("default (badge tracking on): not blocked", blocked(), "");
check("default: only badge events kept", science([view, game, watcher, stream]), [game, stream]);
check("default: a batch without badge events goes out empty", science([view]), []);
set("allowBadgeTracking", false);
check("badge tracking off: blocked", blocked(), "BLOCK");
set("disableAnalytics", false);
check("analytics allowed: not blocked", blocked(), "");
check("analytics allowed: batch untouched", science([view, game]), "unchanged");
check("metrics still emptied", JSON.parse(C.http("req:POST /metrics/v2", "/metrics/v2", 0, JSON.stringify({ metrics: [{ a: 1 }] }))).metrics, []);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
