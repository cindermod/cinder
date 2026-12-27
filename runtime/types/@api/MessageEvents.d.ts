/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Channel, Message } from "@vencord/discord-types";
import type { MessageClickEvent } from "@utils/types";

type Answer = void | undefined | { cancel?: boolean };

/** The message that is about to be sent or saved. Change `content` to change it. */
export interface MessageObject {
    /** The text. */
    content: string;
    /** `true`: read aloud. */
    tts?: boolean;
    validNonShortcutEmojis?: any[];
    invalidEmojis?: any[];
}
/** What is sent with the message. */
export interface SendMessageOptions {
    /** The message that this one answers. */
    messageReference?: { channel_id?: string; message_id?: string; guild_id?: string; [name: string]: any };
    /** Who gets a ping. */
    allowedMentions?: { parse?: string[]; repliedUser?: boolean; [name: string]: any };
    stickerIds?: string[];
    location?: string;
    flags?: number;
    /** Request identifier reused on retries. Not available at Enter. */
    readonly nonce?: string | number;
    [name: string]: any;
}
/** Where the message is sent from. */
export interface SendMessageProps {
    /** The text as it was typed. */
    content: string;
    channel: Channel;
    hasStickers: boolean;
    hasAttachments: boolean;
    /** Tells people why their message wasn't sent. */
    openWarningPopout(props: any): any;
    [name: string]: any;
}

/** Runs before a message is sent. Give back `{ cancel: true }` to stop it. */
export type MessageSendListener = (channelId: string, message: MessageObject, options: SendMessageOptions, props: SendMessageProps) => Answer | Promise<Answer>;
/** Runs before an edited message is saved. Give back `{ cancel: true }` to stop it. */
export type MessageEditListener = (channelId: string, messageId: string, message: MessageObject) => Answer | Promise<Answer>;
/** Runs when somebody clicks a message. */
export type MessageClickListener = (message: Message, channel: Channel, event: MessageClickEvent) => void;

/** Runs a function before every message is sent. A plugin that always does it uses `onBeforeMessageSend` instead. */
export function addMessagePreSendListener<T extends MessageSendListener>(listener: T): T;
/** Runs a function before every edited message is saved. A plugin that always does it uses `onBeforeMessageEdit` instead. */
export function addMessagePreEditListener<T extends MessageEditListener>(listener: T): T;
/** Ends it. It has to be the same function. */
export function removeMessagePreSendListener(listener: MessageSendListener): boolean;
/** Ends it. It has to be the same function. */
export function removeMessagePreEditListener(listener: MessageEditListener): boolean;
/** Runs a function at every click on a message. A plugin that always does it uses `onMessageClick` instead. */
export function addMessageClickListener(listener: MessageClickListener): void;
/** Ends it. It has to be the same function. */
export function removeMessageClickListener(listener: MessageClickListener): boolean;
