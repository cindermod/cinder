// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// What plugins need that add an activity of their own to the presence Discord sends (CustomRPC,
// MusicRichPresence): Discord's asset lookup and its "Share your detected activities" setting.
import { isPluginEnabled, plugins } from "@api/PluginManager";
import { byteLength, fieldsOf } from "cinder/proto";
import { RestAPI } from "cinder/rest";
import { currentLogin } from "cinder/stores";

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

// status.showCurrentGame (a BoolValue) of a PreloadedUserSettings proto: true or false, undefined when
// the proto is whole and says nothing about it, null when it can't be read. Never take null for on.
// A plugin in the user's folder gets it unpacked in USER_SETTINGS_PROTO_UPDATE (cinder/stores fluxForUser).
export function showCurrentGameOf(base64) {
    if (base64 && typeof base64 === "object") return base64.status?.showCurrentGame?.value;
    try {
        // A field that is there more than once counts as one, as protobuf merges them.
        const inside = (parts, field, wire) => parts.flatMap(p => fieldsOf(base64, field, wire, p.start, p.end));
        const all = [{ start: 0, end: byteLength(base64) }];
        const game = inside(inside(all, PRELOADED_STATUS, 2), STATUS_SHOW_CURRENT_GAME, 2);
        if (!game.length) return undefined;
        return Boolean(inside(game, 1, 0).at(-1)?.value);   // BoolValue: false is an empty message
    } catch { return null; }
}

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
//
// While logged in, an update that has the setting decides. A broken one, or a full one that leaves it
// out while it isn't on, makes it unknown, and Discord is asked. When this client itself turns it off,
// that counts from the moment it is sent; after that "on" is only taken from Discord's own answer to a
// question. Every login, resume and logout forgets all of it. runtime/test/activity_sharing_table.mjs
// goes through every event in every state.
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

    // Looked at where it counts: a value from before a login never passes, whoever set it.
    const loggedIn = () => session !== null && session === currentLogin();
    const allowed = () => loggedIn() && !turnedOff && known?.session === session && known.on === true;

    function set(on) {
        known = session !== null && typeof on === "boolean" ? { session, on } : null;
        changes++;
        changed(allowed());
    }
    // Asks Discord if it isn't known. A question that failed is asked again with the next call.
    function ask() {
        if (!loggedIn() || known || turnedOff || asking === changes) return;
        const mine = asking = changes;
        const over = () => { if (asking === mine) asking = -1; };
        RestAPI.get({ url: "/users/@me/settings-proto/1" }).then(r => {
            over();
            if (mine !== changes) return;
            const on = showCurrentGameOf(r?.body?.settings);
            if (on !== null) set(on ?? true);   // all of the settings, without it: Discord's default
        }, over);
    }
    function follow(next, on = null) {
        session = next;
        saving = 0;
        turnedOff = wasOff = false;
        set(null);
        if (session === null) return;
        if (on !== null) set(on);
        ask();
    }
    const leave = () => follow(null);
    const mainSettings = req => /\/settings-proto\/1$/.test(req?.path ?? "");

    return {
        allowed, ask,
        isKnown: () => known !== null,
        start() { follow(currentLogin()); },
        stop: leave,
        flux: {
            READY(e) {
                const on = showCurrentGameOf(e?.userSettingsProto);
                follow(currentLogin(), on === undefined ? true : on);
            },
            RESUMED() { follow(currentLogin()); },
            LOGOUT: leave,
            USER_SETTINGS_PROTO_UPDATE(e) {
                if (!loggedIn() || turnedOff) return;   // turnedOff: asked for once Discord has answered
                const type = e?.settings?.type;
                if (typeof type === "number" && type !== 1) return;   // other settings
                const on = showCurrentGameOf(e?.settings?.proto);
                if (on === false || on && !wasOff) set(on);
                else if (on || on === null || e.partial !== true && !allowed()) { set(null); ask(); }
            },
        },
        httpRequest: {
            "POST /auth/logout": () => leave(),
            "PATCH /users/@me/settings-proto/:id"(body, req) {
                if (!loggedIn() || !mainSettings(req)) return;
                saving++;
                const on = showCurrentGameOf(body?.settings);
                if (on !== false && on !== null) return;   // on counts once Discord says so
                turnedOff = wasOff = true;
                set(false);
            },
        },
        httpResponse: {
            "PATCH /users/@me/settings-proto/:id"(_body, req) {
                if (!saving || !mainSettings(req) || --saving || !turnedOff) return;
                turnedOff = false;
                set(null);
                ask();
            },
        },
        gatewaySend: { IDENTIFY: () => leave(), RESUME: () => leave() },
    };
}
