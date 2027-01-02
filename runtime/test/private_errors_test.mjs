// Node test: every built-in plugin, while everything it asks for fails, and each answer and each error of the system
// repeats what was asked and says a secret. None of it may be in the log: people share that when they ask for help.
// Run: node runtime/test/private_errors_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { bootCinder, BOOT_IMPORTS, bundle, check, done, ok, R } from "./harness.mjs";

const { URL, URLSearchParams } = await import("../js/cinder/url.js");
globalThis.URL = URL; globalThis.URLSearchParams = URLSearchParams;
const folders = fs.readdirSync(path.join(R, "plugins"), { withFileTypes: true }).filter(d => d.isDirectory() && fs.readdirSync(path.join(R, "plugins", d.name)).some(f => /^index\.tsx?$/.test(f))).map(d => d.name);

const ID = n => `1234567890123456${String(n).padStart(2, "0")}`;
const [ME, YOU, STRANGER, GUILD, CHANNEL, MESSAGE, DM] = [1, 2, 3, 4, 5, 6, 7].map(ID);
// status, what the system says went wrong, the body
const ways = {
    "no network": url => ["0", `error sending request for url (${url}): SECRET`, ""],
    "refused": url => ["403", `SECRET ${url}`, '{"message":"SECRET","code":50013,"errors":{"SECRET":"SECRET"}}'],
    "a broken answer": () => ["200", "", 'SECRET {"SECRET": SECRET'],
    "another answer": () => ["200", "", '{"SECRET":["SECRET"],"items":["SECRET"],"results":"SECRET"}'],
    "nothing": () => ["200", "", "null"],
};
let way, now = 1_800_000_000_000, log = [], asked = new Set();
const stored = new Map();
const later = fn => setImmediate(fn);
const C = bootCinder({
    soleAccount: () => [1, 0], eventAccounts: () => [1, 0], now: () => now, log: (level, text) => log.push(`${level} ${text}`), pluginEnabled: () => true, toast: () => true, inject: () => true, openUrl: () => true, copy: () => true,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v), dataLoad: () => "{}", dataSave: () => { }, modalOpen: () => true, uiSet: () => { },
    // The desktop stands still for a promise, and gives up after 5 seconds.
    waitIO: () => { skipped += 6000; now += 6000; }, runJobs: () => { },
    rest(id, method, url) { asked.add(`${method} ${url.split("?")[0].replace(/\d{15,}/g, ":id")}`); const a = way(url); later(() => globalThis.__cinderRestDone(id, a[0], a[2], a[1])); return true; },
    fetch(id, method, url) { asked.add(`${method} ${new URL(url).host}`); const a = way(url); later(() => globalThis.__cinderFetchDone(id, a[0], a[1], "HTTP/1.1 200 OK\r\n", a[2])); return true; },
}, { allowErrors: true });
let skipped = 0;
const clock = Date.now;
Date.now = () => clock() + skipped;
const settle = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
await bundle(folders.map(f => `plugins/${f}`), { imports: BOOT_IMPORTS });

const user = (id, more) => ({ id, username: "SECRET-name", global_name: "SECRET name", discriminator: "0", avatar: "SECRETa", public_flags: 0, ...more });
const message = {
    id: MESSAGE, channel_id: CHANNEL, guild_id: GUILD, type: 0, author: user(YOU), timestamp: "2026-12-01T10:00:00.000Z", edited_timestamp: null, flags: 0, mentions: [], pinned: false,
    content: `SECRET words <@${STRANGER}> <:SECRETemoji:${ID(20)}> https://open.spotify.com/track/SECRETtrack https://discord.com/channels/${GUILD}/${CHANNEL}/${ID(21)} \`\`\`js\nSECRET\n\`\`\``,
    attachments: [{ id: ID(22), filename: "SECRET.txt", url: `https://cdn.discordapp.com/attachments/${CHANNEL}/${ID(22)}/SECRET.txt`, proxy_url: "https://media.discordapp.net/SECRET.txt", size: 5, content_type: "text/plain" },
        { id: ID(23), filename: "SECRET.png", url: "https://cdn.discordapp.com/SECRET.png", proxy_url: "https://media.discordapp.net/SECRET.png", size: 5, content_type: "image/png", width: 4, height: 4 }],
    embeds: [{ type: "video", url: "https://youtu.be/SECRETabcde", title: "SECRET", provider: { name: "YouTube" }, video: { url: "https://www.youtube.com/embed/abcdefghijk" }, thumbnail: { url: "https://i.ytimg.com/SECRET.jpg", proxy_url: "https://media/SECRET.jpg" } }],
    sticker_items: [{ id: ID(24), name: "SECRET", format_type: 1 }], components: [], reactions: [{ emoji: { id: ID(20), name: "SECRETemoji" }, count: 2, count_details: { normal: 2, burst: 0 } }],
};
const reply = { ...message, id: ID(8), type: 19, message_reference: { type: 0, channel_id: CHANNEL, guild_id: GUILD, message_id: ID(30) } };
const ready = {
    v: 9, session_id: "SECRET", user: { ...user(ME), email: "SECRET@example.com", premium_type: 0 }, users: [user(YOU)], relationships: [{ id: YOU, type: 1, user_id: YOU }],
    guilds: [{ id: GUILD, name: "SECRET server", properties: { id: GUILD, name: "SECRET server", owner_id: ME }, roles: [{ id: GUILD, name: "@everyone", permissions: "8" }], emojis: [{ id: ID(20), name: "SECRETemoji" }], stickers: [], threads: [],
        channels: [{ id: CHANNEL, type: 0, name: "SECRET-channel", topic: "SECRET", position: 0, permission_overwrites: [] }, { id: ID(9), type: 0, name: "SECRET-hidden", topic: "SECRET", position: 1, permission_overwrites: [{ id: GUILD, type: 0, allow: "0", deny: "1024" }] }] }],
    private_channels: [{ id: DM, type: 1, recipient_ids: [YOU] }], merged_members: [[{ user_id: ME, roles: [], nick: "SECRET" }]],
    read_state: { entries: [], partial: false, version: 1 }, user_guild_settings: { entries: [], partial: false, version: 1 }, sessions: [],
};
const event = (t, d) => { const text = JSON.stringify({ op: 0, t, d }), out = C.intercept(t, text); C.flux(t, out && out !== "DROP" ? out : text); };
const started = () => C.plugins.filter(p => p.started);
let clicked = 0;
async function everything() {
    event("READY", structuredClone(ready));
    C.paneChannel(CHANNEL);
    for (const m of [message, reply]) event("MESSAGE_CREATE", structuredClone(m));
    event("MESSAGE_CREATE", { ...structuredClone(message), id: ID(10), author: user(ME) });
    event("PRESENCE_UPDATE", { user: { id: YOU }, status: "online", activities: [{ type: 0, name: "SECRET game" }], guild_id: GUILD });
    event("TYPING_START", { user_id: YOU, channel_id: CHANNEL, guild_id: GUILD, timestamp: 1 });
    event("GUILD_CREATE", structuredClone(ready.guilds[0]));
    event("VOICE_STATE_UPDATE", { user_id: YOU, channel_id: CHANNEL, guild_id: GUILD, session_id: "SECRET" });
    await settle();
    // Every entry of every menu.
    for (const p of started()) for (const m of [message, reply]) for (const e of JSON.parse(C.messageMenu(p.name, JSON.stringify(m)) ?? "null")?.add ?? []) { clicked++; C.menuAction(p.name, e.id); await settle(3); }
    for (const [nav, a, b] of [["user-context", YOU, GUILD], ["channel-context", CHANNEL, GUILD], ["thread-context", CHANNEL, GUILD], ["gdm-context", DM, ""], ["guild-context", GUILD, ""], ["dev-context", GUILD, GUILD]])
        for (const e of JSON.parse(C.navMenu(nav, a, b) || "[]")) { clicked++; C.menuAction(e.plugin, `${nav}|${e.id}`); C.menuAction(e.plugin, e.id); await settle(3); }
    // Every command, with words of the user's.
    for (const name of [...C.commands.keys()]) { C.runCommand(`/${name} SECRET words`, CHANNEL); await settle(3); }
    // Every request and answer that plugins look at, and a message that is sent and edited.
    const paths = route => route.replace(/:id/g, CHANNEL).replace(/^\w+ /, "") + "?q=SECRET&content=SECRET";
    for (const p of started()) {
        for (const route of Object.keys(p.httpResponse ?? {})) for (const body of [[message], { messages: [[message]], items: [{ message }] }, "SECRET"]) C.http(`res:${route}`, paths(route), 200, JSON.stringify(body), paths(route));
        for (const route of Object.keys(p.httpRequest ?? {})) C.http(`req:${route}`, paths(route), 0, JSON.stringify({ content: "SECRET", files: [{ filename: "SECRET.png" }], id: "SECRET", q: "SECRET", settings: "SECRET" }));
        for (const route of Object.keys(p.httpUrl ?? {})) C.http(`url:${route}`, paths(route), 0, "");
    }
    C.http("req:POST /channels/:id/messages", `/channels/${CHANNEL}/messages`, 0, JSON.stringify({ content: "SECRET words :SECRETemoji:" }));
    C.http("req:PATCH /channels/:id/messages/:id", `/channels/${CHANNEL}/messages/${MESSAGE}`, 0, JSON.stringify({ content: "SECRET words" }));
    // Among those requests was the one that logs out: signed in again, for the plugins that wait until the account is certain.
    event("READY", structuredClone(ready));
    for (let i = 0; i < 8; i++) { now += 5000; C.tick?.(); await settle(3); }
}
// Off by default, and only with it a message is sent somewhere.
const settingsOf = name => C.plugins.find(p => p.name === name).settings.store;
way = ways["no network"];
C.sync();
settingsOf("Translate").autoTranslate = true;
settingsOf("TextReplace").regexRules = [{ find: "/SECRET(/", replace: "SECRET", onlyIfIncludes: "" }];
await settle();
const leaks = [], lines = {};
for (const [name, fails] of Object.entries(ways)) {
    way = fails;
    await everything();
    for (const l of log) if (/SECRET|\d{15,}/.test(l)) leaks.push(`${name}: ${l.slice(0, 300)}`);
    lines[name] = log.length;
    log = [];
}
check("nothing of it is in the log", [...new Set(leaks)], []);
ok("all plugins but those that need another system took part, and many asked for something", started().length > folders.length - 6 && asked.size > 20 && clicked > 100 && Object.values(lines).every(n => n > 10), JSON.stringify({ started: started().length, of: folders.length, asked: [...asked], clicked, lines }));
done();
