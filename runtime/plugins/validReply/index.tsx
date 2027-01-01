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

import { showNotification } from "@api/Notifications";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import type { MessageReference } from "@vencord/discord-types";
import { graphemePrefix } from "cinder/graphemes";
import { hideSpoilers } from "cinder/markdown";
import { accountCertain, currentLogin } from "cinder/stores";
import { ChannelStore, FluxDispatcher, Menu, MessageStore, RestAPI, UserStore } from "@webpack/common";

const MessageType_REPLY = 19;
type Login = ReturnType<typeof currentLogin>;
let revision = 0;
let cacheLogin: Login = null;
const fetching = new Map<string, object>();
// Replied-to messages already loaded (null: deleted), so clicking again needs no request.
const resolved = new Map<string, any>();
function forget(id: string) {
    resolved.delete(id);
    fetching.delete(id);
}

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
    if (MessageStore.getMessage(channelId, messageId)?.deleted) return undefined;
    const raw = MessageStore.getRawMessage(channelId, messageId);
    const ref = raw?.message_reference;
    if (!raw || raw.type !== MessageType_REPLY || !ref?.message_id || (ref.type ?? 0) !== 0) return undefined;
    // null means Discord knows it was deleted; only a missing field means it was not loaded.
    if (raw.referenced_message !== undefined) return undefined;
    return raw;
}

function updateReply(raw: any, referenced: any) {
    const guildId = raw.guild_id ?? ChannelStore.getChannel(raw.channel_id)?.guild_id;
    FluxDispatcher.dispatch({
        type: "MESSAGE_UPDATE",
        message: { ...raw, ...(guildId ? { guild_id: guildId } : {}), referenced_message: referenced },
    });
}

function preview(message: any) {
    const author = message.author ? UserStore.getUser(message.author.id) ?? message.author : undefined;
    const name = author ? author.globalName || author.global_name || author.username : "Unknown";
    const text = hideSpoilers(message.content || "", "[spoiler]") || (message.attachments?.length ? `[${message.attachments.length} attachment(s)]` : message.embeds?.length ? "[embed]" : "");
    return { title: `Reply to ${name}`, body: text.length > 300 ? graphemePrefix(text, 300) + "…" : text || "(no text)" };
}

async function fetchReply(channelId: string, messageId: string, ref: MessageReference, login: Login, version: number) {
    if (!login || login !== currentLogin() || !accountCertain() || version !== revision) return;
    const raw = unloadedReply(channelId, messageId);
    if (!raw) return;
    const { channel_id: refChannelId = channelId, message_id: refMessageId } = raw.message_reference;

    if (ref.message_id !== refMessageId || (ref.channel_id ?? channelId) !== refChannelId) return;
    if (cacheLogin !== login) {
        resolved.clear();
        fetching.clear();
        cacheLogin = login;
    }
    const cached = () => MessageStore.getMessage(refChannelId, refMessageId)?.deleted
        ? null : MessageStore.getRawMessage(refChannelId, refMessageId);
    const known = cached();
    if (known !== undefined) return show(raw, known);
    if (resolved.has(refMessageId)) return show(raw, resolved.get(refMessageId));
    if (fetching.has(refMessageId)) return;
    const request = {};
    fetching.set(refMessageId, request);

    // Keep edits to the reply. Drop the result entirely if its reference changed,
    // someone filled it in, either message disappeared or the login changed.
    const currentReply = () => {
        if (fetching.get(refMessageId) !== request || login !== currentLogin() || !accountCertain()) return;
        const latest = unloadedReply(channelId, messageId);
        const ref = latest?.message_reference;
        if (ref?.message_id === refMessageId && (ref.channel_id ?? channelId) === refChannelId) return latest;
    };
    try {
        const res = await RestAPI.get({
            url: `/channels/${refChannelId}/messages`,
            query: { limit: 1, around: refMessageId }
        });
        const latest = currentReply();
        if (!latest) return;
        const fresh = cached();
        if (fresh !== undefined) return show(latest, fresh);
        const reply = Array.isArray(res?.body) ? res.body[0] : undefined;
        if (!reply?.id || reply.channel_id !== refChannelId) return;
        const referenced = reply.id === refMessageId ? reply : null;
        remember(refMessageId, referenced);
        show(latest, referenced);
    } catch {
        if (currentReply()) showNotification({ title: "Replied message", body: "Could not load the message this replies to" });
    } finally {
        if (fetching.get(refMessageId) === request) fetching.delete(refMessageId);
    }
}

export default definePlugin({
    name: "ValidReply",
    description: "Choose Load Replied Message in the message menu to fetch a missing reply preview.",
    tags: ["Chat", "Utility"],
    authors: [Devs.newwares],
    privacy: [],
    security: [],
    requires: ["gateway.inject"],

    flux: {
        MESSAGE_UPDATE({ message }: any) { if (message?.id) forget(message.id); },
        MESSAGE_DELETE({ id }: any) { forget(id); },
        MESSAGE_DELETE_BULK({ ids }: any) { for (const id of ids ?? []) forget(id); },
    },

    stop() {
        revision++;
        cacheLogin = null;
        fetching.clear();
        resolved.clear();
    },

    contextMenus: {
        message(children, { message }) {
            const login = currentLogin(), version = revision;
            if (!login || !accountCertain() || !message?.id || !message.channel_id) return;
            const channelId = message.channel_id, messageId = message.id;
            const ref = unloadedReply(channelId, messageId)?.message_reference;
            if (!ref) return;
            children.push(
                <Menu.MenuItem
                    id="vc-validreply"
                    label="Load Replied Message"
                    icon="Quote"
                    freshMessageAction
                    action={() => fetchReply(channelId, messageId, ref, login, version)}
                />
            );
        },
    },
});
