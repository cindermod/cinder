// Node test: TypingIndicator's avatars and dots after a channel's name, through the real cinder.js and stores.
// Run: node runtime/test/typingindicator_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map(), urls = new Map();
let pictures = true;
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    iconMarker: () => "[dots]",
    imageMarker: (url, w, h, radius, inText) => { urls.set(url, [w, h, radius, inText]); return pictures ? `[${/avatars\/(\d+)/.exec(url)[1]}]` : ""; },
});
const { default: Plugin } = await bundle("plugins/typingIndicator");
C.sync();
const flux = (type, d) => C.flux(type, JSON.stringify({ op: 0, t: type, d }));

const ids = Array.from({ length: 80 }, (_, i) => String(i + 2));
flux("READY", {
    user: { id: "1", username: "me" }, users: [...ids, "99"].map(id => ({ id, username: "u" + id, avatar: id === "99" ? null : "a" + id })),
    guilds: [{ id: "10", owner_id: "9", roles: [{ id: "10", permissions: "3072" }], channels: [{ id: "20", type: 0, name: "general" }, ...ids.map(id => ({ id: "3" + id.padStart(3, "0"), type: 0, name: "c" }))] }],
    merged_members: [[{ user_id: "1", roles: [] }]], relationships: [],
});
C.setSelected("20", "10");
const typing = (id, channel = "20") => flux("TYPING_START", { channel_id: channel, guild_id: "10", user_id: id, timestamp: 1 });
const name = (channel = "20") => C.channelListName(channel, "general");

check("nobody types", name(), "");
typing("2"); typing("3"); typing("1");
check("Vencord's default: avatars and dots, not one's own", name(), "general [2][3][dots]");
check("drawn as TypingTweaks does, so both share a picture", [...urls.values()][0], [32, 32, 16, true]);
typing("4"); typing("5");
check("three avatars at most", name(), "general [2][3][4][dots]");
Plugin.settings.store.indicatorMode = 1;
check("only the dots", name(), "general [dots]");
Plugin.settings.store.indicatorMode = 2;
check("only the avatars", name(), "general [2][3][4]");
pictures = false;
check("a system that can't draw pictures in text: the dots, never nothing", name(), "general [dots]");
pictures = true;

// The places for pictures are for every plugin, and for as long as Discord runs.
Plugin.settings.store.indicatorMode = 3;
const channel = id => "3" + id.padStart(3, "0");
const rows = ids.map(id => { typing(id, channel(id)); return C.channelListName(channel(id), "c"); });
check("60 people get an avatar", rows.filter(r => /\[\d+\]/.test(r)).length, 60);
check("the others get the dots", [...new Set(rows.slice(60))], ["c [dots]"]);
check("who has one keeps it", C.channelListName(channel("10"), "c"), "c [10][dots]");
done();
