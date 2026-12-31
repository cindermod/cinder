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
import { onAccountsChange } from "cinder/accounts";
import { accountCertain, accountGeneration, asUser, onLoginLost } from "cinder/stores";

interface ReactionEmoji { id?: string | null; name?: string | null; animated?: boolean; }

interface ReactionCacheEntry {
    channelId: string;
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
// Stopping the plugin cancels its timers, including a pending sleep.
// A late response from a previous session must not drain the new queue.
let session = 0;
let worker: number | undefined;
async function runQueue() {
    if (worker !== undefined) return;
    const opened = session;
    worker = opened;
    try {
        while (opened === session && tasks.length) await tasks.shift()!.run();
    } finally {
        if (worker === opened) worker = undefined;
    }
}

// Deleting a message should not scan every list opened since login.
const reactions = new Map<string, Map<string, ReactionCacheEntry>>();
function forgetGroup(id: string, key: string) {
    const groups = reactions.get(id);
    if (groups?.delete(key) && !groups.size) reactions.delete(id);
}

// Custom emoji by id (names can change), unicode emoji by name.
const reactionKey = (messageId: string, e: ReactionEmoji, type: number) => `${messageId}:${e.id || e.name}:${type}`;

// Permission and account notifications can arrive after the response. A
// discarded request must not leave the same group loading forever.
function stillVisible(msg: any, key: string, entry: ReactionCacheEntry, account: number) {
    if (reactions.get(msg.id)?.get(key) !== entry) return false;
    if (account === accountGeneration() && canView(msg.channel_id)) return true;
    forgetGroup(msg.id, key);
    return false;
}

async function fetchReactions(msg: any, emoji: ReactionEmoji, type: number, entry: ReactionCacheEntry, group: string, account: number) {
    const opened = session;
    try {
        const key = encodeURIComponent(emoji.name ?? "_") + (emoji.id ? ":" + emoji.id : "");
        const res = await RestAPI.get({
            url: `/channels/${msg.channel_id}/messages/${msg.id}/reactions/${key}`,
            query: { limit: LIMIT, type }
        });
        if (opened !== session || !stillVisible(msg, group, entry, account)) return;
        for (const user of Array.isArray(res.body) ? res.body : [])
            if (user?.id && !entry.removedWhileLoading?.has(user.id)) entry.users.set(user.id, asUser(user));
        entry.state = "loaded";
    } catch (e) {
        if (opened !== session || !stillVisible(msg, group, entry, account)) return;
        entry.state = "failed";
        logger.error("Failed to load reactions:", e);
    } finally {
        delete entry.removedWhileLoading;
        if (opened === session && !windows.has(msg.id)) trimClosed();
    }
}

function getReactionsWithQueue(msg: any, e: ReactionEmoji, type: number) {
    const key = reactionKey(msg.id, e, type);
    let groups = reactions.get(msg.id);
    if (!groups) reactions.set(msg.id, groups = new Map());
    const cached = groups.get(key);
    if (cached) return cached;
    const entry: ReactionCacheEntry = { channelId: msg.channel_id, state: "loading", done: Promise.resolve(), users: new Map() };
    groups.set(key, entry);
    const account = accountGeneration();
    entry.done = new Promise<void>(resolve => tasks.push({
        key,
        run: async () => {
            if (!stillVisible(msg, key, entry, account)) return resolve();
            const opened = session;
            await fetchReactions(msg, e, type, entry, key, account);
            resolve();
            if (opened === session) await sleep(250);
        }
    }));
    setTimeout(runQueue, 0);   // not inside a render
    return entry;
}

function canView(id: string) {
    if (!accountCertain()) return false;
    const channel = ChannelStore.getChannel(id);
    if (!channel) return false;
    if (channel.isPrivate()) return true;
    // A cached thread can outlive the parent it inherits permissions from.
    if (channel.isThread() && (!channel.parent_id || !ChannelStore.getChannel(channel.parent_id))) return false;
    return PermissionStore.can(PermissionsBits.VIEW_CHANNEL, channel);
}

function isChannelReadOnly(channelId: string): boolean {
    const channel = ChannelStore.getChannel(channelId);
    if (channel == null || channel.isPrivate()) return false;

    return !PermissionStore.canSendMessages(channel);
}

const settings = definePluginSettings({
    where: {
        type: OptionType.COMPONENT,
        description: "",
        component: () => Paragraph({ children: "Discord's new app has no room for avatars next to a reaction yet. Open a message's menu and choose Who Reacted: a window shows them." })
    },
    clickableAvatars: {
        description: "Open a user's profile when you click their row in Who Reacted. When disabled, the row does nothing.",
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
    if (!canView(message.channel_id)) return [];
    const msg = MessageStore.getMessage(message.channel_id, message.id) ?? message;
    if (msg.deleted || message.deleted || deleted.has(message.id)) return [];
    const list: any[] = Array.isArray(msg.reactions) ? msg.reactions : [];
    const { reactionLimit, reactorLimit, disableReadOnlyChannels } = settings.store;
    if (!list.length || list.length > reactionLimit) return [];
    if (disableReadOnlyChannels && isChannelReadOnly(msg.channel_id)) return [];

    const groups: Group[] = [];
    let mayHideUsers: boolean | undefined;
    for (const reaction of list) {
        for (const type of [0, 1]) {
            const count = countOf(reaction, type);
            if (count <= 0 || !reaction.emoji) continue;

            const key = reactionKey(msg.id, reaction.emoji, type);
            const entry = reactions.get(msg.id)?.get(key);
            if (entry?.state === "loaded") {
                const shown = reactingUsers(entry).length;
                if (shown === 0 || reactorLimit !== 0 && shown > reactorLimit) continue;
            }
            if (reactorLimit !== 0 && count > reactorLimit) {
                // Vencord tests the first 100 people. Without filtering, keep the full
                // count even after loading so a limit of 100 still hides a group of 101.
                // With filtering, the visible list decides once it arrives.
                mayHideUsers ??= isPluginEnabled("NoBlockedMessages") && (plugins.NoBlockedMessages as any).hasIgnoredUsers();
                if (!mayHideUsers) continue;
            }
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

// A reaction can disappear while a native click is still in flight. Keep an
// opaque number with its target, without keeping the user or group alive.
const clickRevisions = new WeakMap<object, number>();
let nextRevision = 0;
function clickRevision(target: object) {
    const current = clickRevisions.get(target);
    if (current !== undefined) return current;
    clickRevisions.set(target, ++nextRevision);
    return nextRevision;
}

function Person({ user, guildId, select }: { user: any; guildId?: string; select: (user: any) => void; }) {
    // Somebody who reacted just now can be known by id only.
    const known = UserStore.getUser(user.id) ?? user;
    const person = known.username ? known : { ...known, username: "Unknown user" };
    const onClick = settings.store.clickableAvatars ? () => select(user) : undefined;
    return (
        <div style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 8, padding: "2px 4px", borderRadius: 4 }} hoverBackground="var(--background-modifier-hover, #3f4147)" data-click-revision={clickRevision(user)} onClick={onClick}>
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
                    const select = (user: any) => {
                        if (settings.store.clickableAvatars && windows.has(message.id) && canView(message.channel_id)
                            && reactions.get(message.id)?.get(key) === entry && reactingUsers(entry!).includes(user))
                            openUserProfile(user.id);
                    };
                    return (
                        <div key={key} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            <div style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 8 }}>
                                <Emoji emoji={emoji} />
                                <div style={{ fontWeight: 600 }}>{`${count}${type === 1 ? " · Super Reaction" : ""}`}</div>
                            </div>
                            {state === "loading" && <Paragraph>Loading...</Paragraph>}
                            {state === "failed" && <Paragraph>Couldn't load who reacted. Open this window again to retry.</Paragraph>}
                            {state === "loaded" && people.slice(0, shown).map(user => <Person key={user.id} user={user} guildId={guildId} select={select} />)}
                            {state === "loaded" && people.length > shown && (
                                <div style={{ display: "flex", flexDirection: "row" }}>
                                    <Button data-click-revision={clickRevision(entry!)} size="small" variant="secondary" onClick={() => setPages({ ...pages, [key]: shown + PAGE })}>{`Show more (${people.length - shown})`}</Button>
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

const windows = new Map<string, { key: string; channelId: string; }>();

// Keep at most 32 pages of 100 people across closed windows. Even empty
// groups cost a page. An open list never loses people to make room.
function trimClosed() {
    let remaining = 32;
    const closed = [...reactions.keys()].filter(id => !windows.has(id));
    for (const id of closed.reverse()) {
        for (const entry of reactions.get(id)!.values())
            remaining -= Math.max(1, Math.ceil(entry.users.size / LIMIT));
        if (remaining < 0) reactions.delete(id);
    }
}

function finishWindow(id: string) {
    cancelWaiting(id);
    const groups = reactions.get(id);
    if (!groups) return;
    reactions.delete(id);
    reactions.set(id, groups);
    trimClosed();
}

// Keep the cached groups in step with the single and batched counts in cinder/stores.
// An add after a removal also counts while the first page is still on its way.
function addReactions(messageId: string, additions: any[]) {
    const groups = reactions.get(messageId);
    if (!groups || !Array.isArray(additions)) return;
    let grew = false;
    for (const add of additions) {
        if (!add?.emoji || !Array.isArray(add.users)) continue;
        const entry = groups.get(reactionKey(messageId, add.emoji, add.burst ? 1 : 0));
        if (!entry) continue;
        for (const user of add.users) {
            const id = typeof user === "string" ? user : user?.id;
            if (!id || entry.users.has(id)) continue;
            entry.removedWhileLoading?.delete(id);
            entry.users.set(id, UserStore.getUser(id) ?? { id });
            if (entry.users.size > LIMIT && entry.users.size % LIMIT === 1) grew = true;
        }
    }
    if (grew && !windows.has(messageId)) trimClosed();
}

function checkAccess() {
    const visible = new Map<string, boolean>();
    const allowed = (id: string) => {
        if (!visible.has(id)) visible.set(id, canView(id));
        return visible.get(id);
    };
    for (const [id, groups] of reactions) {
        const first = groups.values().next().value;
        if (!first || !allowed(first.channelId)) reactions.delete(id);
    }
    for (const [id, { key, channelId }] of windows) {
        if (allowed(channelId)) continue;
        cancelWaiting(id);
        closeModal(key);
    }
}
// A menu can outlive its message, including one the store has already evicted.
const recentLimit = 256;
const deleted = new Set<string>();
let deletionCount = 0;
function messagesDeleted(ids: string[]) {
    const gone = new Set(ids.filter(id => typeof id === "string" && id));
    if (!gone.size) return;
    for (const id of gone) {
        deleted.add(id);
        deletionCount++;
        if (deleted.size > recentLimit) deleted.delete(deleted.values().next().value!);
        reactions.delete(id);
        const open = windows.get(id);
        if (open) {
            cancelWaiting(id);
            closeModal(open.key);
        }
    }
}

let unsubscribe: (() => void) | undefined;

function resetLists() {
    session++;
    worker = undefined;
    deleted.clear();
    deletionCount = 0;
    tasks.length = 0;
    reactions.clear();
    for (const { key } of windows.values()) closeModal(key);
    windows.clear();
}

function cancelWaiting(id: string) {
    for (let i = tasks.length - 1; i >= 0; i--) {
        if (!tasks[i].key.startsWith(id + ":")) continue;
        forgetGroup(id, tasks[i].key);
        tasks.splice(i, 1);
    }
}

function openWhoReacted(message: any) {
    const id = message.id;
    if (windows.has(id) || deleted.has(id) || message.deleted || MessageStore.getMessage(message.channel_id, id)?.deleted || !canView(message.channel_id)) return;
    const opened = session, account = accountGeneration();
    for (const { key, entry } of groupsOf(message)) if (entry?.state === "failed") forgetGroup(id, key);
    const key = openModal((modalProps: any) => opened === session && account === accountGeneration()
        ? <WhoReactedModal message={message} modalProps={modalProps} /> : null, {
        onCloseCallback() {
            if (opened !== session) return;
            windows.delete(id);
            finishWindow(id);
        }
    });
    if (hasModalOpen(key)) windows.set(id, { key, channelId: message.channel_id });
    else finishWindow(id);
}

export default definePlugin({
    name: "WhoReacted",
    description: "Choose Who Reacted from the message menu to see names and avatars grouped by reaction.",
    tags: ["Reactions", "Chat", "Appearance"],
    authors: [Devs.Ven, Devs.KannaDev, Devs.newwares, Devs.paige, Devs.BioTomateDE],
    privacy: [],
    security: [],
    uses: ["image.paint"],
    settings,

    start() {
        const accounts = onAccountsChange(() => { if (!accountCertain()) resetLists(); });
        const login = onLoginLost(resetLists);
        unsubscribe = () => { accounts(); login(); };
    },
    stop() {
        unsubscribe?.();
        unsubscribe = undefined;
        resetLists();
    },

    contextMenus: {
        message(children, { message }) {
            if (!message?.id || !message.channel_id) return;
            if (!groupsOf(message).length) return;

            const account = accountGeneration(), opened = session, before = deletionCount;
            const action = () => {
                // Older menus can refer to deletions that have rolled out of the bounded history.
                if (opened !== session || account !== accountGeneration() || deletionCount - before >= recentLimit) return;
                openWhoReacted(message);
            };
            children.push(<Menu.MenuItem id="vc-wr" freshMessageAction label="Who Reacted" icon="Reaction" action={action} />);
        },
    },

    flux: {
        // Discord's reaction store keeps loaded lists current; so does this cache.
        MESSAGE_REACTION_ADD({ messageId, userId, emoji, burst }: any) {
            addReactions(messageId, [{ emoji, burst, users: [userId] }]);
        },
        MESSAGE_REACTION_ADD_MANY({ messageId, reactions }: any) {
            addReactions(messageId, reactions);
        },
        MESSAGE_REACTION_REMOVE({ messageId, userId, emoji, burst }: any) {
            const entry = reactions.get(messageId)?.get(reactionKey(messageId, emoji ?? {}, burst ? 1 : 0));
            if (!entry || !userId) return;
            entry.users.delete(userId);
            // A response already on the way may still include this reaction.
            if (entry.state === "loading") (entry.removedWhileLoading ??= new Set()).add(userId);
        },
        MESSAGE_REACTION_REMOVE_ALL({ messageId }: any) {
            reactions.delete(messageId);
        },
        MESSAGE_REACTION_REMOVE_EMOJI({ messageId, emoji }: any) {
            for (const type of [0, 1]) forgetGroup(messageId, reactionKey(messageId, emoji ?? {}, type));
        },
        MESSAGE_DELETE({ id }: any) { messagesDeleted([id]); },
        MESSAGE_DELETE_BULK({ ids }: any) { if (Array.isArray(ids)) messagesDeleted(ids); },
        CHANNEL_UPDATE: checkAccess,
        CHANNEL_DELETE: checkAccess,
        THREAD_UPDATE: checkAccess,
        THREAD_DELETE: checkAccess,
        GUILD_DELETE: checkAccess,
        GUILD_UPDATE: checkAccess,
        GUILD_ROLE_UPDATE: checkAccess,
        GUILD_ROLE_DELETE: checkAccess,
        GUILD_MEMBER_UPDATE({ user }: any) {
            if (user?.id === UserStore.getCurrentUser()?.id) checkAccess();
        },
        RESUMED() {
            if (!accountCertain()) resetLists();
        },
        CONNECTION_OPEN() {
            resetLists();
        },
    },
});
