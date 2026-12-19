/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ColorSighted (Devs.lewisakura).
 *
 * What it does on Phoenix: the status dots on avatars are all plain circles in their status colour,
 * as before Discord's colourblind-friendly shapes. Vencord swaps the idle, dnd, streaming and
 * offline masks for the online one; Phoenix draws those four from its embedded icons
 * mana/status-*.svg in the status colour, so this plugin's native.cpp reads each as
 * mana/status-online.svg (core/asset_overrides.h). Not covered: Vencord's second patch, the
 * mobile phone shape: Phoenix draws that one from a shape of its own, not one of these icons.
 * The overrides are set when Discord starts (before its first frame), so turning the plugin on or
 * off shows after a restart, as Vencord's patches do.
 * Windows only for now.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    name: "ColorSighted",
    description: "Removes the colorblind-friendly icons from statuses, just like 2015-2017 Discord",
    authors: [Devs.lewisakura],
    tags: ["Appearance", "Accessibility"],
});
