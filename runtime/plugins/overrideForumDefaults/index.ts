/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's OverrideForumDefaults (Devs.Inbestigator).
 *
 * As Vencord: a forum's default layout and sort order are the ones picked here instead of the
 * server's, for every forum (media channels too, as Vencord's patch returns before Discord forces
 * them to gallery). Changing a forum's layout or sort order in its "Sort & View" menu still works,
 * and the server's own settings are left as they are (Phoenix's channel settings page reads the
 * channel's fields, not the getters this changes).
 * Phoenix draws forums natively, so the work is in this plugin's native.cpp: it answers Phoenix's
 * two default getters (web's getDefaultLayout / getDefaultSortOrder) with these settings while
 * the plugin is on. Windows and Linux so far.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

// native.cpp reads these keys and values (and Vencord's defaults when they are unset).
const settings = definePluginSettings({
    defaultLayout: {
        type: OptionType.SELECT,
        options: [
            { label: "List", value: 1, default: true },
            { label: "Gallery", value: 2 }
        ],
        description: "Which layout to use as default"
    },
    defaultSortOrder: {
        type: OptionType.SELECT,
        options: [
            { label: "Recently Active", value: 0, default: true },
            { label: "Date Posted", value: 1 }
        ],
        description: "Which sort order to use as default"
    }
});

export default definePlugin({
    name: "OverrideForumDefaults",
    description: "Allows you to override default forum layout/sort order. you can still change it on a per-channel basis",
    tags: ["Servers", "Organisation", "Customisation"],
    authors: [Devs.Inbestigator],
    privacy: [],
    security: [],

    getLayout: () => settings.store.defaultLayout,
    getSortOrder: () => settings.store.defaultSortOrder,

    settings,

    // For hosts that ask for it as a value: phones. On desktop native.cpp does it.
    choices: {
        "forums.layout": () => settings.store.defaultLayout === 2 ? "gallery" : "list",
        "forums.order": () => settings.store.defaultSortOrder === 1 ? "created" : "activity",
    },
});
