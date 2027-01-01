// Node test: a page of messages and the plugins that look at it (js/cinder.js httpBody, copyFor, commit and restOfPage).
// Cinder's own plugins share one copy of it as long as they change nothing, one that fails leaves nothing half done, and when
// the time is up, what had finished counts and the rest follows.
// Run: node runtime/test/page_test.mjs (needs npm install in runtime/tools).
import { readdirSync, readFileSync } from "node:fs";
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const { URLSearchParams } = await import("../js/cinder/url.js");
globalThis.URLSearchParams = URLSearchParams;
const KEY = "res:GET /channels/:id/messages", stored = new Map(), told = [];
let now = 1000, sent = "", cutBefore = null;
const C = bootCinder({
    now: () => now, pluginEnabled: () => true, settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => { stored.set(`${p}.${k}`, v); return true; },
    hostInfo: () => JSON.stringify({ contract: 1, platform: "linux", client: "phoenix", arch: "x64" }), runJobs() { }, waitIO: ms => { now += ms || 1; return false; },
    inject: f => { told.push(JSON.parse(f)); return true; },
    // (the core keeps what this says for a call that is cut off; here a cut is an error from it, before a handler)
    httpFallback: t => { sent = String(t); if (cutBefore?.()) throw new Error("cut off"); },
}, { allowErrors: /: Error\b|took too long/ });

const P = globalThis.pg = { runs: [], saw: {}, read: {}, act: {} };
const own = (name, user) => `definePlugin({ name: "${name}", description: "d", authors: [], httpResponse: { "GET /channels/:id/messages"(body, req) {
    const P = globalThis.pg; P.runs.push("${name}"); P.saw["${name}"] = body; P.read["${name}"] = Array.isArray(body) ? body.slice(0, 2).map(m => m.content) : null; return P.act["${name}"]?.(body, req); } } })`;
const source = names => `import definePlugin from "@utils/types";\n${names.map(n => `export const ${n} = ${own(n)};`).join("\n")}`;
const NAMES = ["A", "B", "C", "D", "E", "F", "G", "H"];
const [, { MessageStore }] = await bundle([{ ts: source(NAMES) }, "cinder/stores"], { imports: BOOT_IMPORTS });
C.sync();
C.flux("READY", JSON.stringify({ d: { user: { id: "1", username: "me" }, guilds: [] } }));

let first = 0;
// A hundred messages, written the way Discord does: letters outside ASCII as \u....
const page = () => {
    first += 1000;
    const list = Array.from({ length: 100 }, (_, i) => ({ id: String(900000 + first - i), channel_id: "5", content: `message ${i} é`, edited_timestamp: null, author: { id: "2", username: "ann" },
        attachments: [], embeds: [{ type: "rich", title: "x".repeat(300) }], mentions: [], reactions: [{ count: 1, emoji: { name: "x" } }] }));
    return { list, text: JSON.stringify(list).replace(/é/g, "\\u00e9") };
};
const run = (p, path = "/channels/5/messages?limit=100", asked = "") => { P.runs.length = 0; return C.http(KEY, path, 200, p.text, asked); };
const contents = text => JSON.parse(text).slice(0, 2).map(m => m.content);

// How often the whole page is read from text, and made text.
const work = fn => {
    const { parse, stringify } = JSON, n = { read: 0, written: 0 };
    JSON.parse = (t, ...a) => { if (typeof t === "string" && t.length > 20000) n.read++; return parse(t, ...a); };
    JSON.stringify = (v, ...a) => { const t = stringify(v, ...a); if (t?.length > 20000) n.written++; return t; };
    try { fn(); } finally { Object.assign(JSON, { parse, stringify }); }
    return [n.read, n.written];
};
let out, p = page();
check("nothing changed: read once for the 8 plugins and once for the stores, never written", work(() => { out = run(p); }), [2, 0]);
check("... and it goes on as it came", [out, sent], ["", ""]);
check("... every plugin saw it, in order", P.runs, NAMES);
ok("... the same copy", NAMES.every(n => P.saw[n] === P.saw.A));
check("... the stores have it", [MessageStore.getMessage("5", p.list[0].id)?.content, P.saw.A[0].author.globalName], ["message 0 é", undefined]);

P.act.B = b => { b[0].content = "B"; return b; };
P.act.F = b => { b[1].content = b[0].content + "F"; return b; };
p = page();
check("two plugins change it", contents(run(p)), ["B", "BF"]);
check("... each one after them sees it", [P.read.C, P.read.H], [["B", "message 1 é"], ["B", "BF"]]);
ok("... on a copy that isn't the changer's own", P.saw.C !== P.saw.B && P.saw.G !== P.saw.F);
check("... the stores too", MessageStore.getMessage("5", p.list[1].id)?.content, "BF");
P.act.F = b => { b[0].content = "message 0 é"; return b; };
check("changed and changed back: as it came", run(page()), "");
P.act.B = undefined; P.act.F = b => b;
check("returned, but the same: as it came", run(page()), "");

// One that fails halfway.
P.act.B = b => { b[0].content = "B"; return b; };
P.act.D = b => { b[1].content = "half"; b.length = 50; throw new Error("boom"); };
P.act.F = undefined;
out = run(page());
check("one fails halfway: nothing of it stays, the others' work does", [contents(out), JSON.parse(out).length, P.saw.E.length, P.read.E], [["B", "message 1 é"], 100, 100, ["B", "message 1 é"]]);
P.act.B = undefined;
check("... also when nobody changed anything before it", [run(page()), P.saw.H.length], ["", 100]);

// Cut off: before plugin number n (from 0) of a page; then the core calls httpRest until it is through.
const cut = (p, n, path, asked) => {
    let calls = 0;
    sent = "";
    cutBefore = () => P.runs.length === n;
    let threw = false;
    try { run(p, path, asked); } catch { threw = true; }
    cutBefore = null;
    C.afterInterrupt();
    const had = sent, before = [...P.runs];
    while (C.httpRest() === "more") if (++calls > 50) break;
    return { threw, had, before, calls };
};
const later = () => { told.length = 0; now += 1000; C.tick(); return told.map(f => [f.t, f.d.id, f.d.content]); };
P.act.D = undefined;
P.act.B = b => { b[0].content = "B"; return b; };
P.act.G = b => { b[2].content = "G"; return b.filter((_, i) => i !== 3); };
p = page();
let c = cut(p, 2);
check("cut off after two: what they did is kept", [c.threw, contents(c.had)], [true, ["B", "message 1 é"]]);
check("... the others follow, each once, in order", P.runs, NAMES);
check("... and see what the first ones did", P.read.H, ["B", "message 1 é"]);
check("... the stores have the whole result", [MessageStore.getMessage("5", p.list[2].id)?.content, MessageStore.getMessage("5", p.list[3].id)], ["G", undefined]);
check("... Discord is told what came out different, and only that", later(), [["MESSAGE_UPDATE", p.list[2].id, "G"], ["MESSAGE_DELETE", p.list[3].id, undefined]]);
check("... once", later(), []);

p = page();
cut(p, 2, "/channels/5/messages?limit=100", "/channels/5/messages?limit=2");
check("messages Discord didn't ask for: nothing said about them", later(), []);
p = page();
cut(p, 2, "/channels/5/messages?limit=100&after=1", "/channels/5/messages?limit=98&after=1");
check("... a page after a message: the last ones are its", later().map(t => t[1]), [p.list[2].id, p.list[3].id]);

p = page();
cut(p, 2);
C.flux("MESSAGE_UPDATE", JSON.stringify({ d: { id: p.list[2].id, channel_id: "5", content: "edited", edited_timestamp: "2027-01-01T00:00:00Z" } }));
check("edited meanwhile: the edit stays", later().map(t => t[0]), ["MESSAGE_DELETE"]);

p = page();
cut(p, 2);
C.flux("READY", JSON.stringify({ d: { user: { id: "77", username: "other" }, guilds: [] } }));
check("another account meanwhile: nothing", later(), []);
C.flux("READY", JSON.stringify({ d: { user: { id: "1", username: "me" }, guilds: [] } }));

// One that fails in the rest. (One that is too slow there: test/js_busy_test.cpp, in Cinder's own JS engine.)
P.act.G = b => { b[2].content = "G"; return b; };
p = page();
cutBefore = () => P.runs.length === 3;
try { run(p); } catch { }
cutBefore = null;
C.afterInterrupt();
P.act.D = () => { throw new Error("boom"); };
while (C.httpRest() === "more");
check("one that fails in the rest: the ones after it still run", [P.runs, MessageStore.getMessage("5", p.list[2].id)?.content], [NAMES, "G"]);
later();
P.act = {};

// The user's own plugins may keep what they get, and change it without a word: each has its own copy.
C.beginUser();
await bundle([{ ts: source(["U1", "U2"]) }], { imports: BOOT_IMPORTS });
C.endUser();
C.sync();
P.act.U1 = b => { b[0].content = "quiet"; };
check("a user's plugin changes it without returning it: counts", contents(run(page())), ["quiet", "message 1 é"]);
ok("... on a copy of its own", P.saw.U1 !== P.saw.H && P.saw.U2 !== P.saw.U1 && P.saw.H[0].content === "message 0 é");

// One of Cinder's whose files the user changed, all or one, comes the same way, under the name of Cinder's.
C.beginUser('{"D":"2.0.0"}');
await bundle([{ ts: `import definePlugin from "@utils/types";\nexport const D = ${own("D").replace("{ name:", '{ version: "2.0.0", name:')};` }], { imports: BOOT_IMPORTS });
C.endUser();
C.sync();
P.act = { D: b => { b[1].content = "changed quietly"; } };
check("Cinder's plugin with the user's files changes it without returning it: counts too", contents(run(page())), ["message 0 é", "changed quietly"]);
ok("... on a copy of its own, and the others see it", P.saw.D !== P.saw.C && P.saw.D !== P.saw.E && P.read.C[1] === "message 1 é" && P.read.E[1] === "changed quietly");
P.act = {};

// Sharing needs this: a plugin of Cinder's that changes an answer returns it. (Those that need more than an answer to change it,
// a hidden message or a keyword, have it in their own tests: what isn't returned doesn't come out there.)
const dir = new URL("../plugins/", import.meta.url);
const files = readdirSync(dir).flatMap(d => ["index.tsx", "index.ts"].filter(f => { try { return readFileSync(new URL(`${d}/${f}`, dir), "utf8").includes("httpResponse: {"); } catch { return false; } }).map(f => `plugins/${d}/${f}`));
ok("there are plugins with answers to look at", files.length > 15, files.length);
const bodies = [[{ id: "1", channel_id: "5", content: "a https://youtu.be/dQw4w9WgXcQ https://cdn.discordapp.com/emojis/1234567890123456789.webp?size=48&name=x", author: { id: "2", username: "ann", flags: 1 << 20, public_flags: 1 << 20 }, mentions: [], attachments: [{ id: "3", filename: "a.png", url: "https://x.test/a.png", flags: 0 }],
    embeds: [{ type: "video", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", title: "t", provider: { name: "YouTube" }, video: { url: "https://www.youtube.com/embed/dQw4w9WgXcQ" } }] }],
{ user: { id: "2", username: "ann", bio: "b" }, user_profile: { bio: "b", pronouns: "", theme_colors: [1, 2] }, guild_member_profile: { bio: "", theme_colors: null }, premium_type: 2, connected_accounts: [], badges: [],
    settings: "", messages: [[{ id: "1", channel_id: "5", content: "a", attachments: [], embeds: [] }]], items: [], user_sessions: [], attachments: [{ id: "0", upload_filename: "u/a.png" }] }];
const quiet = [], changes = new Set();
for (const file of files) {
    const mods = Object.values((await bundle([file], { imports: BOOT_IMPORTS }))[0]);
    for (const plugin of mods) for (const [route, fn] of Object.entries(plugin?.httpResponse ?? {})) for (const body of bodies) {
        const mine = JSON.parse(JSON.stringify(body));
        let r;
        try { r = fn.call(plugin, mine, { method: "GET", path: route.replace(/^\w+ /, "").replace(/:id/g, "5"), route, status: 200, askedPath: "" }); } catch { continue; }
        // (one that asks the network answers later, with the body: gifProviderSwitcher)
        if (r && typeof r.then !== "function") changes.add(plugin.name);
        if (r === undefined && JSON.stringify(mine) !== JSON.stringify(body)) quiet.push(`${plugin.name} ${route}`);
    }
}
check("each one returns what it changed", quiet, []);
ok("... and some did change it", changes.size >= 1, [...changes].join(", "));
done();
