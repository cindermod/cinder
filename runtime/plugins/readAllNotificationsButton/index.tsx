/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ReadAllNotificationsButton (Devs.kemo).
 *
 * Phoenix has no slot above the server list for Vencord's "Read All" button, so it is an item in the
 * menu of every server, "Read All Notifications (All Servers)". (On macOS, where Cinder can't add to
 * that menu yet, it is in the message menu.) It only runs when clicked. Like Vencord it
 * marks every unread channel in every server read: text, announcement, forum, voice and stage
 * channels you can see, and the threads you have joined, each up to its newest message. Vencord
 * hands those to Discord's client (a BULK_ACK action, which then calls the API); Cinder calls the
 * same API itself (POST /read-states/ack-bulk, 100 channels per request) through Phoenix's client.
 * Unread state comes from Cinder's stores: READY's read states and each channel's newest message,
 * kept current from the gateway (Cinder asks for complete read states at login). Acked channels
 * are marked read in Cinder's stores at once. The result is shown in a notification.
 */

import { hasServerMenus } from "@api/ContextMenu";
import { showNotification } from "@api/Notifications";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { accountCertain, currentLogin } from "cinder/stores";
import { ChannelStore, GuildStore, Menu, PermissionsBits, PermissionStore, ReadStateStore, RestAPI } from "@webpack/common";

const logger = new Logger("ReadAllNotificationsButton");

// Discord's GuildChannelStore SELECTABLE (text, announcement, forum, media) and VOCAL (voice, stage).
const SELECTABLE_OR_VOCAL = new Set([0, 5, 15, 16, 2, 13]);
const THREADS = new Set([10, 11, 12]);
const CHUNK = 100;

type Login = ReturnType<typeof currentLogin>;
let busy: { login: Login; } | undefined;
let revision = 0;

function unreadChannels() {
    const channels: { channel_id: string; message_id: string; read_state_type: number; }[] = [];

    Object.values(GuildStore.getGuilds() as Record<string, any>).forEach(guild => {
        Object.values(ChannelStore.getMutableGuildChannelsForGuild(guild.id) as Record<string, any>).forEach(c => {
            const joinedThread = THREADS.has(c.type) && (c.member != null || ReadStateStore.ackMessageId(c.id) != null);
            if (!SELECTABLE_OR_VOCAL.has(c.type) && !joinedThread) return;
            if (!ReadStateStore.hasUnread(c.id)) return;
            if (!PermissionStore.can(PermissionsBits.VIEW_CHANNEL, c)) return;

            channels.push({
                channel_id: c.id,
                message_id: ReadStateStore.lastMessageId(c.id),
                read_state_type: 0
            });
        });
    });

    return channels;
}

async function onClick(login: Login, version: number) {
    if (!login || currentLogin() !== login || !accountCertain() || version !== revision || busy?.login === login) return;
    const run = busy = { login };
    // A reply from the previous login must neither mark this account's channels read nor start another batch.
    const current = () => busy === run && currentLogin() === login && accountCertain();
    try {
        const channels = unreadChannels();
        if (!channels.length) {
            showNotification({ title: "Read All", body: "No unread server channels" });
            return;
        }

        let done = 0;
        for (let i = 0; i < channels.length; i += CHUNK) {
            if (!current()) return;
            const read_states = channels.slice(i, i + CHUNK);
            try {
                await RestAPI.post({ url: "/read-states/ack-bulk", body: { read_states } });
                if (!current()) return;
                done += read_states.length;
                // Cinder's read states, as if Discord had sent the MESSAGE_ACKs (it may not echo them).
                for (const { channel_id, message_id } of read_states) {
                    const seen = ReadStateStore.ackMessageId(channel_id);
                    if (seen && BigInt(seen) >= BigInt(message_id)) continue;   // already read farther while waiting
                    (globalThis as any).__cinder.storeFeed?.("MESSAGE_ACK", { channel_id, message_id });
                }
            } catch (e: any) {
                if (!current()) return;
                logger.error("ack-bulk failed:", e);
                break;
            }
        }

        if (!current()) return;
        showNotification({
            title: "Read All",
            body: done === channels.length
                ? `Marked ${done} channel${done === 1 ? "" : "s"} as read`
                : `Marked ${done} of ${channels.length} channels as read; the rest failed`,
        });
    } finally {
        if (busy === run) busy = undefined;
    }
}

function addItem(children: any[]) {
    const login = currentLogin(), version = revision;
    children.push(<Menu.MenuItem id="vc-ranb" label="Read All Notifications (All Servers)" icon="DoubleCheckmark"
        freshNavAction freshMessageAction disabled={!accountCertain()} action={() => onClick(login, version)} />);
}

export default definePlugin({
    name: "ReadAllNotificationsButton",
    description: "Mark unread channels in all servers as read from the server menu. If server menus are unavailable, use a message menu.",
    tags: ["Notifications", "Shortcuts"],
    authors: [Devs.kemo],
    privacy: [],
    security: [],

    stop() {
        revision++;
        busy = undefined;
    },

    contextMenus: {
        "guild-context"(children) { addItem(children); },
        message(children) { if (!hasServerMenus()) addItem(children); },
    },
});
