// Everything the fake phone has of Discord, in one: chat, lists, message box, menus, HTTP and gateway, with every
// plugin that phones can have switched on. Used to look for plugins that disturb each other (phone_soak.mjs).
//
//   const it = await everything({ plugins })            shipped: true, with what the iOS app has today and nothing more (host/there.mjs)
//   it.p, it.d, it.chat, it.lists, it.box, it.server     the parts, see phone_*.mjs
//   it.receive(type, data)     Discord's gateway sends something
//   it.round(ms)               time goes on, on both sides, until nothing is under way
//   it.timers()                { owner: number } of the runtime's timers
//   it.absent                  calls of native functions that aren't there: ["module: function"], also those in a try
//   it.used                    { owner: Set of features } whose native functions its code called after the start
//   it.cost                    { "feature name": { n, bytes, ms } } of all that crossed, to and from
import { performance } from "node:perf_hooks";
import { contract, decided, folders, runtime } from "../host/build.mjs";
import { message, makeChat } from "./phone_chat.mjs";
import { makeBox } from "./phone_composer.mjs";
import { makeDiscord, others } from "./phone_discord.mjs";
import { api } from "./phone_http.mjs";
import { makeLists } from "./phone_lists.mjs";
import { startPhone } from "./phone.mjs";
import { notReady, system as systemHas } from "../host/there.mjs";

export const ALL = folders.filter(f => !decided.leftOut[f] && !decided.offLimits[f]);
export const ME = "900000000000000001", GUILD = "200000000000000001", CHANNEL = "300000000000000001";
const GATEWAY = "modules/gateway/GatewaySocketDispatcher.tsx";
// No client half yet, or a hook of one plugin: there, and does nothing.
// A plain call of a native function, N.x(...) or Native.x(...), says so when there is no x. N.x?.(...) asks first.
function watched(name, text) {
    if (typeof text !== "string" || !name.includes(":") && !/^[@a-z]/.test(name)) return text;
    const natives = [...text.matchAll(/\b(\w+) = (?:globalThis\.__native\b(?!\.)|VencordNative\.pluginHelpers)/g)].map(m => m[1]);
    return text.replace(new RegExp(`(?<![.\\w])(${["globalThis\\.__native", ...natives].join("|")})\\.(\\w+)\\(`, "g"), (_, object, f) => `(typeof ${object}.${f} !== "function" && globalThis.__absent?.push(${JSON.stringify(`${name}: ${f}`)}), ${object}).${f}(`);
}
// All plugins, built once; a run gets those it wants.
let whole;
async function built(folders) {
    const { modules, info } = await (whole ??= runtime(ALL).then(({ modules, info }) => ({ info, modules: Object.fromEntries(Object.entries(modules).map(([name, text]) => [name, watched(name, text)])) })));
    return { modules, info: { ...info, plugins: info.plugins.filter(p => folders.includes(p.folder)) } };
}
export const info = async () => (await built(ALL)).info;
const STANDS_IN = id => id.startsWith("hook.") || ["gateway.rewrite", "gateway.send", "gateway.inject", "links.hook", "speech", "theme", "assets", "voice.elapsed", "native.lists", "files.pick", "image.decode"].includes(id);

export async function everything({ plugins = ALL, answer, web, standIns = true, settings, bridge, shipped = false, listState = {} } = {}) {
    const d = makeDiscord(), box = makeBox(), chat = makeChat({ guildId: GUILD }), server = api(answer ?? discordAnswers), got = [], fetched = [];
    const lists = makeLists({ guildId: GUILD, ...listState });
    const system = Object.fromEntries(Object.entries(others()).filter(([id]) => shipped ? systemHas.has(id) && id !== "clipboard" : standIns && STANDS_IN(id)));
    const absent = globalThis.__absent = [];
    system.fetch = { start(id, method, url) {
        fetched.push(`${method} ${url}`);
        const a = (web ?? internet)(url);
        setImmediate(() => { try { globalThis.__host.from(0, "fetch", "done", JSON.stringify([id, a.status, "", "[]", Buffer.from(a.body).toString("base64")])); } catch (e) { p.log.push(`error fetch: ${e.message}`); } });
        return true;
    } };
    const union = (a, b) => r => { const x = a(r), y = b(r); return Object.defineProperties(Object.defineProperties({}, Object.getOwnPropertyDescriptors(x)), Object.getOwnPropertyDescriptors(y)); };
    const TOKENS = "../discord_common/js/packages/tokens/native.tsx", RN = "npm:react-native", TOKEN = "design/tokens/native/useToken.tsx";
    const files = { ...lists.files, ...box.files, ...chat.files, ...server.modules,
        [RN]: union(d.files[RN], lists.files[RN]), [TOKENS]: d.files[TOKENS],
        [TOKEN]: () => ({ useToken: t => t && t.token ? "#dbdee1" : typeof t === "string" && t[0] === "#" ? t : "#bbbbbb" }),
        [GATEWAY]: () => ({ default: class { receiveDispatch(data, type) { got.push(type); } } }) };
    const p = await startPhone({ plugins, built: await built(plugins), settings, system, bridge, without: shipped ? notReady : undefined, discord: files, patch: { cinder: text => text.replace("const timers = new Map();", "const timers = globalThis.__timers = new Map();") } });
    const cost = {}, count = (k, bytes, ms) => { const c = cost[k] ??= { n: 0, bytes: 0, ms: 0 }; c.n++; c.bytes += bytes; c.ms += ms; };
    p.host.from = (from => (s, id, name, args) => { const t = performance.now(); const out = from(s, id, name, args); count(`${id} < ${name === ":ask" ? `ask ${JSON.parse(args)[1]}` : name}`, args.length, performance.now() - t); return out; })(p.host.from);
    const link = globalThis.__link;
    link.send = (send => (s, id, name, args) => { count(`${id} > ${name}`, args.length, 0); return send(s, id, name, args); })(link.send);
    const used = {}, native = globalThis.__native, all = contract.features.flatMap(f => f.functions);
    for (const f of contract.features) for (const name of f.functions) {
        const fn = native[name];
        if (f.id === "core" || typeof fn !== "function" || name === "uiSet" || all.filter(n => n === name).length > 1) continue;   // uiSet fills every place
        native[name] = (...args) => { const owner = p.C.currentOwner(); if (owner) (used[owner] ??= new Set()).add(f.id); return fn(...args); };
    }
    const dispatcher = new (p.discord.r(GATEWAY).default)();
    const timers = () => { const n = {}; for (const t of globalThis.__timers.values()) n[t.owner ?? "-"] = (n[t.owner ?? "-"] ?? 0) + 1; return n; };
    return {
        p, d: lists.discord, chat, lists, box, server, got, fetched, cost, timers, contract, absent, used,
        receive(type, data) { dispatcher.receiveDispatch(data, type); },
        async round(ms = 60) { for (let i = 0; i < 4; i++) { p.tick(ms / 4); p.discord.fire(ms); await p.settle(); } },
        resetCost() { for (const k of Object.keys(cost)) delete cost[k]; },
    };
}

// ---- made-up data --------------------------------------------------------------------------------------------
let seed = 7;
export const reseed = () => { seed = 7; next = 0n; clock = START; };
const START = 1766000000000;
let clock = START;
const tickClock = () => clock += 7000;   // the same data in every run
export const rand = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
export const pick = a => a[rand(a.length)];
let next = 0n;
export const snowflake = (at = clock) => String((BigInt(at) - 1420070400000n << 22n) + (next++ & 0x3fffffn));
export const people = Array.from({ length: 400 }, (_, i) => ({ id: String(900000000000000001n + BigInt(i)), username: `person${i}`, global_name: i % 3 ? `Person ${i}` : null, discriminator: "0", avatar: i % 5 ? `a${i}` : null, bot: i % 37 === 0 }));
const TEXTS = ["hello", "look at https://twitter.com/someone/status/123?s=20&utm_source=x", "https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=abc", "```js\nconst a = 1;\nconsole.log(a);\n```", "inline `code` and **bold**",
    () => `<@${pick(people).id}> can you check this?`, () => `see https://discord.com/channels/${GUILD}/${CHANNEL}/${snowflake()}`, "<:blob:810000000000000001> <a:wave:810000000000000002>", () => `at <t:${1766000000 + rand(1e6)}:R> we start`,
    "[a masked link](https://example.com/?fbclid=1)", "||a spoiler|| and #123", "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC", "", "a much longer text that goes on for a while ".repeat(12), "\u0441\u043c\u0435\u0448\u0430\u043d\u044b\u0439 text \u{1f600}"];
// One message, as the gateway sends it.
export function raw(more = {}) {
    const text = pick(TEXTS), author = pick(people), id = snowflake(), content = typeof text === "function" ? text() : text;
    return {
        id, channel_id: CHANNEL, guild_id: GUILD, type: 0, content, author, member: { roles: ["200000000000000010"], nick: rand(4) ? null : "nick", joined_at: "2025-01-01T00:00:00Z" },
        timestamp: new Date(tickClock()).toISOString(), edited_timestamp: null, tts: false, mention_everyone: false, mentions: [], mention_roles: [], pinned: false, flags: 0, nonce: rand(3) ? snowflake(clock - 2500) : null, components: [],
        attachments: content ? [] : [{ id: snowflake(), filename: "photo.png", size: 1000, url: "https://cdn.discordapp.com/a/photo.png", proxy_url: "https://media.discordapp.net/a/photo.png", content_type: "image/png", width: 800, height: 600 }],
        embeds: content.includes("twitter") ? [{ type: "rich", title: "A post", description: "text", url: "https://twitter.com/someone/status/123" }] : content.includes("youtube") ? [{ type: "video", title: "A VIDEO TITLE", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", video: { url: "https://www.youtube.com/embed/dQw4w9WgXcQ" }, thumbnail: { url: "https://i.ytimg.com/vi/x/maxres.jpg", width: 1280, height: 720 } }] : [],
        ...rand(6) ? {} : { type: 19, message_reference: { channel_id: CHANNEL, message_id: snowflake() } }, ...more,
    };
}
// The same as Discord's own record of it, for the chat.
export const record = r => message(r.id, { channel_id: r.channel_id, type: r.type, content: r.content, timestamp: new Date(r.timestamp), nonce: r.nonce, attachments: r.attachments, flags: r.flags, messageReference: r.message_reference,
    embeds: r.embeds.map((e, i) => ({ id: `embed_${i}`, type: e.type, url: e.url, rawTitle: e.title, fields: [] })), author: { id: r.author.id, username: r.author.username, globalName: r.author.global_name, discriminator: "0", avatar: r.author.avatar, bot: r.author.bot, getAvatarSource() { } } });

const roles = (g, n) => [{ id: g, name: "@everyone", color: 0, position: 0, permissions: "104324673" }, ...Array.from({ length: n }, (_, i) => ({ id: String(BigInt(g) + 9n + BigInt(i)), name: `role ${i}`, color: 0x3498db + i * 999, position: i + 1, permissions: "0", hoist: i % 2 === 0, mentionable: false }))];
export const channels = (c, n) => Array.from({ length: n }, (_, i) => ({ id: String(BigInt(c) + BigInt(i)), type: i % 9 === 8 ? 2 : i % 11 === 10 ? 4 : 0, name: `channel-${i}`, position: i, permission_overwrites: i % 13 ? [] : [{ id: GUILD, type: 0, allow: "0", deny: "1024" }], nsfw: i % 17 === 5 }));
// guilds: how many. bare: as the real app gave them on 22 December: ids, without channels, names and roles.
export function ready({ guilds = 60, bare = false } = {}) {
    const make = i => {
        const id = String(BigInt(GUILD) + BigInt(i) * 1000000n);
        if (bare) return { id };
        return { id, joined_at: "2025-01-01T00:00:00Z", properties: { id, name: `Server ${i}`, icon: null, owner_id: people[i % 9].id }, member_count: 1000 + i, roles: roles(id, 12), channels: channels(i ? BigInt(CHANNEL) + BigInt(i) * 1000000n : CHANNEL, 40), threads: [], emojis: Array.from({ length: 20 }, (_, n) => ({ id: String(810000000000000000n + BigInt(i * 100 + n)), name: `emoji${n}`, animated: n % 4 === 0, available: true })), stickers: [] };
    };
    return {
        v: 9, session_id: "this-device", user: { ...people[0], premium_type: 0 }, users: people.slice(1, 60), guilds: Array.from({ length: guilds }, (_, i) => make(i)),
        merged_members: Array.from({ length: guilds }, (_, i) => bare ? [] : [{ user_id: ME, roles: i % 2 ? [] : [String(BigInt(GUILD) + BigInt(i) * 1000000n + 9n)] }]),
        private_channels: people.slice(1, 40).map((u, i) => ({ id: String(500000000000000001n + BigInt(i)), type: 1, recipient_ids: [u.id], last_message_id: snowflake() })),
        relationships: people.slice(1, 50).map((u, i) => ({ id: u.id, user_id: u.id, type: i % 12 === 11 ? 2 : i % 9 === 8 ? 3 : 1, nickname: null })),
        read_state: { entries: [], partial: false, version: 1 }, user_guild_settings: { entries: [], partial: false, version: 1 }, sessions: [{ session_id: "this-device", status: "online", client_info: { client: "mobile", os: "ios", version: 0 }, active: true }],
    };
}

// What Discord's servers and the internet would answer, as far as plugins ask here.
export function discordAnswers({ method, url, query }) {
    if (method !== "GET") return { status: 200, body: {} };
    if (/^\/channels\/\d+\/messages/.test(url)) { const q = new URLSearchParams(query); return { status: 200, body: [{ ...LINKED, channel_id: url.split("/")[2], id: q.get("around") ?? q.get("message_id") ?? url.split("/")[4] ?? LINKED.id }] }; }
    if (/\/profile$/.test(url)) return { status: 200, body: { user: people[1], user_profile: { bio: "", pronouns: "they/them" }, connected_accounts: [{ type: "github", id: "1", name: "someone", verified: true }], mutual_guilds: [] } };
    if (/^\/guilds\/\d+$/.test(url)) return { status: 200, body: { id: url.split("/")[2], features: ["COMMUNITY"], approximate_member_count: 5000, approximate_presence_count: 700 } };
    if (/^\/users\/\d+$/.test(url)) return { status: 200, body: people.find(u => u.id === url.split("/")[2]) ?? people[9] };
    if (/reactions/.test(url)) return { status: 200, body: people.slice(3, 9) };
    if (/invites/.test(url)) return { status: 200, body: [] };
    return { status: 200, body: {} };
}
const LINKED = { id: "1400000000000000000", type: 0, content: "THE LINKED MESSAGE", author: people[7], timestamp: "2026-01-01T00:00:00Z", edited_timestamp: null, attachments: [], embeds: [], mentions: [], mention_roles: [], flags: 0, components: [] };
export function internet(url) {
    const json = body => ({ status: 200, body: JSON.stringify(body) });
    if (/clearurls|ClearURLs|rules/i.test(url)) return json({ providers: { twitter: { urlPattern: "^https?:\\/\\/(?:[a-z0-9-]+\\.)*?twitter\\.com", completeProvider: false, rules: ["s", "t"], referralMarketing: [], exceptions: [], rawRules: [], redirections: [], forceRedirection: false }, globalRules: { urlPattern: ".*", completeProvider: false, rules: ["(?:%3F)?utm(?:_[a-z_]*)?", "(?:%3F)?fbclid"], referralMarketing: [], exceptions: [], rawRules: [], redirections: [], forceRedirection: false } } });
    if (url.includes("sponsor.ajay.app")) return json({ titles: [{ title: "A better title", original: false, votes: 5, locked: false }], thumbnails: [{ timestamp: 5, original: false, votes: 5, locked: false }], randomTime: 0.5, videoDuration: 100 });
    if (url.includes("translate")) return json({ src: "ru", sentences: [{ trans: "mixed text" }], translation: "mixed text", sourceLanguage: "Russian" });
    if (url.includes("tm-themes")) return json({ colors: { "editor.background": "#1e1e1e" }, tokenColors: [] });
    return { status: 404, body: "{}" };
}
