// Node test: when the elements under messages (@api/MessageAccessories) are looked at again. Every pass asks every plugin about 80
// messages under the JS lock, so an event that can't change them must not start one; what can must be on screen within 250 ms.
// Run: node runtime/test/messageaccessories_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

let clock = 1000, drawn = [];   // drawn: the messages that Discord drew last, the newest drawn first
const slots = new Map();
const C = bootCinder({ now: () => clock, pluginEnabled: () => true, dataLoad: () => "{}",
    settingGet: (plugin, key) => key === "welcomeSeen" ? "true" : undefined,   // (its window would draw everything again and again)
    drawnMessages: () => drawn, uiSet: (name, json) => { slots.set(name, json); } });
const { default: Plugin, state, api } = await bundle({ ts: `
    import definePlugin from "@utils/types";
    import * as accessoryApi from "@api/MessageAccessories";
    export const api = accessoryApi;
    export const state = { asked: 0, text: "a" };
    export default definePlugin({
        name: "Example", description: "", authors: [],
        flux: { TYPING_START() { state.text += "t"; } },
        renderMessageAccessory({ message }) { state.asked++; return message.content === "none" ? null : (globalThis as any).__cinder.h("span", null, state.text + message.content); },
    });` }, { imports: BOOT_IMPORTS });
C.sync();
ok("the plugin is on", Plugin.started);

const pass = ms => { for (const end = clock + ms; clock < end;) { clock += 10; C.tick(); } };
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const message = (id, channel_id = "c1", content = "x") => ({ id, channel_id, content, author: { id: "2", username: "bob" }, mentions: [] });
const text = id => /"s":"([^"]*)"/.exec(slots.get(`message:${id}`) ?? "")?.[1];
flux("READY", { user: { id: "1", username: "alice" }, session_id: "s", guilds: [{ id: "g", name: "g", channels: [{ id: "c1", type: 0 }, { id: "c2", type: 0 }] }] });
C.paneChannel("c1");
flux("MESSAGE_CREATE", message("11"));
flux("MESSAGE_CREATE", message("12", "c1", "none"));
pass(2000);
check("a message has its element, one with nothing to show has none", [text("11"), text("12")], ["ax", undefined]);

// Straight after the pass that comes once a second: how often the plugin is asked in the 600 ms after an event, or how many
// passes that is (two messages are open).
const second = () => { for (state.asked = 0; !state.asked;) pass(10); state.asked = 0; };
const passes = run => { second(); run(); pass(600); return state.asked / 2; };
check("an event that has nothing to do with messages starts no pass", passes(() => {
    flux("PRESENCE_UPDATE", { user: { id: "3" }, status: "online", activities: [], client_status: {} });
    flux("GUILD_MEMBER_UPDATE", { guild_id: "g", user: { id: "3", username: "carol" }, roles: [] });
}), 0);
check("nor does a message, or a reaction, in another channel", passes(() => {
    flux("MESSAGE_CREATE", message("21", "c2"));
    flux("MESSAGE_REACTION_ADD", { channel_id: "c2", message_id: "21", user_id: "3", emoji: { name: "x" } });
}), 0);
state.text = "b";
pass(1100);
check("but once a second they are looked at anyway", text("11"), "bx");
check("an edit in another channel does: an accessory can show that message", passes(() => flux("MESSAGE_UPDATE", message("21", "c2", "y"))), 1);
check("and a deletion", passes(() => flux("MESSAGE_DELETE", { id: "21", channel_id: "c2" })), 1);
check("a reaction in the open channel does", passes(() => flux("MESSAGE_REACTION_ADD", { channel_id: "c1", message_id: "11", user_id: "3", emoji: { name: "x" } })), 1);
check("an event the plugin handles itself does", [passes(() => flux("TYPING_START", { channel_id: "c2", user_id: "3" })), text("11")], [1, "btx"]);
check("a plugin that asks for it is asked", [passes(() => { state.text = "c"; C.uiSchedule(); }), text("11")], [1, "cx"]);
check("many events are one pass", passes(() => { for (let i = 0; i < 20; i++) flux("MESSAGE_UPDATE", message("11", "c1", "z")); }), 1);
second();
flux("MESSAGE_CREATE", message("13"));
pass(260);
check("a new message has its element within 250 ms", text("13"), "cx");
second();
C.storeMessages([message("10")]);
pass(30);
check("one of a page of history at once: it is on screen already", text("10"), "cx");
flux("MESSAGE_CREATE", message("22", "c2"));
second();
C.paneChannel("c2");
pass(30);
check("so have those of the channel that opens; the one that was left keeps its own", [text("22"), text("11")], ["cx", "cz"]);
state.text = "d";
second();
check("but is not looked at any more", [text("22"), text("11")], ["dx", "cz"]);
C.paneChannel("c1");
check("back there, they are on screen from the start", text("11"), "cz");
pass(30);
check("and up to date at once", text("11"), "dz");
for (const id of ["c3", "c4", "c5"]) { C.paneChannel(id); flux("MESSAGE_CREATE", message("5" + id, id)); pass(260); }
check("only the last few channels keep theirs", [text("22"), text("11"), text("5c3"), text("5c5")], [undefined, "dz", "dx", "dx"]);
{
    const { removeMessageAccessory, addMessageAccessory, accessories } = api;
    const mine = accessories.get("Example");
    removeMessageAccessory("Example");
    pass(260);
    check("a plugin that is turned off leaves none anywhere", [...slots].filter(([k, v]) => k.startsWith("message:") && v), []);
    addMessageAccessory("Example", mine.render, 4);
}
state.text = "c";
C.paneChannel("c1"); pass(260);
C.paneChannel("c2"); pass(260);
// Linux: Phoenix says itself which channel is open, and a thread beside it has a pane of its own.
C.openChannel("c2");
C.paneChannel("c1");
pass(260);
check("with a thread beside the open channel, the messages of both have theirs", [text("22"), text("11")], ["cx", "cz"]);
C.paneChannel("c2");
pass(260);
check("whichever was drawn last", [text("22"), text("11")], ["cx", "cz"]);
check("and a reaction in the thread is seen", passes(() => flux("MESSAGE_REACTION_ADD", { channel_id: "c1", message_id: "11", user_id: "4", emoji: { name: "x" } })) > 0, true);

// ---- scrolled up: what is on screen is older than the newest 80
state.text = "e";
flux("CHANNEL_CREATE", { id: "c3", type: 0, guild_id: "g" });
C.openChannel("c3"); C.paneChannel("c3");
C.storeMessages(Array.from({ length: 300 }, (_, i) => message(String(1001 + i), "c3")));
pass(1100);
const has = () => Array.from({ length: 300 }, (_, i) => String(1001 + i)).filter(text);
check("the newest 80 have theirs before they are drawn", [has().length, has()[0]], [80, "1221"]);
const draw = (from, count) => { drawn = Array.from({ length: count }, (_, i) => String(from + i)); C.messagesDrawn?.(); };
second();
draw(1040, 20);
pass(260);
check("older ones that are drawn have theirs within 250 ms", [text("1040"), text("1059")], ["ex", "ex"]);
check("with the newest, and no more than 80 in all", [text("1300"), has().length], ["ex", 80]);
second(); pass(1000);
check("a pass asks about no more than before", state.asked, 80);
second();
draw(1040, 20);
pass(600);
check("drawing the same ones again starts no pass", state.asked, 0);
second();
draw(1280, 20);
pass(600);
check("nor does scrolling in those that have theirs", state.asked, 0);
second();
draw(1001, 120);
pass(260);
check("many at once: those drawn last, and the newest still have theirs", [text("1001"), text("1050"), text("1051"), text("1300"), has().length], ["ex", "ex", undefined, "ex", 80]);
done();
