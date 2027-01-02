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
 * (Discord's activity card is not a component Cinder can draw; its images come from Discord's copy
 * of a link or the application's CDN, and the preview itself asks for none). Not ported: the Vencord toolbox menu and
 * Vencord's patch that shows your own buttons.
 * Profiles are kept in Cinder's settings; a Vencord settings import does not carry them over.
 */

import { isPluginEnabled } from "@api/PluginManager";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { ActivityType } from "@vencord/discord-types/enums";
import { activitySharing, assetResolver, hiddenByPlugins, isLink } from "cinder/activities";

import { isButtonReady, RPCSettings } from "./RpcSettings";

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

// The settings from before there were profiles (migrateProfiles).
const LEGACY_KEYS = [
    "appID", "appName", "details", "detailsURL",
    "state", "stateURL", "type", "streamLink",
    "timestampMode", "startTime", "endTime", "imageBig",
    "imageBigURL", "imageBigTooltip", "imageSmall", "imageSmallURL",
    "imageSmallTooltip", "buttonOneText", "buttonOneURL", "buttonTwoText",
    "buttonTwoURL", "partySize", "partyMaxSize",
] as const;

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
}>(["activitySharing", "profiles", "selectedProfileId", "externalAssets", ...LEGACY_KEYS]);

// Cinder: private settings (keys not in the definition) are read and written through
// settings.store; settings.plain only has the defined ones.
const plain = <T,>(v: T): T => v == null ? v : JSON.parse(JSON.stringify(v));
export const getProfiles = (): RpcProfile[] => plain(settings.store.profiles) ?? [];

function migrateProfiles() {
    const legacy = settings.store as any;
    if (legacy.profiles) {
        return;
    }

    const config: ActivityConfig = {};
    for (const key of LEGACY_KEYS) {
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

// ---- Discord's fetchAssetIds (cinder/activities) --------------------------------------------------
// Links that were resolved are kept in the plugin's settings.
const assets = assetResolver({
    get: key => settings.store.externalAssets?.[key],
    set: (key, path) => settings.store.externalAssets = { ...plain(settings.store.externalAssets), [key]: path },
});
const getApplicationAsset = assets.resolve;

// Known pictures can be used in the same update, even when switching profiles.
// A missing field needs no lookup (null). An unknown picture still needs one (undefined).
function knownImage(appID: string, key?: string): string | null | undefined {
    if (!key) return null;
    if (!isLink(key)) return assets.known(appID, key);
    const path = settings.store.externalAssets?.[`${appID} ${key}`];
    return path ? `mp:${path}` : undefined;
}

type AssetResolver = (appID: string, key: string) => Promise<string | null> | string | null;

export async function createActivity(profile: RpcProfile, resolveAsset: AssetResolver = getApplicationAsset): Promise<any | undefined> {
    if (!profile.appName) return;
    const id = profile.appID || "0";
    const large = profile.imageBig ? await resolveAsset(id, profile.imageBig) : null;
    const small = profile.imageSmall ? await resolveAsset(id, profile.imageSmall) : null;
    return activityWithImages(profile, large, small);
}

function activityWithImages(profile: RpcProfile, large: string | null, small: string | null) {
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

    // An unfinished button must not put its neighbour's URL under the wrong label.
    const buttons = [[buttonOneText, buttonOneURL], [buttonTwoText, buttonTwoURL]]
        .filter(([label, url]) => isButtonReady(label, url));
    if (buttons.length) {
        activity.buttons = buttons.map(([label]) => label);
        activity.metadata = { button_urls: buttons.map(([, url]) => url) };
    }

    if (imageBig) {
        activity.assets = {
            large_image: large,
            large_text: imageBigTooltip || undefined,
            large_url: imageBigURL || undefined
        };
    }

    if (imageSmall) {
        activity.assets = {
            ...activity.assets,
            small_image: small,
            small_text: imageSmallTooltip || undefined,
            small_url: imageSmallURL || undefined
        };
    }

    if (activity.type === ActivityType.PLAYING && partyMaxSize && partySize) {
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
// "Share your detected activities" is off (SelfPresenceStore); Vencord's goes through that, so Cinder
// leaves it out the same way, and also while it isn't known (cinder/activities).
// The activity is only built while it may be shown: that asks Discord about its images.
let wasAllowed = false;
const sharing = activitySharing((allowed: boolean) => {
    if (allowed === wasAllowed) return;
    wasAllowed = allowed;
    setRpc();
});
// For the warning in the settings: not while it isn't known.
export const activitySharingEnabled = () => sharing.allowed() || !sharing.isKnown();

// ---- Preview -------------------------------------------------------------------------------------
// The activity as createActivity builds it, with images resolved without the network: a link as
// Discord's copy of it once Discord has one (Cinder loads pictures only from Discord), an asset name
// from the application's assets if already fetched.
function previewAsset(appID: string, key: string) {
    if (isLink(key)) {
        const path = settings.store.externalAssets?.[`${appID} ${key}`];
        return path ? `https://media.discordapp.net/${path}` : null;
    }
    const id = assets.known(appID, key);
    return id ? `https://cdn.discordapp.com/app-assets/${appID}/${id}.png` : null;
}
export const previewActivity = (profile: RpcProfile) => createActivity(profile, previewAsset);

let revision = 0;
// The activity added to Phoenix's presence (Vencord's LOCAL_ACTIVITY_UPDATE activity).
let current: any = null;
let currentProfileId: string | undefined;

export async function setRpc(disable = !settings.store.enablePresence) {
    const currentRevision = ++revision;
    if (!sharing.allowed()) {
        current = null;
        currentProfileId = undefined;
        return;
    }
    const profile = selectedProfile();
    let activity: any;
    if (!disable && profile?.appName) {
        try {
            const id = profile.appID || "0";
            const large = knownImage(id, profile.imageBig), small = knownImage(id, profile.imageSmall);
            if (large !== undefined && small !== undefined) {
                activity = activityWithImages(profile, large, small);
            } else {
                // A field edit can keep the same activity while it refreshes. A different profile or
                // application must not keep advertising the previous one while a picture is pending.
                if (profile.id !== currentProfileId || id !== current?.application_id) current = null;
                activity = await createActivity(profile, (appID, key) => currentRevision === revision ? getApplicationAsset(appID, key) : null);
            }
        } catch (error) {
            logger.error("Failed to publish a profile", error);
        }
    }

    if (currentRevision === revision) {
        current = activity ?? null;
        currentProfileId = activity ? profile?.id : undefined;
    }
}

// Phoenix's own activities, with ours added last.
const withActivity = (activities: any) => [...(Array.isArray(activities) ? activities : []), current];
// Discord's SelfPresenceStore: no activity while invisible or with Activity Sharing off.
function shouldAdd(status: unknown) {
    sharing.ask();   // if the last question failed: known for the next update
    return current != null && status !== "invisible" && sharing.allowed();
}

export default definePlugin({
    name: "CustomRPC",
    description: "Add a fully customisable Rich Presence (Game status) to your Discord profile",
    tags: ["Activity", "Customisation"],
    authors: [Devs.captain, Devs.AutumnVN, Devs.nin0dev, Devs.c0nnorgg],
    privacy: [
        { text: "Shows others the activity you write in its settings." },
        { text: "Gives Discord the addresses of the pictures you link, so that it can show them." },
    ],
    security: [],
    requires: ["gateway.send"],
    uses: ["image.paint"],
    dependencies: ["UserSettingsAPI"],
    requiresRestart: false,
    settings,

    start() {
        migrateProfiles();
        sharing.start();
    },
    stop() {
        sharing.stop();
        setRpc(true);
    },

    // Vencord: START_SESSION. Each login builds the activity anew, so its "since Discord open" time
    // starts again.
    flux: sharing.flux,
    httpRequest: sharing.httpRequest,
    httpResponse: sharing.httpResponse,

    gatewaySend: {
        ...sharing.gatewaySend,
        PRESENCE_UPDATE(d: any) {
            if (!d || !shouldAdd(d.status) || hiddenByPlugins(current, d.status)) return;
            return { ...d, activities: withActivity(d.activities) };
        },
    },
});
