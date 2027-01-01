/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's CopyUserURLs (Devs.castdrian).
 * "Copy User URL" at the end of the user menu (members, avatars, DM list), copying
 * `<https://discord.com/users/ID>` as Vencord does. The icon is Phoenix's own Link icon, the one
 * Vencord's LinkIcon draws.
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { copyToClipboard } from "@utils/clipboard";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import type { Channel, User } from "@vencord/discord-types";
import { Menu } from "@webpack/common";

interface UserContextProps {
    channel: Channel;
    guildId?: string;
    user: User;
}

const UserContextMenuPatch: NavContextMenuPatchCallback = (children, { user }: UserContextProps) => {
    if (!user) return;

    children.push(
        <Menu.MenuItem
            id="vc-copy-user-url"
            label="Copy User URL"
            freshNavAction action={() => copyToClipboard(`<https://discord.com/users/${user.id}>`)}
            icon="Link"
        />
    );
};

export default definePlugin({
    name: "CopyUserURLs",
    authors: [Devs.castdrian],
    privacy: [],
    security: [],
    description: "Adds a 'Copy User URL' option to the user context menu.",
    tags: ["Utility", "Friends"],
    contextMenus: {
        "user-context": UserContextMenuPatch
    }
});
