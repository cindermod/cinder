// Node test: what plugins write into the log. People share it when they ask for help, so it must have nothing that
// somebody typed, searched for or received, and no names or ids.
// Run: node runtime/test/private_logs_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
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
const [{ RestAPI }, utils, { default: Translate }, { default: Gifs }, { default: TextReplace }, { default: Hidden }] = await bundle(
    ["cinder/rest", "@utils/Logger", "plugins/translate/index.tsx", "plugins/gifProviderSwitcher/index.ts", "plugins/textReplace/index.tsx", "plugins/showHiddenChannels"], { imports: BOOT_IMPORTS });
C.sync();
globalThis.shims = utils;
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };
const ID = "123456789012345678", said = async p => p.then(() => "fine", e => e.message);

{   // ---- an error of RestAPI and of fetch: its message is what plugins show, so it has only the route ----
    const failed = async (path, query, status = "404", error = `error sending request for url (https://discord.com${path}?q=SECRET)`) => {
        const p = said(RestAPI.get({ url: path, query }));
        globalThis.__cinderRestDone(rests.at(-1)[0], status, '{"message":"SECRET"}', error);
        return p;
    };
    check("no ids, no query, not what the system says", await failed(`/channels/${ID}/messages/search`, { content: "SECRET" }), "GET /channels/:id/messages/search: HTTP 404");
    for (const [path, route] of [["/invites/SECRET", "/invites/:id"], ["/guilds/templates/secret", "/guilds/templates/:id"], [`/webhooks/${ID}/SECRET-token`, "/webhooks/:id/:id"], [`/interactions/${ID}/aW50SECRET/callback`, "/interactions/:id/:id/callback"],
        [`/channels/${ID}/messages/${ID}/reactions/secret/@me`, "/channels/:id/messages/:id/reactions/:id/@me"], ["/entitlements/gift-codes/secret", "/entitlements/gift-codes/:id"], ["/users/@me/relationships", "/users/@me/relationships"]])
        check(route, await failed(path, undefined, "0"), `GET ${route}: no answer`);
    check("Cinder's own words for it stay", await failed("/users/@me", undefined, "0", "timed out"), "GET /users/@me: timed out");
    check("a request that can't be made", await said(RestAPI.get(`/off/${ID}`)), "GET /off/:id: not supported");
    const f = said(fetch("https://site.example/SECRET?q=SECRET#SECRET"));
    globalThis.__cinderFetchDone(fetches.at(-1)[0], "0", "Could not resolve https://site.example/SECRET");
    check("fetch: only the site", await f, "fetch https://site.example: failed");
    check("fetch: a bad header", await said(fetch("https://site.example/SECRET", { headers: { a: "x\n" } })), 'fetch https://site.example: bad header "a"');
    check("fetch: no sign-in in the address", await said(fetch("https://me:SECRET@site.example/", { headers: { a: "x\n" } })), 'fetch : bad header "a"');
}
{   // ---- what the log makes of it: the kind, a status number, the place in the code ----
    const line = (level, ...args) => { log.length = 0; console[level](...args); return log.join(); };
    const e = Object.assign(new TypeError("SECRET"), { status: 404, body: { code: 10003, message: "SECRET" } });
    check("an error", line("error", "it failed:", e), "error it failed: TypeError, status 404, code 10003");
    ok("the same without a level, and alone", !line("info", e).includes("SECRET") && !line("log", "x", e).includes("SECRET"));
    ok("an odd one", !line("error", "x", Object.assign(new Error("SECRET"), { name: "SECRET words", status: "SECRET", code: "SECRET", stack: "Error: SECRET\n  SECRET\n    at https://x/SECRET:1" })).includes("SECRET"), log[0]);
    check("one that can't be read", line("warn", "x", Object.defineProperty(new Error("SECRET"), "name", { get() { throw e; } })), "warn x Error");
    check("a thrown text, an answer, a list", [line("error", "x", "SECRET"), line("warn", "x", { status: 500, body: "SECRET" }), line("error", "x", ["SECRET"])], ["error x (a text)", "warn x (an answer, status 500)", "error x (an object)"]);
    // ---- the place: only in a file of ours ----
    const at = (...lines) => line("error", "x", Object.assign(new Error("SECRET"), { stack: lines.join("\n") })).split("\n").slice(1).map(l => l.trim());
    const files = fs.readdirSync(path.join(R, "js"), { recursive: true }).filter(f => f.endsWith(".js")).map(f => `js/${f.replaceAll("\\", "/")}`);
    check("every module of Cinder's is known, on the desktop and on a phone", files.flatMap(f => [f, f.slice(3)].filter(name => at(`    at f (${name}:12:3)`)[0] !== `at ${f}:12`)), []);
    check("and nothing that is gone", at(...["js/@api/Gone.js", "js/index.js", "@webpack/other.js"].map(f => `    at f (${f}:1:1)`)), []);
    check("how the engines write it", at("    at start (js/cinder/rest.js:5:7)", "    at js/cinder/rest.js:6", "    at async get (js/cinder/rest.js:7:1)", "    at Object.a.b [as c] (js/cinder/rest.js:8:1)"), [5, 6, 7, 8].map(n => `at js/cinder/rest.js:${n}`));
    check("a text that looks like a place, and names that somebody wrote", at("Error: SECRET", "    at SECRET", "    at SECRET words", "    at SECRET (SECRET.js:1:2)", "    at https://x/SECRET:1:2", "  at SECRET js/cinder.js", "    at SECRET (js/cinder/rest.js:9:1)", "    at js/cinder/rest.js:SECRET"),
        ["at js/cinder/rest.js:9"]);
    check("the same in the error's own text", line("error", "x", new Error("a\n    at SECRET (SECRET.js:1:2)\n    at SECRET words")).includes("SECRET"), false);
    const [{ default: Mine }] = await bundle([{ ts: 'import definePlugin from "@utils/types"; export default definePlugin({ name: "Mine", description: "d", authors: [], start() { throw new Error("SECRET"); } });' }]);
    log.length = 0;
    C.sync();
    ok("a plugin's own file is known once it is defined", Mine.cinderFailed && /^error Mine start: Error\n    at bundle\.mjs:\d+/.test(log[0]), log[0]);
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 0;
    const plugin = C.definePlugin({ name: "Nowhere", description: "d", authors: [] });
    Error.stackTraceLimit = limit;
    check("one that is defined where no place is known is defined all the same", plugin.name, "Nowhere");
    // ---- what can't be read ----
    const trap = get => new Proxy(new Error("SECRET"), { get, getPrototypeOf: () => { throw new Error("SECRET"); } });
    const odd = [Object.defineProperty(new Error("SECRET"), "status", { get() { throw e; } }), Object.defineProperty(new Error("SECRET"), "stack", { get() { throw e; } }), Object.assign(new Error("SECRET"), { body: Object.defineProperty({}, "code", { get() { throw e; } }) }),
        Object.assign(new Error("SECRET"), { stack: { toString() { throw e; } }, name: { toString() { throw e; } }, message: 5 }), trap(() => { throw e; }), trap(() => trap(() => { throw e; })),
        { get status() { throw e; } }, { toJSON() { throw e; }, toString() { throw e; } }, Object.create(null), Symbol("SECRET"), () => "SECRET", 5n];
    ok("reading it never breaks anything, at any level", ["error", "warn", "info", "log", "debug"].every(level => odd.every(v => { log.length = 0; console[level]("x", v); return log.length === 1 && log[0].startsWith(`${level} x`); })));
    ok("nor says anything, where something has gone wrong", odd.every(v => !line("error", "x", v).includes("SECRET")), odd.map(v => line("error", "x", v)).join(" | "));
    let reads = 0;
    check("read once", line("warn", "x", { get status() { return reads++ ? "SECRET" : 500; } }), "warn x (an answer, status 500)");
    // The engine's own sentences: QuickJS's, and those of other engines. In fixed words, without the name.
    const reason = (E, text) => line("error", "x", new E(text)).split("\n")[0];
    const says = [[TypeError, "cannot read property 'SECRET' of undefined", "cannot read property of undefined"], [TypeError, "Cannot read properties of null (reading 'SECRET')", "cannot read property of null"],
        [TypeError, "cannot set property 'SECRET' of null", "cannot set property of null"], [TypeError, "not a function", "not a function"], [TypeError, "SECRET.map is not a function", "not a function"],
        [ReferenceError, "'SECRET' is not defined", "is not defined"], [ReferenceError, "SECRET is not initialized", "used before it was made"], [TypeError, "'SECRET' is read-only", "is read-only"], [TypeError, "value is not iterable", "is not iterable"],
        [SyntaxError, "unexpected token: 'SECRET'", "invalid JSON"], [SyntaxError, "Unexpected token S in JSON at position 0", "invalid JSON"], [SyntaxError, "Invalid regular expression: /SECRET(/: Unterminated group", "invalid regular expression"],
        [RangeError, "Maximum call stack size exceeded", "too much recursion"], [TypeError, "circular reference", "refers to itself"], [RangeError, "Invalid time value", "invalid date"]];
    check("why, in the engine's words", says.map(([E, text]) => reason(E, text)), says.map(([E, , words]) => `error x ${E.name}, ${words}`));
    check("what isn't on the list, and what isn't the engine's", [reason(TypeError, "SECRET words"), reason(Error, "SECRET is not a function"), reason(Error, "out of memory")], ["error x TypeError", "error x Error", "error x Error"]);
    let real;
    try { JSON.parse("SECRET {"); } catch (x) { real = x; }
    ok("a real one", line("error", "x", real).startsWith("error x SyntaxError, invalid JSON") && !log[0].includes("SECRET"), log[0]);
    check("numbers stay, and what a plugin's author writes while trying something out", [line("error", "x", 5, true, null, ""), line("info", "x", "word", { a: 1 })], ["error x 5 true null ", 'info x word {"a":1}']);
    // One list for this and for core/log_clean.h. The cases with "written" are for the last step only: that one cleans
    // every line from here once more.
    const cases = JSON.parse(fs.readFileSync(path.join(R, "test/log_cases.json"), "utf8")).filter(c => !c.written).map(c => [c.in, c.out]);
    cases.push(["name.123456789012345678 took 0.12345678901234567 ms", "name.:id took 0.12345678901234567 ms"]);
    check("ids and addresses, whoever writes them", cases.map(([text]) => line("info", text)), cases.map(([, out]) => `info ${out}`));
    const { Logger } = globalThis.shims;
    log.length = 0;
    new Logger("P").error("it failed:", e, "SECRET");
    new Logger("P").warn(e);
    ok("the same through a Logger", /^error \[P\] it failed: TypeError, status 404/.test(log[0]) && log[0].endsWith("(a text)") && /^warn \[P\] TypeError/.test(log[1]) && !log.join().includes("SECRET"), log.join());
}
// Whatever is said about SECRET stays out of the log, and something is logged.
const quiet = (what, how = /./) => { ok(what, !log.some(l => /SECRET|\d{17}/.test(l)) && log.some(l => how.test(l)), log.join(" | ").slice(0, 400)); log.length = 0; };

// ---- Translate: a message that can't be translated ----
Translate.settings.store.autoTranslate = true;
for (const [service, key] of [["google"], ["deepl", "deeplApiKey"], ["kagi", "kagiSession"]]) {
    Translate.settings.store.service = service;
    if (key) Translate.settings.store[key] = "key";
    const broken = 'SECRET {"translations": SECRET';
    for (const [what, answer] of [["an error", async () => ({ ok: false, status: 500, statusText: "SECRET", text: async () => "SECRET", json: async () => ({ text: "SECRET" }) })],
        ["no network, and the system says what was asked", async url => { throw new TypeError(`error sending request for url (${url}) SECRET`); }],
        ["an answer that is broken", async () => ({ ok: true, status: 200, statusText: "", text: async () => broken, json: async () => JSON.parse(broken) })],
        ["an answer that is something else", async () => ({ ok: true, status: 200, statusText: "", text: async () => '["SECRET"]', json: async () => ["SECRET"] })],
        ["a thrown text", async () => { throw "SECRET"; }]]) {
        globalThis.fetch = answer;
        log.length = 0;
        C.http("req:POST /channels/:id/messages", `/channels/${ID}/messages`, 0, JSON.stringify({ content: "SECRET plans" }));
        await settle();
        quiet(`Translate with ${service}: ${what}`, /listener/i);
    }
}
Translate.settings.store.autoTranslate = false;
for (const service of ["google", "deepl", "kagi"]) {
    Translate.settings.store.service = service;
    const said = [];
    for (const answer of ['SECRET {"', '"SECRET"', "null", '["SECRET"]', '{"translations":"SECRET","translation":{"SECRET":1}}', '{"translations":[{"text":["SECRET"]}]}', '{"translations":[]}', "<html>SECRET</html>"]) {
        globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => answer, json: async () => JSON.parse(answer) });
        const e = await Translate.translate("received", "SECRET").then(() => ({ message: "fine" }), x => x);
        said.push(...new Set([e.message, String(e.stack ?? "").includes("SECRET")]));
    }
    check(`${service}: an answer that can't be read is only that, for whoever catches it`, [...new Set(said)], ["The answer of the translation service wasn't readable", false]);
}

// ---- GifProviderSwitcher: a search ----
globalThis.fetch = async url => { throw new TypeError(`error sending request for url (${url}) SECRET`); };
C.http("res:GET /gifs/trending-gifs", "/gifs/trending-gifs?q=SECRET", 200, "[]");
await settle();
quiet("GifProviderSwitcher: offline", /can't be reached/);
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
// If it is harmless, like the name of a plugin or of one of the two scrobblers, it goes on the list.
const PRIVATE = /\b(message|reason|stack|statusText|error|err|e|\w*([uU]rl|[cC]ontent|[tT]ext|[nN]ame|[fF]ind|Id)|label|topic|query|path|id|key|title|body|details|tags?)\b(?!\s*\()/;
{   // ---- an error that nobody caught, as core/js.cpp logs it: its kind, a known reason and places, never its text ----
    const thrown = (code, filename) => { try { vm.runInThisContext(code, { filename }); } catch (e) { return e; } };
    const error = (Kind, text, stack = "") => Object.assign(new Kind(text), { stack });
    const text = (e, loading = false) => C.errorText(e, loading);
    check("a place in a user plugin, by its number", text(thrown("null.x", "user plugin 3 of 5")).split("\n")[1], "    at user plugin 3 of 5:1");
    check("... and in a file it imports", text(error(TypeError, "not a function", "    at f (user plugin 3 of 5, file 2:12:4)\n    at alice(mine.js:3:1)\n    at C:/Users/you/alice.js:1")),
        "TypeError, not a function\n    at user plugin 3 of 5, file 2:12");
    check("code that can't be read", text(error(SyntaxError, "unexpected token 'alice'"), true), "SyntaxError, not JavaScript, or an import of something that isn't there");
    check("... after loading it is data", text(error(SyntaxError, "unexpected token 'alice'")), "SyntaxError, invalid JSON");
    check("an import that is a path", text(error(ReferenceError, "Cinder has no module 'C:/Users/you/alice.js'"), true), "ReferenceError, it imports a module that Cinder doesn't have (docs/writing-plugins.md lists what there is; tools/check-plugin.mjs names it)");
    check("... or looks like one of Cinder's", text(error(ReferenceError, "Cinder has no module 'js/@alice/x.js'"), true), "ReferenceError, it imports a module that Cinder doesn't have (docs/writing-plugins.md lists what there is; tools/check-plugin.mjs names it)");
    check("one of Cinder's that isn't there", text(error(ReferenceError, "Cinder has no module 'js/@api/Themes.js'"), true), "ReferenceError, Cinder has no module @api/Themes (docs/writing-plugins.md lists what there is; tools/check-plugin.mjs names it)");
    check("... by a name nobody knows", ["js/@utils/alice.js", "js/@api/Themes/alice.js", "js/cinder/alice.js", "@webpack/common/alice"].map(m => text(error(ReferenceError, `Cinder has no module '${m}'`), true)).filter(t => t !== "ReferenceError, it imports a module that Cinder doesn't have (docs/writing-plugins.md lists what there is; tools/check-plugin.mjs names it)"), []);
    check("something that a module of Cinder's doesn't have", text(error(SyntaxError, "Could not find export 'sleepy' in module 'js/@utils/misc.js'"), true), "SyntaxError, @utils/misc has no export sleepy (docs/writing-plugins.md lists what there is; tools/check-plugin.mjs names it)");
    check("... of another file, or said by a plugin later", [text(error(SyntaxError, "Could not find export 'alice' in module 'C:/Users/you/alice.js'"), true), text(error(SyntaxError, "Could not find export 'alice' in module 'js/@utils/misc.js'"))],
        ["SyntaxError, not JavaScript, or an import of something that isn't there", "SyntaxError, invalid JSON"]);
    let own; try { C.definePlugin({}); } catch (e) { own = e; }
    check("Cinder's own words to an author", text(own).split("\n")[0], "Error, definePlugin: name required");
    own.message = "alice wrote this";
    check("... are the ones it was made with", text(own).split("\n")[0], "Error, definePlugin: name required");
    check("a file that can't be read", text(error(ReferenceError, "cannot read module user plugin 1 of 2, file 2"), true), "ReferenceError, a file that it imports can't be read (Cinder only finds what is named in quotes, \"./x.js\")");
    check("a plugin's own text", text(error(Error, "alice wrote https://example.com/alice")), "Error");
    check("what is no error", [text("alice"), text({ alice: 1 }), text(undefined)].filter(t => /alice/.test(t)), []);
}

const HARMLESS = ["p.name", "e?.body?.code", "name", "pluginName", "JSON.stringify(navId)", "scrobbler.name",
    "protects(name)",   // a plugin's own words for what it protects ("the names of your files")
    "n.cinderId"];   // Cinder's own running number for a notice
// The route a plugin asked for, with ":id" in the place of ids.
const ROUTES = ["js/cinder.js key", "js/cinder.js job.key",
    "js/cinder.js message"];   // (tellFields: the name of a field of the plugin or of one of its settings, and fixed words)
const values = call => {
    const inside = [...call.matchAll(/\$\{((?:[^{}]|\{[^{}]*\})*)\}/g)].map(m => m[1]);
    // What is left without its fixed texts: the other arguments. An error alone is fine there: see errorWords in cinder.js.
    const others = call.replace(/`(?:[^`\\]|\\.)*`|"(?:[^"\\]|\\.)*"/g, "").split(",").filter(v => !/^\s*(e|err|error)\s*$/.test(v));
    return [...inside, ...others].map(v => v.trim().replace(/\s*\?\?$/, ""));
};
const found = [];
for (const dir of ["plugins", "js"]) for (const file of fs.readdirSync(path.join(R, dir), { recursive: true })) {
    if (!/\.(tsx?|js)$/.test(file)) continue;
    const source = fs.readFileSync(path.join(R, dir, file), "utf8");
    for (const m of source.matchAll(/(?:\bconsole|[lL]ogger|\bnew Logger\("\w+"\)|\bN)\??\.(?:log|info|warn|error|debug)\(/g)) {
        let end = m.index + m[0].length, depth = 1;
        const from = end;
        for (; depth && end < source.length; end++) depth += (source[end] === "(") - (source[end] === ")");
        for (const v of values(source.slice(from, end - 1))) if (PRIVATE.test(v) && !HARMLESS.includes(v) && !ROUTES.includes(`${dir}/${file} ${v}`) && !/^[\w.]+\.length( - [\w.]+\.length)?$/.test(v)) found.push(`${dir}/${file}:${source.slice(0, from).split("\n").length} ${v}`);
    }
}
check("no log line has a name, an id, a link or a text in it", found, []);
done();
