/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's BetterGifPicker (Devs.Samwich).
 *
 * What it does on Phoenix: the GIF picker opens on your favourite GIFs instead of the category
 * tiles, as if the Favorites tile had been clicked. "Back" still shows the tiles, and a picker
 * opened with a search keeps it.
 * The picker is Phoenix's native UI, so the work is in this plugin's native.cpp (Cinder's
 * counterpart of a Vencord plugin's patches); it runs while the plugin is enabled. Windows and Linux.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    name: "BetterGifPicker",
    description: "Makes the gif picker open the favourite category by default",
    authors: [Devs.Samwich],
    privacy: [],
    security: [],
    tags: ["Emotes", "Customisation"],

    // For hosts that ask for it as a value: phones. On desktop native.cpp does it.
    choices: { "gifs.startPage": "favorites" },
});
