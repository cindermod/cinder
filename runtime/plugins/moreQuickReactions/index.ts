/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's MoreQuickReactions (Devs.iamme).
 *
 * What it does on Phoenix: the bar over a message offers as many of the reactions you use most as
 * the setting says, instead of 3.
 * The list is made in Phoenix's own code, so the work is in this plugin's native.cpp (Cinder's
 * counterpart of a Vencord plugin's patches); it runs while the plugin is enabled. Windows only
 * for now.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

const settings = definePluginSettings({
    reactionCount: {
        description: "Number of reactions (0-42)",
        type: OptionType.NUMBER,
        default: 5,
        min: 0,
        max: 42
    },
});

export default definePlugin({
    name: "MoreQuickReactions",
    description: "Increases the number of reactions available in the Quick React hover menu",
    authors: [Devs.iamme],
    privacy: [],
    security: [],
    tags: ["Emotes", "Reactions", "Customisation", "Shortcuts"],
    settings,
});
