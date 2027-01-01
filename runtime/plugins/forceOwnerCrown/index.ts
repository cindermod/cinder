/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ForceOwnerCrown (Devs.D3SOX, Devs.Nickyux).
 *
 * Like Vencord's, this plugin is only a switch for a patch: the owner crown next to the server
 * owner in the member list even when Phoenix hides it (checked live: a hoisted Administrator role
 * hides it). Cinder's native member list row hook (ui/member_row.cpp, shared with the
 * MemberListDecorators API) applies it while the plugin is enabled.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

// The list keeps the rows it has until it is told.
const redraw = () => (globalThis as any).__native.decorationsChanged?.();

export default definePlugin({
    name: "ForceOwnerCrown",
    description: "Force the owner crown next to usernames even if the server is large.",
    authors: [Devs.D3SOX, Devs.Nickyux],
    privacy: [],
    security: [],
    requires: ["text.memberRow"],
    tags: ["Roles", "Appearance", "Servers"],
    start: redraw,
    stop: redraw,
});
