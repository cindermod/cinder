// Node test: RevealAllSpoilers: which messages it gives __native.revealSpoilers, from clicks and the
// message menu, and when it closes them again. The native side runs in test/spoilers_native_test.cpp.
// Run: node runtime/test/revealallspoilers_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const enabled = { RevealAllSpoilers: true };
let given = null, works = true;
const C = bootCinder({
    pluginEnabled: n => enabled[n] ?? false, dataLoad: () => "{}", dataSave: () => {},
    revealSpoilers: ids => { if (works) given = JSON.parse(ids); return works; },
});
const [{ default: Plugin }] = await bundle(["plugins/revealAllSpoilers/index.tsx"]);
C.sync();

const msg = (id, content, more = {}) => ({ id, channel_id: "20", content, author: { id: "8", username: "u" }, timestamp: "2026-12-18T09:00:00Z", attachments: [], embeds: [], ...more });
const post = m => C.flux("MESSAGE_CREATE", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", d: m }));
const click = (id, keys = { ctrl: true }, clicks = 1) => C.messageClick(JSON.stringify({ id }), String(clicks), JSON.stringify(keys));
const items = m => JSON.parse(C.messageMenu("RevealAllSpoilers", JSON.stringify(m)) || "null")?.add ?? [];
const fresh = () => { C.dispatchFlux("CHANNEL_SELECT", { channelId: null }); C.dispatchFlux("CHANNEL_SELECT", { channelId: "20" }); given = null; };

const two = msg("101", "||a|| and ||b\nc||"), plain = msg("102", "no || spoiler"), embed = msg("103", "", { embeds: [{ type: "rich", description: "||x||" }] });
const forward = msg("104", "", { message_snapshots: [{ message: { content: "||y||", attachments: [], embeds: [] } }] }), other = msg("201", "||z||", { channel_id: "21" });
for (const m of [two, plain, embed, forward, other]) post(m);

check("named as Vencord's", Plugin.name, "RevealAllSpoilers");
check("needs a host that opens spoilers", Plugin.requires, ["spoilers.reveal"]);
fresh();
click("101", {});
click("101", { shift: true });
click("101", { ctrl: true, backspace: true });
check("without Ctrl, or with Backspace: nothing", given, null);
click("102");
check("a message without a spoiler: nothing", given, null);
check("Ctrl+click: Phoenix still gets the click", click("101"), "");
check("Ctrl+click: that message", given, ["101"]);
given = null;
click("101", { ctrl: true }, 2);
check("already open: nothing to do", given, null);
click("103");
check("one in an embed is added", given, ["101", "103"]);
click("104", { ctrl: true, shift: true });
check("Ctrl+Shift+click: every one in the channel", [...given].sort(), ["101", "103", "104"]);

C.dispatchFlux("CHANNEL_SELECT", { channelId: "20" });
check("the same channel again: stay open", given.length, 3);
C.dispatchFlux("CHANNEL_SELECT", { channelId: "21" });
check("another channel: closed again", given, []);

fresh();
check("menu: on a message with a spoiler", items(two).map(i => i.label), ["Reveal Spoilers"]);
check("menu: not without one", items(plain), []);
const held = items(embed)[0], current = items(two)[0];
given = null;   // building the menu asks the host about the current set
C.menuAction("RevealAllSpoilers", held.id);
check("a delayed click cannot reveal another message", given, null);
C.menuAction("RevealAllSpoilers", current.id);
check("menu: opens it", given, ["101"]);
check("menu: gone once open", items(two), []);
fresh();
works = false;
check("menu: not where Cinder can't", items(two), []);
click("101");
check("a click Cinder doesn't take", given, null);
works = true;
check("menu: still there afterwards", items(two).length, 1);
click("103");
check("the next click only opens its own", given, ["103"]);
click("101");
check("and the first one works again", given, ["103", "101"]);
works = false;
C.dispatchFlux("CHANNEL_SELECT", { channelId: "21" });
works = true;
C.dispatchFlux("CHANNEL_SELECT", { channelId: "20" });
check("closing is tried again too", given, []);

fresh();
for (let i = 0; i < 1005; i++) { post(msg(String(5000 + i), "||s||")); click(String(5000 + i)); }
check("at most 1000, the oldest go first", [given.length, given[0], given.at(-1)], [1000, "5005", "6004"]);

fresh();
const old = msg("300", "||old||"), clickFull = (m, keys) => C.messageClick(JSON.stringify(m), "1", JSON.stringify(keys));
post(msg("7000", "||new||"));
for (let i = 1; i < 101; i++) post(msg(String(7000 + i), "plain"));
clickFull(old, { ctrl: true, shift: true });
check("Ctrl+Shift+click: also when 101 newer messages came after it", given, ["300"]);
fresh();
post(msg("7200", "||newest||"));
clickFull(old, { ctrl: true, shift: true });
check("and the ones still in the store with it", given, ["7200", "300"]);
fresh();
clickFull(msg("7200", "||newest||"), { ctrl: true, shift: true });
check("one that is in the store too: only once", given, ["7200"]);

enabled.RevealAllSpoilers = false;
C.sync();
check("off: closed again", given, []);
given = null;
click("101");
check("off: clicks do nothing", given, null);
done();
