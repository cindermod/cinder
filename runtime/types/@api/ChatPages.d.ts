import type { Channel } from "@vencord/discord-types";
import type { ReactNode } from "react";

/**
 * A page of your own in place of a channel's chat: its messages and the message box are gone, the channel's name above them
 * and the list of members stay. In a forum or a media channel it is in place of the posts. Give back `null` for every channel whose chat stays. On Linux only so far.
 * Call it in `start`; a plugin that always has pages uses `chatPage` instead.
 * @param id a name for it, to take it away again
 */
export function addChatPage(id: string, page: (channel: Channel) => ReactNode): void;
/** Ends it. The chat comes back. */
export function removeChatPage(id: string): void;
/**
 * Whether pages show here and now. Without them your plugin needs another way, for example `openModal`.
 * @param channel in this channel: a version of Discord can have the place in chats and not in forums
 */
export function chatPagesSupported(channel?: Channel): boolean;
