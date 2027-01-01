/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's oneko (Devs.Ven, Devs.adryd). Vencord's runs adryd's oneko.js, which puts
 * a cat on the page. Discord has no page here, so on Windows the cat walks in a small window of Cinder's
 * own above Discord's, only there while Discord is in front, and on Linux it is drawn into Discord's window
 * (native.cpp). By the rules and with the pictures of oneko.js (cat.h, sheet.h). Not on macOS yet.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

// Without show where the native side is not built: macOS.
const Native = VencordNative.pluginHelpers.oneko as { show?(on: boolean): boolean; } | undefined;

export default definePlugin({
    name: "oneko",
    description: Native?.show ? "cat follow mouse (real)" : "cat follow mouse (real). Not on macOS yet.",
    tags: ["Fun", "Appearance"],
    authors: [Devs.Ven, Devs.adryd],
    privacy: [],
    security: [],
    requires: ["hook.oneko"],

    start() {
        if (!Native?.show) console.warn("[oneko] not on macOS yet");
        else if (Native.show(true) !== true) console.warn("[oneko] there is no place for the cat. Turn oneko off and on to try again");
    },
    stop() {
        Native?.show?.(false);
    },
});
