// Node test: BlockKeywords, which messages it takes out, as they arrive and from history.
// Run: node runtime/test/blockkeywords_test.mjs (needs tools/npm install).
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const { URLSearchParams } = await import("../js/cinder/url.js");
globalThis.URLSearchParams = URLSearchParams;
const stored = new Map(), slots = new Map();
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => { stored.set(`${p}.${k}`, v); return true; },
    uiSet: (slot, json) => slots.set(slot, json),
});
const [{ default: P }, { renderAll }] = await bundle(["plugins/blockKeywords", "cinder/ui"], { imports: BOOT_IMPORTS });
C.sync();
C.flux("READY", JSON.stringify({ d: { user: { id: "1", username: "me" }, guilds: [] } }));

const s = P.settings.store;
const message = (content, more) => ({ id: "9", channel_id: "c", content, author: { id: "2" }, embeds: [], ...more });
const arrives = (m, type = "MESSAGE_CREATE") => C.intercept(type, JSON.stringify({ op: 0, t: type, d: m }));
const page = (list, path = "/channels/c/messages?limit=50") => C.http("res:GET /channels/:id/messages", path, 200, JSON.stringify(list));
const url = u => C.http("url:GET /channels/:id/messages", u);

check("no words: everything stays, pages are asked for as they are", [arrives(message("spoiler")), page([message("spoiler")]), url("/channels/c/messages?limit=50")], ["", "", ""]);
s.blockedWords = "spoiler, two words";
check("a blocked word: dropped", [arrives(message("a SPOILER here")), arrives(message("these two words"))], ["DROP", "DROP"]);
check("only whole words", arrives(message("spoilers")), "");
check("in an embed", [arrives(message("", { embeds: [{ title: "spoiler" }] })), arrives(message("", { embeds: [{ description: "spoiler" }] }))], ["DROP", "DROP"]);
check("your own message stays", arrives(message("spoiler", { author: { id: "1" } })), "");
check("an edit that brings it in: dropped", arrives(message("spoiler"), "MESSAGE_UPDATE"), "DROP");
check("history", JSON.parse(page([message("spoiler"), message("fine"), message("spoiler", { author: { id: "1" } })])).map(m => m.content), ["fine", "spoiler"]);
check("history without any: left alone", page([message("fine")]), "");
check("a page is asked for at twice its size, up to Discord's largest; not around a message",
    [url("/channels/c/messages?limit=50"), url("/channels/c/messages?limit=75&before=5"), url("/channels/c/messages?limit=100"), url("/channels/c/messages?limit=50&around=5")],
    ["/channels/c/messages?limit=100", "/channels/c/messages?limit=100&before=5", "", ""]);
s.caseSensitive = true;
check("case sensitive", [arrives(message("SPOILER")), arrives(message("spoiler"))], ["", "DROP"]);
s.useRegex = true;
s.blockedWords = "^a{2,3}$, [x,y]z, (";
check("expressions, commas inside them kept; a broken one blocks nothing", ["aa", "aaaa", "yz", ",z", "("].map(t => arrives(message(t))), ["DROP", "", "DROP", "DROP", ""]);

C.settingsExpanded("BlockKeywords", "1"); renderAll();
const nodes = t => t ? [t, ...(t.c ?? []).flatMap(nodes)] : [];
const tree = () => JSON.parse(slots.get("setting:BlockKeywords:regexHelper") || "null");
const text = () => nodes(tree()).map(x => x.s ?? "").join("\n");
C.uiInput(nodes(tree()).find(x => x.t === "input").id, "aa"); renderAll();
ok("the helper says what matches and what is broken", text().includes("^a{2,3}$: matches") && text().includes("[x,y]z: doesn't match") && /\(: .*(regular|expression|group)/i.test(text()), text());
ok("off by default", !P.enabledByDefault);
done();
