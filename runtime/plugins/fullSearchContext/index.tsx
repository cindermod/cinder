/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cinder port of Vencord's FullSearchContext (Devs.Ven, Devs.Aria).
 * Vencord swaps a search result's reduced menu for the full message menu. Phoenix builds that
 * menu natively and its stock items cannot be moved over, so Cinder keeps Phoenix's search menu
 * (Pin, Mark Unread, Copy Message Link, Delete, Copy Message ID, Copy Author ID: Copy Author ID,
 * which Vencord adds, is already there) and appends Copy Text and the items plugins add to the message
 * menu (ui/nav_menus.cpp, menu_search_result_build). Plugins that need more than the message's id get
 * what Cinder has seen of the message; results older than what was loaded may only carry the id.
 */

import { migratePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { copyWithToast } from "@utils/discord";
import definePlugin from "@utils/types";
import { Menu } from "@webpack/common";
import { accountCertain, currentLogin } from "cinder/stores";

// Keep only the address and login. Resolve the text again on click so an
// edit, deletion or switch while the menu is open cannot copy the old text.
function copyResult(id: string, channel: string) {
    const login = currentLogin();
    return () => {
        if (!accountCertain() || currentLogin() !== login) return;
        const message = (globalThis as any).__cinder.findMessage?.(id);
        if (message?.channel_id === channel && !message.deleted && message.content) copyWithToast(message.content);
    };
}

migratePluginSettings("FullSearchContext", "SearchReply");
export default definePlugin({
    name: "FullSearchContext",
    description: "Add plugin actions to search results and Copy Text when the message text is available.",
    tags: ["Utility"],
    authors: [Devs.Ven, Devs.Aria],
    privacy: [],
    security: [],

    contextMenus: {
        // Discord's own Copy Text, which its search menu leaves out.
        "search-result"(children, { message }) {
            if (!message?.content || message.deleted || !message.id || !message.channel_id || !accountCertain()) return;
            children.push(<Menu.MenuItem id="copy-text" label="Copy Text" icon="Copy" action={copyResult(message.id, message.channel_id)} />);
        },
    },
});
