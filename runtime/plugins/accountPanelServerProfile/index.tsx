/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cinder port of Vencord's AccountPanelServerProfile (Devs.Nuckyz, Devs.relitrix).
 * As in Vencord, right-click your account panel (bottom left) for "View Server Profile": Phoenix's
 * own profile of you in the server you are in, the way the user menu's "Profile" item opens it.
 * The same item is also in the account popout's "..." menu. Not ported: "Prioritize Server
 * Profile" (it would replace the panel's left click).
 */

import { Devs } from "@utils/constants";
import { getCurrentChannel } from "@utils/discord";
import definePlugin from "@utils/types";
import { ContextMenuApi, Menu, UserStore } from "@webpack/common";
import { accountCertain } from "cinder/stores";
import { addElementContextMenu, removeElementContextMenu } from "cinder/ui";

// Outside a server the item is still there, disabled (Vencord: disabled={getGuildId() == null}).
function viewServerProfileItem() {
    // The user store keeps its last entry until the next login is confirmed.
    if (!accountCertain()) return null;
    const me = UserStore.getCurrentUser();
    const channel = getCurrentChannel();
    const guildId = channel?.guild_id ?? channel?.getGuildId?.();
    if (!me) return null;
    if (!guildId) return <Menu.MenuItem id="vc-ap-view-alternate-popout" label="View Server Profile" icon="UserCircle" disabled action={() => { }} />;
    return (
        <Menu.MenuItem
            id="vc-ap-view-alternate-popout"
            label="View Server Profile"
            icon="UserCircle"
            freshNavAction
            // Run by Cinder inside the click: Phoenix's profile view of you in that server.
            phoenixAction={{ type: "openUserProfile", userId: me.id, guildId, channelId: channel.id }}
            action={() => { }}
        />
    );
}

function openAccountPanelContextMenu(event: any) {
    const item = viewServerProfileItem();
    if (!item) return;
    ContextMenuApi.openContextMenu(event, () => <Menu.Menu navId="vc-ap-server-profile" onClose={() => { }}>{item}</Menu.Menu>);
}

export default definePlugin({
    name: "AccountPanelServerProfile",
    description: "Right click your account panel in the bottom left to view your profile in the current server",
    tags: ["Appearance", "Servers"],
    authors: [Devs.Nuckyz, Devs.relitrix],
    requires: [["slot.account", "menu.user"]],   // either of its two places
    uses: ["menu.element"],   // the menu of the right click
    privacy: [],
    security: [],

    start() { addElementContextMenu("account-panel", openAccountPanelContextMenu); },
    stop() { removeElementContextMenu("account-panel", openAccountPanelContextMenu); },

    contextMenus: {
        "user-profile-actions"(children, { user }) {
            const me = UserStore.getCurrentUser();
            if (!user || !me || user.id !== me.id) return;
            // Cinder's extra copy here (not in Vencord) only shows inside a server.
            const item = viewServerProfileItem();
            if (item && !item.props?.disabled) children.push(item);
        },
    },
});
