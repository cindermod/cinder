/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's AlwaysTrust (Devs.zt, Devs.Trwy).
 *
 * What it does on Phoenix: links open without the "Leaving Discord" dialog (domain), and links to
 * a file type that can run code open without the "Potential Dangerous Download" warning (file), as
 * Vencord's makes `isTrustedDomain` answer true and the suspicious download check answer null.
 * Both checks are native code in Phoenix, so the work is in this plugin's native.cpp (Cinder's
 * counterpart of a Vencord plugin's patches). It reads both settings again when they change, so unlike
 * Vencord's they take effect without a restart. Unlike Vencord's, `file` skips the warning only for
 * links a user clicks in chat (chat links, embeds, link buttons, menus, attachment links): Activities
 * asking to open a link, the video player's link action and links other paths hand to the link
 * warning modal still get Phoenix's own check. Windows only for now.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

const settings = definePluginSettings({
    domain: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Remove the untrusted domain popup when opening links",
    },
    file: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Remove the 'Potentially Dangerous Download' popup when opening links",
    }
});

export default definePlugin({
    name: "AlwaysTrust",
    description: "Removes the annoying untrusted domain and suspicious file popup",
    tags: ["Utility"],
    authors: [Devs.zt, Devs.Trwy],
    settings
});
