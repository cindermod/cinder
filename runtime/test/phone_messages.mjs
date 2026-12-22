// Discord's message list and gateway for the phone tests, as in 359.0: the same paths, functions and names, written
// anew and only as deep as Cinder looks.
//   const chat = makeChat(); startPhone({ discord: chat.files })
//   chat.receive(phone, type, d)   the socket hands over a dispatch
//   chat.message(phone, channel, id), chat.list(phone, channel)   what Discord shows
//   chat.actions                   what went through Discord's dispatcher: its other stores would have seen it
//   chat.order                     the dispatches Discord handled, in order: [type, d]
import { contract } from "../host/build.mjs";

export const GATEWAY = "modules/gateway/GatewaySocketDispatcher.tsx";
export const LISTS = "lib/ChannelMessages.tsx", STORE = "stores/MessageStore.tsx", USERS = "stores/UserStore.tsx", REPLIES = "modules/replies/ReferencedMessageStore.tsx";
const RECORDS = "modules/messages/MessageRecordUtils.tsx";
export const ME = "100000000000000010", CHANNEL = "300000000000000001";

export function makeChat({ without = [], changed = {} } = {}) {
    const chat = { actions: [], order: [], changes: 0, bottom: true, truncated: [] };
    const embed = e => ({
        id: `embed_${e.url}`, url: e.url, type: e.type, rawTitle: e.title, rawDescription: e.description, contentScanVersion: e.content_scan_version,
        ...(e.thumbnail && { thumbnail: { url: e.thumbnail.url, proxyURL: e.thumbnail.proxy_url, width: e.thumbnail.width, height: e.thumbnail.height, srcIsAnimated: false } }),
        ...(e.video && { video: { url: e.video.url } }), ...(e.provider && { provider: { name: e.provider.name } }),
    });
    class User { constructor(u) { Object.assign(this, { id: u.id, username: u.username, globalName: u.global_name, avatar: u.avatar, bot: !!u.bot, publicFlags: u.public_flags ?? 0 }); } }
    const media = m => ({ content: m.content ?? "", attachments: m.attachments ?? [], embeds: (m.embeds ?? []).map(embed), stickerItems: m.sticker_items ?? [], components: (m.components ?? []).map(c => ({ ...c, made: true })) });
    class Snapshot { constructor(s) { this.message = Object.assign(new Minimal(), media(s.message)); } }
    class Minimal { }
    class Message extends Minimal { hasFlag(f) { return (this.flags & f) !== 0; } }
    const createMessageRecord = m => Object.assign(new Message(), media(m), {
        id: m.id, channel_id: m.channel_id, type: m.type ?? 0, flags: m.flags ?? 0, state: m.state ?? "SENT", pinned: !!m.pinned, nonce: m.nonce, bot: false,
        author: m.author && new User(m.author), mentions: (m.mentions ?? []).map(u => u.id), messageReference: m.message_reference, messageSnapshots: (m.message_snapshots ?? []).map(s => new Snapshot(s)),
    });
    const updateMessageRecord = (own, m) => {
        if (m.edited_timestamp != null) return createMessageRecord(m);
        const out = Object.assign(new Message(), own);
        if (m.attachments != null) out.attachments = m.attachments;
        if (m.content) out.content = m.content;
        if (m.embeds != null) out.embeds = m.embeds.map(embed);
        if (m.message_snapshots != null) out.messageSnapshots = m.message_snapshots.map(s => new Snapshot(s));
        out.pinned = m.pinned;
        if (m.flags != null) out.flags = m.flags;
        if (m.components != null) out.components = m.components.map(c => ({ ...c, made: true }));
        if (m.mentions != null) out.mentions = m.mentions.map(u => u.id);
        return out;
    };
    class ChannelMessages {
        static _all = {};
        static get(id) { return this._all[id]; }
        static getOrCreate(id) { return this._all[id] ??= new this(id); }
        static commit(m) { this._all[m.channelId] = m; }
        constructor(id) { this.channelId = id; this.list = []; this.ready = true; this.hasMoreAfter = false; }
        with(list) { return Object.assign(new ChannelMessages(this.channelId), this, { list }); }
        has(id) { return this.list.some(m => m.id === id); }
        get(id) { return this.list.find(m => m.id === id); }
        update(id, fn) { return this.with(this.list.map(m => m.id === id ? fn(m) : m)); }
        remove(id) { return this.with(this.list.filter(m => m.id !== id)); }
        receiveMessage(m, atBottom = true) { chat.truncated.push(atBottom ? "top" : "bottom"); return this.hasMoreAfter ? this : this.with([...this.list, createMessageRecord(m)]); }
    }
    const people = new Map();
    const referenced = new Map(), State = { LOADED: 0, NOT_LOADED: 1, DELETED: 2, 0: "LOADED", 1: "NOT_LOADED", 2: "DELETED" };
    const learn = u => { if (u?.id && !people.has(u.id)) people.set(u.id, new User(u)); };
    function handle(type, d) {
        chat.order.push([type, d]);
        if (type === "READY") { learn(d.user); chat.me = d.user.id; return; }
        if (type !== "MESSAGE_CREATE" && type !== "MESSAGE_UPDATE") return;
        chat.actions.push(type);
        learn(d.author);
        for (const u of d.mentions ?? []) learn(u);
        const messages = ChannelMessages.getOrCreate(d.channel_id);
        if (type === "MESSAGE_UPDATE") { if (messages.has(d.id)) ChannelMessages.commit(messages.update(d.id, own => updateMessageRecord(own, d))); return; }
        const ref = d.message_reference;
        if (ref?.message_id) referenced.set(ref.message_id, d.referenced_message ? { state: 0, message: createMessageRecord(d.referenced_message) } : { state: d.referenced_message === null ? 2 : 1 });
        ChannelMessages.commit(messages.receiveMessage(d));
    }
    class GatewaySocketDispatcher {
        queue = [];
        receiveDispatch(data, type, analytics) { if (chat.broken) throw Error("Discord's own"); this.queue.push({ data, type, analytics }); this.flush(); }
        flush() { for (const e of this.queue.splice(0)) handle(e.type, e.data); }
        clear() { this.queue.length = 0; chat.cleared = true; }
    }
    // Methods are on the class, as Discord's are.
    const store = more => Object.create({ emitChange() { chat.changes++; }, ...more });
    chat.files = Object.fromEntries(Object.entries({
        [GATEWAY]: () => ({ default: GatewaySocketDispatcher }),
        "Dispatcher.tsx": () => ({ default: { dispatch(a) { chat.actions.push(a.type); } } }),
        "records/UserRecord.tsx": () => ({ default: User }),
        [USERS]: () => ({ default: store({ getUser: id => people.get(id), getCurrentUser: () => people.get(chat.me) }) }),
        "stores/DimensionStore.tsx": () => ({ default: store({ isAtBottom: () => chat.bottom }) }),
        [RECORDS]: () => ({ createMessageRecord, updateMessageRecord }),
        [LISTS]: () => ({ default: ChannelMessages }),
        [STORE]: () => ({ default: store({}) }),
        [REPLIES]: () => ({ default: store({ getMessageByReference: r => referenced.get(r?.message_id) ?? { state: 1 } }), ReferencedMessageState: State }),
        "modules/messages/canEditMessage.tsx": () => ({ default: (m, me) => m.author.id === me && m.state === "SENT" }),
        "utils/ReportUtils.tsx": () => ({ canReportUser: () => true, canReportMessage: m => m.author.id !== chat.me, canDeleteAndReportMessage: () => true }),
        "modules/report_to_mod/ReportToModUtils.tsx": () => ({ canReportMessageToMods: m => !!m }),
        ...changed,
    }).filter(([path]) => !without.includes(path)));
    let socket;
    chat.socket = p => { if (socket?.p !== p) { const D = p.discord.r(GATEWAY).default; socket = { p, d: new D() }; } return socket.d; };
    // Until the answers are there.
    chat.receive = async (p, type, d, ...rest) => { chat.socket(p).receiveDispatch(d, type, ...rest); await chat.rest(p); };
    chat.rest = async p => { for (let i = 0; i < 4; i++) await p.settle(); };
    chat.list = (p, channel = CHANNEL) => p.discord.r(LISTS).default.get(channel)?.list ?? [];
    chat.message = (p, id, channel = CHANNEL) => chat.list(p, channel).find(m => m.id === id);
    chat.readRef = (p, m) => p.discord.r(REPLIES).default.getMessageByReference(m.messageReference);
    chat.open = async p => { await chat.receive(p, "READY", READY()); };
    return chat;
}
export const user = (n, more) => ({ id: `1000000000000000${n}`, username: `user${n}`, global_name: null, discriminator: "0", avatar: null, public_flags: 0, ...more });
export const READY = () => ({
    v: 9, session_id: "SECRET-session", user: { ...user(10), username: "me" }, users: [user(20)], relationships: [{ id: user(21).id, type: 2, user_id: user(21).id }],
    guilds: [{ id: "200000000000000001", properties: { id: "200000000000000001", name: "Club", owner_id: ME }, roles: [], channels: [{ id: CHANNEL, type: 0, name: "general", position: 0, nsfw: true }], emojis: [], stickers: [], threads: [] }],
    private_channels: [{ id: "300000000000000009", type: 1, recipient_ids: [user(20).id] }], merged_members: [[]],
    read_state: { entries: [], partial: false, version: 1 }, user_guild_settings: { entries: [], partial: false, version: 1 }, sessions: [],
});
// Every other feature is there and does nothing, so that a plugin that needs one starts. What is given is itself.
export const others = (...real) => Object.fromEntries(contract.features.map(f => f.id).filter(id => !real.some(r => id === r || id.startsWith(`${r}.`)) && id !== "core" && id !== "wait")
    .map(id => [id, new Proxy({}, { get: () => () => undefined })]));
// A click in the message menu of a plugin, which gets the whole message, as from the client. false: it has no such entry.
export function click(p, plugin, id, m) {
    const menu = JSON.parse(p.C.messageMenu(plugin, JSON.stringify(m)) ?? "null");
    if (!menu?.add.some(e => e.id === id)) return false;
    p.C.menuAction(plugin, id);
    return true;
}
let last = 0;
export const message = more => ({
    id: String(400000000000000000n + BigInt(++last) * 1000000n), channel_id: CHANNEL, type: 0, content: "hi", author: user(20), timestamp: "2026-12-01T10:00:00.000Z", edited_timestamp: null,
    flags: 0, tts: false, pinned: false, mention_everyone: false, mentions: [], mention_roles: [], attachments: [], embeds: [], components: [], ...more,
});
