/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's NoPendingCount (Devs.amia).
 *
 * Phoenix draws its badges natively, so the work is in this plugin's native.cpp, Windows and Linux so
 * far. While the plugin is on, the DM list's Friends row has no badge for incoming friend
 * requests, its Message Requests row has none either (the row itself still shows, as with
 * Vencord), and Phoenix's total of both leaves out what is hidden here. Not yet on Cinder: the
 * Nitro offers count.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs, IS_MOBILE } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

// native.cpp reads the first two (unset: Vencord's default, hidden).
const settings = definePluginSettings({
    hideFriendRequestsCount: {
        type: OptionType.BOOLEAN,
        description: "Hide incoming friend requests count",
        default: true,
        restartNeeded: true
    },
    hideMessageRequestsCount: {
        type: OptionType.BOOLEAN,
        description: "Hide message requests count",
        default: true,
        restartNeeded: true
    },
    hidePremiumOffersCount: {
        type: OptionType.BOOLEAN,
        description: "Hide nitro offers count",
        unavailable: "Not on Cinder yet: the offers still count.",
        default: true,
        restartNeeded: true
    }
});

export default definePlugin({
    name: "NoPendingCount",
    // Vencord's says "incoming friend requests, message requests, and nitro offers": see above.
    description: IS_MOBILE ? "Removes the counts of friend requests and message requests. The ways to them stay." : "Removes the ping count of incoming friend requests and message requests. Nitro offers keep their count.",
    tags: ["Notifications", "Appearance"],
    authors: [Devs.amia],
    privacy: [],
    security: [],

    settings,

    // For hosts that read choices (phones). There the row of friend requests loses its line with the numbers.
    choices: {
        "requests.friendCount": () => settings.store.hideFriendRequestsCount && "hidden",
        "requests.messageCount": () => settings.store.hideMessageRequestsCount && "hidden",
    },
});
