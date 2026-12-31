// Node test: BlockKeywords, which messages it takes out, as they arrive and from history.
// Run: node runtime/test/blockkeywords_test.mjs (needs tools/npm install).
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const { URLSearchParams } = await import("../js/cinder/url.js");
globalThis.URLSearchParams = URLSearchParams;
const stored = new Map(), slots = new Map();
let now = 1000;
const C = bootCinder({
    now: () => now, pluginEnabled: () => true, settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => { stored.set(`${p}.${k}`, v); return true; },
    uiSet: (slot, json) => slots.set(slot, json),
}, { allowErrors: /^ui setting:BlockKeywords:regexHelper: / });
const [{ default: P }, { renderAll }] = await bundle(["plugins/blockKeywords", "cinder/ui"], { imports: BOOT_IMPORTS });
C.sync();
C.flux("READY", JSON.stringify({ d: { user: { id: "1", username: "me" }, guilds: [] } }));

const s = P.settings.store;
const words = w => { s.blockedWords = w; now += 1000; C.tick(); };
const message = (content, more) => ({ id: "9", channel_id: "c", content, author: { id: "2" }, embeds: [], ...more });
const arrives = (m, type = "MESSAGE_CREATE") => C.intercept(type, JSON.stringify({ op: 0, t: type, d: m }));
const page = (list, path = "/channels/c/messages?limit=50") => C.http("res:GET /channels/:id/messages", path, 200, JSON.stringify(list));
const url = u => C.http("url:GET /channels/:id/messages", u);

check("no words: everything stays, pages are asked for as they are", [arrives(message("spoiler")), page([message("spoiler")]), url("/channels/c/messages?limit=50")], ["", "", ""]);
words("spoiler, two words");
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
words("öl, c++");
check("words with letters outside a-z, or that end in a sign", ["Öl ist teuer", "mein öl", "I like C++.", "c++"].map(t => arrives(message(t))), ["DROP", "DROP", "DROP", "DROP"]);
check("... only whole ones too", ["völlig", "öle", "ölé", "c++x", "c+"].map(t => arrives(message(t))), ["", "", "", "", ""]);
words("spoiler, two words");

// Typed: "c" on the way to "cinder" must not block anything.
for (const typed of ["c", "ci", "cinder"]) { s.blockedWords = typed; now += 400; C.tick(); }
check("while typing: the words from before", ["c", "ci", "cinder", "spoiler"].map(t => arrives(message(t))), ["", "", "", "DROP"]);
now += 600; C.tick();
check("a second after the last key: the new ones", ["c", "cinder", "spoiler"].map(t => arrives(message(t))), ["", "DROP", ""]);
// The settings page saves a key first and tells the plugin a moment later. A message in between:
stored.set("BlockKeywords.blockedWords", JSON.stringify("c"));
check("saved, but the plugin wasn't told yet: the words from before", ["c", "cinder"].map(t => arrives(message(t))), ["", "DROP"]);
now += 900; C.tick();
check("... the wait has started all the same", arrives(message("c")), "");
now += 100; C.tick();
check("... and ends after a second", ["c", "cinder"].map(t => arrives(message(t))), ["DROP", ""]);
words("cinder");
C.settingsExpanded("BlockKeywords", "1"); renderAll();
s.blockedWords = "spoiler, two words";
C.settingsExpanded("BlockKeywords", "");
check("the settings close: at once", ["cinder", "spoiler"].map(t => arrives(message(t))), ["", "DROP"]);
s.caseSensitive = true;
check("case sensitive", [arrives(message("SPOILER")), arrives(message("spoiler"))], ["", "DROP"]);
s.useRegex = true;
words("^a{2,3}$, [x,y]z, (");
check("expressions, commas inside them kept; a broken one blocks nothing", ["aa", "aaaa", "yz", ",z", "("].map(t => arrives(message(t))), ["DROP", "", "DROP", "DROP", ""]);

C.settingsExpanded("BlockKeywords", "1"); renderAll();
const nodes = t => t ? [t, ...(t.c ?? []).flatMap(nodes)] : [];
const tree = () => JSON.parse(slots.get("setting:BlockKeywords:regexHelper") || "null");
const text = () => nodes(tree()).map(x => x.s ?? "").join("\n");
C.uiInput(nodes(tree()).find(x => x.t === "input").id, "aa"); renderAll();
ok("the helper says what matches and what is broken", text().includes("^a{2,3}$: matches") && text().includes("[x,y]z: doesn't match") && /\(: .*(regular|expression|group|expecting '\)')/i.test(text()), text());

// An accent can be a separate code point. The saved spelling and the regex engine's input stay intact.
s.caseSensitive = false;
s.useRegex = false;
const accent = "cafe\u0301";
words("café");
check("literal: both spellings of café", ["CAFÉ", accent, "caféine", accent + "s"].map(t => arrives(message(t))), ["DROP", "DROP", "", ""]);
words(accent);
check("literal: an accent in the saved word", [arrives(message("café")), arrives(message("cafe")), s.blockedWords], ["DROP", "", accent]);
const wordPage = [message("café"), message("cafe")];
check("literal: history and edited embeds", [
    JSON.parse(page(wordPage) || JSON.stringify(wordPage)).map(m => m.content),
    arrives(message("", { embeds: [{ title: "café" }] }), "MESSAGE_UPDATE"),
    arrives(message("", { embeds: [{ description: "café" }] })),
], [["cafe"], "DROP", "DROP"]);
words("cafe, क, кофе, 한");
check("literal: no matching through combining marks", [accent, "कि", "кофе\u0301", "क", "한"].map(t => arrives(message(t))), ["", "", "", "DROP", "DROP"]);
words("tea");
check("literal: a mark before or after is part of the word", ["a\u0301tea", "\u0301tea", "tea\u0301", "tea.", "tea!"].map(t => arrives(message(t))), ["", "", "", "DROP", "DROP"]);
words("❤, 1, 2");
check("literal: keep variation selectors and keycaps", ["❤", "❤️", "❤︎", "1️⃣", "1\u20e3", "2\uFE0F", "11"].map(t => arrives(message(t))), ["DROP", "DROP", "DROP", "DROP", "DROP", "DROP", ""]);
words("café");
C.uiInput(nodes(tree()).find(x => x.t === "input").id, accent); renderAll();
ok("the literal helper agrees on the decomposed spelling", text().includes("café: matches"), text());
s.caseSensitive = true;
check("literal: case sensitivity still counts", [arrives(message(accent)), arrives(message("CAFÉ"))], ["DROP", ""]);
s.useRegex = true;
words("^café$");
check("regex: no normalization of the message", [arrives(message("café")), arrives(message(accent))], ["DROP", ""]);
renderAll();
ok("the regex helper sees the original input", text().includes("^café$: doesn't match"), text());
words("^" + accent + "$");
check("regex: no normalization of the pattern", [arrives(message("café")), arrives(message(accent))], ["", "DROP"]);

// A run cut off by the core can't be caught in JS; here the expression throws instead, which leaves the draw as early.
const runs = [], test = RegExp.prototype.test;
RegExp.prototype.test = function (t) { if (this.source.startsWith("slow")) { runs.push(this.source); if (this.source === "slow1") throw new Error("cut off here"); } return test.call(this, t); };
words("slow1, slow2");
renderAll(); renderAll(); renderAll();
check("each expression is tried once, not on every draw, also one that was cut off", runs, ["slow1", "slow2"]);
ok("... and the settings say so", text().includes("slow1: too slow") && text().includes("slow2: doesn't match"), text());
C.uiInput(nodes(tree()).find(x => x.t === "input").id, "slow2"); renderAll(); renderAll(); renderAll();
check("another text: tried again, once", runs, ["slow1", "slow2", "slow1", "slow2"]);
ok("... with its result", text().includes("slow2: matches"), text());
RegExp.prototype.test = test;
ok("off by default", !P.enabledByDefault);
done();
