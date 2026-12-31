/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Adapted for Cinder on 2026-12-22 from https://github.com/Equicord/Equicord/blob/4e5130f1115b5b33e135661d0795100fb3fe3418/src/equicordplugins/copyUserMention/index.tsx
import type { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { copyToClipboard } from "@utils/clipboard";
import definePlugin from "@utils/types";
import type { User } from "@vencord/discord-types";
import { Menu } from "@webpack/common";

interface UserContextProps {
    user?: User;
}

const UserContextMenuPatch: NavContextMenuPatchCallback = (children, { user }: UserContextProps) => {
    if (!user?.id) return;

    children.push(
        <Menu.MenuItem
            id="vc-copy-user-mention"
            label="Copy User Mention"
            freshNavAction action={() => copyToClipboard(`<@${user.id}>`)}
            icon="Copy"
        />
    );
};

export default definePlugin({
    name: "CopyUserMention",
    authors: [
        { name: "Cortex", id: 913205935319691335n },
        { name: "castdrian", id: 224617799434108928n }
    ],
    privacy: [],
    security: [],
    requires: ["clipboard"],
    description: "Adds a button to copy user's mention on the user context menu, works best with ValidUser.",
    tags: ["Chat", "Utility"],
    contextMenus: {
        "user-context": UserContextMenuPatch
    }
});
