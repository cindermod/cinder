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
 * changes). Turning it off shows them again at Phoenix's next such change. Windows only for now.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

// Absent where the native side is not built (macOS): the plugin then does nothing.
const Native = VencordNative.pluginHelpers.NoSystemBadge as { clearOverlay?(): boolean; } | undefined;

export default definePlugin({
    name: "NoSystemBadge",
    description: "Disables the taskbar and system tray unread count badge.",
    tags: ["Notifications", "Appearance"],
    authors: [Devs.rushii],

    start() {
        Native?.clearOverlay?.();
    },
});
