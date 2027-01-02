// Discord's Flux stores, rebuilt from the gateway (Phoenix has no JS stores to borrow).
// Fed by core gateway dispatches (READY, GUILD_*, CHANNEL_*, MESSAGE_*, ...) whether or not any
// plugin is enabled; @webpack/common re-exports them under Vencord's names.
// Timers here are the stores', not a plugin's (cinder/timers).
import { IconUtils } from "cinder/iconUtils";
import { setTimeout, setInterval, clearInterval } from "cinder/timers";
const C = globalThis.__cinder;
const N = globalThis.__native;

const users = new Map();         // id -> User, the one heard of last at the end (forgetPeople)
const guilds = new Map();        // id -> Guild
const pendingJoins = new Set();  // guild ids only
const unavailableGuilds = new Set();   // ids of the servers you are in that Discord can't reach now (an outage)
const channels = new Map();      // id -> Channel
// The same channels by server (guildId -> Map(id -> Channel)), and the DMs and group DMs: an account
// in many servers has tens of thousands of channels, too many to go through for one server's.
const guildChannels = new Map(), privateChannels = new Map();
const members = new Map();       // guildId -> Map(userId -> Member)
const relationships = new Map(); // userId -> type (1 friend, 2 blocked, 3 incoming, 4 outgoing, 5 implicit)
const ignored = new Set();       // userIds with user_ignored
const nicknames = new Map();     // userId -> friend nickname
const presences = new Map();     // userId -> { status, activities, clientStatus }
const messages = new Map();      // channelId -> Map(id -> Message), insertion ordered; the channel used last is the last one
const raw = new WeakMap();       // Message -> the message as Discord sent it (merged over updates)
const readStates = new Map();    // channelId -> last acked message id
const lastMessageIds = new Map(); // channelId -> newest message id seen
const sessions = new Map();      // sessionId -> Session (this account's logged-in clients)
const voiceStates = new Map();   // guildId | "@me" -> Map(userId -> VoiceState)
const voiceGuild = new Map();    // userId -> whose lists in voiceStates have them, the latest last: one, or several for a bot
const onlineCounts = new Map();  // guildId -> { everyone, other, last }: online members, from the member lists Phoenix subscribes to
let me = undefined;       // stays through a logout and the next login, until READY: currentLogin() says whether it holds
let login = null;         // the login that is confirmed (currentLogin)
let resuming = null;      // a resume was sent: the login it will be, as far as it is known
let resumedSession;       // ... and the gateway session it is for
// The login whose READY brought the lists here, or still brings them. A resume doesn't end that, as Discord
// sends nothing twice: only the next login or a logout does (null).
let listsOf = null;
const authSessions = new Map();   // account -> the id_hash of this sign-in in Discord's list of devices
const sessionUsers = new Map();   // gateway session -> its account's id, for resumes
// Custom emoji and stickers by id, each { item, guild }: the servers' lists together have tens of thousands.
const emojis = new Map(), stickers = new Map();
let mySessionId = null;   // this client's gateway session (READY), as AuthenticationStore.getSessionId()
let readStatesPartial = true;    // until a full READY read_state arrives, missing entries mean "unknown"
let selectedChannelId = undefined, selectedGuildId = undefined;
const guildOf = new Map();   // channel id -> guild id, for channels not in `channels` (see C.channelGuild)

// Goes up when a name already known changes or goes away (a user's or channel's renamed, a role
// renamed or deleted, a guild or channel deleted): cinder/markdown.js drops its cached text then.
let namesVersion = 0;
C.namesVersion = () => namesVersion;
const userName = u => `${u.username}\0${u.global_name ?? u.globalName ?? ""}`;

// Which connection a user or a presence was last heard of in: a number that goes up when Discord signs in again
// (newConnection), under a symbol, so that no plugin finds it in an object.
const HEARD = Symbol("heard");
let connection = 0;

// ---- records (raw Discord objects plus the camelCase fields Discord's client records have) ----
function putUser(u) {
    if (!u?.id) return undefined;
    const prev = users.get(u.id) ?? {};
    const before = prev.id ? userName(prev) : null;
    const user = asUser(Object.assign(prev, u));
    user[HEARD] = connection;
    if (before !== null && before !== userName(user)) namesVersion++;
    users.delete(u.id); users.set(u.id, user);
    tooManyPeople();
    return user;
}
// What Discord's user, channel and server objects can do. One function for all of them, taken by every
// object as its own (so a copy made with {...user} has it as well): functions made per object
// were a third of a user's memory, and tied each object into a cycle that only the garbage collector frees.
const userMethods = {
    isBot() { return !!this.bot; },
    hasAvatarForGuild(guildId) { return !!members.get(guildId)?.get(this.id)?.avatar; },
    getAvatarURL(guildId, size = 128, canAnimate = true) {
        const avatar = members.get(guildId)?.get(this.id)?.avatar;
        if (avatar) return IconUtils.getGuildMemberAvatarURLSimple({ guildId, userId: this.id, avatar, size, canAnimate });
        // Keep GIF for animated account pictures. Plugins such as petpet request the PNG by changing the suffix.
        const gif = canAnimate && IconUtils.isAnimatedIconHash(this.avatar);
        return IconUtils.getUserAvatarURL(this, canAnimate, size, !gif);
    },
};
const channelMethods = {
    isDM() { return this.type === 1; },
    isGroupDM() { return this.type === 3; },
    isPrivate() { return this.type === 1 || this.type === 3; },
    isThread() { return this.type === 10 || this.type === 11 || this.type === 12; },
    // A post in a forum or media channel (a thread whose parent is one).
    isForumPost() { return channelMethods.isThread.call(this) && [15, 16].includes(channels.get(this.parent_id)?.type); },
    getGuildId() { return this.guild_id; },
    getRecipientId() { return this.recipients?.[0]; },
};
const guildMethods = {
    getRole(id) { return this.roles[id]; },
    isOwner(user) { return this.owner_id === (user?.id ?? user); },
};
// Discord's ChannelRecord: the recipients as user objects (RelationshipNotifier names group DMs by them)
const rawRecipients = {
    get() { return (this.recipients ?? []).map(id => users.get(id) ?? { id, username: id }); },
    enumerable: false, configurable: true,
};
function giveMethods(to, methods) { for (const name in methods) to[name] ??= methods[name]; }

// Fields of Discord's user objects made from the raw ones when they are read, as few people have them. The setters take
// what a copy of a user brings along, which says nothing new.
const withSku = o => o && o.skuId === undefined && o.sku_id !== undefined ? { ...o, skuId: o.sku_id } : o ?? null;
const lookFields = {
    displayNameStyles: { get() { return this.display_name_styles ?? null; } },
    nameplate: { get() { return withSku(this.collectibles?.nameplate); } },
    primaryGuild: {
        get() {
            const g = this.primary_guild ?? this.clan;
            return g ? { tag: g.tag, badge: g.badge, identityEnabled: g.identity_enabled ?? g.identityEnabled, identityGuildId: g.identity_guild_id ?? g.identityGuildId } : null;
        },
    },
};
for (const field of Object.values(lookFields)) Object.assign(field, { set() { }, enumerable: true, configurable: true });

// Gives a raw user what Discord's user objects have, without storing it.
export function asUser(user) {
    if (!user?.id) return undefined;
    user.globalName = user.global_name === undefined ? (user.globalName ?? null) : user.global_name;
    // (null: they took it off)
    user.avatarDecorationData = withSku(user.avatar_decoration_data === undefined ? user.avatarDecorationData : user.avatar_decoration_data);
    if (!Object.getOwnPropertyDescriptor(user, "displayNameStyles")?.get) Object.defineProperties(user, lookFields);
    user.tag = user.discriminator && user.discriminator !== "0" ? `${user.username}#${user.discriminator}` : user.username;
    giveMethods(user, userMethods);
    return user;
}

function putChannel(c, guildId) {
    if (!c?.id) return undefined;
    closedDMs?.delete(c.id);
    const old = channels.get(c.id);
    if (old?.name !== undefined && c.name !== undefined && c.name !== old.name) namesVersion++;
    const oldGuild = old?.guild_id;
    const ch = Object.assign(old ?? {}, c);
    if (guildId && !ch.guild_id) ch.guild_id = guildId;
    ch.guildId = ch.guild_id;
    giveMethods(ch, channelMethods);
    if (Array.isArray(c.recipients)) {
        ch.recipients = c.recipients.map(r => typeof r === "string" ? r : (putUser(r), r.id));
    } else if (Array.isArray(c.recipient_ids)) {
        ch.recipients = c.recipient_ids;
    }
    if (!Object.hasOwn(ch, "rawRecipients")) Object.defineProperty(ch, "rawRecipients", rawRecipients);
    channels.set(c.id, ch);
    if (oldGuild && oldGuild !== ch.guild_id) dropFromGuild(oldGuild, c.id);
    if (ch.guild_id) {
        const own = guildChannels.get(ch.guild_id);
        if (own) own.set(c.id, ch); else guildChannels.set(ch.guild_id, new Map([[c.id, ch]]));
    }
    if (ch.type === 1 || ch.type === 3) privateChannels.set(c.id, ch); else privateChannels.delete(c.id);
    return ch;
}
function dropFromGuild(guildId, id) {
    const own = guildChannels.get(guildId);
    if (own?.delete(id) && !own.size) guildChannels.delete(guildId);
}
function dropChannel({ id }) {
    if (typing.delete(id)) typingChanged();
    const ch = channels.get(id);
    if (!ch) return;
    channels.delete(id);
    privateChannels.delete(id);
    dropFromGuild(ch.guild_id, id);
    namesVersion++;
}
// One of a server you left, or that was deleted: nobody asks about it any more.
function forgetChannel(id) {
    dropChannel({ id });
    lastMessageIds.delete(id);
    if (!isOpen(id)) dropMessages(id);
}
function forgetGuild(id) {
    const g = guilds.get(id);
    if (g) {
        guilds.delete(id);
        fileItems(emojis, g, g.emojis);
        fileItems(stickers, g, g.stickers);
        namesVersion++;
    }
    dropVoiceStates(id);
    onlineCounts.delete(id);
    for (const cid of [...guildChannels.get(id)?.keys() ?? []]) forgetChannel(cid);
    members.delete(id);
    openedGuilds.delete(id);
}

function putMember(guildId, m) {
    const uid = m?.user?.id ?? m?.user_id;
    if (!guildId || !uid) return;
    if (m.user) putUser(m.user);
    if (!members.has(guildId)) members.set(guildId, new Map());
    const mem = Object.assign(members.get(guildId).get(uid) ?? {}, m, { userId: uid, guildId });
    if (m.user) mem.user = users.get(uid);   // the one user object, not a second copy that stays as it was
    mem.nick ??= null;
    mem.communicationDisabledUntil = mem.communication_disabled_until ?? null;
    mem.joinedAt = mem.joined_at;
    if (!Object.hasOwn(mem, "colorString")) Object.defineProperties(mem, memberColorProps);
    members.get(guildId).set(uid, mem);
}

// Vencord's member colour fields: the highest coloured role decides (as Discord does).
function colorRoleOf(mem) {
    const roles = guilds.get(mem.guildId)?.roles;
    if (!roles) return null;
    let best = null;
    for (const id of mem.roles ?? []) {
        const r = roles[id];
        if (r && (r.color ?? 0) !== 0 && (!best || (r.position ?? 0) > (best.position ?? 0))) best = r;
    }
    return best;
}
const hex = c => "#" + c.toString(16).padStart(6, "0");
function withRoleColor(r) { r.colorString = r.color ? hex(r.color) : null; return r; }
const memberColorProps = {
    colorRoleId: { get() { return colorRoleOf(this)?.id ?? null; }, enumerable: false },
    colorString: { get() { const r = colorRoleOf(this); return r ? hex(r.color) : null; }, enumerable: false },
    colorStrings: {
        get() {
            const r = colorRoleOf(this), c = r?.colors;
            if (!r) return null;
            return {
                primaryColor: hex(c?.primary_color ?? r.color),
                secondaryColor: c?.secondary_color ? hex(c.secondary_color) : null,
                tertiaryColor: c?.tertiary_color ? hex(c.tertiary_color) : null,
            };
        },
        enumerable: false,
    },
};

// Voice states (Vencord's VoiceStateStore): guildId ("@me" for calls) -> Map(userId -> state).
// When this client joined its current voice channel (CallTimer): N.now() at the change, 0 if none.
// An account has one voice state: when it is another session's (the phone joined), this client is
// not in voice, as getVoiceChannelId says.
let myVoice = { channelId: null, since: 0 };
function trackMyVoice(uid, channelId, sessionId) {
    if (!me || uid !== me.id) return;
    channelId = mySessionId && sessionId && sessionId !== mySessionId ? null : channelId || null;
    if (channelId !== myVoice.channelId) myVoice = { channelId, since: channelId ? N.now() : 0 };
}

// connectedAt: when the user joined the channel, in seconds (Vencord's VoiceState). Discord's own time
// where it sends one (connected_at). Else only what this client saw: `live` (an event about one
// user) starts it at a join, a move or a new session, and keeps it otherwise. A list of who is there
// (READY_SUPPLEMENTAL, a server sent again, a passive update) doesn't say who left and came back meanwhile, so
// it makes the time unknown: null.
const otherSession = (a, b) => !!a && !!b && a !== b;
let identifying = false;   // saw the start of this sign-in, even if READY omits the guild
const sentAhead = new Map();   // id -> the INITIAL_GUILD of the connection that is starting (one, as far as is known), until its READY has come
function* forgetJoinTimes() {
    let k = 0;
    for (const [gid, list] of voiceStates) {
        if (Array.isArray(sentAhead.get(gid)?.voice_states)) continue;   // it is this connection's own
        for (const v of list.values()) { v.connectedAt = null; if (++k % STEP === 0) yield; }
    }
}
// Whose voice events came between READY and READY_SUPPLEMENTAL: they are newer than its lists. null: it has come.
// (A bot can be in voice in several servers: for each of them.)
let heardInVoice = null;
const heardKey = (gid, uid) => users.get(uid)?.bot ? `${gid} ${uid}` : uid;
function heardVoice(gid, uid) { if (heardInVoice?.size < MAX_PEOPLE) heardInVoice.add(heardKey(gid, uid)); }

// together: the servers whose lists came in one event, so one of them doesn't say that somebody left another.
function putVoiceState(v, guildId, live = false, together) {
    const uid = v?.user_id ?? v?.member?.user?.id;
    if (!uid) return;
    const gid = v.guild_id ?? guildId ?? "@me";
    const old = voiceStates.get(gid)?.get(uid);
    const sameChannel = !!old && old.channelId === v.channel_id;
    // An event can leave the session out: in the same channel it is still the one before.
    const sessionId = v.session_id ?? (sameChannel ? old.sessionId : undefined);
    // (After a lost connection READY_SUPPLEMENTAL can still have you with the session before: not a leave, so your join
    // time stays until an event says where you are.)
    if (!together) trackMyVoice(uid, v.channel_id, sessionId);
    if (v.member) putMember(gid, v.member);
    const stayed = sameChannel && !otherSession(old.sessionId, sessionId);
    const connectedAt = Number(v.connected_at) || (!live ? null : stayed ? old.connectedAt : Date.now() / 1000) || null;
    for (const other of voiceGuild.get(uid) ?? []) {
        if (other !== gid && !together?.has(other) && !users.get(uid)?.bot) dropVoiceState(other, uid);
    }
    if (!v.channel_id) { dropVoiceState(gid, uid); return; }
    voiceGuild.set(uid, [...(voiceGuild.get(uid) ?? []).filter(g => g !== gid), gid]);
    if (!voiceStates.has(gid)) voiceStates.set(gid, new Map());
    voiceStates.get(gid).set(uid, {
        userId: uid, channelId: v.channel_id, guildId: gid === "@me" ? null : gid, sessionId,
        mute: !!v.mute, deaf: !!v.deaf, selfMute: !!v.self_mute, selfDeaf: !!v.self_deaf,
        selfVideo: !!v.self_video, selfStream: !!v.self_stream, suppress: !!v.suppress,
        requestToSpeakTimestamp: v.request_to_speak_timestamp ?? null, connectedAt,
    });
}

const lastVoiceGuild = uid => voiceGuild.get(uid)?.at(-1);
const voiceStateOf = uid => voiceStates.get(lastVoiceGuild(uid))?.get(uid);
function dropVoiceState(gid, uid) {
    if (!voiceStates.get(gid)?.delete(uid)) return;
    const others = voiceGuild.get(uid).filter(g => g !== gid);
    if (others.length) voiceGuild.set(uid, others); else voiceGuild.delete(uid);
    if (!users.has(uid)) members.get(gid)?.delete(uid);   // (from READY_SUPPLEMENTAL: forgetPeople doesn't see them)
}
// A server's whole list: it is left, or sent again, and who isn't in the new one left without an event of their own.
function dropVoiceStates(gid) {
    for (const uid of voiceStates.get(gid)?.keys() ?? []) dropVoiceState(gid, uid);
    voiceStates.delete(gid);
}

// The loops over a big payload (READY, a big server's GUILD_CREATE) yield every STEP records:
// core/js.cpp hands such an event over a few ms at a time (cinder.js fluxSteps), and between two
// steps other threads may run JS. A handler that yields is a generator (storeSteps).
const STEP = 256;

// ---- what is gone after a reconnect ---------------------------------------------------------------
// While the connection was away nobody told of the servers you left, the channels that were deleted, the groups
// that were closed and the people who went offline. The next READY doesn't either: they are missing in its lists. A list
// says so only when it is a whole one: not when Discord leaves out what it thinks the client has cached (`partial`, or
// a server's data_mode "partial" with only what changed), and a server in an outage has no lists at all.
const allChannels = g => !g.unavailable && Array.isArray(g.channels) && (g.data_mode === undefined ? g.channels.length > 0 : g.data_mode === "full");
const readyEntries = list => Array.isArray(list) ? list : Array.isArray(list?.entries) ? list.entries : [];
const allListed = d => !!listsOf && !d.partial && !d.read_state?.partial && Array.isArray(d.guilds)
    && !d.guilds.some(g => !g?.id || g.data_mode === "partial" && !sentAhead.has(g.id));
function newConnection() { connection++; oldPeopleGo = false; }
// The DMs and groups READY didn't name. READY_SUPPLEMENTAL can still bring some (lazy_private_channels), so they go after it.
let closedDMs = null;
let privateListComplete = false, guildListComplete = false, friendListComplete = false;
// Publish each list separately. An omitted or partial list can never prove a loss,
// even on a fresh start where this account has no records in memory yet.
export const guildsComplete = () => guildListComplete && accountCertain();
export const relationshipsComplete = () => friendListComplete && accountCertain();
// A partial sign-in can add groups but cannot prove that the others are gone.
export const privateChannelsComplete = () => privateListComplete && accountCertain();
let wholeReady = false;   // the last READY was a whole one (allListed)
function* forgetGuildsBut(d, lists) {
    const named = new Set(d.guilds.map(g => g?.id));
    for (const id of [...guilds.keys()]) {
        if (named.has(id) || sentAhead.has(id)) continue;
        if (lists !== listsOf) return;
        forgetGuild(id);
        yield;
    }
}
// known: the channels the server had before a whole list of them came. Its threads aren't a whole list: only the active ones
// you are in. So one that isn't in it goes only with the channel it was in.
function* forgetChannelsBut(g, known) {
    for (const c of g.channels) known.delete(c?.id);
    for (const t of g.threads ?? []) known.delete(t?.id);
    let k = 0;
    for (const id of known) {
        const ch = channels.get(id);
        if (ch && !(ch.isThread() && channels.has(ch.parent_id) && !known.has(ch.parent_id))) forgetChannel(id);
        if (++k % STEP === 0) yield;
    }
}

function* putGuildSteps(g) {
    if (!g?.id) return;
    const props = g.properties ?? {};
    const before = guilds.get(g.id), oldRoles = before?.roles, oldEmojis = before?.emojis, oldStickers = before?.stickers;
    const guild = Object.assign(guilds.get(g.id) ?? {}, props, g);
    delete guild.channels; delete guild.members; delete guild.threads; delete guild.presences; delete guild.voice_states;
    guild.ownerId = guild.owner_id;
    if (g.roles || !guild.roles) {
        guild.roles = Object.fromEntries((g.roles ?? []).map(r => [r.id, withRoleColor(r)]));
        if (oldRoles && Object.entries(oldRoles).some(([id, r]) => guild.roles[id]?.name !== r?.name)) namesVersion++;   // renamed or gone
    }
    giveMethods(guild, guildMethods);
    guilds.set(g.id, guild);
    if (pendingJoins.delete(g.id)) UserGuildJoinRequestStore.emitChange();
    // (what the server has now: the lists can come in its properties too, or not at all)
    fileItems(emojis, guild, oldEmojis, guild.emojis);
    fileItems(stickers, guild, oldStickers, guild.stickers);
    let k = 0;
    const known = allChannels(g) && guildChannels.has(g.id) ? new Set(guildChannels.get(g.id).keys()) : null;
    for (const c of g.channels ?? []) { putChannel(c, g.id); if (++k % STEP === 0) yield; }
    for (const t of g.threads ?? []) { putChannel(t, g.id); if (++k % STEP === 0) yield; }
    if (known) yield* forgetChannelsBut(g, known);
    for (const m of g.members ?? []) { putMember(g.id, m); if (++k % STEP === 0) yield; }
    for (const p of g.presences ?? []) { putPresence(p); if (++k % STEP === 0) yield; }
    if (Array.isArray(g.voice_states)) {
        dropVoiceStates(g.id);
        for (const v of g.voice_states) { putVoiceState(v, g.id); if (++k % STEP === 0) yield; }
    }
}

// In an outage READY has only the server's id and `unavailable`, and a server that was there gets a GUILD_DELETE with
// `unavailable`. A GUILD_CREATE says that it is back, a GUILD_DELETE without it that you are no longer in it.
function noteAvailability(g) {
    if (!g?.id) return;
    if (g.unavailable) unavailableGuilds.add(g.id); else unavailableGuilds.delete(g.id);
}

// A server's emoji or stickers in place of the ones it had.
function fileItems(byId, guild, before, now) {
    if (now === before) return;
    for (const { id } of before ?? []) if (byId.get(id)?.guild === guild) byId.delete(id);
    for (const item of now ?? []) byId.set(item.id, { item, guild });
}

// A presence changed: tell PresenceStore's listeners and have decorators drawn again (Vencord
// re-renders through useStateFromStores; Phoenix rows only ask again when drawn, so PlatformIndicators
// would otherwise wait for a hover or click). At most once per 300 ms, and drawing again only while a
// plugin decorates rows: with many servers somebody's presence changes all the time.
let presenceTimer = 0;
// A presence isn't as it was last told: they also come with servers and member lists, which tell nobody.
let presencesStale = false;
function presencesChanged() {
    presencesStale = false;
    if (presenceTimer) return;
    presenceTimer = setTimeout(() => {
        presenceTimer = 0;
        PresenceStore.emitChange();
        SessionsStore.emitChange();
        if (C.decorates()) N.decorationsChanged?.(true);   // true: it can wait for a frame of Phoenix's
    }, 300);
}

function putPresence(p) {
    const uid = p?.user?.id ?? p?.user_id;
    if (!uid) return;
    const names = namesVersion;
    if (p.user?.username) putUser(p.user);
    if (names !== namesVersion) presencesStale = true;
    tooManyPeople();
    const old = presences.get(uid), now = { status: p.status, activities: p.activities ?? [], clientStatus: p.client_status ?? {} };
    now[HEARD] = connection;
    presences.set(uid, now);
    if (!old || JSON.stringify(old) !== JSON.stringify(now)) presencesStale = true;
}

// A channel's messages, oldest first as Discord's: a REST page (newest first) and gateway messages arrive mixed. Sorted
// once and kept that way, as the open channel's are asked for once a second. (A changed message stays the same object.)
const inOrder = new WeakMap();   // the channel's Map -> its messages
function ordered(list) {
    let all = inOrder.get(list);
    if (!all) inOrder.set(list, all = [...list.values()].sort((a, b) => idOrder(a.id, b.id)));
    return all;
}
function orderedMessages(channelId) {
    const list = messages.get(channelId);
    return list ? ordered(list).slice() : [];   // the caller's own, to do with what it wants
}
// Where in them a message is, or would be.
function placeOf(all, id) {
    let from = 0, to = all.length;
    while (from < to) {
        const mid = (from + to) >> 1;
        if (idOrder(all[mid].id, id) < 0) from = mid + 1; else to = mid;
    }
    return from;
}

function putMessage(m) {
    if (!m?.id || !m.channel_id) return undefined;
    const list = messages.get(m.channel_id) ?? new Map();
    messages.delete(m.channel_id); messages.set(m.channel_id, list);
    const prev = list.get(m.id);
    const msg = Object.assign(prev ?? {}, m);
    raw.set(msg, Object.assign({}, prev ? raw.get(prev) : undefined, m));
    if (m.author) msg.author = putUser(m.author);
    msg.channelId = msg.channel_id;
    msg.editedTimestamp = msg.edited_timestamp ?? null;
    msg.mentions = (m.mentions ?? msg.mentions ?? []).map(u => typeof u === "string" ? u : (putUser(u), u.id));
    if (m.member && m.guild_id && m.author) putMember(m.guild_id, { ...m.member, user: m.author });
    list.delete(m.id); list.set(m.id, msg);
    if (!prev) {
        messageCount++;
        const all = inOrder.get(list);
        all?.splice(placeOf(all, m.id), 0, msg);
    }
    if (list.size > (isOpen(m.channel_id) ? MAX_OPEN_CHANNEL : MAX_PER_CHANNEL)) dropFarthest(list);
    dropOldChannels();
    return msg;
}
// One goes: never of the newest 100. Of those before them the oldest, or the one next to the newest when that is
// farther from where you are reading.
function dropFarthest(list) {
    const all = ordered(list), last = all.length - MAX_PER_CHANNEL - 1;
    const at = readAt.has(list) ? placeOf(all, readAt.get(list)) : all.length;
    list.delete(all.splice(last - at > at ? last : 0, 1)[0].id);
    messageCount--;
}
// Where a channel is being read: a message that was drawn, or the middle of the page of history that was loaded last.
const readAt = new WeakMap();   // the channel's Map -> a message id
function putPage(page, move = true) {
    const middle = page[page.length >> 1], here = () => { const list = messages.get(middle?.channel_id); if (list) readAt.set(list, String(middle.id)); };
    if (move) here();   // before they are put in, or the first ones could go for the next
    for (const m of page) putMessage(m);
    if (move) here();   // (the channel had none before)
}

// ---- how much is kept ----------------------------------------------------------------------------
// All of JS has 512 MB (core/js_memory.h), and Discord stays open for days, so everything that comes with what other
// people do has an end here. (Measured in QuickJS: about 0.9 KB for a user, 1.3 KB for a member, 1.5 KB for a
// presence with an activity, 3.7 KB for a message; test/stores_memory_test.sh.)
//
// Messages: the newest 100 of a channel, 10,000 in all and 300 channels, those used longest ago go first. The
// open channel (and the thread beside it) never goes, and has 500: scrolled up, what is on screen is older than the newest 100. So
// those are the newest 100 and the 400 around where it is read (dropFarthest). A message that is on screen and isn't here
// is loaded again (C.wantMessage).
const MAX_PER_CHANNEL = 100, MAX_OPEN_CHANNEL = 500, MAX_CHANNELS = 300, MAX_MESSAGES = 10_000;
let messageCount = 0;
const isOpen = channelId => channelsOnScreen().some(id => String(id) === String(channelId));
function dropMessages(channelId) {
    messageCount -= messages.get(channelId)?.size ?? 0;
    messages.delete(channelId);
}
function dropOldChannels() {
    if (messages.size <= MAX_CHANNELS && messageCount <= MAX_MESSAGES) return;
    for (const id of messages.keys()) {
        if (messages.size <= MAX_CHANNELS && messageCount <= MAX_MESSAGES) return;
        if (!isOpen(id)) dropMessages(id);
    }
}
// Another channel is open: the one before keeps its newest, and the one that opens is used now.
function openedChannel(before) {
    const old = messages.get(before);
    if (old?.size > MAX_PER_CHANNEL && !isOpen(before)) {
        const all = ordered(old), gone = all.splice(0, all.length - MAX_PER_CHANNEL);
        for (const m of gone) old.delete(m.id);
        readAt.delete(old);
        messageCount -= gone.length;
    }
    for (const id of channelsOnScreen()) {
        const now = messages.get(id);
        if (now) { messages.delete(id); messages.set(id, now); }
    }
}

// People: a user, what they are in each server, and their presence. Everybody who writes, types, joins or
// comes by in a member list is stored; above 20,000 those not heard of for longest are forgotten again. Never
// somebody Cinder may be asked about without Discord sending them again (peopleInUse). READY's people are all
// among those (you, friends, DMs), so what is forgotten is what every start of Discord begins without.
// After a reconnect that goes for everybody else not heard of since: a sign-in brings a few thousand people who are in voice
// somewhere, and a laptop that sleeps often had them all from every time.
const MAX_PEOPLE = 20_000;
let peopleAt = MAX_PEOPLE * 1.1;   // how many there are before the next look: a tenth more than were left
let peopleTimer = 0;
let oldPeopleGo = false;   // READY and READY_SUPPLEMENTAL have come since those of the connection before
const openedGuilds = new Set();    // the servers opened last, the latest at the end
const lookAtPeople = () => { peopleTimer ||= setTimeout(forgetPeople, 1000); };
function tooManyPeople() { if (users.size > peopleAt || presences.size > peopleAt) lookAtPeople(); }
function peopleInUse() {
    const keep = new Set([me?.id, ...relationships.keys(), ...ignored, ...voiceGuild.keys(), ...userAffinities.keys()]);
    for (const g of guilds.values()) keep.add(g.owner_id);
    for (const c of privateChannels.values()) for (const id of c.recipients ?? []) keep.add(id);
    for (const list of typing.values()) for (const id of list.keys()) keep.add(id);
    for (const list of messages.values()) for (const m of list.values()) {
        keep.add(m.author?.id);
        for (const id of m.mentions) keep.add(id);
    }
    // The open server's members, all of them, and those of the ones opened before it up to half of the limit, the
    // latest first: Phoenix may show their lists again without asking Discord.
    let room = MAX_PEOPLE / 2, open = true;
    for (const id of [...openedGuilds].reverse()) {
        const list = members.get(id) ?? new Map();
        if (!open && (room -= list.size) < 0) break;
        open = false;
        for (const uid of list.keys()) keep.add(uid);
    }
    return keep;
}
// A few hundred at a time: Discord's own threads may be waiting for the JS lock.
function forgetPeople() {
    peopleTimer = 0;
    const keep = peopleInUse(), gone = new Set();
    // (users are in the order they were heard of)
    if (oldPeopleGo) for (const [id, user] of users) {
        if (gone.size >= 500 || user[HEARD] === connection) break;
        if (!keep.has(id) && presences.get(id)?.[HEARD] !== connection) gone.add(id);
    }
    for (const [from, tooMany] of [[users, () => users.size - gone.size > MAX_PEOPLE], [presences, () => presences.size - gone.size > MAX_PEOPLE]])
        for (const id of from.keys()) {
            if (gone.size >= 500 || !tooMany()) break;
            if (!keep.has(id) && (from === users || !users.has(id))) gone.add(id);
        }
    for (const id of gone) { users.delete(id); presences.delete(id); }
    for (const list of members.values()) for (const id of gone) list.delete(id);
    if (gone.size >= 500) peopleTimer = setTimeout(forgetPeople, 100);
    else peopleAt = Math.max(MAX_PEOPLE, users.size, presences.size) * 1.1;
}
// For core/js_memory.h's report (CINDER_DIAG): how many of what there are.
C.storeSizes = () => {
    const inAll = lists => { let n = 0; for (const list of lists.values()) n += list.size; return n; };
    return `${users.size} users, ${inAll(members)} members, ${presences.size} presences, ${messageCount} messages in ${messages.size} channels, `
        + `${guilds.size} servers, ${channels.size} channels, ${readStates.size} read states`;
};

// Snowflakes are decimal strings without leading zeros: shorter is older, then string order.
function idOrder(a, b) {
    a = String(a); b = String(b);
    return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

// Reactions, kept current from the reaction events as Discord's MessageStore does, on the message
// record and on its raw copy (so a MESSAGE_UPDATE dispatched from getRawMessage keeps them).
// Shape as Discord sends it: { emoji, count, count_details: { burst, normal }, me, me_burst, burst_count }.
const sameEmoji = (a, b) => !!a && !!b && (a.id ? a.id === b.id : !b.id && a.name === b.name);
function copyReaction(r) {
    const burst = r.count_details?.burst ?? r.burst_count ?? 0;
    return { ...r, count_details: { burst, normal: r.count_details?.normal ?? Math.max(0, (r.count ?? 0) - burst) } };
}
function editReactions(d, edit) {
    const msg = messages.get(d.channel_id)?.get(d.message_id);
    if (!msg) return;
    for (const target of [msg, raw.get(msg)]) {
        if (!target) continue;
        const list = edit((Array.isArray(target.reactions) ? target.reactions : []).map(copyReaction));
        if (list.length) target.reactions = list;
        else delete target.reactions;
    }
}
function changeReaction(d, emoji, userId, burst, delta) {
    if (!emoji) return;
    editReactions(d, list => {
        let r = list.find(x => sameEmoji(x.emoji, emoji));
        if (!r) {
            if (delta < 0) return list;
            r = { emoji: { id: emoji.id ?? null, name: emoji.name ?? null, ...(emoji.animated ? { animated: true } : {}) }, count: 0, count_details: { burst: 0, normal: 0 }, burst_colors: [], me: false, me_burst: false, burst_count: 0 };
            list.push(r);
        }
        const kind = burst ? "burst" : "normal";
        r.count_details[kind] = Math.max(0, r.count_details[kind] + delta);
        r.count = r.count_details.burst + r.count_details.normal;
        r.burst_count = r.count_details.burst;
        if (userId && userId === me?.id) r[burst ? "me_burst" : "me"] = delta > 0;
        return list.filter(x => x.count > 0);
    });
}

function relationshipId(d) {
    return d.user_id ?? d.id ?? d.user?.id;
}

function setRelationship(d) {
    const id = relationshipId(d);
    if (!id) return;
    if (d.type != null) relationships.set(id, d.type);
    if (d.user_ignored !== undefined) d.user_ignored ? ignored.add(id) : ignored.delete(id);
    if (d.nickname !== undefined) d.nickname ? nicknames.set(id, d.nickname) : nicknames.delete(id);
}

function forgetRelationship(id) {
    relationships.delete(id);
    ignored.delete(id);
    nicknames.delete(id);
}

// Keep the previous list visible while a reconnect is arriving in steps. Only a complete
// list for the logged-in user can tell us who was removed while we were offline.
function* refreshRelationships(d, lists) {
    if (!lists || lists !== listsOf || !Array.isArray(d.relationships)) return;
    const previous = relationships.size || ignored.size || nicknames.size;
    let complete = !d.partial && !d.relationships_partial;
    let seen = previous && complete ? new Set() : null;
    let k = 0;
    for (const r of d.relationships) {
        const id = r && relationshipId(r);
        if (!id || r.type == null) { seen = null; complete = false; }
        if (id) {
            if (r.user) putUser(r.user);
            setRelationship(r);
            seen?.add(id);
        }
        if (++k % STEP === 0) {
            yield;
            if (lists !== listsOf) return;
        }
    }
    if (!seen) return complete;
    // A partial update may have supplied only a nickname or ignored flag.
    for (const store of [relationships, ignored, nicknames]) {
        for (const id of store.keys()) {
            if (!seen.has(id)) forgetRelationship(id);
            if (++k % STEP === 0) {
                yield;
                if (lists !== listsOf) return;
            }
        }
    }
    return complete;
}

const structuredCloneJson = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));

// ---- gateway feed --------------------------------------------------------------------------------
// Sessions as Vencord's SessionsStore has them: { sessionId, status, active, clientInfo: { client, os, version } }.
let spotifyActivity = null;   // the Spotify activity Discord shows on you (from SESSIONS_REPLACE)
function putSessions(list) {
    if (!Array.isArray(list)) return;
    sessions.clear();
    spotifyActivity = null;
    for (const x of list) {
        spotifyActivity ??= (x?.activities ?? []).find(a => a?.type === 2 && a.name === "Spotify" && a.sync_id) ?? null;
        if (!x?.session_id || x.session_id === "all") continue;
        sessions.set(x.session_id, {
            sessionId: x.session_id, status: x.status, active: !!x.active, activities: x.activities ?? [],
            clientInfo: { client: x.client_info?.client ?? "unknown", os: x.client_info?.os ?? "unknown", version: x.client_info?.version ?? 0 },
        });
    }
}

// Cinder: the Spotify activity can come without its metadata (album and artist ids), e.g. when your
// Spotify connection publishes it rather than a desktop client. Discord's client fills its
// SpotifyStore from Spotify's Web API; Cinder does the same for those tracks, but only when a plugin
// asks for one (SpotifyStore.loadTrack), never by itself: README "Privacy" says what Cinder contacts
// without a plugin. GET /v1/tracks/<id> once per track, with the connection's access token, cached by id.
const spotifyTracks = new Map();    // track id -> Web API track
const spotifyLookups = new Map();   // track id -> { gen, answer }: the lookup running now
let spotifyToken = null;
// For the account of generation `gen`: null if another is in when an answer lands.
// None is asked for while Cinder isn't sure whose answers Discord gives (accountCertain(), below): it could be
// the other account's.
const unsure = () => !accountCertain();
async function spotifyAccessToken(force, gen) {
    if (spotifyToken && !force) return spotifyToken;
    if (unsure()) return null;
    const { body: list } = await RestAPI.get({ url: "/users/@me/connections" });
    if (gen !== accountGen || unsure()) return null;
    const c = (list ?? []).find(x => x.type === "spotify" && !x.revoked);
    if (!c) return spotifyToken = null;
    const { body } = await RestAPI.get({ url: `/users/@me/connections/spotify/${c.id}/access-token` });
    if (gen !== accountGen || unsure()) return null;
    return spotifyToken = body?.access_token ?? null;
}
// The track, or null. Whoever asks while it is being looked up for the same account waits for that answer.
function lookupSpotifyTrack(id) {
    if (spotifyTracks.has(id)) return Promise.resolve(spotifyTracks.get(id));
    const gen = accountGen, running = spotifyLookups.get(id);
    if (running?.gen === gen) return running.answer;
    const mine = { gen };
    spotifyLookups.set(id, mine);
    return mine.answer = askSpotifyTrack(id, gen).finally(() => { if (spotifyLookups.get(id) === mine) spotifyLookups.delete(id); });
}
// One lookup is for one account: after a switch it stops (no new token, no retry with another's).
async function askSpotifyTrack(id, gen) {
    try {
        for (const force of [false, true]) {
            const token = await spotifyAccessToken(force, gen);
            if (!token) return null;
            const res = await fetch(`https://api.spotify.com/v1/tracks/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${token}` } });
            if (gen !== accountGen) return null;
            if (res.status === 401 && !force) continue;
            if (!res.ok) return null;
            const track = await res.json();
            if (spotifyTracks.size >= 100) spotifyTracks.delete(spotifyTracks.keys().next().value);
            spotifyTracks.set(id, track);
            return track;
        }
    } catch (e) {
        console.warn("[Cinder] Spotify track lookup failed", e);
    }
    return null;
}

// Who is typing where (Vencord's TypingStore): TYPING_START lasts 9 s or until that user's message.
// Flux events reach Cinder after Phoenix has handled them, so a channel list row Phoenix builds for
// the same event would ask TypingIndicator too early. While anyone listens to TypingStore,
// TYPING_START and MESSAGE_CREATE also go through gateway interceptors, which run before Phoenix
// sees the event. Measured (Dec 16): voice rows are rebuilt every frame or so and show the dots
// within ~60 ms of the event and drop them ~9 s later; text rows are only rebuilt on hover, channel
// switch and Phoenix's own updates (ui/channel_list.cpp), so they still miss most typing changes.
const typing = new Map();   // channelId -> Map(userId -> expires at, ms)
const typingListeners = new Set();
let typingEarly = null;   // the interceptors' remove functions
let typingTimer = null;
function typingChanged() {
    for (const fn of typingListeners) { try { C.callOwned(fn); } catch (e) { C.report("TypingStore listener", e); } }
}
function stopTyping(channelId, userId) {
    if (typing.get(channelId)?.delete(userId)) {
        if (!typing.get(channelId).size) typing.delete(channelId);
        typingChanged();
    }
}
function expireTyping() {
    const now = N.now();
    let changed = false;
    for (const [cid, users] of typing) {
        for (const [uid, at] of users) if (at <= now) { users.delete(uid); changed = true; }
        if (!users.size) typing.delete(cid);
    }
    if (!typing.size) { clearInterval(typingTimer); typingTimer = null; }
    if (changed) typingChanged();
}
// Vencord's EmojiStore, the favourites part (FavoriteEmojiFirst and friends).
const isFavorite = e => {
    if (!e) return false;
    const f = favorites();
    return e.id ? f.includes(String(e.id)) : f.includes(e.name) || (!!e.surrogates && f.includes(e.surrogates));
};
export const EmojiStore = {
    addChangeListener: fn => favoriteListeners.add(C.claim(fn)),
    removeChangeListener: fn => favoriteListeners.delete(fn),
    getDisambiguatedEmojiContext: () => ({
        favoriteEmojisWithoutFetchingLatest: favorites(),
        getFavoriteEmojis: () => favorites(),
        isFavoriteEmojiWithoutFetchingLatest: isFavorite,
    }),
    // A server emoji with its guildId, from the servers' emoji lists (Vencord's CustomEmoji shape).
    getCustomEmojiById: id => {
        const { item: e, guild } = emojis.get(id) ?? {};
        return e && { ...e, guildId: guild.id, require_colons: e.require_colons ?? true };
    },
    getGuildEmoji: guildId => guilds.get(guildId)?.emojis ?? [],
};
// Vencord's StickersStore, as far as the servers' stickers go.
export const StickersStore = {
    getStickerById: id => {
        const { item: s, guild } = stickers.get(id) ?? {};
        return s && { ...s, guild_id: s.guild_id ?? guild.id };
    },
};

function typingEarlyOn(on) {
    if (on && !typingEarly) {
        // The store's own interceptors, even when a plugin's addChangeListener adds them.
        typingEarly = [
            watchGatewayDispatch("TYPING_START", C.unowned(d => { handlers.TYPING_START(d); })),
            watchGatewayDispatch("MESSAGE_CREATE", C.unowned(d => { if (d?.author?.id) stopTyping(d.channel_id, d.author.id); })),
        ];
    } else if (!on && typingEarly) {
        for (const off of typingEarly) off();
        typingEarly = null;
    }
}

export const TypingStore = {
    addChangeListener: fn => { typingListeners.add(C.claim(fn)); typingEarlyOn(true); },
    removeChangeListener: fn => { typingListeners.delete(fn); typingEarlyOn(typingListeners.size > 0); },
    // Past deadlines count as stopped even before the 1 s sweep removes them.
    getTypingUsers: channelId => { const now = N.now(); return Object.fromEntries([...typing.get(channelId) ?? []].filter(([, at]) => at > now)); },
    isTyping: (channelId, userId) => (typing.get(channelId)?.get(userId) ?? 0) > N.now(),
    getName: () => "TypingStore",
};

// Notification settings per server (Vencord's UserGuildSettingsStore: mutes and notification levels).
// Levels as Discord's: 0 all messages, 1 only mentions, 2 nothing, 3 not set (the server's default /
// the server's setting for a channel).
const guildSettings = new Map();   // guildId ("" for DMs) -> { muted, until, level, suppressEveryone, suppressRoles, flags, channels: Map(channelId -> { muted, until, level }) }
const activeMute = o => !!o?.muted && (!o.until || Date.parse(o.until) > Date.now());
function putGuildSettings(e) {
    if (!e) return;
    const channels = new Map();
    for (const c of e.channel_overrides ?? [])
        channels.set(c.channel_id, { muted: !!c.muted, until: c.mute_config?.end_time ?? null, level: c.message_notifications ?? 3 });
    guildSettings.set(e.guild_id ?? "", {
        muted: !!e.muted, until: e.mute_config?.end_time ?? null, level: e.message_notifications ?? 3,
        suppressEveryone: !!e.suppress_everyone, suppressRoles: !!e.suppress_roles, flags: e.flags ?? 0, channels,
    });
}
const channelOverride = (g, channelId) => g?.channels.get(channelId) ?? g?.channels.get(channels.get(channelId)?.parent_id);
export const UserGuildSettingsStore = {
    addChangeListener() { }, removeChangeListener() { },
    isMuted: guildId => activeMute(guildSettings.get(guildId ?? "")),
    isChannelMuted: (guildId, channelId) => activeMute(channelOverride(guildSettings.get(guildId ?? ""), channelId)),
    // The server's level, its default when not set.
    getMessageNotifications: guildId => {
        const level = guildSettings.get(guildId ?? "")?.level ?? 3;
        return level !== 3 ? level : guilds.get(guildId)?.default_message_notifications ?? 0;
    },
    // A channel's own level (3 when it follows the server's, as Discord's NULL).
    getChannelMessageNotifications: (guildId, channelId) => channelOverride(guildSettings.get(guildId ?? ""), channelId)?.level ?? 3,
    isSuppressEveryoneEnabled: guildId => !!guildSettings.get(guildId ?? "")?.suppressEveryone,
    isSuppressRolesEnabled: guildId => !!guildSettings.get(guildId ?? "")?.suppressRoles,
    // GuildSettingsFlags.
    getGuildFlags: guildId => guildSettings.get(guildId ?? "")?.flags ?? 0,
    // Whether the server shows only the channels you follow ("Show All Channels" is off).
    isOptInEnabled: guildId => !!(UserGuildSettingsStore.getGuildFlags(guildId) & 16384),
    getName: () => "UserGuildSettingsStore",
};

// ---- favourite emoji: the frecency user settings proto (type 2), field 5 favorite_emojis ---------
// Read through Phoenix's own REST client the first time someone asks, and again when the gateway
// says the frecency settings changed. Entries are custom emoji ids or unicode emoji.
let favoriteEmojis = null;   // string[] once loaded
let favoritesStale = false;  // a new session began: they may have changed meanwhile, and are shown until Discord has answered
let favoritesLoading = null;  // the login with a request on its way
let favoritesSeq = 0;        // bumped by every list the gateway gives: a request started before it is stale
let favoritesRetryAt = 0;    // after a failed request, the next one waits until then (callers draw often)
const favoriteListeners = new Set();
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function fromBase64(str) {
    const clean = String(str).replace(/[^A-Za-z0-9+/]/g, "");
    const out = new Uint8Array(Math.floor(clean.length * 3 / 4));
    let bits = 0, acc = 0, n = 0;
    for (const ch of clean) {
        acc = (acc << 6) | B64.indexOf(ch); bits += 6;
        if (bits >= 8) { bits -= 8; out[n++] = (acc >> bits) & 0xff; }
    }
    return out.subarray(0, n);
}
// Length-delimited fields of one protobuf message: [{ field, start, end }]. Other wire types are skipped.
function protoFields(b, start = 0, end = b.length) {
    const out = [];
    let i = start;
    const varint = () => { let v = 0, m = 1, x; do { x = b[i++]; v += (x & 0x7f) * m; m *= 128; } while (x & 0x80 && i < end); return v; };
    while (i < end) {
        const key = varint(), field = Math.floor(key / 8), wt = key & 7;
        if (wt === 0) varint();
        else if (wt === 1) i += 8;
        else if (wt === 5) i += 4;
        else if (wt === 2) { const len = varint(); out.push({ field, start: i, end: i + len }); i += len; }
        else break;
    }
    return out;
}
function favoritesFromProto(base64) {
    const b = fromBase64(base64);
    const fav = protoFields(b).find(f => f.field === 5);
    if (!fav) return null;
    const dec = new TextDecoder();
    return protoFields(b, fav.start, fav.end).filter(f => f.field === 1).map(f => dec.decode(b.subarray(f.start, f.end)));
}
function setFavorites(list) {
    favoritesSeq++;
    favoriteEmojis = list;
    favoritesStale = false;
    for (const fn of favoriteListeners) try { C.callOwned(fn); } catch (e) { C.report("EmojiStore listener", e); }
}
// One request per account at a time: after a switch the new account asks for its own, and the old
// one's answer (or failure) changes nothing.
function loadFavorites() {
    if (favoritesLoading?.session === login || !accountCertain()) return;
    const gen = accountGen;
    const seq = favoritesSeq;
    const request = favoritesLoading = { session: login };
    const done = () => {
        if (favoritesLoading !== request) return false;
        favoritesLoading = null;
        return gen === accountGen && request.session === login && accountCertain();
    };
    RestAPI.get({ url: "/users/@me/settings-proto/2" }).then(r => {
        if (!done() || seq !== favoritesSeq) return;   // another account now, or the gateway gave a newer list
        setFavorites(r.body?.settings ? favoritesFromProto(r.body.settings) ?? [] : []);
    }, () => { if (done() && seq === favoritesSeq) favoritesRetryAt = N.now() + 60_000; });
}
function favorites() {
    // Callers may be on Phoenix's UI thread (native plugins): start the request from the JS thread.
    if (!accountCertain()) return [];
    const old = () => favoriteEmojis === null || favoritesStale;
    if (old() && favoritesLoading?.session !== login && N.now() >= favoritesRetryAt) {
        const session = login;
        setTimeout(() => { if (session === login && old()) loadFavorites(); }, 0);
    }
    return favoriteEmojis ?? [];
}

const handlers = {
    USER_GUILD_SETTINGS_UPDATE(d) { putGuildSettings(d); },
    USER_SETTINGS_PROTO_UPDATE(d) {
        if (d?.settings?.type !== 2) return;
        if (!accountCertain()) {
            // An unconfirmed event can invalidate a list, never replace it.
            favoritesSeq++;
            favoritesLoading = null;
            favoriteEmojis = null;
            return;
        }
        const list = d.settings.proto ? favoritesFromProto(d.settings.proto) : null;
        if (list) setFavorites(list);
        else if (!d.partial) loadFavorites();
    },
    TYPING_START(d) {
        if (!d?.channel_id || !d.user_id) return;
        if (d.member?.user) putUser(d.member.user);
        if (d.guild_id && d.member) putMember(d.guild_id, { ...d.member, user: d.member.user ?? { id: d.user_id } });
        if (!typing.has(d.channel_id)) typing.set(d.channel_id, new Map());
        // The row may already have hidden an expired indicator before the
        // once-a-second sweep. A fresh event must redraw it in that gap too.
        const now = N.now(), users = typing.get(d.channel_id);
        const isNew = (users.get(d.user_id) ?? 0) <= now;
        users.set(d.user_id, now + 9000);
        typingTimer ??= setInterval(expireTyping, 1000);
        if (isNew) typingChanged();
    },

    // In steps (STEP): 12 MB for an account in 99 servers. Between two of them other JS may find
    // this READY's users in the stores and its guilds not yet.
    *READY(d) {
        const hadJoins = pendingJoins.size > 0;
        pendingJoins.clear();
        privateListComplete = guildListComplete = friendListComplete = false;
        closedDMs = null;
        if (!sentAhead.size) newConnection();
        const switched = !!d.user?.id && switchAccount(String(d.user.id));
        me = putUser(d.user);
        mySessionId = d.session_id ?? null;
        C.dropLoginKeys?.();
        login = d.user?.id ? { id: String(d.user.id) } : null;
        if (login) authSessions.set(login.id, d.auth_session_id_hash);
        favoritesStale = true;
        // A resume that left while this waited: RESUMED is next, and now it is known whose session that is.
        resuming = login && mySessionId && mySessionId === resumedSession ? { id: login.id } : null;
        const lists = listsOf = login;
        if (Array.isArray(d.guild_join_requests)) for (const r of d.guild_join_requests) noteJoinRequest(r, false, true);
        if (login && mySessionId) {
            if (sessionUsers.size >= 20) sessionUsers.delete(sessionUsers.keys().next().value);
            sessionUsers.set(mySessionId, login.id);
        }
        if (switched) accountSwitched();
        // Account switches clear all guilds. Only restore an unlisted guild when we saw
        // it arrive between this sign-in and READY. Without that boundary require the id in READY.
        const observed = identifying;
        identifying = false;
        if (switched) for (const g of sentAhead.values()) {
            if (lists !== listsOf) return;
            if (observed || d.guilds?.some(item => item?.id === g.id)) yield* putGuildSteps(g);
        }
        if (login) C.noticeAccount?.(login.id);   // (@api/Notices)
        yield* forgetJoinTimes();
        heardInVoice = new Set();
        for (const e of readyEntries(d.user_guild_settings)) putGuildSettings(e);
        putSessions(d.sessions);
        unavailableGuilds.clear();
        for (const g of d.guilds ?? []) noteAvailability(g);
        let k = 0;
        wholeReady = allListed(d);
        closedDMs = wholeReady && Array.isArray(d.private_channels) ? new Set(privateChannels.keys()) : null;
        if (wholeReady) yield* forgetGuildsBut(d, lists);
        sentAhead.clear();
        for (const u of d.users ?? []) { putUser(u); if (++k % STEP === 0) yield; }
        for (const g of d.guilds ?? []) { yield* putGuildSteps(g); yield; }
        if (Array.isArray(d.private_channels)) for (const c of d.private_channels) {
            if (!c?.id) closedDMs = null;
            else putChannel(c);
            if (++k % STEP === 0) yield;
        }
        const allFriends = yield* refreshRelationships(d, lists);
        // Channel read states only (other types, e.g. guild events, are keyed by guild id).
        readStatesPartial = !!d.read_state?.partial;
        for (const e of readyEntries(d.read_state)) {
            if (e?.id && e.last_message_id && !e.read_state_type) readStates.set(e.id, String(e.last_message_id));
            if (++k % STEP === 0) yield;
        }
        const merged = d.merged_members ?? [];
        for (let i = 0; i < merged.length; i++) for (const m of merged[i] ?? []) {
            const g = d.guilds?.[i];
            if (g) putMember(g.id, { ...m, user: users.get(m.user_id) ?? { id: m.user_id } });
            if (++k % STEP === 0) yield;
        }
        if (!lists || lists !== listsOf) return;
        guildListComplete = wholeReady;
        friendListComplete = allFriends === true;
        if (hadJoins || pendingJoins.size) UserGuildJoinRequestStore.emitChange();
        askPaneAgain();
        N.log("info", `stores: READY: ${users.size} users, ${guilds.size} guilds, ${channels.size} channels, ${relationships.size} relationships`);
    },
    // Soon after READY, which doesn't say who is in voice: each server's list, the members in it, and presences.
    *READY_SUPPLEMENTAL(d) {
        let k = 0, changed = false;
        const servers = d.guilds ?? [];
        const together = new Set(servers.filter(g => g?.id && Array.isArray(g.voice_states)).map(g => g.id));
        const heard = (gid, uid) => !!heardInVoice?.has(heardKey(gid, uid));
        for (let i = 0; i < servers.length; i++) {
            const gid = servers[i]?.id;
            if (!gid) continue;
            if (together.has(gid)) for (const uid of voiceStates.get(gid)?.keys() ?? []) {
                if (!heard(gid, uid)) { dropVoiceState(gid, uid); changed = true; }
                if (++k % STEP === 0) yield;
            }
            if (together.has(gid)) for (const v of servers[i].voice_states) {
                if (v?.user_id && !heard(gid, v.user_id)) { putVoiceState(v, gid, false, together); changed = true; }
                if (++k % STEP === 0) yield;
            }
            for (const m of d.merged_members?.[i] ?? []) {
                // Somebody the stores don't know is no user without a name, and a member as long as they are in voice.
                const user = users.get(m?.user_id);
                if (user) putMember(gid, { ...m, user }); else if (voiceStates.get(gid)?.has(m?.user_id)) putMember(gid, m);
                if (++k % STEP === 0) yield;
            }
        }
        heardInVoice = null;
        for (const p of d.merged_presences?.friends ?? []) { putPresence(p); if (++k % STEP === 0) yield; }
        for (const list of d.merged_presences?.guilds ?? []) for (const p of list ?? []) { putPresence(p); if (++k % STEP === 0) yield; }
        // Nobody says who went offline while you were: those who aren't in these lists, nor were heard of since READY.
        if (listsOf && Array.isArray(d.merged_presences?.friends) && Array.isArray(d.merged_presences.guilds)) for (const [uid, p] of presences) {
            if (p[HEARD] !== connection && uid !== me?.id) { presences.delete(uid); changed = true; }
            if (++k % STEP === 0) yield;
        }
        // A supplemental update can contain only guilds. Only a complete list,
        // including an explicit empty one, settles which DMs have gone.
        const lazy = d.lazy_private_channels;
        if (listsOf && Array.isArray(lazy)) {
            const lists = listsOf;
            let complete = !d.partial;
            for (const c of lazy) {
                if (!c?.id) complete = false;
                else putChannel(c);
                if (++k % STEP === 0) { yield; if (lists !== listsOf) return; }
            }
            if (closedDMs && complete) {
                for (const id of closedDMs) {
                    forgetChannel(id);
                    if (++k % STEP === 0) { yield; if (lists !== listsOf) return; }
                }
                privateListComplete = true;
                closedDMs = null;
            }
        }
        if (listsOf && wholeReady) { oldPeopleGo = true; lookAtPeople(); }
        if (changed) presencesChanged();   // lists that are drawn already show it too
        askPaneAgain();
    },
    // Discord can send the guild being viewed as INITIAL_GUILD ahead of a stripped READY.
    GUILD_CREATE(g) { noteAvailability(g); return putGuildSteps(g); }, GUILD_UPDATE: putGuildSteps,
    *INITIAL_GUILD(g) {
        if (!sentAhead.size) newConnection();
        if (g?.id) sentAhead.set(g.id, g);
        yield* putGuildSteps(g);
    },
    GUILD_JOIN_REQUEST_CREATE(d) { noteJoinRequest(d); },
    GUILD_JOIN_REQUEST_UPDATE(d) { noteJoinRequest(d); },
    GUILD_JOIN_REQUEST_DELETE(d) { noteJoinRequest(d, true); },
    GUILD_EMOJIS_UPDATE(d) {
        const g = guilds.get(d.guild_id);
        if (g) fileItems(emojis, g, g.emojis, g.emojis = d.emojis ?? []);
    },
    GUILD_STICKERS_UPDATE(d) {
        const g = guilds.get(d.guild_id);
        if (g) fileItems(stickers, g, g.stickers, g.stickers = d.stickers ?? []);
    },
    GUILD_DELETE(d) {
        noteAvailability(d);
        if (d.unavailable) return;
        sentAhead.delete(d.id);
        if (pendingJoins.delete(d.id)) UserGuildJoinRequestStore.emitChange();
        forgetGuild(d.id);
    },
    CHANNEL_CREATE: c => putChannel(c), CHANNEL_UPDATE: c => putChannel(c), THREAD_CREATE: c => putChannel(c), THREAD_UPDATE: c => putChannel(c),
    CHANNEL_DELETE: dropChannel, THREAD_DELETE: dropChannel,
    GUILD_MEMBER_ADD(d) {
        putMember(d.guild_id, d);
        const g = guilds.get(d.guild_id);
        if (g && typeof g.member_count === "number") g.member_count++;
    },
    GUILD_MEMBER_UPDATE(d) { putMember(d.guild_id, d); },
    // A guild's active threads, sent when its channel list is opened (threads made before READY
    // that READY didn't list).
    THREAD_LIST_SYNC(d) { for (const t of d?.threads ?? []) putChannel(t, d.guild_id); },
    GUILD_ROLE_CREATE(d) { const g = guilds.get(d.guild_id); if (g && d.role) (g.roles ??= {})[d.role.id] = withRoleColor(d.role); },
    GUILD_ROLE_UPDATE(d) {
        const g = guilds.get(d.guild_id);
        if (!g || !d.role) return;
        if (g.roles?.[d.role.id] && g.roles[d.role.id].name !== d.role.name) namesVersion++;
        (g.roles ??= {})[d.role.id] = withRoleColor(d.role);
    },
    GUILD_ROLE_DELETE(d) { if (guilds.get(d.guild_id)?.roles?.[d.role_id]) namesVersion++; delete guilds.get(d.guild_id)?.roles?.[d.role_id]; },
    GUILD_MEMBER_REMOVE(d) {
        members.get(d.guild_id)?.delete(d.user?.id);
        const g = guilds.get(d.guild_id);
        if (g && typeof g.member_count === "number" && g.member_count > 0) g.member_count--;
    },
    // The member list Phoenix shows (lazy guild subscription): counts and the listed members.
    GUILD_MEMBER_LIST_UPDATE(d) {
        const g = guilds.get(d.guild_id);
        if (g && typeof d.member_count === "number") g.member_count = d.member_count;
        const online = Array.isArray(d.groups) && d.groups.length && d.groups[0].id !== "unknown"
            ? d.groups.reduce((n, gr) => n + (gr.id === "offline" ? 0 : gr.count ?? 0), 0) : d.online_count;
        // The channels that everyone sees share the list "everyone"; the others have lists of their own.
        if (typeof online === "number")
            onlineCounts.set(d.guild_id, { ...onlineCounts.get(d.guild_id), [d.id === "everyone" ? "everyone" : "other"]: online, last: online });
        for (const op of d.ops ?? []) for (const it of op.items ?? (op.item ? [op.item] : [])) {
            if (!it?.member?.user) continue;
            const { presence, ...member } = it.member;   // (kept in one place only: the member would have the one of this moment for good)
            putMember(d.guild_id, member);
            if (presence) putPresence({ ...presence, user: member.user });
        }
    },
    VOICE_STATE_UPDATE(d) {
        putVoiceState(d, undefined, true);
        heardVoice(d?.guild_id ?? "@me", d?.user_id ?? d?.member?.user?.id);
    },
    // Guilds Phoenix is not subscribed to get their member/voice changes in batches.
    PASSIVE_UPDATE_V2(d) {
        const gid = d?.guild_id;
        if (!gid) return;
        for (const m of d.updated_members ?? []) putMember(gid, m);
        for (const c of d.updated_channels ?? []) if (channels.has(c?.id)) putChannel(c, gid);
        for (const v of d.updated_voice_states ?? []) { putVoiceState(v, gid); heardVoice(gid, v?.user_id); }
        for (const r of d.removed_voice_states ?? []) {
            const uid = typeof r === "string" ? r : r?.user_id;
            dropVoiceState(gid, uid);
            heardVoice(gid, uid);
            trackMyVoice(uid, null);
        }
    },
    *GUILD_MEMBERS_CHUNK(d) {
        let k = 0;
        for (const m of d.members ?? []) { putMember(d.guild_id, m); if (++k % STEP === 0) yield; }
        for (const p of d.presences ?? []) { putPresence(p); if (++k % STEP === 0) yield; }
    },
    RESUMED() {
        sentAhead.clear();
        identifying = false;
        // The resume itself isn't always seen (JS was busy). Whose it was is clear then only if one account
        // has signed in since the start. (accountGen, not sessionUsers: that one drops old sessions.)
        C.dropLoginKeys?.();
        if (login || resuming) login = resuming ?? { id: accountGen === 0 ? login.id : undefined };
        resuming = null;
        resumedSession = undefined;
        if (!accountCertain()) pendingJoins.clear();
        else if (pendingJoins.size) UserGuildJoinRequestStore.emitChange();
        if (login?.id) C.noticeAccount?.(login.id);   // (@api/Notices)
    },
    USER_UPDATE(d) { const u = putUser(d); if (u?.id === me?.id) me = u; },
    // Discord sends one per server you share with the user: the same news several times.
    PRESENCE_UPDATE(d) { putPresence(d); if (presencesStale) presencesChanged(); },
    SESSIONS_REPLACE(d) { putSessions(d); presencesChanged(); },
    RELATIONSHIP_ADD(d) { if (d.user) putUser(d.user); setRelationship(d); },
    RELATIONSHIP_UPDATE: setRelationship,
    RELATIONSHIP_REMOVE(d) { forgetRelationship(relationshipId(d)); },
    MESSAGE_CREATE(d) {
        putMessage(d);
        // A channel the stores don't have (a thread opened since READY): its guild, from the gateway.
        if (d?.channel_id && d.guild_id && !channels.get(d.channel_id)?.guild_id && !guildOf.has(d.channel_id)) {
            if (guildOf.size >= 10000) guildOf.clear();
            guildOf.set(d.channel_id, d.guild_id);
        }
        if (d?.author?.id) stopTyping(d.channel_id, d.author.id);
        if (d?.channel_id && d.id && !((d.flags ?? 0) & 64)) {   // ephemeral (local bot) messages never count as the last message
            const prev = lastMessageIds.get(d.channel_id);
            if (!prev || BigInt(d.id) > BigInt(prev)) lastMessageIds.set(d.channel_id, d.id);
            const ch = channels.get(d.channel_id);
            if (ch && newer(d.id, ch.last_message_id)) ch.last_message_id = d.id;
            if (d.author?.id && d.author.id === me?.id) readStates.set(d.channel_id, d.id);   // sending marks the channel read
        }
    },
    MESSAGE_ACK(d) { if (d?.channel_id && d.message_id) readStates.set(d.channel_id, d.message_id); },
    MESSAGE_UPDATE(d) {
        if (messages.get(d.channel_id)?.has(d.id)) putMessage(d);
        if (d.content !== undefined) searchChanged(d.id);
        const result = searchResults.get(d.id);
        if (result && result.channel_id === d.channel_id) searchResults.set(d.id, { ...result, ...d });
    },
    MESSAGE_DELETE(d) { markDeleted(d.channel_id, d.id); },
    MESSAGE_DELETE_BULK(d) {
        for (const id of Array.isArray(d?.ids) ? d.ids : []) markDeleted(d.channel_id, id);
    },
    MESSAGE_REACTION_ADD(d) { changeReaction(d, d.emoji, d.user_id, !!d.burst, 1); },
    MESSAGE_REACTION_REMOVE(d) { changeReaction(d, d.emoji, d.user_id, !!d.burst, -1); },
    // Batched adds (large servers); assumed shape { reactions: [{ emoji, users: [userId], burst }] }.
    MESSAGE_REACTION_ADD_MANY(d) {
        for (const r of Array.isArray(d?.reactions) ? d.reactions : [])
            for (const u of Array.isArray(r?.users) ? r.users : []) changeReaction(d, r.emoji, typeof u === "string" ? u : u?.id, !!r.burst, 1);
    },
    MESSAGE_REACTION_REMOVE_ALL(d) { editReactions(d, () => []); },
    MESSAGE_REACTION_REMOVE_EMOJI(d) { editReactions(d, list => list.filter(r => !sameEmoji(r.emoji, d.emoji))); },
};

// Raw gateway payloads, before Flux shaping (called by __cinder.flux). storeSteps feeds one: a
// handler that is a generator (READY) is returned as its steps, for the caller to run (cinder.js
// fluxSteps); any other has run when it returns. storeFeed runs it all at once.
// A confirmed login can still be partway through its first list of channels.
let fillingReady = null;
export const loadingReady = () => fillingReady !== null;
function* storeGuarded(type, it) {
    const batch = type === "READY" ? (fillingReady = {}) : null;
    try { yield* it; } catch (e) { C.report(`store ${type}`, e); }
    finally { if (batch && fillingReady === batch) fillingReady = null; }
}
C.storeSteps = (type, d) => {
    const h = handlers[type];
    if (!h) return undefined;
    let r;
    try { r = h(d); } catch (e) { C.report(`store ${type}`, e); return undefined; }
    return r && typeof r.next === "function" ? storeGuarded(type, r) : undefined;
};
C.storeFeed = (type, d) => {
    const steps = C.storeSteps(type, d);
    if (steps) for (const _ of steps) { }
};
for (const t of Object.keys(handlers)) N.fluxWant(t);

// The channel being viewed: the channel of the chat pane Phoenix draws (ui/ui_inject.cpp), known
// even when Phoenix opens the channel from its cache, which sends nothing the interceptors below
// (Phoenix's own message fetches, acks, typing and guild subscriptions) could see.
// Once it has reported, requests Phoenix makes for other channels (a background ack) no longer move
// the selection; before that (or on a build without it) they are the only clue.
let paneKnown = false;
let paneChannelId = undefined;
// The pane that reports is the one in use (ui/chat_panes.h): it can be a thread's or a forum post's beside the open channel,
// and Friends, a forum or a locked channel have none. On Linux Phoenix's own record of where you are says it as well
// (platform/linux/open_channel.cpp), and the selection follows only that. On Windows the window's title does (below).
let openKnown = false;
let besideChannelId = undefined;   // that thread or post
let pointedChannelId = undefined;   // the channel of a pane that is only pointed at
// After an account switch: the new account's pane can be drawn before its READY, which forgets what is open, and it says its
// channel once only. So it is asked again when the servers are in, and when the DMs are. What it said last can also be the
// old account's: that counts only when the new one has the channel.
let paneLost = false, paneBefore = undefined;
const askPaneAgain = () => { if (paneLost) N.channelAgain?.(); };
// A change is a CHANNEL_SELECT, as Discord's client dispatches one when you open a channel. So is
// the first report of a channel: Phoenix's own fetches can have moved the selection there already,
// and nothing dispatched for that.
// pointed: somebody only points at something in that pane. Its buttons and menus are meant then, and the open channel stays.
C.paneChannel = (id, pointed = "") => {
    if (paneLost && id === paneBefore && !channels.has(id)) return;
    paneLost = false;
    const first = !paneKnown, before = [paneChannelId, besideChannelId];
    paneKnown = true;
    pageOnly = false;
    if (id !== paneChannelId) paneAt = Date.now();
    paneChannelId = id;
    const open = openKnown || pointed ? selectedChannelId : besideWhich(pageTitle, id) ?? id;
    pointedChannelId = pointed ? id : undefined;
    if (!openKnown && (open !== selectedChannelId || first)) {
        const old = besideChannelId;
        besideChannelId = open === id ? undefined : id;
        selectOpen(open, first);
        if (old !== undefined) openedChannel(old);
    }
    if (id !== selectedChannelId) besideChannelId = id;
    for (const was of new Set(before)) if (was !== id) openedChannel(was);
    C.uiSchedule?.(!openKnown);
};
// id "": nothing with an id of its own is open.
C.openChannel = id => {
    const first = !paneKnown && !openKnown;
    openKnown = true;
    if ((id || undefined) !== selectedChannelId) {
        const beside = besideChannelId;
        besideChannelId = undefined;
        openedChannel(beside);
    }
    selectOpen(id || undefined, first);
};
const selectOpen = (id, first) => {
    if (id === selectedChannelId && !(first && id)) return;
    pointedChannelId = undefined;
    C.setSelected(id);
    C.dispatchFlux?.("CHANNEL_SELECT", { channelId: id ?? null, guildId: selectedGuildId ?? null });
    C.uiSchedule?.(true);   // it is on screen already
};
// On Windows the window's title says what is open (core/page_title.cpp), also where that has no chat pane:
// "#general | server", "@name", "Friends", each with " - Discord" after it, or "Discord" alone. How the title of a group
// DM looks is not known for certain, so a pane that has just opened, or whose channel the title names, is believed first.
let pageTitle = null;
let pageOnly = false;   // a page without a channel is open
let paneAt = -Infinity;   // when the pane last changed its channel
const PANE_FIRST_MS = 250;
const personNames = id => { const u = users.get(id); return [nicknames.get(id), u?.global_name, u?.username]; };
function titleNames(title, id) {
    const c = channels.get(id);
    if (!c) return false;
    const guild = guilds.get(c.guild_id);
    if (guild) return title === (c.isThread?.() ? `"${c.name}" | ${guild.name}` : `#${c.name} | ${guild.name}`);
    const people = (c.recipients ?? []).flatMap(personNames).filter(Boolean);
    if (c.type === 1) return people.some(name => title === `@${name}`);
    return c.name ? title === c.name : title.split(", ").some(name => people.includes(name));
}
// The channel that a thread or a post is open beside: its parent, when the title names that one.
function besideWhich(title, id) {
    const c = channels.get(id);
    return c?.isThread?.() && titleNames(title, c.parent_id) ? c.parent_id : undefined;
}
function channelOfTitle(title) {
    const found = [];
    for (const g of guilds.values()) {
        if (!title.endsWith(` | ${g.name}`)) continue;
        for (const c of guildChannels.get(g.id)?.values() ?? []) if (title === `#${c.name} | ${g.name}`) found.push(c.id);
    }
    return found.length === 1 ? found[0] : undefined;
}
// Another channel or page is open: the thread that was open beside the one before is gone with it.
function leaveBeside(open) {
    const was = besideChannelId;
    if (was === undefined || (open !== undefined && channels.get(was)?.parent_id === open)) return;
    besideChannelId = undefined;
    openedChannel(was);
}
C.pageTitle = full => {
    const title = /^(?:\(\d+\+?\) |[•●*] ?)?(?:(.*) - )?Discord$/s.exec(full);
    if (!title || openKnown || (title[1] ?? "") === pageTitle) return;
    pageTitle = title[1] ?? "";
    const channel = /^[#@]/.test(pageTitle) || pageTitle.includes(" | ");
    // A thread's pane can come before the title that says it is beside its channel.
    const open = besideWhich(pageTitle, selectedChannelId);
    if (open !== undefined) {
        pageOnly = false;
        if (paneChannelId === selectedChannelId) besideChannelId = paneChannelId;
        return void selectOpen(open, false);
    }
    // (and a thread in full view comes before its own title, while the title of its channel still stands)
    if (paneChannelId !== undefined && paneChannelId === besideChannelId && titleNames(pageTitle, paneChannelId)) {
        pageOnly = false;
        return void selectOpen(paneChannelId, false);
    }
    if (Date.now() - paneAt < PANE_FIRST_MS || titleNames(pageTitle, selectedChannelId)) return;
    if (!channel && !titleNames(pageTitle, paneChannelId)) {
        pageOnly = true;
        leaveBeside(undefined);
        selectOpen(undefined, false);
        return;
    }
    pageOnly = false;
    // (a channel not found by its name is told by its pane, and a thread in full view always)
    const id = channelOfTitle(pageTitle) ?? (titleNames(pageTitle, paneChannelId) ? paneChannelId : undefined);
    if (id === undefined) return;
    leaveBeside(id);
    selectOpen(id, false);
};
// Once the pane has said which channel is open, traffic no longer moves the selection, but it can
// still name the guild: the pane reports its cached channel before READY, when the channel's guild
// isn't known yet.
const selectFromTraffic = (channelId, guildId) => {
    if (pageOnly) return;
    if (!paneKnown && !openKnown) C.setSelected(channelId, guildId);
    else if (guildId && !selectedGuildId && String(channelId) === String(selectedChannelId)) { selectedGuildId = guildId; currentGuildId(); }
};
// (the core is told as well: what it paints is only for this server)
let guildTold = "";
const currentGuildId = () => {
    const id = selectedGuildId ?? channels.get(selectedChannelId)?.guild_id, told = String(id ?? "");
    if (told !== guildTold) {
        globalThis.__native.guildOpen?.(guildTold = told);
        if (id) {
            openedGuilds.delete(id); openedGuilds.add(id);
            if (openedGuilds.size > 10) openedGuilds.delete(openedGuilds.keys().next().value);
        }
        peopleAt = MAX_PEOPLE * 1.1;   // the server before may have been the one that kept many
    }
    return id;
};
C.setSelected = (channelId, guildId) => {
    const before = selectedChannelId;
    selectedChannelId = channelId; selectedGuildId = guildId ?? channels.get(channelId)?.guild_id; currentGuildId();
    if (before !== channelId) openedChannel(before);
};
// The channel of the chat in use: the open one's, or a thread's or post's beside it. Its message box is the one
// DraftStore reads. (Where only the pane says what is open, that is the selection.)
// (While a chat's own bar is made, that chat's: what is made there is shown in that chat, and a click there makes it the
// one in use before the click's handler runs.)
let madeFor = undefined;
C.inChat = (channelId, fn) => {
    const before = madeFor;
    madeFor = channelId;
    try { return fn(); } finally { madeFor = before; }
};
export const shownChannelId = () => madeFor ?? pointedChannelId ?? (paneKnown && (openKnown || (paneChannelId === besideChannelId && paneChannelId !== undefined && besideWhich(pageTitle, paneChannelId) === selectedChannelId)) ? paneChannelId : selectedChannelId);
// Every channel whose messages can be on screen, that one first.
export function channelsOnScreen() {
    const ids = [];
    for (const id of [shownChannelId(), selectedChannelId, besideChannelId]) if (id !== undefined && !ids.includes(id)) ids.push(id);
    return ids;
}
C.storeMessages = list => { putPage(list ?? []); C.uiSchedule?.(true); };
C.favoriteEmojiList = favorites;
C.userById = id => users.get(id);
C.guildOwnerId = id => guilds.get(id)?.owner_id ?? "";
// A user's voice channel before the VOICE_STATE_UPDATE d is applied (VOICE_STATE_UPDATES' oldChannelId). A bot's: in that server.
C.voiceChannelOf = (uid, d) => (d?.member?.user?.bot || users.get(uid)?.bot ? VoiceStateStore.getVoiceState(d?.guild_id, uid) : voiceStateOf(uid))?.channelId;
C.myVoiceElapsed = () => myVoice.since ? N.now() - myVoice.since : -1;
// FavoriteEmojiFirst (native) sorts the first popup too: have the list ready once logged in.
setTimeout(function preloadFavorites() {
    if (favoriteEmojis !== null || (login && favoritesLoading?.session === login)) return;
    if (!me) return void setTimeout(preloadFavorites, 5000);
    if (N.pluginEnabled("FavoriteEmojiFirst", false)) loadFavorites();
}, 5000);

C.removed?.add(name => { for (const set of [typingListeners, favoriteListeners]) for (const fn of [...set]) if (C.isOf(fn, name)) set.delete(fn); });

// ---- Vencord-shaped store objects ----------------------------------------------------------------
// A change listener runs under the owner that added it (js/cinder.js "owners"): one plugin's
// change must not run another plugin's listener as the first plugin's code.
const listeners = () => {
    const set = new Set();
    C.removed?.add(name => { for (const fn of [...set]) if (C.isOf(fn, name)) set.delete(fn); });
    return {
        addChangeListener: fn => set.add(C.claim(fn)), removeChangeListener: fn => set.delete(fn),
        emitChange() { for (const fn of [...set]) try { C.callOwned(fn); } catch (e) { console.error("a listener failed", e); } },
    };
};

export const UserStore = {
    ...listeners(),
    getCurrentUser: () => me,
    getUser: id => users.get(id),
    getUsers: () => Object.fromEntries(users),
    findByTag: (username, discrim) => [...users.values()].find(u => u.username === username && (!discrim || u.discriminator === discrim)),
};

const dmWith = uid => {
    for (const c of privateChannels.values()) if (c.type === 1 && c.recipients?.includes(uid)) return c;
    return undefined;
};
export const ChannelStore = {
    ...listeners(),
    getChannel: id => channels.get(id),
    hasChannel: id => channels.has(id),
    getDMFromUserId: uid => dmWith(uid)?.id,
    getDMChannelFromUserId: dmWith,
    getSortedPrivateChannels: () => [...privateChannels.values()],
    getMutableGuildChannelsForGuild: gid => Object.fromEntries(guildChannels.get(gid) ?? []),
    // Every server channel (Discord's getMutableGuildChannels): one pass, for a scan of all servers.
    getMutableGuildChannels: () => Object.fromEntries([...channels.values()].filter(c => c.guild_id).map(c => [c.id, c])),
};

export const GuildStore = {
    ...listeners(),
    getGuild: id => guilds.get(id),
    getGuilds: () => Object.fromEntries(guilds),
    getGuildCount: () => guilds.size,
    getRoles: id => guilds.get(id)?.roles ?? {},
    getRole: (gid, rid) => guilds.get(gid)?.roles?.[rid],
};

// Servers in an outage. GuildStore has them too: as they were, or only the id of one that was down at the sign-in already.
export const GuildAvailabilityStore = {
    ...listeners(),
    get totalGuilds() { return guilds.size; },
    get totalUnavailableGuilds() { return unavailableGuilds.size; },
    get unavailableGuilds() { return [...unavailableGuilds]; },
    isUnavailable: id => unavailableGuilds.has(id),
};

export const GuildMemberStore = {
    ...listeners(),
    getMember: (gid, uid) => members.get(gid)?.get(uid),
    getMembers: gid => [...(members.get(gid)?.values() ?? [])],
    getMemberIds: gid => [...(members.get(gid)?.keys() ?? [])],
    getNick: (gid, uid) => members.get(gid)?.get(uid)?.nick ?? null,
    isMember: (gid, uid) => !!members.get(gid)?.has(uid),
};

// Member counts: total from the guild (READY / GUILD_CREATE, kept current by member add/remove and
// the member list), online only once Phoenix has received a member list for the guild.
export const GuildMemberCountStore = {
    ...listeners(),
    getMemberCount: gid => guilds.get(gid)?.member_count ?? guilds.get(gid)?.approximate_member_count,
    getMemberCounts: () => Object.fromEntries([...guilds.values()].map(g => [g.id, g.member_count])),
    // With a channel: as its member list shows. (Of the lists that not everyone sees only the one that came last is known.)
    getOnlineCount(gid, channel) {
        const n = onlineCounts.get(gid);
        return n && ((channel ? n[everyoneSees(gid, channel) ? "everyone" : "other"] : undefined) ?? n.last);
    },
};

// Whether the @everyone role may see a channel, a thread's parent for a thread.
function everyoneSees(gid, channel) {
    const c = channelMethods.isThread.call(channel) ? channels.get(channel.parent_id) ?? channel : channel;
    const big = v => { try { return BigInt(v ?? 0); } catch { return 0n; } };
    const ow = (c.permission_overwrites ?? []).find(o => o.id === gid), bit = PermissionsBits.VIEW_CHANNEL;
    if (big(ow?.allow) & bit) return true;
    return !(big(ow?.deny) & bit) && !!(big(guilds.get(gid)?.roles?.[gid]?.permissions) & (bit | PermissionsBits.ADMINISTRATOR));
}

// Roles, highest position first (the @everyone role, whose id is the guild's, last).
const sortedRoles = gid => Object.values(guilds.get(gid)?.roles ?? {})
    .sort((a, b) => (b.position ?? 0) - (a.position ?? 0) || (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
export const GuildRoleStore = {
    ...listeners(),
    getRolesSnapshot: gid => ({ ...(guilds.get(gid)?.roles ?? {}) }),
    getUnsafeMutableRoles: gid => guilds.get(gid)?.roles ?? {},
    getSortedRoles: sortedRoles,
    getRole: (gid, rid) => guilds.get(gid)?.roles?.[rid],
    getManyRoles: (gid, ids) => ids.map(id => guilds.get(gid)?.roles?.[id]).filter(Boolean),
    getEveryoneRole: guild => guilds.get(guild?.id ?? guild)?.roles?.[guild?.id ?? guild],
    getNumRoles: gid => Object.keys(guilds.get(gid)?.roles ?? {}).length,
};

export const VoiceStateStore = {
    ...listeners(),
    getAllVoiceStates: () => Object.fromEntries([...voiceStates].map(([g, m]) => [g, Object.fromEntries(m)])),
    getVoiceStates: gid => Object.fromEntries(voiceStates.get(gid ?? "@me") ?? []),
    getVoiceState: (gid, uid) => voiceStates.get(gid ?? "@me")?.get(uid),
    getVoiceStatesForChannel: cid => {
        const out = {}, gid = channels.get(cid)?.guild_id ?? (privateChannels.has(cid) ? "@me" : undefined);
        // (UserVoiceShow asks for each row it draws: not through all servers)
        for (const m of gid ? [voiceStates.get(gid) ?? []] : voiceStates.values()) for (const [uid, v] of m) if (v.channelId === cid) out[uid] = v;
        return out;
    },
    getVoiceStateForChannel: (cid, uid = me?.id) => voiceGuild.get(uid)?.map(g => voiceStates.get(g)?.get(uid)).find(v => v?.channelId === cid),
    getVoiceStateForUser: voiceStateOf,
    getUserVoiceChannelId: (gid, uid) => voiceStates.get(gid ?? "@me")?.get(uid)?.channelId,
    isInChannel: (cid, uid = me?.id) => VoiceStateStore.getVoiceStateForChannel(cid, uid) != null,
};

// Go Live streams, from the voice states (self_stream). Discord's stream key:
// "guild:<guild>:<channel>:<owner>" or "call:<channel>:<owner>".
const streamOf = (gid, uid, v) => v?.selfStream && v.channelId ? {
    streamType: gid === "@me" ? "call" : "guild", guildId: gid === "@me" ? null : gid, channelId: v.channelId, ownerId: uid,
} : null;
export const ApplicationStreamingStore = {
    ...listeners(),
    getAnyStreamForUser: uid => streamOf(lastVoiceGuild(uid), uid, voiceStateOf(uid)),
    getStreamForUser(uid, gid) { return streamOf(gid ?? "@me", uid, voiceStates.get(gid ?? "@me")?.get(uid)); },
    getAllApplicationStreams() {
        const out = [];
        for (const [gid, m] of voiceStates) for (const [uid, v] of m) { const s = streamOf(gid, uid, v); if (s) out.push(s); }
        return out;
    },
    getAllApplicationStreamsForChannel(cid) { return this.getAllApplicationStreams().filter(s => s.channelId === cid); },
    getActiveStreamForApplicationStream: () => null,
    getCurrentUserActiveStream: () => (me ? ApplicationStreamingStore.getAnyStreamForUser(me.id) : null),
    getName: () => "ApplicationStreamingStore",
};
export const encodeStreamKey = s => s.guildId ? `guild:${s.guildId}:${s.channelId}:${s.ownerId}` : `call:${s.channelId}:${s.ownerId}`;
// The stream's preview image: GET /streams/<key>/preview -> { url } (a signed CDN link). Discord's
// store answers from its cache; here it is fetched (a promise; plugins await it as Vencord's do).
export const ApplicationStreamPreviewStore = {
    ...listeners(),
    async getPreviewURL(guildId, channelId, ownerId) {
        const key = encodeStreamKey({ guildId, channelId, ownerId });
        try {
            const r = await RestAPI.get({ url: `/streams/${encodeURIComponent(key)}/preview`, query: { version: Date.now() } });
            return r.body?.url ?? null;
        } catch { return null; }
    },
    getPreviewURLForStreamKey(key) { const [t, ...rest] = key.split(":"); return t === "guild" ? this.getPreviewURL(rest[0], rest[1], rest[2]) : this.getPreviewURL(null, rest[0], rest[1]); },
    getIsPreviewLoading: () => false,
    getName: () => "ApplicationStreamPreviewStore",
};

// Discord's permission bits (Vencord: PermissionsBits from @webpack/common).
export const PermissionsBits = Object.freeze({
    CREATE_INSTANT_INVITE: 1n << 0n, KICK_MEMBERS: 1n << 1n, BAN_MEMBERS: 1n << 2n, ADMINISTRATOR: 1n << 3n,
    MANAGE_CHANNELS: 1n << 4n, MANAGE_GUILD: 1n << 5n, ADD_REACTIONS: 1n << 6n, VIEW_AUDIT_LOG: 1n << 7n,
    PRIORITY_SPEAKER: 1n << 8n, STREAM: 1n << 9n, VIEW_CHANNEL: 1n << 10n, SEND_MESSAGES: 1n << 11n,
    SEND_TTS_MESSAGES: 1n << 12n, MANAGE_MESSAGES: 1n << 13n, EMBED_LINKS: 1n << 14n, ATTACH_FILES: 1n << 15n,
    READ_MESSAGE_HISTORY: 1n << 16n, MENTION_EVERYONE: 1n << 17n, USE_EXTERNAL_EMOJIS: 1n << 18n,
    VIEW_GUILD_ANALYTICS: 1n << 19n, CONNECT: 1n << 20n, SPEAK: 1n << 21n, MUTE_MEMBERS: 1n << 22n,
    DEAFEN_MEMBERS: 1n << 23n, MOVE_MEMBERS: 1n << 24n, USE_VAD: 1n << 25n, CHANGE_NICKNAME: 1n << 26n,
    MANAGE_NICKNAMES: 1n << 27n, MANAGE_ROLES: 1n << 28n, MANAGE_WEBHOOKS: 1n << 29n,
    MANAGE_GUILD_EXPRESSIONS: 1n << 30n, USE_APPLICATION_COMMANDS: 1n << 31n, REQUEST_TO_SPEAK: 1n << 32n,
    MANAGE_EVENTS: 1n << 33n, MANAGE_THREADS: 1n << 34n, CREATE_PUBLIC_THREADS: 1n << 35n,
    CREATE_PRIVATE_THREADS: 1n << 36n, USE_EXTERNAL_STICKERS: 1n << 37n, SEND_MESSAGES_IN_THREADS: 1n << 38n,
    USE_EMBEDDED_ACTIVITIES: 1n << 39n, MODERATE_MEMBERS: 1n << 40n, VIEW_CREATOR_MONETIZATION_ANALYTICS: 1n << 41n,
    USE_SOUNDBOARD: 1n << 42n, CREATE_GUILD_EXPRESSIONS: 1n << 43n, CREATE_EVENTS: 1n << 44n,
    USE_EXTERNAL_SOUNDS: 1n << 45n, SEND_VOICE_MESSAGES: 1n << 46n, SET_VOICE_CHANNEL_STATUS: 1n << 48n,
    SEND_POLLS: 1n << 49n, USE_EXTERNAL_APPS: 1n << 50n, PIN_MESSAGES: 1n << 51n, BYPASS_SLOWMODE: 1n << 52n,
    MANAGE_OFFICIAL_MESSAGES: 1n << 53n,
});
const ALL_PERMISSIONS = Object.values(PermissionsBits).reduce((a, b) => a | b, 0n);
const big = v => { try { return BigInt(v ?? 0); } catch { return 0n; } };

// Permissions computed from the stores, as Discord does: @everyone and member roles, owner and
// ADMINISTRATOR, then the channel's (a thread's parent's) overwrites for @everyone, roles, member.
// Timed-out members keep only VIEW_CHANNEL and READ_MESSAGE_HISTORY. Unknown members: no roles.
function computePermissions(channelOrGuild, guildId, overwrites, userId = me?.id) {
    let channel = channelOrGuild && !guilds.has(channelOrGuild.id) ? channelOrGuild : undefined;
    const gid = guildId ?? channel?.guild_id ?? channel?.guildId ?? channelOrGuild?.id;
    const guild = guilds.get(gid);
    if (!guild || !userId) return 0n;
    if (guild.owner_id === userId) return ALL_PERMISSIONS;
    const member = members.get(gid)?.get(userId);
    const roles = member?.roles ?? [];
    let perms = big(guild.roles?.[gid]?.permissions);
    for (const r of roles) perms |= big(guild.roles?.[r]?.permissions);
    if (perms & PermissionsBits.ADMINISTRATOR) return ALL_PERMISSIONS;
    if (channel && (channel.type === 10 || channel.type === 11 || channel.type === 12) && channel.parent_id)
        channel = channels.get(channel.parent_id) ?? channel;
    const ows = overwrites ? Object.values(overwrites) : channel?.permission_overwrites ?? [];
    if (channel || overwrites) {
        const everyone = ows.find(o => o.id === gid);
        if (everyone) perms = (perms & ~big(everyone.deny)) | big(everyone.allow);
        let allow = 0n, deny = 0n;
        for (const o of ows) if ((o.type === 0 || o.type === "role") && o.id !== gid && roles.includes(o.id)) { allow |= big(o.allow); deny |= big(o.deny); }
        perms = (perms & ~deny) | allow;
        const mine = ows.find(o => (o.type === 1 || o.type === "member") && o.id === userId);
        if (mine) perms = (perms & ~big(mine.deny)) | big(mine.allow);
    }
    const until = member?.communication_disabled_until;
    if (until && Date.parse(until) > Date.now())
        perms &= PermissionsBits.VIEW_CHANNEL | PermissionsBits.READ_MESSAGE_HISTORY;
    return perms;
}

export const PermissionStore = {
    ...listeners(),
    computePermissions,
    can: (permission, channelOrGuild, guildId, overwrites, userId) =>
        (computePermissions(channelOrGuild, guildId, overwrites, userId) & BigInt(permission)) === BigInt(permission),
    // Threads inherit the parent overwrites, but posting uses a separate permission.
    canSendMessages(channel) {
        if (!channel) return false;
        if (channelMethods.isPrivate.call(channel)) return true;
        if (!channel.guild_id) return false;
        if (!channelMethods.isThread.call(channel)) return PermissionStore.can(PermissionsBits.VIEW_CHANNEL | PermissionsBits.SEND_MESSAGES, channel);
        if (!channel.parent_id || channels.get(channel.parent_id)?.guild_id !== channel.guild_id) return false;
        return PermissionStore.can(PermissionsBits.VIEW_CHANNEL | PermissionsBits.SEND_MESSAGES_IN_THREADS, channel);
    },
    getChannelPermissions: channel => computePermissions(channel),
    getGuildPermissions: guild => computePermissions(guilds.get(guild?.id ?? guild)),
    // Discord's canManageUser: you have the permission and outrank them (the owner outranks all
    // and can't be managed). Positions are each member's highest role.
    canManageUser(permission, user, guild) {
        const g = guilds.get(guild?.id ?? guild), uid = user?.id ?? user;
        if (!g || !uid || !me?.id || uid === g.owner_id) return false;
        if (me.id === g.owner_id) return true;
        if (!PermissionStore.can(permission, g)) return false;
        const top = id => Math.max(0, ...(members.get(g.id)?.get(id)?.roles ?? []).map(r => g.roles?.[r]?.position ?? 0));
        return top(me.id) > top(uid);
    },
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
    getBlockedIDs: () => [...relationships].filter(([, t]) => t === 2).map(([id]) => id),
    getIgnoredIDs: () => [...ignored],
    getRelationships: () => Object.fromEntries(relationships),
    getMutableRelationships: () => new Map(relationships),
};

// Pending applications the signed-in account has actually seen. A READY can omit
// guild_join_requests. There is no separate fetch and no saved list from an earlier login.
function ownJoinRequest(d, removed = false) {
    // A resume can replay missed changes before RESUMED. Accept only the
    // known session of this account. Readers still see nothing until confirmation.
    const replay = !login && !!resuming?.id && resuming.id === accountId && N.changesHeld?.() !== true;
    if (!d || (!replay && !accountCertain())) return;
    const r = d.request ?? d;
    const id = r.guild_id ?? r.guildId ?? d.guild_id ?? d.guildId;
    if (typeof id !== "string" || !/^[1-9]\d{0,19}$/.test(id)) return;
    if ([r.guildId, d.guild_id, d.guildId].some(g => g != null && g !== id)) return;
    // A reviewer can also see other people's requests for the same server.
    const owners = [r.user_id, r.user?.id, r.userId, d.user_id, d.user?.id, d.userId].filter(u => u != null);
    if (!owners.length || owners.some(u => u !== accountId)) return;
    const status = r.status ?? d.status;
    if (!removed && d.status != null && status !== d.status) return;
    return { id, status, replay };
}
// A plugin may see an approval while a known session catches up. Don't expose an
// unconfirmed login. The check stays bound to this exact resume, even after a retry.
export function readOwnGuildJoinRequest(d) {
    const join = ownJoinRequest(d);
    if (!join) return;
    const session = login ?? resuming;
    return { guildId: join.id, status: join.status, confirmed: () => login === session && accountCertain() };
}
function noteJoinRequest(d, removed = false, initial = false) {
    const join = ownJoinRequest(d, removed);
    if (!join) return;
    const { id, status, replay } = join;
    const was = pendingJoins.has(id);
    if (removed || status === "APPROVED" || status === "REJECTED" || status === "WITHDRAWN") pendingJoins.delete(id);
    else if (status === "PENDING" && (initial || !guilds.has(id))) pendingJoins.add(id);
    if (!initial && !replay && was !== pendingJoins.has(id)) UserGuildJoinRequestStore.emitChange();
}
export const UserGuildJoinRequestStore = {
    ...listeners(),
    computeGuildIds: () => accountCertain() ? [...pendingJoins].filter(id => !guilds.has(id)) : [],
    getRequest: guildId => accountCertain() && pendingJoins.has(guildId) && !guilds.has(guildId) ? { guildId } : undefined,
};

export const PresenceStore = {
    ...listeners(),
    getStatus: uid => presences.get(uid)?.status ?? "offline",
    getActivities: uid => presences.get(uid)?.activities ?? [],
    getClientStatus: uid => presences.get(uid)?.clientStatus ?? {},
    getState: () => ({ clientStatuses: Object.fromEntries([...presences].map(([k, v]) => [k, v.clientStatus])) }),
};

export const SessionsStore = {
    ...listeners(),
    getSessions: () => Object.fromEntries(sessions),
    getSession: () => undefined,
};

// Vencord's SpotifyStore, from the Spotify activity Discord shows on you (Phoenix has no Spotify
// player connection of its own): getTrack() gives { id, name, duration, isLocal, album, artists }
// while you listen; album/artist ids come from the activity's metadata. When it has none, only
// loadTrack() gets them, from Spotify's Web API: call it for something the user just asked for.
export const SpotifyStore = {
    ...listeners(),
    getTrack: () => spotifyTrackOf(spotifyActivity),
    // Cinder: getTrack() with the ids, asked for at Spotify if they are missing. Another song by then: still
    // the one that played when it was called. undefined when the account changed meanwhile: do nothing then.
    async loadTrack() {
        const a = spotifyActivity, gen = accountGen;
        if (a && !a.metadata?.album_id) await lookupSpotifyTrack(a.sync_id);
        return gen === accountGen ? spotifyTrackOf(a) : undefined;
    },
    isPlaying: () => !!spotifyActivity,
    getActivity: () => spotifyActivity,
};
function spotifyTrackOf(a) {
    if (!a) return null;
    const full = spotifyTracks.get(a.sync_id);
    if (full) {
        const img = full.album?.images?.[0];
        return {
            id: full.id, name: full.name, duration: full.duration_ms, isLocal: !!full.is_local,
            album: { id: full.album?.id, name: full.album?.name ?? "", image: img && { url: img.url, width: img.width, height: img.height } },
            artists: (full.artists ?? []).map(x => ({ id: x.id, name: x.name, type: "artist", uri: x.uri, href: x.href, external_urls: x.external_urls })),
        };
    }
    const names = (a.state ?? "").split("; ");
    const ids = a.metadata?.artist_ids ?? [];
    const img = a.assets?.large_image?.startsWith("spotify:") ? `https://i.scdn.co/image/${a.assets.large_image.slice(8)}` : undefined;
    return {
        id: a.sync_id, name: a.details ?? "", isLocal: false,
        duration: a.timestamps?.end && a.timestamps?.start ? a.timestamps.end - a.timestamps.start : 0,
        album: { id: a.metadata?.album_id, name: a.assets?.large_text ?? "", image: img && { url: img, width: 640, height: 640 } },
        artists: ids.map((id, i) => ({
            id, name: names[i] ?? "", type: "artist", uri: `spotify:artist:${id}`,
            href: `https://api.spotify.com/v1/artists/${id}`, external_urls: { spotify: `https://open.spotify.com/artist/${id}` },
        })),
    };
}

export const MessageStore = {
    ...listeners(),
    getMessage: (cid, id) => messages.get(cid)?.get(id),
    // Cinder: the message JSON as Discord sent it, e.g. to dispatch a changed copy back to Phoenix.
    getRawMessage: (cid, id) => { const m = messages.get(cid)?.get(id); return m && structuredCloneJson(raw.get(m)); },
    getMessages: cid => {
        const arr = orderedMessages(cid);
        return { _array: arr, toArray: () => arr, last: () => arr[arr.length - 1], first: () => arr[0], length: arr.length, get: id => messages.get(cid)?.get(id), forEach: f => arr.forEach(f), filter: f => arr.filter(f) };
    },
};

const newer = (a, b) => !!a && (!b || BigInt(a) > BigInt(b));
// Newest message: seen since startup, else the channel's last_message_id (READY, CHANNEL_UPDATE).
function lastMessageId(cid) {
    const seen = lastMessageIds.get(cid), last = channels.get(cid)?.last_message_id;
    return last && newer(String(last), seen) ? String(last) : seen;
}
const snowflakeTime = id => Number((BigInt(id) >> 22n) + 1420070400000n);
export const ReadStateStore = {
    ...listeners(),
    lastMessageId,
    ackMessageId: cid => readStates.get(cid),
    // Server channels: newest message (seen, or from READY) past the read state; without a read
    // state, messages since you joined the server count (as in Discord's client), but only when
    // READY's read states were complete. Private channels: messages seen since startup past the
    // read state, as before.
    hasUnread: cid => {
        const guild = guilds.get(channels.get(cid)?.guild_id);
        const ack = readStates.get(cid);
        if (!guild) return newer(lastMessageIds.get(cid), ack);
        const last = lastMessageId(cid);
        if (!last) return false;
        if (ack) return newer(last, ack);
        const joined = Date.parse(guild.joined_at ?? "");
        return !readStatesPartial && !Number.isNaN(joined) && snowflakeTime(last) > joined;
    },
    // The oldest unread message Cinder has seen (only messages that arrived since startup).
    getOldestUnreadMessageId: cid => {
        const ack = readStates.get(cid);
        for (const m of messages.get(cid)?.values() ?? []) if (newer(m.id, ack)) return m.id;
        return undefined;
    },
};

// Vencord's DraftStore for the open message box (Phoenix keeps one draft per channel; Cinder reads
// the one on screen, ui/ui_inject.cpp). Other channels' drafts are not readable: "".
export const DraftType = { ChannelMessage: 0, ThreadSettings: 1, FirstThreadMessage: 2, ApplicationLauncherCommand: 3, Poll: 4, SlashCommand: 5, ForwardContextMessage: 6 };
export const DraftStore = {
    ...listeners(),
    getDraft(channelId, type = DraftType.ChannelMessage) {
        if (type !== DraftType.ChannelMessage || String(channelId) !== String(shownChannelId())) return "";
        return globalThis.__native.draftText?.(String(channelId)) ?? "";
    },
    getState: () => ({}),
    getName: () => "DraftStore",
};
C.draftChanged = () => { DraftStore.emitChange?.(); C.uiSchedule?.(); };
// Vencord's UploadAttachmentStore and UploadManager, for the files of commands' ATTACHMENT options
// (DraftType.SlashCommand): Phoenix's message box cannot take a file for a Cinder command, so
// @api/Commands asks for it with the system Open dialog when the command runs and keeps it here
// until the command is done, as Discord clears them. An upload is { id, filename, mimeType, isImage,
// isVideo, spoiler, description, item: { file, platform } }, its file a File.
const uploads = new Map();   // "channelId:draftType" -> Map(option name -> upload)
const uploadKey = (channelId, draftType) => `${channelId}:${draftType ?? DraftType.ChannelMessage}`;
export const UploadAttachmentStore = {
    ...listeners(),
    getUpload: (channelId, name, draftType) => uploads.get(uploadKey(channelId, draftType))?.get(name),
    getUploads: (channelId, draftType) => [...(uploads.get(uploadKey(channelId, draftType))?.values() ?? [])],
    getFirstUpload: (channelId, draftType) => UploadAttachmentStore.getUploads(channelId, draftType)[0] ?? null,
    hasAdditionalUploads: (channelId, draftType) => UploadAttachmentStore.getUploads(channelId, draftType).length > 1,
    getUploadCount: (channelId, draftType) => UploadAttachmentStore.getUploads(channelId, draftType).length,
    getName: () => "UploadAttachmentStore",
};
export const UploadManager = {
    clearAll(channelId, draftType) {
        if (uploads.delete(uploadKey(channelId, draftType))) UploadAttachmentStore.emitChange?.();
    },
    remove(channelId, name, draftType) {
        if (uploads.get(uploadKey(channelId, draftType))?.delete(name)) UploadAttachmentStore.emitChange?.();
    },
};
// Cinder: @api/Commands adds the file it asked for.
export function addUpload(channelId, name, draftType, upload) {
    const k = uploadKey(channelId, draftType);
    if (!uploads.has(k)) uploads.set(k, new Map());
    uploads.get(k).set(name, upload);
    UploadAttachmentStore.emitChange?.();
}
// The voice channel this client is in: this account's voice state from this session (another
// client of the account, say the phone, can be in voice too); any session before READY says which.
function myVoiceChannelId() {
    if (!me) return undefined;
    const v = voiceStateOf(me.id);
    return v && (!mySessionId || !v.sessionId || v.sessionId === mySessionId) ? v.channelId : undefined;
}
// getShownChannelIds is Cinder's own: a forum has no messages and no message box, the post opened beside it does.
export const SelectedChannelStore = { ...listeners(), getChannelId: () => selectedChannelId, getShownChannelIds: channelsOnScreen, getVoiceChannelId: myVoiceChannelId, getLastSelectedChannelId: () => selectedChannelId };
export const getSessionId = () => mySessionId ?? undefined;
export const SelectedGuildStore = { ...listeners(), getGuildId: currentGuildId, getLastSelectedGuildId: currentGuildId };

// The server a channel belongs to (messages loaded over REST carry no guild_id). For a channel the
// stores don't have, the guild a gateway message in it named, or, for the open channel, the guild
// the selection found (from Phoenix's guild traffic).
C.channelGuild = id => channels.get(id)?.guild_id ?? guildOf.get(id) ?? (id && id === selectedChannelId && !channels.has(id) ? selectedGuildId : undefined);
C.selectedChannel = () => selectedChannelId ?? null;
C.channelById = id => channels.get(id);

// ShowAllMessageButtons: the hover bar's extra button kinds (Phoenix's numbering, see
// plugins/showAllMessageButtons/native.cpp) for messages in the channel on screen, comma separated:
// Copy ID, Copy Link, Mark Unread and Reply always; Bookmark; Pin and Thread when allowed, as the
// web client's Shift extras.
C.messageExtraKinds = () => {
    const kinds = [0, 1, 3, 4, 7];
    const ch = channels.get(shownChannelId());
    if (ch) {
        const dm = ch.type === 1 || ch.type === 3;
        const can = p => PermissionStore.can(p, ch);
        if (dm || can(PermissionsBits.PIN_MESSAGES) || can(PermissionsBits.MANAGE_MESSAGES)) kinds.push(5);
        if (!dm && (ch.type === 0 || ch.type === 5) && can(PermissionsBits.CREATE_PUBLIC_THREADS)) kinds.push(6);
    }
    return kinds.sort((a, b) => a - b).join(",");
};

// Props of a Vencord context menu (by navId) for the menus Phoenix builds natively (ui/nav_menus.cpp).
// a and b are the menu's target ids: user + guild, channel, or guild.
C.navMenuProps = (navId, a, b) => {
    switch (navId) {
        case "user-context":
        {
            // Phoenix builds one user menu for every place; with a DM open with them, it is the
            // menu of that DM row as well, so `channel` is the DM (as on Vencord's DM rows).
            const dm = b ? undefined : ChannelStore.getDMFromUserId?.(a);
            return { user: UserStore.getUser(a) ?? { id: a }, guildId: b || undefined, channel: dm ? channels.get(dm) : undefined };
        }
        case "user-profile-actions":   // a profile's "..." menu: the user, and the server it was opened in
            return { user: UserStore.getUser(a) ?? { id: a }, guildId: b || undefined };
        case "channel-context":
        case "gdm-context":
        case "thread-context": {
            const channel = channels.get(a) ?? { id: a };
            return { channel, guild: channel.guild_id ? guilds.get(channel.guild_id) : undefined };
        }
        case "guild-context":
            return { guild: guilds.get(a) ?? { id: a } };
        case "search-result": {   // a message in the search results (with FullSearchContext on)
            const message = C.findMessage(a) ?? { id: a, channel_id: b };
            return { message, channel: channels.get(b) ?? { id: b } };
        }
        case "dev-context":   // Phoenix's role menu (a role in a profile): Vencord passes the id alone
            return { id: a };
        case "expression-picker": {   // the emoji picker's menu; a = custom emoji id ("0": a standard one), b = animated
            const id = a && a !== "0" ? String(a) : "";
            const e = id ? C.emojiById(id) : undefined;
            if (id && !e) N.log("info", "stores: an emoji that is in no server's emoji list");
            const animated = !!e?.animated || (b && b !== "0");
            const src = id ? `https://cdn.discordapp.com/emojis/${id}.${animated ? "gif" : "webp"}?size=48&animated=${animated}` : "";
            return { target: { dataset: { type: "emoji", id, name: e?.name ?? (id ? "emoji" : ""), animated: String(animated) }, firstChild: { src } } };
        }
    }
    return {};
};

// A custom emoji of a server the user is in (the guild objects keep their emoji lists).
C.emojiById = id => emojis.get(id)?.item;

// Lookup used by the native message menu when MessageLogger has not cached the message.
C.findMessage = id => {
    for (const list of messages.values()) { const m = list.get(id); if (m) { readAt.set(list, m.id); return m; } }
    return searchResults.get(id);
};

// Phoenix identifies with the versions of what it has cached, so Discord would send a partial READY
// (guilds without channels or roles, no private channels, only the read states that changed). The
// core asks for everything instead, as a client without a cache would, before JS has even started
// (core/identify_state.h identify_full): the stores here get full data like on web Discord.
import { addGatewaySendInterceptor, watchGatewayDispatch } from "@api/Gateway";
import { RestAPI } from "cinder/rest";

// Message history Phoenix loads over REST (Vencord's MessageStore has these too).
import { addHttpInterceptor } from "@api/Http";

// The login that Discord has confirmed, or null: from when a login or resume is sent, or somebody logs
// out, until READY or RESUMED. A new object each time, so code can keep it and compare. id: whose it is,
// undefined after a resume of a session whose READY wasn't seen, or after one that wasn't seen itself when
// more than one account has signed in. For what must not reach the wrong
// account: UserStore.getCurrentUser() is still the last one while the next logs in.
export const currentLogin = () => login;
C.currentLogin = currentLogin;
// Which of the devices in GET /auth/sessions (id_hash) this one is.
export const currentAuthSession = () => authSessions.get(login?.id);
// Whether what Discord answers now is for the account these stores have (accountGeneration()), as far as
// Cinder can tell: not while that one or another signs in, and not while two are connected or one has just
// left (twoAccounts(), cinder/accounts.js). For answers that are kept.
export const accountCertain = () => N.changesHeld?.() !== true && !!login?.id && login.id === accountId;
C.accountCertain = accountCertain;
// An editor may be open before the next account is known. Invalidate its
// actions immediately, without passing any account details to listeners.
const lostLogin = listeners();
export function onLoginLost(fn) {
    lostLogin.addChangeListener(fn);
    return () => lostLogin.removeChangeListener(fn);
}
const leaveLogin = (next, session) => {
    if (!next) {   // (else the READY of the session that is resumed may still be waiting for its turn)
        sentAhead.clear();
        identifying = false;
        listsOf = null;
    }
    resumedSession = session;
    const signedIn = !!login;
    login = null;
    C.dropLoginKeys?.();
    resuming = next;
    if (pendingJoins.size) {
        if (!next?.id || next.id !== accountId) pendingJoins.clear();
        UserGuildJoinRequestStore.emitChange();
        C.uiSchedule?.();
    }
    if (signedIn) lostLogin.emitChange();
};
watchGatewayDispatch("send:2", () => { leaveLogin(null); identifying = true; });
watchGatewayDispatch("send:6", d => leaveLogin({ id: sessionUsers.get(d?.session_id) }, d?.session_id));
addHttpInterceptor("request", "POST /auth/logout", () => { leaveLogin(null); });

const seePage = (body, { status }) => {
    if (status === 200 && Array.isArray(body)) putPage(body);
};
seePage.cinderReads = true;   // what it does to its copy isn't for Discord (js/cinder.js commit)
addHttpInterceptor("response", "GET /channels/:id/messages", seePage);
// Vencord's UserAffinitiesStore: the people you talk to most, from Discord's
// GET /users/@me/affinities/v2/users ({ user_affinities: [{ other_user_id, is_friend, dm_rank,
// communication_rank, ... }] }). Cinder fills it only through UserAffinitiesStore.fetch() (one
// request, through Phoenix's client, when a plugin asks): an answer to Phoenix's own request can't be
// told apart from one asked before an account switch. Each request belongs to the account
// generation it was sent in (accountGeneration(), below); an answer for an older one is dropped.
const userAffinities = new Map();   // other user id -> affinity (Vencord's camelCase fields)
let affinitiesFetched = 0;          // when the last answer came (ms), 0: never
let affinitiesLoading = null;       // { gen, promise }: this account's request on its way
const AFFINITY_FIELDS = ["user_segment", "other_user_segment", "is_friend", "dm_probability", "dm_rank", "vc_probability", "vc_rank",
    "server_message_probability", "server_message_rank", "communication_probability", "communication_rank"];
const camelOf = k => k.replace(/_(\w)/g, (_, c) => c.toUpperCase());
function putAffinities(body) {
    if (!Array.isArray(body?.user_affinities)) return false;
    userAffinities.clear();
    for (const a of body.user_affinities) {
        if (!a?.other_user_id) continue;
        const one = { otherUserId: String(a.other_user_id) };
        for (const k of AFFINITY_FIELDS) if (a[k] !== undefined) one[camelOf(k)] = a[k];
        userAffinities.set(one.otherUserId, one);
    }
    affinitiesFetched = Date.now();
    UserAffinitiesStore.emitChange();
    return true;
}
// On an account switch (switchAccount): the old account's answer and request are forgotten.
function resetAffinities() {
    userAffinities.clear();
    affinitiesFetched = 0;
    affinitiesLoading = null;
}
// Higher first; a user without an affinity after everyone with one.
const byAffinity = field => (a, b) => accountCertain()
    ? (userAffinities.get(b)?.[field] ?? -1) - (userAffinities.get(a)?.[field] ?? -1) : 0;
const fetchingAffinities = () => !!affinitiesLoading && affinitiesLoading.session === login;
const AFFINITIES_FRESH_MS = 60 * 60 * 1000;
export const UserAffinitiesStore = {
    ...listeners(),
    getState: () => accountCertain() ? { lastFetched: affinitiesFetched, userAffinities: [...userAffinities.values()] } : { lastFetched: 0, userAffinities: [] },
    getUserAffinities: () => accountCertain() ? [...userAffinities.values()] : [],
    getUserAffinitiesMap: () => accountCertain() ? new Map(userAffinities) : new Map(),
    getUserAffinity: id => accountCertain() ? userAffinities.get(String(id)) : undefined,
    isFetching: fetchingAffinities,
    // Not fetched in the last hour, and not on its way.
    shouldFetch: () => accountCertain() && !fetchingAffinities() && Date.now() - affinitiesFetched > AFFINITIES_FRESH_MS,
    compare: (a, b) => byAffinity("communicationProbability")(a, b),
    compareByDmProbability: (a, b) => byAffinity("dmProbability")(a, b),
    // Cinder: ask Discord (unless an answer is fresh, or this account's request is on its way).
    // Resolves to whether the store holds this account's answer now; a failed request is reported to
    // the caller's catch. An answer that lands after an account switch is dropped (resolves false).
    fetch(force = false) {
        if (!accountCertain()) return Promise.resolve(false);
        if (fetchingAffinities()) return affinitiesLoading.promise;   // this account's: a switch forgets the old one
        if (!force && !UserAffinitiesStore.shouldFetch()) return Promise.resolve(affinitiesFetched > 0);
        const mine = { gen: accountGen, session: login };
        mine.promise = RestAPI.get({ url: "/users/@me/affinities/v2/users" })
            .then(r => mine.gen === accountGen && mine.session === login && accountCertain() && putAffinities(r.body))
            .finally(() => { if (affinitiesLoading === mine) affinitiesLoading = null; });
        affinitiesLoading = mine;
        return mine.promise;
    },
};

function markDeleted(channel, id) {
    const m = messages.get(channel)?.get(id);
    if (m) m.deleted = true;
    searchChanged(id);
    searchResults.delete(id);
}

// Search results, kept apart from the channels' history (they are not part of it) for the message
// menu items plugins add to a result's menu (FullSearchContext): { messages: [[message], ...] }.
const searchResults = new Map();   // id -> message, the last 500
// A response has no request ID. Group overlapping searches by channel or
// server, without retaining query text. When logins overlap, trust neither
// response. An abandoned request expires after two minutes.
const searches = new Map(), searchLifetime = 120000;
let searchOverflowUntil = -Infinity;
function searchChanged(id) {
    for (const batch of searches.values()) {
        if (!batch.login) continue;
        if (batch.changed.size >= 500) batch.login = null;
        else batch.changed.add(id);
    }
}
for (const route of ["GET /guilds/:id/messages/search", "GET /channels/:id/messages/search"]) {
    addHttpInterceptor("request", route, (_, { path }) => {
        const key = path.split("?", 1)[0], now = N.now();
        for (const [k, old] of searches) if (now >= old.until) searches.delete(k);
        const batch = searches.get(key);
        if (batch) {
            batch.pending++;
            batch.until = now + searchLifetime;
            if (!accountCertain() || batch.login !== login) batch.login = null;
        } else if (searches.size >= 32 || now < searchOverflowUntil) {
            // A reply we cannot attribute must not be used by a later login.
            searchOverflowUntil = now + searchLifetime;
        } else if (key.length <= 100) {
            searches.set(key, { login: accountCertain() ? login : null, pending: 1, until: now + searchLifetime, changed: new Set() });
        }
    });
    addHttpInterceptor("response", route, (body, { path, status }) => {
        const key = path.split("?", 1)[0], batch = searches.get(key);
        if (!batch) return;
        if (--batch.pending === 0) searches.delete(key);
        if (!accountCertain() || batch.login !== login || N.now() >= batch.until) return;
        if (status !== 200 || !Array.isArray(body?.messages)) return;
        for (const group of body.messages) for (const m of Array.isArray(group) ? group : [group]) {
            if (!m?.id || batch.changed.has(m.id)) continue;
            searchResults.delete(m.id);
            searchResults.set(m.id, m);
            if (searchResults.size > 500) searchResults.delete(searchResults.keys().next().value);
        }
    });
}

// The channel open in Phoenix. Phoenix does not tell Cinder, so it is taken from what Phoenix itself
// sends: guild subscriptions (op 14 / op 37, sent when a guild channel is viewed) and, for any
// channel, loading its history, acking it or typing in it.
function selectFromSubscriptions(d) {
    const subs = d?.subscriptions ?? (d?.guild_id ? { [d.guild_id]: d } : null);
    if (!subs || typeof subs !== "object") return;
    for (const [guildId, sub] of Object.entries(subs)) {
        const ids = Object.keys(sub?.channels ?? {});
        if (ids.length) selectFromTraffic(ids[ids.length - 1], guildId);
    }
}
addGatewaySendInterceptor(14, d => { selectFromSubscriptions(d); });
addGatewaySendInterceptor(37, d => { selectFromSubscriptions(d); });
const channelOf = path => /^\/channels\/(\d+)/.exec(path)?.[1];
addHttpInterceptor("request", "GET /channels/:id/messages", (body, { path }) => { const c = channelOf(path); if (c) selectFromTraffic(c); });
addHttpInterceptor("request", "POST /channels/:id/messages/:id/ack", (body, { path }) => { const c = channelOf(path); if (c) selectFromTraffic(c); });
addHttpInterceptor("block", "POST /channels/:id/typing", ({ path }) => { const c = channelOf(path); if (c) selectFromTraffic(c); return false; });

// Messages on screen that Cinder has not seen (Phoenix drew them from its own cache): load the
// open channel's history around them once, through Phoenix's own client as opening a channel
// does, then ask Phoenix to draw again. At most one request per channel every 30 seconds, and never again
// for one that Discord doesn't have any more (a deleted message that a plugin keeps on screen).
const fetchedAt = new Map();   // channelId -> time of the last history request
// Messages that were asked for in vain, the last 1000, with the channel they were asked for in: one drawn in a list of
// mentions or pins can be from another channel than the open one, and is there once that is open.
const notThere = new Set();
const inVain = (ch, id) => `${ch} ${id}`;
const giveUp = (ch, id) => { if (notThere.size >= 1000) notThere.delete(notThere.keys().next().value); notThere.add(inVain(ch, id)); };
let wanted = null;
C.wantMessage = id => {
    const ch = shownChannelId();
    if (!ch || !accountCertain() || !/^\d+$/.test(String(id)) || notThere.has(inVain(ch, id))) return;
    if (Date.now() - (fetchedAt.get(ch) ?? 0) < 30000) return;
    // Keep one timer. Switching channels while it waits must not lose the new channel's first lookup.
    if (wanted?.ch === ch && wanted.session === login) return;
    const waiting = !!wanted;
    wanted = { ch, session: login, id: String(id), at: readAt.get(messages.get(ch)) };
    if (waiting) return;
    const gen = accountGen;
    setTimeout(() => {
        if (gen !== accountGen || !wanted) return;
        const { ch, session, id, at } = wanted;
        wanted = null;
        const sameLogin = () => session === login && accountCertain();
        if (!sameLogin() || shownChannelId() !== ch) return;
        fetchedAt.set(ch, Date.now());
        RestAPI.get({ url: `/channels/${ch}/messages`, query: { around: String(id), limit: 50 } })
            .then(r => {
                if (gen !== accountGen || !sameLogin() || r?.status !== 200 || !Array.isArray(r.body)) return;
                // Only a page for this channel can tell us that a message really is missing.
                const validId = value => typeof value === "string" && /^[0-9]+$/.test(value);
                if (r.body.some(m => !validId(m?.id) || m.channel_id !== ch
                    || (m.mentions != null && (!Array.isArray(m.mentions) || m.mentions.some(u => !validId(u?.id ?? u)))))) return;
                // Keep a newer reading position, but still fill gaps in view.
                // Even drawing a cached row after the missing one advances readAt.
                const now = readAt.get(messages.get(ch));
                putPage(r.body, now === at || now === undefined);
                // An empty page or one cut short on one side cannot establish a
                // deletion. Only remember a gap between messages on both sides.
                if (shownChannelId() === ch && !messages.get(ch)?.has(id) && !r.body.some(m => m.id === id)
                    && r.body.some(m => idOrder(m.id, id) < 0) && r.body.some(m => idOrder(m.id, id) > 0)) giveUp(ch, id);
                N.requestRedraw?.();
            }, e => {   // (Discord doesn't give this channel's history out: not every 30 seconds)
                if (gen !== accountGen || !sameLogin()) return;
                if (e?.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429)
                    fetchedAt.set(ch, Date.now() + 10 * 60_000);
            });
    }, 300);
};

// ---- account switches ----------------------------------------------------------------------------
// A READY for another account than the last one: everything known only through the old account is
// dropped before the new READY fills the stores (guilds, channels, members, relationships, messages,
// read states, settings, ...). Users stay (a user's object is the same whoever asks) and so does what
// is not about an account. accountGeneration() goes up on each switch: work started for one account
// (a request, a lookup) can check it when it completes and drop what is no longer for the account
// in. A READY of the same account (a reconnect) drops only what its lists don't have any more (allListed, above).
// Not covered: an answer to one of Phoenix's own requests made before the switch and arriving after it
// (message history) still goes into the stores, as the HTTP hook can't tell which request an
// answer is for. Code that must not mix accounts asks for itself and checks accountGeneration().
let accountId = null;
let accountGen = 0;
export const accountGeneration = () => accountGen;
C.accountGeneration = accountGeneration;
// Clears the old account's state; whether it switched. accountSwitched() tells the listeners once
// READY has set the new identity (UserStore.getCurrentUser(), the session).
function switchAccount(id) {
    if (accountId === null || accountId === id) { accountId = id; return false; }
    accountId = id;
    accountGen++;
    closedDMs = null;
    C.discardPreparedSends?.();
    for (const m of [guilds, unavailableGuilds, emojis, stickers, channels, guildChannels, privateChannels, members, relationships, ignored, nicknames, presences, messages, readStates, lastMessageIds,
        sessions, voiceStates, voiceGuild, onlineCounts, guildOf, guildSettings, typing, uploads, searchResults, fetchedAt, notThere, openedGuilds]) m.clear();
    messageCount = 0;
    readStatesPartial = true;
    mySessionId = null;
    selectedChannelId = selectedGuildId = undefined;
    currentGuildId();
    paneKnown = openKnown = false;
    paneBefore = paneChannelId ?? paneBefore;
    paneLost = true;
    paneChannelId = besideChannelId = pointedChannelId = undefined;
    spotifyActivity = null;
    spotifyToken = null;
    favoriteEmojis = null;
    favoritesLoading = null;
    favoritesRetryAt = 0;
    myVoice = { channelId: null, since: 0 };
    wanted = null;   // its timer sees the generation changed and does nothing
    resetAffinities();
    namesVersion++;
    return true;
}
function accountSwitched() {
    N.log("info", "stores: account switched, per-account stores cleared");
    for (const store of [ChannelStore, GuildStore, GuildAvailabilityStore, GuildMemberStore, GuildMemberCountStore, GuildRoleStore, VoiceStateStore, RelationshipStore,
        PresenceStore, SessionsStore, MessageStore, ReadStateStore, UploadAttachmentStore, SelectedChannelStore, SelectedGuildStore, UserAffinitiesStore])
        store.emitChange?.();
    typingChanged();
    for (const fn of [...favoriteListeners]) try { C.callOwned(fn); } catch (e) { console.error("a listener failed", e); }
}
