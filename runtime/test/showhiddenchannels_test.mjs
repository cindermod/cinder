// Node test: ShowHiddenChannels. Hidden channels get a local VIEW_CHANNEL overwrite in READY,
// GUILD_CREATE and CHANNEL_* (the filter applied); the name gets the lock icon in the channel list
// where Cinder draws plugin names there, else a "🔒 " prefix; turning the plugin off and on (and
// changing a setting, once the changes settle) hands the channels to Phoenix again as
// CHANNEL_UPDATEs, 50 per tick and the open server's first, with no restart; queued updates are
// looked up when they go, so a newer Discord event wins; nothing is sent to Discord for a hidden channel; the lock screen modal opens once per selection of a hidden channel, after a refused
// message fetch only right after a select, and from the channel menu.
// Run: node runtime/test/showhiddenchannels_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
const injected = [];
const uiSlots = new Map();
let now = 1000;
let rows = 3;   // __native.channelListRows(): voice and text rows
let enabled = true;
let redraws = 0;
const closed = [];
const C = bootCinder({
    requestRedraw: () => { redraws++; },
    now: () => now, pluginEnabled: name => name !== "ShowHiddenChannels" || enabled,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    dataLoad: () => "{}", dataSave: () => { },
    inject: frame => { injected.push(JSON.parse(frame)); return true; },
    channelListRows: () => rows,
    iconMarker: (path, svg) => `[${path || "svg"}]`,
    uiSet: (slot, json) => uiSlots.set(slot, json),
    modalOpen: () => true, modalClose: key => { closed.push(key); return true; },
});
const [{ default: Plugin, settings, formatDuration, hidden }, { ChannelStore, FluxDispatcher, PermissionStore, VoiceStateStore }] = await bundle(["plugins/showHiddenChannels", "@webpack/common"]);
C.sync();

const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); C.tick?.(); };
const advance = async ms => { now += ms; await settle(); };
const drain = async () => { for (let i = 0; i < 30; i++) await advance(50); };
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

// ---- 2.0.101989: the guild being viewed comes as INITIAL_GUILD before READY, and READY carries it
// without its channels. Phoenix keeps what that frame carries: as the account of the last login
// (one of the guild's members), its hidden channels are revealed in it.
settings.store.lastUser = ME;
const viewed = (id, members) => ({ id, name: "viewed", owner_id: "7", roles: [{ id, permissions: VIEW }],
    channels: [{ id: id + "0", type: 0, name: "lobby", permission_overwrites: [] }, { id: id + "1", type: 0, name: "mods", permission_overwrites: [{ ...hide, id }] }],
    members });
const inflight = gw("INITIAL_GUILD", viewed("19", [{ user: { id: ME, username: "u" }, roles: [] }]));
check("INITIAL_GUILD before READY, as the last login's account: revealed in the frame", [mine(inflight.channels[0]), mine(inflight.channels[1])?.allow], [null, VIEW]);
check("...and marked", C.channelListName("191", "mods"), "[icons/Lock.svg] mods");
const other = gw("INITIAL_GUILD", viewed("29", [{ user: { id: "77", username: "x" }, roles: [] }]));
check("...not when that account isn't among its members", mine(other.channels[1]), null);
// Without the last login's account (the first start, or another account): passed on as it came,
// and its hidden channels follow READY.
settings.store.lastUser = "";
const early = gw("INITIAL_GUILD", { id: "9", name: "viewed", owner_id: "7", roles: [{ id: "9", permissions: VIEW }],
    channels: [{ id: "900", type: 0, name: "lobby", permission_overwrites: [] }, { id: "901", type: 0, name: "mods", permission_overwrites: [{ ...hide, id: "9" }] }],
    members: [{ user: { id: ME, username: "u" }, roles: [] }] });
check("INITIAL_GUILD before READY: passed on as it came", mine(early.channels[1]), null);
// In a big account Cinder's stores have READY only a good while after the plugin.
const big = JSON.stringify({ op: 0, t: "READY", d: { session_id: "s1", user: { id: ME, username: "u" }, guilds: [guild(), ...["9", "19"].map(id => ({ id, name: "viewed", owner_id: "7", roles: [{ id, permissions: VIEW }] }))], merged_members: [[{ user_id: ME, roles: [] }], [{ user_id: ME, roles: [] }], [{ user_id: ME, roles: [] }]] } });
const changed = C.intercept("READY", big) || big;
await advance(1000);
C.flux("READY", changed);
check("READY without its channels: the guild revealed before it stays marked", C.channelListName("191", "mods"), "[icons/Lock.svg] mods");
injected.length = 0;
await advance(50);
await advance(50);
check("...those passed on as they came handed over once READY is through (not the one revealed in it)", injected.filter(f => f.t === "CHANNEL_UPDATE").map(f => [f.d.id, mine(f.d)?.allow]), [["291", VIEW], ["901", VIEW]]);
check("...and marked", C.channelListName("901", "mods"), "[icons/Lock.svg] mods");
check("the login's account is kept for the next start", settings.store.lastUser, ME);
// The connection was lost, and Discord starts a new session: the same again, with the account known.
gw("INITIAL_GUILD", viewed("19", [{ user: { id: ME, username: "u" }, roles: [] }]));
gw("READY", { user: { id: ME, username: "u" }, guilds: [guild(), { id: "19", name: "viewed", owner_id: "7", roles: [{ id: "19", permissions: VIEW }] }], merged_members: [[{ user_id: ME, roles: [] }], [{ user_id: ME, roles: [] }]] });
check("a new session after a lost connection: the open server's stay marked", C.channelListName("191", "mods"), "[icons/Lock.svg] mods");
check("...and nothing goes to Discord for them", C.http("block:POST /channels/:id/typing", "/api/v9/channels/191/typing", 0, ""), "BLOCK");
for (const id of ["9", "19", "29"]) gw("GUILD_DELETE", { id });
// Turned on in the middle of a session: no READY says who you are, and the next start still has to know.
settings.store.lastUser = "";
enabled = false; C.sync(); await drain();
enabled = true; C.sync(); await drain();
check("turned on after the login: the account is kept for the next start too", settings.store.lastUser, ME);
injected.length = 0;

// ---- Discord sends hidden channels obfuscated (flags 1 << 17, maybe without a name), and Phoenix
// (2.0.101989, live) leaves those out of the list whatever their overwrites say.
const OBF = 1 << 17;
const obf = byId(gw("READY", { user: { id: ME, username: "u" }, guilds: [{ id: "3", name: "o", owner_id: "9", roles: [{ id: "3", permissions: VIEW }],
    channels: [{ id: "30", type: 0, name: "open", flags: 0, permission_overwrites: [] },
               { id: "31", type: 0, name: "shut", flags: OBF | 2, permission_overwrites: [{ ...hide, id: "3" }] },
               { id: "32", type: 0, flags: OBF, permission_overwrites: [{ ...hide, id: "3" }] }] }],
    merged_members: [[{ user_id: ME, roles: [] }]] }).guilds[0].channels);
check("obfuscated hidden channels go on without the flag (other flags kept)", [obf["30"].flags, obf["31"].flags, obf["32"].flags], [0, 2, 0]);
check("...a nameless one gets a name", [obf["31"].name, obf["32"].name], ["shut", "hidden"]);
check("...and the original keeps Discord's flag for the lock screen", hidden.get("31")?.flags, OBF | 2);
gw("GUILD_DELETE", { id: "3" });
injected.length = 0;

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
await advance(600);
const ups = injected.filter(f => f.t === "CHANNEL_UPDATE").map(f => [f.d.id, !!mine(f.d)]);
check("filter change: all handed back, then only voice revealed", ups, [["200", false], ["300", false], ["400", false], ["500", false], ["300", true]]);
check("filter change: text channel no longer marked", C.channelListName("200", "staff"), "");
settings.store.channelFilter = 0;
await advance(600);
injected.length = 0;
settings.store.namePrefix = "[";
await advance(100);
settings.store.namePrefix = "[h";
await advance(100);
check("prefix typed: nothing handed back while the changes go on", injected.length, 0);
settings.store.namePrefix = "[h] ";
await advance(599);
check("...nor just before they settle", injected.length, 0);
await advance(1);
const named = injected.filter(f => f.t === "CHANNEL_UPDATE" && mine(f.d)).map(f => f.d.name);
check("prefix set: added on top of the icon", named, ["[h] staff", "[h] staff-vc", "[h] Secret", "[h] secret-chat"]);
check("prefix set: one hand-back and one reveal for the three changes", injected.length, 8);
settings.store.namePrefix = "";
await advance(600);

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
await advance(600);
check("setting change, settled: first hand-back batch right away", injected.length, 50);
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

// ---- a newer Discord event while updates wait: it wins, no queued frame goes over it
await advance(500);
injected.length = 0;
settings.store.namePrefix = "y ";
await advance(600);   // the hand-back starts: 50 now, the rest in two ticks
check("hand-back started", injected.length, 50);
gw("CHANNEL_UPDATE", { ...many[110], guild_id: G, topic: "fresh" });
gw("CHANNEL_UPDATE", { ...many[115], guild_id: G, permission_overwrites: [] });   // access granted
await drain();
check("newer update during the hand-back: Discord's topic kept, still revealed",
    [ChannelStore.getChannel("1110").topic, mine(ChannelStore.getChannel("1110"))?.allow], ["fresh", VIEW]);
check("...and no queued frame for it went out", injected.filter(f => f.d.id === "1110").length, 0);
check("access granted during the hand-back: Discord's data stands",
    [mine(ChannelStore.getChannel("1115")), C.channelListName("1115", "c115")], [null, ""]);
check("the others handed back and revealed again", new Set(injected.filter(f => mine(f.d)).map(f => f.d.id)).size, 122);
settings.store.namePrefix = "";
await advance(600); await drain();

// Stopped, then a channel deleted (the plugin's handlers are off) while its hand-back waits.
injected.length = 0;
enabled = false;
redraws = 0;
C.syncOne("ShowHiddenChannels");
check("stop: first hand-back batch right away", injected.length, 50);
check("no redraw while batches wait", redraws, 0);
gw("CHANNEL_DELETE", { id: "1119", guild_id: G, type: 0 });
await advance(50); await advance(50);
check("deleted during the hand-back: no update for it", injected.some(f => f.d.id === "1119"), false);
check("...nor back in the stores", ChannelStore.getChannel("1119"), undefined);
check("the others handed back", injected.length, 122);
check("redraw once the last batch went", redraws, 1);

// Leaving a server: its channels are forgotten (nothing handed back for them later).
enabled = true;
C.syncOne("ShowHiddenChannels");
await advance(50); await advance(50); await advance(50);
gw("GUILD_CREATE", { ...guild(), id: "2", channels: [{ id: "2200", type: 0, name: "g2-staff", guild_id: "2", permission_overwrites: [{ ...hide, id: "2" }] }], roles: [{ id: "2", permissions: VIEW }] });
check("second server: hidden channel revealed", C.channelListName("2200", "g2-staff"), "[icons/Lock.svg] g2-staff");
gw("GUILD_DELETE", { id: "2" });
check("left the server: no longer marked", C.channelListName("2200", "g2-staff"), "");
injected.length = 0;
enabled = false;
C.syncOne("ShowHiddenChannels");
await advance(50); await advance(50); await advance(50);
check("stop after leaving: nothing handed back for that server", injected.some(f => f.d.guild_id === "2"), false);
enabled = true;
C.syncOne("ShowHiddenChannels");
await advance(50); await advance(50); await advance(50);

// ---- the store scan: a slice per tick
enabled = false;
C.syncOne("ShowHiddenChannels");
await advance(500);
const lots = Array.from({ length: 1600 }, (_, i) => ({ id: String(5000 + i), type: 0, name: `v${i}`, permission_overwrites: i >= 1590 ? [{ ...hide, id: "3" }] : [] }));
gw("GUILD_CREATE", { ...guild(), id: "3", channels: lots, roles: [{ id: "3", permissions: VIEW }] });
injected.length = 0;
enabled = true;
C.syncOne("ShowHiddenChannels");
check("start: channels past the first slice not looked at yet", C.channelListName("6595", "v1595"), "");
await advance(0);
check("next tick: the rest of the scan", C.channelListName("6595", "v1595"), "[icons/Lock.svg] v1595");
await drain();
check("...and revealed", injected.filter(f => f.d.guild_id === "3" && mine(f.d)).length, 10);

// ---- the open server's channels go first, both ways (here they are the last ones in the stores)
const firstTen = () => injected.slice(0, 10).map(f => [f.d.guild_id, !!mine(f.d)]);
const ten = on => Array.from({ length: 10 }, () => ["3", on]);
C.setSelected("5000", "3");
injected.length = 0;
enabled = false;
C.syncOne("ShowHiddenChannels");
check("stop: the open server's channels handed back first", firstTen(), ten(false));
await drain();
injected.length = 0;
enabled = true;
C.syncOne("ShowHiddenChannels");
await advance(0);   // its hidden ones are past the scan's first slice
check("start: the open server's channels revealed first", firstTen(), ten(true));
await drain();
check("...and the others after them", injected.some(f => f.d.guild_id === G && mine(f.d)), true);
C.setSelected(undefined);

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

// Another server and back: Discord selects the server's last channel again.
const opens = async id => { uiSlots.clear(); select(id); await settle(); const m = modal(); if (m) C.modalClosed(m.slice(6)); uiSlots.clear(); return m; };
gw("GUILD_CREATE", { ...guild(), id: "4", channels: [{ id: "4100", type: 0, name: "elsewhere", permission_overwrites: [] }, { id: "4200", type: 0, name: "closed", permission_overwrites: [{ ...hide, id: "4" }] }], roles: [{ id: "4", permissions: VIEW }] });
await opens("4100");
check("another server and back to the hidden channel: not again", await opens("200"), undefined);
check("a hidden channel of that other server: its lock screen", await opens("4200"), "modal:shc-lock-4200");
check("...and back: not again", await opens("200"), undefined);
await opens(null);
check("private messages and back: not again", await opens("200"), undefined);
await opens("100");
check("another channel of the server, then the hidden one: again", await opens("200"), "modal:shc-lock-200");
await opens("100");
await opens("4100");
await opens("100");
check("the hidden one opened anew after a visit elsewhere: again", await opens("200"), "modal:shc-lock-200");
gw("GUILD_DELETE", { id: "4" });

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

// ---- a click on a hidden voice channel in the channel list
C.modalClosed("shc-lock-300");
const click = async id => { const kept = C.channelClick(id, "1"); const atOnce = modal(); await advance(50); return [kept, atOnce, modal()]; };
check("a click on a visible channel, and on a hidden text channel: Discord's", [await click("100"), await click("200")], [[false, undefined, undefined], [false, undefined, undefined]]);
check("on a hidden voice channel: not Discord's, the lock screen comes right after", await click("300"), [true, undefined, "modal:shc-lock-300"]);
C.modalClosed("shc-lock-300");
gw("VOICE_STATE_UPDATE", { user_id: ME, channel_id: "300", guild_id: G, session_id: "s1" });
check("... but Discord's when an admin moved you in", await click("300"), [false, undefined, undefined]);
gw("VOICE_STATE_UPDATE", { user_id: ME, channel_id: null, guild_id: G, session_id: "s1" });

// ---- nothing is sent to Discord for a hidden channel
const join = channel_id => { const r = C.intercept("send:4", JSON.stringify({ op: 4, d: { guild_id: G, channel_id, self_mute: true, self_deaf: false } })); return r ? JSON.parse(r).d : "same"; };
check("joining a hidden voice channel: sent as staying out of voice", [join("300").channel_id, join("300").self_mute], [null, true]);
check("joining a visible channel: unchanged", join("100"), "same");
check("leaving voice: unchanged", join(null), "same");
gw("CHANNEL_CREATE", { id: "700", type: 2, name: "lounge", guild_id: G, permission_overwrites: [] });
gw("VOICE_STATE_UPDATE", { user_id: ME, channel_id: "700", guild_id: G, session_id: "s1" });
check("in voice elsewhere: the join stays in that channel", [join("300").channel_id, join("300").guild_id], ["700", G]);
gw("VOICE_STATE_UPDATE", { user_id: ME, channel_id: "300", guild_id: G, session_id: "s1" });
check("moved into the hidden channel by an admin: its updates go through", join("300"), "same");
gw("VOICE_STATE_UPDATE", { user_id: ME, channel_id: null, guild_id: G, session_id: "s1" });

const blocks = (route, path) => C.http("block:" + route, path, 0, "") === "BLOCK";
check("typing, sending, acking, posting in a hidden channel: blocked", [
    blocks("POST /channels/:id/typing", "/api/v9/channels/200/typing"),
    blocks("POST /channels/:id/messages", "/api/v9/channels/200/messages"),
    blocks("POST /channels/:id/messages/:id/ack", "/api/v9/channels/200/messages/9/ack"),
    blocks("POST /channels/:id/threads", "/api/v9/channels/200/threads")], [true, true, true, true]);
check("...in a visible channel: not", blocks("POST /channels/:id/messages", "/api/v9/channels/100/messages"), false);
const fetchBlocked = id => blocks("GET /channels/:id/messages", `/api/v9/channels/${id}/messages?limit=50`);
C.modalClosed("shc-lock-300");
select("100");
await settle();
select("200");
await settle();
C.modalClosed("shc-lock-200");
check("messages of a hidden channel (its lock screen shown): not fetched", fetchBlocked("200"), true);
check("...of one not selected: not fetched", fetchBlocked("300"), true);
check("...of a visible channel: fetched", fetchBlocked("100"), false);
select("100");
await settle();
gw("CHANNEL_CREATE", { id: "650", type: 0, name: "racy", guild_id: G, permission_overwrites: [] });
select("650");
await settle();
gw("CHANNEL_UPDATE", { id: "650", type: 0, name: "racy", guild_id: G, permission_overwrites: [hide] });
check("selected before it was known hidden: fetched (its refusal opens the lock screen)", fetchBlocked("650"), false);
refused("650");
check("...refused: lock screen", modal(), "modal:shc-lock-650");
check("...then not fetched again", fetchBlocked("650"), true);
C.modalClosed("shc-lock-650");
uiSlots.clear();

// Another lock screen opened before the first one's close came back: turning off still closes it.
menu("300")[0].props.action();
menu("200")[0].props.action();
C.modalClosed("shc-lock-300");
closed.length = 0;
enabled = false;
C.syncOne("ShowHiddenChannels");
check("off: the open lock screen is closed", closed, ["shc-lock-200"]);
C.modalClosed("shc-lock-200");
enabled = true;
C.syncOne("ShowHiddenChannels");
await advance(500);

// Phoenix keeps its message box in a revealed channel: what is sent there is refused, with a note
// only you see; other channels send as before.
const notes = [];
const onCreate = a => notes.push(a);
FluxDispatcher.subscribe("MESSAGE_CREATE", onCreate);
check("send: refused in a revealed channel, with a note", [C.refuseSend("x", "200"), notes.length, notes[0]?.message?.content, notes[0]?.message?.flags],
    [true, 1, "You can't send messages in a hidden channel.", 64]);
check("send: other channels go through", [C.refuseSend("x", "100"), notes.length], [false, 1]);
FluxDispatcher.unsubscribe("MESSAGE_CREATE", onCreate);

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
check("off: sending is not refused", C.refuseSend("x", "200"), false);

check("durations", [formatDuration(4320, "minutes"), formatDuration(90, "seconds"), formatDuration(3600, "seconds")], ["3 days", "1 minute, 30 seconds", "1 hour"]);
// ---- a big server: 500 voice channels, 2,000 people in voice, 40 roles of yours. Discord waits for
// these events, so your roles are added up once per server, and who is in voice is only looked at for the
// filter that needs it, once.
{
    enabled = true;
    C.syncOne("ShowHiddenChannels");
    settings.store.channelFilter = 0;
    await drain();
    const big = "77", roles = Array.from({ length: 40 }, (_, i) => ({ id: `r${i}`, permissions: "0" }));
    const list = Array.from({ length: 500 }, (_, i) => ({ id: `770${i}`, type: 2, name: `v${i}`, permission_overwrites: [{ ...hide, id: big }] }));
    const server = { id: big, name: "big", owner_id: "9", roles: [{ id: big, permissions: VIEW }, ...roles], channels: list,
        members: [{ user: { id: ME, username: "u" }, roles: roles.map(r => r.id) }],
        voice_states: Array.from({ length: 2000 }, (_, i) => ({ user_id: `p${i}`, channel_id: `770${i % 250}`, session_id: "s" })) };
    const RealBigInt = globalThis.BigInt, some = Array.prototype.some, states = VoiceStateStore.getVoiceStates;
    let numbers = 0, people = 0, copies = 0;
    globalThis.BigInt = Object.assign(v => { numbers++; return RealBigInt(v); }, { prototype: RealBigInt.prototype });
    Array.prototype.some = function (fn, self) { return some.call(this, (v, i, a) => { if (v?.user_id || v?.channelId) people++; return fn.call(self, v, i, a); }); };
    VoiceStateStore.getVoiceStates = g => { copies++; return states(g); };
    const intercepted = (t, d) => { numbers = people = copies = 0; const r = C.intercept(t, JSON.stringify({ op: 0, t, d })); return r ? JSON.parse(r).d : d; };

    let out = intercepted("GUILD_CREATE", server);
    check("a big server: all its hidden channels are shown", out.channels.filter(mine).length, 500);
    check(`${numbers} permission numbers read for 500 channels`, numbers <= 41 + 500 * 6, true);
    C.flux("GUILD_CREATE", JSON.stringify({ op: 0, t: "GUILD_CREATE", d: server }));
    out = intercepted("CHANNEL_UPDATE", { ...list[3], guild_id: big, name: "renamed" });
    check("a changed channel is shown, without looking at who is in voice", [!!mine(out), copies, people], [true, 0, 0]);

    // 40 servers with random roles and overwrites: hidden is exactly what the stores' own permissions say you can't see.
    let seed = 7;
    const rnd = n => (seed = Math.imul(seed ^ seed >>> 15, 0x2c1b3c6d) + 0x9e3779b9 >>> 0, seed % n), bits = () => rnd(12) === 0 ? "8" : rnd(2) ? VIEW : "0";
    const differ = [];
    let total = 0;
    for (let g = 0; g < 40; g++) {
        const gid = `88${g}`, its = Array.from({ length: 6 }, (_, k) => ({ id: `${gid}r${k}`, permissions: bits() })), list = Array.from({ length: 25 }, (_, k) => ({
            id: `${gid}0${k}`, type: 0, name: "c", permission_overwrites: [gid, ...its.map(r => r.id), ME, "other"].filter(() => rnd(3) === 0)
                .map(id => { const x = rnd(3); return { id, type: id === ME || id === "other" ? 1 : 0, allow: x === 0 ? VIEW : "0", deny: x === 1 ? VIEW : "0" }; }) }));
        const s = { id: gid, name: "r", owner_id: rnd(10) ? "9" : ME, roles: [{ id: gid, permissions: bits() }, ...its], channels: list, voice_states: [],
            members: [{ user: { id: ME, username: "u" }, roles: its.filter(() => rnd(2)).map(r => r.id) }] };
        C.flux("GUILD_CREATE", JSON.stringify({ op: 0, t: "GUILD_CREATE", d: s }));
        const can = new Set(list.filter(c => PermissionStore.can(1n << 10n, ChannelStore.getChannel(c.id))).map(c => c.id));
        C.intercept("GUILD_CREATE", JSON.stringify({ op: 0, t: "GUILD_CREATE", d: s }));
        for (const c of list) { total++; if (hidden.has(c.id) === can.has(c.id)) differ.push(c.id); }
    }
    check(`${total} channels with random permissions: hidden is what you can't see`, differ, []);

    settings.store.channelFilter = 2;   // voice channels with users
    await drain();
    out = intercepted("GUILD_CREATE", server);
    check("voice channels with users: those", out.channels.filter(mine).length, 250);
    check(`${people} of 2,000 people looked at once more`, people <= 2000, true);
    out = intercepted("CHANNEL_UPDATE", { ...list[3], guild_id: big });
    const empty = intercepted("CHANNEL_UPDATE", { ...list[499], guild_id: big });
    check("a changed channel with users is shown, one without isn't", [!!mine(out), !!mine(empty)], [true, false]);
    globalThis.BigInt = RealBigInt; Array.prototype.some = some; VoiceStateStore.getVoiceStates = states;
}

// ---- the choice as Cinder stored it before it used Vencord's values
for (const [old, now] of [["voice", 1], ["voiceWithUsers", 2], ["all", 0]]) {
    enabled = false; C.syncOne("ShowHiddenChannels");
    stored.set("ShowHiddenChannels.channelFilter", JSON.stringify(old));
    enabled = true; C.syncOne("ShowHiddenChannels");
    check(`an old "${old}" becomes ${now}`, stored.get("ShowHiddenChannels.channelFilter"), String(now));
}
done();
