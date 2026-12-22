// Node test: what plugins write into the log. People share it when they ask for help, so it must have nothing that
// somebody typed, searched for or received, and no names or ids.
// Run: node runtime/test/private_logs_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { bootCinder, BOOT_IMPORTS, bundle, check, done, ok, R } from "./harness.mjs";

const { URL, URLSearchParams } = await import("../js/cinder/url.js");
globalThis.URL = URL; globalThis.URLSearchParams = URLSearchParams;

// The desktop stands still for a promise, and gives up after 5 seconds. Here that time is over at once.
let skipped = 0;
const { now } = Date;
Date.now = () => now() + skipped;
const log = [], stored = new Map(), rests = [], fetches = [];
const C = bootCinder({
    log: (level, text) => log.push(`${level} ${text}`), now: () => Date.now(), pluginEnabled: () => true, toast: () => true,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    rest: (...a) => { rests.push(a); return a[2] !== "/off/123456789012345678"; }, fetch: (...a) => { fetches.push(a); return true; },
    dataLoad: () => "{}", dataSave: () => { }, waitIO: () => { skipped += 6000; }, runJobs: () => { }, inject: () => true,
}, { allowErrors: true });
const [{ RestAPI }, { default: Translate }, { default: Gifs }, { default: TextReplace }, { default: Hidden }] = await bundle(
    ["cinder/rest", "plugins/translate/index.tsx", "plugins/gifProviderSwitcher/index.ts", "plugins/textReplace/index.tsx", "plugins/showHiddenChannels"], { imports: BOOT_IMPORTS });
C.sync();
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };
const ID = "123456789012345678", said = async p => p.then(() => "fine", e => e.message);

{   // ---- an error of RestAPI and of fetch: most plugins log its message ----
    const failed = async (path, query) => { const p = said(RestAPI.get({ url: path, query })); globalThis.__cinderRestDone(rests.at(-1)[0], "404", "{}", "not found"); return p; };
    check("no ids, no query", await failed(`/channels/${ID}/messages/search`, { content: "SECRET" }), "GET /channels/:id/messages/search: not found");
    check("no invite code", await failed("/invites/SECRET"), "GET /invites/:code: not found");
    check("what isn't a number stays", await failed("/users/@me/settings-proto/1"), "GET /users/@me/settings-proto/1: not found");
    check("a request that can't be made", await said(RestAPI.get(`/off/${ID}`)), "GET /off/:id: not supported");
    const f = said(fetch("https://site.example/SECRET?q=SECRET#SECRET"));
    globalThis.__cinderFetchDone(fetches.at(-1)[0], "0", "offline");
    check("fetch: only the site", await f, "fetch https://site.example: offline");
    check("fetch: a bad header", await said(fetch("https://site.example/SECRET", { headers: { a: "x\n" } })), 'fetch https://site.example: bad header "a"');
    check("fetch: no sign-in in the address", await said(fetch("https://me:SECRET@site.example/", { headers: { a: "x\n" } })), 'fetch : bad header "a"');
}
// Whatever is said about SECRET stays out of the log, and something is logged.
const quiet = (what, how = /./) => { ok(what, !log.some(l => /SECRET|\d{17}/.test(l)) && log.some(l => how.test(l)), log.join(" | ").slice(0, 400)); log.length = 0; };

// ---- Translate: a message that can't be translated ----
Translate.settings.store.autoTranslate = true;
for (const [service, key] of [["google"], ["deepl", "deeplApiKey"], ["kagi", "kagiSession"]]) {
    Translate.settings.store.service = service;
    if (key) Translate.settings.store[key] = "key";
    for (const [what, answer] of [["an error", async () => ({ ok: false, status: 500, statusText: "", text: async () => "SECRET", json: async () => ({ text: "SECRET" }) })], ["no network", async url => { throw new TypeError(`fetch ${/^\w+:..[^/]+/.exec(url)}: offline`); }]]) {
        globalThis.fetch = answer;
        log.length = 0;
        C.http("req:POST /channels/:id/messages", `/channels/${ID}/messages`, 0, JSON.stringify({ content: "SECRET plans" }));
        await settle();
        quiet(`Translate with ${service}: ${what}`, /listener|Failed|offline/i);
    }
}
Translate.settings.store.autoTranslate = false;

// ---- GifProviderSwitcher: a search ----
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ results: ["SECRET"] }) });
for (const kind of ["search", "suggest", "trending"]) C.http(`res:GET /gifs/${kind}`, `/gifs/${kind}?q=SECRET&media_format=mp4`, 200, JSON.stringify([{ id: "1", src: "https://x/SECRET" }]));
await settle();
quiet("GifProviderSwitcher: the kind of search, and nothing else", /GET \/gifs\/search: /);

// ---- TextReplace: a rule of the user's that is broken ----
TextReplace.settings.store.regexRules = [{ find: "/SECRET(/", replace: "SECRET", onlyIfIncludes: "" }];
C.http("req:POST /channels/:id/messages", `/channels/${ID}/messages`, 0, JSON.stringify({ content: "SECRET" }));
quiet("TextReplace: a broken rule", /Invalid regex/);

// ---- ShowHiddenChannels: the servers somebody is in ----
const VIEW = String(1n << 10n), G = "223456789012345678";
const guild = id => ({ id, name: "SECRET server", owner_id: "5", roles: [{ id, name: "SECRET role", permissions: "0" }], channels: [{ id: "323456789012345678", type: 0, name: "SECRET channel", topic: "SECRET topic", permission_overwrites: [{ id, type: 0, allow: "0", deny: VIEW }] }] });
const ready = { user: { id: ID, username: "SECRET" }, guilds: [guild(G)], merged_members: [[{ user_id: ID, roles: [] }]] };
C.intercept("READY", JSON.stringify({ op: 0, t: "READY", d: ready }));
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: ready }));
C.intercept("GUILD_CREATE", JSON.stringify({ op: 0, t: "GUILD_CREATE", d: { ...guild(G), members: [{ user: { id: ID }, roles: [] }] } }));
await settle();
ok("ShowHiddenChannels has shown some", Hidden.started && log.some(l => /1 hidden channel\(s\) shown$/.test(l)) && log.some(l => /shown in a server/.test(l)), log.join(" | "));
quiet("ShowHiddenChannels: how many, not which", /by server \(text\/all\) 1\/1/);
// ---- every log line in plugins/ and js/ ----
// A value with one of these names may be somebody's. If a new line needs one, log a number or a fixed word instead.
// If it is harmless, like the name of a plugin, it goes on the list.
const PRIVATE = /\b(\w*([uU]rl|[cC]ontent|[tT]ext|[nN]ame|[fF]ind|Id)|label|topic|query|path|id|key|title|body|details|tags?)\b(?!\s*\()/;
const HARMLESS = ["p.name", "e?.body?.code", "name", "pluginName", "JSON.stringify(navId)"];
const values = call => {
    const rest = [...call.matchAll(/\$\{((?:[^{}]|\{[^{}]*\})*)\}/g)].map(m => m[1]);
    // What is left without its fixed texts: the other arguments.
    return [...rest, ...call.replace(/`(?:[^`\\]|\\.)*`|"(?:[^"\\]|\\.)*"/g, "").split(",")].map(v => v.trim().replace(/\s*\?\?$/, ""));
};
const found = [];
for (const dir of ["plugins", "js"]) for (const file of fs.readdirSync(path.join(R, dir), { recursive: true })) {
    if (!/\.(tsx?|js)$/.test(file)) continue;
    const source = fs.readFileSync(path.join(R, dir, file), "utf8");
    for (const m of source.matchAll(/(?:\bconsole|[lL]ogger|\bnew Logger\("\w+"\)|\bN)\??\.(?:log|info|warn|error|debug)\(/g)) {
        let end = m.index + m[0].length, depth = 1;
        const from = end;
        for (; depth && end < source.length; end++) depth += (source[end] === "(") - (source[end] === ")");
        for (const v of values(source.slice(from, end - 1))) if (PRIVATE.test(v) && !HARMLESS.includes(v) && !/^[\w.]+\.length( - [\w.]+\.length)?$/.test(v)) found.push(`${dir}/${file}:${source.slice(0, from).split("\n").length} ${v}`);
    }
}
check("no log line has a name, an id, a link or a text in it", found, []);
done();
