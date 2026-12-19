// Node test: ShowHiddenChannels. Hidden channels get a local VIEW_CHANNEL overwrite in READY,
// GUILD_CREATE and CHANNEL_* (the filter applied); the name gets the lock icon in the channel list
// where Cinder draws plugin names there, else a "🔒 " prefix; turning the plugin off and on (and
// changing a setting) hands the channels to Phoenix again as CHANNEL_UPDATEs, 50 per tick, with no
// restart; the lock screen modal opens once per selection of a hidden channel, after a refused
// message fetch only right after a select, and from the channel menu.
// Run: node runtime/test/showhiddenchannels_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
const injected = [];
const uiSlots = new Map();
let now = 1000;
let rows = 3;   // __native.channelListRows(): voice and text rows
let enabled = true;
const C = bootCinder({
    now: () => now, pluginEnabled: name => name !== "ShowHiddenChannels" || enabled,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    dataLoad: () => "{}", dataSave: () => { },
    inject: frame => { injected.push(JSON.parse(frame)); return true; },
    channelListRows: () => rows,
    iconMarker: (path, svg) => `[${path || "svg"}]`,
    uiSet: (slot, json) => uiSlots.set(slot, json),
    modalOpen: () => true, modalClose: () => true,
});
const [{ default: Plugin, settings, formatDuration }, { ChannelStore }] = await bundle(["plugins/showHiddenChannels", "@webpack/common"]);
C.sync();

const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); C.tick?.(); };
const advance = async ms => { now += ms; await settle(); };
const gw = (t, d) => {
    const frame = JSON.stringify({ op: 0, t, d });
    const r = C.intercept(t, frame);
    const out = r && r !== "DROP" ? r : frame;
    C.flux(t, out);
    return JSON.parse(out).d;
};
const ME = "8", G = "1";
const VIEW = String(1n << 10n);
const hide = { id: G, type: 0, allow: "0", deny: VIEW };
const mine = c => (c.permission_overwrites ?? []).find(o => o.type === 1 && o.id === ME) ?? null;
const channels = () => [
    { id: "100", type: 0, name: "general", permission_overwrites: [] },
    { id: "200", type: 0, name: "staff", topic: "mods only", nsfw: true, rate_limit_per_user: 30, permission_overwrites: [hide] },
    { id: "300", type: 2, name: "staff-vc", bitrate: 96000, user_limit: 0, rtc_region: null, permission_overwrites: [hide] },
    { id: "400", type: 4, name: "Secret", permission_overwrites: [hide] },
    { id: "500", type: 0, name: "secret-chat", parent_id: "400", permission_overwrites: [hide] },
];
const guild = (extra = {}) => ({ id: G, name: "g", owner_id: "9", roles: [{ id: G, permissions: VIEW }], channels: channels(), voice_states: [], ...extra });
const byId = list => Object.fromEntries(list.map(c => [c.id, c]));

// ---- READY
let ready = byId(gw("READY", { user: { id: ME, username: "u" }, guilds: [guild()], merged_members: [[{ user_id: ME, roles: [] }]] }).guilds[0].channels);
check("READY: visible channel untouched", mine(ready["100"]), null);
check("READY: hidden channels get my VIEW_CHANNEL overwrite", ["200", "300", "400", "500"].map(id => mine(ready[id])?.allow), [VIEW, VIEW, VIEW, VIEW]);
check("READY: icon rows keep their names; categories get the prefix", ["200", "300", "400"].map(id => ready[id].name), ["staff", "staff-vc", "🔒 Secret"]);
check("channel list: lock icon before the name", C.channelListName("200", "staff"), "[icons/Lock.svg] staff");
check("channel list: visible channels as they are", C.channelListName("100", "general"), "");
settings.store.showMode = 1;
check("eye-slash mode: icon after the name", C.channelListName("300", "staff-vc"), "staff-vc [icons/EyeSlash.svg]");
settings.store.showMode = 0;
check("stores see what Phoenix got", mine(ChannelStore.getChannel("200"))?.allow, VIEW);

// No channel list hook (Linux, macOS): the prefix marks them.
rows = 0;
ready = byId(gw("READY", { user: { id: ME, username: "u" }, guilds: [guild()], merged_members: [[{ user_id: ME, roles: [] }]] }).guilds[0].channels);
check("no channel list hook: prefix on every hidden channel", ["100", "200", "300"].map(id => ready[id].name), ["general", "🔒 staff", "🔒 staff-vc"]);
rows = 2;   // text rows only: voice rows get the prefix
ready = byId(gw("READY", { user: { id: ME, username: "u" }, guilds: [guild()], merged_members: [[{ user_id: ME, roles: [] }]] }).guilds[0].channels);
check("text rows only: voice row prefixed, text row not", ["200", "300"].map(id => ready[id].name), ["staff", "🔒 staff-vc"]);
rows = 3;
ready = byId(gw("READY", { user: { id: ME, username: "u" }, guilds: [guild()], merged_members: [[{ user_id: ME, roles: [] }]] }).guilds[0].channels);

// ---- CHANNEL_UPDATE from Discord
const up = gw("CHANNEL_UPDATE", { ...channels()[1], guild_id: G, topic: "new topic" });
check("CHANNEL_UPDATE of a hidden channel: revealed again", mine(up)?.allow, VIEW);
const granted = gw("CHANNEL_UPDATE", { ...channels()[4], guild_id: G, permission_overwrites: [] });
check("CHANNEL_UPDATE granting access: Discord's data stands", mine(granted), null);
check("...and it is no longer hidden", C.channelListName("500", "secret-chat"), "");
gw("CHANNEL_UPDATE", { ...channels()[4], guild_id: G });

// ---- turned off and on without a restart
injected.length = 0;
enabled = false;
C.syncOne("ShowHiddenChannels");
const restored = byId(injected.filter(f => f.t === "CHANNEL_UPDATE").map(f => f.d));
check("stop: each hidden channel handed back", Object.keys(restored).sort(), ["200", "300", "400", "500"]);
check("stop: as Discord sent them (no overwrite, no prefix)", ["200", "300", "400", "500"].map(id => [mine(restored[id]), restored[id].name]),
    [[null, "staff"], [null, "staff-vc"], [null, "Secret"], [null, "secret-chat"]]);
check("stop: topic from the latest update kept", restored["200"].topic, "new topic");
check("stop: guild id on every update", Object.values(restored).map(d => d.guild_id), [G, G, G, G]);
check("stop: stores have Discord's data again", mine(ChannelStore.getChannel("200")), null);
check("stop: no icon", C.channelListName("200", "staff"), "");
check("stop: Discord's events untouched", mine(gw("CHANNEL_UPDATE", { ...channels()[1], guild_id: G })), null);

injected.length = 0;
enabled = true;
C.syncOne("ShowHiddenChannels");
const again = byId(injected.filter(f => f.t === "CHANNEL_UPDATE").map(f => f.d));
check("start after login: hidden channels found in the stores, revealed", Object.keys(again).sort(), ["200", "300", "400", "500"]);
check("start: overwrite and category prefix", ["200", "400"].map(id => [mine(again[id])?.allow, again[id].name]), [[VIEW, "staff"], [VIEW, "🔒 Secret"]]);
check("start: no Cinder fields in the update", ["guildId", "isDM", "getGuildId"].some(k => k in again["200"]), false);
check("start: the icon is back", C.channelListName("200", "staff"), "[icons/Lock.svg] staff");

// ---- a setting changes: back to Discord's data, then revealed again with it
injected.length = 0;
settings.store.channelFilter = 1;   // voice channels only
await settle();
const ups = injected.filter(f => f.t === "CHANNEL_UPDATE").map(f => [f.d.id, !!mine(f.d)]);
check("filter change: all handed back, then only voice revealed", ups, [["200", false], ["300", false], ["400", false], ["500", false], ["300", true]]);
check("filter change: text channel no longer marked", C.channelListName("200", "staff"), "");
settings.store.channelFilter = 0;
await settle();
injected.length = 0;
settings.store.namePrefix = "[h] ";
await settle();
const named = injected.filter(f => f.t === "CHANNEL_UPDATE" && mine(f.d)).map(f => f.d.name);
check("prefix set: added on top of the icon", named, ["[h] staff", "[h] staff-vc", "[h] Secret", "[h] secret-chat"]);
settings.store.namePrefix = "";
await settle();

// ---- many channels: 50 per tick, the next ones later
const many = Array.from({ length: 120 }, (_, i) => ({ id: String(1000 + i), type: 0, name: `c${i}`, permission_overwrites: [hide] }));
enabled = false;
C.syncOne("ShowHiddenChannels");
await advance(500);
gw("GUILD_CREATE", { ...guild(), channels: [...channels(), ...many] });
injected.length = 0;
enabled = true;
C.syncOne("ShowHiddenChannels");
check("start: first batch of 50 right away", injected.length, 50);
await advance(50);
check("next tick: 50 more", injected.length, 100);
await advance(50);
check("then the rest", injected.length, 124);

// A setting change hands them back in three ticks; turned off before the last two went out: the
// stop sends them (and nothing is revealed again).
injected.length = 0;
settings.store.namePrefix = "x ";
check("setting change: first hand-back batch right away", injected.length, 50);
enabled = false;
C.syncOne("ShowHiddenChannels");
await advance(50); await advance(50); await advance(50); await advance(200);
const last = new Map();
for (const f of injected) last.set(f.d.id, f.d);
check("stop mid-change: every channel ends as Discord sent it", [...last.values()].filter(d => mine(d)).length, 0);
check("stop mid-change: all 124 handed back", last.size, 124);
check("stop mid-change: nothing left in the stores", [...last.keys()].filter(id => mine(ChannelStore.getChannel(id))).length, 0);
settings.store.namePrefix = "";
injected.length = 0;
enabled = true;
C.syncOne("ShowHiddenChannels");
await advance(50); await advance(50);
check("on again: all 124 revealed", new Set(injected.filter(f => mine(f.d)).map(f => f.d.id)).size, 124);

// ---- the lock screen
const modal = () => [...uiSlots].filter(([k, v]) => k.startsWith("modal:") && v).map(([k]) => k).pop();
const text = t => t?.t === "text" ? t.s : (t?.c ?? []).map(text).join("");
const modalText = () => { const k = modal(); return k ? text(JSON.parse(uiSlots.get(k))) : ""; };
const select = id => C.dispatchFlux("CHANNEL_SELECT", { channelId: id, guildId: G });
const refused = (id, status = 403) => C.http("res:GET /channels/:id/messages", `https://discord.com/api/v9/channels/${id}/messages?limit=50`, status, JSON.stringify({ message: "Missing Access", code: 50001 }));
await settle();
check("no modal yet", modal(), undefined);
select("100");
await settle();
check("visible channel: no lock screen", modal(), undefined);
select("200");
await settle();
check("hidden channel opened: lock screen", modal(), "modal:shc-lock-200");
const shown = modalText();
check("lock screen: name, topic, access line, tags", ["staff", "mods only", "You don't have access to this text channel.", "Age-restricted"].every(s => shown.includes(s)), true);
check("lock screen: details", ["Category", "None", "Created", "Slowmode", "30 seconds", "Hides inactive threads after", "3 days"].every(s => shown.includes(s)), true);
C.modalClosed("shc-lock-200");
uiSlots.clear();
refused("200");
select("200");
await settle();
check("same selection: not again", modal(), undefined);

select("100");
await settle();
select("300");
await settle();
check("hidden voice channel opened: lock screen", modal(), "modal:shc-lock-300");
check("voice lock screen: connected and voice details", ["Connected", "Nobody is connected right now.", "Bitrate", "96 kbps", "Unlimited", "Region", "Automatic"].every(s => modalText().includes(s)), true);
C.modalClosed("shc-lock-300");
uiSlots.clear();

// A select the plugin didn't know as hidden yet, then Discord refuses its messages.
select("100");
await settle();
gw("CHANNEL_CREATE", { id: "600", type: 0, name: "late", guild_id: G, permission_overwrites: [] });
select("600");
await settle();
gw("CHANNEL_UPDATE", { id: "600", type: 0, name: "late", guild_id: G, permission_overwrites: [hide] });
refused("600", 200);
check("fetch not refused: nothing", modal(), undefined);
refused("600");
check("refused right after the select: lock screen", modal(), "modal:shc-lock-600");
C.modalClosed("shc-lock-600");
uiSlots.clear();
refused("600");
check("refused again: once per selection", modal(), undefined);
select("100");
await settle();
gw("CHANNEL_UPDATE", { id: "600", type: 0, name: "late", guild_id: G, permission_overwrites: [] });
select("600");
await settle();
gw("CHANNEL_UPDATE", { id: "600", type: 0, name: "late", guild_id: G, permission_overwrites: [hide] });
await advance(2500);
refused("600");
check("refused long after the select (a background fetch): nothing", modal(), undefined);
refused("200");
check("refused for a channel not selected: nothing", modal(), undefined);

// The channel menu: hidden channels only.
const menu = id => { const kids = []; Plugin.contextMenus["channel-context"](kids, { channel: ChannelStore.getChannel(id), guild: { id: G } }); return kids; };
check("menu: visible channel has no item", menu("100").length, 0);
const item = menu("300")[0];
check("menu: hidden voice channel has Hidden Channel Info", item?.props?.label, "Hidden Channel Info");
item.props.action();
check("menu item opens the lock screen", modal(), "modal:shc-lock-300");
gw("VOICE_STATE_UPDATE", { user_id: "77", channel_id: "300", guild_id: G, session_id: "s", member: { user: { id: "77", username: "vcuser" }, nick: "Voicey", roles: [] } });
await advance(500);
check("voice lock screen: who is connected, by nick", ["Connected - 1", "Voicey"].every(s => modalText().includes(s)), true);

// Turned off: the lock screen closes, nothing opens.
enabled = false;
C.syncOne("ShowHiddenChannels");
C.modalClosed("shc-lock-300");
uiSlots.clear();
select("100");
await settle();
select("200");
await settle();
check("off: no lock screen", modal(), undefined);

check("durations", [formatDuration(4320, "minutes"), formatDuration(90, "seconds"), formatDuration(3600, "seconds")], ["3 days", "1 minute, 30 seconds", "1 hour"]);
done();
