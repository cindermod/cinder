// Node test: thousands of made-up gateway events in random order, and after each one the stores' quick answers
// against the slow ones, from going through everything the stores have: a server's channels, the DMs, an
// emoji or sticker by id, where somebody is in voice. A lookup that misses one of the ways in which data
// changes gives another answer sooner or later. Everybody and everything has one of a few ids, so events meet.
// Also: a presence that changed, however it came, is drawn after the next presence event.
// Run: node runtime/test/stores_random_test.mjs [seed] [events]
import { bootCinder, bundle, done, ok } from "./harness.mjs";

const SEED = Number(process.argv[2] ?? 1), EVENTS = Number(process.argv[3] ?? 6000);
let state = SEED * 2654435761 >>> 0;
const rnd = n => { state = Math.imul(state ^ state >>> 15, 0x2c1b3c6d) + 0x9e3779b9 >>> 0; return ((state ^ state >>> 13) >>> 0) % n; };
const chance = percent => rnd(100) < percent;
const pick = list => list[rnd(list.length)];
const some = (list, most) => { const from = [...list], out = []; for (let n = rnd(most + 1); n > 0 && from.length; n--) out.push(from.splice(rnd(from.length), 1)[0]); return out; };

let clock = 1000, drawn = 0;
const C = bootCinder({ now: () => clock, pluginEnabled: () => true, decorationsChanged: () => { drawn++; } });
const S = await bundle("cinder/stores");
C.memberListDecorators.set("test", { render: () => "x" });   // something shows presences

const ids = (kind, n) => Array.from({ length: n }, (_, i) => kind + i);
const GUILDS = ids("g", 6), CHANNELS = ids("c", 40), USERS = ids("u", 12), BOT = "bot", DMS = ids("d", 8);
// (an emoji or sticker belongs to one server for good, as Discord's do)
const itemsOf = (kind, g) => ids(`${kind}${g}_`, 6).map(id => ({ id, name: `n${rnd(5)}` }));
const item = kind => `${kind}${pick(GUILDS)}_${rnd(6)}`;

const voice = extra => ({ user_id: pick(USERS), channel_id: chance(75) ? pick(CHANNELS) : null, session_id: pick(["s1", "s2"]), self_stream: chance(30), ...extra });
const presence = () => { const status = pick(["online", "idle", "offline"]); return { user: { id: pick(USERS) }, status, activities: chance(30) ? [{ name: pick(["a", "b"]), type: 0 }] : [], client_status: status === "offline" ? {} : { [pick(["desktop", "mobile"])]: status } }; };
const channel = (extra = {}) => ({ id: pick(CHANNELS), type: pick([0, 0, 2, 11]), name: `n${rnd(9)}`, ...extra });
const dm = () => ({ id: pick(DMS), type: pick([1, 1, 3]), recipient_ids: some(USERS, 2) });
function guild(id) {
    const g = { id, name: `s${rnd(9)}` }, lists = {};
    if (chance(70)) lists.emojis = some(itemsOf("e", id), 6);
    if (chance(70)) lists.stickers = some(itemsOf("s", id), 6);
    if (chance(40)) g.properties = lists; else Object.assign(g, lists);
    if (chance(60)) g.channels = some(CHANNELS, 8).map(c => channel({ id: c }));
    if (chance(30)) g.threads = some(CHANNELS, 3).map(c => channel({ id: c, type: 11 }));
    if (chance(60)) g.voice_states = some(USERS, 5).map(u => voice({ user_id: u, channel_id: pick(CHANNELS) }));
    if (chance(30)) g.presences = some(USERS, 3).map(() => presence());
    return g;
}
let account = "me";
const EVENTS_OF = {
    READY() {
        if (chance(30)) account = account === "me" ? "alt" : "me";
        return { user: { id: account, username: account }, users: [{ id: BOT, username: BOT, bot: true }], session_id: pick(["s1", "s2"]), guilds: some(GUILDS, 6).map(guild), private_channels: some(DMS, 6).map(id => ({ ...dm(), id })) };
    },
    INITIAL_GUILD: () => guild(pick(GUILDS)), GUILD_CREATE: () => guild(pick(GUILDS)), GUILD_UPDATE: () => guild(pick(GUILDS)),
    GUILD_DELETE: () => ({ id: pick(GUILDS), ...(chance(40) ? { unavailable: true } : {}) }),
    GUILD_EMOJIS_UPDATE: () => { const g = pick(GUILDS); return { guild_id: g, ...(chance(90) ? { emojis: some(itemsOf("e", g), 6) } : {}) }; },
    GUILD_STICKERS_UPDATE: () => { const g = pick(GUILDS); return { guild_id: g, ...(chance(90) ? { stickers: some(itemsOf("s", g), 6) } : {}) }; },
    CHANNEL_CREATE: () => chance(30) ? dm() : channel({ guild_id: pick(GUILDS) }), CHANNEL_UPDATE: () => chance(20) ? dm() : channel(chance(80) ? { guild_id: pick(GUILDS) } : {}),
    CHANNEL_DELETE: () => ({ id: pick(chance(30) ? DMS : CHANNELS) }), THREAD_CREATE: () => channel({ guild_id: pick(GUILDS), type: 11 }),
    THREAD_UPDATE: () => channel({ guild_id: pick(GUILDS), type: 11 }), THREAD_DELETE: () => ({ id: pick(CHANNELS) }),
    THREAD_LIST_SYNC: () => ({ guild_id: pick(GUILDS), threads: some(CHANNELS, 3).map(id => channel({ id, type: 11 })) }),
    VOICE_STATE_UPDATE: () => chance(15) ? voice({ guild_id: null, channel_id: chance(70) ? pick(DMS) : null }) : voice({ guild_id: pick(GUILDS), user_id: pick([...USERS, account, account, BOT]) }),
    PASSIVE_UPDATE_V2: () => ({ guild_id: pick(GUILDS), updated_channels: some(CHANNELS, 3).map(id => ({ id, last_message_id: "1" })),
        updated_voice_states: some(USERS, 3).map(u => voice({ user_id: u, channel_id: pick(CHANNELS) })), removed_voice_states: some(USERS, 2) }),
    PRESENCE_UPDATE: () => ({ guild_id: pick(GUILDS), ...presence() }),
    // (each person is in one of its lists, the bot can be in all of them)
    READY_SUPPLEMENTAL: () => ({ guilds: some(GUILDS, 6).map((id, i) => ({ id, ...(chance(80) ? { voice_states: [...USERS.filter((_, n) => n % 6 === i && chance(50)), ...(chance(50) ? [BOT] : [])]
        .map(u => voice({ user_id: u, channel_id: pick(CHANNELS) })) } : {}) })), merged_presences: { friends: some(USERS, 3).map(presence), guilds: [some(USERS, 3).map(presence)] } }),
    GUILD_MEMBER_LIST_UPDATE: () => ({ guild_id: pick(GUILDS), ops: [{ op: "SYNC", items: some(USERS, 3).map(u => ({ member: { user: { id: u, username: u }, roles: [], presence: presence() } })) }] }),
};
const OFTEN = ["VOICE_STATE_UPDATE", "PRESENCE_UPDATE", "CHANNEL_UPDATE", "GUILD_UPDATE", "CHANNEL_DELETE", "GUILD_EMOJIS_UPDATE"];

// [what, the quick answer, the slow one]
const sorted = list => [...list].sort();
function* answers() {
    const all = [...CHANNELS, ...DMS].map(id => S.ChannelStore.getChannel(id)).filter(Boolean);
    for (const g of GUILDS) {
        const quick = S.ChannelStore.getMutableGuildChannelsForGuild(g);
        yield [`channels of ${g}`, sorted(Object.keys(quick)), sorted(all.filter(c => c.guild_id === g).map(c => c.id))];
        yield [`records of ${g}`, Object.values(quick).every(c => c === S.ChannelStore.getChannel(c.id)), true];
    }
    yield ["DMs", sorted(S.ChannelStore.getSortedPrivateChannels().map(c => c.id)), sorted(all.filter(c => c.type === 1 || c.type === 3).map(c => c.id))];
    for (const u of USERS) {
        const with_ = all.filter(c => c.type === 1 && c.recipients?.includes(u)).map(c => c.id), quick = S.ChannelStore.getDMFromUserId(u);
        yield [`DM with ${u}`, quick === undefined ? with_.length === 0 : with_.includes(quick), true];
    }
    const servers = Object.values(S.GuildStore.getGuilds());
    for (let i = 0; i < 4; i++) {
        const e = item("e"), s = item("s");
        const found = (kind, id) => servers.flatMap(g => (g[kind] ?? []).filter(x => x.id === id).map(x => [g.id, x.name]))[0];
        const E = S.EmojiStore.getCustomEmojiById(e), T = S.StickersStore?.getStickerById(s);
        yield [`emoji ${e}`, E && [E.guildId, E.name], found("emojis", e)];
        yield [`emoji ${e} by Cinder's lookup`, C.emojiById(e)?.name, found("emojis", e)?.[1]];
        if (S.StickersStore) yield [`sticker ${s}`, T && [T.guild_id, T.name], found("stickers", s)];
    }
    const voices = Object.entries(S.VoiceStateStore.getAllVoiceStates()).flatMap(([g, m]) => Object.entries(m).map(([u, v]) => [u, v, g]));
    for (const u of [...USERS, account, BOT]) {
        const there = voices.filter(v => v[0] === u).map(v => v[1]), v = S.VoiceStateStore.getVoiceStateForUser(u);
        yield [`${u} in voice`, u === BOT ? (v ? there.includes(v) : !there.length) : there.length <= 1 && v === there[0], true];
        yield [`${u}'s stream`, S.ApplicationStreamingStore.getAnyStreamForUser(u)?.channelId, v?.selfStream ? v.channelId : undefined];
    }
    // (a channel that is known has only its server's people)
    const c = pick(CHANNELS), quick = S.VoiceStateStore.getVoiceStatesForChannel(c), its = S.ChannelStore.getChannel(c)?.guild_id;
    yield [`who is in ${c}`, sorted(Object.keys(quick)), sorted(new Set(voices.filter(v => v[1].channelId === c && (!its || v[2] === its)).map(v => v[0])))];
}
const shown = () => JSON.stringify(USERS.map(u => [S.PresenceStore.getStatus(u), S.PresenceStore.getClientStatus(u), S.PresenceStore.getActivities(u)]));

const wrong = [], last = [];
let count = 0, onScreen = shown();
for (let n = 0; n < EVENTS && wrong.length < 5; n++) {
    const type = pick(chance(50) ? OFTEN : Object.keys(EVENTS_OF)), text = JSON.stringify({ op: 0, t: type, d: EVENTS_OF[type]() });
    last.push(text.slice(0, 300));
    if (last.length > 4) last.shift();
    // As core/js.cpp hands them over: whole, or the stores ahead of the rest.
    if (chance(30)) { C.feedEarly(String(n + 1), type, text); C.flux(type, text, String(n + 1)); } else C.flux(type, text);
    drawn = 0;
    clock += 400;
    C.tick();
    if (drawn) onScreen = shown();
    else if (type === "PRESENCE_UPDATE" && shown() !== onScreen) wrong.push([`event ${n}`, "a changed presence isn't drawn", last.join("\n        ")]);
    for (const [what, quick, slow] of answers()) {
        count++;
        if (JSON.stringify(quick) !== JSON.stringify(slow)) { wrong.push([`event ${n}: ${what}`, `quick ${JSON.stringify(quick)}, slow ${JSON.stringify(slow)}`, last.join("\n        ")]); break; }
    }
}
for (const w of wrong) process.stdout.write(`  ${w.join("\n      ")}\n`);
ok(`${EVENTS} random events (seed ${SEED}), ${count} answers compared: all the same`, !wrong.length);
done();
