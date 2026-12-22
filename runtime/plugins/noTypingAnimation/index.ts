/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's NoTypingAnimation (Devs.AutumnVN).
 *
 * What it does on Phoenix: the typing indicator's three dots stay still instead of pulsing (Vencord
 * forces the dots' `focused` to false so Discord does not animate them; on Phoenix the dots' call
 * to the animation driver is told there is no animation).
 * The drawing happens in Phoenix's native UI, so the work is in this plugin's native.cpp (Cinder's
 * counterpart of a Vencord plugin's patches); it runs while the plugin is enabled. Windows only
 * for now.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    name: "NoTypingAnimation",
    authors: [Devs.AutumnVN],
    description: "Disables the CPU-intensive typing dots animation",
    tags: ["Appearance"],

    // For hosts that ask for it as a value: phones (docs/host-contract.md, "Choices"). On desktop native.cpp does it.
    choices: { "typing.dots": "still" },
});
