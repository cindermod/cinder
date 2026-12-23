import type { Channel, Message } from "@vencord/discord-types";

/** The message on its way out. Change it in place. */
export interface MessageObject {
    content: string;
    tts: boolean;
    validNonShortcutEmojis: any[];
    invalidEmojis: any[];
}
export interface SendOptions {
    /** Change it in place: `options.allowedMentions.repliedUser = false`. */
    allowedMentions: { parse: string[]; repliedUser: boolean };
    /** The message it answers. Unknown at Enter (Windows): the listener is then asked again on the request. */
    messageReference?: { channelId: string; messageId: string; guildId?: string; type?: number; failIfNotExists?: boolean };
    stickerIds?: string[];
    /** Cinder only: message flags, `1 << 12` is a silent message. */
    flags: number;
    [field: string]: any;
}
/** cancel: true keeps the message from being sent. */
export interface SendListenerResult { cancel: boolean; }
type Answer = void | undefined | SendListenerResult;
export type MessageSendListener = (channelId: string, message: MessageObject, options: SendOptions) => Answer | Promise<Answer>;
export type MessageEditListener = (channelId: string, messageId: string, message: MessageObject) => Answer | Promise<Answer>;
/** `onBeforeMessageSend` in definePlugin does it for you. An async listener has 5 seconds. */
export function addMessagePreSendListener(listener: MessageSendListener): MessageSendListener;
export function removeMessagePreSendListener(listener: MessageSendListener): boolean;
export function addMessagePreEditListener(listener: MessageEditListener): MessageEditListener;
export function removeMessagePreEditListener(listener: MessageEditListener): boolean;

export interface MessageClickEvent {
    /** The click count: 2 for a double-click. */
    detail: number;
    button: number;
    shiftKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    metaKey: boolean;
    /** Cinder only: keys held during the click. */
    cinderKeys: { backspace: boolean };
    /** Keeps Discord from handling the click too. */
    preventDefault(): void;
    stopPropagation(): void;
}
export type MessageClickListener = (message: Message, channel: Channel, event: MessageClickEvent) => void;
export function addMessageClickListener(listener: MessageClickListener): MessageClickListener;
export function removeMessageClickListener(listener: MessageClickListener): boolean;
