/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's DisableCallIdle (Devs.Nuckyz).
 *
 * Phoenix leaves an idle DM call by itself unless its "camp in DM" experiment says to stay; while
 * this plugin is on, native.cpp makes Phoenix's check take that answer. Windows and Linux for now.
 * Not yet on Cinder: Vencord's other half, no move to a server's AFK channel when you go idle
 * (where Phoenix does that, if it does, is not located).
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

// Absent where the native side is not built: the plugin then does nothing.
const Native = VencordNative.pluginHelpers.DisableCallIdle as { setCamp?(on: boolean): boolean; } | undefined;

export default definePlugin({
    name: "DisableCallIdle",
    // Vencord's also says "and being moved to an AFK voice channel": not on Cinder yet (see above).
    description: "Disables automatically getting kicked from a DM voice call after 3 minutes.",
    tags: ["Voice", "Utility"],
    authors: [Devs.Nuckyz],
    requires: ["hook.DisableCallIdle"],   // its native.cpp does the work
    privacy: [],
    security: [],

    // For hosts that read choices (phones).
    choices: { "calls.idle": "stay" },

    start() {
        Native?.setCamp?.(true);
    },

    stop() {
        Native?.setCamp?.(false);
    },
});
