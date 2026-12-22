/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's FavoriteEmojiFirst (Devs.Aria, Devs.Ven).
 *
 * What it does on Phoenix: your favourite emoji first in the ":" autocomplete; the favourites come
 * from Cinder's EmojiStore.
 * The drawing happens in Phoenix's native UI, so the work is in this plugin's native.cpp (Cinder's
 * counterpart of a Vencord plugin's patches); it runs while the plugin is enabled.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    name: "FavoriteEmojiFirst",
    description: "Puts your favorite emoji first in the emoji autocomplete.",
    authors: [Devs.Aria, Devs.Ven],
    tags: ["Emotes", "Customisation"],

    // For hosts that ask for it as a value: phones (docs/host-contract.md, "Choices"). On desktop native.cpp does it.
    choices: { "emojis.first": "favorites" },
});
