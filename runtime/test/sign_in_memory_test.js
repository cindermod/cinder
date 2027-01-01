// The made-up account of test/sign_in_memory_test.cpp: 99 servers with 9,900 channels, a READY of about 14 MB in the shape
// Discord sends it, and what goes on until the next one. Run in a QuickJS of its own, so that making it costs the measured
// one nothing. ready() is a frame's text, meanwhile(k) a list of frames: [type, text, type, text, ...].
const SERVERS = 99, CHANNELS = 100, NEW_PEOPLE = 2_200, MESSAGES = 3_000;
const id = (kind, n) => `1${kind}${String(n).padStart(16, "0")}`;   // 18 digits
const [USER, SERVER, CHANNEL, ROLE, EMOJI, MESSAGE, STICKER] = [1, 2, 3, 4, 5, 6, 7];
const list = (n, make) => Array.from({ length: n }, (_, i) => make(i));
const hash = n => String((n * 7919) % 1e8).padStart(8, "0").repeat(4);
let seq = 0, people = 3_300, message = 0;
const frame = (t, d) => JSON.stringify({ t, s: ++seq, op: 0, d });
const user = n => ({ id: id(USER, n), username: `user_${n}`, global_name: `User ${n}`, discriminator: "0", avatar: hash(n), avatar_decoration_data: null, bot: false, public_flags: 0, display_name_styles: null, primary_guild: null, clan: null, collectibles: null });
const member = (s, n) => ({ avatar: null, banner: null, communication_disabled_until: null, deaf: false, flags: 0, joined_at: "2023-01-01T00:00:00.000000+00:00", mute: false, nick: null, pending: false, premium_since: null, roles: list(n % 6, r => id(ROLE, s * 1000 + r)) });
const presence = n => ({ status: "online", client_status: { desktop: "online" }, activities: n % 3 ? [] : [{ type: 0, name: `A game ${n % 200}`, id: hash(n), created_at: 1700000000000, timestamps: { start: 1700000000000 }, details: "In a match", state: "Ranked", application_id: id(8, n % 200), assets: { large_image: id(9, n % 200), large_text: "A map" } }] });
const channel = (s, c) => ({
    id: id(CHANNEL, s * CHANNELS + c), version: 1700000000000, type: c % 5 ? 0 : 2, position: c, parent_id: id(CHANNEL, s * CHANNELS), name: `${c % 2 ? "💬" : ""}channel-${c}`, topic: c % 3 ? null : "What this channel is about, in one or two lines of text as many have 🎉",
    // one in seven is hidden from you
    permission_overwrites: [{ id: id(SERVER, s), type: 0, allow: "0", deny: c % 7 ? "0" : "1024" }, ...list(1 + c % 5, r => ({ id: id(ROLE, s * 1000 + r), type: 0, allow: "1071698660929", deny: "0" }))],
    last_message_id: id(MESSAGE, c), rate_limit_per_user: 0, nsfw: false, flags: 0, icon_emoji: { id: null, name: "💬" }, theme_color: null, last_pin_timestamp: "2024-03-01T12:00:00+00:00", default_thread_rate_limit_per_user: 0, default_auto_archive_duration: 4320,
});
const servers = list(SERVERS, s => ({
    id: id(SERVER, s), version: 1700000000000, member_count: 1000 + s, lazy: true, large: true, joined_at: "2022-05-05T00:00:00.000000+00:00", premium_subscription_count: 14, data_mode: "full", threads: [], stage_instances: [], guild_scheduled_events: [],
    properties: { id: id(SERVER, s), name: `Server ${s}`, icon: hash(s), banner: hash(s), description: "A made-up server", owner_id: id(USER, 50_000 + s), features: list(18, i => `COMMUNITY_FEATURE_NAME_${i}`), preferred_locale: "en-US", default_message_notifications: 1, verification_level: 3, premium_tier: 3, nsfw: false },
    roles: list(70, r => ({ id: r ? id(ROLE, s * 1000 + r) : id(SERVER, s), version: 1700000000000, unicode_emoji: null, tags: {}, position: r, permissions: "1071698660929", name: `Role ${r}`, mentionable: false, managed: false, icon: null, hoist: false, flags: 0, description: null, colors: { tertiary_color: null, secondary_color: null, primary_color: r * 5000 }, color: r * 5000 })),
    emojis: list(80, e => ({ id: id(EMOJI, s * 1000 + e), version: 1, roles: [], require_colons: true, name: `emoji_${e}`, managed: false, available: true, animated: false })),
    stickers: list(16, i => ({ id: id(STICKER, s * 1000 + i), version: 1, type: 2, tags: "smile", name: `Sticker ${i}`, guild_id: id(SERVER, s), format_type: 1, description: "A made-up sticker", available: true, asset: "" })),
    channels: list(CHANNELS, c => channel(s, c)),
}));
globalThis.ready = () => frame("READY", {
    v: 9, user: { ...user(0), email: "alice@example.com", verified: true, premium_type: 0 }, session_id: hash(seq), session_type: "normal", sessions: [], users: list(3_300, n => user(n + 1)),
    relationships: list(341, n => ({ type: 1, since: "2023-01-01T00:00:00+00:00", nickname: null, id: id(USER, n + 1), user_id: id(USER, n + 1) })),
    private_channels: list(420, n => ({ type: 1, recipient_ids: [id(USER, n + 1)], last_message_id: id(MESSAGE, n), id: id(CHANNEL, 90_000_000 + n), flags: 0 })),
    read_state: { version: 1, partial: false, entries: list(SERVERS * CHANNELS, c => ({ mention_count: 0, last_viewed: 700, last_pin_timestamp: "1970-01-01T00:00:00+00:00", last_message_id: id(MESSAGE, c % CHANNELS), id: id(CHANNEL, c), flags: 0 })) },
    user_guild_settings: { version: 1, partial: false, entries: list(SERVERS, s => ({ version: 1, suppress_roles: false, suppress_everyone: false, muted: false, message_notifications: 1, guild_id: id(SERVER, s), flags: 0, channel_overrides: list(10, c => ({ muted: true, mute_config: null, message_notifications: 3, collapsed: false, channel_id: id(CHANNEL, s * CHANNELS + c) })) })) },
    merged_members: list(SERVERS, s => [{ ...member(s, 3), user_id: id(USER, 0) }]), guilds: servers, guild_join_requests: [], guild_experiments: [], experiments: list(700, n => [n * 6666666, 0, 1, -1, 0, 1000 + n, 0, 0]),
});
// People nobody had heard of come by in member lists, and many write, each in several servers.
globalThis.meanwhile = k => {
    const out = [], put = (t, d) => out.push(t, frame(t, d));
    for (let i = 0; i < NEW_PEOPLE / 100; i++) {
        const s = (k * 17 + i) % SERVERS;
        put("GUILD_MEMBER_LIST_UPDATE", { guild_id: id(SERVER, s), id: "everyone", member_count: 3000, online_count: 500, groups: [], ops: [{ op: "SYNC", range: [0, 99], items: list(100, () => { const n = ++people; return { member: { ...member(s, n), user: user(n), presence: { ...presence(n), user: { id: id(USER, n) }, guild_id: id(SERVER, s) } } }; }) }] });
    }
    for (let i = 0; i < MESSAGES; i++) {
        const n = 1 + (message * 7919) % people, s = i % 60;
        put("MESSAGE_CREATE", { type: 0, tts: false, timestamp: "2024-01-01T00:00:00.000000+00:00", pinned: false, nonce: id(MESSAGE, 1e6 + message), mentions: [], mention_roles: [], mention_everyone: false, member: member(s, n), id: id(MESSAGE, 1e6 + message++), flags: 0, embeds: [{ type: "rich", title: `News ${message}`, color: 5, fields: list(6, f => ({ name: `Part ${f}`, value: `What it says in ${f}`, inline: true })) }], edited_timestamp: null, content: `This is message ${message}, and it is as long as many are in a chat.`, components: [], channel_type: 0, channel_id: id(CHANNEL, s * CHANNELS + 1 + (i / 60 & 3)), author: user(n), attachments: [], guild_id: id(SERVER, s) });
    }
    return out;
};
