/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's WhoReacted (Devs.Ven, Devs.KannaDev, Devs.newwares, Devs.paige,
 * Devs.BioTomateDE).
 *
 * Phoenix has no slot next to a reaction for avatars, so a message's reactions are listed in its
 * menu instead, one line per reaction: "Who Reacted: 👍 3 · Alice, Bob, Carol" (at most 5 names,
 * then "+N", as Vencord shows at most 5 avatars). Super reactions get their own line, as they get
 * their own reaction button. Who reacted is loaded the way Vencord does it (GET
 * /channels/:id/messages/:id/reactions/:emoji, 100 users, one request at a time, newest first),
 * but only when the message's menu is opened instead of for every message on screen. Where an open
 * menu can change (phones), the names appear in it as soon as they are there; in Phoenix on a computer
 * they show from the second time the menu is opened. Clicking a line (while "clickableAvatars" is on)
 * shows every loaded user in a notification; Vencord opens the clicked user's profile, which Cinder
 * cannot do. The lists are kept current from reaction events, as Discord's reaction store does.
 * The limits, read-only channel and NoBlockedMessages rules are Vencord's.
 */

import { showNotification } from "@api/Notifications";
import { isPluginEnabled, plugins } from "@api/PluginManager";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import { requestRedraw, sleep } from "@utils/misc";
import definePlugin, { makeRange, OptionType } from "@utils/types";
import { ChannelStore, GuildMemberStore, Menu, MessageStore, PermissionsBits, PermissionStore, RestAPI, UserStore } from "@webpack/common";

interface ReactionEmoji { id?: string | null; name?: string | null; animated?: boolean; }

interface ReactionCacheEntry {
    fetched: boolean;
    loaded?: boolean;
    failed?: number;   // when; the menu that is open then says so instead of trying over and over
    done?: Promise<unknown>;
    users: Map<string, any>;
}

const logger = new Logger("WhoReacted");

// Vencord's Queue: one task at a time, unshift() runs the newest first.
const tasks: (() => Promise<unknown>)[] = [];
let running = false;
async function runQueue() {
    if (running) return;
    running = true;
    while (tasks.length) {
        try { await tasks.shift()!(); } catch { }
    }
    running = false;
}
const queue = {
    unshift(task: () => Promise<unknown>) {
        tasks.unshift(task);
        setTimeout(runQueue, 0);   // not inside the menu being built
    },
};

let reactions: Record<string, ReactionCacheEntry> = {};

// Custom emoji by id (names can change), unicode emoji by name.
const reactionKey = (messageId: string, e: ReactionEmoji, type: number) => `${messageId}:${e.id || e.name}:${type}`;

function fetchReactions(msg: any, emoji: ReactionEmoji, type: number, entry: ReactionCacheEntry) {
    // Unicode emoji are URL-encoded; custom ones are name:id.
    const key = encodeURIComponent(emoji.name ?? "_") + (emoji.id ? `:${emoji.id}` : "");
    return RestAPI.get({
        url: `/channels/${msg.channel_id}/messages/${msg.id}/reactions/${key}`,
        query: {
            limit: 100,
            type
        }
    })
        .then(res => {
            for (const user of Array.isArray(res.body) ? res.body : [])
                if (user?.id) entry.users.set(user.id, user);
            entry.loaded = true;
            entry.failed = undefined;
        })
        .catch(e => {
            entry.fetched = false;   // try again the next time the menu is opened
            entry.failed = Date.now();
            logger.error("Failed to load reactions:", e?.message ?? e);
        })
        .then(requestRedraw)
        .then(() => sleep(250));
}

function getReactionsWithQueue(msg: any, e: ReactionEmoji, type: number) {
    const cache = reactions[reactionKey(msg.id, e, type)] ??= { fetched: false, users: new Map() };
    if (!cache.fetched && !(cache.failed && Date.now() - cache.failed < 5000)) {
        cache.fetched = true;
        cache.done = new Promise(resolve => queue.unshift(() => fetchReactions(msg, e, type, cache).then(resolve, resolve)));
    }

    return cache;
}

function isChannelReadOnly(channelId: string): boolean {
    const channel = ChannelStore.getChannel(channelId);
    if (channel == null || channel.isPrivate()) return false;

    return !PermissionStore.can(PermissionsBits.SEND_MESSAGES, channel);
}

const settings = definePluginSettings({
    clickableAvatars: {
        description: "While this is enabled, clicking a reacting user's avatar will open their profile instead of adding the reaction",
        type: OptionType.BOOLEAN,
        default: true,
        restartNeeded: true
    },
    reactionLimit: {
        description: "Only show for messages with at most this many reactions",
        type: OptionType.SLIDER,
        markers: makeRange(1, 10),
        default: 8
    },
    reactorLimit: {
        description: "Only show for reactions with at most this many users who reacted (0 to always show)",
        type: OptionType.NUMBER,
        default: 0
    },
    disableReadOnlyChannels: {
        description: "Disable showing for messages sent in channels that you cannot send messages, such as announcement channels",
        type: OptionType.BOOLEAN,
        default: false
    },
});

const emojiText = (e: ReactionEmoji) => e.id ? `:${e.name ?? "emoji"}:` : e.name ?? "?";

function displayName(user: any, guildId?: string) {
    const u = UserStore.getUser(user.id) ?? user;
    return (guildId && GuildMemberStore.getNick(guildId, user.id)) || u.globalName || u.global_name || u.username || user.id;
}

function reactingUsers(entry: ReactionCacheEntry) {
    let users = [...entry.users.values()];
    if (isPluginEnabled("NoBlockedMessages")) {
        const nbm = plugins.NoBlockedMessages as any;
        users = users.filter(user => !nbm.shouldIgnoreUser(user.id));
    }
    return users;
}

// How many reacted with this emoji as a normal (type 0) or super (type 1) reaction.
function countOf(reaction: any, type: number) {
    const burst = reaction.count_details?.burst ?? reaction.burst_count ?? 0;
    if (type === 1) return burst;
    return reaction.count_details?.normal ?? Math.max(0, (reaction.count ?? 0) - burst);
}

async function showReactors(msg: any, emoji: ReactionEmoji, type: number, guildId?: string) {
    const entry = getReactionsWithQueue(msg, emoji, type);
    await entry.done;
    const users = reactingUsers(entry);
    showNotification({
        title: `${emojiText(emoji)}${type === 1 ? " (super)" : ""} · ${users.length} user${users.length === 1 ? "" : "s"}`,
        body: users.length ? users.map(u => displayName(u, guildId)).join(", ") : "Could not load who reacted",
    });
}

export default definePlugin({
    name: "WhoReacted",
    description: "Renders the avatars of users who reacted to a message",
    tags: ["Reactions", "Chat", "Appearance"],
    authors: [Devs.Ven, Devs.KannaDev, Devs.newwares, Devs.paige, Devs.BioTomateDE],
    readsMessages: true,   // which reactions a message has
    settings,

    stop() {
        reactions = {};
        tasks.length = 0;
    },

    contextMenus: {
        message(children, { message }) {
            if (!message?.id || !message.channel_id) return;
            const msg = MessageStore.getMessage(message.channel_id, message.id) ?? message;
            const list: any[] = Array.isArray(msg.reactions) ? msg.reactions : [];
            if (!list.length) return;

            const { reactionLimit, reactorLimit, disableReadOnlyChannels, clickableAvatars } = settings.store;
            if (disableReadOnlyChannels && isChannelReadOnly(msg.channel_id)) return;
            if (list.length > reactionLimit) return;

            const guildId = ChannelStore.getChannel(msg.channel_id)?.guild_id;
            const items: any[] = [];
            list.forEach((reaction, i) => {
                for (const type of [0, 1]) {
                    const count = countOf(reaction, type);
                    if (count <= 0 || !reaction.emoji) continue;

                    const entry = getReactionsWithQueue(msg, reaction.emoji, type);
                    const users = reactingUsers(entry);
                    if (entry.loaded && users.length === 0) continue;
                    if (reactorLimit !== 0 && (entry.loaded ? users.length : count) > reactorLimit) continue;

                    const total = Math.max(count, users.length);
                    const names = users.slice(0, 5).map(u => displayName(u, guildId));
                    const more = total - names.length;
                    const who = entry.loaded ? `${names.join(", ")}${more > 0 ? ` +${more}` : ""}` : entry.fetched ? "loading" : "couldn't load";
                    items.push(
                        <Menu.MenuItem
                            id={`vc-wr-${i}-${type}`}
                            label={`${emojiText(reaction.emoji)}${type === 1 ? " (super)" : ""} ${count} · ${who}`}
                            icon={type === 1 ? "SuperReaction" : "Reaction"}
                            action={clickableAvatars ? () => showReactors(msg, reaction.emoji, type, guildId) : undefined}
                        />
                    );
                }
            });
            if (!items.length) return;

            children.push(<Menu.MenuItem id="vc-wr" label="Who Reacted">{items}</Menu.MenuItem>);
        },
    },

    flux: {
        // Discord's reaction store keeps loaded lists current; so does this cache.
        MESSAGE_REACTION_ADD({ messageId, userId, emoji, burst }: any) {
            const entry = reactions[reactionKey(messageId, emoji ?? {}, burst ? 1 : 0)];
            if (entry?.fetched && userId) entry.users.set(userId, UserStore.getUser(userId) ?? { id: userId });
        },
        MESSAGE_REACTION_REMOVE({ messageId, userId, emoji, burst }: any) {
            reactions[reactionKey(messageId, emoji ?? {}, burst ? 1 : 0)]?.users.delete(userId);
        },
        MESSAGE_REACTION_REMOVE_ALL({ messageId }: any) {
            for (const key of Object.keys(reactions)) if (key.startsWith(`${messageId}:`)) delete reactions[key];
        },
        MESSAGE_REACTION_REMOVE_EMOJI({ messageId, emoji }: any) {
            for (const type of [0, 1]) delete reactions[reactionKey(messageId, emoji ?? {}, type)];
        },
        CONNECTION_OPEN() {
            reactions = {};
        },
    },
});
