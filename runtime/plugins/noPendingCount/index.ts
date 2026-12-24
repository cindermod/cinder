/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's NoPendingCount (Devs.amia).
 *
 * Phoenix draws its badges natively, so the work is in this plugin's native.cpp, Windows and Linux
 * for now. While the plugin is on, the DM list's Friends row has no badge for incoming friend
 * requests, and Phoenix's total of friend and message requests leaves out what is hidden here.
 * Not yet on Cinder: the Message Requests row's own badge (the row itself still shows, as with
 * Vencord) and the Nitro offers count.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs, IS_MOBILE } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { FluxDispatcher, UserStore } from "@webpack/common";

// Phoenix keeps the counts it drew until a relationship changes. Hearing that a relationship that can't exist
// (with yourself) is gone changes nothing and makes it count again, so a switch shows at once.
function recount() {
    const id = IS_MOBILE ? undefined : UserStore.getCurrentUser()?.id;
    if (id) FluxDispatcher.dispatch({ type: "RELATIONSHIP_REMOVE", d: { id, type: 0 } });   // (none yet: nothing is drawn yet)
}

// native.cpp reads the first two (unset: Vencord's default, hidden).
const settings = definePluginSettings({
    hideFriendRequestsCount: {
        type: OptionType.BOOLEAN,
        description: "Hide incoming friend requests count",
        default: true,
        onChange: recount,
        restartNeeded: true
    },
    hideMessageRequestsCount: {
        type: OptionType.BOOLEAN,
        description: IS_MOBILE ? "Hide message requests count" : "Hide message requests count (on Cinder: left out of the requests total, the Message Requests row still has its badge)",
        default: true,
        onChange: recount,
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
    description: IS_MOBILE ? "Removes the counts of friend requests and message requests. The ways to them stay." : "Removes the ping count of incoming friend requests, and leaves message requests out of the requests total. The Message Requests row and nitro offers keep their counts.",
    tags: ["Notifications", "Appearance"],
    authors: [Devs.amia],
    privacy: [],
    security: [],

    settings,
    start: recount,
    stop: recount,

    // For hosts that read choices (phones). There the row of friend requests loses its line with the numbers.
    choices: {
        "requests.friendCount": () => settings.store.hideFriendRequestsCount && "hidden",
        "requests.messageCount": () => settings.store.hideMessageRequestsCount && "hidden",
    },
});
