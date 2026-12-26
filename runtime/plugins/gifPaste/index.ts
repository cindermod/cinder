/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's GifPaste (Devs.Ven).
 *
 * What it does on Phoenix: picking a GIF in the chat box's GIF picker puts its link in the
 * message box (after a space, if needed) instead of sending it, as Shift+click does without the
 * plugin. Vencord's patch makes the picker's Shift test always true; Cinder does the same in
 * Phoenix's native handler, in this plugin's native.cpp. It runs while the plugin is enabled.
 * Windows and Linux.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    name: "GifPaste",
    description: "Makes picking a gif in the gif picker insert a link into the chatbox instead of instantly sending it",
    tags: ["Media", "Chat"],
    authors: [Devs.Ven],
    privacy: [],
    security: [],

    // For hosts that ask for it as a value: phones. On desktop native.cpp does it.
    choices: { "gifs.tap": "insert" },
});
