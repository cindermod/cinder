// Node test: BetterSessions' new-session notifications through the real cinder.js, over several
// starts (fresh cinder.js and plugin each time, the DataStore kept between them): the first run
// saves the sessions without notifying, later starts notify about new ones as Vencord does, the
// startup check runs with backgroundCheck off, the interval only with it on. Native (REST,
// notifications, storage, clock) is faked. Run: node test/bettersessions_test.mjs
// (needs tools/npm install).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-bettersessions-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export { default as BetterSessions } from ${JSON.stringify(path.join(R, "plugins/betterSessions/index.ts"))};\n`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

let clock = 1000, data = null, sessions = [], run = 0;
const stored = new Map(), notes = [], requests = [];
const session = (id, os, platform, location) => ({ id_hash: id, client_info: { os, platform, location }, approx_last_used_time: "2026-12-18T00:00:00Z" });
// cinder.js replaces setTimeout with its own (run by N.now() and __cinder.tick()); node's is kept here.
const nodeTimeout = globalThis.setTimeout;
const settle = () => new Promise(r => nodeTimeout(r, 10));

// One start of Discord with Cinder: fresh cinder.js and plugin, same storage and settings.
async function start() {
    globalThis.__native = new Proxy({
        now: () => clock, pluginEnabled: () => true, log: () => { }, appFocused: () => true,
        settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
        dataLoad: () => data, dataSave: v => { data = v; },
        notify: (title, body) => { notes.push(`${title}: ${body}`); },
        rest: (id, method, url) => {
            if (url.startsWith("/auth/sessions")) requests.push(`${method} ${url}`);
            nodeTimeout(() => globalThis.__cinderRestDone(id, 200, JSON.stringify({ user_sessions: sessions })), 0);
            return true;
        },
    }, { get: (t, k) => k in t ? t[k] : () => undefined });
    new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
    const C = globalThis.__cinder;
    const { BetterSessions } = await import(pathToFileURL(bundle).href + `?run=${++run}`);
    C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "me" }, guilds: [] } }));
    C.sync();
    return { C, BetterSessions };
}
const wait = async (C, ms) => { clock += ms; C.tick(); await settle(); C.tick(); await settle(); };

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};

// ---- first run: nothing saved yet ----
sessions = [session("a", "Windows", "Discord Client", "Oslo, Norway"), session("b", "Android", "Discord Android", "Oslo, Norway")];
let { C } = await start();
await wait(C, 29_000);
check("first run: no check before 30 s", requests, []);
await wait(C, 1_000);
check("first run: one startup check, backgroundCheck off", requests, ["GET /auth/sessions"]);
check("first run: no notifications (the sessions are the baseline)", notes, []);
await wait(C, 1_000);   // DataStore saves 250 ms after a change
check("first run: the sessions are saved", data != null && data.includes('"a"') && data.includes('"b"'), true);
await wait(C, 60 * 60_000);
check("backgroundCheck off: no more checks", requests.length, 1);

// ---- a later start: one new session ----
requests.length = 0;
sessions = [...sessions, session("c", "Linux", "Chrome", "London, United Kingdom")];
({ C } = await start());
await wait(C, 30_000);
check("later start: startup check", requests, ["GET /auth/sessions"]);
check("later start: the new session is notified, as Vencord does", notes, ["BetterSessions: New session:\nLinux · Chrome · London, United Kingdom"]);
await wait(C, 1_000);

// ---- background check on ----
notes.length = 0; requests.length = 0;
stored.set("BetterSessions.backgroundCheck", "true");
stored.set("BetterSessions.checkInterval", "20");
({ C } = await start());
await wait(C, 30_000);
check("backgroundCheck on: startup check, nothing new", [requests.length, notes], [1, []]);
sessions = [...sessions, session("d", "iOS", "Discord iOS", "Paris, France")];
await wait(C, 20 * 60_000);
check("backgroundCheck on: checked again after the interval", requests.length, 2);
check("backgroundCheck on: the new session is notified", notes, ["BetterSessions: New session:\niOS · Discord iOS · Paris, France"]);

// ---- Phoenix's own session list (Settings > Devices) ----
notes.length = 0;
sessions = [...sessions, session("e", "Mac OS X", "Safari", "Rome, Italy")];
C.http("res:GET /auth/sessions", "/auth/sessions", 200, JSON.stringify({ user_sessions: sessions }));
await settle();
check("Phoenix's own list: a new session is notified", notes, ["BetterSessions: New session:\nMac OS X · Safari · Rome, Italy"]);
C.http("res:GET /auth/sessions", "/auth/sessions", 200, JSON.stringify({ user_sessions: sessions }));
await settle();
check("the same list again: nothing more", notes.length, 1);

// ---- every session gone, then a new one: a saved (empty) list is not a first run ----
notes.length = 0;
C.http("res:GET /auth/sessions", "/auth/sessions", 200, JSON.stringify({ user_sessions: [] }));
await settle();
await wait(C, 1_000);
stored.set("BetterSessions.backgroundCheck", "false");
sessions = [session("f", "Windows", "Firefox", "Madrid, Spain")];
({ C } = await start());
await wait(C, 30_000);
check("saved list empty, new session: notified (only a run with nothing saved is the baseline)", notes, ["BetterSessions: New session:\nWindows · Firefox · Madrid, Spain"]);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
