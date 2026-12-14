// Discord's Flux stores, rebuilt from the gateway (Phoenix has no JS stores to borrow).
// Fed by core gateway dispatches (READY, GUILD_*, CHANNEL_*, MESSAGE_*, ...) whether or not any
// plugin is enabled; @webpack/common re-exports them under Vencord's names.
const C = globalThis.__cinder;
const N = globalThis.__native;

const users = new Map();         // id -> User
const guilds = new Map();        // id -> Guild
const channels = new Map();      // id -> Channel
const members = new Map();       // guildId -> Map(userId -> Member)
const relationships = new Map(); // userId -> type (1 friend, 2 blocked, 3 incoming, 4 outgoing, 5 implicit)
const ignored = new Set();       // userIds with user_ignored
const nicknames = new Map();     // userId -> friend nickname
const presences = new Map();     // userId -> { status, activities, clientStatus }
const messages = new Map();      // channelId -> Map(id -> Message), insertion ordered
const raw = new WeakMap();       // Message -> the message as Discord sent it (merged over updates)
const MAX_PER_CHANNEL = 100, MAX_CHANNELS = 300;
const readStates = new Map();    // channelId -> last acked message id
const lastMessageIds = new Map(); // channelId -> newest message id seen
let me = undefined;
let selectedChannelId = undefined, selectedGuildId = undefined;

// ---- records (raw Discord objects plus the camelCase fields Discord's client records have) ----
function putUser(u) {
    if (!u?.id) return undefined;
    const prev = users.get(u.id) ?? {};
    const user = Object.assign(prev, u);
    user.globalName = user.global_name ?? user.globalName ?? null;
    user.avatarDecorationData = user.avatar_decoration_data ?? user.avatarDecorationData;
    user.tag = user.discriminator && user.discriminator !== "0" ? `${user.username}#${user.discriminator}` : user.username;
    user.isBot ??= () => !!user.bot;
    user.hasAvatarForGuild ??= () => false;
    user.getAvatarURL ??= (_g, size = 128) => user.avatar
        ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${user.avatar.startsWith("a_") ? "gif" : "webp"}?size=${size}`
        : `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(user.id) >> 22n) % 6n)}.png`;
    users.set(u.id, user);
    return user;
}

function putChannel(c, guildId) {
    if (!c?.id) return undefined;
    const ch = Object.assign(channels.get(c.id) ?? {}, c);
    if (guildId && !ch.guild_id) ch.guild_id = guildId;
    ch.guildId = ch.guild_id;
    ch.isDM ??= () => ch.type === 1;
    ch.isGroupDM ??= () => ch.type === 3;
    ch.isPrivate ??= () => ch.type === 1 || ch.type === 3;
    ch.isThread ??= () => ch.type === 10 || ch.type === 11 || ch.type === 12;
    ch.getGuildId ??= () => ch.guild_id;
    if (Array.isArray(c.recipients)) {
        ch.recipients = c.recipients.map(r => typeof r === "string" ? r : (putUser(r), r.id));
    } else if (Array.isArray(c.recipient_ids)) {
        ch.recipients = c.recipient_ids;
    }
    ch.getRecipientId ??= () => ch.recipients?.[0];
    channels.set(c.id, ch);
    return ch;
}

function putMember(guildId, m) {
    const uid = m?.user?.id ?? m?.user_id;
    if (!guildId || !uid) return;
    if (m.user) putUser(m.user);
    if (!members.has(guildId)) members.set(guildId, new Map());
    const mem = Object.assign(members.get(guildId).get(uid) ?? {}, m, { userId: uid, guildId });
    mem.nick ??= null;
    members.get(guildId).set(uid, mem);
}

function putGuild(g) {
    if (!g?.id) return;
    const props = g.properties ?? {};
    const guild = Object.assign(guilds.get(g.id) ?? {}, props, g);
    delete guild.channels; delete guild.members; delete guild.threads; delete guild.presences;
    guild.ownerId = guild.owner_id;
    if (g.roles || !guild.roles) guild.roles = Object.fromEntries((g.roles ?? []).map(r => [r.id, r]));
    guild.getRole ??= id => guild.roles[id];
    guild.isOwner ??= u => guild.owner_id === (u?.id ?? u);
    guilds.set(g.id, guild);
    for (const c of g.channels ?? []) putChannel(c, g.id);
    for (const t of g.threads ?? []) putChannel(t, g.id);
    for (const m of g.members ?? []) putMember(g.id, m);
    for (const p of g.presences ?? []) putPresence(p);
}

function putPresence(p) {
    const uid = p?.user?.id ?? p?.user_id;
    if (!uid) return;
    if (p.user?.username) putUser(p.user);
    presences.set(uid, { status: p.status, activities: p.activities ?? [], clientStatus: p.client_status ?? {} });
}

function putMessage(m) {
    if (!m?.id || !m.channel_id) return undefined;
    if (!messages.has(m.channel_id)) {
        if (messages.size >= MAX_CHANNELS) messages.delete(messages.keys().next().value);
        messages.set(m.channel_id, new Map());
    }
    const list = messages.get(m.channel_id);
    const prev = list.get(m.id);
    const msg = Object.assign(prev ?? {}, m);
    raw.set(msg, Object.assign({}, prev ? raw.get(prev) : undefined, m));
    if (m.author) msg.author = putUser(m.author);
    msg.channelId = msg.channel_id;
    msg.editedTimestamp = msg.edited_timestamp ?? null;
    msg.mentions = (m.mentions ?? msg.mentions ?? []).map(u => typeof u === "string" ? u : (putUser(u), u.id));
    if (m.member && m.guild_id && m.author) putMember(m.guild_id, { ...m.member, user: m.author });
    list.delete(m.id); list.set(m.id, msg);
    if (list.size > MAX_PER_CHANNEL) list.delete(list.keys().next().value);
    return msg;
}

function setRelationship(d) {
    const id = d.id ?? d.user?.id;
    if (d.type !== undefined) relationships.set(id, d.type);
    if (d.user_ignored !== undefined) d.user_ignored ? ignored.add(id) : ignored.delete(id);
    if (d.nickname !== undefined) d.nickname ? nicknames.set(id, d.nickname) : nicknames.delete(id);
}

const structuredCloneJson = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));

// ---- gateway feed --------------------------------------------------------------------------------
const handlers = {
    READY(d) {
        me = putUser(d.user);
        for (const u of d.users ?? []) putUser(u);
        for (const g of d.guilds ?? []) putGuild(g);
        for (const c of d.private_channels ?? []) putChannel(c);
        for (const r of d.relationships ?? []) {
            if (r.user) putUser(r.user);
            relationships.set(r.user_id ?? r.id ?? r.user?.id, r.type);
            if (r.user_ignored) ignored.add(r.user_id ?? r.id ?? r.user?.id);
            if (r.nickname) nicknames.set(r.user_id ?? r.id ?? r.user?.id, r.nickname);
        }
        for (const e of d.read_state?.entries ?? d.read_state ?? [])
            if (e?.id && e.last_message_id) readStates.set(e.id, String(e.last_message_id));
        for (const list of d.merged_members ?? []) for (const m of list ?? []) {
            const g = d.guilds?.[d.merged_members.indexOf(list)];
            if (g) putMember(g.id, { ...m, user: users.get(m.user_id) ?? { id: m.user_id } });
        }
        N.log("info", `stores: READY as ${me?.username}: ${users.size} users, ${guilds.size} guilds, ${channels.size} channels, ${relationships.size} relationships`);
    },
    READY_SUPPLEMENTAL(d) {
        for (const p of d.merged_presences?.friends ?? []) putPresence(p);
        for (const list of d.merged_presences?.guilds ?? []) for (const p of list ?? []) putPresence(p);
    },
    // Discord can send the guild being viewed as INITIAL_GUILD ahead of a stripped READY.
    GUILD_CREATE: putGuild, GUILD_UPDATE: putGuild, INITIAL_GUILD: putGuild,
    GUILD_DELETE(d) { if (!d.unavailable) guilds.delete(d.id); },
    CHANNEL_CREATE: c => putChannel(c), CHANNEL_UPDATE: c => putChannel(c), THREAD_CREATE: c => putChannel(c), THREAD_UPDATE: c => putChannel(c),
    CHANNEL_DELETE(d) { channels.delete(d.id); }, THREAD_DELETE(d) { channels.delete(d.id); },
    GUILD_MEMBER_ADD(d) { putMember(d.guild_id, d); }, GUILD_MEMBER_UPDATE(d) { putMember(d.guild_id, d); },
    GUILD_MEMBER_REMOVE(d) { members.get(d.guild_id)?.delete(d.user?.id); },
    GUILD_MEMBERS_CHUNK(d) { for (const m of d.members ?? []) putMember(d.guild_id, m); for (const p of d.presences ?? []) putPresence(p); },
    USER_UPDATE(d) { const u = putUser(d); if (u?.id === me?.id) me = u; },
    PRESENCE_UPDATE: putPresence,
    RELATIONSHIP_ADD(d) { if (d.user) putUser(d.user); setRelationship(d); },
    RELATIONSHIP_UPDATE: setRelationship,
    RELATIONSHIP_REMOVE(d) { const id = d.id ?? d.user?.id; relationships.delete(id); ignored.delete(id); },
    MESSAGE_CREATE(d) {
        putMessage(d);
        if (d?.channel_id && d.id) {
            const prev = lastMessageIds.get(d.channel_id);
            if (!prev || BigInt(d.id) > BigInt(prev)) lastMessageIds.set(d.channel_id, d.id);
            if (d.author?.id && d.author.id === me?.id) readStates.set(d.channel_id, d.id);   // sending marks the channel read
        }
    },
    MESSAGE_ACK(d) { if (d?.channel_id && d.message_id) readStates.set(d.channel_id, d.message_id); },
    MESSAGE_UPDATE(d) { if (messages.get(d.channel_id)?.has(d.id)) putMessage(d); },
    MESSAGE_DELETE(d) { const m = messages.get(d.channel_id)?.get(d.id); if (m) m.deleted = true; },
};

// Raw gateway payloads, before Flux shaping (called by __cinder.flux).
C.storeFeed = (type, d) => {
    const h = handlers[type];
    if (!h) return;
    try { h(d); } catch (e) { C.report(`store ${type}`, e); }
};
for (const t of Object.keys(handlers)) N.fluxWant(t);

// The channel being viewed, from Phoenix's own message fetches (see http hooks) when known.
C.setSelected = (channelId, guildId) => { selectedChannelId = channelId; selectedGuildId = guildId ?? channels.get(channelId)?.guild_id; };
C.storeMessages = list => { for (const m of list ?? []) putMessage(m); };

// ---- Vencord-shaped store objects ----------------------------------------------------------------
const listeners = () => {
    const set = new Set();
    return { addChangeListener: fn => set.add(fn), removeChangeListener: fn => set.delete(fn) };
};

export const UserStore = {
    ...listeners(),
    getCurrentUser: () => me,
    getUser: id => users.get(id),
    getUsers: () => Object.fromEntries(users),
    findByTag: (username, discrim) => [...users.values()].find(u => u.username === username && (!discrim || u.discriminator === discrim)),
};

export const ChannelStore = {
    ...listeners(),
    getChannel: id => channels.get(id),
    hasChannel: id => channels.has(id),
    getDMFromUserId: uid => [...channels.values()].find(c => c.type === 1 && c.recipients?.includes(uid))?.id,
    getDMChannelFromUserId: uid => [...channels.values()].find(c => c.type === 1 && c.recipients?.includes(uid)),
    getSortedPrivateChannels: () => [...channels.values()].filter(c => c.type === 1 || c.type === 3),
    getMutableGuildChannelsForGuild: gid => Object.fromEntries([...channels.values()].filter(c => c.guild_id === gid).map(c => [c.id, c])),
};

export const GuildStore = {
    ...listeners(),
    getGuild: id => guilds.get(id),
    getGuilds: () => Object.fromEntries(guilds),
    getGuildCount: () => guilds.size,
    getRoles: id => guilds.get(id)?.roles ?? {},
    getRole: (gid, rid) => guilds.get(gid)?.roles?.[rid],
};

export const GuildMemberStore = {
    ...listeners(),
    getMember: (gid, uid) => members.get(gid)?.get(uid),
    getMembers: gid => [...(members.get(gid)?.values() ?? [])],
    getMemberIds: gid => [...(members.get(gid)?.keys() ?? [])],
    getNick: (gid, uid) => members.get(gid)?.get(uid)?.nick ?? null,
    isMember: (gid, uid) => !!members.get(gid)?.has(uid),
};

export const RelationshipStore = {
    ...listeners(),
    getRelationshipType: uid => relationships.get(uid) ?? 0,
    isFriend: uid => relationships.get(uid) === 1,
    isBlocked: uid => relationships.get(uid) === 2,
    isIgnored: uid => ignored.has(uid),
    getNickname: uid => nicknames.get(uid),
    isBlockedOrIgnored: uid => relationships.get(uid) === 2 || ignored.has(uid),
    getFriendIDs: () => [...relationships].filter(([, t]) => t === 1).map(([id]) => id),
    getRelationships: () => Object.fromEntries(relationships),
    getMutableRelationships: () => new Map(relationships),
};

export const PresenceStore = {
    ...listeners(),
    getStatus: uid => presences.get(uid)?.status ?? "offline",
    getActivities: uid => presences.get(uid)?.activities ?? [],
    getClientStatus: uid => presences.get(uid)?.clientStatus ?? {},
    getState: () => ({ clientStatuses: Object.fromEntries([...presences].map(([k, v]) => [k, v.clientStatus])) }),
};

export const MessageStore = {
    ...listeners(),
    getMessage: (cid, id) => messages.get(cid)?.get(id),
    // Cinder: the message JSON as Discord sent it, e.g. to dispatch a changed copy back to Phoenix.
    getRawMessage: (cid, id) => { const m = messages.get(cid)?.get(id); return m && structuredCloneJson(raw.get(m)); },
    getMessages: cid => {
        const arr = [...(messages.get(cid)?.values() ?? [])];
        return { _array: arr, toArray: () => arr, last: () => arr[arr.length - 1], first: () => arr[0], length: arr.length, get: id => messages.get(cid)?.get(id), forEach: f => arr.forEach(f), filter: f => arr.filter(f) };
    },
};

const newer = (a, b) => a && (!b || BigInt(a) > BigInt(b));
export const ReadStateStore = {
    ...listeners(),
    lastMessageId: cid => lastMessageIds.get(cid),
    ackMessageId: cid => readStates.get(cid),
    hasUnread: cid => newer(lastMessageIds.get(cid), readStates.get(cid)),
    // The oldest unread message Cinder has seen (only messages that arrived since startup).
    getOldestUnreadMessageId: cid => {
        const ack = readStates.get(cid);
        for (const m of messages.get(cid)?.values() ?? []) if (newer(m.id, ack)) return m.id;
        return undefined;
    },
};

export const SelectedChannelStore = { ...listeners(), getChannelId: () => selectedChannelId, getVoiceChannelId: () => undefined, getLastSelectedChannelId: () => selectedChannelId };
export const SelectedGuildStore = { ...listeners(), getGuildId: () => selectedGuildId, getLastSelectedGuildId: () => selectedGuildId };

// Lookup used by the native message menu when MessageLogger has not cached the message.
C.findMessage = id => {
    for (const list of messages.values()) { const m = list.get(id); if (m) return m; }
    return undefined;
};

// Phoenix identifies with the versions of what it has cached, so Discord sends a partial READY
// (guilds without channels or roles, no private channels). Plugins expect full stores like on
// web Discord: ask for everything, as a client without a cache would.
import { addGatewaySendInterceptor } from "@api/Gateway";
addGatewaySendInterceptor("IDENTIFY", d => {
    const cs = d?.client_state;
    if (!cs || typeof cs !== "object") return;
    const { guild_versions, private_channels_version, ...rest } = cs;
    return { ...d, client_state: { ...rest, guild_versions: {} } };
});

// Message history Phoenix loads over REST (Vencord's MessageStore has these too).
import { addHttpInterceptor } from "@api/Http";
addHttpInterceptor("response", "GET /channels/:id/messages", (body, { status }) => {
    if (status === 200 && Array.isArray(body)) for (const m of body) putMessage(m);
});
