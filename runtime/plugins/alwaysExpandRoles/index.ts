/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Equicord's AlwaysExpandRoles (Devs.surgedevs).
 *
 * What it does on Phoenix: profile role lists start expanded, with a working "Collapse Roles"
 * button.
 * The drawing happens in Phoenix's native UI, so the work is in this plugin's native.cpp (Cinder's
 * counterpart of a Vencord plugin's patches); it runs while the plugin is enabled.
 */

import { migratePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

migratePluginSettings("AlwaysExpandRoles", "ShowAllRoles");
export default definePlugin({
    name: "AlwaysExpandRoles",
    description: "Always expands the role list in profile popouts",
    authors: [Devs.surgedevs],
    privacy: [],
    security: [],
    tags: ["Appearance", "Roles"],
});
