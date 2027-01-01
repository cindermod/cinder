// Node test: KeywordNotify, which messages it adds you to the mentions of, and its settings.
// Run: node runtime/test/keywordnotify_test.mjs (needs tools/npm install).
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const slots = new Map();
let now = 1000, enabled = true;
let data = JSON.stringify({ VencordStore: { KeywordNotify_keywordEntries: [{ regex: "cinder|ph(oe)?nix", ignoreCase: true, whitelist: [], blacklist: ["muted"], listPriority: "BlackList" }] } });
const C = bootCinder({
    now: () => now, pluginEnabled: () => enabled, dataLoad: () => data, dataSave: d => { data = d; return true; },
    uiSet: (slot, json) => slots.set(slot, json),
});
const [{ default: P, saveEntries, newEntry, getEntries, loadEntries }, { renderAll }] = await bundle(["plugins/keywordNotify", "cinder/ui"], { imports: BOOT_IMPORTS });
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
const settle = () => new Promise(r => setImmediate(r));
const openSettings = async () => { C.settingsExpanded("KeywordNotify", "1"); renderAll(); await settle(); renderAll(); };
await openSettings();
click("Add Keyword Entry");
const field = ph => nodes(tree()).find(x => x.t === "input" && x.ph === ph);
C.uiInput(field("example|regex").id, "("); renderAll();
ok("says that it isn't a valid expression", textOf(tree()).includes("not a valid regular expression"));
C.uiInput(field("example|regex").id, "tea"); renderAll();
ok("... and no more once it is", !textOf(tree()).includes("not a valid regular expression"));
now += 900; C.tick();
check("typed in the settings: not yet, more may come", post({ content: "tea" }), null);
now += 100; C.tick();
check("... a second after the last key it counts", post({ content: "tea" }), ["1"]);
for (const typed of ["t", "te", "tea"]) { C.uiInput(field("example|regex").id, typed); now += 400; C.tick(); }
check("half of a keyword never does", post({ content: "t te" }), null);
C.uiInput(field("example|regex").id, "coffee");
C.settingsExpanded("KeywordNotify", "");
check("the settings close: counts at once", [post({ content: "coffee" }), post({ content: "tea" })], [["1"], null]);
await openSettings();
C.uiInput(field("example|regex").id, "tea"); renderAll();
C.uiInput(field("ID, ID").id, " c,  g ,"); renderAll();
await settle();   // the runtime drains promise jobs after each callback, even before the next timer
check("saved, the ids read from what was typed", JSON.parse(data).VencordStore.KeywordNotify_keywordEntries, [{ regex: "tea", ignoreCase: false, ignoreBots: true, whitelist: ["c", "g"], blacklist: [], listPriority: "BlackList" }]);
click("Delete");
check("deleted", post({ content: "tea" }), null);
await settle();
check("the deletion reaches the writer without a timer", JSON.parse(data).VencordStore.KeywordNotify_keywordEntries, []);

// Time between clicks that are not a double click.
const clock = Date.now;
let ahead = 0;
Date.now = () => clock() + ahead;
const pause = () => { ahead += 1000; };

// A native action can still be queued when the editor redraws.
const rowButtons = () => nodes(tree()).filter(x => x.click && textOf(x).trim() === "Delete").map(x => x.click);
const rowFields = () => nodes(tree()).filter(x => x.t === "input" && x.ph === "example|regex").map(x => x.id);
const keywords = () => getEntries().map(e => e.regex);
const startRows = async () => {
    pause();
    await saveEntries(["one", "two", "three"].map(regex => ({ ...newEntry(), regex })));
    renderAll();
};
await startRows();
const [remove] = rowButtons();
const actions = () => nodes(tree()).filter(x => x.click).map(x => x.click);
const initial = actions();
renderAll();
check("a normal redraw keeps the same actions", actions(), initial);
C.uiClick(remove, 0); renderAll();
C.uiClick(remove, 0); renderAll();
check("a second delete across redraws removes only one keyword", keywords(), ["two", "three"]);
// In Discord the second click of a double click arrives after the redraw, on the button now under the mouse.
await startRows();
C.uiClick(rowButtons()[0], 0); renderAll();
ahead += 200; C.uiClick(rowButtons()[0], 0); renderAll();
check("a double click removes only one keyword", keywords(), ["two", "three"]);
ahead += 400; C.uiClick(rowButtons()[0], 0); renderAll();
check("a later click removes the next one", keywords(), ["three"]);
await startRows();
const [firstField, secondField] = rowFields();
const toggle = nodes(tree()).find(x => x.click && !textOf(x).trim()).click;
const beforeTyping = actions();
C.uiInput(secondField, "edited"); renderAll();
check("typing keeps the same actions", actions(), beforeTyping);
check("editing preserves the input", rowFields()[1], secondField);
C.uiClick(rowButtons()[0], 0); renderAll();
check("a surviving field follows its keyword", rowFields()[0], secondField);
C.uiInput(firstField, "gone"); renderAll();
C.uiClick(toggle, 0); renderAll();
check("old fields and switches cannot change the next keyword", getEntries().map(e => [e.regex, e.ignoreCase]), [["edited", false], ["three", false]]);
C.uiInput(secondField, "continued"); renderAll();
check("the focused input still reaches the moved row", keywords(), ["continued", "three"]);
await startRows();
const [a, b] = rowButtons();
C.uiClick(a, 0); C.uiClick(b, 0); renderAll();
check("two different deletes remove both intended keywords", keywords(), ["three"]);
await saveEntries([]); renderAll();

// A read still in flight when the editor saves cannot undo that save.
const pending = loadEntries();
await saveEntries([{ ...newEntry(), regex: "after" }]);
await pending;
check("a save wins in the editor", getEntries().map(e => e.regex), ["after"]);
check("a save wins in matching", post({ content: "after" }), ["1"]);
await loadEntries();
check("a save survives reopening", getEntries().map(e => e.regex), ["after"]);
const stale = loadEntries();
await saveEntries([{ ...newEntry(), regex: "typing" }], true);
await stale;
check("a stale read leaves the typing delay alone", [post({ content: "after" }), post({ content: "typing" })], [["1"], null]);
now += 1000; C.tick();
check("the delayed edit then counts", post({ content: "typing" }), ["1"]);

// ---- the settings while the plugin is off: the saved keywords are still there ----
enabled = false; C.sync();
const kept = { regex: "kept", ignoreCase: false, ignoreBots: true, whitelist: [], blacklist: [], listPriority: "BlackList" };
data = JSON.stringify({ VencordStore: { KeywordNotify_keywordEntries: [kept] } });
{
    const slots = new Map();
    const C = bootCinder({ now: () => now, pluginEnabled: () => false, dataLoad: () => data, dataSave: d => { data = d; return true; }, uiSet: (slot, json) => slots.set(slot, json) });
    const [{ loadEntries }, { renderAll }, store] = await bundle(["plugins/keywordNotify", "cinder/ui", "@api/DataStore"], { imports: BOOT_IMPORTS });
    C.sync();
    const all = () => nodes(JSON.parse(slots.get("setting:KeywordNotify:keywords") || "null"));
    const add = () => all().filter(x => x.click && textOf(x).trim() === "Add Keyword Entry").at(-1);
    C.settingsExpanded("KeywordNotify", "1"); renderAll();
    ok("off: nothing can be changed before the saved keywords are there", !add());
    await settle(); renderAll();
    ok("... then they are shown", all().some(x => x.t === "input" && x.v === "kept"));
    const input = all().find(x => x.t === "input" && x.v === "kept").id;
    await loadEntries();
    C.uiInput(input, "still here"); renderAll();
    check("a second load leaves open rows editable", all().find(x => x.t === "input")?.v, "still here");
    C.uiInput(input, "kept"); renderAll();
    C.uiClick(add().click, 0); renderAll();
    now += 400; C.tick(); await settle();
    check("... and one more is added to them", JSON.parse(data).VencordStore.KeywordNotify_keywordEntries.map(e => e.regex), ["kept", ""]);
    const twice = add().click, first = all().find(x => x.t === "input" && x.v === "kept").id;
    C.uiInput(first, "changed"); C.uiClick(twice, 0); C.uiClick(twice, 0); renderAll();
    now += 400; C.tick(); await settle();
    check("changes before the next draw all count", JSON.parse(data).VencordStore.KeywordNotify_keywordEntries.map(e => e.regex), ["changed", "", "", ""]);
    const regexes = () => JSON.parse(data).VencordStore.KeywordNotify_keywordEntries.map(e => e.regex);
    const remove = () => all().filter(x => x.click && textOf(x).trim() === "Delete")[0].click;
    let button = remove();
    C.uiInput(all().find(x => x.t === "input" && x.v === "changed").id, "typed"); C.uiClick(button, 0); renderAll();
    now += 400; C.tick(); await settle();
    check("typed in and deleted at once: gone", regexes(), ["", "", ""]);
    pause();
    button = remove(); C.uiClick(button, 0); C.uiClick(button, 0); renderAll();
    now += 400; C.tick(); await settle();
    check("a double click on Delete removes one", regexes(), ["", ""]);

    C.settingsExpanded("KeywordNotify", ""); renderAll();
    const key = "KeywordNotify_keywordEntries";
    await store.set(key, { unknown: true });
    C.settingsExpanded("KeywordNotify", "1"); renderAll(); await settle(); renderAll();
    ok("an unreadable list is never offered as empty", !add() && all().some(x => x.s?.includes("Couldn't read your keywords")));
    check("the unreadable value is untouched", await store.get(key), { unknown: true });
    C.settingsExpanded("KeywordNotify", ""); renderAll();
    await store.set(key, [kept]);
    C.settingsExpanded("KeywordNotify", "1"); renderAll(); await settle(); renderAll();
    ok("reopening retries a failed read", !!add() && all().some(x => x.t === "input" && x.v === "kept"));
}
ok("off by default", !P.enabledByDefault);
done();
