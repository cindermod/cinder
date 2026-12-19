// Node test: NoBlockedMessages through the real cinder.js and stores. Blocked users' messages (and
// ignored users', by default) are taken out of history pages Phoenix loads over HTTP (logged for a
// full page, which then comes back short), and out of the gateway as they arrive when
// "ignoreMessages" is on.
// Run: node runtime/test/noblockedmessages_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-noblocked-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export { default as Plugin } from ${JSON.stringify(path.join(R, "plugins/noBlockedMessages/index.ts"))};\n`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

const stored = new Map(), logs = [];
globalThis.__native = new Proxy({
    now: () => 1000, pluginEnabled: () => true, log: (lvl, msg) => logs.push(String(msg)),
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

// Me ("1"); "5" blocked, "6" ignored, "7" a friend.
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" },
    relationships: [{ id: "5", type: 2 }, { id: "6", type: 0, user_ignored: true }, { id: "7", type: 1 }],
    guilds: [], private_channels: [],
} }));
const m = (id, author) => ({ id, channel_id: "c1", type: 0, content: `m${id}`, author: { id: author, username: `u${author}` } });
// A history page, newest first, as Discord sends it: what Phoenix gets ("same" when untouched).
const page = (msgs, limit = 50) => {
    const r = C.http("res:GET /channels/:id/messages", `/channels/c1/messages?limit=${limit}`, 200, JSON.stringify(msgs));
    return r ? JSON.parse(r).map(x => x.id) : "same";
};
const live = author => C.intercept("MESSAGE_CREATE", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", d: m("900", author) })) || "kept";

check("history: blocked and ignored users' messages taken out, the rest in order",
    page([m("106", "7"), m("105", "5"), m("104", "1"), m("103", "6"), m("102", "5"), m("101", "7")]), ["106", "104", "101"]);
const full = Array.from({ length: 50 }, (_, i) => m(String(200 + i), i % 10 === 3 ? "5" : "7"));
const notBlocked = list => list.filter(x => x.author.id !== "5").map(x => x.id);
const fullLogs = () => logs.filter(l => /filtered \d+ from a full page/.test(l));
check("history: a full page is filtered too, and that is logged (a short page may end scrolling up)",
    [page(full), fullLogs()], [notBlocked(full), ["[NoBlockedMessages] filtered 5 from a full page"]]);
logs.length = 0;
check("history: full means as many as asked for (no log for a short page)", [page(full.slice(0, 10), 11), fullLogs().length, page(full.slice(0, 10), 10), fullLogs().length],
    [notBlocked(full.slice(0, 10)), 0, notBlocked(full.slice(0, 10)), 1]);
logs.length = 0;
C.http("res:GET /channels/:id/messages", "/channels/c1/messages", 200, JSON.stringify(full));
check("history: no limit in the path: Discord's 50", fullLogs().length, 1);
check("history: nothing to take out: untouched", page([m("102", "7"), m("101", "1")]), "same");
check("history: a page of only blocked messages comes back empty", page([m("102", "5"), m("101", "5")]), []);
check("history: an error body is left alone", C.http("res:GET /channels/:id/messages", "/channels/c1/messages", 403, JSON.stringify({ message: "Missing Access", code: 50001 })), "");
check("live: blocked and ignored dropped (ignoreMessages on, Cinder's default)", [live("5"), live("6"), live("7")], ["DROP", "DROP", "kept"]);
check("shouldIgnoreMessage, as Vencord's (QuickReply uses it)", [Plugin.shouldIgnoreMessage(m("1", "5")), Plugin.shouldIgnoreMessage(m("1", "7")), Plugin.shouldIgnoreMessage({})], [true, false, false]);

// ---- older pages asked for at twice their size, given back at the size asked for
const query = p => C.http("query:GET /channels/:id/messages", p, 0, "");
check("older pages: limit doubled (before, or the newest page)", [query("/channels/c1/messages?limit=50&before=99"), query("/channels/c1/messages?limit=50"), query("/channels/c1/messages?limit=30")],
    ["limit=100", "limit=100", "limit=60"]);
check("never past Discord's 100; no limit key: left alone", [query("/channels/c1/messages?limit=80"), query("/channels/c1/messages?limit=100"), query("/channels/c1/messages")],
    ["limit=100", "", ""]);
check("pages after or around a message: left alone", [query("/channels/c1/messages?limit=50&after=5"), query("/channels/c1/messages?limit=50&around=5")], ["", ""]);
const big = Array.from({ length: 100 }, (_, i) => m(String(1000 - i), i % 10 === 3 ? "5" : "7"));   // newest first, 10 blocked
logs.length = 0;
const back = C.http("res:GET /channels/:id/messages", "/channels/c1/messages?limit=50&before=1001", 200, JSON.stringify(big));
check("a doubled page comes back full: the newest 50 not blocked, in order",
    JSON.parse(back).map(x => x.id), notBlocked(big).slice(0, 50));
check("and nothing logged (not short)", fullLogs().length, 0);
const after = C.http("res:GET /channels/:id/messages", "/channels/c1/messages?limit=50&after=5", 200, JSON.stringify(big));
check("an after page is only filtered, not cut", JSON.parse(after).length, 90);
const mostlyBlocked = Array.from({ length: 100 }, (_, i) => m(String(2000 - i), i % 4 ? "5" : "7"));
logs.length = 0;
check("more than half blocked: short, and logged", [JSON.parse(C.http("res:GET /channels/:id/messages", "/channels/c1/messages?limit=50", 200, JSON.stringify(mostlyBlocked))).length, fullLogs().length], [25, 1]);

Plugin.settings.store.applyToIgnoredUsers = false;
check("ignored users kept when \"apply to ignored\" is off, blocked still out",
    [page([m("103", "6"), m("102", "5"), m("101", "7")]), live("6"), live("5")], [["103", "101"], "kept", "DROP"]);
Plugin.settings.store.ignoreMessages = false;
check("ignoreMessages off: live messages kept, history still filtered (Vencord always hides them)", [live("5"), page([m("102", "5"), m("101", "7")])], ["kept", ["101"]]);

// nobody blocked or ignored: pages at the size Phoenix asks for
C.flux("RELATIONSHIP_REMOVE", JSON.stringify({ op: 0, t: "RELATIONSHIP_REMOVE", d: { id: "5", type: 2 } }));
check("nobody blocked (ignored ones don't count with the setting off): no doubling", query("/channels/c1/messages?limit=50"), "");
Plugin.settings.store.applyToIgnoredUsers = true;
check("an ignored user counts again with the setting on", query("/channels/c1/messages?limit=50"), "limit=100");

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
