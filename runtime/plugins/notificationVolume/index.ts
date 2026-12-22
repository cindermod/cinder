/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's NotificationVolume (Devs.philipbry).
 *
 * Phoenix plays its sounds natively, so the work is in this plugin's native.cpp, Windows only for
 * now: while the plugin is on, the notification sound, the mute, unmute and push to talk sounds,
 * the incoming call ring, the sounds in a call (join, leave) and Discord's other in-app sounds play
 * at this volume (a share of Phoenix's own).
 * Soundboard sounds keep their own volume, as with Vencord.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs, IS_MOBILE } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

// native.cpp reads it (unset: 100, no change).
const settings = definePluginSettings({
    notificationVolume: {
        type: OptionType.SLIDER,
        description: IS_MOBILE ? "Volume of Discord's sounds while it is open. 100% is their normal level, 0 is silent. Notifications you get while Discord is closed aren't affected."
            : "Volume of notifications, incoming call rings, join and leave sounds and other in-app sounds. 100% is their normal level, 0 is silent. Soundboard sounds have their own volume.",
        markers: [0, 25, 50, 75, 100],
        default: 100,
        stickToMarkers: false
    }
});

export default definePlugin({
    name: "NotificationVolume",
    description: IS_MOBILE ? "Save your ears and set a separate volume for Discord's sounds while it is open. Notifications you get while it is closed aren't affected."
        : "Save your ears and set a separate volume for notifications and in-app sounds",
    tags: ["Notifications", "Voice"],
    authors: [Devs.philipbry],
    settings,

    // For hosts that read choices (phones).
    choices: { "sounds.volume": () => settings.store.notificationVolume },
});
