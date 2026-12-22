/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's NotificationVolume (Devs.philipbry).
 *
 * Phoenix plays its sounds natively, so the work is in this plugin's native.cpp, Windows only for
 * now: while the plugin is on, the notification sound, the mute, unmute and push to talk sounds
 * and Discord's other in-app sounds play at this volume (a share of Phoenix's own). Not yet on
 * Cinder: the incoming call ring, which Phoenix sends to its sound thread without this player,
 * and the sounds in a call (join, leave), which it plays through the voice engine.
 * Soundboard sounds keep their own volume, as with Vencord.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

// native.cpp reads it (unset: 100, no change).
const settings = definePluginSettings({
    notificationVolume: {
        type: OptionType.SLIDER,
        description: "Notification volume",
        markers: [0, 25, 50, 75, 100],
        default: 100,
        stickToMarkers: false
    }
});

export default definePlugin({
    name: "NotificationVolume",
    // Vencord's says "notifications and in-app sounds": not all of them on Cinder yet (see above).
    description: "Save your ears and set a separate volume for notifications and in-app sounds (not yet the incoming call ring or the join and leave sounds in a call)",
    tags: ["Notifications", "Voice"],
    authors: [Devs.philipbry],
    settings,

    // For hosts that read choices (phones).
    choices: { "sounds.volume": () => settings.store.notificationVolume },
});
