// Node test: QuickReply through the real cinder.js, stores and keybinds. Ctrl+Up/Down walks the
// replyable messages of the selected channel and starts a reply to each (Phoenix's Reply command),
// Ctrl+Shift+Up/Down walks your own and starts an edit, as Vencord's getNextMessage: deleted,
// ephemeral, non-replyable and (by default) blocked users' messages are skipped.
// Run: node runtime/test/quickreply_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-quickreply-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export * from ${JSON.stringify(path.join(R, "plugins/quickReply/index.ts"))};\n` +
    `export { default as Plugin } from ${JSON.stringify(path.join(R, "plugins/quickReply/index.ts"))};\n`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

const stored = new Map(), wants = new Map();
const navigated = [], logs = [];
let enabled = true, clicksOn = true;
globalThis.__native = new Proxy({
    now: () => 1000, pluginEnabled: () => enabled, log: (lvl, m) => logs.push(String(m)), messageClicksOn: () => clicksOn,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    keyWant: (vk, mods, on) => { const k = `${vk}:${mods}`; wants.set(k, (wants.get(k) ?? 0) + (on ? 1 : -1)); },
    navigate: p => { navigated.push(p); return true; },
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const { Plugin, isOffScreen, viewAnchor } = await import(pathToFileURL(bundle).href);
C.sync();
// What Phoenix would be asked to run. Core only takes these during a message click so far; the
// keydown side is native work still to come, so the test takes them at any time.
let cmds = [];
const realQueue = C.queueUiCommand;
C.queueUiCommand = c => { cmds.push(c); return true; };

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};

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
const press = (vk, shift = false) => { cmds = []; C.keyDown(vk, shift ? "3" : "1", "0"); return cmds.map(c => c.cmd === "reply" ? `reply ${c.id}${c.mention ? "" : " (no ping)"}` : `${c.cmd} ${c.id}`).join(", ") || "nothing"; };
const walk = (keys, shift = false) => keys.map(k => press(k, shift));

check("Ctrl+Up/Down and Ctrl+Shift+Up/Down are its keybinds", [...wants].filter(([, c]) => c > 0).map(([k]) => k).sort(), ["38:1", "38:3", "40:1", "40:3"]);
C.setSelected("c1");
check("Ctrl+Up: newest first, then older, skipping ephemeral, a call and the blocked user; past the oldest, nothing",
    walk([UP, UP, UP, UP]), ["reply 106", "reply 102", "reply 101", "nothing"]);
check("after running out, Ctrl+Up starts at the newest again", press(UP), "reply 106");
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

// Builds where a keybind's reply/edit can't run (2.0.101989 for now): the keys are left to Phoenix.
const taken = () => [...wants].filter(([, c]) => c > 0).length;
enabled = false; C.sync();
check("stopped: no keys taken", taken(), 0);
clicksOn = false; enabled = true; C.sync();
check("message clicks off: started, but Ctrl(+Shift)+Up/Down left to Phoenix, and that is logged",
    [taken(), logs.filter(l => l.includes("keybinds left to Phoenix")).length], [0, 1]);
process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
