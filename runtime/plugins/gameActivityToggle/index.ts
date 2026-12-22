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
 * the presence Phoenix sends. Spotify / listening activities are hidden with showSpotify.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

const settings = definePluginSettings({
    showCurrentGame: {
        type: OptionType.BOOLEAN,
        description: "Show the game you are playing on your status (turn off to hide game activity)",
        default: true,
    },
    showSpotify: {
        type: OptionType.BOOLEAN,
        description: "Show Spotify / listening activity on your status",
        default: true,
    },
});

const hides = (type: number) => type === 0 && !settings.store.showCurrentGame || type === 2 && !settings.store.showSpotify;

export default definePlugin({
    name: "GameActivityToggle",
    description: "Toggle your game activity (and Spotify activity) from Cinder Settings",
    tags: ["Activity", "Privacy"],
    authors: [Devs.Nuckyz, Devs.RuukuLada],
    settings,

    gatewaySend: {
        PRESENCE_UPDATE(d) {
            if (!Array.isArray(d?.activities)) return;
            const kept = d.activities.filter(a => !hides(a?.type));
            if (kept.length !== d.activities.length) return { ...d, activities: kept };
        },
    },
    // Phones ask this for each activity instead (runtime/host/features/activity.hide.js). protects: from the moment the
    // app starts, nothing is shown there before this has been asked.
    protects: ["what you are doing"],
    hidesActivity: ({ type }: { type: number; }) => hides(type),
});
