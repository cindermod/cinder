// Node test: TypingIndicator's avatars and dots after a channel's name, through the real cinder.js and stores.
// Run: node runtime/test/typingindicator_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map(), urls = new Map();
let clock = 1000, pictures = true, redraws = 0, listRows = 2;   // listRows: __native.channelListRows()
const absent = new Set();   // the pictures that aren't there (yet)
const who = url => /avatars\/(\d+)/.exec(url)?.[1];
const C = bootCinder({
    now: () => clock, pluginEnabled: () => true,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    iconMarker: () => "[dots]",
    imageMarker: (url, w, h, radius, inText) => { urls.set(url, [w, h, radius, inText]); return pictures ? `[${who(url)}]` : ""; },
    imageReady: (url, w, h, radius) => pictures && urls.has(url) && w === 32 && h === 32 && radius === 16 && !absent.has(who(url)),
    requestRedraw: () => redraws++, channelListRows: () => listRows,
});
const { default: Plugin } = await bundle("plugins/typingIndicator");
C.sync();
const flux = (type, d) => C.flux(type, JSON.stringify({ op: 0, t: type, d }));

const ids = Array.from({ length: 80 }, (_, i) => String(i + 2));
flux("READY", {
    user: { id: "1", username: "me" }, users: [...ids, "99"].map(id => ({ id, username: "u" + id, avatar: id === "99" ? null : "a" + id })),
    guilds: [{ id: "10", owner_id: "9", roles: [{ id: "10", permissions: "3072" }], channels: [{ id: "20", type: 0, name: "general" }, { id: "21", type: 2, name: "Voice" }, ...ids.map(id => ({ id: "3" + id.padStart(3, "0"), type: 0, name: "c" }))] }],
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
let before = redraws;
clock += 300; C.tick();
check("a text channel's row isn't built in a redraw, so none is asked for", redraws - before, 0);
for (const id of ["2", "3", "4"]) typing(id, "21");
check("the same in a voice channel", name("21"), "general [dots]");
before = redraws;
absent.delete("3");
clock += 300; C.tick();
check("there Phoenix is asked to draw again a moment later, once for all of them", redraws - before, 1);
check("one is there: it and the dots for the others", name(), "general [3][dots]");
absent.clear();
check("all are there", name(), "general [2][3][4]");
pictures = false;
check("a system that can't draw pictures in text: the dots, never nothing", name(), "general [dots]");
pictures = true;

// The places for pictures are for every plugin, and for as long as Discord runs.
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
for (let i = 0; i < 60; i++) { if (i % 20 === 0) for (const id of ["2", "3", "4"]) typing(id, "21"); name("21"); clock += 300; C.tick(); }
check("a picture that never comes: the dots stay, and nothing goes on for ever", [name("21"), redraws - gone > 0 && redraws - gone <= 20 + 9], ["general [3][4][dots]", true]);
// Every redraw draws the whole window on Linux and macOS, where no channel row takes plugin names yet:
// nobody typing asks for one there.
const during = fn => { const b = redraws; fn(); return redraws - b; };
const runOut = () => { for (let i = 0; i < 12; i++) { clock += 1000; C.tick(); } };
runOut();
check("somebody typing in a voice channel draws the channel list again", during(() => typing("7", "21")) > 0, true);
check("and so does their typing running out", during(runOut) > 0, true);
check("in a text channel nothing is drawn for it", during(() => typing("7")) + during(runOut), 0);
check("in one nobody knows it is", during(() => typing("7", "99")) > 0, true);
runOut();
listRows = 0;
check("no channel rows: typing draws nothing", during(() => typing("7", "21")), 0);
check("no channel rows: running out draws nothing", during(runOut), 0);
done();
