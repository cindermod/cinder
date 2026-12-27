/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's SpotifyCrack (Devs.Cyn, Devs.Nuckyz).
 *
 * What it does on Phoenix: noSpotifyAutoPause stops Discord from pausing your Spotify while you
 * share Spotify's window with its sound (native.cpp: on Windows Phoenix's auto-pause request is
 * answered as done without being sent, on Linux the function that sends it is left out). Not ported: the premium spoof for free listen-along (left alone on purpose: it is paid
 * gating, and Phoenix reads your Spotify product natively).
 *
 * keepSpotifyActivityOnIdle: Vencord removes web's `!isIdle()` from SpotifyStore.shouldShowActivity,
 * which drops your Spotify activity while you are AFK. Whether Phoenix drops it at all is not known
 * (its presence code has no anchors on 2.0.101989), and re-adding it from here would be wrong: while
 * idle Phoenix sends no next track, and Cinder can't send a presence, so a song that ended would
 * stay up. So for now the setting only logs (debug) what each presence Phoenix sends carries
 * (status, afk, activity type numbers, whether one is Spotify: no names, a game's can be anything),
 * and once per session whether Phoenix kept Spotify when it went idle. A live check with Spotify
 * connected reads that (docs/live-checks.md).
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";

const logger = new Logger("SpotifyCrack");

const settings = definePluginSettings({
    noSpotifyAutoPause: {
        description: "Disable Spotify auto-pause",
        type: OptionType.BOOLEAN,
        default: true,
        restartNeeded: true
    },
    keepSpotifyActivityOnIdle: {
        description: "Keep Spotify activity playing when idling (on Phoenix: only logs whether Phoenix keeps it, for a check)",
        type: OptionType.BOOLEAN,
        default: false,
        restartNeeded: true
    }
});

// Discord's client marks an automatic idle by `afk` and the time it started (`since`); a status the
// user picks goes out with neither (as plugins/customIdle).
const isAutoIdle = (p: any) => p?.status === "idle" && (p.afk === true || (typeof p.since === "number" && p.since > 0));
const isSpotify = (a: any) => a?.type === 2 && (a.name === "Spotify" || (typeof a.party?.id === "string" && a.party.id.startsWith("spotify:")));
const STATUSES = ["online", "idle", "dnd", "invisible", "offline"];

// What each presence carried, for the log: only fixed words and numbers, nothing a user or a game
// named (no activity names, details, state or ids).
export function summary(p: any) {
    const acts = Array.isArray(p?.activities) ? p.activities : [];
    const status = STATUSES.includes(p?.status) ? p.status : "other";
    const types = acts.map((a: any) => Number.isInteger(a?.type) && a.type >= 0 && a.type < 100 ? a.type : "?");
    return `status ${status}${isAutoIdle(p) ? " (auto idle)" : ""}, afk ${p?.afk === true}, activity types [${types.join(", ")}], spotify ${acts.some(isSpotify)}`;
}

let lastHadSpotify = false, lastIdle = false;   // the presence before
const told = new Set<boolean>();   // each verdict logged once a session
// fresh: an IDENTIFY (a new gateway session): a baseline, not a change from the last presence.
export function observe(p: any, fresh = false) {
    if (fresh) { told.clear(); lastHadSpotify = false; lastIdle = false; }   // (even with no presence in it)
    if (!settings.store.keepSpotifyActivityOnIdle || !p || typeof p.status !== "string") return;
    logger.debug(`presence ${fresh ? "at connect" : "sent"}: ${summary(p)}`);
    const idle = isAutoIdle(p), spotify = Array.isArray(p.activities) && p.activities.some(isSpotify);
    if (!fresh && idle && !lastIdle && lastHadSpotify && !told.has(spotify)) {
        told.add(spotify);
        logger.info(spotify
            ? "Phoenix kept your Spotify activity when it went idle (keepSpotifyActivityOnIdle is its own behaviour; logged once a session)"
            : "Phoenix dropped your Spotify activity when it went idle (logged once a session)");
    }
    lastHadSpotify = spotify;
    lastIdle = idle;
}

export default definePlugin({
    name: "SpotifyCrack",
    // Vencord's also says "free listen along" and "allows activity to continue playing when idling":
    // neither is on Cinder (see above).
    description: "No Spotify auto-pausing in voice chat. Can also log whether Phoenix keeps your Spotify activity when idling.",
    tags: ["Media", "Utility", "Activity"],
    authors: [Devs.Cyn, Devs.Nuckyz],
    requires: ["hook.SpotifyCrack"],   // its native.cpp does the work
    privacy: [],
    security: [],
    settings,

    // Only observed: what goes out is never changed.
    gatewaySend: {
        IDENTIFY(d: any) { observe(d?.presence, true); },
        PRESENCE_UPDATE(d: any) { observe(d); },
    },
});
