/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's NoF1 (Devs.Cyn). Phoenix opens Discord's help center when F1 is
 * pressed; this drops that link when F1 was pressed just before, so clicking Help still works.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

const VK_F1 = 0x70;

export default definePlugin({
    name: "NoF1",
    description: "Disables F1 help bind.",
    tags: ["Utility"],
    authors: [Devs.Cyn],
    privacy: [],
    security: [],

    onOpenLink(url: string) {
        if (/^https:\/\/(support|help)\.discord\.com([/?#]|$)/i.test(url) && globalThis.__native.keyPressedWithin(VK_F1, 1500)) return false;
    },
});
