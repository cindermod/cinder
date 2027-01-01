// Node test: when MessageLogger (plugins/messageLogger/index.tsx) reads its log to draw it. The messages on screen are looked
// at once a second, and in a channel where much is deleted the log is long: it is read again only when it changed
// (logger.cpp entriesVersion; test/logger_test.cpp tests that this always changes with it).
// Run: node runtime/test/messagelogger_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done, NATIVE_HELPERS, ok } from "./harness.mjs";

let clock = Date.now(), version = "1", log = {}, besideLog = {}, reads = 0, shown = new Set();
const remembered = [];
const realNow = Date.now;
Date.now = () => clock;
const slots = new Map();
const helpers = { entries: channel => { reads++; return channel === "c1" ? log : channel === "t1" ? besideLog : {}; }, entriesVersion: channel => (shown.add(channel), version), remember: (list, direct) => { remembered.push([list.map(m => m.id), direct]); }, historyIds: () => Object.keys(log) };
let names = Object.keys(helpers);
const boot = () => bootCinder({ now: () => clock, pluginEnabled: () => true, dataLoad: () => "{}", messageTopSlot: () => true, modalOpen: () => true, modalClose: () => true,
    settingGet: (plugin, key) => key === "welcomeSeen" ? "true" : key === "inlineEdits" ? inline : undefined,
    nativeHelpers: p => JSON.stringify(p === "MessageLogger" ? names : []), nativeCall: (p, name, args) => JSON.stringify(helpers[name](...JSON.parse(args)) ?? null),
    uiSet: (name, json) => { slots.set(name, json); } });
let inline;
let C = boot();

const edited = (...old) => ({ edits: old.map(content => ({ content, timestamp: "2026-12-14T02:00:00Z" })), content: "now", deleted: false, label: false });
const pass = ms => { for (const end = clock + ms; clock < end;) { clock += 10; C.tick(); } };
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const message = (id, channel_id = "c1") => ({ id, channel_id, content: "now", author: { id: "2", username: "bob" }, mentions: [] });
const drawn = id => [...(slots.get(`message-top:${id}`) ?? "").matchAll(/"s":"([^"]*)"/g)].map(m => m[1]).filter(s => s !== " (edited)");
const start = async () => {
    const plugin = (await bundle("plugins/messageLogger/index.tsx", { imports: BOOT_IMPORTS })).default;
    C.sync();
    ok("the plugin is on", plugin.started);
    flux("READY", { user: { id: "1", username: "alice" }, session_id: "s", guilds: [{ id: "g", name: "g", channels: [{ id: "c1", type: 0 }, { id: "c2", type: 0 }], threads: [{ id: "t1", type: 11, parent_id: "c1" }] }] });
    C.paneChannel("c1");
    for (const id of ["11", "12", "13"]) flux("MESSAGE_CREATE", message(id));
    pass(1500);
};
ok("the native side has what the plugin asks for", names.every(n => NATIVE_HELPERS.MessageLogger.includes(n)));
await start();
reads = 0;
pass(20_000);
check("while nothing changes the log isn't read again", reads, 0);
log = { 11: edited("before") };
version = "2";
pass(1100);
check("a change is on screen within a second", [drawn("11"), drawn("12")], [["before"], []]);
reads = 0;
pass(10_000);
check("and is read once, however often it is drawn", [reads, drawn("11")], [0, ["before"]]);
log = { 11: edited("before", "then"), 12: edited("other") };
version = "3";
pass(1100);
check("so is the next", [drawn("11"), drawn("12"), reads], [["before", "then"], ["other"], 1]);
C.paneChannel("c2");
pass(1100);
check("the channel that was left keeps it, for the way back", [drawn("11"), drawn("12")], [["before", "then"], ["other"]]);
C.paneChannel("c1");
pass(1100);
check("and it is there again when the first one opens", drawn("11"), ["before", "then"]);

// A thread beside the open channel: two logs are on screen.
flux("MESSAGE_CREATE", message("21", "t1"));
besideLog = { 21: edited("in the thread") };
version = "4";
C.openChannel("c1");
C.paneChannel("t1");
pass(1100);
check("a thread beside it has its own", [drawn("11"), drawn("21")], [["before", "then"], ["in the thread"]]);
reads = 0;
pass(10_000);
check("neither is read again while nothing changes", reads, 0);
shown.clear();
pass(1100);
check("the native side is told which channels are on screen: it keeps their messages longest", [...shown].sort(), ["c1", "t1"]);
log = { 11: edited("newer") };
version = "5";
pass(1100);
check("and a change is drawn beside the thread too", [drawn("11"), drawn("21")], [["newer"], ["in the thread"]]);

// The history that Phoenix loads names no server: the native side is told whether it is a DM's or a group's, which it keeps longer.
flux("CHANNEL_CREATE", { id: "d1", type: 1, recipient_ids: ["2"] });
flux("CHANNEL_CREATE", { id: "d2", type: 3, recipient_ids: ["2", "3"] });
for (const channel of ["c1", "t1", "d1", "d2", "unknown"]) C.http("res:GET /channels/:id/messages", `/channels/${channel}/messages`, "200", JSON.stringify([message("90", channel), message("91", channel)]));
C.http("res:GET /channels/:id/messages", "/channels/d1/messages", "200", "[]");
check("loaded history", remembered, [false, false, true, true, false].map(direct => [["90", "91"], direct]).concat([[[], false]]));

// A closed spoiler stays out of the strip. The window can reveal one whole version at a time.
const previous = "before ||hidden\nsecond line|| after";
const sample = { ...edited(previous, "literal `||code||`"), content: "now ||latest||", timestamp: "2026-12-14T01:00:00Z" };
log = { 11: sample };
version = "6";
pass(1100);
const tree = key => JSON.parse(slots.get(key) || "{}");
const nodes = n => [n, ...(n.c ?? []).flatMap(nodes)];
const text = n => [n.s ?? "", ...(n.c ?? []).map(text)].join("");
const strip = () => tree("message-top:11");
const press = node => { if (node?.click) C.uiClick(node.click, 0); pass(100); };
const marker = () => nodes(strip()).find(n => n.click && text(n).trim() === "(edited)");
const modal = () => [...slots.keys()].filter(k => k.startsWith("modal:") && slots.get(k)).at(-1);
const view = () => text(tree(modal()));
const controls = () => nodes(tree(modal())).filter(n => n.click);
const button = label => controls().find(n => text(n) === label);
const tab = i => controls().filter(n => /\d [AP]M/.test(text(n)))[i];
ok("strip masks across lines", text(strip()).includes("before [spoiler] after") && !/hidden|second line/.test(text(strip())));
ok("strip keeps literal code", text(strip()).includes("||code||"));
press(marker());
ok("history opens closed", !!button("Show spoilers") && view().includes("now [spoiler]") && !view().includes("latest"));
const stale = button("Show spoilers");
press(stale);
ok("reveal the current version", view().includes("latest") && !!button("Hide spoilers"));
press(tab(0));
ok("switching tabs closes spoilers", view().includes("before [spoiler] after") && !/hidden|second line|latest/.test(view()));
press(stale);
ok("a late click cannot reveal another version", !view().includes("hidden"));
press(button("Show spoilers"));
ok("the old words are reachable", view().includes("hidden") && view().includes("second line"));
ok("reveal never affects the strip", !/hidden|second line/.test(text(strip())));
press(button("Hide spoilers"));
ok("hide again", !view().includes("hidden") && !!button("Show spoilers"));
press(tab(1));
ok("no reveal button for literal code", view().includes("||code||") && !button("Show spoilers") && !button("Hide spoilers"));
press(tab(2));
ok("the current version is closed again", view().includes("now [spoiler]") && !view().includes("latest"));
check("the stored versions are untouched", [sample.edits[0].content, sample.content], [previous, "now ||latest||"]);
if (modal()) C.modalClosed(modal().slice(6));

// A host whose native side has no version: read every time, as nobody says when it changed.
names = names.filter(n => n !== "entriesVersion");
slots.clear();
C = boot();
version = "1";
log = { 11: edited("a") };
await start();
check("without a version it is drawn too", drawn("11"), ["a"]);
log = { 11: edited("a", "b") };
pass(1100);
check("and a change is seen", drawn("11"), ["a", "b"]);

// ---- the history where the old versions aren't drawn
const menu = id => JSON.parse(C.messageMenu("MessageLogger", JSON.stringify(message(id))) || "{}").add ?? [];
const viewer = id => menu(id).find(i => i.label === "View Edit History");
check("old versions drawn: their (edited) opens the history, no menu item", viewer("11"), undefined);
inline = "false";
C.settingsChanged?.();
pass(1100);
check("not drawn: in the menu, only where there is a history", [drawn("11"), !!viewer("11"), !!viewer("12")], [[], true, false]);
C.menuAction("MessageLogger", viewer("11").id);
pass(1100);
check("and it opens", [...slots].some(([k, v]) => k.startsWith("modal:") && v?.includes("Message Edit History")), true);
Date.now = realNow;
done();
