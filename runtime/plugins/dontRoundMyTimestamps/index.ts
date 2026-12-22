/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's DontRoundMyTimestamps (Devs.Lexi).
 *
 * What it does on Phoenix: relative timestamps round down (Vencord sets
 * moment.relativeTimeRounding(Math.floor); Phoenix's relative time is native).
 * The drawing happens in Phoenix's native UI, so the work is in this plugin's native.cpp (Cinder's
 * counterpart of a Vencord plugin's patches); it runs while the plugin is enabled.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    name: "DontRoundMyTimestamps",
    description: "Always rounds relative timestamps down, so 7.6y becomes 7y instead of 8y",
    authors: [Devs.Lexi],
    tags: ["Appearance", "Utility"],

    // For hosts that ask for it as a value: phones (docs/host-contract.md, "Choices"). On desktop native.cpp does it.
    choices: { "time.rounding": "down" },
});
