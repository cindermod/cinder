// Node test: OpenInApp through the real cinder.js, fetch faked: short links (spotify.link, s.team)
// are resolved with HEAD requests that don't follow redirects, then opened in the app; a loop, the
// time limit, a non-https hop or macOS's refusal opens the original link. Run:
// node runtime/test/openinapp_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-openinapp-"));
const entry = path.join(tmp, "entry.js");
const file = fs.readdirSync(path.join(R, "plugins/openInApp")).find(f => f.startsWith("index."));
fs.writeFileSync(entry, `export { default as Plugin, resolveRedirect } from ${JSON.stringify(path.join(R, "plugins/openInApp", file))};\n`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

const stored = new Map(), opened = [], toasts = [];
let now = 1000;
globalThis.__native = new Proxy({
    now: () => now, pluginEnabled: () => true, log: () => { },
    openUrl: url => { opened.push(url); return true; }, toast: msg => { toasts.push(msg); },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const { Plugin, resolveRedirect } = await import(pathToFileURL(bundle).href);
C.sync();

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};

// fetch faked: routes[url] = [status, location] or "hang" / "mac" / "error"
let routes = {}, requests = [];
globalThis.fetch = async (url, init) => {
    requests.push([init?.method, url, init?.redirect]);
    const r = routes[url];
    if (r === "hang") return new Promise(() => { });
    if (r === "mac") throw new TypeError(`fetch ${url}: redirect: manual not supported on macOS`);
    if (!r || r === "error") throw new TypeError(`fetch ${url}: failed`);
    return new Response("", { status: r[0], headers: r[1] ? { location: r[1] } : {} });
};
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
const click = async url => {
    opened.length = 0; requests.length = 0;
    const r = C.openLink(url);
    await settle();
    return r;
};

// plain links: synchronous, as before
check("app link: replaced at once", C.openLink("https://open.spotify.com/track/abc"), "spotify://track/abc");
check("other link: left alone", C.openLink("https://example.com/"), "");

// a spotify.link: HEAD without following, then the app
routes = { "https://spotify.link/xyz": [307, "https://open.spotify.com/track/abc?si=1"] };
check("short link: Phoenix opens nothing", await click("https://spotify.link/xyz"), "CANCEL");
check("short link: HEAD, redirect manual", requests, [["HEAD", "https://spotify.link/xyz", "manual"]]);
check("short link: the app opens", opened, ["spotify://track/abc?si=1"]);

// s.team, then steam
routes = { "https://s.team/p/abc": [302, "https://steamcommunity.com/profiles/765"] };
await click("https://s.team/p/abc");
check("s.team: steam", opened, ["steam://openurl/https://steamcommunity.com/profiles/765"]);

// short link to short link, then a page no rule takes: the browser gets the page
routes = { "https://spotify.link/a": [301, "/b"], "https://spotify.link/b": [302, "https://example.com/landing"] };
await click("https://spotify.link/a");
check("two hops, relative Location", requests.map(r => r[1]), ["https://spotify.link/a", "https://spotify.link/b"]);
check("no app for it: the browser gets where it led", opened, ["https://example.com/landing"]);

// only the short-link hosts are asked: no HEAD to where it leads
check("no request past the short-link hosts", requests.length, 2);

// a loop: 5 hops, then the original
routes = { "https://spotify.link/l1": [302, "https://spotify.link/l2"], "https://spotify.link/l2": [302, "https://spotify.link/l1"] };
await click("https://spotify.link/l1");
check("loop: stops after 5", requests.length, 5);
check("loop: the original opens", opened, ["https://spotify.link/l1"]);

// a non-https hop
routes = { "https://spotify.link/h": [302, "http://open.spotify.com/track/abc"] };
await click("https://spotify.link/h");
check("non-https hop: the original opens", opened, ["https://spotify.link/h"]);

// macOS: manual redirects refused
routes = { "https://spotify.link/m": "mac" };
await click("https://spotify.link/m");
check("macOS refusal: the original opens", opened, ["https://spotify.link/m"]);

// a network error
routes = { "https://s.team/e": "error" };
await click("https://s.team/e");
check("network error: the original opens", opened, ["https://s.team/e"]);

// the time limit: nothing yet at 2.9 s, the original at 3 s
routes = { "https://spotify.link/slow": "hang" };
await click("https://spotify.link/slow");
now += 2900; C.tick(); await settle();
check("slow: nothing opened before 3 s", opened, []);
now += 200; C.tick(); await settle();
check("slow: the original opens after 3 s", opened, ["https://spotify.link/slow"]);

// the spotify rule off: the short link is left to Phoenix
Plugin.settings.store.spotify = false;
check("rule off: short link left alone", await click("https://spotify.link/xyz"), "");
check("rule off: nothing fetched", requests.length, 0);
Plugin.settings.store.spotify = true;

check("resolveRedirect: a non-short link is returned as it is", await resolveRedirect("https://example.com/x"), "https://example.com/x");

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
