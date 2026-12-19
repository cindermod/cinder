/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's SpotifyCrack (Devs.Cyn, Devs.Nuckyz).
 *
 * What it does on Phoenix: noSpotifyAutoPause stops Discord from pausing your Spotify while you
 * talk in voice (native.cpp: Phoenix's auto-pause request is answered as done without being
 * sent). Not ported: the premium spoof for free listen-along (Phoenix reads your Spotify product
 * natively; its check was not found) and keepSpotifyActivityOnIdle (the setting is kept for
 * Vencord settings compatibility).
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

const settings = definePluginSettings({
    noSpotifyAutoPause: {
        description: "Disable Spotify auto-pause",
        type: OptionType.BOOLEAN,
        default: true,
        restartNeeded: true
    },
    keepSpotifyActivityOnIdle: {
        description: "Keep Spotify activity playing when idling (not available on Phoenix)",
        type: OptionType.BOOLEAN,
        default: false,
        restartNeeded: true
    }
});

export default definePlugin({
    name: "SpotifyCrack",
    description: "Free listen along, no auto-pausing in voice chat, and allows activity to continue playing when idling",
    tags: ["Media", "Utility", "Activity"],
    authors: [Devs.Cyn, Devs.Nuckyz],
    settings,
});
