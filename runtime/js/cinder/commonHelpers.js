// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// Small helpers of Discord's web client that plugins take from @webpack/common, written anew: its API's addresses, ways to
// a channel, dates as text, signals to the message box, and the few lodash functions that plugins call.
import { NavigationRouter } from "@webpack/common";
import { RestAPI } from "cinder/rest";
import { ChannelStore, shownChannelId } from "cinder/stores";

const C = globalThis.__cinder;
const N = globalThis.__native;

// ---- Constants -------------------------------------------------------------------------------------
// The addresses that plugins use, under Discord's names. Each goes into RestAPI as `url`.
const channel = id => `/channels/${id}`, guild = id => `/guilds/${id}`, message = (c, m) => `/channels/${c}/messages/${m}`;
const emojiPart = e => /%[0-9a-f]{2}/i.test(e) ? e : encodeURIComponent(e);   // ("name:id", or an emoji as it is)
const Endpoints = {
    ME: "/users/@me", USER: id => `/users/${id}`, USER_CHANNELS: "/users/@me/channels", AUTH_SESSIONS: "/auth/sessions",
    CHANNEL: channel, MESSAGES: id => `${channel(id)}/messages`, MESSAGE: message, TYPING: id => `${channel(id)}/typing`,
    REACTIONS: (c, m, emoji) => `${message(c, m)}/reactions/${emojiPart(emoji)}`,
    REACTION: (c, m, emoji, user) => `${message(c, m)}/reactions/${emojiPart(emoji)}/${user}`,
    MESSAGE_CREATE_ATTACHMENT_UPLOAD: id => `${channel(id)}/attachments`, SEND_SOUNDBOARD_SOUND: id => `${channel(id)}/send-soundboard-sound`,
    ATTACHMENTS_REFRESH_URLS: "/attachments/refresh-urls", UNFURL_EMBED_URLS: "/unfurler/embed-urls",
    GUILD: guild, GUILD_CHANNELS: id => `${guild(id)}/channels`, GUILD_MEMBER: (g, user) => `${guild(g)}/members/${user}`,
    GUILD_ROLES: id => `${guild(id)}/roles`, GUILD_ROLE: (g, role) => `${guild(g)}/roles/${role}`, GUILD_ROLE_MEMBER_IDS: (g, role) => `${guild(g)}/roles/${role}/member-ids`,
    GUILD_EMOJIS: id => `${guild(id)}/emojis`, GUILD_EMOJI: (g, emoji) => `${guild(g)}/emojis/${emoji}`,
    STICKER: id => `/stickers/${id}`, GUILD_STICKER_PACKS: id => `${guild(id)}/stickers`, GUILD_STICKER: (g, sticker) => `${guild(g)}/stickers/${sticker}`,
    SEARCH_GUILD: id => `${guild(id)}/messages/search`, SEARCH_CHANNEL: id => `${channel(id)}/messages/search`, SEARCH_TABS_DMS: "/users/@me/messages/search/tabs",
};
// (as UserFlags of @vencord/discord-types/enums, which is too long a module to load with every start)
const FLAGS = `STAFF PARTNER HYPESQUAD BUG_HUNTER_LEVEL_1 MFA_SMS PREMIUM_PROMO_DISMISSED HYPESQUAD_ONLINE_HOUSE_1 HYPESQUAD_ONLINE_HOUSE_2
HYPESQUAD_ONLINE_HOUSE_3 PREMIUM_EARLY_SUPPORTER TEAM_PSEUDO_USER IS_HUBSPOT_CONTACT SYSTEM HAS_UNREAD_URGENT_MESSAGES BUG_HUNTER_LEVEL_2
UNDERAGE_DELETED VERIFIED_BOT VERIFIED_DEVELOPER CERTIFIED_MODERATOR BOT_HTTP_INTERACTIONS SPAMMER DISABLE_PREMIUM ACTIVE_DEVELOPER PROVISIONAL_ACCOUNT`.split(/\s/);
export const Constants = {
    Endpoints, UserFlags: Object.fromEntries(FLAGS.map((name, bit) => [name, 2 ** bit])),
    FriendsSections: Object.fromEntries("ALL ONLINE PENDING SUGGESTIONS BLOCKED ADD_FRIEND".split(" ").map(n => [n, n])),
};

// ---- ways to a channel -----------------------------------------------------------------------------
function go(channelId, messageId) {
    if (!channelId) return;
    C.noteNavigate?.();
    NavigationRouter.transitionToGuild(C.channelGuild?.(String(channelId)), channelId, messageId);
}
export const ChannelRouter = {
    transitionToChannel: channelId => go(channelId),
    transitionToThread: (thread, messageId) => go(thread?.id ?? thread, typeof messageId === "string" ? messageId : undefined),
};
export const ChannelActionCreators = {
    // The id of your DM with somebody. Discord makes one if there is none yet, which only you see.
    async getOrEnsurePrivateChannel(userId) {
        const id = String(Array.isArray(userId) ? userId[0] : userId);
        return ChannelStore.getDMFromUserId(id) ?? (await RestAPI.post({ url: Endpoints.USER_CHANNELS, body: { recipients: [id] } })).body.id;
    },
    // The same, and goes there. Takes an id, a list with one, or Discord's { recipientIds, navigateToChannel }.
    async openPrivateChannel(who) {
        const options = who && typeof who === "object" && !Array.isArray(who) ? who : { recipientIds: who }, people = [].concat(options.recipientIds ?? []);
        if (people.length !== 1) throw new Error("openPrivateChannel: one person, groups can't be made here");
        const id = await ChannelActionCreators.getOrEnsurePrivateChannel(people[0]);
        if (options.navigateToChannel !== false) go(id);
        return id;
    },
};

// ---- ApplicationAssetUtils -------------------------------------------------------------------------
// The pictures of a plugin's activity (cinder/localActivity, which is only loaded when one is wanted).
export const ApplicationAssetUtils = {
    fetchAssetIds: async (applicationId, keys) => (await import("cinder/localActivity")).fetchAssetIds(applicationId, keys),
    // Where the picture is that fetchAssetIds() gave.
    getAssetImage(applicationId, asset, size = 128) {
        if (!asset) return undefined;
        const [kind, rest] = String(asset).split(/:(.*)/s);
        if (rest === undefined) return `https://cdn.discordapp.com/app-assets/${applicationId}/${asset}.png?size=${[size].flat()[0]}`;
        return kind === "mp" ? `https://media.discordapp.net/${rest}` : kind === "spotify" ? `https://i.scdn.co/image/${rest}` : undefined;
    },
};

// ---- ComponentDispatch: signals between the parts of Discord's page --------------------------------
// The message box is the only part that is there to hear one: INSERT_TEXT puts a text at its end, CLEAR_TEXT empties it.
// Listeners that plugins add hear every signal.
const signals = new Map();   // name -> functions
C.removed?.add(name => { for (const set of signals.values()) for (const fn of [...set]) if (C.isOf(fn, name)) set.delete(fn); });
function signal(name, data) {
    const box = shownChannelId() ?? "";
    if (name === "INSERT_TEXT") { const text = data?.plainText ?? data?.rawText; if (text) N.appendDraftText?.(String(text), box); }
    if (name === "CLEAR_TEXT") { const text = N.draftText?.(); if (text) N.replaceDraftText?.(text, "", box); }
    for (const fn of [...signals.get(name) ?? []]) try { C.callOwned(fn, undefined, data); } catch (e) { C.report(`ComponentDispatch ${name}`, e); }
}
export const ComponentDispatch = {
    dispatch: signal, safeDispatch: signal, dispatchToLastSubscribed: signal,
    subscribe(name, fn) { if (!signals.has(name)) signals.set(name, new Set()); signals.get(name).add(C.claim(fn)); },
    unsubscribe(name, fn) { signals.get(name)?.delete(fn); },
    hasSubscribers: name => !!signals.get(name)?.size,
};

// ---- DateUtils: dates as Discord writes them, in English -------------------------------------------
const MONTHS = "January February March April May June July August September October November December".split(" ");
const DAYS = "Sunday Monday Tuesday Wednesday Thursday Friday Saturday".split(" ");
const two = n => String(n).padStart(2, "0"), dateOf = d => new Date(d?.valueOf?.() ?? d);
const LONG = { LT: "h:mm A", LTS: "h:mm:ss A", L: "MM/DD/YYYY", LL: "MMMM D, YYYY", LLL: "MMMM D, YYYY h:mm A", LLLL: "dddd, MMMM D, YYYY h:mm A" };
const nth = n => n + (n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th");
const PARTS = {
    YYYY: d => d.getFullYear(), YY: d => two(d.getFullYear() % 100), MMMM: d => MONTHS[d.getMonth()], MMM: d => MONTHS[d.getMonth()].slice(0, 3),
    MM: d => two(d.getMonth() + 1), M: d => d.getMonth() + 1, DD: d => two(d.getDate()), Do: d => nth(d.getDate()), D: d => d.getDate(),
    dddd: d => DAYS[d.getDay()], ddd: d => DAYS[d.getDay()].slice(0, 3), HH: d => two(d.getHours()), H: d => d.getHours(),
    hh: d => two(d.getHours() % 12 || 12), h: d => d.getHours() % 12 || 12, mm: d => two(d.getMinutes()), m: d => d.getMinutes(),
    ss: d => two(d.getSeconds()), s: d => d.getSeconds(), SSS: d => String(d.getMilliseconds()).padStart(3, "0"), A: d => d.getHours() < 12 ? "AM" : "PM", a: d => d.getHours() < 12 ? "am" : "pm",
};
// format: moment's letters ("LT", "LLLL", "YYYY-MM-DD HH:mm"); what stands in [ ] is taken as it is.
function dateFormat(date, format) {
    const d = dateOf(date);
    if (isNaN(d)) return "Invalid date";
    return String(format).replace(/\[[^\]]*]|LLLL|LLL|LL|LTS|LT|L/g, x => LONG[x] ?? x)
        .replace(/\[([^\]]*)]|YYYY|YY|MMMM|MMM|MM|M|DD|Do|D|dddd|ddd|HH|H|hh|h|mm|m|SSS|ss|s|A|a/g, (x, plain) => plain ?? PARTS[x](d));
}
const dayOf = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(), DAY = 86_400_000;
export const DateUtils = {
    isSameDay: (a, b) => dayOf(dateOf(a)) === dayOf(dateOf(b)),
    dateFormat,
    // "Today at 3:05 PM", "Yesterday at 3:05 PM", else "12/24/2026 3:05 PM"
    calendarFormat(date) {
        const d = dateOf(date), days = Math.round((dayOf(new Date()) - dayOf(d)) / DAY);   // (a day can have 23 or 25 hours)
        return dateFormat(d, days === 0 ? "[Today at] LT" : days === 1 ? "[Yesterday at] LT" : days === -1 ? "[Tomorrow at] LT" : "L LT");
    },
    diffAsUnits(start, end) {
        const ms = Math.max(0, dateOf(end) - dateOf(start));
        return { days: Math.floor(ms / DAY), hours: Math.floor(ms / 3_600_000) % 24, minutes: Math.floor(ms / 60_000) % 60, seconds: Math.floor(ms / 1000) % 60 };
    },
};

// ---- lodash ----------------------------------------------------------------------------------------
// What stands at a path: "a", "a.b[0]" or ["a", "b"].
function at(x, path) {
    if (!Array.isArray(path)) {
        if (x != null && path in Object(x)) return x[path];
        path = String(path).match(/[^.[\]]+/g) ?? [];
    }
    return path.reduce((v, k) => v?.[k], x);
}
// Whether everything that `want` has is in x too. It can have more, and lists in any order, as in lodash's matches().
function matches(x, want, inner = true) {
    if (Array.isArray(want)) return Array.isArray(x) && want.every(w => x.some(v => matches(v, w)));
    if (kindOf(want) !== "Object") return isEqual(x, want);
    return x != null && (!inner || kindOf(x) === "Object") && Object.entries(want).every(([k, v]) => k in Object(x) && matches(x[k], v));
}
// What plugins pass for a function: the function, a path, { key: value } or ["key", value].
const pick = by => typeof by === "function" ? by : by == null ? x => x
    : Array.isArray(by) ? x => at(x, by[0]) === undefined && by[1] === undefined ? x != null && by[0] in Object(x) : matches(at(x, by[0]), by[1])
        : typeof by === "object" ? x => matches(x, by, false) : x => at(x, by);
// From small to large; what has no place there comes last, in lodash's order: symbols, null, undefined, NaN.
const last = v => v === undefined ? 3 : v === null ? 2 : typeof v === "symbol" ? 1 : v !== v ? 4 : 0;
const order = (a, b) => last(a) - last(b) || (last(a) ? 0 : a < b ? -1 : a > b ? 1 : 0);
const kindOf = v => Object.prototype.toString.call(v).slice(8, -1);
const same = (a, b) => a === b || a !== a && b !== b;
const bytesOf = v => v instanceof ArrayBuffer ? new Uint8Array(v) : v instanceof DataView ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : v;
function isEqual(a, b, seen = new Map()) {
    if (same(a, b)) return true;
    if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
    const kind = kindOf(a);
    if (kind !== kindOf(b) || "constructor" in a && "constructor" in b && a.constructor !== b.constructor) return false;
    if (a instanceof Error && b instanceof Error) return a.name === b.name && a.message === b.message;
    if (a instanceof RegExp) return String(a) === String(b);
    if (/^(Date|Number|String|Boolean|BigInt|Symbol)$/.test(kind)) return same(a.valueOf(), b.valueOf());
    if (/^(Promise|WeakMap|WeakSet|WeakRef)$/.test(kind)) return false;   // (nobody can look into them)
    if (a instanceof ArrayBuffer || ArrayBuffer.isView(a)) { const x = bytesOf(a), y = bytesOf(b); return x.length === y.length && x.every((v, i) => same(v, y[i])); }
    if (seen.get(a) === b) return true;   // a circle
    seen.set(a, b);
    if (a instanceof Map) return a.size === b.size && [...a].every(([k, v]) => b.has(k) && isEqual(v, b.get(k), seen));
    if (a instanceof Set) return a.size === b.size && [...a].every(v => b.has(v) || [...b].some(w => isEqual(v, w, new Map(seen))));
    const keys = Object.keys(a);
    return a.length === b.length && keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && isEqual(a[k], b[k], seen));
}
// The global timers, not cinder/timers': they are the calling plugin's and end with it.
function debounce(fn, wait = 0, { leading = false, trailing = true, maxWait } = {}) {
    wait = Number(wait) || 0;
    const longest = maxWait === undefined ? Infinity : Math.max(Number(maxWait) || 0, wait);
    let timer, args, self, result, called, ran = 0;   // (when it was called and when fn ran, the last time each)
    const run = now => { const a = args, s = self; args = self = undefined; ran = now; return result = fn.apply(s, a); };
    const left = now => called === undefined || now < called ? 0 : Math.min(called + wait, ran + longest) - now;
    const end = now => { timer = undefined; if (trailing && args) return run(now); args = self = undefined; return result; };
    const due = () => { const now = Date.now(), ms = left(now); if (ms > 0) timer = globalThis.setTimeout(due, ms); else end(now); };
    function debounced(...a) {
        const now = Date.now(), over = left(now) <= 0;
        args = a; self = this; called = now;
        if (timer === undefined) {
            timer = globalThis.setTimeout(due, wait);
            if (over) { ran = now; if (leading) run(now); }
        } else if (over && longest < Infinity) {   // the longest time is over before the timer came
            globalThis.clearTimeout(timer);
            timer = globalThis.setTimeout(due, wait);
            run(now);
        }
        return result;
    }
    debounced.cancel = () => { globalThis.clearTimeout(timer); ran = 0; timer = args = self = called = undefined; };
    debounced.flush = () => { if (timer === undefined) return result; globalThis.clearTimeout(timer); return end(Date.now()); };
    return debounced;
}
export const lodash = {
    clamp: (n, low, high) => high === undefined ? Math.min(n, low) : Math.min(Math.max(n, low), high),
    chunk: (list, size = 1) => size < 1 ? [] : Array.from({ length: Math.ceil((list?.length ?? 0) / Math.floor(size)) }, (_, i) => list.slice(i * Math.floor(size), (i + 1) * Math.floor(size))),
    debounce,
    throttle: (fn, wait = 0, { leading = true, trailing = true } = {}) => debounce(fn, wait, { leading, trailing, maxWait: wait }),
    findLastIndex: (list, by) => (list ?? []).findLastIndex(x => pick(by)(x)),
    isEqual: (a, b) => isEqual(a, b),
    mapValues: (o, by) => Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [k, pick(by)(v, k, o)])),
    partition: (list, by) => { const yes = [], no = []; for (const x of Array.isArray(list) ? list : Object.values(list ?? {})) (pick(by)(x) ? yes : no).push(x); return [yes, no]; },
    sortBy: (list, ...by) => {
        const keys = by.flat().map(k => Array.isArray(k) ? x => at(x, k) : pick(k));
        if (!keys.length) keys.push(pick());
        return (Array.isArray(list) ? [...list] : Object.values(list ?? {})).map(x => [x, keys.map(k => k(x))]).sort((a, b) => { for (const i of keys.keys()) { const o = order(a[1][i], b[1][i]); if (o) return o; } return 0; }).map(([x]) => x);
    },
    xor: (...lists) => { const sets = lists.map(l => new Set(l ?? [])); return [...new Set(sets.flatMap(s => [...s]))].filter(x => sets.filter(s => s.has(x)).length === 1); },
};
