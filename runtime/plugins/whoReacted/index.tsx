/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's WhoReacted (Devs.Ven, Devs.KannaDev, Devs.newwares, Devs.paige,
 * Devs.BioTomateDE).
 *
 * Phoenix has no slot next to a reaction for avatars, so "Who Reacted" in a message's menu opens a window instead: a
 * group per reaction (super reactions apart, as they have their own button), and in it the people with avatar and name,
 * friends first, then those you have a DM with, then the rest in Discord's order. Who reacted is loaded the way Vencord
 * does it (GET /channels/:id/messages/:id/reactions/:emoji, 100 users, one request at a time), but only when the window
 * is opened instead of for every message on screen; what still waits when it is closed isn't asked for. Clicking a
 * person (while "clickableAvatars" is on) opens their profile. The lists are kept current from reaction events, as
 * Discord's reaction store does. The limits, read-only channel and NoBlockedMessages rules are Vencord's.
 */

import { isPluginEnabled, plugins } from "@api/PluginManager";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Paragraph } from "@components/Paragraph";
import { StyledName, UserAvatar } from "@components/UserLook";
import { Devs } from "@utils/constants";
import { openUserProfile } from "@utils/discord";
import { Logger } from "@utils/Logger";
import { sleep } from "@utils/misc";
import { closeModal, hasModalOpen } from "@utils/modal";
import { useForceUpdater } from "@utils/react";
import definePlugin, { makeRange, OptionType } from "@utils/types";
import { ChannelStore, GuildMemberStore, Menu, MessageStore, Modal, openModal, PermissionsBits, PermissionStore, RelationshipStore, RestAPI, useEffect, UserStore, useState } from "@webpack/common";
import { accountGeneration, asUser } from "cinder/stores";

interface ReactionEmoji { id?: string | null; name?: string | null; animated?: boolean; }

interface ReactionCacheEntry {
    state: "loading" | "loaded" | "failed";
    done: Promise<unknown>;
    users: Map<string, any>;
    removedWhileLoading?: Set<string>;
}

const logger = new Logger("WhoReacted");

// Discord gives this many people for a reaction.
const LIMIT = 100;
// People shown of a group at first, and more with each click: Cinder keeps 240 pictures at a time, for everything.
const PAGE = 25;

// One request at a time, as Vencord's Queue.
const tasks: { key: string; run: () => Promise<unknown>; }[] = [];
let running = false;
async function runQueue() {
    if (running) return;
    running = true;
    while (tasks.length) await tasks.shift()!.run();
    running = false;
}

let reactions: Record<string, ReactionCacheEntry> = {};

// Custom emoji by id (names can change), unicode emoji by name.
const reactionKey = (messageId: string, e: ReactionEmoji, type: number) => `${messageId}:${e.id || e.name}:${type}`;

function fetchReactions(msg: any, emoji: ReactionEmoji, type: number, entry: ReactionCacheEntry) {
    // Unicode emoji are URL-encoded; custom ones are name:id.
    const key = encodeURIComponent(emoji.name ?? "_") + (emoji.id ? `:${emoji.id}` : "");
    return RestAPI.get({
        url: `/channels/${msg.channel_id}/messages/${msg.id}/reactions/${key}`,
        query: {
            limit: LIMIT,
            type
        }
    })
        .then(res => {
            for (const user of Array.isArray(res.body) ? res.body : [])
                if (user?.id && !entry.removedWhileLoading?.has(user.id)) entry.users.set(user.id, asUser(user));
            entry.state = "loaded";
        })
        .catch(e => {
            entry.state = "failed";   // asked again the next time the window is opened
            logger.error("Failed to load reactions:", e);
        })
        .finally(() => { delete entry.removedWhileLoading; });
}

function getReactionsWithQueue(msg: any, e: ReactionEmoji, type: number) {
    const key = reactionKey(msg.id, e, type);
    if (reactions[key]) return reactions[key];

    const entry: ReactionCacheEntry = reactions[key] = { state: "loading", done: Promise.resolve(), users: new Map() };
    const account = accountGeneration();
    entry.done = new Promise<void>(resolve => tasks.push({
        key,
        run: async () => {
            if (account !== accountGeneration() || reactions[key] !== entry) return resolve();
            await fetchReactions(msg, e, type, entry);
            resolve();
            await sleep(250);
        }
    }));
    setTimeout(runQueue, 0);   // not inside a render
    return entry;
}

function isChannelReadOnly(channelId: string): boolean {
    const channel = ChannelStore.getChannel(channelId);
    if (channel == null || channel.isPrivate()) return false;

    return !PermissionStore.can(PermissionsBits.SEND_MESSAGES, channel);
}

const settings = definePluginSettings({
    where: {
        type: OptionType.COMPONENT,
        description: "",
        component: () => Paragraph({ children: "Discord's new app has no room for avatars next to a reaction yet. Open a message's menu and choose Who Reacted: a window shows them." })
    },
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

function displayName(user: any, guildId?: string) {
    return (guildId && GuildMemberStore.getNick(guildId, user.id)) || user.globalName || user.username;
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

interface Group { key: string; emoji: ReactionEmoji; type: number; count: number; entry?: ReactionCacheEntry; }

// The message's reactions that are shown, as Vencord decides it. Asks for nothing.
function groupsOf(message: any): Group[] {
    const msg = MessageStore.getMessage(message.channel_id, message.id) ?? message;
    const list: any[] = Array.isArray(msg.reactions) ? msg.reactions : [];
    const { reactionLimit, reactorLimit, disableReadOnlyChannels } = settings.store;
    if (!list.length || list.length > reactionLimit) return [];
    if (disableReadOnlyChannels && isChannelReadOnly(msg.channel_id)) return [];

    const groups: Group[] = [];
    for (const reaction of list) {
        for (const type of [0, 1]) {
            const count = countOf(reaction, type);
            if (count <= 0 || !reaction.emoji) continue;

            const key = reactionKey(msg.id, reaction.emoji, type);
            const entry = reactions[key];
            const shown = entry?.state === "loaded" ? reactingUsers(entry).length : count;
            if (shown === 0 || reactorLimit !== 0 && shown > reactorLimit) continue;
            groups.push({ key, emoji: reaction.emoji, type, count, entry });
        }
    }
    return groups;
}

// Friends, then people you have a DM with, then the rest; each in Discord's order. Without a friends list: Discord's order.
function closestFirst(users: any[]) {
    if (!Object.keys(RelationshipStore.getRelationships()).length) return users;
    const dms = new Set(ChannelStore.getSortedPrivateChannels().filter((c: any) => c.type === 1).flatMap((c: any) => c.recipients ?? []));
    const rank = (id: string) => RelationshipStore.isFriend(id) ? 0 : dms.has(id) ? 1 : 2;
    return users.map(user => ({ user, rank: rank(user.id) })).sort((a, b) => a.rank - b.rank).map(u => u.user);
}

function Emoji({ emoji }: { emoji: ReactionEmoji; }) {
    if (!emoji.id) return <div style={{ fontSize: 20 }}>{emoji.name ?? "?"}</div>;
    return <img src={`https://cdn.discordapp.com/emojis/${emoji.id}.webp?size=48`} alt={`:${emoji.name ?? "emoji"}:`} width={24} height={24} />;
}

function Person({ user, guildId }: { user: any; guildId?: string; }) {
    // Somebody who reacted just now can be known by id only.
    const known = UserStore.getUser(user.id) ?? user;
    const person = known.username ? known : { ...known, username: "Unknown user" };
    const onClick = settings.store.clickableAvatars ? () => openUserProfile(user.id) : undefined;
    return (
        <div style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 8, padding: "2px 0" }} onClick={onClick}>
            <UserAvatar user={person} size={24} decoration={false} />
            <StyledName user={person} name={displayName(person, guildId)} />
        </div>
    );
}

function WhoReactedModal({ message, modalProps }: { message: any; modalProps: any; }) {
    const update = useForceUpdater();
    const [pages, setPages] = useState({} as Record<string, number>);
    const guildId = ChannelStore.getChannel(message.channel_id)?.guild_id;

    const groups = groupsOf(message);
    // Also a reaction that came while the window is open. One that failed isn't asked for again here.
    for (const group of groups) group.entry ??= getReactionsWithQueue(message, group.emoji, group.type);
    const waiting = groups.filter(g => g.entry!.state === "loading");
    useEffect(() => {
        for (const group of waiting) group.entry!.done.then(update);
    }, [waiting.map(g => g.key).join()]);

    return (
        <Modal {...modalProps} title="Who Reacted">
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                {!groups.length && <Paragraph>There are no reactions to show.</Paragraph>}
                {groups.map(({ key, emoji, type, count, entry }) => {
                    const { state, users } = entry!;
                    const people = closestFirst(reactingUsers(entry!));
                    const shown = pages[key] ?? PAGE;
                    return (
                        <div key={key} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            <div style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 8 }}>
                                <Emoji emoji={emoji} />
                                <div style={{ fontWeight: 600 }}>{`${count}${type === 1 ? " · Super Reaction" : ""}`}</div>
                            </div>
                            {state === "loading" && <Paragraph>Loading...</Paragraph>}
                            {state === "failed" && <Paragraph>Couldn't load who reacted. Open this window again to retry.</Paragraph>}
                            {state === "loaded" && people.slice(0, shown).map(user => <Person key={user.id} user={user} guildId={guildId} />)}
                            {state === "loaded" && people.length > shown && (
                                <div style={{ display: "flex", flexDirection: "row" }}>
                                    <Button size="small" variant="secondary" onClick={() => setPages({ ...pages, [key]: shown + PAGE })}>{`Show more (${people.length - shown})`}</Button>
                                </div>
                            )}
                            {state === "loaded" && users.size >= LIMIT && count > users.size && (
                                <Paragraph>{`Discord only gives ${LIMIT} of the ${count} people. Friends among the others aren't shown here.`}</Paragraph>
                            )}
                        </div>
                    );
                })}
            </div>
        </Modal>
    );
}

const windows = new Map<string, string>();
let session = 0;

function resetLists() {
    session++;
    tasks.length = 0;
    reactions = {};
    for (const key of windows.values()) closeModal(key);
    windows.clear();
}

function cancelWaiting(id: string) {
    for (let i = tasks.length - 1; i >= 0; i--) {
        if (!tasks[i].key.startsWith(id + ":")) continue;
        delete reactions[tasks[i].key];
        tasks.splice(i, 1);
    }
}

function openWhoReacted(message: any) {
    const id = message.id;
    if (windows.has(id)) return;
    const opened = session, account = accountGeneration();
    for (const { key, entry } of groupsOf(message)) if (entry?.state === "failed") delete reactions[key];
    const key = openModal((modalProps: any) => opened === session && account === accountGeneration()
        ? <WhoReactedModal message={message} modalProps={modalProps} /> : null, {
        onCloseCallback() {
            if (opened !== session) return;
            windows.delete(id);
            cancelWaiting(id);
        }
    });
    if (hasModalOpen(key)) windows.set(id, key);
    else cancelWaiting(id);
}

export default definePlugin({
    name: "WhoReacted",
    description: "Renders the avatars of users who reacted to a message",
    tags: ["Reactions", "Chat", "Appearance"],
    authors: [Devs.Ven, Devs.KannaDev, Devs.newwares, Devs.paige, Devs.BioTomateDE],
    privacy: [],
    security: [],
    uses: ["image.paint"],
    settings,

    stop() {
        resetLists();
    },

    contextMenus: {
        message(children, { message }) {
            if (!message?.id || !message.channel_id) return;
            if (!groupsOf(message).length) return;

            const account = accountGeneration();
            children.push(<Menu.MenuItem id="vc-wr" label="Who Reacted" icon="Reaction" action={() => { if (account === accountGeneration()) openWhoReacted(message); }} />);
        },
    },

    flux: {
        // Discord's reaction store keeps loaded lists current; so does this cache.
        MESSAGE_REACTION_ADD({ messageId, userId, emoji, burst }: any) {
            const entry = reactions[reactionKey(messageId, emoji ?? {}, burst ? 1 : 0)];
            entry?.removedWhileLoading?.delete(userId);
            if (entry && userId && !entry.users.has(userId)) entry.users.set(userId, UserStore.getUser(userId) ?? { id: userId });
        },
        MESSAGE_REACTION_REMOVE({ messageId, userId, emoji, burst }: any) {
            const entry = reactions[reactionKey(messageId, emoji ?? {}, burst ? 1 : 0)];
            if (!entry || !userId) return;
            entry.users.delete(userId);
            // A response already on the way may still include this reaction.
            if (entry.state === "loading") (entry.removedWhileLoading ??= new Set()).add(userId);
        },
        MESSAGE_REACTION_REMOVE_ALL({ messageId }: any) {
            for (const key of Object.keys(reactions)) if (key.startsWith(`${messageId}:`)) delete reactions[key];
        },
        MESSAGE_REACTION_REMOVE_EMOJI({ messageId, emoji }: any) {
            for (const type of [0, 1]) delete reactions[reactionKey(messageId, emoji ?? {}, type)];
        },
        CONNECTION_OPEN() {
            resetLists();
        },
    },
});
