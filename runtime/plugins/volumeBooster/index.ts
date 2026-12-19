/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's VolumeBooster (Devs.Nuckyz, Devs.sadan).
 *
 * What it does on Phoenix: the User Volume and Stream Volume sliders in the user context menu go
 * up to 200% times the multiplier, as Vencord raises their maxValue on desktop. The sliders are
 * Phoenix's native UI, so the work is in this plugin's native.cpp (Cinder's counterpart of a
 * Vencord plugin's patches); it runs while the plugin is enabled. Vencord's web-only audio patches
 * (Web Audio gain nodes) have no counterpart: Phoenix plays voice through its native engine, as
 * Discord desktop does.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { makeRange, OptionType } from "@utils/types";

const settings = definePluginSettings({
    multiplier: {
        description: "Volume Multiplier",
        type: OptionType.SLIDER,
        markers: makeRange(1, 5, 0.5),
        default: 2,
        stickToMarkers: true,
    }
});

export default definePlugin({
    name: "VolumeBooster",
    authors: [Devs.Nuckyz, Devs.sadan],
    description: "Allows you to set the user and stream volume above the default maximum",
    tags: ["Voice", "Utility"],
    settings,
});
