// Node test: NoServerEmojis. The rows are removed natively (plugins/noServerEmojis/native.cpp, after
// the autocomplete's search, freed with Phoenix's own row drop); this checks the plugin's side:
// Vencord's definition and setting, and what it sends the native side for "currentServer": each
// server's emoji ids and channels (to tell the server of the channel the search runs in) and the
// selected server, kept current one server at a time, cleared when it stops. Run: node runtime/test/noserveremojis_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
const sent = [];
let enabled = true;
const helpers = { setGuilds: g => { sent.push(g); return null; } };
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => enabled,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    nativeHelpers: p => p === "NoServerEmojis" ? JSON.stringify(Object.keys(helpers)) : "[]",
    nativeCall: (p, name, args) => JSON.stringify(helpers[name](...JSON.parse(args))),
});
const [{ default: Plugin }] = await bundle(["plugins/noServerEmojis/index.ts"]);
const flux = (type, d) => C.flux(type, JSON.stringify({ op: 0, t: type, d }));
const last = () => sent[sent.length - 1];
const ALL = { 100: { emojis: ["501", "502"], channels: ["110"] }, 200: { emojis: ["601"], channels: ["210"] } };

flux("READY", {
    session_id: "s", user: { id: "1", username: "me" },
    guilds: [
        { id: "100", name: "a", emojis: [{ id: "501", name: "blob" }, { id: "502", name: "cat" }], channels: [{ id: "110", type: 0 }] },
        { id: "200", name: "b", emojis: [{ id: "601", name: "dog" }], channels: [{ id: "210", type: 0 }] },
        { id: "300", name: "c", emojis: [], channels: [{ id: "310", type: 0 }] },
    ],
    private_channels: [{ id: "900", type: 1, recipient_ids: ["2"] }],
});
C.sync();

check("Vencord's definition", [Plugin.name, Plugin.description, Plugin.authors.map(a => a.name), Plugin.tags],
    ["NoServerEmojis", "Do not show server emojis in the autocomplete menu.", ["UlyssesZhan"], ["Emotes", "Servers"]]);
const opt = Plugin.settings.def.shownEmojis;
check("Vencord's setting: default onlyUnicode, three choices", [opt.default, opt.options.map(o => o.value)], ["onlyUnicode", ["onlyUnicode", "currentServer", "all"]]);
check("the native side reads the setting by the same name", Plugin.settings.store.shownEmojis, "onlyUnicode");

check("started: every server with emoji (and its channels), none selected, the rest dropped", last(), { selected: null, guilds: ALL, replace: true });
C.paneChannel("110");
check("a server channel: only the selected server is sent", last(), { selected: "100" });
C.paneChannel("210");
check("another server: selected follows", last().selected, "200");
flux("GUILD_EMOJIS_UPDATE", { guild_id: "200", emojis: [{ id: "601" }, { id: "602" }] });
check("a server's emoji change: only that server again", last(), { guilds: { 200: { emojis: ["601", "602"], channels: ["210"] } } });
flux("CHANNEL_CREATE", { id: "211", type: 0, guild_id: "200", name: "new" });
check("a new channel: its server again, with it", last().guilds["200"].channels.sort(), ["210", "211"]);
flux("CHANNEL_DELETE", { id: "211", type: 0, guild_id: "200" });
check("a deleted channel: its server again, without it", last().guilds["200"].channels, ["210"]);
flux("GUILD_CREATE", { id: "400", name: "d", emojis: [{ id: "701", name: "fox" }], channels: [{ id: "410", type: 0 }] });
check("a joined server: only that one is sent", last(), { guilds: { 400: { emojis: ["701"], channels: ["410"] } } });
flux("GUILD_DELETE", { id: "400" });
check("a left server: taken out", last(), { guilds: { 400: null } });
// 2.0.101989: the guild being viewed comes as INITIAL_GUILD (where it was a GUILD_CREATE).
flux("INITIAL_GUILD", { id: "500", name: "e", emojis: [{ id: "801", name: "owl" }], channels: [{ id: "510", type: 0 }] });
check("the server sent as INITIAL_GUILD: sent like a joined one", last(), { guilds: { 500: { emojis: ["801"], channels: ["510"] } } });
const n = sent.length;
flux("GUILD_DELETE", { id: "100", unavailable: true });
check("a server going unavailable (outage) is kept", sent.length, n);
// The pane can open a cached thread before the server identifies its channels. No second
// CHANNEL_SELECT follows if the user stays in that thread.
for (const [type, id, d] of [
    ["THREAD_LIST_SYNC", "710", { guild_id: "100", threads: [{ id: "710", type: 11, parent_id: "110" }, { id: "711", type: 11, parent_id: "110" }] }],
    ["THREAD_UPDATE", "712", { id: "712", guild_id: "100", type: 11, parent_id: "110" }],
    ["CHANNEL_UPDATE", "713", { id: "713", guild_id: "100", type: 0 }],
]) {
    C.paneChannel(id);
    const before = sent.length;
    flux(type, d);
    C.paneChannel(id);
    const patch = sent[before];
    check(`${type}: map the open channel as soon as its server arrives`,
        [sent.length - before, Object.keys(patch?.guilds ?? {}), patch?.guilds?.["100"]?.channels.includes(id)], [1, ["100"], true]);
    if (type === "THREAD_LIST_SYNC")
        check("a thread list maps the other thread in the same update", patch?.guilds?.["100"]?.channels.includes("711"), true);
}
const alreadyMapped = sent.length;
flux("THREAD_LIST_SYNC", { guild_id: "100", threads: [{ id: "711", type: 11 }] });
flux("CHANNEL_UPDATE", { id: "713", guild_id: "100", name: "renamed", type: 0 });
flux("THREAD_UPDATE", { id: "712", guild_id: "100", type: 11, thread_metadata: { archived: true } });
flux("THREAD_LIST_SYNC", { guild_id: "100", threads: [] });
flux("THREAD_LIST_SYNC", { guild_id: "300", threads: [{ id: "315", type: 11 }] });
flux("CHANNEL_UPDATE", { id: "900", type: 1 });
check("known threads, metadata, servers without emoji and DMs need no new snapshot", sent.length, alreadyMapped);
flux("THREAD_DELETE", { id: "712", guild_id: "100", type: 11 });
check("a deleted thread is forgotten", last().guilds?.["100"]?.channels.includes("712"), false);
flux("THREAD_UPDATE", { id: "712", guild_id: "100", type: 11, parent_id: "110" });
check("a thread learned again is mapped again", last().guilds?.["100"]?.channels.includes("712"), true);
C.paneChannel("900");
check("a DM: no selected server (the native side then hides every server emoji, as Vencord with no guild)", last(), { selected: null });

enabled = false;
C.sync();
check("stopped: cleared", last(), { selected: null, guilds: {}, replace: true });

const native = fs.readFileSync(path.join(R, "plugins/noServerEmojis/native.cpp"), "utf8");
const decls = fs.readFileSync(path.join(R, "../patcher/cinder_symbols.py"), "utf8");
check("native side keyed to the plugin, its setting and its helper",
    [/static NativePatch reg\{"NoServerEmojis", start, true\}/.test(native), /cinder_plugin_enabled\("NoServerEmojis", false\)/.test(native),
     /cinder_setting\("NoServerEmojis", "shownEmojis"\)/.test(native), /NativeHelper h\{"NoServerEmojis", "setGuilds"/.test(native)],
    [true, true, true, true]);
for (const [sym, where] of [["emoji_search", "wl"], ["emoji_search_scoped", "w"], ["emoji_rows_drop", "wl"]])   // (Linux has the first search alone)
    check(`${sym}: looked up by the plugin and declared for the patcher`,
        [native.includes(`cinder_symbol_opt("${sym}")`), decls.includes(`("${sym}", "${where}", "")`)], [true, true]);
check("rows of another shape: still cut to the limit", /if \(!read_rows\(ptr, len, kinds\.data\(\), ids\.data\(\)\)\) return truncate\(v, len, ptr, limit\);/.test(native), true);
check("currentServer: the search's 3rd argument (its channel) picks the server", /filter\(\(RVec\*\)a1, shown, a3,/.test(native) && /nse::current\(g_guilds, channel\)/.test(native), true);
check("the search runs without its row limit, then the filter applies it", /g_orig\(a1, a2, a3, a4, a5, a6, a7, a8, a9, 0, a11, a12\);\s+filter\(\(RVec\*\)a1, shown, a3, \(size_t\)a10\)/.test(native), true);
check("2.0.102335's search: a server's is left alone, the channel is its 4th argument and the limit its 11th",
    /\(a3 & 1\) \|\| [^;]+ return g_scoped_orig\(PASS13\);/.test(native)
        && /g_scoped_orig\(a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, 0, a12, a13\);\s+filter\(\(RVec\*\)a1, shown, a4, \(size_t\)a11\)/.test(native), true);
check("removed rows: the Vec shrinks, then Phoenix's drop frees them", /v->len = len - count;\s+g_drop\(first, count\)/.test(native), true);
// The row logic itself runs in test/noserveremojis_filter_test.cpp (filter.h on made-up rows).

done();
