// Node test: TypingIndicator's avatars and dots after a channel's name, through the real cinder.js and stores.
// Run: node runtime/test/typingindicator_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map(), urls = new Map();
let clock = 1000, pictures = true, redraws = 0, listRows = 2;   // listRows: __native.channelListRows()
const absent = new Set();   // the pictures that aren't there (yet)
const who = url => /(?:avatars|users)\/(\d+)/.exec(url)?.[1];
const C = bootCinder({
    now: () => clock, pluginEnabled: () => true,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    iconMarker: () => "[dots]",
    imageMarker: (url, w, h, radius, inText) => { urls.set(url, [w, h, radius, inText]); return pictures ? `[${who(url)}]` : ""; },
    imageReady: (url, w, h, radius) => pictures && urls.has(url) && w === 32 && h === 32 && radius === 16 && !absent.has(who(url)),
    channelNamesChanged: () => redraws++, channelListRows: () => listRows,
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
for (const id of ["2", "3", "4"]) absent.add(id);
check("only the avatars, and none is there yet: the dots", name(), "general [dots]");
const before = redraws;
absent.delete("3");
clock += 300; C.tick();
check("Phoenix is asked to draw again a moment later, once for all of them", redraws - before, 1);
check("one is there: it and the dots for the others", name(), "general [3][dots]");
absent.clear();
check("all are there", name(), "general [2][3][4]");
pictures = false;
check("a system that can't draw pictures in text: the dots, never nothing", name(), "general [dots]");
pictures = true;

// Shared pictures have a budget for the last minute.
Plugin.settings.store.indicatorMode = 3;
const channel = id => "3" + id.padStart(3, "0");
const rows = ids.map(id => { typing(id, channel(id)); return C.channelListName(channel(id), "c"); });
check("60 people get an avatar", rows.filter(r => /\[\d+\]/.test(r)).length, 60);
check("the others get the dots", [...new Set(rows.slice(60))], ["c [dots]"]);
Plugin.settings.store.indicatorMode = 2;
check("only the avatars, for somebody beyond the 60: the dots", C.channelListName(channel("70"), "c"), "c [dots]");
Plugin.settings.store.indicatorMode = 3;
check("who has one keeps it", C.channelListName(channel("10"), "c"), "c [10][dots]");
Plugin.settings.store.indicatorMode = 2;
absent.add("2"); absent.delete("3");
const gone = redraws;
for (let i = 0; i < 60; i++) { if (i % 20 === 0) for (const id of ["2", "3", "4"]) typing(id); name(); clock += 300; C.tick(); }
check("a picture that never comes: the dots stay, and nothing goes on for ever", [name(), redraws - gone <= 20 + 9], ["general [3][4][dots]", true]);
// Every redraw draws the whole window on Linux and macOS, where no channel row takes plugin names yet:
// nobody typing asks for one there.
const during = fn => { const b = redraws; fn(); return redraws - b; };
const runOut = () => { for (let i = 0; i < 12; i++) { clock += 1000; C.tick(); } };
runOut();
check("somebody typing draws the channel list again", during(() => typing("7")) > 0, true);
check("and so does their typing running out", during(runOut) > 0, true);
// Both an open thread and its parent count as current. A voice chat
// elsewhere still shows typing, and its own message clears the row.
flux("THREAD_CREATE", { id: "200", parent_id: "20", guild_id: "10", type: 11 });
flux("CHANNEL_CREATE", { id: "201", guild_id: "10", type: 2 });
C.openChannel("20");
C.paneChannel("200");
Plugin.settings.store.indicatorMode = 1;
Plugin.settings.store.includeCurrentChannel = false;
typing("3", "20"); typing("3", "200"); typing("3", "201");
check("parent and thread hidden, voice dots remain", [name(), name("200"), name("201")], ["", "", "general [dots]"]);
Plugin.settings.store.includeCurrentChannel = true;
check("include the open thread", name("200"), "general [dots]");
flux("MESSAGE_CREATE", { id: "501", channel_id: "201", guild_id: "10", content: "ok", author: { id: "3" } });
check("message ends typing in voice only", [name("201"), name("200")], ["", "general [dots]"]);
flux("USER_GUILD_SETTINGS_UPDATE", { guild_id: "10", channel_overrides: [{ channel_id: "20", muted: true }] });
check("thread follows a muted parent", name("200"), "");
Plugin.settings.store.includeMutedChannels = true;
check("include muted threads", name("200"), "general [dots]");
flux("THREAD_DELETE", { id: "200", guild_id: "10" });
flux("THREAD_CREATE", { id: "200", parent_id: "20", guild_id: "10", type: 11 });
check("a removed thread has no stale typing", name("200"), "");
typing("3", "200");
clock += 9001;
check("expired even before the next timer tick", name("200"), "");
check("typing again before the sweep refreshes the row", during(() => typing("3", "200")) > 0, true);
check("a duplicate event does not request another draw", during(() => typing("3", "200")), 0);
runOut();
listRows = 0;
check("no channel rows: typing draws nothing", during(() => typing("7")), 0);
check("no channel rows: running out draws nothing", during(runOut), 0);

// A single person in many servers can have a different picture in every row.
clock += 60_000;
C.tick();
listRows = 2;
Plugin.settings.store.indicatorMode = 3;
absent.clear();
urls.clear();
const servers = Array.from({ length: 62 }, (_, i) => String(100 + i));
for (const id of servers) flux("GUILD_CREATE", {
    id, owner_id: "9", roles: [{ id, permissions: "3072" }],
    channels: [{ id: "8" + id, guild_id: id, type: 0 }],
    members: [{ user: { id: "2", username: "u2" }, roles: [], avatar: "face" + id }],
});
function inServer(id) {
    const channel_id = "8" + id;
    flux("TYPING_START", { channel_id, guild_id: id, user_id: "2", timestamp: 1 });
    return name(channel_id);
}
const many = servers.map(inServer);
check("only sixty different server photos", [urls.size, many.filter(row => row === "general [dots]").length], [60, 2]);
clock += 59_999;
C.tick();
for (const id of servers.slice(0, 59)) inServer(id);
check("new picture still waits", [inServer(servers[60]), urls.size], ["general [dots]", 60]);
clock++;
C.tick();
check("a cold picture gives up its place", [inServer(servers[60]), urls.size], ["general [2][dots]", 61]);
check("recently drawn pictures stay", [inServer(servers[61]), inServer(servers[0]), urls.size], ["general [dots]", "general [2][dots]", 61]);
done();
