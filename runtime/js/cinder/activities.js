// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// What plugins need that add an activity of their own to the presence Discord sends (CustomRPC,
// MusicRichPresence): Discord's asset lookup and its "Share your detected activities" setting.
import { isPluginEnabled, plugins } from "@api/PluginManager";
import { onAccountsChange, twoAccounts } from "cinder/accounts";
import { RestAPI } from "cinder/rest";
import { currentLogin } from "cinder/stores";

const N = globalThis.__native;

// ---- Discord's fetchAssetIds (ApplicationAssetUtils) ------------------------------------------------
export const isLink = key => key.startsWith("http:") || key.startsWith("https:");
// A link with a host and a path: a half-typed one is not sent to Discord.
const isWholeLink = key => /^https?:\/\/[^/\s]+\.[^/\s]+\/\S+$/.test(key);
const MAX_FAILED = 500;

// resolve(applicationId, key): what Discord wants as an activity's image. A link becomes "mp:<path>"
// (one POST /applications/:id/external-assets; a failed link is not asked for again until Discord
// restarts), the name of an application's asset its id. cache: { get(key), set(key, path) }, where
// resolved links are kept. known(applicationId, name): the asset's id if it was looked up already.
export function assetResolver(cache) {
    const failed = new Set();
    const byApp = new Map();   // application id -> { name: asset }

    async function fetchAppAssets(appId) {
        const { body } = await RestAPI.get({ url: `/oauth2/applications/${appId}/assets` });
        const byName = {};
        for (const asset of Array.isArray(body) ? body : []) if (asset?.name) byName[asset.name] = asset;
        byApp.set(appId, byName);
        return byName;
    }

    async function resolve(appId, key) {
        if (isLink(key)) {
            const cacheKey = `${appId} ${key}`;
            const cached = cache.get(cacheKey);
            if (cached) return `mp:${cached}`;
            if (failed.has(cacheKey)) throw new Error("image link not resolved earlier");
            if (!isWholeLink(key)) throw new Error("not a whole image link");
            try {
                const { body } = await RestAPI.post({ url: `/applications/${appId}/external-assets`, body: { urls: [key] } });
                const path = (Array.isArray(body) ? body : []).find(a => a?.url === key)?.external_asset_path;
                if (!path) throw new Error("no external asset for an image link");
                cache.set(cacheKey, path);
                return `mp:${path}`;
            } catch (e) {
                if (failed.size >= MAX_FAILED) failed.clear();
                failed.add(cacheKey);
                throw e;
            }
        }
        // An asset name: the application's asset id, fetched again once when it is not there.
        let assets = byApp.get(appId);
        const fresh = !assets;
        assets ??= await fetchAppAssets(appId);
        if (!assets[key] && !fresh) assets = await fetchAppAssets(appId);
        return assets[key]?.id ?? null;
    }

    return { resolve, known: (appId, key) => byApp.get(appId)?.[key]?.id };
}

// Apply both visibility settings to a plugin's own activity before it is added.
// The filters may already have processed the original presence in this load order.
export function hiddenByPlugins(activity, status) {
    return ["IgnoreActivities", "GameActivityToggle"].some(name => {
        if (!isPluginEnabled(name)) return false;
        const plugin = plugins[name];
        const filter = plugin?.gatewaySend?.PRESENCE_UPDATE;
        if (!plugin?.started || typeof filter !== "function") return true;
        try {
            const answer = filter.call(plugin, { status, activities: [activity] });
            return answer !== undefined && !answer?.activities?.length;
        } catch { return true; }
    });
}

// ---- Activity Sharing -------------------------------------------------------------------------------
const PRELOADED_STATUS = 11, STATUS_SHOW_CURRENT_GAME = 3;

// A protobuf reader over a base64 string that decodes only the bytes it reads: skipping a
// length-delimited field costs nothing, so finding one field in READY's settings is a few dozen
// lookups, not a decode of the whole proto.
const B64_INDEX = new Int8Array(128).fill(-1);
for (let i = 0; i < 64; i++) B64_INDEX["ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".charCodeAt(i)] = i;
const sextet = (s, i) => B64_INDEX[s.charCodeAt(i)];
function byteAt(s, k) {
    const q = (k / 3 | 0) * 4, r = k % 3;
    if (r === 0) return sextet(s, q) << 2 | sextet(s, q + 1) >> 4;
    if (r === 1) return (sextet(s, q + 1) & 15) << 4 | sextet(s, q + 2) >> 2;
    return (sextet(s, q + 2) & 3) << 6 | sextet(s, q + 3);
}
// How many bytes a whole base64 text holds. Throws for anything else: cut short, other characters,
// padding that is missing, too long or not at the end, bits left over in the last character.
function byteLength(s) {
    if (typeof s !== "string" || s.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) throw new Error("not base64");
    const pad = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
    if (pad && sextet(s, s.length - pad - 1) & (pad === 2 ? 15 : 3)) throw new Error("not base64");
    return s.length / 4 * 3 - pad;
}
// Every field number `field` between start and end: { start, end } of a length-delimited one, { value }
// of a varint. Throws when what it walks over isn't whole, or the field isn't of the wire type `wire`.
function fieldsOf(s, field, wire, start, end) {
    let i = start;
    const found = [];
    const varint = () => {
        let r = 0, m = 1, n = 0, c;
        do {
            if (i >= end || ++n > 10) throw new Error("truncated");
            c = byteAt(s, i++); r += (c & 0x7f) * m; m *= 128;
        } while (c & 0x80);
        return r;
    };
    while (i < end) {
        const key = varint(), f = Math.floor(key / 8), w = key & 7;
        if (!f || f === field && w !== wire) throw new Error("not this message");
        if (w === 0) { const v = varint(); if (f === field) found.push({ value: v }); }
        else if (w === 2) { const len = varint(); if (f === field) found.push({ start: i, end: i + len }); i += len; }
        else if (w === 1) i += 8;
        else if (w === 5) i += 4;
        else throw new Error("unknown wire type");
        if (i > end) throw new Error("truncated");
    }
    return found;
}
// status.showCurrentGame (a BoolValue) of a PreloadedUserSettings proto: true or false, undefined when
// the proto is whole and says nothing about it, null when it can't be read. Never take null for on.
export function showCurrentGameOf(base64) {
    try {
        // A field that is there more than once counts as one, as protobuf merges them.
        const inside = (parts, field, wire) => parts.flatMap(p => fieldsOf(base64, field, wire, p.start, p.end));
        const all = [{ start: 0, end: byteLength(base64) }];
        const game = inside(inside(all, PRELOADED_STATUS, 2), STATUS_SHOW_CURRENT_GAME, 2);
        if (!game.length) return undefined;
        return Boolean(inside(game, 1, 0).at(-1)?.value);   // BoolValue: false is an empty message
    } catch { return null; }
}

// For what may only count for one account: null while it isn't the only one that was connected since Discord started, or
// may not be, while somebody signs in, and where the native part doesn't say. Else [accounts, client]: the first is
// another number each time the accounts change. With both the same, requests go out with the same REST client.
function soleAccount() {
    return twoAccounts() ? null : N.soleAccount?.() ?? null;
}

// Whether the gateway event that runs now arrived while the same one account was connected: it may have waited, and
// doesn't say whose it is.
function eventIsOurs() {
    const arrived = N.eventAccounts?.(), now = soleAccount();
    return !!arrived && !!now && arrived[0] === now[0];
}

const ANSWER_MS = 10_000;   // so long an answer to this client's own change is waited for
const LATE_MS = 120_000;    // after that none comes any more

// "Share your detected activities" (status.showCurrentGame) of the account that is logged in. An
// activity may only be added while allowed() is true; whatever isn't certain counts as off.
//
//   state                                      | allowed
//   logged out; login sent; resume sent        | no, and settings and answers that still arrive are
//                                              |   ignored
//   READY with the setting                     | what it says
//   READY whose settings leave it out          | yes, Discord's default
//   READY without settings, or broken ones     | no, until Discord has answered
//   resumed                                    | no, until Discord has answered: the session may be
//                                              |   another account's, and changes may have been missed
//   the plugin was turned on while logged in   | no, until Discord has answered
//   two accounts are connected, one just left, | no: a setting, a question and its answer may be the
//   or one signs in (soleAccount)              |   other one's. All is forgotten, and Discord is asked
//                                              |   once that is over, also whose the answer is
//   there was another account since Discord    | no, until Discord is started again
//   started, or may have been (soleAccount)    |
//   a setting that arrived while the accounts  | no, until Discord has answered
//   were others (eventIsOurs)                  |
//
// While logged in, an update that has the setting decides. A broken one, or a full one that leaves it
// out while it isn't on, makes it unknown, and Discord is asked. When this client itself turns it off,
// that counts from the moment it is sent; after that "on" is only taken from Discord's own answer to a
// question. It is asked once that change is answered, or 10 s after it was sent last: a change that failed
// gets no answer here, and one that Phoenix sent twice gets a single one. Every login, resume and logout
// forgets all of it; an answer to a change from before doesn't count for a later one.
// runtime/test/activity_sharing_table.mjs goes through every event in every state.
//
// The plugin passes on what it gets: { flux, httpRequest, httpResponse, gatewaySend } are handlers for
// its fields of the same names, start() and stop() belong into its own. changed(allowed) runs after
// each change.
export function activitySharing(changed = () => { }) {
    let session = null;      // the login (currentLogin) this follows; null: none
    let known = null;        // { session, on }: what that login shares
    let changes = 0;         // an answer that something newer overtook is dropped
    let asking = -1;         // `changes` of the question that is out
    let saving = 0;          // this client's own changes of the settings that Discord hasn't answered
    let turnedOff = false;   // one of them turns it off, or can't be read
    let wasOff = false;      // so an update that says on may be older than that: Discord is asked
    let waiting = 0;         // the timer that gives up on those answers
    let late = 0;            // changes given up on, or from before this login: as many answers may still come
    let lateUntil = 0;
    let askLate = false;     // one of them turned it off: its answer means to ask again
    let unwatch = null;

    // Looked at where it counts: a value from before a login never passes, whoever set it.
    const loggedIn = () => session !== null && session === currentLogin();
    const certain = () => loggedIn() ? soleAccount() : null;
    // What is known, unless the accounts changed since.
    const shares = () => known && known.session === session && known.accounts === certain()?.[0] ? known.on : null;
    const allowed = () => !turnedOff && shares() === true;

    function set(on) {
        const sole = certain();
        known = typeof on === "boolean" && sole ? { session, accounts: sole[0], on } : null;
        changes++;
        changed(allowed());
    }
    // Asks Discord if it isn't known. A question that failed is asked again with the next call.
    function ask() {
        const sole = certain();
        if (!sole || shares() !== null || turnedOff || asking === changes || !session.id) return;
        const mine = asking = changes;
        const over = () => { if (asking === mine) asking = -1; };
        const settings = () => RestAPI.get({ url: "/users/@me/settings-proto/1" });
        const same = () => { const now = certain(); return now?.[0] === sole[0] && now[1] === sole[1]; };
        // Phoenix's REST client may still be another account's, also right after READY: it is asked whose it is.
        // Without an id (its READY wasn't seen) that can't be told, and nobody is asked.
        const answer = RestAPI.get({ url: "/users/@me" }).then(r => {
            if (mine === changes && same() && r?.body?.id === session.id) return settings();
        });
        answer.then(r => {
            over();
            if (mine !== changes) return;
            if (!same()) return ask();   // another client now
            const on = showCurrentGameOf(r?.body?.settings);
            if (on !== null) set(on ?? true);   // all of the settings, without it: Discord's default
        }, over);
    }
    // Changes whose answer doesn't count any more.
    function outdated() {
        if (saving) { late += saving; lateUntil = N.now() + LATE_MS; }
        saving = 0;
        askLate ||= turnedOff;
    }
    // This client's own changes are through, or nobody will say so any more.
    function settled() {
        clearTimeout(waiting);
        turnedOff = false;
        set(null);
        ask();
    }
    function accountsChanged() {
        changes++;   // the answer on its way may be another account's
        if (known && shares() === null) set(null);
        ask();
    }
    function follow(next, on = null) {
        session = next;
        outdated();
        turnedOff = wasOff = false;
        clearTimeout(waiting);
        set(null);
        if (session === null) return;
        if (on !== null) set(on);
        ask();
    }
    const leave = () => follow(null);
    const mainSettings = req => /\/settings-proto\/1$/.test(req?.path ?? "");

    return {
        allowed, ask,
        isKnown: () => shares() !== null,
        start() {
            unwatch ??= onAccountsChange(accountsChanged);
            follow(currentLogin());
        },
        stop() {
            unwatch?.();
            unwatch = null;
            leave();
        },
        flux: {
            READY(e) {
                const on = showCurrentGameOf(e?.userSettingsProto);
                follow(currentLogin(), !eventIsOurs() ? null : on === undefined ? true : on);
            },
            RESUMED() { follow(currentLogin()); },
            LOGOUT: leave,
            USER_SETTINGS_PROTO_UPDATE(e) {
                if (!loggedIn() || turnedOff) return;   // turnedOff: asked for once Discord has answered
                const type = e?.settings?.type;
                if (typeof type === "number" && type !== 1) return;   // other settings
                if (!eventIsOurs()) { set(null); ask(); return; }
                const on = showCurrentGameOf(e?.settings?.proto);
                if (on === false || on && !wasOff) set(on);
                else if (on || on === null || e.partial !== true && !allowed()) { set(null); ask(); }
            },
        },
        httpRequest: {
            "POST /auth/logout": () => leave(),
            "PATCH /users/@me/settings-proto/:id"(body, req) {
                if (!mainSettings(req)) return;
                saving++;
                if (!loggedIn()) {   // (what it says isn't looked at: its answer means to ask again)
                    outdated();
                    askLate = true;
                    return;
                }
                const on = showCurrentGameOf(body?.settings);
                if (on === false || on === null) {   // on counts once Discord says so
                    turnedOff = wasOff = true;
                    set(false);
                }
                if (!turnedOff) return;
                clearTimeout(waiting);
                waiting = setTimeout(() => { outdated(); settled(); }, ANSWER_MS);
            },
        },
        httpResponse: {
            "PATCH /users/@me/settings-proto/:id"(_body, req) {
                if (!mainSettings(req)) return;
                if (N.now() >= lateUntil) { late = 0; askLate = false; }
                if (late) {   // (which one was answered isn't known)
                    const ask = askLate;
                    if (!--late) askLate = false;
                    if (turnedOff || !ask) return;
                } else {
                    if (saving) saving--;
                    if (saving || !turnedOff) return;
                }
                settled();
            },
        },
        gatewaySend: { IDENTIFY: () => leave(), RESUME: () => leave() },
    };
}
