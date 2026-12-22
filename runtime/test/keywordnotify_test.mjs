// Node test: KeywordNotify, which messages it adds you to the mentions of, and its settings.
// Run: node runtime/test/keywordnotify_test.mjs (needs tools/npm install).
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const slots = new Map();
let data = JSON.stringify({ VencordStore: { KeywordNotify_keywordEntries: [{ regex: "cinder|ph(oe)?nix", ignoreCase: true, whitelist: [], blacklist: ["muted"], listPriority: "BlackList" }] } });
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, dataLoad: () => data, dataSave: d => { data = d; return true; },
    uiSet: (slot, json) => slots.set(slot, json),
});
const [{ default: P, saveEntries, newEntry }, { renderAll }] = await bundle(["plugins/keywordNotify", "cinder/ui"], { imports: BOOT_IMPORTS });
C.sync();
await new Promise(r => setImmediate(r));

C.flux("READY", JSON.stringify({ d: { user: { id: "1", username: "me", global_name: "Me", discriminator: "0", avatar: null }, guilds: [{ id: "g", channels: [{ id: "c", type: 0 }] }] } }));
const post = (m, type = "MESSAGE_CREATE") => {
    const r = C.intercept(type, JSON.stringify({ op: 0, t: type, d: { id: "9", channel_id: "c", content: "", author: { id: "2" }, mentions: [], embeds: [], ...m } }));
    return r ? JSON.parse(r).d.mentions.map(u => u.id) : null;
};
check("a keyword: you are mentioned", post({ content: "I like Cinder" }), ["1"]);
check("no keyword: left alone, byte for byte", post({ content: "I like tea" }), null);
check("a whole user, as Discord sends them", JSON.parse(C.intercept("MESSAGE_CREATE", JSON.stringify({ d: { id: "9", channel_id: "c", content: "phnix", author: { id: "2" }, mentions: [{ id: "5" }] } }))).d.mentions,
    [{ id: "5" }, { id: "1", username: "me", discriminator: "0", global_name: "Me", avatar: null, public_flags: 0 }]);
check("mentioned already: left alone", post({ content: "cinder", mentions: [{ id: "1" }] }), null);
check("your own message: left alone", post({ content: "cinder", author: { id: "1" } }), null);
check("in an embed's title, text and fields", [{ title: "cinder" }, { description: "cinder" }, { fields: [{ name: "x", value: "cinder" }] }].map(e => post({ embeds: [e] })), [["1"], ["1"], ["1"]]);
check("bots, by default", [post({ content: "cinder", author: { id: "3", bot: true } })], [null]);
check("an edit that brings it in", post({ content: "cinder" }, "MESSAGE_UPDATE"), ["1"]);
check("an update without author or text", C.intercept("MESSAGE_UPDATE", JSON.stringify({ d: { id: "9", channel_id: "c", embeds: [{ title: "cinder" }] } })), "");
check("a channel on the never list", post({ content: "cinder", channel_id: "muted" }), null);

const only = part => saveEntries([{ ...newEntry(), regex: "x", ...part }]);
only({ whitelist: ["g"] });
check("only in a server: by the message's server, or the channel's", [post({ content: "x", guild_id: "g" }), post({ content: "x" }), post({ content: "x", channel_id: "other" })], [["1"], ["1"], null]);
only({ whitelist: ["g"], blacklist: ["2"] });
check("both lists fit: never wins", post({ content: "x" }), null);
only({ whitelist: ["g"], blacklist: ["2"], listPriority: "Whitelist" });
check("... unless chosen otherwise", post({ content: "x" }), ["1"]);
only({ whitelist: ["3"] });
check("a bot on the only list counts", post({ content: "x", author: { id: "3", bot: true } }), ["1"]);
only({ regex: "(" });
check("not a valid expression: matches nothing, nothing thrown", post({ content: "(" }), null);
only({ regex: "" });
check("an empty entry matches nothing", post({ content: "anything" }), null);
only({});
const history = JSON.parse(C.http("res:GET /channels/:id/messages", "/channels/c/messages", 200, JSON.stringify([{ id: "1", channel_id: "c", author: { id: "2" }, content: "x", mentions: [] }, { id: "2", channel_id: "c", author: { id: "2" }, content: "y", mentions: [] }])));
check("loaded history", history.map(m => m.mentions.length), [1, 0]);

// ---- the settings ----
const nodes = t => t ? [t, ...(t.c ?? []).flatMap(nodes)] : [];
const textOf = t => nodes(t).map(x => x.s ?? "").join("\n");
const tree = () => JSON.parse(slots.get("setting:KeywordNotify:keywords") || "null");
const click = label => { const b = nodes(tree()).filter(x => x.click && textOf(x).trim() === label).at(-1); ok("button: " + label, !!b); if (b) C.uiClick(b.click, 0); renderAll(); };
await saveEntries([]);
C.settingsExpanded("KeywordNotify", "1"); renderAll();
click("Add Keyword Entry");
const field = ph => nodes(tree()).find(x => x.t === "input" && x.ph === ph);
C.uiInput(field("example|regex").id, "("); renderAll();
ok("says that it isn't a valid expression", textOf(tree()).includes("not a valid regular expression"));
C.uiInput(field("example|regex").id, "tea"); renderAll();
ok("... and no more once it is", !textOf(tree()).includes("not a valid regular expression"));
check("typed in the settings: counts at once", post({ content: "tea" }), ["1"]);
C.uiInput(field("ID, ID").id, " c,  g ,"); renderAll();
await new Promise(r => setTimeout(r, 400));
check("saved, the ids read from what was typed", JSON.parse(data).VencordStore.KeywordNotify_keywordEntries, [{ regex: "tea", ignoreCase: false, ignoreBots: true, whitelist: ["c", "g"], blacklist: [], listPriority: "BlackList" }]);
click("Delete");
check("deleted", post({ content: "tea" }), null);
ok("off by default", !P.enabledByDefault);
done();
