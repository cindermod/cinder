/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ValidReply (Devs.newwares).
 *
 * Phoenix draws the reply preview natively, so there is no "Message could not be loaded" text to
 * hover. Instead, a reply whose replied-to message Discord did not send along (the case Discord
 * shows as "could not be loaded") gets a "Load Replied Message" menu item. Clicking it loads that
 * message as Vencord does (GET /channels/:id/messages?around=:id&limit=1, or from the messages
 * Cinder already has), hands Phoenix the reply again with the replied-to message filled in (a local
 * MESSAGE_UPDATE, the way Discord sends replies), and shows the message in a notification. When the
 * message turns out to be deleted, the reply is handed over with the reference marked deleted, as
 * Discord does (Vencord dispatches a MESSAGE_DELETE for it instead).
 */

import { messageLooks } from "@api/MessageLooks";
import { showNotification } from "@api/Notifications";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { ChannelStore, FluxDispatcher, Menu, MessageStore, RestAPI, UserStore } from "@webpack/common";

const MessageType_REPLY = 19;
const fetching = new Map<string, string>();
// On phones the reply stays as Discord sent it and is only drawn with the message it answers: the ids of those.
const looks = messageLooks("ValidReply");
const drawn = new Set<string>();
// Replied-to messages already loaded (null: deleted), so clicking again needs no request.
const resolved = new Map<string, any>();
function remember(id: string, message: any) {
    resolved.set(id, message);
    if (resolved.size > 200) resolved.delete(resolved.keys().next().value!);
}

function show(raw: any, referenced: any) {
    updateReply(raw, referenced);
    showNotification(referenced ? preview(referenced) : { title: "Replied message", body: "The message this replies to was deleted" });
}

// The reply as Discord sent it, if its replied-to message was not sent along.
function unloadedReply(channelId: string, messageId: string) {
    const raw = MessageStore.getRawMessage(channelId, messageId);
    const ref = raw?.message_reference;
    if (!raw || raw.type !== MessageType_REPLY || !ref?.message_id || (ref.type ?? 0) !== 0) return undefined;
    // null means Discord knows it was deleted; only a missing field means it was not loaded.
    if (raw.referenced_message !== undefined || drawn.has(messageId)) return undefined;
    return raw;
}

function updateReply(raw: any, referenced: any) {
    if (looks.here()) {
        drawn.add(raw.id);
        return void looks.set(raw.id, { reply: referenced });
    }
    const guildId = raw.guild_id ?? ChannelStore.getChannel(raw.channel_id)?.guild_id;
    FluxDispatcher.dispatch({
        type: "MESSAGE_UPDATE",
        message: { ...raw, ...(guildId ? { guild_id: guildId } : {}), referenced_message: referenced },
    });
}

function preview(message: any) {
    const author = message.author ? UserStore.getUser(message.author.id) ?? message.author : undefined;
    const name = author ? author.globalName || author.global_name || author.username : "Unknown";
    const text = message.content || (message.attachments?.length ? `[${message.attachments.length} attachment(s)]` : message.embeds?.length ? "[embed]" : "");
    return { title: `Reply to ${name}`, body: text.length > 300 ? text.slice(0, 300) + "…" : text || "(no text)" };
}

async function fetchReply(channelId: string, messageId: string) {
    const raw = unloadedReply(channelId, messageId);
    if (!raw) return;
    const { channel_id: refChannelId = channelId, message_id: refMessageId } = raw.message_reference;

    if (fetching.has(refMessageId)) return;
    fetching.set(refMessageId, refChannelId);

    try {
        if (resolved.has(refMessageId)) return show(raw, resolved.get(refMessageId));
        const cached = MessageStore.getRawMessage(refChannelId, refMessageId);
        if (cached && !MessageStore.getMessage(refChannelId, refMessageId)?.deleted) return show(raw, cached);

        const res = await RestAPI.get({
            url: `/channels/${refChannelId}/messages`,
            query: {
                limit: 1,
                around: refMessageId
            }
        });
        const reply = Array.isArray(res?.body) ? res.body[0] : undefined;
        if (!reply) return;

        const referenced = reply.id === refMessageId ? reply : null;
        remember(refMessageId, referenced);
        show(raw, referenced);
    } catch {
        showNotification({ title: "Replied message", body: "Could not load the message this replies to" });
    } finally {
        fetching.delete(refMessageId);
    }
}

export default definePlugin({
    name: "ValidReply",
    description: 'Fixes "Message could not be loaded" upon hovering over the reply',
    tags: ["Chat", "Utility"],
    authors: [Devs.newwares],
    readsMessages: true,

    stop() {
        resolved.clear();
        drawn.clear();
    },

    contextMenus: {
        message(children, { message }) {
            if (!message?.id || !message.channel_id || !unloadedReply(message.channel_id, message.id)) return;
            children.push(
                <Menu.MenuItem
                    id="vc-validreply"
                    label="Load Replied Message"
                    icon="Quote"
                    action={() => fetchReply(message.channel_id, message.id)}
                />
            );
        },
    },
});
