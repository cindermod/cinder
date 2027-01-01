/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Equicord's CharacterCounter (Devs.thororen, Devs.creations).
 *
 * Shows count/limit from the empty draft onward. Phoenix lays the counter out in a separate
 * row, so adding it only after the first character would shift every visible message.
 * The drawing happens in Phoenix's native UI, so the work is in this plugin's native.cpp (Cinder's
 * counterpart of a Vencord plugin's patches); it runs while the plugin is enabled.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

const settings = definePluginSettings({
    colorEffects: {
        type: OptionType.BOOLEAN,
        description: "Enable yellow/red colouring as you get closer to the character limit",
        default: true,
    }
});

export default definePlugin({
    name: "CharacterCounter",
    description: "Adds a character counter to the chat input",
    authors: [Devs.thororen, Devs.creations],
    privacy: [],
    security: [],
    tags: ["Utility"],
    settings,

    // For hosts that ask for it as a value: phones. On desktop native.cpp does it.
    choices: { "composer.counter": "always" },
});
