// Node test: XSOverlay. Messages that would notify you, and calls ringing you, go to XSOverlay
// (the native transport faked here) as Vencord's XSOverlay sends them.
// Run: node runtime/test/xsoverlay_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-xsoverlay-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export { default as Plugin } from ${JSON.stringify(path.join(R, "plugins/xsOverlay/index.tsx"))};`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, alias, resolveExtensions: [".tsx", ".ts", ".js"],
    logLevel: "error", jsx: "transform", jsxFactory: "__cinder.h", jsxFragment: "__cinder.Fragment",
});

const stored = new Map();
let sent = [], connects = [];
const helpers = {
    wsConnect: port => { connects.push(port); return true; },
    wsSend: (port, text) => { sent.push({ via: "ws", port, ...JSON.parse(text) }); return true; },
    sendToOverlay: data => { sent.push({ via: "udp", data }); return true; },
    closeSocket: () => null,
};
globalThis.__native = new Proxy({
    now: () => 1000, pluginEnabled: () => true, log: () => { },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    nativeHelpers: p => p === "XSOverlay" ? JSON.stringify(Object.keys(helpers)) : "[]",
    nativeCall: (p, name, args) => JSON.stringify(helpers[name](...JSON.parse(args)) ?? null),
}, { get: (t, k) => k in t ? t[k] : () => undefined });
const nodeTimeout = setTimeout;   // cinder.js puts its own timers (run by C.tick) in place
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
// The avatar fetch: a 3-byte "PNG", or a failure for default avatars.
globalThis.fetch = async url => url.includes("/embed/avatars/")
    ? { ok: false, status: 404 }
    : { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
const { Plugin } = await import(pathToFileURL(bundle).href);

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};
const settle = () => new Promise(r => nodeTimeout(r, 5)).then(() => C.tick());
const G = "100", ME = "100000000000000001", BOB = "200000000000000002", BOT = "3", BLOCKED = "4", NOAVATAR = "9";
const GEN = "11", MUTED_CH = "12", MENTIONS_CH = "13", DM = "20", GDM = "21", G2 = "101", G2CH = "30", MUTED_G = "102", MG_CH = "31";
const ROLE = "500", OTHER_ROLE = "501";
const flux = (type, d) => C.flux(type, JSON.stringify({ op: 0, t: type, d }));
const user = (id, username, extra = {}) => ({ id, username, discriminator: "0", avatar: id === NOAVATAR ? null : "abc", ...extra });
let seq = 0;
const msg = (channel_id, author, content, extra = {}) => ({
    id: String(1000 + ++seq), channel_id, author, content, attachments: [], embeds: [], mentions: [], mention_roles: [],
    mention_everyone: false, flags: 0, type: 0, timestamp: "2026-12-18T00:00:00Z", ...extra,
});
const post = async (m, guild_id) => {
    sent = [];
    flux("MESSAGE_CREATE", guild_id ? { ...m, guild_id } : m);
    await settle();
    return sent.map(s => s.via === "ws" ? { title: JSON.parse(s.jsonData).title, content: JSON.parse(s.jsonData).content } : s);
};

flux("READY", {
    session_id: "s",
    user: user(ME, "inimi"),
    users: [user(BOB, "bob"), user(BOT, "robot", { bot: true }), user(BLOCKED, "pest"), user(NOAVATAR, "plain")],
    relationships: [{ id: BLOCKED, type: 2 }],
    private_channels: [{ id: DM, type: 1, recipient_ids: [BOB] }, { id: GDM, type: 3, name: "", recipient_ids: [BOB, NOAVATAR] }],
    guilds: [
        {
            id: G, name: "cinder forge", default_message_notifications: 0,
            roles: [{ id: ROLE, name: "devs", color: 0xff0000 }, { id: OTHER_ROLE, name: "ops", color: 0 }],
            channels: [{ id: GEN, name: "general", type: 0 }, { id: MUTED_CH, name: "spam", type: 0 }, { id: MENTIONS_CH, name: "busy", type: 0 }],
            members: [{ user: user(ME, "inimi"), roles: [ROLE] }],
        },
        { id: G2, name: "big server", default_message_notifications: 1, roles: [], channels: [{ id: G2CH, name: "chat", type: 0 }] },
        { id: MUTED_G, name: "muted server", default_message_notifications: 0, roles: [], channels: [{ id: MG_CH, name: "x", type: 0 }] },
    ],
    user_guild_settings: { entries: [
        { guild_id: G, muted: false, message_notifications: 3, suppress_everyone: false, suppress_roles: false,
          channel_overrides: [{ channel_id: MUTED_CH, muted: true, message_notifications: 3 }, { channel_id: MENTIONS_CH, muted: false, message_notifications: 1 }] },
        { guild_id: MUTED_G, muted: true, message_notifications: 3, channel_overrides: [] },
    ] },
});
C.sync();
await settle();

check("start opens XSOverlay's WebSocket on the default port", connects, [42070]);

check("a server message: title and content as Vencord's", await post(msg(GEN, user(BOB, "bob"), "hello there"), G),
    [{ title: "bob (cinder forge, #general)", content: "hello there" }]);
sent = [];
flux("MESSAGE_CREATE", { ...msg(GEN, user(BOB, "bob"), "x".repeat(150)), guild_id: G });
await settle();
const apiObj = sent[0], notif = JSON.parse(apiObj.jsonData);
check("sent as XSOverlay's SendNotification API object", [apiObj.via, apiObj.port, apiObj.sender, apiObj.target, apiObj.command, apiObj.rawData], ["ws", 42070, "Cinder", "xsoverlay", "SendNotification", null]);
check("notification fields (length based timeout and height, avatar as base64)",
    [notif.type, notif.timeout, notif.height, notif.opacity, notif.volume, notif.audioPath, notif.useBase64Icon, notif.icon, notif.sourceApp],
    [1, 4, 150, 1, 0.2, "default", true, "AQID", "Cinder"]);

check("your own messages don't notify", await post(msg(GEN, user(ME, "inimi"), "mine"), G), []);
check("bots don't notify by default", await post(msg(GEN, user(BOT, "robot", { bot: true }), "beep"), G), []);
Plugin.settings.store.botNotifications = true;
check("bots notify with \"Allow bot notifications\"", (await post(msg(GEN, user(BOT, "robot", { bot: true }), "beep"), G)).length, 1);
Plugin.settings.store.botNotifications = false;
check("blocked users don't notify", await post(msg(GEN, user(BLOCKED, "pest"), "hey"), G), []);
check("@silent messages don't notify", await post(msg(GEN, user(BOB, "bob"), "shh", { flags: 1 << 12 }), G), []);
check("a muted channel doesn't notify", await post(msg(MUTED_CH, user(BOB, "bob"), "spam"), G), []);
check("a muted server doesn't notify", await post(msg(MG_CH, user(BOB, "bob"), "hi"), MUTED_G), []);
check("an only-mentions channel: a plain message doesn't notify", await post(msg(MENTIONS_CH, user(BOB, "bob"), "hi"), G), []);
check("an only-mentions channel: mentioning you notifies, mention made readable",
    await post(msg(MENTIONS_CH, user(BOB, "bob"), `hi <@${ME}>`, { mentions: [user(ME, "inimi")] }), G),
    [{ title: "bob (cinder forge, #busy)", content: "hi <color=#7289da><b>@inimi</color></b>" }]);
check("a server defaulting to only mentions: @everyone notifies",
    (await post(msg(G2CH, user(BOB, "bob"), "@everyone hi", { mention_everyone: true }), G2)).length, 1);
check("... a plain message doesn't", await post(msg(G2CH, user(BOB, "bob"), "hi"), G2), []);
check("a mention of one of your roles notifies, colored as the role",
    await post(msg(MENTIONS_CH, user(BOB, "bob"), `<@&${ROLE}> look`, { mention_roles: [ROLE] }), G),
    [{ title: "bob (cinder forge, #busy)", content: "<b><color=#ff0000>@devs</color></b> look" }]);
check("a mention of a role you don't have doesn't", await post(msg(MENTIONS_CH, user(BOB, "bob"), `<@&${OTHER_ROLE}>`, { mention_roles: [OTHER_ROLE] }), G), []);

check("a DM: the author as title", await post(msg(DM, user(BOB, "bob"), "psst")), [{ title: "bob", content: "psst" }]);
check("a group DM without a name: named by its members", await post(msg(GDM, user(BOB, "bob"), "yo")), [{ title: "bob (bob, plain)", content: "yo" }]);
Plugin.settings.store.dmNotifications = false;
check("DMs off: still sent while server notifications are on, as Vencord", (await post(msg(DM, user(BOB, "bob"), "psst"))).length, 1);
Plugin.settings.store.serverNotifications = false;
check("DMs and server notifications off: no DM notification", await post(msg(DM, user(BOB, "bob"), "psst")), []);
Plugin.settings.store.dmNotifications = true;
check("server notifications off, DMs on: DMs still sent", (await post(msg(DM, user(BOB, "bob"), "psst"))).length, 1);
check("server notifications off: none for servers", await post(msg(GEN, user(BOB, "bob"), "hi"), G), []);
Plugin.settings.store.serverNotifications = true;

check("replies, embeds, stickers, images, attachments, emoji and channel mentions",
    await post(msg(GEN, user(BOB, "bob"), `see <#${GEN}> <:cool:123456>`, {
        referenced_message: { id: "1", author: user(ME, "inimi") },
        embeds: [{ type: "rich" }], sticker_items: [{ id: "9", name: "wave" }],
        attachments: [{ filename: "cat.png", content_type: "image/png" }, { filename: "notes.txt", content_type: "text/plain" }],
    }), G),
    [{ title: "bob (cinder forge, #general) (reply)", content: "see <b><color=#8a2be2>#general</color></b> :cool: [embed]  [sticker]  [image: cat.png]  [attachment: notes.txt] " }]);
check("only an embed: \"sent message embed(s)\"", (await post(msg(GEN, user(BOB, "bob"), "", { embeds: [{}] }), G))[0]?.content, "sent message embed(s)");

sent = [];
flux("MESSAGE_CREATE", { ...msg(DM, user(NOAVATAR, "plain"), "no face"), guild_id: undefined });
await settle();
const noAvatar = JSON.parse(sent[0]?.jsonData ?? "{}");
check("an avatar that can't be loaded: sent with XSOverlay's default icon", [noAvatar.useBase64Icon, noAvatar.icon], [false, "default"]);

sent = [];
flux("CALL_CREATE", { channel_id: DM, message_id: "1", region: "x", ringing: [ME] });
flux("CALL_UPDATE", { channel_id: DM, message_id: "1", region: "x", ringing: [ME] });
await settle();
check("an incoming call: one notification", sent.map(s => { const j = JSON.parse(s.jsonData); return [j.title, j.content, j.icon]; }),
    [["bob is calling you...", "Incoming call", "default"]]);   // Vencord's title/content order
sent = [];
flux("CALL_UPDATE", { channel_id: DM, message_id: "1", region: "x", ringing: [] });
flux("CALL_UPDATE", { channel_id: DM, message_id: "1", region: "x", ringing: [ME] });
await settle();
check("ringing again after it stopped: another", sent.length, 1);

Plugin.settings.store.preferUDP = true;
sent = [];
flux("MESSAGE_CREATE", { ...msg(GEN, user(BOB, "bob"), "over udp"), guild_id: G });
await settle();
check("Prefer UDP: the notification object goes to the UDP helper", [sent[0]?.via, sent[0]?.data?.title, sent[0]?.data?.content], ["udp", "bob (cinder forge, #general)", "over udp"]);
Plugin.settings.store.preferUDP = false;

connects = [];
Plugin.settings.store.webSocketPort = 4000;
check("changing the port reconnects there", connects, [4000]);

// A platform without the native side (macOS) gives an empty helper object: nothing is sent, nothing throws.
const realNative = globalThis.VencordNative;
globalThis.VencordNative = { pluginHelpers: { XSOverlay: Object.freeze({}) } };
let threw = null;
const onUnhandled = e => { threw = String(e); };
process.on("unhandledRejection", onUnhandled);
try {
    Plugin.stop(); Plugin.start();
    sent = [];
    flux("MESSAGE_CREATE", { ...msg(GEN, user(BOB, "bob"), "no transport"), guild_id: G });
    flux("CALL_CREATE", { channel_id: GDM, message_id: "2", region: "x", ringing: [ME] });
    await settle();
    Plugin.stop();
} catch (e) { threw = String(e); }
process.off("unhandledRejection", onUnhandled);
check("no native transport: no error, nothing sent", [threw, sent.length], [null, 0]);
globalThis.VencordNative = realNative;

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
