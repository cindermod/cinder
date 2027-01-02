// Plugins' buttons at the top of a channel (@api/HeaderBar), and JumpToTop's place there or in the chat bar.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

let now = 1000, held = false, there = "yes";
const slots = new Map(), prefs = new Map(), navigated = [];
const C = bootCinder({
    changesHeld: () => held, now: () => now, pluginEnabled: name => name === "JumpToTop",
    settingGet: (p, k) => k === "welcomeSeen" ? "true" : prefs.get(p + "." + k),
    settingSet: (p, k, v) => prefs.set(p + "." + k, v),
    uiSet: (name, json) => { slots.set(name, json); }, modalOpen: () => true, navigate: path => { navigated.push(path); return true; },
    rest: (id) => { queueMicrotask(() => globalThis.__cinderRestDone(id, 200, "[]", "")); return true; },
    hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: "x64", states: { "slot.channelToolbar": there } }),
}, { allowErrors: /^Broken channel button: / });   // (the button that throws)
const [api, { default: jump }] = await bundle(["@api/HeaderBar", "plugins/jumpToTop/index.tsx"], { imports: BOOT_IMPORTS });
C.sync();
ok("JumpToTop started", jump.started);
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1" }, session_id: "s", private_channels: [{ id: "70", type: 1, recipient_ids: ["2"] }],
    guilds: [{ id: "10", owner_id: "1", roles: [{ id: "10", permissions: "0" }],
        channels: [{ id: "100", type: 0, guild_id: "10", name: "general" }, { id: "300", type: 15, guild_id: "10" }],
        threads: [{ id: "301", type: 11, parent_id: "300" }] }],
} }));
const settle = async () => { for (let i = 0; i < 4; i++) { now += 300; C.tick(); await Promise.resolve(); } };
const show = async id => { C.paneChannel(id); await settle(); };
const nodes = n => n ? [n, ...(n.c ?? []).flatMap(nodes)] : [];
const labels = slot => nodes(JSON.parse(slots.get(slot) || "null")).map(n => n.al).filter(Boolean);
const button = (label, slot = "channel-toolbar") => nodes(JSON.parse(slots.get(slot) || "null")).find(n => n.al === label);

await show("100");
check("the arrow is at the top of the channel, not in the chat bar", [labels("channel-toolbar"), labels("chatbar-buttons")], [["Jump To Top"], []]);
C.uiClick(button("Jump To Top").click, 0);
await settle();
check("a click jumps", navigated, ["/channels/10/100/100"]);
await show("301");
check("not in a forum post", labels("channel-toolbar"), []);
await show("70");
check("in a DM", labels("channel-toolbar"), ["Jump To Top"]);

let clicks = [], seen;
const add = (id, priority) => api.addChannelToolbarButton(id, ({ channel }) => {
    seen = channel.id;
    return C.h(api.ChannelToolbarButton, { tooltip: id, icon: () => C.h("svg", {}), onClick: () => clicks.push("left " + id), onContextMenu: () => clicks.push("right " + id) });
}, priority);
add("Low", -1); add("High", 5);
await show("100");
check("ordered by priority", labels("channel-toolbar"), ["High", "Jump To Top", "Low"]);
check("render gets the channel", seen, "100");
C.uiClick(button("High").click, 0); C.uiClick(button("Low").click, 2);
check("both mouse buttons", clicks, ["left High", "right Low"]);

const old = button("High").click;
await show("70");
clicks = [];
C.uiClick(old, 0);
check("a click for another channel does nothing", clicks, []);
prefs.set("Cinder.uiElements", JSON.stringify({ headerBarButtons: { Low: { enabled: false } } }));
await show("100");
check("a hidden button", labels("channel-toolbar"), ["High", "Jump To Top"]);
api.addChannelToolbarButton("Broken", () => { throw new Error("no"); });
await settle();
check("one that throws leaves the others", labels("channel-toolbar"), ["High", "Jump To Top"]);
const late = button("High").click;
held = true; C.accountsChanged(); await settle();
clicks = [];
C.uiClick(late, 0);
check("nothing while the account is uncertain", [labels("channel-toolbar"), clicks], [[], []]);
held = false; C.accountsChanged();
for (const id of ["Low", "High", "Broken"]) api.removeChannelToolbarButton(id);
await show("100");
check("removed", labels("channel-toolbar"), ["Jump To Top"]);

// A thread beside its channel, which is the chat in use: the header is still the channel's.
C.storeFeed("THREAD_CREATE", { id: "101", type: 11, name: "side", parent_id: "100", guild_id: "10" });
C.storeFeed("CHANNEL_UPDATE", { id: "100", type: 0, guild_id: "10", name: "general" });
C.storeFeed("GUILD_UPDATE", { id: "10", name: "forge" });
now += 1000; C.pageTitle("#general | forge - Discord");
await show("101");
navigated.length = 0;
C.uiClick(button("Jump To Top").click, 0);
await settle();
check("the header's arrow is for the channel, also with the thread in use", navigated, ["/channels/10/100/100"]);
await show("100");

there = "no"; C.hostChanged();
C.uiSchedule(true); await settle();
check("where the place is missing the arrow is in the chat bar", [api.channelToolbarWorks(), labels("chatbar-buttons")], [false, ["Jump To Top"]]);

done();
