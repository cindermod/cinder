// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// Discord's stores that only plugins ask for: a server's channels in order, the order of your servers and DMs, your
// language and theme. They keep nothing of their own and hear of nothing until somebody asks: each answer is made from
// cinder/stores when it is asked for, and the gateway is listened to only while a change listener is there. The one
// thing kept is a few hundred bytes of your settings (mainSettings), as Discord sends them only once.
import { FluxDispatcher } from "@webpack/common";
import { byteAt, byteLength, fieldsOf } from "cinder/proto";
import { RestAPI } from "cinder/rest";
import { accountCertain, ChannelStore, currentLogin, GuildStore, PermissionsBits, PermissionStore, ReadStateStore, UserStore } from "cinder/stores";

const C = globalThis.__cinder;
const N = globalThis.__native;

// ---- change listeners ------------------------------------------------------------------------------
// A store that tells of changes after these events. counts(event): whether this one is a change. The events are only
// asked for while somebody listens (each costs the gateway thread a copy).
function changes(types, counts) {
    const set = new Set();
    let on = false;
    const emitChange = () => { for (const fn of [...set]) try { C.callOwned(fn); } catch (e) { C.report("a store's listener", e); } };
    const heard = C.unowned(e => { if (!counts || counts(e)) emitChange(); });
    const look = () => {
        if (on === set.size > 0) return;
        on = !on;
        for (const type of types) if (on) FluxDispatcher.subscribe(type, heard); else FluxDispatcher.unsubscribe(type, heard);
    };
    C.removed?.add(name => { for (const fn of [...set]) if (C.isOf(fn, name)) set.delete(fn); look(); });
    const add = fn => { set.add(C.claim(fn)); look(); }, remove = fn => { set.delete(fn); look(); };
    return { addChangeListener: add, removeChangeListener: remove, addReactChangeListener: add, removeReactChangeListener: remove, emitChange };
}

// ---- your settings (PreloadedUserSettings) ---------------------------------------------------------
// READY has them, or leaves them out when Discord thinks that this client knows them; then Discord is asked when a
// plugin wants something of them for the first time. An update has the groups that changed, each as a whole.
const LANGUAGE = 12, APPEARANCE = 13, FOLDERS = 14;
const groups = new Map();   // field -> [{ text, start, end }], a piece of the base64 text each
let settingsOf = null;      // whose they are
let whole = false;          // all three are known (one that isn't there has Discord's defaults)
let asking = null;          // the login with a question on its way
let askAgainAt = 0;
let made = {};              // what was read of them

function forget() { groups.clear(); whole = false; made = {}; }
// From cinder/stores. full: all of the settings, not only what changed.
C.mainSettings = (base64, full) => {
    const id = currentLogin()?.id ?? null;
    if (settingsOf !== id) { forget(); settingsOf = id; }
    if (id === null || typeof base64 !== "string" || !base64) return;
    let found;
    try {
        const end = byteLength(base64);
        found = [LANGUAGE, APPEARANCE, FOLDERS].map(field => [field, fieldsOf(base64, field, 2, 0, end).map(p => {
            const from = Math.floor(p.start / 3);   // (whole groups of four characters)
            return { text: base64.slice(from * 4, Math.ceil(p.end / 3) * 4), start: p.start - from * 3, end: p.end - from * 3 };
        })]);
    } catch { if (full) forget(); return; }
    for (const [field, parts] of found) if (parts.length) groups.set(field, parts); else if (full) groups.delete(field);
    if (full) whole = true;
    made = {};
};
function askForSettings() {
    const login = currentLogin();
    if (whole && settingsOf === login?.id || !accountCertain() || asking === login || N.now() < askAgainAt) return;
    asking = login;
    const over = () => { if (asking === login) asking = null; };
    C.runAs(null, () => RestAPI.get({ url: "/users/@me/settings-proto/1" }).then(r => {
        over();
        if (currentLogin() !== login || whole && settingsOf === login.id) return;
        C.mainSettings(r?.body?.settings, true);
        if (!whole) askAgainAt = N.now() + 60_000;
        for (const store of [SortedGuildStore, LocaleStore, ThemeStore]) store.emitChange();
    }, () => { over(); askAgainAt = N.now() + 60_000; }));
}
// What `read` makes of a group's parts, once. Settings that can't be read are as if they weren't there.
function setting(field, name, read, missing) {
    if (currentLogin()?.id !== settingsOf || !whole) askForSettings();
    if (currentLogin()?.id !== settingsOf) return missing;
    if (!(name in made)) {
        made[name] = missing;
        try { made[name] = read(groups.get(field) ?? []) ?? missing; } catch { }
    }
    return made[name];
}
// A field of messages: where its parts are. The last one counts where there should be one.
const inside = (parts, field, wire) => parts.flatMap(p => fieldsOf(p.text, field, wire, p.start, p.end).map(f => ({ ...f, text: p.text })));
const bytes = p => Uint8Array.from({ length: p.end - p.start }, (_, i) => byteAt(p.text, p.start + i));
const words = p => p && new TextDecoder().decode(bytes(p));
const wrapped = (parts, field, wire) => inside(inside(parts, field, 2).slice(-1), 1, wire).at(-1);   // Int64Value, StringValue, ...
function ids(p) {
    const view = new DataView(bytes(p).buffer), out = [];
    for (let i = 0; i + 8 <= view.byteLength; i += 8) out.push(String(view.getBigUint64(i, true)));
    return out;
}

// ---- SortedGuildStore ------------------------------------------------------------------------------
const readFolders = parts => inside(parts, 1, 2).map(folder => {
    const f = [folder], id = wrapped(f, 2, 0)?.value, color = wrapped(f, 4, 0)?.value;
    return { folderId: id, folderName: words(wrapped(f, 3, 2)), folderColor: color, guildIds: inside(f, 1, 2).flatMap(ids) };
});
// The servers as in the bar on the left: one without a folder is a folder without an id. New ones come first there.
function folders() {
    const left = new Map(Object.entries(GuildStore.getGuilds())), out = [];
    for (const f of setting(FOLDERS, "folders", readFolders, [])) {
        const guildIds = f.guildIds.filter(id => left.delete(id));
        if (guildIds.length) out.push({ ...f, guildIds });
    }
    const joined = g => Date.parse(g.joined_at ?? g.joinedAt) || 0;
    return [...[...left.values()].sort((a, b) => joined(b) - joined(a)).map(g => ({ folderId: undefined, folderName: undefined, folderColor: undefined, guildIds: [g.id] })), ...out];
}
export const SortedGuildStore = {
    ...changes(["READY", "GUILD_CREATE", "GUILD_DELETE", "USER_SETTINGS_PROTO_UPDATE"], e => e.type !== "USER_SETTINGS_PROTO_UPDATE" || e.settings?.type === 1),
    getGuildFolders: folders,
    getCompatibleGuildFolders: folders,
    getGuildFolderById: id => id == null ? undefined : folders().find(f => f.folderId !== undefined && String(f.folderId) === String(id)),
    getFlattenedGuildIds: () => folders().flatMap(f => f.guildIds),
    getFlattenedGuilds: () => folders().flatMap(f => f.guildIds).map(id => GuildStore.getGuild(id)),
    getName: () => "SortedGuildStore",
};

// ---- PrivateChannelSortStore -----------------------------------------------------------------------
const byId = (a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
const lastOf = c => String(ReadStateStore.lastMessageId(c.id) ?? c.last_message_id ?? c.id);
export const PrivateChannelSortStore = {
    ...changes(["READY", "CHANNEL_CREATE", "CHANNEL_DELETE", "MESSAGE_CREATE"], e => e.type !== "MESSAGE_CREATE" || !!ChannelStore.getChannel(e.channelId ?? e.message?.channel_id)?.isPrivate()),
    // Your DMs and groups, the one with the newest message first, as in Discord's list.
    getPrivateChannelIds: () => ChannelStore.getSortedPrivateChannels().map(c => [lastOf(c), c.id]).sort((a, b) => byId(b[0], a[0])).map(([, id]) => id),
    getName: () => "PrivateChannelSortStore",
};

// ---- GuildChannelStore -----------------------------------------------------------------------------
const CATEGORY = 4, VOCAL = new Set([2, 13]);
const inOrder = (a, b) => (a.position ?? 0) - (b.position ?? 0) || byId(a.id, b.id);
// A server's channels that you can see, in the order of Discord's list: those without a category first, then category by
// category, voice channels last in each. comparator: the place in that order.
function channelsOf(guildId) {
    const id = String(guildId), all = Object.values(ChannelStore.getMutableGuildChannelsForGuild(id)).filter(c => !c.isThread());
    const seeAll = PermissionStore.can(PermissionsBits.ADMINISTRATOR, { id }), see = PermissionStore.can(PermissionsBits.VIEW_CHANNEL, { id });
    const visible = all.filter(c => c.type === CATEGORY || seeAll || (c.permission_overwrites?.length ? PermissionStore.can(PermissionsBits.VIEW_CHANNEL, c) : see));
    const categories = visible.filter(c => c.type === CATEGORY).sort(inOrder), known = new Set(categories.map(c => c.id)), under = new Map();
    for (const c of visible) if (c.type !== CATEGORY) {
        const parent = known.has(c.parent_id) ? c.parent_id : "null";
        if (!under.has(parent)) under.set(parent, []);
        under.get(parent).push(c);
    }
    const out = { id, [CATEGORY]: [], SELECTABLE: [], VOCAL: [], count: 0 };
    let place = 0;
    for (const category of [{ id: "null", type: CATEGORY, name: "Uncategorized", position: -1, guild_id: id, guildId: id }, ...categories]) {
        // (a category you can't see is there as long as you see a channel in it)
        const own = (under.get(category.id) ?? []).sort((a, b) => VOCAL.has(a.type) - VOCAL.has(b.type) || inOrder(a, b));
        if (category.id !== "null" && !own.length && !seeAll && !PermissionStore.can(PermissionsBits.VIEW_CHANNEL, category)) continue;
        out[CATEGORY].push({ channel: category, comparator: category.id === "null" ? -1 : place++ });
        for (const channel of own) (VOCAL.has(channel.type) ? out.VOCAL : out.SELECTABLE).push({ channel, comparator: place++ });
    }
    out.count = out[CATEGORY].length + out.SELECTABLE.length + out.VOCAL.length;
    return out;
}
const isMe = id => id !== undefined && id === UserStore.getCurrentUser()?.id;
export const GuildChannelStore = {
    ...changes(["READY", "GUILD_CREATE", "GUILD_DELETE", "CHANNEL_CREATE", "CHANNEL_UPDATE", "CHANNEL_DELETE", "GUILD_ROLE_CREATE", "GUILD_ROLE_UPDATE", "GUILD_ROLE_DELETE", "GUILD_MEMBER_UPDATE"],
        e => e.type !== "GUILD_MEMBER_UPDATE" || isMe(e.user?.id)),
    getChannels: channelsOf,
    getAllGuilds: () => Object.fromEntries(Object.keys(GuildStore.getGuilds()).map(id => [id, channelsOf(id)])),
    getSelectableChannels: id => channelsOf(id).SELECTABLE,
    getSelectableChannelIds: id => channelsOf(id).SELECTABLE.map(c => c.channel.id),
    getVocalChannelIds: id => channelsOf(id).VOCAL.map(c => c.channel.id),
    getDirectoryChannelIds: id => channelsOf(id).SELECTABLE.filter(c => c.channel.type === 14).map(c => c.channel.id),
    // Where you come out when you open the server for the first time.
    getDefaultChannel: id => channelsOf(id).SELECTABLE[0]?.channel ?? null,
    getSFWDefaultChannel: id => channelsOf(id).SELECTABLE.find(c => !c.channel.nsfw)?.channel ?? null,
    getFirstChannel(id, accepts = () => true, voiceToo = false) {
        const { SELECTABLE: texts, VOCAL: voices } = channelsOf(id);
        return [...texts, ...voiceToo ? voices : []].find(c => accepts(c.channel))?.channel ?? null;
    },
    getFirstChannelOfType: (id, type) => Object.values(channelsOf(id)).filter(Array.isArray).flat().find(c => c.channel.type === type && c.channel.id !== "null")?.channel ?? null,
    hasChannels: id => channelsOf(id).count > 1,
    hasCategories: id => channelsOf(id)[CATEGORY].length > 1,
    hasSelectableChannel: (id, channelId) => channelsOf(id).SELECTABLE.some(c => c.channel.id === channelId),
    getName: () => "GuildChannelStore",
};

// ---- LocaleStore and ThemeStore --------------------------------------------------------------------
export const LocaleStore = {
    ...changes(["READY", "USER_SETTINGS_PROTO_UPDATE"], e => e.type !== "USER_SETTINGS_PROTO_UPDATE" || e.settings?.type === 1),
    // The language that you chose, "en-US" until it is known.
    get locale() { return setting(LANGUAGE, "locale", parts => words(wrapped(parts, 1, 2)), "en-US") || "en-US"; },
    getName: () => "LocaleStore",
};
const THEMES = ["", "dark", "light", "darker", "midnight"];
let drawn = { at: -Infinity, theme: "" };
function theme() {
    // What Discord draws with. The list that comes with it is long, so it is asked at most once in two seconds.
    const now = N.now();
    if (now - drawn.at > 2000 || now < drawn.at) {
        let name = "";
        try { name = JSON.parse(N.themeTokens?.() || "{}").current ?? ""; } catch { }
        drawn = { at: now, theme: name };
    }
    return drawn.theme || THEMES[setting(APPEARANCE, "theme", parts => inside(parts, 1, 0).at(-1)?.value, 1)] || "dark";
}
export const ThemeStore = {
    ...changes(["READY", "USER_SETTINGS_PROTO_UPDATE"], e => { drawn.at = -Infinity; return e.type !== "USER_SETTINGS_PROTO_UPDATE" || e.settings?.type === 1; }),
    get theme() { return theme(); },
    getState: () => ({ theme: theme() }),
    getName: () => "ThemeStore",
};

// ---- Flux.Store ------------------------------------------------------------------------------------
// What a plugin's own store is built on: class MyStore extends Flux.Store. Its handlers get Discord's events; after
// each one that doesn't answer false its listeners are told.
class Store {
    constructor(dispatcher = FluxDispatcher, handlers = {}) {
        this._dispatcher = dispatcher;
        this._listeners = new Set();
        for (const [type, fn] of Object.entries(handlers ?? {})) if (typeof fn === "function")
            dispatcher.subscribe(type, e => { if (fn.call(this, e) !== false) this.emitChange(); });
    }
    initialize() { }
    initializeIfNeeded() { if (!this._initialized) { this._initialized = true; this.initialize(); } }
    getName() { return this.constructor.displayName ?? this.constructor.name; }
    addChangeListener(fn) { this._listeners.add(C.claim(fn)); }
    removeChangeListener(fn) { this._listeners.delete(fn); }
    addReactChangeListener(fn) { this.addChangeListener(fn); }
    removeReactChangeListener(fn) { this.removeChangeListener(fn); }
    // Gone after the first time that it answers false.
    addConditionalChangeListener(fn) {
        const listener = C.claim(() => { if (fn() === false) this.removeChangeListener(listener); });
        this.addChangeListener(listener);
    }
    emitChange() { for (const fn of [...this._listeners]) try { C.callOwned(fn); } catch (e) { C.report(`${this.getName()} listener`, e); } }
}
export const Flux = { Store };
