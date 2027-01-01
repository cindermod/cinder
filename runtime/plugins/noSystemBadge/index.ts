/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's NoSystemBadge (Devs.rushii).
 *
 * What it does on Phoenix: no unread count badge on the taskbar button, and the tray icon is the
 * plain one instead of the unread one (Vencord stubs out Discord's setBadge and setSystemTrayIcon).
 * The tray's other icons (in a call, speaking, muted, deafened) stay. Both are Phoenix's native
 * calls, so the work is in this plugin's native.cpp. Turning the plugin on clears a badge that is
 * already shown; the tray icon changes when Phoenix next updates it (when unread, call or mute state
 * changes). Turning it off shows them again at Phoenix's next such change. On Linux the badge is the
 * number the desktop shows on the app's icon (docks and taskbars that know Unity's launcher counts); a
 * number already there goes at Phoenix's next change.
 */

import { Devs, IS_MOBILE } from "@utils/constants";
import definePlugin from "@utils/types";

// Windows only: nowhere else is a badge taken off when the plugin starts.
const Native = VencordNative.pluginHelpers.NoSystemBadge as { clearOverlay?(): void; } | undefined;

export default definePlugin({
    name: "NoSystemBadge",
    description: IS_MOBILE ? "Removes the number on Discord's app icon. A notification can bring it back until you open Discord." : "Disables the taskbar and system tray unread count badge.",
    tags: ["Notifications", "Appearance"],
    authors: [Devs.rushii],
    requires: ["hook.NoSystemBadge"],   // its native.cpp does the work
    privacy: [],
    security: [],

    // For hosts that read choices (phones): the number on the app icon.
    choices: { "app.badge": "none" },

    start() {
        Native?.clearOverlay?.();
    },
});
