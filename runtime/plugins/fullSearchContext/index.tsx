/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cinder port of Vencord's FullSearchContext (Devs.Ven, Devs.Aria).
 * Vencord swaps a search result's reduced menu for the full message menu. Phoenix builds that
 * menu natively and its stock items cannot be moved over, so Cinder keeps Phoenix's search menu
 * (Pin, Mark Unread, Copy Message Link, Delete, Copy Message ID, Copy Author ID: Copy Author ID,
 * which Vencord adds, is already there) and adds to it (ui/nav_menus.cpp, menu_search_result_build)
 *   - Reply, Edit Message and Copy Text. Phoenix replies and edits in the chat only, so those two
 *     open the message there first;
 *   - the items plugins add to the message menu.
 * Not there: reactions, Forward and Create Thread, which are Phoenix's own windows.
 * All of it needs what Cinder has seen of the message: search answers are kept (cinder/stores).
 */

import { isPluginEnabled, plugins } from "@api/PluginManager";
import { Devs } from "@utils/constants";
import { copyWithToast } from "@utils/discord";
import definePlugin from "@utils/types";
import { MessageFlags } from "@vencord/discord-types/enums";
import { Menu, MessageTypeSets, PermissionsBits, PermissionStore, showToast, Toasts, UserStore } from "@webpack/common";
import { cancelJump, canStart, jumpThen } from "cinder/jump";

const DEFAULT = 0, REPLY = 19, FORWARD = 1;   // message types; a message reference's type

function canSend(channel: any) {
    if (!channel?.guild_id) return channel?.type === 1 || channel?.type === 3;
    return PermissionStore.can(channel.isThread?.() ? PermissionsBits.SEND_MESSAGES_IN_THREADS : PermissionsBits.SEND_MESSAGES, channel);
}

const canReply = (message: any, channel: any) => MessageTypeSets.REPLYABLE.has(message.type) && canSend(channel);
const canEdit = (message: any) => message.author.id === UserStore.getCurrentUser()?.id
    && (message.type === DEFAULT || message.type === REPLY) && message.message_reference?.type !== FORWARD;

// As Phoenix's own Reply without Shift, and as NoReplyMention says when it is on.
const pings = (message: any) => !isPluginEnabled("NoReplyMention") || (plugins as any).NoReplyMention.shouldMention(message, false);

const start = (cmd: "reply" | "edit", message: any) => jumpThen(message.channel_id, message.id, {
    cmd,
    mention: cmd === "reply" && pings(message),
    onFail: () => showToast(`Couldn't open the message to ${cmd === "edit" ? "edit it" : "reply"}`, Toasts.Type.FAILURE),
});

export default definePlugin({
    name: "FullSearchContext",
    description: "Makes the message context menu in message search results have all options you'd expect",
    tags: ["Utility"],
    authors: [Devs.Ven, Devs.Aria],
    privacy: [],
    security: [],

    contextMenus: {
        "search-result"(children: any[], { message, channel }: any) {
            // Cinder may know no more of the message than its id.
            const usable = message?.author?.id && !message.deleted && !((message.flags ?? 0) & MessageFlags.EPHEMERAL);
            if (usable && canStart()) {
                if (canReply(message, channel))
                    children.push(<Menu.MenuItem id="vc-fsc-reply" label="Reply" icon="ArrowAngleLeftUp" action={() => start("reply", message)} />);
                if (canEdit(message))
                    children.push(<Menu.MenuItem id="vc-fsc-edit" label="Edit Message" icon="Pencil" action={() => start("edit", message)} />);
            }
            if (message?.content)
                children.push(<Menu.MenuItem id="copy-text" label="Copy Text" icon="Copy" action={() => copyWithToast(message.content)} />);
        },
    },

    stop: cancelJump,
});
