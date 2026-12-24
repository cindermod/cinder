/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's SecretRingToneEnabler (Devs.AndrewDLO, Devs.FieryFlames, Devs.RamziAH).
 *
 * Phoenix picks the incoming call ring natively, a secret one about once in 1000, so the work is in
 * this plugin's native.cpp, Windows and Linux for now. The Halloween and winter rings still win, as with
 * Vencord. Phoenix keeps its pick until it restarts: a change after the first call shows then.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

// Absent where the native side is not built: the plugin then does nothing.
const Native = VencordNative.pluginHelpers.SecretRingToneEnabler as { setRing?(secret: boolean, onlySnow: boolean): boolean; } | undefined;

const settings = definePluginSettings({
    onlySnow: {
        type: OptionType.BOOLEAN,
        description: "Only play the Snow Halation Theme",
        default: false,
        restartNeeded: true
    }
});

export default definePlugin({
    name: "SecretRingToneEnabler",
    description: "Always play the secret version of the discord ringtone (except during special ringtone events)",
    tags: ["Notifications", "Fun"],
    authors: [Devs.AndrewDLO, Devs.FieryFlames, Devs.RamziAH],
    requires: ["hook.SecretRingToneEnabler"],   // its native.cpp does the work
    privacy: [],
    security: [],
    settings,

    start() {
        Native?.setRing?.(true, settings.store.onlySnow === true);
    },

    stop() {
        Native?.setRing?.(false, false);
    },
});
