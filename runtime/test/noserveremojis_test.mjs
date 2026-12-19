// Node test: NoServerEmojis. The rows are removed natively (plugins/noServerEmojis/native.cpp, after
// the autocomplete's search, freed with Phoenix's own row drop); this checks the plugin's side:
// Vencord's definition and setting, and the selected server's emoji ids it sends the native side
// for "currentServer" (none in DMs), kept current on channel switches and emoji updates, cleared
// when it stops. Run: node runtime/test/noserveremojis_test.mjs (needs npm install in runtime/tools).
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
const ALL = { 100: ["501", "502"], 200: ["601"] };

flux("READY", {
    session_id: "s", user: { id: "1", username: "me" },
    guilds: [
        { id: "100", name: "a", emojis: [{ id: "501", name: "blob" }, { id: "502", name: "cat" }], channels: [{ id: "110", type: 0 }] },
        { id: "200", name: "b", emojis: [{ id: "601", name: "dog" }], channels: [{ id: "210", type: 0 }] },
    ],
    private_channels: [{ id: "900", type: 1, recipient_ids: ["2"] }],
});
C.sync();

check("Vencord's definition", [Plugin.name, Plugin.description, Plugin.authors.map(a => a.name), Plugin.tags],
    ["NoServerEmojis", "Do not show server emojis in the autocomplete menu.", ["UlyssesZhan"], ["Emotes", "Servers"]]);
const opt = Plugin.settings.def.shownEmojis;
check("Vencord's setting: default onlyUnicode, three choices", [opt.default, opt.options.map(o => o.value)], ["onlyUnicode", ["onlyUnicode", "currentServer", "all"]]);
check("the native side reads the setting by the same name", Plugin.settings.store.shownEmojis, "onlyUnicode");

check("started with nothing selected: every server's emoji, none selected", last(), { selected: null, guilds: ALL });
C.paneChannel("110");
check("a server channel: only the selected server is sent", last(), { selected: "100" });
C.paneChannel("210");
check("another server: selected follows", last().selected, "200");
flux("GUILD_EMOJIS_UPDATE", { guild_id: "200", emojis: [{ id: "601" }, { id: "602" }] });
check("a server's emoji change: every server sent again", [last().selected, last().guilds["200"], last().guilds["100"]], ["200", ["601", "602"], ["501", "502"]]);
C.paneChannel("900");
check("a DM: no selected server (the native side then hides every server emoji, as Vencord with no guild)", last().selected, null);

enabled = false;
C.sync();
check("stopped: cleared", last(), { selected: null, guilds: {} });

const native = fs.readFileSync(path.join(R, "plugins/noServerEmojis/native.cpp"), "utf8");
const decls = fs.readFileSync(path.join(R, "../patcher/cinder_symbols.py"), "utf8");
check("native side keyed to the plugin, its setting and its helper",
    [/static NativePatch reg\{"NoServerEmojis", start, true\}/.test(native), /cinder_plugin_enabled\("NoServerEmojis", false\)/.test(native),
     /cinder_setting\("NoServerEmojis", "shownEmojis"\)/.test(native), /NativeHelper h\{"NoServerEmojis", "setGuilds"/.test(native)],
    [true, true, true, true]);
for (const sym of ["emoji_search", "emoji_rows_drop"])
    check(`${sym}: looked up by the plugin and declared for the patcher`,
        [native.includes(`cinder_symbol_opt("${sym}")`), decls.includes(`("${sym}", "w", "")`)], [true, true]);
check("rows of another shape: still cut to the limit", /if \(!read_rows\(ptr, len, kinds\.data\(\), ids\.data\(\)\)\) return truncate\(v, len, ptr, limit\);/.test(native), true);
check("a channel switch keeps the servers' emoji (setGuilds without guilds)", /if \(has_guilds\) g_guilds\.emojis = std::move\(emojis\);/.test(native), true);
check("the search runs without its row limit, then the filter applies it", /g_orig\(a1, a2, a3, a4, a5, a6, a7, a8, a9, 0, a11, a12\);\s+filter\(\(RVec\*\)a1, shown, a3, \(size_t\)a10\)/.test(native), true);
check("removed rows: the Vec shrinks, then Phoenix's drop frees them", /v->len = len - count;\s+g_drop\(first, count\)/.test(native), true);
// The row logic itself runs in test/noserveremojis_filter_test.cpp (filter.h on made-up rows).

done();
