/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/webpack/common/utils.ts and stores.ts, the parts Vencord takes from Discord's web client
// that aren't a store of Cinder's or a component: written anew for @webpack/common, which exports them.
import { ChannelStore, currentLogin, PermissionsBits, PermissionStore, UserStore } from "cinder/stores";
import { assetResolver } from "cinder/activities";
import { RestAPI } from "cinder/rest";
import { debounce } from "@shared/debounce";
import { inventory, noAction, noFunction, notHere, noStore } from "cinder/missing";

const C = globalThis.__cinder;
const N = globalThis.__native;

// ---- Constants --------------------------------------------------------------------------------------
// An emoji as Discord's API takes it in a path. What is escaped already stays as it is.
const emojiPath = key => String(key).replace(/[^\x21-\x7e]+/g, encodeURIComponent);
export const Constants = {
    // Without parameters a text, with them a function, as Discord's. Others are undefined.
    Endpoints: {
        ME: "/users/@me", AUTH_SESSIONS: "/auth/sessions",
        USER: id => `/users/${id}`, USER_PROFILE: id => `/users/${id}/profile`, STICKER: id => `/stickers/${id}`, CHANNEL: id => `/channels/${id}`,
        MESSAGES: channel => `/channels/${channel}/messages`, MESSAGE: (channel, id) => `/channels/${channel}/messages/${id}`,
        REACTIONS: (channel, id, emoji) => `/channels/${channel}/messages/${id}/reactions/${emojiPath(emoji)}`,
        GUILD: id => `/guilds/${id}`, GUILD_CHANNELS: id => `/guilds/${id}/channels`, GUILD_MEMBER: (guild, id) => `/guilds/${guild}/members/${id}`,
        GUILD_EMOJIS: guild => `/guilds/${guild}/emojis`, GUILD_EMOJI: (guild, id) => `/guilds/${guild}/emojis/${id}`,
        GUILD_STICKER_PACKS: guild => `/guilds/${guild}/stickers`, GUILD_STICKER: (guild, id) => `/guilds/${guild}/stickers/${id}`,
    },
    // https://docs.discord.com/developers/resources/user#user-object-user-flags
    UserFlags: {
        STAFF: 1 << 0, PARTNER: 1 << 1, HYPESQUAD: 1 << 2, BUG_HUNTER_LEVEL_1: 1 << 3,
        HYPESQUAD_ONLINE_HOUSE_1: 1 << 6, HYPESQUAD_ONLINE_HOUSE_2: 1 << 7, HYPESQUAD_ONLINE_HOUSE_3: 1 << 8,
        PREMIUM_EARLY_SUPPORTER: 1 << 9, TEAM_PSEUDO_USER: 1 << 10, BUG_HUNTER_LEVEL_2: 1 << 14, VERIFIED_BOT: 1 << 16,
        VERIFIED_DEVELOPER: 1 << 17, CERTIFIED_MODERATOR: 1 << 18, BOT_HTTP_INTERACTIONS: 1 << 19, SPAMMER: 1 << 20, ACTIVE_DEVELOPER: 1 << 22,
    },
    FriendsSections: { ALL: "ALL", ONLINE: "ONLINE", PENDING: "PENDING", ADD_FRIEND: "ADD_FRIEND" },
};

// ---- IconUtils --------------------------------------------------------------------------------------
// The addresses the web client builds: WebP, sizes from Discord's list.
const CDN = "https://cdn.discordapp.com";
const SIZES = [16, 20, 22, 24, 28, 32, 40, 44, 48, 56, 60, 64, 80, 96, 100, 128, 160, 240, 256, 300, 320, 480, 512, 600, 640, 1024, 1280, 1536, 2048, 3072, 4096];
const isAnimatedIconHash = hash => !!hash?.startsWith?.("a_");
const query = (size, animated) => `?size=${SIZES.find(s => size <= s) ?? 4096}${animated ? "&animated=true" : ""}`;
const image = (path, hash, size, canAnimate) => hash ? `${CDN}/${path}/${hash}.webp${query(size, canAnimate && isAnimatedIconHash(hash))}` : undefined;
export const IconUtils = {
    isAnimatedIconHash,
    hasAnimatedGuildIcon: guild => isAnimatedIconHash(guild?.icon),
    getDefaultAvatarURL: (id, discriminator) => `${CDN}/embed/avatars/${+discriminator > 0 ? discriminator % 5 : Number((BigInt(id) >> 22n) % 6n)}.png`,
    getUserAvatarURL: (user, canAnimate = false, size = 128) => image(`avatars/${user.id}`, user.avatar, size, canAnimate) ?? IconUtils.getDefaultAvatarURL(user.id, user.discriminator),
    getUserBannerURL: ({ id, banner, canAnimate = false, size = 480 }) => image(`banners/${id}`, banner, size, canAnimate),
    getGuildMemberAvatarURLSimple: ({ guildId, userId, avatar, canAnimate = false, size = 128 }) => image(`guilds/${guildId}/users/${userId}/avatars`, avatar, size, canAnimate),
    getGuildMemberAvatarURL: (member, canAnimate = false) => image(`guilds/${member.guildId}/users/${member.userId}/avatars`, member.avatar, 128, canAnimate) ?? null,
    getGuildMemberBannerURL: ({ guildId, id, banner, canAnimate = false, size = 480 }) => image(`guilds/${guildId}/users/${id}/banners`, banner, size, canAnimate),
    getGuildIconURL: ({ id, icon, size = 128, canAnimate = false }) => image(`icons/${id}`, icon, size, canAnimate),
    getGuildBannerURL: ({ id, banner }, canAnimate = false) => image(`banners/${id}`, banner, 480, canAnimate) ?? null,
    // A group without a picture has one of the web client's own files there, which Phoenix doesn't have.
    getChannelIconURL: ({ id, icon, applicationId, size = 128 }) => image(applicationId ? `app-icons/${applicationId}` : `channel-icons/${id}`, icon, size, false),
    getEmojiURL: ({ id, animated, size = 48, forcePNG }) => forcePNG ? `${CDN}/emojis/${id}.png${query(size)}` : `${CDN}/emojis/${id}.webp${query(size, animated)}`,
    getAvatarDecorationURL({ avatarDecoration: d, size = 70, canAnimate = false }) {
        const expires = d?.expiresAt ?? d?.expires_at, sku = d?.skuId ?? d?.sku_id;
        if (!d || expires != null && expires * 1000 < Date.now()) return undefined;
        if (sku != null) return `${CDN}/media/v1/collectibles-shop/${sku}/${canAnimate ? "animated" : "static"}`;
        return d.asset == null ? undefined : `${CDN}/avatar-decoration-presets/${d.asset}.png${query(size)}&passthrough=${!!canAnimate}`;
    },
};

// ---- DateUtils --------------------------------------------------------------------------------------
// moment's formats that plugins ask for, in English (as every date is in Cinder's engine).
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const LONG = { LTS: "h:mm:ss A", LT: "h:mm A", LLLL: "dddd, MMMM D, YYYY h:mm A", LLL: "MMMM D, YYYY h:mm A", LL: "MMMM D, YYYY", L: "MM/DD/YYYY" };
const two = n => String(n).padStart(2, "0");
const dateOf = d => d instanceof Date ? d : new Date(d);   // (a moment too: its value is a number)
const dayOf = d => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;   // (a day here can have 23 hours)
const TOKENS = {
    YYYY: d => d.getFullYear(), YY: d => two(d.getFullYear() % 100), MMMM: d => MONTHS[d.getMonth()], MMM: d => MONTHS[d.getMonth()].slice(0, 3), MM: d => two(d.getMonth() + 1), M: d => d.getMonth() + 1,
    DD: d => two(d.getDate()), D: d => d.getDate(), dddd: d => DAYS[d.getDay()], ddd: d => DAYS[d.getDay()].slice(0, 3),
    HH: d => two(d.getHours()), H: d => d.getHours(), hh: d => two(d.getHours() % 12 || 12), h: d => d.getHours() % 12 || 12, mm: d => two(d.getMinutes()), m: d => d.getMinutes(),
    ss: d => two(d.getSeconds()), s: d => d.getSeconds(), A: d => d.getHours() < 12 ? "AM" : "PM", a: d => d.getHours() < 12 ? "am" : "pm",
};
export const DateUtils = {
    dateFormat(date, format = "LLLL") {
        const d = dateOf(date);
        return format.replace(/\[[^\]]*\]|LTS|LT|L{1,4}/g, m => LONG[m] ?? m)
            .replace(/\[([^\]]*)\]|YYYY|YY|M{1,4}|DD?|d{3,4}|HH?|hh?|mm?|ss?|A|a/g, (m, text) => text ?? TOKENS[m](d));
    },
    calendarFormat(date) {
        const d = dateOf(date), ago = dayOf(new Date()) - dayOf(d), time = DateUtils.dateFormat(d, "LT");
        if (ago === 0) return `Today at ${time}`;
        if (ago === 1) return `Yesterday at ${time}`;
        if (ago === -1) return `Tomorrow at ${time}`;
        return Math.abs(ago) < 7 ? `${ago > 0 ? "Last " : ""}${DAYS[d.getDay()]} at ${time}` : DateUtils.dateFormat(d, "L");
    },
    isSameDay: (a, b) => dayOf(dateOf(a)) === dayOf(dateOf(b)),
    diffAsUnits(from, to) {
        const ms = Math.max(0, dateOf(to) - dateOf(from)), s = Math.floor(ms / 1000);
        return { days: Math.floor(s / 86400), hours: Math.floor(s / 3600) % 24, minutes: Math.floor(s / 60) % 60, seconds: s % 60 };
    },
};

// ---- ApplicationAssetUtils ----------------------------------------------------------------------------
const links = new Map();
let assets;
export const ApplicationAssetUtils = {
    // The keys' ids, links as "mp:...", as an activity's assets take them; undefined for one Discord doesn't know.
    async fetchAssetIds(applicationId, keys) {
        assets ??= assetResolver({ get: key => links.get(key), set: (key, path) => { if (links.size >= 500) links.clear(); links.set(key, path); } });
        return Promise.all(keys.map(key => key ? assets.resolve(applicationId, key).then(id => id ?? undefined, () => undefined) : undefined));
    },
    getAssetImage: (applicationId, id) => !id ? undefined : id.startsWith("mp:") ? `https://media.discordapp.net/${id.slice(3)}` : `${CDN}/app-assets/${applicationId}/${id}.png`,
    getAssets: noFunction("ApplicationAssetUtils.getAssets"), getAssetFromImageURL: noFunction("ApplicationAssetUtils.getAssetFromImageURL", null),
};

// ---- profiles -------------------------------------------------------------------------------------------
// Profiles are what Phoenix itself loads to show one. They are kept from the first question on, so ask in start().
const profiles = new Map();   // user id -> Discord's answer, the newest 200
let watching = false;
function profileOf(id) {
    if (!watching) {
        watching = true;
        const keep = C.unowned((body, { status }) => {
            const user = body?.user?.id;
            if (status !== 200 || !user) return;
            profiles.delete(user);
            profiles.set(user, body);
            if (profiles.size > 200) profiles.delete(profiles.keys().next().value);
        });
        const key = "res:GET /users/:id/profile", set = C.httpInterceptors.get(key) ?? new Set();
        C.httpInterceptors.set(key, set.add(keep));
        N.gatewayWant(key);
    }
    return profiles.get(id);
}
const camel = o => o && Object.fromEntries(Object.entries(o).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()), v]));
export const UserProfileStore = {
    addChangeListener() { }, removeChangeListener() { }, getName: () => "UserProfileStore",
    getUserProfile(id) {
        const p = profileOf(id);
        return p && {
            userId: id, banner: p.user.banner ?? null, accentColor: p.user.accent_color ?? null, bio: p.user.bio ?? "", ...camel(p.user_profile),
            badges: p.badges ?? [], connectedAccounts: p.connected_accounts ?? [], premiumType: p.premium_type ?? null,
            premiumSince: p.premium_since ? new Date(p.premium_since) : null, premiumGuildSince: p.premium_guild_since ? new Date(p.premium_guild_since) : null,
            legacyUsername: p.legacy_username ?? null,
        };
    },
    getGuildMemberProfile(id, guildId) {
        const p = profileOf(id);
        return p?.guild_member_profile?.guild_id === guildId && guildId ? { userId: id, ...camel(p.guild_member_profile), banner: p.guild_member?.banner ?? null } : null;
    },
    isFetchingProfile: () => false,
};
export const DisplayProfileUtils = {
    getDisplayProfile(id, guildId) {
        const user = UserProfileStore.getUserProfile(id), member = UserProfileStore.getGuildMemberProfile(id, guildId);
        const of = key => member?.[key] || user[key];
        return user ? {
            ...user, guildId, banner: of("banner"), bio: of("bio"), pronouns: of("pronouns"), themeColors: of("themeColors"), accentColor: of("accentColor"),
            _userProfile: user, _guildMemberProfile: member,
        } : null;
    },
};
DisplayProfileUtils.useDisplayProfile = DisplayProfileUtils.getDisplayProfile;

// ---- channels ----------------------------------------------------------------------------------------------
const VOICE = new Set([2, 13]), CATEGORY = 4;
const byPosition = (a, b) => (a.channel.position ?? 0) - (b.channel.position ?? 0);
export const GuildChannelStore = {
    addChangeListener() { }, removeChangeListener() { }, getName: () => "GuildChannelStore",
    // The channels you can see: { SELECTABLE: [{ channel, comparator }], VOCAL, 4 (categories), id, count }.
    getChannels(guildId) {
        const all = Object.values(ChannelStore.getMutableGuildChannelsForGuild(guildId)).filter(c => !(c.type >= 10 && c.type <= 12) && PermissionStore.can(PermissionsBits.VIEW_CHANNEL, c));
        const of = test => all.filter(test).map(channel => ({ channel, comparator: channel.position ?? 0 })).sort(byPosition);
        return { id: guildId, SELECTABLE: of(c => !VOICE.has(c.type) && c.type !== CATEGORY), VOCAL: of(c => VOICE.has(c.type)), [CATEGORY]: of(c => c.type === CATEGORY), count: all.length };
    },
    getDefaultChannel: guildId => GuildChannelStore.getChannels(guildId).SELECTABLE[0]?.channel ?? null,
    getSelectableChannelIds: guildId => GuildChannelStore.getChannels(guildId).SELECTABLE.map(c => c.channel.id),
    getVocalChannelIds: guildId => GuildChannelStore.getChannels(guildId).VOCAL.map(c => c.channel.id),
    getAllGuilds: noFunction("GuildChannelStore.getAllGuilds"),
};
export const ChannelActionCreators = {
    // Opens the direct message with somebody. As in Discord, it is made when there is none.
    async openPrivateChannel(to) {
        const ids = [].concat(to?.recipientIds ?? to).map(String), login = currentLogin();
        let id = ids.length === 1 ? ChannelStore.getDMFromUserId(ids[0]) : undefined;
        id ??= (await RestAPI.post({ url: "/users/@me/channels", body: { recipients: ids } })).body?.id;
        if (id && login === currentLogin()) N.navigate(`/channels/@me/${id}`);
        return id;
    },
    preload: noAction("ChannelActionCreators.preload"),
};
export const ChannelRouter = {
    transitionToChannel(id) { N.navigate(`/channels/${C.channelGuild?.(id) ?? "@me"}/${id}`); },
    transitionToThread(channel) { ChannelRouter.transitionToChannel(channel.id); },
};
export const UploadHandler = { promptToUpload: noAction("UploadHandler.promptToUpload", "send with sendFiles of @api/Upload") };

// ---- what a component or a key press would tell the web client ----------------------------------------------
export const ComponentDispatch = {
    dispatch(what, data) {
        // Vencord inserts at the cursor; the text is added at the end of the open message box.
        if (what === "INSERT_TEXT" && typeof (data?.rawText ?? data?.plainText) === "string") { if (N.appendDraftText?.(data.rawText ?? data.plainText)) return; }
        notHere(`ComponentDispatch ${what}`);
    },
    dispatchToLastSubscribed(what, data) { ComponentDispatch.dispatch(what, data); },
};
export const SettingsRouter = { openUserSettings: noFunction("SettingsRouter.openUserSettings") };
export const loadUserSettingsModal = () => Promise.resolve();   // nothing has to be loaded
export const ExpressionPickerStore = Object.fromEntries(["openExpressionPicker", "closeExpressionPicker", "toggleMultiExpressionPicker", "toggleExpressionPicker", "setExpressionPickerView", "setSearchQuery", "useExpressionPickerStore"]
    .map(k => [k, noFunction(`ExpressionPickerStore.${k}`)]));
const protoSettings = name => ({ getCurrentValue: noFunction(`${name}.getCurrentValue`), updateAsync: noAction(`${name}.updateAsync`) });
export const UserSettingsActionCreators = {
    FrecencyUserSettingsActionCreators: protoSettings("FrecencyUserSettingsActionCreators"),
    PreloadedUserSettingsActionCreators: protoSettings("PreloadedUserSettingsActionCreators"),
};

// Phoenix keeps Discord's texts to itself: a text is its name.
export const i18n = {
    t: new Proxy({}, { get: (_, key) => typeof key === "string" ? key : undefined }),
    intl: { currentLocale: "en-US", ...Object.fromEntries(["string", "format", "formatToPlainString", "formatToMarkdownString", "formatToParts"].map(k => [k, key => { notHere("i18n", "a text is shown by its name"); return String(key); }])) },
};

// ---- stores -------------------------------------------------------------------------------------------------
export const LocaleStore = { addChangeListener() { }, removeChangeListener() { }, getName: () => "LocaleStore", get locale() { return UserStore.getCurrentUser()?.locale ?? "en-US"; } };
// (as getTheme of @utils/discord)
export const ThemeStore = { addChangeListener() { }, removeChangeListener() { }, getName: () => "ThemeStore", theme: "dark", systemTheme: "dark", gradientPreset: undefined };
export const ActiveJoinedThreadsStore = noStore("ActiveJoinedThreadsStore"), ChannelRTCStore = noStore("ChannelRTCStore"), GIFPickerViewStore = noStore("GIFPickerViewStore");
export const MessageRequestStore = noStore("MessageRequestStore"), RunningGameStore = noStore("RunningGameStore"), StreamerModeStore = noStore("StreamerModeStore"), UserSettingsProtoStore = noStore("UserSettingsProtoStore");
export const GuildReadStateStore = noStore("GuildReadStateStore"), MediaEngineStore = noStore("MediaEngineStore"), NotificationSettingsStore = noStore("NotificationSettingsStore");

// Discord's Flux, for a plugin's own store.
class Store {
    #listeners = new Set();
    constructor(dispatcher, handlers = {}) {
        this._dispatcher = dispatcher;
        for (const [type, fn] of Object.entries(handlers)) dispatcher.subscribe(type, e => { if (fn(e) !== false) this.emitChange(); });
    }
    getName() { return this.constructor.displayName ?? this.constructor.name; }
    initialize() { }
    emitChange() { for (const fn of [...this.#listeners]) try { C.callOwned(fn); } catch (e) { C.report("store listener", e); } }
    addChangeListener(fn) { this.#listeners.add(C.claim(fn)); }
    removeChangeListener(fn) { this.#listeners.delete(fn); }
    addReactChangeListener(fn) { this.addChangeListener(fn); }
    removeReactChangeListener(fn) { this.removeChangeListener(fn); }
    syncWith(stores, fn) { for (const s of stores) s.addChangeListener(() => { if (fn() !== false) this.emitChange(); }); }
}
export const Flux = { Store, connectStores: (stores, map) => Component => props => C.h(Component, { ...props, ...map(props) }) };

// zustand's create and persist (the web client bundles the library; https://github.com/pmndrs/zustand, MIT):
// a store as a hook, useStore(selector), with getState, setState and subscribe.
export function zustandCreate(init) {
    if (!init) return zustandCreate;   // create<Type>()(init)
    let state;
    const listeners = new Set();
    const api = {
        getState: () => state,
        setState(part, replace) {
            const next = typeof part === "function" ? part(state) : part;
            if (Object.is(next, state)) return;
            const old = state;
            state = replace || typeof next !== "object" || next === null ? next : { ...state, ...next };
            for (const fn of [...listeners]) try { C.callOwned(fn, undefined, state, old); } catch (e) { C.report("store listener", e); }
        },
        subscribe(fn) { listeners.add(C.claim(fn)); return () => listeners.delete(fn); },
        getInitialState: () => first,
    };
    const useStore = (selector = s => s) => {
        const [, redraw] = C.useReducer(x => x + 1, 0);
        C.useEffect(() => api.subscribe(redraw), []);
        return selector(state);
    };
    const first = state = init(api.setState, api.getState, api);
    return Object.assign(useStore, api);
}
// options: { name, storage: { getItem, setItem }, partialize, version, migrate, merge }.
export const zustandPersist = (init, { name, storage, partialize = s => s, version = 0, migrate, merge = (saved, now) => ({ ...now, ...saved }), onRehydrateStorage }) => (set, get, api) => {
    const save = () => storage?.setItem(name, { state: partialize({ ...get() }), version });
    const setAndSave = (...args) => { set(...args); void save(); };
    api.setState = setAndSave;
    const start = init(setAndSave, get, api);
    const loaded = onRehydrateStorage?.(start);
    Promise.resolve(storage?.getItem(name)).then(async saved => {
        const theirs = !saved ? undefined : saved.version !== version && migrate ? await migrate(saved.state, saved.version) : saved.state;
        if (theirs) set(merge(theirs, get() ?? start), true);
        loaded?.(get());
    }).catch(e => { C.report("a saved store", e); loaded?.(undefined, e); });
    return start;
};

// The few parts of lodash (https://lodash.com, MIT) that plugins use.
export const lodash = new Proxy({
    clamp: (n, a, b) => b === undefined ? Math.min(n, a) : Math.min(Math.max(n, a), b), debounce,
}, { get: (t, k) => k in t || typeof k === "symbol" || k === "then" ? t[k] : noFunction(`lodash.${k}`) });
inventory.add(lodash);

// ---- libraries that Discord's web client has ----------------------------------------------------------------
// ts-pattern's match(value).with(pattern, ..., handler).otherwise(handler) (https://github.com/gvergnaud/ts-pattern,
// MIT), for values, objects of them and P.when().
const fits = (v, p) => typeof p?.[TEST] === "function" ? !!p[TEST](v) : p && typeof p === "object" ? !!v && typeof v === "object" && Object.entries(p).every(([k, q]) => fits(v[k], q)) : Object.is(v, p);
const TEST = Symbol("test");
export const P = { when: test => ({ [TEST]: test }), any: { [TEST]: () => true }, _: { [TEST]: () => true }, union: (...all) => ({ [TEST]: v => all.some(p => fits(v, p)) }), not: p => ({ [TEST]: v => !fits(v, p) }) };
export function match(value) {
    let done = false, result;
    const take = (hit, handler) => { if (!done && hit) { done = true; result = handler(value); } return m; };
    const m = {
        returnType: () => m,
        with: (...args) => { const handler = args.pop(); return take(args.some(p => fits(value, p)), handler); },
        when: (test, handler) => take(!done && test(value), handler),
        otherwise: handler => done ? result : handler(value),
        exhaustive: () => { if (!done) throw new Error("match: no pattern fits"); return result; },
    };
    m.run = m.exhaustive;
    return m;
}
