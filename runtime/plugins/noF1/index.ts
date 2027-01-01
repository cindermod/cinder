/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    name: "NoF1",
    description: "Disables F1 help bind.",
    tags: ["Utility"],
    authors: [Devs.Cyn],
    privacy: [],
    security: [],

    // Phoenix never receives a registered shortcut. A click on Help still opens the link.
    keybinds: [{ key: "F1" }],
});
