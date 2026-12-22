/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's oneko (Devs.Ven, Devs.adryd). Vencord's runs adryd's oneko.js, which puts
 * a cat on the page. Discord has no page here, so the cat walks in a small window of Cinder's own above
 * Discord's (native.cpp), by the rules and with the pictures of oneko.js (cat.h, sheet.h). It is only
 * there while Discord is in front. Windows only for now.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

// Absent where the native side is not built.
const Native = VencordNative.pluginHelpers.oneko as { show?(on: boolean): boolean; } | undefined;

export default definePlugin({
    name: "oneko",
    description: "cat follow mouse (real)",
    tags: ["Fun", "Appearance"],
    authors: [Devs.Ven, Devs.adryd],
    requires: ["hook.oneko"],

    start() {
        if (Native?.show?.(true) !== true) console.warn("[oneko] no cat on this system yet");
    },
    stop() {
        Native?.show?.(false);
    },
});
