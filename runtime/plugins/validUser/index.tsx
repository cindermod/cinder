/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ValidUser (Devs.Ven, Devs.Dolfies).
 *
 * Phoenix renders mentions natively, so there is no mention to hover. Instead, a message that
 * mentions users Cinder does not know (not in the message's mentions and never seen, e.g. a bot
 * message whose pings were suppressed, or a mention in an embed) gets a "Fix Unknown Mentions"
 * menu item. Clicking it loads those users (GET /users/:id, one at a time with a short pause, as
 * Vencord's queue does), shows who they are in a notification, and hands Phoenix the message again
 * with the loaded users in its mentions (a local MESSAGE_UPDATE, as Discord sends mentioned users),
 * so Phoenix can show their names. Vencord puts the users into Discord's user store instead; the
 * gateway's USER_UPDATE event is only for your own account, so Cinder does not send that.
 */

import { messageLooks } from "@api/MessageLooks";
import { showNotification } from "@api/Notifications";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import { sleep } from "@utils/misc";
import definePlugin from "@utils/types";
import { ChannelStore, FluxDispatcher, Menu, MessageStore, UserStore, UserUtils } from "@webpack/common";

const logger = new Logger("ValidUser");
// On phones the message stays as Discord sent it and is only drawn with the names: message id -> the users.
const looks = messageLooks("ValidUser");
const drawn = new Map<string, any[]>();
const MENTION = /<@!?(\d+)>/g;

function mentionedIds(msg: any) {
    const texts = [msg.content ?? ""];
    for (const e of Array.isArray(msg.embeds) ? msg.embeds : []) {
        texts.push(e.title ?? "", e.description ?? "", e.footer?.text ?? "", e.author?.name ?? "");
        for (const f of Array.isArray(e.fields) ? e.fields : []) texts.push(f.name ?? "", f.value ?? "");
    }
    const ids = new Set<string>();
    for (const t of texts) for (const m of String(t).matchAll(MENTION)) ids.add(m[1]);
    return [...ids];
}

// Mentioned users that are neither in the message's mentions nor known to Cinder.
function unknownMentions(msg: any) {
    const known = new Set([...(Array.isArray(msg.mentions) ? msg.mentions : []), ...(drawn.get(msg.id) ?? [])].map((u: any) => typeof u === "string" ? u : u?.id));
    return mentionedIds(msg).filter(id => !known.has(id) && !UserStore.getUser(id));
}

const inFlight = new Set<string>();

async function fetchUsers(channelId: string, messageId: string, ids: string[]) {
    const key = `${channelId}/${messageId}`;
    if (inFlight.has(key)) return;
    inFlight.add(key);
    try {
        const found: any[] = [], missing: string[] = [], failed: string[] = [];
        for (const id of ids) {
            // Like Vencord: a rate-limited request is tried again after a wait (Cinder's REST reports
            // a rate limit or network failure as status 0, without retry_after, so 1s as in Vencord).
            for (let attempt = 0; ; attempt++) {
                try {
                    const user = await UserUtils.getUser(id);
                    if (user?.id) found.push(user);
                    else missing.push(id);
                } catch (error: any) {
                    if ((error?.status === 0 || error?.status === 429) && attempt < 2) {
                        await sleep((error.body?.retry_after ?? 1) * 1000);
                        continue;
                    }
                    logger.warn("Could not load a user:", error);
                    (error?.status === 404 ? missing : failed).push(id);
                }
                break;
            }
            await sleep(300);
        }

        // Hand Phoenix the message again with the loaded users in its mentions.
        const raw = MessageStore.getRawMessage(channelId, messageId);
        if (raw && found.length) {
            const have = new Set((raw.mentions ?? []).map((u: any) => u?.id));
            const added = found.filter(u => !have.has(u.id)).map(u => ({
                id: u.id, username: u.username, global_name: u.global_name ?? u.globalName ?? null,
                discriminator: u.discriminator ?? "0", avatar: u.avatar ?? null, bot: !!u.bot,
                public_flags: u.public_flags ?? u.publicFlags ?? 0,
            }));
            const guildId = raw.guild_id ?? ChannelStore.getChannel(channelId)?.guild_id;
            if (added.length && looks.here()) {
                const users = [...(drawn.get(messageId) ?? []), ...added];
                drawn.set(messageId, users);
                looks.set(messageId, { users });
            } else if (added.length) FluxDispatcher.dispatch({
                type: "MESSAGE_UPDATE",
                message: { ...raw, ...(guildId ? { guild_id: guildId } : {}), mentions: [...(raw.mentions ?? []), ...added] },
            });
        }

        const lines = found.map(u => `@${u.username} (${u.global_name ?? u.globalName ?? u.username}) · ${u.id}`);
        if (missing.length) lines.push(`Unknown user: ${missing.join(", ")}`);
        if (failed.length) lines.push(`Could not load (try again): ${failed.join(", ")}`);
        showNotification({ title: "Mentioned users", body: lines.join("\n") || "No users found" });
    } finally {
        inFlight.delete(key);
    }
}

export default definePlugin({
    name: "ValidUser",
    description: "Fix mentions for unknown users showing up as '@unknown-user' (hover over a mention to fix it)",
    tags: ["Chat", "Utility"],
    authors: [Devs.Ven, Devs.Dolfies],
    readsMessages: true,
    searchTerms: ["MentionCacheFix"],

    stop() { drawn.clear(); },

    contextMenus: {
        message(children, { message }) {
            if (!message?.id || !message.channel_id) return;
            const msg = MessageStore.getRawMessage(message.channel_id, message.id) ?? message;
            const ids = unknownMentions(msg);
            if (!ids.length) return;
            children.push(
                <Menu.MenuItem
                    id="vc-validuser"
                    label={`Fix Unknown Mentions (${ids.length})`}
                    icon="TextUser"
                    action={() => fetchUsers(message.channel_id, message.id, ids)}
                />
            );
        },
    },
});
