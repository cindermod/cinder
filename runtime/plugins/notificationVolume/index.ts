/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's NotificationVolume (Devs.philipbry).
 *
 * Phoenix plays its sounds natively, so the work is in this plugin's native.cpp, Windows and
 * Linux for now: while the plugin is on, the notification sound, the mute, unmute and push to talk sounds,
 * the call ring, the sounds in a call (join, leave) and Discord's other short in-app sounds play at
 * this volume (a share of Phoenix's own).
 * Soundboard sounds keep their own volume, as with Vencord. So do the previews in Discord's settings
 * and the waiting music of a stage.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

// native.cpp reads it (unset: 100, no change).
const settings = definePluginSettings({
    notificationVolume: {
        type: OptionType.SLIDER,
        description: "Volume of notifications, incoming call rings, join and leave sounds and other in-app sounds. 100% is their normal level. Soundboard sounds have their own volume, and previews in Discord's settings and a stage's waiting music keep theirs.",
        markers: [0, 25, 50, 75, 100],
        default: 100,
        stickToMarkers: false
    }
});

export default definePlugin({
    name: "NotificationVolume",
    description: "Save your ears and set a separate volume for notifications and in-app sounds",
    tags: ["Notifications", "Voice"],
    authors: [Devs.philipbry],
    privacy: [],
    security: [],
    settings,

    // For hosts that read choices (phones).
    choices: { "sounds.volume": () => settings.store.notificationVolume },
});
