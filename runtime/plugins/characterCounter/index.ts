/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Equicord's CharacterCounter (Devs.thororen, Devs.creations).
 *
 * What it does on Phoenix: "123/2000" in the chat input while the draft is not empty; native
 * because it runs on every keystroke.
 * The drawing happens in Phoenix's native UI, so the work is in this plugin's native.cpp (Cinder's
 * counterpart of a Vencord plugin's patches); it runs while the plugin is enabled.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    name: "CharacterCounter",
    description: "Adds a character counter to the chat input",
    authors: [Devs.thororen, Devs.creations],
    tags: ["Utility"],

    // For hosts that ask for it as a value: phones (docs/host-contract.md, "Choices"). On desktop native.cpp does it.
    choices: { "composer.counter": "always" },
});
