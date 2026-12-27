// Node test: QuickReply through the real cinder.js, stores and keybinds. Ctrl+Up/Down walks the
// replyable messages of the selected channel and starts a reply to each (Phoenix's Reply command),
// Ctrl+Shift+Up/Down walks your own and starts an edit, as Vencord's getNextMessage: deleted,
// ephemeral, non-replyable and (by default) blocked users' messages are skipped.
// Run: node runtime/test/quickreply_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map(), wants = new Map();
const navigated = [], logs = [];
let enabled = true, clicksOn = true, drops = 0;
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => enabled, log: (lvl, m) => logs.push(String(m)), messageClicksOn: () => clicksOn,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    keyWant: (vk, mods, on) => { const k = `${vk}:${mods}`; wants.set(k, (wants.get(k) ?? 0) + (on ? 1 : -1)); },
    navigate: p => { navigated.push(p); return true; },
    dropKeyCommands: () => { drops++; return true; },
});
// One bundle, so the plugin and MessageActions share the stores.
const [{ default: Plugin, isOffScreen, viewAnchor }, { MessageActions }] = await bundle(["plugins/quickReply/index.ts", "@webpack/common"]);
C.sync();
// What Phoenix would be asked to run. Core only takes these during a message click so far; the
// keydown side is native work still to come, so the test takes them at any time.
let cmds = [];
const realQueue = C.queueUiCommand;
C.queueUiCommand = c => { cmds.push(c); return true; };

// Me ("1"), "5" blocked. g1: c1 and c2 can be sent in, c1ro can't. dm: a DM with "2".
const P = b => String(b.reduce((a, x) => a | (1n << BigInt(x)), 0n));
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" },
    relationships: [{ id: "5", type: 2 }],
    guilds: [{ id: "g1", owner_id: "9", roles: [{ id: "g1", permissions: P([10, 11]) }],
        channels: [{ id: "c1", type: 0 }, { id: "c2", type: 0 }, { id: "c3", type: 0 }, { id: "c1ro", type: 0, permission_overwrites: [{ id: "g1", type: 0, allow: "0", deny: P([11]) }] }] }],
    merged_members: [[{ user_id: "1", roles: [] }]],
    private_channels: [{ id: "dm", type: 1, recipient_ids: ["2"] }],
} }));
const msg = (channel_id, id, author, extra = {}) => C.flux("MESSAGE_CREATE", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", d: {
    id, channel_id, guild_id: channel_id === "dm" ? undefined : "g1", type: 0, content: `m${id}`, flags: 0, author: { id: author, username: `u${author}` }, ...extra,
} }));
// c1, oldest first: 101 by 2, 102 mine, 103 by blocked 5, 104 ephemeral, 105 a call (not replyable), 106 by 2.
msg("c1", "101", "2"); msg("c1", "102", "1"); msg("c1", "103", "5"); msg("c1", "104", "2", { flags: 64 }); msg("c1", "105", "2", { type: 3 }); msg("c1", "106", "2");
msg("c2", "201", "2"); msg("c1ro", "301", "2"); msg("dm", "401", "1"); msg("dm", "402", "2");

const UP = "38", DOWN = "40";
const press = (vk, shift = false, held = false) => { cmds = []; C.keyDown(vk, shift ? "3" : "1", held ? "1" : "0"); return cmds.map(c => c.cmd === "reply" ? `reply ${c.id}${c.mention ? "" : " (no ping)"}` : `${c.cmd} ${c.id}`).join(", ") || "nothing"; };
const walk = (keys, shift = false) => keys.map(k => press(k, shift));
const hold = (vk, n, shift = false) => Array.from({ length: n }, (_, i) => press(vk, shift, i > 0));   // the first press, then repeats

check("Ctrl+Up/Down and Ctrl+Shift+Up/Down are its keybinds", [...wants].filter(([, c]) => c > 0).map(([k]) => k).sort(), ["38:1", "38:3", "40:1", "40:3"]);
C.setSelected("c1");
check("Ctrl+Up: newest first, then older, skipping ephemeral, a call and the blocked user; past the oldest, nothing",
    walk([UP, UP, UP, UP]), ["reply 106", "reply 102", "reply 101", "nothing"]);
check("after running out, Ctrl+Up starts at the newest again", press(UP), "reply 106");
press(UP); press(UP); press(UP);
check("a held key stops at the oldest message, and going back down goes on from there",
    [hold(UP, 6), hold(DOWN, 4)], [["reply 106", "reply 102", "reply 101", "nothing", "nothing", "nothing"], ["reply 102", "reply 106", "nothing", "nothing"]]);
check("... at the end a new press runs out, its repeats don't start over, the next press does",
    [hold(DOWN, 3), press(UP)], [["nothing", "nothing", "nothing"], "reply 106"]);
check("... held edits stop too", [hold(UP, 3, true), press(UP, true), press(UP, true)], [["edit 102", "nothing", "nothing"], "nothing", "edit 102"]);
press(UP, true);
check("Ctrl+Down goes back toward the newest", walk([UP, DOWN, DOWN]), ["reply 102", "reply 106", "nothing"]);
check("Ctrl+Shift+Up: only your own messages, as edits", walk([UP, UP], true), ["edit 102", "nothing"]);
check("the edit and reply places are separate", walk([UP, UP]), ["reply 106", "reply 102"]);

C.flux("MESSAGE_CREATE", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", d: { id: "107", channel_id: "c1", guild_id: "g1", type: 19, content: "re", flags: 0, author: { id: "1", username: "me" } } }));
check("you sent a message there (the reply went out): the next Ctrl+Up starts at the newest, now yours", press(UP), "reply 107");
press(UP, true);
C.flux("MESSAGE_UPDATE", JSON.stringify({ op: 0, t: "MESSAGE_UPDATE", d: { id: "107", channel_id: "c1", guild_id: "g1", content: "re!", author: { id: "1", username: "me" } } }));
check("the edited message changed (edit saved): Ctrl+Shift+Up starts at the newest again", press(UP, true), "edit 107");

C.setSelected("c2");
check("another channel: starts at its newest", press(UP), "reply 201");
C.setSelected("c1");
check("back again: starts over too", press(UP), "reply 107");

C.setSelected("c1ro");
check("a server channel you can't send in: nothing", [press(UP), press(UP, true)], ["nothing", "nothing"]);
C.setSelected("dm");
check("a DM: replies and edits work", [press(UP), press(UP, true)], ["reply 402", "edit 401"]);

C.setSelected("c1");
Plugin.settings.store.ignoreBlockedAndIgnored = false;
check("blocked users included when the setting is off", walk([UP, UP, UP, UP, UP]), ["reply 107", "reply 106", "reply 103", "reply 102", "reply 101"]);
Plugin.settings.store.shouldMention = 0;
check("Ping reply: Disabled", walk([UP, UP]), ["nothing", "reply 107 (no ping)"]);

// Off-screen: more than 10 newer messages in the channel. c3: 15 messages by "2", 501 the oldest,
// then 516 and 517 mine.
for (let i = 1; i <= 15; i++) msg("c3", String(500 + i), "2");
msg("c3", "516", "1"); msg("c3", "517", "1");
Plugin.settings.store.shouldMention = 2;
C.setSelected("c3");
navigated.length = 0;
const r = walk(Array(12).fill(UP));
check("Ctrl+Up through c3: 517 down to 506", [r[0], r[11]], ["reply 517", "reply 506"]);
check("the first 11 are on screen; the 12th (11 newer) is the one jump, in its server", navigated, ["/channels/g1/c3/506"]);
check("the view is now at 506: within 10 of it is on screen, the newest is not", [isOffScreen("c3", "501"), isOffScreen("c3", "516"), isOffScreen("c3", "517")], [false, false, true]);
check("a message not loaded: no jump", isOffScreen("c3", "999"), false);
navigated.length = 0;
walk([UP, UP, UP, UP, UP]);
check("further up from 506 (to 501): within 10 of the view, no new jump", navigated, []);
navigated.length = 0;
check("Ctrl+Down back toward the newest: no jump within 10 of the view (to 516), one jump back at 517",
    [walk(Array(15).fill(DOWN)).at(-1), navigated.length, walk([DOWN])[0], navigated], ["reply 516", 0, "reply 517", ["/channels/g1/c3/517"]]);
check("and it was the newest end: the view is at the newest again", viewAnchor(), null);
navigated.length = 0;
press(UP, true); press(UP, true);
check("edits near the bottom: no jump", navigated, []);

// Holding Ctrl+Up from the newest through 30 messages: one jump per 10 or so, not one per press.
for (let i = 18; i <= 47; i++) msg("c3", String(500 + i), "2");
Plugin.flux.CHANNEL_SELECT({ type: "CHANNEL_SELECT", channelId: "c3", guildId: "g1" });
navigated.length = 0;
walk(Array(34).fill(UP));
check("held key: 34 presses from the newest, a jump at the 12th, 23rd and 34th (not one per press)", navigated, ["/channels/g1/c3/536", "/channels/g1/c3/525", "/channels/g1/c3/514"]);

// CHANNEL_SELECT forgets the place, as Vencord.
press(UP);
Plugin.flux.CHANNEL_SELECT({ type: "CHANNEL_SELECT", channelId: "c3", guildId: "g1" });
check("CHANNEL_SELECT: the next Ctrl+Up starts at the newest", press(UP), "reply 547");

// Through cinder.js' own queue: a keypress that jumped hands native its reply with "settle", so the
// reply starts after the view moved; one that didn't jump, without.
C.queueUiCommand = realQueue;
Plugin.flux.CHANNEL_SELECT({ type: "CHANNEL_SELECT", channelId: "c3", guildId: "g1" });
const key = () => JSON.parse(C.keyDown(38, 1, "0") || "{}");
const first = key();
for (let i = 0; i < 10; i++) key();
const jumped = key();
check("keyDown: no jump, no settle; a jump: settle 400", [first.cmds?.[0]?.cmd, first.settle, jumped.cmds?.[0]?.cmd, jumped.settle], ["reply", undefined, "reply", 400]);
check("the reply names its channel, so it starts in that chat (a thread can be open beside it)", first.channel, "c3");

// The reply may still be waiting natively (the jump settles): a channel change drops it, so it
// doesn't start on the new channel's chat box with the old channel's message.
const dropLogs = () => logs.filter(l => l.includes("queued reply/edit dropped"));
C.paneChannel("c3");
check("CHANNEL_SELECT for the same channel (the jump itself): nothing dropped", drops, 0);
C.paneChannel("c1");
check("another channel opened: the waiting reply is dropped, and that is logged", [drops, dropLogs()], [1, ["keybind: queued reply/edit dropped (the channel changed)"]]);
C.paneChannel("c3");
check("only once: nothing was queued since", drops, 1);
Plugin.flux.CHANNEL_SELECT({ type: "CHANNEL_SELECT", channelId: "c3", guildId: "g1" });
key();
enabled = false; C.sync();
check("QuickReply stopped with a reply waiting: dropped", [drops, dropLogs().at(-1)], [2, "keybind: queued reply/edit dropped (QuickReply stopped)"]);
enabled = true; C.sync();
C.setSelected("c1ro");
C.keyDown(38, 1, "0");
C.paneChannel("c2");
check("a keypress that queued nothing: a channel change drops nothing", drops, 2);

// Builds where a keybind's reply/edit can't run (2.0.101989 for now): the keys are left to Phoenix.
const taken = () => [...wants].filter(([, c]) => c > 0).length;
enabled = false; C.sync();
check("stopped: no keys taken", taken(), 0);
clicksOn = false; enabled = true; C.sync();
check("message clicks off: started, but Ctrl(+Shift)+Up/Down left to Phoenix, and that is logged",
    [taken(), logs.filter(l => l.includes("keybinds left to Phoenix")).length], [0, 1]);

// Message clicks turning off later (a fault): the next press finds out and gives the keys back.
enabled = false; C.sync();
clicksOn = true; enabled = true; C.sync();
C.setSelected("c3");
check("clicks on again: keys taken", taken(), 4);
clicksOn = false;
check("clicks off after a fault: that press queues nothing", C.keyDown(38, 1, "0"), "");
check("... and the keys go back to Phoenix, logged", [taken(), logs.filter(l => l.includes("keybinds given back to Phoenix")).length], [0, 1]);
clicksOn = true;

// Threads opened after start-up: the jump needs their server, which READY didn't list.
C.flux("THREAD_LIST_SYNC", JSON.stringify({ op: 0, t: "THREAD_LIST_SYNC", d: { guild_id: "g1", threads: [{ id: "t1", type: 11, parent_id: "c1" }] } }));
check("THREAD_LIST_SYNC: its threads' server is known", C.channelGuild("t1"), "g1");
msg("t2", "601", "2");
check("a thread only seen in a gateway message: its server from the message", C.channelGuild("t2"), "g1");
C.setSelected("t3", "g1");
check("the open channel the stores don't have: the server the selection found", C.channelGuild("t3"), "g1");
check("an unknown channel that isn't open: not guessed", C.channelGuild("t4"), undefined);
check("a DM: no server", C.channelGuild("dm"), undefined);
navigated.length = 0;
MessageActions.jumpToMessage({ channelId: "t2", messageId: "601" });
MessageActions.jumpToMessage({ channelId: "t4", messageId: "1" });
MessageActions.jumpToMessage({ channelId: "t5", messageId: "1" });
check("a jump into a thread goes to its server; an unknown channel to the DM route, logged once",
    [navigated, logs.filter(l => l.includes("isn't known, opening it as a DM"))], [["/channels/g1/t2/601", "/channels/@me/t4/1", "/channels/@me/t5/1"], ["jumpToMessage: a channel isn't known, opening it as a DM"]]);

// Linux: Phoenix says which channel is open, and each chat drawn reports too: a thread beside its channel is drawn after it.
C.flux("CHANNEL_CREATE", JSON.stringify({ op: 0, t: "CHANNEL_CREATE", d: { id: "f1", type: 15, guild_id: "g1" } }));
C.flux("THREAD_CREATE", JSON.stringify({ op: 0, t: "THREAD_CREATE", d: { id: "p1", type: 11, guild_id: "g1", parent_id: "f1" } }));
msg("t1", "701", "2"); msg("p1", "801", "2");
const target = () => { const k = JSON.parse(C.keyDown(38, 1, "0") || "{}"); return [k.cmds?.[0]?.id, k.channel]; };
enabled = false; C.sync(); enabled = true; C.sync();   // its keys again
C.openChannel("c2"); C.paneChannel("c2"); C.paneChannel("t1");
check("a thread open beside its channel: the keys are the channel's, as in Vencord, and the reply goes to its chat", target(), ["201", "c2"]);
C.openChannel("f1"); C.paneChannel("p1");
check("a post open in a forum: the post's, and the reply goes to its chat", target(), ["801", "p1"]);
C.openChannel("");
check("on the Friends page: nothing", target(), [undefined, undefined]);
done();
