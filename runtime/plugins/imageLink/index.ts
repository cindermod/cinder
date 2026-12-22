/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ImageLink (Devs.Kyuuhachi, Devs.Sqaaakoi).
 *
 * What it does on Phoenix: a message whose text is only the link to its image or gif keeps that
 * link shown above the image (Discord hides it; Vencord makes Discord's
 * `SimpleEmbedTypes.has(embed.type) && isEmbedInline(embed)` false). Phoenix's own copy of that
 * check is native code, so the work is in this plugin's native.cpp (Cinder's counterpart of a
 * Vencord plugin's patches); it runs while the plugin is enabled. Windows only for now.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    name: "ImageLink",
    description: "Never hide image links in messages, even if it's the only content",
    tags: ["Media", "Appearance"],
    authors: [Devs.Kyuuhachi, Devs.Sqaaakoi],

    // For hosts that ask for it as a value: phones (docs/host-contract.md, "Choices"). On desktop native.cpp does it.
    choices: { "messages.imageLink": "show" },
});
