/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's CustomRPC (Devs.captain, Devs.AutumnVN, Devs.nin0dev, Devs.c0nnorgg).
 *
 * Vencord builds the activity and dispatches LOCAL_ACTIVITY_UPDATE; Discord's client then sends it
 * in your presence. Phoenix has no such local event, so Cinder adds the same activity (built as
 * Vencord's createActivity builds it) to the presence updates Phoenix sends itself (op 3). Cinder never
 * sends one of its own, so a change (a profile edit, turning it on or off) shows at your next presence
 * update: changing your status, or a game starting or stopping. A login (IDENTIFY) goes without it:
 * which account it is, and what that one shares, is only known afterwards.
 *
 * Image links are turned into Discord assets as Discord's client does (fetchAssetIds): one
 * POST /applications/:id/external-assets for links it has not resolved yet, "mp:<path>" in the
 * activity, kept in the plugin's settings so a link is resolved once, not on every connect. A link
 * that fails is not retried until it is changed or Discord restarts. Asset names are looked up in
 * the application's assets (GET /oauth2/applications/:id/assets), fetched again once if missing.
 *
 * As in Discord's client (and so Vencord), the activity is left out while you are invisible or have
 * "Share your detected activities" off (see Activity Sharing below).
 *
 * The settings show Vencord's warnings (Enable Presence, Activity Sharing: no "Enable" button, as
 * that would write your synced Discord settings) and a preview of the activity drawn by Cinder
 * (Discord's activity card is not a component Cinder can draw; its images come from the link or
 * the application's CDN, so the preview sends nothing). Not ported: the Vencord toolbox menu and
 * Vencord's patch that shows your own buttons.
 * Profiles are kept in Cinder's settings; a Vencord settings import does not carry them over.
 */

import { isPluginEnabled } from "@api/PluginManager";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { ActivityType } from "@vencord/discord-types/enums";
import { RestAPI, UserStore } from "@webpack/common";

import { RPCSettings } from "./RpcSettings";

const logger = new Logger("CustomRPC");

export const enum TimestampMode {
    NONE,
    NOW,
    TIME,
    CUSTOM,
}

export interface ActivityConfig {
    appID?: string;
    appName?: string;
    details?: string;
    detailsURL?: string;
    state?: string;
    stateURL?: string;
    type?: ActivityType;
    streamLink?: string;
    timestampMode?: TimestampMode;
    startTime?: number;
    endTime?: number;
    imageBig?: string;
    imageBigURL?: string;
    imageBigTooltip?: string;
    imageSmall?: string;
    imageSmallURL?: string;
    imageSmallTooltip?: string;
    buttonOneText?: string;
    buttonOneURL?: string;
    buttonTwoText?: string;
    buttonTwoURL?: string;
    partySize?: number;
    partyMaxSize?: number;
}

export interface RpcProfile extends ActivityConfig {
    id: string;
    label: string;
}

export const settings = definePluginSettings({
    enablePresence: {
        type: OptionType.BOOLEAN,
        description: "Whether to show the presence",
        default: true,
        onChange: enabled => {
            if (isPluginEnabled("CustomRPC")) {
                setRpc(!enabled);
            }
        }
    },
    config: {
        type: OptionType.COMPONENT,
        component: RPCSettings
    },
}).withPrivateSettings<{
    profiles?: RpcProfile[];
    selectedProfileId?: string;
    externalAssets?: Record<string, string>;
}>();

// Cinder: private settings (keys not in the definition) are read and written through
// settings.store; settings.plain only has the defined ones.
const plain = <T,>(v: T): T => v == null ? v : JSON.parse(JSON.stringify(v));
export const getProfiles = (): RpcProfile[] => plain(settings.store.profiles) ?? [];

function migrateProfiles() {
    const legacy = settings.store as any;
    if (legacy.profiles) {
        return;
    }

    const keys = [
        "appID", "appName", "details", "detailsURL",
        "state", "stateURL", "type", "streamLink",
        "timestampMode", "startTime", "endTime", "imageBig",
        "imageBigURL", "imageBigTooltip", "imageSmall", "imageSmallURL",
        "imageSmallTooltip", "buttonOneText", "buttonOneURL", "buttonTwoText",
        "buttonTwoURL", "partySize", "partyMaxSize",
    ] as const;
    const config: ActivityConfig = {};
    for (const key of keys) {
        const value = legacy[key];
        if (value !== undefined) {
            Object.assign(config, { [key]: value });
            legacy[key] = undefined;
        }
    }

    if (Object.keys(config).length) {
        legacy.profiles = [{ ...config, id: "default", label: config.appName || "Default" }];
    }
}

export function selectedProfile() {
    const profiles = getProfiles();
    const { selectedProfileId } = settings.store;
    return profiles.find(profile => profile.id === selectedProfileId) ?? profiles[0];
}

export function selectProfile(id: string | undefined) {
    settings.store.selectedProfileId = id;
    if (isPluginEnabled("CustomRPC")) {
        setRpc();
    }
}

// ---- Discord's fetchAssetIds (ApplicationAssetUtils) ----------------------------------------------
const isLink = (key: string) => key.startsWith("http:") || key.startsWith("https:");
// A link with a host and a path: a half-typed one is not sent to Discord.
const isWholeLink = (key: string) => /^https?:\/\/[^/\s]+\.[^/\s]+\/\S+$/.test(key);
const failedLinks = new Set<string>();   // this session: never posted again until changed
const appAssets = new Map<string, Record<string, { id: string; }>>();

async function fetchAppAssets(appID: string) {
    const { body } = await RestAPI.get({ url: `/oauth2/applications/${appID}/assets` });
    const byName: Record<string, { id: string; }> = {};
    for (const asset of Array.isArray(body) ? body : []) if (asset?.name) byName[asset.name] = asset;
    appAssets.set(appID, byName);
    return byName;
}

async function getApplicationAsset(appID: string, key: string): Promise<string> {
    if (isLink(key)) {
        const cacheKey = `${appID} ${key}`;
        const cached = settings.store.externalAssets?.[cacheKey];
        if (cached) return `mp:${cached}`;
        if (failedLinks.has(cacheKey)) throw new Error("image link not resolved earlier");
        if (!isWholeLink(key)) throw new Error("not a whole image link");
        try {
            const { body } = await RestAPI.post({ url: `/applications/${appID}/external-assets`, body: { urls: [key] } });
            const path = (Array.isArray(body) ? body : []).find(a => a?.url === key)?.external_asset_path;
            if (!path) throw new Error("no external asset for an image link");
            settings.store.externalAssets = { ...plain(settings.store.externalAssets), [cacheKey]: path };
            return `mp:${path}`;
        } catch (e) {
            failedLinks.add(cacheKey);
            throw e;
        }
    }
    // An asset name: the application's asset id, fetched again once when it is not there.
    let assets = appAssets.get(appID) ?? await fetchAppAssets(appID);
    if (!assets[key] && appAssets.has(appID)) assets = await fetchAppAssets(appID);
    return assets[key]?.id ?? null as any;
}

const isTruthy = <T,>(v: T): v is NonNullable<T> => Boolean(v);

type AssetResolver = (appID: string, key: string) => Promise<string | null> | string | null;

export async function createActivity(profile: RpcProfile, resolveAsset: AssetResolver = getApplicationAsset): Promise<any | undefined> {
    if (!profile.appName) {
        return;
    }

    const {
        appID,
        appName,
        details,
        detailsURL,
        state,
        stateURL,
        type,
        streamLink,
        startTime,
        endTime,
        imageBig,
        imageBigURL,
        imageBigTooltip,
        imageSmall,
        imageSmallURL,
        imageSmallTooltip,
        buttonOneText,
        buttonOneURL,
        buttonTwoText,
        buttonTwoURL,
        partyMaxSize,
        partySize,
        timestampMode
    } = profile;

    const applicationId = appID || "0";
    const activity: any = {
        application_id: applicationId,
        name: appName,
        state,
        details,
        type: type ?? ActivityType.PLAYING,
        flags: 1 << 0,
    };

    if (type === ActivityType.STREAMING) activity.url = streamLink;

    switch (timestampMode) {
        case TimestampMode.NOW:
            activity.timestamps = {
                start: Date.now()
            };
            break;
        case TimestampMode.TIME:
            activity.timestamps = {
                start: Date.now() - (new Date().getHours() * 3600 + new Date().getMinutes() * 60 + new Date().getSeconds()) * 1000
            };
            break;
        case TimestampMode.CUSTOM:
            if (startTime || endTime) {
                activity.timestamps = {};
                if (startTime) activity.timestamps.start = startTime;
                if (endTime) activity.timestamps.end = endTime;
            }
            break;
        case TimestampMode.NONE:
        default:
            break;
    }

    if (detailsURL) {
        activity.details_url = detailsURL;
    }

    if (stateURL) {
        activity.state_url = stateURL;
    }

    if (buttonOneText) {
        activity.buttons = [
            buttonOneText,
            buttonTwoText
        ].filter(isTruthy);

        activity.metadata = {
            button_urls: [
                buttonOneURL,
                buttonTwoURL
            ].filter(isTruthy)
        };
    }

    if (imageBig) {
        activity.assets = {
            large_image: await resolveAsset(applicationId, imageBig),
            large_text: imageBigTooltip || undefined,
            large_url: imageBigURL || undefined
        };
    }

    if (imageSmall) {
        activity.assets = {
            ...activity.assets,
            small_image: await resolveAsset(applicationId, imageSmall),
            small_text: imageSmallTooltip || undefined,
            small_url: imageSmallURL || undefined
        };
    }

    if (partyMaxSize && partySize) {
        activity.party = {
            size: [partySize, partyMaxSize]
        };
    }

    for (const k in activity) {
        if (k === "type") continue;
        const v = activity[k];
        if (!v || v.length === 0)
            delete activity[k];
    }

    return activity;
}

// ---- Activity Sharing ------------------------------------------------------------------------------
// Discord's client leaves an activity like this one out of your presence while you are invisible or
// "Share your detected activities" (the synced setting status.showCurrentGame) is off
// (SelfPresenceStore); Vencord's goes through that, so Cinder leaves it out the same way. The
// setting comes from READY and USER_SETTINGS_PROTO_UPDATE. Phoenix identifies with the settings version
// it has cached, so READY often leaves the proto out: then it is fetched (GET
// /users/@me/settings-proto/1).
const PRELOADED_STATUS = 11, STATUS_SHOW_CURRENT_GAME = 3;

// A protobuf reader over a base64 string that decodes only the bytes it reads: skipping a
// length-delimited field costs nothing, so finding one field in READY's settings is a few dozen
// lookups, not a decode of the whole proto.
const B64_INDEX = new Int8Array(128).fill(-1);
for (let i = 0; i < 64; i++) B64_INDEX["ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".charCodeAt(i)] = i;
function sextet(s: string, i: number) {
    const c = s.charCodeAt(i), v = c < 128 ? B64_INDEX[c] : -1;
    if (v < 0) throw new Error("not base64");
    return v;
}
function byteAt(s: string, k: number) {
    const q = (k / 3 | 0) * 4, r = k % 3;
    if (r === 0) return sextet(s, q) << 2 | sextet(s, q + 1) >> 4;
    if (r === 1) return (sextet(s, q + 1) & 15) << 4 | sextet(s, q + 2) >> 2;
    return (sextet(s, q + 2) & 3) << 6 | sextet(s, q + 3);
}
const byteLength = (s: string) => { let n = s.length; while (n && s.charCodeAt(n - 1) === 61) n--; return n * 3 >> 2; };
// The last field number `field` (wire type `wire`) between start and end: [start, end) of a
// length-delimited one, or { value } of a varint. A repeated message field: the last one wins,
// as protobuf merges them, which is enough for the singular fields read here.
function lastField(s: string, field: number, wire: number, start: number, end: number) {
    let i = start;
    let found: { value?: number; start?: number; end?: number; } | null = null;
    const varint = () => { let r = 0, m = 1, c; do { if (i >= end) throw new Error("truncated"); c = byteAt(s, i++); r += (c & 0x7f) * m; m *= 128; } while (c & 0x80); return r; };
    while (i < end) {
        const key = varint(), f = Math.floor(key / 8), w = key & 7;
        if (w === 0) { const v = varint(); if (f === field && w === wire) found = { value: v }; }
        else if (w === 2) { const len = varint(); if (f === field && w === wire) found = { start: i, end: i + len }; i += len; }
        else if (w === 1) i += 8;
        else if (w === 5) i += 4;
        else throw new Error("unknown wire type");
    }
    if (i > end) throw new Error("truncated");
    return found;
}
// status.showCurrentGame (a BoolValue) of a PreloadedUserSettings proto; undefined when it is not in
// it, null when the proto can't be read (Discord's base64 is padded: another length was cut short).
function showCurrentGameOf(base64: unknown): boolean | undefined | null {
    try {
        if (typeof base64 !== "string" || !base64 || base64.length % 4) return null;
        const status = lastField(base64, PRELOADED_STATUS, 2, 0, byteLength(base64));
        if (!status) return undefined;
        const game = lastField(base64, STATUS_SHOW_CURRENT_GAME, 2, status.start!, status.end!);
        if (!game) return undefined;
        return Boolean(lastField(base64, 1, 0, game.start!, game.end!)?.value);   // BoolValue: false is an empty message
    } catch { return null; }
}

// Of the account that is logged in. null: not known, so nothing is added.
let sharing: boolean | null = null;
let sharingChanges = 0;        // a fetch that an update or a login overtook is dropped
let fetchingAt = -1;           // sharingChanges of the fetch that is out
let loggedIn = false;

function setSharing(on: boolean | null) {
    sharing = on;
    sharingChanges++;
}

function fetchSharing() {
    if (!loggedIn || fetchingAt === sharingChanges) return;
    const seen = fetchingAt = sharingChanges;
    RestAPI.get({ url: "/users/@me/settings-proto/1" }).then((r: any) => {
        if (seen !== sharingChanges) return;
        const on = showCurrentGameOf(r?.body?.settings);
        if (on !== null) setSharing(on ?? true);   // not in all of the settings: Discord's default
    }, e => logger.error("Failed to fetch Activity Sharing", e)).finally(() => { if (fetchingAt === seen) fetchingAt = -1; });
}

function loggedOut() {
    loggedIn = false;
    setSharing(null);
}

// For the warning in the settings: not while it isn't known.
export const activitySharingEnabled = () => sharing !== false;

// ---- Preview -------------------------------------------------------------------------------------
// The activity as createActivity builds it, with images resolved without the network: a link as
// itself, an asset name from the application's assets if already fetched.
function previewAsset(appID: string, key: string) {
    if (isLink(key)) return key;
    const id = appAssets.get(appID)?.[key]?.id;
    return id ? `https://cdn.discordapp.com/app-assets/${appID}/${id}.png` : null;
}
export const previewActivity = (profile: RpcProfile) => createActivity(profile, previewAsset);

let revision = 0;
// The activity added to Phoenix's presence (Vencord's LOCAL_ACTIVITY_UPDATE activity).
let current: any = null;

export async function setRpc(disable = !settings.store.enablePresence) {
    const currentRevision = ++revision;
    const profile = selectedProfile();
    let activity: any;
    if (!disable && profile) {
        try {
            activity = await createActivity(profile);
        } catch (error) {
            logger.error("Failed to publish a profile", error);
        }
    }

    if (currentRevision === revision) {
        current = activity ?? null;
    }
}

// Phoenix's own activities, with ours added last.
const withActivity = (activities: any) => [...(Array.isArray(activities) ? activities : []), current];
// Discord's SelfPresenceStore: no activity while invisible or with Activity Sharing off.
function shouldAdd(status: unknown) {
    if (current == null || status === "invisible") return false;
    if (sharing === null) fetchSharing();   // the last one failed: known for the next update
    return sharing === true;
}

export default definePlugin({
    name: "CustomRPC",
    description: "Add a fully customisable Rich Presence (Game status) to your Discord profile",
    tags: ["Activity", "Customisation"],
    authors: [Devs.captain, Devs.AutumnVN, Devs.nin0dev, Devs.c0nnorgg],
    requires: ["gateway.send"],
    dependencies: ["UserSettingsAPI"],
    requiresRestart: false,
    settings,

    start() {
        migrateProfiles();
        loggedIn = !!UserStore.getCurrentUser()?.id;
        fetchSharing();
        return setRpc();
    },
    stop() {
        loggedOut();
        return setRpc(true);
    },

    flux: {
        // Vencord: START_SESSION. A new session starts its "since Discord open" time again.
        READY(e: any) {
            loggedIn = true;
            setSharing(null);
            // Not in READY's settings: Discord's default (on). No settings in READY, or broken ones: fetched.
            const on = showCurrentGameOf(e?.userSettingsProto);
            if (on === null) fetchSharing();
            else setSharing(on ?? true);
            setRpc();
        },
        USER_SETTINGS_PROTO_UPDATE(e: any) {
            const type = e?.settings?.type;
            if (type !== undefined && type !== 1) return;   // other settings
            const on = showCurrentGameOf(e?.settings?.proto);
            if (typeof on === "boolean") setSharing(on);
            // Broken, or all of the settings without it: Discord is asked, unless it was on, the default.
            else if (on === null || (e.partial !== true && sharing !== true)) {
                setSharing(null);
                fetchSharing();
            }
        },
        LOGOUT: loggedOut,
    },

    httpRequest: {
        "POST /auth/logout": () => loggedOut(),
    },

    gatewaySend: {
        IDENTIFY: () => loggedOut(),   // another account may be next
        PRESENCE_UPDATE(d: any) {
            if (!d || !shouldAdd(d.status)) return;
            return { ...d, activities: withActivity(d.activities) };
        },
    },
});
