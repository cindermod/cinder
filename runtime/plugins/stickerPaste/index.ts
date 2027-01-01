/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's StickerPaste (Devs.ImBanana).
 *
 * Vencord patches Discord's "attach this sticker or send it now?" check; here Cinder's
 * stickerToDraft hook answers the same check in Phoenix (ui/composer_sticker.cpp, Windows only for
 * now). Where the hook is not there the sticker is sent at once, as without the plugin.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    name: "StickerPaste",
    description: "Makes picking a sticker in the sticker picker insert it into the chatbox instead of instantly sending. On Cinder: only on Windows with Discord 2.0.101989, 2.0.102170, 2.0.102335 or 2.0.102344. On other builds, or when the client is busy, the sticker is still sent at once.",
    tags: ["Emotes", "Chat"],
    authors: [Devs.ImBanana],
    privacy: [],
    security: [],

    stickerToDraft: () => true,
});
