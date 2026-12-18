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
// MessageActions.startEditMessage, which run Phoenix's own Reply and Edit. Phoenix has no
// CHANNEL_SELECT or DELETE_PENDING_REPLY for plugins, so the place is forgotten when the selected
// channel changes, and after you send a message there (the reply went out) or the message being
// edited changes (the edit was saved). Replies and edits you start yourself are not seen, so the
// next keypress starts from the newest message. Going past the newest message does nothing (Phoenix's
// reply bar is its own). Phoenix scrolls to the message itself, if it does at all.

import { plugins as Plugins, isPluginEnabled } from "@api/PluginManager";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Message } from "@vencord/discord-types";
import { MessageFlags } from "@vencord/discord-types/enums";
import { ChannelStore, FluxDispatcher as Dispatcher, MessageActions, MessageStore, MessageTypeSets, PermissionsBits, PermissionStore, RelationshipStore, SelectedChannelStore, UserStore } from "@webpack/common";

let currentlyReplyingId: string | null = null;
let currentlyEditingId: string | null = null;
let trackedChannelId: string | null = null;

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

function reset() {
    currentlyReplyingId = null;
    currentlyEditingId = null;
}

export default definePlugin({
    name: "QuickReply",
    authors: [Devs.fawn, Devs.Ven, Devs.pylix],
    description: "Reply to (ctrl + up/down) and edit (ctrl + shift + up/down) messages via keybinds",
    tags: ["Chat", "Shortcuts"],
    settings,

    keybinds: [
        { key: "ArrowUp", ctrl: true },
        { key: "ArrowDown", ctrl: true },
        { key: "ArrowUp", ctrl: true, shift: true },
        { key: "ArrowDown", ctrl: true, shift: true },
    ],

    onKeyDown(e: KeyboardEvent) {
        const isUp = e.key === "ArrowUp";
        if (!isUp && e.key !== "ArrowDown") return;
        if (!e.ctrlKey || e.altKey) return;

        if (e.shiftKey)
            nextEdit(isUp);
        else
            nextReply(isUp);
    },

    stop() {
        reset();
        trackedChannelId = null;
    },

    flux: {
        MESSAGE_CREATE({ message }: any) {
            // Your own message in the channel: the reply was sent.
            if (message?.channel_id === trackedChannelId && message?.author?.id === UserStore.getCurrentUser()?.id)
                currentlyReplyingId = null;
        },
        MESSAGE_UPDATE({ message }: any) {
            if (message?.id && message.id === currentlyEditingId) currentlyEditingId = null;
        },
    }
});

function getNextMessage(isUp: boolean, isReply: boolean) {
    const channelId = SelectedChannelStore.getChannelId();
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
        if (id === null) return messages[messages.length - 1];

        const idx = messages.findIndex(m => m.id === id);
        if (idx === -1) return messages[messages.length - 1];

        const i = isUp ? idx - 1 : idx + 1;
        return messages[i] ?? null;
    };

    if (isReply) {
        const msg = findNextNonDeleted(currentlyReplyingId);
        currentlyReplyingId = msg?.id ?? null;
        return msg;
    } else {
        const msg = findNextNonDeleted(currentlyEditingId);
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
    const currChannel = ChannelStore.getChannel(SelectedChannelStore.getChannelId());
    if (!currChannel) return false;
    return !currChannel.guild_id || PermissionStore.can(PermissionsBits.SEND_MESSAGES, currChannel);
}

// handle next/prev reply
function nextReply(isUp: boolean) {
    if (!canSend()) return;

    const message = getNextMessage(isUp, true);
    if (!message) {
        return void Dispatcher.dispatch({
            type: "DELETE_PENDING_REPLY",
            channelId: SelectedChannelStore.getChannelId(),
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
}

// handle next/prev edit
function nextEdit(isUp: boolean) {
    if (!canSend()) return;

    const message = getNextMessage(isUp, false);
    if (!message) return;

    MessageActions.startEditMessage(message.channel_id, message.id, message.content);
}
