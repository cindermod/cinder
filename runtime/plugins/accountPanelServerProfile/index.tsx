/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cinder port of Vencord's AccountPanelServerProfile (Devs.Nuckyz, Devs.relitrix).
 * Vencord adds a right-click menu to the account panel. Phoenix's account panel has no menu, but
 * the popout it opens has a "..." menu (Share Profile, Copy User Info): "View Server Profile" goes
 * there, and opens Phoenix's own profile of you in the server you are in, the way the user
 * menu's "Profile" item does in a server.
 */

import { Devs } from "@utils/constants";
import { getCurrentChannel } from "@utils/discord";
import definePlugin from "@utils/types";
import { Menu, UserStore } from "@webpack/common";

export default definePlugin({
    name: "AccountPanelServerProfile",
    description: "View your profile in the current server from your account panel's popout (its ... menu)",
    tags: ["Appearance", "Servers"],
    authors: [Devs.Nuckyz, Devs.relitrix],

    contextMenus: {
        "user-profile-actions"(children, { user }) {
            const me = UserStore.getCurrentUser();
            if (!user || !me || user.id !== me.id) return;
            const channel = getCurrentChannel();
            const guildId = channel?.guild_id ?? channel?.getGuildId?.();
            if (!guildId) return;
            children.push(
                <Menu.MenuItem
                    id="vc-ap-view-alternate-popout"
                    label="View Server Profile"
                    // Run by Cinder inside the click: Phoenix's profile view of this user in that server.
                    phoenixAction={{ type: "openUserProfile", userId: me.id, guildId, channelId: channel.id }}
                    action={() => { }}
                />
            );
        },
    },
});
