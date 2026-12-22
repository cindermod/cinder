/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's BetterRoleContext (Devs.Ven, Devs.goodbee, Devs.Nuckyz).
 * Items go in Phoenix's role menu (right-click a role in a profile), which Cinder exposes as
 * "dev-context" with { id }, as Vencord does. Not ported: "Edit Role" (Cinder cannot open server
 * settings at a role yet), "View Role Members" (a popout, not a menu item) and the role menu on the
 * member list's role headers (Phoenix has none). The menu takes additions only, so the items go after
 * "Copy Role ID".
 * Like on Vencord, the role menu only exists with Developer Mode on (checked: no menu without it).
 * Vencord turns it on in start(); Cinder cannot change that setting yet, so it is left to the user.
 */

import { definePluginSettings } from "@api/Settings";
import { copyToClipboard } from "@utils/clipboard";
import { Devs } from "@utils/constants";
import { getCurrentGuild, openImageModal } from "@utils/discord";
import definePlugin, { OptionType } from "@utils/types";
import { GuildRoleStore, Menu } from "@webpack/common";

const settings = definePluginSettings({
    roleIconFileFormat: {
        type: OptionType.SELECT,
        description: "File format to use when viewing role icons",
        options: [
            { label: "png", value: "png", default: true },
            { label: "webp", value: "webp" },
            { label: "jpg", value: "jpg" }
        ]
    }
});

export function buildExtraRoleContextMenuItems(role: any) {
    if (!role) return [];
    return [
        role.colorString && (
            <Menu.MenuItem
                key="vc-copy-role-color"
                id="vc-copy-role-color"
                label="Copy Role Color"
                action={() => copyToClipboard(role.colorString!)}
                icon="PaintPalette"
            />
        ),
        role.icon && (
            <Menu.MenuItem
                key="vc-view-role-icon"
                id="vc-view-role-icon"
                label="View Role Icon"
                action={() => {
                    openImageModal({
                        url: `https://cdn.discordapp.com/role-icons/${role.id}/${role.icon}.${settings.store.roleIconFileFormat}`,
                        height: 128,
                        width: 128
                    });
                }}
                icon="Image"
            />
        )
    ].filter(Boolean);
}

export default definePlugin({
    name: "BetterRoleContext",
    description: "Adds options to copy role color / edit role / view role icon when right clicking roles in the user profile",
    requires: ["gateway.servers"],
    tags: ["Roles", "Utility"],
    authors: [Devs.Ven, Devs.goodbee, Devs.Nuckyz],
    settings,

    contextMenus: {
        "dev-context"(children, { id }: { id: string; }) {
            const guild = getCurrentGuild();
            if (!guild) return;

            const role = GuildRoleStore.getRole(guild.id, id);
            if (!role) return;

            children.push(...buildExtraRoleContextMenuItems(role));
        }
    }
});
