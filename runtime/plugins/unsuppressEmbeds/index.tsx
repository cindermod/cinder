/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's UnsuppressEmbeds (Devs.rad, Devs.HypedDomi).
 * The message menu gets "Unsuppress Embeds" / "Suppress Embeds"; the change is saved with
 * Discord's API through Phoenix's client (PATCH /channels/:id/messages/:id, as in Vencord).
 * Vencord's EMBED_LINKS check for your own messages is left to Discord, which refuses the
 * change when you may not embed links there.
 */

import { findGroupChildrenByChildId } from "@api/ContextMenu";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { ChannelStore, Menu, PermissionsBits, PermissionStore, RestAPI, showToast, Toasts, UserStore } from "@webpack/common";

const EMBED_SUPPRESSED = 1 << 2;
const logger = new Logger("UnsuppressEmbeds");

export default definePlugin({
    name: "UnsuppressEmbeds",
    authors: [Devs.rad, Devs.HypedDomi],
    privacy: [],
    security: [],
    description: "Allows you to unsuppress embeds in messages",
    tags: ["Chat", "Utility"],

    contextMenus: {
        message(children, { message }) {
            const flags = message?.flags ?? 0;
            const isEmbedSuppressed = (flags & EMBED_SUPPRESSED) !== 0;
            const hasEmbedsInSnapshots = (message?.message_snapshots ?? message?.messageSnapshots ?? [])
                .some(s => s?.message?.embeds?.length);
            if (!isEmbedSuppressed && !message?.embeds?.length && !hasEmbedsInSnapshots) return;

            // Vencord puts the item next to Discord's Delete Message, so it is only there when Delete
            // is: your own message, or Manage Messages in a server. Cinder's list always has "delete".
            const channel = ChannelStore.getChannel(message.channel_id);
            if (channel) {
                const isPrivate = !channel.guild_id;
                const mine = message.author?.id === UserStore.getCurrentUser()?.id;
                if (!mine && (isPrivate || !PermissionStore.can(PermissionsBits.MANAGE_MESSAGES, channel))) return;
                const hasEmbedPerms = isPrivate || PermissionStore.can(PermissionsBits.EMBED_LINKS, channel);
                if (mine && !hasEmbedPerms) return;
            }

            const group = findGroupChildrenByChildId("delete", children) ?? children;
            const at = group.findIndex(i => i?.props?.id === "delete");
            group.splice(at < 1 ? group.length : at - 1, 0, (
                <Menu.MenuItem
                    id="unsuppress-embeds"
                    label={isEmbedSuppressed ? "Unsuppress Embeds" : "Suppress Embeds"}
                    color={isEmbedSuppressed ? undefined : "danger"}
                    icon={isEmbedSuppressed ? "Image" : "EyeSlash"}
                    freshMessageAction
                    action={() =>
                        RestAPI.patch({
                            url: `/channels/${message.channel_id}/messages/${message.id}`,
                            body: { flags: isEmbedSuppressed ? flags & ~EMBED_SUPPRESSED : flags | EMBED_SUPPRESSED }
                        }).catch(e => {
                            logger.error("could not change the embeds of a message:", e);
                            showToast("Could not change the embeds of this message", Toasts.Type.FAILURE);
                        })
                    }
                />
            ));
        }
    }
});
