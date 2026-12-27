/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

// Cinder: Vencord listens for keydown on the page. Here the four combos are plugin keybinds, which
// Cinder catches in Phoenix's window. Replies start through CREATE_PENDING_REPLY and edits through
// MessageActions.startEditMessage, which run Phoenix's own Reply and Edit. The place is forgotten on
// CHANNEL_SELECT (as Vencord), and, since Phoenix has no DELETE_PENDING_REPLY or MESSAGE_END_EDIT
// for plugins, after you send a message there (the reply went out) or the message being edited
// changes (the edit was saved). Replies and edits you start yourself are not seen, so the next
// keypress starts from the newest message. Going past the newest message does nothing (Phoenix's
// reply bar is its own).
// Off-screen messages: Vencord measures the message on the page and jumps to it when it is out of
// view. Phoenix doesn't tell plugins what is on screen, so here a message counts as off-screen when
// more than OFFSCREEN_AFTER messages away from where the view is: the newest messages, or the
// message the last jump went to (so going back down jumps back, and holding the key jumps once per
// OFFSCREEN_AFTER messages, not on every press). The jump goes through MessageActions.jumpToMessage
// (Phoenix's discord:// handler); the reply or edit then starts once the view has moved, and so do
// those of presses until then (Cinder waits for it, ui/key_settle.h, and drops them if the channel
// changes first). Where message clicks are off the keys are left to Phoenix.
// A held key stops at the last message there is (Vencord starts again at the newest): Phoenix loads
// older messages only once the view is there, so the key would run in circles. A new press starts over.
// As Vencord, the keys work wherever focus is in the window, not only in the chat box, and with a thread
// open beside its channel they are the channel's.

import { plugins as Plugins, isPluginEnabled } from "@api/PluginManager";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Message } from "@vencord/discord-types";
import { ChannelType, MessageFlags } from "@vencord/discord-types/enums";
import { ChannelStore, FluxDispatcher as Dispatcher, MessageActions, MessageStore, MessageTypeSets, PermissionsBits, PermissionStore, RelationshipStore, SelectedChannelStore, UserStore } from "@webpack/common";
import { PRIMARY_KEY, primaryKey } from "cinder/keys";

let currentlyReplyingId: string | null = null;
let currentlyEditingId: string | null = null;
let trackedChannelId: string | null = null;
let viewAt: string | null = null;   // the message the last jump went to; null: the newest messages

const enum MentionOptions {
    DISABLED,
    ENABLED,
    NO_REPLY_MENTION_PLUGIN
}

const settings = definePluginSettings({
    shouldMention: {
        type: OptionType.SELECT,
        description: "Ping reply by default",
        options: [
            {
                label: "Follow NoReplyMention plugin (if enabled)",
                value: MentionOptions.NO_REPLY_MENTION_PLUGIN,
                default: true
            },
            { label: "Enabled", value: MentionOptions.ENABLED },
            { label: "Disabled", value: MentionOptions.DISABLED },
        ]
    },
    ignoreBlockedAndIgnored: {
        type: OptionType.BOOLEAN,
        description: "Ignore messages by blocked/ignored users when navigating",
        default: true
    }
});

export const OFFSCREEN_AFTER = 10;

function place(channelId: string, messageId: string) {
    const all: Message[] = MessageStore.getMessages(channelId)?._array ?? [];
    const idx = all.findIndex(m => m.id === messageId);
    const newest = all.length - 1;
    const at = viewAt ? all.findIndex(m => m.id === viewAt) : -1;
    return { idx, newest, view: at === -1 ? newest : at };
}

export function isOffScreen(channelId: string, messageId: string) {
    const { idx, view } = place(channelId, messageId);
    return idx !== -1 && Math.abs(view - idx) > OFFSCREEN_AFTER;
}

export const viewAnchor = () => viewAt;

function jumpIfOffScreen(channelId: string, messageId: string) {
    if (!isOffScreen(channelId, messageId)) return;
    const { idx, newest } = place(channelId, messageId);
    MessageActions.jumpToMessage({
        channelId,
        messageId,
        flash: false,   // (Phoenix's jump takes neither: it opens the message's link)
        jumpType: "INSTANT"
    });
    viewAt = newest - idx <= OFFSCREEN_AFTER ? null : messageId;
}

function reset() {
    currentlyReplyingId = null;
    currentlyEditingId = null;
    viewAt = null;
}

export default definePlugin({
    name: "QuickReply",
    authors: [Devs.fawn, Devs.Ven, Devs.pylix],
    requires: ["keys"],
    privacy: [],
    security: [],
    description: `Reply to (${PRIMARY_KEY} + up/down) and edit (${PRIMARY_KEY} + shift + up/down) messages via keybinds`,
    tags: ["Chat", "Shortcuts"],
    settings,

    // Its keys only start replies and edits: left to Phoenix where those can't run.
    keybindsNeedMessageClicks: true,
    keybinds: [
        // primary: Cmd on macOS, Ctrl elsewhere (Vencord: IS_MAC ? metaKey : ctrlKey).
        { key: "ArrowUp", primary: true },
        { key: "ArrowDown", primary: true },
        { key: "ArrowUp", primary: true, shift: true },
        { key: "ArrowDown", primary: true, shift: true },
    ],

    onKeyDown(e: KeyboardEvent) {
        const isUp = e.key === "ArrowUp";
        if (!isUp && e.key !== "ArrowDown") return;
        if (!primaryKey(e) || e.altKey) return;

        if (e.shiftKey)
            nextEdit(isUp, e.repeat);
        else
            nextReply(isUp, e.repeat);
    },

    stop() {
        reset();
        trackedChannelId = null;
    },

    flux: {
        CHANNEL_SELECT({ channelId }: any) {
            reset();
            trackedChannelId = channelId ?? null;
        },
        MESSAGE_CREATE({ message }: any) {
            // Your own message in the channel: the reply was sent.
            if (message?.channel_id === trackedChannelId && message?.author?.id === UserStore.getCurrentUser()?.id) {
                currentlyReplyingId = null;
                viewAt = null;   // sending scrolls to the newest
            }
        },
        MESSAGE_UPDATE({ message }: any) {
            if (message?.id && message.id === currentlyEditingId) currentlyEditingId = null;
        },
    }
});

// The open channel (as Vencord). A forum has no chat of its own: the post open beside it is meant.
function chatChannelId() {
    const open = SelectedChannelStore.getChannelId();
    return [ChannelType.GUILD_FORUM, ChannelType.GUILD_MEDIA].includes(ChannelStore.getChannel(open)?.type) ? SelectedChannelStore.getShownChannelIds()[0] : open;
}

// held: the key is still down from an earlier press. Where that one can't go on, the place stays.
function getNextMessage(isUp: boolean, isReply: boolean, held: boolean) {
    const channelId = chatChannelId();
    if (channelId !== trackedChannelId) {
        reset();
        trackedChannelId = channelId ?? null;
    }
    let messages: Message[] = MessageStore.getMessages(channelId)._array;

    const meId = UserStore.getCurrentUser()?.id;
    const noBlocked = isPluginEnabled("NoBlockedMessages") ? Plugins.NoBlockedMessages : null;

    messages = messages.filter(m => {
        if (m.deleted || !m.author) return false;
        if (!isReply && m.author.id !== meId) return false; // editing only own messages
        if (!MessageTypeSets.REPLYABLE.has(m.type) || (((m.flags ?? 0) & MessageFlags.EPHEMERAL) !== 0)) return false;
        if (settings.store.ignoreBlockedAndIgnored && RelationshipStore.isBlockedOrIgnored(m.author.id)) return false;
        if (noBlocked?.shouldIgnoreUser?.(m.author.id)) return false;

        return true;
    });

    const findNextNonDeleted = (id: string | null) => {
        const idx = messages.findIndex(m => m.id === id);
        if (idx === -1) return held ? null : messages[messages.length - 1];

        const i = isUp ? idx - 1 : idx + 1;
        return messages[i] ?? null;
    };

    if (isReply) {
        const msg = findNextNonDeleted(currentlyReplyingId);
        if (!msg && held) return null;
        currentlyReplyingId = msg?.id ?? null;
        return msg;
    } else {
        const msg = findNextNonDeleted(currentlyEditingId);
        if (!msg && held) return null;
        currentlyEditingId = msg?.id ?? null;
        return msg;
    }
}

function shouldMention(message: Message) {
    switch (settings.store.shouldMention) {
        case MentionOptions.NO_REPLY_MENTION_PLUGIN:
            if (!isPluginEnabled("NoReplyMention")) return true;
            return Plugins.NoReplyMention.shouldMention(message, false);
        case MentionOptions.DISABLED:
            return false;
        default:
            return true;
    }
}

function canSend() {
    const currChannel = ChannelStore.getChannel(chatChannelId());
    if (!currChannel) return false;
    return !currChannel.guild_id || PermissionStore.can(PermissionsBits.SEND_MESSAGES, currChannel);
}

// handle next/prev reply
function nextReply(isUp: boolean, held: boolean) {
    if (!canSend()) return;

    const message = getNextMessage(isUp, true, held);
    if (!message) {
        if (held) return;
        return void Dispatcher.dispatch({
            type: "DELETE_PENDING_REPLY",
            channelId: chatChannelId(),
        });
    }

    const channel = ChannelStore.getChannel(message.channel_id);
    const meId = UserStore.getCurrentUser()?.id;

    Dispatcher.dispatch({
        type: "CREATE_PENDING_REPLY",
        channel,
        message,
        shouldMention: shouldMention(message),
        showMentionToggle: !channel?.isPrivate?.() && message.author.id !== meId,
        _isQuickReply: true
    });
    jumpIfOffScreen(message.channel_id, message.id);
}

// handle next/prev edit
function nextEdit(isUp: boolean, held: boolean) {
    if (!canSend()) return;

    const message = getNextMessage(isUp, false, held);
    if (!message) return;

    MessageActions.startEditMessage(message.channel_id, message.id, message.content);
    jumpIfOffScreen(message.channel_id, message.id);
}
