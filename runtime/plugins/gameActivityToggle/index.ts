/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's GameActivityToggle (Devs.Nuckyz, Devs.RuukuLada).
 * Vencord adds a button by the mic/deafen buttons that flips Discord's "Share your detected
 * activities" setting. Phoenix has no spot for that button, so the toggle is the
 * "showCurrentGame" switch below (in Cinder Settings): when off, game activities are left out of
 * the presence Phoenix sends. Spotify / listening activities are hidden with showSpotify. After a change
 * Cinder sends that presence again itself where it can (cinder.js refreshPresence, for every plugin's
 * options), so others see it at once.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

const settings = definePluginSettings({
    showCurrentGame: {
        type: OptionType.BOOLEAN,
        description: "Show the game you are playing on your status (turn off to hide game activity)",
        default: true,
        ifUnreadable: false,
    },
    showSpotify: {
        type: OptionType.BOOLEAN,
        description: "Show Spotify / listening activity on your status",
        default: true,
        ifUnreadable: false,
    },
});

// The presence without what is switched off, or undefined when it stays as it is.
function shown(presence: any) {
    if (!Array.isArray(presence?.activities)) return undefined;
    const kept = presence.activities.filter((a: any) =>
        !(a?.type === 0 && !settings.store.showCurrentGame) &&
        !(a?.type === 2 && !settings.store.showSpotify));
    return kept.length !== presence.activities.length ? { ...presence, activities: kept } : undefined;
}

export default definePlugin({
    name: "GameActivityToggle",
    description: "Toggle your game activity (and Spotify activity) from Cinder Settings. When Discord connects before this plugin is ready, others see no activity of yours at first: on Windows and macOS until the next one starts or your status changes, on Linux until the plugin is ready and Discord has sent your status once.",
    tags: ["Activity", "Privacy"],
    authors: [Devs.Nuckyz, Devs.RuukuLada],
    privacy: [],
    security: [],
    settings,
    protects: ["activities"],   // a presence it couldn't check goes out without activities

    gatewaySend: {
        // The presence Phoenix connects with: a game that runs at the start, or when a new session begins.
        IDENTIFY(d) {
            const presence = shown(d?.presence);
            return presence && { ...d, presence };
        },
        PRESENCE_UPDATE: shown,
    },
});
